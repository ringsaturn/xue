/**
 * A bundle's time axis and its arithmetic. This module imports nothing, so a
 * decode worker reads frame offsets without the manifest module and the
 * i18n it brings.
 */

/** The bundle time axis.
 *
 * Metadata schemaVersion 3 states it in units it names: `unitSeconds` (an
 * hour for every forecast source, six minutes for the radar mosaic) plus
 * offsets in that unit, exactly one of `frameStep` (uniform) and
 * `frameOffsets` (listed outright). Versions 1 and 2 used a whole-hour axis
 * with `firstForecastHour` plus `stepHours` or `hours`; both shapes are
 * still read, and `axisUnitSeconds`/`frameOffsets` normalize them
 * (docs/bundle.md). */
export interface BundleTimeAxis {
  frameCount: number;
  /** Schema v3. */
  unitSeconds?: number;
  firstFrameOffset?: number;
  frameStep?: number;
  frameOffsets?: number[];
  /** Schema v1 and v2. */
  firstForecastHour?: number;
  stepHours?: number;
  hours?: number[];
}

export const HOUR_SECONDS = 3600;
export const DAY_SECONDS = 24 * HOUR_SECONDS;

/** Seconds per axis unit. A v1/v2 axis is always whole hours. */
export function axisUnitSeconds(time: BundleTimeAxis): number {
  return time.unitSeconds ?? HOUR_SECONDS;
}

/** The materialized frame-offset list of a bundle time axis. Multiply by
 * `axisUnitSeconds` for seconds from the run time. */
export function frameOffsets(time: BundleTimeAxis): number[] {
  if (time.frameOffsets) return time.frameOffsets;
  if (time.hours) return time.hours;
  const first = time.firstFrameOffset ?? time.firstForecastHour ?? 0;
  const step = time.frameStep ?? time.stepHours ?? 1;
  return Array.from({ length: time.frameCount }, (_, index) => first + index * step);
}

/** True when two time axes describe the same frames at the same instants. */
export function sameTimeAxis(a: BundleTimeAxis, b: BundleTimeAxis): boolean {
  if (a === b) return true;
  if (axisUnitSeconds(a) !== axisUnitSeconds(b)) return false;
  const offsetsA = frameOffsets(a);
  const offsetsB = frameOffsets(b);
  return offsetsA.length === offsetsB.length && offsetsA.every((offset, index) => offset === offsetsB[index]);
}
