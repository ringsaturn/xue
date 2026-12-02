"""The MRMS bucket: one gzipped GRIB per product and scan, found by listing."""

from __future__ import annotations

import gzip
import json
import logging
import os
import re
import shutil
import xml.etree.ElementTree as ElementTree
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .. import http
from ..common import S3_NAMESPACE, s3_continuation, s3_list_pages, s3_list_query, s3_parse_page, write_bytes_atomic
from ..errors import DownloadError
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from .shared import MRMS_FETCH_FILENAME

LOG = logging.getLogger(__name__)

# MRMS is on its own AWS Open Data bucket (registry.opendata.aws/noaa-mrms-pds),
# anonymous, listable, and about a minute behind real time. There is no
# mirror and no ``.idx``: a frame is one whole gzipped GRIB per product,
# named by the product's observation time to the second, which only a
# directory listing can tell.
MRMS_BASE_URL = os.environ.get("XUE_MRMS_BASE_URL", "https://noaa-mrms-pds.s3.amazonaws.com").rstrip("/")
MRMS_DOMAIN = "CONUS"


# -- MRMS ---------------------------------------------------------------------
#
# ``CONUS/<Product>_<Level>/<YYYYMMDD>/MRMS_<Product>_<Level>_<YYYYMMDD>-<HHMMSS>.grib2.gz``,
# one object per product per frame. The composite reflectivity is stamped a
# jittered forty seconds past each two-minute mark (``000042``, ``000241``,
# ``000437``...), the precipitation rate on the mark; neither can be
# computed, so the day's directory is listed and each key's time is snapped
# down to its slot (``SourceSpec.cadence_seconds``).

_MRMS_KEY_TIME = re.compile(r"_(\d{8})-(\d{6})\.grib2\.gz$")
_MRMS_LISTING = "MRMS listing"


@dataclass(frozen=True)
class MrmsObject:
    """One MRMS object of one product, as the bucket lists it."""

    key: str
    observed: datetime
    """The observation time in the object name, to the second."""

    def slot(self, cadence_seconds: int) -> datetime:
        """The cadence slot the observation falls in: its time snapped down."""
        seconds = int(self.observed.timestamp()) // cadence_seconds * cadence_seconds
        return datetime.fromtimestamp(seconds, tz=UTC)


def mrms_object_slot(spec: SourceSpec, item: MrmsObject) -> datetime | None:
    """The published slot one object serves, or None when it serves none.

    The object's time is snapped down to the interval the bucket's objects
    come at (``SourceSpec.object_cadence_seconds``, or the published
    cadence where they are the same), and the slot is kept only when it
    falls on the published cadence: the reflectivity volume, scanned every
    two minutes and published every ten, takes the scan stamped in
    ``[mark, mark + 120 s)`` and no other, so every level of a frame is the
    one scan. With no object cadence every slot is kept, as the composite
    mosaic's always were."""
    if spec.cadence_seconds is None:
        raise DownloadError(f"{spec.manifest_model} declares no observation cadence")
    slot = item.slot(spec.object_cadence_seconds or spec.cadence_seconds)
    if int(slot.timestamp()) % spec.cadence_seconds:
        return None
    return slot


def mrms_product_prefix(product: str, day: datetime) -> str:
    """The bucket prefix of one product's directory for one UTC day."""
    return f"{MRMS_DOMAIN}/{product}/{day.astimezone(UTC):%Y%m%d}/"


def mrms_object_url(key: str) -> str:
    return f"{MRMS_BASE_URL}/{key}"


def parse_mrms_listing(xml_text: str) -> tuple[list[MrmsObject], str | None]:
    """The objects of one ``ListObjectsV2`` page and its continuation token,
    if the page was truncated. Keys that are not a product frame — the
    bucket carries nothing else under a product day, but a listing is
    somebody else's file — are skipped."""
    root = s3_parse_page(xml_text, _MRMS_LISTING)
    objects = _mrms_page_objects(root)
    return objects, s3_continuation(root, _MRMS_LISTING)


