"""``xue nexrad-build``, ``nexrad-case`` and ``nexrad-sites``: the WSR-88D
rolling window, a showcase case's radar overlay and the shell's site
table."""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from ..errors import XueError
from ..stac import write_point_product_documents
from .build import build_case as build_nexrad_case
from .build import catch_up as catch_up_nexrad
from .build import load_previous_window as load_previous_nexrad_window
from .build import load_stations as load_nexrad_stations
from .build import shell_sites as nexrad_shell_sites
from .build import write_pointer as write_nexrad_pointer
from .fetch import published_sites as nexrad_published_sites
from .schema import WINDOW_FILENAME as NEXRAD_WINDOW_FILENAME
from .schema import floor_round as floor_nexrad_round
from .schema import parse_round as parse_nexrad_round
from .schema import round_directory as nexrad_round_directory


def _build_arguments(nexrad_build: argparse.ArgumentParser) -> None:
    nexrad_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of five, or now (this minute floored to five)",
    )
    nexrad_build.add_argument(
        "--sites",
        required=True,
        help="comma-separated three-letter site ids (TLX,GWX,…), or `all` for every NEXRAD site in the station table",
    )
    nexrad_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    nexrad_build.add_argument(
        "--offline", action="store_true", help="build from the sweeps already on disk; touch no network"
    )


def _case_arguments(nexrad_case: argparse.ArgumentParser) -> None:
    nexrad_case.add_argument("case", type=Path, help="the case definition: {id, start, end, sites}")
    nexrad_case.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_case.add_argument("--output-dir", type=Path, default=Path("web/public/data/showcase"))
    nexrad_case.add_argument("--offline", action="store_true", help="build from the sweeps already on disk")


def _sites_arguments(nexrad_sites: argparse.ArgumentParser) -> None:
    nexrad_sites.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_sites.add_argument("--output", type=Path, default=Path("web/src/products/radar/sites.json"))


def _build(arguments: argparse.Namespace) -> None:
    moment = floor_nexrad_round(datetime.now(UTC)) if arguments.round == "now" else parse_nexrad_round(arguments.round)
    stations = load_nexrad_stations(arguments.raw_dir, fetch=not arguments.offline)
    sites = (
        sorted(stations)
        if arguments.sites.strip().lower() == "all"
        else [site.strip().upper() for site in arguments.sites.split(",") if site.strip()]
    )
    unknown = [site for site in sites if site not in stations]
    if unknown:
        raise XueError(f"unknown nexrad sites {unknown}")
    built = catch_up_nexrad(
        moment,
        raw_root=arguments.raw_dir,
        output_root=arguments.output_dir,
        stations=stations,
        sites=sites,
        previous=load_previous_nexrad_window(arguments.output_dir),
        fetch=not arguments.offline,
    )
    if not built:
        raise XueError(f"nexrad round {moment:%Y%m%d%H%M} is not newer than the live window")
    report = built[-1]
    moment = datetime.strptime(report["round"], "%Y%m%d%H%M").replace(tzinfo=UTC)
    ok = any(source["ok"] for source in report["sources"])
    pointer = write_nexrad_pointer(arguments.output_dir, moment, report["windowBytes"]) if ok else None
    stac_paths = write_point_product_documents(
        arguments.output_dir,
        product="nexrad",
        index_path=arguments.output_dir / nexrad_round_directory(moment) / NEXRAD_WINDOW_FILENAME,
        live=pointer is not None,
    )
    print(
        json.dumps(
            {
                "round": report["round"],
                "built": [entry["round"] for entry in built],
                "stores": report["stores"],
                "rounds": len(report["window"]["rounds"]),
                "sites": len(report["window"]["sites"]),
                "sources": report["sources"],
                "pointer": None if pointer is None else str(pointer),
                "stac": stac_paths,
            },
            indent=2,
        )
    )


def _case(arguments: argparse.Namespace) -> None:
    case = json.loads(arguments.case.read_text(encoding="utf-8"))
    report = build_nexrad_case(
        start=datetime.fromisoformat(case["start"]),
        end=datetime.fromisoformat(case["end"]),
        sites=list(case["sites"]),
        raw_root=arguments.raw_dir,
        output_root=arguments.output_dir / case["id"] / "radar",
        fetch=not arguments.offline,
    )
    print(
        json.dumps(
            {
                "case": case["id"],
                "rounds": len(report["window"]["rounds"]),
                "stores": report["stores"],
                "sources": report["sources"],
            },
            indent=2,
        )
    )


def _sites(arguments: argparse.Namespace) -> None:
    day = datetime.now(UTC) - timedelta(days=1)
    table = nexrad_shell_sites(load_nexrad_stations(arguments.raw_dir), nexrad_published_sites("n0b", day))
    rows = ",\n".join(f"  {json.dumps(row)}" for row in table)
    arguments.output.write_text(f"[\n{rows}\n]\n", encoding="utf-8")
    print(json.dumps({"sites": len(table), "output": str(arguments.output)}))


_COMMANDS: dict[str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace], None]]] = {
    "nexrad-build": (_build_arguments, _build),
    "nexrad-case": (_case_arguments, _case),
    "nexrad-sites": (_sites_arguments, _sites),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments)
