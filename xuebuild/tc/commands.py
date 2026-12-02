"""``xue tc-build``, ``tc-archive`` and ``tc-images``: the hourly tropical
cyclone product, its monthly archive and the static pages' pictures."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from . import images as tc_images
from .archive import MONTH as TC_MONTH
from .archive import Archive as TcArchive
from .archive import BestMatcher as TcBestMatcher
from .archive import rekey as tc_rekey
from .backfill import SOURCES as TC_BACKFILL_SOURCES
from .backfill import backfill as tc_backfill
from .build import ECMWF_OWN_NUMBERING as TC_ECMWF_OWN_NUMBERING
from .build import build_product as build_tc_product
from .build import load_previous_index as load_previous_tc_index
from .fetch import SOURCE_IDS as TC_SOURCE_IDS
from .fetch import fetch_sources as fetch_tc_sources
from .harvest import GENESIS_HOURS as TC_GENESIS_HOURS
from .harvest import LOOKBACK_HOURS as TC_LOOKBACK_HOURS
from .harvest import harvest_ibtracs as tc_harvest_ibtracs
from .harvest import harvest_issues as tc_harvest_issues
from .schema import parse_issue as parse_tc_issue
from .score import score_stale as tc_score_stale


def _build_arguments(tc_build: argparse.ArgumentParser) -> None:
    tc_build.add_argument(
        "--issue",
        default="now",
        help="the aggregation hour, YYYYMMDDHH in UTC, or now (the current hour); one directory per hour",
    )
    tc_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    tc_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_build.add_argument(
        "--sources",
        help=f"comma-separated subset of the sources to build from (default: all of {','.join(TC_SOURCE_IDS)})",
    )
    tc_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous hour's index.json, whose system ids carry over (default: the one the local "
        "latest-tc.json names, if any; `make live-tc-index` fetches the live one)",
    )
    tc_build.add_argument("--offline", action="store_true", help="build from what is already fetched; touch no network")
    tc_build.add_argument("--force", action="store_true", help="rebuild an issue whose directory exists")
    tc_build.add_argument("--force-download", action="store_true", help="fetch every source again")


def _archive_arguments(tc_archive: argparse.ArgumentParser) -> None:
    tc_archive.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the hourly issues and the published archive are read from",
    )
    tc_archive.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_archive.add_argument(
        "--offline",
        action="store_true",
        help="work on the archive already under --output-dir; read nothing from --base-url",
    )
    tc_archive.add_argument("--lookback", type=int, default=TC_LOOKBACK_HOURS, help="hours of issues to harvest")
    tc_archive.add_argument(
        "--genesis",
        type=int,
        default=TC_GENESIS_HOURS,
        help="hours to read back for a newly numbered system's earlier forecasts",
    )
    tc_archive.add_argument("--no-ibtracs", action="store_true", help="leave the season best tracks to the next run")
    tc_archive.add_argument(
        "--no-score",
        action="store_true",
        help="leave the track-error scores of the seasons this run changed to the next run",
    )
    tc_archive.add_argument(
        "--rescore",
        help="comma-separated seasons to score again even when nothing they depend on changed",
    )
    tc_archive.add_argument(
        "--backfill",
        help=f"instead of harvesting, backfill from these comma-separated sources: {','.join(TC_BACKFILL_SOURCES)}",
    )
    tc_archive.add_argument(
        "--rekey",
        action="store_true",
        help="instead of harvesting, move the archived ECMWF tracks of the basins where ECMWF numbers storms "
        "itself onto the storm their start lies on, for the months --from to --to",
    )
    tc_archive.add_argument("--from", dest="first", help="first month to backfill, YYYY-MM")
    tc_archive.add_argument("--to", dest="last", help="last month to backfill, YYYY-MM (default: the current one)")
    tc_archive.add_argument(
        "--ibtracs-csv",
        type=Path,
        help="backfill ibtracs from this copy of the CSV instead of downloading it; --from and --to name its seasons by year",
    )


def _images_arguments(tc_images_parser: argparse.ArgumentParser) -> None:
    tc_images_parser.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the archive and the live picture index are read from",
    )
    tc_images_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_images_parser.add_argument("--cache-dir", type=Path, default=Path("data/cache/naturalearth"))
    tc_images_parser.add_argument("--force", action="store_true", help="draw every picture again")


def _build(arguments: argparse.Namespace) -> None:
    if arguments.issue == "now":
        issue = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    else:
        issue = parse_tc_issue(arguments.issue)
    sources = TC_SOURCE_IDS
    if arguments.sources:
        sources = tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip()))
        unknown = [item for item in sources if item not in TC_SOURCE_IDS]
        if unknown:
            raise XueError(f"unknown tc sources {unknown}; choose from {', '.join(TC_SOURCE_IDS)}")
    if not arguments.offline:
        fetch_tc_sources(arguments.raw_dir, issue, sources, force=arguments.force_download)
    previous = load_previous_tc_index(arguments.previous_index, arguments.output_dir)
    report = build_tc_product(
        issue,
        arguments.raw_dir,
        arguments.output_dir,
        sources=sources,
        previous_index=previous,
        force=arguments.force,
    )
    print(json.dumps(report, indent=2))


def _archive(arguments: argparse.Namespace) -> None:
    archive = TcArchive.open(arguments.output_dir, None if arguments.offline else arguments.base_url)
    if arguments.rekey:
        last = arguments.last or datetime.now(UTC).strftime("%Y-%m")
        if not arguments.first or not TC_MONTH.match(arguments.first) or not TC_MONTH.match(last):
            raise XueError("--rekey needs --from (and optionally --to) as YYYY-MM")
        months = sorted(m["month"] for m in archive.catalog["months"] if arguments.first <= m["month"] <= last)
        report = {
            "rekey": tc_rekey(
                archive, TcBestMatcher(archive), months, {"ecmwf", "ecmwfens"}, set(TC_ECMWF_OWN_NUMBERING)
            )
        }
    elif arguments.backfill:
        sources = tuple(dict.fromkeys(item.strip() for item in arguments.backfill.split(",") if item.strip()))
        unknown = [item for item in sources if item not in TC_BACKFILL_SOURCES]
        if unknown:
            raise XueError(f"unknown backfill sources {unknown}; choose from {', '.join(TC_BACKFILL_SOURCES)}")
        last = arguments.last or datetime.now(UTC).strftime("%Y-%m")
        if not arguments.first or not TC_MONTH.match(arguments.first) or not TC_MONTH.match(last):
            raise XueError("--backfill needs --from (and optionally --to) as YYYY-MM")
        if arguments.first > last:
            raise XueError("--from is after --to")
        report = {"backfill": tc_backfill(archive, sources, arguments.first, last, ibtracs_csv=arguments.ibtracs_csv)}
    else:
        if arguments.offline:
            raise XueError("harvesting reads the published issues; --offline is for --backfill only")
        report = {
            "harvest": tc_harvest_issues(
                archive,
                arguments.base_url,
                datetime.now(UTC),
                lookback=arguments.lookback,
                genesis=arguments.genesis,
            )
        }
        if not arguments.no_ibtracs:
            report["ibtracs"] = tc_harvest_ibtracs(archive)
    catalog = archive.write()
    if not arguments.no_score:
        rescore = [int(item) for item in arguments.rescore.split(",")] if arguments.rescore else None
        report["score"] = tc_score_stale(archive, seasons=rescore)
        catalog = archive.catalog
    report["written"] = archive.written
    report["months"] = len(catalog["months"])
    report["seasons"] = len(catalog["seasons"])
    print(json.dumps(report, indent=2))


def _images(arguments: argparse.Namespace) -> None:
    seasons = tc_images.published_seasons(arguments.base_url)
    live = tc_images.live_index(arguments.base_url)
    todo, _ = tc_images.plan(live, tc_images.subjects(seasons), arguments.force)
    # The map and matplotlib are loaded only when something is drawn.
    draw = (
        tc_images.painter_draw(tc_images.Painter(tc_images.Land.load(arguments.cache_dir)))
        if todo
        else (lambda subject, kind: b"")
    )
    report = tc_images.run(seasons, live, arguments.output_dir, draw, force=arguments.force)
    print(json.dumps(report, indent=2))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "tc-build": (_build_arguments, _build),
    "tc-archive": (_archive_arguments, _archive),
    "tc-images": (_images_arguments, _images),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
