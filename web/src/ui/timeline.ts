/**
 * The transport track's geometry: where the ticks stand and how the strip
 * under them is divided.
 *
 * Both are read off the axis alone — the frames' lead seconds, the run time
 * and the width the strip has — so the arithmetic is testable without a
 * document, and the capsule and the meteogram place their marks from one
 * answer rather than two that have to be kept in step.
 *
 * There are two regimes, and the axis's own span picks between them:
 *
 * - **Short** (up to `LONG_AXIS_DAYS`): every frame is a tick, with the full
 *   height on a day boundary, and the strip names whole forecast days —
 *   every other one once there are more than six, and only where a name
 *   clears the last one written. Every medium-range run is read this way.
 * - **Long** (beyond that): a seasonal run is 1092 frames over 273 days.
 *   One tick per frame would be a thousand hairlines in seven hundred
 *   pixels and a day strip would be nine months of weekday names on top of
 *   each other, so the axis is read one step coarser: one tick per day,
 *   full height on the first day of each month, and a strip segmented by
 *   month rather than by day.
 *
 * A record of years is a third reading, and the caller picks it by handing
 * over each frame's year (`years`): the axis of such a record is nominal
 * (an offset counts years, whatever unit the axis names), so its span says
 * nothing and neither regime above applies. Every frame is a tick, full
 * height on a year divisible by ten, and the strip names the decades.
 *
 * Ticks are laid out evenly by index (the stylesheet spaces them out), and
 * a segment's percent is that of the frame it starts on, so the two agree
 * wherever a day's worth of frames is a fixed number of them — which every
 * axis long enough to be read in months is.
 *
 * Nothing here formats a date. A segment carries the frame its label is
 * read at and, for a month, the `YYYY-MM` it falls in; the caller turns
 * that into text through `Intl` in the locale and the display zone, which
 * is why the month a valid time falls in arrives as a function. A decade
 * carries its year, which is its label in every locale.
 */

const DAY_SECONDS = 86_400;

/** Beyond this many days the axis is read in days and months rather than in
 * frames and days. Six weeks: the longest medium-range run (384 hours) is
 * well inside it, and a seasonal one is far outside, so no live axis sits
 * near the switch and wavers across it. */
export const LONG_AXIS_DAYS = 45;

/** The room the start and horizon labels take at either end of the strip,
 * in pixels of the track: they share the band with the segment labels, so a
 * mark centred inside that room would run into one of them. */
const TRACK_END_LABEL_PX = 48;

/** The room a weekday and day of month need, with the gap to the next. */
const DAY_LABEL_PX = 44;

/** The room a month name needs. Mono at 10px: three or four letters, or a
 * month and a year where the year turns over. */
const MONTH_LABEL_PX = 42;

/** The room a decade's four digits need, with the gap to the next. */
const DECADE_LABEL_PX = 34;

/** The years between two full-height ticks of a record of years. */
const DECADE_YEARS = 10;

interface TimelineTick {
  /** The frame the tick stands on. */
  index: number;
  /** Drawn full height: a day boundary on a short axis, the first day of a
   * month on a long one, a year divisible by ten on a record of years. */
  major: boolean;
}

interface SegmentBase {
  /** The frame the segment's label is read at. */
  index: number;
  /** Where the label sits along the track, in percent of its width. */
  percent: number;
  /** Whether the strip has room for the label clear of its two end labels.
   * The capsule draws the marks that fit; the meteogram, whose header has
   * the whole width to itself, draws them all. */
  labelled: boolean;
}

/** One whole forecast day from the run time. */
interface TimelineDaySegment extends SegmentBase {
  kind: "day";
  day: number;
}

/** One calendar month of the axis, as a span rather than a boundary. */
export interface TimelineMonthSegment extends SegmentBase {
  kind: "month";
  /** `YYYY-MM` in the zone the strip is read in. */
  month: string;
  /** Whether this month starts a year the month before it was not in — the
   * label carries the year there and nowhere else. */
  yearChanged: boolean;
  startPercent: number;
  endPercent: number;
}

