"""The STAC catalog derived beside the manifests (`xuebuild.stac`).

Every document is a pure function of a manifest, a catalog row and the
source registry, so these build the documents from synthetic manifests and
hold them to the shapes `docs/stac.md` promises: the asset per artifact, the
crc32 as a multihash, the grid read off the poster, the links climbing back
to the root, the pointer mirrored as a Collection. When pystac is installed
the documents are also round-tripped through it (no network: the published
schemas are not fetched here).
"""

from __future__ import annotations

import json
import re
import shutil
import tempfile
import unittest
from datetime import UTC, datetime
from pathlib import Path

from tests import jsonschemas
from tests._support import FIXTURES, TempRoot
from xuebuild import stac, stacindex
from xuebuild.airport import climateschema as airport_climate_schema
from xuebuild.airport import schema as airport_schema
from xuebuild.alerts import schema as alerts_schema
from xuebuild.aq import schema as aq_schema
from xuebuild.errors import XueError
from xuebuild.fire import schema as fire_schema
from xuebuild.manifest import build_bin_manifest
from xuebuild.nexrad import schema as nexrad_schema
from xuebuild.pointproduct import crc32_hex, encode_json
from xuebuild.showcase import TIMELINES
from xuebuild.sounding import schema as sounding_schema
from xuebuild.sources import SOURCES, source_spec
from xuebuild.synop import schema as synop_schema
from xuebuild.tc import schema as tc_schema

try:
    import pystac
except ImportError:  # pragma: no cover - optional
    pystac = None


def _metadata(
    *, grid: dict, unit_seconds: int = 3600, first: int = 0, count: int = 7, step: int | None = 1, offsets=None
) -> str:
    time: dict = {"unitSeconds": unit_seconds, "firstFrameOffset": first, "frameCount": count}
    if offsets is not None:
        time["frameOffsets"] = list(offsets)
    else:
        time["frameStep"] = step
    return json.dumps(
        {
            "schemaVersion": 3,
            "model": "GFS",
            "product": "pgrb2.0p25",
            "runTime": "2026-08-14T06:00:00Z",
            "profile": "balanced",
            "time": time,
            "grid": {
                "layout": "row-major",
                "rowOrder": "north-to-south",
                "columnOrder": "west-to-east",
                **grid,
            },
            "variables": [],
        }
    )


GLOBAL_POSTER_GRID = {
    "width": 720,
    "height": 361,
    "firstLongitude": -180.0,
    "firstLatitude": 90.0,
    "longitudeStep": 0.5,
    "latitudeStep": -0.5,
    "wrapLongitude": True,
}
REGIONAL_POSTER_GRID = {
    "width": 1221,
    "height": 526,
    "firstLongitude": -134.1,
    "firstLatitude": 52.62,
    "longitudeStep": 0.06,
    "latitudeStep": -0.06,
    "wrapLongitude": False,
}


LAMBERT_GRID = {
    "width": 1799,
    "height": 1059,
    "layout": "row-major",
    "rowOrder": "north-to-south",
    "columnOrder": "west-to-east",
    "wrapLongitude": False,
    "projection": {
        "kind": "lambert-conformal",
        "radius": 6371229.0,
        "standardParallel1": 38.5,
        "standardParallel2": 38.5,
        "latitudeOfOrigin": 38.5,
        "centralMeridian": -97.5,
        "x0": -2697520.143,
        "y0": 1586693.847,
        "dx": 3000.0,
        "dy": -3000.0,
    },
}


def _poster(variable: str, metadata: str) -> dict:
    return {
        "path": f"{variable}.poster.bin",
        "width": 720,
        "height": 361,
        "byteLength": 85_848,
        "crc32": "afe3b694",
        "metadataJson": metadata,
    }


def _store_entry(variable: str, *, poster: dict | None = None) -> dict:
    entry: dict = {
        "variable": variable,
        "zarr": {"path": f"{variable}.zarr", "byteLength": 12_347_075, "crc32": "760cef95"},
        "variants": [
            {
                "width": 720,
                "height": 361,
                "bandwidth": 7_510_029,
                "zarr": {"path": f"{variable}.half.zarr", "byteLength": 4_000_000, "crc32": "0d3a2e6b"},
            }
        ],
    }
    if poster is not None:
        entry["poster"] = poster
    return entry


def _container_entry(variable: str) -> dict:
    return {"variable": variable, "path": f"{variable}.xue", "byteLength": 10, "crc32": "0badf00d"}


def _manifest(bundles: list[dict], *, model: str = "gfs", hours: int = 240) -> dict:
    source = source_spec(model)
    return build_bin_manifest(
        datetime(2026, 8, 14, 6, tzinfo=UTC),
        bundles=bundles,
        expected_hours=hours,
        model=source.manifest_model,
        product=source.product,
        require_core_variables=False,
    )


def _gfs_manifest() -> dict:
    poster = _poster("tmp2m", _metadata(grid=GLOBAL_POSTER_GRID, count=161, offsets=[*range(121), *range(123, 241, 3)]))
    both = {**_store_entry("prate"), "path": "prate.xue", "byteLength": 20, "crc32": "0badf00d"}
    manifest = _manifest(
        [_store_entry("tmp2m", poster=poster), both, _container_entry("wind10m"), _container_entry("mystery")]
    )
    # The retired H.264 companion, as a run published with it carries it: no
    # builder writes the block any more, so it is added to the built manifest.
    manifest["bundles"][1]["video"] = {
        "streamPath": "prate.h264",
        "indexPath": "prate.h264.index.json",
        "byteLength": 26_638_477,
        "crc32": "bf0e3d46",
        "codec": "avc1.f40028",
        "width": 1440,
        "height": 721,
        "gop": 6,
        "frameCount": 160,
        "metadataJson": _metadata(
            grid={**GLOBAL_POSTER_GRID, "width": 1440, "height": 721, "longitudeStep": 0.25, "latitudeStep": -0.25},
            count=160,
            offsets=[*range(1, 121), *range(123, 241, 3)],
        ),
    }
    return manifest


