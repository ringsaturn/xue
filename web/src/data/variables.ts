/**
 * The variable table: everything the shell knows about a field as a thing
 * to show, written once.
 *
 * A variable's *identity* is its GRIB2 parameter block (identity.ts reads
 * it off the file); its *chart* is the palette, range and ceiling keyed by
 * that identity (levels.ts, pressure.ts, palettes.ts). What is left — the
 * instrument code, the headline, the localized label, the legend's ticks,
 * the ground under it, the `?type=` spellings, the meteogram and showcase
 * codes, which rail family and which group of the field sheet it belongs
 * to — is here and nowhere else: one `VariableSpec` per registered bundle
 * id, and every id-keyed table derives from it. `identity.ts` reads the id ↔ identity maps off it;
 * `urlstate.ts` its aliases; `meteogram.ts` and `showcase.ts` their codes;
 * `main.ts` the copy, the legend, the ground and the sheet's groups.
 *
 * Two families live here and are not the same question. `chart` is what
 * the field *is* (a `ChartFamily`: the four cloud covers are four); `family`
 * is which rail tile stands for it (an `IsobaricFamily`: the four cloud
 * covers are one), which no parameter block can say. A single-tile field
 * has `family: null`.
 *
 * The isobaric entries are generated from the family registry rather than
 * written out — the surfaces of a family differ only in the level
 * — and the pressure family's from the level registry. The surface fields
 * are written out, in the order the field sheet lists them.
 */

import { type MessageKey, t } from "../ui/i18n/i18n";
import type { ChartFamily, VariableIdentity } from "./identity";
import {
  CAT_CLASSES,
  DISRP_CLASSES,
  familyLabel,
  type IsobaricFamily,
  isobaricCode,
  isobaricLegend,
  PTYPE_CLASSES,
  PTYPE_ECMWF_CLASSES,
  probabilityLabel,
  probabilityWindowHours,
} from "./levels";
import {
  type BundleParameter,
  CAT_LEVELS,
  ENSEMBLE_IDS,
  type KnownBundleId,
  type PressureLevel,
  RELV_LEVELS,
  registeredEnsemble,
  registeredLevels,
} from "./manifest";
import {
  PRESSURE_BUNDLE_IDS,
  PRESSURE_LEVELS,
  type PressureBundleId,
  pressureCode,
  pressureLabel,
  pressureLegend,
} from "./pressure";
import { REGISTRY } from "./registry";
import {
  FORECAST_KEY,
  MEAN_KEY,
  MEDIAN_KEY,
  SPREAD_FAMILIES,
  SPREAD_KEY,
  statisticKey,
  statisticPercentile,
  statisticProbability,
} from "./statistics";

/** The field sheet's groups, in the order it lists them. A quantity's
 * group is chart knowledge — what a forecaster would file it under — and
 * the sheet's last group, for bundles no entry stands for, is the sheet's
 * own. */
export type FieldGroup =
  | "temperature"
  | "moisture"
  | "soil"
  | "wind"
  | "dynamics"
  | "radiation"
  | "aerosol"
  | "ocean"
  | "hydrology"
  | "satellite"
  | "space";
export const FIELD_GROUPS: readonly FieldGroup[] = [
  "temperature",
  "moisture",
  "soil",
  "wind",
  "dynamics",
  "radiation",
  "aerosol",
  "ocean",
  "hydrology",
  "satellite",
  "space",
];

/** How the renderer reconstructs a field between cell centres
 * (`layer.ts::setSampling`): `smooth` is the bicubic reconstruction every
 * model field takes; `nearest` paints each cell its own value, for a field
 * whose cells are features rather than samples of a smooth surface — a
 * river network one cell wide, which any interpolation would smear into
 * its no-data neighbours and out of sight; `classes` is `nearest` whose
 * frames also step rather than blend, for a class field, where the code
 * halfway between two classes is a third class the data never held. */
export type Sampling = "smooth" | "nearest" | "classes";

/** The ground a field is drawn on, by what its palette needs (main.ts
 * maps each to its tones per theme): an opaque coat's near-void, a
 * translucent wash's slate, the wind's own, the radiation's and the
 * radar's, and the chart stock under the contour lines. */
export type GroundId = "coat" | "slate" | "wind" | "solar" | "radar" | "chart";

export interface VariableSpec {
  id: KnownBundleId;
  /** What the field is; what the palette and the legend range key on. */
  chart: ChartFamily;
  level: PressureLevel | null;
  vector: boolean;
  /** The ensemble statistic the field is (`statistics.ts`), null for a
   * quantity's own field — which is also what an ensemble's median or mean
   * is published under. */
  statistic: string | null;
  /** The rail tile the field is behind, or null for a tile of its own. */
  family: IsobaricFamily | null;
  /** True when the codebook's bottom code is no data rather than a value —
   * a satellite image outside the disk or where a scan segment is missing
   * — so the renderer erodes rather than interpolates across it
   * (`layer.ts::setFloorNoData`). The radar mosaic's 0 dBZ is a value. */
  floorIsNoData: boolean;
  /** How the renderer reconstructs the field between cells (`Sampling`). */
  sampling: Sampling;
  /** The field sheet's group; null for the lines, which are no field. */
  group: FieldGroup | null;
  /** The instrument code, after the model's ("GFS / TMP 2M"). */
  code: string;
  /** The headline over the map, one line at display size. */
  title: readonly string[];
  /** The data card's name for the buffer. */
  bufferTitle: string;
  /** The localized name; read at use, never captured, so it follows a
   * language switch. */
  label: () => string;
  /** The legend's six ticks, coarsest first. */
  legend: () => readonly string[];
  /** Whether the legend bar is the stylesheet's hand-written gradient
   * (`body[data-variable=…] .legend-bar`) or read off the palette. */
  legendGradient: "stylesheet" | "palette";
  /** A key of named swatches in place of the bar and its ticks, for a
   * field that is a picture rather than a ramp (the Dust RGB: what each
   * colour is a sign of). Localized, so read at use like `label`. Null for
   * every field whose legend is a gradient. */
  legendKey: (() => readonly LegendSwatch[]) | null;
  ground: GroundId;
  /** The canonical `?type=` spelling; the id itself is always accepted. */
  urlName: string;
  /** Other accepted spellings, lowercase; unique across the table. */
  urlAliases: readonly string[];
  /** The code a meteogram row labels the field by, where a row reads it. */
  meteogramCode: string | null;
  /** The code a showcase card names the field by. */
  showcaseCode: string;
}

/** One entry of a swatch key: the colour as CSS and what it stands for. */
export interface LegendSwatch {
  color: string;
  label: string;
}

/** The Dust RGB's key, the GOES-R Quick Guide's approximate colours: what
 * the composite makes each thing look like, since the guns are band
 * differences with no unit to tick. The order is the one a forecaster
 * reads it in — the signal first, then what it is told apart from. */
/** The precipitation type's key: one swatch per class, the colours its
 * categorical palette paints (`charts.ts::PTYPE_CLASSES`, `palettes.ts`).
 * Code 0 (no precipitation) is transparent and is no swatch. Built on
 * demand, like the table, so a locale switch reaches it. */
function ptypeKey(): readonly { color: string; labelKey: MessageKey }[] {
  return PTYPE_CLASSES.map(({ rgb, labelKey }) => ({
    color: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
    labelKey,
  }));
}

/** ECMWF's type's key, built the same way. */
function ptypeEcmwfKey(): readonly { color: string; labelKey: MessageKey }[] {
  return PTYPE_ECMWF_CLASSES.map(({ rgb, labelKey }) => ({
    color: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
    labelKey,
  }));
}

/** The clear-air turbulence's key: one swatch per intensity class, the
 * strongest first like a ramp's top tick, each named by its intensity word
 * and the EDR span that opens and closes it (`charts.ts::CAT_CLASSES`).
 * The numbers are instrument values and stay as written in every locale;
 * the unit line above the key says what they are in. Nil is transparent
 * and is no swatch. Built on demand like `ptypeKey`. */
