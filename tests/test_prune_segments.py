"""Exercise the segment prune recipe against a local stand-in for S3."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUN = "himawari.2026120300"

# Two listed rounds, one segment unique to each, and a third segment left over.
S3 = """\
set -eu
key=${2#s3://test/xue/}
case "$1:$key" in
    ls:) printf ' PRE %s/\n' "$run" himawari.segments ;;
    ls:"$run"/) printf ' PRE %s/\n' 0000 0010 ;;
    ls:himawari.segments/)
        for segment in a b c; do
            echo "2026-12-03 00:00:00 123 xue/himawari.segments/202612030000/$segment/bundles.zarr/zarr.json"
        done ;;
    cp:"$run"/*/manifest.json)
        round=$(basename "$(dirname "$key")")
        if [ "$round" = 0010 ] && [ -f "$fixture/fail-once" ]; then
            mv "$fixture/fail-once" "$fixture/retried"
            exit 1
        fi
        cp "$fixture/$round.json" "$3" ;;
    rm:*) echo "$key" >> "$fixture/deletions" ;;
    *) exit 2 ;;
esac
"""


class PruneSegmentsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fixture = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.fixture / "s3.sh").write_text(S3)
        (self.fixture / "deletions").touch()
        sleep = self.fixture / "sleep"
        sleep.write_text("#!/bin/sh\nexit 0\n")
        sleep.chmod(0o755)
        for round_id, segment in [("0000", "a"), ("0010", "b")]:
            descriptor = {"path": f"../../himawari.segments/202612030000/{segment}/bundles.zarr"}
            manifest = {"bundles": [{"zarr": {"segments": [descriptor]}}]}
            (self.fixture / f"{round_id}.json").write_text(json.dumps(manifest))

    def prune(self) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                "make",
                "-s",
                "prune-r2-segments",
                "MODEL=himawari",
                "R2_ROOT=s3://test/xue",
                "R2_PREFIX=xue",
                f"S3=sh {self.fixture}/s3.sh",
                f"PYTHON={sys.executable}",
            ],
            cwd=ROOT,
            env={
                **os.environ,
                "fixture": str(self.fixture),
                "run": RUN,
                "PATH": f"{self.fixture}:{os.environ['PATH']}",
            },
            capture_output=True,
            text=True,
        )

    def test_refuses_to_prune_after_a_failed_manifest_download(self) -> None:
        (self.fixture / "0010.json").unlink()
        result = self.prune()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(f"{RUN}/0010/manifest.json", result.stderr)
        self.assertEqual((self.fixture / "deletions").read_text(), "")

    def test_refuses_to_prune_after_a_manifest_parse_error(self) -> None:
        (self.fixture / "0010.json").write_text("{")
        result = self.prune()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.fixture / "deletions").read_text(), "")

    def test_retries_a_download_and_deletes_only_the_unreferenced_segment(self) -> None:
        (self.fixture / "fail-once").touch()
        result = self.prune()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.fixture / "retried").exists())
        self.assertEqual((self.fixture / "deletions").read_text().splitlines(), ["himawari.segments/202612030000/c/"])
