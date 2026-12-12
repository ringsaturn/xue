// The temperature anomaly: a registered variable no source publishes. Its
// chart is reached by its id and by its parameter block alike, and its value
// converts as a difference.
import { describe, expect, it } from "vitest";

import { isobaricLegend, scalarLegendRange, TEMPERATURE_ANOMALY_CHART_MAX } from "../../web/src/data/charts";
import {
  identifyBundle,
  identityForBundleId,
  identityForParameter,
  registeredBundleId,
} from "../../web/src/data/identity";
import { familyOf } from "../../web/src/data/levels";
import { type BundleParameter, KNOWN_BUNDLE_IDS } from "../../web/src/data/manifest";
import { REGISTRY } from "../../web/src/data/registry";
import { specForIdentity, variableSpec } from "../../web/src/data/variables";
import { buildPalette, decodeValue, rampLookup } from "../../web/src/render/palettes";
import {
  convertFileLegendLabel,
  convertLegendLabel,
  displayValue,
  formatValueReadout,
  setUnitPreset,
  variableDisplayUnit,
  variableDisplayValue,
} from "../../web/src/ui/units";
import { publishedBundleIds, REGISTRY_DOCUMENT, registryEntries, registryVariable } from "./helpers";

const ID = "tmpa2m";

/** The registry both encoders build from (`rust/xue/registry.json`). */
const entry = registryEntries([ID])[ID]!;
const PARAMETER: BundleParameter = entry.parameter;

/** The variable as `xue era5-annual` writes it, in the `quality` profile. */
const ANOMALY = registryVariable(ID, entry, entry.quality);

const IDENTITY = { family: ID, level: null, vector: false };

/** The code of a value in the anomaly's codebook. */
const code = (degrees: number) => (degrees + 8) / 0.0625;
const colorAt = (palette: Uint8Array, degrees: number) => [
  ...palette.subarray(code(degrees) * 4, code(degrees) * 4 + 4),
];

describe("the temperature anomaly's registration", () => {
  it("is GRIB2 0/0/9 at 2 m, in degrees Celsius, on a codebook with 0 at code 128", () => {
    expect(PARAMETER).toEqual({
      discipline: 0,
      parameterCategory: 0,
      parameterNumber: 9,
      typeOfFirstFixedSurface: 103,
      scaleFactorOfFirstFixedSurface: 0,
      scaledValueOfFirstFixedSurface: 2,
    });
    expect(entry.label).toBe("2 meter temperature anomaly");
    expect(entry.unit).toBe("°C");
    expect(entry.quality).toEqual({
      type: "linear",
      offset: -8,
      scale: 0.0625,
      minimumCode: 0,
      maximumCode: 254,
      nodataCode: 255,
    });
    expect(entry.compact).toEqual({ ...entry.quality, scale: 0.125, maximumCode: 127 });
    expect(decodeValue(ANOMALY, 128)).toBe(0);
    expect(REGISTRY.variables[ID].parameter).toEqual(PARAMETER);
    expect(REGISTRY.variables[ID].quality).toEqual(entry.quality);
  });

  it("is published by no source", () => {
    expect(publishedBundleIds().has(ID)).toBe(false);
    for (const [source, { bundleScalarIds }] of Object.entries(REGISTRY_DOCUMENT.sources)) {
      expect(bundleScalarIds, source).not.toContain(ID);
    }
  });
});

describe("the temperature anomaly's identity", () => {
  it("is read off the parameter block, on the 2 m surface only", () => {
    expect(identityForParameter(PARAMETER)).toEqual(IDENTITY);
    expect(identifyBundle([ANOMALY])?.identity).toEqual(IDENTITY);
    // A statistical process beside the block is no part of it.
    expect(identityForParameter({ ...PARAMETER, typeOfStatisticalProcessing: 0 })).toEqual(IDENTITY);
    expect(identityForParameter({ ...PARAMETER, scaledValueOfFirstFixedSurface: 10 })).toBeNull();
    expect(identityForParameter({ ...PARAMETER, typeOfFirstFixedSurface: 1 })).toBeNull();
    // The 2 m temperature itself is another parameter number.
    expect(identityForParameter({ ...PARAMETER, parameterNumber: 0 })).toEqual({
      family: "tmp",
      level: null,
      vector: false,
    });
  });

  it("is what the id reads as, and names the registered bundle back", () => {
    expect(KNOWN_BUNDLE_IDS).toContain(ID);
    expect(identityForBundleId(ID)).toEqual(IDENTITY);
    expect(registeredBundleId(identityForParameter(PARAMETER))).toBe(ID);
    expect(specForIdentity(identityForParameter(PARAMETER))?.id).toBe(ID);
  });
});

describe("the temperature anomaly's row", () => {
  it("is a temperature field on the coat's ground, behind no family's tile", () => {
    const spec = variableSpec(ID)!;
    expect(spec.chart).toBe(ID);
    expect(spec.level).toBeNull();
    expect(spec.vector).toBe(false);
    expect(spec.statistic).toBeNull();
    expect(spec.family).toBeNull();
    expect(familyOf(ID)).toBeNull();
    expect(spec.group).toBe("temperature");
    expect(spec.ground).toBe("coat");
    expect(spec.sampling).toBe("smooth");
    expect(spec.code).toBe("TMPA 2M");
    expect(spec.title).toEqual(["Temperature", "Anomaly"]);
    expect(spec.label()).toBe("2 m temperature anomaly");
    expect(spec.urlName).toBe("tempanomaly");
    expect(spec.urlAliases).toEqual(["anomaly", "tmpa"]);
    expect(spec.showcaseCode).toBe("TEMP ANOM");
    expect(spec.legendGradient).toBe("palette");
    expect(spec.legendKey).toBeNull();
  });
});

