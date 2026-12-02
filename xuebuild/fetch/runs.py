"""Runs across feed families: parsing and resolving a run, probing whether
it has landed, and fetching it through the family its source names
(:attr:`~xuebuild.sources.SourceSpec.feed`, :mod:`xuebuild.feeds`)."""

from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

from .. import http
from ..common import write_bytes_atomic
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec, source_spec
from .ecmwf import ECMWF_OPEN_DATA_MODELS
from .shared import frame_variable_ids

if TYPE_CHECKING:
    from ..feeds import Fetcher

LOG = logging.getLogger(__name__)


def floor_to_cycle(now: datetime, cycle_hours: int = 6) -> datetime:
    """The most recent cycle start at or before ``now``."""
    current = now.astimezone(UTC)
    return current.replace(hour=(current.hour // cycle_hours) * cycle_hours, minute=0, second=0, microsecond=0)


def parse_run(value: str, model: str = "gfs") -> GfsRun:
    """A ``YYYYMMDDHH`` cycle of ``model``, on one of the hours it runs."""
    spec = source_spec(model)
    cycles = ", ".join(f"{hour:02d}" for hour in range(0, 24, spec.cycle_hours)) if spec.cycle_hours > 1 else "any hour"
    try:
        parsed = datetime.strptime(value, "%Y%m%d%H").replace(tzinfo=UTC)
    except ValueError as exc:
        raise DownloadError(f"--run must be 'latest' or YYYYMMDDHH at {cycles} UTC") from exc
    if parsed.hour % spec.cycle_hours:
        raise DownloadError(f"{spec.manifest_model} cycles start at {cycles} UTC, not {parsed.hour:02d}")
    try:
        return GfsRun(parsed)
    except ValueError as exc:
        raise DownloadError(str(exc)) from exc


def latest_observation_slot(spec: SourceSpec, *, now: datetime | None = None) -> datetime:
    """The newest frame a live observation source's feed holds — what the
    rolling publish compares the live window against, and what
    ``resolve_run("latest")`` ends the window at."""
    return _fetcher(spec).latest_slot(spec, now=now)


def observation_window_start(spec: SourceSpec, newest: datetime, hours: int, raw_root: Path | None) -> datetime:
    """Where a live observation window starts: the hour ``hours - 1`` before
    the newest frame, every feed whose own listing or archive reaches that
    far back. A feed whose window cannot — the aurora cache, grown a frame
    a round; the HKO nowcast, one issue whose frames all lie ahead of the
    clock — answers for itself (``Feed.window_start``), always so that the
    run id is the hour of the window's first frame, which is the manifest's
    run time (the observation rule) and what the pointer requires."""
    return _fetcher(spec).window_start(spec, newest, hours, raw_root)


def _fetcher(spec: SourceSpec) -> Fetcher:
    # Imported here: every feed calls back into this package.
    from ..feeds import fetcher

    return fetcher(spec)


def model_object_url(run: GfsRun, forecast_hour: int, model: str) -> str:
    """The object one forecast hour of ``model`` is fetched from — the one
    a log line or a probe names."""
    spec = source_spec(model)
    return _fetcher(spec).object_url(spec, run, forecast_hour)


def _run_is_complete(
    run: GfsRun,
    hours: int,
    model: str,
    exists: Callable[[str], bool],
    *,
    now: datetime | None = None,
) -> bool:
    spec = source_spec(model)
    return _fetcher(spec).is_complete(spec, run, hours, exists, now=now)


def resolve_run(
    value: str,
    *,
    hours: int,
    now: datetime | None = None,
    max_cycles: int = 20,
    exists: Callable[[str], bool] = http.remote_exists,
    model: str = "gfs",
    raw_root: Path | None = None,
) -> GfsRun:
    spec = source_spec(model)
    label = spec.manifest_model
    if not spec.fetched:
        raise DownloadError(f"{label} is read from a local file, not fetched")
    if spec.observation:
        # A fetched observation has no published axis: a run is the window
        # starting at the run's hour, ``hours`` long. A named window is a
        # past one and must have fully landed — the bucket has moved past its
        # end. The latest window is the live one: the ``hours`` whole hours
        # ending with the hour of the bucket's newest frame, so the run is
        # that hour less ``hours - 1`` and the window's end lies ahead of
        # the newest frame, by definition incomplete. The window advances
        # by an hour whenever the newest frame crosses one, and each build
        # in between is a fuller copy of the same run.
        if hours < 1:
            raise DownloadError(f"a {label} window must be at least an hour long")
        if value == "latest":
            if not spec.live:
                raise DownloadError(f"{label} has no live feed: name the window's first hour with --run YYYYMMDDHH")
            newest = latest_observation_slot(spec, now=now)
            start = observation_window_start(spec, newest, hours, raw_root)
            LOG.info("%s newest frame %s, live window from %s", label, newest.isoformat(), start.isoformat())
            return GfsRun(start)
        run = parse_run(value, model)
        if not _run_is_complete(run, hours, model, exists, now=now):
            raise DownloadError(f"{label} run {run.id} has not fully landed on the bucket through +{hours} h")
        return run
    # Validate the horizon against the model's published axis up front, so an
    # off-axis --hours fails with the axis description instead of a 404. A
    # named run is checked against its own cycle, which may run longer.
    if value != "latest":
        run = parse_run(value, model)
        spec.forecast_hours(hours, cycle=run.time.hour)
        if not _run_is_complete(run, hours, model, exists, now=now):
            raise DownloadError(f"{label} run {run.id} is incomplete for f000 through f{hours:03d}")
        return run
    spec.forecast_hours(hours)

    cycle = timedelta(hours=spec.cycle_hours)
    candidate = floor_to_cycle(now or datetime.now(UTC), spec.cycle_hours)
    # ECMWF's 06 and 18 cycles stop short of the published axis, so a
    # horizon past them is answered by the newest 00 or 12 cycle.
    service = ECMWF_OPEN_DATA_MODELS.get(model)
    short_cycle_hours = service.short_cycle_hours if service is not None else None
    for _ in range(max_cycles):
        run = GfsRun(candidate)
        if short_cycle_hours is not None and hours > short_cycle_hours and run.cycle in {"06", "18"}:
            candidate -= cycle
            continue
        LOG.info("checking %s run %s", label, run.id)
        if _run_is_complete(run, hours, model, exists, now=now):
            return run
        candidate -= cycle
    raise DownloadError(f"could not find a complete {label} cycle in the last {max_cycles} runs")


def fetch_frame(
    run: GfsRun,
    forecast_hour: int,
    destination: Path,
    *,
    force: bool = False,
    model: str = "gfs",
    input_ids: tuple[str, ...] | None = None,
) -> Path:
    from ..eccodescli import repack_grid_simple
    from ..feeds import FrameFeed
    from ..gdal import inspect_grib

    spec = source_spec(model)
    feed = _fetcher(spec)
    if not isinstance(feed, FrameFeed):
        raise DownloadError(f"{spec.manifest_model} is not fetched one GRIB per forecast hour")
    carried = frame_variable_ids(spec, forecast_hour, input_ids)
    if not carried:
        # Every requested input is static (read at the analysis alone) or
        # optional there, so this frame carries nothing to fetch. A group
        # that could only ever fetch one frame is not a group the converter
        # can key an axis by; `assemble.bundle_groups` never emits one, and
        # asking for it directly is an error rather than a file of no
        # records a repack or an inspection would then fail on.
        requested = ", ".join(input_ids) if input_ids is not None else "the source's inputs"
        raise DownloadError(
            f"{spec.manifest_model} f{forecast_hour:03d} carries none of the requested records "
            f"({requested}): they are static or optional at the analysis"
        )
    output = destination / f"{spec.id}.{run.id}.f{forecast_hour:03d}.grib2"
    if output.exists() and not force:
        try:
            for variable_id in carried:
                inspect_grib(output, variable_id)
            LOG.info("reusing readable GRIB %s", output)
            return output
        except Exception as exc:
            raise DownloadError(
                "existing GRIB is unreadable or lacks required records (a file fetched "
                f"before a variable joined the download set qualifies), "
                f"enable a forced download to replace it: {output}"
            ) from exc
    LOG.info("downloading GRIB %s", output)
    url = feed.object_url(spec, run, forecast_hour)
    payload = feed.frame_payload(spec, run, forecast_hour, destination, input_ids)
    if spec.packing != "published":
        # CCSDS/AEC packed messages (DRS 5.42: the ECMWF open data, DWD's
        # and Météo-France's) and JPEG2000 packed ones (5.40: CMA's) are
        # repacked to grid_simple so any GDAL build can read the stored file.
        raw = output.with_suffix(f".{spec.packing}.grib2")
        repacked = output.with_suffix(".repack.grib2")
        write_bytes_atomic(raw, payload)
        try:
            repack_grid_simple(raw, repacked)
            repacked.replace(output)
        except Exception as exc:
            raise DownloadError(f"could not repack {spec.manifest_model} GRIB {url}: {exc}") from exc
        finally:
            raw.unlink(missing_ok=True)
            repacked.unlink(missing_ok=True)
    else:
        write_bytes_atomic(output, payload)
    try:
        for variable_id in carried:
            inspect_grib(output, variable_id)
    except Exception as exc:
        if output.exists():
            output.unlink()
        raise DownloadError(f"downloaded GRIB cannot be read by GDAL: {url}: {exc}") from exc
    return output


def fetch_run(
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool = False,
    model: str = "gfs",
    input_ids: tuple[str, ...] | None = None,
    bbox: tuple[float, float, float, float] | None = None,
) -> list[Path]:
    """Fetch every frame of a run through the source's feed
    (:attr:`SourceSpec.feed`), into ``raw_root``. ``bbox`` narrows a
    satellite window to the cells a crop to it keeps; every other source is
    fetched whole and cropped by the converter."""
    spec = source_spec(model)
    return _fetcher(spec).fetch_run(spec, run, hours, raw_root, force=force, input_ids=input_ids, bbox=bbox)


def fetch_frames(
    spec: SourceSpec,
    run: GfsRun,
    forecast_hours: list[int],
    destination: Path,
    *,
    force: bool = False,
    input_ids: tuple[str, ...] | None = None,
    attempts: int = 1,
) -> list[Path]:
    """Fetch the frames of a one-GRIB-per-hour feed, ``spec.fetch_concurrency``
    frames at a time (each frame is several fresh HTTPS round-trips, so a
    sequential fetch is latency-bound, not bandwidth-bound). Results keep
    frame order. A feed with ``attempts`` above one retries a failed frame
    in place so completed frames remain reusable."""

    def fetch_with_retries(hour: int) -> Path:
        for attempt in range(attempts):
            try:
                return fetch_frame(run, hour, destination, force=force, model=spec.id, input_ids=input_ids)
            except DownloadError as exc:
                if attempt + 1 == attempts:
                    raise
                delay_cap = min(180.0, 60.0 * (2**attempt))
                delay = random.uniform(60.0, delay_cap)
                LOG.warning(
                    "%s frame f%03d failed (%s), retrying in %.1fs",
                    spec.manifest_model,
                    hour,
                    exc,
                    delay,
                )
                time.sleep(delay)
        raise AssertionError("unreachable")

    if spec.fetch_concurrency <= 1:
        return [fetch_with_retries(hour) for hour in forecast_hours]
    with ThreadPoolExecutor(max_workers=spec.fetch_concurrency) as executor:
        return list(executor.map(fetch_with_retries, forecast_hours))
