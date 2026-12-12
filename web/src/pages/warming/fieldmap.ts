/**
 * The warming page's map: the site's basemap, as a globe or flat, with one
 * raster layer for the year's anomaly or the trend, a mark on the pinned
 * place, and the settings sheet's coordinate grids.
 *
 * The page hands it planes of codes and a palette; which plane is the page's
 * to decide. A step from one plane to the next may be blended over a few
 * frames, through the layer's own mix of its two slots.
 */

import { Map as MaplibreMap, type MapMouseEvent, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { BundleMetadata } from "../../data/manifest";
import {
  applyBasemapStyleDiff,
  type BasemapStyle,
  buildBasemapStyle,
  currentBasemapTheme,
  FORECAST_ANCHOR_LAYER,
  luminance,
} from "../../map/basemap";
import { CoordinateGrid } from "../../map/grid/gridlayer";
import { grid } from "../../map/mapprefs";
import { registerTerrainProtocol } from "../../map/terrain/terrainprotocol";
import { guardContextLoss } from "../../render/glguard";
import { ForecastLayer } from "../../render/layer";
import { GLOBE_MIN_ZOOM, globeProjection, PLANE_MIN_ZOOM } from "../../render/projection";
import { element } from "../../ui/dom";
import { normalizeLongitude } from "../../ui/format";

setWorkerUrl(maplibreWorkerUrl);

/** A place of the map under the pointer, and where on the map's box. */
export interface MapPlace {
  longitude: number;
  latitude: number;
  x: number;
  y: number;
}

export interface FieldMapHandlers {
  /** The pointer is over a place, or over none. */
  hovered(at: MapPlace | null): void;
  /** A place was clicked, or taken at the map's centre with Enter. */
  pressed(longitude: number, latitude: number): void;
  /** The map cannot draw the field: the browser gives the layer no WebGL2
   * context, or the context is lost again on every restore. */
  failed(reason: "unsupported" | "lost"): void;
}

const RAD = Math.PI / 180;
/** MapLibre's world at zoom 0, in CSS pixels. */
const WORLD_PIXELS = 512;
/** The share of the map's box the globe's disc spans. */
const GLOBE_FILL = 0.92;
/** The latitude MapLibre holds a centre to. */
const MAX_CENTRE_LATITUDE = 85;
/** Past the scale of a few of the field's 0.25° cells there is nothing more
 * to see. */
const MAX_ZOOM = 7;
/** A step between two years, blended; shorter than a playback step. */
const FADE_MS = 240;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

export class FieldMap {
  private map: MaplibreMap | null = null;
  private readonly layer: ForecastLayer;
  private style: BasemapStyle = buildBasemapStyle();
  private styled = false;
  private globe = true;
  private grids: CoordinateGrid | null = null;
  private marker: Marker | null = null;
  private readonly pinNode = element("span", "warming-pin-mark");
  /** The plane on the map, and the blend toward it while one runs. */
  private shown: Uint8Array | null = null;
  private fading = 0;

  constructor(
    private readonly container: HTMLElement,
    private opening: [number, number],
    private readonly handlers: FieldMapHandlers,
  ) {
    this.layer = new ForecastLayer(() => handlers.failed("unsupported"), "warming-field");
    this.pinNode.setAttribute("aria-hidden", "true");
  }

  /** Build the map; false where the browser gives it no WebGL. */
  open(): boolean {
    registerTerrainProtocol();
    let map: MaplibreMap;
    try {
      map = new MaplibreMap({
        container: this.container,
        style: this.style,
        center: this.opening,
        zoom: 1,
        minZoom: PLANE_MIN_ZOOM,
        maxZoom: MAX_ZOOM,
        attributionControl: { compact: true },
        // The page scrolls: the wheel is the page's, and the map zooms by
        // its buttons, the keyboard and a pinch.
        scrollZoom: false,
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
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    this.grids = new CoordinateGrid({
      map,
      darkGround: () => this.darkGround(),
      // Clear of the zoom buttons in the top-right corner.
      edgeInsets: () => ({ top: 12, right: 56, bottom: 28, left: 12 }),
    });
    guardContextLoss(this.container, () => this.handlers.failed("lost"));
    map.on("style.load", () => {
      this.styled = true;
      // Under the coastline, so the coast, the borders and the names stay
      // over the field; over the relief, which says nothing of an anomaly.
      map.addLayer(this.layer, map.getLayer(FORECAST_ANCHOR_LAYER) ? FORECAST_ANCHOR_LAYER : undefined);
      this.grids?.setState(grid);
      this.applyProjection(this.opening);
    });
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
    // the place at its centre.
    map.getCanvas().addEventListener("keydown", (event) => {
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
  }

  /** The globe, or the flat map. The map's box may have changed shape with
   * it, so it is measured again first. */
  setGlobe(globe: boolean): void {
    if (this.globe === globe) return;
    this.globe = globe;
    const { map } = this;
    if (!map || !this.styled) return;
    map.resize();
    const centre = map.getCenter();
    this.applyProjection([centre.lng, centre.lat]);
  }

  /** Turn the map to a place, at the scale that shows the whole of it. */
  lookAt(longitude: number, latitude: number): void {
    const { map } = this;
    if (!map || !this.styled) {
      this.opening = [longitude, latitude];
      return;
    }
    // MapLibre jumps instead where the reader asked for reduced motion.
    map.easeTo({ ...this.camera(longitude, latitude), duration: 700 });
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
    const next = buildBasemapStyle();
    applyBasemapStyleDiff(map, this.style, next);
    this.style = next;
    this.grids?.setInk(this.darkGround());
  }

  /** The settings sheet's grids changed. */
  syncGrids(): void {
    if (!this.styled) return;
    this.grids?.setState(grid);
    this.grids?.setInk(this.darkGround());
  }

  private darkGround(): boolean {
    return luminance(currentBasemapTheme().ocean) < 0.5;
  }

  private applyProjection(centre: readonly [number, number]): void {
    const { map } = this;
    if (!map) return;
    map.setProjection(this.globe ? globeProjection(false) : { type: "mercator" });
    map.setMinZoom(this.globe ? GLOBE_MIN_ZOOM : PLANE_MIN_ZOOM);
    // A change of projection constrains the camera without a move event,
    // and the plane holds a low-zoom centre to the latitudes that fill its
    // box: the camera is set again once the projection is the one asked for.
    map.jumpTo(this.camera(centre[0], centre[1]));
  }

  /** The camera that shows the whole globe, or the world's width, around a
   * place.
   *
   * MapLibre draws the globe with a radius of `worldSize / (2π cos φ)`
   * pixels at a centre of latitude φ, so the zoom that keeps the disc one
   * size falls as the centre nears a pole, and reaches the map's floor
   * before the pole on a small box: the centre is held to the latitude at
   * which the disc still fits. */
  private camera(longitude: number, latitude: number): { center: [number, number]; zoom: number } {
    const box = this.container.getBoundingClientRect();
    if (!this.globe) {
      return {
        center: [longitude, latitude],
        zoom: Math.max(PLANE_MIN_ZOOM, Math.log2((box.width || 512) / WORLD_PIXELS)),
      };
    }
    const radius = ((Math.min(box.width, box.height) || 512) * GLOBE_FILL) / 2;
    const cosAtFloor = Math.min(1, (WORLD_PIXELS * 2 ** GLOBE_MIN_ZOOM) / (2 * Math.PI * radius));
    const limit = Math.min(MAX_CENTRE_LATITUDE, Math.acos(cosAtFloor) / RAD);
    const held = Math.max(-limit, Math.min(limit, latitude));
    return {
      center: [longitude, held],
      zoom: Math.log2((2 * Math.PI * radius * Math.cos(held * RAD)) / WORLD_PIXELS),
    };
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
      x: event.point.x,
      y: event.point.y,
    };
  }
}
