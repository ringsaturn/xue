/**
 * Bundle ids: the isobaric levels, the bundle and variable id types, the
 * families the shell has chart knowledge of, and the vector, composite and
 * volume bundles, all read off the registry.
 */

import type { BundleEnsemble } from "./bundlemetadata";
import { REGISTRY } from "./registry";

export type ForecastVariableId = "tmp2m" | "prate";
export const FORECAST_VARIABLE_IDS: readonly ForecastVariableId[] = ["tmp2m", "prate"];

/** The isobaric surfaces every isobaric family is registered on, in hPa,
 * from the ground up, in the encoders' `variableId` order (the registry's
 * `ISOBARIC_LEVELS_HPA`). One bundle per level —
 * container v2 orders chunks group -> tile -> variable, so packing the levels
 * together would make a viewport pull every level to read one. */
export const ISOBARIC_LEVELS = REGISTRY.isobaricLevels;
export type IsobaricLevel = (typeof ISOBARIC_LEVELS)[number];

/** The surfaces the clear-air turbulence is published on, from the ground
 * up: the jet levels, where cruising aircraft meet it. The encoders derive
 * it from the wind and height on neighbouring published levels, so it
 * exists nowhere else (xuebuild/variables.py registers it on these three). */
export const CAT_LEVELS = REGISTRY.catLevels satisfies readonly IsobaricLevel[];
export type CatLevel = (typeof CAT_LEVELS)[number];

/** The surfaces the relative vorticity is published on, from the ground
 * up (xuebuild/variables.py registers it on these four). */
export const RELV_LEVELS = REGISTRY.relvLevels satisfies readonly IsobaricLevel[];
export type RelvLevel = (typeof RELV_LEVELS)[number];

/** The surfaces above 100 hPa, from the ground up, that some families are
 * registered on and some sources publish (the registry's
 * `STRATOSPHERE_LEVELS_HPA`). Unlike `ISOBARIC_LEVELS` they are not every
 * family's: which family has them is the registry's to say
 * (`registeredLevels`). */
export const STRATOSPHERE_LEVELS = REGISTRY.stratosphereLevels;
export type StratosphereLevel = (typeof STRATOSPHERE_LEVELS)[number];

/** Any isobaric surface a family can be registered on. */
export type PressureLevel = IsobaricLevel | StratosphereLevel;

/** The isobaric surfaces one family is registered on, from the ground up:
 * every one of `ISOBARIC_LEVELS`, then those of `STRATOSPHERE_LEVELS` the
 * registry holds the family's variable or bundle on (`hgt70`, `wind70`). */
export function registeredLevels(family: string): readonly PressureLevel[] {
  const above = STRATOSPHERE_LEVELS.filter(
    (level) => `${family}${level}` in REGISTRY.variables || `${family}${level}` in REGISTRY.bundles,
  );
  return above.length === 0 ? ISOBARIC_LEVELS : [...ISOBARIC_LEVELS, ...above];
}

/** The pressure family: mean sea level pressure and geopotential height on
 * the isobaric surfaces. What the viewer draws from them is contours; see
 * pressure.ts. */
export type PressureBundleId = "prmsl" | `hgt${PressureLevel}`;

/** The filled isobaric scalars: temperature, relative humidity, specific
 * humidity, vertical velocity and θe on the same surfaces, and the
 * clear-air turbulence on the jet levels (levels.ts). */
export type IsobaricScalarBundleId =
  | `tmp${PressureLevel}`
  | `rh${IsobaricLevel}`
  | `spfh${IsobaricLevel}`
  | `vvel${IsobaricLevel}`
  | `thetae${IsobaricLevel}`
  | `cat${CatLevel}`
  | `relv${RelvLevel}`;

/** The two-variable bundles: a u/v pair the viewer draws as a magnitude field
 * with optional particles — the 10 m wind, the 100 m wind (the turbine hub
 * height, the same parameters on surface type 103 value 100), the wind on
 * each isobaric surface, and the water vapour flux the encoder derives
 * there. */
type VectorBundleId = BundleOfKind<"vector">;

type RegistryBundles = typeof REGISTRY.bundles;
/** The registry's bundles of one kind, as a literal union of their ids. */
type BundleOfKind<Kind extends string> = {
  [Id in keyof RegistryBundles]: RegistryBundles[Id]["kind"] extends Kind ? Id : never;
}[keyof RegistryBundles];

/** The three-variable bundles: a colour composite a producer derived from
 * several satellite channels, whose variables are the three guns the viewer
 * draws straight as red, green and blue (the classic Dust RGB; the true
 * colour picture, from the visible bands by day and two infrared windows
 * by night). */
