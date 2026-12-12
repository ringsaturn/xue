import { describe, expect, it, vi } from "vitest";
import type { MosaicMember } from "../../web/src/app/rasterslot";
import { createRunOpener, type RunOpenerDeps } from "../../web/src/app/runopen";
import { compositionForPrimary, compositionPrimary, type ViewComposition } from "../../web/src/app/viewstate";
import {
  FORECAST_MODELS,
  type ForecastManifest,
  type ForecastModelId,
  modelDefaultVariable,
} from "../../web/src/data/manifest";
import { PRESSURE_BUNDLE_IDS } from "../../web/src/data/pressure";
import { caseParts, type ShowcaseCase } from "../../web/src/features/case/showcase-catalog";
import { createRunLifetime, Superseded } from "../../web/src/ui/scope";
import { formatStamp } from "../../web/src/ui/timezone";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

/** Let every pending continuation run. */
async function flush(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

const RUN_TIME = "2026-12-01T00:00:00Z";

/** A manifest that ships these bundles and nothing else. */
function manifest(...variables: string[]): ForecastManifest {
  return { runTime: RUN_TIME, bundles: variables.map((variable) => ({ variable })) } as unknown as ForecastManifest;
}

const LIVE = manifest("prate", "tmp2m", "prmsl", "hgt500");

type LiveAnswer = Awaited<ReturnType<RunOpenerDeps["fetchManifest"]>>;
type CaseAnswer = Awaited<ReturnType<RunOpenerDeps["fetchCaseManifest"]>>;

const LIVE_ANSWER: LiveAnswer = {
  manifest: LIVE,
  manifestUrl: "https://data.test/gfs/manifest.json?v=00c0ffee",
  latest: { run: "2026120100", manifestCrc32: "00c0ffee" },
};

const PINNED = manifest("prate", "tmp2m");

const PINNED_ANSWER = { manifest: PINNED, manifestUrl: "https://data.test/gfs.2026113018/manifest.json?v=0badf00d" };

const CASE_ANSWER: CaseAnswer = { manifest: LIVE, manifestUrl: "https://data.test/case/manifest.json" };

function showcase(overrides: Record<string, unknown> = {}): ShowcaseCase {
  return {
    id: "heat",
    modelId: "ecmwf",
    run: "2026080100",
    runTime: RUN_TIME,
    defaultVariable: "tmp2m",
    ...overrides,
  } as unknown as ShowcaseCase;
}

function member(id: ForecastModelId, crc: string): MosaicMember {
  return {
    id,
    manifest: manifest("ir104"),
    manifestUrl: `https://data.test/${id}/manifest.json`,
    run: `${id}-run`,
    manifestCrc: crc,
  } as unknown as MosaicMember;
}

interface Options {
  caseId?: string;
  model?: ForecastModelId;
  run?: string;
  composition?: ViewComposition;
  fieldRequested?: boolean;
  imageryFromUrl?: boolean;
  chosen?: boolean;
  observations?: boolean;
  record?: boolean;
  buttons?: HTMLButtonElement[];
}

/** An opener over spies: the composition is a plain variable the setter
 * writes (each write kept in `compositions`), and the fetchers answer at
 * once unless `overrides` hands in others. */
function harness(options: Options = {}, overrides: Partial<RunOpenerDeps> = {}) {
  const page: RunOpenerDeps["page"] = {
    requestedCaseId: options.caseId ?? null,
    requestedRun: options.run ?? null,
    activeCase: null,
    activeCaseParts: null,
    selectedModelId: options.model ?? "gfs",
    manifest: null,
    manifestUrl: null,
    currentRun: null,
    currentManifestCrc: null,
    mosaic: null,
    selectedVariableId: "prate",
  };
  const view: RunOpenerDeps["view"] = { lines: null, imagery: null };
  let composition: ViewComposition = options.composition ?? { fill: "prate", lines: null };
  const compositions: ViewComposition[] = [];
  const deps: RunOpenerDeps = {
    page,
    view,
    requestedView: { fieldRequested: options.fieldRequested ?? false },
    requestedImageryFromUrl: options.imageryFromUrl ?? false,
    variableChosen: () => options.chosen ?? false,
    fetchCatalog: vi.fn(async () => ({ cases: [showcase()] })),
    fetchCaseManifest: vi.fn(async () => CASE_ANSWER),
    openMosaicMembers: vi.fn(async () => [member("himawari", "aaaa0001"), member("meteosat", "aaaa0002")]),
    fetchManifest: vi.fn(async () => LIVE_ANSWER),
    fetchPinnedRun: vi.fn(async () => PINNED_ANSWER),
    pinnedRunDropped: vi.fn(),
    withBorrowedBundles: vi.fn(async (_model: ForecastModelId, own: ForecastManifest) => own),
    mosaicPrimaryId: vi.fn((members: readonly MosaicMember[]) => members[0]?.id ?? null),
    applyCaseZone: vi.fn(),
    setComposition: (next) => {
      composition = next;
      compositions.push(next);
    },
    viewComposition: () => composition,
    applyCaseVolume: vi.fn(),
    updateCasePresentation: vi.fn(),
    loadCaseRadar: vi.fn(async () => {}),
    loadCaseFire: vi.fn(async () => {}),
    loadCaseRiver: vi.fn(async () => {}),
    loadCaseContext: vi.fn(async () => {}),
    syncGibs: vi.fn(),
    refreshParticleInk: vi.fn(),
    syncImageryRail: vi.fn(),
    syncFillSuppressed: vi.fn(),
    applyCaseCamera: vi.fn(),
    frameModelRegion: vi.fn(),
    applyMosaicBands: vi.fn(),
    updateModelPresentation: vi.fn(),
    applyDatasetWording: vi.fn(),
    applyTcView: vi.fn(async () => {}),
    applyStationView: vi.fn(),
    showingObservations: () => options.observations ?? false,
    showingRecord: () => options.record ?? false,
    stampField: vi.fn(),
    variableButtons: () => options.buttons ?? [],
    syncFieldTiles: vi.fn(),
    syncDerivedTiles: vi.fn(),
    ...overrides,
  };
  // A case begins a newer run to stand for a newer open.
  const runs = createRunLifetime();
  const opener = createRunOpener(deps);
  /** Open as the run current now. */
  const openRun = (frame: boolean) => opener.openRun(runs.current(), frame);
  return { page, view, deps, runs, openRun, compositions, composition: () => composition };
}

describe("openRun on the live pointer", () => {
  it("writes the run, frames the region only when asked and returns the manifest", async () => {
    const opener = harness();
    await expect(opener.openRun(false)).resolves.toBe(LIVE);
    expect(opener.page.manifest).toBe(LIVE);
    expect(opener.page.manifestUrl).toBe(LIVE_ANSWER.manifestUrl);
    expect(opener.page.currentRun).toBe("2026120100");
    expect(opener.page.currentManifestCrc).toBe("00c0ffee");
    expect(opener.deps.fetchManifest).toHaveBeenCalledWith(expect.any(String), "gfs");
    expect(opener.deps.withBorrowedBundles).toHaveBeenCalledWith("gfs", LIVE, "2026120100");
    expect(opener.deps.frameModelRegion).not.toHaveBeenCalled();

    const framed = harness();
    await framed.openRun(true);
    expect(framed.deps.frameModelRegion).toHaveBeenCalledTimes(1);
  });

  it("drops a manifest that lands after a newer open", async () => {
    const answer = deferred<LiveAnswer>();
    const withBorrowedBundles = vi.fn(async (_model: ForecastModelId, own: ForecastManifest) => own);
    const opener = harness({}, { fetchManifest: () => answer.promise, withBorrowedBundles });
    const result = opener.openRun(false);
    opener.runs.begin();
    answer.resolve(LIVE_ANSWER);
    await expect(result).rejects.toBeInstanceOf(Superseded);
    expect(opener.page.manifest).toBeNull();
    expect(withBorrowedBundles).not.toHaveBeenCalled();
  });

  it("drops the borrowed bundles when a newer open came first", async () => {
    const borrowed = deferred<ForecastManifest>();
    const opener = harness({}, { withBorrowedBundles: () => borrowed.promise });
    const result = opener.openRun(false);
    await flush();
    opener.runs.begin();
    borrowed.resolve(LIVE);
    await expect(result).rejects.toBeInstanceOf(Superseded);
    expect(opener.page.manifestUrl).toBeNull();
    expect(opener.page.manifest).toBeNull();
  });

  it("opens on the dataset's default unless the visitor chose a field", async () => {
    const fallback = modelDefaultVariable("gfs", "prate");
    const fresh = harness({ composition: { fill: "tmp2m", lines: null } });
    await fresh.openRun(false);
    expect(fresh.composition()).toEqual(compositionForPrimary(fallback, null));
    expect(fresh.page.selectedVariableId).toBe(fallback);

    // A choice is kept, and only resolved against what the run ships.
    const chosen = harness({ chosen: true, composition: { fill: "tmp2m", lines: "hgt850" } });
    await chosen.openRun(false);
    expect(chosen.composition()).toEqual({ fill: "tmp2m", lines: null });
    expect(chosen.page.selectedVariableId).toBe("tmp2m");
  });

  it("stamps the run on a forecast alone", async () => {
    const forecast = harness();
    await forecast.openRun(false);
    expect(forecast.deps.stampField).toHaveBeenCalledWith(formatStamp(RUN_TIME, "UTC"));

    const observations = harness({ observations: true });
    await observations.openRun(false);
    expect(observations.deps.stampField).not.toHaveBeenCalled();

    // A record of days or of years is stamped with its span, by syncTimeline.
    const record = harness({ record: true });
    await record.openRun(false);
    expect(record.deps.stampField).not.toHaveBeenCalled();
  });
});

describe("openRun on a pinned cycle", () => {
  it("opens the pinned cycle beside the live one, which the poll keeps comparing", async () => {
    const opener = harness({ run: "2026113018" });
    await expect(opener.openRun(false)).resolves.toBe(PINNED);
    expect(opener.deps.fetchPinnedRun).toHaveBeenCalledWith(expect.any(String), "gfs", "2026113018");
    expect(opener.deps.withBorrowedBundles).toHaveBeenCalledWith("gfs", PINNED, "2026113018");
    expect(opener.page.currentRun).toBe("2026113018");
    expect(opener.page.manifestUrl).toBe(PINNED_ANSWER.manifestUrl);
    expect(opener.page.currentManifestCrc).toBe("00c0ffee");
    expect(opener.page.requestedRun).toBe("2026113018");
  });

  it("drops a pin on the live cycle", async () => {
    const opener = harness({ run: "2026120100" });
    await expect(opener.openRun(false)).resolves.toBe(LIVE);
    expect(opener.deps.fetchPinnedRun).not.toHaveBeenCalled();
    expect(opener.page.requestedRun).toBeNull();
  });

  it("opens the live cycle, and says so, where the pinned one is gone", async () => {
    const opener = harness(
      { run: "2026113012" },
      { fetchPinnedRun: vi.fn(async () => Promise.reject(new Error("404"))) },
    );
    await expect(opener.openRun(false)).resolves.toBe(LIVE);
    expect(opener.page.currentRun).toBe("2026120100");
    expect(opener.page.requestedRun).toBeNull();
    expect(opener.deps.pinnedRunDropped).toHaveBeenCalledWith("2026113012", "2026120100");
  });
});

describe("openRun on a showcase case", () => {
  it("writes the case and takes its default layer and volume on the first entry alone", async () => {
    const cases = [
      showcase({
        parts: [
          { case: "heat", label: {} },
          { case: "heat-2", label: {} },
        ],
      }),
      showcase({ id: "heat-2" }),
    ];
    const found = cases[0];
    const opener = harness({ caseId: "heat" }, { fetchCatalog: async () => ({ cases }) });
    await opener.openRun(true);
    expect(opener.page.activeCase).toBe(found);
    expect(opener.page.activeCaseParts).not.toBeNull();
    expect(opener.page.activeCaseParts).toEqual(caseParts(cases, "heat"));
    expect(opener.page.selectedModelId).toBe("ecmwf");
    expect(opener.page.currentRun).toBe("2026080100");
    expect(opener.page.manifestUrl).toBe(CASE_ANSWER.manifestUrl);
    expect(opener.compositions[0]).toEqual({ fill: "tmp2m", lines: null });
    expect(opener.page.selectedVariableId).toBe("tmp2m");
    expect(opener.deps.applyCaseVolume).toHaveBeenCalledTimes(1);
    expect(opener.deps.applyCaseCamera).toHaveBeenCalledWith(found, true);

    // The visitor moves on; entering the case again keeps their field.
    opener.deps.setComposition({ fill: "prate", lines: null });
    opener.compositions.length = 0;
    await opener.openRun(false);
    expect(opener.compositions.some((item) => item.fill === "tmp2m")).toBe(false);
    expect(opener.composition()).toEqual({ fill: "prate", lines: null });
    expect(opener.page.selectedVariableId).toBe("prate");
    expect(opener.deps.applyCaseVolume).toHaveBeenCalledTimes(1);
  });

  it("keeps the field a link named", async () => {
    const opener = harness({ caseId: "heat", fieldRequested: true });
    await opener.openRun(false);
    expect(opener.compositions.some((item) => item.fill === "tmp2m")).toBe(false);
    expect(opener.page.selectedVariableId).toBe("prate");
  });

  it("throws, naming the id, for a case the catalog lacks", async () => {
    const opener = harness({ caseId: "gone" });
    await expect(opener.openRun(false)).rejects.toThrow(/gone/);
    expect(opener.page.activeCase).toBeNull();
  });

  it("drops a catalog that lands after a newer open", async () => {
    const catalog = deferred<{ cases: ShowcaseCase[] }>();
    const opener = harness({ caseId: "heat" }, { fetchCatalog: () => catalog.promise });
    const result = opener.openRun(true);
    opener.runs.begin();
    catalog.resolve({ cases: [showcase()] });
    await expect(result).rejects.toBeInstanceOf(Superseded);
    expect(opener.page.activeCase).toBeNull();
    expect(opener.deps.applyCaseCamera).not.toHaveBeenCalled();
  });

  it("drops a case manifest that lands after a newer open", async () => {
    const loaded = deferred<CaseAnswer>();
    const opener = harness({ caseId: "heat" }, { fetchCaseManifest: () => loaded.promise });
    const result = opener.openRun(false);
    await flush();
    expect(opener.page.activeCase).not.toBeNull();
    opener.runs.begin();
    loaded.resolve(CASE_ANSWER);
    await expect(result).rejects.toBeInstanceOf(Superseded);
    expect(opener.page.manifest).toBeNull();
    expect(opener.page.manifestUrl).toBeNull();
  });

  it("puts up the case's imagery on the first entry unless the link named one", async () => {
    const fetchCatalog = async () => ({ cases: [showcase({ imagery: { layer: "truecolor" } })] });

    // A case without a picture drops whatever was up.
    const plain = harness({ caseId: "heat" });
    plain.view.imagery = "truecolor";
    await plain.openRun(false);
    expect(plain.view.imagery).toBeNull();

    const first = harness({ caseId: "heat" }, { fetchCatalog });
    await first.openRun(false);
    expect(first.view.imagery).toBe("truecolor");
    // The visitor takes it down; entering again keeps that.
    first.view.imagery = null;
    await first.openRun(false);
    expect(first.view.imagery).toBeNull();

    const linkedImagery = harness({ caseId: "heat", imageryFromUrl: true }, { fetchCatalog });
    linkedImagery.view.imagery = "firecolor";
    await linkedImagery.openRun(false);
    expect(linkedImagery.view.imagery).toBe("firecolor");

    const linkedField = harness({ caseId: "heat", fieldRequested: true }, { fetchCatalog });
    await linkedField.openRun(false);
    expect(linkedField.view.imagery).toBeNull();
  });
});

describe("openRun on a mosaic", () => {
  it("opens on the member mosaicPrimaryId names", async () => {
    const lead = member("meteosat", "aaaa0002");
    const members = [member("himawari", "aaaa0001"), lead];
    const opener = harness(
      { model: "geo" },
      { openMosaicMembers: async () => members, mosaicPrimaryId: () => "meteosat" },
    );
    await expect(opener.openRun(true)).resolves.toBe(lead.manifest);
    expect(opener.page.mosaic).toEqual({ members, primary: "meteosat" });
    expect(opener.page.manifest).toBe(lead.manifest);
    expect(opener.page.manifestUrl).toBe(lead.manifestUrl);
    expect(opener.page.currentRun).toBe("meteosat-run");
    expect(opener.page.currentManifestCrc).toBe("aaaa0002");
    expect(opener.deps.frameModelRegion).toHaveBeenCalledTimes(1);
    expect(opener.deps.applyMosaicBands).toHaveBeenCalledTimes(1);
  });

  it("throws when no member answers", async () => {
    const opener = harness({ model: "geo" }, { openMosaicMembers: async () => [] });
    await expect(opener.openRun(false)).rejects.toThrow();
    expect(opener.page.mosaic).toBeNull();
  });

  it("drops members that land after a newer open", async () => {
    const answer = deferred<MosaicMember[]>();
    const opener = harness({ model: "geo" }, { openMosaicMembers: () => answer.promise });
    const result = opener.openRun(false);
    opener.runs.begin();
    answer.resolve([member("himawari", "aaaa0001")]);
    await expect(result).rejects.toBeInstanceOf(Superseded);
    expect(opener.page.mosaic).toBeNull();
    expect(opener.page.manifest).toBeNull();
  });
});

describe("openRun's close", () => {
  function button(group: string): HTMLButtonElement {
    const element = document.createElement("button");
    element.dataset.group = group;
    return element;
  }

  it("names the resolved primary, sets the pressure switch and syncs the tiles", async () => {
    const flat = manifest("prate", "tmp2m");
    const pressure = button("pressure");
    const other = button("temperature");
    const opener = harness(
      { chosen: true, composition: { fill: "dpt2m", lines: "hgt850" }, buttons: [pressure, other] },
      { withBorrowedBundles: async () => flat },
    );
    await expect(opener.openRun(false)).resolves.toBe(flat);
    // Neither slot ships, so the dataset's first core bundle (or the
    // default) takes the primary slot.
    const fallback = compositionForPrimary(FORECAST_MODELS.gfs.coreBundles?.[0] ?? "prate", null);
    expect(opener.composition()).toEqual(fallback);
    expect(opener.page.selectedVariableId).toBe(compositionPrimary(fallback, "prate"));
    expect(pressure.hidden).toBe(true);
    expect(other.hidden).toBe(false);
    expect(opener.deps.syncFieldTiles).toHaveBeenCalledWith(flat);
    expect(opener.deps.syncDerivedTiles).toHaveBeenCalledWith(flat);

    // A run with a surface to chart shows it.
    expect(PRESSURE_BUNDLE_IDS).toContain("hgt500");
    const charts = button("pressure");
    charts.hidden = true;
    const charted = harness({ buttons: [charts] });
    await charted.openRun(false);
    expect(charts.hidden).toBe(false);
  });
});
