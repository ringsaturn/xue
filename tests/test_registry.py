"""The registry document (docs/registry.md): the committed snapshot
describes this tree's tables, and the document is well formed."""

from __future__ import annotations

import json
import unittest

import numpy as np

from tests._support import FIXTURES
from xuebuild.errors import ConversionError
from xuebuild.quantize import PROFILES, SERIES_CODEBOOK_TABLE, SERIES_CODEBOOKS, codebook_from_metadata
from xuebuild.registry import (
    REGISTRY_SCHEMA,
    _source_slice,
    document,
    document_json,
    shell_document,
    shell_module,
    source_document_json,
)

# Inside the crate, so the native encoder can embed it; one copy only.
SNAPSHOT = FIXTURES.parents[1] / "rust" / "xue" / "registry.json"
# The shell's trimmed copy, imported by the frontend in place of tables of
# its own.
SHELL_SNAPSHOT = FIXTURES.parents[1] / "web" / "src" / "data" / "registry.ts"

CONVERSION_RULES = {
    "none",
    "celsius",
    "soil-temperature",
    "precipitation-rate",
    "precipitation-accumulation",
    "pascal-to-hectopascal",
    "metre-to-kilometre",
    "mass-ratio-to-g-per-kg",
    "proportion-to-percent",
    "cloud-cover",
    "degrees-true",
    "geopotential-to-metres",
    "mass-density-to-micrograms",
    "per-second-to-1e-5",
    "code-table",
}
MATCH_RULES = {
    "surface",
    "height",
    "entire-atmosphere",
    "mean-sea-level",
    "isobaric",
    "cloud-layer",
    "template",
    "template-aerosol",
    "template-ensemble",
    "template-rank",
    "template-mrms",
    "total-precipitation",
    "accumulation-from-start",
    "local-parameter",
    "phrase",
    "geopotential-surface",
}
DERIVATIONS = {
    "vapour-flux",
    "wave-vector",
    "theta-e",
    "precipitation-type",
    "clear-air-turbulence",
    "precipitation-rate",
}


