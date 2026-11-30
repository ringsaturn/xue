import { describe, expect, it } from "vitest";

import {
  identifyBundle,
  identityForBundleId,
  identityForParameter,
  identityForProducedScalar,
  identityForProducedTriple,
  isCompositeIdentity,
  registeredBundleId,
} from "../../web/src/data/identity";
import {
  BRIGHTNESS_TEMPERATURE_CHART_RANGE,
  familyOf,
  ISOBARIC_FAMILIES,
  isobaricLegend,
  scalarLegendRange,
} from "../../web/src/data/levels";
import {
  type BundleBand,
  type BundleParameter,
  type BundleProducer,
  type BundleVariable,
  COMPOSITE_BUNDLES,
  compositeComponents,
  FORECAST_MODELS,
  isCompositeBundle,
  isVectorBundle,
  KNOWN_BUNDLE_IDS,
  type LinearQuantization,
  parseBundleMetadata,
  SATELLITE_IDS,
} from "../../web/src/data/manifest";
import { variableSpec } from "../../web/src/data/variables";
import { meteogramRowCode, meteogramRows } from "../../web/src/features/probe/meteogram";
import { buildPalette, decodeValue } from "../../web/src/render/palettes";
import { displayUnit, displayValue } from "../../web/src/ui/units";
import {
  HIMAWARI_ENVELOPE,
  metadataJson,
  REGISTRY_DOCUMENT,
  type RegistryEntry,
  registryEntries,
  registryVariable,
  rgba,
} from "./helpers";

/** The registry both encoders build from (`rust/xue/registry.json`): one
 * entry per satellite variable — every channel a source fetches, with its
 * `band` per platform, and the produced bundles' members with their
 * `producer` id — and the produced bundles' member lists (the
 * composites' three guns, each confidence's one variable). */
interface SatelliteEntry extends RegistryEntry {
  band?: Record<string, BundleBand>;
  producer?: { id: string };
}

const producedBundles: Record<string, string[]> = Object.fromEntries(
  Object.entries(REGISTRY_DOCUMENT.bundles)
    .filter(([, bundle]) => bundle.kind === "composite")
    .map(([id, bundle]) => [id, bundle.members ?? []]),
);
const channelIds = [
  ...new Set(Object.values(REGISTRY_DOCUMENT.sources).flatMap((source) => source.bands.map(([id]) => id))),
];
const registryFile = {
  variables: registryEntries([...channelIds, ...Object.values(producedBundles).flat()]) as Record<
    string,
    SatelliteEntry
  >,
  bundles: producedBundles,
};
const registry = registryFile.variables;

function bundleVariable(id: string, band: BundleBand | undefined = registry[id]!.band?.himawari): BundleVariable {
  const entry = registry[id]!;
  return registryVariable(id, entry, entry.quality, { band });
}

/** The guns' contract, written out so the composite is held to it whether
 * or not the registry on disk carries the guns yet: shachen's local numbers
 * 1, 2, 3 in the space-products discipline, at the top of the atmosphere,
 * a linear codebook whose code 0 is no data and code 251 is 1.0. */
const GUN_IDS = ["dustr", "dustg", "dustb"] as const;
const GUN_QUANTIZATION: LinearQuantization = {
  type: "linear",
  offset: -0.004,
  scale: 0.004,
  minimumCode: 0,
  maximumCode: 251,
  nodataCode: 255,
};
const PRODUCER: BundleProducer = { id: "shachen", version: "0.3.0" };

function gunParameter(number: number): BundleParameter {
  return {
    discipline: 3,
    parameterCategory: 192,
    parameterNumber: number,
    typeOfFirstFixedSurface: 8,
    scaleFactorOfFirstFixedSurface: null,
    scaledValueOfFirstFixedSurface: null,
  };
}

function gunVariables(order: readonly number[] = [1, 2, 3], producer: BundleProducer = PRODUCER): BundleVariable[] {
  return order.map((number, at) => ({
    numericId: at + 1,
    id: GUN_IDS[number - 1]!,
    label: `Dust RGB, ${["red", "green", "blue"][number - 1]} gun`,
    unit: "1",
    parameter: gunParameter(number),
    producer,
    quantization: GUN_QUANTIZATION,
  }));
}

const DUST_IDENTITY = { family: "dustrgb" as const, level: null, vector: false };

/** The true colour picture's contract: the encoder's own recipe (producer
 * `xue`, its version the recipe's), local numbers 7, 8, 9 in the same
 * discipline and category as the Dust RGB's guns, the guns' codebook. */
const TRUE_GUN_IDS = ["truer", "trueg", "trueb"] as const;
const TRUE_PRODUCER: BundleProducer = { id: "xue", version: "1" };
const TRUE_IDENTITY = { family: "truecolor" as const, level: null, vector: false };

