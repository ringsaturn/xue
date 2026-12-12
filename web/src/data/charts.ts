import type { MessageKey } from "../ui/i18n/i18n";
import { linearCodebookOffset, linearCodebookRange, logCodebook, type RegistryVariableId } from "./codebooks";
import type { ChartFamily, VariableIdentity } from "./identity";
import {
  CAT_LEVELS,
  ISOBARIC_LEVELS,
  type IsobaricLevel,
  type PressureLevel,
  RELV_LEVELS,
  registeredLevels,
} from "./manifest";

/**
 * The chart knowledge of each chart family (identity.ts `ChartFamily`):
 * the ramp its palette paints with, the span and ticks of its legend, the
 * ceiling of its magnitude as a vector, and the kind it reads as (a wave
 * height, a soil layer). One row per family in `CHARTS`, so a family added
 * to `ChartFamily` without a row is a type error rather than the
 * temperature ramp over its codebook.
 *
 * The codebook ranges are the registry's (`registry.ts`, read through
 * `codebooks.ts`); the domains, ceilings and steps written here are held
 * inside them by the per-family tests in `tests/web/`, and the whole
 * record by `tests/web/chartknowledge.test.ts`.
 */

/** The cloud water volume's chart span, in g/kg: its codebook's. */
export const CLOUD_WATER_CHART_MAX = 2.5;

/** True when a level is one of those the encoders register every isobaric
 * family on. Chart knowledge exists only there; a field on any other
 * surface is drawn generically from its own codebook. */
function isRegisteredLevel(level: number | null): level is IsobaricLevel {
  return level !== null && (ISOBARIC_LEVELS as readonly number[]).includes(level);
}

/** True when the registry has this family on this surface, the surfaces
 * above 100 hPa included (`registeredLevels`). */
function isRegisteredLevelOf(family: string, level: number | null): level is PressureLevel {
  return level !== null && (registeredLevels(family) as readonly number[]).includes(level);
}

/** Codebook coverage of one filled isobaric scalar, keyed by what the field
 * *is* rather than by what it is called. Null for a family or a surface the
 * encoders register nothing on. */
export function isobaricRange(family: ChartFamily, level: number | null): readonly [number, number] | null {
  if (!isRegisteredLevelOf(family, level)) return null;
  const surfaces = chartRow(family)?.codebookSurfaces;
  if (surfaces === undefined) return null;
  if (surfaces !== "registered" && !surfaces.includes(level)) return null;
  // Registered: `isRegisteredLevelOf` read the id off the registry, and a
  // family listing its surfaces has a codebook on each.
  return linearCodebookRange(`${family}${level}` as RegistryVariableId);
}

/** The relative vorticity's chart span, in 10⁻⁵ s⁻¹: ±30, where a synoptic
 * trough or a frontal shear line reads; a typhoon core passes 90, and the
 * codebook's ±127 keeps it distinct in a probe while the ramp holds its
 * last colour. The same on every surface. */
export const VORTICITY_CHART_MAX = 30;

/** The clear-air turbulence codebook's top, in m^(2/3) s⁻¹ (0.005 a code
 * over 127 codes, the same on every jet level). EDR in the free atmosphere
 * rarely passes 0.6, so the top code is the extreme. */
export const CAT_CODEBOOK_MAX = linearCodebookRange(`cat${CAT_LEVELS[0]}`)[1];

/** The turbulence intensity classes, by the EDR (the cube root of the eddy
 * dissipation rate, m^(2/3) s⁻¹) that opens each, weakest first. ICAO
 * Annex 3 reports nil at or under 0.10, light above 0.10, moderate from
 * 0.20 and severe from 0.45 (peak EDR); the WAFS gridded forecast's SIGWX
 * marks severe already from 0.35, and that forecast threshold splits the
 * Annex 3 moderate class in two so a reader sees where a forecaster would
 * draw severe. The classes are stepped, not a ramp: an intensity class is
 * what a pilot report and a SIGWX chart speak in. Nil is transparent, so
 * the map stays legible where nothing is forecast. Each `from` is
 * inclusive except light's, which Annex 3 opens strictly above 0.10. */
export const CAT_CLASSES: readonly {
  from: number;
  /** True when `from` itself still belongs to the class below. */
  exclusive: boolean;
  rgb: readonly [number, number, number];
  alpha: number;
  labelKey: MessageKey;
}[] = [
  { from: 0.1, exclusive: true, rgb: [126, 196, 206], alpha: 120, labelKey: "legendCatLight" },
  { from: 0.2, exclusive: false, rgb: [238, 200, 66], alpha: 215, labelKey: "legendCatModerate" },
  { from: 0.35, exclusive: false, rgb: [236, 122, 44], alpha: 235, labelKey: "legendCatModerateSevere" },
  { from: 0.45, exclusive: false, rgb: [196, 30, 70], alpha: 250, labelKey: "legendCatSevere" },
];

/** The class index an EDR falls in (0 the weakest listed class), or -1 for
 * nil. Comparisons carry a tolerance well under the codebook's 0.005 step,
 * so a decoded code that sits on a threshold (0.20 is code 40, read back
 * as 0.2000000000000000111) lands where the threshold says. */
