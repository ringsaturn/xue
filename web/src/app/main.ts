import "../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./main.page.css";

import {
  GeolocateControl,
  LngLat,
  LngLatBounds,
  Map as MaplibreMap,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
// maplibre-gl 6 resolves its worker from `import.meta.url`, which points at
// the bundle rather than the package once Vite has processed it. `?worker&url`
// emits a self-contained worker chunk (the dist worker imports a sibling
// module, so a plain `?url` copy would fail on its first import).
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { LambertDomain } from "../data/domain";
import { clipDomain, geoGrid, gridMapFor, type RegularGrid } from "../data/gridmap";
import { identityForBundleId, registeredBundleId } from "../data/identity";
import { bundleLevel, FAMILIES, familyMembers, familyVariants, type IsobaricFamily } from "../data/levels";
import {
  axisUnitSeconds,
  type BundleMetadata,
  type BundleVariable,
  borrowBundles,
  DAY_SECONDS,
  FORECAST_MODEL_IDS,
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastManifest,
  type ForecastModelId,
  frameOffsets,
  HOUR_SECONDS,
  hasBundle,
  isBundleVariableId,
  isServedModel,
  type KnownBundleId,
  overlayResolutionPreference,
  parseBundleMetadata,
  pickBundleVariant,
  type ResolutionPreference,
  sameTimeAxis,
  settleBundleVariant,
  type VariantDescriptor,
} from "../data/manifest";
import { isPressureBundle, type PressureBundleId } from "../data/pressure";
import { variableKey } from "../data/sessionkeys";
import { fetchLiveRun, fetchRunFromItems } from "../data/stacfetch";
import { type Sampling, variableSpec } from "../data/variables";
import { fetchPoster, isPosterSupported } from "../decode/poster";
import { steppedPrecipitationPalette } from "../derive/composite";
import { createDerived, type DerivedId, storedSetupLayers } from "../derive/derived";
import { createCaseView } from "../features/case/caseview";
import { boundsCentre, fetchCaseManifest, fetchCatalog, type ShowcaseCase } from "../features/case/showcase-catalog";
import { createCrossSectionShell } from "../features/crosssection/shell";
import { createExportSheet, sourceCredit } from "../features/export/exportsheet";
import { type PrintSheetDeps, printMapSheet } from "../features/export/printmap";
import { axisCadenceMs, offsetNotLater } from "../features/mosaic/mosaic";
import { createMosaic, MOSAIC_MEMBER_NAMES, openMosaicMembers } from "../features/mosaic/mosaicview";
import { createParticles, PARTICLES_KEY, type WindState } from "../features/particles/particlesview";
import { createPrecipPhase } from "../features/precipphase/precipphaseview";
import { createPinHint } from "../features/probe/pinhint";
import type { ProbeVariable } from "../features/probe/probe";
import { createProbePanel } from "../features/probe/probepanel";
import { heldFrameIndex, swipeComparable } from "../features/swipe/swipe";
import { createSwipe } from "../features/swipe/swipeview";
import { createTotals, type TotalsState } from "../features/totals/totalsview";
import { createVolumeView, type VolumeState } from "../features/volume/volumeview";
import {
  basemapLabelsShown,
  buildBasemapStyle,
  FIELD_ANCHOR_LAYER,
  FORECAST_ANCHOR_LAYER,
  followProjectionWithHillshade,
  registerBasemapProtocol,
  syncReliefLayers,
} from "../map/basemap";
import { anyGrid } from "../map/grid/gridstate";
import { createMapDecor } from "../map/mapdecor";
import { grid, onMapPrefsChange } from "../map/mapprefs";
import type { MeasureKind, MeasureTool } from "../map/measure";
import { PeakLabels } from "../map/peaks";
import { PlaceSearchControl } from "../map/placesearch";
import { createRelief } from "../map/relief";
import { TERRAIN_CAMERA_MAX_ZOOM, TERRAIN_MESH_SOURCE } from "../map/terrain/terrain";
import { registerTerrainProtocol } from "../map/terrain/terrainprotocol";
import { ViewControl } from "../map/viewcontrol";
import { type WorkbenchPlace, workbenchUrl } from "../pages/workbench/workbenchlink";
import { gibsDays, gibsLayer } from "../products/gibs/gibs";
import { createGibsView, GIBS_DAY_COUNT, GIBS_DEFAULT_LAYER } from "../products/gibs/gibsview";
import { createContourLabels } from "../render/contourlabels";
import { contourStyleFor } from "../render/contourstyle";
import { guardContextLoss } from "../render/glguard";
import { buildPalette, hostPaletteSampling } from "../render/palettes";
import { GLOBE_MIN_ZOOM, globeProjection, isGlobeProjection, PLANE_MIN_ZOOM } from "../render/projection";
import { createThicknessLabels } from "../render/thicknesslabels";
import { sameTileRects, type TileGeometry, type TileRect, viewportTileRects } from "../render/tiles";
import { modelPageHead } from "../site/modelpage";
import { applyPageMeta } from "../site/pagemeta";
import { dataBaseUrl } from "../site/site";
import { casePathname, localizedPath } from "../site/sitepaths";
import { bootPage } from "../ui/boot";
import { required } from "../ui/dom";
import { escapes } from "../ui/escapestack";
import {
  applyStaticMessages,
  basemapLang,
  intlLocale,
  LANGUAGE_PATHS,
  locale,
  onLocaleChange,
  t,
} from "../ui/i18n/i18n";
import { DEFAULT_FPS, defaultFpsForLoop, nextFps, openingFps, parseStoredFps } from "../ui/playback";
import { createRunLifetime, type RunEnd, type Scope } from "../ui/scope";
import { createSheet } from "../ui/sheet";
import { onThemeChange } from "../ui/theme";
import {
  displayZone,
  formatClockStamp,
  formatCompactStamp,
  formatDayMark as formatDayMarkIn,
  formatStamp,
  onDisplayZoneChange,
  setCaseZone,
  zoneAt,
} from "../ui/timezone";
import { onUnitsChange } from "../ui/units";
import {
  bundleLongitudeSpan,
  bundleVariantBudget,
  constrainedConnection,
  gridWidthAtZoom,
  lowMemoryDevice,
  mosaicBudget,
  slowConnection,
  volumeBudget,
  zarrPayloadBudgetBytes,
} from "./budget";
import {
  createDecodeQueue,
  DECODE_GRAPH_BUCKET_MS,
  DECODE_GRAPH_WINDOW_MS,
  type DecodedFrameMessage,
} from "./decodequeue";
import { type EmbedHub, type EmbedOpenCase, type EmbedSource, installEmbedApi } from "./embed";
import { createFieldSheet } from "./fieldsheet";
import { createFrameAxis, dayOfYear, formatUtcDay } from "./frameaxis";
import { createFrameSelection } from "./frameselection";
import { createLegendView, variableUi } from "./legendview";
import { createLevelRow } from "./levelrow";
import { resayAll, say, sayText } from "./livecopy";
import { createLoadStatus } from "./loadstatus";
import { createMarks } from "./marks";
import { createOverlays } from "./overlays";
import type { PageState } from "./pagestate";
import { cacheKey, createPlaneCache } from "./planecache";
import { createPlaybackLoop, PLAYBACK_FPS_KEY } from "./playbackloop";
import { createPreloadCard } from "./preloadcard";
import { createPrimarySwitch, sameTier } from "./primaryswitch";
import { createRail } from "./railview";
import { makeSlot as newSlot, type RasterSlot } from "./rasterslot";
import { createRunOpener } from "./runopen";
import { createRunPicker } from "./runpicker";
import { createRunPoll, LATEST_POLL_MS } from "./runpoll";
import type { DecodeChannel, DecodedFrame, PointSession, VariableSession } from "./session";
import {
  artifactUrl,
  channelHandshake,
  compositeField,
  createSessionRegistry,
  type SessionRole,
  type StreamMessage,
  sessionCoverage,
  sessionOffsetForLead,
  vectorPalette,
  windVectorField,
} from "./sessions";
import { mountSettingsSheet } from "./settingssheet";
import { createStats } from "./stats";
import { createTimelineView } from "./timelineview";
import {
  DEFAULT_TERRAIN_EXAGGERATION,
  DEFAULT_VARIABLE,
  type DerivedFireId,
  FIRE_FIELD_ANCHOR,
  livePathname,
  parseBackendFromSearch,
  parseCameraFromHash,
  parseCaseFromLocation,
  parseCompareFromSearch,
  parseModelFromLocation,
  parseResolutionFromSearch,
  parseRunFromSearch,
  parseSceneFromSearch,
  parseTimeFromSearch,
  type SceneState,
  SETUP_ANCHOR,
  SETUP_DEFAULT_FLOW,
  SETUP_DEFAULT_LINES,
  searchForLiveModel,
  searchNamesTerrain,
  searchWithCompare,
  searchWithRun,
  searchWithScene,
} from "./urlstate";
import {
  compositionForPrimary,
  compositionPrimary,
  parseView,
  resolveComposition,
  searchForView,
  type ViewComposition,
  type ViewState,
  volumeOverField,
} from "./viewstate";

// Rewrite the static shell into the detected locale and appearance before
// anything renders, once the locale's dictionary is in (`i18n.ts`). The
// head follows the view and is written once there is one to name.
await bootPage();

/** What the page has loaded and is showing (`pagestate.ts`). Fields whose
 * first value needs more of the page than exists here are set where that
 * is ready: the case, and the primary bundle once the view is parsed. */
const page: PageState = {
  playbackFps: DEFAULT_FPS,
  appliedBasemapStyle: buildBasemapStyle(),
  mapStyleReady: false,
  layersAdded: false,
  manifest: null,
  manifestUrl: null,
  currentRun: null,
  currentManifestCrc: null,
  metadata: null,
  mosaic: null,
  selectedModelId: parseModelFromLocation(window.location.pathname, window.location.search),
  selectedVariableId: DEFAULT_VARIABLE,
  requestedCaseId: null,
  requestedRun: parseRunFromSearch(window.location.search),
  activeCase: null,
  activeCaseParts: null,
  activeSession: null,
  activeVariable: null,
  activeFrameIndex: null,
  requestedFrameIndex: null,
  timeline: { long: false, yearly: false, ticks: [], segments: [] },
  generation: 0,
  playing: false,
  ready: false,
  switching: false,
  resume: null,
};

/** The run lifetime (`scope.ts`): each `initialize` begins a run, and work
 * that began in an older one drops its result. */
const runs = createRunLifetime();

const MP4_SIZE_KEY = "xue-mp4-size";
const EXPORT_FORMAT_KEY = "xue-export-format";
const EXPORT_FPS_KEY = "xue-export-fps";
/** Pre-manifest placeholder frame count: the GFS axis
 * (121 hourly frames, then 88 three-hourly). */
const FRAME_COUNT = 209;

/** The primary axis and its readouts (`frameaxis.ts`). */
const frameAxisControl = createFrameAxis({
  page,
  FRAME_COUNT,
  get frameIntervalMs() {
    return playbackLoop.frameIntervalMs;
  },
  formatCompactDate,
  imageryMode: () => imageryMode(),
  formatGibsDay: (index) => formatGibsDay(index),
});
const {
  frameCount,
  isStaticAxis,
  frameAxis,
  frameHoldMs,
  loopUnits,
  showingObservations,
  showingDailyRecord,
  showingYearlyRecord,
  showingRecord,
  showingNowcast,
  showingCaseForecast,
  frameOffset,
  frameLeadSeconds,
  frameIndexForOffset,
  nearestFrameIndex,
  frameValidTime,
  nearestFrameIndexForValidTime,
  frameYears,
  formatLead,
  frameStampLine,
} = frameAxisControl;

/** The map's view as `visibleGridShare` reads it. */
function viewportBounds(): { west: number; east: number; south: number; north: number } {
  const bounds = map.getBounds();
  return { west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() };
}

/** Grid columns the current view can display (`budget.ts::gridWidthAtZoom`). */
function neededGridWidth(): number {
  return gridWidthAtZoom(map.getZoom());
}

/** The precipitation totals' running sums and what they keep on screen
 * (`totalsview.ts`). */
const totalsState: TotalsState = {
  windows: new WeakMap(),
  ranges: new WeakMap(),
  rangeWanted: new Set(),
  palette: false,
  shownKeys: [],
};

/** What goes on screen for a frame of the primary axis (`frameselection.ts`).
 * Built ahead of every controller that holds its entry points, and before
 * most of what it reads exists, so it reads through getters and arrows.
 * Those controllers hold the hoisted forwarders below of the same names. */
const frameSelection = createFrameSelection({
  page,
  primarySlot,
  overlaySlots,
  get linesSlot() {
    return slots.lines;
  },
  slotOffsetForFrame,
  modelDomain,
  get planeCache() {
    return planeCache;
  },
  get decodeQueue() {
    return decodeQueue;
  },
  frameOffset,
  frameIndexForOffset,
  frameCount,
  imageryMode: () => imageryMode(),
  frameRequested: updateFrameReadout,
  syncFrameMarks,
  restartCadence: (index) => restartCadence(index),
  get totals() {
    return totals;
  },
  totalsState,
  get volumeState() {
    return volumeState;
  },
  get volume() {
    return volumeView;
  },
  get windState() {
    return windState;
  },
  ensureWindGrid: (session) => ensureWindGrid(session),
  scheduleLabels: (slot, frame, force) => {
    if (slot === slots.lines) scheduleLabels(frame, force);
    else if (slot === compareLabelSlot()) {
      compareLabels.applyLabelInk();
      compareLabels.scheduleLabels(frame, force);
    }
  },
  clearLabels: (slot) => {
    if (slot === slots.lines) clearLabels();
    else if (slot === compareLabelSlot()) compareLabels.clearLabels();
  },
  syncPrecipPhase: (index) => syncPrecipPhase(index),
  get composite() {
    return composite;
  },
  get fireDerived() {
    return fireDerived;
  },
  get thickness() {
    return thickness;
  },
  get fireWind() {
    return fireWind;
  },
  trySelectComposite: (index) => trySelectComposite(index),
  trySelectFireDerived: (index) => trySelectFireDerived(index),
  trySelectThickness: (index) => trySelectThickness(index),
  trySelectFireWind: (index) => trySelectFireWind(index),
  compositeSessions: () => compositeSessions(),
  requestCompositeDecode: (session, index) => requestCompositeDecode(session, index),
  requestColumnFrame: () => requestColumnFrame(),
  get crossSection() {
    return crossSection;
  },
});

/** The precipitation totals (`totalsview.ts`). Built before most of what it
 * reads exists, so it reads through getters and arrows. */
const totals = createTotals({
  page,
  totalsState,
  get view() {
    return view;
  },
  get slider() {
    return slider;
  },
  get decodeQueue() {
    return decodeQueue;
  },
  get planeCache() {
    return planeCache;
  },
  get probe() {
    return probePanelControl.probe;
  },
  fireField: () => fireField(),
  setupOn: () => setupOn(),
  scheduleProbeRender: () => scheduleProbeRender(),
  syncRangeBand: (progress) => syncRangeBand(progress),
  updateVariablePresentation: (session) => updateVariablePresentation(session),
  cachedFrame,
  ensureSlotGrid,
  frameMissing,
  frameShown,
  scalarPalette,
  scheduleRetier,
  syncUrl,
  trySelectFrame,
  frameCount,
  frameLeadSeconds,
  frameOffset,
  frameValidTime,
  nearestFrameIndex,
  showingObservations,
});
const { accumulationOn, offeredWindows, totalFrames, frameLeads, totalTerms, defaultRange, setAccumulation } = totals;

/** Everything drawn over the data besides the basemap takes the ground's
 * ink (`mapdecor.ts::applyBasemapTheme`): the marks, a case's markers and
 * layers, the tools and the radar. */
function inkOverlays(darkGround: boolean): void {
  marksControl.tcLayers?.setInk(darkGround);
  marksControl.stationLayers?.setInk(darkGround);
  marksControl.fireLayers?.setInk(darkGround);
  marksControl.alertLayers?.setInk(darkGround);
  caseView.caseMarkers?.setInk(darkGround);
  overlaysControl.caseContext?.setInk(darkGround);
  overlaysControl.riverCase?.setInk(darkGround);
  measureTool?.setInk(darkGround);
  crossSection.setInk(darkGround);
  if (overlaysControl.radarOverlay) {
    const style = getComputedStyle(document.body);
    overlaysControl.radarOverlay.setInk(style.getPropertyValue("--text").trim(), style.getPropertyValue("--bg").trim());
  }
}

/** The contour and thickness labels, repainted with the basemap's names. */
function inkLabels(): void {
  applyLabelInk();
  compareLabels.applyLabelInk();
  thicknessLabels.applyInk();
}

/** The shell's decorative instrument grid (`.atmosphere`) is fixed to the
 * screen; under a coordinate grid it reads as one more set of lines that
 * do not move with the map, so it steps aside while either grid is on. */
function syncInstrumentGrid(): void {
  document.body.toggleAttribute("data-coordinate-grid", anyGrid(grid));
}
syncInstrumentGrid();
onMapPrefsChange(syncInstrumentGrid);

setWorkerUrl(maplibreWorkerUrl);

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

registerBasemapProtocol();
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
  style: page.appliedBasemapStyle,
  // Steep enough to look along a valley once the ground is in 3D relief.
  maxPitch: 85,
});
followProjectionWithHillshade(map);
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

