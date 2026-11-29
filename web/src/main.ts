import "./fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./style.css";

import {
  GeolocateControl,
  LngLat,
  LngLatBounds,
  Map as MaplibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
} from "maplibre-gl";
// maplibre-gl 6 resolves its worker from `import.meta.url`, which points at
// the bundle rather than the package once Vite has processed it. `?worker&url`
// emits a self-contained worker chunk (the dist worker imports a sibling
// module, so a plain `?url` copy would fail on its first import).
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

import { guardContextLoss } from "./glguard";
import {
  applyStaticMessages,
  basemapLang,
  caseHref,
  LANGUAGE_PATHS,
  intlLocale,
  locale,
  onLocaleChange,
  t,
  type MessageKey,
} from "./i18n";
import { createSheet } from "./sheet";
import { mountSettingsSheet } from "./settingssheet";
import { cardPopup } from "./cardpopup";
import { formatBytes, formatRegion } from "./format";
import { dataBaseUrl } from "./site";
import { ViewControl } from "./viewcontrol";
import {
  ForecastLayer,
  MAX_NAMED_CONTOURS,
  type ContourStyle,
  type FramePlanes,
} from "./layer";
import {
  steppedPhaseGradient,
  steppedPhasePalette,
  steppedPrecipitationLegend,
  steppedPrecipitationPalette,
} from "./composite";
import {
  accumulationLegend,
  accumulationPalette,
  accumulationParam,
  accumulationPlan,
  accumulationWindows,
  parseWindow,
  rangeIndices,
  rangePlan,
  RangeSum,
  rateKind,
  windowCode,
  windowFits,
  WindowTotals,
  type Accumulation,
  type RateKind,
  type TermPlane,
} from "./accumulation";
import { GIBS_PLATFORM_GLYPH, GIBS_PLATFORMS, GibsImagery, gibsDate, gibsDays, gibsLayer, gibsLayerFor, gibsLayerOnDay } from "./gibs";
import {
  FORECAST_MODEL_IDS,
  FORECAST_MODELS,
  mosaicMembers,
  fetchLatestPointer,
  adoptColumns,
  borrowBundles,
  fetchManifest,
  fetchPointedManifest,
  fetchRunManifest,
  ManifestRejectedError,
  pointedManifestUrl,
  sameColumns,
  hasBundle,
  isBundleVariableId,
  modelDefaultVariable,
  modelRailCore,
  overlayResolutionPreference,
  parseBundleMetadata,
  pickBundleVariant,
  settleBundleVariant,
  axisUnitSeconds,
  frameOffsets,
  HOUR_SECONDS,
  isNowcastModel,
  isObservationModel,
  isServedModel,
  sameTimeAxis,
  visibleGridShare,
  type BundleMetadata,
  type LinearQuantization,
  type BundleVariable,
  type ForecastBundleId,
  type ForecastManifest,
  type ForecastModelId,
  type KnownBundleId,
  type LatestPointer,
  type LoadedManifest,
  type VariantBudget,
  type ResolutionPreference,
  type VariantDescriptor,
} from "./manifest";
import {
  identityForBundleId,
  registeredBundleId,
  type VariableIdentity,
} from "./identity";
import {
  FAMILIES,
  bundleLevel,
  familyLabel,
  familyLevels,
  familyMembers,
  familyOf,
  familyVariants,
  isobaricCode,
  levelCode,
  levelLabel,
  niceStep,
  offeredMembers,
  rangeLegend,
  scalarLegendRange,
  type IsobaricFamily,
  UNTILED_BUNDLE_IDS,
} from "./levels";
import { buildPalette, buildPhasePalette, encodeLog, hostPaletteCodes, hostPaletteLegend, hostPaletteSampling, legendGradient, logCodebookLegend, phaseLegendGradient } from "./palettes";
import {
  PRESSURE_BUNDLE_IDS,
  contourSmoothingCells,
  isPressureBundle,
  pressureCode,
  pressureLevelForIdentity,
  type PressureBundleId,
} from "./pressure";
import { publishedChartPresets, type ChartPreset } from "./chartpresets";
import { createThicknessLabels } from "./thicknesslabels";
import {
  DEFAULT_FPS,
  defaultFpsForLoop,
  frameDwellScales,
  loopDwellUnits,
  nextFps,
  parseStoredFps,
  type PlaybackFps,
} from "./playback";
import {
  anyGrid,
  DEFAULT_VARIABLE,
  parseBackendFromSearch,
  parseCameraFromHash,
  parseCaseFromLocation,
  DERIVED_FIRE_IDS,
  SETUP_ANCHOR,
  SETUP_DEFAULT_FLOW,
  SETUP_DEFAULT_LINES,
  FIRE_FIELD_ANCHOR,
  type DerivedFireId,
  legacyModelUrl,
  livePathname,
  searchForLiveModel,
  parseModelFromLocation,
  parseResolutionFromSearch,
  parseSceneFromSearch,
  parseVerticalExaggerationFromSearch,
  searchNamesTerrain,
  searchWithScene,
  DEFAULT_TERRAIN_EXAGGERATION,
  type SceneState,
  parseTimeFromSearch,
} from "./urlstate";
import {
  compositionForPrimary,
  compositionPrimary,
  parseView,
  searchForView,
  volumeOverField,
  type ViewComposition,
  type ViewState,
} from "./viewstate";
import {
  FIELD_GROUPS,
  statisticBase,
  statisticMembers,
  variableIds,
  variableSpec,
  type FieldGroup,
  type LegendSwatch,
  type Sampling,
  type StatisticMember,
} from "./variables";
import { statisticNote } from "./statistics";
import { WindParticleLayer } from "./particles";
import { regionShareOfView, type LambertDomain } from "./domain";
import { installEmbedApi, type EmbedHub, type EmbedOpenCase, type EmbedSource } from "./embed";
import { axisCadenceMs, bandContains, mosaicBands, offsetNotLater, primaryMember, type LongitudeBand } from "./mosaic";
import { clipDomain, geoGrid, gridMapFor, type RegularGrid } from "./gridmap";
import type { ProbeVariable } from "./probe";
import { convertFileLegendLabel, convertLegendLabel, displayUnit, formatTemperature, isDifferenceStatistic, onUnitsChange, variableDisplayUnit } from "./units";
import { fetchPoster, isPosterSupported } from "./poster";
import { GLOBE_MIN_ZOOM, globeProjection, isGlobeProjection, PLANE_MIN_ZOOM } from "./projection";
import { cacheKey, createPlaneCache, MEBIBYTE } from "./planecache";
import { createDecodeQueue, DECODE_GRAPH_BUCKET_MS, DECODE_GRAPH_WINDOW_MS, type DecodedFrameMessage } from "./decodequeue";
import { variableKey } from "./sessionkeys";
import {
  buildFrostPlane,
  buildPhaseField,
  FROST_PLANE_VARIABLE,
  phaseAnchors,
  PHASE_FREEZING_RAIN,
  PHASE_ICE_PELLETS,
  PHASE_MIX,
  PHASE_RAIN,
  PHASE_SNOW,
  type PhaseAnchor,
  type PhaseField,
  type PhasePlane,
} from "./precipphase";
import { applyTheme, isDark, onThemeChange } from "./theme";
import { timelinePlan, type TimelinePlan, type TimelineSegment } from "./timeline";
import {
  displayZone,
  formatClockStamp,
  formatCompactStamp,
  formatDayMark as formatDayMarkIn,
  formatMonthMark,
  formatStamp,
  monthKey,
  onDisplayZoneChange,
  setCaseZone,
  zoneAt,
} from "./timezone";
import {
  coversTiles,
  parseTileGeometry,
  sameTileRects,
  viewportTileRects,
  type TileGeometry,
  type TileRect,
} from "./tiles";
import {
  TERRAIN_CAMERA_MAX_ZOOM,
  TERRAIN_MESH_SOURCE,
} from "./terrain";
import { registerTerrainProtocol } from "./terrainprotocol";
import { PeakLabels } from "./peaks";
import { TerrainShadows } from "./shadowlayer";
import { TerrainContours } from "./terraincontours";
import { CoordinateGrid } from "./gridlayer";
import { grid, onMapPrefsChange } from "./mapprefs";
import { modelEyebrowText, modelPageHead } from "./modelpage";
import { applyPageMeta } from "./pagemeta";
import { casePathname, localizedPath } from "./sitepaths";
import {
  boundsCentre,
  caseCameraLimits,
  caseParts,
  radarReachBox,
  fetchCaseManifest,
  fetchCatalog,
  localizedText,
  type ShowcaseCase,
  type ShowcaseMarker,
  type ShowcasePart,
} from "./showcase-catalog";
import { captionText } from "./casecaptions";
import { buildMarkerCard, CaseMarkerLayers, MARKER_GLYPHS } from "./casemarkers";
import { VOLUME_BUNDLE_LEVELS, VolumeLayer, tileRegion } from "./volume";
import { boxBounds, VolumeTool, type LonLat, type VolumeDrag, type VolumeToolKind } from "./volumetool";
import { workbenchUrl, type WorkbenchPlace } from "./workbenchlink";
import { MeasureTool, type MeasureKind } from "./measure";
import type { DecodeChannel, DecodedFrame, PointSession, VariableSession } from "./session";
import {
  artifactUrl,
  compositeField,
  createSessionRegistry,
  sessionCoverage,
  sessionMaxMagnitude,
  sessionOffsetForLead,
  sessionParticlePace,
  StoreRejectedError,
  vectorPalette,
  windVectorField,
  type StreamMessage,
} from "./sessions";
import { createProbePanel } from "./probepanel";
import { createCrossSectionShell } from "./crosssection/shell";
import { escapes } from "./escapestack";
import { createMarks, firstSymbolLayerId } from "./marks";
import { createRelief } from "./relief";
import { createDerived, type DerivedId, storedSetupLayers } from "./derived";
import { createExportSheet, sourceCredit } from "./exportsheet";
import { printMapSheet, type PrintSheetDeps } from "./printmap";
import { basemapLabelsShown, currentBasemapTheme, luminance, TERRAIN_LAYER, hillshadePaint, hillshadeOverFieldsPaint, RELIEF_OVER_FIELDS_LAYER, syncReliefLayers, COASTLINE_LAYER, RIVER_LAYER, FORECAST_ANCHOR_LAYER, FIELD_ANCHOR_LAYER, buildBasemapStyle, applyBasemapStyleDiff, type PaintName, type PaintValue, type BasemapStyle } from "./basemap";
import { createStats } from "./stats";
import { createOverlays } from "./overlays";
import { createContourLabels } from "./contourlabels";
import { genericRailGlyph, genericRailTileIds } from "./railtiles";

// Rewrite the static shell into the detected locale and appearance before
// anything renders.
applyStaticMessages();
applyTheme();


/** Playback pacing (the ladder and the per-frame dwell live in playback.ts).
 * The rate is user-adjustable from the transport's speed button because a
 * dataset's loop length varies by two orders of magnitude: a 240-hour run is
 * 161 frames, a showcase case can be a couple of dozen. */
let playbackFps: PlaybackFps = DEFAULT_FPS;
/** Wall-clock time one shortest-step frame holds. */
let frameIntervalMs = 1000 / playbackFps;
/** The hold in force for the frame on screen — the interval scaled by that
 * frame's own forecast step. The blend sweep divides by it, so it is tracked
 * rather than recomputed. */
let currentHoldMs = frameIntervalMs;
/** Set once the viewer picks a speed: from then on their choice outranks the
 * per-dataset default, here and on later visits. */
let playbackFpsChosen = false;
const PLAYBACK_FPS_KEY = "xue-playback-fps";
const MP4_SIZE_KEY = "xue-mp4-size";
const EXPORT_FORMAT_KEY = "xue-export-format";
const EXPORT_FPS_KEY = "xue-export-fps";
/** Pre-manifest placeholder frame count: the GFS 240-hour axis
 * (121 hourly frames, then 40 three-hourly). */
const FRAME_COUNT = 161;
/** How often the live pointer is re-checked for a new run: a forecast
 * cycle lands every hour at most, an observation window is rebuilt every
 * five minutes, and the pointer is a 200-byte no-cache object, so the
 * observation feed is polled more often than the forecasts (the storm
 * product keeps the forecasts' cadence). */
const LATEST_POLL_MS = 5 * 60_000;
const OBSERVATION_POLL_MS = 2 * 60_000;
function latestPollMs(): number {
  return isObservationModel(selectedModelId) ? OBSERVATION_POLL_MS : LATEST_POLL_MS;
}

/** True on connections where downloads should be frugal (Save-Data or 2G). */
function constrainedConnection(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!connection) return false;
  return connection.saveData === true || /(^|-)2g$/.test(connection.effectiveType ?? "");
}

/** Connections where the smallest resolution tier should win outright —
 * one notch wider than constrainedConnection(), since 3G can render the app
 * fine but should not pay for full-resolution bundles. */
function slowConnection(): boolean {
  const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!connection) return false;
  return connection.saveData === true || /(^|-)[23]g$/.test(connection.effectiveType ?? "");
}

/** Horizontal grid samples the current view can actually display across
 * the whole world — its CSS pixel width at the current zoom times
 * devicePixelRatio (capped: beyond 2x extra grid columns are invisible). A
 * global 0.25 degree grid is 1440 columns over 360 degrees, so this is
 * directly comparable to a global variant's width; a regional grid's
 * columns cover only its own span, which `pickBundleVariant` scales the
 * need by (`bundleLongitudeSpan`). */
function neededGridWidth(): number {
  const worldCssWidth = 512 * 2 ** map.getZoom();
  return worldCssWidth * Math.min(2, window.devicePixelRatio || 1);
}

/** A bundle's grid as a poster's metadata describes it — the same grid at
 * a coarser step, and in the manifest before any bundle byte is — or null
 * when there is no poster to read (or an unreadable one). Given the run's
 * bundles, a bundle without a poster of its own (a vector, a composite,
 * the pressure family) reads a sibling's: every bundle of a run is cut on
 * the run's one grid, so the extent is the same wherever it is read. */
function posterGrid(
  descriptor: ForecastManifest["bundles"][number],
  siblings: readonly ForecastManifest["bundles"][number][] = [],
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
function bundleLongitudeSpan(descriptor: ForecastManifest["bundles"][number]): number {
  const grid = posterGrid(descriptor);
  if (!grid) return 360;
  return Math.min(360, grid.width * gridMapFor(grid).nominalStepDegrees());
}

/** True on a device that reports four gigabytes of memory or less. Only
 * Chromium exposes the figure; a browser that keeps it to itself is taken
 * for a roomy one, as it always has been. */
function lowMemoryDevice(): boolean {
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
function planeCellBudget(): number {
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
const VOLUME_PLANE_EQUIVALENT = 5;
const VOLUME_SHARE_FLOOR = 0.25;

function volumeBudget(
  bundleId: string,
  budget: VariantBudget | undefined,
  grid?: ReturnType<typeof geoGrid>,
): VariantBudget | undefined {
  const levels = VOLUME_BUNDLE_LEVELS.get(bundleId);
  if (!budget || levels === undefined) return budget;
  const cells = (budget.cells * VOLUME_PLANE_EQUIVALENT) / levels;
  // A close-up decodes the box's tiles alone, so the box is the share, with
  // no floor: that is what lets it take the full grid.
  if (grid && volumeFocus) return { ...budget, cells, visibleShare: visibleGridShare(grid, volumeFocus) };
  // A volume ships no poster to weigh the view against; once it is open,
  // its own grid is the extent.
  let share = budget.visibleShare;
  if (grid) {
    const bounds = map.getBounds();
    share = visibleGridShare(grid, {
      west: bounds.getWest(),
      east: bounds.getEast(),
      south: bounds.getSouth(),
      north: bounds.getNorth(),
    });
  }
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
function bundleVariantBudget(
  descriptor: ForecastManifest["bundles"][number],
  siblings: readonly ForecastManifest["bundles"][number][],
): VariantBudget | undefined {
  const grid = posterGrid(descriptor, siblings);
  const widest = (descriptor.variants ?? []).reduce<{ width: number; height: number } | null>(
    (best, variant) => (best && best.width >= variant.width ? best : variant),
    null,
  );
  const decimated = grid ?? widest;
  if (!decimated) return undefined;
  const fullGrid = { width: decimated.width * 2, height: decimated.height * 2 };
  let visibleShare = 1;
  if (grid) {
    const bounds = map.getBounds();
    visibleShare = visibleGridShare(grid, {
      west: bounds.getWest(),
      east: bounds.getEast(),
      south: bounds.getSouth(),
      north: bounds.getNorth(),
    });
  }
  return { cells: planeCellBudget(), fullGrid, visibleShare };
}

/** A geostationary mosaic's budget: the disks share one rung
 * (`applyMosaicMembers`) and one plane's cell budget between them, so the
 * share weighed is the sum of every member's share of its own grid. Zoomed
 * out to the world all of them are in view and the rung is the one whose
 * disks together fit the budget a lone disk had; zoomed in on one disk the
 * others drop out of the sum and the rung climbs. Outside a mosaic, the
 * budget as given. */
function mosaicBudget(variableId: ForecastBundleId, budget: VariantBudget | undefined): VariantBudget | undefined {
  if (!mosaic || !budget) return budget;
  const bounds = map.getBounds();
  const view = { west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() };
  let share = 0;
  for (const member of mosaic.members) {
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
function zarrPayloadBudgetBytes(): number {
  if (constrainedConnection()) return 64 * MEBIBYTE;
  return (lowMemoryDevice() ? 96 : 192) * MEBIBYTE;
}


/** The precipitation total on screen (`?accum=`, accumulation.ts): a
 * window ending at the playhead or a fixed range of frames, the seconds it
 * spans, how the session's frames are weighted, and how many frames it
 * keeps resident — or null while the primary is drawn as it is (another
 * field, a fire field over it, a window this dataset does not offer, a
 * range off this axis). */
interface TotalOn {
  /** The window's seconds; null for a range. */
  window: number | null;
  /** The range's first and last frames; null for a window. */
  range: { from: number; to: number } | null;
  span: number;
  kind: RateKind;
  frames: number;
}

/** Frames of a range decoded ahead of the one being summed. A range keeps
 * nothing resident (`RangeSum` adds each frame as it lands), so this only
 * sizes the pipeline and the cache room for frames still to be added. */
const RANGE_PIPELINE = 4;

function accumulationOn(session: VariableSession | null = activeSession): TotalOn | null {
  const accumulation = view.accumulation;
  if (accumulation === null || !session || session !== activeSession || fireField() !== null || setupOn()) return null;
  const offered = offeredWindows(session);
  if (!offered) return null;
  if (accumulation.type === "range") {
    const leads = frameLeads();
    const base = metadata ? Date.parse(metadata.runTime) : 0;
    const range = rangeIndices(leads.map((lead) => base + lead * 1000), accumulation);
    if (!range) return null;
    return { window: null, range, span: leads[range.to]! - leads[range.from]!, kind: offered.kind, frames: RANGE_PIPELINE };
  }
  const window = accumulation.seconds;
  const frames = offered.frames(window);
  return frames !== null ? { window, range: null, span: window, kind: offered.kind, frames } : null;
}

/** The windows the primary session offers a total over, each with the
 * frames it reads, or null for a field no total is made of. A window
 * whose frames would not fit in the plane cache beside the playback's own
 * is not offered: gathering it would evict its own planes forever. */
function offeredWindows(
  session: VariableSession,
): { kind: RateKind; windows: Map<number, number>; frames: (window: number) => number | null } | null {
  if (session.chartId !== "prate" || session.vector || session.composite || session.volume) return null;
  const kind = rateKind(session.variable);
  if (kind === null) return null;
  const leads = frameLeads();
  let step = Infinity;
  for (let index = 1; index < leads.length; index += 1) step = Math.min(step, leads[index]! - leads[index - 1]!);
  const grid = session.metadata.grid;
  const frameBytes = grid.width * grid.height;
  // Any window, a preset or one typed in, on the same terms.
  const frames = (window: number): number | null => {
    if (!windowFits(leads, kind, window)) return null;
    const count = Math.ceil(window / step) + 1;
    return (count + 4) * frameBytes <= planeCache.capBytes() ? count : null;
  };
  const windows = new Map<number, number>();
  for (const window of accumulationWindows(leads, kind, showingObservations())) {
    const count = frames(window);
    if (count !== null) windows.set(window, count);
  }
  return { kind, windows, frames };
}

/** Frames the total on screen keeps resident behind the playhead. */
function totalFrames(): number {
  return accumulationOn()?.frames ?? 0;
}

/** Every frame's lead seconds on the primary axis, kept per axis. */
let frameLeadsMemo: { metadata: BundleMetadata; leads: number[] } | null = null;
function frameLeads(): number[] {
  if (!metadata) return [];
  if (frameLeadsMemo?.metadata === metadata) return frameLeadsMemo.leads;
  const leads: number[] = [];
  for (let index = 0; index < frameCount(); index += 1) leads.push(frameLeadSeconds(index));
  frameLeadsMemo = { metadata, leads };
  return leads;
}

/** One frame of a total's window as the plane cache files it. */
interface WindowTerm {
  key: string;
  hour: number;
  hours: number;
}

function totalTerms(session: VariableSession, index: number, on: TotalOn): WindowTerm[] {
  const leads = frameLeads();
  const plan = on.range
    ? rangePlan(leads, on.range.from, on.range.to, on.kind)
    : accumulationPlan(leads, index, on.span, on.kind);
  return plan.terms.map((term) => {
    const hour = frameOffset(term.index);
    return { key: cacheKey(session, session.variable, hour), hour, hours: term.hours };
  });
}

/** The running sums of each rate session that has drawn a total. */
const windowTotals = new WeakMap<VariableSession, WindowTotals>();

/** The running sums of each rate session that has drawn a range. */
const rangeSums = new WeakMap<VariableSession, RangeSum>();

/** The range frames whose landing the range on screen waits on. */
let rangeWanted = new Set<string>();

/** What a range's sum is of: the run, the frames, and the tiles its planes
 * were decoded for. */
function rangeIdentity(session: VariableSession, range: { from: number; to: number }): string {
  return `${session.metadata.runTime}|${range.from}-${range.to}|${JSON.stringify(session.viewTiles)}`;
}

/** The total plane for frame `index`, or null while a plane of its window
 * is not decoded for the view (or a range is not summed yet). */
function totalPlane(session: VariableSession, index: number, on: TotalOn): Uint8Array | null {
  if (on.range) {
    const sum = rangeSums.get(session);
    if (!sum || sum.identity !== rangeIdentity(session, on.range)) return null;
    return totalTerms(session, index, on).every((term) => sum.has(term.key)) ? sum.plane() : null;
  }
  const planes: TermPlane[] = [];
  for (const term of totalTerms(session, index, on)) {
    const frame = cachedFrame(term.key, session);
    if (!frame) return null;
    planes.push({ key: term.key, plane: frame.plane, hours: term.hours });
  }
  let totals = windowTotals.get(session);
  if (!totals) {
    totals = new WindowTotals(session.variable);
    windowTotals.set(session, totals);
  }
  const grid = session.metadata.grid;
  return totals.plane(String(index), planes, grid.width * grid.height);
}

/** Whether the primary layer's palette is the totals' key rather than the
 * field's own: swapped with the plane it colours, so a rate plane is never
 * drawn in the totals' colours, or a total in the rate's, while the other
 * is still decoding. */
let paletteTotals = false;

function syncPrimaryPalette(slot: RasterSlot, session: VariableSession, totals: boolean): void {
  if (paletteTotals === totals) return;
  paletteTotals = totals;
  slot.layer.setPalette(totals ? accumulationPalette() : scalarPalette(session));
}

/** The cache keys of the total on screen, kept from eviction like the
 * planes a frame shows. */
let totalShownKeys: string[] = [];

/** Per-variable UI copy; the `code` is prefixed with the active model's label
 * ("GFS / TMP 2M", "ECMWF / TMP 2M"). A registered field's is read off the
 * variable table (`variableUi`); an unknown field's off its own metadata. */
interface VariableUi {
  code: string;
  title: readonly string[];
  bufferTitle: string;
  label: string;
  legend: readonly string[];
  /** Whether the ticks read in the file's own unit (a codebook's or a host
   * palette's) rather than the chart's hand-written one, which writes a
   * kelvin field in °C. */
  legendInFileUnit: boolean;
  /** A swatch key in place of the bar, for a picture (the Dust RGB). */
  legendKey: readonly LegendSwatch[] | null;
}

function applyBasemapTheme(): void {
  const theme = currentBasemapTheme();
  // Everything drawn over the data — the title, the color scale's numbers,
  // the credits, and the basemap's own place labels and boundaries — takes
  // its ink from the ground it sits on rather than from the theme. Since the
  // light theme went white every one of its grounds is light and this is
  // constant there, but the dark theme still has grounds of its own and one
  // rule covering both is what keeps the two from drifting.
  const darkGround = luminance(theme.ocean) < 0.5;
  document.body.dataset.ground = darkGround ? "dark" : "light";
  if (map.getLayer("background"))
    map.setPaintProperty("background", "background-color", theme.background ?? theme.ocean);
  if (map.getLayer("water")) map.setPaintProperty("water", "fill-color", theme.ocean);
  if (map.getLayer("earth")) map.setPaintProperty("earth", "fill-color", theme.land);
  if (map.getLayer(TERRAIN_LAYER)) {
    for (const [name, value] of Object.entries(hillshadePaint(darkGround))) {
      map.setPaintProperty(TERRAIN_LAYER, name as PaintName, value as PaintValue);
    }
  }
  if (map.getLayer(RELIEF_OVER_FIELDS_LAYER)) {
    for (const [name, value] of Object.entries(hillshadeOverFieldsPaint(darkGround))) {
      map.setPaintProperty(RELIEF_OVER_FIELDS_LAYER, name as PaintName, value as PaintValue);
    }
  }
  terrainShadows?.setDarkGround(darkGround);
  applyBasemapInk(darkGround);
  marksControl.tcLayers?.setInk(darkGround);
  marksControl.stationLayers?.setInk(darkGround);
  marksControl.fireLayers?.setInk(darkGround);
  marksControl.alertLayers?.setInk(darkGround);
  caseMarkers?.setInk(darkGround);
  overlaysControl.caseContext?.setInk(darkGround);
  overlaysControl.riverCase?.setInk(darkGround);
  measureTool?.setInk(darkGround);
  crossSection.setInk(darkGround);
  if (overlaysControl.radarOverlay) {
    const style = getComputedStyle(document.body);
    overlaysControl.radarOverlay.setInk(style.getPropertyValue("--text").trim(), style.getPropertyValue("--bg").trim());
  }
}

/** Repaint the basemap's labels and boundaries for the current ground.
 *
 * A session switches layers under those labels, and the ground changes with
 * the layer while the flavor's own text colors do not, so the two colors
 * that have to stay legible are set here instead of coming from the flavor
 * (and set again after `syncBasemapStyle` has repainted the flavor). */
function applyBasemapInk(darkGround: boolean): void {
  // The style's layers exist once it has loaded; `isStyleLoaded()` would also
  // wait out every tile in flight and skip the repaint after a pan.
  if (!mapStyleReady) return;
  const ink = darkGround ? "#eef1f4" : "#3a3730";
  const halo = darkGround ? "rgba(0, 0, 0, 0.75)" : "rgba(243, 239, 230, 0.92)";
  const border = darkGround ? "rgba(255, 255, 255, 0.32)" : "rgba(27, 26, 23, 0.3)";
  // The coast reads darker than a border, the way it does on a chart.
  const coast = darkGround ? "rgba(255, 255, 255, 0.55)" : "rgba(27, 26, 23, 0.6)";
  // A saturated blue, not the coast's neutral ink: on the dark theme the
  // brightest fields sit under it, and only the hue still parts it from them.
  const river = darkGround ? "rgba(60, 165, 250, 0.9)" : "rgba(40, 110, 170, 0.6)";
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.type === "symbol") {
      map.setPaintProperty(layer.id, "text-color", ink);
      map.setPaintProperty(layer.id, "text-halo-color", halo);
    } else if (layer.id === "boundaries" || layer.id === "boundaries_country") {
      map.setPaintProperty(layer.id, "line-color", border);
    } else if (layer.id === COASTLINE_LAYER) {
      map.setPaintProperty(layer.id, "line-color", coast);
    } else if (layer.id === RIVER_LAYER) {
      map.setPaintProperty(layer.id, "line-color", river);
    }
  }
  applyLabelInk();
  thicknessLabels.applyInk();
  terrainContours?.setInk(darkGround);
  coordinateGrid?.setInk(darkGround);
}

/** The relief's cast shadows (`shadowlayer.ts`), built once the style has
 * loaded, since their layer goes in directly above the hillshade. */
let terrainShadows: TerrainShadows | null = null;
/** The relief's contour lines (`terraincontours.ts`), likewise. */
let terrainContours: TerrainContours | null = null;

/** The MGRS grid and the parallels and meridians (`gridlayer.ts`), built
 * once the style has loaded, since they go in under its first label. */
let coordinateGrid: CoordinateGrid | null = null;

/** The shell's decorative instrument grid (`.atmosphere`) is fixed to the
 * screen; under a coordinate grid it reads as one more set of lines that
 * do not move with the map, so it steps aside while either grid is on. */
function syncInstrumentGrid(): void {
  document.body.toggleAttribute("data-coordinate-grid", anyGrid(grid));
}
syncInstrumentGrid();
onMapPrefsChange(syncInstrumentGrid);

function startCoordinateGrid(): void {
  const mapBox = () => map.getContainer().getBoundingClientRect();
  // The edge numbers sit clear of the controls laid over the map's edges.
  const clearOf = (selector: string) => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    return box && box.width > 0 && box.height > 0 ? box : null;
  };
  coordinateGrid = new CoordinateGrid({
    map,
    darkGround: () => document.body.dataset.ground === "dark",
    edgeInsets: () => {
      const outer = mapBox();
      const title = clearOf(".title-block");
      const actions = clearOf(".top-actions");
      const capsule = clearOf(".timeline-panel");
      const rail = clearOf(".variable-rail");
      const key = clearOf(".legend");
      return {
        top: Math.max(12, (title?.bottom ?? 0) - outer.top + 6, (actions?.bottom ?? 0) - outer.top + 6),
        right: Math.max(12, rail ? outer.right - rail.left + 6 : 0),
        bottom: Math.max(12, capsule ? outer.bottom - capsule.top + 6 : 0),
        left: Math.max(12, key ? key.right - outer.left + 6 : 0),
      };
    },
  });
  coordinateGrid.setState(grid);
  onMapPrefsChange(() => coordinateGrid?.setState(grid));
}

function startTerrainContours(): void {
  const contours = new TerrainContours({
    map,
    anchorLayer: FORECAST_ANCHOR_LAYER,
    darkGround: () => document.body.dataset.ground === "dark",
    onChange: () => {
      viewControl.setContours(terrainContours?.enabled ?? false);
      syncUrl();
    },
  });
  terrainContours = contours;
  contours.setEnabled(urlScene.contours);
  viewControl.setContours(contours.enabled);
}

function startTerrainShadows(): void {
  const shadows = new TerrainShadows({
    map,
    hillshadeLayer: TERRAIN_LAYER,
    litLayers: [RELIEF_OVER_FIELDS_LAYER],
    darkGround: () => document.body.dataset.ground === "dark",
    onChange: syncUrl,
  });
  terrainShadows = shadows;
  syncShadowTime();
  shadows.setEnabled(urlScene.shadow);
}

/** The instant the sun is placed at: the playhead's valid time, or now
 * before a run has loaded. */
function syncShadowTime(index: number | null = activeFrameIndex ?? requestedFrameIndex): void {
  if (!terrainShadows) return;
  terrainShadows.setTime(metadata && index !== null ? frameValidTime(index) : Date.now(), playing);
}

setWorkerUrl(maplibreWorkerUrl);

/** The basemap style the map currently carries, as built — what
 * `syncBasemapStyle` diffs the next build against. */
let appliedBasemapStyle: BasemapStyle = buildBasemapStyle();

/** The camera the link fixed, if it did (`#map=<zoom>/<lat>/<lon>`). The
 * map reads and writes the fragment itself (`hash` below): this is read
 * once, before anything moves the camera, and says whether the dataset's
 * own framing yields to the sharer's view. */
const urlCamera = parseCameraFromHash(window.location.hash);

/** One zoom ceiling for every view: as deep as the relief draws, one past
 * the basemap's z15. Past a grid's own resolution a field is only
 * magnified, as any raster is; how far to look is the viewer's call. */
const MAX_ZOOM = TERRAIN_CAMERA_MAX_ZOOM;

/** The scene a link opened with: plane or globe, flat ground or relief.
 * The map holds it from here on (its own controls toggle both), and the
 * address bar reads it back off the map (`currentScene`). */
const urlScene = parseSceneFromSearch(window.location.search);
/** Whether the link fixed the ground (`?terrain=`, on or off): a case's own
 * relief then yields to it, as its framing yields to `#map=`. */
const urlNamesTerrain = searchNamesTerrain(window.location.search);

registerTerrainProtocol();

const map = new MaplibreMap({
  container: "map",
  // MapLibre drops a fragment deeper than the ceiling and opens on the
  // default view; this opens such a link on its own place instead.
  center: urlCamera?.center ?? [128, 28],
  zoom: urlCamera ? Math.min(urlCamera.zoom, MAX_ZOOM) : 1.65,
  minZoom: PLANE_MIN_ZOOM,
  maxZoom: MAX_ZOOM,
  // The view lives in the fragment, `#map=<zoom>/<lat>/<lon>`, kept
  // current on every move — so a copied address reproduces the view, and
  // the query string, which is what names the page, never changes on a pan.
  hash: "map",
  attributionControl: false,
  style: appliedBasemapStyle,
  // Steep enough to look along a valley once the ground is in 3D relief.
  maxPitch: 85,
});
map.addControl(new NavigationControl({ showCompass: false }), "top-right");

// One press flies to where the reader is and marks it; no tracking, so
// the map stays where they then pan it. Zoom 8 is a city and its weather,
// not a street.
const locateControl = new GeolocateControl({
  fitBoundsOptions: { maxZoom: 8 },
  positionOptions: { maximumAge: 600_000, timeout: 15_000 },
});
map.addControl(locateControl, "top-right");
locateControl._container.classList.add("locate-control");

/** MapLibre names the button from the map's UI strings, at setup and again
 * when the position fails, so the strings follow the page's language and
 * the button is renamed in place on a switch. */
function labelLocateButton(): void {
  map._locale["GeolocateControl.FindMyLocation"] = t("viewLocateAria");
  map._locale["GeolocateControl.LocationNotAvailable"] = t("viewLocateFailed");
  const button = locateControl._geolocateButton;
  const text = t(button.disabled ? "viewLocateFailed" : "viewLocateAria");
  button.title = text;
  button.setAttribute("aria-label", text);
}
labelLocateButton();
onLocaleChange(labelLocateButton);
// Without tracking MapLibre shows nothing while the browser looks for the
// position, which can take seconds on a laptop; the button spins until it
// answers.
locateControl._geolocateButton.addEventListener("click", () => {
  locateControl._geolocateButton.classList.add("maplibregl-ctrl-geolocate-waiting");
});

/** Whether the map holds the scene yet; until then the link's is the one. */
let sceneApplied = false;
const viewControl = new ViewControl({
  terrainSource: TERRAIN_MESH_SOURCE,
  exaggeration: () => urlScene.terrain ?? DEFAULT_TERRAIN_EXAGGERATION,
  onResize: syncControlColumn,
  onVolumeTool: (kind) => pressDragTool(kind),
  onContours: () => terrainContours?.setEnabled(!terrainContours.enabled),
  onMeasure: (kind) => pressMeasureTool(kind),
  onProjection: (globe) => syncMinZoom(globe),
});
map.addControl(viewControl, "top-right");

/** The ruler and the area tool (`measure.ts`), made on first press. */
let measureTool: MeasureTool | null = null;

function pressMeasureTool(kind: MeasureKind): void {
  if (!measureTool) {
    measureTool = new MeasureTool(map, (armed) => viewControl.setMeasure(armed));
    measureTool.setInk(document.body.dataset.ground === "dark");
  }
  // The volume tools' sheet would take the clicks the measure needs.
  if (volumeTool?.armed) volumeTool.arm(null);
  measureTool.arm(measureTool.armed === kind ? null : kind);
}

/** The rail's box starts under the map's controls, whose column grows and
 * shrinks with the view tile's reset buttons: the stylesheet reads where it
 * ends from `--controls-bottom`. */
function syncControlColumn(): void {
  const column = document.querySelector<HTMLElement>(".maplibregl-ctrl-top-right");
  if (!column) return;
  document.documentElement.style.setProperty("--controls-bottom", `${Math.round(column.getBoundingClientRect().bottom)}px`);
}
syncControlColumn();
window.addEventListener("resize", syncControlColumn);

function currentScene(): SceneState {
  if (!sceneApplied) return urlScene;
  return {
    globe: isGlobeProjection(map),
    terrain: map.getTerrain()?.exaggeration ?? null,
    shadow: terrainShadows?.enabled ?? urlScene.shadow,
    contours: terrainContours?.enabled ?? urlScene.contours,
  };
}

/** Hold the zoom floor to the projection just set: the globe's, or the
 * plane's. A case holds its own (`applyCaseCamera`), measured on the plane. */
function syncMinZoom(globe: boolean): void {
  if (activeCase !== null) return;
  const floor = globe ? GLOBE_MIN_ZOOM : PLANE_MIN_ZOOM;
  map.setMinZoom(floor);
  // Changing projection constrains the camera to the new one (a globe at
  // 85° and z−1.4 lands on the plane at 0° and z0.87) without a move event,
  // which would leave the layers and the address bar on the old camera;
  // a jump to where the camera now is moves.
  map.jumpTo({ center: map.getCenter(), zoom: Math.max(map.getZoom(), floor) });
}

/** Named peaks, drawn while the ground is in 3D relief. */
const peakLabels = new PeakLabels(map, () => ({ basemapLang, intlLocale }));

function syncPeakLabels(): void {
  if (peakLabels.setVisible(map.getTerrain() !== null && basemapLabelsShown())) applyBasemapInk(document.body.dataset.ground === "dark");
}

/** Put the link's scene on the map once the style (and the relief source in
 * it) exists, then keep the address bar following the map's controls. */
function applySceneFromUrl(): void {
  if (urlScene.globe) {
    map.setProjection(globeProjection(urlScene.terrain !== null));
    syncMinZoom(true);
    // The map opened on the plane, which holds a low-zoom center to the
    // latitudes that fill the viewport (a link to 85° opened at 49°); the
    // globe takes the link's camera as written.
    if (urlCamera) map.jumpTo({ center: urlCamera.center, zoom: Math.min(urlCamera.zoom, MAX_ZOOM) });
  }
  if (urlScene.terrain !== null) map.setTerrain({ source: TERRAIN_MESH_SOURCE, exaggeration: urlScene.terrain });
  sceneApplied = true;
  map.on("projectiontransition", syncUrl);
  map.on("terrain", () => {
    // The relief moves the globe's handover; the switch reads the terrain.
    if (isGlobeProjection(map)) map.setProjection(globeProjection(map.getTerrain() !== null));
    syncUrl();
    syncLapse();
    syncPeakLabels();
  });
  syncPeakLabels();
}

/** Bring the basemap onto the current theme and locale without rebuilding
 * it. Both flavors and all thirteen label languages come out of the same
 * `basemapLayers` call — the same layers under the same ids, differing only
 * in their paint and layout values — so a switch is the difference between
 * the style the map carries and a fresh build, applied property by property,
 * plus the flavor's sprite. `map.setStyle` would do the same and also drop
 * the custom WebGL layers the forecast is drawn in, which is what this
 * exists to avoid. The ground tones and the ink go on top afterwards,
 * through `applyBasemapTheme`, as they do on every layer switch. */
function syncBasemapStyle(): void {
  if (!mapStyleReady) return;
  const next = buildBasemapStyle();
  applyBasemapStyleDiff(map, appliedBasemapStyle, next);
  appliedBasemapStyle = next;
  applyBasemapTheme();
}

const slider = required<HTMLInputElement>("frame-slider");
const runTime = required<HTMLElement>("run-time");
const forecastLead = required<HTMLOutputElement>("forecast-hour");
const leadLabel = required<HTMLElement>("lead-label");
const runTimeLabel = required<HTMLElement>("run-time-label");
const validTimeLabel = required<HTMLElement>("valid-time-label");
const loadStatus = required<HTMLElement>("load-status");
const tickMarks = required<HTMLElement>("tick-marks");
const trackNow = required<HTMLElement>("track-now");
const trackRange = required<HTMLElement>("track-range");
const errorPanel = required<HTMLElement>("error-panel");
const errorMessage = required<HTMLElement>("error-message");

// A context that is lost again on every restore cannot draw the map; say so
// instead of leaving the shell on "Loading manifest" while it spins.
guardContextLoss(map.getContainer(), () => {
  stopPlayback();
  document.body.classList.remove("is-data-loading");
  say(loadStatus, "webglLost");
  loadStatus.className = "load-status is-error";
});
const retryButton = required<HTMLButtonElement>("retry-button");
const playButton = required<HTMLButtonElement>("play-button");
const playLabel = required<HTMLElement>("play-label");
const speedButton = required<HTMLButtonElement>("speed-button");
const exportTrigger = required<HTMLButtonElement>("export-trigger");
const exportSheet = required<HTMLElement>("export-sheet");
const exportFormatGroup = required<HTMLElement>("export-format");
const exportSizeGroup = required<HTMLElement>("export-size");
const exportFpsGroup = required<HTMLElement>("export-fps");
const exportStart = required<HTMLInputElement>("export-start");
const exportEnd = required<HTMLInputElement>("export-end");
const exportStartValue = required<HTMLOutputElement>("export-start-value");
const exportEndValue = required<HTMLOutputElement>("export-end-value");
const exportSummary = required<HTMLElement>("export-summary");
const exportProgress = required<HTMLElement>("export-progress");
const exportRun = required<HTMLButtonElement>("export-run");
const exportPrint = required<HTMLButtonElement>("export-print");
const exportImage = required<HTMLButtonElement>("export-image");
const exportRing = exportTrigger.querySelector<SVGCircleElement>(".export-ring circle")!;
const particlesToggle = required<HTMLButtonElement>("particles-toggle");
/** The precipitation setup's field tile: the rate with what makes it. */
const setupTile = required<HTMLButtonElement>("setup-tile");
const volumeTile = required<HTMLButtonElement>("volume-tile");
const speedLabel = required<HTMLElement>("speed-label");
const validTime = required<HTMLTimeElement>("valid-time");
const dataCard = required<HTMLElement>("data-card");
const dataCardIndex = required<HTMLElement>("data-card-index");
const dataCardTitle = required<HTMLElement>("data-card-title");
const preloadFrames = required<HTMLOutputElement>("preload-frames");
const preloadBytes = required<HTMLOutputElement>("preload-bytes");
const preloadFormat = required<HTMLOutputElement>("preload-format");
const preloadPercent = required<HTMLOutputElement>("preload-percent");
const preloadSegments = required<HTMLElement>("preload-segments");
const preloadState = required<HTMLElement>("preload-state");
const statsClose = required<HTMLButtonElement>("stats-close");
const contextMenu = required<HTMLElement>("context-menu");
const statsMenuToggle = required<HTMLButtonElement>("stats-menu-toggle");
const copyDebugButton = required<HTMLButtonElement>("copy-debug");
const statDataset = required<HTMLElement>("stat-dataset");
const statGrid = required<HTMLElement>("stat-grid");
const statCacheBytes = required<HTMLElement>("stat-cache-bytes");
const statDecode = required<HTMLElement>("stat-decode");
const statDecodeRate = required<HTMLElement>("stat-decode-rate");
const statGraph = required<HTMLCanvasElement>("stat-graph");
const statViewport = required<HTMLElement>("stat-viewport");
const statConnection = required<HTMLElement>("stat-connection");
const variableCode = required<HTMLElement>("variable-code");
const variableTitle = required<HTMLElement>("variable-title");
const legend = required<HTMLElement>("legend");
const legendBar = legend.querySelector<HTMLElement>(".legend-bar")!;
const legendUnit = required<HTMLElement>("legend-unit");
const legendLabels = required<HTMLElement>("legend-labels");
const legendDerived = required<HTMLElement>("legend-derived");
const legendPhase = required<HTMLElement>("legend-phase");
const phaseToggle = required<HTMLButtonElement>("phase-toggle");
const legendKey = required<HTMLElement>("legend-key");
const legendInflow = required<HTMLElement>("legend-inflow");
const legendFront = required<HTMLElement>("legend-front");
/** The fire layers' rows of the derived key, by layer. */
const legendFire: Record<DerivedFireId, HTMLElement> = {
  hotspot: required<HTMLElement>("legend-hotspot"),
  ffwi: required<HTMLElement>("legend-ffwi"),
  fwalert: required<HTMLElement>("legend-fwalert"),
};
const trackStart = required<HTMLElement>("track-start");
const trackHorizon = required<HTMLElement>("track-horizon");
const frameTooltip = required<HTMLOutputElement>("frame-tooltip");
const forecastDays = required<HTMLElement>("forecast-days");
const timelinePanel = required<HTMLElement>("timeline-panel");
const levelRow = required<HTMLElement>("level-row");
const modelTrigger = required<HTMLButtonElement>("model-trigger");
const modelSheet = required<HTMLElement>("model-sheet");
const creditsTrigger = required<HTMLButtonElement>("credits-trigger");
const creditsSheet = required<HTMLElement>("credits-sheet");
const tcTile = required<HTMLButtonElement>("tc-tile");
const soundingTile = required<HTMLButtonElement>("sounding-tile");
const airportTile = required<HTMLButtonElement>("airport-tile");
const synopTile = required<HTMLButtonElement>("synop-tile");
const fireTile = required<HTMLButtonElement>("fire-tile");
const aqTile = required<HTMLButtonElement>("aq-tile");
const alertsTile = required<HTMLButtonElement>("alerts-tile");
const radarTile = required<HTMLButtonElement>("radar-tile");
const legendFolded = required<HTMLElement>("legend-folded");
const tcSheet = required<HTMLElement>("tc-sheet");
const tcList = required<HTMLElement>("tc-list");
const fieldMore = required<HTMLButtonElement>("field-more");
const fieldSheet = required<HTMLElement>("field-sheet");
const fieldList = required<HTMLElement>("field-list");
/** The NASA GIBS dataset's two field tiles, true and false colour. */
const imageryTiles = [...document.querySelectorAll<HTMLButtonElement>("button[data-imagery-colour]")];
// Scoped to buttons: <body> carries data-variable/data-model too (styling
// state), and must never be hidden or aria-pressed like a switch button.
const variableRail = document.querySelector<HTMLElement>(".variable-rail");
/** The rail's field section: the core tiles, the tile of the field on
 * screen, MORE. */
const fieldSection = variableRail?.querySelector<HTMLElement>('.rail-section[data-section="field"]') ?? null;
/** The layer rail's tiles that name a bundle: the field section's, and the
 * pressure switch in the overlay section. Read live rather than
 * snapshotted: the shell writes one tile per field it knows, and a field on
 * screen this build has never heard of gets a generic tile written for it
 * (`syncFieldTiles`) — a layer nobody can see is the same as one nobody
 * can reach. */
function variableButtons(): HTMLButtonElement[] {
  return variableRail ? [...variableRail.querySelectorAll<HTMLButtonElement>("button[data-variable]")] : [];
}
/** The field section's written tiles — every field this build has an icon
 * for, whether or not the run ships it or the rail shows it. */
function fieldTiles(): HTMLButtonElement[] {
  return fieldSection ? [...fieldSection.querySelectorAll<HTMLButtonElement>("button[data-variable]:not([data-unknown])")] : [];
}
/** The derived layers' tiles: the setup's two switches and the fire fields. */
function derivedButtons(): HTMLButtonElement[] {
  return variableRail ? [...variableRail.querySelectorAll<HTMLButtonElement>("button[data-derived]")] : [];
}
// A build offering only some datasets (VITE_SOURCES) drops the other rows,
// one that ships the viewer alone the links to the site's static pages, and
// either a group heading left with none under it.
for (const row of document.querySelectorAll<HTMLAnchorElement>("a[data-model]")) {
  if (!isServedModel(row.dataset.model as ForecastModelId)) row.remove();
}
if (!LANGUAGE_PATHS) for (const link of document.querySelectorAll(".model-switch [data-site-pages]")) link.remove();
for (const heading of document.querySelectorAll<HTMLElement>(".model-switch .field-group-heading")) {
  const next = heading.nextElementSibling;
  if (!next || next.matches(".field-group-heading")) heading.remove();
}
const modelRows = [...document.querySelectorAll<HTMLAnchorElement>("a[data-model]")];
const modelEyebrow = required<HTMLElement>("model-eyebrow");
const caseBanner = required<HTMLElement>("case-banner");
const caseToggle = required<HTMLButtonElement>("case-toggle");
const CASE_SUMMARY_KEY = "xue-case-summary";

/** The stylesheet's phone width, where the summary card takes the width of
 * the map beside the controls. */
const phoneLayout = window.matchMedia("(max-width: 720px)");

/** The case's summary card, open or folded to the banner line. The last
 * choice holds for every case after it: one who folded it wanted the map.
 * Until there is one the card opens on a wide window and not on a phone,
 * which the stylesheet says too (`data-expanded`), so a built page does not
 * show the card before this runs. */
function setCaseSummaryOpen(open: boolean, remember: boolean): void {
  caseToggle.setAttribute("aria-expanded", String(open));
  caseBanner.toggleAttribute("data-collapsed", !open);
  caseBanner.toggleAttribute("data-expanded", open);
  if (!remember) return;
  try {
    localStorage.setItem(CASE_SUMMARY_KEY, open ? "open" : "folded");
  } catch {
    // Preference just won't persist.
  }
}

function storedCaseSummaryOpen(): boolean {
  try {
    const stored = localStorage.getItem(CASE_SUMMARY_KEY);
    if (stored !== null) return stored !== "folded";
  } catch {
    // No storage, no choice: the default for the width.
  }
  return !phoneLayout.matches;
}

caseToggle.addEventListener("click", () => setCaseSummaryOpen(caseToggle.getAttribute("aria-expanded") !== "true", true));
setCaseSummaryOpen(storedCaseSummaryOpen(), false);
const caseTitle = required<HTMLElement>("case-title");
const caseSummary = required<HTMLElement>("case-summary");
const caseRegion = required<HTMLElement>("case-region");
const caseMarkerList = required<HTMLUListElement>("case-markers");
const casePartList = required<HTMLElement>("case-parts");
const caseCaption = required<HTMLElement>("case-caption");
const caseRiverPanel = required<HTMLElement>("case-river");
const riverCredit = required<HTMLElement>("river-credit");
const contextCredit = required<HTMLElement>("context-credit");

/** The member to open when a family's one rail tile is picked: whichever
 * level was last on screen, else the first the run publishes — the surface
 * member where the family has one (2 m temperature, 10 m wind, sea level
 * pressure), the lowest isobaric surface otherwise. */
const lastFamilyMember = new Map<IsobaricFamily, ForecastBundleId>();
/** The field last on screen, for the way back from the lines-alone view:
 * the level row's ALONE member and the rail's pressure switch both put it
 * back. Null until a field has been drawn, in which case the dataset's own
 * default stands in. */
let lastField: ForecastBundleId | null = null;

function preferredFamilyMember(family: IsobaricFamily): ForecastBundleId {
  const run = manifest;
  const available = run ? familyMembers(family, (id) => hasBundle(run, id)).filter((id) => hasBundle(run, id)) : familyMembers(family);
  const last = lastFamilyMember.get(family);
  if (last && available.includes(last)) return last;
  return available[0] ?? familyMembers(family)[0]!;
}

function preferredPressureVariable(): PressureBundleId {
  return preferredFamilyMember("hgt") as PressureBundleId;
}

/** The model sheet: a panel under the title on desktop, a bottom sheet on
 * phones. A case is one fixed run, so it never opens there. */
const modelSheetControl = createSheet({
  trigger: modelTrigger,
  sheet: modelSheet,
  canOpen: () => !activeCase && !switchingVariable,
  initialFocus: (sheet) => sheet.querySelector<HTMLAnchorElement>('a[aria-current="true"]'),
});

/** The sources sheet: the credit line's contents, one row per source, opened
 * from the trigger that stands in for the line where it does not fit. */
createSheet({ trigger: creditsTrigger, sheet: creditsSheet });

/** The language picker: the same sheet again, under the round trigger in the
 * top-right column. Ten languages do not cycle on a press, so the button
 * opens a list of endonyms instead of naming the next one. */
/** The storm options' chip on the level row: the sheet's trigger while
 * tracks are drawn, naming the focus (a storm, or ALL). The rail tile is
 * the tracks' switch; the options live here, the way the radar site's
 * chip and the GIBS platforms do. */
const tcLevelGroup = (() => {
  const root = document.createElement("div");
  root.className = "level-group";
  root.dataset.slot = "tc";
  const caption = document.createElement("span");
  caption.className = "level-caption";
  caption.textContent = "TC";
  const chip = document.createElement("button");
  chip.type = "button";
  chip.dataset.level = "";
  chip.dataset.slot = "tc";
  chip.setAttribute("aria-pressed", "true");
  chip.setAttribute("aria-haspopup", "dialog");
  chip.setAttribute("aria-expanded", "false");
  root.append(caption, chip);
  return { root, chip };
})();

const tcSheetControl = createSheet({
  trigger: tcLevelGroup.chip,
  sheet: tcSheet,
  canOpen: () => marksControl.tcLoaded !== null && activeCase === null,
});

/** The settings sheet: theme, language, time zone, units, grids,
 * coordinates. It rebuilds its own rows on every change (settingssheet.ts). */
mountSettingsSheet(
  required<HTMLButtonElement>("settings-toggle"),
  required<HTMLElement>("settings-sheet"),
  required<HTMLElement>("settings-body"),
  required<HTMLElement>("settings-languages"),
  { zone: true },
);


/** The field sheet: every field the run publishes, hung from the rail's
 * MORE tile; its rows are written by `renderFieldSheet` whenever the run
 * or the field on screen changes. */
const fieldSheetControl = createSheet({
  trigger: fieldMore,
  sheet: fieldSheet,
  canOpen: () => manifest !== null && !switchingVariable,
  initialFocus: (sheet) => sheet.querySelector<HTMLButtonElement>('button[aria-pressed="true"]'),
});

/** A member session's axis as valid times (ms), with its frame keys and
 * the step it holds a frame for, built on first use. */
const memberAxes = new WeakMap<VariableSession, { validTimes: number[]; offsets: number[]; cadenceMs: number }>();

/** A mosaic member's frame offset for the primary's frame at `index`: its
 * latest frame not later than that valid time, held for one of its own
 * steps (`offsetNotLater`); null when it has none there. */
function memberOffsetForFrame(session: VariableSession, index: number): number | null {
  let axis = memberAxes.get(session);
  if (!axis) {
    const time = session.metadata.time;
    const unit = axisUnitSeconds(time);
    const offsets = frameOffsets(time);
    const base = Date.parse(session.metadata.runTime);
    const validTimes = offsets.map((offset) => base + offset * unit * 1000);
    axis = { validTimes, offsets, cadenceMs: axisCadenceMs(validTimes, unit * 1000) };
    memberAxes.set(session, axis);
  }
  return offsetNotLater(axis.validTimes, axis.offsets, frameValidTime(index), axis.cadenceMs);
}

/** A slot's frame offset for the primary's frame at `index`: a member
 * follows by valid time, the lines by lead seconds on their own axis. */
function slotOffsetForFrame(slot: RasterSlot, index: number): number | null {
  if (!slot.session) return null;
  // The ground has one frame, whatever the playhead says.
  if (slot === precipPhase.ground) return frameOffsets(slot.session.metadata.time)[0] ?? null;
  if (slot.member) return memberOffsetForFrame(slot.session, index);
  return sessionOffsetForLead(slot.session, frameLeadSeconds(index));
}

/** The slot a session is drawing in, or null when it is off screen. */
function slotOfSession(session: VariableSession): RasterSlot | null {
  for (const slot of [slots.fill, slots.lines, ...memberSlots(), ...phaseSlots()]) {
    if (slot.session === session) return slot;
  }
  return null;
}

let manifest: ForecastManifest | null = null;
/** Absolute URL the manifest was loaded from; artifact paths resolve against it. */
let manifestUrl: string | null = null;
/** Run id from the latest.json live pointer, e.g. "2026081600". */
let currentRun: string | null = null;
/** The crc of the live manifest on screen, off the pointer that named it —
 * what the pointer poll compares against; null for a case. */
let currentManifestCrc: string | null = null;
let metadata: BundleMetadata | null = null;

// What is on screen is `view` (viewstate.ts): the composition — a filled
// field and the contour lines over it, each slot its own session (own
// worker, own grid, own tiles, own resolution tier), the **primary** (the
// fill's, or the lines' when there is no fill) driving the timeline, the
// legend, the data card and the ground tone, the lines following it by
// lead time — plus the overlays and the marks.

/** A slot's raster layer and what it is showing. Two exist for the life
 * of the page and a session takes the slot its kind belongs to: a pressure
 * surface always draws in `lines`, everything else in `fill`, whichever of
 * them is primary at the time. A mosaic's other members each bring one of
 * their own. */
interface RasterSlot {
  role: "fill" | "lines" | "member" | "phase";
  layer: ForecastLayer;
  /** The session feeding this slot, or null while it is empty. */
  session: VariableSession | null;
  /** Metadata object whose grid the layer is currently configured for.
   * Sessions can legitimately differ in grid (resolution tiers), so this
   * tracks the exact metadata identity rather than a poster/full flag. */
  gridSource: BundleMetadata | null;
  /** Bundle whose REAL (bundle-decoded) frame is on screen, if any. */
  displayedReal: ForecastBundleId | null;
  /** Cache key of the plane on screen, kept so the labels can be traced
   * again and the eviction pass knows to leave it alone. */
  shownKey: string | null;
  /** The other guns' keys while a composite is on screen, held from
   * eviction with `shownKey`; empty for one plane. */
  shownGuns: string[];
  /** Cache key of the plane an overlay is waiting on: the frame at the
   * primary's lead time, not decoded yet. The overlay keeps its last frame
   * up meanwhile and swaps when this one lands. */
  wantedKey: string | null;
  /** The longitudes this slot draws in: a mosaic member's band, or null
   * for the whole grid. The primary's slot takes its member's band while
   * a mosaic is the view. */
  band: LongitudeBand | null;
  /** A member slot follows the playhead by valid time (`mosaic.ts`), not
   * by lead seconds as the lines do; null for the two fixed slots. */
  member: MosaicMember | null;
}

function makeSlot(role: RasterSlot["role"], name: string = role): RasterSlot {
  return {
    role,
    layer: new ForecastLayer((message) => showError(message), `forecast-${name}`),
    session: null,
    gridSource: null,
    displayedReal: null,
    shownKey: null,
    shownGuns: [],
    wantedKey: null,
    band: null,
    member: null,
  };
}

/** One dataset of the geostationary mosaic that answered: its own run
 * (manifest, pointer crc) and, unless it is the primary — whose session
 * takes the fill slot like any dataset's — a slot of its own, clipped to
 * its band and following the primary by valid time. */
interface MosaicMember {
  id: ForecastModelId;
  manifest: ForecastManifest;
  manifestUrl: string;
  run: string;
  manifestCrc: string;
  band: LongitudeBand;
  slot: RasterSlot | null;
  /** The bundle and rung the member's slot is opening or showing
   * (`memberWantedKey`), so a repeat of the same request is a no-op. */
  wanted: string | null;
}

/** The mosaic on screen (a `FORECAST_MODELS` entry with `mosaic`), or null
 * for an ordinary dataset. `primary` is the member whose run is the
 * global `manifest`, and whose session is `activeSession`. */
let mosaic: { members: MosaicMember[]; primary: ForecastModelId } | null = null;

/** The member slots holding a session. */
function memberSlots(): RasterSlot[] {
  if (!mosaic) return [];
  const list: RasterSlot[] = [];
  for (const member of mosaic.members) {
    if (member.slot?.session) list.push(member.slot);
  }
  return list;
}

const slots: Record<"fill" | "lines", RasterSlot> = {
  fill: makeSlot("fill"),
  lines: makeSlot("lines"),
};
let layersAdded = false;

/** The precipitation by phase (`precipphase.ts`), off until its switch is
 * pressed. Slots following the playhead like the lines, for the planes of the
 * model's type, its percent frozen, the 0 °C isotherm's height and the ground;
 * their own layers never reach the map. `frostLayer` draws the freezing line
 * from a plane worked out from the last two. */
const precipPhase = {
  type: makeSlot("phase", "phase-type"),
  frozen: makeSlot("phase", "phase-frozen"),
  height: makeSlot("phase", "phase-height"),
  ground: makeSlot("phase", "phase-ground"),
  frostLayer: new ForecastLayer((message) => showError(message), "forecast-frost"),
  frostGrid: null as BundleMetadata | null,
  on: false,
  fieldKey: null as string | null,
  weights: null as Uint8Array | null,
  anchors: [] as PhaseAnchor[],
  labelsAt: 0,
  labelsTimer: null as ReturnType<typeof setTimeout> | null,
};

function phaseSlotList(): RasterSlot[] {
  return [precipPhase.type, precipPhase.frozen, precipPhase.height, precipPhase.ground];
}

/** The phase's slots holding a session. */
function phaseSlots(): RasterSlot[] {
  return phaseSlotList().filter((slot) => slot.session !== null);
}

/** The slot a bundle draws in, by its kind. */
function slotFor(id: ForecastBundleId): RasterSlot {
  return isPressureBundle(id) ? slots.lines : slots.fill;
}

/** The slot the primary session is drawing in, or null before one exists. */
function primarySlot(): RasterSlot | null {
  return activeSession ? slotFor(activeSession.id) : null;
}

/** Slots showing a session other than the primary — the overlays: the
 * lines over a field and the mosaic's other members beside it. */
function overlaySlots(): RasterSlot[] {
  return [slots.fill, slots.lines, ...memberSlots(), ...phaseSlots()].filter(
    (slot) => slot.session !== null && slot.session !== activeSession,
  );
}

/** Every session with a slot on screen, the primary first: prefetch fans
 * out to each, and under an inflight cap the primary's requests go first. */
function slotSessions(): VariableSession[] {
  const list: VariableSession[] = [];
  if (activeSession) list.push(activeSession);
  for (const slot of overlaySlots()) list.push(slot.session!);
  const volume = volumeOverlaySession();
  if (volume) list.push(volume);
  for (const session of compositeSessions()) list.push(session);
  return list;
}

/** Wind GPU particle layer; created alongside the scalar layer and toggled by
 * the active variable. */
let windLayer: WindParticleLayer | null = null;
let windLayerAdded = false;
let windLayerGridSource: BundleMetadata | null = null;
let volumeLayer: VolumeLayer | null = null;
let volumeLayerAdded = false;
/** The radar volume's close-up: the box dragged over a storm, whose tiles
 * alone the session decodes (and so reads by range) at the full grid, the
 * volume clipped to them. Null for the whole volume. */
let volumeFocus: { west: number; east: number; south: number; north: number } | null = null;
/** The vertical section's two ends, or null. */
let volumeSection: [LonLat, LonLat] | null = null;
let volumeTool: VolumeTool | null = null;

/** The volume drawn over a 2D field (`view.volume`, `?volume=`): its
 * session — opened after the primary, at the overlay tier, like the
 * lines' — and the cache keys of the levels it is waiting on and showing.
 * It follows the primary's playhead by lead time on its own axis and never
 * gates it: until every level of the wanted frame is decoded the volume
 * layer keeps the frame it has. A volume chosen as the field is the
 * primary's and drawn through `configureSlotLayer`, never through this. */
const volumeOverlay: { session: VariableSession | null; wantedKeys: Set<string>; shownKeys: string[] } = {
  session: null,
  wantedKeys: new Set(),
  shownKeys: [],
};

// An old link (`/?model=ecmwf&type=wind`) is moved to its dataset's path
// before anything reads the model (`i18n.ts` has placed the language and the
// case by now).
{
  const legacy = legacyModelUrl(window.location.pathname, window.location.search);
  if (legacy !== null) window.history.replaceState(null, "", `${legacy}${window.location.hash}`);
}
/** Shareable URL entry (e.g. /ecmwf?type=wind) picks the initial model and
 * layer; a missing or unrecognized one falls back to the default. */
let selectedModelId: ForecastModelId = parseModelFromLocation(window.location.pathname, window.location.search);
/** The composition the manifest can actually serve. A slot the run does not
 * ship empties rather than errors — a showcase case carries only the layers
 * its event is about — and if that empties both, the dataset's own default
 * takes the primary slot. */
function resolveComposition(view: ViewComposition, run: ForecastManifest, fallback: ForecastBundleId): ViewComposition {
  const fill = view.fill !== null && hasBundle(run, view.fill) ? view.fill : null;
  const lines = view.lines !== null && hasBundle(run, view.lines) ? view.lines : null;
  if (fill === null && lines === null) return compositionForPrimary(fallback, null);
  return { fill, lines };
}
/** Showcase case named by the path (`/showcase/<id>`): a past run cropped to one weather
 * event. A case pins its own dataset and run, so while one is open the model
 * switch is hidden, the live pointer is never read, and the new-run poll is
 * off — everything below the manifest is the ordinary viewer. */
/** The case to open: the link's, then whichever an embedding page switched
 * to in place (`embedOpenCase`). */
let requestedCaseId: string | null = parseCaseFromLocation(window.location.pathname, window.location.search);
/** Which channel a session reads its bundle through. `zarr` — the default
 * — is the Zarr store a run publishes, for the bundles that have one, and
 * the container for the rest; `?backend=xue` takes the container wherever
 * one is published. A comparison path: the same decoder over another
 * index. */
const dataBackend = parseBackendFromSearch(window.location.search);
/** Resolution tier this session asks for. `auto` — the default — lets the
 * viewport and the connection pick; `?res=half` / `?res=full` pin one end of
 * the ladder, for a metered link or for a look at the full grid regardless of
 * what the view needs. */
const resolutionPreference = parseResolutionFromSearch(window.location.search);
/** The tier the primary asks for: the session's own preference, except
 * that a precipitation total takes the full grid while `?res=` leaves the
 * choice open. A reduced tier keeps every second (fourth) cell, not their
 * mean, so a total summed on it loses the narrow bands and the peaks the
 * full grid has — and the picture would change each time a zoom moves the
 * tier. */
function primaryResolutionPreference(variableId: string): ResolutionPreference {
  if (resolutionPreference !== "auto") return resolutionPreference;
  return variableId === "prate" && view.accumulation !== null ? "full" : "auto";
}
let activeCase: ShowcaseCase | null = null;
/** The parts of the event the open case is one part of, when it is. */
let activeCaseParts: ShowcasePart[] | null = null;
/** A case's own default layer applies on the first load only; after that the
 * viewer keeps whatever the visitor picked, even across a retry. */
let caseDefaultApplied = false;
let activeSession: VariableSession | null = null;
let activeVariable: BundleVariable | null = null;
let activeFrameIndex: number | null = null;
/** The frame the timeline points at, which is not the one on screen while its
 * planes are still decoding. A retry aims here rather than at
 * `activeFrameIndex`: re-requesting the displayed frame would walk the readout
 * backwards under a scrub that has not landed yet. */
let requestedFrameIndex: number | null = null;
let initializeSequence = 0;
let generation = 0;
let playing = false;
let playbackFrame: number | null = null;
let nextFrameAt = 0;
/** When playback last moved the cross-fade between two frames. */
let lastBlendAt = 0;
/** The cross-fade between frames repaints the whole map, basemap and
 * every satellite disk, on each step of the blend weight; at a display's
 * own rate that is 120 repaints a second on a ProMotion screen for a
 * sweep the eye reads as smooth at thirty. */
const BLEND_INTERVAL_MS = 1000 / 30;
let ready = false;
let switchingVariable = false;
/** The embed API (`embed.ts`), installed once the map has loaded. */
let embedHub: EmbedHub | null = null;

/** Every decode session the page holds and how one is opened (`sessions.ts`). */
const sessionRegistry = createSessionRegistry({
  get manifest() {
    return manifest;
  },
  get manifestUrl() {
    return manifestUrl;
  },
  get initializeSequence() {
    return initializeSequence;
  },
  get caseOpen() {
    return activeCase !== null;
  },
  dataBackend,
  pickTier: (variableId, descriptor, run, role) => {
    let budget = volumeBudget(variableId, bundleVariantBudget(descriptor, run.bundles));
    if (role === "primary") budget = mosaicBudget(variableId, budget);
    return pickBundleVariant(
      descriptor.variants,
      neededGridWidth(),
      slowConnection(),
      role === "overlay"
        ? overlayResolutionPreference(resolutionPreference, budget?.fullGrid)
        : primaryResolutionPreference(variableId),
      bundleLongitudeSpan(descriptor),
      budget,
    );
  },
  zarrPayloadBudgetBytes,
  showError,
  status: (line, key, params) => say(line === "preload" ? preloadState : loadStatus, key, params),
  downloadProgress: updateDownloadProgress,
  initializeChannel,
  bindChannel,
});

const planeCache = createPlaneCache({
  get activeSession() {
    return activeSession;
  },
  get playbackFps() {
    return playbackFps;
  },
  get playing() {
    return playing;
  },
  defaultFps: DEFAULT_FPS,
  constrainedConnection,
  lowMemoryDevice,
  totalFrames,
  displayedKeys,
  frameCount,
  slotSessions,
  windowOffset: (session, overlay) => {
    if (!overlay) return frameOffset;
    const slot = slotOfSession(session);
    return slot
      ? (frame) => slotOffsetForFrame(slot, frame)
      : (frame) => sessionOffsetForLead(session, frameLeadSeconds(frame));
  },
  totalHours: (session, index) => {
    const shownTotal = accumulationOn(session);
    // A range is summed as it lands, not kept: its frames are asked for by
    // trySelectRange, not held in the prefetch window.
    return shownTotal && !shownTotal.range ? totalTerms(session, index, shownTotal).map((term) => term.hour) : [];
  },
});
const decodeQueue = createDecodeQueue({
  get ready() {
    return ready;
  },
  get generation() {
    return generation;
  },
  slotSessions,
  totalFrames,
  planeCache,
  planeArrived,
  cacheChanged: updateCacheReadout,
  frameLanded,
});
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** Where the viewer's particle-overlay choice is kept between visits, like
 * the theme, the locale and the playback rate. */
const PARTICLES_KEY = "xue-particles";

function storedParticles(): boolean | null {
  try {
    const stored = localStorage.getItem(PARTICLES_KEY);
    return stored === "1" ? true : stored === "0" ? false : null;
  } catch {
    // Storage can be unavailable (privacy modes); the default applies.
    return null;
  }
}

/** Whether the wind particles are drawn over the colored speed field. The URL
 * outranks the stored choice, which outranks the default — on, except where
 * the system asks for reduced motion: the simulation is frozen there, and now
 * that the field carries the layer on its own, a still scatter of dots is
 * worse than no overlay at all. An explicit `?particles=on` still wins. */
const requestedView = parseView(window.location.search, {
  field: DEFAULT_VARIABLE,
  lines: null,
  particles: storedParticles() ?? !reducedMotion.matches,
  setupLayers: storedSetupLayers(),
});
/** What is on screen, or being switched to: the field and the lines (the
 * composition), the overlays, the marks. One object, mutated in place;
 * the rail's pressed states (`syncRail`), the level row and the address
 * bar (`syncUrl`) are projections of it. */
const view: ViewState = requestedView.view;
/** The point and the time a link opens on, until the first run has. */
let linkedPoint = view.point;
let linkedTime = parseTimeFromSearch(window.location.search);
/** Whether the layer on screen was asked for — by `?type=` or by a press
 * on the rail — rather than defaulted. A defaulted layer follows the
 * dataset: opening or switching to the radar mosaic shows its
 * reflectivity, a forecast its precipitation; a chosen layer is kept
 * across a model switch as it always was. */
let variableChosen = requestedView.fieldRequested;
/** Whether the overlay's state is a choice — the URL's or the viewer's —
 * rather than this device's default. Only a choice is written back into the
 * address bar: a reduced-motion visitor who never touched the switch would
 * otherwise hand out links that turn the overlay off for everyone. */
let particlesChosen = requestedView.particlesRequested;
/** The primary bundle: the fill's, or the lines' when nothing is filled. */
let selectedVariableId: ForecastBundleId = compositionPrimary(viewComposition(), DEFAULT_VARIABLE);

/** The view's two slots, as the overlay and session code reads them. */
function viewComposition(): ViewComposition {
  return { fill: view.field, lines: view.lines };
}

function setComposition(next: ViewComposition): void {
  view.field = next.fill;
  view.lines = next.lines;
}

/** The tone the particles are drawn in over the speed field: a bright trace
 * on the dark theme, the paper theme's own ink on white. Partly transparent
 * either way — the field underneath has to read through the trails, and the
 * particles are there for direction and pace, not for a value. */
function particleInk(): readonly [number, number, number, number] {
  // Over a picture — a case's satellite day, a geostationary channel — the
  // theme's grey strokes vanish into the texture and the cloud; a cyan
  // reads over green, scar, cloud and the grey IR ramp alike, and is
  // neither of the fire marks' colours.
  if (caseImageryOn() || FORECAST_MODELS[selectedModelId].subLongitude !== undefined) return [0.36, 0.86, 1, 0.7];
  return isDark ? [1, 1, 1, 0.45] : [0.11, 0.1, 0.09, 0.4];
}

/** The particles' ink for what they run on: the setup's flow over its
 * scalar fill, the wind's own otherwise. */
function refreshParticleInk(): void {
  const flow = activeSession && !activeSession.vector ? composite.flow : null;
  windLayer?.setInk(flow ? flowInk(flow.id) : particleInk());
}

/** The ink of the setup's flow particles over the stepped rate: a vapour
 * flux in the inflow tint's own red-brown, heavier than the wind's grey so
 * the stream reads over the rain and the chart paper; a wind in the
 * wind's own. */
function flowInk(flow: ForecastBundleId): readonly [number, number, number, number] {
  if (familyOf(flow) !== "qflux") return particleInk();
  return isDark ? [1, 0.72, 0.6, 0.7] : [0.55, 0.16, 0.08, 0.85];
}

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

/** Status copy that stays up for a long time — the load status, the data
 * card's state line, the run stamp before a manifest, the error hint — is
 * written through here so that a language switch can say it again in the
 * new language: each element remembers the message it is showing. A stamp
 * that is not a message (a date, a copied-notice restore) goes through
 * `sayText`, which forgets the message. */
const liveCopy = new Map<HTMLElement, () => string>();

function say(element: HTMLElement, key: MessageKey, params?: Record<string, string | number>): void {
  const speak = () => t(key, params);
  // The markup's own key was the pre-JS copy; from here on the element is
  // this registry's, and the static pass must not write over it again.
  delete element.dataset.i18n;
  liveCopy.set(element, speak);
  element.textContent = speak();
}

function sayText(element: HTMLElement, text: string): void {
  delete element.dataset.i18n;
  liveCopy.delete(element);
  element.textContent = text;
}

function resayAll(): void {
  for (const [element, speak] of liveCopy) element.textContent = speak();
}

/** A valid time, in the display zone — the browser's, or the pinned
 * point's (`timezone.ts`). */
function formatDate(value: string | number): string {
  return formatStamp(value, displayZone);
}

function formatCompactDate(value: number): string {
  return formatCompactStamp(value, displayZone);
}

/** Short weekday in the UI locale and the day of month, read in the display
 * zone like every other valid-time stamp. */
function formatDayMark(value: number): string {
  return formatDayMarkIn(value, displayZone, intlLocale);
}

function frameCount(): number {
  return metadata?.time.frameCount ?? FRAME_COUNT;
}

/** Whether the open session's axis holds a single frame — a static field
 * (the model terrain), which has nothing to scrub or play. The transport is
 * disabled rather than left as a dead slider and a PLAY button that cannot
 * advance. */
function isStaticAxis(): boolean {
  return frameCount() <= 1;
}

// The active session's materialized frame-offset axis. Non-uniform axes
// (240-hour runs go 3-hourly past f120; the radar mosaic has gaps) make
// index<->offset conversions table lookups, so both are memoized on the
// time-block identity, along with the seconds one offset unit is worth.
let frameOffsetsSource: BundleMetadata["time"] | null = null;
let frameOffsetsCache: number[] = [];
let frameUnitSeconds = HOUR_SECONDS;
let frameScalesCache: number[] = [];
let frameIndexCache = new Map<number, number>();

function frameAxis(): number[] {
  const time = metadata?.time;
  if (!time) return [];
  if (time !== frameOffsetsSource) {
    frameOffsetsSource = time;
    frameOffsetsCache = frameOffsets(time);
    frameUnitSeconds = axisUnitSeconds(time);
    frameScalesCache = frameDwellScales(frameOffsetsCache);
    frameIndexCache = new Map(frameOffsetsCache.map((offset, index) => [offset, index]));
  }
  return frameOffsetsCache;
}

/** Wall-clock hold for the frame at `index`: the selected rate paces the
 * axis's shortest step, and a longer step holds proportionally longer so
 * forecast time keeps one apparent speed across the mixed-step tail. */
function frameHoldMs(index: number): number {
  frameAxis();
  return frameIntervalMs * (frameScalesCache[index] ?? 1);
}

/** The loop's length in frame intervals — 161 GFS frames cost 240 of them. */
function loopUnits(): number {
  frameAxis();
  return loopDwellUnits(frameScalesCache);
}

const DAY_SECONDS = 24 * HOUR_SECONDS;

/** Whether the dataset on screen is observations rather than a forecast.
 * A radar mosaic has no run cycle and no lead time: its runTime is only
 * where the window starts, each frame is an observation, and the timeline
 * reads as the observation's clock time rather than a forecast hour. */
function showingObservations(): boolean {
  return isObservationModel(activeCase ? activeCase.modelId : selectedModelId);
}

/** Whether the case on screen is a record of days (`timeline: "daily"`):
 * each frame is read by its UTC date, not by a lead from a cycle nor by a
 * clock in the display zone — a day is not an instant. */
function showingDailyRecord(): boolean {
  return activeCase?.timeline === "daily";
}

/** The UTC day of the year, 1 to 366. */
function dayOfYear(validTime: number): number {
  const day = new Date(validTime);
  return Math.floor((validTime - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
}

/** A frame's UTC day, `2010-05-01`. */
function formatUtcDay(validTime: number): string {
  return new Date(validTime).toISOString().slice(0, 10);
}

/** Whether the observation window on screen runs ahead of the clock — a
 * nowcast whose newest frames are the near future (`leadsClock`). */
function showingNowcast(): boolean {
  return isNowcastModel(activeCase ? activeCase.modelId : selectedModelId);
}

/** Whether the case on screen replays a forecast run. Its frames are read
 * by their valid time, the event's own clock, the lead left to the
 * tooltip: a reader follows the event, not the run. */
function showingCaseForecast(): boolean {
  return activeCase !== null && !showingObservations() && !showingDailyRecord();
}

/** Retitle the timeline and station panel for the kind of dataset on screen.
 * The instrument-panel control label stays English in both locales, like
 * every other one. A nowcast is still read by its clock, but its frames are
 * valid times, not observation times. */
function applyDatasetWording(): void {
  if (showingDailyRecord()) {
    leadLabel.textContent = "DATE";
    runTimeLabel.textContent = t("recordSpan");
    validTimeLabel.textContent = t("validTimeLabel");
    slider.setAttribute("aria-label", t("validTimeLabel"));
    placeNowMark();
    forecastDays.setAttribute("aria-label", t("observationDaysAria"));
    return;
  }
  if (showingCaseForecast()) {
    leadLabel.textContent = "Valid time";
    runTimeLabel.textContent = t("runCycle");
    validTimeLabel.textContent = t("validTimeLabel");
    slider.setAttribute("aria-label", t("validTimeLabel"));
    placeNowMark();
    forecastDays.setAttribute("aria-label", t("forecastDaysAria"));
    return;
  }
  const observations = showingObservations();
  const nowcast = showingNowcast();
  leadLabel.textContent = nowcast ? "Nowcast" : observations ? "Observed" : "Forecast hour";
  runTimeLabel.textContent = t(nowcast ? "latestNowcast" : observations ? "latestObservation" : "runCycle");
  validTimeLabel.textContent = t(observations && !nowcast ? "observationTimeLabel" : "validTimeLabel");
  slider.setAttribute(
    "aria-label",
    t(nowcast ? "validTimeLabel" : observations ? "observationTimeLabel" : "forecastHourAria"),
  );
  placeNowMark();
  forecastDays.setAttribute("aria-label", t(observations ? "observationDaysAria" : "forecastDaysAria"));
}

/** The frame's key on its bundle's axis — what the index and the decoders
 * address a plane by. */
function frameOffset(index: number): number {
  const offsets = frameAxis();
  return offsets.length ? (offsets[index] ?? index) : index;
}

/** Seconds from the run time to the frame at `index`. */
function frameLeadSeconds(index: number): number {
  frameAxis();
  return frameOffset(index) * frameUnitSeconds;
}

/** Frame index of an exact offset on the active axis, or -1. */
function frameIndexForOffset(offset: number): number {
  frameAxis();
  return metadata ? (frameIndexCache.get(offset) ?? -1) : offset;
}

/** The frame whose lead time is nearest to `seconds` (ties go earlier). */
function nearestFrameIndex(seconds: number): number {
  const offsets = frameAxis();
  if (offsets.length === 0) return 0;
  let best = 0;
  for (let index = 1; index < offsets.length; index += 1) {
    if (Math.abs(frameLeadSeconds(index) - seconds) < Math.abs(frameLeadSeconds(best) - seconds)) best = index;
  }
  return best;
}

function frameValidTime(index: number): number {
  const base = metadata ? Date.parse(metadata.runTime) : 0;
  return base + frameLeadSeconds(index) * 1000;
}

/** The frame whose valid time is nearest to `validTime` (a millisecond
 * epoch), on the active axis — how a playhead keeps its place across runs
 * whose run times differ. */
function nearestFrameIndexForValidTime(validTime: number): number {
  const base = metadata ? Date.parse(metadata.runTime) : 0;
  return nearestFrameIndex((validTime - base) / 1000);
}

/** The embed API's reads: the timeline pointer's valid time (the frame
 * asked for, which may lead the screen by a frame while it decodes), and
 * the dataset on screen. Null until the shell is ready and a dataset is
 * loaded: before that `metadata` is absent, and during a model switch
 * `selectedModelId` already names the next model while `metadata` is still
 * the last one's. */
function embedTime(): number | null {
  if (!ready || !metadata) return null;
  return frameValidTime(Number(slider.value));
}

function embedSeek(validTime: number): number | null {
  if (!ready || !metadata) return null;
  stopPlayback();
  generation += 1;
  // Nearest frame on the axis, so a time outside it lands on the first or last.
  const index = nearestFrameIndexForValidTime(validTime);
  return trySelectFrame(index) ? frameValidTime(index) : null;
}

/** Switch to another case of the catalog in place: the open path a link
 * takes, with the playhead resumed where the page asked — the poll's
 * resume, so the camera, the layer and the rest of the view stay. */
function embedOpenCase(id: string, options: EmbedOpenCase): boolean {
  if (activeCase === null) return false;
  requestedCaseId = id;
  resumeOnNewRun = {
    validTime: options.time ?? Number.NEGATIVE_INFINITY,
    atEnd: false,
    playing: options.play !== false,
    hold: true,
  };
  void initialize();
  return true;
}

function embedSource(): EmbedSource | null {
  const session = activeSession;
  if (!ready || !metadata || !session) return null;
  return {
    model: activeCase ? activeCase.modelId : selectedModelId,
    run: currentRun,
    runTime: metadata.runTime,
    variable: session.id,
    caseId: activeCase?.id ?? null,
    manifestCrc32: activeCase ? null : currentManifestCrc,
  };
}

/** The instrument readout. A forecast reads as the forecast hour it has
 * always been ("F058"; a sub-hourly axis carries the minutes too,
 * "F058:06"). An observation has no run to count from, so it reads as the
 * frame's clock time in the display zone ("09:50"). */
function formatLead(index: number): string {
  // A day's picture is named by its UTC day.
  if (imageryMode()) return formatGibsDay(index);
  if (showingDailyRecord()) return formatUtcDay(frameValidTime(index));
  if (showingObservations()) return formatClockStamp(frameValidTime(index), displayZone);
  const seconds = frameLeadSeconds(index);
  const hours = Math.floor(seconds / HOUR_SECONDS);
  const label = `F${String(hours).padStart(3, "0")}`;
  const minutes = Math.floor((seconds % HOUR_SECONDS) / 60);
  return minutes === 0 && frameUnitSeconds >= HOUR_SECONDS
    ? label
    : `${label}:${String(minutes).padStart(2, "0")}`;
}

/** The readout with the frame's date beside it, for the tooltip and the
 * probe: a forecast's hour and valid time, an observation's stamp alone
 * (its readout is already that stamp's clock). */
function frameStampLine(index: number): string {
  if (imageryMode()) return `${formatGibsDay(index)} UTC`;
  if (showingDailyRecord()) return `${formatUtcDay(frameValidTime(index))} UTC`;
  const stamp = formatCompactDate(frameValidTime(index));
  if (showingNowcast()) return `${stamp}${formatAheadOfClock(frameValidTime(index))}`;
  return showingObservations() ? stamp : `${formatLead(index)} · ${stamp}`;
}

/** How far a nowcast frame lies ahead of the clock, as an instrument code
 * (" · +42M"); empty for a frame already past. */
function formatAheadOfClock(validTime: number): string {
  const minutes = Math.round((validTime - Date.now()) / 60_000);
  return minutes > 0 ? ` · +${minutes}M` : "";
}

/** The pin's time line: the playhead's stamp, and on a mosaic the
 * spacecraft the reading comes from. */
function probeStampLine(index: number, member: VariableSession | null): string {
  const line = frameStampLine(index);
  if (!member || !mosaic) return line;
  const owner = mosaic.members.find((item) => item.slot?.session === member);
  const name = owner ? (MOSAIC_MEMBER_NAMES[owner.id] ?? FORECAST_MODELS[owner.id].label) : null;
  return name ? `${line} · ${name}` : line;
}

/** The probe series' key for one of a session's variables — the same session
 * scoping, without a frame offset. */
function probeKey(session: PointSession, variable: BundleVariable): string {
  return variableKey(session, variable);
}

/** A session's variables paired with the keys their samples are filed under,
 * which is what reading a series takes. */
function probeVariables(session: PointSession): ProbeVariable[] {
  return session.variables.map((variable) => ({ key: probeKey(session, variable), variable }));
}

/** A link to a case keeps the live viewer's controls off the screen until the
 * case is on them (index.html sets the mark before the first paint). The timer
 * is for an open that ends without a field or an error to show, so a page
 * cannot stay bare. */
function endCaseOpening(): void {
  delete document.documentElement.dataset.caseOpening;
}
window.setTimeout(endCaseOpening, 15_000);

/** On a local server an error usually means the data was never built, and
 * the card says how to (`errorHint`); a reader of the site can do nothing
 * with that. */
const ON_LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

function showError(message: string): void {
  endCaseOpening();
  stopPlayback();
  document.body.classList.remove("is-data-loading");
  dataCard.setAttribute("aria-busy", "false");
  dataCard.classList.add("is-error");
  say(preloadState, "dataInterrupted");
  if (ON_LOCAL_SERVER) say(errorMessage, "errorHint", { message });
  else sayText(errorMessage, message);
  errorPanel.hidden = false;
  say(loadStatus, "loadFailed");
  loadStatus.className = "load-status is-error";
  setVariableButtonsDisabled(false);
}

function hideError(): void {
  errorPanel.hidden = true;
}

/** The data card's progress bar is a row of cells, one per frame — but the
 * bar is a couple of hundred pixels wide and the cells are a grid with a
 * pixel between them, so past this many the gaps alone are wider than the
 * card and nothing is drawn at all. A long axis (a seasonal run is 1092
 * frames) fills a fixed number of cells proportionally instead; the frame
 * count itself is read beside the bar. */
const PRELOAD_SEGMENT_LIMIT = 120;

function buildPreloadSegments(total: number): void {
  const cells = Math.max(1, Math.min(total, PRELOAD_SEGMENT_LIMIT));
  preloadSegments.replaceChildren();
  preloadSegments.style.setProperty("--frame-count", String(cells));
  for (let index = 0; index < cells; index += 1) {
    preloadSegments.append(document.createElement("i"));
  }
  preloadSegments.setAttribute("aria-valuemax", String(cells));
}

function resetPreloadCard(total: number): void {
  dataCard.classList.remove("is-complete", "is-error");
  dataCardIndex.textContent = `${total}F`;
  buildPreloadSegments(total);
  updateDownloadProgress(0, 1);
  preloadFrames.value = `0 / ${total}`;
  preloadFormat.value = "--";
  say(preloadState, "awaitingManifest");
}

function updateDownloadProgress(bytes: number, total: number): void {
  const fraction = total === 0 ? 0 : Math.min(1, bytes / total);
  const segments = preloadSegments.children.length;
  const filled = Math.floor(fraction * segments);
  preloadBytes.value = formatBytes(bytes);
  preloadPercent.value = `${Math.round(fraction * 100)}%`;
  preloadSegments.setAttribute("aria-valuenow", String(filled));
  [...preloadSegments.children].forEach((segment, index) => {
    segment.classList.toggle("is-loaded", index < filled);
  });
}

function cachedFrameCount(): number {
  if (!activeVariable || !activeSession) return 0;
  const prefix = `${probeKey(activeSession, activeVariable)}:`;
  let cached = 0;
  for (const key of planeCache.frames.keys()) {
    if (key.startsWith(prefix)) cached += 1;
  }
  return cached;
}

function updateCacheReadout(): void {
  if (!activeVariable) return;
  preloadFrames.value = `${cachedFrameCount()} / ${frameCount()}`;
  updateStatsReadout();
}

const statsControl = createStats({
  get playbackFps() {
    return playbackFps;
  },
  neededGridWidth,
  planeCacheBudgetBytes: planeCache.budgetBytes,
  prefetchWindowFrames: planeCache.prefetchWindowFrames,
  map,
  loadStatus,
  contextMenu,
  statsMenuToggle,
  statDataset,
  statGrid,
  statCacheBytes,
  statDecode,
  statDecodeRate,
  statGraph,
  statViewport,
  statConnection,
  get currentRun() {
    return currentRun;
  },
  get metadata() {
    return metadata;
  },
  overlaySlots,
  get selectedModelId() {
    return selectedModelId;
  },
  get activeSession() {
    return activeSession;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get planeCacheBytes() {
    return planeCache.bytes;
  },
  get lastDecodeMs() {
    return decodeQueue.lastDecodeMs;
  },
  DECODE_GRAPH_WINDOW_MS,
  DECODE_GRAPH_BUCKET_MS,
  decodeEvents: decodeQueue.decodeEvents,
  decodeRateBytesPerSec: decodeQueue.decodeRateBytesPerSec,
  reducedMotion,
  frameCount,
  formatLead,
  cachedFrameCount,
  get probePanelControl() {
    return probePanelControl;
  },
  formatReadout,
});
const { updateStatsReadout, showContextMenu, hideContextMenu, setStatsVisible, statsVisible, copyDebugInfo, STATS_VISIBLE_KEY } = statsControl;

const probePanelControl = createProbePanel({
  accumulationOn,
  frameLeads,
  map,
  slider,
  timelinePanel,
  sessionOffsetForLead,
  memberOffsetForFrame,
  get manifest() {
    return manifest;
  },
  get currentRun() {
    return currentRun;
  },
  get metadata() {
    return metadata;
  },
  slotSessions,
  get activeSession() {
    return activeSession;
  },
  get activeVariable() {
    return activeVariable;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get initializeSequence() {
    return initializeSequence;
  },
  get generation() {
    return generation;
  },
  set generation(value) {
    generation = value;
  },
  get ready() {
    return ready;
  },
  sessions: sessionRegistry.sessions,
  columns: sessionRegistry.columns,
  planeCache: planeCache.frames,
  get nextRequestId() {
    return decodeQueue.nextRequestId;
  },
  set nextRequestId(value) {
    decodeQueue.nextRequestId = value;
  },
  view,
  formatDate,
  formatCompactDate,
  frameCount,
  frameAxis,
  showingObservations,
  frameOffset,
  frameLeadSeconds,
  frameValidTime,
  probeStampLine,
  probeKey,
  probeVariables,
  stopPlayback,
  modelDomain,
  trySelectFrame,
  get timeline() {
    return timeline;
  },
  segmentLabel,
  variableUi,
  loadVariable: sessionRegistry.load,
  get soundingLoaded() {
    return marksControl.soundingLoaded;
  },
  get airportLoaded() {
    return marksControl.airportLoaded;
  },
  get synopLoaded() {
    return marksControl.synopLoaded;
  },
  get aqLoaded() {
    return marksControl.aqLoaded;
  },
  get alertLayers() {
    return marksControl.alertLayers;
  },
  get riverCase() {
    return overlaysControl.riverCase;
  },
  probeSession,
  memberProbeOffsets,
  onShown: (shown) => crossSection.probeShown(shown),
  syncUrl,
  workbench: workbenchAddress,
});
const { scheduleProbeRender, handleProbeSeries, resolveProbeAlerts, setProbe, soundingSection, seedProbeFromCache, requestAllProbeSeries, ensureProbeSessions, terrainColumnLevels, requestProbeSeries, probeSeriesRequests, probeCorners, probePanel, renderProbe, closeProbe, syncCompareLink } = probePanelControl;

/** The workbench with a place of this run, or null where it has none: it reads
 * a run's own column store, on the site's own pages, and no case. */
function workbenchAddress(place: Omit<WorkbenchPlace, "time">): string | null {
  if (!manifest?.columns || dataBackend !== "zarr" || !LANGUAGE_PATHS || activeCase !== null || requestedCaseId !== null) return null;
  return workbenchUrl(selectedModelId, { ...place, time: metadata && activeFrameIndex !== null ? frameValidTime(activeFrameIndex) : null });
}

/** The vertical cross-section along a line of the map. */
const crossSection = createCrossSectionShell({
  map,
  view,
  sourceDeps: sessionRegistry.section,
  dataBackend,
  capsule: timelinePanel,
  get manifest() {
    return manifest;
  },
  get modelLabel() {
    return FORECAST_MODELS[selectedModelId].label;
  },
  get inCase() {
    return activeCase !== null || requestedCaseId !== null;
  },
  playhead: () => (metadata && activeFrameIndex !== null ? frameValidTime(activeFrameIndex) : null),
  closeProbe,
  workbench: workbenchAddress,
  syncUrl,
  onTool: syncVolumeTools,
});

/** The data card's format readout, the tier's fraction beside it below
 * full resolution. The container's name is a literal the card has always
 * shown; the store's goes through the dictionary like the rest of the
 * card, though as instrument text it reads "Zarr" everywhere. */
function formatReadout(session: Pick<VariableSession, "format" | "tier">): string {
  const name = session.format === "Zarr" ? t("formatZarr") : session.format;
  return session.tier ? `${name} ${session.tier}` : name;
}

/** Sync the data card with one session's delivery state. The card only reads
 * complete for a whole bundle: a narrowed session has every byte its view
 * needs but nowhere near every byte of the file, and the progress bar behind
 * the label counts real bytes. */
function refreshDataCard(session: VariableSession): void {
  updateDownloadProgress(session.bytes, session.totalBytes);
  document.body.classList.remove("is-data-loading");
  dataCard.setAttribute("aria-busy", "false");
  const whole = session.resident && session.residentScope === "bundle";
  dataCard.classList.toggle("is-complete", whole);
  say(preloadState, session.resident ? (whole ? "bundleResident" : "viewportResident") : "streamingOnDemand");
}

/** Handles `progress`/`resident` messages from streaming decode channels. */
function handleStreamMessage(message: StreamMessage): void {
  const session = sessionRegistry.noteStream(message);
  if (!session) return;
  // With the whole bundle local, narrowing to the view buys nothing any more.
  if (message.type === "resident" && session.residentScope === "bundle" && slotSessions().includes(session)) {
    refreshViewportTiles();
  }
  if (activeSession === session) refreshDataCard(session);
}

const printDeps: PrintSheetDeps = { map, credit: sourceCredit, pause: stopPlayback };
printMapSheet(printDeps);

const exportSheetControl = createExportSheet({
  get playbackFps() {
    return playbackFps;
  },
  MP4_SIZE_KEY,
  EXPORT_FORMAT_KEY,
  EXPORT_FPS_KEY,
  map,
  slider,
  exportTrigger,
  exportSheet,
  exportFormatGroup,
  exportSizeGroup,
  exportFpsGroup,
  exportStart,
  exportEnd,
  exportStartValue,
  exportEndValue,
  exportSummary,
  exportProgress,
  exportRun,
  exportPrint,
  exportImage,
  legend,
  printDeps,
  exportRing,
  variableCode,
  variableTitle,
  get windLayer() {
    return windLayer;
  },
  get activeCase() {
    return activeCase;
  },
  get activeVariable() {
    return activeVariable;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get playing() {
    return playing;
  },
  formatDate,
  frameCount,
  isStaticAxis,
  frameHoldMs,
  showingObservations,
  showingDailyRecord,
  formatUtcDay,
  frameValidTime,
  formatLead,
  stopPlayback,
  blendFrames,
  startPlayback,
  trySelectFrame,
});
const { setLoopExportEnabled, attachExportSheet } = exportSheetControl;

function updateTransport(): void {
  playButton.classList.toggle("is-playing", playing);
  const transportLabel = playing ? t("pauseAnimation") : t("playAnimation");
  playButton.setAttribute("aria-label", transportLabel);
  playButton.title = transportLabel;
  playLabel.textContent = playing ? "PAUSE" : "PLAY";
}

/** (Re)start the frame cadence on the frame now on screen, holding it for its
 * own forecast step. */
function restartCadence(index: number): void {
  currentHoldMs = frameHoldMs(index);
  nextFrameAt = performance.now() + currentHoldMs;
}

/** Adopt a playback rate: relabel the button and re-base the cadence so the
 * change lands on the next frame rather than after the interval the old rate
 * already scheduled. `remember` marks it as the viewer's own choice. */
function setPlaybackFps(fps: PlaybackFps, remember: boolean): void {
  playbackFps = fps;
  frameIntervalMs = 1000 / fps;
  speedLabel.textContent = `${fps} FPS`;
  if (playing) restartCadence(activeFrameIndex ?? Number(slider.value));
  if (!remember) return;
  playbackFpsChosen = true;
  try {
    localStorage.setItem(PLAYBACK_FPS_KEY, String(fps));
  } catch {
    // Preference just won't persist.
  }
}

function stopPlayback(): void {
  playing = false;
  if (playbackFrame !== null) {
    window.cancelAnimationFrame(playbackFrame);
    playbackFrame = null;
  }
  updateTransport();
  // Playback throttles the labels; the frame it stopped on gets them now.
  refreshLabels();
  thicknessLabels.refresh();
  syncShadowTime();
}

function advancePlayback(timestamp: number): void {
  playbackFrame = null;
  if (!playing || (!activeVariable && !imageryMode())) return;
  if (timestamp >= nextFrameAt) {
    // Until a frame of this session is on screen there is nothing to advance
    // from: hold on the pending frame instead of walking the slider forward.
    // Advancing here spun the playhead at rAF rate ahead of the decoder, and
    // once the plane cache was eviction-bound (13 resident frames of a
    // 120-frame loop on sflux) the sweep could never land on a still-cached
    // plane — playback never showed a single frame while decodes churned.
    const next = activeFrameIndex === null
      ? Number(slider.value)
      : (activeFrameIndex + 1) % frameCount();
    const shown = trySelectFrame(next);
    if (shown) {
      // Under one hold late is normal rAF quantization: keep the fixed
      // cadence so playback averages exactly the selected rate. Later than
      // that was a decode/network stall — re-base so the following frame
      // waits its whole hold instead of a leftover fraction of one.
      const elapsedHold = currentHoldMs;
      currentHoldMs = frameHoldMs(next);
      nextFrameAt = timestamp - nextFrameAt < elapsedHold
        ? nextFrameAt + currentHoldMs
        : timestamp + currentHoldMs;
    }
    // When the frame is still decoding, hold the current image; the decode
    // completion will pull playback forward without touching opacity.
    lastBlendAt = timestamp;
  } else if (!imageryMode() && timestamp - lastBlendAt >= BLEND_INTERVAL_MS - 1) {
    // A millisecond of slack keeps a 60 Hz display on every other frame
    // rather than skipping to every third on rAF jitter.
    lastBlendAt = timestamp;
    blendTowardNext(timestamp);
  }
  playbackFrame = window.requestAnimationFrame(advancePlayback);
}

/** Between frame steps, sweep the shader blend weight toward the
 * next frame's plane so playback reads as continuous motion. Skipped across
 * the loop seam (last -> first frame is a restart, not a transition) and
 * whenever either plane is not decoded yet — the current image just holds.
 *
 * Wind blends like every other field: its codes mix linearly, and taking the
 * magnitude after the mix is a blend of the two wind vectors rather than of
 * two speeds. */
function blendTowardNext(timestamp: number): void {
  if (activeFrameIndex === null) return;
  const next = activeFrameIndex + 1;
  if (next >= frameCount()) return;
  blendFrames(activeFrameIndex, next, 1 - (nextFrameAt - timestamp) / currentHoldMs);
}

/** Set the primary field, the overlays and the volume `weight` of the way
 * from frame `index` toward `next`; whether the primary's pair was there to
 * blend. The loop exports sample the sweep through this too. */
function blendFrames(index: number, next: number, weight: number): boolean {
  // The reaches and a case's fire marks sweep on the same clock, by valid
  // time on their own axes: a detection appears at its acquisition time.
  if (metadata && (overlaysControl.riverCase || marksControl.fireLayers)) {
    const from = frameValidTime(index);
    const at = from + (frameValidTime(next) - from) * weight;
    overlaysControl.riverCase?.setTime(at);
    if (marksControl.fireLayers?.sweep(at)) {
      fireWind.time = at;
      syncFireWindArrow();
    }
  }
  const session = activeSession;
  const slot = primarySlot();
  if (!session || !slot || !activeVariable) return false;
  if (slot.displayedReal !== session.id) return false;
  let blended = false;
  const current = framePlanes(session, index);
  const upcoming = framePlanes(session, next);
  // One coverage box serves both slots, so a pair decoded for different views
  // (a pan mid-playback) holds the current image instead of blending a plane
  // against another frame's stale bytes.
  const total = accumulationOn(session);
  if (total) {
    const from = totalPlane(session, index, total);
    const to = from ? totalPlane(session, next, total) : null;
    if (from && to && paletteTotals) {
      ensureSlotGrid(slot, session);
      slot.layer.setBlend(from, to, weight, sessionCoverage(session, session.viewTiles));
      blended = true;
    }
  } else if (current && upcoming && session.volume && sameTileRects(current[0]!.tiles, upcoming[0]!.tiles)) {
    volumeLayer?.setRegion(volumeRegion(session));
    volumeLayer?.setBlend(
      current.map((frame) => frame.plane),
      upcoming.map((frame) => frame.plane),
      weight,
    );
    blended = true;
  } else if (current && upcoming && sameTileRects(current[0]!.tiles, upcoming[0]!.tiles)) {
    ensureSlotGrid(slot, session);
    slot.layer.setBlend(
      displayPlane(session, index, current),
      displayPlane(session, next, upcoming),
      weight,
      sessionCoverage(session, current[0]!.tiles),
    );
    blended = true;
  }
  // The lines blend their own pair on the same clock, so at any instant the
  // two slots sit at the same fraction of the step. An overlay still catching
  // up (its plane for this frame not decoded, or not on its axis) holds.
  for (const overlay of overlaySlots()) blendOverlay(overlay, index, next, weight);
  blendVolumeOverlay(index, next, weight);
  return blended;
}

/** Sweep one overlay between the planes it holds for two primary frames,
 * found by lead time on its own axis. Nothing happens unless the overlay is
 * showing exactly the current frame and has the next one cached too. */
function blendOverlay(slot: RasterSlot, index: number, next: number, weight: number): void {
  const session = slot.session;
  if (!session || slot.displayedReal !== session.id) return;
  const offsetA = slotOffsetForFrame(slot, index);
  const offsetB = slotOffsetForFrame(slot, next);
  if (offsetA === null || offsetB === null) return;
  const variables = session.composite ? session.variables : [session.variable];
  const keyA = cacheKey(session, variables[0]!, offsetA);
  if (slot.shownKey !== keyA) return;
  const framesA = variables.map((variable) => planeCache.get(cacheKey(session, variable, offsetA)));
  const framesB = variables.map((variable) => planeCache.get(cacheKey(session, variable, offsetB)));
  const planeA = framesA[0];
  if (!planeA || [...framesA, ...framesB].some((frame) => !frame || !sameTileRects(planeA.tiles, frame.tiles))) return;
  ensureSlotGrid(slot, session);
  // A composite blends its three guns together, as the primary does.
  const planesA = session.composite ? framesA.map((frame) => frame!.plane) : planeA.plane;
  const planesB = session.composite ? framesB.map((frame) => frame!.plane) : framesB[0]!.plane;
  slot.layer.setBlend(planesA, planesB, weight, sessionCoverage(session, planeA.tiles));
}

function startPlayback(): void {
  if ((!activeVariable && !imageryMode()) || slider.disabled || playing || !ready || exportSheetControl.loopExport) return;
  hideError();
  playing = true;
  restartCadence(activeFrameIndex ?? Number(slider.value));
  updateTransport();
  syncShadowTime();
  playbackFrame = window.requestAnimationFrame(advancePlayback);
}

function updateFrameReadout(index: number): void {
  const lead = formatLead(index);
  const valid = frameValidTime(index);
  const caseForecast = showingCaseForecast() && !imageryMode();
  slider.value = String(index);
  slider.setAttribute(
    "aria-valuetext",
    showingDailyRecord()
      ? lead
      : showingObservations()
        ? formatDate(valid)
        : caseForecast
          ? `${formatDate(valid)}, ${lead}`
          : `${lead}, ${formatDate(valid)}`,
  );
  // A case's forecast reads by its valid time, as an observation window
  // does; the lead stays in the tooltip and the accessible value.
  forecastLead.value = caseForecast ? formatClockStamp(valid, displayZone) : lead;
  // A day's picture is a UTC day, not an instant in the display zone; a
  // record's day is named by the readout, and the line beside it counts it.
  validTime.textContent = imageryMode()
    ? `${formatGibsDay(index)} UTC`
    : showingDailyRecord()
      ? `UTC · DAY ${dayOfYear(valid)}`
      : formatDate(valid);
  validTime.dateTime = new Date(valid).toISOString();
  frameTooltip.value = frameStampLine(index);
  // Read by the tooltip and by the track's playhead, so it is set on the
  // capsule both of them sit in.
  timelinePanel.style.setProperty("--frame-progress", `${(index / Math.max(1, frameCount() - 1)) * 100}%`);
  syncRangeBand();
  updateTicks(index);
  updateForecastDay(index);
  scheduleProbeRender();
  syncFrameMarks();
  // The reaches follow the frame asked for, as the readout does, not the
  // one still on screen while it decodes.
  overlaysControl.riverCase?.setTime(valid);
  syncShadowTime(index);
  embedHub?.emitTime();
}

/** The storms, stations, fires and the imagery day, on the frame on screen
 * (`stationTime`). Called with the readout, before a decoded frame lands,
 * and again once it has, or they would trail the field by a step. */
function syncFrameMarks(): void {
  syncTcTime();
  syncStationTime();
  syncGibs();
}

/** Reconfigure a slot's layer for its session's own bundle grid (poster
 * grid, full grid, and variant grids all differ) before showing a real
 * plane of that session. */
function ensureSlotGrid(slot: RasterSlot, session: VariableSession): void {
  if (slot.gridSource === session.metadata) return;
  slot.layer.configureGrid(session.metadata);
  slot.layer.setDomain(modelDomain(session.metadata));
  slot.layer.setBand(slot.band);
  slot.gridSource = session.metadata;
}

/** The footprint a bundle is clipped to: a regional model's own on its map
 * projection, where this bundle's regular grid extends past it (domain.ts);
 * null for every other, a native grid included. A case pins its own model, so
 * this follows whichever is selected. */
function modelDomain(metadata: BundleMetadata): LambertDomain | null {
  return clipDomain(geoGrid(metadata), FORECAST_MODELS[selectedModelId].domain);
}

/** A session's grid for the volume layer, or null with a warning: the layer
 * marches a box aligned to the map's meridians and parallels, which a projected
 * grid's rows and columns are not. */
function volumeGridOf(session: VariableSession): RegularGrid | null {
  const grid = geoGrid(session.metadata);
  if (!grid.projection) return grid;
  console.warn(`volume ${session.id} is on a projected grid, which the volume layer cannot draw`);
  return null;
}

/** Same for the particle layer: adopt the vector session's grid, its u/v
 * quantization and its magnitude ceiling before feeding it planes. */
function ensureWindGrid(session: VariableSession): void {
  if (!windLayer || windLayerGridSource === session.metadata) return;
  // The pair comes off the session's own variables — the file's u and v, in
  // the order its parameter blocks put them.
  const [u, v] = session.variables;
  windLayer.configureGrid(session.metadata, u && v ? [u.id, v.id] : undefined);
  windLayer.setDomain(modelDomain(session.metadata));
  windLayer.setMaxSpeed(sessionMaxMagnitude(session));
  windLayer.setPace(sessionParticlePace(session));
  windLayerGridSource = session.metadata;
}

// The tiles a session decodes for the current view, or null for the whole
// plane. Narrowing only pays where bytes are still being fetched, so it is
// limited to a streaming session that is not resident yet; a downloaded
// bundle has already paid for every byte. Wind narrows like anything else
// while its particle overlay is off: the filled speed field only needs what
// the view shows, but the particles respawn anywhere on the grid, so with
// them on the session takes the whole plane. Each session on screen keeps
// its own answer in `viewTiles`.
function sessionViewportTiles(session: VariableSession): TileRect[] | null {
  if (!session.tiles || !session.streaming) return null;
  if (session.resident && session.residentScope === "bundle") return null;
  if (session.vector && view.particles) return null;
  if (isCompositeInput(session)) return null;
  // A ray may cross any part of the volume, so it is held whole — or, in a
  // close-up, exactly the box's tiles, which the volume is clipped to.
  // The close-up is the primary's alone; an overlaid volume is held whole.
  if (session.volume) {
    return volumeFocus && session === activeSession ? viewportTileRects(session.metadata, session.tiles, volumeFocus, 0) : null;
  }
  const bounds = map.getBounds();
  return viewportTileRects(session.metadata, session.tiles, {
    west: bounds.getWest(),
    east: bounds.getEast(),
    south: bounds.getSouth(),
    north: bounds.getNorth(),
  });
}

/** Recompute the view's tiles after a pan, a zoom, or a session change, for
 * every session on screen. A plane already decoded for a wider set stays
 * valid; anything narrower is re-requested by the frame retry below. */
function refreshViewportTiles(): void {
  requestColumnFrame();
  let changed = false;
  for (const session of slotSessions()) {
    const next = sessionViewportTiles(session);
    if (sameTileRects(next, session.viewTiles)) continue;
    session.viewTiles = next;
    changed = true;
    // The window is keyed by its first hour alone, so force the next send.
    planeCache.forgetSession(session.key);
    if (session.resident && session.residentScope === "viewport") {
      // The view moved, so what it needs is no longer all local.
      session.resident = false;
      if (session === activeSession) refreshDataCard(session);
    }
  }
  if (!changed) return;
  updateStatsReadout();
  const target = requestedFrameIndex ?? activeFrameIndex;
  if (target !== null) trySelectFrame(target);
}

// The resolution tier follows the camera. A session picks its rung when it
// opens, against the zoom and the share of the grid in view at that
// moment; a session opened on a storm at the full tier and then zoomed out
// to the whole disk would otherwise decode nine million cells a plane for
// the rest of its life, and one opened zoomed out would stay coarse over
// the storm. So once the camera rests, the primary session's rung is
// weighed again (`settleBundleVariant`, with a dead band against a camera
// resting on a boundary) and, when it should change, a session at the new
// rung is opened beside the old one, takes its place under the bundle id,
// and the old one is disposed: its frame stays on screen until the first
// frame of the new one is decoded, so the swap shows as a change of detail,
// never as a blank. Overlays take their rung once at open
// (`overlayResolutionPreference`: the smallest, or the full grid when the
// grid is coarse enough that the smallest has nothing left to draw), so an
// overlay opened on a coarse grid's full tier is never weighed again and
// so never drops off it while the view is what it is. The members of a
// geostationary mosaic are not overlays: the disks are one picture, so
// they all take the rung the primary is weighed to (`mosaicBudget` shares
// the budget between them) and follow it when it moves.

const RETIER_SETTLE_MS = 400;
let retierTimer: ReturnType<typeof setTimeout> | null = null;
let retiering = false;
let retierAgain = false;

/** Weigh the primary's tier again once the camera has rested. */
function scheduleRetier(): void {
  if (retierTimer !== null) clearTimeout(retierTimer);
  retierTimer = setTimeout(() => {
    retierTimer = null;
    void retierPrimary();
  }, RETIER_SETTLE_MS);
}

function sameTier(a: VariantDescriptor | null, b: VariantDescriptor | null): boolean {
  return (a?.width ?? null) === (b?.width ?? null);
}

/** End a session the view no longer holds: its worker, its planes in the
 * cache, and every entry keyed by it. Its buffers are not recycled — the
 * worker they belong to is gone. */
function disposeSession(session: VariableSession): void {
  sessionRegistry.release(session);
  planeCache.dropSession(session);
  decodeQueue.dropSession(session);
  vectorPlanes.clear();
  updateCacheReadout();
}

async function retierPrimary(): Promise<void> {
  const session = activeSession;
  if (!session || !manifest || !ready || switchingVariable) return;
  if (retiering) {
    retierAgain = true;
    return;
  }
  if (sessionRegistry.loading(session.id)) return;
  const descriptor = manifest.bundles.find((bundle) => bundle.variable === session.id);
  if (!descriptor?.variants?.length) return;
  const wanted = settleBundleVariant(
    session.variant,
    descriptor.variants,
    neededGridWidth(),
    slowConnection(),
    primaryResolutionPreference(session.id),
    bundleLongitudeSpan(descriptor),
    mosaicBudget(
      session.id,
      volumeBudget(session.id, bundleVariantBudget(descriptor, manifest.bundles), geoGrid(session.metadata)),
    ),
  );
  if (sameTier(wanted, session.variant)) return;
  retiering = true;
  const sequence = initializeSequence;
  try {
    const replacement = await sessionRegistry.load(session.id, sequence, "primary", null, { replace: true, tier: wanted });
    if (sequence !== initializeSequence) return;
    // Whatever the view did meanwhile, the replacement now stands under
    // the bundle id, and the session it replaced is nowhere else.
    if (sessionRegistry.sessions.get(session.id) === replacement) disposeSession(session);
    if (activeSession !== session) return;
    const wasPlaying = playing;
    stopPlayback();
    applyVariable(replacement);
    if (wasPlaying && !reducedMotion.matches) startPlayback();
  } catch (error) {
    if (sequence !== initializeSequence) return;
    if (error instanceof DOMException && error.name === "AbortError") return;
    // Diagnostics stay English: the session on screen keeps working at
    // the rung it has.
    console.warn(`retier: ${session.id} not reopened:`, error instanceof Error ? error.message : error);
  } finally {
    retiering = false;
    if (retierAgain) {
      retierAgain = false;
      scheduleRetier();
    }
  }
}

/** The plane cached under `key`, but only if it covers the session's current
 * view. A plane decoded for a viewport that has since moved is not a hit. */
function cachedFrame(key: string, session: VariableSession): DecodedFrame | undefined {
  const frame = planeCache.get(key);
  return frame && coversTiles(frame.tiles, session.viewTiles) ? frame : undefined;
}

/** Every plane one frame of this session needs, straight out of the cache —
 * the u/v pair for wind, one plane otherwise — or null when any is missing.
 * A pair decoded for different tile sets is refused too: the two channels
 * share one coverage box, and the wider of them would be read from stale
 * bytes outside the narrower one. */
function framePlanes(session: VariableSession, index: number): DecodedFrame[] | null {
  const hour = frameOffset(index);
  const planes: DecodedFrame[] = [];
  for (const variable of session.variables) {
    const frame = planeCache.get(cacheKey(session, variable, hour));
    if (!frame) return null;
    if (planes.length > 0 && !sameTileRects(planes[0]!.tiles, frame.tiles)) return null;
    planes.push(frame);
  }
  return planes;
}

/** Interleaved wind planes, keyed by the frame they belong to. Packing a
 * 1440x721 pair copies two megabytes, and a blend sweep asks for the same
 * two frames on every animation frame, so the result is kept and reused as
 * long as it was built from the very planes still in the cache. Four is the
 * blend's two plus the step moving onto the next pair. A composite is never
 * packed: its guns go to the layer as the three planes they are. */
const vectorPlanes = new Map<string, { sources: Uint8Array[]; packed: Uint8Array }>();
const VECTOR_PLANE_CACHE = 4;

/** The bytes the scalar layer draws for one frame: the plane itself for a
 * scalar session; for wind the u/v pair interleaved into one RG plane — u
 * codes in red, v in green, the same packing the particle layer builds for
 * its own texture, which is what the layer's magnitude mode reads; and for
 * a composite the three guns as the three planes the decoder made, which
 * its composite mode uploads as three textures. */
function displayPlane(session: VariableSession, index: number, planes: DecodedFrame[]): FramePlanes {
  if (session.composite && planes.length >= 3) return planes.slice(0, 3).map((frame) => frame.plane);
  const channels = session.vector && planes.length >= 2 ? 2 : 1;
  if (channels === 1) return planes[0]!.plane;
  const key = cacheKey(session, session.variables[0]!, frameOffset(index));
  const sources = planes.slice(0, channels).map((frame) => frame.plane);
  const held = vectorPlanes.get(key);
  if (held && held.sources.length === sources.length && held.sources.every((plane, at) => plane === sources[at])) {
    return held.packed;
  }
  const length = sources[0]!.length;
  const packed = new Uint8Array(length * channels);
  for (let channel = 0; channel < channels; channel += 1) {
    const source = sources[channel]!;
    for (let cell = 0; cell < length; cell += 1) packed[cell * channels + channel] = source[cell]!;
  }
  vectorPlanes.set(key, { sources, packed });
  // Oldest first, and never the one just built.
  while (vectorPlanes.size > VECTOR_PLANE_CACHE) {
    const oldest = vectorPlanes.keys().next().value;
    if (oldest === undefined || oldest === key) break;
    vectorPlanes.delete(oldest);
  }
  return packed;
}

/** Show the frame if every needed plane is decoded (one for scalars, the u/v
 * pair for wind); otherwise request the missing decodes. */
function trySelectFrame(index: number): boolean {
  // The imagery dataset has no planes to wait on: the day is the picture.
  if (imageryMode()) {
    if (!metadata) return false;
    requestedFrameIndex = index;
    activeFrameIndex = index;
    updateFrameReadout(index);
    return true;
  }
  const session = activeSession;
  const slot = primarySlot();
  if (!session || !slot || !layersAdded) return false;
  const hour = frameOffset(index);
  requestedFrameIndex = index;
  updateFrameReadout(index);
  planeCache.sendPrefetchWindow(index);
  const total = accumulationOn(session);
  if (total) return total.range ? trySelectRange(session, slot, index, total, total.range) : trySelectTotal(session, slot, index, total);
  totalShownKeys = [];
  rangeWanted = new Set();
  const keys = session.variables.map((variable) => cacheKey(session, variable, hour));
  const planes = keys.map((key) => cachedFrame(key, session));
  if (planes.every((plane) => plane !== undefined)) {
    // Refresh LRU positions, then swap textures — no opacity involved.
    for (const [position, key] of keys.entries()) {
      planeCache.refresh(key, planes[position]!);
    }
    ensureSlotGrid(slot, session);
    if (session.volume) {
      volumeLayer?.setRegion(volumeRegion(session));
      volumeLayer?.setFrame(planes.map((plane) => plane!.plane));
    } else if (session.composite) {
      // One coverage box serves the three guns, so it has to be a box all
      // three planes hold: their own tiles when they agree, the view's
      // otherwise — cachedFrame has already proved every plane covers that.
      const agreed = planes.every((plane) => sameTileRects(planes[0]!.tiles, plane!.tiles));
      const tiles = agreed ? planes[0]!.tiles : session.viewTiles;
      slot.layer.setFrame(displayPlane(session, index, planes as DecodedFrame[]), sessionCoverage(session, tiles));
    } else if (session.vector) {
      // One coverage box serves both channels, so it has to be a box both
      // planes hold: their own tiles when the pair agrees, and the view's
      // otherwise — cachedFrame has already proved every plane covers that.
      const tiles = sameTileRects(planes[0]!.tiles, planes[1]!.tiles) ? planes[0]!.tiles : session.viewTiles;
      slot.layer.setFrame(displayPlane(session, index, planes as DecodedFrame[]), sessionCoverage(session, tiles));
      // The particles respawn anywhere on the grid, so they can only run on
      // whole planes. A narrowed session draws the field alone until the
      // overlay is switched back on and widens the session again.
      if (windLayer && planes.every((plane) => plane!.tiles === null)) {
        ensureWindGrid(session);
        windLayer.setWindPlanes(planes[0]!.plane, planes[1]!.plane);
      }
    } else {
      if (slot === primarySlot()) syncPrimaryPalette(slot, session, false);
      slot.layer.setFrame(planes[0]!.plane, sessionCoverage(session, planes[0]!.tiles));
      if (slot === slots.lines) scheduleLabels(planes[0]!, false);
    }
    slot.displayedReal = session.id;
    slot.shownKey = keys[0]!;
    slot.shownGuns = [];
    frameShown(index);
    return true;
  }
  // Track the first missing plane; when it arrives the frame is retried,
  // which walks desiredKey to the next still-missing plane (if any).
  decodeQueue.desiredKey = keys.find((_, position) => planes[position] === undefined) ?? null;
  for (const [position] of keys.entries()) {
    if (planes[position] !== undefined) continue;
    decodeQueue.request(session, session.variables[position]!, hour);
  }
  frameMissing(index);
  return false;
}

/** Show the precipitation total for frame `index` if every frame of its
 * window is decoded; otherwise ask for the missing ones, newest first, and
 * keep the picture on screen meanwhile. */
function trySelectTotal(session: VariableSession, slot: RasterSlot, index: number, on: TotalOn): boolean {
  const terms = totalTerms(session, index, on);
  totalShownKeys = terms.map((term) => term.key);
  const plane = totalPlane(session, index, on);
  if (plane) {
    for (const term of terms) {
      const frame = planeCache.get(term.key)!;
      planeCache.refresh(term.key, frame);
    }
    showTotalPlane(session, slot, index, plane);
    return true;
  }
  const missing = terms.filter((term) => !cachedFrame(term.key, session)).reverse();
  decodeQueue.desiredKey = missing[0]?.key ?? null;
  for (const term of missing) decodeQueue.request(session, session.variable, term.hour);
  frameMissing(index);
  return false;
}

function showTotalPlane(session: VariableSession, slot: RasterSlot, index: number, plane: Uint8Array): void {
  ensureSlotGrid(slot, session);
  syncPrimaryPalette(slot, session, true);
  slot.layer.setFrame(plane, sessionCoverage(session, session.viewTiles));
  slot.displayedReal = session.id;
  slot.shownKey = cacheKey(session, session.variable, frameOffset(index));
  slot.shownGuns = [];
  frameShown(index);
}

/** Show the total over a fixed range once every frame of it has been
 * added to its sum; meanwhile add the ones decoded for the view, ask for
 * the rest oldest first, and keep the picture on screen. The playhead
 * moves the overlays, not the total. */
function trySelectRange(
  session: VariableSession,
  slot: RasterSlot,
  index: number,
  on: TotalOn,
  range: { from: number; to: number },
): boolean {
  totalShownKeys = [];
  const grid = session.metadata.grid;
  const cells = grid.width * grid.height;
  const identity = rangeIdentity(session, range);
  let sum = rangeSums.get(session);
  if (!sum || sum.identity !== identity || sum.cells !== cells) {
    sum = new RangeSum(session.variable, identity, cells);
    rangeSums.set(session, sum);
  }
  const terms = totalTerms(session, index, on);
  for (const term of terms) {
    if (sum.has(term.key)) continue;
    const frame = cachedFrame(term.key, session);
    if (frame) sum.add(term.key, frame.plane, term.hours);
  }
  const added = sum;
  const missing = terms.filter((term) => !added.has(term.key));
  rangeWanted = new Set(missing.map((term) => term.key));
  syncRangeBand(terms.length > 0 ? sum.count / terms.length : 1);
  if (missing.length === 0) {
    showTotalPlane(session, slot, index, sum.plane());
    return true;
  }
  decodeQueue.desiredKey = missing[0]!.key;
  // The queue holds back what is over its in-flight cap; each landing
  // comes back here and asks for the next.
  for (const term of missing.slice(0, 2 * (RANGE_PIPELINE + 1))) decodeQueue.request(session, session.variable, term.hour);
  frameMissing(index);
  return false;
}

/** What follows a primary frame going on screen: the overlays, derived
 * layers and marks catch up to it, and the frames after it are asked for. */
function frameShown(index: number): void {
  activeFrameIndex = index;
  decodeQueue.desiredKey = null;
  syncFrameMarks();
  // The overlays follow the frame that is actually on screen, not the one
  // asked for: a line chart of one hour over a field of another would be
  // the wrong picture, whichever of the two were ahead.
  for (const overlay of overlaySlots()) trySelectOverlayFrame(overlay, index);
  trySelectVolumeOverlay(index);
  trySelectComposite(index);
  trySelectFireDerived(index);
  trySelectThickness(index);
  trySelectFireWind(index);
  requestColumnFrame();
  prefetchNext(index);
  crossSection.frameShown();
}

/** While a primary frame is still decoding: the overlays' planes for it
 * are asked for now too, after the primary's, so they are as likely to be
 * there when it lands. */
function frameMissing(index: number): void {
  for (const overlay of overlaySlots()) requestOverlayDecode(overlay, index);
  requestVolumeOverlayDecode(index);
}

/** The overlay's frame offset for a primary frame, or null when its axis has
 * no frame at that lead time. */
function overlayOffset(slot: RasterSlot, index: number): number | null {
  return slotOffsetForFrame(slot, index);
}

/** Show an overlay's plane for the primary frame at `index` if it is
 * decoded; otherwise keep what it has and ask for the plane. A frame that is
 * not on the overlay's axis at all hides the slot: "not decoded yet" and
 * "does not exist" are different — the first is a slightly old chart, the
 * second would be a chart of another hour drawn over this one. */
function trySelectOverlayFrame(slot: RasterSlot, index: number): void {
  const session = slot.session;
  if (!session) return;
  const offset = overlayOffset(slot, index);
  if (offset === null) {
    slot.layer.setVisible(false);
    slot.wantedKey = null;
    if (slot === slots.lines) clearLabels();
    if (slot.role === "phase") syncPrecipPhase(index);
    return;
  }
  // A composite (a member of the satellite mosaic showing true colour or
  // dust RGB) is three planes, one per gun, and the layer takes them only
  // together; anything else on an overlay is one plane.
  const variables = session.composite ? session.variables : [session.variable];
  const keys = variables.map((variable) => cacheKey(session, variable, offset));
  const frames = keys.map((key) => cachedFrame(key, session));
  const missing = keys.findIndex((_, at) => !frames[at]);
  if (missing >= 0) {
    // The slot waits on one key at a time: the decode that lands it
    // comes back here and asks for the next.
    slot.wantedKey = keys[missing]!;
    for (const [at, variable] of variables.entries()) {
      if (!frames[at]) decodeQueue.request(session, variable, offset);
    }
    return;
  }
  for (const [at, key] of keys.entries()) {
    planeCache.refresh(key, frames[at]!);
  }
  const frame = frames[0]!;
  ensureSlotGrid(slot, session);
  if (session.composite) {
    const agreed = frames.every((plane) => sameTileRects(frame.tiles, plane!.tiles));
    const planes = frames.map((plane) => plane!.plane);
    slot.layer.setFrame(planes, sessionCoverage(session, agreed ? frame.tiles : session.viewTiles));
  } else {
    slot.layer.setFrame(frame.plane, sessionCoverage(session, frame.tiles));
  }
  slot.layer.setVisible(true);
  slot.displayedReal = session.id;
  slot.shownKey = keys[0]!;
  slot.shownGuns = keys.slice(1);
  slot.wantedKey = null;
  if (slot === slots.lines) scheduleLabels(frame, false);
  if (slot.role === "phase") syncPrecipPhase(index);
}

/** Ask for an overlay's plane for a primary frame without showing anything. */
function requestOverlayDecode(slot: RasterSlot, index: number): void {
  const session = slot.session;
  const offset = overlayOffset(slot, index);
  if (!session || offset === null) return;
  for (const variable of session.composite ? session.variables : [session.variable]) {
    if (!cachedFrame(cacheKey(session, variable, offset), session)) decodeQueue.request(session, variable, offset);
  }
}

/** The cache keys of every level of the overlaid volume at the primary's
 * frame `index`, with the frame offset they are at; null when its axis has
 * no frame at that lead time. */
function volumeOverlayFrame(session: VariableSession, index: number): { offset: number; keys: string[] } | null {
  const offset = sessionOffsetForLead(session, frameLeadSeconds(index));
  if (offset === null) return null;
  return { offset, keys: session.variables.map((variable) => cacheKey(session, variable, offset)) };
}

/** Show the overlaid volume's frame for the primary frame at `index` when
 * every level of it is decoded; otherwise keep what is on screen and ask
 * for the missing levels, whose arrival retries this. A lead time the
 * volume's axis lacks hides it, as it hides the lines. */
function trySelectVolumeOverlay(index: number): void {
  const session = volumeOverlaySession();
  if (!session || !volumeLayer) return;
  volumeOverlay.wantedKeys.clear();
  const frame = volumeOverlayFrame(session, index);
  if (!frame) {
    volumeLayer.setVisible(false);
    volumeOverlay.shownKeys = [];
    return;
  }
  // Whole planes only: a ray may cross any column of the box.
  const planes = frame.keys.map((key) => {
    const plane = planeCache.get(key);
    return plane && plane.tiles === null ? plane : undefined;
  });
  let complete = true;
  for (const [position, key] of frame.keys.entries()) {
    if (planes[position]) continue;
    complete = false;
    volumeOverlay.wantedKeys.add(key);
    decodeQueue.request(session, session.variables[position]!, frame.offset);
  }
  if (!complete) return;
  for (const [position, key] of frame.keys.entries()) {
    planeCache.refresh(key, planes[position]!);
  }
  volumeLayer.setFrame(planes.map((plane) => plane!.plane));
  volumeLayer.setVisible(true);
  volumeOverlay.shownKeys = frame.keys;
}

/** Ask for the overlaid volume's levels at a primary frame without showing
 * anything. */
function requestVolumeOverlayDecode(index: number): void {
  const session = volumeOverlaySession();
  if (!session) return;
  const frame = volumeOverlayFrame(session, index);
  if (!frame) return;
  for (const [position, key] of frame.keys.entries()) {
    if (planeCache.get(key)?.tiles !== null) decodeQueue.request(session, session.variables[position]!, frame.offset);
  }
}

/** Sweep the overlaid volume between its frames for two primary frames,
 * on the primary's clock, when it is showing exactly the first and holds
 * every level of the second. */
function blendVolumeOverlay(index: number, next: number, weight: number): void {
  const session = volumeOverlaySession();
  if (!session || !volumeLayer) return;
  const a = volumeOverlayFrame(session, index);
  const b = volumeOverlayFrame(session, next);
  if (!a || !b || volumeOverlay.shownKeys.length !== a.keys.length) return;
  if (!a.keys.every((key, position) => volumeOverlay.shownKeys[position] === key)) return;
  const planesA = a.keys.map((key) => planeCache.get(key));
  const planesB = b.keys.map((key) => planeCache.get(key));
  if ([...planesA, ...planesB].some((plane) => !plane || plane.tiles !== null)) return;
  volumeLayer.setBlend(
    planesA.map((plane) => plane!.plane),
    planesB.map((plane) => plane!.plane),
    weight,
  );
}

/** Frames decoded ahead of the playhead during playback. One is not enough:
 * a single slow decode (byte-budget eviction forces perpetual re-decodes on
 * long loops) then stalls the very next frame step. A small pipeline absorbs
 * that jitter; the inflight cap in decodeQueue.request still bounds worker load. */
const PLAYBACK_DECODE_AHEAD = 3;

function prefetchNext(index: number): void {
  const session = activeSession;
  if (!session || !playing) return;
  for (let step = 1; step <= PLAYBACK_DECODE_AHEAD; step += 1) {
    const frame = (index + step) % frameCount();
    const hour = frameOffset(frame);
    const total = accumulationOn(session);
    if (total && !total.range) {
      for (const term of totalTerms(session, frame, total)) {
        if (!cachedFrame(term.key, session)) decodeQueue.request(session, session.variable, term.hour);
      }
    }
    for (const variable of session.variables) {
      const key = cacheKey(session, variable, hour);
      if (!cachedFrame(key, session)) decodeQueue.request(session, variable, hour);
    }
    for (const overlay of overlaySlots()) requestOverlayDecode(overlay, frame);
    requestVolumeOverlayDecode(frame);
    for (const input of compositeSessions()) requestCompositeDecode(input, frame);
  }
}

/** Every key a layer on screen draws, which the plane cache's eviction
 * spares: the blend path may still sample them, and wind keeps a u/v pair
 * displayed. */
function displayedKeys(): Set<string> {
  const displayedKeys = new Set<string>();
  if (activeSession && activeFrameIndex !== null) {
    for (const variable of activeSession.variables) {
      displayedKeys.add(cacheKey(activeSession, variable, frameOffset(activeFrameIndex)));
    }
  }
  for (const overlay of overlaySlots()) {
    if (overlay.shownKey !== null) displayedKeys.add(overlay.shownKey);
    for (const gun of overlay.shownGuns) displayedKeys.add(gun);
  }
  for (const shown of totalShownKeys) displayedKeys.add(shown);
  for (const shown of composite.shownKeys) displayedKeys.add(shown);
  for (const shown of fireDerived.shownKeys) displayedKeys.add(shown);
  for (const shown of thickness.shownKeys) displayedKeys.add(shown);
  for (const shown of fireWind.shownKeys) displayedKeys.add(shown);
  for (const shown of volumeOverlay.shownKeys) displayedKeys.add(shown);
  return displayedKeys;
}

/** A landed plane's readers that keep a copy or a cell of it, before
 * eviction can recycle it back into the worker. */
function planeArrived(session: VariableSession, variable: BundleVariable, plane: Uint8Array, message: DecodedFrameMessage): void {
  if (reliefControl.relief?.session === session && !message.tiles) acceptReliefPlane(session, plane);
  acceptColumnPlane(session, message.frameOffset, plane);
  // The probe reads its cell here: one byte is kept, never the plane.
  if (probePanelControl.probe && probePanelControl.probe.sample(session.metadata, probeKey(session, variable), message.frameOffset, plane)) {
    scheduleProbeRender();
  }
}

/** What a landed plane puts on screen. */
function frameLanded(key: string, frameOffset: number, wanted: boolean): void {
  // Any frame of the range on screen is added as it lands, the one asked
  // for or not: the range does not keep its planes.
  if (rangeWanted.has(key) && activeVariable && requestedFrameIndex !== null) {
    const shown = trySelectFrame(requestedFrameIndex);
    if (shown && playing) restartCadence(requestedFrameIndex);
    return;
  }
  // Display only the newest requested target; stale decodes stay cached.
  if (wanted && activeVariable) {
    // A total's missing plane is another frame of the window than the one
    // asked for.
    const index =
      accumulationOn() && requestedFrameIndex !== null ? requestedFrameIndex : frameIndexForOffset(frameOffset);
    if (index < 0) return;
    const shown = trySelectFrame(index);
    // A stalled playhead resumes here, off the decode completion, so restart
    // the cadence too: without this the next rAF tick sees a long-expired
    // deadline and steps again immediately — the fast half of the visible
    // fast/slow playback jitter.
    if (shown && playing) restartCadence(index);
    return;
  }
  // An overlay's plane for the frame on screen: swap it in now.
  for (const overlay of overlaySlots()) {
    if (overlay.wantedKey === key && activeFrameIndex !== null) trySelectOverlayFrame(overlay, activeFrameIndex);
  }
  if (volumeOverlay.wantedKeys.has(key) && activeFrameIndex !== null) trySelectVolumeOverlay(activeFrameIndex);
  if (composite.wantedKeys.has(key) && activeFrameIndex !== null) trySelectComposite(activeFrameIndex);
  if (fireDerived.wantedKeys.has(key) && activeFrameIndex !== null) trySelectFireDerived(activeFrameIndex);
  if (thickness.wantedKeys.has(key) && activeFrameIndex !== null) trySelectThickness(activeFrameIndex);
  if (fireWind.wantedKeys.has(key) && activeFrameIndex !== null) trySelectFireWind(activeFrameIndex);
}

/** The track's geometry for the axis on screen: which frames carry a tick
 * and how the strip under them is divided (`timeline.ts`). Recomputed
 * whenever the axis, the track's width, the locale or the display zone
 * changes — the last two because the strip's segments are months, and which
 * month an instant falls in is a question about a zone. */
let timeline: TimelinePlan = { long: false, ticks: [], segments: [] };

/** The playhead has passed every tick standing on a frame at or before it. */
function updateTicks(selected: number): void {
  const ticks = timeline.ticks;
  [...tickMarks.children].forEach((element, position) =>
    element.classList.toggle("is-active", (ticks[position]?.index ?? position) <= selected),
  );
}

/** Rebuild the ticks, the strip and the marks' active state from the axis.
 * One entry point for all of it: the two strips are laid out from a single
 * plan, so they cannot disagree about where a boundary is. */
function buildTimeline(): void {
  const axis = frameAxis();
  timeline = timelinePlan({
    leadSeconds: axis.map((_, index) => frameLeadSeconds(index)),
    runTime: metadata ? Date.parse(metadata.runTime) : 0,
    trackWidth: forecastDays.clientWidth || 680,
    monthKey: (validTime) => monthKey(validTime, displayZone),
  });
  buildTicks();
  buildForecastDays();
  updateTicks(activeFrameIndex ?? Number(slider.value));
  placeNowMark();
}

/** On a nowcast, a hairline where the clock falls on the track: frames to
 * its right are the near future. The ticks are spaced by index, so the
 * mark sits between the two frames that straddle now, in proportion to
 * their valid times. Hidden on every other dataset and whenever now is
 * outside the window. */
function placeNowMark(): void {
  const count = metadata ? frameCount() : 0;
  const now = Date.now();
  let position: number | null = null;
  if (showingNowcast() && count > 1) {
    for (let index = 0; index < count - 1; index += 1) {
      const from = frameValidTime(index);
      const to = frameValidTime(index + 1);
      if (now >= from && now <= to) {
        position = index + (to > from ? (now - from) / (to - from) : 0);
        break;
      }
    }
  }
  trackNow.hidden = position === null;
  if (position !== null) trackNow.style.left = `${((position / (count - 1)) * 100).toFixed(2)}%`;
}

/** A drag on the track while a range is the total. `span` drags out a new
 * range, or moves one end, from `anchor`; `move` slides the whole range by
 * the frames between where it was grabbed and where the pointer is now.
 * Either waits (null) until the slider has taken the pointer's frame, and
 * `end` / `at` stay null until the pointer has moved off it. */
type RangeDrag =
  | { mode: "span"; anchor: number | null; end: number | null }
  | { mode: "move"; grab: number | null; at: number | null; range: { from: number; to: number } };
let rangeDrag: RangeDrag | null = null;

/** The pointer that grabs a range's end within this many pixels moves that
 * end; inside the band it moves the whole range; anywhere else it drags
 * out a new one. */
const RANGE_EDGE_PX = 10;

/** What a press at `clientX` on the track would grab of the range on
 * screen: one of its ends (the other is the anchor), its body, or nothing. */
function rangeGrip(
  clientX: number,
  range: { from: number; to: number },
): { kind: "end"; anchor: number } | { kind: "body" } | null {
  const rect = slider.getBoundingClientRect();
  const last = Math.max(1, frameCount() - 1);
  const x = clientX - rect.left;
  const from = (range.from / last) * rect.width;
  const to = (range.to / last) * rect.width;
  if (Math.abs(x - from) <= RANGE_EDGE_PX) return { kind: "end", anchor: range.to };
  if (Math.abs(x - to) <= RANGE_EDGE_PX) return { kind: "end", anchor: range.from };
  return x > from && x < to ? { kind: "body" } : null;
}

/** While a range is the total on screen, pressing the track starts a drag:
 * on one of its ends, that end moves; inside it, the whole range slides,
 * keeping its length in hours; elsewhere a new range runs from there. A
 * press that does not move only moves the playhead. */
function startRangeDrag(event: PointerEvent): void {
  rangeDrag = null;
  const range = accumulationOn()?.range;
  if (!range) return;
  const grip = rangeGrip(event.clientX, range);
  const drag: RangeDrag =
    grip?.kind === "body"
      ? { mode: "move", grab: null, at: null, range: { ...range } }
      : { mode: "span", anchor: grip?.kind === "end" ? grip.anchor : null, end: null };
  rangeDrag = drag;
  // A press on the thumb itself moves no value, so no input says where it
  // started: read it once the press has been handled.
  setTimeout(() => {
    if (rangeDrag !== drag) return;
    if (drag.mode === "move") drag.grab ??= Number(slider.value);
    else drag.anchor ??= Number(slider.value);
  }, 0);
}

function extendRangeDrag(): void {
  const drag = rangeDrag;
  if (!drag) return;
  const value = Number(slider.value);
  if (drag.mode === "move") {
    if (drag.grab === null) drag.grab = value;
    else drag.at = value;
  } else if (drag.anchor === null) drag.anchor = value;
  else drag.end = value;
  syncRangeBand();
}

/** `range` slid by `delta` frames, its length kept in hours (the axis may
 * coarsen past a lead, so not in frames) and held inside the axis. */
function slidRange(range: { from: number; to: number }, delta: number): { from: number; to: number } | null {
  const last = frameCount() - 1;
  if (last < 1) return null;
  const span = frameLeadSeconds(range.to) - frameLeadSeconds(range.from);
  let from = Math.max(0, Math.min(last, range.from + delta));
  let to = nearestFrameIndex(frameLeadSeconds(from) + span);
  if (frameLeadSeconds(from) + span > frameLeadSeconds(last)) {
    to = last;
    from = nearestFrameIndex(frameLeadSeconds(last) - span);
  }
  if (from >= to) from = Math.max(0, to - 1);
  return from < to ? { from, to } : null;
}

/** The range a drag in progress would set, or null while it sets none. */
function draggedRange(): { from: number; to: number } | null {
  const drag = rangeDrag;
  if (!drag) return null;
  if (drag.mode === "move") {
    return drag.grab !== null && drag.at !== null && drag.at !== drag.grab ? slidRange(drag.range, drag.at - drag.grab) : null;
  }
  return drag.anchor !== null && drag.end !== null && drag.end !== drag.anchor
    ? { from: Math.min(drag.anchor, drag.end), to: Math.max(drag.anchor, drag.end) }
    : null;
}

function endRangeDrag(): void {
  const range = draggedRange();
  rangeDrag = null;
  if (range) {
    setAccumulation({ type: "range", from: frameValidTime(range.from), to: frameValidTime(range.to) });
    return;
  }
  syncRangeBand();
}

/** The track's cursor over a range: a hand over its body, the resize
 * arrows on its ends, the slider's own anywhere else. */
function syncRangeCursor(event: PointerEvent): void {
  if (rangeDrag?.mode === "move") {
    slider.style.cursor = "grabbing";
    return;
  }
  const range = accumulationOn()?.range;
  const grip = range ? rangeGrip(event.clientX, range) : null;
  slider.style.cursor = grip?.kind === "body" ? "grab" : grip?.kind === "end" ? "col-resize" : "";
}

/** How much of the range on screen is summed, kept for the band between
 * the calls that know it. */
let rangeProgress = 1;

/** The band over the track that marks the range on screen — or the one
 * being dragged out — filled as far as its frames have been summed. */
function syncRangeBand(progress?: number): void {
  if (progress !== undefined) rangeProgress = progress;
  const shown = accumulationOn()?.range ?? null;
  const dragged = draggedRange();
  const range = dragged ?? shown;
  trackRange.hidden = range === null;
  if (!range) return;
  const last = Math.max(1, frameCount() - 1);
  trackRange.style.left = `${((range.from / last) * 100).toFixed(2)}%`;
  trackRange.style.width = `${(((range.to - range.from) / last) * 100).toFixed(2)}%`;
  trackRange.classList.toggle("is-dragging", dragged !== null);
  trackRange.style.setProperty("--range-progress", `${((dragged ? 1 : rangeProgress) * 100).toFixed(1)}%`);
}

/** One `<i>` per tick. On an axis of days that is one per frame, with the
 * full height on a day boundary; on a seasonal one it is one per day, full
 * height on the first of each month — a thousand hairlines in seven hundred
 * pixels is a smear, and it would also cost a class toggle apiece on every
 * step of the playhead. */
function buildTicks(): void {
  tickMarks.replaceChildren();
  for (const tick of timeline.ticks) {
    const element = document.createElement("i");
    element.className = tick.major ? "major" : "";
    tickMarks.append(element);
  }
}

/** The track before a run has loaded: an hourly axis of the default length,
 * so the capsule is a track rather than an empty box while the manifest is
 * in flight. Ticks only — there is no run time yet to name a day by. */
function buildPlaceholderTicks(): void {
  const plan = timelinePlan({
    leadSeconds: [...Array(FRAME_COUNT).keys()].map((index) => index * HOUR_SECONDS),
    runTime: 0,
    trackWidth: forecastDays.clientWidth || 680,
  });
  timeline = { ...plan, segments: [] };
  buildTicks();
}

/** The label a strip segment carries: a weekday and day of month on a day
 * boundary, the month's own name on a month — with the year where the strip
 * has just crossed into one. */
function segmentLabel(segment: TimelineSegment): string {
  const valid = frameValidTime(segment.index);
  return segment.kind === "day"
    ? formatDayMark(valid)
    : formatMonthMark(valid, displayZone, intlLocale, segment.yearChanged);
}

/** The strip under the ticks: day boundaries on an axis of days, each at
 * the fraction of the axis its frame falls on, and month names centred in
 * their own segment on a seasonal one. A mark that would run into the start
 * or the horizon at the ends of the same strip is dropped, since those
 * already name both. Leaves the active mark where the playhead is. */
function buildForecastDays(): void {
  forecastDays.replaceChildren();
  for (const segment of timeline.segments) {
    if (!segment.labelled) continue;
    const mark = document.createElement("time");
    mark.className = "forecast-day";
    mark.dataset.index = String(segment.index);
    if (segment.kind === "day") mark.dataset.day = String(segment.day);
    mark.style.left = `${segment.percent.toFixed(2)}%`;
    mark.dateTime = new Date(frameValidTime(segment.index)).toISOString();
    mark.textContent = segmentLabel(segment);
    forecastDays.append(mark);
  }
  updateForecastDay(activeFrameIndex ?? Number(slider.value));
}

function updateForecastDay(frameIndex: number): void {
  const marks = [...forecastDays.children] as HTMLElement[];
  let active: HTMLElement | null;
  if (timeline.long) {
    // A month is a span, so the playhead belongs to the segment it is
    // inside — the last one it has reached, and the first while it is still
    // in the partial month a run starts in, which is too narrow to name.
    active = marks.filter((mark) => Number(mark.dataset.index) <= frameIndex).at(-1) ?? marks[0] ?? null;
  } else {
    // A day mark is a boundary: the playhead belongs to the first one it
    // has not passed yet — the day it is running into — and to the last
    // once it is past all of them.
    const day = Math.ceil(frameLeadSeconds(frameIndex) / DAY_SECONDS);
    active = marks.find((mark) => Number(mark.dataset.day) >= day) ?? marks.at(-1) ?? null;
  }
  for (const mark of marks) {
    const on = mark === active;
    mark.classList.toggle("is-active", on);
    if (on) mark.setAttribute("aria-current", "step");
    else mark.removeAttribute("aria-current");
  }
}

/** Whether the layer switches are locked, so a tile built while a run is
 * still loading opens in the same state as the ones already on the rail. */
let variableButtonsDisabled = false;

function setVariableButtonsDisabled(disabled: boolean): void {
  variableButtonsDisabled = disabled;
  for (const button of variableButtons()) button.disabled = disabled;
  for (const row of modelRows) {
    if (disabled) row.setAttribute("aria-disabled", "true");
    else row.removeAttribute("aria-disabled");
  }
  for (const button of levelRow.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) button.disabled = disabled;
  for (const button of fieldList.querySelectorAll("button")) button.disabled = disabled;
}

/** One group of the level row: the members of a family the run publishes,
 * for one slot. */
interface LevelGroup {
  caption: string;
  /** What a press changes: the fill, the lines, the setup's flow, or the
   * thickness lines' switch. */
  slot: RasterSlot["role"] | "flow" | "thickness";
  members: ForecastBundleId[];
  /** The pressed member; null for the lines group over a field with no
   * lines on it. */
  active: ForecastBundleId | null;
  /** The lines group's ALONE switch: pressed while the lines are the whole
   * view, and the way there and back. */
  alone?: boolean;
  /** The thickness group's one switch: pressed while the 1000–500 hPa
   * thickness is drawn. */
  thickness?: boolean;
  /** A statistic group's members as the row names them (MEDIAN, 75%,
   * SPREAD), in place of a surface's level code. */
  statistics?: readonly StatisticMember[];
}

/** The level row's groups for the composition on screen: the fill's family
 * when it has more than one published surface, then the lines. The lines
 * group is on the row whenever the run has a surface to chart, with no
 * member pressed while the lines are off — so the overlay is one press
 * away, and one press back after it was taken off — and ALONE after the
 * surfaces, pressed while the lines are the view itself. */
function levelGroups(): LevelGroup[] {
  if (!manifest) return [];
  const run = manifest;
  const groups: LevelGroup[] = [];
  const fill = view.field;
  const fillFamily = fill === null || fireField() !== null ? null : familyOf(fill);
  if (fill !== null && fillFamily !== null) {
    // The row answers one question — which surface — so a family's
    // variants (sea ice cover and thickness) are not on it; the field
    // sheet lists those.
    const shipped = familyLevels(fillFamily, (id) => hasBundle(run, id)).filter((id) => hasBundle(run, id));
    const levels = offeredMembers(shipped, fill);
    if (levels.length > 1 && levels.includes(fill)) {
      const captionKey = FAMILIES[fillFamily].captionKey ?? "levelCaption";
      groups.push({ caption: t(captionKey), slot: "fill", members: levels, active: fill });
    }
  }
  const published = (id: string) => hasBundle(run, id);
  const forecastCentre = FORECAST_MODELS[activeCase ? activeCase.modelId : selectedModelId].forecastCentre;
  const fillStatistics = fill === null || fireField() !== null ? [] : statisticMembers(fill, published, forecastCentre);
  if (fillStatistics.length > 1) groups.push(statisticGroup(fillStatistics));
  // The setup's flow: which vapour flux or wind surface its particles run
  // on, from what the run ships.
  if (setupOn()) {
    const flows = setupFlows(run);
    const flow = setupFlow();
    const flux = flows.filter((id) => familyOf(id) === "qflux");
    const winds = flows.filter((id) => familyOf(id) === "wind");
    if (flux.length > 0) groups.push({ caption: t("flowFluxCaption"), slot: "flow", members: flux, active: flux.includes(flow) ? flow : null });
    if (winds.length > 0) groups.push({ caption: t("flowWindCaption"), slot: "flow", members: winds, active: winds.includes(flow) ? flow : null });
  }
  const surfaces = offeredMembers(PRESSURE_BUNDLE_IDS, view.lines).filter((id) => hasBundle(run, id));
  if (surfaces.length > 0 || view.lines !== null) {
    groups.push({ caption: t("linesCaption"), slot: "lines", members: surfaces, active: view.lines, alone: fill === null });
  }
  // The lines' own statistics — the spread under the mean's isobars —
  // after the lines, unless the fill's group above already is them.
  const lineStatistics = view.lines === null ? [] : statisticMembers(view.lines, published, forecastCentre);
  if (lineStatistics.length > 1 && !lineStatistics.some((member) => member.id === fill)) {
    groups.push(statisticGroup(lineStatistics));
  }
  // The thickness lines, a switch of their own after the heights, wherever
  // the run ships both surfaces.
  if (thicknessPublished(run)) {
    groups.push({ caption: t("thicknessCaption"), slot: "thickness", members: [], active: null, thickness: view.thickness });
  }
  return groups;
}

/** A statistic group of the level row: which statistic of one field is
 * drawn. The pressed member is the fill when it is one of them, else the
 * field's centre (the lines' mean, under a fill that is no statistic of
 * theirs). */
function statisticGroup(members: readonly StatisticMember[]): LevelGroup {
  const fill = view.field;
  const shown = members.find((member) => member.id === fill) ?? members.find((member) => isPressureBundle(member.id));
  return {
    caption: t("statisticCaption"),
    slot: "fill",
    members: members.map((member) => member.id),
    active: shown?.id ?? null,
    statistics: members,
  };
}

/** The fill a spread was put under the lines in place of, to put back when
 * the lines' mean is pressed again; null for none (the lines alone). */
let fillUnderSpread: ForecastBundleId | null = null;

/** Press one statistic of a group. A field's statistics are fills and
 * swap the fill. A lines field's (the pressure's mean and spread) keep
 * the mean as the lines: the spread is drawn as the fill under them, and
 * the mean takes it away again, putting back the fill it replaced. */
function chooseStatistic(id: ForecastBundleId, members: readonly ForecastBundleId[]): void {
  const linesBase = members.find((member) => isPressureBundle(member));
  if (linesBase === undefined) {
    void activateComposition({ fill: id, lines: view.lines });
    return;
  }
  const fillIsStatistic = view.field !== null && members.includes(view.field);
  if (id === linesBase) {
    if (fillIsStatistic) void activateComposition({ fill: fillUnderSpread, lines: linesBase });
    return;
  }
  if (!fillIsStatistic) fillUnderSpread = view.field;
  void activateComposition({ fill: id, lines: view.lines ?? linesBase });
}

/** The field to put back when the lines-alone view is left: the one last
 * on screen, else the dataset's own default. */
function fieldToRestore(): ForecastBundleId {
  return lastField ?? activeCase?.defaultVariable ?? modelDefaultVariable(selectedModelId, DEFAULT_VARIABLE);
}

/** Leave the lines-alone view with the field put back under the lines. */
function restoreField(): void {
  void activateComposition({ fill: fieldToRestore(), lines: view.lines });
}

/** Drop the field and leave the lines by themselves, charting the surface
 * on screen or the preferred one when none is drawn yet. */
function showLinesAlone(): void {
  if (view.field !== null) lastField = view.field;
  void activateComposition({ fill: null, lines: view.lines ?? preferredPressureVariable() });
}

/** The visually hidden name of one level button: the instrument code and its
 * gloss, the same shape the rail tiles carry. */
function levelButtonName(id: ForecastBundleId): [string, string] {
  if (isPressureBundle(id)) {
    return id === "prmsl" ? ["MSLP", t("varPressure")] : [`${bundleLevel(id)}MB`, t("varHeight")];
  }
  const family = familyOf(id);
  if (family !== null && bundleLevel(id) === null) {
    const { code, glossKey, levels, variants } = FAMILIES[family];
    // A listed member (the cloud layers) is named for itself; a surface
    // member repeats its family tile's gloss.
    const gloss = levels || variants || glossKey === null ? familyLabel(id) : t(glossKey);
    return [`${code} ${levelCode(id)}`, gloss];
  }
  return [isobaricCode(id), familyLabel(id)];
}

/** Rebuild the level row for the composition on screen. The buttons are
 * generated from the manifest rather than written out: every family has
 * the same registered surfaces, a run publishes some of each, and the row
 * offers some of those (`offeredMembers`). */
function renderLevelRow(): void {
  const scrolled = levelRow.scrollLeft;
  const wasPressed = new Set(pressedLevelButtons().map(levelButtonKey));
  const groups = levelGroups();
  levelRow.hidden = groups.length === 0;
  levelRow.replaceChildren();
  for (const group of groups) {
    const container = document.createElement("div");
    container.className = "level-group";
    container.dataset.slot = group.slot;
    const caption = document.createElement("span");
    caption.className = "level-caption";
    caption.textContent = group.caption;
    container.append(caption);
    for (const id of group.members) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.variable = id;
      button.dataset.level = "";
      button.dataset.slot = group.slot;
      button.disabled = switchingVariable;
      button.setAttribute("aria-pressed", String(id === group.active));
      const statistic = group.statistics?.find((member) => member.id === id);
      if (statistic) button.dataset.statistic = statistic.statistic;
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = statistic?.code ?? levelLabel(id);
      const name = document.createElement("span");
      name.className = "rail-name";
      const [code, gloss] = statistic
        ? [statistic.code, statisticNote(statistic.statistic, "") ?? ""]
        : levelButtonName(id);
      const codeSpan = document.createElement("span");
      codeSpan.textContent = code;
      const glossSmall = document.createElement("small");
      glossSmall.textContent = gloss;
      name.append(codeSpan, " ", glossSmall);
      button.append(glyph, name);
      // Over a filled field the lines are an overlay, and the pressed member
      // is also its off switch: pressing it again takes the lines away. As
      // the view itself the lines cannot be switched off, only changed.
      const removable = group.slot === "lines" && id === group.active && view.field !== null;
      if (removable) {
        button.classList.add("is-removable");
        button.title = t("linesRemoveTitle");
      }
      button.addEventListener("click", () => {
        // A level changes its own slot: the fill's family member, or the
        // lines wherever they are — the view, or the chart over a field.
        if (group.statistics) {
          chooseStatistic(id, group.members);
        } else if (group.slot === "flow") {
          setSetupFlow(id);
        } else if (group.slot === "lines") {
          const fire = { fire: fireField() };
          if (removable) void activateComposition({ fill: view.field, lines: null }, fire);
          else if (isPressureBundle(id)) void activateComposition({ fill: view.field, lines: id }, fire);
        } else {
          void activateComposition({ fill: id, lines: view.lines });
        }
      });
      container.append(button);
    }
    if (group.thickness !== undefined) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.switch = "thickness";
      button.dataset.slot = group.slot;
      button.disabled = switchingVariable;
      button.setAttribute("aria-pressed", String(group.thickness));
      button.title = t("thicknessTitle");
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "1000–500";
      const name = document.createElement("span");
      name.className = "rail-name";
      const codeSpan = document.createElement("span");
      codeSpan.textContent = "THK 1000-500MB";
      const glossSmall = document.createElement("small");
      glossSmall.textContent = t("thicknessCaption");
      name.append(codeSpan, " ", glossSmall);
      button.append(glyph, name);
      button.addEventListener("click", () => setThicknessShown(!view.thickness));
      container.append(button);
    }
    if (group.alone !== undefined) {
      // ALONE: a switch after the surfaces, not a surface. On, the field
      // goes and the lines are the view; off, the field last on screen
      // comes back under them (the two slots are never both empty).
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.alone = "";
      button.dataset.slot = group.slot;
      button.disabled = switchingVariable;
      button.setAttribute("aria-pressed", String(group.alone));
      button.title = t("levelAloneTitle");
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "Alone";
      const name = document.createElement("span");
      name.className = "rail-name";
      const codeSpan = document.createElement("span");
      codeSpan.textContent = "ALONE";
      const glossSmall = document.createElement("small");
      glossSmall.textContent = t("levelAlone");
      name.append(codeSpan, " ", glossSmall);
      button.append(glyph, name);
      button.addEventListener("click", () => {
        if (view.field === null) restoreField();
        else showLinesAlone();
      });
      container.append(button);
    }
    levelRow.append(container);
  }
  renderTotalGroup();
  // The radar's group is the overlay's, not the run's: kept across a
  // rebuild, after the run's own groups.
  if (overlaysControl.radarLevelGroup) {
    levelRow.append(overlaysControl.radarLevelGroup.root);
    levelRow.hidden = false;
  }
  // The storms' chip likewise belongs to the marks, not the run.
  renderTcLevelGroup();
  // A row wider than the capsule scrolls, and emptying it above cleared the
  // position. The row stays where it was, moving only for a member that this
  // render pressed: another group's standing press must not pull it away from
  // the one just used. Backwards, so the leftmost of several is the one left
  // in view when a whole composition arrives at once.
  levelRow.scrollLeft = scrolled;
  for (const pressed of pressedLevelButtons().reverse()) {
    if (!wasPressed.has(levelButtonKey(pressed))) {
      pressed.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  syncLevelRowFade();
}

function pressedLevelButtons(): HTMLButtonElement[] {
  return [...levelRow.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')];
}

/** What a level button stands for, the same across the rebuilds that replace
 * the element. */
function levelButtonKey(button: HTMLButtonElement): string {
  const { slot, variable, accum, alone, statistic } = button.dataset;
  return [slot, variable, accum, alone, statistic].join("/");
}

/** The precipitation's own group on the level row: the rate, then each
 * window the dataset offers a total over (`?accum=`), the one on screen
 * pressed. */
function renderTotalGroup(): void {
  const session = activeSession;
  // The setup is the rate's own picture: no total is made of it.
  if (!session || view.field !== session.id || fireField() !== null || setupOn()) return;
  const offered = offeredWindows(session);
  // A range needs two frames; a window, one the dataset offers.
  if (!offered || frameCount() < 2) return;
  const on = accumulationOn(session);
  const shown = on?.window ?? null;
  const container = document.createElement("div");
  container.className = "level-group";
  container.dataset.slot = "fill";
  container.dataset.accum = "";
  const caption = document.createElement("span");
  caption.className = "level-caption";
  caption.textContent = t("accumCaption");
  container.append(caption);
  // A typed window that is not a preset sits among them while it is shown.
  const windows = [...offered.windows.keys()];
  if (shown !== null && !windows.includes(shown)) windows.push(shown);
  windows.sort((a, b) => a - b);
  for (const window of [null, ...windows]) {
    const code = window === null ? "RATE" : windowCode(window);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.accum = window === null ? "" : String(window);
    button.disabled = switchingVariable;
    button.setAttribute("aria-pressed", String(window === shown));
    const glyph = document.createElement("b");
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = code;
    const name = document.createElement("span");
    name.className = "rail-name";
    const codeSpan = document.createElement("span");
    codeSpan.textContent = code;
    const glossSmall = document.createElement("small");
    glossSmall.textContent = window === null ? t("accumRateGloss") : t("accumTotalGloss", { window: code });
    name.append(codeSpan, " ", glossSmall);
    button.append(glyph, name);
    button.addEventListener("click", () => setAccumulation(window === null ? null : { type: "window", seconds: window }));
    container.append(button);
  }
  container.append(windowInput(offered.frames), rangeButton(on));
  levelRow.append(container);
  levelRow.hidden = false;
}

/** The level row's field for a window of any length (`9h`, `2h`, `20m`; a
 * bare number is hours), ending at the playhead like the presets. One the
 * dataset cannot make — shorter than a step, longer than the axis, more
 * frames than the cache holds — is refused where it was typed. */
function windowInput(frames: (window: number) => number | null): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "level-input";
  input.inputMode = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.size = 4;
  input.placeholder = showingObservations() ? "20M" : "9H";
  input.disabled = switchingVariable;
  input.setAttribute("aria-label", t("accumWindowInputAria"));
  input.title = t("accumWindowInputAria");
  const commit = () => {
    const text = input.value.trim();
    if (text === "") {
      input.removeAttribute("aria-invalid");
      return;
    }
    const window = parseWindow(/^\d+$/.test(text) ? `${text}h` : text);
    if (window === null || frames(window) === null) {
      input.setAttribute("aria-invalid", "true");
      input.title = t("accumWindowUnavailable");
      return;
    }
    setAccumulation({ type: "window", seconds: window });
  };
  input.addEventListener("keydown", (event) => {
    // The track's arrow keys and the page's shortcuts stay out of a field
    // being typed in.
    event.stopPropagation();
    if (event.key === "Enter") commit();
    if (event.key === "Escape") input.blur();
  });
  input.addEventListener("change", commit);
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    input.title = t("accumWindowInputAria");
  });
  return input;
}

/** The level row's RANGE: the total over a span dragged out on the track.
 * Pressed, it names the span; pressing it opens the span the window on
 * screen covered, or a day (an hour of an observation window) up to the
 * playhead. */
function rangeButton(on: TotalOn | null): HTMLButtonElement {
  const pressed = on?.range != null;
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.accum = "range";
  button.disabled = switchingVariable;
  button.setAttribute("aria-pressed", String(pressed));
  const glyph = document.createElement("b");
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = "RANGE";
  const name = document.createElement("span");
  name.className = "rail-name";
  const codeSpan = document.createElement("span");
  codeSpan.textContent = "RANGE";
  const glossSmall = document.createElement("small");
  glossSmall.textContent = pressed ? t("accumTotalGloss", { window: windowCode(on!.span) }) : t("accumRangeGloss");
  name.append(codeSpan, " ", glossSmall);
  button.append(glyph, name);
  button.addEventListener("click", () => {
    if (!pressed) setAccumulation(defaultRange());
  });
  return button;
}

/** The range RANGE opens: the window on screen's span, or a day (an hour
 * on an observation window), ending at the playhead — or starting there
 * when the axis has no room before it. */
function defaultRange(): Accumulation | null {
  const count = frameCount();
  if (count < 2) return null;
  const span =
    view.accumulation?.type === "window" ? view.accumulation.seconds : showingObservations() ? HOUR_SECONDS : DAY_SECONDS;
  let to = Math.min(count - 1, activeFrameIndex ?? Number(slider.value));
  let from = nearestFrameIndex(frameLeadSeconds(to) - span);
  if (from >= to) {
    from = to;
    to = nearestFrameIndex(frameLeadSeconds(from) + span);
  }
  if (from >= to) {
    if (to < count - 1) to += 1;
    else from = to - 1;
  }
  return { type: "range", from: frameValidTime(from), to: frameValidTime(to) };
}

function sameAccumulation(a: Accumulation | null, b: Accumulation | null): boolean {
  return (a === null ? null : accumulationParam(a)) === (b === null ? null : accumulationParam(b));
}

/** Draw the precipitation as the rate or as the total over a window or a
 * range. */
function setAccumulation(accumulation: Accumulation | null): void {
  if (sameAccumulation(view.accumulation, accumulation)) return;
  const fromRange = view.accumulation?.type === "range";
  view.accumulation = accumulation;
  rangeWanted = new Set();
  syncUrl();
  syncRangeBand();
  const session = activeSession;
  if (!session) return;
  // A range keeps nothing resident, so moving one keeps the cache: the
  // frames the two share and still hold are not decoded again.
  if (!(fromRange && accumulation?.type === "range")) planeCache.forgetSession(session.key);
  // Turning a total on or off moves the tier it is drawn on.
  scheduleRetier();
  updateVariablePresentation(session);
  trySelectFrame(activeFrameIndex ?? requestedFrameIndex ?? Number(slider.value));
  if (probePanelControl.probe) scheduleProbeRender();
}

/** How far the level row is clipped at each end, as the two lengths the
 * stylesheet's mask fades over; both zero for a row that fits. */
function syncLevelRowFade(): void {
  const clipped = levelRow.scrollWidth - levelRow.clientWidth;
  const start = clipped > 1 && levelRow.scrollLeft > 1 ? 28 : 0;
  const end = clipped > 1 && levelRow.scrollLeft < clipped - 1 ? 28 : 0;
  levelRow.style.setProperty("--fade-start", `${start}px`);
  levelRow.style.setProperty("--fade-end", `${end}px`);
}
levelRow.addEventListener("scroll", syncLevelRowFade, { passive: true });
window.addEventListener("resize", syncLevelRowFade);

/** Whether one of the shell's own rail tiles stands for a bundle: a tile
 * of its own, its family's, or the pressure family's for a surface it
 * charts. A registered family the shell writes no tile for (specific
 * humidity, which no source publishes) reads as unknown here, so a run
 * that does ship it still gets a way onto the screen. */
function railTileStandsFor(id: string): boolean {
  if (UNTILED_BUNDLE_IDS.includes(id)) return true;
  // A statistic is behind its field's tile, reached on the level row.
  const base = statisticBase(id);
  if (base !== null) return railTileStandsFor(base);
  const family = familyOf(id as ForecastBundleId);
  return variableButtons().some(
    (button) =>
      !("unknown" in button.dataset) &&
      (button.dataset.variable === id ||
        (family !== null && button.dataset.family === family) ||
        (button.dataset.group === "pressure" && (PRESSURE_BUNDLE_IDS as readonly string[]).includes(id))),
  );
}

/** A generic tile's icon — stacked layers, since the shell knows nothing
 * of the quantity — drawn the way the written tiles' icons are. */
function unknownRailIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "rail-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M12 4l8.5 4.5L12 13 3.5 8.5z M3.5 12.5L12 17l8.5-4.5 M3.5 16.5L12 21l8.5-4.5");
  svg.append(path);
  return svg;
}

/** A generic tile for a field on screen that this build has no tile
 * written for: the stacked-layers icon, lettered with the id's initial. */
function unknownRailTile(id: ForecastBundleId): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.variable = id;
  button.dataset.unknown = "";
  button.disabled = variableButtonsDisabled || switchingVariable;
  button.setAttribute("aria-pressed", "false");
  // The id is all the tooltip can say before the bundle is open.
  button.dataset.tip = id;
  button.append(unknownRailIcon());
  const glyph = document.createElement("b");
  glyph.className = "rail-glyph";
  glyph.setAttribute("aria-hidden", "true");
  const name = document.createElement("span");
  name.className = "rail-name";
  const code = document.createElement("span");
  code.textContent = id.toUpperCase();
  const gloss = document.createElement("small");
  gloss.textContent = t("varUnknownLayer");
  name.append(code, " ", gloss);
  button.append(glyph, name);
  button.addEventListener("click", () => {
    void activateComposition({ fill: id, lines: view.lines });
  });
  return button;
}

/** Whether a written field tile has anything to show on a run: the family's
 * published members for a family tile, the bundle itself otherwise. */
function fieldTileShipped(button: HTMLButtonElement, run: ForecastManifest): boolean {
  const id = button.dataset.variable!;
  const family = button.dataset.family as IsobaricFamily | undefined;
  if (family === undefined) return hasBundle(run, id);
  return familyMembers(family, (member) => hasBundle(run, member)).some((member) => hasBundle(run, member));
}

/** Whether a written field tile stands for the field on screen: its
 * family's member, or the bundle itself. */
function fieldTileCurrent(button: HTMLButtonElement): boolean {
  const field = view.field;
  // The setup's tile is the pressed one while the setup stands for the rate.
  if (field === null || fireField() !== null || setupOn()) return false;
  // A statistic of a field is that field's tile's, so the tile stays
  // pressed while the level row switches between them.
  const fill = statisticBase(field) ?? field;
  const family = button.dataset.family as IsobaricFamily | undefined;
  return family === undefined ? button.dataset.variable === fill : familyOf(fill) === family;
}

/** A family tile's gloss follows the member on screen: TEMP reads 2M on
 * the surface and 850 on the 850 hPa member, ICE reads COVER or THICK.
 * The gloss is the localized word (the markup's, restored here) while the
 * family is not on screen or its surface member is, and the member's
 * instrument code otherwise — English in every locale, as the level row
 * is. The sheet's rows read it off the tile. */
function syncFamilyGloss(button: HTMLButtonElement, current: boolean): void {
  const family = button.dataset.family as IsobaricFamily | undefined;
  const gloss = button.querySelector<HTMLElement>(".rail-name > small");
  if (family === undefined || !gloss) return;
  const fill = view.field === null ? null : (statisticBase(view.field) ?? view.field);
  const info = FAMILIES[family];
  const followed = current && fill !== null && fill !== info.surface ? levelLabel(fill) : null;
  const key = gloss.dataset.i18n as MessageKey | undefined;
  gloss.textContent = followed ?? (key ? t(key) : gloss.textContent);
}

/** The rail's field section for the run and the field on screen: a core
 * tile (`FORECAST_MODELS[].railCore`) shows whenever the run ships it, any
 * other written tile only while its field is on screen, a field this build
 * has no tile for gets a generic one if it is core or on screen, and MORE shows when the
 * sheet reaches a field the core tiles do not. The sheet's rows are
 * rebuilt with it. */
function syncFieldTiles(run: ForecastManifest): void {
  if (!fieldSection) return;
  const core = modelRailCore(selectedModelId);
  for (const button of fieldTiles()) {
    const isCore = core.includes(button.dataset.variable!);
    if (isCore) button.dataset.core = "";
    else delete button.dataset.core;
    const current = fieldTileCurrent(button);
    button.hidden = !fieldTileShipped(button, run) || !(isCore || current);
    syncFamilyGloss(button, current);
  }
  const generic = genericRailTileIds(core, (id) => hasBundle(run, id as ForecastBundleId), view.field, railTileStandsFor);
  for (const stale of fieldSection.querySelectorAll<HTMLButtonElement>("button[data-unknown]")) {
    if (!generic.includes(stale.dataset.variable!)) stale.remove();
  }
  for (const id of generic) {
    const tile =
      fieldSection.querySelector<HTMLButtonElement>(`button[data-unknown][data-variable="${id}"]`) ??
      fieldSection.appendChild(unknownRailTile(id as ForecastBundleId));
    tile.querySelector(".rail-glyph")!.textContent = genericRailGlyph(id, generic);
  }
  for (const button of derivedButtons()) {
    const id = button.dataset.derived as DerivedId;
    if (isFireDerivedId(id)) button.hidden = imageryMode() || !fireTileShown(run, id);
  }
  setupTile.hidden = imageryMode() || !setupPublished(run);
  const rows = fieldSheetRows(run);
  fieldMore.hidden = rows.every((row) => row.core);
  if (fieldMore.hidden) fieldSheetControl.close();
  renderFieldSheet(rows);
  syncRailDensity();
}

/** The sheet's groups, in the order they are listed (`FIELD_GROUPS`, from
 * the variable table, which also says which group each field is in), then
 * a last one for every bundle the run publishes that no tile stands for. */
type SheetGroup = "charts" | FieldGroup | "fire" | "other";
const FIELD_GROUP_LABEL: Record<SheetGroup, MessageKey> = {
  charts: "fieldGroupCharts",
  temperature: "fieldGroupTemperature",
  moisture: "fieldGroupMoisture",
  soil: "fieldGroupSoil",
  wind: "fieldGroupWind",
  dynamics: "fieldGroupDynamics",
  radiation: "fieldGroupRadiation",
  aerosol: "fieldGroupAerosol",
  ocean: "fieldGroupOcean",
  hydrology: "fieldGroupHydrology",
  satellite: "fieldGroupSatellite",
  space: "fieldGroupSpace",
  fire: "fieldGroupFire",
  other: "fieldGroupOther",
};

interface FieldSheetRow {
  group: SheetGroup;
  /** The bundle a press opens: the family's preferred member for a family
   * tile, the bundle itself otherwise. */
  id: ForecastBundleId;
  /** A family's offered surfaces and variants, one chip each; none for
   * a single field or a family with one member on this run. */
  members: ForecastBundleId[];
  /** The written tile the row is drawn from; null for a field this build
   * has no tile for. */
  tile: HTMLButtonElement | null;
  /** Whether the rail carries the field's tile whatever is on screen. */
  core: boolean;
  current: boolean;
  /** The fire field a press opens over `id`, its anchor; none for a
   * published field. */
  fire?: DerivedFireId;
  /** Whether a press opens the precipitation setup over `id`. */
  setup?: boolean;
  /** The classic chart a press opens: `id` filled under these lines. */
  chart?: ChartPreset;
}

/** One row per field the run publishes, grouped and ordered as the sheet
 * lists them. */
function fieldSheetRows(run: ForecastManifest): FieldSheetRow[] {
  const core = modelRailCore(selectedModelId);
  const tiles = new Map(fieldTiles().map((button) => [button.dataset.variable!, button]));
  const rows: FieldSheetRow[] = [];
  // The classic charts first, each drawn with its fill's tile. Never core:
  // the rail has no tile for a pairing, so a run with charts keeps MORE.
  for (const chart of publishedChartPresets((id) => hasBundle(run, id))) {
    const family = familyOf(chart.fill);
    const tile = tiles.get(chart.fill) ?? fieldTiles().find((button) => family !== null && button.dataset.family === family) ?? null;
    const current =
      view.field === chart.fill && view.lines === chart.lines && view.thickness === (chart.thickness ?? false) && fireField() === null && !setupOn();
    rows.push({ group: "charts", id: chart.fill, members: [], tile, core: false, current, chart });
  }
  // The written tiles, in the table's order, each under its field's group.
  const tileIds = variableIds().filter((id) => tiles.has(id));
  for (const group of FIELD_GROUPS) {
    for (const id of tileIds) {
      if (variableSpec(id)?.group !== group) continue;
      const tile = tiles.get(id)!;
      if (!fieldTileShipped(tile, run)) continue;
      const family = tile.dataset.family as IsobaricFamily | undefined;
      const shipped = family === undefined ? [] : familyMembers(family, (member) => hasBundle(run, member)).filter((member) => hasBundle(run, member));
      const members = offeredMembers(shipped, view.field);
      rows.push({
        group,
        id: family === undefined ? id : preferredFamilyMember(family),
        members: members.length > 1 ? members : [],
        tile,
        core: core.includes(id),
        current: fieldTileCurrent(tile),
      });
      // The setup is listed under the rate it is drawn on.
      if (id === SETUP_ANCHOR && setupPublished(run)) {
        rows.push({ group, id: SETUP_ANCHOR, members: [], tile: setupTile, core: true, current: setupOn(), setup: true });
      }
    }
  }
  // The fire fields the run can feed, after the published ones: computed
  // here, not shipped, and only the hotspot on the rail.
  for (const fire of DERIVED_FIRE_IDS) {
    if (!fireInputsPublished(run, fire)) continue;
    const tile = derivedButtons().find((button) => button.dataset.derived === fire) ?? null;
    rows.push({ group: "fire", id: FIRE_FIELD_ANCHOR[fire], members: [], tile, core: FIRE_RAIL_CORE.includes(fire), current: fireField() === fire, fire });
  }
  for (const bundle of run.bundles) {
    const id = bundle.variable;
    if (railTileStandsFor(id)) continue;
    rows.push({ group: "other", id, members: [], tile: null, core: core.includes(id), current: view.field === id });
  }
  return rows;
}

/** A chart's fill by name: its member's label in a family, the tile's
 * name for a field of its own (the precipitation rate). */
function chartFillLabel(row: FieldSheetRow): string {
  if (familyOf(row.id) !== null) return familyLabel(row.id);
  return row.tile?.dataset.tip ?? row.id;
}

/** A chart's lines by a short name: the height without "geopotential",
 * the sea level pressure abbreviated where the locale has one. */
function chartLinesLabel(id: PressureBundleId): string {
  const level = bundleLevel(id);
  return level === null ? t("chartLinesPrmsl") : t("chartLinesHeight").replace("{level}", String(level));
}

/** Write the sheet's rows: a heading per group that has one, then each
 * field as its rail icon, its code with its gloss, and its full name, the
 * one on screen checked — and under a family, a chip per surface offered
 * and variant the run publishes, the one on screen pressed: the second way
 * onto a level, and the main way onto a variant. */
function renderFieldSheet(rows: FieldSheetRow[]): void {
  const nodes: HTMLElement[] = [];
  let heading: SheetGroup | null = null;
  for (const row of rows) {
    if (row.group !== heading) {
      heading = row.group;
      const title = document.createElement("p");
      title.className = "field-group-heading";
      title.textContent = t(FIELD_GROUP_LABEL[row.group]);
      nodes.push(title);
    }
    const button = document.createElement("button");
    button.type = "button";
    // A chart row is named by its pair, so `data-field` stays one row per field.
    if (row.chart) button.dataset.chart = `${row.chart.fill}+${row.chart.lines}${row.chart.thickness ? "+thickness" : ""}`;
    else button.dataset.field = row.id;
    button.disabled = variableButtonsDisabled || switchingVariable;
    button.setAttribute("aria-pressed", String(row.current));
    const icon = document.createElement("span");
    icon.className = "field-row-icon";
    icon.setAttribute("aria-hidden", "true");
    const drawn = row.tile?.querySelector("svg.rail-icon");
    icon.append(drawn ? (drawn.cloneNode(true) as SVGSVGElement) : unknownRailIcon());
    const text = document.createElement("span");
    text.className = "field-row-text";
    const code = document.createElement("span");
    code.className = "field-row-code";
    const codeWord = document.createElement("span");
    const gloss = document.createElement("small");
    const label = document.createElement("span");
    label.className = "field-row-label";
    if (row.chart) {
      // A chart reads as its two halves: "TMP 850MB" over "HGT 500MB".
      codeWord.textContent = isobaricCode(row.chart.fill);
      gloss.textContent = row.chart.thickness ? `${pressureCode(row.chart.lines)} · THK` : pressureCode(row.chart.lines);
      const parts = [chartFillLabel(row), chartLinesLabel(row.chart.lines)];
      const full = [chartFillLabel(row), familyLabel(row.chart.lines)];
      if (row.chart.thickness) {
        // The code line names the surfaces; the row's own line says only
        // "thickness", and the tooltip the whole name.
        parts.push(t("thicknessCaption"));
        full.push(t("chartThickness"));
      }
      label.textContent = parts.join(" + ");
      button.title = full.join(" + ");
    } else {
      codeWord.textContent = row.tile?.querySelector(".rail-name > span")?.textContent ?? row.id.toUpperCase();
      gloss.textContent = row.tile?.querySelector(".rail-name > small")?.textContent ?? t("varUnknownLayer");
      label.textContent = row.tile?.dataset.tip ?? row.id;
    }
    code.append(codeWord, gloss);
    text.append(code, label);
    const check = document.createElement("span");
    check.className = "model-check";
    check.setAttribute("aria-hidden", "true");
    button.append(icon, text, check);
    button.addEventListener("click", () => {
      fieldSheetControl.close();
      if (row.setup) openSetup();
      else if (row.chart) {
        void activateComposition(
          { fill: row.chart.fill, lines: row.chart.lines },
          { fire: null, setup: false, thickness: row.chart.thickness ?? false },
        );
      }
      else void activateComposition({ fill: row.id, lines: view.lines }, { fire: row.fire ?? null, setup: false });
    });
    if (row.members.length === 0) {
      nodes.push(button);
      continue;
    }
    const wrapper = document.createElement("div");
    wrapper.className = "field-row";
    const chips = document.createElement("div");
    chips.className = "field-chips";
    chips.setAttribute("role", "group");
    for (const member of row.members) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.dataset.member = member;
      chip.disabled = variableButtonsDisabled || switchingVariable;
      chip.setAttribute("aria-pressed", String(member === view.field));
      chip.textContent = levelLabel(member);
      chip.title = familyLabel(member);
      chip.addEventListener("click", () => {
        fieldSheetControl.close();
        void activateComposition({ fill: member, lines: view.lines });
      });
      chips.append(chip);
    }
    wrapper.append(button, chips);
    nodes.push(wrapper);
  }
  fieldList.replaceChildren(...nodes);
}

/** The picture on screen on the NASA GIBS dataset (`?gibs=`); null for
 * none. */
function setImagery(id: string | null): void {
  if (view.imagery === id) return;
  view.imagery = id;
  syncGibs();
  syncUrl();
}

let gibsImagery: GibsImagery | null = null;

/** The days the NASA GIBS dataset offers, ending today. */
const GIBS_DAY_COUNT = 7;
/** The picture it opens on when the URL names none. */
const GIBS_DEFAULT_LAYER = "noaa20";

/** Whether the dataset on screen is the NASA GIBS imagery: no manifest
 * and no session, a day axis of the shell's own and a raster layer. */
function imageryMode(): boolean {
  return !activeCase && FORECAST_MODELS[selectedModelId].imagery === true;
}

/** Whether a case's daily picture stands in for its field: the case names
 * one (`showcase-catalog.ts` `imagery`) and the view has one up. */
function caseImageryOn(): boolean {
  return activeCase?.imagery !== undefined && view.imagery !== null;
}

/** Put a case's picture up in place of its field, or take it down. */
function setCaseImagery(id: string | null): void {
  setImagery(id);
  refreshParticleInk();
  syncImageryRail();
  syncFillSuppressed();
  syncRail();
}

/** Open the NASA GIBS dataset: a day axis standing in for a bundle's time
 * block, so the timeline, the transport and the marks read it as they read
 * any observation window, and the picture of the playhead's day. */
function openImagery(): void {
  const days = gibsDays(Date.now(), GIBS_DAY_COUNT);
  metadata = {
    schemaVersion: 3,
    model: "gibs",
    runTime: new Date(days.startMs).toISOString(),
    time: { frameCount: days.count, unitSeconds: DAY_SECONDS, firstFrameOffset: 0, frameStep: 1 },
    grid: { width: 0, height: 0 },
    variables: [],
  };
  if (gibsLayer(view.imagery) === null) view.imagery = GIBS_DEFAULT_LAYER;
  applyDatasetWording();
  void applyTcView();
  applyStationView();
  stampField(formatStamp(new Date(days.startMs + (days.count - 1) * DAY_SECONDS * 1000).toISOString(), "UTC"));
  if (!playbackFpsChosen) setPlaybackFps(defaultFpsForLoop(loopUnits()), false);
  slider.max = String(days.count - 1);
  trackStart.textContent = formatGibsDay(0).slice(5);
  trackHorizon.textContent = formatGibsDay(days.count - 1).slice(5);
  activeFrameIndex = null;
  requestedFrameIndex = null;
  buildTimeline();
  syncImageryRail();
  renderImageryLevelRow();
  applyImageryTitle();
  ready = true;
  // Yesterday's picture is whole; today's fills in as the orbiters pass.
  trySelectFrame(Math.max(0, days.count - 2));
  document.body.classList.remove("is-data-loading");
  dataCard.setAttribute("aria-busy", "false");
  say(loadStatus, "framesReady", { count: days.count });
  loadStatus.className = "load-status";
  slider.disabled = false;
  playButton.disabled = false;
  speedButton.disabled = false;
  setVariableButtonsDisabled(false);
  syncRailDensity();
  syncUrl();
}

/** A day of the imagery axis as its UTC date, `2026-10-12`. */
function formatGibsDay(index: number): string {
  return new Date(frameValidTime(index)).toISOString().slice(0, 10);
}

/** The rail on the imagery dataset: its two colour tiles alone in the
 * field section, nothing over them; the marks keep their own tiles. */
function syncImageryRail(): void {
  const on = imageryMode();
  document.body.classList.toggle("is-imagery", on);
  const layer = gibsLayer(view.imagery);
  // A case with a picture keeps its fields and offers the two colours
  // beside them; pressing one puts the picture in place of the field.
  if (activeCase?.imagery !== undefined) {
    for (const tile of imageryTiles) {
      tile.hidden = false;
      tile.setAttribute("aria-pressed", String(layer !== null && layer.falseColor === (tile.dataset.imageryColour === "fire")));
    }
    return;
  }
  for (const tile of imageryTiles) {
    tile.hidden = !on;
    tile.setAttribute("aria-pressed", String(on && layer !== null && layer.falseColor === (tile.dataset.imageryColour === "fire")));
  }
  if (!on) return;
  for (const button of variableButtons()) button.hidden = true;
  for (const button of derivedButtons()) button.hidden = true;
  fieldMore.hidden = true;
}

/** The level row on the imagery dataset: the platforms, one chip each. */
function renderImageryLevelRow(): void {
  const layer = gibsLayer(view.imagery);
  levelRow.hidden = false;
  levelRow.replaceChildren();
  const container = document.createElement("div");
  container.className = "level-group";
  container.dataset.slot = "fill";
  const caption = document.createElement("span");
  caption.className = "level-caption";
  caption.textContent = "SAT";
  container.append(caption);
  for (const platform of GIBS_PLATFORMS) {
    const target = gibsLayerFor(platform, layer?.falseColor ?? false);
    if (!target) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.level = "";
    button.setAttribute("aria-pressed", String(layer?.platform === platform));
    const glyph = document.createElement("b");
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = GIBS_PLATFORM_GLYPH[platform] ?? target.code;
    const name = document.createElement("span");
    name.className = "rail-name";
    const code = document.createElement("span");
    code.textContent = target.code;
    name.append(code);
    button.append(glyph, name);
    button.addEventListener("click", () => selectImagery(target.id));
    container.append(button);
  }
  levelRow.append(container);
  renderTcLevelGroup();
}

/** The headline on the imagery dataset: the platform and the colour. */
function applyImageryTitle(): void {
  const layer = gibsLayer(view.imagery);
  if (!layer) return;
  variableCode.textContent = `${FORECAST_MODELS.gibs.label} / ${layer.code}`;
  variableTitle.textContent = `${layer.code} ${t(layer.falseColor ? "gibsFalseColor" : "gibsTrueColor")}`;
}

/** Another picture on the imagery dataset, from a colour tile or a
 * platform chip. */
function selectImagery(id: string): void {
  setImagery(id);
  syncImageryRail();
  renderImageryLevelRow();
  applyImageryTitle();
}

for (const tile of imageryTiles) {
  tile.addEventListener("click", () => {
    const falseColor = tile.dataset.imageryColour === "fire";
    if (activeCase?.imagery !== undefined) {
      // Pressed again, the field comes back.
      const current = gibsLayer(view.imagery);
      if (current !== null && current.falseColor === falseColor) {
        setCaseImagery(null);
        return;
      }
      const platform = current?.platform ?? gibsLayer(activeCase.imagery.layer)?.platform ?? GIBS_DEFAULT_LAYER;
      const target = gibsLayerFor(platform, falseColor);
      if (target) setCaseImagery(target.id);
      return;
    }
    const platform = gibsLayer(view.imagery)?.platform ?? GIBS_DEFAULT_LAYER;
    const target = gibsLayerFor(platform, falseColor);
    if (target) selectImagery(target.id);
  });
}

/** Draw the picture the view names under the field — under the fill
 * layer once there is one, under the coastline before — on the
 * playhead's UTC day, and its notice on the credit line. Called on every
 * frame step; the layer does nothing unless the day changed. */
function syncGibs(): void {
  const layer = gibsLayer(view.imagery);
  if (layer) document.body.dataset.imagery = layer.id;
  else delete document.body.dataset.imagery;
  if (!mapStyleReady || (layer === null && gibsImagery === null)) return;
  gibsImagery ??= new GibsImagery(map);
  const fill = slots.fill.layer.id;
  const before = map.getLayer(fill) ? fill : map.getLayer(FIELD_ANCHOR_LAYER) ? FIELD_ANCHOR_LAYER : undefined;
  const date = gibsDate(stationTime(), Date.now());
  gibsImagery.show(layer && gibsLayerOnDay(layer, date, activeCase?.imagery?.days), date, before);
}

/** A rail section with nothing to show is hidden whole, and the rule
 * between sections goes with it. */
function syncRailSections(): void {
  if (!variableRail) return;
  for (const section of variableRail.querySelectorAll<HTMLElement>(".rail-section")) {
    section.hidden = ![...section.querySelectorAll<HTMLButtonElement>("button")].some((button) => !button.hidden);
  }
}

/** A tile's height and the gap under it at the rail's full size, and the
 * rule between two sections with its margins: what the rail would need for
 * its visible tiles, against the box it has. */
const RAIL_TILE_PITCH = 44 + 6;
const RAIL_RULE_PITCH = 1 + 2 + 6;

/** Whether the rail's visible tiles fit its box at full size; past that
 * the stylesheet's dense variant takes over (see `.variable-rail`).
 * Measured from the count rather than the rendered height, so the dense
 * tiles fitting never argues the rail back out of dense. Nothing about
 * which tiles show changes — only their height and icon. */
function syncRailDensity(): void {
  if (!variableRail) return;
  syncRailSections();
  const sections = [...variableRail.querySelectorAll<HTMLElement>(".rail-section")].filter((section) => !section.hidden);
  const visible = sections.reduce(
    (count, section) => count + [...section.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.hidden).length,
    0,
  );
  const needed = visible * RAIL_TILE_PITCH + Math.max(0, sections.length - 1) * RAIL_RULE_PITCH;
  const box = variableRail.clientHeight - 8;
  if (box > 0 && needed > box) variableRail.dataset.dense = "";
  else delete variableRail.dataset.dense;
  syncRailFade();
}

/** Every pressed state on the rail, from the view: a field tile for the
 * field on screen (its family's, for a family tile), the pressure switch
 * while lines are drawn, the particles, the setup's derived layers,
 * and the two station products where their tiles show. The one exception
 * is the storm tile, pressed while tracks are drawn, which `applyTcView`
 * sets from what actually loaded. */
function syncRail(): void {
  // A fire field or a case's picture stands in for the field: its own tile
  // is the pressed one.
  // A statistic of a field presses that field's tile.
  const field = fireField() === null && !caseImageryOn() && !setupOn() ? view.field : null;
  const fill = field === null ? null : (statisticBase(field) ?? field);
  const fillFamily = fill === null ? null : familyOf(fill);
  for (const button of variableButtons()) {
    const family = button.dataset.family as IsobaricFamily | undefined;
    const pressed = button.dataset.group === "pressure"
      ? view.lines !== null
      : family !== undefined
        ? fillFamily === family
        : button.dataset.variable === fill;
    button.setAttribute("aria-pressed", String(pressed));
    // A rail taller than its box scrolls, and the tile on screen belongs in
    // view — clear of the fade, which is what the rail's scroll padding is.
    if (pressed && !button.hidden) button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  setupTile.setAttribute("aria-pressed", String(setupOn() && !caseImageryOn()));
  particlesToggle.setAttribute("aria-pressed", String(view.particles));
  syncVolumeTile();
  for (const button of derivedButtons()) {
    button.setAttribute("aria-pressed", String(view.derived[button.dataset.derived as DerivedId]));
  }
  soundingTile.setAttribute("aria-pressed", String(!soundingTile.hidden && view.marks.stations.soundings));
  airportTile.setAttribute("aria-pressed", String(!airportTile.hidden && view.marks.stations.airports));
  synopTile.setAttribute("aria-pressed", String(!synopTile.hidden && view.marks.stations.synop));
  fireTile.setAttribute("aria-pressed", String(!fireTile.hidden && view.marks.stations.fire));
  aqTile.setAttribute("aria-pressed", String(!aqTile.hidden && view.marks.stations.aq));
  alertsTile.setAttribute("aria-pressed", String(!alertsTile.hidden && view.marks.stations.alerts));
  radarTile.setAttribute("aria-pressed", String(!radarTile.hidden && view.marks.radar.on));
}

/** How far the rail is clipped at each end, as the two lengths the
 * stylesheet's mask fades over, the way `syncLevelRowFade` does for the
 * level row; a column that fits its box is not marked clipped at all, so
 * the mask (which costs the tiles their backdrop blur) is only ever on a
 * rail that scrolls. */
function syncRailFade(): void {
  if (!variableRail) return;
  const clipped = variableRail.scrollHeight - variableRail.clientHeight;
  const start = clipped > 1 && variableRail.scrollTop > 1 ? 28 : 0;
  const end = clipped > 1 && variableRail.scrollTop < clipped - 1 ? 28 : 0;
  variableRail.style.setProperty("--fade-start", `${start}px`);
  variableRail.style.setProperty("--fade-end", `${end}px`);
  if (clipped > 1) variableRail.dataset.clipped = "";
  else delete variableRail.dataset.clipped;
}
variableRail?.addEventListener("scroll", syncRailFade, { passive: true });
// The rail's box ends where the capsule begins on a narrow screen, and the
// capsule is taller with a level row on it: the stylesheet reads its
// measured height back through --capsule-height. The rail's own size
// changes with the viewport and the tile set, and either can clip it.
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--capsule-height", `${Math.ceil(timelinePanel.offsetHeight)}px`);
  syncRailFade();
}).observe(timelinePanel);
// Which marks fit beside the start and the horizon — and, on a seasonal
// axis, which months are wide enough to name at all — depends on the
// track's width, so a resize lays the strip out again.
let forecastDaysWidth = 0;
new ResizeObserver(() => {
  const width = forecastDays.clientWidth;
  if (width === forecastDaysWidth) return;
  forecastDaysWidth = width;
  if (metadata) buildTimeline();
}).observe(forecastDays);
if (variableRail) new ResizeObserver(syncRailDensity).observe(variableRail);
// An open case card can run down past the legend's top (a river block adds
// tracks, a key and credits), and the legend reads nothing on top of a
// card. When the card reaches it, the legend moves to the card's right-hand
// edge; the stylesheet reads --legend-left. The legend is measured in its
// home position first, so the rule is about the card alone. On a phone the
// legend hangs under the banner instead, and the stylesheet reads where that
// ends from --case-bottom.
function placeLegendBesideCase(): void {
  const root = document.documentElement.style;
  root.removeProperty("--legend-left");
  if (caseBanner.hidden) root.removeProperty("--case-bottom");
  else root.setProperty("--case-bottom", `${Math.ceil(caseBanner.getBoundingClientRect().bottom)}px`);
  if (caseBanner.hidden || caseBanner.hasAttribute("data-collapsed") || legend.hidden) return;
  const card = caseBanner.getBoundingClientRect();
  const home = legend.getBoundingClientRect();
  if (card.bottom + 12 > home.top && card.right > home.left) root.setProperty("--legend-left", `${Math.round(card.right + 16)}px`);
}
new ResizeObserver(placeLegendBesideCase).observe(caseBanner);
new ResizeObserver(placeLegendBesideCase).observe(legend);
window.addEventListener("resize", placeLegendBesideCase);

/** The swatch key a picture or a set of classes shows in place of the bar
 * and its ticks (the Dust RGB: what each colour is a sign of; the
 * turbulence: its intensity classes), or the bar again when the field has
 * none. The unit line stays only when it has a unit to say. */
function renderLegendKey(key: readonly LegendSwatch[] | null): void {
  legend.classList.toggle("has-key", key !== null);
  legendKey.hidden = key === null;
  legendKey.replaceChildren(
    ...(key ?? []).map((swatch) => {
      const item = document.createElement("li");
      const chip = document.createElement("span");
      chip.className = "legend-swatch";
      chip.setAttribute("aria-hidden", "true");
      chip.style.background = swatch.color;
      const label = document.createElement("span");
      label.textContent = swatch.label;
      item.append(chip, label);
      return item;
    }),
  );
}

/** The legend bar's gradient for a field whose key is not in the stylesheet:
 * the upper-air fills, the surface diagnostics, solar radiation and every
 * unrecognized field read theirs off the palette they are actually drawn
 * with, over the range the legend's ticks span. */
function legendGradientFor(session: VariableSession): string {
  // A field whose legend bar is a hand-written gradient in the stylesheet
  // (`body[data-variable=…] .legend-bar`) leaves it there; every other reads
  // its bar off the palette it is actually drawn with.
  const chartId = session.chartId;
  if (chartId !== null && variableSpec(chartId)?.legendGradient === "stylesheet") return "";
  // A composite's legend is a key of swatches, not a bar.
  if (session.composite) return "";
  if (session.vector) return legendGradient(vectorPalette(session));
  const variable = session.variable;
  // A palette the embedding page declared spans its own stops.
  const declared = hostPaletteCodes(variable);
  if (declared) return legendGradient(buildPalette(variable, session.identity), declared[0], declared[1]);
  // A registered field may read over less than its codebook — a windowed
  // temperature surface, a diagnostic whose ramp saturates before the
  // codebook ends; an unrecognized field's bar spans the codebook, which is
  // exactly what its legend's ticks say.
  const range = chartId !== null && session.identity ? scalarLegendRange(session.identity) : null;
  let from = 0;
  let to: number;
  if (variable.quantization.type === "linear") {
    const { offset, scale, maximumCode } = variable.quantization;
    to = maximumCode;
    if (range) {
      const [low, high] = range;
      from = Math.max(0, Math.round((low - offset) / scale));
      to = Math.min(maximumCode, Math.round((high - offset) / scale));
    }
  } else {
    // A logarithmic codebook (the aerosols; the precipitation's bar is the
    // stylesheet's) spans from its zero code, so the bar's foot is the
    // unpainted clean air the ticks start at.
    const quantization = variable.quantization;
    to = range ? encodeLog(quantization, range[1]) : quantization.maximumCode;
    if (range) from = encodeLog(quantization, range[0]);
  }
  return legendGradient(buildPalette(variable, session.identity), from, to);
}

/** The instrument-panel copy for a session: the registry's, keyed by what the
 * field is, and a generic card read off the file's own metadata when it is
 * nothing this build knows. The title and unit are then the encoder's own
 * label and unit, and the legend spans the codebook. */
function variableUi(session: VariableSession): VariableUi {
  const spec = session.chartId === null ? null : variableSpec(session.chartId);
  // A volume's code says which altitudes it spans. The reflectivity cube
  // borrows the composite's colours, not its name: what is drawn is the
  // reflectivity on every altitude. The cloud water is a chart of its own.
  const volume = spec ? session.volume : null;
  if (spec && volume) {
    const km = (metres: number) => String(Number((metres / 1000).toFixed(2)));
    const cloud = spec.chart === "clw";
    const span = `${km(volume.altitudes[0]!)}–${km(volume.altitudes[volume.altitudes.length - 1]!)} KM`;
    return {
      code: `${cloud ? spec.code : session.id.toUpperCase()} ${span}`,
      title: cloud ? spec.title : ["3D", "Reflectivity"],
      bufferTitle: spec.bufferTitle,
      label: cloud ? spec.label() : t("varLabelRefl3d"),
      legend: spec.legend(),
      legendInFileUnit: false,
      legendKey: spec.legendKey?.() ?? null,
    };
  }
  const declared = session.vector ? null : hostPaletteLegend(session.variable);
  if (spec) {
    return {
      // A bundle that borrows a registered chart by its GRIB2 identity keeps
      // its own code: the chart's names the registered bundle's step (the
      // EFAS "DIS 6H"), which a daily field of the same parameter is not.
      code: session.id === spec.id ? spec.code : session.id.toUpperCase(),
      title: spec.title,
      bufferTitle: spec.bufferTitle,
      label: spec.label(),
      legend: declared ?? spec.legend(),
      legendInFileUnit: declared !== null,
      legendKey: declared ? null : (spec.legendKey?.() ?? null),
    };
  }
  const variable = session.variable;
  const quantization = variable.quantization;
  // A logarithmic codebook's bar is even in codes, not in values, so its
  // ticks are read off the codes.
  let legend: string[];
  if (declared) {
    legend = declared;
  } else if (quantization.type === "linear") {
    const range: readonly [number, number] = [quantization.offset, quantization.offset + quantization.scale * quantization.maximumCode];
    legend = rangeLegend(range, niceStep(range[1] - range[0]));
  } else {
    legend = logCodebookLegend(quantization);
  }
  return {
    code: session.id.toUpperCase(),
    title: [variable.label],
    bufferTitle: "Data buffer",
    label: variable.label,
    legend,
    legendInFileUnit: true,
    legendKey: null,
  };
}

function updateModelPresentation(): void {
  document.body.dataset.model = selectedModelId;
  modelEyebrow.textContent = modelEyebrowText(selectedModelId);
  if (mosaic) {
    // The eyebrow names the disks actually on screen, and the credit line
    // carries each one's notice (`body[data-credits~=…]` in the stylesheet).
    const names = mosaic.members.map((member) => MOSAIC_MEMBER_NAMES[member.id] ?? FORECAST_MODELS[member.id].label);
    modelEyebrow.textContent = `${modelEyebrowText(selectedModelId)} / ${names.join(" · ")} (0.04°)`;
    const credits = new Set(mosaic.members.map((member) => MOSAIC_MEMBER_CREDITS[member.id]).filter((credit): credit is string => credit !== undefined));
    document.body.dataset.credits = [...credits].join(" ");
  } else {
    delete document.body.dataset.credits;
  }
  for (const row of modelRows) {
    if (row.dataset.model === selectedModelId) row.setAttribute("aria-current", "true");
    else row.removeAttribute("aria-current");
  }
}

function updateVariablePresentation(session: VariableSession): void {
  const ui = variableUi(session);
  const model = FORECAST_MODELS[selectedModelId];
  const pressure = pressureLevelForIdentity(session.identity) !== null;
  document.body.dataset.variable = session.id;
  document.body.classList.toggle("is-pressure", pressure);
  applyBasemapTheme();
  updateModelPresentation();
  variableCode.textContent = `${model.label} / ${ui.code}`;
  dataCardTitle.textContent = ui.bufferTitle;
  // A case is its own page — its title and summary are what a search result
  // or a shared link should say; a live view is its dataset's page (or the
  // home), whose indexed title is whichever view rendered, so it names the
  // kind of thing this is ("forecast map") and not only the field — in the
  // page's language, unlike the English headline over the map.
  applyPageMeta(
    activeCase
      ? {
          path: casePathname(activeCase.id),
          title: localizedText(activeCase.title, locale),
          description: localizedText(activeCase.summary, locale),
        }
      : {
          path: viewPathname(),
          title: t(showingObservations() ? "pageTitleLiveObservation" : "pageTitleLive", {
            // The setup is named for itself, not for the rate it is drawn on.
            variable: setupOn() && session.chartId === SETUP_ANCHOR ? t("varLabelPrecipSetup") : ui.label,
            model: model.label,
            hours: String(Math.round(frameLeadSeconds(frameCount() - 1) / HOUR_SECONDS)),
          }),
          description: liveDescription(),
        },
  );
  // One line at display size: the title sits over the map, and a wrapped
  // serif headline there fights the data underneath it.
  variableTitle.textContent = ui.title.join(" ");
  legend.setAttribute("aria-label", t("legendAria", { label: ui.label }));
  const { unit, parameter } = session.variable;
  // A spread's ticks are spans of the quantity: no offset in °F.
  const difference = isDifferenceStatistic(session.variable.ensemble);
  legendUnit.textContent = variableDisplayUnit(session.variable);
  legendLabels.replaceChildren(...ui.legend.map((label) => {
    const span = document.createElement("span");
    span.textContent = ui.legendInFileUnit
      ? convertFileLegendLabel(unit, label, parameter, difference)
      : convertLegendLabel(unit, label, parameter, difference);
    return span;
  }));
  legendBar.style.background = legendGradientFor(session);
  renderLegendKey(ui.legendKey);
  syncDerivedLegend();
  applyPrecipPhase();
  // A fire field names itself over the map; its key is the derived row,
  // the anchor's colour bar is hidden with the anchor (style.css).
  if (setupOn() && session.chartId === SETUP_ANCHOR) {
    const title = t("varLabelPrecipSetup");
    variableCode.textContent = `${model.label} / SETUP`;
    variableTitle.textContent = title;
    legend.setAttribute("aria-label", t("legendAria", { label: title }));
  }
  const fire = fireField();
  if (fire !== null) {
    const title = t(FIRE_FIELD_TITLE[fire]);
    variableCode.textContent = `${model.label} / ${FIRE_FIELD_CODE[fire]}`;
    variableTitle.textContent = title;
    legend.setAttribute("aria-label", t("legendAria", { label: title }));
  }
  // A radar drawn alone keeps the legend for its own scale.
  const radarProduct = legend.dataset.radar;
  if (radarProduct === "n0b" || radarProduct === "n0g") {
    renderRadarLegend(radarProduct, true);
    if (overlaysControl.lastRadarReadout) applyRadarTitle(overlaysControl.lastRadarReadout);
  }
  if (setupOn() && session.chartId === SETUP_ANCHOR) {
    const key = steppedPrecipitationLegend();
    legendBar.style.background = key.gradient;
    legendLabels.replaceChildren(...key.labels.map((label) => {
      const span = document.createElement("span");
      span.textContent = convertLegendLabel("mm/h", label);
      return span;
    }));
  }
  const total = accumulationOn(session);
  if (total) {
    const key = accumulationLegend();
    const code = windowCode(total.span);
    variableCode.textContent = `${model.label} / APCP ${code}`;
    variableTitle.textContent = `Precipitation ${code} Total`;
    legend.setAttribute("aria-label", t("legendAria", { label: t("accumTotalGloss", { window: code }) }));
    legendUnit.textContent = displayUnit("mm");
    legendBar.style.background = key.gradient;
    legendLabels.replaceChildren(...key.labels.map((label) => {
      const span = document.createElement("span");
      span.textContent = convertLegendLabel("mm", label);
      return span;
    }));
  }
  // Each family remembers the member last on screen, so its rail tile
  // reopens it; the field itself is remembered for the way back from the
  // lines-alone view.
  const lines = view.lines;
  if (lines !== null) lastFamilyMember.set("hgt", lines);
  const fillFamily = view.field === null ? null : familyOf(view.field);
  if (view.field !== null && fillFamily !== null) lastFamilyMember.set(fillFamily, view.field);
  if (view.field !== null) lastField = view.field;
  // The level row: the fill's surfaces when its family has several, and the
  // lines' whenever the run has a surface to chart, with ALONE for the
  // lines-alone view.
  renderLevelRow();
  // The particle overlay belongs to the vector fields, so its switch appears
  // with them.
  particlesToggle.hidden = !session.vector && !compositeFlowPublished() && !fireWind.borrowed;
  // The volume switch belongs to a 2D field on a run that ships a volume.
  syncVolumeTile();
  // The field section follows the field on screen: its tile shows beside
  // the core ones while it is there.
  if (manifest) syncFieldTiles(manifest);
  syncRail();
  syncRailDensity();
  if (activeCase !== null) endCaseOpening();
}

/** Hold the camera to a case's own region. A case is the whole dataset, so
 * zooming out past the point where it fills the viewport only adds empty map,
 * and panning off it leaves nothing to look at. Both limits depend on the
 * viewport, so a resize recomputes them — without moving the camera, because
 * mobile browsers fire resize every time their toolbar slides.
 *
 * `recenter` is the first open without a `#map=` camera (the link's camera
 * outranks the case's). The camera is then the case's own `view` when it
 * names one — a mountain is looked at from a side, pitched, with the
 * relief up — else the fitted framing; the region's limits hold either
 * way, so the view's zoom cannot sit below the fit. */
function applyCaseCamera(showcaseCase: ShowcaseCase, recenter: boolean): void {
  const canvas = map.getCanvas();
  // Drop the standing limits first: they would otherwise constrain the very
  // camera the new ones are measured from.
  map.setMaxBounds(null);
  map.setMinZoom(PLANE_MIN_ZOOM);
  // A case with single-site radar holds the camera to its region and every
  // site's reach, so a sweep running off the region can still be panned to.
  const box =
    showcaseCase.radar && overlaysControl.radarFeed && !overlaysControl.radarFeed.live
      ? radarReachBox(showcaseCase.bbox, overlaysControl.radarFeed.sites, RADAR_REACH_KM)
      : showcaseCase.bbox;
  const limits = caseCameraLimits(box, {
    width: canvas.clientWidth,
    height: canvas.clientHeight,
  });
  if (recenter) {
    const view = showcaseCase.view;
    if (view) {
      map.jumpTo({
        center: view.center,
        zoom: Math.min(Math.max(view.zoom, limits.minZoom), MAX_ZOOM),
        pitch: view.pitch ?? 0,
        bearing: view.bearing ?? 0,
      });
      applyCaseTerrain(view.terrain);
    } else {
      map.jumpTo({ center: limits.center, zoom: limits.minZoom });
    }
  }
  map.setMinZoom(limits.minZoom);
  map.setMaxBounds(limits.bounds);
}

/** Put the ground in the relief a case's view asks for — through the same
 * `setTerrain` the view control's switch uses, so the `terrain` event keeps
 * the address bar, the switch, the lapse row and the peak labels in step.
 * A link that said how the ground is (`?terrain=`, on or off) wins, as
 * does a case that says nothing. */
function applyCaseTerrain(terrain: number | false | undefined): void {
  if (terrain === undefined || urlNamesTerrain || !mapStyleReady) return;
  if (terrain === false) {
    if (map.getTerrain()) map.setTerrain(null);
  } else {
    map.setTerrain({ source: TERRAIN_MESH_SOURCE, exaggeration: terrain });
  }
}

/** Open a case with the volume its view names drawn over the field: the
 * same `ViewState.volume` that `?volume=` and the overlay tile set, so the
 * tile, the address bar and the overlay follow from it once the manifest
 * is open (`applyVolumeOverlay` drops a volume the run does not ship). A
 * link that said anything about the volume (`?volume=`, `off` included)
 * wins, as `?terrain=` wins over the view's relief. Called on the first
 * entry into the case only: a retry or a new run of it never turns back on
 * what the viewer switched off. */
function applyCaseVolume(volume: ForecastBundleId | undefined): void {
  if (volume === undefined || requestedView.volumeRequested) return;
  view.volume = volume;
}

/** The share of the view a regional model's region must fill for the
 * viewer to count as already looking at it. Below this the region is a
 * patch on a wider map — the world view overlaps every region and shows
 * none of them — and opening the model frames it; at or above it, a view
 * zoomed onto some part of the region stays where it is. */
const REGION_IN_VIEW_SHARE = 0.5;

/** Move the camera onto a regional model's own region
 * (`FORECAST_MODELS[].region`) unless the view is already over it; a global
 * model has no region. Unlike a case's camera, nothing is pinned: the
 * limits are computed only to pick the framing, and the world around the
 * region stays reachable, empty as it is. */
function frameModelRegion(): void {
  const region = FORECAST_MODELS[selectedModelId].region;
  if (!region) return;
  const bounds = map.getBounds();
  const view = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] as const;
  if (regionShareOfView(region, view) >= REGION_IN_VIEW_SHARE) return;
  const canvas = map.getCanvas();
  const limits = caseCameraLimits([...region], {
    width: canvas.clientWidth,
    height: canvas.clientHeight,
  });
  map.jumpTo({ center: limits.center, zoom: limits.minZoom });
}

/** Fill the showcase banner: which event this is, and the way back to the
 * list. The run itself is already on the station panel's "model run" line. */
function updateCasePresentation(showcaseCase: ShowcaseCase): void {
  caseTitle.textContent = localizedText(showcaseCase.title, locale);
  caseSummary.textContent = localizedText(showcaseCase.summary, locale);
  caseRegion.textContent = formatRegion(showcaseCase.bbox);
  renderCaseMarkers(showcaseCase);
  renderCaseParts(showcaseCase);
  syncCaseCaption();
  if (overlaysControl.riverCase) overlaysControl.riverCase.renderPanel(caseRiverPanel);
  caseBanner.hidden = false;
}

/** The event's parts as links, the open one marked: each part is a case of
 * its own, so moving to one is opening that case. */
function renderCaseParts(showcaseCase: ShowcaseCase): void {
  const parts = activeCaseParts ?? [];
  casePartList.hidden = parts.length === 0;
  casePartList.replaceChildren(
    ...parts.map((part) => {
      const link = document.createElement("a");
      link.href = caseHref(part.case);
      link.textContent = localizedText(part.label, locale);
      if (part.case === showcaseCase.id) link.setAttribute("aria-current", "page");
      return link;
    }),
  );
}

/** The case's caption at the playhead, in the UI locale; hidden between
 * captions and on a case that has none. */
function syncCaseCaption(): void {
  const text = activeCase?.captions ? captionText(activeCase.captions, stationTime(), locale) : "";
  if (caseCaption.textContent !== text) caseCaption.textContent = text;
  caseCaption.hidden = text === "";
}

/** The case's markers, on the map and as the row of buttons under the
 * summary that opens each one's card. */
let caseMarkers: CaseMarkerLayers | null = null;

function renderCaseMarkers(showcaseCase: ShowcaseCase): void {
  const markers = showcaseCase.markers ?? [];
  caseMarkerList.hidden = markers.length === 0;
  caseMarkerList.replaceChildren(
    ...markers.map((marker) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.kind = marker.kind;
      const glyph = document.createElement("span");
      glyph.className = "case-marker-glyph";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = MARKER_GLYPHS[marker.kind];
      const label = document.createElement("span");
      label.textContent = localizedText(marker.label, locale);
      button.append(glyph, label);
      button.addEventListener("click", () => {
        // A phone's summary would cover the card the marker opens.
        if (phoneLayout.matches) {
          setCaseSummaryOpen(false, false);
          caseToggle.focus();
        }
        map.easeTo({ center: [marker.lon, marker.lat], zoom: Math.max(map.getZoom(), 8) });
        showMarkerCard(marker);
      });
      item.append(button);
      return item;
    }),
  );
  if (markers.length === 0 && caseMarkers === null) return;
  if (!mapStyleReady) return;
  caseMarkers ??= new CaseMarkerLayers(map);
  caseMarkers.setInk(document.body.dataset.ground === "dark");
  caseMarkers.setTime(stationTime());
  caseMarkers.setMarkers(markers, locale);
}

/** A marker's card, in the station card's place: opening either closes
 * the other. */
function showMarkerCard(marker: ShowcaseMarker): void {
  closeStationCard();
  closeTcCard();
  adoptStationCard(
    cardPopup({ className: "station-popup", maxWidth: "320px", offset: 12 })
      .setLngLat([marker.lon, marker.lat])
      .setDOMContent(buildMarkerCard(marker, { locale, formatTime: (time) => formatDate(time) }))
      .addTo(map),
  );
}

/** The path the page is on within its language: a case's, or the live
 * dataset's (`syncUrl` puts the language's prefix before it). */
function viewPathname(): string {
  // The case asked for holds the path until its catalog entry is open, so
  // nothing written meanwhile drops it.
  // A build with no case pages keeps a case on `/` (`?case=`, `syncUrl`).
  const caseId = activeCase?.id ?? requestedCaseId;
  if (caseId !== null) return LANGUAGE_PATHS ? casePathname(caseId) : "/";
  return livePathname(selectedModelId, window.location.pathname);
}

/** A live view's description: its dataset's own on the dataset's page —
 * the one the build wrote into that page's static head (`modelpage.ts`) —
 * and the site's on the home, both in the page's language. */
function liveDescription(): string {
  return viewPathname() === "/" ? t("metaDescription") : modelPageHead(selectedModelId, undefined, locale).description;
}

/** Keep the address bar shareable: reflect the on-screen model into the
 * path and the composition into the query string (replaceState — switches
 * are not history entries). `type` names the primary; `lines` the surface
 * over a filled field, and nothing when the lines are the view. */
function syncUrl(): void {
  const search = searchForView(
    view,
    window.location.search,
    {
      caseId: activeCase?.id ?? null,
      particlesChosen,
    },
    DEFAULT_VARIABLE,
  );
  let withScene = searchWithScene(search, currentScene());
  // The imagery dataset has no field, lines or overlays to name.
  if (imageryMode()) {
    const params = new URLSearchParams(withScene);
    for (const key of ["type", "lines", "particles", "volume"]) params.delete(key);
    withScene = `?${params.toString()}`;
  }
  // A dataset with no page of its own is named in the query on `/`.
  if (!activeCase) withScene = searchForLiveModel(withScene, selectedModelId);
  const caseId = activeCase?.id ?? requestedCaseId;
  if (caseId !== null && !LANGUAGE_PATHS) {
    const params = new URLSearchParams(withScene);
    params.set("case", caseId);
    withScene = `?${params.toString()}`;
  }
  const pathname = LANGUAGE_PATHS ? localizedPath(locale, viewPathname()) : viewPathname();
  if (pathname === window.location.pathname && withScene === window.location.search) return;
  window.history.replaceState(null, "", `${pathname}${withScene}${window.location.hash}`);
}

/** Open a channel and wait for its `ready`: boot, hand it the init message,
 * parse the metadata it answers with. Only the messages of that handshake are
 * routed here — a decoded plane cannot arrive before the session it belongs
 * to exists, because nothing has asked for one yet. */
function initializeChannel(
  channel: DecodeChannel,
  initMessage: unknown,
  transfer: Transferable[],
  sequence: number,
): Promise<{ worker: DecodeChannel; metadata: BundleMetadata; tiles: TileGeometry | null }> {
  return new Promise((resolve, reject) => {
    channel.onmessage = (event: MessageEvent) => {
      const message = event.data as Record<string, unknown>;
      if (sequence !== initializeSequence) return;
      switch (message.type) {
        case "booted":
          channel.postMessage(initMessage, transfer);
          break;
        case "progress":
        case "resident":
          handleStreamMessage(message as StreamMessage);
          break;
        case "ready": {
          try {
            const parsed = parseBundleMetadata(message.metadataJson as string);
            resolve({
              worker: channel,
              metadata: parsed,
              tiles: parseTileGeometry(message.tileGeometry as Uint32Array | null | undefined),
            });
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
          break;
        }
        case "error": {
          const text = String(message.message ?? t("decodeFailed"));
          if (typeof message.requestId === "number") decodeQueue.settle(message.requestId);
          else reject(new Error(text));
          break;
        }
      }
    };
  });
}

/** Route a session's channel to the session itself.
 *
 * Every message a decoder sends names a variable by its `numericId`, which is
 * a *file-local* handle: the encoder numbers a bundle's variables 1..n, so
 * the temperature fill and the pressure lines on top of it both answer about
 * "variable 1". There is no global map from that number to a session, and
 * there must not be — the binding is the closure, one handler per channel. */
function bindChannel(session: VariableSession, sequence: number): void {
  session.worker.onmessage = (event: MessageEvent) => {
    const message = event.data as Record<string, unknown>;
    if (sequence !== initializeSequence) return;
    switch (message.type) {
      case "progress":
      case "resident":
        handleStreamMessage(message as StreamMessage);
        break;
      case "frame":
        decodeQueue.handleFrame(session, message as unknown as DecodedFrameMessage);
        break;
      case "series":
        if (acceptFireWindSeries(session, message as unknown as Parameters<typeof acceptFireWindSeries>[1])) break;
        handleProbeSeries(session, message as unknown as Parameters<typeof handleProbeSeries>[1]);
        break;
      case "error": {
        const text = String(message.message ?? t("decodeFailed"));
        // A row the pinned point could not read is asked for again and is
        // never the map's failure.
        if (probePanelControl.probeSeriesFailed(session, message.requestId, text)) break;
        decodeQueue.settle(message.requestId);
        showError(t("frameDecodeFailed", { message: text }));
        break;
      }
    }
  };
}

/** Half-widths in device pixels for the two weights a chart draws. Thin
 * enough that a 4 hPa surface analysis does not fill in over a low, heavy
 * enough that the emphasised lines read at a glance. */
const CONTOUR_WIDTH = 0.6;
const CONTOUR_EMPHASIS_WIDTH = 1.2;

/** The contour settings for a variable, or null when it is a filled field.
 *
 * Which interval to draw follows the field's `(family, level)` identity;
 * `identity` is a session's, read off the parameter block, and defaults to
 * the naming-convention guess for a poster, which has metadata but no
 * session. The dequantization comes off the bundle's own codebook rather than
 * the level registry: the registry says what to draw, the file says what its
 * codes mean, and a run encoded at a different profile stays correct.
 * A logarithmic codebook has no contour reading at all.
 *
 * The smoothing is measured in cells but meant in degrees, so it follows
 * the grid the plane is on (`contourSmoothingCells`); `longitudeStep` is
 * that grid's, the session's own or the poster's, and the quarter-degree
 * default stands for the callers that only ask whether there is a chart
 * here at all. */
function contourStyleFor(
  variable: BundleVariable,
  identity: VariableIdentity | null = identityForBundleId(variable.id),
  overlay = false,
  longitudeStep = 0.25,
): ContourStyle | null {
  const level = pressureLevelForIdentity(identity);
  if (!level || variable.quantization.type !== "linear") return null;
  const smoothing = contourSmoothingCells(longitudeStep);
  if (overlay) {
    // Lines over another field: no fill of their own, and one ink that reads
    // on every ground the fills use — near-white on the dark theme's slates,
    // the paper theme's ink on white — a shade lighter than the chart's so
    // the field underneath stays the subject.
    return {
      offset: variable.quantization.offset,
      scale: variable.quantization.scale,
      interval: level.contourInterval,
      emphasisInterval: level.emphasisInterval ?? 0,
      values: (level.emphasisContours ?? []).slice(0, MAX_NAMED_CONTOURS),
      lineWidth: CONTOUR_WIDTH,
      emphasisWidth: CONTOUR_EMPHASIS_WIDTH,
      lineColor: isDark ? [1, 1, 1, 0.85] : [0.11, 0.1, 0.09, 0.85],
      fillAlpha: 0,
      smoothing,
    };
  }
  return {
    offset: variable.quantization.offset,
    scale: variable.quantization.scale,
    interval: level.contourInterval,
    emphasisInterval: level.emphasisInterval ?? 0,
    values: (level.emphasisContours ?? []).slice(0, MAX_NAMED_CONTOURS),
    lineWidth: CONTOUR_WIDTH,
    emphasisWidth: CONTOUR_EMPHASIS_WIDTH,
    // Chart lines are drawn in the ground's opposite: near-white on the dark
    // ocean, the paper theme's ink on its chart stock.
    lineColor: isDark ? [0.94, 0.96, 1, 1] : [0.11, 0.1, 0.09, 1],
    // A low-saturation fill under the lines: enough to read a ridge from a
    // trough at a glance, faint enough that the lines stay the subject.
    fillAlpha: 0.45,
    smoothing,
  };
}

/** Set once the style has loaded. `map.isStyleLoaded()` is not that: it
 * also waits for every tile in flight, so it is false after each pan, which
 * is exactly when the labels are asked to come back. */
let mapStyleReady = false;

const contourLabelsControl = createContourLabels({
  map,
  slots,
  get layersAdded() {
    return layersAdded;
  },
  get activeSession() {
    return activeSession;
  },
  get playing() {
    return playing;
  },
  modelDomain,
  sessionCoverage,
  cachedFrame,
  contourStyleFor,
  get mapStyleReady() {
    return mapStyleReady;
  },
});
const { applyLabelInk, refreshLabels, scheduleLabels, clearLabels } = contourLabelsControl;
const thicknessLabels = createThicknessLabels({
  map,
  get playing() {
    return playing;
  },
  get mapStyleReady() {
    return mapStyleReady;
  },
  modelDomain,
});

const marksControl = createMarks({
  map,
  particlesToggle,
  levelRow,
  tcTile,
  soundingTile,
  airportTile,
  synopTile,
  fireTile,
  aqTile,
  alertsTile,
  tcList,
  tcLevelGroup,
  tcSheetControl,
  memberOffsetForFrame,
  get manifest() {
    return manifest;
  },
  get metadata() {
    return metadata;
  },
  get layersAdded() {
    return layersAdded;
  },
  get windLayer() {
    return windLayer;
  },
  get requestedCaseId() {
    return requestedCaseId;
  },
  get activeCase() {
    return activeCase;
  },
  get activeSession() {
    return activeSession;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get requestedFrameIndex() {
    return requestedFrameIndex;
  },
  get initializeSequence() {
    return initializeSequence;
  },
  get generation() {
    return generation;
  },
  get ready() {
    return ready;
  },
  planeCache: planeCache.frames,
  get nextRequestId() {
    return decodeQueue.nextRequestId;
  },
  set nextRequestId(value) {
    decodeQueue.nextRequestId = value;
  },
  view,
  refreshParticleInk,
  formatDate,
  frameValidTime,
  cacheKey,
  probePanelControl,
  resolveProbeAlerts,
  setProbe,
  soundingSection,
  ensureWindGrid,
  requestDecode: decodeQueue.request,
  syncRailDensity,
  syncRail,
  syncCaseCaption,
  get caseMarkers() {
    return caseMarkers;
  },
  syncUrl,
  loadVariable: sessionRegistry.load,
  get mapStyleReady() {
    return mapStyleReady;
  },
  // The overlays are created after the marks; resolve at the call.
  loadLiveRadar: () => loadLiveRadar(),
  get caseFireLoaded() {
    return overlaysControl.caseFireLoaded;
  },
  // The overlays are created after the marks; resolve at the call.
  syncRadarTime: () => syncRadarTime(),
  ensureWindLayer,
});
const { fireWind, syncFireWindArrow, syncTcTime, syncStationTime, trySelectFireWind, renderTcLevelGroup, applyTcView, applyStationView, stationTime, closeStationCard, closeTcCard, adoptStationCard, acceptFireWindSeries, toggleStationProduct, applyFireWind, resetFireWind, renderTcSheet, tcPointAt, showTcCard, stationPointAt, showStationCard, firePointAt, openFire, showAlertsCard, alertsCardShows, loadTc, loadStations } = marksControl;

/** Whether the link named imagery: a case's own picture then does not
 * override it. */
const requestedImageryFromUrl = new URLSearchParams(window.location.search).has("gibs");
/** Whether a case's picture was put up once already: re-entering the case
 * keeps what the viewer chose since. */
let caseImageryApplied = false;

const overlaysControl = createOverlays({
  get appliedBasemapStyle() {
    return appliedBasemapStyle;
  },
  map,
  runTime,
  runTimeLabel,
  variableCode,
  variableTitle,
  legend,
  legendBar,
  legendUnit,
  legendLabels,
  levelRow,
  radarTile,
  legendFolded,
  modelEyebrow,
  caseRiverPanel,
  riverCredit,
  contextCredit,
  get metadata() {
    return metadata;
  },
  slots,
  get activeCase() {
    return activeCase;
  },
  get activeSession() {
    return activeSession;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get requestedFrameIndex() {
    return requestedFrameIndex;
  },
  sessions: sessionRegistry.sessions,
  view,
  get selectedVariableId() {
    return selectedVariableId;
  },
  sayText,
  applyDatasetWording,
  frameValidTime,
  scheduleProbeRender,
  caseImageryOn,
  syncRailDensity,
  syncRail,
  renderLegendKey,
  updateVariablePresentation,
  applyCaseCamera,
  syncUrl,
  viewPathname,
  get mapStyleReady() {
    return mapStyleReady;
  },
  applyStationView,
  stationTime,
  get fireField() {
    return fireField;
  },
});
const { syncFillSuppressed, stampField, renderRadarLegend, applyRadarTitle, RADAR_REACH_KM, loadLiveRadar, syncRadarTime, applyRadarView, syncRiverRamp, loadCaseRadar, loadCaseFire, loadCaseRiver, loadCaseContext, radarSiteAt, selectRadarSite } = overlaysControl;

radarTile.addEventListener("click", () => {
  const on = !view.marks.radar.on;
  // Turned on in a case, the tile opens the case's own site; elsewhere it
  // shows the sites, and a click on one opens it.
  const site = on ? (view.marks.radar.site ?? activeCase?.radar?.defaultSite ?? null) : view.marks.radar.site;
  view.marks.radar = { ...view.marks.radar, on, site };
  syncUrl();
  applyRadarView();
});


tcTile.addEventListener("click", () => {
  view.marks.tc = { ...view.marks.tc, off: !view.marks.tc.off };
  syncUrl();
  void applyTcView();
});
soundingTile.addEventListener("click", () => toggleStationProduct("soundings"));
airportTile.addEventListener("click", () => toggleStationProduct("airports"));
synopTile.addEventListener("click", () => toggleStationProduct("synop"));
fireTile.addEventListener("click", () => toggleStationProduct("fire"));
aqTile.addEventListener("click", () => toggleStationProduct("aq"));
alertsTile.addEventListener("click", () => toggleStationProduct("alerts"));

/** Add the slot layers to the map on first use, fill under the relief over
 * the fields, lines over it, both under
 * the basemap's boundaries and names; the particles, created later, go over
 * both. Grid configuration is the caller's business — poster and bundle
 * planes use different grids. */
function ensureLayers(): void {
  if (layersAdded) return;
  map.addLayer(slots.fill.layer, FIELD_ANCHOR_LAYER);
  // The derived fields sit over the fill and under the lines: a tint over
  // the rain, the isobars over both.
  for (const derived of Object.values(composite.layers)) {
    derived.layer.setVisible(false);
    map.addLayer(derived.layer, FIELD_ANCHOR_LAYER);
  }
  precipPhase.frostLayer.setVisible(false);
  map.addLayer(precipPhase.frostLayer, FIELD_ANCHOR_LAYER);
  map.addLayer(slots.lines.layer, FORECAST_ANCHOR_LAYER);
  layersAdded = true;
  // Member slots made before the layers were: under the relief, like every
  // one made after.
  for (const member of mosaic?.members ?? []) {
    if (member.slot && !map.getLayer(member.slot.layer.id)) map.addLayer(member.slot.layer, FIELD_ANCHOR_LAYER);
  }
  // The session may have been presented before there was a map to draw on.
  applyPrecipPhase();
}

/** Empty a slot: nothing drawn, no session, and nothing waited on. The
 * session itself stays resident, like every session that leaves the screen. */
/** `keepPicture` leaves the last frame drawn until the next session's first
 * one replaces it: a case opened in place, the same field a day on, never
 * blanks the map between them. */
function detachSlot(slot: RasterSlot, keepPicture = false): void {
  slot.session = null;
  slot.displayedReal = null;
  slot.shownKey = null;
  slot.shownGuns = [];
  slot.wantedKey = null;
  if (!keepPicture) slot.layer.setVisible(false);
}

/** Whether a chart's bottom code is no data (`VariableSpec.floorIsNoData`):
 * the satellite imagery's, and no other field's. */
function floorIsNoData(chartId: KnownBundleId | null): boolean {
  return chartId !== null && (variableSpec(chartId)?.floorIsNoData ?? false);
}

/** How a chart is reconstructed between cells (`VariableSpec.sampling`):
 * bicubic for every field the table does not say otherwise of, an unknown
 * one included, unless the embedding page declared otherwise for the
 * bundle (`hostPaletteSampling`). */
function samplingFor(chartId: KnownBundleId | null, bundleId: string): Sampling {
  const declared = hostPaletteSampling(bundleId);
  if (declared) return declared;
  return chartId === null ? "smooth" : (variableSpec(chartId)?.sampling ?? "smooth");
}

/** A scalar field's own palette: the stepped key for the rate in the
 * precipitation setup, its ramp otherwise. */
function scalarPalette(session: VariableSession): Uint8Array {
  return setupOn() && session.chartId === SETUP_ANCHOR
    ? steppedPrecipitationPalette(session.variable)
    : buildPalette(session.variable, session.identity);
}

/** Point a slot's layer at a session: its palette, its contour style (the
 * chart's own when the lines are the view, the overlay's over a field), and
 * magnitude mode for wind. */
function configureSlotLayer(slot: RasterSlot, session: VariableSession, overlay: boolean): void {
  slot.session = session;
  if (session.id === activeCase?.river?.color) syncRiverRamp();
  const { layer } = slot;
  if (session.volume) {
    // The volume layer draws it; the plane layer would show one level flat.
    layer.setCompositeField(null);
    layer.setVectorField(null);
    layer.setContours(null);
    layer.setPalette(buildPalette(session.variable, session.identity));
    layer.setVisible(false);
    const volumeView = ensureVolumeLayer();
    const volumeGrid = volumeGridOf(session);
    if (volumeGrid) {
      volumeView.configure(volumeGrid, session.volume);
      volumeView.setPalette(buildPalette(session.variable, session.identity));
    }
  } else if (session.composite) {
    // A composite is a picture: its three guns drawn straight as colour
    // through the same projection, blend and coverage clip, no palette.
    const field = compositeField(session);
    layer.setContours(null);
    layer.setVectorField(null);
    layer.setCompositeField(field);
    layer.setFloorNoData(false);
    layer.setSampling("smooth");
    // The shader reads no palette in this mode, but the layer draws
    // nothing until it holds one; the red gun's own will do.
    layer.setPalette(buildPalette(session.variable, null));
    // Without linear codebooks on all three guns there is no colour to
    // reconstruct, and a gun on its own would be a false picture.
    layer.setVisible(field !== null);
  } else if (session.vector) {
    // A vector field is a filled field like every other layer — the
    // magnitude, colored through the same shader from the u/v pair in one
    // pass — and the particles ride over it as an optional overlay.
    const field = windVectorField(session);
    layer.setContours(null);
    layer.setCompositeField(null);
    layer.setVectorField(field);
    layer.setPalette(vectorPalette(session));
    // Without linear codebooks on both components there is no speed to
    // color; the particle overlay is then the whole layer.
    layer.setVisible(field !== null);
  } else {
    layer.setCompositeField(null);
    layer.setVectorField(null);
    layer.setPalette(scalarPalette(session));
    if (!overlay) paletteTotals = false;
    layer.setContours(contourStyleFor(session.variable, session.identity, overlay, gridMapFor(geoGrid(session.metadata)).nominalStepDegrees()));
    layer.setFloorNoData(floorIsNoData(session.chartId));
    layer.setSampling(samplingFor(session.chartId, session.variable.id));
    // An overlay shows nothing until its first plane lands: the slot may
    // still hold another surface's plane, and lines of the wrong level over
    // the field would be worse than none.
    layer.setVisible(!overlay);
  }
}

/** Turn the particle overlay on or off. Never a reload: the speed field on
 * screen is the same either way, so this is a visibility flip plus the tiles
 * the session should now be fetching — off, wind narrows to the viewport like
 * any other streaming scalar; on, it needs the whole grid again because the
 * particles respawn across all of it. */
function setParticlesEnabled(next: boolean): void {
  if (view.particles === next) return;
  view.particles = next;
  particlesChosen = true;
  syncRail();
  try {
    localStorage.setItem(PARTICLES_KEY, next ? "1" : "0");
  } catch {
    // The URL below still carries the choice for this session.
  }
  syncUrl();
  const session = activeSession;
  if (!session) return;
  if (!session.vector) {
    // Over a case's own fields the particles run off the wind it borrows.
    if (fireWind.borrowed) {
      if (!next) windLayer?.setVisible(false);
      else if (activeFrameIndex !== null) trySelectFireWind(activeFrameIndex);
      return;
    }
    // Over a scalar fill the particles are the setup's flow, when it
    // has one: a visibility flip, and the frame's planes handed over again.
    if (!composite.flow) return;
    if (next) {
      ensureWindLayer();
      ensureWindGrid(composite.flow);
    }
    windLayer?.setVisible(next);
    if (next && activeFrameIndex !== null) trySelectComposite(activeFrameIndex);
    return;
  }
  if (next) {
    ensureWindLayer();
    ensureWindGrid(session);
  }
  windLayer?.setVisible(next);
  refreshViewportTiles();
  // refreshViewportTiles only re-selects when the tile set actually changed
  // (a downloaded bundle narrows nothing), and an overlay just switched on
  // still has to be handed the planes it was not being given.
  const target = requestedFrameIndex ?? activeFrameIndex;
  if (target !== null) trySelectFrame(target);
}

/** The cells the volume layer holds: the close-up's tiles, or null for the
 * whole grid. Taken from the box, not from what a frame's planes were
 * decoded for: a session already resident decodes whole planes, which hold
 * the box as well as tiles decoded for it do. */
function volumeRegion(session: VariableSession) {
  if (!volumeFocus || !session.tiles) return null;
  const grid = session.metadata.grid;
  const rects = viewportTileRects(session.metadata, session.tiles, volumeFocus, 0);
  return tileRegion(rects, session.tiles, grid.width, grid.height);
}

/** A press on one of the drag tools in the view tile: clear what it holds,
 * or arm it for the next drag, or disarm it. The section's is the volume's
 * over a volume and the cross-section's elsewhere. */
function pressDragTool(button: "box" | "section"): void {
  const kind: VolumeToolKind = button === "section" && !activeSession?.volume ? "cross" : button;
  volumeTool ??= new VolumeTool(map, finishVolumeDrag, () => syncVolumeTools(), crossSection.preview);
  if (kind === "box" && volumeFocus) {
    volumeTool.arm(null);
    setVolumeFocus(null);
    return;
  }
  if (kind === "section" && volumeSection) {
    volumeTool.arm(null);
    volumeSection = null;
    volumeLayer?.setSection(null);
    syncVolumeTools();
    return;
  }
  if (kind === "cross" && crossSection.active) {
    volumeTool.arm(null);
    crossSection.clear();
    return;
  }
  if (volumeTool.armed !== kind) measureTool?.arm(null);
  volumeTool.arm(volumeTool.armed === kind ? null : kind);
  if (volumeTool.armed === "cross") crossSection.armed();
}

function finishVolumeDrag(drag: VolumeDrag): void {
  if (drag.kind === "box") {
    setVolumeFocus(boxBounds(drag.start, drag.end));
  } else if (drag.kind === "cross") {
    crossSection.drew(drag.start, drag.end);
  } else {
    volumeSection = [drag.start, drag.end];
    volumeLayer?.setSection(volumeSection);
    syncVolumeTools();
  }
}

/** Close in on a box (the camera flies to it; its tiles are decoded at the
 * finest tier the budget allows) or open back out to the whole volume. */
function setVolumeFocus(focus: typeof volumeFocus): void {
  volumeFocus = focus;
  if (focus) {
    map.fitBounds(
      [
        [focus.west, focus.south],
        [focus.east, focus.north],
      ],
      { padding: 96, pitch: 55, duration: 1200 },
    );
  } else {
    volumeLayer?.setRegion(null);
  }
  // The move's own moveend re-tiers and refreshes the tiles; a cleared box
  // with the camera at rest needs both now.
  refreshViewportTiles();
  scheduleRetier();
  if (requestedFrameIndex !== null) trySelectFrame(requestedFrameIndex);
  syncVolumeTools();
}

function clearVolumeSelection(): void {
  volumeTool?.arm(null);
  volumeFocus = null;
  volumeSection = null;
  volumeLayer?.setRegion(null);
  volumeLayer?.setSection(null);
}

function syncVolumeTools(): void {
  const volume = activeSession?.volume != null;
  viewControl.setVolumeTools({
    boxAvailable: volume,
    sectionAvailable: volume || crossSection.offered,
    box: volumeFocus !== null || volumeTool?.armed === "box",
    section: volume ? volumeSection !== null || volumeTool?.armed === "section" : crossSection.active || volumeTool?.armed === "cross",
  });
}

/** Create the volume layer on first use, above the plane layers and
 * below the boundary lines. `?vexag=` sets its vertical exaggeration; with
 * none, the volume's own default applies (volume.ts). */
function ensureVolumeLayer(): VolumeLayer {
  if (!volumeLayer) {
    volumeLayer = new VolumeLayer((message) => showError(message), parseVerticalExaggerationFromSearch(window.location.search));
  }
  if (!volumeLayerAdded) {
    map.addLayer(volumeLayer, FORECAST_ANCHOR_LAYER);
    volumeLayerAdded = true;
  }
  return volumeLayer;
}

/** Create the wind particle layer on first use, above the scalar plane and
 * below the boundary lines. */
function ensureWindLayer(): WindParticleLayer {
  if (!windLayer) {
    windLayer = new WindParticleLayer((message) => showError(message));
    windLayer.animate = !reducedMotion.matches;
    // The field below already colors speed; a second ramp on top of it would
    // read as mud, so the particles are drawn in one ink.
    windLayer.setInk(particleInk());
  }
  if (!windLayerAdded) {
    map.addLayer(windLayer, FORECAST_ANCHOR_LAYER);
    windLayerAdded = true;
  }
  return windLayer;
}

/** Fast channel change: paint the variable's tiny first-frame poster
 * (half-resolution f000 plane) while the real stream loads. Best-effort —
 * any failure just means the map stays as it was until real data arrives. */
async function showPoster(variableId: ForecastBundleId, sequence: number): Promise<void> {
  if (!manifest || !isPosterSupported()) return;
  const descriptor = manifest.bundles.find((bundle) => bundle.variable === variableId)?.poster;
  if (!descriptor) return;
  try {
    const plane = await fetchPoster(artifactUrl(descriptor.path, descriptor.crc32, manifestUrl), descriptor);
    if (sequence !== initializeSequence || selectedVariableId !== variableId) return;
    const slot = slotFor(variableId);
    // A real frame of this variable beat the poster to the screen.
    if (slot.displayedReal === variableId) return;
    const posterMetadata = parseBundleMetadata(descriptor.metadataJson);
    const variable = posterMetadata.variables.find((item) => item.id === variableId);
    if (!variable) return;
    ensureLayers();
    const target = slot.layer;
    target.configureGrid(posterMetadata);
    target.setDomain(modelDomain(posterMetadata));
    slot.gridSource = posterMetadata;
    slot.displayedReal = null;
    slot.shownKey = null;
    slot.shownGuns = [];
    // Every poster is one scalar plane, even the wind bundle's: switching
    // away from wind has to leave magnitude mode before this uploads.
    target.setVectorField(null);
    target.setPalette(buildPalette(variable));
    target.setContours(contourStyleFor(variable, undefined, false, gridMapFor(geoGrid(posterMetadata)).nominalStepDegrees()));
    target.setFloorNoData(floorIsNoData(registeredBundleId(identityForBundleId(variable.id))));
    target.setSampling(samplingFor(registeredBundleId(identityForBundleId(variable.id)), variable.id));
    target.setFrame(plane);
    target.setVisible(true);
  } catch (error) {
    console.warn("poster skipped:", error);
  }
}

/** Adopt the session's time axis as the timeline's. Axes can differ per
 * variable (ECMWF prate starts at the first real step, not the analysis
 * frame), so on a change the slider, ticks, and day strip are rebuilt and the
 * playhead is remapped to the nearest frame of the same forecast hour. */
function syncTimeline(session: VariableSession): void {
  const previous = metadata?.time ?? null;
  const previousLead = previous
    ? frameOffsets(previous).map((offset) => offset * axisUnitSeconds(previous))
    : null;
  metadata = session.metadata;
  const time = metadata.time;
  // An observation window is named by its newest frame, not by where it
  // starts: that is what a viewer of a live feed wants to know. Stamped in
  // UTC like a run cycle.
  if (showingObservations()) stampField(formatStamp(frameValidTime(frameCount() - 1), "UTC"));
  // A record of days is named by the days it spans, and its track's ends by
  // their dates; both before the same-axis return, since the next year of a
  // record is the same axis on another run time.
  if (showingDailyRecord()) {
    const first = formatUtcDay(frameValidTime(0));
    const last = formatUtcDay(frameValidTime(frameCount() - 1));
    stampField(`${first} – ${last} UTC`);
    trackStart.textContent = first.slice(5);
    trackHorizon.textContent = last.slice(5);
  }
  if (previous && sameTimeAxis(previous, time)) {
    return;
  }
  // Short axes play too fast at the default rate; the opening speed follows
  // the loop's real length until the viewer overrides it.
  if (!playbackFpsChosen) setPlaybackFps(defaultFpsForLoop(loopUnits()), false);
  const previousIndex = activeFrameIndex ?? Number(slider.value);
  const firstLead = frameOffsets(time)[0]! * axisUnitSeconds(time);
  const lead = previousLead
    ? (previousLead[Math.min(previousIndex, previousLead.length - 1)] ?? firstLead)
    : firstLead;
  const index = nearestFrameIndex(lead);
  slider.max = String(time.frameCount - 1);
  slider.value = String(index);
  activeFrameIndex = null;
  requestedFrameIndex = null;
  // Both ends of the track name a lead time, not the clock: the first frame
  // is the analysis on most axes, the first real step on a series that
  // skips it (ECMWF prate, the gust), and the window's start on an
  // observation.
  const offsets = frameOffsets(time);
  if (!showingDailyRecord()) {
    trackStart.textContent = formatTrackEnd(offsets[0]! * axisUnitSeconds(time));
    trackHorizon.textContent = formatTrackEnd(offsets.at(-1)! * axisUnitSeconds(time));
  }
  buildTimeline();
  dataCardIndex.textContent = `${time.frameCount}F`;
  buildPreloadSegments(time.frameCount);
  // A static field's one frame has no transport; a time series restores it.
  slider.disabled = isStaticAxis();
  playButton.disabled = isStaticAxis();
  speedButton.disabled = isStaticAxis();
  setLoopExportEnabled(!isStaticAxis());
}

/** An end label of the track: a lead time in whole hours, `+0H` to `+240H`. */
function formatTrackEnd(leadSeconds: number): string {
  return `+${Math.round(leadSeconds / HOUR_SECONDS)}H`;
}

function applyVariable(session: VariableSession): void {
  if (!layersAdded) return;
  // Another level's labels, or a filled field's none, replace the last.
  clearLabels();
  activeSession = session;
  activeVariable = session.variable;
  selectedVariableId = session.id;
  // The composition follows the session that actually landed: a slot the
  // run could not fill has already emptied by now.
  setComposition(compositionForPrimary(session.id, view.lines));
  syncTimeline(session);
  const slot = slotFor(session.id);
  configureSlotLayer(slot, session, false);
  // The fill slot is only ever primary: with a surface as the view it goes
  // dark. The lines slot is reconciled against the composition below.
  if (slot !== slots.fill) detachSlot(slots.fill);
  const wind = session.vector;
  if (wind && view.particles) {
    ensureWindLayer();
    ensureWindGrid(session);
    // Back from the setup's flow, if it was on: the wind's own ink.
    windLayer?.setInk(particleInk());
  }
  windLayer?.setVisible(wind && view.particles);
  volumeLayer?.setVisible(session.volume !== null);
  if (!session.volume) clearVolumeSelection();
  syncVolumeTools();
  applyOverlays();
  applyVolumeOverlay();
  applyMosaicMembers();
  applyComposite();
  applyFireDerived();
  applyThickness();
  applyFireWind();
  applyRadarView();
  syncLapse();
  updateVariablePresentation(session);
  syncUrl();
  embedHub?.emitSource();
  updateCacheReadout();
  // The data card reflects only the variable on screen: its own delivery
  // format, its own downloaded bytes, and its own delivery state — never a
  // cross-variable total.
  preloadFormat.value = formatReadout(session);
  refreshDataCard(session);
  // Sessions differ in grid, tiling and delivery, so the view's tiles are the
  // new session's to answer.
  refreshViewportTiles();
  const index = activeFrameIndex ?? Number(slider.value);
  trySelectFrame(index);
  // The other variable has its own codebook, unit and grid, and its own
  // samples in the frame cache — and, on a tiled bundle, its own series to
  // read for the pinned cell.
  if (probePanelControl.probe) {
    seedProbeFromCache();
    requestAllProbeSeries();
    ensureProbeSessions();
    scheduleProbeRender();
  }
}

const reliefControl = createRelief({
  map,
  get sceneApplied() {
    return sceneApplied;
  },
  sessionOffsetForLead,
  get manifest() {
    return manifest;
  },
  slotFor,
  get activeSession() {
    return activeSession;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get initializeSequence() {
    return initializeSequence;
  },
  sessions: sessionRegistry.sessions,
  frameLeadSeconds,
  terrainColumnLevels,
  requestDecode: decodeQueue.request,
  loadVariable: sessionRegistry.load,
});
const { syncLapse, requestColumnFrame, acceptReliefPlane, acceptColumnPlane } = reliefControl;

// ---------------------------------------------------------------------------
// The geostationary mosaic (mosaic.ts): a view over several satellite
// datasets. The primary member's run is `manifest` and its session the
// fill slot's, as for any dataset; every other member that answered has a
// slot of its own, clipped to its band and following the playhead by valid
// time, opened for whichever bundle the primary shows.

/** The spacecraft a member's run comes from, for the eyebrow. */
const MOSAIC_MEMBER_NAMES: Partial<Record<ForecastModelId, string>> = {
  himawari: "HIMAWARI-9",
  goeswest: "GOES-18",
  goeseast: "GOES-19",
  meteosat: "METEOSAT-12",
} as Partial<Record<ForecastModelId, string>>;

/** The credit line's notice for a member (`data-credit-model`). */
const MOSAIC_MEMBER_CREDITS: Partial<Record<ForecastModelId, string>> = {
  himawari: "himawari",
  goeswest: "goes",
  goeseast: "goes",
  meteosat: "meteosat",
} as Partial<Record<ForecastModelId, string>>;

/** Read every member's pointer and manifest at once; a member whose
 * pointer is missing, whose manifest this shell refuses, or whose feed
 * fails outright is left out — the mosaic never fails on one disk. */
async function openMosaicMembers(model: ForecastModelId): Promise<MosaicMember[]> {
  const infos = mosaicMembers(model);
  const settled = await Promise.allSettled(infos.map((info) => fetchManifest(dataBaseUrl(), info.id)));
  const members: MosaicMember[] = [];
  for (const [index, result] of settled.entries()) {
    const info = infos[index]!;
    if (result.status === "rejected") {
      // Diagnostics stay English: an absent disk is a console note.
      console.warn(`mosaic: ${info.id} not opened:`, result.reason instanceof Error ? result.reason.message : result.reason);
      continue;
    }
    members.push({
      id: info.id,
      manifest: result.value.manifest,
      manifestUrl: result.value.manifestUrl,
      run: result.value.latest.run,
      manifestCrc: result.value.latest.manifestCrc32,
      band: { start: 0, width: 360 },
      slot: null,
      wanted: null,
    });
  }
  return members;
}

/** Which member drives the timeline (`primaryMember`): the finest cadence,
 * then the disk under the camera, then the newest window. */
function mosaicPrimaryId(members: readonly MosaicMember[]): ForecastModelId | null {
  const bands = mosaicBands(
    members.map((member) => ({ id: member.id, subLongitude: FORECAST_MODELS[member.id].subLongitude ?? 0 })),
  );
  return primaryMember(
    members.map((member) => ({
      id: member.id,
      cadenceSeconds: FORECAST_MODELS[member.id].cadenceSeconds ?? 600,
      runTime: Date.parse(member.manifest.runTime),
      band: bands.get(member.id),
    })),
    map.getCenter().lng,
  );
}

/** Cut the globe between the present members and hand each its band: the
 * primary's to the fill slot, the others' to their own. */
function applyMosaicBands(): void {
  if (!mosaic) return;
  const bands = mosaicBands(
    mosaic.members.map((member) => ({ id: member.id, subLongitude: FORECAST_MODELS[member.id].subLongitude ?? 0 })),
  );
  for (const member of mosaic.members) {
    member.band = bands.get(member.id) ?? { start: 0, width: 360 };
    if (member.id === mosaic.primary) {
      slots.fill.band = member.band;
      slots.fill.layer.setBand(member.band);
    } else if (member.slot) {
      member.slot.band = member.band;
      member.slot.layer.setBand(member.band);
    }
  }
}

/** Forget the mosaic: its member slots leave the map, their sessions end,
 * and the fill slot draws the whole grid again. */
function resetMosaic(): void {
  if (mosaic) {
    for (const member of mosaic.members) {
      if (!member.slot) continue;
      detachSlot(member.slot);
      if (map.getLayer(member.slot.layer.id)) map.removeLayer(member.slot.layer.id);
      member.slot = null;
    }
  }
  sessionRegistry.endMembers();
  mosaic = null;
  slots.fill.band = null;
  slots.fill.layer.setBand(null);
  delete document.body.dataset.credits;
}

/** The member slot for a non-primary member, made on first use and put on
 * the map with the fill, under the relief and the lines, so a chart drawn
 * over the mosaic stays on top. */
function ensureMemberSlot(member: MosaicMember): RasterSlot {
  if (member.slot) return member.slot;
  const slot = makeSlot("member", `member-${member.id}`);
  slot.member = member;
  slot.band = member.band;
  slot.layer.setBand(member.band);
  member.slot = slot;
  if (layersAdded) map.addLayer(slot.layer, FIELD_ANCHOR_LAYER);
  return slot;
}

/** The rung of a member's own ladder at the primary's: the variant of
 * the same width, else the nearest one, or the full grid when the primary
 * is on it. Every disk of a mosaic is cut on the same step and size, so
 * the widths match rung for rung. */
function memberTier(member: MosaicMember, variableId: ForecastBundleId, shown: VariantDescriptor | null): VariantDescriptor | null {
  if (!shown) return null;
  const variants = member.manifest.bundles.find((bundle) => bundle.variable === variableId)?.variants ?? [];
  let best: VariantDescriptor | null = null;
  for (const variant of variants) {
    if (!best || Math.abs(variant.width - shown.width) < Math.abs(best.width - shown.width)) best = variant;
  }
  return best;
}

function memberWantedKey(variableId: ForecastBundleId, tier: VariantDescriptor | null): string {
  return `${variableId}@${tier?.width ?? "full"}`;
}

/** Reconcile every other member with the primary: each opens the bundle
 * the primary shows on the primary's rung — after it, never blocking it —
 * and a member whose run does not ship that bundle empties for it. A
 * change of rung keeps the member's frame up until the new session's
 * first one lands, as the primary's does. */
function applyMosaicMembers(): void {
  if (!mosaic || !activeSession || !layersAdded) return;
  const wanted = activeSession.id;
  const sequence = initializeSequence;
  for (const member of mosaic.members) {
    if (member.id === mosaic.primary) continue;
    const slot = ensureMemberSlot(member);
    const tier = memberTier(member, wanted, activeSession.variant);
    const key = memberWantedKey(wanted, tier);
    if (member.wanted === key) continue;
    member.wanted = key;
    if (slot.session && slot.session.id !== wanted) detachSlot(slot);
    if (!hasBundle(member.manifest, wanted)) {
      if (slot.session) detachSlot(slot);
      continue;
    }
    const resident = sessionRegistry.member(member.id, wanted);
    const stale = resident && !sameTier(resident.variant, tier) ? resident : null;
    sessionRegistry.load(wanted, sequence, "overlay", member, { replace: stale !== null, tier })
      .then((session) => {
        if (sequence !== initializeSequence || !ready) return;
        if (member.wanted !== key || member.slot !== slot) return;
        attachMember(slot, session);
        if (stale && stale !== session) disposeSession(stale);
        // A load already in flight for the bundle answered at its own rung:
        // weigh the member again now that it has settled.
        if (!sameTier(session.variant, tier)) {
          member.wanted = null;
          applyMosaicMembers();
        }
      })
      .catch((error: unknown) => {
        if (sequence !== initializeSequence) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.warn(`mosaic: ${member.id} ${wanted} not opened:`, error instanceof Error ? error.message : error);
      });
  }
}

/** Put a member's session in its slot and hand it the frame on screen. */
function attachMember(slot: RasterSlot, session: VariableSession): void {
  configureSlotLayer(slot, session, true);
  refreshViewportTiles();
  const index = activeFrameIndex ?? requestedFrameIndex ?? Number(slider.value);
  planeCache.sendPrefetchWindow(index);
  if (activeFrameIndex !== null) trySelectOverlayFrame(slot, activeFrameIndex);
  else requestOverlayDecode(slot, index);
  if (probePanelControl.probe) requestProbeSeries(session);
}

/** The session the pinned point reads on a mosaic: the member whose band
 * holds the pin's longitude, else the primary's as on any dataset. */
function probeSession(): VariableSession | null {
  if (!mosaic || !probePanelControl.probe) return activeSession;
  for (const member of mosaic.members) {
    if (member.id === mosaic.primary || !member.slot?.session) continue;
    if (bandContains(member.band, probePanelControl.probe.longitude)) return member.slot.session;
  }
  return activeSession;
}

/** A member's frame keys for every primary frame, by valid time, -1 where
 * it has none: what the pinned point's series is read by. */
function memberProbeOffsets(session: VariableSession): number[] {
  return frameAxis().map((_, index) => memberOffsetForFrame(session, index) ?? -1);
}

/** Poll the members' pointers: a changed primary reopens the view as any
 * new run does; a changed other member swaps its own sessions alone; a
 * member that has appeared changes the bands. */
async function checkMosaicForNewRuns(): Promise<void> {
  if (!mosaic || document.hidden || switchingVariable) return;
  const current = mosaic;
  const infos = mosaicMembers(selectedModelId);
  const settled = await Promise.allSettled(infos.map((info) => fetchLatestPointer(dataBaseUrl(), info.id)));
  if (mosaic !== current || !ready) return;
  let bandsChanged = false;
  for (const [index, result] of settled.entries()) {
    const info = infos[index]!;
    const member = current.members.find((item) => item.id === info.id);
    if (result.status === "rejected") continue;
    const latest = result.value;
    if (member && latest.manifestCrc32 === member.manifestCrc) continue;
    if (member?.id === current.primary) {
      // The primary's run moved: the ordinary new-run path, keeping the
      // playhead by observation time.
      if (metadata) {
        const frame = activeFrameIndex ?? Number(slider.value);
        resumeOnNewRun = { validTime: frameValidTime(frame), atEnd: frame >= frameCount() - 1, playing };
      }
      void initialize();
      return;
    }
    try {
      const loaded = await fetchManifest(dataBaseUrl(), info.id);
      if (mosaic !== current || !ready) return;
      if (member) {
        member.manifest = loaded.manifest;
        member.manifestUrl = loaded.manifestUrl;
        member.run = loaded.latest.run;
        member.manifestCrc = loaded.latest.manifestCrc32;
        member.wanted = null;
        sessionRegistry.endMembers(member.id);
        if (member.slot) detachSlot(member.slot);
      } else {
        current.members.push({
          id: info.id,
          manifest: loaded.manifest,
          manifestUrl: loaded.manifestUrl,
          run: loaded.latest.run,
          manifestCrc: loaded.latest.manifestCrc32,
          band: { start: 0, width: 360 },
          slot: null,
          wanted: null,
        });
        bandsChanged = true;
      }
    } catch {
      // A member that cannot be read stays as it was until the next poll.
    }
  }
  if (bandsChanged) {
    applyMosaicBands();
    updateModelPresentation();
  }
  applyMosaicMembers();
}

/** The dataset a model's missing fields are read from, the same cycle's, and
 * which of them. sflux publishes no pressure level and no phase; GFS's 0.25°
 * files are the same model. */
const BORROWED_BUNDLES: Partial<Record<ForecastModelId, { from: ForecastModelId; wanted: (id: ForecastBundleId) => boolean }>> = {
  sflux: {
    from: "gfs",
    wanted: (id) => bundleLevel(id) !== null || id === "prmsl" || id === "ptype" || id === "cpofp" || id === "fzlvl",
  },
};

/** The run's manifest with what it reads from another's. A cycle the lender has
 * not published is shown without them: the dataset's own fields are still
 * right, and a pressure chart of another cycle would not be. */
async function withBorrowedBundles(model: ForecastModelId, own: ForecastManifest, run: string): Promise<ForecastManifest> {
  const borrowing = BORROWED_BUNDLES[model];
  if (!borrowing) return own;
  try {
    const lender = await fetchRunManifest(dataBaseUrl(), borrowing.from, run);
    return borrowBundles(own, lender.manifest, lender.manifestUrl, borrowing.wanted);
  } catch (error) {
    console.warn(`${model}: ${borrowing.from}.${run} not read:`, error instanceof Error ? error.message : error);
    return own;
  }
}

/** A value past anything the freezing line's plane holds, so the contour family
 * at its multiples is the one line at 0. */
const FROST_LINE_INTERVAL = 10000;
const PHASE_LABELS_SOURCE = "precip-phase-labels";
const PHASE_LINE_LABELS_LAYER = "precip-phase-line-labels";
const PHASE_ZONE_LABELS_LAYER = "precip-phase-zone-labels";
/** During playback the labels move at most this often, like the isobars'. */
const PHASE_LABELS_PLAYBACK_MS = 1000;

function frostLineInk(): readonly [number, number, number, number] {
  return isDark ? [0.55, 0.85, 1, 0.95] : [0.04, 0.32, 0.72, 0.95];
}

function freezingZoneInk(): readonly [number, number, number, number] {
  return isDark ? [1, 0.5, 0.52, 0.9] : [0.7, 0.05, 0.18, 0.9];
}

function frostLineStyle(): ContourStyle {
  const { offset, scale } = FROST_PLANE_VARIABLE.quantization as LinearQuantization;
  return {
    offset,
    scale,
    interval: FROST_LINE_INTERVAL,
    emphasisInterval: 0,
    values: [],
    lineWidth: 1.3,
    emphasisWidth: 0,
    lineColor: frostLineInk(),
    fillAlpha: 0,
    smoothing: precipPhase.height.session ? contourSmoothingCells(gridMapFor(geoGrid(precipPhase.height.session.metadata)).nominalStepDegrees()) : 0,
  };
}

/** The type bundle a run ships: the one NCEP's flags make, or ECMWF's own. */
function phaseTypeBundle(): ForecastBundleId | null {
  if (!manifest) return null;
  if (hasBundle(manifest, "ptype")) return "ptype";
  return hasBundle(manifest, "ptypeec") ? "ptypeec" : null;
}

/** Whether the view on screen is one a phase can be drawn on: the rate itself,
 * not a total over a window, which can have fallen as anything, on a run whose
 * model reports a phase. */
function precipPhaseOffered(): boolean {
  const session = activeSession;
  return (
    session !== null &&
    session.chartId === "prate" &&
    !session.vector &&
    !session.composite &&
    !session.volume &&
    !mosaic &&
    fireField() === null &&
    accumulationOn(session) === null &&
    manifest !== null &&
    (phaseTypeBundle() !== null || hasBundle(manifest, "cpofp"))
  );
}

/** Reconcile the phase with the view and its switch: open what it reads, after
 * the primary and never blocking it, or take it all down. */
function applyPrecipPhase(): void {
  phaseToggle.hidden = !precipPhaseOffered();
  phaseToggle.setAttribute("aria-pressed", String(view.phase));
  if (!layersAdded) return;
  if (!view.phase || !precipPhaseOffered() || !manifest) {
    clearPrecipPhase();
    return;
  }
  precipPhase.on = true;
  const type = phaseTypeBundle();
  const wanted: readonly [RasterSlot, ForecastBundleId | null][] = [
    [precipPhase.type, type],
    [precipPhase.frozen, hasBundle(manifest, "cpofp") ? "cpofp" : null],
    // The line needs both, and a run missing either draws none.
    [precipPhase.height, hasBundle(manifest, "fzlvl") && hasBundle(manifest, "orog") ? "fzlvl" : null],
    [precipPhase.ground, hasBundle(manifest, "fzlvl") && hasBundle(manifest, "orog") ? "orog" : null],
  ];
  for (const [slot, id] of wanted) {
    if (id !== null) openPhaseSlot(slot, id);
    else if (slot.session) detachSlot(slot);
  }
  renderPhaseLegend({
    type: type !== null,
    mix: hasBundle(manifest, "cpofp") || type === "ptypeec",
    line: wanted[2]![1] !== null,
  });
  renderPhaseLabels();
}

function setPhaseShown(next: boolean): void {
  if (view.phase === next) return;
  view.phase = next;
  syncUrl();
  applyPrecipPhase();
}

function openPhaseSlot(slot: RasterSlot, id: ForecastBundleId): void {
  if (slot.session?.id === id || slot.wantedKey === `open:${id}`) return;
  slot.wantedKey = `open:${id}`;
  const sequence = initializeSequence;
  sessionRegistry.load(id, sequence, "overlay")
    .then((session) => {
      if (sequence !== initializeSequence || !ready) return;
      if (slot.wantedKey !== `open:${id}`) return;
      slot.wantedKey = null;
      if (!precipPhase.on) return;
      configureSlotLayer(slot, session, true);
      refreshViewportTiles();
      const index = activeFrameIndex ?? requestedFrameIndex ?? Number(slider.value);
      planeCache.sendPrefetchWindow(index);
      if (activeFrameIndex !== null) trySelectOverlayFrame(slot, activeFrameIndex);
      else requestOverlayDecode(slot, index);
    })
    .catch((error: unknown) => {
      if (slot.wantedKey === `open:${id}`) slot.wantedKey = null;
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.warn(`phase: ${id} not opened:`, error instanceof Error ? error.message : error);
    });
}

/** Take the phase off the chart. The sessions stay resident, like every session
 * that leaves the screen. */
function clearPrecipPhase(): void {
  precipPhase.on = false;
  precipPhase.fieldKey = null;
  precipPhase.anchors = [];
  if (precipPhase.labelsTimer !== null) clearTimeout(precipPhase.labelsTimer);
  precipPhase.labelsTimer = null;
  for (const slot of phaseSlotList()) {
    if (slot.session || slot.wantedKey) detachSlot(slot);
  }
  precipPhase.frostLayer.setVisible(false);
  slots.fill.layer.setPhase(null);
  legendPhase.hidden = true;
  renderPhaseLabels();
}

/** A new run or dataset: nothing carries over. */
function resetPrecipPhase(): void {
  clearPrecipPhase();
  for (const slot of phaseSlotList()) slot.gridSource = null;
  precipPhase.frostGrid = null;
}

/** A phase slot's plane for the frame at `index`: null while it is not decoded
 * or not this frame's yet, undefined when it has no frame there or no session. */
function phasePlane(slot: RasterSlot, index: number): { plane: PhasePlane; key: string } | null | undefined {
  const session = slot.session;
  if (!session) return slot.wantedKey?.startsWith("open:") ? null : undefined;
  const offset = slotOffsetForFrame(slot, index);
  if (offset === null) return undefined;
  const key = cacheKey(session, session.variable, offset);
  if (slot.shownKey !== key) return null;
  const frame = cachedFrame(key, session);
  if (!frame) return null;
  return {
    key,
    plane: { grid: geoGrid(session.metadata), variable: session.variable, plane: frame.plane, geometry: session.tiles, tiles: frame.tiles },
  };
}

/** Rebuild the phase once its planes are this frame's. Until then the chart
 * keeps the last one, as an overlay keeps its last frame. A frame the model
 * reports no phase for is painted by the plain ramp, and one with no isotherm
 * draws no line: another hour's over this hour's rain would be a wrong chart. */
function syncPrecipPhase(index: number): void {
  const session = activeSession;
  if (!precipPhase.on || !session) return;
  const type = phasePlane(precipPhase.type, index);
  const frozen = phasePlane(precipPhase.frozen, index);
  const height = phasePlane(precipPhase.height, index);
  const ground = phasePlane(precipPhase.ground, index);
  if (type === null || frozen === null || height === null || ground === null) return;
  const part = (entry: { plane: PhasePlane; key: string } | undefined) =>
    entry ? `${entry.key}:${JSON.stringify(entry.plane.tiles)}` : "";
  const stepped = setupOn();
  const key = `${part(type)}|${part(frozen)}|${part(height)}|${part(ground)}|${session.variable.id}|${stepped}`;
  if (key === precipPhase.fieldKey) return;
  precipPhase.fieldKey = key;
  let field: PhaseField | null = null;
  if (type || frozen) {
    field = buildPhaseField(type?.plane ?? null, frozen?.plane ?? null, precipPhase.weights ?? undefined);
    precipPhase.weights = field.weights;
    slots.fill.layer.setPhase({ field, palette: phasePalette(session.variable, stepped), ink: freezingZoneInk() });
  } else {
    slots.fill.layer.setPhase(null);
  }
  const frost = height && ground ? showFrostLine(height.plane, ground.plane) : null;
  if (!frost) precipPhase.frostLayer.setVisible(false);
  const rateFrame = cachedFrame(cacheKey(session, session.variable, frameOffset(index)), session);
  const rate: PhasePlane | null = rateFrame
    ? { grid: geoGrid(session.metadata), variable: session.variable, plane: rateFrame.plane, geometry: session.tiles, tiles: rateFrame.tiles }
    : null;
  schedulePhaseLabels(() => phaseAnchors(field, rate, frost));
}

/** Work out the freezing line's plane and hand it to its layer. */
function showFrostLine(height: PhasePlane, ground: PhasePlane): PhasePlane {
  const session = precipPhase.height.session!;
  const layer = precipPhase.frostLayer;
  if (precipPhase.frostGrid !== session.metadata) {
    layer.configureGrid(session.metadata);
    layer.setDomain(modelDomain(session.metadata));
    // Nothing is filled: the lines are the whole layer.
    layer.setPalette(new Uint8Array(256 * 4));
    precipPhase.frostGrid = session.metadata;
  }
  layer.setContours(frostLineStyle());
  const plane = buildFrostPlane(height, ground);
  layer.setFrame(plane, sessionCoverage(session, height.tiles as TileRect[] | null));
  layer.setVisible(true);
  return { ...height, variable: FROST_PLANE_VARIABLE, plane };
}

/** The phase palette for a rate variable, banded in the setup as its
 * rain is. */
const phasePalettes = { smooth: new WeakMap<BundleVariable, Uint8Array>(), stepped: new WeakMap<BundleVariable, Uint8Array>() };
function phasePalette(variable: BundleVariable, stepped: boolean): Uint8Array {
  const cache = stepped ? phasePalettes.stepped : phasePalettes.smooth;
  const known = cache.get(variable);
  if (known) return known;
  const palette = stepped ? steppedPhasePalette(variable) : buildPhasePalette(variable);
  cache.set(variable, palette);
  return palette;
}

/** The labels for the newest frame, at once when stopped and at most once a
 * second while playing, so they do not crawl. */
function schedulePhaseLabels(anchors: () => PhaseAnchor[]): void {
  if (precipPhase.labelsTimer !== null) clearTimeout(precipPhase.labelsTimer);
  precipPhase.labelsTimer = null;
  const write = () => {
    precipPhase.labelsTimer = null;
    precipPhase.labelsAt = performance.now();
    precipPhase.anchors = anchors();
    renderPhaseLabels();
  };
  const wait = playing ? precipPhase.labelsAt + PHASE_LABELS_PLAYBACK_MS - performance.now() : 0;
  if (wait <= 0) write();
  else precipPhase.labelsTimer = setTimeout(write, wait);
}

/** Write the anchors on the map, in the ink of the line or zone they name.
 * The source and its layer are added under the basemap's own names. */
function renderPhaseLabels(): void {
  if (!mapStyleReady) return;
  let source = map.getSource(PHASE_LABELS_SOURCE) as GeoJSONSource | undefined;
  if (!source) {
    if (precipPhase.anchors.length === 0) return;
    map.addSource(PHASE_LABELS_SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    const before = firstSymbolLayerId(map);
    const layer = (id: string, zone: boolean) =>
      map.addLayer(
        {
          id,
          type: "symbol",
          source: PHASE_LABELS_SOURCE,
          filter: ["==", ["get", "zone"], zone],
          layout: {
            "text-field": ["get", "label"],
            "text-font": ["Noto Sans Regular"],
            "text-size": zone ? 13 : 11,
            // A zone is what the chart warns of and is always named. The line
            // is long, and any one of its labels will do.
            "text-padding": zone ? 2 : 48,
            "text-allow-overlap": zone,
          },
          paint: { "text-color": ["get", "color"], "text-halo-width": 1.5 },
        },
        before,
      );
    layer(PHASE_LINE_LABELS_LAYER, false);
    layer(PHASE_ZONE_LABELS_LAYER, true);
    source = map.getSource(PHASE_LABELS_SOURCE) as GeoJSONSource;
  }
  // Only the theme changes the halo; a paint write restyles the layer.
  const halo = isDark ? "rgba(8, 19, 28, 0.85)" : "rgba(255, 255, 255, 0.9)";
  if (map.getPaintProperty(PHASE_ZONE_LABELS_LAYER, "text-halo-color") !== halo) {
    for (const id of [PHASE_LINE_LABELS_LAYER, PHASE_ZONE_LABELS_LAYER]) map.setPaintProperty(id, "text-halo-color", halo);
  }
  const css = (ink: readonly [number, number, number, number]) =>
    `rgb(${Math.round(ink[0] * 255)}, ${Math.round(ink[1] * 255)}, ${Math.round(ink[2] * 255)})`;
  const zoneInk = css(freezingZoneInk());
  const lineInk = css(frostLineInk());
  const zoneName = t("legendPhaseFreezingZone");
  source.setData({
    type: "FeatureCollection",
    features: precipPhase.anchors.map((anchor) => {
      const zone = anchor.kind === "freezing-zone";
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [anchor.longitude, anchor.latitude] },
        properties: { zone, label: zone ? zoneName : formatTemperature(0, 0), color: zone ? zoneInk : lineInk },
      };
    }),
  });
}

/** The key under the rain's bar: a ramp per class the run's fields can name,
 * then the marks. */
function renderPhaseLegend(can: { type: boolean; mix: boolean; line: boolean }): void {
  const ramp = (row: number, key: MessageKey) => {
    const item = document.createElement("li");
    const chip = document.createElement("span");
    chip.className = "legend-swatch legend-swatch-phase";
    chip.setAttribute("aria-hidden", "true");
    chip.style.background = setupOn() ? steppedPhaseGradient(row) : phaseLegendGradient(row);
    const label = document.createElement("span");
    label.textContent = t(key);
    item.append(chip, label);
    return item;
  };
  const mark = (className: string, key: MessageKey, ink: readonly [number, number, number, number]) => {
    const item = document.createElement("li");
    const chip = document.createElement("span");
    chip.className = `legend-swatch ${className}`;
    chip.setAttribute("aria-hidden", "true");
    chip.style.color = `rgb(${Math.round(ink[0] * 255)}, ${Math.round(ink[1] * 255)}, ${Math.round(ink[2] * 255)})`;
    const label = document.createElement("span");
    label.textContent = t(key);
    item.append(chip, label);
    return item;
  };
  legendPhase.replaceChildren(
    ramp(PHASE_RAIN, "legendPtypeRain"),
    ...(can.mix ? [ramp(PHASE_MIX, "legendPhaseMix")] : []),
    ramp(PHASE_SNOW, "legendPtypeSnow"),
    ...(can.type
      ? [ramp(PHASE_FREEZING_RAIN, "legendPtypeFreezingRain"), ramp(PHASE_ICE_PELLETS, "legendPtypeIcePellets")]
      : []),
    ...(can.line ? [mark("legend-swatch-frost", "legendPhaseFrostLine", frostLineInk())] : []),
    ...(can.type ? [mark("legend-swatch-freezing", "legendPhaseFreezingZone", freezingZoneInk())] : []),
  );
  legendPhase.hidden = false;
}

/** Reconcile the lines slot with the composition: over a filled field it
 * carries the surface named in `lines`, loading it if need be — after the
 * primary, never blocking it — and it empties when the composition names
 * none. With the lines as the view the slot is the primary's and left alone. */
function applyOverlays(): void {
  const slot = slots.lines;
  if (slot === primarySlot()) return;
  const wanted = view.field !== null ? view.lines : null;
  if (wanted === null) {
    // The lines go, and their labels with them: the label source is fed by
    // the slot's frames, so nothing else would ever empty it.
    if (slot.session) {
      detachSlot(slot);
      clearLabels();
    }
    return;
  }
  if (slot.session?.id === wanted) {
    // Already here — but possibly as the view, with the chart's own style.
    configureSlotLayer(slot, slot.session, true);
    if (slot.shownKey !== null) slot.layer.setVisible(true);
    return;
  }
  if (slot.session) detachSlot(slot);
  const sequence = initializeSequence;
  sessionRegistry.load(wanted, sequence, "overlay")
    .then((session) => {
      if (sequence !== initializeSequence || !ready) return;
      // The composition may have moved on while this loaded.
      if (view.field === null || view.lines !== wanted) return;
      attachOverlay(slot, session);
    })
    .catch((error: unknown) => {
      if (sequence !== initializeSequence) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
    });
}

/** Put a loaded session in an overlay slot and hand it the frame on screen. */
function attachOverlay(slot: RasterSlot, session: VariableSession): void {
  configureSlotLayer(slot, session, true);
  clearLabels();
  applyLabelInk();
  refreshViewportTiles();
  const index = activeFrameIndex ?? requestedFrameIndex ?? Number(slider.value);
  planeCache.sendPrefetchWindow(index);
  if (activeFrameIndex !== null) trySelectOverlayFrame(slot, activeFrameIndex);
  else requestOverlayDecode(slot, index);
}

/** The volume bundle the run ships for the overlay switch, or null: the
 * first of the volume bundles it publishes. */
function shippedVolume(): ForecastBundleId | null {
  if (!manifest) return null;
  for (const id of VOLUME_BUNDLE_LEVELS.keys()) if (hasBundle(manifest, id)) return id;
  return null;
}

/** Reconcile the overlaid volume with the view: over a 2D field it carries
 * the volume named in `volume`, loading it after the primary and never
 * blocking it; it empties when the view names none, when the field is
 * itself a volume, or when the run does not ship the one named (which then
 * leaves the view, so the address bar stops naming it). */
function applyVolumeOverlay(): void {
  if (view.volume !== null && manifest && !hasBundle(manifest, view.volume)) view.volume = null;
  const wanted = volumeOverField(view);
  if (wanted === null) {
    detachVolumeOverlay();
    syncVolumeTile();
    return;
  }
  syncVolumeTile();
  if (volumeOverlay.session?.id === wanted) {
    // Back over a field after a volume was the field: the layer may hold
    // that one's grid and levels.
    configureVolumeOverlay(volumeOverlay.session);
    if (activeFrameIndex !== null) trySelectVolumeOverlay(activeFrameIndex);
    return;
  }
  detachVolumeOverlay();
  const sequence = initializeSequence;
  sessionRegistry.load(wanted, sequence, "overlay")
    .then((session) => {
      if (sequence !== initializeSequence || !ready) return;
      if (volumeOverField(view) !== wanted || !session.volume) return;
      attachVolumeOverlay(session);
    })
    .catch((error: unknown) => {
      if (sequence !== initializeSequence) return;
      if (error instanceof DOMException && error.name === "AbortError") return;
      showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
    });
}

/** Point the volume layer at the overlaid session: its grid, levels and
 * palette, the whole volume (the close-up and the section are the primary
 * volume's tools). */
function configureVolumeOverlay(session: VariableSession): void {
  const volumeGrid = volumeGridOf(session);
  if (!volumeGrid) return;
  const layer = ensureVolumeLayer();
  layer.configure(volumeGrid, session.volume!);
  layer.setPalette(buildPalette(session.variable, session.identity));
  layer.setRegion(null);
  layer.setSection(null);
}

/** Put a loaded volume session over the field and hand it the frame on
 * screen. */
function attachVolumeOverlay(session: VariableSession): void {
  volumeOverlay.session = session;
  volumeOverlay.wantedKeys.clear();
  volumeOverlay.shownKeys = [];
  configureVolumeOverlay(session);
  refreshViewportTiles();
  const index = activeFrameIndex ?? requestedFrameIndex ?? Number(slider.value);
  planeCache.sendPrefetchWindow(index);
  if (activeFrameIndex !== null) trySelectVolumeOverlay(activeFrameIndex);
  else requestVolumeOverlayDecode(index);
}

/** Take the volume off the field. The session stays resident, like every
 * session that leaves the screen; the layer goes dark unless the primary
 * is itself a volume, which owns it then. */
function detachVolumeOverlay(): void {
  if (volumeOverlay.session === null) return;
  volumeOverlay.session = null;
  volumeOverlay.wantedKeys.clear();
  volumeOverlay.shownKeys = [];
  if (!activeSession?.volume) volumeLayer?.setVisible(false);
}

/** The session the volume overlay is drawing, or null when there is none
 * or the volume is the primary itself. */
function volumeOverlaySession(): VariableSession | null {
  const session = volumeOverlay.session;
  return session !== null && session !== activeSession ? session : null;
}

/** The overlay section's volume switch: shown over a 2D field on a run
 * that ships a volume, pressed while one is drawn over it. */
function syncVolumeTile(): void {
  const field = view.field;
  volumeTile.hidden = shippedVolume() === null || field === null || VOLUME_BUNDLE_LEVELS.has(field);
  volumeTile.setAttribute("aria-pressed", String(!volumeTile.hidden && volumeOverField(view) !== null));
}

/** Flip the volume over the field. */
function setVolumeShown(shown: boolean): void {
  const next = shown ? shippedVolume() : null;
  if (view.volume === next) return;
  view.volume = next;
  syncVolumeTile();
  syncRailDensity();
  syncUrl();
  applyVolumeOverlay();
}

const derivedControl = createDerived({
  thicknessLabels,
  map,
  slider,
  particlesToggle,
  legendDerived,
  legendInflow,
  legendFront,
  legendFire,
  derivedButtons,
  sessionOffsetForLead,
  get manifest() {
    return manifest;
  },
  slots,
  get layersAdded() {
    return layersAdded;
  },
  overlaySlots,
  get windLayer() {
    return windLayer;
  },
  get selectedModelId() {
    return selectedModelId;
  },
  get activeSession() {
    return activeSession;
  },
  get activeFrameIndex() {
    return activeFrameIndex;
  },
  get requestedFrameIndex() {
    return requestedFrameIndex;
  },
  get initializeSequence() {
    return initializeSequence;
  },
  planeCache: planeCache.frames,
  view,
  flowInk,
  frameLeadSeconds,
  frameValidTime,
  cacheKey,
  showError,
  modelDomain,
  ensureWindGrid,
  refreshViewportTiles,
  sendPrefetchWindow: planeCache.sendPrefetchWindow,
  requestDecode: decodeQueue.request,
  syncRailDensity,
  syncRail,
  syncUrl,
  loadVariable: sessionRegistry.load,
  fireWind,
  syncFillSuppressed,
  ensureWindLayer,
});
const { thickness, thicknessPublished, applyThickness, resetThickness, trySelectThickness, fireField, compositeSessions, composite, isCompositeInput, trySelectComposite, trySelectFireDerived, requestCompositeDecode, fireDerived, isFireDerivedId, fireTileShown, fireInputsPublished, FIRE_RAIL_CORE, syncDerivedLegend, FIRE_FIELD_TITLE, FIRE_FIELD_CODE, compositeFlowPublished, applyComposite, applyFireDerived, setFireField, resetComposite, resetFireDerived, syncDerivedTiles, setDerivedShown, setupOn, setupPublished, setupFlows, setupFlow } = derivedControl;

/** Switch to a composition: load its primary if it is not the one on screen
 * (the existing variable switch), then reconcile the overlays. A slot the
 * run does not ship empties rather than errors. */
async function activateComposition(
  next: ViewComposition,
  { fire = null, setup, thickness: withThickness }: { fire?: DerivedFireId | null; setup?: boolean; thickness?: boolean } = {},
): Promise<void> {
  variableChosen = true;
  if (!manifest || !layersAdded || switchingVariable) return;
  // A chart says whether the thickness lines are on it; anything else
  // keeps them as they were, like the lines.
  if (withThickness !== undefined) view.thickness = withThickness;
  const resolved = resolveComposition(next, manifest, activeCase?.defaultVariable ?? DEFAULT_VARIABLE);
  const primary = compositionPrimary(resolved, DEFAULT_VARIABLE);
  // The setup holds while its field does (a change of lines over it), and
  // a field tile says whether it is wanted.
  const wasSetup = setupOn();
  view.setup = (setup ?? (view.setup && resolved.fill === view.field)) && resolved.fill === SETUP_ANCHOR;
  // The setup is the rate's: a total on screen gives way to it.
  if (view.setup && view.accumulation !== null) {
    if (primary === activeSession?.id) setAccumulation(null);
    else view.accumulation = null;
  }
  setComposition(resolved);
  setFireField(fire);
  if (primary !== activeSession?.id) {
    await activateVariable(primary);
    return;
  }
  // The same primary, other lines, the setup or the fire field on or off
  // over it: only those change.
  if (setupOn() !== wasSetup) applySetupPalette();
  applyOverlays();
  applyFireDerived();
  applyThickness();
  applyComposite();
  refreshViewportTiles();
  if (activeSession) {
    updateVariablePresentation(activeSession);
    syncUrl();
    if (activeFrameIndex !== null) trySelectFrame(activeFrameIndex);
  }
}

/** Repaint the rate in its setup key or its own ramp, after the setup went
 * on or off over it. A total on screen keeps the totals' key. */
function applySetupPalette(): void {
  const session = activeSession;
  if (!session || session.chartId !== SETUP_ANCHOR || session.vector || paletteTotals) return;
  slotFor(session.id).layer.setPalette(scalarPalette(session));
}

async function activateVariable(variableId: ForecastBundleId): Promise<void> {
  variableChosen = true;
  if (!manifest || !layersAdded || switchingVariable || variableId === activeSession?.id) return;
  const sequence = initializeSequence;
  const resident = sessionRegistry.sessions.get(variableId);
  if (resident) {
    applyVariable(resident);
    // Frame counts can differ per variable (ECMWF prate has no analysis
    // frame), so the readiness line follows the session it now describes.
    say(loadStatus, "framesReady", { count: frameCount() });
    loadStatus.className = "load-status";
    return;
  }
  switchingVariable = true;
  const wasPlaying = playing;
  stopPlayback();
  setVariableButtonsDisabled(true);
  document.body.classList.add("is-data-loading");
  dataCard.setAttribute("aria-busy", "true");
  resetPreloadCard(frameCount());
  say(loadStatus, "readingData");
  loadStatus.className = "load-status is-loading";
  selectedVariableId = variableId;
  void showPoster(variableId, sequence);
  try {
    const session = await sessionRegistry.load(variableId, sequence);
    if (sequence !== initializeSequence) return;
    applyVariable(session);
    say(loadStatus, "framesReady", { count: frameCount() });
    loadStatus.className = "load-status";
    if (wasPlaying && !reducedMotion.matches) startPlayback();
  } catch (error) {
    if (sequence !== initializeSequence) return;
    if (error instanceof DOMException && error.name === "AbortError") return;
    showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
  } finally {
    switchingVariable = false;
    if (sequence === initializeSequence && ready) setVariableButtonsDisabled(false);
  }
}

/** Tune to the dataset the URL names and open its first layer.
 *
 * `frame` says whether the camera goes to the dataset's own region — a
 * case's box, a regional model's footprint. A switch frames; the first
 * open frames unless the link fixed the view; a retry or a new run of the
 * same model never moves a camera the viewer has since placed. */
async function initialize({ frame = false }: { frame?: boolean } = {}): Promise<void> {
  const sequence = ++initializeSequence;
  // Taken here, so a resume the poll asked for never outlives the open it
  // was meant for.
  const resume = resumeOnNewRun;
  resumeOnNewRun = null;
  stopPlayback();
  ready = false;
  switchingVariable = false;
  decodeQueue.reset();
  planeCache.reset();
  vectorPlanes.clear();
  probePanelControl.probe?.clear();
  probeSeriesRequests.clear();
  probeCorners.clear();
  scheduleProbeRender();
  sessionRegistry.endRun();
  volumeTool?.arm(null);
  crossSection.runEnded();
  manifest = null;
  manifestUrl = null;
  currentRun = null;
  currentManifestCrc = null;
  metadata = null;
  for (const slot of [slots.fill, slots.lines]) {
    detachSlot(slot, resume?.hold === true);
    slot.gridSource = null;
  }
  resetMosaic();
  resetPrecipPhase();
  windLayerGridSource = null;
  windLayer?.setVisible(false);
  resetComposite();
  resetFireDerived();
  resetThickness();
  resetFireWind();
  detachVolumeOverlay();
  particlesToggle.hidden = true;
  volumeTile.hidden = true;
  syncRailDensity();
  clearLabels();
  activeSession = null;
  activeVariable = null;
  activeFrameIndex = null;
  requestedFrameIndex = null;
  slider.value = "0";
  slider.disabled = true;
  playButton.disabled = true;
  speedButton.disabled = true;
  setLoopExportEnabled(false);
  exportSheetControl.loopExport?.abort();
  setVariableButtonsDisabled(true);
  document.body.classList.add("is-data-loading");
  dataCard.setAttribute("aria-busy", "true");
  hideError();
  resetPreloadCard(FRAME_COUNT);
  updateModelPresentation();
  say(loadStatus, "readingData");
  loadStatus.className = "load-status is-loading";
  say(runTime, "awaitingData");

  // The imagery dataset's picture and tiles go with it; any other dataset
  // drops them.
  if (!imageryMode() && view.imagery !== null && requestedCaseId === null) {
    view.imagery = null;
    syncGibs();
  }
  syncImageryRail();
  if (imageryMode()) {
    openImagery();
    crossSection.runOpened();
    return;
  }

  try {
    // Two ways in, one manifest contract. The live feed reads the mutable
    // pointer for the current run; a showcase case reads the mutable catalog
    // for its fixed historical one. Either way the manifest and everything
    // below it are immutable and cached via ?v=<crc32>.
    let loadedManifest: ForecastManifest;
    if (requestedCaseId !== null) {
      const catalog = await fetchCatalog(dataBaseUrl());
      if (sequence !== initializeSequence) return;
      const found = catalog.cases.find((item) => item.id === requestedCaseId);
      if (!found) throw new Error(t("showcaseCaseMissing", { id: requestedCaseId }));
      activeCase = found;
      activeCaseParts = caseParts(catalog.cases, found.id);
      applyCaseZone(found);
      selectedModelId = found.modelId;
      // The case names the layer its event is about — a heat dome opens on
      // temperature, not on the app's usual precipitation. Only an explicit
      // ?type= overrides it.
      if (!caseDefaultApplied && !requestedView.fieldRequested) {
        setComposition(compositionForPrimary(found.defaultVariable, view.lines));
      }
      // Likewise the volume its view names (a cloud over the mountain), on
      // the first entry alone.
      if (!caseDefaultApplied) applyCaseVolume(found.view?.volume);
      caseDefaultApplied = true;
      document.body.classList.add("is-showcase");
      updateCasePresentation(found);
      void loadCaseRadar(found);
      void loadCaseFire(found);
      void loadCaseRiver(found);
      void loadCaseContext(found);
      // A case with a picture opens on it unless the link names one or a
      // field (or the case was entered before); one without drops any it
      // was handed.
      if (!found.imagery) view.imagery = null;
      else if (!requestedImageryFromUrl && !requestedView.fieldRequested && !caseImageryApplied) {
        view.imagery = found.imagery.layer;
      }
      caseImageryApplied = true;
      syncGibs();
      refreshParticleInk();
      syncImageryRail();
      syncFillSuppressed();
      // Frame the event before any byte lands, so the first painted plane
      // arrives on the region it belongs to rather than on the world view.
      applyCaseCamera(found, frame);
      const loadedCase = await fetchCaseManifest(dataBaseUrl(), found);
      if (sequence !== initializeSequence) return;
      loadedManifest = loadedCase.manifest;
      manifestUrl = loadedCase.manifestUrl;
      currentRun = found.run;
    } else if (FORECAST_MODELS[selectedModelId].mosaic) {
      // A view over several datasets: whichever members answer are opened,
      // the finest-cadence one under the camera is the run below, and the rest
      // follow it from slots of their own (applyMosaicMembers).
      if (frame) frameModelRegion();
      const members = await openMosaicMembers(selectedModelId);
      if (sequence !== initializeSequence) return;
      const primary = mosaicPrimaryId(members);
      if (primary === null) throw new Error(t("mosaicNoMembers"));
      const lead = members.find((member) => member.id === primary)!;
      loadedManifest = lead.manifest;
      manifestUrl = lead.manifestUrl;
      currentRun = lead.run;
      currentManifestCrc = lead.manifestCrc;
      mosaic = { members, primary };
      applyMosaicBands();
      updateModelPresentation();
    } else {
      // A regional model opened on a view showing little of it would paint
      // nothing worth the name: frame its region first, the way a case is
      // framed, but without holding the camera there.
      if (frame) frameModelRegion();
      const loaded = await fetchManifest(dataBaseUrl(), selectedModelId);
      if (sequence !== initializeSequence) return;
      loadedManifest = await withBorrowedBundles(selectedModelId, loaded.manifest, loaded.latest.run);
      if (sequence !== initializeSequence) return;
      manifestUrl = loaded.manifestUrl;
      currentRun = loaded.latest.run;
      currentManifestCrc = loaded.latest.manifestCrc32;
    }
    manifest = loadedManifest;
    // The dataset is settled here (a case pins its own), so the timeline can
    // be titled for what it actually shows.
    applyDatasetWording();
    // A case is a fixed past; the live storms and stations have no place
    // over it.
    void applyTcView();
    applyStationView();
    // The cycle is named in UTC wherever it is stamped (00Z is its name),
    // whatever zone the valid times below read in. An observation window's
    // runTime is only where it starts; its line is stamped with the newest
    // frame once the session's axis is known (syncTimeline).
    if (!showingObservations() && !showingDailyRecord()) stampField(formatStamp(loadedManifest.runTime, "UTC"));

    // A slot this run does not ship empties; a case names its own default
    // for when that leaves nothing, and a live run always carries its core
    // set — the forecast pair, or the reflectivity on a radar mosaic, which
    // is what a switch onto one opens.
    if (!activeCase && !variableChosen) {
      setComposition(compositionForPrimary(modelDefaultVariable(selectedModelId, DEFAULT_VARIABLE), view.lines));
    }
    setComposition(
      resolveComposition(
        viewComposition(),
        loadedManifest,
        activeCase?.defaultVariable ?? FORECAST_MODELS[selectedModelId].coreBundles?.[0] ?? DEFAULT_VARIABLE,
      ),
    );
    selectedVariableId = compositionPrimary(viewComposition(), DEFAULT_VARIABLE);
    // The rail for this run: the field section from what it ships and what
    // is about to be on screen (a showcase case ships only the fields its
    // event is about, so even the core can be missing), the pressure switch
    // when it has a surface to chart, the derived tiles on their inputs.
    for (const button of variableButtons()) {
      if (button.dataset.group !== "pressure") continue;
      button.hidden = !PRESSURE_BUNDLE_IDS.some((id) => hasBundle(loadedManifest, id));
    }
    syncFieldTiles(loadedManifest);
    syncDerivedTiles(loadedManifest);

    // Paint the poster while the bundle opens (never blocks the load).
    void showPoster(selectedVariableId, sequence);

    const session = await sessionRegistry.load(selectedVariableId, sequence);
    if (sequence !== initializeSequence) return;

    ensureLayers();
    // If a poster is on screen, keep it: ensureSlotGrid() switches the
    // layer to the session's bundle grid the moment the first real plane is
    // ready (trySelectFrame's cached branch).

    ready = true;
    // applyVariable adopts the session's time axis (syncTimeline) and builds
    // the slider, ticks, and day strip from it.
    applyVariable(session);
    crossSection.runOpened();
    // A case is of its own place and time.
    if (activeCase) {
      view.point = null;
      linkedTime = null;
    } else if (linkedPoint) setProbe(linkedPoint[0], linkedPoint[1]);
    linkedPoint = null;
    // A link to a time is to a frame, and stays on it.
    const held = linkedTime !== null && resume === null;
    if (held) {
      generation += 1;
      trySelectFrame(nearestFrameIndexForValidTime(linkedTime!));
    }
    linkedTime = null;
    syncUrl();
    if (resume) {
      // The same dataset, a newer window: back to the observation time the
      // viewer was on, or to the new end for one who was at the old end.
      const index = resume.atEnd ? frameCount() - 1 : nearestFrameIndexForValidTime(resume.validTime);
      generation += 1;
      trySelectFrame(index);
    }

    say(loadStatus, "framesReady", { count: frameCount() });
    loadStatus.className = "load-status";
    slider.disabled = isStaticAxis();
    playButton.disabled = isStaticAxis();
    speedButton.disabled = isStaticAxis();
    setLoopExportEnabled(!isStaticAxis());
    setVariableButtonsDisabled(false);
    if (!isStaticAxis() && !reducedMotion.matches && !held && (resume === null || resume.playing)) startPlayback();
  } catch (error) {
    if (sequence !== initializeSequence) return;
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof ManifestRejectedError && reloadForNewerShell(error.manifestCrc32)) return;
    if (error instanceof StoreRejectedError && currentManifestCrc !== null && reloadForNewerShell(currentManifestCrc)) return;
    crossSection.runFailed();
    showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
  }
}

/** The one cure for a tab older than the data: a live manifest this shell
 * refuses is, far more often than not, one published in a schema a newer
 * shell reads — a run that ships only its Zarr stores reaching a tab that
 * predates the store — and the pointer poll would otherwise leave the tab
 * on an error until someone refreshes it. Reload once per manifest: the
 * crc32 is remembered for the tab's life, so a manifest the new shell
 * refuses too shows its error instead of looping. */
const RELOADED_FOR_KEY = "xue-reloaded-for-manifest";
function reloadForNewerShell(manifestCrc32: string): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_FOR_KEY) === manifestCrc32) return false;
    sessionStorage.setItem(RELOADED_FOR_KEY, manifestCrc32);
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

slider.addEventListener("input", () => {
  extendRangeDrag();
  stopPlayback();
  generation += 1;
  trySelectFrame(Number(slider.value));
});
slider.addEventListener("pointerdown", (event) => {
  timelinePanel.classList.add("is-scrubbing");
  startRangeDrag(event);
});
slider.addEventListener("pointermove", syncRangeCursor);
window.addEventListener("pointerup", endRangeDrag);
window.addEventListener("pointercancel", () => {
  rangeDrag = null;
  syncRangeBand();
});
window.addEventListener("pointerup", () => timelinePanel.classList.remove("is-scrubbing"));
slider.addEventListener("blur", () => timelinePanel.classList.remove("is-scrubbing"));
slider.addEventListener("keydown", (event) => {
  if ((!activeVariable && !imageryMode()) || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
  event.preventDefault();
  stopPlayback();
  generation += 1;
  const direction = event.key === "ArrowRight" ? 1 : -1;
  const next = Math.max(0, Math.min(frameCount() - 1, Number(slider.value) + direction));
  trySelectFrame(next);
});
for (const button of variableButtons()) {
  button.addEventListener("click", () => {
    const id = button.dataset.variable;
    if (!isBundleVariableId(id)) return;
    // A field tile takes a case's picture down: the field is what it asks for.
    if (caseImageryOn() && button.dataset.group !== "pressure") setCaseImagery(null);
    const family = button.dataset.family as IsobaricFamily | undefined;
    if (button.dataset.group === "pressure") {
      // The pressure tile is the lines' switch: on over the field, off
      // again; from the lines-alone view it puts the field back rather
      // than leaving the screen empty.
      const fire = { fire: fireField() };
      if (view.lines === null) void activateComposition({ fill: view.field, lines: preferredPressureVariable() }, fire);
      else if (view.field === null) restoreField();
      else void activateComposition({ fill: view.field, lines: null }, fire);
    } else if (family !== undefined) {
      // A family tile opens the member last on screen; the level row then
      // moves between its surfaces. Pressed already, a family of variants
      // (sea ice, the waves) cycles to the next one the run publishes — a
      // shortcut beside the sheet's chips, read back off the tile's gloss.
      // Lines over it stay.
      const run = manifest;
      const variants = run ? familyVariants(family, (member) => hasBundle(run, member)).filter((member) => hasBundle(run, member)) : [];
      const at = view.field === null ? -1 : variants.indexOf(view.field);
      const next = at >= 0 && variants.length > 1 ? variants[(at + 1) % variants.length]! : preferredFamilyMember(family);
      void activateComposition({ fill: next, lines: view.lines }, { setup: false });
    } else {
      // A fill tile changes the field alone; lines over it stay.
      void activateComposition({ fill: id, lines: view.lines }, { setup: false });
    }
  });
}
setupTile.addEventListener("click", () => {
  if (caseImageryOn()) setCaseImagery(null);
  openSetup();
});

/** Put the precipitation setup on screen — a radio like any field tile,
 * which pressing again keeps — with the sea level pressure over it unless
 * other lines are drawn. */
function openSetup(): void {
  if (setupOn()) return;
  void activateComposition({ fill: SETUP_ANCHOR, lines: view.lines ?? SETUP_DEFAULT_LINES }, { setup: true });
}

/** Run the setup's particles on another flow: the view's choice, opened
 * beside the composition when the run ships it. */
/** Draw the 1000–500 hPa thickness lines over the view, or take them off. */
function setThicknessShown(next: boolean): void {
  if (view.thickness === next) return;
  view.thickness = next;
  syncUrl();
  applyThickness();
  renderLevelRow();
  if (manifest) syncFieldTiles(manifest);
}

function setSetupFlow(id: ForecastBundleId): void {
  if (setupFlow() === id) return;
  view.flow = id === SETUP_DEFAULT_FLOW ? null : id;
  syncUrl();
  applyComposite();
  renderLevelRow();
  refreshParticleInk();
  if (activeFrameIndex !== null) trySelectComposite(activeFrameIndex);
}
for (const button of derivedButtons()) {
  button.addEventListener("click", () => {
    const id = button.dataset.derived as DerivedId;
    // A fire field is a field tile: a radio, which pressing again keeps.
    if (isFireDerivedId(id)) {
      if (caseImageryOn()) setCaseImagery(null);
      if (fireField() !== id) void activateComposition({ fill: FIRE_FIELD_ANCHOR[id], lines: view.lines }, { fire: id });
      return;
    }
    setDerivedShown(id, !view.derived[id]);
  });
}
for (const row of modelRows) {
  row.addEventListener("click", (event) => {
    // A new tab or window is the browser's, on the dataset's own page.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (variableButtonsDisabled) return;
    const modelId = row.dataset.model;
    modelSheetControl.close();
    if (!modelId || !FORECAST_MODEL_IDS.includes(modelId as ForecastModelId)) return;
    if (activeCase || modelId === selectedModelId || switchingVariable) return;
    // A model is a separate dataset (own pointer, own run, own time axis), so
    // switching tears the whole session state down and re-tunes, keeping the
    // currently selected variable.
    selectedModelId = modelId as ForecastModelId;
    updateModelPresentation();
    syncUrl();
    void initialize({ frame: true });
  });
}
retryButton.addEventListener("click", () => void initialize());

/** Everything the theme touches that is not the stylesheet's to repaint:
 * the basemap flavor, the ground tones and inks over it, the contour ink
 * of whatever surface is drawn, the particle ink, and the two canvases that
 * read their colors off the chrome's tokens. The session — its workers,
 * its decoded frames, its playhead — is untouched. */
function applyAppearance(): void {
  syncBasemapStyle();
  refreshParticleInk();
  for (const slot of [slots.fill, slots.lines]) {
    const session = slot.session;
    if (!session || session.vector) continue;
    slot.layer.setContours(
      contourStyleFor(session.variable, session.identity, session !== activeSession, gridMapFor(geoGrid(session.metadata)).nominalStepDegrees()),
    );
  }
  precipPhase.frostLayer.setContours(frostLineStyle());
  precipPhase.fieldKey = null;
  if (activeFrameIndex !== null) syncPrecipPhase(activeFrameIndex);
  renderPhaseLabels();
  scheduleProbeRender();
}

/** Everything the language touches beyond the static markup (which
 * `setLocale` has already rewritten): the copy this module composes from
 * state — the instrument table, the timeline wording, the day marks, the
 * level row and legend, the page's own metadata, the long-lived status
 * lines — and the basemap's label language. */
function applyLocale(): void {
  if (imageryMode()) {
    renderImageryLevelRow();
    applyImageryTitle();
  }
  probePanel.root.setAttribute("aria-label", t("probeAria"));
  probePanel.close.setAttribute("aria-label", t("probeCloseAria"));
  applyDatasetWording();
  updateTransport();
  resayAll();
  if (variableRail) {
    for (const gloss of variableRail.querySelectorAll("button[data-unknown] small")) gloss.textContent = t("varUnknownLayer");
  }
  const index = activeFrameIndex ?? Number(slider.value);
  if (metadata) {
    buildTimeline();
    updateForecastDay(index);
  }
  if (activeCase) updateCasePresentation(activeCase);
  if (activeSession) updateVariablePresentation(activeSession);
  else applyPageMeta({ path: viewPathname() });
  renderProbe();
  syncBasemapStyle();
  peakLabels.syncLanguage();
  // The H/L letters on the pressure centers are the dictionary's.
  refreshLabels();
  renderTcSheet();
}

/** Put the clock on the case's own zone (`timezone.ts`): the one it
 * names, or the one at its box's centre, looked up the way a pin's is. A
 * lookup that answers after another case has opened is dropped. */
function applyCaseZone(entry: ShowcaseCase): void {
  if (entry.timeZone) {
    setCaseZone(entry.timeZone);
    return;
  }
  setCaseZone(null);
  const centre = boundsCentre(entry.bbox);
  if (centre === null) return;
  void zoneAt(centre[0], centre[1]).then((zone) => {
    if (activeCase?.id === entry.id) setCaseZone(zone);
  });
}

/** Rewrite every valid-time stamp in the display zone in force: the
 * capsule's readout and tooltip, the day marks along the track, and the
 * meteogram's (which the probe redraws). The run cycle is not one. */
function applyDisplayZone(): void {
  if (!metadata) return;
  updateFrameReadout(activeFrameIndex ?? Number(slider.value));
  buildTimeline();
}

/** Rewrite every value and unit this module shows in the viewer's units:
 * the legend's unit and ticks, the probe's readouts, rows and sounding, the
 * peaks' heights and the freezing line's name. Nothing drawn by a shader
 * changes: the conversion is display only. The cards, the ruler and the
 * fire wind arrow follow through their own listeners. */
function applyUnits(): void {
  // Copy that names a quantity (`{freezing}`, `{fwGust}`, `{distanceUnit}`,
  // i18n.ts) is rewritten the way a language switch rewrites it; the
  // legend, the probe and the peaks are redrawn there too.
  applyStaticMessages();
  applyLocale();
  soundingSection.render();
  renderPhaseLabels();
}

// Neither the locale nor the theme reloads: the settings sheet persists
// each choice and the shell repaints in place through the two listeners
// here.
onThemeChange(applyAppearance);
onLocaleChange(applyLocale);
// The display zone moves with the pin or the settings sheet's choice;
// every valid-time stamp follows it.
onDisplayZoneChange(applyDisplayZone);
onUnitsChange(applyUnits);
const contextMenuSurface = { isOpen: () => !contextMenu.hidden, close: hideContextMenu };
// Right-click (long-press on touch) over the map opens the custom menu:
// 「详细统计信息」 pins the stats card, 「复制调试信息」 copies a plain-text
// snapshot. The map-level event (not a DOM listener) is what makes this
// coexist with right-drag rotate: MapLibre suppresses the native menu for map
// listeners and skips firing after a rotate drag.
map.on("contextmenu", (event) => {
  showContextMenu(event.originalEvent.clientX, event.originalEvent.clientY);
  escapes.opened(contextMenuSurface);
});
// A left click pins the point probe. MapLibre fires this only for a real
// click on the map (a drag that ends on the canvas does not), and never for
// clicks on the panels above it.
// The position is pinned the way a click on the field pins it: the probe's
// card is the reason to ask where the reader is, and its pin marks the spot.
locateControl.on("geolocate", (event: { coords: GeolocationCoordinates }) => {
  locateControl._geolocateButton.classList.remove("maplibregl-ctrl-geolocate-waiting");
  closeStationCard();
  if (imageryMode()) return;
  const { longitude, latitude, accuracy } = event.coords;
  setProbe(longitude, latitude);
  // The control centres the point on the whole map, and the card that just
  // opened covers the lower part of it — on a phone, the point itself. Once
  // the card is laid out the camera is re-aimed at the map left above it;
  // a card taller than most of the screen still leaves the point a third.
  requestAnimationFrame(() => {
    if (probePanel.root.hidden) return;
    const mapBox = map.getContainer().getBoundingClientRect();
    const covered = Math.min(mapBox.bottom - probePanel.root.getBoundingClientRect().top, mapBox.height * 2 / 3);
    if (covered <= 0) return;
    map.fitBounds(LngLatBounds.fromLngLat(new LngLat(longitude, latitude), accuracy), {
      maxZoom: 8,
      bearing: map.getBearing(),
      padding: { top: 0, right: 0, left: 0, bottom: covered },
    });
  });
});
// The button's own name says it failed, but a phone shows no tooltip: a
// passing notice in the status line says so too.
for (const type of ["error", "outofmaxbounds"] as const) {
  locateControl.on(type, () => {
    locateControl._geolocateButton.classList.remove("maplibregl-ctrl-geolocate-waiting");
    const previous = loadStatus.textContent;
    const notice = t("viewLocateFailed");
    loadStatus.textContent = notice;
    window.setTimeout(() => {
      if (loadStatus.textContent === notice) loadStatus.textContent = previous;
    }, 2400);
  });
}
map.on("click", (event) => {
  hideContextMenu();
  // While a measuring tool is out, every click is its vertex.
  if (measureTool?.click(event)) return;
  // A storm point under the pointer opens its card; the probe pin is for
  // the field.
  const hit = tcPointAt(event.point);
  if (hit) {
    closeStationCard();
    showTcCard(hit.data, hit.lngLat);
    return;
  }
  closeTcCard();
  // A case's marker is its own annotation, over every other mark.
  const marker = caseMarkers?.markerAt(event.point);
  if (marker) {
    showMarkerCard(marker);
    return;
  }
  // A river gauge pins its own point with its hydrograph: a grid case's
  // at the model cell it was snapped to, where the field is sampled.
  const gauge = overlaysControl.riverCase?.gaugeAt(event.point);
  if (gauge) {
    closeStationCard();
    const [longitude, latitude] = gauge.sample ?? [gauge.lon, gauge.lat];
    setProbe(longitude, latitude, gauge);
    return;
  }
  // A radar site's mark picks that site; the sweep under the pointer is
  // not a mark, so the field's probe still takes a click on it.
  const radarSite = radarSiteAt(event.point);
  if (radarSite) {
    selectRadarSite(radarSite);
    return;
  }
  // A station mark under the pointer opens its card instead of pinning the
  // field: the storm marks take precedence, the stations come next, and the
  // probe is what a click on the field itself does.
  const station = stationPointAt(event.point);
  if (station) {
    showStationCard(station.data, station.lngLat);
    return;
  }
  // Fires come after the stations: a station's card says more about the
  // point, and a fire under it is one zoom away.
  const fire = firePointAt(event.point);
  if (fire) {
    openFire(fire);
    return;
  }
  // A warning is an area, not a mark: the first click inside one opens the
  // card of what is in force there, and a second click on the same
  // warnings goes past the card to the point's data. A click on other
  // warnings opens theirs.
  const warnings = marksControl.alertLayers?.alertsAt(event.point) ?? [];
  if (warnings.length && !alertsCardShows(warnings)) {
    showAlertsCard(warnings, [event.lngLat.lng, event.lngLat.lat]);
    return;
  }
  closeStationCard();
  if (!imageryMode()) setProbe(event.lngLat.lng, event.lngLat.lat);
});
map.on("mousemove", (event) => {
  if (measureTool?.armed) return;
  if (!marksControl.tcLayers && !marksControl.stationLayers && !overlaysControl.radarOverlay && !marksControl.fireLayers && !caseMarkers && !overlaysControl.riverCase) return;
  const station = stationPointAt(event.point);
  // The mark under the pointer grows by a pixel, which is the only feature
  // state either product keeps.
  marksControl.stationLayers?.setHover(station?.data ?? null);
  map.getCanvas().style.cursor =
    caseMarkers?.markerAt(event.point) ||
    overlaysControl.riverCase?.gaugeAt(event.point) ||
    tcPointAt(event.point) ||
    station ||
    radarSiteAt(event.point) ||
    firePointAt(event.point)
      ? "pointer"
      : "";
});
window.addEventListener("pointerdown", (event) => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target as Node)) hideContextMenu();
});
window.addEventListener("blur", hideContextMenu);
map.on("movestart", hideContextMenu);
statsMenuToggle.addEventListener("click", () => {
  setStatsVisible(!statsVisible());
  hideContextMenu();
});
copyDebugButton.addEventListener("click", () => {
  hideContextMenu();
  void copyDebugInfo();
});
statsClose.addEventListener("click", () => setStatsVisible(false));
// The viewport-sampling row tracks zoom/resize while the panel is pinned.
map.on("moveend", () => {
  overlaysControl.riverCase?.viewChanged();
  refreshViewportTiles();
  updateStatsReadout();
  refreshLabels();
  thicknessLabels.refresh();
  scheduleRetier();
  syncCompareLink();
});
// A resize changes the share of the grid in view without moving the camera.
map.on("resize", scheduleRetier);
window.addEventListener("resize", () => updateStatsReadout());
playButton.addEventListener("click", () => {
  if (playing) stopPlayback();
  else startPlayback();
});
// One button cycling the ladder: at four rungs a menu would cost more taps
// than it saves, and the label always reads the rate in force.
speedButton.addEventListener("click", () => setPlaybackFps(nextFps(playbackFps), true));
attachExportSheet();
particlesToggle.addEventListener("click", () => setParticlesEnabled(!view.particles));
phaseToggle.addEventListener("click", () => setPhaseShown(!view.phase));
volumeTile.addEventListener("click", () => setVolumeShown(volumeOverField(view) === null));
/** Take up the run on screen's manifest published again under the same path,
 * where nothing in it moved but the column store, which is cut and named after
 * the run is live: no session is closed and no frame moves, and a pin reads
 * the store from here on. False when the run is to be opened again. A manifest
 * this build refuses is left to that open, which knows what to do with it. */
async function adoptRepublishedManifest(model: ForecastModelId, latest: LatestPointer): Promise<boolean> {
  const sequence = initializeSequence;
  const crc = currentManifestCrc;
  const path = manifestUrl?.split("?")[0];
  if (latest.run !== currentRun || pointedManifestUrl(dataBaseUrl(), latest).href !== path) return false;
  let loaded: LoadedManifest;
  try {
    loaded = await fetchPointedManifest(dataBaseUrl(), model, latest);
  } catch (error) {
    if (error instanceof ManifestRejectedError) return sequence !== initializeSequence;
    throw error;
  }
  // The page moved on meanwhile, by an open or by another poll's answer, or
  // is between two fields: the next poll asks again.
  if (sequence !== initializeSequence || model !== selectedModelId || currentManifestCrc !== crc || switchingVariable) return true;
  const adopted = manifest && adoptColumns(manifest, loaded.manifest);
  if (!manifest || !adopted) return false;
  const moved = !sameColumns(manifest, adopted);
  manifest = adopted;
  manifestUrl = loaded.manifestUrl;
  currentManifestCrc = latest.manifestCrc32;
  embedHub?.emitSource();
  if (moved) {
    sessionRegistry.columns.end();
    ensureProbeSessions();
    crossSection.runOpened();
  }
  return true;
}

/** Poll the live pointer; a changed manifest re-initializes onto the new
 * run ("排播型电视直播" — the client tunes itself to the newest broadcast),
 * unless only its column store moved.
 * The manifest's crc is what says "new": a forecast's changes with its run
 * id, an observation window's every few minutes under the same id. */
async function checkForNewRun(): Promise<void> {
  // A case is a fixed historical run; there is no newer one to move to.
  if (activeCase || !currentRun || currentManifestCrc === null || document.hidden || switchingVariable) return;
  if (mosaic) {
    try {
      await checkMosaicForNewRuns();
    } catch {
      // Transient poll failures never disturb the running app.
    }
    return;
  }
  try {
    const model = selectedModelId;
    const latest = await fetchLatestPointer(dataBaseUrl(), model);
    if (model !== selectedModelId || activeCase || currentManifestCrc === null) return;
    if (latest.manifestCrc32 === currentManifestCrc) return;
    if (await adoptRepublishedManifest(model, latest)) return;
    // A rolling window moves under the viewer: the playhead keeps its
    // place by observation time, and one left at the newest frame follows
    // the window's end — the live default. The same run topped up with a
    // bundle keeps its place too (the axis is the same). A new forecast
    // cycle opens at its analysis as it always has.
    if ((showingObservations() || latest.run === currentRun) && metadata) {
      const index = activeFrameIndex ?? Number(slider.value);
      resumeOnNewRun = {
        validTime: frameValidTime(index),
        atEnd: index >= frameCount() - 1,
        playing,
      };
    }
    void initialize();
  } catch {
    // Transient poll failures never disturb the running app.
  }
}
/** Where the playhead goes once a new run of the same dataset has opened
 * from the pointer poll; null for every other open. */
/** Where the next open puts the playhead; `hold` keeps the map's picture
 * through the open (`detachSlot`), for a case an embedding page steps on to. */
let resumeOnNewRun: { validTime: number; atEnd: boolean; playing: boolean; hold?: boolean } | null = null;
/** The pointer poll, rescheduled after each check so the interval follows
 * the dataset on screen. */
function schedulePointerPoll(): void {
  window.setTimeout(() => {
    void checkForNewRun().finally(schedulePointerPoll);
  }, latestPollMs());
}
schedulePointerPoll();
window.setInterval(() => void loadTc(), LATEST_POLL_MS);
window.setInterval(() => void loadStations(), LATEST_POLL_MS);
// The clock moves under a nowcast's frames between window rebuilds.
window.setInterval(placeNowMark, 30_000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPlayback();
  else {
    void checkForNewRun();
    void loadTc();
    void loadStations();
  }
});
// A narrower window fits less of the case, so its limits move with it.
map.on("resize", () => {
  if (activeCase) applyCaseCamera(activeCase, false);
});

reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches) stopPlayback();
  if (windLayer) windLayer.animate = !reducedMotion.matches;
});

// A chosen playback rate sticks across visits; without one each dataset
// opens at the speed its loop length calls for.
try {
  const stored = parseStoredFps(localStorage.getItem(PLAYBACK_FPS_KEY));
  if (stored !== null) setPlaybackFps(stored, true);
} catch {
  // Storage can be unavailable (privacy modes); the default rate applies.
}

// Stats visibility sticks across visits, like the playback rate.
try {
  if (localStorage.getItem(STATS_VISIBLE_KEY) === "1") setStatsVisible(true);
} catch {
  // Panel just starts hidden.
}

updateTransport();
syncRail();
buildPlaceholderTicks();
resetPreloadCard(FRAME_COUNT);
map.once("load", () => {
  mapStyleReady = true;
  embedHub = installEmbedApi({ map, time: embedTime, seek: embedSeek, source: embedSource, playing: () => playing, openCase: embedOpenCase });
  // A theme or language picked while the style was still loading was built
  // into nothing; the sync is a no-op otherwise, and applies the ground.
  syncBasemapStyle();
  applySceneFromUrl();
  syncReliefLayers(map);
  map.on("terrain", () => syncReliefLayers(map));
  startTerrainShadows();
  startTerrainContours();
  startCoordinateGrid();
  syncGibs();
  // A link that fixed the view is opened on that view; every other opens
  // on the dataset's own region.
  void initialize({ frame: urlCamera === null });
  void loadTc();
  void loadStations();
});
