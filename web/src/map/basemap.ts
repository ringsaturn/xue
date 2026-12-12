// The basemap's style: the Protomaps flavor per theme, the grounds under
// each field, the relief's hillshade and the coastline, and the property
// diff that moves the map onto a fresh build without `map.setStyle`.
import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import type {
  GetResourceResponse,
  Map as MaplibreMap,
  MapOptions,
  RasterDEMTileSource,
  RequestParameters,
} from "maplibre-gl";
import { AJAXError, addProtocol } from "maplibre-gl";
import { type GroundId, variableSpec } from "../data/variables";
import { isGlobeProjection } from "../render/projection";
import { basemapLang } from "../ui/i18n/i18n";
import { isDark, onPaper } from "../ui/theme";
import { lightInk, lightTone } from "../ui/tokens";
import { COASTLINE_FILTER, refineCoast } from "./coast";
import { TERRAIN_ATTRIBUTION, TERRAIN_MESH_SOURCE, TERRAIN_SOURCE } from "./terrain/terrain";
import { TERRAIN_DETAIL_MAX_ZOOM, TERRAIN_DETAIL_TILES, TERRAIN_SHADE_TILES } from "./terrain/terrainprotocol";

interface BasemapTones {
  ocean: string;
  land: string;
  /** Painted behind everything — visible past the coastlines' antialiasing
   * and across the whole canvas until the first tiles arrive. Defaults to
   * `ocean`, which is what a themed slate wants; a layer that leaves the
   * flavor alone names the flavor's own background instead. */
  background?: string;
}

/** Protomaps' data-viz flavor for the light theme: white land, pale grey
 * water, and no landcover tinting the continents — a base that stays out of
 * the data's way. The dark theme keeps the "dark" flavor. */
const LIGHT_FLAVOR = "white";

/** The white flavor's own ground, read from the flavor rather than copied
 * into hexes here: a light-theme layer that takes these tones leaves the
 * basemap exactly as Protomaps drew it. */
const PAPER_GROUND: BasemapTones = {
  ocean: namedFlavor(LIGHT_FLAVOR).water,
  land: namedFlavor(LIGHT_FLAVOR).earth,
  background: namedFlavor(LIGHT_FLAVOR).background,
};

/** The grounds, per theme (`VariableSpec.ground` says which a field takes).
 *
 * On the dark theme each is a slate the field's palette needs: an opaque
 * coat (the temperatures, θe) paints over its ground, so that one is nearly
 * a void; the translucent washes (precipitation, humidity, cloud, CAPE,
 * visibility, the ice and wave fields) composite over theirs, which has to
 * carry the geography and keep the low end of the ramp readable, so it is
 * lighter; the wind's is between; the radiation's and the radar's are their
 * own — radar echoes are small and bright, and the ground stays dark enough
 * for a 5 dBZ edge to read against it. The contour lines are drawn thin
 * over a nearly bare map, which is what a chart looks like: the base
 * carries the geography on its own, so it is the plainest of the set.
 *
 * Light means a light map: every field sits on the same white ground, the
 * translucent ones included, so the page is one sheet rather than paper
 * chrome floating over a dark map. Drizzle, the faintest wind and a 5 dBZ
 * edge read weaker on white than on the dark slate — the accepted cost of
 * one palette serving both themes (see PRECIPITATION_STOPS in palettes.ts).
 * The lines keep a chart stock of their own (`chartStock`): contours are a
 * weather chart, and a chart is drawn on a sheet a step darker than the
 * page. */
const DARK_GROUNDS: Record<GroundId, BasemapTones> = {
  coat: { ocean: "#0b1826", land: "#182c3d" },
  slate: { ocean: "#16344a", land: "#28495f" },
  wind: { ocean: "#0e2131", land: "#1d3849" },
  solar: { ocean: "#0d1b2b", land: "#1c3242" },
  radar: { ocean: "#0c1a26", land: "#1a2f3d" },
  chart: { ocean: "#101f2c", land: "#22384a" },
};

