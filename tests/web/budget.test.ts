import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bundleLongitudeSpan,
  bundleVariantBudget,
  constrainedConnection,
  gridWidthAtZoom,
  mosaicBudget,
  planeCellBudget,
  slowConnection,
  VOLUME_SHARE_FLOOR,
  volumeBudget,
  zarrPayloadBudgetBytes,
} from "../../web/src/app/budget";
import { MEBIBYTE } from "../../web/src/app/planecache";
import { type ForecastManifest, VOLUME_BUNDLE_LEVELS } from "../../web/src/data/manifest";

type Descriptor = ForecastManifest["bundles"][number];

const WORLD = { west: -180, east: 180, south: -90, north: 90 };

function device(connection: { saveData?: boolean; effectiveType?: string } | undefined, deviceMemory?: number): void {
  vi.stubGlobal("navigator", { connection, deviceMemory });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connection and device probes", () => {
  it("reads 2G and Save-Data as constrained, 3G only as slow", () => {
    device({ effectiveType: "slow-2g" });
    expect(constrainedConnection()).toBe(true);
    expect(slowConnection()).toBe(true);
    device({ effectiveType: "3g" });
    expect(constrainedConnection()).toBe(false);
    expect(slowConnection()).toBe(true);
    device({ effectiveType: "4g", saveData: true });
    expect(constrainedConnection()).toBe(true);
    device(undefined);
    expect(constrainedConnection()).toBe(false);
    expect(slowConnection()).toBe(false);
  });

  it("halves the cells on a small device and quarters them on a constrained link", () => {
    device({ effectiveType: "4g" });
    expect(planeCellBudget()).toBe(2_500_000);
    device({ effectiveType: "4g" }, 4);
    expect(planeCellBudget()).toBe(1_250_000);
    device({ effectiveType: "2g" }, 8);
    expect(planeCellBudget()).toBe(625_000);
  });

  it("sizes the Zarr worker's chunk budget by memory and link", () => {
    device({ effectiveType: "4g" });
    expect(zarrPayloadBudgetBytes()).toBe(192 * MEBIBYTE);
    device({ effectiveType: "4g" }, 2);
    expect(zarrPayloadBudgetBytes()).toBe(96 * MEBIBYTE);
    device({ effectiveType: "2g" });
    expect(zarrPayloadBudgetBytes()).toBe(64 * MEBIBYTE);
  });
});

describe("grid width", () => {
  it("is the world's CSS width with the pixel ratio capped at two", () => {
    expect(gridWidthAtZoom(0, 1)).toBe(512);
    expect(gridWidthAtZoom(1, 2)).toBe(2048);
    expect(gridWidthAtZoom(1, 3)).toBe(2048);
  });
});

describe("bundle budgets", () => {
  const variantsOnly = {
    variable: "tmp2m",
    variants: [
      { width: 720, height: 361 },
      { width: 360, height: 181 },
    ],
  } as unknown as Descriptor;

  it("takes a bundle with no poster as the whole world", () => {
    expect(bundleLongitudeSpan(variantsOnly)).toBe(360);
  });

  it("doubles the widest variant for the full grid when there is no poster", () => {
    device({ effectiveType: "4g" });
    expect(bundleVariantBudget(variantsOnly, [], WORLD)).toEqual({
      cells: 2_500_000,
      fullGrid: { width: 1440, height: 722 },
      visibleShare: 1,
    });
  });

  it("has nothing to weigh without a poster or variants", () => {
    expect(bundleVariantBudget({ variable: "tmp2m" } as unknown as Descriptor, [], WORLD)).toBeUndefined();
  });

  it("leaves a non-volume budget alone and spreads a volume's over its levels", () => {
    const budget = { cells: 1_000_000, fullGrid: { width: 10, height: 10 }, visibleShare: 0.1 };
    expect(volumeBudget("tmp2m", budget, WORLD, null)).toBe(budget);
    const [id, levels] = [...VOLUME_BUNDLE_LEVELS][0]!;
    expect(volumeBudget(id, budget, WORLD, null)).toEqual({
      ...budget,
      cells: (1_000_000 * 5) / levels,
      visibleShare: VOLUME_SHARE_FLOOR,
    });
  });

  it("sums a mosaic's members and leaves a lone run as given", () => {
    const budget = { cells: 1_000_000, fullGrid: { width: 10, height: 10 }, visibleShare: 0.5 };
    expect(mosaicBudget("dust", budget, null, WORLD)).toBe(budget);
    const member = (variable: string) => ({ manifest: { bundles: [{ variable }] } as unknown as ForecastManifest });
    // Members without posters each count as wholly in view; one without
    // the bundle does not count.
    expect(mosaicBudget("dust", budget, [member("dust"), member("dust"), member("other")], WORLD)?.visibleShare).toBe(
      2,
    );
  });
});
