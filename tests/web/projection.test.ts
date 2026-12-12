import { describe, expect, it } from "vitest";
import { DEFAULT_TERRAIN_EXAGGERATION, parseSceneFromSearch, searchWithScene } from "../../web/src/app/urlstate";
import { parseGrid } from "../../web/src/data/gridmap";
import { polarMeans, polarRadii } from "../../web/src/render/layer";
import {
  gridMesh,
  MERCATOR_LIMIT,
  mercatorYUnclamped,
  SKIRT_OFFSET,
  skirtedTileMesh,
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
  it("closes both polar fans without pulling the side walls up to the poles", () => {
    const size = 4;
    const mesh = skirtedTileMesh(size);
    const vertices = mesh.positions.length / 2;
    expect(vertices).toBe((size + 1) ** 2 + 4 * (size + 1));
    expect(Math.max(...mesh.indices)).toBe(vertices - 1);
    const caps = [0, 0];
    for (let i = size * size * 6; i < mesh.indices.length; i += 3) {
      const triangle = Array.from(mesh.indices.slice(i, i + 3), (v) => ({
        x: mesh.positions[v * 2]!,
        y: mesh.positions[v * 2 + 1]!,
      }));
      // A uniform-LOD globe omits the last two strips.
      expect(triangle.some(({ x }) => x >= SKIRT_OFFSET)).toBe(i >= mesh.indices.length - 2 * size * 6);
      if (!triangle.some(({ y }) => y >= SKIRT_OFFSET)) {
        expect(triangle.every(({ x }) => x % SKIRT_OFFSET === triangle[0]!.x % SKIRT_OFFSET)).toBe(true);
        continue;
      }
      const edge = triangle[0]!.y % SKIRT_OFFSET;
      expect(triangle.every(({ x, y }) => x <= 1 && y % SKIRT_OFFSET === edge)).toBe(true);
      // Two vertices at the same pole make a degenerate triangle. Each
      // segment needs exactly one triangle from its rim to the pole.
      if (triangle.filter(({ y }) => y >= SKIRT_OFFSET).length === 1) {
        caps[edge] = caps[edge]! + 1;
      }
    }
    expect(caps).toEqual([size, size]);
  });
});

describe("world mesh rows", () => {
  it("uses MapLibre's exact poles and keeps their neighbours finite", () => {
    const rowAt = worldRowAt(128);
    expect(rowAt(0)).toBe(-32768);
    expect(rowAt(128)).toBe(32767);
    expect(rowAt(1)).toBeCloseTo(mercatorYUnclamped(90 - (90 - MERCATOR_LIMIT) / 4), 12);
    expect(rowAt(127)).toBeCloseTo(1 - rowAt(1), 12);
    expect(rowAt(4)).toBe(0);
    expect(rowAt(124)).toBe(1);
    for (let row = 1; row <= 128; row++) expect(rowAt(row)).toBeGreaterThan(rowAt(row - 1));
    expect(rowAt(64)).toBeCloseTo(0.5, 12);
  });
});

describe("polar interpolation", () => {
  it("uses only the last cell on global grids, including a Gaussian grid's partial cell", () => {
    expect(polarRadii(parseGrid({ width: 1440, height: 721 }))).toEqual([0.25, 0.25]);
    expect(polarRadii(parseGrid({ width: 1440, height: 720, firstLatitude: 89.875 }))).toEqual([0.125, 0.125]);
    const grid = parseGrid({ width: 1440, height: 720, gaussian: { n: 360, firstRow: 0, rowStride: 1 } });
    const [north, south] = polarRadii(grid);
    expect(north).toBeGreaterThan(0);
    expect(north).toBeLessThan(0.25);
    expect(south).toBeCloseTo(north, 8);
  });

  it("leaves a regional grid and a latitude strip alone", () => {
    expect(polarRadii(parseGrid({ width: 120, height: 721 }))).toEqual([0, 0]);
    expect(polarRadii(parseGrid({ width: 1440, height: 681, firstLatitude: 85 }))).toEqual([0, 0]);
  });

  it("reconciles all longitudes at each pole, keeping the source and its zeroes intact", () => {
    const codes = new Uint8Array([0, 255, 0, 255, 42, 43, 44, 45, 50, 60, 70, 80]);
    const original = codes.slice();
    expect(polarMeans(codes, 4)).toEqual([0.5, 65 / 255]);
    expect(codes).toEqual(original);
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
