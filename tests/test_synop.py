"""The synop product (``xuebuild/synop``): the AMeDAS, DWD and HKO
adapters' readers on the fetched fixture and on constructed input, the
merge, the stations files' byte spans and current values, the validators on
malformed input, the round after the switch from schema v1, and two
consecutive rounds held to a committed golden.
"""

from __future__ import annotations

import copy
import json
import shutil
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path

from tests.prepare_synop_golden import FIXTURES, GENERATED, ROUNDS, build_rounds, pretty
from xuebuild.errors import SynopProductError
from xuebuild.synop import amedas, dwd, hko
from xuebuild.synop.build import build_product, load_previous_index
from xuebuild.synop.schema import (
    ELEMENTS,
    ROW_HEAD,
    ROW_HEAD_V1,
    build_pointer,
    encode_json,
    floor_round,
    parse_round,
    raw_directory,
    read_index,
    read_stations_file,
    round_directory,
    validate_index,
    validate_pointer,
    validate_station_line,
    validate_stations_file,
)
from xuebuild.synop.station import QC_KEY

EXPECTED = FIXTURES / "expected"
V1 = FIXTURES / "v1"
TABLE = json.loads((FIXTURES / "amedas-stations.json").read_text(encoding="utf-8"))
HAS_BUFR_DUMP = shutil.which("bufr_dump") is not None
NETWORK_IDS = ("amedas", "dwd", "hko")


def column(key: str) -> int:
    return len(ROW_HEAD) + ELEMENTS.index(key)


def stations_of(directory: Path, index: dict) -> dict[str, list]:
    """Every station row of a v2 round, by id."""
    rows: dict[str, list] = {}
    for network in index["networks"]:
        for row in read_stations_file(directory, index, network["id"])["stations"]:
            rows[row[0]] = row
    return rows


def line_of(directory: Path, row: list) -> dict:
    network = row[0].split(":")[0]
    body = (directory / f"{network}.jsonl").read_bytes()
    return json.loads(body[row[-2] : row[-2] + row[-1]])


def walked(*entries: tuple) -> list[tuple]:
    """A DWD subset as ``(key, value, units)``, behind a station header."""
    header = [
        ("shortStationName", None, "CCITT IA5"),
        ("blockNumber", 10, "Numeric"),
        ("stationNumber", 393, "Numeric"),
        ("stationOrSiteName", "Lindenberg", "CCITT IA5"),
        ("year", 2026, "a"),
        ("month", 10, "mon"),
        ("day", 5, "d"),
        ("hour", 0, "h"),
        ("minute", 0, "min"),
        ("latitude", 52.2085, "deg"),
        ("longitude", 14.118, "deg"),
        ("heightOfStationGroundAboveMeanSeaLevel", 97.7, "m"),
    ]
    return header + [entry if len(entry) == 3 else (*entry, None) for entry in entries]


class AdapterTest(unittest.TestCase):
    def test_wind_direction_is_sixteen_points_with_calm_as_none(self) -> None:
        self.assertIsNone(amedas.wind_direction(0))
        self.assertEqual(amedas.wind_direction(1), 23)
        self.assertEqual(amedas.wind_direction(4), 90)
        self.assertEqual(amedas.wind_direction(16), 360)
        self.assertIsNone(amedas.wind_direction(17))
        self.assertIsNone(amedas.wind_direction(None))

    def test_only_normal_and_quasi_normal_values_are_kept(self) -> None:
        converted = amedas.convert(
            {
                "temp": [12.3, 0],
                "humidity": [100, 1],
                "pressure": [1000.0, 2],
                "wind": [3.0, 5],
                "precipitation10m": [None, 0],
                "visibility": [20000.0, 6],
                "sun10m": [10, None],
            }
        )
        self.assertEqual(converted["t"], 12.3)
        self.assertEqual(converted["rh"], 100)
        for key in ("p", "ws", "pr", "vis", "sun"):
            self.assertIsNone(converted[key], key)
        # Every code is kept beside the values, the dropped ones included;
        # a cell without a usable code has none.
        self.assertEqual(converted[QC_KEY], {"t": 0, "rh": 1, "p": 2, "ws": 5, "pr": 0, "vis": 6})

    def test_a_value_out_of_range_becomes_null(self) -> None:
        self.assertIsNone(amedas.convert({"temp": [999.0, 0]})["t"])
        self.assertIsNone(amedas.convert({"humidity": [-5, 0]})["rh"])

    def test_table_ranks_and_positions(self) -> None:
        stations = amedas.parse_table(json.dumps(TABLE))
        self.assertEqual(stations["50066"].rank, 0)  # Mt. Fuji, type F
        self.assertEqual(stations["11001"].rank, 1)  # an automatic station
        self.assertEqual(stations["12217"].rank, 2)  # precipitation only
        self.assertEqual(stations["50066"].id, "amedas:50066")
        self.assertEqual(stations["50066"].elev, 3775.0)
        self.assertEqual(stations["50066"].lat, round(35 + 21.6 / 60, 4))
        self.assertEqual(stations["50066"].names, {"ja": "富士山", "ja-Kana": "フジサン"})

    def test_snapshot_times(self) -> None:
        latest = datetime(2026, 10, 5, 0, 30, tzinfo=UTC)
        self.assertEqual(len(amedas.snapshot_times(latest, None)), 144)
        self.assertEqual(
            amedas.snapshot_times(latest, latest - timedelta(minutes=20)),
            [latest - timedelta(minutes=10), latest],
        )
        self.assertEqual(amedas.snapshot_times(latest, latest), [])
        self.assertEqual(len(amedas.snapshot_times(latest, latest - timedelta(days=3))), 144)

    def test_stamps_are_jst(self) -> None:
        moment = datetime(2026, 10, 5, 0, 10, tzinfo=UTC)
        self.assertEqual(amedas.snapshot_stamp(moment), "20261005091000")
        self.assertEqual(amedas.parse_stamp("20261005091000"), moment)
        self.assertEqual(amedas.parse_latest_time("2026-10-05T09:10:00+09:00"), moment)
        with self.assertRaises(SynopProductError):
            amedas.parse_latest_time("2026-10-05T09:10:00")


