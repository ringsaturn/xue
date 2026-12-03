// The radar volume: its layer (as the field or drawn over a 2D field),
// the overlay's session following the playhead by lead time, the box and
// section tools, the close-up a box focuses the decode on, and the volume
// tile. The frame selection (`frameselection.ts`) reads the same
// `VolumeState`.

import type { Map as MaplibreMap } from "maplibre-gl";
import type { createDecodeQueue } from "../../app/decodequeue";
import type { PageState } from "../../app/pagestate";
import type { createPlaneCache } from "../../app/planecache";
import { cacheKey } from "../../app/planecache";
import type { RunLifetime } from "../../app/scope";
import type { VariableSession } from "../../app/session";
import type { createSessionRegistry } from "../../app/sessions";
import { sessionOffsetForLead } from "../../app/sessions";
import { parseVerticalExaggerationFromSearch } from "../../app/urlstate";
import { type ViewState, volumeOverField } from "../../app/viewstate";
import type { RegularGrid } from "../../data/gridmap";
import { type ForecastBundleId, hasBundle } from "../../data/manifest";
import { FORECAST_ANCHOR_LAYER } from "../../map/basemap";
import type { MeasureTool } from "../../map/measure";
import type { ViewControl } from "../../map/viewcontrol";
import { buildPalette } from "../../render/palettes";
import { viewportTileRects } from "../../render/tiles";
import { t } from "../../ui/i18n/i18n";
import type { createCrossSectionShell } from "../crosssection/shell";
import { tileRegion, VOLUME_BUNDLE_LEVELS } from "./levels";
import type { VolumeLayer } from "./volume";
import { boxBounds, type LonLat, type VolumeDrag, VolumeTool, type VolumeToolKind } from "./volumetool";

/** What this reads off the page, at call time. */
export interface VolumeViewDeps {
  readonly crossSection: Pick<
    ReturnType<typeof createCrossSectionShell>,
    "active" | "armed" | "clear" | "drew" | "offered" | "preview"
  >;
  readonly decodeQueue: Pick<ReturnType<typeof createDecodeQueue>, "request">;
  readonly frameLeadSeconds: (index: number) => number;
  /** The run lifetime (`scope.ts`): the volume's field is taken up
   * only into the run it was opened for. */
  readonly runs: Pick<RunLifetime, "current">;
  readonly map: MaplibreMap;
  readonly measureTool: Pick<MeasureTool, "arm"> | null;
  readonly page: Readonly<
    Pick<PageState, "activeFrameIndex" | "activeSession" | "manifest" | "ready" | "requestedFrameIndex">
  >;
  readonly planeCache: Pick<ReturnType<typeof createPlaneCache>, "get" | "refresh" | "sendPrefetchWindow">;
  readonly refreshViewportTiles: () => void;
  readonly scheduleRetier: () => void;
  readonly sessionRegistry: Pick<ReturnType<typeof createSessionRegistry>, "load">;
  readonly showError: (message: string) => void;
  readonly slider: HTMLInputElement;
  readonly syncRailDensity: () => void;
  readonly syncUrl: () => void;
  readonly trySelectFrame: (index: number) => boolean;
  readonly view: ViewState;
  readonly viewControl: Pick<ViewControl, "setVolumeTools">;
  readonly volumeGridOf: (session: VariableSession) => RegularGrid | null;
  readonly volumeState: VolumeState;
  readonly volumeTile: HTMLButtonElement;
}

/** The radar volume's mutable state, owned by `main.ts` and read by the
 * frame selection (`frameselection.ts`) as well as by this controller. */
export interface VolumeState {
  /** The volume's layer, made on first use (`withVolumeLayer`). */
  layer: VolumeLayer | null;
  layerAdded: boolean;
  /** The close-up: the box dragged over a storm, whose tiles alone the
   * session decodes (and so reads by range) at the full grid, the volume
   * clipped to them. Null for the whole volume. */
  focus: { west: number; east: number; south: number; north: number } | null;
  /** The vertical section's two ends, or null. */
  section: [LonLat, LonLat] | null;
  tool: VolumeTool | null;
  /** The volume drawn over a 2D field (`view.volume`, `?volume=`): its
   * session — opened after the primary, at the overlay tier, like the
   * lines' — and the cache keys of the levels it is waiting on and
   * showing. It follows the primary's playhead by lead time on its own
   * axis and never gates it: until every level of the wanted frame is
   * decoded the volume layer keeps the frame it has. A volume chosen as
   * the field is the primary's and drawn through `configureSlotLayer`,
   * never through this. */
  overlay: { session: VariableSession | null; wantedKeys: Set<string>; shownKeys: string[] };
}

