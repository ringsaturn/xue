import { describe, expect, it } from "vitest";
import type { BundleMetadata, BundleVariable } from "../../web/src/data/manifest";
import {
  bilinearCells,
  blendValues,
  ProbeSeries,
  probeCell,
  probeSeriesState,
  probeSeriesValues,
  probeWindDirection,
} from "../../web/src/features/probe/probe";
import { normalizeLongitude } from "../../web/src/ui/format";
import { globalGrid } from "./helpers";

/** A showcase crop over the western Pacific: no wrap, and everything outside
 * it has no data. */
function croppedGrid(): BundleMetadata {
  return globalGrid({
    width: 40,
    height: 30,
    firstLongitude: 110,
    firstLatitude: 35,
    longitudeStep: 0.5,
    latitudeStep: -0.5,
    wrapLongitude: false,
  });
}

function temperature(numericId = 1): BundleVariable {
  return {
    numericId,
    id: "tmp2m",
    label: "2 meter temperature",
    unit: "°C",
    quantization: { type: "linear", offset: -60, scale: 0.5, minimumCode: 0, maximumCode: 220, nodataCode: 255 },
  } as BundleVariable;
}

/** `tmp2m` as a series store holds it: tenths of a degree from -90 °C in
 * 16-bit codes. */
function seriesTemperature(numericId = 1): BundleVariable {
  return {
    ...temperature(numericId),
    quantization: { type: "linear", offset: -90, scale: 0.1, minimumCode: 0, maximumCode: 1500, nodataCode: 65535 },
  } as BundleVariable;
}

function windComponent(numericId: number, id: string): BundleVariable {
  return {
    numericId,
    id,
    label: id,
    unit: "m/s",
    quantization: { type: "linear", offset: -60, scale: 0.5, minimumCode: 0, maximumCode: 240, nodataCode: 255 },
  } as BundleVariable;
}

describe("probeSeriesState", () => {
  it("fills in from decoded planes where no whole read exists", () => {
    expect(probeSeriesState(3, 121, false, false)).toBe("filling");
  });

  it("reads until the whole axis is in, or the read is given up on", () => {
    expect(probeSeriesState(0, 121, true, false)).toBe("reading");
    expect(probeSeriesState(1, 121, true, true)).toBe("partial");
  });

  it("is complete with every frame in hand, however they came", () => {
    expect(probeSeriesState(121, 121, false, false)).toBe("complete");
    expect(probeSeriesState(121, 121, true, true)).toBe("complete");
  });
});

describe("probeCell", () => {
  it("resolves a point to the nearest cell of a global grid", () => {
    const cell = probeCell(globalGrid(), 116.4, 39.9)!;
    expect(cell.column).toBe(Math.round((116.4 + 180) / 0.25));
    expect(cell.row).toBe(Math.round((39.9 - 90) / -0.25));
    expect(cell.index).toBe(cell.row * 1440 + cell.column);
    // The cell center, which is what the readout labels the value with.
    expect(cell.longitude).toBeCloseTo(116.5, 6);
    expect(cell.latitude).toBeCloseTo(40, 6);
  });

  it("wraps the antimeridian back onto column zero", () => {
    // Half a cell east of the last column's center rounds up to `width`,
    // which is column 0 again on a grid whose columns cover 360 degrees.
    const cell = probeCell(globalGrid(), 179.9, 0)!;
    expect(cell.column).toBe(0);
    const west = probeCell(globalGrid(), -180, 0)!;
    expect(west.column).toBe(0);
  });

  it("keeps the poles inside the grid", () => {
    expect(probeCell(globalGrid(), 0, 90)!.row).toBe(0);
    expect(probeCell(globalGrid(), 0, -90)!.row).toBe(720);
  });

  it("returns null outside a cropped grid, in both directions", () => {
    const grid = croppedGrid();
    // The crop runs 110°E to 129.5°E and 35°N down to 20.5°N.
    expect(probeCell(grid, 120, 25)).not.toBeNull();
    expect(probeCell(grid, 100, 25)).toBeNull();
    expect(probeCell(grid, 140, 25)).toBeNull();
    expect(probeCell(grid, 120, 40)).toBeNull();
    expect(probeCell(grid, 120, 10)).toBeNull();
  });

  it("finds a point past the antimeridian on a regional grid that runs past it", () => {
    // A Himawari disk on plate carrée: 80.7 to 200.7 at 0.04°, not wrapping.
    const disk = globalGrid({
      width: 3000,
      height: 3000,
      firstLongitude: 80.7,
      firstLatitude: 60,
      longitudeStep: 0.04,
      latitudeStep: -0.04,
      wrapLongitude: false,
    });
    const cell = probeCell(disk, -170, 0)!;
    expect(cell.column).toBe(Math.round((190 - 80.7) / 0.04));
    expect(cell.longitude).toBeCloseTo(-169.98, 6);
    expect(probeCell(disk, 190, 0)!.column).toBe(cell.column);
    expect(probeCell(disk, -150, 0)).toBeNull();
    expect(probeCell(disk, 70, 0)).toBeNull();
  });

  it("refuses a grid with no extent rather than reading it", () => {
    expect(() => probeCell(globalGrid({ width: 0 }), 0, 0)).toThrow(/width/);
    expect(() => probeCell(globalGrid({ longitudeStep: 0 }), 0, 0)).toThrow(/longitudeStep/);
  });
});

