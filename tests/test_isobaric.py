"""The upper-air fills: temperature, relative and specific humidity, the wind
and the water vapour flux on the registered isobaric surfaces.

Like the pressure family before them (`tests/test_pressure.py`), these add
nothing to the container — no version bump, no new metadata key — and
everything to the registries: a GRIB2 identity, a linear codebook, a record
matcher, a bundle id. The registry document (`rust/xue/registry.json`, and
the shell's copy `web/src/data/registry.ts`) holds the three implementations to
one set of numbers, so a codebook can only move in all three at once.

The one rule with no other home is the **vapour flux derivation**: `q·V/g`
with `q` in g/kg, `V` in m/s and standard gravity, in that operation order,
which is what keeps the Python and native encoders byte-identical on a field
neither of them reads from a record.
"""

from __future__ import annotations

import unittest

import numpy as np

from xuebuild.bundles import VECTOR_BUNDLES, vapour_flux_level, vector_input_ids
from xuebuild.derive import derive_vapour_flux
from xuebuild.discover import bundle_input_ids, published_bundle_ids
from xuebuild.errors import ConversionError
from xuebuild.gdal import _band_matches, raster_expression
from xuebuild.quantize import ISOBARIC_VARIABLE_IDS, PROFILES
from xuebuild.rules import convert
from xuebuild.sources import ECMWF_ENSEMBLE_PRODUCT_IDS, source_spec
from xuebuild.variables import (
    ISOBARIC_FAMILIES,
    ISOBARIC_LEVELS_HPA,
    STANDARD_GRAVITY,
    STRATOSPHERE_LEVELS_HPA,
    isobaric_family_levels,
    isobaric_variable,
    isobaric_variable_id,
    variable_spec,
)


class RegistryTests(unittest.TestCase):
    def test_balanced_is_quality_except_for_relative_humidity(self) -> None:
        for variable_id in ISOBARIC_VARIABLE_IDS:
            expected = "compact" if variable_id.startswith("rh") else "quality"
            self.assertEqual(
                PROFILES["balanced"][variable_id].metadata(),
                PROFILES[expected][variable_id].metadata(),
                variable_id,
            )

    def test_every_family_is_registered_at_every_level(self) -> None:
        for family in ISOBARIC_FAMILIES:
            for level in isobaric_family_levels(family):
                variable_id = isobaric_variable_id(family, level)
                spec = variable_spec(variable_id)
                self.assertEqual(spec.grib2_level_type, 100, variable_id)
                self.assertEqual(spec.grib2_level_value, level * 100.0, variable_id)
                self.assertEqual(isobaric_variable(variable_id), (family, level))
        self.assertIsNone(isobaric_variable("tmp525"), "not a registered level")
        # Twenty-one surfaces from the ground up; the turbulence index on the
        # jet levels only.
        self.assertEqual(
            ISOBARIC_LEVELS_HPA,
            (1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100),
        )
        self.assertEqual(isobaric_family_levels("rh"), ISOBARIC_LEVELS_HPA)
        self.assertEqual(isobaric_family_levels("cat"), (300, 250, 200))
        # The height, the temperature and the wind go on into the
        # stratosphere, up to 10 hPa.
        self.assertEqual(STRATOSPHERE_LEVELS_HPA, (70, 50, 30, 20, 10))
        for family in ("hgt", "tmp", "ugrd", "vgrd"):
            self.assertEqual(isobaric_family_levels(family), ISOBARIC_LEVELS_HPA + STRATOSPHERE_LEVELS_HPA)
        self.assertEqual(vector_input_ids("wind20"), ("ugrd20", "vgrd20"))
        self.assertEqual(vector_input_ids("wind10"), ("ugrd10", "vgrd10"))
        self.assertIsNotNone(isobaric_variable("tmp10"))
        self.assertIsNone(isobaric_variable("rh10"))
        self.assertIsNone(isobaric_variable("rh70"))
        self.assertIsNone(isobaric_variable("spfh50"))
        self.assertIsNone(isobaric_variable("cat850"))
        self.assertIsNone(isobaric_variable("tmp2m"))
        self.assertIsNone(isobaric_variable("prmsl"))

    def test_a_published_run_orders_every_scalar_before_every_vector(self) -> None:
        # The manifest has no registry to be ordered against any more: the
        # order is whatever a source publishes, scalars then vectors.
        published = published_bundle_ids(source_spec("gfs"))
        vectors = [variable for variable in published if variable in VECTOR_BUNDLES]
        scalars = [variable for variable in published if variable not in VECTOR_BUNDLES]
        self.assertEqual(list(published), scalars + vectors)
        self.assertEqual(vectors[0], "wind10m")
        # The flux and wind components never appear as bundles of their own.
        self.assertFalse(any(variable.startswith(("uqflx", "vqflx", "ugrd", "vgrd")) for variable in published))


