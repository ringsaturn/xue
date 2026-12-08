import { describe, expect, it } from "vitest";

import { createDecodeQueue, type DecodedFrameMessage } from "../../web/src/app/decodequeue";
import { createFrameSelection, type FrameSelection, type FrameSelectionDeps } from "../../web/src/app/frameselection";
import type { PageState } from "../../web/src/app/pagestate";
import { cacheKey, createPlaneCache, MEBIBYTE } from "../../web/src/app/planecache";
import type { RasterSlot } from "../../web/src/app/rasterslot";
import type { VariableSession } from "../../web/src/app/session";
import type { TileRect } from "../../web/src/render/tiles";

/** A worker that records what it is sent. */
class FakeWorker {
  posted: { message: unknown; transfer: Transferable[] | undefined }[] = [];
  postMessage(message: unknown, transfer?: Transferable[]): void {
    this.posted.push({ message, transfer });
  }
  terminate(): void {}
}

type FakeSession = VariableSession & { worker: FakeWorker };

/** A streaming session on a 4x4 grid: one variable, or a u/v pair. */
function session(key: number, { vector = false }: { vector?: boolean } = {}): FakeSession {
  const variables = Array.from({ length: vector ? 2 : 1 }, (_, index) => ({ numericId: index + 1 }));
  return {
    key,
    id: `bundle${key}`,
    streaming: true,
    resident: false,
    viewTiles: null,
    metadata: { grid: { width: 4, height: 4 } },
    variables,
    variable: variables[0],
    vector,
    composite: false,
    volume: false,
    format: "Zarr",
    worker: new FakeWorker(),
  } as unknown as FakeSession;
}

/** A raster layer that records each call by name. */
class FakeLayer {
  calls: { name: string; args: unknown[] }[] = [];
  private record(name: string, args: unknown[]): void {
    this.calls.push({ name, args });
  }
  configureGrid(...args: unknown[]): void {
    this.record("configureGrid", args);
  }
  setDomain(...args: unknown[]): void {
    this.record("setDomain", args);
  }
  setBand(...args: unknown[]): void {
    this.record("setBand", args);
  }
  setPalette(...args: unknown[]): void {
    this.record("setPalette", args);
  }
  setFrame(...args: unknown[]): void {
    this.record("setFrame", args);
  }
  setBlend(...args: unknown[]): void {
    this.record("setBlend", args);
  }
  setVisible(...args: unknown[]): void {
    this.record("setVisible", args);
  }
  named(name: string): unknown[][] {
    return this.calls.filter((call) => call.name === name).map((call) => call.args);
  }
}

type FakeSlot = RasterSlot & { layer: FakeLayer };

function slot(role: RasterSlot["role"], owner: VariableSession | null = null): FakeSlot {
  return {
    role,
    layer: new FakeLayer(),
    session: owner,
    gridSource: null,
    displayedReal: null,
    shownKey: null,
    shownGuns: [],
    wantedKey: null,
    band: null,
    member: null,
  } as unknown as FakeSlot;
}

interface Decode {
  type: "decode";
  requestId: number;
  variableId: number;
  frameOffset: number;
}

function decodes(owner: FakeSession): Decode[] {
  return owner.worker.posted.map((call) => call.message as Decode).filter((message) => message.type === "decode");
}

/** Frame `index` of the primary axis is offset `6 * index`. */
const STEP = 6;
const FRAMES = 10;

function plane(bytes = 16, fill = 0): Uint8Array {
  return new Uint8Array(bytes).fill(fill);
}

/** A frame selection over a real plane cache and decode queue, built in the
 * page's order: the selection first, reading the two through getters. */
