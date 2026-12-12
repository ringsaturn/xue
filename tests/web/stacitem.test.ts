import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type ForecastManifest, ManifestRejectedError, validateManifest } from "../../web/src/data/manifest";
import { caseFromItem, casesFromItemCollection, manifestFromItem } from "../../web/src/data/stacitem";

type Json = Record<string, unknown>;

const FIXTURES = resolve(import.meta.dirname, "../fixtures/stac");
const BASE = "https://data.example/xue/";

function fixture(name: string): Json {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), "utf8")) as Json;
}

/** Each pair of tests/prepare_stac_fixture.py: the Item where it is
 * published, and the URL of the manifest it stands for. */
const PAIRS = [
  {
    name: "gfs",
    itemUrl: `${BASE}gfs/item.json`,
    manifestUrl: `${BASE}gfs.2026081406/manifest.json?v=e4318141`,
    run: "2026081406",
    requireCoreVariables: true,
  },
  {
    name: "himawari",
    itemUrl: `${BASE}himawari/item.json`,
    manifestUrl: `${BASE}himawari.2026120220/2210/manifest.json?v=debf7f56`,
    run: "2026120220",
    requireCoreVariables: false,
  },
  {
    name: "case",
    itemUrl: `${BASE}showcase/ida-2021/item.json`,
    manifestUrl: `${BASE}showcase/ida-2021/manifest.json?v=6376e7ed`,
    run: "2021082912",
    requireCoreVariables: false,
  },
] as const;

/** The manifest with each poster's metadata parsed: the Item carries the
 * metadata as an object, so its serialization is the reader's, not the
 * writer's bytes. */
function shellView(manifest: ForecastManifest): unknown {
  const view = structuredClone(manifest) as unknown as { bundles: Json[] };
  for (const bundle of view.bundles) {
    const poster = bundle.poster as Json | undefined;
    if (poster) poster.metadataJson = JSON.parse(poster.metadataJson as string);
  }
  return view;
}

/** Every artifact URL a manifest names, resolved as the shell resolves it. */
function artifactUrls(node: unknown, manifestUrl: string, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) artifactUrls(item, manifestUrl, out);
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "path" && typeof value === "string") out.push(new URL(value, manifestUrl).href);
      else artifactUrls(value, manifestUrl, out);
    }
  }
  return out;
}

function gfsItem(): Json & { assets: Record<string, Json> } {
  return fixture("gfs.item.json") as Json & { assets: Record<string, Json> };
}

