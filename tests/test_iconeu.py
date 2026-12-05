"""The ICON-EU source: DWD's European nest of ICON on a regular 0.0625°
latitude/longitude grid from 23.5°W to 62.5°E and 29.5°N to 70.5°N, so
the encoders resample nothing. DWD's open data server writes one
CCSDS-packed GRIB2 field per parameter and step on ICON's native
triangular grid with no index; the fetch names each by the registry's
``dwd_param``, maps it onto the regular grid by the nearest cell centre
(``xuebuild.fetch.icon``), joins and repacks one frame per step.

Nothing is new to the encoders: every record is matched under an
existing identity or alternate — the run-total ``TOT_PREC`` is AIFS's
WMO 0/1/52 accumulation in kg/m², ``VMAX_10M`` ECMWF's interval-maximum
gust on the 10 m surface, ``CLCT`` AIFS's 0/6/1 in percent on the ground
surface, the terrain ``HSURF`` the geometric height 0/3/6 in metres under
the orography's alternate — and the 0.0625° step is a power of two the regional snap
passes through unchanged.

``tests/fixtures/iconeu.2026102512.f000.crop.grib2`` and ``f001`` are an
80 x 80 cell window over the western Alps and the Ligurian Sea (6.5–11.4°E,
43.1–48.0°N) of the analysis and the first step of the 2026-10-25 12Z
cycle, every record the source fetches in source order: seven at the
analysis (no gust there, the terrain only there) and seven at the step.
"""

from __future__ import annotations

import json
import unittest
from datetime import UTC, datetime
from pathlib import Path
from unittest import mock

import numpy as np

from tests._support import (
    FIXTURES,
    ParityCase,
    ReferenceBuild,
    assert_gdalinfo_agrees,
    requires_gdalinfo,
    store_path,
    stored_bundle,
)
from xuebuild import grib2, http, quantize
from xuebuild.discover import analysis_optional_ids, published_bundle_ids
from xuebuild.errors import DownloadError
from xuebuild.fetch import dwd, icon
from xuebuild.fetch.dwd import ICON_EU_GRID, icon_eu_object_url
from xuebuild.fetch.runs import _run_is_complete, model_object_url, resolve_run
from xuebuild.model import GfsRun
from xuebuild.sources import source_spec
from xuebuild.stac import _PROSE
from xuebuild.variables import variable_spec

FIXTURE_FRAMES = [FIXTURES / "iconeu.2026102512.f000.crop.grib2", FIXTURES / "iconeu.2026102512.f001.crop.grib2"]
ICONEU = source_spec("iconeu")
RUN = GfsRun(datetime(2026, 10, 25, 12, tzinfo=UTC))

#: The reference build every class here reads (tests/_support.py).
REFERENCE = ReferenceBuild("iconeu", "2026102512", FIXTURE_FRAMES)


def section(number: int, body: bytes) -> bytes:
    """A GRIB2 section: its length, its number and ``body``."""
    return (5 + len(body)).to_bytes(4, "big") + bytes((number,)) + body


def tearDownModule() -> None:
    REFERENCE.cleanup()


class SourceRegistryTests(unittest.TestCase):
    def test_the_basic_set(self) -> None:
        self.assertEqual(published_bundle_ids(ICONEU), ("tmp2m", "prate", "prmsl", "gust", "tcdc", "orog", "wind10m"))
        self.assertEqual(
            ICONEU.input_variable_ids, ("tmp2m", "tp", "ugrd10m", "vgrd10m", "prmsl", "gust", "tcdc", "orog")
        )
        self.assertTrue(ICONEU.accumulated_precipitation)
        self.assertEqual(ICONEU.optional_at_analysis, ("gust",))
        self.assertEqual(analysis_optional_ids(ICONEU, published_bundle_ids(ICONEU)), ("prate", "gust"))
        self.assertEqual(ICONEU.statistical_processes, (("prate", 0), ("gust", 2)))

    def test_the_axis_is_hourly_to_78_then_three_hourly_to_120(self) -> None:
        self.assertEqual(ICONEU.steps, ((78, 1), (120, 3)))
        self.assertEqual(ICONEU.cycle_hours, 6)
        hours = ICONEU.forecast_hours(120)
        self.assertEqual(len(hours), 93)
        self.assertEqual(hours[:79], list(range(79)))
        self.assertEqual(hours[79:], list(range(81, 121, 3)))
        with self.assertRaises(DownloadError):
            ICONEU.forecast_hours(80)

    def test_the_grid_tile_video_and_catalog_prose(self) -> None:
        self.assertEqual(ICONEU.production_grid, (1377, 657))
        # The tile divides the grid exactly.
        self.assertEqual((1377 % ICONEU.tile[0], 657 % ICONEU.tile[1]), (0, 0))
        self.assertFalse(ICONEU.grid_relative_winds)
        self.assertEqual(ICONEU.variant_factors, (2,))
        self.assertFalse(ICONEU.video)
        prose = _PROSE["sources"]["iconeu"]
        self.assertEqual(prose["license"], "CC-BY-4.0")
        self.assertIn("Deutscher Wetterdienst", prose["description"])

    def test_every_input_names_its_dwd_parameter(self) -> None:
        self.assertEqual(
            {variable_id: variable_spec(variable_id).dwd_param for variable_id in ICONEU.input_variable_ids},
            {
                "tmp2m": "T_2M",
                "tp": "TOT_PREC",
                "ugrd10m": "U_10M",
                "vgrd10m": "V_10M",
                "prmsl": "PMSL",
                "gust": "VMAX_10M",
                "tcdc": "CLCT",
                "orog": "HSURF",
            },
        )


