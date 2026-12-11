"""The Zarr v3 store written from a bundle's codes.

What is pinned is that a NumPy-only read-back of every frame equals the
codes the store was written from, in both codec chains and with the shard
index at either end, on an axis that changes step and a grid no tile
divides; and — when zarr-python and xarray are installed — that a generic
Zarr client reads the same codes and dequantizes the linear codebook to
physical values on its own.
"""

from __future__ import annotations

import itertools
import json
import math
import shutil
import unittest
import warnings
from datetime import UTC, datetime
from pathlib import Path

import numpy as np

from tests._support import ClassTempRoot, requires_native
from xuebuild import binconvert, binformat, columnbuild, zarrcodec, zarrstore, zstdcli
from xuebuild.discover import published_bundle_ids
from xuebuild.errors import BundleError, ManifestError
from xuebuild.grid import GridInfo
from xuebuild.manifest import validate_bin_manifest
from xuebuild.metadata import build_metadata
from xuebuild.quantize import SERIES_CODEBOOK_TABLE, SERIES_CODEBOOKS, codebook_from_metadata
from xuebuild.sources import COLUMN_STORE_SOURCES, SOURCES, source_spec

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
FIXTURE_GRIB = REPOSITORY_ROOT / "tests" / "fixtures" / "gfs.2026081406.f000.crop.grib2"

# The same miniature GFS-shaped axis the golden fixture uses: thirteen hourly
# frames, then eight three-hourly ones. The store's regular six-frame grid
# ([0-5], [6-11], [12-17], [18-20]) pads its last time chunk.
MIXED_HOURS = list(range(13)) + list(range(15, 37, 3))
# A grid no tile divides: 17 x 9 cells in 5 x 4 tiles leaves a two-column
# last tile column and a one-row last tile row.
GRID = GridInfo(
    width=17,
    height=9,
    first_longitude=-180.0,
    first_latitude=90.0,
    longitude_step=21.0,
    latitude_step=-20.0,
)
TILE = (5, 4)
PAIR = ("tmp2m", "prate")
PREDICTORS = {1: "previous", 2: "raw"}


def plane(hour: int, variable_id: int) -> np.ndarray:
    points = GRID.width * GRID.height
    codes = ((np.arange(points, dtype=np.uint32) * (3 + variable_id) + hour * 7) % 251).astype(np.uint8)
    if variable_id == 1:
        # A nodata cell, so the CF fill value has something to mask.
        codes[0] = 255
    return codes


def codes_source(names: tuple[str, ...]) -> zarrstore.CodesSource:
    """A bundle's codes as a build holds them: ``plane(hour, n)`` for the
    n-th variable, a PREVIOUS and then a RAW one (the wind layout)."""
    metadata = build_metadata(datetime(2026, 8, 14, 6, tzinfo=UTC), MIXED_HOURS, GRID, "quality", names)
    planes = {name: [plane(hour, index) for hour in MIXED_HOURS] for index, name in enumerate(names, start=1)}
    predictors = {name: PREDICTORS[index] for index, name in enumerate(names, start=1)}
    return zarrstore.CodesSource(metadata, planes, predictors, TILE)


def expected_codes(numeric_id: int) -> np.ndarray:
    """The n-th variable's codes over the whole axis, ``(frames, rows, columns)``."""
    return np.stack([plane(hour, numeric_id).reshape(GRID.height, GRID.width) for hour in MIXED_HOURS])


def read_back(store: Path, name: str, frame_count: int) -> np.ndarray:
    return np.stack([zarrstore.read_plane(store, name, frame) for frame in range(frame_count)])


class Crc32cTests(unittest.TestCase):
    def test_reference_vector(self) -> None:
        self.assertEqual(zarrstore.crc32c(b"123456789"), 0xE3069283)
        self.assertEqual(zarrstore.crc32c(b""), 0)


