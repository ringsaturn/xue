"""A run built in pieces: grouping its bundles into jobs, and merging the
jobs' partial manifests (``manifest.part.<group>.json``) into the run's
manifest and their partial group documents (``bundles[.<tier>].zarr/
zarr.part.<bundle>.json``) into each shared store's ``zarr.json``, whole or
as a top-up onto the live ones, before the live pointer.

The merged manifest is exactly the one a whole build writes, because a
bundle's bytes do not depend on which other bundles were built beside it
(``tests/test_assemble.py``). The fan-out is in
``docs/contribution/pipeline.md`` under ``assemble.py``.
"""

from __future__ import annotations

import hashlib
import json
import logging
import sys
from pathlib import Path
from typing import Any

from . import zarrstore
from .columnarrays import column_bundle_ids
from .discover import bundle_input_ids, published_bundle_ids
from .errors import BundleError, ManifestError
from .manifest import (
    _parse_time,
    build_bin_manifest,
    validate_bin_manifest,
    write_bin_manifest,
    write_pointer_to_manifest,
)
from .sources import SourceSpec, source_spec
from .variables import variable_spec

LOG = logging.getLogger(__name__)

PARTIAL_MANIFEST_PREFIX = "manifest.part."
"""File name prefix of a partial manifest inside the run directory. The
upload targets exclude the pattern, so a part never reaches the bucket."""

DEFAULT_MAX_GROUPS = 16
"""Groups a run is split into by default. A free GitHub plan runs 20 jobs
at once across the whole account; this leaves room for a test run or the
staggered sflux publish beside a GFS one."""


MAX_GROUP_SLUG_LENGTH = 64
"""Longest slug spelled out in full. A group of a few dozen pressure-level
bundles would otherwise pass the 255-byte file name limit once a prefix and
suffix are added (``build-report-<slug>.json``)."""


def bundle_group_slug(bundle_ids: tuple[str, ...]) -> str:
    """The name a group goes by in file and artifact names. Bundle ids are
    ``^[a-z][a-z0-9]*$``, so a dash cannot occur inside one. A long group goes
    by its first id, its size and a digest of every id, which keeps groups of
    one run apart without passing the file name limit."""
    slug = "-".join(bundle_ids)
    if len(slug) <= MAX_GROUP_SLUG_LENGTH:
        return slug
    digest = hashlib.sha256(slug.encode()).hexdigest()[:12]
    return f"{bundle_ids[0]}-{len(bundle_ids)}-{digest}"


def partial_manifest_path(run_directory: Path, bundle_ids: tuple[str, ...]) -> Path:
    return run_directory / f"{PARTIAL_MANIFEST_PREFIX}{bundle_group_slug(bundle_ids)}.json"


def group_needs_eccodes(source: SourceSpec, bundle_ids: tuple[str, ...]) -> bool:
    """Whether a group's job needs the eccodes tools installed: every group
    of a source whose feed arrives in a packing the fetch repacks (CCSDS,
    JPEG2000), since it repacks each frame with ``grib_set``
    (:attr:`SourceSpec.packing`) whichever records the group asks for."""
    return source.packing != "published"


def _bundle_weight(source: SourceSpec, bundle_id: str) -> int:
    # A job's time is a fixed setup cost plus work that scales with the planes
    # it fetches and compresses: one per input variable (a vector pair is
    # two, the vapour flux three).
    return 1 + len(bundle_input_ids(source, bundle_id))


def manifest_bundle_ids(manifest: dict[str, Any]) -> tuple[str, ...]:
    """The bundle ids a manifest carries, in its order."""
    bundles = manifest.get("bundles") if isinstance(manifest, dict) else None
    if not isinstance(bundles, list):
        raise ManifestError("manifest bundles must be a list")
    variables = []
    for bundle in bundles:
        variable = bundle.get("variable") if isinstance(bundle, dict) else None
        if not isinstance(variable, str):
            raise ManifestError("manifest bundle has no variable")
        variables.append(variable)
    return tuple(variables)


