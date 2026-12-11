"""Every committed or built golden matches its normative JSON Schema
(``docs/schemas/``), and every schema is a valid draft 2020-12 document that
some golden exercises. The goldens are what the writers produce: the point
products' (``tests/prepare_<product>_golden.py``), the frozen container
corpus the Rust decoder reads (``tests/fixtures/v1/``), the committed
stores (``indicators/store``, ``river/network``, ``column``, ``airport-climate``), the STAC Items
of ``tests/prepare_stac_fixture.py``, and what this test builds
in a scratch directory without GDAL: the synthetic run the shell's tests
play (``tests/prepare_web_fixture.py``), a rolling window cut into segments
(``tests/test_segments.py``'s round), a polar store from the nexrad
fixture's sweeps, a tropical cyclone archive with its scores, and an
alerts archive folded from the alerts goldens' rounds. They are what the
shell's, the Rust decoder's and the data API's tests read, so
this is where the three meet the one contract."""

from __future__ import annotations

import json
import shutil
import struct
import tempfile
import unittest
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from unittest import mock

from tests import prepare_web_fixture
from tests.jsonschemas import SCHEMAS, check, check_lines, validator

FIXTURES = Path(__file__).resolve().parent / "fixtures"

JSON = "json"
"""A whole JSON document."""
LINES = "lines"
"""A JSONL file whose every line is one document."""
CONTAINER = "container"
"""A ``.xue`` container's embedded metadata JSON."""
POSTERS = "posters"
"""Every poster's ``metadataJson`` in a manifest."""
GROUP_BUNDLES = "group-bundles"
"""Every bundle's metadata a grid store's group document carries."""

BUILT = "@built/"
"""A pattern under the scratch directory ``SchemaTest`` builds, not under
``tests/fixtures``."""

GRID_STORES = (
    "indicators/store/*/*.zarr",
    "column/map/*.zarr",
    BUILT + "web/*.zarr",
    BUILT + "web/native/*/*.zarr",
    BUILT + "segments/*.segments/*/*/*.zarr",
)
"""Every grid store the goldens hold: profile 1 and profile 2, shared and
one-bundle, map, series and segment stores, on a regular, a Gaussian and a
projected grid."""

COLUMN_STORE = "columns.zarr"
"""A directory of this name is a column store; a ``*.zarr`` of a grid
pattern leaves it out (``SchemaTest.paths``)."""

TC_ARCHIVE = BUILT + "tc/*/tc/archive"
"""The tc archives ``build_tc_archive`` writes: one scored, one of history
alone."""

ALERTS_ARCHIVE = BUILT + "alerts/alerts/archive"
"""The alerts archive ``build_alerts_archive`` writes."""

