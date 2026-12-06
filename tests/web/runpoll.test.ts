import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunPoll, type RunPollDeps } from "../../web/src/app/runpoll";
import { type ForecastManifest, validateManifest } from "../../web/src/data/manifest";
import { liveRoute, resetLiveRoutes } from "../../web/src/data/stacfetch";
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
const NEXT_RUN = "2026081412";
const CRC = "e4318141";
const MANIFEST_PATH = `gfs.${RUN}/manifest.json`;

function pointer(run = RUN, crc = CRC): Json {
  const hour = run.slice(8, 10);
  return {
    schemaVersion: 1,
    model: "GFS",
    product: "pgrb2.0p25",
    run,
    runTime: `2026-08-14T${hour}:00:00Z`,
    manifestPath: `gfs.${run}/manifest.json`,
    manifestCrc32: crc,
  };
}

/** The gfs manifest with its column store renamed: what a republish under
 * the same path carries. */
function manifestWithColumns(columnsCrc: string): Json {
  const manifest = fixture("gfs.manifest.json");
  (manifest.columns as Json).crc32 = columnsCrc;
  return manifest;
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
 * answers 404. `during` runs while a path's answer is on its way. */
function serve(answers: (path: string) => unknown, during: (path: string) => void = () => {}): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = new URL(String(input));
    const path = url.pathname.slice(new URL(BASE).pathname.length);
    asked.push(path);
    during(path);
    const body = answers(path);
    return body === null ? new Response("missing", { status: 404 }) : new Response(JSON.stringify(body));
  });
  return asked;
}

/** The pointer route: no Item, the pointer and the manifest it names. */
function pointerRoute(latest: Json, manifest: Json | null = fixture("gfs.manifest.json")) {
  return (path: string): unknown => {
    if (path === "latest.json") return latest;
    if (path === latest.manifestPath) return manifest;
    return null;
  };
}

interface HarnessOptions {
  observations?: boolean;
  metadata?: boolean;
  activeFrameIndex?: number | null;
  frames?: number;
  playing?: boolean;
}

function harness({
  observations = false,
  metadata = true,
  activeFrameIndex = 2,
  frames = 5,
  playing = true,
}: HarnessOptions = {}) {
  const manifest: ForecastManifest = validateManifest(fixture("gfs.manifest.json"), "gfs");
  const page = {
    activeCase: null,
    activeFrameIndex,
    currentRun: RUN,
    metadata: metadata ? {} : null,
    mosaic: null,
    playing,
    requestedRun: null as string | null,
    selectedModelId: "gfs",
    switching: false,
    currentManifestCrc: CRC as string | null,
    manifest,
    manifestUrl: `${BASE}${MANIFEST_PATH}?v=${CRC}`,
    resume: null as RunPollDeps["page"]["resume"],
  };
  const deps = {
    checkMosaicForNewRuns: vi.fn(async () => {}),
    checkPinnedRun: vi.fn(async () => {}),
    crossSection: { runOpened: vi.fn() },
    embedHub: { emitSource: vi.fn() },
    ensureProbeSessions: vi.fn(),
    frameCount: () => frames,
    // Hours since the run, in milliseconds.
    frameValidTime: (index: number) => index * 3_600_000,
    initialize: vi.fn(async () => {}),
    page,
    // A case begins a newer run to stand for a newer open.
    runs: createRunLifetime(),
    sessionRegistry: { columns: { end: vi.fn() } },
    showingObservations: () => observations,
    slider: { value: "4" },
  };
  return { page, deps, manifest, poll: createRunPoll(deps as unknown as RunPollDeps) };
}

