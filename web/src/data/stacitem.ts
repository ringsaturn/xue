import { type Asset, checkStacRunItem, type StacRunItem } from "../schema/generated/stac-item";
import { checkStacItemCollection } from "../schema/generated/stac-itemcollection";
import {
  type ForecastManifest,
  type ForecastModelId,
  type PosterDescriptor,
  type VariantDescriptor,
  validateManifest,
  type ZarrDescriptor,
  type ZarrStoreDescriptor,
} from "./manifest";

/** A run's or a case's manifest rebuilt from its STAC Item (docs/stac.md,
 * "Rebuilding the manifest from the Item"), in the shape the manifest's own
 * reader returns. */
export interface ItemManifest {
  manifest: ForecastManifest;
  /** The absolute URL of the Item's `manifest` asset, `?v=` included. Every
   * path of `manifest` is relative to it, as a fetched manifest's are to its
   * own URL, so `new URL(path, manifestUrl)` names the object it always has. */
  manifestUrl: string;
  /** The manifest asset's `xue:crc32`: what a pointer's `manifestCrc32` says,
   * the value a republish under the same path changes. */
  manifestCrc32: string;
}

interface ManifestFromItemOptions {
  /** As `validateManifest`'s `expectedModel`. */
  model?: ForecastModelId;
  /** As `validateManifest`'s option: false for a showcase case. */
  requireCoreVariables?: boolean;
}

/** Reduced tiers in the manifest's variant order (ascending factor). */
const REDUCED_TIERS = ["half", "quarter", "eighth"] as const;

function fail(message: string): never {
  throw new Error(`stac item: ${message}`);
}

/** The absolute URL an href names, against the URL of the document it sits
 * in. A data href carries no query: the `?v=` of a store is its crc, added
 * per request, and a manifest path never carries one. */
function resolve(href: string, base: string, key: string, query = false): URL {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    fail(`asset ${key} has an unresolvable href`);
  }
  if (!query && (url.search !== "" || url.hash !== "")) fail(`asset ${key} href carries a query`);
  return url;
}

/** `target` relative to the directory of `base`: what the manifest beside
 * `base` would name it by. Climbs with `..` where the Item reaches out of the
 * manifest's directory (a window's segments); the manifest validator then
 * holds the climb to what a manifest may say. */
function relativeTo(target: URL, base: URL, key: string): string {
  if (target.origin !== base.origin) fail(`asset ${key} is on another origin than the manifest`);
  const from = base.pathname.split("/").slice(0, -1);
  const to = target.pathname.split("/");
  let common = 0;
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common += 1;
  return [...Array(from.length - common).fill(".."), ...to.slice(common)].join("/");
}

function required<T>(value: T | undefined, key: string, field: string): T {
  if (value === undefined) fail(`asset ${key} has no ${field}`);
  return value;
}

/** The width and height of an asset's `xue:grid`, whichever block it is. */
function gridSize(asset: Asset, key: string): { width: number; height: number } {
  const grid = required(asset["xue:grid"], key, "xue:grid");
  return { width: grid.width, height: grid.height };
}

/** Rebuilds one manifest from one Item: hrefs resolve against `itemUrl` and
 * come back relative to the manifest asset's URL. */
class Rebuild {
  readonly manifestUrl: URL;

  constructor(
    readonly item: StacRunItem,
    readonly itemUrl: string,
  ) {
    const asset = item.assets.manifest;
    if (asset === undefined || asset["xue:kind"] !== "manifest") fail("has no manifest asset");
    this.manifestUrl = resolve(asset.href, itemUrl, "manifest", true);
  }

  path(asset: Asset, key: string): string {
    return relativeTo(resolve(asset.href, this.itemUrl, key), this.manifestUrl, key);
  }

  store(asset: Asset, key: string): ZarrStoreDescriptor {
    return {
      path: this.path(asset, key),
      byteLength: required(asset["file:size"], key, "file:size"),
      crc32: required(asset["xue:crc32"], key, "xue:crc32"),
    };
  }

  /** One tier's deliveries: its store (or segments) and its container. */
  tier(
    id: string,
    tier: string,
    assets: ReadonlyArray<readonly [string, Asset]>,
  ): { zarr?: ZarrDescriptor; path?: string; byteLength?: number; crc32?: string } {
    const base = tier === "full" ? id : `${id}-${tier}`;
    const stores: Array<readonly [string, Asset]> = [];
    let container: readonly [string, Asset] | undefined;
    for (const entry of assets) {
      const [key, asset] = entry;
      if (asset["xue:kind"] === "container") {
        if (key !== base && key !== `${base}-xue`) fail(`asset ${key} is not named for its tier`);
        if (container !== undefined) fail(`bundle ${id} has two ${tier} containers`);
        container = entry;
      } else {
        const segment = asset["xue:segment"];
        if (key !== (segment === undefined ? base : `${base}@${segment}`)) {
          fail(`asset ${key} is not named for its tier`);
        }
        stores.push(entry);
      }
    }
    const out: { zarr?: ZarrDescriptor; path?: string; byteLength?: number; crc32?: string } = {};
    if (container !== undefined) {
      const [key, asset] = container;
      Object.assign(out, this.store(asset, key));
    }
    if (stores.length > 0) out.zarr = this.zarr(id, tier, stores);
    return out;
  }

