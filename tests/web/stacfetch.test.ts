import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunPoll, type RunPollDeps } from "../../web/src/app/runpoll";
import { resetFallbackWarnings } from "../../web/src/data/fallbackwarn";
import { FetchError } from "../../web/src/data/fetcherror";
import {
  borrowBundles,
  type ForecastManifest,
  ManifestRejectedError,
  validateManifest,
} from "../../web/src/data/manifest";
import {
  adoptColumnsAcross,
  fetchLiveRun,
  fetchRunFromItems,
  liveRoute,
  pollLiveRun,
  resetLiveRoutes,
} from "../../web/src/data/stacfetch";
import { manifestFromItem } from "../../web/src/data/stacitem";
import { openMosaicMembers } from "../../web/src/features/mosaic/mosaicview";
import { createRunLifetime } from "../../web/src/ui/scope";

type Json = Record<string, unknown>;
type ItemJson = Json & { properties: Json; assets: Record<string, Json> };

const FIXTURES = resolve(import.meta.dirname, "../fixtures/stac");

function fixture(name: string): ItemJson {
  return JSON.parse(readFileSync(resolve(FIXTURES, name), "utf8")) as ItemJson;
}

/** The data root the shell reads by default (`dataBaseUrl()`), absolute. */
const BASE = new URL("/data/", document.baseURI).href;
const RUN = "2026081406";
const CRC = "e4318141";

function pointer(run = RUN, crc = CRC): Json {
  return {
    schemaVersion: 1,
    model: "GFS",
    product: "pgrb2.0p25",
    run,
    runTime: "2026-08-14T06:00:00Z",
    manifestPath: `gfs.${run}/manifest.json`,
    manifestCrc32: crc,
  };
}

/** The gfs Item with its manifest published again under another crc. */
function republished(crc: string, columnsCrc?: string): ItemJson {
  const item = fixture("gfs.item.json");
  item.assets.manifest!.href = `../gfs.${RUN}/manifest.json?v=${crc}`;
  item.assets.manifest!["xue:crc32"] = crc;
  if (columnsCrc) item.assets.columns!["xue:crc32"] = columnsCrc;
  return item;
}

/** Answers by path under the data root and records what was asked; null
 * answers 404. */
function serve(answers: (path: string, url: URL) => unknown): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    const path = url.pathname.slice(new URL(BASE).pathname.length);
    asked.push(path);
    const body = answers(path, url);
    return body === null ? new Response("missing", { status: 404 }) : new Response(JSON.stringify(body));
  });
  return asked;
}

/** The gfs Item published for a newer shell: a manifest schema this one
 * does not read, under another crc. */
function newer(crc = "0000beef"): ItemJson {
  const item = republished(crc);
  item.properties["xue:manifestSchemaVersion"] = 6;
  return item;
}

/** The pointer route's two documents. */
function pointerRoute(path: string): unknown {
  if (path === "latest.json") return pointer();
  if (path === `gfs.${RUN}/manifest.json`) return fixture("gfs.manifest.json");
  return null;
}

