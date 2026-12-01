import { afterEach, describe, expect, it, vi } from "vitest";

import { CRC32_INITIAL, crc32Hex, crc32Of, crc32Update } from "../../web/src/data/crc32";
import { identifyBundle, identityForBundleId } from "../../web/src/data/identity";
import type {
  BundleVariable,
  LogQuantization,
  VariantDescriptor,
  ZarrStoreDescriptor,
} from "../../web/src/data/manifest";
import {
  adoptColumns,
  axisUnitSeconds,
  borrowBundles,
  containerOf,
  deliveryBytes,
  FORECAST_MODEL_IDS,
  FORECAST_MODELS,
  type ForecastManifest,
  fetchRunManifest,
  frameOffsets,
  hasBundle,
  hasWindBundle,
  isCaseOnlyModel,
  isCoarseGrid,
  isNowcastModel,
  isObservationModel,
  isSharedStorePath,
  isVectorBundle,
  KNOWN_BUNDLE_IDS,
  modelDefaultVariable,
  overlayResolutionPreference,
  parseBundleMetadata,
  pickBundleVariant,
  SURFACE_DIAGNOSTIC_IDS,
  sameColumns,
  sameTimeAxis,
  settleBundleVariant,
  VECTOR_BUNDLES,
  validateLatestPointer,
  validateManifest,
  vectorComponents,
  visibleGridShare,
  zarrSegments,
} from "../../web/src/data/manifest";
import { buildPalette, buildWindSpeedPalette, decodeLinear, decodeLog } from "../../web/src/render/palettes";

function videoMetadataFixture() {
  return JSON.stringify({
    schemaVersion: 1,
    model: "GFS",
    product: "pgrb2.0p25",
    runTime: "2026-08-15T06:00:00Z",
    time: { firstForecastHour: 0, stepHours: 1, frameCount: 121 },
    grid: { width: 1440, height: 721 },
    variables: [
      {
        numericId: 1,
        id: "tmp2m",
        label: "2 meter temperature",
        unit: "°C",
        quantization: {
          type: "linear",
          offset: -60,
          scale: 0.5,
          minimumCode: 0,
          maximumCode: 220,
          nodataCode: 255,
        },
      },
    ],
  });
}

function videoFixture() {
  return {
    streamPath: "gfs.2026081506/tmp2m.h264",
    indexPath: "gfs.2026081506/tmp2m.h264.index.json",
    byteLength: 19_867_506,
    crc32: "c63a61aa",
    codec: "avc1.f40028",
    width: 1440,
    height: 721,
    gop: 6,
    frameCount: 121,
    metadataJson: videoMetadataFixture(),
  };
}

function variantFixture(): VariantDescriptor {
  return {
    path: "gfs.2026081506/tmp2m.half.xue",
    width: 720,
    height: 361,
    byteLength: 11_000_000,
    crc32: "12345678",
    bandwidth: 10_500_000,
  };
}

function zarrFixture(path = "gfs.2026081506/tmp2m.zarr"): ZarrStoreDescriptor {
  return { path, byteLength: 12_347_075, crc32: "760cef95" };
}

/** The fixture's bundles are plain literals; this is the tmp2m entry seen
 * as something a store can be hung on. */
function storeBearing(manifest: ReturnType<typeof manifestFixture>) {
  return manifest.bundles[0] as unknown as { zarr?: unknown; variants: { zarr?: ZarrStoreDescriptor }[] };
}

function manifestFixture() {
  return {
    schemaVersion: 5,
    model: "GFS",
    product: "pgrb2.0p25",
    runTime: "2026-08-15T06:00:00Z",
    forecastHours: 120,
    bundles: [
      {
        variable: "tmp2m",
        path: "gfs.2026081506/tmp2m.xue",
        byteLength: 45_631_552,
        crc32: "35814edd",
        variants: [variantFixture()],
        video: videoFixture(),
      },
      {
        variable: "prate",
        path: "gfs.2026081506/prate.xue",
        byteLength: 25_822_504,
        crc32: "1234abcd",
      },
    ],
  };
}

describe("the bundle id registry", () => {
  it("carries the new GFS surface fields in the registry's own order", () => {
    // The registry's SURFACE_VARIABLE_IDS (xuebuild/quantize.py), in its order.
    expect(SURFACE_DIAGNOSTIC_IDS).toHaveLength(16);
    for (const id of ["cin", "pwat", "hpbl", "ptype", "rh2m", "wind100m", "wind80m"]) {
      expect(KNOWN_BUNDLE_IDS).toContain(id);
    }
  });

  it("keeps the 100 m wind a vector pair of its own, distinct from the 10 m one", () => {
    expect(isVectorBundle("wind10m")).toBe(true);
    expect(isVectorBundle("wind100m")).toBe(true);
    expect(isVectorBundle("wind80m")).toBe(true);
    expect(vectorComponents("wind10m")).toEqual(["ugrd10m", "vgrd10m"]);
    expect(vectorComponents("wind100m")).toEqual(["ugrd100m", "vgrd100m"]);
    expect(vectorComponents("wind80m")).toEqual(["ugrd80m", "vgrd80m"]);
    expect(VECTOR_BUNDLES.wind100m).toEqual(["ugrd100m", "vgrd100m"]);
    expect(VECTOR_BUNDLES.wind80m).toEqual(["ugrd80m", "vgrd80m"]);
  });
});

