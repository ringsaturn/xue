"""The GSM source: JMA's Global Spectral Model on the 1.25° grid it
exchanges through WMO, from GISC Tokyo's open directory. A cycle is two
objects, each one GRIB2 message of thousands of fields: the fetch downloads
the objects the axis reaches, rewrites each one message per field and cuts
each frame out of it by the records' GRIB2 identities and valid times.

JMA writes an isobaric surface as hectopascals with the scale factor -2
(the octet 0x82), which the header index reads as GRIB2's
sign-and-magnitude. Three things are the source's own: the precipitation
is the run total under the WMO 0/1/8 accumulated from the analysis (the
``accumulation-from-start`` rule), with no record at the analysis, where the
fetch writes a zero one in pure Python; the 10 hPa surface, which GDAL spells
``1000-ISBL``, 1000 hPa's short name in hectopascals, so the isobaric matcher
reads the surface off the assembled template; and the relative vorticity,
published in 10⁻⁵ s⁻¹ (the ``per-second-to-1e-5`` unit rule).

``tests/fixtures/gsm.2026113000.f000.crop.grib2`` and ``f006`` are a 32 x 24
cell window from 110°E to 148.75°E and 55°N to 26.25°N (Japan, Korea, north
and east China and the sea east of Japan) of the analysis and the first step
of the 2026-11-30 00Z cycle, every record the source fetches in source
order: ninety-four at each, the analysis's precipitation the zero record.
"""

from __future__ import annotations

import json
import shutil
import struct
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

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
from xuebuild.fetch import packages
from xuebuild.fetch.packages import (
    GSM_PACKAGES,
    gsm_package,
    gsm_package_url,
)
from xuebuild.fetch.runs import (
    _run_is_complete,
    model_object_url,
    resolve_run,
)
from xuebuild.gdal import inspect_grib_multi
from xuebuild.model import GfsRun
from xuebuild.sources import GSM_HUMIDITY_LEVELS_HPA, GSM_LEVELS_HPA, GSM_VORTICITY_LEVELS_HPA, source_spec
from xuebuild.stac import _PROSE

FIXTURE_FRAMES = [FIXTURES / "gsm.2026113000.f000.crop.grib2", FIXTURES / "gsm.2026113000.f006.crop.grib2"]
GSM = source_spec("gsm")
RUN = GfsRun(datetime(2026, 11, 30, 0, tzinfo=UTC))

#: The reference build every class here reads (tests/_support.py).
REFERENCE = ReferenceBuild("gsm", "2026113000", FIXTURE_FRAMES)


def tearDownModule() -> None:
    REFERENCE.cleanup()


def _fields(path: Path) -> list[bytes]:
    data = path.read_bytes()
    return [data[offset : offset + length] for offset, length in grib2.message_spans(path)]


def _fields_of(data: bytes) -> list[bytes]:
    """The messages of a GRIB2 byte string, in order."""
    fields: list[bytes] = []
    offset = 0
    while offset < len(data):
        (length,) = struct.unpack_from(">Q", data, offset + 8)
        fields.append(data[offset : offset + length])
        offset += length
    return fields


def _sections(message: bytes) -> list[bytes]:
    """The sections of a single-field message between the indicator and the
    end marker."""
    sections: list[bytes] = []
    position = 16
    while position < len(message) - 4:
        (length,) = struct.unpack_from(">I", message, position)
        sections.append(message[position : position + length])
        position += length
    return sections


def _numbered(message: bytes) -> dict[int, bytes]:
    """The sections of a single-field message by number: GDAL's writer adds
    a local use section (2) between the identification and the grid."""
    return {section[4]: section for section in _sections(message)}


def _multi_field(messages: list[bytes]) -> bytes:
    """One GRIB2 message carrying the fields of ``messages`` (which share
    their identification, local use and grid sections), the way JMA writes
    a package: those once, then sections 4 to 7 per field."""
    first = _numbered(messages[0])
    body = b"".join(first[number] for number in (1, 2, 3) if number in first)
    for message in messages:
        sections = _numbered(message)
        body += b"".join(sections[number] for number in (4, 5, 6, 7))
    return messages[0][:8] + struct.pack(">Q", 16 + len(body) + 4) + body + b"7777"