export function catClass(edr: number): number {
  const epsilon = 1e-9;
  let index = -1;
  for (const [at, entry] of CAT_CLASSES.entries()) {
    if (entry.exclusive ? edr > entry.from + epsilon : edr >= entry.from - epsilon) index = at;
  }
  return index;
}

/** The θe ramp's domain on one surface: the middle hundred kelvin of the
 * level's codebook — 255–355 K at 850 hPa, where a moist tropical air mass
 * sits near 350 and a polar one near 280 — so the legend reads in twenties.
 * An unregistered level takes the 850 hPa window. */
export function thetaEPaletteDomain(level: number | null): readonly [number, number] {
  // A 127 K window at 0.5 K a code, placed per level by the codebook.
  const offset = linearCodebookOffset(`thetae${isRegisteredLevel(level) ? level : 850}`);
  return [offset + 25, offset + 125];
}

/** The ω ramp's domain: ±2.5 Pa/s, where synoptic ascent lives; the
 * codebook keeps going to ±6.35 so a convective core stays distinct in a
 * probe, but the ramp saturates before it. */
export const OMEGA_PALETTE_MAX = 2.5;

/** The temperature ramp's domain on one surface. Up to 700 hPa the absolute
 * ramp the 2 m field uses, so the 0 °C isotherm keeps its colour where it
 * decides rain from snow; higher up the whole troposphere is below freezing
 * and the same ramp would paint every surface one blue, so the ramp is laid
 * over the level's own sixty-degree window instead. */
const UPPER_TEMPERATURE_DOMAINS: Partial<Record<PressureLevel, readonly [number, number]>> = {
  650: [-45, 15],
  600: [-50, 10],
  550: [-55, 5],
  500: [-60, 0],
  450: [-60, 0],
  400: [-65, -5],
  350: [-70, -10],
  300: [-75, -15],
  250: [-80, -20],
  200: [-85, -25],
  // The lower stratosphere: the tropical tropopause and the Antarctic
  // winter near -90, the summer pole near -35.
  150: [-90, -30],
  100: [-90, -30],
  // Higher up the tropical air warms with height and the winter vortex
  // stays near -85, while a sudden warming lifts the polar air towards
  // -20 by 20 hPa: the window climbs with it.
  70: [-90, -30],
  50: [-90, -30],
  30: [-85, -25],
  20: [-80, -20],
  // 10 hPa spans more: the winter vortex near -85 and the summer pole
  // near -15, so the window is seventy degrees wide.
  10: [-85, -15],
};

/** `level` is the isobaric surface in hPa, or null for the 2 m member, which
 * takes the absolute ramp. */
export function temperaturePaletteDomain(level: number | null): readonly [number, number] {
  return (isRegisteredLevelOf("tmp", level) ? UPPER_TEMPERATURE_DOMAINS[level] : undefined) ?? [-60, 50];
}

/** The part of the ramp's domain the level's codebook can actually hold —
 * what the legend spans. 850 hPa stops at 45 °C, 700 hPa at 35. */
export function temperatureLegendRange(level: number | null): readonly [number, number] {
  const [low, high] = temperaturePaletteDomain(level);
  const range = isobaricRange("tmp", level);
  if (!range) return [low, high];
  return [Math.max(low, range[0]), Math.min(high, range[1])];
}

/** The ocean set's chart ceilings, in the same spirit. Sea ice thickness
 * reads to 5 m, the whole codebook. Significant wave height saturates at
 * 10 m: a storm sea, past which the codebook's 25.4 m keeps the extreme
 * distinct in a probe. The primary period reads to 20 s, the longest swell
 * that crosses an ocean. Held inside the
 * registry's codebooks by `tests/web/ocean.test.ts`. */
export const ICE_THICKNESS_CHART_MAX = 5;
export const WAVE_HEIGHT_CHART_MAX = 10;
export const WAVE_PERIOD_CHART_MAX = 20;

/** The wave fields by kind, whichever part of the sea they describe: the
 * combined sea, the wind sea or the first swell. Each kind reads on one
 * ramp and one legend, so a metre of swell is the colour a metre of
 * combined sea is. */
export function isWaveHeight(family: ChartFamily): boolean {
  return chartRow(family)?.wave === "height";
}
export function isWavePeriod(family: ChartFamily): boolean {
  return chartRow(family)?.wave === "period";
}
export function isWaveDirection(family: ChartFamily): boolean {
  return chartRow(family)?.wave === "direction";
}
/** The vectors whose magnitude is a wave height: drawn with the height's
 * ramp, its ceiling and its legend, and with particles at the wave pace. */
export function isWaveVector(family: ChartFamily): boolean {
  return chartRow(family)?.wave === "vector";
}

/** The surface diagnostics' chart ceilings — where each palette saturates
 * and what its legend spans, narrower than the codebook where the codebook
 * keeps headroom the chart does not need. Gust reuses the wind speed ramp
 * stretched to 50 m/s: a 10 m wind rarely passes 30, a gust routinely does,
 * and 50 is a category-3 typhoon's. CAPE saturates at 5000 J/kg, the top
 * class of a severe-weather chart; the codebook's 6350 keeps the rare
 * extreme distinct in a probe without stretching the ramp for it. Cloud
 * cover is the whole 0–100 %. Held inside the
 * registry's codebooks by `tests/web/surface.test.ts`. */