def missing_bundle_ids(source: SourceSpec, manifest: dict[str, Any]) -> tuple[str, ...]:
    """The bundles the source publishes that ``manifest`` (a published run's)
    does not carry, in publication order — what a top-up has to build. Empty
    when the run is complete as published today."""
    present = set(manifest_bundle_ids(manifest))
    return tuple(bundle_id for bundle_id in published_bundle_ids(source) if bundle_id not in present)


def bundle_groups(
    source: SourceSpec,
    max_groups: int = DEFAULT_MAX_GROUPS,
    bundle_ids: tuple[str, ...] | None = None,
) -> list[tuple[str, ...]]:
    """Partition a source's published bundles — or the subset ``bundle_ids``
    of them, for a top-up — into at most ``max_groups`` groups of roughly
    equal build cost, one job each. No bundles means no groups.

    Longest-processing-time-first: the heaviest bundles go first, each into
    the lightest group so far. Within a group and across groups the
    publication order is kept, so a job's name reads the way the manifest
    does. With ``max_groups`` at or above the bundle count every bundle is
    its own group — except one that could not build on its own: a bundle
    whose every input is absent from the analysis file (sflux ``prate``,
    whose ``prate_ave`` has no f000 record) or present there alone (the
    static ``orog``, which the fetch reads at the analysis and nowhere else)
    leaves a job fetching nothing for a later frame and a converter with no
    variable to key the frames by, so such a bundle always shares a group
    with one that is present in every frame — the lightest such group, or,
    when nothing requested qualifies (a top-up of that bundle alone), the
    lightest such bundle the source publishes, rebuilt byte-identical beside
    it.
    """
    if max_groups < 1:
        raise ManifestError("a run needs at least one bundle group")
    published = published_bundle_ids(source)
    if bundle_ids is None:
        bundle_ids = published
    else:
        unknown = [bundle_id for bundle_id in bundle_ids if bundle_id not in published]
        if unknown:
            raise ManifestError(f"{source.manifest_model} publishes {list(published)}, not {unknown}")
    order = {bundle_id: index for index, bundle_id in enumerate(published)}

    def weight(bundle_id: str) -> int:
        return _bundle_weight(source, bundle_id)

    def anchored(bundle_id: str) -> bool:
        # A group needs a variable present in every fetched frame to key the
        # run's axis: an input that is neither optional at the analysis, nor
        # first written past it, nor written only every so many hours, nor
        # static. A static field (the terrain) is fetched at the analysis
        # alone, so it cannot anchor a group — a top-up of `orog` by itself
        # would fetch nothing past f000 and leave the converter with no
        # frames to read.
        return any(
            input_id not in source.optional_at_analysis
            and input_id not in dict(source.variable_first_hours)
            and input_id not in dict(source.variable_step_hours)
            and not variable_spec(input_id).static
            for input_id in bundle_input_ids(source, bundle_id)
        )

    if bundle_ids and not any(anchored(bundle_id) for bundle_id in bundle_ids):
        anchor = min((bundle_id for bundle_id in published if anchored(bundle_id)), key=lambda b: (weight(b), order[b]))
        bundle_ids = (*bundle_ids, anchor)
    bins: list[tuple[int, list[str]]] = [(0, []) for _ in range(min(max_groups, len(bundle_ids)))]
    for bundle_id in sorted(bundle_ids, key=lambda bundle_id: (-weight(bundle_id), order[bundle_id])):
        lightest = min(range(len(bins)), key=lambda index: (bins[index][0], index))
        total, members = bins[lightest]
        bins[lightest] = (total + weight(bundle_id), members + [bundle_id])
    bins = [bin_ for bin_ in bins if bin_[1]]
    # A group with no anchor joins the lightest group that has one.
    anchored_bins = [index for index, (_, members) in enumerate(bins) if any(anchored(b) for b in members)]
    for index, (total, members) in enumerate(bins):
        if index in anchored_bins:
            continue
        target = min(anchored_bins, key=lambda i: (bins[i][0], i))
        bins[target] = (bins[target][0] + total, bins[target][1] + members)
        bins[index] = (0, [])
    groups = [tuple(sorted(members, key=order.get)) for _, members in bins if members]
    return sorted(groups, key=lambda group: order[group[0]])


