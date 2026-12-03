/**
 * The run manifest and the live pointer: their types and validators, the
 * shell's side of the three that must agree (docs/zarr-profile.md).
 */

import { checkRunManifest } from "../schema/generated/manifest";
import { FORECAST_VARIABLE_IDS, type ForecastBundleId, isBundleVariableId } from "./bundleids";
import { type ForecastModelId, modelForManifestString } from "./models";

export interface PosterDescriptor {
  path: string;
  width: number;
  height: number;
  byteLength: number;
  crc32: string;
  /** Bundle-shaped metadata scoped to this variable, with the POSTER grid
   * (half resolution) — enough to configure the WebGL layer and palette
   * before any bundle byte arrives. Parse with parseBundleMetadata(). */
  metadataJson: string;
}

/** One reduced-resolution rendition of a variable's bundle (HLS
 * STREAM-INF semantics). The bundle's own top-level path stays the
 * canonical full-resolution tier; variants are alternates the client may pick
 * by viewport need and network quality. */
export interface VariantDescriptor {
  width: number;
  height: number;
  /** Average bits per second needed to sustain 12 fps playback while
   * downloading the whole tier — the STREAM-INF BANDWIDTH analogue. */
  bandwidth: number;
  /** This tier as a Zarr store, when the build wrote one. */
  zarr?: ZarrDescriptor;
  /** This tier as a `.xue` container — `path`, `byteLength` and `crc32`
   * are one unit, present whole or absent whole. A tier ships the
   * container, the store, or both; the validator refuses neither. */
  path?: string;
  byteLength?: number;
  crc32?: string;
}

/** The `.xue` container of a bundle or a tier, once the validator has
 * established the entry carries one. */
interface ContainerDescriptor {
  path: string;
  byteLength: number;
  crc32: string;
}

/** The container fields of an entry, or null when it ships only its store. */
export function containerOf(entry: { path?: string; byteLength?: number; crc32?: string }): ContainerDescriptor | null {
  if (entry.path === undefined || entry.byteLength === undefined || entry.crc32 === undefined) return null;
  return { path: entry.path, byteLength: entry.byteLength, crc32: entry.crc32 };
}

/** What an entry weighs on the wire: the container's bytes, or the store's
 * on an entry that ships only the store. */
export function deliveryBytes(entry: { byteLength?: number; zarr?: ZarrDescriptor }): number {
  return entry.byteLength ?? entry.zarr?.byteLength ?? 0;
}

/** The same bundle as a Zarr v3 store (docs/zarr-profile.md): `path` is the
 * store's root directory (relative, `.zarr`), `byteLength` the bytes of what
 * this bundle reads in it (every object of a one-bundle store; its own
 * arrays and the coordinates they use in a shared `bundles[.<tier>].zarr`,
 * which every bundle of the tier names), and `crc32` the CRC-32 of its root
 * `zarr.json` — the one value a client appends as `?v=` to every object it
 * fetches from the store, the same on every entry naming a shared store.
 * Optional on a bundle and on each of its variants; a run that ships none is
 * complete without it. */
export interface ZarrStoreDescriptor {
  path: string;
  byteLength: number;
  crc32: string;
}

/** A rolling window's store cut along time (docs/zarr-profile.md,
 * "Segmented store"): `segments` are ordinary stores in ascending time order
 * whose axes concatenate into the bundle's, and `byteLength` is their sum.
 * A segment that has filled its clock span is published once and named by
 * every later round's manifest, so its URLs, `?v=` included, stay the same
 * from round to round and a viewer's HTTP cache keeps serving it. */
export interface SegmentedStoreDescriptor {
  byteLength: number;
  segments: ZarrStoreDescriptor[];
}

/** What a bundle's or a tier's `zarr` field holds: one store, or a window's
 * segments. */
export type ZarrDescriptor = ZarrStoreDescriptor | SegmentedStoreDescriptor;

/** The stores a descriptor is made of, in time order: the store itself, or
 * the segments. */