class FetchTests(unittest.TestCase):
    def test_one_object_per_parameter_and_step(self) -> None:
        self.assertEqual(
            icon_eu_object_url(RUN, 81, "tp"),
            "https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/TOT_PREC/r/2026-10-25T12%3A00/s/PT081H00M.grib2",
        )
        self.assertEqual(model_object_url(RUN, 3, "iconeu"), icon_eu_object_url(RUN, 3, "tmp2m"))
        # The terrain is written at the analysis, whatever the hour.
        self.assertEqual(
            icon_eu_object_url(RUN, 6, "orog"),
            "https://opendata.dwd.de/weather/nwp/v1/m/icon-eu/p/HSURF/r/2026-10-25T12%3A00/s/PT000H00M.grib2",
        )
        with self.assertRaises(DownloadError):
            icon_eu_object_url(RUN, 3, "cape")

    def test_a_run_is_complete_with_both_ends_of_every_input(self) -> None:
        probed: list[str] = []

        def exists(url: str) -> bool:
            probed.append(url)
            return True

        self.assertTrue(_run_is_complete(RUN, 120, "iconeu", exists))
        # The cell centres, seven inputs at the analysis (no gust there, the
        # terrain only there) and seven at the end.
        self.assertEqual(len(probed), 16)
        self.assertTrue(any("/CLAT/" in url for url in probed))
        self.assertTrue(any("/CLON/" in url for url in probed))
        self.assertEqual(sum("/HSURF/" in url for url in probed), 1)
        self.assertFalse(any("/VMAX_10M/" in url and "PT000H" in url for url in probed))
        self.assertTrue(any("/VMAX_10M/" in url and "PT120H" in url for url in probed))
        self.assertFalse(_run_is_complete(RUN, 120, "iconeu", lambda url: "CLCT" not in url))
        self.assertFalse(_run_is_complete(RUN, 120, "iconeu", lambda url: "CLON" not in url))

    def test_latest_walks_back_to_a_complete_cycle(self) -> None:
        now = datetime(2026, 10, 25, 14, 0, tzinfo=UTC)
        run = resolve_run("latest", hours=120, now=now, exists=lambda url: "T06%3A00" in url, model="iconeu")
        self.assertEqual(run.id, "2026102506")

    def test_a_frame_is_the_regridded_fields_in_source_order(self) -> None:
        requested: list[str] = []
        uuid = "00" * 16

        def get_ok(url: str, **_: object) -> bytes:
            requested.append(url)
            return f"<{url}>".encode()

        def decode_fields(payload: bytes, workdir: object) -> list[icon.Field]:
            # One field per object, its values naming the object's order.
            urls = payload.decode().strip("<>").split("><")
            return [
                icon.Field(0, 6, section(1, b""), section(4, f"{number}".encode()), uuid, np.full(4, float(number)))
                for number, _ in enumerate(urls)
            ]

        index = np.zeros(ICON_EU_GRID.width * ICON_EU_GRID.height, dtype=np.int32)
        with (
            mock.patch.object(http, "get_ok", get_ok),
            mock.patch.object(icon, "decode_fields", decode_fields),
            mock.patch.object(icon, "nearest_index", return_value=index) as nearest,
        ):
            analysis = dwd.download_icon_eu_payload(RUN, 0, ICONEU, Path("unused"))
            step = dwd.download_icon_eu_payload(RUN, 1, ICONEU, Path("unused"), ("tmp2m", "gust"))
        self.assertEqual(nearest.call_args.args[:2], (uuid, ICON_EU_GRID))

        def products(payload: bytes) -> list[bytes]:
            return [icon._sections(message)[4] for message in icon._messages(payload)]

        # No gust at the analysis: its interval is empty there.
        self.assertEqual(products(analysis), [section(4, f"{number}".encode()) for number in range(7)])
        self.assertEqual(products(step), [section(4, b"0"), section(4, b"1")])
        self.assertEqual(
            requested,
            [
                icon_eu_object_url(RUN, 0, variable_id)
                for variable_id in ("tmp2m", "tp", "ugrd10m", "vgrd10m", "prmsl", "tcdc", "orog")
            ]
            + [icon_eu_object_url(RUN, 1, variable_id) for variable_id in ("tmp2m", "gust")],
        )


