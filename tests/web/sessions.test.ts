import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRunLifetime } from "../../web/src/app/scope";
import type { DecodeChannel, VariableSession } from "../../web/src/app/session";
import {
  artifactUrl,
  ChannelFailedError,
  channelHandshake,
  createSessionRegistry,
  HANDSHAKE_SILENCE_MS,
  memberSessionKey,
  type SessionRegistryDeps,
  sessionCoverage,
  sessionOffsetForLead,
  tierGlyph,
} from "../../web/src/app/sessions";
import type { BundleMetadata, ForecastManifest } from "../../web/src/data/manifest";
import { WHOLE_PLANE_COVERAGE } from "../../web/src/render/tiles";
import { globalGrid, registryEntries, registryVariable } from "./helpers";

const RUN_TIME = "2026-08-15T06:00:00Z";

/** A one-bundle run whose `tmp2m` ships only the container. */
function manifest(): ForecastManifest {
  return {
    runTime: RUN_TIME,
    bundles: [{ variable: "tmp2m", path: "tmp2m.xue", byteLength: 1000, crc32: "0000abcd" }],
  } as unknown as ForecastManifest;
}

function metadata(): BundleMetadata {
  const entry = registryEntries(["tmp2m"]).tmp2m!;
  return { ...globalGrid(), variables: [registryVariable("tmp2m", entry, entry.quality)] } as BundleMetadata;
}

/** The channel a fake `Worker` hands the registry; `terminate` is counted. */
class FakeWorker implements DecodeChannel {
  static spawned: FakeWorker[] = [];
  /** Every instance of the file, hub workers started by earlier cases among them. */
  static all: FakeWorker[] = [];
  terminated = 0;
  posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  constructor() {
    FakeWorker.spawned.push(this);
    FakeWorker.all.push(this);
  }
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  terminate(): void {
    this.terminated += 1;
  }
}

/** The deps with the page fields given beside the rest. */
type DepsOverrides = Partial<Omit<SessionRegistryDeps, "page">> &
  Partial<SessionRegistryDeps["page"]> & { initializeSequence?: number };

function deps({
  manifest: run = manifest(),
  manifestUrl = "https://example.test/gfs/2026081506/manifest.json",
  initializeSequence = 1,
  ...overrides
}: DepsOverrides = {}): SessionRegistryDeps & { bound: VariableSession[] } {
  const bound: VariableSession[] = [];
  // The open counter rides on the page, where a case moves it (or makes it a
  // getter) to stand for a newer open.
  const page = { manifest: run, manifestUrl, initializeSequence };
  return {
    page,
    runs: createRunLifetime(page),
    caseOpen: false,
    dataBackend: "zarr",
    pickTier: () => null,
    zarrPayloadBudgetBytes: () => 0,
    showError: () => {},
    status: () => {},
    downloadProgress: () => {},
    initializeChannel: async (channel) => ({ worker: channel, metadata: metadata(), tiles: null }),
    bindChannel: (session) => bound.push(session),
    bound,
    ...overrides,
  };
}