/** The light chart's sheet: two tones of the paper taken toward the ink, the
 * land the darker. Read at each use, since the pair lives in the stylesheet. */
function chartStock(): BasemapTones {
  return { ocean: lightTone(0.86), land: lightTone(0.77) };
}

/** The printed chart's ground, whatever the field: white land and pale blue
 * water, the way a printed weather map reads, so the field and the lines
 * carry the ink. */
const PRINT_GROUND: BasemapTones = { ocean: "#d6e7f2", land: "#ffffff", background: "#ffffff" };

/** The ground under the field on screen. Read at every use rather than
 * once: the theme toggles in place. An unregistered field takes the coat's. */
export function currentBasemapTheme(): BasemapTones {
  if (onPaper) return PRINT_GROUND;
  const id = document.body.dataset.variable;
  const ground = (id === undefined ? null : variableSpec(id)?.ground) ?? "coat";
  if (isDark) return DARK_GROUNDS[ground];
  return ground === "chart" ? chartStock() : PAPER_GROUND;
}

/** Relative luminance of a `#rrggbb` tone. */
export function luminance(color: string): number {
  const value = Number.parseInt(color.slice(1), 16);
  return (0.2126 * ((value >> 16) & 255) + 0.7152 * ((value >> 8) & 255) + 0.0722 * (value & 255)) / 255;
}

/** The coastline drawn as a line of its own. Protomaps has no coastline
 * layer: the coast is only where the `earth` fill meets the `water` fill,
 * and under a translucent field that edge all but disappears (Windy draws
 * its coast as a dark line over the data, which is what the eye expects).
 * A line layer over the `earth` polygons traces their outline — the ocean
 * coast, since lakes are `water` features inside the land — and the tile
 * clip edges fall in the tile buffer, where the renderer never paints. Its
 * width is a style property; its color follows the ground in
 * `applyBasemapInk`, like the boundaries'. */
export const COASTLINE_LAYER = "coastline";

/** Coastline width in CSS px by zoom: a hairline would vanish under the
 * data at the global view, and past the regional scale the coast stays a
 * line rather than growing into an edge. */
const COASTLINE_WIDTH: NonNullable<NonNullable<LineLayer["paint"]>["line-width"]> = [
  "interpolate",
  ["linear"],
  ["zoom"],
  0,
  0.9,
  4,
  1.3,
  8,
  1.8,
];

/** The flavor draws rivers in the water's own color and under the fields, so
 * they vanish on the land's pale or slate tones and entirely under an opaque
 * field. They go over the fields with the coast instead, in an ink of their
 * own that `applyBasemapInk` sets. The tiles carry river lines from z9 only. */
export const RIVER_LAYER = "water_river";

const WATERWAY_LABEL_LAYER = "water_waterway_label";

/** Named rivers from the regional scale; the streams keep the flavor's z13. */
const RIVER_LABEL_MIN_ZOOM = 10;
const STREAM_LABEL_MIN_ZOOM = 13;

/** River width in CSS px by zoom: thinner than the coast, and capped well below
 * the flavor's 12 px so it stays a line over the data at a city zoom. */
const RIVER_WIDTH: NonNullable<NonNullable<LineLayer["paint"]>["line-width"]> = [
  "interpolate",
  ["linear"],
  ["zoom"],
  9,
  0.6,
  12,
  1.4,
  16,
  3,
];

/** Protomaps hosted basemap (real coastlines, waterways, boundaries and
 * labels). The forecast layers insert themselves before this layer — the
 * coastline, which sits just under the boundaries — keeping the coast, the
 * boundaries and the place labels legible above the data. */
export const FORECAST_ANCHOR_LAYER = COASTLINE_LAYER;

/** The relief drawn a second time, over the filled fields and under their
 * lines: an opaque fill (the 2 m temperature) would otherwise bury the
 * hillshade beneath it. The fills go in under this layer, everything else
 * under the coastline above it. */
export const RELIEF_OVER_FIELDS_LAYER = "hillshade_over_fields";

