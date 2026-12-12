import { describe, expect, it, vi } from "vitest";
import { parseCaseFromLocation, searchForCaseVariable } from "../../web/src/app/urlstate";
import { FORECAST_MODELS, type ForecastModelId, isCaseOnlyModel, validateManifest } from "../../web/src/data/manifest";
import {
  boundsCentre,
  boundsWidth,
  caseCameraLimits,
  caseParts,
  fitBoundsCorners,
  listedCases,
  localizedText,
  radarReachBox,
  validateCatalog,
} from "../../web/src/features/case/showcase-catalog";
import { spawnWindow } from "../../web/src/features/particles/particles";

function caseFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "zhengzhou-2021",
    title: { zh: "郑州暴雨", en: "Zhengzhou rainstorm" },
    summary: { zh: "示例", en: "Demo" },
    modelId: "gfs",
    model: "GFS",
    product: "pgrb2.0p25",
    run: "2021071800",
    runTime: "2021-07-18T00:00:00Z",
    forecastHours: 120,
    bbox: [105, 28, 122, 42],
    dataBbox: [105, 28, 122, 42],
    grid: { width: 69, height: 57 },
    variables: ["prate", "wind10m"],
    defaultVariable: "prate",
    manifestPath: "showcase/zhengzhou-2021/manifest.json",
    manifestCrc32: "0a1b2c3d",
    byteLength: 2_500_000,
    eventTime: "2021-07-20T08:00:00Z",
    tags: ["rainstorm"],
    ...overrides,
  };
}

function catalogFixture(cases: unknown[] = [caseFixture()]) {
  return { schemaVersion: 1, generatedAt: "2026-08-30T00:00:00Z", cases };
}

