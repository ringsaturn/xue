"""GRIB2 header index tests: the fast band discovery must agree with GDAL."""

from __future__ import annotations

import struct
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from tests._support import requires_gdalinfo
from xuebuild import grib2
from xuebuild.errors import ConversionError
from xuebuild.gdal import _band_matches, _metadata, dataset_info, inspect_grib_multi, raster_expression
from xuebuild.variables import variable_spec

FIXTURE = Path(__file__).parent / "fixtures" / "gfs.2026081406.f000.crop.grib2"


class IndexMessagesTests(unittest.TestCase):
    def test_fixture_identities(self) -> None:
        messages = grib2.index_messages(FIXTURE)
        # Every record the GFS source fetches, in the order the fetcher assembles
        # them: the surface fields, the pressure family, the upper-air inputs
        # (the 850 hPa specific humidity among them, fetched only to derive
        # the vapour flux and the equivalent potential temperature), then the
        # 100 m wind pair, the surface diagnostics (the four categorical
        # precipitation-type flags among them, fetched only to derive the
        # precipitation type) and the vertical velocity, then the ocean —
        # three pgrb2 records and, appended from the cycle's GFS-Wave file,
        # nine wave records — the combined sea, the wind sea and the first
        # swell partition — with the orography, the eight soil layers and
        # the thirteen further isobaric surfaces between the two.
        self.assertEqual(len(messages), 155)
        temperature, precipitation, u_wind, v_wind, pressure = messages[:5]
        heights = messages[5:13]
        upper_air = messages[13:46]
        wind_100m = messages[46:48]
        diagnostics = messages[48:69]
        # The orography sits between the sea ice and the companion wave
        # records: a primary-file record appended after the ocean trio, its
        # record last of the pgrb2 set and before the wave file's.
        orography = messages[72]
        soil = messages[73:81]
        # The surfaces added after the first eight, appended after the soil
        # so the records before them keep their bands, in two blocks.
        added = messages[81:116]
        between = messages[116:146]
        ocean = messages[69:72] + messages[146:]
        levels = [100000.0, 92500.0, 85000.0, 70000.0, 50000.0, 30000.0, 25000.0, 20000.0]
        self.assertEqual(temperature.band, 1)
        self.assertEqual(
            (temperature.discipline, temperature.parameter_category, temperature.parameter_number),
            (0, 0, 0),
        )
        self.assertEqual((temperature.level_type, temperature.level_value), (103, 2.0))
        self.assertIsNone(temperature.statistical_process)
        self.assertEqual(temperature.reference_time, datetime(2026, 8, 14, 6, tzinfo=UTC))
        self.assertEqual(temperature.valid_time, temperature.reference_time)
        self.assertEqual(
            (precipitation.band, precipitation.parameter_category, precipitation.parameter_number),
            (2, 1, 7),
        )
        self.assertEqual((precipitation.level_type, precipitation.level_value), (1, 0.0))
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_type, m.level_value) for m in (u_wind, v_wind)],
            [(3, 2, 2, 103, 10.0), (4, 2, 3, 103, 10.0)],
        )
        # Mean sea level pressure: the surface (101) carries no value of its
        # own, which GRIB2 writes as a zero the registry declares as None.
        self.assertEqual(
            (pressure.band, pressure.parameter_category, pressure.parameter_number),
            (5, 3, 1),
        )
        self.assertEqual((pressure.level_type, pressure.level_value), (101, 0.0))
        # The eight published isobaric surfaces, whose value is the level in
        # pascals — the same number variables.py declares for each level.
        self.assertEqual(
            [(message.band, message.level_type, message.level_value) for message in heights],
            [(6 + index, 100, level) for index, level in enumerate(levels)],
        )
        for height in heights:
            self.assertEqual(
                (height.discipline, height.parameter_category, height.parameter_number),
                (0, 3, 5),
            )
        # Temperature and relative humidity on the eight surfaces, the 850 hPa
        # specific humidity (an input only), then the wind pair on each.
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_value) for m in upper_air],
            [(14 + index, 0, 0, level) for index, level in enumerate(levels)]
            + [(22 + index, 1, 1, level) for index, level in enumerate(levels)]
            + [(30, 1, 0, 85000.0)]
            + [
                (31 + 2 * index + component, 2, 2 + component, level)
                for index, level in enumerate(levels)
                for component in (0, 1)
            ],
        )
        self.assertTrue(all(message.level_type == 100 for message in upper_air))
        # The 100 m wind pair, the turbine hub height: the 10 m pair's own
        # parameters on the 100 m surface.
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_type, m.level_value) for m in wind_100m],
            [(47, 2, 2, 103, 100.0), (48, 2, 3, 103, 100.0)],
        )
        # The surface diagnostics, each on the surface its registry entry
        # declares: the ground, the entire atmosphere, the three cloud
        # layers, the 2 m surface, NCEP's single-layer entire-atmosphere
        # type 200 the precipitable water sits on — and every one the
        # instantaneous record, not the interval average that sits beside
        # the cloud covers.
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_type, m.level_value) for m in diagnostics],
            [
                (49, 2, 22, 1, 0.0),
                (50, 6, 1, 10, 0.0),
                (51, 6, 3, 214, 0.0),
                (52, 6, 4, 224, 0.0),
                (53, 6, 5, 234, 0.0),
                (54, 7, 6, 1, 0.0),
                (55, 7, 7, 1, 0.0),
                (56, 19, 0, 1, 0.0),
                (57, 0, 6, 103, 2.0),
                (58, 0, 21, 103, 2.0),
                (59, 1, 3, 200, 0.0),
                (60, 3, 196, 1, 0.0),
                (61, 1, 192, 1, 0.0),
                (62, 1, 193, 1, 0.0),
                (63, 1, 194, 1, 0.0),
                (64, 1, 195, 1, 0.0),
                (65, 1, 39, 1, 0.0),
                (66, 3, 5, 4, 0.0),
                (67, 2, 8, 100, 85000.0),
                (68, 2, 8, 100, 70000.0),
                (69, 2, 8, 100, 50000.0),
            ],
        )
        self.assertTrue(all(message.statistical_process is None for message in diagnostics))
        # Orography: the geopotential height 0/3/5 on the ground surface,
        # before the wave file's records.
        self.assertEqual(
            (
                orography.band,
                orography.discipline,
                orography.parameter_category,
                orography.parameter_number,
                orography.level_type,
                orography.level_value,
            ),
            (73, 0, 3, 5, 1, 0.0),
        )
        # The ocean fields: the skin temperature and the two sea ice fields
        # on the ground surface (value 0), then the wave fields on the water
        # surface as WAVEWATCH III writes it — value 1, which the registry
        # declares as None and so accepts — the wind sea the same way, and
        # the first swell partition on NCEP's local ordered-sequence surface
        # (241) at rank 1, which the registry declares exactly. The ice and
        # wave fields are the first records of GRIB2's oceanographic
        # discipline in the set.
        self.assertEqual(
            [
                (m.band, m.discipline, m.parameter_category, m.parameter_number, m.level_type, m.level_value)
                for m in ocean
            ],
            [
                (70, 0, 0, 0, 1, 0.0),
                (71, 10, 2, 0, 1, 0.0),
                (72, 10, 2, 1, 1, 0.0),
                (147, 10, 0, 3, 1, 1.0),
                (148, 10, 0, 11, 1, 1.0),
                (149, 10, 0, 10, 1, 1.0),
                (150, 10, 0, 5, 1, 1.0),
                (151, 10, 0, 6, 1, 1.0),
                (152, 10, 0, 4, 1, 1.0),
                (153, 10, 0, 8, 241, 1.0),
                (154, 10, 0, 9, 241, 1.0),
                (155, 10, 0, 7, 241, 1.0),
            ],
        )
        self.assertTrue(all(message.statistical_process is None for message in ocean))
        # The soil layers, after the orography: the temperature (2/0/2) then
        # the volumetric water (NCEP-local 2/0/192) in the four Noah layers,
        # each on the depth-below-land surface (106) from its upper bound in
        # metres — the scaled value NCEP writes at scale factor 2, read back
        # as the same float the registry declares.
        tops = [0.0, 0.1, 0.4, 1.0]
        self.assertEqual(
            [
                (m.band, m.discipline, m.parameter_category, m.parameter_number, m.level_type, m.level_value)
                for m in soil
            ],
            [(74 + index, 2, 0, 2, 106, top) for index, top in enumerate(tops)]
            + [(78 + index, 2, 0, 192, 106, top) for index, top in enumerate(tops)],
        )
        self.assertTrue(all(message.statistical_process is None for message in soil))
        # The height, temperature and relative humidity on the further
        # surfaces, then the wind pair on each, then the humidity on the two
        # highest, read last so the records before them keep their bands —
        # all on the isobaric surface in pascals.
        added_levels = [97500.0, 95000.0, 90000.0, 60000.0, 40000.0, 15000.0, 10000.0]
        humid_levels = added_levels[:5]
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_type, m.level_value) for m in added],
            [(82 + index, 3, 5, 100, level) for index, level in enumerate(added_levels)]
            + [(89 + index, 0, 0, 100, level) for index, level in enumerate(added_levels)]
            + [(96 + index, 1, 1, 100, level) for index, level in enumerate(humid_levels)]
            + [
                (101 + 2 * index + component, 2, 2 + component, 100, level)
                for index, level in enumerate(added_levels)
                for component in (0, 1)
            ]
            + [(115 + index, 1, 1, 100, level) for index, level in enumerate(added_levels[5:])],
        )
        # The six surfaces between those, the same way: the three scalars on
        # each, then the wind pairs.
        between_levels = [80000.0, 75000.0, 65000.0, 55000.0, 45000.0, 35000.0]
        self.assertEqual(
            [(m.band, m.parameter_category, m.parameter_number, m.level_type, m.level_value) for m in between],
            [
                (117 + 6 * field + index, category, number, 100, level)
                for field, (category, number) in enumerate(((3, 5), (0, 0), (1, 1)))
                for index, level in enumerate(between_levels)
            ]
            + [
                (135 + 2 * index + component, 2, 2 + component, 100, level)
                for index, level in enumerate(between_levels)
                for component in (0, 1)
            ],
        )
        self.assertTrue(
            all(message.discipline == 0 and message.statistical_process is None for message in added + between)
        )

    def test_rejects_non_grib_payload(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".grib2") as handle:
            handle.write(b"not a grib file at all, definitely long enough")
            handle.flush()
            with self.assertRaises(ConversionError):
                grib2.index_messages(Path(handle.name))

    def test_rejects_truncated_message(self) -> None:
        payload = FIXTURE.read_bytes()
        with tempfile.NamedTemporaryFile(suffix=".grib2") as handle:
            handle.write(payload[:1000])  # ends inside the first message
            handle.flush()
            with self.assertRaises(ConversionError):
                grib2.index_messages(Path(handle.name))


