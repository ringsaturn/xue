import { describe, expect, it } from "vitest";
import { buildBarbGeometry, drawWindBarb, findBarbTails, knots } from "../../web/src/products/sounding/barbs";

interface RecordedCalls {
  moves: [number, number][];
  lines: [number, number][];
  arcs: [number, number, number][];
  strokes: number;
  fills: number;
  closes: number;
}

function stubContext(): { context: CanvasRenderingContext2D; calls: RecordedCalls } {
  const calls: RecordedCalls = { moves: [], lines: [], arcs: [], strokes: 0, fills: 0, closes: 0 };
  const context = {
    lineCap: "round",
    lineJoin: "bevel",
    miterLimit: 7,
    beginPath() {},
    moveTo(x: number, y: number) {
      calls.moves.push([x, y]);
    },
    lineTo(x: number, y: number) {
      calls.lines.push([x, y]);
    },
    arc(x: number, y: number, radius: number) {
      calls.arcs.push([x, y, radius]);
    },
    closePath() {
      calls.closes += 1;
    },
    stroke() {
      calls.strokes += 1;
    },
    fill() {
      calls.fills += 1;
    },
  } as unknown as CanvasRenderingContext2D;
  return { context, calls };
}

describe("knots", () => {
  it("rounds a speed to the five knots a barb can say", () => {
    expect(knots(0)).toBe(0);
    expect(knots(5.14)).toBe(10);
    expect(knots(25.7)).toBe(50);
  });
});

describe("findBarbTails", () => {
  it("counts pennants, full feathers and a half feather in the five knots a barb can say", () => {
    expect(findBarbTails(0)).toEqual({ nFlags: 0, nBarbs: 0, halfBarb: false, empty: true });
    // 2 kt rounds to calm; 7 kt rounds to the half feather.
    expect(findBarbTails(2)).toEqual({ nFlags: 0, nBarbs: 0, halfBarb: false, empty: true });
    expect(findBarbTails(5)).toEqual({ nFlags: 0, nBarbs: 0, halfBarb: true, empty: false });
    expect(findBarbTails(7)).toEqual({ nFlags: 0, nBarbs: 0, halfBarb: true, empty: false });
    expect(findBarbTails(10)).toEqual({ nFlags: 0, nBarbs: 1, halfBarb: false, empty: false });
    // 15 kt keeps its half feather, as 75 and 135 do.
    expect(findBarbTails(15)).toEqual({ nFlags: 0, nBarbs: 1, halfBarb: true, empty: false });
    expect(findBarbTails(20)).toEqual({ nFlags: 0, nBarbs: 2, halfBarb: false, empty: false });
    expect(findBarbTails(45)).toEqual({ nFlags: 0, nBarbs: 4, halfBarb: true, empty: false });
    expect(findBarbTails(50)).toEqual({ nFlags: 1, nBarbs: 0, halfBarb: false, empty: false });
    expect(findBarbTails(65)).toEqual({ nFlags: 1, nBarbs: 1, halfBarb: true, empty: false });
    expect(findBarbTails(75)).toEqual({ nFlags: 1, nBarbs: 2, halfBarb: true, empty: false });
    expect(findBarbTails(95)).toEqual({ nFlags: 1, nBarbs: 4, halfBarb: true, empty: false });
    expect(findBarbTails(100)).toEqual({ nFlags: 2, nBarbs: 0, halfBarb: false, empty: false });
    expect(findBarbTails(195)).toEqual({ nFlags: 3, nBarbs: 4, halfBarb: true, empty: false });
    expect(findBarbTails(Number.NaN)).toEqual({ nFlags: 0, nBarbs: 0, halfBarb: false, empty: true });
  });
});

