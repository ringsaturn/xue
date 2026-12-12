// The frame selection: what goes on screen for a frame of the primary axis.
// A frame is shown only once every plane it needs is decoded and covers
// the view; until then the picture on screen stays and the missing planes
// are asked for, and their landing (`frameLanded`) retries the frame the
// playhead asked for. The overlays follow the frame actually on screen, by
// lead time on their own axes, and the derived layers, marks and decodes
// ahead of the playhead follow it too. The blend between two frames reads
// the same planes. `main.ts` keeps the readout, the marks and the sweep of
// the reaches and the fires, and passes them in.

import type { LambertDomain } from "../data/domain";
import { geoGrid } from "../data/gridmap";
import type { BundleMetadata } from "../data/manifest";
import type { WindState } from "../features/particles/particlesview";
import type { createTotals, TotalsState } from "../features/totals/totalsview";
import type { createVolumeView, VolumeState } from "../features/volume/volumeview";
import type { FramePlanes } from "../render/layer";
import { alignWindPoles } from "../render/polarwind";
import { coversTiles, sameTileRects } from "../render/tiles";
import type { DecodeQueue } from "./decodequeue";
import type { PageState } from "./pagestate";
import { cacheKey, type PlaneCache } from "./planecache";
import type { RasterSlot } from "./rasterslot";
import type { DecodedFrame, VariableSession } from "./session";
import { sessionCoverage } from "./sessions";

/** A layer that follows the frame on screen with planes of its own: the
 * keys it shows (spared from eviction) and the keys it waits on (whose
 * landing swaps it in). */
export interface FrameFollowerKeys {
  readonly shownKeys: readonly string[];
  readonly wantedKeys: ReadonlySet<string>;
}

/** What this reads off the page, at call time. Built before most of what it
 * reads exists, so `main.ts` passes the later parts through getters and
 * arrows. */
