"""The native encoder as a drop-in for the reference pipeline.

`xuebuild.native` is only worth having if a build through it is
indistinguishable from a build through `xuebuild.binconvert`, so that is what
these tests check: same bundles, same posters, same variants, same H.264
companions, same manifest, same live pointer — byte for byte, from the same
GRIB fixture, in one run each.

The parity cases skip when the `xuepy` wheel is not installed. Everything
that does not depend on the wheel is checked regardless, including which
encoder gets picked, because that logic is what decides whether a scheduled
build silently falls back.
"""

from __future__ import annotations

import json
import os
import unittest
import zlib
from pathlib import Path
from unittest import mock

import numpy as np

from tests._support import (
    ClassTempRoot,
    assert_trees_identical,
    require_comparable_compression,
    require_native_wide_series,
    requires_native,
    stored_bundle,
)
from xuebuild import binconvert, encoder, native, registry, zarrstore
from xuebuild.discover import published_bundle_ids
from xuebuild.errors import ConversionError, DownloadError
from xuebuild.ladder import playback_bandwidth
from xuebuild.sources import SOURCES, source_spec

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
FIXTURE_GRIB = REPOSITORY_ROOT / "tests" / "fixtures" / "gfs.2026081406.f000.crop.grib2"
# The three GFS-Wave records of the 2026-09-11 00Z analysis, the same window,
# packed as WAVEWATCH III publishes them: JPEG 2000 (DRS template 5.40) with
# a bitmap over land. gdal_translate re-encodes what it crops, so the crop
# fixture above never carried that packing.
FIXTURE_JP2_GRIB = REPOSITORY_ROOT / "tests" / "fixtures" / "gfswave.2026091100.f000.jp2.crop.grib2"


def _selection(value: str):
    """Run with `XUE_ENCODER` set to one value."""
    return mock.patch.dict(os.environ, {encoder.SELECTION_VARIABLE: value})


class EncoderSelectionTests(unittest.TestCase):
    def test_default_is_auto(self) -> None:
        with mock.patch.dict(os.environ):
            os.environ.pop(encoder.SELECTION_VARIABLE, None)
            self.assertEqual(encoder.selection(), "auto")

    def test_selection_is_case_insensitive_and_trimmed(self) -> None:
        with _selection("  Native \n"):
            self.assertEqual(encoder.selection(), "native")

    def test_unknown_selection_is_user_actionable(self) -> None:
        with _selection("rust"):
            with self.assertRaises(ConversionError) as raised:
                encoder.selection()
        self.assertIn(encoder.SELECTION_VARIABLE, str(raised.exception))

    def test_python_is_honoured_even_when_the_wheel_is_installed(self) -> None:
        with _selection("python"):
            self.assertEqual(encoder.resolve(), "python")

    def test_auto_falls_back_when_the_wheel_is_missing(self) -> None:
        with _selection("auto"), mock.patch.object(native, "available", return_value=False):
            self.assertEqual(encoder.resolve(), "python")

    def test_native_refuses_to_fall_back(self) -> None:
        failure = ConversionError("the native encoder needs the xuepy wheel")
        with _selection("native"), mock.patch.object(native, "require", side_effect=failure):
            with self.assertRaises(ConversionError):
                encoder.resolve()

    def test_dispatch_follows_the_selection(self) -> None:
        for requested, module in (("python", binconvert), ("native", native)):
            with self.subTest(requested=requested):
                with (
                    _selection(requested),
                    mock.patch.object(module, "convert_bin", return_value={"ok": requested}) as delegate,
                    mock.patch.object(native, "require", return_value=object()),
                ):
                    report = encoder.convert_bin(FIXTURE_GRIB, Path("out"), model="gfs")
        self.assertEqual(report, {"ok": "native"})
        delegate.assert_called_once()


