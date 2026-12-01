"""The GSM source: JMA's Global Spectral Model on the 1.25° grid it
exchanges through WMO, from GISC Tokyo's open directory. A cycle is two
objects, each one GRIB2 message of thousands of fields: the fetch downloads
the objects the axis reaches, rewrites each one message per field and cuts
each frame out of it by the records' GRIB2 identities and valid times.

Nothing is new to the encoders: every record is matched under an existing
identity. JMA writes an isobaric surface as hectopascals with the scale
factor -2 (the octet 0x82), which the header index reads as GRIB2's
sign-and-magnitude.

``tests/fixtures/gsm.2026113000.f000.crop.grib2`` and ``f006`` are a 32 x 24
cell window from 110°E to 148.75°E and 55°N to 26.25°N (Japan, Korea, north
and east China and the sea east of Japan) of the analysis and the first step
of the 2026-11-30 00Z cycle, every record the source fetches in source
order: eighty-five at each.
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
from xuebuild import fetch, grib2, quantize
from xuebuild.discover import published_bundle_ids
from xuebuild.errors import ConversionError, DownloadError
from xuebuild.fetch import (
    GSM_PACKAGES,
    _run_is_complete,
    gsm_package,
    gsm_package_url,
    model_object_url,
    resolve_run,
)
from xuebuild.model import GfsRun
from xuebuild.sources import GSM_HUMIDITY_LEVELS_HPA, GSM_LEVELS_HPA, source_spec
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
        self.assertEqual(GSM_LEVELS_HPA, (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20))
        self.assertEqual(GSM_HUMIDITY_LEVELS_HPA, GSM_LEVELS_HPA[:8])
        bundles = published_bundle_ids(GSM)
        self.assertEqual(bundles[:3], ("tmp2m", "prmsl", "rh2m"))
        self.assertIn("hgt500", bundles)
        self.assertIn("tmp850", bundles)
        self.assertIn("vvel700", bundles)
        self.assertIn("wind250", bundles)
        self.assertNotIn("rh250", bundles)
        self.assertNotIn("prate", bundles)
        # The stratosphere: the height, the temperature and the wind on 70
        # to 20 hPa, and nothing on 10 hPa (sources.py).
        for level in (70, 50, 30, 20):
            for bundle_id in (f"hgt{level}", f"tmp{level}", f"wind{level}"):
                self.assertIn(bundle_id, bundles)
        for bundle_id in ("hgt10", "tmp10", "wind10", "rh70", "vvel70"):
            self.assertNotIn(bundle_id, bundles)
        self.assertEqual(bundles[-1], "wind20")
        self.assertEqual(len(GSM.input_variable_ids), 85)
        self.assertEqual(GSM.core_bundle_ids, ("tmp2m",))
        self.assertFalse(GSM.accumulated_precipitation)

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
        package = fetch._gsm_package_path(RUN, (0, 132), scratch)
        package.parent.mkdir(parents=True)
        package.write_bytes(_multi_field(_fields(FIXTURE_FRAMES[0]) + _fields(FIXTURE_FRAMES[1])))
        fields = fetch._gsm_fields_path(RUN, (0, 132), scratch)
        self.assertEqual(grib2.split_fields(package, fields), 170)
        for hour, path in zip((0, 6), FIXTURE_FRAMES):
            self.assertEqual(fetch._download_gsm_payload(RUN, hour, GSM, scratch), path.read_bytes(), hour)
        with self.assertRaises(DownloadError):
            fetch._download_gsm_payload(RUN, 12, GSM, scratch)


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
            self.assertEqual(len(frames), 85, path.name)
            self.assertEqual([frames[variable_id].band for variable_id in GSM.input_variable_ids], list(range(1, 86)))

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
        # 20 hPa over Japan near 26 km and between -35 and -60 °C.
        for bundle_id, low, high in (("hgt20", 25000.0, 27500.0), ("tmp20", -80.0, -20.0), ("rh2m", 0.0, 100.0)):
            codebook = quantize.PROFILES["quality"][bundle_id]
            values = codebook.decode(stored_bundle(self.output, bundle_id).decode_plane(1, 0))
            with self.subTest(bundle=bundle_id):
                self.assertGreater(float(values.min()), max(low, codebook.minimum) - 1e-9)
                self.assertLess(float(values.max()), min(high, codebook.maximum) + 1e-9)


class NativeParityTests(ParityCase, unittest.TestCase):
    """The same two frames through both encoders, byte for byte."""

    reference = REFERENCE
    expect = (
        store_path("gsm.2026113000", "hgt500"),
        store_path("gsm.2026113000", "wind850", "ugrd850"),
        store_path("gsm.2026113000", "rh2m"),
        store_path("gsm.2026113000", "wind20", "ugrd20"),
    )


if __name__ == "__main__":
    unittest.main()