describe("manifestFromItem", () => {
  for (const pair of PAIRS) {
    it(`rebuilds the ${pair.name} manifest from its item`, () => {
      const options = { requireCoreVariables: pair.requireCoreVariables };
      const expected = validateManifest(fixture(`${pair.name}.manifest.json`), undefined, options);
      const rebuilt = manifestFromItem(fixture(`${pair.name}.item.json`), pair.itemUrl, options);
      expect(rebuilt.manifestUrl).toBe(pair.manifestUrl);
      expect(rebuilt.manifestCrc32).toBe(new URL(pair.manifestUrl).searchParams.get("v"));
      expect(rebuilt.run).toBe(pair.run);
      expect(shellView(rebuilt.manifest)).toEqual(shellView(expected));
      // Sorted: the rebuilt entries list their keys in another order, which
      // changes the walk's order but no URL.
      const urls = artifactUrls(rebuilt.manifest, rebuilt.manifestUrl).sort();
      expect(urls.length).toBeGreaterThan(0);
      expect(urls).toEqual(artifactUrls(expected, pair.manifestUrl).sort());
    });
  }

  it("names a window's segments out of the round's directory", () => {
    const { manifest, manifestUrl } = manifestFromItem(fixture("himawari.item.json"), `${BASE}himawari/item.json`, {
      requireCoreVariables: false,
    });
    const zarr = manifest.bundles[0]!.zarr as { segments: { path: string }[] };
    expect(zarr.segments.map((segment) => segment.path)).toEqual([
      "../../himawari.segments/202612022000/0a1b2c3d/bundles.zarr",
      "../../himawari.segments/202612022100/4e5f6a7b/bundles.zarr",
    ]);
    expect(new URL(zarr.segments[0]!.path, manifestUrl).href).toBe(
      `${BASE}himawari.segments/202612022000/0a1b2c3d/bundles.zarr`,
    );
  });

  it("reads the same item wherever it is published", () => {
    const live = manifestFromItem(gfsItem(), `${BASE}gfs/item.json`);
    const item = gfsItem();
    for (const asset of Object.values(item.assets)) {
      asset.href = (asset.href as string).replace("../gfs.2026081406/", "");
    }
    const own = manifestFromItem(item, `${BASE}gfs.2026081406/item.json`);
    expect(own).toEqual(live);
  });

  it("refuses a reduced tier without its bandwidth", () => {
    const item = gfsItem();
    delete item.assets["tmp2m-half"]!["xue:bandwidth"];
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/xue:bandwidth/);
  });

  it("refuses a poster without its metadata", () => {
    const item = gfsItem();
    delete item.assets["tmp2m-poster"]!["xue:metadata"];
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/xue:metadata/);
  });

  it("reads a poster's metadata of every version a manifest's poster may hold", () => {
    for (const schemaVersion of [1, 2, 3]) {
      const item = gfsItem();
      const poster = item.assets["tmp2m-poster"]!;
      poster["xue:metadata"] = { ...(poster["xue:metadata"] as Json), schemaVersion };
      const { manifest } = manifestFromItem(item, `${BASE}gfs/item.json`);
      const metadataJson = manifest.bundles.find((bundle) => bundle.variable === "tmp2m")!.poster!.metadataJson;
      expect(JSON.parse(metadataJson).schemaVersion).toBe(schemaVersion);
    }
  });

  it("refuses a poster's metadata of a version no reader reads", () => {
    const item = gfsItem();
    const poster = item.assets["tmp2m-poster"]!;
    poster["xue:metadata"] = { ...(poster["xue:metadata"] as Json), schemaVersion: 0 };
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/xue:metadata/);
  });

  it("refuses an item in a manifest schema newer than this shell reads as a refused manifest", () => {
    const item = gfsItem();
    (item.properties as Json)["xue:manifestSchemaVersion"] = 6;
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(ManifestRejectedError);
  });

  it("refuses a poster's newer metadata as an unreadable item, not a refused manifest", () => {
    const item = gfsItem();
    const poster = item.assets["tmp2m-poster"]!;
    poster["xue:metadata"] = { ...(poster["xue:metadata"] as Json), schemaVersion: 5 };
    let failure: unknown;
    try {
      manifestFromItem(item, `${BASE}gfs/item.json`);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ManifestRejectedError);
    expect(String(failure)).toMatch(/xue:metadata/);
  });

  it("refuses a bundle without a full tier", () => {
    const item = gfsItem();
    delete item.assets.wind10m;
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/full-tier/);
  });

  it("orders segments by their start, not by the order of the keys", () => {
    const item = fixture("himawari.item.json") as Json & { assets: Record<string, Json> };
    const assets = Object.entries(item.assets);
    const first = assets.findIndex(([key]) => key === "ir104@202612022000");
    [assets[first], assets[first + 1]] = [assets[first + 1]!, assets[first]!];
    item.assets = Object.fromEntries(assets);
    const options = { requireCoreVariables: false };
    const rebuilt = manifestFromItem(item, `${BASE}himawari/item.json`, options);
    const expected = validateManifest(fixture("himawari.manifest.json"), undefined, options);
    expect(shellView(rebuilt.manifest)).toEqual(shellView(expected));
  });

  it("refuses two segments from one start", () => {
    const item = fixture("himawari.item.json") as Json & { assets: Record<string, Json> };
    item.assets["ir104@202612022100"]!["xue:segment"] = "202612022000";
    expect(() => manifestFromItem(item, `${BASE}himawari/item.json`, { requireCoreVariables: false })).toThrow(
      /one start/,
    );
  });

  it("selects a bundle's assets by xue:bundle, not by their keys", () => {
    const item = gfsItem();
    item.assets = Object.fromEntries(
      Object.entries(item.assets).map(([key, asset], index) => [key === "manifest" ? key : `asset${index}`, asset]),
    );
    expect(manifestFromItem(item, `${BASE}gfs/item.json`)).toEqual(manifestFromItem(gfsItem(), `${BASE}gfs/item.json`));
  });

  it("refuses an asset of a bundle the item does not list", () => {
    const item = gfsItem();
    item.assets["tmp2m-half"]!["xue:bundle"] = "hgt500";
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/does not list/);
  });

  it("refuses a manifest asset whose ?v= is not its crc", () => {
    const item = gfsItem();
    item.assets.manifest!.href = "../gfs.2026081406/manifest.json?v=00000000";
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow(/xue:crc32/);
  });

  it("refuses an asset reaching where a manifest may not", () => {
    const item = gfsItem();
    item.assets.wind10m!.href = "../../elsewhere/wind10m.xue";
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow();
  });

  it("refuses what is not a run item", () => {
    const item = gfsItem();
    delete (item.properties as Json)["xue:bundles"];
    expect(() => manifestFromItem(item, `${BASE}gfs/item.json`)).toThrow();
  });
});