class SourceRegistryTests(unittest.TestCase):
    def test_the_published_set(self) -> None:
        self.assertEqual(
            GSM_LEVELS_HPA, (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20, 10)
        )
        self.assertEqual(GSM_HUMIDITY_LEVELS_HPA, GSM_LEVELS_HPA[:8])
        self.assertEqual(GSM_VORTICITY_LEVELS_HPA, (925, 700, 500, 250))
        bundles = published_bundle_ids(GSM)
        self.assertEqual(bundles[:4], ("tmp2m", "prate", "prmsl", "rh2m"))
        self.assertIn("hgt500", bundles)
        self.assertIn("tmp850", bundles)
        self.assertIn("vvel700", bundles)
        self.assertIn("wind250", bundles)
        self.assertNotIn("rh250", bundles)
        # The stratosphere: the height, the temperature and the wind on 70
        # to 10 hPa, and nothing else there.
        for level in (70, 50, 30, 20, 10):
            for bundle_id in (f"hgt{level}", f"tmp{level}", f"wind{level}"):
                self.assertIn(bundle_id, bundles)
        for bundle_id in ("rh70", "vvel70", "rh10"):
            self.assertNotIn(bundle_id, bundles)
        for level in GSM_VORTICITY_LEVELS_HPA:
            self.assertIn(f"relv{level}", bundles)
        self.assertNotIn("relv850", bundles)
        self.assertEqual(bundles[-1], "wind10")
        self.assertEqual(len(GSM.input_variable_ids), 94)
        self.assertEqual(GSM.input_variable_ids[:2], ("tmp2m", "tp"))
        # The temperature and precipitation pair, the default.
        self.assertEqual(GSM.core_bundle_ids, ("tmp2m", "prate"))
        self.assertTrue(GSM.accumulated_precipitation)
        # The total is written at the analysis by the fetch: nothing is
        # optional there, and the rate starts at the first step.
        self.assertEqual(GSM.optional_at_analysis, ())
        self.assertEqual(analysis_optional_ids(GSM, bundles), ("prate",))
        self.assertEqual(GSM.statistical_processes, (("prate", 0),))

    def test_the_axis_is_six_hourly_to_132_then_twelve_hourly_to_264(self) -> None:
        self.assertEqual(GSM.steps, ((132, 6), (264, 12)))
        self.assertEqual(GSM.cycle_hours, 12)
        hours = GSM.forecast_hours(264)
        self.assertEqual(len(hours), 34)
        self.assertEqual(hours[:23], list(range(0, 133, 6)))
        self.assertEqual(hours[23:], list(range(144, 265, 12)))

    def test_the_grid(self) -> None:
        self.assertEqual(GSM.production_grid, (288, 145))
        self.assertEqual(GSM.tile, (48, 29))
        self.assertEqual(GSM.variant_factors, ())
        prose = _PROSE["sources"]["gsm"]
        self.assertEqual(prose["license"], "other")
        self.assertIn("Japan Meteorological Agency", prose["description"])