class VectorBundleTests(unittest.TestCase):
    def test_a_vector_bundle_names_its_inputs(self) -> None:
        self.assertEqual(vector_input_ids("wind10m"), ("ugrd10m", "vgrd10m"))
        self.assertEqual(vector_input_ids("wind850"), ("ugrd850", "vgrd850"))
        self.assertEqual(vector_input_ids("qflux850"), ("spfh850", "ugrd850", "vgrd850"))
        self.assertEqual(VECTOR_BUNDLES["qflux850"], ("uqflx850", "vqflx850"))
        self.assertEqual(vapour_flux_level("qflux700"), 700)
        self.assertIsNone(vapour_flux_level("wind700"))
        self.assertIsNone(vapour_flux_level("qflux525"))

    def test_gfs_and_ecmwf_publish_the_same_upper_air_set(self) -> None:
        gfs = source_spec("gfs")
        published = published_bundle_ids(gfs)
        # The height, temperature, humidity and wind on every surface from
        # 1000 to 100 hPa — the mandatory levels of a radiosonde ascent, the
        # boundary layer's 975, 950 and 900 hPa and the rest of every 50 hPa
        # up to 100, so the model column the skew-T lays over a sounding
        # meets the sonde at each and its dew point reaches the tropical
        # tropopause — and the 850 hPa vapour flux.
        for level in ISOBARIC_LEVELS_HPA:
            for family in ("hgt", "tmp", "rh"):
                self.assertIn(isobaric_variable_id(family, level), published)
            self.assertIn(f"wind{level}", published)
        for bundle_id in ("wind10m", "qflux850"):
            self.assertIn(bundle_id, published)
        self.assertNotIn("spfh850", published, "the specific humidity is an input only")
        self.assertEqual(bundle_input_ids(gfs, "qflux850"), ("spfh850", "ugrd850", "vgrd850"))
        # ECMWF ships the same upper-air layers from its pressure-level
        # records — the vertical velocity and the equivalent potential
        # temperature included — and in the same order, on every surface but
        # the nine its open data does not carry.
        # The ensemble's spreads and probabilities beside them are ECMWF's
        # alone.
        ensemble = set(ECMWF_ENSEMBLE_PRODUCT_IDS)
        ecmwf = tuple(
            bundle_id for bundle_id in published_bundle_ids(source_spec("ecmwf")) if bundle_id not in ensemble
        )
        self.assertEqual(
            [bundle_id for bundle_id in published if bundle_id in ecmwf],
            [bundle_id for bundle_id in ecmwf if bundle_id != "ptypeec"],
        )
        for level in ISOBARIC_LEVELS_HPA:
            for family in ("hgt", "tmp", "rh", "wind"):
                bundle_id = f"{family}{level}"
                if bundle_id in published:
                    self.assertEqual(
                        bundle_id in ecmwf, level not in (975, 950, 900, 800, 750, 650, 550, 450, 350), bundle_id
                    )
        for bundle_id in ("vvel850", "vvel700", "vvel500", "thetae850"):
            self.assertIn(bundle_id, ecmwf)
        self.assertIn("thetae850", published)
        self.assertEqual(bundle_input_ids(gfs, "thetae850"), ("tmp850", "spfh850"))
        # A listed vector bundle without its inputs is not published.
        self.assertEqual(published_bundle_ids(source_spec("cma")), ("cref",))
        self.assertEqual(published_bundle_ids(source_spec("sflux"))[-1], "wind10m")
        # Scalars first, then vectors: the order build-bin writes them in.
        self.assertEqual(
            list(published),
            [variable for variable in published if variable not in VECTOR_BUNDLES]
            + [variable for variable in published if variable in VECTOR_BUNDLES],
        )

    def test_the_vapour_flux_is_q_v_over_g(self) -> None:
        q = np.array([10.0, 0.0, 20.0])  # g/kg
        u = np.array([9.80665, 5.0, -9.80665])
        v = np.array([0.0, 5.0, 19.6133])
        flux_u, flux_v = derive_vapour_flux({"spfh850": q, "ugrd850": u, "vgrd850": v}, "qflux850")
        np.testing.assert_allclose(flux_u, [10.0, 0.0, -20.0])
        np.testing.assert_allclose(flux_v, [0.0, 0.0, 40.0])
        # The exact operation order the native encoder reproduces.
        self.assertEqual(flux_u[0], q[0] * u[0] / STANDARD_GRAVITY)


