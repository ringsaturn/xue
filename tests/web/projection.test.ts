import { describe, expect, it } from "vitest";
import { DEFAULT_TERRAIN_EXAGGERATION, parseSceneFromSearch, searchWithScene } from "../../web/src/app/urlstate";
import {
  gridMesh,
  mercatorYUnclamped,
  SIDE_SKIRT_OFFSET,
  SKIRT_OFFSET,
  skirtedTileMesh,
  tileMeshRuns,
  withDefines,
  worldRowAt,
} from "../../web/src/render/projection";

describe("gridMesh", () => {
  it("covers the unit square with two triangles per cell", () => {
    const mesh = gridMesh(4, 2);
    expect(mesh.positions.length).toBe(5 * 3 * 2);
    expect(mesh.indices.length).toBe(4 * 2 * 6);
    expect(Math.max(...mesh.indices)).toBe(5 * 3 - 1);
    expect([...mesh.positions.slice(-2)]).toEqual([1, 1]);
  });

  it("splits a cell along MapLibre's terrain diagonal", () => {
    // Top-left to bottom-right, so a tile mesh is the terrain's triangles.
    expect([...gridMesh(1, 1).indices]).toEqual([0, 2, 3, 0, 3, 1]);
  });
});

describe("skirtedTileMesh", () => {
  const size = 4;
  const mesh = skirtedTileMesh(size);
  const gridVertices = (size + 1) ** 2;
  /** A vertex as the vertex stage reads it: a skirt or not, a side wall's
   * or not, and the edge position it hangs from. */
  const decode = (vertex: number) => {
    const x = mesh.positions[vertex * 2]!;
    const y = mesh.positions[vertex * 2 + 1]!;
    const skirt = x >= SKIRT_OFFSET - 1;
    const side = skirt && y >= SIDE_SKIRT_OFFSET - 1;
    return {
      skirt,
      side,
      x: skirt ? x - SKIRT_OFFSET : x,
      y: skirt ? y - (side ? SIDE_SKIRT_OFFSET : SKIRT_OFFSET) : y,
    };
  };
  const triangles = (start: number, count: number) => {
    const out: number[][] = [];
    for (let at = start; at < start + count; at += 3) out.push([...mesh.indices.slice(at, at + 3)]);
    return out;
  };

  it("hangs a row of skirt vertices from each edge, corners included", () => {
    expect(mesh.positions.length / 2 - gridVertices).toBe(4 * (size + 1));
    for (let vertex = gridVertices; vertex < mesh.positions.length / 2; vertex += 1) {
      const { skirt, side, x, y } = decode(vertex);
      expect(skirt).toBe(true);
      expect(side ? x === 0 || x === 1 : y === 0 || y === 1).toBe(true);
    }
    expect(Math.max(...mesh.indices)).toBe(mesh.positions.length / 2 - 1);
  });

  it("keeps the side walls off the north and south skirt vertices", () => {
    // On the globe a north (south) skirt vertex of the top (bottom) tile row
    // is the pole: a side wall sharing one would reach the pole as a sliver.
    for (const triangle of triangles(mesh.sideStart, mesh.indices.length - mesh.sideStart)) {
      for (const vertex of triangle) {
        const { skirt, side } = decode(vertex);
        expect(!skirt || side).toBe(true);
      }
    }
    for (const triangle of triangles(0, mesh.gridStart).concat(
      triangles(mesh.southStart, mesh.sideStart - mesh.southStart),
    )) {
      for (const vertex of triangle) expect(decode(vertex).side).toBe(false);
    }
  });

  it("orders north wall, grid, south wall, side walls", () => {
    expect(mesh.gridStart).toBe(size * 6);
    expect(mesh.southStart - mesh.gridStart).toBe(size * size * 6);
    expect(mesh.sideStart - mesh.southStart).toBe(size * 6);
    expect(mesh.indices.length - mesh.sideStart).toBe(2 * size * 6);
    for (const [vertex] of triangles(0, mesh.gridStart)) expect(decode(vertex!).y).toBe(0);
    for (const [vertex] of triangles(mesh.southStart, mesh.sideStart - mesh.southStart)) {
      expect(decode(vertex!).y).toBe(1);
    }
  });
});

