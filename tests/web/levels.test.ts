import { describe, expect, it } from "vitest";

import {
  FAMILIES,
  ISOBARIC_FAMILIES,
  ISOBARIC_FILL_IDS,
  bundleLevel,
  familyLabel,
  familyLevels,
  familyMembers,
  familyVariants,
  familyOf,
  isobaricCode,
  isobaricLegend,
  isobaricRange,
  levelCode,
  offeredMembers,
  temperatureLegendRange,
  temperaturePaletteDomain,
  thetaEPaletteDomain,
  vectorMaxMagnitude,
} from "../../web/src/data/levels";
import { identityForBundleId } from "../../web/src/data/identity";
import {
  KNOWN_BUNDLE_IDS,
  ISOBARIC_LEVELS,
  VECTOR_BUNDLES,
  isVectorBundle,
  vectorComponents,
  type IsobaricScalarBundleId,
  type LinearQuantization,
} from "../../web/src/data/manifest";
import {
  buildPalette,
  buildVapourFluxPalette,
  buildWindFieldPalette,
  legendGradient,
} from "../../web/src/render/palettes";
import { PRESSURE_BUNDLE_IDS } from "../../web/src/data/pressure";
import type { BundleVariable } from "../../web/src/data/manifest";
import { REGISTRY_DOCUMENT, registryEntries } from "./helpers";

/** The registry both encoders build from (`rust/xue/registry.json`): every
 * published variable on an isobaric surface, less the heights, which are
 * the pressure family's (pressure.ts). */
const registry = registryEntries<LinearQuantization>(
  Object.entries(REGISTRY_DOCUMENT.variables)
    // An ensemble's statistics of an isobaric field (`tmp850q25`) are no
    // members of its family: the level row's statistic group reaches them.
    .filter(
      ([id, entry]) =>
        entry.quantization &&
        entry.parameter.typeOfFirstFixedSurface === 100 &&
        !id.startsWith("hgt") &&
        !("ensemble" in entry),
    )
    .map(([id]) => id),
);