class RegistryDocumentTests(unittest.TestCase):
    def test_the_committed_snapshot_still_describes_this_tree(self) -> None:
        self.assertEqual(
            SNAPSHOT.read_text(encoding="utf-8"),
            document_json(),
            "the tables moved: regenerate with `xue registry --output rust/xue/registry.json` and say so in the commit",
        )

    def test_the_committed_shell_copy_still_describes_this_tree(self) -> None:
        self.assertEqual(
            SHELL_SNAPSHOT.read_text(encoding="utf-8"),
            shell_module(),
            "the tables moved: regenerate with `xue registry --output rust/xue/registry.json "
            "--shell web/src/data/registry.ts` and say so in the commit",
        )

    def test_the_shell_copy_is_the_document_trimmed(self) -> None:
        whole = document()
        shell = shell_document()
        for variable_id, entry in shell["variables"].items():
            with self.subTest(variable=variable_id):
                full = whole["variables"][variable_id]
                self.assertEqual(entry["parameter"], full["parameter"])
                self.assertEqual(entry["quality"], full["quantization"]["quality"])
                self.assertEqual(entry.get("aerosol"), full.get("aerosol"))
                self.assertEqual(entry.get("ensemble"), full.get("ensemble"))
                self.assertEqual(entry.get("producer"), full.get("producer"))
        for family, ids in shell["families"].items():
            with self.subTest(family=family):
                for variable_id in ids:
                    self.assertIn(variable_id, shell["variables"])
        self.assertEqual(set(shell["sources"]), set(whole["sources"]))

    def test_the_snapshot_is_the_document_round_tripped(self) -> None:
        self.assertEqual(json.loads(SNAPSHOT.read_text(encoding="utf-8")), document())

    def test_every_name_is_in_its_closed_set(self) -> None:
        doc = document()
        self.assertEqual(doc["registrySchema"], REGISTRY_SCHEMA)
        for variable_id, entry in doc["variables"].items():
            with self.subTest(variable=variable_id):
                self.assertIn(entry["conversion"]["rule"], CONVERSION_RULES)
                for rule in entry["match"]["gdal"]:
                    self.assertIn(rule["rule"], MATCH_RULES)
                self.assertIn(entry["predictor"], {"delta", "raw"})
                self.assertIn(entry["decimation"], {"sample", "peak"})
                self.assertTrue(set(entry["companions"]) <= {"poster", "video"})
                for profile, codebook in entry.get("quantization", {}).items():
                    self.assertIn(profile, {"quality", "compact", "balanced"})
                    self.assertIn(codebook["type"], {"linear", "log1p"})
        for bundle_id, entry in doc["bundles"].items():
            with self.subTest(bundle=bundle_id):
                self.assertIn(entry["kind"], {"scalar", "vector", "composite", "volume"})
                if "derivation" in entry:
                    self.assertIn(entry["derivation"]["kind"], DERIVATIONS)

    def test_every_codebook_number_is_spelled_alike_by_both_encoders(self) -> None:
        """``json.dumps`` and the wheel's JSON writer spell a float in exponent
        form differently (``1e-05`` and ``1e-5``), and a document holding one
        would not be the same bytes from both (docs/zarr-profile.md, "Column
        store")."""
        for variable_id, entry in document()["variables"].items():
            for profile, codebook in entry.get("quantization", {}).items():
                for key, value in codebook.items():
                    if isinstance(value, float) and value != 0:
                        with self.subTest(variable=variable_id, profile=profile, key=key):
                            self.assertTrue(1e-4 <= abs(value) < 1e16, value)

    def test_every_reference_resolves(self) -> None:
        doc = document()
        variables = doc["variables"]
        bundles = doc["bundles"]
        for bundle_id, entry in bundles.items():
            with self.subTest(bundle=bundle_id):
                for member in entry.get("members", ()):
                    self.assertIn(member, variables)
                for input_id in entry.get("derivation", {}).get("inputs", ()):
                    self.assertIn(input_id, variables)
                for input_id in entry.get("inputs", ()):
                    self.assertIn(input_id, variables)
                if entry["kind"] == "vector":
                    self.assertEqual(len(entry["members"]), 2)
        for source_id, source in doc["sources"].items():
            with self.subTest(source=source_id):
                for key in ("bundleScalarIds", "bundleVectorIds", "bundleCompositeIds", "bundleVolumeIds"):
                    for bundle_id in source[key]:
                        self.assertTrue(bundle_id in variables or bundle_id in bundles, bundle_id)
                for variable_id in source["inputVariableIds"]:
                    self.assertIn(variable_id, variables)
                for variable_id, _ in source["ensembles"]:
                    self.assertIn(variable_id, variables)
                for rate_id, total_id in source["intervalPrecipitationPairs"]:
                    self.assertTrue(source["intervalPrecipitation"], rate_id)
                    self.assertIn(rate_id, variables)
                    self.assertIn(total_id, source["inputVariableIds"])
                for variable_id, hour in source["variableFirstHours"]:
                    self.assertIn(variable_id, source["inputVariableIds"])
                    self.assertGreater(hour, 0)
                for variable_id, hours in source["variableStepHours"]:
                    self.assertIn(variable_id, source["inputVariableIds"])
                    self.assertGreater(hours, 0)
                # One way, at most, for the precipitation input to become
                # the rate, over a window of at least an hour.
                shapes = (
                    "accumulatedPrecipitation",
                    "averagedPrecipitation",
                    "intervalPrecipitation",
                    "windowedPrecipitation",
                )
                self.assertLessEqual(sum(source[key] for key in shapes), 1)
                self.assertGreater(source["averageWindowHours"], 0)
                self.assertGreater(source["accumulationWindowHours"], 0)

    def test_a_published_variable_carries_every_profile(self) -> None:
        for variable_id, entry in document()["variables"].items():
            if "quantization" in entry:
                with self.subTest(variable=variable_id):
                    self.assertEqual(set(entry["quantization"]), {"quality", "compact", "balanced"})