describe("showcase catalog", () => {
  it("accepts a well-formed catalog", () => {
    const catalog = validateCatalog(catalogFixture());
    expect(catalog.cases).toHaveLength(1);
    expect(catalog.cases[0]!.defaultVariable).toBe("prate");
  });

  it("accepts an observation case", () => {
    // The radar archive is a dataset like any other in the catalog; it just
    // has no live feed behind it.
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          id: "shadel-2026",
          modelId: "cma",
          model: "CMA-RADAR",
          product: "l3-mst-cref",
          run: "2026082516",
          runTime: "2026-08-25T16:00:00Z",
          forecastHours: 212,
          variables: ["cref"],
          defaultVariable: "cref",
          manifestPath: "showcase/shadel-2026/manifest.json",
        }),
      ]),
    );
    expect(catalog.cases[0]!.modelId).toBe("cma");
    expect(catalog.cases[0]!.variables).toEqual(["cref"]);
  });

  it("accepts a forecast case on a dataset with no live feed", () => {
    // The WOOF nest is reached through its cases alone: the catalog names
    // it by its manifest strings like any other dataset.
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          id: "fuji-woof-2026-10-10",
          modelId: "woof",
          model: "WOOF-WRF",
          product: "nest",
          run: "2026101000",
          runTime: "2026-10-10T00:00:00Z",
          forecastHours: 36,
          bbox: [138.54, 35.22, 138.93, 35.52],
          dataBbox: [138.5375, 35.2175, 138.9325, 35.5225],
          grid: { width: 79, height: 61 },
          variables: ["tmpsfc", "tmp2m", "wind10m", "lcdc"],
          defaultVariable: "tmpsfc",
          manifestPath: "showcase/fuji-woof-2026-10-10/manifest.json",
        }),
      ]),
    );
    expect(catalog.cases[0]!.modelId).toBe("woof");
    expect(catalog.cases[0]!.view).toBeUndefined();
  });

  it("reads a case's opening view", () => {
    const full = { center: [138.73, 35.2], zoom: 11.5, pitch: 70, bearing: 20, terrain: 1.2 };
    expect(validateCatalog(catalogFixture([caseFixture({ view: full })])).cases[0]!.view).toEqual(full);
    // Center and zoom alone: the camera is flat and north up, the relief
    // untouched.
    const partial = validateCatalog(catalogFixture([caseFixture({ view: { center: [138.73, 35.2], zoom: 11 } })]));
    expect(partial.cases[0]!.view).toEqual({ center: [138.73, 35.2], zoom: 11 });
    expect(partial.cases[0]!.view).not.toHaveProperty("pitch");
    expect(partial.cases[0]!.view).not.toHaveProperty("terrain");
    // `terrain: false` opens with the ground flat.
    const flat = validateCatalog(catalogFixture([caseFixture({ view: { center: [0, 0], zoom: 3, terrain: false } })]));
    expect(flat.cases[0]!.view?.terrain).toBe(false);
    // An exaggeration past `?terrain=`'s ceiling is clamped as the parameter is.
    const steep = validateCatalog(catalogFixture([caseFixture({ view: { center: [0, 0], zoom: 3, terrain: 11 } })]));
    expect(steep.cases[0]!.view?.terrain).toBe(10);
  });

  it("reads the volume a view opens with, dropping one it does not know", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const base = { center: [138.73, 35.36], zoom: 11.6, pitch: 62, bearing: -35, terrain: 1.5 };
      const cloud = validateCatalog(
        catalogFixture([
          caseFixture({
            variables: ["tmpsfc", "cloud3d"],
            defaultVariable: "tmpsfc",
            view: { ...base, volume: "cloud3d" },
          }),
        ]),
      );
      expect(cloud.cases[0]!.view).toEqual({ ...base, volume: "cloud3d" });
      // A volume kind this shell was deployed before, a 2D field named by
      // mistake, or no string at all: the rest of the view still applies,
      // silently — the catalog writer is where the name is held to the case.
      for (const volume of ["fog3d", "tmpsfc", 3, null, ["cloud3d"]]) {
        warn.mockClear();
        const catalog = validateCatalog(catalogFixture([caseFixture({ view: { ...base, volume } })]));
        expect(catalog.cases[0]!.view).toEqual(base);
        expect(catalog.cases[0]!.view).not.toHaveProperty("volume");
        expect(warn).not.toHaveBeenCalled();
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("ignores a view block it cannot read, keeping the case", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const view of [
        null,
        "11/35.2/138.7",
        { zoom: 11 },
        { center: [138.73], zoom: 11 },
        { center: [200, 35.2], zoom: 11 },
        { center: [138.73, 35.2], zoom: Number.NaN },
        { center: [138.73, 35.2], zoom: 11, pitch: 90 },
        { center: [138.73, 35.2], zoom: 11, terrain: "on" },
        { center: [138.73, 35.2], zoom: 11, terrain: 0 },
        { center: [138.73, 35.2], zoom: 11, terrain: -1 },
      ]) {
        warn.mockClear();
        const catalog = validateCatalog(catalogFixture([caseFixture({ view })]));
        expect(catalog.cases).toHaveLength(1);
        expect(catalog.cases[0]!.view).toBeUndefined();
        expect(catalog.cases[0]).not.toHaveProperty("view");
        expect(warn).toHaveBeenCalledTimes(1);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it("reads a case's fire round and picture, resolving the round inside the case", () => {
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          fire: { window: "fire/index.json", byteLength: 5830, crc32: "0123abcd" },
          imagery: { layer: "noaa21-fc" },
        }),
      ]),
    );
    expect(catalog.cases[0]!.fire).toEqual({
      indexPath: "showcase/zhengzhou-2021/fire/index.json",
      byteLength: 5830,
      crc32: "0123abcd",
    });
    expect(catalog.cases[0]!.imagery).toEqual({ layer: "noaa21-fc" });
  });

  it("reads a picture's stand-in days, dropping a day it cannot read", () => {
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          imagery: { layer: "noaa21-fc", days: { "2026-10-13": "terra-721", "2026-10-14": "goes", "13 Oct": "aqua" } },
        }),
      ]),
    );
    expect(catalog.cases[0]!.imagery).toEqual({ layer: "noaa21-fc", days: { "2026-10-13": "terra-721" } });
  });

  it("ignores a fire or imagery block it cannot read, keeping the case", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          fire: { window: "../fire/index.json", byteLength: 1, crc32: "0123abcd" },
          imagery: { layer: "goes" },
        }),
      ]),
    );
    expect(catalog.cases).toHaveLength(1);
    expect(catalog.cases[0]!.fire).toBeUndefined();
    expect(catalog.cases[0]!.imagery).toBeUndefined();
    warn.mockRestore();
  });

  it("reads the case a case borrows its wind from, and drops a block it cannot read", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const catalog = validateCatalog(catalogFixture([caseFixture({ wind: { case: "arxan-fire-2026" } })]));
    expect(catalog.cases[0]!.wind).toEqual({ case: "arxan-fire-2026" });
    for (const wind of [{ case: "Not A Slug" }, { case: "zhengzhou-2021" }, { bundle: "wind10m" }]) {
      const refused = validateCatalog(catalogFixture([caseFixture({ wind })]));
      expect(refused.cases).toHaveLength(1);
      expect(refused.cases[0]!.wind).toBeUndefined();
    }
    warn.mockRestore();
  });

  it("reads a case's markers, the time as epoch ms", () => {
    const marker = {
      id: "ignition",
      kind: "event",
      lon: 110.5,
      lat: 30.25,
      time: "2021-07-20T03:46:00Z",
      label: { zh: "起火点", en: "Ignition" },
      note: { zh: "说明", en: "Note" },
      sources: [{ title: "Bulletin", url: "https://example.org/post/1" }],
    };
    const place = { id: "port", kind: "place", lon: 120, lat: 40, label: { en: "Port" }, note: { en: "A crossing" } };
    const catalog = validateCatalog(catalogFixture([caseFixture({ markers: [marker, place] })]));
    expect(catalog.cases[0]!.markers).toEqual([
      { ...marker, time: Date.parse("2021-07-20T03:46:00Z") },
      { ...place, sources: [] },
    ]);
    // A case without markers carries none.
    expect(validateCatalog(catalogFixture()).cases[0]!.markers).toBeUndefined();
  });

  it("skips a marker it cannot draw, keeping the case and the other markers", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const good = { id: "port", kind: "place", lon: 120, lat: 40, label: { en: "Port" }, note: { en: "A crossing" } };
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          markers: [
            good,
            { ...good, id: "ship", kind: "vessel" },
            { ...good, id: "far", lon: 140 },
            { ...good, id: "late", time: "someday" },
            { ...good, id: "blank", label: { en: "" } },
            good,
          ],
        }),
        caseFixture({ id: "other-case", manifestPath: "showcase/other-case/manifest.json", markers: "port" }),
      ]),
    );
    expect(catalog.cases).toHaveLength(2);
    expect(catalog.cases[0]!.markers!.map((marker) => marker.id)).toEqual(["port"]);
    expect(catalog.cases[1]!.markers).toBeUndefined();
    warn.mockRestore();
  });

  it("reads a case's captions as epoch ms, skipping one it cannot show", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = { from: "2021-07-20T00:00:00Z", to: "2021-07-20T03:00:00Z", text: { zh: "起火", en: "Ignition" } };
    const second = { from: "2021-07-20T03:00:00Z", to: "2021-07-20T06:00:00Z", text: { en: "Peak" } };
    const catalog = validateCatalog(
      catalogFixture([
        caseFixture({
          captions: [
            first,
            { ...second, from: "2021-07-20T02:00:00Z" }, // overlaps the first
            { ...second, to: "2021-07-20T03:00:00Z" }, // empty span
            { ...second, text: { en: "" } },
            { ...second, from: "someday" },
            second,
          ],
        }),
        caseFixture({ id: "other-case", manifestPath: "showcase/other-case/manifest.json", captions: "Ignition" }),
      ]),
    );
    expect(catalog.cases).toHaveLength(2);
    expect(catalog.cases[0]!.captions).toEqual([
      { from: Date.parse(first.from), to: Date.parse(first.to), text: first.text },
      { from: Date.parse(second.from), to: Date.parse(second.to), text: second.text },
    ]);
    expect(catalog.cases[1]!.captions).toBeUndefined();
    // A case without captions carries none.
    expect(validateCatalog(catalogFixture()).cases[0]!.captions).toBeUndefined();
    warn.mockRestore();
  });

  it("lists an event split into parts once, and finds the set from any part", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const part = (id: string) => caseFixture({ id, manifestPath: `showcase/${id}/manifest.json` });
    const parts = [
      { case: "haze-wind", label: { zh: "整季风场", en: "Season wind" } },
      { case: "haze-smoke", label: { en: "Smoke" } },
      { case: "haze-gone", label: { en: "Not built" } },
    ];
    const catalog = validateCatalog(
      catalogFixture([
        { ...part("haze-wind"), parts },
        part("haze-smoke"),
        part("zhengzhou-2021"),
        { ...part("bad-parts"), parts: [{ case: "bad-parts", label: { en: "Alone" } }] },
      ]),
    );
    expect(catalog.cases.find((item) => item.id === "bad-parts")!.parts).toBeUndefined();
    expect(listedCases(catalog.cases).map((item) => item.id)).toEqual(["haze-wind", "zhengzhou-2021", "bad-parts"]);
    // Either part opens on the same row; a part not in the catalog is left out.
    const expected = parts.slice(0, 2);
    expect(caseParts(catalog.cases, "haze-wind")).toEqual(expected);
    expect(caseParts(catalog.cases, "haze-smoke")).toEqual(expected);
    expect(caseParts(catalog.cases, "zhengzhou-2021")).toBeNull();
    // A lead whose other parts are all missing has nothing to switch to.
    expect(caseParts(validateCatalog(catalogFixture([{ ...part("haze-wind"), parts }])).cases, "haze-wind")).toBeNull();
    // A block naming neither the case itself nor two parts is not read.
    for (const bad of [
      "haze-smoke",
      [parts[1]],
      [parts[1], parts[2]],
      [parts[0], { case: "Bad Id", label: { en: "x" } }],
    ]) {
      expect(validateCatalog(catalogFixture([{ ...part("haze-wind"), parts: bad }])).cases[0]!.parts).toBeUndefined();
    }
    warn.mockRestore();
  });

  it("keeps only https source links", () => {
    const marker = {
      id: "port",
      kind: "place",
      lon: 120,
      lat: 40,
      label: { en: "Port" },
      note: { en: "A crossing" },
      sources: [
        { title: "Safe", url: "https://example.org/a" },
        { title: "Plain", url: "http://example.org/b" },
        { title: "Script", url: "javascript:alert(1)" },
        { title: "", url: "https://example.org/c" },
      ],
    };
    const catalog = validateCatalog(catalogFixture([caseFixture({ markers: [marker] })]));
    expect(catalog.cases[0]!.markers![0]!.sources).toEqual([{ title: "Safe", url: "https://example.org/a" }]);
  });

  it("admits a case on the shape of its variable names, not on a registry", () => {
    // Same rule the run manifest is admitted by: a case built from a bundle
    // this build has never heard of is a layer it renders generically.
    const catalog = validateCatalog(
      catalogFixture([caseFixture({ variables: ["prate", "gust10m"], defaultVariable: "gust10m" })]),
    );
    expect(catalog.cases[0]!.variables).toEqual(["prate", "gust10m"]);
    expect(catalog.cases[0]!.defaultVariable).toBe("gust10m");
  });

  // A case the shell cannot read is dropped, never the catalog: a new kind
  // of case published before every open tab has the shell that reads it
  // must not empty the page.
  const dropped = (overrides: Record<string, unknown>) =>
    validateCatalog(catalogFixture([caseFixture(overrides)])).cases.length === 0;

  it("drops a case with malformed or repeated variable names", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const variables of [["Prate"], ["tmp-2m"], [""], ["prate", "prate"], [], ["prate", 7]]) {
      expect(dropped({ variables, defaultVariable: variables[0] })).toBe(true);
    }
    warn.mockRestore();
  });

  it("drops a case whose manifest is outside its own directory", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(dropped({ manifestPath: "showcase/other/manifest.json" })).toBe(true);
    expect(dropped({ manifestPath: "../latest.json" })).toBe(true);
    warn.mockRestore();
  });

  it("drops a case on a dataset it cannot serve", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(dropped({ model: "ICON" })).toBe(true);
    expect(dropped({ modelId: "ecmwf" })).toBe(true);
    expect(dropped({ product: "pgrb2.0p50" })).toBe(true);
    warn.mockRestore();
  });

  // A dataset this build has no entry for, described by its rows alone.
  const foreign = (overrides: Record<string, unknown> = {}) =>
    caseFixture({
      id: "river-2010",
      modelId: "riverx",
      model: "RIVER-X",
      product: "daily",
      run: "2010010100",
      runTime: "2010-01-01T00:00:00Z",
      forecastHours: 8736,
      bbox: [-180, -55, 180, 83],
      dataBbox: [-180, -55, 180, 83],
      grid: { width: 1440, height: 551 },
      variables: ["outflow", "depth"],
      defaultVariable: "outflow",
      manifestPath: "showcase/river-2010/manifest.json",
      ...overrides,
    });

  it("carries a daily or a yearly timeline and drops a case naming one it does not know", () => {
    for (const timeline of ["daily", "yearly"] as const) {
      const catalog = validateCatalog(catalogFixture([caseFixture({ timeline })]));
      expect(catalog.cases[0]!.timeline).toBe(timeline);
    }
    expect(validateCatalog(catalogFixture([caseFixture({})])).cases[0]!.timeline).toBeUndefined();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const timeline of ["hourly", "Yearly", "", null, 1]) expect(dropped({ timeline })).toBe(true);
    warn.mockRestore();
  });

  it("admits a case on a dataset this build does not know, and its manifest", () => {
    const next = foreign({ id: "river-2011", manifestPath: "showcase/river-2011/manifest.json" });
    const catalog = validateCatalog(catalogFixture([foreign(), next]));
    expect(catalog.cases.map((item) => item.modelId)).toEqual(["riverx", "riverx"]);
    expect(FORECAST_MODELS["riverx" as ForecastModelId]).toMatchObject({
      label: "RIVER-X",
      product: "daily",
      defaultVariable: "outflow",
      railCore: ["outflow", "depth"],
    });
    expect(FORECAST_MODELS["riverx" as ForecastModelId].region).toBeUndefined();
    expect(isCaseOnlyModel("riverx" as ForecastModelId)).toBe(true);
    const manifest = validateManifest(
      {
        schemaVersion: 5,
        model: "RIVER-X",
        product: "daily",
        runTime: "2010-01-01T00:00:00Z",
        forecastHours: 8736,
        bundles: [{ variable: "outflow", zarr: { path: "outflow.zarr", byteLength: 100, crc32: "0a1b2c3d" } }],
      },
      "riverx" as ForecastModelId,
      { requireCoreVariables: false },
    );
    expect(manifest.bundles[0]!.variable).toBe("outflow");
  });

  it("frames a regional dataset this build does not know on its cells", () => {
    const basin = foreign({
      id: "basin-2010",
      modelId: "basinx",
      model: "BASIN-X",
      manifestPath: "showcase/basin-2010/manifest.json",
      dataBbox: [100, 20, 125, 45],
    });
    expect(validateCatalog(catalogFixture([basin])).cases).toHaveLength(1);
    expect(FORECAST_MODELS["basinx" as ForecastModelId].region).toEqual([100, 20, 125, 45]);
  });

  it("refuses an unknown dataset that collides with another", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A built-in id under another label.
    expect(dropped(foreign({ modelId: "efas" }))).toBe(true);
    // A built-in label under another id resolves to the built-in, so the id disagrees.
    expect(dropped(foreign({ modelId: "lakex", model: "EFAS-v5", product: "hres" }))).toBe(true);
    // An id another row admitted with another label or product.
    validateCatalog(catalogFixture([foreign({ modelId: "lakey", model: "LAKE-Y" })]));
    expect(dropped(foreign({ modelId: "lakey", model: "LAKE-Z" }))).toBe(true);
    expect(dropped(foreign({ modelId: "lakey", model: "LAKE-Y", product: "hourly" }))).toBe(true);
    // A label another admitted dataset carries resolves to that one, so the id disagrees.
    expect(dropped(foreign({ modelId: "lakez", model: "LAKE-Y" }))).toBe(true);
    // An id that is not a slug.
    expect(dropped(foreign({ modelId: "Lake-Q", model: "LAKE-Q" }))).toBe(true);
    warn.mockRestore();
  });

  it("drops a case defaulting to a variable it does not ship", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(dropped({ defaultVariable: "tmp2m" })).toBe(true);
    warn.mockRestore();
  });

  it("keeps the rest of the catalog around a case of an unknown kind", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unknown = { id: "rolling-fork-2023", kind: "nexrad", window: "showcase/rolling-fork-2023/index.json" };
    const catalog = validateCatalog({ ...catalogFixture(), cases: [unknown, caseFixture()] });
    expect(catalog.cases.map((item) => item.id)).toEqual([caseFixture().id]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("rolling-fork-2023"));
    warn.mockRestore();
  });

  it("rejects duplicate case ids", () => {
    expect(() => validateCatalog(catalogFixture([caseFixture(), caseFixture()]))).toThrow();
  });

  it("rejects an unknown schema version", () => {
    expect(() => validateCatalog({ ...catalogFixture(), schemaVersion: 2 })).toThrow();
  });

  // Cases are authored in zh and en, so eight of the ten UI languages land
  // on English — except Traditional Chinese, which takes the Simplified text
  // first: the two are far closer to each other than either is to English.
  it("falls back across locales for card text", () => {
    expect(localizedText({ zh: "郑州", en: "Zhengzhou" }, "zh")).toBe("郑州");
    expect(localizedText({ en: "Zhengzhou" }, "zh")).toBe("Zhengzhou");
    expect(localizedText({ fr: "Zhengzhou" }, "zh")).toBe("Zhengzhou");
    expect(localizedText({ zh: "郑州", en: "Zhengzhou" }, "ja")).toBe("Zhengzhou");
    expect(localizedText({ zh: "郑州", en: "Zhengzhou" }, "ru")).toBe("Zhengzhou");
  });

  it("takes a case's own translation when it carries one beyond zh and en", () => {
    expect(localizedText({ zh: "郑州", en: "Zhengzhou", ja: "鄭州" }, "ja")).toBe("鄭州");
  });

  it("sends Traditional Chinese through Simplified before English", () => {
    expect(localizedText({ zh: "郑州", en: "Zhengzhou" }, "zh-Hant")).toBe("郑州");
    expect(localizedText({ zh: "郑州", en: "Zhengzhou", "zh-Hant": "鄭州" }, "zh-Hant")).toBe("鄭州");
    expect(localizedText({ en: "Zhengzhou" }, "zh-Hant")).toBe("Zhengzhou");
  });
});