/** A decade of a record of years, marked on the frame it starts on. */
export interface TimelineDecadeSegment extends SegmentBase {
  kind: "decade";
  /** The year the mark stands on, divisible by ten. */
  year: number;
}

export type TimelineSegment = TimelineDaySegment | TimelineMonthSegment | TimelineDecadeSegment;

export interface TimelinePlan {
  /** True once the axis is past `LONG_AXIS_DAYS` and read in months. */
  long: boolean;
  /** True on a record of years: a tick a year, a strip of decades. */
  yearly: boolean;
  ticks: TimelineTick[];
  segments: TimelineSegment[];
}

interface TimelineInput {
  /** Seconds from the run time to each frame, in frame order. */
  leadSeconds: readonly number[];
  /** The run time as a millisecond epoch: a frame's valid time is this plus
   * its lead. */
  runTime: number;
  /** The track's width in CSS pixels — what decides which labels fit. */
  trackWidth: number;
  /** The month a valid time falls in, `YYYY-MM` in the display zone.
   * Defaults to UTC, which is what a test wants and never what the shell
   * passes. */
  monthKey?: (validTime: number) => string;
  /** Each frame's year on a record of years, in frame order. Given, the
   * track is read in years and decades and the leads are not read at all:
   * on such a record they are nominal. */
  years?: readonly number[] | null;
}

const EMPTY: TimelinePlan = { long: false, yearly: false, ticks: [], segments: [] };

function utcMonthKey(validTime: number): string {
  return new Date(validTime).toISOString().slice(0, 7);
}

/** The track's ticks and strip segments for one axis. */
export function timelinePlan(input: TimelineInput): TimelinePlan {
  if (input.years) return yearlyPlan(input.years, input.trackWidth);
  const leads = input.leadSeconds;
  if (leads.length === 0) return EMPTY;
  const span = (leads[leads.length - 1]! - leads[0]!) / DAY_SECONDS;
  return span > LONG_AXIS_DAYS ? longPlan(input) : shortPlan(input);
}

/** Where a frame sits along the track: the ticks are laid out evenly by
 * index, so the strip is too. */
function percentOf(index: number, count: number): number {
  return count > 1 ? (index / (count - 1)) * 100 : 0;
}

/** The share of the track one label needs, floored so a width that has not
 * been measured yet cannot make everything fit. */
function labelPercent(pixels: number, trackWidth: number): number {
  return (pixels / Math.max(1, trackWidth)) * 100;
}

function shortPlan(input: TimelineInput): TimelinePlan {
  const leads = input.leadSeconds;
  const count = leads.length;
  const ticks = leads.map((lead, index) => ({ index, major: lead % DAY_SECONDS === 0 }));

  // A day mark stands on the frame whose lead is exactly that many days
  // out; a step that never lands on the boundary leaves the day unmarked.
  const byLead = new Map<number, number>();
  leads.forEach((lead, index) => {
    if (!byLead.has(lead)) byLead.set(lead, index);
  });
  const days = Math.floor(leads[count - 1]! / DAY_SECONDS);
  // Sixteen marks on a 384-hour run would collide, so a long axis names every
  // other day.
  const stride = days > 6 ? 2 : 1;
  const edge = Math.max(4, labelPercent(TRACK_END_LABEL_PX, input.trackWidth));
  // Days are not evenly spaced where the step coarsens: the tail's crowd
  // together, so a mark also has to clear the last one named.
  const room = labelPercent(DAY_LABEL_PX, input.trackWidth);
  let written = -Infinity;
  const segments: TimelineSegment[] = [];
  for (let day = stride; day <= days; day += stride) {
    const index = byLead.get(day * DAY_SECONDS);
    if (index === undefined) continue;
    const percent = percentOf(index, count);
    // The ends of the strip already name the start and the horizon.
    const labelled = percent >= edge && percent <= 100 - edge && percent - written >= room;
    if (labelled) written = percent;
    segments.push({ kind: "day", index, day, percent, labelled });
  }
  return { long: false, yearly: false, ticks, segments };
}

