import { describe, expect, it } from "vitest";
import { easePolarEdge, rimHeights, rowsPastData, terrariumBytes } from "../../web/src/map/terrain/polarrelief";
import { terrariumElevation } from "../../web/src/map/terrain/terrain";

describe("polar relief", () => {
  it("counts the rows past the DEM's 85°", () => {
    // z1's bottom row: its last two rows reach past 85° S.
    expect(rowsPastData(1, 1, 512, false)).toBe(2);
    expect(rowsPastData(1, 0, 512, true)).toBe(2);
    // Deeper, more of the tile lies between 85° and the rim.
    expect(rowsPastData(5, 31, 512, false)).toBeGreaterThan(20);
    // A tile wholly past 85° has no row of data.
    expect(rowsPastData(12, 4095, 512, false)).toBe(512);
  });

  it("fills the rows past the data and levels the rim", () => {
    const size = 64;
    const heights = new Float32Array(size * size);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        heights[row * size + column] = 2000 + 300 * Math.sin(column / 3) + row;
      }
    }
    for (let column = 0; column < size; column += 1) heights[(size - 1) * size + column] = 0;
    const before = heights.slice();
    easePolarEdge(heights, size, false, 1);
    const rowOf = (row: number) => Array.from(heights.slice(row * size, (row + 1) * size));
    // No zero is left at the edge, and the edge rows agree with each other.
    expect(Math.min(...rowOf(size - 1))).toBeGreaterThan(1000);
    expect(rowOf(size - 1)).toEqual(rowOf(size - 2));
    // Far from the edge nothing moved.
    expect(rowOf(0)).toEqual(Array.from(before.slice(0, size)));
  });

  it("averages the rim along the edge", () => {
    const rim = rimHeights(new Float32Array([0, 10, 20, 30, 40]), 1);
    expect(Array.from(rim)).toEqual([5, 10, 20, 30, 35]);
  });

  it("writes Terrarium bytes that read back as the height", () => {
    for (const height of [-420.5, 0, 1234.25, 8848]) {
      const [red, green, blue] = terrariumBytes(height);
      expect(terrariumElevation(red, green, blue)).toBeCloseTo(height, 2);
    }
  });
});
