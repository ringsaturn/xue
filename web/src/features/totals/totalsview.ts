// The precipitation total on screen (`?accum=`): the windows a rate
// offers, the frames a window or a range sums, the running sums
// (`accumulation.ts` adds them), the palette swapped with the plane it
// colours, and selecting a total's frame or a range's once its planes are
// in. The frame selection (`frameselection.ts`) hands it the primary while
// a total is on.
import type { createDecodeQueue } from "../../app/decodequeue";
import type { createPlaneCache } from "../../app/planecache";
import {
  type Accumulation,
  accumulationPalette,
  accumulationParam,
  accumulationPlan,
  accumulationWindows,
  rangeIndices,
  rangePlan,
  RangeSum,
  rateKind,
  type RateKind,
  type TermPlane,
  type TotalOn,
  windowFits,
  WindowTotals,
} from "./accumulation";
import { type BundleMetadata, DAY_SECONDS, HOUR_SECONDS } from "../../data/manifest";
import { cacheKey } from "../../app/planecache";
import { type RasterSlot } from "../../app/rasterslot";
import { type DecodedFrame, type VariableSession } from "../../app/session";
import { sessionCoverage } from "../../app/sessions";
import type { DerivedFireId } from "../../app/urlstate";
import type { PageState } from "../../app/pagestate";
import type { ViewState } from "../../app/viewstate";

/** What this reads off the page, at call time. */
export interface TotalsDeps {
  readonly cachedFrame: (key: string, session: VariableSession) => DecodedFrame | undefined;
  readonly decodeQueue: Pick<ReturnType<typeof createDecodeQueue>, "desiredKey" | "request">;
  readonly ensureSlotGrid: (slot: RasterSlot, session: VariableSession) => void;
  readonly fireField: () => DerivedFireId | null;
  readonly frameCount: () => number;
  readonly frameLeadSeconds: (index: number) => number;
  readonly frameMissing: (index: number) => void;
  readonly frameOffset: (index: number) => number;
  readonly frameShown: (index: number) => void;
  readonly frameValidTime: (index: number) => number;
  readonly nearestFrameIndex: (seconds: number) => number;
  readonly page: Readonly<Pick<PageState, "activeFrameIndex" | "activeSession" | "metadata" | "requestedFrameIndex">>;
  readonly planeCache: Pick<ReturnType<typeof createPlaneCache>, "capBytes" | "forgetSession" | "get" | "refresh">;
  /** The pinned point, redrawn when the total changes under it. */
  readonly probe: unknown;
  readonly scalarPalette: (session: VariableSession) => Uint8Array;
  readonly scheduleProbeRender: () => void;
  readonly scheduleRetier: () => void;
  readonly setupOn: () => boolean;
  readonly showingObservations: () => boolean;
  readonly slider: HTMLInputElement;
  readonly syncRangeBand: (progress?: number) => void;
  readonly syncUrl: () => void;
  readonly totalsState: TotalsState;
  readonly trySelectFrame: (index: number) => boolean;
  readonly updateVariablePresentation: (session: VariableSession) => void;
  readonly view: ViewState;
}

/** The totals' mutable state, owned by `main.ts` and read by the frame
 * selection (`frameselection.ts`) as well as by this controller. */
export interface TotalsState {
  /** The running sums of each rate session that has drawn a total. */
  windows: WeakMap<VariableSession, WindowTotals>;
  /** The running sums of each rate session that has drawn a range. */
  ranges: WeakMap<VariableSession, RangeSum>;
  /** The range frames whose landing the range on screen waits on. */
  rangeWanted: Set<string>;
  /** Whether the primary layer's palette is the totals' key rather than
   * the field's own: swapped with the plane it colours, so a rate plane is
   * never drawn in the totals' colours, or a total in the rate's, while
   * the other is still decoding. */
  palette: boolean;
  /** The cache keys of the total on screen, kept from eviction like the
   * planes a frame shows. */
  shownKeys: string[];
}