// Under the locate button, the place search (placesearch.ts): its module
// and names load on the first press. A chosen place is pinned as the
// located position is, so its data opens where the camera lands.
map.addControl(
  new PlaceSearchControl({
    onPlace: (longitude, latitude) => {
      closeStationCard();
      if (!imageryMode()) pinByHand(longitude, latitude);
    },
  }),
  "top-right",
);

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
  onContours: () => mapDecor.terrainContours?.setEnabled(!mapDecor.terrainContours.enabled),
  onMeasure: (kind) => pressMeasureTool(kind),
  onProjection: (globe) => syncMinZoom(globe),
});
map.addControl(viewControl, "top-right");

/** The basemap's ground, ink and style, the relief's shadows and contours,
 * and the coordinate grids (`mapdecor.ts`). */
const mapDecor = createMapDecor({
  page,
  map,
  viewControl,
  urlScene,
  syncUrl,
  frameValidTime,
  inkOverlays,
  inkLabels,
});
const {
  applyBasemapTheme,
  applyBasemapInk,
  startCoordinateGrid,
  startTerrainContours,
  startTerrainShadows,
  syncShadowTime,
  syncBasemapStyle,
} = mapDecor;

/** The ruler and the area tool (`measure.ts`), made on first press; its
 * module is loaded then too, as most readers never measure. */
let measureTool: MeasureTool | null = null;
let measureLoading: Promise<MeasureTool | null> | null = null;

function loadMeasureTool(): Promise<MeasureTool | null> {
  measureLoading ??= import("../map/measure")
    .then(({ MeasureTool }) => {
      measureTool = new MeasureTool(map, (armed) => {
        viewControl.setMeasure(armed);
        syncPinHint();
      });
      measureTool.setInk(document.body.dataset.ground === "dark");
      return measureTool;
    })
    .catch((error: unknown) => {
      // A tool that did not come up is no fault in the data on screen, as
      // with the cross-section; the next press asks again.
      console.warn("measure: not loaded:", error instanceof Error ? error.message : error);
      measureLoading = null;
      return null;
    });
  return measureLoading;
}

function pressMeasureTool(kind: MeasureKind): void {
  void loadMeasureTool().then((tool) => {
    if (!tool) return;
    // The volume tools' sheet would take the clicks the measure needs.
    if (volumeState.tool?.armed) volumeState.tool.arm(null);
    tool.arm(tool.armed === kind ? null : kind);
  });
}

/** The rail's box starts under the map's controls, whose column grows and
 * shrinks with the view tile's reset buttons: the stylesheet reads where it
 * ends from `--controls-bottom`. */
function syncControlColumn(): void {
  const column = document.querySelector<HTMLElement>(".maplibregl-ctrl-top-right");
  if (!column) return;
  document.documentElement.style.setProperty(
    "--controls-bottom",
    `${Math.round(column.getBoundingClientRect().bottom)}px`,
  );
}
syncControlColumn();
window.addEventListener("resize", syncControlColumn);

function currentScene(): SceneState {
  if (!sceneApplied) return urlScene;
  return {
    globe: isGlobeProjection(map),
    terrain: map.getTerrain()?.exaggeration ?? null,
    shadow: mapDecor.terrainShadows?.enabled ?? urlScene.shadow,
    contours: mapDecor.terrainContours?.enabled ?? urlScene.contours,
  };
}

/** Hold the zoom floor to the projection just set: the globe's, or the
 * plane's. A case holds its own (`applyCaseCamera`), measured on the plane. */
function syncMinZoom(globe: boolean): void {
  if (page.activeCase !== null) return;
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
  if (peakLabels.setVisible(map.getTerrain() !== null && basemapLabelsShown()))
    applyBasemapInk(document.body.dataset.ground === "dark");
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

const slider = required<HTMLInputElement>("frame-slider");
const runTime = required<HTMLElement>("run-time");
const forecastLead = required<HTMLOutputElement>("forecast-hour");
const leadLabel = required<HTMLElement>("lead-label");
const runTimeLabel = required<HTMLElement>("run-time-label");
const runTrigger = required<HTMLButtonElement>("run-trigger");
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
  markContextLost();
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
  return fieldSection
    ? [...fieldSection.querySelectorAll<HTMLButtonElement>("button[data-variable]:not([data-unknown])")]
    : [];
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
/** The dataset sheet's swipe presses: one beside each other forecast's row,
 * setting that model's live run beside the view (`swipeview.ts`), and on
 * the model that is B already, pressed, closing the comparison. A press
 * cannot sit inside the row's link, so the two share a row of their own. */
const modelSwipeButtons = new Map<ForecastModelId, HTMLButtonElement>();
for (const row of modelRows) {
  const id = row.dataset.model as ForecastModelId;
  if (!FORECAST_MODEL_IDS.includes(id) || FORECAST_MODELS[id].observation) continue;
  const line = document.createElement("div");
  line.className = "model-row";
  row.replaceWith(line);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "swipe-button";
  button.hidden = true;
  button.addEventListener("click", () => {
    modelSheetControl.close();
    if (swipe.target()?.model === id) swipe.stop();
    else swipe.start({ model: id, run: null });
  });
  line.append(row, button);
  modelSwipeButtons.set(id, button);
}

/** The status line, the busy flags, the error card and the locks
 * (`loadstatus.ts`). Built before the controllers that are handed
 * `showError`. */
const loadStatusControl = createLoadStatus({
  loadStatus,
  dataCard,
  preloadState,
  errorPanel,
  errorMessage,
  slider,
  playButton,
  speedButton,
  levelRow,
  fieldList,
  modelRows,
  variableButtons,
  resetPreloadCard: (frames) => resetPreloadCard(frames),
  endCaseOpening: () => endCaseOpening(),
  stopPlayback: () => stopPlayback(),
});
const {
  showError,
  hideError,
  markReady,
  markDataSettled,
  markContextLost,
  setVariableButtonsDisabled,
  setTransportEnabled,
} = loadStatusControl;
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

caseToggle.addEventListener("click", () =>
  setCaseSummaryOpen(caseToggle.getAttribute("aria-expanded") !== "true", true),
);
setCaseSummaryOpen(storedCaseSummaryOpen(), false);
const caseTitle = required<HTMLElement>("case-title");
const caseSummary = required<HTMLElement>("case-summary");
const caseRegion = required<HTMLElement>("case-region");
const caseFacts = required<HTMLElement>("case-facts");
const caseMarkerList = required<HTMLUListElement>("case-markers");
const casePartList = required<HTMLElement>("case-parts");
const caseCaption = required<HTMLElement>("case-caption");
const caseRiverPanel = required<HTMLElement>("case-river");
const riverCredit = required<HTMLElement>("river-credit");
const contextCredit = required<HTMLElement>("context-credit");

/** The member to open when a family's one rail tile is picked: whichever
 * level was last on screen, else the one it opens on (`opensOn`), else the
 * first the run publishes — the surface member where the family has one
 * (2 m temperature, 10 m wind, sea level pressure), the lowest isobaric
 * surface otherwise. */
const lastFamilyMember = new Map<IsobaricFamily, ForecastBundleId>();
/** The field last on screen, for the way back from the lines-alone view:
 * the level row's ALONE member and the rail's pressure switch both put it
 * back. Null until a field has been drawn, in which case the dataset's own
 * default stands in. */
let lastField: ForecastBundleId | null = null;

function preferredFamilyMember(family: IsobaricFamily): ForecastBundleId {
  const run = page.manifest;
  const available = run
    ? familyMembers(family, (id) => hasBundle(run, id)).filter((id) => hasBundle(run, id))
    : familyMembers(family);
  const last = lastFamilyMember.get(family);
  if (last && available.includes(last)) return last;
  const opensOn = FAMILIES[family].opensOn;
  if (opensOn && available.includes(opensOn)) return opensOn;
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
  canOpen: () => !page.activeCase && !page.switching,
  initialFocus: (sheet) => sheet.querySelector<HTMLAnchorElement>('a[aria-current="true"]'),
});

