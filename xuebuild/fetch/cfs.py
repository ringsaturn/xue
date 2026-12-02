"""NCEP CFSv2's per-variable time series objects, split into frames."""

from __future__ import annotations

import logging
import os
import shutil
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .. import http
from ..common import write_bytes_atomic
from ..errors import DownloadError
from ..idx import ByteRange, coalesce_ranges, series_byte_ranges
from ..model import GfsRun
from ..sources import SourceSpec, family_frame_path
from ..variables import VARIABLES
from .shared import frame_variable_ids

LOG = logging.getLogger(__name__)

# NCEP CFSv2 has one AWS Open Data bucket and no mirror
# (registry.opendata.aws/noaa-cfs-pds), anonymous, with an ``.idx`` beside
# every object. Override with XUE_CFS_BASE_URL.
CFS_BASE_URL = os.environ.get("XUE_CFS_BASE_URL", "https://noaa-cfs-pds.s3.amazonaws.com").rstrip("/")


# -- CFSv2 ---------------------------------------------------------------------
#
# ``cfs.<YYYYMMDD>/<HH>/time_grib_01/<name>.01.<run>.daily.grb2``, one object
# per variable holding that variable's whole nine-month run, with an ``.idx``
# beside it. The cycle's analysis sits in another family
# (``6hrly_grib_01/flxf<run>.01.<run>.grb2``) and is not read: the source's
# axis starts at the first six-hour step (``SourceSpec.first_hour``).

# Ensemble member: 01 is the only one of the four that runs the full nine
# months, and it is in every cycle.
CFS_MEMBER = "01"
# The object each input's records live in. These stems are NCEP's own
# spelling of the quantity and belong to this source alone — like an
# Open-Meteo variable name, but for one source only, so the registry does
# not carry them. The wind pair shares one object.
CFS_SERIES_FILES: dict[str, str] = {
    "tmp2m": "tmp2m",
    "prate": "prate",
    "ugrd10m": "wnd10m",
    "vgrd10m": "wnd10m",
    "tcdc": "tcdcclm",
    "dswrf": "dswsfc",
    "tmpsfc": "tmpsfc",
    "icec": "icecon",
    "icetk": "icethk",
    # The pressure-level family (``sources.CFS_PGB_IDS``), one object per
    # quantity and surface: the height is ``z``, the temperature ``t``, the
    # wind pair one ``wnd`` object per surface as at 10 m, the specific
    # humidity ``q``, and the vertical velocity and sea level pressure their
    # own names. These objects are on the 1° grid, so what is fetched from
    # them goes into the family's own frame file (``sources.family_frame_path``).
    "prmsl": "prmsl",
    "vvel500": "vvel500",
    **{f"hgt{level}": f"z{level}" for level in (1000, 850, 700, 500, 200)},
    **{f"tmp{level}": f"t{level}" for level in (1000, 850, 700, 500, 250, 200)},
    **{
        f"{component}{level}": f"wnd{level}"
        for level in (1000, 925, 850, 700, 500, 250, 200)
        for component in ("ugrd", "vgrd")
    },
    **{f"spfh{level}": f"q{level}" for level in (925, 850, 700, 500)},
}
# How many frames at each end of what a fetch wrote are read back with the
# GRIB2 header index. Every record came out of a range the server confirmed
# by Content-Range and length, so re-reading all eleven hundred frames would
# only cost time; the ends catch a mis-cut.
CFS_VERIFY_FRAMES = 2


def cfs_series_url(run: GfsRun, name: str) -> str:
    """The object holding one CFSv2 variable's whole run."""
    return f"{CFS_BASE_URL}/cfs.{run.date}/{run.cycle}/time_grib_{CFS_MEMBER}/{name}.{CFS_MEMBER}.{run.id}.daily.grb2"


def cfs_variable_url(run: GfsRun, variable_id: str) -> str:
    """The object one input variable is read from."""
    try:
        name = CFS_SERIES_FILES[variable_id]
    except KeyError:
        raise DownloadError(f"CFSv2 publishes no time series for {variable_id}") from None
    return cfs_series_url(run, name)


def cfs_frame_name(spec: SourceSpec, run: GfsRun, forecast_hour: int) -> str:
    """The GRIB one frame of a CFSv2 run is split into — the name every
    other source's fetch writes, the hour running to four digits of its own
    accord past f999."""
    return f"{spec.id}.{run.id}.f{forecast_hour:03d}.grib2"


def _cfs_series_ranges(index_text: str, variable_id: str, *, file_size: int | None = None) -> dict[int, ByteRange]:
    """Where each frame of one input lives in its time-series object."""
    variable = VARIABLES[variable_id]
    return series_byte_ranges(
        index_text,
        variable.index_field,
        file_size=file_size,
        alternate_fields=variable.alternate_index_fields,
    )