/** Where a filled field (the fill slot, its mosaic members, the derived
 * tints) is inserted: under the relief that shades it. */
export const FIELD_ANCHOR_LAYER = RELIEF_OVER_FIELDS_LAYER;

// A Protomaps key is bound to the origins it serves, so a page that builds
// this shell on its own host brings its own (`VITE_PROTOMAPS_KEY`).
const PROTOMAPS_KEY = import.meta.env.VITE_PROTOMAPS_KEY || "249bb192fefe0a77";

// A self-hosted shell can point the basemap at its own mirror: the vector
// tile template (`VITE_BASEMAP_TILES`) and the root holding Protomaps'
// `fonts/` and `sprites/` (`VITE_BASEMAP_ASSETS`), both absolute.
const BASEMAP_TILES =
  import.meta.env.VITE_BASEMAP_TILES || `https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=${PROTOMAPS_KEY}`;

const BASEMAP_ASSETS = import.meta.env.VITE_BASEMAP_ASSETS || "https://protomaps.github.io/basemaps-assets";

/** The vector tiles reach the map through this protocol, which fetches
 * them from `BASEMAP_TILES` and rewrites the coast of the tiles that need
 * it (`coast.ts`): high latitudes below z6, and the globe's southern rim. */
const BASEMAP_PROTOCOL = "basemap";
const BASEMAP_ADDRESS = new RegExp(`^${BASEMAP_PROTOCOL}://(\\d+)/(\\d+)/(\\d+)$`);

async function fetchBasemapTile(z: number, x: number, y: number, signal: AbortSignal): Promise<Response> {
  const url = BASEMAP_TILES.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  const response = await fetch(url, { signal });
  if (!response.ok) throw new AJAXError(response.status, response.statusText, url, await response.blob());
  return response;
}