// The source line under the title is the title's: it opens the same sheet.
modelEyebrow.addEventListener("click", () => modelTrigger.click());

// The swipe presses are offered as the sheet opens: on a view a comparison
// can hold (a forecast or a radar window), beside every forecast but the
// one on screen. Whether a model publishes the field on screen is known
// only once its run is read; one that does not says so on its side.
modelTrigger.addEventListener("click", () => {
  const offered = swipe.offered();
  const current = swipe.target()?.model ?? null;
  for (const [id, button] of modelSwipeButtons) {
    const pressed = id === current;
    button.hidden = !offered || id === page.selectedModelId;
    button.textContent = t(pressed ? "swipeActive" : "swipe");
    button.setAttribute("aria-pressed", String(pressed));
    button.setAttribute("aria-label", t(pressed ? "swipeExit" : "swipeWithAria", { name: FORECAST_MODELS[id].label }));
  }
});

/** Whether the view on screen is a live forecast, whose cycle can be
 * picked or set beside another run: not a case, a mosaic, an observation
 * window or a record. */
function runPickable(): boolean {
  return (
    !page.activeCase &&
    page.requestedCaseId === null &&
    !page.mosaic &&
    !FORECAST_MODELS[page.selectedModelId].observation &&
    !showingObservations() &&
    !showingRecord()
  );
}

/** Whether the view on screen can be a side of a swipe comparison
 * (`swipe.ts::swipeComparable`): a live forecast, or a live radar window,
 * told by the fields its run publishes. A case, a mosaic and a record are
 * fixed or several datasets already. */
function swipePickable(): boolean {
  if (page.activeCase || page.requestedCaseId !== null || page.mosaic || showingRecord()) return false;
  const info = FORECAST_MODELS[page.selectedModelId];
  if (!info.observation) return runPickable();
  return swipeComparable({
    observation: true,
    mosaic: info.mosaic === true,
    bundles: page.manifest?.bundles.map((bundle) => bundle.variable) ?? [],
  });
}

/** Where the view goes on `run` (null: the live run), for the run sheet's
 * rows, which a new tab opens as links. */
function runHref(run: string | null): string {
  return `${window.location.pathname}${searchWithRun(window.location.search, run)}${window.location.hash}`;
}

/** The run picker: the stamp under the title, and the pinned cycle's poll
 * (`runpicker.ts`). */
const runPicker = createRunPicker({
  page,
  trigger: runTrigger,
  state: required<HTMLElement>("run-state"),
  sheet: required<HTMLElement>("run-sheet"),
  heading: required<HTMLElement>("run-heading"),
  list: required<HTMLElement>("run-list"),
  notice: required<HTMLElement>("run-notice"),
  pickable: () => runPickable(),
  modelLabel: () => FORECAST_MODELS[page.selectedModelId].label,
  runHref,
  reopen: () => reopenAtPlayhead(),
  syncUrl: () => syncUrl(),
  canCompare: () => swipe.offered(),
  compare: (run) => swipe.start({ model: page.selectedModelId, run }),
});

/** The swipe comparison (`swipeview.ts`): another run on the right of a
 * split the viewer drags, opened from the run and model sheets or `?vs=`.
 * Built before most of what it reads exists, so it reads through getters
 * and arrows. */
const swipe = createSwipe({
  page,
  runs,
  map,
  slider,
  get sessionRegistry() {
    return sessionRegistry;
  },
  pickTier: (variableId, run, shown) => {
    const descriptor = run.bundles.find((bundle) => bundle.variable === variableId);
    return descriptor ? pickSessionTier(variableId, descriptor, run, "primary", shown) : null;
  },
  disposeSession: (session) => disposeSession(session),
  elements: {
    handle: required<HTMLElement>("swipe-handle"),
    knob: required<HTMLElement>("swipe-knob"),
    tagA: required<HTMLElement>("swipe-tag-a"),
    tagB: required<HTMLElement>("swipe-tag-b"),
    chip: required<HTMLElement>("swipe-chip"),
    chipLabel: required<HTMLElement>("swipe-chip-label"),
    chipExit: required<HTMLButtonElement>("swipe-exit"),
    track: required<HTMLElement>("track-compare"),
    trackBand: required<HTMLElement>("track-compare-band"),
    trackBefore: required<HTMLElement>("track-compare-before"),
    trackAfter: required<HTMLElement>("track-compare-after"),
    trackLabel: required<HTMLElement>("track-compare-label"),
    slider,
  },
  initial: parseCompareFromSearch(window.location.search),
  pickable: () => swipePickable(),
  primaryLayers: () => [
    slots.fill.layer,
    slots.lines.layer,
    ...phaseSlots().map((slot) => slot.layer),
    precipPhase.frostLayer,
    ...Object.values(composite.layers).map((derived) => derived.layer),
    ...Object.values(fireDerived.layers).map((derived) => derived.layer),
    thickness.layer.layer,
    ...(windState.layer ? [windState.layer] : []),
  ],
  anchorFor: (id) => (isPressureBundle(id) ? FORECAST_ANCHOR_LAYER : FIELD_ANCHOR_LAYER),
  showError: (message) => showError(message),
  syncUrl: () => syncUrl(),
  say: (title, line) => runPicker.say(title, line),
  configureLayer: (slot, session) => {
    // B is drawn the way A's own slot is, but A's totals palette is A's.
    const palette = totalsState.palette;
    configureSlotLayer(slot, session, false);
    totalsState.palette = palette;
    // Nothing until B's first plane lands, as for any overlay.
    slot.layer.setVisible(false);
  },
  detachSlot: (slot) => {
    // B's labels go with either of its slots; the next frame traces them.
    compareLabels.clearLabels();
    detachSlot(slot);
  },
  labelsMoved: () => {
    contourLabelsControl.reclip();
    compareLabels.reclip();
  },
  sessionOpened: (session) => {
    requestProbeSeries(session);
    scheduleProbeRender();
  },
  linesWanted: () => (view.field !== null && slots.lines !== primarySlot() ? view.lines : null),
  configureLines: (slot, session) => {
    configureSlotLayer(slot, session, true);
    slot.layer.setVisible(false);
  },
  refreshViewportTiles: () => refreshViewportTiles(),
  sendPrefetchWindow: (index) => planeCache.sendPrefetchWindow(index),
  trySelectOverlayFrame: (slot, index) => trySelectOverlayFrame(slot, index),
  requestOverlayDecode: (slot, index) => requestOverlayDecode(slot, index),
  frameValidTimes,
  sessionValidTimes: (session) => memberAxis(session),
  formatTime: (ms) => formatCompactDate(ms),
});

/** Open the run again with the playhead at the valid time it shows now:
 * a republished run, another cycle picked, a pinned cycle given way. */
function reopenAtPlayhead(): void {
  if (page.metadata) {
    const frame = page.activeFrameIndex ?? Number(slider.value);
    page.resume = { validTime: frameValidTime(frame), atEnd: frame >= frameCount() - 1, playing: page.playing };
  }
  void initialize();
}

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
  canOpen: () => marksControl.tcLoaded !== null && page.activeCase === null,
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
  canOpen: () => page.manifest !== null && !page.switching,
  initialFocus: (sheet) => sheet.querySelector<HTMLButtonElement>('button[aria-pressed="true"]'),
});

/** A member session's axis as valid times (ms), with its frame keys and
 * the step it holds a frame for, built on first use. */
const memberAxes = new WeakMap<VariableSession, { validTimes: number[]; offsets: number[]; cadenceMs: number }>();

/** A mosaic member's frame offset for the primary's frame at `index`: its
 * latest frame not later than that valid time, held for one of its own
 * steps (`offsetNotLater`); null when it has none there. */
function memberOffsetForFrame(session: VariableSession, index: number): number | null {
  const axis = memberAxis(session);
  return offsetNotLater(axis.validTimes, axis.offsets, frameValidTime(index), axis.cadenceMs);
}

/** A member session's axis (`memberAxes`), built on first use. */
function memberAxis(session: VariableSession): { validTimes: number[]; offsets: number[]; cadenceMs: number } {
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
  return axis;
}

/** The swipe comparison's B frame for A's frame at `index`: held until B's
 * own next frame (`swipe.ts::heldFrameIndex`), so a forecast's widening
 * steps leave no gaps, where a mosaic member is held for its shortest. */
function swipeOffsetForFrame(session: VariableSession, index: number): number | null {
  const axis = memberAxis(session);
  const found = heldFrameIndex(axis.validTimes, frameValidTime(index), axis.cadenceMs);
  return found === null ? null : (axis.offsets[found] ?? null);
}

/** A's frames as valid times (ms), the timeline's own axis. */
function frameValidTimes(): number[] {
  if (!page.metadata) return [];
  return Array.from({ length: frameCount() }, (_, index) => frameValidTime(index));
}

/** A slot's frame offset for the primary's frame at `index`: a member
 * follows by valid time, the lines by lead seconds on their own axis. */