describe("validateManifest", () => {
  it("accepts a valid schema v5 manifest that still carries the retired video block", () => {
    // Published runs and cases keep their H.264 descriptor; the shell no
    // longer reads it, but the manifest must stay admissible.
    const manifest = validateManifest(manifestFixture());
    expect(manifest.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "prate"]);
    expect(manifest.bundles[0]!.path).toBe("gfs.2026081506/tmp2m.xue");
  });

  it("leaves the retired video block unread, whatever its shape", () => {
    const malformed = manifestFixture() as unknown as { bundles: Record<string, unknown>[] };
    malformed.bundles[0]!.video = { streamPath: "gfs.2026081506/tmp2m.mp4" };
    expect(validateManifest(malformed).bundles[0]!.variable).toBe("tmp2m");
  });

  it("rejects other schema versions", () => {
    expect(() => validateManifest({ ...manifestFixture(), schemaVersion: 3 })).toThrow("manifest schema version");
  });

  it("accepts an ECMWF manifest and enforces the model/product pairing", () => {
    const ecmwf = { ...manifestFixture(), model: "ECMWF", product: "ifs-0p25" };
    expect(validateManifest(ecmwf).model).toBe("ECMWF");
    expect(validateManifest(ecmwf, "ecmwf").model).toBe("ECMWF");
    expect(() => validateManifest(ecmwf, "gfs")).toThrow("model");
    expect(() => validateManifest({ ...manifestFixture(), model: "ECMWF" })).toThrow("product");
    expect(() => validateManifest({ ...manifestFixture(), model: "ICON" })).toThrow("product");
  });

  it("rejects invalid bundle paths", () => {
    for (const path of ["/abs.xue", "http://x/y.xue", "a/../b.xue", "bundle.pmtiles", "gfs.2026081506/tmp2m.bin"]) {
      const broken = manifestFixture();
      broken.bundles[0]!.path = path;
      expect(() => validateManifest(broken)).toThrow("path");
    }
  });

  it("rejects duplicate bundle paths", () => {
    const broken = manifestFixture();
    broken.bundles[1]!.path = broken.bundles[0]!.path;
    expect(() => validateManifest(broken)).toThrow("duplicate");
  });

  it("rejects a manifest missing a variable's bundle", () => {
    const broken = manifestFixture();
    broken.bundles = broken.bundles.slice(0, 1);
    expect(() => validateManifest(broken)).toThrow("prate");
  });

  it("admits a bundle on the shape of its name, not on a registry of names", () => {
    // The point of the rule: a run may publish a layer this build has never
    // heard of, and the shell renders it generically instead of refusing the
    // whole manifest — which is what used to force a shell deploy ahead of
    // every new bundle.
    const extra = manifestFixture();
    extra.bundles.push({
      variable: "gust10m",
      path: "gfs.2026081506/gust10m.xue",
      byteLength: 30_000_000,
      crc32: "0badcafe",
    });
    const manifest = validateManifest(extra);
    expect(manifest.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "prate", "gust10m"]);
    expect(hasBundle(manifest, "gust10m")).toBe(true);
    // No ordering constraint either: the rail has its own order.
    const reordered = manifestFixture();
    reordered.bundles.reverse();
    expect(validateManifest(reordered).bundles[0]!.variable).toBe("prate");
  });

  it("rejects a malformed or repeated bundle name", () => {
    for (const name of ["Tmp2m", "tmp-2m", "tmp 2m", "2mtemp", "", "tmp_2m", 7, null]) {
      const broken = manifestFixture();
      broken.bundles[0]!.variable = name as string;
      expect(() => validateManifest(broken)).toThrow("manifest.bundles[0].variable");
    }
    const duplicate = manifestFixture();
    duplicate.bundles[1]!.variable = "tmp2m";
    expect(() => validateManifest(duplicate)).toThrow("duplicate");
  });

  it("accepts the optional wind10m bundle and reports it via hasWindBundle", () => {
    const withoutWind = validateManifest(manifestFixture());
    expect(hasWindBundle(withoutWind)).toBe(false);

    const withWind = manifestFixture();
    withWind.bundles.push({
      variable: "wind10m",
      path: "gfs.2026081506/wind10m.xue",
      byteLength: 52_000_000,
      crc32: "0badf00d",
    });
    const manifest = validateManifest(withWind);
    expect(manifest.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "prate", "wind10m"]);
    expect(hasWindBundle(manifest)).toBe(true);
  });

  it("accepts a GFS-SFLUX manifest with the optional dswrf bundle", () => {
    const sflux = manifestFixture();
    sflux.model = "GFS-SFLUX";
    sflux.product = "sfluxgrb";
    sflux.bundles[0]!.path = "sflux.2026081506/tmp2m.xue";
    sflux.bundles[0]!.variants![0]!.path = "sflux.2026081506/tmp2m.half.xue";
    sflux.bundles[1]!.path = "sflux.2026081506/prate.xue";
    sflux.bundles.push({
      variable: "dswrf",
      path: "sflux.2026081506/dswrf.xue",
      byteLength: 61_000_000,
      crc32: "5011a860",
    });
    const manifest = validateManifest(sflux, "sflux");
    expect(manifest.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "prate", "dswrf"]);
    expect(hasBundle(manifest, "dswrf")).toBe(true);
    expect(hasBundle(manifest, "wind10m")).toBe(false);
    expect(hasBundle(validateManifest(manifestFixture()), "dswrf")).toBe(false);
    expect(() => validateManifest(sflux, "gfs")).toThrow("model");
    expect(() => validateManifest({ ...sflux, product: "pgrb2.0p25" })).toThrow("product");
  });

  it("rejects invalid byteLength and crc32", () => {
    const zero = manifestFixture();
    zero.bundles[0]!.byteLength = 0;
    expect(() => validateManifest(zero)).toThrow("byteLength");
    const badCrc = manifestFixture();
    badCrc.bundles[0]!.crc32 = "XYZ";
    expect(() => validateManifest(badCrc)).toThrow("crc32");
  });

  it("accepts any sane forecast range and rejects broken ones", () => {
    // 120-hour and 240-hour runs coexist (the horizon is a pipeline choice).
    expect(validateManifest({ ...manifestFixture(), forecastHours: 240 }).forecastHours).toBe(240);
    expect(validateManifest({ ...manifestFixture(), forecastHours: 24 }).forecastHours).toBe(24);
    // The seasonal model is one run 39 weeks deep, so the ceiling is a year
    // rather than the 384 hours the medium-range horizons needed.
    expect(validateManifest({ ...manifestFixture(), forecastHours: 6552 }).forecastHours).toBe(6552);
    expect(validateManifest({ ...manifestFixture(), forecastHours: 8760 }).forecastHours).toBe(8760);
    for (const broken of [0, -24, 1.5, 8761, "120", undefined]) {
      expect(() => validateManifest({ ...manifestFixture(), forecastHours: broken })).toThrow("manifest.forecastHours");
    }
  });

  it("accepts variants and rejects broken variant descriptors", () => {
    const manifest = validateManifest(manifestFixture());
    expect(manifest.bundles[0]!.variants?.[0]?.width).toBe(720);
    expect(manifest.bundles[1]!.variants).toBeUndefined();

    const badPath = manifestFixture();
    badPath.bundles[0]!.variants![0]!.path = "gfs.2026081506/tmp2m.half.mp4";
    expect(() => validateManifest(badPath)).toThrow("path");

    const duplicate = manifestFixture();
    duplicate.bundles[0]!.variants![0]!.path = duplicate.bundles[0]!.path;
    expect(() => validateManifest(duplicate)).toThrow("duplicate");

    const zeroBandwidth = manifestFixture();
    zeroBandwidth.bundles[0]!.variants![0]!.bandwidth = 0;
    expect(() => validateManifest(zeroBandwidth)).toThrow("bandwidth");

    const empty = manifestFixture();
    empty.bundles[0]!.variants = [];
    expect(() => validateManifest(empty)).toThrow("variant");
  });

  it("accepts a bundle and a variant that ship only a zarr store, and rejects one with neither", () => {
    const storeOnly = manifestFixture() as unknown as { bundles: Record<string, unknown>[] };
    const bundle = storeOnly.bundles[0]!;
    delete bundle.path;
    delete bundle.byteLength;
    delete bundle.crc32;
    delete bundle.video;
    bundle.zarr = zarrFixture();
    bundle.variants = [
      { width: 720, height: 361, bandwidth: 2_400_000, zarr: zarrFixture("gfs.2026081506/tmp2m.half.zarr") },
    ];
    const manifest = validateManifest(storeOnly);
    expect(manifest.bundles[0]!.path).toBeUndefined();
    expect(containerOf(manifest.bundles[0]!)).toBeNull();
    expect(containerOf(manifest.bundles[1]!)).toEqual({
      path: "gfs.2026081506/prate.xue",
      byteLength: manifest.bundles[1]!.byteLength,
      crc32: manifest.bundles[1]!.crc32,
    });
    expect(deliveryBytes(manifest.bundles[0]!)).toBe(12_347_075);
    expect(deliveryBytes(manifest.bundles[0]!.variants![0]!)).toBe(12_347_075);
    expect(deliveryBytes(manifest.bundles[1]!)).toBe(manifest.bundles[1]!.byteLength);

    const neither = structuredClone(storeOnly);
    delete neither.bundles[0]!.zarr;
    expect(() => validateManifest(neither)).toThrow("neither a bundle path nor a zarr store");
    const neitherVariant = structuredClone(storeOnly);
    delete (neitherVariant.bundles[0]!.variants as Record<string, unknown>[])[0]!.zarr;
    expect(() => validateManifest(neitherVariant)).toThrow("variant has neither");
    const halfUnit = structuredClone(storeOnly);
    halfUnit.bundles[0]!.crc32 = "760cef95";
    expect(() => validateManifest(halfUnit)).toThrow("without a path");
    const wrongSuffix = structuredClone(storeOnly);
    wrongSuffix.bundles[0]!.path = "gfs.2026081506/tmp2m.zarr";
    wrongSuffix.bundles[0]!.byteLength = 1;
    wrongSuffix.bundles[0]!.crc32 = "760cef95";
    expect(() => validateManifest(wrongSuffix)).toThrow("path");
  });

  it("accepts an optional zarr store on a bundle and on a variant, and rejects a broken one", () => {
    const withStore = manifestFixture();
    storeBearing(withStore).zarr = zarrFixture();
    storeBearing(withStore).variants[0]!.zarr = zarrFixture("gfs.2026081506/tmp2m.half.zarr");
    const manifest = validateManifest(withStore);
    expect(zarrSegments(manifest.bundles[0]!.zarr!)[0]!.path).toBe("gfs.2026081506/tmp2m.zarr");
    expect(zarrSegments(manifest.bundles[0]!.variants![0]!.zarr!)[0]!.crc32).toBe("760cef95");
    expect(manifest.bundles[1]!.zarr).toBeUndefined();

    for (const [mutation, message] of [
      [{ path: "gfs.2026081506/tmp2m.zip" }, "path"],
      [{ path: "/gfs.2026081506/tmp2m.zarr" }, "path"],
      [{ path: "../tmp2m.zarr" }, "path"],
      [{ byteLength: 0 }, "byteLength"],
      [{ crc32: "760CEF95" }, "crc32"],
    ] as const) {
      const broken = manifestFixture();
      storeBearing(broken).zarr = { ...zarrFixture(), ...mutation };
      expect(() => validateManifest(broken)).toThrow(message);
    }
    // The same store named twice, on the bundle and on its variant.
    const twice = manifestFixture();
    storeBearing(twice).zarr = zarrFixture();
    storeBearing(twice).variants[0]!.zarr = zarrFixture();
    expect(() => validateManifest(twice)).toThrow("duplicate");
    const notAnObject = manifestFixture();
    storeBearing(notAnObject).zarr = "gfs.2026081506/tmp2m.zarr";
    expect(() => validateManifest(notAnObject)).toThrow("object");
  });

  it("accepts one shared store named by every bundle of a tier, and nothing else shared", () => {
    const shared = manifestFixture();
    const [tmp2m, prate] = shared.bundles as unknown as Record<string, unknown>[];
    const store = (path: string, byteLength: number): ZarrStoreDescriptor => ({ path, byteLength, crc32: "0badf00d" });
    tmp2m!.zarr = store("gfs.2026081506/bundles.zarr", 1_000);
    (tmp2m!.variants as Record<string, unknown>[])[0]!.zarr = store("gfs.2026081506/bundles.half.zarr", 300);
    prate!.zarr = store("gfs.2026081506/bundles.zarr", 2_000);
    prate!.variants = [
      { width: 720, height: 361, bandwidth: 1_000_000, zarr: store("gfs.2026081506/bundles.half.zarr", 600) },
    ];
    const manifest = validateManifest(shared);
    expect(manifest.bundles.map((bundle) => zarrSegments(bundle.zarr!)[0]!.path)).toEqual([
      "gfs.2026081506/bundles.zarr",
      "gfs.2026081506/bundles.zarr",
    ]);
    // Each entry weighs what its own bundle reads, not the shared store.
    expect(manifest.bundles.map((bundle) => deliveryBytes({ zarr: bundle.zarr }))).toEqual([1_000, 2_000]);
    for (const path of [
      "bundles.zarr",
      "a/b/bundles.quarter.zarr",
      "bundles.eighth.zarr",
      "bundles.sixteenth.zarr",
      "../../himawari.segments/202610120200/1a2b3c4d/bundles.half.zarr",
    ]) {
      expect(isSharedStorePath(path)).toBe(true);
    }
    for (const path of [
      "tmp2m.zarr",
      "tmp2m.half.zarr",
      "bundles.xue",
      "mybundles.zarr",
      "bundles/tmp2m.zarr",
      "bundles.Half.zarr",
      "bundles..zarr",
      "bundles.half2.zarr",
      "bundles.half.quarter.zarr",
      "bundles.series.zarr",
      "../../himawari.segments/202610120200/1a2b3c4d/bundles.series.zarr",
    ]) {
      expect(isSharedStorePath(path)).toBe(false);
    }

    // A one-bundle store, a container, a poster and a series store stay
    // unique whatever their neighbours share.
    const oneBundle = structuredClone(shared) as unknown as { bundles: Record<string, unknown>[] };
    oneBundle.bundles[0]!.zarr = store("gfs.2026081506/tmp2m.zarr", 1_000);
    oneBundle.bundles[1]!.zarr = store("gfs.2026081506/tmp2m.zarr", 2_000);
    expect(() => validateManifest(oneBundle)).toThrow("duplicate");
    const container = structuredClone(shared) as unknown as { bundles: Record<string, unknown>[] };
    container.bundles[1]!.path = container.bundles[0]!.path;
    expect(() => validateManifest(container)).toThrow("duplicate");
    const series = structuredClone(shared) as unknown as { bundles: Record<string, unknown>[] };
    series.bundles[0]!.series = store("gfs.2026081506/tmp2m.series.zarr", 10);
    series.bundles[1]!.series = store("gfs.2026081506/tmp2m.series.zarr", 10);
    expect(() => validateManifest(series)).toThrow("duplicate");
    // A map store named bundles.series.zarr is not shared either.
    const seriesNamed = structuredClone(shared) as unknown as { bundles: Record<string, unknown>[] };
    seriesNamed.bundles[0]!.zarr = store("gfs.2026081506/bundles.series.zarr", 1_000);
    seriesNamed.bundles[1]!.zarr = store("gfs.2026081506/bundles.series.zarr", 2_000);
    expect(() => validateManifest(seriesNamed)).toThrow("duplicate");
    // A series store is never the shared one, whatever its name.
    const sharedSeries = structuredClone(shared) as unknown as { bundles: Record<string, unknown>[] };
    sharedSeries.bundles[0]!.series = store("gfs.2026081506/bundles.series.zarr", 10);
    sharedSeries.bundles[1]!.series = store("gfs.2026081506/bundles.series.zarr", 10);
    expect(() => validateManifest(sharedSeries)).toThrow("duplicate");
  });

  it("accepts a column store beside the bundles and rejects a malformed one", () => {
    const withColumns = (columns: unknown) => ({ ...manifestFixture(), columns });
    const descriptor = zarrFixture("gfs.2026081506/columns.zarr");
    expect(validateManifest(withColumns(descriptor)).columns).toEqual(descriptor);
    expect(validateManifest(withColumns(zarrFixture("columns.zarr"))).columns!.path).toBe("columns.zarr");
    expect(validateManifest(manifestFixture()).columns).toBeUndefined();
    for (const path of [
      "gfs.2026081506/bundles.zarr",
      "gfs.2026081506/mycolumns.zarr",
      "gfs.2026081506/columns.half.zarr",
      "gfs.2026081506/columns.zarr/",
      "/columns.zarr",
      "../columns.zarr",
      "https://example.test/columns.zarr",
    ]) {
      expect(() => validateManifest(withColumns(zarrFixture(path))), path).toThrow();
    }
    for (const broken of [
      null,
      [descriptor],
      { ...descriptor, crc32: "760CEF95" },
      { ...descriptor, byteLength: 0 },
      { path: descriptor.path },
      { byteLength: 10, segments: [descriptor] },
    ]) {
      expect(() => validateManifest(withColumns(broken))).toThrow();
    }
    // What a run borrows is the shell's own to say.
    const lent = { bundles: ["tmp2m"], columns: { ...descriptor, path: "https://example.test/columns.zarr" } };
    expect(validateManifest({ ...manifestFixture(), borrowed: lent }).borrowed).toBeUndefined();
    // Its path is an artifact path, unique like any other.
    const twice = { ...manifestFixture(), columns: descriptor };
    storeBearing(twice).zarr = descriptor;
    expect(() => validateManifest(twice)).toThrow("duplicate");
  });

  it("accepts shared window segments across bundles, never one twice in a list", () => {
    const segment = (start: string, byteLength: number): ZarrStoreDescriptor => ({
      path: `../../himawari.segments/${start}/1a2b3c4d/bundles.half.zarr`,
      byteLength,
      crc32: "760cef95",
    });
    const segmented = (a: number, b: number) => ({
      byteLength: a + b,
      segments: [segment("202610120200", a), segment("202610120300", b)],
    });
    const shared = manifestFixture();
    const [tmp2m, prate] = shared.bundles as unknown as Record<string, unknown>[];
    tmp2m!.zarr = segmented(10, 20);
    prate!.zarr = segmented(5, 7);
    const manifest = validateManifest(shared);
    expect(zarrSegments(manifest.bundles[1]!.zarr!).map((store) => store.path)).toEqual(
      zarrSegments(manifest.bundles[0]!.zarr!).map((store) => store.path),
    );
    const twice = manifestFixture();
    storeBearing(twice).zarr = { byteLength: 20, segments: [segment("202610120200", 10), segment("202610120200", 10)] };
    expect(() => validateManifest(twice)).toThrow("duplicate");
    // A one-bundle segment is still named once in the whole manifest.
    const own = (byteLength: number) => ({
      byteLength,
      segments: [
        { path: "../../himawari.segments/202610120200/1a2b3c4d/ir104.half.zarr", byteLength, crc32: "760cef95" },
      ],
    });
    const notShared = manifestFixture();
    (notShared.bundles[0] as unknown as Record<string, unknown>).zarr = own(10);
    (notShared.bundles[1] as unknown as Record<string, unknown>).zarr = own(10);
    expect(() => validateManifest(notShared)).toThrow("duplicate");
  });

  it("accepts a segmented store and holds its segments to their own path rules", () => {
    const segment = (start: string, byteLength: number): ZarrStoreDescriptor => ({
      path: `../../himawari.segments/${start}/1a2b3c4d/ir104.half.zarr`,
      byteLength,
      crc32: "760cef95",
    });
    const segmented = () => ({ byteLength: 30, segments: [segment("202610120200", 10), segment("202610120300", 20)] });
    const withSegments = manifestFixture();
    storeBearing(withSegments).zarr = segmented();
    storeBearing(withSegments).variants[0]!.zarr = {
      byteLength: 5,
      segments: [{ path: "seg/tmp2m.half.zarr", byteLength: 5, crc32: "0d3a2e6b" }],
    } as unknown as ZarrStoreDescriptor;
    const manifest = validateManifest(withSegments);
    expect(zarrSegments(manifest.bundles[0]!.zarr!).map((store) => store.byteLength)).toEqual([10, 20]);
    expect(deliveryBytes({ zarr: manifest.bundles[0]!.zarr })).toBe(30);

    const cases: [(store: ReturnType<typeof segmented>) => unknown, string][] = [
      [(store) => ({ ...store, path: "ir104.half.zarr" }), "no path or crc32"],
      [(store) => ({ ...store, crc32: "760cef95" }), "no path or crc32"],
      [(store) => ({ ...store, segments: [] }), "segments must have at least 1 items"],
      [(store) => ({ ...store, byteLength: 31 }), "sum"],
      [
        (store) => ({ ...store, segments: [{ ...store.segments[0]!, path: "a/../b/ir104.zarr" }], byteLength: 10 }),
        "segments[0].path is malformed",
      ],
      [
        (store) => ({ ...store, segments: [{ ...store.segments[0]!, path: "../../../x/ir104.zarr" }], byteLength: 10 }),
        "segments[0].path is malformed",
      ],
      [
        (store) => ({ ...store, segments: [{ ...store.segments[0]!, path: "/x/ir104.zarr" }], byteLength: 10 }),
        "segments[0].path is malformed",
      ],
      [
        (store) => ({ ...store, segments: [{ ...store.segments[0]!, path: "../../x/ir104.xue" }], byteLength: 10 }),
        "segments[0].path is malformed",
      ],
      [(store) => ({ ...store, segments: [store.segments[0]!, store.segments[0]!], byteLength: 20 }), "duplicate"],
      [(store) => ({ ...store, segments: [{ ...store.segments[0]!, crc32: "dead" }], byteLength: 10 }), "crc32"],
    ];
    for (const [mutate, message] of cases) {
      const broken = manifestFixture();
      storeBearing(broken).zarr = mutate(segmented());
      expect(() => validateManifest(broken)).toThrow(message);
    }
    // A plain store never climbs out of the manifest's directory.
    const climbing = manifestFixture();
    storeBearing(climbing).zarr = zarrFixture("../../himawari.segments/x/ir104.zarr");
    expect(() => validateManifest(climbing)).toThrow("path");
    // Nor is a series companion ever segmented.
    const segmentedSeries = manifestFixture();
    (storeBearing(segmentedSeries) as { series?: unknown }).series = segmented();
    expect(() => validateManifest(segmentedSeries)).toThrow("path");
  });

  it("accepts an optional series store, and holds it to its own suffix", () => {
    const withSeries = manifestFixture();
    (storeBearing(withSeries) as { series?: unknown }).series = zarrFixture("gfs.2026081506/tmp2m.series.zarr");
    const manifest = validateManifest(withSeries);
    expect(manifest.bundles[0]!.series?.path).toBe("gfs.2026081506/tmp2m.series.zarr");
    expect(manifest.bundles[1]!.series).toBeUndefined();

    // A map-store path is not a series store: the suffix is the field's meaning.
    const wrongSuffix = manifestFixture();
    (storeBearing(wrongSuffix) as { series?: unknown }).series = zarrFixture();
    expect(() => validateManifest(wrongSuffix)).toThrow("path");
  });
});

