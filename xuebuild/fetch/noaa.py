"""NOAA's buckets and the WOOF-NAM host: one GRIB object per forecast hour
with an ``.idx`` sidecar (GFS ``pgrb2`` and its GFS-Wave companion,
``sflux``, GEFS-Aerosols, HRRR, RRFS, WOOF-NAM), read as byte ranges."""

from __future__ import annotations

import logging
import os
from collections.abc import Callable, Mapping

from .. import http
from ..bundles import BUNDLES, PRECIPITATION_RATE_BUNDLE_ID
from ..derive import average_window_start
from ..errors import DownloadError
from ..idx import field_byte_range
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from .runs import model_object_url
from .shared import frame_variable_ids

LOG = logging.getLogger(__name__)

# GFS objects (pgrb2 and sflux, including .idx files) are mirrored bit-for-bit
# on several clouds. Google's mirror serves through its global edge and is
# dramatically faster than the us-east-1 AWS bucket from East Asia (about
# 2.7 MB/s against 0.6 MB/s), so it is the default; override with
# XUE_GFS_BASE_URL (e.g. https://noaa-gfs-bdp-pds.s3.amazonaws.com).
BASE_URL = os.environ.get("XUE_GFS_BASE_URL", "https://storage.googleapis.com/global-forecast-system")
# GEFS is mirrored the same way (registry.opendata.aws/noaa-gefs-bdp-pds; the
# chem member's aerosol files under it, ``.idx`` sidecars included), so the
# aerosol source takes Google's copy too; override with XUE_GEFS_BASE_URL
# (e.g. https://noaa-gefs-pds.s3.amazonaws.com).
GEFS_BASE_URL = os.environ.get(
    "XUE_GEFS_BASE_URL", "https://storage.googleapis.com/gfs-ensemble-forecast-system"
).rstrip("/")
# HRRR is mirrored the same way (registry.opendata.aws/noaa-hrrr-pds), and
# neither copy of a cycle fills in a whole run at once: the hours land one
# by one, not always in order, and one mirror can hold an hour the other
# does not yet (an hour on Google and not on S3, or the other way round).
# So a frame is fetched from the first mirror that has it, and a
# cycle is complete only when one mirror has every hour of it.
HRRR_BASE_URLS = tuple(
    url.strip().rstrip("/")
    for url in os.environ.get(
        "XUE_HRRR_BASE_URLS",
        "https://storage.googleapis.com/high-resolution-rapid-refresh,https://noaa-hrrr-bdp-pds.s3.amazonaws.com",
    ).split(",")
    if url.strip()
)
# RRFS has one copy on NODD; NOMADS throttles a run's worth of ranges.
RRFS_BASE_URL = os.environ.get("XUE_RRFS_BASE_URL", "https://noaa-rrfs-ops-pds.s3.amazonaws.com").rstrip("/")
# WOOF-NAM has one copy, Recast's own host, which keeps a run for seven days.
WOOFNAM_BASE_URL = os.environ.get("XUE_WOOFNAM_BASE_URL", "https://woof-nam.recastsystems.com").rstrip("/")
if not HRRR_BASE_URLS:
    raise ValueError("XUE_HRRR_BASE_URLS must contain at least one URL")


# NOAA moved the per-cycle files into an ``atmos/`` subdirectory with this
# run; the archived cycles before it (the bucket reaches back to about
# 2021-01) keep them directly under the cycle, so historical showcase cases
# built from old runs need the flat layout.
ATMOS_SUBDIRECTORY_FROM = "2021032300"


def _noaa_cycle_prefix(run: GfsRun) -> str:
    subdirectory = "atmos/" if run.id >= ATMOS_SUBDIRECTORY_FROM else ""
    return f"{BASE_URL}/gfs.{run.date}/{run.cycle}/{subdirectory}"


def object_url(run: GfsRun, forecast_hour: int) -> str:
    return f"{_noaa_cycle_prefix(run)}gfs.t{run.cycle}z.pgrb2.0p25.f{forecast_hour:03d}"


def sflux_object_url(run: GfsRun, forecast_hour: int) -> str:
    """GFS surface flux files, published next to pgrb2 in the same bucket."""
    return f"{_noaa_cycle_prefix(run)}gfs.t{run.cycle}z.sfluxgrbf{forecast_hour:03d}.grib2"


