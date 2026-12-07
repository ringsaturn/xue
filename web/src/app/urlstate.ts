import { FORECAST_VARIABLE_IDS } from "../data/bundleids";
import {
  FORECAST_MODEL_IDS,
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastModelId,
  isBundleVariableId,
  isCaseOnlyModel,
  isObservationModel,
  isServedModel,
  liveModelIds,
  pageModelIds,
  type ResolutionPreference,
  VOLUME_BUNDLE_LEVELS,
} from "../data/manifest";
import { hasModelPage, modelFromParam, modelFromPathname, modelPathname } from "../data/modelpaths";
import { isPressureBundle, type PressureBundleId } from "../data/pressure";
import { variableIds, variableSpec } from "../data/variables";
import type { SectionLine } from "../features/crosssection/types";
import { swipeComparable } from "../features/swipe/swipe";
import { type Accumulation, accumulationParam, parseAccumulation } from "../features/totals/accumulation";
import { gibsLayer } from "../products/gibs/gibs";
import { GLOBE_MIN_ZOOM } from "../render/projection";
import { caseFromPath, splitLocalePath } from "../site/sitepaths";

/** Default model when the URL names none (or names one this app does not
 * serve — a bad link falls back rather than erroring): GFS, else the first
 * dataset the build offers. */
const DEFAULT_MODEL: ForecastModelId = isServedModel("gfs")
  ? "gfs"
  : (FORECAST_MODEL_IDS.find((id) => isServedModel(id) && !isCaseOnlyModel(id)) ?? "gfs");

/** Layer shown when the URL names none, and the one the app falls back to
 * when a dataset does not ship the requested layer. Every live run carries
 * the core tmp2m/prate pair, so this is always available there. */
export const DEFAULT_VARIABLE: ForecastBundleId = "prate";

/** Canonical `type` value for a registered layer (`VariableSpec.urlName`):
 * the surface members have short names of their own, an isobaric field
 * names itself — its level *is* the layer, so there is no separate
 * `?level=` parameter to keep in step with `?type=` — and a bundle this
 * build has never heard of is written out under its own id. */
function canonicalType(id: ForecastBundleId): string {
  return variableSpec(id)?.urlName ?? id;
}

/** Accepted spellings for the registered layers — each one's canonical
 * name, its bundle id and its aliases, from the variable table. Matching
 * is case-insensitive. Built on first use, after the table is. */
let typeAliasTable: Record<string, ForecastBundleId> | null = null;

function typeAliases(): Record<string, ForecastBundleId> {
  if (typeAliasTable) return typeAliasTable;
  typeAliasTable = Object.fromEntries(
    variableIds().flatMap((id) => {
      const spec = variableSpec(id)!;
      return [spec.urlName, id, ...spec.urlAliases].map((alias) => [alias, id] as const);
    }),
  );
  return typeAliasTable;
}

/** The family an isobaric spelling names: the id's own prefix, plus the
 * spellings a chart reader types — `t850`, `z500`, `humidity700`, `q850`,
 * `vapor850` / `vapour850` / `moisture850`, `turbulence250` / `edr250`,
 * `vort500` / `vorticity500`. */
const FAMILY_ALIASES: Record<string, string> = {
  hgt: "hgt",
  z: "hgt",
  tmp: "tmp",
  t: "tmp",
  temp: "tmp",
  rh: "rh",
  humidity: "rh",
  spfh: "spfh",
  q: "spfh",
  wind: "wind",
  qflux: "qflux",
  vapor: "qflux",
  vapour: "qflux",
  moisture: "qflux",
  vvel: "vvel",
  omega: "vvel",
  w: "vvel",
  thetae: "thetae",
  thetase: "thetae",
  epot: "thetae",
  cat: "cat",
  turbulence: "cat",
  edr: "cat",
  relv: "relv",
  vort: "relv",
  vorticity: "relv",
};

/** `<family alias><level>` resolved by rule rather than by an enumerated
 * table: the levels a run publishes are the run's business, not the shell's,
 * so a spelling for one this build has never rendered still resolves to the
 * id the manifest would carry. */
function isobaricType(value: string): ForecastBundleId | null {
  const match = /^([a-z]+)(\d+)$/.exec(value);
  if (!match) return null;
  const family = FAMILY_ALIASES[match[1]!];
  return family === undefined ? null : `${family}${match[2]}`;
}

/** The bundle id a `?type=` / `?lines=` spelling names. An alias resolves to
 * its canonical id; anything else that is a well-formed bundle name passes
 * through unchanged, so a run may publish a layer this build has never heard
 * of and a link to it still opens. The caller falls back to the default when
 * the manifest does not ship what came back. */
function resolveType(value: string): ForecastBundleId | null {
  const lower = value.trim().toLowerCase();
  return typeAliases()[lower] ?? isobaricType(lower) ?? (isBundleVariableId(lower) ? lower : null);
}

/** The datasets `?model=` opens on this build, and those of them with a
 * page at their path (`/<id>`). */
let liveIdSet: ReadonlySet<string> | null = null;
let pathIdSet: ReadonlySet<string> | null = null;

