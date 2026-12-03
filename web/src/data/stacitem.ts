import { type Asset, checkStacRunItem, type StacRunItem } from "../schema/generated/stac-item";
import { checkStacItemCollection } from "../schema/generated/stac-itemcollection";
import {
  type ForecastManifest,
  type ForecastModelId,
  ManifestRejectedError,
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
  /** `xue:run`, the `YYYYMMDDHH` a pointer's `run` says. */
  run: string;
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

/** A tier's or a poster's `{width, height}`. */
function gridSize(asset: Asset, key: string): { width: number; height: number } {
  const grid = required(asset["xue:grid"], key, "xue:grid");
  return { width: grid.width, height: grid.height };
}

type Keyed = readonly [key: string, asset: Asset];

/** Rebuilds one manifest from one Item: hrefs resolve against `itemUrl` and
 * come back relative to the manifest asset's URL. Assets are selected by
 * their fields alone; a key names an asset in an error and nothing else. */
class Rebuild {
  readonly manifestUrl: URL;

  constructor(
    readonly item: StacRunItem,
    readonly itemUrl: string,
  ) {
    this.manifestUrl = resolve(item.assets.manifest.href, itemUrl, "manifest", true);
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
    assets: readonly Keyed[],
  ): { zarr?: ZarrDescriptor; path?: string; byteLength?: number; crc32?: string } {
    const containers = assets.filter(([, asset]) => asset["xue:kind"] === "container");
    const stores = assets.filter(([, asset]) => asset["xue:kind"] === "store");
    if (containers.length > 1) fail(`bundle ${id} has two ${tier} containers`);
    const out: { zarr?: ZarrDescriptor; path?: string; byteLength?: number; crc32?: string } = {};
    if (containers.length === 1) {
      const [key, asset] = containers[0]!;
      Object.assign(out, this.store(asset, key));
    }
    if (stores.length > 0) out.zarr = this.zarr(id, tier, stores);
    return out;
  }

  zarr(id: string, tier: string, stores: readonly Keyed[]): ZarrDescriptor {
    const segmented = stores.filter(([, asset]) => asset["xue:segment"] !== undefined);
    if (segmented.length === 0) {
      if (stores.length > 1) fail(`bundle ${id} has two ${tier} stores`);
      const [key, asset] = stores[0]!;
      return this.store(asset, key);
    }
    if (segmented.length !== stores.length) fail(`bundle ${id} mixes a ${tier} store with segments`);
    // A segment is named for its start, YYYYMMDDHHMM, so string order is
    // time order, the manifest's; the order of the keys is no field.
    const ordered = [...segmented].sort(([, a], [, b]) => (a["xue:segment"]! < b["xue:segment"]! ? -1 : 1));
    for (let index = 1; index < ordered.length; index += 1) {
      if (ordered[index]![1]["xue:segment"] === ordered[index - 1]![1]["xue:segment"]) {
        fail(`bundle ${id} has two ${tier} segments from one start`);
      }
    }
    const segments = ordered.map(([key, asset]) => this.store(asset, key));
    return { byteLength: segments.reduce((sum, segment) => sum + segment.byteLength, 0), segments };
  }

  poster(asset: Asset, key: string): PosterDescriptor {
    const metadata = required(asset["xue:metadata"], key, "xue:metadata");
    return { ...this.store(asset, key), ...gridSize(asset, key), metadataJson: JSON.stringify(metadata) };
  }

  bundle(id: string, own: readonly Keyed[]): Record<string, unknown> {
    const entry: Record<string, unknown> = { variable: id };
    const tiers = new Map<string, Keyed[]>();
    for (const [key, asset] of own) {
      const kind = asset["xue:kind"];
      if (kind === "poster") {
        if (entry.poster !== undefined) fail(`bundle ${id} has two posters`);
        entry.poster = this.poster(asset, key);
      } else if (kind === "store" && asset["xue:series"] === true) {
        if (entry.series !== undefined) fail(`bundle ${id} has two series stores`);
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
    const grid = full.find(([, asset]) => asset["xue:bundleGrid"] !== undefined)?.[1]["xue:bundleGrid"];
    if (grid !== undefined) entry.grid = grid;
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
    const ids = properties["xue:bundles"];
    const owned = new Map<string, Keyed[]>(ids.map((id) => [id, []]));
    for (const entry of Object.entries(this.item.assets)) {
      const id = (entry[1] as Asset)["xue:bundle"];
      if (id === undefined) continue;
      const list = owned.get(id);
      if (list === undefined) fail(`asset ${entry[0]} names a bundle the item does not list`);
      list.push(entry as Keyed);
    }
    const manifest: Record<string, unknown> = {
      schemaVersion: properties["xue:manifestSchemaVersion"],
      model: properties["xue:model"],
      product: properties["xue:product"],
      runTime: properties["xue:runTime"],
      forecastHours: properties["xue:forecastHours"],
      bundles: ids.map((id) => this.bundle(id, owned.get(id)!)),
    };
    const columns = Object.entries(this.item.assets).filter(([, asset]) => (asset as Asset)["xue:columns"] === true);
    if (columns.length > 1) fail("has two column stores");
    if (columns.length === 1) manifest.columns = this.store(columns[0]![1] as Asset, columns[0]![0]);
    return manifest;
  }
}

/** The newest manifest schema and bundle metadata schema this shell reads. */
const NEWEST_MANIFEST_SCHEMA = 5;
const NEWEST_METADATA_SCHEMA = 4;

/** Refuse an Item that declares a manifest or a poster's metadata in a
 * schema newer than this shell reads, as the manifest's own reader refuses
 * a manifest: a run published for a newer shell, which the pointer would
 * not open either, so the cure is a reload (`ManifestRejectedError`), not
 * a fallback. An Item without a crc to name is left to the schema. */
function refuseNewer(item: unknown): void {
  const { properties, assets } = (item ?? {}) as {
    properties?: Record<string, unknown>;
    assets?: Record<string, Record<string, unknown> | null>;
  };
  const crc = assets?.manifest?.["xue:crc32"];
  if (typeof crc !== "string") return;
  const manifestVersion = properties?.["xue:manifestSchemaVersion"];
  if (typeof manifestVersion === "number" && manifestVersion > NEWEST_MANIFEST_SCHEMA) {
    throw new ManifestRejectedError(`stac item: unsupported manifest schema version ${manifestVersion}`, crc);
  }
  for (const [key, asset] of Object.entries(assets ?? {})) {
    const version = (asset?.["xue:metadata"] as { schemaVersion?: unknown } | undefined)?.schemaVersion;
    if (typeof version === "number" && version > NEWEST_METADATA_SCHEMA) {
      throw new ManifestRejectedError(`stac item: asset ${key} has bundle metadata schema version ${version}`, crc);
    }
  }
}

/** A run's (or a case's) manifest from its STAC Item at `itemUrl`. The Item
 * is held to `stac-item.schema.json`, the rebuilt manifest to everything
 * `validateManifest` holds a fetched one to. Throws `ManifestRejectedError`
 * for an Item in a schema newer than this shell reads. */
export function manifestFromItem(item: unknown, itemUrl: string, options: ManifestFromItemOptions = {}): ItemManifest {
  refuseNewer(item);
  checkStacRunItem(item, "item");
  const rebuild = new Rebuild(item, itemUrl);
  const manifestCrc32 = item.assets.manifest["xue:crc32"];
  if (rebuild.manifestUrl.searchParams.get("v") !== manifestCrc32) {
    fail("manifest asset's ?v= is not its xue:crc32");
  }
  const manifest = validateManifest(rebuild.manifest(), options.model, {
    requireCoreVariables: options.requireCoreVariables,
  });
  return { manifest, manifestUrl: rebuild.manifestUrl.href, manifestCrc32, run: item.properties["xue:run"] };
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
  const manifestCrc32 = item.assets.manifest["xue:crc32"];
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

/** The id of a feature, or null where it has none. */
export function featureId(feature: unknown): string | null {
  const id = (feature as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}

/** The cases of a showcase ItemCollection at `url`, in its order. A feature
 * this reader cannot make a row of is dropped with a warning and its id
 * (null where it has none) pushed onto `rejected`, so the caller can read
 * that case from elsewhere and a new kind of case never empties the page;
 * only the collection's own shape and a repeated id throw. */
export function casesFromItemCollection(
  collection: unknown,
  url: string,
  rejected: (string | null)[] = [],
): ItemCase[] {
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
      const id = featureId(feature);
      rejected.push(id);
      console.warn(`showcase: skipping case ${id ?? "?"}: ${error instanceof Error ? error.message : String(error)}`);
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