class InspectGribFastTests(unittest.TestCase):
    def test_matches_gdalinfo_on_fixture(self) -> None:
        variable_ids = ("tmp2m", "prate")
        fast = grib2.inspect_grib_fast(FIXTURE, variable_ids)
        reference = inspect_grib_multi(FIXTURE, variable_ids)
        self.assertEqual(set(fast), set(reference))
        for variable_id in variable_ids:
            fast_frame, reference_frame = fast[variable_id], reference[variable_id]
            self.assertEqual(fast_frame.band, reference_frame.band)
            self.assertEqual(fast_frame.run_time, reference_frame.run_time)
            self.assertEqual(fast_frame.valid_time, reference_frame.valid_time)
            self.assertEqual(fast_frame.lead_seconds, reference_frame.lead_seconds)
            self.assertEqual(
                raster_expression(variable_spec(variable_id), fast_frame.unit),
                raster_expression(variable_spec(variable_id), reference_frame.unit),
            )

    def test_missing_variable_raises_unless_optional(self) -> None:
        with self.assertRaises(ConversionError):
            grib2.inspect_grib_fast(FIXTURE, ("tmp2m", "dswrf"))
        frames = grib2.inspect_grib_fast(FIXTURE, ("tmp2m", "dswrf"), optional_ids=("dswrf",))
        self.assertEqual(set(frames), {"tmp2m"})