export interface FrameSelectionDeps {
  /** The primary session and the playhead. This writes only
   * `activeFrameIndex` (the frame on screen) and `requestedFrameIndex` (the
   * frame asked for). */
  readonly page: Pick<
    PageState,
    | "activeSession"
    | "activeVariable"
    | "metadata"
    | "layersAdded"
    | "playing"
    | "activeFrameIndex"
    | "requestedFrameIndex"
  >;
  /** The slot the primary draws in, or null before one exists. */
  readonly primarySlot: () => RasterSlot | null;
  /** Every slot showing a session other than the primary: they follow it. */
  readonly overlaySlots: () => RasterSlot[];
  /** The lines' slot: the contour labels are traced off its plane. */
  readonly linesSlot: RasterSlot;
  /** A slot's frame offset for a primary frame, null where its axis has none. */
  readonly slotOffsetForFrame: (slot: RasterSlot, index: number) => number | null;
  /** A bundle's clip footprint, set on a slot's layer with its grid. */
  readonly modelDomain: (metadata: BundleMetadata) => LambertDomain | null;
  /** Where the planes are; built after this, reading its `displayedKeys`. */
  readonly planeCache: Pick<PlaneCache, "get" | "refresh" | "sendPrefetchWindow">;
  /** Where missing planes are asked for; built after this, reporting to its
   * `frameLanded`. */
  readonly decodeQueue: Pick<DecodeQueue, "desiredKey" | "request">;
  /** The primary axis (`frameaxis.ts`). */
  readonly frameOffset: (index: number) => number;
  readonly frameIndexForOffset: (offset: number) => number;
  readonly frameCount: () => number;
  /** The imagery dataset has no planes: its day is the picture. */
  readonly imageryMode: () => boolean;
  /** The readout and everything that follows the frame asked for, before
   * its planes are in. */
  readonly frameRequested: (index: number) => void;
  /** The storms, stations, fires and imagery day, once a frame is on screen. */
  readonly syncFrameMarks: () => void;
  /** Playback's step clock, restarted when a stalled frame lands. */
  readonly restartCadence: (index: number) => void;
  /** The precipitation total, which takes over the primary while it is on. */
  readonly totals: Pick<
    ReturnType<typeof createTotals>,
    | "accumulationOn"
    | "totalPlane"
    | "totalTerms"
    | "trySelectTotal"
    | "trySelectRange"
    | "syncPrimaryPalette"
    | "clearShown"
  >;
  /** The total's palette flag and keys, read for the blend, the eviction
   * and a range's landing. */
  readonly totalsState: Readonly<Pick<TotalsState, "palette" | "rangeWanted" | "shownKeys">>;
  /** The volume layer a volume primary draws on, and the volume overlay's keys. */
  readonly volumeState: Readonly<Pick<VolumeState, "layer" | "overlay">>;
  /** The volume's region and its overlay, which follows the frame on screen. */
  readonly volume: Pick<
    ReturnType<typeof createVolumeView>,
    "volumeRegion" | "trySelectVolumeOverlay" | "requestVolumeOverlayDecode" | "blendVolumeOverlay"
  >;
  /** The particle layer, fed the u/v pair of a whole-plane wind frame. */
  readonly windState: Readonly<Pick<WindState, "layer">>;
  readonly ensureWindGrid: (session: VariableSession) => void;
  /** The contour labels of the lines' plane. */
  /** A slot's frame went up: the labels of the lines it draws, if it
   * draws any (A's lines slot, or a slot on the swipe's other side). */
  readonly scheduleLabels: (slot: RasterSlot, frame: DecodedFrame, force: boolean) => void;
  readonly clearLabels: (slot: RasterSlot) => void;
  /** The precipitation phase's labels, which follow its slot's frame. */
  readonly syncPrecipPhase: (index: number) => void;
  /** The derived layers that follow the frame on screen (`derived.ts`, `marks.ts`). */
  readonly composite: FrameFollowerKeys;
  readonly fireDerived: FrameFollowerKeys;
  readonly thickness: FrameFollowerKeys;
  readonly fireWind: FrameFollowerKeys;
  readonly trySelectComposite: (index: number) => void;
  readonly trySelectFireDerived: (index: number) => void;
  readonly trySelectThickness: (index: number) => void;
  readonly trySelectFireWind: (index: number) => void;
  /** The composite's input sessions, decoded ahead with the primary. */
  readonly compositeSessions: () => VariableSession[];
  readonly requestCompositeDecode: (session: VariableSession, index: number) => void;
  /** The altitude correction's column, for the frame on screen. */
  readonly requestColumnFrame: () => void;
  /** The vertical section, redrawn on the frame on screen. */
  readonly crossSection: { frameShown(): void };
}

/** Frames decoded ahead of the playhead during playback. One is not enough:
 * a single slow decode (byte-budget eviction forces perpetual re-decodes on
 * long loops) then stalls the very next frame step. A small pipeline absorbs
 * that jitter; the inflight cap in decodeQueue.request still bounds worker load. */
const PLAYBACK_DECODE_AHEAD = 3;

/** Packed wind frames kept: the blend's two plus the step moving onto the
 * next pair. */
const VECTOR_PLANE_CACHE = 4;