  zarr(id: string, tier: string, stores: ReadonlyArray<readonly [string, Asset]>): ZarrDescriptor {
    const segmented = stores.filter(([, asset]) => asset["xue:segment"] !== undefined);
    if (segmented.length === 0) {
      if (stores.length > 1) fail(`bundle ${id} has two ${tier} stores`);
      const [key, asset] = stores[0]!;
      return this.store(asset, key);
    }
    if (segmented.length !== stores.length) fail(`bundle ${id} mixes a ${tier} store with segments`);
    const segments: ZarrStoreDescriptor[] = [];
    let previous = "";
    for (const [key, asset] of stores) {
      // A segment is named for its start, YYYYMMDDHHMM, so string order is
      // time order; the manifest lists them ascending and so does the Item.
      const start = asset["xue:segment"]!;
      if (start <= previous) fail(`bundle ${id}'s ${tier} segments are not in ascending order`);
      previous = start;
      segments.push(this.store(asset, key));
    }
    return { byteLength: segments.reduce((sum, segment) => sum + segment.byteLength, 0), segments };
  }

  poster(asset: Asset, key: string): PosterDescriptor {
    const metadata = required(asset["xue:metadata"], key, "xue:metadata");
    const container = this.store(asset, key);
    return { ...container, ...gridSize(asset, key), metadataJson: JSON.stringify(metadata) };
  }

  bundle(id: string): Record<string, unknown> {
    const own = Object.entries(this.item.assets).filter(
      ([key]) => key === id || key.startsWith(`${id}-`) || key.startsWith(`${id}@`),
    );
    const entry: Record<string, unknown> = { variable: id };
    const tiers = new Map<string, Array<readonly [string, Asset]>>();
    for (const [key, asset] of own) {
      const kind = asset["xue:kind"];
      if (kind === "poster") {
        if (key !== `${id}-poster`) fail(`asset ${key} is not named for its poster`);
        entry.poster = this.poster(asset, key);
      } else if (kind === "store" && asset["xue:series"] === true) {
        if (key !== `${id}-series`) fail(`asset ${key} is not named for its series store`);
        entry.series = this.store(asset, key);
      } else if (kind === "store" || kind === "container") {
        const tier = required(asset["xue:tier"], key, "xue:tier");
        const list = tiers.get(tier) ?? [];
        list.push([key, asset]);
        tiers.set(tier, list);
      }
      // The retired video assets, and an asset of a kind this reader does
      // not know, are no part of the manifest the shell reads.
    }
    const full = tiers.get("full");
    if (full === undefined) fail(`bundle ${id} has no full-tier store or container`);
    for (const [, asset] of full) {
      const grid = asset["xue:grid"];
      // The bundle's own grid block, which `wrapLongitude` tells from the
      // bare `{width, height}` a reduced tier carries.
      if (grid !== undefined && "wrapLongitude" in grid) {
        entry.grid = grid;
        break;
      }
    }
    Object.assign(entry, this.tier(id, "full", full));
    const variants: VariantDescriptor[] = [];
    for (const tier of REDUCED_TIERS) {
      const assets = tiers.get(tier);
      if (assets === undefined) continue;
      let size: { width: number; height: number } | undefined;
      let bandwidth: number | undefined;
      for (const [key, asset] of assets) {
        const own = gridSize(asset, key);
        const rate = required(asset["xue:bandwidth"], key, "xue:bandwidth");
        if (size === undefined) {
          size = own;
          bandwidth = rate;
        } else if (size.width !== own.width || size.height !== own.height || bandwidth !== rate) {
          fail(`bundle ${id}'s ${tier} assets disagree on the tier's grid or bandwidth`);
        }
      }
      variants.push({ ...size!, bandwidth: bandwidth!, ...this.tier(id, tier, assets) });
    }
    if (variants.length > 0) entry.variants = variants;
    return entry;
  }

  manifest(): Record<string, unknown> {
    const properties = this.item.properties;
    const manifest: Record<string, unknown> = {
      schemaVersion: properties["xue:manifestSchemaVersion"],
      model: properties["xue:model"],
      product: properties["xue:product"],
      runTime: properties["xue:runTime"],
      forecastHours: properties["xue:forecastHours"],
      bundles: properties["xue:bundles"].map((id) => this.bundle(id)),
    };
    const columns = Object.entries(this.item.assets).find(([, asset]) => asset["xue:columns"] === true);
    if (columns !== undefined) manifest.columns = this.store(columns[1], columns[0]);
    return manifest;
  }
}