async function loadBasemapTile(
  params: RequestParameters,
  abortController: AbortController,
): Promise<GetResourceResponse<ArrayBuffer>> {
  const match = BASEMAP_ADDRESS.exec(params.url);
  if (!match) throw new Error(`not a basemap tile address: ${params.url}`);
  const [z, x, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const { signal } = abortController;
  const response = fetchBasemapTile(z, x, y, signal);
  const fetchChild = async (cz: number, cx: number, cy: number) =>
    (await fetchBasemapTile(cz, cx, cy, signal)).arrayBuffer();
  const [head, data] = await Promise.all([
    response,
    refineCoast(
      response.then((parent) => parent.arrayBuffer()),
      z,
      x,
      y,
      fetchChild,
    ),
  ]);
  return {
    data,
    cacheControl: head.headers.get("cache-control"),
    expires: head.headers.get("expires"),
  };
}

/** Before a map is built from `buildBasemapStyle`. */
export function registerBasemapProtocol(): void {
  addProtocol(BASEMAP_PROTOCOL, loadBasemapTile);
}

/** The hillshade's tiles for the map's projection: on the globe the polar
 * rows eased level (`polarrelief.ts`), whose last texel row MapLibre's cap
 * stretches to the pole; on the plane, where no cap is drawn, the tiles as
 * they are, as the style builds them. Swapping the address reloads the
 * source, which a switch of projection redraws anyway. */
export function syncHillshadeTiles(map: MaplibreMap): void {
  const source = map.getSource<RasterDEMTileSource>(TERRAIN_SOURCE);
  if (!source) return;
  const tiles = isGlobeProjection(map) ? TERRAIN_SHADE_TILES : TERRAIN_DETAIL_TILES;
  if (source.tiles?.[0] === tiles[0]) return;
  source.setTiles(tiles);
}

/** Keep the hillshade's tiles on the projection (`syncHillshadeTiles`). */
export function followProjectionWithHillshade(map: MaplibreMap): void {
  map.on("projectiontransition", () => syncHillshadeTiles(map));
  map.on("style.load", () => syncHillshadeTiles(map));
  syncHillshadeTiles(map);
}

// maplibre-gl 6 does not re-export the style-spec types; take the style
// object's type from the map options that consume it.
export type BasemapStyle = Exclude<MapOptions["style"], string | undefined>;
type LineLayer = Extract<BasemapStyle["layers"][number], { type: "line" }>;
type HillshadeLayer = Extract<BasemapStyle["layers"][number], { type: "hillshade" }>;
type HillshadePaint = NonNullable<HillshadeLayer["paint"]>;

/** The relief, drawn as a hillshade under the fields. The source and the
 * readout's own sampler live in `terrain.ts`, the tiles' coverage past z12 in
 * `terrainprotocol.ts`; this is the style's half of the set.
 *
 * `maxzoom` is the deepest regional archive's, not left to the TileJSON,
 * which names none. The protocol answers 404 locally wherever no archive
 * reaches a tile's zoom — most of the world, China included — and MapLibre
 * then overzooms the z12 tile, which costs sharpness and no requests. */
export const TERRAIN_LAYER = "hillshade";

/** The relief's ink, per ground. On paper the shadow is the chart's own warm
 * brown and the highlight is paper white; on the dark grounds both steps hug
 * the land tone, so the relief reads as texture rather than as a light
 * source. The alpha lives in the colors — MapLibre mixes the pair by aspect
 * and the shade's alpha scales the result — which keeps the field and the
 * place labels legible where they cross a slope. */
const HILLSHADE_INK: Record<"light" | "dark", HillshadePaint> = {
  light: {
    "hillshade-shadow-color": "rgba(107, 92, 66, 0.5)",
    "hillshade-highlight-color": "rgba(255, 255, 255, 0.45)",
    "hillshade-accent-color": "rgba(138, 122, 92, 0.3)",
    "hillshade-exaggeration": 0.35,
  },
  dark: {
    "hillshade-shadow-color": "rgba(0, 0, 0, 0.55)",
    "hillshade-highlight-color": "rgba(143, 168, 191, 0.38)",
    "hillshade-accent-color": "rgba(0, 0, 0, 0.3)",
    "hillshade-exaggeration": 0.25,
  },
};

export function hillshadePaint(darkGround: boolean): HillshadePaint {
  return HILLSHADE_INK[darkGround ? "dark" : "light"];
}

/** The relief's ink over the fields. Neutral rather than the ground's hue,
 * since it lands on the palette's colors and not on the land, and lighter
 * than the ground's, so a value keeps its color on a slope. */
const HILLSHADE_OVER_FIELDS_INK: Record<"light" | "dark", HillshadePaint> = {
  light: {
    "hillshade-shadow-color": "rgba(30, 24, 16, 0.38)",
    "hillshade-highlight-color": "rgba(255, 255, 255, 0.3)",
    "hillshade-accent-color": "rgba(30, 24, 16, 0.18)",
    "hillshade-exaggeration": 0.35,
  },
  dark: {
    "hillshade-shadow-color": "rgba(0, 0, 0, 0.45)",
    "hillshade-highlight-color": "rgba(255, 255, 255, 0.22)",
    "hillshade-accent-color": "rgba(0, 0, 0, 0.2)",
    "hillshade-exaggeration": 0.3,
  },
};

export function hillshadeOverFieldsPaint(darkGround: boolean): HillshadePaint {
  return HILLSHADE_OVER_FIELDS_INK[darkGround ? "dark" : "light"];
}

/** Which of the two relief layers draws. On the flat map the one over the
 * fields does, and the one under them steps aside so a translucent field
 * (clear air in a rain map) is not shaded twice. Over the 3D relief the
 * field shader shades itself (layer.ts `surfaceShade`), so the ground's own
 * hillshade comes back and the one over the fields goes. */
export function syncReliefLayers(map: MaplibreMap): void {
  const draped = map.getTerrain() !== null;
  if (map.getLayer(TERRAIN_LAYER)) map.setLayoutProperty(TERRAIN_LAYER, "visibility", draped ? "visible" : "none");
  if (map.getLayer(RELIEF_OVER_FIELDS_LAYER))
    map.setLayoutProperty(RELIEF_OVER_FIELDS_LAYER, "visibility", draped ? "none" : "visible");
}

export function buildBasemapStyle(): BasemapStyle {
  const theme = currentBasemapTheme();
  const darkGround = luminance(theme.ocean) < 0.5;
  const flavorName = isDark ? "dark" : LIGHT_FLAVOR;
  const flavor = {
    ...namedFlavor(flavorName),
    background: theme.background ?? theme.ocean,
    water: theme.ocean,
    earth: theme.land,
  };
  return {
    version: 8,
    glyphs: `${BASEMAP_ASSETS}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${BASEMAP_ASSETS}/sprites/v4/${flavorName}`,
    sources: {
      // Inline tile URLs (no TileJSON fetch) so the shell still boots — dark
      // ocean, no basemap — when api.protomaps.com is unreachable.
      protomaps: {
        type: "vector",
        tiles: [`${BASEMAP_PROTOCOL}://{z}/{x}/{y}`],
        maxzoom: 15,
        attribution: "Protomaps © OpenStreetMap contributors",
      },
      // The relief is inline too, and for the same reason: a TileJSON round
      // trip in front of the first paint buys nothing the constants above
      // do not already say.
      [TERRAIN_SOURCE]: {
        type: "raster-dem",
        tiles: TERRAIN_DETAIL_TILES,
        encoding: "terrarium",
        maxzoom: TERRAIN_DETAIL_MAX_ZOOM,
        attribution: TERRAIN_ATTRIBUTION,
      },
      [TERRAIN_MESH_SOURCE]: {
        type: "raster-dem",
        tiles: TERRAIN_DETAIL_TILES,
        encoding: "terrarium",
        maxzoom: TERRAIN_DETAIL_MAX_ZOOM,
      },
    },
    // The flavor's landcover layer repaints the whole landmass in its own
    // near-black tones, defeating the per-variable earth color — drop it so
    // land stays a flat themed slate under the data.
    // Basemap labels follow the UI locale.
    layers: withoutHiddenLayers(
      withRivers(
        withReliefOverFields(
          withCoastline(
            withHillshade(
              quietedUnderData(
                basemapLayers("protomaps", flavor, { lang: basemapLang }).filter((layer) => layer.id !== "landcover"),
              ),
              hillshadePaint(darkGround),
            ),
          ),
          hillshadeOverFieldsPaint(darkGround),
        ),
      ),
      BASEMAP_HIDDEN,
    ),
  };
}

/** What a build leaves off the basemap: `VITE_BASEMAP_HIDE`, comma-separated,
 * `labels` for every name on it (and the peaks) and `boundaries` for the
 * borders. In the style the map first draws, so neither ever shows. */
export function parseBasemapHidden(value: string | undefined): ReadonlySet<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  );
}