describe("pickBundleVariant", () => {
  const half = variantFixture();

  it("returns null without variants", () => {
    expect(pickBundleVariant(undefined, 500, false)).toBeNull();
    expect(pickBundleVariant([], 500, true)).toBeNull();
  });

  it("always picks the smallest tier on constrained networks", () => {
    expect(pickBundleVariant([half], 4000, true)).toEqual(half);
  });

  it("picks the smallest tier that covers the view, else full resolution", () => {
    // Zoomed far out on a 1x display: 720 columns cover the view.
    expect(pickBundleVariant([half], 512, false)).toEqual(half);
    // Default view on a retina display needs more than 720 columns.
    expect(pickBundleVariant([half], 1607, false)).toBeNull();
  });

  it("lets a pinned preference override the view and the network", () => {
    // ?res=half: the reduced tier however wide the view is.
    expect(pickBundleVariant([half], 4000, false, "half")).toEqual(half);
    // ?res=full: the canonical bundle even on a metered connection.
    expect(pickBundleVariant([half], 512, true, "full")).toBeNull();
    // Explicit auto is the heuristic, unchanged.
    expect(pickBundleVariant([half], 512, false, "auto")).toEqual(half);
    expect(pickBundleVariant([half], 1607, false, "auto")).toBeNull();
  });

  it("falls back to full resolution when a dataset ships no tiers", () => {
    expect(pickBundleVariant(undefined, 512, false, "half")).toBeNull();
    expect(pickBundleVariant([], 512, true, "half")).toBeNull();
  });

  it("scales the need to a regional grid's own longitude span", () => {
    // The MRMS mosaic: 3500 columns over 70° of longitude, a 1750-column
    // half tier. A phone on the national view (world width 4096 px at
    // dpr 2) needs 4096 × 70 / 360 ≈ 800 columns of it — the half tier —
    // where the world's width compared bare would never take it.
    const regionalHalf = { ...half, width: 1750, height: 875 };
    expect(pickBundleVariant([regionalHalf], 4096, false, "auto", 70)).toEqual(regionalHalf);
    expect(pickBundleVariant([regionalHalf], 4096, false)).toBeNull();
    // A retina desktop on the same view (14 000 px) needs ~2 700 columns:
    // full resolution, and rightly so.
    expect(pickBundleVariant([regionalHalf], 14000, false, "auto", 70)).toBeNull();
    // A global grid's span is the world's, so the default is unchanged.
    expect(pickBundleVariant([half], 1607, false, "auto", 360)).toBeNull();
    expect(pickBundleVariant([half], 512, false, "auto", 360)).toEqual(half);
    // The pins and the constrained network still outrank the view.
    expect(pickBundleVariant([regionalHalf], 14000, true, "auto", 70)).toEqual(regionalHalf);
    expect(pickBundleVariant([regionalHalf], 512, false, "full", 70)).toBeNull();
  });

  describe("cell budget", () => {
    // The satellite ladder: a 3000 × 3000 disk over 120° of longitude
    // with half, quarter and eighth rungs (9 M, 2.25 M, 0.56 M and 0.14 M
    // cells a plane).
    const diskHalf = { ...half, path: "himawari.2026091800/ir104.half.xue", width: 1500, height: 1500 };
    const diskQuarter = { ...half, path: "himawari.2026091800/ir104.quarter.xue", width: 750, height: 750 };
    const diskEighth = { ...half, path: "himawari.2026091800/ir104.eighth.xue", width: 375, height: 375 };
    // The manifest lists the rungs widest first; the picker must not care.
    const ladder = [diskHalf, diskQuarter, diskEighth];
    const fullGrid = { width: 3000, height: 3000 };
    const budget = (cells: number, visibleShare = 1) => ({ cells, fullGrid, visibleShare });
    // A retina phone over the whole disk: 512 × 2^3 × 2 = 8192 px across the
    // world, which the picker scales to 2731 columns of the disk's 120° —
    // more than the half rung, so the view alone asks for the full tier.
    const zoomedOut = 8192;
    // Two zooms out: 667 columns of the disk, the quarter rung.
    const midway = 2000;
    // One zoom in from that: 1000 columns, the half rung.
    const closer = 3000;

    it("changes nothing without a budget", () => {
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120)).toBeNull();
      expect(pickBundleVariant(ladder, closer, false, "auto", 120)).toEqual(diskHalf);
      expect(pickBundleVariant(ladder, midway, false, "auto", 120)).toEqual(diskQuarter);
    });

    it("keeps the view's choice when a frame of it fits", () => {
      // A full GFS plane is 1.04 M cells: under the desktop budget.
      expect(
        pickBundleVariant([half], 1607, false, "auto", 360, {
          cells: 2_500_000,
          fullGrid: { width: 1440, height: 721 },
          visibleShare: 1,
        }),
      ).toBeNull();
      expect(pickBundleVariant(ladder, midway, false, "auto", 120, budget(2_500_000))).toEqual(diskQuarter);
    });

    it("steps down to the largest rung that fits when the choice is over budget", () => {
      // The full disk (9 M) is over the desktop budget; its half (2.25 M) fits.
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(2_500_000))).toEqual(diskHalf);
      // A four-gigabyte phone (1.25 M): the quarter.
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(1_250_000))).toEqual(diskQuarter);
      // The half rung chosen by the view, over a budget it does not fit:
      // the quarter, never a rung wider than the choice.
      expect(pickBundleVariant(ladder, closer, false, "auto", 120, budget(1_000_000))).toEqual(diskQuarter);
    });

    it("takes the smallest rung when nothing fits", () => {
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(100_000))).toEqual(diskEighth);
      expect(
        pickBundleVariant([half], 1607, false, "auto", 360, {
          cells: 1,
          fullGrid: { width: 1440, height: 721 },
          visibleShare: 1,
        }),
      ).toEqual(half);
    });

    it("leaves a pinned preference alone", () => {
      expect(pickBundleVariant(ladder, zoomedOut, false, "full", 120, budget(100_000))).toBeNull();
      expect(pickBundleVariant(ladder, 100, false, "half", 120, budget(1e12))).toEqual(diskEighth);
      // A slow connection still takes the smallest rung outright.
      expect(pickBundleVariant(ladder, 100, true, "auto", 120, budget(1e12))).toEqual(diskEighth);
    });

    it("scales a tier's cost by the share of the grid in view", () => {
      // Zoomed in on a storm covering a tenth of the disk, the full tier's
      // 9 M cells cost 0.9 M: under budget, and the streaming session only
      // decodes those tiles anyway.
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(2_500_000, 0.1))).toBeNull();
      // A quarter of it: 2.25 M, still under; a third: 3 M, the half rung.
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(2_500_000, 0.25))).toBeNull();
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(2_500_000, 1 / 3))).toEqual(diskHalf);
      // The share is clamped: more than the whole grid costs the whole grid,
      // and a view showing none of it costs nothing.
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(2_500_000, 4))).toEqual(diskHalf);
      expect(pickBundleVariant(ladder, zoomedOut, false, "auto", 120, budget(100_000, 0))).toBeNull();
    });
  });
});

describe("overlayResolutionPreference", () => {
  // The grids the shell meets, as `bundleVariantBudget` reports them:
  // twice the poster's size, so the numbers are the canonical plane's.
  const quarterDegree = { width: 1440, height: 722 }; // GFS, ECMWF, AIFS
  const tenth = { width: 3600, height: 1802 }; // IFS HRES
  const disk = { width: 3000, height: 3000 }; // a satellite full disk
  const degree = { width: 360, height: 182 }; // a 1° pressure grid
  const regional = { width: 3500, height: 1750 }; // the MRMS mosaic

  it("leaves an overlay on the smallest rung on every fine grid", () => {
    for (const grid of [quarterDegree, tenth, disk, regional]) {
      expect(isCoarseGrid(grid)).toBe(false);
      expect(overlayResolutionPreference("auto", grid)).toBe("half");
    }
  });

  it("opens an overlay at full resolution on a degree-scale grid", () => {
    // 360 × 182 is 65 520 cells — a quarter of the fine grids' smallest
    // rung — while its own half tier is 180 × 91, too few samples to trace
    // a contour through. The whole plane costs less than the ladder saves.
    expect(isCoarseGrid(degree)).toBe(true);
    expect(overlayResolutionPreference("auto", degree)).toBe("full");
  });

  it("puts the boundary at 512 squared", () => {
    expect(isCoarseGrid({ width: 512, height: 512 })).toBe(true);
    expect(isCoarseGrid({ width: 512, height: 513 })).toBe(false);
    // A degenerate grid says nothing, so it is not coarse.
    expect(isCoarseGrid({ width: 0, height: 512 })).toBe(false);
    expect(isCoarseGrid(undefined)).toBe(false);
    expect(isCoarseGrid(null)).toBe(false);
  });

  it("lets ?res= pin either end, coarse grid or not", () => {
    expect(overlayResolutionPreference("full", degree)).toBe("full");
    expect(overlayResolutionPreference("half", degree)).toBe("half");
    expect(overlayResolutionPreference("full", quarterDegree)).toBe("full");
    expect(overlayResolutionPreference("half", quarterDegree)).toBe("half");
  });

  it("keeps the overlay on the smallest rung when the run says nothing", () => {
    expect(overlayResolutionPreference("auto", undefined)).toBe("half");
  });

  it("is the preference the tier pick then reads", () => {
    // What `loadVariable` does with the answer: a coarse grid's overlay
    // takes the canonical bundle, a fine grid's the smallest rung, and
    // neither is touched by how wide the view happens to be.
    const coarseHalf = { ...variantFixture(), width: 180, height: 91 };
    const fineHalf = variantFixture();
    expect(pickBundleVariant([coarseHalf], 512, false, overlayResolutionPreference("auto", degree))).toBeNull();
    expect(pickBundleVariant([fineHalf], 4000, false, overlayResolutionPreference("auto", quarterDegree))).toEqual(
      fineHalf,
    );
  });
});

