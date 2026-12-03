// The precipitation by phase on the rain chart (`?phase=`): the model's
// type and percent frozen tinting the rate, the freezing line worked out
// from the 0 °C isotherm's height over the ground, their labels and the
// legend's key. The planes and the field are `precipphase.ts`; this is the
// controller, wired up by `main.ts`.

import type { GeoJSONSource, Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import { cacheKey } from "../../app/planecache";
import { makeSlot, type RasterSlot } from "../../app/rasterslot";
import type { RunEnd, RunLifetime, Scope } from "../../app/scope";
import type { DecodedFrame, VariableSession } from "../../app/session";
import { sessionCoverage } from "../../app/sessions";
import type { DerivedFireId } from "../../app/urlstate";
import type { ViewState } from "../../app/viewstate";
import type { LambertDomain } from "../../data/domain";
import { geoGrid, gridMapFor } from "../../data/gridmap";
import {
  type BundleMetadata,
  type BundleVariable,
  type ForecastBundleId,
  hasBundle,
  type LinearQuantization,
} from "../../data/manifest";
import { contourSmoothingCells } from "../../data/pressure";
import { steppedPhaseGradient, steppedPhasePalette } from "../../derive/composite";
import { type ContourStyle, ForecastLayer } from "../../render/layer";
import { buildPhasePalette, phaseLegendGradient } from "../../render/palettes";
import { firstSymbolLayerId } from "../../render/projection";
import type { TileRect } from "../../render/tiles";
import { type MessageKey, t } from "../../ui/i18n/i18n";
import { isDark } from "../../ui/theme";
import { formatTemperature } from "../../ui/units";
import {
  buildFrostPlane,
  buildPhaseField,
  FROST_PLANE_VARIABLE,
  PHASE_FREEZING_RAIN,
  PHASE_ICE_PELLETS,
  PHASE_MIX,
  PHASE_RAIN,
  PHASE_SNOW,
  type PhaseAnchor,
  type PhaseField,
  type PhasePlane,
  phaseAnchors,
} from "./precipphase";

/** What the phase reads off the page. `main.ts` builds this before most of
 * what it names exists, so everything below is read at call time. */
export interface PrecipPhaseDeps {
  readonly page: Readonly<
    Pick<
      PageState,
      | "activeFrameIndex"
      | "activeSession"
      | "layersAdded"
      | "manifest"
      | "mapStyleReady"
      | "playing"
      | "ready"
      | "requestedFrameIndex"
    >
  >;
  /** The run lifetime (`scope.ts`): a phase field is taken up only
   * into the run it was opened for. */
  readonly runs: Pick<RunLifetime, "current">;
  readonly map: MaplibreMap;
  readonly view: ViewState;
  readonly slots: { readonly fill: RasterSlot };
  readonly slider: HTMLInputElement;
  readonly phaseToggle: HTMLButtonElement;
  readonly legendPhase: HTMLElement;
  readonly showError: (message: string) => void;
  readonly inMosaic: () => boolean;
  readonly fireField: () => DerivedFireId | null;
  readonly setupOn: () => boolean;
  /** The total on screen for `session`, or null while it is drawn as it is. */
  readonly accumulationOn: (session: VariableSession) => object | null;
  readonly syncUrl: () => void;
  readonly loadSession: (id: ForecastBundleId, run: Scope<RunEnd>, role: "overlay") => Promise<VariableSession>;
  readonly sendPrefetchWindow: (index: number) => void;
  readonly detachSlot: (slot: RasterSlot) => void;
  readonly configureSlotLayer: (slot: RasterSlot, session: VariableSession, overlay: boolean) => void;
  readonly refreshViewportTiles: () => void;
  readonly trySelectOverlayFrame: (slot: RasterSlot, index: number) => void;
  readonly requestOverlayDecode: (slot: RasterSlot, index: number) => void;
  readonly slotOffsetForFrame: (slot: RasterSlot, index: number) => number | null;
  readonly cachedFrame: (key: string, session: VariableSession) => DecodedFrame | undefined;
  readonly frameOffset: (index: number) => number;
  readonly modelDomain: (metadata: BundleMetadata) => LambertDomain | null;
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

/** The phase palette for a rate variable, banded in the setup as its
 * rain is. */
const phasePalettes = {
  smooth: new WeakMap<BundleVariable, Uint8Array>(),
  stepped: new WeakMap<BundleVariable, Uint8Array>(),
};
function phasePalette(variable: BundleVariable, stepped: boolean): Uint8Array {
  const cache = stepped ? phasePalettes.stepped : phasePalettes.smooth;
  const known = cache.get(variable);
  if (known) return known;
  const palette = stepped ? steppedPhasePalette(variable) : buildPhasePalette(variable);
  cache.set(variable, palette);
  return palette;
}

export function createPrecipPhase(deps: PrecipPhaseDeps) {
  /** The phase's state (`precipphase.ts` makes its planes), off until its switch is
   * pressed. Slots following the playhead like the lines, for the planes of the
   * model's type, its percent frozen, the 0 °C isotherm's height and the ground;
   * their own layers never reach the map. `frostLayer` draws the freezing line
   * from a plane worked out from the last two. */
  const precipPhase = {
    type: makeSlot("phase", deps.showError, "phase-type"),
    frozen: makeSlot("phase", deps.showError, "phase-frozen"),
    height: makeSlot("phase", deps.showError, "phase-height"),
    ground: makeSlot("phase", deps.showError, "phase-ground"),
    frostLayer: new ForecastLayer((message) => deps.showError(message), "forecast-frost"),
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
      smoothing: precipPhase.height.session
        ? contourSmoothingCells(gridMapFor(geoGrid(precipPhase.height.session.metadata)).nominalStepDegrees())
        : 0,
    };
  }

  /** The type bundle a run ships: the one NCEP's flags make, or ECMWF's own. */
  function phaseTypeBundle(): ForecastBundleId | null {
    if (!deps.page.manifest) return null;
    if (hasBundle(deps.page.manifest, "ptype")) return "ptype";
    return hasBundle(deps.page.manifest, "ptypeec") ? "ptypeec" : null;
  }

  /** Whether the view on screen is one a phase can be drawn on: the rate itself,
   * not a total over a window, which can have fallen as anything, on a run whose
   * model reports a phase. */
  function precipPhaseOffered(): boolean {
    const session = deps.page.activeSession;
    return (
      session !== null &&
      session.chartId === "prate" &&
      !session.vector &&
      !session.composite &&
      !session.volume &&
      !deps.inMosaic() &&
      deps.fireField() === null &&
      deps.accumulationOn(session) === null &&
      deps.page.manifest !== null &&
      (phaseTypeBundle() !== null || hasBundle(deps.page.manifest, "cpofp"))
    );
  }

  /** Reconcile the phase with the view and its switch: open what it reads, after
   * the primary and never blocking it, or take it all down. */
  function applyPrecipPhase(): void {
    deps.phaseToggle.hidden = !precipPhaseOffered();
    deps.phaseToggle.setAttribute("aria-pressed", String(deps.view.phase));
    if (!deps.page.layersAdded) return;
    if (!deps.view.phase || !precipPhaseOffered() || !deps.page.manifest) {
      clearPrecipPhase();
      return;
    }
    precipPhase.on = true;
    const type = phaseTypeBundle();
    const wanted: readonly [RasterSlot, ForecastBundleId | null][] = [
      [precipPhase.type, type],
      [precipPhase.frozen, hasBundle(deps.page.manifest, "cpofp") ? "cpofp" : null],
      // The line needs both, and a run missing either draws none.
      [
        precipPhase.height,
        hasBundle(deps.page.manifest, "fzlvl") && hasBundle(deps.page.manifest, "orog") ? "fzlvl" : null,
      ],
      [
        precipPhase.ground,
        hasBundle(deps.page.manifest, "fzlvl") && hasBundle(deps.page.manifest, "orog") ? "orog" : null,
      ],
    ];
    for (const [slot, id] of wanted) {
      if (id !== null) openPhaseSlot(slot, id);
      else if (slot.session) deps.detachSlot(slot);
    }
    renderPhaseLegend({
      type: type !== null,
      mix: hasBundle(deps.page.manifest, "cpofp") || type === "ptypeec",
      line: wanted[2]![1] !== null,
    });
    renderPhaseLabels();
  }

  function setPhaseShown(next: boolean): void {
    if (deps.view.phase === next) return;
    deps.view.phase = next;
    deps.syncUrl();
    applyPrecipPhase();
  }

  function openPhaseSlot(slot: RasterSlot, id: ForecastBundleId): void {
    if (slot.session?.id === id || slot.wantedKey === `open:${id}`) return;
    slot.wantedKey = `open:${id}`;
    const scope = deps.runs.current();
    deps
      .loadSession(id, scope, "overlay")
      .then((session) => {
        if (!scope.live || !deps.page.ready) return;
        if (slot.wantedKey !== `open:${id}`) return;
        slot.wantedKey = null;
        if (!precipPhase.on) return;
        deps.configureSlotLayer(slot, session, true);
        deps.refreshViewportTiles();
        const index = deps.page.activeFrameIndex ?? deps.page.requestedFrameIndex ?? Number(deps.slider.value);
        deps.sendPrefetchWindow(index);
        if (deps.page.activeFrameIndex !== null) deps.trySelectOverlayFrame(slot, deps.page.activeFrameIndex);
        else deps.requestOverlayDecode(slot, index);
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
      if (slot.session || slot.wantedKey) deps.detachSlot(slot);
    }
    precipPhase.frostLayer.setVisible(false);
    deps.slots.fill.layer.setPhase(null);
    deps.legendPhase.hidden = true;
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
    const offset = deps.slotOffsetForFrame(slot, index);
    if (offset === null) return undefined;
    const key = cacheKey(session, session.variable, offset);
    if (slot.shownKey !== key) return null;
    const frame = deps.cachedFrame(key, session);
    if (!frame) return null;
    return {
      key,
      plane: {
        grid: geoGrid(session.metadata),
        variable: session.variable,
        plane: frame.plane,
        geometry: session.tiles,
        tiles: frame.tiles,
      },
    };
  }

  /** Rebuild the phase once its planes are this frame's. Until then the chart
   * keeps the last one, as an overlay keeps its last frame. A frame the model
   * reports no phase for is painted by the plain ramp, and one with no isotherm
   * draws no line: another hour's over this hour's rain would be a wrong chart. */
  function syncPrecipPhase(index: number): void {
    const session = deps.page.activeSession;
    if (!precipPhase.on || !session) return;
    const type = phasePlane(precipPhase.type, index);
    const frozen = phasePlane(precipPhase.frozen, index);
    const height = phasePlane(precipPhase.height, index);
    const ground = phasePlane(precipPhase.ground, index);
    if (type === null || frozen === null || height === null || ground === null) return;
    const part = (entry: { plane: PhasePlane; key: string } | undefined) =>
      entry ? `${entry.key}:${JSON.stringify(entry.plane.tiles)}` : "";
    const stepped = deps.setupOn();
    const key = `${part(type)}|${part(frozen)}|${part(height)}|${part(ground)}|${session.variable.id}|${stepped}`;
    if (key === precipPhase.fieldKey) return;
    precipPhase.fieldKey = key;
    let field: PhaseField | null = null;
    if (type || frozen) {
      field = buildPhaseField(type?.plane ?? null, frozen?.plane ?? null, precipPhase.weights ?? undefined);
      precipPhase.weights = field.weights;
      deps.slots.fill.layer.setPhase({
        field,
        palette: phasePalette(session.variable, stepped),
        ink: freezingZoneInk(),
      });
    } else {
      deps.slots.fill.layer.setPhase(null);
    }
    const frost = height && ground ? showFrostLine(height.plane, ground.plane) : null;
    if (!frost) precipPhase.frostLayer.setVisible(false);
    const rateFrame = deps.cachedFrame(cacheKey(session, session.variable, deps.frameOffset(index)), session);
    const rate: PhasePlane | null = rateFrame
      ? {
          grid: geoGrid(session.metadata),
          variable: session.variable,
          plane: rateFrame.plane,
          geometry: session.tiles,
          tiles: rateFrame.tiles,
        }
      : null;
    schedulePhaseLabels(() => phaseAnchors(field, rate, frost));
  }

  /** Work out the freezing line's plane and hand it to its layer. */
  function showFrostLine(height: PhasePlane, ground: PhasePlane): PhasePlane {
    const session = precipPhase.height.session!;
    const layer = precipPhase.frostLayer;
    if (precipPhase.frostGrid !== session.metadata) {
      layer.configureGrid(session.metadata);
      layer.setDomain(deps.modelDomain(session.metadata));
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
    const wait = deps.page.playing ? precipPhase.labelsAt + PHASE_LABELS_PLAYBACK_MS - performance.now() : 0;
    if (wait <= 0) write();
    else precipPhase.labelsTimer = setTimeout(write, wait);
  }

  /** Write the anchors on the map, in the ink of the line or zone they name.
   * The source and its layer are added under the basemap's own names. */
  function renderPhaseLabels(): void {
    if (!deps.page.mapStyleReady) return;
    let source = deps.map.getSource(PHASE_LABELS_SOURCE) as GeoJSONSource | undefined;
    if (!source) {
      if (precipPhase.anchors.length === 0) return;
      deps.map.addSource(PHASE_LABELS_SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      const before = firstSymbolLayerId(deps.map);
      const layer = (id: string, zone: boolean) =>
        deps.map.addLayer(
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
      source = deps.map.getSource(PHASE_LABELS_SOURCE) as GeoJSONSource;
    }
    // Only the theme changes the halo; a paint write restyles the layer.
    const halo = isDark ? "rgba(8, 19, 28, 0.85)" : "rgba(255, 255, 255, 0.9)";
    if (deps.map.getPaintProperty(PHASE_ZONE_LABELS_LAYER, "text-halo-color") !== halo) {
      for (const id of [PHASE_LINE_LABELS_LAYER, PHASE_ZONE_LABELS_LAYER])
        deps.map.setPaintProperty(id, "text-halo-color", halo);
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
      chip.style.background = deps.setupOn() ? steppedPhaseGradient(row) : phaseLegendGradient(row);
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
    deps.legendPhase.replaceChildren(
      ramp(PHASE_RAIN, "legendPtypeRain"),
      ...(can.mix ? [ramp(PHASE_MIX, "legendPhaseMix")] : []),
      ramp(PHASE_SNOW, "legendPtypeSnow"),
      ...(can.type
        ? [ramp(PHASE_FREEZING_RAIN, "legendPtypeFreezingRain"), ramp(PHASE_ICE_PELLETS, "legendPtypeIcePellets")]
        : []),
      ...(can.line ? [mark("legend-swatch-frost", "legendPhaseFrostLine", frostLineInk())] : []),
      ...(can.type ? [mark("legend-swatch-freezing", "legendPhaseFreezingZone", freezingZoneInk())] : []),
    );
    deps.legendPhase.hidden = false;
  }

  /** The theme changed: the line's ink, the zone's and the labels' halo. */
  function restylePrecipPhase(): void {
    precipPhase.frostLayer.setContours(frostLineStyle());
    precipPhase.fieldKey = null;
    if (deps.page.activeFrameIndex !== null) syncPrecipPhase(deps.page.activeFrameIndex);
    renderPhaseLabels();
  }

  return {
    precipPhase,
    phaseSlotList,
    phaseSlots,
    applyPrecipPhase,
    setPhaseShown,
    resetPrecipPhase,
    syncPrecipPhase,
    renderPhaseLabels,
    restylePrecipPhase,
  };
}
