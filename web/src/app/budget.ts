// What the page may spend on one view: the device and connection probes,
// and the cell and byte budgets `pickBundleVariant` and the Zarr workers
// weigh tiers against. Pure apart from `navigator` and
// `devicePixelRatio`; the caller passes the view.
import { geoGrid, gridMapFor } from "../data/gridmap";
import {
  type ForecastBundleId,
  type ForecastManifest,
  parseBundleMetadata,
  type VariantBudget,
  VOLUME_BUNDLE_LEVELS,
  visibleGridShare,
} from "../data/manifest";
import type { ViewportBounds } from "../render/tiles";
import { MEBIBYTE } from "./planecache";

type BundleDescriptor = ForecastManifest["bundles"][number];

/** True on connections where downloads should be frugal (Save-Data or 2G). */
export function constrainedConnection(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!connection) return false;
  return connection.saveData === true || /(^|-)2g$/.test(connection.effectiveType ?? "");
}

/** Connections where the smallest resolution tier should win outright —
 * one notch wider than constrainedConnection(), since 3G can render the app
 * fine but should not pay for full-resolution bundles. */
export function slowConnection(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!connection) return false;
  return connection.saveData === true || /(^|-)[23]g$/.test(connection.effectiveType ?? "");
}

/** Horizontal grid samples a view at `zoom` can actually display across
 * the whole world — its CSS pixel width times devicePixelRatio (capped:
 * beyond 2x extra grid columns are invisible). A global 0.25 degree grid is
 * 1440 columns over 360 degrees, so this is directly comparable to a global
 * variant's width; a regional grid's columns cover only its own span, which
 * `pickBundleVariant` scales the need by (`bundleLongitudeSpan`). */
export function gridWidthAtZoom(zoom: number, devicePixelRatio = globalThis.devicePixelRatio || 1): number {
  const worldCssWidth = 512 * 2 ** zoom;
  return worldCssWidth * Math.min(2, devicePixelRatio);
}

/** A bundle's grid as a poster's metadata describes it — the same grid at
 * a coarser step, and in the manifest before any bundle byte is — or null
 * when there is no poster to read (or an unreadable one). Given the run's
 * bundles, a bundle without a poster of its own (a vector, a composite,
 * the pressure family) reads a sibling's: every bundle of a run is cut on
 * the run's one grid, so the extent is the same wherever it is read. */
export function posterGrid(
  descriptor: BundleDescriptor,
  siblings: readonly BundleDescriptor[] = [],
): ReturnType<typeof geoGrid> | null {
  const poster = descriptor.poster ?? siblings.find((bundle) => bundle.poster)?.poster;
  if (!poster) return null;
  try {
    return geoGrid(parseBundleMetadata(poster.metadataJson));
  } catch {
    return null;
  }
}

/** The degrees of longitude a bundle's grid covers, read off its poster,
 * or the world's when the bundle ships none. */
export function bundleLongitudeSpan(descriptor: BundleDescriptor): number {
  const grid = posterGrid(descriptor);
  if (!grid) return 360;
  return Math.min(360, grid.width * gridMapFor(grid).nominalStepDegrees());
}

/** True on a device that reports four gigabytes of memory or less. Only
 * Chromium exposes the figure; a browser that keeps it to itself is taken
 * for a roomy one, as it always has been. */
export function lowMemoryDevice(): boolean {
  const memory = (navigator as { deviceMemory?: number }).deviceMemory;
  return typeof memory === "number" && memory <= 4;
}

/** Grid cells one plane of the primary session may hold, the ceiling
 * `pickBundleVariant` steps down the resolution ladder against: 2.5 M, so a
 * full global 0.25° plane (1440 × 721 = 1.04 M) always fits, a full
 * satellite disk (3000 × 3000 = 9 M) never does zoomed out, its half
 * (2.25 M) does on a desktop, and a four-gigabyte phone lands on the
 * quarter (0.56 M). A constrained connection quarters it again, since the
 * bytes the cells cost on the wire are the scarcer resource there. */
export function planeCellBudget(): number {
  let cells = 2_500_000;
  if (lowMemoryDevice()) cells /= 2;
  if (constrainedConnection()) cells /= 4;
  return cells;
}

/** A volume's tiers weighed for the whole stack: five planes' worth of the
 * cell budget spread over its levels, so CONUS at 0.05° (33 levels of
 * 0.98 M cells) takes the half tier until the view narrows to a quarter of
 * it, with room for `settleBundleVariant`'s dead band there. A volume is
 * held whole whatever the view shows, so the view's share stands only for
 * how much detail it can use, and is floored: below a quarter the stack
 * would cost more than the share says, and a phone's halved budget never
 * reaches the full tier. */
