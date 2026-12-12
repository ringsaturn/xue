import type { GetResourceResponse, RequestParameters } from "maplibre-gl";
import { AJAXError, addProtocol } from "maplibre-gl";
import { TERRAIN_MAX_ZOOM, terrainTileUrl, terrariumElevation } from "./terrain";
import { TERRAIN_COVERAGE_CELL_ZOOM, TERRAIN_COVERAGE_CELLS } from "./terraincoverage";

/**
 * The relief the map draws, past the planet's z12 wherever Mapterhorn has a
 * regional archive (Japan, Europe, North America, New Zealand … to z16–18).
 *
 * The sources ask for tiles through this protocol instead of the HTTPS
 * template. A tile inside a covered zoom-6 cell, or any tile at z12 and
 * above it, is fetched as is; anywhere else the handler answers 404 without
 * touching the network. A 404 is the one error MapLibre takes quietly: no
 * error event, and the tile manager draws the nearest loaded parent in its
 * place — the overzoomed z12 tile the map showed before. Inside a covered
 * cell a tile the archive lacks (open sea, the edge of a national survey)
 * comes back 404 from Mapterhorn itself and falls back the same way.
 *
 * Only the map's sources go through here. The pin's readout and the shadow
 * worker read the global z12 tiles directly (`terrain.ts`), so their numbers
 * do not change with where a regional survey happens to end.
 */

const TERRAIN_PROTOCOL = "mapterhorn";
export const TERRAIN_DETAIL_TILES = [`${TERRAIN_PROTOCOL}://{z}/{x}/{y}`];
export const GLOBE_SHADE_TILES = [`${TERRAIN_PROTOCOL}://{z}/{x}/{y}/shade`];

let deepestZoomByCell: Map<string, number> | null = null;

function coverage(): Map<string, number> {
  if (deepestZoomByCell) return deepestZoomByCell;
  deepestZoomByCell = new Map();
  for (const entry of TERRAIN_COVERAGE_CELLS.split(",")) {
    const [x, y, zoom] = entry.split("/");
    deepestZoomByCell.set(`${x}/${y}`, Number(zoom));
  }
  return deepestZoomByCell;
}

/** The deepest zoom any cell reaches: the sources' `maxzoom`. MapLibre asks
 * no deeper than the camera needs, so the ceiling costs nothing where the
 * view stops short of it. */
export const TERRAIN_DETAIL_MAX_ZOOM = Math.max(
  TERRAIN_MAX_ZOOM,
  ...TERRAIN_COVERAGE_CELLS.split(",").map((entry) => Number(entry.split("/")[2])),
);

/** Whether Mapterhorn publishes a tile at this address: everywhere to the
 * planet's ceiling, past it only inside a cell whose archive goes that deep. */
export function terrainTileCovered(zoom: number, x: number, y: number): boolean {
  if (zoom <= TERRAIN_MAX_ZOOM) return true;
  const shift = zoom - TERRAIN_COVERAGE_CELL_ZOOM;
  const deepest = coverage().get(`${x >> shift}/${y >> shift}`);
  return deepest !== undefined && zoom <= deepest;
}

const ADDRESS = new RegExp(`^${TERRAIN_PROTOCOL}://(\\d+)/(\\d+)/(\\d+)(/shade)?$`);

/** MapLibre stretches the last shaded texel across the whole polar fan.
 * Give its 3x3 slope stencil a level edge, easing into it over the last
 * few rows. All longitudes must meet at the same level, even across
 * tile boundaries. Only the hillshade's private copy goes through here. */
export function levelShadeEdge(data: Uint8ClampedArray, width: number, south: boolean): void {
  const height = data.length / (4 * width);
  const rows = Math.min(48, Math.floor(height / 2));
  for (let row = 0; row < rows; row++) {
    const t = Math.max(0, row - 3) / Math.max(1, rows - 3);
    const weight = t * t * (3 - 2 * t);
    const offset = (south ? height - 1 - row : row) * width;
    for (let x = 0; x < width; x++) {
      const i = 4 * (offset + x);
      const meters = terrariumElevation(data[i]!, data[i + 1]!, data[i + 2]!);
      const code = Math.round((32768 + meters * weight) * 256);
      data[i] = code >> 16;
      data[i + 1] = (code >> 8) & 255;
      data[i + 2] = code & 255;
    }
  }
}

async function shadeTile(bytes: ArrayBuffer, y: number, last: number): Promise<ImageBitmap | ArrayBuffer> {
  if ((y !== 0 && y !== last) || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined")
    return bytes;
  const image = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: "none" });
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return image;
  ctx.drawImage(image, 0, 0);
  image.close();
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (y === 0) levelShadeEdge(pixels.data, canvas.width, false);
  if (y === last) levelShadeEdge(pixels.data, canvas.width, true);
  ctx.putImageData(pixels, 0, 0);
  return canvas.transferToImageBitmap();
}

async function loadTerrainTile(
  params: RequestParameters,
  abortController: AbortController,
): Promise<GetResourceResponse<ArrayBuffer | ImageBitmap>> {
  const match = ADDRESS.exec(params.url);
  if (!match) throw new Error(`not a terrain tile address: ${params.url}`);
  const [zoom, x, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const url = terrainTileUrl(zoom, x, y);
  if (!terrainTileCovered(zoom, x, y)) throw new AJAXError(404, "Not Found", url, new Blob());
  const response = await fetch(url, { signal: abortController.signal });
  if (!response.ok) throw new AJAXError(response.status, response.statusText, url, await response.blob());
  const bytes = await response.arrayBuffer();
  return {
    data: match[4] ? await shadeTile(bytes, y, 2 ** zoom - 1) : bytes,
    cacheControl: response.headers.get("cache-control"),
    expires: response.headers.get("expires"),
  };
}

export function registerTerrainProtocol(): void {
  addProtocol(TERRAIN_PROTOCOL, loadTerrainTile);
}