class StoreTests(ClassTempRoot, unittest.TestCase):
    """One two-variable bundle (a PREVIOUS and a RAW variable, the wind
    layout) written four ways, plus a single-variable one."""

    root_prefix = "xue-zarr-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.source = codes_source(PAIR)
        cls.stores: dict[tuple[bool, str], zarrstore.ExportReport] = {}
        for delta in (False, True):
            for location in zarrstore.INDEX_LOCATIONS:
                cls.stores[delta, location] = zarrstore.write_store(
                    cls.source,
                    cls.root / f"pair-{int(delta)}-{location}.zarr",
                    delta=delta,
                    index_location=location,
                )
        cls.single_store = zarrstore.write_store(codes_source(("tmp2m",)), cls.root / "single.zarr")

    def test_default_index_location_is_the_suffix_range_one(self) -> None:
        self.assertEqual(zarrstore.DEFAULT_INDEX_LOCATION, "end")
        self.assertEqual(self.single_store.index_location, "end")

    def test_read_back_equals_the_codes(self) -> None:
        for (delta, location), report in self.stores.items():
            for numeric_id, name in enumerate(PAIR, start=1):
                with self.subTest(delta=delta, index_location=location, variable=name):
                    np.testing.assert_array_equal(
                        read_back(report.path, name, len(MIXED_HOURS)), expected_codes(numeric_id)
                    )
        np.testing.assert_array_equal(read_back(self.single_store.path, "tmp2m", len(MIXED_HOURS)), expected_codes(1))

    def test_chunks_come_back_trimmed(self) -> None:
        store = self.stores[True, "end"].path
        geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(store / "tmp2m" / "zarr.json"))
        # One shard per array: the axis of 21 frames rounded up to four
        # time chunks of six, over the whole grid of whole tiles.
        self.assertEqual(geometry.shard_shape, (24, 12, 20))
        self.assertEqual(geometry.inner_shape, (6, 4, 5))
        self.assertEqual((geometry.tile_rows, geometry.tile_columns, geometry.time_chunks), (3, 4, 4))
        self.assertEqual((geometry.shard_count, geometry.chunks_per_shard, geometry.shard_of(3)), (1, 48, (0, 36)))
        # The south-east tile is clipped on both sides; the last time chunk
        # holds three of its six frames.
        last_tile = geometry.tile_count - 1
        self.assertEqual(zarrstore.read_array_chunk(store, "tmp2m", 0, last_tile).shape, (6, 1, 2))
        self.assertEqual(zarrstore.read_array_chunk(store, "tmp2m", 3, 0).shape, (3, 4, 5))
        expected = expected_codes(1)
        np.testing.assert_array_equal(zarrstore.read_array_chunk(store, "tmp2m", 3, 0), expected[18:21, 0:4, 0:5])
        with self.assertRaises(BundleError):
            zarrstore.read_array_chunk(store, "tmp2m", 4, 0)
        with self.assertRaises(BundleError):
            zarrstore.read_plane(store, "tmp2m", len(MIXED_HOURS))

    def test_every_inner_chunk_of_the_axis_is_written(self) -> None:
        for (delta, location), report in self.stores.items():
            with self.subTest(delta=delta, index_location=location):
                self.assertEqual(report.chunk_count, 2 * 4 * 12)

    def test_store_layout(self) -> None:
        for (delta, location), report in self.stores.items():
            with self.subTest(delta=delta, index_location=location):
                store = report.path
                root = zarrstore.read_json(store / "zarr.json")
                self.assertEqual(root["node_type"], "group")
                self.assertEqual(root["attributes"]["xue"], self.source.metadata)
                self.assertEqual(root["attributes"]["xue_profile"], 1)
                self.assertEqual(report.crc32, f"{binformat.crc32_plane((store / 'zarr.json').read_bytes()):08x}")
                self.assertEqual(report.byte_length, zarrstore.store_byte_length(store))
                self.assertEqual(sorted(report.arrays), ["latitude", "longitude", "prate", "time", "tmp2m"])
                # Every array document is repeated inline in the group's, so
                # a client that cannot list the store (plain HTTP) still
                # finds the arrays; and the group's CRC covers them all.
                consolidated = root["consolidated_metadata"]
                self.assertEqual((consolidated["kind"], consolidated["must_understand"]), ("inline", False))
                self.assertEqual(sorted(consolidated["metadata"]), sorted(report.arrays))
                for name in report.arrays:
                    self.assertEqual(consolidated["metadata"][name], zarrstore.read_json(store / name / "zarr.json"))
                for name, predictor in (("tmp2m", "previous"), ("prate", "raw")):
                    array = zarrstore.read_json(store / name / "zarr.json")
                    variable = next(v for v in self.source.metadata["variables"] if v["id"] == name)
                    self.assertEqual(array["shape"], [21, 9, 17])
                    self.assertEqual(array["data_type"], "uint8")
                    self.assertEqual(array["chunk_grid"]["configuration"]["chunk_shape"], [24, 12, 20])
                    self.assertEqual(array["chunk_key_encoding"], {"name": "default"})
                    self.assertEqual(array["fill_value"], variable["quantization"]["nodataCode"])
                    self.assertEqual(array["dimension_names"], ["time", "latitude", "longitude"])
                    sharding = array["codecs"][0]
                    self.assertEqual(sharding["name"], "sharding_indexed")
                    self.assertEqual(sharding["configuration"]["chunk_shape"], [6, 4, 5])
                    self.assertEqual(sharding["configuration"]["index_location"], location)
                    self.assertEqual(
                        [codec["name"] for codec in sharding["configuration"]["index_codecs"]], ["bytes", "crc32c"]
                    )
                    chain = [codec["name"] for codec in sharding["configuration"]["codecs"]]
                    self.assertEqual(
                        chain, (["xue.delta"] if delta and predictor == "previous" else []) + ["bytes", "zstd"]
                    )
                    self.assertEqual(
                        sharding["configuration"]["codecs"][-1]["configuration"], {"level": 15, "checksum": True}
                    )
                    attributes = array["attributes"]
                    self.assertEqual(attributes["xue"], {"variable": variable, "predictor": predictor})
                    self.assertEqual(attributes["_FillValue"], variable["quantization"]["nodataCode"])
                    if name == "tmp2m":
                        self.assertEqual(attributes["scale_factor"], 0.5)
                        self.assertEqual(attributes["add_offset"], -60.0)
                    else:
                        self.assertNotIn("scale_factor", attributes)
                        self.assertNotIn("add_offset", attributes)
                    # One object per array, whatever the axis: `c/0/0/0`.
                    self.assertEqual(
                        [p.as_posix() for p in (store / name / "c").rglob("*") if p.is_file()],
                        [f"{store / name}/c/0/0/0"],
                    )
                    self.assertNotIn("xue_index", root["attributes"])
                    self.assertFalse((store / "index.bin").exists())
                time_axis = zarrstore.read_json(store / "time" / "zarr.json")
                self.assertEqual(time_axis["attributes"]["units"], "seconds since 2026-08-14T06:00:00Z")
                np.testing.assert_array_equal(
                    np.frombuffer((store / "time" / "c" / "0").read_bytes(), dtype="<i4"),
                    np.array(MIXED_HOURS) * 3600,
                )
                np.testing.assert_array_equal(
                    np.frombuffer((store / "latitude" / "c" / "0").read_bytes(), dtype="<f8"),
                    90.0 - 20.0 * np.arange(9),
                )

    def test_the_shard_index_names_every_chunk_of_the_padded_axis(self) -> None:
        """The index covers the shard's whole shape — four time chunks of
        twelve tiles — and the time chunk past the axis is stored at the
        fill value; a time chunk is one contiguous run of the object."""
        report = self.stores[False, "end"]
        store = report.path
        geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(store / "prate" / "zarr.json"))
        shard = (store / "prate" / "c" / "0" / "0" / "0").read_bytes()
        entries = zarrstore._shard_index(shard, geometry.chunks_per_shard, "end")
        self.assertEqual(len(entries), 48)
        offsets = [offset for offset, _ in entries]
        self.assertEqual(offsets, sorted(offsets))
        self.assertEqual(offsets[0], 0)
        for (offset, length), (next_offset, _) in zip(entries, entries[1:]):
            self.assertEqual(offset + length, next_offset)
        # Tile 1 of the last time chunk (frames 18–20) reads trimmed to
        # three frames; nothing past the axis is readable.
        self.assertEqual(zarrstore.read_array_chunk(store, "prate", 3, 1).shape, (3, 4, 5))
        with self.assertRaises(BundleError):
            zarrstore.read_array_chunk(store, "prate", 4, 0)

    def test_a_store_cut_one_shard_per_time_chunk_still_reads(self) -> None:
        """The reader takes the shard's frame count from the array's chunk
        shape: a store written one shard per time chunk — the profile's
        earlier form, still on the bucket — reads the same codes."""
        report = self.stores[True, "start"]
        store = self.root / "per-chunk.zarr"
        shutil.copytree(report.path, store)
        for name in ("tmp2m", "prate"):
            geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(store / name / "zarr.json"))
            shard = (store / name / "c" / "0" / "0" / "0").read_bytes()
            entries = zarrstore._shard_index(shard, geometry.chunks_per_shard, "start")
            (store / name / "c" / "0" / "0" / "0").unlink()
            for time_chunk in range(geometry.time_chunks_per_shard):
                payloads = [shard[o : o + n] for o, n in entries[time_chunk * 12 : (time_chunk + 1) * 12]]
                (store / name / "c" / str(time_chunk) / "0").mkdir(parents=True, exist_ok=True)
                (store / name / "c" / str(time_chunk) / "0" / "0").write_bytes(zarrstore._pack_shard(payloads, "start"))
            metadata = zarrstore.read_json(store / name / "zarr.json")
            metadata["chunk_grid"]["configuration"]["chunk_shape"] = [6, 12, 20]
            (store / name / "zarr.json").write_bytes(zarrstore._dump_json(metadata))
            geometry = zarrstore.ArrayGeometry.from_metadata(metadata)
            self.assertEqual((geometry.shard_frames, geometry.shard_count, geometry.chunks_per_shard), (6, 4, 12))
        for numeric_id, name in enumerate(PAIR, start=1):
            np.testing.assert_array_equal(read_back(store, name, len(MIXED_HOURS)), expected_codes(numeric_id))
        broken = zarrstore.read_json(store / "prate" / "zarr.json")
        broken["chunk_grid"]["configuration"]["chunk_shape"] = [9, 12, 20]
        with self.assertRaises(BundleError):
            zarrstore.ArrayGeometry.from_metadata(broken)

    def test_shards_that_are_bands_of_rows_still_read(self) -> None:
        """The reader takes the band from the array's chunk shape: three tile
        rows in bands of two are two shards, the second half past the grid,
        whose entries there name no chunk."""
        report = self.stores[True, "end"]
        store = self.root / "bands.zarr"
        shutil.copytree(report.path, store)
        for name in ("tmp2m", "prate"):
            metadata = zarrstore.read_json(store / name / "zarr.json")
            whole = zarrstore.ArrayGeometry.from_metadata(metadata)
            shard = (store / name / "c" / "0" / "0" / "0").read_bytes()
            entries = zarrstore._shard_index(shard, whole.chunks_per_shard, "end")
            metadata["chunk_grid"]["configuration"]["chunk_shape"] = [24, 8, 20]
            (store / name / "zarr.json").write_bytes(zarrstore._dump_json(metadata))
            geometry = zarrstore.ArrayGeometry.from_metadata(metadata)
            self.assertEqual((geometry.shard_bands, geometry.shard_count, geometry.chunks_per_shard), (2, 2, 32))
            self.assertEqual(geometry.shard_shape, (24, 8, 20))
            self.assertEqual(geometry.shard_of(3, 9), (1, 25))
            self.assertEqual([geometry.shard_path(shard) for shard in range(2)], ["c/0/0/0", "c/0/1/0"])
            for band in range(2):
                payloads, index = b"", b""
                for time_chunk in range(4):
                    for tile in range(band * 8, (band + 1) * 8):
                        if tile >= whole.tile_count:
                            index += zarrstore._INDEX_ENTRY.pack(2**64 - 1, 2**64 - 1)
                            continue
                        offset, length = entries[time_chunk * whole.tile_count + tile]
                        index += zarrstore._INDEX_ENTRY.pack(len(payloads), length)
                        payloads += shard[offset : offset + length]
                path = store / name / geometry.shard_path(band)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(payloads + index + zarrstore._INDEX_CHECKSUM.pack(zarrstore.crc32c(index)))
        for numeric_id, name in enumerate(PAIR, start=1):
            np.testing.assert_array_equal(read_back(store, name, len(MIXED_HOURS)), expected_codes(numeric_id))
            np.testing.assert_array_equal(np.stack(zarrstore.read_frames(store, name)), expected_codes(numeric_id))
        for chunk_shape in ([24, 6, 20], [24, 16, 20], [24, 8, 15]):
            broken = zarrstore.read_json(store / "prate" / "zarr.json")
            broken["chunk_grid"]["configuration"]["chunk_shape"] = chunk_shape
            with self.subTest(chunk_shape=chunk_shape), self.assertRaises(BundleError):
                zarrstore.ArrayGeometry.from_metadata(broken)

    def test_the_shard_index_is_verified(self) -> None:
        report = self.stores[False, "end"]
        store = self.root / "corrupt.zarr"
        shutil.copytree(report.path, store)
        shard = store / "prate" / "c" / "0" / "0" / "0"
        data = bytearray(shard.read_bytes())
        data[-1] ^= 0xFF
        shard.write_bytes(bytes(data))
        with self.assertRaises(BundleError):
            zarrstore.read_array_chunk(store, "prate", 0, 0)

    def test_the_manifest_descriptor(self) -> None:
        report = self.single_store
        descriptor = report.descriptor(self.root)
        self.assertEqual(descriptor, {"path": "single.zarr", "byteLength": report.byte_length, "crc32": report.crc32})

    def test_a_write_replaces_a_stale_store(self) -> None:
        store = self.root / "stale.zarr"
        store.mkdir()
        (store / "leftover").write_text("x")
        zarrstore.write_store(codes_source(("tmp2m",)), store)
        self.assertFalse((store / "leftover").exists())
        self.assertTrue((store / "tmp2m" / "zarr.json").is_file())