export const GUST_SPEED_MAX = 50;
export const CAPE_CHART_MAX = 5000;

/** Precipitable water reads to 80 kg/m² (numerically a millimetre of water):
 * a saturated tropical column, past which the codebook's 127 kg/m² holds the
 * extreme for a probe without stretching the ramp. */
export const PWAT_CHART_MAX = 80;
/** Convective inhibition reads over the cap a forecaster acts on, 0 down to
 * -200 J/kg; the codebook runs on to -1016 so a strong cap stays distinct in
 * a probe. The ramp is one-sided and negative: 0 is transparent. */
export const CIN_CHART_RANGE: readonly [number, number] = [-200, 0];
/** The planetary boundary layer height reads to 4 km — a deep desert or
 * marine boundary layer; the codebook runs to 5080 m. */
export const PBL_CHART_MAX = 4000;

/** The soil temperature reads over ±50 °C, the 2 m ramp's colours at the
 * same values so frozen ground is the blue frozen air is; the codebook runs
 * from −60.5 to 66 °C (−61, its bottom, is no soil) and holds a desert
 * skin's afternoon in a probe past the ramp's top. */
export const SOIL_TEMPERATURE_CHART_RANGE: readonly [number, number] = [-50, 50];
/** Volumetric soil moisture reads to 0.5 m³/m³, about the porosity of a
 * saturated loam; the codebook's 1.0 keeps a peat or an ice sheet's
 * reading distinct in a probe without stretching the ramp for it. */
export const SOIL_MOISTURE_CHART_MAX = 0.5;

/** Whether a chart family is one of the soil temperature layers, or one
 * of the soil moisture layers. */
export function isSoilTemperature(family: ChartFamily): boolean {
  return chartRow(family)?.soil === "temperature";
}
export function isSoilMoisture(family: ChartFamily): boolean {
  return chartRow(family)?.soil === "moisture";
}

/** The precipitation-type legend: WMO code table 4.201's values GFS
 * reports, each with the colour a chart paints it in and the message key
 * its legend swatch reads under. A categorical field, so its legend is a
 * key of swatches, not a bar (`variables.ts::SurfaceEntry.legendKey`), and
 * code 0 (no precipitation) is transparent and not in the key. The colours
 * are the palette's own (`palettes.ts`). */
export const PTYPE_CLASSES: readonly { code: number; rgb: readonly [number, number, number]; labelKey: MessageKey }[] =
  [
    { code: 1, rgb: [58, 123, 214], labelKey: "legendPtypeRain" },
    { code: 3, rgb: [226, 111, 168], labelKey: "legendPtypeFreezingRain" },
    { code: 5, rgb: [205, 224, 242], labelKey: "legendPtypeSnow" },
    { code: 8, rgb: [138, 92, 196], labelKey: "legendPtypeIcePellets" },
  ];

/** The same for ECMWF's type, which names three classes NCEP's flags do not. */
export const PTYPE_ECMWF_CLASSES: readonly {
  code: number;
  rgb: readonly [number, number, number];
  labelKey: MessageKey;
}[] = [
  { code: 1, rgb: [58, 123, 214], labelKey: "legendPtypeRain" },
  { code: 3, rgb: [226, 111, 168], labelKey: "legendPtypeFreezingRain" },
  { code: 5, rgb: [205, 224, 242], labelKey: "legendPtypeSnow" },
  { code: 6, rgb: [150, 190, 232], labelKey: "legendPtypeWetSnow" },
  { code: 7, rgb: [236, 150, 206], labelKey: "legendPhaseMix" },
  { code: 8, rgb: [138, 92, 196], labelKey: "legendPtypeIcePellets" },
  { code: 12, rgb: [200, 70, 120], labelKey: "legendPtypeFreezingDrizzle" },
];

/** The return-period classes of the EFAS discharge (`disrp`), the code
 * the encoder writes for each, in the EFAS web map's colours: a river
 * below its 1.5-year flood level a faint grey-blue so the network still
 * reads, then light yellow, yellow, red and purple for the 1.5-, 2-, 5- and
 * 20-year levels. A class field: its legend is a key of swatches and it is
 * drawn cell by cell, never blended between classes
 * (`VariableSpec.sampling`). Code 0 is no class — a cell that is not a
 * river, or one EFAS does not evaluate — the way the soil fields' bottom
 * code is no soil: transparent, in no key, and no reading at a pin. */
export const DISRP_CLASSES: readonly {
  code: number;
  rgb: readonly [number, number, number];
  alpha: number;
  labelKey: MessageKey;
}[] = [
  { code: 1, rgb: [150, 170, 190], alpha: 110, labelKey: "legendDisrpBelow" },
  { code: 2, rgb: [255, 240, 140], alpha: 255, labelKey: "legendDisrp1p5" },
  { code: 3, rgb: [250, 200, 0], alpha: 255, labelKey: "legendDisrp2" },
  { code: 4, rgb: [230, 30, 30], alpha: 255, labelKey: "legendDisrp5" },
  { code: 5, rgb: [150, 40, 170], alpha: 255, labelKey: "legendDisrp20" },
];

