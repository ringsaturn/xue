// The wind particles: the layer made on first use and its grid, the ink
// they are drawn in (over a field, a picture, the setup's flux), and the
// overlay's switch, whose choice is kept between visits.
import type { Map as MaplibreMap } from "maplibre-gl";
import { FORECAST_ANCHOR_LAYER } from "../../map/basemap";
import { familyOf } from "../../data/levels";
import { type BundleMetadata, FORECAST_MODELS, type ForecastBundleId } from "../../data/manifest";
import { WindParticleLayer } from "./particles";
import { type VariableSession } from "../../app/session";
import { sessionMaxMagnitude, sessionParticlePace } from "../../app/sessions";
import { isDark } from "../../ui/theme";
import type { LambertDomain } from "../../data/domain";
import type { PageState } from "../../app/pagestate";
import type { ViewState } from "../../app/viewstate";

/** What this reads off the page, at call time. */
export interface ParticlesDeps {
  readonly caseImageryOn: () => boolean;
  /** The setup's flow, whose particles run over a scalar fill. */
  readonly composite: { readonly flow: VariableSession | null };
  /** The fire wind, whose borrowed flow runs the particles over a case's fields. */
  readonly fireWind: { readonly borrowed: boolean };
  readonly map: MaplibreMap;
  readonly modelDomain: (metadata: BundleMetadata) => LambertDomain | null;
  readonly page: Readonly<
    Pick<PageState, "activeFrameIndex" | "activeSession" | "requestedFrameIndex" | "selectedModelId">
  >;
  particlesChosen: boolean;
  readonly reducedMotion: MediaQueryList;
  readonly refreshViewportTiles: () => void;
  readonly showError: (message: string) => void;
  readonly syncRail: () => void;
  readonly syncUrl: () => void;
  readonly trySelectComposite: (index: number) => void;
  readonly trySelectFireWind: (index: number) => void;
  readonly trySelectFrame: (index: number) => boolean;
  readonly view: ViewState;
  readonly windState: WindState;
}

/** The particle layer's mutable state, owned by `main.ts` and read by the
 * frame selection (`frameselection.ts`) as well as by this controller. */
export interface WindState {
  /** Wind GPU particle layer; created alongside the scalar layer and
   * toggled by the active variable. */
  layer: WindParticleLayer | null;
  layerAdded: boolean;
  /** The metadata whose grid the layer is configured for. */
  gridSource: BundleMetadata | null;
}

/** Where the viewer's particle-overlay choice is kept between visits, like
 * the theme, the locale and the playback rate. */
export const PARTICLES_KEY = "xue-particles";

