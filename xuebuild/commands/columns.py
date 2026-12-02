"""``xue build-columns``, ``column-inputs`` and ``columns-missing``: a built
run's column store (docs/zarr-profile.md)."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from pathlib import Path

from ..assemble import read_manifest
from ..columnbuild import build_columns, column_inputs, columns_missing
from ..errors import XueError
from ..fetch import parse_run
from ..sources import source_spec
from ..stac import write_run_documents
from .arguments import model_argument


def _build_arguments(columns_parser: argparse.ArgumentParser) -> None:
    columns_parser.add_argument("--run", required=True, help="the UTC cycle whose manifest is on disk, YYYYMMDDHH")
    columns_parser.add_argument("--jobs", type=int, default=None, help="shards cut at once (default: one per core)")
    columns_parser.add_argument(
        "--dry", action="store_true", help="check the inputs and print the arrays; write nothing"
    )
    model_argument(columns_parser)
    columns_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))


def _inputs_arguments(inputs_parser: argparse.ArgumentParser) -> None:
    inputs_parser.add_argument("--manifest", type=Path, required=True, help="the run's manifest")


def _missing_arguments(missing_parser: argparse.ArgumentParser) -> None:
    model_argument(missing_parser)
    missing_parser.add_argument("--base-manifest", type=Path, required=True, help="the run's manifest as published")


def _build(arguments: argparse.Namespace) -> None:
    if arguments.jobs is not None and arguments.jobs < 1:
        raise XueError("--jobs must be at least 1")
    run = parse_run(arguments.run, arguments.model)
    report = build_columns(
        arguments.output_dir, model=arguments.model, run_id=run.id, jobs=arguments.jobs, dry=arguments.dry
    )
    if "manifest" in report:
        report["stac"] = write_run_documents(
            arguments.output_dir, source=source_spec(arguments.model), manifest_path=Path(report["manifest"])
        )
    print(json.dumps(report, indent=2))


def _inputs(arguments: argparse.Namespace) -> None:
    for path in column_inputs(read_manifest(arguments.manifest)):
        print(path)


def _missing(arguments: argparse.Namespace) -> None:
    live = read_manifest(arguments.base_manifest, what="live manifest")
    print("true" if columns_missing(source_spec(arguments.model), live) else "false")


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "build-columns": (_build_arguments, _build),
    "column-inputs": (_inputs_arguments, _inputs),
    "columns-missing": (_missing_arguments, _missing),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
