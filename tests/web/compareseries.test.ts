import { describe, expect, it } from "vitest";
import {
  type BundleVariable,
  FORECAST_MODEL_IDS,
  FORECAST_MODELS,
  type VariableBundleDescriptor,
} from "../../web/src/data/manifest";
import { comparableModels, pointStoreOf } from "../../web/src/pages/compare/series";
import { buildPalette, decodeValue, rampLookup } from "../../web/src/render/palettes";

describe("pointStoreOf", () => {
  const zarr = { path: "bundles.zarr", byteLength: 10, crc32: "00000001" };
  const series = { path: "tmp2m.series.zarr", byteLength: 20, crc32: "00000002" };
  const descriptor = { variable: "tmp2m", zarr } as unknown as VariableBundleDescriptor;

  it("reads the series companion where the bundle ships one, else the map store", () => {
    expect(pointStoreOf({ ...descriptor, series })).toEqual(series);
    expect(pointStoreOf(descriptor)).toEqual(zarr);
  });
});

describe("rampLookup", () => {
  const variable = (scale: number, maximumCode: number, nodataCode: number) =>
    ({
      id: "tmp2m",
      quantization: { type: "linear", offset: -90, scale, minimumCode: 0, maximumCode, nodataCode },
    }) as unknown as BundleVariable;

  it("gives one reading one colour under a byte codebook and a sixteen-bit one", () => {
    const bytes = variable(0.5, 250, 255);
    const wide = variable(0.1, 1500, 65535);
    const palette = buildPalette(bytes);
    for (const code of [60, 180, 240]) {
      const value = decodeValue(bytes, code)!;
      expect(rampLookup(wide)(value)).toEqual([...palette.subarray(code * 4, code * 4 + 4)]);
    }
  });
});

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