class RegridTests(unittest.TestCase):
    GRID = icon.RegularGrid(west=-2.0, south=40.0, step=0.5, width=9, height=7)

    def test_the_nearest_cell_is_the_brute_force_one(self) -> None:
        rng = np.random.default_rng(7)
        # Cells scattered over and past the grid, about one per point.
        latitudes = rng.uniform(39.0, 44.0, 70)
        longitudes = rng.uniform(-3.0, 3.0, 70)
        index = icon._nearest(latitudes, longitudes, self.GRID)
        rows, columns = np.divmod(np.arange(self.GRID.width * self.GRID.height), self.GRID.width)
        target_latitude = self.GRID.south + self.GRID.step * rows
        target_longitude = self.GRID.west + self.GRID.step * columns
        scale = np.cos(np.radians(target_latitude))
        distance = (latitudes[None, :] - target_latitude[:, None]) ** 2 + (
            (longitudes[None, :] - target_longitude[:, None]) * scale[:, None]
        ) ** 2
        np.testing.assert_array_equal(index, np.argmin(distance, axis=1))
        # Longitudes past 180 are the same cells.
        np.testing.assert_array_equal(icon._nearest(latitudes, longitudes % 360.0, self.GRID), index)

    def test_a_regular_message_round_trips(self) -> None:
        values = np.arange(self.GRID.width * self.GRID.height, dtype=np.float64) * 0.5
        field = icon.Field(0, 6, section(1, b""), section(4, b""), "ab" * 16, values[::-1].copy())
        index = np.arange(values.size, dtype=np.int32)[::-1].copy()
        message = icon.regular_message(field, index, self.GRID)
        sections = icon._sections(message)
        self.assertEqual(len(message), int.from_bytes(message[8:16], "big"))
        grid = sections[3]
        self.assertEqual(len(grid), 72)
        self.assertEqual(int.from_bytes(grid[12:14], "big"), 0)
        self.assertEqual((int.from_bytes(grid[30:34], "big"), int.from_bytes(grid[34:38], "big")), (9, 7))
        # The first point 40°N 358°E, the last 43°N 2°E, steps of 0.5°,
        # rows south to north.
        self.assertEqual(
            [int.from_bytes(grid[offset : offset + 4], "big") for offset in (46, 50, 55, 59, 63, 67)],
            [40_000_000, 358_000_000, 43_000_000, 2_000_000, 500_000, 500_000],
        )
        self.assertEqual(grid[71], 0x40)
        np.testing.assert_array_equal(np.frombuffer(sections[7], dtype=">f4", offset=5), values)

    def test_a_negative_latitude_is_sign_and_magnitude(self) -> None:
        self.assertEqual(icon._micro_degrees(-1.5), (0x80000000 | 1_500_000).to_bytes(4, "big"))


