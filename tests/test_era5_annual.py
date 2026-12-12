"""``xue era5-annual``: the annual mean 2 m temperature anomaly of a run of
years, from monthly means.

The arithmetic (``xuebuild/era5/annual.py``) is held to answers worked by
hand on grids of a few rows: the days of each month as weights, the area
weights of rows that stand for bands of latitude, and the rounding of the
area means. The variable, ``tmpa2m``, is held to its registration: in the
registry, and named by no source. The case (``xuebuild/era5/annualcase.py``)
is written from a synthetic record on a 9 x 16 grid into a scratch directory
and read back with the repository's own store reader; its metadata, manifest
and store documents are held to the schemas in ``docs/schemas/``.
"""

from __future__ import annotations

import contextlib
import io
import json
import math
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from tests._support import FIXTURES
from tests.jsonschemas import check
from xuebuild import cli, registry, zarrstore
from xuebuild.common import crc32_hex
from xuebuild.era5 import annual, annualcase
from xuebuild.era5.series import Era5Error
from xuebuild.manifest import validate_bin_manifest
from xuebuild.poster import decode_poster
from xuebuild.quantize import PROFILES, SERIES_CODEBOOK_TABLE
from xuebuild.showcase import collect_catalog, validate_catalog_entry
from xuebuild.sources import source_spec
from xuebuild.variables import variable_spec

HEIGHT, WIDTH = 9, 16
FIRST_YEAR, LAST_YEAR = 1979, 1981
CASE_ID = "global-warming-1979-2025"


def sine(degrees: float) -> float:
    return math.sin(math.radians(degrees))