class SeriesStoreTests(ClassTempRoot, unittest.TestCase):
    """The series store: the same codes cut one inner chunk per 8 x 8 block
    over the whole axis, so a cell's series is one chunk where the map store
    costs one per time chunk."""

    root_prefix = "xue-zarr-series-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.source = codes_source(PAIR)
        cls.delta = zarrstore.write_store(cls.source, cls.root / "pair.series.zarr", delta=True, series=True)
        cls.plain = zarrstore.write_store(cls.source, cls.root / "plain.series.zarr", series=True)

    def test_read_back_equals_the_codes(self) -> None:
        for report in (self.delta, self.plain):
            for numeric_id, name in enumerate(PAIR, start=1):
                with self.subTest(store=report.path.name, variable=name):
                    np.testing.assert_array_equal(
                        read_back(report.path, name, len(MIXED_HOURS)), expected_codes(numeric_id)
                    )

    def test_one_chunk_per_block_over_the_whole_axis(self) -> None:
        geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(self.delta.path / "tmp2m" / "zarr.json"))
        self.assertEqual(geometry.inner_shape, (len(MIXED_HOURS), 8, 8))
        self.assertEqual((geometry.time_chunks, geometry.shard_frames), (1, len(MIXED_HOURS)))
        # 17 x 9 cells in 8 x 8 blocks: three columns, two rows, each last clipped.
        self.assertEqual((geometry.tile_columns, geometry.tile_rows, geometry.tile_count), (3, 2, 6))
        self.assertEqual(geometry.shard_index_bytes, 16 * 6 + 4)
        # A cell's whole series is one inner chunk, at the block's full shape.
        tile = (4 // 8) * geometry.tile_columns + 4 // 8
        row, column = geometry.tile_origin(tile)
        block = zarrstore.read_array_chunk(self.delta.path, "tmp2m", 0, tile)
        self.assertEqual(block.shape, (len(MIXED_HOURS), 8, 8))
        np.testing.assert_array_equal(block[:, 4 - row, 4 - column], expected_codes(1)[:, 4, 4])

    def test_a_series_array_over_the_bound_is_cut_into_bands_of_rows(self) -> None:
        """Two block rows bounded to one per shard: a shard per band under
        `c/0/<band>/0`, the same codes, and the same inner chunks as the one
        shard holds."""
        row_codes = len(MIXED_HOURS) * 8 * 24
        whole = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(self.delta.path / "tmp2m" / "zarr.json"))
        for location in zarrstore.INDEX_LOCATIONS:
            report = zarrstore.write_store(
                self.source,
                self.root / f"bands-{location}.series.zarr",
                delta=True,
                series=True,
                index_location=location,
                shard_codes=row_codes,
            )
            self.assertEqual(report.byte_length, zarrstore.store_byte_length(report.path))
            self.assertEqual(report.chunk_count, self.delta.chunk_count)
            for numeric_id, name in enumerate(PAIR, start=1):
                with self.subTest(index_location=location, variable=name):
                    geometry = zarrstore.ArrayGeometry.from_metadata(
                        zarrstore.read_json(report.path / name / "zarr.json")
                    )
                    self.assertEqual(geometry.shard_shape, (len(MIXED_HOURS), 8, 24))
                    objects = sorted(
                        path.relative_to(report.path / name).as_posix()
                        for path in (report.path / name / "c").rglob("*")
                        if path.is_file()
                    )
                    self.assertEqual(objects, ["c/0/0/0", "c/0/1/0"])
                    np.testing.assert_array_equal(
                        read_back(report.path, name, len(MIXED_HOURS)), expected_codes(numeric_id)
                    )
                    for tile in range(whole.tile_count):
                        np.testing.assert_array_equal(
                            zarrstore.read_array_chunk(report.path, name, 0, tile),
                            zarrstore.read_array_chunk(self.delta.path, name, 0, tile),
                        )
        # At the bound, and not one code under it, the array is one shard.
        self.assertEqual(zarrstore.series_band_rows(len(MIXED_HOURS), 9, 17, (8, 8), 2 * row_codes), 2)
        self.assertEqual(zarrstore.series_band_rows(len(MIXED_HOURS), 9, 17, (8, 8), 2 * row_codes - 1), 1)

    def test_a_band_past_the_grid_names_chunks_never_written(self) -> None:
        """Five block rows in bands of three: the second band's last row of
        blocks is off the grid, and its index entries say so."""
        report = zarrstore.write_store(
            self.source,
            self.root / "overhang.series.zarr",
            delta=True,
            series=True,
            block=(8, 2),
            shard_codes=3 * len(MIXED_HOURS) * 2 * 24,
        )
        geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(report.path / "tmp2m" / "zarr.json"))
        self.assertEqual((geometry.tile_rows, geometry.shard_tile_rows, geometry.shard_bands), (5, 3, 2))
        shard = (report.path / "tmp2m" / "c" / "0" / "1" / "0").read_bytes()
        entries = zarrstore._shard_index(shard, geometry.chunks_per_shard, "end")
        never = (zarrstore._EMPTY_ENTRY, zarrstore._EMPTY_ENTRY)
        self.assertEqual([entry == never for entry in entries], [False] * 6 + [True] * 3)
        np.testing.assert_array_equal(read_back(report.path, "tmp2m", len(MIXED_HOURS)), expected_codes(1))

    def test_the_published_grids_are_cut_within_the_cdns_limit(self) -> None:
        """A shard's codes, two bytes each, fit an object the CDN caches; a
        source with a column store, which is cut from arrays of one shard,
        stays within one."""
        self.assertLess(2 * zarrstore.SERIES_SHARD_CODES, columnbuild.MAX_OBJECT_BYTES)
        grids = {"gfs": (721, 1440, 1), "sflux": (1536, 3072, 4)}
        shipped = {model for model, spec in SOURCES.items() if spec.series_bundle_ids}
        self.assertEqual(shipped, set(grids))
        for model, (height, width, bands) in grids.items():
            with self.subTest(model=model):
                spec = source_spec(model)
                rows = zarrstore.series_band_rows(
                    len(spec.forecast_hours(spec.horizon_hours)), height, width, zarrstore.SERIES_BLOCK
                )
                block_rows = math.ceil(height / 8)
                self.assertEqual(math.ceil(block_rows / rows), bands)
                if model in COLUMN_STORE_SOURCES:
                    self.assertEqual(bands, 1)

    def test_the_chains_are_the_bundles_predictors(self) -> None:
        for report, delta in ((self.delta, True), (self.plain, False)):
            for name, predictor in (("tmp2m", "previous"), ("prate", "raw")):
                chain = [
                    codec["name"]
                    for codec in zarrstore.read_json(report.path / name / "zarr.json")["codecs"][0]["configuration"][
                        "codecs"
                    ]
                ]
                self.assertEqual(
                    chain,
                    (["xue.delta"] if delta and predictor == "previous" else []) + ["bytes", "zstd"],
                )
        # The group carries the bundle's metadata verbatim, as the map store's does.
        self.assertEqual(zarrstore.read_json(self.delta.path / "zarr.json")["attributes"]["xue"], self.source.metadata)

    def test_the_rollout_switch_is_per_source(self) -> None:
        """The companion ships only where a source opts in, so it can be
        observed on one dataset first. GFS is that dataset; every other source
        is off until its own registry entry says otherwise."""
        gfs = source_spec("gfs")
        self.assertTrue(gfs.series_bundle_ids)
        for bundle_id in gfs.series_bundle_ids:
            self.assertIn(bundle_id, published_bundle_ids(gfs))
            self.assertNotIn(".half", bundle_id)
        for model in ("sflux",):
            with self.subTest(model=model):
                spec = source_spec(model)
                self.assertTrue(spec.series_bundle_ids)
                for bundle_id in spec.series_bundle_ids:
                    self.assertIn(bundle_id, published_bundle_ids(spec))
        for model in ("ecmwf", "cfs", "hrrr", "rrfs", "mrms", "jma"):
            with self.subTest(model=model):
                self.assertEqual(source_spec(model).series_bundle_ids, ())

    def test_a_byte_series_store_is_what_it_always_was(self) -> None:
        """No variable widened: the group carries the bundle's metadata
        exactly, every array is uint8 under the bare `bytes` codec, and the
        codes read back as they went in — every series store published
        before the widening, and every variable without a series codebook."""
        self.assertEqual(zarrstore.series_metadata(self.source.metadata, {}), self.source.metadata)
        for name in PAIR:
            array = zarrstore.read_json(self.delta.path / name / "zarr.json")
            with self.subTest(variable=name):
                self.assertEqual(array["data_type"], "uint8")
                self.assertEqual(array["fill_value"], 255)
                bytes_codec = [c for c in array["codecs"][0]["configuration"]["codecs"] if c["name"] == "bytes"]
                self.assertEqual(bytes_codec, [{"name": "bytes"}])
                self.assertEqual(zarrstore.read_frames(self.delta.path, name)[0].dtype, np.uint8)