describe("tileMeshRuns", () => {
  const mesh = skirtedTileMesh(4);
  const end = mesh.indices.length;

  it("draws every wall as a wall off the poles", () => {
    expect(tileMeshRuns(mesh, [false, false])).toEqual({
      surface: [mesh.gridStart, mesh.southStart - mesh.gridStart],
      walls: [
        [0, mesh.gridStart],
        [mesh.southStart, end - mesh.southStart],
      ],
    });
  });

  it("draws a polar tile's cap with its surface", () => {
    expect(tileMeshRuns(mesh, [true, false])).toEqual({
      surface: [0, mesh.southStart],
      walls: [[mesh.southStart, end - mesh.southStart]],
    });
    expect(tileMeshRuns(mesh, [false, true])).toEqual({
      surface: [mesh.gridStart, mesh.sideStart - mesh.gridStart],
      walls: [
        [0, mesh.gridStart],
        [mesh.sideStart, end - mesh.sideStart],
      ],
    });
    // z0's one tile has both caps.
    expect(tileMeshRuns(mesh, [true, true])).toEqual({
      surface: [0, mesh.sideStart],
      walls: [[mesh.sideStart, end - mesh.sideStart]],
    });
  });
});

describe("world mesh rows", () => {
  it("run across the Mercator square, rim to rim, where the caps take over", () => {
    const rowAt = worldRowAt(128);
    expect(rowAt(0)).toBeCloseTo(0, 9);
    expect(rowAt(128)).toBeCloseTo(1, 9);
    expect(rowAt(64)).toBeCloseTo(0.5, 12);
    expect(mercatorYUnclamped(0)).toBeCloseTo(0.5, 12);
  });
});

describe("withDefines", () => {
  it("puts defines right after the version line", () => {
    expect(withDefines("#version 300 es\nvoid main() {}", ["A", "B"])).toBe(
      "#version 300 es\n#define A\n#define B\nvoid main() {}",
    );
    expect(withDefines("#version 300 es\nx", [])).toBe("#version 300 es\nx");
  });
});

describe("scene URL state", () => {
  it("defaults to a flat plane", () => {
    expect(parseSceneFromSearch("")).toEqual({ globe: false, terrain: null, shadow: false, contours: false });
    expect(parseSceneFromSearch("?projection=mercator&terrain=off")).toEqual({
      globe: false,
      terrain: null,
      shadow: false,
      contours: false,
    });
    expect(parseSceneFromSearch("?terrain=banana")).toEqual({
      globe: false,
      terrain: null,
      shadow: false,
      contours: false,
    });
  });

  it("reads the globe and the relief", () => {
    expect(parseSceneFromSearch("?projection=Globe&terrain=on")).toEqual({
      globe: true,
      terrain: DEFAULT_TERRAIN_EXAGGERATION,
      shadow: false,
      contours: false,
    });
    expect(parseSceneFromSearch("?terrain=2.6").terrain).toBe(2.6);
    expect(parseSceneFromSearch("?terrain=50").terrain).toBe(10);
    expect(parseSceneFromSearch("?terrain=0").terrain).toBeNull();
  });

  it("writes only what differs from the default and round-trips", () => {
    expect(searchWithScene("?model=gfs", { globe: false, terrain: null, shadow: false, contours: false })).toBe(
      "?model=gfs",
    );
    expect(
      searchWithScene("?model=gfs&projection=globe&terrain=on", {
        globe: false,
        terrain: null,
        shadow: false,
        contours: false,
      }),
    ).toBe("?model=gfs");
    const on = searchWithScene("?model=gfs", {
      globe: true,
      terrain: DEFAULT_TERRAIN_EXAGGERATION,
      shadow: false,
      contours: false,
    });
    expect(on).toBe("?model=gfs&projection=globe&terrain=on");
    expect(parseSceneFromSearch(on)).toEqual({
      globe: true,
      terrain: DEFAULT_TERRAIN_EXAGGERATION,
      shadow: false,
      contours: false,
    });
    expect(searchWithScene("", { globe: false, terrain: 2.6, shadow: false, contours: false })).toBe("?terrain=2.6");
  });
});

describe("particle pacing and seeding", () => {
  it("keeps the speed below the reference zoom and halves it per level above", async () => {
    const { zoomPace } = await import("../../web/src/features/particles/particles");
    expect(zoomPace(1.65)).toBe(1);
    expect(zoomPace(4)).toBe(1);
    expect(zoomPace(5)).toBe(0.5);
    expect(zoomPace(10)).toBe(1 / 64);
  });
});
