from __future__ import annotations

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from tests._support import TempRoot
from xuebuild.discover import bundle_input_ids, published_bundle_ids
from xuebuild.errors import ConversionError, ManifestError, XueError
from xuebuild.grid import GridInfo, crop_grid
from xuebuild.manifest import build_bin_manifest, validate_bin_manifest
from xuebuild.reproject import LambertConformal, ProjectedGrid
from xuebuild.showcase import (
    LOCALES,
    OBSERVATION_ROOT_ENV,
    TIMELINES,
    ShowcaseError,
    _check_part_references,
    _check_wind_references,
    _grid_extent,
    build_catalog_entry,
    collect_catalog,
    load_case,
    load_cases,
    parse_case,
    refresh_sidecar,
    validate_catalog_entry,
    write_catalog,
)
from xuebuild.sources import source_spec

PRODUCTION_GRID = GridInfo(1440, 721, -180.0, 90.0, 0.25, -0.25)
CASES_DIRECTORY = Path(__file__).resolve().parent.parent / "showcase" / "cases"


def localized(text: str) -> dict[str, str]:
    """The same text under every locale a case must carry."""
    return {locale: text for locale in LOCALES}


def observation_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": "demo-observation",
        "title": localized("Demo"),
        "summary": localized("Demo summary"),
        "model": "cma",
        "dataset": "event/series.nc",
        "hours": 24,
        "bbox": [105.0, 14.0, 130.0, 34.0],
        "variables": ["cref"],
    }
    payload.update(overrides)
    return payload


def fetched_observation_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": "demo-window",
        "title": localized("Demo"),
        "summary": localized("Demo summary"),
        "model": "mrms",
        "run": "2021082912",
        "hours": 12,
        "bbox": [-95.0, 27.0, -85.0, 33.0],
        "variables": ["cref"],
    }
    payload.update(overrides)
    return payload


def woof_payload(**overrides: object) -> dict[str, object]:
    """A forecast built from a local dataset: the WOOF nest has no feed, so
    its case names the directory the ``wrf-series`` tool wrote and no run."""
    payload: dict[str, object] = {
        "id": "demo-nest",
        "title": localized("Demo"),
        "summary": localized("Demo summary"),
        "model": "woof",
        "dataset": "woof/fuji-2026-10-10/",
        "hours": 12,
        "bbox": [138.54, 35.22, 138.93, 35.52],
        "variables": ["wind10m", "tmpsfc", "tmp2m", "prate"],
        "defaultVariable": "tmpsfc",
    }
    payload.update(overrides)
    return payload


def case_payload(**overrides: object) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": "demo-case",
        "title": localized("Demo"),
        "summary": localized("Demo summary"),
        "model": "gfs",
        "run": "2021071800",
        "hours": 24,
        "bbox": [105.0, 28.0, 122.0, 42.0],
        "variables": ["prate", "wind10m"],
        "defaultVariable": "prate",
    }
    payload.update(overrides)
    return payload


class CropGridTest(unittest.TestCase):
    def test_window_covers_the_requested_box(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (105.0, 28.0, 122.0, 42.0))
        self.assertLessEqual(grid.first_longitude, 105.0)
        self.assertGreaterEqual(grid.first_longitude + (grid.width - 1) * 0.25, 122.0)
        self.assertGreaterEqual(grid.first_latitude, 42.0)
        self.assertLessEqual(grid.first_latitude + (grid.height - 1) * -0.25, 28.0)
        self.assertFalse(grid.wraps)
        self.assertEqual(grid.source_shape, (721, 1440))

    def test_window_is_the_smallest_one_that_covers_the_box(self) -> None:
        # Edges landing exactly on cell centers need no extra cell.
        grid = crop_grid(PRODUCTION_GRID, (100.0, 20.0, 110.0, 30.0))
        self.assertEqual((grid.width, grid.height), (41, 41))
        self.assertEqual((grid.first_longitude, grid.first_latitude), (100.0, 30.0))

    def test_crop_matches_a_plain_numpy_window(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (105.0, 28.0, 122.0, 42.0))
        plane = np.arange(1440 * 721, dtype=np.float64).reshape(721, 1440)
        window = grid.crop.take(plane)
        column = int(round((grid.first_longitude + 180.0) / 0.25))
        row = int(round((90.0 - grid.first_latitude) / 0.25))
        self.assertTrue(np.array_equal(window, plane[row : row + grid.height, column : column + grid.width]))

    def test_antimeridian_window_stays_contiguous(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (170.0, -20.0, -170.0, 10.0))
        self.assertEqual(grid.width, 81)
        self.assertEqual(grid.first_longitude, 170.0)
        plane = np.arange(1440 * 721, dtype=np.float64).reshape(721, 1440)
        window = grid.crop.take(plane)
        self.assertEqual(window.shape, (grid.height, grid.width))
        # The seam is where the source's last column meets its first.
        self.assertEqual(window[0, 39], plane[grid.crop.row_start, 1439])
        self.assertEqual(window[0, 40], plane[grid.crop.row_start, 0])

    def test_full_width_band_keeps_wrapping(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (-180.0, -30.0, 180.0, 30.0))
        self.assertEqual(grid.width, 1440)
        self.assertEqual(grid.first_longitude, -180.0)
        self.assertTrue(grid.wraps)

    def test_window_clamps_to_a_regional_source(self) -> None:
        # A box hanging off the source keeps the overlap, not the request.
        regional = GridInfo(100, 50, 100.0, 40.0, 0.25, -0.25)
        grid = crop_grid(regional, (90.0, 20.0, 110.0, 50.0))
        self.assertEqual((grid.first_longitude, grid.first_latitude), (100.0, 40.0))
        self.assertEqual((grid.width, grid.height), (41, 50))

    def test_regional_grid_past_the_antimeridian_is_cropped_in_its_own_copy_of_the_world(self) -> None:
        # A Himawari disk on plate carrée: 80.7 to 200.7 at 0.04°, not wrapping.
        disk = GridInfo(3000, 3000, 80.7, 60.0, 0.04, -0.04)
        self.assertFalse(disk.wraps)
        # A box spelled west of -180 lands on the disk's eastern columns...
        east = crop_grid(disk, (-170.0, 0.0, -160.0, 10.0))
        self.assertEqual(east.crop.column_start, 2732)
        self.assertEqual(east.width, 252)
        self.assertEqual(east.first_longitude, -170.02)
        # ...the same box spelled past 180 is the same window...
        self.assertEqual(crop_grid(disk, (190.0, 0.0, 200.0, 10.0)).crop, east.crop)
        # ...a box just west of the origin clamps to it rather than reading
        # as almost a whole world east, and one east of the disk misses it.
        west = crop_grid(disk, (70.0, 0.0, 90.0, 10.0))
        self.assertEqual((west.crop.column_start, west.first_longitude), (0, 80.7))
        with self.assertRaises(ConversionError):
            crop_grid(disk, (-150.0, 0.0, -100.0, 10.0))

    def test_column_roll_survives_the_crop(self) -> None:
        gaussian = GridInfo(3072, 1536, -180.0, 89.91, 360 / 3072, -0.1171875, column_roll=1536)
        grid = crop_grid(gaussian, (-100.0, 20.0, -60.0, 50.0))
        self.assertEqual(grid.column_roll, 1536)
        self.assertEqual(grid.crop.source_width, 3072)

    def test_rejects_a_box_a_regional_source_cannot_serve(self) -> None:
        regional = GridInfo(100, 50, 100.0, 40.0, 0.25, -0.25)
        with self.assertRaises(ConversionError):
            crop_grid(regional, (170.0, 20.0, -170.0, 30.0))
        with self.assertRaises(ConversionError):
            crop_grid(regional, (0.0, 20.0, 20.0, 30.0))

    def test_rejects_invalid_boxes(self) -> None:
        for bbox in [(105.0, 42.0, 122.0, 28.0), (105.0, -100.0, 122.0, 42.0), (105.0, 28.0, 122.0, 95.0)]:
            with self.assertRaises(ConversionError):
                crop_grid(PRODUCTION_GRID, bbox)

    def test_equal_longitudes_span_the_whole_globe(self) -> None:
        # -180 to 180 is a full turn, which is zero modulo 360, so equal
        # longitudes have to mean the whole width rather than nothing.
        for bbox in [(-180.0, -30.0, 180.0, 30.0), (105.0, -30.0, 105.0, 30.0)]:
            self.assertEqual(crop_grid(PRODUCTION_GRID, bbox).width, 1440)

    def test_a_grid_can_only_be_cropped_once(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (105.0, 28.0, 122.0, 42.0))
        with self.assertRaises(ConversionError):
            crop_grid(grid, (106.0, 29.0, 120.0, 40.0))