class RegistryHandoverTests(unittest.TestCase):
    """The wheel carries no table of its own: every call hands it this
    tree's registry document, and `knows_source` is the question of whether
    the installed wheel implements that document, asked of a wheel that
    may be real or faked here."""

    def _wheel(self, raising: Exception) -> tuple[object, list[dict]]:
        calls: list[dict] = []

        class Module:
            @staticmethod
            def convert_bin(inputs, output_dir, **kwargs):
                calls.append({"inputs": list(inputs), "output_dir": output_dir, **kwargs})
                raise raising

        return Module(), calls

    def test_knows_source_probes_with_the_document_and_no_input(self) -> None:
        module, calls = self._wheel(RuntimeError("no GRIB files given"))
        with (
            mock.patch.object(native, "available", return_value=True),
            mock.patch.object(native, "require", return_value=module),
        ):
            self.assertTrue(native.knows_source("gfs"))
        (call,) = calls
        self.assertEqual(call["inputs"], [])
        self.assertEqual(call["model"], "gfs")
        self.assertEqual(call["bundle_ids"], list(published_bundle_ids(source_spec("gfs"))))
        self.assertEqual(call["registry"], registry.source_document_json("gfs"))
        self.assertEqual(json.loads(call["registry"])["registrySchema"], registry.REGISTRY_SCHEMA)

    def test_a_wheel_that_refuses_the_document_does_not_know_the_source(self) -> None:
        for message in (
            "registry document: variables.tmp2m: unknown variant `fahrenheit`",
            "registry document: registrySchema 2 is not one this encoder implements (1)",
            "unsupported model: gfs",
            'GFS publishes ["tmp2m"], not ["tmp2m", "prate"]',
        ):
            with self.subTest(message=message):
                module, _calls = self._wheel(RuntimeError(message))
                with (
                    mock.patch.object(native, "available", return_value=True),
                    mock.patch.object(native, "require", return_value=module),
                ):
                    self.assertFalse(native.knows_source("gfs"))

    def test_a_series_source_is_known_by_its_own_refusal(self) -> None:
        model = next(model for model, spec in SOURCES.items() if spec.series_file)
        spec = source_spec(model)
        module, _calls = self._wheel(
            RuntimeError(f"a {spec.manifest_model} build takes one NetCDF series, or the directory holding them")
        )
        with (
            mock.patch.object(native, "available", return_value=True),
            mock.patch.object(native, "require", return_value=module),
        ):
            self.assertTrue(native.knows_source(model))

    def test_an_unforeseen_failure_does_not_know_the_source(self) -> None:
        for raising in (
            RuntimeError("unexpected initialization failure"),
            RuntimeError("no GRIB files given, and something else"),
            MemoryError(),
            OSError("disk full"),
        ):
            with self.subTest(raising=raising):
                module, _calls = self._wheel(raising)
                with (
                    mock.patch.object(native, "available", return_value=True),
                    mock.patch.object(native, "require", return_value=module),
                ):
                    self.assertFalse(native.knows_source("gfs"))

    def test_a_wheel_that_accepts_no_input_does_not_know_the_source(self) -> None:
        class Module:
            @staticmethod
            def convert_bin(inputs, output_dir, **kwargs):
                return {}

        with (
            mock.patch.object(native, "available", return_value=True),
            mock.patch.object(native, "require", return_value=Module()),
        ):
            self.assertFalse(native.knows_source("gfs"))

    def test_without_the_wheel_no_source_is_known(self) -> None:
        with mock.patch.object(native, "available", return_value=False):
            self.assertFalse(native.knows_source("gfs"))

    def test_a_build_hands_the_wheel_the_document(self) -> None:
        module, calls = self._wheel(RuntimeError("stop here"))
        with mock.patch.object(native, "require", return_value=module), self.assertRaises(RuntimeError):
            native.convert_bin(FIXTURE_GRIB, Path("out"), model="gfs")
        (call,) = calls
        self.assertEqual(call["registry"], registry.source_document_json("gfs"))
        self.assertEqual(call["series_bundle_ids"], list(source_spec("gfs").series_bundle_ids))


class _Unsupported(RuntimeError):
    """The fake wheel's ``UnsupportedRegistry``."""


