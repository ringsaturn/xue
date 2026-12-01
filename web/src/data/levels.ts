import { type MessageKey, t } from "../ui/i18n/i18n";
import { linearCodebookOffset, linearCodebookRange, logCodebook, type RegistryVariableId } from "./codebooks";
import type { ChartFamily, VariableIdentity } from "./identity";
import {
  CAT_LEVELS,
  ENSEMBLE_IDS,
  type ForecastBundleId,
  ISOBARIC_LEVELS,
  type IsobaricLevel,
  type PressureLevel,
  RELV_LEVELS,
  registeredEnsemble,
  registeredLevels,
  STRATOSPHERE_LEVELS,
} from "./manifest";
import { type PRESSURE_BUNDLE_IDS, pressureLabel } from "./pressure";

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
 * Everything here is chart knowledge, not container knowledge: the codebook
 * ranges are the registry's (`registry.ts`, read through `codebooks.ts`),
 * and what is written here — palette domains, chart ceilings, legend
 * steps — is held inside them by the per-family tests in `tests/web/`.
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

/** The cloud water volume's chart span, in g/kg: its codebook's. */
export const CLOUD_WATER_CHART_MAX = 2.5;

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
  const level = Number(match[2]);
  const levels: readonly number[] =
    match[1] === "cat" ? CAT_LEVELS : match[1] === "relv" ? RELV_LEVELS : registeredLevels(match[1]!);
  return levels.includes(level) ? (level as PressureLevel) : null;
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
  if (family === "tmp" || family === "rh" || family === "spfh" || family === "vvel" || family === "thetae") {
    // Registered: `isRegisteredLevelOf` read the id off the registry.
    return linearCodebookRange(`${family}${level}` as RegistryVariableId);
  }
  if (family === "cat" && isCatLevel(level)) return linearCodebookRange(`cat${level}`);
  if (family === "relv" && isRelvLevel(level)) return linearCodebookRange(`relv${level}`);
  return null;
}

function isRelvLevel(level: number | null): level is (typeof RELV_LEVELS)[number] {
  return level !== null && (RELV_LEVELS as readonly number[]).includes(level);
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

function isCatLevel(level: number | null): level is (typeof CAT_LEVELS)[number] {
  return level !== null && (CAT_LEVELS as readonly number[]).includes(level);
}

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
  return family === "htsgw" || family === "wvhgt" || family === "swhgt";
}
export function isWavePeriod(family: ChartFamily): boolean {
  return family === "perpw" || family === "wvper" || family === "swper";
}
export function isWaveDirection(family: ChartFamily): boolean {
  return family === "dirpw" || family === "wvdir" || family === "swdir";
}
/** The vectors whose magnitude is a wave height: drawn with the height's
 * ramp, its ceiling and its legend, and with particles at the wave pace. */