class BundleInputsTest(unittest.TestCase):
    def test_precipitation_resolves_per_source(self) -> None:
        self.assertEqual(bundle_input_ids(source_spec("gfs"), "prate"), ("prate",))
        self.assertEqual(bundle_input_ids(source_spec("ecmwf"), "prate"), ("tp",))
        self.assertEqual(bundle_input_ids(source_spec("sflux"), "prate"), ("prate_ave",))

    def test_wind_expands_into_both_components(self) -> None:
        self.assertEqual(bundle_input_ids(source_spec("gfs"), "wind10m"), ("ugrd10m", "vgrd10m"))

    def test_only_sflux_publishes_solar_radiation(self) -> None:
        self.assertIn("dswrf", published_bundle_ids(source_spec("sflux")))
        self.assertNotIn("dswrf", published_bundle_ids(source_spec("gfs")))

    def test_a_source_without_wind_publishes_no_wind_bundle(self) -> None:
        self.assertEqual(published_bundle_ids(source_spec("cma")), ("cref",))


class CaseDefinitionTest(unittest.TestCase):
    def test_parses_a_complete_definition(self) -> None:
        spec = parse_case(case_payload(tags=["typhoon"], eventTime="2021-07-20T08:00:00Z"))
        self.assertEqual(spec.id, "demo-case")
        self.assertEqual(spec.variables, ("prate", "wind10m"))
        self.assertEqual(spec.output_subdirectory, "showcase/demo-case")
        self.assertEqual(spec.profile, "quality")

    def test_a_case_names_its_own_zone(self) -> None:
        self.assertEqual(parse_case(case_payload(timeZone="Asia/Shanghai")).time_zone, "Asia/Shanghai")
        self.assertIsNone(parse_case(case_payload()).time_zone)
        for bad in ("Mars/Olympus_Mons", "", 9, "../etc/passwd"):
            with self.assertRaises(ShowcaseError):
                parse_case(case_payload(timeZone=bad))

    def test_variables_are_reordered_into_manifest_order(self) -> None:
        spec = parse_case(case_payload(variables=["wind10m", "prate", "tmp2m"]))
        self.assertEqual(spec.variables, ("tmp2m", "prate", "wind10m"))

    def test_rejects_a_variable_the_source_does_not_publish(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(variables=["dswrf"]))

    def test_rejects_an_hour_off_the_published_axis(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(hours=125))

    def test_rejects_a_default_variable_the_case_does_not_ship(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(defaultVariable="tmp2m"))

    def test_requires_every_ui_locale(self) -> None:
        # The UI's thirteen, held to the frontend's list by the shared fixture.
        fixture = json.loads((CASES_DIRECTORY.parent.parent / "tests" / "fixtures" / "locales.json").read_text())
        self.assertEqual(list(LOCALES), fixture)
        with self.assertRaisesRegex(ShowcaseError, "title is missing ja"):
            parse_case(case_payload(title={**localized("Demo"), "ja": ""}))
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(title={"en": "Demo"}))

    def test_keeps_a_locale_beyond_the_required(self) -> None:
        # A case translated further than the UI must reach the catalog intact.
        spec = parse_case(case_payload(title={**localized("Demo"), "pt-BR": "Exemplo"}))
        self.assertEqual(spec.title, {**localized("Demo"), "pt-BR": "Exemplo"})

    def test_rejects_a_key_that_is_not_a_locale_tag(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(title={**localized("Demo"), "Japanese": "見本"}))

    def test_rejects_an_empty_extra_locale(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(title={**localized("Demo"), "pt-BR": "  "}))

    def test_a_published_row_is_held_only_to_its_first_two_locales(self) -> None:
        # Rows on the bucket predate the wider set; the catalog keeps them.
        entry, _ = build_entry()
        entry["title"] = {"zh": "示例", "en": "Demo"}
        validate_catalog_entry(entry)
        entry["title"] = {"en": "Demo"}
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)

    def test_carries_a_timeline_it_knows_and_refuses_another(self) -> None:
        self.assertEqual(TIMELINES, ("daily", "yearly"))
        self.assertIsNone(parse_case(case_payload()).timeline)
        for timeline in TIMELINES:
            with self.subTest(timeline=timeline):
                self.assertEqual(parse_case(case_payload(timeline=timeline)).timeline, timeline)
                # The row carries it on as the definition spells it.
                entry, _ = build_entry(timeline=timeline)
                self.assertEqual(entry["timeline"], timeline)
                validate_catalog_entry(entry)
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(timeline="hourly"))
        entry, _ = build_entry()
        self.assertNotIn("timeline", entry)
        entry["timeline"] = "weekly"
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)

    def test_rejects_an_sflux_case_with_nothing_at_the_analysis_hour(self) -> None:
        # sflux publishes no PRATE record at f000, so a prate-only case has no
        # variable to key its frames by.
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(model="sflux", variables=["prate"], defaultVariable="prate"))
        parse_case(case_payload(model="sflux", variables=["prate", "wind10m"], defaultVariable="prate"))

    def test_parses_an_observation_definition(self) -> None:
        spec = parse_case(observation_payload())
        self.assertEqual(spec.model, "cma")
        self.assertEqual(spec.variables, ("cref",))
        # No cycle to fetch: the dataset file says when the series starts.
        self.assertEqual(spec.run, "")
        self.assertEqual(spec.dataset_path.name, "series.nc")

    def test_observation_dataset_resolves_against_the_configured_root(self) -> None:
        spec = parse_case(observation_payload(dataset="event/series.nc"))
        with mock.patch.dict(os.environ, {OBSERVATION_ROOT_ENV: "/data/radar"}):
            self.assertEqual(spec.dataset_path, Path("/data/radar/event/series.nc"))
        absolute = parse_case(observation_payload(dataset="/elsewhere/series.nc"))
        with mock.patch.dict(os.environ, {OBSERVATION_ROOT_ENV: "/data/radar"}):
            self.assertEqual(absolute.dataset_path, Path("/elsewhere/series.nc"))

    def test_run_and_dataset_belong_to_different_kinds_of_case(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(observation_payload(run="2026082516"))
        with self.assertRaises(ShowcaseError):
            parse_case(observation_payload(dataset=""))
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(dataset="series.nc"))

    def test_an_observation_case_has_no_published_axis_to_land_on(self) -> None:
        # 125 is off every forecast axis; an observation series has none, so
        # any positive hour is a legal declaration until the file is read.
        parse_case(observation_payload(hours=125))
        with self.assertRaises(ShowcaseError):
            parse_case(observation_payload(hours=0))

    def test_parses_a_fetched_observation_definition(self) -> None:
        # MRMS is an observation like the CMA mosaic but fetched from its
        # bucket: a case names the window's first hour as its run, the way a
        # forecast case names a cycle, and no dataset file.
        spec = parse_case(fetched_observation_payload())
        self.assertEqual(spec.model, "mrms")
        self.assertEqual(spec.run, "2021082912")
        self.assertEqual(spec.dataset, "")
        self.assertFalse(spec.from_dataset)
        self.assertTrue(parse_case(observation_payload()).from_dataset)
        self.assertFalse(parse_case(case_payload()).from_dataset)
        with self.assertRaises(ShowcaseError):
            _ = spec.dataset_path

    def test_a_fetched_observation_case_names_a_window_not_a_file(self) -> None:
        with self.assertRaises(ShowcaseError):
            parse_case(fetched_observation_payload(dataset="series.nc"))
        with self.assertRaisesRegex(ShowcaseError, "window's first hour"):
            parse_case(fetched_observation_payload(run=""))
        # Any hour is a cycle on the two-minute mosaic; the run must still be
        # a well-formed hour.
        parse_case(fetched_observation_payload(run="2021082913"))
        with self.assertRaises(XueError):
            parse_case(fetched_observation_payload(run="2021-08-29T12"))

    def test_a_fetched_observation_window_is_any_whole_number_of_hours(self) -> None:
        # 125 is off every forecast axis; a window is as long as it says.
        parse_case(fetched_observation_payload(hours=125))
        with self.assertRaises(ShowcaseError):
            parse_case(fetched_observation_payload(hours=0))

    def test_a_fetched_observation_case_ships_what_the_source_publishes(self) -> None:
        spec = parse_case(fetched_observation_payload(variables=["prate", "cref"]))
        self.assertEqual(spec.variables, ("cref", "prate"))
        with self.assertRaises(ShowcaseError):
            parse_case(fetched_observation_payload(variables=["tmp2m"]))

    def test_parses_a_forecast_built_from_a_dataset(self) -> None:
        # The WOOF nest is a forecast nothing fetches: like the CMA file
        # case it names a dataset — here the directory of one series per
        # variable — and no run, and the cycle comes out of the series.
        spec = parse_case(woof_payload())
        self.assertEqual(spec.model, "woof")
        self.assertTrue(spec.from_dataset)
        self.assertEqual(spec.run, "")
        self.assertEqual(spec.variables, ("tmp2m", "prate", "tmpsfc", "wind10m"))
        self.assertEqual(spec.default_variable, "tmpsfc")
        with mock.patch.dict(os.environ, {OBSERVATION_ROOT_ENV: "/data/observations"}):
            self.assertEqual(spec.dataset_path, Path("/data/observations/woof/fuji-2026-10-10"))
        # Its hours are still a point on the published axis, hourly to 72
        # from f001.
        parse_case(woof_payload(hours=72))
        with self.assertRaisesRegex(ShowcaseError, "not on the WOOF-WRF axis"):
            parse_case(woof_payload(hours=73))
        with self.assertRaises(ShowcaseError):
            parse_case(woof_payload(hours=0))

    def test_a_forecast_without_a_feed_names_a_dataset_not_a_run(self) -> None:
        with self.assertRaisesRegex(ShowcaseError, "has no run to name"):
            parse_case(woof_payload(run="2026101006"))
        with self.assertRaisesRegex(ShowcaseError, "dataset must name"):
            parse_case(woof_payload(dataset=""))
        with self.assertRaisesRegex(ShowcaseError, "dataset must name"):
            parse_case({key: value for key, value in woof_payload().items() if key != "dataset"})
        # A fetched forecast still names a cycle and never a dataset.
        with self.assertRaisesRegex(ShowcaseError, "names a dataset; ECMWF-HRES is fetched"):
            parse_case(case_payload(model="ifshres", dataset="ifshres/run/"))

    def test_definition_file_must_be_named_after_its_id(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "other-name.json"
            path.write_text(json.dumps(case_payload()), encoding="utf-8")
            with self.assertRaises(ShowcaseError):
                load_case(path)

    def test_shipped_case_definitions_are_valid(self) -> None:
        specs = load_cases(CASES_DIRECTORY)
        self.assertTrue(specs)
        self.assertEqual(len({spec.id for spec in specs}), len(specs))


def build_entry(**overrides: object) -> tuple[dict[str, object], dict[str, object]]:
    """A catalog row for the demo case, as if built, plus its manifest."""
    spec = parse_case(case_payload(**overrides))
    grid = crop_grid(PRODUCTION_GRID, spec.bbox)
    manifest = build_bin_manifest(
        __import__("datetime").datetime(2021, 7, 18, tzinfo=__import__("datetime").UTC),
        bundles=[
            {"variable": "prate", "path": "prate.xue", "byteLength": 32, "crc32": "00000000"},
            {"variable": "wind10m", "path": "wind10m.xue", "byteLength": 64, "crc32": "00000001"},
        ],
        expected_hours=spec.hours,
        require_core_variables=False,
    )
    entry = build_catalog_entry(
        spec,
        manifest,
        json.dumps(manifest).encode(),
        {"byteLength": 96, "grid": grid.metadata()},
    )
    return entry, manifest


class CatalogEntryTest(unittest.TestCase):
    def test_entry_describes_the_cropped_case(self) -> None:
        entry, _ = build_entry()
        self.assertEqual(entry["manifestPath"], "showcase/demo-case/manifest.json")
        self.assertEqual(entry["variables"], ["prate", "wind10m"])
        self.assertEqual(entry["modelId"], "gfs")
        self.assertEqual(entry["model"], "GFS")
        # The data extent covers the requested box, rounded out to whole cells.
        west, south, east, north = entry["dataBbox"]
        self.assertLessEqual(west, 105.0)
        self.assertGreaterEqual(east, 122.0)
        self.assertLessEqual(south, 28.0)
        self.assertGreaterEqual(north, 42.0)

    def test_rejects_a_manifest_outside_the_case_directory(self) -> None:
        entry, _ = build_entry()
        entry["manifestPath"] = "showcase/other/manifest.json"
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)

    def test_grid_extent_of_an_antimeridian_window(self) -> None:
        grid = crop_grid(PRODUCTION_GRID, (170.0, -20.0, -170.0, 10.0))
        west, south, east, north = _grid_extent(grid.metadata())
        self.assertEqual(west, 170.0)
        self.assertEqual(east, -170.0)
        self.assertLessEqual(south, -20.0)
        self.assertGreaterEqual(north, 10.0)

    def test_grid_extent_of_a_projected_window(self) -> None:
        cone = LambertConformal(6371229.0, 38.5, 38.5, 38.5, -97.5)
        whole = ProjectedGrid(cone, 1799, 1059, -2697520.143, 1586693.847, 3000.0, -3000.0)
        box = (-105.0, 35.0, -95.0, 42.0)
        window = crop_grid(GridInfo.projected(whole), box)
        west, south, east, north = _grid_extent(window.metadata())
        self.assertEqual([west, south, east, north], [round(value, 6) for value in window.projection.footprint()])
        self.assertLessEqual(west, box[0])
        self.assertGreaterEqual(east, box[2])
        self.assertLessEqual(south, box[1])
        self.assertGreaterEqual(north, box[3])