class RunItemTests(unittest.TestCase):
    source = source_spec("gfs")

    def setUp(self) -> None:
        self.manifest = _gfs_manifest()
        self.item = stac.run_item(
            self.manifest, "dbf3a790", source=self.source, manifest_relative_path="gfs.2026081406/manifest.json"
        )

    def test_the_item_is_the_run(self) -> None:
        self.assertEqual(self.item["id"], "gfs.2026081406")
        self.assertEqual(self.item["collection"], "gfs")
        self.assertEqual(self.item["stac_version"], stac.STAC_VERSION)
        properties = self.item["properties"]
        # The pointer's run id, so no reader parses the Item id for it.
        self.assertEqual(properties["xue:run"], "2026081406")
        self.assertEqual(properties["forecast:reference_datetime"], "2026-08-14T06:00:00Z")
        self.assertEqual(properties["forecast:horizon"], "PT240H")
        self.assertIs(properties["forecast:perturbed"], False)
        # The union of every axis the metadata carries: the analysis from the
        # poster, the rate's first step from the video, f240 from both.
        self.assertEqual(properties["start_datetime"], "2026-08-14T06:00:00Z")
        self.assertEqual(properties["end_datetime"], "2026-08-24T06:00:00Z")
        self.assertEqual(properties["datetime"], properties["start_datetime"])
        self.assertEqual(properties["xue:frameCount"], 161)
        self.assertIsNone(properties["cube:dimensions"]["time"]["step"])

    def test_the_grid_is_read_off_the_video_first(self) -> None:
        # The video's metadata carries the full grid; a poster's is decimated.
        dimensions = self.item["properties"]["cube:dimensions"]
        self.assertEqual(self.item["bbox"], [-180.0, -90.0, 180.0, 90.0])
        self.assertEqual(dimensions["x"]["step"], 0.25)
        self.assertEqual(dimensions["y"]["extent"], [-90.0, 90.0])
        self.assertEqual(self.item["geometry"]["type"], "Polygon")

    def test_a_poster_grid_is_halved_back(self) -> None:
        poster = _poster("tmp2m", _metadata(grid=REGIONAL_POSTER_GRID, count=19))
        item = stac.run_item(
            _manifest([_store_entry("tmp2m", poster=poster)], model="hrrr", hours=18),
            "0badf00d",
            source=source_spec("hrrr"),
            manifest_relative_path="hrrr.2026081406/manifest.json",
        )
        dimensions = item["properties"]["cube:dimensions"]
        self.assertEqual(item["bbox"], [-134.1, 21.12, -60.9, 52.62])
        self.assertAlmostEqual(dimensions["x"]["step"], 0.03)
        self.assertEqual(dimensions["time"]["step"], "PT1H")
        self.assertEqual(item["properties"]["forecast:horizon"], "PT18H")

    def test_the_bundle_grid_is_authoritative(self) -> None:
        # A poster's metadata grid is decimated; the entry's own `grid` is the
        # full one and wins, and the Item states it verbatim as `xue:grid`.
        poster = _poster("tmp2m", _metadata(grid=GLOBAL_POSTER_GRID, count=7))
        entry = _store_entry("tmp2m", poster=poster)
        entry["grid"] = {
            "width": 1440,
            "height": 721,
            "firstLongitude": -180.0,
            "firstLatitude": 90.0,
            "longitudeStep": 0.25,
            "latitudeStep": -0.25,
            "wrapLongitude": True,
        }
        item = stac.run_item(
            _manifest([entry], model="gfs", hours=6),
            "0badf00d",
            source=self.source,
            manifest_relative_path="gfs.2026081406/manifest.json",
        )
        properties = item["properties"]
        self.assertEqual(
            properties["xue:grid"],
            {
                "width": 1440,
                "height": 721,
                "firstLongitude": -180.0,
                "firstLatitude": 90.0,
                "longitudeStep": 0.25,
                "latitudeStep": -0.25,
                "wrapLongitude": True,
            },
        )
        self.assertEqual(item["bbox"], [-180.0, -90.0, 180.0, 90.0])
        self.assertEqual(properties["cube:dimensions"]["x"]["step"], 0.25)

    def test_a_projected_grid_is_stated_as_it_is(self) -> None:
        entry = _store_entry("tmp2m")
        entry["grid"] = LAMBERT_GRID
        item = stac.run_item(
            _manifest([entry], model="hrrr", hours=18),
            "0badf00d",
            source=source_spec("hrrr"),
            manifest_relative_path="hrrr.2026110500/manifest.json",
        )
        properties = item["properties"]
        self.assertEqual(
            properties["xue:grid"],
            {"width": 1799, "height": 1059, "wrapLongitude": False, "projection": LAMBERT_GRID["projection"]},
        )
        # The footprint's extremes, over the cell centers.
        self.assertEqual(item["bbox"], [-134.09548, 21.138123, -60.917193, 52.615653])
        self.assertEqual(item["geometry"]["type"], "Polygon")
        dimensions = properties["cube:dimensions"]
        self.assertEqual(dimensions["x"]["extent"], [-2697520.143, -2697520.143 + 1798 * 3000.0])
        self.assertEqual(dimensions["y"]["extent"], [1586693.847 + 1058 * -3000.0, 1586693.847])
        self.assertEqual((dimensions["x"]["step"], dimensions["y"]["step"]), (3000.0, 3000.0))
        self.assertIn("Lambert Conic Conformal", dimensions["x"]["reference_system"])
        self.assertIn(stac.PROJECTION_EXTENSION, item["stac_extensions"])
        self.assertIsNone(properties["proj:code"])
        self.assertEqual(properties["proj:shape"], [1059, 1799])
        self.assertEqual(properties["proj:transform"], [3000.0, 0.0, -2699020.143, 0.0, -3000.0, 1588193.847])
        self.assertEqual(properties["proj:wkt2"], dimensions["x"]["reference_system"])
        self.assertEqual(properties["cube:variables"]["tmp2m"]["dimensions"], ["time", "y", "x"])

    def test_a_projected_posters_grid_is_halved_back(self) -> None:
        half = {**LAMBERT_GRID, "width": 900, "height": 530}
        half["projection"] = {**LAMBERT_GRID["projection"], "dx": 6000.0, "dy": -6000.0}
        poster = _poster("tmp2m", _metadata(grid=half, count=19))
        item = stac.run_item(
            _manifest([_store_entry("tmp2m", poster=poster)], model="hrrr", hours=18),
            "0badf00d",
            source=source_spec("hrrr"),
            manifest_relative_path="hrrr.2026110500/manifest.json",
        )
        self.assertEqual(item["properties"]["cube:dimensions"]["x"]["step"], 3000.0)
        self.assertEqual(item["bbox"][0], -134.09548)

    def test_a_regular_item_names_no_projection(self) -> None:
        self.assertNotIn(stac.PROJECTION_EXTENSION, self.item["stac_extensions"])
        self.assertNotIn("proj:wkt2", self.item["properties"])

    def test_assets_are_one_per_artifact(self) -> None:
        assets = self.item["assets"]
        self.assertEqual(assets["manifest"]["href"], "manifest.json?v=dbf3a790")
        self.assertEqual(assets["manifest"]["roles"], ["metadata"])
        store = assets["tmp2m"]
        self.assertEqual(store["href"], "tmp2m.zarr")
        self.assertEqual(store["type"], stac.ZARR_MEDIA_TYPE)
        self.assertEqual(store["xue:crc32"], "760cef95")
        self.assertEqual(store["file:size"], 12_347_075)
        self.assertNotIn("file:checksum", store, "a store is many objects; its crc32 is its root document's")
        self.assertEqual(assets["tmp2m-half"]["href"], "tmp2m.half.zarr")
        self.assertEqual(assets["tmp2m-half"]["xue:tier"], "half")
        self.assertEqual(assets["tmp2m-half"]["xue:grid"], {"width": 720, "height": 361})
        self.assertEqual(assets["tmp2m-poster"]["roles"], ["overview"])
        # A container beside a store is its own asset, not an alternate of it.
        self.assertEqual(assets["prate"]["type"], stac.ZARR_MEDIA_TYPE)
        self.assertEqual(assets["prate-xue"]["href"], "prate.xue")
        self.assertEqual(assets["prate-xue"]["file:checksum"], "b202040badf00d")
        self.assertEqual(assets["prate-video"]["type"], stac.VIDEO_MEDIA_TYPE)
        self.assertEqual(assets["prate-video"]["xue:codec"], "avc1.f40028")
        self.assertEqual(assets["prate-video-index"]["href"], "prate.h264.index.json")
        # A container-only entry is the data asset under the bundle's key.
        self.assertEqual(assets["wind10m"]["xue:kind"], "container")
        self.assertEqual(assets["wind10m"]["file:checksum"], stac.CRC32_MULTIHASH_PREFIX + "0badf00d")
        self.assertNotIn("wind10m-xue", assets)

    def test_assets_carry_what_the_shell_reads(self) -> None:
        assets = self.item["assets"]
        self.assertEqual(self.item["properties"]["xue:bundles"], ["tmp2m", "prate", "wind10m", "mystery"])
        self.assertEqual(assets["tmp2m-half"]["xue:bandwidth"], 7_510_029)
        self.assertEqual(assets["prate-half"]["xue:bandwidth"], 7_510_029)
        self.assertNotIn("xue:bandwidth", assets["tmp2m"])
        # The poster's metadata, parsed, equal to what `metadataJson` parses to.
        self.assertEqual(
            assets["tmp2m-poster"]["xue:metadata"], json.loads(self.manifest["bundles"][0]["poster"]["metadataJson"])
        )
        # Every asset of a bundle names it, whatever its kind and path.
        for key, asset in assets.items():
            with self.subTest(asset=key):
                expected = None if key in ("manifest", "columns") else key.split("-")[0].split("@")[0]
                self.assertEqual(asset.get("xue:bundle"), expected)
        unnamed = json.loads(json.dumps(self.item))
        del unnamed["assets"]["prate-xue"]["xue:bundle"]
        with self.assertRaisesRegex(stac.StacError, "names no bundle"):
            stac.validate_item(unnamed)
        # No entry here has a `grid`, so no full-tier asset states one.
        self.assertNotIn("xue:bundleGrid", assets["tmp2m"])
        self.assertNotIn("xue:grid", assets["tmp2m"])

    def test_a_poster_carries_any_metadata_version_a_manifest_may(self) -> None:
        # A manifest's poster may hold metadata v1 or v2, which readers read
        # forever, so the Item rebuilt from it may too.
        item = json.loads((FIXTURES / "stac" / "gfs.item.json").read_text(encoding="utf-8"))
        poster = item["assets"]["tmp2m-poster"]
        for version in (1, 2):
            with self.subTest(version=version):
                poster["xue:metadata"] = {"schemaVersion": version}
                stac.validate_item(item)
                jsonschemas.check("stac-item", item)
        poster["xue:metadata"] = {"schemaVersion": 9}
        self.assertTrue(jsonschemas.errors("stac-item", item))

    def test_every_full_tier_asset_states_its_bundle_s_grid(self) -> None:
        grid = {**LAMBERT_GRID}
        entry = {**_store_entry("tmp2m"), "path": "tmp2m.xue", "byteLength": 20, "crc32": "0badf00d", "grid": grid}
        item = stac.run_item(
            _manifest([entry], model="hrrr", hours=18),
            "0badf00d",
            source=source_spec("hrrr"),
            manifest_relative_path="hrrr.2026110500/manifest.json",
        )
        assets = item["assets"]
        self.assertEqual(assets["tmp2m"]["xue:bundleGrid"], grid)
        self.assertEqual(assets["tmp2m-xue"]["xue:bundleGrid"], grid)
        self.assertNotIn("xue:grid", assets["tmp2m"], "xue:grid is a reduced tier's size")
        self.assertEqual(assets["tmp2m-half"]["xue:grid"], {"width": 720, "height": 361})
        self.assertNotIn("xue:bundleGrid", assets["tmp2m-half"])
        misplaced = json.loads(json.dumps(item))
        misplaced["assets"]["tmp2m-half"]["xue:bundleGrid"] = grid
        with self.assertRaisesRegex(stac.StacError, "bundleGrid"):
            stac.validate_item(misplaced)

    def test_a_reduced_tier_without_bandwidth_is_refused(self) -> None:
        item = json.loads(json.dumps(self.item))
        del item["assets"]["tmp2m-half"]["xue:bandwidth"]
        with self.assertRaisesRegex(stac.StacError, "bandwidth"):
            stac.validate_item(item)
        item["assets"]["tmp2m"]["xue:bandwidth"] = 1
        with self.assertRaisesRegex(stac.StacError, "bandwidth"):
            stac.validate_item(item)

    def test_variables_are_the_arrays(self) -> None:
        variables = self.item["properties"]["cube:variables"]
        self.assertEqual(variables["tmp2m"]["unit"], "°C")
        self.assertEqual(variables["tmp2m"]["dimensions"], ["time", "y", "x"])
        self.assertNotIn("wind10m", variables, "a vector bundle is its two component arrays")
        self.assertEqual(variables["ugrd10m"]["xue:bundle"], "wind10m")
        self.assertEqual(variables["vgrd10m"]["unit"], "m/s")
        # A bundle the registry does not know is listed by name alone.
        self.assertEqual(variables["mystery"], {"dimensions": ["time", "y", "x"], "type": "data"})

    def test_links_climb_to_the_root(self) -> None:
        rels = {link["rel"]: link["href"] for link in self.item["links"]}
        self.assertEqual(rels["root"], "../catalog.json")
        self.assertEqual(rels["parent"], "../gfs/collection.json")
        self.assertEqual(rels["collection"], "../gfs/collection.json")
        round_item = stac.run_item(
            self.manifest, "dbf3a790", source=self.source, manifest_relative_path="gfs.2026081406/1455/manifest.json"
        )
        self.assertEqual(round_item["id"], "gfs.2026081406.1455")
        self.assertEqual(round_item["links"][0]["href"], "../../catalog.json")

    def test_a_manifest_without_metadata_has_no_geometry(self) -> None:
        item = stac.run_item(
            _manifest([_container_entry("tmp2m"), _container_entry("prate")]),
            "0badf00d",
            source=self.source,
            manifest_relative_path="gfs.2026081406/manifest.json",
        )
        self.assertIsNone(item["geometry"])
        self.assertNotIn("bbox", item)
        self.assertEqual(list(item["properties"]["cube:dimensions"]), ["time"])
        self.assertIsNone(item["properties"]["xue:frameCount"])
        # The declared span stands in for the axis.
        self.assertEqual(item["properties"]["end_datetime"], "2026-08-24T06:00:00Z")

    def test_an_observation_carries_no_forecast_fields(self) -> None:
        poster = _poster("cref", _metadata(grid=REGIONAL_POSTER_GRID, unit_seconds=120, count=117))
        item = stac.run_item(
            _manifest([_store_entry("cref", poster=poster)], model="mrms", hours=4),
            "0badf00d",
            source=source_spec("mrms"),
            manifest_relative_path="mrms.2026081406/1315/manifest.json",
        )
        self.assertNotIn(stac.FORECAST_EXTENSION, item["stac_extensions"])
        self.assertNotIn("forecast:reference_datetime", item["properties"])
        self.assertIs(item["properties"]["xue:observation"], True)
        # A round's run is its run directory's, as the pointer has it.
        self.assertEqual(item["properties"]["xue:run"], "2026081406")
        self.assertEqual(item["properties"]["cube:dimensions"]["time"]["step"], "PT2M")
        self.assertEqual(item["properties"]["end_datetime"], "2026-08-14T09:52:00Z")

    def test_the_manifest_must_be_a_run_manifest(self) -> None:
        with self.assertRaises(stac.StacError):
            stac.run_item(self.manifest, "dbf3a790", source=self.source, manifest_relative_path="manifest.json")

    def test_a_ladder_of_three_is_three_assets_named_by_tier(self) -> None:
        """A bundle's variants — half, quarter, eighth, as a satellite run
        published with an eighth carries them, in the manifest's
        ascending-factor order — are one asset each, keyed and
        tiered by the name read off the file's suffix, whether the tier
        ships its container, its store or both."""
        rungs = [("half", 1500, "ce1cd9ce"), ("quarter", 750, "8b5eb9d7"), ("eighth", 375, "56f4ea0b")]
        entry = {
            "variable": "ir104",
            "zarr": {"path": "ir104.zarr", "byteLength": 170_000_000, "crc32": "760cef95"},
            "variants": [
                {
                    "width": side,
                    "height": side,
                    "bandwidth": 1_000_000 * side,
                    "zarr": {"path": f"ir104.{tier}.zarr", "byteLength": 1000 * side, "crc32": crc32},
                }
                for tier, side, crc32 in rungs
            ],
        }
        entry["variants"][0]["zarr"]["path"] = "ir104.half.zarr"
        entry["variants"][1].update({"path": "ir104.quarter.xue", "byteLength": 750_000, "crc32": "0badf00d"})
        del entry["variants"][2]["zarr"]
        entry["variants"][2].update({"path": "ir104.eighth.xue", "byteLength": 375_000, "crc32": "0badf00d"})
        item = stac.run_item(
            _manifest([entry], model="himawari", hours=6),
            "0badf00d",
            source=source_spec("himawari"),
            manifest_relative_path="himawari.2026091703/manifest.json",
        )
        assets = item["assets"]
        self.assertEqual(
            [key for key in assets if key.startswith("ir104")],
            ["ir104", "ir104-half", "ir104-quarter", "ir104-quarter-xue", "ir104-eighth"],
        )
        self.assertEqual(assets["ir104"]["xue:tier"], "full")
        for tier, side, _crc32 in rungs:
            with self.subTest(tier=tier):
                asset = assets[f"ir104-{tier}"]
                self.assertEqual(asset["xue:tier"], tier)
                self.assertEqual(asset["roles"], ["data", "overview"])
                self.assertEqual(asset["xue:grid"], {"width": side, "height": side})
                self.assertEqual(asset["title"], f"{stac._bundle_title('ir104')} ({tier} resolution)")
        self.assertEqual(assets["ir104-half"]["href"], "ir104.half.zarr")
        self.assertEqual(assets["ir104-half"]["xue:crc32"], "ce1cd9ce")
        self.assertEqual(
            (assets["ir104-quarter"]["xue:kind"], assets["ir104-quarter-xue"]["xue:kind"]), ("store", "container")
        )
        self.assertEqual(assets["ir104-quarter-xue"]["xue:tier"], "quarter")
        self.assertEqual(assets["ir104-quarter-xue"]["xue:grid"], {"width": 750, "height": 750})
        self.assertEqual(
            (assets["ir104-eighth"]["href"], assets["ir104-eighth"]["xue:kind"]), ("ir104.eighth.xue", "container")
        )

    def test_a_variant_not_named_by_a_tier_is_the_writer_s_own_bug(self) -> None:
        from xuebuild.errors import ManifestError

        for path in ("tmp2m.third.zarr", "tmp2m.zarr", "tmp2m.half.xue.zarr", "tmp2m.HALF.zarr"):
            manifest = _gfs_manifest()
            manifest["bundles"][0]["variants"][0]["zarr"]["path"] = path
            with self.subTest(path=path), self.assertRaisesRegex(ManifestError, "resolution tier"):
                stac.run_item(
                    manifest, "dbf3a790", source=self.source, manifest_relative_path="gfs.2026081406/manifest.json"
                )