function catKey(): readonly LegendSwatch[] {
  const number = (value: number) => value.toFixed(2);
  return CAT_CLASSES.map((entry, index) => {
    const next = CAT_CLASSES[index + 1];
    const span = next ? `${number(entry.from)}–${number(next.from)}` : `≥ ${number(entry.from)}`;
    return {
      color: `rgba(${entry.rgb[0]}, ${entry.rgb[1]}, ${entry.rgb[2]}, ${(entry.alpha / 255).toFixed(3)})`,
      label: `${t(entry.labelKey)} ${span}`,
    };
  }).reverse();
}

/** The return-period class's key: one swatch per class, the highest
 * first like a ramp's top tick, the colours its palette paints
 * (`charts.ts::DISRP_CLASSES`). Built on demand like `ptypeKey`. */
function disrpKey(): readonly { color: string; labelKey: MessageKey }[] {
  return DISRP_CLASSES.map(({ rgb, alpha, labelKey }) => ({
    color: `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${(alpha / 255).toFixed(3)})`,
    labelKey,
  })).reverse();
}

/** What the true colour picture's colours are: a photograph needs no
 * key to read, but the legend has no bar to show for a composite (the
 * guns are unitless and nothing maps a tick to a value), and without a
 * key it would fall back to the stylesheet's default gradient — so
 * swatches say what the picture is: three for the sunlit side, two for
 * the night side, white infrared cloud over the encoder's dark ground
 * (`TRUE_COLOR_NIGHT_GROUND` in xuebuild/satellite/producers.py). */
const TRUE_COLOR_KEY: readonly { color: string; labelKey: MessageKey }[] = [
  { color: "#f2f2f0", labelKey: "legendTruecolorCloud" },
  { color: "#1f4e8c", labelKey: "legendTruecolorSea" },
  { color: "#6b7d3b", labelKey: "legendTruecolorLand" },
  { color: "#c9cacc", labelKey: "legendTruecolorNightCloud" },
  { color: "#08090d", labelKey: "legendTruecolorNightGround" },
];

const DUST_RGB_KEY: readonly { color: string; labelKey: MessageKey }[] = [
  { color: "#e34fb8", labelKey: "legendDustDust" },
  { color: "#7a1a1a", labelKey: "legendDustThickHigh" },
  { color: "#141414", labelKey: "legendDustThinHigh" },
  { color: "#b98b3c", labelKey: "legendDustMid" },
  { color: "#c8d64a", labelKey: "legendDustLow" },
  { color: "#9fc0e6", labelKey: "legendDustDesert" },
  { color: "#2653a8", labelKey: "legendDustSurface" },
];

interface SurfaceEntry {
  id: KnownBundleId;
  chart: ChartFamily;
  vector?: boolean;
  family?: IsobaricFamily;
  group: FieldGroup;
  code: string;
  title: readonly string[];
  bufferTitle: string;
  labelKey: MessageKey;
  /** Six fixed ticks, else the chart ceiling's (`isobaricLegend`). */
  legend?: readonly string[];
  legendGradient?: "stylesheet";
  /** A swatch key in place of the bar (`VariableSpec.legendKey`). */
  legendKey?: readonly { color: string; labelKey: MessageKey }[];
  floorIsNoData?: boolean;
  sampling?: Sampling;
  ground: GroundId;
  urlName: string;
  urlAliases?: readonly string[];
  meteogramCode?: string;
  showcaseCode: string;
}

function surface(entry: SurfaceEntry): VariableSpec {
  const identity: VariableIdentity = { family: entry.chart, level: null, vector: entry.vector ?? false };
  return {
    id: entry.id,
    chart: entry.chart,
    level: null,
    vector: entry.vector ?? false,
    statistic: null,
    family: entry.family ?? null,
    floorIsNoData: entry.floorIsNoData ?? false,
    sampling: entry.sampling ?? "smooth",
    group: entry.group,
    code: entry.code,
    title: entry.title,
    bufferTitle: entry.bufferTitle,
    label: () => t(entry.labelKey),
    legend: entry.legend ? () => entry.legend! : entry.legendKey ? () => [] : () => isobaricLegend(identity) ?? [],
    legendGradient: entry.legendGradient ?? "palette",
    legendKey: entry.legendKey
      ? () => entry.legendKey!.map((swatch) => ({ color: swatch.color, label: t(swatch.labelKey) }))
      : null,
    ground: entry.ground,
    urlName: entry.urlName,
    urlAliases: entry.urlAliases ?? [],
    meteogramCode: entry.meteogramCode ?? null,
    showcaseCode: entry.showcaseCode,
  };
}

interface IsobaricEntry {
  family: IsobaricFamily & ChartFamily;
  vector?: boolean;
  group: FieldGroup;
  /** The headline's word after the level ("850 hPa Temperature"). */
  word: string;
  /** The showcase card's family word ("T 850MB"). */
  showcaseWord: string;
  ground: GroundId;
  /** Spellings for particular levels, on top of the family rule
   * `urlstate.ts` resolves (`t850`, `z500`). */
  urlAliases?: Partial<Record<PressureLevel, readonly string[]>>;
  /** The surfaces the family is registered on; the registry's
   * (`registeredLevels`) when absent. */
  levels?: readonly PressureLevel[];
  /** A swatch key in place of the bar (`VariableSpec.legendKey`). */
  legendKey?: () => readonly LegendSwatch[];
}

function isobaric(entry: IsobaricEntry): VariableSpec[] {
  return (entry.levels ?? registeredLevels(entry.family)).map((level) => {
    const id = `${entry.family}${level}` as KnownBundleId;
    const identity: VariableIdentity = { family: entry.family, level, vector: entry.vector ?? false };
    return {
      id,
      chart: entry.family,
      level,
      vector: entry.vector ?? false,
      statistic: null,
      family: entry.family,
      floorIsNoData: false,
      sampling: "smooth",
      group: entry.group,
      code: isobaricCode(id),
      title: [`${level} hPa`, entry.word],
      bufferTitle: `${entry.word} buffer`,
      label: () => familyLabel(id),
      legend: entry.legendKey ? () => [] : () => isobaricLegend(identity) ?? [],
      legendGradient: "palette",
      legendKey: entry.legendKey ?? null,
      ground: entry.ground,
      urlName: id,
      urlAliases: entry.urlAliases?.[level] ?? [],
      meteogramCode: null,
      showcaseCode: `${entry.showcaseWord} ${level}MB`,
    };
  });
}

/** The soil layers of one quantity, top first: the same chart at four
 * depths, so they differ only in the layer's index. The layer is an
 * index, not a depth (levels.ts), and the copy says so: "LAYER 1", never
 * "0–10 CM". A level-row family like the cloud covers, with no soil at the
 * codebook's bottom (`floorIsNoData`). */
function soil(entry: {
  prefix: "tsoil" | "soilw";
  group: FieldGroup;
  word: string;
  title: string;
  bufferTitle: string;
  ground: GroundId;
  urlWords: readonly string[];
  showcaseWord: string;
}): VariableSpec[] {
  return ([1, 2, 3, 4] as const).map((layer) =>
    surface({
      id: `${entry.prefix}${layer}`,
      chart: `${entry.prefix}${layer}`,
      family: entry.prefix,
      group: entry.group,
      code: `${entry.word} L${layer}`,
      title: [entry.title, `Layer ${layer}`],
      bufferTitle: entry.bufferTitle,
      labelKey: `varLabel${entry.prefix === "tsoil" ? "Tsoil" : "Soilw"}${layer}`,
      floorIsNoData: true,
      ground: entry.ground,
      urlName: `${entry.prefix}${layer}`,
      urlAliases: entry.urlWords.map((word) => `${word}${layer}`),
      showcaseCode: `${entry.showcaseWord} L${layer}`,
    }),
  );
}

/** The pressure family, from the level registry: drawn as lines, never a
 * field, so no group; the sea level pressure is the one meteogram reads. */
