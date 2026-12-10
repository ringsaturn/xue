"""Build a small synthetic 121-frame Xue bundle for browser e2e tests.

The grid is a coarse global 144x73 so the bundle stays tiny while exercising
the full production frame count, temporal grouping, and manifest contract.
"""

from __future__ import annotations

import json
import shutil
import zlib
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from xuebuild import binformat, columns, stac, zarrstore, zstdcli
from xuebuild.binconvert import _bundle_chunks, _store_source, series_widened_ids
from xuebuild.bundles import WIND_COMPONENT_IDS
from xuebuild.columnarrays import ColumnArraySpec
from xuebuild.discover import store_dimensions
from xuebuild.grid import GaussianRows, GridInfo
from xuebuild.ladder import bundle_tile, decimate_codes, playback_bandwidth
from xuebuild.manifest import build_bin_manifest, build_latest_pointer, iso_z
from xuebuild.metadata import build_metadata
from xuebuild.poster import encode_poster
from xuebuild.quantize import (
    PROFILES,
    QUALITY_FLUX,
    QUALITY_PRECIPITATION,
    QUALITY_PRESSURE,
    QUALITY_TEMPERATURE,
    QUALITY_WIND,
    SERIES_CODEBOOKS,
)
from xuebuild.reproject import LambertConformal, ProjectedGrid
from xuebuild.sources import source_spec
from xuebuild.variables import variable_spec

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
WEB_FIXTURE_ROOT = REPOSITORY_ROOT / "tests" / "fixtures" / "generated" / "web"
RUN_TIME = datetime(2026, 8, 15, 6, tzinfo=UTC)
WIDTH, HEIGHT = 144, 73
# The tile the synthetic global bundles are cut with. The production 48 x 52
# tile would leave this small grid 3 x 2 tiles, which any viewport covers
# whole; 16 x 16 gives 9 x 5, close to production's 30 x 14, so a zoomed-in
# view fetches a proper subset here the way it does against a real run.
FIXTURE_TILE = (16, 16)
# The GFS fixture's bundles in the order a real run writes them: every scalar,
# then every vector. The manifest no longer validates an order, so the fixture
# states its own.
FIXTURE_BUNDLE_ORDER = ("tmp2m", "prate", "gust", "hgt500", "tmp850", "wind10m")
# The bundles that also ship in the run's shared Zarr stores
# (docs/zarr-profile.md: `bundles.zarr` and `bundles.half.zarr`, in this
# order, which is the manifest's), so the manifest carries `zarr`
# descriptors for the `?backend=zarr` channel to take and leaves the rest on
# the container path — both are exercised. The upper-air and pressure
# bundles stay container-only.
FIXTURE_ZARR_BUNDLES = ("tmp2m", "prate", "wind10m")
# The bundles that also ship a series companion (`<bundle>.series.zarr`, the
# point-read layout) — the full-resolution ones only, matching the GFS source's
# `series_bundle_ids` (`xuebuild/sources.py`), which is the rollout switch.
FIXTURE_SERIES_BUNDLES = ("tmp2m", "prate", "wind10m")
# Their variables that carry a series codebook, by the rule a GFS build
# applies: every one of them, so the run's series stores are uint16
# throughout. `tmp2m.uint8.series.zarr`, named by no manifest, keeps a byte
# series store for the readers' older path.
FIXTURE_WIDENED_IDS = series_widened_ids(source_spec("gfs"), FIXTURE_SERIES_BUNDLES)
# The column store a cross-section is drawn from: the isobaric surfaces it
# holds, and its axis, which is short because every array is all of it.
SECTION_LEVELS = (1000, 850, 500, 300, 200, 100)
SECTION_HOURS = list(range(13))
HOURS = list(range(121))
# The ECMWF fixture models the IFS open data series cut at 240 hours:
# 3-hourly to 144, then 6-hourly — a mixed-step axis, so its bundles list their hours
# outright and exercise the explicit-hours path end to end.
ECMWF_RUN_TIME = datetime(2026, 8, 15, 0, tzinfo=UTC)
ECMWF_HOURS = list(range(0, 145, 3)) + list(range(150, 241, 6))
# The sflux fixture models the GFS surface flux series: hourly, with the
# de-averaged prate starting at the first real step and the dswrf layer.
SFLUX_RUN_TIME = datetime(2026, 8, 15, 6, tzinfo=UTC)
# The showcase fixture models one historical case: a regional grid over the
# western Pacific, a short axis, and only the variables the event is about.
SHOWCASE_RUN_TIME = datetime(2024, 9, 3, 0, tzinfo=UTC)
SHOWCASE_HOURS = list(range(25))
SHOWCASE_GRID = GridInfo(
    width=40, height=30, first_longitude=110.0, first_latitude=35.0, longitude_step=0.5, latitude_step=-0.5
)
# The native-grid fixtures: stores only, a short axis. The Lambert grid is
# HRRR's own cone and origin at twenty times its spacing, schemaVersion 4; the
# Gaussian one a T47-sized grid whose rows declare their Legendre roots.
NATIVE_RUN_TIME = datetime(2026, 8, 15, 6, tzinfo=UTC)
NATIVE_HOURS = list(range(13))
LAMBERT_GRID = GridInfo.projected(
    ProjectedGrid(
        projection=LambertConformal(6371229.0, 38.5, 38.5, 38.5, -97.5),
        width=90,
        height=53,
        x0=-2697520.142,
        y0=1586693.847,
        dx=60000.0,
        dy=-60000.0,
    )
)
GAUSSIAN_N = 36
GAUSSIAN_GRID = GridInfo(
    width=144,
    height=2 * GAUSSIAN_N,
    first_longitude=-180.0,
    first_latitude=88.75,
    longitude_step=2.5,
    latitude_step=-2.5,
    gaussian=GaussianRows(GAUSSIAN_N),
)