// `?.`: Playwright specs import this module outside Vite, where `env` is unset.
const BASEMAP_HIDDEN = parseBasemapHidden(import.meta.env?.VITE_BASEMAP_HIDE);

/** Whether this build draws the basemap's names, the peaks among them. */
export function basemapLabelsShown(): boolean {
  return !BASEMAP_HIDDEN.has("labels");
}

/** Hidden, not dropped: other layers are placed relative to these ids. */
export function withoutHiddenLayers(
  layers: BasemapStyle["layers"],
  hidden: ReadonlySet<string>,
): BasemapStyle["layers"] {
  return layers.map((layer) => {
    const hide =
      (hidden.has("labels") && layer.type === "symbol") ||
      (hidden.has("boundaries") && layer.id.startsWith("boundaries"));
    if (!hide) return layer;
    return {
      ...layer,
      layout: { ...(layer as { layout?: object }).layout, visibility: "none" },
    } as BasemapStyle["layers"][number];
  });
}

/** The relief, inserted just above the land fill. Everything the flavor puts
 * over the ground — landuse, waterways, roads and their casings, boundaries,
 * labels — then draws on top of it, and the forecast layers insert above all
 * of those (before the coastline). Putting it lower would bury it under the
 * opaque `earth` fill; putting it higher would run it over the roads. */