def _gfs_collection(run: str = "2026081406") -> dict:
    """The GFS Collection `source_collection` writes for `run` going live."""
    source = source_spec("gfs")
    item = stac.run_item(
        _gfs_manifest(), "dbf3a790", source=source, manifest_relative_path="gfs.2026081406/manifest.json"
    )
    collection = stac.source_collection(source, item, "gfs.2026081406/item.json")
    return json.loads(json.dumps(collection).replace("2026081406", run))


class CollectionRunsTests(unittest.TestCase):
    """`xue:runs`: the runs the bucket keeps beside the live one, carried from
    the Collection on the bucket into the one going up (docs/stac.md)."""

    def test_a_collection_without_the_field_lists_its_live_run(self) -> None:
        self.assertEqual(stac.collection_runs(_gfs_collection()), ["gfs.2026081406"])

    def test_a_rolling_round_lists_nothing(self) -> None:
        source = source_spec("gfs")
        item = stac.run_item(
            _gfs_manifest(), "dbf3a790", source=source, manifest_relative_path="gfs.2026081406/manifest.json"
        )
        round_collection = stac.source_collection(source, item, None)
        self.assertEqual(stac.collection_runs(round_collection), [])
        self.assertIs(stac.retain_runs(round_collection, _gfs_collection(), keep=2), round_collection)

    def test_a_new_run_goes_in_front_and_the_list_is_cut_to_keep(self) -> None:
        first = stac.retain_runs(_gfs_collection("2026120600"), None, keep=2)
        self.assertEqual(first["xue:runs"], ["gfs.2026120600"])
        second = stac.retain_runs(_gfs_collection("2026120606"), first, keep=2)
        self.assertEqual(second["xue:runs"], ["gfs.2026120606", "gfs.2026120600"])
        third = stac.retain_runs(_gfs_collection("2026120612"), second, keep=2)
        self.assertEqual(third["xue:runs"], ["gfs.2026120612", "gfs.2026120606"])
        wider = stac.retain_runs(_gfs_collection("2026120618"), third, keep=3)
        self.assertEqual(wider["xue:runs"], ["gfs.2026120618", "gfs.2026120612", "gfs.2026120606"])

    def test_an_earlier_run_is_linked_to_its_own_item_with_its_title(self) -> None:
        previous = _gfs_collection("2026120600")
        live_title = next(link["title"] for link in previous["links"] if link["href"] == "item.json")
        retained = stac.retain_runs(_gfs_collection("2026120606"), previous, keep=2)
        items = [link for link in retained["links"] if link["rel"] == "item"]
        self.assertEqual([link["href"] for link in items], ["item.json", "../gfs.2026120600/item.json"])
        self.assertEqual(items[1]["title"], live_title)
        self.assertEqual(items[1]["type"], "application/geo+json")
        # The title travels on as the run ages through the list.
        older = stac.retain_runs(_gfs_collection("2026120612"), retained, keep=3)
        titles = {link["href"]: link.get("title") for link in older["links"] if link["rel"] == "item"}
        self.assertEqual(titles["../gfs.2026120600/item.json"], live_title)
        # The live run's own copy stays the alternate, and nothing else moves.
        self.assertEqual(
            [link["href"] for link in older["links"] if link["rel"] == "alternate"], ["../gfs.2026120612/item.json"]
        )
        self.assertEqual(older["extent"], _gfs_collection("2026120612")["extent"])

    def test_publishing_the_live_run_again_keeps_the_list(self) -> None:
        listed = stac.retain_runs(
            _gfs_collection("2026120606"), stac.retain_runs(_gfs_collection("2026120600"), None, keep=2), keep=2
        )
        for keep in (1, 2, 5):
            with self.subTest(keep=keep):
                again = stac.retain_runs(_gfs_collection("2026120606"), listed, keep=keep)
                self.assertEqual(again["xue:runs"], ["gfs.2026120606", "gfs.2026120600"])

    def test_a_rollback_puts_the_older_run_in_front(self) -> None:
        listed = stac.retain_runs(
            _gfs_collection("2026120606"), stac.retain_runs(_gfs_collection("2026120600"), None, keep=2), keep=2
        )
        back = stac.retain_runs(_gfs_collection("2026120600"), listed, keep=2)
        self.assertEqual(back["xue:runs"], ["gfs.2026120600", "gfs.2026120606"])

    def test_a_retry_leaves_a_retained_collection_as_it_is(self) -> None:
        retained = stac.retain_runs(_gfs_collection("2026120606"), _gfs_collection("2026120600"), keep=2)
        self.assertEqual(stac.retain_runs(retained, _gfs_collection("2026120612"), keep=2), retained)

    def test_keep_must_be_positive_and_the_field_well_formed(self) -> None:
        with self.assertRaisesRegex(stac.StacError, "keep"):
            stac.retain_runs(_gfs_collection(), None, keep=0)
        live = "gfs.2026081406"
        for bad in (
            [],
            [""],
            live,
            [1],
            [live, "../../etc"],
            [live, "gfs.2026081406/item.json"],
            [live, live],
            ["gfs.2026081400", live],
        ):
            with self.subTest(runs=bad), self.assertRaisesRegex(XueError, "xue:runs"):
                stac.collection_runs({**_gfs_collection(), "xue:runs": bad})

    def test_the_command_rewrites_the_local_collection_and_prints_the_runs(self) -> None:
        from xuebuild import cli

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            local, previous = root / "collection.json", root / "previous.json"
            local.write_text(json.dumps(_gfs_collection("2026120606")))
            previous.write_text("")
            self.assertEqual(
                cli.main(["collection-runs", "--collection", str(local), "--previous", str(previous), "--keep", "2"]),
                0,
            )
            self.assertEqual(json.loads(local.read_text())["xue:runs"], ["gfs.2026120606"])
            previous.write_text(local.read_text())
            local.write_text(json.dumps(_gfs_collection("2026120612")))
            cli.main(["collection-runs", "--collection", str(local), "--previous", str(previous), "--keep", "2"])
            self.assertEqual(json.loads(local.read_text())["xue:runs"], ["gfs.2026120612", "gfs.2026120606"])
            self.assertEqual(cli.main(["collection-runs", "--collection", str(local), "--keep", "2"]), 2)
            previous.write_text("not json")
            self.assertEqual(
                cli.main(["collection-runs", "--collection", str(local), "--previous", str(previous), "--keep", "2"]),
                2,
            )


class CollectionAndCatalogTests(unittest.TestCase):
    def test_the_collection_mirrors_the_pointer(self) -> None:
        source = source_spec("gfs")
        item = stac.run_item(
            _gfs_manifest(), "dbf3a790", source=source, manifest_relative_path="gfs.2026081406/manifest.json"
        )
        collection = stac.source_collection(source, item, "gfs.2026081406/item.json")
        self.assertEqual(collection["id"], "gfs")
        self.assertEqual(collection["license"], "other")
        self.assertEqual(collection["extent"]["spatial"]["bbox"], [[-180.0, -90.0, 180.0, 90.0]])
        self.assertEqual(
            collection["extent"]["temporal"]["interval"], [["2026-08-14T06:00:00Z", "2026-08-24T06:00:00Z"]]
        )
        links = {link["rel"]: link["href"] for link in collection["links"]}
        # The live Item at the stable path beside the Collection, not the
        # run's own, which dies with the run.
        self.assertEqual(links["item"], "item.json")
        self.assertEqual(links["latest-version"], "item.json")
        self.assertEqual(links["alternate"], "../gfs.2026081406/item.json")
        self.assertEqual(links["xue:pointer"], "../latest.json")
        self.assertEqual(links["root"], "../catalog.json")
        self.assertIn("license", links)
        self.assertEqual(collection["summaries"]["forecast:reference_datetime"], ["2026-08-14T06:00:00Z"])

    def test_a_rolling_round_writes_no_item_of_its_own(self) -> None:
        source = source_spec("gfs")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest_path = root / "gfs.2026081406" / "1455" / "manifest.json"
            manifest_path.parent.mkdir(parents=True)
            manifest_path.write_text(json.dumps(_gfs_manifest()))
            written = stac.write_run_documents(root, source=source, manifest_path=manifest_path, run_item_copy=False)
            self.assertNotIn("item", written)
            self.assertFalse((manifest_path.parent / "item.json").exists())
            # The live Item still reaches into the round.
            live = json.loads((root / "gfs" / "item.json").read_text())
            self.assertEqual(live["assets"]["manifest"]["href"].split("?")[0], "../gfs.2026081406/1455/manifest.json")
            collection = json.loads((root / "gfs" / "collection.json").read_text())
            rels = [link["rel"] for link in collection["links"]]
            self.assertNotIn("alternate", rels)
            self.assertEqual(rels.count("item"), 1)

    def test_the_live_item_is_the_run_item_relocated(self) -> None:
        item = stac.run_item(
            _gfs_manifest(),
            "dbf3a790",
            source=source_spec("gfs"),
            manifest_relative_path="gfs.2026081406/manifest.json",
        )
        live = stac.relocate_item(item, from_dir="gfs.2026081406", to_dir="gfs")
        self.assertEqual(live["id"], item["id"])
        self.assertEqual(live["properties"], item["properties"])
        self.assertEqual(live["assets"]["tmp2m"]["href"], "../gfs.2026081406/tmp2m.zarr")
        self.assertEqual(live["assets"]["manifest"]["href"], "../gfs.2026081406/manifest.json?v=dbf3a790")
        links = {link["rel"]: link["href"] for link in live["links"]}
        self.assertEqual(
            links, {"root": "../catalog.json", "parent": "collection.json", "collection": "collection.json"}
        )
        # A round's Item is one directory deeper; the relocation climbs it.
        deep = stac.run_item(
            _gfs_manifest(),
            "dbf3a790",
            source=source_spec("gfs"),
            manifest_relative_path="gfs.2026081406/1455/manifest.json",
        )
        live = stac.relocate_item(deep, from_dir="gfs.2026081406/1455", to_dir="gfs")
        self.assertEqual(live["assets"]["tmp2m"]["href"], "../gfs.2026081406/1455/tmp2m.zarr")
        self.assertEqual(live["links"][0]["href"], "../catalog.json")
        # Everything else is untouched: the two documents differ only in hrefs.
        self.assertEqual(stac.relocate_item(live, from_dir="gfs", to_dir="gfs.2026081406/1455"), deep)

    def test_a_source_without_a_feed_has_no_collection(self) -> None:
        # The WOOF nest is the one registered source with no feed: it has
        # prose (its cases are Items of the showcase and cite its licence)
        # but no Collection and no child link off the root catalog. The
        # rule is also checked on a copy of the radar source with its
        # pointer taken off.
        import dataclasses

        item = stac.run_item(
            _gfs_manifest(),
            "dbf3a790",
            source=source_spec("gfs"),
            manifest_relative_path="gfs.2026081406/manifest.json",
        )
        woof = source_spec("woof")
        self.assertFalse(woof.live)
        self.assertTrue(stac._source_prose(woof)["title"])
        with self.assertRaises(stac.StacError):
            stac.source_collection(woof, item, "gfs.2026081406/item.json")
        self.assertNotIn("woof/collection.json", [link["href"] for link in stac.root_catalog()["links"]])
        source = dataclasses.replace(source_spec("cma"), latest_filename=None)
        with self.assertRaises(stac.StacError):
            stac.source_collection(source, item, "gfs.2026081406/item.json")

    def test_the_catalog_lists_every_live_source_and_the_showcase(self) -> None:
        catalog = stac.root_catalog()
        children = [link["href"] for link in catalog["links"] if link["rel"] == "child"]
        self.assertEqual(
            children,
            [f"{source.id}/collection.json" for source in SOURCES.values() if stac.catalogued(source)]
            + [f"{product}/collection.json" for product in stac.CATALOGUED_POINT_PRODUCTS]
            + ["showcase/collection.json"],
        )
        # A paused source keeps its feed in the registry but leaves the catalog.
        self.assertTrue(source_spec("ifshres").live)
        self.assertNotIn("ifshres/collection.json", children)
        self.assertIn("ecmwf/collection.json", children)
        self.assertEqual(stac.root_catalog(), catalog, "a pure function of the registry")

    def test_every_source_has_catalog_prose(self) -> None:
        self.assertEqual(set(stac._PROSE["sources"]), set(SOURCES), "no stale or missing entry in stac_prose.json")
        for source in SOURCES.values():
            with self.subTest(source=source.id):
                prose = stac._source_prose(source)
                self.assertTrue(prose["title"] and prose["description"] and prose["license"])
                if prose["license"] == "other":
                    # The CMA portal publishes no terms page; the WOOF run
                    # is a commissioned model run with no licence page of
                    # its own, published as showcase cases alone.
                    self.assertTrue(
                        any(link["rel"] == "license" for link in prose["links"]) or source.id in ("cma", "woof"),
                        "an `other` license needs a link",
                    )