describe("the isobaric family registry", () => {
  it("knows every variable the encoders register, and nothing else", () => {
    // The isobaric pairs: not the 10, 80 or 100 m wind (surface pairs, no
    // fixture of their own), and not the wave vectors, which the ocean
    // registry carries.
    const surfaceComponents = ["ugrd10m", "ugrd80m", "ugrd100m", "uwave", "uwindwave", "uswell"];
    const componentIds = Object.values(VECTOR_BUNDLES)
      .filter(([u]) => !surfaceComponents.includes(u))
      .flatMap(([u, v]) => [u, v]);
    const scalarIds = ISOBARIC_FILL_IDS.filter((id) => !isVectorBundle(id));
    expect([...scalarIds, ...componentIds].sort()).toEqual(Object.keys(registry).sort());
    for (const id of ISOBARIC_FILL_IDS) expect(KNOWN_BUNDLE_IDS).toContain(id);
  });

  it("shows each filled scalar over its codebook's own coverage", () => {
    for (const id of ISOBARIC_FILL_IDS.filter((id) => !isVectorBundle(id)) as IsobaricScalarBundleId[]) {
      const { offset, scale, maximumCode } = registry[id]!.quality;
      const identity = identityForBundleId(id)!;
      const [low, high] = isobaricRange(identity.family, identity.level)!;
      expect(low).toBe(offset);
      expect(high).toBeCloseTo(offset + scale * maximumCode, 9);
    }
  });

  it("keeps the temperature ramp absolute up to 700 hPa and windowed above", () => {
    for (const level of ISOBARIC_LEVELS) {
      const [low, high] = temperaturePaletteDomain(level);
      if (level >= 700) expect([low, high]).toEqual([-60, 50]);
      else expect(high - low).toBe(60);
      // The legend never claims a value the codebook cannot hold.
      const [min, max] = isobaricRange("tmp", level)!;
      const [legendLow, legendHigh] = temperatureLegendRange(level);
      expect(legendLow).toBeGreaterThanOrEqual(Math.max(min, low));
      expect(legendHigh).toBeLessThanOrEqual(Math.min(max, high));
    }
    expect(temperatureLegendRange(850)).toEqual([-60, 45]);
    expect(temperatureLegendRange(500)).toEqual([-60, 0]);
  });

  it("places every bundle in exactly one family, with the surface member first", () => {
    expect(familyOf("tmp2m")).toBe("tmp");
    expect(familyOf("wind10m")).toBe("wind");
    expect(familyOf("prmsl")).toBe("hgt");
    expect(familyOf("prate")).toBeNull();
    expect(familyOf("dswrf")).toBeNull();
    for (const family of ISOBARIC_FAMILIES) {
      const members = familyMembers(family);
      const listed = FAMILIES[family].levels ?? FAMILIES[family].variants;
      expect(members[0]).toBe(FAMILIES[family].surface ?? listed?.[0]?.id ?? `${family}1000`);
      // A family that lists its members (cloud cover, sea ice, the
      // turbulence's jet levels) has exactly those; an isobaric one has the
      // registered surfaces plus its surface member.
      expect(members.length).toBe(listed ? listed.length : ISOBARIC_LEVELS.length + (FAMILIES[family].surface ? 1 : 0));
      for (const member of members) expect(familyOf(member)).toBe(family);
    }
    expect(familyMembers("cloud")).toEqual(["tcdc", "lcdc", "mcdc", "hcdc"]);
    // The cloud layers are surfaces of one quantity: on the level row, and
    // no variants beside them.
    expect(familyLevels("cloud")).toEqual(["tcdc", "lcdc", "mcdc", "hcdc"]);
    expect(familyVariants("cloud")).toEqual([]);
    expect(familyLevels("tmp")).toEqual([
      "tmp2m",
      "tmp1000",
      "tmp975",
      "tmp950",
      "tmp925",
      "tmp900",
      "tmp850",
      "tmp800",
      "tmp750",
      "tmp700",
      "tmp650",
      "tmp600",
      "tmp550",
      "tmp500",
      "tmp450",
      "tmp400",
      "tmp350",
      "tmp300",
      "tmp250",
      "tmp200",
      "tmp150",
      "tmp100",
    ]);
    expect(familyVariants("tmp")).toEqual([]);
    expect(levelCode("lcdc")).toBe("LOW");
    expect(levelCode("tcdc")).toBe("TOTAL");
    expect(bundleLevel("lcdc")).toBeNull();
    expect(familyOf("vvel700")).toBe("vvel");
    expect(familyOf("thetae850")).toBe("thetae");
    expect(bundleLevel("thetae850")).toBe(850);
    expect(bundleLevel("tmp850")).toBe(850);
    expect(bundleLevel("tmp2m")).toBeNull();
    expect(bundleLevel("qflux700")).toBe(700);
    expect(levelCode("tmp2m")).toBe("2M");
    expect(levelCode("wind10m")).toBe("10M");
    expect(levelCode("prmsl")).toBe("MSL");
    expect(levelCode("rh700")).toBe("700");
  });

  it("offers fifteen of the surfaces, and the one on screen", () => {
    const hidden = [800, 750, 650, 550, 450, 350];
    const offered = [1000, 975, 950, 925, 900, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100];
    expect([...offered, ...hidden].sort()).toEqual([...ISOBARIC_LEVELS].sort());
    for (const family of ["tmp", "rh", "wind", "qflux", "hgt"] as const) {
      const levels = familyLevels(family);
      const surfaces = levels.filter((id) => bundleLevel(id) === null);
      const row = [...surfaces, ...offered.map((level) => `${family}${level}`)];
      expect(offeredMembers(levels, null)).toEqual(row);
      expect(offeredMembers(levels, `${family}850`)).toEqual(row);
      // Opened by URL, a surface the row leaves out stands in its place on
      // it, and it alone.
      for (const level of hidden) {
        const shown = offeredMembers(levels, `${family}${level}`);
        expect(shown).toHaveLength(row.length + 1);
        expect(shown).toEqual(levels.filter((id) => row.includes(id) || id === `${family}${level}`));
      }
    }
    // A field on screen that is none of the members adds nothing, and a
    // member on no isobaric surface is always offered.
    expect(offeredMembers(PRESSURE_BUNDLE_IDS, "tmp650")).not.toContain("hgt650");
    expect(offeredMembers(PRESSURE_BUNDLE_IDS, null)[0]).toBe("prmsl");
    expect(offeredMembers(familyMembers("cloud"), null)).toEqual(familyMembers("cloud"));
    expect(offeredMembers(familyMembers("wave"), null)).toEqual(familyMembers("wave"));
    expect(offeredMembers(familyMembers("cat"), null)).toEqual(familyMembers("cat"));
  });

  it("paints the vertical velocity about zero and theta-e over its window", () => {
    const omegaVariable: BundleVariable = {
      numericId: 1,
      id: "vvel700",
      label: "",
      unit: "Pa/s",
      quantization: registry.vvel700!.quality,
    };
    const omega = buildPalette(omegaVariable);
    const { offset, scale } = registry.vvel700!.quality;
    const code = (value: number) => Math.round((value - offset) / scale);
    // Still air is the map; ascent (negative ω) is blue, descent amber.
    expect(omega[code(0) * 4 + 3]).toBe(0);
    expect(omega[code(-1) * 4 + 2]).toBeGreaterThan(omega[code(-1) * 4]!);
    expect(omega[code(1) * 4]).toBeGreaterThan(omega[code(1) * 4 + 2]!);
    // Past ±2.5 the ramp holds; the codebook runs on to ±6.35.
    expect([...omega.subarray(code(-2.5) * 4, code(-2.5) * 4 + 4)]).toEqual([...omega.subarray(0, 4)]);
    expect(isobaricLegend(identityForBundleId("vvel700")!)).toEqual(["2.5", "1.5", "0.5", "-0.5", "-1.5", "-2.5"]);
    // θe: the legend window sits inside the level's codebook and ticks in
    // fives from the top.
    const thetaRange = isobaricRange("thetae", 850)!;
    const [low, high] = thetaEPaletteDomain(850);
    expect(low).toBeGreaterThanOrEqual(thetaRange[0]);
    expect(high).toBeLessThanOrEqual(thetaRange[1]);
    expect(isobaricLegend(identityForBundleId("thetae850")!)).toEqual(["355", "335", "315", "295", "275", "255"]);
    expect(isobaricCode("vvel700")).toBe("OMEGA 700MB");
    expect(isobaricCode("thetae850")).toBe("THETAE 850MB");
  });

  it("writes the instrument code from the family and the level", () => {
    expect(isobaricCode("tmp850")).toBe("TMP 850MB");
    expect(isobaricCode("rh700")).toBe("RH 700MB");
    expect(isobaricCode("wind850")).toBe("WIND 850MB");
    expect(isobaricCode("qflux850")).toBe("QFLUX 850MB");
  });

  it("gives every vector bundle its components and a palette ceiling", () => {
    expect(vectorComponents("wind850")).toEqual(["ugrd850", "vgrd850"]);
    expect(vectorComponents("qflux850")).toEqual(["uqflx850", "vqflx850"]);
    expect(vectorComponents("wind10m")).toEqual(["ugrd10m", "vgrd10m"]);
    expect(vectorComponents("wind100m")).toEqual(["ugrd100m", "vgrd100m"]);
    expect(vectorComponents("wind80m")).toEqual(["ugrd80m", "vgrd80m"]);
    expect(vectorComponents("tmp850")).toBeNull();
    expect(vectorMaxMagnitude("wind", null)).toBe(40);
    expect(vectorMaxMagnitude("wind", 850)).toBeGreaterThan(40);
    expect(vectorMaxMagnitude("wind", 250)).toBeGreaterThan(vectorMaxMagnitude("wind", 850));
    // By band of pressure: the middle troposphere between the low levels
    // and the jet, the jet band from 400 to 150 hPa, less again above it.
    expect(vectorMaxMagnitude("wind", 900)).toBe(vectorMaxMagnitude("wind", 850));
    expect(vectorMaxMagnitude("wind", 600)).toBe(vectorMaxMagnitude("wind", 500));
    expect(vectorMaxMagnitude("wind", 600)).toBeLessThan(vectorMaxMagnitude("wind", 250));
    expect(vectorMaxMagnitude("wind", 400)).toBe(vectorMaxMagnitude("wind", 250));
    expect(vectorMaxMagnitude("wind", 150)).toBe(vectorMaxMagnitude("wind", 250));
    expect(vectorMaxMagnitude("wind", 100)).toBeLessThan(vectorMaxMagnitude("wind", 150));
    expect(vectorMaxMagnitude("qflux", 850)).toBe(50);
    // The 100 m pair is a wind at hub height: the 10 m ramp's own ceiling.
    expect(vectorMaxMagnitude("wind100m", null)).toBe(40);
    expect(vectorMaxMagnitude("wind80m", null)).toBe(40);
  });

  it("puts the 100 m wind on the wind family's level row", () => {
    // The wind family lists its surfaces outright so two near-surface
    // members can sit on one level row; the 100 m pair is not a family of
    // its own.
    expect(familyOf("wind100m")).toBe("wind");
    expect(familyOf("wind80m")).toBe("wind");
    expect(familyOf("wind10m")).toBe("wind");
    expect(ISOBARIC_FAMILIES as readonly string[]).not.toContain("wind100m");
    expect(familyLevels("wind")).toEqual([
      "wind10m",
      "wind80m",
      "wind100m",
      "wind1000",
      "wind975",
      "wind950",
      "wind925",
      "wind900",
      "wind850",
      "wind800",
      "wind750",
      "wind700",
      "wind650",
      "wind600",
      "wind550",
      "wind500",
      "wind450",
      "wind400",
      "wind350",
      "wind300",
      "wind250",
      "wind200",
      "wind150",
      "wind100",
    ]);
    // After the near-surface members, the registry's isobaric surfaces in
    // its order: the list is hand-written, the levels are not.
    expect(familyLevels("wind").slice(3)).toEqual(ISOBARIC_LEVELS.map((level) => `wind${level}`));
    expect(familyVariants("wind")).toEqual([]);
    expect(familyMembers("wind")).toContain("wind100m");
    expect(levelCode("wind100m")).toBe("100M");
    expect(levelCode("wind80m")).toBe("80M");
    expect(levelCode("wind10m")).toBe("10M");
    // The trailing "m" keeps the id off the isobaric convention: it has no
    // level, and its label comes from the family member table.
    expect(bundleLevel("wind100m")).toBeNull();
    expect(familyLabel("wind100m")).toBe("100 m wind");
    expect(familyLabel("wind80m")).toBe("80 m wind");
    expect(bundleLevel("wind80m")).toBeNull();
  });

  it("builds six legend ticks, high to low, for every member", () => {
    for (const id of ISOBARIC_FILL_IDS) {
      const legend = isobaricLegend(identityForBundleId(id)!)!;
      expect(legend).toHaveLength(6);
      const values = legend.map(Number);
      for (let index = 1; index < values.length; index += 1) expect(values[index]!).toBeLessThan(values[index - 1]!);
    }
    expect(isobaricLegend({ family: "rh", level: 850, vector: false })).toEqual(["100", "80", "60", "40", "20", "0"]);
    expect(isobaricLegend({ family: "qflux", level: 850, vector: true })![0]).toBe("50");
    // A 20 g/kg ceiling is too short for ticks of five.
    expect(isobaricLegend({ family: "spfh", level: 650, vector: false })).toEqual(["20", "16", "12", "8", "4", "0"]);
  });
});

