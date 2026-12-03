import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageState } from "../../web/src/app/pagestate";
import { createPrimarySwitch, type PrimarySwitchDeps } from "../../web/src/app/primaryswitch";
import { createRunLifetime, type RunEnd, type Scope, Superseded } from "../../web/src/app/scope";
import type { VariableSession } from "../../web/src/app/session";
import { StoreRejectedError } from "../../web/src/app/sessions";
import { type ForecastManifest, ManifestRejectedError, type VariantDescriptor } from "../../web/src/data/manifest";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Let every pending continuation run. */
async function flush(): Promise<void> {
  for (let step = 0; step < 20; step += 1) await Promise.resolve();
}

function session(id: string, width = 1440, extra: Partial<VariableSession> = {}): VariableSession {
  return { id, variant: { width } as VariantDescriptor, ...extra } as unknown as VariableSession;
}

const MANIFEST = {
  bundles: [
    { variable: "t2m", variants: [{ width: 1440 }, { width: 720 }] },
    { variable: "wind", variants: [{ width: 1440 }] },
  ],
} as unknown as ForecastManifest;

const abort = () => new DOMException("aborted", "AbortError");

type Page = PrimarySwitchDeps["page"];

interface Load {
  id: string;
  sequence: number;
  options: unknown;
  answer: Deferred<VariableSession>;
}

/** A switch over spies: every `sessionRegistry.load` waits on a deferred the
 * test settles, and `log` records the calls whose order matters. */
function harness({ linkedTime = null as number | null, frames = 10, imagery = false, storageThrows = false } = {}) {
  // The open counter rides on the page, where the run lifetime keeps it.
  const page: Page & { initializeSequence: number } = {
    initializeSequence: 0,
    resume: null,
    ready: false,
    switching: false,
    playing: false,
    manifest: null,
    currentManifestCrc: null,
    layersAdded: true,
    activeSession: null,
    activeCase: null,
    selectedVariableId: "t2m",
    generation: 0,
  };
  const log: string[] = [];
  const loads: Load[] = [];
  const resident = new Map<string, VariableSession>();
  const drawable = new Map<string, VariableSession>();
  const storage = new Map<string, string>();
  let reducedMotion = false;
  let openRun: (sequence: number) => Promise<ForecastManifest> = async () => {
    page.manifest = MANIFEST;
    return MANIFEST;
  };

  const spies = {
    load: vi.fn((id: string, run: Scope<RunEnd>, _role?: unknown, _member?: unknown, options?: unknown) => {
      const answer = deferred<VariableSession>();
      loads.push({ id, sequence: run.sequence, options, answer });
      return answer.promise;
    }),
    loading: vi.fn((_id: string) => false),
    showError: vi.fn((message: string) => log.push(`error ${message}`)),
    hideError: vi.fn(() => log.push("hideError")),
    markLoading: vi.fn((count: number) => log.push(`loading ${count}`)),
    markReady: vi.fn((count: number) => log.push(`ready ${count}`)),
    setVariableButtonsDisabled: vi.fn((disabled: boolean) => log.push(`buttons ${disabled ? "off" : "on"}`)),
    setTransportEnabled: vi.fn((enabled: boolean) => log.push(`transport ${enabled ? "on" : "off"}`)),
    teardown: vi.fn((hold: boolean) => log.push(`teardown ${hold}`)),
    runOpening: vi.fn(),
    openImagery: vi.fn(),
    openRun: vi.fn((run: Scope<RunEnd>, _frame: boolean) => openRun(run.sequence)),
    showPoster: vi.fn(async (_id: string, _run: Scope<RunEnd>) => {}),
    ensureLayers: vi.fn(),
    commit: vi.fn((next: VariableSession) => {
      page.activeSession = next;
      log.push(`commit ${next.id} ready=${page.ready}`);
    }),
    afterOpen: vi.fn(),
    runFailed: vi.fn(() => log.push("runFailed")),
    disposeSession: vi.fn((gone: VariableSession) => log.push(`dispose ${gone.id}@${gone.variant?.width}`)),
    wantedTier: vi.fn(
      (_session: VariableSession, _descriptor: unknown): VariantDescriptor | null =>
        ({ width: 720 }) as VariantDescriptor,
    ),
    selectFrame: vi.fn((index: number) => log.push(`select ${index} generation=${page.generation}`)),
    syncUrl: vi.fn(),
    setLoopExportEnabled: vi.fn(),
    stopPlayback: vi.fn(() => {
      page.playing = false;
      log.push("stop");
    }),
    startPlayback: vi.fn(() => {
      page.playing = true;
      log.push("play");
    }),
    markChosen: vi.fn(),
    reload: vi.fn(),
  };

  // What every run leaves behind, as the page registers it.
  const runs = createRunLifetime(page);
  runs.onEachEnd(({ hold }) => spies.teardown(hold));

  const deps: PrimarySwitchDeps = {
    page,
    sessionRegistry: {
      load: spies.load,
      loading: spies.loading,
      resident: (id: string) => resident.get(id),
      drawable: (id: string) => drawable.get(id),
    } as unknown as PrimarySwitchDeps["sessionRegistry"],
    loadStatus: {
      showError: spies.showError,
      hideError: spies.hideError,
      markLoading: spies.markLoading,
      markReady: spies.markReady,
      setVariableButtonsDisabled: spies.setVariableButtonsDisabled,
      setTransportEnabled: spies.setTransportEnabled,
    },
    linkedTime,
    initialFrameCount: 161,
    runs,
    runOpening: spies.runOpening,
    imageryMode: () => imagery,
    openImagery: spies.openImagery,
    openRun: spies.openRun,
    showPoster: spies.showPoster,
    ensureLayers: spies.ensureLayers,
    commit: spies.commit,
    afterOpen: spies.afterOpen,
    runFailed: spies.runFailed,
    disposeSession: spies.disposeSession,
    wantedTier: spies.wantedTier,
    frameCount: () => frames,
    nearestFrameIndexForValidTime: (validTime: number) => Math.round(validTime),
    isStaticAxis: () => false,
    selectFrame: spies.selectFrame,
    syncUrl: spies.syncUrl,
    setLoopExportEnabled: spies.setLoopExportEnabled,
    stopPlayback: spies.stopPlayback,
    startPlayback: spies.startPlayback,
    reducedMotion: () => reducedMotion,
    markChosen: spies.markChosen,
    storage: () => {
      if (storageThrows) throw new DOMException("denied", "SecurityError");
      return {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => void storage.set(key, value),
      };
    },
    reload: spies.reload,
  };

  return {
    page,
    log,
    loads,
    resident,
    drawable,
    spies,
    primary: createPrimarySwitch(deps),
    setReducedMotion(on: boolean) {
      reducedMotion = on;
    },
    setOpenRun(next: (sequence: number) => Promise<ForecastManifest>) {
      openRun = next;
    },
  };
}