/** A run's (or a case's) manifest from its STAC Item at `itemUrl`. The Item
 * is held to `stac-item.schema.json`, the rebuilt manifest to everything
 * `validateManifest` holds a fetched one to. */
export function manifestFromItem(item: unknown, itemUrl: string, options: ManifestFromItemOptions = {}): ItemManifest {
  checkStacRunItem(item, "item");
  const rebuild = new Rebuild(item, itemUrl);
  const manifestCrc32 = required(item.assets.manifest!["xue:crc32"], "manifest", "xue:crc32");
  if (rebuild.manifestUrl.searchParams.get("v") !== manifestCrc32) {
    fail("manifest asset's ?v= is not its xue:crc32");
  }
  const manifest = validateManifest(rebuild.manifest(), options.model, {
    requireCoreVariables: options.requireCoreVariables,
  });
  return { manifest, manifestUrl: rebuild.manifestUrl.href, manifestCrc32 };
}

/** Row fields a case Item carries verbatim under `xue:<field>`. */
const CASE_ROW_FIELDS = [
  "title",
  "summary",
  "run",
  "bbox",
  "dataBbox",
  "grid",
  "variables",
  "defaultVariable",
  "byteLength",
] as const;

/** Row fields a case carries only when it has them. */
const CASE_OPTIONAL_FIELDS = [
  "eventTime",
  "timeZone",
  "timeline",
  "tags",
  "credit",
  "view",
  "markers",
  "captions",
  "parts",
  "wind",
  "imagery",
  "radar",
  "fire",
  "river",
  "context",
] as const;

/** A case's `showcase.json` row, rebuilt from its Item (docs/stac.md, "The
 * showcase"). Held to the Item schema only: the row is for the showcase
 * catalog's own case rules, as a row of `showcase.json` is. */
export function caseFromItem(item: unknown): Record<string, unknown> {
  checkStacRunItem(item, "item");
  const properties = item.properties as Record<string, unknown>;
  const id = item.id;
  if (properties["xue:case"] !== id) fail(`case ${id} is not named for its id`);
  const manifestCrc32 = item.assets.manifest?.["xue:crc32"];
  if (manifestCrc32 === undefined) fail(`case ${id} has no manifest asset`);
  const row: Record<string, unknown> = {
    id,
    modelId: properties["xue:source"],
    model: properties["xue:model"],
    product: properties["xue:product"],
    runTime: properties["xue:runTime"],
    forecastHours: properties["xue:forecastHours"],
    manifestPath: `showcase/${id}/manifest.json`,
    manifestCrc32,
  };
  for (const field of CASE_ROW_FIELDS) {
    const value = properties[`xue:${field}`];
    if (value === undefined) fail(`case ${id} has no xue:${field}`);
    row[field] = value;
  }
  for (const field of CASE_OPTIONAL_FIELDS) {
    const value = properties[`xue:${field}`];
    if (value !== undefined) row[field] = value;
  }
  return row;
}

/** One case of `showcase/items.json`. */
export interface ItemCase {
  /** The case's `showcase.json` row. */
  row: Record<string, unknown>;
  /** Its Item, and the URL its hrefs resolve against (the collection's own,
   * where every feature is relocated): what `manifestFromItem` opens. */
  item: StacRunItem;
  itemUrl: string;
}

/** The cases of a showcase ItemCollection at `url`, in its order. A feature
 * this reader cannot make a row of is dropped with a warning, as the catalog
 * drops a row it cannot read, so a new kind of case never empties the page;
 * only the collection's own shape and a repeated id throw. */
export function casesFromItemCollection(collection: unknown, url: string): ItemCase[] {
  if (typeof collection !== "object" || collection === null || Array.isArray(collection)) {
    fail("item collection must be an object");
  }
  const { features } = collection as { features?: unknown };
  if (!Array.isArray(features)) fail("item collection has no feature list");
  const cases: ItemCase[] = [];
  for (const feature of features) {
    try {
      const row = caseFromItem(feature);
      cases.push({ row, item: feature as StacRunItem, itemUrl: url });
    } catch (error) {
      const id = typeof (feature as { id?: unknown } | null)?.id === "string" ? (feature as { id: string }).id : "?";
      console.warn(`showcase: skipping case ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // The rest of the collection's shape, now that each feature has had its
  // own say.
  checkStacItemCollection({ ...collection, features: cases.map((entry) => entry.item) }, "collection");
  if (new Set(cases.map((entry) => entry.row.id)).size !== cases.length) {
    fail("item collection contains duplicate case ids");
  }
  return cases;
}
