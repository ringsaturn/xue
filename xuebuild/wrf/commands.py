"""``xue wrf-series``: one domain of a Recast WOOF run as the series files
the woof source converts."""

from __future__ import annotations

import argparse
import shlex
from pathlib import Path

from .series import convert_run


def add_arguments(command: str, wrf_series: argparse.ArgumentParser) -> None:
    wrf_series.add_argument("run_dir", type=Path, help="the run directory holding experiment.toml and run/wrfout/")
    wrf_series.add_argument("--domain", default="d04", help="the nest to convert, as its files name it (default d04)")
    wrf_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    wrf_series.add_argument(
        "--step", type=float, default=0.005, help="cell size of the regular grid in degrees (default 0.005)"
    )
    wrf_series.add_argument("--force", action="store_true", help="replace series files already in --out")
    wrf_series.add_argument("--bucket-mm", type=float, help="WRF namelist bucket size in mm if wrfout omits BUCKET_MM")


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    for summary in convert_run(
        arguments.run_dir,
        arguments.domain,
        arguments.out,
        step=arguments.step,
        force=arguments.force,
        bucket_mm=arguments.bucket_mm,
        command=shlex.join(["xue", *argv]),
    ):
        print(summary.line())