function trueGunVariables(
  order: readonly number[] = [7, 8, 9],
  producer: BundleProducer = TRUE_PRODUCER,
): BundleVariable[] {
  return order.map((number, at) => ({
    numericId: at + 1,
    id: TRUE_GUN_IDS[number - 7]!,
    label: `True colour, ${["red", "green", "blue"][number - 7]} gun`,
    unit: "1",
    parameter: gunParameter(number),
    producer,
    quantization: GUN_QUANTIZATION,
  }));
}

/** The night microphysics picture older windows carried: the true
 * colour's producer (`xue`) at local numbers 10, 11, 12. The true colour
 * has its own night side now, and this build has no chart for it. */
const NIGHT_GUN_IDS = ["nightr", "nightg", "nightb"] as const;

function nightGunVariables(
  order: readonly number[] = [10, 11, 12],
  producer: BundleProducer = TRUE_PRODUCER,
): BundleVariable[] {
  return order.map((number, at) => ({
    numericId: at + 1,
    id: NIGHT_GUN_IDS[number - 10]!,
    label: `Night microphysics, ${["red", "green", "blue"][number - 10]} gun`,
    unit: "1",
    parameter: gunParameter(number),
    producer,
    quantization: GUN_QUANTIZATION,
  }));
}

/** The confidences' contract: shachen's local number 4 (DEBRA) and 5
 * (ZHOUYE, the same chain held to the day's level through the night)
 * beside the guns, each one variable of its own bundle, the guns'
 * codebook (code 0 no data, code 1 = 0.0, code 251 = 1.0). */
const CONFIDENCE_IDENTITY = { family: "dustcf" as const, level: null, vector: false };
const ZHOUYE_IDENTITY = { family: "zhouye" as const, level: null, vector: false };
const CONFIDENCE_NUMBERS = { dustcf: 4, zhouye: 6 } as const;
type ConfidenceId = keyof typeof CONFIDENCE_NUMBERS;
const CONFIDENCE_LABELS: Record<ConfidenceId, string> = {
  dustcf: "DEBRA dust confidence",
  zhouye: "ZHOUYE dust confidence",
};

/** A confidence's variable; `null` for a producer leaves the block off. */
function confidenceVariable(producer: BundleProducer | null = PRODUCER, id: ConfidenceId = "dustcf"): BundleVariable {
  return {
    numericId: 1,
    id,
    label: CONFIDENCE_LABELS[id],
    unit: "1",
    parameter: gunParameter(CONFIDENCE_NUMBERS[id]),
    ...(producer === null ? {} : { producer }),
    quantization: GUN_QUANTIZATION,
  };
}

