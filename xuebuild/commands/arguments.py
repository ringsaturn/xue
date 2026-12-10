"""Arguments several run commands share: the source, the cycle, the axis and
the round of a rolling window."""

from __future__ import annotations

import argparse
from datetime import UTC, datetime

from ..sources import SOURCES, source_spec

# The longest axis any source publishes — CFSv2's thirty-nine weeks, against
# the 384 hours at most every other forecast reaches. Derived rather than
# written down so a source that reaches further only has to say so once; the
# bound is a typo catcher, and each source rejects an hour off its own axis
# with the axis in the message (`SourceSpec.forecast_hours`).
MAX_FORECAST_HOURS = max(spec.horizon_hours for spec in SOURCES.values())


def forecast_hours(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("hours must be an integer") from exc
    if not 0 <= parsed <= MAX_FORECAST_HOURS:
        raise argparse.ArgumentTypeError(f"hours must be between 0 and {MAX_FORECAST_HOURS}")
    return parsed


def round_name(value: str) -> str:
    """``HHMM`` of a rolling-window round, or ``now`` for the current UTC
    minute."""
    if value == "now":
        return datetime.now(UTC).strftime("%H%M")
    if len(value) != 4 or not value.isdigit() or int(value[:2]) > 23 or int(value[2:]) > 59:
        raise argparse.ArgumentTypeError("round must be HHMM (UTC) or now")
    return value


def common_run_arguments(parser: argparse.ArgumentParser, *, force_help: str) -> None:
    parser.add_argument(
        "--run",
        default="latest",
        help="latest or a UTC cycle in YYYYMMDDHH format; on an observation source, the window's "
        "first hour, or latest for the live window ending at the bucket's newest frame",
    )
    parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour, inclusive; must lie on the model's published axis "
        "(e.g. GFS: hourly to 120, then 3-hourly to 384); defaults to the whole axis "
        "the model publishes (384 for GFS, 360 for the ECMWF models, 18 for HRRR, 84 for RRFS and WOOF-NAM, 120 for GEFS-Aerosols, "
        "6552 for CFSv2, whose axis starts at 6); on an observation "
        "source, the window length in hours (3 for MRMS, its volume, JMA and the CMA mosaic)",
    )
    parser.add_argument("--force", action="store_true", help=force_help)


