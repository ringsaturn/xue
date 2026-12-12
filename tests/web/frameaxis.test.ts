import { describe, expect, it } from "vitest";

import { createFrameAxis, dayOfYear, type FrameAxisDeps, formatUtcDay, recordYear } from "../../web/src/app/frameaxis";
import type { BundleMetadata } from "../../web/src/data/manifest";

const RUN = "2026-08-15T06:00:00Z";

function axis(time: BundleMetadata["time"] | null, overrides: Partial<FrameAxisDeps> = {}) {
  const metadata = time ? ({ runTime: RUN, time } as unknown as BundleMetadata) : null;
  return createFrameAxis({
    page: { metadata, activeCase: null, selectedModelId: "gfs" },
    FRAME_COUNT: 161,
    frameIntervalMs: 100,
    formatCompactDate: (value) => new Date(value).toISOString(),
    imageryMode: () => false,
    formatGibsDay: () => "",
    ...overrides,
  });
}

describe("frame axis", () => {
  it("has the placeholder count and no offsets before a manifest", () => {
    const frames = axis(null);
    expect(frames.frameCount()).toBe(161);
    expect(frames.frameAxis()).toEqual([]);
    expect(frames.frameOffset(4)).toBe(4);
    expect(frames.isStaticAxis()).toBe(false);
  });

  it("maps index, offset, lead and valid time on a mixed-step axis", () => {
    const frames = axis({ firstForecastHour: 0, frameCount: 4, hours: [0, 1, 2, 5] } as BundleMetadata["time"]);
    expect(frames.frameAxis()).toEqual([0, 1, 2, 5]);
    expect(frames.frameLeadSeconds(3)).toBe(5 * 3600);
    expect(frames.frameValidTime(3)).toBe(Date.parse(RUN) + 5 * 3600 * 1000);
    expect(frames.frameIndexForOffset(5)).toBe(3);
    expect(frames.frameIndexForOffset(4)).toBe(-1);
    // Ties go to the earlier frame.
    expect(frames.nearestFrameIndex(3.5 * 3600)).toBe(2);
    expect(frames.nearestFrameIndexForValidTime(Date.parse(RUN) + 4.9 * 3600 * 1000)).toBe(3);
    // The three-hour step holds three times as long.
    expect(frames.frameHoldMs(3)).toBe(300);
    expect(frames.frameHoldMs(1)).toBe(100);
  });

  it("reads a forecast frame by its hour, with minutes on a sub-hourly axis", () => {
    const hourly = axis({
      unitSeconds: 3600,
      firstFrameOffset: 0,
      frameCount: 60,
      frameStep: 1,
    } as BundleMetadata["time"]);
    expect(hourly.formatLead(58)).toBe("F058");
    const tenMinute = axis({
      unitSeconds: 600,
      firstFrameOffset: 0,
      frameCount: 12,
      frameStep: 1,
    } as BundleMetadata["time"]);
    expect(tenMinute.formatLead(7)).toBe("F001:10");
  });

  it("is static with one frame", () => {
    expect(axis({ firstForecastHour: 0, stepHours: 1, frameCount: 1 } as BundleMetadata["time"]).isStaticAxis()).toBe(
      true,
    );
  });
});

/** A case's axis: forty-seven frames an hour apart from `runTime`. */
function record(timeline: "daily" | "yearly" | undefined, runTime = "1979-01-01T00:00:00Z") {
  const time = { unitSeconds: 3600, firstFrameOffset: 0, frameCount: 47, frameStep: 1 };
  return createFrameAxis({
    page: {
      metadata: { runTime, time } as unknown as BundleMetadata,
      activeCase: { modelId: "era5", timeline } as unknown as FrameAxisDeps["page"]["activeCase"],
      selectedModelId: "gfs",
    },
    FRAME_COUNT: 161,
    frameIntervalMs: 100,
    formatCompactDate: (value) => new Date(value).toISOString(),
    imageryMode: () => false,
    formatGibsDay: () => "",
  });
}

describe("a record of years", () => {
  it("names a frame by the run time's UTC year plus its offset", () => {
    expect(recordYear("1979-01-01T00:00:00Z", 0)).toBe(1979);
    expect(recordYear("1979-01-01T00:00:00Z", 46)).toBe(2025);
    // The UTC year, whatever offset the run time is spelled with.
    expect(recordYear("1979-12-31T23:00:00-02:00", 1)).toBe(1981);

    const years = record("yearly");
    expect(years.showingYearlyRecord()).toBe(true);
    expect(years.showingRecord()).toBe(true);
    expect(years.showingDailyRecord()).toBe(false);
    expect(years.showingCaseForecast()).toBe(false);
    expect(years.formatLead(0)).toBe("1979");
    expect(years.formatLead(45)).toBe("2024");
    // The tooltip and the probe: the year alone, no zone and no instant.
    expect(years.frameStampLine(45)).toBe("2024");
    expect(years.frameYears()).toEqual([...Array(47).keys()].map((offset) => 1979 + offset));
  });

  it("counts the offset in the axis's own units, gaps included", () => {
    const frames = createFrameAxis({
      page: {
        metadata: {
          runTime: "1950-06-01T12:00:00Z",
          time: { unitSeconds: 360, firstFrameOffset: 0, frameCount: 3, frameOffsets: [0, 7, 30] },
        } as unknown as BundleMetadata,
        activeCase: { modelId: "era5", timeline: "yearly" } as unknown as FrameAxisDeps["page"]["activeCase"],
        selectedModelId: "gfs",
      },
      FRAME_COUNT: 161,
      frameIntervalMs: 100,
      formatCompactDate: () => "",
      imageryMode: () => false,
      formatGibsDay: () => "",
    });
    expect(frames.frameYears()).toEqual([1950, 1957, 1980]);
    expect(frames.formatLead(2)).toBe("1980");
  });

  it("leaves the nominal instant as the frame's key on the axis", () => {
    // What `?time=`, the embed API and the overlays' joins go by.
    const years = record("yearly");
    expect(years.frameValidTime(45)).toBe(Date.parse("1979-01-02T21:00:00Z"));
    expect(years.nearestFrameIndexForValidTime(Date.parse("1979-01-02T21:00:00Z"))).toBe(45);
  });

  it("is no reading of any other case", () => {
    const daily = record("daily", "2010-05-01T00:00:00Z");
    expect(daily.showingYearlyRecord()).toBe(false);
    expect(daily.showingRecord()).toBe(true);
    expect(daily.frameYears()).toBeNull();
    expect(daily.formatLead(0)).toBe("2010-05-01");
    expect(daily.frameStampLine(0)).toBe("2010-05-01 UTC");

    const forecast = record(undefined, "2026-08-15T06:00:00Z");
    expect(forecast.showingRecord()).toBe(false);
    expect(forecast.showingCaseForecast()).toBe(true);
    expect(forecast.frameYears()).toBeNull();
    expect(forecast.formatLead(45)).toBe("F045");

    // The live viewer, with no case open.
    expect(axis({ firstForecastHour: 0, stepHours: 1, frameCount: 4 } as BundleMetadata["time"]).showingRecord()).toBe(
      false,
    );
  });
});

describe("day helpers", () => {
  it("counts the UTC day of the year and names the day", () => {
    expect(dayOfYear(Date.UTC(2026, 0, 1, 23))).toBe(1);
    expect(dayOfYear(Date.UTC(2024, 11, 31))).toBe(366);
    expect(formatUtcDay(Date.UTC(2010, 4, 1, 12))).toBe("2010-05-01");
  });
});
