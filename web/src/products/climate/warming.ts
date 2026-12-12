/**
 * The arithmetic of the warming page (`/warming`): the record's area means
 * against a baseline period, and the two fields the page derives from the
 * frames of the anomaly store, the anomaly against another baseline and the
 * linear trend.
 *
 * Typed arrays in, typed arrays out; nothing here reads the DOM, the network
 * or a live binding. The fields are worked on the store's own codes, a byte a
 * cell, so a frame's pass is one loop over the grid and a derived field goes
 * to the layer the store's frames go to, under the same palette.
 */

import { CLIMATE_RECORD } from "./record";

/** The first and last year of the record, and how many it holds. Frame `i`
 * of the anomaly store is the year `FIRST_YEAR + i`. */
export const FIRST_YEAR: number = CLIMATE_RECORD.period[0];
export const LAST_YEAR: number = CLIMATE_RECORD.period[1];
export const YEAR_COUNT: number = LAST_YEAR - FIRST_YEAR + 1;

/** A span of years, both included. */
export type Period = readonly [number, number];

/** The baselines the page offers: the record's own period, which the store's
 * anomaly is against, and the 1991–2020 climate normal. */
export type BaselineId = "record" | "normal";
export const BASELINES: Readonly<Record<BaselineId, Period>> = {
  record: [FIRST_YEAR, LAST_YEAR],
  normal: [1991, 2020],
};

/** The mean of the years of `period` in a series whose first value is
 * `firstYear`'s; NaN where the series holds none of them. */
export function periodMean(series: ArrayLike<number>, firstYear: number, [from, to]: Period): number {
  let sum = 0;
  let count = 0;
  for (let index = 0; index < series.length; index += 1) {
    const year = firstYear + index;
    if (year < from || year > to) continue;
    sum += series[index]!;
    count += 1;
  }
  return count === 0 ? Number.NaN : sum / count;
}

/** A series less its mean over `period`. */
export function anomalies(series: ArrayLike<number>, firstYear: number, period: Period): number[] {
  const mean = periodMean(series, firstYear, period);
  return Array.from(series, (value) => value - mean);
}

/** The least-squares line through evenly spaced values: its slope per step
 * and its value at the first one. */
export function leastSquares(series: ArrayLike<number>): { slope: number; intercept: number } {
  const count = series.length;
  if (count === 0) return { slope: Number.NaN, intercept: Number.NaN };
  const middle = (count - 1) / 2;
  let mean = 0;
  for (let index = 0; index < count; index += 1) mean += series[index]!;
  mean /= count;
  let top = 0;
  let bottom = 0;
  for (let index = 0; index < count; index += 1) {
    top += (index - middle) * (series[index]! - mean);
    bottom += (index - middle) ** 2;
  }
  const slope = bottom === 0 ? 0 : top / bottom;
  return { slope, intercept: mean - slope * middle };
}

/** The linear trend of a yearly series, per decade. */
export function trendPerDecade(series: ArrayLike<number>): number {
  return leastSquares(series).slope * 10;
}

/** The indices of the `count` largest values, largest first; equal values
 * keep the earlier index first. */
export function warmestIndices(series: ArrayLike<number>, count: number): number[] {
  return Array.from(series, (_, index) => index)
    .sort((a, b) => series[b]! - series[a]! || a - b)
    .slice(0, count);
}

/** Where a value stands among the series, 1 for the largest. */
export function rankOf(series: ArrayLike<number>, index: number): number {
  const value = series[index]!;
  let above = 0;
  for (let at = 0; at < series.length; at += 1) if (series[at]! > value) above += 1;
  return above + 1;
}

/** A linear codebook, as a bundle's metadata and the registry both state
 * it: `value = offset + scale × code` for the codes up to `maximumCode`. */
export interface Codebook {
  offset: number;
  scale: number;
  minimumCode: number;
  maximumCode: number;
  nodataCode: number;
}

/** Where zero falls on the codebook's code axis; a whole code on a codebook
 * laid out around zero, which nothing here assumes. */