class ViewBlockTest(unittest.TestCase):
    """The camera a case opens on: validated on the way in, carried onto the
    catalog row as written."""

    VIEW = {"center": [138.73, 35.36], "zoom": 11.6, "pitch": 62, "bearing": -35, "terrain": 1.5}

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(woof_payload(view=self.VIEW))
        self.assertEqual(spec.view, self.VIEW)
        # The two required keys alone are a view; a flat view says so.
        self.assertEqual(
            parse_case(case_payload(view={"center": [0, 0], "zoom": 3})).view, {"center": [0, 0], "zoom": 3}
        )
        self.assertEqual(
            parse_case(case_payload(view={"center": [0, 0], "zoom": 3, "terrain": False})).view["terrain"], False
        )
        self.assertIsNone(parse_case(case_payload()).view)

    def test_a_malformed_view_is_refused(self) -> None:
        for bad in (
            [138.73, 35.36],
            {"zoom": 11.6},
            {"center": [138.73], "zoom": 11.6},
            {"center": [181.0, 35.36], "zoom": 11.6},
            {"center": [138.73, 91.0], "zoom": 11.6},
            {"center": ["138.73", 35.36], "zoom": 11.6},
            {"center": [138.73, 35.36], "zoom": 23},
            {"center": [138.73, 35.36], "zoom": -1},
            {"center": [138.73, 35.36], "zoom": float("nan")},
            {"center": [138.73, 35.36], "zoom": 11.6, "pitch": 86},
            {"center": [138.73, 35.36], "zoom": 11.6, "bearing": 181},
            {"center": [138.73, 35.36], "zoom": 11.6, "terrain": 0},
            {"center": [138.73, 35.36], "zoom": 11.6, "terrain": -1},
            {"center": [138.73, 35.36], "zoom": 11.6, "terrain": True},
            {"center": [138.73, 35.36], "zoom": True},
            {"center": [138.73, 35.36], "zoom": 11.6, "roll": 0},
        ):
            with self.subTest(view=bad), self.assertRaises(ShowcaseError):
                parse_case(woof_payload(view=bad))

    def test_the_catalog_row_carries_it_verbatim(self) -> None:
        entry, _ = build_entry(view=self.VIEW)
        self.assertEqual(entry["view"], self.VIEW)
        validate_catalog_entry(entry)
        entry["view"] = {"center": [0, 0]}
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)
        without, _ = build_entry()
        self.assertNotIn("view", without)

    def test_the_view_may_open_a_volume_the_case_ships(self) -> None:
        variables = ["tmpsfc", "wind10m", "cloud3d"]
        view = {**self.VIEW, "volume": "cloud3d"}
        spec = parse_case(woof_payload(variables=variables, view=view))
        self.assertEqual(spec.view, view)
        self.assertEqual(spec.view["volume"], "cloud3d")

    def test_a_view_volume_must_be_a_volume_bundle_among_the_variables(self) -> None:
        # Shipped as a 2D field, not a volume.
        with self.assertRaisesRegex(ShowcaseError, "view.volume must be one of the volume bundles"):
            parse_case(woof_payload(variables=["tmpsfc", "cloud3d"], view={**self.VIEW, "volume": "tmpsfc"}))
        # A volume bundle the case does not ship.
        with self.assertRaisesRegex(ShowcaseError, "not among the case's variables"):
            parse_case(woof_payload(variables=["tmpsfc", "wind10m"], view={**self.VIEW, "volume": "cloud3d"}))
        for bad in (3, None, True, ["cloud3d"], "", "CLOUD3D"):
            with self.subTest(volume=bad), self.assertRaises(ShowcaseError):
                parse_case(woof_payload(variables=["tmpsfc", "cloud3d"], view={**self.VIEW, "volume": bad}))

    def test_the_catalog_row_holds_the_volume_to_its_variables(self) -> None:
        entry, _ = build_entry(view=self.VIEW)
        entry["view"] = {**self.VIEW, "volume": "cloud3d"}
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)
        entry["variables"] = [*entry["variables"], "cloud3d"]
        validate_catalog_entry(entry)