/** The legend label of one return-period class code, or null for code 0
 * (no class) and anything the table does not hold — what a pin reads. */
export function disrpClassLabelKey(code: number): MessageKey | null {
  return DISRP_CLASSES.find((entry) => entry.code === code)?.labelKey ?? null;
}

/** The river discharge's chart: its codebook (`log1p`, trace 0.1 m³/s,
 * scale 10, maximum 100 000) and the 10 000 m³/s the legend reads to — a
 * great river in flood; the Danube's mouth peaks near it. */
export const DISCHARGE_CHART: AerosolChart = { ...logCodebook("dis06"), chartMax: 10_000 };
/** The upstream area's chart: its codebook (`log1p`, trace 1 km², scale
 * 100, maximum 10⁷) and the 100 000 km² the legend reads to, a large
 * river basin; the Danube's whole is about 800 000. */
export const UPSTREAM_CHART: AerosolChart = { ...logCodebook("upstream"), chartMax: 100_000 };

/** The value span a filled scalar's legend reads over, or null where the
 * span is the codebook's own: a registered temperature surface takes its
 * windowed domain, a surface diagnostic its chart ceiling. */
export function scalarLegendRange(identity: VariableIdentity): readonly [number, number] | null {
  const { family, level, vector } = identity;
  if (vector) return null;
  return chartRow(family)?.range(level) ?? null;
}

/** The aerosol set's codebooks and chart ceilings. The codebooks are
 * logarithmic (`log1p`, the precipitation's shape), the registry's:
 * the optical depths to 5, the fine particulates to 1000 µg/m³, the
 * coarse to 2000. The chart reads over less where the codebook keeps
 * headroom a legend does not need: an optical depth of 5 is the thickest
 * dust storm, and the ramp runs the whole way; PM2.5 saturates at 500
 * µg/m³ (the top of the US AQI's hazardous band is 500) and the PM10
 * fields at 1000, past which the codebook keeps a plume distinct in a
 * probe. The dust model's surface concentration of every size
 * (`dustsfc`, no GEFS-Aerosols field) is coded to
 * 50000 µg/m³ and read the whole way: a dust storm's core passes 30000
 * at the surface. Because the codebook is logarithmic, the legend's
 * evenly spaced ticks fall on values that are not round (`logLegend`). */
export interface AerosolChart {
  trace: number;
  scale: number;
  maximum: number;
  chartMax: number;
}
/** The ceiling each aerosol field's legend reads to; the codebook beside
 * it is the registry's. */
const AEROSOL_CHART_MAX: Readonly<Record<AerosolChartFamily, number>> = {
  aod: 5,
  aoddust: 5,
  aodsalt: 5,
  aodsulf: 5,
  aodorg: 5,
  aodbc: 5,
  pm25: 500,
  pm10: 1000,
  pm10dust: 1000,
  dustsfc: 50000,
  smokesfc: 500,
  dustfine: 500,
  dustcoarse: 1000,
  aotk: 5,
};
export const AEROSOL_CHARTS: Readonly<Record<AerosolChartFamily, AerosolChart>> = Object.fromEntries(
  (Object.entries(AEROSOL_CHART_MAX) as [AerosolChartFamily, number][]).map(([family, chartMax]) => [
    family,
    { ...logCodebook(family), chartMax },
  ]),
) as Record<AerosolChartFamily, AerosolChart>;
type AerosolChartFamily =
  | "aod"
  | "aoddust"
  | "aodsalt"
  | "aodsulf"
  | "aodorg"
  | "aodbc"
  | "pm25"
  | "pm10"
  | "pm10dust"
  | "dustsfc"
  | "smokesfc"
  | "dustfine"
  | "dustcoarse"
  | "aotk";

/** The aerosol chart of a family, or null for any other. */
export function aerosolChart(family: ChartFamily): AerosolChart | null {
  return (AEROSOL_CHARTS as Partial<Record<ChartFamily, AerosolChart>>)[family] ?? null;
}

/** Whether a family is one of the aerosol set. */
export function isAerosolFamily(family: ChartFamily): family is AerosolChartFamily {
  return family in AEROSOL_CHARTS;
}

/** Six legend ticks, coarsest first, across a logarithmic codebook from
 * zero to `chartMax`: the values at the bar's five even divisions, each
 * rounded to two significant figures, so a tick sits where the colour it
 * labels is — on a log ramp the round values do not. */
export function logLegend(chart: AerosolChart): string[] {
  const lo = Math.log1p(chart.trace / chart.scale);
  const hi = Math.log1p(chart.chartMax / chart.scale);
  const ticks: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const unit = 1 - index / 5;
    const value = unit === 0 ? 0 : chart.scale * Math.expm1(lo + unit * (hi - lo));
    ticks.push(value === 0 ? "0" : String(Number(value.toPrecision(value >= 100 ? 2 : 1))));
  }
  return ticks;
}