function liveIds(): ReadonlySet<string> {
  liveIdSet ??= new Set(liveModelIds());
  return liveIdSet;
}

export function modelPathIds(): ReadonlySet<string> {
  pathIdSet ??= new Set(pageModelIds());
  return pathIdSet;
}

/** Model requested by a `?model=` spelling, or the default when the URL
 * names none or names one this app does not serve. A dataset with no live
 * feed (`isCaseOnlyModel`) has nothing to open outside a case, so a bare
 * `?model=` naming it falls back too; a case pins its own model. */
export function parseModelFromSearch(search: string): ForecastModelId {
  const model = new URLSearchParams(search).get("model");
  if (model === null) return DEFAULT_MODEL;
  const id = modelFromParam(model);
  return id !== null && liveIds().has(id) ? id : DEFAULT_MODEL;
}

/** Model requested by the page URL: the path's (`/hrrr`, `/ja/hrrr`) first, then
 * `?model=` (a dataset with no page, `NO_PAGE_MODEL_IDS`, lives there), then
 * the default. */
export function parseModelFromLocation(pathname: string, search: string): ForecastModelId {
  return modelFromPathname(splitLocalePath(pathname).path, modelPathIds()) ?? parseModelFromSearch(search);
}

/** The path a live view of `model` is written at within the page's
 * language (`sitepaths.ts::localizedPath` adds the prefix): `/<id>`, except that the
 * home stays `/` while it shows the default — a visitor who lands on `/`
 * and switches nothing keeps the address they typed — and that a dataset
 * with no page is on `/` too, named by `?model=` (`searchForLiveModel`). */
export function livePathname(model: ForecastModelId, currentPathname: string): string {
  if (!hasModelPage(model)) return "/";
  if (model === DEFAULT_MODEL && modelFromPathname(splitLocalePath(currentPathname).path, modelPathIds()) === null)
    return "/";
  return modelPathname(model);
}

/** The given query string of a live view of `model`: `model=<id>` for a
 * dataset with no page, nothing for one whose path names it. */
export function searchForLiveModel(search: string, model: ForecastModelId): string {
  const params = new URLSearchParams(search);
  if (hasModelPage(model)) params.delete("model");
  else params.set("model", model);
  return `?${params.toString()}`;
}

/** The cycle `?run=` pins the live view to (`2026120512`), or null for the
 * live run. Only the shape is checked here: a cycle the bucket no longer
 * keeps opens the live run, which the run picker says (`runpicker.ts`). */
export function parseRunFromSearch(search: string): string | null {
  const run = (new URLSearchParams(search).get("run") ?? "").trim();
  return /^[0-9]{10}$/.test(run) ? run : null;
}

/** The given query string with `run` named, or without it for the live
 * run. */
export function searchWithRun(search: string, run: string | null): string {
  const params = new URLSearchParams(search);
  if (run === null) params.delete("run");
  else params.set("run", run);
  return `?${params.toString()}`;
}

/** The other side of a swipe comparison (`swipeview.ts`): a forecast
 * model's cycle (`?vs=gfs.2026120612`) or its live run (`?vs=ecmwf`). */
export interface CompareTarget {
  model: ForecastModelId;
  run: string | null;
}

/** The comparison `?vs=` names, or null for none: a live dataset this build
 * serves that a comparison can hold (`swipeComparable`: a forecast, or a
 * radar window by the fields the registry says it publishes). A window has
 * no cycle to name, so it is its live run alone. As with `?run=`, only a
 * cycle's shape is checked here. */
export function parseCompareFromSearch(search: string): CompareTarget | null {
  const value = (new URLSearchParams(search).get("vs") ?? "").trim().toLowerCase();
  const match = /^([a-z0-9]+)(?:\.([0-9]{10}))?$/.exec(value);
  if (!match) return null;
  const model = modelFromParam(match[1]!);
  if (model === null || !liveIds().has(model)) return null;
  const info = FORECAST_MODELS[model];
  const bundles = info.coreBundles ?? FORECAST_VARIABLE_IDS;
  if (!swipeComparable({ observation: info.observation === true, mosaic: info.mosaic === true, bundles })) return null;
  if (isObservationModel(model) && match[2] !== undefined) return null;
  return { model, run: match[2] ?? null };
}

/** `?vs=`'s spelling of a comparison. */
export function compareParam(target: CompareTarget): string {
  return target.run === null ? target.model : `${target.model}.${target.run}`;
}

/** The given query string with the comparison named, or without one. */
export function searchWithCompare(search: string, target: CompareTarget | null): string {
  const params = new URLSearchParams(search);
  if (target === null) params.delete("vs");
  else params.set("vs", compareParam(target));
  return `?${params.toString()}`;
}

/** Showcase case requested by the page URL (`/showcase/<id>`,
 * `/ja/showcase/<id>`), or null for the live feed. A build with no case
 * pages (`i18n.ts::LANGUAGE_PATHS`) names the case in the query, read here
 * second. A case pins its own model and run, so
 * `model` is ignored while one is open. */
