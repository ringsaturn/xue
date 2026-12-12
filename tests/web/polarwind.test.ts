import { describe, expect, it } from "vitest";
import { parseGrid } from "../../web/src/data/gridmap";
import { alignWindPoles } from "../../web/src/render/polarwind";

const q = { type: "linear", scale: 0.5, offset: -50, minimumCode: 0, maximumCode: 254, nodataCode: 255 } as const;
const grid = parseGrid({ width: 4, height: 3, firstLongitude: 15, longitudeStep: 90, latitudeStep: -90 });

describe("wind at the poles", () => {
  it("preserves a steady physical wind whose local east and north components average to zero", () => {
    const plane = new Uint8Array([
      120, 100, 100, 80, 80, 100, 100, 120, 1, 2, 3, 4, 5, 6, 7, 8, 120, 100, 100, 120, 80, 100, 100, 80,
    ]);
    const original = plane.slice();
    alignWindPoles(plane, grid, q, q);
    expect(plane).toEqual(original);
  });

  it("turns opposite ways in the two hemispheres and leaves non-pole rows untouched", () => {
    const plane = new Uint8Array(24).fill(100);
    plane[0] = 180;
    plane[16] = 180;
    alignWindPoles(plane, grid, q, q);
    expect([...plane]).toEqual([
      120, 100, 100, 80, 80, 100, 100, 120, 100, 100, 100, 100, 100, 100, 100, 100, 120, 100, 100, 120, 80, 100, 100,
      80,
    ]);
  });

  it("does not average an incomplete ring, a partial decode or the last off-pole latitude", () => {
    const plane = new Uint8Array(24).fill(120);
    plane[0] = 255;
    const original = plane.slice();
    alignWindPoles(plane, grid, q, q, { uStart: 0, uEnd: 1, vStart: 0, vEnd: 0.9 });
    expect(plane).toEqual(original);
    alignWindPoles(plane, grid, q, q, { uStart: 0.2, uEnd: 1, vStart: 0, vEnd: 1 });
    expect(plane).toEqual(original);
    alignWindPoles(
      plane,
      parseGrid({ width: 4, height: 3, longitudeStep: 90, firstLatitude: 80, latitudeStep: -80 }),
      q,
      q,
    );
    expect(plane).toEqual(original);
  });
});
