import { t } from "../ui/i18n/i18n";
import type { ForecastBundleId } from "./bundleids";
import { fetchImmutable } from "./fetchimmutable";
import { FORECAST_MODELS, type ForecastModelId } from "./models";
import { type ForecastManifest, type LatestPointer, validateLatestPointer, validateManifest } from "./runmanifest";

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
  if (!response.ok) throw new Error(t("pointerRequestFailed", { status: response.status }));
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
  if (!response.ok) throw new Error(t("manifestRequestFailed", { status: response.status }));
  const payload: unknown = await response.json();
  let manifest: ForecastManifest;
  try {
    manifest = validateManifest(payload, model);
  } catch (error) {
    throw new ManifestRejectedError(error instanceof Error ? error.message : String(error), latest.manifestCrc32);
  }
  return { manifest, latest, manifestUrl: url.href };
}

/** How long the pointer is waited for before a run's manifest is read
 * without it. */
const RUN_POINTER_MS = 3000;

/** A model's pointer where it names `run`; null where it names another, or
 * does not answer. */
async function livePointerAt(baseUrl: string, model: ForecastModelId, run: string): Promise<LatestPointer | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RUN_POINTER_MS);
  });
  try {
    const latest = await Promise.race([fetchLatestPointer(baseUrl, model), quiet]);
    return latest?.run === run ? latest : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One cycle of a model's manifest, named by its run: for a dataset reading
 * the same cycle of another (`borrowBundles`), whose pointer may already have
 * moved on. Where the pointer still names the run it is read under the
 * pointer's crc, since a run's manifest can be published again (a top-up, its
 * column store) and the browser holds the one read before for a year. Past
 * that, the run in the `?v=` keeps this request apart from any other's cache
 * entry. */
export async function fetchRunManifest(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  const latest = await livePointerAt(baseUrl, model, run);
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
  if (!response.ok) throw new Error(t("manifestRequestFailed", { status: response.status }));
  return { manifest: validateManifest(await response.json(), model), manifestUrl: url.href };
}

/** Every artifact path under a descriptor, made absolute against its manifest. */
function absolutePaths<T>(node: T, manifestUrl: string): T {
  if (Array.isArray(node)) return node.map((item: unknown) => absolutePaths(item, manifestUrl)) as T;
  if (typeof node !== "object" || node === null) return node;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    copy[key] =
      key === "path" && typeof value === "string"
        ? new URL(value, manifestUrl).href.split("?")[0]
        : absolutePaths(value, manifestUrl);
  }
  return copy as T;
}

/** A manifest that also lists bundles another run publishes, read from that
 * run's own stores: nothing is copied or built. Artifact paths resolve through
 * `new URL(path, manifestUrl)`, so an absolute one leaves the owner's in charge.
 * A bundle the manifest has of its own stays its own, and the lender's column
 * store comes along for the borrowed ones alone. */
export function borrowBundles(
  own: ForecastManifest,
  lender: ForecastManifest,
  lenderUrl: string,
  wanted: (id: ForecastBundleId) => boolean,
): ForecastManifest {
  const held = new Set(own.bundles.map((bundle) => bundle.variable));
  const borrowed = lender.bundles
    .filter((bundle) => wanted(bundle.variable) && !held.has(bundle.variable))
    .map((bundle) => absolutePaths(bundle, lenderUrl));
  const manifest: ForecastManifest = { ...own, bundles: [...own.bundles, ...borrowed] };
  if (borrowed.length > 0) {
    manifest.borrowed = { bundles: borrowed.map((bundle) => bundle.variable) };
    if (lender.columns) manifest.borrowed.columns = absolutePaths(lender.columns, lenderUrl);
  }
  return manifest;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

/** The manifest on screen with a newer one's column store, where the newer
 * one differs in that alone, and null where it differs in anything else. The
 * store is published after the run it is cut from, as a manifest of its own
 * under the same path. What the run borrows stays as it is. */
export function adoptColumns(current: ForecastManifest, next: ForecastManifest): ForecastManifest | null {
  const { columns: _, borrowed, ...own } = current;
  const { columns, ...published } = next;
  own.bundles = own.bundles.filter((bundle) => !borrowed?.bundles.includes(bundle.variable));
  if (!sameJson(own, published)) return null;
  const { columns: _old, ...rest } = current;
  return columns === undefined ? rest : { ...rest, columns };
}

/** True when two manifests of one run name the same column store. */
export function sameColumns(a: ForecastManifest, b: ForecastManifest): boolean {
  return sameJson(a.columns ?? null, b.columns ?? null);
}