# Each container's codes, by path, for the stores written beside it, and
# what they were cut from, for its series store.
_CODES: dict[Path, zarrstore.CodesSource] = {}
_PLANES: dict[Path, tuple[tuple[str, ...], list[int], dict[int, dict[str, np.ndarray]], dict, tuple[int, int]]] = {}


def write_v2_bundle(
    path: Path,
    metadata: dict,
    grid: GridInfo,
    variable_ids: tuple[str, ...],
    hours: list[int],
    planes_by_hour: dict[int, dict[str, np.ndarray]],
    *,
    level: int,
    half: bool = False,
    source=None,
    tile: tuple[int, int] | None = None,
) -> bytes:
    """One synthetic container v2 bundle, cut and packed the way the real
    encoder cuts and packs — same tile policy, same grouping, same physical
    order — so what Playwright drives is what production serves."""
    tile = bundle_tile(tile or (source or source_spec("gfs")).tile, grid, factor=2 if half else 1)
    tiles = binformat.TileGeometry(grid.width, grid.height, *tile)
    variables, groups, raw = _bundle_chunks(variable_ids, hours, planes_by_hour, tiles)
    chunks = [
        binformat.ChunkPayload(replace(entry, compressed_length=len(compressed)), compressed)
        for entry, stored in raw
        for compressed in (zstdcli.compress(stored.tobytes(), level=level),)
    ]
    binformat.write_bundle_v2(
        path,
        metadata,
        tile_width=tile[0],
        tile_height=tile[1],
        variables=variables,
        groups=groups,
        chunks=chunks,
    )
    # The stores beside the containers are written from these same codes,
    # as a build writes them (`_codes_source`).
    _CODES[path] = _store_source(variable_ids, hours, planes_by_hour, metadata, tile)
    _PLANES[path] = (variable_ids, hours, planes_by_hour, metadata, tile)
    return path.read_bytes()


def _codes_source(path: Path) -> zarrstore.CodesSource:
    """The codes the container at ``path`` was written from."""
    return _CODES[path]


def _export_shared_stores(bundles: list[dict]) -> None:
    """The run's shared stores, ``bundles.zarr`` and ``bundles.half.zarr``,
    holding the store bundles in manifest order, written from the codes of
    their containers the way a build writes them; every entry of a tier
    names its store, under the store's one CRC-32."""
    by_id = {bundle["variable"]: bundle for bundle in bundles}
    order = [bundle_id for bundle_id in FIXTURE_BUNDLE_ORDER if bundle_id in FIXTURE_ZARR_BUNDLES]
    full = zarrstore.write_shared_store(
        WEB_FIXTURE_ROOT / zarrstore.shared_store_name(),
        [
            zarrstore.SharedMember(bundle_id, _codes_source(WEB_FIXTURE_ROOT / f"{bundle_id}.xue"))
            for bundle_id in order
        ],
    )
    half = zarrstore.write_shared_store(
        WEB_FIXTURE_ROOT / zarrstore.shared_store_name("half"),
        [
            zarrstore.SharedMember(bundle_id, _codes_source(WEB_FIXTURE_ROOT / f"{bundle_id}.half.xue"))
            for bundle_id in order
        ],
    )
    for bundle_id in order:
        by_id[bundle_id]["zarr"] = full[bundle_id].descriptor(WEB_FIXTURE_ROOT)
        by_id[bundle_id]["variants"][0]["zarr"] = half[bundle_id].descriptor(WEB_FIXTURE_ROOT)


def _columns_plan(bundles: list[dict]) -> dict:
    """The plan of ``columns.zarr`` over the manifest's ``bundles``: one
    surface array per variable of the shared store's bundles, planned as a
    GFS build plans its own (`columns.build_plan`), so a member its bundle's
    series store widens is cut from that store, as the pin it is compared
    with reads it, and every other member from the map store."""
    members = (("tmp2m", "tmp2m"), ("prate", "prate"), *(("wind10m", id_) for id_ in WIND_COMPONENT_IDS))
    source = replace(
        source_spec("gfs"),
        series_bundle_ids=FIXTURE_SERIES_BUNDLES,
        column_arrays=tuple(
            ColumnArraySpec(variable_id, ((bundle_id, variable_id),)) for bundle_id, variable_id in members
        ),
    )
    return columns.build_plan(source, {"bundles": bundles})


def _export_columns(bundles: list[dict]) -> None:
    """A column store of the shared store's bundles, ``columns.zarr``
    (:func:`_columns_plan`), and the manifest descriptor that would name it,
    ``columns.json``. The manifest does not: the case that reads it adds the
    descriptor, so every other case keeps reading a run without one."""
    store = WEB_FIXTURE_ROOT / "columns.zarr"
    shutil.rmtree(store, ignore_errors=True)
    report = columns.write_column_store(WEB_FIXTURE_ROOT, _columns_plan(bundles), store, jobs=1)
    descriptor = {"path": store.name, "byteLength": report["byteLength"], "crc32": report["crc32"]}
    (WEB_FIXTURE_ROOT / "columns.json").write_text(json.dumps(descriptor, indent=2) + "\n", encoding="utf-8")


