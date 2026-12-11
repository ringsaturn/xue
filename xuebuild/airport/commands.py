"""``xue airport-build``, ``airport-images`` and ``airport-climate-build``:
the METAR and TAF rounds, the airport pages' share cards and their climate."""

from __future__ import annotations

import argparse
import json
import os
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from ..tc import images as tc_images
from . import images as airport_images
from .build import build_product as build_airport_product
from .build import load_previous_index as load_previous_airport_index
from .climate import build_edition, fetch_reports
from .climateschema import parse_years
from .fetch import fetch_round as fetch_airport_round
from .schema import floor_round as floor_airport_round
from .schema import parse_round as parse_airport_round


def _images_arguments(airport_images_parser: argparse.ArgumentParser) -> None:
    airport_images_parser.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the live card index is read from",
    )
    airport_images_parser.add_argument("--airports", type=Path, default=Path("web/tooling/airports.json"))
    airport_images_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    airport_images_parser.add_argument("--cache-dir", type=Path, default=Path("data/cache/naturalearth"))
    airport_images_parser.add_argument("--force", action="store_true", help="draw every card again")


def _build_arguments(airport_build: argparse.ArgumentParser) -> None:
    airport_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of ten, or now (this minute floored to ten)",
    )
    airport_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    airport_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    airport_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose history.jsonl this round merges onto (default: the one the "
        "local latest-airport.json names, if any; `make live-airport-index` fetches the live one and its history)",
    )
    airport_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    airport_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    airport_build.add_argument(
        "--force-download", action="store_true", help="fetch every source again, station table included"
    )


def _images(arguments: argparse.Namespace) -> None:
    airports = airport_images.load_list(arguments.airports)
    live = airport_images.live_index(arguments.base_url)
    todo, _ = airport_images.plan(live, airport_images.subjects(airports), arguments.force)
    # The map and matplotlib are loaded only when something is drawn.
    draw = (
        airport_images.painter_draw(airport_images.AirportPainter(tc_images.Land.load(arguments.cache_dir)))
        if todo
        else (lambda subject: b"")
    )
    report = airport_images.run(airports, live, arguments.output_dir, draw, force=arguments.force)
    print(json.dumps(report, indent=2))


def _build(arguments: argparse.Namespace) -> None:
    if arguments.round == "now":
        moment = floor_airport_round(datetime.now(UTC))
    else:
        moment = parse_airport_round(arguments.round)
    if not arguments.offline:
        fetch_airport_round(arguments.raw_dir, moment, force=arguments.force_download)
    previous = load_previous_airport_index(arguments.previous_index, arguments.output_dir)
    report = build_airport_product(
        moment,
        arguments.raw_dir,
        arguments.output_dir,
        previous_index=previous,
        force=arguments.force,
    )
    print(json.dumps(report, indent=2))


def _climate_arguments(climate: argparse.ArgumentParser) -> None:
    climate.add_argument("--years", required=True, help="the whole calendar years counted, YYYY-YYYY")
    climate.add_argument(
        "--revision", type=int, default=1, help="2 or more for another build of years already published"
    )
    climate.add_argument("--airports", type=Path, default=Path("web/tooling/airports.json"))
    climate.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    climate.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    climate.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) // 2))
    climate.add_argument("--offline", action="store_true", help="build from the reports already on disk")


def _climate(arguments: argparse.Namespace) -> None:
    edition = parse_years(arguments.years, arguments.revision)
    airports = airport_images.load_list(arguments.airports)
    if not arguments.offline:
        fetch_reports(arguments.raw_dir, [airport["icao"] for airport in airports], edition)
    report = build_edition(airports, edition, arguments.raw_dir, arguments.output_dir, jobs=arguments.jobs)
    print(json.dumps(report, indent=2))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "airport-images": (_images_arguments, _images),
    "airport-build": (_build_arguments, _build),
    "airport-climate-build": (_climate_arguments, _climate),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