/** Frames of a range decoded ahead of the one being summed. A range keeps
 * nothing resident (`RangeSum` adds each frame as it lands), so this only
 * sizes the pipeline and the cache room for frames still to be added. */
export const RANGE_PIPELINE = 4;

/** One frame of a total's window as the plane cache files it. */
export interface WindowTerm {
  key: string;
  hour: number;
  hours: number;
}

export function createTotals(deps: TotalsDeps) {
  function accumulationOn(session: VariableSession | null = deps.page.activeSession): TotalOn | null {
    const accumulation = deps.view.accumulation;
    if (
      accumulation === null ||
      !session ||
      session !== deps.page.activeSession ||
      deps.fireField() !== null ||
      deps.setupOn()
    )
      return null;
    const offered = offeredWindows(session);
    if (!offered) return null;
    if (accumulation.type === "range") {
      const leads = frameLeads();
      const base = deps.page.metadata ? Date.parse(deps.page.metadata.runTime) : 0;
      const range = rangeIndices(
        leads.map((lead) => base + lead * 1000),
        accumulation,
      );
      if (!range) return null;
      return {
        window: null,
        range,
        span: leads[range.to]! - leads[range.from]!,
        kind: offered.kind,
        frames: RANGE_PIPELINE,
      };
    }
    const window = accumulation.seconds;
    const frames = offered.frames(window);
    return frames !== null ? { window, range: null, span: window, kind: offered.kind, frames } : null;
  }

  /** The windows the primary session offers a total over, each with the
   * frames it reads, or null for a field no total is made of. A window
   * whose frames would not fit in the plane cache beside the playback's own
   * is not offered: gathering it would evict its own planes forever. */
  function offeredWindows(
    session: VariableSession,
  ): { kind: RateKind; windows: Map<number, number>; frames: (window: number) => number | null } | null {
    if (session.chartId !== "prate" || session.vector || session.composite || session.volume) return null;
    const kind = rateKind(session.variable);
    if (kind === null) return null;
    const leads = frameLeads();
    let step = Infinity;
    for (let index = 1; index < leads.length; index += 1) step = Math.min(step, leads[index]! - leads[index - 1]!);
    const grid = session.metadata.grid;
    const frameBytes = grid.width * grid.height;
    // Any window, a preset or one typed in, on the same terms.
    const frames = (window: number): number | null => {
      if (!windowFits(leads, kind, window)) return null;
      const count = Math.ceil(window / step) + 1;
      return (count + 4) * frameBytes <= deps.planeCache.capBytes() ? count : null;
    };
    const windows = new Map<number, number>();
    for (const window of accumulationWindows(leads, kind, deps.showingObservations())) {
      const count = frames(window);
      if (count !== null) windows.set(window, count);
    }
    return { kind, windows, frames };
  }

  /** Frames the total on screen keeps resident behind the playhead. */
  function totalFrames(): number {
    return accumulationOn()?.frames ?? 0;
  }

  /** Every frame's lead seconds on the primary axis, kept per axis. */
  let frameLeadsMemo: { metadata: BundleMetadata; leads: number[] } | null = null;

  function frameLeads(): number[] {
    if (!deps.page.metadata) return [];
    if (frameLeadsMemo?.metadata === deps.page.metadata) return frameLeadsMemo.leads;
    const leads: number[] = [];
    for (let index = 0; index < deps.frameCount(); index += 1) leads.push(deps.frameLeadSeconds(index));
    frameLeadsMemo = { metadata: deps.page.metadata, leads };
    return leads;
  }

  function totalTerms(session: VariableSession, index: number, on: TotalOn): WindowTerm[] {
    const leads = frameLeads();
    const plan = on.range
      ? rangePlan(leads, on.range.from, on.range.to, on.kind)
      : accumulationPlan(leads, index, on.span, on.kind);
    return plan.terms.map((term) => {
      const hour = deps.frameOffset(term.index);
      return { key: cacheKey(session, session.variable, hour), hour, hours: term.hours };
    });
  }

  /** What a range's sum is of: the run, the frames, and the tiles its planes
   * were decoded for. */
  function rangeIdentity(session: VariableSession, range: { from: number; to: number }): string {
    return `${session.metadata.runTime}|${range.from}-${range.to}|${JSON.stringify(session.viewTiles)}`;
  }

  /** The total plane for frame `index`, or null while a plane of its window
   * is not decoded for the view (or a range is not summed yet). */
  function totalPlane(session: VariableSession, index: number, on: TotalOn): Uint8Array | null {
    if (on.range) {
      const sum = deps.totalsState.ranges.get(session);
      if (!sum || sum.identity !== rangeIdentity(session, on.range)) return null;
      return totalTerms(session, index, on).every((term) => sum.has(term.key)) ? sum.plane() : null;
    }
    const planes: TermPlane[] = [];
    for (const term of totalTerms(session, index, on)) {
      const frame = deps.cachedFrame(term.key, session);
      if (!frame) return null;
      planes.push({ key: term.key, plane: frame.plane, hours: term.hours });
    }
    let totals = deps.totalsState.windows.get(session);
    if (!totals) {
      totals = new WindowTotals(session.variable);
      deps.totalsState.windows.set(session, totals);
    }
    const grid = session.metadata.grid;
    return totals.plane(String(index), planes, grid.width * grid.height);
  }

  function syncPrimaryPalette(slot: RasterSlot, session: VariableSession, totals: boolean): void {
    if (deps.totalsState.palette === totals) return;
    deps.totalsState.palette = totals;
    slot.layer.setPalette(totals ? accumulationPalette() : deps.scalarPalette(session));
  }

  /** Show the precipitation total for frame `index` if every frame of its
   * window is decoded; otherwise ask for the missing ones, newest first, and
   * keep the picture on screen meanwhile. */
  function trySelectTotal(session: VariableSession, slot: RasterSlot, index: number, on: TotalOn): boolean {
    const terms = totalTerms(session, index, on);
    deps.totalsState.shownKeys = terms.map((term) => term.key);
    const plane = totalPlane(session, index, on);
    if (plane) {
      for (const term of terms) {
        const frame = deps.planeCache.get(term.key)!;
        deps.planeCache.refresh(term.key, frame);
      }
      showTotalPlane(session, slot, index, plane);
      return true;
    }
    const missing = terms.filter((term) => !deps.cachedFrame(term.key, session)).reverse();
    deps.decodeQueue.desiredKey = missing[0]?.key ?? null;
    for (const term of missing) deps.decodeQueue.request(session, session.variable, term.hour);
    deps.frameMissing(index);
    return false;
  }

  function showTotalPlane(session: VariableSession, slot: RasterSlot, index: number, plane: Uint8Array): void {
    deps.ensureSlotGrid(slot, session);
    syncPrimaryPalette(slot, session, true);
    slot.layer.setFrame(plane, sessionCoverage(session, session.viewTiles));
    slot.displayedReal = session.id;
    slot.shownKey = cacheKey(session, session.variable, deps.frameOffset(index));
    slot.shownGuns = [];
    deps.frameShown(index);
  }

  /** Show the total over a fixed range once every frame of it has been
   * added to its sum; meanwhile add the ones decoded for the view, ask for
   * the rest oldest first, and keep the picture on screen. The playhead
   * moves the overlays, not the total. */
  function trySelectRange(
    session: VariableSession,
    slot: RasterSlot,
    index: number,
    on: TotalOn,
    range: { from: number; to: number },
  ): boolean {
    deps.totalsState.shownKeys = [];
    const grid = session.metadata.grid;
    const cells = grid.width * grid.height;
    const identity = rangeIdentity(session, range);
    let sum = deps.totalsState.ranges.get(session);
    if (!sum || sum.identity !== identity || sum.cells !== cells) {
      sum = new RangeSum(session.variable, identity, cells);
      deps.totalsState.ranges.set(session, sum);
    }
    const terms = totalTerms(session, index, on);
    for (const term of terms) {
      if (sum.has(term.key)) continue;
      const frame = deps.cachedFrame(term.key, session);
      if (frame) sum.add(term.key, frame.plane, term.hours);
    }
    const added = sum;
    const missing = terms.filter((term) => !added.has(term.key));
    deps.totalsState.rangeWanted = new Set(missing.map((term) => term.key));
    deps.syncRangeBand(terms.length > 0 ? sum.count / terms.length : 1);
    if (missing.length === 0) {
      showTotalPlane(session, slot, index, sum.plane());
      return true;
    }
    deps.decodeQueue.desiredKey = missing[0]!.key;
    // The queue holds back what is over its in-flight cap; each landing
    // comes back here and asks for the next.
    for (const term of missing.slice(0, 2 * (RANGE_PIPELINE + 1)))
      deps.decodeQueue.request(session, session.variable, term.hour);
    deps.frameMissing(index);
    return false;
  }

  /** Forget the total on screen, for a primary frame drawn as it is: its
   * keys are no longer spared from eviction, nor its range's landings
   * waited on. */
  function clearShown(): void {
    deps.totalsState.shownKeys = [];
    deps.totalsState.rangeWanted = new Set();
  }

  /** The range RANGE opens: the window on screen's span, or a day (an hour
   * on an observation window), ending at the playhead — or starting there
   * when the axis has no room before it. */
  function defaultRange(): Accumulation | null {
    const count = deps.frameCount();
    if (count < 2) return null;
    const span =
      deps.view.accumulation?.type === "window"
        ? deps.view.accumulation.seconds
        : deps.showingObservations()
          ? HOUR_SECONDS
          : DAY_SECONDS;
    let to = Math.min(count - 1, deps.page.activeFrameIndex ?? Number(deps.slider.value));
    let from = deps.nearestFrameIndex(deps.frameLeadSeconds(to) - span);
    if (from >= to) {
      from = to;
      to = deps.nearestFrameIndex(deps.frameLeadSeconds(from) + span);
    }
    if (from >= to) {
      if (to < count - 1) to += 1;
      else from = to - 1;
    }
    return { type: "range", from: deps.frameValidTime(from), to: deps.frameValidTime(to) };
  }

  function sameAccumulation(a: Accumulation | null, b: Accumulation | null): boolean {
    return (a === null ? null : accumulationParam(a)) === (b === null ? null : accumulationParam(b));
  }

  /** Draw the precipitation as the rate or as the total over a window or a
   * range. */
  function setAccumulation(accumulation: Accumulation | null): void {
    if (sameAccumulation(deps.view.accumulation, accumulation)) return;
    const fromRange = deps.view.accumulation?.type === "range";
    deps.view.accumulation = accumulation;
    deps.totalsState.rangeWanted = new Set();
    deps.syncUrl();
    deps.syncRangeBand();
    const session = deps.page.activeSession;
    if (!session) return;
    // A range keeps nothing resident, so moving one keeps the cache: the
    // frames the two share and still hold are not decoded again.
    if (!(fromRange && accumulation?.type === "range")) deps.planeCache.forgetSession(session.key);
    // Turning a total on or off moves the tier it is drawn on.
    deps.scheduleRetier();
    deps.updateVariablePresentation(session);
    deps.trySelectFrame(deps.page.activeFrameIndex ?? deps.page.requestedFrameIndex ?? Number(deps.slider.value));
    if (deps.probe) deps.scheduleProbeRender();
  }

  return {
    accumulationOn,
    offeredWindows,
    totalFrames,
    frameLeads,
    totalTerms,
    totalPlane,
    syncPrimaryPalette,
    trySelectTotal,
    trySelectRange,
    clearShown,
    defaultRange,
    setAccumulation,
  };
}
