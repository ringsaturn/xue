"""ICON's native triangular grid onto a regular latitude/longitude grid.

DWD's open data server writes ICON fields on the model's own grid: GRIB2
grid template 3.101 (an unstructured grid named by number and UUID, no
coordinates in the message), the cell centres published beside the fields
as the ``CLAT`` / ``CLON`` parameters. GDAL reads no such message, so the
fetch maps each field onto the regular grid the source is published on by
taking, for every target point, the nearest cell centre, and writes a
regular latitude/longitude message (template 3.0) carrying the source
message's identification and product sections unchanged. The values ride
in IEEE packing (template 5.4); the fetch repacks the frame to
``grid_simple`` as for any packed feed.

Nearest cell, not an interpolation: the native cells are as fine as the
target grid, and a nearest cell keeps every value one the model wrote (a
cloud cover stays within 0..100, a terrain within the model's own).
"""

from __future__ import annotations

import os
import struct
import tempfile
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..eccodescli import repack_grid_ieee
from ..errors import DownloadError

UNSTRUCTURED_TEMPLATE = 101

# How far around a target point's own bin the nearest cell is looked for,
# in target cells: one row, three columns (a column narrows with the
# cosine of the latitude, a row does not). A point whose nearest cell in
# the window could lie beyond it is searched over every cell instead.
_ROWS = 1
_COLUMNS = 3


@dataclass(frozen=True)
class RegularGrid:
    """A regular latitude/longitude grid by its south-west cell centre and
    one step in both directions, rows from south to north."""

    west: float
    south: float
    step: float
    width: int
    height: int

    def longitudes(self) -> np.ndarray:
        return self.west + self.step * np.arange(self.width, dtype=np.float64)

    def latitudes(self) -> np.ndarray:
        return self.south + self.step * np.arange(self.height, dtype=np.float64)


@dataclass(frozen=True)
class Field:
    """One decoded message on the native grid: the sections a regridded
    message keeps, the grid's UUID and the values in grid order."""

    discipline: int
    shape_of_earth: int
    identification: bytes
    product: bytes
    grid_uuid: str
    values: np.ndarray


def _sections(message: bytes) -> dict[int, bytes]:
    if message[:4] != b"GRIB" or message[7] != 2:
        raise DownloadError("not a GRIB2 message")
    sections: dict[int, bytes] = {0: message[:16]}
    position = 16
    while message[position : position + 4] != b"7777":
        length = struct.unpack_from(">I", message, position)[0]
        number = message[position + 4]
        if length < 5 or number in sections and number != 2:
            # One field per message: a second grid or data section is
            # a multi-field message this module does not split.
            raise DownloadError(f"unexpected GRIB2 section {number} at {position}")
        sections[number] = message[position : position + length]
        position += length
    return sections


def _messages(payload: bytes) -> list[bytes]:
    messages = []
    position = 0
    while position < len(payload):
        if payload[position : position + 4] != b"GRIB":
            raise DownloadError(f"no GRIB message at byte {position}")
        length = struct.unpack_from(">Q", payload, position + 8)[0]
        messages.append(payload[position : position + length])
        position += length
    return messages


def _field(message: bytes) -> Field:
    sections = _sections(message)
    grid, representation, data = sections[3], sections[5], sections[7]
    template = struct.unpack_from(">H", grid, 12)[0]
    if template != UNSTRUCTURED_TEMPLATE:
        raise DownloadError(f"grid template 3.{template} is not ICON's unstructured grid")
    count = struct.unpack_from(">I", grid, 6)[0]
    if struct.unpack_from(">H", representation, 9)[0] != 4:
        raise DownloadError("the field was not repacked to IEEE")
    dtype = {1: ">f4", 2: ">f8"}.get(representation[11])
    if dtype is None or 6 not in sections or sections[6][5] != 255:
        raise DownloadError("an IEEE field with a bitmap or of an unknown precision")
    values = np.frombuffer(data, dtype=dtype, count=count, offset=5).astype(np.float64)
    return Field(
        discipline=message[6],
        shape_of_earth=grid[14],
        identification=sections[1],
        product=sections[4],
        grid_uuid=grid[19:35].hex(),
        values=values,
    )


