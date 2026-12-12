// The track under the capsule: its ticks and the strip of days, months or
// decades below them (`timeline.ts` lays them out), the "now" mark on a forecast
// axis, and the range a total is drawn over — dragged out on the track,
// shown as a band. Wired up by `main.ts`.

import { DAY_SECONDS, HOUR_SECONDS } from "../data/manifest";
import type { Accumulation, TotalOn } from "../features/totals/accumulation";
import { intlLocale } from "../ui/i18n/i18n";
import { type TimelineSegment, timelinePlan } from "../ui/timeline";
import { displayZone, formatMonthMark, monthKey } from "../ui/timezone";
import type { PageState } from "./pagestate";
import type { VariableSession } from "./session";

/** What this reads off the page, at call time. */
export interface TimelineViewDeps {
  /** The frames the track shows before a manifest is read. */
  readonly FRAME_COUNT: number;
  readonly accumulationOn: (session?: VariableSession | null) => TotalOn | null;
  readonly forecastDays: HTMLElement;
  readonly formatDayMark: (value: number) => string;
  readonly frameAxis: () => number[];
  readonly frameCount: () => number;
  readonly frameLeadSeconds: (index: number) => number;
  readonly frameValidTime: (index: number) => number;
  /** Each frame's year on a record of years, null on every other axis. */
  readonly frameYears: () => number[] | null;
  readonly nearestFrameIndex: (seconds: number) => number;
  readonly page: Readonly<Pick<PageState, "activeFrameIndex" | "metadata">> & Pick<PageState, "timeline">;
  readonly setAccumulation: (accumulation: Accumulation | null) => void;
  readonly showingNowcast: () => boolean;
  readonly slider: HTMLInputElement;
  readonly tickMarks: HTMLElement;
  readonly trackNow: HTMLElement;
  readonly trackRange: HTMLElement;
}

/** A drag on the track while a range is the total. `span` drags out a new
 * range, or moves one end, from `anchor`; `move` slides the whole range by
 * the frames between where it was grabbed and where the pointer is now.
 * Either waits (null) until the slider has taken the pointer's frame, and
 * `end` / `at` stay null until the pointer has moved off it. */
export type RangeDrag =
  | { mode: "span"; anchor: number | null; end: number | null }
  | { mode: "move"; grab: number | null; at: number | null; range: { from: number; to: number } };

/** The pointer that grabs a range's end within this many pixels moves that
 * end; inside the band it moves the whole range; anywhere else it drags
 * out a new one. */
export const RANGE_EDGE_PX = 10;

