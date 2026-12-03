import { type MessageKey, t } from "../ui/i18n/i18n";
import {
  CAT_LEVELS,
  ENSEMBLE_IDS,
  type ForecastBundleId,
  ISOBARIC_LEVELS,
  type PressureLevel,
  RELV_LEVELS,
  registeredEnsemble,
  registeredLevels,
  STRATOSPHERE_LEVELS,
} from "./manifest";
import { type PRESSURE_BUNDLE_IDS, pressureLabel } from "./pressure";

// The chart knowledge per chart family is charts.ts's; the shell reads it
// beside the families and their levels, through this module.
export {
  AEROSOL_CHARTS,
  type AerosolChart,
  aerosolChart,
  BRIGHTNESS_TEMPERATURE_CHART_RANGE,
  CAPE_CHART_MAX,
  CAT_CLASSES,
  CAT_CODEBOOK_MAX,
  CIN_CHART_RANGE,
  CLOUD_WATER_CHART_MAX,
  catClass,
  DEW_POINT_CHART_RANGE,
  DISCHARGE_CHART,
  DISRP_CLASSES,
  disrpClassLabelKey,
  GUST_SPEED_MAX,
  ICE_THICKNESS_CHART_MAX,
  isAerosolFamily,
  isobaricLegend,
  isobaricRange,
  isSoilMoisture,
  isSoilTemperature,
  isWaveDirection,
  isWaveHeight,
  isWavePeriod,
  isWaveVector,
  logLegend,
  niceStep,
  OMEGA_PALETTE_MAX,
  PBL_CHART_MAX,
  PTYPE_CLASSES,
  PTYPE_ECMWF_CLASSES,
  PWAT_CHART_MAX,
  rangeLegend,
  SHORTWAVE_WINDOW_CHART_RANGE,
  SOIL_MOISTURE_CHART_MAX,
  SOIL_TEMPERATURE_CHART_RANGE,
  scalarLegendRange,
  spreadChartMax,
  TEMPERATURE_SPREAD_CHART_MAX,
  temperatureLegendRange,
  temperaturePaletteDomain,
  thetaEPaletteDomain,
  UPSTREAM_CHART,
  VISIBILITY_CHART_MAX,
  VORTICITY_CHART_MAX,
  vectorMaxMagnitude,
  WAVE_HEIGHT_CHART_MAX,
  WAVE_PERIOD_CHART_MAX,
} from "./charts";

/**
 * The variable *families*: what the layer rail shows one tile for, and what
 * the transport capsule's level row picks a surface within.
 *
 * A family is one physical quantity registered on the isobaric
 * surfaces (manifest.ts `ISOBARIC_LEVELS`), possibly with a near-surface
 * member of its own — 2 m temperature heads the temperature family, 10 m wind
 * the wind family, mean sea level pressure the pressure family. Five
 * families are not isobaric at all and list their members outright: cloud
 * cover (the total and the three layers), sea ice (cover and thickness),
 * waves (the wave vector — significant height along the direction of
 * travel — and the primary period, then the same pair for the wind sea and
 * the first swell), the aerosol optical depth (the whole
 * column and five species) and the particulate matter (PM2.5, PM10 and
 * the dust part of PM10) and the two soil families (temperature and
 * volumetric moisture, each in four layers from the surface down) and the
 * ensemble's probability of the precipitation total past a threshold (one
 * field per threshold), and the
 * level row or the sheet's chips pick among those the same way. Precipitation, radiation, reflectivity, the
 * other surface diagnostics (gust, CAPE, visibility, dew point, apparent
 * temperature) and the skin temperature are single layers and belong to no
 * family.
 *
 * Everything here is chart knowledge, not container knowledge: the ids
 * are the registry's (`registry.ts`), and what a family's fields are drawn
 * with — palettes, chart ceilings, legend steps — is `charts.ts`'s, one row
 * per chart family.
 */