class MatcherTests(unittest.TestCase):
    def test_each_family_matches_its_own_element_on_its_own_surface(self) -> None:
        for variable_id, element in (
            ("tmp850", "TMP"),
            ("rh700", "RH"),
            ("spfh850", "SPFH"),
            ("ugrd850", "UGRD"),
            ("vgrd500", "VGRD"),
            ("hgt500", "HGT"),
        ):
            level = isobaric_variable(variable_id)[1]
            pascals = {"GRIB_ELEMENT": element, "GRIB_SHORT_NAME": f"{level * 100}-ISBL"}
            self.assertTrue(_band_matches(variable_id, pascals, f'{level * 100}[Pa] ISBL="Isobaric surface"'))
            other_element = {
                "GRIB_ELEMENT": "HGT" if element != "HGT" else "TMP",
                "GRIB_SHORT_NAME": f"{level * 100}-ISBL",
            }
            self.assertFalse(_band_matches(variable_id, other_element, ""))
            other_level = {"GRIB_ELEMENT": element, "GRIB_SHORT_NAME": "100000-ISBL"}
            self.assertFalse(_band_matches(variable_id, other_level, ""))

    def test_a_derived_component_is_never_matched(self) -> None:
        # No GRIB band carries it, so its entry has no matching rules.
        self.assertEqual(variable_spec("uqflx850").gdal_rules, ())
        self.assertFalse(_band_matches("uqflx850", {"GRIB_ELEMENT": "SPFH"}, ""))

    def test_units_follow_the_family(self) -> None:
        self.assertEqual(
            raster_expression(variable_spec("tmp850"), "[C]"), raster_expression(variable_spec("tmp2m"), "[C]")
        )
        self.assertEqual(raster_expression(variable_spec("tmp850"), "K"), "A-273.15")
        self.assertEqual(raster_expression(variable_spec("rh700"), "[%]"), "A")
        self.assertEqual(raster_expression(variable_spec("spfh850"), "[kg/kg]"), "A*1000")
        self.assertEqual(
            raster_expression(variable_spec("ugrd850"), "[m/s]"), raster_expression(variable_spec("ugrd10m"), "[m/s]")
        )
        for variable_id, unit in (("rh700", "kg/kg"), ("spfh850", "g/kg"), ("spfh850", "%"), ("relv500", "1/h")):
            with self.assertRaises(ConversionError):
                raster_expression(variable_spec(variable_id), unit)

    def test_the_vorticity_is_published_in_hundred_thousandths_of_a_second(self) -> None:
        # GDAL's [1/s] and eccodes' s**-1, times 10⁵, on a symmetric
        # codebook whose code 127 is zero.
        spec = variable_spec("relv500")
        self.assertEqual((spec.grib2_category, spec.grib2_number, spec.output_unit), (2, 12, "10⁻⁵ s⁻¹"))
        self.assertEqual(raster_expression(spec, "[1/s]"), "A*100000")
        self.assertEqual(raster_expression(spec, "s**-1"), "A*100000")
        values = convert(spec.conversion, "1/s", np.array([-3.2e-4, 0.0, 1.7e-4]))
        np.testing.assert_array_equal(values, np.array([-3.2e-4, 0.0, 1.7e-4]) * 1e5)
        codebook = PROFILES["quality"]["relv500"]
        self.assertEqual(int(codebook.quantize(np.array([0.0]))[0]), 127)
        self.assertEqual(isobaric_family_levels("relv"), (925, 700, 500, 250))
        self.assertIsNone(isobaric_variable("relv850"))


if __name__ == "__main__":
    unittest.main()