export function createTimelineView(deps: TimelineViewDeps) {
  /** The playhead has passed every tick standing on a frame at or before it. */
  function updateTicks(selected: number): void {
    const ticks = deps.page.timeline.ticks;
    [...deps.tickMarks.children].forEach((element, position) =>
      element.classList.toggle("is-active", (ticks[position]?.index ?? position) <= selected),
    );
  }

  /** Rebuild the ticks, the strip and the marks' active state from the axis.
   * One entry point for all of it: the two strips are laid out from a single
   * plan, so they cannot disagree about where a boundary is. */
  function buildTimeline(): void {
    const axis = deps.frameAxis();
    deps.page.timeline = timelinePlan({
      leadSeconds: axis.map((_, index) => deps.frameLeadSeconds(index)),
      runTime: deps.page.metadata ? Date.parse(deps.page.metadata.runTime) : 0,
      trackWidth: deps.forecastDays.clientWidth || 680,
      monthKey: (validTime) => monthKey(validTime, displayZone),
      years: deps.frameYears(),
    });
    buildTicks();
    buildForecastDays();
    updateTicks(deps.page.activeFrameIndex ?? Number(deps.slider.value));
    placeNowMark();
  }

  /** On a nowcast, a hairline where the clock falls on the track: frames to
   * its right are the near future. The ticks are spaced by index, so the
   * mark sits between the two frames that straddle now, in proportion to
   * their valid times. Hidden on every other dataset and whenever now is
   * outside the window. */
  function placeNowMark(): void {
    const count = deps.page.metadata ? deps.frameCount() : 0;
    const now = Date.now();
    let position: number | null = null;
    if (deps.showingNowcast() && count > 1) {
      for (let index = 0; index < count - 1; index += 1) {
        const from = deps.frameValidTime(index);
        const to = deps.frameValidTime(index + 1);
        if (now >= from && now <= to) {
          position = index + (to > from ? (now - from) / (to - from) : 0);
          break;
        }
      }
    }
    deps.trackNow.hidden = position === null;
    if (position !== null) deps.trackNow.style.left = `${((position / (count - 1)) * 100).toFixed(2)}%`;
  }

  let rangeDrag: RangeDrag | null = null;

  /** What a press at `clientX` on the track would grab of the range on
   * screen: one of its ends (the other is the anchor), its body, or nothing. */
  function rangeGrip(
    clientX: number,
    range: { from: number; to: number },
  ): { kind: "end"; anchor: number } | { kind: "body" } | null {
    const rect = deps.slider.getBoundingClientRect();
    const last = Math.max(1, deps.frameCount() - 1);
    const x = clientX - rect.left;
    const from = (range.from / last) * rect.width;
    const to = (range.to / last) * rect.width;
    if (Math.abs(x - from) <= RANGE_EDGE_PX) return { kind: "end", anchor: range.to };
    if (Math.abs(x - to) <= RANGE_EDGE_PX) return { kind: "end", anchor: range.from };
    return x > from && x < to ? { kind: "body" } : null;
  }

  /** While a range is the total on screen, pressing the track starts a drag:
   * on one of its ends, that end moves; inside it, the whole range slides,
   * keeping its length in hours; elsewhere a new range runs from there. A
   * press that does not move only moves the playhead. */
  function startRangeDrag(event: PointerEvent): void {
    rangeDrag = null;
    const range = deps.accumulationOn()?.range;
    if (!range) return;
    const grip = rangeGrip(event.clientX, range);
    const drag: RangeDrag =
      grip?.kind === "body"
        ? { mode: "move", grab: null, at: null, range: { ...range } }
        : { mode: "span", anchor: grip?.kind === "end" ? grip.anchor : null, end: null };
    rangeDrag = drag;
    // A press on the thumb itself moves no value, so no input says where it
    // started: read it once the press has been handled.
    setTimeout(() => {
      if (rangeDrag !== drag) return;
      if (drag.mode === "move") drag.grab ??= Number(deps.slider.value);
      else drag.anchor ??= Number(deps.slider.value);
    }, 0);
  }

  function extendRangeDrag(): void {
    const drag = rangeDrag;
    if (!drag) return;
    const value = Number(deps.slider.value);
    if (drag.mode === "move") {
      if (drag.grab === null) drag.grab = value;
      else drag.at = value;
    } else if (drag.anchor === null) drag.anchor = value;
    else drag.end = value;
    syncRangeBand();
  }

  /** `range` slid by `delta` frames, its length kept in hours (the axis may
   * coarsen past a lead, so not in frames) and held inside the axis. */
  function slidRange(range: { from: number; to: number }, delta: number): { from: number; to: number } | null {
    const last = deps.frameCount() - 1;
    if (last < 1) return null;
    const span = deps.frameLeadSeconds(range.to) - deps.frameLeadSeconds(range.from);
    let from = Math.max(0, Math.min(last, range.from + delta));
    let to = deps.nearestFrameIndex(deps.frameLeadSeconds(from) + span);
    if (deps.frameLeadSeconds(from) + span > deps.frameLeadSeconds(last)) {
      to = last;
      from = deps.nearestFrameIndex(deps.frameLeadSeconds(last) - span);
    }
    if (from >= to) from = Math.max(0, to - 1);
    return from < to ? { from, to } : null;
  }

  /** The range a drag in progress would set, or null while it sets none. */
  function draggedRange(): { from: number; to: number } | null {
    const drag = rangeDrag;
    if (!drag) return null;
    if (drag.mode === "move") {
      return drag.grab !== null && drag.at !== null && drag.at !== drag.grab
        ? slidRange(drag.range, drag.at - drag.grab)
        : null;
    }
    return drag.anchor !== null && drag.end !== null && drag.end !== drag.anchor
      ? { from: Math.min(drag.anchor, drag.end), to: Math.max(drag.anchor, drag.end) }
      : null;
  }

  function endRangeDrag(): void {
    const range = draggedRange();
    rangeDrag = null;
    if (range) {
      deps.setAccumulation({ type: "range", from: deps.frameValidTime(range.from), to: deps.frameValidTime(range.to) });
      return;
    }
    syncRangeBand();
  }

  /** The track's cursor over a range: a hand over its body, the resize
   * arrows on its ends, the slider's own anywhere else. */
  function syncRangeCursor(event: PointerEvent): void {
    if (rangeDrag?.mode === "move") {
      deps.slider.style.cursor = "grabbing";
      return;
    }
    const range = deps.accumulationOn()?.range;
    const grip = range ? rangeGrip(event.clientX, range) : null;
    deps.slider.style.cursor = grip?.kind === "body" ? "grab" : grip?.kind === "end" ? "col-resize" : "";
  }

  /** How much of the range on screen is summed, kept for the band between
   * the calls that know it. */
  let rangeProgress = 1;

  /** The band over the track that marks the range on screen — or the one
   * being dragged out — filled as far as its frames have been summed. */
  function syncRangeBand(progress?: number): void {
    if (progress !== undefined) rangeProgress = progress;
    const shown = deps.accumulationOn()?.range ?? null;
    const dragged = draggedRange();
    const range = dragged ?? shown;
    deps.trackRange.hidden = range === null;
    if (!range) return;
    const last = Math.max(1, deps.frameCount() - 1);
    deps.trackRange.style.left = `${((range.from / last) * 100).toFixed(2)}%`;
    deps.trackRange.style.width = `${(((range.to - range.from) / last) * 100).toFixed(2)}%`;
    deps.trackRange.classList.toggle("is-dragging", dragged !== null);
    deps.trackRange.style.setProperty("--range-progress", `${((dragged ? 1 : rangeProgress) * 100).toFixed(1)}%`);
  }

  /** One `<i>` per tick. On an axis of days that is one per frame, with the
   * full height on a day boundary; on a seasonal one it is one per day, full
   * height on the first of each month — a thousand hairlines in seven hundred
   * pixels is a smear, and it would also cost a class toggle apiece on every
   * step of the playhead. A record of years has one per year, full height on
   * a year divisible by ten. */
  function buildTicks(): void {
    deps.tickMarks.replaceChildren();
    for (const tick of deps.page.timeline.ticks) {
      const element = document.createElement("i");
      element.className = tick.major ? "major" : "";
      deps.tickMarks.append(element);
    }
  }

  /** The track before a run has loaded: an hourly axis of the default length,
   * so the capsule is a track rather than an empty box while the manifest is
   * in flight. Ticks only — there is no run time yet to name a day by. */
  function buildPlaceholderTicks(): void {
    const plan = timelinePlan({
      leadSeconds: [...Array(deps.FRAME_COUNT).keys()].map((index) => index * HOUR_SECONDS),
      runTime: 0,
      trackWidth: deps.forecastDays.clientWidth || 680,
    });
    deps.page.timeline = { ...plan, segments: [] };
    buildTicks();
  }

  /** The label a strip segment carries: a weekday and day of month on a day
   * boundary, the month's own name on a month — with the year where the strip
   * has just crossed into one — and the year a decade starts on. */
  function segmentLabel(segment: TimelineSegment): string {
    if (segment.kind === "decade") return String(segment.year);
    const valid = deps.frameValidTime(segment.index);
    return segment.kind === "day"
      ? deps.formatDayMark(valid)
      : formatMonthMark(valid, displayZone, intlLocale, segment.yearChanged);
  }

  /** The strip under the ticks: day boundaries on an axis of days, each at
   * the fraction of the axis its frame falls on, month names centred in
   * their own segment on a seasonal one, and decades on their own ticks on a
   * record of years. A mark that would run into the start or the horizon at
   * the ends of the same strip is dropped, since those already name both.
   * Leaves the active mark where the playhead is. */
  function buildForecastDays(): void {
    deps.forecastDays.replaceChildren();
    for (const segment of deps.page.timeline.segments) {
      if (!segment.labelled) continue;
      const mark = document.createElement("time");
      mark.className = "forecast-day";
      mark.dataset.index = String(segment.index);
      if (segment.kind === "day") mark.dataset.day = String(segment.day);
      mark.style.left = `${segment.percent.toFixed(2)}%`;
      // A decade's frame has no instant: its mark is dated by the year.
      mark.dateTime =
        segment.kind === "decade" ? String(segment.year) : new Date(deps.frameValidTime(segment.index)).toISOString();
      mark.textContent = segmentLabel(segment);
      deps.forecastDays.append(mark);
    }
    updateForecastDay(deps.page.activeFrameIndex ?? Number(deps.slider.value));
  }

  function updateForecastDay(frameIndex: number): void {
    const marks = [...deps.forecastDays.children] as HTMLElement[];
    let active: HTMLElement | null;
    if (deps.page.timeline.yearly) {
      // A decade mark stands where its decade starts: the playhead belongs to
      // the last one it has reached, and to none in the years before the
      // first mark the strip had room for.
      active = marks.filter((mark) => Number(mark.dataset.index) <= frameIndex).at(-1) ?? null;
    } else if (deps.page.timeline.long) {
      // A month is a span, so the playhead belongs to the segment it is
      // inside — the last one it has reached, and the first while it is still
      // in the partial month a run starts in, which is too narrow to name.
      active = marks.filter((mark) => Number(mark.dataset.index) <= frameIndex).at(-1) ?? marks[0] ?? null;
    } else {
      // A day mark is a boundary: the playhead belongs to the first one it
      // has not passed yet — the day it is running into — and to the last
      // once it is past all of them.
      const day = Math.ceil(deps.frameLeadSeconds(frameIndex) / DAY_SECONDS);
      active = marks.find((mark) => Number(mark.dataset.day) >= day) ?? marks.at(-1) ?? null;
    }
    for (const mark of marks) {
      const on = mark === active;
      mark.classList.toggle("is-active", on);
      if (on) mark.setAttribute("aria-current", "step");
      else mark.removeAttribute("aria-current");
    }
  }

  /** A drag the browser took away: the band as the view has it. */
  function cancelRangeDrag(): void {
    rangeDrag = null;
    syncRangeBand();
  }

  return {
    updateTicks,
    buildTimeline,
    placeNowMark,
    startRangeDrag,
    extendRangeDrag,
    endRangeDrag,
    syncRangeCursor,
    cancelRangeDrag,
    syncRangeBand,
    buildPlaceholderTicks,
    segmentLabel,
    updateForecastDay,
  };
}
