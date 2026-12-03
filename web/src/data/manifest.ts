/**
 * Reading a run: the live pointer, the manifest it names, and a cycle's
 * manifest by its run. The rest of what the shell knows about published
 * runs lives in the modules re-exported below. A request answered outside
 * 2xx throws a `FetchError` (`fetcherror.ts`), which the page words.
 */

import { FetchError } from "./fetcherror";
import { fetchImmutable } from "./fetchimmutable";
import { FORECAST_MODELS, type ForecastModelId } from "./models";
import { type ForecastManifest, type LatestPointer, validateLatestPointer, validateManifest } from "./runmanifest";

export { adoptColumns, borrowBundles, sameColumns } from "./borrow";
export type {
  CatLevel,
  DataVariableId,
  ForecastBundleId,
  IsobaricLevel,
  IsobaricScalarBundleId,
  KnownBundleId,
  PressureBundleId,
  PressureLevel,
  RelvLevel,
  StratosphereLevel,
} from "./bundleids";
export {
  AEROSOL_IDS,
  CAT_LEVELS,
  COMPOSITE_BUNDLES,
  compositeComponents,
  DUST_IDS,
  ENSEMBLE_IDS,
  HYDROLOGY_IDS,
  ISOBARIC_LEVELS,
  isBundleVariableId,
  isCompositeBundle,
  isVectorBundle,
  KNOWN_BUNDLE_IDS,
  OCEAN_IDS,
  RELV_LEVELS,
  registeredEnsemble,
  registeredLevels,
  SATELLITE_IDS,
  SMOKE_DUST_IDS,
  SOIL_IDS,
  STRATOSPHERE_LEVELS,
  SURFACE_DIAGNOSTIC_IDS,
  SWELL_COMPONENT_IDS,
  VECTOR_BUNDLES,
  VOLUME_BUNDLE_LEVELS,
  vectorComponents,
  WAVE_COMPONENT_IDS,
  WIND_COMPONENT_IDS,
  WINDWAVE_COMPONENT_IDS,
} from "./bundleids";
export type {
  BundleAerosol,
  BundleBand,
  BundleEnsemble,
  BundleMetadata,
  BundleParameter,
  BundleProducer,
  BundleVariable,
  LinearQuantization,
  LogQuantization,
} from "./bundlemetadata";
export { parseBundleMetadata } from "./bundlemetadata";
/** The datasets in the model switch's order (`modelpaths.ts`, which
 * `i18n.ts` reads without this module's graph). */
export { FORECAST_MODEL_IDS } from "./modelpaths";
export type {
  CaseDataset,
  ForecastModelId,
} from "./models";
export {
  FORECAST_MODELS,
  isCaseOnlyModel,
  isNowcastModel,
  isObservationModel,
  isServedModel,
  liveModelIds,
  modelDefaultVariable,
  modelRailCore,
  mosaicMembers,
  pageModelIds,
  registerCaseDataset,
} from "./models";
export type {
  Borrowed,
  ForecastManifest,
  LatestPointer,
  PosterDescriptor,
  SegmentedStoreDescriptor,
  VariableBundleDescriptor,
  VariantDescriptor,
  ZarrDescriptor,
  ZarrStoreDescriptor,
} from "./runmanifest";
export {
  containerOf,
  deliveryBytes,
  hasBundle,
  hasWindBundle,
  isSharedStorePath,
  validateLatestPointer,
  validateManifest,
  zarrSegments,
} from "./runmanifest";
export type {
  ResolutionPreference,
  VariantBudget,
} from "./tiers";
export {
  isCoarseGrid,
  overlayResolutionPreference,
  pickBundleVariant,
  settleBundleVariant,
  visibleGridShare,
} from "./tiers";
export type { BundleTimeAxis } from "./timeaxis";
export { axisUnitSeconds, DAY_SECONDS, frameOffsets, HOUR_SECONDS, sameTimeAxis } from "./timeaxis";

export async function fetchLatestPointer(baseUrl: string, model: ForecastModelId = "gfs"): Promise<LatestPointer> {
  const latestFilename = FORECAST_MODELS[model].latestFilename;
  if (latestFilename === undefined) throw new Error(`${model} has no live feed`);
  const url = new URL(`${baseUrl}${latestFilename}`, document.baseURI);
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) {
    throw new FetchError("pointer", url.href, response.status, `live pointer request returned HTTP ${response.status}`);
  }
  return validateLatestPointer(await response.json(), model);
}

