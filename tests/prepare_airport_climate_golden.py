"""Regenerate the airport climate golden.

Two airports' ten years of hourly reports are synthesised here rather than
fetched (``reports``): ``RJTT`` reports whole degrees without a gap and
``HAAB`` twelve hours a day, so that it has hourly percentiles for part of
the day and no whole day to take a high or a low from. The edition built
from them goes to ``tests/fixtures/airport-climate/expected/`` as published.
``tests/test_airport_climate.py`` holds the build to it and
``tests/web/airportclimate.test.ts`` reads it as the pages do.

    .venv/bin/python tests/prepare_airport_climate_golden.py
"""

from __future__ import annotations

import gzip
import math
import shutil
import sys
import tempfile
from datetime import UTC, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from xuebuild.airport.climate import build_edition, raw_path  # noqa: E402
from xuebuild.airport.climateschema import Edition  # noqa: E402

EXPECTED = Path(__file__).resolve().parent / "fixtures" / "airport-climate" / "expected"
EDITION = Edition(2016, 2025)
GENERATED = datetime(2026, 12, 11, tzinfo=UTC)
AIRPORTS = [
    {"icao": "RJTT", "lat": 35.553, "lon": 139.781, "tz": "Asia/Tokyo"},
    {"icao": "HAAB", "lat": 8.978, "lon": 38.799, "tz": "Africa/Addis_Ababa"},
]
ROOT_DOCUMENTS = ("catalog.json", "index.html")
"""Functions of the source registry, pinned by ``tests/test_stac.py``."""


def reports(icao: str) -> bytes:
    """The archive's answer: a yearly and a daily wave with a fixed offset
    per day, on the hour."""
    rows = ["station,valid,tmpc"]
    time = datetime(2015, 12, 30, tzinfo=UTC)
    while time < datetime(2026, 1, 3, tzinfo=UTC):
        day = time.timetuple().tm_yday
        hour = time.hour
        if icao == "RJTT" or hour < 12:
            value = 16 - 11 * math.cos(2 * math.pi * (day - 30) / 365) - 4 * math.cos(2 * math.pi * (hour - 5) / 24)
            value += (time.toordinal() * 7919 % 11) - 5
            rows.append(f"{icao},{time:%Y-%m-%d %H:%M},{round(value)}.00")
        time += timedelta(hours=1)
    return ("\n".join(rows) + "\n").encode()


def build(root: Path) -> Path:
    """The edition under ``root``, the data root it was written to."""
    for airport in AIRPORTS:
        path = raw_path(root / "raw", airport["icao"], EDITION)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(gzip.compress(reports(airport["icao"]), mtime=0))
    build_edition(AIRPORTS, EDITION, root / "raw", root / "data", now=GENERATED)
    for name in ROOT_DOCUMENTS:
        (root / "data" / name).unlink()
    return root / "data"


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scratch:
        built = build(Path(scratch))
        shutil.rmtree(EXPECTED, ignore_errors=True)
        shutil.copytree(built, EXPECTED)
    print(EXPECTED)