beforeEach(() => {
  resetLiveRoutes();
  resetFallbackWarnings();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchLiveRun", () => {
  it("opens the run from its item alone", async () => {
    const asked = serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    const run = await fetchLiveRun(BASE, "gfs");
    expect(asked).toEqual(["gfs/item.json"]);
    expect(run.route).toBe("item");
    expect(run.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${CRC}`);
    expect(run.latest).toMatchObject({ run: RUN, manifestCrc32: CRC, manifestPath: `gfs.${RUN}/manifest.json` });
    expect(run.manifest.bundles.map((bundle) => bundle.variable)).toEqual(["tmp2m", "prate", "wind10m"]);
    expect(liveRoute("gfs")).toBe("item");
  });

  const withoutRun = (): ItemJson => {
    const item = fixture("gfs.item.json");
    delete item.properties["xue:run"];
    return item;
  };
  const triggers: [string, () => unknown][] = [
    ["is missing", () => null],
    ["is not a run item", () => ({ type: "Feature", properties: {}, assets: {} })],
    ["was published without xue:run", withoutRun],
  ];
  for (const [what, item] of triggers) {
    it(`reads the pointer and its manifest where the item ${what}`, async () => {
      const asked = serve((path) => (path === "gfs/item.json" ? item() : pointerRoute(path)));
      const run = await fetchLiveRun(BASE, "gfs");
      expect(asked).toEqual(["gfs/item.json", "latest.json", `gfs.${RUN}/manifest.json`]);
      expect(run.route).toBe("pointer");
      expect(run.latest.run).toBe(RUN);
      expect(run.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${CRC}`);
      expect(liveRoute("gfs")).toBe("pointer");
    });
  }

  it("refuses an item for a newer shell as a refused manifest, without the pointer", async () => {
    const asked = serve((path) => (path === "gfs/item.json" ? newer() : pointerRoute(path)));
    const failure = await fetchLiveRun(BASE, "gfs").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ManifestRejectedError);
    expect((failure as ManifestRejectedError).manifestCrc32).toBe("0000beef");
    expect(asked).toEqual(["gfs/item.json"]);
  });

  it("reads the pointer where only a poster's metadata is newer, as the pointer path would", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const item = fixture("gfs.item.json");
    const poster = item.assets["tmp2m-poster"]!;
    poster["xue:metadata"] = { ...(poster["xue:metadata"] as Json), schemaVersion: 5 };
    serve((path) => (path === "gfs/item.json" ? item : pointerRoute(path)));
    expect((await fetchLiveRun(BASE, "gfs")).route).toBe("pointer");
  });

  it("says once per page load which document it fell back from", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    serve((path) => (path === "gfs/item.json" ? null : pointerRoute(path)));
    await fetchLiveRun(BASE, "gfs");
    await pollLiveRun(BASE, "gfs");
    await fetchLiveRun(BASE, "gfs");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${BASE}gfs/item.json`));
  });

  it("names the item a static host answers with a page as missing", async () => {
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const path = new URL(String(input)).pathname.slice(new URL(BASE).pathname.length);
      if (path === "gfs/item.json")
        return new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
      return new Response(JSON.stringify(pointerRoute(path)));
    });
    expect((await fetchLiveRun(BASE, "gfs")).route).toBe("pointer");
  });
});

describe("pollLiveRun", () => {
  it("polls the item, which carries the run, and sees a republish by the manifest's crc", async () => {
    serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    await fetchLiveRun(BASE, "gfs");
    const asked = serve((path) => (path === "gfs/item.json" ? republished("0000beef") : null));
    const head = await pollLiveRun(BASE, "gfs");
    expect(asked).toEqual(["gfs/item.json"]);
    expect(head.route).toBe("item");
    expect(head.latest.run).toBe(RUN);
    expect(head.latest.manifestCrc32).toBe("0000beef");
    expect(head.loaded?.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=0000beef`);
  });

  it("keeps polling the pointer where the run was read through it", async () => {
    serve((path) => (path === "gfs/item.json" ? null : pointerRoute(path)));
    await fetchLiveRun(BASE, "gfs");
    const asked = serve(pointerRoute);
    const head = await pollLiveRun(BASE, "gfs");
    expect(asked).toEqual(["latest.json"]);
    expect(head).toMatchObject({ route: "pointer", loaded: null });
    expect(head.latest.manifestCrc32).toBe(CRC);
  });

  it("moves onto the pointer when the item stops reading", async () => {
    serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    await fetchLiveRun(BASE, "gfs");
    const asked = serve(pointerRoute);
    expect((await pollLiveRun(BASE, "gfs")).route).toBe("pointer");
    expect(asked).toEqual(["gfs/item.json", "latest.json"]);
    expect(liveRoute("gfs")).toBe("pointer");
  });
});

