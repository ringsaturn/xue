import { warnFallback } from "../../data/fallbackwarn";
import { fetchImmutable } from "../../data/fetchimmutable";
import {
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastManifest,
  type ForecastModelId,
  isBundleVariableId,
  registerCaseDataset,
  VOLUME_BUNDLE_LEVELS,
  validateManifest,
} from "../../data/manifest";
import { fetchStacJson } from "../../data/stacfetch";
import { casesFromItemCollection, featureId, manifestFromItem } from "../../data/stacitem";
import { gibsLayer } from "../../products/gibs/gibs";
import { latitudeOf, longitudeOf, mercatorX, mercatorY, worldPixels, zoomForSpan } from "../../render/mercator";
import { isKnownZone } from "../../ui/timezone";

/**
 * The historical showcase catalog: a list of past weather events, each one a
 * spatially cropped slice of one archived forecast run.
 *
 * Delivery mirrors the live feed. The list is one mutable document — the
 * list page's index and the viewer's case lookup — `showcase/items.json`
 * (every case's STAC Item, docs/stac.md "The showcase"), else
 * `showcase.json` where that cannot be read; a case is opened from its Item,
 * else from the immutable per-case `manifest.json` its row names under
 * `?v=<crc32>`, exactly like a run manifest behind `latest.json`.
 *
 * A case manifest is an ordinary schema v5 manifest, so the viewer reuses the
 * whole decode and render path; it simply carries a regional grid and only
 * the bundles the event is about (`validateManifest(..., { requireCoreVariables: false })`).
 */

/** Bounding box as [west, south, east, north] in degrees. `east < west`
 * crosses the antimeridian. */
type CaseBounds = [number, number, number, number];

/** The axis readings a case may name (`xuebuild/showcase.py::TIMELINES`). */
const CASE_TIMELINES = ["daily", "yearly"] as const;

type CaseTimeline = (typeof CASE_TIMELINES)[number];

export interface ShowcaseCase {
  id: string;
  /** Human-facing strings, one per UI locale. */
  title: Record<string, string>;
  summary: Record<string, string>;
  modelId: ForecastModelId;
  /** Manifest/pointer `model` string, e.g. "GFS-SFLUX". */
  model: string;
  product: string;
  run: string;
  runTime: string;
  forecastHours: number;
  /** The region the case is framed on (what the map fits to). */
  bbox: CaseBounds;
  /** The region the cropped grid's cell centers actually cover — at least
   * `bbox`, rounded outward to whole cells. */
  dataBbox: CaseBounds;
  grid: { width: number; height: number };
  variables: ForecastBundleId[];
  defaultVariable: ForecastBundleId;
  manifestPath: string;
  manifestCrc32: string;
  byteLength: number;
  /** When the event itself peaked, if the case names one. */
  eventTime?: string;
  /** The IANA zone the case's clock reads in by default (`timezone.ts`),
   * if the case names one; absent, the zone at its box's centre. */
  timeZone?: string;
  /** How the case's axis is read: absent, as a forecast run (leads from
   * its cycle) or an observation window, by its dataset; `daily`, as a
   * record of days — a model's simulated or reanalysed days — read by the
   * UTC date of each frame; `yearly`, as a record of years, one frame a
   * calendar year, on a nominal axis: a frame's year is the UTC year of
   * `runTime` plus the frame's offset in axis units. */
  timeline?: CaseTimeline;
  tags?: string[];
  credit?: string;
  /** The single-site radar overlay the case plays over its axis
   * (`docs/nexrad.md`), when it carries one. */
  radar?: ShowcaseRadar;
  /** The active fire detections the case plays over its axis
   * (`docs/fire.md`), when it carries a round of its own. */
  fire?: ShowcaseFire;
  /** The NASA GIBS daily picture the case can show in place of its field
   * (`gibs.ts`), when it names one. */
  imagery?: ShowcaseImagery;
  /** The case whose `wind10m` this one borrows for its particles and its
   * fire marks' wind arrow, when it ships none of its own. */
  wind?: ShowcaseWind;
  /** The camera the case opens on, when it names one: a mountain is looked
   * at from a side, not fitted from above. Absent, the region is framed. */
  view?: ShowcaseView;
  /** Labelled points of context the case draws over its map (a place, an
   * event), when it names any. */
  markers?: ShowcaseMarker[];
  /** Lines of text timed on the case's clock, shown over the map while the
   * playhead is inside each one's span (`casecaptions.ts`), when it names
   * any. */
  captions?: ShowcaseCaption[];
  /** The river directory the case plays beside its field
   * (`docs/river.md`), when it carries one. */
  river?: ShowcaseRiver;
  /** Lines of context the case draws under its marks — a border, a
   * reserve, the route its story follows (`casecontext.ts`) — when it
   * carries them. */
  context?: ShowcaseContext;
  /** The cases one event is split across, this one among them, in the
   * order the viewer offers them, when it is the lead of such a set
   * (`caseParts`). */
  parts?: ShowcasePart[];
  /** The card's picture, a file of the case's directory named for its bytes
   * (`thumbnail.<crc32>.webp`), when it has one; else the card paints the
   * first frame's poster. */
  thumbnail?: string;
}

const THUMBNAIL_NAME = /^thumbnail\.[0-9a-f]{8}\.webp$/;

