import { describe, expect, it } from "vitest";

import {
  identifyBundle,
  identityForBundleId,
  identityForParameter,
  registeredBundleId,
  type ChartFamily,
} from "../../web/src/data/identity";
import {
  AEROSOL_CHARTS,
  FAMILIES,
  aerosolChart,
  familyLevels,
  familyMembers,
  familyOf,
  familyVariants,
  isAerosolFamily,
  isobaricLegend,
  levelCode,
  logLegend,
  scalarLegendRange,
} from "../../web/src/data/levels";
import {
  AEROSOL_IDS,
  FORECAST_MODELS,
  KNOWN_BUNDLE_IDS,
  isVectorBundle,
  parseBundleMetadata,
  type BundleAerosol,
  type BundleParameter,
  type BundleVariable,
  type LogQuantization,
} from "../../web/src/data/manifest";
import { meteogramRows } from "../../web/src/features/probe/meteogram";
import { buildPalette, decodeValue, encodeLog } from "../../web/src/render/palettes";
import { displayUnit } from "../../web/src/ui/units";
import { parseModelFromSearch } from "../../web/src/app/urlstate";
import { FIELD_GROUPS, variableIds, variableSpec } from "../../web/src/data/variables";
import { metadataJson, registryEntries, registryVariable, rgba, type RegistryEntry } from "./helpers";

/** The registry both encoders build from (`rust/xue/registry.json`): the
 * nine aerosol fields with their parameter and aerosol blocks and their
 * logarithmic codebooks. */
interface AerosolEntry extends RegistryEntry<LogQuantization> {
  aerosol: BundleAerosol;
}

const registry = registryEntries<LogQuantization>(AEROSOL_IDS) as Record<string, AerosolEntry>;

function bundleVariable(id: string, profile: "quality" | "compact" = "quality"): BundleVariable {
  const entry = registry[id]!;
  return registryVariable(id, entry, entry[profile], { aerosol: entry.aerosol });
}

function metadata(variable: BundleVariable): string {
  return metadataJson(
    {
      model: "GEFS-AEROSOLS",
      runTime: "2026-09-19T00:00:00Z",
      time: { unitSeconds: 3600, firstFrameOffset: 0, frameCount: 2, frameStep: 3 },
      grid: {
        width: 1440,
        height: 721,
        firstLongitude: -180,
        firstLatitude: 90,
        longitudeStep: 0.25,
        latitudeStep: -0.25,
        wrapLongitude: true,
      },
    },
    [variable],
  );
}

const ODD_IDS = ["aod", "aoddust", "aodsalt", "aodsulf", "aodorg", "aodbc"] as const;
const PM_IDS = ["pm25", "pm10", "pm10dust"] as const;