export function zarrSegments(descriptor: ZarrDescriptor): ZarrStoreDescriptor[] {
  return "segments" in descriptor ? descriptor.segments : [descriptor];
}

export interface VariableBundleDescriptor {
  variable: ForecastBundleId;
  /** The canonical full-resolution `.xue` container — one unit like a
   * tier's, and absent as a whole on a bundle that ships only its store. */
  path?: string;
  byteLength?: number;
  crc32?: string;
  /** Reduced-resolution renditions. */
  variants?: VariantDescriptor[];
  /** Tiny first-frame artifact for instant paint on variable switch. */
  poster?: PosterDescriptor;
  /** The bundle as a Zarr store, when the build derived one. */
  zarr?: ZarrDescriptor;
  /** The bundle as a series store (`docs/zarr-profile.md`, "Series store"):
   * one inner chunk is a cell's whole series, so a point read is one chunk.
   * Full-resolution only, and derived only for the bundles a pinned point
   * reads; absent everywhere else, where the map store's series path stands. */
  series?: ZarrStoreDescriptor;
}

/** What a run reads from another's (`borrowBundles`). */
export interface Borrowed {
  bundles: ForecastBundleId[];
  /** The lender's column store, to be read for those bundles alone. */
  columns?: ZarrStoreDescriptor;
}

export interface ForecastManifest {
  schemaVersion: 5;
  model: string;
  product: string;
  runTime: string;
  /** Last forecast hour of the run (120-hour and 240-hour runs both exist). */
  forecastHours: number;
  bundles: VariableBundleDescriptor[];
  /** The run's column store (docs/zarr-profile.md, "Column store"): every
   * level and frame of a cell in one chunk per array, read by a pinned point
   * in place of a store per bundle. It says itself which bundles it holds. */
  columns?: ZarrStoreDescriptor;
  /** Never on the wire, and dropped off it: which of `bundles` are another
   * run's, added in memory with them. */
  borrowed?: Borrowed;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("manifest node must be an object");
  }
  return value as Record<string, unknown>;
}

function timestamp(value: unknown, label: string): number {
  if (typeof value !== "string") throw new Error(`${label} timestamp missing`);
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error(`${label} timestamp invalid`);
  return result;
}

const BUNDLE_SUFFIX = ".xue";

/** The final path component of a shared store (docs/zarr-profile.md,
 * profile 2): `bundles.zarr`, or `bundles.<tier>.zarr` for a reduced
 * tier. Every bundle of one tier names the same store, so the path repeats
 * across entries by design. */
const SHARED_STORE_NAME = /^bundles(?:\.([a-z]+))?\.zarr$/;

/** Whether a map-store path names a shared store, wherever it sits (a run's
 * directory, a round's, a window segment's). `bundles.series.zarr` is not
 * one: a series store is always one bundle's. */
export function isSharedStorePath(path: string): boolean {
  const match = SHARED_STORE_NAME.exec(path.slice(path.lastIndexOf("/") + 1));
  return match !== null && match[1] !== "series";
}

/** `shared` admits a path that `isSharedStorePath` names even when another
 * entry already named it; every other artifact path is unique. */
function relativePath(
  value: unknown,
  suffix: string | string[],
  paths: Set<string>,
  label: string,
  shared = false,
): string {
  const suffixes = Array.isArray(suffix) ? suffix : [suffix];
  if (
    typeof value !== "string" ||
    !suffixes.some((candidate) => value.endsWith(candidate)) ||
    value.startsWith("/") ||
    value.startsWith("http:") ||
    value.startsWith("https:") ||
    value.split("/").includes("..")
  ) {
    throw new Error(`invalid ${label} path`);
  }
  if (shared && isSharedStorePath(value)) return value;
  if (paths.has(value)) throw new Error("duplicate bundle path");
  paths.add(value);
  return value;
}

function metadataJsonField(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`invalid ${label} metadata`);
  try {
    JSON.parse(value);
  } catch {
    throw new Error(`${label} metadata is not valid JSON`);
  }
  return value;
}

