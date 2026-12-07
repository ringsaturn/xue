import { describe, expect, it } from "vitest";
import { compareParam, parseCompareFromSearch, searchWithCompare } from "../../web/src/app/urlstate";
import {
  clampSplit,
  comparesWithItself,
  runHourLabel,
  SPLIT_BIG_STEP,
  SPLIT_DEFAULT,
  SPLIT_MAX,
  SPLIT_MIN,
  SPLIT_STEP,
  shortSideLabel,
  splitAfterKey,
  splitAtPointer,
  swipeComparable,
} from "../../web/src/features/swipe/swipe";

describe("?vs=", () => {
  it("names another model's live run, or a kept cycle of one", () => {
    expect(parseCompareFromSearch("?vs=ecmwf")).toEqual({ model: "ecmwf", run: null });
    expect(parseCompareFromSearch("?vs=gfs.2026120612")).toEqual({ model: "gfs", run: "2026120612" });
    expect(parseCompareFromSearch("?vs=GFS.2026120612")).toEqual({ model: "gfs", run: "2026120612" });
  });

  it("refuses what is not a forecast's run", () => {
    expect(parseCompareFromSearch("")).toBeNull();
    expect(parseCompareFromSearch("?vs=")).toBeNull();
    expect(parseCompareFromSearch("?vs=nosuchmodel")).toBeNull();
    expect(parseCompareFromSearch("?vs=gfs.20261206")).toBeNull();
    expect(parseCompareFromSearch("?vs=gfs.latest")).toBeNull();
    // An observation window has no cycle to set beside a forecast.
    expect(parseCompareFromSearch("?vs=himawari")).toBeNull();
  });

  it("names a radar window by its source alone", () => {
    expect(parseCompareFromSearch("?vs=mrms")).toEqual({ model: "mrms", run: null });
    expect(parseCompareFromSearch("?vs=jma")).toEqual({ model: "jma", run: null });
    // A window has no cycle to name.
    expect(parseCompareFromSearch("?vs=mrms.2026120612")).toBeNull();
    // Nor does a volume, the aurora or a mosaic share a field with a forecast.
    expect(parseCompareFromSearch("?vs=mrms3d")).toBeNull();
    expect(parseCompareFromSearch("?vs=aurora")).toBeNull();
    expect(parseCompareFromSearch("?vs=geo")).toBeNull();
  });

  it("writes the comparison back, and takes it away", () => {
    expect(compareParam({ model: "ecmwf", run: null })).toBe("ecmwf");
    expect(compareParam({ model: "gfs", run: "2026120612" })).toBe("gfs.2026120612");
    expect(searchWithCompare("?type=precip", { model: "gfs", run: "2026120612" })).toBe(
      "?type=precip&vs=gfs.2026120612",
    );
    expect(searchWithCompare("?type=precip&vs=ecmwf", null)).toBe("?type=precip");
    const round = searchWithCompare("", { model: "hrrr", run: "2026120621" });
    expect(parseCompareFromSearch(round)).toEqual({ model: "hrrr", run: "2026120621" });
  });
});

