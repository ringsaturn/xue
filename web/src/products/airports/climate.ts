/** What a day usually reads at an airport (`docs/airport-climate.md`),
 * as the airport pages show it: where the newest report stands among ten
 * years' reports at its hour around its date, the day's line over the
 * percentile bands, and the year's twelve months. Arithmetic and SVG
 * strings; no DOM and no requests, so the page build draws the year chart
 * with it too. */

import type { Metar } from "../stations/schema";
import { DEFAULT_WIDTH, PLOT_LEFT, PLOT_RIGHT_MARGIN } from "./fit";
import { fill, type LiveWords } from "./pages";
import { localDay } from "./today";

/** An airport's climate read from the store, °C, NaN where the reports are
 * too few. */
export interface AirportClimate {
  quantiles: readonly number[];
  /** `[quantile, hour, day]`. */
  temperature: Float32Array;
  /** `[hour, day]`. */
  count: Uint8Array;
  /** `[high | low, day]`. */
  dailyMean: Float32Array;
}

const HOURS = 24;
const DAYS = 365;
/** Days either side of a day that count for it. */
const HALF_WINDOW = 7;
/** The band is drawn when at least this many of the day's hours have one. */
const MIN_BAND_HOURS = 12;

const MONTH_LENGTHS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A local day (`YYYY-MM-DD`) on the store's day axis: February 29 reads as
 * February 28. */
export function climateDay(day: string): number {
  const month = Number(day.slice(5, 7));
  const date = Math.min(Number(day.slice(8, 10)), MONTH_LENGTHS[month - 1]!);
  return MONTH_LENGTHS.slice(0, month - 1).reduce((sum, length) => sum + length, 0) + date - 1;
}

/** One day's bands: at each whole hour from 0 to 24 (the next day's 0) the
 * quantiles' values, null where there are none. */
export function dayBands(climate: AirportClimate, day: number): (readonly number[] | null)[] {
  return Array.from({ length: HOURS + 1 }, (_, position) => {
    const hour = position % HOURS;
    const at = (day + Math.floor(position / HOURS)) % DAYS;
    const values = climate.quantiles.map((_, quantile) => climate.temperature[(quantile * HOURS + hour) * DAYS + at]!);
    return values.some(Number.isNaN) ? null : values;
  });
}

/** The bands at a time of day, between the two whole hours around it. */
export function bandAt(bands: readonly (readonly number[] | null)[], hour: number): number[] | null {
  const before = bands[Math.floor(hour)];
  const after = bands[Math.min(Math.ceil(hour), HOURS)];
  if (!before || !after) return null;
  const weight = hour - Math.floor(hour);
  return before.map((value, index) => value + (after[index]! - value) * weight);
}

/** The share of reports below a temperature, 0 and 1 outside the outer
 * quantiles. */
export function rankOf(value: number, quantiles: readonly number[], values: readonly number[]): number {
  if (value < values[0]!) return 0;
  if (value > values.at(-1)!) return 1;
  // Quantiles on one value: the middle of the run of them.
  const first = values.indexOf(value);
  if (first >= 0) return (quantiles[first]! + quantiles[values.lastIndexOf(value)]!) / 2;
  const upper = values.findIndex((edge) => edge > value);
  const low = values[upper - 1]!;
  const weight = (value - low) / (values[upper]! - low);
  return quantiles[upper - 1]! + (quantiles[upper]! - quantiles[upper - 1]!) * weight;
}

/** The sentence for a rank, its share rounded to five percent. */
export function rankSentence(words: LiveWords, rank: number, values: Record<string, string>): string {
  if (rank === 1) return fill(words.climateWarmest, { ...values, p: 95 });
  if (rank === 0) return fill(words.climateColdest, { ...values, p: 95 });
  if (rank > 0.45 && rank < 0.55) return fill(words.climateNear, values);
  const share = Math.round(Math.max(rank, 1 - rank) * 20) * 5;
  return fill(rank > 0.5 ? words.climateWarmer : words.climateColder, { ...values, p: share });
}

export interface DayPoint {
  /** Hours since midnight on the airport's clock. */
  hour: number;
  /** °C. */
  t: number;
  time: string;
}

/** The local day's reports with a temperature, oldest first. */
export function dayPoints(metars: readonly Metar[], zone: string, day: string): DayPoint[] {
  const clock = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return metars
    .filter((metar) => metar.t !== null && localDay(Date.parse(metar.time), zone) === day)
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    .map((metar) => {
      const [hour, minute] = clock.format(Date.parse(metar.time)).split(":").map(Number);
      return { hour: hour! + minute! / 60, t: metar.t!, time: metar.time };
    });
}

/** What the page says of one day, or null where too few of its hours have
 * bands. */
export interface DayClimate {
  bands: (readonly number[] | null)[];
  /** The newest report's rank, null where its hour has no band. */
  rank: number | null;
  /** The mean daily high and low around the date, °C. */
  high: number | null;
  low: number | null;
  /** The fewest and most reports counted at an hour. */
  count: [number, number];
}

