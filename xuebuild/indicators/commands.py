"""``xue indicators-build`` and ``indicators-context``: the agriculture
indicators and their climate context (docs/indicators.md)."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from .build import build as build_indicators
from .build import parse_round as parse_indicators_round
from .context import update_context


def _build_arguments(indicators_build: argparse.ArgumentParser) -> None:
    indicators_build.add_argument(
        "--sources",
        default="gfs,ecmwf,aifs,ifshres",
        help="comma-separated sources to read (default: gfs,ecmwf,aifs,ifshres)",
    )
    indicators_build.add_argument(
        "--round",
        default="now",
        help="now (the run each live pointer names) or a run, YYYYMMDDHH, read from <source>.<run>/manifest.json",
    )
    indicators_build.add_argument(
        "--output-dir",
        type=Path,
        default=Path("web/public/data/indicators"),
        help="the product root, holding the live index.json, the month files and season/ as the bucket has them",
    )
    indicators_build.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data root the pointers, manifests and stores are read from",
    )
    indicators_build.add_argument(
        "--weights-dir", type=Path, help="where the <grid>.zarr weights stores are (default: <output-dir>/weights)"
    )
    indicators_build.add_argument(
        "--force", action="store_true", help="recompute a run already in the index; it must reproduce its line"
    )
    indicators_build.add_argument("--dry-run", action="store_true", help="compute and report; write nothing")


def _context_arguments(indicators_context: argparse.ArgumentParser) -> None:
    indicators_context.add_argument("--output-dir", type=Path, default=Path("web/public/data/indicators"))
    indicators_context.add_argument(
        "--input", type=Path, help="read the oni.ascii.txt table from this file instead of fetching it"
    )
    indicators_context.add_argument("--dry-run", action="store_true", help="fetch and report; write nothing")


def _build(arguments: argparse.Namespace) -> None:
    report = build_indicators(
        arguments.output_dir,
        sources=tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip())),
        round_run=parse_indicators_round(arguments.round),
        base_url=arguments.base_url,
        weights_dir=arguments.weights_dir,
        force=arguments.force,
        dry_run=arguments.dry_run,
    )
    print(json.dumps(report, indent=2, ensure_ascii=False))
    # A build that could not read a single source has nothing to
    # publish; a green job over a hollow index would hide an outage.
    if report["sources"] and all(source["status"] == "failed" for source in report["sources"]):
        raise XueError("indicators-build: every source failed; see the report")


def _context(arguments: argparse.Namespace) -> None:
    text = arguments.input.read_text(encoding="ascii") if arguments.input else None
    report = update_context(arguments.output_dir, datetime.now(UTC), text=text, dry_run=arguments.dry_run)
    print(json.dumps(report, indent=2))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "indicators-build": (_build_arguments, _build),
    "indicators-context": (_context_arguments, _context),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