function harness(primary: FakeSession, options: { overlay?: FakeSession; constrained?: boolean } = {}) {
  const page = {
    activeSession: primary as VariableSession | null,
    activeVariable: "field",
    metadata: {},
    layersAdded: true,
    playing: false,
    activeFrameIndex: null as number | null,
    requestedFrameIndex: null as number | null,
    ready: true,
    generation: 1,
    playbackFps: 12 as PageState["playbackFps"],
  };
  const fill = slot("fill", primary);
  const lines = slot("lines", options.overlay ?? null);
  const overlaySlots = () =>
    [fill, lines].filter((held) => held.session !== null && held.session !== page.activeSession);
  const slotSessions = () => [primary, ...overlaySlots().map((held) => held.session!)];
  const log: string[] = [];
  const cadence: { index: number; active: number | null }[] = [];
  let lineOffset: (index: number) => number | null = (index) => index * STEP;
  let totalsCleared = 0;
  let labelsCleared = 0;

  const deps: FrameSelectionDeps = {
    page: page as unknown as FrameSelectionDeps["page"],
    primarySlot: () => (page.activeSession ? fill : null),
    overlaySlots,
    linesSlot: lines,
    slotOffsetForFrame: (held, index) => (held === lines ? lineOffset(index) : index * STEP),
    modelDomain: () => null,
    get planeCache() {
      return planeCache;
    },
    get decodeQueue() {
      return decodeQueue;
    },
    frameOffset: (index) => index * STEP,
    frameIndexForOffset: (offset) => (offset % STEP === 0 && offset / STEP < FRAMES ? offset / STEP : -1),
    frameCount: () => FRAMES,
    imageryMode: () => false,
    frameRequested: (index) => log.push(`readout ${index} requested=${page.requestedFrameIndex}`),
    syncFrameMarks: () => log.push(`marks active=${page.activeFrameIndex}`),
    restartCadence: (index) => cadence.push({ index, active: page.activeFrameIndex }),
    totals: {
      accumulationOn: () => null,
      totalPlane: () => null,
      totalTerms: () => [],
      trySelectTotal: () => false,
      trySelectRange: () => false,
      syncPrimaryPalette: () => {},
      clearShown: () => {
        totalsCleared += 1;
      },
    },
    totalsState: { palette: false, rangeWanted: new Set(), shownKeys: [] },
    volumeState: { layer: null, overlay: { session: null, wantedKeys: new Set(), shownKeys: [] } },
    volume: {
      volumeRegion: () => null,
      trySelectVolumeOverlay: () => {},
      requestVolumeOverlayDecode: () => {},
      blendVolumeOverlay: () => {},
    },
    windState: { layer: null },
    ensureWindGrid: () => {},
    scheduleLabels: () => {},
    clearLabels: (slot) => {
      if (slot === lines) labelsCleared += 1;
    },
    syncPrecipPhase: () => {},
    composite: { shownKeys: [], wantedKeys: new Set() },
    fireDerived: { shownKeys: [], wantedKeys: new Set() },
    thickness: { shownKeys: [], wantedKeys: new Set() },
    fireWind: { shownKeys: [], wantedKeys: new Set() },
    trySelectComposite: () => {},
    trySelectFireDerived: () => {},
    trySelectThickness: () => {},
    trySelectFireWind: () => {},
    compositeSessions: () => [],
    requestCompositeDecode: () => {},
    requestColumnFrame: () => {},
    crossSection: { frameShown: () => {} },
  };
  const selection: FrameSelection = createFrameSelection(deps);
  const planeCache = createPlaneCache({
    page,
    defaultFps: 12,
    constrainedConnection: () => options.constrained ?? false,
    lowMemoryDevice: () => false,
    totalFrames: () => 0,
    displayedKeys: () => selection.displayedKeys(),
    frameCount: () => FRAMES,
    slotSessions,
    windowOffset: () => (index) => index * STEP,
    totalHours: () => [],
  });
  const decodeQueue = createDecodeQueue({
    page,
    slotSessions,
    totalFrames: () => 0,
    planeCache,
    planeArrived: () => {},
    cacheChanged: () => {},
    frameLanded: (key, frameOffset, wanted) => selection.frameLanded(key, frameOffset, wanted),
  });

  /** File a plane straight into the cache, as an earlier decode would have. */
  function cache(
    owner: FakeSession,
    position: number,
    index: number,
    tiles: TileRect[] | null = null,
    bytes = 16,
  ): Uint8Array {
    const held = plane(bytes, position + 1);
    planeCache.store(cacheKey(owner, owner.variables[position]!, index * STEP), {
      plane: held,
      decodeMs: 1,
      tiles,
      session: owner,
    });
    return held;
  }

  /** The worker answers its decode request for this variable and offset. */
  function land(owner: FakeSession, position: number, offset: number): void {
    const variableId = owner.variables[position]!.numericId;
    const request = decodes(owner).find(
      (message) => message.variableId === variableId && message.frameOffset === offset,
    );
    if (!request) throw new Error(`no decode asked of ${owner.id} for ${variableId}@${offset}`);
    const message: DecodedFrameMessage = {
      requestId: request.requestId,
      variableId,
      frameOffset: offset,
      decodeMs: 3,
      buffer: new ArrayBuffer(16),
    };
    decodeQueue.handleFrame(owner, message);
  }

  return {
    page,
    fill,
    lines,
    selection,
    planeCache,
    decodeQueue,
    log,
    cadence,
    cache,
    land,
    setLineOffset: (next: (index: number) => number | null) => {
      lineOffset = next;
    },
    totalsCleared: () => totalsCleared,
    labelsCleared: () => labelsCleared,
  };
}

