"""Every source's identity strings, in one table.

A manifest names its source by ``model`` and ``product``, the live pointer
by its file name, and a live run must carry the source's core bundles; the
shell and the STAC catalog key on the same strings, so a change to any of
them is a deploy-order change, not a rename. The per-source modules test
what is particular to each source.
"""

from __future__ import annotations

import unittest

from xuebuild.discover import published_bundle_ids
from xuebuild.sources import MODEL_CORE_BUNDLES, MODEL_PRODUCTS, SOURCES, source_spec

FORECAST_CORE = ("tmp2m", "prate")

#: source id -> (manifest model, product, live pointer, core bundles)
IDENTITIES = {
    "gfs": ("GFS", "pgrb2.0p25", "latest.json", FORECAST_CORE),
    "ecmwf": ("ECMWF", "ifs-0p25", "latest-ecmwf.json", FORECAST_CORE),
    "ifs": ("IFS", "ifs-0p1", "latest-ifs.json", FORECAST_CORE),
    "aifs": ("AIFS", "aifs-single-0p25", "latest-aifs.json", FORECAST_CORE),
    "ifshres": ("ECMWF-HRES", "ifs-hres-0p1", "latest-ifshres.json", FORECAST_CORE),
    "sflux": ("GFS-SFLUX", "sfluxgrb", "latest-sflux.json", FORECAST_CORE),
    "hrrr": ("HRRR", "wrfsfc", "latest-hrrr.json", FORECAST_CORE),
    "rrfs": ("RRFS", "2dfld.3km.conus", "latest-rrfs.json", FORECAST_CORE),
    "woofnam": ("WOOF-NAM", "awphys", "latest-woofnam.json", FORECAST_CORE),
    "gefsaero": ("GEFS-AEROSOLS", "chem-a2d-0p25", "latest-gefsaero.json", ("aod",)),
    "cmadust": ("CMA-CW-DUST", "cma-cw-dust-0p15", "latest-cmadust.json", ("dustsfc",)),
    "silam": ("SILAM", "silam-glob02", "latest-silam.json", ("pm25",)),
    "cfs": ("CFSv2", "time-grib-01", "latest-cfs.json", FORECAST_CORE),
    "iconeu": ("ICON-EU", "iconeu", "latest-iconeu.json", FORECAST_CORE),
    "arpege": ("ARPEGE", "arpege", "latest-arpege.json", FORECAST_CORE),
    # No precipitation is read yet, so the temperature alone is the core.
    "gsm": ("GSM", "gsm-gpv-1p25", "latest-gsm.json", ("tmp2m",)),
    "cmageps": ("CMA-GEPS", "cma-geps-0p25", "latest-cmageps.json", FORECAST_CORE),
    # No live feed: a forecast reached through showcase cases alone.
    "woof": ("WOOF-WRF", "nest", None, ("tmp2m",)),
    "efas": ("EFAS-v5", "hres", None, ("dis06",)),
    "efaswb": ("EFAS-v5-WB", "water_balance", None, ("dis06",)),
    "era5": ("ERA5", "reanalysis-single-levels", None, ("tmp2m",)),
    "cams": ("CAMS", "global-composition-analysis", None, ("aod",)),
    # The manifest identity outlived the source id's change from `radar`.
    "cma": ("CMA-RADAR", "l3-mst-cref", "latest-cma.json", ("cref",)),
    "mrms": ("NOAA-MRMS", "conus-cref", "latest-mrms.json", ("cref",)),
    "mrms3d": ("NOAA-MRMS3D", "conus-refl3d", "latest-mrms3d.json", ("refl3d",)),
    "jma": ("JMA-HRPNS", "japan-prate", "latest-jma.json", ("prate",)),
    "hkonowcast": ("HKO-NOWCAST", "hongkong-prate", "latest-hkonowcast.json", ("prate",)),
    "cwa": ("CWA-RADAR", "taiwan-cref", "latest-cwa.json", ("cref",)),
    "himawari": ("HIMAWARI", "ahi-fldk-0p04", "latest-himawari.json", ("ir104",)),
    "himawarijp": ("HIMAWARI-JP", "ahi-japan-0p01", "latest-himawarijp.json", ("ir104",)),
    "goeseast": ("GOES-EAST", "abi-fldk-0p04", "latest-goeseast.json", ("ir104",)),
    "goeswest": ("GOES-WEST", "abi-fldk-0p04", "latest-goeswest.json", ("ir104",)),
    "meteosat": ("METEOSAT", "fci-fldk-0p04", "latest-meteosat.json", ("ir104",)),
    "aurora": ("SWPC-AURORA", "ovation-aurora-1p00", "latest-aurora.json", ("aurora",)),
}


