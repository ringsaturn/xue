"""The delivery recipes in mk/r2.mk that read R2's live pointer and live Item
before they write or delete: `check-live-run`, `live-item-run`, `prune-r2`
and `prune-r2-rounds`; and `prune-r2-segments`, which reads every round's
manifest before it deletes a segment.

Each case runs the repository's own Makefile with ``AWS`` pointed at a
stand-in CLI that serves a scratch directory as the bucket, so the shell in
the recipes (the 404 told from a failed read, the exit statuses of ``s3 ls``,
the keep lists) runs as it does on a runner. Nothing talks to a network.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unittest
import zlib
from pathlib import Path

from tests._support import TempRoot

ROOT = Path(__file__).resolve().parent.parent
BUCKET = "dataset"
PREFIX = "xue"

# The stand-in for `aws`: the subset of `s3` and `s3api` the recipes call,
# against FAKE_ROOT as s3://dataset/, with the CLI v2's exit statuses and
# wording where a recipe reads them. A key listed in FAKE_BROKEN fails to
# read the way an unreachable endpoint does (not a 404): `cp` exits 1,
# `ls` 255. A key listed in FAKE_FLAKY fails its first `cp` that way and
# reads on the next. FAKE_REFUSE_BATCH makes `delete-objects` report every
# key as an error and delete nothing.
FAKE_AWS = r"""
import json, os, shutil, sys
from pathlib import Path

root = Path(os.environ["FAKE_ROOT"])
broken = set(os.environ.get("FAKE_BROKEN", "").split())
flaky = set(os.environ.get("FAKE_FLAKY", "").split())
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(" ".join(sys.argv[1:]) + "\n")
args = sys.argv[1:]
service, args = args[0], args[1:]
options, positional, i = {}, [], 0
while i < len(args):
    if args[i] in ("--endpoint-url", "--bucket", "--key", "--delete", "--output", "--query",
                   "--content-type", "--cache-control", "--exclude"):
        options[args[i]] = args[i + 1]; i += 2
    elif args[i].startswith("--"):
        options[args[i]] = True; i += 1
    else:
        positional.append(args[i]); i += 1
verb, rest = positional[0], positional[1:]

def key(url):
    assert url.startswith("s3://dataset/"), url
    return url[len("s3://dataset/"):]

def unreachable(k, status):
    print(f'fatal error: Could not connect to the endpoint URL: "https://fake/dataset/{k}"', file=sys.stderr)
    sys.exit(status)

if service == "s3api" and verb == "delete-objects":
    batch = json.loads(Path(options["--delete"].removeprefix("file://")).read_text())
    if os.environ.get("FAKE_REFUSE_BATCH"):
        errors = [{"Key": e["Key"], "Code": "InternalError", "Message": "refused"} for e in batch["Objects"]]
        print(json.dumps({"Errors": errors}))
        sys.exit(0)
    for entry in batch["Objects"]:
        (root / entry["Key"]).unlink(missing_ok=True)
    # Quiet: the CLI prints nothing for an empty response.
    if not batch.get("Quiet"):
        print(json.dumps({"Deleted": [{"Key": e["Key"]} for e in batch["Objects"]]}))
    sys.exit(0)
if service != "s3":
    print(f"(fake) unhandled: {sys.argv[1:]}", file=sys.stderr); sys.exit(2)

if verb == "cp":
    source, target = rest
    if not source.startswith("s3://"):
        if "--dryrun" not in options:
            destination = root / key(target)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
        sys.exit(0)
    k = key(source)
    first_read = sum(f" cp {source} " in line for line in open(os.environ["FAKE_LOG"])) == 1
    if k in broken or (k in flaky and first_read):
        print(f'download failed: {source} to {target} Could not connect to the endpoint URL: '
              f'"https://fake/dataset/{k}"', file=sys.stderr)
        sys.exit(1)
    path = root / k
    if not path.is_file():
        if target == "-":
            print(f"download failed: {source} to - An error occurred (404) when calling the HeadObject "
                  "operation: Not Found", file=sys.stderr)
        else:
            print(f'fatal error: An error occurred (404) when calling the HeadObject operation: Key "{k}" '
                  "does not exist", file=sys.stderr)
        sys.exit(1)
    if target == "-":
        sys.stdout.write(path.read_text())
    else:
        shutil.copyfile(path, target)
