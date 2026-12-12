/**
 * The basemap's coast, rewritten on its way in where the vector tiles fall
 * short of the relief beside it.
 *
 * The coastline is the outline of the basemap's land polygons (`basemap.ts`).
 * Two kinds of tile are rewritten (`coasttile.ts`, loaded only for them):
 *
 * - Tiles at high latitude below z6. Protomaps draws the land and the ocean
 *   there from Natural Earth (1:50m to z4, 1:10m at z5) and from OSM only
 *   from z6. Natural Earth is generalised on the ground, and Mercator (the
 *   globe reads the same tiles) magnifies a degree by sec φ: at 70° the
 *   coast is three times coarser on screen than at the equator, against a
 *   hillshade that is not. Such a tile takes its land and its ocean from its
 *   children instead, as many zooms down as Mercator magnifies there
 *   (`borrowDepth`), clipped to each child's square and spliced into the
 *   parent. The coast is drawn from lines beside the land, without the
 *   children's seams.
 *
 * - The bottom row. Antarctica runs off the bottom of the Mercator square,
 *   so the tiles close its polygon along the edge of the tile's buffer, past
 *   85.05°S. On the plane that edge lies outside the tile and is never
 *   painted; on the globe the bottom tile row reaches on into the polar cap,
 *   and the closing edge would be drawn as a circle of coast round the pole.
 *   A land polygon that reaches the edge keeps its fill and is marked open,
 *   and its outline comes back beside it as lines without the segments along
 *   or past the edge, stopping a little short of it.
 *
 * The coastline layer draws those lines in place of the open polygons'
 * outline.
 */

/** The basemap's land layer, whose outline is the coast. */
export const POLAR_COAST_LAYER = "earth";
/** The property that marks a land polygon whose outline is drawn from lines. */
export const OPEN_LAND_PROPERTY = "xue_open";
/** The property that marks those lines. */
export const COAST_PROPERTY = "xue_coast";

/** The coastline layer's filter: land outlines, except the open ones, whose
 * coast is the lines beside them. */
export const COASTLINE_FILTER = [
  "any",
  ["all", ["==", "$type", "Polygon"], ["!has", OPEN_LAND_PROPERTY]],
  ["all", ["==", "$type", "LineString"], ["has", COAST_PROPERTY]],
] as const;

/** The first zoom whose land is OSM's, and the first past Natural Earth's
 * 1:50m: borrowing helps only when it reaches one of them. */
const OSM_ZOOM = 6;
const NE_10M_ZOOM = 5;
/** At most this many zooms down, so a tile waits on 16 children at most. */
const MAX_BORROW = 2;

/** How many zooms down a tile takes its land and ocean from: the whole
 * zooms Mercator magnifies at its middle row (one from 60°, two from
 * 75.5°), as long as that reaches 1:10m or OSM and stops at OSM. */
export function borrowDepth(zoom: number, y: number): number {
  const count = 2 ** zoom;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / count)));
  const magnified = Math.floor(Math.log2(1 / Math.cos(latitude)));
  const depth = Math.min(MAX_BORROW, OSM_ZOOM - zoom, magnified);
  return depth > 0 && zoom + depth >= NE_10M_ZOOM ? depth : 0;
}

/** A child's address and its column and row inside the parent. */
export interface ChildAddress {
  z: number;
  x: number;
  y: number;
  column: number;
  row: number;
}

export function childAddresses(zoom: number, x: number, y: number, depth: number): ChildAddress[] {
  const side = 2 ** depth;
  const children: ChildAddress[] = [];
  for (let row = 0; row < side; row += 1) {
    for (let column = 0; column < side; column += 1) {
      children.push({ z: zoom + depth, x: x * side + column, y: y * side + row, column, row });
    }
  }
  return children;
}

/** A basemap tile with its coast rewritten, or as it came when it needs
 * nothing (or the rewrite fails: the tile as it came is the worst case).
 * The children a tile borrows from are fetched beside it, not after it. */
export async function refineCoast(
  parent: Promise<ArrayBuffer>,
  zoom: number,
  x: number,
  y: number,
  fetchTile: (zoom: number, x: number, y: number) => Promise<ArrayBuffer>,
): Promise<ArrayBuffer> {
  const polar = y === 2 ** zoom - 1;
  const depth = borrowDepth(zoom, y);
  if (!polar && depth === 0) return parent;
  // A child that does not come leaves the parent's own coast.
  const children =
    depth > 0
      ? Promise.all(
          childAddresses(zoom, x, y, depth).map(async (child) => ({
            ...child,
            data: await fetchTile(child.z, child.x, child.y),
          })),
        ).catch(() => null)
      : Promise.resolve(null);
  const module = import("./coasttile").catch(() => null);
  const data = await parent;
  const [tile, borrowed] = await Promise.all([module, children]);
  if (data.byteLength === 0 || !tile) return data;
  try {
    if (borrowed) return tile.borrowCoast(data, borrowed, depth, polar);
  } catch {
    // Fall back to the parent's own coast.
  }
  try {
    // At z0 the one tile is the top row too.
    return polar ? tile.openPolarCoastTile(data, zoom === 0) : data;
  } catch {
    return data;
  }
}
