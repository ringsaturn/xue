"""``xue era5-series``: an ERA5 hourly single-levels window as the series
files the era5 source converts. ``xue era5-annual``: the annual mean 2 m
temperature anomaly of a run of years as a showcase case, and its area means
as the shell's record module."""

from __future__ import annotations

import argparse
import re
import shlex
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from ..localrun import parse_bbox
from ..sources import source_spec
from .series import convert as convert_era5
from .series import request as request_era5


def _series_arguments(era5_series: argparse.ArgumentParser) -> None:
    era5_series.add_argument(
        "--input",
        type=Path,
        help="a Data Store download (the NetCDF file, or the zip it sends for a request that mixes step types); "
        "without it the window is requested with cdsapi (the key from CDSAPI_KEY or ~/.cdsapirc) and saved "
        "beside the series as era5.<start>.cds.zip",
    )
    era5_series.add_argument("--start", required=True, help="the window's first hour as ISO 8601 UTC; it names the run")
    era5_series.add_argument(
        "--hours", type=int, help="the window's last hour after --start (default: the whole 1440 h axis)"
    )
    era5_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (required to request a window)",
    )
    era5_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    era5_series.add_argument("--force", action="store_true", help="replace series files already in --out")


def _series(arguments: argparse.Namespace, argv: list[str]) -> None:
    try:
        start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
    except ValueError as exc:
        raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
    start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
    bbox = parse_bbox(arguments.bbox) if arguments.bbox else None
    download = arguments.input
    if download is None:
        if bbox is None:
            raise XueError("requesting an ERA5 window needs --bbox (or name a download with --input)")
        hours = arguments.hours if arguments.hours is not None else source_spec("era5").horizon_hours
        download = request_era5(start, hours, bbox, arguments.out / f"era5.{start:%Y%m%d%H}.cds.zip")
    for summary in convert_era5(
        download,
        arguments.out,
        start=start,
        hours=arguments.hours,
        bbox=bbox,
        force=arguments.force,
        command=shlex.join(["xue", *argv]),
    ):
        print(summary.line())


def _annual_arguments(era5_annual: argparse.ArgumentParser) -> None:
    era5_annual.add_argument(
        "--monthly",
        type=Path,
        help="a Zarr array (not a group) of monthly mean 2 m temperature, [month, latitude, longitude] on the "
        "0.25 degree grid from 90N and 0E, the first month the January of the first year; its values times its "
        "scale_factor attribute, where it has one, are degrees Celsius",
    )
    era5_annual.add_argument("--years", help="the first and last year the array holds, both included: 1979-2025")
    era5_annual.add_argument(
        "--output",
        type=Path,
        required=True,
        help="the data root: the case is written into showcase/<case id>/ under it",
    )
    era5_annual.add_argument(
        "--shell",
        type=Path,
        help="also write the area means of the globe and the latitude bands as the shell's record module "
        "(web/src/products/climate/record.ts)",
    )
    era5_annual.add_argument(
        "--sidecar",
        action="store_true",
        help="rewrite only the case's catalog row (case.json) from the manifest already built and the prose "
        "file; takes no --monthly, --years or --shell",
    )


def _annual(arguments: argparse.Namespace, argv: list[str]) -> None:
    # Imported here: the case writer pulls in the store writers and the
    # showcase module, which era5-series never needs.
    from . import annualcase

    if arguments.sidecar:
        if arguments.monthly is not None or arguments.years is not None or arguments.shell is not None:
            raise XueError("--sidecar rewrites the catalog row alone: leave out --monthly, --years and --shell")
        entry = annualcase.write_sidecar(arguments.output)
        print(f"{entry['id']}: catalog row rewritten")
        return
    if arguments.monthly is None or arguments.years is None:
        raise XueError("era5-annual needs --monthly and --years (or --sidecar to rewrite the catalog row alone)")
    match = re.fullmatch(r"(\d{4})-(\d{4})", arguments.years)
    if match is None:
        raise XueError(f"--years {arguments.years!r} is not a first and last year like 1979-2025")
    first_year, last_year = int(match[1]), int(match[2])
    record = annualcase.read_record(arguments.monthly, first_year, last_year)
    if arguments.shell is not None:
        annualcase.write_record_module(arguments.shell, record)
    entry = annualcase.write_case(arguments.output, record)
    print(f"{entry['id']}: {len(record.annual)} years, {entry['byteLength'] / 1e6:.2f} MB")


_COMMANDS: dict[
    str, tuple[Callable[[argparse.ArgumentParser], None], Callable[[argparse.Namespace, list[str]], None]]
] = {
    "era5-series": (_series_arguments, _series),
    "era5-annual": (_annual_arguments, _annual),
}


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    _COMMANDS[command][0](parser)


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    _COMMANDS[arguments.command][1](arguments, argv)