describe("case framing", () => {
  it("measures an ordinary box", () => {
    expect(boundsWidth([105, 28, 122, 42])).toBe(17);
  });

  it("measures a box across the antimeridian", () => {
    expect(boundsWidth([170, -20, -170, 10])).toBe(20);
  });

  it("treats equal longitudes as the whole world, matching the encoder", () => {
    expect(boundsWidth([-180, -30, 180, 30])).toBe(360);
  });

  it("centres a box, across the antimeridian too, and the whole world nowhere", () => {
    expect(boundsCentre([105, 28, 122, 42])).toEqual([113.5, 35]);
    expect(boundsCentre([170, -20, -150, 10])).toEqual([-170, -5]);
    expect(boundsCentre([-180, -30, 180, 30])).toBeNull();
  });

  it("keeps an antimeridian fit contiguous by running east past +180", () => {
    expect(fitBoundsCorners([170, -20, -170, 10])).toEqual([
      [170, -20],
      [190, 10],
    ]);
  });
});

describe("case URL state", () => {
  it("reads a case id from the path, in any language", () => {
    expect(parseCaseFromLocation("/showcase/zhengzhou-2021", "")).toBe("zhengzhou-2021");
    expect(parseCaseFromLocation("/zh-hant/showcase/zhengzhou-2021", "?type=precip")).toBe("zhengzhou-2021");
    expect(parseCaseFromLocation("/showcase", "")).toBeNull();
    expect(parseCaseFromLocation("/", "")).toBeNull();
    expect(parseCaseFromLocation("/showcase/..%2Fsecrets", "")).toBeNull();
    expect(parseCaseFromLocation("/showcase/a/b", "")).toBeNull();
  });

  it("reads ?case= on a build with no case pages, the path first", () => {
    expect(parseCaseFromLocation("/", "?case=zhengzhou-2021&type=precip")).toBe("zhengzhou-2021");
    expect(parseCaseFromLocation("/", "?case=../secrets")).toBeNull();
    expect(parseCaseFromLocation("/showcase/ida-2021", "?case=other")).toBe("ida-2021");
  });

  it("drops the model param, which a case pins itself, and the case param the path says", () => {
    const search = searchForCaseVariable("wind10m", "?model=ecmwf&case=doksuri-2023&type=precip&units=si");
    const params = new URLSearchParams(search);
    expect(params.get("model")).toBeNull();
    expect(params.get("case")).toBeNull();
    expect(params.get("type")).toBe("wind");
    expect(params.get("units")).toBe("si");
  });
});

