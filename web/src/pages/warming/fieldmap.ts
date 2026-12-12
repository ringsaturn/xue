/**
 * The warming page's map: the site's basemap as a globe, with one raster
 * layer for the year's anomaly or the trend, a mark on the pinned place and
 * the settings sheet's coordinate grids.
 *
 * The page hands it planes of codes and a palette; which plane is the page's
 * to decide. A step from one plane to the next may be blended over a few
 * frames, through the layer's own mix of its two slots.
 *
 * The camera never shows less than the whole globe: zooming out stops at
 * the disc fitted to the map's box (`globefit.ts`), wherever the globe has
 * been turned to.
 */

import { LngLat, Map as MaplibreMap, type MapMouseEvent, Marker, setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { BundleMetadata } from "../../data/manifest";
import {
  applyBasemapStyleDiff,
  type BasemapStyle,
  buildBasemapStyle,
  COASTLINE_LAYER,
  currentBasemapTheme,
  FORECAST_ANCHOR_LAYER,
  luminance,
  type PaintName,
  type PaintValue,
  RELIEF_OVER_FIELDS_LAYER,
  registerBasemapProtocol,
  TERRAIN_LAYER,
} from "../../map/basemap";
import { CoordinateGrid } from "../../map/grid/gridlayer";
import { grid } from "../../map/mapprefs";
import { registerTerrainProtocol } from "../../map/terrain/terrainprotocol";
import { guardContextLoss } from "../../render/glguard";
import { ForecastLayer } from "../../render/layer";
import { GLOBE_MIN_ZOOM, globeProjection } from "../../render/projection";
import { element } from "../../ui/dom";
import { normalizeLongitude } from "../../ui/format";
import { lightInk, lightPaper, lightTone } from "../../ui/tokens";
import { cameraDistance, centreLatitudeLimit, fittedDisc, sphereRadius, sphereZoom } from "./globefit";

setWorkerUrl(maplibreWorkerUrl);

/** A place of the map under the pointer, and where the pointer is in the
 * window. */
export interface MapPlace {
  longitude: number;
  latitude: number;
  clientX: number;
  clientY: number;
}

export interface FieldMapHandlers {
  /** The pointer is over a place, or over none. */
  hovered(at: MapPlace | null): void;
  /** A place was clicked, or taken at the map's centre with Enter. */
  pressed(longitude: number, latitude: number): void;
  /** Escape was pressed on the map. */
  dismissed(): void;
  /** Whether the camera stands at the whole globe, where zooming out
   * stops, and at the closest view, where zooming in does. */
  zoomed(stops: { out: boolean; in: boolean }): void;
  /** The map cannot draw the field: the browser gives the layer no WebGL2
   * context, or the context is lost again on every restore. */
  failed(reason: "unsupported" | "lost"): void;
}

/** The share of the smaller side of the map's free area the globe's disc
 * spans. */
const GLOBE_FILL = 0.92;
/** The latitude MapLibre holds a centre to. */
const MAX_CENTRE_LATITUDE = 85;
/** Past the scale of a few of the field's 0.25° cells there is nothing more
 * to see. */
const MAX_ZOOM = 7;
/** How near a stop the camera counts as standing at it, in zoom levels. */
const AT_STOP = 0.01;
/** A step between two years, blended; shorter than a playback step. */
const FADE_MS = 240;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** The zoom each kind of name comes in at. At the whole globe the field is
 * the picture and the oceans' names are enough to find a place by; the
 * countries, then the cities, come in as the map is zoomed toward them. */
const NAME_MIN_ZOOM: Readonly<Record<string, number>> = {
  places_country: 3,
  earth_label_islands: 4,
  places_locality: 4.5,
  places_region: 5,
  water_label_lakes: 5,
};

type StyleLayer = BasemapStyle["layers"][number];

/** The site's basemap as this page draws it: the names thinned at the
 * whole globe, and no relief, which the opaque field would cover and whose
 * tiles a hidden layer does not fetch. A style built this way keeps every
 * layer, so the theme's and the language's diff applies to it as to any. */
export function quietBasemap(style: BasemapStyle): BasemapStyle {
  return {
    ...style,
    layers: style.layers.map((layer): StyleLayer => {
      if (layer.id === TERRAIN_LAYER || layer.id === RELIEF_OVER_FIELDS_LAYER) {
        return { ...layer, layout: { ...layer.layout, visibility: "none" } } as StyleLayer;
      }
      const from = NAME_MIN_ZOOM[layer.id];
      if (from === undefined) return layer;
      return { ...layer, minzoom: Math.max(from, layer.minzoom ?? 0) } as StyleLayer;
    }),
  };
}

export class FieldMap {
  private map: MaplibreMap | null = null;
  private readonly layer: ForecastLayer;
  private style: BasemapStyle = quietBasemap(buildBasemapStyle());
  private styled = false;
  private grids: CoordinateGrid | null = null;
  private marker: Marker | null = null;
  private readonly pinNode = element("span", "warming-pin-mark");
  /** The plane on the map, and the blend toward it while one runs. */
  private shown: Uint8Array | null = null;
  private fading = 0;
  /** Whether the field is drawn over the ground. */
  private covered = false;
  /** The sphere that fits the box, and the height at the box's top the
   * globe is kept clear of. */
  private sphere = 1;
  private clearTop = 0;
  /** Whether the camera stands at the whole globe. */
  private atWhole = true;

  /**
   * @param corner - The box of what the page lays over the map's top left
   * corner, or null with nothing there: the globe is fitted clear of it.
   */
  constructor(
    private readonly container: HTMLElement,
    private opening: [number, number],
    private readonly handlers: FieldMapHandlers,
    private readonly corner: () => DOMRect | null,
  ) {
    this.layer = new ForecastLayer(() => handlers.failed("unsupported"), "warming-field");
    this.pinNode.setAttribute("aria-hidden", "true");
  }

  /** Build the map; false where the browser gives it no WebGL. */
  open(): boolean {
    registerBasemapProtocol();
    registerTerrainProtocol();
    let map: MaplibreMap;
    try {
      map = new MaplibreMap({
        container: this.container,
        style: this.style,
        center: this.opening,
        zoom: 1,
        minZoom: GLOBE_MIN_ZOOM,
        maxZoom: MAX_ZOOM,
        // The basemap's credit stands in the page's source note.
        attributionControl: false,
        // A click pins a place: a second one must not zoom the map too.
        doubleClickZoom: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        maxPitch: 0,
      });
    } catch (error) {
      console.warn("warming: no map:", error instanceof Error ? error.message : error);
      return false;
    }
    this.map = map;
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    this.measure();
    // The map's own floor is one zoom, and the zoom that shows a globe of
    // one size falls as its centre nears a pole: the floor that keeps the
    // whole globe is set on every camera the map is about to take.
    map.setTransformCameraUpdate(({ center, zoom }) => {
      const limit = this.latitudeLimit();
      const latitude = Math.max(-limit, Math.min(limit, center.lat));
      const floor = sphereZoom(this.sphere, latitude);
      if (latitude === center.lat && zoom >= floor) return {};
      return { center: new LngLat(center.lng, latitude), zoom: Math.max(zoom, floor) };
    });
    this.grids = new CoordinateGrid({
      map,
      darkGround: () => this.darkGround(),
      // Clear of the zoom buttons in the top right corner.
      edgeInsets: () => ({ top: 12, right: 72, bottom: 12, left: 12 }),
    });
    guardContextLoss(this.container, () => this.handlers.failed("lost"));
    map.on("style.load", () => {
      this.styled = true;
      // Under the coastline, so the coast, the borders and the names stay
      // over the field.
      map.addLayer(this.layer, map.getLayer(FORECAST_ANCHOR_LAYER) ? FORECAST_ANCHOR_LAYER : undefined);
      this.grids?.setState(grid);
      map.setProjection(globeProjection(false));
      // A change of projection constrains the camera without a move event:
      // the camera is set once the projection is the globe.
      map.jumpTo(this.camera(this.opening[0], this.opening[1]));
      this.ink();
    });
    map.on("resize", () => this.refit());
    map.on("move", () => this.reportStops());
    // At the whole globe a wheel turned outward has nothing left to zoom,
    // and MapLibre would still turn the globe toward the pointer for the
    // zoom it was asked for: the wheel is kept from it there.
    this.container.addEventListener(
      "wheel",
      (event) => {
        if (!this.atWhole || event.deltaY <= 0) return;
        event.stopPropagation();
        event.preventDefault();
      },
      { capture: true, passive: false },
    );
    map.on("mousemove", (event: MapMouseEvent) => {
      const over = event.originalEvent.target === map.getCanvas() && event.originalEvent.buttons === 0;
      this.handlers.hovered(over ? this.placeAt(map, event) : null);
    });
    map.on("mouseout", () => this.handlers.hovered(null));
    map.on("movestart", () => this.handlers.hovered(null));
    map.on("click", (event: MapMouseEvent) => {
      if (event.originalEvent.target !== map.getCanvas()) return;
      const at = this.placeAt(map, event);
      if (at) this.handlers.pressed(at.longitude, at.latitude);
    });
    // The keyboard's way to pin: the arrow keys move the map, Enter takes
    // the place at its centre and Escape lets the pinned place go.
    map.getCanvas().addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.handlers.dismissed();
      if (event.key !== "Enter") return;
      const centre = map.getCenter();
      this.handlers.pressed(normalizeLongitude(centre.lng), centre.lat);
    });
    return true;
  }

  /** What a screen reader calls the map. */
  setLabel(label: string): void {
    this.map?.getCanvas().setAttribute("aria-label", label);
  }

  /** Give the map the keyboard. */
  focus(): void {
    this.map?.getCanvas().focus();
  }

  /** Whether the map has the keyboard. */
  get focused(): boolean {
    return this.map !== null && document.activeElement === this.map.getCanvas();
  }

  /** The grid the planes are on. */
  setGrid(metadata: BundleMetadata): void {
    this.layer.configureGrid(metadata);
    this.layer.setSampling("smooth");
    this.layer.setFloorNoData(false);
    this.shown = null;
  }

  setPalette(palette: Uint8Array): void {
    this.layer.setPalette(palette);
  }

  /** Put a plane on the map: at once, or (`blend`) mixed in from the one
   * there. Reduced motion steps. */
  show(plane: Uint8Array, blend: boolean): void {
    cancelAnimationFrame(this.fading);
    const from = this.shown;
    this.shown = plane;
    this.layer.setVisible(true);
    this.cover(true);
    if (!blend || from === null || from === plane || reducedMotion.matches) {
      this.layer.setFrame(plane);
      return;
    }
    const started = performance.now();
    const step = (now: number): void => {
      const mix = (now - started) / FADE_MS;
      if (mix >= 1) {
        this.layer.setFrame(plane);
        return;
      }
      this.layer.setBlend(from, plane, mix);
      this.fading = requestAnimationFrame(step);
    };
    this.layer.setBlend(from, plane, 0);
    this.fading = requestAnimationFrame(step);
  }

  /** Take the field off the map. */
  hide(): void {
    cancelAnimationFrame(this.fading);
    this.layer.setVisible(false);
    this.shown = null;
    this.cover(false);
  }

  /** Turn the map to a place, at the scale that shows the whole globe. */
  lookAt(longitude: number, latitude: number): void {
    const { map } = this;
    if (!map || !this.styled) {
      this.opening = [longitude, latitude];
      return;
    }
    // MapLibre jumps instead where the reader asked for reduced motion.
    map.easeTo({ ...this.camera(longitude, latitude), duration: 700 });
  }

  /** Step the zoom in (`1`) or out (`-1`); out stops at the whole globe. */
  zoomBy(step: 1 | -1): void {
    if (step > 0) this.map?.zoomIn();
    else this.map?.zoomOut();
  }

  /** Mark the pinned place, or take the mark off. */
  setPin(at: readonly [number, number] | null): void {
    const { map } = this;
    if (!map) return;
    if (at === null) {
      this.marker?.remove();
      return;
    }
    this.marker ??= new Marker({ element: this.pinNode });
    this.marker.setLngLat([at[0], at[1]]);
    if (!this.pinNode.isConnected) this.marker.addTo(map);
  }

  /** The theme or the language changed: the basemap's paint and names
   * follow, by a diff of the style, which keeps the field's layer. */
  refresh(): void {
    const { map } = this;
    if (!map || !this.styled) return;
    const next = quietBasemap(buildBasemapStyle());
    applyBasemapStyleDiff(map, this.style, next);
    this.style = next;
    this.ink();
    this.grids?.setInk(this.darkGround());
  }

  /** The settings sheet's grids changed. */
  syncGrids(): void {
    if (!this.styled) return;
    this.grids?.setState(grid);
    this.grids?.setInk(this.darkGround());
  }

  /** What is laid over the map's corner changed: fit the globe again. */
  refit(): void {
    const { map } = this;
    if (!map) return;
    const whole = this.atWhole;
    this.measure();
    if (!this.styled) return;
    const centre = map.getCenter();
    // A globe that stood at its whole takes the new one; a closer view
    // keeps its scale and only moves clear of the corner.
    if (whole) map.jumpTo(this.camera(centre.lng, centre.lat));
    else map.jumpTo({ center: centre, zoom: map.getZoom(), padding: this.padding() });
  }

  private darkGround(): boolean {
    return luminance(currentBasemapTheme().ocean) < 0.5;
  }

  /** Whether the field lies over the ground, which decides the ink of
   * what the basemap draws over it. */
  private cover(covered: boolean): void {
    if (this.covered === covered) return;
    this.covered = covered;
    this.ink();
  }

  /**
   * Ink the names, the borders and the coast for what they lie on.
   *
   * The field is opaque and its palette is one for both themes, pale in the
   * middle: over it they take the light ground's ink whatever the theme, as
   * the viewer inks a ground by its luminance and not by the theme. With no
   * field on the map they lie on the theme's own ground and take the
   * flavor's colors back, the coast the flavor's border tone.
   */
  private ink(): void {
    const { map } = this;
    if (!map || !this.styled) return;
    const set = (id: string, name: string, value: unknown): void => {
      if (value !== undefined && map.getLayer(id)) map.setPaintProperty(id, name as PaintName, value as PaintValue);
    };
    const own = (layer: StyleLayer, name: string): unknown =>
      (layer as { paint?: Record<string, unknown> }).paint?.[name];
    const borders = this.style.layers.find((layer) => layer.id === "boundaries_country");
    for (const layer of this.style.layers) {
      if (layer.type === "symbol") {
        set(layer.id, "text-color", this.covered ? lightTone(0.14) : own(layer, "text-color"));
        set(layer.id, "text-halo-color", this.covered ? lightPaper(0.92) : own(layer, "text-halo-color"));
      } else if (layer.id === "boundaries" || layer.id === "boundaries_country") {
        set(layer.id, "line-color", this.covered ? lightInk(0.3) : own(layer, "line-color"));
      } else if (layer.id === COASTLINE_LAYER) {
        const bare = this.darkGround() && borders ? own(borders, "line-color") : own(layer, "line-color");
        set(layer.id, "line-color", this.covered ? lightInk(0.6) : bare);
      }
    }
  }

  /** Measure the box and what is laid over its corner, for the sphere
   * that fits and the room kept above it. */
  private measure(): void {
    const { map } = this;
    if (!map) return;
    const box = this.container.getBoundingClientRect();
    const width = box.width || 512;
    const height = box.height || 512;
    const corner = this.corner();
    const disc = fittedDisc(
      width,
      height,
      corner && corner.width > 0 ? { right: corner.right - box.left, bottom: corner.bottom - box.top } : null,
      GLOBE_FILL,
    );
    this.sphere = sphereRadius(disc.radius, cameraDistance(height, map.getVerticalFieldOfView()));
    this.clearTop = disc.top;
  }

  private padding(): { top: number; bottom: number; left: number; right: number } {
    return { top: this.clearTop, bottom: 0, left: 0, right: 0 };
  }

  /** The latitude a centre is held to. On a small box the zoom that shows
   * the whole globe reaches the map's own floor before the pole. */
  private latitudeLimit(): number {
    return centreLatitudeLimit(this.sphere, GLOBE_MIN_ZOOM, MAX_CENTRE_LATITUDE);
  }

  /** The camera that shows the whole globe turned to a place. */
  private camera(
    longitude: number,
    latitude: number,
  ): { center: [number, number]; zoom: number; padding: { top: number; bottom: number; left: number; right: number } } {
    const limit = this.latitudeLimit();
    const held = Math.max(-limit, Math.min(limit, latitude));
    return { center: [longitude, held], zoom: sphereZoom(this.sphere, held), padding: this.padding() };
  }

  private reportStops(): void {
    const { map } = this;
    if (!map) return;
    const zoom = map.getZoom();
    this.atWhole = zoom <= sphereZoom(this.sphere, map.getCenter().lat) + AT_STOP;
    this.handlers.zoomed({ out: this.atWhole, in: zoom >= MAX_ZOOM - AT_STOP });
  }

  /** The place under the pointer, or null off the globe's disc: there
   * MapLibre answers with the nearest place on the disc's edge, which does
   * not project back under the pointer. */
  private placeAt(map: MaplibreMap, event: MapMouseEvent): MapPlace | null {
    const back = map.project(event.lngLat);
    if (Math.hypot(back.x - event.point.x, back.y - event.point.y) > 2) return null;
    return {
      longitude: normalizeLongitude(event.lngLat.lng),
      latitude: event.lngLat.lat,
      clientX: event.originalEvent.clientX,
      clientY: event.originalEvent.clientY,
    };
  }
}
