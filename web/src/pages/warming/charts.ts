/**
 * The warming page's two charts: the global mean's anomaly by year, with a
 * pinned place's over it, and the latitude bands as a grid of years by
 * bands.
 *
 * SVG, as the airport pages' charts are, drawn at the width they are shown
 * at (a chart scaled to its box scales its text and strokes too). Markup
 * and geometry only: the values come in already in the units shown and the
 * labels already formatted, and the page moves the cursor marks itself, so
 * nothing here reads the DOM or a live binding. Every mark is styled by
 * class (`warming.css`), which is how the charts follow the theme.
 */

import { leastSquares } from "../../products/climate/warming";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Where a chart puts a year, and which year an x of its box is nearest. */
export interface ChartGeometry {
  width: number;
  height: number;
  top: number;
  bottom: number;
  x(index: number): number;
  indexAt(x: number): number;
}

export interface SeriesChartInput {
  /** CSS pixels. */
  width: number;
  firstYear: number;
  /** The global mean's anomaly, a value a year. */
  global: readonly number[];
  /** The pinned place's, null in a year its store has no value for; null
   * with no place pinned. */
  place: readonly (number | null)[] | null;
  /** The year marked, by index. */
  selected: number;
  /** The baseline period, by first and last index. */
  baseline: readonly [number, number];
  /** A tick's label for a value, with the digits its step needs. */
  signed(value: number, digits: number): string;
}

export interface SeriesChart extends ChartGeometry {
  svg: string;
}

const SERIES = { height: 220, left: 44, right: 12, top: 10, bottom: 22 };
/** The value steps a tick may take; the first that draws five lines or
 * fewer is used. */
const TICK_STEPS = [0.25, 0.5, 1, 2, 4, 5, 10, 20];

export function seriesChart(input: SeriesChartInput): SeriesChart {
  const { width, global, place, selected } = input;
  const { height, left, right, top, bottom } = SERIES;
  const count = global.length;
  const values = [...global, ...(place ?? []).filter((value): value is number => value !== null)];
  let low = Math.min(...values);
  let high = Math.max(...values);
  const step = TICK_STEPS.find((size) => (high - low) / size <= 5) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  low = Math.floor(low / step) * step;
  high = Math.ceil(high / step) * step;
  if (high === low) high = low + step;
  const plot = Math.max(1, width - left - right);
  const x = (index: number): number => left + (plot * index) / Math.max(1, count - 1);
  const y = (value: number): number => top + ((height - top - bottom) * (high - value)) / (high - low);
  const at = (value: number): string => value.toFixed(1);
  const digits = step < 0.5 ? 2 : step < 1 ? 1 : 0;

  let svg = "";
  // The baseline period, shaded behind everything: half a year either side
  // of its first and last, held to the plot.
  const half = plot / Math.max(1, count - 1) / 2;
  const baseFrom = Math.max(left, x(input.baseline[0]) - half);
  const baseTo = Math.min(left + plot, x(input.baseline[1]) + half);
  svg += `<rect class="warming-base" x="${at(baseFrom)}" y="${top}" width="${at(Math.max(0, baseTo - baseFrom))}" height="${height - top - bottom}"/>`;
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
  const fit = leastSquares(global);
  svg += `<line class="warming-fit" x1="${at(x(0))}" y1="${at(y(fit.intercept))}" x2="${at(x(count - 1))}" y2="${at(y(fit.intercept + fit.slope * (count - 1)))}"/>`;
  if (place) {
    // A year without a value breaks the line.
    let path = "";
    let open = false;
    place.forEach((value, index) => {
      if (value === null) {
        open = false;
        return;
      }
      path += `${open ? "L" : "M"}${at(x(index))} ${at(y(value))}`;
      open = true;
    });
    svg += `<path class="warming-place" d="${path}"/>`;
  }
  svg += `<path class="warming-global" d="${global.map((value, index) => `${index ? "L" : "M"}${at(x(index))} ${at(y(value))}`).join("")}"/>`;
  svg += `<line class="warming-selected" x1="${at(x(selected))}" x2="${at(x(selected))}" y1="${top}" y2="${height - bottom}"/>`;
  const placed = place?.[selected] ?? null;
  if (placed !== null) {
    svg += `<circle class="warming-dot is-place" cx="${at(x(selected))}" cy="${at(y(placed))}" r="4.5"/>`;
  }
  const marked = global[selected];
  if (marked !== undefined)
    svg += `<circle class="warming-dot" cx="${at(x(selected))}" cy="${at(y(marked))}" r="4.5"/>`;
  svg += `<line class="warming-cross" y1="${top}" y2="${height - bottom}" visibility="hidden"/>`;

  return {
    svg: `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${svg}</svg>`,
    width,
    height,
    top,
    bottom,
    x,
    indexAt: (px) => Math.max(0, Math.min(count - 1, Math.round(((px - left) / plot) * (count - 1)))),
  };
}