describe("regional manifests", () => {
  const manifest = {
    schemaVersion: 5,
    model: "GFS",
    product: "pgrb2.0p25",
    runTime: "2021-07-18T00:00:00Z",
    forecastHours: 120,
    bundles: [{ variable: "prate", path: "prate.xue", byteLength: 32, crc32: "00000000" }],
  };

  it("accepts a case manifest without the core pair", () => {
    expect(validateManifest(manifest, "gfs", { requireCoreVariables: false }).bundles).toHaveLength(1);
  });

  it("still requires the core pair of a live run", () => {
    expect(() => validateManifest(manifest, "gfs")).toThrow();
  });
});

describe("particle spawn window", () => {
  it("seeds the whole world, pole to pole, on a global grid", () => {
    expect(spawnWindow(-180, 90, 0.25, -0.25, 1440, 721, true)).toEqual([0, 1, 90, -90]);
  });

  it("seeds only the window of a regional grid", () => {
    const [x, width, north, south] = spawnWindow(105, 42, 0.25, -0.25, 69, 57, false);
    expect(x).toBeCloseTo((105 + 180) / 360, 6);
    expect(width).toBeCloseTo(17 / 360, 6);
    expect([north, south]).toEqual([42, 28]);
  });

  it("orders the latitudes of a south-up grid", () => {
    const [, , north, south] = spawnWindow(0, -90, 1, 1, 360, 181, true);
    expect([north, south]).toEqual([90, -90]);
  });

  it("wraps the origin of a window that crosses the antimeridian", () => {
    const [x, width] = spawnWindow(170, 10, 0.25, -0.25, 81, 121, false);
    expect(x).toBeCloseTo(350 / 360, 6);
    expect(x + width).toBeGreaterThan(1);
  });
});

