// @vitest-environment node
/** The warming page's arithmetic (`products/climate/warming.ts`) and the
 * climate case's place on the showcase list (`products/climate/case.ts`),
 * neither of which needs a DOM. */

import { describe, expect, it } from "vitest";

import { CLIMATE_CASE_ID, formatYears, splitClimateCase, yearlySpan } from "../../web/src/products/climate/case";
import { CLIMATE_RECORD } from "../../web/src/products/climate/record";
import {
  anomalies,
  BASELINES,
  type Codebook,
  codeValue,
  FIRST_YEAR,
  FrameSums,
  LAST_YEAR,
  leastSquares,
  periodMean,
  rankOf,
  seriesCodes,
  shiftedValue,
  shiftToBaseline,
  slopePerDecade,
  spanCode,
  trendCodes,
  trendPerDecade,
  valueCode,
  warmestIndices,
  YEAR_COUNT,
  zeroCode,
} from "../../web/src/products/climate/warming";

/** A codebook laid out as the anomaly's is: a sixteenth of a kelvin a code,
 * zero at code 128. The tests below read it, as the page reads the store's. */
const CODEBOOK: Codebook = { offset: -8, scale: 0.0625, minimumCode: 0, maximumCode: 254, nodataCode: 255 };
const NODATA = CODEBOOK.nodataCode;

describe("the record", () => {
  it("holds a value a year for the globe and for every band", () => {
    expect(YEAR_COUNT).toBe(LAST_YEAR - FIRST_YEAR + 1);
    expect(CLIMATE_RECORD.global).toHaveLength(YEAR_COUNT);
    for (const band of CLIMATE_RECORD.bands) {
      expect(band.mean, `${band.south}…${band.north}`).toHaveLength(YEAR_COUNT);
      expect(band.north).toBeGreaterThan(band.south);
    }
  });

  it("covers both baselines", () => {
    expect(BASELINES.record).toEqual([FIRST_YEAR, LAST_YEAR]);
    expect(BASELINES.normal[0]).toBeGreaterThanOrEqual(FIRST_YEAR);
    expect(BASELINES.normal[1]).toBeLessThanOrEqual(LAST_YEAR);
  });
});

describe("a series against a baseline", () => {
  const series = [1, 2, 3, 4, 9];

  it("takes the mean of the period's years alone", () => {
    expect(periodMean(series, 2000, [2001, 2002])).toBe(2.5);
    expect(periodMean(series, 2000, [2000, 2004])).toBeCloseTo(3.8);
    expect(periodMean(series, 2000, [1990, 1995])).toBeNaN();
  });

  it("is the series less that mean", () => {
    expect(anomalies(series, 2000, [2001, 2002])).toEqual([-1.5, -0.5, 0.5, 1.5, 6.5]);
    const whole = anomalies(series, 2000, [2000, 2004]);
    expect(whole.reduce((sum, value) => sum + value, 0)).toBeCloseTo(0);
  });

  it("moves by one constant from one baseline to another", () => {
    const record = anomalies(CLIMATE_RECORD.global, FIRST_YEAR, BASELINES.record);
    const normal = anomalies(CLIMATE_RECORD.global, FIRST_YEAR, BASELINES.normal);
    const shift =
      periodMean(CLIMATE_RECORD.global, FIRST_YEAR, BASELINES.normal) -
      periodMean(CLIMATE_RECORD.global, FIRST_YEAR, BASELINES.record);
    record.forEach((value, index) => {
      expect(value - normal[index]!).toBeCloseTo(shift, 10);
    });
  });
});

describe("the linear trend", () => {
  it("is the least-squares line through evenly spaced values", () => {
    expect(leastSquares([1, 3, 5, 7])).toEqual({ slope: 2, intercept: 1 });
    const { slope, intercept } = leastSquares([0, 2, 1, 3]);
    expect(slope).toBeCloseTo(0.8);
    expect(intercept).toBeCloseTo(0.3);
  });

  it("is flat for a constant and for a single value", () => {
    expect(leastSquares([4, 4, 4]).slope).toBe(0);
    expect(leastSquares([4])).toEqual({ slope: 0, intercept: 4 });
    expect(leastSquares([]).slope).toBeNaN();
  });

  it("reads per decade for a yearly series", () => {
    expect(trendPerDecade([0, 0.02, 0.04, 0.06])).toBeCloseTo(0.2);
  });
});

describe("the warmest years", () => {
  const series = [3, 9, 5, 9, 1];

  it("are the largest values, the earlier of two equal ones first", () => {
    expect(warmestIndices(series, 3)).toEqual([1, 3, 2]);
    expect(warmestIndices(series, 10)).toEqual([1, 3, 2, 0, 4]);
  });

  it("rank a year by how many are warmer", () => {
    expect(series.map((_, index) => rankOf(series, index))).toEqual([4, 1, 3, 1, 5]);
  });

  it("rank the record's warmest year first", () => {
    const warmest = warmestIndices(CLIMATE_RECORD.global, 5);
    expect(warmest).toHaveLength(5);
    expect(rankOf(CLIMATE_RECORD.global, warmest[0]!)).toBe(1);
    expect(CLIMATE_RECORD.global[warmest[0]!]).toBe(Math.max(...CLIMATE_RECORD.global));
  });
});