def _case_row(**overrides: object) -> dict:
    """A ``showcase.json`` row of an MRMS case, as ``showcase.py`` writes one."""
    entry = {
        "id": "ida-2021",
        "title": {"en": "Hurricane Ida on radar", "zh": "艾达"},
        "summary": {"en": "Landfall.", "zh": "登陆。"},
        "modelId": "mrms",
        "model": source_spec("mrms").manifest_model,
        "product": source_spec("mrms").product,
        "run": "2021082912",
        "runTime": "2021-08-29T12:00:00Z",
        "forecastHours": 12,
        "bbox": [-95.0, 27.0, -85.0, 33.0],
        "dataBbox": [-95.01, 26.99, -84.99, 33.01],
        "grid": {"width": 501, "height": 301},
        "variables": ["cref"],
        "defaultVariable": "cref",
        "manifestPath": "showcase/ida-2021/manifest.json",
        "manifestCrc32": "0badf00d",
        "byteLength": 1,
        "eventTime": "2021-08-29T16:55:00Z",
        "tags": ["hurricane", "radar"],
        "credit": "NOAA MRMS",
    }
    entry.update(overrides)
    return entry


def _case_manifest(*bundles: dict) -> dict:
    source = source_spec("mrms")
    return build_bin_manifest(
        datetime(2021, 8, 29, 12, tzinfo=UTC),
        bundles=list(bundles) or [_container_entry("cref")],
        expected_hours=12,
        model=source.manifest_model,
        product=source.product,
        require_core_variables=False,
    )


class CaseItemTests(unittest.TestCase):
    def _entry(self, **overrides: object) -> dict:
        return _case_row(**overrides)

    def test_the_case_is_an_item_of_the_showcase(self) -> None:
        source = source_spec("mrms")
        poster = _poster(
            "cref",
            _metadata(
                grid={
                    **REGIONAL_POSTER_GRID,
                    "width": 251,
                    "height": 151,
                    "firstLongitude": -95.01,
                    "firstLatitude": 33.01,
                    "longitudeStep": 0.04,
                    "latitudeStep": -0.04,
                },
                unit_seconds=120,
                count=361,
            ),
        )
        manifest = build_bin_manifest(
            datetime(2021, 8, 29, 12, tzinfo=UTC),
            bundles=[_store_entry("cref", poster=poster)],
            expected_hours=12,
            model=source.manifest_model,
            product=source.product,
            require_core_variables=False,
        )
        item = stac.case_item(self._entry(), manifest, "0badf00d")
        self.assertEqual(item["id"], "ida-2021")
        self.assertEqual(item["collection"], "showcase")
        self.assertEqual(item["bbox"], [-95.01, 26.99, -84.99, 33.01])
        properties = item["properties"]
        self.assertEqual(properties["datetime"], "2021-08-29T16:55:00Z", "a case is found by its event")
        self.assertEqual(properties["start_datetime"], "2021-08-29T12:00:00Z")
        self.assertEqual(properties["end_datetime"], "2021-08-30T00:00:00Z")
        self.assertEqual(properties["title"], "Hurricane Ida on radar")
        self.assertEqual(properties["xue:title"]["zh"], "艾达")
        self.assertEqual(properties["xue:tags"], ["hurricane", "radar"])
        self.assertEqual(properties["license"], "other")
        self.assertEqual(properties["cube:dimensions"]["x"]["step"], 0.02)
        self.assertNotIn("forecast:reference_datetime", properties)
        self.assertEqual(item["links"][0]["href"], "../../catalog.json")
        self.assertEqual(item["assets"]["cref"]["href"], "cref.zarr")

    def test_the_row_s_display_fields_are_carried_verbatim(self) -> None:
        source = source_spec("mrms")
        manifest = build_bin_manifest(
            datetime(2021, 8, 29, 12, tzinfo=UTC),
            bundles=[_container_entry("cref")],
            expected_hours=12,
            model=source.manifest_model,
            product=source.product,
            require_core_variables=False,
        )
        blocks = {
            "timeZone": "America/Chicago",
            "timeline": "daily",
            "view": {"center": [-90.0, 29.5], "zoom": 6.5, "pitch": 40, "terrain": False},
            "markers": [
                {
                    "id": "port-fourchon",
                    "kind": "place",
                    "lon": -90.2,
                    "lat": 29.1,
                    "label": {"en": "Port Fourchon"},
                    "note": {"en": "Landfall."},
                    "sources": [{"title": "NHC", "url": "https://www.nhc.noaa.gov/"}],
                }
            ],
            "captions": [{"from": "2021-08-29T12:00:00Z", "to": "2021-08-29T18:00:00Z", "text": {"en": "Eye"}}],
            "parts": [{"case": "ida-2021", "label": {"en": "Radar"}}],
            "wind": {"case": "ida-2021-wind"},
            "imagery": {"layer": "viirs", "days": {}},
            "radar": {
                "window": "radar/index.json",
                "defaultSite": "LIX",
                "defaultProduct": "n0b",
                "byteLength": 9,
                "crc32": "0badf00d",
            },
            "fire": {"window": "fire/index.json", "byteLength": 9, "crc32": "0badf00d"},
            "river": {"index": "river/index.json", "byteLength": 9, "crc32": "0badf00d"},
            "context": {"file": "context/context.geojson", "credit": "OSM", "byteLength": 9, "crc32": "0badf00d"},
            "thumbnail": "thumbnail.0badf00d.webp",
        }
        entry = self._entry(**blocks)
        properties = stac.case_item(entry, manifest, "0badf00d")["properties"]
        for field in ("run", "dataBbox", "variables", "byteLength", *blocks):
            with self.subTest(field=field):
                self.assertEqual(properties[f"xue:{field}"], entry[field])
        # The row's other fields, under the names the Item already had.
        self.assertEqual(properties["xue:source"], entry["modelId"])
        self.assertEqual(properties["xue:case"], entry["id"])
        self.assertEqual(properties["xue:bbox"], entry["bbox"])
        self.assertEqual(properties["xue:grid"], entry["grid"])
        self.assertEqual(sorted(stac.CASE_ROW_FIELDS), sorted(["run", "dataBbox", "variables", "byteLength", *blocks]))
        # A row without a block carries no field for it.
        bare = stac.case_item(self._entry(), manifest, "0badf00d")["properties"]
        self.assertNotIn("xue:view", bare)
        self.assertNotIn("xue:markers", bare)

    def _yearly_case(self, time: dict | None = None, **overrides: object) -> dict:
        """The Item of a record of years on ERA5: forty-seven frames from a
        run time in 1979, an hour of the nominal axis a year, unless ``time``
        gives the poster another axis."""
        source = source_spec("era5")
        metadata = json.loads(_metadata(grid=GLOBAL_POSTER_GRID, count=47))
        if time is not None:
            metadata["time"] = time
        manifest = build_bin_manifest(
            datetime(1979, 1, 1, tzinfo=UTC),
            bundles=[_store_entry("tmp2m", poster=_poster("tmp2m", json.dumps(metadata)))],
            expected_hours=46,
            model=source.manifest_model,
            product=source.product,
            require_core_variables=False,
        )
        entry = self._entry(
            id="annual-record",
            modelId="era5",
            model=source.manifest_model,
            product=source.product,
            run="1979010100",
            runTime="1979-01-01T00:00:00Z",
            forecastHours=46,
            bbox=[-180.0, -90.0, 180.0, 90.0],
            dataBbox=[-180.0, -90.0, 180.0, 90.0],
            grid={"width": 1440, "height": 721},
            variables=["tmp2m"],
            defaultVariable="tmp2m",
            manifestPath="showcase/annual-record/manifest.json",
            timeline="yearly",
        )
        del entry["eventTime"]
        entry.update(overrides)
        return stac.case_item(entry, manifest, "0badf00d")

    def test_a_record_of_years_is_dated_by_its_years(self) -> None:
        item = self._yearly_case()
        properties = item["properties"]
        self.assertEqual(properties["xue:timeline"], "yearly")
        # The whole of the first year to the whole of the last, where the
        # nominal axis ends forty-six hours after it starts.
        self.assertEqual(properties["start_datetime"], "1979-01-01T00:00:00Z")
        self.assertEqual(properties["end_datetime"], "2025-12-31T23:59:59Z")
        self.assertEqual(properties["datetime"], properties["start_datetime"])
        self.assertEqual(
            properties["cube:dimensions"]["time"],
            {"type": "temporal", "extent": ["1979-01-01T00:00:00Z", "2025-01-01T00:00:00Z"], "step": "P1Y"},
        )
        # The run time the rule counts from is the manifest's, as it stands.
        self.assertEqual(properties["xue:runTime"], "1979-01-01T00:00:00Z")
        self.assertEqual(properties["xue:frameCount"], 47)
        # No cycle and no leads: a reanalysis's record declares no forecast.
        self.assertFalse(properties["xue:observation"])
        self.assertNotIn(stac.FORECAST_EXTENSION, item["stac_extensions"])
        for field in ("forecast:reference_datetime", "forecast:horizon", "forecast:perturbed"):
            self.assertNotIn(field, properties)

    def test_a_record_of_years_is_still_found_by_its_event(self) -> None:
        properties = self._yearly_case(eventTime="2024-07-22T00:00:00Z")["properties"]
        self.assertEqual(properties["datetime"], "2024-07-22T00:00:00Z")
        self.assertEqual(properties["start_datetime"], "1979-01-01T00:00:00Z")
        self.assertEqual(properties["end_datetime"], "2025-12-31T23:59:59Z")

    def test_a_record_s_years_count_offsets_in_the_axis_s_own_units(self) -> None:
        # Offsets 1, 2, 4 of a six-minute axis are the years 1980, 1981, 1983.
        time = {"unitSeconds": 360, "firstFrameOffset": 1, "frameCount": 3, "frameOffsets": [1, 2, 4]}
        properties = self._yearly_case(time)["properties"]
        self.assertEqual(properties["start_datetime"], "1980-01-01T00:00:00Z")
        self.assertEqual(properties["end_datetime"], "1983-12-31T23:59:59Z")
        dimension = properties["cube:dimensions"]["time"]
        self.assertIsNone(dimension["step"])
        self.assertEqual(dimension["values"], ["1980-01-01T00:00:00Z", "1981-01-01T00:00:00Z", "1983-01-01T00:00:00Z"])

    def test_the_item_schema_takes_the_timelines_a_case_may_name(self) -> None:
        item = json.loads((FIXTURES / "stac" / "case.item.json").read_text(encoding="utf-8"))
        for timeline in TIMELINES:
            with self.subTest(timeline=timeline):
                item["properties"]["xue:timeline"] = timeline
                jsonschemas.check("stac-item", item)
        item["properties"]["xue:timeline"] = "weekly"
        self.assertTrue(jsonschemas.errors("stac-item", item))

    def test_a_daily_record_keeps_the_axis_s_own_dates(self) -> None:
        properties = self._yearly_case(timeline="daily")["properties"]
        self.assertEqual(properties["start_datetime"], "1979-01-01T00:00:00Z")
        self.assertEqual(properties["end_datetime"], "1979-01-02T22:00:00Z")
        self.assertEqual(properties["cube:dimensions"]["time"]["step"], "PT1H")
        self.assertEqual(properties["forecast:reference_datetime"], "1979-01-01T00:00:00Z")

    def test_a_window_across_the_antimeridian_is_two_polygons(self) -> None:
        source = source_spec("mrms")
        manifest = build_bin_manifest(
            datetime(2021, 8, 29, 12, tzinfo=UTC),
            bundles=[_container_entry("cref")],
            expected_hours=12,
            model=source.manifest_model,
            product=source.product,
            require_core_variables=False,
        )
        item = stac.case_item(
            self._entry(dataBbox=[170.0, -20.0, -170.0, 20.0], grid={"width": 21, "height": 21}), manifest, "0badf00d"
        )
        self.assertEqual(item["geometry"]["type"], "MultiPolygon")
        self.assertEqual(item["bbox"], [170.0, -20.0, -170.0, 20.0])
        self.assertEqual(item["properties"]["cube:dimensions"]["x"]["step"], 1.0)