describe("the upper-air palettes", () => {
  // Variables are numbered 1..n *per file*, so a registry entry has no
  // numericId of its own to lend: a bundle of one variable numbers it 1.
  function variable(id: IsobaricScalarBundleId): BundleVariable {
    const entry = registry[id]!;
    return { numericId: 1, id, label: entry.label, unit: entry.unit, quantization: entry.quality };
  }

  it("paints the isobaric temperature with the surface ramp where the codebooks overlap", () => {
    const surface: BundleVariable = {
      numericId: 1,
      id: "tmp2m",
      label: "2 m temperature",
      unit: "°C",
      quantization: { type: "linear", offset: -60, scale: 0.5, minimumCode: 0, maximumCode: 220, nodataCode: 255 },
    };
    const surfacePalette = buildPalette(surface);
    const upperPalette = buildPalette(variable("tmp850"));
    // 0 °C is code 120 at 2 m and code 140 at 850 hPa: the same colour.
    expect([...upperPalette.slice(140 * 4, 140 * 4 + 4)]).toEqual([...surfacePalette.slice(120 * 4, 120 * 4 + 4)]);
    // The reserved code stays unpainted.
    expect(upperPalette[255 * 4 + 3]).toBe(0);
  });

  it("paints relative humidity as a wash and specific humidity transparent when dry", () => {
    // Humidity covers the whole grid, but as a wash the map shows through:
    // half-transparent where dry, firmest (never quite opaque) when saturated.
    const humidity = buildPalette(variable("rh850"));
    expect(humidity[3]).toBeGreaterThan(100);
    expect(humidity[3]).toBeLessThan(160);
    expect(humidity[200 * 4 + 3]).toBeGreaterThan(humidity[3]!);
    expect(humidity[200 * 4 + 3]).toBeLessThan(255);
    const specific = buildPalette(variable("spfh850"));
    expect(specific[3]).toBe(0);
    expect(specific[254 * 4 + 3]).toBe(255);
  });

  it("spreads the temperature ramp over an unrecognized field's own codebook", () => {
    // A layer this build has no chart knowledge for still has to be legible:
    // the ramp is laid over what the file says its codes mean, not over
    // -60..50 °C, which a wind gust in m/s would clamp to one colour.
    const gust: BundleVariable = {
      numericId: 1,
      id: "gust10m",
      label: "10 m wind gust",
      unit: "m/s",
      quantization: { type: "linear", offset: 0, scale: 0.4, minimumCode: 0, maximumCode: 250, nodataCode: 255 },
    };
    const palette = buildPalette(gust, null);
    const colorAt = (code: number) => [...palette.slice(code * 4, code * 4 + 4)];
    // The whole codebook is used, end to end, and is not one flat colour.
    expect(colorAt(0)).not.toEqual(colorAt(250));
    expect(colorAt(60)).not.toEqual(colorAt(180));
    // The temperature ramp's ends, at the codebook's ends.
    expect(colorAt(0)).toEqual([39, 25, 89, 255]);
    expect(colorAt(250)).toEqual([112, 20, 65, 255]);
    // Reserved codes stay unpainted, as for every other variable.
    expect(colorAt(255)).toEqual([0, 0, 0, 0]);
    // Without the identity argument the id is read as the naming convention,
    // which says nothing about this one either.
    expect([...buildPalette(gust)]).toEqual([...palette]);
  });

  it("stretches the wind ramp to a higher ceiling and keeps the flux ramp's own", () => {
    const surface = buildWindFieldPalette(40);
    const upper = buildWindFieldPalette(80);
    // The same fraction of the ceiling is the same colour.
    expect([...upper.slice(128 * 4, 128 * 4 + 3)]).toEqual([...surface.slice(128 * 4, 128 * 4 + 3)]);
    const flux = buildVapourFluxPalette(50);
    expect(flux[3]).toBe(0);
    expect(flux[255 * 4 + 3]).toBe(255);
    const gradient = legendGradient(flux);
    expect(gradient.startsWith("linear-gradient(to bottom, rgba(")).toBe(true);
    expect(gradient.split("rgba(").length - 1).toBe(12);
  });
});