describe("the codebook", () => {
  it("places zero from its offset and scale", () => {
    expect(zeroCode(CODEBOOK)).toBe(128);
    expect(zeroCode({ ...CODEBOOK, offset: -2, scale: 0.1 })).toBeCloseTo(20);
  });

  it("reads a code as a value, and neither the no-data code nor one past the last", () => {
    expect(codeValue(CODEBOOK, 128)).toBe(0);
    expect(codeValue(CODEBOOK, 144)).toBe(1);
    expect(codeValue(CODEBOOK, 0)).toBe(-8);
    expect(codeValue(CODEBOOK, NODATA)).toBeNull();
    expect(codeValue({ ...CODEBOOK, maximumCode: 200 }, 201)).toBeNull();
  });

  it("writes a value as the nearest code, held to its codes", () => {
    expect(valueCode(CODEBOOK, 1)).toBe(144);
    expect(valueCode(CODEBOOK, -1.03)).toBe(112);
    expect(valueCode(CODEBOOK, 100)).toBe(254);
    expect(valueCode(CODEBOOK, -100)).toBe(0);
  });

  it("lays another span over the ramp's ends", () => {
    // ±0.8 K on a ramp whose ends are at ±2.5 K: half the span is half the ramp.
    expect(spanCode(CODEBOOK, 0.8, 0.8, 2.5)).toBe(valueCode(CODEBOOK, 2.5));
    expect(spanCode(CODEBOOK, 0.4, 0.8, 2.5)).toBe(valueCode(CODEBOOK, 1.25));
    expect(spanCode(CODEBOOK, 0, 0.8, 2.5)).toBe(128);
    expect(spanCode(CODEBOOK, -0.8, 0.8, 2.5)).toBe(valueCode(CODEBOOK, -2.5));
    // Past the span the code stays at the ramp's end.
    expect(spanCode(CODEBOOK, 5, 0.8, 2.5)).toBe(valueCode(CODEBOOK, 2.5));
    expect(spanCode(CODEBOOK, -5, 0.8, 2.5)).toBe(valueCode(CODEBOOK, -2.5));
  });

  it("codes a series against its baseline on a span", () => {
    expect(seriesCodes([0, 1, 2], 2000, [2000, 2002], CODEBOOK, 1, 2.5)).toEqual([88, 128, 168]);
    expect(seriesCodes([0, 1, 2], 2000, [2000, 2000], CODEBOOK, 2, 2.5)).toEqual([128, 148, 168]);
  });
});

