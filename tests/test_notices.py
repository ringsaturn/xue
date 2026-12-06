"""The source lists outside the STAC prose agree with xuebuild/stac_prose.json.

The STAC prose is the one structured record of every source's licence.
THIRD-PARTY-NOTICES.md summarises it in a table, and the viewer's JSON-LD
names every source under the dataset's `isBasedOn` (one `identifier` per
source id). This holds both to the same ids, and the table to the same
`license` values, so adding a source or changing its terms in one place
and not the others fails here.
"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NOTICES = ROOT / "THIRD-PARTY-NOTICES.md"
PROSE = ROOT / "xuebuild" / "stac_prose.json"
INDEX = ROOT / "web" / "index.html"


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
        ident: entry["license"] for section in ("sources", "pointProducts") for ident, entry in prose[section].items()
    }


def json_ld_ids() -> list[str]:
    """Every `identifier` under the `#data` Dataset's `isBasedOn`."""
    text = INDEX.read_text(encoding="utf-8")
    found = re.search(r'<script type="application/ld\+json">(.*?)</script>', text, re.S)
    assert found, "web/index.html has no JSON-LD block"
    document = json.loads(found.group(1))
    nodes = document.get("@graph", [document])
    (dataset,) = [node for node in nodes if str(node.get("@id", "")).endswith("#data")]
    ids: list[str] = []
    for work in dataset["isBasedOn"]:
        identifier = work.get("identifier")
        assert identifier, f"{work.get('name')} has no identifier"
        ids.extend(identifier if isinstance(identifier, list) else [identifier])
    return ids


class NoticesTableCase(unittest.TestCase):
    def test_same_ids(self) -> None:
        self.assertEqual(sorted(table_rows()), sorted(prose_licences()))

    def test_same_licences(self) -> None:
        rows = table_rows()
        for ident, licence in prose_licences().items():
            with self.subTest(ident):
                self.assertEqual(rows.get(ident), licence)


class JsonLdCase(unittest.TestCase):
    def test_every_source_once(self) -> None:
        ids = json_ld_ids()
        self.assertEqual(len(ids), len(set(ids)), "an id is named twice")
        # A paused source (its prose says "paused": true) is off the viewer,
        # so the page's data sources leave it out.
        prose = json.loads(PROSE.read_text(encoding="utf-8"))
        paused = {ident for ident, entry in prose["sources"].items() if entry.get("paused")}
        self.assertEqual(paused, {"ifshres"})
        self.assertEqual(sorted(ids), sorted(set(prose_licences()) - paused))


if __name__ == "__main__":
    unittest.main()
