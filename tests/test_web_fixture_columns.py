"""The web fixture's column store is planned by the rule a build plans one
by: the e2e case that reads a pin's series out of ``columns.zarr`` compares
it with the pin read from the bundle's own store, which is the series store
wherever the run ships one. With the series codebooks switched on (patched
in, as the series stores' own tests do), a member the series store widens
must be cut from that series store, or the two reads are of different codes;
with them off, every member is the map store's, as before."""

from __future__ import annotations

import unittest
from typing import Any
from unittest import mock

from tests import prepare_web_fixture as fixture
from xuebuild import quantize, zarrstore
from xuebuild.binconvert import series_widened_ids
from xuebuild.sources import source_spec


def _bundles() -> list[dict[str, Any]]:
    """The manifest entries ``_export_columns`` is handed: every store bundle
    names the shared store, every series bundle its series store."""
    return [
        {
            "variable": bundle_id,
            "zarr": {"path": zarrstore.shared_store_name()},
            **({"series": {"path": f"{bundle_id}.series.zarr"}} if bundle_id in fixture.FIXTURE_SERIES_BUNDLES else {}),
        }
        for bundle_id in fixture.FIXTURE_ZARR_BUNDLES
    ]


def _stores(plan: dict[str, Any]) -> dict[str, str]:
    return {member["variable"]: member["store"] for array in plan["arrays"] for member in array["members"]}


class WebFixtureColumnsPlanTests(unittest.TestCase):
    def test_off_every_member_is_the_map_stores(self) -> None:
        with mock.patch.dict(quantize.SERIES_CODEBOOKS, {}, clear=True):
            stores = _stores(fixture._columns_plan(_bundles()))
        self.assertEqual(set(stores), {"tmp2m", "prate", "ugrd10m", "vgrd10m"})
        self.assertEqual(set(stores.values()), {zarrstore.shared_store_name()})

    def test_on_a_widened_member_is_its_series_stores(self) -> None:
        with mock.patch.dict(quantize.SERIES_CODEBOOKS, quantize.SERIES_CODEBOOK_TABLE):
            widened = set(series_widened_ids(source_spec("gfs"), fixture.FIXTURE_SERIES_BUNDLES))
            plan = fixture._columns_plan(_bundles())
        self.assertTrue(widened)
        bundle_of = {member["variable"]: member["bundle"] for array in plan["arrays"] for member in array["members"]}
        for variable_id, store in _stores(plan).items():
            expected = (
                f"{bundle_of[variable_id]}.series.zarr" if variable_id in widened else zarrstore.shared_store_name()
            )
            self.assertEqual(store, expected, variable_id)


if __name__ == "__main__":
    unittest.main()