def _run_total_record(hours: int = 6, *, template: int = 8, bitmap: int = 255) -> bytes:
    """A 3 x 2 latitude/longitude record of JMA GSM's run total: 0/1/8
    accumulated (template 4.8) from the 2026-11-30 00Z analysis to
    ``hours``, the ground surface's value missing, simple packed at 8 bits."""
    identification = struct.pack(">IBHHBBBHBBBBBBB", 21, 1, 34, 0, 2, 1, 1, 2026, 11, 30, 0, 0, 0, 0, 1)
    grid = struct.pack(
        ">IBBIBBHBBIBIBIIIIIiIBiIIIB",
        72, 3, 0, 6, 0, 0, 0, 6, 255, 0xFFFFFFFF, 255, 0xFFFFFFFF, 255, 0xFFFFFFFF,
        3, 2, 0, 0xFFFFFFFF, 90_000_000, 0, 48, 88_750_000, 2_500_000, 1_250_000, 1_250_000, 0,
    )  # fmt: skip
    product = struct.pack(
        ">IBHHBBBBBHBBiBBIBBIHBBBBBBIBBBIBI",
        58, 4, 0, template, 1, 8, 2, 2, 255, 2, 30, 1, 0, 1, 0xFF, 0xFFFFFFFF, 255, 0xFF, 0xFFFFFFFF,
        2026, 11, 30, hours, 0, 0, 1, 0, 1, 2, 1, hours, 1, 0,
    )  # fmt: skip
    representation = struct.pack(">IBIHfhhBB", 21, 5, 6, 0, 0.0, 0, 0, 8, 0)
    sections = [identification, grid, product, representation, struct.pack(">IBB", 6, 6, bitmap)]
    sections.append(struct.pack(">IB", 11, 7) + bytes((0, 10, 20, 30, 40, 50)))
    body = b"".join(sections)
    return b"GRIB" + bytes((0, 0, 0, 2)) + struct.pack(">Q", 16 + len(body) + 4) + body + b"7777"


