"""JMA's precipitation nowcast, assembled by the jma-radar tool."""

from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .. import http, jmacli
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec
from .shared import MRMS_FETCH_FILENAME

LOG = logging.getLogger(__name__)

# The JMA precipitation nowcast tile service (xuebuild/sources.py, `jma`):
# `targetTimes_N1.json` lists the last three hours of five-minute analyses
# and is the one document this module reads itself; the tiles are fetched
# and decoded by the jma-radar tool (xuebuild/jmacli.py).
JMA_BASE_URL = os.environ.get("XUE_JMA_BASE_URL", "https://www.jma.go.jp/bosai/jmatile/data/nowc").rstrip("/")
JMA_TARGET_TIMES_URL = f"{JMA_BASE_URL}/targetTimes_N1.json"
JMA_ELEMENT = "hrpns"
# What the tool is asked for, and what `production_grid` describes: the
# zoom-8 tiles onto a square 0.005° grid over the radar coverage envelope,
# each cell the strongest class of the pixels it holds. A zoom-8 pixel is
# about 0.0055° of longitude (and 0.004-0.005° of latitude over Japan), so
# 0.005° is the finest grid the tiles support without a coarser zoom's
# nearest pick or a finer zoom's fifteenfold tile count; 0.01° read as
# blocks a kilometre wide at a city zoom.
JMA_ZOOM = 8
JMA_GRID_STEP = 0.005
JMA_BBOX = (121.0, 20.5, 149.0, 45.5)
JMA_RESAMPLING = "max"
# The tool's frame cache — one file per decoded frame, keyed by the grid —
# shared by every run under the raw root so a rolling rebuild fetches one
# frame and a rotation none. `make pull-r2-frames` / `push-r2-frames` keep a
# copy on the bucket, so a fresh runner does not ask the agency again.
JMA_FRAMES_DIRNAME = "jma-frames"
JMA_FETCH_CONCURRENCY = 6


# -- JMA ----------------------------------------------------------------------
#
# The agency's page lists its analyses in `targetTimes_N1.json` as
# `{"basetime": "YYYYMMDDHHMMSS", "validtime": ..., "elements": [...]}`,
# newest first, an analysis being an entry whose two times agree; the
# listing reaches three hours back. Everything else — the tiles, their
# decoding, the grid — is the jma-radar tool's (xuebuild/jmacli.py), which
# reads the same listing itself.

_JMA_TIME_FORMAT = "%Y%m%d%H%M%S"


def parse_jma_listing(payload: str, element: str = JMA_ELEMENT) -> list[datetime]:
    """The analysis times a `targetTimes` document lists for `element`,
    oldest first: entries whose basetime and validtime agree (a forecast's
    validtime is later). Entries that are not that shape are skipped."""
    try:
        entries = json.loads(payload)
    except json.JSONDecodeError as exc:
        raise DownloadError(f"JMA listing is not JSON: {exc}") from exc
    if not isinstance(entries, list):
        raise DownloadError("JMA listing is not a JSON array")
    times: set[datetime] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        basetime, validtime = entry.get("basetime"), entry.get("validtime")
        if not isinstance(basetime, str) or basetime != validtime or element not in entry.get("elements", []):
            continue
        try:
            times.add(datetime.strptime(basetime, _JMA_TIME_FORMAT).replace(tzinfo=UTC))
        except ValueError:
            continue
    return sorted(times)


def jma_analysis_times(*, fetch: Callable[[str], str] | None = None) -> list[datetime]:
    """Every analysis the tile service lists now, oldest first."""
    return parse_jma_listing((fetch or http.fetch_text)(JMA_TARGET_TIMES_URL))


def jma_window_slots(
    spec: SourceSpec, run: GfsRun, hours: int, *, fetch: Callable[[str], str] | None = None
) -> list[datetime]:
    """The listed analyses of one window: from the run's hour through
    ``hours`` past it, inclusive. Each is already on the five-minute mark,
    so the slot is the time itself."""
    start, end = run.time, run.time + timedelta(hours=hours)
    return [slot for slot in jma_analysis_times(fetch=fetch) if start <= slot <= end]


def latest_jma_slot(
    spec: SourceSpec, *, now: datetime | None = None, fetch: Callable[[str], str] | None = None
) -> datetime:
    """The newest analysis the tile service lists — the end of the live
    window. A listing with no analysis at all is a feed that is down."""
    times = jma_analysis_times(fetch=fetch)
    if not times:
        raise DownloadError(f"{spec.manifest_model} lists no analysis on the tile service")
    return times[-1]


def jma_run_is_complete(
    spec: SourceSpec, run: GfsRun, hours: int, *, fetch: Callable[[str], str] | None = None
) -> bool:
    """Whether a named window has fully landed: the listing reaches past
    the window's end. The listing is three hours deep, so a window older
    than that cannot be fetched either way — the tiles outlive the listing
    by days, but this pipeline never guesses tile URLs."""
    times = jma_analysis_times(fetch=fetch)
    end = run.time + timedelta(hours=hours)
    return bool(times) and times[-1] >= end and times[0] <= run.time