class ValidateBuildTests(unittest.TestCase):
    """A wheel with ``validate_build`` is asked directly: its
    ``UnsupportedRegistry`` is the one no, and anything else it raises is
    a failure that reaches the caller."""

    def _wheel(self, raising: BaseException | None) -> tuple[object, list[dict]]:
        calls: list[dict] = []

        class Module:
            UnsupportedRegistry = _Unsupported

            @staticmethod
            def validate_build(**kwargs):
                calls.append(kwargs)
                if raising is not None:
                    raise raising

            @staticmethod
            def convert_bin(*args, **kwargs):
                raise AssertionError("a wheel with validate_build is not probed with an empty build")

        return Module(), calls

    def _knows(self, module: object, model: str = "gfs") -> bool:
        with (
            mock.patch.object(native, "available", return_value=True),
            mock.patch.object(native, "require", return_value=module),
        ):
            return native.knows_source(model)

    def test_a_valid_build_is_known_from_the_document(self) -> None:
        module, calls = self._wheel(None)
        self.assertTrue(self._knows(module))
        self.assertEqual(
            calls,
            [
                {
                    "registry": registry.source_document_json("gfs"),
                    "model": "gfs",
                    "bundle_ids": list(published_bundle_ids(source_spec("gfs"))),
                }
            ],
        )

    def test_the_wheels_refusal_is_a_no(self) -> None:
        module, _calls = self._wheel(_Unsupported("registry document: registrySchema 9"))
        with self.assertLogs("xue.native", "WARNING"):
            self.assertFalse(self._knows(module))

    def test_any_other_failure_reaches_the_caller(self) -> None:
        for raising in (RuntimeError("unexpected initialization failure"), MemoryError(), OSError("disk full")):
            with self.subTest(raising=raising):
                module, _calls = self._wheel(raising)
                with self.assertRaises(type(raising)):
                    self._knows(module)

    def test_a_model_this_tree_does_not_know_is_an_error(self) -> None:
        module, calls = self._wheel(None)
        with self.assertRaises(DownloadError):
            self._knows(module, "nosuchmodel")
        self.assertEqual(calls, [])


@requires_native
class InstalledValidateBuildTests(unittest.TestCase):
    """The installed wheel's own ``validate_build``, where it has one."""

    def setUp(self) -> None:
        self.module = native.require()
        if not hasattr(self.module, "validate_build"):
            self.skipTest(f"the installed {native.DISTRIBUTION} wheel predates validate_build")

    def test_it_builds_this_trees_gfs(self) -> None:
        self.assertIsNone(
            self.module.validate_build(
                registry=registry.source_document_json("gfs"),
                model="gfs",
                bundle_ids=list(published_bundle_ids(source_spec("gfs"))),
            )
        )

    def test_it_refuses_what_it_does_not_implement(self) -> None:
        document = json.loads(registry.source_document_json("gfs"))
        document["registrySchema"] = document["registrySchema"] + 1
        for kwargs in (
            {"registry": json.dumps(document), "model": "gfs"},
            {"registry": registry.source_document_json("gfs"), "model": "nosuchmodel"},
            {"registry": registry.source_document_json("gfs"), "model": "gfs", "profile": "nosuchprofile"},
            {"registry": registry.source_document_json("gfs"), "model": "gfs", "bundle_ids": ["nosuchbundle"]},
        ):
            with self.subTest(kwargs=sorted(kwargs)), self.assertRaises(self.module.UnsupportedRegistry):
                self.module.validate_build(**kwargs)
        self.assertTrue(issubclass(self.module.UnsupportedRegistry, RuntimeError))


@requires_native
class NativeContainerParityTests(ClassTempRoot, unittest.TestCase):
    """The one container parity test (``--xue``): store and container on
    both paths, where every other parity test compares the stores alone.
    Each encoder writes the `.xue` and the shared stores' arrays,
    coordinates and parts from its own codes with its own writer (`zarrstore.write_bundle_arrays`, the wheel's
    `encode/zarrstore.rs`), the group documents come from the parts, and
    every object of both deliveries agrees — and the manifest names every one
    of them the same way."""

    root_prefix = "xue-native-zarr-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.reference, cls.reference_report = cls._build(binconvert, "reference")
        cls.subject, cls.subject_report = cls._build(native, "subject")

    @classmethod
    def _build(cls, implementation, name: str) -> tuple[Path, dict]:
        run_directory = cls.root / name / "gfs.2026081406"
        report = implementation.convert_bin(
            FIXTURE_GRIB,
            run_directory,
            work_root=cls.root / f"{name}-work",
            manifest_path=run_directory / "manifest.json",
            latest_path=cls.root / name / "latest.json",
            run_id="2026081406",
            model="gfs",
            zarr=True,
            container=True,
        )
        return cls.root / name, report

    def test_a_store_stands_beside_every_bundle_and_variant(self) -> None:
        manifest = json.loads((self.subject / "gfs.2026081406" / "manifest.json").read_text(encoding="utf-8"))
        for bundle in manifest["bundles"]:
            for artifact in (bundle, *bundle.get("variants", [])):
                with self.subTest(path=artifact["path"]):
                    tier = artifact["path"].removesuffix(".xue").split(".")[1:]
                    self.assertEqual(artifact["zarr"]["path"], ".".join(["bundles", *tier, "zarr"]))
                    self.assertTrue(
                        (self.subject / "gfs.2026081406" / artifact["zarr"]["path"] / "zarr.json").is_file()
                    )
        self.assertTrue(all("zarr" in bundle for bundle in self.subject_report["bundles"]))
        self.assertTrue(all("zarr" in variant for variant in self.subject_report["variants"]))

    def test_every_object_of_every_store_is_byte_identical(self) -> None:
        require_native_wide_series(self, "gfs")
        require_comparable_compression(self, self.reference_report, self.subject_report)
        assert_trees_identical(self, self.reference, self.subject)


