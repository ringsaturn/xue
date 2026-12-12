/**
 * The colours of the warming page: the palette the shell builds for the
 * anomaly bundle, read by code.
 *
 * The map draws the store's codes through that palette. Everything else
 * coloured on the page (the year track's stripes, the band grid, the legend,
 * the showcase card) is a value turned into a code of the same codebook and
 * looked up in the same table, so no second ramp is written anywhere. Before
 * a store is open the codebook is the registry's; a build whose registry has
 * no such variable has no scale, and what would be coloured is left plain
 * with its values printed.
 */

import type { BundleVariable, LinearQuantization } from "../../data/bundlemetadata";
import { scalarLegendRange } from "../../data/charts";
import { identityForBundleId, type VariableIdentity } from "../../data/identity";
import { REGISTRY } from "../../data/registry";
import { buildPalette } from "../../render/palettes";
import { ANOMALY_BUNDLE } from "./case";
import { CLIMATE_RECORD } from "./record";
import { BASELINES, type BaselineId, type Codebook, FIRST_YEAR, seriesCodes } from "./warming";

/** What each scale's ends stand at, in kelvin: the map's trend per decade,
 * the stripes of the global mean (whose years differ by tenths of a degree,
 * where a grid cell's differ by degrees) and the band grid. */
export const TREND_SPAN = 1;
export const STRIPE_SPAN = 0.8;
export const BAND_SPAN = 3;

/** The anomaly the ramp's ends stand at where the chart table gives the
 * field no legend range of its own. */
const RAMP_SPAN = 2.5;

export interface AnomalyScale {
  codebook: Codebook;
  /** 256 × RGBA, indexed by code. */
  palette: Uint8Array;
  /** The anomaly, in kelvin, at the ramp's two ends. */
  rampSpan: number;
}

/** The scale of one variable: its codebook, the shell's palette for it and
 * the span its legend reads over. Null for a codebook that is not linear. */
export function scaleOf(variable: BundleVariable, identity: VariableIdentity | null): AnomalyScale | null {
  if (variable.quantization.type !== "linear") return null;
  const range = identity === null ? null : scalarLegendRange(identity);
  const span = range === null ? RAMP_SPAN : Math.max(Math.abs(range[0]), Math.abs(range[1]));
  return {
    codebook: variable.quantization,
    palette: buildPalette(variable, identity),
    rampSpan: Number.isFinite(span) && span > 0 ? span : RAMP_SPAN,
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