export function isWaveVector(family: ChartFamily): boolean {
  return family === "wave" || family === "windwave" || family === "swell";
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
  return family === "tsoil1" || family === "tsoil2" || family === "tsoil3" || family === "tsoil4";
}
export function isSoilMoisture(family: ChartFamily): boolean {
  return family === "soilw1" || family === "soilw2" || family === "soilw3" || family === "soilw4";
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
  if (family === "pop") return [0, 100];
  if (family === "hgtsd") return [0, spreadChartMax(level)];
  if (family === "tmpsd") return [0, TEMPERATURE_SPREAD_CHART_MAX];
  if (family === "tmp" && isRegisteredLevelOf("tmp", level)) return temperatureLegendRange(level);
  if (family === "thetae" && isRegisteredLevel(level)) return thetaEPaletteDomain(level);
  if (family === "vvel" && isRegisteredLevel(level)) return [-OMEGA_PALETTE_MAX, OMEGA_PALETTE_MAX];
  if (family === "cat") return [0, CAT_CODEBOOK_MAX];
  if (family === "relv") return [-VORTICITY_CHART_MAX, VORTICITY_CHART_MAX];
  if (family === "gust") return [0, GUST_SPEED_MAX];
  if (family === "tcdc" || family === "lcdc" || family === "mcdc" || family === "hcdc") return [0, 100];
  if (family === "cape") return [0, CAPE_CHART_MAX];
  if (family === "cin") return CIN_CHART_RANGE;
  if (family === "vis") return [0, VISIBILITY_CHART_MAX];
  if (family === "dpt2m") return DEW_POINT_CHART_RANGE;
  if (family === "rh2m") return [0, 100];
  if (family === "aptmp2m") return APPARENT_CHART_RANGE;
  if (family === "pwat") return [0, PWAT_CHART_MAX];
  if (family === "hpbl") return [0, PBL_CHART_MAX];
  if (family === "cpofp") return [0, 100];
  if (family === "fzlvl") return [0, 6000];
  if (family === "clw") return [0, CLOUD_WATER_CHART_MAX];
  // Precipitation type is categorical: its legend is a swatch key, not a
  // ramp, so it has no scalar span (`isobaricLegend` returns null too).
  // The skin temperature reads over the 2 m temperature's ramp; the
  // codebook's 67 °C desert top holds the ramp's last colour.
  if (family === "tmpsfc") return temperaturePaletteDomain(null);
  if (family === "icec") return [0, 100];
  if (family === "icetk") return [0, ICE_THICKNESS_CHART_MAX];
  if (isWaveHeight(family)) return [0, WAVE_HEIGHT_CHART_MAX];
  if (isWavePeriod(family)) return [0, WAVE_PERIOD_CHART_MAX];
  if (isWaveDirection(family)) return [0, 360];
  if (family === "ir104") return BRIGHTNESS_TEMPERATURE_CHART_RANGE;
  if (family === "ir039") return SHORTWAVE_WINDOW_CHART_RANGE;
  // The dust confidences read over [0, 1], their codebook less the code
  // under 0.0 that is no data.
  if (family === "dustcf" || family === "zhouye") return [0, 1];
  if (isSoilTemperature(family)) return SOIL_TEMPERATURE_CHART_RANGE;
  if (isSoilMoisture(family)) return [0, SOIL_MOISTURE_CHART_MAX];
  const aerosol = aerosolChart(family);
  if (aerosol) return [0, aerosol.chartMax];
  if (family === "dis06") return [0, DISCHARGE_CHART.chartMax];
  if (family === "upstream") return [0, UPSTREAM_CHART.chartMax];
  // The return-period class is categorical: a swatch key, no span.
  return null;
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
  if (family === "qflux") return 50;
  if (isWaveVector(family)) return WAVE_HEIGHT_CHART_MAX;
  // The 100 m pair is a wind at hub height: the 10 m ramp's own ceiling, so
  // a speed is the same colour on both.
  if (family === "wind80m" || family === "wind100m") return 40;
  if (!isRegisteredLevelOf(family, level)) return 40;
  if (level >= 700) return 60;
  if (level >= 500) return 80;
  if (level >= 150) return 100;
  if (level >= 50) return 80;
  return 100;
}

/** Human-facing name of one family member. */
export function familyLabel(id: ForecastBundleId): string {
  const family = familyOf(id);
  const level = bundleLevel(id);
  if (family === "hgt") return pressureLabel(id as (typeof PRESSURE_BUNDLE_IDS)[number]);
  if (family === "pop") return probabilityLabel(id);
  if (level === null) {
    if (id === "tmp2m") return t("varLabelTmp2m");
    if (id === "rh2m") return t("varLabelRh2m");
    if (id === "wind10m") return t("varLabelWind10m");
    if (id === "wind80m") return t("varLabelWind80m");
    if (id === "wind100m") return t("varLabelWind100m");
    if (id === "wave") return t("varLabelWave");
    if (id === "windwave") return t("varLabelWindwave");
    if (id === "swell") return t("varLabelSwell");
    const listed = MEMBER_LABEL_KEYS[id];
    if (listed) return t(listed);
    return id;
  }
  const key: MessageKey = {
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
  }[family!] as MessageKey;
  return t(key).replace("{level}", String(level));
}

/** The labels of the listed members — the cloud layers, the ice and wave
 * fields — which have no level to substitute. */
