/**
 * The warming page's charts: a line of one value a year (the global mean's
 * anomaly, and a pinned place's in a chart of its own) and the latitude
 * bands as strips of years.
 *
 * SVG, as the airport pages' charts are, drawn at the width they are shown
 * at (a chart scaled to its box scales its text and strokes too). Markup
 * and geometry only: the values come in already in the units shown and the
 * labels already formatted, and the page moves the cursor marks itself, so
 * nothing here reads the DOM or a live binding. Every mark is styled by
 * class (`warming.css`), which is how the charts follow the theme.
 *
 * The charts share one x axis (`PLOT`): a year stands in the same column in
 * each, so the panel reads down a year as well as along a chart.
 */

import { leastSquares } from "../../products/climate/warming";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The plot's left and right margins, the same in every chart: the first
 * year's place is `left` from the box's edge and the last one's `right`. */
const PLOT = { left: 44, right: 12 };

/** Where a chart puts a year, and which year an x of its box is nearest. */
export interface ChartGeometry {
  width: number;
  height: number;
  x(index: number): number;
  indexAt(x: number): number;
}

function plotOf(width: number, count: number): { plot: number; step: number; x(index: number): number } {
  const plot = Math.max(1, width - PLOT.left - PLOT.right);
  const step = plot / Math.max(1, count - 1);
  return { plot, step, x: (index) => PLOT.left + step * index };
}

export interface SeriesChartInput {
  /** CSS pixels. */
  width: number;
  height: number;
  firstYear: number;
  /** A value a year; null in a year without one, which breaks the line. */
  values: readonly (number | null)[];
  /** The year marked, by index. */
  selected: number;
  /** The baseline period, by first and last index: the stretch of the zero
   * line the values are taken against. */
  baseline: readonly [number, number];
  /** Whose line it is, for its class. */
  tone: "global" | "place";
  /** A tick's label for a value, with the digits its step needs. */
  signed(value: number, digits: number): string;
}

export interface SeriesChart extends ChartGeometry {
  svg: string;
}

const SERIES = { top: 10, bottom: 22 };
/** The value steps a tick may take; the first that draws no more lines
 * than `MAX_LINES` is used. */
const TICK_STEPS = [0.25, 0.5, 1, 2, 4, 5, 10, 20];
const MAX_LINES = 6;

export function seriesChart(input: SeriesChartInput): SeriesChart {
  const { width, height, values, selected } = input;
  const { top, bottom } = SERIES;
  const count = values.length;
  const present = values.filter((value): value is number => value !== null);
  // Zero is always on the axis: it is the baseline's mean, which the
  // baseline's stretch is drawn on.
  let low = Math.min(0, ...present);
  let high = Math.max(0, ...present);
  const lines = (size: number): number => Math.ceil(high / size) - Math.floor(low / size) + 1;
  const step = TICK_STEPS.find((size) => lines(size) <= MAX_LINES) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  low = Math.floor(low / step) * step;
  high = Math.ceil(high / step) * step;
  if (high === low) high = low + step;
  const { plot, step: yearStep, x } = plotOf(width, count);
  const { left } = PLOT;
  const y = (value: number): number => top + ((height - top - bottom) * (high - value)) / (high - low);
  const at = (value: number): string => value.toFixed(1);
  const digits = step < 0.5 ? 2 : step < 1 ? 1 : 0;

  let svg = "";
  for (let tick = low; tick <= high + step / 1000; tick += step) {
    const zero = Math.abs(tick) < step / 1000;
    svg += `<line class="warming-grid${zero ? " is-zero" : ""}" x1="${left}" x2="${at(left + plot)}" y1="${at(y(tick))}" y2="${at(y(tick))}"/>`;
    svg += `<text class="warming-tick" x="${left - 6}" y="${at(y(tick) + 3.5)}" text-anchor="end">${escapeHtml(zero ? "0" : input.signed(tick, digits))}</text>`;
  }
  for (let index = 0; index < count; index += 1) {
    const year = input.firstYear + index;
    if (year % 10 === 0) {
      svg += `<text class="warming-tick" x="${at(x(index))}" y="${height - 5}" text-anchor="middle">${year}</text>`;
    }
  }
  // The baseline period, as the stretch of the zero line its years lie
  // on: half a year either side of its first and last, held to the plot.
  const baseFrom = Math.max(left, x(input.baseline[0]) - yearStep / 2);
  const baseTo = Math.min(left + plot, x(input.baseline[1]) + yearStep / 2);
  svg += `<line class="warming-base" x1="${at(baseFrom)}" x2="${at(baseTo)}" y1="${at(y(0))}" y2="${at(y(0))}"/>`;
  if (present.length === count) {
    const fit = leastSquares(present);
    svg += `<line class="warming-fit" x1="${at(x(0))}" y1="${at(y(fit.intercept))}" x2="${at(x(count - 1))}" y2="${at(y(fit.intercept + fit.slope * (count - 1)))}"/>`;
  }
  let path = "";
  let open = false;
  values.forEach((value, index) => {
    if (value === null) {
      open = false;
      return;
    }
    path += `${open ? "L" : "M"}${at(x(index))} ${at(y(value))}`;
    open = true;
  });
  svg += `<path class="warming-line is-${input.tone}" d="${path}"/>`;
  svg += `<line class="warming-selected" x1="${at(x(selected))}" x2="${at(x(selected))}" y1="${top}" y2="${height - bottom}"/>`;
  const marked = values[selected] ?? null;
  if (marked !== null) {
    svg += `<circle class="warming-dot is-${input.tone}" cx="${at(x(selected))}" cy="${at(y(marked))}" r="4.5"/>`;
  }
  svg += `<line class="warming-cross" y1="${top}" y2="${height - bottom}" visibility="hidden"/>`;

  return {
    svg: `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${svg}</svg>`,
    width,
    height,
    x,
    indexAt: (px) => Math.max(0, Math.min(count - 1, Math.round((px - left) / yearStep))),
  };
}

