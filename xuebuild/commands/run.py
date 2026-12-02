"""``xue fetch``, ``build-bin``, ``assemble-run``, ``bundle-groups`` and
``build-local``: a run fetched, encoded, split into groups and put back
together. ``build-bin`` is where the publish order of a run is written down:
fetch, window file, convert, segments, STAC."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from pathlib import Path

from ..assemble import (
    DEFAULT_MAX_GROUPS,
    assemble_run,
    bundle_group_matrix,
    bundle_group_slug,
    missing_bundle_ids,
    partial_manifest_path,
    read_manifest,
)
from ..discover import bundle_input_ids, published_bundle_ids
from ..encoder import convert_bin
from ..errors import ConversionError, XueError
from ..fetch import WINDOW_FILENAME, fetch_run, parse_run, resolve_run, window_summary
from ..localrun import LOCAL_DIRECTORY, build_local_run, parse_bbox
from ..segments import cut_round as cut_round_segments
from ..sources import source_spec
from ..stac import write_run_documents
from .arguments import common_run_arguments, forecast_hours, model_argument, round_name, run_hours


def _fetch_arguments(fetch: argparse.ArgumentParser) -> None:
    common_run_arguments(fetch, force_help="download and replace existing GRIB files")
    model_argument(fetch)
    fetch.add_argument("--raw-dir", type=Path, default=Path("data/raw"))


def _build_bin_arguments(build_bin_parser: argparse.ArgumentParser) -> None:
    common_run_arguments(build_bin_parser, force_help="replace existing bundle and manifest")
    model_argument(build_bin_parser)
    build_bin_parser.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    build_bin_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    build_bin_parser.add_argument("--work-dir", type=Path, default=Path("data/work"))
    build_bin_parser.add_argument("--profile", choices=("quality", "compact", "balanced"), default="quality")
    build_bin_parser.add_argument(
        "--force-download",
        action="store_true",
        help="download GRIB files again even when valid local files exist",
    )
    build_bin_parser.add_argument(
        "--skip-variants",
        action="store_true",
        help="do not build the reduced-resolution variant bundles (the .half tier; on the satellite sources the .quarter tier too)",
    )
    build_bin_parser.add_argument(
        "--xue",
        dest="container",
        action="store_true",
        help="also write each bundle's .xue container (and name it in the manifest) beside its Zarr store, "
        "from the same codes; a build writes the store alone otherwise",
    )
    build_bin_parser.add_argument(
        "--no-series",
        dest="series",
        action="store_false",
        help="do not write the series companion stores (<bundle>.series.zarr) the point-read bundles "
        "would otherwise ship (docs/zarr-profile.md)",
    )
    build_bin_parser.add_argument(
        "--bundles",
        nargs="+",
        metavar="BUNDLE",
        help="build only these bundles (one job of a fanned-out publish): fetch just their inputs, "
        "write a manifest.part.<group>.json beside them instead of manifest.json and a zarr.part.<bundle>.json "
        "in each shared store instead of its group document, and no live pointer",
    )
    build_bin_parser.add_argument(
        "--round",
        type=round_name,
        metavar="HHMM",
        help="one round of a rolling window (the live MRMS feed): write the run into the "
        "<model>.<run>/<HHMM>/ subdirectory, so a rebuild of the same run never overwrites artifacts "
        "a viewer may still be reading, and point the live pointer at that round; now for the current "
        "UTC minute",
    )
    build_bin_parser.add_argument(
        "--segments",
        action="store_true",
        help="with --round: cut every store into clock-aligned segments under <model>.segments/ "
        '(docs/zarr-profile.md, "Segmented stores"), naming again the ones the live round already published',
    )
    build_bin_parser.add_argument(
        "--live-pointer",
        type=Path,
        metavar="PATH",
        help="with --segments: the live pointer (make live-pointer), whose manifestPath places the live round",
    )
    build_bin_parser.add_argument(
        "--live-manifest",
        type=Path,
        metavar="PATH",
        help="with --segments: the live round's manifest (make live-manifest), whose segments are reused",
    )


def _assemble_arguments(assemble_parser: argparse.ArgumentParser) -> None:
    assemble_parser.add_argument("--run", required=True, help="the UTC cycle the parts were built from, YYYYMMDDHH")
    assemble_parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour the parts were built to, inclusive (default: the whole axis the model publishes)",
    )
    assemble_parser.add_argument("--force", action="store_true", help="replace an existing manifest")
    assemble_parser.add_argument(
        "--base-manifest",
        type=Path,
        help=(
            "top up instead of assemble: the run's live manifest, whose entries the parts are merged onto "
            "(a part replaces the live entry for the same bundle)"
        ),
    )
    assemble_parser.add_argument(
        "--base-stores",
        type=Path,
        help=(
            "with --base-manifest: a directory holding the live run's shared group documents at their manifest "
            "paths (<dir>/bundles.zarr/zarr.json, …; make live-store-groups), merged under the parts"
        ),
    )
    assemble_parser.add_argument(
        "--columns",
        type=Path,
        help=(
            "the descriptor ({run, stores, columns}) the columns job left: its store is named in the manifest when it "
            "was cut for this run against these group documents, otherwise a warning and the run has none"
        ),
    )
    model_argument(assemble_parser)
    assemble_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))


def _groups_arguments(groups_parser: argparse.ArgumentParser) -> None:
    model_argument(groups_parser)
    groups_parser.add_argument(
        "--max-jobs",
        type=int,
        default=DEFAULT_MAX_GROUPS,
        help=f"most groups to split the run into (default {DEFAULT_MAX_GROUPS})",
    )
    groups_parser.add_argument(
        "--base-manifest",
        type=Path,
        help=(
            "group only the published bundles this manifest (the run as R2 serves it) lacks — "
            "the top-up's build jobs; prints [] when it lacks none"
        ),
    )


def _local_arguments(local_parser: argparse.ArgumentParser) -> None:
    model_argument(local_parser)
    local_parser.add_argument("--run", required=True, help="the UTC cycle to rebuild, YYYYMMDDHH (not latest)")
    local_parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour, inclusive, on the model's published axis; defaults to the whole axis",
    )
    local_parser.add_argument(
        "--bbox", metavar="W,S,E,N", help="crop to this box in degrees; the whole domain when omitted"
    )
    local_parser.add_argument(
        "--bundles",
        nargs="+",
        metavar="BUNDLE",
        help="build only these bundles (and fetch only their inputs); every published bundle when omitted",
    )
    local_parser.add_argument("--output-dir", type=Path, default=Path("data") / LOCAL_DIRECTORY)
    local_parser.add_argument(
        "--raw-dir",
        type=Path,
        default=Path("data/raw"),
        help=f"raw root; the run's GRIB files land in <raw-dir>/{LOCAL_DIRECTORY}/<model>.<run>/",
    )
    local_parser.add_argument("--work-dir", type=Path, default=Path("data/work"))
    local_parser.add_argument("--profile", choices=("quality", "compact", "balanced"), default="quality")
    local_parser.add_argument(
        "--no-series",
        dest="series",
        action="store_false",
        help="do not derive the series companion stores (<bundle>.series.zarr) of the source's point-read bundles",
    )
    local_parser.add_argument("--force", action="store_true", help="replace an existing local manifest and stores")
    local_parser.add_argument(
        "--force-download",
        action="store_true",
        help="download GRIB files again even when valid local files exist",
    )


def _fetch(arguments: argparse.Namespace) -> None:
    arguments.hours = run_hours(arguments)
    run = resolve_run(arguments.run, hours=arguments.hours, model=arguments.model, raw_root=arguments.raw_dir)
    paths = fetch_run(run, arguments.hours, arguments.raw_dir, force=arguments.force, model=arguments.model)
    print("\n".join(str(path) for path in paths))


def _build_bin(arguments: argparse.Namespace) -> None:
    arguments.hours = run_hours(arguments)
    source = source_spec(arguments.model)
    bundle_ids = tuple(dict.fromkeys(arguments.bundles)) if arguments.bundles else None
    if bundle_ids is not None:
        unknown = [bundle_id for bundle_id in bundle_ids if bundle_id not in published_bundle_ids(source)]
        if unknown:
            raise ConversionError(
                f"{source.manifest_model} publishes {list(published_bundle_ids(source))}, not {unknown}"
            )
    if arguments.round is not None and bundle_ids is not None:
        raise ConversionError("--round builds a whole run; it cannot be combined with --bundles")
    if arguments.segments and (arguments.round is None or not source.observation):
        raise ConversionError("--segments cuts a rolling window's round; it needs --round on an observation source")
    run = resolve_run(arguments.run, hours=arguments.hours, model=arguments.model, raw_root=arguments.raw_dir)
    run_directory = f"{source.id}.{run.id}"
    output_directory = arguments.output_dir / run_directory
    if arguments.round is not None:
        output_directory = output_directory / arguments.round
    if bundle_ids is None:
        raw_root = arguments.raw_dir
        input_ids = None
        # The manifest is immutable and lives inside the run
        # directory; the tiny mutable per-model latest pointer at the
        # data root is what takes a new run live.
        manifest_path = output_directory / "manifest.json"
        # A rolling window's pointer names the round's manifest
        # inside the run directory; the pointer itself stays at the
        # root like every other model's.
        latest_path: Path | None = arguments.output_dir / source.latest_filename if source.latest_filename else None
    else:
        # One group of a fanned-out publish: only these bundles'
        # inputs are fetched, into a raw directory of their own so the
        # narrowed GRIB files are never mistaken for a full fetch of
        # the run, and the manifest written is a part for
        # `assemble-run` to merge — no pointer until then.
        raw_root = arguments.raw_dir / "partial" / bundle_group_slug(bundle_ids)
        input_ids = tuple(
            dict.fromkeys(input_id for bundle_id in bundle_ids for input_id in bundle_input_ids(source, bundle_id))
        )
        manifest_path = partial_manifest_path(output_directory, bundle_ids)
        latest_path = None
    fetch_run(
        run,
        arguments.hours,
        raw_root,
        force=arguments.force_download,
        model=arguments.model,
        input_ids=input_ids,
    )
    window: dict[str, object] | None = None
    if source.observation:
        # What the window holds, beside its manifest: the rolling
        # publish reads the live round's copy to know whether the
        # bucket has a newer frame than the one it last built to.
        window = window_summary(raw_root / run_directory)
        window.update({"run": run.id, "round": arguments.round, "hours": arguments.hours})
        output_directory.mkdir(parents=True, exist_ok=True)
        (output_directory / WINDOW_FILENAME).write_text(json.dumps(window, indent=2) + "\n", encoding="utf-8")
    report = convert_bin(
        raw_root / run_directory,
        output_directory,
        profile=arguments.profile,
        work_root=arguments.work_dir,
        require_complete=True,
        expected_hours=arguments.hours,
        manifest_path=manifest_path,
        latest_path=latest_path,
        run_id=run.id if latest_path is not None else None,
        force=arguments.force,
        skip_variants=arguments.skip_variants,
        model=arguments.model,
        bundle_ids=bundle_ids,
        container=arguments.container,
        series=arguments.series,
        partial=bundle_ids is not None,
    )
    if arguments.segments:
        report["segments"] = cut_round_segments(
            output_directory,
            data_root=arguments.output_dir,
            source_id=source.id,
            latest_path=latest_path,
            live_pointer=arguments.live_pointer,
            live_manifest=arguments.live_manifest,
        )
    report["run"] = run.id
    if arguments.round is not None:
        report["round"] = arguments.round
    if window is not None:
        report["window"] = window
    if latest_path is not None:
        # A whole live run, by either encoder: the STAC face of the
        # manifest just written (docs/stac.md). A piece of a fanned-out
        # publish gets its Item from assemble-run instead.
        report["stac"] = write_run_documents(
            arguments.output_dir,
            source=source,
            manifest_path=manifest_path,
            run_item_copy=arguments.round is None,
        )
    print(json.dumps(report, indent=2))


def _assemble(arguments: argparse.Namespace) -> None:
    arguments.hours = run_hours(arguments)
    # The parts were built from one concrete cycle; nothing here
    # touches the network to find one.
    if arguments.run == "latest":
        raise XueError("assemble-run needs the cycle the parts were built from: --run YYYYMMDDHH")
    run = parse_run(arguments.run, arguments.model)
    report = assemble_run(
        arguments.output_dir,
        model=arguments.model,
        run_id=run.id,
        expected_hours=arguments.hours,
        force=arguments.force,
        base_manifest=arguments.base_manifest,
        base_stores=arguments.base_stores,
        columns=arguments.columns,
    )
    report["stac"] = write_run_documents(
        arguments.output_dir, source=source_spec(arguments.model), manifest_path=Path(report["manifest"])
    )
    print(json.dumps(report, indent=2))


def _groups(arguments: argparse.Namespace) -> None:
    source = source_spec(arguments.model)
    bundle_ids = None
    if arguments.base_manifest is not None:
        bundle_ids = missing_bundle_ids(source, read_manifest(arguments.base_manifest, what="live manifest"))
    print(json.dumps(bundle_group_matrix(source, arguments.max_jobs, bundle_ids)))


def _local(arguments: argparse.Namespace) -> None:
    source = source_spec(arguments.model)
    report = build_local_run(
        arguments.model,
        arguments.run,
        run_hours(arguments),
        bbox=parse_bbox(arguments.bbox) if arguments.bbox else None,
        bundle_ids=tuple(dict.fromkeys(arguments.bundles)) if arguments.bundles else None,
        output_dir=arguments.output_dir / f"{source.id}.{arguments.run}",
        raw_root=arguments.raw_dir / LOCAL_DIRECTORY,
        work_root=arguments.work_dir,
        profile=arguments.profile,
        force=arguments.force,
        force_download=arguments.force_download,
        series=arguments.series,
    )
    print(json.dumps(report, indent=2))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "fetch": (_fetch_arguments, _fetch),
    "build-bin": (_build_bin_arguments, _build_bin),
    "assemble-run": (_assemble_arguments, _assemble),
    "bundle-groups": (_groups_arguments, _groups),
    "build-local": (_local_arguments, _local),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