elif verb == "ls":
    k = key(rest[0])
    if k in broken:
        unreachable(k, 255)
    if "--recursive" in options:
        base = root / k
        files = sorted(p for p in base.rglob("*") if p.is_file()) if base.is_dir() else []
        for p in files:
            print(f"2026-12-03 00:00:00 10 {p.relative_to(root)}")
        sys.exit(0 if files else 1)
    directory, _, stem = k.rpartition("/")
    parent = root / directory
    found = sorted(p for p in parent.iterdir() if p.name.startswith(stem)) if parent.is_dir() else []
    for p in found:
        print(f"                           PRE {p.name}/" if p.is_dir() else f"2026-12-03 00:00:00 10 {p.name}")
    sys.exit(0 if found else 1)
elif verb == "rm":
    k = key(rest[0])
    if "--dryrun" in options:
        doomed = sorted(p for p in (root / k).rglob("*") if p.is_file()) if "--recursive" in options else [root / k]
        for p in doomed:
            print(f"(dryrun) delete: s3://dataset/{p.relative_to(root)}")
    elif "--recursive" in options:
        shutil.rmtree(root / k, ignore_errors=True)
    else:
        (root / k).unlink(missing_ok=True)
else:
    print(f"(fake) unhandled: {sys.argv[1:]}", file=sys.stderr); sys.exit(2)
