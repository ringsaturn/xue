"""``xue synop-build``: one round of the surface station networks."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from .build import build_product as build_synop_product
from .build import load_previous_index as load_previous_synop_index
from .fetch import fetch_round as fetch_synop_round
from .networks import NETWORKS as SYNOP_NETWORKS
from .schema import floor_round as floor_synop_round
from .schema import parse_round as parse_synop_round


def add_arguments(command: str, synop_build: argparse.ArgumentParser) -> None:
    synop_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of ten, or now (this minute floored to ten)",
    )
    synop_build.add_argument(
        "--networks",
        help=f"comma-separated networks to fetch (default: all of {', '.join(network.id for network in SYNOP_NETWORKS)}); "
        "the others carry their history over",
    )
    synop_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    synop_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    synop_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose network files this round merges onto (default: the one the "
        "local latest-synop.json names, if any; `make live-synop-index` fetches the live one and its files)",
    )
    synop_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    synop_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    synop_build.add_argument(
        "--force-download", action="store_true", help="fetch every source again, station tables included"
    )


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    moment = floor_synop_round(datetime.now(UTC)) if arguments.round == "now" else parse_synop_round(arguments.round)
    networks = None
    if arguments.networks:
        known = tuple(network.id for network in SYNOP_NETWORKS)
        networks = tuple(dict.fromkeys(item.strip() for item in arguments.networks.split(",") if item.strip()))
        unknown = [item for item in networks if item not in known]
        if unknown:
            raise XueError(f"unknown synop networks {unknown}; choose from {', '.join(known)}")
    previous = load_previous_synop_index(arguments.previous_index, arguments.output_dir)
    if not arguments.offline:
        fetch_synop_round(
            arguments.raw_dir,
            moment,
            previous_index=previous,
            networks=networks,
            force=arguments.force_download,
        )
    report = build_synop_product(
        moment,
        arguments.raw_dir,
        arguments.output_dir,
        previous_index=previous,
        force=arguments.force,
    )
    print(json.dumps(report, indent=2, ensure_ascii=False))