export function createVolumeView(deps: VolumeViewDeps) {
  /** The cache keys of every level of the overlaid volume at the primary's
   * frame `index`, with the frame offset they are at; null when its axis has
   * no frame at that lead time. */
  function volumeOverlayFrame(session: VariableSession, index: number): { offset: number; keys: string[] } | null {
    const offset = sessionOffsetForLead(session, deps.frameLeadSeconds(index));
    if (offset === null) return null;
    return { offset, keys: session.variables.map((variable) => cacheKey(session, variable, offset)) };
  }

  /** Show the overlaid volume's frame for the primary frame at `index` when
   * every level of it is decoded; otherwise keep what is on screen and ask
   * for the missing levels, whose arrival retries this. A lead time the
   * volume's axis lacks hides it, as it hides the lines. */
  function trySelectVolumeOverlay(index: number): void {
    const session = volumeOverlaySession();
    if (!session || !deps.volumeState.layer) return;
    deps.volumeState.overlay.wantedKeys.clear();
    const frame = volumeOverlayFrame(session, index);
    if (!frame) {
      deps.volumeState.layer.setVisible(false);
      deps.volumeState.overlay.shownKeys = [];
      return;
    }
    // Whole planes only: a ray may cross any column of the box.
    const planes = frame.keys.map((key) => {
      const plane = deps.planeCache.get(key);
      return plane && plane.tiles === null ? plane : undefined;
    });
    let complete = true;
    for (const [position, key] of frame.keys.entries()) {
      if (planes[position]) continue;
      complete = false;
      deps.volumeState.overlay.wantedKeys.add(key);
      deps.decodeQueue.request(session, session.variables[position]!, frame.offset);
    }
    if (!complete) return;
    for (const [position, key] of frame.keys.entries()) {
      deps.planeCache.refresh(key, planes[position]!);
    }
    deps.volumeState.layer.setFrame(planes.map((plane) => plane!.plane));
    deps.volumeState.layer.setVisible(true);
    deps.volumeState.overlay.shownKeys = frame.keys;
  }

  /** Ask for the overlaid volume's levels at a primary frame without showing
   * anything. */
  function requestVolumeOverlayDecode(index: number): void {
    const session = volumeOverlaySession();
    if (!session) return;
    const frame = volumeOverlayFrame(session, index);
    if (!frame) return;
    for (const [position, key] of frame.keys.entries()) {
      if (deps.planeCache.get(key)?.tiles !== null)
        deps.decodeQueue.request(session, session.variables[position]!, frame.offset);
    }
  }

  /** Sweep the overlaid volume between its frames for two primary frames,
   * on the primary's clock, when it is showing exactly the first and holds
   * every level of the second. */
  function blendVolumeOverlay(index: number, next: number, weight: number): void {
    const session = volumeOverlaySession();
    if (!session || !deps.volumeState.layer) return;
    const a = volumeOverlayFrame(session, index);
    const b = volumeOverlayFrame(session, next);
    if (!a || !b || deps.volumeState.overlay.shownKeys.length !== a.keys.length) return;
    if (!a.keys.every((key, position) => deps.volumeState.overlay.shownKeys[position] === key)) return;
    const planesA = a.keys.map((key) => deps.planeCache.get(key));
    const planesB = b.keys.map((key) => deps.planeCache.get(key));
    if ([...planesA, ...planesB].some((plane) => !plane || plane.tiles !== null)) return;
    deps.volumeState.layer.setBlend(
      planesA.map((plane) => plane!.plane),
      planesB.map((plane) => plane!.plane),
      weight,
    );
  }

  /** The cells the volume layer holds: the close-up's tiles, or null for the
   * whole grid. Taken from the box, not from what a frame's planes were
   * decoded for: a session already resident decodes whole planes, which hold
   * the box as well as tiles decoded for it do. */
  function volumeRegion(session: VariableSession) {
    if (!deps.volumeState.focus || !session.tiles) return null;
    const grid = session.metadata.grid;
    const rects = viewportTileRects(session.metadata, session.tiles, deps.volumeState.focus, 0);
    return tileRegion(rects, session.tiles, grid.width, grid.height);
  }

  /** A press on one of the drag tools in the view tile: clear what it holds,
   * or arm it for the next drag, or disarm it. The section's is the volume's
   * over a volume and the cross-section's elsewhere. */
  function pressDragTool(button: "box" | "section"): void {
    const kind: VolumeToolKind = button === "section" && !deps.page.activeSession?.volume ? "cross" : button;
    deps.volumeState.tool ??= new VolumeTool(
      deps.map,
      finishVolumeDrag,
      () => syncVolumeTools(),
      deps.crossSection.preview,
    );
    if (kind === "box" && deps.volumeState.focus) {
      deps.volumeState.tool.arm(null);
      setVolumeFocus(null);
      return;
    }
    if (kind === "section" && deps.volumeState.section) {
      deps.volumeState.tool.arm(null);
      deps.volumeState.section = null;
      deps.volumeState.layer?.setSection(null);
      syncVolumeTools();
      return;
    }
    if (kind === "cross" && deps.crossSection.active) {
      deps.volumeState.tool.arm(null);
      deps.crossSection.clear();
      return;
    }
    if (deps.volumeState.tool.armed !== kind) deps.measureTool?.arm(null);
    deps.volumeState.tool.arm(deps.volumeState.tool.armed === kind ? null : kind);
    if (deps.volumeState.tool.armed === "cross") deps.crossSection.armed();
  }

  function finishVolumeDrag(drag: VolumeDrag): void {
    if (drag.kind === "box") {
      setVolumeFocus(boxBounds(drag.start, drag.end));
    } else if (drag.kind === "cross") {
      deps.crossSection.drew(drag.start, drag.end);
    } else {
      deps.volumeState.section = [drag.start, drag.end];
      deps.volumeState.layer?.setSection(deps.volumeState.section);
      syncVolumeTools();
    }
  }

  /** Close in on a box (the camera flies to it; its tiles are decoded at the
   * finest tier the budget allows) or open back out to the whole volume. */
  function setVolumeFocus(focus: typeof deps.volumeState.focus): void {
    deps.volumeState.focus = focus;
    if (focus) {
      deps.map.fitBounds(
        [
          [focus.west, focus.south],
          [focus.east, focus.north],
        ],
        { padding: 96, pitch: 55, duration: 1200 },
      );
    } else {
      deps.volumeState.layer?.setRegion(null);
    }
    // The move's own moveend re-tiers and refreshes the tiles; a cleared box
    // with the camera at rest needs both now.
    deps.refreshViewportTiles();
    deps.scheduleRetier();
    if (deps.page.requestedFrameIndex !== null) deps.trySelectFrame(deps.page.requestedFrameIndex);
    syncVolumeTools();
  }

  function clearVolumeSelection(): void {
    deps.volumeState.tool?.arm(null);
    deps.volumeState.focus = null;
    deps.volumeState.section = null;
    deps.volumeState.layer?.setRegion(null);
    deps.volumeState.layer?.setSection(null);
  }

  function syncVolumeTools(): void {
    const volume = deps.page.activeSession?.volume != null;
    deps.viewControl.setVolumeTools({
      boxAvailable: volume,
      sectionAvailable: volume || deps.crossSection.offered,
      box: deps.volumeState.focus !== null || deps.volumeState.tool?.armed === "box",
      section: volume
        ? deps.volumeState.section !== null || deps.volumeState.tool?.armed === "section"
        : deps.crossSection.active || deps.volumeState.tool?.armed === "cross",
    });
  }

  /** The layer's module, asked for once: only a run that ships a volume
   * draws one, so the raymarcher is not part of the page's first load. */
  let layerModule: Promise<typeof import("./volume") | null> | null = null;

  /** Hand `use` the volume layer, made on first use above the plane layers
   * and below the boundary lines. `?vexag=` sets its vertical exaggeration;
   * with none, the volume's own default applies (volume.ts). With the layer
   * there, `use` runs at once and `late` is false; the first time, it runs
   * once the module has loaded, with `late` true, and must check that what
   * it was asked for is still on screen. A module that fails to load is
   * reported like a layer that fails, and asked for again next time. */
  function withVolumeLayer(use: (layer: VolumeLayer, late: boolean) => void): void {
    const add = (layer: VolumeLayer): VolumeLayer => {
      if (!deps.volumeState.layerAdded) {
        deps.map.addLayer(layer, FORECAST_ANCHOR_LAYER);
        deps.volumeState.layerAdded = true;
      }
      return layer;
    };
    if (deps.volumeState.layer) {
      use(add(deps.volumeState.layer), false);
      return;
    }
    layerModule ??= import("./volume").catch((error: unknown) => {
      layerModule = null;
      deps.showError(error instanceof Error ? error.message : String(error));
      return null;
    });
    void layerModule.then((module) => {
      if (!module) return;
      deps.volumeState.layer ??= new module.VolumeLayer(
        (message) => deps.showError(message),
        parseVerticalExaggerationFromSearch(window.location.search),
      );
      use(add(deps.volumeState.layer), true);
    });
  }

  /** The volume bundle the run ships for the overlay switch, or null: the
   * first of the volume bundles it publishes. */
  function shippedVolume(): ForecastBundleId | null {
    if (!deps.page.manifest) return null;
    for (const id of VOLUME_BUNDLE_LEVELS.keys()) if (hasBundle(deps.page.manifest, id)) return id;
    return null;
  }

  /** Reconcile the overlaid volume with the view: over a 2D field it carries
   * the volume named in `volume`, loading it after the primary and never
   * blocking it; it empties when the view names none, when the field is
   * itself a volume, or when the run does not ship the one named (which then
   * leaves the view, so the address bar stops naming it). */
  function applyVolumeOverlay(): void {
    if (deps.view.volume !== null && deps.page.manifest && !hasBundle(deps.page.manifest, deps.view.volume))
      deps.view.volume = null;
    const wanted = volumeOverField(deps.view);
    if (wanted === null) {
      detachVolumeOverlay();
      syncVolumeTile();
      return;
    }
    syncVolumeTile();
    if (deps.volumeState.overlay.session?.id === wanted) {
      // Back over a field after a volume was the field: the layer may hold
      // that one's grid and levels.
      configureVolumeOverlay(deps.volumeState.overlay.session);
      if (deps.page.activeFrameIndex !== null) trySelectVolumeOverlay(deps.page.activeFrameIndex);
      return;
    }
    detachVolumeOverlay();
    const scope = deps.runs.current();
    deps.sessionRegistry
      .load(wanted, scope.sequence, "overlay")
      .then((session) => {
        if (!scope.live || !deps.page.ready) return;
        if (volumeOverField(deps.view) !== wanted || !session.volume) return;
        attachVolumeOverlay(session);
      })
      .catch((error: unknown) => {
        if (!scope.live) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        deps.showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
      });
  }

  /** Point the volume layer at the overlaid session: its grid, levels and
   * palette, the whole volume (the close-up and the section are the primary
   * volume's tools). */
  function configureVolumeOverlay(session: VariableSession): void {
    const volumeGrid = deps.volumeGridOf(session);
    if (!volumeGrid) return;
    withVolumeLayer((layer, late) => {
      if (late && deps.volumeState.overlay.session !== session) return;
      layer.configure(volumeGrid, session.volume!);
      layer.setPalette(buildPalette(session.variable, session.identity));
      layer.setRegion(null);
      layer.setSection(null);
      // The frame was asked for while there was no layer to show it on.
      if (late && deps.page.activeFrameIndex !== null) trySelectVolumeOverlay(deps.page.activeFrameIndex);
    });
  }

  /** Put a loaded volume session over the field and hand it the frame on
   * screen. */
  function attachVolumeOverlay(session: VariableSession): void {
    deps.volumeState.overlay.session = session;
    deps.volumeState.overlay.wantedKeys.clear();
    deps.volumeState.overlay.shownKeys = [];
    configureVolumeOverlay(session);
    deps.refreshViewportTiles();
    const index = deps.page.activeFrameIndex ?? deps.page.requestedFrameIndex ?? Number(deps.slider.value);
    deps.planeCache.sendPrefetchWindow(index);
    if (deps.page.activeFrameIndex !== null) trySelectVolumeOverlay(deps.page.activeFrameIndex);
    else requestVolumeOverlayDecode(index);
  }

  /** Take the volume off the field. The session stays resident, like every
   * session that leaves the screen; the layer goes dark unless the primary
   * is itself a volume, which owns it then. */
  function detachVolumeOverlay(): void {
    if (deps.volumeState.overlay.session === null) return;
    deps.volumeState.overlay.session = null;
    deps.volumeState.overlay.wantedKeys.clear();
    deps.volumeState.overlay.shownKeys = [];
    if (!deps.page.activeSession?.volume) deps.volumeState.layer?.setVisible(false);
  }

  /** The session the volume overlay is drawing, or null when there is none
   * or the volume is the primary itself. */
  function volumeOverlaySession(): VariableSession | null {
    const session = deps.volumeState.overlay.session;
    return session !== null && session !== deps.page.activeSession ? session : null;
  }

  /** The overlay section's volume switch: shown over a 2D field on a run
   * that ships a volume, pressed while one is drawn over it. */
  function syncVolumeTile(): void {
    const field = deps.view.field;
    deps.volumeTile.hidden = shippedVolume() === null || field === null || VOLUME_BUNDLE_LEVELS.has(field);
    deps.volumeTile.setAttribute(
      "aria-pressed",
      String(!deps.volumeTile.hidden && volumeOverField(deps.view) !== null),
    );
  }

  /** Flip the volume over the field. */
  function setVolumeShown(shown: boolean): void {
    const next = shown ? shippedVolume() : null;
    if (deps.view.volume === next) return;
    deps.view.volume = next;
    syncVolumeTile();
    deps.syncRailDensity();
    deps.syncUrl();
    applyVolumeOverlay();
  }

  return {
    trySelectVolumeOverlay,
    requestVolumeOverlayDecode,
    blendVolumeOverlay,
    volumeRegion,
    pressDragTool,
    clearVolumeSelection,
    syncVolumeTools,
    withVolumeLayer,
    applyVolumeOverlay,
    detachVolumeOverlay,
    volumeOverlaySession,
    syncVolumeTile,
    setVolumeShown,
  };
}