export interface LoadedManifest {
  manifest: ForecastManifest;
  latest: LatestPointer;
  /** Absolute manifest URL (with its ?v=); artifact paths resolve against it. */
  manifestUrl: string;
}

/** A live manifest this build's validator refused. Carries the pointer's
 * crc32 so the shell can tell a manifest it will never accept from one a
 * newer build would: a run published in a widened schema reaches a tab
 * opened before the shell that reads it, and the tab's cure is a reload,
 * once (`primaryswitch.ts`). */
export class ManifestRejectedError extends Error {
  constructor(
    message: string,
    readonly manifestCrc32: string,
  ) {
    super(message);
    this.name = "ManifestRejectedError";
  }
}

export async function fetchManifest(baseUrl: string, model: ForecastModelId = "gfs"): Promise<LoadedManifest> {
  return fetchPointedManifest(baseUrl, model, await fetchLatestPointer(baseUrl, model));
}

/** The URL of the manifest a pointer names, without its `?v=`. */
export function pointedManifestUrl(baseUrl: string, latest: LatestPointer): URL {
  return new URL(latest.manifestPath, new URL(baseUrl, document.baseURI));
}

/** The manifest a pointer names. */
export async function fetchPointedManifest(
  baseUrl: string,
  model: ForecastModelId,
  latest: LatestPointer,
): Promise<LoadedManifest> {
  const url = pointedManifestUrl(baseUrl, latest);
  url.searchParams.set("v", latest.manifestCrc32);
  const response = await fetchImmutable(url);
  if (!response.ok) {
    throw new FetchError("manifest", url.href, response.status, `manifest request returned HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  let manifest: ForecastManifest;
  try {
    manifest = validateManifest(payload, model);
  } catch (error) {
    throw new ManifestRejectedError(error instanceof Error ? error.message : String(error), latest.manifestCrc32);
  }
  return { manifest, latest, manifestUrl: url.href };
}

/** How long the lookups that may name a run's manifest under a fresher
 * crc (the pointer, the Items) are waited for, together, before the
 * manifest is read by its run. */
export const RUN_LOOKUP_MS = 3000;

/** A deadline several lookups share. */
export interface Deadline {
  /** Resolves null when the deadline passes: what a lookup races. */
  readonly quiet: Promise<null>;
  /** True once it passed: a lookup not yet begun then asks nothing. */
  passed(): boolean;
  /** Drop the timer. */
  cancel(): void;
}

/** A deadline `ms` from now. */
export function deadlineAfter(ms: number): Deadline {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let passed = false;
  const quiet = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      passed = true;
      resolve(null);
    }, ms);
  });
  return { quiet, passed: () => passed, cancel: () => clearTimeout(timer) };
}

/** A model's pointer where it names `run`; null where it names another, or
 * does not answer by the deadline, without a request once that passed. */
async function livePointerAt(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
  deadline: Deadline,
): Promise<LatestPointer | null> {
  if (deadline.passed()) return null;
  try {
    const latest = await Promise.race([fetchLatestPointer(baseUrl, model), deadline.quiet]);
    return latest?.run === run ? latest : null;
  } catch {
    return null;
  }
}

/** One cycle of a model's manifest, named by its run: for a dataset reading
 * the same cycle of another (`borrowBundles`), whose pointer may already have
 * moved on. Where the pointer still names the run it is read under the
 * pointer's crc, since a run's manifest can be published again (a top-up, its
 * column store) and the browser holds the one read before for a year. Past
 * that, the run in the `?v=` keeps this request apart from any other's cache
 * entry. The pointer is waited for until `deadline`, by default
 * `RUN_LOOKUP_MS` from now. */
export async function fetchRunManifest(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
  deadline?: Deadline,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  const own = deadline ? null : deadlineAfter(RUN_LOOKUP_MS);
  let latest: LatestPointer | null;
  try {
    latest = await livePointerAt(baseUrl, model, run, deadline ?? own!);
  } finally {
    own?.cancel();
  }
  if (latest) {
    try {
      const { manifest, manifestUrl } = await fetchPointedManifest(baseUrl, model, latest);
      return { manifest, manifestUrl };
    } catch {
      // Read by its run, as where no pointer names it.
    }
  }
  const url = new URL(`${model}.${run}/manifest.json`, new URL(baseUrl, document.baseURI));
  url.searchParams.set("v", run);
  const response = await fetchImmutable(url);
  if (!response.ok) {
    throw new FetchError("manifest", url.href, response.status, `manifest request returned HTTP ${response.status}`);
  }
  return { manifest: validateManifest(await response.json(), model), manifestUrl: url.href };
}