"""


def _crc(text: str) -> str:
    return f"{zlib.crc32(text.encode()) & 0xFFFFFFFF:08x}"


def _pointer(manifest_path: str, run: str, crc: str) -> dict:
    return {"schemaVersion": 1, "run": run, "manifestPath": manifest_path, "manifestCrc32": crc}


def _item(source: str, manifest_path: str, run: str, crc: str) -> dict:
    """A live Item as `xue stac` writes one, cut to what the recipes read."""
    return {
        "type": "Feature",
        "id": manifest_path.split("/")[0],
        "properties": {"xue:run": run},
        "assets": {
            "manifest": {"href": f"../{manifest_path}?v={crc}", "xue:kind": "manifest", "xue:crc32": crc},
        },
    }


@unittest.skipUnless(shutil.which("make") and shutil.which("jq"), "the recipes need make and jq")
class RecipeCase(TempRoot, unittest.TestCase):
    root_prefix = "xue-r2-"

    def setUp(self) -> None:
        super().setUp()
        self.bucket = self.root / "bucket"
        (self.bucket / PREFIX).mkdir(parents=True)
        self.log = self.root / "aws.log"
        self.log.touch()
        fake = self.root / "aws"
        fake.write_text(f"#!{sys.executable}\n{FAKE_AWS}")
        fake.chmod(0o755)
        self.aws = fake
        # A recipe's retry sleeps 20 s and more between attempts; here it
        # finds a sleep that returns at once.
        self.bin = self.root / "bin"
        self.bin.mkdir()
        (self.bin / "sleep").write_text("#!/bin/sh\nexit 0\n")
        (self.bin / "sleep").chmod(0o755)
        self.broken: list[str] = []
        self.flaky: list[str] = []
        self.refuse_batch = False

    def put(self, key: str, document: dict | str) -> None:
        path = self.bucket / PREFIX / key
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(document if isinstance(document, str) else json.dumps(document))

    def exists(self, key: str) -> bool:
        return (self.bucket / PREFIX / key).exists()

    def make(self, target: str, **variables: str) -> subprocess.CompletedProcess[str]:
        env = {
            **os.environ,
            "FAKE_ROOT": str(self.bucket),
            "FAKE_LOG": str(self.log),
            "FAKE_BROKEN": " ".join(f"{PREFIX}/{k}" for k in self.broken),
            "FAKE_FLAKY": " ".join(f"{PREFIX}/{k}" for k in self.flaky),
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "FAKE_REFUSE_BATCH": "1" if self.refuse_batch else "",
        }
        arguments = [f"{name}={value}" for name, value in variables.items()]
        return subprocess.run(
            [
                "make",
                "--no-print-directory",
                "-C",
                str(ROOT),
                target,
                *arguments,
                f"AWS={self.aws}",
                "R2_ENDPOINT=https://fake",
                f"R2_BUCKET={BUCKET}",
                f"R2_PREFIX={PREFIX}",
                f"PYTHON={sys.executable}",
            ],
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )

    def assertPasses(self, result: subprocess.CompletedProcess[str]) -> str:
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def assertRefuses(self, result: subprocess.CompletedProcess[str], reason: str) -> None:
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(reason, result.stdout + result.stderr)


# The forecast cases: GFS's live pointer names 2026120300 under this CRC32.
LIVE = "2026120300"
LIVE_CRC = "2d9ef872"


def _gfs(run: str) -> str:
    return f"gfs.{run}/manifest.json"


class CheckLiveRunTests(RecipeCase):
    """`check-live-run`: whether a publish of RUN may write over what is live."""

    def setUp(self) -> None:
        super().setUp()
        self.put("latest.json", _pointer(_gfs(LIVE), LIVE, LIVE_CRC))

    def check(self, run: str = "2026120306", **variables: str) -> subprocess.CompletedProcess[str]:
        return self.make("check-live-run", MODEL="gfs", RUN=run, **variables)

    def test_an_item_naming_the_pointers_run_passes_quietly(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs(LIVE), LIVE, LIVE_CRC))
        output = self.assertPasses(self.check())
        self.assertNotIn("::", output)

    def test_a_source_without_a_live_item_passes(self) -> None:
        self.assertPasses(self.check())

    def test_a_source_without_a_pointer_passes(self) -> None:
        (self.bucket / PREFIX / "latest.json").unlink()
        self.assertIn("no live pointer for gfs yet", self.assertPasses(self.check()))

    def test_an_item_behind_the_pointer_passes_with_a_notice(self) -> None:
        for run, crc in (("2026120218", "aaaaaaaa"), (LIVE, "aaaaaaaa")):
            with self.subTest(item=f"{run}:{crc}"):
                self.put("gfs/item.json", _item("gfs", _gfs(run), run, crc))
                output = self.assertPasses(self.check())
                self.assertIn("::notice::", output)
                self.assertNotIn("::warning::", output)

    def test_an_item_ahead_of_the_pointer_passes_with_a_warning(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs("2026120306"), "2026120306", "aaaaaaaa"))
        for run in ("2026120306", "2026120312"):
            with self.subTest(publishing=run):
                self.assertIn("::warning::", self.assertPasses(self.check(run)))

    def test_an_unreadable_item_refuses(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs(LIVE), LIVE, LIVE_CRC))
        self.broken = ["gfs/item.json"]
        self.assertRefuses(self.check(), "reading gfs/item.json failed")

    def test_an_item_that_does_not_say_its_run_refuses(self) -> None:
        self.put(
            "gfs/item.json", {"type": "Feature", "assets": {"m": {"xue:kind": "manifest", "href": f"../{_gfs(LIVE)}"}}}
        )
        self.assertRefuses(self.check(), "does not say which run it names")

    def test_an_unreadable_pointer_refuses(self) -> None:
        self.broken = ["latest.json"]
        self.assertRefuses(self.check(), "checking the live pointer failed")

    def test_an_older_run_replaces_the_live_one_only_from_what_it_saw(self) -> None:
        self.assertRefuses(self.check("2026120218"), "refusing to write over it")
        self.assertPasses(self.check("2026120218", LIVE_SEEN=f"{LIVE}:{LIVE_CRC}"))
        self.assertRefuses(self.check("2026120218", LIVE_SEEN="2026120218:bbbbbbbb"), "refusing to write over it")

    def test_a_rerun_of_an_interrupted_rollback_and_the_next_publish_pass(self) -> None:
        # The rollback to 2026120218 wrote its pointer, then stopped before its Item.
        manifest = self.root / "manifest.json"
        manifest.write_text('{"rolled":"back"}')
        crc = _crc(manifest.read_text())
        self.put("latest.json", _pointer(_gfs("2026120218"), "2026120218", crc))
        self.put("gfs/item.json", _item("gfs", _gfs(LIVE), LIVE, LIVE_CRC))
        rerun = self.check("2026120218", LIVE_SEEN=f"{LIVE}:{LIVE_CRC}", ABOUT_MANIFEST=str(manifest))
        self.assertIn("::warning::", self.assertPasses(rerun))
        self.assertIn("::warning::", self.assertPasses(self.check(LIVE_SEEN=f"2026120218:{crc}")))

    def test_a_dry_run_reads_nothing(self) -> None:
        self.broken = ["latest.json", "gfs/item.json"]
        self.assertPasses(self.check(DRY_RUN="--dryrun"))
        self.assertEqual(self.log.read_text(), "")


class LiveItemRunTests(RecipeCase):
    def test_prints_the_run_the_item_names(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs(LIVE), LIVE, LIVE_CRC))
        self.assertEqual(self.assertPasses(self.make("live-item-run", MODEL="gfs")).strip(), LIVE)

    def test_prints_nothing_without_an_item(self) -> None:
        self.assertEqual(self.assertPasses(self.make("live-item-run", MODEL="gfs")).strip(), "")

    def test_fails_when_the_item_cannot_be_read(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs(LIVE), LIVE, LIVE_CRC))
        self.broken = ["gfs/item.json"]
        self.assertNotEqual(self.make("live-item-run", MODEL="gfs").returncode, 0)


class PruneRunsTests(RecipeCase):
    """`prune-r2 KEEP=1`: the newest run stays, and so does every run the
    pointer or the live Item names."""

    RUNS = ("2026120212", "2026120218", "2026120300", "2026120306")

    def setUp(self) -> None:
        super().setUp()
        self.put("latest.json", _pointer(_gfs(LIVE), LIVE, LIVE_CRC))
        for run in self.RUNS:
            self.put(_gfs(run), "{}")

    def remaining(self) -> list[str]:
        return [run for run in self.RUNS if self.exists(f"gfs.{run}")]

    def test_keeps_the_run_the_item_names(self) -> None:
        self.put("gfs/item.json", _item("gfs", _gfs("2026120218"), "2026120218", "aaaaaaaa"))
        output = self.assertPasses(self.make("prune-r2", MODEL="gfs", KEEP="1"))
        self.assertIn("the live Item names run 2026120218, kept too", output)
        self.assertEqual(self.remaining(), ["2026120218", "2026120300", "2026120306"])

    def test_without_an_item_keeps_the_pointers_run(self) -> None:
        self.assertPasses(self.make("prune-r2", MODEL="gfs", KEEP="1"))
        self.assertEqual(self.remaining(), ["2026120300", "2026120306"])

    def test_a_dry_run_deletes_nothing(self) -> None:
        output = self.assertPasses(self.make("prune-r2", MODEL="gfs", KEEP="1", DRY_RUN="--dryrun"))
        self.assertIn("(dryrun) delete: s3://dataset/xue/gfs.2026120212/manifest.json", output)
        self.assertEqual(self.remaining(), list(self.RUNS))

    def test_refuses_when_the_item_cannot_be_read(self) -> None:
        for broken, document in (
            (["gfs/item.json"], _item("gfs", _gfs("2026120218"), "2026120218", "aaaaaaaa")),
            ([], "not json"),
        ):
            with self.subTest(broken=broken, document=str(document)[:20]):
                self.broken = broken
                self.put("gfs/item.json", document)
                self.assertRefuses(self.make("prune-r2", MODEL="gfs", KEEP="1"), "refusing to prune")
                self.assertEqual(self.remaining(), list(self.RUNS))

    def test_refuses_without_a_pointer(self) -> None:
        for broken in ([], ["latest.json"]):
            with self.subTest(broken=broken):
                self.broken = broken
                if not broken:
                    (self.bucket / PREFIX / "latest.json").unlink()
                self.assertRefuses(self.make("prune-r2", MODEL="gfs", KEEP="1"), "refusing to prune")
                self.assertEqual(self.remaining(), list(self.RUNS))

    def test_a_dry_run_without_a_pointer_has_nothing_to_prune(self) -> None:
        (self.bucket / PREFIX / "latest.json").unlink()
        output = self.assertPasses(self.make("prune-r2", MODEL="gfs", KEEP="1", DRY_RUN="--dryrun"))
        self.assertIn("nothing to prune", output)

    def test_refuses_when_the_bucket_cannot_be_listed(self) -> None:
        self.broken = [""]
        self.assertRefuses(self.make("prune-r2", MODEL="gfs", KEEP="1"), "listing the bucket failed")
        self.assertEqual(self.remaining(), list(self.RUNS))


class PruneRoundsTests(RecipeCase):
    """`prune-r2-rounds ROUNDS_KEEP=2` on a rolling window: the newest two
    rounds of the live run stay, and so does any round the Item names."""

    RUN = "2026120307"
    ROUNDS = ("1029", "1034", "1039", "1044")

    def setUp(self) -> None:
        super().setUp()
        self.put("latest-mrms.json", _pointer(self.manifest("1044"), self.RUN, "7d9827d4"))
        for round_name in self.ROUNDS:
            self.put(self.manifest(round_name), "{}")
            self.put(f"mrms.{self.RUN}/{round_name}/bundles.zarr/zarr.json", "{}")

    def manifest(self, round_name: str) -> str:
        return f"mrms.{self.RUN}/{round_name}/manifest.json"

    def remaining(self) -> list[str]:
        return [r for r in self.ROUNDS if any((self.bucket / PREFIX / f"mrms.{self.RUN}" / r).rglob("*.json"))]

    def prune(self, **variables: str) -> subprocess.CompletedProcess[str]:
        return self.make("prune-r2-rounds", MODEL="mrms", ROUNDS_KEEP="2", **variables)

    def test_an_item_naming_the_live_round_keeps_the_newest_two(self) -> None:
        self.put("mrms/item.json", _item("mrms", self.manifest("1044"), self.RUN, "7d9827d4"))
        self.assertPasses(self.prune())
        self.assertEqual(self.remaining(), ["1039", "1044"])

    def test_keeps_the_round_the_item_names(self) -> None:
        self.put("mrms/item.json", _item("mrms", self.manifest("1029"), self.RUN, "aaaaaaaa"))
        output = self.assertPasses(self.prune())
        self.assertIn("kept too", output)
        self.assertEqual(self.remaining(), ["1029", "1039", "1044"])

    def test_without_an_item_keeps_the_newest_two(self) -> None:
        self.assertPasses(self.prune())
        self.assertEqual(self.remaining(), ["1039", "1044"])

    def test_a_dry_run_deletes_nothing(self) -> None:
        output = self.assertPasses(self.prune(DRY_RUN="--dryrun"))
        self.assertIn(f"(dryrun) delete: s3://dataset/xue/mrms.{self.RUN}/1029/manifest.json", output)
        self.assertEqual(self.remaining(), list(self.ROUNDS))

    def test_refuses_when_the_item_cannot_be_read(self) -> None:
        self.put("mrms/item.json", _item("mrms", self.manifest("1029"), self.RUN, "aaaaaaaa"))
        self.broken = ["mrms/item.json"]
        self.assertRefuses(self.prune(), "refusing to prune")
        self.assertEqual(self.remaining(), list(self.ROUNDS))

    def test_deletes_in_one_quiet_batch(self) -> None:
        self.assertPasses(self.prune())
        batches = [line for line in self.log.read_text().splitlines() if line.startswith("s3api delete-objects")]
        self.assertEqual(len(batches), 2)
        self.assertNotIn(" rm s3://", self.log.read_text())

    def test_a_refused_batch_falls_back_to_a_recursive_remove(self) -> None:
        self.refuse_batch = True
        output = self.assertPasses(self.prune())
        self.assertIn("was refused; removing it with a listing", output)
        self.assertEqual(self.remaining(), ["1039", "1044"])

    def test_refuses_without_a_pointer(self) -> None:
        (self.bucket / PREFIX / "latest-mrms.json").unlink()
        self.assertRefuses(self.prune(), "no live pointer for mrms, refusing to prune")
        self.assertEqual(self.remaining(), list(self.ROUNDS))

    def test_refuses_when_the_run_cannot_be_listed(self) -> None:
        self.broken = [f"mrms.{self.RUN}/"]
        self.assertRefuses(self.prune(), f"listing mrms.{self.RUN} failed")
        self.assertEqual(self.remaining(), list(self.ROUNDS))

    def test_an_item_on_the_previous_run_keeps_that_run_through_both_prunes(self) -> None:
        # The pointer moved to the next hour's run; the Item still names the
        # last round of the one before. prune-r2-rounds lists only the live
        # run, so prune-r2 is what must keep the previous run directory.
        self.put("mrms.2026120306/2359/manifest.json", "{}")
        self.put("mrms.2026120305/2359/manifest.json", "{}")
        self.put("mrms/item.json", _item("mrms", "mrms.2026120306/2359/manifest.json", "2026120306", "aaaaaaaa"))
        self.assertPasses(self.prune())
        output = self.assertPasses(self.make("prune-r2", MODEL="mrms", KEEP="1"))
        self.assertIn("the live Item names run 2026120306, kept too", output)
        self.assertTrue(self.exists("mrms.2026120306/2359/manifest.json"))
        self.assertFalse(self.exists("mrms.2026120305"))
        self.assertEqual(self.remaining(), ["1039", "1044"])


class PruneSegmentsTests(RecipeCase):
    """`prune-r2-segments`: a segment no remaining round names goes, and
    nothing goes unless every round's manifest was read and parsed."""

    RUN = "himawari.2026120300"
    SEGMENTS = ("a", "b", "c")

    def setUp(self) -> None:
        super().setUp()
        # Round 0000 names segment a and round 0010 segment b; c is left over.
        for round_name, segment in (("0000", "a"), ("0010", "b")):
            descriptor = {"path": f"../../himawari.segments/202612030000/{segment}/bundles.zarr"}
            self.put(self.manifest(round_name), {"bundles": [{"zarr": {"segments": [descriptor]}}]})
        for segment in self.SEGMENTS:
            self.put(f"himawari.segments/202612030000/{segment}/bundles.zarr/zarr.json", "{}")

    def manifest(self, round_name: str) -> str:
        return f"{self.RUN}/{round_name}/manifest.json"

    def remaining(self) -> list[str]:
        return [s for s in self.SEGMENTS if self.exists(f"himawari.segments/202612030000/{s}")]

    def reads(self, round_name: str) -> int:
        source = f"s3://{BUCKET}/{PREFIX}/{self.manifest(round_name)}"
        return sum(f" cp {source} " in line for line in self.log.read_text().splitlines())

    def prune(self) -> subprocess.CompletedProcess[str]:
        return self.make("prune-r2-segments", MODEL="himawari")

    def test_refuses_when_a_manifest_cannot_be_read(self) -> None:
        for state in ("unreachable", "missing"):
            with self.subTest(manifest=state):
                self.log.write_text("")
                if state == "unreachable":
                    self.broken = [self.manifest("0010")]
                else:
                    self.broken = []
                    (self.bucket / PREFIX / self.manifest("0010")).unlink()
                self.assertRefuses(self.prune(), f"reading {self.RUN}/0010/manifest.json failed, refusing to prune")
                self.assertEqual(self.reads("0010"), 3)
                self.assertEqual(self.remaining(), list(self.SEGMENTS))

    def test_refuses_when_a_manifest_cannot_be_parsed(self) -> None:
        self.put(self.manifest("0010"), "{")
        self.assertRefuses(self.prune(), "reading segment references failed, refusing to prune")
        self.assertEqual(self.remaining(), list(self.SEGMENTS))

    def test_retries_a_failed_read_and_deletes_only_the_segment_no_round_names(self) -> None:
        self.flaky = [self.manifest("0010")]
        output = self.assertPasses(self.prune())
        self.assertIn("attempt 1 failed", output)
        self.assertEqual(self.reads("0010"), 2)
        self.assertEqual(self.remaining(), ["a", "b"])


if __name__ == "__main__":
    unittest.main()