export function parseCaseFromLocation(pathname: string, search: string): string | null {
  const fromPath = caseFromPath(splitLocalePath(pathname).path);
  if (fromPath !== null) return fromPath;
  const id = new URLSearchParams(search).get("case");
  return id !== null && /^[a-z0-9-]+$/.test(id) ? id : null;
}

/** The precipitation setup (`?type=precipsetup`): the precipitation rate
 * on a stepped key with what makes it — the sea level pressure lines, the
 * particles run by a flow (the 850 hPa vapour flux unless `?flow=` names a
 * wind or another flux surface) and the warm moist inflow and frontal zone
 * the frontend computes (composite.ts). A field of its own, drawn on the
 * rate's session. */
export const SETUP_TYPE = "precipsetup";
/** The bundle the setup is drawn on and timed by. */
export const SETUP_ANCHOR: ForecastBundleId = "prate";
/** What the setup's particles run on when `?flow=` names nothing. */
export const SETUP_DEFAULT_FLOW: ForecastBundleId = "qflux850";
/** Every bundle the setup reads besides its anchor: a run that ships them
 * all offers it. */
export const SETUP_INPUTS: readonly ForecastBundleId[] = ["prmsl", "qflux850", "thetae850"];

/** Whether the link names the setup as its field. */
export function parseSetupFromSearch(search: string): boolean {
  return (new URLSearchParams(search).get("type") ?? "").trim().toLowerCase() === SETUP_TYPE;
}

/** The setup's flow from `?flow=`: a wind or vapour flux bundle id
 * (`wind500`, `qflux700`), or null for the default. Whether the run ships
 * it is the manifest's answer. */
export function parseFlowFromSearch(search: string): ForecastBundleId | null {
  const value = new URLSearchParams(search).get("flow")?.trim().toLowerCase();
  if (value === undefined || !/^(wind|qflux)[0-9]+m?$/.test(value)) return null;
  return value === SETUP_DEFAULT_FLOW ? null : value;
}

/** The lines a setup link draws when it names none. */
export const SETUP_DEFAULT_LINES: PressureBundleId = "prmsl";

/** The given query string carrying the setup: `type=precipsetup`, the flow
 * where it is not the default, and the lines only where they are not the
 * sea level pressure a bare setup link draws (`lines=none` for none). Off,
 * the flow goes. */
export function searchWithSetup(
  search: string,
  setup: boolean,
  flow: ForecastBundleId | null,
  lines: PressureBundleId | null,
): string {
  const params = new URLSearchParams(search);
  if (!setup) {
    params.delete("flow");
    return `?${params.toString()}`;
  }
  params.set("type", SETUP_TYPE);
  if (lines === null) params.set("lines", "none");
  else if (lines === SETUP_DEFAULT_LINES) params.delete("lines");
  if (flow === null || flow === SETUP_DEFAULT_FLOW) params.delete("flow");
  else params.set("flow", flow);
  return `?${params.toString()}`;
}

/** The fire layers the shell derives from published bundles, each a field
 * of its own: `hotspot` (the 3.9 µm contextual test on the geostationary
 * disks), `ffwi` (the Fosberg fire weather index) and `fwalert` (dry air
 * and gusts together). The one on screen stands in for the field; each
 * shows wherever the run ships its inputs. Neither the link nor storage
 * names it: a page opens on the published field. */
export const DERIVED_FIRE_IDS = ["hotspot", "ffwi", "fwalert"] as const;
export type DerivedFireId = (typeof DERIVED_FIRE_IDS)[number];
export type DerivedFireState = Record<DerivedFireId, boolean>;

/** The input a fire field is drawn on and timed by: its session is the
 * view's field, held off screen while the fire field is up. */
export const FIRE_FIELD_ANCHOR: Record<DerivedFireId, ForecastBundleId> = {
  hotspot: "ir039",
  ffwi: "tmp2m",
  fwalert: "tmp2m",
};

/** The fire field a state has on, or null. */
export function fireFieldOf(state: DerivedFireState): DerivedFireId | null {
  return DERIVED_FIRE_IDS.find((id) => state[id]) ?? null;
}

/** The NASA GIBS daily picture drawn under the field (gibs.ts):
 * `?gibs=snpp`, `?gibs=noaa20-fc`, … — a `GIBS_LAYERS` id — or nothing for
 * none, which is the default; `off` and anything unknown read as none.
 * Link only, never stored. */
export function parseGibsFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("gibs");
  if (value === null) return null;
  return gibsLayer(value.trim().toLowerCase())?.id ?? null;
}

/** The given query string carrying the GIBS picture, or none. */
export function searchWithGibs(search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  if (id === null) params.delete("gibs");
  else params.set("gibs", id);
  return `?${params.toString()}`;
}

/** Accepted spellings of an on/off switch in the query string, so a
 * hand-written link works however the viewer spells it. */
const SWITCH_ALIASES: Record<string, boolean> = {
  on: true,
  "1": true,
  true: true,
  yes: true,
  off: false,
  "0": false,
  false: false,
  no: false,
};