class RefreshSidecarTest(TempRoot, unittest.TestCase):
    """A built case's row rewritten from its definition, bundles untouched."""

    root_prefix = "xue-showcase-refresh-"

    def setUp(self) -> None:
        super().setUp()
        entry, manifest = build_entry()
        case_dir = self.root / "showcase" / "demo-case"
        case_dir.mkdir(parents=True)
        (case_dir / "manifest.json").write_bytes(json.dumps(manifest).encode())
        (case_dir / "case.json").write_text(json.dumps(entry), encoding="utf-8")
        self.entry = entry

    def test_prose_and_tags_follow_the_definition(self) -> None:
        spec = parse_case(
            case_payload(
                title={**localized("Demo"), "ja": "見本"},
                summary=localized("Corrected"),
                tags=["typhoon"],
                credit="NOAA GFS",
                eventTime="2021-07-20T08:00:00Z",
                timeZone="Asia/Shanghai",
                defaultVariable="wind10m",
            )
        )
        refreshed = refresh_sidecar(spec, self.root)
        on_disk = json.loads((self.root / "showcase" / "demo-case" / "case.json").read_text(encoding="utf-8"))
        self.assertEqual(refreshed, on_disk)
        self.assertEqual(on_disk["title"]["ja"], "見本")
        self.assertEqual(on_disk["summary"]["en"], "Corrected")
        self.assertEqual(
            (on_disk["tags"], on_disk["credit"], on_disk["eventTime"]),
            (["typhoon"], "NOAA GFS", "2021-07-20T08:00:00Z"),
        )
        self.assertEqual(on_disk["defaultVariable"], "wind10m")
        self.assertEqual(on_disk["timeZone"], "Asia/Shanghai")
        # Everything that names the bytes is as built.
        for key in ("manifestCrc32", "byteLength", "bbox", "dataBbox", "grid", "variables", "run", "runTime"):
            self.assertEqual(on_disk[key], self.entry[key])
        # A field the definition dropped leaves the row.
        refresh_sidecar(parse_case(case_payload()), self.root)
        on_disk = json.loads((self.root / "showcase" / "demo-case" / "case.json").read_text(encoding="utf-8"))
        self.assertNotIn("tags", on_disk)
        self.assertNotIn("credit", on_disk)
        self.assertNotIn("timeZone", on_disk)
        # And the catalog collects the refreshed row.
        catalog = collect_catalog(self.root)
        self.assertEqual(catalog["cases"][0]["summary"]["en"], "Demo summary")

    def test_the_catalog_writes_its_stac_face(self) -> None:
        # showcase.json and, beside it, the STAC documents derived from the
        # same rows: one Item per case next to its manifest, the showcase
        # Collection, the root catalog (docs/stac.md).
        write_catalog(self.root)
        item = json.loads((self.root / "showcase" / "demo-case" / "item.json").read_text(encoding="utf-8"))
        collection = json.loads((self.root / "showcase" / "collection.json").read_text(encoding="utf-8"))
        catalog = json.loads((self.root / "catalog.json").read_text(encoding="utf-8"))
        self.assertEqual(item["id"], "demo-case")
        self.assertEqual(item["bbox"], self.entry["dataBbox"])
        self.assertEqual(item["assets"]["manifest"]["href"], f"manifest.json?v={self.entry['manifestCrc32']}")
        self.assertEqual(
            [link["href"] for link in collection["links"] if link["rel"] == "item"], ["demo-case/item.json"]
        )
        self.assertIn("showcase/collection.json", [link["href"] for link in catalog["links"]])
        items = json.loads((self.root / "showcase" / "items.json").read_text(encoding="utf-8"))
        self.assertEqual([feature["id"] for feature in items["features"]], ["demo-case"])
        self.assertEqual(
            items["features"][0]["assets"]["manifest"]["href"],
            f"demo-case/manifest.json?v={self.entry['manifestCrc32']}",
        )

    def test_a_renamed_source_id_is_carried_onto_the_row(self) -> None:
        # The bytes are identified by the manifest's model string; the
        # shorthand the shell derives from it follows the definition, so a
        # case built under a source's old id refreshes onto the new one.
        stale = {**self.entry, "modelId": "gfs-old"}
        (self.root / "showcase" / "demo-case" / "case.json").write_text(json.dumps(stale), encoding="utf-8")
        refreshed = refresh_sidecar(parse_case(case_payload()), self.root)
        self.assertEqual((refreshed["modelId"], refreshed["model"]), ("gfs", "GFS"))

    def test_a_definition_that_moved_on_needs_a_rebuild(self) -> None:
        for overrides in (
            {"hours": 48},
            {"bbox": [100.0, 20.0, 120.0, 40.0]},
            {"variables": ["prate"]},
            {"run": "2021071900"},
            {"model": "ecmwf"},
        ):
            with self.assertRaisesRegex(ShowcaseError, "rebuild"):
                refresh_sidecar(parse_case(case_payload(**overrides)), self.root)
        with self.assertRaisesRegex(ShowcaseError, "not built"):
            refresh_sidecar(parse_case(case_payload(id="other-case")), self.root)