def _section_planes() -> dict[str, dict[str, np.ndarray]]:
    """Every field of the cross-section's store, by bundle and variable, at
    one time: a standard atmosphere that cools poleward under a westerly jet,
    with a mountain range across it. In physical units."""
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    warmth = np.cos(np.radians(lat_grid))
    calm = np.zeros_like(lon_grid)
    planes = {
        "tmp2m": {"tmp2m": 30 * warmth - 10},
        "dpt2m": {"dpt2m": 26 * warmth - 14},
        "prmsl": {"prmsl": 1013 + 8 * np.sin(np.radians(lon_grid * 2))},
        "orog": {"orog": 3000 * np.exp(-(((lon_grid - 125) / 5) ** 2))},
        "wind10m": {"ugrd10m": calm + 5, "vgrd10m": calm},
    }
    for pressure in SECTION_LEVELS:
        height = 44330.8 * (1 - (pressure / 1013.25) ** 0.190263)
        planes[f"hgt{pressure}"] = {f"hgt{pressure}": height + 150 * warmth * height / 12000}
        planes[f"tmp{pressure}"] = {f"tmp{pressure}": np.maximum(30 * warmth - 10 - 0.0065 * height, -60)}
        planes[f"rh{pressure}"] = {f"rh{pressure}": calm + (80 if pressure > 500 else 30)}
        planes[f"wind{pressure}"] = {f"ugrd{pressure}": 10 + height / 300 * warmth, f"vgrd{pressure}": calm}
    return planes


def _export_section_columns(grid: GridInfo) -> None:
    """A column store with what a cross-section is drawn from,
    ``section/columns.zarr``, and the manifest descriptor that would name it,
    ``section.json``. A store of its own, served in the place of
    ``columns.zarr`` to the one case that draws a section, so that what the other cases read of a run
    and its column store is what it was. The map store it is cut from holds
    fields no manifest lists."""
    profile = PROFILES["quality"]
    members = []
    for bundle_id, variables in _section_planes().items():
        hours = SECTION_HOURS[:1] if bundle_id == "orog" else SECTION_HOURS
        codes = {
            variable_id: profile[variable_id].quantize(values.ravel()) for variable_id, values in variables.items()
        }
        metadata = build_metadata(RUN_TIME, hours, grid, "quality", tuple(variables))
        source = _store_source(tuple(variables), hours, {hour: codes for hour in hours}, metadata, FIXTURE_TILE)
        axes = (f"time_{bundle_id}" if bundle_id == "orog" else "time", "latitude", "longitude")
        members.append(zarrstore.SharedMember(bundle_id, source, axes))
    upper = WEB_FIXTURE_ROOT / "upper.zarr"
    shutil.rmtree(upper, ignore_errors=True)
    zarrstore.write_shared_store(upper, members)

    levelled = {"tmp": "tmp{}", "rh": "rh{}", "hgt": "hgt{}", "ugrd": "wind{}", "vgrd": "wind{}"}
    arrays = [
        (array_id, [(bundle_id.format(pressure), f"{array_id}{pressure}") for pressure in SECTION_LEVELS])
        for array_id, bundle_id in levelled.items()
    ]
    arrays += [(id_, [(id_, id_)]) for id_ in ("tmp2m", "dpt2m", "prmsl", "orog")]
    arrays += [(id_, [("wind10m", id_)]) for id_ in WIND_COMPONENT_IDS]
    plan = {
        "columnsPlan": 1,
        "arrays": [
            {
                "id": array_id,
                "predictor": "raw" if variable_spec(pairs[0][1]).predictor == "raw" else "previous",
                **({"levels": list(SECTION_LEVELS)} if len(pairs) > 1 else {}),
                "members": [
                    {"bundle": bundle_id, "variable": variable_id, "store": upper.name}
                    for bundle_id, variable_id in pairs
                ],
            }
            for array_id, pairs in arrays
        ],
    }
    store = WEB_FIXTURE_ROOT / "section" / "columns.zarr"
    shutil.rmtree(store, ignore_errors=True)
    store.parent.mkdir(exist_ok=True)
    report = columns.write_column_store(WEB_FIXTURE_ROOT, plan, store, jobs=1)
    descriptor = {"path": store.name, "byteLength": report["byteLength"], "crc32": report["crc32"]}
    (WEB_FIXTURE_ROOT / "section.json").write_text(json.dumps(descriptor, indent=2) + "\n", encoding="utf-8")


def _series_source(bundle_path: Path) -> zarrstore.CodesSource:
    """What the bundle's series store is written from, by the rule a build
    applies (`binconvert.series_widened_ids`): each variable with a series
    codebook as sixteen-bit codes quantized from the same field its byte
    codes were (`_SERIES_VALUES`), under that codebook in the store's
    metadata; every other variable the bundle's own codes."""
    variable_ids, hours, planes_by_hour, metadata, tile = _PLANES[bundle_path]
    widened = [variable_id for variable_id in variable_ids if variable_id in FIXTURE_WIDENED_IDS]
    codes = _codes_source(bundle_path)
    if not widened:
        return codes
    return zarrstore.CodesSource(
        zarrstore.series_metadata(
            metadata, {variable_id: SERIES_CODEBOOKS[variable_id].metadata() for variable_id in widened}
        ),
        {
            variable_id: [
                SERIES_CODEBOOKS[variable_id].quantize(_SERIES_VALUES[variable_id](hour))
                if variable_id in widened
                else planes_by_hour[hour][variable_id]
                for hour in hours
            ]
            for variable_id in variable_ids
        },
        {variable_id: codes.predictor(variable_id) for variable_id in variable_ids},
        tile,
    )


def _export_series(bundle_path: Path) -> dict:
    """The bundle's series companion beside it, and the manifest descriptor
    that names it — written with the `xue.delta` chain and the widened
    variables' sixteen-bit codes, as a build writes it."""
    report = zarrstore.write_store(
        _series_source(bundle_path), bundle_path.with_suffix(".series.zarr"), delta=True, series=True
    )
    return report.descriptor(WEB_FIXTURE_ROOT)


def _temperature_values(hour: int) -> np.ndarray:
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    return (30 * np.cos(np.radians(lat_grid)) - 10 + 8 * np.sin(np.radians(lon_grid + hour * 3))).ravel()