/** Whether this session draws the wind particle overlay over the speed field.
 *
 * Three-valued on purpose: `null` means the URL said nothing this app
 * understands — no param, or a spelling that is not one — and the caller then
 * falls back to the viewer's stored choice and finally to the default (on,
 * or off where the system asks for reduced motion). An explicit
 * `?particles=off` in a shared link is what outranks both. */
export function parseParticlesFromSearch(search: string): boolean | null {
  const value = new URLSearchParams(search).get("particles");
  if (value === null) return null;
  return SWITCH_ALIASES[value.trim().toLowerCase()] ?? null;
}

/** Whether the link asks for the precipitation by phase; anything else, or
 * nothing, leaves it off. */
export function parsePhaseFromSearch(search: string): boolean {
  const value = new URLSearchParams(search).get("phase");
  return value !== null && SWITCH_ALIASES[value.trim().toLowerCase()] === true;
}

/** The thickness lines' value in a link: the one pair of surfaces drawn. */
const THICKNESS_PARAM_VALUE = "1000-500";

/** Whether the link asks for the 1000–500 hPa thickness lines
 * (`?thickness=1000-500`); anything else, or nothing, leaves them off. */
export function parseThicknessFromSearch(search: string): boolean {
  return new URLSearchParams(search).get("thickness")?.trim() === THICKNESS_PARAM_VALUE;
}

/** The given query string carrying the thickness lines, written only when on. */
export function searchWithThickness(search: string, thickness: boolean): string {
  const params = new URLSearchParams(search);
  if (thickness) params.set("thickness", THICKNESS_PARAM_VALUE);
  else params.delete("thickness");
  return `?${params.toString()}`;
}

/** The given query string carrying the phase switch, written only when on. */
export function searchWithPhase(search: string, phase: boolean): string {
  const params = new URLSearchParams(search);
  if (phase) params.set("phase", "on");
  else params.delete("phase");
  return `?${params.toString()}`;
}

/** The given query string carrying the particle choice. Only the state the
 * viewer changed is written: a link shared with the overlay off says
 * `particles=off`, and one shared with it on carries nothing, so the
 * everyday URL stays exactly as short as it was. */
export function searchWithParticles(search: string, particles: boolean): string {
  const params = new URLSearchParams(search);
  if (particles) params.delete("particles");
  else params.set("particles", "off");
  return `?${params.toString()}`;
}

/** What the precipitation total is summed over, from `?accum=`: a window
 * (`3h`, `30m`) or a range of UTC valid times (`2026111106-2026111400`), or
 * null for the rate itself — no param, or a spelling that is neither.
 * Whether the dataset offers it is the shell's to decide; one it does not
 * falls back to the rate. */
export function parseAccumulationFromSearch(search: string): Accumulation | null {
  const value = new URLSearchParams(search).get("accum");
  return value === null ? null : parseAccumulation(value);
}

/** The given query string carrying the total's span, or none for the
 * rate. */
export function searchWithAccumulation(search: string, accumulation: Accumulation | null): string {
  const params = new URLSearchParams(search);
  if (accumulation === null) params.delete("accum");
  else params.set("accum", accumulationParam(accumulation));
  return `?${params.toString()}`;
}

/** How the map is drawn: on the flat Web Mercator plane or on the globe,
 * and whether the ground is lifted into 3D relief (with how much vertical
 * exaggeration). Camera-like rather than a choice of layer, so it lives
 * beside the view, not in it — the map itself holds it. */
export interface SceneState {
  globe: boolean;
  /** Vertical exaggeration of the 3D terrain, or null for a flat ground. */
  terrain: number | null;
  /** Whether the relief casts the sun's shadows (shadowlayer.ts). */
  shadow: boolean;
  /** Whether elevation contour lines are drawn over the relief
   * (terraincontours.ts). */
  contours: boolean;
}

/** The exaggeration `?terrain=on` means: enough that a mountain range reads
 * as one from a pitched camera, not so much that a ridge spikes. */
export const DEFAULT_TERRAIN_EXAGGERATION = 1.5;
const MAX_TERRAIN_EXAGGERATION = 10;

/** `?projection=globe` draws the globe (anything else, the plane);
 * `?terrain=on` lifts the ground at the default exaggeration and
 * `?terrain=<number>` at that one, up to ten; `?shadow=on` casts the
 * terrain's shadows; `?contours=on` draws its contour lines. */
export function parseSceneFromSearch(search: string): SceneState {
  const params = new URLSearchParams(search);
  const globe = params.get("projection")?.trim().toLowerCase() === "globe";
  const value = params.get("terrain")?.trim().toLowerCase();
  let terrain: number | null = null;
  if (value !== undefined) {
    const number = Number(value);
    if (value !== "" && Number.isFinite(number) && number > 0) {
      terrain = Math.min(number, MAX_TERRAIN_EXAGGERATION);
    } else if (SWITCH_ALIASES[value] === true) {
      terrain = DEFAULT_TERRAIN_EXAGGERATION;
    }
  }
  const shadow = SWITCH_ALIASES[params.get("shadow")?.trim().toLowerCase() ?? ""] === true;
  const contours = SWITCH_ALIASES[params.get("contours")?.trim().toLowerCase() ?? ""] === true;
  return { globe, terrain, shadow, contours };
}