class RestrictedManifestTest(unittest.TestCase):
    """A case manifest ships only its event's bundles; a run manifest must
    still carry the core pair."""

    def payload(self) -> dict[str, object]:
        return build_bin_manifest(
            __import__("datetime").datetime(2021, 7, 18, tzinfo=__import__("datetime").UTC),
            bundles=[{"variable": "prate", "path": "prate.xue", "byteLength": 32, "crc32": "00000000"}],
            expected_hours=24,
            require_core_variables=False,
        )

    def test_a_case_manifest_may_omit_the_core_pair(self) -> None:
        validate_bin_manifest(self.payload(), expected_hours=24, require_core_variables=False)

    def test_a_run_manifest_may_not(self) -> None:
        with self.assertRaises(ManifestError):
            validate_bin_manifest(self.payload(), expected_hours=24)


class ThumbnailTest(unittest.TestCase):
    """A case's picture: named for its bytes in the definition, carried onto
    the row, and checked against the file when the catalog is written."""

    NAME = "thumbnail.0badf00d.webp"

    def test_the_definition_names_it_and_the_row_carries_it(self) -> None:
        self.assertEqual(parse_case(case_payload(thumbnail=self.NAME)).thumbnail, self.NAME)
        entry, _ = build_entry(thumbnail=self.NAME)
        self.assertEqual(entry["thumbnail"], self.NAME)
        self.assertNotIn("thumbnail", build_entry()[0])

    def test_another_name_is_refused(self) -> None:
        for name in (
            "thumbnail.webp",
            "thumbnail.0BADF00D.webp",
            "a/thumbnail.0badf00d.webp",
            "thumbnail.0badf00d.png",
            1,
        ):
            with self.subTest(name=name), self.assertRaises(ShowcaseError):
                parse_case(case_payload(thumbnail=name))

    def test_the_file_must_be_the_one_its_name_says(self) -> None:
        from xuebuild.showcase import _check_thumbnail, crc32_hex

        data = b"RIFF\x04\x00\x00\x00WEBP"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            case = root / "showcase" / "demo-case"
            case.mkdir(parents=True)
            right = f"thumbnail.{crc32_hex(data)}.webp"
            with self.assertRaises(ShowcaseError):
                _check_thumbnail(root, {"id": "demo-case", "thumbnail": right})
            for name in (right, self.NAME):
                (case / name).write_bytes(data)
            _check_thumbnail(root, {"id": "demo-case", "thumbnail": right})
            with self.assertRaises(ShowcaseError):
                _check_thumbnail(root, {"id": "demo-case", "thumbnail": self.NAME})


if __name__ == "__main__":
    unittest.main()