describe("the satellite registry", () => {
  it("knows the bundles the encoders register", () => {
    // Every registry entry is a channel (a brightness temperature or a
    // reflectance, with a band per platform) or a produced field — a gun
    // of a composite (shachen's Dust RGB at 1–3, the encoder's own true
    // colour at 7–9), or one of the dust confidences, the next local
    // numbers under shachen; the shell's bundle ids are the published
    // channel, the two composites and the two confidences.
    for (const [id, entry] of Object.entries(registry)) {
      if (entry.producer) {
        expect([...GUN_IDS, ...TRUE_GUN_IDS, ...Object.keys(CONFIDENCE_NUMBERS)]).toContain(id);
        const trueGun = TRUE_GUN_IDS.indexOf(id as (typeof TRUE_GUN_IDS)[number]);
        expect(entry.producer).toEqual({ id: trueGun >= 0 ? "xue" : "shachen" });
        const number =
          id in CONFIDENCE_NUMBERS
            ? CONFIDENCE_NUMBERS[id as ConfidenceId]
            : trueGun >= 0
              ? trueGun + 7
              : GUN_IDS.indexOf(id as (typeof GUN_IDS)[number]) + 1;
        expect(entry.parameter).toEqual(gunParameter(number));
        expect(entry.unit).toBe("1");
        expect(entry.quality).toEqual(GUN_QUANTIZATION);
        expect(entry.compact).toEqual(GUN_QUANTIZATION);
      } else if (entry.unit === "K") {
        expect(entry.parameter).toMatchObject({
          discipline: 0,
          parameterCategory: 4,
          parameterNumber: 4,
          typeOfFirstFixedSurface: 8,
        });
        expect(entry.band?.himawari).toBeDefined();
      } else {
        // A visible band: the satellite-image albedo parameter with the
        // band beside it; fetched for the true colour picture, published
        // by no source, charted by nothing here.
        expect(entry.parameter).toMatchObject({
          discipline: 3,
          parameterCategory: 0,
          parameterNumber: 1,
          typeOfFirstFixedSurface: 8,
        });
        expect(entry.unit).toBe("1");
        expect(entry.band?.himawari).toBeDefined();
        expect(variableSpec(id)).toBeNull();
      }
    }
    expect(Object.keys(registry)).toContain("ir104");
    expect(Object.keys(registry)).toContain("dustcf");
    expect(Object.keys(registry)).toContain("zhouye");
    expect(Object.keys(registry)).toContain("vis064");
    // Each composite's components, in bundle order, are the registry's;
    // each confidence bundle is its one variable and no composite.
    const { dustcf: confidenceBundle, zhouye: zhouyeBundle, ...compositeBundles } = registryFile.bundles;
    expect(COMPOSITE_BUNDLES).toEqual(compositeBundles);
    expect(confidenceBundle).toEqual(["dustcf"]);
    expect(zhouyeBundle).toEqual(["zhouye"]);
    expect(SATELLITE_IDS).toEqual(["ir104", "ir039", "dustrgb", "dustcf", "zhouye", "truecolor"]);
    for (const gun of NIGHT_GUN_IDS) expect(Object.keys(registry)).not.toContain(gun);
    for (const id of SATELLITE_IDS) {
      expect(KNOWN_BUNDLE_IDS).toContain(id);
      expect(isVectorBundle(id)).toBe(false);
      // Six single fields, none behind another's tile, in the sheet's
      // satellite group.
      expect(familyOf(id)).toBeNull();
      expect(variableSpec(id)?.family).toBeNull();
      expect(variableSpec(id)?.group).toBe("satellite");
    }
    expect(isCompositeBundle("dustrgb")).toBe(true);
    expect(isCompositeBundle("truecolor")).toBe(true);
    expect(isCompositeBundle("nightmicro")).toBe(false);
    expect(compositeComponents("nightmicro")).toBeNull();
    expect(isCompositeBundle("ir104")).toBe(false);
    expect(isCompositeBundle("dustcf")).toBe(false);
    expect(compositeComponents("dustcf")).toBeNull();
    expect(isCompositeBundle("zhouye")).toBe(false);
    expect(compositeComponents("zhouye")).toBeNull();
    expect(compositeComponents("dustrgb")).toEqual(GUN_IDS);
    expect(COMPOSITE_BUNDLES.dustrgb).toEqual(GUN_IDS);
    expect(compositeComponents("truecolor")).toEqual(TRUE_GUN_IDS);
    expect(COMPOSITE_BUNDLES.truecolor).toEqual(TRUE_GUN_IDS);
  });

  it("gives the composites and the confidences core tiles beside the infrared on every satellite source", () => {
    // No family: the five are different pictures, and a source with five
    // fields has room for five tiles, so none hides behind another. The
    // confidences ship on the ten-minute disks and on the mosaic (a member
    // whose run lacks a bundle empties for it, `applyMosaicMembers`), not
    // on Meteosat's hourly cycle; the true colour, day and night, ships
    // on all four, so the mosaic is a whole picture of the disks.
    expect(ISOBARIC_FAMILIES).not.toContain("satellite");
    expect(variableSpec("dustrgb")?.code).toBe("DUST RGB");
    expect(variableSpec("dustcf")?.code).toBe("DEBRA");
    expect(variableSpec("zhouye")?.code).toBe("ZHOUYE");
    expect(variableSpec("truecolor")?.code).toBe("TRUE COLOR");
    expect(variableSpec("nightmicro")).toBeNull();
    for (const model of ["himawari", "goeseast", "goeswest", "geo"] as const) {
      expect(FORECAST_MODELS[model].railCore).toEqual(["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"]);
    }
    expect(FORECAST_MODELS.meteosat.railCore).toEqual(["ir104", "dustrgb", "truecolor"]);
    expect(FORECAST_MODELS.himawarijp.railCore).toEqual(["ir104", "dustrgb", "truecolor"]);
    // Every member of the mosaic publishes the true colour.
    expect(FORECAST_MODELS.geo.members).toEqual(["meteosat", "himawari", "goeswest", "goeseast"]);
    for (const member of FORECAST_MODELS.geo.members ?? []) {
      expect(FORECAST_MODELS[member].railCore).toContain("truecolor");
    }
  });

  it("reads the channel off the band block, not the parameter alone", () => {
    const { parameter, band } = registry.ir104!;
    const himawari = band!.himawari as BundleBand;
    // Brightness temperature at the top of the atmosphere is one parameter
    // for every infrared band; the band's wave number says which channel.
    expect(parameter).toMatchObject({
      discipline: 0,
      parameterCategory: 4,
      parameterNumber: 4,
      typeOfFirstFixedSurface: 8,
    });
    expect(identityForParameter(parameter, himawari)).toEqual({ family: "ir104", level: null, vector: false });
    expect(identityForParameter(parameter)).toBeNull();
    // GOES-19's ABI channel 13 is centred at 10.35 µm: the same chart.
    const abi: BundleBand = {
      ...himawari,
      satelliteNumber: 273,
      instrumentType: 617,
      scaledValueOfCentralWaveNumber: 96618,
    };
    expect(identityForParameter(parameter, abi)).toEqual({ family: "ir104", level: null, vector: false });
    // A water vapour band (6.2 µm) is not this channel, and renders
    // generically until it ships with a chart of its own.
    const wv: BundleBand = { ...himawari, scaledValueOfCentralWaveNumber: 160182 };
    expect(identityForParameter(parameter, wv)).toBeNull();
    expect(identifyBundle([bundleVariable("ir104")])?.identity).toEqual({
      family: "ir104",
      level: null,
      vector: false,
    });
    expect(identifyBundle([bundleVariable("ir104", wv)])).toBeNull();
    expect(identityForBundleId("ir104")).toEqual({ family: "ir104", level: null, vector: false });
    expect(registeredBundleId({ family: "ir104", level: null, vector: false })).toBe("ir104");
  });

  it("tells the 3.9 µm shortwave window apart by its band", () => {
    const { parameter, band } = registry.ir039!;
    const himawari = band!.himawari as BundleBand;
    expect(identityForParameter(parameter, himawari)).toEqual({ family: "ir039", level: null, vector: false });
    // ABI channel 7 at 3.90 µm and FCI's IR3.8 at 3.80 µm are the same chart.
    for (const wavenumber of [256410, 263158]) {
      expect(
        identityForParameter(parameter, {
          ...himawari,
          scaleFactorOfCentralWaveNumber: 0,
          scaledValueOfCentralWaveNumber: wavenumber,
        }),
      ).toEqual({
        family: "ir039",
        level: null,
        vector: false,
      });
    }
    expect(registeredBundleId({ family: "ir039", level: null, vector: false })).toBe("ir039");
    expect(variableSpec("ir039")?.code).toBe("IR 3.9");
    expect(variableSpec("ir039")?.group).toBe("satellite");
    expect(variableSpec("ir039")?.floorIsNoData).toBe(true);
    expect(variableSpec("ir039")?.legend()).toEqual(["120", "80", "40", "0", "-40", "-80"]);
    // Not on any rail: reached through the field sheet.
    for (const model of ["himawari", "himawarijp", "goeseast", "goeswest", "meteosat", "geo"] as const) {
      expect(FORECAST_MODELS[model].railCore).not.toContain("ir039");
    }
  });

  it("paints the shortwave window grey to the warmest ground and in the colours of heat above it", () => {
    // The widened codebook the encoders publish the channel with.
    const variable: BundleVariable = {
      ...bundleVariable("ir039"),
      quantization: { type: "linear", offset: 180, scale: 0.9, minimumCode: 0, maximumCode: 253, nodataCode: 255 },
    };
    const palette = buildPalette(variable);
    expect(rgba(palette, 0)[3]).toBe(0);
    const at = (kelvin: number) => rgba(palette, Math.round((kelvin - 180) / 0.9));
    const saturation = ([r, g, b]: number[]) => Math.max(r!, g!, b!) - Math.min(r!, g!, b!);
    expect(saturation(at(290))).toBeLessThan(10);
    expect(at(290)[0]).toBeLessThan(90);
    expect(saturation(at(330))).toBeGreaterThan(150);
    expect(at(395)[0]).toBeGreaterThan(250);
  });

  it("is parsed with its band by the metadata validator", () => {
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, [bundleVariable("ir104")]));
    expect(parsed.variables[0]!.band?.satelliteNumber).toBe(174);
    expect(identifyBundle(parsed.variables)?.identity.family).toBe("ir104");
  });

  it("paints the disk's edge as nothing and cloud tops bright and cold in colour", () => {
    const variable = bundleVariable("ir104");
    const palette = buildPalette(variable);
    // The codebook bottom is the fill outside the disk.
    expect(decodeValue(variable, 0)).toBe(180);
    expect(rgba(palette, 0)[3]).toBe(0);
    // Warm clear sea near 300 K is dark and opaque; a mid-level cloud near
    // -20 °C is light grey; the enhancement starts near -30 °C and a
    // convective top near -60 °C is saturated colour.
    const at = (kelvin: number) => rgba(palette, Math.round((kelvin - 180) / 0.6));
    const saturation = ([r, g, b]: number[]) => Math.max(r!, g!, b!) - Math.min(r!, g!, b!);
    expect(at(300)[3]).toBe(255);
    expect(at(300)[0]).toBeLessThan(80);
    expect(at(253)[0]).toBeGreaterThan(200);
    expect(saturation(at(253))).toBeLessThan(10);
    expect(saturation(at(240))).toBeGreaterThan(60);
    expect(at(213)[3]).toBe(255);
    expect(saturation(at(213))).toBeGreaterThan(150);
    expect(decodeValue(variable, 253)).toBeCloseTo(331.8, 6);
    expect(decodeValue(variable, 255)).toBeNull();
  });

  it("keeps the file in kelvin and reads it in Celsius", () => {
    // The legend bar spans the chart range in the file's unit; its ticks
    // and every readout are Celsius, the shell's temperature unit.
    const identity = { family: "ir104" as const, level: null, vector: false };
    expect(scalarLegendRange(identity)).toEqual(BRIGHTNESS_TEMPERATURE_CHART_RANGE);
    expect(BRIGHTNESS_TEMPERATURE_CHART_RANGE).toEqual([183.15, 333.15]);
    expect(isobaricLegend(identity)).toEqual(["60", "30", "0", "-30", "-60", "-90"]);
    expect(variableSpec("ir104")?.legend()).toEqual(["60", "30", "0", "-30", "-60", "-90"]);
    expect(variableSpec("ir104")?.code).toBe("IR 10.4");
    expect(registry.ir104!.unit).toBe("K");
    expect(displayUnit("K")).toBe("°C");
    expect(displayValue("K", 223.15)).toBeCloseTo(-50, 9);
    // Every other unit passes through untouched.
    expect(displayUnit("mm/h")).toBe("mm/h");
    expect(displayValue("°C", 21.5)).toBe(21.5);
  });

  it("fills the cloud-top row of the meteogram", () => {
    const rows = meteogramRows((id) => id === "ir104");
    expect(rows.map((row) => row.id)).toEqual(["cloudtop"]);
    expect(rows[0]!.bundles).toEqual(["ir104"]);
    expect(meteogramRowCode(rows[0]!)).toBe("IR");
    // The composite reads at no pin: no row of its own; nor does the
    // confidence, a diagnostic with no place among the meteogram's rows.
    expect(meteogramRows((id) => id === "dustrgb")).toEqual([]);
    expect(variableSpec("dustrgb")?.meteogramCode).toBeNull();
    expect(meteogramRows((id) => id === "dustcf")).toEqual([]);
    expect(variableSpec("dustcf")?.meteogramCode).toBeNull();
    expect(meteogramRows((id) => id === "zhouye")).toEqual([]);
    expect(variableSpec("zhouye")?.meteogramCode).toBeNull();
  });
});