describe("the temperature anomaly's palette", () => {
  const palette = buildPalette(ANOMALY, identityForParameter(PARAMETER));

  it("paints the eleven colours at every half degree, opaque", () => {
    const colors = [
      [11, 47, 99],
      [27, 85, 153],
      [63, 131, 196],
      [127, 177, 220],
      [188, 213, 234],
      [239, 239, 239],
      [242, 201, 187],
      [232, 154, 133],
      [213, 99, 79],
      [176, 42, 53],
      [111, 15, 34],
    ];
    colors.forEach((rgb, index) => {
      expect(colorAt(palette, -TEMPERATURE_ANOMALY_CHART_MAX + index * 0.5)).toEqual([...rgb, 255]);
    });
    expect(colorAt(palette, 0)).toEqual([239, 239, 239, 255]);
  });

  it("holds the end colours past the chart's ends and leaves the reserved code unpainted", () => {
    expect(colorAt(palette, -8)).toEqual([11, 47, 99, 255]);
    expect(colorAt(palette, -3)).toEqual([11, 47, 99, 255]);
    expect(colorAt(palette, 3)).toEqual([111, 15, 34, 255]);
    expect(colorAt(palette, 7.875)).toEqual([111, 15, 34, 255]);
    expect([...palette.subarray(255 * 4)]).toEqual([0, 0, 0, 0]);
  });

  it("is the palette its id alone builds", () => {
    // What a poster, a showcase card or a page painting the store itself builds.
    expect(buildPalette(ANOMALY)).toEqual(palette);
    expect(rampLookup(ANOMALY)(1)).toEqual([232, 154, 133, 255]);
    // An explicit null is the generic ramp over the codebook.
    expect(buildPalette(ANOMALY, null)).not.toEqual(palette);
  });
});

describe("the temperature anomaly's legend", () => {
  it("spans the whole ramp with six signed ticks a degree apart", () => {
    const identity = identityForParameter(PARAMETER)!;
    expect(scalarLegendRange(identity)).toEqual([-TEMPERATURE_ANOMALY_CHART_MAX, TEMPERATURE_ANOMALY_CHART_MAX]);
    const ticks = ["+2.5", "+1.5", "+0.5", "-0.5", "-1.5", "-2.5"];
    expect(isobaricLegend(identity)).toEqual(ticks);
    expect(variableSpec(ID)!.legend()).toEqual(ticks);
  });

  it("is ticked from the span's top to its bottom, inside the codebook", () => {
    // The contract registries.test.ts holds each single-surface family to.
    const [low, high] = scalarLegendRange(identityForBundleId(ID)!)!;
    const legend = isobaricLegend(identityForBundleId(ID)!)!;
    expect(legend).toHaveLength(6);
    expect(Number(legend[0])).toBe(high);
    expect(Number(legend[5])).toBe(low);
    expect(low).toBeGreaterThanOrEqual(entry.quality.offset);
    expect(high).toBeLessThanOrEqual(entry.quality.offset + entry.quality.maximumCode * entry.quality.scale);
  });
});

describe("the temperature anomaly's unit", () => {
  it("reads as a difference of temperatures, never a temperature", () => {
    expect(variableDisplayUnit(ANOMALY)).toBe("°C");
    expect(variableDisplayValue(ANOMALY, 1.5)).toBeCloseTo(1.5, 10);
    expect(variableDisplayValue(ANOMALY, -0.25)).toBeCloseTo(-0.25, 10);
    expect(formatValueReadout(ANOMALY, variableDisplayValue(ANOMALY, 0.3125))).toBe("0.31");
    setUnitPreset("imperial");
    expect(variableDisplayUnit(ANOMALY)).toBe("°F");
    expect(variableDisplayValue(ANOMALY, 1.5)).toBeCloseTo(2.7);
    expect(variableDisplayValue(ANOMALY, 0)).toBe(0);
    // The block says so whichever unit a file spells the difference in.
    expect(displayValue("K", 1.5, PARAMETER)).toBeCloseTo(2.7);
    // The same number under the 2 m temperature's block is a temperature.
    expect(displayValue(entry.unit, 0, { ...PARAMETER, parameterNumber: 0 })).toBeCloseTo(32);
  });

  it("relabels its legend without the offset, keeping a decimal in degrees Fahrenheit", () => {
    const ticks = isobaricLegend(identityForBundleId(ID)!)!;
    expect(ticks.map((tick) => convertLegendLabel(entry.unit, tick, PARAMETER))).toEqual(ticks);
    // A codebook-spanning legend in the file's own unit.
    expect(convertFileLegendLabel(entry.unit, "-8", PARAMETER)).toBe("-8");
    setUnitPreset("imperial");
    expect(ticks.map((tick) => convertLegendLabel(entry.unit, tick, PARAMETER))).toEqual([
      "+4.5",
      "+2.7",
      "+0.9",
      "-0.9",
      "-2.7",
      "-4.5",
    ]);
    expect(convertFileLegendLabel(entry.unit, "5", PARAMETER)).toBe("9");
    expect(convertFileLegendLabel(entry.unit, "0", PARAMETER)).toBe("0");
  });
});
