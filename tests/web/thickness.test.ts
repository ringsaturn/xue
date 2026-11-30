/** The 1000–500 hPa thickness the shell derives (thickness.ts): its codes
 * put every contour half a code off, and the plane is the upper height
 * less the lower. */

import { describe, expect, it } from "vitest";

import { DERIVED_MAX_CODE } from "../../web/src/derive/composite";
import type { BundleVariable, LinearQuantization } from "../../web/src/data/manifest";
import type { GeoGrid } from "../../web/src/features/probe/probe";
import {
  THICKNESS_EMPHASIS,
  THICKNESS_INTERVAL,
  THICKNESS_OFFSET,
  THICKNESS_SCALE,
  thicknessCode,
  thicknessPlane,
} from "../../web/src/derive/thickness";

function linear(id: string, offset: number, scale: number): BundleVariable {
  const quantization: LinearQuantization = {
    type: "linear",
    offset,
    scale,
    minimumCode: 0,
    maximumCode: 253,
    nodataCode: 255,
  };
  return {
    numericId: 1,
    id,
    label: id,
    unit: "gpm",
    parameter: {
      discipline: 0,
      parameterCategory: 3,
      parameterNumber: 5,
      typeOfFirstFixedSurface: 100,
      scaleFactorOfFirstFixedSurface: 0,
      scaledValueOfFirstFixedSurface: 50000,
    },
    quantization,
  } as BundleVariable;
}

const HGT1000 = linear("hgt1000", -500, 5);
const HGT500 = linear("hgt500", 4500, 8);

function grid(width: number, height: number, firstLongitude = 100, step = 1): GeoGrid {
  return { width, height, firstLongitude, firstLatitude: 50, longitudeStep: step, latitudeStep: -step, wraps: false };
}

function encode(variable: BundleVariable, value: number): number {
  const { offset, scale } = variable.quantization as LinearQuantization;
  return Math.round((value - offset) / scale);
}

describe("thickness codes", () => {
  it("put every contour half a code off", () => {
    for (let contour = 4560; contour <= 5940; contour += THICKNESS_INTERVAL) {
      const code = (contour - THICKNESS_OFFSET) / THICKNESS_SCALE;
      expect(code - Math.floor(code)).toBeCloseTo(0.5, 9);
    }
    expect(THICKNESS_EMPHASIS % THICKNESS_INTERVAL).toBe(0);
  });

  it("cover polar to tropical columns inside the data codes", () => {
    expect(thicknessCode(4800)).toBeGreaterThan(1);
    expect(thicknessCode(5900)).toBeLessThan(DERIVED_MAX_CODE);
    expect(thicknessCode(0)).toBe(1);
    expect(thicknessCode(9000)).toBe(DERIVED_MAX_CODE);
  });
});

describe("thicknessPlane", () => {
  it("is the upper height less the lower, 0 where either is missing", () => {
    const g = grid(3, 1);
    const lower = Uint8Array.from([encode(HGT1000, 100), encode(HGT1000, 0), 255]);
    const upper = Uint8Array.from([encode(HGT500, 5500), encode(HGT500, 5300), encode(HGT500, 5500)]);
    const plane = thicknessPlane(
      { grid: g, variable: HGT1000, plane: lower },
      { grid: g, variable: HGT500, plane: upper },
    );
    const value = (code: number) => THICKNESS_OFFSET + code * THICKNESS_SCALE;
    expect(Math.abs(value(plane[0]!) - 5400)).toBeLessThanOrEqual(THICKNESS_SCALE);
    expect(Math.abs(value(plane[1]!) - 5300)).toBeLessThanOrEqual(THICKNESS_SCALE);
    expect(plane[2]).toBe(0);
  });

  it("reads the upper surface by nearest cell on another grid", () => {
    const lowerGrid = grid(2, 1, 100, 1);
    const upperGrid = grid(4, 1, 100, 0.5);
    const lower = Uint8Array.from([encode(HGT1000, 0), encode(HGT1000, 0)]);
    const upper = Uint8Array.from([encode(HGT500, 5400), 0, encode(HGT500, 5640), 0]);
    const plane = thicknessPlane(
      { grid: lowerGrid, variable: HGT1000, plane: lower },
      { grid: upperGrid, variable: HGT500, plane: upper },
    );
    const value = (code: number) => THICKNESS_OFFSET + code * THICKNESS_SCALE;
    expect(Math.abs(value(plane[0]!) - 5400)).toBeLessThanOrEqual(THICKNESS_SCALE);
    expect(Math.abs(value(plane[1]!) - 5640)).toBeLessThanOrEqual(THICKNESS_SCALE);
  });
});
