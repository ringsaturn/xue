"""Geostationary disks, read through their platform's reader
(:mod:`xuebuild.satellite`)."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path

from .. import satellite
from ..errors import DownloadError
from ..model import GfsRun
from ..satellite import fetch as satellite_fetch
from ..satellite import producers as satellite_producers
from ..sources import SourceSpec
from ..variables import VARIABLES
from .shared import MRMS_FETCH_FILENAME

LOG = logging.getLogger(__name__)


def satellite_platform(spec: SourceSpec) -> satellite.Platform:
    if spec.platform is None:
        raise DownloadError(f"{spec.manifest_model} is not a satellite source")
    return satellite.platform(spec.platform)


def satellite_grid(spec: SourceSpec) -> satellite_fetch.TargetGrid:
    """The grid a satellite source is warped onto — its own region, or the
    platform's — held to the source table's ``production_grid`` so a
    build's completeness check and the fetch agree."""
    if spec.grid_step is None:
        raise DownloadError(f"{spec.manifest_model} declares no grid step")
    grid = satellite_fetch.target_grid(satellite_platform(spec), spec.grid_step, spec.region)
    if (grid.width, grid.height) != spec.production_grid:
        whose = "source" if spec.region else "platform"
        raise DownloadError(
            f"{spec.manifest_model}: the {whose}'s region at {spec.grid_step}° is {grid.width} x {grid.height}, "
            f"not the production grid {spec.production_grid}"
        )
    return grid


def latest_satellite_slot(
    spec: SourceSpec, *, now: datetime | None = None, fetch: Callable[[str], str] | None = None
) -> datetime:
    """The newest slot whose tiles have all landed for the source's first
    channel — the end of the live window."""
    platform = satellite_platform(spec)
    return satellite_fetch.latest_slot(
        platform,
        platform.channel(spec.input_variable_ids[0]),
        now=now,
        fetch=fetch,
        cadence_seconds=spec.cadence_seconds,
        region=spec.region,
    )


def satellite_run_is_complete(
    spec: SourceSpec, run: GfsRun, hours: int, *, now: datetime | None = None, fetch: Callable[[str], str] | None = None
) -> bool:
    """Whether a named window has fully landed: the bucket's newest
    complete slot is at or past the window's end. ``now`` is where the
    reader's newest-few listing starts from (a day's directories, an
    hour's, a six-hour search), so a test on a fixture passes its own."""
    return latest_satellite_slot(spec, now=now, fetch=fetch) >= run.time + timedelta(hours=hours)


def satellite_case_grid(spec: SourceSpec, bbox: tuple[float, float, float, float]) -> satellite_fetch.TargetGrid:
    """The cells a case's crop keeps of the published grid
    (:func:`grid.crop_grid`), as a grid of their own: a case warps
    only those, from only the tiles reaching into them, and the
    converter's crop of that grid by the same box is the whole of it. The
    edges stay in the platform's frame, so a disk running past 180°E keeps
    its longitudes."""
    from ..grid import GridInfo, crop_grid  # the converter imports nothing of the fetch's

    grid = satellite_grid(spec)
    published = GridInfo(
        width=grid.width,
        height=grid.height,
        first_longitude=grid.first_longitude,
        first_latitude=grid.first_latitude,
        longitude_step=grid.step,
        latitude_step=-grid.step,
    )
    window = crop_grid(published, bbox).crop
    assert window is not None
    west = grid.west + window.column_start * grid.step
    north = grid.north - window.row_start * grid.step
    return satellite_fetch.TargetGrid(
        west=round(west, 10),
        south=round(north - window.height * grid.step, 10),
        east=round(west + window.width * grid.step, 10),
        north=round(north, 10),
        step=grid.step,
    )


def satellite_ancillary_root(raw_root: Path) -> Path:
    """Where a producer's ancillary fields live, beside the run and frame
    directories: the staged CAMEL months ``make pull-r2-ancillary``
    mirrors under ``ancillary/camel/`` and the GFS records the DEBRA
    producer caches under ``ancillary/gfs/``."""
    return raw_root / "ancillary"


def satellite_series_stem(spec: SourceSpec, run: GfsRun) -> str:
    """The stem of a window's series files, one per variable:
    ``himawari.<run>`` → ``himawari.<run>.ir104.nc``."""
    return f"{spec.id}.{run.id}"


