"""The airport climate edition (``docs/airport-climate.md``): the statistics
on hand-made readings, and the whole build against the committed golden."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np

from tests import prepare_airport_climate_golden as golden
from xuebuild import stac, stationstore
from xuebuild.airport import climate
from xuebuild.airport.climateschema import AirportClimateError, Edition, parse_years, validate_index
from xuebuild.http import Response

EDITION = Edition(2016, 2025)
TOKYO = ZoneInfo("Asia/Tokyo")


class EditionTest(unittest.TestCase):
    def test_an_edition_names_its_years_and_its_revision(self) -> None:
        self.assertEqual(parse_years("2016-2025").directory, "airport-climate/airport-climate.2016-2025")
        self.assertEqual(parse_years("2016-2025", 2).name, "airport-climate.2016-2025.2")
        self.assertEqual(EDITION.issued, "2026-01-01T00:00:00Z")
        for bad in ("2025-2016", "2016", "16-25"):
            with self.subTest(years=bad), self.assertRaises(AirportClimateError):
                parse_years(bad)


class ReadingsTest(unittest.TestCase):
    def read(self, *rows: tuple[str, str], zone: ZoneInfo = TOKYO) -> np.ndarray:
        return climate.hourly_readings(([["RJTT", *row] for row in rows]), zone, EDITION)

    def test_an_hour_takes_the_report_nearest_it_on_the_local_clock(self) -> None:
        readings = self.read(("2020-01-01 02:40", "5.00"), ("2020-01-01 02:55", "6.00"), ("2020-01-01 03:20", "7.00"))
        self.assertEqual(readings[4, 0, 12], 6.0)
        self.assertEqual(np.isfinite(readings).sum(), 1)

    def test_a_year_begins_on_the_local_clock(self) -> None:
        readings = self.read(("2015-12-31 15:00", "1.00"), ("2025-12-31 15:00", "2.00"))
        self.assertEqual(readings[0, 0, 0], 1.0)
        self.assertEqual(np.isfinite(readings).sum(), 1)

    def test_february_29_reads_as_february_28(self) -> None:
        readings = self.read(("2020-02-29 03:00", "9.00"), ("2020-03-01 03:00", "10.00"))
        self.assertEqual(readings[4, 58, 12], 9.0)
        self.assertEqual(readings[4, 59, 12], 10.0)

    def test_a_missing_or_impossible_temperature_is_no_reading(self) -> None:
        self.assertFalse(np.isfinite(self.read(("2020-01-01 03:00", ""), ("2020-01-01 04:00", "99.00"))).any())


class StatisticsTest(unittest.TestCase):
    def test_whole_degrees_are_spread_over_their_degree(self) -> None:
        values = np.array([10.0] * 50 + [11.0] * 50)
        np.testing.assert_allclose(climate.quantiles(values, 1.0), [9.6, 9.7, 10.0, 10.5, 11.0, 11.3, 11.4], atol=1e-9)

    def test_a_half_rounds_alike_whatever_its_last_bit(self) -> None:
        half = np.array([0.25, 0.35, 12.45])
        for values in (np.nextafter(half, -np.inf), half, np.nextafter(half, np.inf)):
            self.assertEqual(climate._tenths(values).tolist(), [2, 4, 124])

    def test_a_stray_tenth_leaves_a_record_of_whole_degrees(self) -> None:
        readings = np.full((10, 365, 24), 5.0)
        readings[0, 0, 0] = 5.6
        self.assertEqual(climate.resolution(readings), 1.0)
        readings[0] = 5.6
        self.assertEqual(climate.resolution(readings), 0.1)

    def test_a_window_runs_over_the_end_of_the_year(self) -> None:
        readings = np.full((10, 365, 24), np.nan)
        readings[:, 358:] = 4.0
        result = climate.climate_of(readings)
        # January 1 sees the last seven days of December, 70 reports.
        self.assertEqual(result.count[0, 0], 70)
        self.assertEqual(result.temperature[3, 0, 0], 40)
        # January 4 sees four of them, too few.
        self.assertEqual(result.count[0, 3], 40)
        self.assertEqual(result.temperature[3, 0, 3], climate.MISSING)

    def test_a_day_counts_only_when_it_is_whole(self) -> None:
        readings = np.full((10, 365, 24), 10.0)
        readings[:, :, 14] = 20.0
        readings[:, :, 5] = 2.0
        result = climate.climate_of(readings)
        self.assertEqual(result.monthly[0], (20.0, 2.0))
        self.assertEqual(result.daily[:, 100].tolist(), [200, 20])
        readings[:, :, 20:23] = np.nan
        result = climate.climate_of(readings)
        self.assertEqual(result.monthly, [None] * 12)
        self.assertTrue((result.daily == climate.MISSING).all())
        self.assertEqual(result.temperature[3, 14, 100], 200)


class FetchTest(unittest.TestCase):
    def test_a_us_station_is_asked_for_without_its_k(self) -> None:
        self.assertIn("station=JFK&", climate.archive_url("KJFK", EDITION))
        self.assertIn("station=RJTT&", climate.archive_url("RJTT", EDITION))

    def test_reports_on_disk_are_not_fetched_again(self) -> None:
        asked: list[str] = []

        def get(url: str, **_: object) -> Response:
            asked.append(url)
            return Response(200, b"station,valid,tmpc\nRJTT,2016-01-01 00:00,5.00\n")

        with tempfile.TemporaryDirectory() as scratch:
            for _ in range(2):
                climate.fetch_reports(Path(scratch), ["RJTT"], EDITION, get=get)
        self.assertEqual(len(asked), 1)

    def test_an_answer_that_is_not_reports_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as scratch, self.assertRaises(AirportClimateError):
            climate.fetch_reports(Path(scratch), ["RJTT"], EDITION, get=lambda url, **_: Response(200, b"ERROR"))


class GoldenTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.root = Path(scratch.name)
        cls.data = golden.build(cls.root)
        cls.store = golden.EXPECTED / EDITION.directory / climate.STORE_NAME

    def files(self, root: Path) -> list[str]:
        return sorted(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file())

    def test_the_build_is_the_golden(self) -> None:
        self.assertEqual(self.files(self.data), self.files(golden.EXPECTED))
        built = self.data / EDITION.directory / climate.STORE_NAME
        self.assertEqual((built / "zarr.json").read_bytes(), (self.store / "zarr.json").read_bytes())
        # Decoded rather than by the byte: the shards are zstd's, whose
        # version may differ.
        for name in ("temperature", "count", "daily_mean"):
            for station in ("HAAB", "RJTT"):
                with self.subTest(array=name, station=station):
                    np.testing.assert_array_equal(
                        stationstore.read_station(built, name, station),
                        stationstore.read_station(self.store, name, station),
                    )
        index, expected = (
            json.loads((root / EDITION.directory / "index.json").read_text()) for root in (self.data, golden.EXPECTED)
        )
        index["store"].pop("byteLength")
        expected["store"].pop("byteLength")
        self.assertEqual(index, expected)

    def test_an_airport_of_half_days_has_hours_and_no_highs(self) -> None:
        index = json.loads((golden.EXPECTED / EDITION.directory / "index.json").read_text())
        rows = {station["icao"]: station for station in index["stations"]}
        self.assertEqual(rows["HAAB"]["high"], [None] * 12)
        self.assertLess(rows["HAAB"]["coverage"], 0.51)
        self.assertTrue(all(value is not None for value in rows["RJTT"]["high"]))
        hours = (stationstore.read_station(self.store, "temperature", "HAAB")[3, :, 100] != climate.MISSING).sum()
        self.assertEqual(hours, 12)

    def test_a_built_edition_is_not_written_again(self) -> None:
        with self.assertRaisesRegex(AirportClimateError, "never rewritten"):
            climate.build_edition(golden.AIRPORTS, EDITION, self.root / "raw", self.data)

    def test_an_airport_without_reports_on_disk_stops_the_build(self) -> None:
        airport = {**golden.AIRPORTS[0], "icao": "ZZZZ"}
        with self.assertRaisesRegex(AirportClimateError, "ZZZZ"):
            climate.build_edition([airport], Edition(2016, 2025, 2), self.root / "raw", self.data)

    def test_the_collection_states_the_years(self) -> None:
        collection = json.loads((golden.EXPECTED / "airport-climate" / "collection.json").read_text())
        self.assertEqual(
            collection["extent"]["temporal"]["interval"], [["2016-01-01T00:00:00Z", "2025-12-31T23:59:59Z"]]
        )
        item = json.loads((golden.EXPECTED / "airport-climate" / "item.json").read_text())
        self.assertEqual(item["id"], "airport-climate.2016-2025")
        self.assertEqual(item["assets"]["climate"]["href"], "airport-climate.2016-2025/climate.zarr")
        self.assertEqual(item["properties"]["xue:stations"], 2)

    def test_an_item_derives_from_an_edition_directory(self) -> None:
        for path in ("airport-climate/2016/index.json", "airport-climate.2016-2025/index.json"):
            with self.subTest(path=path), self.assertRaises(stac.StacError):
                stac._point_product_directory("airport-climate", path)
        revised = "airport-climate/airport-climate.2016-2025.2"
        self.assertEqual(stac._point_product_directory("airport-climate", f"{revised}/index.json"), revised)

    def test_the_index_refuses_half_a_month(self) -> None:
        index = json.loads((golden.EXPECTED / EDITION.directory / "index.json").read_text())
        index["stations"][1]["low"][0] = None
        with self.assertRaisesRegex(AirportClimateError, "half a month"):
            validate_index(index)


class StationStoreTest(unittest.TestCase):
    def write(self, root: Path, **changes: object) -> dict:
        arguments: dict = {
            "block": {"product": "test"},
            "stations": ["A", "B"],
            "arrays": {"value": stationstore.StationArray(np.arange(6, dtype="<i2").reshape(2, 3), ("hour",), -1)},
            "coordinates": {"hour": stationstore.Coordinate(np.arange(3, dtype="<i2"), "hour")},
        }
        return stationstore.write_station_store(root / "test.zarr", **{**arguments, **changes})

    def test_one_station_reads_back(self) -> None:
        with tempfile.TemporaryDirectory() as scratch:
            descriptor = self.write(Path(scratch))
            store = Path(scratch) / "test.zarr"
            self.assertEqual(descriptor["path"], "test.zarr")
            self.assertEqual(stationstore.read_station(store, "value", "B").tolist(), [3, 4, 5])
            with self.assertRaisesRegex(stationstore.StationStoreError, "no station C"):
                stationstore.read_station(store, "value", "C")

    def test_a_store_that_does_not_fit_together_is_refused(self) -> None:
        cases = {
            "distinct ids": {"stations": ["A", "A"]},
            "station is 2 long": {"stations": ["A", "B", "C"]},
            "not one value per hour": {
                "coordinates": {"hour": stationstore.Coordinate(np.arange(4, dtype="<i2"), "hour")}
            },
            "is not one of": {"arrays": {"value": stationstore.StationArray(np.zeros((2, 3)), ("hour",), 0)}},
        }
        for message, change in cases.items():
            with (
                self.subTest(message),
                tempfile.TemporaryDirectory() as scratch,
                self.assertRaisesRegex(stationstore.StationStoreError, message),
            ):
                self.write(Path(scratch), **change)


if __name__ == "__main__":
    unittest.main()