/** The case's picture under a data root, or null where it has none. */
export function caseThumbnailUrl(root: string, showcaseCase: ShowcaseCase): string | null {
  if (showcaseCase.thumbnail === undefined) return null;
  return new URL(`${root}showcase/${showcaseCase.id}/${showcaseCase.thumbnail}`, document.baseURI).href;
}

export interface ShowcasePart {
  /** The part's case id, looked up in the same catalog. */
  case: string;
  label: Record<string, string>;
}

export interface ShowcaseWind {
  /** The lending case's id, looked up in the same catalog. */
  case: string;
}

export interface ShowcaseCaption {
  /** The span the caption is shown over, epoch ms: from inclusive, to
   * exclusive. */
  from: number;
  to: number;
  text: Record<string, string>;
}

export interface ShowcaseMarkerSource {
  title: string;
  url: string;
}

export interface ShowcaseMarker {
  id: string;
  kind: "place" | "event";
  lon: number;
  lat: number;
  /** When the event happened, epoch ms, if the marker names it. */
  time?: number;
  label: Record<string, string>;
  note: Record<string, string>;
  sources: ShowcaseMarkerSource[];
}

/** A case's own opening camera (`showcase.json` `view`), applied in place of
 * the fitted framing when nothing in the link fixed the camera. */
export interface ShowcaseView {
  /** [lng, lat]. */
  center: [number, number];
  zoom: number;
  /** Degrees off nadir, up to the map's ceiling; absent means flat. */
  pitch?: number;
  /** Degrees clockwise from north; absent means north up. */
  bearing?: number;
  /** The relief's vertical exaggeration to open with, `false` to open with
   * the ground flat whatever the viewer last had, absent to leave the
   * relief as the link or the viewer had it. */
  terrain?: number | false;
  /** The volume bundle to open drawn over the field (`ViewState.volume`,
   * as `?volume=` sets it), when the case names one this shell knows as a
   * volume. A link that names `volume=` itself outranks it. */
  volume?: ForecastBundleId;
}

export interface ShowcaseRadar {
  /** The window manifest, from the data root, and its `?v=`. */
  windowPath: string;
  crc32: string;
  byteLength: number;
  defaultSite: string;
  defaultProduct: "n0b" | "n0g";
}

export interface ShowcaseFire {
  /** The round's index, from the data root, and its `?v=`. */
  indexPath: string;
  crc32: string;
  byteLength: number;
}

export interface ShowcaseRiver {
  /** The river index, from the data root, and its `?v=`. */
  indexPath: string;
  crc32: string;
  byteLength: number;
  /** The bundle whose palette and codebook colour the reaches by their
   * flow, as the field draws that bundle; absent, they are coloured by
   * their flow against their usual flow. */
  color?: string;
}

export interface ShowcaseContext {
  /** The GeoJSON file, from the data root, and its `?v=`. */
  filePath: string;
  crc32: string;
  byteLength: number;
  /** Who drew the geometry, for the credit line while the case is open. */
  credit: string;
}

export interface ShowcaseImagery {
  /** The GIBS layer (`gibs.ts` id, a `?gibs=` spelling) the case opens on. */
  layer: string;
  /** UTC dates (`2026-10-13`) mapped to the layer whose platform is drawn
   * on that day instead, in the colour on screen (`gibsLayerOnDay`). */
  days?: Record<string, string>;
}

/** A case-relative `…/index.json` path that stays inside the case. */
function caseIndexPath(window: unknown): window is string {
  return (
    typeof window === "string" &&
    window.endsWith("/index.json") &&
    !window.startsWith("/") &&
    !window.split("/").includes("..")
  );
}

/** A case's fire block, or undefined when it has none or carries one this
 * shell cannot read: the case then plays without the detections. */
function fireBlock(input: unknown, id: string): ShowcaseFire | undefined {
  if (input === undefined) return undefined;
  const value = input as Record<string, unknown> | null;
  const ok =
    caseIndexPath(value?.window) &&
    typeof value?.crc32 === "string" &&
    /^[0-9a-f]{8}$/.test(value.crc32) &&
    typeof value?.byteLength === "number";
  if (!ok) {
    console.warn(`showcase: case ${id} carries a fire block this shell cannot read; playing it without`);
    return undefined;
  }
  return {
    indexPath: `showcase/${id}/${value!.window as string}`,
    crc32: value!.crc32 as string,
    byteLength: value!.byteLength as number,
  };
}

/** A case's river block, or undefined when it has none or carries one
 * this shell cannot read: the case then plays its field alone. */
export function riverBlock(input: unknown, id: string): ShowcaseRiver | undefined {
  if (input === undefined) return undefined;
  const value = input as Record<string, unknown> | null;
  const ok =
    caseIndexPath(value?.index) &&
    typeof value?.crc32 === "string" &&
    /^[0-9a-f]{8}$/.test(value.crc32) &&
    typeof value?.byteLength === "number" &&
    Number.isInteger(value.byteLength) &&
    value.byteLength > 0 &&
    (value.color === undefined || (typeof value.color === "string" && /^[a-z0-9][a-z0-9_.-]*$/.test(value.color)));
  if (!ok) {
    console.warn(`showcase: case ${id} carries a river block this shell cannot read; playing it without`);
    return undefined;
  }
  return {
    indexPath: `showcase/${id}/${value!.index as string}`,
    crc32: value!.crc32 as string,
    byteLength: value!.byteLength as number,
    ...(value!.color !== undefined ? { color: value!.color as string } : {}),
  };
}