describe("the split", () => {
  it("stays within its travel", () => {
    expect(clampSplit(0.5)).toBe(0.5);
    expect(clampSplit(-1)).toBe(SPLIT_MIN);
    expect(clampSplit(2)).toBe(SPLIT_MAX);
    expect(clampSplit(Number.NaN)).toBe(SPLIT_DEFAULT);
  });

  it("steps with the arrow keys, further with Shift, to the ends with Home and End", () => {
    expect(splitAfterKey(0.5, "ArrowRight", false)).toBeCloseTo(0.5 + SPLIT_STEP);
    expect(splitAfterKey(0.5, "ArrowLeft", false)).toBeCloseTo(0.5 - SPLIT_STEP);
    expect(splitAfterKey(0.5, "ArrowUp", true)).toBeCloseTo(0.5 + SPLIT_BIG_STEP);
    expect(splitAfterKey(0.5, "ArrowDown", true)).toBeCloseTo(0.5 - SPLIT_BIG_STEP);
    expect(splitAfterKey(SPLIT_MAX, "ArrowRight", true)).toBe(SPLIT_MAX);
    expect(splitAfterKey(0.5, "Home", false)).toBe(SPLIT_MIN);
    expect(splitAfterKey(0.5, "End", false)).toBe(SPLIT_MAX);
    expect(splitAfterKey(0.5, "Enter", false)).toBeNull();
  });

  it("follows the pointer across the map's box", () => {
    expect(splitAtPointer(600, 100, 1000)).toBeCloseTo(0.5);
    expect(splitAtPointer(0, 100, 1000)).toBe(SPLIT_MIN);
    expect(splitAtPointer(5000, 100, 1000)).toBe(SPLIT_MAX);
    expect(splitAtPointer(600, 100, 0)).toBe(SPLIT_DEFAULT);
  });
});

describe("comparesWithItself", () => {
  it("is the same model on the same cycle, a live run read as its cycle", () => {
    expect(comparesWithItself({ model: "gfs", run: "2026120618" }, { model: "gfs", run: "2026120618" }, null)).toBe(
      true,
    );
    expect(comparesWithItself({ model: "gfs", run: null }, { model: "gfs", run: null }, "2026120618")).toBe(true);
    expect(comparesWithItself({ model: "gfs", run: "2026120618" }, { model: "gfs", run: null }, "2026120618")).toBe(
      true,
    );
  });

  it("is not another cycle or another model", () => {
    expect(comparesWithItself({ model: "gfs", run: "2026120618" }, { model: "gfs", run: "2026120612" }, null)).toBe(
      false,
    );
    expect(comparesWithItself({ model: "gfs", run: "2026120612" }, { model: "ecmwf", run: "2026120612" }, null)).toBe(
      false,
    );
    expect(comparesWithItself({ model: "gfs", run: "2026120612" }, { model: "gfs", run: null }, null)).toBe(false);
  });
});

describe("swipeComparable", () => {
  it("takes any forecast", () => {
    expect(swipeComparable({ bundles: ["tmp2m", "prate"] })).toBe(true);
    expect(swipeComparable({ bundles: [] })).toBe(true);
  });

  it("takes an observation window that publishes a radar field", () => {
    expect(swipeComparable({ observation: true, bundles: ["cref"] })).toBe(true);
    expect(swipeComparable({ observation: true, bundles: ["prate"] })).toBe(true);
    expect(swipeComparable({ observation: true, bundles: ["cref", "prate", "rqi"] })).toBe(true);
  });

  it("refuses a window with no radar field, and any mosaic", () => {
    expect(swipeComparable({ observation: true, bundles: ["ir104", "vis064"] })).toBe(false);
    expect(swipeComparable({ observation: true, bundles: ["refl3d"] })).toBe(false);
    expect(swipeComparable({ observation: true, bundles: [] })).toBe(false);
    expect(swipeComparable({ observation: true, mosaic: true, bundles: ["cref"] })).toBe(false);
    expect(swipeComparable({ mosaic: true, bundles: ["tmp2m"] })).toBe(false);
  });
});

describe("the tags' short spelling", () => {
  it("names a cycle by its hour", () => {
    expect(runHourLabel("2026120618")).toBe("18Z");
  });

  it("gives A its hour, B its model and hour, a window its source", () => {
    expect(shortSideLabel("A", "GFS", "2026120618", false)).toBe("A · 18Z");
    expect(shortSideLabel("B", "ECMWF", "2026120612", false)).toBe("B · ECMWF 12Z");
    expect(shortSideLabel("A", "NOAA-MRMS", "2026120700", true)).toBe("A · NOAA-MRMS");
    expect(shortSideLabel("B", "HRRR", null, false)).toBe("B · HRRR");
  });
});