export interface BandGridInput {
  /** CSS pixels. */
  width: number;
  firstYear: number;
  years: number;
  /** A row a band, north to south: its label, a colour a year (null where
   * the page has no scale to colour by) and the value printed at its end. */
  rows: readonly { label: string; colours: readonly (string | null)[]; value: string }[];
  selected: number;
}

export interface BandGrid extends ChartGeometry {
  svg: string;
  /** The row a y of the box is in. */
  rowAt(y: number): number;
  /** A cell's box, for the cursor mark. */
  cell(index: number, row: number): { x: number; y: number; width: number; height: number };
}

const BANDS = { left: 74, right: 50, top: 4, bottom: 20, row: 20, gap: 2 };

export function bandGrid(input: BandGridInput): BandGrid {
  const { width, rows, years, selected } = input;
  const { left, right, top, bottom, row, gap } = BANDS;
  const plot = Math.max(1, width - left - right);
  const cellWidth = plot / years;
  const height = top + rows.length * row + bottom;
  const at = (value: number): string => value.toFixed(2);
  const cell = (index: number, band: number) => ({
    x: left + index * cellWidth,
    y: top + band * row,
    width: cellWidth,
    height: row - gap,
  });

  let svg = "";
  rows.forEach((band, bandIndex) => {
    const box = cell(0, bandIndex);
    const middle = box.y + box.height / 2 + 3.5;
    svg += `<text class="warming-band-label" x="${left - 8}" y="${at(middle)}" text-anchor="end">${escapeHtml(band.label)}</text>`;
    band.colours.forEach((colour, index) => {
      const each = cell(index, bandIndex);
      // Each cell reaches a hair into the next, so no seam shows between two.
      const fill = colour === null ? ' class="warming-band-plain"' : ` fill="${escapeHtml(colour)}"`;
      svg += `<rect${fill} x="${at(each.x)}" y="${at(each.y)}" width="${at(each.width + 0.3)}" height="${each.height}"/>`;
    });
    svg += `<text class="warming-band-value" x="${at(left + plot + 6)}" y="${at(middle)}">${escapeHtml(band.value)}</text>`;
  });
  for (let index = 0; index < years; index += 1) {
    const year = input.firstYear + index;
    if (year % 10 === 0) {
      svg += `<text class="warming-tick" x="${at(left + (index + 0.5) * cellWidth)}" y="${height - 5}" text-anchor="middle">${year}</text>`;
    }
  }
  const column = cell(selected, 0);
  svg += `<rect class="warming-band-selected" x="${at(column.x)}" y="${top - 2}" width="${at(Math.max(cellWidth, 3))}" height="${rows.length * row - gap + 4}"/>`;
  svg += `<rect class="warming-band-cursor" width="${at(Math.max(cellWidth, 3))}" height="${row - gap}" visibility="hidden"/>`;

  return {
    svg: `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${svg}</svg>`,
    width,
    height,
    top,
    bottom,
    x: (index) => left + (index + 0.5) * cellWidth,
    indexAt: (px) => Math.max(0, Math.min(years - 1, Math.floor((px - left) / cellWidth))),
    rowAt: (py) => Math.max(0, Math.min(rows.length - 1, Math.floor((py - top) / row))),
    cell,
  };
}