export type IsobaricFamily =
  | "hgt"
  | "tmp"
  | "rh"
  | "spfh"
  | "wind"
  | "qflux"
  | "vvel"
  | "thetae"
  | "cat"
  | "relv"
  | "cloud"
  | "ice"
  | "wave"
  | "aod"
  | "pm"
  | "smoke"
  | "tsoil"
  | "soilw"
  | "pop";

export const ISOBARIC_FAMILIES: readonly IsobaricFamily[] = [
  "hgt",
  "tmp",
  "rh",
  "spfh",
  "wind",
  "qflux",
  "vvel",
  "thetae",
  "cat",
  "relv",
  "cloud",
  "ice",
  "wave",
  "aod",
  "pm",
  "smoke",
  "tsoil",
  "soilw",
  "pop",
];

interface FamilyInfo {
  id: IsobaricFamily;
  /** Filled field, magnitude field of a u/v pair, or contour lines. */
  kind: "scalar" | "vector" | "lines";
  /** The near-surface member, when the family has one. */
  surface: ForecastBundleId | null;
  /** The instrument-panel word for the family — the level row's caption and
   * the first half of each member's code. English in both locales, like the
   * rest of the panel. */
  code: string;
  /** The level row's label for the surface member ("2M", "10M", "MSL"). */
  surfaceCode: string;
  /** The level row's caption for the family's group, when its members are
   * not surfaces ("Threshold"); the row's "Level" otherwise. */
  captionKey?: MessageKey;
  /** The rail tile's visually hidden gloss, which the surface member's level
   * button repeats; null for a family the shell writes no tile for. */
  glossKey: MessageKey | null;
  /** The same quantity on different surfaces, for a family whose surfaces
   * are not the isobaric ones (the cloud layers: total, low, middle,
   * high), in level-row order, each with its level-row label. Absent, the
   * levels are the surface member and the isobaric surfaces. */
  levels?: readonly FamilyMember[];
  /** Related but different quantities behind one tile, each with its own
   * legend and unit (sea ice cover and thickness; wave height and period).
   * Never on the level row: the field sheet lists them beside the family,
   * and pressing the pressed tile again cycles through them. A variant may
   * stand in for another: it is offered only while the run does not ship
   * the one it stands in for (`familyVariants`). */
  variants?: readonly FamilyMember[];
  /** A member's name, for a family that names its members itself rather
   * than by the level (the pressure family's, the probability's). */
  label?: (id: ForecastBundleId) => string;
  /** The member a family's tile opens before any has been on screen, where
   * it is not the first the run publishes: the level its chart is read on
   * (500 hPa for the vorticity, not the 925 hPa its row starts with). */
  opensOn?: ForecastBundleId;
}

interface FamilyMember {
  id: ForecastBundleId;
  /** The level row's or the chip's label. */
  code: string;
  /** The label shown on screen in place of `code`, translated, for a
   * member whose code is a word rather than a level (the wave family). */
  labelKey?: MessageKey;
  standInFor?: ForecastBundleId;
}

