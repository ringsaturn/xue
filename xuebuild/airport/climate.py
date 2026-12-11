"""``xue airport-climate-build``: ten years of routine METAR temperatures at
the airports with a page, reduced to what a day usually reads
(``docs/airport-climate.md``).

The reports come from the Iowa Environmental Mesonet's archive, one request
per airport, kept under the raw directory; the edition is a pure function of
them and of the airport list.
"""

from __future__ import annotations

import csv
import gzip
import io
import logging
import math
import urllib.parse
from collections.abc import Callable, Iterable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np

from .. import http
from ..common import crc32_hex, iso_z
from ..pointproduct import encode_json, write_bytes_atomic
from ..stac import write_point_product_documents
from ..stationstore import Coordinate, StationArray, write_station_store
from .climateschema import (
    INDEX_FILENAME,
    POINTER_FILENAME,
    PRODUCT,
    SCHEMA_VERSION,
    STORE_NAME,
    AirportClimateError,
    Edition,
    validate_index,
)

LOG = logging.getLogger(__name__)

ARCHIVE_URL = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py"
ARCHIVE_PAGE = "https://mesonet.agron.iastate.edu/request/download.phtml"
QUANTILES = (0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95)
DAYS = 365
HOURS = 24
HALF_WINDOW = 7
"""Days either side of a day whose reports count for it."""
WINDOW_DAYS = 2 * HALF_WINDOW + 1
MIN_SAMPLES = 50
"""Reports, or whole days, a cell needs before it states a value."""
MIN_DAY_HOURS = 22
"""Hours a day needs before its highest and lowest reading count as its
high and low."""
MIN_MONTH_DAYS = 100
MISSING = -32768
VALID_RANGE = (-70.0, 56.0)
"""Temperatures outside this, °C, are misread reports."""

MONTH_LENGTHS = (31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)


@dataclass
class Climate:
    """One airport's statistics, temperatures in tenths of a degree."""

    temperature: np.ndarray  # [quantile, hour, day]
    count: np.ndarray  # [hour, day]
    daily: np.ndarray  # [bound, day]: mean daily high, mean daily low
    monthly: list[tuple[float, float] | None]


# -- the archive -----------------------------------------------------------------


def archive_url(icao: str, edition: Edition) -> str:
    """One airport's routine reports over the edition's years, a day wider
    at each end for the zones. The archive files a US station under its id
    without the K."""
    station = icao[1:] if icao.startswith("K") else icao
    query = {
        "station": station,
        "data": "tmpc",
        "year1": edition.start - 1,
        "month1": 12,
        "day1": 30,
        "year2": edition.end + 1,
        "month2": 1,
        "day2": 3,
        "tz": "Etc/UTC",
        "format": "onlycomma",
        "latlon": "no",
        "missing": "empty",
        "trace": "empty",
        "direct": "no",
        "report_type": 3,
    }
    return f"{ARCHIVE_URL}?{urllib.parse.urlencode(query)}"


def raw_path(raw_dir: Path, icao: str, edition: Edition) -> Path:
    return raw_dir / PRODUCT / f"{edition.start}-{edition.end}" / f"{icao}.csv.gz"


def fetch_reports(
    raw_dir: Path,
    icaos: Iterable[str],
    edition: Edition,
    *,
    get: Callable[..., http.Response] = http.get,
) -> None:
    """Download what is not on disk, one request at a time."""
    for icao in icaos:
        path = raw_path(raw_dir, icao, edition)
        if path.exists():
            continue
        response = get(archive_url(icao, edition), timeout=300, max_elapsed=1800)
        body = response.body
        if body is None or not body.startswith(b"station,"):
            raise AirportClimateError(f"{icao}: the archive did not answer with reports")
        write_bytes_atomic(path, gzip.compress(body, mtime=0))
        LOG.info("%s: %d reports", icao, body.count(b"\n") - 1)


# -- the statistics ---------------------------------------------------------------


def hourly_readings(rows: Iterable[list[str]], zone: ZoneInfo, edition: Edition) -> np.ndarray:
    """``[year, day, hour]`` temperatures on the airport's clock, NaN where
    none: for each whole hour the report nearest it within half an hour, the
    earlier one on a tie. February 29 folds into February 28."""
    readings = np.full((edition.years, DAYS, HOURS), np.nan)
    distance = np.full(readings.shape, np.inf)
    for row in rows:
        if len(row) < 3 or row[0] == "station" or not row[2]:
            continue
        value = float(row[2])
        if not VALID_RANGE[0] < value < VALID_RANGE[1]:
            continue
        time = datetime.strptime(row[1], "%Y-%m-%d %H:%M").replace(tzinfo=UTC)
        # Half an hour on, so the hour it falls in is the hour nearest it.
        local = (time + timedelta(minutes=30)).astimezone(zone)
        if not edition.start <= local.year <= edition.end:
            continue
        day = sum(MONTH_LENGTHS[: local.month - 1]) + min(local.day, MONTH_LENGTHS[local.month - 1]) - 1
        key = (local.year - edition.start, day, local.hour)
        off = abs(local.minute - 30)
        if off < distance[key]:
            distance[key] = off
            readings[key] = value
    return readings


