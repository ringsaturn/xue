"""The AIFS source: ECMWF's data-driven model from the same open data
service as the IFS, fetched by the IFS path under another model directory
(``aifs-single`` beside ``ifs``, :data:`xuebuild.fetch.ecmwf.ECMWF_OPEN_DATA_MODELS`),
every cycle six-hourly to 360 hours.

What is new with it. The open data encodes four fields differently from
the IFS: the run-total precipitation is the WMO 0/1/52 (a *rate* to GDAL's
tables, TPRATE in kg/(m^2*s)) written as an accumulation in kg/m², a
millimetre, where the IFS's local 0/1/193 is in metres; the total cloud
cover is the WMO 0/6/1 in percent as a layer from the ground surface to
the top of the atmosphere, where the IFS's is the local 0/6/192 fraction;
and the three layer cloud covers, which IFS open data does not carry, sit
on ECMWF's layer boundaries as first fixed surfaces (the ground, 800 hPa,
450 hPa) rather than GRIB2's cloud layer surfaces (214 / 224 / 234). Each
is a ``RecordAlternate`` accepted under the GFS identity, and the
millimetre accumulation is a unit rule (the ``precipitation-accumulation``
rule's millimetre spellings)
the converter reads off the alternate's unit so the plane is not scaled
up a thousandfold.

``tests/fixtures/aifs.2026091700.f000.crop.grib2`` and ``f006`` are the
same 80 x 80 cell Kara Sea window as the IFS fixture (60–80E, 65–85N: sea
ice, open water and land), the analysis and the first step of the
2026-09-17 00Z cycle, every record the source fetches in source order —
thirty-five at the analysis (the orography among them) and thirty-four at
the step, the ``oper`` stream's (the two soil layers AIFS carries among
them) then the two ``wave`` records.
"""

from __future__ import annotations

import json
import unittest
from datetime import UTC, datetime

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
from xuebuild import grib2, quantize
from xuebuild.discover import analysis_optional_ids, published_bundle_ids
from xuebuild.errors import ConversionError, DownloadError
from xuebuild.fetch.ecmwf import (
    ECMWF_OPEN_DATA_MODELS,
    ecmwf_companion_object_url,
    ecmwf_object_url,
)
from xuebuild.fetch.runs import (
    _run_is_complete,
    model_object_url,
    resolve_run,
)
from xuebuild.gdal import raster_expression
from xuebuild.http import ECMWF_BASE_URLS
from xuebuild.model import GfsRun
from xuebuild.sources import ECMWF_ENSEMBLE_PRODUCT_IDS, source_spec
from xuebuild.stac import _PROSE
from xuebuild.variables import variable_spec

FIXTURE_FRAMES = [FIXTURES / "aifs.2026091700.f000.crop.grib2", FIXTURES / "aifs.2026091700.f006.crop.grib2"]
AIFS = source_spec("aifs")
ECMWF = source_spec("ecmwf")
GFS = source_spec("gfs")
# What AIFS open data does not carry of the IFS set (no relative humidity on
# any pressure level, no gust, CAPE, ice thickness or peak period, no soil
# below the IFS's second layer), what the
# IFS source publishes on the isobaric surfaces the AIFS source has not
# taken up yet (the heights, temperatures and winds beyond the synoptic
# levels, and the turbulence index they would feed; the records exist in
# the AIFS open data), and what AIFS adds.
DROPPED = tuple(f"rh{level}" for level in (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100)) + (
    "ptypeec",
    "gust",
    "cape",
    "icetk",
    "perpw",
    "tsoil3",
    "tsoil4",
    "soilw3",
    "soilw4",
)
NOT_TAKEN_UP = (
    "hgt1000",
    "hgt925",
    "hgt600",
    "hgt400",
    "hgt300",
    "hgt200",
    "hgt150",
    "hgt100",
    "tmp1000",
    "tmp700",
    "tmp600",
    "tmp400",
    "tmp300",
    "tmp250",
    "tmp200",
    "tmp150",
    "tmp100",
    "wind1000",
    "wind700",
    "wind600",
    "wind500",
    "wind400",
    "wind300",
    "wind200",
    "wind150",
    "wind100",
    "cat300",
    "cat250",
    "cat200",
)
ADDED = ("lcdc", "mcdc", "hcdc")