describe("the aerosol registry", () => {
  it("names the nine fields the shell has rows for, in the encoders' order", () => {
    expect(Object.keys(registry)).toEqual([...AEROSOL_IDS]);
    for (const id of AEROSOL_IDS) {
      expect(KNOWN_BUNDLE_IDS).toContain(id);
      expect(variableIds()).toContain(id);
      expect(isVectorBundle(id)).toBe(false);
      expect(variableSpec(id)!.group).toBe("aerosol");
      expect(variableSpec(id)!.ground).toBe("slate");
    }
    expect(FIELD_GROUPS).toEqual([
      "temperature",
      "moisture",
      "soil",
      "wind",
      "dynamics",
      "radiation",
      "aerosol",
      "ocean",
      "hydrology",
      "satellite",
      "space",
    ]);
  });

  it("resolves every entry's parameter and aerosol blocks to its own id, and back", () => {
    for (const id of AEROSOL_IDS) {
      const entry = registry[id]!;
      const identity = identityForParameter(entry.parameter, undefined, entry.aerosol);
      expect(identity).toEqual({ family: id, level: null, vector: false });
      expect(registeredBundleId(identity)).toBe(id);
      expect(identityForBundleId(id)).toEqual(identity);
      expect(identifyBundle([bundleVariable(id)])?.identity).toEqual(identity);
      expect(isAerosolFamily(id)).toBe(true);
      expect(aerosolChart(id as ChartFamily)).toBe(AEROSOL_CHARTS[id]);
    }
  });

  it("is what tells the species apart, since the parameter is one number for all of them", () => {
    // Every optical depth is (0,20,102) on the entire atmosphere and both
    // PM10 fields are the NCEP-local (0,13,192) on the ground: without the
    // block the field is unknown, and a block naming another species,
    // another size cut or another wavelength is unknown too.
    const { parameter, aerosol } = registry.aoddust!;
    expect(identityForParameter(parameter)).toBeNull();
    expect(identityForParameter(parameter, undefined, { ...aerosol, aerosolType: 62003 })).toBeNull();
    expect(
      identityForParameter(parameter, undefined, {
        ...aerosol,
        scaledValueOfFirstWavelength: 338,
        scaledValueOfSecondWavelength: 342,
      }),
    ).toBeNull();
    expect(
      identityForParameter(parameter, undefined, { ...aerosol, scaledValueOfFirstSize: 25, scaleFactorOfFirstSize: 7 }),
    ).toBeNull();
    expect(identityForParameter(parameter, undefined, { ...aerosol, typeOfSizeInterval: 2 })).toBeNull();
    // The two optical depths on the same parameter are their own families.
    expect(identityForParameter(registry.aod!.parameter, undefined, registry.aod!.aerosol)?.family).toBe("aod");
    expect(identityForParameter(registry.aodsalt!.parameter, undefined, registry.aodsalt!.aerosol)?.family).toBe(
      "aodsalt",
    );
    expect(registry.aod!.parameter).toEqual(registry.aodsalt!.parameter);
    // PM2.5 is the fine parameter; the size cut alone does not make it PM10.
    const pm = registry.pm10!;
    expect(pm.parameter).toEqual(registry.pm10dust!.parameter);
    expect(identityForParameter(pm.parameter, undefined, registry.pm25!.aerosol)).toBeNull();
    expect(identityForParameter(registry.pm25!.parameter, undefined, pm.aerosol)).toBeNull();
    expect(identityForParameter(pm.parameter, undefined, { ...pm.aerosol, aerosolType: 62008 })).toBeNull();
    // A PM field whose wavelength interval is missing carries null limits;
    // one that spells them out is not the registered field.
    expect(pm.aerosol.typeOfWavelengthInterval).toBe(255);
    expect(pm.aerosol.scaledValueOfFirstWavelength).toBeNull();
    // Off the aerosol parameters the block changes nothing.
    const tmp2m: BundleParameter = {
      discipline: 0,
      parameterCategory: 0,
      parameterNumber: 0,
      typeOfFirstFixedSurface: 103,
      scaleFactorOfFirstFixedSurface: 0,
      scaledValueOfFirstFixedSurface: 2,
    };
    expect(identityForParameter(tmp2m, undefined, aerosol)).toEqual({ family: "tmp", level: null, vector: false });
  });

  it("is parsed with its aerosol block by the metadata validator", () => {
    for (const id of AEROSOL_IDS) {
      const parsed = parseBundleMetadata(metadata(bundleVariable(id)));
      expect(parsed.variables[0]!.aerosol).toEqual(registry[id]!.aerosol);
      expect(identifyBundle(parsed.variables)?.identity.family).toBe(id);
      expect(parseBundleMetadata(metadata(bundleVariable(id, "compact"))).variables[0]!.quantization.type).toBe(
        "log1p",
      );
    }
  });

  it("refuses a malformed aerosol block", () => {
    const good = bundleVariable("pm25");
    const withBlock = (aerosol: Record<string, unknown>) =>
      metadata({ ...good, aerosol: aerosol as unknown as BundleAerosol });
    const block = good.aerosol!;
    // A block is its eleven keys and nothing else.
    expect(() => parseBundleMetadata(withBlock({ ...block, extra: 1 }))).toThrow(/aerosol.extra is not a field/);
    const { scaledValueOfSecondSize: _dropped, ...tenKeys } = block;
    expect(() => parseBundleMetadata(withBlock(tenKeys))).toThrow(/aerosol.scaledValueOfSecondSize is missing/);
    // A code is a non-negative integer in its table's range.
    expect(() => parseBundleMetadata(withBlock({ ...block, aerosolType: -1 }))).toThrow(/aerosolType/);
    expect(() => parseBundleMetadata(withBlock({ ...block, aerosolType: 65536 }))).toThrow(/aerosolType/);
    expect(() => parseBundleMetadata(withBlock({ ...block, typeOfSizeInterval: 256 }))).toThrow(/typeOfSizeInterval/);
    expect(() => parseBundleMetadata(withBlock({ ...block, typeOfSizeInterval: "0" }))).toThrow(/typeOfSizeInterval/);
    // A limit pair is both integers or both null.
    expect(() => parseBundleMetadata(withBlock({ ...block, scaleFactorOfFirstSize: null }))).toThrow(/wholly/);
    expect(() => parseBundleMetadata(withBlock({ ...block, scaledValueOfFirstSize: null }))).toThrow(/wholly/);
    expect(() => parseBundleMetadata(withBlock({ ...block, scaleFactorOfFirstSize: 7.5 }))).toThrow(
      /scaleFactorOfFirstSize/,
    );
    expect(() => parseBundleMetadata(withBlock({ ...block, scaleFactorOfFirstSize: 128 }))).toThrow(
      /scaleFactorOfFirstSize/,
    );
    expect(() => parseBundleMetadata(withBlock({ ...block, scaledValueOfFirstSize: 0xffffffff }))).toThrow(
      /scaledValueOfFirstSize/,
    );
    expect(() => parseBundleMetadata(withBlock({ ...block, scaledValueOfFirstSize: -1 }))).toThrow(
      /scaledValueOfFirstSize/,
    );
    // A missing interval (255) carries no limits; a present one carries all four.
    expect(() =>
      parseBundleMetadata(withBlock({ ...block, scaleFactorOfFirstWavelength: 9, scaledValueOfFirstWavelength: 545 })),
    ).toThrow(/typeOfWavelengthInterval is missing but carries limits/);
    expect(() => parseBundleMetadata(withBlock({ ...block, typeOfWavelengthInterval: 7 }))).toThrow(
      /scaleFactorOfFirstWavelength/,
    );
    const odd = bundleVariable("aod");
    expect(() =>
      parseBundleMetadata(metadata({ ...odd, aerosol: { ...odd.aerosol!, typeOfSizeInterval: 255 } })),
    ).toThrow(/typeOfSizeInterval is missing but carries limits/);
    // Never null, and never below schema version 3.
    expect(() => parseBundleMetadata(metadata({ ...good, aerosol: null as unknown as BundleAerosol }))).toThrow();
    const legacy = JSON.parse(metadata(good)) as { schemaVersion: number; variables: Record<string, unknown>[] };
    legacy.schemaVersion = 2;
    delete legacy.variables[0]!.parameter;
    expect(() => parseBundleMetadata(JSON.stringify(legacy))).toThrow(/schema version 3/);
  });
});