class RadarOverlayTest(unittest.TestCase):
    """A case's single-site radar block: checked in the definition, carried
    onto the row, and measured from the built window at catalog time."""

    RADAR = {"window": "radar/index.json", "defaultSite": "GWX", "defaultProduct": "n0g"}

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(case_payload(radar=dict(self.RADAR)))
        self.assertEqual(spec.radar, self.RADAR)
        entry, _ = build_entry(radar=dict(self.RADAR))
        self.assertEqual(entry["radar"], self.RADAR)

    def test_a_malformed_block_is_refused(self) -> None:
        for radar in (
            {**self.RADAR, "window": "../other/index.json"},
            {**self.RADAR, "window": "/radar/index.json"},
            {**self.RADAR, "window": "radar/manifest.json"},
            {**self.RADAR, "defaultSite": "KGWX"},
            {**self.RADAR, "defaultProduct": "n0q"},
            {**self.RADAR, "extra": 1},
            "radar/index.json",
        ):
            with self.subTest(radar=radar), self.assertRaises(ShowcaseError):
                parse_case(case_payload(radar=radar))

    def test_the_catalog_measures_the_built_window(self) -> None:
        from tests.prepare_nexrad_golden import build_case_window
        from xuebuild.common import crc32_hex
        from xuebuild.showcase import _catalog_radar

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            entry = {"id": "demo-case", "radar": dict(self.RADAR)}
            with self.assertRaises(ShowcaseError):
                _catalog_radar(root, entry)  # not built yet
            build_case_window(root / "showcase" / "demo-case" / "radar")
            block = _catalog_radar(root, entry)
            data = (root / "showcase" / "demo-case" / self.RADAR["window"]).read_bytes()
            self.assertEqual(block["byteLength"], len(data))
            self.assertEqual(block["crc32"], crc32_hex(data))
            with self.assertRaises(ShowcaseError):
                _catalog_radar(root, {"id": "demo-case", "radar": {**self.RADAR, "defaultSite": "NQA"}})


class FireOverlayTest(unittest.TestCase):
    """A case's fire block: checked in the definition, carried onto the
    row, and measured from the built round at catalog time."""

    FIRE = {"window": "fire/index.json"}

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(case_payload(fire=dict(self.FIRE)))
        self.assertEqual(spec.fire, self.FIRE)
        entry, _ = build_entry(fire=dict(self.FIRE))
        self.assertEqual(entry["fire"], self.FIRE)

    def test_a_malformed_block_is_refused(self) -> None:
        for fire in (
            {"window": "../other/index.json"},
            {"window": "/fire/index.json"},
            {"window": "fire/latest-fire.json"},
            {**self.FIRE, "extra": 1},
            "fire/index.json",
        ):
            with self.subTest(fire=fire), self.assertRaises(ShowcaseError):
                parse_case(case_payload(fire=fire))

    def test_the_catalog_measures_the_built_round(self) -> None:
        import shutil

        from tests.prepare_fire_golden import ROUNDS, build_rounds
        from xuebuild.common import crc32_hex
        from xuebuild.fire.schema import parse_round, round_directory
        from xuebuild.showcase import _catalog_fire

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            entry = {"id": "demo-case", "fire": dict(self.FIRE)}
            with self.assertRaises(ShowcaseError):
                _catalog_fire(root, entry)  # not built yet
            built = root / "built"
            build_rounds(built)
            target = root / "showcase" / "demo-case" / "fire"
            shutil.copytree(built / round_directory(parse_round(ROUNDS[0])), target)
            block = _catalog_fire(root, entry)
            data = (target / "index.json").read_bytes()
            self.assertEqual(block, {**self.FIRE, "byteLength": len(data), "crc32": crc32_hex(data)})
            (target / "viirs-snpp.jsonl").unlink()
            with self.assertRaises(ShowcaseError):
                _catalog_fire(root, entry)  # a sensor file is missing


class ImageryTest(unittest.TestCase):
    """A case's GIBS picture: one of the shell's layers, carried onto the row."""

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(case_payload(imagery={"layer": "noaa21-fc"}))
        self.assertEqual(spec.imagery, {"layer": "noaa21-fc"})
        entry, _ = build_entry(imagery={"layer": "noaa21-fc"})
        self.assertEqual(entry["imagery"], {"layer": "noaa21-fc"})

    def test_another_platform_stands_in_on_named_days(self) -> None:
        imagery = {"layer": "noaa21-fc", "days": {"2026-10-13": "terra-721", "2026-10-09": "noaa20-fc"}}
        spec = parse_case(case_payload(imagery=imagery))
        self.assertEqual(list(spec.imagery["days"]), ["2026-10-09", "2026-10-13"])
        entry, _ = build_entry(imagery=imagery)
        self.assertEqual(entry["imagery"], imagery)

    def test_an_unknown_picture_is_refused(self) -> None:
        for imagery in (
            {"layer": "goes"},
            {"layer": "snpp", "date": "2026-10-10"},
            "snpp",
            {"days": {"2026-10-13": "terra"}},
            {"layer": "snpp", "days": {}},
            {"layer": "snpp", "days": {"2026-10-13": "goes"}},
            {"layer": "snpp", "days": {"2026-13-01": "terra"}},
            {"layer": "snpp", "days": {"20261013": "terra"}},
        ):
            with self.subTest(imagery=imagery), self.assertRaises(ShowcaseError):
                parse_case(case_payload(imagery=imagery))


class WindTest(unittest.TestCase):
    """A case's borrowed wind: another case's id, carried onto the row and
    held against the catalog."""

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(case_payload(wind={"case": "other-case"}))
        self.assertEqual(spec.wind, {"case": "other-case"})
        entry, _ = build_entry(wind={"case": "other-case"})
        self.assertEqual(entry["wind"], {"case": "other-case"})

    def test_a_malformed_block_is_refused(self) -> None:
        for wind in (
            {},
            {"case": ""},
            {"case": "Other Case"},
            {"case": "demo-case"},
            {"case": "x", "bundle": "u"},
            "x",
        ):
            with self.subTest(wind=wind), self.assertRaises(ShowcaseError):
                parse_case(case_payload(wind=wind))

    def test_the_named_case_must_ship_the_wind(self) -> None:
        borrower = {"id": "satellite", "variables": ["ir039"], "wind": {"case": "reanalysis"}}
        _check_wind_references([borrower, {"id": "reanalysis", "variables": ["tmp2m", "wind10m"]}])
        with self.assertRaises(ShowcaseError):
            _check_wind_references([borrower])  # not in the catalog
        with self.assertRaises(ShowcaseError):
            _check_wind_references([borrower, {"id": "reanalysis", "variables": ["tmp2m"]}])