/** Whether the link said anything about the ground — `?terrain=` present
 * with any value, `off` included. A link that spoke outranks what a
 * showcase case would open with, as a `#map=` camera outranks its framing;
 * `parseSceneFromSearch` cannot tell `off` from silence. */
export function searchNamesTerrain(search: string): boolean {
  return new URLSearchParams(search).has("terrain");
}

/** Whether the link said anything about the volume overlay — `?volume=`
 * present with any value, `off` or an unknown name included. A link that
 * spoke outranks the volume a showcase case opens with, as `?terrain=`
 * outranks its relief; `parseVolumeFromSearch` alone cannot tell `off`
 * from silence. */
export function searchNamesVolume(search: string): boolean {
  return new URLSearchParams(search).has("volume");
}

/** The given query string carrying the scene; the plane, a flat ground, no
 * shadows and no contour lines write nothing. */
export function searchWithScene(search: string, scene: SceneState): string {
  const params = new URLSearchParams(search);
  if (scene.globe) params.set("projection", "globe");
  else params.delete("projection");
  if (scene.terrain === null) params.delete("terrain");
  else if (Math.abs(scene.terrain - DEFAULT_TERRAIN_EXAGGERATION) < 1e-6) params.set("terrain", "on");
  else params.set("terrain", String(Math.round(scene.terrain * 10) / 10));
  if (scene.shadow) params.set("shadow", "on");
  else params.delete("shadow");
  if (scene.contours) params.set("contours", "on");
  else params.delete("contours");
  return `?${params.toString()}`;
}

/** Accepted spellings for a pinned resolution tier. Matching is
 * case-insensitive. */
const RESOLUTION_ALIASES: Record<string, ResolutionPreference> = {
  auto: "auto",
  half: "half",
  low: "half",
  full: "full",
  high: "full",
};

/** Resolution tier this session asks for: `?res=half` pins the smallest
 * reduced rendition the run ships (the "Xue ½" tier, or the "⅛" of a
 * satellite source) however wide the view is, `?res=full` pins the
 * canonical bundle even on a metered connection, and anything else — an
 * unknown value included — leaves the choice to viewport and network.
 *
 * The tier is chosen once per variable session, so this is read at load like
 * the rest of the URL state; changing it means a reload. */
export function parseResolutionFromSearch(search: string): ResolutionPreference {
  const value = new URLSearchParams(search).get("res");
  if (value === null) return "auto";
  return RESOLUTION_ALIASES[value.trim().toLowerCase()] ?? "auto";
}

/** Where a session reads its bundles from: the Zarr v3 store a run
 * publishes (docs/zarr-profile.md), or the `.xue` container beside it. */
export type DataBackend = "xue" | "zarr";

/** The store is the everyday path; the container is what a run published
 * before the store existed, and what `?backend=xue` asks for on one that
 * ships both. */
const DEFAULT_BACKEND: DataBackend = "zarr";

/** `?backend=xue` asks for the container — taken for a bundle whose
 * manifest entry carries one, the store otherwise — and anything else, an
 * unknown value included, is the store. A comparison setting rather than
 * shareable state: read once at load like `?res=`. */
export function parseBackendFromSearch(search: string): DataBackend {
  const value = new URLSearchParams(search).get("backend");
  if (value === null) return DEFAULT_BACKEND;
  return value.trim().toLowerCase() === "xue" ? "xue" : DEFAULT_BACKEND;
}

/** Variable requested by the page URL, or null when the URL names none (or
 * spells one so badly it is not a bundle name at all — a bad link falls back
 * to the default rather than erroring). A well-formed name the alias tables
 * do not know is passed through: whether the run ships it is the manifest's
 * answer, not the URL parser's. */
export function parseVariableFromSearch(search: string): ForecastBundleId | null {
  const params = new URLSearchParams(search);
  const model = params.get("model");
  if (model !== null && modelFromParam(model) === null) return null;
  const type = params.get("type");
  if (type === null) return null;
  return resolveType(type);
}

/** The contour lines drawn over a filled field, from `?lines=`. Any spelling
 * `?type=` accepts for a pressure surface works here too (`lines=pressure`,
 * `lines=hgt500`); a value naming a filled field, or nothing this app knows,
 * reads as no overlay rather than an error. The lines slot is only ever a
 * pressure surface: a filled field cannot be drawn as lines, and two filled
 * fields over each other has no reading. */
export function parseLinesFromSearch(search: string): PressureBundleId | null {
  const value = new URLSearchParams(search).get("lines");
  if (value === null) return null;
  const id = resolveType(value);
  return id !== null && isPressureBundle(id) ? id : null;
}

/** The given query string carrying the lines overlay, or none. Written only
 * when a filled field has lines over it: a view of the lines alone names
 * them in `type`, and a second copy in `lines` would be one parameter
 * contradicting the other the next time either changed. */
export function searchWithLines(search: string, lines: PressureBundleId | null): string {
  const params = new URLSearchParams(search);
  if (lines === null) params.delete("lines");
  else params.set("lines", canonicalType(lines));
  return `?${params.toString()}`;
}

