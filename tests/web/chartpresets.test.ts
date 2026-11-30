import { describe, expect, it } from "vitest";

import { CHART_PRESETS, publishedChartPresets } from "../../web/src/data/chartpresets";
import { offeredMembers } from "../../web/src/data/levels";
import { KNOWN_BUNDLE_IDS } from "../../web/src/data/manifest";
import { isPressureBundle } from "../../web/src/data/pressure";

describe("chart presets", () => {
  it("fill a field the shell knows under a pressure surface", () => {
    for (const { fill, lines } of CHART_PRESETS) {
      expect(KNOWN_BUNDLE_IDS as readonly string[]).toContain(fill);
      expect(isPressureBundle(fill)).toBe(false);
      expect(isPressureBundle(lines)).toBe(true);
    }
  });

  it("name only surfaces the level row offers, so the row can show them", () => {
    for (const { fill, lines } of CHART_PRESETS) {
      expect(offeredMembers([fill, lines], null)).toEqual([fill, lines]);
    }
  });

  it("are listed once each", () => {
    const keys = CHART_PRESETS.map(({ fill, lines, thickness }) => `${fill}+${lines}+${thickness ?? false}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("list only the charts a run ships both halves of", () => {
    const shipped = new Set(["tmp850", "hgt500", "tmp2m", "wind250"]);
    expect(publishedChartPresets((id) => shipped.has(id))).toEqual([{ fill: "tmp850", lines: "hgt500" }]);
    expect(publishedChartPresets(() => false)).toEqual([]);
    // The thickness chart needs both height surfaces besides its own pair.
    const surface = new Set(["prate", "prmsl", "hgt500"]);
    expect(publishedChartPresets((id) => surface.has(id))).toEqual([{ fill: "prate", lines: "prmsl" }]);
    surface.add("hgt1000");
    expect(publishedChartPresets((id) => surface.has(id))).toContainEqual({
      fill: "prate",
      lines: "prmsl",
      thickness: true,
    });
  });
});
