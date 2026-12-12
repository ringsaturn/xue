"""The annual anomaly as a showcase case, written straight from its codes.

``xue era5-annual`` quantizes each year's anomaly (:mod:`.annual`) and
writes the case directory itself: the map store and the series store with
the converter's own store writer, the poster, the manifest and the catalog
row. No series file and no GDAL are involved. ``tmpa2m`` is registered
(``variables.py``, ``quantize.py``) and published by no source, so its label,
unit, parameter block, codebook and predictor are read from the registry
here and nothing in ``sources.py`` names it. The case's prose, tags and
credit are data in ``annual_case.json`` beside this module.
"""

from __future__ import annotations

import json
import logging
import math
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np

from .. import zarrstore
from ..common import crc32_hex
from ..grid import GridInfo
from ..manifest import build_bin_manifest, write_bin_manifest
from ..metadata import build_metadata
from ..poster import encode_poster
from ..quantize import PROFILES
from ..report import bundle_manifest_entry
from ..showcase import CASE_SIDECAR, LOCALES, SHOWCASE_DIRECTORY, CaseSpec, build_catalog_entry
from ..sources import source_spec
from ..variables import variable_spec
from .annual import AnnualRecord, annual_record, record_module
from .series import Era5Error

LOG = logging.getLogger(__name__)

ZARR_HINT = "install the zarr dependency group: uv sync --group zarr --inexact"

MODEL = "era5"
BUNDLE_ID = "tmpa2m"
PROFILE = "quality"
TIMELINE = "yearly"
"""How the case's axis reads: frame ``n`` is the year ``n`` after the run
time's, whatever the nominal hours between frames say."""

GLOBE = (-180.0, -90.0, 180.0, 90.0)

CODEBOOK = PROFILES[PROFILE][BUNDLE_ID]
"""The registered codebook of the profile the case is written in."""

CASE_FILE = Path(__file__).with_name("annual_case.json")

CELSIUS_RANGE = (-100.0, 70.0)
"""What an annual mean 2 m temperature in degrees Celsius lies inside,
widely: a record in kelvin, or one whose packing was not undone, lies
outside it."""


# -- the monthly means ---------------------------------------------------------


def open_monthly(path: Path) -> tuple[Any, float]:
    """The monthly means array at ``path`` and the factor its values are
    multiplied by to be degrees Celsius (its ``scale_factor`` attribute, 1
    without one). zarr-python is the ``zarr`` dependency group, imported
    here so that nothing else needs it."""
    try:
        import zarr
    except ImportError as exc:
        raise Era5Error(f"reading the monthly means needs zarr-python; {ZARR_HINT}") from exc
    try:
        array = zarr.open_array(str(path), mode="r")
    except Exception as exc:
        raise Era5Error(f"{path} does not open as a Zarr array: {exc}") from exc
    attributes = dict(array.attrs)
    scale = attributes.get("scale_factor", 1.0)
    if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not math.isfinite(scale) or scale <= 0:
        raise Era5Error(f"{path}: scale_factor {scale!r} is not a positive number")
    if attributes.get("add_offset", 0) != 0:
        raise Era5Error(f"{path}: an add_offset is not undone; the scaled values must be degrees Celsius")
    return array, float(scale)


def read_record(path: Path, first_year: int, last_year: int) -> AnnualRecord:
    """The annual record of ``first_year`` to ``last_year`` from the monthly
    means array at ``path``, which must be on the reanalysis's grid and hold
    exactly those years."""
    array, scale = open_monthly(path)
    (width, height), _tile = source_spec(MODEL).family_grid(None)
    shape = tuple(array.shape)
    if len(shape) != 3 or shape[1:] != (height, width):
        raise Era5Error(f"{path} has shape {shape}; monthly means are [month, {height}, {width}]")
    record = annual_record(array, first_year, last_year, scale=scale)
    if not np.isfinite(record.annual).all():
        raise Era5Error(f"{path} holds values that are not numbers")
    low, high = float(record.annual.min()), float(record.annual.max())
    if low < CELSIUS_RANGE[0] or high > CELSIUS_RANGE[1]:
        raise Era5Error(
            f"{path}: annual means from {low:.1f} to {high:.1f} are not 2 m temperatures in degrees Celsius"
        )
    return record