export function dayClimate(climate: AirportClimate, day: string, points: readonly DayPoint[]): DayClimate | null {
  const at = climateDay(day);
  const bands = dayBands(climate, at);
  if (bands.slice(0, HOURS).filter((band) => band !== null).length < MIN_BAND_HOURS) return null;
  const newest = points.at(-1);
  const band = newest ? bandAt(bands, newest.hour) : null;
  const counts = Array.from({ length: HOURS }, (_, hour) => climate.count[hour * DAYS + at]!).filter(
    (_, hour) => bands[hour] !== null,
  );
  const mean = (bound: number): number | null => {
    const value = climate.dailyMean[bound * DAYS + at]!;
    return Number.isNaN(value) ? null : value;
  };
  return {
    bands,
    rank: newest && band ? rankOf(newest.t, climate.quantiles, band) : null,
    high: mean(0),
    low: mean(1),
    count: [Math.min(...counts), Math.max(...counts)],
  };
}

/** The first and last dates a day's window holds, in the page's language. */
export function windowDates(day: string, lang: string): { from: string; to: string } {
  const format = new Intl.DateTimeFormat(lang, { timeZone: "UTC", month: "long", day: "numeric" });
  const noon = Date.parse(`${day}T12:00:00Z`);
  const shifted = (days: number) => format.format(noon + days * 86_400_000);
  return { from: shifted(-HALF_WINDOW), to: shifted(HALF_WINDOW) };
}

// --- charts --------------------------------------------------------------------------

/** Round steps whose ticks over a span number at most five. */
function ticks(low: number, high: number): number[] {
  const step = [1, 2, 5, 10, 20, 50].find((size) => (high - low) / size <= 5) ?? 100;
  const values: number[] = [];
  for (let value = Math.ceil(low / step) * step; value <= high; value += step) values.push(value);
  return values;
}

function tickLines(values: readonly number[], y: (value: number) => number, right: number): string {
  return values
    .map(
      (value) =>
        `<line class="grid" x1="${PLOT_LEFT}" x2="${right}" y1="${y(value).toFixed(1)}" y2="${y(value).toFixed(1)}"/><text x="0" y="${(y(value) + 3.5).toFixed(1)}">${value}°</text>`,
    )
    .join("");
}

/** An SVG of fixed height: one drawn for another width keeps its scale. */
function frame(width: number, height: number, label: string, body: string): string {
  return `<svg class="climate" viewBox="0 0 ${width} ${height}" height="${height}" preserveAspectRatio="xMinYMid meet" role="img" aria-label="${label}">${body}</svg>`;
}

/** The runs of consecutive hours that have bands. */
function runs(bands: readonly (readonly number[] | null)[]): { hour: number; band: readonly number[] }[][] {
  const result: { hour: number; band: readonly number[] }[][] = [];
  let open: { hour: number; band: readonly number[] }[] | null = null;
  bands.forEach((band, hour) => {
    if (band === null) {
      open = null;
      return;
    }
    if (open === null) {
      open = [];
      result.push(open);
    }
    open.push({ hour, band });
  });
  return result;
}

export interface DayChartInput {
  bands: readonly (readonly number[] | null)[];
  quantiles: readonly number[];
  points: readonly DayPoint[];
  /** °C to the unit shown. */
  convert: (celsius: number) => number;
  label: string;
  /** In CSS pixels (`fit.ts`). */
  width?: number;
}