/** A context file is read whole before anything is drawn; the builder
 * refuses a larger one, so a row naming one is not this shell's to read. */
export const MAX_CONTEXT_BYTES = 4 * 1024 * 1024;

/** A case's context block, or undefined when it has none or carries one
 * this shell cannot read: the case then plays without the lines. */
export function contextBlock(input: unknown, id: string): ShowcaseContext | undefined {
  if (input === undefined) return undefined;
  const value = input as Record<string, unknown> | null;
  const file = value?.file;
  const credit = typeof value?.credit === "string" ? value.credit.trim() : "";
  const ok =
    typeof file === "string" &&
    file.endsWith(".geojson") &&
    !file.startsWith("/") &&
    !file.split("/").includes("..") &&
    credit.length > 0 &&
    credit.length <= 200 &&
    typeof value?.crc32 === "string" &&
    /^[0-9a-f]{8}$/.test(value.crc32) &&
    typeof value?.byteLength === "number" &&
    Number.isInteger(value.byteLength) &&
    value.byteLength > 0 &&
    value.byteLength <= MAX_CONTEXT_BYTES;
  if (!ok) {
    console.warn(`showcase: case ${id} carries a context block this shell cannot read; playing it without`);
    return undefined;
  }
  return {
    filePath: `showcase/${id}/${file}`,
    crc32: value!.crc32 as string,
    byteLength: value!.byteLength as number,
    // One line on the credit line, whatever whitespace the row carries.
    credit: credit.replace(/\s+/g, " "),
  };
}

/** A case's imagery block, or undefined when it has none or names a
 * picture this shell does not know. */
function imageryBlock(input: unknown, id: string): ShowcaseImagery | undefined {
  if (input === undefined) return undefined;
  const layer = (input as Record<string, unknown> | null)?.layer;
  if (typeof layer !== "string" || gibsLayer(layer) === null) {
    console.warn(`showcase: case ${id} carries an imagery block this shell cannot read; playing it without`);
    return undefined;
  }
  const block: ShowcaseImagery = { layer };
  const days = (input as Record<string, unknown>).days;
  if (days !== undefined && days !== null && typeof days === "object" && !Array.isArray(days)) {
    // A day naming a picture this shell does not know keeps the case's own.
    const known = Object.entries(days).filter(
      (entry): entry is [string, string] =>
        /^\d{4}-\d{2}-\d{2}$/.test(entry[0]) && typeof entry[1] === "string" && gibsLayer(entry[1]) !== null,
    );
    if (known.length > 0) block.days = Object.fromEntries(known);
  }
  return block;
}

/** A case's wind block, or undefined when it has none or carries one this
 * shell cannot read: the case then plays with no wind of its own. */
function windBlock(input: unknown, id: string): ShowcaseWind | undefined {
  if (input === undefined) return undefined;
  const lender = (input as Record<string, unknown> | null)?.case;
  if (typeof lender !== "string" || !/^[a-z0-9-]+$/.test(lender) || lender === id) {
    console.warn(`showcase: case ${id} carries a wind block this shell cannot read; playing it without`);
    return undefined;
  }
  return { case: lender };
}

/** Whether a point lies in a case box; `east < west` crosses the
 * antimeridian. */
export function boundsContain([west, south, east, north]: CaseBounds, lon: number, lat: number): boolean {
  if (!(lat >= south && lat <= north)) return false;
  return west <= east ? lon >= west && lon <= east : lon >= west || lon <= east;
}

/** A locale map with at least one usable string, or null. */
function markerText(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const strings: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) if (typeof item === "string" && item.length > 0) strings[key] = item;
  return Object.keys(strings).length > 0 ? strings : null;
}

/** One marker, or null when it is not one this shell can draw. */
function markerEntry(input: unknown, box: CaseBounds): ShowcaseMarker | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  const { id, kind, lon, lat } = value;
  if (typeof id !== "string" || !/^[a-z0-9-]+$/.test(id)) return null;
  if (kind !== "place" && kind !== "event") return null;
  if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (!boundsContain(box, lon, lat)) return null;
  const label = markerText(value.label);
  const note = markerText(value.note);
  if (!label || !note) return null;
  let time: number | undefined;
  if (value.time !== undefined) {
    time = typeof value.time === "string" ? Date.parse(value.time) : Number.NaN;
    if (!Number.isFinite(time)) return null;
  }
  const sources: ShowcaseMarkerSource[] = [];
  if (Array.isArray(value.sources)) {
    for (const source of value.sources as unknown[]) {
      const { title, url } = (source ?? {}) as Record<string, unknown>;
      // A link the card opens: https only, so a row can never hand the page
      // a `javascript:` URL.
      if (
        typeof title === "string" &&
        title.length > 0 &&
        typeof url === "string" &&
        /^https:\/\/[^\s/]+\.\S+$/.test(url)
      ) {
        sources.push({ title, url });
      }
    }
  }
  const marker: ShowcaseMarker = { id, kind, lon, lat, label, note, sources };
  if (time !== undefined) marker.time = time;
  return marker;
}

/** A case's markers, keeping each one this shell can draw: one it cannot
 * (a kind added after it was deployed, a point outside the box) is dropped
 * with a warning, and the rest still draw. */