export interface BandStripInput {
  /** CSS pixels. */
  width: number;
  firstYear: number;
  years: number;
  /** What the figures at the rows' ends are, over their column: the year
   * they are for, or the unit of a trend. */
  column: string;
  /** A row a band, north to south: its name, the latitudes it spans, a
   * colour a year (null where the page has no scale to colour by) and the
   * figure at its end. */
  rows: readonly { name: string; extent: string; colours: readonly (string | null)[]; value: string }[];
  /** The year framed, by index. */
  selected: number;
}

export interface BandStrip extends ChartGeometry {
  svg: string;
  /** The row a y of the box is in. */
  rowAt(y: number): number;
  /** Where the frame around one year of one row stands, for the cursor. */
  frame(index: number, row: number): { x: number; y: number };
}

/** A row is a line of words (the band's name, its latitudes, its figure)
 * over a strip of cells. */
const BANDS = { head: 16, words: 16, cells: 14, gap: 8, bottom: 20 };

/** The strip's height for a count of bands: the page keeps this room
 * before the strip is drawn. */
export function bandStripHeight(rows: number): number {
  return BANDS.head + rows * (BANDS.words + BANDS.cells + BANDS.gap) - BANDS.gap + BANDS.bottom;
}

export function bandStrip(input: BandStripInput): BandStrip {
  const { width, rows, years, selected } = input;
  const { head, words, cells, gap } = BANDS;
  const { step, x } = plotOf(width, years);
  const height = bandStripHeight(rows.length);
  const rowHeight = words + cells + gap;
  const at = (value: number): string => value.toFixed(2);
  // A cell is centred on its year's place, so the strip overhangs the
  // plot by half a year at each end.
  const from = x(0) - step / 2;
  const to = x(years - 1) + step / 2;
  const frame = Math.max(step, 3);

  let svg = `<text class="warming-band-column" x="${at(to)}" y="11" text-anchor="end">${escapeHtml(input.column)}</text>`;
  rows.forEach((band, row) => {
    const top = head + row * rowHeight;
    const line = top + 11.5;
    // Three texts and not one: a name in a right-to-left script next to
    // the latitudes' digits would be reordered inside a single run.
    svg += `<text class="warming-band-name" x="${at(from)}" y="${line}">${escapeHtml(band.name)}</text>`;
    svg += `<text class="warming-band-extent" x="${at(to - 52)}" y="${line}" text-anchor="end">${escapeHtml(band.extent)}</text>`;
    svg += `<text class="warming-band-value" x="${at(to)}" y="${line}" text-anchor="end">${escapeHtml(band.value)}</text>`;
    band.colours.forEach((colour, index) => {
      // Each cell reaches a hair into the next, so no seam shows between two.
      const fill = colour === null ? ' class="warming-band-plain"' : ` fill="${escapeHtml(colour)}"`;
      const reach = index === years - 1 ? step : step + 0.3;
      svg += `<rect${fill} x="${at(x(index) - step / 2)}" y="${top + words}" width="${at(reach)}" height="${cells}"/>`;
    });
    svg += `<rect class="warming-band-frame" x="${at(from)}" y="${top + words}" width="${at(to - from)}" height="${cells}"/>`;
    svg += `<rect class="warming-band-selected" x="${at(x(selected) - frame / 2)}" y="${top + words - 1.5}" width="${at(frame)}" height="${cells + 3}"/>`;
  });
  for (let index = 0; index < years; index += 1) {
    const year = input.firstYear + index;
    if (year % 10 === 0) {
      svg += `<text class="warming-tick" x="${at(x(index))}" y="${height - 5}" text-anchor="middle">${year}</text>`;
    }
  }
  svg += `<rect class="warming-band-cursor" width="${at(frame)}" height="${cells + 3}" visibility="hidden"/>`;

  return {
    svg: `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${svg}</svg>`,
    width,
    height,
    x,
    indexAt: (px) => Math.max(0, Math.min(years - 1, Math.round((px - PLOT.left) / step))),
    rowAt: (py) => Math.max(0, Math.min(rows.length - 1, Math.floor((py - head + gap / 2) / rowHeight))),
    frame: (index, row) => ({ x: x(index) - frame / 2, y: head + row * rowHeight + words - 1.5 }),
  };
}