describe("bilinearCells", () => {
  it("weights the four cells around a point the way the shader filters", () => {
    const around = bilinearCells(globalGrid(), 138.75 + 0.0625, 35.25 - 0.125)!;
    expect(around.cells).toEqual([
      { longitude: 138.75, latitude: 35.25 },
      { longitude: 139, latitude: 35.25 },
      { longitude: 138.75, latitude: 35 },
      { longitude: 139, latitude: 35 },
    ]);
    expect(around.weights).toEqual([0.75 * 0.5, 0.25 * 0.5, 0.75 * 0.5, 0.25 * 0.5]);
  });

  it("wraps across the antimeridian on a global grid", () => {
    const around = bilinearCells(globalGrid(), 179.9, 0)!;
    expect(around.cells.map((cell) => cell.longitude)).toEqual([179.75, -180, 179.75, -180]);
  });

  it("holds the edge cell of a cropped grid and is null off it", () => {
    const around = bilinearCells(croppedGrid(), 129.6, 20.6)!;
    expect(around.cells.map((cell) => cell.longitude)).toEqual([129.5, 129.5, 129.5, 129.5]);
    expect(around.weights.reduce((sum, weight) => sum + weight, 0)).toBeCloseTo(1, 12);
    expect(bilinearCells(croppedGrid(), 100, 20)).toBeNull();
  });

  it("blends a frame only when all four cells have it", () => {
    expect(blendValues([1, 2, 3, 4], [0.25, 0.25, 0.25, 0.25])).toBe(2.5);
    expect(blendValues([1, undefined, 3, 4], [0.25, 0.25, 0.25, 0.25])).toBeUndefined();
    expect(blendValues([1, null, 3, 4], [0.25, 0.25, 0.25, 0.25])).toBeNull();
  });
});

describe("normalizeLongitude", () => {
  it("wraps into [-180, 180)", () => {
    expect(normalizeLongitude(190)).toBeCloseTo(-170, 9);
    expect(normalizeLongitude(-190)).toBeCloseTo(170, 9);
    expect(normalizeLongitude(180)).toBeCloseTo(-180, 9);
    expect(normalizeLongitude(0)).toBe(0);
  });
});

describe("ProbeSeries", () => {
  it("keeps only the pinned cell's code, so the plane can be recycled", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    const cell = series.cellFor(metadata)!;
    const plane = new Uint8Array(1440 * 721);
    plane[cell.index] = 170;
    expect(series.sample(metadata, "a:1", 0, plane)).toBe(true);
    plane.fill(0);
    expect(series.code("a:1", 0)).toBe(170);
    expect(series.code("a:1", 1)).toBeUndefined();
  });

  it("adopts a whole series read out of a tiled container", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    expect(series.adopt(metadata, "a:1", [0, 1, 2], Uint8Array.from([10, 20, 30]))).toBe(true);
    expect([0, 1, 2].map((offset) => series.code("a:1", offset))).toEqual([10, 20, 30]);
  });

  it("declines a series that does not match the axis, or a point off the grid", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    expect(series.adopt(metadata, "a:1", [0, 1, 2], Uint8Array.from([10, 20]))).toBe(false);
    expect(series.code("a:1", 0)).toBeUndefined();
    expect(new ProbeSeries(0, 0).adopt(croppedGrid(), "a:1", [0], Uint8Array.from([10]))).toBe(false);
  });

  it("declines to sample a point off the bundle's grid", () => {
    const metadata = croppedGrid();
    const series = new ProbeSeries(0, 0);
    expect(series.cellFor(metadata)).toBeNull();
    expect(series.sample(metadata, "a:1", 0, new Uint8Array(40 * 30))).toBe(false);
  });

  it("declines to sample a plane that is short of the cell", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    expect(series.sample(metadata, "a:1", 0, new Uint8Array(16))).toBe(false);
  });

  it("re-resolves the cell when the grid changes", () => {
    const series = new ProbeSeries(116.4, 39.9);
    const full = series.cellFor(globalGrid())!;
    const half = series.cellFor(globalGrid({ width: 720, height: 361, longitudeStep: 0.5, latitudeStep: -0.5 }))!;
    expect(half.column).toBe(Math.round(full.column / 2));
  });

  it("clears its samples but keeps the pin", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    const plane = new Uint8Array(1440 * 721).fill(150);
    series.sample(metadata, "a:1", 0, plane);
    series.clear();
    expect(series.code("a:1", 0)).toBeUndefined();
    expect(series.longitude).toBe(116.4);
    expect(series.cellFor(metadata)).not.toBeNull();
  });
});