@requires_native
class NativeStoreOnlyParityTests(ClassTempRoot, unittest.TestCase):
    """The store alone on both paths, the way every live run publishes: no
    `.xue` is written at all — none on disk, none in the manifest — and the
    two encoders still agree object for object."""

    root_prefix = "xue-native-store-only-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.reference, cls.reference_report = cls._build(binconvert, "reference")
        cls.subject, cls.subject_report = cls._build(native, "subject")

    @classmethod
    def _build(cls, implementation, name: str) -> tuple[Path, dict]:
        run_directory = cls.root / name / "gfs.2026081406"
        report = implementation.convert_bin(
            FIXTURE_GRIB,
            run_directory,
            work_root=cls.root / f"{name}-work",
            manifest_path=run_directory / "manifest.json",
            latest_path=cls.root / name / "latest.json",
            run_id="2026081406",
            model="gfs",
            zarr=True,
            container=False,
        )
        return cls.root / name, report

    def test_no_container_is_left_or_named(self) -> None:
        for root, report in ((self.reference, self.reference_report), (self.subject, self.subject_report)):
            with self.subTest(root=root.name):
                self.assertEqual(list(root.rglob("*.xue")), [])
                manifest = json.loads((root / "gfs.2026081406" / "manifest.json").read_text(encoding="utf-8"))
                for bundle in manifest["bundles"]:
                    for artifact in (bundle, *bundle.get("variants", [])):
                        self.assertNotIn("path", artifact)
                        self.assertNotIn("byteLength", artifact)
                        self.assertNotIn("crc32", artifact)
                        self.assertTrue((root / "gfs.2026081406" / artifact["zarr"]["path"] / "zarr.json").is_file())
                    self.assertEqual(bundle["zarr"]["path"], "bundles.zarr")
                    self.assertEqual(bundle["variants"][0]["zarr"]["path"], "bundles.half.zarr")
                self.assertEqual(list(root.rglob(f"{zarrstore.PART_PREFIX}*")), [], "a whole build leaves no part")
                self.assertTrue(
                    all(artifact["container"] is False for artifact in [*report["bundles"], *report["variants"]])
                )

    def test_a_tier_hints_the_bandwidth_of_its_store(self) -> None:
        """No container is written, so a tier's playback hint is its store's
        size over its frames."""
        run_directory = self.subject / "gfs.2026081406"
        manifest = json.loads((run_directory / "manifest.json").read_text(encoding="utf-8"))
        for bundle in manifest["bundles"]:
            for variant in bundle["variants"]:
                with self.subTest(store=variant["zarr"]["path"]):
                    metadata = zarrstore.bundle_metadata(run_directory / variant["zarr"]["path"], bundle["variable"])
                    frames = metadata["time"]["frameCount"]
                    self.assertEqual(variant["bandwidth"], playback_bandwidth(variant["zarr"]["byteLength"], frames))

    def test_a_build_needs_the_store_or_the_container(self) -> None:
        for implementation in (binconvert, native):
            with self.subTest(implementation=implementation.__name__), self.assertRaises(ConversionError):
                implementation.convert_bin(
                    FIXTURE_GRIB, self.root / "refused", model="gfs", zarr=False, container=False
                )

    def test_every_object_is_byte_identical(self) -> None:
        require_native_wide_series(self, "gfs")
        require_comparable_compression(self, self.reference_report, self.subject_report)
        assert_trees_identical(self, self.reference, self.subject)


