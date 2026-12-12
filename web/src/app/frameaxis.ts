// The primary axis: its frames as offsets, lead seconds and valid times,
// memoized on the time block, the hold each frame plays for, which kind of
// dataset reads it (a forecast, observations, a nowcast, a record of days or
// of years, a case replaying a forecast) and the readouts written from it.
import {
  axisUnitSeconds,
  type BundleMetadata,
  frameOffsets,
  HOUR_SECONDS,
  isNowcastModel,
  isObservationModel,
} from "../data/manifest";
import { frameDwellScales, loopDwellUnits } from "../ui/playback";
import { displayZone, formatClockStamp } from "../ui/timezone";
import type { PageState } from "./pagestate";

/** What this reads off the page, at call time. */
export interface FrameAxisDeps {
  /** The frames the axis has before a manifest is read. */
  readonly FRAME_COUNT: number;
  readonly formatCompactDate: (value: number) => string;
  readonly formatGibsDay: (index: number) => string;
  /** Wall-clock time one shortest-step frame holds at the rate chosen. */
  readonly frameIntervalMs: number;
  readonly imageryMode: () => boolean;
  readonly page: Readonly<Pick<PageState, "activeCase" | "metadata" | "selectedModelId">>;
}

/** The UTC day of the year, 1 to 366. */
export function dayOfYear(validTime: number): number {
  const day = new Date(validTime);
  return Math.floor((validTime - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
}

/** A frame's UTC day, `2010-05-01`. */
export function formatUtcDay(validTime: number): string {
  return new Date(validTime).toISOString().slice(0, 10);
}

/** A frame's year on a record of years (`timeline: "yearly"`): the UTC year
 * of the run time plus the frame's offset, in axis units. A bundle's unit is
 * an hour at most and its offsets sixteen bits, so an axis cannot span years:
 * on such a record it is nominal, and the instant an offset would be on a
 * forecast's axis is read by no readout. */
export function recordYear(runTime: string, offset: number): number {
  return new Date(runTime).getUTCFullYear() + offset;
}

/** How far a nowcast frame lies ahead of the clock, as an instrument code
 * (" · +42M"); empty for a frame already past. */
export function formatAheadOfClock(validTime: number): string {
  const minutes = Math.round((validTime - Date.now()) / 60_000);
  return minutes > 0 ? ` · +${minutes}M` : "";
}

export function createFrameAxis(deps: FrameAxisDeps) {
  function frameCount(): number {
    return deps.page.metadata?.time.frameCount ?? deps.FRAME_COUNT;
  }

  /** Whether the open session's axis holds a single frame — a static field
   * (the model terrain), which has nothing to scrub or play. The transport is
   * disabled rather than left as a dead slider and a PLAY button that cannot
   * advance. */
  function isStaticAxis(): boolean {
    return frameCount() <= 1;
  }

  // The active session's materialized frame-offset axis. Non-uniform axes
  // (a GFS run goes 3-hourly past f120; the radar mosaic has gaps) make
  // index<->offset conversions table lookups, so both are memoized on the
  // time-block identity, along with the seconds one offset unit is worth.
  let frameOffsetsSource: BundleMetadata["time"] | null = null;

  let frameOffsetsCache: number[] = [];

  let frameUnitSeconds = HOUR_SECONDS;

  let frameScalesCache: number[] = [];

  let frameIndexCache = new Map<number, number>();

  function frameAxis(): number[] {
    const time = deps.page.metadata?.time;
    if (!time) return [];
    if (time !== frameOffsetsSource) {
      frameOffsetsSource = time;
      frameOffsetsCache = frameOffsets(time);
      frameUnitSeconds = axisUnitSeconds(time);
      frameScalesCache = frameDwellScales(frameOffsetsCache);
      frameIndexCache = new Map(frameOffsetsCache.map((offset, index) => [offset, index]));
    }
    return frameOffsetsCache;
  }

  /** Wall-clock hold for the frame at `index`: the selected rate paces the
   * axis's shortest step, and a longer step holds proportionally longer so
   * forecast time keeps one apparent speed across the mixed-step tail. */
  function frameHoldMs(index: number): number {
    frameAxis();
    return deps.frameIntervalMs * (frameScalesCache[index] ?? 1);
  }

  /** The loop's length in frame intervals — 209 GFS frames cost 384 of them. */
  function loopUnits(): number {
    frameAxis();
    return loopDwellUnits(frameScalesCache);
  }

  /** Whether the dataset on screen is observations rather than a forecast.
   * A radar mosaic has no run cycle and no lead time: its runTime is only
   * where the window starts, each frame is an observation, and the timeline
   * reads as the observation's clock time rather than a forecast hour. */
  function showingObservations(): boolean {
    return isObservationModel(deps.page.activeCase ? deps.page.activeCase.modelId : deps.page.selectedModelId);
  }

  /** Whether the case on screen is a record of days (`timeline: "daily"`):
   * each frame is read by its UTC date, not by a lead from a cycle nor by a
   * clock in the display zone — a day is not an instant. */
  function showingDailyRecord(): boolean {
    return deps.page.activeCase?.timeline === "daily";
  }

  /** Whether the case on screen is a record of years (`timeline: "yearly"`):
   * each frame is a calendar year, named by `recordYear` and never by the
   * valid time its offset would have on a forecast's axis. */
  function showingYearlyRecord(): boolean {
    return deps.page.activeCase?.timeline === "yearly";
  }

  /** Whether the case on screen is a record, of days or of years: it has no
   * cycle to stamp, to pick or to set beside another. */
  function showingRecord(): boolean {
    return showingDailyRecord() || showingYearlyRecord();
  }

  /** Whether the observation window on screen runs ahead of the clock — a
   * nowcast whose newest frames are the near future (`leadsClock`). */
  function showingNowcast(): boolean {
    return isNowcastModel(deps.page.activeCase ? deps.page.activeCase.modelId : deps.page.selectedModelId);
  }

  /** Whether the case on screen replays a forecast run. Its frames are read
   * by their valid time, the event's own clock, the lead left to the
   * tooltip: a reader follows the event, not the run. */
  function showingCaseForecast(): boolean {
    return deps.page.activeCase !== null && !showingObservations() && !showingRecord();
  }

  /** The frame's key on its bundle's axis — what the index and the decoders
   * address a plane by. */
  function frameOffset(index: number): number {
    const offsets = frameAxis();
    return offsets.length ? (offsets[index] ?? index) : index;
  }

  /** Seconds from the run time to the frame at `index`. */
  function frameLeadSeconds(index: number): number {
    frameAxis();
    return frameOffset(index) * frameUnitSeconds;
  }

  /** Frame index of an exact offset on the active axis, or -1. */
  function frameIndexForOffset(offset: number): number {
    frameAxis();
    return deps.page.metadata ? (frameIndexCache.get(offset) ?? -1) : offset;
  }

  /** The frame whose lead time is nearest to `seconds` (ties go earlier). */
  function nearestFrameIndex(seconds: number): number {
    const offsets = frameAxis();
    if (offsets.length === 0) return 0;
    let best = 0;
    for (let index = 1; index < offsets.length; index += 1) {
      if (Math.abs(frameLeadSeconds(index) - seconds) < Math.abs(frameLeadSeconds(best) - seconds)) best = index;
    }
    return best;
  }

  function frameValidTime(index: number): number {
    const base = deps.page.metadata ? Date.parse(deps.page.metadata.runTime) : 0;
    return base + frameLeadSeconds(index) * 1000;
  }

  /** The frame whose valid time is nearest to `validTime` (a millisecond
   * epoch), on the active axis — how a playhead keeps its place across runs
   * whose run times differ. */
  function nearestFrameIndexForValidTime(validTime: number): number {
    const base = deps.page.metadata ? Date.parse(deps.page.metadata.runTime) : 0;
    return nearestFrameIndex((validTime - base) / 1000);
  }

  /** The year of the frame at `index` on a record of years, as the readouts
   * write it; a dash before the record's metadata is read. */
  function formatYear(index: number): string {
    const runTime = deps.page.metadata?.runTime;
    return runTime === undefined ? "--" : String(recordYear(runTime, frameOffset(index)));
  }

  /** Each frame's year on a record of years, in frame order; null on every
   * other axis, and before the record's metadata is read. */
  function frameYears(): number[] | null {
    const runTime = deps.page.metadata?.runTime;
    if (!showingYearlyRecord() || runTime === undefined) return null;
    return frameAxis().map((offset) => recordYear(runTime, offset));
  }

  /** The instrument readout. A forecast reads as the forecast hour it has
   * always been ("F058"; a sub-hourly axis carries the minutes too,
   * "F058:06"). An observation has no run to count from, so it reads as the
   * frame's clock time in the display zone ("09:50"). A record reads as the
   * frame's UTC day ("2010-05-01") or its year ("2024"). */
  function formatLead(index: number): string {
    // A day's picture is named by its UTC day.
    if (deps.imageryMode()) return deps.formatGibsDay(index);
    if (showingYearlyRecord()) return formatYear(index);
    if (showingDailyRecord()) return formatUtcDay(frameValidTime(index));
    if (showingObservations()) return formatClockStamp(frameValidTime(index), displayZone);
    const seconds = frameLeadSeconds(index);
    const hours = Math.floor(seconds / HOUR_SECONDS);
    const label = `F${String(hours).padStart(3, "0")}`;
    const minutes = Math.floor((seconds % HOUR_SECONDS) / 60);
    return minutes === 0 && frameUnitSeconds >= HOUR_SECONDS ? label : `${label}:${String(minutes).padStart(2, "0")}`;
  }

  /** The readout with the frame's date beside it, for the tooltip and the
   * probe: a forecast's hour and valid time, an observation's stamp alone
   * (its readout is already that stamp's clock), a year of a record of years
   * alone (a year has no zone to name). */
  function frameStampLine(index: number): string {
    if (deps.imageryMode()) return `${deps.formatGibsDay(index)} UTC`;
    if (showingYearlyRecord()) return formatYear(index);
    if (showingDailyRecord()) return `${formatUtcDay(frameValidTime(index))} UTC`;
    const stamp = deps.formatCompactDate(frameValidTime(index));
    if (showingNowcast()) return `${stamp}${formatAheadOfClock(frameValidTime(index))}`;
    return showingObservations() ? stamp : `${formatLead(index)} · ${stamp}`;
  }

  return {
    frameCount,
    isStaticAxis,
    frameAxis,
    frameHoldMs,
    loopUnits,
    showingObservations,
    showingDailyRecord,
    showingYearlyRecord,
    showingRecord,
    showingNowcast,
    showingCaseForecast,
    frameOffset,
    frameLeadSeconds,
    frameIndexForOffset,
    nearestFrameIndex,
    frameValidTime,
    nearestFrameIndexForValidTime,
    frameYears,
    formatLead,
    frameStampLine,
  };
}