describe("the aerosol families", () => {
  it("puts the six optical depths behind one tile and the three particulates behind another", () => {
    expect(FAMILIES.aod.surface).toBe("aod");
    expect(FAMILIES.pm.surface).toBe("pm25");
    for (const id of ODD_IDS) expect(familyOf(id)).toBe("aod");
    for (const id of PM_IDS) expect(familyOf(id)).toBe("pm");
    // Variants, never levels: the level row has nothing to offer, the
    // sheet's chips carry the species and size cuts.
    expect(familyLevels("aod")).toEqual(["aod"]);
    expect(familyLevels("pm")).toEqual(["pm25"]);
    expect(familyVariants("aod")).toEqual([...ODD_IDS, "aotk"]);
    expect(familyVariants("pm")).toEqual([...PM_IDS]);
    expect(familyMembers("aod")).toEqual([...ODD_IDS, "aotk"]);
    expect(familyMembers("pm")).toEqual([...PM_IDS]);
    expect(levelCode("aoddust")).toBe("DUST");
    expect(levelCode("pm10dust")).toBe("10 DUST");
    expect(levelCode("pm25")).toBe("2.5");
    for (const id of AEROSOL_IDS) expect(variableSpec(id)!.family).toBe(familyOf(id));
  });

  it("labels each member in words and by its code", () => {
    expect(variableSpec("aod")!.label()).toBe("Aerosol optical depth at 550 nm");
    expect(variableSpec("aodbc")!.label()).toBe("Black carbon optical depth");
    expect(variableSpec("pm25")!.label()).toBe("PM2.5 surface concentration");
    expect(variableSpec("pm10dust")!.label()).toBe("Dust PM10 surface concentration");
    expect(variableSpec("aod")!.code).toBe("AOD 550");
    expect(variableSpec("pm10")!.code).toBe("PM10 SFC");
    expect(variableSpec("aod")!.title.join(" ")).toBe("Aerosol Optical Depth");
    for (const id of AEROSOL_IDS) {
      expect(variableSpec(id)!.legendGradient).toBe("palette");
      expect(variableSpec(id)!.legendKey).toBeNull();
    }
  });

  it("is what the aerosol run's rail carries", () => {
    expect(FORECAST_MODELS.gefsaero.railCore).toEqual(["aod", "pm25"]);
    expect(FORECAST_MODELS.gefsaero.defaultVariable).toBe("aod");
    expect(FORECAST_MODELS.gefsaero.coreBundles).toEqual(["aod"]);
    expect(parseModelFromSearch("?model=gefsaero")).toBe("gefsaero");
    expect(parseModelFromSearch("?model=GEFS-Aerosols")).toBe("gefsaero");
  });

  it("gives the surface particulates a meteogram row, and the column its own", () => {
    const rows = meteogramRows((id) => (AEROSOL_IDS as readonly string[]).includes(id));
    expect(rows.map((row) => row.id)).toEqual(["particulate", "aod"]);
    expect(rows[0]!.bundles).toEqual(["pm25", "pm10"]);
    expect(rows[0]!.baseline).toBe(0);
    expect(rows[1]!.bundles).toEqual(["aod"]);
    expect(meteogramRows((id) => id === "pm10dust")).toEqual([]);
  });
});