export function markersBlock(input: unknown, id: string, box: CaseBounds): ShowcaseMarker[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    console.warn(`showcase: case ${id} carries a markers block this shell cannot read; playing it without`);
    return undefined;
  }
  const markers: ShowcaseMarker[] = [];
  const seen = new Set<string>();
  for (const item of input as unknown[]) {
    const marker = markerEntry(item, box);
    if (!marker || seen.has(marker.id)) {
      console.warn(`showcase: case ${id} carries a marker this shell cannot draw; skipping it`);
      continue;
    }
    seen.add(marker.id);
    markers.push(marker);
  }
  return markers.length > 0 ? markers : undefined;
}

/** A case's captions, keeping each one this shell can show, in time order:
 * one it cannot read, or one overlapping the caption ahead of it, is dropped
 * with a warning and the rest still show. */
export function captionsBlock(input: unknown, id: string): ShowcaseCaption[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) {
    console.warn(`showcase: case ${id} carries a captions block this shell cannot read; playing it without`);
    return undefined;
  }
  const captions: ShowcaseCaption[] = [];
  for (const item of input as unknown[]) {
    const { from, to, text } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const start = typeof from === "string" ? Date.parse(from) : Number.NaN;
    const end = typeof to === "string" ? Date.parse(to) : Number.NaN;
    const strings = markerText(text);
    const previous = captions[captions.length - 1];
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      !strings ||
      (previous && start < previous.to)
    ) {
      console.warn(`showcase: case ${id} carries a caption this shell cannot show; skipping it`);
      continue;
    }
    captions.push({ from: start, to: end, text: strings });
  }
  return captions.length > 0 ? captions : undefined;
}

/** A case's parts, or undefined when it has none or carries a block this
 * shell cannot read: the parts then list and play as cases of their own. */
export function partsBlock(input: unknown, id: string): ShowcasePart[] | undefined {
  if (input === undefined) return undefined;
  const parts: ShowcasePart[] = [];
  if (Array.isArray(input)) {
    for (const item of input as unknown[]) {
      const { case: other, label } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
      const strings = markerText(label);
      if (typeof other !== "string" || !/^[a-z0-9-]+$/.test(other) || !strings) break;
      parts.push({ case: other, label: strings });
    }
  }
  const ids = new Set(parts.map((part) => part.case));
  if (parts.length < 2 || parts.length !== (input as unknown[]).length || ids.size !== parts.length || !ids.has(id)) {
    console.warn(`showcase: case ${id} carries a parts block this shell cannot read; listing its parts apart`);
    return undefined;
  }
  return parts;
}

/** The set of parts the case `id` belongs to — its own, or its lead's —
 * keeping only the parts this catalog holds; null when it is in none, or
 * when no other part of its set is here to switch to. */
export function caseParts(cases: readonly ShowcaseCase[], id: string): ShowcasePart[] | null {
  const ids = new Set(cases.map((item) => item.id));
  const lead = cases.find((item) => item.parts?.some((part) => part.case === id));
  const parts = lead?.parts?.filter((part) => ids.has(part.case)) ?? [];
  return parts.length > 1 ? parts : null;
}

/** The cases the showcase lists: every one but a part of another case's
 * set, which its lead stands for. */
export function listedCases(cases: readonly ShowcaseCase[]): ShowcaseCase[] {
  const parts = new Set(
    cases.flatMap((item) => (item.parts ?? []).filter((part) => part.case !== item.id).map((part) => part.case)),
  );
  return cases.filter((item) => !parts.has(item.id));
}

/** A case's radar block, or undefined when it has none or carries one this
 * shell cannot read: the case then plays without the overlay rather than
 * not at all. */
function radarBlock(input: unknown, id: string): ShowcaseRadar | undefined {
  if (input === undefined) return undefined;
  const value = input as Record<string, unknown> | null;
  const window = value?.window;
  const ok =
    caseIndexPath(window) &&
    typeof value?.crc32 === "string" &&
    /^[0-9a-f]{8}$/.test(value.crc32) &&
    typeof value?.byteLength === "number" &&
    typeof value?.defaultSite === "string" &&
    /^[A-Z0-9]{3}$/.test(value.defaultSite) &&
    (value?.defaultProduct === "n0b" || value?.defaultProduct === "n0g");
  if (!ok) {
    console.warn(`showcase: case ${id} carries a radar block this shell cannot read; playing it without`);
    return undefined;
  }
  return {
    windowPath: `showcase/${id}/${window}`,
    crc32: value!.crc32 as string,
    byteLength: value!.byteLength as number,
    defaultSite: value!.defaultSite as string,
    defaultProduct: value!.defaultProduct as "n0b" | "n0g",
  };
}

/** The pitch ceiling the map enforces (main.ts `maxPitch`): a view past it
 * is a typo. The exaggeration ceiling is `?terrain=`'s, and a view past it
 * is clamped as the parameter is: the catalog writer bounds it only below. */
const VIEW_MAX_PITCH = 85;
const VIEW_MAX_TERRAIN = 10;

function finiteIn(value: unknown, low: number, high: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
}

/** A case's view block, or undefined when it has none or carries one this
 * shell cannot read: the case then opens on its fitted region, as a case
 * without a view does, rather than not at all. */