def write_record_module(path: Path, record: AnnualRecord) -> None:
    """Write the shell's record module (:func:`.annual.record_module`)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(record_module(record), encoding="utf-8")
    LOG.info("wrote %s", path)


# -- the case's prose ----------------------------------------------------------


def load_prose(path: Path = CASE_FILE) -> dict[str, Any]:
    """The case's id, years, tags, credit, and its title and summary in every
    locale a case is published in."""
    prose = json.loads(path.read_text(encoding="utf-8"))
    years = prose.get("years")
    if (
        not isinstance(prose.get("id"), str)
        or not isinstance(prose.get("credit"), str)
        or not isinstance(years, list)
        or len(years) != 2
        or not all(isinstance(year, int) for year in years)
        or not isinstance(prose.get("tags"), list)
        or not all(isinstance(tag, str) for tag in prose["tags"])
    ):
        raise Era5Error(f"{path} must give the case's id, years [first, last], tags and credit")
    for key in ("title", "summary"):
        text = prose.get(key)
        missing = [
            locale
            for locale in LOCALES
            if not isinstance(text, dict) or not isinstance(text.get(locale), str) or not text[locale].strip()
        ]
        if missing:
            raise Era5Error(f"{path}: {key} is missing {', '.join(missing)}")
    return prose


# -- the stores and the manifest -----------------------------------------------


def published_grid(height: int, width: int) -> GridInfo:
    """The global grid the case is published on: rows from 90°N, columns from
    180°W, the layout every global source is published in."""
    return GridInfo(
        width=width,
        height=height,
        first_longitude=-180.0,
        first_latitude=90.0,
        longitude_step=360.0 / width,
        latitude_step=-180.0 / (height - 1),
    )


def anomaly_codes(record: AnnualRecord) -> list[np.ndarray]:
    """One plane of codes a year, on :func:`published_grid`. The record's
    columns start at 0°E, so each plane is turned half way round."""
    width = record.annual.shape[-1]
    if width % 2:
        raise Era5Error("a grid starting at 0°E needs an even number of columns to start at 180°W instead")
    planes = []
    clipped = 0
    for index in range(len(record.annual)):
        anomaly = record.anomaly(index)
        clipped += int(np.count_nonzero((anomaly < CODEBOOK.minimum) | (anomaly > CODEBOOK.maximum)))
        planes.append(CODEBOOK.quantize(np.roll(anomaly, width // 2, axis=1)))
    if clipped:
        LOG.warning("%d anomalies lie outside %s..%s and were clipped", clipped, CODEBOOK.minimum, CODEBOOK.maximum)
    return planes


def bundle_metadata(first_year: int, frames: int, grid: GridInfo) -> dict[str, Any]:
    """The bundle's metadata, as every bundle of the ``era5`` source carries
    it (:func:`~xuebuild.metadata.build_metadata`), with the one registered
    variable. The axis is nominal: a frame an hour from the first year's
    first hour, read as a frame a year."""
    return build_metadata(
        datetime(first_year, 1, 1, tzinfo=UTC),
        list(range(frames)),
        grid,
        PROFILE,
        (BUNDLE_ID,),
        source=source_spec(MODEL),
    )


def write_stores(
    case_dir: Path, first_year: int, codes: Sequence[np.ndarray], *, tile: tuple[int, int]
) -> dict[str, Any]:
    """Write the case's map store, series store, poster and manifest into
    ``case_dir`` from one plane of codes a year, and return the manifest.

    The stores take the variable's registered predictor. The poster is the
    first year's plane, as a poster is of any bundle: the viewer paints it
    while the bundle opens, in place of the first frame."""
    frames = len(codes)
    if frames < 2:
        raise Era5Error("a case needs at least two years")
    height, width = codes[0].shape
    grid = published_grid(height, width)
    run_time = datetime(first_year, 1, 1, tzinfo=UTC)
    source = source_spec(MODEL)
    case_dir.mkdir(parents=True, exist_ok=True)

    planes = zarrstore.CodesSource(
        bundle_metadata(first_year, frames, grid),
        {BUNDLE_ID: list(codes)},
        {BUNDLE_ID: variable_spec(BUNDLE_ID).predictor},
        tile,
    )
    store = zarrstore.write_store(planes, case_dir / f"{BUNDLE_ID}.zarr")
    series = zarrstore.write_store(planes, case_dir / f"{BUNDLE_ID}.series.zarr", series=True)
    LOG.info(
        "wrote %s (%.2f MB) and %s (%.2f MB)",
        store.path,
        store.byte_length / 1e6,
        series.path,
        series.byte_length / 1e6,
    )

    payload, poster_grid = encode_poster(codes[0], grid)
    poster_path = case_dir / f"{BUNDLE_ID}.poster.bin"
    poster_path.write_bytes(payload)
    poster = {
        "path": str(poster_path),
        "width": poster_grid.width,
        "height": poster_grid.height,
        "byteLength": len(payload),
        "crc32": crc32_hex(payload),
        "metadataJson": json.dumps(bundle_metadata(first_year, frames, poster_grid)),
    }

    entry = bundle_manifest_entry(
        {"variable": BUNDLE_ID, "container": False, "zarr": store.to_dict(), "series": series.to_dict()},
        case_dir,
        poster,
        grid=grid,
    )
    manifest = build_bin_manifest(
        run_time,
        bundles=[entry],
        expected_hours=frames - 1,
        model=source.manifest_model,
        product=source.product,
        require_core_variables=False,
    )
    write_bin_manifest(
        case_dir / "manifest.json", manifest, force=True, expected_hours=frames - 1, require_core_variables=False
    )
    return manifest


# -- the catalog row -----------------------------------------------------------


def write_sidecar(output_root: Path, prose: dict[str, Any] | None = None) -> dict[str, Any]:
    """Write the case's catalog row (``case.json``) from its manifest on disk
    and the prose, and return it. Nothing of the stores is read, so the prose
    changes without a rebuild."""
    prose = load_prose() if prose is None else prose
    case_dir = output_root / SHOWCASE_DIRECTORY / prose["id"]
    manifest_path = case_dir / "manifest.json"
    if not manifest_path.is_file():
        raise Era5Error(f"case {prose['id']} is not built at {case_dir}; build it from the monthly means first")
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    bundle = next((item for item in manifest["bundles"] if item["variable"] == BUNDLE_ID), None)
    if bundle is None or "grid" not in bundle:
        raise Era5Error(f"{manifest_path} is not this case's manifest: it has no {BUNDLE_ID} bundle with a grid")
    first_year = datetime.fromisoformat(manifest["runTime"].replace("Z", "+00:00")).year
    built = [first_year, first_year + manifest["forecastHours"]]
    if built != prose["years"]:
        raise Era5Error(
            f"the prose describes {prose['years'][0]}-{prose['years'][1]}, the built case {built[0]}-{built[1]}"
        )
    spec = CaseSpec(
        id=prose["id"],
        title=prose["title"],
        summary=prose["summary"],
        model=MODEL,
        run="",
        dataset="",
        hours=manifest["forecastHours"],
        bbox=GLOBE,
        variables=(BUNDLE_ID,),
        default_variable=BUNDLE_ID,
        event_time=None,
        tags=tuple(prose["tags"]),
        credit=prose["credit"],
        profile=PROFILE,
        timeline=TIMELINE,
    )
    entry = build_catalog_entry(spec, manifest, manifest_bytes, {"grid": bundle["grid"]})
    (case_dir / CASE_SIDECAR).write_text(json.dumps(entry, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    LOG.info("wrote %s", case_dir / CASE_SIDECAR)
    return entry


def write_case(output_root: Path, record: AnnualRecord, prose: dict[str, Any] | None = None) -> dict[str, Any]:
    """Write the whole case under ``output_root`` (the data root) from an
    annual record, and return its catalog row."""
    prose = load_prose() if prose is None else prose
    if [record.first_year, record.last_year] != prose["years"]:
        raise Era5Error(
            f"the case's prose describes {prose['years'][0]}-{prose['years'][1]}, "
            f"the record {record.first_year}-{record.last_year}"
        )
    _grid, tile = source_spec(MODEL).family_grid(None)
    write_stores(output_root / SHOWCASE_DIRECTORY / prose["id"], record.first_year, anomaly_codes(record), tile=tile)
    return write_sidecar(output_root, prose)