describe("the aerosol charts", () => {
  it("copy the encoders' logarithmic codebooks", () => {
    for (const id of AEROSOL_IDS) {
      const chart = AEROSOL_CHARTS[id];
      const { quality, compact } = registry[id]!;
      expect(quality).toMatchObject({ type: "log1p", trace: chart.trace, scale: chart.scale, maximum: chart.maximum });
      expect(compact).toMatchObject({ type: "log1p", trace: chart.trace, scale: chart.scale, maximum: chart.maximum });
      expect(quality).toMatchObject({
        minimumCode: 1,
        maximumCode: 253,
        zeroCode: 0,
        overflowCode: 254,
        nodataCode: 255,
      });
      expect(compact).toMatchObject({
        minimumCode: 1,
        maximumCode: 125,
        zeroCode: 0,
        overflowCode: 126,
        nodataCode: 127,
      });
      expect(chart.chartMax).toBeLessThanOrEqual(chart.maximum);
    }
    expect(registry.aod!.unit).toBe("1");
    expect(registry.pm25!.unit).toBe("µg/m³");
    // An optical depth is dimensionless and shows no unit.
    expect(displayUnit("1")).toBe("");
  });

  it("decode and encode each other's codes", () => {
    for (const id of AEROSOL_IDS) {
      const variable = bundleVariable(id);
      const quantization = variable.quantization as LogQuantization;
      expect(decodeValue(variable, 0)).toBe(0);
      expect(decodeValue(variable, 255)).toBeNull();
      expect(decodeValue(variable, 253)).toBeCloseTo(quantization.maximum, 6);
      for (const code of [1, 17, 64, 128, 200, 253]) {
        expect(encodeLog(quantization, decodeValue(variable, code)!)).toBe(code);
      }
      expect(encodeLog(quantization, 0)).toBe(0);
      expect(encodeLog(quantization, quantization.maximum * 2)).toBe(254);
    }
  });

  it("read over the chart ceiling with ticks where the log bar puts them", () => {
    expect(scalarLegendRange({ family: "aod", level: null, vector: false })).toEqual([0, 5]);
    expect(scalarLegendRange({ family: "pm25", level: null, vector: false })).toEqual([0, 500]);
    expect(scalarLegendRange({ family: "pm10dust", level: null, vector: false })).toEqual([0, 1000]);
    expect(isobaricLegend({ family: "aod", level: null, vector: false })).toEqual([
      "5",
      "2",
      "0.8",
      "0.3",
      "0.09",
      "0",
    ]);
    expect(isobaricLegend({ family: "pm25", level: null, vector: false })).toEqual([
      "500",
      "200",
      "80",
      "30",
      "9",
      "0",
    ]);
    expect(isobaricLegend({ family: "pm10", level: null, vector: false })).toEqual([
      "1000",
      "350",
      "120",
      "40",
      "10",
      "0",
    ]);
    expect(variableSpec("aodsulf")!.legend()).toEqual(logLegend(AEROSOL_CHARTS.aod));
    // Each tick sits at the bar's even division: the value at the code that
    // fraction of the way from zero to the ceiling.
    const quantization = registry.aod!.quality;
    const ticks = logLegend(AEROSOL_CHARTS.aod).map(Number);
    const top = encodeLog(quantization, 5);
    for (const [index, tick] of ticks.entries()) {
      const code = Math.round(top * (1 - index / 5));
      const value = code === 0 ? 0 : decodeValue(bundleVariable("aod"), code)!;
      expect(Math.abs(tick - value)).toBeLessThanOrEqual(Math.max(0.011, value * 0.2));
    }
  });

  it("paint clean air as nothing and haze deeper the thicker", () => {
    const aod = bundleVariable("aod");
    const palette = buildPalette(aod);
    expect(rgba(palette, 0)[3]).toBe(0);
    expect(rgba(palette, 255)[3]).toBe(0);
    const at = (value: number) => rgba(palette, encodeLog(aod.quantization as LogQuantization, value));
    expect(at(0.02)[3]).toBeLessThan(60);
    expect(at(0.2)[3]).toBeGreaterThan(120);
    expect(at(1)[3]).toBeGreaterThan(200);
    expect(at(1)[0]).toBeLessThan(at(0.2)[0]);
    expect(at(5)[3]).toBe(255);
    // The species share the column's ramp.
    expect(buildPalette(bundleVariable("aodbc"))).toEqual(palette);
    expect(buildPalette(bundleVariable("aodsalt"))).toEqual(palette);
  });

  it("paint the particulates in the air quality index's bands", () => {
    const pm25 = bundleVariable("pm25");
    const palette = buildPalette(pm25);
    expect(rgba(palette, 0)[3]).toBe(0);
    const at = (value: number) => rgba(palette, encodeLog(pm25.quantization as LogQuantization, value));
    const hue = ([r, g, b]: number[]) =>
      g! > r! && g! > b!
        ? "green"
        : r! > 200 && g! > 200
          ? "yellow"
          : r! > 200 && g! > 100
            ? "orange"
            : r! > 200
              ? "red"
              : b! > r!
                ? "purple"
                : "maroon";
    expect(hue(at(8))).toBe("green");
    expect(hue(at(35))).toBe("yellow");
    expect(hue(at(55))).toBe("orange");
    expect(hue(at(150))).toBe("red");
    expect(hue(at(250))).toBe("purple");
    expect(hue(at(500))).toBe("maroon");
    expect(at(500)[3]).toBe(255);
    // PM10 reads on its own breakpoints: 35 µg/m³ is still good air.
    const pm10 = bundleVariable("pm10");
    const coarse = buildPalette(pm10);
    const coarseAt = (value: number) => rgba(coarse, encodeLog(pm10.quantization as LogQuantization, value));
    expect(hue(coarseAt(35))).toBe("green");
    expect(hue(coarseAt(154))).toBe("yellow");
    expect(hue(coarseAt(354))).toBe("red");
    expect(buildPalette(bundleVariable("pm10dust"))).toEqual(coarse);
  });
});