class MatcherTests(unittest.TestCase):
    def test_the_header_index_finds_every_input_in_source_order(self) -> None:
        for path, expected in zip(FIXTURE_FRAMES, (7, 7)):
            frames = grib2.inspect_grib_fast(path, ICONEU.input_variable_ids, optional_ids=("gust", "orog"))
            self.assertEqual(len(frames), expected, path.name)
            present = [variable_id for variable_id in ICONEU.input_variable_ids if variable_id in frames]
            self.assertEqual([frames[variable_id].band for variable_id in present], list(range(1, expected + 1)))
        step = grib2.inspect_grib_fast(FIXTURE_FRAMES[1], ICONEU.input_variable_ids, optional_ids=("orog",))
        self.assertEqual(step["tp"].unit, "kg/(m^2*s)", "AIFS's millimetre accumulation")
        self.assertEqual(step["tcdc"].unit, "%")
        self.assertEqual(step["gust"].lead_seconds, 3600)

    def test_the_records_are_what_the_alternates_say(self) -> None:
        by_band = {message.band: message for message in grib2.index_messages(FIXTURE_FRAMES[1])}
        frames = grib2.inspect_grib_fast(FIXTURE_FRAMES[1], ICONEU.input_variable_ids, optional_ids=("orog",))
        tp = by_band[frames["tp"].band]
        self.assertEqual(
            (tp.parameter_category, tp.parameter_number, tp.level_type, tp.statistical_process), (1, 52, 1, 1)
        )
        gust = by_band[frames["gust"].band]
        self.assertEqual(
            (gust.parameter_number, gust.level_type, gust.level_value, gust.statistical_process), (22, 103, 10.0, 2)
        )
        clct = by_band[frames["tcdc"].band]
        self.assertEqual((clct.parameter_category, clct.parameter_number, clct.level_type), (6, 1, 1))
        analysis = {message.band: message for message in grib2.index_messages(FIXTURE_FRAMES[0])}
        terrain = grib2.inspect_grib_fast(FIXTURE_FRAMES[0], ("orog",))["orog"]
        hsurf = analysis[terrain.band]
        self.assertEqual((hsurf.parameter_category, hsurf.parameter_number, hsurf.level_type), (3, 6, 1))
        self.assertEqual(terrain.unit, "m", "metres as they are, not a geopotential")

    @requires_gdalinfo
    def test_gdalinfo_agrees_with_the_header_index(self) -> None:
        assert_gdalinfo_agrees(self, ((path, ICONEU.input_variable_ids, ("gust", "orog")) for path in FIXTURE_FRAMES))


class ConversionTests(unittest.TestCase):
    """The two-frame fixture through the reference pipeline: the module's
    reference build, which the parity case compares the wheel's against."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.output = REFERENCE.run_directory
        _, cls.report = REFERENCE.get()

    def test_every_published_bundle_is_written(self) -> None:
        manifest = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(manifest["model"], "ICON-EU")
        self.assertEqual(manifest["product"], "iconeu")
        self.assertEqual([bundle["variable"] for bundle in manifest["bundles"]], list(published_bundle_ids(ICONEU)))
        self.assertEqual(self.report["videos"], [])

    def test_the_regional_grid_keeps_its_power_of_two_step(self) -> None:
        grid = stored_bundle(self.output, "tmp2m").metadata["grid"]
        self.assertEqual((grid["width"], grid["height"]), (80, 80))
        self.assertEqual((grid["longitudeStep"], grid["latitudeStep"]), (0.0625, -0.0625))
        self.assertEqual((grid["firstLongitude"], grid["firstLatitude"]), (6.5, 48.0))

    def test_the_rate_is_the_first_hour_s_total(self) -> None:
        bundle = stored_bundle(self.output, "prate")
        metadata = bundle.metadata
        self.assertEqual(
            metadata["time"], {"unitSeconds": 3600, "firstFrameOffset": 1, "frameCount": 1, "frameStep": 1}
        )
        self.assertEqual(metadata["variables"][0]["parameter"]["typeOfStatisticalProcessing"], 0)
        codes = bundle.decode_plane(1, 1)
        rates = quantize.PROFILES["quality"]["prate"].decode(codes)
        # The window's wettest cell has 9.7 mm in the first hour.
        self.assertGreater(float(rates.max()), 8.0)
        self.assertLess(float(rates.max()), 11.0)

    def test_the_gust_starts_at_the_first_step(self) -> None:
        metadata = stored_bundle(self.output, "gust").metadata
        self.assertEqual(metadata["time"]["firstFrameOffset"], 1)
        self.assertEqual(metadata["variables"][0]["parameter"]["typeOfStatisticalProcessing"], 2)
        tmp2m = stored_bundle(self.output, "tmp2m").metadata
        self.assertEqual(tmp2m["time"], {"unitSeconds": 3600, "firstFrameOffset": 0, "frameCount": 2, "frameStep": 1})

    def test_the_terrain_is_one_frame_in_metres(self) -> None:
        bundle = stored_bundle(self.output, "orog")
        self.assertEqual(bundle.metadata["time"]["frameCount"], 1)
        heights = quantize.PROFILES["quality"]["orog"].decode(bundle.decode_plane(1, 0))
        # The window holds the Ligurian Sea and the western Alps: sea level
        # within a codebook step, and the model's Alps well above 2 km.
        self.assertLess(float(heights.min()), 40.0)
        self.assertGreater(float(heights.max()), 2000.0)
        self.assertLess(float(heights.max()), 4810.0)


class NativeParityTests(ParityCase, unittest.TestCase):
    """The same two frames through both encoders, byte for byte."""

    reference = REFERENCE
    expect = (store_path("iconeu.2026102512", "prate"), store_path("iconeu.2026102512", "wind10m", "ugrd10m"))


if __name__ == "__main__":
    unittest.main()