function withHillshade(layers: BasemapStyle["layers"], paint: HillshadePaint): BasemapStyle["layers"] {
  const hillshade: BasemapStyle["layers"][number] = {
    id: TERRAIN_LAYER,
    type: "hillshade",
    source: TERRAIN_SOURCE,
    paint,
  };
  const at = layers.findIndex((layer) => layer.id === "earth");
  if (at < 0) throw new Error("basemap style has no earth layer");
  return [...layers.slice(0, at + 1), hillshade, ...layers.slice(at + 1)];
}

/** The flavor's street-level detail, toned down so a field stays the
 * picture at a city zoom. The finest grids (the 0.005° JMA nowcast) earn
 * zoom 12, where a flavor draws every street, the building footprints and
 * the landuse fills; under a translucent field the street grid reads as
 * bright patches over the data and the bridges and major roads as white
 * bars across it. Buildings are dropped outright — a weather map has no
 * use for footprints — and the roads keep a fraction of their opacity,
 * the major ones more so the eye still has the arterials to hold on to.
 * Water, coast, boundaries and labels are untouched. */
function quietedUnderData(layers: BasemapStyle["layers"]): BasemapStyle["layers"] {
  return layers.flatMap((layer) => {
    if (layer.id === "buildings") return [];
    if (layer.type === "line" && layer.id.startsWith("roads_")) {
      const arterial = /highway|major/.test(layer.id);
      return [{ ...layer, paint: { ...layer.paint, "line-opacity": arterial ? 0.55 : 0.3 } }];
    }
    if (layer.type === "fill" && layer.id.startsWith("landuse_")) {
      return [{ ...layer, paint: { ...layer.paint, "fill-opacity": 0.5 } }];
    }
    return [layer];
  });
}

/** The flavor's layers with the coastline inserted just under the country
 * boundaries, so the two read as one set of lines over the data. */
function withCoastline(layers: BasemapStyle["layers"]): BasemapStyle["layers"] {
  const coastline: BasemapStyle["layers"][number] = {
    id: COASTLINE_LAYER,
    type: "line",
    source: "protomaps",
    "source-layer": "earth",
    filter: COASTLINE_FILTER as unknown as LineLayer["filter"],
    layout: { "line-join": "round", "line-cap": "round" },
    // The color is the ground's ink, set by `applyBasemapInk`; this is only
    // what the layer carries until the style has loaded.
    paint: { "line-color": lightInk(0.6), "line-width": COASTLINE_WIDTH },
  };
  const at = layers.findIndex((layer) => layer.id === "boundaries_country");
  if (at < 0) throw new Error("basemap style has no boundaries_country layer");
  return [...layers.slice(0, at), coastline, ...layers.slice(at)];
}

/** The relief over the fields, just under the coastline: the fills insert
 * under it, the lines and particles over it. */
function withReliefOverFields(layers: BasemapStyle["layers"], paint: HillshadePaint): BasemapStyle["layers"] {
  const relief: BasemapStyle["layers"][number] = {
    id: RELIEF_OVER_FIELDS_LAYER,
    type: "hillshade",
    source: TERRAIN_SOURCE,
    paint,
  };
  const at = layers.findIndex((layer) => layer.id === COASTLINE_LAYER);
  if (at < 0) throw new Error("basemap style has no coastline layer");
  return [...layers.slice(0, at), relief, ...layers.slice(at)];
}

/** The rivers moved just over the coastline, which is where the fields stop,
 * and the river names brought forward from the flavor's z13. */