def _mrms_page_objects(root: ElementTree.Element) -> list[MrmsObject]:
    objects: list[MrmsObject] = []
    for contents in root.iter(f"{S3_NAMESPACE}Contents"):
        key = contents.findtext(f"{S3_NAMESPACE}Key") or ""
        match = _MRMS_KEY_TIME.search(key)
        if not match:
            continue
        try:
            observed = datetime.strptime(match.group(1) + match.group(2), "%Y%m%d%H%M%S").replace(tzinfo=UTC)
        except ValueError:
            continue
        objects.append(MrmsObject(key=key, observed=observed))
    return objects


def list_mrms_objects(product: str, day: datetime, *, fetch: Callable[[str], str] | None = None) -> list[MrmsObject]:
    """Every frame of one product on one UTC day, in key order. A day is at
    most 720 two-minute frames, one page at ``max-keys=1000``; the
    continuation token is followed all the same."""
    fetch = fetch or http.fetch_text
    prefix = mrms_product_prefix(product, day)
    objects: list[MrmsObject] = []
    for root in s3_list_pages(
        lambda token: fetch(f"{MRMS_BASE_URL}/?{s3_list_query(prefix, token, max_keys=1000)}"), _MRMS_LISTING
    ):
        objects.extend(_mrms_page_objects(root))
    return objects


def mrms_window_frames(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    input_ids: tuple[str, ...] | None = None,
    *,
    fetch: Callable[[str], str] | None = None,
) -> dict[datetime, dict[str, MrmsObject]]:
    """The frames of one window, keyed by slot: for every slot from the run's
    hour through ``hours`` past it (inclusive) that every requested product
    has an object in, the object of each product, in the source's input
    order. A slot is :func:`mrms_object_slot`'s: on a source published
    coarser than its objects come, only the objects at a published mark
    count. A slot any product lacks is left out — the axis allows the gap,
    and the next build takes the slot if the object lands later. Two objects
    of one product in one slot (a reissue) resolve to the later one.
    ``input_ids`` narrows the products, the way a bundle group's fetch
    does."""
    if spec.cadence_seconds is None:
        raise DownloadError(f"{spec.manifest_model} declares no observation cadence")
    wanted = (
        spec.input_variable_ids
        if input_ids is None
        else tuple(vid for vid in spec.input_variable_ids if vid in input_ids)
    )
    if not wanted:
        raise DownloadError(f"{spec.manifest_model} has no products to fetch for {input_ids}")
    start = run.time
    end = start + timedelta(hours=hours)
    days: list[datetime] = []
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    while day <= end:
        days.append(day)
        day += timedelta(days=1)
    per_product: list[dict[datetime, MrmsObject]] = []
    for variable_id in wanted:
        product = VARIABLES[variable_id].mrms_product
        if not product:
            raise DownloadError(f"{variable_id} is not an MRMS product")
        slots: dict[datetime, MrmsObject] = {}
        for listed_day in days:
            for item in list_mrms_objects(product, listed_day, fetch=fetch):
                slot = mrms_object_slot(spec, item)
                if (
                    slot is not None
                    and start <= slot <= end
                    and (slot not in slots or item.observed > slots[slot].observed)
                ):
                    slots[slot] = item
        per_product.append(slots)
    common = sorted(set.intersection(*(set(slots) for slots in per_product)))
    return {slot: {vid: slots[slot] for vid, slots in zip(wanted, per_product)} for slot in common}


def mrms_frame_name(spec: SourceSpec, run: GfsRun, slot: datetime) -> str:
    """The local name of one fetched frame: ``mrms.<run>.t<HHMM>.grib2``,
    the slot's offset from the run — hours and minutes, not a forecast
    hour, since there is no forecast."""
    offset = int((slot - run.time).total_seconds())
    if offset < 0 or offset % 60:
        raise DownloadError(f"{spec.manifest_model} slot {slot.isoformat()} is not a whole minute after run {run.id}")
    return f"{spec.id}.{run.id}.t{offset // 3600:02d}{offset % 3600 // 60:02d}.grib2"