/** A harness with a run open on `t2m` at the full tier. */
async function opened(options?: Parameters<typeof harness>[0]) {
  const h = harness(options);
  const done = h.primary.initialize();
  await flush();
  h.loads[0]!.answer.resolve(session("t2m"));
  await done;
  h.log.length = 0;
  for (const spy of Object.values(h.spies)) spy.mockClear();
  h.loads.length = 0;
  return h;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("initialize", () => {
  it("drops an open overtaken by a newer one, and the resume goes to the newer one alone", async () => {
    const h = harness();
    const a = h.primary.initialize();
    await flush();
    h.page.resume = { validTime: 4, atEnd: false, playing: false };
    const b = h.primary.initialize();
    // Taken before the first await.
    expect(h.page.resume).toBeNull();
    await flush();
    expect(h.loads.map((load) => load.sequence)).toEqual([1, 2]);

    h.loads[0]!.answer.resolve(session("t2m"));
    await a;
    expect(h.spies.commit).not.toHaveBeenCalled();
    expect(h.spies.showError).not.toHaveBeenCalled();
    expect(h.spies.setVariableButtonsDisabled).not.toHaveBeenCalledWith(false);
    expect(h.page.ready).toBe(false);

    h.loads[1]!.answer.resolve(session("t2m"));
    await b;
    expect(h.spies.commit).toHaveBeenCalledTimes(1);
    expect(h.spies.selectFrame).toHaveBeenCalledWith(4);
    expect(h.spies.startPlayback).not.toHaveBeenCalled();

    // A third open finds no resume left.
    h.spies.selectFrame.mockClear();
    const c = h.primary.initialize();
    await flush();
    h.loads[2]!.answer.resolve(session("t2m"));
    await c;
    expect(h.spies.selectFrame).not.toHaveBeenCalled();
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(1);
  });

  it("ignores an overtaken open's abort", async () => {
    const h = harness();
    const a = h.primary.initialize();
    await flush();
    const b = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.reject(abort());
    await a;
    expect(h.spies.showError).not.toHaveBeenCalled();
    expect(h.spies.runFailed).not.toHaveBeenCalled();
    h.loads[1]!.answer.resolve(session("t2m"));
    await b;
    expect(h.spies.commit).toHaveBeenCalledTimes(1);
  });

  it("ignores a current open's abort", async () => {
    const h = harness();
    const a = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.reject(abort());
    await a;
    expect(h.spies.showError).not.toHaveBeenCalled();
  });

  it("loads nothing, quietly, when finding the run was overtaken", async () => {
    const h = harness();
    h.setOpenRun(async () => {
      throw new Superseded();
    });
    await h.primary.initialize();
    expect(h.spies.load).not.toHaveBeenCalled();
    expect(h.spies.showPoster).not.toHaveBeenCalled();
    expect(h.spies.showError).not.toHaveBeenCalled();
    expect(h.spies.runFailed).not.toHaveBeenCalled();
  });

  it("marks the page ready before the commit, and enables the transport before playing", async () => {
    const h = harness();
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await done;
    expect(h.log).toEqual([
      "stop",
      "teardown false",
      "hideError",
      "loading 161",
      "commit t2m ready=true",
      "ready 10",
      "transport on",
      "buttons on",
      "play",
    ]);
  });

  it("shows a failed open's error and leaves no switch running", async () => {
    const h = harness();
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.reject(new Error("boom"));
    await done;
    expect(h.log.slice(-2)).toEqual(["runFailed", "error boom"]);
    expect(h.page.switching).toBe(false);
    expect(h.page.ready).toBe(false);
  });
});

describe("initialize, more", () => {
  it("drops a run whose answer arrives after a newer open began", async () => {
    const h = harness();
    const answers: Deferred<ForecastManifest>[] = [];
    h.setOpenRun(() => {
      const answer = deferred<ForecastManifest>();
      answers.push(answer);
      return answer.promise;
    });
    void h.primary.initialize();
    void h.primary.initialize();
    h.page.manifest = MANIFEST;
    answers[0]!.resolve(MANIFEST);
    await flush();
    expect(h.spies.showPoster).not.toHaveBeenCalled();
    expect(h.loads).toHaveLength(0);
    answers[1]!.resolve(MANIFEST);
    await flush();
    expect(h.loads.map((load) => load.sequence)).toEqual([2]);
  });

  it("opens imagery without reading a run or a bundle", async () => {
    const h = harness({ imagery: true });
    await h.primary.initialize();
    expect(h.spies.openImagery).toHaveBeenCalledTimes(1);
    expect(h.spies.openRun).not.toHaveBeenCalled();
    expect(h.loads).toHaveLength(0);
  });
});

describe("a shell older than the data", () => {
  it("reloads once per refused manifest, then shows the error", async () => {
    const h = harness();
    h.setOpenRun(async () => {
      throw new ManifestRejectedError("schema 9", "abc");
    });
    await h.primary.initialize();
    expect(h.spies.reload).toHaveBeenCalledTimes(1);
    expect(h.spies.showError).not.toHaveBeenCalled();

    await h.primary.initialize();
    expect(h.spies.reload).toHaveBeenCalledTimes(1);
    expect(h.spies.showError).toHaveBeenCalledWith("schema 9");

    h.setOpenRun(async () => {
      throw new ManifestRejectedError("schema 10", "def");
    });
    await h.primary.initialize();
    expect(h.spies.reload).toHaveBeenCalledTimes(2);
  });

  it("reloads for a refused store under the live manifest's crc", async () => {
    const h = harness();
    h.setOpenRun(async () => {
      h.page.manifest = MANIFEST;
      h.page.currentManifestCrc = "abc";
      return MANIFEST;
    });
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.reject(new StoreRejectedError("store"));
    await done;
    expect(h.spies.reload).toHaveBeenCalledTimes(1);
    expect(h.spies.showError).not.toHaveBeenCalled();
  });
});

describe("a shell older than the data, without storage", () => {
  it("shows the error when the tab cannot remember a reload", async () => {
    const h = harness({ storageThrows: true });
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.reject(new ManifestRejectedError("newer schema", "abcd1234"));
    await done;
    expect(h.spies.reload).not.toHaveBeenCalled();
    expect(h.spies.showError).toHaveBeenCalledTimes(1);
  });
});

describe("resume placement", () => {
  it("puts the playhead at the new end for a viewer who was at the old one", async () => {
    const h = harness();
    h.page.resume = { validTime: 2, atEnd: true, playing: true };
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await done;
    // The generation moves before the frame is asked for.
    expect(h.log).toContain("select 9 generation=1");
    expect(h.log.indexOf("transport on")).toBeLessThan(h.log.indexOf("play"));
  });

  it("does not play a resume that was paused", async () => {
    const h = harness();
    h.page.resume = { validTime: 2, atEnd: false, playing: false };
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await done;
    expect(h.spies.selectFrame).toHaveBeenCalledWith(2);
    expect(h.spies.startPlayback).not.toHaveBeenCalled();
  });

  it("holds the picture through the open when the resume says so", async () => {
    const h = harness();
    h.page.resume = { validTime: 2, atEnd: false, playing: true, hold: true };
    void h.primary.initialize();
    expect(h.spies.teardown).toHaveBeenCalledWith(true);
  });

  it("holds a linked time once and does not play over it", async () => {
    const h = harness({ linkedTime: 3 });
    const first = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await first;
    expect(h.log).toContain("select 3 generation=1");
    expect(h.spies.startPlayback).not.toHaveBeenCalled();

    h.spies.selectFrame.mockClear();
    const second = h.primary.initialize();
    await flush();
    h.loads[1]!.answer.resolve(session("t2m"));
    await second;
    expect(h.spies.selectFrame).not.toHaveBeenCalled();
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(1);
  });

  it("drops a linked time on a case", async () => {
    const h = harness({ linkedTime: 3 });
    h.page.activeCase = { id: "case" } as unknown as PageState["activeCase"];
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await done;
    expect(h.spies.selectFrame).not.toHaveBeenCalled();
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(1);
  });

  it("gives way to a linked time only without a resume", async () => {
    const h = harness({ linkedTime: 3 });
    h.page.resume = { validTime: 6, atEnd: false, playing: true };
    const done = h.primary.initialize();
    await flush();
    h.loads[0]!.answer.resolve(session("t2m"));
    await done;
    expect(h.spies.selectFrame.mock.calls).toEqual([[6]]);
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(1);
  });
});

describe("activateVariable", () => {
  it("commits a drawable resident session at once, without the loading state", async () => {
    const h = await opened();
    h.drawable.set("wind", session("wind"));
    const done = h.primary.activateVariable("wind");
    expect(h.spies.commit).toHaveBeenCalledWith(h.drawable.get("wind"));
    expect(h.spies.markLoading).not.toHaveBeenCalled();
    expect(h.spies.load).not.toHaveBeenCalled();
    expect(h.page.switching).toBe(false);
    expect(h.spies.markChosen).toHaveBeenCalledTimes(1);
    await done;
  });

  it("opens through load when no drawable session stands under the id", async () => {
    const h = await opened();
    h.resident.set("wind", session("wind", 1440, { seriesStore: true }));
    const done = h.primary.activateVariable("wind");
    expect(h.spies.load).toHaveBeenCalledTimes(1);
    expect(h.spies.markLoading).toHaveBeenCalledWith(10);
    expect(h.page.switching).toBe(true);
    expect(h.page.selectedVariableId).toBe("wind");
    h.loads[0]!.answer.resolve(session("wind"));
    await done;
    expect(h.spies.commit).toHaveBeenCalledTimes(1);
    expect(h.page.switching).toBe(false);
    expect(h.spies.setVariableButtonsDisabled).toHaveBeenLastCalledWith(false);
  });

  it("shows a failed switch's error and unlocks the switches", async () => {
    const h = await opened();
    const done = h.primary.activateVariable("wind");
    h.loads[0]!.answer.reject(new Error("no wind"));
    await done;
    expect(h.spies.showError).toHaveBeenCalledWith("no wind");
    expect(h.page.switching).toBe(false);
    expect(h.spies.setVariableButtonsDisabled).toHaveBeenLastCalledWith(false);
  });

  it("leaves the switches to the newer open that overtook it", async () => {
    const h = await opened();
    const done = h.primary.activateVariable("wind");
    expect(h.page.switching).toBe(true);
    const open = h.primary.initialize();
    // The open clears the flag while the switch still waits.
    expect(h.page.switching).toBe(false);
    h.loads[0]!.answer.reject(new Error("late"));
    await done;
    expect(h.spies.showError).not.toHaveBeenCalled();
    expect(h.spies.setVariableButtonsDisabled).not.toHaveBeenCalledWith(false);
    await flush();
    h.loads[1]!.answer.resolve(session("t2m"));
    await open;
  });

  it("leaves the lock of a switch begun after a newer open to that switch", async () => {
    const h = await opened();
    const overtaken = h.primary.activateVariable("wind");
    const open = h.primary.initialize();
    await flush();
    h.loads[1]!.answer.resolve(session("t2m"));
    await open;
    expect(h.page.ready).toBe(true);
    h.spies.setVariableButtonsDisabled.mockClear();

    const current = h.primary.activateVariable("wind");
    expect(h.page.switching).toBe(true);
    // The overtaken switch's load ends only now: it must not unlock the
    // switch that holds the lock.
    h.loads[0]!.answer.reject(abort());
    await overtaken;
    expect(h.page.switching).toBe(true);
    expect(h.spies.setVariableButtonsDisabled).not.toHaveBeenCalledWith(false);
    // So the rail still refuses another switch meanwhile.
    await h.primary.activateVariable("prate");
    expect(h.loads).toHaveLength(3);

    h.loads[2]!.answer.resolve(session("wind"));
    await current;
    expect(h.page.switching).toBe(false);
    expect(h.spies.setVariableButtonsDisabled).toHaveBeenLastCalledWith(false);
    expect(h.page.activeSession?.id).toBe("wind");
  });

  it("does not unlock the switches on a page that is not ready", async () => {
    const h = await opened();
    h.page.ready = false;
    const done = h.primary.activateVariable("wind");
    h.loads[0]!.answer.resolve(session("wind"));
    await done;
    expect(h.spies.setVariableButtonsDisabled).not.toHaveBeenCalledWith(false);
  });

  it("refuses a switch while another runs", async () => {
    const h = await opened();
    h.page.switching = true;
    await h.primary.activateVariable("wind");
    expect(h.spies.load).not.toHaveBeenCalled();
    expect(h.spies.markChosen).toHaveBeenCalledTimes(1);
  });

  it.each([
    { playing: true, reduced: false, plays: true },
    { playing: true, reduced: true, plays: false },
    { playing: false, reduced: false, plays: false },
  ])("resumes playback after a switch: playing=$playing reduced=$reduced", async ({ playing, reduced, plays }) => {
    const h = await opened();
    h.page.playing = playing;
    h.setReducedMotion(reduced);
    const done = h.primary.activateVariable("wind");
    h.loads[0]!.answer.resolve(session("wind"));
    await done;
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(plays ? 1 : 0);
  });
});

describe("retier", () => {
  it("coalesces requests made while one runs into a single re-run", async () => {
    vi.useFakeTimers();
    const h = await opened();
    const original = h.page.activeSession!;
    const first = h.primary.retierPrimary();
    expect(h.loads).toHaveLength(1);
    expect(h.loads[0]!.options).toEqual({ replace: true, tier: { width: 720 } });
    await h.primary.retierPrimary();
    await h.primary.retierPrimary();
    expect(h.loads).toHaveLength(1);

    const replacement = session("t2m", 720);
    h.resident.set("t2m", replacement);
    h.loads[0]!.answer.resolve(replacement);
    await first;
    expect(h.spies.disposeSession).toHaveBeenCalledWith(original);
    expect(h.spies.commit).toHaveBeenCalledWith(replacement);
    expect(h.spies.wantedTier).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(400);
    await flush();
    // The one re-run finds the replacement at the rung wanted.
    expect(h.spies.wantedTier).toHaveBeenCalledTimes(2);
    expect(h.loads).toHaveLength(1);
    vi.advanceTimersByTime(4000);
    await flush();
    expect(h.spies.wantedTier).toHaveBeenCalledTimes(2);
  });

  it("debounces a burst of camera rests into one weighing", async () => {
    vi.useFakeTimers();
    const h = await opened();
    h.primary.scheduleRetier();
    vi.advanceTimersByTime(300);
    h.primary.scheduleRetier();
    vi.advanceTimersByTime(300);
    expect(h.spies.wantedTier).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(h.spies.wantedTier).toHaveBeenCalledTimes(1);
  });

  it("is skipped during a switch", async () => {
    const h = await opened();
    h.page.switching = true;
    await h.primary.retierPrimary();
    expect(h.spies.wantedTier).not.toHaveBeenCalled();
    expect(h.spies.load).not.toHaveBeenCalled();
  });

  it("drops a replacement that lands after a newer open, keeping the old session", async () => {
    const h = await opened();
    const retier = h.primary.retierPrimary();
    void h.primary.initialize();
    const replacement = session("t2m", 720);
    h.resident.set("t2m", replacement);
    h.loads[0]!.answer.resolve(replacement);
    await retier;
    expect(h.spies.disposeSession).not.toHaveBeenCalled();
    expect(h.spies.commit).not.toHaveBeenCalled();
  });

  it("disposes the replaced session but does not commit when the primary moved on", async () => {
    const h = await opened();
    const original = h.page.activeSession!;
    const retier = h.primary.retierPrimary();
    h.page.activeSession = session("wind");
    const replacement = session("t2m", 720);
    h.resident.set("t2m", replacement);
    h.loads[0]!.answer.resolve(replacement);
    await retier;
    expect(h.spies.disposeSession).toHaveBeenCalledWith(original);
    expect(h.spies.commit).not.toHaveBeenCalled();
  });

  it("keeps the old session when the registry does not hold the replacement", async () => {
    const h = await opened();
    const retier = h.primary.retierPrimary();
    h.loads[0]!.answer.resolve(session("t2m", 720));
    await retier;
    expect(h.spies.disposeSession).not.toHaveBeenCalled();
    expect(h.spies.commit).toHaveBeenCalledTimes(1);
  });

  it.each([
    { playing: true, reduced: false, plays: true },
    { playing: true, reduced: true, plays: false },
    { playing: false, reduced: false, plays: false },
  ])("resumes playback after a retier: playing=$playing reduced=$reduced", async ({ playing, reduced, plays }) => {
    const h = await opened();
    h.page.playing = playing;
    h.setReducedMotion(reduced);
    const retier = h.primary.retierPrimary();
    h.loads[0]!.answer.resolve(session("t2m", 720));
    await retier;
    expect(h.spies.startPlayback).toHaveBeenCalledTimes(plays ? 1 : 0);
  });

  it.each([
    ["fails", (answer: Deferred<VariableSession>) => answer.reject(new Error("boom"))],
    ["is aborted", (answer: Deferred<VariableSession>) => answer.reject(abort())],
  ])("weighs again after a retier that %s", async (_name, settle) => {
    const h = await opened();
    const retier = h.primary.retierPrimary();
    settle(h.loads[0]!.answer);
    await retier;
    // Its load stays open: what counts is that it was asked for.
    void h.primary.retierPrimary();
    expect(h.loads).toHaveLength(2);
  });

  it("weighs again after a retier overtaken by a newer open", async () => {
    const h = await opened();
    const retier = h.primary.retierPrimary();
    const reopen = h.primary.initialize();
    h.loads[0]!.answer.resolve(session("t2m", 720));
    await retier;
    await flush();
    h.loads[1]!.answer.resolve(session("t2m"));
    await reopen;
    void h.primary.retierPrimary();
    expect(h.loads).toHaveLength(3);
  });

  it("does nothing when the view wants the rung it has", async () => {
    const h = await opened();
    h.spies.wantedTier.mockReturnValue({ width: 1440 } as VariantDescriptor);
    await h.primary.retierPrimary();
    expect(h.spies.load).not.toHaveBeenCalled();
  });
});
