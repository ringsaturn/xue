import type { FeatureCollection, Point } from "geojson";
import type { GeoJSONSource, Map as MaplibreMap, SymbolLayerSpecification } from "maplibre-gl";
import { type MessageKey, t } from "../ui/i18n/i18n";
import type { BasemapStyle } from "./basemap";

const PLACES = "polar-places";
const SEA = "water_label_ocean";
const LAND = "earth_label_islands";
const REGION = "places_region";
const STATION = "places_locality";
const styles = [SEA, LAND, REGION, STATION] as const;

// Area names sit inside the feature. Stations use their actual positions.
// The poles themselves are outside the GeoJSON tile pyramid.
const places: readonly [MessageKey, number, number, number, (typeof styles)[number]][] = [
  ["polarBeaufort", -139, 73, 2, SEA],
  ["polarBarents", 40, 74, 2, SEA],
  ["polarLaptev", 125, 76, 2, SEA],
  ["polarChukchi", -171, 71, 3, SEA],
  ["polarKara", 73, 75, 3, SEA],
  ["polarSvalbard", 16, 78.6, 3, LAND],
  ["polarEllesmere", -79, 79.5, 3, LAND],
  ["polarFranzJosef", 55, 80.6, 4, LAND],
  ["polarRoss", 178, -74, 2, SEA],
  ["polarWeddell", -42, -72, 2, SEA],
  ["polarEastAntarctica", 88, -76, 2, REGION],
  ["polarWestAntarctica", -112, -79, 2, REGION],
  ["polarRossShelf", 179, -81, 3, LAND],
  ["polarAmundsen", -113, -72, 3, SEA],
  ["polarMcMurdo", 166.67, -77.85, 4, STATION],
  ["polarVostok", 106.84, -78.46, 4, STATION],
  ["polarKunlun", 77.12, -80.42, 4, STATION],
  ["polarZhongshan", 76.37, -69.37, 4, STATION],
];

export function polarPlaces(): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: places.map(([key, longitude, latitude, rank, style]) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [longitude, latitude] },
      // Supply the attributes Protomaps uses to size and place small localities.
      properties: { name: t(key), rank, style, sort_key: rank, min_zoom: 6, population_rank: 1 },
    })),
  };
}

/** Keep the basemap's fonts, zoom stops, halos and placement rules. The
 * names have already been translated and the GeoJSON has its own ranks. */
export function polarLayer(template: SymbolLayerSpecification): SymbolLayerSpecification {
  return {
    id: `${PLACES}-${template.id}`,
    type: "symbol",
    source: PLACES,
    layout: { ...template.layout, "text-field": ["get", "name"] },
    paint: { ...template.paint },
  };
}

/** Globe zoom falls toward the poles at constant apparent globe size. */
export function polarDetail(zoom: number, latitude: number): number {
  // Keep labels off the foreshortened limb in a low-latitude view.
  if (Math.abs(latitude) < 45) return 0;
  const scale = zoom - Math.log2(Math.cos((latitude * Math.PI) / 180));
  return Math.min(4, Math.floor(scale));
}

export class PolarLabels {
  private source?: GeoJSONSource;
  private readonly pole = document.createElement("span");
  private readonly layers = new Map<string, string>();
  private detail = -1;

  constructor(private readonly map: MaplibreMap) {}

  private addLayers(layers: BasemapStyle["layers"]): void {
    this.map.addSource(PLACES, { type: "geojson", data: polarPlaces() });
    this.source = this.map.getSource<GeoJSONSource>(PLACES);
    for (const style of styles) {
      const template = layers.find((layer) => layer.id === style);
      if (template?.type !== "symbol") continue;
      const layer = polarLayer(template);
      // MapLibre places the upper layer first, giving existing names priority.
      this.map.addLayer(layer, style);
      this.layers.set(style, layer.id);
    }
  }