def hrrr_object_url(run: GfsRun, forecast_hour: int, *, base_url: str | None = None) -> str:
    """The HRRR 2-D surface file of one forecast hour — its own bucket
    (``noaa-hrrr-bdp-pds``, mirrored by Google like GFS), one directory per
    day, the CONUS domain's files under ``conus/``, the hour in two digits:
    the model never runs past F48."""
    base = (base_url or HRRR_BASE_URLS[0]).rstrip("/")
    return f"{base}/hrrr.{run.date}/conus/hrrr.t{run.cycle}z.wrfsfcf{forecast_hour:02d}.grib2"


def rrfs_object_url(run: GfsRun, forecast_hour: int, family: str = "2dfld") -> str:
    """One forecast hour of one RRFS CONUS file family."""
    return (
        f"{RRFS_BASE_URL}/rrfs.{run.date}/{run.cycle}/rrfs.t{run.cycle}z.{family}.3km.f{forecast_hour:03d}.conus.grib2"
    )


def woofnam_object_url(run: GfsRun, forecast_hour: int) -> str:
    """The WOOF-NAM ``awphys`` file of one forecast hour on NCEP grid 218:
    NOAA's NAM layout under Recast's own names, a directory per day and
    cycle, the hour in two digits (the run stops at F84), a wgrib2 ``.idx``
    beside every object."""
    return (
        f"{WOOFNAM_BASE_URL}/woof-nam/12km/{run.date}/{run.cycle}z/"
        f"woof-nam.t{run.cycle}z.awphys{forecast_hour:02d}.tm00.grib2"
    )


def gefsaero_object_url(run: GfsRun, forecast_hour: int) -> str:
    """The GEFS-Aerosols two-dimensional file of one forecast hour: the
    GEFS cycle's ``chem`` member, its 0.25° product directory (the only
    one the aerosol run publishes at that resolution), every field of the
    frame in one object with an ``.idx`` beside it — the NOAA layout, so
    the pgrb2 record path reads it."""
    return f"{GEFS_BASE_URL}/gefs.{run.date}/{run.cycle}/chem/pgrb2ap25/gefs.chem.t{run.cycle}z.a2d_0p25.f{forecast_hour:03d}.grib2"


def wave_object_url(run: GfsRun, forecast_hour: int) -> str:
    """The cycle's GFS-Wave gridded file on the global 0.25° grid — the
    ``wave`` companion family of the GFS source. It sits beside ``atmos/``
    rather than inside it, and has since the wave model joined the cycle
    with the same GFSv16 upgrade that introduced ``atmos/``. Its files land
    on their own schedule — the f240 usually within minutes of the pgrb2
    f240, occasionally twenty minutes after it — which is why a run is not
    complete until its companion frames are there too."""
    return f"{BASE_URL}/gfs.{run.date}/{run.cycle}/wave/gridded/gfswave.t{run.cycle}z.global.0p25.f{forecast_hour:03d}.grib2"


def companion_object_url(run: GfsRun, forecast_hour: int, family: str) -> str:
    """The object one companion family (``sources.CompanionFile.id``) of a
    NOAA source publishes for one forecast hour."""
    if family == "wave":
        return wave_object_url(run, forecast_hour)
    if family == "prslev":
        return rrfs_object_url(run, forecast_hour, family)
    raise DownloadError(f"unknown companion file family: {family}")


def grib_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    """Both ends of the primary object and of each companion family's: a
    NOAA cycle writes its hours in order, so the last proves the rest."""
    urls = [model_object_url(run, 0, spec.id), model_object_url(run, hours, spec.id)]
    for companion in spec.companion_files:
        urls += [companion_object_url(run, 0, companion.id), companion_object_url(run, hours, companion.id)]
    return all(exists(url) for url in urls)


def hrrr_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # Every hour, on one mirror: the hours of a cycle land out of order
    # and the two copies disagree for a while, so the ends prove nothing.
    # The ``.idx`` the build reads lands on its own, up to ten minutes
    # after the GRIB it describes, so both are probed.
    # A mirror that cannot be probed is a mirror that cannot serve.
    for base_url in HRRR_BASE_URLS:
        try:
            if all(
                exists(url) and exists(url + ".idx")
                for url in (
                    hrrr_object_url(run, hour, base_url=base_url)
                    for hour in spec.forecast_hours(hours, cycle=run.time.hour)
                )
            ):
                return True
        except DownloadError as exc:
            LOG.warning("could not probe HRRR mirror %s: %s", base_url, exc)
    return False