export function zeroCode(codebook: Codebook): number {
  return -codebook.offset / codebook.scale;
}

/** A code's value, or null for the no-data code and anything past the
 * codebook's last code. */
export function codeValue(codebook: Codebook, code: number): number | null {
  if (code === codebook.nodataCode || code > codebook.maximumCode || code < codebook.minimumCode) return null;
  return codebook.offset + codebook.scale * code;
}

function clampCode(codebook: Codebook, code: number): number {
  return Math.max(codebook.minimumCode, Math.min(codebook.maximumCode, Math.round(code)));
}

/** The code nearest a value, held to the codebook's codes. */
export function valueCode(codebook: Codebook, value: number): number {
  return clampCode(codebook, (value - codebook.offset) / codebook.scale);
}

/** The code that paints `value` on a scale whose ends are ±`span`, laid over
 * a ramp whose ends are at ±`rampSpan` of the codebook's own quantity: the
 * trend, the stripes and the band cells each read the one palette at a span
 * of their own. */
export function spanCode(codebook: Codebook, value: number, span: number, rampSpan: number): number {
  const onRamp = Math.max(-rampSpan, Math.min(rampSpan, (value / span) * rampSpan));
  return valueCode(codebook, onRamp);
}

/** The codes of a series against `period`, each on the ±`span` scale. */
export function seriesCodes(
  series: ArrayLike<number>,
  firstYear: number,
  period: Period,
  codebook: Codebook,
  span: number,
  rampSpan: number,
): number[] {
  return anomalies(series, firstYear, period).map((value) => spanCode(codebook, value, span, rampSpan));
}

/**
 * What the derived fields need of every frame, gathered a frame at a time as
 * each is read: a pass over the grid per frame, so reading forty-seven of
 * them never becomes one pass over all of them.
 *
 * The trend is the least-squares slope, which for evenly spaced frames is a
 * weighted sum of the codes, `Σ wᵢ·codeᵢ` with `wᵢ = (i − ī) / Σ (i − ī)²`
 * (the weights sum to zero, so the mean drops out). The baseline's mean is
 * the sum of its frames' codes over their count. A cell without a value in
 * some frame has no trend; one without a value in every baseline frame has
 * no baseline.
 */
export class FrameSums {
  private readonly weights: Float64Array;
  private readonly slope: Float32Array;
  private readonly valid: Uint8Array;
  private readonly baseSum: Uint32Array;
  private readonly baseValid: Uint8Array;
  private readonly seen: Uint8Array;
  private added = 0;

  /** `baseline` is the first and last frame of the baseline, both included. */
  constructor(
    readonly cells: number,
    readonly frames: number,
    private readonly baseline: readonly [number, number],
    private readonly codebook: Codebook,
  ) {
    if (frames > 255) throw new Error("FrameSums counts frames in a byte");
    const middle = (frames - 1) / 2;
    let spread = 0;
    for (let index = 0; index < frames; index += 1) spread += (index - middle) ** 2;
    this.weights = Float64Array.from({ length: frames }, (_, index) => (spread === 0 ? 0 : (index - middle) / spread));
    this.slope = new Float32Array(cells);
    this.valid = new Uint8Array(cells);
    this.baseSum = new Uint32Array(cells);
    this.baseValid = new Uint8Array(cells);
    this.seen = new Uint8Array(frames);
  }

  /** Whether every frame has been added. */
  get complete(): boolean {
    return this.added === this.frames;
  }

  /** How many frames have been added. */
  get count(): number {
    return this.added;
  }

