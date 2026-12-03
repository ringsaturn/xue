import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlaybackLoop, type PlaybackLoopDeps } from "../../web/src/app/playbackloop";

/** Animation frames the test runs by hand, at the timestamps it names. */
let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;
let now: number;

beforeEach(() => {
  frames = new Map();
  nextFrameId = 1;
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Run the animation frames pending at `timestamp`. */
function tick(timestamp: number): void {
  now = timestamp;
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback(timestamp);
}

/** A loop over a ten-frame axis whose frames each hold `holds[index]`
 * milliseconds (100 where unnamed). `trySelectFrame` answers from `lands`:
 * a frame not in it is still decoding. */
function harness({ holds = {} as Record<number, number>, count = 10 } = {}) {
  const page = {
    activeFrameIndex: 0 as number | null,
    activeVariable: {} as PlaybackLoopDeps["page"]["activeVariable"],
    ready: true,
    playbackFps: 12 as PlaybackLoopDeps["page"]["playbackFps"],
    playing: false,
  };
  const slider = document.createElement("input");
  slider.value = "0";
  const lands = new Set<number>();
  const asked: number[] = [];
  const blends: [number, number, number][] = [];
  let exporting = false;
  const spies = {
    trySelectFrame: vi.fn((index: number) => {
      asked.push(index);
      if (!lands.has(index)) return false;
      // What `frameShown` does once the planes are up.
      page.activeFrameIndex = index;
      return true;
    }),
    blendFrames: vi.fn((index: number, next: number, weight: number) => {
      blends.push([index, next, weight]);
      return true;
    }),
    hideError: vi.fn(),
    refreshLabels: vi.fn(),
    refreshThicknessLabels: vi.fn(),
    syncShadowTime: vi.fn(),
  };
  const deps: PlaybackLoopDeps = {
    ...spies,
    loopExporting: () => exporting,
    frameCount: () => count,
    frameHoldMs: (index: number) => holds[index] ?? 100,
    imageryMode: () => false,
    page,
    playButton: document.createElement("button"),
    playLabel: document.createElement("span"),
    slider,
    speedLabel: document.createElement("span"),
  };
  return {
    page,
    slider,
    lands,
    asked,
    blends,
    spies,
    loop: createPlaybackLoop(deps),
    setExporting(on: boolean) {
      exporting = on;
    },
  };
}

describe("a stuck frame", () => {
  it("holds the picture and asks for the same frame until it lands", () => {
    const h = harness();
    h.loop.startPlayback();
    tick(100);
    tick(150);
    tick(220);
    // Never walked past the frame still decoding.
    expect(h.asked).toEqual([1, 1, 1]);
    expect(h.page.activeFrameIndex).toBe(0);
    h.lands.add(1);
    tick(260);
    expect(h.asked).toEqual([1, 1, 1, 1]);
    expect(h.page.activeFrameIndex).toBe(1);
  });

  it("waits a whole hold after a frame that landed late", () => {
    const h = harness();
    h.lands.add(1).add(2);
    h.loop.startPlayback();
    // Due at 100, landed at 400: a stall, so the next one waits its hold
    // from now rather than from when this one was due.
    tick(400);
    expect(h.asked).toEqual([1]);
    tick(450);
    tick(499);
    expect(h.asked).toEqual([1]);
    tick(500);
    expect(h.asked).toEqual([1, 2]);
  });

  it("keeps the fixed cadence for a frame under one hold late", () => {
    const h = harness();
    h.lands.add(1).add(2);
    h.loop.startPlayback();
    // Due at 100, shown at 130: animation-frame quantisation. The next is
    // still due at 200, so playback averages the chosen rate.
    tick(130);
    tick(199);
    expect(h.asked).toEqual([1]);
    tick(200);
    expect(h.asked).toEqual([1, 2]);
  });

  it("holds on the slider's frame until a frame of the session is on screen", () => {
    const h = harness();
    h.page.activeFrameIndex = null;
    h.slider.value = "3";
    h.loop.startPlayback();
    tick(100);
    tick(200);
    tick(300);
    expect(h.asked).toEqual([3, 3, 3]);
  });

  it("does not blend toward a frame while it waits for it", () => {
    const h = harness();
    h.loop.startPlayback();
    tick(40);
    tick(80);
    const before = h.blends.length;
    expect(before).toBeGreaterThan(0);
    expect(h.blends.every(([index, next]) => index === 0 && next === 1)).toBe(true);
    // Past due and not landed: the step is asked again, nothing blends.
    tick(100);
    tick(140);
    expect(h.asked).toEqual([1, 1]);
    expect(h.blends.length).toBe(before);
  });
});

describe("the cadence", () => {
  it("restarts on the frame now on screen, holding it for its own step", () => {
    const h = harness({ holds: { 4: 300 } });
    h.lands.add(5);
    h.loop.startPlayback();
    h.page.activeFrameIndex = 4;
    now = 1000;
    h.loop.restartCadence(4);
    tick(1050);
    tick(1299);
    expect(h.asked).toEqual([]);
    tick(1300);
    expect(h.asked).toEqual([5]);
  });

  it("re-bases on a new rate so it lands on the next frame", () => {
    const h = harness();
    h.lands.add(1);
    h.loop.startPlayback();
    now = 60;
    h.loop.setPlaybackFps(24, false);
    expect(h.page.playbackFps).toBe(24);
    tick(100);
    tick(159);
    expect(h.asked).toEqual([]);
    tick(160);
    expect(h.asked).toEqual([1]);
  });

  it("holds the next frame for the step out of the one just shown", () => {
    const h = harness({ holds: { 1: 300 } });
    h.lands.add(1).add(2);
    h.loop.startPlayback();
    tick(100);
    tick(399);
    expect(h.asked).toEqual([1]);
    tick(400);
    expect(h.asked).toEqual([1, 2]);
  });

  it("does not blend across the loop's seam", () => {
    const h = harness({ count: 3 });
    h.page.activeFrameIndex = 2;
    h.loop.startPlayback();
    tick(40);
    tick(80);
    expect(h.blends).toEqual([]);
  });
});

describe("stopping and refusing to start", () => {
  it("cancels the animation frame on stop, so nothing steps after it", () => {
    // What a change to prefers-reduced-motion calls (`main.ts`).
    const h = harness();
    h.lands.add(1);
    h.loop.startPlayback();
    expect(frames.size).toBe(1);
    h.loop.stopPlayback();
    expect(h.page.playing).toBe(false);
    expect(frames.size).toBe(0);
    tick(100);
    tick(200);
    expect(h.asked).toEqual([]);
    // The frame it stopped on gets the labels playback throttled.
    expect(h.spies.refreshLabels).toHaveBeenCalledOnce();
    expect(h.spies.refreshThicknessLabels).toHaveBeenCalledOnce();
  });

  it("ends its loop at once when playback stopped behind its back", () => {
    const h = harness();
    h.lands.add(1);
    h.loop.startPlayback();
    h.page.playing = false;
    tick(100);
    expect(h.asked).toEqual([]);
    expect(frames.size).toBe(0);
  });

  it("does not start on a disabled slider, so the transport is enabled first", () => {
    const h = harness();
    h.slider.disabled = true;
    h.loop.startPlayback();
    expect(h.page.playing).toBe(false);
    expect(frames.size).toBe(0);
    h.slider.disabled = false;
    h.loop.startPlayback();
    expect(h.page.playing).toBe(true);
    expect(h.spies.hideError).toHaveBeenCalledOnce();
  });

  it.each([
    ["before the page is ready", (h: ReturnType<typeof harness>) => void (h.page.ready = false)],
    ["while a loop export holds the playhead", (h: ReturnType<typeof harness>) => h.setExporting(true)],
    ["without a session", (h: ReturnType<typeof harness>) => void (h.page.activeVariable = null)],
  ])("does not start %s", (_name, arrange) => {
    const h = harness();
    arrange(h);
    h.loop.startPlayback();
    expect(h.page.playing).toBe(false);
    expect(frames.size).toBe(0);
  });

  it("starts once however often it is asked", () => {
    const h = harness();
    h.loop.startPlayback();
    h.loop.startPlayback();
    expect(frames.size).toBe(1);
  });
});
