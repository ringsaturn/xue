import type { ViewportBounds } from "../render/tiles";
import { t } from "../ui/i18n/i18n";
import type { ForecastBundleId } from "./bundleids";
import { fetchImmutable } from "./fetchimmutable";
// Type-only: both modules import this one at runtime.
import { gridMapFor, type LambertGrid, type RegularGrid } from "./gridmap";
import { FORECAST_MODELS, type ForecastModelId } from "./models";
import {
  type ForecastManifest,
  type LatestPointer,
  type VariantDescriptor,
  validateLatestPointer,
  validateManifest,
} from "./runmanifest";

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
export type { BundleTimeAxis } from "./timeaxis";
export { axisUnitSeconds, DAY_SECONDS, frameOffsets, HOUR_SECONDS, sameTimeAxis } from "./timeaxis";

/** What the session asked for on the resolution ladder: let the viewport and
 * the connection decide (the default), or pin one end of it. `?res=` carries
 * this; see urlstate.ts. */
export type ResolutionPreference = "auto" | "half" | "full";

/** What one frame of a tier may cost in memory, for `pickBundleVariant`:
 * `cells` is the ceiling in grid cells per plane, `fullGrid` the canonical
 * tier's dimensions (the descriptor names those of every variant but not
 * of the bundle itself), and `visibleShare` the fraction of the grid the
 * view shows, in [0, 1] — a streaming session decodes only the viewport's
 * tiles, so what a frame costs on a zoomed-in view is that share of the
 * plane, though the plane itself is always allocated whole. */
export interface VariantBudget {
  cells: number;
  fullGrid: { width: number; height: number };
  visibleShare: number;
}

/** Tier selection (pure so it can be unit-tested): pick the reduced
 * rendition to load instead of the canonical full-resolution bundle, or null
 * to stay on full resolution.
 *
 * - A pinned `preference` short-circuits the heuristic: "full" never takes a
 *   variant, "half" always takes the smallest tier offered. A dataset that
 *   ships no variants at all (showcase cases) has only full resolution, so
 *   "half" gets it too rather than failing.
 * - On a constrained network the smallest tier always wins — the ladder
 *   exists exactly so those clients stop paying for pixels they cannot see.
 * - Otherwise pick the smallest tier that still covers `neededGridWidth`,
 *   the horizontal grid samples the current view can actually display
 *   across the whole world (world CSS width x devicePixelRatio); if no
 *   tier suffices, use full. A variant's width covers only the grid's own
 *   longitude span — 360° on a global grid, 70° on the MRMS mosaic — so
 *   the need is scaled to `longitudeSpan` before the comparison: a
 *   regional grid compared against the world's width would never take the
 *   half tier, however far out the view.
 * - Then, given a `budget`, the choice must also fit in memory: a tier
 *   costs `width × height × visibleShare` cells per plane, and one that
 *   costs more than `budget.cells` gives way to the largest rung that
 *   fits, or to the smallest rung when none does. The satellite sources
 *   are why: a 3000 × 3000 disk is nine million cells a plane, three
 *   planes a Dust RGB frame, and the view's pixel count alone would take
 *   the full tier at any zoom a phone can show — but zoomed in on a storm
 *   the view covers a sliver of the grid, the session decodes only that
 *   sliver's tiles, and the full tier is still the right answer. */
export function pickBundleVariant(
  variants: VariantDescriptor[] | undefined,
  neededGridWidth: number,
  constrained: boolean,
  preference: ResolutionPreference = "auto",
  longitudeSpan = 360,
  budget?: VariantBudget,
): VariantDescriptor | null {
  if (preference === "full") return null;
  if (!variants || variants.length === 0) return null;
  const sorted = [...variants].sort((a, b) => a.width - b.width);
  if (preference === "half" || constrained) return sorted[0] ?? null;
  const needed = (neededGridWidth * Math.min(360, Math.max(0, longitudeSpan))) / 360;
  const choice = sorted.find((variant) => variant.width >= needed) ?? null;
  if (!budget) return choice;
  const share = Math.min(1, Math.max(0, budget.visibleShare));
  const cost = (tier: VariantDescriptor | null): number =>
    (tier ? tier.width * tier.height : budget.fullGrid.width * budget.fullGrid.height) * share;
  if (cost(choice) <= budget.cells) return choice;
  // Only the rungs no wider than the choice are candidates: a wider one
  // was already more than the view could show.
  const candidates = choice ? sorted.filter((variant) => variant.width <= choice.width) : sorted;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const rung = candidates[index]!;
    if (cost(rung) <= budget.cells) return rung;
  }
  return sorted[0] ?? null;
}

/** Cells in a whole plane below which a grid counts as coarse: 512 × 512.
 * A global 0.25° grid (1440 × 721) is four times this and every finer grid
 * further still, so only the degree-scale grids fall under it. */
const COARSE_GRID_CELLS = 512 * 512;

/** True when a bundle's canonical grid is coarse enough that stepping down
 * the ladder throws away detail the renderer needs rather than pixels the
 * view cannot show. `fullGrid` is `VariantBudget.fullGrid`, undefined when
 * the run says nothing about the grid — then the grid is treated as fine,
 * which is what every source before the degree-scale ones was. */
export function isCoarseGrid(fullGrid?: { width: number; height: number } | null): boolean {
  if (!fullGrid) return false;
  const cells = fullGrid.width * fullGrid.height;
  return cells > 0 && cells <= COARSE_GRID_CELLS;
}

