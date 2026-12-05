"""DWD's open data server: ICON-EU, one CCSDS-packed GRIB2 field per
parameter and step on ICON's native grid, mapped onto the regular 0.0625°
grid the source is published on."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

from .. import http
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from . import icon
from .shared import frame_variable_ids

# DWD's open data server (opendata.dwd.de): ICON-EU writes one GRIB2 field
# per parameter and step, no index, on the model's own triangular grid, and
# keeps about a day of cycles. Override with XUE_DWD_BASE_URL.
DWD_BASE_URL = os.environ.get("XUE_DWD_BASE_URL", "https://opendata.dwd.de/weather/nwp/v1/m").rstrip("/")

# The grid ICON-EU is published on: 0.0625°, 1377 x 657 centres from 23.5°W
# to 62.5°E and 29.5°N to 70.5°N, DWD's own regular grid for the nest, a
# power-of-two step the regional snap leaves as it is.
ICON_EU_GRID = icon.RegularGrid(west=-23.5, south=29.5, step=0.0625, width=1377, height=657)

# The native grid's cell centres, in degrees: one field each per cycle.
_LATITUDE, _LONGITUDE = "CLAT", "CLON"


def _object_url(run: GfsRun, forecast_hour: int, name: str) -> str:
    # A directory per parameter and cycle (its ISO time, the colon
    # escaped), one object per step named by its ISO 8601 duration.
    return f"{DWD_BASE_URL}/icon-eu/p/{name}/r/{run.time:%Y-%m-%dT%H}%3A00/s/PT{forecast_hour:03d}H00M.grib2"


def icon_eu_object_url(run: GfsRun, forecast_hour: int, variable_id: str) -> str:
    """The GRIB2 field one ICON-EU input is for one step on DWD's server,
    the parameter in its DWD spelling
    (:attr:`~xuebuild.variables.VariableSpec.dwd_param`). A static field
    (the terrain, ``HSURF``) is written at the analysis of every cycle,
    whatever the hour."""
    variable = VARIABLES[variable_id]
    name = variable.dwd_param
    if not name:
        raise DownloadError(f"{variable_id} has no DWD parameter name")
    return _object_url(run, 0 if variable.static else forecast_hour, name)


def icon_eu_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # One object per field and step, written field by field: both ends
    # of every input (the gust is optional at the analysis), and the cell
    # centres the fields are mapped by.
    return all(exists(_object_url(run, 0, name)) for name in (_LATITUDE, _LONGITUDE)) and all(
        exists(icon_eu_object_url(run, hour, variable_id))
        for hour in (0, hours)
        for variable_id in frame_variable_ids(spec, hour)
    )


def _get(url: str) -> bytes:
    # The timeout stays well under the retry budget, so a read that stalls
    # is retried rather than spending the whole budget.
    return http.get_ok(url, timeout=30, max_elapsed=180)


def download_icon_eu_payload(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, workdir: Path, input_ids: tuple[str, ...] | None = None
) -> bytes:
    """One ICON-EU frame: each input's field of the step on the regular
    grid (:data:`ICON_EU_GRID`), in the source's input order. ``workdir``
    (the run's raw directory) holds the decode's scratch files and the
    nearest-cell index every frame of the run shares."""
    payload = b"".join(
        _get(icon_eu_object_url(run, forecast_hour, variable_id))
        for variable_id in frame_variable_ids(spec, forecast_hour, input_ids)
    )
    fields = icon.decode_fields(payload, workdir)

    def coordinates() -> tuple[icon.Field, icon.Field]:
        latitude, longitude = icon.decode_fields(
            b"".join(_get(_object_url(run, 0, name)) for name in (_LATITUDE, _LONGITUDE)), workdir
        )
        return latitude, longitude

    grids = {field.grid_uuid for field in fields}
    if len(grids) != 1:
        raise DownloadError(f"an ICON-EU frame on {len(grids)} native grids")
    index = icon.nearest_index(grids.pop(), ICON_EU_GRID, workdir, coordinates)
    return b"".join(icon.regular_message(field, index, ICON_EU_GRID) for field in fields)