class WritingTests(TempRoot, unittest.TestCase):
    root_prefix = "xue-stac-"

    def test_run_documents_land_beside_the_manifest_and_at_the_root(self) -> None:
        manifest_path = self.root / "gfs.2026081406" / "manifest.json"
        manifest_path.parent.mkdir()
        manifest_path.write_text(json.dumps(_gfs_manifest()), encoding="utf-8")
        written = stac.write_run_documents(self.root, source=source_spec("gfs"), manifest_path=manifest_path)
        self.assertEqual(Path(written["item"]), self.root / "gfs.2026081406" / "item.json")
        self.assertEqual(Path(written["liveItem"]), self.root / "gfs" / "item.json")
        self.assertEqual(Path(written["collection"]), self.root / "gfs" / "collection.json")
        self.assertEqual(Path(written["catalog"]), self.root / "catalog.json")
        self.assertEqual(Path(written["index"]), self.root / "index.html")
        self.assertEqual(Path(written["index"]).read_text(encoding="utf-8"), stacindex.render_index())
        item = json.loads(Path(written["item"]).read_text(encoding="utf-8"))
        collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertEqual(item["assets"]["manifest"]["href"].split("=")[1], item["assets"]["manifest"]["xue:crc32"])
        self.assertEqual(collection["xue:live"], "gfs.2026081406")
        # Writing again from the same manifest changes nothing.
        before = [Path(written[key]).stat().st_mtime_ns for key in ("item", "catalog", "index")]
        stac.write_run_documents(self.root, source=source_spec("gfs"), manifest_path=manifest_path)
        self.assertEqual([Path(written[key]).stat().st_mtime_ns for key in ("item", "catalog", "index")], before)

    def test_a_partial_manifest_is_not_a_run(self) -> None:
        part = self.root / "gfs.2026081406" / "manifest.part.tmp2m.json"
        part.parent.mkdir()
        part.write_text(json.dumps(_gfs_manifest()), encoding="utf-8")
        with self.assertRaises(stac.StacError):
            stac.write_run_documents(self.root, source=source_spec("gfs"), manifest_path=part)


class ShowcaseItemCollectionTests(TempRoot, unittest.TestCase):
    root_prefix = "xue-stac-showcase-"

    def _write_case(self, case_id: str, manifest: dict) -> dict:
        path = self.root / "showcase" / case_id / "manifest.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(manifest), encoding="utf-8")
        return _case_row(id=case_id, manifestPath=f"showcase/{case_id}/manifest.json")

    def test_items_json_holds_every_case_item_relocated(self) -> None:
        rows = [
            self._write_case("ida-2021", _case_manifest(_store_entry("cref"))),
            self._write_case("ida-2021-early", _case_manifest()),
        ]
        written = stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows})
        path = Path(written["itemCollection"])
        self.assertEqual(path, self.root / "showcase" / "items.json")
        collection = json.loads(path.read_text(encoding="utf-8"))
        stac.validate_item_collection(collection)
        self.assertEqual(collection["type"], "FeatureCollection")
        self.assertEqual(
            {link["rel"]: link["href"] for link in collection["links"]},
            {"root": "../catalog.json", "parent": "collection.json"},
        )
        # showcase.json's order.
        self.assertEqual([item["id"] for item in collection["features"]], ["ida-2021", "ida-2021-early"])

        def resolve(base: Path, href: str) -> Path:
            return (base / href.split("?")[0]).resolve()

        showcase = self.root / "showcase"
        for feature, item_path in zip(collection["features"], written["items"], strict=True):
            own = json.loads(Path(item_path).read_text(encoding="utf-8"))
            self.assertEqual(feature["properties"], own["properties"])
            self.assertEqual(list(feature["assets"]), list(own["assets"]))
            # Every href, rebased, names the object the case's own Item names.
            pairs = [
                *zip(feature["assets"].values(), own["assets"].values(), strict=True),
                *zip(feature["links"], own["links"], strict=True),
            ]
            for new, old in pairs:
                self.assertEqual(resolve(showcase, new["href"]), resolve(Path(item_path).parent, old["href"]))
        self.assertEqual(collection["features"][0]["assets"]["cref"]["href"], "ida-2021/cref.zarr")
        # The Collection names it.
        showcase_collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertIn(
            {
                "rel": "items",
                "href": "items.json",
                "type": "application/geo+json",
                "title": "Every case Item, in showcase.json's order",
            },
            showcase_collection["links"],
        )

    def test_a_source_the_registry_does_not_hold_is_described_by_the_caller(self) -> None:
        rows = [
            self._write_case("flood-2024", _case_manifest()),
            self._write_case("ida-2021", _case_manifest()),
        ]
        rows[0]["modelId"] = "outside"
        outside = {"id": "outside", "observation": False, "license": "CC-BY-4.0"}
        written = stac.write_showcase_documents(
            self.root, {"schemaVersion": 1, "cases": rows}, sources={"outside": outside}, root=False
        )
        foreign, registered = (json.loads(Path(path).read_text(encoding="utf-8")) for path in written["items"])
        self.assertEqual(foreign["properties"]["xue:source"], "outside")
        self.assertEqual(foreign["properties"]["license"], "CC-BY-4.0")
        self.assertIn("forecast:reference_datetime", foreign["properties"])
        # The registered source still takes the registry's.
        self.assertEqual(registered["properties"]["xue:source"], "mrms")
        self.assertEqual(registered["properties"]["license"], stac._source_prose(source_spec("mrms"))["license"])
        # root=False writes neither the root catalog nor its landing page.
        self.assertNotIn("catalog", written)
        self.assertFalse((self.root / "catalog.json").exists())
        self.assertFalse((self.root / "index.html").exists())

    def test_the_root_catalog_is_written_by_default(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        written = stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows})
        self.assertEqual(Path(written["catalog"]), self.root / "catalog.json")
        self.assertTrue((self.root / "catalog.json").exists())

    def test_an_unregistered_source_without_a_description_is_refused(self) -> None:
        rows = [self._write_case("flood-2024", _case_manifest())]
        rows[0]["modelId"] = "outside"
        with self.assertRaisesRegex(XueError, "unsupported model: outside"):
            stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows}, root=False)

    def test_a_malformed_source_description_is_refused(self) -> None:
        rows = [self._write_case("flood-2024", _case_manifest())]
        rows[0]["modelId"] = "outside"
        good = {"id": "outside", "observation": False, "license": "CC-BY-4.0"}
        for given, reason in (
            ({**good, "id": "other"}, "under the id"),
            ({**good, "observation": "no"}, "not a boolean"),
            ({**good, "license": ""}, "not an SPDX id"),
            ({**good, "license": "CC BY 4.0"}, "not an SPDX id"),
            ({**good, "license": 4}, "not an SPDX id"),
            ({"id": "outside", "observation": False}, "must be given as"),
        ):
            with self.subTest(given=given), self.assertRaisesRegex(stac.StacError, reason):
                stac.write_showcase_documents(
                    self.root, {"schemaVersion": 1, "cases": rows}, sources={"outside": given}, root=False
                )

    def test_a_registered_source_cannot_be_described_again(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        given = {"mrms": {"id": "mrms", "observation": True, "license": "CC0-1.0"}}
        with self.assertRaisesRegex(stac.StacError, "registered"):
            stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows}, sources=given)
        with self.assertRaisesRegex(stac.StacError, "registered"):
            stac.case_item(_case_row(), _case_manifest(), "0badf00d", source=stac.CaseSource("mrms", True, "CC0-1.0"))

    def test_every_description_is_checked_whether_a_case_names_it_or_not(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        for sources, reason in (
            ({"mrms": {"id": "mrms", "observation": True, "license": "CC0-1.0"}}, "registered"),
            ({"outsdie": {"id": "outside", "observation": False, "license": "CC-BY-4.0"}}, "under the id"),
            ({"outside": {"id": "outside", "observation": False}}, "must be given as"),
        ):
            with self.subTest(sources=sources), self.assertRaisesRegex(stac.StacError, reason):
                stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows}, sources=sources)

    def test_a_license_is_stored_stripped(self) -> None:
        rows = [self._write_case("flood-2024", _case_manifest())]
        rows[0]["modelId"] = "outside"
        given = {"outside": {"id": "outside", "observation": False, "license": " CC-BY-4.0 "}}
        written = stac.write_showcase_documents(
            self.root, {"schemaVersion": 1, "cases": rows}, sources=given, root=False
        )
        item = json.loads(Path(written["items"][0]).read_text(encoding="utf-8"))
        self.assertEqual(item["properties"]["license"], "CC-BY-4.0")

    _SITE = {
        "catalog": {"id": "elsewhere", "title": "Elsewhere", "description": "Another publisher's catalog."},
        "collection": {
            "title": "Elsewhere cases",
            "description": "Cases published elsewhere.",
            "providers": [
                {"name": "Elsewhere", "roles": ["producer", "host"], "url": "https://example.org/"},
                {"name": "Xue", "roles": ["processor"], "url": "https://github.com/ringsaturn/xue"},
            ],
        },
    }

    def test_a_site_names_its_collection_and_writes_its_own_root(self) -> None:
        rows = [self._write_case("flood-2024", _case_manifest())]
        rows[0]["modelId"] = "outside"
        written = stac.write_showcase_documents(
            self.root,
            {"schemaVersion": 1, "cases": rows},
            sources={"outside": {"id": "outside", "observation": False, "license": "CC-BY-4.0"}},
            site=self._SITE,
        )
        collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertEqual(collection["title"], "Elsewhere cases")
        self.assertEqual(collection["description"], "Cases published elsewhere.")
        self.assertEqual(collection["providers"], self._SITE["collection"]["providers"])
        catalog = json.loads((self.root / "catalog.json").read_text(encoding="utf-8"))
        self.assertEqual(Path(written["catalog"]), self.root / "catalog.json")
        self.assertEqual((catalog["id"], catalog["title"]), ("elsewhere", "Elsewhere"))
        self.assertEqual(
            [(link["rel"], link["href"]) for link in catalog["links"]],
            [("root", "./catalog.json"), ("child", "showcase/collection.json")],
        )
        # The registry's landing page is not the site's.
        self.assertNotIn("index", written)
        self.assertFalse((self.root / "index.html").exists())
        # Every root link of the showcase now reaches a document.
        item = json.loads(Path(written["items"][0]).read_text(encoding="utf-8"))
        items = json.loads(Path(written["itemCollection"]).read_text(encoding="utf-8"))
        for base, links in (
            (Path(written["items"][0]).parent, item["links"]),
            (Path(written["collection"]).parent, collection["links"]),
            (Path(written["itemCollection"]).parent, items["links"]),
        ):
            for link in links:
                if link["rel"] in ("root", "parent", "collection"):
                    self.assertTrue((base / link["href"]).resolve().is_file(), link)

    def test_a_site_without_root_writes_no_catalog(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        written = stac.write_showcase_documents(
            self.root, {"schemaVersion": 1, "cases": rows}, site=self._SITE, root=False
        )
        self.assertNotIn("catalog", written)
        self.assertFalse((self.root / "catalog.json").exists())
        collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertEqual(collection["title"], "Elsewhere cases")

    def test_this_catalogs_showcase_keeps_its_identity(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        written = stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows})
        collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertEqual(collection["title"], "Xue showcase cases")
        self.assertEqual([provider["name"] for provider in collection["providers"]], ["Xue"])

    def test_a_malformed_site_is_refused(self) -> None:
        rows = [self._write_case("ida-2021", _case_manifest())]
        site = self._SITE
        collection = site["collection"]
        for given, reason in (
            ({"catalog": site["catalog"]}, "given as {catalog, collection}"),
            ({**site, "catalog": {**site["catalog"], "id": "xue"}}, "this catalog's id"),
            ({**site, "catalog": {"id": "elsewhere", "title": "Elsewhere"}}, "id, title, description"),
            ({**site, "catalog": {**site["catalog"], "title": " "}}, "non-empty string"),
            ({**site, "collection": {**collection, "providers": []}}, "at least one provider"),
            ({**site, "collection": {**collection, "providers": [{"name": "A", "roles": ["owner"]}]}}, "roles"),
            ({**site, "collection": {**collection, "providers": [{"name": "A", "url": "example.org"}]}}, "absolute"),
            ({**site, "collection": {**collection, "providers": [{"name": "A", "email": "a"}]}}, "a provider is"),
        ):
            with self.subTest(given=given), self.assertRaisesRegex(stac.StacError, re.escape(reason)):
                stac.write_showcase_documents(self.root, {"schemaVersion": 1, "cases": rows}, site=given)

    def test_a_repeated_case_is_refused(self) -> None:
        item = stac.case_item(_case_row(), _case_manifest(), "0badf00d")
        with self.assertRaisesRegex(stac.StacError, "repeat"):
            stac.showcase_item_collection([("ida-2021/item.json", item), ("ida-2021/item.json", item)])