def model_argument(parser: argparse.ArgumentParser, *, fetched_only: bool = True) -> None:
    """The --model choice. Fetching and building are for the sources with a
    bucket to fetch from — every forecast and the three observation feeds;
    conversion also takes any source's run directory or, for a series-file
    observation, one NetCDF file."""
    choices = tuple(name for name, source in SOURCES.items() if source.fetched or not fetched_only)
    parser.add_argument(
        "--model",
        choices=choices,
        default="gfs",
        help=(
            "data source: NOAA GFS 0.25 degree (hourly), ECMWF IFS open data "
            "(3-hourly, with the ensemble's spreads and 24-hour precipitation probabilities on 00Z and 12Z), "
            "ifs, the same ECMWF IFS open data at 0.1 degree (3-hourly to 144, 6-hourly to 360), "
            "ECMWF AIFS Single open data (6-hourly to 360), "
            "ifshres, ECMWF IFS HRES at 0.1 degree from its native 9 km grid via Open-Meteo "
            "(hourly to 90, 3-hourly to 144, 6-hourly to 360; 00Z and 12Z, fetched through the om2nc tool), "
            "GFS surface flux on the native ~13 km grid (hourly, adds dswrf), "
            "NOAA HRRR over the contiguous US (3 km, a cycle every hour, hourly to 18), "
            "rrfs, NOAA RRFS over the contiguous US with its smoke and dust (3 km, hourly to 84; "
            "00Z, 06Z, 12Z and 18Z), "
            "woofnam, WOOF-NAM by Recast over North America on NCEP grid 218 (12 km, hourly to 84; "
            "00Z, 06Z, 12Z and 18Z; not a NOAA forecast), "
            "gefsaero, NOAA GEFS-Aerosols at 0.25 degree (3-hourly to 120: aerosol optical "
            "depth by species and the surface PM2.5 / PM10), "
            "cmadust, CMA-CW/DUST over Asia at 0.15 degree (hourly to 72, 3-hourly to 168; 00Z and 12Z, "
            "from the WMO WIS2 global caches: surface dust concentration and dust optical depth), "
            "silam, FMI SILAM global air quality at 0.2 degree (hourly from 1 to 72, 3-hourly to 120; 00Z, "
            "from the FMI AWS open data bucket: surface PM2.5 and PM10), "
            "cfs, NCEP CFSv2 seasonal on its T126 Gaussian grid (6-hourly from 6 to 6552 hours, "
            "thirty-nine weeks; 00Z and 12Z), "
            "iconeu, DWD ICON-EU over Europe at 0.0625 degree (hourly to 78, 3-hourly to 120), "
            "arpege, Meteo-France ARPEGE at 0.25 degree (hourly to 48, 3-hourly to 102), "
            "gsm, JMA GSM at 1.25 degree (6-hourly to 132, 12-hourly to 264; 00Z and 12Z, "
            "from GISC Tokyo: no precipitation), "
            "cmageps, the CMA GRAPES GEPS ensemble's centre, quartiles, spreads and precipitation probabilities at 0.25 degree (6-hourly to 360; "
            "00Z and 12Z, from the WMO WIS2 global caches), "
            "NOAA MRMS, the radar mosaic over the contiguous US (an observation every "
            "two minutes; --run names the window's first hour and --hours its length, 3 by default), "
            "mrms3d, its reflectivity volume on 33 levels from 0.5 to 19 km (a frame every ten "
            "minutes at 0.05 degree; a window the same way), "
            "JMA, the precipitation nowcast over Japan (an observation every five minutes, "
            "fetched through the jma-radar tool; a window the same way), "
            "hkonowcast, the Hong Kong Observatory rainfall nowcast over the Pearl River Delta "
            "(the newest issue's four half-hourly accumulations as rates, sampled onto 0.019 x 0.018 degree; "
            "--run names the hour its first frame falls in, and only the newest issue can be fetched), "
            "cwa, the CWA radar composite reflectivity over Taiwan (an observation every ten minutes "
            "at 0.0125 degree, read from the agency's two-week history; a window the same way), "
            "cma, the CMA composite reflectivity mosaic over China (an observation every "
            "six minutes, read out of its daily Zarr archive; "
            "a window the same way"
            + ("" if fetched_only else ", or one NetCDF file the tool wrote")
            + "), himawari, the Himawari-9 10.4 µm infrared window and Dust RGB (an observation every ten "
            "minutes, warped from NOAA's ISatSS tiles onto a 0.04° grid; a window the same way), "
            "himawarijp, the same over Japan alone at 0.01° with the true colour "
            "(only the tiles reaching 24–46°N, 122–148°E), "
            "goeseast / goeswest, the same from GOES-19 and GOES-18 (NOAA's CMIPF full-disk files), "
            "or meteosat, the same from Meteosat-12 FCI on the hour alone (the EUMETSAT Data Store, an "
            "account's EUMETSAT_CONSUMER_KEY / EUMETSAT_CONSUMER_SECRET in the environment)"
            + (
                ""
                if fetched_only
                else "; with no feed, read from the directory a local tool wrote: woof, a Recast WOOF (WRF-ARW) "
                "nest (xue wrf-series), and efas / efaswb, the Copernicus EFAS v5 river discharge forecast "
                "and water balance on its 1/60 degree grid (6-hourly from 6 to 120 hours, xue efas-series), and "
                "era5, the ECMWF ERA5 reanalysis on its 0.25 degree grid (hourly from the window's first hour "
                "to 1440 hours, xue era5-series), and cams, the CAMS global aerosol analyses on their 0.4 degree "
                "grid (3-hourly from the window's first hour to 1440 hours, xue cams-series)"
            )
        ),
    )


def run_hours(arguments: argparse.Namespace) -> int:
    """``--hours`` as given, else the whole axis the model publishes."""
    if arguments.hours is not None:
        return arguments.hours
    return source_spec(arguments.model).horizon_hours