describe("buildBarbGeometry", () => {
  const L = 20;

  it("stands one full feather on the far end of the shaft, leaning toward it", () => {
    const geometry = buildBarbGeometry(10, L);
    expect(geometry.empty).toBe(false);
    expect(geometry.firstBarbAtEnd).toBe(true);
    expect(geometry.shaft).toEqual([
      [0, 0],
      [0, L],
    ]);
    expect(geometry.barbs).toEqual([
      [
        [0, L],
        [0.4 * L, L + 0.125 * L],
      ],
    ]);
  });

  it("sets a lone half feather in by one and a half spacings", () => {
    const geometry = buildBarbGeometry(5, L);
    expect(geometry.firstBarbAtEnd).toBe(false);
    expect(geometry.barbs).toHaveLength(1);
    const [base, tip] = geometry.barbs[0]!;
    expect(base[1]).toBeCloseTo(L - 1.5 * 0.18 * L, 9);
    expect(tip[0]).toBeCloseTo(0.2 * L, 9);
    expect(tip[1]).toBeCloseTo(base[1] + 0.0625 * L, 9);
  });

  it("draws a pennant as a symmetric triangle and keeps two of them a spacing apart", () => {
    const one = buildBarbGeometry(50, L);
    expect(one.flags).toEqual([
      [
        [0, L],
        [0.4 * L, L - 0.125 * L],
        [0, L - 0.25 * L],
      ],
    ]);
    expect(one.barbs).toHaveLength(0);

    const two = buildBarbGeometry(100, L);
    expect(two.flags).toHaveLength(2);
    expect(two.flags[1]![0][1]).toBeCloseTo(0.66 * L, 9);
  });

  it("lengthens the shaft at its far end for a wind too strong for it, never past the station point", () => {
    const geometry = buildBarbGeometry(195, L);
    expect(geometry.flags).toHaveLength(3);
    expect(geometry.barbs).toHaveLength(5);
    expect(geometry.shaft[0]).toEqual([0, 0]);
    expect(geometry.shaft[1][1]).toBeCloseTo(1.83 * L, 9);
    for (const [base, tip] of geometry.barbs) {
      expect(base[1]).toBeGreaterThanOrEqual(0);
      expect(tip[1]).toBeGreaterThanOrEqual(0);
    }
    for (const [a, b, c] of geometry.flags) {
      expect(Math.min(a[1], b[1], c[1])).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps 1 px feathers a pixel apart on the 14 px shaft, and 95 kt inside the skew-T's wind column", () => {
    const geometry = buildBarbGeometry(95, 14);
    const [[first, tip], [second]] = geometry.barbs as [[[number, number], [number, number]], [[number, number]]];
    const lean = Math.atan2(tip[1] - first[1], tip[0] - first[0]);
    expect((first[1] - second[1]) * Math.cos(lean)).toBeGreaterThanOrEqual(2);
    expect(geometry.shaft[1][1]).toBeLessThanOrEqual(17);
  });

  it("mirrors the feathers to the other side of the shaft in the southern hemisphere", () => {
    const north = buildBarbGeometry(65, L);
    const south = buildBarbGeometry(65, L, -1);
    expect(south.flags[0]![1][0]).toBeCloseTo(-north.flags[0]![1][0], 9);
    expect(south.barbs[0]![1][0]).toBeCloseTo(-north.barbs[0]![1][0], 9);
    expect(south.shaft).toEqual(north.shaft);
  });

  it("gives calm an open circle a fraction of the shaft across", () => {
    const calm = buildBarbGeometry(0, L);
    expect(calm.empty).toBe(true);
    expect(calm.emptyRadius).toBeCloseTo(0.15 * L, 9);
    expect(calm.flags).toHaveLength(0);
    expect(calm.barbs).toHaveLength(0);
  });
});

describe("drawWindBarb", () => {
  it("points a westerly's shaft to the left and its feathers upward in the northern hemisphere", () => {
    const { context, calls } = stubContext();
    drawWindBarb(context, 100, 100, 270, 10, 1);
    const [shaftX, shaftY] = calls.lines[0]!;
    expect(shaftX).toBeCloseTo(86, 6);
    expect(shaftY).toBeCloseTo(100, 6);
    // The first feather leaves the shaft's far end: left of it and above it.
    const [tipX, tipY] = calls.lines[1]!;
    expect(tipX).toBeLessThan(shaftX);
    expect(tipY).toBeLessThan(100);
  });

  it("mirrors the feathers below the shaft in the southern hemisphere", () => {
    const north = stubContext();
    const south = stubContext();
    drawWindBarb(north.context, 100, 100, 270, 10, 1, 1);
    drawWindBarb(south.context, 100, 100, 270, 10, 1, -1);
    expect(south.calls.lines[0]).toEqual(north.calls.lines[0]!.map((value) => expect.closeTo(value, 9)));
    expect(south.calls.lines[1]![0]).toBeCloseTo(north.calls.lines[1]![0], 9);
    expect(south.calls.lines[1]![1]).toBeCloseTo(200 - north.calls.lines[1]![1], 9);
  });

  it("fills a pennant, draws calm as a circle, and leaves the caller's stroke state as it found it", () => {
    const { context, calls } = stubContext();
    drawWindBarb(context, 50, 60, 270, 25.7, 1);
    expect(calls.fills).toBe(1);
    expect(calls.closes).toBe(1);
    expect(context.lineCap).toBe("round");
    expect(context.lineJoin).toBe("bevel");
    expect(context.miterLimit).toBe(7);

    const calm = stubContext();
    drawWindBarb(calm.context, 50, 60, 270, 0, 1);
    expect(calm.calls.arcs).toEqual([[50, 60, expect.closeTo(2.1, 9)]]);
    expect(calm.calls.strokes).toBe(1);
    expect(calm.calls.lines).toHaveLength(0);
  });

  it("draws nothing for a missing direction or speed", () => {
    const { context, calls } = stubContext();
    drawWindBarb(context, 0, 0, Number.NaN, 10, 1);
    drawWindBarb(context, 0, 0, 270, Number.NaN, 1);
    expect(calls.moves).toHaveLength(0);
    expect(calls.lines).toHaveLength(0);
    expect(calls.arcs).toHaveLength(0);
  });
});