function pressure(): VariableSpec[] {
  return PRESSURE_BUNDLE_IDS.map((id: PressureBundleId) => {
    const level = PRESSURE_LEVELS[id].levelHpa as PressureLevel | null;
    return {
      id,
      chart: "hgt",
      level,
      vector: false,
      statistic: null,
      family: "hgt",
      floorIsNoData: false,
      sampling: "smooth",
      group: null,
      code: pressureCode(id),
      title: level === null ? ["Sea Level", "Pressure"] : [`${level} hPa`, "Height"],
      bufferTitle: level === null ? "Pressure buffer" : "Height buffer",
      label: () => pressureLabel(id),
      legend: () => pressureLegend(id),
      legendGradient: "palette",
      legendKey: null,
      ground: "chart",
      urlName: id === "prmsl" ? "pressure" : id,
      // The subtropical high is read off the 500 hPa chart, so the view has
      // the name people look for as well as the level's own.
      urlAliases: id === "prmsl" ? ["mslp", "msl"] : id === "hgt500" ? ["subtropicalhigh"] : [],
      meteogramCode: id === "prmsl" ? "PRMSL" : null,
      showcaseCode: id === "prmsl" ? "MSLP" : `HGT ${level}MB`,
    };
  });
}

/** The table, in the field sheet's order: group by group, a family's
 * levels beside its surface member. Built on first use rather than at
 * load, so importing the module costs nothing until a field is asked
 * about. */