/** The volume drawn over a filled field, from `?volume=`: a volume bundle's
 * id (`cloud3d`), case-insensitive. Anything else — a 2D field, `off`, a
 * name this app does not know — reads as no volume rather than an error;
 * whether the run ships it is the manifest's answer. */
export function parseVolumeFromSearch(search: string): ForecastBundleId | null {
  const value = new URLSearchParams(search).get("volume")?.trim().toLowerCase();
  if (value === undefined) return null;
  return VOLUME_BUNDLE_LEVELS.has(value) ? value : null;
}

/** The given query string carrying the volume overlay, or none. Written only
 * when a volume is drawn over a filled field; a volume that is itself the
 * field is named by `type`. */
export function searchWithVolume(search: string, volume: ForecastBundleId | null): string {
  const params = new URLSearchParams(search);
  if (volume === null) params.delete("volume");
  else params.set("volume", volume);
  return `?${params.toString()}`;
}

/** The largest `?vexag=` honoured. */
const MAX_VERTICAL_EXAGGERATION = 200;

/** How a section's ends are written: hundredths of a degree, about a
 * kilometre. A line is held to them from the moment it is drawn
 * (`sectionLine`), so that what a link opens is what was on screen. */
function sectionDegrees(value: number): number {
  // Not a negative zero, which would be written as one.
  return Math.round(value * 100) / 100 + 0;
}

/** A line as a link can carry it, its longitudes brought into one turn. */
export function sectionLine(line: SectionLine): SectionLine {
  return { a: linkPoint(line.a), b: linkPoint(line.b) };
}

/** The line of the vertical cross-section (`?section=<lat>,<lon>,<lat>,<lon>`,
 * A first), or null where the value is not four coordinates. */
export function parseSectionFromSearch(search: string): SectionLine | null {
  const parts = new URLSearchParams(search).get("section")?.split(",") ?? [];
  if (parts.length !== 4 || !parts.every((part) => /^\s*-?\d+(\.\d+)?\s*$/.test(part))) return null;
  const [latA, lonA, latB, lonB] = parts.map(Number) as [number, number, number, number];
  if (Math.abs(latA) > 90 || Math.abs(latB) > 90 || Math.abs(lonA) > 360 || Math.abs(lonB) > 360) return null;
  return sectionLine({ a: [lonA, latA], b: [lonB, latB] });
}

/** The query string with `section` set to a line, or without it. */
export function searchWithSection(search: string, line: SectionLine | null): string {
  const params = new URLSearchParams(search);
  if (line === null) params.delete("section");
  else params.set("section", [line.a[1], line.a[0], line.b[1], line.b[0]].map((value) => value.toFixed(2)).join(","));
  return `?${params.toString()}`;
}

/** A point as a link can carry it: hundredths of a degree, one turn. */
export function linkPoint([lon, lat]: readonly [number, number]): [number, number] {
  return [sectionDegrees(((((lon + 180) % 360) + 360) % 360) - 180), sectionDegrees(lat)];
}

/** The pinned point (`?point=<lat>,<lon>`), `[lon, lat]`, or null where the
 * value is not two coordinates. */
export function parsePointFromSearch(search: string): [number, number] | null {
  const parts = new URLSearchParams(search).get("point")?.split(",") ?? [];
  if (parts.length !== 2 || !parts.every((part) => /^\s*-?\d+(\.\d+)?\s*$/.test(part))) return null;
  const [lat, lon] = parts.map(Number) as [number, number];
  return Math.abs(lat) > 90 || Math.abs(lon) > 360 ? null : linkPoint([lon, lat]);
}

/** The query string with `point` set to a point, or without it. */
export function searchWithPoint(search: string, point: readonly [number, number] | null): string {
  const params = new URLSearchParams(search);
  if (point === null) params.delete("point");
  else params.set("point", `${point[1].toFixed(2)},${point[0].toFixed(2)}`);
  return `?${params.toString()}`;
}

/** A valid time as a link names one, to the hour: `2026-11-27T18Z`. */
export function formatLinkTime(time: number): string {
  return `${new Date(time).toISOString().slice(0, 13)}Z`;
}

/** The valid time a link names (`?time=`), milliseconds, or null. */
export function parseTimeFromSearch(search: string): number | null {
  const value = new URLSearchParams(search).get("time") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}Z$/.test(value)) return null;
  const time = Date.parse(value.replace("Z", ":00:00Z"));
  // A date that rolls over (02-30) is not the one that was written.
  return Number.isFinite(time) && formatLinkTime(time) === value ? time : null;
}

/** A volume's vertical exaggeration from `?vexag=` — a positive number up
 * to 200, multiplied by the terrain's own while the relief is on — or null
 * for the volume's default (true scale under two degrees of longitude,
 * ten times over a wider one; volume.ts). */