export const FAMILIES: Record<IsobaricFamily, FamilyInfo> = {
  hgt: {
    id: "hgt",
    kind: "lines",
    surface: "prmsl",
    code: "PRESSURE",
    surfaceCode: "MSL",
    glossKey: "varPressureField",
    label: (id) => pressureLabel(id as (typeof PRESSURE_BUNDLE_IDS)[number]),
  },
  tmp: { id: "tmp", kind: "scalar", surface: "tmp2m", code: "TEMP", surfaceCode: "2M", glossKey: "varTemp" },
  rh: { id: "rh", kind: "scalar", surface: "rh2m", code: "RH", surfaceCode: "2M", glossKey: "varHumidity" },
  // Registered on both encoders and fetched by GFS as the vapour flux's
  // input, but no source publishes it, so the shell writes no tile.
  spfh: { id: "spfh", kind: "scalar", surface: null, code: "SPFH", surfaceCode: "", glossKey: null },
  // The wind family lists its surfaces outright: the 10 m wind heads it,
  // the 100 m pair (the turbine hub height, the same parameters on surface
  // 103 value 100) is the second near-surface member, then the isobaric
  // surfaces the registry has the wind on, from the ground up. Listing
  // them is what lets a family carry two near-surface members; the
  // generated form (surface plus the isobaric levels) cannot.
  wind: {
    id: "wind",
    kind: "vector",
    surface: "wind10m",
    code: "WIND",
    surfaceCode: "10M",
    glossKey: "varWind",
    levels: [
      { id: "wind10m", code: "10M" },
      { id: "wind80m", code: "80M" },
      { id: "wind100m", code: "100M" },
      ...registeredLevels("wind").map((level) => ({ id: `wind${level}` as ForecastBundleId, code: String(level) })),
    ],
  },
  qflux: { id: "qflux", kind: "vector", surface: null, code: "QFLUX", surfaceCode: "", glossKey: "varVapourFlux" },
  vvel: { id: "vvel", kind: "scalar", surface: null, code: "OMEGA", surfaceCode: "", glossKey: "varOmega" },
  thetae: { id: "thetae", kind: "scalar", surface: null, code: "THETAE", surfaceCode: "", glossKey: "varThetaE" },
  // Clear-air turbulence lists its surfaces: the encoders derive it only on
  // the three jet levels (manifest.ts `CAT_LEVELS`), so the level row must
  // not offer the five below, which no run can ship.
  cat: {
    id: "cat",
    kind: "scalar",
    surface: null,
    code: "CAT",
    surfaceCode: "",
    glossKey: "varCat",
    levels: CAT_LEVELS.map((level) => ({ id: `cat${level}` as ForecastBundleId, code: String(level) })),
  },
  // The relative vorticity lists its surfaces too: GSM publishes it on
  // four (manifest.ts `RELV_LEVELS`) and nothing derives it elsewhere.
  relv: {
    id: "relv",
    kind: "scalar",
    surface: null,
    code: "VORT",
    surfaceCode: "",
    glossKey: "varVorticity",
    opensOn: "relv500",
    levels: RELV_LEVELS.map((level) => ({ id: `relv${level}` as ForecastBundleId, code: String(level) })),
  },
  // Cloud cover: the total heads the family and the three layers are its
  // levels, so one rail tile and the level row serve all four.
  cloud: {
    id: "cloud",
    kind: "scalar",
    surface: "tcdc",
    code: "CLOUD",
    surfaceCode: "TOTAL",
    glossKey: "varCloud",
    levels: [
      { id: "tcdc", code: "TOTAL" },
      { id: "lcdc", code: "LOW" },
      { id: "mcdc", code: "MID" },
      { id: "hcdc", code: "HIGH" },
    ],
  },
  // Sea ice: concentration heads the family, thickness is its other
  // variant — a different quantity, so it is not on the level row.
  ice: {
    id: "ice",
    kind: "scalar",
    surface: "icec",
    code: "ICE",
    surfaceCode: "COVER",
    glossKey: "varIce",
    variants: [
      { id: "icec", code: "COVER" },
      { id: "icetk", code: "THICK" },
    ],
  },
  // Waves: the wave vector heads the family — the significant height laid
  // along the direction the waves travel, drawn the way the wind is, the
  // height as the filled magnitude and the direction as particles — and
  // the primary period is its other member. The scalar height (`htsgw`)
  // stands in for the vector on a run that predates it, so an older run
  // or case keeps its height fill; beside the vector it is reachable by
  // URL (`?type=waveheight`) only. The primary direction (`dirpw`) was
  // published as a scalar for one day before the vector: as a fill it
  // wraps at north and paints land, 0 in the file, as north, so it never
  // had a tile, and a run that still carries it is reachable by URL
  // (`?type=wavedirection`). The wind sea and the first swell partition
  // follow, each a vector with its mean period beside it, the scalar
  // height standing in for its vector the way `htsgw` does for `wave`; a
  // run without them (every source but GFS) offers exactly the three
  // above, since the sheet lists only what the run ships.
  wave: {
    id: "wave",
    kind: "vector",
    surface: "wave",
    code: "WAVE",
    surfaceCode: "HEIGHT",
    glossKey: "varWave",
    variants: [
      { id: "wave", code: "HEIGHT", labelKey: "waveChipHeight" },
      { id: "htsgw", code: "HEIGHT", labelKey: "waveChipHeight", standInFor: "wave" },
      { id: "perpw", code: "PERIOD", labelKey: "waveChipPeriod" },
      { id: "windwave", code: "WIND SEA", labelKey: "waveChipWindSea" },
      { id: "wvhgt", code: "WIND SEA", labelKey: "waveChipWindSea", standInFor: "windwave" },
      { id: "wvper", code: "SEA PERIOD", labelKey: "waveChipSeaPeriod" },
      { id: "swell", code: "SWELL", labelKey: "waveChipSwell" },
      { id: "swhgt", code: "SWELL", labelKey: "waveChipSwell", standInFor: "swell" },
      { id: "swper", code: "SWELL PERIOD", labelKey: "waveChipSwellPeriod" },
    ],
  },
  // The aerosol optical depth at 550 nm: the whole column heads the
  // family and the five species are its variants — each the same
  // quantity, but of one aerosol, and read on the same legend; they are
  // chips rather than levels because a species is not a surface.
  aod: {
    id: "aod",
    kind: "scalar",
    surface: "aod",
    code: "AOD",
    surfaceCode: "TOTAL",
    glossKey: "varAod",
    variants: [
      { id: "aod", code: "TOTAL" },
      { id: "aoddust", code: "DUST" },
      { id: "aodsalt", code: "SALT" },
      { id: "aodsulf", code: "SULF" },
      { id: "aodorg", code: "ORG" },
      { id: "aodbc", code: "BC" },
      { id: "aotk", code: "COLUMN" },
    ],
  },
  // The surface particulate matter: PM2.5 heads the family, PM10 and the
  // dust part of PM10 are its variants — three size cuts and one species,
  // each with a ceiling of its own.
  pm: {
    id: "pm",
    kind: "scalar",
    surface: "pm25",
    code: "PM",
    surfaceCode: "2.5",
    glossKey: "varPm",
    variants: [
      { id: "pm25", code: "2.5" },
      { id: "pm10", code: "10" },
      { id: "pm10dust", code: "10 DUST" },
    ],
  },
  // RRFS-SD's near-surface smoke and dust, 8 m above the ground: the smoke
  // heads the family, the model's two dust size cuts are its variants.
  smoke: {
    id: "smoke",
    kind: "scalar",
    surface: "smokesfc",
    code: "SMOKE",
    surfaceCode: "8 M",
    glossKey: "varSmoke",
    variants: [
      { id: "smokesfc", code: "SMOKE" },
      { id: "dustfine", code: "DUST 2.5" },
      { id: "dustcoarse", code: "DUST 10" },
    ],
  },
  // The soil: the land surface model's four layers from the surface down,
  // the top one heading each family, the level row picking the layer. A
  // layer is an index, not a depth — GFS's Noah layers end at 10, 40, 100
  // and 200 cm, the IFS's at 7, 28, 100 and 289, under the same ids — so
  // the row reads the index and makes no claim about the depth.
  tsoil: {
    id: "tsoil",
    kind: "scalar",
    surface: "tsoil1",
    code: "TSOIL",
    surfaceCode: "L1",
    glossKey: "varTsoil",
    levels: soilLevels("tsoil"),
  },
  soilw: {
    id: "soilw",
    kind: "scalar",
    surface: "soilw1",
    code: "SOILW",
    surfaceCode: "L1",
    glossKey: "varSoilw",
    levels: soilLevels("soilw"),
  },
  // The probability of the precipitation total past a threshold, one field
  // per threshold: the level row picks the threshold as it picks a surface,
  // lowest first, the lowest heading the family.
  pop: {
    id: "pop",
    kind: "scalar",
    surface: probabilityLevels()[0]?.id ?? null,
    code: "PROB",
    surfaceCode: "",
    captionKey: "thresholdCaption",
    glossKey: "varPop",
    label: (id) => probabilityLabel(id),
    levels: probabilityLevels(),
  },
};