describe("caseFromItem", () => {
  it("rebuilds the case's showcase row", () => {
    expect(caseFromItem(fixture("case.item.json"))).toEqual(fixture("case.row.json"));
  });

  it("refuses a run item", () => {
    expect(() => caseFromItem(gfsItem())).toThrow(/xue:case|not named/);
  });

  it("carries the timeline a case names, and refuses one the schema does not", () => {
    const item = fixture("case.item.json");
    const properties = item.properties as Json;
    for (const timeline of ["daily", "yearly"]) {
      properties["xue:timeline"] = timeline;
      expect(caseFromItem(item)).toEqual({ ...fixture("case.row.json"), timeline });
    }
    properties["xue:timeline"] = "weekly";
    expect(() => caseFromItem(item)).toThrow(/xue:timeline/);
  });
});

describe("casesFromItemCollection", () => {
  const url = `${BASE}showcase/items.json`;

  it("lists the showcase's rows and opens each case's manifest", () => {
    const cases = casesFromItemCollection(fixture("items.json"), url);
    expect(cases.map((entry) => entry.row)).toEqual([fixture("case.row.json")]);
    const options = { requireCoreVariables: false };
    const opened = manifestFromItem(cases[0]!.item, cases[0]!.itemUrl, options);
    const expected = validateManifest(fixture("case.manifest.json"), undefined, options);
    expect(opened.manifestUrl).toBe(`${BASE}showcase/ida-2021/manifest.json?v=6376e7ed`);
    expect(shellView(opened.manifest)).toEqual(shellView(expected));
  });

  it("drops a feature it cannot read and keeps the rest", () => {
    const collection = fixture("items.json") as Json & { features: Json[] };
    collection.features.push({ type: "Feature", id: "broken" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const cases = casesFromItemCollection(collection, url);
      expect(cases.map((entry) => entry.row.id)).toEqual(["ida-2021"]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("broken"));
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses a repeated case", () => {
    const collection = fixture("items.json") as Json & { features: Json[] };
    collection.features.push(structuredClone(collection.features[0]!));
    expect(() => casesFromItemCollection(collection, url)).toThrow(/duplicate/);
  });

  it("refuses what is not a collection", () => {
    expect(() => casesFromItemCollection({ type: "FeatureCollection" }, url)).toThrow(/feature list/);
  });
});
