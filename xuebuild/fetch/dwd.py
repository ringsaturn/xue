"""DWD's open data server: ICON-EU, one bzip2-compressed GRIB2 field per
parameter and step."""

from __future__ import annotations

import bz2
import os
from collections.abc import Callable

from .. import http
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from .shared import frame_variable_ids

# DWD's open data server (opendata.dwd.de): ICON-EU writes one bzip2-
# compressed GRIB2 field per parameter and step, no index, and keeps about
# a day of cycles. Override with XUE_DWD_BASE_URL.
DWD_BASE_URL = os.environ.get("XUE_DWD_BASE_URL", "https://opendata.dwd.de/weather/nwp").rstrip("/")


def icon_eu_object_url(run: GfsRun, forecast_hour: int, variable_id: str) -> str:
    """The bzip2-compressed GRIB2 field one ICON-EU input is for one step on
    DWD's server: a directory per cycle hour and parameter, the parameter
    in its DWD spelling (:attr:`~xuebuild.variables.VariableSpec.dwd_param`),
    single-level fields on the regular latitude/longitude grid. A static
    field (the terrain, ``HSURF``) is written once per cycle as a
    time-invariant object named by the run and no step, whatever the
    hour."""
    variable = VARIABLES[variable_id]
    name = variable.dwd_param
    if not name:
        raise DownloadError(f"{variable_id} has no DWD parameter name")
    if variable.static:
        return (
            f"{DWD_BASE_URL}/icon-eu/grib/{run.cycle}/{name.lower()}/"
            f"icon-eu_europe_regular-lat-lon_time-invariant_{run.id}_{name}.grib2.bz2"
        )
    return (
        f"{DWD_BASE_URL}/icon-eu/grib/{run.cycle}/{name.lower()}/"
        f"icon-eu_europe_regular-lat-lon_single-level_{run.id}_{forecast_hour:03d}_{name}.grib2.bz2"
    )


def icon_eu_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # One object per field and step, written field by field: both ends
    # of every input (the gust has no analysis record to probe).
    return all(
        exists(icon_eu_object_url(run, hour, variable_id))
        for hour in (0, hours)
        for variable_id in frame_variable_ids(spec, hour)
    )


def download_icon_eu_payload(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, input_ids: tuple[str, ...] | None = None
) -> bytes:
    """One ICON-EU frame: each input's field of the step, decompressed, in
    the source's input order."""
    payload = b""
    for variable_id in frame_variable_ids(spec, forecast_hour, input_ids):
        url = icon_eu_object_url(run, forecast_hour, variable_id)
        try:
            # The timeout stays well under the retry budget, so a read that
            # stalls is retried rather than spending the whole budget.
            payload += bz2.decompress(http.get_ok(url, timeout=30, max_elapsed=180))
        except (OSError, ValueError) as exc:
            raise DownloadError(f"could not decompress {url}: {exc}") from exc
    return payload
