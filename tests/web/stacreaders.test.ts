// The readers beside the live run that open through STAC Items: the
// showcase list (`showcase/items.json`, else `showcase.json`), a case
// (its Item, else its manifest) and a point product (its live Item's
// `index` asset, else its pointer).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPointerIndex } from "../../web/src/data/pointerindex";
import { fetchCaseManifest, fetchCatalog, validateCase } from "../../web/src/features/case/showcase-catalog";
import { validateTcIndex, validateTcPointer } from "../../web/src/products/tc/schema";

type Json = Record<string, unknown>;

const ROOT = resolve(import.meta.dirname, "../fixtures");

function fixture(name: string): Json {
  return JSON.parse(readFileSync(resolve(ROOT, name), "utf8")) as Json;
}

const BASE = new URL("/data/", document.baseURI).href;

/** Answers by path under the data root and records what was asked; null
 * answers 404. */
function serve(answers: (path: string) => unknown): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const path = new URL(String(input)).pathname.slice(new URL(BASE).pathname.length);
    asked.push(path);
    const body = answers(path);
    return body === null ? new Response("missing", { status: 404 }) : new Response(JSON.stringify(body));
  });
  return asked;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const CASE = "ida-2021";
const catalog = () => ({
  schemaVersion: 1,
  generatedAt: "2026-12-03T00:00:00Z",
  cases: [fixture("stac/case.row.json")],
});

describe("the showcase list", () => {
  it("lists the cases from showcase/items.json and opens one from the item it was listed from", async () => {
    const asked = serve((path) => (path === "showcase/items.json" ? fixture("stac/items.json") : null));
    const { cases } = await fetchCatalog(BASE);
    expect(cases.map((entry) => entry.id)).toEqual([CASE]);
    expect(cases[0]).toEqual(validateCase(fixture("stac/case.row.json")));
    const loaded = await fetchCaseManifest(BASE, cases[0]!);
    expect(asked).toEqual(["showcase/items.json"]);
    expect(loaded.manifestUrl).toBe(`${BASE}showcase/${CASE}/manifest.json?v=6376e7ed`);
  });

  it("drops a row the case rules refuse", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = fixture("stac/items.json") as Json & { features: { properties: Json }[] };
    items.features[0]!.properties["xue:defaultVariable"] = "hgt500";
    serve((path) => (path === "showcase/items.json" ? items : null));
    expect((await fetchCatalog(BASE)).cases).toEqual([]);
  });

  it("takes a case whose feature it refuses from showcase.json, in the collection's order", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = fixture("stac/items.json") as Json & { features: Json[] };
    const broken = { type: "Feature", id: "broken" };
    items.features.unshift(broken);
    const brokenRow = { ...fixture("stac/case.row.json"), id: "broken", manifestPath: "showcase/broken/manifest.json" };
    const rows = { ...catalog(), cases: [fixture("stac/case.row.json"), brokenRow] };
    const asked = serve((path) => (path === "showcase/items.json" ? items : path === "showcase.json" ? rows : null));
    const { cases } = await fetchCatalog(BASE);
    expect(asked).toEqual(["showcase/items.json", "showcase.json"]);
    expect(cases.map((entry) => entry.id)).toEqual(["broken", CASE]);
  });

  it("keeps the cases it read from items.json where showcase.json is missing too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = fixture("stac/items.json") as Json & { features: Json[] };
    items.features.push({ type: "Feature" });
    serve((path) => (path === "showcase/items.json" ? items : null));
    expect((await fetchCatalog(BASE)).cases.map((entry) => entry.id)).toEqual([CASE]);
  });

  it("lists the cases from showcase.json where items.json is missing or unreadable", async () => {
    for (const items of [null, { type: "FeatureCollection" }]) {
      const asked = serve((path) =>
        path === "showcase/items.json" ? items : path === "showcase.json" ? catalog() : null,
      );
      const { cases } = await fetchCatalog(BASE);
      expect(asked).toEqual(["showcase/items.json", "showcase.json"]);
      expect(cases.map((entry) => entry.id)).toEqual([CASE]);
    }
  });

  it("opens a case listed from showcase.json from its own item", async () => {
    serve((path) => (path === "showcase.json" ? catalog() : null));
    const { cases } = await fetchCatalog(BASE);
    const asked = serve((path) => (path === `showcase/${CASE}/item.json` ? fixture("stac/case.item.json") : null));
    const loaded = await fetchCaseManifest(BASE, cases[0]!);
    expect(asked).toEqual([`showcase/${CASE}/item.json`]);
    expect(loaded.manifestUrl).toBe(`${BASE}showcase/${CASE}/manifest.json?v=6376e7ed`);
  });

  it("opens a case from its manifest where its item is missing or names another publish", async () => {
    serve((path) => (path === "showcase.json" ? catalog() : null));
    const { cases } = await fetchCatalog(BASE);
    const other = fixture("stac/case.item.json") as Json & { assets: Record<string, Json> };
    other.assets.manifest!.href = "manifest.json?v=0000beef";
    other.assets.manifest!["xue:crc32"] = "0000beef";
    for (const item of [null, other]) {
      const asked = serve((path) =>
        path === `showcase/${CASE}/item.json`
          ? item
          : path === `showcase/${CASE}/manifest.json`
            ? fixture("stac/case.manifest.json")
            : null,
      );
      const loaded = await fetchCaseManifest(BASE, cases[0]!);
      expect(asked).toEqual([`showcase/${CASE}/item.json`, `showcase/${CASE}/manifest.json`]);
      expect(loaded.manifestUrl).toBe(`${BASE}showcase/${CASE}/manifest.json?v=6376e7ed`);
    }
  });
});