def jma_frame_name(spec: SourceSpec, run: GfsRun) -> str:
    """The local name of a window's series file: ``jma.<run>.nc``."""
    return f"{spec.id}.{run.id}.nc"


#: How long, and how often, a fetch waits for the jma-radar tool's copy of
#: the listing to catch up with this build's. The listing is served through
#: a CDN that caches it for a minute per edge, and the tool reads it over a
#: connection of its own: the analysis this build was started for is on the
#: copy the build read and, a second later, not yet on the tool's. Three
#: waits of twenty seconds cover one cache lifetime.
JMA_LISTING_RETRIES = 3
JMA_LISTING_RETRY_SECONDS = 20.0


def fetch_jma_run(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool,
    input_ids: tuple[str, ...] | None,
    fetch: Callable[[str], str] | None = None,
) -> list[Path]:
    """Fetch one window of the JMA nowcast through the jma-radar tool: the
    analyses the listing holds between the run's hour and ``hours`` past it,
    decoded onto the published grid and written as one NetCDF series, with
    a ``fetch.json`` beside it in the shape the MRMS fetch leaves (one
    entry per frame with its slot) so ``window_summary`` and the rolling
    publish read both alike. The tool keeps one file per decoded frame
    under ``raw_root/jma-frames``; ``force`` discards the window's cached
    frames first so they are decoded from fresh tiles. The tool's copy of
    the listing may lag the one this build read (``fetch``, the network by
    default) by up to the CDN's minute; while it delivers less than that
    listing holds for the window, the tool is asked again, so a rolling
    publish started for a new analysis does not publish a window without
    it."""
    if input_ids is not None and any(variable_id not in spec.input_variable_ids for variable_id in input_ids):
        raise DownloadError(f"{spec.manifest_model} publishes {list(spec.input_variable_ids)}, not {list(input_ids)}")
    jmacli.version()
    destination = raw_root / f"{spec.id}.{run.id}"
    frames_dir = raw_root / JMA_FRAMES_DIRNAME
    output = destination / jma_frame_name(spec, run)
    if force and frames_dir.is_dir():
        for slot in jma_window_slots(spec, run, hours):
            for cached in frames_dir.glob(f"*/{JMA_ELEMENT}_{slot:{_JMA_TIME_FORMAT}}.nc"):
                LOG.info("discarding cached frame %s", cached)
                cached.unlink()

    def window() -> dict:
        return jmacli.fetch_window(
            start=run.id,
            hours=hours,
            zoom=JMA_ZOOM,
            step=JMA_GRID_STEP,
            bbox=JMA_BBOX,
            method=JMA_RESAMPLING,
            frames_dir=frames_dir,
            output=output,
            variable=spec.input_variable_ids[0],
            concurrency=JMA_FETCH_CONCURRENCY,
        )

    def delivered(summary: dict) -> datetime | None:
        stamps = [frame["validtime"] for frame in summary["frames"]]
        return datetime.strptime(max(stamps), _JMA_TIME_FORMAT).replace(tzinfo=UTC) if stamps else None

    listed = jma_window_slots(spec, run, hours, fetch=fetch)
    expected = listed[-1] if listed else None
    summary = window()
    for attempt in range(JMA_LISTING_RETRIES):
        newest = delivered(summary)
        if expected is None or (newest is not None and newest >= expected):
            break
        LOG.info(
            "jma-radar delivered %s while the listing reaches %s; asking again in %.0f s (%d of %d)",
            newest.strftime("%Y-%m-%dT%H:%M:%SZ") if newest else "nothing",
            expected.strftime("%Y-%m-%dT%H:%M:%SZ"),
            JMA_LISTING_RETRY_SECONDS,
            attempt + 1,
            JMA_LISTING_RETRIES,
        )
        time.sleep(JMA_LISTING_RETRY_SECONDS)
        summary = window()
    else:
        newest = delivered(summary)
        if expected is not None and (newest is None or newest < expected):
            LOG.warning(
                "jma-radar still delivers %s while the listing reaches %s; building what it delivered",
                newest.strftime("%Y-%m-%dT%H:%M:%SZ") if newest else "nothing",
                expected.strftime("%Y-%m-%dT%H:%M:%SZ"),
            )
    frames = summary["frames"]
    if not frames:
        raise DownloadError(f"{spec.manifest_model} lists no analysis for run {run.id} through +{hours} h")
    if not output.is_file():
        raise DownloadError(f"jma-radar reported a window but wrote no series at {output}")
    record = {
        "model": spec.id,
        "run": run.id,
        "hours": hours,
        "cadenceSeconds": spec.cadence_seconds,
        "grid": summary.get("grid"),
        "series": output.name,
        "frames": [
            {
                "path": output.name,
                "slot": datetime.strptime(frame["validtime"], _JMA_TIME_FORMAT).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "basetime": frame["basetime"],
                "frame": frame.get("path"),
            }
            for frame in frames
        ],
    }
    (destination / MRMS_FETCH_FILENAME).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    LOG.info("%s run %s: %d frames in %s", spec.manifest_model, run.id, len(frames), output)
    return [output]
