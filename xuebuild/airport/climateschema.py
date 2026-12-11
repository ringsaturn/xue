"""The airport climate product's names and validators
(``docs/airport-climate.md``)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from ..errors import XueError

PRODUCT = "airport-climate"
POINTER_FILENAME = f"latest-{PRODUCT}.json"
SCHEMA_VERSION = 1
INDEX_FILENAME = "index.json"
STORE_NAME = "climate.zarr"


class AirportClimateError(XueError):
    """An airport climate edition that cannot be built."""


@dataclass(frozen=True)
class Edition:
    """The whole calendar years an edition counts, and its revision: a
    second build of the same years takes a new directory, since a published
    one is never written again."""

    start: int
    end: int
    revision: int = 1

    def __post_init__(self) -> None:
        if not 1900 <= self.start <= self.end <= 9998 or self.revision < 1:
            raise AirportClimateError(f"not an edition: {self.start}-{self.end} revision {self.revision}")

    @property
    def years(self) -> int:
        return self.end - self.start + 1

    @property
    def name(self) -> str:
        suffix = f".{self.revision}" if self.revision > 1 else ""
        return f"{PRODUCT}.{self.start:04d}-{self.end:04d}{suffix}"

    @property
    def directory(self) -> str:
        return f"{PRODUCT}/{self.name}"

    @property
    def issued(self) -> str:
        """The first instant after the years the edition counts."""
        return f"{self.end + 1:04d}-01-01T00:00:00Z"


def parse_years(value: str, revision: int = 1) -> Edition:
    match = re.fullmatch(r"(\d{4})-(\d{4})", value)
    if match is None:
        raise AirportClimateError(f"years must be YYYY-YYYY, not {value!r}")
    return Edition(int(match.group(1)), int(match.group(2)), revision)


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AirportClimateError(message)


def validate_index(index: dict[str, Any]) -> None:
    """What the JSON Schema cannot say: the rows' order and uniqueness, and
    that a month's mean low does not exceed its mean high."""
    _require(index.get("schemaVersion") == SCHEMA_VERSION, "index: unsupported schemaVersion")
    ids = [station["icao"] for station in index["stations"]]
    _require(bool(ids) and ids == sorted(set(ids)), "index: stations must be sorted by distinct icao")
    for station in index["stations"]:
        pairs = list(zip(station["high"], station["low"], strict=True))
        _require(len(pairs) == 12, f"index: {station['icao']} needs twelve months")
        for high, low in pairs:
            _require((high is None) == (low is None), f"index: {station['icao']} has half a month")
            _require(high is None or high >= low, f"index: {station['icao']} has a mean low above its mean high")