type CompositeBundleId = {
  [Id in BundleOfKind<"composite">]: RegistryBundles[Id]["members"] extends readonly [string, string, string]
    ? Id
    : never;
}[BundleOfKind<"composite">];

/** A bundle-level id in a manifest.
 *
 * Deliberately a plain string: the manifest is not a registry. What a bundle
 * *is* lives in the file, as the GRIB2 parameter block on each of its
 * variables (identity.ts); what the manifest carries is a name, admitted on
 * its shape alone (`isBundleVariableId`). A run may therefore publish a
 * bundle this shell has never heard of and still validate — it renders
 * generically rather than taking the whole manifest down with it.
 *
 * The ids the shell has chart knowledge about are `KnownBundleId`, and they
 * are a naming convention (`<family><level>`, `tmp2m`, `wind10m`), not a
 * closed set. */
export type ForecastBundleId = string;

/** The bundle ids this shell draws with a palette, legend and ceiling of
 * its own. Used for typing the chart registries, never for admission. */
export type KnownBundleId =
  | ForecastVariableId
  | "dswrf"
  | "cref"
  | "orog"
  | "ptypeec"
  | "aurora"
  | "cloud3d"
  | "tmpa2m"
  | SurfaceDiagnosticId
  | OceanId
  | SoilId
  | SatelliteId
  | AerosolId
  | DustId
  | SmokeDustId
  | HydrologyId
  | EnsembleId
  | PressureBundleId
  | IsobaricScalarBundleId
  | VectorBundleId;

/** The surface diagnostics — wind gust, cloud cover (the total and the
 * three layers), surface-based CAPE and its twin convective inhibition,
 * visibility, 2 m dew point and 2 m apparent temperature, precipitable
 * water, planetary boundary layer height and the categorical precipitation
 * type — single layers like `dswrf`, in the registry's own order
 * (`xuebuild/quantize.py::SURFACE_VARIABLE_IDS`). */
export const SURFACE_DIAGNOSTIC_IDS = REGISTRY.families.surface;
type SurfaceDiagnosticId = (typeof SURFACE_DIAGNOSTIC_IDS)[number];

/** The ocean set — the surface (skin) temperature, which is the SST over
 * water, sea ice cover and thickness, and the GFS-Wave significant wave
 * height, primary wave period and direction, and the same three for the
 * wind sea and the first swell partition — single layers, the registry's
 * ocean set. The components of the `wave`, `windwave` and `swell` vector
 * bundles the encoders derive from each height and direction are
 * `WAVE_COMPONENT_IDS`, `WINDWAVE_COMPONENT_IDS`, `SWELL_COMPONENT_IDS`. */
export const OCEAN_IDS = REGISTRY.families.ocean;
type OceanId = (typeof OCEAN_IDS)[number];

/** The soil set — the land surface model's soil temperature and total
 * volumetric water content, layer by layer from the surface down. The id is
 * the layer's index, not its depth: GFS's Noah layers and the IFS's HTESSEL
 * layers are cut at different depths and share the ids (docs/sources.md). */
export const SOIL_IDS = REGISTRY.families.soil;
type SoilId = (typeof SOIL_IDS)[number];

/** The satellite bundles — brightness temperature in the 10.4 µm infrared
 * window, one bundle per channel, named by nominal wavelength and
 * instrument-neutral (AHI band 13 and ABI channel 13 are both `ir104`; the
 * file's `band` block says which), the 3.9 µm shortwave window the fire
 * pixels show in (`ir039`, one more channel of the same kind), the Dust RGB composite a producer
 * derives from four infrared channels (`dustrgb`, a `CompositeBundleId`),
 * the two dust confidences the same producer derives from five
 * (`dustcf`, the DEBRA factor, and `zhouye`, the same chain held to the
 * day's level through the night: each one scalar in 0–1, painted with a
 * ramp like a channel, not a composite), and the true colour picture the
 * encoder composes from the visible bands by day and the 3.9 and 10.4 µm
 * windows by night (`truecolor`, another `CompositeBundleId`; every
 * satellite source publishes it). The rail's satellite list, chart
 * knowledge: every id in it is a bundle of the registry. */
type SatelliteId = "ir104" | "ir039" | CompositeBundleId | "dustcf" | "zhouye";
export const SATELLITE_IDS: readonly SatelliteId[] = ["ir104", "ir039", "dustrgb", "dustcf", "zhouye", "truecolor"];

/** The aerosol set — the aerosol optical depth at 550 nm, for the whole
 * column and for each of five species, and the surface particulate matter
 * concentrations (PM2.5, PM10, and the dust part of PM10) — single layers
 * whose parameter block alone does not tell them apart: every optical
 * depth is one WMO parameter on the entire atmosphere, and the two PM10
 * fields one NCEP-local number on the ground, so each carries the
 * `aerosol` block beside its parameter (`BundleAerosol`), the species and
 * the size cut. */