function viewBlock(input: unknown, id: string): ShowcaseView | undefined {
  if (input === undefined) return undefined;
  const value = input as Record<string, unknown> | null;
  const center = value?.center;
  const ok =
    value !== null &&
    typeof value === "object" &&
    Array.isArray(center) &&
    center.length === 2 &&
    finiteIn(center[0], -180, 180) &&
    finiteIn(center[1], -90, 90) &&
    finiteIn(value.zoom, 0, 24) &&
    (value.pitch === undefined || finiteIn(value.pitch, 0, VIEW_MAX_PITCH)) &&
    (value.bearing === undefined || finiteIn(value.bearing, -360, 360)) &&
    (value.terrain === undefined || value.terrain === false || finiteIn(value.terrain, Number.MIN_VALUE, Infinity));
  if (!ok) {
    console.warn(`showcase: case ${id} carries a view block this shell cannot read; framing its region instead`);
    return undefined;
  }
  const view: ShowcaseView = { center: [center[0] as number, center[1] as number], zoom: value.zoom as number };
  if (value.pitch !== undefined) view.pitch = value.pitch as number;
  if (value.bearing !== undefined) view.bearing = value.bearing as number;
  if (value.terrain !== undefined) {
    view.terrain = value.terrain === false ? false : Math.min(value.terrain as number, VIEW_MAX_TERRAIN);
  }
  // A volume this shell does not know as one (a bundle kind published after
  // it was deployed) is dropped without a word: the case opens on its field
  // and the camera it names, as it does for a shell with no volume layer.
  if (typeof value.volume === "string" && VOLUME_BUNDLE_LEVELS.has(value.volume)) {
    view.volume = value.volume;
  }
  return view;
}

interface ShowcaseCatalog {
  schemaVersion: 1;
  generatedAt: string;
  cases: ShowcaseCase[];
}

export const CATALOG_FILENAME = "showcase.json";

/** The case Items as one STAC ItemCollection, each relocated to `showcase/`. */
export const ITEMS_FILENAME = "showcase/items.json";

/** The Item each case listed from `showcase/items.json` was read from, and
 * the URL its hrefs resolve against: what the case is opened from. */
const caseItems = new WeakMap<ShowcaseCase, { item: unknown; itemUrl: string }>();

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("showcase catalog node must be an object");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`showcase case ${label} missing`);
  return value;
}

function localized(value: unknown, label: string): Record<string, string> {
  const strings = object(value);
  // The viewer falls back across locales, so one usable string is enough to
  // render a card; an entry with none is unrenderable.
  const usable = Object.values(strings).filter((item) => typeof item === "string" && item.length > 0);
  if (usable.length === 0) throw new Error(`showcase case ${label} has no text`);
  return strings as Record<string, string>;
}

function bounds(value: unknown, label: string): CaseBounds {
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    value.some((item) => typeof item !== "number" || !Number.isFinite(item))
  ) {
    throw new Error(`showcase case ${label} must be [west, south, east, north]`);
  }
  const [, south, , north] = value as number[];
  if (!(south! < north!)) throw new Error(`showcase case ${label} is not north of its south edge`);
  return value as CaseBounds;
}

function modelIdForManifestString(model: string): ForecastModelId | null {
  for (const info of Object.values(FORECAST_MODELS)) {
    if (info.label === model) return info.id;
  }
  return null;
}

/** One case row, held to the catalog's case rules: a `showcase.json` row, or
 * the row a case Item carries (`caseFromItem`). */