describe("the Dust RGB composite", () => {
  it("is named by its producer and the guns' local numbers together", () => {
    // Three guns, red, green, blue, all shachen's: the composite.
    expect(identityForProducedTriple(gunVariables())).toEqual(DUST_IDENTITY);
    expect(isCompositeIdentity(DUST_IDENTITY)).toBe(true);
    expect(isCompositeIdentity({ family: "ir104", level: null, vector: false })).toBe(false);
    expect(isCompositeIdentity({ family: "wind", level: null, vector: true })).toBe(false);
    // The order is the file's: the encoders number the guns 1, 2, 3, and a
    // file that did not could not be drawn as a picture.
    expect(identityForProducedTriple(gunVariables([3, 2, 1]))).toBeNull();
    // Local numbers mean nothing under another producer.
    expect(identityForProducedTriple(gunVariables([1, 2, 3], { id: "other", version: "1" }))).toBeNull();
    // Nor without one: a local-range parameter on its own is unknown.
    expect(identityForProducedTriple(gunVariables().map(({ producer: _, ...rest }) => rest))).toBeNull();
    expect(identityForParameter(gunParameter(1))).toBeNull();
    // The version is not part of the identity.
    expect(identityForProducedTriple(gunVariables([1, 2, 3], { id: "shachen", version: "9.9.9" }))).toEqual(
      DUST_IDENTITY,
    );
    // A gun on another surface is another thing.
    const mixed = gunVariables();
    mixed[2] = { ...mixed[2]!, parameter: { ...mixed[2]!.parameter!, typeOfFirstFixedSurface: 1 } };
    expect(identityForProducedTriple(mixed)).toBeNull();
  });

  it("is the whole bundle, in red, green, blue order", () => {
    const bundle = identifyBundle(gunVariables());
    expect(bundle?.identity).toEqual(DUST_IDENTITY);
    expect(bundle?.variables.map((variable) => variable.id)).toEqual([...GUN_IDS]);
    expect(registeredBundleId(DUST_IDENTITY)).toBe("dustrgb");
    expect(identityForBundleId("dustrgb")).toEqual(DUST_IDENTITY);
    // Two guns are not a composite, nor a pair this shell knows: the file
    // reads as whatever its first variable is, which is nothing.
    expect(identifyBundle(gunVariables().slice(0, 2))).toBeNull();
  });

  it("is parsed with its producer by the metadata validator", () => {
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, gunVariables()));
    expect(parsed.variables.length).toBe(3);
    expect(parsed.variables[0]!.producer).toEqual(PRODUCER);
    expect(identifyBundle(parsed.variables)?.identity).toEqual(DUST_IDENTITY);
  });

  it("keeps code 0 as no data and reads the guns in [0, 1]", () => {
    const [red] = gunVariables();
    expect(decodeValue(red!, 0)).toBeCloseTo(-0.004, 9);
    expect(decodeValue(red!, 1)).toBeCloseTo(0, 9);
    expect(decodeValue(red!, 126)).toBeCloseTo(0.5, 9);
    expect(decodeValue(red!, 251)).toBeCloseTo(1, 9);
    expect(decodeValue(red!, 255)).toBeNull();
  });

  it("carries a key of swatches in place of a legend", () => {
    const spec = variableSpec("dustrgb")!;
    expect(spec.legend()).toEqual([]);
    const key = spec.legendKey?.() ?? [];
    expect(key.length).toBe(7);
    expect(key[0]!.label).toBe("Dust");
    for (const swatch of key) {
      expect(swatch.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(swatch.label.length).toBeGreaterThan(0);
    }
    // Every other field has a bar.
    expect(variableSpec("ir104")?.legendKey).toBeNull();
    expect(variableSpec("tmp2m")?.legendKey).toBeNull();
    expect(spec.title.join(" ")).toBe("Dust RGB");
    expect(spec.label()).toBe("Dust RGB (infrared composite)");
    expect(spec.ground).toBe("slate");
  });
});