/** The `.xue` container fields of a bundle or a variant: `path`,
 * `byteLength` and `crc32` are one unit. Since the Zarr store the unit may
 * be absent as a whole — an entry names the container, the store, or both,
 * never neither — and a `path` that is present is still held to `.xue`. */
function validateContainerFields(entry: Record<string, unknown>, paths: Set<string>, label: string): void {
  if (entry.path === undefined) {
    if (entry.byteLength !== undefined || entry.crc32 !== undefined) {
      throw new Error(`${label} carries container fields without a path`);
    }
    if (entry.zarr === undefined) throw new Error(`${label} has neither a bundle path nor a zarr store`);
    return;
  }
  relativePath(entry.path, BUNDLE_SUFFIX, paths, label);
  if (typeof entry.byteLength !== "number" || !Number.isInteger(entry.byteLength) || entry.byteLength <= 0) {
    throw new Error(`invalid ${label} byteLength`);
  }
  if (typeof entry.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(entry.crc32)) {
    throw new Error(`invalid ${label} crc32`);
  }
}

function validateStoreFields(store: Record<string, unknown>): void {
  if (typeof store.byteLength !== "number" || !Number.isInteger(store.byteLength) || store.byteLength <= 0) {
    throw new Error("invalid zarr store byteLength");
  }
  if (typeof store.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(store.crc32)) {
    throw new Error("invalid zarr store crc32");
  }
}

/** A map store (`suffix` `.zarr`, which may be shared) or a series store
 * (`.series.zarr`, one bundle's own, never shared). */
function validateStoreDescriptor(input: unknown, paths: Set<string>, suffix: string): ZarrStoreDescriptor {
  const store = object(input);
  const map = suffix === ".zarr";
  relativePath(store.path, suffix, paths, map ? "zarr store" : "series store", map);
  validateStoreFields(store);
  return store as unknown as ZarrStoreDescriptor;
}

const COLUMN_STORE_NAME = "columns.zarr";

/** The run's column store: one store of its own, `<dir>/columns.zarr`. */
function validateColumnsDescriptor(input: unknown, paths: Set<string>): void {
  const store = validateStoreDescriptor(input, paths, ".zarr");
  if (store.path.slice(store.path.lastIndexOf("/") + 1) !== COLUMN_STORE_NAME)
    throw new Error("invalid column store path");
}

/** The most `..` components a segment's path may begin with: a round's
 * manifest sits two directories below the data root
 * (`<model>.<run>/<round>/`) and the segments under `<model>.segments/`
 * beside the runs, so two climb out of the round and no further. */
const SEGMENT_MAX_CLIMB = 2;

/** A segment's store path: a relative `.zarr` path that may climb out of
 * the manifest's directory with leading `..` components only, never one
 * after a named component. A shared segment is named by every bundle of its
 * tier, so it repeats across entries, but never within one segment list
 * (`own`). */
function segmentPath(value: unknown, paths: Set<string>, own: Set<string>): string {
  if (typeof value !== "string") throw new Error("invalid zarr segment path");
  const parts = value.split("/");
  let climb = 0;
  while (parts[climb] === "..") climb += 1;
  if (climb > SEGMENT_MAX_CLIMB) throw new Error("invalid zarr segment path");
  relativePath(parts.slice(climb).join("/"), ".zarr", new Set<string>(), "zarr segment");
  if (own.has(value)) throw new Error("duplicate bundle path");
  own.add(value);
  if (isSharedStorePath(value)) return value;
  if (paths.has(value)) throw new Error("duplicate bundle path");
  paths.add(value);
  return value;
}

/** A segmented store: no `path` or `crc32` of its own, a non-empty list of
 * segment stores, and a `byteLength` that is exactly their sum, which is
 * what the shell budgets the tier by. Time order is checked when the
 * segments are opened, since only their metadata carries the axis. */