describe("settleBundleVariant", () => {
  const half = variantFixture();
  const diskHalf = { ...half, path: "himawari.2026091800/ir104.half.xue", width: 1500, height: 1500 };
  const diskQuarter = { ...half, path: "himawari.2026091800/ir104.quarter.xue", width: 750, height: 750 };
  const diskEighth = { ...half, path: "himawari.2026091800/ir104.eighth.xue", width: 375, height: 375 };
  const ladder = [diskHalf, diskQuarter, diskEighth];
  const fullGrid = { width: 3000, height: 3000 };
  const budget = (cells: number, visibleShare = 1) => ({ cells, fullGrid, visibleShare });
  // Columns of the disk the view can show: 512 × 2^zoom × dpr × 120 / 360.
  const columns = (zoom: number, dpr = 2) => 512 * 2 ** zoom * dpr;

  it("keeps the rung the plain pick agrees with", () => {
    // Zoom 1 on a retina display: 2048 px across the world, 683 columns
    // of the disk — the quarter rung, where the session already is.
    expect(settleBundleVariant(diskQuarter, ladder, columns(1), false, "auto", 120)).toBe(diskQuarter);
    expect(settleBundleVariant(null, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.1))).toBeNull();
  });

  it("moves a session opened on the storm down the ladder once the whole disk is in view", () => {
    // Opened zoomed in at the full tier, the camera now on the whole disk
    // showing 600 of its columns: the quarter rung, the one a fresh open
    // would take. (At 683 columns, zoom 1 on a retina display, the pick
    // lands one rung finer — the half — because the change is confirmed
    // with the need leaned a fifth up, 819 columns, which is over the
    // quarter's 750; the band is what keeps a resting camera still.)
    expect(settleBundleVariant(null, ladder, 600 * 3, false, "auto", 120, budget(2_500_000, 1))).toEqual(diskQuarter);
    expect(settleBundleVariant(null, ladder, columns(1), false, "auto", 120, budget(2_500_000, 1))).toEqual(diskHalf);
    // At zoom 2 (1365 columns) the half rung, which fits the budget whole.
    expect(settleBundleVariant(null, ladder, columns(2), false, "auto", 120, budget(2_500_000, 1))).toEqual(diskHalf);
    // The same view on a session opened coarse, zoomed in on a storm: up
    // to the full tier, since a tenth of the disk fits the budget.
    expect(settleBundleVariant(diskEighth, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.1))).toBeNull();
  });

  it("holds a rung inside the dead band around a boundary", () => {
    // Zoom 3 needs 1365 columns: the half rung. A camera resting a hair
    // past the boundary from the quarter (683 columns at zoom 2) asks for
    // 751 — over the quarter's 750 by a sliver — and the session stays.
    expect(settleBundleVariant(diskQuarter, ladder, 751 * 3, false, "auto", 120)).toBe(diskQuarter);
    // A fifth further and the half rung is taken.
    expect(settleBundleVariant(diskQuarter, ladder, 751 * 3 * 1.3, false, "auto", 120)).toEqual(diskHalf);
    // Coming down: at 749 columns the half session stays, at 600 it steps
    // to the quarter.
    expect(settleBundleVariant(diskHalf, ladder, 749 * 3, false, "auto", 120)).toBe(diskHalf);
    expect(settleBundleVariant(diskHalf, ladder, 600 * 3, false, "auto", 120)).toEqual(diskQuarter);
    // The budget's boundary has the same band: the full tier costs 9 M ×
    // share, so at a share of 0.27 (2.43 M, under 2.5 M) a coarse session
    // does not step up, and at 0.22 (1.98 M, under the tightened 2.0 M) it
    // does.
    expect(settleBundleVariant(diskHalf, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.27))).toBe(
      diskHalf,
    );
    expect(settleBundleVariant(diskHalf, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.22))).toBeNull();
    // And a full session over 0.29 of the disk (2.61 M, over 2.5 M but
    // under the loosened 3 M) holds, over 0.34 (3.06 M) steps down.
    expect(settleBundleVariant(null, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.29))).toBeNull();
    expect(settleBundleVariant(null, ladder, columns(5), false, "auto", 120, budget(2_500_000, 0.34))).toEqual(
      diskHalf,
    );
  });

  it("never moves a pinned or constrained session", () => {
    expect(settleBundleVariant(diskEighth, ladder, columns(6), false, "half", 120)).toBe(diskEighth);
    expect(settleBundleVariant(null, ladder, columns(0), false, "full", 120, budget(100))).toBeNull();
    expect(settleBundleVariant(diskEighth, ladder, columns(6), true, "auto", 120)).toBe(diskEighth);
    // A dataset without a ladder has nothing to move to.
    expect(settleBundleVariant(null, undefined, columns(6), false, "auto", 120)).toBeNull();
    expect(settleBundleVariant(null, [], columns(0), false, "auto", 120)).toBeNull();
  });
});

describe("visibleGridShare", () => {
  // The global 0.25° grid, 1440 × 721 from 180°W and 90°N.
  const global = {
    width: 1440,
    height: 721,
    firstLongitude: -180,
    firstLatitude: 90,
    longitudeStep: 0.25,
    latitudeStep: -0.25,
  };
  // The Himawari disk: 120° from 80.7°E across the antimeridian, 60°N to 60°S.
  const disk = {
    width: 3000,
    height: 3000,
    firstLongitude: 80.7,
    firstLatitude: 60,
    longitudeStep: 0.04,
    latitudeStep: -0.04,
  };

  it("is the product of the longitude and latitude overlaps over the grid's extent", () => {
    // A grid's extent is its cells' (`width × step`, as `tiles.ts` places
    // them), so the 721-row global grid reaches a quarter degree past the
    // south pole and a pole-to-pole view shows 180 / 180.25 of it.
    expect(visibleGridShare(global, { west: -180, east: 180, south: -90, north: 90 })).toBeCloseTo(180 / 180.25, 10);
    expect(visibleGridShare(global, { west: -180, east: 180, south: -91, north: 91 })).toBe(1);
    expect(visibleGridShare(global, { west: 0, east: 90, south: 0, north: 45.0625 })).toBeCloseTo(0.25 * 0.25, 10);
    expect(visibleGridShare(disk, { west: 120, east: 180, south: -30, north: 30 })).toBeCloseTo(0.5 * 0.5, 10);
  });

  it("measures longitude on the circle", () => {
    // The map panned across the antimeridian: MapLibre unwraps the east
    // edge past 180 rather than wrapping it, and the disk lies on both sides.
    expect(visibleGridShare(disk, { west: 170, east: 200.7, south: -60, north: 60 })).toBeCloseTo(30.7 / 120, 10);
    // The same view spelled on the far side of the circle.
    expect(visibleGridShare(disk, { west: -190, east: -159.3, south: -60, north: 60 })).toBeCloseTo(30.7 / 120, 10);
    // The disk's eastern third read at −160 to −180 with the west edge over
    // Japan: the view straddles the grid's own crossing.
    expect(visibleGridShare(disk, { west: 140, east: 220, south: -60, north: 60 })).toBeCloseTo(60.7 / 120, 10);
    // A view a turn or wider shows every longitude, however zoomed out.
    expect(visibleGridShare(disk, { west: -400, east: 400, south: -60, north: 60 })).toBe(1);
    expect(visibleGridShare(global, { west: -540, east: 180, south: -85, north: 85 })).toBeCloseTo(170 / 180.25, 10);
    // A wide view meets the grid from both ends at once: 80.7° to 100° on
    // one side, 190° to 200.7° on the other.
    expect(visibleGridShare(disk, { west: -170, east: 100, south: -60, north: 60 })).toBeCloseTo(
      (19.3 + 10.7) / 120,
      10,
    );
  });

  it("is zero where the view misses the grid and clamped to one", () => {
    expect(visibleGridShare(disk, { west: -100, east: -50, south: -30, north: 30 })).toBe(0);
    expect(visibleGridShare(disk, { west: 100, east: 150, south: 70, north: 80 })).toBe(0);
    expect(visibleGridShare(disk, { west: 0, east: 300, south: -85, north: 85 })).toBeCloseTo(1, 10);
  });

  it("takes a degenerate grid or bounds as wholly in view", () => {
    expect(visibleGridShare({ ...global, width: 0 }, { west: 0, east: 10, south: 0, north: 10 })).toBe(1);
    expect(visibleGridShare(global, { west: 10, east: 0, south: 0, north: 10 })).toBe(1);
    expect(visibleGridShare(global, { west: 0, east: Number.NaN, south: 0, north: 10 })).toBe(1);
  });
});

describe("crc32", () => {
  it("matches the IEEE reference vector", () => {
    // CRC-32/IEEE("123456789") = 0xCBF43926.
    expect(crc32Of(new TextEncoder().encode("123456789"))).toBe("cbf43926");
  });

  it("is chunking-invariant", () => {
    const data = new Uint8Array(1024).map((_, index) => (index * 31) & 0xff);
    let crc = CRC32_INITIAL;
    for (let offset = 0; offset < data.length; offset += 100) {
      crc = crc32Update(crc, data.subarray(offset, offset + 100));
    }
    expect(crc32Hex(crc)).toBe(crc32Of(data));
  });
});

describe("modelDefaultVariable", () => {
  it("opens the radar mosaic on its reflectivity and a forecast on the app's default", () => {
    expect(modelDefaultVariable("mrms", "prate")).toBe("cref");
    // The JMA nowcast publishes rate classes, not a reflectivity.
    expect(modelDefaultVariable("jma", "tmp2m")).toBe("prate");
    for (const model of ["gfs", "sflux", "ecmwf", "hrrr"] as const) {
      expect(modelDefaultVariable(model, "prate")).toBe("prate");
    }
  });
});