class LandingPageTests(unittest.TestCase):
    """The root's `index.html` (`xuebuild/stacindex.py`): not a STAC
    object, but derived on the catalog's terms — from the registry and the
    prose alone — and written beside it."""

    def test_the_page_is_a_pure_function_of_the_registry(self) -> None:
        self.assertEqual(stacindex.render_index(), stacindex.render_index())

    def test_the_page_lists_every_collection_of_the_catalog(self) -> None:
        page = stacindex.render_index()
        children = [link for link in stac.root_catalog()["links"] if link["rel"] == "child"]
        directories = [link["href"].removesuffix("/collection.json") for link in children]
        self.assertEqual(re.findall(r'<tr data-dir="([^"]+)">', page), directories)
        for link in children:
            with self.subTest(collection=link["href"]):
                self.assertIn(f'<a href="{link["href"]}">{link["title"]}</a>', page)
        # Every source and product states its terms; the showcase has none of its own.
        self.assertEqual(page.count("<dt>", page.index('<dl class="licences">')), len(children) - 1)
        self.assertIn(f'href="{stac.CATALOG_FILENAME}"', page)
        self.assertIn(f"{stacindex.DOCS_URL}/stac.md", page)

    def test_the_licences_come_from_the_prose(self) -> None:
        page = stacindex.render_index()
        for source in SOURCES.values():
            if not source.live:
                continue
            prose = stac._source_prose(source)
            with self.subTest(source=source.id):
                if prose["license"] != "other":
                    self.assertIn(f">{prose['license']}</a>", page)
                for link in prose["links"]:
                    if link["rel"] == "license":
                        self.assertIn(f'<a href="{link["href"]}">', page)

    def test_the_hostnames_are_the_frontends(self) -> None:
        site = (Path(__file__).resolve().parent.parent / "web" / "src" / "site" / "site.ts").read_text(encoding="utf-8")
        constants = dict(re.findall(r'export const (\w+) = "([^"]+)";', site))
        self.assertEqual(stacindex.SITE_ORIGIN, constants["SITE_ORIGIN"])
        self.assertEqual(stacindex.REPO_URL, constants["REPO_URL"])
        self.assertEqual(stacindex.DATA_ORIGIN, constants["DATA_ORIGIN"])

    def test_the_template_leaves_no_placeholder_behind(self) -> None:
        page = stacindex.render_index()
        self.assertNotRegex(page, r"\$[a-z_]+")
        self.assertNotIn("$$", page)
        self.assertIn("${dir}/collection.json", page, "the script's template literals survive")


