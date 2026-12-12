import type { Feature, FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../app/pagestate";
import type { DecodedFrame, VariableSession } from "../app/session";
import type { LambertDomain } from "../data/domain";
import { geoGrid, gridMapFor, wrap } from "../data/gridmap";
import type { VariableIdentity } from "../data/identity";
import type { BundleMetadata, BundleVariable } from "../data/manifest";
import { pressureLevelForIdentity } from "../data/pressure";
import { currentBasemapTheme } from "../map/basemap";
import { t } from "../ui/i18n/i18n";
import { lightTone } from "../ui/tokens";
import { type CellWindow, type LabelRequest, strideFor } from "./isolines";
import type { LabelsWorkerRequest, LabelsWorkerResponse } from "./labels.worker";
import type { ContourStyle } from "./layer";
import { firstSymbolLayerId } from "./projection";
import type { CoverageBox, TileRect } from "./tiles";

/** How far beyond the viewport a trace extends, as a fraction of it, so a
 * small pan shows labels before the next trace lands. */
const LABELS_VIEW_MARGIN = 0.2;

/** The cells the view covers, widened by the margin, in the grid's own
 * terms: columns may run past the width on a wrapping grid. */
export function viewportCellWindow(map: MaplibreMap, grid: ReturnType<typeof geoGrid>): CellWindow | null {
  const bounds = map.getBounds();
  const west = bounds.getWest();
  const east = bounds.getEast();
  const north = bounds.getNorth();
  const south = bounds.getSouth();
  const spanLongitude = Math.min(360, (east - west) * (1 + 2 * LABELS_VIEW_MARGIN));
  const spanLatitude = (north - south) * (1 + 2 * LABELS_VIEW_MARGIN);
  const centerLongitude = (west + east) / 2;
  const centerLatitude = (north + south) / 2;
  if (grid.projection) {
    // The view is no rectangle of cells here: the cells around it are.
    const cover = gridMapFor(grid).coverOfBounds({
      west: centerLongitude - spanLongitude / 2,
      east: centerLongitude + spanLongitude / 2,
      south: Math.max(-90, centerLatitude - spanLatitude / 2),
      north: Math.min(90, centerLatitude + spanLatitude / 2),
    });
    if (!cover) return null;
    return {
      column0: cover.firstColumn,
      row0: cover.firstRow,
      columns: cover.lastColumn - cover.firstColumn + 1,
      rows: cover.lastRow - cover.firstRow + 1,
    };
  }
  const columnSpan = Math.ceil(spanLongitude / grid.longitudeStep) + 1;
  const rowSpan = Math.ceil(spanLatitude / Math.abs(grid.latitudeStep)) + 1;
  // Degrees east of the grid origin, signed: a view west of a regional
  // window is at a negative cell, not most of the way around the world, and
  // a window past the antimeridian (a satellite disk to 200.7) takes a view
  // spelled at -170 as one at 190 (`tiles.ts` does the same).
  const offset = wrap(centerLongitude - spanLongitude / 2 - grid.firstLongitude + 180, 360) - 180;
  let column0 = Math.floor(offset / grid.longitudeStep);
  let columns = columnSpan;
  if (grid.wraps) {
    column0 = wrap(column0, grid.width);
    columns = Math.min(columns, grid.width);
  } else {
    const end = Math.min(grid.width, column0 + columns);
    column0 = Math.max(0, column0);
    columns = end - column0;
  }
  // Rows count down from the first (northern) latitude.
  const rowStart = Math.floor((centerLatitude + spanLatitude / 2 - grid.firstLatitude) / grid.latitudeStep);
  const row0 = Math.max(0, rowStart);
  const rows = Math.min(grid.height, rowStart + rowSpan) - row0;
  if (columns <= 0 || rows <= 0) return null;
  return { column0, row0, columns, rows };
}

/** What the contour labels read off the page: the map, the lines slot and
 * the primary session (live, through getters), and the frame cache. */
export interface ContourLabelsDeps {
  /** The page state this controller reads (`pagestate.ts`). */
  readonly page: Readonly<Pick<PageState, "activeSession" | "layersAdded" | "mapStyleReady" | "playing">>;
  readonly map: MaplibreMap;
  readonly slots: { readonly lines: { readonly session: VariableSession | null; readonly shownKey: string | null } };
  readonly modelDomain: (metadata: BundleMetadata) => LambertDomain | null;
  readonly sessionCoverage: (session: VariableSession, tiles: TileRect[] | null) => CoverageBox;
  readonly cachedFrame: (key: string, session: VariableSession) => DecodedFrame | undefined;
  readonly contourStyleFor: (
    variable: BundleVariable,
    identity?: VariableIdentity | null,
    overlay?: boolean,
    longitudeStep?: number,
  ) => ContourStyle | null;
  /** Appended to the source's and layers' ids: a second controller (the
   * swipe's other side) keeps layers of its own. */
  readonly idSuffix?: string;
  /** Whether the lines are drawn over a field (the soft-shadow ink) rather
   * than as the field itself; by default, whether the lines slot holds
   * another session than the primary. */
  readonly overlay?: () => boolean;
  /** What of the traced labels goes on the map: all of it, unless a swipe
   * holds them to its side of the split. */
  readonly clip?: (features: Feature[]) => Feature[];
}

/** The contour labels' controller: the worker that traces them, the two
 * symbol layers they are placed on, and when a frame is traced again. */
export function createContourLabels(deps: ContourLabelsDeps) {
  const { map, slots, modelDomain, sessionCoverage, cachedFrame, contourStyleFor } = deps;
  // -- contour labels ----------------------------------------------------------
  //
  // Values written on the isobars, and an H or an L on every closed high and
  // low. The lines are the GPU's; the labels need geometry, which
  // `isolines.ts` traces from the displayed plane in its own worker, and
  // MapLibre's symbol layers place — along the line for a value, at a point
  // for a center — with the same collision handling the basemap's names get.
  // A halo in the ground's own tone opens a gap in the line under each value,
  // which is how a chart has always made room for a label.

  const suffix = deps.idSuffix ?? "";
  const LABEL_SOURCE = `pressure-labels${suffix}`;
  const CONTOUR_LABEL_LAYER = `pressure-contour-labels${suffix}`;
  const CENTER_LABEL_LAYER = `pressure-center-labels${suffix}`;
  /** During playback the labels are recomputed at most this often: a line's
   * label sits at a fixed distance along it, so re-tracing every frame would
   * make every label crawl. Stopping, stepping and panning refresh at once. */
  const LABELS_PLAYBACK_INTERVAL_MS = 1000;
  /** A high or a low has to be the extreme within this radius, and stand out
   * from that window's rim by a whole contour interval — one closed line. */
  const CENTER_RADIUS_DEGREES = 8;

  let labelsWorker: Worker | null = null;
  let labelsRequestId = 0;
  let labelsInFlight = false;
  /** A frame asked for while one is being traced; sent when that one lands. */
  let labelsPending: DecodedFrame | null = null;
  let labelsLastPlane: DecodedFrame | null = null;
  let labelsLastAt = 0;
  let labelsShown = false;
  /** The last trace's features, before the clip: what a moved split is
   * cut from again. */
  let traced: Feature[] = [];
  /** An export waiting for its trace: settled by the answer to that request
   * or any newer one. */
  let labelsWaiter: { requestId: number; resolve: () => void } | null = null;

  function ensureLabelsWorker(): Worker {
    if (!labelsWorker) {
      labelsWorker = new Worker(new URL("./labels.worker.ts", import.meta.url), { type: "module" });
      labelsWorker.onmessage = (event: MessageEvent<LabelsWorkerResponse>) => handleLabels(event.data);
    }
    return labelsWorker;
  }

  /** The two symbol layers over one GeoJSON source, added under the basemap's
   * own names so a city keeps its label over a contour's. */
  function ensureLabelLayers(): GeoJSONSource | null {
    if (!deps.page.mapStyleReady) return null;
    const existing = map.getSource(LABEL_SOURCE);
    if (existing) return existing as GeoJSONSource;
    map.addSource(LABEL_SOURCE, { type: "geojson", data: emptyLabels(), buffer: 128 });
    const before = firstSymbolLayerId(map);
    map.addLayer(
      {
        id: CONTOUR_LABEL_LAYER,
        type: "symbol",
        source: LABEL_SOURCE,
        filter: ["==", ["geometry-type"], "LineString"],
        layout: {
          "symbol-placement": "line",
          "symbol-spacing": 420,
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-letter-spacing": 0.04,
          "text-max-angle": 25,
          "text-padding": 4,
          "text-rotation-alignment": "map",
          "text-pitch-alignment": "viewport",
        },
        paint: { "text-halo-width": 2.5, "text-halo-blur": 0.5 },
      },
      before,
    );
    map.addLayer(
      {
        id: CENTER_LABEL_LAYER,
        type: "symbol",
        source: LABEL_SOURCE,
        filter: ["==", ["geometry-type"], "Point"],
        layout: {
          "text-field": [
            "format",
            ["get", "letter"],
            { "font-scale": 1.7, "text-font": ["literal", ["Noto Sans Medium"]] },
            "\n",
            {},
            ["get", "label"],
            { "font-scale": 0.9 },
          ],
          "text-font": ["Noto Sans Regular"],
          "text-size": 12,
          "text-line-height": 1.05,
          "text-padding": 6,
        },
        paint: { "text-halo-width": 2 },
      },
      before,
    );
    applyLabelInk();
    return map.getSource(LABEL_SOURCE) as GeoJSONSource;
  }

  /** Ink for the labels: the ground's own ink, and a halo of the ground's
   * ocean tone rather than the basemap's paper, so it reads as a gap in the
   * line rather than a sticker on it. Over a filled field there is no one
   * tone to open a gap in — the halo would be a box of ocean on a warm
   * temperature field — so the lines slot as an overlay takes a soft shadow
   * in the ink's opposite instead, the way the basemap's own names do. */
  function applyLabelInk(): void {
    if (!map.getLayer(CONTOUR_LABEL_LAYER)) return;
    const theme = currentBasemapTheme();
    const darkGround = document.body.dataset.ground === "dark";
    const overlay = deps.overlay
      ? deps.overlay()
      : slots.lines.session !== null && slots.lines.session !== deps.page.activeSession;
    const ink = darkGround ? "#eef1f4" : lightTone(0.07);
    const halo = overlay ? (darkGround ? "rgba(0, 0, 0, 0.6)" : "rgba(255, 255, 255, 0.8)") : theme.ocean;
    for (const id of [CONTOUR_LABEL_LAYER, CENTER_LABEL_LAYER]) {
      map.setPaintProperty(id, "text-color", ink);
      map.setPaintProperty(id, "text-halo-color", halo);
      map.setPaintProperty(id, "text-halo-width", overlay ? 1.5 : id === CONTOUR_LABEL_LAYER ? 2.5 : 2);
      map.setPaintProperty(id, "text-halo-blur", overlay ? 1 : 0.5);
    }
  }

  function emptyLabels(): FeatureCollection {
    return { type: "FeatureCollection", features: [] };
  }

  function clearLabels(): void {
    labelsPending = null;
    labelsLastPlane = null;
    // Anything still being traced is for a session that is gone.
    labelsRequestId += 1;
    labelsInFlight = false;
    labelsWaiter?.resolve();
    labelsWaiter = null;
    traced = [];
    if (labelsShown) {
      (map.getSource(LABEL_SOURCE) as GeoJSONSource | undefined)?.setData(emptyLabels());
      labelsShown = false;
    }
  }

  /** Trace the labels for the plane on screen: right away when the viewer is
   * stepping or panning, throttled during playback. */
  function scheduleLabels(frame: DecodedFrame, force: boolean): void {
    const session = slots.lines.session;
    if (!session || !deps.page.layersAdded || !contourStyleFor(session.variable, session.identity)) return;
    const now = performance.now();
    if (!force && deps.page.playing && now - labelsLastAt < LABELS_PLAYBACK_INTERVAL_MS) {
      // Remember the newest frame so the next allowed trace is not stale.
      labelsPending = frame;
      return;
    }
    if (labelsInFlight) {
      labelsPending = frame;
      return;
    }
    sendLabels(frame);
  }

  /** The frame on screen, traced again — after a pan, a zoom, or a stop. */
  function refreshLabels(): void {
    const slot = slots.lines;
    const session = slot.session;
    if (!session || slot.shownKey === null || !contourStyleFor(session.variable, session.identity)) return;
    const frame = cachedFrame(slot.shownKey, session);
    if (frame) scheduleLabels(frame, true);
  }

  /** Trace the labels for one exported picture now, `weight` of the way from
   * `frame` toward `next` as the lines are drawn, and resolve once they are
   * on the map's source. Playback throttles its traces and only traces whole
   * frames, so labels there hold between steps; a file shows every picture
   * at its own instant, and a label left on the last frame's line while the
   * line sweeps on reads as a jump at every step. */
  function traceLabelsNow(frame: DecodedFrame, next: DecodedFrame | null, weight: number): Promise<void> {
    // Whatever the throttle held back is older than this picture.
    labelsPending = null;
    const toward = next && weight > 0 ? { frame: next, weight } : null;
    const requestId = sendLabels(frame, toward);
    if (requestId === null) return Promise.resolve();
    labelsWaiter?.resolve();
    return new Promise((resolve) => {
      labelsWaiter = { requestId, resolve };
    });
  }

  function sendLabels(
    frame: DecodedFrame,
    toward: { frame: DecodedFrame; weight: number } | null = null,
  ): number | null {
    const session = slots.lines.session;
    if (!session) return null;
    const grid = geoGrid(session.metadata);
    // The labels are traced from the same smoothed field the shader draws,
    // so they read the width off the session's own grid too.
    const style = contourStyleFor(session.variable, session.identity, false, gridMapFor(grid).nominalStepDegrees());
    const level = pressureLevelForIdentity(session.identity);
    if (!style || !level || !ensureLabelLayers()) return null;
    const window = viewportCellWindow(map, grid);
    if (!window) return null;
    const request: LabelRequest = {
      grid,
      window,
      coverage: sessionCoverage(session, frame.tiles),
      domain: modelDomain(session.metadata) ?? undefined,
      stride: strideFor(window.columns * window.rows),
      smoothingCells: style.smoothing,
      offset: style.offset,
      scale: style.scale,
      interval: level.contourInterval,
      centerRadiusDegrees: CENTER_RADIUS_DEGREES,
      prominence: level.contourInterval,
    };
    labelsRequestId += 1;
    labelsInFlight = true;
    labelsLastPlane = frame;
    labelsLastAt = performance.now();
    // The cache keeps the plane; the worker gets its own copy to read.
    const copy = frame.plane.slice();
    const message: LabelsWorkerRequest = { requestId: labelsRequestId, buffer: copy.buffer, request };
    const transfer = [copy.buffer];
    if (toward && toward.frame.plane.length === frame.plane.length) {
      const next = toward.frame.plane.slice();
      message.toward = { buffer: next.buffer, weight: toward.weight };
      transfer.push(next.buffer);
    }
    ensureLabelsWorker().postMessage(message, transfer);
    return labelsRequestId;
  }

  function handleLabels(response: LabelsWorkerResponse): void {
    if (response.requestId !== labelsRequestId) return;
    labelsInFlight = false;
    const source = ensureLabelLayers();
    if (source) {
      const features: Feature[] = [];
      for (const line of response.result.lines) {
        features.push({
          type: "Feature",
          properties: { label: String(line.value) },
          geometry: { type: "LineString", coordinates: line.coordinates },
        });
      }
      for (const center of response.result.centers) {
        features.push({
          type: "Feature",
          properties: {
            letter: t(center.kind === "high" ? "centerHigh" : "centerLow"),
            label: String(center.value),
          },
          geometry: { type: "Point", coordinates: [center.longitude, center.latitude] },
        });
      }
      traced = features;
      source.setData({ type: "FeatureCollection", features: deps.clip ? deps.clip(features) : features });
      labelsShown = true;
    }
    if (labelsWaiter && response.requestId >= labelsWaiter.requestId) {
      labelsWaiter.resolve();
      labelsWaiter = null;
    }
    // A frame that arrived during the trace, unless it is the one just done.
    const pending = labelsPending;
    labelsPending = null;
    if (pending && pending !== labelsLastPlane) scheduleLabels(pending, !deps.page.playing);
  }

  /** Cut the last trace again, after the clip it is held to moved. */
  function reclip(): void {
    if (!labelsShown) return;
    const source = map.getSource(LABEL_SOURCE) as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: deps.clip ? deps.clip(traced) : traced });
  }

  /** Trace the frame on screen now, for an exported picture, and resolve
   * once its labels are on the map. */
  function traceShownNow(): Promise<void> {
    const slot = slots.lines;
    const session = slot.session;
    if (!session || slot.shownKey === null || !contourStyleFor(session.variable, session.identity)) {
      return Promise.resolve();
    }
    const frame = cachedFrame(slot.shownKey, session);
    return frame ? traceLabelsNow(frame, null, 0) : Promise.resolve();
  }

  return {
    applyLabelInk,
    reclip,
    traceShownNow,
    refreshLabels,
    scheduleLabels,
    traceLabelsNow,
    clearLabels,
  };
}
