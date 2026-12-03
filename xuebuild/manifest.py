from __future__ import annotations

import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .binformat import validate_gaussian, validate_projected_grid
from .common import crc32_hex, iso_z
from .errors import BundleError, ManifestError
from .sources import MODEL_CORE_BUNDLES, MODEL_PRODUCTS

# A bundle's `variable` is a name, not a registered number: it must look like
# one (`^[a-z][a-z0-9]*$`) and be unique within the manifest, and nothing more.
# A manifest is a description of one run's artifacts, so a name it carries that
# a particular reader does not draw is a layer that reader skips, not a
# malformed manifest — which is what lets a new bundle (another isobaric level,
# another family) ship without every implementation being widened first. The
# encoder decides the order, from `bundle_scalar_ids + bundle_vector_ids`; no
# validator here has an opinion about it.
#
# The core set is the exception, and the only closed set left, and it is the
# dataset's own (`SourceSpec.core_bundle_ids`, by manifest model in
# `MODEL_CORE_BUNDLES`): a forecast manifest that names neither temperature
# nor precipitation, or a radar manifest without the reflectivity, describes
# a run the viewer cannot open at all, so `require_core_variables` rejects it.
# (A cropped showcase case or a `--bundles` build passes False.)
#
# Historically this was a closed registry the frontend re-implemented as its
# own admission test, which made every new bundle a two-sided deploy: the
# shell had to learn the name before a run could publish it. The shell that
# carries this relaxation is the last one that ever needs to; from it on, an
# unknown bundle name is skipped rather than rejected (docs/bundle.md).

_BUNDLE_VARIABLE_PATTERN = re.compile(r"^[a-z][a-z0-9]*$")

# A shared store (docs/zarr-profile.md, profile 2) is named by every entry of
# its tier, bundles and variants alike, so its path is the one exception to
# the duplicate-path rule: a map store (or segment) whose final component is
# exactly `bundles.zarr` or `bundles.<tier>.zarr`, `<tier>` a non-empty run
# of lowercase ASCII letters other than `series`. Mirrored by
# `zarrstore.is_shared_store_path`, `encode/manifest.rs` and `manifest.ts`.
_SHARED_STORE_NAME = re.compile(r"^bundles(?:\.([a-z]+))?\.zarr$")


def is_shared_store_path(path: str) -> bool:
    match = _SHARED_STORE_NAME.fullmatch(path.rsplit("/", 1)[-1])
    return match is not None and match.group(1) != "series"


def _parse_time(value: object, label: str) -> datetime:
    if not isinstance(value, str):
        raise ManifestError(f"{label} must be an ISO timestamp")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ManifestError(f"{label} is not a valid ISO timestamp") from exc
    if parsed.tzinfo is None:
        raise ManifestError(f"{label} must include a timezone")
    return parsed.astimezone(UTC)