  /** Take one frame's codes in; a frame added twice counts once. */
  add(index: number, plane: Uint8Array): void {
    if (index < 0 || index >= this.frames || this.seen[index]) return;
    if (plane.length !== this.cells) throw new Error("FrameSums: a frame of another grid");
    this.seen[index] = 1;
    this.added += 1;
    const { nodataCode, maximumCode } = this.codebook;
    const weight = this.weights[index]!;
    const { slope, valid } = this;
    for (let cell = 0; cell < plane.length; cell += 1) {
      const code = plane[cell]!;
      if (code === nodataCode || code > maximumCode) continue;
      slope[cell] = slope[cell]! + weight * code;
      valid[cell] = valid[cell]! + 1;
    }
    if (index < this.baseline[0] || index > this.baseline[1]) return;
    const { baseSum, baseValid } = this;
    for (let cell = 0; cell < plane.length; cell += 1) {
      const code = plane[cell]!;
      if (code === nodataCode || code > maximumCode) continue;
      baseSum[cell] = baseSum[cell]! + code;
      baseValid[cell] = baseValid[cell]! + 1;
    }
  }

  /** Each cell's mean code over the baseline's frames; NaN without one. */
  baselineMeans(): Float32Array {
    const means = new Float32Array(this.cells);
    for (let cell = 0; cell < means.length; cell += 1) {
      const count = this.baseValid[cell]!;
      means[cell] = count === 0 ? Number.NaN : this.baseSum[cell]! / count;
    }
    return means;
  }

  /** Each cell's slope in codes per frame; NaN where a frame has no value. */
  slopes(): Float32Array {
    const slopes = new Float32Array(this.cells);
    for (let cell = 0; cell < slopes.length; cell += 1) {
      slopes[cell] = this.valid[cell] === this.frames ? this.slope[cell]! : Number.NaN;
    }
    return slopes;
  }
}

/** A frame against the baseline: each cell's code less the mean of its
 * baseline codes, about the codebook's zero, held to the codebook. A new
 * array every call: the layer skips an upload of the array it already holds,
 * so a field must never be rewritten in place. */
export function shiftToBaseline(plane: Uint8Array, means: Float32Array, codebook: Codebook): Uint8Array {
  const out = new Uint8Array(plane.length);
  const zero = zeroCode(codebook);
  const { nodataCode, minimumCode, maximumCode } = codebook;
  for (let cell = 0; cell < plane.length; cell += 1) {
    const code = plane[cell]!;
    const mean = means[cell]!;
    if (code === nodataCode || code > maximumCode || Number.isNaN(mean)) {
      out[cell] = nodataCode;
      continue;
    }
    const shifted = Math.round(code - mean + zero);
    out[cell] = shifted < minimumCode ? minimumCode : shifted > maximumCode ? maximumCode : shifted;
  }
  return out;
}

/** A cell's value against the baseline, from its code and its baseline mean
 * code; null where either is missing. */
export function shiftedValue(codebook: Codebook, code: number, mean: number): number | null {
  if (code === codebook.nodataCode || code > codebook.maximumCode || Number.isNaN(mean)) return null;
  return (code - mean) * codebook.scale;
}

/** A slope in codes per frame as the quantity's change per decade, frames
 * being years; null where the cell has no trend. */
export function slopePerDecade(codebook: Codebook, slope: number): number | null {
  return Number.isNaN(slope) ? null : slope * codebook.scale * 10;
}

/** The trend as codes of the same codebook, ±`span` per decade on the
 * ramp's ±`rampSpan`, so the one palette draws it. A trend past ±`span`
 * takes the ramp's end, as a value past it does in `spanCode`. */
export function trendCodes(slopes: Float32Array, codebook: Codebook, span: number, rampSpan: number): Uint8Array {
  const out = new Uint8Array(slopes.length);
  const zero = zeroCode(codebook);
  // Codes per frame to the codes of the value the ramp shows the trend at:
  // × scale × 10 is the change per decade, ÷ span × rampSpan its place on
  // the ramp, ÷ scale that place in codes.
  const gain = (10 * rampSpan) / span;
  const lowest = valueCode(codebook, -rampSpan);
  const highest = valueCode(codebook, rampSpan);
  for (let cell = 0; cell < slopes.length; cell += 1) {
    const slope = slopes[cell]!;
    if (Number.isNaN(slope)) {
      out[cell] = codebook.nodataCode;
      continue;
    }
    const code = Math.round(zero + slope * gain);
    out[cell] = code < lowest ? lowest : code > highest ? highest : code;
  }
  return out;
}
