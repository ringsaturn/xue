"""The CMA radar mosaic read out of its archive (:mod:`xuebuild.cmaarchive`)."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .. import cmaarchive
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec
from .shared import MRMS_FETCH_FILENAME

LOG = logging.getLogger(__name__)

# The CMA radar mosaic's archive (xuebuild/cmaarchive.py): one Zarr store
# per UTC day on a private bucket, named by the environment alone.
CMA_ARCHIVE_VARIABLE = cmaarchive.ARCHIVE_VARIABLE
CMA_PRODUCT = cmaarchive.PRODUCT
CMA_ZOOM = cmaarchive.ZOOM
CMA_GRID_STEP = cmaarchive.GRID_STEP


# -- CMA radar mosaic ---------------------------------------------------------
#
# The archive is one Zarr store per UTC day, each with a complete 240-slot
# ``time`` axis and a ``slot_status`` saying which slots were written (1),
# never fetched (0) or never published by the portal (2). Everything below
# reads it through xuebuild/cmaarchive.py: a listing reads the two small
# index arrays of each day the window touches, a fetch reads the written
# frames as well and writes them as one NetCDF series.

_CMA_TIME_FORMAT = "%Y-%m-%dT%H:%M:%SZ"


def cma_archive() -> str:
    """The archive base (an ``s3://bucket/prefix`` or a directory), from
    :data:`CMA_ARCHIVE_VARIABLE`; unset is the operator's error."""
    return cmaarchive.archive_base()


def cma_archive_slots(
    start: datetime, hours: int, *, written: Callable[[str, datetime, datetime], list[datetime]] | None = None
) -> list[datetime]:
    """The written slots the archive holds from ``start`` through ``hours``
    past it, inclusive, in time order — the frames a window from there
    would hold. ``written`` is the archive lookup (the bucket by default)."""
    base = cma_archive()
    return sorted((written or cmaarchive.written_slots)(base, start, start + timedelta(hours=hours)))


def cma_window_slots(
    spec: SourceSpec, run: GfsRun, hours: int, *, written: Callable[..., list[datetime]] | None = None
) -> list[datetime]:
    """The written slots of one window: from the run's hour through
    ``hours`` past it, inclusive. Each is on the six-minute mark."""
    return cma_archive_slots(run.time, hours, written=written)


def latest_cma_slot(
    spec: SourceSpec, *, now: datetime | None = None, written: Callable[..., list[datetime]] | None = None
) -> datetime:
    """The newest slot the archive has written — the end of the live
    window. The stores of today and yesterday are asked (the day the
    window starts in and the one before it, so the answer is the same on
    either side of midnight); an archive with nothing written in the last
    day is a feed that is down."""
    current = (now or datetime.now(UTC)).astimezone(UTC).replace(minute=0, second=0, microsecond=0)
    start = current - timedelta(hours=25)
    slots = cma_archive_slots(start, 26, written=written)
    if not slots:
        raise DownloadError(f"{spec.manifest_model} has no written slot in the archive since {start.isoformat()}")
    return slots[-1]


def cma_run_is_complete(
    spec: SourceSpec, run: GfsRun, hours: int, *, written: Callable[..., list[datetime]] | None = None
) -> bool:
    """Whether a named window has fully landed: the archive has written a
    slot at or past the window's end. The hour after the end is asked for
    too, so a window whose last slot the portal never published still
    counts once the archive has moved past it."""
    end = run.time + timedelta(hours=hours)
    slots = cma_archive_slots(run.time, hours + 1, written=written)
    return any(slot >= end for slot in slots)


def cma_frame_name(spec: SourceSpec, run: GfsRun) -> str:
    """The local name of a window's series file: ``cma.<run>.nc``."""
    return f"{spec.id}.{run.id}.nc"


def fetch_cma_run(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool,
    input_ids: tuple[str, ...] | None,
) -> list[Path]:
    """Fetch one window of the CMA mosaic out of its archive: the written
    slots between the run's hour and ``hours`` past it, read out of the
    daily stores and written as one NetCDF series, with a ``fetch.json``
    beside it in the shape the MRMS fetch leaves (one entry per frame with
    its slot) so ``window_summary`` and the rolling publish read both
    alike. Nothing is cached between rounds: a window is a few megabytes
    of range reads and the archive's newest frames change every round, so
    the series is always read afresh (``force`` changes nothing)."""
    if input_ids is not None and any(variable_id not in spec.input_variable_ids for variable_id in input_ids):
        raise DownloadError(f"{spec.manifest_model} publishes {list(spec.input_variable_ids)}, not {list(input_ids)}")
    base = cma_archive()
    destination = raw_root / f"{spec.id}.{run.id}"
    output = destination / cma_frame_name(spec, run)
    if output.exists():
        output.unlink()
    window = cmaarchive.read_window(base, run.time, run.time + timedelta(hours=hours))
    if window is None:
        raise DownloadError(f"{spec.manifest_model} has no written slot for run {run.id} through +{hours} h")
    cmaarchive.write_series(window, output)
    if not output.is_file():
        raise DownloadError(f"the CMA series was not written at {output}")
    record = {
        "model": spec.id,
        "run": run.id,
        "hours": hours,
        "cadenceSeconds": spec.cadence_seconds,
        "grid": window.grid,
        "series": output.name,
        "frames": [{"path": output.name, "slot": slot.strftime(_CMA_TIME_FORMAT)} for slot in window.times],
    }
    destination.mkdir(parents=True, exist_ok=True)
    (destination / MRMS_FETCH_FILENAME).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    LOG.info("%s run %s: %d frames in %s", spec.manifest_model, run.id, len(window.times), output)
    return [output]