function buildSpecs(): readonly VariableSpec[] {
  return [
    // Temperature. The opaque coats sit on the near-void ground.
    surface({
      id: "tmp2m",
      chart: "tmp",
      family: "tmp",
      group: "temperature",
      code: "TMP 2M",
      title: ["Surface", "Temperature"],
      bufferTitle: "Temperature buffer",
      labelKey: "varLabelTmp2m",
      legend: ["50", "30", "10", "-10", "-30", "-60"],
      legendGradient: "stylesheet",
      ground: "coat",
      urlName: "temp",
      urlAliases: ["temperature", "tmp", "t2m"],
      meteogramCode: "TMP",
      showcaseCode: "TEMP",
    }),
    ...isobaric({ family: "tmp", group: "temperature", word: "Temperature", showcaseWord: "T", ground: "coat" }),
    surface({
      id: "aptmp2m",
      chart: "aptmp2m",
      group: "temperature",
      code: "APTMP 2M",
      title: ["Apparent", "Temperature"],
      bufferTitle: "Apparent temperature buffer",
      labelKey: "varLabelAptmp2m",
      ground: "coat",
      urlName: "feelslike",
      urlAliases: ["apparent", "aptmp"],
      showcaseCode: "FEELS",
    }),
    surface({
      id: "dpt2m",
      chart: "dpt2m",
      group: "temperature",
      code: "DPT 2M",
      title: ["Dew", "Point"],
      bufferTitle: "Dew point buffer",
      labelKey: "varLabelDpt2m",
      ground: "coat",
      urlName: "dewpoint",
      urlAliases: ["dew", "td"],
      meteogramCode: "DPT",
      showcaseCode: "DEWPT",
    }),
    // The 2 m relative humidity is the humidity family's surface member, as
    // the 2 m temperature is the temperature's: a moisture wash on the
    // isobaric humidity's ramp and the slate under it.
    surface({
      id: "rh2m",
      chart: "rh2m",
      family: "rh",
      group: "moisture",
      code: "RH 2M",
      title: ["Surface", "Humidity"],
      bufferTitle: "Humidity buffer",
      labelKey: "varLabelRh2m",
      ground: "slate",
      urlName: "rh2m",
      urlAliases: ["humidity2m"],
      showcaseCode: "RH 2M",
    }),
    // The skin temperature is a coat like the 2 m temperature; `sst` is what
    // it is searched for, though over land it is the ground's skin.
    surface({
      id: "tmpsfc",
      chart: "tmpsfc",
      group: "temperature",
      code: "TMP SFC",
      title: ["Sea Surface", "Temperature"],
      bufferTitle: "Surface temperature buffer",
      labelKey: "varLabelTmpsfc",
      ground: "coat",
      urlName: "sst",
      urlAliases: ["skin", "skintemp", "tsfc"],
      showcaseCode: "SST",
    }),
    // The 2 m temperature anomaly is a coat too: a departure means something
    // in every cell. No source publishes it, so no rail tile is written for
    // it; a record written from it gets the rail's generic tile.
    surface({
      id: "tmpa2m",
      chart: "tmpa2m",
      group: "temperature",
      code: "TMPA 2M",
      title: ["Temperature", "Anomaly"],
      bufferTitle: "Temperature anomaly buffer",
      labelKey: "varLabelTmpa2m",
      ground: "coat",
      urlName: "tempanomaly",
      urlAliases: ["anomaly", "tmpa"],
      showcaseCode: "TEMP ANOM",
    }),
    // Moisture. The translucent washes — humidity, precipitation, cloud,
    // the reduced-visibility ramp — sit on the slate, where the map carries
    // the geography and the low end of each ramp still shows.
    ...isobaric({ family: "rh", group: "moisture", word: "Humidity", showcaseWord: "RH", ground: "slate" }),
    ...isobaric({ family: "spfh", group: "moisture", word: "Specific Humidity", showcaseWord: "Q", ground: "slate" }),
    surface({
      id: "prate",
      chart: "prate",
      group: "moisture",
      code: "PRATE SFC",
      title: ["Precipitation", "Rate"],
      bufferTitle: "Precipitation buffer",
      labelKey: "varLabelPrate",
      legend: ["128", "40", "20", "5", "1", "0"],
      legendGradient: "stylesheet",
      ground: "slate",
      urlName: "precip",
      urlAliases: ["precipitation", "rain"],
      meteogramCode: "PRATE",
      showcaseCode: "PRECIP",
    }),
    // Radar echoes are small and bright; the ground stays dark enough for a
    // 5 dBZ edge to read against it.
    surface({
      id: "cref",
      chart: "cref",
      group: "moisture",
      code: "CREF EATM",
      title: ["Composite", "Reflectivity"],
      bufferTitle: "Reflectivity buffer",
      labelKey: "varLabelCref",
      legend: ["75", "60", "45", "30", "15", "0"],
      legendGradient: "stylesheet",
      ground: "radar",
      urlName: "radar",
      urlAliases: ["reflectivity"],
      showcaseCode: "RADAR",
    }),
    // The model's own terrain height, a static field: its bundle carries one
    // frame (the analysis), so the transport has nothing to scrub. Drawn as
    // relief under whatever else is on, and the ground the later, finer DEM
    // will join it on.
    surface({
      id: "orog",
      chart: "orog",
      group: "dynamics",
      code: "OROG SFC",
      title: ["Orography"],
      bufferTitle: "Terrain buffer",
      labelKey: "varLabelOrog",
      legend: ["8000", "6000", "4000", "2000", "500", "0"],
      ground: "coat",
      urlName: "terrain",
      urlAliases: ["orography", "elevation"],
      showcaseCode: "TERRAIN",
    }),
    surface({
      id: "tcdc",
      chart: "tcdc",
      family: "cloud",
      group: "moisture",
      code: "TCDC EATM",
      title: ["Cloud", "Cover"],
      bufferTitle: "Cloud buffer",
      labelKey: "varLabelTcdc",
      ground: "slate",
      urlName: "cloud",
      urlAliases: ["clouds", "cloudcover"],
      meteogramCode: "TCDC",
      showcaseCode: "CLOUD",
    }),
    surface({
      id: "lcdc",
      chart: "lcdc",
      family: "cloud",
      group: "moisture",
      code: "LCDC LOW",
      title: ["Low", "Cloud"],
      bufferTitle: "Cloud buffer",
      labelKey: "varLabelLcdc",
      ground: "slate",
      urlName: "lowcloud",
      meteogramCode: "LOW",
      showcaseCode: "CLOUD LOW",
    }),
    surface({
      id: "mcdc",
      chart: "mcdc",
      family: "cloud",
      group: "moisture",
      code: "MCDC MID",
      title: ["Middle", "Cloud"],
      bufferTitle: "Cloud buffer",
      labelKey: "varLabelMcdc",
      ground: "slate",
      urlName: "midcloud",
      urlAliases: ["middlecloud"],
      meteogramCode: "MID",
      showcaseCode: "CLOUD MID",
    }),
    surface({
      id: "hcdc",
      chart: "hcdc",
      family: "cloud",
      group: "moisture",
      code: "HCDC HIGH",
      title: ["High", "Cloud"],
      bufferTitle: "Cloud buffer",
      labelKey: "varLabelHcdc",
      ground: "slate",
      urlName: "highcloud",
      meteogramCode: "HIGH",
      showcaseCode: "CLOUD HIGH",
    }),
    // Cloud water in three dimensions: the WRF nest's cloud water mixing
    // ratio on constant altitudes, drawn as a lit volume over the field
    // (volume.ts) rather than as a field of its own, so it has no rail tile
    // (`UNTILED_BUNDLE_IDS`): the overlay section's volume switch is its way
    // onto the screen. The legend and the section read 0–2.5 g/kg, the
    // codebook's span.
    surface({
      id: "cloud3d",
      chart: "clw",
      group: "moisture",
      code: "CLW3D",
      title: ["3D", "Cloud Water"],
      bufferTitle: "Cloud water buffer",
      labelKey: "varLabelCloud3d",
      legend: ["2.5", "2", "1.5", "1", "0.5", "0"],
      ground: "slate",
      urlName: "cloud3d",
      urlAliases: ["cloudwater", "clw"],
      showcaseCode: "CLOUD 3D",
    }),
    // Precipitable water: the column's vapour as a depth, a rising moisture
    // ramp over a dry map.
    surface({
      id: "pwat",
      chart: "pwat",
      group: "moisture",
      code: "PWAT EATM",
      title: ["Precipitable", "Water"],
      bufferTitle: "Precipitable water buffer",
      labelKey: "varLabelPwat",
      ground: "slate",
      urlName: "pwat",
      urlAliases: ["precipitablewater", "pw"],
      showcaseCode: "PWAT",
    }),
    // Precipitation type: a categorical field, so its legend is a key of
    // swatches (one per WMO code table 4.201 class) rather than a bar.
    surface({
      id: "ptype",
      chart: "ptype",
      group: "moisture",
      code: "PTYPE SFC",
      title: ["Precipitation", "Type"],
      bufferTitle: "Precipitation buffer",
      labelKey: "varLabelPtype",
      legendKey: ptypeKey(),
      ground: "slate",
      urlName: "ptype",
      urlAliases: ["preciptype", "precipitationtype"],
      showcaseCode: "PTYPE",
    }),
    // ECMWF's precipitation type as published: the same kind of chart as NCEP's, on
    // a longer book, told apart by the surface value it leaves out.
    surface({
      id: "ptypeec",
      chart: "ptypeec",
      group: "moisture",
      code: "PTYPE SFC",
      title: ["Precipitation", "Type"],
      bufferTitle: "Precipitation buffer",
      labelKey: "varLabelPtype",
      legendKey: ptypeEcmwfKey(),
      ground: "slate",
      urlName: "ptypeec",
      urlAliases: [],
      showcaseCode: "PTYPE",
    }),
    // The height of the 0 °C isotherm above sea level.
    surface({
      id: "fzlvl",
      chart: "fzlvl",
      group: "moisture",
      code: "HGT 0C",
      title: ["Freezing Level", "Height"],
      bufferTitle: "Freezing level buffer",
      labelKey: "varLabelFzlvl",
      ground: "slate",
      urlName: "fzlvl",
      urlAliases: ["freezinglevel"],
      showcaseCode: "0C HGT",
    }),
    // The model's percent of the precipitation falling frozen.
    surface({
      id: "cpofp",
      chart: "cpofp",
      group: "moisture",
      code: "CPOFP SFC",
      title: ["Frozen Precipitation", "Percent"],
      bufferTitle: "Precipitation buffer",
      labelKey: "varLabelCpofp",
      ground: "slate",
      urlName: "cpofp",
      urlAliases: ["frozenpercent"],
      showcaseCode: "CPOFP",
    }),
    // Soil, the two quantities side by side. The temperature is a coat like
    // the air's, on the 2 m ramp; the moisture a wash like the humidity's,
    // on the slate.
    ...soil({
      prefix: "tsoil",
      group: "soil",
      word: "TSOIL",
      title: "Soil Temperature",
      bufferTitle: "Soil temperature buffer",
      ground: "coat",
      urlWords: ["soiltemp", "soiltemperature"],
      showcaseWord: "TSOIL",
    }),
    ...soil({
      prefix: "soilw",
      group: "soil",
      word: "SOILW",
      title: "Soil Moisture",
      bufferTitle: "Soil moisture buffer",
      ground: "slate",
      urlWords: ["soilmoist", "soilmoisture"],
      showcaseWord: "SOILW",
    }),
    // Wind. The speed fields and the gust, translucent at the low end, on
    // the wind's own ground.
    surface({
      id: "wind10m",
      chart: "wind",
      vector: true,
      family: "wind",
      group: "wind",
      code: "WIND 10M",
      title: ["Surface", "Wind"],
      bufferTitle: "Wind buffer",
      labelKey: "varLabelWind10m",
      legend: ["40", "30", "20", "10", "5", "0"],
      legendGradient: "stylesheet",
      ground: "wind",
      urlName: "wind",
      meteogramCode: "WIND",
      showcaseCode: "WIND",
    }),
    // The 80 m wind, the HRRR hub-height pair: the 100 m wind's palette and
    // legend under a chart id of its own, since a bundle's identity is its
    // chart family.
    surface({
      id: "wind80m",
      chart: "wind80m",
      vector: true,
      family: "wind",
      group: "wind",
      code: "WIND 80M",
      title: ["80 m", "Wind"],
      bufferTitle: "Wind buffer",
      labelKey: "varLabelWind80m",
      legend: ["40", "30", "20", "10", "5", "0"],
      ground: "wind",
      urlName: "wind80m",
      urlAliases: ["wind80"],
      showcaseCode: "WIND 80M",
    }),
    // The 100 m wind, the turbine hub height: the same parameters as the 10 m
    // pair on the 100 m surface. Its chart family is its own (a 100 m wind is
    // not a 10 m wind for palette or legend purposes), but its rail family is
    // `wind`, so it rides the wind tile's level row.
    surface({
      id: "wind100m",
      chart: "wind100m",
      vector: true,
      family: "wind",
      group: "wind",
      code: "WIND 100M",
      title: ["100 m", "Wind"],
      bufferTitle: "Wind buffer",
      labelKey: "varLabelWind100m",
      legend: ["40", "30", "20", "10", "5", "0"],
      ground: "wind",
      urlName: "wind100m",
      // No "wind100": that is the wind on the 100 hPa surface.
      urlAliases: [],
      showcaseCode: "WIND 100M",
    }),
    ...isobaric({ family: "wind", vector: true, group: "wind", word: "Wind", showcaseWord: "WIND", ground: "wind" }),
    surface({
      id: "gust",
      chart: "gust",
      group: "wind",
      code: "GUST SFC",
      title: ["Wind", "Gust"],
      bufferTitle: "Gust buffer",
      labelKey: "varLabelGust",
      ground: "wind",
      urlName: "gust",
      urlAliases: ["gusts"],
      meteogramCode: "GUST",
      showcaseCode: "GUST",
    }),
    // Dynamics. Stable air is the map, so CAPE's pale ramp takes the slate;
    // θe is a coat like the temperature.
    surface({
      id: "cape",
      chart: "cape",
      group: "dynamics",
      code: "CAPE SFC",
      title: ["Convective", "Energy"],
      bufferTitle: "CAPE buffer",
      labelKey: "varLabelCape",
      ground: "slate",
      urlName: "cape",
      urlAliases: ["instability"],
      showcaseCode: "CAPE",
    }),
    // The inhibition is CAPE's twin: the negative area under the parcel path,
    // so its ramp is one-sided downward and 0 is the map.
    surface({
      id: "cin",
      chart: "cin",
      group: "dynamics",
      code: "CIN SFC",
      title: ["Convective", "Inhibition"],
      bufferTitle: "CIN buffer",
      labelKey: "varLabelCin",
      ground: "slate",
      urlName: "cin",
      urlAliases: ["inhibition"],
      showcaseCode: "CIN",
    }),
    // The boundary layer height is a depth, read as terrain: a shallow layer
    // is nearly the map, a deep one the high ground of the ramp.
    surface({
      id: "hpbl",
      chart: "hpbl",
      group: "dynamics",
      code: "HPBL SFC",
      title: ["Boundary Layer", "Height"],
      bufferTitle: "Boundary layer buffer",
      labelKey: "varLabelHpbl",
      ground: "slate",
      urlName: "hpbl",
      urlAliases: ["pbl", "boundarylayer"],
      showcaseCode: "PBL",
    }),
    ...isobaric({
      family: "vvel",
      group: "dynamics",
      word: "Vertical Velocity",
      showcaseWord: "OMEGA",
      ground: "slate",
    }),
    ...isobaric({ family: "thetae", group: "dynamics", word: "Theta-e", showcaseWord: "THETAE", ground: "coat" }),
    ...isobaric({
      family: "qflux",
      vector: true,
      group: "dynamics",
      word: "Vapour Flux",
      showcaseWord: "QFLUX",
      ground: "slate",
    }),
    // Clear-air turbulence on the jet levels: nil is transparent, so the map
    // shows through between the bands and the slate keeps it legible. 250 hPa
    // takes the plain words, the level a jet core sits nearest.
    ...isobaric({
      family: "cat",
      group: "dynamics",
      word: "Turbulence",
      showcaseWord: "CAT",
      ground: "slate",
      levels: CAT_LEVELS,
      legendKey: catKey,
      urlAliases: { 250: ["turbulence", "cat", "edr"] },
    }),
    // The relative vorticity on GSM's four surfaces: a diverging wash about
    // zero, so the still air is the map and the slate keeps it legible.
    // 500 hPa takes the plain word, the level a vorticity chart is read on.
    ...isobaric({
      family: "relv",
      group: "dynamics",
      word: "Vorticity",
      showcaseWord: "VORT",
      ground: "slate",
      levels: RELV_LEVELS,
      urlAliases: { 500: ["vorticity", "relv", "vort"] },
    }),
    // Radiation and visibility. Clear air is the map, and the reduced-
    // visibility ramp comes in translucent, on the slate; the radiation has
    // a ground of its own.
    surface({
      id: "vis",
      chart: "vis",
      group: "radiation",
      code: "VIS SFC",
      title: ["Surface", "Visibility"],
      bufferTitle: "Visibility buffer",
      labelKey: "varLabelVis",
      ground: "slate",
      urlName: "visibility",
      urlAliases: ["fog"],
      showcaseCode: "VIS",
    }),
    surface({
      id: "dswrf",
      chart: "dswrf",
      group: "radiation",
      code: "DSWRF SFC",
      title: ["Solar", "Radiation"],
      bufferTitle: "Radiation buffer",
      labelKey: "varLabelDswrf",
      legend: ["1200", "900", "600", "300", "100", "0"],
      ground: "solar",
      urlName: "solar",
      urlAliases: ["radiation"],
      showcaseCode: "SOLAR",
    }),
    // Aerosols. Clean air is the map: every ramp starts at nothing and comes
    // in translucent, so they take the slate. The optical depths are one
    // family — the whole column heads it, the five species are its chips —
    // and read on one legend; the particulates are the other, each size cut
    // with a ceiling of its own. The `?type=` spellings take the id, plus
    // the ways the two headline fields are written.
    surface({
      id: "aod",
      chart: "aod",
      family: "aod",
      group: "aerosol",
      code: "AOD 550",
      title: ["Aerosol", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAod",
      ground: "slate",
      urlName: "aod",
      urlAliases: ["aod550", "aerosol", "aerosols", "opticaldepth"],
      meteogramCode: "AOD",
      showcaseCode: "AOD",
    }),
    surface({
      id: "aoddust",
      chart: "aoddust",
      family: "aod",
      group: "aerosol",
      code: "AOD DUST",
      title: ["Dust", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAoddust",
      ground: "slate",
      urlName: "aoddust",
      urlAliases: ["dustaod"],
      showcaseCode: "AOD DUST",
    }),
    surface({
      id: "aodsalt",
      chart: "aodsalt",
      family: "aod",
      group: "aerosol",
      code: "AOD SALT",
      title: ["Sea Salt", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAodsalt",
      ground: "slate",
      urlName: "aodsalt",
      urlAliases: ["seasalt", "saltaod"],
      showcaseCode: "AOD SALT",
    }),
    surface({
      id: "aodsulf",
      chart: "aodsulf",
      family: "aod",
      group: "aerosol",
      code: "AOD SULF",
      title: ["Sulphate", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAodsulf",
      ground: "slate",
      urlName: "aodsulf",
      urlAliases: ["sulphate", "sulfate", "sulfateaod"],
      showcaseCode: "AOD SULF",
    }),
    surface({
      id: "aodorg",
      chart: "aodorg",
      family: "aod",
      group: "aerosol",
      code: "AOD ORG",
      title: ["Organic Carbon", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAodorg",
      ground: "slate",
      urlName: "aodorg",
      urlAliases: ["organic", "organiccarbon"],
      showcaseCode: "AOD ORG",
    }),
    surface({
      id: "aodbc",
      chart: "aodbc",
      family: "aod",
      group: "aerosol",
      code: "AOD BC",
      title: ["Black Carbon", "Optical Depth"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAodbc",
      ground: "slate",
      urlName: "aodbc",
      urlAliases: ["blackcarbon", "soot"],
      showcaseCode: "AOD BC",
    }),
    surface({
      id: "pm25",
      chart: "pm25",
      family: "pm",
      group: "aerosol",
      code: "PM2.5 SFC",
      title: ["Fine Particulate", "Matter"],
      bufferTitle: "Particulate buffer",
      labelKey: "varLabelPm25",
      ground: "slate",
      urlName: "pm25",
      urlAliases: ["pm2p5", "particulate", "airquality"],
      meteogramCode: "PM2.5",
      showcaseCode: "PM2.5",
    }),
    surface({
      id: "pm10",
      chart: "pm10",
      family: "pm",
      group: "aerosol",
      code: "PM10 SFC",
      title: ["Coarse Particulate", "Matter"],
      bufferTitle: "Particulate buffer",
      labelKey: "varLabelPm10",
      ground: "slate",
      urlName: "pm10",
      meteogramCode: "PM10",
      showcaseCode: "PM10",
    }),
    surface({
      id: "pm10dust",
      chart: "pm10dust",
      family: "pm",
      group: "aerosol",
      code: "PM10 DUST",
      title: ["Dust", "Concentration"],
      bufferTitle: "Particulate buffer",
      labelKey: "varLabelPm10dust",
      ground: "slate",
      urlName: "pm10dust",
      urlAliases: ["dustpm10", "dustconcentration"],
      showcaseCode: "PM10 DUST",
    }),
    // The surface dust concentration of every particle size, as a dust model
    // (CMA-CW-DUST) forecasts it: no size cut, so not a member of the
    // particulates' family, a tile of its own instead.
    surface({
      id: "dustsfc",
      chart: "dustsfc",
      group: "aerosol",
      code: "DUST SFC",
      title: ["Surface Dust", "Concentration"],
      bufferTitle: "Dust buffer",
      labelKey: "varLabelDustsfc",
      ground: "slate",
      urlName: "dustsfc",
      urlAliases: ["surfacedust", "sanddust", "duststorm"],
      showcaseCode: "DUST SFC",
    }),
    // RRFS-SD: the smoke and the two dust size cuts 8 m above the ground, and
    // the column optical thickness, whose record names no species or wavelength.
    surface({
      id: "smokesfc",
      chart: "smokesfc",
      family: "smoke",
      group: "aerosol",
      code: "SMOKE 8M",
      title: ["Near-Surface", "Smoke"],
      bufferTitle: "Smoke buffer",
      labelKey: "varLabelSmokesfc",
      ground: "slate",
      urlName: "smoke",
      urlAliases: ["smokesfc", "wildfiresmoke"],
      showcaseCode: "SMOKE",
    }),
    surface({
      id: "dustfine",
      chart: "dustfine",
      family: "smoke",
      group: "aerosol",
      code: "DUST 2.5 8M",
      title: ["Near-Surface", "Fine Dust"],
      bufferTitle: "Dust buffer",
      labelKey: "varLabelDustfine",
      ground: "slate",
      urlName: "dustfine",
      showcaseCode: "DUST 2.5",
    }),
    surface({
      id: "dustcoarse",
      chart: "dustcoarse",
      family: "smoke",
      group: "aerosol",
      code: "DUST 10 8M",
      title: ["Near-Surface", "Coarse Dust"],
      bufferTitle: "Dust buffer",
      labelKey: "varLabelDustcoarse",
      ground: "slate",
      urlName: "dustcoarse",
      showcaseCode: "DUST 10",
    }),
    surface({
      id: "aotk",
      chart: "aotk",
      family: "aod",
      group: "aerosol",
      code: "AOT",
      title: ["Aerosol", "Optical Thickness"],
      bufferTitle: "Aerosol buffer",
      labelKey: "varLabelAotk",
      ground: "slate",
      urlName: "aotk",
      showcaseCode: "AOT",
    }),
    // The ocean. The ice and wave fields leave open water and land to the
    // map — the ice ramp starts pale and translucent, the wave ramps at
    // nothing — so they take the slate.
    surface({
      id: "icec",
      chart: "icec",
      family: "ice",
      group: "ocean",
      code: "ICEC SFC",
      title: ["Sea Ice", "Cover"],
      bufferTitle: "Sea ice buffer",
      labelKey: "varLabelIcec",
      ground: "slate",
      urlName: "seaice",
      urlAliases: ["ice", "icecover", "iceconcentration"],
      showcaseCode: "ICE",
    }),
    surface({
      id: "icetk",
      chart: "icetk",
      family: "ice",
      group: "ocean",
      code: "ICETK SFC",
      title: ["Sea Ice", "Thickness"],
      bufferTitle: "Sea ice buffer",
      labelKey: "varLabelIcetk",
      ground: "slate",
      urlName: "icethickness",
      showcaseCode: "ICE THK",
    }),
    // The wave vector: the height as the fill, the direction as particles,
    // so its legend is the height's.
    surface({
      id: "wave",
      chart: "wave",
      vector: true,
      family: "wave",
      group: "ocean",
      code: "WAVE SFC",
      title: ["Waves", "Height · Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelWave",
      ground: "slate",
      urlName: "waves",
      showcaseCode: "WAVE",
    }),
    surface({
      id: "htsgw",
      chart: "htsgw",
      family: "wave",
      group: "ocean",
      code: "HTSGW SFC",
      title: ["Significant", "Wave Height"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelHtsgw",
      ground: "slate",
      urlName: "waveheight",
      urlAliases: ["swh", "hs"],
      showcaseCode: "WAVE HS",
    }),
    surface({
      id: "perpw",
      chart: "perpw",
      family: "wave",
      group: "ocean",
      code: "PERPW SFC",
      title: ["Primary", "Wave Period"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelPerpw",
      ground: "slate",
      urlName: "waveperiod",
      urlAliases: ["period"],
      showcaseCode: "WAVE TP",
    }),
    surface({
      id: "dirpw",
      chart: "dirpw",
      group: "ocean",
      code: "DIRPW SFC",
      title: ["Primary", "Wave Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelDirpw",
      ground: "slate",
      urlName: "wavedirection",
      urlAliases: ["wavedir"],
      showcaseCode: "WAVE DIR",
    }),
    // The wind sea and the first swell partition, GFS-Wave's split of the
    // combined sea: the sea the local wind is raising, and the longest-
    // travelled swell under it. Each is drawn like the combined sea — its
    // vector the height as the fill and the direction as particles, the
    // scalar height standing in for the vector on a run without it — with
    // its mean period beside it. The directions are inputs to the vectors
    // and, like the primary direction, have no tile.
    surface({
      id: "windwave",
      chart: "windwave",
      vector: true,
      family: "wave",
      group: "ocean",
      code: "WVSEA SFC",
      title: ["Wind Sea", "Height · Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelWindwave",
      ground: "slate",
      urlName: "windsea",
      urlAliases: ["windwaves"],
      showcaseCode: "WIND SEA",
    }),
    surface({
      id: "wvhgt",
      chart: "wvhgt",
      family: "wave",
      group: "ocean",
      code: "WVHGT SFC",
      title: ["Wind Sea", "Height"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelWvhgt",
      ground: "slate",
      urlName: "windseaheight",
      showcaseCode: "WIND SEA HS",
    }),
    surface({
      id: "wvper",
      chart: "wvper",
      family: "wave",
      group: "ocean",
      code: "WVPER SFC",
      title: ["Wind Sea", "Period"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelWvper",
      ground: "slate",
      urlName: "windseaperiod",
      showcaseCode: "WIND SEA TM",
    }),
    surface({
      id: "swell",
      chart: "swell",
      vector: true,
      family: "wave",
      group: "ocean",
      code: "SWELL SEQ1",
      title: ["Swell", "Height · Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelSwell",
      ground: "slate",
      urlName: "swell",
      urlAliases: ["swells"],
      showcaseCode: "SWELL",
    }),
    surface({
      id: "swhgt",
      chart: "swhgt",
      family: "wave",
      group: "ocean",
      code: "SWHGT SEQ1",
      title: ["Swell", "Height"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelSwhgt",
      ground: "slate",
      urlName: "swellheight",
      showcaseCode: "SWELL HS",
    }),
    surface({
      id: "swper",
      chart: "swper",
      family: "wave",
      group: "ocean",
      code: "SWPER SEQ1",
      title: ["Swell", "Period"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelSwper",
      ground: "slate",
      urlName: "swellperiod",
      showcaseCode: "SWELL TM",
    }),
    surface({
      id: "wvdir",
      chart: "wvdir",
      group: "ocean",
      code: "WVDIR SFC",
      title: ["Wind Sea", "Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelWvdir",
      ground: "slate",
      urlName: "windseadirection",
      showcaseCode: "WIND SEA DIR",
    }),
    surface({
      id: "swdir",
      chart: "swdir",
      group: "ocean",
      code: "SWDIR SEQ1",
      title: ["Swell", "Direction"],
      bufferTitle: "Wave buffer",
      labelKey: "varLabelSwdir",
      ground: "slate",
      urlName: "swelldirection",
      showcaseCode: "SWELL DIR",
    }),
    // The satellite infrared window: cloud tops read cold and bright on an
    // inverted grey scale, the coldest enhanced in colour; clear sea and
    // land read dark, so the picture is the one every weather bulletin
    // shows. Outside the disk is the codebook bottom, painted as nothing.
    // The file is in kelvin, the channel's own unit; the legend and every
    // readout show it in Celsius (`units.ts`), like the other temperatures.
    // A tile of its own, beside the Dust RGB's: the satellite sources
    // publish two fields, and both are on the rail.
    surface({
      id: "ir104",
      chart: "ir104",
      group: "satellite",
      code: "IR 10.4",
      title: ["Infrared", "Imagery"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelIr104",
      legend: ["60", "30", "0", "-30", "-60", "-90"],
      floorIsNoData: true,
      ground: "slate",
      urlName: "infrared",
      urlAliases: ["ir", "satellite", "sat", "bt"],
      meteogramCode: "IR",
      showcaseCode: "IR",
    }),
    // The 3.9 µm shortwave window: the channel a burning pixel shows in,
    // tens of kelvin above the ground around it where the 10.4 µm window
    // barely stirs. Same kelvin file and Celsius readouts as `ir104`; the
    // ramp is grey to the warmest ground and the colours of heat above it
    // (palettes.ts). By day reflected sunlight adds to the emission, so a
    // sunlit cloud reads warm here. Reached through the field sheet, not the
    // rail.
    surface({
      id: "ir039",
      chart: "ir039",
      group: "satellite",
      code: "IR 3.9",
      title: ["Shortwave", "Infrared"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelIr039",
      legend: ["120", "80", "40", "0", "-40", "-80"],
      floorIsNoData: true,
      ground: "slate",
      urlName: "shortwave",
      urlAliases: ["swir", "ir39"],
      showcaseCode: "IR 3.9",
    }),
    // The Dust RGB: the classic three-gun infrared composite (12.3 − 10.4 µm
    // as red, 11.2 − 8.6 µm as green, 10.4 µm as blue, each stretched and
    // the green gamma'd by the producer), drawn straight as colour, so lofted
    // dust reads pink to magenta over blue-green ground day and night. A
    // picture, not a ramp: its legend is a key of what each colour is a sign
    // of, and its guns are unitless stretches with nothing to read at a pin.
    // Outside the disk every gun is code 0, painted as nothing.
    surface({
      id: "dustrgb",
      chart: "dustrgb",
      group: "satellite",
      code: "DUST RGB",
      title: ["Dust", "RGB"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelDustrgb",
      legendKey: DUST_RGB_KEY,
      ground: "slate",
      urlName: "dustrgb",
      urlAliases: ["dust"],
      showcaseCode: "DUST RGB",
    }),
    // The DEBRA dust confidence (Miller et al. 2017): one scalar in 0–1,
    // how confidently the split-window tests against a modelled clear-sky
    // background say a cell holds lofted mineral dust, the gate applied so
    // a cell with no split-window signal reads 0. A ramp, not a picture:
    // nothing painted below the noise floor, then the yellow the operational
    // product paints dust in, deepening to orange with the confidence, so
    // clear sky is the map. Code 0 — outside the disk, an input the slot
    // lacked, land with no emissivity staged — is no data; 0.0 is code 1.
    surface({
      id: "dustcf",
      chart: "dustcf",
      group: "satellite",
      code: "DEBRA",
      title: ["Dust", "Confidence"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelDustcf",
      legend: ["1", "0.8", "0.6", "0.4", "0.2", "0"],
      floorIsNoData: true,
      ground: "slate",
      urlName: "debra",
      urlAliases: ["dustcf", "dustconfidence"],
      showcaseCode: "DEBRA",
    }),
    // The ZHOUYE (昼夜, "day and night") dust confidence: DEBRA's chain made
    // diurnally consistent, so that by day it is the DEBRA field and at
    // night dust reads at the day's level instead of fading with the
    // shortwave tests. A second product beside `dustcf`, not its
    // replacement — the same ramp, legend and no-data code, told apart by
    // the code on the tile.
    surface({
      id: "zhouye",
      chart: "zhouye",
      group: "satellite",
      code: "ZHOUYE",
      title: ["Dust", "Confidence"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelZhouye",
      legend: ["1", "0.8", "0.6", "0.4", "0.2", "0"],
      floorIsNoData: true,
      ground: "slate",
      urlName: "zhouye",
      urlAliases: ["zhouyecf"],
      showcaseCode: "ZHOUYE",
    }),
    // The true colour picture: the 0.64, 0.51 (or synthesized) and 0.47 µm
    // reflectances of the sunlit disk, sun-angle corrected and stretched by
    // the encoder's own recipe, drawn straight as colour like the Dust RGB —
    // the disk as the eye would see it from orbit — and after dark white
    // cloud from the infrared windows over a dark ground, blended across the
    // terminator by the encoder into one picture. A photograph, not a ramp:
    // its key names what the colours are, and its guns read nothing at a
    // pin. Outside the disk and where an input was missing every gun is
    // code 0, painted as nothing.
    surface({
      id: "truecolor",
      chart: "truecolor",
      group: "satellite",
      code: "TRUE COLOR",
      title: ["True", "Color"],
      bufferTitle: "Imagery buffer",
      labelKey: "varLabelTruecolor",
      legendKey: TRUE_COLOR_KEY,
      ground: "slate",
      urlName: "truecolor",
      urlAliases: ["visible", "rgb", "color", "colour"],
      showcaseCode: "TRUE COLOR",
    }),
    // NOAA SWPC's OVATION aurora probability: the chance, in percent, that
    // aurora is visible overhead, on a 1° global grid. A space-weather field,
    // so it is the only member of its sheet group. Its ramp is the auroral
    // green-to-violet of the model's own quicklooks; 0 % is transparent,
    // since a probability field is mostly zero.
    surface({
      id: "aurora",
      chart: "aurora",
      group: "space",
      code: "AUR %",
      title: ["Aurora", "Probability"],
      bufferTitle: "Aurora buffer",
      labelKey: "varLabelAurora",
      legend: ["100", "80", "60", "40", "20", "0"],
      ground: "coat",
      urlName: "aurora",
      urlAliases: ["ovation"],
      showcaseCode: "AUR",
    }),
    // The hydrology set, EFAS's river network: the return-period class the
    // flood map is read by, the six-hourly mean discharge it is derived
    // from, and the static upstream area under both. Each lives on river
    // cells alone, one cell wide, so each is drawn cell by cell, and the
    // class never blends between frames.
    surface({
      id: "disrp",
      chart: "disrp",
      group: "hydrology",
      code: "DIS RP",
      title: ["Return-Period", "Class"],
      bufferTitle: "Discharge buffer",
      labelKey: "varLabelDisrp",
      legendKey: disrpKey(),
      sampling: "classes",
      ground: "slate",
      urlName: "returnperiod",
      urlAliases: ["disrp", "floodclass", "rp"],
      showcaseCode: "FLOOD RP",
    }),
    surface({
      id: "dis06",
      chart: "dis06",
      group: "hydrology",
      code: "DIS 6H",
      title: ["River", "Discharge"],
      bufferTitle: "Discharge buffer",
      labelKey: "varLabelDis06",
      sampling: "nearest",
      ground: "slate",
      urlName: "discharge",
      urlAliases: ["dis", "riverdischarge", "streamflow"],
      meteogramCode: "DIS",
      showcaseCode: "DISCHARGE",
    }),
    surface({
      id: "upstream",
      chart: "upstream",
      group: "hydrology",
      code: "UPS AREA",
      title: ["Upstream", "Area"],
      bufferTitle: "Basin buffer",
      labelKey: "varLabelUpstream",
      sampling: "nearest",
      ground: "slate",
      urlName: "upstream",
      urlAliases: ["upstreamarea", "uparea", "catchment"],
      showcaseCode: "UPS AREA",
    }),
    // The lines.
    ...pressure(),
  ];
}
/** A registered variable's parameter block, or null. */
function registeredParameter(id: string): BundleParameter | null {
  return (REGISTRY.variables as Record<string, { parameter?: BundleParameter }>)[id]?.parameter ?? null;
}

function sameParameter(a: BundleParameter, b: BundleParameter): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof BundleParameter)[]);
  return [...keys].every((key) => a[key] === b[key]);
}

/** The ensemble statistics' rows, each built from the row of the quantity
 * it is of — the registered field whose parameter block it shares and
 * that carries no `ensemble` block — so a quartile keeps its quantity's
 * group, ground and legend, and draws on its palette (identity.ts), and a
 * spread takes its family's spread chart. Either is reached from the
 * quantity's rail tile (`statisticBase`), on the level row. A probability is of no field's
 * row: it is the `pop` family's, the threshold its level-row member. */
function ensembleSpecs(base: readonly VariableSpec[]): VariableSpec[] {
  const specs: VariableSpec[] = [];
  for (const id of ENSEMBLE_IDS) {
    const ensemble = registeredEnsemble(id);
    const parameter = registeredParameter(id);
    if (ensemble === null || parameter === null) continue;
    const statistic = statisticKey(ensemble);
    const probability = statisticProbability(statistic);
    if (probability) {
      const threshold = probability.lower ?? probability.upper ?? 0;
      const hours = probabilityWindowHours(id) ?? 24;
      const identity: VariableIdentity = { family: "pop", level: null, vector: false, statistic };
      specs.push({
        id,
        chart: "pop",
        level: null,
        vector: false,
        statistic,
        family: "pop",
        floorIsNoData: false,
        sampling: "smooth",
        group: "moisture",
        code: `APCP ${hours}H >${threshold}`,
        title: [`${hours}-Hour Precip`, `> ${threshold} mm`],
        bufferTitle: "Probability buffer",
        label: () => probabilityLabel(id),
        legend: () => isobaricLegend(identity) ?? [],
        legendGradient: "palette",
        legendKey: null,
        ground: "slate",
        urlName: id,
        urlAliases: [],
        meteogramCode: null,
        showcaseCode: `P${hours}H >${threshold}`,
      });
      continue;
    }
    const of = base.find(
      (spec) => spec.statistic === null && registeredEnsemble(spec.id) === null && sameParameterAs(spec.id, parameter),
    );
    if (!of) continue;
    if (statistic === SPREAD_KEY) {
      const chart = SPREAD_FAMILIES[of.chart];
      if (chart === undefined) continue;
      const identity: VariableIdentity = { family: chart, level: of.level, vector: false, statistic };
      specs.push({
        ...of,
        id,
        chart,
        statistic,
        family: null,
        // The pressure surfaces' spread sits with the dynamics, as the
        // lines it is drawn under do; any other spread keeps its
        // quantity's group (a temperature spread, the temperatures').
        group: chart === "hgtsd" ? "dynamics" : of.group,
        code: `${of.code} SD`,
        title: [of.title.join(" "), "Spread"],
        bufferTitle: "Spread buffer",
        label: () => t("varLabelSpread", { label: of.label() }),
        legend: () => isobaricLegend(identity) ?? [],
        legendGradient: "palette",
        legendKey: null,
        ground: "slate",
        urlName: id,
        urlAliases: [],
        meteogramCode: null,
        showcaseCode: `${of.showcaseCode} SD`,
      });
      continue;
    }
    const percentile = statisticPercentile(statistic);
    const suffix = percentile !== null ? `Q${percentile}` : statistic.toUpperCase();
    specs.push({
      ...of,
      id,
      statistic,
      // Behind the quantity's tile but no member of its family: the level
      // row's statistic group reaches it, never the family's surfaces.
      family: null,
      code: `${of.code} ${suffix}`,
      title: [...of.title.slice(0, -1), `${of.title.at(-1) ?? ""} ${suffix}`.trim()],
      label: () =>
        percentile !== null
          ? t("varLabelPercentile", { label: of.label(), n: percentile })
          : `${of.label()} (${statistic})`,
      // The stylesheet's hand-written bars are keyed by the quantity's own
      // id; the quartile's bar is read off the palette it shares.
      legendGradient: "palette",
      urlName: id,
      urlAliases: [],
      meteogramCode: null,
      showcaseCode: `${of.showcaseCode} ${suffix}`,
    });
  }
  return specs;
}

function sameParameterAs(id: string, parameter: BundleParameter): boolean {
  const own = registeredParameter(id);
  return own !== null && sameParameter(own, parameter);
}

interface VariableTable {
  specs: readonly VariableSpec[];
  /** By id. Complete over `KnownBundleId`: a bundle id added to the type
   * without a row is a compile error in `buildSpecs`' return. */
  byId: Readonly<Record<KnownBundleId, VariableSpec>>;
  byIdentity: ReadonlyMap<string, VariableSpec>;
  /** The chart families registered on isobaric surfaces, with whether
   * their bundles are vectors. */
  isobaricFamilies: ReadonlyMap<ChartFamily, boolean>;
}

let built: VariableTable | null = null;

function table(): VariableTable {
  if (built) return built;
  const own = buildSpecs();
  const specs = [...own, ...ensembleSpecs(own)];
  built = {
    specs,
    byId: Object.fromEntries(specs.map((spec) => [spec.id, spec])) as Record<KnownBundleId, VariableSpec>,
    byIdentity: new Map(
      specs.map((spec) => [identityKey(spec.chart, spec.level, spec.vector, spec.statistic ?? undefined), spec]),
    ),
    isobaricFamilies: new Map(specs.filter((spec) => spec.level !== null).map((spec) => [spec.chart, spec.vector])),
  };
  return built;
}

/** Every registered id, in the table's order. */
export function variableIds(): readonly KnownBundleId[] {
  return table().specs.map((spec) => spec.id);
}

/** The spec of a bundle id, or null for one this build has no row for. */
export function variableSpec(id: string): VariableSpec | null {
  return (table().byId as Record<string, VariableSpec | undefined>)[id] ?? null;
}

/** The spec whose identity this is, or null for an identity no row has —
 * a surface nothing is registered on, or a parameter block this build
 * does not chart. */
export function specForIdentity(identity: VariableIdentity | null): VariableSpec | null {
  if (identity === null) return null;
  const { family, level, vector, statistic } = identity;
  const byIdentity = table().byIdentity;
  const own = byIdentity.get(identityKey(family, level, vector, statistic));
  if (own || statistic === undefined) return own ?? null;
  // A mean or a percentile no row is written for (the median an ensemble
  // publishes under the quantity's id) is the quantity's chart; a spread
  // or a probability has its own family, so it never lands on a
  // quantity's row this way.
  return byIdentity.get(identityKey(family, level, vector, undefined)) ?? null;
}

function identityKey(
  family: ChartFamily,
  level: number | null,
  vector: boolean,
  statistic: string | undefined,
): string {
  return `${family}/${level}/${vector}/${statistic ?? ""}`;
}

/** The field a statistic's row is of — `tmp2m` for `tmp2mq75`, `prmsl`
 * for `prmslsd` — or null for a field that is no statistic of another
 * (a quantity's own field, a probability). */
export function statisticBase(id: string): KnownBundleId | null {
  const spec = variableSpec(id);
  if (!spec || spec.statistic === null || statisticProbability(spec.statistic)) return null;
  const chart = spec.statistic === SPREAD_KEY ? baseOfSpreadChart(spec.chart) : spec.chart;
  if (chart === null) return null;
  return specForIdentity({ family: chart, level: spec.level, vector: spec.vector })?.id ?? null;
}

function baseOfSpreadChart(chart: ChartFamily): ChartFamily | null {
  for (const [base, spread] of Object.entries(SPREAD_FAMILIES)) if (spread === chart) return base as ChartFamily;
  return null;
}

/** One member of a statistic group: the field, the statistic it is, and
 * its instrument code on the level row. */
export interface StatisticMember {
  id: KnownBundleId;
  statistic: string;
  code: string;
}

/**
 * The statistics of one field a run publishes, in the level row's order —
 * the percentiles low to high with the centre among them, else the mean
 * then the spread — or none when the run publishes no statistic of it.
 * `id` is any member: the field itself or one of its statistics. The
 * field's own id is the centre, the median beside percentiles and the
 * mean beside a spread, since an ensemble publishes its centre under the
 * quantity's id.
 *
 * `forecastCode` is for a run whose own field is a single forecast with an
 * ensemble's statistics beside it rather than the ensemble's centre (ECMWF's
 * HRES fields beside the IFS ENS spreads, `ForecastModelInfo.forecastCentre`):
 * the field is then offered under that code, statistic `FORECAST_KEY`, and
 * never called a mean or a median.
 */
export function statisticMembers(
  id: string,
  published: (id: string) => boolean,
  forecastCode?: string,
): StatisticMember[] {
  const base = statisticBase(id) ?? (variableSpec(id) ? (id as KnownBundleId) : null);
  if (base === null || !published(base)) return [];
  const others = table().specs.filter(
    (spec) => spec.statistic !== null && published(spec.id) && statisticBase(spec.id) === base,
  );
  if (others.length === 0) return [];
  const percentiles = others.filter((spec) => statisticPercentile(spec.statistic!) !== null);
  const members: StatisticMember[] = [];
  if (forecastCode !== undefined) {
    members.push({ id: base, statistic: FORECAST_KEY, code: forecastCode });
    for (const spec of others)
      members.push({ id: spec.id, statistic: spec.statistic!, code: statisticCode(spec.statistic!) });
    return members;
  }
  if (percentiles.length > 0) {
    const ordered = [...percentiles, { id: base, statistic: MEDIAN_KEY }].map((spec) => ({
      id: spec.id,
      statistic: spec.statistic!,
    }));
    ordered.sort((a, b) => statisticPercentile(a.statistic)! - statisticPercentile(b.statistic)!);
    for (const member of ordered) members.push({ ...member, code: statisticCode(member.statistic) });
  } else {
    members.push({ id: base, statistic: MEAN_KEY, code: statisticCode(MEAN_KEY) });
  }
  for (const spec of others) {
    if (statisticPercentile(spec.statistic!) !== null) continue;
    members.push({ id: spec.id, statistic: spec.statistic!, code: statisticCode(spec.statistic!) });
  }
  return members;
}

/** A statistic's level-row code: an instrument code, English everywhere. */
function statisticCode(statistic: string): string {
  if (statistic === MEDIAN_KEY) return "MEDIAN";
  if (statistic === MEAN_KEY) return "MEAN";
  if (statistic === SPREAD_KEY) return "SPREAD";
  const percentile = statisticPercentile(statistic);
  return percentile !== null ? `${percentile}%` : statistic.toUpperCase();
}

/** Whether a chart family is registered on isobaric surfaces — and if so
 * whether its bundles are vectors — which is what lets a level nothing is
 * registered on still be read by the naming convention. Undefined for a
 * family that is not. */
export function isobaricChartFamily(family: ChartFamily): boolean | undefined {
  return table().isobaricFamilies.get(family);
}