describe("the true colour composite", () => {
  it("is named by its producer and the guns' local numbers together", () => {
    // Three guns, red, green, blue, all the encoder's own: the picture.
    expect(identityForProducedTriple(trueGunVariables())).toEqual(TRUE_IDENTITY);
    expect(isCompositeIdentity(TRUE_IDENTITY)).toBe(true);
    // The order is the file's: the encoders number the guns 7, 8, 9.
    expect(identityForProducedTriple(trueGunVariables([9, 8, 7]))).toBeNull();
    // Local numbers mean nothing under another producer: shachen's 7, 8
    // and 9 are not this picture, and xue's 1, 2 and 3 are not the Dust RGB.
    expect(identityForProducedTriple(trueGunVariables([7, 8, 9], PRODUCER))).toBeNull();
    expect(identityForProducedTriple(gunVariables([1, 2, 3], TRUE_PRODUCER))).toBeNull();
    // Nor without one.
    expect(identityForProducedTriple(trueGunVariables().map(({ producer: _, ...rest }) => rest))).toBeNull();
    expect(identityForParameter(gunParameter(7))).toBeNull();
    // The version is the recipe's and not part of the identity.
    expect(identityForProducedTriple(trueGunVariables([7, 8, 9], { id: "xue", version: "2" }))).toEqual(TRUE_IDENTITY);
    // A gun on another surface is another thing.
    const mixed = trueGunVariables();
    mixed[1] = { ...mixed[1]!, parameter: { ...mixed[1]!.parameter!, typeOfFirstFixedSurface: 1 } };
    expect(identityForProducedTriple(mixed)).toBeNull();
  });

  it("is the whole bundle, in red, green, blue order", () => {
    const bundle = identifyBundle(trueGunVariables());
    expect(bundle?.identity).toEqual(TRUE_IDENTITY);
    expect(bundle?.variables.map((variable) => variable.id)).toEqual([...TRUE_GUN_IDS]);
    expect(registeredBundleId(TRUE_IDENTITY)).toBe("truecolor");
    expect(identityForBundleId("truecolor")).toEqual(TRUE_IDENTITY);
    expect(identifyBundle(trueGunVariables().slice(0, 2))).toBeNull();
  });

  it("is parsed with its producer by the metadata validator", () => {
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, trueGunVariables()));
    expect(parsed.variables.length).toBe(3);
    expect(parsed.variables[0]!.producer).toEqual(TRUE_PRODUCER);
    expect(identifyBundle(parsed.variables)?.identity).toEqual(TRUE_IDENTITY);
  });

  it("keeps code 0 as no data (outside the disk) and reads the guns in [0, 1]", () => {
    const [red] = trueGunVariables();
    expect(decodeValue(red!, 0)).toBeCloseTo(-0.004, 9);
    expect(decodeValue(red!, 1)).toBeCloseTo(0, 9);
    expect(decodeValue(red!, 251)).toBeCloseTo(1, 9);
    expect(decodeValue(red!, 255)).toBeNull();
  });

  it("carries a key naming what the picture's colours are", () => {
    // A photograph is read without a key, but the legend has no bar to
    // show for a composite, and without a key it would fall back to the
    // stylesheet's default gradient: so swatches say what the colours
    // are, three for the day side and two for the night side's infrared
    // cloud over the dark ground.
    const spec = variableSpec("truecolor")!;
    expect(spec.legend()).toEqual([]);
    const key = spec.legendKey?.() ?? [];
    expect(key.map((swatch) => swatch.label)).toEqual([
      "Cloud and snow",
      "Sea",
      "Land and vegetation",
      "Cloud at night (infrared)",
      "Clear sky at night",
    ]);
    for (const swatch of key) expect(swatch.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(spec.title.join(" ")).toBe("True Color");
    expect(spec.label()).toBe("True colour by day, infrared cloud by night");
    expect(spec.ground).toBe("slate");
    expect(spec.urlAliases).toContain("visible");
  });
});