function validateSegmentedDescriptor(store: Record<string, unknown>, paths: Set<string>): SegmentedStoreDescriptor {
  if (store.path !== undefined || store.crc32 !== undefined) {
    throw new Error("a segmented zarr store carries no path or crc32 of its own");
  }
  if (!Array.isArray(store.segments) || store.segments.length === 0) throw new Error("invalid zarr segment list");
  let sum = 0;
  const own = new Set<string>();
  for (const item of store.segments) {
    const segment = object(item);
    segmentPath(segment.path, paths, own);
    validateStoreFields(segment);
    sum += segment.byteLength as number;
  }
  if (typeof store.byteLength !== "number" || store.byteLength !== sum) {
    throw new Error("zarr segment byteLengths do not sum to the store's");
  }
  return store as unknown as SegmentedStoreDescriptor;
}

/** A bundle's or a tier's `zarr` field: one store, or segments. */
function validateZarrDescriptor(input: unknown, paths: Set<string>): ZarrDescriptor {
  const store = object(input);
  if (store.segments !== undefined) return validateSegmentedDescriptor(store, paths);
  return validateStoreDescriptor(store, paths, ".zarr");
}

function validateVariantDescriptor(input: unknown, paths: Set<string>): VariantDescriptor {
  const variant = object(input);
  validateContainerFields(variant, paths, "variant");
  for (const key of ["width", "height", "bandwidth"] as const) {
    if (typeof variant[key] !== "number" || !Number.isInteger(variant[key]) || (variant[key] as number) <= 0) {
      throw new Error(`invalid variant ${key}`);
    }
  }
  if (variant.zarr !== undefined) validateZarrDescriptor(variant.zarr, paths);
  return variant as unknown as VariantDescriptor;
}

function validatePosterDescriptor(input: unknown, paths: Set<string>): PosterDescriptor {
  const poster = object(input);
  relativePath(poster.path, ".poster.bin", paths, "poster");
  for (const key of ["width", "height", "byteLength"] as const) {
    if (typeof poster[key] !== "number" || !Number.isInteger(poster[key]) || (poster[key] as number) <= 0) {
      throw new Error(`invalid poster ${key}`);
    }
  }
  if (typeof poster.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(poster.crc32)) {
    throw new Error("invalid poster crc32");
  }
  metadataJsonField(poster.metadataJson, "poster");
  return poster as unknown as PosterDescriptor;
}

interface ManifestValidationOptions {
  /** Whether the manifest must ship its dataset's core bundles
   * (`ForecastModelInfo.coreBundles`: the tmp2m and prate pair on a
   * forecast). True for a live run, which always covers every core
   * variable; false for a showcase case, which ships only the bundles its
   * event is about. */
  requireCoreVariables?: boolean;
}