class ContextTest(unittest.TestCase):
    """A case's context lines and areas: the block checked in the
    definition, the file when the catalog is written."""

    CONTEXT = {"file": "context/context.geojson", "credit": "© OpenStreetMap contributors (ODbL)"}
    BBOX = [105.0, 28.0, 122.0, 42.0]

    @staticmethod
    def collection(*features: dict[str, object]) -> bytes:
        return json.dumps({"type": "FeatureCollection", "features": list(features)}).encode()

    @staticmethod
    def feature(kind: object, geometry: dict[str, object]) -> dict[str, object]:
        return {"type": "Feature", "properties": {"kind": kind}, "geometry": geometry}

    LINE = {"type": "LineString", "coordinates": [[110.0, 30.0], [111.0, 31.0]]}
    AREA = {"type": "Polygon", "coordinates": [[[110.0, 30.0], [111.0, 30.0], [111.0, 31.0], [110.0, 30.0]]]}

    def test_the_definition_carries_it(self) -> None:
        spec = parse_case(case_payload(context=dict(self.CONTEXT)))
        self.assertEqual(spec.context, self.CONTEXT)
        entry, _ = build_entry(context=dict(self.CONTEXT))
        self.assertEqual(entry["context"], self.CONTEXT)

    def test_a_malformed_block_is_refused(self) -> None:
        for context in (
            {"file": "context/context.json", "credit": "OSM"},
            {"file": "/context.geojson", "credit": "OSM"},
            {"file": "../other/context.geojson", "credit": "OSM"},
            {"file": "context.geojson"},
            {"file": "context.geojson", "credit": " "},
            {"file": "context.geojson", "credit": "OSM\nODbL"},
            {"file": "context.geojson", "credit": "OSM", "extra": 1},
            "context.geojson",
        ):
            with self.subTest(context=context), self.assertRaises(ShowcaseError):
                parse_case(case_payload(context=context))

    def test_lines_and_areas_of_known_kinds_are_read(self) -> None:
        from xuebuild.showcase import read_context

        data = self.collection(
            self.feature("road", self.LINE),
            self.feature("protected-area", self.AREA),
            self.feature("border", {"type": "MultiLineString", "coordinates": [self.LINE["coordinates"]]}),
            {**self.feature("measure", self.LINE), "properties": {"kind": "measure", "label": "49.4 km"}},
        )
        self.assertEqual(len(read_context(data, self.BBOX)["features"]), 4)

    def test_a_malformed_file_is_refused(self) -> None:
        from xuebuild.showcase import read_context

        for data in (
            b"not json",
            json.dumps({"type": "Feature"}).encode(),
            self.collection(),
            self.collection(self.feature("fence", self.LINE)),
            self.collection(self.feature("road", {"type": "Point", "coordinates": [110.0, 30.0]})),
            self.collection(
                self.feature("road", {"type": "LineString", "coordinates": [[130.0, 30.0], [110.0, 30.0]]})
            ),
            self.collection(self.feature("road", {"type": "LineString", "coordinates": [[110.0, 30.0, 5.0]]})),
            self.collection(self.feature("road", {"type": "LineString", "coordinates": []})),
            self.collection(
                {**self.feature("measure", self.LINE), "properties": {"kind": "measure", "label": "x" * 41}}
            ),
            self.collection(
                {**self.feature("measure", self.LINE), "properties": {"kind": "measure", "label": "49 km\n"}}
            ),
            self.collection({**self.feature("measure", self.LINE), "properties": {"kind": "measure", "label": 49.4}}),
        ):
            with self.subTest(data=data[:80]), self.assertRaises(ValueError):
                read_context(data, self.BBOX)

    def test_the_catalog_measures_the_built_file(self) -> None:
        from xuebuild.common import crc32_hex
        from xuebuild.showcase import _catalog_context

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            entry = {"id": "demo-case", "bbox": self.BBOX, "context": dict(self.CONTEXT)}
            with self.assertRaises(ShowcaseError):
                _catalog_context(root, entry)  # not built yet
            target = root / "showcase" / "demo-case" / self.CONTEXT["file"]
            target.parent.mkdir(parents=True)
            data = self.collection(self.feature("river", self.LINE))
            target.write_bytes(data)
            block = _catalog_context(root, entry)
            self.assertEqual(block, {**self.CONTEXT, "byteLength": len(data), "crc32": crc32_hex(data)})
            target.write_bytes(self.collection(self.feature("canal", self.LINE)))
            with self.assertRaises(ShowcaseError):
                _catalog_context(root, entry)


class PartsTest(unittest.TestCase):
    """A case's parts: the cases one event is split across, checked in the
    definition and held against the catalog."""

    def parts(self) -> list[dict[str, object]]:
        return [
            {"case": "demo-case", "label": localized("Season wind")},
            {"case": "demo-smoke", "label": localized("Smoke 28 Sep")},
        ]

    def test_the_definition_carries_them(self) -> None:
        spec = parse_case(case_payload(parts=self.parts()))
        self.assertEqual(spec.parts, tuple(self.parts()))
        entry, _ = build_entry(parts=self.parts())
        self.assertEqual(entry["parts"], self.parts())
        validate_catalog_entry(entry)

    def test_a_case_without_parts_has_none(self) -> None:
        self.assertEqual(parse_case(case_payload()).parts, ())
        entry, _ = build_entry()
        self.assertNotIn("parts", entry)

    def test_a_malformed_block_is_refused(self) -> None:
        own, other = self.parts()
        for parts in (
            "demo-smoke",
            [own],  # one part is no split
            [other, {"case": "demo-wind", "label": localized("Wind")}],  # not the case itself
            [own, other, other],
            [own, {**other, "case": "Demo Smoke"}],
            [own, {**other, "label": "Smoke"}],
            [own, {**other, "label": localized("x" * 33)}],
            [own, {**other, "label": localized("two\nlines")}],
            [own, {**other, "extra": 1}],
            [own] + [{"case": f"part-{n}", "label": localized("x")} for n in range(16)],
        ):
            with self.subTest(parts=parts), self.assertRaises(ShowcaseError):
                parse_case(case_payload(parts=parts))

    def test_the_catalog_holds_one_set_per_event(self) -> None:
        lead = {"id": "demo-case", "parts": self.parts()}
        _check_part_references([lead, {"id": "demo-smoke"}])
        with self.assertRaises(ShowcaseError):
            _check_part_references([lead])  # the other part is not in the catalog
        with self.assertRaises(ShowcaseError):
            # A part that carries a set of its own.
            _check_part_references(
                [lead, {"id": "demo-smoke", "parts": [{"case": "demo-smoke"}, {"case": "demo-x"}]}, {"id": "demo-x"}]
            )
        with self.assertRaises(ShowcaseError):
            # A case claimed by two sets.
            _check_part_references(
                [lead, {"id": "demo-smoke"}, {"id": "demo-x", "parts": [{"case": "demo-x"}, {"case": "demo-smoke"}]}]
            )