describe("the fields derived from the frames", () => {
  // Three cells over five frames: one rising two codes a frame, one
  // constant, one without a value in the first frame.
  const FRAMES = [
    Uint8Array.of(120, 130, NODATA),
    Uint8Array.of(122, 130, 99),
    Uint8Array.of(124, 130, 100),
    Uint8Array.of(126, 130, 101),
    Uint8Array.of(128, 130, 102),
  ];

  function gathered(order: readonly number[] = [0, 1, 2, 3, 4]): FrameSums {
    const sums = new FrameSums(3, FRAMES.length, [1, 3], CODEBOOK);
    for (const index of order) sums.add(index, FRAMES[index]!);
    return sums;
  }

  it("are complete once every frame is in, in whatever order", () => {
    const sums = new FrameSums(3, FRAMES.length, [1, 3], CODEBOOK);
    for (const index of [4, 0, 2, 1]) sums.add(index, FRAMES[index]!);
    expect(sums.complete).toBe(false);
    expect(sums.count).toBe(4);
    sums.add(3, FRAMES[3]!);
    expect(sums.complete).toBe(true);
    // The slope is a running sum, so its last bits follow the order.
    const [slopes, inOrder] = [sums.slopes(), gathered().slopes()];
    expect(slopes[0]).toBeCloseTo(inOrder[0]!, 5);
    expect(slopes[1]).toBeCloseTo(inOrder[1]!, 5);
    expect(slopes[2]).toBeNaN();
    expect([...sums.baselineMeans()]).toEqual([...gathered().baselineMeans()]);
  });

  it("count a frame once however often it is added, and refuse another grid's", () => {
    const sums = gathered();
    const before = [...sums.slopes()];
    sums.add(2, FRAMES[2]!);
    expect(sums.count).toBe(FRAMES.length);
    expect([...sums.slopes()]).toEqual(before);
    expect(() => new FrameSums(3, 5, [1, 3], CODEBOOK).add(0, Uint8Array.of(1, 2))).toThrow();
  });

  it("give each cell's least-squares slope, and none where a frame has no value", () => {
    const slopes = gathered().slopes();
    expect(slopes[0]).toBeCloseTo(2, 5);
    expect(slopes[1]).toBeCloseTo(0, 5);
    expect(slopes[2]).toBeNaN();
    // The same slope the series' own fit gives.
    expect(slopes[0]).toBeCloseTo(leastSquares(FRAMES.map((frame) => frame[0]!)).slope, 5);
  });

  it("give each cell's mean code over the baseline's frames", () => {
    expect([...gathered().baselineMeans()]).toEqual([124, 130, 100]);
    // A cell with no value in any baseline frame has no baseline.
    const sums = new FrameSums(1, 3, [0, 1], CODEBOOK);
    sums.add(0, Uint8Array.of(NODATA));
    sums.add(1, Uint8Array.of(NODATA));
    sums.add(2, Uint8Array.of(140));
    expect(sums.baselineMeans()[0]).toBeNaN();
  });

  it("shift a frame onto the baseline around the codebook's zero", () => {
    const plane = Uint8Array.of(128, 140, NODATA, 10, 250, 130, 77);
    const means = Float32Array.of(124, 130, 100, 200, 20, 124.5, Number.NaN);
    const shifted = shiftToBaseline(plane, means, CODEBOOK);
    // code − mean + 128, held to the codebook; no value without a code or a mean.
    expect([...shifted]).toEqual([132, 138, NODATA, 0, 254, 134, NODATA]);
    // A new array, the frame left as it was: the layer tells planes apart by identity.
    expect(shifted).not.toBe(plane);
    expect([...plane]).toEqual([128, 140, NODATA, 10, 250, 130, 77]);
  });

  it("leave a frame of the record's own baseline where it is", () => {
    // Against the mean of all five frames, the middle frame of the rising
    // cell is its mean, which is zero.
    const sums = new FrameSums(3, FRAMES.length, [0, 4], CODEBOOK);
    FRAMES.forEach((frame, index) => sums.add(index, frame));
    const shifted = shiftToBaseline(FRAMES[2]!, sums.baselineMeans(), CODEBOOK);
    expect(shifted[0]).toBe(128);
    expect(shifted[1]).toBe(128);
  });

  it("read a shifted cell and a slope as values", () => {
    expect(shiftedValue(CODEBOOK, 140, 130)).toBe(0.625);
    expect(shiftedValue(CODEBOOK, NODATA, 130)).toBeNull();
    expect(shiftedValue(CODEBOOK, 140, Number.NaN)).toBeNull();
    // Two codes a year is an eighth of a kelvin a year.
    expect(slopePerDecade(CODEBOOK, 2)).toBe(1.25);
    expect(slopePerDecade(CODEBOOK, Number.NaN)).toBeNull();
  });

  it("code the trend on the same ramp, its span on the ramp's ends", () => {
    // 0.4 codes a year is 0.25 K a decade: a quarter of a ±1 K span, so a
    // quarter of the ramp's ±2.5 K, which is ten codes from zero.
    const codes = trendCodes(Float32Array.of(0.4, -0.4, 0, 1.6, 5, -5, Number.NaN), CODEBOOK, 1, 2.5);
    expect([...codes]).toEqual([138, 118, 128, 168, 168, 88, NODATA]);
    expect(codes[3]).toBe(valueCode(CODEBOOK, 2.5));
  });
});

describe("the climate case on the showcase list", () => {
  const row = (id: string) => ({ id });

  it("is the pinned card, and not one of the cases' own, when the catalog lists it", () => {
    const { pinned, ordinary } = splitClimateCase([row("flood"), row(CLIMATE_CASE_ID), row("typhoon")]);
    expect(pinned).toBe(true);
    expect(ordinary.map((item) => item.id)).toEqual(["flood", "typhoon"]);
  });

  it("is neither when the catalog does not list it", () => {
    const cases = [row("flood"), row("typhoon")];
    const { pinned, ordinary } = splitClimateCase(cases);
    expect(pinned).toBe(false);
    expect(ordinary).toEqual(cases);
    expect(splitClimateCase([])).toEqual({ pinned: false, ordinary: [] });
  });

  it("leaves no card of the cases' own when it is the only case", () => {
    expect(splitClimateCase([row(CLIMATE_CASE_ID)])).toEqual({ pinned: true, ordinary: [] });
  });
});

describe("a case whose frames are years", () => {
  it("spans the UTC year of its run time and one year a nominal hour after it", () => {
    expect(yearlySpan({ timeline: "yearly", runTime: "1979-01-01T00:00:00Z", forecastHours: 46 })).toEqual([
      1979, 2025,
    ]);
    expect(yearlySpan({ timeline: "yearly", runTime: "2000-12-31T23:00:00Z", forecastHours: 0 })).toEqual([2000, 2000]);
  });

  it("is no other case", () => {
    expect(yearlySpan({ runTime: "1979-01-01T00:00:00Z", forecastHours: 46 })).toBeNull();
    expect(yearlySpan({ timeline: "daily", runTime: "1979-01-01T00:00:00Z", forecastHours: 46 })).toBeNull();
    expect(yearlySpan({ timeline: "yearly", runTime: "not a time", forecastHours: 46 })).toBeNull();
  });

  it("prints as its two years", () => {
    expect(formatYears([1979, 2025])).toBe("1979–2025");
  });
});
