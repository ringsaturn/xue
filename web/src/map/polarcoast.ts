/**
 * The coast at the globe's southern rim.
 *
 * The coastline is the outline of the basemap's land polygons (`basemap.ts`).
 * Antarctica runs off the bottom of the Mercator square, so the vector
 * tiles close its polygon along the edge of the tile's buffer, past 85.05°S.
 * On the plane that edge lies outside the tile and is never painted; on the
 * globe the bottom tile row reaches on into the polar cap, and the closing
 * edge is drawn as a circle of coast round the pole.
 *
 * The bottom row's tiles are rewritten on their way in (`polarcoasttile.ts`,
 * loaded only for them): a land polygon that reaches the edge keeps its fill
 * and is marked open, and its outline comes back beside it as lines without
 * the segments along or past the edge, stopping a little short of it. The
 * coastline layer draws those lines in place of the open polygons' outline.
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

/** A basemap tile with its land opened at the southern rim, or as it came
 * when the tile is not in the bottom row (or the conversion fails, which
 * brings back the circle and nothing worse). */
export async function openPolarCoast(data: ArrayBuffer, zoom: number, y: number): Promise<ArrayBuffer> {
  if (y !== 2 ** zoom - 1 || data.byteLength === 0) return data;
  try {
    const { openPolarCoastTile } = await import("./polarcoasttile");
    // At z0 the one tile is the top row too.
    return openPolarCoastTile(data, zoom === 0);
  } catch {
    return data;
  }
}