class ZeroAccumulationTests(unittest.TestCase):
    def test_the_analysis_record_is_an_empty_interval_of_zeros(self) -> None:
        step = _run_total_record()
        zero = grib2.zero_accumulation_at_analysis(step, "step")
        self.assertEqual(struct.unpack_from(">Q", zero, 8)[0], len(zero))
        self.assertEqual(zero[-4:], b"7777")
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "analysis.grib2"
            path.write_bytes(zero)
            (message,) = grib2.index_messages(path)
            source = Path(scratch) / "step.grib2"
            source.write_bytes(step)
            (first,) = grib2.index_messages(source)
        self.assertEqual(first.valid_time, datetime(2026, 11, 30, 6, tzinfo=UTC))
        self.assertEqual(message.reference_time, datetime(2026, 11, 30, tzinfo=UTC))
        self.assertEqual(message.valid_time, message.reference_time)
        self.assertEqual(
            (message.parameter_category, message.parameter_number, message.level_type, message.level_value),
            (1, 8, 1, None),
        )
        self.assertEqual((message.template, message.statistical_process), (8, 1))
        self.assertTrue(grib2.matches_variable(variable_spec("tp"), message))
        self.assertTrue(grib2.matches_variable(variable_spec("tp"), first))
        # The grid is the step's; the data, a constant 0 in no octets.
        self.assertEqual(zero[16:109], step[16:109])
        representation = zero[109 + 58 : 109 + 58 + 21]
        self.assertEqual(struct.unpack(">IBIHfhhBB", representation), (21, 5, 6, 0, 0.0, 0, 0, 0, 0))
        self.assertEqual(zero[-4 - 5 - 6 : -4], struct.pack(">IBB", 6, 6, 255) + struct.pack(">IB", 5, 7))
        # Restamping the analysis record again changes nothing.
        self.assertEqual(grib2.zero_accumulation_at_analysis(zero, "analysis"), zero)

    @requires_gdalinfo
    def test_gdal_reads_it_as_the_run_total_at_the_analysis(self) -> None:
        with tempfile.TemporaryDirectory() as scratch:
            path = Path(scratch) / "analysis.grib2"
            path.write_bytes(grib2.zero_accumulation_at_analysis(_run_total_record(), "step"))
            (band,) = dataset_info(path, description="inspect")["bands"]
            metadata = _metadata(band)
            self.assertEqual(metadata["GRIB_FORECAST_SECONDS"], "0")
            self.assertEqual(metadata["GRIB_REF_TIME"], metadata["GRIB_VALID_TIME"])
            self.assertTrue(_band_matches("tp", metadata, str(band.get("description", ""))))
            self.assertEqual(grib2.inspect_grib_fast(path, ("tp",)), inspect_grib_multi(path, ("tp",)))

    def test_only_a_standalone_template_4_8_record_is_restamped(self) -> None:
        with self.assertRaises(ConversionError):
            grib2.zero_accumulation_at_analysis(_run_total_record(template=0), "instantaneous")
        with self.assertRaises(ConversionError):
            grib2.zero_accumulation_at_analysis(_run_total_record(bitmap=254), "reused bitmap")
        with self.assertRaises(ConversionError):
            grib2.zero_accumulation_at_analysis(_run_total_record()[:-1], "truncated")
        step = _run_total_record()
        with self.assertRaises(ConversionError):
            body = step[16:-4] * 2
            grib2.zero_accumulation_at_analysis(step[:8] + struct.pack(">Q", len(body) + 20) + body + b"7777", "two")


