import { describe, expect, it } from "vitest";
import { compareParam, parseCompareFromSearch, searchWithCompare } from "../../web/src/app/urlstate";
import {
  clampSplit,
  comparesWithItself,
  SPLIT_BIG_STEP,
  SPLIT_DEFAULT,
  SPLIT_MAX,
  SPLIT_MIN,
  SPLIT_STEP,
  splitAfterKey,
  splitAtPointer,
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