/** The infrared window's domain, in the file's kelvin: −90 °C to 60 °C,
 * which is what the legend reads in (`units.ts`), from just above the
 * 180 K fill outside the disk to the hottest surface a 10 µm channel
 * sees. */
export const BRIGHTNESS_TEMPERATURE_CHART_RANGE: readonly [number, number] = [183.15, 333.15];
/** The same domain in Celsius, for the legend's ticks. */
const BRIGHTNESS_TEMPERATURE_LEGEND_RANGE: readonly [number, number] = [-90, 60];
/** The 3.9 µm window's domain: from cold cloud tops to the 120 °C a
 * fire pixel reads at the 0.04° grid, short of the codebook's 407.7 K top
 * where the sensors saturate. */
export const SHORTWAVE_WINDOW_CHART_RANGE: readonly [number, number] = [193.15, 393.15];
const SHORTWAVE_WINDOW_LEGEND_RANGE: readonly [number, number] = [-80, 120];

/** Visibility reads to 25 km — the codebook's 25.4 without the odd tenth;
 * the ramp is transparent long before that. */
export const VISIBILITY_CHART_MAX = 25;
/** The dew point ramp's domain: the moisture a reader cares about lives
 * between an arid -30 °C and a tropical 30. */
export const DEW_POINT_CHART_RANGE: readonly [number, number] = [-30, 30];
/** The apparent temperature reads over the temperature ramp's own domain,
 * trimmed to ±50 so the legend ticks in twenties; the codebook's extremes
 * beyond it hold the ramp's end colours. */
const APPARENT_CHART_RANGE: readonly [number, number] = [-50, 50];

/** Ceiling of a vector field's magnitude palette: the 10 m wind's 40 m/s,
 * more for the isobaric winds by band of pressure — 60 in the lower
 * troposphere, 80 in the middle, 100 from 450 to 150 hPa where a jet core
 * passes 80, 80 again from 100 to 50 hPa above the cores, and 100 at 30
 * and 20 hPa, where the winter polar night jet passes 80 — the vapour flux's
 * own scale — strong transport is 20–40 g·cm⁻¹·hPa⁻¹·s⁻¹ — and the wave
 * vector's magnitude is the significant wave height, which reads to the
 * height's own chart ceiling. Keyed by the pair the field *is*; a surface
 * with no registered ceiling takes the 10 m one. */
export function vectorMaxMagnitude(family: ChartFamily, level: number | null): number {
  const fixed = chartRow(family)?.magnitude;
  if (fixed !== undefined) return fixed;
  if (!isRegisteredLevelOf(family, level)) return 40;
  if (level >= 700) return 60;
  if (level >= 500) return 80;
  if (level >= 150) return 100;
  if (level >= 50) return 80;
  return 100;
}

/** Six legend ticks, coarsest first, across a range — the same shape every
 * other variable's legend has. `step` rounds the ticks to chart values. */
export function rangeLegend(range: readonly [number, number], step: number): string[] {
  const [low, high] = range;
  const ticks: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const value = high - (index * (high - low)) / 5;
    const rounded = Math.round(value / step) * step;
    ticks.push(Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(step < 0.1 ? 2 : 1));
  }
  return ticks;
}

/** A step that puts six readable ticks across a span — the fallback for a
 * field with no registered legend, whose range is its codebook's own. */
export function niceStep(span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 1;
  return 10 ** Math.floor(Math.log10(span / 5));
}

/** The legend ticks of one identified field: a filled scalar across its
 * palette domain, a vector field from its magnitude ceiling down to zero,
 * a surface diagnostic across its chart ceiling. Null where the pair has no
 * registered legend — the caller then builds one from the file's own
 * codebook. */
export function isobaricLegend(identity: VariableIdentity): string[] | null {
  const { family, level, vector } = identity;
  if (vector) return rangeLegend([0, vectorMaxMagnitude(family, level)], isWaveVector(family) ? 2 : 10);
  return chartRow(family)?.ticks(level) ?? null;
}

/** The spread chart's top, where the ramp saturates: 10 hPa of sea level
 * pressure, a deep low's position uncertain by a day's travel at the end
 * of the range, and 150 m of geopotential height on an isobaric surface,
 * the same trough's spread aloft. The codebooks keep going (25 hPa and
 * 250 m) so a probe still tells the extremes apart. */
export function spreadChartMax(level: number | null): number {
  return level === null ? 10 : 150;
}

/** The temperature spread chart's top: 5 °C, where the members of a 850 hPa
 * temperature disagree across a front a day or two out of place. The
 * codebook keeps going (12.5 °C) for the probe. */
export const TEMPERATURE_SPREAD_CHART_MAX = 5;

/** The temperature anomaly chart's ends, in degrees Celsius either side of
 * zero: the ramp's colours are spread evenly between them and a value
 * beyond takes the end colour. The codebook keeps going for the probe. */
export const TEMPERATURE_ANOMALY_CHART_MAX = 2.5;

/** The anomaly's legend spans the whole ramp. */
const TEMPERATURE_ANOMALY_RANGE: readonly [number, number] = [
  -TEMPERATURE_ANOMALY_CHART_MAX,
  TEMPERATURE_ANOMALY_CHART_MAX,
];

