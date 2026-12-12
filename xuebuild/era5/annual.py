"""The arithmetic of the annual record: monthly means in, annual means, the
anomaly against the period mean and area means out.

Every function here takes and returns NumPy arrays and touches no file. The
grid is the reanalysis's own: rows from 90°N to 90°S at an even step, both
poles included, and every column of a row the same width. All arithmetic is
float64, and the sums over months and years are accumulated in order, so a
record is the same on every machine up to the last bits the area means'
rounding removes (:func:`round_mean`).
"""

from __future__ import annotations

import calendar
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Any

import numpy as np

from .series import Era5Error

MONTHS = 12

BANDS: tuple[tuple[int, int], ...] = ((66, 90), (30, 66), (-30, 30), (-66, -30), (-90, -66))
"""The latitude bands of the record, ``(south, north)`` in degrees, north to
south: the polar caps past the polar circles' 66°, the two belts between
them and 30°, and the belt between 30°S and 30°N, half the globe's area."""

_THOUSANDTH = Decimal("0.001")


def month_days(year: int) -> np.ndarray:
    """The days of each month of ``year``, 29 in a leap February."""
    return np.array([calendar.monthrange(year, month)[1] for month in range(1, MONTHS + 1)], dtype=np.float64)


def annual_mean(months: Any, year: int, *, scale: float = 1.0) -> np.ndarray:
    """One year's mean from its twelve monthly means ``[month, latitude,
    longitude]``, each month weighted by its days. ``scale`` multiplies the
    values first (a packed array's ``scale_factor``)."""
    if len(months) != MONTHS:
        raise Era5Error(f"a year is {MONTHS} monthly means, not {len(months)}")
    days = month_days(year)
    total: np.ndarray | None = None
    for month, weight in zip(months, days):
        plane = np.asarray(month, dtype=np.float64)
        if scale != 1.0:
            plane = plane * scale
        total = plane * weight if total is None else total + plane * weight
    assert total is not None
    return total / days.sum()


def annual_means(monthly: Any, first_year: int, last_year: int, *, scale: float = 1.0) -> np.ndarray:
    """The annual means ``[year, latitude, longitude]`` of the years
    ``first_year`` to ``last_year``, both included, from monthly means
    ``[month, latitude, longitude]`` whose first month is the January of
    ``first_year``.

    ``monthly`` is sliced a year at a time and only that year is held as
    float64, so it may be an array on disk as well as one in memory."""
    if last_year < first_year:
        raise Era5Error(f"the years run backwards: {first_year}-{last_year}")
    years = last_year - first_year + 1
    shape = tuple(monthly.shape)
    if len(shape) != 3:
        raise Era5Error(f"monthly means are [month, latitude, longitude], not an array of shape {shape}")
    if shape[0] % MONTHS:
        raise Era5Error(f"{shape[0]} monthly means are not whole years")
    if shape[0] != years * MONTHS:
        raise Era5Error(
            f"{first_year}-{last_year} is {years} years, {years * MONTHS} months, but the array holds {shape[0]}"
        )
    annual = np.empty((years, *shape[1:]), dtype=np.float64)
    for index in range(years):
        annual[index] = annual_mean(monthly[index * MONTHS : (index + 1) * MONTHS], first_year + index, scale=scale)
    return annual


def period_mean(annual: np.ndarray) -> np.ndarray:
    """The mean of the annual means, every year weighing the same."""
    total = np.zeros(annual.shape[1:], dtype=np.float64)
    for plane in annual:
        total += plane
    return total / len(annual)


def row_weights(height: int, south: float = -90.0, north: float = 90.0) -> np.ndarray:
    """What each row of the grid weighs in a mean over the latitudes
    ``south`` to ``north``.

    The row centred at latitude φ stands for the band half a step either side
    of it, cut at the poles, and a band of the sphere weighs as the
    difference of the sines of its edges. A row is taken by the part of its
    band between ``south`` and ``north``, so a limit on a row's centre takes
    half of that row."""
    if height < 2:
        raise Era5Error("a grid from pole to pole has at least two rows")
    if not -90.0 <= south < north <= 90.0:
        raise Era5Error(f"a latitude band runs from south to north inside -90..90, not {south}..{north}")
    step = 180.0 / (height - 1)
    centres = 90.0 - step * np.arange(height, dtype=np.float64)
    upper = np.minimum(np.minimum(centres + step / 2, 90.0), north)
    lower = np.maximum(np.maximum(centres - step / 2, -90.0), south)
    weights = np.sin(np.radians(upper)) - np.sin(np.radians(lower))
    weights[upper <= lower] = 0.0
    return weights