#: The reference build every class here reads (tests/_support.py).
REFERENCE = ReferenceBuild("aifs", "2026091700", FIXTURE_FRAMES)


def tearDownModule() -> None:
    REFERENCE.cleanup()


class SourceRegistryTests(unittest.TestCase):
    def test_aifs_publishes_the_ifs_set_less_what_it_lacks_plus_the_cloud_layers(self) -> None:
        gfs = published_bundle_ids(GFS)
        # The IFS ensemble's statistics are no part of the deterministic set.
        ecmwf = tuple(
            bundle_id for bundle_id in published_bundle_ids(ECMWF) if bundle_id not in ECMWF_ENSEMBLE_PRODUCT_IDS
        )
        aifs = published_bundle_ids(AIFS)
        self.assertEqual([bundle_id for bundle_id in gfs if bundle_id in aifs], list(aifs), "GFS order")
        for bundle_id in DROPPED:
            self.assertIn(bundle_id, ecmwf)
            self.assertNotIn(bundle_id, aifs)
        for bundle_id in ADDED:
            self.assertNotIn(bundle_id, ecmwf)
            self.assertIn(bundle_id, aifs)
        self.assertEqual(set(aifs) - set(ecmwf), set(ADDED))
        self.assertEqual(set(ecmwf) - set(aifs), set(DROPPED) | set(NOT_TAKEN_UP))
        self.assertEqual(len(aifs), 32)
        # The 850 hPa specific humidity still feeds the two derivations.
        self.assertIn("qflux850", aifs)
        self.assertIn("thetae850", aifs)
        self.assertIn("wave", aifs)

    def test_the_axis_is_six_hourly_to_360_from_every_cycle(self) -> None:
        self.assertEqual(AIFS.steps, ((360, 6),))
        self.assertEqual(AIFS.horizon_hours, 360)
        self.assertEqual(AIFS.cycle_hours, 6)
        self.assertEqual(AIFS.forecast_hours(360), list(range(0, 361, 6)))
        with self.assertRaises(DownloadError):
            AIFS.forecast_hours(3)

    def test_the_grid_video_and_catalog_prose(self) -> None:
        self.assertEqual(AIFS.production_grid, ECMWF.production_grid)
        self.assertEqual(AIFS.tile, ECMWF.tile)
        self.assertFalse(AIFS.video)
        self.assertIn("aifs", _PROSE["sources"])
        self.assertEqual(_PROSE["sources"]["aifs"]["license"], "CC-BY-4.0")

    def test_every_input_names_its_open_data_record(self) -> None:
        for variable_id in AIFS.input_variable_ids:
            self.assertNotEqual(variable_spec(variable_id).ecmwf_param, "", variable_id)
        self.assertEqual(
            {
                variable_id: variable_spec(variable_id).ecmwf_param
                for variable_id in ("tcdc", *ADDED, "tmpsfc", "htsgw", "dirpw")
            },
            {
                "tcdc": "tcc",
                "lcdc": "lcc",
                "mcdc": "mcc",
                "hcdc": "hcc",
                "tmpsfc": "skt",
                "htsgw": "swh",
                "dirpw": "mwd",
            },
        )
        self.assertEqual(AIFS.companion_files[0].variable_ids, ("htsgw", "dirpw"))
        self.assertEqual(AIFS.primary_input_ids(), AIFS.input_variable_ids[:-2])

    def test_only_the_rate_is_absent_at_the_analysis(self) -> None:
        self.assertEqual(AIFS.optional_at_analysis, ())
        self.assertEqual(analysis_optional_ids(AIFS, published_bundle_ids(AIFS)), ("prate",))
        self.assertEqual(AIFS.statistical_processes, (("prate", 0),))


