import { describe, expect, it } from "vitest";

import { createFrameAxis, dayOfYear, formatUtcDay, type FrameAxisDeps } from "../../web/src/app/frameaxis";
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

describe("day helpers", () => {
  it("counts the UTC day of the year and names the day", () => {
    expect(dayOfYear(Date.UTC(2026, 0, 1, 23))).toBe(1);
    expect(dayOfYear(Date.UTC(2024, 11, 31))).toBe(366);
    expect(formatUtcDay(Date.UTC(2010, 4, 1, 12))).toBe("2010-05-01");
  });
});