/** CMA-CW-DUST's surface dust concentration as xuebuild/variables.py
 * registers it: the mass density (0,20,0) on the ground, a dust aerosol
 * block with no size or wavelength interval, and a log1p codebook to
 * 50000 µg/m³. No GEFS-Aerosols field, so not in the aerosol fixture. */
const DUST_PARAMETER: BundleParameter = {
  discipline: 0,
  parameterCategory: 20,
  parameterNumber: 0,
  typeOfFirstFixedSurface: 1,
  scaleFactorOfFirstFixedSurface: 0,
  scaledValueOfFirstFixedSurface: 0,
};
const DUST_AEROSOL: BundleAerosol = {
  aerosolType: 62001,
  typeOfSizeInterval: 255,
  scaleFactorOfFirstSize: null,
  scaledValueOfFirstSize: null,
  scaleFactorOfSecondSize: null,
  scaledValueOfSecondSize: null,
  typeOfWavelengthInterval: 255,
  scaleFactorOfFirstWavelength: null,
  scaledValueOfFirstWavelength: null,
  scaleFactorOfSecondWavelength: null,
  scaledValueOfSecondWavelength: null,
};
const DUST_CODEBOOK: LogQuantization = {
  type: "log1p",
  trace: 1,
  scale: 10,
  maximum: 50000,
  minimumCode: 1,
  maximumCode: 253,
  zeroCode: 0,
  overflowCode: 254,
  nodataCode: 255,
};
const dustVariable = (): BundleVariable =>
  registryVariable(
    "dustsfc",
    { label: "Surface dust concentration", unit: "µg/m³", parameter: DUST_PARAMETER },
    DUST_CODEBOOK,
    {
      aerosol: DUST_AEROSOL,
    },
  );