@requires_native
class NativePartialParityTests(ClassTempRoot, unittest.TestCase):
    """One job of a fanned-out publish on both paths: the arrays, the
    coordinates, each shared store's partial group document
    (`zarr.part.<first bundle>.json`) and the partial manifest, whose entries
    carry the part's CRC-32, agree byte for byte, and no group document is
    written."""

    root_prefix = "xue-native-partial-"
    group = ("tmp2m", "wind10m")

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.reference, cls.reference_report = cls._build(binconvert, "reference")
        cls.subject, cls.subject_report = cls._build(native, "subject")

    @classmethod
    def _build(cls, implementation, name: str) -> tuple[Path, dict]:
        run_directory = cls.root / name / "gfs.2026081406"
        report = implementation.convert_bin(
            FIXTURE_GRIB,
            run_directory,
            work_root=cls.root / f"{name}-work",
            manifest_path=run_directory / "manifest.part.tmp2m-wind10m.json",
            model="gfs",
            bundle_ids=cls.group,
            partial=True,
        )
        return cls.root / name, report

    def test_a_part_and_no_group_document(self) -> None:
        for root in (self.reference, self.subject):
            for store in ("bundles.zarr", "bundles.half.zarr"):
                with self.subTest(root=root.name, store=store):
                    directory = root / "gfs.2026081406" / store
                    self.assertFalse((directory / "zarr.json").exists())
                    part = directory / f"{zarrstore.PART_PREFIX}tmp2m.json"
                    self.assertTrue(part.is_file())
                    manifest = json.loads(
                        (root / "gfs.2026081406" / "manifest.part.tmp2m-wind10m.json").read_text(encoding="utf-8")
                    )
                    crc32 = f"{zlib.crc32(part.read_bytes()) & 0xFFFFFFFF:08x}"
                    named = {
                        node["zarr"]["crc32"]
                        for bundle in manifest["bundles"]
                        for node in (bundle, *bundle.get("variants", []))
                        if node["zarr"]["path"] == store
                    }
                    self.assertEqual(named, {crc32})

    def test_every_object_is_byte_identical(self) -> None:
        require_native_wide_series(self, "gfs", self.group)
        require_comparable_compression(self, self.reference_report, self.subject_report)
        assert_trees_identical(self, self.reference, self.subject)


@requires_native
class NativeReportTests(ClassTempRoot, unittest.TestCase):
    """The report is the CLI's output and the publish workflow's summary
    input, so it has to carry the same keys the reference does."""

    root_prefix = "xue-native-report-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.reference = binconvert.convert_bin(
            FIXTURE_GRIB,
            cls.root / "reference",
            work_root=cls.root / "work",
        )
        cls.subject = native.convert_bin(FIXTURE_GRIB, cls.root / "subject")

    def test_the_reports_have_the_same_shape(self) -> None:
        self.assertEqual(sorted(self.reference), sorted(self.subject))

    def test_no_build_writes_a_video_companion(self) -> None:
        self.assertEqual(self.subject["videos"], [])
        self.assertEqual(list((self.root / "subject").glob("*.h264")), [])

    def test_the_measured_quantization_error_agrees(self) -> None:
        """Quantization happens before compression, so this holds everywhere."""
        for key in ("temperatureClampedPoints", "precipitationOverflowPoints"):
            with self.subTest(key=key):
                self.assertEqual(self.reference[key], self.subject[key])
        self.assertAlmostEqual(
            self.reference["temperatureMaxAbsError"], self.subject["temperatureMaxAbsError"], places=6
        )

    def test_the_bundles_come_out_the_same_size(self) -> None:
        require_comparable_compression(self, self.reference, self.subject)
        self.assertEqual(self.reference["byteLength"], self.subject["byteLength"])


