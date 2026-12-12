import { describe, expect, it } from "vitest";
import { latitudeOf } from "../../web/src/render/mercator";
import { NO_POLAR_RINGS, planePoles, polarRings, poleBasis, scalarPole, vectorPole } from "../../web/src/render/polar";
import {
  MERCATOR_LATITUDE_LIMIT,
  NORTH_POLE_SENTINEL,
  SOUTH_POLE_SENTINEL,
  worldMesh,
} from "../../web/src/render/projection";
import { WHOLE_PLANE_COVERAGE } from "../../web/src/render/tiles";

const regular = (first: number, step: number) => ({
  first: [-180, first] as [number, number],
  step: [1, step] as [number, number],
  cone: [0, 0, 0, 0] as [number, number, number, number],
});

describe("polarRings", () => {
  it("finds no gap where the grid has a row at each pole", () => {
    // 0.25°, 90 to -90: the poles are rows, inside the texture.
    expect(polarRings(regular(90, -0.25), 1440, 721, true)).toMatchObject({ northRow: -1, southRow: -1 });
  });

  it("finds both ends of a Gaussian grid that stops short of the poles", () => {
    // T95's outermost rows, about 89.28°, about 0.94° apart.
    const step = (-2 * 89.2767) / 189;
    const rings = polarRings(regular(89.2767, step), 384, 190, true);
    expect(rings.northRow).toBe(0);
    expect(rings.southRow).toBe(189);
    expect(rings.northV).toBeLessThan(0);
    expect(rings.southV).toBeGreaterThan(1);
  });

  it("follows rows that run south to north", () => {
    const step = (2 * 89.2767) / 189;
    const rings = polarRings(regular(-89.2767, step), 384, 190, true);
    expect(rings.northRow).toBe(189);
    expect(rings.southRow).toBe(0);
    expect(rings.northV).toBeGreaterThan(1);
    expect(rings.southV).toBeLessThan(0);
  });

  it("leaves a regional or projected grid alone", () => {
    expect(polarRings(regular(89.2, -0.5), 100, 50, false)).toEqual(NO_POLAR_RINGS);
    expect(polarRings(regular(60, -0.5), 720, 50, true)).toMatchObject({ northRow: -1 });
    expect(polarRings({ ...regular(89.2, -0.5), cone: [0.7, 1, 1, 0] }, 720, 50, true)).toEqual(NO_POLAR_RINGS);
  });
});

describe("pole values", () => {
  it("averages a scalar row, without its no-data cells", () => {
    const plane = new Uint8Array([10, 20, 30, 0, 9, 9, 9, 9]);
    expect(scalarPole(plane, 4, 0, { classes: false, floorNoData: false })).toBe(15);
    expect(scalarPole(plane, 4, 0, { classes: false, floorNoData: true })).toBe(20);
    expect(scalarPole(new Uint8Array(4), 4, 0, { classes: false, floorNoData: true })).toBeNull();
  });

  it("takes a class field's commonest class", () => {
    const plane = new Uint8Array([3, 7, 7, 1]);
    expect(scalarPole(plane, 4, 0, { classes: true, floorNoData: false })).toBe(7);
  });

  it("averages a wind in the pole's own plane", () => {
    // A uniform 5 m/s flow over the north pole, written as the u and v of
    // four columns a quarter turn apart, where both are whole codes.
    const flow: [number, number] = [4, -3];
    const field = { offset: [-12.8, -12.8] as const, scale: [0.1, 0.1] as const, nodataCode: 255 };
    const plane = new Uint8Array(8);
    for (let column = 0; column < 4; column += 1) {
      const { east, northward } = poleBasis(((-180 + column * 90) * Math.PI) / 180, true);
      const u = flow[0] * east[0] + flow[1] * east[1];
      const v = flow[0] * northward[0] + flow[1] * northward[1];
      plane[column * 2] = Math.round((u + 12.8) / 0.1);
      plane[column * 2 + 1] = Math.round((v + 12.8) / 0.1);
    }
    const pole = vectorPole(plane, 4, 0, field, -180, 90, true)!;
    expect(pole[0]).toBeCloseTo(flow[0], 6);
    expect(pole[1]).toBeCloseTo(flow[1], 6);
    // The same cells read as the south pole's ring disagree with it: north
    // there points away from the pole.
    const south = vectorPole(plane, 4, 0, field, -180, 90, false)!;
    expect(Math.hypot(south[0] - flow[0], south[1] - flow[1])).toBeGreaterThan(1);
  });

  it("is off for an end the decode has not covered whole", () => {
    // Rows at 60, 20, -20 and -60: each pole lies past its row's half cell.
    const form = regular(60, -40);
    const rings = polarRings(form, 4, 4, true);
    const plane = new Uint8Array(16).fill(50);
    const mode = { kind: "scalar", classes: false, floorNoData: false } as const;
    expect(planePoles(plane, rings, 4, 4, WHOLE_PLANE_COVERAGE, form, mode).north).toBeCloseTo(50 / 255, 6);
    const half = { uStart: 0, uEnd: 0.5, vStart: 0, vEnd: 1 };
    expect(planePoles(plane, rings, 4, 4, half, form, mode).north).toBeNull();
  });
});

describe("world mesh", () => {
  it("runs rim to rim and fans to a pole vertex per column", () => {
    const columns = 8;
    const rows = 4;
    const mesh = worldMesh(columns, rows);
    const gridVertices = (columns + 1) * (rows + 1);
    expect(mesh.positions.length / 2).toBe(gridVertices + 2 * columns);
    expect(mesh.positions[1]).toBeCloseTo(0, 9);
    expect(mesh.positions[(gridVertices - 1) * 2 + 1]).toBeCloseTo(1, 9);
    expect(latitudeOf(mesh.positions[1]!)).toBeCloseTo(MERCATOR_LATITUDE_LIMIT, 6);
    const poles = Array.from(mesh.positions.slice(gridVertices * 2)).filter((_, at) => at % 2 === 1);
    expect(poles.filter((y) => y === NORTH_POLE_SENTINEL)).toHaveLength(columns);
    expect(poles.filter((y) => y === SOUTH_POLE_SENTINEL)).toHaveLength(columns);
    expect(mesh.indices.length).toBe(columns * rows * 6 + 2 * columns * 3);
    expect(Math.max(...mesh.indices)).toBe(mesh.positions.length / 2 - 1);
  });
});
