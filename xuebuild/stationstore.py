"""The station store (``docs/zarr-profile.md``, "Station store"): arrays
whose first dimension is a list of stations, cut so that one station of one
array is one inner chunk.

The shard, its index and the codecs are the grid stores' own
(:mod:`xuebuild.zarrstore`); only the dimensions, the chunking and the
attributes differ. The reader here is NumPy-only, as ``zarrstore``'s is, so
the tests read back without zarr-python.
"""

from __future__ import annotations

import json
import math
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from . import zarrstore, zstdcli
from .common import crc32_hex
from .errors import XueError

STATION_VERSION = 1
"""The ``xue_station`` block's ``version``."""

STATION_DIMENSION = "station"
DATA_TYPES = {"uint8": np.dtype("u1"), "int16": np.dtype("<i2")}
COORDINATE_TYPES = {"int16": np.dtype("<i2"), "float32": np.dtype("<f4"), "float64": np.dtype("<f8")}


class StationStoreError(XueError):
    """A station store that cannot be written or does not read back."""


@dataclass
class StationArray:
    """One data array: ``values`` is ``[station, *dimensions]``."""

    values: np.ndarray
    dimensions: tuple[str, ...]
    fill_value: int
    attributes: dict[str, Any] = field(default_factory=dict)


@dataclass
class Coordinate:
    """One one-dimensional side array, along ``dimension``."""

    values: np.ndarray
    dimension: str
    attributes: dict[str, Any] = field(default_factory=dict)


def _type_name(dtype: np.dtype, types: dict[str, np.dtype], name: str) -> str:
    for type_name, known in types.items():
        if known == dtype.newbyteorder("<"):
            return type_name
    raise StationStoreError(f"{name}: {dtype} is not one of {', '.join(types)}")


def _shard_path(zarr_dir: Path, name: str, rank: int) -> Path:
    return zarr_dir / name / "c" / Path(*["0"] * rank)


def _array_metadata(name: str, array: StationArray) -> dict[str, Any]:
    shape = list(array.values.shape)
    return {
        "zarr_format": 3,
        "node_type": "array",
        "shape": shape,
        "data_type": _type_name(array.values.dtype, DATA_TYPES, name),
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": shape}},
        "chunk_key_encoding": {"name": "default"},
        "fill_value": array.fill_value,
        "codecs": [
            {
                "name": "sharding_indexed",
                "configuration": {
                    "chunk_shape": [1, *shape[1:]],
                    "codecs": [zarrstore._CODEC_BYTES_LITTLE, zarrstore._CODEC_ZSTD],
                    "index_codecs": [zarrstore._CODEC_BYTES_LITTLE, zarrstore._CODEC_CRC32C],
                    "index_location": "end",
                },
            }
        ],
        "attributes": array.attributes,
        "dimension_names": [STATION_DIMENSION, *array.dimensions],
    }