describe("dataset kinds", () => {
  it("marks the radar mosaics as observations and the forecasts as forecasts", () => {
    // Mirrors SourceSpec.observation in xue/sources.py; the viewer titles its
    // timeline off this (run cycle and lead time vs. series start and elapsed).
    expect(isObservationModel("cma")).toBe(true);
    expect(isObservationModel("mrms")).toBe(true);
    expect(isObservationModel("jma")).toBe(true);
    expect(isObservationModel("cwa")).toBe(true);
    for (const model of [
      "gfs",
      "sflux",
      "ecmwf",
      "ifs",
      "aifs",
      "ifshres",
      "cfs",
      "hrrr",
      "rrfs",
      "woofnam",
      "iconeu",
      "arpege",
      "gsm",
      "cmageps",
      "gefsaero",
      "cmadust",
      "silam",
    ] as const)
      expect(isObservationModel(model)).toBe(false);
  });

  it("marks only the aurora and HKO windows as running ahead of the clock", () => {
    // OVATION's grids are valid when the solar wind reaches the Earth, about
    // an hour after L1 measured it; an HKO window is one nowcast issue, every
    // frame of it 30 to 120 minutes ahead; the radar and imager windows are
    // past.
    expect(isNowcastModel("aurora")).toBe(true);
    expect(isObservationModel("aurora")).toBe(true);
    expect(isNowcastModel("hkonowcast")).toBe(true);
    expect(isObservationModel("hkonowcast")).toBe(true);
    for (const model of ["mrms", "jma", "cwa", "cma", "himawari", "goeseast", "gfs"] as const)
      expect(isNowcastModel(model)).toBe(false);
  });

  it("lists the live feeds, the twelve observation windows among them", () => {
    // Every live feed has a pointer to poll (mirrors
    // SourceSpec.latest_filename); the twelve observation windows are the
    // last of the switch order, then the mosaic — a view over the imagers
    // with no feed of its own — and NASA GIBS's daily imagery, read from
    // GIBS itself, close it.
    expect(FORECAST_MODEL_IDS).toEqual([
      "gfs",
      "sflux",
      "ecmwf",
      "ifs",
      "aifs",
      "ifshres",
      "cfs",
      "hrrr",
      "rrfs",
      "woofnam",
      "iconeu",
      "arpege",
      "gsm",
      "cmageps",
      "gefsaero",
      "cmadust",
      "silam",
      "mrms",
      "mrms3d",
      "jma",
      "hkonowcast",
      "cwa",
      "cma",
      "himawari",
      "himawarijp",
      "goeseast",
      "goeswest",
      "meteosat",
      "aurora",
      "geo",
      "gibs",
    ]);
    for (const model of FORECAST_MODEL_IDS) {
      if (FORECAST_MODELS[model].mosaic || FORECAST_MODELS[model].imagery)
        expect(FORECAST_MODELS[model].latestFilename).toBeUndefined();
      else expect(FORECAST_MODELS[model].latestFilename).toBeDefined();
      expect(isCaseOnlyModel(model)).toBe(false);
    }
    // Labels, products and pointers are the registry's
    // (tests/web/registries.test.ts). The seasonal run ships the forecast
    // core pair, so it takes the default `coreBundles` and the default
    // opening layer; only its rail differs, the sea surface standing where
    // the cloud does elsewhere.
    expect(FORECAST_MODELS.cfs.railCore).toEqual(["tmp2m", "prate", "wind10m", "tmpsfc"]);
    expect(FORECAST_MODELS.cfs.coreBundles).toBeUndefined();
    expect(FORECAST_MODELS.cfs.defaultVariable).toBeUndefined();
    // The two European sources (xuebuild/sources.py): ICON-EU is regional
    // on a regular grid, so it has a region to open on and no projected
    // domain to clip to; ARPEGE is global. Both ship the forecast core.
    expect(FORECAST_MODELS.iconeu.region).toEqual([-23.5, 29.5, 62.5, 70.5]);
    expect(FORECAST_MODELS.iconeu.domain).toBeUndefined();
    expect(FORECAST_MODELS.arpege.region).toBeUndefined();
    for (const model of ["iconeu", "arpege"] as const) expect(FORECAST_MODELS[model].coreBundles).toBeUndefined();
    // JMA's GSM ships no precipitation yet: the temperature alone is its
    // core, and the rail carries the synoptic charts beside the surface.
    expect(FORECAST_MODELS.gsm.region).toBeUndefined();
    expect(FORECAST_MODELS.gsm.coreBundles).toEqual(["tmp2m"]);
    expect(FORECAST_MODELS.gsm.railCore).toEqual(["tmp2m", "wind10m", "prmsl", "hgt500"]);
    // CMA's ensemble centre is global and ships the forecast core, but no
    // wind components: the gust stands where the wind does elsewhere.
    expect(FORECAST_MODELS.cmageps.region).toBeUndefined();
    expect(FORECAST_MODELS.cmageps.coreBundles).toBeUndefined();
    expect(FORECAST_MODELS.cmageps.railCore).toEqual(["tmp2m", "prate", "apcp24gt1", "gust", "tcdc"]);
    // The aerosol run ships no temperature and no precipitation: its core
    // is the total optical depth, which it opens on.
    expect(FORECAST_MODELS.gefsaero).toMatchObject({
      label: "GEFS-AEROSOLS",
      product: "chem-a2d-0p25",
      latestFilename: "latest-gefsaero.json",
      coreBundles: ["aod"],
      defaultVariable: "aod",
      railCore: ["aod", "pm25"],
    });
    // The CMA dust run (xuebuild/sources.py): regional on a regular 0.15°
    // grid, so a region of cell centres and no projected domain; its core
    // and opening field is the surface dust concentration, with the dust
    // optical depth behind the optical depth family's tile.
    expect(FORECAST_MODELS.cmadust).toMatchObject({
      label: "CMA-CW-DUST",
      product: "cma-cw-dust-0p15",
      latestFilename: "latest-cmadust.json",
      coreBundles: ["dustsfc"],
      defaultVariable: "dustsfc",
      railCore: ["dustsfc", "aod"],
    });
    expect(FORECAST_MODELS.cmadust.region).toEqual([25.0, 15.0, 150.1, 60.0]);
    expect(FORECAST_MODELS.cmadust.domain).toBeUndefined();
    // FMI's SILAM air-quality run (xuebuild/sources.py): global, so no
    // region and no domain; PM2.5 the core, the opening field and the rail.
    expect(FORECAST_MODELS.silam).toMatchObject({
      label: "SILAM",
      product: "silam-glob02",
      latestFilename: "latest-silam.json",
      coreBundles: ["pm25"],
      defaultVariable: "pm25",
      railCore: ["pm25"],
    });
    expect(FORECAST_MODELS.silam.region).toBeUndefined();
    expect(FORECAST_MODELS.silam.domain).toBeUndefined();
  });

  it("opens the Meteosat disk on the infrared channel, 60° either side of 0°", () => {
    // Mirrors the `meteosat` entry of SOURCES: the same channel and the
    // same composites as the other disks but not the dust confidence, the
    // region centred on the prime meridian; the hourly cadence is the
    // series' own axis (unitSeconds 3600) and nothing here, so the entry
    // is an ordinary observation.
    expect(FORECAST_MODELS.meteosat).toMatchObject({
      id: "meteosat",
      label: "METEOSAT",
      product: "fci-fldk-0p04",
      observation: true,
      coreBundles: ["ir104"],
      defaultVariable: "ir104",
      railCore: ["ir104", "dustrgb", "truecolor"],
      region: [-60, -60, 60, 60],
    });
    expect(isObservationModel("meteosat")).toBe(true);
  });

  it("opens the Himawari Japan box on a plain box, outside the mosaic", () => {
    // Mirrors the `himawarijp` entry of SOURCES: the himawari imager on
    // 24–46°N, 122–148°E at 0.01°, the window and three composites but no
    // dust confidence. A latitude/longitude box needs no projected
    // footprint to clip to, and the mosaic's longitude bands leave a nested
    // box out.
    expect(FORECAST_MODELS.himawarijp).toMatchObject({
      id: "himawarijp",
      label: "HIMAWARI-JP",
      product: "ahi-japan-0p01",
      observation: true,
      coreBundles: ["ir104"],
      defaultVariable: "ir104",
      railCore: ["ir104", "dustrgb", "truecolor"],
      region: [122, 24, 148, 46],
      subLongitude: FORECAST_MODELS.himawari.subLongitude,
      cadenceSeconds: 600,
    });
    expect(FORECAST_MODELS.himawarijp.domain).toBeUndefined();
    expect(isObservationModel("himawarijp")).toBe(true);
    expect(isNowcastModel("himawarijp")).toBe(false);
    expect(FORECAST_MODELS.geo.members).not.toContain("himawarijp");
  });

  it("opens the SWPC aurora probability on its own 1° grid", () => {
    // Mirrors the `aurora` entry of SOURCES: a space-weather observation
    // whose window is grown from a frame cache, five minutes a frame.
    expect(FORECAST_MODELS.aurora).toMatchObject({
      id: "aurora",
      label: "SWPC-AURORA",
      product: "ovation-aurora-1p00",
      latestFilename: "latest-aurora.json",
      observation: true,
      coreBundles: ["aurora"],
      defaultVariable: "aurora",
      railCore: ["aurora"],
    });
    expect(isObservationModel("aurora")).toBe(true);
  });

  it("opens the HKO rainfall nowcast on the precipitation rate over the Pearl River Delta", () => {
    // Mirrors the `hkonowcast` entry of SOURCES: one issue's four
    // half-hourly accumulations as rates, valid times on six-minute marks.
    expect(FORECAST_MODELS.hkonowcast).toMatchObject({
      id: "hkonowcast",
      label: "HKO-NOWCAST",
      product: "hongkong-prate",
      latestFilename: "latest-hkonowcast.json",
      observation: true,
      leadsClock: true,
      coreBundles: ["prate"],
      cadenceSeconds: 360,
      defaultVariable: "prate",
      railCore: ["prate"],
    });
    const [west, south, east, north] = FORECAST_MODELS.hkonowcast.region!;
    // Hong Kong Observatory headquarters, 22.302°N 114.174°E.
    expect(west < 114.174 && 114.174 < east && south < 22.302 && 22.302 < north).toBe(true);
  });

  it("opens the CWA radar composite on the reflectivity over Taiwan", () => {
    // Mirrors the `cwa` entry of SOURCES: a past window of ten-minute
    // mosaics, reflectivity only.
    expect(FORECAST_MODELS.cwa).toMatchObject({
      id: "cwa",
      label: "CWA-RADAR",
      product: "taiwan-cref",
      latestFilename: "latest-cwa.json",
      observation: true,
      coreBundles: ["cref"],
      cadenceSeconds: 600,
      defaultVariable: "cref",
      railCore: ["cref"],
    });
    expect(isNowcastModel("cwa")).toBe(false);
    const [west, south, east, north] = FORECAST_MODELS.cwa.region!;
    // Taipei, 25.033°N 121.565°E, and the grid's first and last cell centres.
    expect(west < 121.565 && 121.565 < east && south < 25.033 && 25.033 < north).toBe(true);
    expect(west <= 115.0081 && 126.5081 <= east && south <= 17.9982 && 28.9982 <= north).toBe(true);
  });

  it("opens the two GOES disks on the infrared channel, the West one past the antimeridian", () => {
    // Mirrors the `goeseast` / `goeswest` entries of SOURCES: the same
    // channel and product as Himawari, each disk 60° either side of its
    // slot; GOES-West's region is spelled past 180 so it crosses the
    // antimeridian the way Himawari's does.
    for (const id of ["goeseast", "goeswest"] as const) {
      expect(FORECAST_MODELS[id]).toMatchObject({
        id,
        product: "abi-fldk-0p04",
        observation: true,
        coreBundles: ["ir104"],
        defaultVariable: "ir104",
        railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
      });
      expect(isObservationModel(id)).toBe(true);
    }
    expect(FORECAST_MODELS.goeseast.label).toBe("GOES-EAST");
    expect(FORECAST_MODELS.goeseast.region).toEqual([-135.2, -60, -15.2, 60]);
    expect(FORECAST_MODELS.goeswest.label).toBe("GOES-WEST");
    expect(FORECAST_MODELS.goeswest.region).toEqual([163, -60, 283, 60]);
  });

  it("opens the Himawari imagery on its infrared channel over the disk", () => {
    // Mirrors the `himawari` entry of SOURCES: one channel, on a grid that
    // runs past the antimeridian.
    expect(FORECAST_MODELS.himawari).toMatchObject({
      label: "HIMAWARI",
      product: "ahi-fldk-0p04",
      observation: true,
      coreBundles: ["ir104"],
      defaultVariable: "ir104",
      railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
      region: [80.7, -60, 200.7, 60],
    });
    expect(isObservationModel("himawari")).toBe(true);
  });

  it("opens the CMA mosaic on its reflectivity over its own region", () => {
    // Mirrors the `cma` entry of SOURCES: the mosaic ships cref alone, on
    // the zoom-5 tile grid the archive keeps.
    expect(modelDefaultVariable("cma", "tmp2m")).toBe("cref");
    expect(FORECAST_MODELS.cma.coreBundles).toEqual(["cref"]);
    expect(FORECAST_MODELS.cma.region).toEqual([67.5, 11.25, 146.25, 56.25]);
  });

  it("accepts a live pointer naming a round of a rolling window", () => {
    // The MRMS pointer names `<model>.<run>/<HHMM>/manifest.json`: one
    // directory deeper than a forecast's, relative like it, and the run
    // stays the window's first hour.
    const pointer = {
      schemaVersion: 1,
      model: "NOAA-MRMS",
      product: "conus-cref",
      run: "2026091321",
      runTime: "2026-09-13T21:00:00Z",
      manifestPath: "mrms.2026091321/0035/manifest.json",
      manifestCrc32: "0badf00d",
    };
    expect(validateLatestPointer(pointer, "mrms").manifestPath).toBe("mrms.2026091321/0035/manifest.json");
    expect(() => validateLatestPointer(pointer, "cma")).toThrow();
  });

  it("admits an mrms case manifest by its own identity and core set", () => {
    // Mirrors the `mrms` entry of SOURCES: the NOAA mosaic is a second
    // radar dataset, keyed by its own model and product strings, with the
    // reflectivity as its one required bundle and the rate optional.
    const mrms = {
      schemaVersion: 5,
      model: "NOAA-MRMS",
      product: "conus-cref",
      runTime: "2021-08-29T12:00:00Z",
      forecastHours: 12,
      bundles: [
        { variable: "cref", path: "showcase/ida-2021/cref.xue", byteLength: 1, crc32: "00000000" },
        { variable: "prate", path: "showcase/ida-2021/prate.xue", byteLength: 1, crc32: "00000001" },
      ],
    };
    expect(validateManifest(mrms, "mrms").bundles).toHaveLength(2);
    expect(validateManifest({ ...mrms, bundles: [mrms.bundles[0]!] }, "mrms").bundles).toHaveLength(1);
    expect(() => validateManifest({ ...mrms, bundles: [mrms.bundles[1]!] }, "mrms")).toThrow(
      /no bundle for variable cref/,
    );
    // The two mosaics are not interchangeable.
    expect(() => validateManifest(mrms, "cma")).toThrow();
    expect(FORECAST_MODELS.mrms.region).toEqual([-130, 20, -60, 55]);
  });

  it("knows the woof nest as a forecast reached through its cases alone", () => {
    // Mirrors the `woof` entry of SOURCES: Recast's WRF-ARW nest over Mount
    // Fuji is a forecast (a run cycle, lead times) with no live pointer —
    // the first such dataset — so it is in the table (a case names it by
    // its manifest strings) but not in the switch or behind `?model=`.
    expect(FORECAST_MODELS.woof).toMatchObject({
      id: "woof",
      label: "WOOF-WRF",
      product: "nest",
      coreBundles: ["tmp2m"],
      defaultVariable: "tmpsfc",
      railCore: ["tmpsfc", "tmp2m", "wind10m", "lcdc"],
    });
    expect(FORECAST_MODELS.woof.latestFilename).toBeUndefined();
    expect(FORECAST_MODELS.woof.observation).toBeUndefined();
    expect(FORECAST_MODELS.woof.region).toBeUndefined();
    expect(FORECAST_MODELS.woof.domain).toBeUndefined();
    expect(isCaseOnlyModel("woof")).toBe(true);
    expect(isCaseOnlyModel("geo")).toBe(false);
    expect(isCaseOnlyModel("hrrr")).toBe(false);
    expect(isObservationModel("woof")).toBe(false);
    expect(FORECAST_MODEL_IDS).not.toContain("woof");
    const nest = {
      schemaVersion: 5,
      model: "WOOF-WRF",
      product: "nest",
      runTime: "2026-10-10T00:00:00Z",
      forecastHours: 36,
      bundles: [
        { variable: "tmp2m", path: "tmp2m.xue", byteLength: 1, crc32: "00000000" },
        { variable: "tmpsfc", path: "tmpsfc.xue", byteLength: 1, crc32: "00000000" },
      ],
    };
    expect(validateManifest(nest, "woof").bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "tmpsfc"]);
    // A case ships only the bundles its event is about: the core is a
    // live-run rule, which a case manifest is admitted without.
    const subset = { ...nest, bundles: [nest.bundles[1]!] };
    expect(() => validateManifest(subset, "woof")).toThrow(/no bundle for variable tmp2m/);
    expect(validateManifest(subset, "woof", { requireCoreVariables: false }).bundles).toHaveLength(1);
    // Not interchangeable with the other WRF-based source.
    expect(() => validateManifest(nest, "hrrr")).toThrow();
    expect(() => validateManifest({ ...nest, model: "HRRR", product: "wrfsfc" }, "woof")).toThrow();
  });

  it("knows the two EFAS runs as forecasts reached through their cases alone", () => {
    // Mirrors the `efas` and `efaswb` entries of SOURCES: EFAS v5 river
    // discharge, the HRES forecast and the water-balance analysis on the
    // same 1-arcmin European grid and the same six-hourly axis, neither
    // with a live pointer — like the WOOF nest, in the table (a case names
    // it by its manifest strings) but not in the switch or behind `?model=`.
    expect(FORECAST_MODELS.efas).toMatchObject({
      id: "efas",
      label: "EFAS-v5",
      product: "hres",
      coreBundles: ["dis06"],
      defaultVariable: "disrp",
      railCore: ["disrp", "dis06", "upstream"],
      region: [-25.25, 22.75, 50.25, 72.25],
    });
    expect(FORECAST_MODELS.efaswb).toMatchObject({
      id: "efaswb",
      label: "EFAS-v5-WB",
      product: "water_balance",
      coreBundles: ["dis06"],
      defaultVariable: "disrp",
    });
    for (const model of ["efas", "efaswb"] as const) {
      expect(FORECAST_MODELS[model].latestFilename).toBeUndefined();
      expect(FORECAST_MODELS[model].domain).toBeUndefined();
      expect(isCaseOnlyModel(model)).toBe(true);
      expect(isObservationModel(model)).toBe(false);
      expect(FORECAST_MODEL_IDS).not.toContain(model);
      expect(modelDefaultVariable(model, "prate")).toBe("disrp");
    }
    // A case: a crop of the 4530 × 2970 grid, the 20-frame axis from +6 h
    // to +120 h, the three river bundles as Zarr stores.
    const store = (id: string) => ({ zarr: { path: `${id}.zarr`, byteLength: 1, crc32: "00000000" } });
    const flood = {
      schemaVersion: 5,
      model: "EFAS-v5",
      product: "hres",
      runTime: "2024-10-28T00:00:00Z",
      forecastHours: 120,
      bundles: [
        { variable: "disrp", ...store("disrp") },
        { variable: "dis06", ...store("dis06") },
        { variable: "upstream", ...store("upstream") },
      ],
    };
    expect(validateManifest(flood, "efas").bundles.map((bundle) => bundle.variable)).toEqual([
      "disrp",
      "dis06",
      "upstream",
    ]);
    const classesOnly = { ...flood, bundles: [flood.bundles[0]!] };
    expect(() => validateManifest(classesOnly, "efas")).toThrow(/no bundle for variable dis06/);
    expect(validateManifest(classesOnly, "efas", { requireCoreVariables: false }).bundles).toHaveLength(1);
    const balance = { ...flood, model: "EFAS-v5-WB", product: "water_balance" };
    expect(validateManifest(balance, "efaswb").bundles).toHaveLength(3);
    // The two runs are not interchangeable, and each product is its own.
    expect(() => validateManifest(flood, "efaswb")).toThrow();
    expect(() => validateManifest(balance, "efas")).toThrow();
    expect(() => validateManifest({ ...flood, product: "water_balance" }, "efas")).toThrow(
      /unsupported manifest product/,
    );
    // The whole grid and the full axis pass the bundle metadata validator:
    // it has no size ceiling, and twenty frames fit the u16 offsets.
    const whole = parseBundleMetadata(
      JSON.stringify({
        schemaVersion: 3,
        model: "EFAS-v5",
        runTime: "2024-10-28T00:00:00Z",
        time: { unitSeconds: 3600, firstFrameOffset: 6, frameCount: 20, frameStep: 6 },
        grid: {
          width: 4530,
          height: 2970,
          firstLongitude: -25.241666666666667,
          firstLatitude: 72.24166666666667,
          longitudeStep: 1 / 60,
          latitudeStep: -1 / 60,
          wrapLongitude: false,
        },
        variables: [
          {
            numericId: 1,
            id: "dis06",
            label: "River discharge, 6 h mean",
            unit: "m³/s",
            parameter: {
              discipline: 1,
              parameterCategory: 0,
              parameterNumber: 7,
              typeOfFirstFixedSurface: 1,
              scaleFactorOfFirstFixedSurface: null,
              scaledValueOfFirstFixedSurface: null,
              typeOfStatisticalProcessing: 0,
            },
            quantization: {
              type: "log1p",
              trace: 0.1,
              scale: 10,
              maximum: 100000,
              minimumCode: 1,
              maximumCode: 253,
              zeroCode: 0,
              overflowCode: 254,
              nodataCode: 255,
            },
          },
        ],
      }),
    );
    expect(frameOffsets(whole.time)).toHaveLength(20);
    expect(frameOffsets(whole.time)[0]).toBe(6);
    expect(frameOffsets(whole.time)[19]).toBe(120);
    expect(identifyBundle(whole.variables)?.identity).toEqual({ family: "dis06", level: null, vector: false });
  });

  it("knows ERA5 as a reanalysis reached through its cases alone", () => {
    // Mirrors the `era5` entry of SOURCES: hourly on the 0.25° grid from
    // the window's first hour, every frame an analysis; no live pointer.
    expect(FORECAST_MODELS.era5).toMatchObject({
      id: "era5",
      label: "ERA5",
      product: "reanalysis-single-levels",
      coreBundles: ["tmp2m"],
      railCore: ["tmp2m", "wind10m", "gust", "dpt2m"],
    });
    expect(FORECAST_MODELS.era5.latestFilename).toBeUndefined();
    expect(isCaseOnlyModel("era5")).toBe(true);
    expect(isObservationModel("era5")).toBe(false);
    expect(FORECAST_MODEL_IDS).not.toContain("era5");
    const store = (id: string) => ({ zarr: { path: `${id}.zarr`, byteLength: 1, crc32: "00000000" } });
    const reanalysis = {
      schemaVersion: 5,
      model: "ERA5",
      product: "reanalysis-single-levels",
      runTime: "2026-10-08T00:00:00Z",
      forecastHours: 192,
      bundles: ["wind10m", "gust", "tmp2m", "dpt2m"].map((id) => ({ variable: id, ...store(id) })),
    };
    expect(validateManifest(reanalysis, "era5").bundles).toHaveLength(4);
    expect(() => validateManifest(reanalysis, "gfs")).toThrow();
    expect(() => validateManifest({ ...reanalysis, product: "pgrb2.0p25" }, "era5")).toThrow(
      /unsupported manifest product/,
    );
  });

  it("knows CAMS as an aerosol analysis reached through its cases alone", () => {
    // Mirrors the `cams` entry of SOURCES: three-hourly on the 0.4° grid
    // from the window's first hour, GEFS-Aerosols' own bundles; no pointer.
    expect(FORECAST_MODELS.cams).toMatchObject({
      id: "cams",
      label: "CAMS",
      product: "global-composition-analysis",
      coreBundles: ["aod"],
      defaultVariable: "aod",
      railCore: ["aod", "pm25"],
    });
    expect(FORECAST_MODELS.cams.latestFilename).toBeUndefined();
    expect(isCaseOnlyModel("cams")).toBe(true);
    expect(isObservationModel("cams")).toBe(false);
    expect(FORECAST_MODEL_IDS).not.toContain("cams");
    const store = (id: string) => ({ zarr: { path: `${id}.zarr`, byteLength: 1, crc32: "00000000" } });
    const analysis = {
      schemaVersion: 5,
      model: "CAMS",
      product: "global-composition-analysis",
      runTime: "2026-09-01T00:00:00Z",
      forecastHours: 1365,
      bundles: ["aod", "aodorg", "pm25"].map((id) => ({ variable: id, ...store(id) })),
    };
    expect(validateManifest(analysis, "cams").bundles).toHaveLength(3);
    expect(() => validateManifest(analysis, "gefsaero")).toThrow();
  });

  it("admits a CMA-CW-DUST run on its surface dust concentration and refuses one without it", () => {
    // Mirrors the `cmadust` entry of SOURCES: seven days, hourly to F072
    // then three-hourly, two bundles, the dust concentration the core.
    const store = (id: string) => ({ zarr: { path: `${id}.zarr`, byteLength: 1, crc32: "00000000" } });
    const run = {
      schemaVersion: 5,
      model: "CMA-CW-DUST",
      product: "cma-cw-dust-0p15",
      runTime: "2026-10-30T00:00:00Z",
      forecastHours: 168,
      bundles: ["dustsfc", "aoddust"].map((id) => ({ variable: id, ...store(id) })),
    };
    expect(validateManifest(run, "cmadust").bundles.map((bundle) => bundle.variable)).toEqual(["dustsfc", "aoddust"]);
    expect(() => validateManifest(run, "gefsaero")).toThrow();
    expect(() => validateManifest({ ...run, bundles: run.bundles.slice(1) }, "cmadust")).toThrow(/dustsfc/);
    expect(modelDefaultVariable("cmadust", "prate")).toBe("dustsfc");
    expect(isObservationModel("cmadust")).toBe(false);
    expect(isCaseOnlyModel("cmadust")).toBe(false);
  });

  it("admits a SILAM run on its surface PM2.5 and refuses one without it", () => {
    // Mirrors the `silam` entry of SOURCES: five days from F001, hourly to
    // F072 then three-hourly, PM2.5 and PM10.
    const store = (id: string) => ({ zarr: { path: `${id}.zarr`, byteLength: 1, crc32: "00000000" } });
    const run = {
      schemaVersion: 5,
      model: "SILAM",
      product: "silam-glob02",
      runTime: "2026-11-03T00:00:00Z",
      forecastHours: 120,
      bundles: ["pm25", "pm10"].map((id) => ({ variable: id, ...store(id) })),
    };
    expect(validateManifest(run, "silam").bundles.map((bundle) => bundle.variable)).toEqual(["pm25", "pm10"]);
    expect(() => validateManifest(run, "gefsaero")).toThrow();
    expect(() => validateManifest({ ...run, bundles: run.bundles.slice(1) }, "silam")).toThrow(/pm25/);
    expect(modelDefaultVariable("silam", "prate")).toBe("pm25");
    expect(isObservationModel("silam")).toBe(false);
    expect(isCaseOnlyModel("silam")).toBe(false);
  });

  it("admits an mrms3d manifest with its 33-level reflectivity volume as the core", () => {
    // Mirrors the `mrms3d` entry of SOURCES: the MRMS 3D reflectivity is a
    // dataset of its own beside the composite, one `refl3d` bundle that
    // must ship, opened on itself over the CONUS region.
    expect(FORECAST_MODELS.mrms3d).toMatchObject({
      id: "mrms3d",
      label: "NOAA-MRMS3D",
      product: "conus-refl3d",
      latestFilename: "latest-mrms3d.json",
      observation: true,
      coreBundles: ["refl3d"],
      defaultVariable: "refl3d",
      railCore: ["refl3d"],
      region: [-130, 20, -60, 55],
    });
    expect(isObservationModel("mrms3d")).toBe(true);
    expect(isNowcastModel("mrms3d")).toBe(false);
    const volume = {
      schemaVersion: 5,
      model: "NOAA-MRMS3D",
      product: "conus-refl3d",
      runTime: "2026-10-05T00:00:00Z",
      forecastHours: 3,
      bundles: [{ variable: "refl3d", path: "refl3d.xue", byteLength: 1, crc32: "00000000" }],
    };
    expect(validateManifest(volume, "mrms3d").bundles.map((bundle) => bundle.variable)).toEqual(["refl3d"]);
    expect(() =>
      validateManifest({ ...volume, bundles: [{ ...volume.bundles[0]!, variable: "cref" }] }, "mrms3d"),
    ).toThrow(/no bundle for variable refl3d/);
    // The composite mosaic and the volume are not interchangeable.
    expect(() => validateManifest(volume, "mrms")).toThrow();
    expect(() => validateManifest({ ...volume, model: "NOAA-MRMS", product: "conus-cref" }, "mrms3d")).toThrow();
    const pointer = {
      schemaVersion: 1,
      model: "NOAA-MRMS3D",
      product: "conus-refl3d",
      run: "2026100500",
      runTime: "2026-10-05T00:00:00Z",
      manifestPath: "mrms3d.2026100500/0030/manifest.json",
      manifestCrc32: "0badf00d",
    };
    expect(validateLatestPointer(pointer, "mrms3d").manifestPath).toBe("mrms3d.2026100500/0030/manifest.json");
    expect(() => validateLatestPointer(pointer, "mrms")).toThrow();
  });

  it("admits a jma manifest by its own identity, with the rate as its core", () => {
    // Mirrors the `jma` entry of SOURCES: the nowcast is precipitation
    // intensity classes under prate, the one bundle a live window must ship.
    const jma = {
      schemaVersion: 5,
      model: "JMA-HRPNS",
      product: "japan-prate",
      runTime: "2026-09-16T00:00:00Z",
      forecastHours: 3,
      bundles: [{ variable: "prate", path: "prate.xue", byteLength: 1, crc32: "00000000" }],
    };
    expect(validateManifest(jma, "jma").bundles).toHaveLength(1);
    expect(() => validateManifest({ ...jma, bundles: [{ ...jma.bundles[0]!, variable: "cref" }] }, "jma")).toThrow(
      /no bundle for variable prate/,
    );
    expect(() => validateManifest(jma, "mrms")).toThrow();
    expect(FORECAST_MODELS.jma.region).toEqual([121, 20.5, 149, 45.5]);
    expect(FORECAST_MODELS.jma.coreBundles).toEqual(["prate"]);
  });

  it("requires each dataset's own core bundles of a live manifest", () => {
    // Mirrors SourceSpec.core_bundle_ids: the tmp2m/prate pair on a
    // forecast, the reflectivity alone on a radar mosaic, which has no
    // temperature to publish.
    const radar = {
      schemaVersion: 5,
      model: "CMA-RADAR",
      product: "l3-mst-cref",
      runTime: "2026-05-10T00:00:00Z",
      forecastHours: 6,
      bundles: [{ variable: "cref", path: "showcase/x/cref.xue", byteLength: 1, crc32: "00000000" }],
    };
    expect(validateManifest(radar, "cma").bundles).toHaveLength(1);
    const withoutReflectivity = { ...radar, bundles: [{ ...radar.bundles[0]!, variable: "prate" }] };
    expect(() => validateManifest(withoutReflectivity, "cma")).toThrow(/no bundle for variable cref/);
    expect(() => validateManifest(withoutReflectivity, "cma", { requireCoreVariables: false })).not.toThrow();
    for (const model of ["gfs", "sflux", "ecmwf", "hrrr"] as const)
      expect(FORECAST_MODELS[model].coreBundles).toBeUndefined();
    expect(FORECAST_MODELS.mrms.coreBundles).toEqual(["cref"]);
  });
});