def cfs_run_is_complete(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    *,
    fetch: Callable[[str], str] | None = None,
    measure: Callable[[str], int | None] | None = None,
) -> bool:
    """Whether every object a CFSv2 run needs carries its records through
    ``hours``.

    A time-series object is written as the model runs, and its sidecar can
    describe records whose bytes have not landed, so two things are asked of
    each: the ``.idx`` names a record at ``hours`` *with a successor*, which
    is what fixes its end, and the object measures at least that far
    (:func:`remote_length`). The wind pair is asked twice, once per field,
    because the two are written in separate blocks.
    """
    read = fetch or http.fetch_text
    length = measure or http.remote_length
    for variable_id in spec.input_variable_ids:
        url = cfs_variable_url(run, variable_id)
        try:
            index_text = read(url + ".idx")
        except DownloadError as exc:
            if http.http_error_code(exc) == 404:
                LOG.info("CFSv2 run %s has no %s time series yet", run.id, variable_id)
                return False
            raise
        # No file size: the sidecar's last record is left out, so a record
        # answered here is one whose end the sidecar itself fixes.
        byte_range = _cfs_series_ranges(index_text, variable_id).get(hours)
        if byte_range is None:
            LOG.info("CFSv2 run %s has no %s record at f%03d yet", run.id, variable_id, hours)
            return False
        measured = length(url)
        if measured is None or measured <= byte_range.end:
            LOG.info(
                "CFSv2 run %s has the %s f%03d record in its .idx but only %s bytes of data",
                run.id,
                variable_id,
                hours,
                measured,
            )
            return False
    return True


def _cfs_frames_to_fetch(paths: dict[int, Path], variable_ids: tuple[str, ...], *, force: bool) -> list[int]:
    """The hours whose frame is missing or does not hold what this build
    asked for. A readable frame is reused as every other source's is, and a
    narrowed run downloads only the hours it is short of. Asked once per
    family: the primary frame and a grid family's sibling are written
    separately and can be short of different hours."""
    from ..grib2 import inspect_grib_fast

    if force:
        return list(paths)
    missing: list[int] = []
    for hour, path in paths.items():
        if not path.is_file():
            missing.append(hour)
            continue
        try:
            frames = inspect_grib_fast(path, variable_ids)
        except Exception:
            missing.append(hour)
            continue
        if any(frame.lead_seconds != hour * 3600 for frame in frames.values()):
            missing.append(hour)
    return missing


def _cfs_object_index(url: str) -> tuple[str, int | None]:
    """One time-series object's sidecar and measured length. Read once per
    object rather than once per input, since the wind pair shares one."""
    return http.fetch_text(url + ".idx"), http.remote_length(url)


def _download_cfs_series(
    url: str,
    variable_id: str,
    hours: list[int],
    destination: Path,
    *,
    index_text: str,
    file_size: int | None,
) -> dict[int, tuple[int, int]]:
    """One input's records for ``hours``, in as few range requests as the
    object's layout allows, written to ``destination`` in hour order.

    Returns where each hour's record landed in that file. The records of one
    field are stored in hour order, so a whole run is one request and a run
    cut short is one per block the object interleaves (CFSv2's wind object
    alternates a block of U records with the same block of V records, so the
    pair costs one request each)."""
    ranges = _cfs_series_ranges(index_text, variable_id, file_size=file_size)
    absent = [hour for hour in hours if hour not in ranges]
    if absent:
        raise DownloadError(
            f"{url} carries no {variable_id} record at forecast hour {absent[0]} "
            f"({len(absent)} of {len(hours)} missing)"
        )
    wanted = [ranges[hour] for hour in hours]
    blobs = coalesce_ranges(wanted)
    LOG.info("downloading %s of %s in %d range request(s)", variable_id, url.rsplit("/", 1)[-1], len(blobs))
    placement: dict[int, tuple[int, int]] = {}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("wb") as handle:
        bases: list[int] = []
        base = 0
        for blob in blobs:
            bases.append(base)
            handle.write(http.fetch_range(url, blob))
            base += blob.length
    index = 0
    for hour in hours:
        byte_range = ranges[hour]
        while not (blobs[index].start <= byte_range.start and byte_range.end <= blobs[index].end):
            index += 1
        placement[hour] = (bases[index] + byte_range.start - blobs[index].start, byte_range.length)
    return placement