export function createFrameSelection(deps: FrameSelectionDeps) {
  const { page } = deps;

  /** Interleaved wind planes, keyed by the frame they belong to. Packing a
   * 1440x721 pair copies two megabytes, and a blend sweep asks for the same
   * two frames on every animation frame, so the result is kept and reused as
   * long as it was built from the very planes still in the cache. A
   * composite is never packed: its guns go to the layer as the three planes
   * they are. */
  const vectorPlanes = new Map<string, { sources: Uint8Array[]; packed: Uint8Array }>();

  /** Set the primary field, the overlays and the volume `weight` of the way
   * from frame `index` toward `next`; whether the primary's pair was there
   * to blend. */
  function blendFrames(index: number, next: number, weight: number): boolean {
    const session = page.activeSession;
    const slot = deps.primarySlot();
    if (!session || !slot || !page.activeVariable) return false;
    if (slot.displayedReal !== session.id) return false;
    let blended = false;
    const current = framePlanes(session, index);
    const upcoming = framePlanes(session, next);
    // One coverage box serves both slots, so a pair decoded for different views
    // (a pan mid-playback) holds the current image instead of blending a plane
    // against another frame's stale bytes.
    const total = deps.totals.accumulationOn(session);
    if (total) {
      const from = deps.totals.totalPlane(session, index, total);
      const to = from ? deps.totals.totalPlane(session, next, total) : null;
      if (from && to && deps.totalsState.palette) {
        ensureSlotGrid(slot, session);
        slot.layer.setBlend(from, to, weight, sessionCoverage(session, session.viewTiles));
        blended = true;
      }
    } else if (current && upcoming && session.volume && sameTileRects(current[0]!.tiles, upcoming[0]!.tiles)) {
      deps.volumeState.layer?.setRegion(deps.volume.volumeRegion(session));
      deps.volumeState.layer?.setBlend(
        current.map((frame) => frame.plane),
        upcoming.map((frame) => frame.plane),
        weight,
      );
      blended = true;
    } else if (current && upcoming && sameTileRects(current[0]!.tiles, upcoming[0]!.tiles)) {
      ensureSlotGrid(slot, session);
      slot.layer.setBlend(
        displayPlane(session, index, current),
        displayPlane(session, next, upcoming),
        weight,
        sessionCoverage(session, current[0]!.tiles),
      );
      blended = true;
    }
    // The lines blend their own pair on the same clock, so at any instant the
    // two slots sit at the same fraction of the step. An overlay still catching
    // up (its plane for this frame not decoded, or not on its axis) holds.
    for (const overlay of deps.overlaySlots()) blendOverlay(overlay, index, next, weight);
    deps.volume.blendVolumeOverlay(index, next, weight);
    return blended;
  }

  /** Sweep one overlay between the planes it holds for two primary frames,
   * found by lead time on its own axis. Nothing happens unless the overlay is
   * showing exactly the current frame and has the next one cached too. */
  function blendOverlay(slot: RasterSlot, index: number, next: number, weight: number): void {
    const session = slot.session;
    if (!session || slot.displayedReal !== session.id) return;
    const offsetA = deps.slotOffsetForFrame(slot, index);
    const offsetB = deps.slotOffsetForFrame(slot, next);
    if (offsetA === null || offsetB === null) return;
    const variables = session.composite ? session.variables : [session.variable];
    const keyA = cacheKey(session, variables[0]!, offsetA);
    if (slot.shownKey !== keyA) return;
    const framesA = variables.map((variable) => deps.planeCache.get(cacheKey(session, variable, offsetA)));
    const framesB = variables.map((variable) => deps.planeCache.get(cacheKey(session, variable, offsetB)));
    const planeA = framesA[0];
    if (!planeA || [...framesA, ...framesB].some((frame) => !frame || !sameTileRects(planeA.tiles, frame.tiles)))
      return;
    ensureSlotGrid(slot, session);
    // A composite blends its three guns together, as the primary does.
    const planesA = session.composite ? framesA.map((frame) => frame!.plane) : planeA.plane;
    const planesB = session.composite ? framesB.map((frame) => frame!.plane) : framesB[0]!.plane;
    slot.layer.setBlend(planesA, planesB, weight, sessionCoverage(session, planeA.tiles));
  }

  /** The lines' planes for a frame and the next, from the cache, as the lines
   * slot is blending them; null while the frame's is not decoded, and no
   * next one past the last frame or before it lands. */
  function linesFrames(index: number, next: number): { frame: DecodedFrame; next: DecodedFrame | null } | null {
    const slot = deps.linesSlot;
    const session = slot.session;
    if (!session || slot.displayedReal !== session.id) return null;
    const offsetA = deps.slotOffsetForFrame(slot, index);
    if (offsetA === null) return null;
    const frame = deps.planeCache.get(cacheKey(session, session.variable, offsetA));
    if (!frame) return null;
    const offsetB = deps.slotOffsetForFrame(slot, next);
    const upcoming = offsetB === null ? undefined : deps.planeCache.get(cacheKey(session, session.variable, offsetB));
    return { frame, next: upcoming && sameTileRects(frame.tiles, upcoming.tiles) ? upcoming : null };
  }

  /** Reconfigure a slot's layer for its session's own bundle grid (poster
   * grid, full grid, and variant grids all differ) before showing a real
   * plane of that session. */
  function ensureSlotGrid(slot: RasterSlot, session: VariableSession): void {
    if (slot.gridSource === session.metadata) return;
    slot.layer.configureGrid(session.metadata);
    slot.layer.setDomain(deps.modelDomain(session.metadata));
    slot.layer.setBand(slot.band);
    slot.gridSource = session.metadata;
  }

  /** The plane cached under `key`, but only if it covers the session's current
   * view. A plane decoded for a viewport that has since moved is not a hit. */
  function cachedFrame(key: string, session: VariableSession): DecodedFrame | undefined {
    const frame = deps.planeCache.get(key);
    return frame && coversTiles(frame.tiles, session.viewTiles) ? frame : undefined;
  }

  /** Every plane one frame of this session needs, straight out of the cache —
   * the u/v pair for wind, one plane otherwise — or null when any is missing.
   * A pair decoded for different tile sets is refused too: the two channels
   * share one coverage box, and the wider of them would be read from stale
   * bytes outside the narrower one. */
  function framePlanes(session: VariableSession, index: number): DecodedFrame[] | null {
    const hour = deps.frameOffset(index);
    const planes: DecodedFrame[] = [];
    for (const variable of session.variables) {
      const frame = deps.planeCache.get(cacheKey(session, variable, hour));
      if (!frame) return null;
      if (planes.length > 0 && !sameTileRects(planes[0]!.tiles, frame.tiles)) return null;
      planes.push(frame);
    }
    return planes;
  }

  /** The bytes the scalar layer draws for one frame: the plane itself for a
   * scalar session; for wind the u/v pair interleaved into one RG plane — u
   * codes in red, v in green, the same packing the particle layer builds for
   * its own texture, which is what the layer's magnitude mode reads; and for
   * a composite the three guns as the three planes the decoder made, which
   * its composite mode uploads as three textures. */
  function displayPlane(session: VariableSession, index: number, planes: DecodedFrame[]): FramePlanes {
    if (session.composite && planes.length >= 3) return planes.slice(0, 3).map((frame) => frame.plane);
    const channels = session.vector && planes.length >= 2 ? 2 : 1;
    if (channels === 1) return planes[0]!.plane;
    const key = cacheKey(session, session.variables[0]!, deps.frameOffset(index));
    const sources = planes.slice(0, channels).map((frame) => frame.plane);
    const held = vectorPlanes.get(key);
    if (held && held.sources.length === sources.length && held.sources.every((plane, at) => plane === sources[at])) {
      return held.packed;
    }
    const length = sources[0]!.length;
    const packed = new Uint8Array(length * channels);
    for (let channel = 0; channel < channels; channel += 1) {
      const source = sources[channel]!;
      for (let cell = 0; cell < length; cell += 1) packed[cell * channels + channel] = source[cell]!;
    }
    if (sameTileRects(planes[0]!.tiles, planes[1]!.tiles)) {
      alignWindPoles(
        packed,
        geoGrid(session.metadata),
        session.variables[0]!.quantization,
        session.variables[1]!.quantization,
        sessionCoverage(session, planes[0]!.tiles),
      );
    }
    vectorPlanes.set(key, { sources, packed });
    // Oldest first, and never the one just built.
    while (vectorPlanes.size > VECTOR_PLANE_CACHE) {
      const oldest = vectorPlanes.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      vectorPlanes.delete(oldest);
    }
    return packed;
  }

  /** Drop the packed wind planes: their sources belong to a session or a
   * run that is gone. */
  function forgetPacked(): void {
    vectorPlanes.clear();
  }

  /** Show the frame if every needed plane is decoded (one for scalars, the u/v
   * pair for wind); otherwise request the missing decodes. */
  function trySelectFrame(index: number): boolean {
    // The imagery dataset has no planes to wait on: the day is the picture.
    if (deps.imageryMode()) {
      if (!page.metadata) return false;
      page.requestedFrameIndex = index;
      page.activeFrameIndex = index;
      deps.frameRequested(index);
      return true;
    }
    const session = page.activeSession;
    const slot = deps.primarySlot();
    if (!session || !slot || !page.layersAdded) return false;
    const hour = deps.frameOffset(index);
    page.requestedFrameIndex = index;
    deps.frameRequested(index);
    deps.planeCache.sendPrefetchWindow(index);
    const total = deps.totals.accumulationOn(session);
    if (total) {
      return total.range
        ? deps.totals.trySelectRange(session, slot, index, total, total.range)
        : deps.totals.trySelectTotal(session, slot, index, total);
    }
    deps.totals.clearShown();
    const keys = session.variables.map((variable) => cacheKey(session, variable, hour));
    const planes = keys.map((key) => cachedFrame(key, session));
    if (planes.every((plane) => plane !== undefined)) {
      // Refresh LRU positions, then swap textures — no opacity involved.
      for (const [position, key] of keys.entries()) {
        deps.planeCache.refresh(key, planes[position]!);
      }
      ensureSlotGrid(slot, session);
      if (session.volume) {
        deps.volumeState.layer?.setRegion(deps.volume.volumeRegion(session));
        deps.volumeState.layer?.setFrame(planes.map((plane) => plane!.plane));
      } else if (session.composite) {
        // One coverage box serves the three guns, so it has to be a box all
        // three planes hold: their own tiles when they agree, the view's
        // otherwise — cachedFrame has already proved every plane covers that.
        const agreed = planes.every((plane) => sameTileRects(planes[0]!.tiles, plane!.tiles));
        const tiles = agreed ? planes[0]!.tiles : session.viewTiles;
        slot.layer.setFrame(displayPlane(session, index, planes as DecodedFrame[]), sessionCoverage(session, tiles));
      } else if (session.vector) {
        // One coverage box serves both channels, so it has to be a box both
        // planes hold: their own tiles when the pair agrees, and the view's
        // otherwise — cachedFrame has already proved every plane covers that.
        const tiles = sameTileRects(planes[0]!.tiles, planes[1]!.tiles) ? planes[0]!.tiles : session.viewTiles;
        slot.layer.setFrame(displayPlane(session, index, planes as DecodedFrame[]), sessionCoverage(session, tiles));
        // The particles respawn anywhere on the grid, so they can only run on
        // whole planes. A narrowed session draws the field alone until the
        // overlay is switched back on and widens the session again.
        if (deps.windState.layer && planes.every((plane) => plane!.tiles === null)) {
          deps.ensureWindGrid(session);
          deps.windState.layer.setWindPlanes(planes[0]!.plane, planes[1]!.plane);
        }
      } else {
        if (slot === deps.primarySlot()) deps.totals.syncPrimaryPalette(slot, session, false);
        slot.layer.setFrame(planes[0]!.plane, sessionCoverage(session, planes[0]!.tiles));
        deps.scheduleLabels(slot, planes[0]!, false);
      }
      slot.displayedReal = session.id;
      slot.shownKey = keys[0]!;
      slot.shownGuns = [];
      frameShown(index);
      return true;
    }
    // Track the first missing plane; when it arrives the frame is retried,
    // which walks desiredKey to the next still-missing plane (if any).
    deps.decodeQueue.desiredKey = keys.find((_, position) => planes[position] === undefined) ?? null;
    for (const [position] of keys.entries()) {
      if (planes[position] !== undefined) continue;
      deps.decodeQueue.request(session, session.variables[position]!, hour);
    }
    frameMissing(index);
    return false;
  }

  /** What follows a primary frame going on screen: the overlays, derived
   * layers and marks catch up to it, and the frames after it are asked for. */
  function frameShown(index: number): void {
    page.activeFrameIndex = index;
    deps.decodeQueue.desiredKey = null;
    deps.syncFrameMarks();
    // The overlays follow the frame that is actually on screen, not the one
    // asked for: a line chart of one hour over a field of another would be
    // the wrong picture, whichever of the two were ahead.
    for (const overlay of deps.overlaySlots()) trySelectOverlayFrame(overlay, index);
    deps.volume.trySelectVolumeOverlay(index);
    deps.trySelectComposite(index);
    deps.trySelectFireDerived(index);
    deps.trySelectThickness(index);
    deps.trySelectFireWind(index);
    deps.requestColumnFrame();
    prefetchNext(index);
    deps.crossSection.frameShown();
  }

  /** While a primary frame is still decoding: the overlays' planes for it
   * are asked for now too, after the primary's, so they are as likely to be
   * there when it lands. */
  function frameMissing(index: number): void {
    for (const overlay of deps.overlaySlots()) requestOverlayDecode(overlay, index);
    deps.volume.requestVolumeOverlayDecode(index);
  }

  /** The overlay's frame offset for a primary frame, or null when its axis has
   * no frame at that lead time. */
  function overlayOffset(slot: RasterSlot, index: number): number | null {
    return deps.slotOffsetForFrame(slot, index);
  }

  /** Show an overlay's plane for the primary frame at `index` if it is
   * decoded; otherwise keep what it has and ask for the plane. A frame that is
   * not on the overlay's axis at all hides the slot: "not decoded yet" and
   * "does not exist" are different — the first is a slightly old chart, the
   * second would be a chart of another hour drawn over this one. */
  function trySelectOverlayFrame(slot: RasterSlot, index: number): void {
    const session = slot.session;
    if (!session) return;
    const offset = overlayOffset(slot, index);
    if (offset === null) {
      slot.layer.setVisible(false);
      slot.wantedKey = null;
      deps.clearLabels(slot);
      if (slot.role === "phase") deps.syncPrecipPhase(index);
      return;
    }
    // A composite (a member of the satellite mosaic showing true colour or
    // dust RGB) is three planes, one per gun, and the layer takes them only
    // together; anything else on an overlay is one plane.
    const variables = session.composite ? session.variables : [session.variable];
    const keys = variables.map((variable) => cacheKey(session, variable, offset));
    const frames = keys.map((key) => cachedFrame(key, session));
    const missing = keys.findIndex((_, at) => !frames[at]);
    if (missing >= 0) {
      // The slot waits on one key at a time: the decode that lands it
      // comes back here and asks for the next.
      slot.wantedKey = keys[missing]!;
      for (const [at, variable] of variables.entries()) {
        if (!frames[at]) deps.decodeQueue.request(session, variable, offset);
      }
      return;
    }
    for (const [at, key] of keys.entries()) {
      deps.planeCache.refresh(key, frames[at]!);
    }
    const frame = frames[0]!;
    ensureSlotGrid(slot, session);
    if (session.composite) {
      const agreed = frames.every((plane) => sameTileRects(frame.tiles, plane!.tiles));
      const planes = frames.map((plane) => plane!.plane);
      slot.layer.setFrame(planes, sessionCoverage(session, agreed ? frame.tiles : session.viewTiles));
    } else {
      slot.layer.setFrame(frame.plane, sessionCoverage(session, frame.tiles));
    }
    slot.layer.setVisible(true);
    slot.displayedReal = session.id;
    slot.shownKey = keys[0]!;
    slot.shownGuns = keys.slice(1);
    slot.wantedKey = null;
    deps.scheduleLabels(slot, frame, false);
    if (slot.role === "phase") deps.syncPrecipPhase(index);
  }

  /** Ask for an overlay's plane for a primary frame without showing anything. */
  function requestOverlayDecode(slot: RasterSlot, index: number): void {
    const session = slot.session;
    const offset = overlayOffset(slot, index);
    if (!session || offset === null) return;
    for (const variable of session.composite ? session.variables : [session.variable]) {
      if (!cachedFrame(cacheKey(session, variable, offset), session))
        deps.decodeQueue.request(session, variable, offset);
    }
  }

  function prefetchNext(index: number): void {
    const session = page.activeSession;
    if (!session || !page.playing) return;
    for (let step = 1; step <= PLAYBACK_DECODE_AHEAD; step += 1) {
      const frame = (index + step) % deps.frameCount();
      const hour = deps.frameOffset(frame);
      const total = deps.totals.accumulationOn(session);
      if (total && !total.range) {
        for (const term of deps.totals.totalTerms(session, frame, total)) {
          if (!cachedFrame(term.key, session)) deps.decodeQueue.request(session, session.variable, term.hour);
        }
      }
      for (const variable of session.variables) {
        const key = cacheKey(session, variable, hour);
        if (!cachedFrame(key, session)) deps.decodeQueue.request(session, variable, hour);
      }
      for (const overlay of deps.overlaySlots()) requestOverlayDecode(overlay, frame);
      deps.volume.requestVolumeOverlayDecode(frame);
      for (const input of deps.compositeSessions()) deps.requestCompositeDecode(input, frame);
    }
  }

  /** Every key a layer on screen draws, which the plane cache's eviction
   * spares: the blend path may still sample them, and wind keeps a u/v pair
   * displayed. */
  function displayedKeys(): Set<string> {
    const displayedKeys = new Set<string>();
    if (page.activeSession && page.activeFrameIndex !== null) {
      for (const variable of page.activeSession.variables) {
        displayedKeys.add(cacheKey(page.activeSession, variable, deps.frameOffset(page.activeFrameIndex)));
      }
    }
    for (const overlay of deps.overlaySlots()) {
      if (overlay.shownKey !== null) displayedKeys.add(overlay.shownKey);
      for (const gun of overlay.shownGuns) displayedKeys.add(gun);
    }
    for (const shown of deps.totalsState.shownKeys) displayedKeys.add(shown);
    for (const shown of deps.composite.shownKeys) displayedKeys.add(shown);
    for (const shown of deps.fireDerived.shownKeys) displayedKeys.add(shown);
    for (const shown of deps.thickness.shownKeys) displayedKeys.add(shown);
    for (const shown of deps.fireWind.shownKeys) displayedKeys.add(shown);
    for (const shown of deps.volumeState.overlay.shownKeys) displayedKeys.add(shown);
    return displayedKeys;
  }

  /** What a landed plane puts on screen. */
  function frameLanded(key: string, frameOffset: number, wanted: boolean): void {
    // Any frame of the range on screen is added as it lands, the one asked
    // for or not: the range does not keep its planes.
    if (deps.totalsState.rangeWanted.has(key) && page.activeVariable && page.requestedFrameIndex !== null) {
      const shown = trySelectFrame(page.requestedFrameIndex);
      if (shown && page.playing) deps.restartCadence(page.requestedFrameIndex);
      return;
    }
    // Display only the newest requested target; stale decodes stay cached.
    if (wanted && page.activeVariable) {
      // A total's missing plane is another frame of the window than the one
      // asked for.
      const index =
        deps.totals.accumulationOn() && page.requestedFrameIndex !== null
          ? page.requestedFrameIndex
          : deps.frameIndexForOffset(frameOffset);
      if (index < 0) return;
      const shown = trySelectFrame(index);
      // A stalled playhead resumes here, off the decode completion, so restart
      // the cadence too: without this the next rAF tick sees a long-expired
      // deadline and steps again immediately — the fast half of the visible
      // fast/slow playback jitter.
      if (shown && page.playing) deps.restartCadence(index);
      return;
    }
    // An overlay's plane for the frame on screen: swap it in now.
    for (const overlay of deps.overlaySlots()) {
      if (overlay.wantedKey === key && page.activeFrameIndex !== null)
        trySelectOverlayFrame(overlay, page.activeFrameIndex);
    }
    if (deps.volumeState.overlay.wantedKeys.has(key) && page.activeFrameIndex !== null)
      deps.volume.trySelectVolumeOverlay(page.activeFrameIndex);
    if (deps.composite.wantedKeys.has(key) && page.activeFrameIndex !== null)
      deps.trySelectComposite(page.activeFrameIndex);
    if (deps.fireDerived.wantedKeys.has(key) && page.activeFrameIndex !== null)
      deps.trySelectFireDerived(page.activeFrameIndex);
    if (deps.thickness.wantedKeys.has(key) && page.activeFrameIndex !== null)
      deps.trySelectThickness(page.activeFrameIndex);
    if (deps.fireWind.wantedKeys.has(key) && page.activeFrameIndex !== null)
      deps.trySelectFireWind(page.activeFrameIndex);
  }

  return {
    blendFrames,
    linesFrames,
    ensureSlotGrid,
    cachedFrame,
    forgetPacked,
    trySelectFrame,
    frameShown,
    frameMissing,
    trySelectOverlayFrame,
    requestOverlayDecode,
    displayedKeys,
    frameLanded,
  };
}

export type FrameSelection = ReturnType<typeof createFrameSelection>;