  setGlobe(globe: boolean): void {
    const map = this.map;
    if (!globe) {
      map.off("move", this.update);
      map.off("idle", this.settle);
      this.pole.remove();
      for (const id of this.layers.values()) map.setLayoutProperty(id, "visibility", "none");
      return;
    }
    if (this.pole.parentNode) return;
    if (!this.source) this.addLayers(map.getStyle().layers);
    // GeoJSON clamps the pole to the Mercator rim, and a terrain
    // marker can be reported as covered beyond the DEM. The globe's
    // bounds include ±90 exactly when that pole is visible.
    this.pole.className = "pole-label";
    map.getCanvasContainer().append(this.pole);
    this.detail = -1;
    this.update();
    for (const id of this.layers.values()) map.setLayoutProperty(id, "visibility", "visible");
    map.on("move", this.update);
    map.on("idle", this.settle);
  }

  /** Match the basemap's geographic names even beyond its last tile. */
  applyInk(): void {
    if (!this.pole.parentNode || !this.layers.has(LAND)) return;
    const style = this.pole.style;
    const size = this.map.getLayoutProperty(LAND, "text-size");
    const spacing = this.map.getLayoutProperty(LAND, "text-letter-spacing");
    const fonts = this.map.getLayoutProperty(LAND, "text-font");
    if (typeof size === "number") style.fontSize = `${size}px`;
    if (typeof spacing === "number") style.letterSpacing = `${spacing}em`;
    // Protomaps includes the face in the glyph name. CSS selects it
    // separately from the family, including for local fallback glyphs.
    if (Array.isArray(fonts) && typeof fonts[0] === "string") {
      style.fontStyle = fonts[0].endsWith(" Italic") ? "italic" : "normal";
      style.fontFamily = `"${fonts[0].replace(/ (Italic|Regular)$/, "")}", sans-serif`;
    }
    const color = this.map.getPaintProperty(LAND, "text-color");
    const width = this.map.getPaintProperty(LAND, "text-halo-width");
    const halo = this.map.getPaintProperty(LAND, "text-halo-color");
    if (typeof color === "string") style.color = color;
    if (typeof width === "number" && typeof halo === "string") style.webkitTextStroke = `${2 * width}px ${halo}`;
  }

  private readonly update = (): void => {
    const map = this.map;
    const latitude = map.getCenter().lat;
    const detail = polarDetail(map.getZoom(), latitude);
    if (this.detail !== detail) {
      this.detail = detail;
      for (const [style, id] of this.layers) {
        map.setFilter(id, ["all", ["==", ["get", "style"], style], ["<=", ["get", "rank"], detail]]);
      }
    }
    const north = latitude > 0;
    this.pole.hidden = detail < 2 || (north ? map.getBounds().getNorth() < 90 : map.getBounds().getSouth() > -90);
    if (this.pole.hidden) return;
    const { x, y } = map.project([0, north ? 90 : -90]);
    const container = map.getContainer();
    this.pole.hidden = !(x >= 0 && y >= 0 && x <= container.clientWidth && y <= container.clientHeight);
    if (this.pole.hidden) return;
    this.pole.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
    const name = t(north ? "polarNorth" : "polarSouth");
    if (this.pole.textContent !== name) this.pole.textContent = name;
  };

  /** Give a placed symbol the same priority over the geographic pole
   * as over a tiled name. Query only when placement has settled. */
  private readonly settle = (): void => {
    this.update();
    if (this.pole.hidden) return;
    const { x, y } = this.map.project([0, this.map.getCenter().lat > 0 ? 90 : -90]);
    const w = this.pole.offsetWidth / 2;
    const h = this.pole.offsetHeight / 2;
    this.pole.hidden = this.map
      .queryRenderedFeatures([
        [x - w, y - h],
        [x + w, y + h],
      ])
      .some((feature) => feature.layer.type === "symbol");
  };

  syncLanguage(): void {
    this.source?.setData(polarPlaces());
    if (this.pole.parentNode) this.update();
  }
}