# The series codebooks the widened tests write under.
WIDE = {name: SERIES_CODEBOOK_TABLE[name] for name in PAIR}


def wide_plane(hour: int, numeric_id: int) -> np.ndarray:
    """Sixteen-bit codes that run the whole codebook and fall back from its
    top to its bottom between frames, so the delta wraps modulo 65536, and
    carry one nodata cell on the PREVIOUS variable."""
    codebook = WIDE[PAIR[numeric_id - 1]]
    points = GRID.width * GRID.height
    codes = (np.arange(points, dtype=np.uint32) * (37 + numeric_id) + hour * 911) % (codebook.maximum_code + 1)
    if hour % 2:
        codes = codebook.maximum_code - codes
    codes = codes.astype(np.uint16)
    if numeric_id == 1:
        codes[0] = codebook.nodata_code
    return codes


def wide_codes(numeric_id: int) -> np.ndarray:
    return np.stack([wide_plane(hour, numeric_id).reshape(GRID.height, GRID.width) for hour in MIXED_HOURS])


def widened_source(widened: tuple[str, ...] = PAIR) -> zarrstore.CodesSource:
    """The pair as a series store holds it with ``widened`` on sixteen bits
    and the rest on their byte codes."""
    metadata = build_metadata(datetime(2026, 8, 14, 6, tzinfo=UTC), MIXED_HOURS, GRID, "quality", PAIR)
    series = zarrstore.series_metadata(metadata, {name: WIDE[name].metadata() for name in widened})
    planes = {
        name: [wide_plane(hour, index) if name in widened else plane(hour, index) for hour in MIXED_HOURS]
        for index, name in enumerate(PAIR, start=1)
    }
    return zarrstore.CodesSource(
        series, planes, {name: PREDICTORS[index] for index, name in enumerate(PAIR, start=1)}, TILE
    )


