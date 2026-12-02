"""``xue alerts-build``, ``alerts-archive`` and ``alerts-areas``: a round of
the weather warning services, its monthly archive and the boundary sets
(docs/alerts.md)."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from .archive import archive_round as archive_alerts_round
from .areas import SETS as ALERTS_AREA_SETS
from .areas import build_area_set as build_alerts_area_set
from .boxes import DATA_ORIGIN as ALERTS_DATA_ORIGIN
from .build import build_product as build_alerts_product
from .build import load_previous_index as load_previous_alerts_index
from .fetch import fetch_round as fetch_alerts_round
from .networks import NETWORKS as ALERTS_NETWORKS
from .schema import floor_round as floor_alerts_round
from .schema import parse_round as parse_alerts_round


def _build_arguments(alerts_build: argparse.ArgumentParser) -> None:
    alerts_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of five, or now (this minute floored to five)",
    )
    alerts_build.add_argument(
        "--networks",
        help=f"comma-separated networks to fetch (default: all of {', '.join(network.id for network in ALERTS_NETWORKS)}); "
        "the others carry the previous round's alerts over",
    )
    alerts_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    alerts_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    alerts_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, against which ended[] is measured and from whose network files a failed "
        "network carries over (default: the one the local latest-alerts.json names, if any; `make live-alerts-index` "
        "fetches the live one and its files)",
    )
    alerts_build.add_argument(
        "--areas-base-url",
        default=ALERTS_DATA_ORIGIN,
        help="the data origin a boundary set's bbox file is fetched from when the raw directory's alerts-areas/ "
        "lacks it (not with --offline)",
    )
    alerts_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    alerts_build.add_argument(
        "--force", action="store_true", help="rebuild a round whose index exists, and fetch it again"
    )


def _archive_arguments(alerts_archive: argparse.ArgumentParser) -> None:
    alerts_archive.add_argument("--round", required=True, help="the round just published, YYYYMMDDHHMM")
    alerts_archive.add_argument(
        "--output-dir", type=Path, default=Path("web/public/data"), help="where the round and the one before it are"
    )
    alerts_archive.add_argument(
        "--archive-dir",
        type=Path,
        default=Path("data/alerts-archive"),
        help="the publisher's persistent archive state: the journal and alerts/archive/ as published",
    )
    alerts_archive.add_argument(
        "--base-url",
        default=ALERTS_DATA_ORIGIN,
        help="the data origin the published catalog and missing months are read from",
    )
    alerts_archive.add_argument(
        "--offline", action="store_true", help="read no published catalog; the archive directory's own stands for it"
    )
    alerts_archive.add_argument("--compact", action="store_true", help="fold the journal now, whatever the hour")


def _areas_arguments(alerts_areas: argparse.ArgumentParser) -> None:
    alerts_areas.add_argument("--set", required=True, choices=tuple(ALERTS_AREA_SETS), dest="area_set")
    alerts_areas.add_argument(
        "--source", type=Path, required=True, help="the directory holding the release's shapefiles or zips"
    )
    alerts_areas.add_argument(
        "--version",
        required=True,
        help="the day the set is built, YYYYMMDD (a letter after it for a second build that day)",
    )
    alerts_areas.add_argument("--output", type=Path, default=Path("web/public/data/alerts-areas"))


def _build(arguments: argparse.Namespace) -> None:
    moment = floor_alerts_round(datetime.now(UTC)) if arguments.round == "now" else parse_alerts_round(arguments.round)
    alerts_networks = None
    if arguments.networks:
        known = tuple(network.id for network in ALERTS_NETWORKS)
        alerts_networks = tuple(dict.fromkeys(item.strip() for item in arguments.networks.split(",") if item.strip()))
        unknown = [item for item in alerts_networks if item not in known]
        if unknown:
            raise XueError(f"unknown alerts networks {unknown}; choose from {', '.join(known)}")
    previous = load_previous_alerts_index(arguments.previous_index, arguments.output_dir)
    if not arguments.offline:
        fetch_alerts_round(
            arguments.raw_dir, moment, previous_index=previous, networks=alerts_networks, force=arguments.force
        )
    report = build_alerts_product(
        moment,
        arguments.raw_dir,
        arguments.output_dir,
        previous_index=previous,
        force=arguments.force,
        areas_base_url=None if arguments.offline else arguments.areas_base_url,
    )
    print(json.dumps(report, indent=2, ensure_ascii=False))


def _archive(arguments: argparse.Namespace) -> None:
    report = archive_alerts_round(
        arguments.output_dir,
        arguments.archive_dir,
        parse_alerts_round(arguments.round),
        base_url=None if arguments.offline else arguments.base_url,
        compact=arguments.compact,
    )
    print(json.dumps(report, indent=2, ensure_ascii=False))


def _areas(arguments: argparse.Namespace) -> None:
    report = build_alerts_area_set(arguments.area_set, arguments.source, arguments.version, arguments.output)
    print(json.dumps(report, indent=2, ensure_ascii=False))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "alerts-build": (_build_arguments, _build),
    "alerts-archive": (_archive_arguments, _archive),
    "alerts-areas": (_areas_arguments, _areas),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