def synthetic_monthly() -> np.ndarray:
    """Three years of monthly means on the 9 x 16 grid, in degrees Celsius:
    warm at the equator, a season that turns with the hemisphere, and a
    warming from one year to the next that is largest at 0°E and smallest at
    180°, so that a plane turned half way round is another plane."""
    latitude = np.linspace(90.0, -90.0, HEIGHT)[:, None]
    longitude = np.arange(WIDTH)[None, :] * (360.0 / WIDTH)
    base = 28.0 * np.cos(np.radians(latitude)) - 20.0 + 1.5 * np.sin(np.radians(longitude))
    warming = 0.5 + 0.4 * np.cos(np.radians(longitude)) + 0.3 * np.sin(np.radians(latitude))
    months = []
    for month in range(36):
        season = 6.0 * np.cos(2 * np.pi * (month % 12) / 12) * np.sin(np.radians(latitude))
        months.append(base + season + warming * (month // 12))
    return np.stack(months)


def synthetic_record() -> annual.AnnualRecord:
    return annual.annual_record(synthetic_monthly(), FIRST_YEAR, LAST_YEAR)


def short_prose() -> dict:
    """The shipped prose, over the synthetic record's three years."""
    return {**annualcase.load_prose(), "years": [FIRST_YEAR, LAST_YEAR]}


class AnnualMeanTests(unittest.TestCase):
    def test_a_month_weighs_by_its_days(self) -> None:
        self.assertEqual(annual.month_days(2001).tolist(), [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])
        self.assertEqual(annual.month_days(2000)[1], 29)
        self.assertEqual(annual.month_days(1900)[1], 28)
        # Month m holds the value m: the sum of m x days is 2017 in a common
        # year and one February day more, 2018, in a leap year.
        months = np.arange(12, dtype=np.float64)[:, None, None] * np.ones((12, 2, 3))
        np.testing.assert_allclose(annual.annual_mean(months, 2001), np.full((2, 3), 2017 / 365), rtol=1e-15)
        np.testing.assert_allclose(annual.annual_mean(months, 2000), np.full((2, 3), 2018 / 366), rtol=1e-15)

    def test_february_counts_twenty_nine_days_in_a_leap_year(self) -> None:
        months = np.zeros((12, 1, 2))
        months[1] = 366.0
        np.testing.assert_allclose(annual.annual_mean(months, 2000), [[29.0, 29.0]], rtol=1e-15)
        months[1] = 365.0
        np.testing.assert_allclose(annual.annual_mean(months, 2001), [[28.0, 28.0]], rtol=1e-15)

    def test_a_scale_is_applied_before_the_mean(self) -> None:
        tenths = np.full((12, 1, 1), 153, dtype=np.int16)
        mean = annual.annual_mean(tenths, 2001, scale=0.1)
        self.assertEqual(mean.dtype, np.float64)
        np.testing.assert_allclose(mean, [[15.3]], rtol=1e-14)

    def test_the_years_are_cut_twelve_months_at_a_time(self) -> None:
        # 2000 holds 1 everywhere and 2001 holds 3.
        monthly = np.concatenate([np.full((12, 2, 2), 1.0), np.full((12, 2, 2), 3.0)])
        means = annual.annual_means(monthly, 2000, 2001)
        self.assertEqual(means.shape, (2, 2, 2))
        np.testing.assert_allclose(means[0], 1.0, rtol=1e-15)
        np.testing.assert_allclose(means[1], 3.0, rtol=1e-15)

    def test_the_anomaly_is_against_the_mean_of_the_years_asked_for(self) -> None:
        monthly = np.concatenate([np.full((12, 2, 2), 1.0), np.full((12, 2, 2), 3.0), np.full((12, 2, 2), 8.0)])
        record = annual.annual_record(monthly, 2000, 2002)
        np.testing.assert_allclose(record.period, 4.0, rtol=1e-15)
        np.testing.assert_allclose(record.anomaly(0), -3.0, rtol=1e-15)
        np.testing.assert_allclose(record.anomalies[:, 0, 0], [-3.0, -1.0, 4.0], rtol=1e-15)
        self.assertEqual((record.first_year, record.last_year), (2000, 2002))
        # Each year weighs the same, whatever its days.
        np.testing.assert_allclose(annual.period_mean(record.annual), (1.0 + 3.0 + 8.0) / 3, rtol=1e-15)

    def test_a_record_that_is_not_those_years_is_refused(self) -> None:
        for monthly, first, last in (
            (np.zeros((13, 2, 2)), 2000, 2000),
            (np.zeros((24, 2, 2)), 2000, 2002),
            (np.zeros((24, 2, 2)), 2001, 2000),
            (np.zeros((24, 2)), 2000, 2001),
        ):
            with self.subTest(shape=monthly.shape, years=(first, last)), self.assertRaises(Era5Error):
                annual.annual_means(monthly, first, last)
        with self.assertRaises(Era5Error):
            annual.annual_mean(np.zeros((11, 2, 2)), 2000)


class AreaMeanTests(unittest.TestCase):
    """Five rows are 45° apart: the poles, 45°N, the equator and 45°S, each
    standing for the band 22.5° either side, the polar rows for the caps
    past 67.5°."""

    CAP = 1.0 - sine(67.5)
    MIDDLE = sine(67.5) - sine(22.5)
    EQUATOR = 2 * sine(22.5)

    def test_a_row_weighs_as_the_sines_of_its_bands_edges(self) -> None:
        weights = annual.row_weights(5)
        np.testing.assert_allclose(weights, [self.CAP, self.MIDDLE, self.EQUATOR, self.MIDDLE, self.CAP], rtol=1e-14)
        # The whole sphere: sin 90° - sin -90°.
        self.assertAlmostEqual(weights.sum(), 2.0, places=14)
        np.testing.assert_allclose(weights[:3], [0.0761204675, 0.5411961001, 0.7653668647], atol=5e-11)

    def test_a_limit_on_a_rows_centre_takes_half_its_band(self) -> None:
        north = annual.row_weights(5, 0.0, 90.0)
        np.testing.assert_allclose(north, [self.CAP, self.MIDDLE, sine(22.5), 0.0, 0.0], rtol=1e-14, atol=1e-16)
        self.assertAlmostEqual(north.sum(), 1.0, places=14)
        # A limit inside a band takes the part of it on the near side.
        tropics = annual.row_weights(5, -10.0, 30.0)
        np.testing.assert_allclose(
            tropics, [0.0, sine(30.0) - sine(22.5), sine(22.5) - sine(-10.0), 0.0, 0.0], rtol=1e-13, atol=1e-16
        )

    def test_the_reanalysis_grid_is_a_quarter_degree_with_half_rows_at_the_poles(self) -> None:
        weights = annual.row_weights(721)
        self.assertAlmostEqual(weights[0], 1.0 - sine(89.875), places=14)
        self.assertAlmostEqual(weights[360], 2 * sine(0.125), places=14)
        self.assertAlmostEqual(weights.sum(), 2.0, places=12)
        # 66° and 30° are row centres (rows 96 and 240): each band takes its half.
        belt = annual.row_weights(721, 30.0, 66.0)
        self.assertAlmostEqual(belt[96], sine(66.0) - sine(65.875), places=14)
        self.assertAlmostEqual(belt[240], sine(30.125) - sine(30.0), places=14)
        self.assertEqual((belt[95], belt[241]), (0.0, 0.0))
        self.assertAlmostEqual(belt.sum(), sine(66.0) - sine(30.0), places=12)

    def test_the_mean_takes_every_column_of_a_row_alike(self) -> None:
        field = np.array([10.0, 20.0, 30.0, 40.0, 50.0])[:, None] + np.array([-3.0, -1.0, 1.0, 3.0])[None, :]
        # The weights are the same either side of the equator, so the globe is the middle row.
        self.assertAlmostEqual(float(annual.area_mean(field)), 30.0, places=12)
        expected = 10.0 * self.CAP + 20.0 * self.MIDDLE + 30.0 * sine(22.5)
        self.assertAlmostEqual(float(annual.area_mean(field, 0.0, 90.0)), expected, places=12)
        self.assertAlmostEqual(expected, 23.0656296, places=6)
        # One value a leading index.
        stack = np.stack([field, field + 1.0])
        np.testing.assert_allclose(annual.area_mean(stack), [30.0, 31.0], rtol=1e-13)

    def test_the_bands_tile_the_globe_from_north_to_south(self) -> None:
        self.assertEqual(annual.BANDS, ((66, 90), (30, 66), (-30, 30), (-66, -30), (-90, -66)))
        record = synthetic_record()
        self.assertEqual(record.global_mean.shape, (3,))
        self.assertEqual(record.band_means.shape, (5, 3))
        for index, (south, north) in enumerate(annual.BANDS):
            np.testing.assert_allclose(
                record.band_means[index], annual.area_mean(record.annual, south, north), rtol=1e-13
            )
        shares = np.array([(sine(north) - sine(south)) / 2 for south, north in annual.BANDS])
        np.testing.assert_allclose(shares @ record.band_means, record.global_mean, rtol=1e-12)
        np.testing.assert_allclose(record.global_mean, annual.area_mean(record.annual), rtol=1e-13)

    def test_a_band_outside_the_sphere_is_refused(self) -> None:
        for south, north in ((10.0, 10.0), (20.0, 10.0), (-91.0, 0.0), (0.0, 90.5)):
            with self.subTest(band=(south, north)), self.assertRaises(Era5Error):
                annual.row_weights(5, south, north)
        with self.assertRaises(Era5Error):
            annual.row_weights(1)


class RoundingTests(unittest.TestCase):
    def test_a_half_goes_to_the_even_thousandth(self) -> None:
        self.assertEqual(annual.round_mean(13.9535), 13.954)
        self.assertEqual(annual.round_mean(13.9525), 13.952)
        self.assertEqual(annual.round_mean(0.0005), 0.0)
        self.assertEqual(annual.round_mean(0.0015), 0.002)
        self.assertEqual(annual.round_mean(-13.9535), -13.954)
        self.assertEqual(annual.round_mean(14.9826), 14.983)
        self.assertEqual(annual.round_mean(14.9824), 14.982)

    def test_a_half_reached_from_either_side_is_the_same_half(self) -> None:
        # A sum that is a half in exact arithmetic lands a few units of the
        # last place to one side of it; both sides round as the half does.
        self.assertEqual(annual.round_mean(13.953499999999998), 13.954)
        self.assertEqual(annual.round_mean(13.953500000000002), 13.954)
        self.assertEqual(annual.round_mean(13.952499999999999), 13.952)
        self.assertEqual(annual.round_mean(13.952500000000001), 13.952)
        # A difference at 1e-8 is a difference.
        self.assertEqual(annual.round_mean(13.95250001), 13.953)

    def test_a_negative_zero_is_zero(self) -> None:
        self.assertEqual(math.copysign(1.0, annual.round_mean(-0.0004)), 1.0)


class RecordModuleTests(unittest.TestCase):
    def test_the_module_is_this_text(self) -> None:
        record = annual.AnnualRecord(
            first_year=2000,
            annual=np.zeros((3, 2, 2)),
            period=np.zeros((2, 2)),
            global_mean=np.array([13.86, 14.0, 13.9535]),
            band_means=np.array(
                [
                    [-12.3456, -12.0, -11.9995],
                    [5.5, 5.25, 5.125],
                    [25.0004, 25.1, 25.25],
                    [9.0, 9.0625, 9.1],
                    [-33.3335, -0.0004, 0.0],
                ]
            ),
        )
        self.assertEqual(
            annual.record_module(record),
            "// Generated by `xue era5-annual --shell web/src/products/climate/record.ts`. Do not edit.\n"
            "\n"
            "/** Area means of the ERA5 annual mean 2 m temperature, in degrees Celsius. */\n"
            "export const CLIMATE_RECORD = {\n"
            "  /** The first and last year, both included. */\n"
            "  period: [2000, 2002],\n"
            "  /** The globe, one value a year from the first. */\n"
            "  global: [13.86, 14, 13.954],\n"
            "  /** Latitude bands, north to south. */\n"
            "  bands: [\n"
            "    { south: 66, north: 90, mean: [-12.346, -12, -12] },\n"
            "    { south: 30, north: 66, mean: [5.5, 5.25, 5.125] },\n"
            "    { south: -30, north: 30, mean: [25, 25.1, 25.25] },\n"
            "    { south: -66, north: -30, mean: [9, 9.062, 9.1] },\n"
            "    { south: -90, north: -66, mean: [-33.334, 0, 0] },\n"
            "  ],\n"
            "} as const;\n",
        )

    def test_the_command_writes_it_where_asked(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "nested" / "record.ts"
            record = synthetic_record()
            annualcase.write_record_module(path, record)
            self.assertEqual(path.read_text(encoding="utf-8"), annual.record_module(record))


class RegistrationTests(unittest.TestCase):
    """``tmpa2m`` is registered and published by no source."""

    def test_it_is_the_temperature_anomaly_at_2_m(self) -> None:
        spec = variable_spec("tmpa2m")
        self.assertEqual(spec.label, "2 meter temperature anomaly")
        self.assertEqual(
            spec.parameter_metadata(),
            {
                "discipline": 0,
                "parameterCategory": 0,
                "parameterNumber": 9,
                "typeOfFirstFixedSurface": 103,
                "scaleFactorOfFirstFixedSurface": 0,
                "scaledValueOfFirstFixedSurface": 2,
            },
        )
        self.assertIsNone(spec.grib2_statistical)
        self.assertEqual((spec.predictor, spec.companions), ("raw", ("poster",)))
        # No GRIB band carries it: the command writes its codes.
        self.assertEqual((spec.grib_element, spec.gdal_rules), ("", ()))

    def test_its_unit_and_rule_are_the_temperature_spreads(self) -> None:
        spec, spread = variable_spec("tmpa2m"), variable_spec("tmp850sd")
        self.assertEqual(spec.output_unit, "°C")
        self.assertEqual(spec.output_unit, spread.output_unit)
        # A difference of temperatures is the same number in kelvin and in
        # degrees Celsius: either spelling is taken as it is.
        self.assertEqual(spec.conversion, spread.conversion)

    def test_every_profile_has_its_codebook_and_the_series_store_none_of_its_own(self) -> None:
        quality = {
            "type": "linear",
            "offset": -8.0,
            "scale": 0.0625,
            "minimumCode": 0,
            "maximumCode": 254,
            "nodataCode": 255,
        }
        self.assertEqual(PROFILES["quality"]["tmpa2m"].metadata(), quality)
        self.assertEqual(PROFILES["balanced"]["tmpa2m"].metadata(), quality)
        self.assertEqual(PROFILES["compact"]["tmpa2m"].metadata(), {**quality, "scale": 0.125, "maximumCode": 127})
        for profile, codebooks in PROFILES.items():
            with self.subTest(profile=profile):
                codebook = codebooks["tmpa2m"]
                self.assertEqual((codebook.minimum, codebook.maximum), variable_spec("tmpa2m").value_range)
                self.assertEqual(float(codebook.decode(codebook.quantize(np.array([0.0])))[0]), 0.0)
        self.assertNotIn("tmpa2m", SERIES_CODEBOOK_TABLE)

    def test_no_source_and_no_bundle_names_it(self) -> None:
        document = registry.document()
        self.assertIn("tmpa2m", document["variables"])
        self.assertNotIn('"tmpa2m"', json.dumps(document["bundles"]))
        for source_id, source in document["sources"].items():
            with self.subTest(source=source_id):
                self.assertNotIn('"tmpa2m"', json.dumps(source))
        # So a build of the reanalysis hands the wheel a document without it.
        self.assertNotIn("tmpa2m", json.loads(registry.source_document_json("era5"))["variables"])


class CaseStoreTests(unittest.TestCase):
    """The stores, poster and manifest of the synthetic record."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.case_dir = Path(cls.scratch.name) / "showcase" / CASE_ID
        cls.record = synthetic_record()
        cls.codes = annualcase.anomaly_codes(cls.record)
        cls.manifest = annualcase.write_stores(cls.case_dir, FIRST_YEAR, cls.codes, tile=(48, 52))

    def test_the_codes_are_the_anomaly_from_180_west(self) -> None:
        self.assertEqual(len(self.codes), 3)
        half = WIDTH // 2
        for index, plane in enumerate(self.codes):
            self.assertEqual((plane.dtype, plane.shape), (np.uint8, (HEIGHT, WIDTH)))
            anomaly = self.record.anomaly(index)
            # The record's first column is 0°E, half way along a published row;
            # its column at 180° is the published row's first.
            np.testing.assert_array_equal(plane[:, half:], annualcase.CODEBOOK.quantize(anomaly[:, :half]))
            np.testing.assert_array_equal(plane[:, :half], annualcase.CODEBOOK.quantize(anomaly[:, half:]))
            # A code is within half a step of its value.
            np.testing.assert_allclose(
                annualcase.CODEBOOK.decode(plane), np.roll(anomaly, half, axis=1), rtol=0, atol=0.03125 + 1e-12
            )
        # The last year is warmest at 0°E, so the two halves of a row differ.
        self.assertGreater(int(self.codes[2][4, half]), int(self.codes[2][4, 0]))
        self.assertEqual(int(self.codes[1][4, half]), 128)

    def test_the_codebook_is_the_registered_sixteenth_of_a_degree_about_zero(self) -> None:
        self.assertIs(annualcase.CODEBOOK, PROFILES[annualcase.PROFILE]["tmpa2m"])
        self.assertEqual(
            annualcase.CODEBOOK.metadata(),
            {
                "type": "linear",
                "offset": -8.0,
                "scale": 0.0625,
                "minimumCode": 0,
                "maximumCode": 254,
                "nodataCode": 255,
            },
        )
        self.assertEqual(
            annualcase.CODEBOOK.decode(np.array([0, 128, 254], dtype=np.uint8)).tolist(), [-8.0, 0.0, 7.875]
        )
        self.assertEqual(annualcase.CODEBOOK.quantize(np.array([-20.0, 0.0, 20.0])).tolist(), [0, 128, 254])

    def test_both_stores_read_back_as_the_codes(self) -> None:
        for name in ("tmpa2m.zarr", "tmpa2m.series.zarr"):
            with self.subTest(store=name):
                frames = zarrstore.read_frames(self.case_dir / name, "tmpa2m")
                self.assertEqual(len(frames), 3)
                for frame, plane in zip(frames, self.codes):
                    np.testing.assert_array_equal(frame, plane)
        np.testing.assert_array_equal(zarrstore.read_plane(self.case_dir / "tmpa2m.zarr", "tmpa2m", 2), self.codes[2])

    def test_the_metadata_says_what_the_registry_says_the_variable_is(self) -> None:
        source = source_spec("era5")
        metadata = zarrstore.bundle_metadata(self.case_dir / "tmpa2m.zarr")
        check("bundle-metadata", metadata)
        self.assertEqual(metadata, zarrstore.bundle_metadata(self.case_dir / "tmpa2m.series.zarr"))
        self.assertEqual(metadata["schemaVersion"], 3)
        self.assertEqual((metadata["model"], metadata["product"]), (source.manifest_model, source.product))
        self.assertEqual((metadata["runTime"], metadata["profile"]), ("1979-01-01T00:00:00Z", "quality"))
        self.assertEqual(
            metadata["time"], {"unitSeconds": 3600, "firstFrameOffset": 0, "frameCount": 3, "frameStep": 1}
        )
        grid = metadata["grid"]
        self.assertEqual((grid["width"], grid["height"]), (WIDTH, HEIGHT))
        self.assertEqual((grid["firstLongitude"], grid["firstLatitude"]), (-180.0, 90.0))
        self.assertEqual((grid["longitudeStep"], grid["latitudeStep"]), (22.5, -22.5))
        self.assertTrue(grid["wrapLongitude"])
        self.assertEqual(
            metadata["variables"],
            [
                {
                    "numericId": 1,
                    "id": "tmpa2m",
                    "label": "2 meter temperature anomaly",
                    "unit": "°C",
                    "parameter": {
                        "discipline": 0,
                        "parameterCategory": 0,
                        "parameterNumber": 9,
                        "typeOfFirstFixedSurface": 103,
                        "scaleFactorOfFirstFixedSurface": 0,
                        "scaledValueOfFirstFixedSurface": 2,
                    },
                    "quantization": annualcase.CODEBOOK.metadata(),
                }
            ],
        )
        spec = variable_spec("tmpa2m")
        (variable,) = metadata["variables"]
        self.assertEqual(
            (variable["label"], variable["unit"], variable["parameter"]),
            (spec.label, spec.output_unit, spec.parameter_metadata()),
        )

    def test_the_reanalysis_grid_is_published_from_180_west(self) -> None:
        (width, height), _tile = source_spec("era5").family_grid(None)
        grid = annualcase.published_grid(height, width)
        self.assertEqual((grid.width, grid.height), (1440, 721))
        self.assertEqual((grid.first_longitude, grid.first_latitude), (-180.0, 90.0))
        self.assertEqual((grid.longitude_step, grid.latitude_step), (0.25, -0.25))
        self.assertTrue(grid.wraps)
        self.assertEqual(grid.column_roll, 0)

    def test_both_stores_take_the_registered_predictor_which_is_none(self) -> None:
        for name in ("tmpa2m.zarr", "tmpa2m.series.zarr"):
            with self.subTest(store=name):
                group = zarrstore.read_json(self.case_dir / name / "zarr.json")
                array = zarrstore.read_json(self.case_dir / name / "tmpa2m" / "zarr.json")
                check("store-group", group)
                check("store-array", array)
                self.assertEqual(array["attributes"]["xue"]["predictor"], variable_spec("tmpa2m").predictor)
                self.assertEqual(array["attributes"]["xue"]["predictor"], "raw")
                self.assertEqual(array["data_type"], "uint8")
                chain = [codec["name"] for codec in array["codecs"][0]["configuration"]["codecs"]]
                self.assertEqual(chain, ["bytes", "zstd"])
                self.assertEqual(array["shape"], [3, HEIGHT, WIDTH])
        # A cell's whole series is one inner chunk of the series store.
        series = zarrstore.read_json(self.case_dir / "tmpa2m.series.zarr" / "tmpa2m" / "zarr.json")
        self.assertEqual(series["codecs"][0]["configuration"]["chunk_shape"], [3, 8, 8])

    def test_the_manifest_names_the_stores_and_the_poster(self) -> None:
        source = source_spec("era5")
        on_disk = json.loads((self.case_dir / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(on_disk, self.manifest)
        check("manifest", on_disk)
        validate_bin_manifest(on_disk, expected_hours=2, require_core_variables=False)
        self.assertEqual((on_disk["model"], on_disk["product"]), (source.manifest_model, source.product))
        self.assertEqual((on_disk["runTime"], on_disk["forecastHours"]), ("1979-01-01T00:00:00Z", 2))
        (bundle,) = on_disk["bundles"]
        self.assertEqual(bundle["variable"], "tmpa2m")
        self.assertNotIn("path", bundle)
        self.assertEqual(bundle["grid"], zarrstore.bundle_metadata(self.case_dir / "tmpa2m.zarr")["grid"])
        for key, name in (("zarr", "tmpa2m.zarr"), ("series", "tmpa2m.series.zarr")):
            self.assertEqual(bundle[key]["path"], name)
            self.assertEqual(bundle[key]["byteLength"], zarrstore.store_byte_length(self.case_dir / name))
            group = (self.case_dir / name / "zarr.json").read_bytes()
            self.assertEqual(bundle[key]["crc32"], crc32_hex(group))

    def test_the_poster_is_the_first_year_at_half_resolution(self) -> None:
        poster = self.manifest["bundles"][0]["poster"]
        self.assertEqual((poster["path"], poster["width"], poster["height"]), ("tmpa2m.poster.bin", 8, 5))
        payload = (self.case_dir / poster["path"]).read_bytes()
        self.assertEqual((len(payload), crc32_hex(payload)), (poster["byteLength"], poster["crc32"]))
        np.testing.assert_array_equal(decode_poster(payload, 8, 5), self.codes[0][::2, ::2])
        # The last year's plane is another picture.
        self.assertFalse(np.array_equal(self.codes[0][::2, ::2], self.codes[-1][::2, ::2]))
        metadata = json.loads(poster["metadataJson"])
        check("bundle-metadata", metadata)
        full = zarrstore.bundle_metadata(self.case_dir / "tmpa2m.zarr")
        self.assertEqual((metadata["time"], metadata["variables"]), (full["time"], full["variables"]))
        self.assertEqual((metadata["grid"]["width"], metadata["grid"]["longitudeStep"]), (8, 45.0))

    def test_a_record_that_cannot_be_a_case_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(Era5Error):
                annualcase.write_stores(Path(directory) / "one", FIRST_YEAR, self.codes[:1], tile=(48, 52))
        odd = annual.annual_record(np.zeros((24, 3, 5)), 2000, 2001)
        with self.assertRaises(Era5Error):
            annualcase.anomaly_codes(odd)


class CaseRowTests(unittest.TestCase):
    """The catalog row, written from the manifest on disk and the prose."""

    def setUp(self) -> None:
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.case_dir = self.root / "showcase" / CASE_ID

    def test_the_whole_case_is_written_under_the_data_root(self) -> None:
        entry = annualcase.write_case(self.root, synthetic_record(), short_prose())
        self.assertEqual(
            sorted(path.name for path in self.case_dir.iterdir()),
            ["case.json", "manifest.json", "tmpa2m.poster.bin", "tmpa2m.series.zarr", "tmpa2m.zarr"],
        )
        self.assertEqual(json.loads((self.case_dir / "case.json").read_text(encoding="utf-8")), entry)
        validate_catalog_entry(entry)
        prose = annualcase.load_prose()
        manifest_bytes = (self.case_dir / "manifest.json").read_bytes()
        manifest = json.loads(manifest_bytes)
        self.assertEqual(
            entry,
            {
                "id": CASE_ID,
                "title": prose["title"],
                "summary": prose["summary"],
                "modelId": "era5",
                "model": "ERA5",
                "product": "reanalysis-single-levels",
                "run": "1979010100",
                "runTime": "1979-01-01T00:00:00Z",
                "forecastHours": 2,
                "bbox": [-180.0, -90.0, 180.0, 90.0],
                "dataBbox": [-180.0, -90.0, 157.5, 90.0],
                "grid": {"width": WIDTH, "height": HEIGHT},
                "variables": ["tmpa2m"],
                "defaultVariable": "tmpa2m",
                "manifestPath": f"showcase/{CASE_ID}/manifest.json",
                "manifestCrc32": crc32_hex(manifest_bytes),
                "byteLength": manifest["bundles"][0]["zarr"]["byteLength"],
                "tags": prose["tags"],
                "credit": prose["credit"],
                "timeline": "yearly",
            },
        )

    def test_the_catalog_collects_the_row_from_disk(self) -> None:
        entry = annualcase.write_case(self.root, synthetic_record(), short_prose())
        catalog = collect_catalog(self.root)
        self.assertEqual(catalog["cases"], [entry])

    def test_the_row_is_rewritten_from_the_manifest_alone(self) -> None:
        prose = short_prose()
        annualcase.write_case(self.root, synthetic_record(), prose)
        before = {
            path.relative_to(self.case_dir).as_posix(): path.read_bytes()
            for path in sorted(self.case_dir.rglob("*"))
            if path.is_file() and path.name != "case.json"
        }
        reworded = {**prose, "title": {**prose["title"], "en": "Another title"}, "tags": ["climate"]}
        entry = annualcase.write_sidecar(self.root, reworded)
        self.assertEqual((entry["title"]["en"], entry["tags"]), ("Another title", ["climate"]))
        self.assertEqual(json.loads((self.case_dir / "case.json").read_text(encoding="utf-8")), entry)
        after = {
            path.relative_to(self.case_dir).as_posix(): path.read_bytes()
            for path in sorted(self.case_dir.rglob("*"))
            if path.is_file() and path.name != "case.json"
        }
        self.assertEqual(after, before)

    def test_prose_of_other_years_is_refused_before_anything_is_written(self) -> None:
        with self.assertRaises(Era5Error):
            annualcase.write_case(self.root, synthetic_record(), annualcase.load_prose())
        self.assertFalse(self.case_dir.exists())

    def test_a_row_needs_the_case_it_describes(self) -> None:
        with self.assertRaises(Era5Error):
            annualcase.write_sidecar(self.root, short_prose())
        annualcase.write_stores(self.case_dir, FIRST_YEAR, annualcase.anomaly_codes(synthetic_record()), tile=(48, 52))
        # The stores are of 1979-1981; the shipped prose describes 1979-2025.
        with self.assertRaises(Era5Error):
            annualcase.write_sidecar(self.root)


class ProseTests(unittest.TestCase):
    def test_the_shipped_prose_is_in_every_locale(self) -> None:
        prose = annualcase.load_prose()
        locales = json.loads((FIXTURES / "locales.json").read_text(encoding="utf-8"))
        self.assertEqual((prose["id"], prose["years"]), (CASE_ID, [1979, 2025]))
        for key in ("title", "summary"):
            self.assertEqual(sorted(prose[key]), sorted(locales))
            for locale in locales:
                self.assertTrue(prose[key][locale].strip(), f"{key} {locale}")
        self.assertIn("Contains modified Copernicus Climate Change Service information", prose["credit"])
        self.assertTrue(prose["tags"])

    def test_prose_missing_a_locale_or_a_field_is_refused(self) -> None:
        prose = annualcase.load_prose()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "case.json"
            for broken in (
                {**prose, "title": {key: text for key, text in prose["title"].items() if key != "ne"}},
                {**prose, "summary": {**prose["summary"], "ar": " "}},
                {key: value for key, value in prose.items() if key != "credit"},
                {**prose, "years": [1979]},
                {**prose, "tags": "climate"},
            ):
                path.write_text(json.dumps(broken), encoding="utf-8")
                with self.assertRaises(Era5Error):
                    annualcase.load_prose(path)


def _zarr():
    try:
        import zarr
    except ImportError as exc:
        raise unittest.SkipTest(f"zarr-python is not installed ({exc})") from exc
    return zarr


class MonthlyArrayTests(unittest.TestCase):
    """Reading the monthly means, on a grid the source is made to name so
    that the array stays small."""

    def setUp(self) -> None:
        self.zarr = _zarr()
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        small = SimpleNamespace(family_grid=lambda family: ((WIDTH, HEIGHT), (48, 52)))
        patch = mock.patch.object(annualcase, "source_spec", return_value=small)
        patch.start()
        self.addCleanup(patch.stop)

    def array(self, name: str, values: np.ndarray, **attributes: float):
        array = self.zarr.create_array(
            str(self.root / name), shape=values.shape, chunks=values.shape, dtype=values.dtype
        )
        array[:] = values
        array.attrs.update(attributes)
        return self.root / name

    def test_packed_tenths_read_as_degrees_celsius(self) -> None:
        monthly = synthetic_monthly()
        tenths = np.round(monthly * 10).astype(np.int16)
        record = annualcase.read_record(self.array("tenths.zarr", tenths, scale_factor=0.1), FIRST_YEAR, LAST_YEAR)
        expected = annual.annual_record(tenths, FIRST_YEAR, LAST_YEAR, scale=0.1)
        np.testing.assert_array_equal(record.annual, expected.annual)
        # A tenth of a degree a month is within a twentieth of the month's value.
        np.testing.assert_allclose(record.annual, synthetic_record().annual, rtol=0, atol=0.051)
        plain = annualcase.read_record(self.array("plain.zarr", monthly.astype(np.float32)), FIRST_YEAR, LAST_YEAR)
        np.testing.assert_allclose(plain.annual, synthetic_record().annual, atol=1e-4)

    def test_an_array_that_is_not_the_record_is_refused(self) -> None:
        monthly = synthetic_monthly()
        cases = {
            "another grid": (self.array("grid.zarr", monthly[:, :, :8].astype(np.float32)), FIRST_YEAR, LAST_YEAR),
            "other years": (self.array("years.zarr", monthly.astype(np.float32)), FIRST_YEAR, LAST_YEAR + 1),
            "kelvin": (self.array("kelvin.zarr", (monthly + 273.15).astype(np.float32)), FIRST_YEAR, LAST_YEAR),
            "a packing left on": (
                self.array("packed.zarr", np.round(monthly * 10).astype(np.int16)),
                FIRST_YEAR,
                LAST_YEAR,
            ),
            "an offset": (
                self.array("offset.zarr", monthly.astype(np.float32), add_offset=273.15),
                FIRST_YEAR,
                LAST_YEAR,
            ),
            "no scale": (self.array("scale.zarr", monthly.astype(np.float32), scale_factor=0.0), FIRST_YEAR, LAST_YEAR),
            "not an array": (self.root, FIRST_YEAR, LAST_YEAR),
            "nothing there": (self.root / "absent.zarr", FIRST_YEAR, LAST_YEAR),
        }
        holes = monthly.astype(np.float32)
        holes[5, 2, 3] = np.nan
        cases["a hole"] = (self.array("holes.zarr", holes), FIRST_YEAR, LAST_YEAR)
        for label, (path, first, last) in cases.items():
            with self.subTest(label), self.assertRaises(Era5Error):
                annualcase.read_record(path, first, last)


class CommandTests(unittest.TestCase):
    def run_command(self, *argv: str) -> tuple[int, str]:
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            status = cli.main(["era5-annual", *argv])
        return status, stderr.getvalue()

    def test_the_command_is_listed_beside_era5_series(self) -> None:
        names = [name for name, _module, _help in cli.COMMANDS]
        self.assertEqual(names.index("era5-annual"), names.index("era5-series") + 1)
        self.assertEqual(
            dict((name, module) for name, module, _ in cli.COMMANDS)["era5-annual"], "xuebuild.era5.commands"
        )

    def test_a_request_it_cannot_carry_out_is_an_error(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            for argv in (
                ("--output", directory),
                ("--output", directory, "--monthly", directory),
                ("--output", directory, "--monthly", directory, "--years", "1979"),
                ("--output", directory, "--monthly", directory, "--years", "1979-25"),
                ("--output", directory, "--sidecar", "--years", "1979-2025"),
                ("--output", directory, "--sidecar", "--shell", str(Path(directory) / "record.ts")),
                # Nothing is built under the directory, so there is no row to rewrite.
                ("--output", directory, "--sidecar"),
            ):
                with self.subTest(argv=argv):
                    status, message = self.run_command(*argv)
                    self.assertEqual(status, 2)
                    self.assertTrue(message.startswith("error: "), message)
            self.assertEqual(list(Path(directory).iterdir()), [])


if __name__ == "__main__":
    unittest.main()
