/**
 * The hillshade's polar rim, made level.
 *
 * On the globe MapLibre closes each pole with a cap that stretches the top
 * (bottom) tile row's last texel row to the pole along every meridian. A
 * hillshade texel there is the light on the slope at the rim, and over
 * Antarctica that slope changes from texel to texel: stretched, it draws a
 * fan of light and dark spokes across the cap.
 *
 * Worse, Mapterhorn's data stops at 85°: the rows between there and the
 * Mercator rim at 85.05° hold 0 m, a cliff of some three kilometres under
 * the Antarctic plateau that shades the whole cap dark.
 *
 * On the globe the hillshade source reads its polar tiles through this
 * instead (the flat map, which draws no cap, keeps the tiles as they are):
 * the rows past 85° take the last row of data, and the rows next to the rim ease
 * into a level edge, so the rim's slope across the edge is nil and its
 * shading turns only slowly round the cap. Only the copy the hillshade
 * draws is changed. The 3D terrain, the altitude correction and the pin
 * read the original tiles (`terrain.ts`, the mesh source).
 */

import { latitudeOf } from "../../render/mercator";
import { DEM_DATA_LATITUDE } from "../../render/projection";
import { terrariumElevation } from "./terrain";

/** Rows (of a 512 px tile) over which the relief eases into the level
 * edge, and how many rows at the edge are held level outright: a hillshade
 * texel reads its neighbours, so one level row would still see the slope
 * behind it. */
const EASE_ROWS = 24;
const LEVEL_ROWS = 3;
/** Half the window (in columns of a 512 px tile) the rim's height is
 * averaged over along the rim. The rim keeps the land's broad rise and fall,
 * whose light turns slowly round the cap, and loses the ridges and valleys
 * whose light is the spokes. Easing into one height for the whole tile
 * would instead cut a ramp into the relief wherever the rim is above or
 * below its mean, and shade a ring round the cap. */
const RIM_RADIUS = 48;

/** The rim's height along a polar edge: the edge row, as a running mean of
 * `radius` columns either side (fewer at the tile's ends). */
export function rimHeights(row: Float32Array, radius: number): Float32Array {
  const size = row.length;
  const prefix = new Float64Array(size + 1);
  for (let column = 0; column < size; column += 1) prefix[column + 1] = prefix[column]! + row[column]!;
  const rim = new Float32Array(size);
  for (let column = 0; column < size; column += 1) {
    const from = Math.max(0, column - radius);
    const to = Math.min(size, column + radius + 1);
    rim[column] = (prefix[to]! - prefix[from]!) / (to - from);
  }
  return rim;
}

/** How many rows of a polar tile, counted from its polar edge, reach past
 * the DEM's data: a row any part of which lies beyond 85° is a blend of
 * data and the 0 m past it. */
export function rowsPastData(zoom: number, tileY: number, size: number, north: boolean): number {
  let rows = 0;
  for (let distance = 0; distance < size; distance += 1) {
    const outer = north ? distance : size - distance;
    const latitude = latitudeOf((tileY + outer / size) / 2 ** zoom);
    if (Math.abs(latitude) <= DEM_DATA_LATITUDE) break;
    rows += 1;
  }
  return rows;
}

/** Ease the rows next to a polar edge of a square heightfield (row-major,
 * north row first) into the rim's height (`rimHeights`), in place. The
 * `missing` rows at the edge, past the data, take the first row of data;
 * the rows next to them hold the rim outright, so the slope across the
 * edge is nil and the slope along it gentle. A tile with no row of data
 * is left as it is. */
export function easePolarEdge(heights: Float32Array, size: number, north: boolean, missing = 0): void {
  if (missing >= size) return;
  const scale = size / 512;
  const ease = Math.max(2, Math.round(EASE_ROWS * scale));
  const level = Math.max(1, Math.round(LEVEL_ROWS * scale));
  const rowAt = (distance: number) => (north ? distance : size - 1 - distance);
  const data = rowAt(missing) * size;
  for (let distance = 0; distance < missing; distance += 1) {
    heights.copyWithin(rowAt(distance) * size, data, data + size);
  }
  const rim = rimHeights(heights.slice(data, data + size), Math.max(1, Math.round(RIM_RADIUS * scale)));
  for (let distance = 0; distance < Math.min(missing + ease, size); distance += 1) {
    const from = distance - missing;
    const t = from < level ? 1 : 1 - (from - level) / (ease - level);
    const weight = t * t * (3 - 2 * t);
    const start = rowAt(distance) * size;
    for (let column = 0; column < size; column += 1) {
      const at = start + column;
      heights[at] = heights[at]! + (rim[column]! - heights[at]!) * weight;
    }
  }
}

/** Terrarium bytes for a height in metres (`terrariumElevation`'s inverse). */
export function terrariumBytes(elevation: number): [number, number, number] {
  const value = Math.min(65535.996, Math.max(0, elevation + 32768));
  const whole = Math.floor(value);
  return [whole >> 8, whole & 255, Math.floor((value - whole) * 256)];
}

/** Whether this browser can decode and re-encode a tile off the DOM. */
function canRewrite(): boolean {
  return typeof OffscreenCanvas !== "undefined" && typeof createImageBitmap === "function";
}

/** A polar Terrarium tile with its rim eased level, as an ImageBitmap,
 * which MapLibre's image request takes from a protocol as it is (no PNG to
 * encode here and decode again there); or the tile's bytes as they came
 * where the browser cannot redraw it or decoding fails: the spokes come
 * back there, nothing else changes. */
export async function levelPolarTile(
  data: ArrayBuffer,
  zoom: number,
  tileY: number,
  north: boolean,
): Promise<ArrayBuffer | ImageBitmap> {
  if (!canRewrite()) return data;
  try {
    const bitmap = await createImageBitmap(new Blob([data]), {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none",
    });
    const { width, height } = bitmap;
    if (width !== height) {
      bitmap.close();
      return data;
    }
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) {
      bitmap.close();
      return data;
    }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const image = context.getImageData(0, 0, width, height);
    const pixels = image.data;
    const heights = new Float32Array(width * height);
    for (let at = 0; at < heights.length; at += 1) {
      heights[at] = terrariumElevation(pixels[at * 4]!, pixels[at * 4 + 1]!, pixels[at * 4 + 2]!);
    }
    easePolarEdge(heights, width, north, rowsPastData(zoom, tileY, width, north));
    for (let at = 0; at < heights.length; at += 1) {
      const [red, green, blue] = terrariumBytes(heights[at]!);
      pixels[at * 4] = red;
      pixels[at * 4 + 1] = green;
      pixels[at * 4 + 2] = blue;
      pixels[at * 4 + 3] = 255;
    }
    return await createImageBitmap(image, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  } catch {
    return data;
  }
}
