import { describe, expect, it } from "vitest";

import { CONTOUR_EMPHASIS_WIDTH, CONTOUR_WIDTH, contourStyleFor } from "../../web/src/render/contourstyle";
import { identityForBundleId } from "../../web/src/data/identity";
import type { BundleVariable } from "../../web/src/data/manifest";
import { contourSmoothingCells, pressureLevelForIdentity } from "../../web/src/data/pressure";

function variable(id: string, quantization: BundleVariable["quantization"]): BundleVariable {
  return { id, quantization } as unknown as BundleVariable;
}

const LINEAR = {
  type: "linear",
  offset: 4000,
  scale: 2,
  maximumCode: 255,
} as unknown as BundleVariable["quantization"];

describe("contour style", () => {
  it("charts a height surface at its level's interval, off the file's own codebook", () => {
    const level = pressureLevelForIdentity(identityForBundleId("hgt500"))!;
    const style = contourStyleFor(variable("hgt500", LINEAR))!;
    expect(style.interval).toBe(level.contourInterval);
    expect(style.offset).toBe(4000);
    expect(style.scale).toBe(2);
    expect(style.lineWidth).toBe(CONTOUR_WIDTH);
    expect(style.emphasisWidth).toBe(CONTOUR_EMPHASIS_WIDTH);
    expect(style.fillAlpha).toBeGreaterThan(0);
    expect(style.smoothing).toBe(contourSmoothingCells(0.25));
  });

  it("draws an overlay without a fill and smooths by the grid's step", () => {
    const style = contourStyleFor(variable("hgt500", LINEAR), identityForBundleId("hgt500"), true, 0.1)!;
    expect(style.fillAlpha).toBe(0);
    expect(style.smoothing).toBe(contourSmoothingCells(0.1));
  });

  it("has no chart for a filled field or a logarithmic codebook", () => {
    expect(contourStyleFor(variable("tmp2m", LINEAR))).toBeNull();
    const log = { type: "log", maximumCode: 255 } as unknown as BundleVariable["quantization"];
    expect(contourStyleFor(variable("hgt500", log))).toBeNull();
  });
});