class FetchTests(unittest.TestCase):
    def test_every_step_lies_in_one_package(self) -> None:
        for hour in GSM.forecast_hours(264):
            first, last = gsm_package(hour)
            self.assertIn((first, last), GSM_PACKAGES)
            self.assertTrue(first <= hour <= last)
        self.assertEqual({gsm_package(hour) for hour in GSM.forecast_hours(264)}, set(GSM_PACKAGES))
        with self.assertRaises(DownloadError):
            gsm_package(138)

    def test_the_package_urls(self) -> None:
        base = (
            "https://www.wis-jma.go.jp/d/o/RJTD/GRIB/Global_Spectral_Model/Latitude_Longitude/1.25_1.25/"
            "90.0_-90.0_0.0_358.75/Upper_air_layers/20261130/000000/"
            "W_jp-JMA-tokyo,MODEL,JMA+gsm+gpv,C_RJTD_20261130000000_GSM_GPV_Rgl_Gll1p25deg_L-all_"
        )
        self.assertEqual(gsm_package_url(RUN, (0, 132)), base + "FD0000-0512_grib2.bin")
        self.assertEqual(gsm_package_url(RUN, (144, 264)), base + "FD0600-1100_grib2.bin")
        self.assertEqual(model_object_url(RUN, 156, "gsm"), gsm_package_url(RUN, (144, 264)))

    def test_a_run_is_complete_with_every_package_its_axis_reaches(self) -> None:
        probed: list[str] = []

        def exists(url: str) -> bool:
            probed.append(url)
            return True

        self.assertTrue(_run_is_complete(RUN, 264, "gsm", exists))
        self.assertEqual(len(probed), 2)
        probed.clear()
        self.assertTrue(_run_is_complete(RUN, 132, "gsm", exists))
        self.assertEqual(len(probed), 1)
        self.assertFalse(_run_is_complete(RUN, 264, "gsm", lambda url: "FD0600-1100" not in url))

    def test_latest_walks_back_to_a_complete_cycle(self) -> None:
        now = datetime(2026, 11, 30, 14, 0, tzinfo=UTC)
        run = resolve_run("latest", hours=264, now=now, exists=lambda url: "/000000/" in url, model="gsm")
        self.assertEqual(run.id, "2026113000")

    def test_a_frame_is_cut_out_of_a_split_package(self) -> None:
        # The two frames joined into one multi-field message stand in for a
        # package: split, then cut, each frame comes back record for record.
        scratch = Path(tempfile.mkdtemp(prefix="xue-gsm-package-"))
        self.addCleanup(shutil.rmtree, scratch, True)
        package = packages._gsm_package_path(RUN, (0, 132), scratch)
        package.parent.mkdir(parents=True)
        package.write_bytes(_multi_field(_fields(FIXTURE_FRAMES[0]) + _fields(FIXTURE_FRAMES[1])))
        fields = packages._gsm_fields_path(RUN, (0, 132), scratch)
        self.assertEqual(grib2.split_fields(package, fields), 188)
        self.assertEqual(packages.download_gsm_payload(RUN, 6, GSM, scratch), FIXTURE_FRAMES[1].read_bytes())
        # The analysis: every record as the package has it, but the
        # precipitation, which is the first step's restamped as a zero
        # total (the fixture's is that record as GDAL's writer re-encoded
        # it, so the bytes differ).
        tp = GSM.input_variable_ids.index("tp")
        analysis = _fields_of(packages.download_gsm_payload(RUN, 0, GSM, scratch))
        expected = _fields(FIXTURE_FRAMES[0])
        self.assertEqual(analysis[:tp] + analysis[tp + 1 :], expected[:tp] + expected[tp + 1 :])
        first_step = _fields(FIXTURE_FRAMES[1])[tp]
        self.assertEqual(analysis[tp], grib2.zero_accumulation_at_analysis(first_step, "f006"))
        with self.assertRaises(DownloadError):
            packages.download_gsm_payload(RUN, 12, GSM, scratch)


class SplitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Path(tempfile.mkdtemp(prefix="xue-gsm-split-"))
        self.addCleanup(shutil.rmtree, self.scratch, True)

    def _split(self, data: bytes) -> list[bytes]:
        source = self.scratch / "in.grib2"
        output = self.scratch / "out.grib2"
        source.write_bytes(data)
        grib2.split_fields(source, output)
        return _fields(output)

    def test_a_multi_field_message_splits_into_its_fields(self) -> None:
        messages = _fields(FIXTURE_FRAMES[0])[:5]
        self.assertEqual(self._split(_multi_field(messages)), messages)

    def test_single_field_messages_come_out_unchanged(self) -> None:
        self.assertEqual(self._split(FIXTURE_FRAMES[1].read_bytes()), _fields(FIXTURE_FRAMES[1]))

    def test_a_reused_bitmap_is_written_out(self) -> None:
        message = _fields(FIXTURE_FRAMES[0])[0]
        sections = _numbered(message)
        bitmap = struct.pack(">IBB", 6 + 3, 6, 0) + b"\xff\xff\xff"
        reused = struct.pack(">IBB", 6, 6, 254)
        body = b"".join(sections[number] for number in (1, 2, 3) if number in sections)
        body += sections[4] + sections[5] + bitmap + sections[7]
        body += sections[4] + sections[5] + reused + sections[7]
        joined = message[:8] + struct.pack(">Q", 16 + len(body) + 4) + body + b"7777"
        first, second = self._split(joined)
        self.assertEqual(first, second)
        self.assertIn(bitmap, second)

    def test_a_truncated_message_is_refused(self) -> None:
        data = _multi_field(_fields(FIXTURE_FRAMES[0])[:2])
        with self.assertRaises(ConversionError):
            self._split(data[:-10])
        with self.assertRaises(ConversionError):
            self._split(data + b"GRIB")