describe("the surface dust concentration", () => {
  it("is the dust mass density with no size cut, not the dust PM10", () => {
    const identity = identityForParameter(DUST_PARAMETER, undefined, DUST_AEROSOL);
    expect(identity).toEqual({ family: "dustsfc", level: null, vector: false });
    expect(registeredBundleId(identity)).toBe("dustsfc");
    expect(identityForBundleId("dustsfc")).toEqual(identity);
    expect(identifyBundle([dustVariable()])?.identity).toEqual(identity);
    expect(identifyBundle(parseBundleMetadata(metadata(dustVariable())).variables)?.identity).toEqual(identity);
    // The PM10 block on the mass density is no field, the dust block on
    // the PM10 parameter is not the dust PM10, and another species is not
    // dust.
    expect(identityForParameter(DUST_PARAMETER, undefined, registry.pm10dust!.aerosol)).toBeNull();
    expect(identityForParameter(registry.pm10dust!.parameter, undefined, DUST_AEROSOL)).toBeNull();
    expect(identityForParameter(DUST_PARAMETER, undefined, { ...DUST_AEROSOL, aerosolType: 62008 })).toBeNull();
    expect(identityForParameter(DUST_PARAMETER)).toBeNull();
    expect(KNOWN_BUNDLE_IDS).toContain("dustsfc");
    expect(AEROSOL_IDS).not.toContain("dustsfc");
  });

  it("has a tile of its own beside the particulates, and opens the dust run", () => {
    expect(familyOf("dustsfc")).toBeNull();
    expect(familyMembers("pm")).not.toContain("dustsfc");
    const spec = variableSpec("dustsfc")!;
    expect(spec.group).toBe("aerosol");
    expect(spec.ground).toBe("slate");
    expect(spec.code).toBe("DUST SFC");
    expect(spec.label()).toBe("Surface dust concentration");
    expect(spec.legendGradient).toBe("palette");
    expect(FORECAST_MODELS.cmadust.railCore).toEqual(["dustsfc", "aod"]);
    expect(FORECAST_MODELS.cmadust.defaultVariable).toBe("dustsfc");
    expect(meteogramRows((id) => id === "dustsfc")).toEqual([]);
  });

  it("copies the encoders' codebook and reads it the whole way to 50000", () => {
    const chart = aerosolChart("dustsfc")!;
    expect(chart).toMatchObject({
      trace: DUST_CODEBOOK.trace,
      scale: DUST_CODEBOOK.scale,
      maximum: DUST_CODEBOOK.maximum,
    });
    expect(scalarLegendRange({ family: "dustsfc", level: null, vector: false })).toEqual([0, 50000]);
    expect(isobaricLegend({ family: "dustsfc", level: null, vector: false })).toEqual([
      "50000",
      "9300",
      "1700",
      "310",
      "50",
      "0",
    ]);
    expect(decodeValue(dustVariable(), 253)).toBeCloseTo(50000, 6);
  });

  it("paints PM10's hues over four decades, and a storm's core in brown", () => {
    const dust = dustVariable();
    const palette = buildPalette(dust);
    const at = (value: number) => rgba(palette, encodeLog(DUST_CODEBOOK, value));
    const hue = ([r, g, b]: number[]) =>
      g! > r! && g! > b!
        ? "green"
        : r! > 200 && g! > 200
          ? "yellow"
          : r! > 200 && g! > 100
            ? "orange"
            : r! > 200
              ? "red"
              : "dark";
    expect(rgba(palette, 0)[3]).toBe(0);
    expect(at(5)[3]).toBeLessThan(60);
    expect(hue(at(30))).toBe("green");
    expect(hue(at(200))).toBe("yellow");
    expect(hue(at(500))).toBe("orange");
    expect(hue(at(1000))).toBe("red");
    expect(at(20000)[3]).toBe(255);
    expect(at(20000)[0]).toBeLessThan(at(1000)[0]);
    // A core past 20000 is still a darker brown than one at 10000 or 20000.
    expect(at(50000)[0]).toBeLessThan(at(20000)[0]);
    expect(at(20000)[0]).toBeLessThan(at(10000)[0]);
  });
});