function slotOffsetForFrame(slot: RasterSlot, index: number): number | null {
  if (!slot.session) return null;
  // The ground has one frame, whatever the playhead says.
  if (slot === precipPhase.ground) return frameOffsets(slot.session.metadata.time)[0] ?? null;
  if (slot.member && swipe.slots().includes(slot)) return swipeOffsetForFrame(slot.session, index);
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

// What is on screen is `view` (viewstate.ts): the composition — a filled
// field and the contour lines over it, each slot its own session (own
// worker, own grid, own tiles, own resolution tier), the **primary** (the
// fill's, or the lines' when there is no fill) driving the timeline, the
// legend, the data card and the ground tone, the lines following it by
// lead time — plus the overlays and the marks.

/** A new empty slot (`rasterslot.ts`), its errors on the page's panel. */
function makeSlot(role: RasterSlot["role"], name: string = role): RasterSlot {
  return newSlot(role, (message) => showError(message), name);
}

/** The member slots holding a session. */
function memberSlots(): RasterSlot[] {
  if (!page.mosaic) return swipe.slots();
  const list: RasterSlot[] = [];
  for (const member of page.mosaic.members) {
    if (member.slot?.session) list.push(member.slot);
  }
  return list;
}

const slots: Record<"fill" | "lines", RasterSlot> = {
  fill: makeSlot("fill"),
  lines: makeSlot("lines"),
};
/** The precipitation by phase (`precipphaseview.ts`), off until its switch
 * is pressed. Built before most of what it reads exists, so it reads
 * through getters and arrows. */
const precipPhaseControl = createPrecipPhase({
  page,
  runs,
  map,
  get view() {
    return view;
  },
  slots,
  slider,
  phaseToggle,
  legendPhase,
  showError,
  inMosaic: () => page.mosaic !== null,
  fireField: () => fireField(),
  setupOn: () => setupOn(),
  accumulationOn: (session) => accumulationOn(session),
  syncUrl,
  loadSession: (id, run, role) => sessionRegistry.load(id, run, role),
  sendPrefetchWindow: (index) => planeCache.sendPrefetchWindow(index),
  detachSlot: (slot) => detachSlot(slot),
  configureSlotLayer,
  refreshViewportTiles,
  trySelectOverlayFrame,
  requestOverlayDecode,
  slotOffsetForFrame,
  cachedFrame,
  frameOffset,
  modelDomain,
});
const {
  precipPhase,
  phaseSlots,
  applyPrecipPhase,
  setPhaseShown,
  resetPrecipPhase,
  syncPrecipPhase,
  renderPhaseLabels,
  restylePrecipPhase,
} = precipPhaseControl;

/** The slot a bundle draws in, by its kind. */
function slotFor(id: ForecastBundleId): RasterSlot {
  return isPressureBundle(id) ? slots.lines : slots.fill;
}

/** The slot the primary session is drawing in, or null before one exists. */
function primarySlot(): RasterSlot | null {
  return page.activeSession ? slotFor(page.activeSession.id) : null;
}

/** Slots showing a session other than the primary — the overlays: the
 * lines over a field and the mosaic's other members beside it. */
function overlaySlots(): RasterSlot[] {
  return [slots.fill, slots.lines, ...memberSlots(), ...phaseSlots()].filter(
    (slot) => slot.session !== null && slot.session !== page.activeSession,
  );
}

/** Every session with a slot on screen, the primary first: prefetch fans
 * out to each, and under an inflight cap the primary's requests go first. */
function slotSessions(): VariableSession[] {
  const list: VariableSession[] = [];
  if (page.activeSession) list.push(page.activeSession);
  for (const slot of overlaySlots()) list.push(slot.session!);
  const volume = volumeOverlaySession();
  if (volume) list.push(volume);
  for (const session of compositeSessions()) list.push(session);
  return list;
}

/** The particle layer and the grid it is configured for (`particlesview.ts`). */
const windState: WindState = { layer: null, layerAdded: false, gridSource: null };
/** The radar volume's layer, tools and overlay (`volumeview.ts`). */
const volumeState: VolumeState = {
  layer: null,
  layerAdded: false,
  focus: null,
  section: null,
  tool: null,
  overlay: { session: null, wantedKeys: new Set(), shownKeys: [] },
};
page.requestedCaseId = parseCaseFromLocation(window.location.pathname, window.location.search);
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
/** The embed API (`embed.ts`), installed once the map has loaded. */
let embedHub: EmbedHub | null = null;

/** The data card's download readout (`preloadcard.ts`). */
const { resetPreloadCard, buildPreloadSegments, updateDownloadProgress } = createPreloadCard({
  dataCard,
  dataCardIndex,
  preloadBytes,
  preloadFormat,
  preloadFrames,
  preloadPercent,
  preloadSegments,
  preloadState,
});

/** The rung of a bundle the view would open now in a role: the view's
 * pixels say which tier it could show, the cell budget which tier a frame
 * can afford. Given the rung a session already holds (`shown`, null for the
 * full grid), it is weighed with the dead band a retier keeps. */
function pickSessionTier(
  variableId: ForecastBundleId,
  descriptor: ForecastManifest["bundles"][number],
  run: ForecastManifest,
  role: SessionRole,
  shown?: VariantDescriptor | null,
): VariantDescriptor | null {
  const viewBox = viewportBounds();
  let budget = volumeBudget(
    variableId,
    bundleVariantBudget(descriptor, run.bundles, viewBox),
    viewBox,
    volumeState.focus,
  );
  if (role === "primary") budget = mosaicBudget(variableId, budget, page.mosaic?.members ?? null, viewBox);
  const preference =
    role === "overlay"
      ? overlayResolutionPreference(resolutionPreference, budget?.fullGrid)
      : primaryResolutionPreference(variableId);
  const span = bundleLongitudeSpan(descriptor);
  return shown === undefined
    ? pickBundleVariant(descriptor.variants, neededGridWidth(), slowConnection(), preference, span, budget)
    : settleBundleVariant(shown, descriptor.variants, neededGridWidth(), slowConnection(), preference, span, budget);
}

/** Every decode session the page holds and how one is opened (`sessions.ts`). */
const sessionRegistry = createSessionRegistry({
  page,
  get caseOpen() {
    return page.activeCase !== null;
  },
  dataBackend,
  pickTier: pickSessionTier,
  zarrPayloadBudgetBytes,
  showError,
  status: (line, key, params) => say(line === "preload" ? preloadState : loadStatus, key, params),
  downloadProgress: updateDownloadProgress,
  initializeChannel,
  bindChannel,
});

const planeCache = createPlaneCache({
  page,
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
  page,
  slotSessions,
  totalFrames,
  planeCache,
  planeArrived,
  cacheChanged: updateCacheReadout,
  frameLanded,
});
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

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
const pinHint = createPinHint(required<HTMLElement>("pin-hint"), linkedPoint !== null, say);
const linkedTime = parseTimeFromSearch(window.location.search);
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
page.selectedVariableId = compositionPrimary(viewComposition(), DEFAULT_VARIABLE);
/** The view's two slots, as the overlay and session code reads them. */
function viewComposition(): ViewComposition {
  return { fill: view.field, lines: view.lines };
}

function setComposition(next: ViewComposition): void {
  view.field = next.fill;
  view.lines = next.lines;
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

/** Retitle the timeline and station panel for the kind of dataset on screen,
 * in the page's language; the readout under the title (`F036`) is a code and
 * stays as it is. A nowcast is still read by its clock, but its frames are
 * valid times, not observation times. */
function applyDatasetWording(): void {
  if (showingYearlyRecord()) {
    leadLabel.textContent = t("recordYear");
    runTimeLabel.textContent = t("recordSpan");
    // The line beside the readout counts the frame; the year is the readout.
    validTimeLabel.textContent = t("recordFrame");
    slider.setAttribute("aria-label", t("recordYear"));
    placeNowMark();
    forecastDays.setAttribute("aria-label", t("recordDecadesAria"));
    return;
  }
  if (showingDailyRecord()) {
    leadLabel.textContent = t("leadDate");
    runTimeLabel.textContent = t("recordSpan");
    validTimeLabel.textContent = t("validTimeLabel");
    slider.setAttribute("aria-label", t("validTimeLabel"));
    placeNowMark();
    forecastDays.setAttribute("aria-label", t("observationDaysAria"));
    return;
  }
  if (showingCaseForecast()) {
    leadLabel.textContent = t("validTimeLabel");
    runTimeLabel.textContent = t("runCycle");
    validTimeLabel.textContent = t("validTimeLabel");
    slider.setAttribute("aria-label", t("validTimeLabel"));
    placeNowMark();
    forecastDays.setAttribute("aria-label", t("forecastDaysAria"));
    return;
  }
  const observations = showingObservations();
  const nowcast = showingNowcast();
  leadLabel.textContent = t(nowcast ? "leadNowcast" : observations ? "leadObserved" : "forecastHourAria");
  runTimeLabel.textContent = t(nowcast ? "latestNowcast" : observations ? "latestObservation" : "runCycle");
  validTimeLabel.textContent = t(observations && !nowcast ? "observationTimeLabel" : "validTimeLabel");
  slider.setAttribute(
    "aria-label",
    t(nowcast ? "validTimeLabel" : observations ? "observationTimeLabel" : "forecastHourAria"),
  );
  placeNowMark();
  forecastDays.setAttribute("aria-label", t(observations ? "observationDaysAria" : "forecastDaysAria"));
}

/** The embed API's reads: the timeline pointer's valid time (the frame
 * asked for, which may lead the screen by a frame while it decodes), and
 * the dataset on screen. Null until the shell is ready and a dataset is
 * loaded: before that `metadata` is absent, and during a model switch
 * `selectedModelId` already names the next model while `metadata` is still
 * the last one's. */
function embedTime(): number | null {
  if (!page.ready || !page.metadata) return null;
  return frameValidTime(Number(slider.value));
}

function embedSeek(validTime: number): number | null {
  if (!page.ready || !page.metadata) return null;
  stopPlayback();
  page.generation += 1;
  // Nearest frame on the axis, so a time outside it lands on the first or last.
  const index = nearestFrameIndexForValidTime(validTime);
  return trySelectFrame(index) ? frameValidTime(index) : null;
}

/** Switch to another case of the catalog in place: the open path a link
 * takes, with the playhead resumed where the page asked — the poll's
 * resume, so the camera, the layer and the rest of the view stay. */
function embedOpenCase(id: string, options: EmbedOpenCase): boolean {
  if (page.activeCase === null) return false;
  page.requestedCaseId = id;
  page.resume = {
    validTime: options.time ?? Number.NEGATIVE_INFINITY,
    atEnd: false,
    playing: options.play !== false,
    hold: true,
  };
  void initialize();
  return true;
}

function embedSource(): EmbedSource | null {
  const session = page.activeSession;
  if (!page.ready || !page.metadata || !session) return null;
  return {
    model: page.activeCase ? page.activeCase.modelId : page.selectedModelId,
    run: page.currentRun,
    runTime: page.metadata.runTime,
    variable: session.id,
    caseId: page.activeCase?.id ?? null,
    manifestCrc32: page.activeCase ? null : page.currentManifestCrc,
  };
}

/** The pin's time line: the playhead's stamp, and on a mosaic the
 * spacecraft the reading comes from. */
function probeStampLine(index: number, member: VariableSession | null): string {
  const line = frameStampLine(index);
  if (!member || !page.mosaic) return line;
  const owner = page.mosaic.members.find((item) => item.slot?.session === member);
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

function cachedFrameCount(): number {
  if (!page.activeVariable || !page.activeSession) return 0;
  const prefix = `${probeKey(page.activeSession, page.activeVariable)}:`;
  let cached = 0;
  for (const key of planeCache.frames.keys()) {
    if (key.startsWith(prefix)) cached += 1;
  }
  return cached;
}

function updateCacheReadout(): void {
  if (!page.activeVariable) return;
  preloadFrames.value = `${cachedFrameCount()} / ${frameCount()}`;
  updateStatsReadout();
}

const statsControl = createStats({
  page,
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
  overlaySlots,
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
const {
  updateStatsReadout,
  showContextMenu,
  hideContextMenu,
  setStatsVisible,
  statsVisible,
  copyDebugInfo,
  STATS_VISIBLE_KEY,
} = statsControl;

/** The transport and its animation-frame loop (`playbackloop.ts`). */
const playbackLoop = createPlaybackLoop({
  page,
  slider,
  playButton,
  playLabel,
  speedLabel,
  blendFrames,
  frameCount,
  frameHoldMs,
  hideError,
  syncShadowTime,
  trySelectFrame,
  imageryMode: () => imageryMode(),
  refreshLabels: () => refreshLabels(),
  refreshThicknessLabels: () => thicknessLabels.refresh(),
  loopExporting: () => exportSheetControl.loopExport !== null,
});
const { updateTransport, restartCadence, setPlaybackFps, stopPlayback, startPlayback } = playbackLoop;

const probePanelControl = createProbePanel({
  page,
  runs,
  accumulationOn,
  frameLeads,
  map,
  slider,
  timelinePanel,
  sessionOffsetForLead,
  memberOffsetForFrame,
  slotSessions,
  residentSession: sessionRegistry.resident,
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
  showingYearlyRecord,
  frameOffset,
  frameLeadSeconds,
  frameValidTime,
  probeStampLine,
  probeKey,
  probeVariables,
  stopPlayback,
  modelDomain,
  trySelectFrame,
  segmentLabel: (segment) => segmentLabel(segment),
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
  probeSession: () => probeSession(),
  compared: () => {
    const compared = swipe.probeTarget();
    return compared
      ? { ...compared, offsetForFrame: (index: number) => swipeOffsetForFrame(compared.session, index) }
      : null;
  },
  memberProbeOffsets: (session) => memberProbeOffsets(session),
  // The frame asked for, which the slider holds while its plane decodes.
  onReading: () => {
    if (page.metadata) updateFrameNames(Number(slider.value));
  },
  onShown: (shown) => crossSection.probeShown(shown),
  syncUrl,
  workbench: workbenchAddress,
});
const {
  scheduleProbeRender,
  handleProbeSeries,
  resolveProbeAlerts,
  setProbe,
  soundingSection,
  seedProbeFromCache,
  requestAllProbeSeries,
  ensureProbeSessions,
  terrainColumnLevels,
  requestProbeSeries,
  probeSeriesRequests,
  probeCorners,
  probePanel,
  renderProbe,
  closeProbe,
  syncCompareLink,
} = probePanelControl;

/** Pin a point the reader asked for, which is what the hint was for; a
 * place off the model's own ground pins nothing. */
function pinByHand(longitude: number, latitude: number): void {
  setProbe(longitude, latitude);
  if (!probePanel.root.hidden) pinHint.pinned();
}

/** The hint stands while a click on the map would pin a point: not before
 * the run is open, and not in a case, which has its own captions there. */
function syncPinHint(): void {
  pinHint.sync(page.ready && page.activeCase === null && !imageryMode() && !measureTool?.armed);
}

/** The workbench with a place of this run, or null where it has none: it reads
 * a run's own column store, on the site's own pages, and no case. */
function workbenchAddress(place: Omit<WorkbenchPlace, "time">): string | null {
  if (
    !page.manifest?.columns ||
    dataBackend !== "zarr" ||
    !LANGUAGE_PATHS ||
    page.activeCase !== null ||
    page.requestedCaseId !== null
  )
    return null;
  return workbenchUrl(page.selectedModelId, {
    ...place,
    time: page.metadata && page.activeFrameIndex !== null ? frameValidTime(page.activeFrameIndex) : null,
  });
}

/** The vertical cross-section along a line of the map. */
const crossSection = createCrossSectionShell({
  map,
  view,
  sourceDeps: sessionRegistry.section,
  dataBackend,
  capsule: timelinePanel,
  get manifest() {
    return page.manifest;
  },
  get modelLabel() {
    return FORECAST_MODELS[page.selectedModelId].label;
  },
  get inCase() {
    return page.activeCase !== null || page.requestedCaseId !== null;
  },
  playhead: () => (page.metadata && page.activeFrameIndex !== null ? frameValidTime(page.activeFrameIndex) : null),
  closeProbe,
  workbench: workbenchAddress,
  syncUrl,
  onTool: () => syncVolumeTools(),
});

/** The radar volume's layer, overlay and tools (`volumeview.ts`). */
const volumeView = createVolumeView({
  page,
  runs,
  view,
  map,
  slider,
  volumeTile,
  volumeState,
  viewControl,
  crossSection,
  decodeQueue,
  planeCache,
  sessionRegistry,
  get measureTool() {
    return measureTool;
  },
  showError,
  syncUrl,
  trySelectFrame,
  refreshViewportTiles,
  scheduleRetier,
  volumeGridOf,
  frameLeadSeconds,
  syncRailDensity: () => syncRailDensity(),
});
const {
  pressDragTool,
  clearVolumeSelection,
  syncVolumeTools,
  withVolumeLayer,
  applyVolumeOverlay,
  detachVolumeOverlay,
  volumeOverlaySession,
  syncVolumeTile,
  setVolumeShown,
} = volumeView;

/** The wind particles (`particlesview.ts`). */
const particles = createParticles({
  page,
  view,
  map,
  windState,
  reducedMotion,
  get particlesChosen() {
    return particlesChosen;
  },
  set particlesChosen(value) {
    particlesChosen = value;
  },
  get fireWind() {
    return fireWind;
  },
  get composite() {
    return composite;
  },
  caseImageryOn: () => caseImageryOn(),
  syncRail: () => syncRail(),
  trySelectFireWind: (index) => trySelectFireWind(index),
  trySelectComposite: (index) => trySelectComposite(index),
  showError,
  syncUrl,
  refreshViewportTiles,
  trySelectFrame,
  modelDomain,
});
const { particleInk, refreshParticleInk, flowInk, setParticlesEnabled, ensureWindLayer, ensureWindGrid } = particles;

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
  markDataSettled();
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
  if (page.activeSession === session) refreshDataCard(session);
}

const printDeps: PrintSheetDeps = {
  map,
  credit: sourceCredit,
  pause: stopPlayback,
  frameStamp: () =>
    showingYearlyRecord() && page.metadata && !imageryMode()
      ? `${t("recordYear")} ${formatLead(page.activeFrameIndex ?? Number(slider.value))}`
      : null,
};
printMapSheet(printDeps);

const exportSheetControl = createExportSheet({
  page,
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
    return windState.layer;
  },
  formatDate,
  frameCount,
  isStaticAxis,
  frameHoldMs,
  showingObservations,
  showingDailyRecord,
  showingYearlyRecord,
  formatUtcDay,
  frameValidTime,
  formatLead,
  stopPlayback,
  blendFrames,
  traceExportLabels,
  startPlayback,
  trySelectFrame,
  compareSides: () => swipe.exportSides(),
});
const { setLoopExportEnabled, attachExportSheet } = exportSheetControl;

/** The contour labels for one exported picture, traced where the lines are
 * drawn `weight` of the way from frame `index` toward the next, and the
 * thickness labels for the frame; resolves once both are on the map. */
function traceExportLabels(index: number, weight: number): Promise<void> {
  const next = index + 1 < frameCount() ? index + 1 : index;
  const pair = frameSelection.linesFrames(index, next);
  const lines = pair ? contourLabelsControl.traceLabelsNow(pair.frame, pair.next, weight) : Promise.resolve();
  return Promise.all([lines, compareLabels.traceShownNow(), thicknessLabels.settled()]).then(() => undefined);
}

/** Set the primary field, the overlays and the volume `weight` of the way
 * from frame `index` toward `next`; whether the primary's pair was there to
 * blend. The loop exports sample the sweep through this too. */
function blendFrames(index: number, next: number, weight: number): boolean {
  // The reaches and a case's fire marks sweep on the same clock, by valid
  // time on their own axes: a detection appears at its acquisition time.
  if (page.metadata && (overlaysControl.riverCase || marksControl.fireLayers)) {
    const from = frameValidTime(index);
    const at = from + (frameValidTime(next) - from) * weight;
    overlaysControl.riverCase?.setTime(at);
    if (marksControl.fireLayers?.sweep(at)) {
      fireWind.time = at;
      syncFireWindArrow();
    }
  }
  return frameSelection.blendFrames(index, next, weight);
}

/** The frame as the track's tooltip and the slider's accessible value name
 * it, with the pinned point's reading after the time where it has one.
 * Called with the readout, and again when the pin's readings change. */
function updateFrameNames(index: number): void {
  const lead = formatLead(index);
  const valid = frameValidTime(index);
  const reading = imageryMode() ? null : probePanelControl.readingAt(index);
  const named = showingRecord()
    ? lead
    : showingObservations()
      ? formatDate(valid)
      : showingCaseForecast() && !imageryMode()
        ? `${formatDate(valid)}, ${lead}`
        : `${lead}, ${formatDate(valid)}`;
  slider.setAttribute("aria-valuetext", reading === null ? named : `${named}, ${reading}`);
  const stamp = frameStampLine(index);
  const line = reading === null ? stamp : `${stamp} · ${reading}`;
  frameTooltip.value = line;
  // The stylesheet keeps the tooltip on the track by its length.
  frameTooltip.style.setProperty("--tooltip-characters", String(line.length));
}

function updateFrameReadout(index: number): void {
  const lead = formatLead(index);
  const valid = frameValidTime(index);
  const caseForecast = showingCaseForecast() && !imageryMode();
  slider.value = String(index);
  updateFrameNames(index);
  // A case's forecast reads by its valid time, as an observation window
  // does; the lead stays in the tooltip and the accessible value.
  forecastLead.value = caseForecast ? formatClockStamp(valid, displayZone) : lead;
  // A day's picture is a UTC day, not an instant in the display zone; a
  // record's day or year is named by the readout, and the line beside it
  // counts it: the day of its year, the year's place in the record.
  validTime.textContent = imageryMode()
    ? `${formatGibsDay(index)} UTC`
    : showingYearlyRecord()
      ? `${index + 1} / ${frameCount()}`
      : showingDailyRecord()
        ? `UTC · DAY ${dayOfYear(valid)}`
        : formatDate(valid);
  // A year of a record has no instant; `datetime` takes a year as it is.
  validTime.dateTime = showingYearlyRecord() ? lead : new Date(valid).toISOString();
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

/** A slot's layer configured for its session's grid (`frameselection.ts`). */
function ensureSlotGrid(slot: RasterSlot, session: VariableSession): void {
  frameSelection.ensureSlotGrid(slot, session);
}

/** The footprint a bundle is clipped to: a regional model's own on its map
 * projection, where this bundle's regular grid extends past it (domain.ts);
 * null for every other, a native grid included. A case pins its own model, so
 * this follows whichever is selected. */
function modelDomain(metadata: BundleMetadata): LambertDomain | null {
  return clipDomain(geoGrid(metadata), FORECAST_MODELS[page.selectedModelId].domain);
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
    return volumeState.focus && session === page.activeSession
      ? viewportTileRects(session.metadata, session.tiles, volumeState.focus, 0)
      : null;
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
      if (session === page.activeSession) refreshDataCard(session);
    }
  }
  if (!changed) return;
  updateStatsReadout();
  const target = page.requestedFrameIndex ?? page.activeFrameIndex;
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

/** End a session the view no longer holds: its worker, its planes in the
 * cache, and every entry keyed by it. Its buffers are not recycled — the
 * worker they belong to is gone. */
function disposeSession(session: VariableSession): void {
  sessionRegistry.release(session);
  planeCache.dropSession(session);
  decodeQueue.dropSession(session);
  frameSelection.forgetPacked();
  updateCacheReadout();
}

// The primary switch's entry points, hoisted so the controllers and the
// listeners built before it can hold them; each is called only at run
// time, after `primarySwitch` exists.

/** Weigh the primary's tier again once the camera has rested. */
function scheduleRetier(): void {
  primarySwitch.scheduleRetier();
}

function activateVariable(variableId: ForecastBundleId): Promise<void> {
  return primarySwitch.activateVariable(variableId);
}

function initialize(options?: { frame?: boolean }): Promise<void> {
  return primarySwitch.initialize(options);
}

// The frame selection's entry points, hoisted so the controllers built
// before it (and the deps objects that name them) can hold them; each is
// called only at run time, after `frameSelection` exists.

function cachedFrame(key: string, session: VariableSession): DecodedFrame | undefined {
  return frameSelection.cachedFrame(key, session);
}

function trySelectFrame(index: number): boolean {
  return frameSelection.trySelectFrame(index);
}

function frameShown(index: number): void {
  frameSelection.frameShown(index);
}

function frameMissing(index: number): void {
  frameSelection.frameMissing(index);
}

function trySelectOverlayFrame(slot: RasterSlot, index: number): void {
  frameSelection.trySelectOverlayFrame(slot, index);
}

function requestOverlayDecode(slot: RasterSlot, index: number): void {
  frameSelection.requestOverlayDecode(slot, index);
}

function displayedKeys(): Set<string> {
  return frameSelection.displayedKeys();
}

/** A landed plane's readers that keep a copy or a cell of it, before
 * eviction can recycle it back into the worker. */
function planeArrived(
  session: VariableSession,
  variable: BundleVariable,
  plane: Uint8Array,
  message: DecodedFrameMessage,
): void {
  if (reliefControl.relief?.session === session && !message.tiles) acceptReliefPlane(session, plane);
  acceptColumnPlane(session, message.frameOffset, plane);
  // The probe reads its cell here: one byte is kept, never the plane.
  if (probePanelControl.probe?.sample(session.metadata, probeKey(session, variable), message.frameOffset, plane)) {
    scheduleProbeRender();
  }
}

/** What a landed plane puts on screen (`frameselection.ts`). */
function frameLanded(key: string, frameOffset: number, wanted: boolean): void {
  frameSelection.frameLanded(key, frameOffset, wanted);
}

/** The track: ticks, the strip under them, the now mark and the range band
 * (`timelineview.ts`). */
const timelineView = createTimelineView({
  page,
  slider,
  tickMarks,
  trackNow,
  trackRange,
  forecastDays,
  FRAME_COUNT,
  accumulationOn,
  setAccumulation,
  formatDayMark,
  frameAxis,
  frameCount,
  frameLeadSeconds,
  frameValidTime,
  frameYears,
  nearestFrameIndex,
  showingNowcast,
});
const {
  updateTicks,
  buildTimeline,
  placeNowMark,
  startRangeDrag,
  extendRangeDrag,
  endRangeDrag,
  syncRangeCursor,
  cancelRangeDrag,
  syncRangeBand,
  buildPlaceholderTicks,
  segmentLabel,
  updateForecastDay,
} = timelineView;

/** The level row (`levelrow.ts`): the composition's surfaces, statistics,
 * the setup's flow, the thickness switch and the precipitation's totals. */
const levelRowControl = createLevelRow({
  page,
  view,
  levelRow,
  get lastField() {
    return lastField;
  },
  set lastField(value) {
    lastField = value;
  },
  get radarLevelGroup() {
    return overlaysControl.radarLevelGroup;
  },
  renderTcLevelGroup: () => renderTcLevelGroup(),
  fireField: () => fireField(),
  setupOn: () => setupOn(),
  setupFlow: () => setupFlow(),
  setupFlows: (run) => setupFlows(run),
  thicknessPublished: (run) => thicknessPublished(run),
  setThicknessShown,
  setSetupFlow,
  activateComposition,
  preferredPressureVariable,
  accumulationOn,
  offeredWindows,
  setAccumulation,
  defaultRange,
  frameCount,
  showingObservations,
});
const { renderLevelRow, restoreField } = levelRowControl;

/** The field sheet's rows (`fieldsheet.ts`). */
const fieldSheetView = createFieldSheet({
  page,
  view,
  fieldList,
  setupTile,
  closeSheet: () => fieldSheetControl.close(),
  get variableButtonsDisabled() {
    return loadStatusControl.variableButtonsDisabled;
  },
  get FIRE_RAIL_CORE() {
    return FIRE_RAIL_CORE;
  },
  fireField: () => fireField(),
  fireInputsPublished: (run, id) => fireInputsPublished(run, id),
  setupOn: () => setupOn(),
  setupPublished: (run) => setupPublished(run),
  activateComposition,
  derivedButtons,
  fieldTiles,
  fieldTileCurrent: (button) => fieldTileCurrent(button),
  fieldTileShipped: (button, run) => fieldTileShipped(button, run),
  openSetup,
  preferredFamilyMember,
  railTileStandsFor: (id) => railTileStandsFor(id),
  unknownRailIcon: () => unknownRailIcon(),
});
const { fieldSheetRows, renderFieldSheet } = fieldSheetView;

/** The rail (`railview.ts`). */
const railView = createRail({
  page,
  view,
  variableRail,
  fieldSection,
  fieldMore,
  setupTile,
  particlesToggle,
  radarTile,
  soundingTile,
  airportTile,
  synopTile,
  fireTile,
  aqTile,
  alertsTile,
  closeFieldSheet: () => fieldSheetControl.close(),
  get variableButtonsDisabled() {
    return loadStatusControl.variableButtonsDisabled;
  },
  fireField: () => fireField(),
  fireTileShown: (run, id) => fireTileShown(run, id),
  isFireDerivedId: (id): id is DerivedFireId => isFireDerivedId(id),
  setupOn: () => setupOn(),
  setupPublished: (run) => setupPublished(run),
  fieldSheetRows: (run) => fieldSheetRows(run),
  renderFieldSheet: (rows) => renderFieldSheet(rows),
  activateComposition,
  caseImageryOn: () => caseImageryOn(),
  derivedButtons,
  fieldTiles,
  imageryMode: () => imageryMode(),
  syncVolumeTile,
  variableButtons,
});
const {
  railTileStandsFor,
  unknownRailIcon,
  fieldTileShipped,
  fieldTileCurrent,
  syncFieldTiles,
  syncRailDensity,
  syncRail,
  syncRailFade,
} = railView;

/** The NASA GIBS imagery (`gibsview.ts`). */
const gibsView = createGibsView({
  page,
  view,
  map,
  slots,
  levelRow,
  imageryTiles,
  fieldMore,
  variableCode,
  variableTitle,
  syncRail,
  syncUrl,
  refreshParticleInk,
  derivedButtons,
  variableButtons,
  frameValidTime,
  renderTcLevelGroup: () => renderTcLevelGroup(),
  stationTime: () => stationTime(),
  syncFillSuppressed: () => syncFillSuppressed(),
});
const {
  imageryMode,
  caseImageryOn,
  setCaseImagery,
  formatGibsDay,
  syncImageryRail,
  renderImageryLevelRow,
  applyImageryTitle,
  syncGibs,
} = gibsView;

/** Open the NASA GIBS dataset: a day axis standing in for a bundle's time
 * block, so the timeline, the transport and the marks read it as they read
 * any observation window, and the picture of the playhead's day. */
function openImagery(): void {
  const days = gibsDays(Date.now(), GIBS_DAY_COUNT);
  page.metadata = {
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
  if (!playbackLoop.fpsChosen) setPlaybackFps(defaultFpsForLoop(loopUnits()), false);
  slider.max = String(days.count - 1);
  trackStart.textContent = formatGibsDay(0).slice(5);
  trackHorizon.textContent = formatGibsDay(days.count - 1).slice(5);
  page.activeFrameIndex = null;
  page.requestedFrameIndex = null;
  buildTimeline();
  syncImageryRail();
  renderImageryLevelRow();
  applyImageryTitle();
  page.ready = true;
  // Yesterday's picture is whole; today's fills in as the orbiters pass.
  trySelectFrame(Math.max(0, days.count - 2));
  markDataSettled();
  markReady(days.count);
  setTransportEnabled(true);
  setVariableButtonsDisabled(false);
  syncRailDensity();
  syncUrl();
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
  if (page.metadata) buildTimeline();
}).observe(forecastDays);
if (variableRail) new ResizeObserver(syncRailDensity).observe(variableRail);

/** The headline and legend (`legendview.ts`). */
const legendView = createLegendView({
  page,
  view,
  legend,
  legendBar,
  legendKey,
  legendLabels,
  legendUnit,
  variableCode,
  variableTitle,
  dataCardTitle,
  modelEyebrow,
  modelRows,
  particlesToggle,
  lastFamilyMember,
  get lastField() {
    return lastField;
  },
  set lastField(value) {
    lastField = value;
  },
  get lastRadarReadout() {
    return overlaysControl.lastRadarReadout;
  },
  get fireWind() {
    return fireWind;
  },
  get FIRE_FIELD_CODE() {
    return FIRE_FIELD_CODE;
  },
  get FIRE_FIELD_TITLE() {
    return FIRE_FIELD_TITLE;
  },
  fireField: () => fireField(),
  setupOn: () => setupOn(),
  compositeFlowPublished: () => compositeFlowPublished(),
  syncDerivedLegend: () => syncDerivedLegend(),
  renderRadarLegend: (product, force) => renderRadarLegend(product, force),
  applyRadarTitle: (readout) => applyRadarTitle(readout),
  accumulationOn,
  applyBasemapTheme,
  applyPrecipPhase,
  endCaseOpening,
  frameCount,
  frameLeadSeconds,
  liveDescription,
  renderLevelRow,
  showingObservations,
  syncFieldTiles,
  syncRail,
  syncRailDensity,
  syncVolumeTile,
  viewPathname,
});
const { renderLegendKey, updateModelPresentation, updateVariablePresentation } = legendView;

/** A showcase case's banner, markers and camera (`caseview.ts`). */
const caseView = createCaseView({
  page,
  view,
  map,
  legend,
  caseBanner,
  caseTitle,
  caseSummary,
  caseRegion,
  caseFacts,
  caseCaption,
  caseMarkerList,
  casePartList,
  caseRiverPanel,
  caseToggle,
  phoneLayout,
  MAX_ZOOM,
  urlNamesTerrain,
  volumeRequested: requestedView.volumeRequested,
  get radarFeed() {
    return overlaysControl.radarFeed;
  },
  get riverCase() {
    return overlaysControl.riverCase;
  },
  get RADAR_REACH_KM() {
    return RADAR_REACH_KM;
  },
  stationTime: () => stationTime(),
  closeStationCard: () => closeStationCard(),
  closeTcCard: () => closeTcCard(),
  adoptStationCard: (card) => adoptStationCard(card),
  formatDate,
  setCaseSummaryOpen,
});
const { applyCaseCamera, applyCaseVolume, frameModelRegion, updateCasePresentation, syncCaseCaption, showMarkerCard } =
  caseView;

/** The path the page is on within its language: a case's, or the live
 * dataset's (`syncUrl` puts the language's prefix before it). */
function viewPathname(): string {
  // The case asked for holds the path until its catalog entry is open, so
  // nothing written meanwhile drops it.
  // A build with no case pages keeps a case on `/` (`?case=`, `syncUrl`).
  const caseId = page.activeCase?.id ?? page.requestedCaseId;
  if (caseId !== null) return LANGUAGE_PATHS ? casePathname(caseId) : "/";
  return livePathname(page.selectedModelId, window.location.pathname);
}

/** A live view's description: its dataset's own on the dataset's page —
 * the one the build wrote into that page's static head (`modelpage.ts`) —
 * and the site's on the home, both in the page's language. */
function liveDescription(): string {
  return viewPathname() === "/"
    ? t("metaDescription")
    : modelPageHead(page.selectedModelId, undefined, locale).description;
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
      caseId: page.activeCase?.id ?? null,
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
  if (!page.activeCase) withScene = searchForLiveModel(withScene, page.selectedModelId);
  // A pinned cycle is the live view's alone; a case pins its own.
  withScene = searchWithRun(withScene, page.activeCase || page.requestedCaseId !== null ? null : page.requestedRun);
  withScene = searchWithCompare(withScene, page.activeCase || page.requestedCaseId !== null ? null : swipe.target());
  const caseId = page.activeCase?.id ?? page.requestedCaseId;
  if (caseId !== null && !LANGUAGE_PATHS) {
    const params = new URLSearchParams(withScene);
    params.set("case", caseId);
    withScene = `?${params.toString()}`;
  }
  const pathname = LANGUAGE_PATHS ? localizedPath(locale, viewPathname()) : viewPathname();
  if (pathname === window.location.pathname && withScene === window.location.search) return;
  window.history.replaceState(null, "", `${pathname}${withScene}${window.location.hash}`);
}

/** Open a channel and wait for its `ready` (`channelHandshake`). Only the
 * messages of that handshake are routed here — a decoded plane cannot arrive
 * before the session it belongs to exists, because nothing has asked for one
 * yet. */
function initializeChannel(
  channel: DecodeChannel,
  initMessage: unknown,
  transfer: Transferable[],
  run: Scope<RunEnd>,
  signal: AbortSignal,
): Promise<{ worker: DecodeChannel; metadata: BundleMetadata; tiles: TileGeometry | null }> {
  return channelHandshake(channel, initMessage, transfer, {
    current: () => run.live,
    stream: handleStreamMessage,
    settle: (requestId) => decodeQueue.settle(requestId),
    signal,
  });
}

/** Route a session's channel to the session itself.
 *
 * Every message a decoder sends names a variable by its `numericId`, which is
 * a *file-local* handle: the encoder numbers a bundle's variables 1..n, so
 * the temperature fill and the pressure lines on top of it both answer about
 * "variable 1". There is no global map from that number to a session, and
 * there must not be — the binding is the closure, one handler per channel. */
function bindChannel(session: VariableSession, run: Scope<RunEnd>): void {
  session.worker.onmessage = (event: MessageEvent) => {
    const message = event.data as Record<string, unknown>;
    if (!run.live) return;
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

const contourLabelsControl = createContourLabels({
  page,
  map,
  slots,
  modelDomain,
  sessionCoverage,
  cachedFrame,
  contourStyleFor,
  clip: (features) => swipe.clipLabels(features, "left"),
});
const { applyLabelInk, refreshLabels, scheduleLabels, clearLabels } = contourLabelsControl;
/** The slot B's isobars are drawn in, while a swipe is open: its lines over
 * its field, or its field itself where A's field is the lines. */
function compareLabelSlot(): RasterSlot | null {
  return swipe.linesSlot() ?? (slots.lines === primarySlot() ? swipe.slot() : null);
}
/** The isobars' values and centres on the swipe's other side, traced from
 * B's lines as A's are from A's and held to the right of the split. */
const compareLabels = createContourLabels({
  page,
  map,
  slots: {
    get lines() {
      return compareLabelSlot() ?? { session: null, shownKey: null };
    },
  },
  modelDomain,
  sessionCoverage,
  cachedFrame,
  contourStyleFor,
  idSuffix: "-compare",
  overlay: () => swipe.linesSlot() !== null,
  clip: (features) => swipe.clipLabels(features, "right"),
});
const thicknessLabels = createThicknessLabels({
  page,
  map,
  modelDomain,
});

const marksControl = createMarks({
  page,
  runs,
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
  get windLayer() {
    return windState.layer;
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
    return caseView.caseMarkers;
  },
  syncUrl,
  loadVariable: sessionRegistry.load,
  // The overlays are created after the marks; resolve at the call.
  loadLiveRadar: () => loadLiveRadar(),
  get caseFireLoaded() {
    return overlaysControl.caseFireLoaded;
  },
  // The overlays are created after the marks; resolve at the call.
  syncRadarTime: () => syncRadarTime(),
  ensureWindLayer,
});
const {
  fireWind,
  syncFireWindArrow,
  syncTcTime,
  syncStationTime,
  trySelectFireWind,
  renderTcLevelGroup,
  applyTcView,
  applyStationView,
  stationTime,
  closeStationCard,
  closeTcCard,
  adoptStationCard,
  acceptFireWindSeries,
  toggleStationProduct,
  applyFireWind,
  resetFireWind,
  renderTcSheet,
  tcPointAt,
  showTcCard,
  stationPointAt,
  showStationCard,
  firePointAt,
  openFire,
  showAlertsCard,
  alertsCardShows,
  loadTc,
  loadStations,
} = marksControl;

/** Whether the link named imagery: a case's own picture then does not
 * override it. */
const requestedImageryFromUrl = new URLSearchParams(window.location.search).has("gibs");

const overlaysControl = createOverlays({
  page,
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
  slots,
  drawableSession: sessionRegistry.drawable,
  view,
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
  applyStationView,
  stationTime,
  get fireField() {
    return fireField;
  },
});
const {
  syncFillSuppressed,
  stampField,
  renderRadarLegend,
  applyRadarTitle,
  RADAR_REACH_KM,
  loadLiveRadar,
  syncRadarTime,
  applyRadarView,
  syncRiverRamp,
  loadCaseRadar,
  loadCaseFire,
  loadCaseRiver,
  loadCaseContext,
  radarSiteAt,
  selectRadarSite,
} = overlaysControl;

radarTile.addEventListener("click", () => {
  const on = !view.marks.radar.on;
  // Turned on in a case, the tile opens the case's own site; elsewhere it
  // shows the sites, and a click on one opens it.
  const site = on ? (view.marks.radar.site ?? page.activeCase?.radar?.defaultSite ?? null) : view.marks.radar.site;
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
  if (page.layersAdded) return;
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
  page.layersAdded = true;
  // Member slots made before the layers were: under the relief, like every
  // one made after.
  for (const member of page.mosaic?.members ?? []) {
    if (member.slot && !map.getLayer(member.slot.layer.id)) map.addLayer(member.slot.layer, FIELD_ANCHOR_LAYER);
  }
  const compared = swipe.pendingSlot();
  if (compared && !map.getLayer(compared.layer.id)) map.addLayer(compared.layer, FIELD_ANCHOR_LAYER);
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
  if (session.id === page.activeCase?.river?.color) syncRiverRamp();
  const { layer } = slot;
  if (session.volume) {
    // The volume layer draws it; the plane layer would show one level flat.
    layer.setCompositeField(null);
    layer.setVectorField(null);
    layer.setContours(null);
    layer.setPalette(buildPalette(session.variable, session.identity));
    layer.setVisible(false);
    const levels = session.volume;
    withVolumeLayer((volumeView, late) => {
      if (late && slot.session !== session) return;
      const volumeGrid = volumeGridOf(session);
      if (volumeGrid) {
        volumeView.configure(volumeGrid, levels);
        volumeView.setPalette(buildPalette(session.variable, session.identity));
      }
      if (!late || page.activeSession !== session) return;
      // What the dataset's opening told a layer that was not there yet.
      volumeView.setVisible(true);
      volumeView.setSection(volumeState.section);
      const index = page.requestedFrameIndex ?? page.activeFrameIndex;
      if (index !== null) trySelectFrame(index);
    });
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
    if (!overlay) totalsState.palette = false;
    layer.setContours(
      contourStyleFor(
        session.variable,
        session.identity,
        overlay,
        gridMapFor(geoGrid(session.metadata)).nominalStepDegrees(),
      ),
    );
    layer.setFloorNoData(floorIsNoData(session.chartId));
    layer.setSampling(samplingFor(session.chartId, session.variable.id));
    // An overlay shows nothing until its first plane lands: the slot may
    // still hold another surface's plane, and lines of the wrong level over
    // the field would be worse than none.
    layer.setVisible(!overlay);
  }
}

/** Fast channel change: paint the variable's tiny first-frame poster
 * (half-resolution f000 plane) while the real stream loads. Best-effort —
 * any failure just means the map stays as it was until real data arrives. */
async function showPoster(variableId: ForecastBundleId, run: Scope<RunEnd>): Promise<void> {
  if (!page.manifest || !isPosterSupported()) return;
  const descriptor = page.manifest.bundles.find((bundle) => bundle.variable === variableId)?.poster;
  if (!descriptor) return;
  try {
    const plane = await fetchPoster(artifactUrl(descriptor.path, descriptor.crc32, page.manifestUrl), descriptor);
    if (!run.live || page.selectedVariableId !== variableId) return;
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
    target.setContours(
      contourStyleFor(variable, undefined, false, gridMapFor(geoGrid(posterMetadata)).nominalStepDegrees()),
    );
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
  const previous = page.metadata?.time ?? null;
  const previousLead = previous ? frameOffsets(previous).map((offset) => offset * axisUnitSeconds(previous)) : null;
  page.metadata = session.metadata;
  const time = page.metadata.time;
  // An observation window is named by its newest frame, not by where it
  // starts: that is what a viewer of a live feed wants to know. Stamped in
  // UTC like a run cycle.
  if (showingObservations()) stampField(formatStamp(frameValidTime(frameCount() - 1), "UTC"));
  // A record of days is named by the days it spans, and its track's ends by
  // their dates; both before the same-axis return, since the next year of a
  // record is the same axis on another run time. A record of years is named
  // by its first and last year, and so are its track's ends.
  if (showingDailyRecord()) {
    const first = formatUtcDay(frameValidTime(0));
    const last = formatUtcDay(frameValidTime(frameCount() - 1));
    stampField(`${first} – ${last} UTC`);
    trackStart.textContent = first.slice(5);
    trackHorizon.textContent = last.slice(5);
  }
  const years = frameYears();
  if (years && years.length > 0) {
    const first = String(years[0]);
    const last = String(years.at(-1));
    stampField(`${first} – ${last}`);
    trackStart.textContent = first;
    trackHorizon.textContent = last;
  }
  if (previous && sameTimeAxis(previous, time)) {
    return;
  }
  // Short axes play too fast at the default rate; the opening speed follows
  // the loop's real length until the viewer overrides it. A record of years
  // opens at the slowest rate whatever its length (`openingFps`).
  if (!playbackLoop.fpsChosen) setPlaybackFps(openingFps(loopUnits(), showingYearlyRecord()), false);
  const previousIndex = page.activeFrameIndex ?? Number(slider.value);
  const firstLead = frameOffsets(time)[0]! * axisUnitSeconds(time);
  const lead = previousLead ? (previousLead[Math.min(previousIndex, previousLead.length - 1)] ?? firstLead) : firstLead;
  const index = nearestFrameIndex(lead);
  slider.max = String(time.frameCount - 1);
  slider.value = String(index);
  page.activeFrameIndex = null;
  page.requestedFrameIndex = null;
  // Both ends of the track name a lead time, not the clock: the first frame
  // is the analysis on most axes, the first real step on a series that
  // skips it (ECMWF prate, the gust), and the window's start on an
  // observation.
  const offsets = frameOffsets(time);
  if (!showingRecord()) {
    trackStart.textContent = formatTrackEnd(offsets[0]! * axisUnitSeconds(time));
    trackHorizon.textContent = formatTrackEnd(offsets.at(-1)! * axisUnitSeconds(time));
  }
  buildTimeline();
  dataCardIndex.textContent = `${time.frameCount}F`;
  buildPreloadSegments(time.frameCount);
  // A static field's one frame has no transport; a time series restores it.
  setTransportEnabled(!isStaticAxis());
  setLoopExportEnabled(!isStaticAxis());
}

/** An end label of the track: a lead time in whole hours, `+0H` to `+384H`. */
function formatTrackEnd(leadSeconds: number): string {
  return `+${Math.round(leadSeconds / HOUR_SECONDS)}H`;
}

function applyVariable(session: VariableSession): void {
  if (!page.layersAdded) return;
  // Another level's labels, or a filled field's none, replace the last.
  clearLabels();
  page.activeSession = session;
  page.activeVariable = session.variable;
  page.selectedVariableId = session.id;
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
    windState.layer?.setInk(particleInk());
  }
  windState.layer?.setVisible(wind && view.particles);
  volumeState.layer?.setVisible(session.volume !== null);
  if (!session.volume) clearVolumeSelection();
  syncVolumeTools();
  applyOverlays();
  applyVolumeOverlay();
  applyMosaicMembers();
  swipe.apply();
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
  const index = page.activeFrameIndex ?? Number(slider.value);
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
  page,
  runs,
  map,
  get sceneApplied() {
    return sceneApplied;
  },
  sessionOffsetForLead,
  slotFor,
  residentSession: sessionRegistry.resident,
  frameLeadSeconds,
  terrainColumnLevels,
  requestDecode: decodeQueue.request,
  loadVariable: sessionRegistry.load,
});
const { syncLapse, requestColumnFrame, acceptReliefPlane, acceptColumnPlane } = reliefControl;

const mosaicControl = createMosaic({
  page,
  runs,
  map,
  slots,
  slider,
  sessionRegistry,
  showError,
  get probe() {
    return probePanelControl.probe;
  },
  reopenForNewRun: () => reopenAtPlayhead(),
  sendPrefetchWindow: (index) => planeCache.sendPrefetchWindow(index),
  detachSlot: (slot) => detachSlot(slot),
  sameTier,
  disposeSession,
  configureSlotLayer,
  refreshViewportTiles,
  trySelectOverlayFrame,
  requestOverlayDecode,
  requestProbeSeries,
  frameAxis,
  memberOffsetForFrame,
  updateModelPresentation,
});
const {
  mosaicPrimaryId,
  applyMosaicBands,
  resetMosaic,
  applyMosaicMembers,
  probeSession,
  memberProbeOffsets,
  checkMosaicForNewRuns,
} = mosaicControl;

/** The dataset a model's missing fields are read from, the same cycle's, and
 * which of them. sflux publishes no pressure level and no phase; GFS's 0.25°
 * files are the same model. */
const BORROWED_BUNDLES: Partial<
  Record<ForecastModelId, { from: ForecastModelId; wanted: (id: ForecastBundleId) => boolean }>
> = {
  sflux: {
    from: "gfs",
    wanted: (id) => bundleLevel(id) !== null || id === "prmsl" || id === "ptype" || id === "cpofp" || id === "fzlvl",
  },
};

/** The run's manifest with what it reads from another's. A cycle the lender has
 * not published is shown without them: the dataset's own fields are still
 * right, and a pressure chart of another cycle would not be. */
async function withBorrowedBundles(
  model: ForecastModelId,
  own: ForecastManifest,
  run: string,
): Promise<ForecastManifest> {
  const borrowing = BORROWED_BUNDLES[model];
  if (!borrowing) return own;
  try {
    const lender = await fetchRunFromItems(dataBaseUrl(), borrowing.from, run);
    return borrowBundles(own, lender.manifest, lender.manifestUrl, borrowing.wanted);
  } catch (error) {
    console.warn(`${model}: ${borrowing.from}.${run} not read:`, error instanceof Error ? error.message : error);
    return own;
  }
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
  const scope = runs.current();
  sessionRegistry
    .load(wanted, scope, "overlay")
    .then((session) => {
      if (!scope.live || !page.ready) return;
      // The composition may have moved on while this loaded.
      if (view.field === null || view.lines !== wanted) return;
      attachOverlay(slot, session);
    })
    .catch((error: unknown) => {
      if (!scope.live) return;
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
  const index = page.activeFrameIndex ?? page.requestedFrameIndex ?? Number(slider.value);
  planeCache.sendPrefetchWindow(index);
  if (page.activeFrameIndex !== null) trySelectOverlayFrame(slot, page.activeFrameIndex);
  else requestOverlayDecode(slot, index);
}

const derivedControl = createDerived({
  page,
  runs,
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
  slots,
  overlaySlots,
  get windLayer() {
    return windState.layer;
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
const {
  thickness,
  thicknessPublished,
  applyThickness,
  resetThickness,
  trySelectThickness,
  fireField,
  compositeSessions,
  composite,
  isCompositeInput,
  trySelectComposite,
  trySelectFireDerived,
  requestCompositeDecode,
  fireDerived,
  isFireDerivedId,
  fireTileShown,
  fireInputsPublished,
  FIRE_RAIL_CORE,
  syncDerivedLegend,
  FIRE_FIELD_TITLE,
  FIRE_FIELD_CODE,
  compositeFlowPublished,
  applyComposite,
  applyFireDerived,
  setFireField,
  resetComposite,
  resetFireDerived,
  syncDerivedTiles,
  setDerivedShown,
  setupOn,
  setupPublished,
  setupFlows,
  setupFlow,
} = derivedControl;

/** Switch to a composition: load its primary if it is not the one on screen
 * (the existing variable switch), then reconcile the overlays. A slot the
 * run does not ship empties rather than errors. */
async function activateComposition(
  next: ViewComposition,
  {
    fire = null,
    setup,
    thickness: withThickness,
  }: { fire?: DerivedFireId | null; setup?: boolean; thickness?: boolean } = {},
): Promise<void> {
  variableChosen = true;
  if (!page.manifest || !page.layersAdded || page.switching) return;
  // A chart says whether the thickness lines are on it; anything else
  // keeps them as they were, like the lines.
  if (withThickness !== undefined) view.thickness = withThickness;
  const resolved = resolveComposition(next, page.manifest, page.activeCase?.defaultVariable ?? DEFAULT_VARIABLE);
  const primary = compositionPrimary(resolved, DEFAULT_VARIABLE);
  // The setup holds while its field does (a change of lines over it), and
  // a field tile says whether it is wanted.
  const wasSetup = setupOn();
  view.setup = (setup ?? (view.setup && resolved.fill === view.field)) && resolved.fill === SETUP_ANCHOR;
  // The setup is the rate's: a total on screen gives way to it.
  if (view.setup && view.accumulation !== null) {
    if (primary === page.activeSession?.id) setAccumulation(null);
    else view.accumulation = null;
  }
  setComposition(resolved);
  setFireField(fire);
  if (primary !== page.activeSession?.id) {
    await activateVariable(primary);
    return;
  }
  // The same primary, other lines, the setup or the fire field on or off
  // over it: only those change.
  if (setupOn() !== wasSetup) applySetupPalette();
  applyOverlays();
  swipe.apply();
  applyFireDerived();
  applyThickness();
  applyComposite();
  refreshViewportTiles();
  if (page.activeSession) {
    updateVariablePresentation(page.activeSession);
    syncUrl();
    if (page.activeFrameIndex !== null) trySelectFrame(page.activeFrameIndex);
  }
}

/** Repaint the rate in its setup key or its own ramp, after the setup went
 * on or off over it. A total on screen keeps the totals' key. */
function applySetupPalette(): void {
  const session = page.activeSession;
  if (!session || session.chartId !== SETUP_ANCHOR || session.vector || totalsState.palette) return;
  slotFor(session.id).layer.setPalette(scalarPalette(session));
}

/** Everything a run leaves behind when the next opens (the page before the
 * first run included); `hold` keeps the map's picture through the open (a
 * case an embedding page steps on to). One cleanup, in this order. */
runs.onEachEnd(({ hold }) => {
  decodeQueue.reset();
  planeCache.reset();
  frameSelection.forgetPacked();
  probePanelControl.probe?.clear();
  probeSeriesRequests.clear();
  probeCorners.clear();
  scheduleProbeRender();
  sessionRegistry.endRun();
  volumeState.tool?.arm(null);
  crossSection.runEnded();
  page.manifest = null;
  page.manifestUrl = null;
  page.currentRun = null;
  page.currentManifestCrc = null;
  page.metadata = null;
  for (const slot of [slots.fill, slots.lines]) {
    detachSlot(slot, hold);
    slot.gridSource = null;
  }
  resetMosaic();
  swipe.runEnded();
  resetPrecipPhase();
  windState.gridSource = null;
  windState.layer?.setVisible(false);
  resetComposite();
  resetFireDerived();
  resetThickness();
  resetFireWind();
  detachVolumeOverlay();
  particlesToggle.hidden = true;
  volumeTile.hidden = true;
  syncRailDensity();
  clearLabels();
  page.activeSession = null;
  page.activeVariable = null;
  page.activeFrameIndex = null;
  page.requestedFrameIndex = null;
  slider.value = "0";
  setTransportEnabled(false);
  setLoopExportEnabled(false);
  exportSheetControl.loopExport?.abort();
});

/** How a run is found: a case, a mosaic or the live pointer (`runopen.ts`). */
const { openRun } = createRunOpener({
  page,
  view,
  requestedView,
  requestedImageryFromUrl,
  variableChosen: () => variableChosen,
  fetchCatalog,
  fetchCaseManifest,
  openMosaicMembers,
  fetchManifest: fetchLiveRun,
  fetchPinnedRun: fetchRunFromItems,
  pinnedRunDropped: (run, live) => runPicker.pinnedRunDropped(run, live),
  withBorrowedBundles,
  mosaicPrimaryId,
  applyCaseZone,
  setComposition,
  viewComposition,
  applyCaseVolume,
  updateCasePresentation,
  loadCaseRadar,
  loadCaseFire,
  loadCaseRiver,
  loadCaseContext,
  syncGibs,
  refreshParticleInk,
  syncImageryRail,
  syncFillSuppressed,
  applyCaseCamera,
  frameModelRegion,
  applyMosaicBands,
  updateModelPresentation,
  applyDatasetWording,
  applyTcView,
  applyStationView,
  showingObservations,
  showingRecord,
  stampField,
  variableButtons,
  syncFieldTiles,
  syncDerivedTiles,
});

/** The primary session's lifecycle: the open, the field switch, the retier
 * (`primaryswitch.ts`). */
const primarySwitch = createPrimarySwitch({
  page,
  runs,
  sessionRegistry,
  loadStatus: loadStatusControl,
  linkedTime,
  initialFrameCount: FRAME_COUNT,
  runOpening: () => {
    runPicker.opening();
    syncPinHint();
    updateModelPresentation();
    say(runTime, "awaitingData");

    // The imagery dataset's picture and tiles go with it; any other dataset
    // drops them.
    if (!imageryMode() && view.imagery !== null && page.requestedCaseId === null) {
      view.imagery = null;
      syncGibs();
    }
    syncImageryRail();
  },
  imageryMode,
  openImagery: () => {
    openImagery();
    crossSection.runOpened();
  },
  openRun,
  showPoster,
  ensureLayers,
  commit: applyVariable,
  afterOpen: () => {
    runPicker.opened();
    swipe.opened();
    crossSection.runOpened();
    // A case is of its own place and time.
    if (page.activeCase) view.point = null;
    else if (linkedPoint) setProbe(linkedPoint[0], linkedPoint[1]);
    linkedPoint = null;
    syncPinHint();
  },
  runFailed: () => {
    runPicker.opened();
    swipe.opened();
    crossSection.runFailed();
  },
  disposeSession,
  wantedTier: (session, descriptor) => {
    const viewBox = viewportBounds();
    return settleBundleVariant(
      session.variant,
      descriptor.variants,
      neededGridWidth(),
      slowConnection(),
      primaryResolutionPreference(session.id),
      bundleLongitudeSpan(descriptor),
      mosaicBudget(
        session.id,
        volumeBudget(
          session.id,
          bundleVariantBudget(descriptor, page.manifest!.bundles, viewBox),
          viewBox,
          volumeState.focus,
          geoGrid(session.metadata),
        ),
        page.mosaic?.members ?? null,
        viewBox,
      ),
    );
  },
  frameCount,
  nearestFrameIndexForValidTime,
  isStaticAxis,
  selectFrame: (index) => trySelectFrame(index),
  syncUrl,
  setLoopExportEnabled: (enabled) => setLoopExportEnabled(enabled),
  stopPlayback: () => stopPlayback(),
  startPlayback: () => startPlayback(),
  reducedMotion: () => reducedMotion.matches,
  markChosen: () => {
    variableChosen = true;
  },
  storage: () => sessionStorage,
  reload: () => window.location.reload(),
});

slider.addEventListener("input", () => {
  extendRangeDrag();
  stopPlayback();
  page.generation += 1;
  trySelectFrame(Number(slider.value));
});
slider.addEventListener("pointerdown", (event) => {
  timelinePanel.classList.add("is-scrubbing");
  startRangeDrag(event);
});
slider.addEventListener("pointermove", syncRangeCursor);
window.addEventListener("pointerup", endRangeDrag);
window.addEventListener("pointercancel", cancelRangeDrag);
window.addEventListener("pointerup", () => timelinePanel.classList.remove("is-scrubbing"));
slider.addEventListener("blur", () => timelinePanel.classList.remove("is-scrubbing"));
slider.addEventListener("keydown", (event) => {
  if ((!page.activeVariable && !imageryMode()) || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
  event.preventDefault();
  stopPlayback();
  page.generation += 1;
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
      const run = page.manifest;
      const variants = run
        ? familyVariants(family, (member) => hasBundle(run, member)).filter((member) => hasBundle(run, member))
        : [];
      const at = view.field === null ? -1 : variants.indexOf(view.field);
      const next =
        at >= 0 && variants.length > 1 ? variants[(at + 1) % variants.length]! : preferredFamilyMember(family);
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
  if (page.manifest) syncFieldTiles(page.manifest);
}

function setSetupFlow(id: ForecastBundleId): void {
  if (setupFlow() === id) return;
  view.flow = id === SETUP_DEFAULT_FLOW ? null : id;
  syncUrl();
  applyComposite();
  renderLevelRow();
  refreshParticleInk();
  if (page.activeFrameIndex !== null) trySelectComposite(page.activeFrameIndex);
}
for (const button of derivedButtons()) {
  button.addEventListener("click", () => {
    const id = button.dataset.derived as DerivedId;
    // A fire field is a field tile: a radio, which pressing again keeps.
    if (isFireDerivedId(id)) {
      if (caseImageryOn()) setCaseImagery(null);
      if (fireField() !== id)
        void activateComposition({ fill: FIRE_FIELD_ANCHOR[id], lines: view.lines }, { fire: id });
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
    if (loadStatusControl.variableButtonsDisabled) return;
    const modelId = row.dataset.model;
    modelSheetControl.close();
    if (!modelId || !FORECAST_MODEL_IDS.includes(modelId as ForecastModelId)) return;
    if (page.activeCase || modelId === page.selectedModelId || page.switching) return;
    // A model is a separate dataset (own pointer, own run, own time axis), so
    // switching tears the whole session state down and re-tunes, keeping the
    // currently selected variable.
    page.selectedModelId = modelId as ForecastModelId;
    runPicker.modelChanged();
    swipe.modelChanged();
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
      contourStyleFor(
        session.variable,
        session.identity,
        session !== page.activeSession,
        gridMapFor(geoGrid(session.metadata)).nominalStepDegrees(),
      ),
    );
  }
  restylePrecipPhase();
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
    for (const gloss of variableRail.querySelectorAll("button[data-unknown] small"))
      gloss.textContent = t("varUnknownLayer");
  }
  const index = page.activeFrameIndex ?? Number(slider.value);
  if (page.metadata) {
    buildTimeline();
    updateForecastDay(index);
  }
  if (page.activeCase) updateCasePresentation(page.activeCase);
  if (page.activeSession) updateVariablePresentation(page.activeSession);
  else applyPageMeta({ path: viewPathname() });
  renderProbe();
  syncBasemapStyle();
  peakLabels.syncLanguage();
  // The H/L letters on the pressure centers are the dictionary's.
  refreshLabels();
  compareLabels.refreshLabels();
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
    if (page.activeCase?.id === entry.id) setCaseZone(zone);
  });
}

/** Rewrite every valid-time stamp in the display zone in force: the
 * capsule's readout and tooltip, the day marks along the track, and the
 * meteogram's (which the probe redraws). The run cycle is not one. */
function applyDisplayZone(): void {
  if (!page.metadata) return;
  updateFrameReadout(page.activeFrameIndex ?? Number(slider.value));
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
  pinByHand(longitude, latitude);
  // The control centres the point on the whole map, and the card that just
  // opened covers the lower part of it — on a phone, the point itself. Once
  // the card is laid out the camera is re-aimed at the map left above it;
  // a card taller than most of the screen still leaves the point a third.
  requestAnimationFrame(() => {
    if (probePanel.root.hidden) return;
    const mapBox = map.getContainer().getBoundingClientRect();
    const covered = Math.min(mapBox.bottom - probePanel.root.getBoundingClientRect().top, (mapBox.height * 2) / 3);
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
  const marker = caseView.caseMarkers?.markerAt(event.point);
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
  if (!imageryMode()) pinByHand(event.lngLat.lng, event.lngLat.lat);
});
map.on("mousemove", (event) => {
  if (measureTool?.armed) return;
  if (
    !marksControl.tcLayers &&
    !marksControl.stationLayers &&
    !overlaysControl.radarOverlay &&
    !marksControl.fireLayers &&
    !caseView.caseMarkers &&
    !overlaysControl.riverCase
  )
    return;
  const station = stationPointAt(event.point);
  // The mark under the pointer grows by a pixel, which is the only feature
  // state either product keeps.
  marksControl.stationLayers?.setHover(station?.data ?? null);
  map.getCanvas().style.cursor =
    caseView.caseMarkers?.markerAt(event.point) ||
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
  compareLabels.refreshLabels();
  thicknessLabels.refresh();
  scheduleRetier();
  syncCompareLink();
});
// A resize changes the share of the grid in view without moving the camera.
map.on("resize", scheduleRetier);
window.addEventListener("resize", () => updateStatsReadout());
playButton.addEventListener("click", () => {
  if (page.playing) stopPlayback();
  else startPlayback();
});
// One button cycling the ladder: at four rungs a menu would cost more taps
// than it saves, and the label always reads the rate in force.
speedButton.addEventListener("click", () => setPlaybackFps(nextFps(page.playbackFps), true));
attachExportSheet();
particlesToggle.addEventListener("click", () => setParticlesEnabled(!view.particles));
phaseToggle.addEventListener("click", () => setPhaseShown(!view.phase));
volumeTile.addEventListener("click", () => setVolumeShown(volumeOverField(view) === null));

/** The live pointer poll (`runpoll.ts`). */
const runPoll = createRunPoll({
  page,
  runs,
  slider,
  crossSection,
  sessionRegistry,
  get embedHub() {
    return embedHub;
  },
  checkMosaicForNewRuns,
  checkPinnedRun: () => runPicker.checkPinnedRun(),
  ensureProbeSessions,
  frameCount,
  frameValidTime,
  initialize,
  showingObservations,
});
const { checkForNewRun, schedulePointerPoll } = runPoll;
schedulePointerPoll();
window.setInterval(() => void loadTc(), LATEST_POLL_MS);
window.setInterval(() => void loadStations(), LATEST_POLL_MS);
// The clock moves under a nowcast's frames between window rebuilds.
window.setInterval(placeNowMark, 30_000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopPlayback();
  else {
    void checkForNewRun();
    // Before the map's load, which reads them first.
    if (!page.mapStyleReady) return;
    void loadTc();
    void loadStations();
  }
});
// A narrower window fits less of the case, so its limits move with it.
map.on("resize", () => {
  if (page.activeCase) applyCaseCamera(page.activeCase, false);
});

reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches) stopPlayback();
  if (windState.layer) windState.layer.animate = !reducedMotion.matches;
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
  page.mapStyleReady = true;
  embedHub = installEmbedApi({
    map,
    time: embedTime,
    seek: embedSeek,
    source: embedSource,
    playing: () => page.playing,
    openCase: embedOpenCase,
  });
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
