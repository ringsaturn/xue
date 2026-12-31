"""A static STAC catalog derived beside what the encoder publishes, so the
Zarr stores can be found the way the STAC ecosystem finds data.
``docs/stac.md`` is the contract: the layout, the Items, the Collections and
the extensions used.

Every document is a pure function of the manifest, the catalog row and the
source registry (no timestamps, no host names, relative links), so a run
built whole and one built in pieces derive the same documents
(``tests/test_assemble.py``). What a manifest does not carry the Item does
not claim: without a grid to read, an Item has a null geometry.
"""

from __future__ import annotations

import json
import posixpath
import re
import zlib
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from typing import Any

from .bundles import VECTOR_BUNDLES, bundle_variable_ids
from .errors import ManifestError, XueError
from .ladder import VARIANT_TIERS
from .liveitem import RUNS_FIELD, collection_runs, own_item_href
from .manifest import iso_z
from .reproject import ProjectedGrid
from .sources import SOURCES, SourceSpec, source_spec
from .variables import VARIABLES

STAC_VERSION = "1.1.0"
CATALOG_ID = "xue"
CATALOG_FILENAME = "catalog.json"
COLLECTION_FILENAME = "collection.json"
ITEM_FILENAME = "item.json"
INDEX_FILENAME = "index.json"
SHOWCASE_COLLECTION_ID = "showcase"
SHOWCASE_ITEMS_FILENAME = "items.json"

FORECAST_EXTENSION = "https://stac-extensions.github.io/forecast/v0.2.0/schema.json"
DATACUBE_EXTENSION = "https://stac-extensions.github.io/datacube/v2.3.0/schema.json"
PROJECTION_EXTENSION = "https://stac-extensions.github.io/projection/v2.0.0/schema.json"
FILE_EXTENSION = "https://stac-extensions.github.io/file/v2.1.0/schema.json"

# `application/vnd.zarr` is the media type pystac 1.14 registers for a Zarr
# store (`MediaType.VND_ZARR`, stac-utils/pystac#1554); the older
# `application/vnd+zarr` spelling is what earlier catalogs carry. The
# container has no registered type. The retired video companion, which
# manifests published with it still name (docs/format.md), is a raw H.264
# Annex B stream, which is what IANA's `video/H264` names.
ZARR_MEDIA_TYPE = "application/vnd.zarr"
CONTAINER_MEDIA_TYPE = "application/octet-stream"
POSTER_MEDIA_TYPE = "application/octet-stream"
VIDEO_MEDIA_TYPE = "video/H264"
JSON_MEDIA_TYPE = "application/json"
STAC_JSON_MEDIA_TYPE = "application/json"
GEOJSON_MEDIA_TYPE = "application/geo+json"

# `file:checksum` is a multihash: the multicodec table assigns CRC-32 the
# code 0x0132 (IEEE 802.3, the CRC every manifest field already carries), so
# the manifest's eight hex digits are a valid self-describing hash once the
# code (as an unsigned varint, `b2 02`) and the digest length (`04`) are put
# in front. The same value appears bare as `xue:crc32`, the artifact's `?v=`.
CRC32_MULTIHASH_PREFIX = "b20204"

_CRC32_PATTERN = re.compile(r"^[0-9a-f]{8}$")


class StacError(XueError):
    """A derived STAC document violates its own contract."""


# Who processes and hosts every catalog entry; the per-source producers and
# licences live in `stac_prose.json`.
_XUE_PROVIDER = {
    "name": "Xue",
    "roles": ["processor", "host"],
    "url": "https://github.com/ringsaturn/xue",
}


# The point products published beside the runs (`docs/sounding.md`,
# `docs/airport.md`, `docs/synop.md`, `docs/tc.md`, `docs/nexrad.md`, `docs/fire.md`, `docs/aq.md`,
# `docs/alerts.md`, `docs/airport-climate.md`): a fixed list rather than a registry,
# since each is its own pipeline under one delivery contract
# (`xuebuild/pointproduct.py`). They are the root catalog's other children.
POINT_PRODUCTS = ("sounding", "airport", "synop", "tc", "nexrad", "fire", "aq", "alerts", "airport-climate")

# The point products the root catalog names: those a scheduled pipeline
# publishes. `nexrad` has none (the shell reads the public Level III bucket
# itself, `docs/nexrad.md`), so its Collection is never on the bucket and a
# child naming it would be a dead link.
CATALOGUED_POINT_PRODUCTS = tuple(product for product in POINT_PRODUCTS if product != "nexrad")

NDJSON_MEDIA_TYPE = "application/x-ndjson"


# Every title, description, licence, provider and licence link the catalog
# publishes, keyed by source id and point product id: data, not code, so a
# wording change is an edit to one JSON document.
_PROSE: dict[str, dict[str, dict[str, Any]]] = json.loads(
    Path(__file__).with_name("stac_prose.json").read_text(encoding="utf-8")
)


def _point_product_prose(product: str) -> dict[str, Any]:
    """The catalog prose of a point product, from ``stac_prose.json``.

    None of the point products has an SPDX identifier to name, so the
    license is `other` with each product's terms linked (WMO Unified Data
    Policy, NOAA/NASA open data, per-network terms, ...)."""
    try:
        return _PROSE["pointProducts"][product]
    except KeyError as exc:  # pragma: no cover - the table is held to POINT_PRODUCTS by a test
        raise StacError(f"no catalog prose for point product {product}") from exc


def _source_prose(source: SourceSpec) -> dict[str, Any]:
    try:
        return _PROSE["sources"][source.id]
    except KeyError as exc:  # pragma: no cover - the table is held to the registry by a test
        raise StacError(f"no catalog prose for source {source.id}") from exc


def catalogued(source: SourceSpec) -> bool:
    """Whether the root catalog names the source's Collection: a source with
    a live feed, unless its prose marks it ``paused`` (its publishing is
    stopped and its runs taken off the bucket, so a child link would 404)."""
    return source.live and not _source_prose(source).get("paused", False)


def _stamp_year(text: str, start_datetime: str) -> str:
    """Fill the one placeholder the prose admits, ``{year}``: the year an
    attribution sentence names ("Contains modified EUMETSAT Meteosat data
    2026", the policy's "[Year of publication or distribution]"). It is the
    year of the run's first frame, ``start_datetime``'s leading four digits,
    so the document stays a function of the manifest and never of the
    clock."""
    return text.replace("{year}", start_datetime[:4])


# ---------------------------------------------------------------------------
# Reading a manifest


def _crc32_of(data: bytes) -> str:
    return f"{zlib.crc32(data) & 0xFFFFFFFF:08x}"


def _parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)


def _iso_duration(seconds: int) -> str:
    """An ISO 8601 duration in whole hours, minutes and seconds — ``PT240H``,
    ``PT6M``, ``PT2M`` — never days, so a lead time reads as the forecast
    hour it is."""
    if seconds < 0:
        raise StacError("a duration cannot be negative")
    hours, remainder = divmod(seconds, 3600)
    minutes, remainder = divmod(remainder, 60)
    parts = "".join(f"{count}{unit}" for count, unit in ((hours, "H"), (minutes, "M"), (remainder, "S")) if count)
    return f"PT{parts or '0S'}"