@requires_native
class NativeRestrictedBuildTests(ClassTempRoot, unittest.TestCase):
    """A showcase case: one variable, cropped, and no core-pair requirement."""

    root_prefix = "xue-native-case-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.bbox = (119.0, 30.0, 125.0, 36.0)
        cls.reference, cls.reference_report = cls._build(binconvert, "reference")
        cls.subject, cls.subject_report = cls._build(native, "subject")

    @classmethod
    def _build(cls, implementation, name: str) -> tuple[Path, dict]:
        directory = cls.root / name
        report = implementation.convert_bin(
            FIXTURE_GRIB,
            directory,
            work_root=cls.root / f"{name}-work",
            manifest_path=directory / "manifest.json",
            model="gfs",
            bbox=cls.bbox,
            bundle_ids=("tmp2m",),
            skip_variants=True,
        )
        return directory, report

    def test_only_the_requested_bundle_is_published(self) -> None:
        manifest = json.loads((self.subject / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual([bundle["variable"] for bundle in manifest["bundles"]], ["tmp2m"])

    def test_the_cropped_build_is_byte_identical(self) -> None:
        require_native_wide_series(self, "gfs", ("tmp2m",))
        require_comparable_compression(self, self.reference_report, self.subject_report)
        assert_trees_identical(self, self.reference, self.subject)


@requires_native
class NativeJpeg2000Tests(ClassTempRoot, unittest.TestCase):
    """The GDAL the wheel carries decodes JPEG 2000-packed records — the
    GFS-Wave family as published, which the first wheel refused ("Is the
    JPEG2000 driver available?") and the fetcher repacked for — and reads
    them, bitmap included, to the same values the reference GDAL does: the
    wave bundles and the wave vector derived from two of them come out
    byte-identical from the raw records."""

    WAVE_BUNDLES = ("htsgw", "perpw", "wave")
    root_prefix = "xue-native-jp2-"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        cls.reference, cls.reference_report = cls._build(binconvert, "reference")
        cls.subject, cls.subject_report = cls._build(native, "subject")

    @classmethod
    def _build(cls, implementation, name: str) -> tuple[Path, dict]:
        directory = cls.root / name
        report = implementation.convert_bin(
            FIXTURE_JP2_GRIB,
            directory,
            work_root=cls.root / f"{name}-work",
            manifest_path=directory / "manifest.json",
            model="gfs",
            bundle_ids=cls.WAVE_BUNDLES,
            skip_variants=True,
        )
        return directory, report

    def test_the_wave_bundles_are_built_from_the_raw_records(self) -> None:
        manifest = json.loads((self.subject / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual([bundle["variable"] for bundle in manifest["bundles"]], list(self.WAVE_BUNDLES))
        wave = stored_bundle(self.subject, "wave")
        self.assertEqual([variable["id"] for variable in wave.metadata["variables"]], ["uwave", "vwave"])

    def test_the_jpeg_2000_build_is_byte_identical(self) -> None:
        require_comparable_compression(self, self.reference_report, self.subject_report)
        assert_trees_identical(self, self.reference, self.subject)


def _widened():
    """The series codebooks switched on for the duration: the reference
    widens through ``SERIES_CODEBOOKS``, and the wheel is handed the
    document computed under the same table. ``source_document_json`` is
    cached for the process, so the build is handed the uncached slice."""
    from contextlib import ExitStack  # noqa: PLC0415

    from xuebuild import quantize  # noqa: PLC0415

    stack = ExitStack()
    stack.enter_context(mock.patch.dict(quantize.SERIES_CODEBOOKS, quantize.SERIES_CODEBOOK_TABLE))
    stack.enter_context(mock.patch.object(native, "source_document_json", registry.source_document_json.__wrapped__))
    return stack


@requires_native
class NativeWidenedSeriesParityTests(ClassTempRoot, unittest.TestCase):
    """The sixteen-bit series stores (docs/zarr-profile.md, "Series store")
    through both encoders, with the series codebooks switched on: a whole
    GFS build and a cropped one-bundle build, every artifact byte for byte,
    and each widened variable's series array really ``uint16``, so the
    comparison cannot pass by both sides writing byte codes."""

    root_prefix = "xue-native-wide-series-"
    restricted = ("wind10m",)

    @classmethod
    def setUpClass(cls) -> None:
        from tests._support import native_writes_wide_series  # noqa: PLC0415

        if not native_writes_wide_series():
            raise unittest.SkipTest(f"the installed {native.DISTRIBUTION} wheel predates sixteen-bit series stores")
        super().setUpClass()
        with _widened():
            cls.document = json.loads(native.source_document_json("gfs"))
            cls.widened = binconvert.series_widened_ids(source_spec("gfs"))
            cls.restricted_widened = binconvert.series_widened_ids(source_spec("gfs"), cls.restricted)
            cls.builds = {
                (name, restricted): cls._build(implementation, name, restricted)
                for name, implementation in (("reference", binconvert), ("subject", native))
                for restricted in (False, True)
            }

    @classmethod
    def _build(cls, implementation, name: str, restricted: bool) -> tuple[Path, dict]:
        directory = cls.root / f"{name}-{'restricted' if restricted else 'whole'}" / "gfs.2026081406"
        options: dict = (
            {"bundle_ids": cls.restricted, "bbox": (119.0, 30.0, 125.0, 36.0), "skip_variants": True}
            if restricted
            else {}
        )
        report = implementation.convert_bin(
            FIXTURE_GRIB,
            directory,
            work_root=directory.parent / "work",
            manifest_path=directory / "manifest.json",
            model="gfs",
            zarr=True,
            container=False,
            **options,
        )
        return directory, report

    def test_the_document_carries_the_series_codebooks(self) -> None:
        from xuebuild.quantize import SERIES_CODEBOOK_TABLE  # noqa: PLC0415

        self.assertTrue(self.widened, "gfs widens nothing: the patch did not reach the reference")
        self.assertEqual(list(self.restricted_widened), ["ugrd10m", "vgrd10m"])
        for variable_id in self.widened:
            with self.subTest(variable=variable_id):
                self.assertEqual(
                    self.document["variables"][variable_id]["seriesQuantization"],
                    SERIES_CODEBOOK_TABLE[variable_id].metadata(),
                )

    def test_the_widened_arrays_are_sixteen_bit(self) -> None:
        for restricted, widened in ((False, self.widened), (True, self.restricted_widened)):
            for name in ("reference", "subject"):
                directory, _ = self.builds[name, restricted]
                stores = sorted(directory.glob("*.series.zarr"))
                with self.subTest(build=name, restricted=restricted):
                    self.assertTrue(stores, "no series store was written")
                    wide = []
                    for store in stores:
                        for variable in zarrstore.bundle_metadata(store)["variables"]:
                            document = zarrstore.read_json(store / variable["id"] / "zarr.json")
                            expected = "uint16" if variable["id"] in widened else "uint8"
                            self.assertEqual(document["data_type"], expected, f"{store.name}/{variable['id']}")
                            if expected == "uint16":
                                wide.append(variable["id"])
                    self.assertTrue(wide, "no series array is sixteen-bit")
                    leftovers = [path.name for path in directory.rglob("xue-series-*")]
                    self.assertEqual(leftovers, [], "the series spool outlived the build")

    def test_every_artifact_is_byte_identical(self) -> None:
        for restricted in (False, True):
            with self.subTest(restricted=restricted):
                reference, reference_report = self.builds["reference", restricted]
                subject, subject_report = self.builds["subject", restricted]
                require_comparable_compression(self, reference_report, subject_report)
                manifest = json.loads((reference / "manifest.json").read_text(encoding="utf-8"))
                expect = [
                    f"{bundle['series']['path']}/zarr.json" for bundle in manifest["bundles"] if "series" in bundle
                ]
                self.assertTrue(expect, "the reference wrote no series store")
                assert_trees_identical(self, reference, subject, expect=expect)

    def test_the_series_stores_agree_under_any_libzstd(self) -> None:
        """What compression leaves alone: every document byte for byte (a
        series store's carry no shard checksum) and every decoded code, so
        the two encoders are held together where the reference's libzstd and
        the wheel's differ and the byte comparison above skips."""
        for restricted in (False, True):
            reference, _ = self.builds["reference", restricted]
            subject, _ = self.builds["subject", restricted]
            stores = sorted(path.name for path in reference.glob("*.series.zarr"))
            self.assertTrue(stores, "the reference wrote no series store")
            self.assertEqual(sorted(path.name for path in subject.glob("*.series.zarr")), stores)
            for name in stores:
                documents = sorted(path.relative_to(reference / name) for path in (reference / name).rglob("zarr.json"))
                for document in documents:
                    with self.subTest(restricted=restricted, document=f"{name}/{document}"):
                        self.assertEqual(
                            (subject / name / document).read_bytes(), (reference / name / document).read_bytes()
                        )
                for variable in zarrstore.bundle_metadata(reference / name)["variables"]:
                    with self.subTest(restricted=restricted, store=name, variable=variable["id"]):
                        expected = zarrstore.read_frames(reference / name, variable["id"])
                        actual = zarrstore.read_frames(subject / name, variable["id"])
                        self.assertEqual(len(actual), len(expected))
                        for frame, (got, want) in enumerate(zip(actual, expected, strict=True)):
                            self.assertEqual(got.dtype, want.dtype, f"frame {frame}")
                            np.testing.assert_array_equal(got, want, f"frame {frame}")


if __name__ == "__main__":
    unittest.main()