GOLDENS: dict[str, tuple[tuple[str, str], ...]] = {
    "pointer": ((JSON, "*/expected/latest-*.json"),),
    "fire-index": ((JSON, "fire/expected/fire.*/index.json"),),
    "fire-line": ((LINES, "fire/expected/fire.*/*.jsonl"),),
    "aq-index": ((JSON, "aq/expected/aq/*/*/*/aq.*/index.json"),),
    "aq-stations": ((JSON, "aq/expected/aq/*/*/*/aq.*/*.stations.json"),),
    "aq-line": ((LINES, "aq/expected/aq/*/*/*/aq.*/*.jsonl"),),
    "alerts-index": ((JSON, "alerts/expected/alerts/*/*/*/alerts.*/index.json"),),
    "alerts-line": ((LINES, "alerts/expected/alerts/*/*/*/alerts.*/*.jsonl"),),
    "alerts-archive-catalog": ((JSON, f"{ALERTS_ARCHIVE}/catalog.json"),),
    "alerts-archive-index": ((JSON, f"{ALERTS_ARCHIVE}/[0-9]*/[0-9]*/index.json"),),
    "alerts-archive-line": ((LINES, f"{ALERTS_ARCHIVE}/[0-9]*/[0-9]*/alerts.jsonl"),),
    "tc-index": ((JSON, "tc/expected/index.json"),),
    "tc-storm": ((JSON, "tc/expected/[A-Zx]*.json"),),
    "tc-archive-catalog": ((JSON, f"{TC_ARCHIVE}/catalog.json"),),
    "tc-archive-month-index": ((JSON, f"{TC_ARCHIVE}/[0-9]*/[0-9]*/index.json"),),
    "tc-archive-season-index": ((JSON, f"{TC_ARCHIVE}/[0-9]*/index.json"),),
    "tc-archive-overview": ((JSON, f"{TC_ARCHIVE}/[0-9]*/overview.json"),),
    "tc-archive-forecast-line": ((LINES, f"{TC_ARCHIVE}/[0-9]*/[0-9]*/forecasts.jsonl"),),
    "tc-archive-best-line": ((LINES, f"{TC_ARCHIVE}/[0-9]*/best.jsonl"),),
    "tc-scores": ((JSON, f"{TC_ARCHIVE}/[0-9]*/scores.json"),),
    "tc-errors-line": ((LINES, f"{TC_ARCHIVE}/[0-9]*/errors.jsonl"),),
    "sounding-index": ((JSON, "sounding/expected/index.json"),),
    "sounding-line": ((LINES, "sounding/expected/soundings.jsonl"),),
    "airport-index": ((JSON, "airport/expected/airport/*/*/*/airport.*/index.json"),),
    "airport-line": ((LINES, "airport/expected/airport/*/*/*/airport.*/history.jsonl"),),
    "airport-climate-index": ((JSON, "airport-climate/expected/airport-climate/airport-climate.*/index.json"),),
    "station-group": ((JSON, "airport-climate/expected/airport-climate/airport-climate.*/climate.zarr/zarr.json"),),
    "synop-index": ((JSON, "synop/expected/synop/*/*/*/synop.*/index.json"),),
    "synop-index-v1": ((JSON, "synop/v1/synop.*/index.json"),),
    "synop-stations": ((JSON, "synop/expected/synop/*/*/*/synop.*/*.stations.json"),),
    "synop-line": (
        (LINES, "synop/expected/synop/*/*/*/synop.*/*.jsonl"),
        (LINES, "synop/v1/synop.*/*.jsonl"),
    ),
    "manifest": (
        (JSON, "indicators/store/*/manifest.json"),
        (JSON, "column/manifest.json"),
        (JSON, BUILT + "web/manifest.json"),
        (JSON, BUILT + "web/*/manifest.json"),
        (JSON, BUILT + "web/showcase/*/manifest.json"),
        (JSON, BUILT + "segments/*/*/manifest.json"),
    ),
    "bundle-metadata": (
        (CONTAINER, "v1/*.xue"),
        (CONTAINER, BUILT + "web/*.xue"),
        (POSTERS, BUILT + "web/manifest.json"),
        (POSTERS, BUILT + "web/showcase/*/manifest.json"),
        *((GROUP_BUNDLES, f"{store}/zarr.json") for store in GRID_STORES),
    ),
    "store-group": tuple((JSON, f"{store}/zarr.json") for store in GRID_STORES),
    "store-array": (
        *((JSON, f"{store}/*/zarr.json") for store in GRID_STORES),
        (JSON, "river/network/*.zarr/*/zarr.json"),
        (JSON, "airport-climate/expected/airport-climate/airport-climate.*/climate.zarr/*/zarr.json"),
        (JSON, "column/columns.zarr/*/zarr.json"),
        (JSON, BUILT + "web/columns.zarr/*/zarr.json"),
        (JSON, BUILT + "web/section/columns.zarr/*/zarr.json"),
        (JSON, BUILT + "polar/*.zarr/*/zarr.json"),
    ),
    "column-group": (
        (JSON, "column/columns.zarr/zarr.json"),
        (JSON, BUILT + "web/columns.zarr/zarr.json"),
        (JSON, BUILT + "web/section/columns.zarr/zarr.json"),
    ),
    "network-group": ((JSON, "river/network/*.zarr/zarr.json"),),
    "stac-item": ((JSON, "stac/*.item.json"),),
    "stac-itemcollection": ((JSON, "stac/items.json"),),
    "polar-group": ((JSON, BUILT + "polar/*.zarr/zarr.json"),),
}
"""Schema → the goldens it holds."""


def container_metadata(path: Path) -> dict[str, Any]:
    """The metadata JSON a ``.xue`` container embeds (docs/format.md,
    FixedHeader: its offset at byte 24, its length at byte 32), the same in
    container v1 and v2."""
    data = path.read_bytes()
    offset, length = struct.unpack_from("<QQ", data, 24)
    return json.loads(data[offset : offset + length].decode("utf-8"))


def group_bundles(group: dict[str, Any]) -> Iterator[tuple[str, dict[str, Any]]]:
    attributes = group["attributes"]
    if "xue" in attributes:
        yield "xue", attributes["xue"]
    for bundle_id, metadata in attributes.get("xue_bundles", {}).items():
        yield f"xue_bundles.{bundle_id}", metadata


