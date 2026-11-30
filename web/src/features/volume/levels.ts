// What the page knows of a volume bundle without drawing it: which levels
// it stacks, and which cells a close-up holds. Kept apart from the layer
// (`volume.ts`), which the page loads only when a volume is first drawn.

import type { BundleVariable } from "../../data/manifest";

export { VOLUME_BUNDLE_LEVELS } from "../../data/manifest";

/** The levels of a volume bundle: its variables in bundle order, which the
 * encoders write bottom to top, with each one's altitude in metres. */
export interface VolumeLevels {
  variables: BundleVariable[];
  altitudes: number[];
}

/** The levels of a bundle every variable of which is one altitude of one
 * quantity — the same parameter on a "specific altitude above mean sea
 * level" surface (GRIB2 type 102), ascending, on a linear codebook — or
 * null for anything else. */
export function volumeLevels(variables: readonly BundleVariable[]): VolumeLevels | null {
  const first = variables[0]?.parameter;
  if (variables.length < 2 || !first) return null;
  const altitudes: number[] = [];
  for (const variable of variables) {
    const parameter = variable.parameter;
    if (
      !parameter ||
      variable.quantization.type !== "linear" ||
      parameter.discipline !== first.discipline ||
      parameter.parameterCategory !== first.parameterCategory ||
      parameter.parameterNumber !== first.parameterNumber ||
      parameter.typeOfFirstFixedSurface !== 102 ||
      parameter.scaledValueOfFirstFixedSurface === null ||
      parameter.scaleFactorOfFirstFixedSurface === null
    ) {
      return null;
    }
    const altitude = parameter.scaledValueOfFirstFixedSurface / 10 ** parameter.scaleFactorOfFirstFixedSurface;
    if (altitudes.length > 0 && altitude <= altitudes[altitudes.length - 1]!) return null;
    altitudes.push(altitude);
  }
  return { variables: [...variables], altitudes };
}

/** A rectangle of grid cells: the part of the grid a close-up holds. */
export interface GridRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The cells a set of tile rectangles covers (inclusive tile indices, the
 * decoder's shape), as one rectangle clipped to the grid, or null for none
 * — the whole plane. */
export function tileRegion(
  rects: readonly { firstColumn: number; firstRow: number; lastColumn: number; lastRow: number }[] | null,
  tile: { tileWidth: number; tileHeight: number },
  width: number,
  height: number,
): GridRegion | null {
  if (!rects || rects.length === 0) return null;
  const firstColumn = Math.min(...rects.map((rect) => rect.firstColumn));
  const firstRow = Math.min(...rects.map((rect) => rect.firstRow));
  const lastColumn = Math.max(...rects.map((rect) => rect.lastColumn));
  const lastRow = Math.max(...rects.map((rect) => rect.lastRow));
  const x = firstColumn * tile.tileWidth;
  const y = firstRow * tile.tileHeight;
  const right = Math.min(width, (lastColumn + 1) * tile.tileWidth);
  const bottom = Math.min(height, (lastRow + 1) * tile.tileHeight);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}
