/**
 * The 1000–500 hPa thickness, computed in the shell from the two published
 * height surfaces: the depth of the lower half of the troposphere, which
 * grows with its mean temperature. Drawn as lines only, every 60 gpm, with
 * 5400 gpm heavier — the line a forecaster reads rain and snow apart by.
 *
 * The plane is an ordinary derived plane on the 1000 hPa grid, coded so the
 * layer's contour shader can trace it: `value = offset + code * scale`, with
 * the offset chosen so every multiple of the interval lands half a code
 * off, as the encoders do for the published heights (docs/bundle.md,
 * "Registered linear codebooks"). Code 0 is no data.
 */

import { DERIVED_MAX_CODE, decodeTable, nearestCell, sameGrid } from "./composite";
import type { ScalarInput } from "./firewx";
import { forEachCell } from "../data/gridmap";
import type { ForecastBundleId } from "../data/manifest";

/** The surfaces the thickness is the difference of, lower first. */
export const THICKNESS_INPUTS: readonly [ForecastBundleId, ForecastBundleId] = ["hgt1000", "hgt500"];

/** Contour interval, gpm. */
export const THICKNESS_INTERVAL = 60;

/** The contour drawn heavier: 5400 gpm. */
export const THICKNESS_EMPHASIS = 5400;

/** gpm per code: a tenth of the interval, finer than the heights' own
 * codes so the difference adds no visible staircase of its own. */
export const THICKNESS_SCALE = 6;

/** The value of code 0. 4497 puts every multiple of 60 half a code off
 * (4497 + 6 × 20.5 = 4620) and codes 1…254 over 4503–6021 gpm, past the
 * coldest polar air and the warmest tropical column. */
export const THICKNESS_OFFSET = 4497;

/** The code of a thickness in gpm, clamped into the data codes. */
export function thicknessCode(gpm: number): number {
  const code = Math.round((gpm - THICKNESS_OFFSET) / THICKNESS_SCALE);
  return Math.max(1, Math.min(DERIVED_MAX_CODE, code));
}

/** The thickness plane on the lower surface's grid: the upper height less
 * the lower, coded as above; 0 where either is missing. The upper surface
 * is read by nearest cell when its grid differs. */
export function thicknessPlane(lower: ScalarInput, upper: ScalarInput): Uint8Array {
  const { grid } = lower;
  const out = new Uint8Array(grid.width * grid.height);
  const low = decodeTable(lower.variable);
  const high = decodeTable(upper.variable);
  const same = sameGrid(grid, upper.grid);
  forEachCell(grid, (cell, longitude, latitude) => {
    const source = same ? cell : nearestCell(upper.grid, longitude, latitude);
    if (source < 0) return;
    const difference = high[upper.plane[source]!]! - low[lower.plane[cell]!]!;
    if (Number.isNaN(difference)) return;
    out[cell] = thicknessCode(difference);
  });
  return out;
}
