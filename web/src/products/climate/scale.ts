/**
 * The colours of the warming page: the palette the shell builds for the
 * anomaly bundle, read by code.
 *
 * The map draws the store's codes through that palette. Everything else
 * coloured on the page (the year track's stripes, the band strips, the
 * legend, the showcase card) is a value turned into a code of the same
 * codebook and looked up in the same table, so no second ramp is written
 * anywhere. Before a store is open the codebook is the registry's; a build
 * whose registry has no such variable has no scale, and what would be
 * coloured is left plain with its values printed.
 *
 * The page reads the one ramp at three spans. The map's anomaly and the band
 * strips share the ramp's own, which the legend states. The map's trend and
 * the stripes each take a span of their own, the trend's stated by the
 * legend in its place and the stripes' by the two figures at the track.
 */

import type { BundleVariable, LinearQuantization } from "../../data/bundlemetadata";
import { chartRow, scalarLegendRange } from "../../data/charts";
import { identityForBundleId, type VariableIdentity } from "../../data/identity";
import { REGISTRY } from "../../data/registry";
import { buildPalette } from "../../render/palettes";
import { ANOMALY_BUNDLE } from "./case";
import { CLIMATE_RECORD } from "./record";
import { BASELINES, type BaselineId, type Codebook, FIRST_YEAR, seriesCodes, spanCode } from "./warming";

/** What the two other scales' ends stand at, in kelvin: the map's trend
 * per decade, and the stripes of the global mean, whose years differ by
 * tenths of a degree where a grid cell's differ by degrees. */
export const TREND_SPAN = 1;
export const STRIPE_SPAN = 0.8;

/** The anomaly the ramp's ends stand at where the chart table gives the
 * field no legend range of its own. */
const RAMP_SPAN = 2.5;

/** How many ticks a legend carries, as the viewer's does. */
const LEGEND_TICKS = 6;

export interface AnomalyScale {
  codebook: Codebook;
  /** 256 × RGBA, indexed by code. */
  palette: Uint8Array;
  /** The anomaly, in kelvin, at the ramp's two ends. */
  rampSpan: number;
  /** Where the legend is ticked, as shares of the ramp's end from −1 to 1,
   * lowest first: the places the viewer's legend for the field marks. */
  tickShares: number[];
}

/** The legend's tick places for a field, from the chart table's own ticks
 * for it; evenly from end to end where the table registers none. */
function tickSharesOf(identity: VariableIdentity | null, span: number): number[] {
  const even = Array.from({ length: LEGEND_TICKS }, (_, index) => -1 + (2 * index) / (LEGEND_TICKS - 1));
  const ticks = identity === null ? null : (chartRow(identity.family)?.ticks(identity.level) ?? null);
  if (ticks === null) return even;
  const shares = ticks.map((tick) => Number(tick) / span).filter((share) => Number.isFinite(share));
  return shares.length < 2 ? even : shares.map((share) => Math.max(-1, Math.min(1, share))).sort((a, b) => a - b);
}

/** The scale of one variable: its codebook, the shell's palette for it and
 * the span its legend reads over. Null for a codebook that is not linear. */
export function scaleOf(variable: BundleVariable, identity: VariableIdentity | null): AnomalyScale | null {
  if (variable.quantization.type !== "linear") return null;
  const range = identity === null ? null : scalarLegendRange(identity);
  const span = range === null ? RAMP_SPAN : Math.max(Math.abs(range[0]), Math.abs(range[1]));
  const rampSpan = Number.isFinite(span) && span > 0 ? span : RAMP_SPAN;
  return {
    codebook: variable.quantization,
    palette: buildPalette(variable, identity),
    rampSpan,
    tickShares: tickSharesOf(identity, rampSpan),
  };
}

interface RegistryEntry {
  unit: string;
  parameter?: unknown;
  quality: { type: string };
}

/** The scale from the registry's entry for the bundle, for what is coloured
 * with no store open; null where the registry has no such entry. */
export function registeredScale(): AnomalyScale | null {
  const entry = (REGISTRY.variables as Readonly<Record<string, RegistryEntry | undefined>>)[ANOMALY_BUNDLE];
  if (entry?.quality.type !== "linear") return null;
  const variable = {
    numericId: 1,
    id: ANOMALY_BUNDLE,
    label: "",
    unit: entry.unit,
    parameter: entry.parameter,
    quantization: entry.quality as LinearQuantization,
  } as unknown as BundleVariable;
  return scaleOf(variable, identityForBundleId(ANOMALY_BUNDLE));
}

/** A code's colour as CSS, opaque: a stripe or a cell is a swatch, with no
 * map under it for a translucent entry to show. */
export function codeColour(scale: AnomalyScale, code: number): string {
  const at = code * 4;
  return `rgb(${scale.palette[at]}, ${scale.palette[at + 1]}, ${scale.palette[at + 2]})`;
}

/** An anomaly's colour on the map's own scale, held to the ramp's ends. */
export function anomalyColour(scale: AnomalyScale, kelvin: number): string {
  return codeColour(scale, spanCode(scale.codebook, kelvin, scale.rampSpan, scale.rampSpan));
}

/** The ramp from end to end as a CSS gradient, for a legend's bar. */
export function rampGradient(scale: AnomalyScale, stops = 32): string {
  const colours = Array.from({ length: stops + 1 }, (_, index) => {
    const share = index / stops;
    return `${anomalyColour(scale, (share * 2 - 1) * scale.rampSpan)} ${(share * 100).toFixed(1)}%`;
  });
  return `linear-gradient(to right, ${colours.join(", ")})`;
}

/** The colours of the year track: one a year, the global mean against the
 * baseline on the stripes' own span. */
export function stripeColours(scale: AnomalyScale, baseline: BaselineId): string[] {
  return seriesCodes(
    CLIMATE_RECORD.global,
    FIRST_YEAR,
    BASELINES[baseline],
    scale.codebook,
    STRIPE_SPAN,
    scale.rampSpan,
  ).map((code) => codeColour(scale, code));
}

/** Paint the stripes across a canvas, edge to edge; false without a 2D
 * context. The edges are whole pixels, so no seam shows between two years. */
export function paintStripes(canvas: HTMLCanvasElement, colours: readonly string[]): boolean {
  const context = canvas.getContext("2d");
  if (!context || colours.length === 0) return false;
  const { width, height } = canvas;
  colours.forEach((colour, index) => {
    const from = Math.round((index * width) / colours.length);
    const to = Math.round(((index + 1) * width) / colours.length);
    context.fillStyle = colour;
    context.fillRect(from, 0, to - from, height);
  });
  return true;
}
