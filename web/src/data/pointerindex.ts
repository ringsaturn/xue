/** The pointer → index read the point products (storm tracks, soundings,
 * airports) share with the runs: the product's live STAC Item
 * (`<product>/item.json`, docs/stac.md "Point products") or, where that
 * cannot be read, its pointer, each with caching disabled; then the index
 * `?v=<crc32>` addressed and data-root-relative. */

import { warnFallback } from "./fallbackwarn";
import { FetchError } from "./fetcherror";
import { fetchImmutable } from "./fetchimmutable";

export interface LoadedIndex<P, I> {
  pointer: P;
  index: I;
  /** Absolute index URL (with its `?v=`); the files beside it resolve
   * against this. */
  indexUrl: string;
}

/** The point products this build reads: `VITE_POINT_PRODUCTS`, comma-separated
 * names (`tc`, `sounding`, `airport`, `synop`, `fire`, `aq`, `alerts`), for a
 * deployment whose data root publishes only some of them, `none` for none of
 * them; empty reads every one. */
export function parsePointProducts(value: string | undefined): ReadonlySet<string> | null {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return names.length > 0 ? new Set(names) : null;
}

// `?.`: Playwright specs import this module outside Vite, where `env` is unset.
const SERVED_POINT_PRODUCTS = parsePointProducts(import.meta.env?.VITE_POINT_PRODUCTS);

/** The pointer a product's live Item stands for: its `index` asset's path
 * under the data root, `file:size` and `xue:crc32`, the Item's `xue:issued`,
 * held to the product's own pointer rules. Throws where the Item is missing
 * or not one this reader takes. */
async function pointerFromItem<P>(baseUrl: string, what: string, parsePointer: (input: unknown) => P): Promise<P> {
  const itemUrl = new URL(`${baseUrl}${what}/item.json`, document.baseURI);
  const response = await fetch(itemUrl, { cache: "no-cache" });
  if (!response.ok) {
    throw new FetchError("item", itemUrl.href, response.status, `${what} item request failed: ${response.status}`);
  }
  const item = (await response.json()) as {
    type?: unknown;
    properties?: Record<string, unknown>;
    assets?: { index?: Record<string, unknown> };
  } | null;
  const properties = item?.properties;
  const index = item?.assets?.index;
  if (item?.type !== "Feature" || !properties || properties["xue:product"] !== what || !index) {
    throw new Error(`${what} item is not the product's`);
  }
  if (typeof index.href !== "string") throw new Error(`${what} item names no index`);
  const crc32 = index["xue:crc32"];
  const url = new URL(index.href, itemUrl);
  if (url.searchParams.get("v") !== crc32) throw new Error(`${what} item's index ?v= is not its xue:crc32`);
  const base = new URL(baseUrl, document.baseURI);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error(`${what} item's index is outside the data root`);
  }
  return parsePointer({
    schemaVersion: 1,
    product: what,
    issued: properties["xue:issued"],
    path: url.pathname.slice(base.pathname.length),
    byteLength: index["file:size"],
    crc32,
  });
}

/** The pointer (read, or stood for by the product's Item), then the index it
 * names. Null when the build does not read the product, without a request, or
 * when the root publishes no such product (no Item, and a pointer answering
 * 404, or 403 from a bucket that so answers a missing key): a shell deployed
 * before the product exists asks for both, two requests, once per poll and
 * draws nothing. `what` names
 * the product, in `VITE_POINT_PRODUCTS` and in the errors, and its directory
 * in the catalog. */
export async function loadPointerIndex<P extends { path: string; crc32: string }, I>(
  baseUrl: string,
  filename: string,
  parsePointer: (input: unknown) => P,
  parseIndex: (input: unknown) => I,
  what: string,
): Promise<LoadedIndex<P, I> | null> {
  if (SERVED_POINT_PRODUCTS !== null && !SERVED_POINT_PRODUCTS.has(what)) return null;
  let pointer: P;
  try {
    pointer = await pointerFromItem(baseUrl, what, parsePointer);
  } catch (error) {
    const pointerUrl = new URL(`${baseUrl}${filename}`, document.baseURI);
    warnFallback(new URL(`${baseUrl}${what}/item.json`, document.baseURI).href, error, pointerUrl.href);
    const response = await fetch(pointerUrl, { cache: "no-cache" });
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) {
      throw new FetchError(
        "pointer",
        pointerUrl.href,
        response.status,
        `${what} pointer request failed: ${response.status}`,
      );
    }
    pointer = parsePointer(await response.json());
  }
  const indexUrl = new URL(pointer.path, new URL(baseUrl, document.baseURI));
  indexUrl.searchParams.set("v", pointer.crc32);
  const indexResponse = await fetchImmutable(indexUrl);
  if (!indexResponse.ok) {
    throw new FetchError(
      "index",
      indexUrl.href,
      indexResponse.status,
      `${what} index request failed: ${indexResponse.status}`,
    );
  }
  return {
    pointer,
    index: parseIndex(await indexResponse.json()),
    indexUrl: indexUrl.href,
  };
}
