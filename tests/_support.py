"""What the Python tests share: skip guards, the byte-identity comparisons
the two encoders are held to, and the scratch directories they build in.

Imported as ``from tests._support import …``, which resolves both under
``unittest discover -s tests`` (the repository root is the working
directory) and under ``unittest tests.test_x``. The leading underscore keeps
discovery's ``test_*.py`` pattern from collecting it.
"""

from __future__ import annotations

import dataclasses
import filecmp
import functools
import importlib.util
import os
import shutil
import subprocess
import tempfile
import unittest
from collections.abc import Callable, Iterable, Sequence
from pathlib import Path
from typing import Any
from unittest import mock

from xuebuild import binconvert, binformat, grib2, native, zarrstore
from xuebuild.gdal import inspect_grib_multi
from xuebuild.rules import accepts
from xuebuild.variables import variable_spec

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def _have(*commands: str) -> bool:
    return all(shutil.which(command) is not None for command in commands)


def _importable(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


requires_gdalinfo = unittest.skipUnless(_have("gdalinfo"), "gdalinfo is not on PATH")
#: The reference pipeline's extraction: inspection and `gdal_translate`.
requires_gdal = unittest.skipUnless(_have("gdalinfo", "gdal_translate"), "GDAL is not on PATH")
#: The satellite fetch stage, which also mosaics and warps.
requires_gdal_warp = unittest.skipUnless(
    _have("gdalinfo", "gdal_translate", "gdalwarp", "gdalbuildvrt"), "GDAL is not on PATH"
)


@functools.cache
def _fci_unreadable() -> str | None:
    """Why the GDAL on PATH cannot read an FCI chunk, or None when it can.

    The chunks are compressed with a JPEG-LS HDF5 filter that `hdf5plugin`
    ships, and a GDAL built against another HDF5 fails on it with
    "undefined filter" even with the plugin path set. This is the probe
    `publish-meteosat.yml` runs before a round (`gdalinfo -stats`), on the
    fixture chunk.
    """
    if not _importable("hdf5plugin"):
        return "hdf5plugin is not installed (uv sync --group satellite)"
    if not _have("gdalinfo"):
        return "gdalinfo is not on PATH"
    import hdf5plugin  # noqa: PLC0415

    chunk = next((FIXTURES / "meteosat").glob("*.nc"))
    with tempfile.TemporaryDirectory(prefix="xue-fci-probe-") as scratch:
        # A copy, so GDAL's .aux.xml sidecar never lands beside the fixture.
        copy = Path(scratch) / "chunk.nc"
        shutil.copy(chunk, copy)
        result = subprocess.run(
            ["gdalinfo", "-stats", f'NETCDF:"{copy}":/data/ir_105/measured/effective_radiance'],
            env=dict(os.environ, HDF5_PLUGIN_PATH=str(hdf5plugin.PLUGIN_PATH)),
            capture_output=True,
            text=True,
        )
    if result.returncode != 0 or "STATISTICS_MAXIMUM" not in result.stdout:
        return "the GDAL on PATH cannot decode an FCI chunk through hdf5plugin's filter"
    return None


def requires_hdf5plugin(item):
    """Skip unless an FCI chunk can be read: `hdf5plugin` installed and the
    GDAL on PATH able to use its filter. Probed once, when first applied."""
    reason = _fci_unreadable()
    if os.environ.get("GITHUB_ACTIONS") == "true" and _importable("hdf5plugin"):
        # CI's GDAL is expected to read the chunk: let the tests fail rather
        # than skip quietly if it cannot.
        reason = None
    return unittest.skipIf(reason is not None, reason or "")(item)


requires_shachen = unittest.skipUnless(_importable("shachen"), "shachen is not installed (uv sync --group satellite)")
# The wheel is a declared dependency, so where a run must compare encoders
# (``XUE_REQUIRE_PARITY``, set by test.yml) a missing one is a broken install:
# the native tests run and fail on the import rather than skip quietly.
_NATIVE_MISSING_SKIPS = not os.environ.get("XUE_REQUIRE_PARITY")

requires_native = unittest.skipUnless(
    native.available() or not _NATIVE_MISSING_SKIPS, f"{native.DISTRIBUTION} is not installed"
)


def native_knows(model: str) -> bool:
    """Whether the installed wheel is there and has ``model`` with every
    bundle this source table publishes for it. A source can land here
    before the wheel that carries it ships."""
    return native.available() and native.knows_source(model)


def requires_native_source(model: str, what: str | None = None):
    """Skip unless the installed wheel knows ``model``. A wheel that predates
    the source is a skip everywhere; no wheel at all is one only where
    ``requires_native`` skips."""
    if not native.available() and not _NATIVE_MISSING_SKIPS:
        return requires_native
    return unittest.skipUnless(
        native_knows(model),
        f"the installed {native.DISTRIBUTION} wheel predates {what or f'the {model} source'}",
    )


@functools.cache
def native_writes_wide_series() -> bool:
    """Whether the installed wheel's ``write_store`` writes a series store's
    widened variable: sixteen-bit planes under a series codebook, into a
    ``uint16`` array. A wheel that predates the widening refuses the planes
    or the codebook, or writes something else; either way the reference's
    series stores are not what it writes, and a parity test over them
    cannot hold until the wheel that implements it ships."""
    if not native.available():
        return False
    import json  # noqa: PLC0415
    from datetime import UTC, datetime  # noqa: PLC0415

    import numpy as np  # noqa: PLC0415

    from xuebuild.grid import GridInfo  # noqa: PLC0415
    from xuebuild.metadata import build_metadata  # noqa: PLC0415
    from xuebuild.quantize import SERIES_CODEBOOK_TABLE  # noqa: PLC0415

    grid = GridInfo(width=2, height=2, first_longitude=0.0, first_latitude=1.0, longitude_step=1.0, latitude_step=-1.0)
    metadata = zarrstore.series_metadata(
        build_metadata(datetime(2026, 1, 1, tzinfo=UTC), [0, 1], grid, "quality", ("tmp2m",)),
        {"tmp2m": SERIES_CODEBOOK_TABLE["tmp2m"].metadata()},
    )
    planes = [np.array([0, 1, 1000, 1500], dtype=np.uint16)] * 2
    with tempfile.TemporaryDirectory(prefix="xue-wide-series-probe-") as scratch:
        try:
            report = native.require().write_store(
                binformat.metadata_json_bytes(metadata).decode("utf-8"),
                [("tmp2m", True, planes)],
                (2, 2),
                Path(scratch) / "probe.series.zarr",
                delta=True,
                series=True,
            )
            document = json.loads((Path(report["path"]) / "tmp2m" / "zarr.json").read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001 - any refusal is the answer
            return False
    return document.get("data_type") == "uint16"


def require_native_wide_series(
    case: unittest.TestCase | None,
    model: str,
    bundle_ids: Sequence[str] | None = None,
    *,
    series: bool = True,
) -> None:
    """Skip a parity test whose reference build writes widened series stores
    (``binconvert.series_widened_ids``) when the installed wheel cannot write
    them. ``case`` None raises from ``setUpClass``."""
    from xuebuild.sources import source_spec  # noqa: PLC0415

    if not series or not binconvert.series_widened_ids(source_spec(model), bundle_ids):
        return
    if native_writes_wide_series():
        return
    reason = (
        f"the installed {native.DISTRIBUTION} wheel predates the sixteen-bit series stores the "
        f"reference writes for {model}"
    )
    if case is None:
        raise unittest.SkipTest(reason)
    case.skipTest(reason)


def require_comparable_compression(case: unittest.TestCase, reference: dict, subject: dict) -> None:
    """Skip unless both encoders ran the same libzstd; in CI
    (``XUE_REQUIRE_PARITY``), fail instead.

    Everything downstream of a compressed payload — the bundles, their CRC32s,
    the manifest that records them, the pointer that CRCs the manifest — is
    only comparable when the two ran the same libzstd.
    """
    if reference["zstdVersion"] != subject["zstdVersion"]:
        reason = (
            f"libzstd differs: the reference has {reference['zstdVersion']}, "
            f"{native.DISTRIBUTION} carries {subject['zstdVersion']}"
        )
        # CI pins the interpreter to the wheel's libzstd, so there a
        # mismatch is a broken check (test.yml sets this).
        if os.environ.get("XUE_REQUIRE_PARITY"):
            case.fail(reason)
        case.skipTest(reason)


def tree_listing(root: Path) -> list[str]:
    """Every path under ``root``, directories included, relative and sorted."""
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*"))


def assert_trees_identical(case: unittest.TestCase, reference: Path, subject: Path, expect: Iterable[str] = ()) -> None:
    """The same paths under both roots, every file byte for byte.

    ``expect`` names relative paths that must be among them, so a parity
    test cannot pass by both sides skipping the same work.
    """
    listing = tree_listing(reference)
    case.assertEqual(listing, tree_listing(subject))
    for relative in expect:
        case.assertIn(relative, listing)
    for relative in listing:
        path = reference / relative
        if path.is_dir():
            continue
        with case.subTest(artifact=relative):
            if not filecmp.cmp(path, subject / relative, shallow=False):
                case.fail(f"{relative} differs: {describe_difference(path, subject / relative)}")


def _json_differences(left: Any, right: Any, prefix: str = "") -> list[str]:
    """The paths at which two JSON documents differ, each with both values."""
    if isinstance(left, dict) and isinstance(right, dict):
        found: list[str] = []
        for key in sorted(set(left) | set(right)):
            if key not in left or key not in right:
                found.append(f"{prefix}/{key}: {'missing' if key not in left else 'present'} in the reference")
            else:
                found.extend(_json_differences(left[key], right[key], f"{prefix}/{key}"))
        return found
    if isinstance(left, list) and isinstance(right, list):
        if len(left) != len(right):
            return [f"{prefix}: {len(left)} items in the reference, {len(right)} in the subject"]
        found = []
        for index, (one, other) in enumerate(zip(left, right)):
            found.extend(_json_differences(one, other, f"{prefix}[{index}]"))
        return found
    if left == right:
        return []
    return [f"{prefix}: {str(left)[:120]!r} != {str(right)[:120]!r}"]


def describe_difference(reference: Path, subject: Path, limit: int = 12) -> str:
    """Where two artifacts of a parity test differ, for the failure message:
    the paths of a JSON document (a store's group and array documents
    included), a container's metadata and then its planes, any other file's
    first differing byte. A container is read through the wheel's decoder,
    which every parity test has installed."""
    import json  # noqa: PLC0415 - the failure path only

    import numpy as np  # noqa: PLC0415

    try:
        if reference.suffix == ".json":
            found = _json_differences(json.loads(reference.read_text()), json.loads(subject.read_text()))
            return "; ".join(found[:limit]) + (f"; … {len(found)} in all" if len(found) > limit else "")
        if reference.suffix == ".xue":
            import xue  # noqa: PLC0415

            left, right = xue.Bundle.open(reference), xue.Bundle.open(subject)
            found = _json_differences(left.metadata, right.metadata)
            if found:
                return (
                    "metadata " + "; ".join(found[:limit]) + (f"; … {len(found)} in all" if len(found) > limit else "")
                )
            names = {variable["numericId"]: variable.get("id") for variable in left.metadata["variables"]}
            for numeric_id in left.variable_ids:
                for offset in left.frame_offsets:
                    one = np.asarray(left.decode(numeric_id, offset))
                    other = np.asarray(right.decode(numeric_id, offset))
                    if np.array_equal(one, other):
                        continue
                    where = np.flatnonzero(one != other)
                    samples = ", ".join(f"[{index}] {one[index]} != {other[index]}" for index in where[:5])
                    found.append(
                        f"{names.get(numeric_id, numeric_id)} frame {offset}: {where.size} of {one.size} codes differ ({samples})"
                    )
                    if len(found) >= limit:
                        return "planes " + "; ".join(found)
            return "planes " + "; ".join(found) if found else "same metadata and planes, the bytes differ elsewhere"
        one_bytes, other_bytes = reference.read_bytes(), subject.read_bytes()
        first = next(
            (index for index, (a, b) in enumerate(zip(one_bytes, other_bytes)) if a != b),
            min(len(one_bytes), len(other_bytes)),
        )
        return f"{len(one_bytes)} vs {len(other_bytes)} bytes, first difference at offset {first}"
    except Exception as exc:  # noqa: BLE001 - a diagnosis must never hide the failure
        return f"(could not describe: {exc!r})"


def assert_native_matches(
    case: unittest.TestCase,
    inputs: Path | Sequence[Path],
    reference: Path,
    reference_report: dict,
    subject: Path,
    *,
    model: str,
    **options: Any,
) -> None:
    """Build ``inputs`` through the wheel into ``subject`` the way an
    observation round builds (the manifest beside the stores)
    and hold it to the reference build in ``reference``, byte for byte.
    ``options`` must match the reference build's: the shared stores alone
    unless they say otherwise, as production publishes."""
    require_native_wide_series(case, model, options.get("bundle_ids"), series=options.get("series", True))
    with mock.patch.dict(os.environ, {"XUE_ENCODER": "native"}):
        report = native.convert_bin(inputs, subject, model=model, manifest_path=subject / "manifest.json", **options)
    require_comparable_compression(case, reference_report, report)
    assert_trees_identical(case, reference, subject)


def assert_gdalinfo_agrees(case: unittest.TestCase, cases: Iterable[tuple[Path, Sequence[str], Sequence[str]]]) -> None:
    """The GRIB2 header index and GDAL's band metadata find the same frames.

    ``cases`` is ``(path, variable ids, optional ids)`` per file; GDAL is the
    `gdalinfo` subprocess, so the reference pipeline's own reader is what is
    compared.
    """
    with mock.patch.dict(os.environ, {"XUE_ENCODER": "python"}):
        for path, variable_ids, optional_ids in cases:
            fast = grib2.inspect_grib_fast(path, variable_ids, optional_ids=optional_ids)
            slow = inspect_grib_multi(path, variable_ids, optional_ids=optional_ids)
            case.assertEqual(set(fast), set(slow), path.name)
            for variable_id, frame in fast.items():
                found = slow[variable_id]
                conversion = variable_spec(variable_id).conversion
                # A code table's unit is GDAL's own text of that table, which
                # changes with the GDAL version; the rule reads either spelling.
                if conversion.rule == "code-table":
                    case.assertTrue(accepts(conversion, found.unit), f"{path.name} {variable_id}")
                    found = dataclasses.replace(found, unit=frame.unit)
                case.assertEqual(frame, found, f"{path.name} {variable_id}")


def counting(listing: Callable[[str], str]) -> tuple[Callable[[str], str], list[str]]:
    """A listing that records the URLs it was asked for."""
    asked: list[str] = []

    def fetch(url: str) -> str:
        asked.append(url)
        return listing(url)

    return fetch, asked


def registry_entry(variable_id: str, **extra: Any) -> dict:
    """A variable as the committed registry fixtures describe it, the one
    shape the encoders and the frontend must agree on; ``extra`` is what a
    family's fixture adds (a contour interval, an aerosol block)."""
    from xuebuild.quantize import PROFILES  # noqa: PLC0415
    from xuebuild.variables import variable_spec  # noqa: PLC0415

    spec = variable_spec(variable_id)
    return {
        "label": spec.label,
        "unit": spec.output_unit,
        "parameter": spec.parameter_metadata(),
        **extra,
        "quality": PROFILES["quality"][variable_id].metadata(),
        "compact": PROFILES["compact"][variable_id].metadata(),
    }


class StoredBundle:
    """One bundle read back out of a store a build wrote, addressed the way
    a container is: planes by the variable's ``numericId`` and the frame's
    offset on the axis. What the source tests check the published codes
    with; :func:`stored_bundle` opens one."""

    def __init__(self, store: Path, bundle_id: str) -> None:
        self.store = store
        self.bundle_id = bundle_id
        self.metadata = zarrstore.bundle_metadata(store, bundle_id)
        grid = self.metadata["grid"]
        self.width, self.height = int(grid["width"]), int(grid["height"])
        self.unit_seconds, self.frame_offsets = binformat.time_axis(self.metadata)
        self.frame_count = len(self.frame_offsets)
        self.variable_ids = {int(variable["numericId"]): variable["id"] for variable in self.metadata["variables"]}
        first = self.variable_ids[min(self.variable_ids)]
        #: The array layout (tile, time chunk) the store cut the bundle with.
        self.geometry = zarrstore.ArrayGeometry.from_metadata(zarrstore.read_json(store / first / "zarr.json"))

    def decode_plane(self, numeric_id: int, frame_offset: int) -> Any:
        """One frame of one variable as a flat plane of codes."""
        frame = self.frame_offsets.index(frame_offset)
        return zarrstore.read_plane(self.store, self.variable_ids[numeric_id], frame).ravel()

    def decode_series(self, numeric_id: int, column: int, row: int) -> Any:
        """One cell's code on every frame, in axis order."""
        import numpy as np  # noqa: PLC0415

        return np.array(
            [plane[row, column] for plane in zarrstore.read_frames(self.store, self.variable_ids[numeric_id])],
            dtype=np.uint8,
        )


def stored_bundle(directory: Path, name: str) -> StoredBundle:
    """The bundle a build wrote into ``directory``, named the way its
    container would be without the suffix: ``tmp2m`` reads the shared
    store ``bundles.zarr``, ``tmp2m.half`` the rung's ``bundles.half.zarr``."""
    bundle_id, _, tier = name.partition(".")
    return StoredBundle(directory / zarrstore.shared_store_name(tier or None), bundle_id)


def store_path(run: str, name: str, array: str | None = None) -> str:
    """The relative path of a bundle's array document in a run's shared
    store, for a parity test's ``expect``: ``store_path("gfs.2026081406",
    "wind10m.half", "ugrd10m")``. ``array`` defaults to the bundle id, the
    array a scalar bundle stores its one variable in."""
    bundle_id, _, tier = name.partition(".")
    return f"{run}/{zarrstore.shared_store_name(tier or None)}/{array or bundle_id}/zarr.json"


class TempRoot:
    """A fresh scratch directory per test, as ``self.root``, removed after.

    Mix in before ``unittest.TestCase``; set ``root_prefix`` to name it.
    """

    root_prefix = "xue-"
    root: Path

    def setUp(self) -> None:
        super().setUp()  # type: ignore[misc]
        self.root = Path(tempfile.mkdtemp(prefix=self.root_prefix))
        self.addCleanup(shutil.rmtree, self.root, True)  # type: ignore[attr-defined]


class ClassTempRoot:
    """One scratch directory per class, as ``cls.root``, made before
    ``setUpClass`` runs and removed after ``tearDownClass``.

    Mix in before ``unittest.TestCase``; set ``root_prefix`` to name it.
    A subclass's ``setUpClass`` calls ``super().setUpClass()`` first.
    """

    root_prefix = "xue-"
    root: Path

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()  # type: ignore[misc]
        cls.root = Path(tempfile.mkdtemp(prefix=cls.root_prefix))
        cls.addClassCleanup(shutil.rmtree, cls.root, True)  # type: ignore[attr-defined]


def convert_run(
    implementation,
    frames: Path | Sequence[Path],
    root: Path,
    *,
    model: str,
    run_id: str,
    latest: str | None = None,
    **options: Any,
) -> tuple[Path, dict]:
    """A whole run as a scheduled build writes it: the run directory under
    ``root``, its manifest inside, the live pointer beside it. Returns
    ``root`` and the report. The shared stores alone unless ``options``
    say otherwise, as production publishes; the source tests read the
    bundles back out of them (:func:`stored_bundle`)."""
    from xuebuild.sources import source_spec  # noqa: PLC0415

    run_directory = root / f"{model}.{run_id}"
    report = implementation.convert_bin(
        frames,
        run_directory,
        work_root=root.with_name(f"{root.name}-work"),
        manifest_path=run_directory / "manifest.json",
        latest_path=root / (latest or source_spec(model).latest_filename),
        run_id=run_id,
        model=model,
        **options,
    )
    return root, report


class ReferenceBuild:
    """One reference build of a run per test module, made on first use and
    shared by every class that reads it — they only read it. The module's
    ``tearDownModule`` calls :meth:`cleanup`."""

    def __init__(
        self,
        model: str,
        run_id: str,
        frames: Path | Sequence[Path] | Callable[[Path], Path | Sequence[Path]],
    ) -> None:
        self.model = model
        self.run_id = run_id
        self._frames = frames
        self._scratch: Path | None = None
        self._built: tuple[Path, dict] | None = None
        self.frames: Path | Sequence[Path] | None = None

    def get(self) -> tuple[Path, dict]:
        """The root holding the run directory and the pointer, and the report."""
        if self._built is None:
            self._scratch = Path(tempfile.mkdtemp(prefix=f"xue-{self.model}-reference-"))
            frames = self._frames
            self.frames = frames(self._scratch / "raw") if callable(frames) else frames
            self._built = convert_run(
                binconvert, self.frames, self._scratch / "reference", model=self.model, run_id=self.run_id
            )
        return self._built

    @property
    def run_directory(self) -> Path:
        root, _ = self.get()
        return root / f"{self.model}.{self.run_id}"

    def cleanup(self) -> None:
        if self._scratch is not None:
            shutil.rmtree(self._scratch, ignore_errors=True)
        self._scratch = None
        self._built = None


class ParityCase:
    """A forecast run through both encoders, byte for byte.

    Mix in before ``unittest.TestCase`` (as a mixin it is not collected
    itself wherever it is imported). A subclass names ``reference`` (the module's :class:`ReferenceBuild`)
    and ``expect`` (relative paths the comparison must find, so it cannot
    pass by both sides skipping a bundle). The subject is built through the
    wheel into a scratch root of its own, laid out like the reference, so
    even the live pointer — which names the manifest relative to itself
    and carries its CRC32 — has to come out the same.
    """

    reference: ReferenceBuild
    expect: tuple[str, ...] = ()

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()  # type: ignore[misc]
        build = cls.reference
        if not _NATIVE_MISSING_SKIPS:
            native.require()
        if not native_knows(build.model):
            raise unittest.SkipTest(f"the installed {native.DISTRIBUTION} wheel predates the {build.model} source")
        require_native_wide_series(None, build.model)
        cls.reference_root, cls.reference_report = build.get()
        scratch = Path(tempfile.mkdtemp(prefix=f"xue-{build.model}-parity-"))
        cls.addClassCleanup(shutil.rmtree, scratch, True)  # type: ignore[attr-defined]
        cls.subject_root, cls.subject_report = convert_run(
            native, build.frames, scratch / "subject", model=build.model, run_id=build.run_id
        )

    def test_every_artifact_is_byte_identical(self) -> None:
        case: Any = self
        require_comparable_compression(case, self.reference_report, self.subject_report)
        assert_trees_identical(case, self.reference_root, self.subject_root, expect=self.expect)


def decimated_rung(plane: Any, factor: int, variable_id: str, profile: str = "quality") -> Any:
    """What a ladder rung holds for ``plane``: the site's own code every
    ``factor`` rows and columns, or, for a peak-keeping channel, the largest
    code in the window ``factor // 2`` either side of the site with nodata
    below every code. Written as a sliding window, independently of the
    encoders' shifted maxima."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view

    from xuebuild.quantize import PROFILES
    from xuebuild.variables import VARIABLES

    # A composite bundle's id names no variable; its members sample.
    spec = VARIABLES.get(variable_id)
    if spec is None or spec.decimation != "peak":
        return plane[::factor, ::factor]
    nodata = PROFILES[profile][variable_id].nodata_code
    half = factor // 2
    signed = np.where(plane == nodata, -1, plane.astype(np.int16))
    windows = sliding_window_view(np.pad(signed, half, constant_values=-1), (2 * half + 1, 2 * half + 1))[
        ::factor, ::factor
    ]
    peak = windows.max(axis=(2, 3))
    return np.where(peak < 0, nodata, peak).astype(plane.dtype)