def resolution(readings: np.ndarray) -> float:
    """The step an airport reports in: whole degrees, or tenths. A stray
    tenth in a record of whole degrees does not change it."""
    values = readings[np.isfinite(readings)]
    return 0.1 if len(values) and np.mean(values != np.rint(values)) > 0.01 else 1.0


def quantiles(values: np.ndarray, step: float) -> np.ndarray:
    """:data:`QUANTILES` of reports rounded to ``step``, each value taken as
    spread evenly over the interval it was rounded from: a plain percentile
    of whole degrees moves in whole degrees."""
    levels, counts = np.unique(values, return_counts=True)
    below = np.concatenate([[0], np.cumsum(counts)]) / len(values)
    edges = np.concatenate([[levels[0] - step / 2], levels + step / 2])
    return np.interp(QUANTILES, below, edges)


def _windowed(values: np.ndarray) -> np.ndarray:
    """``[year, day, …]`` with the year's ends carried round, so day ``d``'s
    window is ``[d, d + WINDOW_DAYS)``."""
    return np.concatenate([values[:, -HALF_WINDOW:], values, values[:, :HALF_WINDOW]], axis=1)


def _tenths(values: np.ndarray | float) -> np.ndarray:
    """°C as whole tenths, a half to the even one. The last bits of a
    percentile or a mean differ between machines, so they go before the
    halves are told apart."""
    return np.rint(np.round(np.asarray(values) * 10, 6))


def climate_of(readings: np.ndarray) -> Climate:
    step = resolution(readings)
    temperature = np.full((len(QUANTILES), HOURS, DAYS), MISSING, dtype=np.int16)
    count = np.zeros((HOURS, DAYS), dtype=np.uint8)
    window = _windowed(readings)
    for day in range(DAYS):
        for hour in range(HOURS):
            cell = window[:, day : day + WINDOW_DAYS, hour]
            cell = cell[np.isfinite(cell)]
            count[hour, day] = min(len(cell), 255)
            if len(cell) >= MIN_SAMPLES:
                temperature[:, hour, day] = _tenths(quantiles(cell, step))

    whole = np.isfinite(readings).sum(axis=2) >= MIN_DAY_HOURS
    bounds = []
    for fill, reduce in ((-np.inf, np.max), (np.inf, np.min)):
        extreme = reduce(np.where(np.isfinite(readings), readings, fill), axis=2)
        bounds.append(np.where(whole, extreme, np.nan))
    daily = np.full((2, DAYS), MISSING, dtype=np.int16)
    for bound, extremes in enumerate(bounds):
        days = _windowed(extremes)
        for day in range(DAYS):
            cell = days[:, day : day + WINDOW_DAYS]
            cell = cell[np.isfinite(cell)]
            if len(cell) >= MIN_SAMPLES:
                daily[bound, day] = _tenths(cell.mean())

    monthly: list[tuple[float, float] | None] = []
    first = 0
    for length in MONTH_LENGTHS:
        high, low = (extremes[:, first : first + length] for extremes in bounds)
        first += length
        if np.isfinite(high).sum() < MIN_MONTH_DAYS:
            monthly.append(None)
        else:
            monthly.append((float(_tenths(np.nanmean(high)) / 10), float(_tenths(np.nanmean(low)) / 10)))
    return Climate(temperature, count, daily, monthly)


def _read(airport: dict[str, Any], raw_dir: Path, edition: Edition) -> Climate | None:
    """One airport's statistics, or None when no hour of any day has enough
    reports."""
    text = gzip.decompress(raw_path(raw_dir, airport["icao"], edition).read_bytes()).decode("utf-8")
    climate = climate_of(hourly_readings(csv.reader(io.StringIO(text)), ZoneInfo(airport["tz"]), edition))
    return climate if (climate.temperature != MISSING).any() else None


# -- the edition ------------------------------------------------------------------


