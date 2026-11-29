"""THIRD-PARTY-NOTICES.md's data table agrees with xuebuild/stac_prose.json.

The STAC prose is the one structured record of every source's licence; the
notices file summarises it. This holds the summary to the same ids and the
same `license` values, so adding a source or changing its terms in one
place and not the other fails here.
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTICES = ROOT / "THIRD-PARTY-NOTICES.md"
PROSE = ROOT / "xuebuild" / "stac_prose.json"


def table_rows() -> dict[str, str]:
    """Id -> `license` cell of the `## Data sources` table."""
    text = NOTICES.read_text(encoding="utf-8")
    section = text.split("\n## Data sources", 1)[1].split("\n## ", 1)[0].split("\n### ", 1)[0]
    rows: dict[str, str] = {}
    for line in section.splitlines():
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) != 4 or not cells[0].startswith("`"):
            continue
        ident = cells[0].strip("`")
        if ident in rows:
            raise AssertionError(f"{ident} is listed twice")
        rows[ident] = cells[3].strip("`")
    return rows


def prose_licences() -> dict[str, str]:
    prose = json.loads(PROSE.read_text(encoding="utf-8"))
    return {
        ident: entry["license"]
        for section in ("sources", "pointProducts")
        for ident, entry in prose[section].items()
    }


class NoticesTableCase(unittest.TestCase):
    def test_same_ids(self) -> None:
        self.assertEqual(sorted(table_rows()), sorted(prose_licences()))

    def test_same_licences(self) -> None:
        rows = table_rows()
        for ident, licence in prose_licences().items():
            with self.subTest(ident):
                self.assertEqual(rows.get(ident), licence)


if __name__ == "__main__":
    unittest.main()