def fetch_satellite_run(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool,
    input_ids: tuple[str, ...] | None,
    bbox: tuple[float, float, float, float] | None = None,
    fetch: Callable[[str], str] | None = None,
    download: Callable[[str], bytes] | None = None,
) -> list[Path]:
    """Fetch one window of a satellite source: every slot from the run's
    hour through ``hours`` past it that the bucket holds whole, warped onto
    the published grid (or read back from the frame cache under
    ``raw_root/<source>-frames``, which ``force`` bypasses) and stacked into
    one NetCDF series, with a ``fetch.json`` beside it in the shape the
    MRMS fetch leaves so ``window_summary`` and the rolling publish read
    both alike. With ``bbox`` (a showcase case or a local run) the grid is
    the cells its crop keeps (:func:`satellite_case_grid`): a slot then
    costs the few tiles over the box, not the disk."""
    if input_ids is not None and any(variable_id not in spec.input_variable_ids for variable_id in input_ids):
        raise DownloadError(f"{spec.manifest_model} publishes {list(spec.input_variable_ids)}, not {list(input_ids)}")
    platform = satellite_platform(spec)
    channel_ids = (
        spec.input_variable_ids
        if input_ids is None
        else tuple(vid for vid in spec.input_variable_ids if vid in input_ids)
    )
    channels = tuple(platform.channel(channel_id) for channel_id in channel_ids)
    # A composite is produced when every channel it reads is fetched: the
    # rule `published_bundle_ids` applies to the source table, applied to
    # what this fetch was asked for.
    # A producer serving two listed bundles runs once (dict.fromkeys keeps
    # the first listing's order and drops the repeat).
    producers = tuple(
        dict.fromkeys(
            satellite_producers.producer_for(bundle_id)
            for bundle_id in spec.bundle_composite_ids
            if all(
                channel_id in channel_ids
                for channel_id in satellite_producers.producer_for(bundle_id).inputs_for(platform)
            )
        )
    )
    grid = satellite_grid(spec) if bbox is None else satellite_case_grid(spec, bbox)
    region = spec.region if bbox is None else (grid.west, grid.south, grid.east, grid.north)
    destination = raw_root / f"{spec.id}.{run.id}"
    window = satellite_fetch.fetch_window(
        platform,
        channels,
        run.time,
        hours,
        grid=grid,
        raw_root=raw_root,
        destination=destination,
        series_stem=satellite_series_stem(spec, run),
        units={channel.id: VARIABLES[channel.id].output_unit for channel in channels},
        producers=producers,
        ancillary_root=satellite_ancillary_root(raw_root),
        cadence_seconds=spec.cadence_seconds,
        region=region,
        source_id=spec.id,
        # Only a channel the source publishes is warped twice; one read
        # only as a composite's input has no use for its peak.
        peak_channel_ids=frozenset(
            channel.id
            for channel in channels
            if channel.id in satellite_fetch.PEAK_CHANNEL_IDS and channel.id in spec.bundle_scalar_ids
        ),
        force=force,
        fetch=fetch,
        download=download,
        concurrency=spec.fetch_concurrency,
    )
    record = {
        "model": spec.id,
        "run": run.id,
        "hours": hours,
        "cadenceSeconds": spec.cadence_seconds,
        "platform": platform.spacecraft,
        "grid": {
            "step": grid.step,
            "width": grid.width,
            "height": grid.height,
            "firstLongitude": grid.first_longitude,
            "firstLatitude": grid.first_latitude,
        },
        "series": {variable_id: path.name for variable_id, path in window.series.items()},
        "producers": [
            {
                "bundle": producer.bundle_id,
                "bundles": list(producer.bundle_ids),
                "id": producer.id,
                "version": producer.version,
                "inputs": list(producer.inputs_for(platform)),
            }
            for producer in producers
        ],
        "frames": [
            {
                "slot": item.slot.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "frames": {variable_id: path.name for variable_id, path in item.frames.items()},
                "tilesFetched": item.tiles,
            }
            for item in window.slots
        ],
    }
    (destination / MRMS_FETCH_FILENAME).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    LOG.info(
        "%s run %s: %d slots in %d series under %s",
        spec.manifest_model,
        run.id,
        len(window.slots),
        len(window.series),
        destination,
    )
    return list(window.series.values())