describe("an older window's night microphysics bundle", () => {
  it("still parses but is a picture this build does not chart", () => {
    // xue's 10, 11 and 12: no composite of this shell's, so the bundle is
    // unknown rather than an error, and the true colour is untouched.
    expect(identityForProducedTriple(nightGunVariables())).toBeNull();
    expect(identifyBundle(nightGunVariables())).toBeNull();
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, nightGunVariables()));
    expect(parsed.variables.map((variable) => variable.id)).toEqual([...NIGHT_GUN_IDS]);
    expect(identityForProducedTriple(trueGunVariables())).toEqual(TRUE_IDENTITY);
  });
});

describe("the DEBRA dust confidence", () => {
  it("is named by its producer and its local number together, as one variable", () => {
    // A produced scalar: shachen's local number 4 beside the guns.
    expect(identityForProducedScalar(confidenceVariable())).toEqual(CONFIDENCE_IDENTITY);
    expect(isCompositeIdentity(CONFIDENCE_IDENTITY)).toBe(false);
    // The version is not part of the identity.
    expect(identityForProducedScalar(confidenceVariable({ id: "shachen", version: "9.9.9" }))).toEqual(
      CONFIDENCE_IDENTITY,
    );
    // Local numbers mean nothing under another producer, and nothing
    // without one: a local-range parameter on its own is unknown, and the
    // WMO table has no row for it either.
    expect(identityForProducedScalar(confidenceVariable({ id: "other", version: "1" }))).toBeNull();
    expect(identityForProducedScalar(confidenceVariable(null))).toBeNull();
    expect(identityForParameter(gunParameter(4))).toBeNull();
    // A gun's number is a gun, not a scalar of its own; a WMO parameter is
    // not the producer's to name.
    expect(identityForProducedScalar({ parameter: gunParameter(1), producer: PRODUCER })).toBeNull();
    expect(identityForProducedScalar({ parameter: registry.ir104!.parameter, producer: PRODUCER })).toBeNull();
    expect(identityForProducedScalar({ producer: PRODUCER })).toBeNull();
    // Number 5 is the other confidence, not this one.
    expect(identityForProducedScalar(confidenceVariable(PRODUCER, "zhouye"))).not.toEqual(CONFIDENCE_IDENTITY);
  });

  it("is the whole one-variable bundle, and unknown without its producer", () => {
    const bundle = identifyBundle([confidenceVariable()]);
    expect(bundle?.identity).toEqual(CONFIDENCE_IDENTITY);
    expect(bundle?.variables.map((variable) => variable.id)).toEqual(["dustcf"]);
    expect(identifyBundle([confidenceVariable(null)])).toBeNull();
    expect(identifyBundle([confidenceVariable({ id: "other", version: "1" })])).toBeNull();
    expect(registeredBundleId(CONFIDENCE_IDENTITY)).toBe("dustcf");
    expect(identityForBundleId("dustcf")).toEqual(CONFIDENCE_IDENTITY);
    // The other one-variable bundles still read off the WMO table.
    expect(identifyBundle([bundleVariable("ir104")])?.identity).toEqual({
      family: "ir104",
      level: null,
      vector: false,
    });
  });

  it("is parsed with its producer by the metadata validator", () => {
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, [confidenceVariable()]));
    expect(parsed.variables.length).toBe(1);
    expect(parsed.variables[0]!.producer).toEqual(PRODUCER);
    expect(parsed.variables[0]!.band).toBeUndefined();
    expect(identifyBundle(parsed.variables)?.identity).toEqual(CONFIDENCE_IDENTITY);
  });

  it("paints nothing below the noise floor and dust in deepening yellow", () => {
    const variable = confidenceVariable();
    expect(decodeValue(variable, 0)).toBeCloseTo(-0.004, 9);
    expect(decodeValue(variable, 1)).toBeCloseTo(0, 9);
    expect(decodeValue(variable, 251)).toBeCloseTo(1, 9);
    expect(decodeValue(variable, 255)).toBeNull();
    expect(variableSpec("dustcf")?.floorIsNoData).toBe(true);
    const palette = buildPalette(variable);
    const at = (confidence: number) => rgba(palette, Math.round((confidence + 0.004) / 0.004));
    // Code 0 (no data) and every cell under 0.1 are the map.
    expect(rgba(palette, 0)[3]).toBe(0);
    expect(at(0)[3]).toBe(0);
    expect(at(0.1)[3]).toBe(0);
    // From there the yellow thickens with the confidence, orange at the top.
    const [r3, g3, b3, a3] = at(0.3);
    expect(a3).toBeGreaterThan(100);
    expect(a3).toBeLessThan(255);
    expect(r3).toBeGreaterThan(240);
    expect(g3).toBeGreaterThan(200);
    expect(b3).toBeLessThan(140);
    const [r6, g6, b6, a6] = at(0.6);
    expect(a6).toBeGreaterThan(a3);
    expect(r6).toBe(255);
    expect(g6).toBeGreaterThan(150);
    expect(b6).toBeLessThan(20);
    const [r1, g1, b1, a1] = at(1);
    expect(a1).toBe(255);
    expect(r1).toBe(255);
    expect(g1).toBeLessThan(g6);
    expect(b1).toBe(0);
    expect(rgba(palette, 255)[3]).toBe(0);
  });

  it("reads over [0, 1] with a bar of its own", () => {
    expect(scalarLegendRange(CONFIDENCE_IDENTITY)).toEqual([0, 1]);
    expect(isobaricLegend(CONFIDENCE_IDENTITY)).toEqual(["1", "0.8", "0.6", "0.4", "0.2", "0"]);
    const spec = variableSpec("dustcf")!;
    expect(spec.legend()).toEqual(["1", "0.8", "0.6", "0.4", "0.2", "0"]);
    expect(spec.legendKey).toBeNull();
    expect(spec.legendGradient).toBe("palette");
    expect(spec.title.join(" ")).toBe("Dust Confidence");
    expect(spec.label()).toBe("DEBRA dust confidence");
    expect(spec.ground).toBe("slate");
    expect(spec.showcaseCode).toBe("DEBRA");
    expect(spec.group).toBe("satellite");
    expect(registry.dustcf!.unit).toBe("1");
    // A dimensionless quantity shows no unit at all: "0.24", not "0.24 1".
    expect(displayUnit("1")).toBe("");
  });
});