export function withRivers(layers: BasemapStyle["layers"]): BasemapStyle["layers"] {
  const flavorRiver = layers.find((layer) => layer.id === RIVER_LAYER);
  if (flavorRiver?.type !== "line") throw new Error("basemap style has no river layer");
  const river: BasemapStyle["layers"][number] = {
    ...flavorRiver,
    // The unnamed lines include the connectors mapped across lakes, fans of
    // straight segments the flavor hides by drawing them in the water's color.
    // Over the field they would show, and no style can clip them to the land.
    filter: ["all", flavorRiver.filter ?? true, ["has", "name"]] as typeof flavorRiver.filter,
    layout: { ...flavorRiver.layout, "line-join": "round", "line-cap": "round" },
    // The color is the ground's ink, set by `applyBasemapInk`; this is only
    // what the layer carries until the style has loaded. One value for every
    // build, so the style diff never undoes the ink.
    paint: { ...flavorRiver.paint, "line-color": "rgba(40, 110, 170, 0.6)", "line-width": RIVER_WIDTH },
  };
  const rest = layers
    .filter((layer) => layer.id !== RIVER_LAYER)
    .map((layer) =>
      layer.id === WATERWAY_LABEL_LAYER
        ? ({
            ...layer,
            minzoom: RIVER_LABEL_MIN_ZOOM,
            filter: [
              "any",
              ["==", ["get", "kind"], "river"],
              ["all", ["==", ["get", "kind"], "stream"], [">=", ["zoom"], STREAM_LABEL_MIN_ZOOM]],
            ],
          } as BasemapStyle["layers"][number])
        : layer,
    );
  const at = rest.findIndex((layer) => layer.id === COASTLINE_LAYER);
  if (at < 0) throw new Error("basemap style has no coastline layer");
  return [...rest.slice(0, at + 1), river, ...rest.slice(at + 1)];
}

type StyleProperties = Record<string, unknown> | undefined;
export type PaintName = Parameters<MaplibreMap["setPaintProperty"]>[1];
export type PaintValue = Parameters<MaplibreMap["setPaintProperty"]>[2];
type LayoutName = Parameters<MaplibreMap["setLayoutProperty"]>[1];
type LayoutValue = Parameters<MaplibreMap["setLayoutProperty"]>[2];

/** Apply every property of `next` that differs from `before`, and reset the
 * ones `next` no longer has. */
function diffStyleProperties(
  before: StyleProperties,
  next: StyleProperties,
  set: (name: string, value: unknown) => void,
): void {
  for (const name of new Set([...Object.keys(before ?? {}), ...Object.keys(next ?? {})])) {
    const previous = before?.[name];
    const value = next?.[name];
    if (JSON.stringify(previous) !== JSON.stringify(value)) set(name, value);
  }
}

/** Apply the difference between the style the map carries and a fresh
 * build, property by property, plus the flavor's sprite. */
export function applyBasemapStyleDiff(target: MaplibreMap, applied: BasemapStyle, next: BasemapStyle): void {
  if (next.sprite !== applied.sprite && typeof next.sprite === "string") target.setSprite(next.sprite);
  const previous = new Map(applied.layers.map((layer) => [layer.id, layer]));
  for (const layer of next.layers) {
    const before = previous.get(layer.id);
    if (!before || !target.getLayer(layer.id)) continue;
    const id = layer.id;
    const paintBefore = (before as { paint?: StyleProperties }).paint;
    const paintNext = (layer as { paint?: StyleProperties }).paint;
    const layoutBefore = (before as { layout?: StyleProperties }).layout;
    const layoutNext = (layer as { layout?: StyleProperties }).layout;
    // The names come from the style itself; the typed overloads only know
    // the property names written out in the spec.
    diffStyleProperties(paintBefore, paintNext, (name, value) =>
      target.setPaintProperty(id, name as PaintName, value as PaintValue),
    );
    diffStyleProperties(layoutBefore, layoutNext, (name, value) =>
      target.setLayoutProperty(id, name as LayoutName, value as LayoutValue),
    );
    const filterBefore = (before as { filter?: unknown }).filter;
    const filterNext = (layer as { filter?: unknown }).filter;
    if (JSON.stringify(filterBefore) !== JSON.stringify(filterNext)) {
      target.setFilter(id, filterNext as Parameters<MaplibreMap["setFilter"]>[1]);
    }
  }
}