def _write_json_atomic(path: Path, payload: dict[str, Any], *, force: bool) -> None:
    if path.exists() and not force:
        try:
            existing = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise ManifestError(f"existing manifest is invalid, pass --force to replace it: {path}") from exc
        if existing == payload:
            return
        raise ManifestError(f"existing manifest describes different data, pass --force to replace it: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(path)


def build_bin_manifest(
    run_time: datetime,
    *,
    bundles: list[dict[str, Any]],
    expected_hours: int = 120,
    model: str = "GFS",
    product: str = "pgrb2.0p25",
    require_core_variables: bool = True,
    columns: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a schema v5 manifest describing one bundle per variable.

    Each entry in ``bundles`` must carry ``variable`` and at least one of its
    two deliveries — the ``.xue`` container as ``path``, ``byteLength`` and
    ``crc32`` (one unit), the Zarr store as a ``zarr`` descriptor — and may
    optionally carry a ``poster`` descriptor and a ``variants`` list of reduced-resolution renditions (HLS
    ``STREAM-INF`` semantics — the top-level entry stays the canonical
    full-resolution tier). ``columns`` is the run's column store's
    descriptor, where it ships one.
    """
    payload: dict[str, Any] = {
        "schemaVersion": 5,
        "model": model,
        "product": product,
        "runTime": iso_z(run_time),
        "forecastHours": expected_hours,
        "bundles": [
            {
                "variable": bundle["variable"],
                **({"grid": bundle["grid"]} if "grid" in bundle else {}),
                **({"path": bundle["path"]} if "path" in bundle else {}),
                **({"byteLength": bundle["byteLength"]} if "path" in bundle else {}),
                **({"crc32": bundle["crc32"]} if "path" in bundle else {}),
                **({"variants": bundle["variants"]} if "variants" in bundle else {}),
                **({"poster": bundle["poster"]} if "poster" in bundle else {}),
                **({"zarr": bundle["zarr"]} if "zarr" in bundle else {}),
                **({"series": bundle["series"]} if "series" in bundle else {}),
            }
            for bundle in bundles
        ],
        **({"columns": columns} if columns is not None else {}),
    }
    validate_bin_manifest(payload, expected_hours=expected_hours, require_core_variables=require_core_variables)
    return payload


def _validate_container_fields(node: dict[str, Any], variable: str, paths: set[str], label: str) -> None:
    """The ``.xue`` container of a bundle or a variant — ``path``,
    ``byteLength`` and ``crc32``, one unit. Since the Zarr store the unit may
    be absent as a whole: an entry names the container, the store, or both,
    never neither, and a reader that knows only the container skips an entry
    without one. A ``path`` that is present is still held to ``.xue``."""
    if "path" not in node:
        if "byteLength" in node or "crc32" in node:
            raise ManifestError(f"manifest bundle{label} carries container fields without a path for {variable}")
        if "zarr" not in node:
            raise ManifestError(f"manifest bundle{label} must carry a .xue path or a zarr store for {variable}")
        return
    path = node.get("path")
    if (
        not isinstance(path, str)
        or not path.endswith(".xue")
        or path.startswith(("/", "http:", "https:"))
        or ".." in Path(path).parts
    ):
        raise ManifestError(f"manifest bundle{label} path must be a relative .xue path for {variable}")
    if path in paths:
        raise ManifestError("manifest contains duplicate bundle paths")
    paths.add(path)
    byte_length = node.get("byteLength")
    if not isinstance(byte_length, int) or byte_length <= 0:
        raise ManifestError(f"manifest bundle{label} byteLength must be a positive integer for {variable}")
    crc32 = node.get("crc32")
    if not isinstance(crc32, str) or len(crc32) != 8 or any(ch not in "0123456789abcdef" for ch in crc32):
        raise ManifestError(f"manifest bundle{label} crc32 must be 8 lowercase hex characters for {variable}")


def _validate_zarr_descriptor(store: object, variable: str, paths: set[str], suffix: str = ".zarr") -> None:
    """The optional Zarr store beside a bundle or a variant: the store's root
    directory (a relative path ending in ``suffix``, under the same rules as
    the bundle path), the sum of every object in it, and the CRC-32 of its
    root ``zarr.json``. Optional everywhere: a run that ships no store is
    complete without it, and a reader that does not know the field skips it
    — every validator here checks named fields and rejects no extra key.
    ``suffix`` is ``.zarr`` for the map store and ``.series.zarr`` for the
    series companion, so a descriptor's path names its kind.

    A map store may instead be segmented (docs/zarr-profile.md, "Segmented
    stores"): ``segments`` lists the stores whose axes concatenate into the
    bundle's, and ``byteLength`` is their sum."""
    if not isinstance(store, dict):
        raise ManifestError(f"manifest bundle zarr descriptor must be an object for {variable}")
    if suffix == ".zarr" and "segments" in store:
        _validate_segmented_descriptor(store, variable, paths)
        return
    _validate_store_fields(store, variable, paths, suffix, segment=False)


#: How far a segment's path may climb out of the manifest's directory: a
#: round sits at ``<model>.<run>/<HHMM>/`` and the segments it shares with
#: its neighbours at ``<model>.segments/`` beside the run directories.
MAX_SEGMENT_CLIMB = 2


def _segment_path_is_relative(path: str) -> bool:
    parts = path.split("/")
    climb = 0
    while climb < len(parts) and parts[climb] == "..":
        climb += 1
    rest = parts[climb:]
    return climb <= MAX_SEGMENT_CLIMB and bool(rest) and ".." not in rest and "" not in rest


def _validate_store_fields(
    store: dict[str, Any], variable: str, paths: set[str], suffix: str, *, segment: bool
) -> None:
    path = store.get("path")
    if (
        not isinstance(path, str)
        or not path.endswith(suffix)
        or path.startswith(("/", "http:", "https:"))
        or (not _segment_path_is_relative(path) if segment else ".." in Path(path).parts)
    ):
        raise ManifestError(f"manifest bundle zarr path must be a relative {suffix} path for {variable}")
    shared = suffix == ".zarr" and is_shared_store_path(path)
    if path in paths and not shared:
        raise ManifestError("manifest contains duplicate bundle paths")
    paths.add(path)
    byte_length = store.get("byteLength")
    if not isinstance(byte_length, int) or isinstance(byte_length, bool) or byte_length <= 0:
        raise ManifestError(f"manifest bundle zarr byteLength must be a positive integer for {variable}")
    crc32 = store.get("crc32")
    if not isinstance(crc32, str) or len(crc32) != 8 or any(ch not in "0123456789abcdef" for ch in crc32):
        raise ManifestError(f"manifest bundle zarr crc32 must be 8 lowercase hex characters for {variable}")


COLUMN_STORE_NAME = "columns.zarr"
"""The final path component of a run's column store (docs/zarr-profile.md,
"Column store"), and of nothing else a manifest names."""


def _validate_column_store(store: object, paths: set[str]) -> None:
    """The run's optional column store: a store descriptor whose path is a
    relative one ending in exactly ``columns.zarr``."""
    if not isinstance(store, dict):
        raise ManifestError("manifest columns must be an object")
    path = store.get("path")
    if (
        not isinstance(path, str)
        or path.rsplit("/", 1)[-1] != COLUMN_STORE_NAME
        or path.startswith(("/", "http:", "https:"))
        or ".." in path.split("/")
    ):
        raise ManifestError(f"manifest columns path must be a relative {COLUMN_STORE_NAME} path")
    if path in paths:
        raise ManifestError("manifest contains duplicate bundle paths")
    paths.add(path)
    byte_length = store.get("byteLength")
    if not isinstance(byte_length, int) or isinstance(byte_length, bool) or byte_length <= 0:
        raise ManifestError("manifest columns byteLength must be a positive integer")
    crc32 = store.get("crc32")
    if not isinstance(crc32, str) or len(crc32) != 8 or any(ch not in "0123456789abcdef" for ch in crc32):
        raise ManifestError("manifest columns crc32 must be 8 lowercase hex characters")


def _validate_segmented_descriptor(store: dict[str, Any], variable: str, paths: set[str]) -> None:
    if "path" in store or "crc32" in store:
        raise ManifestError(f"a segmented zarr descriptor carries no path or crc32 of its own for {variable}")
    segments = store.get("segments")
    if not isinstance(segments, list) or not segments:
        raise ManifestError(f"manifest bundle zarr segments must be a non-empty list for {variable}")
    for segment in segments:
        if not isinstance(segment, dict):
            raise ManifestError(f"manifest bundle zarr segment must be an object for {variable}")
        _validate_store_fields(segment, variable, paths, ".zarr", segment=True)
    byte_length = store.get("byteLength")
    if byte_length != sum(segment["byteLength"] for segment in segments) or isinstance(byte_length, bool):
        raise ManifestError(f"a segmented zarr descriptor's byteLength must be its segments' sum for {variable}")


def _validate_grid(grid: object, variable: str) -> None:
    """The optional full grid a bundle entry carries — the same block a store's
    ``attributes.xue.grid`` holds: where the run's cells start, how they step,
    and whether longitude wraps, or on a projected grid its ``projection``
    instead of the regular fields. Optional, so an entry written before the
    field reads absent, and a validator that does not know it skips the key
    rather than rejecting it."""
    if not isinstance(grid, dict):
        raise ManifestError(f"manifest bundle grid must be an object for {variable}")
    for key in ("width", "height"):
        value = grid.get(key)
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ManifestError(f"manifest bundle grid {key} must be a positive integer for {variable}")
    if "projection" in grid:
        try:
            validate_projected_grid(grid)
        except BundleError as error:
            raise ManifestError(f"manifest bundle {error} for {variable}") from error
        return
    if "gaussian" in grid:
        try:
            validate_gaussian(grid["gaussian"], grid["height"])
        except BundleError as error:
            raise ManifestError(f"manifest bundle {error} for {variable}") from error
    for key in ("firstLongitude", "firstLatitude", "longitudeStep", "latitudeStep"):
        value = grid.get(key)
        if not isinstance(value, (int, float)) or isinstance(value, bool):
            raise ManifestError(f"manifest bundle grid {key} must be a number for {variable}")
    if not isinstance(grid.get("wrapLongitude"), bool):
        raise ManifestError(f"manifest bundle grid wrapLongitude must be a boolean for {variable}")


def _validate_variant_descriptor(variant: object, variable: str, paths: set[str]) -> None:
    if not isinstance(variant, dict):
        raise ManifestError(f"manifest bundle variant descriptor must be an object for {variable}")
    _validate_container_fields(variant, variable, paths, " variant")
    for key in ("width", "height", "bandwidth"):
        value = variant.get(key)
        if not isinstance(value, int) or value <= 0:
            raise ManifestError(f"manifest bundle variant {key} must be a positive integer for {variable}")
    if "zarr" in variant:
        _validate_zarr_descriptor(variant["zarr"], variable, paths)


def _validate_poster_descriptor(poster: object, variable: str, paths: set[str]) -> None:
    if not isinstance(poster, dict):
        raise ManifestError(f"manifest bundle poster descriptor must be an object for {variable}")
    path = poster.get("path")
    if (
        not isinstance(path, str)
        or not path.endswith(".poster.bin")
        or path.startswith(("/", "http:", "https:"))
        or ".." in Path(path).parts
    ):
        raise ManifestError(f"manifest bundle poster path must be a relative .poster.bin path for {variable}")
    if path in paths:
        raise ManifestError("manifest contains duplicate bundle paths")
    paths.add(path)
    for key in ("width", "height", "byteLength"):
        value = poster.get(key)
        if not isinstance(value, int) or value <= 0:
            raise ManifestError(f"manifest bundle poster {key} must be a positive integer for {variable}")
    crc32 = poster.get("crc32")
    if not isinstance(crc32, str) or len(crc32) != 8 or any(ch not in "0123456789abcdef" for ch in crc32):
        raise ManifestError(f"manifest bundle poster crc32 must be 8 lowercase hex characters for {variable}")
    metadata_json = poster.get("metadataJson")
    if not isinstance(metadata_json, str) or not metadata_json:
        raise ManifestError(f"manifest bundle poster metadataJson must be a non-empty string for {variable}")
    try:
        json.loads(metadata_json)
    except json.JSONDecodeError as exc:
        raise ManifestError(f"manifest bundle poster metadataJson is not valid JSON for {variable}") from exc


def validate_bin_manifest(
    payload: dict[str, Any],
    *,
    expected_hours: int = 120,
    require_core_variables: bool = True,
) -> None:
    """Validate a schema v5 manifest.

    ``require_core_variables`` is what separates a full run from a showcase
    case: a run covering the whole dataset always publishes its core bundles
    (the tmp2m and prate pair on a forecast, the reflectivity on a radar
    mosaic), while a case ships only the bundles its event needs.
    """
    if payload.get("schemaVersion") != 5:
        raise ManifestError("manifest schemaVersion must be 5")
    model = payload.get("model")
    if model not in MODEL_PRODUCTS or payload.get("product") != MODEL_PRODUCTS[model]:
        raise ManifestError("manifest model and product must identify a registered dataset")
    if payload.get("forecastHours") != expected_hours:
        raise ManifestError(f"manifest forecastHours must be {expected_hours}")
    _parse_time(payload.get("runTime"), "runTime")
    bundles = payload.get("bundles")
    if not isinstance(bundles, list) or not bundles:
        raise ManifestError("manifest bundles must be a non-empty list")
    variables: list[str] = []
    paths: set[str] = set()
    for bundle in bundles:
        if not isinstance(bundle, dict):
            raise ManifestError("manifest bundle must be an object")
        variable = bundle.get("variable")
        if not isinstance(variable, str) or not _BUNDLE_VARIABLE_PATTERN.fullmatch(variable):
            raise ManifestError(f"manifest bundle variable is not a bundle name: {variable!r}")
        if variable in variables:
            raise ManifestError(f"manifest contains duplicate bundle variables: {variable}")
        _validate_container_fields(bundle, variable, paths, "")
        if "variants" in bundle:
            variants = bundle["variants"]
            if not isinstance(variants, list) or not variants:
                raise ManifestError(f"manifest bundle variants must be a non-empty list for {variable}")
            for variant in variants:
                _validate_variant_descriptor(variant, variable, paths)
        # A ``video`` block (the retired H.264 companion, docs/format.md) is
        # left unread: published runs and cases still carry it.
        if "poster" in bundle:
            _validate_poster_descriptor(bundle["poster"], variable, paths)
        if "zarr" in bundle:
            _validate_zarr_descriptor(bundle["zarr"], variable, paths)
        if "series" in bundle:
            _validate_zarr_descriptor(bundle["series"], variable, paths, ".series.zarr")
        if "grid" in bundle:
            _validate_grid(bundle["grid"], variable)
        variables.append(variable)
    if "columns" in payload:
        _validate_column_store(payload["columns"], paths)
    if require_core_variables:
        for required in MODEL_CORE_BUNDLES[model]:
            if required not in variables:
                raise ManifestError(f"manifest is missing the required {required} bundle")


def write_bin_manifest(
    path: Path,
    payload: dict[str, Any],
    *,
    force: bool = False,
    expected_hours: int = 120,
    require_core_variables: bool = True,
) -> None:
    validate_bin_manifest(payload, expected_hours=expected_hours, require_core_variables=require_core_variables)
    _write_json_atomic(path, payload, force=force)


def build_latest_pointer(
    run_id: str,
    run_time: datetime,
    *,
    manifest_path: str,
    manifest_crc32: str,
    model: str = "GFS",
    product: str = "pgrb2.0p25",
) -> dict[str, Any]:
    """Build the tiny mutable ``latest.json`` live pointer.

    The pointer is one of a source's two mutable objects, with the live STAC
    Item that names the same run (``xuebuild/liveitem.py``): it names the
    current run and where that run's immutable manifest lives (relative to the
    pointer itself), plus the manifest's CRC32 so clients can fetch the
    manifest through immutable ``?v=`` caching.
    """
    payload = {
        "schemaVersion": 1,
        "model": model,
        "product": product,
        "run": run_id,
        "runTime": iso_z(run_time),
        "manifestPath": manifest_path,
        "manifestCrc32": manifest_crc32,
    }
    validate_latest_pointer(payload)
    return payload


def validate_latest_pointer(payload: dict[str, Any]) -> None:
    if payload.get("schemaVersion") != 1:
        raise ManifestError("latest pointer schemaVersion must be 1")
    model = payload.get("model")
    if model not in MODEL_PRODUCTS or payload.get("product") != MODEL_PRODUCTS[model]:
        raise ManifestError("latest pointer model and product must identify a registered forecast dataset")
    run = payload.get("run")
    if not isinstance(run, str) or len(run) != 10 or not run.isdigit():
        raise ManifestError("latest pointer run must be a YYYYMMDDHH cycle id")
    run_time = _parse_time(payload.get("runTime"), "runTime")
    if run_time.strftime("%Y%m%d%H") != run:
        raise ManifestError("latest pointer runTime does not match the run id")
    manifest_path = payload.get("manifestPath")
    if (
        not isinstance(manifest_path, str)
        or not manifest_path.endswith("manifest.json")
        or manifest_path.startswith(("/", "http:", "https:"))
        or ".." in Path(manifest_path).parts
    ):
        raise ManifestError("latest pointer manifestPath must be a relative manifest.json path")
    crc32 = payload.get("manifestCrc32")
    if not isinstance(crc32, str) or len(crc32) != 8 or any(ch not in "0123456789abcdef" for ch in crc32):
        raise ManifestError("latest pointer manifestCrc32 must be 8 lowercase hex characters")


def write_latest_pointer(path: Path, payload: dict[str, Any]) -> None:
    """Atomically (over)write the live pointer. Unlike the manifests this file
    is mutable by design — replacing it is how a new run goes live — so there
    is no ``--force`` guard."""
    validate_latest_pointer(payload)
    _write_json_atomic(path, payload, force=True)


def write_pointer_to_manifest(
    latest_path: Path, manifest_path: Path, *, run_id: str, run_time: datetime, model: str, product: str
) -> dict[str, Any]:
    """Take a written manifest live: the pointer at ``latest_path`` names it
    relative to itself and carries the CRC32 of its bytes as they are on
    disk, so it is written last."""
    pointer = build_latest_pointer(
        run_id,
        run_time,
        manifest_path=manifest_path.relative_to(latest_path.parent).as_posix(),
        manifest_crc32=crc32_hex(manifest_path.read_bytes()),
        model=model,
        product=product,
    )
    write_latest_pointer(latest_path, pointer)
    return pointer