describe("session registry", () => {
  beforeEach(() => {
    FakeWorker.spawned = [];
    vi.stubGlobal("Worker", FakeWorker);
    // Every origin here serves ranges, so the container is streamed.
    // The range probe's answer: one byte, read through.
    vi.stubGlobal("fetch", async () => ({
      status: 206,
      body: { cancel: async () => {} },
      arrayBuffer: async () => new ArrayBuffer(1),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("folds concurrent opens of one bundle into one session", async () => {
    const page = deps();
    const registry = createSessionRegistry(page);
    const first = registry.load("tmp2m", 1);
    const second = registry.load("tmp2m", 1);
    expect(registry.loading("tmp2m")).toBe(true);
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(FakeWorker.spawned).toHaveLength(1);
    expect(page.bound).toEqual([a]);
    expect(registry.loading("tmp2m")).toBe(false);
    expect(registry.drawable("tmp2m")).toBe(a);
    // A resident session is handed back without opening anything.
    expect(await registry.load("tmp2m", 1)).toBe(a);
    expect(FakeWorker.spawned).toHaveLength(1);
  });

  it("opens a replacement beside a resident session with a key of its own", async () => {
    const registry = createSessionRegistry(deps());
    const old = await registry.load("tmp2m", 1);
    const replacement = await registry.load("tmp2m", 1, "primary", null, { replace: true });
    expect(replacement).not.toBe(old);
    expect(replacement.key).toBeGreaterThan(old.key);
    expect(replacement.streamKey).not.toBe(old.streamKey);
    expect(registry.drawable("tmp2m")).toBe(replacement);
  });

  it("draws no layer from a pin's series store session: a layer opens the map store in its place", async () => {
    const run = {
      runTime: RUN_TIME,
      bundles: [
        {
          variable: "tmp2m",
          zarr: { path: "tmp2m.zarr", byteLength: 1000, crc32: "0000abcd" },
          series: { path: "tmp2m.series.zarr", byteLength: 900, crc32: "0000beef" },
        },
      ],
    } as unknown as ForecastManifest;
    const opened: string[] = [];
    const registry = createSessionRegistry(
      deps({
        manifest: run,
        initializeChannel: async (channel, message) => {
          opened.push(String((message as { url: string }).url));
          return { worker: channel, metadata: metadata(), tiles: null };
        },
      }),
    );
    const pin = await registry.load("tmp2m", 1, "probe");
    expect(pin.seriesStore).toBe(true);
    expect(opened.at(-1)).toMatch(/tmp2m\.series\.zarr/);
    // Filed under the bundle id for the pin, and never handed to a layer.
    expect(registry.resident("tmp2m")).toBe(pin);
    expect(registry.drawable("tmp2m")).toBeUndefined();
    // Another of the pin's reads takes it as it is.
    expect(await registry.load("tmp2m", 1, "probe")).toBe(pin);
    const layer = await registry.load("tmp2m", 1, "primary");
    expect(layer).not.toBe(pin);
    expect(layer.seriesStore).toBeUndefined();
    expect(opened.at(-1)).toMatch(/tmp2m\.zarr/);
    expect(opened.at(-1)).not.toMatch(/series/);
    expect(registry.drawable("tmp2m")).toBe(layer);
    expect(registry.resident("tmp2m")).toBe(layer);
    // The series store's session is ended with its stream.
    expect(registry.noteStream({ type: "progress", variableKey: pin.streamKey, bytes: 10 })).toBeNull();
    // The map store's session then answers the pin too.
    expect(await registry.load("tmp2m", 1, "probe")).toBe(layer);
  });

  it("does not hand a layer the series store session a pin is still opening", async () => {
    const run = {
      runTime: RUN_TIME,
      bundles: [
        {
          variable: "tmp2m",
          zarr: { path: "tmp2m.zarr", byteLength: 1000, crc32: "0000abcd" },
          series: { path: "tmp2m.series.zarr", byteLength: 900, crc32: "0000beef" },
        },
      ],
    } as unknown as ForecastManifest;
    const registry = createSessionRegistry(deps({ manifest: run }));
    const pin = registry.load("tmp2m", 1, "probe");
    const layer = registry.load("tmp2m", 1, "primary");
    const [pinSession, layerSession] = await Promise.all([pin, layer]);
    expect(pinSession.seriesStore).toBe(true);
    expect(layerSession).not.toBe(pinSession);
    expect(layerSession.seriesStore).toBeUndefined();
    expect(registry.drawable("tmp2m")).toBe(layerSession);
  });

  it("credits progress that raced registration to the session once it registers", async () => {
    const registry = createSessionRegistry(
      deps({
        initializeChannel: async (channel) => {
          // The stream key the session will carry: the bundle id and key 1.
          expect(registry.noteStream({ type: "progress", variableKey: "tmp2m#1", bytes: 400 })).toBeNull();
          expect(registry.noteStream({ type: "resident", variableKey: "tmp2m#1", scope: "viewport" })).toBeNull();
          return { worker: channel, metadata: metadata(), tiles: null };
        },
      }),
    );
    const session = await registry.load("tmp2m", 1);
    expect(session.streamKey).toBe("tmp2m#1");
    expect(session.bytes).toBe(400);
    expect(session.resident).toBe(true);
    expect(session.residentScope).toBe("viewport");
    expect(registry.noteStream({ type: "progress", variableKey: "tmp2m#1", bytes: 5000 })).toBe(session);
    expect(session.bytes).toBe(1000);
  });

  it("stops routing a released session's stream and terminates its channel", async () => {
    const registry = createSessionRegistry(deps());
    const session = await registry.load("tmp2m", 1);
    registry.release(session);
    expect(FakeWorker.spawned[0]!.terminated).toBe(1);
    expect(registry.noteStream({ type: "progress", variableKey: session.streamKey, bytes: 10 })).toBeNull();
  });

  it("files a member's session under the member and ends it with the member", async () => {
    const registry = createSessionRegistry(deps({ manifest: null, manifestUrl: null }));
    const member = {
      id: "himawari",
      manifest: manifest(),
      manifestUrl: "https://example.test/himawari/manifest.json",
    } as const;
    const session = await registry.load("tmp2m", 1, "overlay", member as never);
    expect(session.streamKey).toBe(`${memberSessionKey("himawari" as never, "tmp2m")}#1`);
    expect(registry.member("himawari" as never, "tmp2m")).toBe(session);
    expect(registry.resident("tmp2m")).toBeUndefined();
    registry.endMembers("himawari" as never);
    expect(registry.member("himawari" as never, "tmp2m")).toBeUndefined();
    expect(FakeWorker.spawned[0]!.terminated).toBe(1);
  });

  it("abandons an open the page has moved past", async () => {
    let sequence = 1;
    const registryDeps = deps({
      initializeChannel: async (channel) => {
        sequence = 2;
        return { worker: channel, metadata: metadata(), tiles: null };
      },
    });
    Object.defineProperty(registryDeps.page, "initializeSequence", { get: () => sequence });
    const registry = createSessionRegistry(registryDeps);
    await expect(registry.load("tmp2m", 1)).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeWorker.spawned[0]!.terminated).toBe(1);
    expect(registry.resident("tmp2m")).toBeUndefined();
    expect(registry.loading("tmp2m")).toBe(false);
  });

  it("keeps the next run's open when an open the run outlived settles", async () => {
    let sequence = 1;
    let manifestUrl = "https://example.test/overtaken/manifest.json";
    // The range probe's answers are remembered by URL across the file, so
    // the left run's store gets a URL no other case probes, and its answer
    // waits for the case.
    let answerProbe!: () => void;
    const probeAnswered = new Promise<void>((resolve) => (answerProbe = resolve));
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/overtaken/")) await probeAnswered;
      return { status: 206, body: { cancel: async () => {} }, arrayBuffer: async () => new ArrayBuffer(1) };
    });
    let openChannel!: () => void;
    const channelOpened = new Promise<void>((resolve) => (openChannel = resolve));
    const registryDeps = deps({
      initializeChannel: async (channel) => {
        await channelOpened;
        return { worker: channel, metadata: metadata(), tiles: null };
      },
    });
    Object.defineProperty(registryDeps.page, "initializeSequence", { get: () => sequence });
    Object.defineProperty(registryDeps.page, "manifestUrl", { get: () => manifestUrl });
    const registry = createSessionRegistry(registryDeps);
    // The left run's open waits on its range probe, which `endRun` does not abort.
    const left = registry.load("tmp2m", 1);
    left.catch(() => {});
    registry.endRun();
    sequence = 2;
    manifestUrl = "https://example.test/next/manifest.json";
    // The next run's open of the same id is in its handshake.
    const next = registry.load("tmp2m", 2);
    answerProbe();
    await expect(left).rejects.toMatchObject({ name: "AbortError" });
    // The next run's open is still the one in flight: another caller joins it.
    expect(registry.loading("tmp2m")).toBe(true);
    const joined = registry.load("tmp2m", 2);
    openChannel();
    const [session, again] = await Promise.all([next, joined]);
    expect(again).toBe(session);
    expect(FakeWorker.spawned).toHaveLength(1);
    expect(registry.drawable("tmp2m")).toBe(session);
  });

  describe("handshake", () => {
    /** A registry whose handshake is the real one, on a sequence the case
     * moves; resolves the channel the handshake runs on once it starts. */
    function handshaking(run: ForecastManifest = manifest()) {
      let sequence = 1;
      const shown: string[] = [];
      let reached!: (channel: DecodeChannel) => void;
      const started = new Promise<DecodeChannel>((resolve) => (reached = resolve));
      const registryDeps = deps({
        manifest: run,
        showError: (message) => shown.push(message),
        initializeChannel: (channel, message, transfer, opened, signal) => {
          const handshake = channelHandshake(channel, message, transfer, {
            current: () => opened === sequence,
            stream: () => {},
            settle: () => {},
            signal,
          });
          reached(channel);
          return handshake;
        },
      });
      Object.defineProperty(registryDeps.page, "initializeSequence", { get: () => sequence });
      return {
        registry: createSessionRegistry(registryDeps),
        started,
        shown,
        moveOn: () => (sequence += 1),
      };
    }

    const send = (channel: DecodeChannel, data: unknown) => channel.onmessage?.({ data } as MessageEvent);

    it("posts the init message once booted and resolves on ready", async () => {
      const { registry, started } = handshaking();
      const loading = registry.load("tmp2m", 1);
      const channel = await started;
      send(channel, { type: "booted" });
      expect((channel as FakeWorker).posted).toHaveLength(1);
      send(channel, ready());
      const session = await loading;
      expect(session.worker).toBe(channel);
      expect(registry.drawable("tmp2m")).toBe(session);
    });

    describe("on a clock", () => {
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("fails a channel that stays silent, and ends it", async () => {
        const { registry, started, shown } = handshaking();
        const loading = registry.load("tmp2m", 1);
        const channel = (await started) as FakeWorker;
        vi.advanceTimersByTime(HANDSHAKE_SILENCE_MS - 1);
        expect(channel.terminated).toBe(0);
        vi.advanceTimersByTime(1);
        await expect(loading).rejects.toBeInstanceOf(ChannelFailedError);
        expect(channel.terminated).toBe(1);
        expect(registry.resident("tmp2m")).toBeUndefined();
        expect(registry.loading("tmp2m")).toBe(false);
        // The primary's opener reports it.
        expect(shown).toEqual([]);
      });

      it("restarts the clock on every message, so a slow open that keeps talking opens", async () => {
        const { registry, started } = handshaking();
        let failed = false;
        const loading = registry.load("tmp2m", 1);
        loading.catch(() => (failed = true));
        const channel = (await started) as FakeWorker;
        vi.advanceTimersByTime(HANDSHAKE_SILENCE_MS - 1);
        send(channel, { type: "booted" });
        vi.advanceTimersByTime(HANDSHAKE_SILENCE_MS - 1);
        send(channel, { type: "progress", variableKey: "tmp2m#1", bytes: 10 });
        vi.advanceTimersByTime(HANDSHAKE_SILENCE_MS - 1);
        send(channel, ready());
        const session = await loading;
        expect(failed).toBe(false);
        expect(session.worker).toBe(channel);
        // Settled, the handshake leaves no timer behind.
        expect(vi.getTimerCount()).toBe(0);
        send(channel, { type: "progress", variableKey: "tmp2m#1", bytes: 20 });
        expect(vi.getTimerCount()).toBe(0);
        expect(channel.terminated).toBe(0);
      });

      it("rejects a pending handshake the moment the run ends, and ends its channel", async () => {
        const { registry, started } = handshaking();
        const loading = registry.load("tmp2m", 1);
        const channel = (await started) as FakeWorker;
        registry.endRun();
        await expect(loading).rejects.toMatchObject({ name: "AbortError" });
        expect(channel.terminated).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
        expect(registry.loading("tmp2m")).toBe(false);
      });
    });

    it("is never armed when its signal was aborted before it started", async () => {
      const controller = new AbortController();
      controller.abort();
      const channel = new FakeWorker();
      await expect(
        channelHandshake(channel, { type: "init" }, [], {
          current: () => true,
          stream: () => {},
          settle: () => {},
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
    });

    /** A `ready` whose embedded metadata is a valid one-variable bundle. */
    function ready() {
      const embedded = {
        schemaVersion: 1,
        model: "GFS",
        product: "pgrb2.0p25",
        runTime: RUN_TIME,
        time: { firstForecastHour: 0, stepHours: 1, frameCount: 3 },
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
      return { type: "ready", metadataJson: JSON.stringify(embedded), tileGeometry: null };
    }

    it("rejects with an AbortError once the page moved past it, and ends the channel", async () => {
      const { registry, started, moveOn, shown } = handshaking();
      const loading = registry.load("tmp2m", 1);
      const channel = (await started) as FakeWorker;
      moveOn();
      send(channel, { type: "booted" });
      await expect(loading).rejects.toMatchObject({ name: "AbortError" });
      expect(channel.posted).toHaveLength(0);
      expect(channel.terminated).toBe(1);
      expect(registry.resident("tmp2m")).toBeUndefined();
      expect(registry.loading("tmp2m")).toBe(false);
      expect(shown).toEqual([]);
    });

    it("rejects on an error reply that names no request, and ends the channel", async () => {
      const { registry, started } = handshaking();
      const loading = registry.load("tmp2m", 1);
      const channel = (await started) as FakeWorker;
      send(channel, { type: "error", message: "bad store" });
      await expect(loading).rejects.toThrow("bad store");
      expect(channel.terminated).toBe(1);
    });

    it("rejects when the channel fails during the handshake, and ends it", async () => {
      const { registry, started, shown } = handshaking();
      const loading = registry.load("tmp2m", 1);
      const channel = (await started) as FakeWorker;
      channel.onerror?.({ message: "worker did not start" } as ErrorEvent);
      await expect(loading).rejects.toBeInstanceOf(ChannelFailedError);
      expect(channel.terminated).toBe(1);
      // The primary's opener reports it; the registry says nothing more.
      expect(shown).toEqual([]);
      expect(registry.resident("tmp2m")).toBeUndefined();
    });

    it("closes a pin's own channel on a hub that fails, never the hub itself", async () => {
      const run = {
        runTime: RUN_TIME,
        bundles: [{ variable: "tmp2m", zarr: { path: "tmp2m.zarr", byteLength: 1000, crc32: "0000abcd" } }],
      } as unknown as ForecastManifest;
      const { registry, started, shown } = handshaking(run);
      const loading = registry.load("tmp2m", 1, "probe");
      const channel = await started;
      expect(channel).not.toBeInstanceOf(FakeWorker);
      const kind = (message: unknown) => (message as { kind?: string }).kind;
      const hubs = () => FakeWorker.all.filter((worker) => worker.posted.some((message) => kind(message) === "open"));
      const closes = () =>
        hubs()
          .flatMap((worker) => worker.posted)
          .filter((message) => kind(message) === "close").length;
      const before = closes();
      channel.onerror?.({ message: "hub down" } as ErrorEvent);
      await expect(loading).rejects.toBeInstanceOf(ChannelFailedError);
      expect(hubs().length).toBeGreaterThan(0);
      expect(hubs().every((worker) => worker.terminated === 0)).toBe(true);
      expect(closes()).toBe(before + 1);
      // A pin's opener stays quiet, so the registry says it once.
      expect(shown).toEqual(["hub down"]);
    });
  });

  it("refuses to open anything before a run is loaded", async () => {
    const registry = createSessionRegistry(deps({ manifest: null }));
    await expect(registry.load("tmp2m", 1)).rejects.toThrow("manifest not loaded");
    expect(registry.loading("tmp2m")).toBe(false);
  });
});

describe("session helpers", () => {
  it("keys an artifact URL on its crc against the manifest", () => {
    expect(artifactUrl("tmp2m.xue", "0000abcd", "https://example.test/gfs/run/manifest.json?v=1")).toBe(
      "https://example.test/gfs/run/tmp2m.xue?v=0000abcd",
    );
    expect(() => artifactUrl("tmp2m.xue", "0000abcd", null)).toThrow("manifest not loaded");
  });

  it("names a rung by its fraction of the canonical grid", () => {
    const ladder = [{ width: 720 }, { width: 360 }, { width: 180 }] as never[];
    expect(tierGlyph(null, ladder)).toBe("");
    expect(tierGlyph({ width: 720 } as never, ladder)).toBe("½");
    expect(tierGlyph({ width: 360 } as never, ladder)).toBe("¼");
    expect(tierGlyph({ width: 180 } as never, ladder)).toBe("⅛");
  });

  it("finds a frame offset by lead seconds on the session's own axis", () => {
    const session = { metadata: globalGrid(), leadOffsets: null } as unknown as VariableSession;
    expect(sessionOffsetForLead(session, 3600)).toBe(1);
    expect(sessionOffsetForLead(session, 1800)).toBeNull();
    expect(session.leadOffsets).not.toBeNull();
  });

  it("covers the whole plane when either side has no tiles", () => {
    const session = { metadata: globalGrid(), tiles: null } as unknown as VariableSession;
    expect(sessionCoverage(session, null)).toBe(WHOLE_PLANE_COVERAGE);
    expect(sessionCoverage(session, [])).toBe(WHOLE_PLANE_COVERAGE);
  });
});