/** The probability fields, one per threshold, lowest first, each labelled
 * by its threshold (">10"): the registry's bundles whose `ensemble` block
 * is a probability above a lower limit. */
function probabilityLevels(): FamilyMember[] {
  const levels: { id: ForecastBundleId; threshold: number }[] = [];
  for (const id of ENSEMBLE_IDS) {
    const threshold = probabilityThreshold(id);
    if (threshold !== null) levels.push({ id, threshold });
  }
  levels.sort((a, b) => a.threshold - b.threshold);
  return levels.map(({ id, threshold }) => ({ id, code: `>${threshold}` }));
}

/** A registered probability field's threshold — the lower limit of a
 * probability above it, in the quantity's unit (mm for a precipitation
 * total) — or null for any other field. */
export function probabilityThreshold(id: string): number | null {
  const ensemble = registeredEnsemble(id);
  if (ensemble === null || !("probabilityType" in ensemble)) return null;
  const { scaleFactorOfLowerLimit: scale, scaledValueOfLowerLimit: value } = ensemble;
  if (scale === null || value === null) return null;
  return Math.round(value * 10 ** -scale * 1e9) / 1e9;
}

/** The window a probability field's total is over, in hours, by the id's
 * convention (`apcp24gt10` is over 24): the block names the threshold, and
 * the interval's length is in no metadata the shell reads. */