class WidenedSeriesStoreTests(ClassTempRoot, unittest.TestCase):
    """A series store whose variables carry a series codebook: uint16 arrays
    under the document of docs/zarr-profile.md, "Series store", the delta
    modulo 65536, padding at the sixteen-bit nodata code, and a reader that
    refuses what does not fit."""

    root_prefix = "xue-zarr-wide-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.source = widened_source()
        cls.store = zarrstore.write_store(cls.source, cls.root / "pair.series.zarr", delta=True, series=True)
        cls.mixed_source = widened_source(("tmp2m",))
        cls.mixed = zarrstore.write_store(cls.mixed_source, cls.root / "mixed.series.zarr", delta=True, series=True)

    def test_a_widened_array_is_uint16_with_the_profile_document(self) -> None:
        group = zarrstore.read_json(self.store.path / "zarr.json")
        self.assertEqual(group["attributes"]["xue"], self.source.metadata)
        for name, predictor in (("tmp2m", "previous"), ("prate", "raw")):
            with self.subTest(variable=name):
                codebook = WIDE[name].metadata()
                array = zarrstore.read_json(self.store.path / name / "zarr.json")
                variable = next(v for v in group["attributes"]["xue"]["variables"] if v["id"] == name)
                self.assertEqual(variable["quantization"], codebook)
                self.assertEqual(array["data_type"], "uint16")
                self.assertEqual(array["fill_value"], 65535)
                self.assertEqual(array["attributes"]["_FillValue"], 65535)
                self.assertEqual(array["attributes"]["scale_factor"], codebook["scale"])
                self.assertEqual(array["attributes"]["add_offset"], codebook["offset"])
                self.assertEqual(array["attributes"]["xue"], {"variable": variable, "predictor": predictor})
                configuration = array["codecs"][0]["configuration"]
                self.assertEqual(configuration["chunk_shape"], [len(MIXED_HOURS), 8, 8])
                self.assertEqual(
                    configuration["codecs"],
                    ([{"name": "xue.delta", "configuration": {"axis": 0}}] if predictor == "previous" else [])
                    + [
                        {"name": "bytes", "configuration": {"endian": "little"}},
                        {"name": "zstd", "configuration": {"level": 15, "checksum": True}},
                    ],
                )
                self.assertEqual(
                    configuration["index_codecs"],
                    [{"name": "bytes", "configuration": {"endian": "little"}}, {"name": "crc32c"}],
                )

    def test_the_codes_round_trip_through_a_wrapping_delta(self) -> None:
        for numeric_id, name in enumerate(PAIR, start=1):
            with self.subTest(variable=name):
                frames = np.stack(zarrstore.read_frames(self.store.path, name))
                self.assertEqual(frames.dtype, np.uint16)
                np.testing.assert_array_equal(frames, wide_codes(numeric_id))
                np.testing.assert_array_equal(
                    read_back(self.store.path, name, len(MIXED_HOURS)), wide_codes(numeric_id)
                )
        # The fall from the top of the codebook to its bottom is a difference
        # past zero: stored modulo 65536, and replayed back exactly.
        codes = wide_codes(1)
        self.assertTrue((codes[1:].astype(np.int64) - codes[:-1].astype(np.int64) < 0).any())

    def test_a_payload_is_the_little_endian_padded_delta_block(self) -> None:
        """Tile 2 is the clipped north-east block (one column of the 17):
        its padding holds 65535 before the delta, and the stored bytes are
        the block's differences modulo 65536, two little-endian bytes each."""
        geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(self.store.path / "tmp2m" / "zarr.json"))
        shard = (self.store.path / "tmp2m" / "c" / "0" / "0" / "0").read_bytes()
        offset, length = zarrstore._shard_index(shard, geometry.chunks_per_shard, "end")[2]
        raw = zstdcli.decompress(shard[offset : offset + length], expected_length=math.prod(geometry.inner_shape) * 2)
        stored = np.frombuffer(raw, dtype="<u2").reshape(geometry.inner_shape)
        block = np.full(geometry.inner_shape, 65535, dtype=np.uint16)
        block[:, :8, :1] = wide_codes(1)[:, 0:8, 16:17]
        expected = block.copy()
        expected[1:] = block[1:] - block[:-1]
        np.testing.assert_array_equal(stored, expected)
        self.assertEqual(stored[1:, 0, 1].tolist(), [0] * (len(MIXED_HOURS) - 1), "padding stays 65535")

    def test_the_delta_codec_wraps_on_uint16(self) -> None:
        block = np.array([[[65535]], [[0]], [[1500]], [[3]]], dtype=np.uint16)
        stored = zarrstore._delta_encode(block)
        self.assertEqual(stored.ravel().tolist(), [65535, 1, 1500, 64039])
        np.testing.assert_array_equal(zarrstore._delta_decode(stored), block)
        np.testing.assert_array_equal(zarrcodec.delta_decode(zarrcodec.delta_encode(block)), block)
        with self.assertRaises(TypeError):
            zarrcodec.delta_encode(block.astype(np.int32))

    def test_only_the_widened_variables_widen(self) -> None:
        """A store holds each variable in its own width: the widened one on
        sixteen bits, the other the bundle's byte codes and codebook."""
        group = zarrstore.read_json(self.mixed.path / "zarr.json")["attributes"]["xue"]
        bundle = build_metadata(datetime(2026, 8, 14, 6, tzinfo=UTC), MIXED_HOURS, GRID, "quality", PAIR)
        self.assertEqual(group["variables"][1], json.loads(json.dumps(bundle["variables"][1])))
        self.assertEqual(
            {key: value for key, value in group.items() if key != "variables"},
            json.loads(json.dumps({key: value for key, value in bundle.items() if key != "variables"})),
        )
        prate = zarrstore.read_json(self.mixed.path / "prate" / "zarr.json")
        self.assertEqual((prate["data_type"], prate["fill_value"]), ("uint8", 255))
        np.testing.assert_array_equal(np.stack(zarrstore.read_frames(self.mixed.path, "prate")), expected_codes(2))
        np.testing.assert_array_equal(np.stack(zarrstore.read_frames(self.mixed.path, "tmp2m")), wide_codes(1))

    def test_codes_of_the_other_width_are_refused(self) -> None:
        metadata = self.source.metadata
        predictors = {"tmp2m": "previous", "prate": "raw"}
        with self.assertRaises(BundleError):
            zarrstore.CodesSource(
                metadata, {name: [plane(hour, 1) for hour in MIXED_HOURS] for name in PAIR}, predictors, TILE
            ).tile_blocks("tmp2m", zarrstore.ArrayGeometry(len(MIXED_HOURS), 9, 17, 4, 5), range(6))
        narrow = codes_source(PAIR)
        wide = zarrstore.CodesSource(
            narrow.metadata, {name: [wide_plane(hour, 1) for hour in MIXED_HOURS] for name in PAIR}, predictors, TILE
        )
        with self.assertRaises(BundleError):
            zarrstore.write_store(wide, self.root / "refused.zarr")

    def test_a_map_store_refuses_a_uint16_array(self) -> None:
        with self.assertRaises(BundleError):
            zarrstore.write_store(self.source, self.root / "map.zarr")
        with self.assertRaises(BundleError):
            zarrstore.write_bundle_arrays(self.source, self.root / "bundles.zarr", "tmp2m")

    def test_malformed_documents_are_refused(self) -> None:
        array = zarrstore.read_json(self.store.path / "tmp2m" / "zarr.json")
        geometry, delta, location, fill = zarrstore.array_layout(array)
        self.assertEqual((delta, location, fill), (True, "end", 65535))
        self.assertEqual(zarrstore.array_code_type(array), np.uint16)

        def broken(change) -> dict:
            document = json.loads(json.dumps(array))
            change(document)
            return document

        def chain(document: dict) -> list:
            return document["codecs"][0]["configuration"]["codecs"]

        def quantization(document: dict) -> dict:
            return document["attributes"]["xue"]["variable"]["quantization"]

        cases = {
            "fill other than nodata": lambda d: d.update(fill_value=65534),
            "fill past uint16": lambda d: (d.update(fill_value=65536), quantization(d).update(nodataCode=65536)),
            "big-endian bytes": lambda d: chain(d)[1].update(configuration={"endian": "big"}),
            "uint16 without an order": lambda d: chain(d)[1].pop("configuration"),
            "a code key past uint16": lambda d: quantization(d).update(maximumCode=65536),
            "uint8 holding a sixteen-bit codebook": lambda d: d.update(data_type="uint8"),
            "another integer type": lambda d: d.update(data_type="int16"),
        }
        for name, change in cases.items():
            with self.subTest(case=name), self.assertRaises(BundleError):
                document = broken(change)
                zarrstore.array_layout(document)
                zarrstore.array_code_type(document)
        # A byte array's bytes may say little-endian, and may not say big.
        narrow = zarrstore.read_json(self.mixed.path / "prate" / "zarr.json")
        zarrstore.array_layout(narrow)
        little = json.loads(json.dumps(narrow))
        chain(little)[0]["configuration"] = {"endian": "little"}
        zarrstore.array_layout(little)
        chain(little)[0]["configuration"] = {"endian": "big"}
        with self.assertRaises(BundleError):
            zarrstore.array_layout(little)
        # And a store whose array document is bent that way does not read.
        bent = self.root / "bent.series.zarr"
        shutil.copytree(self.store.path, bent)
        document = broken(lambda d: chain(d)[1].update(configuration={"endian": "big"}))
        (bent / "tmp2m" / "zarr.json").write_bytes(zarrstore._dump_json(document))
        with self.assertRaises(BundleError):
            zarrstore.read_frames(bent, "tmp2m")