export function createParticles(deps: ParticlesDeps) {
  /** The tone the particles are drawn in over the speed field: a bright trace
   * on the dark theme, the paper theme's own ink on white. Partly transparent
   * either way — the field underneath has to read through the trails, and the
   * particles are there for direction and pace, not for a value. */
  function particleInk(): readonly [number, number, number, number] {
    // Over a picture — a case's satellite day, a geostationary channel — the
    // theme's grey strokes vanish into the texture and the cloud; a cyan
    // reads over green, scar, cloud and the grey IR ramp alike, and is
    // neither of the fire marks' colours.
    if (deps.caseImageryOn() || FORECAST_MODELS[deps.page.selectedModelId].subLongitude !== undefined)
      return [0.36, 0.86, 1, 0.7];
    return isDark ? [1, 1, 1, 0.45] : [0.11, 0.1, 0.09, 0.4];
  }

  /** The particles' ink for what they run on: the setup's flow over its
   * scalar fill, the wind's own otherwise. */
  function refreshParticleInk(): void {
    const flow = deps.page.activeSession && !deps.page.activeSession.vector ? deps.composite.flow : null;
    deps.windState.layer?.setInk(flow ? flowInk(flow.id) : particleInk());
  }

  /** The ink of the setup's flow particles over the stepped rate: a vapour
   * flux in the inflow tint's own red-brown, heavier than the wind's grey so
   * the stream reads over the rain and the chart paper; a wind in the
   * wind's own. */
  function flowInk(flow: ForecastBundleId): readonly [number, number, number, number] {
    if (familyOf(flow) !== "qflux") return particleInk();
    return isDark ? [1, 0.72, 0.6, 0.7] : [0.55, 0.16, 0.08, 0.85];
  }

  /** Same for the particle layer: adopt the vector session's grid, its u/v
   * quantization and its magnitude ceiling before feeding it planes. */
  function ensureWindGrid(session: VariableSession): void {
    if (!deps.windState.layer || deps.windState.gridSource === session.metadata) return;
    // The pair comes off the session's own variables — the file's u and v, in
    // the order its parameter blocks put them.
    const [u, v] = session.variables;
    deps.windState.layer.configureGrid(session.metadata, u && v ? [u.id, v.id] : undefined);
    deps.windState.layer.setDomain(deps.modelDomain(session.metadata));
    deps.windState.layer.setMaxSpeed(sessionMaxMagnitude(session));
    deps.windState.layer.setPace(sessionParticlePace(session));
    deps.windState.gridSource = session.metadata;
  }

  /** Turn the particle overlay on or off. Never a reload: the speed field on
   * screen is the same either way, so this is a visibility flip plus the tiles
   * the session should now be fetching — off, wind narrows to the viewport like
   * any other streaming scalar; on, it needs the whole grid again because the
   * particles respawn across all of it. */
  function setParticlesEnabled(next: boolean): void {
    if (deps.view.particles === next) return;
    deps.view.particles = next;
    deps.particlesChosen = true;
    deps.syncRail();
    try {
      localStorage.setItem(PARTICLES_KEY, next ? "1" : "0");
    } catch {
      // The URL below still carries the choice for this session.
    }
    deps.syncUrl();
    const session = deps.page.activeSession;
    if (!session) return;
    if (!session.vector) {
      // Over a case's own fields the particles run off the wind it borrows.
      if (deps.fireWind.borrowed) {
        if (!next) deps.windState.layer?.setVisible(false);
        else if (deps.page.activeFrameIndex !== null) deps.trySelectFireWind(deps.page.activeFrameIndex);
        return;
      }
      // Over a scalar fill the particles are the setup's flow, when it
      // has one: a visibility flip, and the frame's planes handed over again.
      if (!deps.composite.flow) return;
      if (next) {
        ensureWindLayer();
        ensureWindGrid(deps.composite.flow);
      }
      deps.windState.layer?.setVisible(next);
      if (next && deps.page.activeFrameIndex !== null) deps.trySelectComposite(deps.page.activeFrameIndex);
      return;
    }
    if (next) {
      ensureWindLayer();
      ensureWindGrid(session);
    }
    deps.windState.layer?.setVisible(next);
    deps.refreshViewportTiles();
    // refreshViewportTiles only re-selects when the tile set actually changed
    // (a downloaded bundle narrows nothing), and an overlay just switched on
    // still has to be handed the planes it was not being given.
    const target = deps.page.requestedFrameIndex ?? deps.page.activeFrameIndex;
    if (target !== null) deps.trySelectFrame(target);
  }

  /** Create the wind particle layer on first use, above the scalar plane and
   * below the boundary lines. */
  function ensureWindLayer(): WindParticleLayer {
    if (!deps.windState.layer) {
      deps.windState.layer = new WindParticleLayer((message) => deps.showError(message));
      deps.windState.layer.animate = !deps.reducedMotion.matches;
      // The field below already colors speed; a second ramp on top of it would
      // read as mud, so the particles are drawn in one ink.
      deps.windState.layer.setInk(particleInk());
    }
    if (!deps.windState.layerAdded) {
      deps.map.addLayer(deps.windState.layer, FORECAST_ANCHOR_LAYER);
      deps.windState.layerAdded = true;
    }
    return deps.windState.layer;
  }

  return {
    particleInk,
    refreshParticleInk,
    flowInk,
    setParticlesEnabled,
    ensureWindLayer,
    ensureWindGrid,
  };
}