/** The anomaly's six ticks, a degree apart from the ramp's top, each
 * positive one written with its sign. They fall on the half degrees, which
 * keep a decimal in degrees Fahrenheit (4.5, 2.7, 0.9), where a tick on a
 * whole degree would be rounded to a whole one (3.6 to 4). */
function anomalyLegend(): string[] {
  return rangeLegend(TEMPERATURE_ANOMALY_RANGE, 0.5).map((tick) => (Number(tick) > 0 ? `+${tick}` : tick));
}

/** The ramps a palette paints with, by what they are of; `palettes.ts`
 * holds one set of stops per name. `codebook` is no ramp of its own: the
 * temperature ramp over a linear codebook, the precipitation ramp over a
 * logarithmic one, as for a field the shell does not recognize. The vector
 * families name it, since their magnitude is drawn from the wind, vapour
 * flux and wave palettes and never through this one. */
export type ChartRamp =
  | "codebook"
  | "pressure"
  | "temperature"
  | "temperatureOnLevel"
  | "humidity"
  | "specificHumidity"
  | "omega"
  | "thetaE"
  | "turbulence"
  | "vorticity"
  | "precipitation"
  | "solar"
  | "reflectivity"
  | "orography"
  | "gust"
  | "cloud"
  | "cape"
  | "cin"
  | "visibility"
  | "dewPoint"
  | "pwat"
  | "pbl"
  | "ptype"
  | "ptypeEcmwf"
  | "frozenPercent"
  | "freezingLevel"
  | "iceCover"
  | "iceThickness"
  | "waveHeight"
  | "wavePeriod"
  | "waveDirection"
  | "brightnessTemperature"
  | "shortwaveWindow"
  | "dustConfidence"
  | "opticalDepth"
  | "fineParticulate"
  | "coarseParticulate"
  | "dustConcentration"
  | "aurora"
  | "cloudWater"
  | "discharge"
  | "returnPeriod"
  | "upstream"
  | "heightSpread"
  | "temperatureSpread"
  | "probability"
  | "temperatureAnomaly"
  | "soilTemperature"
  | "soilMoisture";

/** What the shell draws one chart family with. */
export interface ChartRow {
  /** The ramp its palette paints with. */
  ramp: ChartRamp;
  /** The span its legend reads over as a filled scalar on a surface (null
   * for a surface member or a single layer), or null where the span is the
   * codebook's own. */
  range(level: number | null): readonly [number, number] | null;
  /** Its legend's six ticks as a filled scalar, coarsest first, or null
   * where none is registered: the caller then builds one from the file's
   * codebook. */
  ticks(level: number | null): string[] | null;
  /** Its magnitude's ceiling as a vector, where that is not the isobaric
   * wind's by band of pressure (`vectorMaxMagnitude`). */
  magnitude?: number;
  /** The wave field it is, whichever part of the sea it describes. */
  wave?: "height" | "period" | "direction" | "vector";
  /** The soil quantity it is a layer of. */
  soil?: "temperature" | "moisture";
  /** The isobaric surfaces it has a linear codebook of its own on
   * (`isobaricRange`): every registered one, or those listed. */
  codebookSurfaces?: "registered" | readonly number[];
}

type Spans = Pick<ChartRow, "range" | "ticks">;

/** No legend of its own: the span and ticks are the codebook's. */
const NO_LEGEND: Spans = { range: () => null, ticks: () => null };

/** One span on every surface, ticked at `step`. */
function spans(range: readonly [number, number], step: number): Spans {
  return { range: () => range, ticks: () => rangeLegend(range, step) };
}

/** A logarithmic chart: the span to its ceiling, ticked where the colours
 * are (`logLegend`). */
function logSpans(chart: () => AerosolChart): Spans {
  return { range: () => [0, chart().chartMax], ticks: () => logLegend(chart()) };
}

function aerosolRow(family: AerosolChartFamily, ramp: ChartRamp): ChartRow {
  return { ramp, ...logSpans(() => AEROSOL_CHARTS[family]) };
}

const PERCENT = spans([0, 100], 20);

/** The wave fields by kind (`isWaveHeight` and the rest). */
const WAVE_HEIGHT: ChartRow = { ramp: "waveHeight", wave: "height", ...spans([0, WAVE_HEIGHT_CHART_MAX], 2) };
const WAVE_PERIOD: ChartRow = { ramp: "wavePeriod", wave: "period", ...spans([0, WAVE_PERIOD_CHART_MAX], 4) };
const WAVE_DIRECTION: ChartRow = { ramp: "waveDirection", wave: "direction", ...spans([0, 360], 45) };

/** The vectors whose magnitude is a wave height read to the height's
 * ceiling. */
const WAVE_VECTOR: ChartRow = { ramp: "codebook", wave: "vector", magnitude: WAVE_HEIGHT_CHART_MAX, ...NO_LEGEND };