/** The tier preference an overlay session opens on. An overlay draws over
 * a field the viewer is reading, so it normally takes the smallest rung and
 * leaves the bytes to the primary — contour lines are smoothed in the
 * shader anyway. On a coarse grid that reasoning inverts: a 1° field's half
 * tier is 0.5 samples per 2° of sky, and contours traced from it are a
 * staircase no amount of smoothing recovers, while the whole plane is a
 * rounding error against the budget. So a coarse grid's overlay opens full.
 * `?res=` is a pin and wins either way. */
export function overlayResolutionPreference(
  preference: ResolutionPreference,
  fullGrid?: { width: number; height: number } | null,
): ResolutionPreference {
  if (preference !== "auto") return preference;
  return isCoarseGrid(fullGrid) ? "full" : "half";
}

/** The tier a session already open on `current` should be on now that the
 * view has moved: `pickBundleVariant` again, with a dead band so a camera
 * resting near a boundary does not reopen the session on every nudge.
 * A change is taken only when it survives the inputs leaning against it
 * by `margin`: a finer rung must still be picked with the view needing
 * fewer columns and the budget tighter, a coarser one with the view
 * needing more and the budget looser. The pins and a constrained
 * connection pick a constant, so they never move. `current` is the
 * session's own descriptor, or null on the full tier; the answer is the
 * rung to be on, `current` itself when nothing changes. */
export function settleBundleVariant(
  current: VariantDescriptor | null,
  variants: VariantDescriptor[] | undefined,
  neededGridWidth: number,
  constrained: boolean,
  preference: ResolutionPreference = "auto",
  longitudeSpan = 360,
  budget?: VariantBudget,
  margin = 0.2,
): VariantDescriptor | null {
  const pick = (lean: number): VariantDescriptor | null =>
    pickBundleVariant(
      variants,
      neededGridWidth * lean,
      constrained,
      preference,
      longitudeSpan,
      budget ? { ...budget, cells: budget.cells * lean } : undefined,
    );
  // The full tier is the widest of all; a rung is as fine as it is wide.
  const width = (tier: VariantDescriptor | null): number => (tier ? tier.width : Number.POSITIVE_INFINITY);
  const plain = pick(1);
  if (width(plain) === width(current)) return current;
  const finer = width(plain) > width(current);
  const confirmed = pick(finer ? 1 - margin : 1 + margin);
  if (finer ? width(confirmed) > width(current) : width(confirmed) < width(current)) return confirmed;
  return current;
}

/** The fraction of a grid the map bounds show, in [0, 1] — the longitude
 * overlap times the latitude overlap, each over the grid's own extent — for
 * `VariantBudget.visibleShare`. The bounds are MapLibre's: `east ≥ west`,
 * and either may lie outside −180..180 once the map has been panned across
 * the antimeridian or zoomed out past one world; a grid may cross it too
 * (Himawari runs 80.7° to 200.7°). Longitude is therefore measured on the
 * circle: the view arc is laid down at every whole-turn offset that can
 * touch the grid arc and the overlaps summed, which is exact because a view
 * narrower than a turn never meets its own copy. A view a turn or wider
 * shows every longitude. A degenerate grid or bounds count as fully shown,
 * the answer that spends the least memory. */
export function visibleGridShare(
  grid:
    | (Pick<RegularGrid, "width" | "height" | "firstLongitude" | "firstLatitude" | "longitudeStep" | "latitudeStep"> & {
        projection?: undefined;
      })
    | LambertGrid,
  bounds: ViewportBounds,
): number {
  if (grid.projection) {
    // The cells around the view over all of them: a view is a curved patch
    // of a projected grid, and only its size matters here.
    const cover = gridMapFor(grid).coverOfBounds(bounds);
    if (!cover) return 0;
    return (
      ((cover.lastColumn - cover.firstColumn + 1) * (cover.lastRow - cover.firstRow + 1)) / (grid.width * grid.height)
    );
  }
  const longitudeSpan = Math.abs(grid.width * grid.longitudeStep);
  const latitudeSpan = Math.abs(grid.height * grid.latitudeStep);
  const viewSpan = bounds.east - bounds.west;
  const viewHeight = bounds.north - bounds.south;
  if (
    !(longitudeSpan > 0) ||
    !(latitudeSpan > 0) ||
    !Number.isFinite(viewSpan) ||
    !Number.isFinite(viewHeight) ||
    viewSpan < 0 ||
    viewHeight < 0
  ) {
    return 1;
  }
  const gridWest = Math.min(grid.firstLongitude, grid.firstLongitude + grid.width * grid.longitudeStep);
  const gridEast = gridWest + longitudeSpan;
  let longitudeVisible = 0;
  if (viewSpan >= 360) {
    longitudeVisible = longitudeSpan;
  } else {
    const firstTurn = Math.floor((gridWest - bounds.east) / 360);
    const lastTurn = Math.ceil((gridEast - bounds.west) / 360);
    for (let turn = firstTurn; turn <= lastTurn; turn += 1) {
      const overlap = Math.min(gridEast, bounds.east + turn * 360) - Math.max(gridWest, bounds.west + turn * 360);
      if (overlap > 0) longitudeVisible += overlap;
    }
  }
  const gridSouth = Math.min(grid.firstLatitude, grid.firstLatitude + grid.height * grid.latitudeStep);
  const gridNorth = gridSouth + latitudeSpan;
  const latitudeVisible = Math.max(0, Math.min(gridNorth, bounds.north) - Math.max(gridSouth, bounds.south));
  const share = (longitudeVisible / Math.min(360, longitudeSpan)) * (latitudeVisible / latitudeSpan);
  return Math.min(1, Math.max(0, share));
}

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