describe("the live poll", () => {
  function harness(manifest: ForecastManifest) {
    const page = {
      activeCase: null,
      activeFrameIndex: 0,
      currentRun: RUN,
      metadata: null,
      mosaic: null,
      playing: false,
      requestedRun: null,
      selectedModelId: "gfs",
      switching: false,
      currentManifestCrc: CRC,
      manifest,
      manifestUrl: `${BASE}gfs.${RUN}/manifest.json?v=${CRC}`,
      resume: null,
    };
    const deps = {
      checkMosaicForNewRuns: vi.fn(async () => {}),
      checkPinnedRun: vi.fn(async () => {}),
      crossSection: { runOpened: vi.fn() },
      embedHub: null,
      ensureProbeSessions: vi.fn(),
      frameCount: () => 1,
      frameValidTime: () => 0,
      initialize: vi.fn(async () => {}),
      page,
      runs: createRunLifetime(),
      sessionRegistry: { columns: { end: vi.fn() } },
      showingObservations: () => false,
      slider: { value: "0" },
    };
    return { page, deps, poll: createRunPoll(deps as unknown as RunPollDeps) };
  }

  it("takes up a column store published again under the same path from the item", async () => {
    // The run on screen was read through its pointer; the republish arrives
    // on its Item, whose posters' metadata this shell serialized itself.
    const fetched = validateManifest(fixture("gfs.manifest.json"), "gfs");
    const { page, deps, poll } = harness(fetched);
    serve((path) => (path === "gfs/item.json" ? republished("0000beef", "0000cafe") : null));
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe("0000beef");
    expect(page.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=0000beef`);
    expect(page.manifest.columns?.crc32).toBe("0000cafe");
    expect(page.manifest.bundles).toBe(fetched.bundles);
    expect(deps.sessionRegistry.columns.end).toHaveBeenCalledOnce();
  });

  it("reopens where the item names another manifest of the run", async () => {
    const fetched = validateManifest(fixture("gfs.manifest.json"), "gfs");
    const { deps, poll } = harness(fetched);
    const item = republished("0000beef");
    item.assets.tmp2m!["file:size"] = 1;
    serve((path) => (path === "gfs/item.json" ? item : null));
    await poll.checkForNewRun();
    expect(deps.initialize).toHaveBeenCalledOnce();
  });

  it("reopens, to reload, where the item is one for a newer shell", async () => {
    const { deps, poll } = harness(validateManifest(fixture("gfs.manifest.json"), "gfs"));
    serve((path) => (path === "gfs/item.json" ? newer() : null));
    await poll.checkForNewRun();
    expect(deps.initialize).toHaveBeenCalledOnce();
  });

  it("does not reopen for a newer shell's item under the crc on screen", async () => {
    const { deps, poll } = harness(validateManifest(fixture("gfs.manifest.json"), "gfs"));
    serve((path) => (path === "gfs/item.json" ? newer(CRC) : null));
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
  });

  it("leaves an unchanged crc alone", async () => {
    const { page, deps, poll } = harness(validateManifest(fixture("gfs.manifest.json"), "gfs"));
    const asked = serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    await poll.checkForNewRun();
    expect(asked).toEqual(["gfs/item.json"]);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe(CRC);
  });
});

describe("adoptColumnsAcross", () => {
  const itemUrl = `${BASE}gfs/item.json`;
  it("compares a fetched and a rebuilt manifest of one run equal", () => {
    const fetched = validateManifest(fixture("gfs.manifest.json"), "gfs");
    const rebuilt = manifestFromItem(republished(CRC, "0000cafe"), itemUrl).manifest;
    expect(adoptColumnsAcross(fetched, rebuilt)?.columns?.crc32).toBe("0000cafe");
    expect(adoptColumnsAcross(rebuilt, fetched)?.columns?.crc32).toBe("c0105eed");
  });

  it("refuses a manifest that differs in more than its column store", () => {
    const fetched = validateManifest(fixture("gfs.manifest.json"), "gfs");
    const item = republished(CRC);
    item.assets.tmp2m!["file:size"] = 1;
    expect(adoptColumnsAcross(fetched, manifestFromItem(item, itemUrl).manifest)).toBeNull();
  });
});

describe("fetchRunFromItems", () => {
  it("reads the lender's run from its live item where that names the run", async () => {
    const asked = serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    const lender = await fetchRunFromItems(BASE, "gfs", RUN);
    expect(asked).toEqual(["gfs/item.json"]);
    expect(lender.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${CRC}`);
  });

  it("reads the run's own item where the live one moved on", async () => {
    const moved = fixture("gfs.item.json");
    moved.properties["xue:run"] = "2026081412";
    const own = fixture("gfs.item.json");
    // The run's own copy, beside its manifest.
    own.assets = JSON.parse(JSON.stringify(own.assets).replaceAll(`../gfs.${RUN}/`, ""));
    const asked = serve((path) => (path === "gfs/item.json" ? moved : path === `gfs.${RUN}/item.json` ? own : null));
    const lender = await fetchRunFromItems(BASE, "gfs", RUN);
    expect(asked).toEqual(["gfs/item.json", `gfs.${RUN}/item.json`]);
    expect(lender.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${CRC}`);
  });

  it("reads the manifests where neither item reads", async () => {
    const asked = serve(pointerRoute);
    const lender = await fetchRunFromItems(BASE, "gfs", RUN);
    expect(asked.slice(0, 2)).toEqual(["gfs/item.json", `gfs.${RUN}/item.json`]);
    expect(asked).toContain("latest.json");
    expect(lender.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${CRC}`);
  });

  it("waits for the items and the pointer together no longer than the pointer alone was", async () => {
    vi.useFakeTimers();
    try {
      const asked: string[] = [];
      vi.stubGlobal("fetch", (input: string | URL) => {
        const path = new URL(String(input)).pathname.slice(new URL(BASE).pathname.length);
        asked.push(path);
        // The lookups never answer; the manifest by its run does.
        if (path !== `gfs.${RUN}/manifest.json`) return new Promise<Response>(() => {});
        return Promise.resolve(new Response(JSON.stringify(fixture("gfs.manifest.json"))));
      });
      let lender: { manifestUrl: string } | undefined;
      void fetchRunFromItems(BASE, "gfs", RUN).then((answer) => {
        lender = answer;
      });
      await vi.advanceTimersByTimeAsync(2999);
      expect(lender).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(lender?.manifestUrl).toBe(`${BASE}gfs.${RUN}/manifest.json?v=${RUN}`);
      // Past the deadline the run's own item and the pointer are not asked.
      expect(asked).toEqual(["gfs/item.json", `gfs.${RUN}/manifest.json`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("borrows from the lender's item into a run read from its own", async () => {
    serve((path) => (path === "gfs/item.json" ? fixture("gfs.item.json") : null));
    const rebuilt = manifestFromItem(fixture("gfs.item.json"), `${BASE}gfs/item.json`).manifest;
    const own = { ...rebuilt, bundles: rebuilt.bundles.filter((bundle) => bundle.variable !== "wind10m") };
    const lender = await fetchRunFromItems(BASE, "gfs", RUN);
    const merged = borrowBundles(own, lender.manifest, lender.manifestUrl, (id) => id === "wind10m");
    expect(merged.borrowed?.bundles).toEqual(["wind10m"]);
    const wind = merged.bundles.find((bundle) => bundle.variable === "wind10m")!;
    // Every path of a borrowed bundle names the lender's own objects.
    const paths = [...JSON.stringify(wind).matchAll(/"path":"([^"]*)"/g)].map((match) => match[1]!);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) expect(path.startsWith(`${BASE}gfs.${RUN}/`)).toBe(true);
    expect(merged.borrowed?.columns?.path).toBe(`${BASE}gfs.${RUN}/columns.zarr`);
  });
});

describe("openMosaicMembers", () => {
  it("opens each member that answers from its item, the rest through their pointers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked = serve((path) => (path === "himawari/item.json" ? fixture("himawari.item.json") : null));
    const members = await openMosaicMembers("geo");
    expect(members.map((member) => member.id)).toEqual(["himawari"]);
    expect(members[0]).toMatchObject({
      run: "2026120220",
      manifestCrc: "debf7f56",
      manifestUrl: `${BASE}himawari.2026120220/2210/manifest.json?v=debf7f56`,
    });
    expect(asked).not.toContain("latest-himawari.json");
    expect(asked).toContain("latest-meteosat.json");
  });
});

describe("a failed request", () => {
  it("throws a FetchError naming the pointer, its URL and status, in English", async () => {
    serve(() => null);
    const failure = await fetchLiveRun(BASE, "gfs").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FetchError);
    expect(failure).toMatchObject({
      document: "pointer",
      url: `${BASE}latest.json`,
      status: 404,
      message: "live pointer request returned HTTP 404",
    });
  });

  it("throws a FetchError naming the manifest the pointer names", async () => {
    serve((path) => (path === "latest.json" ? pointer() : null));
    const failure = await fetchLiveRun(BASE, "gfs").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FetchError);
    expect(failure).toMatchObject({
      document: "manifest",
      url: `${BASE}gfs.${RUN}/manifest.json?v=${CRC}`,
      status: 404,
    });
  });
});