describe("parseBundleMetadata", () => {
  const metadata = {
    schemaVersion: 1,
    model: "GFS",
    product: "pgrb2.0p25",
    runTime: "2026-08-15T06:00:00Z",
    time: { firstForecastHour: 0, stepHours: 1, frameCount: 121 },
    grid: {
      width: 1440,
      height: 721,
      layout: "row-major",
      rowOrder: "north-to-south",
      columnOrder: "west-to-east",
      firstLongitude: -180,
      firstLatitude: 90,
      longitudeStep: 0.25,
      latitudeStep: -0.25,
      wrapLongitude: true,
    },
    variables: [
      {
        numericId: 1,
        id: "tmp2m",
        label: "2 meter temperature",
        unit: "°C",
        quantization: {
          type: "linear",
          offset: -60,
          scale: 0.5,
          minimumCode: 0,
          maximumCode: 220,
          nodataCode: 255,
        },
      },
    ],
  };

  it("accepts valid embedded metadata", () => {
    const parsed = parseBundleMetadata(JSON.stringify(metadata));
    expect(parsed.time.frameCount).toBe(121);
  });

  const mixedHours = [0, 1, 2, 3, 6, 9];
  const mixedMetadata = {
    ...metadata,
    schemaVersion: 2,
    time: { firstForecastHour: 0, frameCount: mixedHours.length, hours: mixedHours },
  };

  const parameter = {
    discipline: 0,
    parameterCategory: 0,
    parameterNumber: 0,
    typeOfFirstFixedSurface: 103,
    scaleFactorOfFirstFixedSurface: 0,
    scaledValueOfFirstFixedSurface: 2,
  };
  const v3Metadata = {
    ...metadata,
    schemaVersion: 3,
    time: { unitSeconds: 3600, firstFrameOffset: 0, frameCount: 121, frameStep: 1 },
    variables: [{ ...metadata.variables[0], parameter }],
  };

  it("accepts a 16-bit codebook, as a series store's widened variable carries", () => {
    const series = {
      ...v3Metadata,
      variables: [
        {
          ...v3Metadata.variables[0],
          quantization: {
            type: "linear",
            offset: -90,
            scale: 0.1,
            minimumCode: 0,
            maximumCode: 1500,
            nodataCode: 65535,
          },
        },
      ],
    };
    const parsed = parseBundleMetadata(JSON.stringify(series));
    expect(parsed.variables[0]!.quantization).toMatchObject({ maximumCode: 1500, nodataCode: 65535 });
    const rate = {
      ...series,
      variables: [
        {
          ...series.variables[0],
          quantization: {
            type: "linear",
            offset: 0,
            scale: 0.01,
            minimumCode: 0,
            maximumCode: 65500,
            nodataCode: 65535,
          },
        },
      ],
    };
    expect(parseBundleMetadata(JSON.stringify(rate)).variables[0]!.quantization.maximumCode).toBe(65500);
  });

  it("rejects a code past 16 bits, negative or not an integer", () => {
    for (const [key, code] of [
      ["nodataCode", 65536],
      ["maximumCode", 70000],
      ["minimumCode", -1],
      ["maximumCode", 1500.5],
    ] as const) {
      const broken = {
        ...v3Metadata,
        variables: [
          { ...v3Metadata.variables[0], quantization: { ...v3Metadata.variables[0]!.quantization, [key]: code } },
        ],
      };
      expect(() => parseBundleMetadata(JSON.stringify(broken)), `${key} ${code}`).toThrow();
      // The hand check holds the versions no schema covers to it too.
      const legacy = {
        ...metadata,
        variables: [
          { ...metadata.variables[0], quantization: { ...metadata.variables[0]!.quantization, [key]: code } },
        ],
      };
      expect(() => parseBundleMetadata(JSON.stringify(legacy)), `v1 ${key} ${code}`).toThrow(/quantization/);
    }
  });

  it("still reads the schemaVersion 1 and 2 whole-hour axes", () => {
    // Published runs carry these; their offsets are their forecast hours.
    const mixed = parseBundleMetadata(JSON.stringify(mixedMetadata));
    expect(frameOffsets(mixed.time)).toEqual(mixedHours);
    expect(axisUnitSeconds(mixed.time)).toBe(3600);
    const uniform = parseBundleMetadata(JSON.stringify(metadata));
    const offsets = frameOffsets(uniform.time);
    expect(offsets).toHaveLength(121);
    expect(offsets[0]).toBe(0);
    expect(offsets[120]).toBe(120);
    expect(axisUnitSeconds(uniform.time)).toBe(3600);
  });

  it("reads a sub-hourly schemaVersion 3 axis", () => {
    // The radar mosaic publishes every six minutes, with gaps where a slot
    // was never published.
    const sixMinute = {
      ...v3Metadata,
      time: { unitSeconds: 360, firstFrameOffset: 0, frameCount: 4, frameOffsets: [0, 1, 2, 4] },
    };
    const parsed = parseBundleMetadata(JSON.stringify(sixMinute));
    expect(axisUnitSeconds(parsed.time)).toBe(360);
    expect(frameOffsets(parsed.time)).toEqual([0, 1, 2, 4]);
    expect(sameTimeAxis(parsed.time, metadata.time as never)).toBe(false);
  });

  it("rejects a unit finer or coarser than the axis needs", () => {
    // An hourly series cannot call itself six-minute...
    expect(() =>
      parseBundleMetadata(
        JSON.stringify({
          ...v3Metadata,
          time: { unitSeconds: 360, firstFrameOffset: 0, frameCount: 3, frameStep: 10 },
        }),
      ),
    ).toThrow();
    // ...and the unit must divide an hour.
    expect(() =>
      parseBundleMetadata(
        JSON.stringify({
          ...v3Metadata,
          time: { unitSeconds: 7, firstFrameOffset: 0, frameCount: 3, frameStep: 1 },
        }),
      ),
    ).toThrow();
  });

  it("keeps the two time-block shapes apart", () => {
    // A v3 block below version 3, and the v1/v2 keys inside a v3 file.
    expect(() =>
      parseBundleMetadata(
        JSON.stringify({
          ...metadata,
          time: { unitSeconds: 3600, firstFrameOffset: 0, frameCount: 3, frameStep: 1 },
        }),
      ),
    ).toThrow();
    expect(() =>
      parseBundleMetadata(
        JSON.stringify({ ...v3Metadata, time: { firstForecastHour: 0, stepHours: 1, frameCount: 3 } }),
      ),
    ).toThrow();
  });

  it("compares axes by frame list", () => {
    const uniform = parseBundleMetadata(JSON.stringify(metadata)).time;
    const mixed = parseBundleMetadata(JSON.stringify(mixedMetadata)).time;
    expect(sameTimeAxis(uniform, { ...uniform })).toBe(true);
    expect(sameTimeAxis(uniform, mixed)).toBe(false);
  });

  it("accepts a schemaVersion 3 GRIB2 parameter block", () => {
    const parsed = parseBundleMetadata(JSON.stringify(v3Metadata));
    expect(parsed.variables[0]!.parameter?.typeOfFirstFixedSurface).toBe(103);
    // A surface with no value writes both halves null, as GRIB2 does.
    const entireAtmosphere = {
      ...v3Metadata,
      variables: [
        {
          ...v3Metadata.variables[0],
          id: "cref",
          parameter: {
            discipline: 0,
            parameterCategory: 16,
            parameterNumber: 5,
            typeOfFirstFixedSurface: 10,
            scaleFactorOfFirstFixedSurface: null,
            scaledValueOfFirstFixedSurface: null,
          },
        },
      ],
    };
    expect(parseBundleMetadata(JSON.stringify(entireAtmosphere)).schemaVersion).toBe(3);
  });

  it("reads the 33-level MRMS reflectivity volume as one bundle", () => {
    // MergedReflectivityQC on constant altitudes (local discipline 209,
    // category 9, number 0, surface 102 in metres above mean sea level),
    // 0.5 to 19 km, numbered 1..33 in level order.
    const levels = [
      500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000,
      7500, 8000, 8500, 9000, 10000, 11000, 12000, 13000, 14000, 15000, 16000, 17000, 18000, 19000,
    ];
    const volume = {
      ...v3Metadata,
      model: "NOAA-MRMS3D",
      product: "conus-refl3d",
      grid: {
        ...v3Metadata.grid,
        width: 1400,
        height: 700,
        firstLongitude: -130,
        firstLatitude: 55,
        longitudeStep: 0.05,
        latitudeStep: -0.05,
        wrapLongitude: false,
      },
      time: { unitSeconds: 600, firstFrameOffset: 0, frameCount: 4, frameOffsets: [0, 1, 2, 4] },
      variables: levels.map((metres, index) => ({
        numericId: index + 1,
        id: `refl${metres}`,
        label: `Radar reflectivity at ${metres / 1000} km MSL`,
        unit: "dBZ",
        quantization: { type: "linear", offset: 0, scale: 0.5, minimumCode: 0, maximumCode: 160, nodataCode: 255 },
        parameter: {
          discipline: 209,
          parameterCategory: 9,
          parameterNumber: 0,
          typeOfFirstFixedSurface: 102,
          scaleFactorOfFirstFixedSurface: 0,
          scaledValueOfFirstFixedSurface: metres,
        },
      })),
    };
    const parsed = parseBundleMetadata(JSON.stringify(volume));
    expect(parsed.variables).toHaveLength(33);
    expect(parsed.variables.map((variable) => variable.parameter?.scaledValueOfFirstFixedSurface)).toEqual(levels);
    expect(parsed.variables.map((variable) => variable.numericId)).toEqual(levels.map((_, index) => index + 1));
    // No renderer knows the volume yet: neither the first two levels as a
    // component pair nor any three as a composite, so the shell draws the
    // first level as an unlabelled scalar (and the bundle id names no
    // family the convention describes).
    expect(identifyBundle(parsed.variables)).toBeNull();
    expect(identifyBundle(parsed.variables.slice(0, 2))).toBeNull();
    expect(identifyBundle(parsed.variables.slice(0, 3))).toBeNull();
    expect(identityForBundleId("refl3d")).toBeNull();
  });

  it("ties the parameter block to schema version 3", () => {
    // Required at 3, forbidden below, and the version is the lowest able to
    // express the metadata — a v3 file with a uniform axis is still v3.
    expect(() => parseBundleMetadata(JSON.stringify({ ...v3Metadata, variables: metadata.variables }))).toThrow();
    expect(() => parseBundleMetadata(JSON.stringify({ ...v3Metadata, schemaVersion: 1 }))).toThrow();
    expect(() => parseBundleMetadata(JSON.stringify({ ...v3Metadata, schemaVersion: 2 }))).toThrow();
    const mixedV3 = {
      ...v3Metadata,
      time: { unitSeconds: 3600, firstFrameOffset: 0, frameCount: mixedHours.length, frameOffsets: mixedHours },
    };
    expect(parseBundleMetadata(JSON.stringify(mixedV3)).schemaVersion).toBe(3);
  });

  it("rejects malformed parameter blocks", () => {
    for (const broken of [
      { ...parameter, parameterNumber: 256 },
      { ...parameter, discipline: "0" },
      { ...parameter, scaledValueOfFirstFixedSurface: null },
      { ...parameter, levelValue: 2 },
    ]) {
      expect(() =>
        parseBundleMetadata(
          JSON.stringify({ ...v3Metadata, variables: [{ ...metadata.variables[0], parameter: broken }] }),
        ),
      ).toThrow();
    }
    const { scaleFactorOfFirstFixedSurface: _dropped, ...incomplete } = parameter;
    expect(() =>
      parseBundleMetadata(
        JSON.stringify({ ...v3Metadata, variables: [{ ...metadata.variables[0], parameter: incomplete }] }),
      ),
    ).toThrow();
  });

  it("reads the optional band and producer blocks beside the parameter", () => {
    const band = {
      satelliteSeries: 0,
      satelliteNumber: 174,
      instrumentType: 297,
      scaleFactorOfCentralWaveNumber: 0,
      scaledValueOfCentralWaveNumber: 96061,
    };
    const producer = { id: "shachen", version: "0.3.1" };
    const withBlocks = (extra: Record<string, unknown>, schemaVersion = 3) =>
      JSON.stringify({
        ...v3Metadata,
        schemaVersion,
        variables: [{ ...metadata.variables[0], parameter, ...extra }],
      });
    const parsed = parseBundleMetadata(withBlocks({ band, producer }));
    expect(parsed.schemaVersion).toBe(3);
    expect(parsed.variables[0]!.band?.scaledValueOfCentralWaveNumber).toBe(96061);
    expect(parsed.variables[0]!.producer?.id).toBe("shachen");
    expect(parseBundleMetadata(withBlocks({ band })).variables[0]!.producer).toBeUndefined();
    // Valid only at schema version 3, like the parameter block they sit beside.
    expect(() =>
      parseBundleMetadata(JSON.stringify({ ...metadata, variables: [{ ...metadata.variables[0], band }] })),
    ).toThrow();
    expect(() =>
      parseBundleMetadata(JSON.stringify({ ...metadata, variables: [{ ...metadata.variables[0], producer }] })),
    ).toThrow();
    // Present whole or absent: null, a missing field, a value out of range,
    // a wrong type and an extra key are all refused.
    const { instrumentType: _dropped, ...incompleteBand } = band;
    for (const broken of [
      { band: null },
      { band: incompleteBand },
      { band: { ...band, satelliteNumber: 65536 } },
      { band: { ...band, satelliteNumber: "174" } },
      { band: { ...band, channel: 13 } },
      { producer: null },
      { producer: { id: "shachen" } },
      { producer: { id: "Shachen", version: "0.3.1" } },
      { producer: { id: "shachen", version: "" } },
      { producer: { ...producer, url: "x" } },
    ]) {
      expect(() => parseBundleMetadata(withBlocks(broken))).toThrow();
    }
  });

  it("rejects unsupported schema versions and broken time axes", () => {
    expect(() => parseBundleMetadata(JSON.stringify({ ...metadata, schemaVersion: 4 }))).toThrow();
    expect(() => parseBundleMetadata(JSON.stringify({ ...metadata, time: { frameCount: 0 } }))).toThrow();
    // Every axis has exactly one encoding: a uniform stepHours axis must not
    // declare schemaVersion 2, an hours axis must not declare schemaVersion 1.
    expect(() => parseBundleMetadata(JSON.stringify({ ...metadata, schemaVersion: 2 }))).toThrow();
    expect(() => parseBundleMetadata(JSON.stringify({ ...mixedMetadata, schemaVersion: 1 }))).toThrow();
    // Declaring both stepHours and hours, or neither.
    expect(() =>
      parseBundleMetadata(JSON.stringify({ ...mixedMetadata, time: { ...mixedMetadata.time, stepHours: 1 } })),
    ).toThrow();
    expect(() =>
      parseBundleMetadata(JSON.stringify({ ...mixedMetadata, time: { firstForecastHour: 0, frameCount: 6 } })),
    ).toThrow();
    // A uniform hours array, a non-increasing axis, a length mismatch, a
    // wrong first element, and an hour beyond the u16 payload range.
    for (const hours of [
      [0, 1, 2, 3, 4, 5],
      [0, 1, 1, 3, 6, 9],
      [0, 1, 2, 3, 6],
      [1, 2, 3, 4, 6, 9],
      [0, 1, 2, 3, 6, 65535],
    ]) {
      expect(() =>
        parseBundleMetadata(
          JSON.stringify({
            ...mixedMetadata,
            time: { firstForecastHour: hours[0] === 1 ? 0 : hours[0], frameCount: 6, hours },
          }),
        ),
      ).toThrow();
    }
  });
});