def bundle_group_matrix(
    source: SourceSpec,
    max_groups: int = DEFAULT_MAX_GROUPS,
    bundle_ids: tuple[str, ...] | None = None,
) -> list[dict[str, Any]]:
    """The groups as a GitHub Actions matrix: ``group`` is the space-separated
    ids a shell passes straight to ``--bundles``, ``slug`` names the job's
    files and artifacts and ``eccodes`` says whether the job installs
    grib_set."""
    return [
        {
            "group": " ".join(group),
            "slug": bundle_group_slug(group),
            "eccodes": group_needs_eccodes(source, group),
        }
        for group in bundle_groups(source, max_groups, bundle_ids)
    ]


def find_partial_manifests(run_directory: Path) -> list[Path]:
    return sorted(run_directory.glob(f"{PARTIAL_MANIFEST_PREFIX}*.json"))


def merge_partial_manifests(
    parts: list[dict[str, Any]],
    *,
    source: SourceSpec,
    expected_hours: int,
    base: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Merge the partial manifests of one run into its manifest.

    Every part must describe the same run — model, product, run time, axis —
    and together they must cover every bundle the source publishes exactly
    once: a group that failed to build is a missing bundle, not a shorter
    run. The result is rebuilt through ``build_bin_manifest`` in publication
    order, with the core pair required, so it is validated exactly as a
    monolithic build's manifest is.

    With ``base`` — the manifest the run is already published under — the
    parts top it up instead: the base's entries come first, a part's entry
    replaces the base's for the same bundle, and a base entry for a bundle
    the source no longer publishes is dropped (its objects stay in the
    bucket until the run is pruned). The base has to describe the same run
    the parts do, by the same keys. The base's column store is kept only while
    it still holds what the run publishes: when no part rebuilt one of its
    members and the source still ships one. Dropped, it is cut anew from the
    run as topped up.
    """
    if not parts:
        raise ManifestError("no partial manifests to assemble")
    first = parts[0]
    described = parts if base is None else [base, *parts]
    for key in ("schemaVersion", "model", "product", "runTime", "forecastHours"):
        values = {json.dumps(part.get(key)) for part in described}
        if len(values) != 1:
            what = "partial manifests" if base is None else "the live manifest and the partial manifests"
            raise ManifestError(f"{what} disagree on {key}: {sorted(values)}")
    if first.get("model") != source.manifest_model or first.get("product") != source.product:
        raise ManifestError(
            f"partial manifests describe {first.get('model')} {first.get('product')}, "
            f"not {source.manifest_model} {source.product}"
        )
    published = published_bundle_ids(source)
    entries: dict[str, dict[str, Any]] = {}
    if base is not None:
        manifest_bundle_ids(base)
        entries = {bundle["variable"]: bundle for bundle in base["bundles"] if bundle["variable"] in published}
    fresh: set[str] = set()
    for part in parts:
        for variable, bundle in zip(manifest_bundle_ids(part), part["bundles"], strict=True):
            if variable in fresh:
                raise ManifestError(f"bundle {variable} appears in more than one partial manifest")
            fresh.add(variable)
            entries[variable] = bundle
    missing = [bundle_id for bundle_id in published if bundle_id not in entries]
    unexpected = [variable for variable in entries if variable not in published]
    if missing or unexpected:
        raise ManifestError(
            f"partial manifests do not add up to a {source.manifest_model} run: "
            f"missing {missing}, unexpected {unexpected}"
        )
    columns = None
    if base is not None and source.column_arrays and not fresh & column_bundle_ids(source):
        columns = base.get("columns")
    return build_bin_manifest(
        _parse_time(first.get("runTime"), "runTime"),
        bundles=[entries[bundle_id] for bundle_id in published],
        expected_hours=expected_hours,
        model=source.manifest_model,
        product=source.product,
        columns=columns,
    )


def shared_store_bundles(manifest: dict[str, Any]) -> dict[str, list[str]]:
    """Every shared store a manifest names (a ``zarr`` path on a bundle or a
    variant), with the bundles that name it in manifest order — which is the
    order of its group document's ``xue_bundles``."""
    stores: dict[str, list[str]] = {}
    for bundle in manifest["bundles"]:
        for node in (bundle, *bundle.get("variants", [])):
            path = (node.get("zarr") or {}).get("path")
            if isinstance(path, str) and zarrstore.is_shared_store_path(path):
                stores.setdefault(path, []).append(bundle["variable"])
    return stores


def assemble_stores(
    run_directory: Path, manifest: dict[str, Any], *, base_stores: Path | None = None
) -> dict[str, str]:
    """Write the group document of every shared store ``manifest`` names
    that a part was built into, and stamp its CRC-32 on every entry naming
    it, in place; return the CRCs by store path.

    The parts in the store (one per job) carry their bundles' metadata and
    array documents, so this needs no array on disk. On a top-up
    ``base_stores`` holds the live group documents at their manifest paths
    (``<base_stores>/bundles.zarr/zarr.json``): the bundles the live run
    already carries come from there, and the new document — with every
    entry's ``crc32`` — replaces it under a new ``?v=``. A store no part was
    built into is the live one, untouched."""
    stamps: dict[str, str] = {}
    for path, bundle_ids in shared_store_bundles(manifest).items():
        store = run_directory / path
        live = base_stores / path / "zarr.json" if base_stores is not None else None
        base = zarrstore.read_json(live) if live is not None and live.is_file() else None
        if not store.is_dir() or not zarrstore.find_parts(store):
            if base is None:
                raise ManifestError(f"no {zarrstore.PART_PREFIX}*.json in {store} and no live group document for it")
            continue
        try:
            stamps[path] = zarrstore.finalize_store(store, bundle_ids, base=base)
        except BundleError as exc:
            hint = "" if base is not None else " (a top-up needs the live group documents: --base-stores)"
            raise ManifestError(f"{path}: {exc}{hint}") from exc
    for bundle in manifest["bundles"]:
        for node in (bundle, *bundle.get("variants", [])):
            store = node.get("zarr")
            if isinstance(store, dict) and store.get("path") in stamps:
                store["crc32"] = stamps[store["path"]]
    return stamps


def read_manifest(path: Path, *, what: str = "manifest") -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ManifestError(f"{what} is unreadable: {path}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ManifestError(f"{what} is not a JSON object: {path}")
    return payload


def attach_columns(
    payload: dict[str, Any], descriptor_path: Path, *, source: SourceSpec, run_id: str, expected_hours: int
) -> str | None:
    """Name the column store of ``descriptor_path`` in ``payload`` (in place,
    after its group documents are assembled and stamped); return None, or why
    it was not.

    The descriptor is ``{"run", "stores", "columns"}``: the run it was cut for,
    the CRC-32 of every shared store's group document it was cut against, and
    the store's own ``{path, byteLength, crc32}``. A store cut from other
    group documents (an older attempt's artifact, a run that was rebuilt since)
    would answer reads with another run's codes, so it binds to the run and to
    every group CRC-32 or is not used. It beats the ``columns`` a top-up keeps
    from its base."""
    try:
        descriptor = read_manifest(descriptor_path, what="column store descriptor")
    except ManifestError as exc:
        return str(exc)
    if not source.column_arrays:
        return f"{source.manifest_model} ships no column store"
    if descriptor.get("run") != run_id:
        return f"the descriptor is of run {descriptor.get('run')!r}, not {run_id}"
    named: dict[str, str] = {}
    for path in shared_store_bundles(payload):
        for bundle in payload["bundles"]:
            for node in (bundle, *bundle.get("variants", [])):
                if (node.get("zarr") or {}).get("path") == path:
                    named.setdefault(path, node["zarr"].get("crc32"))
    if descriptor.get("stores") != named:
        return "the descriptor was cut against other group documents than the ones assembled"
    trial = {**payload, "columns": descriptor.get("columns")}
    try:
        validate_bin_manifest(trial, expected_hours=expected_hours)
    except ManifestError as exc:
        return f"the descriptor's store is invalid: {exc}"
    payload["columns"] = trial["columns"]
    return None


def assemble_run(
    output_dir: Path,
    *,
    model: str,
    run_id: str,
    expected_hours: int,
    force: bool = False,
    base_manifest: Path | None = None,
    base_stores: Path | None = None,
    columns: Path | None = None,
) -> dict[str, Any]:
    """Write ``<output_dir>/<model>.<run>/manifest.json`` from the partial
    manifests in that directory — onto ``base_manifest``, the run's live
    manifest, for a top-up — after the group document of each shared store
    from its parts (onto the live group documents in ``base_stores`` for a
    top-up), then the model's live pointer beside the run directory, and
    return a small report. ``columns`` is the descriptor file the ``columns``
    job leaves (:func:`attach_columns`): when it is bound to this run and to
    the group documents just assembled, its store becomes the manifest's
    ``columns``, so the run goes live with its store in one manifest and one
    pointer write. Anything else about it (unreadable, another run, other
    group documents, an invalid store) only warns: the run goes live without
    the store, never fails for it."""
    source = source_spec(model)
    if not source.live:
        # The fan-out ends in the pointer, and a source without a live feed
        # has none to write. (The MRMS rolling window is live but never
        # fanned out — one round is one `build-bin --round`.)
        raise ManifestError(f"{source.manifest_model} has no live pointer to assemble a run under")
    run_directory = output_dir / f"{source.id}.{run_id}"
    part_paths = find_partial_manifests(run_directory)
    if not part_paths:
        raise ManifestError(f"no {PARTIAL_MANIFEST_PREFIX}*.json in {run_directory}")
    parts = [read_manifest(path, what="partial manifest") for path in part_paths]
    base = None if base_manifest is None else read_manifest(base_manifest, what="live manifest")
    payload = merge_partial_manifests(parts, source=source, expected_hours=expected_hours, base=base)
    stores = assemble_stores(run_directory, payload, base_stores=base_stores)
    columns_dropped = None
    if columns is not None:
        columns_dropped = attach_columns(payload, columns, source=source, run_id=run_id, expected_hours=expected_hours)
        if columns_dropped is not None:
            LOG.warning(
                "column store descriptor %s not used, the run goes live without its store: %s", columns, columns_dropped
            )
            print(f"::warning::column store not attached: {columns_dropped}", file=sys.stderr)
    manifest_path = run_directory / "manifest.json"
    write_bin_manifest(manifest_path, payload, force=force, expected_hours=expected_hours)
    latest_path = output_dir / source.latest_filename
    write_pointer_to_manifest(
        latest_path,
        manifest_path,
        run_id=run_id,
        run_time=_parse_time(payload["runTime"], "runTime"),
        model=source.manifest_model,
        product=source.product,
    )
    fresh = [variable for part in parts for variable in manifest_bundle_ids(part)]
    return {
        "model": source.manifest_model,
        "run": run_id,
        "manifest": str(manifest_path),
        "latest": str(latest_path),
        "parts": [path.name for path in part_paths],
        "stores": stores,
        **({"columnsNotAttached": columns_dropped} if columns_dropped is not None else {}),
        "bundles": [bundle["variable"] for bundle in payload["bundles"]],
        # What the parts contributed: everything for a whole run; for a
        # top-up, the bundles added to the live manifest (or rebuilt over
        # it), and the live entries that are no longer published.
        "built": fresh,
        "dropped": []
        if base is None
        else [v for v in manifest_bundle_ids(base) if v not in published_bundle_ids(source)],
        "byteLength": sum(
            _delivery_bytes(bundle) + sum(_delivery_bytes(variant) for variant in bundle.get("variants", []))
            for bundle in payload["bundles"]
        ),
    }


def _delivery_bytes(entry: dict[str, Any]) -> int:
    """What an entry weighs on the bucket: the container's bytes, or the
    store's on an entry that ships only the store."""
    if "byteLength" in entry:
        return int(entry["byteLength"])
    return int(entry["zarr"]["byteLength"])