describe("frame selection", () => {
  it("holds the screen while one plane of a u/v pair is missing and asks for that one alone", () => {
    const wind = session(1, { vector: true });
    const h = harness(wind);
    h.page.activeFrameIndex = 1;
    h.cache(wind, 0, 2);

    expect(h.selection.trySelectFrame(2)).toBe(false);

    expect(h.page.activeFrameIndex).toBe(1);
    expect(h.page.requestedFrameIndex).toBe(2);
    // The readout already reads the frame asked for.
    expect(h.log).toEqual(["readout 2 requested=2"]);
    expect(h.decodeQueue.desiredKey).toBe(cacheKey(wind, wind.variables[1]!, 2 * STEP));
    expect(decodes(wind).map((message) => [message.variableId, message.frameOffset])).toEqual([[2, 2 * STEP]]);
    // The prefetch window goes out before the decode it would otherwise race.
    const kinds = wind.worker.posted.map((call) => (call.message as { type: string }).type);
    expect(kinds).toEqual(["prefetch-window", "decode"]);
    expect(h.fill.layer.named("setFrame")).toEqual([]);
    expect(h.totalsCleared()).toBe(1);
  });

  it("keeps a stale landing off screen and shows the frame asked for when it lands", () => {
    const field = session(1);
    const h = harness(field);
    expect(h.selection.trySelectFrame(1)).toBe(false);
    expect(h.selection.trySelectFrame(3)).toBe(false);
    expect(h.decodeQueue.desiredKey).toBe(cacheKey(field, field.variables[0]!, 3 * STEP));
    h.page.playing = true;
    h.log.length = 0;

    // Frame 1 was asked for first and lands first: cached, not shown.
    h.land(field, 0, 1 * STEP);
    expect(h.page.activeFrameIndex).toBeNull();
    expect(h.fill.layer.named("setFrame")).toEqual([]);
    expect(h.cadence).toEqual([]);
    expect(h.planeCache.has(cacheKey(field, field.variables[0]!, 1 * STEP))).toBe(true);

    h.land(field, 0, 3 * STEP);
    expect(h.page.activeFrameIndex).toBe(3);
    expect(h.page.requestedFrameIndex).toBe(3);
    expect(h.fill.layer.named("setFrame")).toHaveLength(1);
    expect(h.fill.shownKey).toBe(cacheKey(field, field.variables[0]!, 3 * STEP));
    expect(h.decodeQueue.desiredKey).toBeNull();
    // The marks follow the frame on screen, set before they are synced.
    expect(h.log).toContain("marks active=3");
    // Restarted in the same task as the landing, once the frame is on screen.
    expect(h.cadence).toEqual([{ index: 3, active: 3 }]);
  });

  it("does not restart the cadence for a frame landed while paused", () => {
    const field = session(1);
    const h = harness(field);
    h.selection.trySelectFrame(4);
    h.land(field, 0, 4 * STEP);
    expect(h.page.activeFrameIndex).toBe(4);
    expect(h.cadence).toEqual([]);
  });

  it("treats a plane cached for a narrower view as a miss once the view widens", () => {
    const field = session(1);
    const h = harness(field);
    const west: TileRect = { firstColumn: 0, firstRow: 0, lastColumn: 0, lastRow: 0 };
    const east: TileRect = { firstColumn: 1, firstRow: 0, lastColumn: 1, lastRow: 0 };
    field.viewTiles = [west];
    h.cache(field, 0, 2, [west]);
    const key = cacheKey(field, field.variables[0]!, 2 * STEP);
    expect(h.selection.cachedFrame(key, field)).toBeDefined();

    field.viewTiles = [west, east];
    expect(h.selection.cachedFrame(key, field)).toBeUndefined();
    // The selection asks for it again rather than drawing stale bytes.
    expect(h.selection.trySelectFrame(2)).toBe(false);
    expect(decodes(field).map((message) => message.frameOffset)).toEqual([2 * STEP]);

    // A whole plane covers any view.
    h.cache(field, 0, 3, null);
    expect(h.selection.cachedFrame(cacheKey(field, field.variables[0]!, 3 * STEP), field)).toBeDefined();
  });

  it("hides an overlay with no frame at that lead and clears its labels", () => {
    const field = session(1);
    const contours = session(2);
    const h = harness(field, { overlay: contours });
    h.lines.shownKey = "old";
    h.setLineOffset((index) => (index === 2 ? null : index * STEP));
    h.cache(field, 0, 2);

    expect(h.selection.trySelectFrame(2)).toBe(true);
    expect(h.lines.layer.named("setVisible")).toEqual([[false]]);
    expect(h.lines.wantedKey).toBeNull();
    expect(h.labelsCleared()).toBe(1);
    expect(decodes(contours)).toEqual([]);
  });

  it("keeps an overlay's old frame up while the one at that lead decodes, and swaps it in when it lands", () => {
    const field = session(1);
    const contours = session(2);
    const h = harness(field, { overlay: contours });
    h.cache(field, 0, 1);
    h.cache(contours, 0, 1);
    expect(h.selection.trySelectFrame(1)).toBe(true);
    const shown = cacheKey(contours, contours.variables[0]!, 1 * STEP);
    expect(h.lines.shownKey).toBe(shown);
    expect(h.lines.layer.named("setVisible")).toEqual([[true]]);

    h.cache(field, 0, 2);
    expect(h.selection.trySelectFrame(2)).toBe(true);
    const wanted = cacheKey(contours, contours.variables[0]!, 2 * STEP);
    expect(h.lines.shownKey).toBe(shown);
    expect(h.lines.wantedKey).toBe(wanted);
    // Still visible: no hide between the two frames.
    expect(h.lines.layer.named("setVisible")).toEqual([[true]]);
    expect(decodes(contours).map((message) => message.frameOffset)).toEqual([2 * STEP]);

    h.land(contours, 0, 2 * STEP);
    expect(h.lines.shownKey).toBe(wanted);
    expect(h.lines.wantedKey).toBeNull();
    expect(h.page.activeFrameIndex).toBe(2);
  });

  it("spares the primary's u/v pair from eviction", () => {
    const wind = session(1, { vector: true });
    // A constrained connection caps the cache at 24 MiB: three 8 MiB planes.
    const h = harness(wind, { constrained: true });
    const planeBytes = 8 * MEBIBYTE;
    // The pair on screen is the oldest in the cache, as after a long pause.
    h.cache(wind, 0, 0, null, planeBytes);
    h.cache(wind, 1, 0, null, planeBytes);
    h.page.activeFrameIndex = 0;
    const onScreen = wind.variables.map((variable) => cacheKey(wind, variable, 0));
    expect([...h.selection.displayedKeys()].sort()).toEqual([...onScreen].sort());

    h.cache(wind, 0, 1, null, planeBytes);
    h.cache(wind, 1, 1, null, planeBytes);
    h.planeCache.evict(cacheKey(wind, wind.variables[1]!, STEP));

    for (const key of onScreen) expect(h.planeCache.has(key)).toBe(true);
    expect(h.planeCache.has(cacheKey(wind, wind.variables[0]!, STEP))).toBe(false);
    expect(h.planeCache.has(cacheKey(wind, wind.variables[1]!, STEP))).toBe(true);
    expect(h.planeCache.bytes).toBe(24 * MEBIBYTE);
  });

  it("packs a u/v pair once per frame and holds at most four", () => {
    const wind = session(1, { vector: true });
    const h = harness(wind);
    for (let index = 0; index < 5; index += 1) {
      h.cache(wind, 0, index);
      h.cache(wind, 1, index);
    }
    const packedFor = (index: number): Uint8Array => {
      expect(h.selection.trySelectFrame(index)).toBe(true);
      const calls = h.fill.layer.named("setFrame");
      return calls[calls.length - 1]![0] as Uint8Array;
    };
    const first = packedFor(0);
    // u in red, v in green, cell by cell.
    expect(first.length).toBe(32);
    expect([...first.slice(0, 4)]).toEqual([1, 2, 1, 2]);
    const second = packedFor(1);
    packedFor(2);
    packedFor(3);
    // Four held: the first is still the same buffer.
    expect(packedFor(0)).toBe(first);
    // A fifth drops the oldest packed (frame 0), not the newest.
    packedFor(4);
    expect(packedFor(1)).toBe(second);

    // A plane decoded again under the same key is packed again.
    h.cache(wind, 1, 1);
    expect(packedFor(1)).not.toBe(second);
    expect(packedFor(0)).not.toBe(first);

    const held = packedFor(2);
    h.selection.forgetPacked();
    expect(packedFor(2)).not.toBe(held);
  });
});