export function probabilityWindowHours(id: string): number | null {
  const match = /^[a-z]+?(\d+)gt\d+$/.exec(id);
  return match ? Number(match[1]) : null;
}

/** A probability field's name, naming its window and threshold
 * ("Probability of 24-hour precipitation above 10 mm"). */
export function probabilityLabel(id: string): string {
  return t("varLabelProbability", {
    hours: probabilityWindowHours(id) ?? "",
    threshold: probabilityThreshold(id) ?? "",
  });
}

/** One soil family's layers, top first, each labelled by its index. */
function soilLevels(prefix: "tsoil" | "soilw"): FamilyMember[] {
  return [1, 2, 3, 4].map((layer) => ({ id: `${prefix}${layer}` as ForecastBundleId, code: `L${layer}` }));
}

/** Bundles the shell has chart knowledge for but deliberately writes no rail
 * tile for: the scalar primary wave direction, which is not a fill (see the
 * wave family above) — the wave vector is how it is drawn — and so the
 * wind sea's and the first swell's directions, and the cloud
 * water volume, which draws over a field from the overlay section's volume
 * switch. Reachable by URL on a run that carries them, which gets no
 * generic tile for them either. */
export const UNTILED_BUNDLE_IDS: readonly ForecastBundleId[] = ["dirpw", "wvdir", "swdir", "cloud3d"];

/** The family a bundle id *names*, or null for a single layer (precipitation,
 * radiation, reflectivity) and for any name the convention does not describe.
 *
 * A naming-convention reading of the id string — `<family><level>`, plus the
 * surface members — and nothing more. It is what the rail, the level row and
 * `?type=` have to go on before a bundle is open; once one is, its variables'
 * parameter blocks are the identity (identity.ts) and this is only a guess
 * checked against them. Unknown names return null rather than throwing. */