describe("palettes", () => {
  const logQuantization: LogQuantization = {
    type: "log1p",
    trace: 0.01,
    scale: 0.05,
    maximum: 128,
    minimumCode: 1,
    maximumCode: 253,
    zeroCode: 0,
    overflowCode: 254,
    nodataCode: 255,
  };

  it("decodes linear codes and rejects invalid ones", () => {
    const quantization = {
      type: "linear",
      offset: -60,
      scale: 0.5,
      minimumCode: 0,
      maximumCode: 220,
      nodataCode: 255,
    } as const;
    expect(decodeLinear(quantization, 0)).toBe(-60);
    expect(decodeLinear(quantization, 220)).toBe(50);
    expect(decodeLinear(quantization, 255)).toBeNull();
  });

  it("decodes log codes with a strictly increasing overflow step", () => {
    expect(decodeLog(logQuantization, 0)).toBe(0);
    expect(decodeLog(logQuantization, 253)).toBeCloseTo(128, 6);
    const overflow = decodeLog(logQuantization, 254);
    expect(overflow).not.toBeNull();
    expect(overflow!).toBeGreaterThan(128);
    expect(decodeLog(logQuantization, 255)).toBeNull();
  });

  it("builds a 256x1 RGBA palette with transparent dry and nodata codes", () => {
    const variable: BundleVariable = {
      numericId: 2,
      id: "prate",
      label: "Precipitation rate",
      unit: "mm/h",
      quantization: logQuantization,
    };
    const palette = buildPalette(variable);
    expect(palette.length).toBe(1024);
    expect(palette[3]).toBe(0); // code 0: dry, fully transparent
    expect(palette[253 * 4 + 3]).toBe(255); // top in-range code opaque
    expect(palette[255 * 4 + 3]).toBe(0); // nodata transparent
  });

  it("builds the solar ramp with a transparent night side and opaque noon glare", () => {
    const variable: BundleVariable = {
      numericId: 5,
      id: "dswrf",
      label: "Downward shortwave radiation flux",
      unit: "W/m²",
      quantization: {
        type: "linear",
        offset: 0,
        scale: 5,
        minimumCode: 0,
        maximumCode: 254,
        nodataCode: 255,
      },
    };
    const palette = buildPalette(variable);
    expect(palette.length).toBe(1024);
    expect(palette[3]).toBe(0); // 0 W/m²: night, fully transparent
    expect(palette[254 * 4 + 3]).toBe(255); // 1270 W/m² opaque
    expect(palette[255 * 4 + 3]).toBe(0); // nodata transparent
    // High end is warm (red-dominant), unlike the temperature ramp's violet top.
    expect(palette[254 * 4]!).toBeGreaterThan(200);
  });

  it("builds an opaque wind speed ramp from calm blue to violent violet", () => {
    const palette = buildWindSpeedPalette();
    expect(palette.length).toBe(1024);
    expect(palette[3]).toBe(255); // calm end opaque
    expect(palette[255 * 4 + 3]).toBe(255); // ramp ceiling opaque
    expect(palette[2]!).toBeGreaterThan(palette[0]!); // blue-dominant at 0 m/s
    expect(palette[255 * 4]!).toBeGreaterThan(palette[255 * 4 + 1]!); // red over green at 40 m/s
  });
});