class DwdTest(unittest.TestCase):
    LISTING = (
        '<a href="../">../</a>\n'
        '<a href="json/">json/</a>\n'
        '<a href="Z__C_EDZW_20261031140500_bda01%2Csynop_bufr_GER_999999_999999__MW_847.bin">x</a>\n'
        '<a href="Z__C_EDZW_20261031140000_bda01%2Csynop_bufr_GER_999999_999999__MW_846.bin">x</a>\n'
        '<a href="Z__C_EDZW_20261031142400_bda01%2Csynop_bufr_GER_999999_999999__MW_849.bin">x</a>\n'
        '<a href="Z__C_EDZW_latest_bda01%2Csynop_bufr_GER_999999_999999__MW_XXX.bin">x</a>\n'
    )

    def test_the_listing_is_the_stamped_batches_oldest_first(self) -> None:
        batches = dwd.parse_listing(self.LISTING)
        self.assertEqual([stamp.strftime("%H%M") for stamp, _ in batches], ["1400", "1405", "1424"])
        self.assertEqual(batches[0][1], "Z__C_EDZW_20261031140000_bda01,synop_bufr_GER_999999_999999__MW_846.bin")

    def test_a_round_fetches_the_batches_after_the_networks_latest(self) -> None:
        batches = dwd.parse_listing(self.LISTING)
        moment = datetime(2026, 10, 31, 14, 30, tzinfo=UTC)
        since = datetime(2026, 10, 31, 14, 0, tzinfo=UTC)
        names = [name for _, name in dwd.batches_to_fetch(batches, moment, since)]
        self.assertEqual(len(names), 2)  # 14:05 and 14:24; 14:00 was read by the round that published 14:00
        self.assertEqual(len(dwd.batches_to_fetch(batches, datetime(2026, 10, 31, 14, 10, tzinfo=UTC), since)), 1)
        self.assertEqual(len(dwd.batches_to_fetch(batches, moment, None)), 3)
        self.assertEqual(len(dwd.batches_to_fetch(batches, moment + timedelta(days=2), None)), 0)

    def test_values_are_taken_by_key_and_the_period_or_height_before_them(self) -> None:
        subset = dwd.parse_subset(
            walked(
                ("heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 2, "m"),
                ("airTemperature", 282.85, "K"),
                ("heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 0.05, "m"),
                ("airTemperature", 282.25, "K"),  # the grass minimum
                ("heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 2, "m"),
                ("relativeHumidity", 84.5, "%"),
                ("dewpointTemperature", 280.48, "K"),
                ("timePeriod", -10, "min"),
                ("totalPrecipitationOrTotalWaterEquivalent", 0.3, "kg m-2"),
                ("timePeriod", -1, "min"),
                ("totalPrecipitationOrTotalWaterEquivalent", 0.05, "kg m-2"),
                ("timePeriod", 0, "min"),
                ("nonCoordinatePressure", 101700, "Pa"),
                ("pressureReducedToMeanSeaLevel", 102980, "Pa"),
                ("horizontalVisibility", 30000, "m"),
                ("meteorologicalOpticalRange", 38761, "m"),
                ("totalSnowDepth", -0.01, "m"),
                ("timePeriod", -10, "min"),
                ("windSpeed", 2.2, "m/s"),
                ("windDirection", 350, "deg"),
                ("timePeriod", -60, "min"),
                ("maximumWindGustSpeed", 5.4, "m/s"),
                ("timePeriod", -10, "min"),
                ("maximumWindGustSpeed", 4.1, "m/s"),
                ("sunshineOverPeriodSpecified", 7, "min"),
                ("timePeriod", -1, "h"),
                ("totalPrecipitationOrTotalWaterEquivalent", 1.2, "kg m-2"),
                ("totalSunshine", 40, "min"),
            )
        )
        assert subset is not None
        self.assertEqual(subset.station, "10393")
        self.assertEqual(subset.wmo, "10393")
        self.assertEqual(subset.epoch, int(datetime(2026, 10, 5, tzinfo=UTC).timestamp()))
        elements = subset.elements
        self.assertEqual(elements["t"], 9.7)
        self.assertEqual(elements["td"], 7.3)
        self.assertEqual(elements["rh"], 85)  # half up
        self.assertEqual(elements["pr"], 0.3)
        self.assertEqual(elements["pr1h"], 1.2)
        self.assertEqual(elements["p"], 1017.0)
        self.assertEqual(elements["slp"], 1029.8)
        self.assertEqual(elements["vis"], 38761)  # the ten-minute MOR over the observer's
        self.assertNotIn("snow", elements)  # −0.01 m is "a little", not a depth
        self.assertEqual((elements["ws"], elements["wd"]), (2.2, 350))
        self.assertEqual(elements["gust"], 4.1)  # the shorter period
        self.assertEqual(elements["sun"], 7.0)

    def test_calm_has_no_direction_and_snow_is_centimetres(self) -> None:
        subset = dwd.parse_subset(
            walked(
                ("timePeriod", -10, "min"),
                ("windSpeed", 0, "m/s"),
                ("windDirection", 0, "deg"),
                ("timePeriod", 0, "min"),
                ("totalSnowDepth", 0.23, "m"),
            )
        )
        assert subset is not None
        self.assertEqual(subset.elements["ws"], 0.0)
        self.assertNotIn("wd", subset.elements)
        self.assertEqual(subset.elements["snow"], 23)

    def test_a_synop_time_template_is_placed_ten_minutes_before_its_nominal_time(self) -> None:
        nominal = int(datetime(2026, 10, 5, tzinfo=UTC).timestamp())
        values = (
            ("heightOfSensorAboveLocalGroundOrDeckOfMarinePlatform", 2, "m"),
            ("airTemperature", 282.85, "K"),
            ("timePeriod", -1, "h"),
            ("totalPrecipitationOrTotalWaterEquivalent", 1.2, "kg m-2"),
        )
        synop = dwd.parse_subset(walked(*values))
        assert synop is not None
        self.assertFalse(synop.ten_minute)
        # The measurement is the ten-minute observation of HH−10; the
        # hourly total stays at the nominal time.
        self.assertEqual(
            [(epoch, elements) for epoch, elements, _ in dwd.placements(synop)],
            [(nominal - 600, {"t": 9.7}), (nominal, {"pr1h": 1.2})],
        )
        ten_minute = dwd.parse_subset(walked(*values, ("timeIncrement", -1, "min")))
        assert ten_minute is not None
        self.assertTrue(ten_minute.ten_minute)
        self.assertEqual(
            [(epoch, elements) for epoch, elements, _ in dwd.placements(ten_minute)],
            [(nominal, {"t": 9.7, "pr1h": 1.2})],
        )

    def test_identity_is_dwds_station_identifier(self) -> None:
        national = [("shortStationName", "M031", None), *walked()[1:]]
        national[1] = ("blockNumber", None, None)
        subset = dwd.parse_subset(national)
        assert subset is not None
        self.assertEqual((subset.station, subset.wmo), ("M031", None))
        self.assertIsNone(subset.wigos)
        wigos = [
            ("wigosIdentifierSeries", 0, None),
            ("wigosIssuerOfIdentifier", 276, None),
            ("wigosIssueNumber", 3, None),
            ("wigosLocalIdentifierCharacter", "5484", None),
            *national,
        ]
        subset = dwd.parse_subset(wigos)
        assert subset is not None
        self.assertEqual(subset.wigos, "0-276-3-5484")
        nil = [(key, None, units) for key, _value, units in walked()]
        self.assertIsNone(dwd.parse_subset(nil))

    @unittest.skipUnless(HAS_BUFR_DUMP, "bufr_dump (eccodes) is not installed")
    def test_the_recorded_batches(self) -> None:
        paths = sorted((FIXTURES / f"synop.{ROUNDS[0]}" / "dwd").glob("*.bin"))
        stations, unplaced = dwd.read_batches(paths)
        self.assertEqual(unplaced, 1)  # 10004's NIL report
        self.assertEqual(sorted(stations), ["10271", "10393", "10961", "A116", "M031", "O598"])
        hour = int(datetime(2026, 10, 4, 23, 40, tzinfo=UTC).timestamp())
        lindenberg = stations["10393"].observations
        # The hourly national template's one-hour total stays at its
        # nominal time; the SYNOP template's measurements join the
        # ten-minute report of ten minutes before, which they equal.
        self.assertEqual(lindenberg[hour].elements, {"pr1h": 0.2})
        earlier = lindenberg[hour - 600].elements
        self.assertEqual((earlier["t"], earlier["td"], earlier["rh"]), (9.7, 7.8, 88))
        self.assertEqual(earlier["gust"], 3.9)  # −10 min, not the −60 min 5.4
        self.assertEqual(earlier["pr"], 0.0)  # from the ten-minute report
        self.assertEqual(dwd._rank(stations["M031"]), 2)
        self.assertEqual(dwd._rank(stations["A116"]), 1)
        self.assertEqual(dwd._rank(stations["10271"]), 0)


class HkoTest(unittest.TestCase):
    def test_names_resolve_per_file(self) -> None:
        self.assertEqual(hko.resolve("temperature", "Chek Lap Kok"), "HKA")
        self.assertEqual(hko.resolve("temperature", "Tsing Yi"), "TY1")
        self.assertEqual(hko.resolve("wind", "Tsing Yi"), "SHL")
        self.assertEqual(hko.resolve("wind", "Tap Mun"), "TME")
        self.assertEqual(hko.resolve("temperature", "Kai Tak Runway Park"), "SE1")
        self.assertEqual(hko.resolve("wind", "Waglan Island"), "WGL")
        self.assertIsNone(hko.resolve("wind", "Hong Kong Sea School"))
        self.assertIsNone(hko.resolve("visibility", "Sai Wan Ho"))
        # The rainfall feed: its own aliases, the global ones, a typographic
        # apostrophe, and the GEO raingauges the table adds.
        self.assertEqual(hko.resolve("rainfall", "Tuen Mun"), "TU1")
        self.assertEqual(hko.resolve("rainfall", "Cheung Ching"), "CPH")
        self.assertEqual(hko.resolve("rainfall", "Tai Po Market"), "R23")
        self.assertEqual(hko.resolve("rainfall", "Pak Tam Chung"), "TYW")
        self.assertEqual(hko.resolve("rainfall", "Tsuen Wan Ho Koon"), "TWN")
        self.assertEqual(hko.resolve("rainfall", "King\u2019s Park"), "KP")
        self.assertEqual(hko.resolve("rainfall", "Magazine Gap"), "H17")
        # The tide gauges: Tai O is the drainage department's gauge, not
        # the Observatory's anemometer of the same name.
        self.assertEqual(hko.resolve("tide", "Tai O"), "TAO")
        self.assertEqual(hko.resolve("wind", "Tai O"), "TO")
        self.assertEqual(hko.resolve("tide", "Tai Po Kau"), "TPK")
        self.assertEqual(hko.resolve("tide", "Quarry Bay"), "QUB")

    def test_the_table(self) -> None:
        table = hko.station_table()
        self.assertEqual(len(table["byName"]), len(table["stations"]))
        for code, entry in table["stations"].items():
            self.assertTrue(entry["names"]["zh-Hant"], code)
            self.assertTrue(22.0 < entry["lat"] < 22.7 and 113.8 < entry["lon"] < 114.5, code)
        for kind in table["fileAliases"]:
            self.assertIn(kind, hko.KINDS)
        self.assertEqual(table["stations"]["HKO"]["rank"], 0)
        self.assertEqual(table["stations"]["WGL"]["elev"], 56.0)
        for gauge in ("N12", "K02", "K09", "H17", "R23", "QUB", "SPW", "TBT", "TMW", "TAO"):
            self.assertEqual(table["stations"][gauge]["rank"], 2, gauge)
            self.assertIsNone(table["stations"][gauge]["elev"], gauge)

    def test_wind(self) -> None:
        self.assertEqual(hko.wind("Southeast", "22", "34"), {"wd": 135, "ws": 6.1, "gust": 9.4})
        self.assertEqual(hko.wind("North", "36", "40")["wd"], 360)
        self.assertEqual(hko.wind("Calm", "Calm", "5"), {"wd": None, "ws": 0.0, "gust": 1.4})
        self.assertEqual(hko.wind("N/A", "N/A", "N/A"), {"wd": None, "ws": None, "gust": None})
        self.assertIsNone(hko.wind("Variable", "4", "9")["wd"])

    def test_readings(self) -> None:
        self.assertEqual(hko.visibility("18 km"), 18000)
        self.assertEqual(hko.visibility("800 m"), 800)
        self.assertIsNone(hko.visibility("N/A"))
        self.assertEqual(hko.parse_time("202610050810"), int(datetime(2026, 10, 5, 0, 10, tzinfo=UTC).timestamp()))
        rows = hko.parse_csv("wind", "Date time,Station,d,s,g\n202610050800,Wetland Park,Calm,Calm,5,\n")
        self.assertEqual(rows[0][0], "Wetland Park")
        self.assertEqual(rows[0][2]["ws"], 0.0)

    def test_rainfall(self) -> None:
        document = {
            "obsTime": "2026-10-05T08:15:00+08:00",
            "hourlyRainfall": [
                {
                    "automaticWeatherStation": "Sha Tin",
                    "automaticWeatherStationID": "RF020",
                    "value": "12",
                    "unit": "mm",
                },
                {"automaticWeatherStation": "Sai Kung", "automaticWeatherStationID": "N15", "value": "M", "unit": "mm"},
                {
                    "automaticWeatherStation": "Kai Tak",
                    "automaticWeatherStationID": "RF025",
                    "value": "0",
                    "unit": "mm",
                },
            ],
        }
        rows = hko.parse_rainfall(json.dumps(document))
        epoch = int(datetime(2026, 10, 5, 0, 15, tzinfo=UTC).timestamp())
        self.assertEqual(
            rows,
            [
                ("Sha Tin", epoch, {"pr1h": 12.0}),
                ("Sai Kung", epoch, {"pr1h": None}),
                ("Kai Tak", epoch, {"pr1h": 0.0}),
            ],
        )

    def test_tide(self) -> None:
        text = "\ufeffTide Station,Date,Time,Height(m)\nQuarry Bay,2026-10-05,08:05,2.47\nWaglan Island,2026-10-05,08:05,----\nTai O,2026-10-05,08:05,-0.04"
        rows = hko.parse_tide(text.lstrip("\ufeff"))
        epoch = int(datetime(2026, 10, 5, 0, 5, tzinfo=UTC).timestamp())
        self.assertEqual(
            rows,
            [
                ("Quarry Bay", epoch, {"tide": 2.47}),
                ("Waglan Island", epoch, {"tide": None}),
                ("Tai O", epoch, {"tide": -0.04}),
            ],
        )
        self.assertIsNone(hko.parse_tide("h\nQuarry Bay,2026-10-05,08:05,25.0")[0][2]["tide"])  # outside -2..20


@unittest.skipUnless(HAS_BUFR_DUMP, "bufr_dump (eccodes) is not installed: the DWD batches do not decode")
class RoundsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.scratch = tempfile.TemporaryDirectory()
        cls.output = Path(cls.scratch.name)
        cls.reports = build_rounds(cls.output)
        cls.directories = [cls.output / round_directory(parse_round(name)) for name in ROUNDS]
        cls.indexes = [read_index(directory / "index.json") for directory in cls.directories]
        cls.rows = [stations_of(directory, index) for directory, index in zip(cls.directories, cls.indexes)]

    @classmethod
    def tearDownClass(cls) -> None:
        cls.scratch.cleanup()

    def test_golden(self) -> None:
        for directory, index in zip(self.directories, self.indexes):
            expected = EXPECTED / directory.relative_to(self.output)
            self.assertEqual(
                pretty(json.loads((directory / "index.json").read_bytes())) + "\n",
                (expected / "index.json").read_text(),
            )
            self.assertEqual([network["id"] for network in index["networks"]], list(NETWORK_IDS))
            for network in index["networks"]:
                for name in (network["file"]["path"], network["stations"]["path"]):
                    if name.endswith(".jsonl"):
                        self.assertEqual((directory / name).read_bytes(), (expected / name).read_bytes(), name)
                    else:
                        self.assertEqual(
                            pretty(json.loads((directory / name).read_bytes())) + "\n",
                            (expected / name).read_text(),
                            name,
                        )
            self.assertEqual(
                pretty(json.loads((directory / "item.json").read_bytes())) + "\n", (expected / "item.json").read_text()
            )
        for relative in ("synop/collection.json", "synop/item.json", "latest-synop.json"):
            self.assertEqual(
                pretty(json.loads((self.output / relative).read_bytes())) + "\n",
                (EXPECTED / relative).read_text(),
                relative,
            )

    def test_every_span_slices_out_its_own_station(self) -> None:
        for directory, rows in zip(self.directories, self.rows):
            for station, row in rows.items():
                line = line_of(directory, row)
                self.assertEqual(line["id"], station)
                validate_station_line(line, station)

    def test_the_index_carries_no_stations(self) -> None:
        for index in self.indexes:
            self.assertNotIn("stations", index)
            for network in index["networks"]:
                self.assertEqual(network["stations"]["path"], f"{network['id']}.stations.json")

    def test_the_second_round_merges_onto_the_first(self) -> None:
        first, second = self.indexes
        tokyo = line_of(self.directories[1], self.rows[1]["amedas:44132"])
        self.assertEqual(len(tokyo["time"]), 3)
        self.assertEqual(tokyo["time"], sorted(tokyo["time"]))
        self.assertEqual(second["networks"][0]["latest"], "2026-10-05T00:10:00Z")
        self.assertEqual(first["networks"][0]["latest"], "2026-10-05T00:00:00Z")

    def test_amedas_lines_carry_the_quality_codes_the_values_do_not_imply(self) -> None:
        station = line_of(self.directories[1], self.rows[1]["amedas:82182"])
        # The 09:00 report has no snow depth, coded 5; the other two times
        # have neither a value nor a code, and every humidity code is 0.
        self.assertEqual(station["qc"], {"snow": [None, 5, None]})
        self.assertNotIn("snow", station["obs"])  # an all-null element is left out
        soya = line_of(self.directories[1], self.rows[1]["amedas:11001"])
        self.assertNotIn("qc", soya)  # every value code 0
        for network in ("dwd", "hko"):
            for station, row in self.rows[1].items():
                if station.startswith(f"{network}:"):
                    self.assertNotIn("qc", line_of(self.directories[1], row), station)

    def test_dwd_lines_carry_the_wigos_identifier(self) -> None:
        lindenberg = line_of(self.directories[1], self.rows[1]["dwd:10393"])
        self.assertEqual(lindenberg["wigos"], "0-20000-0-10393")
        self.assertEqual(line_of(self.directories[1], self.rows[1]["dwd:M031"])["wigos"], "0-276-3-5484")
        self.assertNotIn("wigos", line_of(self.directories[1], self.rows[1]["hko:HKO"]))

    def test_the_index_describes_its_elements_and_build(self) -> None:
        for index in self.indexes:
            self.assertEqual(list(index["elementTable"]), index["elements"])
            self.assertEqual(index["builder"], {"name": "xuebuild", "revision": None})
            for network in index["networks"]:
                self.assertEqual(network["wsPeriod"], 600)
                self.assertTrue(network["licenseUrl"].startswith("https://"))
            for source in index["sources"]:
                if source["ok"]:
                    self.assertRegex(source.get("sha256", ""), r"^[0-9a-f]{64}$", source["id"])

    def test_a_station_the_table_does_not_place_is_dropped(self) -> None:
        ids = set(self.rows[1])
        self.assertNotIn("amedas:12066", ids)
        self.assertIn("amedas:12217", ids)
        self.assertNotIn("dwd:10004", ids)
        sources = {source["id"]: source for source in self.indexes[1]["sources"]}
        self.assertEqual(sources[hko.SOURCE]["unplaced"], 3)  # Hong Kong Sea School, Central, Sai Wan Ho
        self.assertEqual(sources[hko.RAINFALL_SOURCE]["unplaced"], 0)
        self.assertEqual(sources[hko.TIDE_SOURCE]["unplaced"], 0)

    def test_slow_elements_carry_into_the_stations_file_within_the_hour(self) -> None:
        fuji = self.rows[1]["amedas:50066"]
        self.assertEqual(fuji[6], "2026-10-05T00:10:00Z")
        self.assertIsNotNone(fuji[column("rh")])  # only on the hour
        self.assertIsNotNone(fuji[column("p")])

    def test_accumulations_are_never_borrowed_from_an_older_period(self) -> None:
        otani = self.rows[1]["amedas:31386"]
        self.assertIsNone(otani[column("pr")])  # quality 4 at the newest time
        self.assertEqual(otani[column("pr1h")], 0.0)  # quality 1 is kept

    def test_dwd_pieces_of_one_time_are_laid_over_each_other(self) -> None:
        line = line_of(self.directories[1], self.rows[1]["dwd:O598"])
        hour = line["time"].index(int(datetime(2026, 10, 4, 23, 40, tzinfo=UTC).timestamp()))
        # The hourly batch (first round) gave the one-hour total, the
        # ten-minute batch (second round) the ten-minute values of the
        # same time; neither erased the other.
        self.assertEqual(line["obs"]["pr1h"][hour], 0.4)
        self.assertEqual(line["obs"]["pr"][hour], 0.0)
        self.assertEqual(self.rows[1]["dwd:M031"][4], 2)  # precipitation only
        self.assertEqual(self.rows[1]["dwd:10393"][4], 0)  # a WMO station

    def test_dew_point_is_published_where_reported(self) -> None:
        self.assertEqual(self.rows[1]["dwd:10393"][column("td")], 7.8)
        self.assertIsNone(self.rows[1]["amedas:44132"][column("td")])
        self.assertIsNone(self.rows[1]["hko:HKO"][column("td")])

    def test_an_hko_station_missing_from_a_round_keeps_its_history(self) -> None:
        waglan = self.rows[1]["hko:WGL"]
        self.assertEqual(waglan[6], "2026-10-05T00:00:00Z")
        self.assertEqual(waglan[column("vis")], 26000)
        wetland = line_of(self.directories[0], self.rows[0]["hko:WLP"])
        self.assertNotIn("wd", wetland["obs"])  # Calm: no direction at any time
        self.assertEqual(wetland["obs"]["ws"], [0.0])

    def test_hko_rainfall_and_tide_are_their_own_sources(self) -> None:
        sources = {source["id"]: source for source in self.indexes[1]["sources"]}
        for source in (hko.SOURCE, hko.RAINFALL_SOURCE, hko.TIDE_SOURCE):
            self.assertTrue(sources[source]["ok"], source)
        self.assertEqual(sources[hko.RAINFALL_SOURCE]["files"], 1)
        # A GEO raingauge measures rain alone: its current value is the
        # newest hour's total, at its own time.
        gauge = self.rows[1]["hko:K02"]
        self.assertEqual(gauge[4], 2)
        self.assertEqual(gauge[6], "2026-10-05T00:00:00Z")
        self.assertEqual(gauge[column("pr1h")], 0.0)
        # Sai Kung's rain was "M": no value, and nothing else placed it.
        self.assertIsNone(line_of(self.directories[1], self.rows[1]["hko:SKG"])["obs"].get("pr1h"))

    def test_hko_tide_gauges(self) -> None:
        quarry = self.rows[1]["hko:QUB"]
        self.assertEqual(quarry[6], "2026-10-05T00:05:00Z")
        self.assertEqual(quarry[column("tide")], 2.46)
        self.assertEqual(line_of(self.directories[1], quarry)["obs"]["tide"], [2.47, 2.46])
        # Tai Po Kau's tide joins its anemometer, which shares the code.
        tai_po_kau = line_of(self.directories[1], self.rows[1]["hko:TPK"])
        self.assertIn("ws", tai_po_kau["obs"])
        self.assertIn("tide", tai_po_kau["obs"])
        self.assertIn("hko:TAO", self.rows[1])
        self.assertNotIn("tide", line_of(self.directories[1], self.rows[1]["hko:WGL"])["obs"])  # dashes both rounds
        self.assertIsNone(self.rows[1]["hko:HKO"][column("tide")])

    def test_the_pointer_names_the_newest_round(self) -> None:
        pointer = json.loads((self.output / "latest-synop.json").read_bytes())
        self.assertEqual(pointer["schemaVersion"], 1)
        self.assertEqual(pointer["path"], f"{self.directories[1].relative_to(self.output).as_posix()}/index.json")
        validate_pointer(pointer)


class SwitchTest(unittest.TestCase):
    """The first v2 round, built onto a live round of schema v1."""

    def setUp(self) -> None:
        self.scratch = tempfile.TemporaryDirectory()
        self.output = Path(self.scratch.name)
        shutil.copytree(V1 / f"synop.{ROUNDS[0]}", self.output / f"synop.{ROUNDS[0]}")

    def tearDown(self) -> None:
        self.scratch.cleanup()

    def test_a_v1_index_is_read(self) -> None:
        previous = read_index(V1 / f"synop.{ROUNDS[0]}" / "index.json")
        self.assertEqual(previous["schemaVersion"], 1)
        self.assertEqual(len(previous["stations"][0]), len(ROW_HEAD_V1) + len(previous["elements"]) + 2)

    def test_the_next_round_merges_onto_the_v1_round(self) -> None:
        previous = read_index(self.output / f"synop.{ROUNDS[0]}" / "index.json")
        moment = parse_round(ROUNDS[1])
        build_product(moment, FIXTURES, self.output, previous_index=previous, now=GENERATED[1])
        directory = self.output / round_directory(moment)
        index = read_index(directory / "index.json")
        self.assertEqual(index["schemaVersion"], 2)
        rows = stations_of(directory, index)

        # The AMeDAS history came out of the v1 round's file: the network
        # file is what the golden's second round, built on a v2 first
        # round, holds — but for the quality codes, which a v1 round did
        # not keep, so its times carry the codes their values imply.
        def without_codes(path: Path) -> list[dict]:
            return [
                {key: value for key, value in json.loads(line).items() if key != "qc"}
                for line in path.read_bytes().splitlines()
            ]

        self.assertEqual(
            without_codes(directory / "amedas.jsonl"),
            without_codes(EXPECTED / directory.relative_to(self.output) / "amedas.jsonl"),
        )
        self.assertEqual(len(line_of(directory, rows["amedas:44132"])["time"]), 3)
        # The networks the v1 round did not carry start their window here:
        # the HKO lines hold this round's files alone — its 08:10 HKT
        # regional readings, 08:00 rainfall and 08:05 tide.
        second = {int(datetime(2026, 10, 5, 0, minute, tzinfo=UTC).timestamp()) for minute in (0, 5, 10)}
        for station, row in rows.items():
            if station.startswith("hko:"):
                line = line_of(directory, row)
                self.assertLessEqual(set(line["time"]), second, station)
                for position, value in enumerate(line["obs"].get("t", [])):
                    self.assertTrue(value is None or line["time"][position] == max(second), station)


@unittest.skipUnless(HAS_BUFR_DUMP, "bufr_dump (eccodes) is not installed: the DWD batches do not decode")
class MergeTest(unittest.TestCase):
    """Rounds built to trip the merge, on a copy of the fixture."""

    def setUp(self) -> None:
        self.scratch = tempfile.TemporaryDirectory()
        root = Path(self.scratch.name)
        self.raw = root / "raw"
        self.output = root / "out"
        shutil.copytree(FIXTURES, self.raw, ignore=shutil.ignore_patterns("expected", "v1"))
        self.first = parse_round(ROUNDS[0])
        build_product(self.first, self.raw, self.output, now=GENERATED[0])

    def tearDown(self) -> None:
        self.scratch.cleanup()

    def _record(self, moment: datetime, *, map_ok: bool) -> None:
        directory = self.raw / raw_directory(moment)
        directory.mkdir(parents=True, exist_ok=True)
        status = {"id": "jma-amedas-map", "ok": map_ok, "fetched": "2026-10-05T01:00:00Z"}
        if map_ok:
            status |= {"file": f"{directory.name}/amedas", "snapshots": 0, "missing": 0}
        else:
            status |= {"error": "HTTP Error 503"}
        record = {
            "round": directory.name.split(".")[1],
            "sources": [status, {"id": "jma-amedas-table", "ok": True, "file": "amedas-stations.json"}],
        }
        (directory / "fetch.json").write_text(json.dumps(record))

    def _count(self, moment: datetime) -> int:
        index = read_index(self.output / round_directory(moment) / "index.json")
        return sum(network["stations"]["count"] for network in index["networks"])

    def test_a_failed_network_keeps_its_history_and_withholds_the_pointer(self) -> None:
        later = self.first + timedelta(minutes=30)
        self._record(later, map_ok=False)
        (self.output / "latest-synop.json").unlink()
        previous = read_index(self.output / round_directory(self.first) / "index.json")
        report = build_product(later, self.raw, self.output, previous_index=previous, now=later)
        self.assertIsNone(report["pointer"])
        self.assertEqual(self._count(later), self._count(self.first))
        index = read_index(self.output / round_directory(later) / "index.json")
        self.assertFalse(index["sources"][0]["ok"])
        self.assertTrue(all(source["error"] == "not fetched" for source in index["sources"][2:]))

    def test_the_window_drops_what_is_older_than_a_day(self) -> None:
        later = self.first + timedelta(hours=24)
        self._record(later, map_ok=True)
        previous = load_previous_index(None, self.output)
        report = build_product(later, self.raw, self.output, previous_index=previous, now=later)
        self.assertIsNotNone(report["pointer"])  # AMeDAS answered, with nothing new
        directory = self.output / round_directory(later)
        index = read_index(directory / "index.json")
        rows = stations_of(directory, index)
        # 23:50 fell out, and DWD's 23:40 with it; the 00:00 snapshots are
        # exactly 24 hours old and stay.
        self.assertTrue(rows)
        self.assertEqual([network["id"] for network in index["networks"]], ["amedas", "hko"])
        self.assertTrue(all(row[6] == "2026-10-05T00:00:00Z" for row in rows.values()))
        later = later + timedelta(minutes=10)
        self._record(later, map_ok=True)
        build_product(later, self.raw, self.output, previous_index=load_previous_index(None, self.output), now=later)
        index = read_index(self.output / round_directory(later) / "index.json")
        self.assertEqual(index["networks"], [])

    def test_a_revised_value_replaces_the_one_it_revises(self) -> None:
        second = parse_round(ROUNDS[1])
        snapshot = self.raw / raw_directory(second) / "amedas" / "map" / "20261005090000.json"
        cells = json.loads(
            (self.raw / raw_directory(self.first) / "amedas" / "map" / "20261005090000.json").read_text()
        )
        cells["44132"]["temp"] = [21.5, 0]
        snapshot.write_text(json.dumps(cells))
        build_product(
            second, self.raw, self.output, previous_index=load_previous_index(None, self.output), now=GENERATED[1]
        )
        directory = self.output / round_directory(second)
        rows = stations_of(directory, read_index(directory / "index.json"))
        line = line_of(directory, rows["amedas:44132"])
        position = line["time"].index(int(datetime(2026, 10, 5, 0, 0, tzinfo=UTC).timestamp()))
        self.assertEqual(line["obs"]["t"][position], 21.5)

    def test_an_existing_round_is_not_rebuilt_without_force(self) -> None:
        with self.assertRaises(SynopProductError):
            build_product(self.first, self.raw, self.output, now=GENERATED[0])


class ValidatorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        directory = EXPECTED / round_directory(parse_round(ROUNDS[1]))
        cls.index = json.loads((directory / "index.json").read_text())
        cls.stations = json.loads((directory / "amedas.stations.json").read_text())
        cls.line = json.loads((directory / "amedas.jsonl").read_bytes().splitlines()[0])
        cls.v1 = json.loads((V1 / f"synop.{ROUNDS[0]}" / "index.json").read_text())

    def broken(self, payload: dict, change) -> dict:
        payload = copy.deepcopy(payload)
        change(payload)
        return payload

    def test_the_golden_passes(self) -> None:
        validate_index(self.index)
        validate_stations_file(self.stations, self.index, "amedas")
        validate_station_line(self.line, "line")
        validate_index(self.v1)

    def test_the_golden_stations_files_are_the_bytes_the_index_names(self) -> None:
        directory = EXPECTED / round_directory(parse_round(ROUNDS[1]))
        for network in self.index["networks"]:
            payload = json.loads((directory / network["stations"]["path"]).read_text())
            self.assertEqual(len(encode_json(payload)), network["stations"]["byteLength"])
            validate_stations_file(payload, self.index, network["id"])

    def test_malformed_indexes_are_refused(self) -> None:
        cases = {
            "off-round issue": lambda index: index.__setitem__("issued", "2026-10-05T00:15:00Z"),
            "bad file name": lambda index: index["networks"][0]["file"].__setitem__("path", "history.jsonl"),
            "bad stations file name": lambda index: index["networks"][0]["stations"].__setitem__("path", "amedas.json"),
            "no stations file": lambda index: index["networks"][0].pop("stations"),
            "negative count": lambda index: index["networks"][0]["stations"].__setitem__("count", -1),
            "network twice": lambda index: index["networks"].append(index["networks"][0]),
            "stations in the index": lambda index: index.__setitem__("stations", []),
            "schema version": lambda index: index.__setitem__("schemaVersion", 3),
            "element table out of order": lambda index: index.__setitem__(
                "elementTable", dict(reversed(list(index["elementTable"].items())))
            ),
            "element table cell": lambda index: index["elementTable"]["t"].__setitem__("cell", "median"),
            "element table period": lambda index: index["elementTable"]["pr"].__setitem__("period", "hour"),
            "wind period": lambda index: index["networks"][0].__setitem__("wsPeriod", 0),
            "licence url": lambda index: index["networks"][0].__setitem__("licenseUrl", "ftp://example.org/"),
            "source digest": lambda index: index["sources"][0].__setitem__("sha256", "ABC"),
            "builder": lambda index: index.__setitem__("builder", {"name": "other", "revision": None}),
            "builder revision": lambda index: index.__setitem__("builder", {"name": "xuebuild", "revision": "main"}),
        }
        for name, change in cases.items():
            with self.subTest(name), self.assertRaises(SynopProductError):
                validate_index(self.broken(self.index, change))

    def test_malformed_stations_files_are_refused(self) -> None:
        cases = {
            "unsorted": lambda payload: payload["stations"].reverse(),
            "span past the file": lambda payload: payload["stations"][-1].__setitem__(-1, 10**7),
            "overlapping spans": lambda payload: payload["stations"][1].__setitem__(-2, 0),
            "wrong network": lambda payload: payload["stations"][0].__setitem__(0, "dwd:10393"),
            "short row": lambda payload: payload["stations"][0].pop(),
            "temperature out of range": lambda payload: payload["stations"][0].__setitem__(column("t"), 99.0),
            "dew point out of range": lambda payload: payload["stations"][0].__setitem__(column("td"), 61.0),
            "fractional humidity": lambda payload: payload["stations"][0].__setitem__(column("rh"), 63.5),
            "a row fewer than counted": lambda payload: payload["stations"].pop(),
            "another round": lambda payload: payload.__setitem__("issued", "2026-10-05T00:00:00Z"),
            "other elements": lambda payload: payload["elements"].reverse(),
            "another network": lambda payload: payload.__setitem__("network", "dwd"),
            "schema version": lambda payload: payload.__setitem__("schemaVersion", 1),
            "columns reordered": lambda payload: payload["columns"].reverse(),
            "a column renamed": lambda payload: payload["columns"].__setitem__(-1, "span"),
        }
        for name, change in cases.items():
            with self.subTest(name), self.assertRaises(SynopProductError):
                validate_stations_file(self.broken(self.stations, change), self.index, "amedas")

    def test_a_stations_file_names_its_columns_and_one_without_them_is_read(self) -> None:
        self.assertEqual(self.stations["columns"], [*ROW_HEAD, *self.index["elements"], "offset", "length"])
        validate_stations_file(self.broken(self.stations, lambda payload: payload.pop("columns")), self.index, "amedas")

    def test_malformed_v1_indexes_are_still_refused(self) -> None:
        cases = {
            "unsorted": lambda index: index["stations"].reverse(),
            "wrong network": lambda index: index["stations"][0].__setitem__(0, "gts:47401"),
            "short row": lambda index: index["stations"][0].pop(),
        }
        for name, change in cases.items():
            with self.subTest(name), self.assertRaises(SynopProductError):
                validate_index(self.broken(self.v1, change))

    def test_unknown_elements_and_networks_are_admitted(self) -> None:
        def widen(payload: dict) -> None:
            payload["elements"].append("dewpoint2")
            if "elementTable" in payload:
                payload["elementTable"]["dewpoint2"] = {"unit": "°C", "cell": "point", "period": None}
            if "columns" in payload:
                payload["columns"].insert(len(ROW_HEAD) + len(ELEMENTS), "dewpoint2")
            for row in payload.get("stations", []):
                row.insert(len(ROW_HEAD) + len(ELEMENTS), 1.5)

        index = self.broken(self.index, widen)
        validate_index(index)
        validate_stations_file(self.broken(self.stations, widen), index, "amedas")

    def test_malformed_lines_are_refused(self) -> None:
        cases = {
            "time not increasing": lambda line: line["time"].reverse(),
            "column too short": lambda line: line["obs"]["t"].pop(),
            "bad id": lambda line: line.__setitem__("id", "11001"),
            "rank": lambda line: line.__setitem__("rank", 3),
            "qc too short": lambda line: line.__setitem__("qc", {"t": [0]}),
            "qc not an integer": lambda line: line.__setitem__("qc", {"t": ["0"] * len(line["time"])}),
            "wigos": lambda line: line.__setitem__("wigos", "10393"),
        }
        for name, change in cases.items():
            line = copy.deepcopy(self.line)
            change(line)
            with self.subTest(name), self.assertRaises(SynopProductError):
                validate_station_line(line, "line")

    def test_pointer(self) -> None:
        moment = parse_round(ROUNDS[1])
        pointer = build_pointer(moment, f"{round_directory(moment)}/index.json", encode_json(self.index))
        validate_pointer(pointer)
        with self.assertRaises(SynopProductError):
            validate_pointer(pointer | {"path": f"synop.{ROUNDS[0]}/index.json"})
        for path in (f"synop/2026/10/05/synop.{ROUNDS[1]}/index.json", f"synop.{ROUNDS[1]}/index.json"):
            validate_pointer(pointer | {"path": path})
        for path in (
            f"synop/2026/10/04/synop.{ROUNDS[1]}/index.json",
            f"synop/2026/10/05/synop.{ROUNDS[0]}/index.json",
        ):
            with self.subTest(path=path), self.assertRaises(SynopProductError):
                validate_pointer(pointer | {"path": path})

    def test_rounds(self) -> None:
        self.assertEqual(floor_round(datetime(2026, 10, 5, 0, 19, 59, tzinfo=UTC)), parse_round("202610050010"))
        for value in ("202610050015", "2026100500", "202613050010"):
            with self.subTest(value), self.assertRaises(SynopProductError):
                parse_round(value)


if __name__ == "__main__":
    unittest.main()