export function familyOf(id: ForecastBundleId): IsobaricFamily | null {
  for (const family of ISOBARIC_FAMILIES) {
    const info = FAMILIES[family];
    if (info.surface === id || listedMembers(info).some((member) => member.id === id)) return family;
  }
  const match = /^([a-z]+)(\d+)$/.exec(id);
  if (!match) return null;
  const prefix = match[1] as IsobaricFamily;
  if (!ISOBARIC_FAMILIES.includes(prefix)) return null;
  // A family that lists its members has no others: `cat850` is no member
  // of the turbulence family, which exists on the jet levels only.
  const info = FAMILIES[prefix];
  if (info.levels || info.variants) return null;
  return (registeredLevels(prefix) as readonly number[]).includes(Number(match[2])) ? prefix : null;
}

/** The isobaric surface a bundle id names, in hPa, or null for a surface
 * member and for anything outside the families. The same naming convention
 * `familyOf` reads, with the same standing. */
export function bundleLevel(id: ForecastBundleId): PressureLevel | null {
  const match = /^(hgt|tmp|rh|spfh|wind|qflux|vvel|thetae|cat|relv)(\d+)$/.exec(id);
  if (!match) return null;
  const family = match[1] as IsobaricFamily;
  const level = Number(match[2]);
  // A family that lists its surfaces (the turbulence on the jet levels, the
  // vorticity on four) is on those alone; the others on every registered one.
  const listed = FAMILIES[family].levels;
  const on = listed
    ? listed.some((member) => member.id === `${family}${level}`)
    : (registeredLevels(family) as readonly number[]).includes(level);
  return on ? (level as PressureLevel) : null;
}

/** The members a family lists outright: its levels and its variants. */
function listedMembers(info: FamilyInfo): readonly FamilyMember[] {
  return [...(info.levels ?? []), ...(info.variants ?? [])];
}

/** A listed member that stands in for another is left out once the one it
 * stands in for is published (the scalar wave height beside the wave
 * vector); without a run to ask, every listed member is offered. */
function offered(members: readonly FamilyMember[], published?: (id: ForecastBundleId) => boolean): ForecastBundleId[] {
  return members
    .filter((member) => !(published && member.standInFor !== undefined && published(member.standInFor)))
    .map((member) => member.id);
}

/** The isobaric surfaces the pickers offer: the level row (the fill, the
 * lines and the setup's flow) and the field sheet's chips. The registered
 * surfaces not among them are there for a pinned point's profile, which is
 * as good as its spacing; a map of one says little its neighbours' do not,
 * so they are opened by URL (`?type=tmp650`) and add no button. The
 * surfaces above 100 hPa are each a chart of their own (the polar vortex
 * at 50 or 30 hPa), and only a run that ships one gets its button, since
 * the pickers list what the run publishes. */
const OFFERED_LEVELS: readonly PressureLevel[] = [
  ...([1000, 975, 950, 925, 900, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100] as const),
  ...STRATOSPHERE_LEVELS,
];

/** The members a picker lists: those on an offered surface or on none, and
 * `shown`, the one on screen, wherever it is — so a field opened by URL has
 * its own pressed button, and the list never hides what it says is drawn. */
export function offeredMembers<Id extends ForecastBundleId>(
  members: readonly Id[],
  shown: ForecastBundleId | null,
): Id[] {
  return members.filter((id) => {
    const level = bundleLevel(id);
    return id === shown || level === null || OFFERED_LEVELS.includes(level);
  });
}

/** The highest surface every isobaric family is registered on, hPa (the
 * top of `ISOBARIC_LEVELS`): above it are only the stratosphere surfaces
 * some sources add for the height, temperature and wind. What is drawn
 * about the troposphere — a model column, the precipitation setup's flow —
 * stops here. */
export const TROPOSPHERE_TOP_HPA: number = Math.min(...ISOBARIC_LEVELS);

/** The surfaces the precipitation setup's particles can run on, of those
 * the pickers offer (`offeredMembers`, `shown` the flow on screen): the
 * vapour flux's, then the wind's, none above `TROPOSPHERE_TOP_HPA` — a
 * 30 hPa wind carries no moisture to the rain under it. */