def write_station_store(
    zarr_dir: Path,
    *,
    block: dict[str, Any],
    stations: list[str],
    arrays: dict[str, StationArray],
    coordinates: dict[str, Coordinate],
) -> dict[str, Any]:
    """Write a station store, ``zarr_dir`` replaced whole. ``block`` is what
    the product says of the store in ``xue_station``, beside the ``version``
    and the ``stations`` this writes. Returns the store's descriptor: its
    path, byte length and the CRC-32 of its group document."""
    if not stations or len(set(stations)) != len(stations):
        raise StationStoreError("stations must be a non-empty list of distinct ids")
    lengths: dict[str, int] = {STATION_DIMENSION: len(stations)}
    for name, array in arrays.items():
        dimensions = (STATION_DIMENSION, *array.dimensions)
        if array.values.ndim != len(dimensions):
            raise StationStoreError(f"{name}: one dimension name per axis")
        for dimension, length in zip(dimensions, array.values.shape, strict=True):
            if lengths.setdefault(dimension, length) != length:
                raise StationStoreError(f"{name}: {dimension} is {length} long, elsewhere {lengths[dimension]}")
    for name, coordinate in coordinates.items():
        if coordinate.values.shape != (lengths.get(coordinate.dimension),):
            raise StationStoreError(f"{name}: not one value per {coordinate.dimension}")

    if zarr_dir.exists():
        shutil.rmtree(zarr_dir)
    zarr_dir.mkdir(parents=True)
    metadata: dict[str, Any] = {}
    for name, array in arrays.items():
        document = _array_metadata(name, array)
        shard = zarrstore._ShardWriter(_shard_path(zarr_dir, name, array.values.ndim), len(stations), "end")
        for row in range(len(stations)):
            shard.extend([zarrstore._compress_block(np.ascontiguousarray(array.values[row : row + 1]))])
        shard.close()
        zarrstore._write(zarr_dir / name / "zarr.json", zarrstore._dump_json(document))
        metadata[name] = document
    for name, coordinate in coordinates.items():
        data_type = _type_name(coordinate.values.dtype, COORDINATE_TYPES, name)
        document = zarrstore._coordinate_metadata(
            len(coordinate.values), data_type, 0, coordinate.attributes, coordinate.dimension
        )
        zarrstore._write(zarr_dir / name / "zarr.json", zarrstore._dump_json(document))
        zarrstore._write(
            zarr_dir / name / "c" / "0", coordinate.values.astype(COORDINATE_TYPES[data_type], copy=False).tobytes()
        )
        metadata[name] = document
    root = zarrstore._dump_json(
        {
            "zarr_format": 3,
            "node_type": "group",
            "attributes": {"xue_station": {"version": STATION_VERSION, **block, "stations": stations}},
            "consolidated_metadata": {"kind": "inline", "must_understand": False, "metadata": metadata},
        }
    )
    zarrstore._write(zarr_dir / "zarr.json", root)
    return {"path": zarr_dir.name, "byteLength": zarrstore.store_byte_length(zarr_dir), "crc32": crc32_hex(root)}


# -- reading (NumPy only) -------------------------------------------------------


def read_group(zarr_dir: Path) -> dict[str, Any]:
    """The store's ``xue_station`` block, checked."""
    group = json.loads((zarr_dir / "zarr.json").read_text(encoding="utf-8"))
    attributes = group.get("attributes") or {}
    block = attributes.get("xue_station")
    others = ("xue", "xue_bundles", "xue_polar", "xue_network", "xue_columns")
    if group.get("node_type") != "group" or not isinstance(block, dict) or any(key in attributes for key in others):
        raise StationStoreError(f"{zarr_dir} is not a station store (exactly one xue_station block)")
    if block.get("version") != STATION_VERSION:
        raise StationStoreError(f"{zarr_dir}: station store version {block.get('version')!r} is not {STATION_VERSION}")
    return block


def read_station(zarr_dir: Path, name: str, station: str) -> np.ndarray:
    """One station of one data array, through the shard index."""
    stations = read_group(zarr_dir)["stations"]
    if station not in stations:
        raise StationStoreError(f"{zarr_dir}: no station {station}")
    array = json.loads((zarr_dir / name / "zarr.json").read_text(encoding="utf-8"))
    shape = array["shape"]
    configuration = array["codecs"][0]["configuration"]
    if array["dimension_names"][0] != STATION_DIMENSION or shape[0] != len(stations):
        raise StationStoreError(f"{zarr_dir}: {name} is not one row per station")
    if configuration["chunk_shape"] != [1, *shape[1:]]:
        raise StationStoreError(f"{zarr_dir}: the inner chunk of {name} must be one station")
    dtype = DATA_TYPES[array["data_type"]]
    shard = _shard_path(zarr_dir, name, len(shape)).read_bytes()
    pairs = zarrstore._parse_index(zarrstore.shard_index_bytes(shard, shape[0], "end"), shape[0])
    offset, nbytes = pairs[stations.index(station)]
    if offset == zarrstore._EMPTY_ENTRY:
        return np.full(shape[1:], array["fill_value"], dtype=dtype)
    raw = zstdcli.decompress(shard[offset : offset + nbytes], expected_length=math.prod(shape[1:]) * dtype.itemsize)
    return np.frombuffer(raw, dtype=dtype).reshape(shape[1:])