class RegistryAlternateTests(unittest.TestCase):
    def test_the_five_aifs_encodings_are_alternates_of_the_gfs_identities(self) -> None:
        tp = variable_spec("tp")
        # The second is JMA GSM's 0/1/8 run total.
        aifs_tp, _gsm_tp = tp.grib2_alternates
        self.assertEqual(
            (aifs_tp.triple, aifs_tp.level_type, aifs_tp.statistical, aifs_tp.gdal_unit),
            ((0, 1, 52), 1, 1, "kg/(m^2*s)"),
        )
        self.assertEqual((tp.grib2_number, tp.gdal_unit), (193, "-"), "the IFS record is still the identity")
        tcdc = variable_spec("tcdc")
        # The third alternate is NCEP's CFSv2 spelling of the identity's own
        # surface, not an AIFS encoding (tests/test_cfs.py).
        self.assertEqual(
            [(alternate.triple, alternate.level_type) for alternate in tcdc.grib2_alternates],
            [((0, 6, 192), 1), ((0, 6, 1), 1), ((0, 6, 1), 200)],
        )
        self.assertEqual(tcdc.grib2_alternates[1].gdal_unit, "", "percent, the identity's own unit")
        for layer, number, surface, value in (
            ("lcdc", 3, 1, None),
            ("mcdc", 4, 100, 80000.0),
            ("hcdc", 5, 100, 45000.0),
        ):
            spec = variable_spec(layer)
            (alternate,) = spec.grib2_alternates
            self.assertEqual(
                (alternate.triple, alternate.level_type, alternate.level_value), ((0, 6, number), surface, value)
            )
            self.assertEqual(
                spec.grib2_level_type, {"lcdc": 214, "mcdc": 224, "hcdc": 234}[layer], "the identity written"
            )

    def test_the_millimetre_accumulation_is_left_alone(self) -> None:
        tp = variable_spec("tp")
        for unit in ("kg/(m^2*s)", "[kg/(m^2*s)]", "kg m**-2", "kg/m^2", "mm"):
            self.assertEqual(raster_expression(tp, unit), "A", unit)
        for unit in ("-", "m", ""):
            self.assertEqual(raster_expression(tp, unit), "A*1000", unit)
        with self.assertRaises(ConversionError):
            raster_expression(tp, "in")


class FetchTests(unittest.TestCase):
    def test_the_model_directory_sits_beside_the_ifs(self) -> None:
        run = GfsRun(datetime(2026, 9, 17, 0, tzinfo=UTC))
        self.assertEqual(
            {model: data.directory for model, data in ECMWF_OPEN_DATA_MODELS.items()},
            {"ecmwf": "ifs", "aifs": "aifs-single", "ifs": "ifs"},
        )
        self.assertEqual(
            ecmwf_object_url(run, 6, model="aifs"),
            "https://storage.googleapis.com/ecmwf-open-data/20260917/00z/aifs-single/0p25/oper/20260917000000-6h-oper-fc.grib2",
        )
        self.assertEqual(
            ecmwf_companion_object_url(run, 360, "wave", model="aifs"),
            "https://storage.googleapis.com/ecmwf-open-data/20260917/00z/aifs-single/0p25/wave/20260917000000-360h-wave-fc.grib2",
        )
        self.assertEqual(model_object_url(run, 6, "aifs"), ecmwf_object_url(run, 6, model="aifs"))
        self.assertEqual(model_object_url(run, 6, "ecmwf"), ecmwf_object_url(run, 6))
        self.assertTrue(
            ecmwf_object_url(run, 6, model="aifs", base_url=ECMWF_BASE_URLS[1]).startswith(ECMWF_BASE_URLS[1])
        )
        with self.assertRaises(DownloadError):
            ecmwf_object_url(run, 6, model="gfs")

    def test_a_run_is_complete_only_with_both_streams_on_one_mirror(self) -> None:
        run = GfsRun(datetime(2026, 9, 17, 0, tzinfo=UTC))
        probed: list[str] = []

        def exists(url: str) -> bool:
            probed.append(url)
            return "/aifs-single/" in url and ("/wave/" not in url or "-0h-" in url)

        self.assertFalse(_run_is_complete(run, 360, "aifs", exists))
        self.assertTrue(all("/aifs-single/0p25/" in url for url in probed))
        self.assertTrue(any(url.endswith("/wave/20260917000000-360h-wave-fc.grib2") for url in probed))
        self.assertTrue(_run_is_complete(run, 360, "aifs", lambda url: "/aifs-single/" in url))

    def test_every_cycle_reaches_360_hours(self) -> None:
        # The IFS skips its 06/18 cycles past 90 hours; AIFS does not.
        now = datetime(2026, 9, 17, 12, 30, tzinfo=UTC)
        seen: list[str] = []

        def exists(url: str) -> bool:
            seen.append(url)
            return "/06z/" in url

        run = resolve_run("latest", hours=360, now=now, exists=exists, model="aifs")
        self.assertEqual(run.id, "2026091706")
        self.assertTrue(any("/12z/aifs-single/" in url for url in seen), "the newest cycle is probed first")
        seen.clear()
        run = resolve_run(
            "latest", hours=240, now=now, exists=lambda url: "/00z/" in url and "/ifs/" in url, model="ecmwf"
        )
        self.assertEqual(run.id, "2026091700")