export function validateManifest(
  input: unknown,
  expectedModel?: ForecastModelId,
  options: ManifestValidationOptions = {},
): ForecastManifest {
  const value = object(input);
  // The version gate first, so another version is refused as such; then
  // the shape (docs/schemas/manifest.schema.json); then what a schema
  // cannot say: the registered dataset, unique names and paths, the
  // container unit, segment sums and the core set.
  if (value.schemaVersion !== 5) throw new Error("unsupported manifest schema version");
  checkRunManifest(value, "manifest");
  const modelInfo = modelForManifestString(value.model);
  if (!modelInfo || value.product !== modelInfo.product) throw new Error("unsupported manifest product");
  if (expectedModel !== undefined && modelInfo.id !== expectedModel)
    throw new Error("manifest model does not match the request");
  // A year of lead time. The bound is a sanity check on a number the shell
  // sizes readouts from, not a statement about what a run may publish: it
  // was 384 while the deepest horizon was a 16-day medium-range run, and
  // the seasonal model reaches 6552 hours (39 weeks) in one run. Widening
  // it is a two-sided deploy — an old cached shell refuses the new range —
  // so the shell goes out before a run in it does.
  if (
    typeof value.forecastHours !== "number" ||
    !Number.isInteger(value.forecastHours) ||
    value.forecastHours <= 0 ||
    value.forecastHours > 8760
  ) {
    throw new Error("invalid manifest forecast range");
  }
  timestamp(value.runTime, "runTime");

  if (!Array.isArray(value.bundles) || value.bundles.length === 0) throw new Error("manifest has no bundle list");
  const variables: string[] = [];
  const paths = new Set<string>();
  for (const item of value.bundles) {
    const bundle = object(item);
    // Structural, not a registry lookup: a name this build has never seen is
    // a layer it renders generically, not a manifest it refuses. Order is
    // not constrained either — the rail has its own.
    if (!isBundleVariableId(bundle.variable)) throw new Error("malformed bundle variable name");
    if (variables.includes(bundle.variable)) throw new Error("manifest contains duplicate variable bundles");
    validateContainerFields(bundle, paths, "bundle");
    if (bundle.variants !== undefined) {
      if (!Array.isArray(bundle.variants) || bundle.variants.length === 0) {
        throw new Error("invalid bundle variant list");
      }
      for (const variant of bundle.variants) validateVariantDescriptor(variant, paths);
    }
    // A `video` block (the retired H.264 companion, docs/format.md) is
    // left unread: published runs and cases still carry it.
    if (bundle.poster !== undefined) {
      validatePosterDescriptor(bundle.poster, paths);
    }
    if (bundle.zarr !== undefined) {
      validateZarrDescriptor(bundle.zarr, paths);
    }
    if (bundle.series !== undefined) {
      validateStoreDescriptor(bundle.series, paths, ".series.zarr");
    }
    variables.push(bundle.variable);
  }
  if (value.columns !== undefined) validateColumnsDescriptor(value.columns, paths);
  // The shell's own field: on the wire it would name a store past every check
  // on a path above.
  delete (value as Record<string, unknown>).borrowed;
  if (options.requireCoreVariables ?? true) {
    for (const id of modelInfo.coreBundles ?? FORECAST_VARIABLE_IDS) {
      if (!variables.includes(id)) throw new Error(`manifest has no bundle for variable ${id}`);
    }
  }
  return value as unknown as ForecastManifest;
}

/** True when the manifest ships the given optional bundle (wind10m, dswrf). */
export function hasBundle(manifest: ForecastManifest, id: ForecastBundleId): boolean {
  return manifest.bundles.some((bundle) => bundle.variable === id);
}

/** True when the manifest ships the optional two-variable wind bundle. */
export function hasWindBundle(manifest: ForecastManifest): boolean {
  return hasBundle(manifest, "wind10m");
}

// ---------------------------------------------------------------------------
// Live pointer (latest.json). Two-layer delivery: the
// only mutable object is this tiny pointer; the run manifest and every heavy
// artifact it names are immutable and cache-busted via ?v=<crc32>.

export interface LatestPointer {
  schemaVersion: 1;
  model: string;
  run: string;
  runTime: string;
  manifestPath: string;
  manifestCrc32: string;
}

export function validateLatestPointer(input: unknown, expectedModel?: ForecastModelId): LatestPointer {
  const value = object(input);
  if (value.schemaVersion !== 1) throw new Error("unsupported live pointer schema version");
  const modelInfo = modelForManifestString(value.model);
  if (!modelInfo || value.product !== modelInfo.product) throw new Error("unsupported live pointer product");
  if (expectedModel !== undefined && modelInfo.id !== expectedModel)
    throw new Error("live pointer model does not match the request");
  if (typeof value.run !== "string" || !/^\d{10}$/.test(value.run)) throw new Error("invalid live pointer run id");
  timestamp(value.runTime, "live pointer");
  relativePath(value.manifestPath, "manifest.json", new Set(), "manifest");
  if (typeof value.manifestCrc32 !== "string" || !/^[0-9a-f]{8}$/.test(value.manifestCrc32)) {
    throw new Error("invalid live pointer manifest crc32");
  }
  return value as unknown as LatestPointer;
}