class CaptionsTest(unittest.TestCase):
    """A case's captions: timed lines checked in the definition and carried
    onto the row as written."""

    def caption(self, start: str, end: str, text: str = "Ignition") -> dict[str, object]:
        return {"from": start, "to": end, "text": localized(text)}

    def captions(self) -> list[dict[str, object]]:
        return [
            self.caption("2021-07-20T00:00:00Z", "2021-07-20T03:00:00Z"),
            # Back to back: the next may start where the last one ends.
            self.caption("2021-07-20T03:00:00Z", "2021-07-20T15:00:00+08:00", "Peak"),
        ]

    def test_the_definition_carries_them(self) -> None:
        spec = parse_case(case_payload(captions=self.captions()))
        self.assertEqual(spec.captions, tuple(self.captions()))
        entry, _ = build_entry(captions=self.captions())
        self.assertEqual(entry["captions"], self.captions())
        validate_catalog_entry(entry)

    def test_a_case_without_captions_has_none(self) -> None:
        self.assertEqual(parse_case(case_payload()).captions, ())
        entry, _ = build_entry()
        self.assertNotIn("captions", entry)

    def test_a_malformed_caption_is_refused(self) -> None:
        good = self.caption("2021-07-20T00:00:00Z", "2021-07-20T03:00:00Z")
        missing_ja = {locale: "x" for locale in LOCALES if locale != "ja"}
        for captions in (
            "Ignition",
            [{**good, "text": missing_ja}],
            [{**good, "text": "Ignition"}],
            [{**good, "to": "2021-07-20T00:00:00Z"}],  # empty span
            [{**good, "from": "2021-07-20T00:00:00"}],  # no zone
            [{**good, "from": "20 July"}],
            [{**good, "extra": 1}],
            [good, self.caption("2021-07-20T02:00:00Z", "2021-07-20T05:00:00Z")],  # overlaps
            [self.caption("2021-07-20T02:00:00Z", "2021-07-20T05:00:00Z"), good],  # out of order
            [{**good, "text": localized("x" * 161)}],
            [{**good, "text": localized("two\nlines")}],
            [
                self.caption(
                    f"2021-07-{1 + n // 24:02d}T{n % 24:02d}:00:00Z", f"2021-07-{1 + n // 24:02d}T{n % 24:02d}:30:00Z"
                )
                for n in range(65)
            ],
        ):
            with self.subTest(captions=captions), self.assertRaises(ShowcaseError):
                parse_case(case_payload(captions=captions))

    def test_refresh_follows_the_definition(self) -> None:
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            entry, manifest = build_entry()
            case_dir = root / "showcase" / "demo-case"
            case_dir.mkdir(parents=True)
            (case_dir / "manifest.json").write_bytes(json.dumps(manifest).encode())
            (case_dir / "case.json").write_text(json.dumps(entry), encoding="utf-8")
            refreshed = refresh_sidecar(parse_case(case_payload(captions=self.captions())), root)
            self.assertEqual(refreshed["captions"], self.captions())
            refreshed = refresh_sidecar(parse_case(case_payload()), root)
            self.assertNotIn("captions", refreshed)


class MarkersTest(unittest.TestCase):
    """A case's markers: labelled points checked in the definition and
    carried onto the row as written."""

    MARKER = {
        "id": "ignition",
        "kind": "event",
        "lon": 110.5,
        "lat": 30.25,
        "time": "2021-07-20T03:46:00Z",
        "label": localized("Ignition"),
        "note": localized("Where it started"),
        "sources": [{"title": "Agency bulletin", "url": "https://example.org/post/1"}],
    }

    def marker(self, **overrides: object) -> dict[str, object]:
        return {**self.MARKER, **overrides}

    def place(self) -> dict[str, object]:
        place = self.marker(id="port", kind="place", lon=120, lat=40)
        del place["time"], place["sources"]
        return place

    def test_the_definition_carries_them(self) -> None:
        spec = parse_case(case_payload(markers=[self.marker(), self.place()]))
        self.assertEqual(spec.markers, (self.MARKER, self.place()))
        entry, _ = build_entry(markers=[self.marker(), self.place()])
        self.assertEqual(entry["markers"], [self.MARKER, self.place()])
        validate_catalog_entry(entry)

    def test_a_case_without_markers_has_none(self) -> None:
        self.assertEqual(parse_case(case_payload()).markers, ())
        entry, _ = build_entry()
        self.assertNotIn("markers", entry)

    def test_a_malformed_marker_is_refused(self) -> None:
        missing_ja = {locale: "x" for locale in LOCALES if locale != "ja"}
        for markers in (
            "ignition",
            [self.marker(kind="fire")],
            [self.marker(id="Ignition")],
            [self.marker(), self.marker()],  # the same id twice
            [self.marker(lon=130.0)],  # east of the box
            [self.marker(lat=float("nan"))],
            [self.marker(lat=True)],
            [self.marker(time="20 July")],
            [self.marker(time="2021-07-20T03:46:00")],  # no zone
            [self.marker(label=missing_ja)],
            [self.marker(note="Where it started")],
            [self.marker(sources=[{"title": "Bulletin", "url": "http://example.org/post/1"}])],
            [self.marker(sources=[{"title": "", "url": "https://example.org/post/1"}])],
            [self.marker(sources=[{"url": "https://example.org/post/1"}])],
            [self.marker(extra=1)],
            [self.marker(id=f"m{index}") for index in range(25)],
        ):
            with self.subTest(markers=markers), self.assertRaises(ShowcaseError):
                parse_case(case_payload(markers=markers))

    def test_the_box_may_cross_the_antimeridian(self) -> None:
        bbox = [170.0, -50.0, -170.0, -30.0]
        for lon in (175.0, -175.0):
            parse_case(case_payload(bbox=bbox, markers=[self.marker(lon=lon, lat=-40.0)]))
        with self.assertRaises(ShowcaseError):
            parse_case(case_payload(bbox=bbox, markers=[self.marker(lon=0.0, lat=-40.0)]))

    def test_a_row_is_held_to_the_two_authored_locales(self) -> None:
        # A row already on the bucket is held to zh and en, as its title is.
        entry, _ = build_entry(markers=[self.marker()])
        entry["markers"][0]["note"] = {"zh": "起火点", "en": "Where it started"}
        validate_catalog_entry(entry)
        entry["markers"][0]["note"] = {"en": "Where it started"}
        with self.assertRaises(ShowcaseError):
            validate_catalog_entry(entry)

    def test_refresh_follows_the_definition(self) -> None:
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            entry, manifest = build_entry()
            case_dir = root / "showcase" / "demo-case"
            case_dir.mkdir(parents=True)
            (case_dir / "manifest.json").write_bytes(json.dumps(manifest).encode())
            (case_dir / "case.json").write_text(json.dumps(entry), encoding="utf-8")
            refreshed = refresh_sidecar(parse_case(case_payload(markers=[self.marker()])), root)
            self.assertEqual(refreshed["markers"], [self.MARKER])
            self.assertEqual(collect_catalog(root)["cases"][0]["markers"], [self.MARKER])
            refreshed = refresh_sidecar(parse_case(case_payload()), root)
            self.assertNotIn("markers", refreshed)
