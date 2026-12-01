"""The category and level mappings, read from ``tables.json`` beside this
module. They are data, not code: a new NWS event name, ECCC subject, JMA
kind code, MeteoAlarm awareness type, CMA or CWA event or HKO warning code is a
line in that file and a row
in ``docs/alerts.md`` §3, and nothing else changes."""

from __future__ import annotations

import json
import re
from functools import cache
from pathlib import Path
from typing import Any

from .schema import CATEGORIES, LEVELS, AlertsProductError, crc32_hex

TABLES_PATH = Path(__file__).with_name("tables.json")


@cache
def tables() -> dict[str, Any]:
    payload = json.loads(TABLES_PATH.read_text(encoding="utf-8"))
    for network in ("nws", "jma", "eccc", "meteoalarm", "cma", "hko", "cwa"):
        if network not in payload:
            raise AlertsProductError(f"tables.json has no {network} table")
    categories = (
        list(payload["nws"]["categories"].values())
        + [kind["category"] for kind in payload["jma"]["kinds"].values()]
        + list(payload["eccc"]["subjects"].values())
        + list(payload["meteoalarm"]["categoryByAwarenessType"].values())
        + list(payload["cma"]["categoryByEvent"].values())
        + [code["category"] for code in payload["hko"]["codes"].values()]
        + list(payload["cwa"]["categoryByEvent"].values())
    )
    unknown = sorted(set(categories) - set(CATEGORIES))
    if unknown:
        raise AlertsProductError(f"tables.json files events under unknown categories {unknown}")
    levels = (
        list(payload["nws"]["levelBySuffix"].values())
        + list(payload["nws"]["levelByEvent"].values())
        + [kind["level"] for kind in payload["jma"]["kinds"].values()]
        + list(payload["eccc"]["levelByColour"].values())
        + list(payload["eccc"]["levelByType"].values())
        + list(payload["meteoalarm"]["levelByAwareness"].values())
        + list(payload["cma"]["levelBySeverity"].values())
        + [payload["cma"]["defaultLevel"]]
        + [code["level"] for code in payload["hko"]["codes"].values()]
        + [payload["hko"]["defaultLevel"]]
        + list(payload["cwa"]["levelByColour"].values())
        + list(payload["cwa"]["levelBySeverity"].values())
        + [payload["cwa"]["defaultLevel"]]
    )
    if not set(levels) <= set(LEVELS):
        raise AlertsProductError("tables.json uses a level outside 1–5")
    return payload


@cache
def tables_crc32() -> str:
    """The CRC32 of ``tables.json``'s bytes: the index's ``mapping.tables``,
    so a reader can tell which version of the mapping filed a round."""
    return crc32_hex(TABLES_PATH.read_bytes())


# --- nws ---------------------------------------------------------------


def nws_category(event: str) -> str:
    return tables()["nws"]["categories"].get(event, "other")


def nws_level(event: str, severity: str | None) -> int:
    """By event name where the table names it, else by its last word
    (Statement 1, Advisory and Watch 2, Warning 3); a Warning the sender
    marks CAP severity Extreme — a tornado emergency, a PDS warning — is
    raised to 4."""
    table = tables()["nws"]
    level = table["levelByEvent"].get(event)
    if level is None:
        suffix = event.rsplit(" ", 1)[-1] if event else ""
        level = table["levelBySuffix"].get(suffix, table["defaultLevel"])
    if severity == "Extreme" and event.endswith("Warning"):
        level = max(level, table["extremeWarningLevel"])
    return int(level)


# --- jma ---------------------------------------------------------------


def jma_kind(code: str) -> dict[str, Any] | None:
    """A kind code of the r8 warning map → its element, level (2–5),
    category and names, or None for a code this table does not know."""
    return tables()["jma"]["kinds"].get(code)


def jma_kind_of(element: str, level: int) -> str | None:
    """The kind code of an element at a level: the 危険警報 a downgrade
    to 注意報 lifts."""
    for code, kind in tables()["jma"]["kinds"].items():
        if kind["element"] == element and kind["level"] == level:
            return code
    return None


# --- eccc --------------------------------------------------------------

