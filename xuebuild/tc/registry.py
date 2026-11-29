"""Who says what about a storm: the agencies whose forecasts and best
tracks the product carries, the models whose objective tracks it carries,
and the basin vocabulary they share.

The frontend reads this table out of the shell's registry
(``web/src/data/registry.ts``, ``xue registry --shell``), so an id, a color or
a basin letter changed here reaches it with the next regeneration, and
``tests/test_registry.py`` fails until it is done.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class AgencySpec:
    """One issuing centre."""

    id: str
    """Product key: ``agencies.<id>`` in a storm file."""
    name: str
    """English name; the frontend's dictionary key is ``tc.agency.<id>``."""
    color: str
    """Fixed line color, Okabe–Ito so the set stays distinguishable under
    the common color vision deficiencies. Never derived from the theme."""
    basins: tuple[str, ...]
    """ATCF basins the centre has responsibility in (its forecasts are
    drawn there; a best track can reach anywhere)."""
    scale: str
    """Intensity scale its ``class`` strings come from; the frontend colors
    a class by the agency's own table and never converts across scales."""
    ibtracs: str | None
    """IBTrACS column prefix carrying its best track (``USA_``,
    ``TOKYO_``…), None when IBTrACS has no column set for it."""
    forecasts: bool
    """True when the product carries this centre's *forecast* — the
    centres the hourly build ingests. A best-track-only centre is False."""


@dataclass(frozen=True)
class ModelSpec:
    """One objective (model) track source."""

    id: str
    """Product key: ``models.<id>`` in a storm file."""
    name: str
    ensemble: bool
    """True for a member set (``Ensemble`` shape), False for one track."""
    techs: tuple[str, ...]
    """ATCF ``tech`` ids that carry it (``AVNO`` for GFS; ``AP01``…``AP30``
    plus ``AC00`` for the GEFS members; empty when the source is not ATCF
    text)."""
    color: str


# Okabe & Ito (2008), the eight-color set built for color vision deficiency.
_VERMILLION = "#d55e00"
_ORANGE = "#e69f00"
_BLUE = "#0072b2"
_GREEN = "#009e73"
_PURPLE = "#cc79a7"
_SKY = "#56b4e9"
_YELLOW = "#f0e442"
_GREY = "#8a8a8a"

AGENCIES: dict[str, AgencySpec] = {
    spec.id: spec
    for spec in (
        AgencySpec("nhc", "National Hurricane Center", _VERMILLION, ("AL", "EP", "CP"), "sshs", "USA", True),
        AgencySpec("jtwc", "Joint Typhoon Warning Center", _ORANGE, ("WP", "IO", "SH"), "sshs", "USA", True),
        AgencySpec("jma", "Japan Meteorological Agency", _BLUE, ("WP",), "jma", "TOKYO", False),
        AgencySpec("cma", "China Meteorological Administration", _GREEN, ("WP",), "cma", "CMA", False),
        AgencySpec("cwa", "Central Weather Administration", _PURPLE, ("WP",), "cwa", None, False),
        AgencySpec("hko", "Hong Kong Observatory", _SKY, ("WP",), "hko", "HKO", True),
        AgencySpec("kma", "Korea Meteorological Administration", _YELLOW, ("WP",), "kma", "KMA", False),
        AgencySpec("imd", "India Meteorological Department", _GREY, ("IO",), "imd", "NEWDELHI", False),
        AgencySpec("mfr", "Météo-France La Réunion", _GREY, ("SH",), "mfr", "REUNION", False),
        AgencySpec("bom", "Bureau of Meteorology", _GREY, ("SH",), "bom", "BOM", False),
        AgencySpec("fms", "Fiji Meteorological Service", _GREY, ("SH",), "fms", "NADI", False),
        AgencySpec("mnz", "MetService New Zealand", _GREY, ("SH",), "mnz", "WELLINGTON", False),
    )
}

