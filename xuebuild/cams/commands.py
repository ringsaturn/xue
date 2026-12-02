"""``xue cams-series``: a window of CAMS global aerosol analyses as the
series files the cams source converts."""

from __future__ import annotations

import argparse
import shlex
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from ..localrun import parse_bbox
from ..sources import source_spec
from .series import convert as convert_cams
from .series import request as request_cams


def add_arguments(command: str, cams_series: argparse.ArgumentParser) -> None:
    cams_series.add_argument(
        "--input",
        type=Path,
        help="a Data Store download (the zip of NetCDF it sends); without it the window is requested with cdsapi "
        "(the key from CDSAPI_KEY or ~/.cdsapirc) and saved beside the series as cams.<start>.ads.zip",
    )
    cams_series.add_argument(
        "--start", required=True, help="the window's first hour as ISO 8601 UTC, a multiple of 3 h; it names the run"
    )
    cams_series.add_argument(
        "--hours", type=int, help="the window's last hour after --start (default: the whole 1440 h axis)"
    )
    cams_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (required to request a window)",
    )
    cams_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    cams_series.add_argument("--force", action="store_true", help="replace series files already in --out")


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    try:
        start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
    except ValueError as exc:
        raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
    start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
    bbox = parse_bbox(arguments.bbox) if arguments.bbox else None
    download = arguments.input
    if download is None:
        if bbox is None:
            raise XueError("requesting a CAMS window needs --bbox (or name a download with --input)")
        hours = arguments.hours if arguments.hours is not None else source_spec("cams").horizon_hours
        download = request_cams(start, hours, bbox, arguments.out / f"cams.{start:%Y%m%d%H}.ads.zip")
    for summary in convert_cams(
        download,
        arguments.out,
        start=start,
        hours=arguments.hours,
        bbox=bbox,
        force=arguments.force,
        command=shlex.join(["xue", *argv]),
    ):
        print(summary.line())