beforeEach(() => {
  resetLiveRoutes();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a roll", () => {
  it("reopens an observation window where the playhead was, playing as it was", async () => {
    const { page, deps, poll } = harness({ observations: true, activeFrameIndex: 2 });
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(page.resume).toEqual({ validTime: 2 * 3_600_000, atEnd: false, playing: true });
    expect(deps.initialize).toHaveBeenCalledOnce();
  });

  it("follows the window's end for a playhead left at the newest frame", async () => {
    const { page, deps, poll } = harness({ observations: true, activeFrameIndex: 4, playing: false });
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(page.resume).toEqual({ validTime: 4 * 3_600_000, atEnd: true, playing: false });
    expect(deps.initialize).toHaveBeenCalledOnce();
  });

  it("reads the slider for a playhead no frame has landed under yet", async () => {
    const { page, poll } = harness({ observations: true, activeFrameIndex: null });
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(page.resume).toMatchObject({ validTime: 4 * 3_600_000, atEnd: true });
  });

  it("opens a new forecast cycle at its analysis, without a resume", async () => {
    const { page, deps, poll } = harness();
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(page.resume).toBeNull();
    expect(deps.initialize).toHaveBeenCalledOnce();
  });

  it("keeps the place of a run topped up under the same id, read from its item", async () => {
    const { page, deps, poll } = harness({ activeFrameIndex: 1 });
    const item = republished("0000beef");
    item.assets.tmp2m!["file:size"] = 1;
    const asked = serve((path) => (path === "gfs/item.json" ? item : null));
    await poll.checkForNewRun();
    expect(asked).toEqual(["gfs/item.json"]);
    expect(page.resume).toEqual({ validTime: 3_600_000, atEnd: false, playing: true });
    expect(deps.initialize).toHaveBeenCalledOnce();
    // The poll only asks: the open takes the resume and moves the page.
    expect(page.currentManifestCrc).toBe(CRC);
  });

  it("writes no resume before the session's metadata is known", async () => {
    const { page, deps, poll } = harness({ observations: true, metadata: false });
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(page.resume).toBeNull();
    expect(deps.initialize).toHaveBeenCalledOnce();
  });
});

describe("a manifest published again under the same path", () => {
  it("is taken up from the item without reading the manifest", async () => {
    const { page, deps, poll, manifest } = harness();
    const asked = serve((path) => (path === "gfs/item.json" ? republished("0000beef", "0000cafe") : null));
    await poll.checkForNewRun();
    expect(asked).toEqual(["gfs/item.json"]);
    expect(liveRoute("gfs")).toBe("item");
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe("0000beef");
    expect(page.manifest.columns?.crc32).toBe("0000cafe");
    expect(page.manifest.bundles).toBe(manifest.bundles);
    expect(deps.embedHub.emitSource).toHaveBeenCalledOnce();
    expect(deps.sessionRegistry.columns.end).toHaveBeenCalledOnce();
    expect(deps.ensureProbeSessions).toHaveBeenCalledOnce();
    expect(deps.crossSection.runOpened).toHaveBeenCalledOnce();
  });

  it("is taken up through the pointer, reading the manifest it names", async () => {
    const { page, deps, poll } = harness();
    const asked = serve(pointerRoute(pointer(RUN, "0000beef"), manifestWithColumns("0000cafe")));
    await poll.checkForNewRun();
    expect(asked).toEqual(["gfs/item.json", "latest.json", MANIFEST_PATH]);
    expect(liveRoute("gfs")).toBe("pointer");
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe("0000beef");
    expect(page.manifestUrl).toBe(`${BASE}${MANIFEST_PATH}?v=0000beef`);
    expect(page.manifest.columns?.crc32).toBe("0000cafe");
    expect(deps.sessionRegistry.columns.end).toHaveBeenCalledOnce();
  });

  it("keeps the sessions when the column store did not move", async () => {
    const { page, deps, poll } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe("0000beef");
    expect(deps.embedHub.emitSource).toHaveBeenCalledOnce();
    expect(deps.sessionRegistry.columns.end).not.toHaveBeenCalled();
    expect(deps.ensureProbeSessions).not.toHaveBeenCalled();
  });

  it("reopens a republish this build refuses, which the open knows what to do with", async () => {
    const { page, deps, poll } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef"), { schemaVersion: 99 }));
    await poll.checkForNewRun();
    expect(deps.initialize).toHaveBeenCalledOnce();
    expect(page.currentManifestCrc).toBe(CRC);
  });

  it("leaves a refused republish alone once a newer open began", async () => {
    const { deps, poll } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef"), { schemaVersion: 99 }), (path) => {
      if (path === MANIFEST_PATH) deps.runs.begin();
    });
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
  });

  it("is dropped when a newer open began while the manifest was on its way", async () => {
    const { page, deps, poll, manifest } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef"), manifestWithColumns("0000cafe")), (path) => {
      if (path === MANIFEST_PATH) deps.runs.begin();
    });
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.manifest).toBe(manifest);
    expect(page.currentManifestCrc).toBe(CRC);
    expect(deps.sessionRegistry.columns.end).not.toHaveBeenCalled();
  });

  it("is dropped when another answer moved the page's crc meanwhile", async () => {
    const { page, deps, poll } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef"), manifestWithColumns("0000cafe")), (path) => {
      if (path === MANIFEST_PATH) page.currentManifestCrc = "0000f00d";
    });
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.currentManifestCrc).toBe("0000f00d");
    expect(deps.sessionRegistry.columns.end).not.toHaveBeenCalled();
  });
});

