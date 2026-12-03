/**
 * Values written on the thickness lines (thickness.ts), the way the
 * pressure labels are written on the isobars (contourlabels.ts): the same
 * tracer in a worker of its own, so the two never wait on each other, and
 * one symbol layer of its own in the lines' red. No centers: a thickness
 * high or low is no chart feature.
 */

import { firstSymbolLayerId } from "./projection";
import type { Feature, FeatureCollection } from "geojson";
import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../app/pagestate";
import type { LambertDomain } from "../data/domain";
import { gridMapFor } from "../data/gridmap";
import type { BundleMetadata } from "../data/manifest";
import { contourSmoothingCells } from "../data/pressure";
import { THICKNESS_INTERVAL, THICKNESS_OFFSET, THICKNESS_SCALE } from "../derive/thickness";
import { geoGrid } from "../features/probe/probe";
import { viewportCellWindow } from "./contourlabels";
import { type LabelRequest, strideFor } from "./isolines";
import type { LabelsWorkerRequest, LabelsWorkerResponse } from "./labels.worker";
import { WHOLE_PLANE_COVERAGE } from "./tiles";

export interface ThicknessLabelsDeps {
  /** The page state this controller reads (`pagestate.ts`). */
  readonly page: Readonly<Pick<PageState, "mapStyleReady" | "playing">>;
  readonly map: MaplibreMap;
  readonly modelDomain: (metadata: BundleMetadata) => LambertDomain | null;
}

/** One thickness plane and the grid it is on. */
interface Traced {
  plane: Uint8Array;
  metadata: BundleMetadata;
}

const SOURCE = "thickness-labels";
const LAYER = "thickness-contour-labels";
/** As the pressure labels: re-traced at most this often while playing. */
const PLAYBACK_INTERVAL_MS = 1000;

export function createThicknessLabels(deps: ThicknessLabelsDeps) {
  const { map } = deps;
  let worker: Worker | null = null;
  let requestId = 0;
  let inFlight = false;
  let pending: Traced | null = null;
  let last: Traced | null = null;
  let lastAt = 0;
  let shown = false;
  /** Exports waiting for the trace under way (and any queued behind it). */
  let waiters: (() => void)[] = [];

  function ensureWorker(): Worker {
    if (!worker) {
      worker = new Worker(new URL("./labels.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<LabelsWorkerResponse>) => handle(event.data);
    }
    return worker;
  }

  function ensureLayer(): GeoJSONSource | null {
    if (!deps.page.mapStyleReady) return null;
    const existing = map.getSource(SOURCE);
    if (existing) return existing as GeoJSONSource;
    map.addSource(SOURCE, { type: "geojson", data: empty(), buffer: 128 });
    map.addLayer(
      {
        id: LAYER,
        type: "symbol",
        source: SOURCE,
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
      },
      firstSymbolLayerId(map),
    );
    applyInk();
    return map.getSource(SOURCE) as GeoJSONSource;
  }

  /** The lines' red, lighter on a dark ground, with a soft halo in the
   * ink's opposite: the lines are always an overlay, so there is no one
   * ground tone to open a gap in. */
  function applyInk(): void {
    if (!map.getLayer(LAYER)) return;
    const dark = document.body.dataset.ground === "dark";
    map.setPaintProperty(LAYER, "text-color", dark ? "#ff8f7a" : "#b8281c");
    map.setPaintProperty(LAYER, "text-halo-color", dark ? "rgba(0, 0, 0, 0.6)" : "rgba(255, 255, 255, 0.85)");
    map.setPaintProperty(LAYER, "text-halo-width", 1.5);
    map.setPaintProperty(LAYER, "text-halo-blur", 1);
  }

  function empty(): FeatureCollection {
    return { type: "FeatureCollection", features: [] };
  }

  /** Trace a new plane: at once when stepping, throttled while playing. */
  function schedule(traced: Traced, force: boolean): void {
    if (!force && deps.page.playing && performance.now() - lastAt < PLAYBACK_INTERVAL_MS) {
      pending = traced;
      return;
    }
    if (inFlight) {
      pending = traced;
      return;
    }
    send(traced);
  }

  /** Resolves once no trace is under way or queued: the labels on the map
   * are the frame's on screen. The thickness steps from frame to frame
   * rather than sweeping, so an export only has to wait for its trace. */
  function settled(): Promise<void> {
    if (!inFlight && pending === null) return Promise.resolve();
    return new Promise((resolve) => waiters.push(resolve));
  }

  function release(): void {
    const done = waiters;
    waiters = [];
    for (const resolve of done) resolve();
  }

  /** The plane on screen, traced again — after a pan, a zoom, or a stop. */
  function refresh(): void {
    if (last) schedule(last, true);
  }

  function clear(): void {
    pending = null;
    last = null;
    requestId += 1;
    inFlight = false;
    release();
    if (shown) {
      (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(empty());
      shown = false;
    }
  }

  function send(traced: Traced): void {
    if (!ensureLayer()) return;
    const grid = geoGrid(traced.metadata);
    const window = viewportCellWindow(map, grid);
    if (!window) return;
    const request: LabelRequest = {
      grid,
      window,
      coverage: WHOLE_PLANE_COVERAGE,
      domain: deps.modelDomain(traced.metadata) ?? undefined,
      stride: strideFor(window.columns * window.rows),
      smoothingCells: contourSmoothingCells(gridMapFor(grid).nominalStepDegrees()),
      offset: THICKNESS_OFFSET,
      scale: THICKNESS_SCALE,
      interval: THICKNESS_INTERVAL,
      // No centers wanted: a window too small to hold one, and a
      // prominence nothing meets.
      centerRadiusDegrees: 0,
      prominence: Number.POSITIVE_INFINITY,
    };
    requestId += 1;
    inFlight = true;
    last = traced;
    lastAt = performance.now();
    const copy = traced.plane.slice();
    const message: LabelsWorkerRequest = { requestId, buffer: copy.buffer, request };
    ensureWorker().postMessage(message, [copy.buffer]);
  }

  function handle(response: LabelsWorkerResponse): void {
    if (response.requestId !== requestId) return;
    inFlight = false;
    const source = ensureLayer();
    if (source) {
      const features: Feature[] = response.result.lines.map((line) => ({
        type: "Feature",
        properties: { label: String(line.value) },
        geometry: { type: "LineString", coordinates: line.coordinates },
      }));
      source.setData({ type: "FeatureCollection", features });
      shown = true;
    }
    const next = pending;
    pending = null;
    if (next && next !== last) schedule(next, !deps.page.playing);
    if (!inFlight && pending === null) release();
  }

  return { schedule, refresh, clear, applyInk, settled };
}