def decode_fields(payload: bytes, workdir: Path) -> list[Field]:
    """The fields of ``payload`` (native-grid GRIB2 messages, any packing
    eccodes reads) in message order, decoded through an IEEE repack."""
    workdir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=workdir, prefix=".icon-") as scratch:
        packed = Path(scratch) / "native.grib2"
        ieee = Path(scratch) / "native.ieee.grib2"
        packed.write_bytes(payload)
        repack_grid_ieee(packed, ieee)
        return [_field(message) for message in _messages(ieee.read_bytes())]


def _nearest(latitudes: np.ndarray, longitudes: np.ndarray, grid: RegularGrid) -> np.ndarray:
    """For every point of ``grid`` (rows south to north, columns west to
    east, flattened), the index of the nearest cell centre, by the local
    equirectangular distance at the point's latitude."""
    longitudes = (longitudes + 180.0) % 360.0 - 180.0
    pad_rows, pad_columns = _ROWS, _COLUMNS
    rows = grid.height + 2 * pad_rows
    columns = grid.width + 2 * pad_columns
    # Bin every cell to the target point it is nearest along each axis,
    # in a bin grid padded by the search window: a cell just outside the
    # target grid can still be an edge point's nearest.
    row = np.rint((latitudes - grid.south) / grid.step).astype(np.int64) + pad_rows
    column = np.rint((longitudes - grid.west) / grid.step).astype(np.int64) + pad_columns
    inside = (row >= 0) & (row < rows) & (column >= 0) & (column < columns)
    cells = np.flatnonzero(inside)
    bins = row[cells] * columns + column[cells]
    order = np.argsort(bins, kind="stable")
    cells, bins = cells[order], bins[order]
    counts = np.bincount(bins, minlength=rows * columns)
    starts = np.concatenate(([0], np.cumsum(counts)[:-1]))
    depth = int(counts.max(initial=0))
    table = np.full((rows * columns, max(depth, 1)), -1, dtype=np.int64)
    table[bins, np.arange(bins.size) - starts[bins]] = cells

    target_rows, target_columns = np.divmod(np.arange(grid.width * grid.height), grid.width)
    target_latitude = grid.south + grid.step * target_rows
    target_longitude = grid.west + grid.step * target_columns
    scale = np.cos(np.radians(target_latitude))
    best = np.full(target_rows.size, -1, dtype=np.int64)
    best_distance = np.full(target_rows.size, np.inf)
    for row_offset in range(-pad_rows, pad_rows + 1):
        for column_offset in range(-pad_columns, pad_columns + 1):
            candidates_bin = (
                (target_rows + pad_rows + row_offset) * columns + target_columns + pad_columns + column_offset
            )
            for slot in range(depth):
                candidate = table[candidates_bin, slot]
                valid = candidate >= 0
                safe = np.where(valid, candidate, 0)
                distance = np.where(
                    valid,
                    (latitudes[safe] - target_latitude) ** 2 + ((longitudes[safe] - target_longitude) * scale) ** 2,
                    np.inf,
                )
                closer = distance < best_distance
                best[closer] = candidate[closer]
                best_distance[closer] = distance[closer]
    # A cell outside the window is at least this far: half a bin past the
    # window's edge along either axis.
    bound = grid.step * np.minimum(pad_rows + 0.5, (pad_columns + 0.5) * scale)
    unresolved = np.flatnonzero(best_distance > bound**2)
    for start in range(0, unresolved.size, 32):
        points = unresolved[start : start + 32]
        distance = (latitudes[None, :] - target_latitude[points, None]) ** 2 + (
            (longitudes[None, :] - target_longitude[points, None]) * scale[points, None]
        ) ** 2
        best[points] = np.argmin(distance, axis=1)
    return best