describe("a point product", () => {
  const ISSUE = "2026/09/12/tc.2026091206/";
  /** The issue's Item relocated to `tc/item.json`, as `relocate_item` does. */
  function liveItem(): Json & { properties: Json; assets: Record<string, Json> } {
    const item = fixture("tc/expected/item.json") as Json & { properties: Json; assets: Record<string, Json> };
    for (const asset of Object.values(item.assets)) asset.href = `${ISSUE}${asset.href as string}`;
    return item;
  }
  const load = () => loadPointerIndex(BASE, "latest-tc.json", validateTcPointer, validateTcIndex, "tc");
  const index = () => fixture("tc/expected/index.json");
  const pointer = () => fixture("tc/expected/latest-tc.json");

  it("reads the index its live item names, without the pointer", async () => {
    const asked = serve((path) =>
      path === "tc/item.json" ? liveItem() : path === `tc/${ISSUE}index.json` ? index() : null,
    );
    const loaded = await load();
    expect(asked).toEqual(["tc/item.json", `tc/${ISSUE}index.json`]);
    expect(loaded?.pointer).toEqual(pointer());
    expect(loaded?.indexUrl).toBe(`${BASE}tc/${ISSUE}index.json?v=bbc2ab4c`);
  });

  const other = () => {
    const item = liveItem();
    item.properties["xue:product"] = "sounding";
    return item;
  };
  const unversioned = () => {
    const item = liveItem();
    item.assets.index!.href = `${ISSUE}index.json`;
    return item;
  };
  for (const [what, item] of [
    ["is missing", () => null],
    ["is another product's", other],
    ["names its index without its crc", unversioned],
  ] as const) {
    it(`reads the pointer where the item ${what}`, async () => {
      const asked = serve((path) =>
        path === "tc/item.json"
          ? item()
          : path === "latest-tc.json"
            ? pointer()
            : path === `tc/${ISSUE}index.json`
              ? index()
              : null,
      );
      const loaded = await load();
      expect(asked).toEqual(["tc/item.json", "latest-tc.json", `tc/${ISSUE}index.json`]);
      expect(loaded?.pointer).toEqual(pointer());
    });
  }

  it("is absent where neither the item nor the pointer is published", async () => {
    serve(() => null);
    expect(await load()).toBeNull();
  });
});