_PARENTHESIS = re.compile(r"\s*\([^)]*\)\s*$")


def eccc_subject(short_name: str | None) -> str:
    """``Fog (advisory)`` → ``fog``: the subject the table files."""
    return _PARENTHESIS.sub("", short_name or "").strip().lower()


def eccc_category(short_name: str | None) -> str:
    return tables()["eccc"]["subjects"].get(eccc_subject(short_name), "other")


def eccc_level(colour: str | None, alert_type: str | None) -> int:
    """By the risk colour where there is one (yellow 2, orange 3, red 4),
    else by the alert type (statement 1, advisory and watch 2, warning
    3)."""
    table = tables()["eccc"]
    level = table["levelByColour"].get((colour or "").lower())
    if level is None:
        level = table["levelByType"].get((alert_type or "").lower(), table["defaultLevel"])
    return int(level)


# --- meteoalarm --------------------------------------------------------


def _leading_code(value: str | None) -> str:
    """``3; orange; Severe`` → ``3``: the MeteoAlarm CAP profile's
    awareness parameters lead with their code."""
    return (value or "").split(";", 1)[0].strip()


def meteoalarm_level(awareness_level: str | None) -> int | None:
    """By the awareness level's code: yellow 2, orange 3, red 4; None for
    green (``1; green; Minor``, no particular awareness required) and
    anything the table does not list, which are not published."""
    level = tables()["meteoalarm"]["levelByAwareness"].get(_leading_code(awareness_level))
    return None if level is None else int(level)


def meteoalarm_category(awareness_type: str | None) -> str:
    """By the awareness type's code (``1; Wind`` → ``wind``)."""
    return tables()["meteoalarm"]["categoryByAwarenessType"].get(_leading_code(awareness_type), "other")


# --- cma ---------------------------------------------------------------


def cma_category(event: str | None) -> str:
    """By the Chinese event name (``大雾`` → ``fog``): the English names
    the CAP files carry beside it are not spelt consistently."""
    return tables()["cma"]["categoryByEvent"].get((event or "").strip(), "other")


def cma_level(severity: str | None) -> int:
    """By CAP severity, which the CMA profile ties to the signal's
    colour: blue (Minor) and yellow (Moderate) 2, orange (Severe) 3, red
    (Extreme) 4."""
    table = tables()["cma"]
    return int(table["levelBySeverity"].get(severity or "", table["defaultLevel"]))


def cma_colour(severity: str | None) -> str | None:
    return tables()["cma"]["colourBySeverity"].get(severity or "")


# --- hko ---------------------------------------------------------------


def hko_category(code: str) -> str:
    entry = tables()["hko"]["codes"].get(code)
    return entry["category"] if entry else "other"


def hko_level(code: str) -> int:
    """By the warning's code, its signal or colour where it has one
    (``WRAINB``, ``TC8NE``, ``WFIRER``)."""
    table = tables()["hko"]
    entry = table["codes"].get(code)
    return int(entry["level"] if entry else table["defaultLevel"])


# --- cwa ---------------------------------------------------------------


def cwa_colour(name: str | None) -> str | None:
    """The tier's colour as CAP ``alert_color`` names it (``黃色``) →
    ``yellow``; None for a message without one."""
    return tables()["cwa"]["colourByName"].get((name or "").strip())


def cwa_colours() -> tuple[str, ...]:
    """Every colour :func:`cwa_colour` gives, the suffixes a block of a
    message of several may carry."""
    return tuple(tables()["cwa"]["colourByName"].values())


def cwa_level(colour_name: str | None, severity: str | None) -> int:
    """By the tier's colour where the message gives one (yellow 2, orange
    3, red and purple 4), else by CAP severity (Minor and Moderate 2,
    Severe 3, Extreme 4)."""
    table = tables()["cwa"]
    level = table["levelByColour"].get(cwa_colour(colour_name) or "")
    if level is None:
        level = table["levelBySeverity"].get(severity or "", table["defaultLevel"])
    return int(level)


def cwa_category(event: str | None) -> str:
    """By the CAP ``event`` (``強風`` → ``wind``)."""
    return tables()["cwa"]["categoryByEvent"].get((event or "").strip(), "other")