const SOIL_TEMPERATURE: ChartRow = {
  ramp: "soilTemperature",
  soil: "temperature",
  ...spans(SOIL_TEMPERATURE_CHART_RANGE, 10),
};
const SOIL_MOISTURE: ChartRow = { ramp: "soilMoisture", soil: "moisture", ...spans([0, SOIL_MOISTURE_CHART_MAX], 0.1) };

/** The chart of every family. */
export const CHARTS: Readonly<Record<ChartFamily, ChartRow>> = {
  hgt: { ramp: "pressure", ...NO_LEGEND },
  tmp: {
    ramp: "temperatureOnLevel",
    range: (level) => (isRegisteredLevelOf("tmp", level) ? temperatureLegendRange(level) : null),
    ticks: (level) => (isRegisteredLevelOf("tmp", level) ? rangeLegend(temperatureLegendRange(level), 5) : null),
    codebookSurfaces: "registered",
  },
  rh: {
    ramp: "humidity",
    range: () => null,
    ticks: (level) => (isRegisteredLevel(level) ? rangeLegend([0, 100], 20) : null),
    codebookSurfaces: "registered",
  },
  spfh: {
    ramp: "specificHumidity",
    range: () => null,
    ticks: (level) => {
      if (!isRegisteredLevel(level)) return null;
      const max = linearCodebookRange(`spfh${level}`)[1];
      return rangeLegend([0, max], max >= 25 ? 5 : max >= 5 ? 1 : 0.25);
    },
    codebookSurfaces: "registered",
  },
  wind: { ramp: "codebook", ...NO_LEGEND },
  // The 80 m and 100 m pairs are winds at hub height: the 10 m ramp's own
  // ceiling, so a speed is the same colour on all three.
  wind80m: { ramp: "codebook", magnitude: 40, ...NO_LEGEND },
  wind100m: { ramp: "codebook", magnitude: 40, ...NO_LEGEND },
  qflux: { ramp: "codebook", magnitude: 50, ...NO_LEGEND },
  vvel: {
    ramp: "omega",
    range: (level) => (isRegisteredLevel(level) ? [-OMEGA_PALETTE_MAX, OMEGA_PALETTE_MAX] : null),
    ticks: (level) => (isRegisteredLevel(level) ? rangeLegend([-OMEGA_PALETTE_MAX, OMEGA_PALETTE_MAX], 0.5) : null),
    codebookSurfaces: "registered",
  },
  thetae: {
    ramp: "thetaE",
    range: (level) => (isRegisteredLevel(level) ? thetaEPaletteDomain(level) : null),
    ticks: (level) => (isRegisteredLevel(level) ? rangeLegend(thetaEPaletteDomain(level), 5) : null),
    codebookSurfaces: "registered",
  },
  // The turbulence's legend is a key of intensity classes, not ticks
  // (`variables.ts`); these back the probe and any caller that wants a bar.
  cat: {
    ramp: "turbulence",
    range: () => [0, CAT_CODEBOOK_MAX],
    ticks: () => rangeLegend([0, 0.5], 0.1),
    codebookSurfaces: CAT_LEVELS,
  },
  relv: { ramp: "vorticity", ...spans([-VORTICITY_CHART_MAX, VORTICITY_CHART_MAX], 10), codebookSurfaces: RELV_LEVELS },
  prate: { ramp: "precipitation", ...NO_LEGEND },
  dswrf: { ramp: "solar", ...NO_LEGEND },
  cref: { ramp: "reflectivity", ...NO_LEGEND },
  orog: { ramp: "orography", ...NO_LEGEND },
  gust: { ramp: "gust", ...spans([0, GUST_SPEED_MAX], 10) },
  tcdc: { ramp: "cloud", ...PERCENT },
  lcdc: { ramp: "cloud", ...PERCENT },
  mcdc: { ramp: "cloud", ...PERCENT },
  hcdc: { ramp: "cloud", ...PERCENT },
  cape: { ramp: "cape", ...spans([0, CAPE_CHART_MAX], 1000) },
  cin: { ramp: "cin", ...spans(CIN_CHART_RANGE, 40) },
  vis: { ramp: "visibility", ...spans([0, VISIBILITY_CHART_MAX], 5) },
  dpt2m: { ramp: "dewPoint", ...spans(DEW_POINT_CHART_RANGE, 6) },
  // The 2 m humidity is the isobaric humidity's quantity: its ramp, so 80 %
  // at the ground is the colour 80 % at 850 hPa is.
  rh2m: { ramp: "humidity", ...PERCENT },
  // The apparent temperature is a temperature: the same ramp, so 30 °C
  // "feels like" is the same orange as 30 °C is.
  aptmp2m: { ramp: "temperature", ...spans(APPARENT_CHART_RANGE, 10) },
  pwat: { ramp: "pwat", ...spans([0, PWAT_CHART_MAX], 10) },
  hpbl: { ramp: "pbl", ...spans([0, PBL_CHART_MAX], 500) },
  // Precipitation type is categorical: the palette steps on its class codes
  // and its legend is a key of swatches (`PTYPE_CLASSES`), with no span.
  ptype: { ramp: "ptype", ...NO_LEGEND },
  ptypeec: { ramp: "ptypeEcmwf", ...NO_LEGEND },
  cpofp: { ramp: "frozenPercent", ...PERCENT },
  fzlvl: { ramp: "freezingLevel", ...spans([0, 6000], 1000) },
  // The skin temperature is a temperature: the 2 m ramp over the 2 m
  // domain, so the sea surface reads in the same colours as the air over
  // it; the codebook's 67 °C desert top holds the ramp's last colour.
  tmpsfc: {
    ramp: "temperature",
    range: () => temperaturePaletteDomain(null),
    ticks: () => rangeLegend(temperaturePaletteDomain(null), 10),
  },
  icec: { ramp: "iceCover", ...PERCENT },
  icetk: { ramp: "iceThickness", ...spans([0, ICE_THICKNESS_CHART_MAX], 1) },
  htsgw: WAVE_HEIGHT,
  perpw: WAVE_PERIOD,
  dirpw: WAVE_DIRECTION,
  wave: WAVE_VECTOR,
  wvhgt: WAVE_HEIGHT,
  wvper: WAVE_PERIOD,
  wvdir: WAVE_DIRECTION,
  swhgt: WAVE_HEIGHT,
  swper: WAVE_PERIOD,
  swdir: WAVE_DIRECTION,
  windwave: WAVE_VECTOR,
  swell: WAVE_VECTOR,
  // The one legend not in the file's unit: kelvin reads in Celsius.
  ir104: {
    ramp: "brightnessTemperature",
    range: () => BRIGHTNESS_TEMPERATURE_CHART_RANGE,
    ticks: () => rangeLegend(BRIGHTNESS_TEMPERATURE_LEGEND_RANGE, 30),
  },
  ir039: {
    ramp: "shortwaveWindow",
    range: () => SHORTWAVE_WINDOW_CHART_RANGE,
    ticks: () => rangeLegend(SHORTWAVE_WINDOW_LEGEND_RANGE, 40),
  },
  dustrgb: { ramp: "codebook", ...NO_LEGEND },
  // The dust confidences read over [0, 1], their codebook less the code
  // under 0.0 that is no data.
  dustcf: { ramp: "dustConfidence", ...spans([0, 1], 0.2) },
  zhouye: { ramp: "dustConfidence", ...spans([0, 1], 0.2) },
  truecolor: { ramp: "codebook", ...NO_LEGEND },
  aod: aerosolRow("aod", "opticalDepth"),
  aoddust: aerosolRow("aoddust", "opticalDepth"),
  aodsalt: aerosolRow("aodsalt", "opticalDepth"),
  aodsulf: aerosolRow("aodsulf", "opticalDepth"),
  aodorg: aerosolRow("aodorg", "opticalDepth"),
  aodbc: aerosolRow("aodbc", "opticalDepth"),
  pm25: aerosolRow("pm25", "fineParticulate"),
  pm10: aerosolRow("pm10", "coarseParticulate"),
  pm10dust: aerosolRow("pm10dust", "coarseParticulate"),
  dustsfc: aerosolRow("dustsfc", "dustConcentration"),
  smokesfc: aerosolRow("smokesfc", "fineParticulate"),
  dustfine: aerosolRow("dustfine", "fineParticulate"),
  dustcoarse: aerosolRow("dustcoarse", "coarseParticulate"),
  aotk: aerosolRow("aotk", "opticalDepth"),
  aurora: { ramp: "aurora", ...NO_LEGEND },
  clw: { ramp: "cloudWater", ...spans([0, CLOUD_WATER_CHART_MAX], 0.5) },
  dis06: { ramp: "discharge", ...logSpans(() => DISCHARGE_CHART) },
  // The return-period class is categorical: a key of swatches, no span.
  disrp: { ramp: "returnPeriod", ...NO_LEGEND },
  upstream: { ramp: "upstream", ...logSpans(() => UPSTREAM_CHART) },
  hgtsd: {
    ramp: "heightSpread",
    range: (level) => [0, spreadChartMax(level)],
    ticks: (level) => rangeLegend([0, spreadChartMax(level)], level === null ? 2 : 30),
  },
  tmpsd: { ramp: "temperatureSpread", ...spans([0, TEMPERATURE_SPREAD_CHART_MAX], 1) },
  pop: { ramp: "probability", ...PERCENT },
  tmpa2m: { ramp: "temperatureAnomaly", range: () => TEMPERATURE_ANOMALY_RANGE, ticks: anomalyLegend },
  tsoil1: SOIL_TEMPERATURE,
  tsoil2: SOIL_TEMPERATURE,
  tsoil3: SOIL_TEMPERATURE,
  tsoil4: SOIL_TEMPERATURE,
  soilw1: SOIL_MOISTURE,
  soilw2: SOIL_MOISTURE,
  soilw3: SOIL_MOISTURE,
  soilw4: SOIL_MOISTURE,
};

/** A family's row, or undefined for a name outside `ChartFamily` (an
 * identity read off a registry entry this build has no type for), which
 * is then drawn generically from its codebook. */
export function chartRow(family: ChartFamily): ChartRow | undefined {
  return Object.hasOwn(CHARTS, family) ? CHARTS[family] : undefined;
}
