"""``xue efas-series``: one EFAS v5 dis06 GRIB as the series files the efas
and efaswb sources convert."""

from __future__ import annotations

import argparse
import shlex
from datetime import UTC, datetime
from pathlib import Path

from ..errors import XueError
from ..localrun import parse_bbox
from .series import convert as convert_efas


def add_arguments(command: str, efas_series: argparse.ArgumentParser) -> None:
    efas_series.add_argument("grib", type=Path, help="the EFAS GRIB2 file, every message dis06 on the EFAS grid")
    efas_series.add_argument(
        "--model",
        choices=("efas", "efaswb"),
        default="efas",
        help="efas, a HRES forecast cycle (default); efaswb, the water balance",
    )
    efas_series.add_argument(
        "--thresholds",
        type=Path,
        required=True,
        help="directory holding the four EFAS v5.1 return levels, flood_threshold_efas_v5.1_rl_{1.5,2.0,5.0,20.0}.nc",
    )
    efas_series.add_argument(
        "--upstream", type=Path, required=True, help="the EFAS v5 upstream area map (ec_upArea, m²)"
    )
    efas_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    efas_series.add_argument(
        "--start",
        help="the run as ISO 8601 UTC: required for the water balance, which has no cycle (its frames are the "
        "six-hour means ending 6 ... --hours hours later); optional for a forecast, whose cycle it must repeat",
    )
    efas_series.add_argument("--hours", type=int, help="the last forecast hour written (default: the whole 120 h axis)")
    efas_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (default: the whole EFAS grid)",
    )
    efas_series.add_argument("--force", action="store_true", help="replace series files already in --out")


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    start = None
    if arguments.start:
        try:
            start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
        except ValueError as exc:
            raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
        start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
    for summary in convert_efas(
        arguments.grib,
        arguments.thresholds,
        arguments.upstream,
        arguments.out,
        model=arguments.model,
        start=start,
        hours=arguments.hours,
        bbox=parse_bbox(arguments.bbox) if arguments.bbox else None,
        force=arguments.force,
        command=shlex.join(["xue", *argv]),
    ):
        print(summary.line())
