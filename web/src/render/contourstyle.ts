// The contour lines a pressure surface is charted with: interval,
// emphasis, named values, widths, ink and smoothing, as `ForecastLayer`
// takes them (`ContourStyle`).

import { identityForBundleId, type VariableIdentity } from "../data/identity";
import type { BundleVariable } from "../data/manifest";
import { contourSmoothingCells, pressureLevelForIdentity } from "../data/pressure";
import { isDark } from "../ui/theme";
import { type ContourStyle, MAX_NAMED_CONTOURS } from "./layer";

/** Half-widths in device pixels for the two weights a chart draws. Thin
 * enough that a 4 hPa surface analysis does not fill in over a low, heavy
 * enough that the emphasised lines read at a glance. */
export const CONTOUR_WIDTH = 0.6;

export const CONTOUR_EMPHASIS_WIDTH = 1.2;

/** The contour settings for a variable, or null when it is a filled field.
 *
 * Which interval to draw follows the field's `(family, level)` identity;
 * `identity` is a session's, read off the parameter block, and defaults to
 * the naming-convention guess for a poster, which has metadata but no
 * session. The dequantization comes off the bundle's own codebook rather than
 * the level registry: the registry says what to draw, the file says what its
 * codes mean, and a run encoded at a different profile stays correct.
 * A logarithmic codebook has no contour reading at all.
 *
 * The smoothing is measured in cells but meant in degrees, so it follows
 * the grid the plane is on (`contourSmoothingCells`); `longitudeStep` is
 * that grid's, the session's own or the poster's, and the quarter-degree
 * default stands for the callers that only ask whether there is a chart
 * here at all. */
export function contourStyleFor(
  variable: BundleVariable,
  identity: VariableIdentity | null = identityForBundleId(variable.id),
  overlay = false,
  longitudeStep = 0.25,
): ContourStyle | null {
  const level = pressureLevelForIdentity(identity);
  if (!level || variable.quantization.type !== "linear") return null;
  const smoothing = contourSmoothingCells(longitudeStep);
  if (overlay) {
    // Lines over another field: no fill of their own, and one ink that reads
    // on every ground the fills use — near-white on the dark theme's slates,
    // the paper theme's ink on white — a shade lighter than the chart's so
    // the field underneath stays the subject.
    return {
      offset: variable.quantization.offset,
      scale: variable.quantization.scale,
      interval: level.contourInterval,
      emphasisInterval: level.emphasisInterval ?? 0,
      values: (level.emphasisContours ?? []).slice(0, MAX_NAMED_CONTOURS),
      lineWidth: CONTOUR_WIDTH,
      emphasisWidth: CONTOUR_EMPHASIS_WIDTH,
      lineColor: isDark ? [1, 1, 1, 0.85] : [0.11, 0.1, 0.09, 0.85],
      fillAlpha: 0,
      smoothing,
    };
  }
  return {
    offset: variable.quantization.offset,
    scale: variable.quantization.scale,
    interval: level.contourInterval,
    emphasisInterval: level.emphasisInterval ?? 0,
    values: (level.emphasisContours ?? []).slice(0, MAX_NAMED_CONTOURS),
    lineWidth: CONTOUR_WIDTH,
    emphasisWidth: CONTOUR_EMPHASIS_WIDTH,
    // Chart lines are drawn in the ground's opposite: near-white on the dark
    // ocean, the paper theme's ink on its chart stock.
    lineColor: isDark ? [0.94, 0.96, 1, 1] : [0.11, 0.1, 0.09, 1],
    // A low-saturation fill under the lines: enough to read a ridge from a
    // trough at a glance, faint enough that the lines stay the subject.
    fillAlpha: 0.45,
    smoothing,
  };
}