def _store(directory: Path, edition: Edition, airports: list[dict[str, Any]], climates: list[Climate]) -> dict:
    celsius = {"units": "degC", "scale_factor": 0.1, "_FillValue": MISSING}
    return write_station_store(
        directory / STORE_NAME,
        block={
            "product": PRODUCT,
            "period": {"start": edition.start, "end": edition.end},
            "windowDays": WINDOW_DAYS,
        },
        stations=[airport["icao"] for airport in airports],
        arrays={
            "temperature": StationArray(
                np.stack([climate.temperature for climate in climates]),
                ("quantile", "hour", "day"),
                MISSING,
                {**celsius, "long_name": "air temperature by local hour and calendar day"},
            ),
            "count": StationArray(
                np.stack([climate.count for climate in climates]),
                ("hour", "day"),
                0,
                {"units": "1", "long_name": "reports counted"},
            ),
            "daily_mean": StationArray(
                np.stack([climate.daily for climate in climates]),
                ("bound", "day"),
                MISSING,
                {**celsius, "long_name": "mean daily high (bound 0) and low (bound 1)"},
            ),
        },
        coordinates={
            "latitude": Coordinate(
                np.array([airport["lat"] for airport in airports], dtype="<f8"), "station", {"units": "degrees_north"}
            ),
            "longitude": Coordinate(
                np.array([airport["lon"] for airport in airports], dtype="<f8"), "station", {"units": "degrees_east"}
            ),
            "quantile": Coordinate(np.array(QUANTILES, dtype="<f4"), "quantile", {"units": "1"}),
            "hour": Coordinate(np.arange(HOURS, dtype="<i2"), "hour", {"long_name": "hour on the airport's clock"}),
            "day": Coordinate(
                np.arange(1, DAYS + 1, dtype="<i2"), "day", {"long_name": "day of a year without February 29"}
            ),
        },
    )


def build_edition(
    airports: list[dict[str, Any]],
    edition: Edition,
    raw_dir: Path,
    output_root: Path,
    *,
    jobs: int = 1,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Write the edition's directory, then the pointer and the STAC
    documents."""
    directory = output_root / edition.directory
    if (directory / INDEX_FILENAME).exists():
        raise AirportClimateError(f"{directory} is built; a published edition is never rewritten (--revision)")
    airports = sorted(airports, key=lambda airport: airport["icao"])
    missing = [a["icao"] for a in airports if not raw_path(raw_dir, a["icao"], edition).exists()]
    if missing:
        raise AirportClimateError(f"no reports on disk for {', '.join(missing)}")
    read = partial(_read, raw_dir=raw_dir, edition=edition)
    if jobs > 1:
        with ProcessPoolExecutor(jobs) as pool:
            climates = list(pool.map(read, airports))
    else:
        climates = [read(airport) for airport in airports]
    kept = [(airport, climate) for airport, climate in zip(airports, climates, strict=True) if climate is not None]
    if not kept:
        raise AirportClimateError("no airport has enough reports")
    store = _store(directory, edition, [airport for airport, _ in kept], [climate for _, climate in kept])
    expected = edition.years * WINDOW_DAYS
    index = {
        "schemaVersion": SCHEMA_VERSION,
        "issued": edition.issued,
        "generated": iso_z(now or datetime.now(UTC)),
        "period": {"start": edition.start, "end": edition.end},
        "store": store,
        "stations": [
            {
                "icao": airport["icao"],
                "lat": airport["lat"],
                "lon": airport["lon"],
                "tz": airport["tz"],
                "coverage": math.floor(min(1.0, float(climate.count.mean()) / expected) * 1000) / 1000,
                "high": [None if month is None else month[0] for month in climate.monthly],
                "low": [None if month is None else month[1] for month in climate.monthly],
            }
            for airport, climate in kept
        ],
        "sources": [{"id": "iem-asos", "ok": True, "url": ARCHIVE_PAGE}],
    }
    validate_index(index)
    index_bytes = encode_json(index)
    write_bytes_atomic(directory / INDEX_FILENAME, index_bytes)
    pointer = {
        "schemaVersion": 1,
        "product": PRODUCT,
        "issued": edition.issued,
        "path": f"{edition.directory}/{INDEX_FILENAME}",
        "byteLength": len(index_bytes),
        "crc32": crc32_hex(index_bytes),
    }
    write_bytes_atomic(output_root / POINTER_FILENAME, encode_json(pointer))
    stac_paths = write_point_product_documents(
        output_root, product=PRODUCT, index_path=directory / INDEX_FILENAME, live=True
    )
    return {
        "edition": edition.name,
        "directory": str(directory),
        "stations": len(kept),
        "dropped": [a["icao"] for a, climate in zip(airports, climates, strict=True) if climate is None],
        "store": store,
        "index": {"byteLength": len(index_bytes), "crc32": pointer["crc32"]},
        "stac": stac_paths,
    }