class MatcherTests(unittest.TestCase):
    def test_the_header_index_finds_every_input_in_source_order(self) -> None:
        for path in FIXTURE_FRAMES:
            frames = grib2.inspect_grib_fast(path, GSM.input_variable_ids)
            self.assertEqual(len(frames), 94, path.name)
            self.assertEqual([frames[variable_id].band for variable_id in GSM.input_variable_ids], list(range(1, 95)))

    def test_the_analysis_total_is_an_empty_accumulation_of_zeros(self) -> None:
        by_band = {message.band: message for message in grib2.index_messages(FIXTURE_FRAMES[0])}
        tp = by_band[grib2.inspect_grib_fast(FIXTURE_FRAMES[0], ("tp",))["tp"].band]
        self.assertEqual((tp.parameter_category, tp.parameter_number, tp.statistical_process), (1, 8, 1))
        self.assertEqual((tp.template, tp.level_type), (8, 1))
        self.assertEqual(tp.valid_time, tp.reference_time)
        step = grib2.inspect_grib_fast(FIXTURE_FRAMES[1], ("tp",))["tp"]
        self.assertEqual((step.lead_seconds, step.unit), (21600, "kg/(m^2)"))

    @requires_gdalinfo
    def test_10_hpa_is_not_taken_for_1000_hpa(self) -> None:
        # GDAL spells 10 hPa 1000-ISBL; each surface is one band of its own.
        frames = grib2.inspect_grib_fast(FIXTURE_FRAMES[0], ("hgt10", "hgt1000", "tmp10", "tmp1000"))
        reference = inspect_grib_multi(FIXTURE_FRAMES[0], ("hgt10", "hgt1000", "tmp10", "tmp1000"))
        for variable_id in frames:
            self.assertEqual(frames[variable_id].band, reference[variable_id].band, variable_id)
        self.assertNotEqual(frames["hgt10"].band, frames["hgt1000"].band)

    def test_an_isobaric_surface_in_hectopascals_scaled_by_minus_two(self) -> None:
        # JMA's own encoding of 500 hPa: 500 with the scale factor octet
        # 0x82, sign-and-magnitude -2.
        message = bytearray(_fields(FIXTURE_FRAMES[0])[GSM.input_variable_ids.index("hgt500")])
        sections = _sections(bytes(message))
        numbers = [section[4] for section in sections]
        product = 16 + sum(len(section) for section in sections[: numbers.index(4)])
        self.assertEqual(message[product + 4], 4)
        message[product + 23] = 0x82
        message[product + 24 : product + 28] = struct.pack(">I", 500)
        path = Path(tempfile.mkdtemp(prefix="xue-gsm-scale-")) / "hgt500.grib2"
        self.addCleanup(shutil.rmtree, path.parent, True)
        path.write_bytes(bytes(message))
        (info,) = grib2.index_messages(path)
        self.assertEqual((info.level_type, info.level_value), (100, 50000.0))
        self.assertIn("hgt500", grib2.inspect_grib_fast(path, ("hgt500",)))

    @requires_gdalinfo
    def test_gdalinfo_agrees_with_the_header_index(self) -> None:
        assert_gdalinfo_agrees(self, ((path, GSM.input_variable_ids, ()) for path in FIXTURE_FRAMES))


class ConversionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.output = REFERENCE.run_directory
        _, cls.report = REFERENCE.get()

    def test_every_published_bundle_is_written(self) -> None:
        manifest = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(manifest["model"], "GSM")
        self.assertEqual(manifest["product"], "gsm-gpv-1p25")
        self.assertEqual([bundle["variable"] for bundle in manifest["bundles"]], list(published_bundle_ids(GSM)))

    def test_the_crop_grid(self) -> None:
        grid = stored_bundle(self.output, "tmp2m").metadata["grid"]
        self.assertEqual((grid["width"], grid["height"]), (32, 24))
        self.assertEqual((grid["longitudeStep"], grid["latitudeStep"]), (1.25, -1.25))
        self.assertEqual((grid["firstLongitude"], grid["firstLatitude"]), (110.0, 55.0))

    def test_the_axis_is_six_hourly(self) -> None:
        self.assertEqual(
            stored_bundle(self.output, "hgt500").metadata["time"],
            {"unitSeconds": 3600, "firstFrameOffset": 0, "frameCount": 2, "frameStep": 6},
        )

    def test_the_500_hpa_height_is_plausible(self) -> None:
        bundle = stored_bundle(self.output, "hgt500")
        heights = quantize.PROFILES["quality"]["hgt500"].decode(bundle.decode_plane(1, 0))
        # The window's trough reaches below 4980 m at the analysis.
        self.assertGreater(float(heights.min()), 4800.0)
        self.assertLess(float(heights.max()), 6000.0)

    def test_the_stratosphere_and_the_2_m_humidity_are_plausible(self) -> None:
        # Inside each codebook and what the window holds in late November:
        # 20 hPa over Japan near 26 km and between -35 and -60 °C, 10 hPa
        # near 31 km (30800-31258 m) and between -24 and -51 °C.
        for bundle_id, low, high in (
            ("hgt20", 25000.0, 27500.0),
            ("tmp20", -80.0, -20.0),
            ("hgt10", 30500.0, 31500.0),
            ("tmp10", -60.0, -15.0),
            ("rh2m", 0.0, 100.0),
        ):
            codebook = quantize.PROFILES["quality"][bundle_id]
            values = codebook.decode(stored_bundle(self.output, bundle_id).decode_plane(1, 0))
            with self.subTest(bundle=bundle_id):
                self.assertGreater(float(values.min()), max(low, codebook.minimum) - 1e-9)
                self.assertLess(float(values.max()), min(high, codebook.maximum) + 1e-9)

    def test_the_vorticity_is_in_hundred_thousandths_of_a_second(self) -> None:
        # The window's 500 hPa trough over Japan reaches 17 x 10⁻⁵ s⁻¹ at
        # the analysis and the ridge -10: the record's s⁻¹ times 10⁵.
        codebook = quantize.PROFILES["quality"]["relv500"]
        self.assertEqual((codebook.minimum, codebook.maximum, codebook.step), (-127.0, 127.0, 1.0))
        values = codebook.decode(stored_bundle(self.output, "relv500").decode_plane(1, 0))
        self.assertGreater(float(values.max()), 15.0)
        self.assertLess(float(values.max()), 19.0)
        self.assertLess(float(values.min()), -8.0)
        self.assertGreater(float(values.min()), -12.0)
        self.assertEqual(stored_bundle(self.output, "relv500").metadata["variables"][0]["unit"], "10⁻⁵ s⁻¹")

    def test_the_first_step_s_rate_is_its_total_over_six_hours(self) -> None:
        bundle = stored_bundle(self.output, "prate")
        self.assertEqual(
            bundle.metadata["time"], {"unitSeconds": 3600, "firstFrameOffset": 6, "frameCount": 1, "frameStep": 1}
        )
        rates = quantize.PROFILES["quality"]["prate"].decode(bundle.decode_plane(1, 6))
        # The window's wettest cell has 3.67 mm in the first six hours:
        # 0.61 mm/h, differenced against the zero analysis total.
        self.assertGreater(float(rates.max()), 0.55)
        self.assertLess(float(rates.max()), 0.68)
        self.assertGreaterEqual(float(rates.min()), 0.0)


class NativeParityTests(ParityCase, unittest.TestCase):
    """The same two frames through both encoders, byte for byte."""

    reference = REFERENCE
    expect = (
        store_path("gsm.2026113000", "hgt500"),
        store_path("gsm.2026113000", "wind850", "ugrd850"),
        store_path("gsm.2026113000", "rh2m"),
        store_path("gsm.2026113000", "wind20", "ugrd20"),
        store_path("gsm.2026113000", "prate"),
        store_path("gsm.2026113000", "relv500"),
        store_path("gsm.2026113000", "hgt10"),
        store_path("gsm.2026113000", "wind10", "vgrd10"),
    )


if __name__ == "__main__":
    unittest.main()