def _band_mean(rows: np.ndarray, south: float, north: float) -> np.ndarray:
    """The area mean of fields already averaged along their rows
    (``[..., latitude]``)."""
    weights = row_weights(rows.shape[-1], south, north)
    return (rows * weights).sum(axis=-1) / weights.sum()


def area_mean(field: np.ndarray, south: float = -90.0, north: float = 90.0) -> np.ndarray:
    """The area mean of ``field`` (``[..., latitude, longitude]``) over the
    latitudes ``south`` to ``north``, the globe by default: one value for
    each leading index."""
    return _band_mean(np.asarray(field, dtype=np.float64).mean(axis=-1), south, north)


def round_mean(value: float) -> float:
    """``value`` to a thousandth, a half going to the even one.

    A value is rounded to 1e-9 first: a mean that is a half in exact
    arithmetic arrives a few units of the last place to either side of it,
    which side depending on the order a machine summed in, and that first
    rounding puts it back on the half."""
    settled = Decimal(repr(round(float(value), 9)))
    # Adding zero turns a negative zero into zero.
    return float(settled.quantize(_THOUSANDTH, rounding=ROUND_HALF_EVEN)) + 0.0


@dataclass(frozen=True)
class AnnualRecord:
    """The annual record of one run of years.

    ``annual`` is the annual means ``[year, latitude, longitude]`` and
    ``period`` their mean over the years; ``global_mean`` (``[year]``) and
    ``band_means`` (``[band, year]``, in :data:`BANDS`' order) are the area
    means of the annual means, unrounded. All in the unit of the monthly
    means."""

    first_year: int
    annual: np.ndarray
    period: np.ndarray
    global_mean: np.ndarray
    band_means: np.ndarray

    @property
    def last_year(self) -> int:
        return self.first_year + len(self.annual) - 1

    def anomaly(self, index: int) -> np.ndarray:
        """One year's annual mean minus the period mean."""
        return self.annual[index] - self.period

    @property
    def anomalies(self) -> np.ndarray:
        """Every year's anomaly, ``[year, latitude, longitude]``."""
        return self.annual - self.period


def annual_record(monthly: Any, first_year: int, last_year: int, *, scale: float = 1.0) -> AnnualRecord:
    """The record of ``first_year`` to ``last_year`` from monthly means
    (:func:`annual_means`): the annual means, the period mean the anomaly is
    taken against, and the area means of the globe and of each of
    :data:`BANDS`."""
    annual = annual_means(monthly, first_year, last_year, scale=scale)
    rows = annual.mean(axis=-1)
    return AnnualRecord(
        first_year=first_year,
        annual=annual,
        period=period_mean(annual),
        global_mean=_band_mean(rows, -90.0, 90.0),
        band_means=np.stack([_band_mean(rows, south, north) for south, north in BANDS]),
    )


# -- the record module ---------------------------------------------------------

RECORD_MODULE_PATH = "web/src/products/climate/record.ts"
"""Where the shell keeps the record module; the generated file names the
command that writes it there."""


def _number(value: float) -> str:
    """A number as the module writes it: the shortest decimal of its value to
    a thousandth, a whole number without a fraction."""
    text = format(Decimal(repr(round_mean(value))).quantize(_THOUSANDTH), "f").rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _numbers(values: Sequence[float]) -> str:
    return "[" + ", ".join(_number(value) for value in values) + "]"


def record_module(record: AnnualRecord) -> str:
    """The TypeScript module the shell reads the area means from, each array
    on one line. The file is left out of the formatter, so this layout is the
    one committed."""
    bands = "".join(
        f"    {{ south: {_number(south)}, north: {_number(north)}, mean: {_numbers(means)} }},\n"
        for (south, north), means in zip(BANDS, record.band_means)
    )
    return (
        f"// Generated by `xue era5-annual --shell {RECORD_MODULE_PATH}`. Do not edit.\n"
        "\n"
        "/** Area means of the ERA5 annual mean 2 m temperature, in degrees Celsius. */\n"
        "export const CLIMATE_RECORD = {\n"
        "  /** The first and last year, both included. */\n"
        f"  period: [{record.first_year}, {record.last_year}],\n"
        "  /** The globe, one value a year from the first. */\n"
        f"  global: {_numbers(record.global_mean)},\n"
        "  /** Latitude bands, north to south. */\n"
        "  bands: [\n"
        f"{bands}"
        "  ],\n"
        "} as const;\n"
    )