class CodesSourceTests(unittest.TestCase):
    def test_codes_that_do_not_match_the_metadata_are_refused(self) -> None:
        metadata = codes_source(("tmp2m",)).metadata
        with self.assertRaises(BundleError):
            zarrstore.CodesSource(metadata, {"prate": [plane(0, 1)] * len(MIXED_HOURS)}, {"prate": "raw"}, TILE)
        with self.assertRaises(BundleError):
            zarrstore.CodesSource(metadata, {"tmp2m": [plane(0, 1)]}, {"tmp2m": "previous"}, TILE)
        with self.assertRaises(BundleError):
            zarrstore.CodesSource(metadata, {"tmp2m": [plane(0, 1)] * len(MIXED_HOURS)}, {"tmp2m": "anchor"}, TILE)


@requires_native
class NativeStoreWriterTests(ClassTempRoot, unittest.TestCase):
    """The native store writer (`xue.write_store`) against the reference
    (`zarrstore.write_store` over a `CodesSource`), object for object, on
    the same awkward axis and grid: a PREVIOUS and a RAW variable, a unit
    outside ASCII, map and series layouts, both codec chains."""

    root_prefix = "xue-zarr-native-"

    def test_both_writers_write_the_same_store(self) -> None:
        import xue

        from tests._support import assert_trees_identical

        for names in (("tmp2m", "prate"), ("tmp2m",)):
            metadata = build_metadata(datetime(2026, 8, 14, 6, tzinfo=UTC), MIXED_HOURS, GRID, "quality", names)
            planes = {name: [plane(hour, index) for hour in MIXED_HOURS] for index, name in enumerate(names, start=1)}
            predictors = {name: PREDICTORS[index] for index, name in enumerate(names, start=1)}
            source = zarrstore.CodesSource(metadata, planes, predictors, TILE)
            for series in (False, True):
                for delta in (False, True):
                    stem = f"{'-'.join(names)}-{int(series)}-{int(delta)}"
                    with self.subTest(store=stem):
                        reference = zarrstore.write_store(
                            source, self.root / "reference" / f"{stem}.zarr", delta=delta, series=series
                        )
                        subject = xue.write_store(
                            binformat.metadata_json_bytes(metadata).decode("utf-8"),
                            [
                                (
                                    name,
                                    predictors[name] == "previous",
                                    [np.ascontiguousarray(p).ravel() for p in planes[name]],
                                )
                                for name in names
                            ],
                            TILE,
                            self.root / "subject" / f"{stem}.zarr",
                            delta=delta,
                            series=series,
                        )
                        if subject["zstdVersion"] != ".".join(map(str, zstdcli.zstd_version())):
                            self.skipTest(f"libzstd differs: the wheel carries {subject['zstdVersion']}")
                        assert_trees_identical(self, reference.path, Path(subject["path"]))
                        # The wheel may still report the export's chunk
                        # counts, always zero for a store written from codes.
                        self.assertEqual(
                            (subject.get("comparableChunks", 0), subject.get("identicalChunks", 0)), (0, 0)
                        )
                        ignored = ("path", "zstdVersion", "comparableChunks", "identicalChunks")
                        self.assertEqual(
                            {key: value for key, value in reference.to_dict().items() if key != "path"},
                            {key: value for key, value in subject.items() if key not in ignored},
                        )

    def test_both_writers_write_the_same_widened_series_store(self) -> None:
        """A series store with sixteen-bit variables, one of them alone
        widened, both codec chains."""
        import xue

        from tests._support import assert_trees_identical, native_writes_wide_series

        if not native_writes_wide_series():
            self.skipTest("the installed xuepy wheel's write_store predates uint16 series planes")
        # Whole, then bounded to five block rows of two in bands of three.
        cuts = ({}, {"block": (8, 2), "shard_codes": 3 * len(MIXED_HOURS) * 2 * 24})
        for widened, cut in itertools.product((PAIR, ("tmp2m",)), cuts):
            source = widened_source(widened)
            for delta in (False, True):
                stem = f"wide-{'-'.join(widened)}-{int(delta)}-{len(cut)}"
                with self.subTest(store=stem):
                    reference = zarrstore.write_store(
                        source, self.root / "reference" / f"{stem}.zarr", delta=delta, series=True, **cut
                    )
                    subject = xue.write_store(
                        binformat.metadata_json_bytes(source.metadata).decode("utf-8"),
                        [
                            (
                                name,
                                PREDICTORS[index] == "previous",
                                [
                                    np.ascontiguousarray(
                                        wide_plane(hour, index) if name in widened else plane(hour, index)
                                    )
                                    for hour in MIXED_HOURS
                                ],
                            )
                            for index, name in enumerate(PAIR, start=1)
                        ],
                        TILE,
                        self.root / "subject" / f"{stem}.zarr",
                        delta=delta,
                        series=True,
                        **cut,
                    )
                    if subject["zstdVersion"] != ".".join(map(str, zstdcli.zstd_version())):
                        self.skipTest(f"libzstd differs: the wheel carries {subject['zstdVersion']}")
                    assert_trees_identical(self, reference.path, Path(subject["path"]))