function longPlan(input: TimelineInput): TimelinePlan {
  const leads = input.leadSeconds;
  const count = leads.length;
  const monthKey = input.monthKey ?? utcMonthKey;
  const keyAt = (index: number): string => monthKey(input.runTime + leads[index]! * 1000);

  // One tick a day: the first frame of each day the axis covers, so a step
  // that straddles midnight still leaves exactly one.
  const ticks: TimelineTick[] = [];
  let lastDay: number | null = null;
  let lastTickMonth: string | null = null;
  for (let index = 0; index < count; index += 1) {
    const day = Math.floor(leads[index]! / DAY_SECONDS);
    if (day === lastDay) continue;
    lastDay = day;
    const month = keyAt(index);
    ticks.push({ index, major: lastTickMonth !== null && month !== lastTickMonth });
    lastTickMonth = month;
  }

  // The strip's segments: each month's own share of the track, from the
  // first frame that falls in it to the first frame of the next.
  const starts: { index: number; month: string }[] = [];
  let lastMonth: string | null = null;
  for (let index = 0; index < count; index += 1) {
    const month = keyAt(index);
    if (month === lastMonth) continue;
    lastMonth = month;
    starts.push({ index, month });
  }
  const edge = Math.max(4, labelPercent(TRACK_END_LABEL_PX, input.trackWidth));
  const room = labelPercent(MONTH_LABEL_PX, input.trackWidth);
  // Left to right, naming a month whose label fits inside its own span once
  // the end labels have taken their room, and only where it clears the last
  // name written. So a desktop strip carries all nine months of a seasonal
  // run and a phone carries every second or third, the way the day strip
  // thins to every other day — and a sliver of a month the run merely
  // reaches into goes unnamed rather than sitting over its neighbour.
  let written = -Infinity;
  const segments: TimelineSegment[] = starts.map((start, position) => {
    const next = starts[position + 1];
    const startPercent = percentOf(start.index, count);
    const endPercent = next ? percentOf(next.index, count) : 100;
    const from = Math.max(startPercent, edge);
    const to = Math.min(endPercent, 100 - edge);
    const percent = (from + to) / 2;
    const labelled = to > from && percent - written >= room;
    if (labelled) written = percent;
    const previous = starts[position - 1];
    return {
      kind: "month",
      index: start.index,
      month: start.month,
      yearChanged: previous !== undefined && start.month.slice(0, 4) !== previous.month.slice(0, 4),
      startPercent,
      endPercent,
      percent,
      labelled,
    };
  });
  return { long: true, yearly: false, ticks, segments };
}

function yearlyPlan(years: readonly number[], trackWidth: number): TimelinePlan {
  const count = years.length;
  if (count === 0) return { ...EMPTY, yearly: true };
  const decade = (year: number): boolean => year % DECADE_YEARS === 0;
  const ticks = years.map((year, index) => ({ index, major: decade(year) }));
  const edge = Math.max(4, labelPercent(TRACK_END_LABEL_PX, trackWidth));
  const room = labelPercent(DECADE_LABEL_PX, trackWidth);
  // A decade is named on its own tick, where it clears the two end labels
  // (which name the first and the last year) and the last decade written,
  // so a strip too narrow for every decade names every second or third.
  let written = -Infinity;
  const segments: TimelineSegment[] = [];
  years.forEach((year, index) => {
    if (!decade(year)) return;
    const percent = percentOf(index, count);
    const labelled = percent >= edge && percent <= 100 - edge && percent - written >= room;
    if (labelled) written = percent;
    segments.push({ kind: "decade", index, year, percent, labelled });
  });
  return { long: false, yearly: true, ticks, segments };
}