/** The day's reports over the median and the 25–75 % and 10–90 % bands. */
export function renderDayChart(input: DayChartInput): string {
  const at = (quantile: number) => input.quantiles.findIndex((value) => Math.abs(value - quantile) < 1e-4);
  const [q10, q25, q50, q75, q90] = [0.1, 0.25, 0.5, 0.75, 0.9].map(at) as [number, number, number, number, number];
  if ([q10, q25, q50, q75, q90].some((index) => index < 0)) return "";
  const { width = DEFAULT_WIDTH } = input;
  const wide = width >= 600;
  const right = width - PLOT_RIGHT_MARGIN;
  const top = 14;
  const bottom = wide ? 210 : 172;
  const height = bottom + 20;
  const shown = input.bands.map((band) => band?.map((value) => input.convert(value)) ?? null);
  const line = input.points.map((point) => ({ hour: point.hour, v: input.convert(point.t) }));
  const extent = [...shown.flatMap((band) => (band ? [band[q10]!, band[q90]!] : [])), ...line.map((point) => point.v)];
  if (extent.length === 0) return "";
  const low = Math.min(...extent) - 1;
  const high = Math.max(...extent) + 1;
  const x = (hour: number) => PLOT_LEFT + ((right - PLOT_LEFT) * hour) / HOURS;
  const y = (value: number) => bottom - ((value - low) / (high - low)) * (bottom - top);
  const point = (hour: number, value: number) => `${x(hour).toFixed(1)} ${y(value).toFixed(1)}`;
  const segments = runs(shown);
  const area = (lower: number, upper: number) =>
    segments
      .map(
        (run) =>
          `M${run.map(({ hour, band }) => point(hour, band[upper]!)).join("L")}L${[...run]
            .reverse()
            .map(({ hour, band }) => point(hour, band[lower]!))
            .join("L")}Z`,
      )
      .join("");
  const hours = (wide ? [0, 3, 6, 9, 12, 15, 18, 21, 24] : [0, 6, 12, 18, 24])
    .map(
      (hour) =>
        `<text x="${x(hour).toFixed(1)}" y="${bottom + 15}" text-anchor="${hour === 0 ? "start" : hour === HOURS ? "end" : "middle"}">${String(hour).padStart(2, "0")}:00</text>`,
    )
    .join("");
  const last = line.at(-1);
  // The value follows the point, where the day has no line yet; at the end
  // of the day it stands over the line, which may have been higher just
  // before.
  const follows = last !== undefined && x(last.hour) + 32 <= width;
  const crest = last ? Math.max(...line.filter((point) => last.hour - point.hour <= 1.5).map((point) => point.v)) : 0;
  const value = (point: { hour: number; v: number }) =>
    follows
      ? `x="${(x(point.hour) + 8).toFixed(1)}" y="${(y(point.v) + 4).toFixed(1)}"`
      : `x="${x(point.hour).toFixed(1)}" y="${(y(crest) - 9).toFixed(1)}" text-anchor="end"`;
  return frame(
    width,
    height,
    input.label,
    `<path class="band outer" d="${area(q10, q90)}"/><path class="band" d="${area(q25, q75)}"/>${tickLines(ticks(low, high), y, right)}${hours}<path class="median" d="${segments.map((run) => `M${run.map(({ hour, band }) => point(hour, band[q50]!)).join("L")}`).join("")}"/>${
      last
        ? `<path class="today" d="M${line.map(({ hour, v }) => point(hour, v)).join("L")}"/><circle cx="${x(last.hour).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="3"/><text class="value" ${value(last)}>${Math.round(last.v)}°</text>`
        : ""
    }`,
  );
}

export interface YearChartInput {
  /** Twelve mean daily highs and lows, °C; null where there is none. */
  high: readonly (number | null)[];
  low: readonly (number | null)[];
  lang: string;
  convert: (celsius: number) => number;
  /** The month drawn solid, 0–11; null for none. */
  current: number | null;
  label: string;
  /** In CSS pixels (`fit.ts`). */
  width?: number;
}

/** The twelve months as bars from the mean daily low to the mean daily
 * high; "" when no month has them. */
export function renderYearChart(input: YearChartInput): string {
  const months = input.high.map((high, month) => {
    const low = input.low[month];
    return high === null || low === null || low === undefined
      ? null
      : { high: input.convert(high), low: input.convert(low) };
  });
  const present = months.filter((month) => month !== null);
  if (present.length === 0) return "";
  const { width = DEFAULT_WIDTH } = input;
  const wide = width >= 600;
  const top = 16;
  const bottom = wide ? 200 : 160;
  const height = bottom + 26;
  const span = Math.max(...present.map((month) => month.high)) - Math.min(...present.map((month) => month.low));
  // Room for the value under the lowest bar and over the highest.
  const low = Math.min(...present.map((month) => month.low)) - span * 0.12 - 1;
  const high = Math.max(...present.map((month) => month.high)) + span * 0.06 + 1;
  const y = (value: number) => bottom - ((value - low) / (high - low)) * (bottom - top);
  const slot = width / 12;
  const bar = wide ? 24 : 14;
  const name = new Intl.DateTimeFormat(input.lang, { timeZone: "UTC", month: "short" });
  const bars = months
    .map((month, index) => {
      const x = slot * index + slot / 2;
      const current = index === input.current ? " current" : "";
      const label = `<text class="month${current}" x="${x.toFixed(1)}" y="${height - 6}" text-anchor="middle">${name.format(Date.UTC(2025, index, 15))}</text>`;
      if (month === null) return label;
      return `<rect class="month${current}" x="${(x - bar / 2).toFixed(1)}" y="${y(month.high).toFixed(1)}" width="${bar}" height="${Math.max(1, y(month.low) - y(month.high)).toFixed(1)}" rx="2"/><text class="end" x="${x.toFixed(1)}" y="${(y(month.high) - 4).toFixed(1)}" text-anchor="middle">${Math.round(month.high)}</text><text class="end" x="${x.toFixed(1)}" y="${(y(month.low) + 11).toFixed(1)}" text-anchor="middle">${Math.round(month.low)}</text>${label}`;
    })
    .join("");
  return frame(width, height, input.label, bars);
}