describe("probeSeriesValues", () => {
  it("distinguishes an undecoded frame from a no-data one", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(0, 0);
    const cell = series.cellFor(metadata)!;
    const plane = new Uint8Array(1440 * 721);
    plane[cell.index] = 170;
    series.sample(metadata, "a:1", 0, plane);
    plane[cell.index] = 255; // the codebook's no-data code
    series.sample(metadata, "a:1", 2, plane);
    const values = probeSeriesValues(series, [{ key: "a:1", variable: temperature() }], [0, 1, 2]);
    expect(values[0]).toBeCloseTo(25, 9);
    expect(values[1]).toBeUndefined();
    expect(values[2]).toBeNull();
  });

  it("reads a series store's 16-bit series through that store's codebook, not the map's", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    // As the worker posts it: a Uint16Array's buffer, 65535 the no-data code.
    const posted = Uint16Array.from([1234, 65535, 0, 1500, 1501]).buffer;
    expect(series.adopt(metadata, "s:1", [0, 1, 2, 3, 4], new Uint16Array(posted))).toBe(true);
    // The map's book reads the same code as nothing: 1234 is past its last.
    expect(probeSeriesValues(series, [{ key: "s:1", variable: temperature() }], [0])[0]).toBeNull();
    const values = probeSeriesValues(series, [{ key: "s:1", variable: seriesTemperature() }], [0, 1, 2, 3, 4]);
    expect(values[0]).toBeCloseTo(33.4, 9);
    expect(values[1]).toBeNull();
    expect(values[2]).toBeCloseTo(-90, 9);
    expect(values[3]).toBeCloseTo(60, 9);
    // Past the book's maximum, short of no data: no reading either.
    expect(values[4]).toBeNull();
  });

  it("reads a container's series widened to 16 bits as it read the bytes", () => {
    const metadata = globalGrid();
    const series = new ProbeSeries(116.4, 39.9);
    const codes = Uint8Array.from([170, 255, 0]);
    expect(series.adopt(metadata, "a:1", [0, 1, 2], Uint16Array.from(codes))).toBe(true);
    const values = probeSeriesValues(series, [{ key: "a:1", variable: temperature() }], [0, 1, 2]);
    expect(values[0]).toBeCloseTo(25, 9);
    expect(values[1]).toBeNull();
    expect(values[2]).toBeCloseTo(-60, 9);
  });

  it("reads the wind pair as a speed, and only once both components landed", () => {
    const metadata = globalGrid();
    const variables = [
      { key: "a:3", variable: windComponent(3, "ugrd10m") },
      { key: "a:4", variable: windComponent(4, "vgrd10m") },
    ];
    const series = new ProbeSeries(0, 0);
    const cell = series.cellFor(metadata)!;
    const plane = new Uint8Array(1440 * 721);
    // u = -3 m/s, v = -4 m/s: a 5 m/s northeasterly.
    plane[cell.index] = (-3 + 60) / 0.5;
    series.sample(metadata, "a:3", 0, plane);
    expect(probeSeriesValues(series, variables, [0])[0]).toBeUndefined();
    plane[cell.index] = (-4 + 60) / 0.5;
    series.sample(metadata, "a:4", 0, plane);
    expect(probeSeriesValues(series, variables, [0])[0]).toBeCloseTo(5, 9);
    expect(probeWindDirection(series, variables, 0)).toBeCloseTo(36.8699, 3);
  });

  it("has no direction before both components are sampled", () => {
    const series = new ProbeSeries(0, 0);
    const variables = [
      { key: "a:3", variable: windComponent(3, "ugrd10m") },
      { key: "a:4", variable: windComponent(4, "vgrd10m") },
    ];
    expect(probeWindDirection(series, variables, 0)).toBeNull();
    expect(probeWindDirection(series, [{ key: "a:1", variable: temperature() }], 0)).toBeNull();
  });
});