export const AEROSOL_IDS = REGISTRY.families.aerosol;
type AerosolId = (typeof AEROSOL_IDS)[number];

/** The dust model's own field: the surface dust concentration of every
 * particle size (CMA-CW-DUST), the mass density (0,20,0) on the ground
 * with a dust `aerosol` block and no size cut. An aerosol like the set
 * above, but no GEFS-Aerosols field, so outside that set. */
type DustId = "dustsfc";
export const DUST_IDS: readonly DustId[] = ["dustsfc"];

/** RRFS-SD's fields, outside the GEFS-Aerosols set for the same reason. */
export const SMOKE_DUST_IDS = REGISTRY.families.smokeDust;
type SmokeDustId = (typeof SMOKE_DUST_IDS)[number];

/** The hydrology set — EFAS river discharge, the mean over each six-hour
 * step (`dis06`), the return-period class the encoder derives from it
 * against the EFAS thresholds (`disrp`), and the static upstream area of
 * each river cell (`upstream`) — single layers that exist only on river
 * cells: everything else is the codebook's no-data code. */
export const HYDROLOGY_IDS = REGISTRY.families.river;
type HydrologyId = (typeof HYDROLOGY_IDS)[number];

type RegistryVariables = typeof REGISTRY.variables;

/** The ensemble statistics published as bundles of their own — a
 * quantity's quartiles, the spread of the pressure family, the probability
 * of a precipitation total past a threshold: the registry's published
 * variables (the shell's copy lists no input-only one) whose entry carries
 * an `ensemble` block (`BundleEnsemble`), each a one-variable bundle under
 * its own id. An ensemble's centre (its median or mean) keeps the
 * quantity's own id and gets the block from the source, so it is not one
 * of these. */
type EnsembleId = {
  [Id in keyof RegistryVariables]: RegistryVariables[Id] extends { ensemble: object } ? Id : never;
}[keyof RegistryVariables];
export const ENSEMBLE_IDS: readonly EnsembleId[] = (
  Object.keys(REGISTRY.variables) as (keyof RegistryVariables)[]
).filter((id) => "ensemble" in REGISTRY.variables[id]) as EnsembleId[];

/** The `ensemble` block a registered variable carries, or null. */
export function registeredEnsemble(id: string): BundleEnsemble | null {
  return (REGISTRY.variables as Record<string, { ensemble?: BundleEnsemble }>)[id]?.ensemble ?? null;
}

/** A well-formed bundle/variable name: lowercase alphanumeric, starting with
 * a letter. This is the whole admission rule — a manifest is rejected for
 * naming a bundle badly, never for naming one this build does not know. */
export function isBundleVariableId(value: unknown): value is ForecastBundleId {
  return typeof value === "string" && /^[a-z][a-z0-9]*$/.test(value);
}

/** The component variables a vector bundle carries, both on one time axis. */
type VectorComponentId = RegistryBundles[VectorBundleId]["members"][number];

/** The component variables a composite bundle carries: the three guns of
 * the Dust RGB and the true colour picture, in the order the renderer
 * draws them. */
type CompositeComponentId = RegistryBundles[CompositeBundleId]["members"][number];

/** Data-level variable ids that can appear inside bundle metadata. A plain
 * string for the same reason `ForecastBundleId` is: a file names its own
 * variables, and the parameter block — not the name — says what they are. */
export type DataVariableId = string;

/** The data-level ids this shell knows by name (the v1/v2 fallback in
 * identity.ts, and the component pairs below). */
type KnownDataVariableId =
  | ForecastVariableId
  | "dswrf"
  | "cref"
  | SurfaceDiagnosticId
  | OceanId
  | SoilId
  | AerosolId
  | DustId
  | HydrologyId
  | PressureBundleId
  | IsobaricScalarBundleId
  | VectorComponentId
  | CompositeComponentId;

function perLevel<Prefix extends string>(prefix: Prefix): `${Prefix}${IsobaricLevel}`[] {
  return ISOBARIC_LEVELS.map((level) => `${prefix}${level}` as `${Prefix}${IsobaricLevel}`);
}

/** `perLevel` for a family the registry also has above 100 hPa. */
function perRegisteredLevel<Prefix extends "hgt" | "tmp" | "wind">(prefix: Prefix): `${Prefix}${PressureLevel}`[] {
  return registeredLevels(prefix).map((level) => `${prefix}${level}` as `${Prefix}${PressureLevel}`);
}