class SourceIdentityTests(unittest.TestCase):
    def test_the_table_is_every_registered_source(self) -> None:
        self.assertEqual(set(IDENTITIES), set(SOURCES))

    def test_each_source_carries_its_identity_strings(self) -> None:
        for source_id, (model, product, pointer, core) in IDENTITIES.items():
            with self.subTest(source=source_id):
                spec = source_spec(source_id)
                self.assertEqual(spec.id, source_id)
                self.assertEqual((spec.manifest_model, spec.product, spec.latest_filename), (model, product, pointer))
                self.assertEqual(spec.core_bundle_ids, core)

    def test_the_manifest_tables_follow_the_registry(self) -> None:
        for source_id, (model, product, _, core) in IDENTITIES.items():
            with self.subTest(source=source_id):
                self.assertEqual(MODEL_PRODUCTS[model], product)
                self.assertEqual(MODEL_CORE_BUNDLES[model], core)
        self.assertEqual(set(MODEL_PRODUCTS), {model for model, *_ in IDENTITIES.values()})
        self.assertEqual(set(MODEL_CORE_BUNDLES), set(MODEL_PRODUCTS))

    def test_a_forecast_is_fetched_through_its_pointer_and_an_observation_through_its_window(self) -> None:
        for source_id, spec in SOURCES.items():
            with self.subTest(source=source_id):
                self.assertEqual(spec.live, spec.latest_filename is not None)
                expected = spec.window_hours is not None if spec.observation else spec.live
                self.assertEqual(spec.fetched, expected)
        # The WOOF nest and the two EFAS runs are the sources nothing
        # fetches: forecasts with no pointer, built from a local dataset by
        # a showcase case (tests/test_efas.py).
        self.assertEqual(
            [source_id for source_id, spec in SOURCES.items() if not spec.fetched],
            ["woof", "efas", "efaswb", "era5", "cams"],
        )
        self.assertEqual(
            [source_id for source_id, spec in SOURCES.items() if not spec.live],
            ["woof", "efas", "efaswb", "era5", "cams"],
        )
        woof = source_spec("woof")
        self.assertTrue(woof.series_file and not woof.observation)
        self.assertEqual((woof.first_hour, woof.steps, woof.horizon_hours), (1, ((72, 1),), 72))
        self.assertEqual(
            published_bundle_ids(woof),
            (
                "tmp2m",
                "prate",
                "tmpsfc",
                "dpt2m",
                "tcdc",
                "lcdc",
                "mcdc",
                "hcdc",
                "hpbl",
                "dswrf",
                "orog",
                "prmsl",
                "wind10m",
                "wind80m",
                "cloud3d",
            ),
        )

    def test_series_companions_mirror_published_bundles(self) -> None:
        for source_id, spec in SOURCES.items():
            with self.subTest(source=source_id):
                self.assertLessEqual(set(spec.series_bundle_ids), set(published_bundle_ids(spec)))
        self.assertEqual(source_spec("sflux").series_bundle_ids, ("tmp2m", "prate", "dswrf", "wind10m"))

    def test_long_cycles_extend_past_the_published_axis(self) -> None:
        for source_id, spec in SOURCES.items():
            with self.subTest(source=source_id):
                self.assertEqual(bool(spec.long_cycles), bool(spec.long_cycle_steps))
                if spec.long_cycle_steps:
                    self.assertGreater(spec.long_cycle_steps[0][0], spec.steps[-1][0])
                    self.assertTrue(all(0 <= hour < 24 and hour % spec.cycle_hours == 0 for hour in spec.long_cycles))
        self.assertEqual([source_id for source_id, spec in SOURCES.items() if spec.long_cycles], ["hrrr"])


if __name__ == "__main__":
    unittest.main()