_INDEX_LOCK = threading.Lock()
_INDEXES: dict[tuple[str, RegularGrid], np.ndarray] = {}


def nearest_index(
    grid_uuid: str, grid: RegularGrid, workdir: Path, coordinates: Callable[[], tuple[Field, Field]]
) -> np.ndarray:
    """The nearest-cell index of ``grid`` on the native grid ``grid_uuid``,
    built once from the cell centres ``coordinates`` returns (the ``CLAT``
    and ``CLON`` fields) and kept beside the run's raw files, since a grid
    named by a UUID never changes."""
    key = (grid_uuid, grid)
    with _INDEX_LOCK:
        index = _INDEXES.get(key)
        if index is not None:
            return index
        path = workdir / f".icon-nearest-{grid_uuid}-{grid.width}x{grid.height}.npy"
        try:
            index = np.load(path)
        except OSError, ValueError:
            index = None
        if index is None or index.shape != (grid.width * grid.height,):
            latitude, longitude = coordinates()
            for field in (latitude, longitude):
                if field.grid_uuid != grid_uuid:
                    raise DownloadError(
                        f"the cell centres are on grid {field.grid_uuid}, the fields on grid {grid_uuid}"
                    )
            index = _nearest(latitude.values, longitude.values, grid).astype(np.int32)
            workdir.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=workdir, prefix=".icon-", suffix=".npy", delete=False) as handle:
                np.save(handle, index)
            os.replace(handle.name, path)
        _INDEXES[key] = index
        return index


def _micro_degrees(value: float) -> bytes:
    # GRIB2 signed integers are sign and magnitude, not two's complement.
    magnitude = round(abs(value) * 1_000_000)
    return struct.pack(">I", magnitude | (0x80000000 if value < 0 else 0))


def _grid_section(grid: RegularGrid, shape_of_earth: int) -> bytes:
    east = grid.west + grid.step * (grid.width - 1)
    north = grid.south + grid.step * (grid.height - 1)
    body = b"".join(
        (
            struct.pack(">BIBBH", 0, grid.width * grid.height, 0, 0, 0),
            # The shape of the earth, its radius and axes left missing.
            struct.pack(">B", shape_of_earth),
            b"\xff" + b"\xff" * 4 + b"\xff" + b"\xff" * 4 + b"\xff" + b"\xff" * 4,
            struct.pack(">II", grid.width, grid.height),
            # No basic angle: micro-degrees.
            struct.pack(">I", 0),
            b"\xff" * 4,
            _micro_degrees(grid.south),
            _micro_degrees(grid.west % 360.0),
            # Both increments given.
            struct.pack(">B", 0x30),
            _micro_degrees(north),
            _micro_degrees(east % 360.0),
            _micro_degrees(grid.step),
            _micro_degrees(grid.step),
            # Columns west to east, rows south to north.
            struct.pack(">B", 0x40),
        )
    )
    return struct.pack(">IB", 5 + len(body), 3) + body


def regular_message(field: Field, index: np.ndarray, grid: RegularGrid) -> bytes:
    """``field`` on ``grid`` (``index`` its nearest-cell index there) as one
    GRIB2 message: the field's identification and product sections, a
    regular latitude/longitude grid section and IEEE 32-bit values."""
    count = grid.width * grid.height
    values = field.values[index].astype(">f4").tobytes()
    body = b"".join(
        (
            field.identification,
            _grid_section(grid, field.shape_of_earth),
            field.product,
            struct.pack(">IBIHB", 12, 5, count, 4, 1),
            struct.pack(">IBB", 6, 6, 255),
            struct.pack(">IB", 5 + len(values), 7),
            values,
            b"7777",
        )
    )
    return b"GRIB\x00\x00" + bytes((field.discipline, 2)) + struct.pack(">Q", 16 + len(body)) + body