def documents(kind: str, path: Path) -> Iterator[tuple[str, Any]]:
    """The documents a golden file holds for its schema, each with a label."""
    if kind == CONTAINER:
        yield path.name, container_metadata(path)
    elif kind == POSTERS:
        for bundle in json.loads(path.read_text(encoding="utf-8"))["bundles"]:
            if "poster" in bundle:
                yield f"{path.name} {bundle['variable']} poster", json.loads(bundle["poster"]["metadataJson"])
    elif kind == GROUP_BUNDLES:
        for label, metadata in group_bundles(json.loads(path.read_text(encoding="utf-8"))):
            yield f"{path.parent.name} {label}", metadata
    else:
        yield path.name, json.loads(path.read_text(encoding="utf-8"))


def build_web(root: Path) -> None:
    """The shell's synthetic runs: a GFS run whose bundles ship containers,
    shared map stores at two tiers, series stores and posters; an ECMWF,
    an sflux and a showcase manifest; and a one-bundle delta store."""
    with mock.patch.object(prepare_web_fixture, "WEB_FIXTURE_ROOT", root):
        prepare_web_fixture.prepare_web_fixture()


def build_segments(root: Path) -> None:
    """A rolling-window round cut into shared segments, one bundle on an
    axis of its own (``time_prate``), and its manifest naming them."""
    from tests.test_segments import OFFSETS, write_round
    from xuebuild import segments

    round_directory = write_round(root, "gfs.2026101122/0130", OFFSETS, prate_offsets=OFFSETS[6:])
    segments.segment_round(round_directory, data_root=root, source_id="gfs")


def build_polar(root: Path) -> None:
    """A round store and a window store of the nexrad fixture's sweeps."""
    from xuebuild.nexrad.level3 import read_sweep
    from xuebuild.nexrad.store import SiteSweeps, write_store, write_window_store

    def sweep(name: str):
        return read_sweep((FIXTURES / "nexrad" / "nexrad" / name[:3] / name).read_bytes())

    gwx = [sweep("GWX_N0G_2023_03_25_01_36_23"), sweep("GWX_N0G_2023_03_25_01_38_00")]
    dgx = [sweep("DGX_N0G_2023_03_25_01_37_39")]
    sites = [
        SiteSweeps("DGX", dgx[0].site_latitude, dgx[0].site_longitude, 100.0, dgx),
        SiteSweeps("GWX", gwx[0].site_latitude, gwx[0].site_longitude, 180.0, gwx),
    ]
    write_store(root / "n0g.zarr", product="n0g", round_time=datetime(2023, 3, 25, 1, 40, tzinfo=UTC), sites=sites)
    rounds = [datetime(2023, 3, 25, 1, 35, tzinfo=UTC), datetime(2023, 3, 25, 1, 40, tzinfo=UTC)]
    write_window_store(root / "window.zarr", product="n0g", rounds=rounds, sites=sites)


def build_tc_archive(root: Path) -> None:
    """Two tc archives as the daily run writes them, from ``tests/test_tc_archive``'s
    builders. ``scored``: forecasts in three months (an SH storm of the
    season before the year it is named after, an EP storm with forecasts but
    no best track, an ensemble), a best track the forecasts verify against,
    a history season from IBTrACS, a curated storm, and the scores. ``history``: that history
    season alone, never scored."""
    from tests.test_tc_archive import IbtracsHistoryTest, ScoreTest, TreeTest, _point
    from xuebuild.tc.archive import Archive, make_best, make_record
    from xuebuild.tc.backfill import backfill
    from xuebuild.tc.harvest import ibtracs_best
    from xuebuild.tc.score import score_stale
    from xuebuild.tc.track import MISSING

    history = ibtracs_best(IbtracsHistoryTest()._text(), every_storm=True, seasons={1952})
    archive = Archive.open(root / "history")
    for record in history:
        archive.add_best(record)
    archive.write()

    archive = Archive.open(root / "scored")
    TreeTest._fill(TreeTest(), archive)
    scores = ScoreTest()
    base = scores.BASE
    leads = [_point(base, 15.0, 141.0, lead=0), _point("2026-10-21T00:00:00Z", 16.1, 140.2, vmax=30.0, lead=86400)]
    ensemble = {
        "issued": base,
        "base": base,
        "leads": [0, 86400],
        "members": [1, 2],
        "lat": [1500, 1600, 1510, MISSING],
        "lon": [14000, 14000, 14010, MISSING],
        "vmax": [250, 260, 250, MISSING],
        "pmin": [9900, 9890, 9900, MISSING],
        "mean": None,
    }
    archive.add_records(
        [
            scores._record("gfs", leads),
            make_record(
                "WP302026", "WP", None, "jtwc", "agency", "live", {"issued": base, "base": base, "points": leads}
            ),
            make_record("WP302026", "WP", None, "ecmwfens", "ensemble", "live", ensemble),
        ]
    )
    archive.add_best(make_best("WP302026", "FUNG-WONG", "2026290N10140", [], scores._best()))
    for record in history:
        archive.add_best(record)
    backfill(archive, ["curated"], "1944-01", "1944-12")
    archive.write()
    score_stale(archive)