def _download_mrms_frame(
    spec: SourceSpec, run: GfsRun, slot: datetime, objects: dict[str, MrmsObject], destination: Path, *, force: bool
) -> Path:
    """One frame: each product's object, decompressed, in input order, one
    GRIB with one message per product — the shape every other source's
    frame has downstream of the download."""
    from ..gdal import inspect_grib_multi

    output = destination / mrms_frame_name(spec, run, slot)
    if output.exists() and not force:
        try:
            # One gdalinfo pass for every product: a volume frame is 33.
            inspect_grib_multi(output, tuple(objects))
            LOG.info("reusing readable GRIB %s", output)
            return output
        except Exception as exc:
            raise DownloadError(
                "existing GRIB is unreadable or lacks required records (a file fetched "
                f"before a product joined the download set qualifies), "
                f"enable a forced download to replace it: {output}"
            ) from exc
    # The same objects fetched under another run's name — the previous
    # window of the rolling feed, whose frames this one overlaps — are the
    # same frame; the file is linked into place rather than downloaded again.
    previous = None
    if not force:
        previous = _fetched_mrms_frames(destination.parent, spec).get(frozenset(item.key for item in objects.values()))
    if previous is not None and previous != output and previous.is_file():
        LOG.info("reusing %s as %s", previous.name, output.name)
        destination.mkdir(parents=True, exist_ok=True)
        try:
            os.link(previous, output)
        except OSError:
            shutil.copyfile(previous, output)
        return output
    LOG.info("downloading GRIB %s", output)
    payload = b""
    for item in objects.values():
        url = mrms_object_url(item.key)
        body = http.get_ok(url)
        try:
            payload += gzip.decompress(body)
        except (OSError, EOFError) as exc:
            raise DownloadError(f"MRMS object is not a gzip file: {url}: {exc}") from exc
    write_bytes_atomic(output, payload)
    try:
        inspect_grib_multi(output, tuple(objects))
    except Exception as exc:
        if output.exists():
            output.unlink()
        raise DownloadError(f"downloaded GRIB cannot be read by GDAL: {output}: {exc}") from exc
    return output


def _fetched_mrms_frames(raw_root: Path, spec: SourceSpec) -> dict[frozenset[str], Path]:
    """Every frame some run directory under ``raw_root`` has fetched, by the
    set of bucket objects it was assembled from — what the ``fetch.json``
    each fetch leaves records. Read once per fetch and memoized on the
    root, since a window's frames are looked up one by one."""
    cached = _FETCHED_MRMS_FRAMES.get(raw_root)
    if cached is not None:
        return cached
    frames: dict[frozenset[str], Path] = {}
    for record_path in sorted(raw_root.glob(f"{spec.id}.*/{MRMS_FETCH_FILENAME}")):
        try:
            record = json.loads(record_path.read_text(encoding="utf-8"))
        except OSError, json.JSONDecodeError:
            continue
        for frame in record.get("frames", []):
            keys = frozenset(item["key"] for item in frame.get("objects", {}).values())
            if keys and set(frame.get("objects", {})) == set(spec.input_variable_ids):
                frames[keys] = record_path.parent / frame["path"]
    _FETCHED_MRMS_FRAMES[raw_root] = frames
    return frames


_FETCHED_MRMS_FRAMES: dict[Path, dict[frozenset[str], Path]] = {}


