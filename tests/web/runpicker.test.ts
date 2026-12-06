import { describe, expect, it } from "vitest";
import { pinnedRunVerdict, runInstant } from "../../web/src/app/runpicker";
import { parseRunFromSearch, searchWithRun } from "../../web/src/app/urlstate";
import { sourceRuns } from "../../web/src/data/stacfetch";

describe("sourceRuns", () => {
  it("reads the Collection's runs as run ids, live first", () => {
    const collection = { "xue:live": "gfs.2026120606", "xue:runs": ["gfs.2026120606", "gfs.2026120600"] };
    expect(sourceRuns(collection, "gfs")).toEqual(["2026120606", "2026120600"]);
  });

  it("drops what is not one of the source's runs", () => {
    const collection = {
      "xue:runs": ["gfs.2026120606", "ecmwf.2026120600", "gfs.20261206", "../x", 7, "gfs.2026120606"],
    };
    expect(sourceRuns(collection, "gfs")).toEqual(["2026120606"]);
  });

  it("lists nothing for a Collection without the field", () => {
    expect(sourceRuns({ "xue:live": "gfs.2026120606" }, "gfs")).toEqual([]);
    expect(sourceRuns(null, "gfs")).toEqual([]);
  });
});

describe("?run=", () => {
  it("names a cycle by its ten digits, or nothing", () => {
    expect(parseRunFromSearch("?run=2026120512")).toBe("2026120512");
    expect(parseRunFromSearch("?run=20261205")).toBeNull();
    expect(parseRunFromSearch("?run=latest")).toBeNull();
    expect(parseRunFromSearch("")).toBeNull();
  });

  it("is written for a pin and dropped for the live run", () => {
    expect(searchWithRun("?type=wind", "2026120512")).toBe("?type=wind&run=2026120512");
    expect(searchWithRun("?type=wind&run=2026120512", null)).toBe("?type=wind");
  });
});

describe("pinnedRunVerdict", () => {
  it("keeps a pin the bucket keeps and drops one it no longer does", () => {
    expect(pinnedRunVerdict("2026120600", ["2026120606", "2026120600"])).toBe("stay");
    expect(pinnedRunVerdict("2026120600", ["2026120612", "2026120606"])).toBe("drop");
    expect(pinnedRunVerdict("2026120606", ["2026120606", "2026120600"])).toBe("live");
    expect(pinnedRunVerdict("2026120600", [])).toBe("stay");
  });
});

describe("runInstant", () => {
  it("is the cycle's hour in UTC", () => {
    expect(runInstant("2026120512")).toBe("2026-12-05T12:00:00Z");
  });
});