const MEMBER_LABEL_KEYS: Record<string, MessageKey> = {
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
  if (family === "pop") return rangeLegend([0, 100], 20);
  if (family === "hgtsd") return rangeLegend([0, spreadChartMax(level)], level === null ? 2 : 30);
  if (family === "tmpsd") return rangeLegend([0, TEMPERATURE_SPREAD_CHART_MAX], 1);
  if (family === "gust") return rangeLegend([0, GUST_SPEED_MAX], 10);
  if (family === "tcdc" || family === "lcdc" || family === "mcdc" || family === "hcdc")
    return rangeLegend([0, 100], 20);
  if (family === "cape") return rangeLegend([0, CAPE_CHART_MAX], 1000);
  if (family === "cin") return rangeLegend(CIN_CHART_RANGE, 40);
  if (family === "vis") return rangeLegend([0, VISIBILITY_CHART_MAX], 5);
  if (family === "dpt2m") return rangeLegend(DEW_POINT_CHART_RANGE, 6);
  if (family === "rh2m") return rangeLegend([0, 100], 20);
  if (family === "aptmp2m") return rangeLegend(APPARENT_CHART_RANGE, 10);
  if (family === "pwat") return rangeLegend([0, PWAT_CHART_MAX], 10);
  if (family === "hpbl") return rangeLegend([0, PBL_CHART_MAX], 500);
  if (family === "cpofp") return rangeLegend([0, 100], 20);
  if (family === "fzlvl") return rangeLegend([0, 6000], 1000);
  if (family === "clw") return rangeLegend([0, CLOUD_WATER_CHART_MAX], 0.5);
  if (family === "tmpsfc") return rangeLegend(temperaturePaletteDomain(null), 10);
  if (family === "icec") return rangeLegend([0, 100], 20);
  if (family === "icetk") return rangeLegend([0, ICE_THICKNESS_CHART_MAX], 1);
  if (isWaveHeight(family)) return rangeLegend([0, WAVE_HEIGHT_CHART_MAX], 2);
  if (isWavePeriod(family)) return rangeLegend([0, WAVE_PERIOD_CHART_MAX], 4);
  if (isWaveDirection(family)) return rangeLegend([0, 360], 45);
  // The one legend not in the file's unit: kelvin reads in Celsius.
  if (family === "ir104") return rangeLegend(BRIGHTNESS_TEMPERATURE_LEGEND_RANGE, 30);
  if (family === "ir039") return rangeLegend(SHORTWAVE_WINDOW_LEGEND_RANGE, 40);
  if (family === "dustcf" || family === "zhouye") return rangeLegend([0, 1], 0.2);
  if (isSoilTemperature(family)) return rangeLegend(SOIL_TEMPERATURE_CHART_RANGE, 10);
  if (isSoilMoisture(family)) return rangeLegend([0, SOIL_MOISTURE_CHART_MAX], 0.1);
  const aerosol = aerosolChart(family);
  if (aerosol) return logLegend(aerosol);
  if (family === "dis06") return logLegend(DISCHARGE_CHART);
  if (family === "upstream") return logLegend(UPSTREAM_CHART);
  if (family === "vvel" && isRegisteredLevel(level)) return rangeLegend([-OMEGA_PALETTE_MAX, OMEGA_PALETTE_MAX], 0.5);
  if (family === "thetae" && isRegisteredLevel(level)) return rangeLegend(thetaEPaletteDomain(level), 5);
  // The turbulence's legend is a key of intensity classes, not ticks
  // (`variables.ts`); these back the probe and any caller that wants a bar.
  if (family === "cat") return rangeLegend([0, 0.5], 0.1);
  if (family === "relv") return rangeLegend([-VORTICITY_CHART_MAX, VORTICITY_CHART_MAX], 10);
  if (family === "tmp" && isRegisteredLevelOf("tmp", level)) return rangeLegend(temperatureLegendRange(level), 5);
  if (family === "rh" && isRegisteredLevel(level)) return rangeLegend([0, 100], 20);
  if (family === "spfh" && isRegisteredLevel(level)) {
    const max = linearCodebookRange(`spfh${level}`)[1];
    return rangeLegend([0, max], max >= 25 ? 5 : max >= 5 ? 1 : 0.25);
  }
  return null;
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
