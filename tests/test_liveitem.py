"""The run a source's live Item names, beside its live pointer
(`xuebuild.liveitem`, `xue live-item`).

The delivery targets (mk/r2.mk) refuse to upload a pointer whose Item names
another run, warn before publishing over an Item that differs from its
pointer and keep every run either names when they prune; these hold the reading those
decisions rest on to documents the writers produce, and to the shapes an
older or hand-edited Item can take.
"""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import unittest
from datetime import UTC, datetime
from pathlib import Path

from tests._support import TempRoot
from tests.test_stac import _gfs_manifest
from xuebuild import cli, stac
from xuebuild.liveitem import LiveDocumentError, LiveRun, compare, item_run, pointer_run
from xuebuild.manifest import write_pointer_to_manifest
from xuebuild.sources import source_spec

ROOT = Path(__file__).resolve().parent.parent


def _run_cli(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        status = cli.main(["live-item", *argv])
    return status, out.getvalue(), err.getvalue()


class PublishedDocumentsTests(TempRoot, unittest.TestCase):
    """What a build writes: the live Item and the pointer from one manifest."""

    root_prefix = "xue-liveitem-"

    def _publish(self, *, round_name: str | None = None) -> tuple[dict, dict]:
        source = source_spec("gfs")
        directory = self.root / "gfs.2026081406"
        if round_name is not None:
            directory = directory / round_name
        directory.mkdir(parents=True)
        manifest_path = directory / "manifest.json"
        manifest_path.write_text(json.dumps(_gfs_manifest(), indent=2) + "\n", encoding="utf-8")
        pointer = write_pointer_to_manifest(
            self.root / "latest.json",
            manifest_path,
            run_id="2026081406",
            run_time=datetime(2026, 8, 14, 6, tzinfo=UTC),
            model=source.manifest_model,
            product=source.product,
        )
        stac.write_run_documents(
            self.root, source=source, manifest_path=manifest_path, run_item_copy=round_name is None
        )
        return pointer, json.loads((self.root / "gfs" / "item.json").read_text(encoding="utf-8"))

    def test_a_whole_run_s_item_agrees_with_its_pointer(self) -> None:
        pointer, item = self._publish()
        named = item_run(item, directory="gfs")
        self.assertEqual(named, LiveRun("2026081406", "gfs.2026081406/manifest.json", pointer["manifestCrc32"]))
        self.assertEqual(named, pointer_run(pointer, source="gfs"))
        self.assertEqual(compare(pointer_run(pointer), named), "agree")
        self.assertEqual(named.directory, "gfs.2026081406")

    def test_a_round_s_item_names_the_round(self) -> None:
        pointer, item = self._publish(round_name="1455")
        named = item_run(item, directory="gfs")
        self.assertEqual(named.manifest_path, "gfs.2026081406/1455/manifest.json")
        self.assertEqual(named.directory, "gfs.2026081406/1455")
        self.assertEqual(compare(pointer_run(pointer), named), "agree")

    def test_the_command_prints_the_run_and_how_it_stands(self) -> None:
        pointer, _ = self._publish()
        item_path = str(self.root / "gfs" / "item.json")
        status, out, _ = _run_cli("--dir", "gfs", "--item", item_path)
        self.assertEqual(status, 0)
        self.assertEqual(out, f"2026081406 gfs.2026081406/manifest.json {pointer['manifestCrc32']}\n")
        status, out, _ = _run_cli(
            "--dir", "gfs", "--item", item_path, "--pointer", str(self.root / "latest.json"), "--require-agree"
        )
        self.assertEqual(status, 0)
        self.assertEqual(out.split()[0], "agree")

    def test_the_command_refuses_a_pointer_without_its_item(self) -> None:
        # A hand rollback: the pointer names an older run, the Item on disk
        # is still the newer one's.
        self._publish()
        older = {
            **json.loads((self.root / "latest.json").read_text(encoding="utf-8")),
            "run": "2026081400",
            "runTime": "2026-08-14T00:00:00Z",
            "manifestPath": "gfs.2026081400/manifest.json",
        }
        pointer_path = self.root / "older.json"
        pointer_path.write_text(json.dumps(older), encoding="utf-8")
        item_path = str(self.root / "gfs" / "item.json")
        status, out, _ = _run_cli("--dir", "gfs", "--item", item_path, "--pointer", str(pointer_path))
        self.assertEqual(status, 0)
        self.assertEqual(out.split()[:2], ["ahead", "2026081406"])
        status, out, err = _run_cli(
            "--dir", "gfs", "--item", item_path, "--pointer", str(pointer_path), "--require-agree"
        )
        self.assertEqual(status, 2)
        self.assertEqual(out, "")
        self.assertIn("gfs/item.json names 2026081406", err)

    def test_the_command_reads_standard_input(self) -> None:
        _, item = self._publish()
        completed = subprocess.run(
            [sys.executable, "-m", "xuebuild", "live-item", "--dir", "gfs", "--item", "-"],
            input=json.dumps(item),
            capture_output=True,
            text=True,
            cwd=ROOT,
            check=True,
        )
        self.assertEqual(completed.stdout.split()[0], "2026081406")


class ItemShapesTests(unittest.TestCase):
    def _item(self, **properties: object) -> dict:
        return {
            "type": "Feature",
            "properties": {"xue:run": "2026120300", **properties},
            "assets": {
                "manifest": {
                    "href": "../gfs.2026120300/manifest.json?v=2d9ef872",
                    "xue:kind": "manifest",
                    "xue:crc32": "2d9ef872",
                },
                "tmp2m": {"href": "../gfs.2026120300/bundles.zarr", "xue:kind": "store"},
            },
        }

    def test_an_item_without_xue_run_still_names_its_run(self) -> None:
        # A feed that stopped before the field existed (mrms3d's live Item
        # has no xue:run): a prune must still keep the run it names.
        item = {
            "type": "Feature",
            "properties": {},
            "assets": {
                "manifest": {
                    "href": "../mrms3d.2026100508/1121/manifest.json?v=b6b2298d",
                    "xue:kind": "manifest",
                    "xue:crc32": "b6b2298d",
                }
            },
        }
        named = item_run(item, directory="mrms3d")
        self.assertEqual(named, LiveRun("2026100508", "mrms3d.2026100508/1121/manifest.json", "b6b2298d"))
        pointer = {
            "run": "2026100508",
            "manifestPath": "mrms3d.2026100508/1121/manifest.json",
            "manifestCrc32": "b6b2298d",
        }
        self.assertEqual(compare(pointer_run(pointer, source="mrms3d"), named), "agree")

    def test_an_item_without_a_manifest_asset_names_no_run(self) -> None:
        item = self._item()
        del item["assets"]["manifest"]
        self.assertIsNone(item_run(item, directory="gfs"))
        self.assertEqual(compare(LiveRun("2026120300", "gfs.2026120300/manifest.json", "2d9ef872"), None), "none")

    def test_an_item_that_does_not_say_its_run_is_refused(self) -> None:
        cases = {
            "a href without its crc": {"href": "../gfs.2026120300/manifest.json?v=00000000"},
            "a href with no query": {"href": "../gfs.2026120300/manifest.json"},
            "an absolute href": {"href": "https://example.org/gfs.2026120300/manifest.json?v=2d9ef872"},
            "another source's run": {"href": "../ecmwf.2026120300/manifest.json?v=2d9ef872"},
            "a path that is not a run's manifest": {"href": "../gfs/manifest.json?v=2d9ef872"},
            "an upper-case crc": {"xue:crc32": "2D9EF872", "href": "../gfs.2026120300/manifest.json?v=2D9EF872"},
        }
        for name, change in cases.items():
            with self.subTest(name):
                item = self._item()
                item["assets"]["manifest"].update(change)
                with self.assertRaises(LiveDocumentError):
                    item_run(item, directory="gfs")
        with self.subTest("xue:run disagreeing with the manifest"), self.assertRaises(LiveDocumentError):
            item_run(self._item(**{"xue:run": "2026120306"}), directory="gfs")
        with self.subTest("two manifest assets"), self.assertRaises(LiveDocumentError):
            item = self._item()
            item["assets"]["other"] = dict(item["assets"]["manifest"])
            item_run(item, directory="gfs")
        with self.subTest("not an Item"), self.assertRaises(LiveDocumentError):
            item_run({"type": "FeatureCollection", "features": []}, directory="gfs")

    def test_a_pointer_that_does_not_say_its_run_is_refused(self) -> None:
        good = {"run": "2026120300", "manifestPath": "gfs.2026120300/manifest.json", "manifestCrc32": "2d9ef872"}
        for name, change in {
            "run and path disagree": {"run": "2026120306"},
            "not a run's manifest": {"manifestPath": "showcase/x/manifest.json"},
            "no crc": {"manifestCrc32": None},
        }.items():
            with self.subTest(name), self.assertRaises(LiveDocumentError):
                pointer_run({**good, **change})
        with self.assertRaises(LiveDocumentError):
            pointer_run(good, source="ecmwf")


class CompareTests(unittest.TestCase):
    pointer = LiveRun("2026120306", "gfs.2026120306/manifest.json", "aaaaaaaa")

    def test_behind_is_an_earlier_run_or_the_same_manifest_under_another_crc(self) -> None:
        for item in (
            LiveRun("2026120300", "gfs.2026120300/manifest.json", "bbbbbbbb"),
            LiveRun("2026120306", "gfs.2026120306/manifest.json", "bbbbbbbb"),
            LiveRun("2026120306", "gfs.2026120306/manifest.json", "00000000"),
        ):
            with self.subTest(item=item):
                self.assertEqual(compare(self.pointer, item), "behind")

    def test_ahead_is_a_later_run_or_round(self) -> None:
        self.assertEqual(
            compare(self.pointer, LiveRun("2026120312", "gfs.2026120312/manifest.json", "aaaaaaaa")), "ahead"
        )
        rounds = LiveRun("2026120306", "mrms.2026120306/0945/manifest.json", "aaaaaaaa")
        later = LiveRun("2026120306", "mrms.2026120306/0950/manifest.json", "aaaaaaaa")
        self.assertEqual(compare(rounds, later), "ahead")
        self.assertEqual(compare(later, rounds), "behind")


class ImportTests(unittest.TestCase):
    def test_the_command_needs_only_the_standard_library(self) -> None:
        # The prune job runs on a bare checkout with the system python3.
        probe = (
            "import sys; from xuebuild import cli; cli.command_module('live-item'); "
            "heavy = sorted(m for m in sys.modules if m.split('.')[0] in ('numpy', 'xue', 'xuepy')); "
            "print(','.join(heavy))"
        )
        completed = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, cwd=ROOT, check=True)
        self.assertEqual(completed.stdout.strip(), "")

    def test_reading_a_collections_runs_needs_only_the_standard_library(self) -> None:
        # prune-r2 reads the live Collection's xue:runs in the same bare job.
        probe = (
            "import sys, json, tempfile; from xuebuild import cli; "
            "f = tempfile.NamedTemporaryFile('w', suffix='.json', delete=False); "
            "json.dump({'xue:live': 'gfs.2026120606', 'xue:runs': ['gfs.2026120606', 'gfs.2026120600']}, f); f.close(); "
            "status = cli.main(['collection-runs', '--collection', f.name]); "
            "heavy = sorted(m for m in sys.modules if m.split('.')[0] in ('numpy', 'xue', 'xuepy')); "
            "print(status, ','.join(heavy))"
        )
        completed = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, cwd=ROOT, check=True)
        self.assertEqual(completed.stdout.strip().splitlines(), ["gfs.2026120606", "gfs.2026120600", "0"])


if __name__ == "__main__":
    unittest.main()