export function parseVerticalExaggerationFromSearch(search: string): number | null {
  const value = new URLSearchParams(search).get("vexag");
  if (value === null || value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= MAX_VERTICAL_EXAGGERATION ? number : null;
}

/** Query string advertising the given variable on a live view, preserving
 * any unrelated params already in `search`. The model is the path's
 * (`livePathname`), or `searchForLiveModel` names it, so a `model` param
 * is dropped here. Returned with the leading "?". */
export function searchForVariable(variableId: ForecastBundleId, search: string): string {
  const params = new URLSearchParams(search);
  params.delete("model");
  params.set("type", canonicalType(variableId));
  return `?${params.toString()}`;
}

/** Query string advertising a variable on a case's page (the case is the
 * path, `sitepaths.ts::casePathname`). The case names its own dataset, so any `model`
 * param is dropped rather than left to contradict it, as is a `case` param
 * the path now says. Returned with the leading "?". */
export function searchForCaseVariable(variableId: ForecastBundleId, search: string): string {
  const params = new URLSearchParams(search);
  params.delete("model");
  params.delete("case");
  params.set("type", canonicalType(variableId));
  return `?${params.toString()}`;
}

/** Where the map is looking, as a shared link carries it. */
interface MapCamera {
  /** [longitude, latitude] of the view's center, in degrees. */
  center: [number, number];
  zoom: number;
}

/** The camera a link carries in its fragment: `#map=<zoom>/<lat>/<lon>`,
 * MapLibre's own named-hash grammar (bearing and pitch may follow; they are
 * not read here). The map itself reads and writes the fragment — this
 * parser exists so the shell knows *whether* the link fixed the view: a
 * camera the sharer chose outranks the framing a dataset would otherwise
 * be opened on. The query string is untouched, so the camera never reaches
 * the canonical URL and a pan never changes which page this is. A fragment
 * that spells no camera, or one off the globe, reads as none. */
export function parseCameraFromHash(hash: string): MapCamera | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("map");
  if (value === null) return null;
  const parts = value.split("/");
  if (parts.length < 3) return null;
  const [zoom, latitude, longitude] = parts.map(Number) as [number, number, number];
  if (!Number.isFinite(zoom) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (Math.abs(latitude) > 90) return null;
  // A globe centred near a pole sits below z0, and MapLibre's poleward drag
  // can carry it a little past the floor (projection.ts, GLOBE_MIN_ZOOM).
  return { center: [longitude, latitude], zoom: Math.max(zoom, GLOBE_MIN_ZOOM) };
}

/** The tropical cyclone marks a link carries. `?tc=<storm id>` focuses one
 * system (an ATCF id or the product's synthetic `x-…` id, followed through
 * the index's crosswalk when the storm has since been numbered);
 * `?tc=off` draws none; no parameter, or one naming nothing this parser
 * recognises, is the default view — every named system, unfocused.
 * `?tcagency=nhc,jtwc` and `?tcmodel=gfs,ecmwf` narrow which forecasts are
 * drawn (absent means all of them); `?tcmembers=on` adds the ensemble
 * members, which are off by default. */
export interface TcUrlState {
  storm: string | null;
  off: boolean;
  agencies: readonly string[] | null;
  models: readonly string[] | null;
  members: boolean;
}

const TC_ID = /^(?:[A-Z]{2}\d{6}|x-[a-z]{2}-\d{10}-\d+)$/;
const TC_KEY = /^[a-z][a-z0-9]*$/;

function keyList(value: string | null): readonly string[] | null {
  if (value === null) return null;
  const keys = value
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => TC_KEY.test(item));
  return keys.length ? [...new Set(keys)] : null;
}

export function parseTcFromSearch(search: string): TcUrlState {
  const params = new URLSearchParams(search);
  const raw = params.get("tc");
  let storm: string | null = null;
  let off = false;
  if (raw !== null) {
    const trimmed = raw.trim();
    // An ATCF id is written upper-case, a synthetic one lower-case; a link
    // typed either way still opens.
    const id = trimmed.toLowerCase().startsWith("x-") ? trimmed.toLowerCase() : trimmed.toUpperCase();
    if (SWITCH_ALIASES[trimmed.toLowerCase()] === false) off = true;
    else if (TC_ID.test(id)) storm = id;
  }
  return {
    storm,
    off,
    agencies: keyList(params.get("tcagency")),
    models: keyList(params.get("tcmodel")),
    members: SWITCH_ALIASES[(params.get("tcmembers") ?? "").trim().toLowerCase()] === true,
  };
}

/** The given query string carrying the marks state. Only what differs
 * from the default is written, so the everyday link stays as it was. */
/** The station marks a link carries: `?stations=snd` for the radiosonde
 * soundings, `?stations=apt` for the airports, `?stations=syn` for the
 * surface stations, `?stations=fire` for the satellite fire detections
 * (`docs/fire.md` — not a station network, but a mark product drawn and
 * switched the same way, so it rides the same parameter), `?stations=aq`
 * for the air-quality stations (`docs/aq.md`), `?stations=alerts` for the
 * weather warnings in force (`docs/alerts.md`, areas rather than points,
 * switched the same way), any of them joined by commas, and
 * `?stations=off` — or no parameter at all — for none. `sounding`,
 * `airport`, `synop`, `surface`, `fires`, `firms`, `airquality`, `pm25`,
 * `alert`, `warnings`, their plurals, `on` and `all` are accepted
 * spellings, so a link typed out by hand still opens.
 *
 * Off is the default because on is not a neutral choice: five thousand
 * airport marks on the default view are a texture over the field, not a
 * reading of it. A viewer who wants them presses the tile, and the press
 * is what the link then carries. */