class MatcherTests(unittest.TestCase):
    def test_the_header_index_finds_every_input_in_source_order(self) -> None:
        for path, expected in zip(FIXTURE_FRAMES, (35, 34)):
            frames = grib2.inspect_grib_fast(path, AIFS.input_variable_ids, optional_ids=("orog",))
            self.assertEqual(len(frames), expected, path.name)
            present = [variable_id for variable_id in AIFS.input_variable_ids if variable_id in frames]
            self.assertEqual([frames[variable_id].band for variable_id in present], list(range(1, expected + 1)))
        step = grib2.inspect_grib_fast(FIXTURE_FRAMES[1], AIFS.input_variable_ids, optional_ids=("orog",))
        self.assertNotIn("orog", step)
        self.assertEqual(step["tp"].lead_seconds, 6 * 3600)
        # The alternates' own units where they have one, the identity's
        # otherwise.
        self.assertEqual(step["tp"].unit, "kg/(m^2*s)")
        self.assertEqual(step["tcdc"].unit, "%")
        for layer in ADDED:
            self.assertEqual(step[layer].unit, "%")
        self.assertEqual(step["tmpsfc"].unit, "C")
        self.assertEqual(step["dirpw"].unit, "Degree true")

    def test_the_records_are_what_the_alternates_say(self) -> None:
        by_band = {message.band: message for message in grib2.index_messages(FIXTURE_FRAMES[1])}
        frames = grib2.inspect_grib_fast(FIXTURE_FRAMES[1], AIFS.input_variable_ids, optional_ids=("orog",))
        tp = by_band[frames["tp"].band]
        self.assertEqual((tp.discipline, tp.parameter_category, tp.parameter_number), (0, 1, 52))
        self.assertEqual((tp.level_type, tp.statistical_process), (1, 1))
        tcc = by_band[frames["tcdc"].band]
        self.assertEqual(
            (tcc.parameter_category, tcc.parameter_number, tcc.level_type, tcc.level_value), (6, 1, 1, None)
        )
        lcc = by_band[frames["lcdc"].band]
        self.assertEqual((lcc.parameter_number, lcc.level_type, lcc.level_value), (3, 1, None))
        mcc = by_band[frames["mcdc"].band]
        self.assertEqual((mcc.parameter_number, mcc.level_type, mcc.level_value), (4, 100, 80000.0))
        hcc = by_band[frames["hcdc"].band]
        self.assertEqual((hcc.parameter_number, hcc.level_type, hcc.level_value), (5, 100, 45000.0))
        skt = by_band[frames["tmpsfc"].band]
        self.assertEqual((skt.parameter_number, skt.level_type), (17, 1))
        self.assertEqual(by_band[frames["htsgw"].band].parameter_number, 3)
        self.assertEqual(by_band[frames["dirpw"].band].parameter_number, 14)

    @requires_gdalinfo
    def test_gdalinfo_agrees_with_the_header_index(self) -> None:
        assert_gdalinfo_agrees(self, ((path, AIFS.input_variable_ids, ("orog",)) for path in FIXTURE_FRAMES))