/** Every bundle id this shell has chart knowledge about, in the rail's
 * order (every scalar, then every vector — the order the encoders write).
 * This is what the layer rail and the level row are built from — *not* a
 * list a manifest is checked against. */
export const KNOWN_BUNDLE_IDS: readonly KnownBundleId[] = [
  "tmp2m",
  "prate",
  "dswrf",
  "cref",
  "orog",
  "ptypeec",
  "aurora",
  "cloud3d",
  "tmpa2m",
  ...SURFACE_DIAGNOSTIC_IDS,
  ...OCEAN_IDS,
  ...SOIL_IDS,
  ...SATELLITE_IDS,
  ...AEROSOL_IDS,
  ...DUST_IDS,
  ...SMOKE_DUST_IDS,
  ...HYDROLOGY_IDS,
  ...ENSEMBLE_IDS,
  "prmsl",
  ...perRegisteredLevel("hgt"),
  ...perRegisteredLevel("tmp"),
  ...perLevel("rh"),
  ...perLevel("spfh"),
  ...perLevel("vvel"),
  ...perLevel("thetae"),
  ...CAT_LEVELS.map((level) => `cat${level}` as const),
  ...RELV_LEVELS.map((level) => `relv${level}` as const),
  "wind10m",
  "wind80m",
  "wind100m",
  ...perRegisteredLevel("wind"),
  ...perLevel("qflux"),
  "wave",
  "windwave",
  "swell",
];
/** The registry's bundles of one kind, as id → members. */
function bundlesOfKind(kind: string): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(REGISTRY.bundles)
      .filter(([, bundle]) => bundle.kind === kind)
      .map(([id, bundle]) => [id, bundle.members]),
  );
}

/** The u/v component pair of every vector bundle, u first. */
export const VECTOR_BUNDLES = bundlesOfKind("vector") as unknown as {
  readonly [Id in VectorBundleId]: RegistryBundles[Id]["members"];
};
export const WIND_COMPONENT_IDS: readonly KnownDataVariableId[] = VECTOR_BUNDLES.wind10m;
/** The wave vector's pair: the significant wave height laid along the
 * direction the waves travel, in metres, in the wind's u/v convention. */
export const WAVE_COMPONENT_IDS = VECTOR_BUNDLES.wave;
/** The same pair for the wind sea and for the first swell partition. */
export const WINDWAVE_COMPONENT_IDS = VECTOR_BUNDLES.windwave;
export const SWELL_COMPONENT_IDS = VECTOR_BUNDLES.swell;

/** Bundles drawn as a volume, by manifest id, with their level count: the
 * registry's volume kind. The count is what a tier is weighed by before
 * the bundle is opened; the levels themselves are read off its variables
 * (volume.ts). */
export const VOLUME_BUNDLE_LEVELS: ReadonlyMap<string, number> = new Map(
  Object.entries(bundlesOfKind("volume")).map(([id, members]) => [id, members.length]),
);

/** True when a bundle *named* by the convention carries a u/v pair rather
 * than one scalar. A guess from the id string, for use before the bundle is
 * open; an open session answers this from its variables' parameter blocks
 * instead (`VariableSession.vector`). */
export function isVectorBundle(id: ForecastBundleId): id is VectorBundleId {
  return id in VECTOR_BUNDLES;
}

/** The two components a conventionally named vector bundle carries, or null
 * for a scalar. Also a naming-convention guess; an open bundle names its own
 * components. */
export function vectorComponents(id: ForecastBundleId): readonly [VectorComponentId, VectorComponentId] | null {
  return isVectorBundle(id) ? VECTOR_BUNDLES[id] : null;
}

/** The three guns of every composite bundle, red, green, blue — the order
 * the encoders number them (1, 2, 3; 7, 8, 9) and the
 * renderer's RGB texture takes them in. */
export const COMPOSITE_BUNDLES = Object.fromEntries(
  Object.entries(bundlesOfKind("composite")).filter(([, members]) => members.length === 3),
) as unknown as { readonly [Id in CompositeBundleId]: RegistryBundles[Id]["members"] };

/** True when a bundle *named* by the convention carries three colour guns
 * rather than one scalar or a u/v pair. A guess from the id string like
 * `isVectorBundle`; an open session answers from its variables' parameter
 * and producer blocks instead (`VariableSession.composite`). */
export function isCompositeBundle(id: ForecastBundleId): id is CompositeBundleId {
  return id in COMPOSITE_BUNDLES;
}

/** The three components a conventionally named composite bundle carries,
 * or null for anything else. */
export function compositeComponents(
  id: ForecastBundleId,
): readonly [CompositeComponentId, CompositeComponentId, CompositeComponentId] | null {
  return isCompositeBundle(id) ? COMPOSITE_BUNDLES[id] : null;
}