def _metadata_blocks(manifest: dict[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    """Every bundle metadata JSON the manifest carries, tagged with where it
    came from: ``video`` (the retired companion, on manifests published with
    it) describes the full grid, ``poster`` the decimated one. Videos first,
    so a grid is read exact wherever one exists."""
    blocks: list[tuple[str, dict[str, Any]]] = []
    for kind in ("video", "poster"):
        for bundle in manifest["bundles"]:
            descriptor = bundle.get(kind)
            if descriptor is not None:
                blocks.append((kind, json.loads(descriptor["metadataJson"])))
    return blocks


def _bundle_metadata(bundle: dict[str, Any]) -> dict[str, Any] | None:
    """A bundle's own metadata JSON, off whichever descriptor carries one
    (a video describes the full grid, a poster the decimated one; the
    variables' codebooks and the axis are the same either way)."""
    for kind in ("video", "poster"):
        descriptor = bundle.get(kind)
        if descriptor is not None:
            return json.loads(descriptor["metadataJson"])
    return None


def _grid_of(manifest: dict[str, Any]) -> dict[str, Any] | None:
    """The published grid, as ``{first_longitude, first_latitude,
    longitude_step, latitude_step, width, height, wraps}`` at full
    resolution, or None when the manifest carries no grid to read one from.

    A bundle's own ``grid`` — the block a store's ``attributes.xue.grid``
    carries, and every bundle of a run shares it — is authoritative. An older
    manifest predates the field, so the metadata blocks are the fallback: a
    video describes the full grid, a poster the decimated one, whose steps are
    halved back and whose dimensions stay decimated — the origin is then exact
    and the far edge is right to within one full cell.

    A grid on a map projection has none of those: it reads as ``{projection,
    block, dx, dy, width, height, wraps}``, ``projection`` the
    :class:`~xuebuild.reproject.ProjectedGrid` its block declares (read off the
    block's own cell centers) and ``dx``/``dy`` its steps by the same rule."""
    for bundle in manifest["bundles"]:
        grid = bundle.get("grid")
        if grid is not None and "projection" in grid:
            return _projected_grid_of(grid, 1)
        if grid is not None:
            longitude_step = float(grid["longitudeStep"])
            latitude_step = float(grid["latitudeStep"])
            return {
                "first_longitude": float(grid["firstLongitude"]),
                "first_latitude": float(grid["firstLatitude"]),
                "longitude_step": longitude_step,
                "latitude_step": latitude_step,
                "width": int(grid["width"]),
                "height": int(grid["height"]),
                "center_longitude_step": longitude_step,
                "center_latitude_step": latitude_step,
                "wraps": bool(grid.get("wrapLongitude", False)),
            }
    for kind, metadata in _metadata_blocks(manifest):
        grid = metadata["grid"]
        divisor = 2 if kind == "poster" else 1
        if "projection" in grid:
            return _projected_grid_of(grid, divisor)
        return {
            "first_longitude": float(grid["firstLongitude"]),
            "first_latitude": float(grid["firstLatitude"]),
            "longitude_step": float(grid["longitudeStep"]) / divisor,
            "latitude_step": float(grid["latitudeStep"]) / divisor,
            # The cell centers the extent is read off: the block's own.
            "width": int(grid["width"]),
            "height": int(grid["height"]),
            "center_longitude_step": float(grid["longitudeStep"]),
            "center_latitude_step": float(grid["latitudeStep"]),
            "wraps": bool(grid.get("wrapLongitude", False)),
        }
    return None


def _projected_grid_of(grid: dict[str, Any], divisor: int) -> dict[str, Any]:
    width, height = int(grid["width"]), int(grid["height"])
    projected = ProjectedGrid.from_metadata(grid["projection"], width, height)
    return {
        "projection": projected,
        "block": grid,
        "dx": projected.dx / divisor,
        "dy": projected.dy / divisor,
        "width": width,
        "height": height,
        "wraps": False,
    }


def _extent_of(grid: dict[str, Any]) -> list[float]:
    """``[west, south, east, north]`` over cell centers, the way
    ``showcase._grid_extent`` reads a cropped grid; a wrapping grid is the
    whole circle. A regional window across the antimeridian keeps its own
    frame (east < west), the GeoJSON convention for a bbox there. A projected
    grid's are the extremes of its footprint, over a rectangle its trapezoid
    does not fill."""
    if "projection" in grid:
        west, south, east, north = grid["projection"].footprint()
        return [
            round((west + 180.0) % 360.0 - 180.0, 6),
            round(south, 6),
            round((east + 180.0) % 360.0 - 180.0, 6),
            round(north, 6),
        ]
    west = grid["first_longitude"]
    north = grid["first_latitude"]
    south = north + (grid["height"] - 1) * grid["center_latitude_step"]
    if grid["wraps"]:
        west, east = -180.0, 180.0
    else:
        east = west + (grid["width"] - 1) * grid["center_longitude_step"]
        east = (east + 180.0) % 360.0 - 180.0
        west = (west + 180.0) % 360.0 - 180.0
    return [round(west, 6), round(min(south, north), 6), round(east, 6), round(max(south, north), 6)]


def _bbox_geometry(bbox: list[float]) -> dict[str, Any]:
    """A GeoJSON geometry for a bbox: one polygon, or two when the box
    crosses the antimeridian (west > east), as the STAC spec asks."""
    west, south, east, north = bbox

    def ring(w: float, e: float) -> list[list[float]]:
        return [[w, south], [e, south], [e, north], [w, north], [w, south]]

    if west <= east:
        return {"type": "Polygon", "coordinates": [ring(west, east)]}
    return {"type": "MultiPolygon", "coordinates": [[ring(west, 180.0)], [ring(-180.0, east)]]}


def _axis_offsets(time: dict[str, Any]) -> list[int]:
    """A bundle axis's frame offsets, in its own units."""
    if "frameOffsets" in time:
        return [int(offset) for offset in time["frameOffsets"]]
    first = int(time["firstFrameOffset"])
    step = int(time["frameStep"])
    return [first + index * step for index in range(int(time["frameCount"]))]


def _axis_seconds(time: dict[str, Any]) -> list[int]:
    unit = int(time["unitSeconds"])
    return [offset * unit for offset in _axis_offsets(time)]


def _time_axis_of(manifest: dict[str, Any]) -> tuple[list[int], bool]:
    """The union of every axis the manifest's metadata carries, in seconds
    from the run time, and whether it was read from metadata at all (else it
    is the whole declared ``forecastHours`` span, hour by hour, which is
    what a manifest with no metadata can say)."""
    leads: set[int] = set()
    for _, metadata in _metadata_blocks(manifest):
        leads.update(_axis_seconds(metadata["time"]))
    if leads:
        return sorted(leads), True
    return [hour * 3600 for hour in range(int(manifest["forecastHours"]) + 1)], False


def _record_years(manifest: dict[str, Any]) -> list[int]:
    """The years of a record of years (a case whose row says ``timeline:
    "yearly"``), ascending. Its axis is nominal: a frame's year is the UTC
    year of the run time plus the frame's offset in axis units (docs/stac.md,
    "The showcase"), over every axis the manifest's metadata carries. A
    manifest without metadata states only ``forecastHours``, the last offset
    of an axis read from zero."""
    offsets: set[int] = set()
    for _, metadata in _metadata_blocks(manifest):
        offsets.update(_axis_offsets(metadata["time"]))
    if not offsets:
        offsets = set(range(int(manifest["forecastHours"]) + 1))
    first = _parse_time(manifest["runTime"]).year
    years = [first + offset for offset in sorted(offsets)]
    if years[-1] > 9999:
        raise StacError(f"a record of years cannot reach the year {years[-1]}")
    return years


def _year_start(year: int) -> str:
    return f"{year:04d}-01-01T00:00:00Z"


def _yearly_dimension(years: list[int]) -> dict[str, Any]:
    """The ``time`` dimension of a record of years: each frame at the first
    instant of its year, with ``step`` in years where the record misses
    none and ``values`` where it does."""
    steps = {b - a for a, b in pairwise(years)}
    step = f"P{next(iter(steps))}Y" if len(steps) == 1 else None
    dimension: dict[str, Any] = {
        "type": "temporal",
        "extent": [_year_start(years[0]), _year_start(years[-1])],
        "step": step,
    }
    if step is None:
        dimension["values"] = [_year_start(year) for year in years]
    return dimension


def _temporal_dimension(run_time: datetime, leads: list[int]) -> dict[str, Any]:
    steps = {b - a for a, b in pairwise(leads)}
    step = _iso_duration(next(iter(steps))) if len(steps) == 1 else None
    dimension: dict[str, Any] = {
        "type": "temporal",
        "extent": [iso_z(run_time + timedelta(seconds=leads[0])), iso_z(run_time + timedelta(seconds=leads[-1]))],
        "step": step,
    }
    if step is None:
        # A piecewise axis (GFS is hourly to F120 then 3-hourly) has no single
        # step, so the exact instants are the only faithful spelling; the
        # datacube extension's `values` is that spelling.
        dimension["values"] = [iso_z(run_time + timedelta(seconds=lead)) for lead in leads]
    return dimension


def _spatial_dimensions(grid: dict[str, Any], bbox: list[float]) -> dict[str, Any]:
    if "projection" in grid:
        return _projected_dimensions(grid)
    return {
        "x": {
            "type": "spatial",
            "axis": "x",
            "extent": [bbox[0], bbox[2]],
            "step": abs(grid["longitude_step"]),
            "reference_system": 4326,
        },
        "y": {
            "type": "spatial",
            "axis": "y",
            "extent": [bbox[1], bbox[3]],
            "step": abs(grid["latitude_step"]),
            "reference_system": 4326,
        },
    }


def _projected_dimensions(grid: dict[str, Any]) -> dict[str, Any]:
    """The cube's two axes on a map projection: the grid's own, in metres, over
    its cell centers."""
    projected: ProjectedGrid = grid["projection"]
    wkt = projected.projection.wkt()
    last_x = projected.x0 + (projected.width - 1) * projected.dx
    last_y = projected.y0 + (projected.height - 1) * projected.dy
    return {
        "x": {
            "type": "spatial",
            "axis": "x",
            "extent": [projected.x0, last_x],
            "step": abs(grid["dx"]),
            "reference_system": wkt,
        },
        "y": {
            "type": "spatial",
            "axis": "y",
            "extent": [last_y, projected.y0],
            "step": abs(grid["dy"]),
            "reference_system": wkt,
        },
    }


def _projection_properties(grid: dict[str, Any]) -> dict[str, Any]:
    """The projection extension's fields of a grid on a map projection, which
    has no EPSG code. ``proj:bbox`` and ``proj:transform`` are the outer edges of
    the cells, where the grid block and the cube name their centers."""
    projected: ProjectedGrid = grid["projection"]
    left = projected.x0 - projected.dx / 2.0
    top = projected.y0 - projected.dy / 2.0
    return {
        "proj:code": None,
        "proj:wkt2": projected.projection.wkt(),
        "proj:shape": [projected.height, projected.width],
        "proj:bbox": [left, top + projected.height * projected.dy, left + projected.width * projected.dx, top],
        "proj:transform": [projected.dx, 0.0, left, 0.0, projected.dy, top],
    }


def _variables_of(manifest: dict[str, Any], dimensions: list[str]) -> dict[str, Any]:
    """One ``cube:variables`` entry per array the run publishes: a scalar
    bundle is one, a vector bundle its two components, a composite its
    three (the arrays its store holds). The label and unit come from the
    registry; a bundle the registry does not know — a manifest admits any
    well-formed name — is listed by name alone."""
    variables: dict[str, Any] = {}
    for bundle in manifest["bundles"]:
        bundle_id = bundle["variable"]
        metadata = _bundle_metadata(bundle)
        quantization = {
            variable["id"]: variable["quantization"]
            for variable in (metadata or {}).get("variables", [])
            if variable.get("quantization") is not None
        }
        for variable_id in bundle_variable_ids(bundle_id):
            entry: dict[str, Any] = {"dimensions": dimensions, "type": "data"}
            spec = VARIABLES.get(variable_id)
            if spec is not None:
                entry["description"] = spec.label
                entry["unit"] = spec.output_unit
            if variable_id != bundle_id:
                entry["xue:bundle"] = bundle_id
            if variable_id in quantization:
                # The codebook, so a client turns a stored code into a value
                # without opening the store's ``attributes.xue``.
                entry["xue:quantization"] = quantization[variable_id]
            variables[variable_id] = entry
    return variables


# ---------------------------------------------------------------------------
# Assets


def _file_fields(byte_length: int, crc32: str, *, single_file: bool) -> dict[str, Any]:
    """The size and the CRC of one artifact. ``file:checksum`` is a hash of
    one file's bytes, so a store — many objects, whose ``crc32`` is that of
    its root document — gets the bare ``xue:crc32`` only."""
    fields: dict[str, Any] = {"file:size": int(byte_length), "xue:crc32": crc32}
    if single_file:
        fields["file:checksum"] = CRC32_MULTIHASH_PREFIX + crc32
    return fields


def _data_assets(
    entry: dict[str, Any], key: str, *, bundle_id: str, tier: str, title: str, roles: list[str]
) -> dict[str, Any]:
    """The delivery assets of one bundle entry or one variant: the store
    under ``key`` when the entry ships one, the container under ``key`` when
    it is the only delivery and under ``key-xue`` beside a store. They are
    not alternates of one another in the alternate-assets sense — different
    bytes — so each is an asset of its own.

    Every asset says which bundle it belongs to in ``xue:bundle``. A shared
    store (``bundles[.<tier>].zarr``, or a segment of one) is the href of
    every bundle's asset of its tier; there ``xue:bundle`` is also the id a
    reader selects in the group's ``xue_bundles``, and ``file:size`` is that
    bundle's share."""
    assets: dict[str, Any] = {}
    store = entry.get("zarr")

    if store is not None and "segments" in store:
        # A rolling window's store cut by the clock (docs/zarr-profile.md,
        # "Segmented stores"): one asset per segment, keyed and marked by
        # the start its directory is named for, which a reader concatenates
        # along time.
        for segment in store["segments"]:
            start = _segment_start(segment["path"])
            assets[f"{key}@{start}"] = {
                "href": segment["path"],
                "type": ZARR_MEDIA_TYPE,
                "title": f"{title} (segment from {start})",
                "roles": roles,
                "xue:kind": "store",
                "xue:tier": tier,
                "xue:segment": start,
                "xue:bundle": bundle_id,
                **_file_fields(segment["byteLength"], segment["crc32"], single_file=False),
            }
    elif store is not None:
        assets[key] = {
            "href": store["path"],
            "type": ZARR_MEDIA_TYPE,
            "title": title,
            "roles": roles,
            "xue:kind": "store",
            "xue:tier": tier,
            "xue:bundle": bundle_id,
            **_file_fields(store["byteLength"], store["crc32"], single_file=False),
        }
    if "path" in entry:
        assets[key if store is None else f"{key}-xue"] = {
            "href": entry["path"],
            "type": CONTAINER_MEDIA_TYPE,
            "title": title if store is None else f"{title} (.xue container)",
            "roles": roles,
            "xue:kind": "container",
            "xue:tier": tier,
            "xue:bundle": bundle_id,
            **_file_fields(entry["byteLength"], entry["crc32"], single_file=True),
        }
    return assets


def _segment_start(path: str) -> str:
    """The ``YYYYMMDDHHMM`` a segment's directory is named for:
    ``…/<model>.segments/<start>/<digest>/<store>.zarr``."""
    parts = path.split("/")
    if len(parts) < 4 or not parts[-4].endswith(".segments") or not (len(parts[-3]) == 12 and parts[-3].isdigit()):
        raise ManifestError(f"segment {path} is not under <model>.segments/<YYYYMMDDHHMM>/")
    return parts[-3]


def _variant_tier(variant: dict[str, Any], bundle_id: str) -> str:
    """The tier name of one variant descriptor, read off the suffix of its
    path (``<bundle>.<tier>.xue``, or, when the container was retired, the
    store's ``bundles.<tier>.zarr``, ``<bundle>.<tier>.zarr`` on a run
    published before shared stores): ``half``, ``quarter`` or ``eighth``.
    The manifest does not spell the tier — the descriptors are in ascending
    factor order and carry the grid — and the writer names every file it
    writes by its tier, so a suffix that is not one is the writer's own
    bug, and refused as a manifest the contract does not cover."""
    store = variant.get("zarr", {})
    path = (
        variant["path"] if "path" in variant else store["segments"][0]["path"] if "segments" in store else store["path"]
    )
    name = posixpath.basename(path).split(".")
    tier = name[-2] if len(name) >= 3 else None
    if tier not in VARIANT_TIERS.values():
        raise ManifestError(
            f"variant {path} of {bundle_id} is not named by a resolution tier ({', '.join(VARIANT_TIERS.values())})"
        )
    return tier


# The titles of the bundles whose members' labels do not name the whole:
# the composite and volume bundles with a prose of their own.
_BUNDLE_TITLES: dict[str, str] = {
    "dustrgb": "Dust RGB (red, green and blue guns)",
    "refl3d": "Radar reflectivity volume (33 CAPPI levels, 0.5–19 km MSL)",
    "cloud3d": "Cloud water volume (24 levels, 0.25–12 km MSL)",
}


def _bundle_title(bundle_id: str) -> str:
    if bundle_id in VECTOR_BUNDLES:
        u, v = VECTOR_BUNDLES[bundle_id]
        labels = [VARIABLES[c].label for c in (u, v) if c in VARIABLES]
        return " / ".join(labels) if labels else bundle_id
    if bundle_id in _BUNDLE_TITLES:
        return _BUNDLE_TITLES[bundle_id]
    spec = VARIABLES.get(bundle_id)
    return spec.label if spec is not None else bundle_id


def manifest_assets(manifest: dict[str, Any], manifest_crc32: str) -> dict[str, Any]:
    """Every artifact a manifest names, as STAC assets keyed by bundle:
    ``<bundle>`` (and ``<bundle>-xue``) for the full tier, ``<bundle>-<tier>``
    for each reduced one (``-half``; on the satellite disks ``-quarter``
    too, and ``-eighth`` on what was published with it), ``<bundle>-poster``,
    ``<bundle>-video`` with its ``-video-index`` on a manifest that still
    names the retired companion, ``columns`` for the run's column store, and
    ``manifest`` for the manifest itself under the ``?v=`` a viewer fetches it with. Hrefs are relative to the Item, which
    sits beside the manifest."""
    assets: dict[str, Any] = {
        "manifest": {
            "href": f"manifest.json?v={manifest_crc32}",
            "type": JSON_MEDIA_TYPE,
            "title": "Xue manifest (schema v5)",
            "roles": ["metadata"],
            "xue:kind": "manifest",
            "xue:crc32": manifest_crc32,
        }
    }
    for bundle in manifest["bundles"]:
        bundle_id = bundle["variable"]
        title = _bundle_title(bundle_id)
        full = _data_assets(bundle, bundle_id, bundle_id=bundle_id, tier="full", title=title, roles=["data"])
        if "grid" in bundle:
            # The bundle's own full grid, verbatim: the bundles of one run
            # may differ, so the Item-level `xue:grid` cannot stand for each.
            # Not `xue:grid`, which on a tier's asset is its `{width, height}`.
            for asset in full.values():
                asset["xue:bundleGrid"] = bundle["grid"]
        assets.update(full)
        series = bundle.get("series")
        if series is not None:
            # The series companion (`docs/zarr-profile.md`, "Series store"):
            # the same codes cut for a cell's whole series, marked so a point
            # reader finds it without reading the manifest.
            assets[f"{bundle_id}-series"] = {
                "href": series["path"],
                "type": ZARR_MEDIA_TYPE,
                "title": f"{title} (series store)",
                "roles": ["data"],
                "xue:kind": "store",
                "xue:tier": "full",
                "xue:series": True,
                "xue:bundle": bundle_id,
                **_file_fields(series["byteLength"], series["crc32"], single_file=False),
            }
        for variant in bundle.get("variants", []):
            tier = _variant_tier(variant, bundle_id)
            reduced = _data_assets(
                variant,
                f"{bundle_id}-{tier}",
                bundle_id=bundle_id,
                tier=tier,
                title=f"{title} ({tier} resolution)",
                roles=["data", "overview"],
            )
            for asset in reduced.values():
                asset["xue:grid"] = {"width": variant["width"], "height": variant["height"]}
                # What a viewer picks a tier by on a slow connection.
                asset["xue:bandwidth"] = variant["bandwidth"]
            assets.update(reduced)
        poster = bundle.get("poster")
        if poster is not None:
            assets[f"{bundle_id}-poster"] = {
                "href": poster["path"],
                "type": POSTER_MEDIA_TYPE,
                "title": f"{title} (first-frame poster)",
                "roles": ["overview"],
                "xue:kind": "poster",
                "xue:bundle": bundle_id,
                "xue:grid": {"width": poster["width"], "height": poster["height"]},
                **_file_fields(poster["byteLength"], poster["crc32"], single_file=True),
                # The bundle's own metadata (its axis, profile, variables and
                # the poster's grid), parsed: what a viewer configures a layer
                # by before any byte of the bundle arrives.
                "xue:metadata": json.loads(poster["metadataJson"]),
            }
        video = bundle.get("video")
        if video is not None:
            assets[f"{bundle_id}-video"] = {
                "href": video["streamPath"],
                "type": VIDEO_MEDIA_TYPE,
                "title": f"{title} (H.264 companion)",
                "roles": ["data"],
                "xue:kind": "video",
                "xue:bundle": bundle_id,
                "xue:tier": "full",
                "xue:codec": video["codec"],
                "xue:grid": {"width": video["width"], "height": video["height"]},
                **_file_fields(video["byteLength"], video["crc32"], single_file=True),
            }
            assets[f"{bundle_id}-video-index"] = {
                "href": video["indexPath"],
                "type": JSON_MEDIA_TYPE,
                "title": f"{title} (H.264 companion index)",
                "roles": ["metadata"],
                "xue:kind": "video-index",
                "xue:bundle": bundle_id,
            }
    columns = manifest.get("columns")
    if columns is not None:
        # The column store (`docs/zarr-profile.md`, "Column store"): the codes
        # of the run's bundles cut by cell, every level over the whole axis.
        assets["columns"] = {
            "href": columns["path"],
            "type": ZARR_MEDIA_TYPE,
            "title": "Column store (a cell's whole profile over the axis)",
            "roles": ["data"],
            "xue:kind": "store",
            "xue:tier": "full",
            "xue:columns": True,
            **_file_fields(columns["byteLength"], columns["crc32"], single_file=False),
        }
    return assets


# ---------------------------------------------------------------------------
# Items


def _up(depth: int) -> str:
    return "../" * depth


def _item_properties(
    manifest: dict[str, Any],
    *,
    source: SourceSpec | CaseSource,
    grid: dict[str, Any] | None,
    bbox: list[float] | None,
    years: list[int] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """The properties block shared by a run's Item and a case's, and the
    extensions it uses. ``years`` are the years of a record of years
    (``_record_years``), which date the Item in place of its nominal axis."""
    run_time = _parse_time(manifest["runTime"])
    leads, from_metadata = _time_axis_of(manifest)
    extensions = [DATACUBE_EXTENSION, FILE_EXTENSION]
    dimensions: dict[str, Any] = {}
    if grid is not None and bbox is not None:
        dimensions.update(_spatial_dimensions(grid, bbox))
    if years is None:
        start = iso_z(run_time + timedelta(seconds=leads[0]))
        end = iso_z(run_time + timedelta(seconds=leads[-1]))
        dimensions["time"] = _temporal_dimension(run_time, leads)
    else:
        # The whole of the first year to the whole of the last.
        start = _year_start(years[0])
        end = f"{years[-1]:04d}-12-31T23:59:59Z"
        dimensions["time"] = _yearly_dimension(years)
    properties: dict[str, Any] = {
        # A period, so the two bounds carry it; `datetime` doubles the start
        # rather than going null so a client that sorts on it still can.
        "datetime": start,
        "start_datetime": start,
        "end_datetime": end,
        "xue:model": manifest["model"],
        "xue:product": manifest["product"],
        "xue:source": source.id,
        "xue:runTime": manifest["runTime"],
        # The pointer's `run`: the hour of `runTime`, which the pointer's
        # validator holds it to, for a rolling round too.
        "xue:run": run_time.strftime("%Y%m%d%H"),
        "xue:forecastHours": manifest["forecastHours"],
        "xue:observation": source.observation,
        "xue:manifestSchemaVersion": manifest["schemaVersion"],
        "xue:frameCount": len(leads) if from_metadata else None,
        # The bundles in the manifest's order, which a reader rebuilding the
        # manifest keeps; every bundle's assets are keyed by its id.
        "xue:bundles": [bundle["variable"] for bundle in manifest["bundles"]],
        "cube:dimensions": dimensions,
        "cube:variables": _variables_of(manifest, ["time", "y", "x"] if grid is not None else ["time"]),
    }
    if grid is not None and "projection" in grid:
        # The block verbatim, as the store's ``attributes.xue.grid`` has it.
        block = grid["block"]
        properties["xue:grid"] = {
            "width": block["width"],
            "height": block["height"],
            "wrapLongitude": False,
            "projection": block["projection"],
        }
        properties.update(_projection_properties(grid))
        extensions.append(PROJECTION_EXTENSION)
    elif grid is not None and "width" in grid:
        # The full grid a client places a point on, the same block the store's
        # ``attributes.xue.grid`` carries, so no reader has to open the store
        # (or un-decimate a poster) to probe a cell. A showcase case builds a
        # steps-only fallback grid when the manifest carries no metadata, and
        # sets its own ``xue:grid`` from the case row.
        properties["xue:grid"] = {
            "width": grid["width"],
            "height": grid["height"],
            "firstLongitude": grid["first_longitude"],
            "firstLatitude": grid["first_latitude"],
            "longitudeStep": grid["longitude_step"],
            "latitudeStep": grid["latitude_step"],
            "wrapLongitude": grid["wraps"],
        }
    # A record of years has no cycle and no leads: its run time and offsets
    # only count the years.
    if not source.observation and years is None:
        extensions.insert(0, FORECAST_EXTENSION)
        properties["forecast:reference_datetime"] = manifest["runTime"]
        # The extension's horizon is one lead; an Item covering a whole axis
        # states the longest, and the period's bounds say the rest.
        properties["forecast:horizon"] = _iso_duration(leads[-1])
        properties["forecast:perturbed"] = False
    return properties, extensions


def run_item(
    manifest: dict[str, Any],
    manifest_crc32: str,
    *,
    source: SourceSpec,
    manifest_relative_path: str,
) -> dict[str, Any]:
    """The Item for one published run, from its manifest alone.

    ``manifest_relative_path`` is the manifest's path from the data root
    (``gfs.2026091512/manifest.json``, ``mrms.2026091509/1455/manifest.json``
    for a rolling window's round) — what the live pointer's ``manifestPath``
    carries. The Item's id is that directory with ``/`` as ``.``, and its
    links climb back to the root and the source's Collection from there."""
    directory = Path(manifest_relative_path).parent
    if directory == Path(".") or Path(manifest_relative_path).name != "manifest.json":
        raise StacError(f"a run item derives from <run>/manifest.json, not {manifest_relative_path}")
    depth = len(directory.parts)
    grid = _grid_of(manifest)
    bbox = _extent_of(grid) if grid is not None else None
    properties, extensions = _item_properties(manifest, source=source, grid=grid, bbox=bbox)
    item: dict[str, Any] = {
        "type": "Feature",
        "stac_version": STAC_VERSION,
        "stac_extensions": extensions,
        "id": ".".join(directory.parts),
        "collection": source.id,
        "geometry": _bbox_geometry(bbox) if bbox is not None else None,
        **({"bbox": bbox} if bbox is not None else {}),
        "properties": {
            "title": f"{_source_prose(source)['title']} · {_run_label(manifest, source)}",
            **properties,
        },
        "links": [
            {"rel": "root", "href": f"{_up(depth)}{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": f"{_up(depth)}{source.id}/{COLLECTION_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {
                "rel": "collection",
                "href": f"{_up(depth)}{source.id}/{COLLECTION_FILENAME}",
                "type": STAC_JSON_MEDIA_TYPE,
            },
        ],
        "assets": manifest_assets(manifest, manifest_crc32),
    }
    validate_item(item)
    return item


def _run_label(manifest: dict[str, Any], source: SourceSpec) -> str:
    run_time = _parse_time(manifest["runTime"])
    if source.observation:
        return f"window from {run_time.strftime('%Y-%m-%d %H:%MZ')}"
    return f"{run_time.strftime('%Y-%m-%d %HZ')} cycle"


# The `showcase.json` row fields a case Item carries verbatim as
# `xue:<field>`, beside those it states in a shape of its own (the id, the
# prose, `bbox`, `grid`, the default variable, the event time, the tags, the
# credit) and those the manifest gives (`model`, `product`, `runTime`,
# `forecastHours`; `modelId` is `xue:source`, `manifestCrc32` the manifest
# asset's `xue:crc32`). With them a viewer lists and opens a case from its
# Item alone. The blocks' paths stay relative to the case's directory, as in
# the row.
CASE_ROW_FIELDS = (
    "run",
    "dataBbox",
    "variables",
    "byteLength",
    "timeZone",
    "timeline",
    "view",
    "markers",
    "captions",
    "parts",
    "wind",
    "imagery",
    "radar",
    "fire",
    "river",
    "context",
    "thumbnail",
)


@dataclass(frozen=True)
class CaseSource:
    """What a case's Item takes from its source: the id (``xue:source``),
    whether it is an observation (no forecast fields) and the ``license``
    (an SPDX id, or ``other``)."""

    id: str
    observation: bool
    license: str


def _registered_case_source(model_id: str) -> CaseSource:
    source = source_spec(model_id)
    return CaseSource(source.id, source.observation, _source_prose(source)["license"])


_LICENSE = re.compile(r"[\w\-\.\+]+")


def _given_case_source(model_id: str, given: Any) -> CaseSource:
    """A source the registry does not hold, as a caller describes it:
    ``{"id", "observation", "license"}``. A registered id is refused, so a
    case of a registered source always carries the registry's license."""
    if model_id in SOURCES:
        raise StacError(f"source {model_id} is registered; its cases take their identity from the registry")
    if not isinstance(given, Mapping) or set(given) != {"id", "observation", "license"}:
        raise StacError(f"source {model_id} must be given as {{id, observation, license}}, not {given!r}")
    if given["id"] != model_id:
        raise StacError(f"source {model_id} is given under the id {given['id']!r}")
    if not isinstance(given["observation"], bool):
        raise StacError(f"source {model_id}'s observation is {given['observation']!r}, not a boolean")
    license = given["license"].strip() if isinstance(given["license"], str) else None
    # STAC 1.1's pattern for `license`: an SPDX id or `other`, no spaces.
    if not license or _LICENSE.fullmatch(license) is None:
        raise StacError(f"source {model_id}'s license is {given['license']!r}, not an SPDX id or other")
    return CaseSource(model_id, given["observation"], license)


def case_item(
    entry: dict[str, Any], manifest: dict[str, Any], manifest_crc32: str, *, source: CaseSource | None = None
) -> dict[str, Any]:
    """The Item for one showcase case, from its ``showcase.json`` row and its
    manifest. The row carries what the manifest does not — the exact grid
    the case was encoded on, the event time, the eleven-locale prose — so
    the case's ``bbox`` is its ``dataBbox`` and its spatial steps are
    exact. ``source`` describes a source the registry does not hold; by
    default the row's ``modelId`` is looked up in the registry."""
    if source is None:
        source = _registered_case_source(entry["modelId"])
    elif source.id != entry["modelId"]:
        raise StacError(f"case {entry['id']} is of source {entry['modelId']}, not {source.id}")
    elif source.id in SOURCES:
        raise StacError(f"source {source.id} is registered; its cases take their identity from the registry")
    bbox = [float(value) for value in entry["dataBbox"]]
    # The steps off the manifest's metadata are exact (a poster's are the
    # grid's doubled); the row's bbox and dimensions only approximate them.
    grid = _grid_of(manifest)
    if grid is None:
        width, height = int(entry["grid"]["width"]), int(entry["grid"]["height"])
        grid = {
            "longitude_step": ((bbox[2] - bbox[0]) % 360.0) / (width - 1) if width > 1 else 0.0,
            "latitude_step": (bbox[3] - bbox[1]) / (height - 1) if height > 1 else 0.0,
        }
    years = _record_years(manifest) if entry.get("timeline") == "yearly" else None
    properties, extensions = _item_properties(manifest, source=source, grid=grid, bbox=bbox, years=years)
    properties.update(
        {
            "title": entry["title"]["en"],
            "description": entry["summary"]["en"],
            "license": source.license,
            "xue:case": entry["id"],
            "xue:title": entry["title"],
            "xue:summary": entry["summary"],
            "xue:bbox": entry["bbox"],
            "xue:grid": entry["grid"],
            "xue:defaultVariable": entry["defaultVariable"],
        }
    )
    if "eventTime" in entry:
        # The moment the case is about, which is what a search should find
        # it by; the period stays in the two bounds.
        properties["datetime"] = entry["eventTime"]
        properties["xue:eventTime"] = entry["eventTime"]
    if "tags" in entry:
        properties["xue:tags"] = list(entry["tags"])
    if "credit" in entry:
        properties["xue:credit"] = entry["credit"]
    for field in CASE_ROW_FIELDS:
        if field in entry:
            properties[f"xue:{field}"] = entry[field]
    item: dict[str, Any] = {
        "type": "Feature",
        "stac_version": STAC_VERSION,
        "stac_extensions": extensions,
        "id": entry["id"],
        "collection": SHOWCASE_COLLECTION_ID,
        "geometry": _bbox_geometry(bbox),
        "bbox": bbox,
        "properties": properties,
        "links": [
            {"rel": "root", "href": f"../../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": f"../{COLLECTION_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "collection", "href": f"../{COLLECTION_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
        ],
        "assets": manifest_assets(manifest, manifest_crc32),
    }
    validate_item(item)
    return item


# ---------------------------------------------------------------------------
# The point products


def _point_product_directory(product: str, index_relative_path: str) -> str:
    """The issue directory an index lives in, from the data root
    (``sounding/2026/09/14/sounding.2026091402``, or the flat
    ``airport.202609161430``), checked against the product it is claimed to
    belong to. Its last component is the Item's id, the way a run's
    directory name is."""
    path = Path(index_relative_path)
    product_name = re.escape(product)
    if product == "airport-climate":
        directory = path.parent.as_posix()
        if path.name != INDEX_FILENAME or not re.fullmatch(
            rf"{product_name}/{product_name}\.\d{{4}}-\d{{4}}(\.\d+)?", directory
        ):
            raise StacError(f"an airport-climate item derives from <edition>/index.json, not {index_relative_path}")
        return directory
    leaf = rf"{product_name}\.(\d+)"
    directory = path.parent.as_posix()
    match = re.fullmatch(rf"{product_name}/(\d{{4}})/(\d{{2}})/(\d{{2}})/{leaf}", directory) or re.fullmatch(
        leaf, directory
    )
    if path.name != INDEX_FILENAME or match is None:
        raise StacError(f"a {product} item derives from <issue directory>/index.json, not {index_relative_path}")
    if match.re.groups == 4 and not match.group(4).startswith(match.group(1) + match.group(2) + match.group(3)):
        raise StacError(f"{directory} is filed under another day than its issue")
    return directory


def _network_stations_files(
    index: dict[str, Any], stations_files: dict[str, dict[str, Any]] | None
) -> list[dict[str, Any]]:
    """A v2 synop round's stations files, one per network of the index:
    the positions are in them, not in the index."""
    networks = [network["id"] for network in index["networks"]]
    if stations_files is None or any(network not in stations_files for network in networks):
        raise StacError("a round with per-network stations files needs them to describe its stations")
    return [stations_files[network] for network in networks]


def _point_product_positions(
    index: dict[str, Any], product: str, stations_files: dict[str, dict[str, Any]] | None = None
) -> list[tuple[float, float]]:
    """Every station's (longitude, latitude): the soundings' and the
    airports' own, a storm's headline position. A storm with nothing
    observed has none, and an index of such storms alone has no geometry
    at all — which STAC allows, geometry null and no bbox."""
    if product in ("sounding", "airport-climate"):
        return [(float(station["lon"]), float(station["lat"])) for station in index["stations"]]
    if product == "airport":
        return [(float(row[2]), float(row[1])) for row in index["stations"]]
    if product == "synop" or product == "aq":
        if product == "synop" and index["schemaVersion"] == 1:
            return [(float(row[3]), float(row[2])) for row in index["stations"]]
        return [
            (float(row[2]), float(row[1]))
            for payload in _network_stations_files(index, stations_files)
            for row in payload["stations"]
        ]
    if product == "alerts":
        # Each row's box: the warning's polygon, or the union of its area
        # codes' boxes. A round whose warnings have no box at all (an index
        # written before the boundary boxes) states the whole world.
        boxed = [row for row in index["alerts"] if row[8] is not None]
        if not boxed:
            return [(-180.0, -90.0), (180.0, 90.0)] if index["alerts"] else []
        return [(float(row[8]), float(row[9])) for row in boxed] + [(float(row[10]), float(row[11])) for row in boxed]
    if product == "nexrad":
        return [(float(row[3]), float(row[2])) for row in index["sites"]]
    if product == "fire":
        # The index carries no positions: detections cover whatever burns,
        # so a round with any states the whole world.
        return [(-180.0, -90.0), (180.0, 90.0)] if index["hours"] else []
    return [
        (float(storm["position"]["lon"]), float(storm["position"]["lat"]))
        for storm in index["storms"]
        if storm.get("position")
    ]


def _point_product_period(index: dict[str, Any], product: str, issued: datetime) -> tuple[str, str]:
    """What the issue covers, out of the index alone: a sounding issue from
    the oldest nominal time any station still carries to the newest ascent
    in it; an airport round from 24 hours before it (the history window) to
    the newest observation; a tc issue across the headline positions. An
    index with nothing in it is the instant it was issued."""
    default = iso_z(issued)
    if product == "sounding":
        stations = index["stations"]
        bounds = (
            min((station["times"][-1] for station in stations), default=default),
            max((station["latest"] for station in stations), default=default),
        )
    elif product == "airport":
        bounds = (
            iso_z(issued - timedelta(hours=24)),
            max((row[4] for row in index["stations"]), default=default),
        )
    elif product == "airport-climate":
        # Whole calendar years, on each airport's own clock.
        bounds = (f"{index['period']['start']}-01-01T00:00:00Z", f"{index['period']['end']}-12-31T23:59:59Z")
    elif product == "synop" or product == "aq":
        # A network's `latest` is its newest station's newest time.
        newest = (
            (row[7] for row in index["stations"])
            if product == "synop" and index["schemaVersion"] == 1
            else (network["latest"] for network in index["networks"] if network.get("latest"))
        )
        bounds = (iso_z(issued - timedelta(hours=24)), max(newest, default=default))
    elif product == "alerts":
        # A snapshot: from the oldest warning still in force to the round.
        bounds = (min((row[5] for row in index["alerts"]), default=default), default)
    elif product == "fire":
        bounds = (
            index["window"]["start"],
            max((sensor["latest"] for sensor in index["sensors"]), default=default),
        )
    elif product == "nexrad":
        # The sweeps the window holds, from the first to the newest.
        times = [
            time
            for entry in index["rounds"]
            for block in (entry.get("n0b"), entry.get("n0g"))
            if block
            for _site, sweeps in block["scans"]
            for time in sweeps
        ]
        bounds = (
            iso_z(datetime.fromtimestamp(min(times), UTC)) if times else default,
            iso_z(datetime.fromtimestamp(max(times), UTC)) if times else default,
        )
    else:
        times = [storm["position"]["time"] for storm in index["storms"] if storm.get("position")]
        bounds = (min(times, default=default), max(times, default=default))
    start, end = (iso_z(_parse_time(value)) for value in bounds)
    return min(start, end), max(start, end)


def _point_product_assets(
    index: dict[str, Any], product: str, index_byte_length: int, index_crc32: str
) -> dict[str, Any]:
    """The issue's files as assets: the index itself, then what it names —
    the one NDJSON file the soundings and the airports publish, an NDJSON
    file and (from schema v2) a stations file per network for the surface
    stations, or one JSON file per storm. Every href carries the ``?v=`` the reader fetches it
    under, which for the index is the pointer's own CRC32 (the index does
    not state its own length, so the caller, which has the bytes, does)."""
    assets: dict[str, Any] = {
        "index": {
            "href": f"{INDEX_FILENAME}?v={index_crc32}",
            "type": JSON_MEDIA_TYPE,
            "title": f"{product} index (schema v{index['schemaVersion']})",
            "roles": ["metadata"],
            "xue:kind": "index",
            **_file_fields(index_byte_length, index_crc32, single_file=True),
        }
    }
    if product in ("sounding", "airport"):
        key, descriptor = ("soundings", index["soundings"]) if product == "sounding" else ("history", index["history"])
        assets[key] = {
            "href": f"{descriptor['path']}?v={descriptor['crc32']}",
            "type": NDJSON_MEDIA_TYPE,
            "title": "Soundings by station" if product == "sounding" else "Observations and forecasts by station",
            "description": (
                "One station per line, sorted by id. A station's `offset` and `length` in the index are "
                "the byte span of its line's JSON object, excluding the newline, so one station is one "
                "`Range: bytes=<offset>-<offset+length-1>` request and the whole file streams line by line."
            ),
            "roles": ["data"],
            "xue:kind": "series",
            **_file_fields(descriptor["byteLength"], descriptor["crc32"], single_file=True),
        }
        return assets
    if product == "airport-climate":
        store = index["store"]
        assets["climate"] = {
            "href": store["path"],
            "type": ZARR_MEDIA_TYPE,
            "title": "Temperature by station, local hour and calendar day, station store",
            "description": (
                "A Zarr v3 group in the station branch of the Xue profile: temperature "
                "[station, quantile, hour, day], count [station, hour, day] and daily_mean "
                "[station, bound, day], each one shard with one inner chunk per station, so one airport "
                "of one array is one Range request after the shard index."
            ),
            "roles": ["data"],
            "xue:kind": "store",
            **_file_fields(store["byteLength"], store["crc32"], single_file=False),
        }
        return assets
    if product == "alerts":
        for network in index["networks"]:
            descriptor = network["file"]
            assets[network["id"]] = {
                "href": f"{descriptor['path']}?v={descriptor['crc32']}",
                "type": NDJSON_MEDIA_TYPE,
                "title": f"{network['name']}: warnings in force",
                "description": (
                    "One warning per line, sorted by id: every language the service publishes, area codes "
                    "and the polygon where there is one. A warning's `offset` and `length` in the index are "
                    "the byte span of its line's JSON object, excluding the newline, so one warning is one "
                    "`Range: bytes=<offset>-<offset+length-1>` request."
                ),
                "roles": ["data"],
                "xue:kind": "alerts",
                "xue:network": network["id"],
                **_file_fields(descriptor["byteLength"], descriptor["crc32"], single_file=True),
            }
            areas = network.get("areas")
            if areas is not None:
                assets[f"{network['id']}.areas"] = {
                    "href": f"{areas['path']}?v={areas['crc32']}",
                    "type": "application/vnd.pmtiles",
                    "title": f"{network['name']}: warning area boundaries ({areas['set']} {areas['version']})",
                    "roles": ["data"],
                    "xue:kind": "areas",
                    "xue:network": network["id"],
                    **_file_fields(areas["byteLength"], areas["crc32"], single_file=True),
                }
        return assets
    if product == "synop" or product == "aq":
        for network in index["networks"]:
            descriptor = network["file"]
            assets[network["id"]] = {
                "href": f"{descriptor['path']}?v={descriptor['crc32']}",
                "type": NDJSON_MEDIA_TYPE,
                "title": f"{network['name']}: observations by station",
                "description": (
                    "One station per line, sorted by id, its window as columns. A station's `offset` and "
                    "`length` in the index are the byte span of its line's JSON object, excluding the "
                    "newline, so one station is one `Range: bytes=<offset>-<offset+length-1>` request and "
                    "the whole file streams line by line."
                ),
                "roles": ["data"],
                "xue:kind": "series",
                "xue:network": network["id"],
                **_file_fields(descriptor["byteLength"], descriptor["crc32"], single_file=True),
            }
            stations = network.get("stations")
            if stations is None:
                continue  # schema v1: the stations are rows of the index itself
            assets[f"{network['id']}.stations"] = {
                "href": f"{stations['path']}?v={stations['crc32']}",
                "type": JSON_MEDIA_TYPE,
                "title": f"{network['name']}: stations and current values",
                "description": (
                    "One row per station, sorted by id: position, rank, name, newest time, the current value "
                    "of each element and the byte span of the station's line in the network's NDJSON file."
                ),
                "roles": ["data"],
                "xue:kind": "stations",
                "xue:network": network["id"],
                "xue:stations": stations["count"],
                **_file_fields(stations["byteLength"], stations["crc32"], single_file=True),
            }
        return assets
    if product == "fire":
        for sensor in index["sensors"]:
            descriptor = sensor["file"]
            assets[sensor["id"]] = {
                "href": f"{descriptor['path']}?v={descriptor['crc32']}",
                "type": NDJSON_MEDIA_TYPE,
                "title": f"{sensor['name']}: detections by hour",
                "description": (
                    "One UTC hour per line, oldest first, its detections as columns. An hour's `offset` and "
                    "`length` in the index are the byte span of its line's JSON object, excluding the "
                    "newline; one sensor's hours are consecutive, so a span of hours is one "
                    "`Range: bytes=<first offset>-<last offset+last length-1>` request."
                ),
                "roles": ["data"],
                "xue:kind": "series",
                "xue:sensor": sensor["id"],
                **_file_fields(descriptor["byteLength"], descriptor["crc32"], single_file=True),
            }
        return assets
    if product == "nexrad":
        # This round's own stores: the window's older rounds are their own
        # Items, and the manifest (the index asset) spans them all.
        own = index["rounds"][-1] if index["rounds"] and index["rounds"][-1]["round"] == index["issued"] else {}
        titles = {"n0b": "Base reflectivity (N0B)", "n0g": "Base radial velocity (N0G)"}
        for key in ("n0b", "n0g"):
            block = own.get(key)
            if block is None:
                continue
            assets[key] = {
                "href": f"{key}.zarr",
                "type": ZARR_MEDIA_TYPE,
                "title": f"{titles[key]}: the round's sweeps, polar store",
                "description": (
                    "A Zarr v3 group in the polar branch of the Xue profile: one uint8 array "
                    "[site, scan, azimuth, range] in one shard, one inner chunk per site. The window "
                    "manifest gives each site's byte span in the shard, so one site is one Range request."
                ),
                "roles": ["data"],
                "xue:kind": "store",
                **_file_fields(
                    block["group"]["byteLength"] + block["shard"]["byteLength"],
                    block["group"]["crc32"],
                    single_file=False,
                ),
            }
        return assets
    for storm in index["storms"]:
        name = storm.get("name")
        assets[storm["id"]] = {
            "href": f"{storm['path']}?v={storm['crc32']}",
            "type": JSON_MEDIA_TYPE,
            "title": f"{name} ({storm['id']})" if name else storm["id"],
            "roles": ["data"],
            "xue:kind": "storm",
            "xue:level": storm["level"],
            "xue:basin": storm["basin"],
            **_file_fields(storm["byteLength"], storm["crc32"], single_file=True),
        }
    return assets


def _point_product_count(index: dict[str, Any], product: str) -> int:
    """What an issue holds: storms, radar sites, detections or stations."""
    if product == "tc":
        return len(index["storms"])
    if product == "nexrad":
        return len(index["sites"])
    if product == "fire":
        return sum(sensor["count"] for sensor in index["sensors"])
    if product == "alerts":
        return len(index["alerts"])
    if (product == "synop" and index["schemaVersion"] >= 2) or product == "aq":
        return sum(network["stations"]["count"] for network in index["networks"])
    return len(index["stations"])


def _point_product_label(index: dict[str, Any], product: str, issued: datetime) -> str:
    if product == "airport-climate":
        return f"{index['period']['start']}–{index['period']['end']}"
    if product in ("airport", "synop", "nexrad", "fire", "aq", "alerts"):
        return f"{issued.strftime('%Y-%m-%d %H:%MZ')} round"
    return f"{issued.strftime('%Y-%m-%d %HZ')} issue"


def point_product_item(
    index: dict[str, Any],
    index_byte_length: int,
    index_crc32: str,
    *,
    product: str,
    index_relative_path: str,
    stations_files: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The Item for one issue of a point product, from its ``index.json``
    alone (``docs/stac.md`` §"Point products") — and, for a synop round of
    schema v2, the parsed stations files beside it by network id
    (``stations_files``), which hold the positions the index no longer
    carries.

    ``index_relative_path`` is the index's path from the data root
    (``tc/2026/09/13/tc.2026091301/index.json``) — what the product's pointer
    carries — and its directory's name is the Item's id. There is no grid and no forecast
    axis here: a point product is a set of stations, so the Item states
    where they are, what period the issue covers and which files carry
    it."""
    directory = _point_product_directory(product, index_relative_path)
    catalog_href = posixpath.relpath(CATALOG_FILENAME, directory)
    collection_href = posixpath.relpath(f"{product}/{COLLECTION_FILENAME}", directory)
    issued = _parse_time(index["issued"])
    positions = _point_product_positions(index, product, stations_files)
    bbox = (
        [
            round(min(lon for lon, _ in positions), 6),
            round(min(lat for _, lat in positions), 6),
            round(max(lon for lon, _ in positions), 6),
            round(max(lat for _, lat in positions), 6),
        ]
        if positions
        else None
    )
    start, end = _point_product_period(index, product, issued)
    prose = _point_product_prose(product)
    count_key = {"tc": "xue:storms", "fire": "xue:detections", "alerts": "xue:alerts"}.get(product, "xue:stations")
    properties: dict[str, Any] = {
        "title": f"{prose['title']} · {_point_product_label(index, product, issued)}",
        # The issue is one instant a client sorts on; the period it covers
        # is the two bounds, as a run's Item states them.
        "datetime": iso_z(issued),
        "start_datetime": start,
        "end_datetime": end,
        "xue:product": product,
        "xue:schemaVersion": index["schemaVersion"],
        "xue:issued": iso_z(issued),
        count_key: _point_product_count(index, product),
        "xue:sources": [{"id": source["id"], "ok": bool(source["ok"])} for source in index["sources"]],
    }
    if product == "sounding":
        # The product's own account of how current it is, per source.
        properties["xue:watermark"] = index["watermark"]
    item: dict[str, Any] = {
        "type": "Feature",
        "stac_version": STAC_VERSION,
        "stac_extensions": [FILE_EXTENSION],
        "id": posixpath.basename(directory),
        "collection": product,
        "geometry": _bbox_geometry(bbox) if bbox is not None else None,
        **({"bbox": bbox} if bbox is not None else {}),
        "properties": properties,
        "links": [
            {"rel": "root", "href": catalog_href, "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": collection_href, "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "collection", "href": collection_href, "type": STAC_JSON_MEDIA_TYPE},
        ],
        "assets": _point_product_assets(index, product, index_byte_length, index_crc32),
    }
    validate_item(item)
    return item


def point_product_collection(product: str, item: dict[str, Any], item_relative_path: str) -> dict[str, Any]:
    """The Collection of one point product, at ``<product>/collection.json``
    — the STAC face of ``latest-<product>.json``, in the posture
    `source_collection` takes for a run: its ``item`` and ``latest-version``
    links both name the live Item beside it, and the issue's own copy is the
    ``alternate`` that dies with the issue.

    The extent is the whole world and an open interval: every issue is a
    rolling window whose start moves, so a Collection stating the live
    issue's bounds would be wrong the moment the next one lands. The airport
    climate is whole past years and states them."""
    prose = _point_product_prose(product)
    properties = item["properties"]
    interval = (
        [properties["start_datetime"], properties["end_datetime"]] if product == "airport-climate" else [None, None]
    )
    collection: dict[str, Any] = {
        "type": "Collection",
        "stac_version": STAC_VERSION,
        "stac_extensions": [],
        "id": product,
        "title": prose["title"],
        "description": prose["description"],
        "license": prose["license"],
        "keywords": prose["keywords"],
        "providers": prose["providers"],
        "extent": {
            "spatial": {"bbox": [[-180.0, -90.0, 180.0, 90.0]]},
            "temporal": {"interval": [interval]},
        },
        "xue:pointer": f"latest-{product}.json",
        "xue:live": item["id"],
        "links": [
            {"rel": "root", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "item", "href": ITEM_FILENAME, "type": GEOJSON_MEDIA_TYPE, "title": properties["title"]},
            {"rel": "latest-version", "href": ITEM_FILENAME, "type": GEOJSON_MEDIA_TYPE, "title": properties["title"]},
            {
                "rel": "alternate",
                "href": f"../{item_relative_path}",
                "type": GEOJSON_MEDIA_TYPE,
                "title": f"{properties['title']} (beside its index; gone when the issue is)",
            },
            {
                "rel": "xue:pointer",
                "href": f"../latest-{product}.json",
                "type": JSON_MEDIA_TYPE,
                "title": "live pointer (schema v1)",
            },
            {
                "rel": "describedby",
                "href": f"https://github.com/ringsaturn/xue/blob/main/docs/{product}.md",
                "type": "text/markdown",
                "title": f"The {product} product, schema v{properties['xue:schemaVersion']}",
            },
            *prose["links"],
        ],
    }
    validate_collection(collection)
    return collection


# ---------------------------------------------------------------------------
# Collections and the catalog


def source_collection(source: SourceSpec, item: dict[str, Any], item_relative_path: str | None) -> dict[str, Any]:
    """The Collection of one live source: its extent is the live run's
    (the runs kept beside it are added at upload, ``retain_runs``), and its ``item`` and ``latest-version``
    links both name the **live Item** beside it (``item.json`` in the same
    directory, the run's Item relocated to a stable path) — ``latest-version``
    because the Collection is the STAC face of the live pointer and a
    client following it lands where the pointer points. The run's own Item
    beside its manifest is the ``alternate``: the same document at an
    address that dies with the run. A rolling round has no Item of its own
    (``item_relative_path`` None), and so no ``alternate``. Sits at
    ``<source>/collection.json``, one level under the data root."""
    if not source.live:
        raise StacError(f"{source.manifest_model} has no live feed to catalog")
    prose = _source_prose(source)
    item_href = ITEM_FILENAME
    properties = item["properties"]
    collection: dict[str, Any] = {
        "type": "Collection",
        "stac_version": STAC_VERSION,
        "stac_extensions": [extension for extension in item["stac_extensions"] if extension == FORECAST_EXTENSION],
        "id": source.id,
        "title": prose["title"],
        "description": _stamp_year(prose["description"], properties["start_datetime"]),
        "license": prose["license"],
        "keywords": ["weather", "observation" if source.observation else "forecast", source.manifest_model, "zarr"],
        "providers": prose["providers"],
        "extent": {
            "spatial": {"bbox": [item.get("bbox", [-180.0, -90.0, 180.0, 90.0])]},
            "temporal": {"interval": [[properties["start_datetime"], properties["end_datetime"]]]},
        },
        "xue:pointer": source.latest_filename,
        "xue:live": item["id"],
        "links": [
            {"rel": "root", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "item", "href": item_href, "type": GEOJSON_MEDIA_TYPE, "title": properties["title"]},
            {"rel": "latest-version", "href": item_href, "type": GEOJSON_MEDIA_TYPE, "title": properties["title"]},
            *(
                [
                    {
                        "rel": "alternate",
                        "href": f"../{item_relative_path}",
                        "type": GEOJSON_MEDIA_TYPE,
                        "title": f"{properties['title']} (beside its manifest; gone when the run is)",
                    }
                ]
                if item_relative_path is not None
                else []
            ),
            {
                "rel": "xue:pointer",
                "href": f"../{source.latest_filename}",
                "type": JSON_MEDIA_TYPE,
                "title": "live pointer (schema v1)",
            },
            *prose["links"],
        ],
    }
    if FORECAST_EXTENSION in collection["stac_extensions"]:
        collection["summaries"] = {"forecast:reference_datetime": [properties["forecast:reference_datetime"]]}
    validate_collection(collection)
    return collection


def retain_runs(collection: dict[str, Any], previous: dict[str, Any] | None, *, keep: int) -> dict[str, Any]:
    """``collection`` (as ``source_collection`` wrote it for the run going
    live) with the runs the bucket keeps beside it: ``xue:runs`` names the
    live run and then the runs ``previous`` (the Collection on the bucket
    now, None when there is none) listed, newest first, ``keep`` in all;
    each earlier run gets an ``item`` link to its own Item beside its
    manifest, titled as ``previous`` titled it. Publishing the run that is
    already live (a top-up, a column attach) keeps the list as it is, so
    only a run going live moves it, and ``keep`` matters only then.

    The extent and the ``forecast:reference_datetime`` summary stay the
    live run's: the shell and the prune read only ``xue:runs``. A
    Collection whose run has no Item of its own (a rolling round) is
    returned as it is: its earlier rounds are not addressable."""
    if keep < 1:
        raise StacError("keep must be at least 1")
    live = collection["xue:live"]
    if collection_runs(collection) != [live]:
        return collection
    earlier = collection_runs(previous) if previous is not None else []
    if earlier[:1] == [live]:
        runs = earlier
    else:
        runs = [live, *[run for run in earlier if run != live]][:keep]
    titles: dict[str, str] = {}
    if previous is not None:
        previous_live = previous.get("xue:live")
        for link in previous.get("links", []):
            href, title = link.get("href"), link.get("title")
            if not isinstance(title, str):
                continue
            if link.get("rel") == "item" and href == ITEM_FILENAME and isinstance(previous_live, str):
                titles[previous_live] = title
            elif link.get("rel") == "item" and isinstance(href, str):
                titles.setdefault(posixpath.basename(posixpath.dirname(href)), title)
    retained = {key: value for key, value in collection.items() if key != "links"}
    retained[RUNS_FIELD] = runs
    links = list(collection["links"])
    at = next(index for index, link in enumerate(links) if link["rel"] == "alternate") + 1
    links[at:at] = [
        {
            "rel": "item",
            "href": own_item_href(run),
            "type": GEOJSON_MEDIA_TYPE,
            **({"title": titles[run]} if run in titles else {}),
        }
        for run in runs[1:]
    ]
    retained["links"] = links
    validate_collection(retained)
    return retained


_SHOWCASE_IDENTITY: dict[str, Any] = {
    "title": "Xue showcase cases",
    "description": (
        "Historical weather events, each a past run or observation window cropped to the event: "
        "the archive the viewer keeps when live runs are pruned."
    ),
    "providers": [_XUE_PROVIDER],
}


def showcase_collection(
    items: list[tuple[str, dict[str, Any]]], *, identity: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    """The Collection of the showcase cases, at ``showcase/collection.json``:
    one ``item`` link per case, an extent that is the union of theirs. The
    cases come from several sources under several licenses, so the
    Collection's is ``other`` and each Item states its own. ``identity``
    (``title``, ``description``, ``providers``) is this catalog's unless a
    showcase published elsewhere gives its own."""
    identity = identity or _SHOWCASE_IDENTITY
    bboxes = [item["bbox"] for _, item in items]
    intervals = [[item["properties"]["start_datetime"], item["properties"]["end_datetime"]] for _, item in items]
    collection: dict[str, Any] = {
        "type": "Collection",
        "stac_version": STAC_VERSION,
        "stac_extensions": [],
        "id": SHOWCASE_COLLECTION_ID,
        "title": identity["title"],
        "description": identity["description"],
        "license": "other",
        "keywords": ["weather", "case study", "zarr"],
        "providers": [dict(provider) for provider in identity["providers"]],
        "extent": {
            "spatial": {"bbox": [_union_bbox(bboxes), *bboxes] if bboxes else [[-180.0, -90.0, 180.0, 90.0]]},
            "temporal": {
                "interval": [
                    [min(start for start, _ in intervals), max(end for _, end in intervals)],
                    *intervals,
                ]
                if intervals
                else [[None, None]]
            },
        },
        "xue:catalog": "../showcase.json",
        "links": [
            {"rel": "root", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            # Every case Item in one document, for a reader that lists them
            # all (the viewer's showcase page) in one request. `items` is the
            # rel OGC API Features and the STAC API give a Collection's items
            # endpoint; here it is one static FeatureCollection.
            {
                "rel": "items",
                "href": SHOWCASE_ITEMS_FILENAME,
                "type": GEOJSON_MEDIA_TYPE,
                "title": "Every case Item, in showcase.json's order",
            },
            *(
                {"rel": "item", "href": href, "type": GEOJSON_MEDIA_TYPE, "title": item["properties"]["title"]}
                for href, item in items
            ),
        ],
    }
    validate_collection(collection)
    return collection


def showcase_item_collection(items: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    """Every case Item in ``showcase.json``'s order as one static STAC
    ItemCollection at ``showcase/items.json``: each the Item beside its
    manifest (``items`` pairs ``<case>/item.json`` with it), relocated to
    ``showcase/`` so its hrefs reach the same objects from there."""
    features = [
        relocate_item(
            item,
            from_dir=f"{SHOWCASE_COLLECTION_ID}/{posixpath.dirname(href)}",
            to_dir=SHOWCASE_COLLECTION_ID,
        )
        for href, item in items
    ]
    collection: dict[str, Any] = {
        "type": "FeatureCollection",
        "features": features,
        "links": [
            {"rel": "root", "href": f"../{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {"rel": "parent", "href": COLLECTION_FILENAME, "type": STAC_JSON_MEDIA_TYPE},
        ],
    }
    validate_item_collection(collection)
    return collection


def _union_bbox(bboxes: list[list[float]]) -> list[float]:
    """The box around every case; a box across the antimeridian counts by
    its own two edges, so the union of one is the whole longitude circle
    only when the cases really span it."""
    if any(box[0] > box[2] for box in bboxes):
        west, east = -180.0, 180.0
    else:
        west, east = min(box[0] for box in bboxes), max(box[2] for box in bboxes)
    return [west, min(box[1] for box in bboxes), east, max(box[3] for box in bboxes)]


def root_catalog() -> dict[str, Any]:
    """The root Catalog: one child per source with a live feed that is not
    paused (``catalogued``), in registry
    order, then one per point product and the showcase. A pure function of
    the registry and that fixed list, so every publish — of a run, of an
    hour of soundings, of a round of airports — rewrites the same bytes."""
    catalog: dict[str, Any] = {
        "type": "Catalog",
        "stac_version": STAC_VERSION,
        "id": CATALOG_ID,
        "title": "Xue",
        "description": (
            "Global and regional weather forecast runs and radar observations, packed by Xue into "
            "Zarr v3 stores (docs/zarr-profile.md: every bundle of one resolution tier of a run in one "
            "bundles.zarr store) for playback in a browser and reading with xarray, "
            "beside four point products in plain JSON — radiosonde soundings, airport reports, surface "
            "station observations and tropical cyclone tracks. One Collection per source or product, whose Item is the newest "
            "run or issue; the showcase Collection keeps historical cases. "
            "No registration: a program reading these files is asked to send a User-Agent that names "
            "itself and a way to reach its author. Contact and problem reports: "
            "https://github.com/ringsaturn/xue/issues or ringsaturn.me@gmail.com."
        ),
        "links": [
            {"rel": "root", "href": f"./{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            *(
                {
                    "rel": "child",
                    "href": f"{source.id}/{COLLECTION_FILENAME}",
                    "type": STAC_JSON_MEDIA_TYPE,
                    "title": _source_prose(source)["title"],
                }
                for source in SOURCES.values()
                if catalogued(source)
            ),
            *(
                {
                    "rel": "child",
                    "href": f"{product}/{COLLECTION_FILENAME}",
                    "type": STAC_JSON_MEDIA_TYPE,
                    "title": _point_product_prose(product)["title"],
                }
                for product in CATALOGUED_POINT_PRODUCTS
            ),
            {
                "rel": "child",
                "href": f"{SHOWCASE_COLLECTION_ID}/{COLLECTION_FILENAME}",
                "type": STAC_JSON_MEDIA_TYPE,
                "title": "Xue showcase cases",
            },
            {
                "rel": "describedby",
                "href": "https://github.com/ringsaturn/xue/blob/main/docs/stac.md",
                "type": "text/markdown",
                "title": "How this catalog is derived",
            },
        ],
    }
    validate_catalog(catalog)
    return catalog


# ---------------------------------------------------------------------------
# Validation — the structural contract every document is held to on write


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise StacError(message)


def _validate_links(document: dict[str, Any], *required_rels: str) -> None:
    links = document.get("links")
    _require(isinstance(links, list), "links must be a list")
    rels: list[str] = []
    for link in links:
        _require(isinstance(link, dict), "a link must be an object")
        _require(isinstance(link.get("rel"), str) and bool(link["rel"]), "a link needs a rel")
        href = link.get("href")
        _require(isinstance(href, str) and bool(href), f"link {link.get('rel')} needs an href")
        rels.append(link["rel"])
    for rel in required_rels:
        _require(rel in rels, f"a {document['type']} needs a {rel} link")
    _require(rels.count("latest-version") <= 1, "at most one latest-version link")


def _validate_bbox(bbox: object) -> None:
    _require(
        isinstance(bbox, list) and len(bbox) == 4 and all(isinstance(value, (int, float)) for value in bbox),
        "bbox must be four numbers",
    )
    assert isinstance(bbox, list)
    west, south, east, north = bbox
    _require(-180.0 <= west <= 180.0 and -180.0 <= east <= 180.0, "bbox longitudes must lie in [-180, 180]")
    _require(-90.0 <= south <= north <= 90.0, "bbox latitudes must be ordered within [-90, 90]")


def _validate_common(document: dict[str, Any], kind: str) -> None:
    _require(document.get("type") == kind, f"type must be {kind}")
    _require(document.get("stac_version") == STAC_VERSION, f"stac_version must be {STAC_VERSION}")
    _require(isinstance(document.get("id"), str) and bool(document["id"]), "id must be a non-empty string")


def validate_item(item: dict[str, Any]) -> None:
    _validate_common(item, "Feature")
    _require(isinstance(item.get("stac_extensions"), list), "stac_extensions must be a list")
    geometry = item.get("geometry")
    if geometry is None:
        _require("bbox" not in item, "an item without geometry has no bbox")
    else:
        _require(
            isinstance(geometry, dict) and geometry.get("type") in ("Polygon", "MultiPolygon"),
            "geometry must be a polygon",
        )
        _validate_bbox(item.get("bbox"))
    properties = item.get("properties")
    _require(isinstance(properties, dict), "properties must be an object")
    for key in ("datetime", "start_datetime", "end_datetime"):
        _require(isinstance(properties.get(key), str), f"properties.{key} must be a timestamp")
    _require(properties["start_datetime"] <= properties["end_datetime"], "start_datetime must not follow end_datetime")
    if DATACUBE_EXTENSION in item["stac_extensions"]:
        # A raster run or case is a cube; a point product's issue is a set
        # of stations and declares no dimensions.
        _require(isinstance(properties.get("cube:dimensions"), dict), "cube:dimensions must be an object")
    if FORECAST_EXTENSION in item["stac_extensions"]:
        _require(
            isinstance(properties.get("forecast:reference_datetime"), str), "forecast:reference_datetime is required"
        )
    _validate_links(item, "root", "parent", "collection")
    assets = item.get("assets")
    # A run's Item names the manifest it derives from, a point product's
    # the index; either way the document it was derived from is an asset.
    _require(
        isinstance(assets, dict) and ("manifest" in assets or "index" in assets),
        "assets must include the manifest or the index",
    )
    manifest = assets.get("manifest")
    if manifest is not None:
        _require(
            isinstance(manifest.get("href"), str) and manifest["href"].endswith(f"?v={manifest.get('xue:crc32')}"),
            "the manifest asset's ?v= must be its xue:crc32",
        )
    for key, asset in assets.items():
        _require(isinstance(asset, dict) and isinstance(asset.get("href"), str), f"asset {key} needs an href")
        _require(not asset["href"].startswith(("/", "http:", "https:")), f"asset {key} href must be relative")
        _require(isinstance(asset.get("roles"), list) and bool(asset["roles"]), f"asset {key} needs roles")
        crc32 = asset.get("xue:crc32")
        if crc32 is not None:
            _require(
                isinstance(crc32, str) and bool(_CRC32_PATTERN.fullmatch(crc32)), f"asset {key} xue:crc32 is malformed"
            )
        checksum = asset.get("file:checksum")
        if checksum is not None:
            _require(
                checksum == CRC32_MULTIHASH_PREFIX + crc32,
                f"asset {key} file:checksum must be its crc32 as a multihash",
            )
        _validate_shell_fields(key, asset)
    bundles = properties.get("xue:bundles")
    if bundles is not None:
        _require(
            isinstance(bundles, list) and all(isinstance(bundle, str) for bundle in bundles),
            "xue:bundles must be a list of bundle ids",
        )
        _require(len(set(bundles)) == len(bundles), "xue:bundles must not repeat a bundle")
        # A reader finds a bundle's assets by `xue:bundle`, never by key.
        for key, asset in assets.items():
            if asset.get("xue:kind") in ("manifest", None) or asset.get("xue:columns"):
                continue
            _require(asset.get("xue:bundle") in bundles, f"asset {key} names no bundle of xue:bundles")


def _validate_shell_fields(key: str, asset: dict[str, Any]) -> None:
    """The fields a viewer rebuilds a manifest from: a reduced tier's
    bandwidth and size, a poster's metadata, a full tier's grid block."""
    tier = asset.get("xue:tier")
    bandwidth = asset.get("xue:bandwidth")
    if bandwidth is not None:
        _require(tier not in (None, "full"), f"asset {key} xue:bandwidth belongs to a reduced tier")
        _require(
            isinstance(bandwidth, int) and not isinstance(bandwidth, bool) and bandwidth > 0,
            f"asset {key} xue:bandwidth must be a positive integer",
        )
    elif tier not in (None, "full") and asset.get("xue:kind") in ("store", "container"):
        _require(False, f"asset {key} is a reduced tier without xue:bandwidth")
    metadata = asset.get("xue:metadata")
    if metadata is not None:
        _require(asset.get("xue:kind") == "poster", f"asset {key} xue:metadata belongs to a poster")
        _require(isinstance(metadata, dict), f"asset {key} xue:metadata must be an object")
    for field in ("xue:grid", "xue:bundleGrid"):
        grid = asset.get(field)
        if grid is not None:
            _require(
                isinstance(grid, dict) and isinstance(grid.get("width"), int) and isinstance(grid.get("height"), int),
                f"asset {key} {field} needs a width and a height",
            )
    if "xue:bundleGrid" in asset:
        _require(tier == "full", f"asset {key} xue:bundleGrid belongs to a full tier")
    if tier not in (None, "full") and asset.get("xue:kind") in ("store", "container"):
        _require("xue:grid" in asset, f"asset {key} is a reduced tier without xue:grid")


def validate_collection(collection: dict[str, Any]) -> None:
    _validate_common(collection, "Collection")
    _require(
        isinstance(collection.get("description"), str) and bool(collection["description"]), "description is required"
    )
    _require(isinstance(collection.get("license"), str) and bool(collection["license"]), "license is required")
    extent = collection.get("extent")
    _require(isinstance(extent, dict), "extent must be an object")
    bboxes = extent.get("spatial", {}).get("bbox")
    _require(isinstance(bboxes, list) and bool(bboxes), "extent.spatial.bbox must be a non-empty list")
    for bbox in bboxes:
        _validate_bbox(bbox)
    intervals = extent.get("temporal", {}).get("interval")
    _require(isinstance(intervals, list) and bool(intervals), "extent.temporal.interval must be a non-empty list")
    for interval in intervals:
        _require(isinstance(interval, list) and len(interval) == 2, "a temporal interval is two bounds")
    _validate_links(collection, "root", "parent")


def validate_item_collection(collection: dict[str, Any]) -> None:
    _require(collection.get("type") == "FeatureCollection", "type must be FeatureCollection")
    features = collection.get("features")
    _require(isinstance(features, list), "features must be a list")
    for item in features:
        validate_item(item)
    ids = [item["id"] for item in features]
    _require(len(set(ids)) == len(ids), "an item collection must not repeat an id")
    links = collection.get("links")
    _require(isinstance(links, list), "links must be a list")
    rels = [link.get("rel") for link in links if isinstance(link, dict)]
    _require(len(rels) == len(links), "a link must be an object")
    for rel in ("root", "parent"):
        _require(rel in rels, f"an item collection needs a {rel} link")


def validate_catalog(catalog: dict[str, Any]) -> None:
    _validate_common(catalog, "Catalog")
    _require(isinstance(catalog.get("description"), str) and bool(catalog["description"]), "description is required")
    _validate_links(catalog, "root", "child")


# ---------------------------------------------------------------------------
# Writing


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == encoded:
        return
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(encoded, encoding="utf-8")
    temporary.replace(path)


def _write_root(output_dir: Path) -> dict[str, str]:
    """The two documents every publish rewrites at the data root: the root
    catalog and, beside it, the landing page ``stacindex.py`` derives from
    the same registry (not a STAC object; a person's entry to the catalog).
    Returns both paths by name."""
    from .stacindex import write_index  # a reader of this module

    catalog_path = output_dir / CATALOG_FILENAME
    _write_json(catalog_path, root_catalog())
    return {"catalog": str(catalog_path), "index": str(write_index(output_dir))}


def _rebase_href(href: str, from_dir: str, to_dir: str) -> str:
    """``href``, written relative to ``from_dir``, rewritten relative to
    ``to_dir`` (both directories relative to the data root, ``""`` for the
    root itself). An absolute URL and a query string pass through."""
    if href.startswith(("http:", "https:", "/")):
        return href
    path, separator, query = href.partition("?")
    target = posixpath.normpath(posixpath.join(from_dir, path)) if from_dir else posixpath.normpath(path)
    rebased = posixpath.relpath(target, to_dir or ".")
    return f"{rebased}{separator}{query}"


def relocate_item(item: dict[str, Any], *, from_dir: str, to_dir: str) -> dict[str, Any]:
    """The same Item at another address: every relative asset and link href
    rewritten from ``from_dir`` to ``to_dir``, nothing else touched, so the
    live Item at ``<source>/item.json`` names exactly the objects the run's
    own Item does."""
    relocated = json.loads(json.dumps(item))
    for link in relocated["links"]:
        link["href"] = _rebase_href(link["href"], from_dir, to_dir)
    for asset in relocated["assets"].values():
        asset["href"] = _rebase_href(asset["href"], from_dir, to_dir)
    validate_item(relocated)
    return relocated


def write_run_documents(
    output_dir: Path, *, source: SourceSpec, manifest_path: Path, run_item_copy: bool = True
) -> dict[str, str]:
    """Write the STAC documents a published run needs, from the manifest at
    ``manifest_path`` under ``output_dir`` (the data root): the run's
    ``item.json`` beside the manifest, the same Item relocated to the
    source's stable ``<source>/item.json``, the source's ``collection.json``
    and the root ``catalog.json``. Returns their paths by name.

    Called after the manifest and the pointer are written — by ``build-bin``
    for a run built whole (either encoder) and by ``assemble-run`` for one
    built in pieces — and never by the converter itself, so a partial build
    writes none: an Item describes a whole run.

    ``run_item_copy`` false (a round of a rolling window) leaves out the
    Item beside the manifest: a round lives minutes, nothing reads its own
    copy, and on a feed that publishes every few minutes the extra object
    is a write (an R2 Class A operation) per round for nothing. The live
    Item is still the round's Item, relocated."""
    manifest_bytes = manifest_path.read_bytes()
    manifest = json.loads(manifest_bytes)
    relative = manifest_path.relative_to(output_dir).as_posix()
    item = run_item(manifest, _crc32_of(manifest_bytes), source=source, manifest_relative_path=relative)
    item_path = manifest_path.with_name(ITEM_FILENAME)
    item_relative = item_path.relative_to(output_dir).as_posix()
    live_item = relocate_item(item, from_dir=posixpath.dirname(item_relative), to_dir=source.id)
    live_item_path = output_dir / source.id / ITEM_FILENAME
    collection = source_collection(source, item, item_relative if run_item_copy else None)
    collection_path = output_dir / source.id / COLLECTION_FILENAME
    if run_item_copy:
        _write_json(item_path, item)
    _write_json(live_item_path, live_item)
    _write_json(collection_path, collection)
    return {
        **({"item": str(item_path)} if run_item_copy else {}),
        "liveItem": str(live_item_path),
        "collection": str(collection_path),
        **_write_root(output_dir),
    }


def write_point_product_documents(
    output_dir: Path, *, product: str, index_path: Path, live: bool = True
) -> dict[str, str]:
    """Write the STAC documents one issue of a point product needs, from
    the ``index.json`` at ``index_path`` under ``output_dir`` (the data
    root): the issue's ``item.json`` beside the index and, when the issue
    is the live one, the same Item relocated to the product's stable
    ``<product>/item.json``, the product's ``collection.json`` and the root
    ``catalog.json``. Returns their paths by name.

    Called by ``sounding-build`` / ``airport-build`` / ``tc-build`` once
    the index is final, and by ``xue stac --product``. ``live`` is false
    when the build withheld the pointer: the issue still gets its Item —
    the directory is complete — but nothing names it, the way a Collection
    never names a run the pointer does not."""
    if product not in POINT_PRODUCTS:
        raise StacError(f"unknown point product {product!r}; choose from {', '.join(POINT_PRODUCTS)}")
    index_bytes = index_path.read_bytes()
    index = json.loads(index_bytes)
    relative = index_path.relative_to(output_dir).as_posix()
    stations_files = None
    if (product == "synop" and index.get("schemaVersion", 1) >= 2) or product == "aq":
        stations_files = {
            network["id"]: json.loads(index_path.with_name(network["stations"]["path"]).read_bytes())
            for network in index["networks"]
        }
    item = point_product_item(
        index,
        len(index_bytes),
        _crc32_of(index_bytes),
        product=product,
        index_relative_path=relative,
        stations_files=stations_files,
    )
    item_path = index_path.with_name(ITEM_FILENAME)
    _write_json(item_path, item)
    written = {"item": str(item_path)}
    if not live:
        return written
    item_relative = item_path.relative_to(output_dir).as_posix()
    live_item_path = output_dir / product / ITEM_FILENAME
    collection_path = output_dir / product / COLLECTION_FILENAME
    _write_json(live_item_path, relocate_item(item, from_dir=posixpath.dirname(item_relative), to_dir=product))
    _write_json(collection_path, point_product_collection(product, item, item_relative))
    return written | {
        "liveItem": str(live_item_path),
        "collection": str(collection_path),
        **_write_root(output_dir),
    }


_PROVIDER_ROLES = frozenset({"licensor", "producer", "processor", "host"})


def _text(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise StacError(f"{what} must be a non-empty string, not {value!r}")
    return value.strip()


def _given_site(site: Any) -> dict[str, Any]:
    """A showcase published outside this catalog, as its publisher describes
    it: ``{"catalog": {"id", "title", "description"}, "collection":
    {"title", "description", "providers"}}``, each provider a STAC Provider
    object (``name``; optional ``description``, ``roles``, ``url``)."""
    if not isinstance(site, Mapping) or set(site) != {"catalog", "collection"}:
        raise StacError(f"a site is given as {{catalog, collection}}, not {site!r}")
    catalog, collection = site["catalog"], site["collection"]
    if not isinstance(catalog, Mapping) or set(catalog) != {"id", "title", "description"}:
        raise StacError(f"a site's catalog is given as {{id, title, description}}, not {catalog!r}")
    if not isinstance(collection, Mapping) or set(collection) != {"title", "description", "providers"}:
        raise StacError(f"a site's collection is given as {{title, description, providers}}, not {collection!r}")
    if catalog["id"] == CATALOG_ID:
        raise StacError(f"a site's catalog cannot take this catalog's id {CATALOG_ID!r}")
    providers = collection["providers"]
    if not isinstance(providers, list) or not providers:
        raise StacError("a site's collection names at least one provider")
    checked = []
    for provider in providers:
        if not isinstance(provider, Mapping) or not set(provider) <= {"name", "description", "roles", "url"}:
            raise StacError(f"a provider is {{name, description?, roles?, url?}}, not {provider!r}")
        entry: dict[str, Any] = {"name": _text(provider.get("name"), "a provider's name")}
        if "description" in provider:
            entry["description"] = _text(provider["description"], "a provider's description")
        if "roles" in provider:
            roles = provider["roles"]
            if not isinstance(roles, list) or not roles or not set(roles) <= _PROVIDER_ROLES:
                raise StacError(f"a provider's roles are some of {sorted(_PROVIDER_ROLES)}, not {roles!r}")
            entry["roles"] = list(roles)
        if "url" in provider:
            url = _text(provider["url"], "a provider's url")
            if not url.startswith(("https://", "http://")):
                raise StacError(f"a provider's url is absolute, not {url!r}")
            entry["url"] = url
        checked.append(entry)
    return {
        "catalog": {
            "id": _text(catalog["id"], "a site's catalog id"),
            "title": _text(catalog["title"], "a site's catalog title"),
            "description": _text(catalog["description"], "a site's catalog description"),
        },
        "collection": {
            "title": _text(collection["title"], "a site's collection title"),
            "description": _text(collection["description"], "a site's collection description"),
            "providers": checked,
        },
    }


def site_catalog(site: Mapping[str, Any]) -> dict[str, Any]:
    """The root Catalog of a showcase published outside this catalog: its
    publisher's id, title and description, and one child, the showcase."""
    catalog: dict[str, Any] = {
        "type": "Catalog",
        "stac_version": STAC_VERSION,
        "id": site["catalog"]["id"],
        "title": site["catalog"]["title"],
        "description": site["catalog"]["description"],
        "links": [
            {"rel": "root", "href": f"./{CATALOG_FILENAME}", "type": STAC_JSON_MEDIA_TYPE},
            {
                "rel": "child",
                "href": f"{SHOWCASE_COLLECTION_ID}/{COLLECTION_FILENAME}",
                "type": STAC_JSON_MEDIA_TYPE,
                "title": site["collection"]["title"],
            },
        ],
    }
    validate_catalog(catalog)
    return catalog


def write_showcase_documents(
    output_dir: Path,
    catalog: dict[str, Any],
    *,
    sources: Mapping[str, Mapping[str, Any]] | None = None,
    site: Mapping[str, Any] | None = None,
    root: bool = True,
) -> dict[str, Any]:
    """Write one Item per case of ``catalog`` (the ``showcase.json``
    payload) beside its manifest, every one of them again in
    ``showcase/items.json``, the showcase Collection, and, with ``root``,
    the root catalog. Returns the paths written.

    ``sources`` describes the sources the registry does not hold, by
    ``modelId``: ``{"id", "observation", "license"}``. ``site`` describes a
    showcase published outside this catalog (`_given_site`): its Collection
    then carries the site's title, description and providers, and its root
    catalog is the site's, with the showcase as its one child, in place of
    this catalog's root and landing page. ``root=False`` writes no root
    catalog at all, for a publisher that keeps its own."""
    checked_site = _given_site(site) if site is not None else None
    # Every description is checked, a source no case names included: a
    # misspelt key would otherwise pass unnoticed.
    given = {model_id: _given_case_source(model_id, description) for model_id, description in (sources or {}).items()}
    items: list[tuple[str, dict[str, Any]]] = []
    item_paths: list[str] = []
    for entry in catalog["cases"]:
        model_id = entry["modelId"]
        source = given.get(model_id)
        manifest_path = output_dir / entry["manifestPath"]
        manifest_bytes = manifest_path.read_bytes()
        item = case_item(entry, json.loads(manifest_bytes), _crc32_of(manifest_bytes), source=source)
        item_path = manifest_path.with_name(ITEM_FILENAME)
        _write_json(item_path, item)
        item_paths.append(str(item_path))
        items.append((f"{item_path.parent.name}/{ITEM_FILENAME}", item))
    item_collection_path = output_dir / SHOWCASE_COLLECTION_ID / SHOWCASE_ITEMS_FILENAME
    _write_json(item_collection_path, showcase_item_collection(items))
    collection_path = output_dir / SHOWCASE_COLLECTION_ID / COLLECTION_FILENAME
    identity = checked_site["collection"] if checked_site else None
    _write_json(collection_path, showcase_collection(items, identity=identity))
    written: dict[str, Any] = {
        "items": item_paths,
        "itemCollection": str(item_collection_path),
        "collection": str(collection_path),
    }
    if root and checked_site is not None:
        catalog_path = output_dir / CATALOG_FILENAME
        _write_json(catalog_path, site_catalog(checked_site))
        written["catalog"] = str(catalog_path)
    elif root:
        written.update(_write_root(output_dir))
    return written
