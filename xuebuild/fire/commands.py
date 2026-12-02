"""``xue fire-build``: one round of the NASA FIRMS active fire files."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from .build import build_product as build_fire_product
from .build import load_previous_index as load_previous_fire_index
from .fetch import fetch_round as fetch_fire_round
from .schema import WINDOW_HOURS as FIRE_WINDOW_HOURS
from .schema import floor_round as floor_fire_round
from .schema import parse_round as parse_fire_round
from .sensors import SOURCES as FIRE_SOURCES


def add_arguments(command: str, fire_build: argparse.ArgumentParser) -> None:
    fire_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHH00 in UTC, or now (this hour)",
    )
    fire_build.add_argument(
        "--sources",
        help=f"comma-separated FIRMS files to fetch (default: all of {', '.join(source.id for source in FIRE_SOURCES)}); "
        "the others' sensors carry their history over",
    )
    fire_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    fire_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    fire_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose sensor files this round merges onto (default: the one the "
        "local latest-fire.json names, if any; `make live-fire-index` fetches the live one and its files)",
    )
    fire_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    fire_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    fire_build.add_argument("--force-download", action="store_true", help="fetch every file again")
    fire_build.add_argument(
        "--window-hours",
        type=int,
        default=FIRE_WINDOW_HOURS,
        help=f"how far back the round's files reach (default: {FIRE_WINDOW_HOURS}, the live product's seven days); "
        "a showcase case's round holds its whole event",
    )


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    moment = floor_fire_round(datetime.now(UTC)) if arguments.round == "now" else parse_fire_round(arguments.round)
    fire_sources = None
    if arguments.sources:
        known = tuple(source.id for source in FIRE_SOURCES)
        fire_sources = tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip()))
        unknown = [item for item in fire_sources if item not in known]
        if unknown:
            raise XueError(f"unknown fire sources {unknown}; choose from {', '.join(known)}")
    previous = load_previous_fire_index(arguments.previous_index, arguments.output_dir)
    if not arguments.offline:
        fetch_fire_round(arguments.raw_dir, moment, sources=fire_sources, force=arguments.force_download)
    report = build_fire_product(
        moment,
        arguments.raw_dir,
        arguments.output_dir,
        previous_index=previous,
        force=arguments.force,
        window_hours=arguments.window_hours,
    )
    print(json.dumps(report, indent=2, ensure_ascii=False))