describe("case camera limits", () => {
  const HEAT_DOME: [number, number, number, number] = [-142, 32, -96, 60];
  const DESKTOP = { width: 1440, height: 860 };

  /** Does the viewport at `minZoom` hold the whole region? `bounds` is in
   * MapLibre's [south-west, north-east] order. */
  function coversBox(box: [number, number, number, number], viewport: { width: number; height: number }): boolean {
    const limits = caseCameraLimits(box, viewport);
    const [[west, south], [east, north]] = limits.bounds!;
    return west <= box[0] && east >= box[2] && south <= box[1] && north >= box[3];
  }

  it("widens a radar case's region to every site's whole disc", () => {
    // Rolling Fork: KNQA (Memphis) sits near the region's north edge, and
    // its 460 km reflectivity disc runs well past it.
    const region: [number, number, number, number] = [-93.5, 30.5, -86, 36.5];
    const knqa = { lat: 35.3447, lon: -89.8733 };
    const box = radarReachBox(region, [knqa, { lat: 33.4769, lon: -88.3289 }], 460);
    const dLat = 460 / 111.195;
    expect(box[3]).toBeCloseTo(knqa.lat + dLat, 6);
    expect(box[1]).toBeLessThanOrEqual(region[1]);
    // The disc's widest east-west reach, at its poleward edge, is inside.
    const dLonEdge = dLat / Math.cos(((knqa.lat + dLat) * Math.PI) / 180);
    expect(box[0]).toBeLessThanOrEqual(knqa.lon - dLonEdge + 1e-9);
    expect(box[2]).toBeGreaterThanOrEqual(knqa.lon + dLonEdge - 1e-9);
    expect(coversBox(box, DESKTOP)).toBe(true);
    // No sites, no change.
    expect(radarReachBox(region, [], 460)).toEqual(region);
  });

  it("frames the region and holds panning to what that shows", () => {
    const limits = caseCameraLimits(HEAT_DOME, DESKTOP);
    expect(limits.center[0]).toBeCloseTo(-119, 6);
    expect(limits.minZoom).toBeGreaterThan(3);
    expect(limits.minZoom).toBeLessThan(5);
    expect(coversBox(HEAT_DOME, DESKTOP)).toBe(true);
  });

  it("covers the region on every viewport shape", () => {
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1440, height: 860 },
      { width: 390, height: 780 },
      { width: 780, height: 390 },
      { width: 320, height: 480 },
    ]) {
      expect(coversBox(HEAT_DOME, viewport)).toBe(true);
    }
  });

  it("zooms in further when there are more pixels to fill", () => {
    // Doubling every dimension is exactly one zoom level, once the fixed
    // padding is out of the way.
    const small = caseCameraLimits(HEAT_DOME, { width: 720, height: 430 }, 0);
    const large = caseCameraLimits(HEAT_DOME, { width: 1440, height: 860 }, 0);
    expect(large.minZoom).toBeCloseTo(small.minZoom + 1, 6);
    // With padding held fixed, a bigger viewport still gains more than that.
    const padded = caseCameraLimits(HEAT_DOME, { width: 1440, height: 860 });
    expect(padded.minZoom).toBeGreaterThan(caseCameraLimits(HEAT_DOME, { width: 720, height: 430 }).minZoom);
  });

  it("puts the region's edges inside the viewport, not against it", () => {
    const padded = caseCameraLimits(HEAT_DOME, DESKTOP);
    const unpadded = caseCameraLimits(HEAT_DOME, DESKTOP, 0);
    expect(padded.minZoom).toBeLessThan(unpadded.minZoom);
  });

  it("keeps an antimeridian region contiguous", () => {
    const box: [number, number, number, number] = [170, -20, -170, 10];
    const limits = caseCameraLimits(box, DESKTOP);
    expect(limits.center[0]).toBeCloseTo(180, 6);
    const [[west], [east]] = limits.bounds!;
    expect(west).toBeLessThanOrEqual(170);
    expect(east).toBeGreaterThanOrEqual(190);
  });

  it("never asks to zoom out past the world", () => {
    const limits = caseCameraLimits([-180, -60, 180, 60], { width: 320, height: 200 });
    expect(limits.minZoom).toBe(0);
  });

  it("holds only the zoom of a region around the whole globe", () => {
    const limits = caseCameraLimits([-180, -55, 180, 83], DESKTOP);
    expect(limits.bounds).toBeNull();
    expect(limits.minZoom).toBeGreaterThan(0);
  });

  it("survives a padding wider than the viewport", () => {
    const limits = caseCameraLimits(HEAT_DOME, { width: 40, height: 40 }, 200);
    expect(Number.isFinite(limits.minZoom)).toBe(true);
    expect(limits.minZoom).toBeGreaterThanOrEqual(0);
  });
});