describe("borrowBundles", () => {
  const lender = {
    schemaVersion: 5,
    model: "GFS",
    product: "pgrb2",
    runTime: "2026-11-05T06:00:00Z",
    forecastHours: 240,
    bundles: [
      { variable: "tmp2m", zarr: { path: "bundles.zarr/tmp2m", byteLength: 1, crc32: "00000000" } },
      {
        variable: "hgt500",
        zarr: { path: "bundles.zarr/hgt500", byteLength: 1, crc32: "00000000" },
        variants: [
          {
            width: 720,
            height: 361,
            bandwidth: 1,
            zarr: { path: "half.zarr/hgt500", byteLength: 1, crc32: "00000000" },
          },
        ],
      },
    ],
  } as unknown as ForecastManifest;
  const own = {
    ...lender,
    model: "GFS-SFLUX",
    bundles: [{ variable: "tmp2m", zarr: { path: "mine", byteLength: 1, crc32: "00000000" } }],
  } as unknown as ForecastManifest;
  const url = "https://example.test/xue/gfs.2026110506/manifest.json?v=2026110506";

  it("lists what is wanted at the lender's absolute paths and keeps the owner's own", () => {
    const merged = borrowBundles(own, lender, url, () => true);
    expect(merged.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "hgt500"]);
    expect((merged.bundles[0]!.zarr as { path: string }).path).toBe("mine");
    const borrowed = merged.bundles[1]!;
    expect((borrowed.zarr as { path: string }).path).toBe(
      "https://example.test/xue/gfs.2026110506/bundles.zarr/hgt500",
    );
    expect((borrowed.variants![0]!.zarr as { path: string }).path).toBe(
      "https://example.test/xue/gfs.2026110506/half.zarr/hgt500",
    );
  });

  it("leaves out what is not wanted and does not touch its inputs", () => {
    const merged = borrowBundles(own, lender, url, (id) => id === "tmp2m");
    expect(merged.bundles).toHaveLength(1);
    expect((lender.bundles[1]!.zarr as { path: string }).path).toBe("bundles.zarr/hgt500");
  });

  it("lends its column store for the borrowed bundles, at its absolute path, and keeps the owner's", () => {
    const columns = { path: "columns.zarr", byteLength: 1, crc32: "0000abcd" };
    const merged = borrowBundles(
      { ...own, columns: { ...columns, crc32: "0000beef" } },
      { ...lender, columns },
      url,
      () => true,
    );
    expect(merged.columns).toEqual({ ...columns, crc32: "0000beef" });
    expect(merged.borrowed).toEqual({
      bundles: ["hgt500"],
      columns: { ...columns, path: "https://example.test/xue/gfs.2026110506/columns.zarr" },
    });
    // Nothing borrowed, nothing lent.
    expect(borrowBundles(own, { ...lender, columns }, url, () => false).borrowed).toBeUndefined();
    expect(borrowBundles(own, lender, url, () => true).borrowed).toEqual({ bundles: ["hgt500"] });
  });
});

describe("a manifest republished with its column store", () => {
  const columns = { path: "columns.zarr", byteLength: 1, crc32: "0000abcd" };
  const live = (overrides: object = {}) => validateManifest({ ...manifestFixture(), ...overrides });

  it("is adopted where nothing else moved, whatever the keys' order", () => {
    const { schemaVersion, ...rest } = live({ columns });
    const next = { ...rest, schemaVersion } as ForecastManifest;
    expect(adoptColumns(live(), next)).toEqual(live({ columns }));
    expect(sameColumns(live(), next)).toBe(false);
    // Replaced, dropped, or the very same under another crc of the document.
    expect(adoptColumns(live({ columns }), live({ columns: { ...columns, crc32: "0000beef" } }))!.columns!.crc32).toBe(
      "0000beef",
    );
    expect(adoptColumns(live({ columns }), live())).toEqual(live());
    expect(sameColumns(live({ columns }), live({ columns: { ...columns } }))).toBe(true);
  });

  it("is another manifest where anything else did", () => {
    const topped = manifestFixture();
    topped.bundles.push({ variable: "gust", path: "gfs.2026081506/gust.xue", byteLength: 1, crc32: "0000abcd" });
    expect(adoptColumns(live(), validateManifest({ ...topped, columns }))).toBeNull();
    expect(adoptColumns(validateManifest(topped), live({ columns }))).toBeNull();
    const rebuilt = manifestFixture();
    rebuilt.bundles[1]!.crc32 = "0000beef";
    expect(adoptColumns(live(), validateManifest({ ...rebuilt, columns }))).toBeNull();
    expect(adoptColumns(live(), live({ columns, forecastHours: 240 }))).toBeNull();
  });

  it("keeps what the run borrows, and compares the run's own", () => {
    const lender = {
      ...live(),
      bundles: [{ variable: "hgt500", zarr: zarrFixture("bundles.zarr") }],
      columns,
    } as unknown as ForecastManifest;
    const merged = borrowBundles(live(), lender, "https://example.test/xue/gfs.2026081506/manifest.json", () => true);
    const adopted = adoptColumns(merged, live({ columns: { ...columns, crc32: "0000beef" } }))!;
    expect(adopted.bundles).toEqual(merged.bundles);
    expect(adopted.borrowed).toEqual(merged.borrowed);
    expect(adopted.columns!.crc32).toBe("0000beef");
  });
});

describe("fetchRunManifest", () => {
  const pointer = (run: string) => ({
    schemaVersion: 1,
    model: "GFS",
    product: "pgrb2.0p25",
    run,
    runTime: "2026-08-15T06:00:00Z",
    manifestPath: `gfs.${run}/manifest.json`,
    manifestCrc32: "0000beef",
  });
  /** Answers by path and records what was asked; null answers 404. */
  function serve(answers: (url: URL) => unknown): string[] {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const url = new URL(String(input));
      asked.push(`${url.pathname}${url.search}`);
      const body = answers(url);
      return body === null ? new Response("missing", { status: 404 }) : new Response(JSON.stringify(body));
    });
    return asked;
  }
  const fetchIt = () => fetchRunManifest("https://example.test/xue/", "gfs", "2026081506");
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads a run the pointer names under the pointer's crc", async () => {
    const asked = serve((url) => (url.pathname.endsWith("latest.json") ? pointer("2026081506") : manifestFixture()));
    expect((await fetchIt()).manifestUrl).toBe("https://example.test/xue/gfs.2026081506/manifest.json?v=0000beef");
    expect(asked).toHaveLength(2);
  });

  it("reads one by its run where the pointer moved on, does not answer or names what is not there", async () => {
    for (const answer of [
      (url: URL) => (url.pathname.endsWith("latest.json") ? pointer("2026081512") : manifestFixture()),
      (url: URL) => (url.pathname.endsWith("latest.json") ? null : manifestFixture()),
      (url: URL) =>
        url.pathname.endsWith("latest.json")
          ? pointer("2026081506")
          : url.searchParams.get("v") === "0000beef"
            ? null
            : manifestFixture(),
    ]) {
      serve(answer);
      expect((await fetchIt()).manifestUrl).toBe("https://example.test/xue/gfs.2026081506/manifest.json?v=2026081506");
    }
  });
});