MODELS: dict[str, ModelSpec] = {
    spec.id: spec
    for spec in (
        ModelSpec("gfs", "GFS", False, ("AVNO",), "#333333"),
        ModelSpec("gefs", "GEFS", True, ("AC00",) + tuple(f"AP{n:02d}" for n in range(1, 31)), "#333333"),
        ModelSpec("ecmwf", "ECMWF IFS", False, (), "#555555"),
        ModelSpec("ecmwfens", "ECMWF ENS", True, (), "#555555"),
        # Google DeepMind's experimental model (WeatherNext), as NHC files
        # its ensemble mean in the a-decks from 2025: archive only, and only
        # once a track is history (docs/tc.md §8.4).
        ModelSpec("gdm", "Google DeepMind", False, ("GDMN",), "#555555"),
    )
}

# ATCF basins. ``IO`` and ``SH`` are what JTWC and the NCEP tracker file
# under; ECMWF's storm identifiers end in a finer letter (below) that folds
# into these.
BASINS: dict[str, str] = {
    "AL": "North Atlantic",
    "EP": "Eastern North Pacific",
    "CP": "Central North Pacific",
    "WP": "Western North Pacific",
    "IO": "North Indian Ocean",
    "SH": "Southern Hemisphere",
}

# The suffix letter of an ATCF short id (``14E``) or an ECMWF
# ``stormIdentifier``, to the basin it files under. ``A``/``B`` are the
# Arabian Sea and the Bay of Bengal, ``S``/``P``/``U`` the South Indian,
# South Pacific and Australian regions; JTWC and NCEP keep the two-letter
# basin for all of them.
BASIN_LETTERS: dict[str, str] = {
    "L": "AL",
    "E": "EP",
    "C": "CP",
    "W": "WP",
    "A": "IO",
    "B": "IO",
    "S": "SH",
    "P": "SH",
    "U": "SH",
}

# Sub-basin codes the NCEP tracker writes in an ATCF line's basin field,
# to the basin JTWC numbers the same system in: the Arabian Sea and the
# Bay of Bengal are one north Indian sequence (``BB02`` is JTWC's
# ``IO02``), the south Indian and south Pacific one southern sequence.
BASIN_ALIASES: dict[str, str] = {"AA": "IO", "BB": "IO", "SI": "SH", "SP": "SH"}

# ATCF cyclone numbers: 01–49 are the season's numbered systems, 90–99 the
# investigation areas (reused within a season), 80–89 training, 50–79
# test and internal. Only the first two reach the product.
NUMBERED_MAX = 49
INVEST_MIN = 90

# Fixed unit factors, written once so every parser converts the same way.
KNOT = 0.514444
"""m/s per knot."""
NAUTICAL_MILE = 1.852
"""km per nautical mile."""


def canonical_basin(code: str) -> str:
    return BASIN_ALIASES.get(code.upper(), code.upper())


def basin_of_letter(letter: str) -> str | None:
    return BASIN_LETTERS.get(letter.upper())


SOUTHERN_SEASON_START = 7
"""The month the southern hemisphere's ATCF season opens: ``SH012026`` is
the first system after 1 July 2025."""


def season_of(basin: str, time: datetime) -> int:
    """The ATCF season year a system in ``basin`` at ``time`` is numbered
    in: the calendar year, except that the southern hemisphere's season
    runs July to June and is named after the year it ends in."""
    if basin == "SH" and time.month >= SOUTHERN_SEASON_START:
        return time.year + 1
    return time.year


def registry_document() -> dict[str, Any]:
    """The table as the shell's registry carries it (``web/src/data/registry.ts``)."""
    return {
        "agencies": [
            {
                "id": spec.id,
                "name": spec.name,
                "color": spec.color,
                "basins": list(spec.basins),
                "scale": spec.scale,
                "ibtracs": spec.ibtracs,
                "forecasts": spec.forecasts,
            }
            for spec in AGENCIES.values()
        ],
        "models": [
            {
                "id": spec.id,
                "name": spec.name,
                "ensemble": spec.ensemble,
                "techs": list(spec.techs),
                "color": spec.color,
            }
            for spec in MODELS.values()
        ],
        "basins": dict(BASINS),
        "basinLetters": dict(BASIN_LETTERS),
        "numberedMax": NUMBERED_MAX,
        "investMin": INVEST_MIN,
    }