@unittest.skipUnless(zarrcodec.available(), "zarr-python is not installed (uv sync --group zarr)")
class ZarrClientTests(ClassTempRoot, unittest.TestCase):
    """What a generic client sees. The standard chain needs nothing
    registered; the delta chain needs `xuebuild.zarrcodec.register`."""

    root_prefix = "xue-zarr-client-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.source = codes_source(PAIR)
        cls.standard = zarrstore.write_store(cls.source, cls.root / "standard.zarr")
        cls.delta = zarrstore.write_store(cls.source, cls.root / "delta.zarr", delta=True)
        cls.start = zarrstore.write_store(cls.source, cls.root / "start.zarr", delta=True, index_location="start")

    def test_zarr_python_reads_the_codes(self) -> None:
        import zarr

        zarrcodec.register()
        for report in (self.standard, self.delta, self.start):
            group = zarr.open_group(report.path, mode="r")
            for numeric_id, name in enumerate(PAIR, start=1):
                with self.subTest(store=report.path.name, variable=name):
                    np.testing.assert_array_equal(group[name][:], expected_codes(numeric_id))
            self.assertEqual(dict(group.attrs)["xue"], self.source.metadata)

    def test_xarray_dequantizes_the_linear_codebook(self) -> None:
        import xarray as xr

        zarrcodec.register()
        codes = expected_codes(1)
        physical = np.where(codes == 255, np.nan, -60.0 + codes.astype(np.float64) * 0.5)
        for report in (self.standard, self.delta):
            with self.subTest(store=report.path.name), warnings.catch_warnings():
                warnings.simplefilter("ignore")
                # The default: xarray takes the consolidated metadata, the
                # way it would over an origin it cannot list.
                dataset = xr.open_zarr(report.path)
                self.assertEqual(dataset["tmp2m"].dims, ("time", "latitude", "longitude"))
                np.testing.assert_allclose(dataset["tmp2m"].values, physical)
                # The log codebook has no CF spelling: the codes come through
                # as they are, nodata masked.
                np.testing.assert_array_equal(dataset["prate"].values, expected_codes(2))
                self.assertEqual(
                    dataset["time"].values[:2].astype("datetime64[s]").tolist(),
                    [datetime(2026, 8, 14, 6), datetime(2026, 8, 14, 7)],
                )
                self.assertEqual(dataset["time"].values[-1].astype("datetime64[s]").item(), datetime(2026, 8, 15, 18))
                np.testing.assert_allclose(dataset["latitude"].values, 90.0 - 20.0 * np.arange(9))
                self.assertEqual(dataset.attrs["xue_profile"], 1)

    def test_zarr_python_reads_a_widened_series_store(self) -> None:
        import zarr

        zarrcodec.register()
        # In one shard, then in two bands of rows, the second past the grid.
        for cut in ({}, {"block": (8, 2), "shard_codes": 3 * len(MIXED_HOURS) * 2 * 24}):
            store = self.root / f"wide-{len(cut)}.series.zarr"
            report = zarrstore.write_store(widened_source(), store, delta=True, series=True, **cut)
            group = zarr.open_group(report.path, mode="r")
            for numeric_id, name in enumerate(PAIR, start=1):
                with self.subTest(variable=name, cut=cut):
                    self.assertEqual(group[name].dtype, np.uint16)
                    np.testing.assert_array_equal(group[name][:], wide_codes(numeric_id))

    def test_the_delta_codec_round_trips_through_zarr_python(self) -> None:
        import zarr

        zarrcodec.register()
        block = (np.arange(6 * 4 * 5, dtype=np.uint32) * 37 % 256).astype(np.uint8).reshape(6, 4, 5)
        array = zarr.create_array(
            zarr.storage.MemoryStore(),
            shape=block.shape,
            chunks=block.shape,
            dtype="uint8",
            filters=[zarrcodec.XueDeltaCodec(axis=0)],
        )
        array[:] = block
        np.testing.assert_array_equal(array[:], block)
        self.assertEqual(zarrcodec.XueDeltaCodec.from_dict({"name": "xue.delta"}).axis, 0)
        np.testing.assert_array_equal(zarrcodec.delta_decode(zarrcodec.delta_encode(block)), block)


def open_container(path: Path):
    """A `.xue` the build wrote, opened by the wheel's decoder."""
    import xue  # noqa: PLC0415 - the wheel; the class skips without it

    return xue.Bundle.open(path)


def assert_same_source(case: unittest.TestCase, name: str, wide: np.ndarray, narrow: np.ndarray, codebook) -> None:
    """The sixteen-bit codes come from the field the byte codes do, never
    from the byte codes: wherever neither clamps, the two decode within half
    a step of each other's codebook, ``|v16 − v8| ≤ step8 / 2 + step16 / 2``.
    A logarithmic byte codebook's step is the gap to its neighbouring codes
    (its zero code covers everything below the trace); its overflow and top
    codes are its clamp edges, as a linear codebook's bottom and top are."""
    series = SERIES_CODEBOOK_TABLE[name]
    narrow = narrow.astype(np.int64)
    wide_values = series.decode(wide)
    if hasattr(codebook, "overflow_code"):
        values = codebook.decode(narrow)
        above = codebook.decode(np.minimum(narrow + 1, codebook.overflow_code))
        below = codebook.decode(np.maximum(narrow - 1, 1))
        half_step = (
            np.where(narrow == codebook.overflow_code - 1, values - below, np.maximum(above - values, values - below))
            / 2
        )
        half_step = np.where(narrow == 0, codebook.trace, half_step)
        inside = (narrow < codebook.maximum_code) & (wide < series.maximum_code)
    else:
        values = codebook.decode(narrow)
        half_step = np.full(values.shape, codebook.step / 2)
        inside = (narrow > 0) & (narrow < codebook.maximum_code) & (wide > 0) & (wide < series.maximum_code)
    case.assertTrue(inside.any(), f"{name}: no cell away from the clamp edges")
    error = np.abs(wide_values - values)[inside]
    bound = (half_step + series.step / 2)[inside] + 1e-9
    case.assertTrue((error <= bound).all(), f"{name}: series codes are not the byte codes' field")
    # Finer than the byte codes somewhere a field varies, or the widening
    # bought nothing (a dry analysis frame's rate is zero throughout).
    if np.ptp(values[inside]) > 0:
        case.assertTrue((wide_values != values).any(), f"{name}: the series codes only repeat the byte codes")