def fetch_cfs_run(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool = False,
    input_ids: tuple[str, ...] | None = None,
) -> list[Path]:
    """A CFSv2 run, fetched series-major and written frame-major.

    Every other fetched forecast reads one object per frame and takes the
    records it wants out of each; CFSv2 publishes the transpose, one object
    per variable holding the whole run, so a build reads each variable once
    as a handful of very large ranges and then cuts the frames out of what
    it read. The frames it writes are exactly what the frame-by-frame
    sources write — one GRIB per hour, the records in the order the build
    asked for them — so nothing downstream of the fetch knows the
    difference.

    A ``--bundles`` group narrows ``input_ids`` and so touches only that
    group's objects, which is what lets the fanned-out publish work
    unchanged.

    The pressure-level inputs are on another grid than the surface ones, so
    they are a grid family: their records go into a sibling frame file of
    their own (``sources.family_frame_path``) rather than into the frame,
    because a GRIB whose messages disagree on the grid is not a file GDAL
    can read. Each family is short of its own hours and is filled
    separately; a group that asks for one family alone writes that family's
    files and nothing else.
    """
    from ..grib2 import inspect_grib_fast

    destination = raw_root / f"{spec.id}.{run.id}"
    forecast_hours = spec.forecast_hours(hours)
    variable_ids = frame_variable_ids(spec, forecast_hours[0], input_ids)
    if not variable_ids:
        raise DownloadError("a CFSv2 fetch needs at least one input variable")
    # The variables of each family, in source order, and where that family's
    # frames live. The frame *names* are the primary family's either way, so
    # the run's frame list is the same list whichever families a build reads.
    frame_names = {hour: destination / cfs_frame_name(spec, run, hour) for hour in forecast_hours}
    families: dict[str | None, tuple[str, ...]] = {}
    for variable_id in variable_ids:
        companion = spec.grid_family_of(variable_id)
        family = companion.id if companion is not None else None
        families[family] = families.get(family, ()) + (variable_id,)
    paths = {
        family: {hour: family_frame_path(path, family) for hour, path in frame_names.items()} for family in families
    }
    needed = {
        family: _cfs_frames_to_fetch(paths[family], family_ids, force=force) for family, family_ids in families.items()
    }
    if not any(needed.values()):
        LOG.info("reusing %d readable CFSv2 frames in %s", len(frame_names), destination)
        return [frame_names[hour] for hour in forecast_hours]
    LOG.info(
        "fetching %d of %d CFSv2 frames of run %s (%d variables in %d file famil%s)",
        max(len(hours_needed) for hours_needed in needed.values()),
        len(frame_names),
        run.id,
        len(variable_ids),
        len(families),
        "y" if len(families) == 1 else "ies",
    )
    # The series are cut up as soon as they are all down, so they live in a
    # directory of their own under the run: `discover_inputs` lists files,
    # not directories, so a crash between the two leaves nothing a build
    # would mistake for a frame.
    series_root = destination / "series"
    series_root.mkdir(parents=True, exist_ok=True)
    # Only the variables of a family that is short of something are read.
    wanted_ids = tuple(
        variable_id for family, family_ids in families.items() if needed[family] for variable_id in family_ids
    )
    series_paths = {
        variable_id: series_root / f"{spec.id}.{run.id}.series.{variable_id}.grb2" for variable_id in wanted_ids
    }
    family_of = {variable_id: family for family, family_ids in families.items() for variable_id in family_ids}
    try:
        # One sidecar read and one measurement per object, before anything is
        # downloaded: the wind pair shares an object, and a run that turns out
        # to be short of an hour says so before a hundred megabytes move.
        objects = {
            url: _cfs_object_index(url)
            for url in dict.fromkeys(cfs_variable_url(run, variable_id) for variable_id in wanted_ids)
        }

        def download(variable_id: str) -> tuple[str, dict[int, tuple[int, int]]]:
            url = cfs_variable_url(run, variable_id)
            index_text, file_size = objects[url]
            return variable_id, _download_cfs_series(
                url,
                variable_id,
                needed[family_of[variable_id]],
                series_paths[variable_id],
                index_text=index_text,
                file_size=file_size,
            )

        workers = max(1, min(spec.fetch_concurrency, len(wanted_ids)))
        with ThreadPoolExecutor(max_workers=workers) as executor:
            placements = dict(executor.map(download, wanted_ids))
        handles = {variable_id: series_paths[variable_id].open("rb") for variable_id in wanted_ids}
        try:
            for family, family_ids in families.items():
                for hour in needed[family]:
                    payload = bytearray()
                    for variable_id in family_ids:
                        offset, length = placements[variable_id][hour]
                        handle = handles[variable_id]
                        handle.seek(offset)
                        record = handle.read(length)
                        if len(record) != length:
                            raise DownloadError(f"{series_paths[variable_id]} is short of the f{hour:03d} record")
                        payload += record
                    write_bytes_atomic(paths[family][hour], bytes(payload))
        finally:
            for handle in handles.values():
                handle.close()
    finally:
        shutil.rmtree(series_root, ignore_errors=True)
    # Every frame is cut from ranges the server confirmed by Content-Range
    # and length, so the records are read back out of the ends of what was
    # written rather than out of all thousand-odd frames.
    for family, family_ids in families.items():
        hours_needed = needed[family]
        for hour in hours_needed[:CFS_VERIFY_FRAMES] + hours_needed[-CFS_VERIFY_FRAMES:]:
            path = paths[family][hour]
            try:
                frames = inspect_grib_fast(path, family_ids)
            except Exception as exc:
                raise DownloadError(f"the CFSv2 frame written for f{hour:03d} cannot be read: {exc}") from exc
            for variable_id, frame in frames.items():
                if frame.lead_seconds != hour * 3600:
                    raise DownloadError(
                        f"the CFSv2 frame written for f{hour:03d} carries {variable_id} at "
                        f"f{frame.lead_seconds // 3600:03d}"
                    )
    return [frame_names[hour] for hour in forecast_hours]