class MatcherTests(unittest.TestCase):
    def _message(self, **overrides) -> grib2.MessageInfo:
        base = dict(
            band=1,
            discipline=0,
            parameter_category=1,
            parameter_number=7,
            level_type=1,
            level_value=0.0,
            reference_time=datetime(2026, 8, 19, 6, tzinfo=UTC),
            valid_time=datetime(2026, 8, 19, 7, tzinfo=UTC),
            statistical_process=None,
        )
        base.update(overrides)
        return grib2.MessageInfo(**base)

    def test_instantaneous_rate_rejects_averaged_record(self) -> None:
        averaged = self._message(statistical_process=0)
        self.assertFalse(grib2._matches(variable_spec("prate"), averaged))
        self.assertTrue(grib2._matches(variable_spec("prate_ave"), averaged))
        self.assertTrue(grib2._matches(variable_spec("prate"), self._message()))
        self.assertFalse(grib2._matches(variable_spec("prate_ave"), self._message()))

    def test_missing_level_value_accepted_only_when_spec_allows(self) -> None:
        accumulation = self._message(parameter_number=193, level_value=None, statistical_process=1)
        self.assertTrue(grib2._matches(variable_spec("tp"), accumulation))
        self.assertFalse(grib2._matches(variable_spec("prate"), self._message(level_value=None)))

    def test_the_run_total_alternate_needs_the_accumulation(self) -> None:
        # JMA GSM's run total: the WMO 0/1/8 accumulated, the surface value
        # missing (apcp's identity names 0, so apcp does not take it).
        gsm = self._message(parameter_number=8, level_value=None, statistical_process=1, template=8)
        self.assertTrue(grib2._matches(variable_spec("tp"), gsm))
        self.assertEqual(grib2._matching_unit(variable_spec("tp"), gsm), "kg/(m^2)")
        self.assertFalse(grib2._matches(variable_spec("apcp"), gsm))
        self.assertFalse(grib2._matches(variable_spec("tp"), self._message(parameter_number=8, level_value=None)))
        self.assertFalse(
            grib2._matches(variable_spec("tp"), self._message(parameter_number=8, statistical_process=0, template=8))
        )

    def test_alias_triple_matches_on_the_same_surface_only(self) -> None:
        # ECMWF msl: plain pressure (0/3/0) on the mean sea level surface is
        # the registry's PRMSL (0/3/1); the same triple at the ground is the
        # surface pressure, a different field.
        prmsl = variable_spec("prmsl")
        self.assertTrue(grib2._matches(prmsl, self._message(parameter_category=3, parameter_number=1, level_type=101)))
        self.assertTrue(grib2._matches(prmsl, self._message(parameter_category=3, parameter_number=0, level_type=101)))
        self.assertFalse(grib2._matches(prmsl, self._message(parameter_category=3, parameter_number=0, level_type=1)))
        # RRFS's only sea level pressure; the index reads it where no PRMSL is.
        self.assertTrue(
            grib2._matches(prmsl, self._message(parameter_category=3, parameter_number=192, level_type=101))
        )
        self.assertFalse(grib2._matches(prmsl, self._message(parameter_category=3, parameter_number=192, level_type=1)))


if __name__ == "__main__":
    unittest.main()