def _temperature_plane(hour: int) -> np.ndarray:
    return QUALITY_TEMPERATURE.quantize(_temperature_values(hour))


def _upper_temperature_plane(hour: int) -> np.ndarray:
    """850 hPa temperature: the surface field's shape, a dozen degrees colder,
    in the level's own codebook."""
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    values = 26 * np.cos(np.radians(lat_grid)) - 22 + 6 * np.sin(np.radians(lon_grid + hour * 3))
    return PROFILES["quality"]["tmp850"].quantize(values.ravel())


def _gust_plane(hour: int) -> np.ndarray:
    """Wind gust: a single-layer surface diagnostic the rail carries no core
    tile for, so the fixture has a field reached through the MORE sheet."""
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    values = 18 + 14 * np.sin(np.radians(lat_grid * 2)) ** 2 + 6 * np.cos(np.radians(lon_grid - hour * 4))
    return PROFILES["quality"]["gust"].quantize(values.ravel())


def _precipitation_values(hour: int) -> np.ndarray:
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    band = np.exp(-((lat_grid - 10 * np.sin(np.radians(lon_grid * 2 + hour * 5))) ** 2) / 60)
    return np.where(band > 0.4, band * 12.0, 0.0).ravel()


def _precipitation_plane(hour: int) -> np.ndarray:
    return QUALITY_PRECIPITATION.quantize(_precipitation_values(hour))


def _solar_plane(hour: int) -> np.ndarray:
    """Day hemisphere following the sun westward at 15 degrees per hour."""
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    values = 1100 * np.cos(np.radians(lat_grid)) * np.cos(np.radians(lon_grid + hour * 15))
    return QUALITY_FLUX.quantize(np.maximum(values, 0.0).ravel())


def _height_plane(hour: int) -> np.ndarray:
    """A synthetic 500 hPa height field: a warm tropical ridge near 5900 gpm,
    a cold polar trough near 4900, and a long wave drifting east. Enough
    gradient everywhere that the contour shader has real lines to draw, and
    it crosses 5880 — the line the subtropical high is read by."""
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    values = (
        5450
        + 480 * np.cos(np.radians(lat_grid))
        + 90 * np.sin(np.radians(lon_grid * 2 + hour * 4)) * np.sin(np.radians(2 * lat_grid))
    )
    return QUALITY_PRESSURE["hgt500"].quantize(values.ravel())


def _wind_values(hour: int, component: str) -> np.ndarray:
    longitude = np.linspace(-180, 177.5, WIDTH)
    latitude = np.linspace(90, -90, HEIGHT)
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    if component == "ugrd10m":
        values = 10 * np.cos(np.radians(lat_grid)) + 8 * np.sin(np.radians(lon_grid * 2 + hour * 4))
    else:
        values = 6 * np.sin(np.radians(lon_grid * 3 - hour * 3)) * np.cos(np.radians(lat_grid))
    return values.ravel()


def _wind_plane(hour: int, component: str) -> np.ndarray:
    return QUALITY_WIND.quantize(_wind_values(hour, component))


# The field behind each widened variable's codes, so its series codes come
# from the same values as its byte codes, as a build's do.
_SERIES_VALUES: dict[str, Callable[[int], np.ndarray]] = {
    "tmp2m": _temperature_values,
    "prate": _precipitation_values,
    "ugrd10m": lambda hour: _wind_values(hour, "ugrd10m"),
    "vgrd10m": lambda hour: _wind_values(hour, "vgrd10m"),
}


def _entry(
    variable_id: int, predictor: int, hour: int, dependency: int, group: int, plane: np.ndarray, payload: bytes
) -> binformat.PlaneEntry:
    return binformat.PlaneEntry(
        variable_id=variable_id,
        predictor=predictor,
        compression=binformat.COMPRESSION_ZSTD,
        flags=binformat.FLAG_ZSTD_CHECKSUM,
        frame_offset=hour,
        dependency_offset=dependency,
        group_id=group,
        compressed_length=len(payload),
        data_offset=0,
        decoded_length=plane.size,
        crc32=binformat.crc32_plane(plane),
        minimum_code=int(plane.min()),
        maximum_code=int(plane.max()),
    )