class SeriesQuantizationTests(unittest.TestCase):
    """The series codebooks (docs/bundle.md, "Series codebooks"): data in the
    document, one linear sixteen-bit block per variable that has one."""

    def test_the_document_carries_exactly_the_series_codebooks(self) -> None:
        variables = document()["variables"]
        carried = {variable_id for variable_id, entry in variables.items() if "seriesQuantization" in entry}
        self.assertEqual(carried, set(SERIES_CODEBOOKS))
        self.assertLessEqual(carried, set(SERIES_CODEBOOK_TABLE))
        for variable_id in carried:
            self.assertIs(SERIES_CODEBOOKS[variable_id], SERIES_CODEBOOK_TABLE[variable_id])
        for variable_id in carried:
            with self.subTest(variable=variable_id):
                block = variables[variable_id]["seriesQuantization"]
                self.assertEqual(block, SERIES_CODEBOOKS[variable_id].metadata())
                self.assertEqual(block["type"], "linear")
                self.assertEqual((block["minimumCode"], block["nodataCode"]), (0, 65535))
                self.assertLess(block["maximumCode"], block["nodataCode"])
                self.assertEqual(codebook_from_metadata(block).metadata(), block)
                # It follows the profile codebooks, so the variable block a
                # store copies stays one run of keys.
                keys = list(variables[variable_id])
                self.assertEqual(keys.index("seriesQuantization"), keys.index("quantization") + 1)

    def test_the_rows_docs_bundle_md_lists(self) -> None:
        rows = {
            "tmp2m": (-90.0, 0.1, 1500),
            "dpt2m": (-90.0, 0.1, 1500),
            "prmsl": (850.0, 0.1, 2500),
            "ugrd10m": (-100.0, 0.1, 2000),
            "vgrd10m": (-100.0, 0.1, 2000),
            "prate": (0.0, 0.01, 65500),
            "dswrf": (0.0, 1.0, 1500),
        }
        for variable_id, (offset, scale, maximum_code) in rows.items():
            with self.subTest(variable=variable_id):
                block = SERIES_CODEBOOK_TABLE[variable_id].metadata()
                self.assertEqual((block["offset"], block["scale"], block["maximumCode"]), (offset, scale, maximum_code))

    def test_a_series_codebook_quantizes_to_uint16(self) -> None:
        codebook = SERIES_CODEBOOK_TABLE["tmp2m"]
        codes = codebook.quantize(np.array([-120.0, -90.0, 20.02, 20.08, 60.0, 75.0]))
        self.assertEqual(codes.dtype, np.uint16)
        self.assertEqual(codes.tolist(), [0, 0, 1100, 1101, 1500, 1500])
        self.assertEqual(
            SERIES_CODEBOOK_TABLE["prate"].quantize(np.array([-1.0, 0.003, 0.007, 700.0])).tolist(), [0, 0, 1, 65500]
        )
        # The profile codebooks stay bytes.
        self.assertEqual(PROFILES["quality"]["tmp2m"].quantize(np.array([20.0])).dtype, np.uint8)

    def test_code_keys_run_to_65535(self) -> None:
        block = SERIES_CODEBOOK_TABLE["prate"].metadata()
        self.assertEqual(codebook_from_metadata(block).maximum_code, 65500)
        for key, value in (("nodataCode", 65536), ("maximumCode", 65536), ("maximumCode", 65535)):
            with self.subTest(key=key, value=value), self.assertRaises(ConversionError):
                codebook_from_metadata({**block, key: value})

    def test_the_shell_copy_carries_no_series_codebook(self) -> None:
        """The shell dequantizes a series with the series store's own
        metadata, never a table."""
        for variable_id, entry in shell_document()["variables"].items():
            with self.subTest(variable=variable_id):
                self.assertNotIn("seriesQuantization", entry)

    def test_a_source_slice_carries_its_series_codebooks(self) -> None:
        slice_ = json.loads(source_document_json("gfs"))
        for variable_id in sorted({"tmp2m", "prate", "ugrd10m", "vgrd10m"} & set(SERIES_CODEBOOKS)):
            with self.subTest(variable=variable_id):
                self.assertEqual(
                    slice_["variables"][variable_id]["seriesQuantization"], SERIES_CODEBOOKS[variable_id].metadata()
                )


class SourceSliceTests(unittest.TestCase):
    def test_a_slice_names_only_what_its_source_reaches(self) -> None:
        whole = document()
        for source_id, source in whole["sources"].items():
            with self.subTest(source=source_id):
                part = json.loads(source_document_json(source_id))
                self.assertEqual(part["sources"], {source_id: source})
                self.assertEqual(part["registrySchema"], whole["registrySchema"])
                for id_ in source["inputVariableIds"]:
                    self.assertIn(id_, part["variables"])
                known = part["variables"].keys() | part["bundles"].keys()
                for key in (
                    "bundleScalarIds",
                    "bundleVectorIds",
                    "bundleCompositeIds",
                    "bundleVolumeIds",
                    "coreBundleIds",
                    "seriesBundleIds",
                ):
                    self.assertLessEqual(set(source[key]), known, key)
                for bundle in part["bundles"].values():
                    named = {
                        *bundle.get("members", []),
                        *bundle.get("inputs", []),
                        *bundle.get("optionalInputs", []),
                        *bundle.get("derivation", {}).get("inputs", []),
                    }
                    self.assertLessEqual(named, part["variables"].keys() | part["bundles"].keys())

    def test_a_rule_one_source_needs_stays_out_of_the_others(self) -> None:
        whole = document()
        whole["variables"]["aod"]["conversion"] = {"rule": "a-rule-no-wheel-has"}
        self.assertNotIn("a-rule-no-wheel-has", json.dumps(_source_slice(whole, "gfs")))
        self.assertIn("a-rule-no-wheel-has", json.dumps(_source_slice(whole, "gefsaero")))


if __name__ == "__main__":
    unittest.main()