export function setupFlowMembers(shown: ForecastBundleId | null): ForecastBundleId[] {
  return offeredMembers([...familyLevels("qflux"), ...familyLevels("wind")], shown).filter((id) => {
    const level = bundleLevel(id);
    return level === null || level >= TROPOSPHERE_TOP_HPA;
  });
}

/** The surfaces of a family in level-row order: the listed levels, else
 * the surface member first and the isobaric surfaces from the ground up.
 * Every registered one: `offeredMembers` is what a picker lists of them.
 * A family of variants alone (sea ice, the waves) has its surface member
 * as its one level, so the level row has nothing to offer for it. */
export function familyLevels(
  family: IsobaricFamily,
  published?: (id: ForecastBundleId) => boolean,
): ForecastBundleId[] {
  const info = FAMILIES[family];
  if (info.levels) return offered(info.levels, published);
  if (info.variants) return info.surface ? [info.surface] : [];
  const levels: ForecastBundleId[] = info.surface ? [info.surface] : [];
  for (const level of registeredLevels(family)) levels.push(`${family}${level}` as ForecastBundleId);
  return levels;
}

/** The variants of a family, in the order they are listed; none for a
 * family of surfaces. `published` leaves out a stand-in whose quantity is
 * published (`offered`). */
export function familyVariants(
  family: IsobaricFamily,
  published?: (id: ForecastBundleId) => boolean,
): ForecastBundleId[] {
  const info = FAMILIES[family];
  return info.variants ? offered(info.variants, published) : [];
}

/** Every member of a family: its levels, then its variants (the surface
 * member of a family of variants heads the variants and is not repeated).
 * `published` says what the run at hand ships, as for `familyLevels`. */
export function familyMembers(
  family: IsobaricFamily,
  published?: (id: ForecastBundleId) => boolean,
): ForecastBundleId[] {
  const info = FAMILIES[family];
  if (info.variants && !info.levels) return familyVariants(family, published);
  return [...familyLevels(family, published), ...familyVariants(family, published)];
}

/** The level row's or the chip's label for one member: "MSL" / "2M" /
 * "10M" for a surface member, the pressure in hPa otherwise — or the
 * member's own label in a family that lists it ("TOTAL", "LOW", "MID",
 * "HIGH"; "COVER", "THICK"). */
export function levelCode(id: ForecastBundleId): string {
  const family = familyOf(id);
  if (family === null) return id.toUpperCase();
  const listed = listedMembers(FAMILIES[family]).find((member) => member.id === id);
  if (listed) return listed.code;
  const level = bundleLevel(id);
  return level === null ? FAMILIES[family].surfaceCode : String(level);
}

/** The level row's glyph or the chip's text on screen: the member's
 * translated label where it has one (the wave family), `levelCode`
 * otherwise. */
export function levelLabel(id: ForecastBundleId): string {
  const family = familyOf(id);
  if (family === null) return levelCode(id);
  const listed = listedMembers(FAMILIES[family]).find((member) => member.id === id);
  return listed?.labelKey ? t(listed.labelKey) : levelCode(id);
}

/** Human-facing name of one family member. */
export function familyLabel(id: ForecastBundleId): string {
  const family = familyOf(id);
  const level = bundleLevel(id);
  const named = family === null ? undefined : FAMILIES[family].label;
  if (named) return named(id);
  if (level === null) {
    const listed = MEMBER_LABEL_KEYS[id];
    return listed ? t(listed) : id;
  }
  const atLevel: Partial<Record<IsobaricFamily, MessageKey>> = {
    tmp: "varLabelTempAtLevel",
    rh: "varLabelRhAtLevel",
    spfh: "varLabelSpfhAtLevel",
    wind: "varLabelWindAtLevel",
    qflux: "varLabelQfluxAtLevel",
    hgt: "varLabelHeightAtLevel",
    vvel: "varLabelVvelAtLevel",
    thetae: "varLabelThetaeAtLevel",
    cat: "varLabelCatAtLevel",
    relv: "varLabelRelvAtLevel",
    cloud: "varLabelTcdc",
    ice: "varLabelIcec",
    wave: "varLabelHtsgw",
    aod: "varLabelAod",
    pm: "varLabelPm25",
    smoke: "varLabelSmokesfc",
    tsoil: "varLabelTsoil1",
    soilw: "varLabelSoilw1",
  };
  return t(atLevel[family!] as MessageKey).replace("{level}", String(level));
}