export function validateCase(input: unknown): ShowcaseCase {
  const value = object(input);
  const id = text(value.id, "id");
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("showcase case id must be a slug");
  const model = text(value.model, "model");
  const product = text(value.product, "product");
  const knownModelId = modelIdForManifestString(model);
  if (knownModelId) {
    if (product !== FORECAST_MODELS[knownModelId].product) {
      throw new Error(`showcase case ${id} names an unsupported dataset`);
    }
    // modelId is derived from the manifest strings, so a mismatching
    // shorthand is a broken catalog rather than something to paper over.
    if (value.modelId !== knownModelId) throw new Error(`showcase case ${id} has an inconsistent modelId`);
  } else if (typeof value.modelId !== "string") {
    throw new Error(`showcase case ${id} has an inconsistent modelId`);
  }
  if (typeof value.run !== "string" || !/^\d{10}$/.test(value.run)) {
    throw new Error(`showcase case ${id} has an invalid run id`);
  }
  if (!Number.isFinite(Date.parse(text(value.runTime, "runTime")))) {
    throw new Error(`showcase case ${id} has an invalid runTime`);
  }
  if (typeof value.forecastHours !== "number" || !Number.isInteger(value.forecastHours) || value.forecastHours <= 0) {
    throw new Error(`showcase case ${id} has an invalid forecast range`);
  }
  const manifestPath = text(value.manifestPath, "manifestPath");
  if (
    manifestPath !== `showcase/${id}/manifest.json` ||
    manifestPath.startsWith("/") ||
    manifestPath.split("/").includes("..")
  ) {
    throw new Error(`showcase case ${id} names a manifest outside its own directory`);
  }
  if (typeof value.manifestCrc32 !== "string" || !/^[0-9a-f]{8}$/.test(value.manifestCrc32)) {
    throw new Error(`showcase case ${id} has an invalid manifest crc32`);
  }
  const variables = value.variables;
  // Same structural rule the run manifest is admitted by: a well-formed name
  // this build has never seen is a layer it renders generically, not a
  // catalog it refuses.
  if (
    !Array.isArray(variables) ||
    variables.length === 0 ||
    variables.some((item) => !isBundleVariableId(item)) ||
    new Set(variables as string[]).size !== variables.length
  ) {
    throw new Error(`showcase case ${id} lists malformed variables`);
  }
  const defaultVariable = value.defaultVariable;
  if (!variables.includes(defaultVariable)) {
    throw new Error(`showcase case ${id} defaults to a variable it does not ship`);
  }
  const grid = object(value.grid);
  for (const key of ["width", "height"] as const) {
    if (typeof grid[key] !== "number" || !Number.isInteger(grid[key]) || (grid[key] as number) <= 0) {
      throw new Error(`showcase case ${id} has an invalid grid`);
    }
  }
  const radar = radarBlock(value.radar, id);
  const fire = fireBlock(value.fire, id);
  const imagery = imageryBlock(value.imagery, id);
  const wind = windBlock(value.wind, id);
  const river = riverBlock(value.river, id);
  const context = contextBlock(value.context, id);
  const view = viewBlock(value.view, id);
  if (value.timeline !== undefined && !CASE_TIMELINES.includes(value.timeline as CaseTimeline)) {
    throw new Error(`showcase case ${id} has an unknown timeline`);
  }
  const bbox = bounds(value.bbox, "bbox");
  const dataBbox = bounds(value.dataBbox, "dataBbox");
  const markers = markersBlock(value.markers, id, bbox);
  const captions = captionsBlock(value.captions, id);
  const parts = partsBlock(value.parts, id);
  const title = localized(value.title, "title");
  const summary = localized(value.summary, "summary");
  // A dataset this build has no entry for is admitted from the row itself,
  // last, so a row refused for anything else admits nothing.
  if (!knownModelId) {
    try {
      registerCaseDataset({
        id: value.modelId as string,
        label: model,
        product,
        defaultVariable: defaultVariable as ForecastBundleId,
        variables: variables as ForecastBundleId[],
        dataBbox,
      });
    } catch (error) {
      throw new Error(`showcase case ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const entry: ShowcaseCase = {
    ...(value as unknown as ShowcaseCase),
    title,
    summary,
    bbox,
    dataBbox,
  };
  if (typeof value.timeZone === "string" && isKnownZone(value.timeZone)) entry.timeZone = value.timeZone;
  else {
    if (value.timeZone !== undefined) {
      console.warn(
        `showcase: case ${id} names a time zone this engine does not know; reading it in the zone of its box`,
      );
    }
    delete entry.timeZone;
  }
  if (markers) entry.markers = markers;
  else delete entry.markers;
  if (captions) entry.captions = captions;
  else delete entry.captions;
  if (parts) entry.parts = parts;
  else delete entry.parts;
  if (radar) entry.radar = radar;
  else delete entry.radar;
  if (fire) entry.fire = fire;
  else delete entry.fire;
  if (imagery) entry.imagery = imagery;
  else delete entry.imagery;
  if (wind) entry.wind = wind;
  else delete entry.wind;
  if (river) entry.river = river;
  else delete entry.river;
  if (context) entry.context = context;
  else delete entry.context;
  if (view) entry.view = view;
  else delete entry.view;
  if (typeof value.thumbnail !== "string" || !THUMBNAIL_NAME.test(value.thumbnail)) delete entry.thumbnail;
  return entry;
}

/** The catalog, keeping every case this shell can play. A case it cannot
 * read — a dataset or a case kind added after it was deployed, or a
 * malformed row — is dropped with a warning rather than failing the
 * catalog, so publishing a new kind of case never empties the page of
 * every shell that predates it. Only the catalog's own shape throws. */
export function validateCatalog(input: unknown): ShowcaseCatalog {
  const value = object(input);
  if (value.schemaVersion !== 1) throw new Error("unsupported showcase catalog schema version");
  if (!Array.isArray(value.cases)) throw new Error("showcase catalog has no case list");
  const cases: ShowcaseCase[] = [];
  for (const entry of value.cases) {
    try {
      cases.push(validateCase(entry));
    } catch (error) {
      const id = typeof (entry as { id?: unknown } | null)?.id === "string" ? (entry as { id: string }).id : "?";
      console.warn(`showcase: skipping case ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (new Set(cases.map((item) => item.id)).size !== cases.length) {
    throw new Error("showcase catalog contains duplicate case ids");
  }
  return { schemaVersion: 1, generatedAt: String(value.generatedAt ?? ""), cases };
}

/** The catalog from `showcase/items.json`, with what a fallback needs to
 * stand in for the cases it refused. */
export interface ItemsCatalog extends ShowcaseCatalog {
  /** Every feature's id in the collection's order, null for one without. */
  order: (string | null)[];
  /** The ids of the features refused, null for one without an id. */
  rejected: (string | null)[];
}

/** The catalog from `showcase/items.json` at `url`: each feature's row held
 * to the case rules, a case it refuses dropped with a warning, as
 * `validateCatalog` drops a row, and listed in `rejected`. */
export function catalogFromItems(input: unknown, url: string): ItemsCatalog {
  const cases: ShowcaseCase[] = [];
  const rejected: (string | null)[] = [];
  for (const entry of casesFromItemCollection(input, url, rejected)) {
    try {
      const showcaseCase = validateCase(entry.row);
      caseItems.set(showcaseCase, { item: entry.item, itemUrl: entry.itemUrl });
      cases.push(showcaseCase);
    } catch (error) {
      rejected.push(String(entry.row.id));
      console.warn(
        `showcase: skipping case ${String(entry.row.id)}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
  const order = (input as { features: unknown[] }).features.map(featureId);
  return { schemaVersion: 1, generatedAt: "", cases, order, rejected };
}

/** The Items' cases with each refused one taken from `showcase.json`'s
 * rows, in the collection's order. A refused feature without an id cannot
 * be placed, so then every row the collection does not name follows. */
export function mergeCatalogs(items: ItemsCatalog, rows: ShowcaseCatalog): ShowcaseCatalog {
  const fromItems = new Map(items.cases.map((entry) => [entry.id, entry]));
  const fromRows = new Map(rows.cases.map((entry) => [entry.id, entry]));
  const seen = new Set<string>();
  const cases: ShowcaseCase[] = [];
  const add = (entry: ShowcaseCase | undefined) => {
    if (entry === undefined || seen.has(entry.id)) return;
    seen.add(entry.id);
    cases.push(entry);
  };
  for (const id of items.order) if (id !== null) add(fromItems.get(id) ?? fromRows.get(id));
  if (items.rejected.includes(null)) {
    const named = new Set(items.order);
    for (const entry of rows.cases) if (!named.has(entry.id)) add(entry);
  }
  return { schemaVersion: 1, generatedAt: rows.generatedAt, cases };
}

/** The rows of `showcase.json`. */
async function fetchRows(baseUrl: string): Promise<ShowcaseCatalog> {
  const url = new URL(`${baseUrl}${CATALOG_FILENAME}`, document.baseURI);
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(`showcase catalog request failed (${response.status})`);
  return validateCatalog(await response.json());
}

/** The catalog: `showcase/items.json`, else `showcase.json` where the
 * ItemCollection is missing or not one this shell reads. A case the
 * collection lists but this shell refuses is taken from `showcase.json`,
 * whose row a shell may read where it cannot read the case's Item. */
export async function fetchCatalog(baseUrl: string): Promise<ShowcaseCatalog> {
  const itemsUrl = new URL(`${baseUrl}${ITEMS_FILENAME}`, document.baseURI);
  let items: ItemsCatalog;
  try {
    items = catalogFromItems(await fetchStacJson(itemsUrl), itemsUrl.href);
  } catch (error) {
    warnFallback(itemsUrl.href, error, CATALOG_FILENAME);
    return fetchRows(baseUrl);
  }
  if (items.rejected.length === 0) return items;
  warnFallback(
    itemsUrl.href,
    `refused case ${items.rejected.map((id) => id ?? "?").join(", ")}`,
    `${CATALOG_FILENAME} for those cases`,
  );
  try {
    return mergeCatalogs(items, await fetchRows(baseUrl));
  } catch (error) {
    warnFallback(CATALOG_FILENAME, error, `the cases ${ITEMS_FILENAME} carries`);
    return items;
  }
}

/** The case string for `locale`, falling back rather than rendering an empty
 * card. Cases are authored in zh and en (`xuebuild/showcase.py` requires
 * both) and may carry more, so a reader in one of the other eight UI
 * languages lands on English. Traditional Chinese falls back to simplified
 * first: the two are far closer to each other than either is to English. */
export function localizedText(strings: Record<string, string>, locale: string): string {
  const chain = locale === "zh-Hant" ? [locale, "zh", "en"] : [locale, "en"];
  for (const candidate of chain) {
    const text = strings[candidate];
    if (text) return text;
  }
  return Object.values(strings).find((item) => item.length > 0) ?? "";
}

/** Longitude span of a box, handling the antimeridian. */
/** The point a case's box is centred on, `null` for a box around the
 * whole globe, which has no one place. */
export function boundsCentre(box: CaseBounds): [number, number] | null {
  const width = boundsWidth(box);
  if (width >= 360) return null;
  const [west, south, , north] = box;
  const lon = west + width / 2;
  return [lon > 180 ? lon - 360 : lon, (south + north) / 2];
}

export function boundsWidth([west, , east]: CaseBounds): number {
  const span = (east - west) % 360;
  return span === 0 ? 360 : ((span % 360) + 360) % 360;
}

/** MapLibre `fitBounds` corners for a case. A box crossing the antimeridian
 * is expressed with an east beyond +180 so the fitted view stays contiguous
 * instead of wrapping the long way round. */
export function fitBoundsCorners(box: CaseBounds): [[number, number], [number, number]] {
  const [west, south, , north] = box;
  return [
    [west, south],
    [west + boundsWidth(box), north],
  ];
}

interface LoadedCase {
  case: ShowcaseCase;
  manifest: ForecastManifest;
  /** Absolute manifest URL (with its ?v=); artifact paths resolve against it. */
  manifestUrl: string;
}

/** A case's manifest rebuilt from its Item: the one it was listed from, else
 * `showcase/<case>/item.json`. Throws where the Item cannot be read or names
 * another manifest than the row. */
async function caseManifestFromItem(
  baseUrl: string,
  showcaseCase: ShowcaseCase,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  let held = caseItems.get(showcaseCase);
  if (!held) {
    const url = new URL(`${baseUrl}showcase/${showcaseCase.id}/item.json`, document.baseURI);
    held = { item: await fetchStacJson(url), itemUrl: url.href };
  }
  const rebuilt = manifestFromItem(held.item, held.itemUrl, {
    model: showcaseCase.modelId,
    requireCoreVariables: false,
  });
  // A row and an Item of two publishes of the case would pair one's view
  // with the other's data.
  if (rebuilt.manifestCrc32 !== showcaseCase.manifestCrc32) throw new Error("case item names another manifest");
  return { manifest: rebuilt.manifest, manifestUrl: rebuilt.manifestUrl };
}

/** Load one case's manifest: from its Item, else the manifest its row names.
 * The catalog entry plays the part `latest.json` plays for a live run: it
 * names the immutable manifest and its crc32. */
export async function fetchCaseManifest(baseUrl: string, showcaseCase: ShowcaseCase): Promise<LoadedCase> {
  let loaded: { manifest: ForecastManifest; manifestUrl: string };
  try {
    loaded = await caseManifestFromItem(baseUrl, showcaseCase);
  } catch (error) {
    const url = new URL(showcaseCase.manifestPath, new URL(baseUrl, document.baseURI));
    warnFallback(`the item of case ${showcaseCase.id}`, error, "its manifest");
    url.searchParams.set("v", showcaseCase.manifestCrc32);
    const response = await fetchImmutable(url);
    if (!response.ok) throw new Error(`showcase manifest request failed (${response.status})`);
    const manifest = validateManifest(await response.json(), showcaseCase.modelId, { requireCoreVariables: false });
    loaded = { manifest, manifestUrl: url.href };
  }
  const { manifest, manifestUrl } = loaded;
  for (const variable of showcaseCase.variables) {
    if (!manifest.bundles.some((bundle) => bundle.variable === variable)) {
      throw new Error(`showcase case ${showcaseCase.id} is missing its ${variable} bundle`);
    }
  }
  return { case: showcaseCase, manifest, manifestUrl };
}

/** How much breathing room a case's region keeps around the viewport edge. */
const CASE_VIEW_PADDING = 28;

interface CaseCameraLimits {
  /** Where the case sits, as [lng, lat]. */
  center: [number, number];
  /** Zoom at which the region just fills the padded viewport — the point
   * past which zooming out would only add empty map. */
  minZoom: number;
  /** The region the viewport covers at `minZoom`: what panning is held to.
   * Null for a region around the whole globe, which there is no edge of to
   * hold the camera to: MapLibre pins the centre of a bound wider than the
   * world, so such a case pans freely and only the zoom is held. */
  bounds: [[number, number], [number, number]] | null;
}

/**
 * Camera limits that keep a case's own region on screen: it is the whole
 * dataset, so there is nothing to see outside it and no detail to gain by
 * zooming past it. Both limits depend on the viewport, so a resize recomputes
 * them.
 *
 * Pure geometry, in Mercator world units — no map instance, so it is
 * unit-testable and the caller decides when to apply it.
 */
/** Kilometres per degree of latitude, on the mean sphere. */
const KM_PER_DEGREE = 111.195;

/** A case's region widened to reach every radar's coverage: the union of
 * the case box and, per site, the box around its disc of `rangeKm`. A
 * single-site sweep runs past the mosaic's region (a site near its edge
 * sees hundreds of kilometres out), and the camera held to the region
 * would leave part of the disc out of reach. The longitude half-width is
 * taken at the disc's poleward edge, where a degree is shortest. */
export function radarReachBox(
  box: CaseBounds,
  sites: readonly { lat: number; lon: number }[],
  rangeKm: number,
): CaseBounds {
  let [west, south, east, north] = box;
  const dLat = rangeKm / KM_PER_DEGREE;
  for (const site of sites) {
    const poleward = Math.min(85, Math.abs(site.lat) + dLat);
    const dLon = Math.min(180, dLat / Math.cos((poleward * Math.PI) / 180));
    west = Math.min(west, Math.max(-180, site.lon - dLon));
    east = Math.max(east, Math.min(180, site.lon + dLon));
    south = Math.min(south, Math.max(-85, site.lat - dLat));
    north = Math.max(north, Math.min(85, site.lat + dLat));
  }
  return [west, south, east, north];
}

export function caseCameraLimits(
  box: CaseBounds,
  viewport: { width: number; height: number },
  padding: number = CASE_VIEW_PADDING,
): CaseCameraLimits {
  const [[west, south], [east, north]] = fitBoundsCorners(box);
  const left = mercatorX(west);
  const right = mercatorX(east);
  const top = mercatorY(north);
  const bottom = mercatorY(south);
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;

  // Never demand more room than the viewport has; a padding wider than the
  // canvas would otherwise ask for an infinite zoom-out.
  const usableWidth = Math.max(1, viewport.width - 2 * padding);
  const usableHeight = Math.max(1, viewport.height - 2 * padding);
  // The tighter axis decides the fit, and zoom 0 is the floor: a case wider
  // than the world at zoom 0 simply cannot be zoomed out any further.
  const minZoom = Math.max(
    0,
    Math.min(zoomForSpan(right - left, usableWidth), zoomForSpan(bottom - top, usableHeight)),
  );

  // The world rect actually on screen at that zoom, padding included — the
  // viewport can then pan nowhere at minZoom and only within the region as it
  // zooms in.
  const pixels = worldPixels(minZoom);
  const halfWidth = viewport.width / pixels / 2;
  const halfHeight = viewport.height / pixels / 2;
  const global = east - west >= 359;
  return {
    center: [longitudeOf(centerX), latitudeOf(centerY)],
    minZoom,
    bounds: global
      ? null
      : [
          [longitudeOf(centerX - halfWidth), latitudeOf(Math.min(1, centerY + halfHeight))],
          [longitudeOf(centerX + halfWidth), latitudeOf(Math.max(0, centerY - halfHeight))],
        ],
  };
}
