import { THICKNESS_INPUTS } from "../derive/thickness";
import type { ForecastBundleId, PressureBundleId } from "./manifest";

/**
 * The classic charts: a fill and the contour lines read over it, picked in
 * one press from the field sheet. Each is an ordinary composition
 * (`?type=…&lines=…`, and `&thickness=1000-500` where it draws those), so a
 * chart opened here shares the URL of the same view built by hand.
 *
 * Chart knowledge, like the contour intervals in `pressure.ts`: which
 * pairings forecasters read together is the viewer's to know, not the
 * data's. A run lists only the charts it ships both halves of.
 */
export interface ChartPreset {
  fill: ForecastBundleId;
  lines: PressureBundleId;
  /** Whether the 1000–500 hPa thickness lines are drawn too (thickness.ts). */
  thickness?: boolean;
}

export const CHART_PRESETS: readonly ChartPreset[] = [
  // Thermal advection under the steering flow: the troughs and ridges at
  // 500 hPa over the warm and cold air at 850 hPa.
  { fill: "tmp850", lines: "hgt500" },
  // The jet stream and the upper troughs it runs round.
  { fill: "wind250", lines: "hgt250" },
  // The steering flow itself.
  { fill: "wind500", lines: "hgt500" },
  // Ascent ahead of the 500 hPa troughs.
  { fill: "vvel500", lines: "hgt500" },
  // Mid-level moisture: the cloud bands along the troughs.
  { fill: "rh700", lines: "hgt700" },
  // Low-level warm, moist air and the fronts that bound it.
  { fill: "thetae850", lines: "prmsl" },
  // The surface chart: highs, lows and the air masses between them.
  { fill: "tmp2m", lines: "prmsl" },
  { fill: "wind10m", lines: "prmsl" },
  { fill: "prate", lines: "prmsl" },
  // The forecaster's surface chart: rain under the isobars, and the
  // thickness that says whether it falls as snow (5400 gpm the rough line).
  { fill: "prate", lines: "prmsl", thickness: true },
];

/** The charts a run ships both halves of, in the table's order. */
export function publishedChartPresets(published: (id: ForecastBundleId) => boolean): ChartPreset[] {
  return CHART_PRESETS.filter(
    (preset) =>
      published(preset.fill) && published(preset.lines) && (!preset.thickness || THICKNESS_INPUTS.every(published)),
  );
}