export interface StationsUrlState {
  soundings: boolean;
  airports: boolean;
  synop: boolean;
  fire: boolean;
  aq: boolean;
  alerts: boolean;
}

const STATIONS_OFF: StationsUrlState = {
  soundings: false,
  airports: false,
  synop: false,
  fire: false,
  aq: false,
  alerts: false,
};

const STATION_ALIASES: Record<string, keyof StationsUrlState> = {
  snd: "soundings",
  sonde: "soundings",
  sounding: "soundings",
  soundings: "soundings",
  apt: "airports",
  metar: "airports",
  airport: "airports",
  airports: "airports",
  syn: "synop",
  synop: "synop",
  surface: "synop",
  amedas: "synop",
  fire: "fire",
  fires: "fire",
  firms: "fire",
  aq: "aq",
  airquality: "aq",
  pm25: "aq",
  alerts: "alerts",
  alert: "alerts",
  warning: "alerts",
  warnings: "alerts",
};

export function parseStationsFromSearch(search: string): StationsUrlState {
  const value = new URLSearchParams(search).get("stations");
  if (value === null) return { ...STATIONS_OFF };
  const state = { ...STATIONS_OFF };
  for (const part of value.split(",")) {
    const name = part.trim().toLowerCase();
    if (name === "on" || name === "all") {
      state.soundings = true;
      state.airports = true;
      state.synop = true;
      state.fire = true;
      state.aq = true;
      state.alerts = true;
      continue;
    }
    const key = STATION_ALIASES[name];
    if (key) state[key] = true;
  }
  return state;
}

/** The given query string carrying the station marks. Nothing is written
 * for the default (neither product), so an ordinary shared link stays as
 * short as it was. */
export function searchWithStations(search: string, state: StationsUrlState): string {
  const params = new URLSearchParams(search);
  const parts: string[] = [];
  if (state.soundings) parts.push("snd");
  if (state.airports) parts.push("apt");
  if (state.synop) parts.push("syn");
  if (state.fire) parts.push("fire");
  if (state.aq) parts.push("aq");
  if (state.alerts) parts.push("alerts");
  if (parts.length) params.set("stations", parts.join(","));
  else params.delete("stations");
  return `?${params.toString()}`;
}

/** The single-site radar a link carries (`docs/nexrad.md`): `?radar=GWX`
 * draws that site, `?radarproduct=n0g` shows its velocity rather than its
 * reflectivity. A named site is drawn alone, the field under it held off
 * screen. No `?radar=` (or `?radar=off`) draws none; `?radar=on` marks the
 * sites over the field without choosing one. A site id is three letters or
 * digits; a malformed one falls back to `on`. */
export interface RadarUrlState {
  on: boolean;
  site: string | null;
  product: "n0b" | "n0g";
}

const RADAR_OFF: RadarUrlState = { on: false, site: null, product: "n0b" };
const RADAR_PRODUCT_ALIASES: Record<string, "n0b" | "n0g"> = {
  n0b: "n0b",
  ref: "n0b",
  reflectivity: "n0b",
  n0g: "n0g",
  vel: "n0g",
  velocity: "n0g",
};

export function parseRadarFromSearch(search: string): RadarUrlState {
  const params = new URLSearchParams(search);
  const value = (params.get("radar") ?? "").trim();
  const product = RADAR_PRODUCT_ALIASES[(params.get("radarproduct") ?? "").trim().toLowerCase()] ?? "n0b";
  if (!value || value.toLowerCase() === "off") return { ...RADAR_OFF, product };
  const site = value.toUpperCase();
  return { on: true, site: /^[A-Z0-9]{3}$/.test(site) ? site : null, product };
}

/** The given query string carrying the radar: nothing when it is off, the
 * product only when it is velocity. */
export function searchWithRadar(search: string, state: RadarUrlState): string {
  const params = new URLSearchParams(search);
  if (!state.on) {
    params.delete("radar");
    params.delete("radarproduct");
  } else {
    params.set("radar", state.site ?? "on");
    if (state.product === "n0g") params.set("radarproduct", "n0g");
    else params.delete("radarproduct");
  }
  return `?${params.toString()}`;
}

export function searchWithTc(search: string, state: TcUrlState): string {
  const params = new URLSearchParams(search);
  if (state.off) params.set("tc", "off");
  else if (state.storm !== null) params.set("tc", state.storm);
  else params.delete("tc");
  if (state.agencies !== null && !state.off) params.set("tcagency", state.agencies.join(","));
  else params.delete("tcagency");
  if (state.models !== null && !state.off) params.set("tcmodel", state.models.join(","));
  else params.delete("tcmodel");
  if (state.members && !state.off) params.set("tcmembers", "on");
  else params.delete("tcmembers");
  return `?${params.toString()}`;
}
