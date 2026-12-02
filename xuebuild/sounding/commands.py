"""``xue sounding-build``: one hour of radiosonde bulletins."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from .build import build_product as build_sounding_product
from .build import load_previous_index as load_previous_sounding_index
from .build import previous_watermarks as sounding_watermarks
from .fetch import DEFAULT_SOURCES as SOUNDING_SOURCE_IDS
from .fetch import fetch_sources as fetch_sounding_sources
from .fetch import is_source as is_sounding_source
from .schema import parse_issue as parse_sounding_issue


def add_arguments(command: str, sounding_build: argparse.ArgumentParser) -> None:
    sounding_build.add_argument(
        "--issue",
        default="now",
        help="the aggregation hour, YYYYMMDDHH in UTC, or now (the current hour); one directory per hour",
    )
    sounding_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    sounding_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    sounding_build.add_argument(
        "--sources",
        help=f"comma-separated sources to build from: the gateways, wis2 (every national WIS2 node with a TEMP "
        f"topic, discovered each hour), one wis2:<centre>, or meteofrance (Météo-France's open-data files) "
        f"(default: {','.join(SOUNDING_SOURCE_IDS)})",
    )
    sounding_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous hour's index.json, whose watermark bounds the fetch and whose soundings.jsonl carries "
        "forward the stations with no new ascent (default: the one the local latest-sounding.json names, if any; "
        "`make live-sounding-index` fetches the live one and its soundings.jsonl)",
    )
    sounding_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    sounding_build.add_argument("--force", action="store_true", help="rebuild an issue whose directory exists")
    sounding_build.add_argument(
        "--force-download", action="store_true", help="list and fetch each source again, ignoring the watermark"
    )


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    if arguments.issue == "now":
        issue = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    else:
        issue = parse_sounding_issue(arguments.issue)
    sources = SOUNDING_SOURCE_IDS
    if arguments.sources:
        sources = tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip()))
        unknown = [item for item in sources if not is_sounding_source(item)]
        if unknown:
            raise XueError(
                f"unknown sounding sources {unknown}; choose from {', '.join(SOUNDING_SOURCE_IDS)} or wis2:<centre>"
            )
    previous = load_previous_sounding_index(arguments.previous_index, arguments.output_dir)
    if not arguments.offline:
        fetch_sounding_sources(
            arguments.raw_dir,
            issue,
            sources,
            watermarks=None if arguments.force_download else sounding_watermarks(previous),
            force=arguments.force_download,
        )
    report = build_sounding_product(
        issue,
        arguments.raw_dir,
        arguments.output_dir,
        sources=sources,
        previous_index=previous,
        force=arguments.force,
    )
    print(json.dumps(report, indent=2))