def _write_live_item(source_id: str, manifest_bytes: bytes, manifest_path: str) -> None:
    """The live STAC Item the shell opens a run from, at ``<source>/item.json``:
    the run's Item for the manifest at ``manifest_path`` (from the data root,
    as the pointer names it), relocated there. The fixture keeps each run's
    files flat, so the run's own copy beside its manifest is not written."""
    item = stac.run_item(
        json.loads(manifest_bytes),
        f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
        source=source_spec(source_id),
        manifest_relative_path=manifest_path,
    )
    live = stac.relocate_item(item, from_dir=str(Path(manifest_path).parent), to_dir=source_id)
    (WEB_FIXTURE_ROOT / source_id).mkdir(parents=True, exist_ok=True)
    (WEB_FIXTURE_ROOT / source_id / stac.ITEM_FILENAME).write_text(
        json.dumps(live, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def prepare_web_fixture() -> Path:
    WEB_FIXTURE_ROOT.mkdir(parents=True, exist_ok=True)
    grid = GridInfo(
        width=WIDTH,
        height=HEIGHT,
        first_longitude=-180.0,
        first_latitude=90.0,
        longitude_step=2.5,
        latitude_step=-2.5,
    )

    level = 3  # keep fixture generation fast; the contract is level-independent

    # Layout mirrors production: the manifest lives
    # inside the run directory (bundle paths are manifest-relative) and the
    # mutable latest.json pointer at the data root names it.
    bundles = []
    # tmp850 is one upper-air fill: the temperature family's second member,
    # which is what puts a level row under the temperature tile. gust is a
    # field outside the rail's core tiles, reached through its MORE sheet.
    first_planes = {
        "tmp2m": _temperature_plane(HOURS[0]),
        "prate": _precipitation_plane(HOURS[0]),
        "gust": _gust_plane(HOURS[0]),
        "tmp850": _upper_temperature_plane(HOURS[0]),
    }
    plane_builders = {
        "tmp2m": _temperature_plane,
        "prate": _precipitation_plane,
        "gust": _gust_plane,
        "tmp850": _upper_temperature_plane,
    }
    half_grid = grid.decimated()
    for variable_id in ("tmp2m", "prate", "gust", "tmp850"):
        metadata = build_metadata(RUN_TIME, HOURS, grid, "quality", (variable_id,))
        bundle_path = WEB_FIXTURE_ROOT / f"{variable_id}.xue"
        planes_by_hour = {hour: {variable_id: plane_builders[variable_id](hour)} for hour in HOURS}
        data = write_v2_bundle(
            bundle_path,
            metadata,
            grid,
            (variable_id,),
            HOURS,
            planes_by_hour,
            level=level,
            tile=FIXTURE_TILE,
        )
        # Half-resolution variant, decimated from the same synthetic codes.
        half_planes = {hour: {variable_id: decimate_codes(plane_builders[variable_id](hour), grid)} for hour in HOURS}
        half_path = WEB_FIXTURE_ROOT / f"{variable_id}.half.xue"
        half_data = write_v2_bundle(
            half_path,
            build_metadata(RUN_TIME, HOURS, half_grid, "quality", (variable_id,)),
            half_grid,
            (variable_id,),
            HOURS,
            half_planes,
            level=level,
            half=True,
            tile=FIXTURE_TILE,
        )
        poster_payload, poster_grid = encode_poster(first_planes[variable_id], grid)
        poster_path = WEB_FIXTURE_ROOT / f"{variable_id}.poster.bin"
        poster_path.write_bytes(poster_payload)
        variant = {
            "path": f"{variable_id}.half.xue",
            "width": half_grid.width,
            "height": half_grid.height,
            "byteLength": len(half_data),
            "crc32": f"{zlib.crc32(half_data) & 0xFFFFFFFF:08x}",
            "bandwidth": playback_bandwidth(len(half_data), len(HOURS)),
        }
        entry = {
            "variable": variable_id,
            "path": f"{variable_id}.xue",
            "byteLength": len(data),
            "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}",
        }
        if variable_id in FIXTURE_SERIES_BUNDLES:
            entry["series"] = _export_series(bundle_path)
        bundles.append(
            {
                **entry,
                "variants": [variant],
                "poster": {
                    "path": f"{variable_id}.poster.bin",
                    "width": poster_grid.width,
                    "height": poster_grid.height,
                    "byteLength": len(poster_payload),
                    "crc32": f"{zlib.crc32(poster_payload) & 0xFFFFFFFF:08x}",
                    "metadataJson": json.dumps(build_metadata(RUN_TIME, HOURS, poster_grid, "quality", (variable_id,))),
                },
            }
        )

    # One level of the pressure family: an optional bundle the viewer draws as
    # contours rather than a filled field. Like production it ships no poster
    # — a filled first frame would misrepresent a view
    # made of lines — so this is also the fixture's only bundle with a variant
    # and nothing else.
    height_planes = {hour: {"hgt500": _height_plane(hour)} for hour in HOURS}
    height_data = write_v2_bundle(
        WEB_FIXTURE_ROOT / "hgt500.xue",
        build_metadata(RUN_TIME, HOURS, grid, "quality", ("hgt500",)),
        grid,
        ("hgt500",),
        HOURS,
        height_planes,
        level=level,
        tile=FIXTURE_TILE,
    )
    height_half_data = write_v2_bundle(
        WEB_FIXTURE_ROOT / "hgt500.half.xue",
        build_metadata(RUN_TIME, HOURS, half_grid, "quality", ("hgt500",)),
        half_grid,
        ("hgt500",),
        HOURS,
        {hour: {"hgt500": decimate_codes(planes["hgt500"], grid)} for hour, planes in height_planes.items()},
        level=level,
        half=True,
        tile=FIXTURE_TILE,
    )
    bundles.append(
        {
            "variable": "hgt500",
            "path": "hgt500.xue",
            "byteLength": len(height_data),
            "crc32": f"{zlib.crc32(height_data) & 0xFFFFFFFF:08x}",
            "variants": [
                {
                    "path": "hgt500.half.xue",
                    "width": half_grid.width,
                    "height": half_grid.height,
                    "byteLength": len(height_half_data),
                    "crc32": f"{zlib.crc32(height_half_data) & 0xFFFFFFFF:08x}",
                    "bandwidth": playback_bandwidth(len(height_half_data), len(HOURS)),
                }
            ],
        }
    )

    # The optional two-variable wind bundle (u/v pair on one time axis),
    # with its own half-resolution variant and no poster.
    level3 = 3
    wind_planes_by_hour = {
        hour: {component: _wind_plane(hour, component) for component in WIND_COMPONENT_IDS} for hour in HOURS
    }
    wind_path = WEB_FIXTURE_ROOT / "wind10m.xue"
    wind_data = write_v2_bundle(
        wind_path,
        build_metadata(RUN_TIME, HOURS, grid, "quality", WIND_COMPONENT_IDS),
        grid,
        WIND_COMPONENT_IDS,
        HOURS,
        wind_planes_by_hour,
        level=level3,
        tile=FIXTURE_TILE,
    )
    wind_half_planes = {
        hour: {component: decimate_codes(planes[component], grid) for component in WIND_COMPONENT_IDS}
        for hour, planes in wind_planes_by_hour.items()
    }
    wind_half_path = WEB_FIXTURE_ROOT / "wind10m.half.xue"
    wind_half_data = write_v2_bundle(
        wind_half_path,
        build_metadata(RUN_TIME, HOURS, half_grid, "quality", WIND_COMPONENT_IDS),
        half_grid,
        WIND_COMPONENT_IDS,
        HOURS,
        wind_half_planes,
        level=level3,
        half=True,
        tile=FIXTURE_TILE,
    )
    bundles.append(
        {
            "variable": "wind10m",
            "path": "wind10m.xue",
            "byteLength": len(wind_data),
            "crc32": f"{zlib.crc32(wind_data) & 0xFFFFFFFF:08x}",
            "variants": [
                {
                    "path": "wind10m.half.xue",
                    "width": half_grid.width,
                    "height": half_grid.height,
                    "byteLength": len(wind_half_data),
                    "crc32": f"{zlib.crc32(wind_half_data) & 0xFFFFFFFF:08x}",
                    "bandwidth": playback_bandwidth(len(wind_half_data), len(HOURS)),
                }
            ],
            "series": _export_series(wind_path),
        }
    )
    _export_shared_stores(bundles)
    _export_columns(bundles)
    _export_section_columns(grid)
    # A delta-chain store with its index at the start of each shard, for the
    # unit tests alone — the manifest never names it. A one-bundle (profile
    # 1) store, so the readers' older path stays exercised too. The two options the
    # profile leaves open are what it exercises: the reader must accept
    # either index location and decode `xue.delta` as the PREVIOUS predictor.
    zarrstore.write_store(
        _codes_source(WEB_FIXTURE_ROOT / "tmp2m.xue"),
        WEB_FIXTURE_ROOT / "tmp2m.delta.zarr",
        delta=True,
        index_location="start",
    )
    # A series store of byte codes, as every series store was before the
    # widening and as one of a variable without a series codebook still is,
    # for the unit tests alone: the readers keep reading it. The same codes
    # as `tmp2m.xue`, under its metadata exactly.
    zarrstore.write_store(
        _codes_source(WEB_FIXTURE_ROOT / "tmp2m.xue"),
        WEB_FIXTURE_ROOT / "tmp2m.uint8.series.zarr",
        delta=True,
        series=True,
    )

    # A real run writes scalars before vectors; the fixture mirrors that,
    # whatever order it happened to build them in.
    bundles.sort(key=lambda bundle: FIXTURE_BUNDLE_ORDER.index(bundle["variable"]))
    manifest = build_bin_manifest(RUN_TIME, bundles=bundles)
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    (WEB_FIXTURE_ROOT / "manifest.json").write_bytes(manifest_bytes)
    pointer = build_latest_pointer(
        RUN_TIME.strftime("%Y%m%d%H"),
        RUN_TIME,
        manifest_path="gfs.2026081506/manifest.json",
        manifest_crc32=f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
    )
    (WEB_FIXTURE_ROOT / "latest.json").write_text(json.dumps(pointer, indent=2) + "\n", encoding="utf-8")
    _write_live_item("gfs", manifest_bytes, "gfs.2026081506/manifest.json")

    _prepare_ecmwf_fixture(grid, level)
    _prepare_sflux_fixture(grid, level)
    _prepare_showcase_fixture(level)
    _prepare_native_grid_fixtures()
    return WEB_FIXTURE_ROOT


def _prepare_ecmwf_fixture(grid: GridInfo, level: int) -> None:
    """A second, independent model dataset: ECMWF identity, mixed-step
    240-hour time axis (an explicitly listed ``hours`` axis), scalar bundles only
    (wind, posters, and variants are optional per the manifest contract, so
    the smallest valid dataset skips them)."""
    ecmwf_root = WEB_FIXTURE_ROOT / "ecmwf"
    ecmwf_root.mkdir(parents=True, exist_ok=True)
    bundles = []
    # Like production: the de-accumulated prate has no analysis frame, so its
    # series starts at the first real step and carries its own shorter axis.
    for variable_id, builder, bundle_hours in (
        ("tmp2m", _temperature_plane, ECMWF_HOURS),
        ("prate", _precipitation_plane, ECMWF_HOURS[1:]),
    ):
        planes_by_hour = {hour: {variable_id: builder(hour)} for hour in bundle_hours}
        metadata = build_metadata(
            ECMWF_RUN_TIME, bundle_hours, grid, "quality", (variable_id,), source=source_spec("ecmwf")
        )
        data = write_v2_bundle(
            ecmwf_root / f"{variable_id}.xue",
            metadata,
            grid,
            (variable_id,),
            bundle_hours,
            planes_by_hour,
            level=level,
            source=source_spec("ecmwf"),
            tile=FIXTURE_TILE,
        )
        bundles.append(
            {
                "variable": variable_id,
                "path": f"{variable_id}.xue",
                "byteLength": len(data),
                "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}",
            }
        )
    manifest = build_bin_manifest(
        ECMWF_RUN_TIME, bundles=bundles, expected_hours=ECMWF_HOURS[-1], model="ECMWF", product="ifs-0p25"
    )
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    (ecmwf_root / "manifest.json").write_bytes(manifest_bytes)
    pointer = build_latest_pointer(
        ECMWF_RUN_TIME.strftime("%Y%m%d%H"),
        ECMWF_RUN_TIME,
        manifest_path="ecmwf.2026081500/manifest.json",
        manifest_crc32=f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
        model="ECMWF",
        product="ifs-0p25",
    )
    (WEB_FIXTURE_ROOT / "latest-ecmwf.json").write_text(json.dumps(pointer, indent=2) + "\n", encoding="utf-8")
    _write_live_item("ecmwf", manifest_bytes, "ecmwf.2026081500/manifest.json")


def _prepare_sflux_fixture(grid: GridInfo, level: int) -> None:
    """A third, independent model dataset: GFS-SFLUX
    identity, hourly axis, the optional dswrf bundle, and — like production —
    a de-averaged prate that has no analysis frame."""
    sflux_root = WEB_FIXTURE_ROOT / "sflux"
    sflux_root.mkdir(parents=True, exist_ok=True)
    bundles = []
    for variable_id, builder, bundle_hours in (
        ("tmp2m", _temperature_plane, HOURS),
        ("prate", _precipitation_plane, HOURS[1:]),
        ("dswrf", _solar_plane, HOURS),
    ):
        planes_by_hour = {hour: {variable_id: builder(hour)} for hour in bundle_hours}
        metadata = build_metadata(
            SFLUX_RUN_TIME, bundle_hours, grid, "quality", (variable_id,), source=source_spec("sflux")
        )
        data = write_v2_bundle(
            sflux_root / f"{variable_id}.xue",
            metadata,
            grid,
            (variable_id,),
            bundle_hours,
            planes_by_hour,
            level=level,
            source=source_spec("sflux"),
            tile=FIXTURE_TILE,
        )
        bundles.append(
            {
                "variable": variable_id,
                "path": f"{variable_id}.xue",
                "byteLength": len(data),
                "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}",
            }
        )
    manifest = build_bin_manifest(SFLUX_RUN_TIME, bundles=bundles, model="GFS-SFLUX", product="sfluxgrb")
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    (sflux_root / "manifest.json").write_bytes(manifest_bytes)
    pointer = build_latest_pointer(
        SFLUX_RUN_TIME.strftime("%Y%m%d%H"),
        SFLUX_RUN_TIME,
        manifest_path="sflux.2026081506/manifest.json",
        manifest_crc32=f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
        model="GFS-SFLUX",
        product="sfluxgrb",
    )
    (WEB_FIXTURE_ROOT / "latest-sflux.json").write_text(json.dumps(pointer, indent=2) + "\n", encoding="utf-8")
    # No live Item for sflux: the shell reads it through its pointer and
    # manifest, as it reads a source whose Item predates the fields it needs.


def _native_planes(width: int, height: int, variable_id: str) -> dict[int, dict[str, np.ndarray]]:
    """A field that moves and has some shape on any grid: the planes are only
    ever read as cells, so they need no geography."""
    column, row = np.meshgrid(np.arange(width), np.arange(height))
    planes = {}
    for hour in NATIVE_HOURS:
        wave = np.sin((column + 2 * hour) * 0.2) * np.cos(row * 0.15)
        if variable_id == "tmp2m":
            codes = QUALITY_TEMPERATURE.quantize((15.0 + 12.0 * wave).ravel())
        else:
            codes = QUALITY_PRECIPITATION.quantize(np.where(wave > 0.3, wave * 8.0, 0.0).ravel())
        planes[hour] = {variable_id: codes}
    return planes


def _prepare_native_grid_fixture(
    root: Path,
    source_id: str,
    grid: GridInfo,
    model: str,
    product: str,
    pointer_name: str,
) -> None:
    """One run's shared store on ``grid``, through the writers a build goes
    through, each bundle under the dimensions its source gives it."""
    root.mkdir(parents=True, exist_ok=True)
    source = source_spec(source_id)
    members = []
    for variable_id in ("tmp2m", "prate"):
        planes_by_hour = _native_planes(grid.width, grid.height, variable_id)
        metadata = build_metadata(NATIVE_RUN_TIME, NATIVE_HOURS, grid, "quality", (variable_id,), source=source)
        members.append(
            zarrstore.SharedMember(
                variable_id,
                _store_source((variable_id,), NATIVE_HOURS, planes_by_hour, metadata, FIXTURE_TILE),
                store_dimensions(source, variable_id),
            )
        )
    store_path = root / zarrstore.shared_store_name()
    stores = zarrstore.write_shared_store(store_path, members)
    bundles = [
        {"variable": member.bundle_id, "grid": grid.metadata(), "zarr": stores[member.bundle_id].descriptor(root)}
        for member in members
    ]
    manifest = build_bin_manifest(
        NATIVE_RUN_TIME,
        bundles=bundles,
        expected_hours=NATIVE_HOURS[-1],
        model=model,
        product=product,
        require_core_variables=False,
    )
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    (root / "manifest.json").write_bytes(manifest_bytes)
    pointer = build_latest_pointer(
        NATIVE_RUN_TIME.strftime("%Y%m%d%H"),
        NATIVE_RUN_TIME,
        manifest_path=f"{source_id}.2026081506/manifest.json",
        manifest_crc32=f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
        model=model,
        product=product,
    )
    (root / pointer_name).write_text(json.dumps(pointer, indent=2) + "\n", encoding="utf-8")


def _prepare_native_grid_fixtures() -> None:
    """A schemaVersion 4 Lambert run and a Gaussian run, so a browser opens both
    shapes of grid before any source publishes them."""
    _prepare_native_grid_fixture(
        WEB_FIXTURE_ROOT / "native" / "hrrr", "hrrr", LAMBERT_GRID, "HRRR", "wrfsfc", "latest-hrrr.json"
    )
    _prepare_native_grid_fixture(
        WEB_FIXTURE_ROOT / "native" / "sflux", "sflux", GAUSSIAN_GRID, "GFS-SFLUX", "sfluxgrb", "latest-sflux.json"
    )


def _showcase_temperature_plane(hour: int) -> np.ndarray:
    """A warm ridge strengthening over the window's north-east corner."""
    longitude = SHOWCASE_GRID.first_longitude + np.arange(SHOWCASE_GRID.width) * SHOWCASE_GRID.longitude_step
    latitude = SHOWCASE_GRID.first_latitude + np.arange(SHOWCASE_GRID.height) * SHOWCASE_GRID.latitude_step
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    values = 26.0 + 0.35 * (lat_grid - 20.0) + 0.2 * hour * np.cos(np.radians(lon_grid - 120.0))
    return QUALITY_TEMPERATURE.quantize(values.ravel())


def _showcase_precipitation_plane(hour: int) -> np.ndarray:
    """A cyclone-shaped rain field drifting north-west across the window."""
    longitude = SHOWCASE_GRID.first_longitude + np.arange(SHOWCASE_GRID.width) * SHOWCASE_GRID.longitude_step
    latitude = SHOWCASE_GRID.first_latitude + np.arange(SHOWCASE_GRID.height) * SHOWCASE_GRID.latitude_step
    lon_grid, lat_grid = np.meshgrid(longitude, latitude)
    center = (126.0 - hour * 0.35, 22.0 + hour * 0.18)
    radius = np.hypot(lon_grid - center[0], lat_grid - center[1])
    values = np.where(radius < 6.0, 24.0 * np.exp(-(radius**2) / 4.0), 0.0)
    return QUALITY_PRECIPITATION.quantize(values.ravel())


def _prepare_showcase_fixture(level: int) -> None:
    """One historical showcase case: a regional (non-wrapping) grid, a single
    variable, and the mutable showcase.json catalog that names it. This is the
    only fixture whose grid does not cover the world, so it is what exercises
    the renderers' out-of-grid clipping."""
    case_root = WEB_FIXTURE_ROOT / "showcase" / "demo-typhoon"
    case_root.mkdir(parents=True, exist_ok=True)
    bundles = []
    for variable_id, builder in (("tmp2m", _showcase_temperature_plane), ("prate", _showcase_precipitation_plane)):
        planes_by_hour = {hour: {variable_id: builder(hour)} for hour in SHOWCASE_HOURS}
        metadata = build_metadata(SHOWCASE_RUN_TIME, SHOWCASE_HOURS, SHOWCASE_GRID, "quality", (variable_id,))
        data = write_v2_bundle(
            case_root / f"{variable_id}.xue",
            metadata,
            SHOWCASE_GRID,
            (variable_id,),
            SHOWCASE_HOURS,
            planes_by_hour,
            level=level,
        )

        poster_payload, poster_grid = encode_poster(planes_by_hour[SHOWCASE_HOURS[0]][variable_id], SHOWCASE_GRID)
        (case_root / f"{variable_id}.poster.bin").write_bytes(poster_payload)
        bundles.append(
            {
                "variable": variable_id,
                "path": f"{variable_id}.xue",
                "byteLength": len(data),
                "crc32": f"{zlib.crc32(data) & 0xFFFFFFFF:08x}",
                "poster": {
                    "path": f"{variable_id}.poster.bin",
                    "width": poster_grid.width,
                    "height": poster_grid.height,
                    "byteLength": len(poster_payload),
                    "crc32": f"{zlib.crc32(poster_payload) & 0xFFFFFFFF:08x}",
                    "metadataJson": json.dumps(
                        build_metadata(SHOWCASE_RUN_TIME, SHOWCASE_HOURS, poster_grid, "quality", (variable_id,))
                    ),
                },
            }
        )
    data_length = sum(bundle["byteLength"] for bundle in bundles)

    manifest = build_bin_manifest(
        SHOWCASE_RUN_TIME,
        bundles=bundles,
        expected_hours=SHOWCASE_HOURS[-1],
        require_core_variables=False,
    )
    manifest_bytes = (json.dumps(manifest, indent=2) + "\n").encode("utf-8")
    (case_root / "manifest.json").write_bytes(manifest_bytes)

    east = SHOWCASE_GRID.first_longitude + (SHOWCASE_GRID.width - 1) * SHOWCASE_GRID.longitude_step
    south = SHOWCASE_GRID.first_latitude + (SHOWCASE_GRID.height - 1) * SHOWCASE_GRID.latitude_step
    catalog = {
        "schemaVersion": 1,
        "generatedAt": "2026-08-30T00:00:00Z",
        "cases": [
            {
                "id": "demo-typhoon",
                "title": {"zh": "演示台风个例", "en": "Demo typhoon case"},
                "summary": {"zh": "端到端测试用的合成个例。", "en": "A synthetic case for end-to-end tests."},
                "modelId": "gfs",
                "model": "GFS",
                "product": "pgrb2.0p25",
                "run": SHOWCASE_RUN_TIME.strftime("%Y%m%d%H"),
                "runTime": iso_z(SHOWCASE_RUN_TIME),
                "forecastHours": SHOWCASE_HOURS[-1],
                "bbox": [SHOWCASE_GRID.first_longitude, south, east, SHOWCASE_GRID.first_latitude],
                "dataBbox": [SHOWCASE_GRID.first_longitude, south, east, SHOWCASE_GRID.first_latitude],
                "grid": {"width": SHOWCASE_GRID.width, "height": SHOWCASE_GRID.height},
                "variables": ["tmp2m", "prate"],
                "defaultVariable": "tmp2m",
                "manifestPath": "showcase/demo-typhoon/manifest.json",
                "manifestCrc32": f"{zlib.crc32(manifest_bytes) & 0xFFFFFFFF:08x}",
                "byteLength": data_length,
                "eventTime": "2024-09-06T00:00:00Z",
                "tags": ["typhoon"],
            }
        ],
    }
    (WEB_FIXTURE_ROOT / "showcase.json").write_text(
        json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    # The case's Item beside its manifest, `showcase/items.json`, the
    # showcase Collection and the root catalog, as `showcase build` writes them.
    stac.write_showcase_documents(WEB_FIXTURE_ROOT, catalog)


if __name__ == "__main__":
    print(prepare_web_fixture())