def fetch_mrms_run(
    spec: SourceSpec,
    run: GfsRun,
    hours: int,
    raw_root: Path,
    *,
    force: bool,
    input_ids: tuple[str, ...] | None,
) -> list[Path]:
    """Fetch one window of the MRMS mosaic (:func:`mrms_window_frames`),
    ``spec.fetch_concurrency`` frames at a time, and leave a ``fetch.json``
    beside the frames saying which object served each slot — what a
    rolling rebuild reads to know which frames it already has. Results are
    in slot order."""
    destination = raw_root / f"{spec.id}.{run.id}"
    frames = mrms_window_frames(spec, run, hours, input_ids)
    if not frames:
        raise DownloadError(f"{spec.manifest_model} has no frames on the bucket for run {run.id} through +{hours} h")
    LOG.info(
        "%s run %s: %d frames of %d products",
        spec.manifest_model,
        run.id,
        len(frames),
        len(next(iter(frames.values()))),
    )

    def download(slot: datetime) -> Path:
        return _download_mrms_frame(spec, run, slot, frames[slot], destination, force=force)

    slots = list(frames)
    if spec.fetch_concurrency <= 1:
        paths = [download(slot) for slot in slots]
    else:
        with ThreadPoolExecutor(max_workers=spec.fetch_concurrency) as executor:
            paths = list(executor.map(download, slots))
    record = {
        "model": spec.id,
        "run": run.id,
        "hours": hours,
        "cadenceSeconds": spec.cadence_seconds,
        "frames": [
            {
                "path": path.name,
                "slot": slot.strftime("%Y-%m-%dT%H:%M:%SZ"),
                "objects": {
                    variable_id: {"key": item.key, "observed": item.observed.strftime("%Y-%m-%dT%H:%M:%SZ")}
                    for variable_id, item in frames[slot].items()
                },
            }
            for slot, path in zip(slots, paths)
        ],
    }
    (destination / MRMS_FETCH_FILENAME).write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    _FETCHED_MRMS_FRAMES.pop(raw_root, None)
    return paths


def mrms_run_is_complete(
    spec: SourceSpec, run: GfsRun, hours: int, *, fetch: Callable[[str], str] | None = None
) -> bool:
    """Whether the window has fully landed: the bucket carries an object of
    every product at or past the window's end. The end slot itself may be a
    gap — an observation axis allows one — so what proves the window is
    that the products have moved past it. Any object counts, not only one
    at a published mark: the scans between the volume's ten-minute marks
    prove the feed has moved on just as well (the window's end is a mark,
    so an object snapped to the objects' own interval reaches it exactly
    when its time does)."""
    end = run.time + timedelta(hours=hours)
    object_cadence = spec.object_cadence_seconds or spec.cadence_seconds or 1
    for variable_id in spec.input_variable_ids:
        product = VARIABLES[variable_id].mrms_product
        latest = None
        for day in (end, end + timedelta(days=1)):
            objects = list_mrms_objects(product, day, fetch=fetch)
            if objects:
                latest = max(item.slot(object_cadence) for item in objects)
                break
        if latest is None or latest < end:
            return False
    return True


def latest_mrms_slot(
    spec: SourceSpec, *, now: datetime | None = None, fetch: Callable[[str], str] | None = None
) -> datetime:
    """The newest slot every product has an object in — the end of the live
    window. Today's directory is listed for each product, and yesterday's
    too when the day has just begun or a product's day is still empty, so
    the answer is the same on either side of midnight. A feed with no
    common slot in two days is down."""
    if spec.cadence_seconds is None:
        raise DownloadError(f"{spec.manifest_model} declares no observation cadence")
    current = (now or datetime.now(UTC)).astimezone(UTC)
    today = current.replace(hour=0, minute=0, second=0, microsecond=0)
    products = []
    for variable_id in spec.input_variable_ids:
        product = VARIABLES[variable_id].mrms_product
        if not product:
            raise DownloadError(f"{variable_id} is not an MRMS product")
        products.append(product)

    def slots_of(day: datetime, product: str) -> set[datetime]:
        slots = (mrms_object_slot(spec, item) for item in list_mrms_objects(product, day, fetch=fetch))
        return {slot for slot in slots if slot is not None}

    per_product = [slots_of(today, product) for product in products]
    if current - today < timedelta(hours=1) or not all(per_product):
        for slots, product in zip(per_product, products):
            slots.update(slots_of(today - timedelta(days=1), product))
    common = set.intersection(*per_product) if per_product else set()
    if not common:
        raise DownloadError(f"{spec.manifest_model} has no frame of every product on the bucket today or yesterday")
    return max(common)