class ConversionTests(unittest.TestCase):
    """The two-frame fixture through the reference pipeline: the module's
    reference build, which the parity case compares the wheel's against."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.output = REFERENCE.run_directory
        _, cls.report = REFERENCE.get()

    def _plane(self, variable_id: str, offset: int, member: int = 1) -> tuple[np.ndarray, dict]:
        bundle = stored_bundle(self.output, variable_id)
        return bundle.decode_plane(member, offset), bundle.metadata

    def test_every_published_bundle_is_written_and_no_video(self) -> None:
        manifest = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(manifest["model"], "AIFS")
        self.assertEqual(manifest["product"], "aifs-single-0p25")
        self.assertEqual([bundle["variable"] for bundle in manifest["bundles"]], list(published_bundle_ids(AIFS)))
        self.assertFalse(any("video" in bundle for bundle in manifest["bundles"]))
        self.assertEqual(self.report["videos"], [])

    def test_the_rate_is_the_millimetre_total_over_the_step(self) -> None:
        # The fixture's step carries up to 3.4 mm over six hours; a plane
        # scaled a thousandfold would be all overflow.
        codes, metadata = self._plane("prate", 6)
        self.assertEqual(
            metadata["time"], {"unitSeconds": 3600, "firstFrameOffset": 6, "frameCount": 1, "frameStep": 1}
        )
        quantization = metadata["variables"][0]["quantization"]
        self.assertNotIn(quantization["overflowCode"], codes)
        codebook = quantize.PROFILES["quality"]["prate"]
        rates = codebook.decode(codes)
        self.assertGreater(float(rates.max()), 0.4)
        self.assertLess(float(rates.max()), 0.7, "3.4 mm over six hours is under 0.6 mm/h")
        self.assertEqual(metadata["variables"][0]["parameter"]["typeOfStatisticalProcessing"], 0)
        _, tmp2m = self._plane("tmp2m", 0)
        self.assertEqual(tmp2m["time"], {"unitSeconds": 3600, "firstFrameOffset": 0, "frameCount": 2, "frameStep": 6})

    def test_the_cloud_covers_reach_the_codebook_in_percent(self) -> None:
        for variable_id, number, surface in (("tcdc", 1, 10), ("lcdc", 3, 214), ("mcdc", 4, 224), ("hcdc", 5, 234)):
            codes, metadata = self._plane(variable_id, 6)
            quantization = metadata["variables"][0]["quantization"]
            self.assertEqual(quantization["scale"], 0.5, variable_id)
            self.assertEqual(int(codes.max()), 200, f"an overcast {variable_id} cell is 100 %")
            self.assertEqual(int(codes.min()), 0, variable_id)
            parameter = metadata["variables"][0]["parameter"]
            self.assertEqual(
                (parameter["parameterNumber"], parameter["typeOfFirstFixedSurface"]),
                (number, surface),
                "the GFS identity is written",
            )
            self.assertIsNone(parameter["scaledValueOfFirstFixedSurface"])

    def test_land_is_the_bottom_of_the_wave_codebook(self) -> None:
        codes, _ = self._plane("htsgw", 0)
        self.assertNotIn(255, codes)
        self.assertGreater(float(np.mean(codes == 0)), 0.25, "a third of the window is land")
        u, _ = self._plane("wave", 0, 1)
        v, _ = self._plane("wave", 0, 2)
        self.assertGreater(float(np.mean((u == 127) & (v == 127))), 0.25, "land is (0, 0) in the wave vector")
        self.assertGreater(int(u.max()), 127)
        skin, _ = self._plane("tmpsfc", 0)
        self.assertLess(float(np.mean(skin == 0)), 0.01)


class NativeParityTests(ParityCase, unittest.TestCase):
    """The same two frames through both encoders, byte for byte — the five
    AIFS encodings under their alternates, the millimetre accumulation, the
    bitmap fill and the wave vector, on real AIFS records."""

    reference = REFERENCE
    expect = (store_path("aifs.2026091700", "lcdc"), store_path("aifs.2026091700", "wave", "uwave"))


if __name__ == "__main__":
    unittest.main()