describe("the ZHOUYE dust confidence", () => {
  const zhouye = () => confidenceVariable(PRODUCER, "zhouye");

  it("is named by its producer and local number 6 together, as one variable", () => {
    // The second produced scalar: shachen's number 6, beside DEBRA's 4,
    // a product of its own and not a replacement.
    expect(identityForProducedScalar(zhouye())).toEqual(ZHOUYE_IDENTITY);
    expect(isCompositeIdentity(ZHOUYE_IDENTITY)).toBe(false);
    expect(identityForProducedScalar(confidenceVariable({ id: "shachen", version: "9.9.9" }, "zhouye"))).toEqual(
      ZHOUYE_IDENTITY,
    );
    expect(identityForProducedScalar(confidenceVariable({ id: "other", version: "1" }, "zhouye"))).toBeNull();
    expect(identityForProducedScalar(confidenceVariable(null, "zhouye"))).toBeNull();
    expect(identityForParameter(gunParameter(6))).toBeNull();
    // Number 4 stays DEBRA.
    expect(identityForProducedScalar(confidenceVariable())).toEqual(CONFIDENCE_IDENTITY);
  });

  it("is the whole one-variable bundle under shachen, and unknown under anyone else", () => {
    const bundle = identifyBundle([zhouye()]);
    expect(bundle?.identity).toEqual(ZHOUYE_IDENTITY);
    expect(bundle?.variables.map((variable) => variable.id)).toEqual(["zhouye"]);
    // Local number 6 means nothing without the producer (5, next to it,
    // is the aurora's under none): a file under another producer, or
    // none, is not this confidence.
    expect(identifyBundle([confidenceVariable(null, "zhouye")])).toBeNull();
    expect(identifyBundle([confidenceVariable({ id: "other", version: "1" }, "zhouye")])).toBeNull();
    expect(registeredBundleId(ZHOUYE_IDENTITY)).toBe("zhouye");
    expect(identityForBundleId("zhouye")).toEqual(ZHOUYE_IDENTITY);
  });

  it("is parsed with its producer by the metadata validator", () => {
    const parsed = parseBundleMetadata(metadataJson(HIMAWARI_ENVELOPE, [zhouye()]));
    expect(parsed.variables.length).toBe(1);
    expect(parsed.variables[0]!.producer).toEqual(PRODUCER);
    expect(parsed.variables[0]!.band).toBeUndefined();
    expect(identifyBundle(parsed.variables)?.identity).toEqual(ZHOUYE_IDENTITY);
  });

  it("reads on DEBRA's codebook, ramp and bar", () => {
    const variable = zhouye();
    expect(decodeValue(variable, 0)).toBeCloseTo(-0.004, 9);
    expect(decodeValue(variable, 1)).toBeCloseTo(0, 9);
    expect(decodeValue(variable, 251)).toBeCloseTo(1, 9);
    expect(decodeValue(variable, 255)).toBeNull();
    expect(variableSpec("zhouye")?.floorIsNoData).toBe(true);
    // The same stops as DEBRA, code for code: the two are one quantity.
    const palette = buildPalette(variable);
    const debra = buildPalette(confidenceVariable());
    for (const code of [0, 1, 26, 76, 151, 251, 255]) {
      expect(rgba(palette, code)).toEqual(rgba(debra, code));
    }
    expect(scalarLegendRange(ZHOUYE_IDENTITY)).toEqual([0, 1]);
    expect(isobaricLegend(ZHOUYE_IDENTITY)).toEqual(["1", "0.8", "0.6", "0.4", "0.2", "0"]);
    const spec = variableSpec("zhouye")!;
    expect(spec.legend()).toEqual(["1", "0.8", "0.6", "0.4", "0.2", "0"]);
    expect(spec.legendKey).toBeNull();
    expect(spec.legendGradient).toBe("palette");
    expect(spec.title.join(" ")).toBe("Dust Confidence");
    expect(spec.label()).toBe("ZHOUYE dust confidence");
    expect(spec.ground).toBe("slate");
    expect(spec.showcaseCode).toBe("ZHOUYE");
    expect(spec.group).toBe("satellite");
    expect(registry.zhouye!.unit).toBe("1");
    expect(registry.zhouye!.parameter).toEqual(gunParameter(6));
  });
});
