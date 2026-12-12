import { describe, expect, it } from "vitest";
import { elevationFromRgba } from "../../web/src/map/terrain/terrain";
import { levelShadeEdge, TERRAIN_DETAIL_MAX_ZOOM, terrainTileCovered } from "../../web/src/map/terrain/terrainprotocol";

describe("polar hillshade", () => {
  it.each([true, false])("levels the outer stencil without changing the interior (south = %s)", (south) => {
    const tile = new Uint8ClampedArray(2 * 128 * 4);
    for (let i = 0; i < tile.length; i += 8) tile.set([132, 64, 0, 255, 127, 240, 0, 255], i);
    const original = tile.slice();
    levelShadeEdge(tile, 2, south);
    const read = (x: number, distance: number) => elevationFromRgba(tile, 2, x, south ? 127 - distance : distance);
    for (const x of [0, 1]) {
      for (let d = 0; d < 4; d++) expect(read(x, d)).toBe(0);
      for (let d = 4; d <= 48; d++) expect(Math.abs(read(x, d))).toBeGreaterThan(Math.abs(read(x, d - 1)));
    }
    const start = south ? 0 : 48 * 8;
    const end = south ? 80 * 8 : tile.length;
    expect(tile.slice(start, end)).toEqual(original.slice(start, end));
  });
});

/** The tile holding a point at a zoom, in the Web Mercator scheme. */
function tileAt(latitude: number, longitude: number, zoom: number): [number, number] {
  const tiles = 2 ** zoom;
  const x = Math.floor(((longitude + 180) / 360) * tiles);
  const y = Math.floor(((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * tiles);
  return [x, y];
}

describe("terrainTileCovered", () => {
  it("covers the whole planet to z12", () => {
    expect(terrainTileCovered(0, 0, 0)).toBe(true);
    expect(terrainTileCovered(12, ...tileAt(29.5, 103.33, 12))).toBe(true);
  });

  it("goes deeper where a regional archive does", () => {
    // Fuji: Japan's archive reaches z16 (checked against tiles.mapterhorn.com).
    expect(terrainTileCovered(16, ...tileAt(35.36, 138.73, 16))).toBe(true);
    expect(terrainTileCovered(13, ...tileAt(35.36, 138.73, 13))).toBe(true);
  });

  it("stops at z12 where none does", () => {
    // Emei Shan: tiles.mapterhorn.com answers 404 at z13.
    expect(terrainTileCovered(13, ...tileAt(29.5, 103.33, 13))).toBe(false);
  });

  it("stops at the cell's own deepest zoom", () => {
    expect(terrainTileCovered(TERRAIN_DETAIL_MAX_ZOOM + 1, ...tileAt(35.36, 138.73, TERRAIN_DETAIL_MAX_ZOOM + 1))).toBe(
      false,
    );
    expect(TERRAIN_DETAIL_MAX_ZOOM).toBeGreaterThan(12);
  });
});
