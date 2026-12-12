// The basemap under the data: its ground tones and the ink of its names,
// borders, coast and rivers for the ground they sit on, the style kept in
// step by a property diff (never `setStyle`), and the relief's cast
// shadows, contour lines and the coordinate grids built once it loads.
import type { Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../app/pagestate";
import type { SceneState } from "../app/urlstate";
import {
  applyBasemapStyleDiff,
  buildBasemapStyle,
  COASTLINE_LAYER,
  currentBasemapTheme,
  FORECAST_ANCHOR_LAYER,
  GLOBE_HILLSHADE,
  hillshadeOverFieldsPaint,
  hillshadePaint,
  luminance,
  type PaintName,
  type PaintValue,
  RELIEF_OVER_FIELDS_LAYER,
  RIVER_LAYER,
  TERRAIN_LAYER,
} from "./basemap";
import { CoordinateGrid } from "./grid/gridlayer";
import { grid, onMapPrefsChange } from "./mapprefs";
import { TerrainShadows } from "./shadow/shadowlayer";
import { TerrainContours } from "./terrain/terraincontours";
import type { ViewControl } from "./viewcontrol";

/** What this reads off the page, at call time. */
export interface MapDecorDeps {
  readonly frameValidTime: (index: number) => number;
  readonly inkLabels: () => void;
  readonly inkOverlays: (darkGround: boolean) => void;
  readonly map: MaplibreMap;
  readonly page: Readonly<
    Pick<PageState, "activeFrameIndex" | "mapStyleReady" | "metadata" | "playing" | "requestedFrameIndex">
  > &
    Pick<PageState, "appliedBasemapStyle">;
  readonly syncUrl: () => void;
  readonly urlScene: SceneState;
  readonly viewControl: ViewControl;
}

export function createMapDecor(deps: MapDecorDeps) {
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
    if (deps.map.getLayer("background"))
      deps.map.setPaintProperty("background", "background-color", theme.background ?? theme.ocean);
    if (deps.map.getLayer("water")) deps.map.setPaintProperty("water", "fill-color", theme.ocean);
    if (deps.map.getLayer("earth")) deps.map.setPaintProperty("earth", "fill-color", theme.land);
    for (const layer of [TERRAIN_LAYER, GLOBE_HILLSHADE]) {
      if (!deps.map.getLayer(layer)) continue;
      for (const [name, value] of Object.entries(hillshadePaint(darkGround))) {
        deps.map.setPaintProperty(layer, name as PaintName, value as PaintValue);
      }
    }
    if (deps.map.getLayer(RELIEF_OVER_FIELDS_LAYER)) {
      for (const [name, value] of Object.entries(hillshadeOverFieldsPaint(darkGround))) {
        deps.map.setPaintProperty(RELIEF_OVER_FIELDS_LAYER, name as PaintName, value as PaintValue);
      }
    }
    terrainShadows?.setDarkGround(darkGround);
    applyBasemapInk(darkGround);
    deps.inkOverlays(darkGround);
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
    if (!deps.page.mapStyleReady) return;
    const ink = darkGround ? "#eef1f4" : "#3a3730";
    const halo = darkGround ? "rgba(0, 0, 0, 0.75)" : "rgba(243, 239, 230, 0.92)";
    const border = darkGround ? "rgba(255, 255, 255, 0.32)" : "rgba(27, 26, 23, 0.3)";
    // The coast reads darker than a border, the way it does on a chart.
    const coast = darkGround ? "rgba(255, 255, 255, 0.55)" : "rgba(27, 26, 23, 0.6)";
    // A saturated blue, not the coast's neutral ink: on the dark theme the
    // brightest fields sit under it, and only the hue still parts it from them.
    const river = darkGround ? "rgba(60, 165, 250, 0.9)" : "rgba(40, 110, 170, 0.6)";
    for (const layer of deps.map.getStyle().layers ?? []) {
      if (layer.type === "symbol") {
        deps.map.setPaintProperty(layer.id, "text-color", ink);
        deps.map.setPaintProperty(layer.id, "text-halo-color", halo);
      } else if (layer.id === "boundaries" || layer.id === "boundaries_country") {
        deps.map.setPaintProperty(layer.id, "line-color", border);
      } else if (layer.id === COASTLINE_LAYER) {
        deps.map.setPaintProperty(layer.id, "line-color", coast);
      } else if (layer.id === RIVER_LAYER) {
        deps.map.setPaintProperty(layer.id, "line-color", river);
      }
    }
    deps.inkLabels();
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

  function startCoordinateGrid(): void {
    const mapBox = () => deps.map.getContainer().getBoundingClientRect();
    // The edge numbers sit clear of the controls laid over the map's edges.
    const clearOf = (selector: string) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      return box && box.width > 0 && box.height > 0 ? box : null;
    };
    coordinateGrid = new CoordinateGrid({
      map: deps.map,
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
      map: deps.map,
      anchorLayer: FORECAST_ANCHOR_LAYER,
      darkGround: () => document.body.dataset.ground === "dark",
      onChange: () => {
        deps.viewControl.setContours(terrainContours?.enabled ?? false);
        deps.syncUrl();
      },
    });
    terrainContours = contours;
    contours.setEnabled(deps.urlScene.contours);
    deps.viewControl.setContours(contours.enabled);
  }

  function startTerrainShadows(): void {
    const shadows = new TerrainShadows({
      map: deps.map,
      hillshadeLayer: TERRAIN_LAYER,
      litLayers: [GLOBE_HILLSHADE, RELIEF_OVER_FIELDS_LAYER],
      darkGround: () => document.body.dataset.ground === "dark",
      onChange: deps.syncUrl,
    });
    terrainShadows = shadows;
    syncShadowTime();
    shadows.setEnabled(deps.urlScene.shadow);
  }

  /** The instant the sun is placed at: the playhead's valid time, or now
   * before a run has loaded. */
  function syncShadowTime(index: number | null = deps.page.activeFrameIndex ?? deps.page.requestedFrameIndex): void {
    if (!terrainShadows) return;
    terrainShadows.setTime(
      deps.page.metadata && index !== null ? deps.frameValidTime(index) : Date.now(),
      deps.page.playing,
    );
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
    if (!deps.page.mapStyleReady) return;
    const next = buildBasemapStyle();
    applyBasemapStyleDiff(deps.map, deps.page.appliedBasemapStyle, next);
    deps.page.appliedBasemapStyle = next;
    applyBasemapTheme();
  }

  return {
    get terrainShadows() {
      return terrainShadows;
    },
    get terrainContours() {
      return terrainContours;
    },
    applyBasemapTheme,
    applyBasemapInk,
    startCoordinateGrid,
    startTerrainContours,
    startTerrainShadows,
    syncShadowTime,
    syncBasemapStyle,
  };
}