class PointProductTests(unittest.TestCase):
    """The point products (`docs/stac.md` §"Point products"), built
    from the goldens the products' own tests hold their builds to. The
    goldens are pretty-printed; re-encoded the way the product writes them
    they are the published bytes exactly, so the Item's `?v=` here is the
    one the live pointer carries."""

    def index(self, relative: str) -> tuple[dict, bytes]:
        payload = json.loads((FIXTURES / relative).read_text(encoding="utf-8"))
        return payload, encode_json(payload)

    def item(self, product: str, directory: str, relative: str) -> dict:
        index, encoded = self.index(relative)
        return stac.point_product_item(
            index,
            len(encoded),
            crc32_hex(encoded),
            product=product,
            index_relative_path=f"{directory}/index.json",
        )

    def sounding_item(self) -> dict:
        return self.item("sounding", "sounding/2026/09/14/sounding.2026091402", "sounding/expected/index.json")

    def airport_item(self) -> dict:
        return self.item(
            "airport",
            "airport/2026/09/16/airport.202609161440",
            "airport/expected/airport/2026/09/16/airport.202609161440/index.json",
        )

    def synop_stations_files(self) -> dict[str, dict]:
        index, _ = self.index("synop/expected/synop/2026/10/05/synop.202610050010/index.json")
        return {
            network["id"]: self.index(
                f"synop/expected/synop/2026/10/05/synop.202610050010/{network['stations']['path']}"
            )[0]
            for network in index["networks"]
        }

    def synop_item(self) -> dict:
        index, encoded = self.index("synop/expected/synop/2026/10/05/synop.202610050010/index.json")
        return stac.point_product_item(
            index,
            len(encoded),
            crc32_hex(encoded),
            product="synop",
            index_relative_path="synop/2026/10/05/synop.202610050010/index.json",
            stations_files=self.synop_stations_files(),
        )

    def fire_item(self) -> dict:
        return self.item("fire", "fire.202610120500", "fire/expected/fire.202610120500/index.json")

    def aq_item(self) -> dict:
        index, encoded = self.index("aq/expected/aq/2026/10/31/aq.202610311545/index.json")
        directory = FIXTURES / "aq/expected/aq/2026/10/31/aq.202610311545"
        return stac.point_product_item(
            index,
            len(encoded),
            crc32_hex(encoded),
            product="aq",
            index_relative_path="aq/2026/10/31/aq.202610311545/index.json",
            stations_files={
                network["id"]: json.loads((directory / network["stations"]["path"]).read_text(encoding="utf-8"))
                for network in index["networks"]
            },
        )

    def alerts_item(self) -> dict:
        return self.item(
            "alerts",
            "alerts/2026/11/01/alerts.202611010005",
            "alerts/expected/alerts/2026/11/01/alerts.202611010005/index.json",
        )

    def airport_climate_item(self) -> dict:
        edition = "airport-climate/airport-climate.2016-2025"
        return self.item("airport-climate", edition, f"airport-climate/expected/{edition}/index.json")

    def nexrad_item(self) -> dict:
        return self.item("nexrad", "nexrad.202303250145", "nexrad/expected/nexrad.202303250145/index.json")

    def tc_item(self) -> dict:
        return self.item("tc", "tc/2026/09/12/tc.2026091206", "tc/expected/index.json")

    def test_an_issue_is_an_item_of_its_product(self) -> None:
        item = self.sounding_item()
        self.assertEqual(item["id"], "sounding.2026091402")
        self.assertEqual(item["collection"], "sounding")
        self.assertEqual(item["stac_extensions"], [stac.FILE_EXTENSION])
        properties = item["properties"]
        self.assertEqual(properties["xue:product"], "sounding")
        self.assertEqual(properties["xue:schemaVersion"], 1)
        self.assertEqual(properties["datetime"], "2026-09-14T02:00:00Z")
        self.assertEqual(properties["xue:stations"], 20)
        # The index's own account of its gateways, reduced to the two
        # fields a catalog client can act on.
        self.assertEqual(
            properties["xue:sources"],
            [
                {"id": "jp-jma-gts-to-wis2", "ok": True},
                {"id": "de-dwd-gts-to-wis2", "ok": False},
                {"id": "meteofrance", "ok": True},
                {"id": "nws-tgftp", "ok": True},
            ],
        )
        self.assertEqual(properties["xue:watermark"]["de-dwd-gts-to-wis2"], None)
        # A set of stations is not a cube and not a forecast.
        self.assertNotIn("cube:dimensions", properties)
        self.assertNotIn("forecast:reference_datetime", properties)
        rels = {link["rel"]: link["href"] for link in item["links"]}
        self.assertEqual(rels["root"], "../../../../../catalog.json")
        self.assertEqual(rels["parent"], "../../../../collection.json")
        self.assertEqual(rels["collection"], "../../../../collection.json")

    def test_the_box_is_the_stations(self) -> None:
        index, _ = self.index("sounding/expected/index.json")
        item = self.sounding_item()
        self.assertEqual(
            item["bbox"],
            [
                min(station["lon"] for station in index["stations"]),
                min(station["lat"] for station in index["stations"]),
                max(station["lon"] for station in index["stations"]),
                max(station["lat"] for station in index["stations"]),
            ],
        )
        self.assertEqual(item["geometry"]["type"], "Polygon")
        airport = self.airport_item()
        rows = json.loads(
            (FIXTURES / "airport/expected/airport/2026/09/16/airport.202609161440/index.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertEqual(airport["bbox"][1], min(row[1] for row in rows["stations"]))
        self.assertEqual(airport["bbox"][2], max(row[2] for row in rows["stations"]))
        # A storm's headline position is its point; the box is the plain
        # minimum and maximum over them.
        storms = json.loads((FIXTURES / "tc/expected/index.json").read_text(encoding="utf-8"))["storms"]
        self.assertEqual(
            self.tc_item()["bbox"],
            [
                min(storm["position"]["lon"] for storm in storms),
                min(storm["position"]["lat"] for storm in storms),
                max(storm["position"]["lon"] for storm in storms),
                max(storm["position"]["lat"] for storm in storms),
            ],
        )

    def test_an_issue_with_nothing_placed_has_no_geometry(self) -> None:
        index, _ = self.index("tc/expected/index.json")
        for storm in index["storms"]:
            storm["position"] = None
        encoded = encode_json(index)
        item = stac.point_product_item(
            index,
            len(encoded),
            crc32_hex(encoded),
            product="tc",
            index_relative_path="tc/2026/09/12/tc.2026091206/index.json",
        )
        self.assertIsNone(item["geometry"])
        self.assertNotIn("bbox", item)
        # Nothing observed, so the period is the issue itself.
        self.assertEqual(item["properties"]["start_datetime"], "2026-09-12T06:00:00Z")
        self.assertEqual(item["properties"]["end_datetime"], "2026-09-12T06:00:00Z")

    def test_the_period_is_what_the_issue_covers(self) -> None:
        index, _ = self.index("sounding/expected/index.json")
        properties = self.sounding_item()["properties"]
        # The oldest nominal time any station still carries, to the newest
        # ascent in the issue.
        self.assertEqual(properties["start_datetime"], min(s["times"][-1] for s in index["stations"]))
        self.assertEqual(properties["end_datetime"], max(s["latest"] for s in index["stations"]))
        rows = json.loads(
            (FIXTURES / "airport/expected/airport/2026/09/16/airport.202609161440/index.json").read_text(
                encoding="utf-8"
            )
        )
        airport = self.airport_item()["properties"]
        # A round carries 24 hours of history behind it.
        self.assertEqual(airport["start_datetime"], "2026-09-15T14:40:00Z")
        self.assertEqual(airport["end_datetime"], max(row[4] for row in rows["stations"]))
        self.assertLessEqual(airport["end_datetime"], airport["datetime"])
        storms = json.loads((FIXTURES / "tc/expected/index.json").read_text(encoding="utf-8"))["storms"]
        tc = self.tc_item()["properties"]
        self.assertEqual(tc["start_datetime"], min(storm["position"]["time"] for storm in storms))
        self.assertEqual(tc["end_datetime"], max(storm["position"]["time"] for storm in storms))
        self.assertEqual(tc["xue:storms"], len(storms))

    def test_assets_are_the_files_the_issue_ships(self) -> None:
        index, encoded = self.index("sounding/expected/index.json")
        pointer = json.loads((FIXTURES / "sounding/expected/latest-sounding.json").read_text(encoding="utf-8"))
        assets = self.sounding_item()["assets"]
        self.assertEqual(assets["index"]["href"], f"index.json?v={pointer['crc32']}")
        self.assertEqual(assets["index"]["file:size"], pointer["byteLength"])
        self.assertEqual(assets["index"]["roles"], ["metadata"])
        self.assertEqual(assets["index"]["file:checksum"], stac.CRC32_MULTIHASH_PREFIX + pointer["crc32"])
        series = assets["soundings"]
        self.assertEqual(series["href"], f"soundings.jsonl?v={index['soundings']['crc32']}")
        self.assertEqual(series["type"], stac.NDJSON_MEDIA_TYPE)
        self.assertEqual(series["roles"], ["data"])
        self.assertEqual(series["file:size"], index["soundings"]["byteLength"])
        # The addressing rule is the point of the layout, so the asset says it.
        self.assertIn("Range", series["description"])
        self.assertIn("offset", series["description"])
        history = self.airport_item()["assets"]["history"]
        self.assertEqual(history["type"], stac.NDJSON_MEDIA_TYPE)
        self.assertTrue(history["href"].startswith("history.jsonl?v="))
        # One asset per storm file, under the CRC the index carries.
        storms = json.loads((FIXTURES / "tc/expected/index.json").read_text(encoding="utf-8"))["storms"]
        assets = self.tc_item()["assets"]
        self.assertEqual(sorted(assets), sorted(["index", *(storm["id"] for storm in storms)]))
        first = storms[0]
        self.assertEqual(assets[first["id"]]["href"], f"{first['path']}?v={first['crc32']}")
        self.assertEqual(assets[first["id"]]["xue:level"], first["level"])
        self.assertEqual(assets[first["id"]]["file:size"], first["byteLength"])
        self.assertEqual(len(encoded), pointer["byteLength"])

    def test_a_synop_round_is_two_assets_per_network(self) -> None:
        index, _ = self.index("synop/expected/synop/2026/10/05/synop.202610050010/index.json")
        item = self.synop_item()
        self.assertEqual(item["id"], "synop.202610050010")
        networks = [network["id"] for network in index["networks"]]
        self.assertEqual(
            sorted(item["assets"]), sorted(["index", *networks, *(f"{network}.stations" for network in networks)])
        )
        network = index["networks"][0]
        asset = item["assets"]["amedas"]
        self.assertEqual(asset["href"], f"amedas.jsonl?v={network['file']['crc32']}")
        self.assertEqual(asset["type"], stac.NDJSON_MEDIA_TYPE)
        self.assertEqual(asset["xue:network"], "amedas")
        self.assertEqual(asset["file:size"], network["file"]["byteLength"])
        stations = item["assets"]["amedas.stations"]
        self.assertEqual(stations["href"], f"amedas.stations.json?v={network['stations']['crc32']}")
        self.assertEqual(stations["type"], stac.JSON_MEDIA_TYPE)
        self.assertEqual(stations["file:size"], network["stations"]["byteLength"])
        properties = item["properties"]
        self.assertEqual(properties["start_datetime"], "2026-10-04T00:10:00Z")
        self.assertEqual(properties["end_datetime"], "2026-10-05T00:10:00Z")
        self.assertEqual(properties["xue:stations"], sum(network["stations"]["count"] for network in index["networks"]))
        self.assertTrue(properties["title"].endswith("2026-10-05 00:10Z round"))
        rows = [row for payload in self.synop_stations_files().values() for row in payload["stations"]]
        self.assertEqual(item["bbox"][1], min(row[1] for row in rows))
        self.assertEqual(item["bbox"][2], max(row[2] for row in rows))
        with self.assertRaises(stac.StacError):
            stac.point_product_item(
                index, 1, "00000000", product="synop", index_relative_path="synop.202610050010/index.json"
            )

    def test_a_synop_round_of_schema_v1_still_makes_an_item(self) -> None:
        index, encoded = self.index("synop/v1/synop.202610050000/index.json")
        item = stac.point_product_item(
            index,
            len(encoded),
            crc32_hex(encoded),
            product="synop",
            index_relative_path="synop.202610050000/index.json",
        )
        self.assertEqual(sorted(item["assets"]), ["amedas", "index"])
        self.assertEqual(item["properties"]["xue:stations"], len(index["stations"]))
        self.assertEqual(item["properties"]["end_datetime"], "2026-10-05T00:00:00Z")

    def test_a_fire_round_is_an_asset_per_sensor_over_the_window(self) -> None:
        index, _ = self.index("fire/expected/fire.202610120500/index.json")
        item = self.fire_item()
        self.assertEqual(item["id"], "fire.202610120500")
        self.assertEqual(sorted(item["assets"]), sorted(["index", *(sensor["id"] for sensor in index["sensors"])]))
        sensor = index["sensors"][1]
        asset = item["assets"][sensor["id"]]
        self.assertEqual(asset["href"], f"{sensor['file']['path']}?v={sensor['file']['crc32']}")
        self.assertEqual(asset["type"], stac.NDJSON_MEDIA_TYPE)
        self.assertEqual(asset["xue:sensor"], sensor["id"])
        self.assertEqual(asset["file:size"], sensor["file"]["byteLength"])
        properties = item["properties"]
        self.assertEqual(properties["start_datetime"], index["window"]["start"])
        self.assertEqual(properties["end_datetime"], max(sensor["latest"] for sensor in index["sensors"]))
        self.assertEqual(properties["xue:detections"], sum(sensor["count"] for sensor in index["sensors"]))
        self.assertNotIn("xue:stations", properties)
        self.assertTrue(properties["title"].endswith("2026-10-12 05:00Z round"))
        # Detections carry no positions in the index: a round states the world.
        self.assertEqual(item["bbox"], [-180.0, -90.0, 180.0, 90.0])

    def test_an_alerts_round_is_the_union_of_its_rows_boxes(self) -> None:
        index, _ = self.index("alerts/expected/alerts/2026/11/01/alerts.202611010005/index.json")
        boxed = [row for row in index["alerts"] if row[8] is not None]
        self.assertTrue(boxed)
        self.assertEqual(
            self.alerts_item()["bbox"],
            [
                min(row[8] for row in boxed),
                min(row[9] for row in boxed),
                max(row[10] for row in boxed),
                max(row[11] for row in boxed),
            ],
        )

    def test_a_nexrad_round_is_its_own_stores_over_the_window(self) -> None:
        index, _ = self.index("nexrad/expected/nexrad.202303250145/index.json")
        item = self.nexrad_item()
        self.assertEqual(item["id"], "nexrad.202303250145")
        self.assertEqual(sorted(item["assets"]), ["index", "n0b", "n0g"])
        own = index["rounds"][-1]
        store = item["assets"]["n0g"]
        self.assertEqual(store["href"], "n0g.zarr")
        self.assertEqual(store["type"], stac.ZARR_MEDIA_TYPE)
        self.assertEqual(store["xue:kind"], "store")
        self.assertEqual(store["xue:crc32"], own["n0g"]["group"]["crc32"])
        self.assertNotIn("file:checksum", store)
        properties = item["properties"]
        # The window's sweeps, oldest to newest, not the rounds' minutes.
        self.assertEqual(properties["start_datetime"], "2023-03-25T01:36:23Z")
        self.assertEqual(properties["end_datetime"], "2023-03-25T01:43:17Z")
        self.assertEqual(properties["xue:stations"], 2)

    def test_an_index_elsewhere_is_not_an_issue(self) -> None:
        index, encoded = self.index("tc/expected/index.json")
        for path in (
            "index.json",
            "tc.2026091206/1455/index.json",
            "sounding.2026091402/index.json",
            "tc/2026/10/12/tc.2026091206/index.json",
            "tc/2026/09/tc.2026091206/index.json",
            "sounding/2026/09/12/tc.2026091206/index.json",
        ):
            with self.subTest(path=path), self.assertRaises(stac.StacError):
                stac.point_product_item(index, len(encoded), crc32_hex(encoded), product="tc", index_relative_path=path)

    def test_an_issue_in_the_archive_tree_links_up_to_the_root(self) -> None:
        links = {link["rel"]: link["href"] for link in self.tc_item()["links"]}
        self.assertEqual(
            links,
            {
                "root": "../../../../../catalog.json",
                "parent": "../../../../collection.json",
                "collection": "../../../../collection.json",
            },
        )

    def test_a_flat_issue_still_makes_an_item(self) -> None:
        # Issues published before the archive tree sat directly under the root.
        item = self.item("tc", "tc.2026091206", "tc/expected/index.json")
        self.assertEqual(item["id"], "tc.2026091206")
        links = {link["rel"]: link["href"] for link in item["links"]}
        self.assertEqual(links["root"], "../catalog.json")
        self.assertEqual(links["collection"], "../tc/collection.json")

    def test_the_collection_mirrors_the_pointer(self) -> None:
        item = self.tc_item()
        collection = stac.point_product_collection("tc", item, "tc/2026/09/12/tc.2026091206/item.json")
        self.assertEqual(collection["id"], "tc")
        self.assertEqual(collection["license"], "other")
        self.assertEqual(collection["xue:live"], "tc.2026091206")
        self.assertEqual(collection["xue:pointer"], "latest-tc.json")
        # A rolling window has no fixed start, and the world is the extent.
        self.assertEqual(collection["extent"]["spatial"]["bbox"], [[-180.0, -90.0, 180.0, 90.0]])
        self.assertEqual(collection["extent"]["temporal"]["interval"], [[None, None]])
        links = {link["rel"]: link["href"] for link in collection["links"]}
        self.assertEqual(links["item"], "item.json")
        self.assertEqual(links["latest-version"], "item.json")
        self.assertEqual(links["alternate"], "../tc/2026/09/12/tc.2026091206/item.json")
        self.assertEqual(links["xue:pointer"], "../latest-tc.json")
        self.assertEqual(links["root"], "../catalog.json")
        self.assertEqual(links["describedby"], "https://github.com/ringsaturn/xue/blob/main/docs/tc.md")
        self.assertIn("license", links)

    def test_the_live_item_is_the_issue_item_relocated(self) -> None:
        item = self.sounding_item()
        live = stac.relocate_item(item, from_dir="sounding/2026/09/14/sounding.2026091402", to_dir="sounding")
        self.assertEqual(live["id"], item["id"])
        self.assertEqual(live["properties"], item["properties"])
        self.assertTrue(live["assets"]["index"]["href"].startswith("2026/09/14/sounding.2026091402/index.json?v="))
        self.assertEqual(
            live["assets"]["soundings"]["href"].split("?")[0], "2026/09/14/sounding.2026091402/soundings.jsonl"
        )
        links = {link["rel"]: link["href"] for link in live["links"]}
        self.assertEqual(
            links, {"root": "../catalog.json", "parent": "collection.json", "collection": "collection.json"}
        )
        self.assertEqual(
            stac.relocate_item(live, from_dir="sounding", to_dir="sounding/2026/09/14/sounding.2026091402"), item
        )

    def test_the_catalog_lists_every_product(self) -> None:
        children = [link["href"] for link in stac.root_catalog()["links"] if link["rel"] == "child"]
        self.assertEqual(
            children[-9:],
            [
                "sounding/collection.json",
                "airport/collection.json",
                "synop/collection.json",
                "tc/collection.json",
                "fire/collection.json",
                "aq/collection.json",
                "alerts/collection.json",
                "airport-climate/collection.json",
                "showcase/collection.json",
            ],
        )

    def test_the_products_are_the_ones_that_publish_a_pointer(self) -> None:
        # The fixed list in stac.py against each product's own schema: an
        # id it does not spell the same way would leave a Collection
        # pointing at a pointer nobody writes.
        schemas = (
            sounding_schema,
            airport_schema,
            synop_schema,
            tc_schema,
            nexrad_schema,
            fire_schema,
            aq_schema,
            alerts_schema,
            airport_climate_schema,
        )
        self.assertEqual(sorted(stac.POINT_PRODUCTS), sorted(schema.PRODUCT for schema in schemas))
        items = {
            "sounding": self.sounding_item,
            "airport": self.airport_item,
            "synop": self.synop_item,
            "tc": self.tc_item,
            "nexrad": self.nexrad_item,
            "fire": self.fire_item,
            "aq": self.aq_item,
            "alerts": self.alerts_item,
            "airport-climate": self.airport_climate_item,
        }
        for schema in schemas:
            with self.subTest(product=schema.PRODUCT):
                item = items[schema.PRODUCT]()
                collection = stac.point_product_collection(schema.PRODUCT, item, f"{item['id']}/item.json")
                self.assertEqual(collection["xue:pointer"], schema.POINTER_FILENAME)
                self.assertEqual(collection["id"], schema.PRODUCT)
                self.assertEqual(item["properties"]["xue:schemaVersion"], schema.SCHEMA_VERSION)

    def test_every_point_product_has_catalog_prose(self) -> None:
        self.assertEqual(set(stac._PROSE["pointProducts"]), set(stac.POINT_PRODUCTS))
        for product in stac.POINT_PRODUCTS:
            with self.subTest(product=product):
                prose = stac._point_product_prose(product)
                self.assertTrue(prose["title"] and prose["description"] and prose["providers"])
                # None of them has an SPDX id, so each names its terms.
                self.assertEqual(prose["license"], "other")
                self.assertTrue(any(link["rel"] == "license" for link in prose["links"]))


class PointProductWritingTests(TempRoot, unittest.TestCase):
    root_prefix = "xue-stac-point-"

    def setUp(self) -> None:
        super().setUp()
        self.index_path = self.root / "sounding/2026/09/14/sounding.2026091402" / "index.json"
        self.index_path.parent.mkdir(parents=True)
        payload = json.loads((FIXTURES / "sounding/expected/index.json").read_text(encoding="utf-8"))
        self.index_path.write_bytes(encode_json(payload))

    def test_the_documents_land_beside_the_index_and_at_the_root(self) -> None:
        written = stac.write_point_product_documents(self.root, product="sounding", index_path=self.index_path)
        self.assertEqual(Path(written["item"]), self.index_path.with_name("item.json"))
        self.assertEqual(Path(written["liveItem"]), self.root / "sounding" / "item.json")
        self.assertEqual(Path(written["collection"]), self.root / "sounding" / "collection.json")
        self.assertEqual(Path(written["catalog"]), self.root / "catalog.json")
        collection = json.loads(Path(written["collection"]).read_text(encoding="utf-8"))
        self.assertEqual(collection["xue:live"], "sounding.2026091402")
        # Writing again from the same index changes nothing.
        before = {name: Path(path).read_bytes() for name, path in written.items()}
        stamps = {name: Path(path).stat().st_mtime_ns for name, path in written.items()}
        stac.write_point_product_documents(self.root, product="sounding", index_path=self.index_path)
        self.assertEqual({name: Path(path).read_bytes() for name, path in written.items()}, before)
        self.assertEqual({name: Path(path).stat().st_mtime_ns for name, path in written.items()}, stamps)

    def test_an_issue_that_is_not_live_gets_its_item_alone(self) -> None:
        written = stac.write_point_product_documents(
            self.root, product="sounding", index_path=self.index_path, live=False
        )
        self.assertEqual(list(written), ["item"])
        self.assertTrue(Path(written["item"]).is_file())
        self.assertFalse((self.root / "sounding" / "item.json").exists())
        self.assertFalse((self.root / "catalog.json").exists())

    def test_an_unknown_product_is_refused(self) -> None:
        with self.assertRaises(stac.StacError):
            stac.write_point_product_documents(self.root, product="soundings", index_path=self.index_path)


_TIERS = ("half", "quarter", "eighth")


def _manifest_from_item(item: dict) -> dict:
    """The manifest a reader rebuilds from an Item beside it alone, by the
    rule of docs/stac.md, "Rebuilding the manifest from the Item": what the
    shell's reader of an Item does, in Python, so the writer is held to the
    rule the reader follows."""
    properties, assets = item["properties"], item["assets"]
    manifest_asset = assets["manifest"]
    assert manifest_asset["href"].endswith(f"?v={manifest_asset['xue:crc32']}"), "the ?v= is the manifest's crc32"

    def as_store(asset: dict) -> dict:
        return {"path": asset["href"], "byteLength": asset["file:size"], "crc32": asset["xue:crc32"]}

    def zarr_of(stores: list[dict]) -> dict | None:
        if not stores:
            return None
        if "xue:segment" in stores[0]:
            # By the field, which sorts chronologically, not by key order.
            segments = [as_store(asset) for asset in sorted(stores, key=lambda asset: asset["xue:segment"])]
            return {"byteLength": sum(segment["byteLength"] for segment in segments), "segments": segments}
        (store,) = stores
        return as_store(store)

    def deliveries(entry: dict, tier_assets: list[dict]) -> None:
        containers = [asset for asset in tier_assets if asset["xue:kind"] == "container"]
        if containers:
            (container,) = containers
            entry.update(path=container["href"], byteLength=container["file:size"], crc32=container["xue:crc32"])
        store = zarr_of([asset for asset in tier_assets if asset["xue:kind"] == "store"])
        if store is not None:
            entry["zarr"] = store

    bundles = []
    for bundle_id in properties["xue:bundles"]:
        # By the field alone: the key grammar is informative.
        own = [asset for asset in assets.values() if asset.get("xue:bundle") == bundle_id]
        data = [asset for asset in own if asset.get("xue:kind") in ("store", "container")]
        entry: dict = {"variable": bundle_id}
        full = [asset for asset in data if asset["xue:tier"] == "full" and not asset.get("xue:series")]
        grids = [asset["xue:bundleGrid"] for asset in full if "xue:bundleGrid" in asset]
        if grids:
            entry["grid"] = grids[0]
        deliveries(entry, full)
        variants = []
        for tier in _TIERS:
            tier_assets = [asset for asset in data if asset["xue:tier"] == tier]
            if not tier_assets:
                continue
            first = tier_assets[0]
            variant = {
                "width": first["xue:grid"]["width"],
                "height": first["xue:grid"]["height"],
                "bandwidth": first["xue:bandwidth"],
            }
            deliveries(variant, tier_assets)
            variants.append(variant)
        if variants:
            entry["variants"] = variants
        poster = next((asset for asset in own if asset["xue:kind"] == "poster"), None)
        if poster is not None:
            entry["poster"] = {
                "path": poster["href"],
                "width": poster["xue:grid"]["width"],
                "height": poster["xue:grid"]["height"],
                "byteLength": poster["file:size"],
                "crc32": poster["xue:crc32"],
                "metadataJson": json.dumps(poster["xue:metadata"]),
            }
        series = next((asset for asset in data if asset.get("xue:series")), None)
        if series is not None:
            entry["series"] = as_store(series)
        bundles.append(entry)
    manifest = {
        "schemaVersion": properties["xue:manifestSchemaVersion"],
        "model": properties["xue:model"],
        "product": properties["xue:product"],
        "runTime": properties["xue:runTime"],
        "forecastHours": properties["xue:forecastHours"],
        "bundles": bundles,
    }
    if "columns" in assets:
        manifest["columns"] = as_store(assets["columns"])
    return manifest


def _shell_view(manifest: dict) -> dict:
    """What the shell reads of a manifest: every field but the retired video
    block, with each poster's metadata parsed (its bytes are not a field)."""
    view = json.loads(json.dumps(manifest))
    for bundle in view["bundles"]:
        bundle.pop("video", None)
        if "poster" in bundle:
            bundle["poster"]["metadataJson"] = json.loads(bundle["poster"]["metadataJson"])
    return view


def _segmented_manifest() -> dict:
    def segments(name: str) -> dict:
        stores = [
            {"path": f"../../gfs.segments/{start}/{digest}/{name}", "byteLength": 7, "crc32": crc32}
            for start, digest, crc32 in (
                ("202608140600", "0a1b2c3d", "deadbeef"),
                ("202608140700", "4e5f6a7b", "feedface"),
                ("202608140800", "8c9d0e1f", "0badf00d"),
            )
        ]
        return {"byteLength": 21, "segments": stores}

    poster = _poster("cref", _metadata(grid=REGIONAL_POSTER_GRID, unit_seconds=120, count=90))
    entry = {
        "variable": "cref",
        "zarr": segments("bundles.zarr"),
        "variants": [{"width": 611, "height": 263, "bandwidth": 9, "zarr": segments("bundles.half.zarr")}],
        "poster": poster,
    }
    return _manifest([entry], model="mrms", hours=3)


class ManifestFromItemTests(unittest.TestCase):
    """Every manifest field the shell reads comes back from the Item alone
    (docs/stac.md, "Rebuilding the manifest from the Item"): bundle by
    bundle, tier by tier, segment by segment, in order."""

    def assertRoundTrips(self, manifest: dict, source: str, relative: str) -> dict:
        item = stac.run_item(manifest, "0badf00d", source=source_spec(source), manifest_relative_path=relative)
        self.assertEqual(_shell_view(_manifest_from_item(item)), _shell_view(manifest))
        return item

    def test_a_run_with_stores_containers_tiers_and_a_retired_video(self) -> None:
        self.assertRoundTrips(_gfs_manifest(), "gfs", "gfs.2026081406/manifest.json")

    def test_a_ladder_of_three_tiers(self) -> None:
        rungs = [("half", 1500), ("quarter", 750), ("eighth", 375)]
        entry = {
            "variable": "ir104",
            "zarr": {"path": "ir104.zarr", "byteLength": 170_000_000, "crc32": "760cef95"},
            "variants": [
                {
                    "width": side,
                    "height": side,
                    "bandwidth": 1_000 * side,
                    "path": f"ir104.{tier}.xue",
                    "byteLength": side,
                    "crc32": "0badf00d",
                    **(
                        {"zarr": {"path": f"ir104.{tier}.zarr", "byteLength": side, "crc32": "feedface"}}
                        if side > 375
                        else {}
                    ),
                }
                for tier, side in rungs
            ],
        }
        self.assertRoundTrips(
            _manifest([entry], model="himawari", hours=6), "himawari", "himawari.2026091703/manifest.json"
        )

    def test_a_segmented_window(self) -> None:
        item = self.assertRoundTrips(_segmented_manifest(), "mrms", "mrms.2026081406/0815/manifest.json")
        segments = [asset["xue:segment"] for key, asset in item["assets"].items() if key.startswith("cref@")]
        self.assertEqual(segments, sorted(segments), "segments are listed in ascending time order")
        # A reader orders them by xue:segment, so the keys' order is moot.
        shuffled = {**item, "assets": dict(reversed(list(item["assets"].items())))}
        self.assertEqual(_shell_view(_manifest_from_item(shuffled)), _shell_view(_segmented_manifest()))

    def test_a_manifest_href_off_its_crc32_is_refused(self) -> None:
        item = stac.run_item(
            _gfs_manifest(),
            "dbf3a790",
            source=source_spec("gfs"),
            manifest_relative_path="gfs.2026081406/manifest.json",
        )
        item["assets"]["manifest"]["xue:crc32"] = "0badf00d"
        with self.assertRaisesRegex(stac.StacError, r"\?v="):
            stac.validate_item(item)

    def test_a_projected_grid_and_a_column_store(self) -> None:
        tmp2m = {**_store_entry("tmp2m"), "grid": LAMBERT_GRID}
        prate = {**_container_entry("prate"), "grid": LAMBERT_GRID}
        source = source_spec("hrrr")
        manifest = build_bin_manifest(
            datetime(2026, 11, 5, tzinfo=UTC),
            bundles=[tmp2m, prate],
            expected_hours=18,
            model=source.manifest_model,
            product=source.product,
            require_core_variables=False,
            columns={"path": "columns.zarr", "byteLength": 99, "crc32": "c0105eed"},
        )
        self.assertRoundTrips(manifest, "hrrr", "hrrr.2026110500/manifest.json")

    def test_the_bundle_order_is_the_manifest_s(self) -> None:
        manifest = _manifest([_container_entry(name) for name in ("wind10m", "prate", "tmp2m", "hgt500")])
        item = self.assertRoundTrips(manifest, "gfs", "gfs.2026081406/manifest.json")
        self.assertEqual(item["properties"]["xue:bundles"], ["wind10m", "prate", "tmp2m", "hgt500"])

    def test_the_committed_fixtures_round_trip(self) -> None:
        # The live Items reach into the run's directory; rebased back beside
        # the manifest, they name what it names.
        for name, run_dir in (("gfs", "gfs.2026081406"), ("himawari", "himawari.2026120220/2210")):
            with self.subTest(name=name):
                manifest = json.loads((FIXTURES / "stac" / f"{name}.manifest.json").read_text(encoding="utf-8"))
                live = json.loads((FIXTURES / "stac" / f"{name}.item.json").read_text(encoding="utf-8"))
                item = stac.relocate_item(live, from_dir=name, to_dir=run_dir)
                self.assertEqual(_shell_view(_manifest_from_item(item)), _shell_view(manifest))
        manifest = json.loads((FIXTURES / "stac" / "case.manifest.json").read_text(encoding="utf-8"))
        item = json.loads((FIXTURES / "stac" / "case.item.json").read_text(encoding="utf-8"))
        self.assertEqual(_shell_view(_manifest_from_item(item)), _shell_view(manifest))
        row = json.loads((FIXTURES / "stac" / "case.row.json").read_text(encoding="utf-8"))
        for field in stac.CASE_ROW_FIELDS:
            if field in row:
                self.assertEqual(item["properties"][f"xue:{field}"], row[field])

    def test_the_committed_fixtures_are_what_the_script_writes(self) -> None:
        from tests import prepare_stac_fixture

        for name, data in prepare_stac_fixture.fixtures().items():
            with self.subTest(name=name):
                self.assertEqual(
                    (FIXTURES / "stac" / name).read_bytes(),
                    data,
                    "regenerate with tests/prepare_stac_fixture.py and commit the diff",
                )


@unittest.skipIf(pystac is None, "pystac is not installed")
class PystacRoundTripTests(unittest.TestCase):
    def test_pystac_reads_what_is_written(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="xue-stac-pystac-"))
        self.addCleanup(shutil.rmtree, root, True)
        manifest_path = root / "gfs.2026081406" / "manifest.json"
        manifest_path.parent.mkdir()
        manifest_path.write_text(json.dumps(_gfs_manifest()), encoding="utf-8")
        stac.write_run_documents(root, source=source_spec("gfs"), manifest_path=manifest_path)
        catalog = pystac.Catalog.from_file(str(root / "catalog.json"))
        collection = catalog.get_child("gfs")
        assert collection is not None
        items = list(collection.get_items())
        self.assertEqual([item.id for item in items], ["gfs.2026081406"])
        self.assertEqual(items[0].assets["tmp2m"].media_type, stac.ZARR_MEDIA_TYPE)
        self.assertEqual(items[0].bbox, [-180.0, -90.0, 180.0, 90.0])
        # Walked from the Collection, the Item is the live one, and its
        # assets resolve into the run directory.
        self.assertEqual(items[0].get_self_href(), str(root / "gfs" / "item.json"))
        self.assertEqual(items[0].assets["tmp2m"].get_absolute_href(), str(root / "gfs.2026081406" / "tmp2m.zarr"))

    def test_pystac_reads_a_point_product(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="xue-stac-pystac-point-"))
        self.addCleanup(shutil.rmtree, root, True)
        index_path = root / "tc/2026/09/12/tc.2026091206" / "index.json"
        index_path.parent.mkdir(parents=True)
        index_path.write_bytes(
            encode_json(json.loads((FIXTURES / "tc/expected/index.json").read_text(encoding="utf-8")))
        )
        stac.write_point_product_documents(root, product="tc", index_path=index_path)
        catalog = pystac.Catalog.from_file(str(root / "catalog.json"))
        collection = catalog.get_child("tc")
        assert collection is not None
        self.assertEqual(collection.license, "other")
        items = list(collection.get_items())
        self.assertEqual([item.id for item in items], ["tc.2026091206"])
        self.assertEqual(items[0].assets["index"].media_type, stac.JSON_MEDIA_TYPE)
        self.assertEqual(
            items[0].assets["index"].get_absolute_href().split("?")[0],
            str(root / "tc/2026/09/12/tc.2026091206" / "index.json"),
        )


if __name__ == "__main__":
    unittest.main()