def container_codes(bundle, numeric_id: int) -> np.ndarray:
    grid = bundle.metadata["grid"]
    return np.stack(
        [
            np.asarray(bundle.decode(numeric_id, offset)).reshape(grid["height"], grid["width"])
            for offset in bundle.frame_offsets
        ]
    )


@unittest.skipUnless(shutil.which("gdal_translate"), "the reference encoder needs a system GDAL")
@requires_native
class BuildIntegrationTests(ClassTempRoot, unittest.TestCase):
    """`convert_bin(..., zarr=True, container=True)`: every bundle and variant
    in its tier's shared store, named in the manifest, holding the codes the
    container beside it holds (read through the wheel's decoder), and the
    containers unchanged by it."""

    root_prefix = "xue-zarr-build-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.without = cls.root / "without"
        cls.with_zarr = cls.root / "with"
        cls.reports = {}
        for directory, zarr in ((cls.without, False), (cls.with_zarr, True)):
            cls.reports[zarr] = binconvert.convert_bin(
                FIXTURE_GRIB,
                directory,
                work_root=cls.root / f"work-{int(zarr)}",
                manifest_path=directory / "manifest.json",
                zarr=zarr,
                container=True,
            )

    def test_every_bundle_and_variant_has_a_store_named_in_the_manifest(self) -> None:
        manifest = json.loads((self.with_zarr / "manifest.json").read_text(encoding="utf-8"))
        validate_bin_manifest(manifest, expected_hours=manifest["forecastHours"])
        for bundle in manifest["bundles"]:
            for artifact in (bundle, *bundle.get("variants", [])):
                with self.subTest(path=artifact["path"]):
                    store = artifact["zarr"]
                    tier = artifact["path"].removesuffix(".xue").split(".")[1:]
                    self.assertEqual(store["path"], ".".join(["bundles", *tier, "zarr"]))
                    root_dir = self.with_zarr / store["path"]
                    bundle_file = open_container(self.with_zarr / artifact["path"])
                    names = [variable["id"] for variable in bundle_file.metadata["variables"]]
                    used = [*names, *zarrstore.array_dimensions(root_dir, names[0])]
                    self.assertEqual(
                        store["byteLength"],
                        sum(
                            path.stat().st_size
                            for name in used
                            for path in (root_dir / name).rglob("*")
                            if path.is_file()
                        ),
                        "a bundle's share: its arrays and the coordinates it uses",
                    )
                    root = (root_dir / "zarr.json").read_bytes()
                    self.assertEqual(store["crc32"], f"{binformat.crc32_plane(root):08x}")
                    self.assertEqual(zarrstore.bundle_metadata(root_dir, bundle["variable"]), bundle_file.metadata)
                    for numeric_id, name in enumerate(names, start=1):
                        np.testing.assert_array_equal(
                            zarrstore.read_plane(self.with_zarr / store["path"], name, 0),
                            container_codes(bundle_file, numeric_id)[0],
                        )

    def test_the_store_does_not_change_the_bundle(self) -> None:
        for path in sorted(self.without.rglob("*.xue")):
            relative = path.relative_to(self.without)
            with self.subTest(bundle=relative.as_posix()):
                self.assertEqual(path.read_bytes(), (self.with_zarr / relative).read_bytes())
        without = json.loads((self.without / "manifest.json").read_text(encoding="utf-8"))
        with_zarr = json.loads((self.with_zarr / "manifest.json").read_text(encoding="utf-8"))

        def strip(manifest: dict) -> dict:
            for bundle in manifest["bundles"]:
                bundle.pop("zarr", None)
                bundle.pop("series", None)
                for variant in bundle.get("variants", []):
                    variant.pop("zarr", None)
            return manifest

        self.assertEqual(without, strip(with_zarr))
        self.assertEqual(list(self.without.rglob("*.zarr")), [])

    def test_the_series_companion_is_named_and_reads_the_same_codes(self) -> None:
        manifest = json.loads((self.with_zarr / "manifest.json").read_text(encoding="utf-8"))
        for bundle in manifest["bundles"]:
            with self.subTest(variable=bundle["variable"]):
                if bundle["variable"] not in source_spec("gfs").series_bundle_ids:
                    self.assertNotIn("series", bundle)
                    continue
                series = bundle["series"]
                self.assertEqual(series["path"], bundle["path"].removesuffix(".xue") + ".series.zarr")
                self.assertEqual(series["byteLength"], zarrstore.store_byte_length(self.with_zarr / series["path"]))
                root = (self.with_zarr / series["path"] / "zarr.json").read_bytes()
                self.assertEqual(series["crc32"], f"{binformat.crc32_plane(root):08x}")
                bundle_file = open_container(self.with_zarr / bundle["path"])
                names = [variable["id"] for variable in bundle_file.metadata["variables"]]
                store = self.with_zarr / series["path"]
                widened = binconvert.series_widened_ids(source_spec("gfs"))
                group = zarrstore.bundle_metadata(store)
                for numeric_id, name in enumerate(names, start=1):
                    geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(store / name / "zarr.json"))
                    self.assertEqual(geometry.time_chunks, 1)
                    tile = 0
                    row, column = geometry.tile_origin(tile)
                    height, width = geometry.tile_shape(tile)
                    block = zarrstore.read_array_chunk(store, name, 0, tile)
                    expected = container_codes(bundle_file, numeric_id)[:, row : row + height, column : column + width]
                    quantization = group["variables"][numeric_id - 1]["quantization"]
                    if name not in widened:
                        self.assertEqual(
                            quantization, bundle_file.metadata["variables"][numeric_id - 1]["quantization"]
                        )
                        np.testing.assert_array_equal(block, expected)
                        continue
                    self.assertEqual(quantization, SERIES_CODEBOOKS[name].metadata())
                    self.assertEqual(block.dtype, np.uint16)
                    assert_same_source(
                        self,
                        name,
                        block,
                        expected,
                        codebook_from_metadata(bundle_file.metadata["variables"][numeric_id - 1]["quantization"]),
                    )
                # Everything but the widened codebooks is the bundle's metadata.
                self.assertEqual(
                    zarrstore.series_metadata(
                        bundle_file.metadata,
                        {name: SERIES_CODEBOOKS[name].metadata() for name in names if name in widened},
                    ),
                    group,
                )

    def test_a_stale_descriptor_is_rejected_when_the_store_moves(self) -> None:
        manifest = json.loads((self.with_zarr / "manifest.json").read_text(encoding="utf-8"))
        manifest["bundles"][0]["zarr"]["path"] = manifest["bundles"][0]["path"]
        with self.assertRaises(ManifestError):
            validate_bin_manifest(manifest, expected_hours=manifest["forecastHours"])


if __name__ == "__main__":
    unittest.main()
