"""Fetching a source's run or observation window from its upstream.

The request core is :mod:`xuebuild.http`. :mod:`xuebuild.feeds` names, per
feed family, which module here answers which question:
:mod:`~xuebuild.fetch.runs` holds what every family shares (parsing and
resolving a run, fetching it through its feed), and each family has a
module of its own (:mod:`~xuebuild.fetch.noaa`, :mod:`~xuebuild.fetch.ecmwf`,
:mod:`~xuebuild.fetch.mrms`, …).

The names below are the ones the CLI, the workflows' inline snippets and
the satellite readers import from this package, and the two satellite
helpers case scripts call.
"""

from __future__ import annotations

from ..http import USER_AGENT, fetch_range, fetch_text, get_ok, remote_exists
from .geostationary import satellite_case_grid, satellite_platform
from .runs import fetch_run, latest_observation_slot, parse_run, resolve_run
from .shared import WINDOW_FILENAME, window_summary

__all__ = [
    "USER_AGENT",
    "WINDOW_FILENAME",
    "fetch_range",
    "fetch_run",
    "fetch_text",
    "get_ok",
    "latest_observation_slot",
    "parse_run",
    "remote_exists",
    "resolve_run",
    "satellite_case_grid",
    "satellite_platform",
    "window_summary",
]