/** The labels of the members on no isobaric surface — the near-surface
 * members, the cloud layers, the ice and wave fields — which have no level
 * to substitute. */
const MEMBER_LABEL_KEYS: Record<string, MessageKey> = {
  tmp2m: "varLabelTmp2m",
  rh2m: "varLabelRh2m",
  wind10m: "varLabelWind10m",
  wind80m: "varLabelWind80m",
  wind100m: "varLabelWind100m",
  wave: "varLabelWave",
  windwave: "varLabelWindwave",
  swell: "varLabelSwell",
  tcdc: "varLabelTcdc",
  lcdc: "varLabelLcdc",
  mcdc: "varLabelMcdc",
  hcdc: "varLabelHcdc",
  icec: "varLabelIcec",
  icetk: "varLabelIcetk",
  htsgw: "varLabelHtsgw",
  perpw: "varLabelPerpw",
  wvhgt: "varLabelWvhgt",
  wvper: "varLabelWvper",
  swhgt: "varLabelSwhgt",
  swper: "varLabelSwper",
  aod: "varLabelAod",
  aoddust: "varLabelAoddust",
  aodsalt: "varLabelAodsalt",
  aodsulf: "varLabelAodsulf",
  aodorg: "varLabelAodorg",
  aodbc: "varLabelAodbc",
  pm25: "varLabelPm25",
  pm10: "varLabelPm10",
  pm10dust: "varLabelPm10dust",
  smokesfc: "varLabelSmokesfc",
  dustfine: "varLabelDustfine",
  dustcoarse: "varLabelDustcoarse",
  aotk: "varLabelAotk",
  tsoil1: "varLabelTsoil1",
  tsoil2: "varLabelTsoil2",
  tsoil3: "varLabelTsoil3",
  tsoil4: "varLabelTsoil4",
  soilw1: "varLabelSoilw1",
  soilw2: "varLabelSoilw2",
  soilw3: "varLabelSoilw3",
  soilw4: "varLabelSoilw4",
};

/** The instrument-panel code of one isobaric member: "TMP 850MB", "RH
 * 700MB", "WIND 850MB", "QFLUX 850MB". */
export function isobaricCode(id: ForecastBundleId): string {
  const level = bundleLevel(id);
  const family = familyOf(id);
  if (level === null || family === null) return id.toUpperCase();
  const word = {
    hgt: "HGT",
    tmp: "TMP",
    rh: "RH",
    spfh: "SPFH",
    wind: "WIND",
    qflux: "QFLUX",
    vvel: "OMEGA",
    thetae: "THETAE",
    cat: "CAT",
    relv: "VORT",
    cloud: "CLOUD",
    ice: "ICE",
    wave: "WAVE",
    aod: "AOD",
    pm: "PM",
    smoke: "SMOKE",
    tsoil: "TSOIL",
    soilw: "SOILW",
    pop: "PROB",
  }[family];
  return `${word} ${level}MB`;
}

/** The isobaric members that are filled fields or vector fields — everything
 * the level row can put in the fill slot. The pressure family is the lines
 * slot's and lives in pressure.ts. */
export const ISOBARIC_FILL_IDS: readonly ForecastBundleId[] = [
  ...(["tmp", "rh", "spfh", "wind", "qflux", "vvel", "thetae"] as const).flatMap((family) =>
    registeredLevels(family).map((level) => `${family}${level}` as ForecastBundleId),
  ),
  ...CAT_LEVELS.map((level) => `cat${level}` as ForecastBundleId),
  ...RELV_LEVELS.map((level) => `relv${level}` as ForecastBundleId),
];
