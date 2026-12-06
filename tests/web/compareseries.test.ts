import { describe, expect, it } from "vitest";
import { FORECAST_MODEL_IDS, FORECAST_MODELS } from "../../web/src/data/manifest";
import { comparableModels } from "../../web/src/pages/compare/series";

describe("comparableModels", () => {
  it("compares only forecasts the viewer offers", () => {
    const models = comparableModels();
    expect(models).toContain("gfs");
    expect(models).toContain("ecmwf");
    // A paused source keeps its registry entry and pointer name, but the
    // viewer no longer offers it and its runs are off the bucket.
    expect(FORECAST_MODELS.ifshres.latestFilename).toBeDefined();
    expect(models).not.toContain("ifshres");
    for (const id of models) {
      expect(FORECAST_MODEL_IDS).toContain(id);
      expect(FORECAST_MODELS[id].observation).toBeFalsy();
    }
  });
});