describe("a pinned cycle", () => {
  it("is left to the run picker, which a newer live run does not move", async () => {
    const { page, deps, poll } = harness();
    page.requestedRun = "2026081500";
    const asked = serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(deps.checkPinnedRun).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([]);
    expect(deps.initialize).not.toHaveBeenCalled();
  });
});

describe("a poll while the primary switches", () => {
  it("reads nothing while a switch is in progress", async () => {
    const { page, deps, poll } = harness();
    page.switching = true;
    const asked = serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    await poll.checkForNewRun();
    expect(asked).toEqual([]);
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.resume).toBeNull();
  });

  it("does not take up a republish when a switch began while it was on its way", async () => {
    const { page, deps, poll, manifest } = harness();
    serve(pointerRoute(pointer(RUN, "0000beef"), manifestWithColumns("0000cafe")), (path) => {
      if (path === MANIFEST_PATH) page.switching = true;
    });
    await poll.checkForNewRun();
    // Adopted next time: the poll after the switch asks again.
    expect(deps.initialize).not.toHaveBeenCalled();
    expect(page.manifest).toBe(manifest);
    expect(page.currentManifestCrc).toBe(CRC);
  });
});

describe("what the poll leaves alone", () => {
  it("reads nothing for a case, a hidden tab or a run not yet opened", async () => {
    const asked = serve(pointerRoute(pointer(NEXT_RUN, "0000beef")));
    const a = harness();
    (a.page as { activeCase: unknown }).activeCase = { id: "case" };
    await a.poll.checkForNewRun();
    const b = harness();
    b.page.currentManifestCrc = null;
    await b.poll.checkForNewRun();
    const c = harness();
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    try {
      await c.poll.checkForNewRun();
    } finally {
      delete (document as { hidden?: boolean }).hidden;
    }
    expect(asked).toEqual([]);
    for (const { deps } of [a, b, c]) expect(deps.initialize).not.toHaveBeenCalled();
  });

  it("drops an answer for a model the viewer left meanwhile", async () => {
    const { page, deps, poll } = harness();
    serve(pointerRoute(pointer(NEXT_RUN, "0000beef")), (path) => {
      if (path === "latest.json") (page as { selectedModelId: string }).selectedModelId = "ecmwf";
    });
    await poll.checkForNewRun();
    expect(deps.initialize).not.toHaveBeenCalled();
  });

  it("swallows a failed poll", async () => {
    const { deps, poll } = harness();
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    await expect(poll.checkForNewRun()).resolves.toBeUndefined();
    expect(deps.initialize).not.toHaveBeenCalled();
  });
});