def rrfs_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # Every hour of both families, ``.idx`` included: the bucket's hours land
    # out of order (F079 after F084 on 2026-11-05 12Z), so the ends prove nothing.
    return all(
        exists(url) and exists(url + ".idx")
        for hour in spec.forecast_hours(hours, cycle=run.time.hour)
        for url in (rrfs_object_url(run, hour), rrfs_object_url(run, hour, "prslev"))
    )


def window_index_qualifier(spec: SourceSpec, variable_id: str, forecast_hour: int) -> str | None:
    """The ``.idx`` phrase that picks a windowed-precipitation source's
    accumulation out of the records of its parameter
    (``SourceSpec.windowed_precipitation``): the one whose interval runs
    from the start of the window the hour falls in, ``:0-6 hour acc fcst:``
    at F06 and ``:12-13 hour acc fcst:`` at F13 on a twelve-hour window.
    The same file may hold the last three hours' total beside it
    (``:3-6 hour acc fcst:``), which the field and surface alone do not
    tell from it. None for every other variable, and on every other
    source."""
    if not spec.windowed_precipitation or forecast_hour <= 0:
        return None
    derivation = BUNDLES[PRECIPITATION_RATE_BUNDLE_ID].derivation
    assert derivation is not None
    total_id = next((input_id for input_id in spec.input_variable_ids if input_id in derivation.inputs), None)
    if variable_id != total_id:
        return None
    window_start = average_window_start(forecast_hour, spec.accumulation_window_hours)
    return f":{window_start}-{forecast_hour} hour acc fcst:"


def _download_noaa_records(
    url: str, variable_ids: tuple[str, ...], qualifiers: Mapping[str, str] | None = None
) -> bytes:
    """The requested records of one NOAA object, located through its
    ``.idx`` sidecar and fetched as byte ranges, in the order given.
    ``qualifiers`` names, per variable, a phrase the line must carry in
    place of the entry's own ``index_qualifier``: what a frame's hour adds
    to it (:func:`window_index_qualifier`)."""
    if not variable_ids:
        return b""
    index_text = http.fetch_text(url + ".idx")
    byte_ranges = [
        field_byte_range(
            index_text,
            variable.index_field,
            excluded_phrases=variable.excluded_index_phrases,
            alternate_fields=variable.alternate_index_fields,
            qualifier=(qualifiers or {}).get(variable.id, variable.index_qualifier),
        )
        for variable in (VARIABLES[variable_id] for variable_id in variable_ids)
    ]
    return b"".join(http.fetch_range(url, byte_range) for byte_range in byte_ranges)


def download_noaa_payload(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, input_ids: tuple[str, ...] | None = None
) -> bytes:
    """One frame's GRIB: the primary file's records, then each companion
    family's — so a frame narrowed to one family's variables (a bundle group
    of the fan-out build) touches only that family's object."""
    wanted = frame_variable_ids(spec, forecast_hour, input_ids)
    qualifiers = {
        variable_id: qualifier
        for variable_id in wanted
        if (qualifier := window_index_qualifier(spec, variable_id, forecast_hour)) is not None
    }
    payload = _download_noaa_records(
        model_object_url(run, forecast_hour, spec.id),
        tuple(variable_id for variable_id in wanted if spec.companion_of(variable_id) is None),
        qualifiers,
    )
    for companion in spec.companion_files:
        url = companion_object_url(run, forecast_hour, companion.id)
        payload += _download_noaa_records(
            url, tuple(variable_id for variable_id in wanted if variable_id in companion.variable_ids), qualifiers
        )
    return payload


def download_hrrr_payload(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, input_ids: tuple[str, ...] | None = None
) -> bytes:
    """One HRRR frame from the first mirror that has it: a mirror still
    missing the hour answers 404 for the ``.idx``, and one holding a
    truncated copy answers 416 for a record past its end; either way the
    next is tried. Any other failure is the frame's."""
    wanted = frame_variable_ids(spec, forecast_hour, input_ids)
    missing: list[str] = []
    for base_url in HRRR_BASE_URLS:
        url = hrrr_object_url(run, forecast_hour, base_url=base_url)
        try:
            return _download_noaa_records(url, wanted)
        except DownloadError as exc:
            if http.http_error_code(exc) not in {404, 416}:
                raise
            missing.append(base_url)
            LOG.warning(
                "HRRR mirror cannot serve f%02d of %s (%s), trying the next: %s", forecast_hour, run.id, exc, base_url
            )
    raise DownloadError(f"no HRRR mirror has run {run.id} f{forecast_hour:02d}: " + ", ".join(missing))
