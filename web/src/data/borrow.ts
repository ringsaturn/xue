/**
 * Manifests combined in memory: the bundles a run borrows from another's
 * (`borrowBundles`), and a newer manifest's column store adopted where that
 * is all it changes (`adoptColumns`).
 */

import type { ForecastBundleId } from "./bundleids";
import type { ForecastManifest } from "./runmanifest";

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