def build_alerts_archive(root: Path) -> None:
    """An alerts archive as the publisher folds it, from the committed rounds
    of ``tests/prepare_alerts_golden`` (four networks; alerts expired,
    replaced, cancelled and gone between them). Before them the first
    round's jma and nws lines are journaled as the last round of 2026-10,
    as for alerts in force across the turn of the month; the first round
    folds that month and its own, the second (compacted) folds into the
    month on disk."""
    from tests.prepare_alerts_golden import FIXTURES as ALERTS
    from tests.prepare_alerts_golden import ROUNDS
    from xuebuild.alerts import archive
    from xuebuild.alerts.schema import parse_round

    output = ALERTS / "expected"
    first, second = (parse_round(name) for name in ROUNDS)
    carried = [
        entry | {"round": "2026-10-31T23:55:00Z", "month": "2026-10"}
        for entry in archive.journal_round(output, first)
        if "line" in entry and entry["line"]["network"] in ("jma", "nws")
    ]
    archive.append_journal(root / archive.JOURNAL_FILENAME, carried)
    archive.archive_round(output, root, first, base_url=None)
    archive.archive_round(output, root, second, base_url=None, compact=True)


class SchemaTest(unittest.TestCase):
    built: Path

    @classmethod
    def setUpClass(cls) -> None:
        cls._scratch = tempfile.mkdtemp(prefix="xue-schemas-")
        cls.built = Path(cls._scratch)
        build_web(cls.built / "web")
        build_segments(cls.built / "segments")
        build_polar(cls.built / "polar")
        build_tc_archive(cls.built / "tc")
        build_alerts_archive(cls.built / "alerts")

    @classmethod
    def tearDownClass(cls) -> None:
        shutil.rmtree(cls._scratch, ignore_errors=True)

    def paths(self, pattern: str) -> list[Path]:
        if pattern.startswith(BUILT):
            found = self.built.glob(pattern.removeprefix(BUILT))
        else:
            found = FIXTURES.glob(pattern)
        named = COLUMN_STORE in pattern
        return sorted(path for path in found if named or COLUMN_STORE not in path.parts)

    def test_every_schema_is_valid_and_has_goldens(self) -> None:
        names = sorted(path.name.removesuffix(".schema.json") for path in SCHEMAS.glob("*.schema.json"))
        self.assertEqual(names, sorted(GOLDENS))
        for name in names:
            with self.subTest(name):
                validator(name)
                schema = json.loads((SCHEMAS / f"{name}.schema.json").read_text(encoding="utf-8"))
                self.assertEqual(schema["$schema"], "https://json-schema.org/draft/2020-12/schema")
                self.assertTrue(schema["$id"].endswith(f"/docs/schemas/{name}.schema.json"))

    def test_the_goldens_match(self) -> None:
        for name, globs in GOLDENS.items():
            count = 0
            for kind, pattern in globs:
                for path in self.paths(pattern):
                    with self.subTest(name=name, path=str(path)):
                        if kind == LINES:
                            count += check_lines(name, path)
                            continue
                        for label, document in documents(kind, path):
                            check(name, document, label)
                            count += 1
            self.assertGreater(count, 0, f"no golden exercises {name}")

    def test_the_grid_goldens_cover_every_shape(self) -> None:
        """The grid goldens reach the shapes the schemas name: both store
        profiles, a segmented store, a series store, a listed and a uniform
        time axis, and a store whose bundle runs on an axis of its own."""
        groups = [
            json.loads(path.read_text(encoding="utf-8"))
            for store in GRID_STORES
            for path in self.paths(f"{store}/zarr.json")
        ]
        self.assertEqual({group["attributes"]["xue_profile"] for group in groups}, {1, 2})
        manifests = [
            json.loads(path.read_text(encoding="utf-8")) for path in self.paths(BUILT + "segments/*/*/manifest.json")
        ]
        self.assertTrue(
            any("segments" in bundle.get("zarr", {}) for manifest in manifests for bundle in manifest["bundles"])
        )
        web = json.loads((self.built / "web" / "manifest.json").read_text(encoding="utf-8"))
        self.assertTrue(any("series" in bundle for bundle in web["bundles"]))
        axes = [metadata["time"] for group in groups for _, metadata in group_bundles(group)]
        self.assertTrue(any("frameStep" in axis for axis in axes) and any("frameOffsets" in axis for axis in axes))
        arrays = [name for group in groups for name in group.get("consolidated_metadata", {}).get("metadata", {})]
        self.assertIn("time_prate", arrays)
        self.assertIn("crs", arrays)
        self.assertIn("y", arrays)
        grids = [metadata["grid"] for group in groups for _, metadata in group_bundles(group)]
        self.assertTrue(any("projection" in grid for grid in grids) and any("gaussian" in grid for grid in grids))

    def test_the_tc_archive_goldens_cover_every_shape(self) -> None:
        """The archive goldens reach the branches its schemas name: a catalog
        with scores and one without, a storm with forecasts but no best
        track (a null span), a history id with no forecasts, an ensemble
        record, and scores whose summary and homogeneous rows are not empty."""
        catalogs = [json.loads(path.read_text(encoding="utf-8")) for path in self.paths(f"{TC_ARCHIVE}/catalog.json")]
        self.assertEqual(sorted("scores" in catalog for catalog in catalogs), [False, True])
        storms = [
            storm
            for path in self.paths(f"{TC_ARCHIVE}/[0-9]*/index.json")
            for storm in json.loads(path.read_text(encoding="utf-8"))["storms"]
        ]
        self.assertTrue(any(storm["offset"] is None and storm["months"] for storm in storms))
        self.assertTrue(any("-" in storm["id"] and storm["months"] == [] and storm["atcf"] == [] for storm in storms))
        kinds = {
            json.loads(line)["kind"]
            for path in self.paths(f"{TC_ARCHIVE}/[0-9]*/[0-9]*/forecasts.jsonl")
            for line in path.read_text(encoding="utf-8").splitlines()
        }
        self.assertEqual(kinds, {"agency", "model", "ensemble"})
        (scores,) = [
            json.loads(path.read_text(encoding="utf-8")) for path in self.paths(f"{TC_ARCHIVE}/[0-9]*/scores.json")
        ]
        self.assertTrue(scores["storms"] and scores["summary"] and scores["homogeneous"])

    def test_the_alerts_archive_goldens_cover_every_shape(self) -> None:
        """The alerts archive goldens reach the branches its schemas name: a
        catalog of more than one month, months holding different networks
        whose spans tile their files and name their columns, records still in force (null ended, two null row columns), ended
        without a successor and replaced with one, and every reason."""
        from xuebuild.alerts import archive

        (catalog,) = [
            json.loads(path.read_text(encoding="utf-8")) for path in self.paths(f"{ALERTS_ARCHIVE}/catalog.json")
        ]
        self.assertEqual([entry["month"] for entry in catalog["months"]], ["2026-10", "2026-11"])
        indexes = [
            json.loads(path.read_text(encoding="utf-8"))
            for path in self.paths(f"{ALERTS_ARCHIVE}/[0-9]*/[0-9]*/index.json")
        ]
        self.assertEqual(
            [index["networks"] for index in indexes],
            [["jma", "nws"], ["cma", "cwa", "eccc", "hko", "jma", "meteoalarm", "nws"]],
        )
        self.assertEqual([index["columns"] for index in indexes], [list(archive.ROW_FIELDS)] * 2)
        for path, index in zip(self.paths(f"{ALERTS_ARCHIVE}/[0-9]*/[0-9]*/index.json"), indexes):
            ends = [row[8] + row[9] + 1 for row in index["rows"]]
            self.assertEqual([row[8] for row in index["rows"]], [0, *ends[:-1]])
            self.assertEqual(ends[-1], (path.parent / "alerts.jsonl").stat().st_size)
        rows = [row for index in indexes for row in index["rows"]]
        self.assertTrue(any(row[6] is None and row[7] is None for row in rows))
        records = [
            json.loads(line)
            for path in self.paths(f"{ALERTS_ARCHIVE}/[0-9]*/[0-9]*/alerts.jsonl")
            for line in path.read_text(encoding="utf-8").splitlines()
        ]
        self.assertTrue(any(record["ended"] is None for record in records))
        ended = [record["ended"] for record in records if record["ended"] is not None]
        self.assertTrue(any("by" in end for end in ended) and any("by" not in end for end in ended))
        self.assertEqual({end["reason"] for end in ended}, {"expired", "replaced", "cancelled", "gone"})


if __name__ == "__main__":
    unittest.main()