export const VOLUME_PLANE_EQUIVALENT = 5;
export const VOLUME_SHARE_FLOOR = 0.25;

/** `focus` is the volume close-up's box, when one is drawn. */
export function volumeBudget(
  bundleId: string,
  budget: VariantBudget | undefined,
  view: ViewportBounds,
  focus: ViewportBounds | null,
  grid?: ReturnType<typeof geoGrid>,
): VariantBudget | undefined {
  const levels = VOLUME_BUNDLE_LEVELS.get(bundleId);
  if (!budget || levels === undefined) return budget;
  const cells = (budget.cells * VOLUME_PLANE_EQUIVALENT) / levels;
  // A close-up decodes the box's tiles alone, so the box is the share, with
  // no floor: that is what lets it take the full grid.
  if (grid && focus) return { ...budget, cells, visibleShare: visibleGridShare(grid, focus) };
  // A volume ships no poster to weigh the view against; once it is open,
  // its own grid is the extent.
  const share = grid ? visibleGridShare(grid, view) : budget.visibleShare;
  return { ...budget, cells, visibleShare: Math.max(share, VOLUME_SHARE_FLOOR) };
}

/** What `pickBundleVariant` needs to weigh a bundle's tiers against
 * `planeCellBudget()`, or undefined when the run has no poster and the
 * bundle no variants, in which case there is nothing to choose between.
 * The full grid's dimensions are not in the manifest: the poster is the
 * full grid decimated 2:1 (width = ⌈full / 2⌉, `GridInfo.decimated`), so
 * twice its size is at most one row and one column over, noise against a
 * cell budget; the widest variant is the same decimation when there is no
 * poster. The visible share is read at session open against the poster's
 * extent — the bundle's own or a sibling's, since the Dust RGB composite,
 * the bundle the budget is for, ships none itself and must take the full
 * tier over a storm exactly as the window beside it does — and a run with
 * no poster at all is taken as wholly in view. */
export function bundleVariantBudget(
  descriptor: BundleDescriptor,
  siblings: readonly BundleDescriptor[],
  view: ViewportBounds,
): VariantBudget | undefined {
  const grid = posterGrid(descriptor, siblings);
  const widest = (descriptor.variants ?? []).reduce<{ width: number; height: number } | null>(
    (best, variant) => (best && best.width >= variant.width ? best : variant),
    null,
  );
  const decimated = grid ?? widest;
  if (!decimated) return undefined;
  const fullGrid = { width: decimated.width * 2, height: decimated.height * 2 };
  const visibleShare = grid ? visibleGridShare(grid, view) : 1;
  return { cells: planeCellBudget(), fullGrid, visibleShare };
}

/** A geostationary mosaic's budget: the disks share one rung
 * (`applyMosaicMembers`) and one plane's cell budget between them, so the
 * share weighed is the sum of every member's share of its own grid. Zoomed
 * out to the world all of them are in view and the rung is the one whose
 * disks together fit the budget a lone disk had; zoomed in on one disk the
 * others drop out of the sum and the rung climbs. Outside a mosaic
 * (`members` null), the budget as given. */
export function mosaicBudget(
  variableId: ForecastBundleId,
  budget: VariantBudget | undefined,
  members: readonly { readonly manifest: ForecastManifest }[] | null,
  view: ViewportBounds,
): VariantBudget | undefined {
  if (!members || !budget) return budget;
  let share = 0;
  for (const member of members) {
    const descriptor = member.manifest.bundles.find((bundle) => bundle.variable === variableId);
    if (!descriptor) continue;
    const grid = posterGrid(descriptor, member.manifest.bundles);
    share += grid ? visibleGridShare(grid, view) : 1;
  }
  return { ...budget, visibleShare: Math.max(budget.visibleShare, share) };
}

/** Compressed chunk bytes one Zarr worker may hold
 * (`ZarrSession.payloadBudgetBytes`), beyond which it drops the least
 * recently used. The window ahead of the playhead is what has to fit: a
 * full satellite disk's Dust RGB is some 12 MB of chunks a frame, so
 * 192 MB holds the desktop window (twelve frames) with room for the pair
 * on screen, rather than the whole 400 MB axis accumulating in the worker
 * over one pass of playback. A four-gigabyte device keeps half of
 * that; a constrained connection, already on the smallest tier, needs
 * far less. */
export function zarrPayloadBudgetBytes(): number {
  if (constrainedConnection()) return 64 * MEBIBYTE;
  return (lowMemoryDevice() ? 96 : 192) * MEBIBYTE;
}
