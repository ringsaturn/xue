import { describe, expect, it } from "vitest";

import { setLocale } from "../../web/src/ui/i18n/i18n";
import {
  identifyBundle,
  identityForBundleId,
  identityForParameter,
  registeredBundleId,
} from "../../web/src/data/identity";
import {
  FAMILIES,
  ICE_THICKNESS_CHART_MAX,
  WAVE_HEIGHT_CHART_MAX,
  WAVE_PERIOD_CHART_MAX,
  familyLevels,
  familyMembers,
  familyVariants,
  familyOf,
  isobaricLegend,
  levelCode,
  levelLabel,
  scalarLegendRange,
  temperaturePaletteDomain,
} from "../../web/src/data/levels";
import {
  KNOWN_BUNDLE_IDS,
  OCEAN_IDS,
  SWELL_COMPONENT_IDS,
  VECTOR_BUNDLES,
  WAVE_COMPONENT_IDS,
  WINDWAVE_COMPONENT_IDS,
  isVectorBundle,
  type BundleVariable,
} from "../../web/src/data/manifest";
import { buildPalette, buildWaveFieldPalette, decodeValue } from "../../web/src/render/palettes";
import {
  identityForParameterPair,
} from "../../web/src/data/identity";
import { vectorMaxMagnitude } from "../../web/src/data/levels";
import { registryEntries, registryVariable, rgba } from "./helpers";

/** The registry both encoders build from (`rust/xue/registry.json`): the
 * ocean set and the components of the three wave vectors. */
const registry = registryEntries([...OCEAN_IDS, ...WAVE_COMPONENT_IDS, ...WINDWAVE_COMPONENT_IDS, ...SWELL_COMPONENT_IDS]);

function bundleVariable(
  id: string,
  profile: "quality" | "compact" = "quality",
): BundleVariable {
  return registryVariable(id, registry[id]!, registry[id]![profile]);
}

/** The wave family's listed members, in chip order. */
const WAVE_MEMBERS = ["wave", "htsgw", "perpw", "windwave", "wvhgt", "wvper", "swell", "swhgt", "swper"];

/** What the field sheet offers for the wave family on a run shipping
 * `published`: the members less the stand-ins, less what the run lacks. */
function offeredIn(published: ReadonlySet<string>): string[] {
  const has = (id: string) => published.has(id);
  return familyMembers("wave", has).filter(has);
}

describe("the ocean registry", () => {
  it("knows exactly the variables the encoders register", () => {
    expect([...OCEAN_IDS, ...WAVE_COMPONENT_IDS, ...WINDWAVE_COMPONENT_IDS, ...SWELL_COMPONENT_IDS].sort()).toEqual(
      Object.keys(registry).sort(),
    );
    for (const id of OCEAN_IDS) {
      expect(KNOWN_BUNDLE_IDS).toContain(id);
      expect(isVectorBundle(id)).toBe(false);
    }
    // The wave vector is a bundle of the two derived components.
    expect(KNOWN_BUNDLE_IDS).toContain("wave");
    expect(isVectorBundle("wave")).toBe(true);
    expect(VECTOR_BUNDLES.wave).toEqual(WAVE_COMPONENT_IDS);
    expect(VECTOR_BUNDLES.windwave).toEqual(WINDWAVE_COMPONENT_IDS);
    expect(VECTOR_BUNDLES.swell).toEqual(SWELL_COMPONENT_IDS);
    // Sea ice and the waves are families the level row picks within; the
    // skin temperature is a single layer, and the wave direction — no fill
    // — belongs to no tile: the vector is how it is drawn.
    expect(familyOf("icec")).toBe("ice");
    expect(familyOf("icetk")).toBe("ice");
    expect(familyOf("wave")).toBe("wave");
    expect(familyOf("htsgw")).toBe("wave");
    expect(familyOf("perpw")).toBe("wave");
    expect(familyOf("tmpsfc")).toBeNull();
    expect(familyOf("dirpw")).toBeNull();
    expect(familyOf("windwave")).toBe("wave");
    expect(familyOf("swell")).toBe("wave");
    expect(familyOf("wvper")).toBe("wave");
    expect(familyOf("swhgt")).toBe("wave");
    expect(familyOf("wvdir")).toBeNull();
    expect(familyOf("swdir")).toBeNull();
    expect(familyMembers("ice")).toEqual(["icec", "icetk"]);
    // Cover and thickness are different quantities: variants, so the level
    // row has only the surface member to offer and lists nothing.
    expect(familyVariants("ice")).toEqual(["icec", "icetk"]);
    expect(familyLevels("ice")).toEqual(["icec"]);
    expect(familyVariants("wave")).toEqual(WAVE_MEMBERS);
    expect(familyLevels("wave")).toEqual(["wave"]);
    expect(FAMILIES.ice.surface).toBe("icec");
    expect(FAMILIES.wave.surface).toBe("wave");
    expect(FAMILIES.wave.kind).toBe("vector");
    expect([
      levelCode("icec"),
      levelCode("icetk"),
      levelCode("wave"),
      levelCode("htsgw"),
      levelCode("perpw"),
      levelCode("windwave"),
      levelCode("wvhgt"),
      levelCode("wvper"),
      levelCode("swell"),
      levelCode("swhgt"),
      levelCode("swper"),
    ]).toEqual([
      "COVER",
      "THICK",
      "HEIGHT",
      "HEIGHT",
      "PERIOD",
      "WIND SEA",
      "WIND SEA",
      "SEA PERIOD",
      "SWELL",
      "SWELL",
      "SWELL PERIOD",
    ]);
  });

  it("translates the wave members' chips, keeping the English codes", async () => {
    const ids = ["wave", "htsgw", "perpw", "windwave", "wvper", "swell", "swper"] as const;
    try {
      await setLocale("zh");
      expect(ids.map(levelLabel)).toEqual(["波高", "波高", "周期", "风浪", "风浪周期", "涌浪", "涌浪周期"]);
      expect(levelCode("windwave")).toBe("WIND SEA");
      expect(levelLabel("icec")).toBe("COVER");
    } finally {
      await setLocale("en");
    }
    expect(ids.map(levelLabel)).toEqual(ids.map(levelCode));
  });

  it("offers the scalar height only on a run without the wave vector", () => {
    // Without a run to ask, every listed member: the wave vector heads the
    // family and the scalar height stands in for it.
    expect(familyMembers("wave")).toEqual(WAVE_MEMBERS);
    // A run that ships the vector: the scalar height leaves the level row
    // (reachable by URL still), so HEIGHT is one button.
    const withVector = new Set(["wave", "htsgw", "perpw", "dirpw"]);
    expect(offeredIn(withVector)).toEqual(["wave", "perpw"]);
    // A run that predates the vector keeps its height fill.
    const scalarsOnly = new Set(["htsgw", "perpw", "dirpw"]);
    expect(familyMembers("wave", (id) => scalarsOnly.has(id))).toEqual([
      "wave",
      "htsgw",
      "perpw",
      "windwave",
      "wvhgt",
      "wvper",
      "swell",
      "swhgt",
      "swper",
    ]);
    expect(offeredIn(scalarsOnly)).toEqual(["htsgw", "perpw"]);
    // A GFS run with the wind sea and the swell: each vector heads its
    // part of the sea and its scalar height leaves the chips.
    const partitioned = new Set([
      "wave",
      "htsgw",
      "perpw",
      "windwave",
      "wvhgt",
      "wvper",
      "swell",
      "swhgt",
      "swper",
    ]);
    expect(offeredIn(partitioned)).toEqual(["wave", "perpw", "windwave", "wvper", "swell", "swper"]);
    // Stand-ins are a listed-family affair; the isobaric families are as
    // they were.
    expect(familyMembers("wind", () => true)).toEqual(familyMembers("wind"));
  });

  it("identifies the wave vector from its pair and draws it as the height", () => {
    const u = registry.uwave!.parameter;
    const v = registry.vwave!.parameter;
    // Xue-local numbers in the waves category on the water surface, the
    // surface value no part of the identity — as for the fields it is
    // derived from.
    expect([u.discipline, u.parameterCategory, u.parameterNumber]).toEqual([10, 0, 250]);
    expect([v.discipline, v.parameterCategory, v.parameterNumber]).toEqual([10, 0, 251]);
    const identity = { family: "wave", level: null, vector: true };
    expect(identityForParameterPair(u, v)).toEqual(identity);
    expect(identityForParameterPair(v, u)).toBeNull();
    expect(
      identityForParameterPair(
        { ...u, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: 1 },
        { ...v, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: 1 },
      ),
    ).toEqual(identity);
    // Not on an isobaric surface, and not the wind's numbers.
    expect(identityForParameterPair({ ...u, typeOfFirstFixedSurface: 100 }, { ...v, typeOfFirstFixedSurface: 100 })).toBeNull();
    expect(identityForParameterPair({ ...u, discipline: 0 }, { ...v, discipline: 0 })).toBeNull();
    expect(identityForBundleId("wave")).toEqual(identity);
    expect(registeredBundleId(identity as never)).toBe("wave");
    // The bundle's variables are read as u then v whichever order the file
    // lists them in; a file naming them anything at all still draws.
    const pair = [
      { ...bundleVariable("vwave"), id: "second", numericId: 2 },
      { ...bundleVariable("uwave"), id: "first", numericId: 1 },
    ];
    const placed = identifyBundle(pair);
    expect(placed?.identity).toEqual(identity);
    expect(placed?.variables.map((variable) => variable.id)).toEqual(["first", "second"]);
    // The magnitude is the significant wave height: symmetric components
    // over the height codebook's own coverage, land the middle code of
    // both, and the ramp is the height's up to its chart ceiling.
    const { offset, scale, maximumCode } = registry.uwave!.quality;
    expect(offset).toBe(-25.4);
    expect(offset + scale * maximumCode).toBeCloseTo(25.4, 9);
    expect(decodeValue(bundleVariable("uwave"), 127)).toBeCloseTo(0, 9);
    expect(decodeValue(bundleVariable("uwave", "compact"), 63)).toBeCloseTo(0, 9);
    expect(vectorMaxMagnitude("wave", null)).toBe(WAVE_HEIGHT_CHART_MAX);
    const field = buildWaveFieldPalette(WAVE_HEIGHT_CHART_MAX);
    const height = buildPalette(bundleVariable("htsgw"));
    const atHeight = (metres: number) => rgba(height, Math.round(metres / registry.htsgw!.quality.scale));
    const atMagnitude = (metres: number) => rgba(field, Math.round((metres / WAVE_HEIGHT_CHART_MAX) * 255));
    expect(atMagnitude(0)[3]).toBe(0);
    for (const metres of [1, 3, 6, WAVE_HEIGHT_CHART_MAX]) {
      const [r, g, b, a] = atHeight(metres);
      const [fr, fg, fb, fa] = atMagnitude(metres);
      for (const [x, y] of [[r, fr], [g, fg], [b, fb], [a, fa]] as const)
        expect(Math.abs(x - y)).toBeLessThanOrEqual(6);
    }
    expect(isobaricLegend(identity as never)).toEqual(["10", "8", "6", "4", "2", "0"]);
  });

  // The registry contract every field is held to (identity, legend span,
  // decoding) is in registries.test.ts.
  it("identifies the fields by the parameter alone, not the surface value", () => {
    // The wave records' surface value is not part of the identity: the
    // registry declares none, WAVEWATCH III writes 1, pgrb2 would write 0.
    const base = registry.htsgw!.parameter;
    for (const surface of [
      { scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: 1 },
      { scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: 0 },
    ]) {
      expect(identityForParameter({ ...base, ...surface })?.family).toBe(
        "htsgw",
      );
    }
    // The skin temperature is the 0/0/0 parameter on the ground surface —
    // the 2 m temperature is the same parameter on another surface, and
    // the two must not be confused either way.
    expect(identityForParameter(registry.tmpsfc!.parameter)).toEqual({
      family: "tmpsfc",
      level: null,
      vector: false,
    });
    expect(
      identityForParameter({
        ...registry.tmpsfc!.parameter,
        typeOfFirstFixedSurface: 103,
        scaledValueOfFirstFixedSurface: 2,
      }),
    ).toEqual({ family: "tmp", level: null, vector: false });
    // The sea ice fields are the oceanographic discipline: the same
    // category and number in discipline 0 is the wind direction, not ice.
    expect(
      identityForParameter({ ...registry.icec!.parameter, discipline: 0 }),
    ).toBeNull();
  });

  it("identifies the wind sea and the first swell, and no other partition", () => {
    const pairs = [
      ["windwave", "uwindwave", "vwindwave", [252, 253]],
      ["swell", "uswell", "vswell", [254, 255]],
    ] as const;
    for (const [family, uId, vId, numbers] of pairs) {
      const u = registry[uId]!.parameter;
      const v = registry[vId]!.parameter;
      expect([u.discipline, u.parameterCategory, u.parameterNumber]).toEqual([10, 0, numbers[0]]);
      expect([v.discipline, v.parameterCategory, v.parameterNumber]).toEqual([10, 0, numbers[1]]);
      const identity = { family, level: null, vector: true };
      expect(identityForParameterPair(u, v)).toEqual(identity);
      expect(identityForParameterPair(v, u)).toBeNull();
      expect(identityForBundleId(family)).toEqual(identity);
      expect(registeredBundleId(identity as never)).toBe(family);
      // Drawn as a wave height: the same ceiling, ramp and legend.
      expect(vectorMaxMagnitude(family, null)).toBe(WAVE_HEIGHT_CHART_MAX);
      expect(isobaricLegend(identity as never)).toEqual(["10", "8", "6", "4", "2", "0"]);
    }
    // The swell partitions sit on the "ordered sequence" surface, the
    // value their place in it: only the first is a field this shell knows.
    const swell = registry.swhgt!.parameter;
    expect(swell.typeOfFirstFixedSurface).toBe(241);
    expect(identityForParameter(swell)?.family).toBe("swhgt");
    for (const place of [2, 3]) {
      const other = { ...swell, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: place };
      expect(identityForParameter(other)).toBeNull();
      const u = { ...registry.uswell!.parameter, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: place };
      const v = { ...registry.vswell!.parameter, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: place };
      expect(identityForParameterPair(u, v)).toBeNull();
    }
    // The swell's numbers on the water surface are not the swell.
    expect(identityForParameter({ ...swell, typeOfFirstFixedSurface: 1 })).toBeNull();
    // The wind sea's surface value is no part of its identity, as the
    // combined sea's is not.
    for (const value of [0, 1]) {
      const sea = { ...registry.wvhgt!.parameter, scaleFactorOfFirstFixedSurface: 0, scaledValueOfFirstFixedSurface: value };
      expect(identityForParameter(sea)?.family).toBe("wvhgt");
    }
    // Every height, period and direction reads on its kind's ramp.
    const ramp = (id: string, metres: number) => {
      const palette = buildPalette(bundleVariable(id));
      return rgba(palette, Math.round(metres / registry[id]!.quality.scale));
    };
    for (const [id, like] of [["wvhgt", "htsgw"], ["swhgt", "htsgw"], ["wvper", "perpw"], ["swper", "perpw"]] as const)
      for (const value of [1, 4, 9]) expect(ramp(id, value)).toEqual(ramp(like, value));
  });

  it("reads each legend over its chart span", () => {
    expect(scalarLegendRange(identityForBundleId("tmpsfc")!)).toEqual(
      temperaturePaletteDomain(null),
    );
    expect(scalarLegendRange(identityForBundleId("icec")!)).toEqual([0, 100]);
    expect(scalarLegendRange(identityForBundleId("icetk")!)).toEqual([
      0,
      ICE_THICKNESS_CHART_MAX,
    ]);
    expect(scalarLegendRange(identityForBundleId("htsgw")!)).toEqual([
      0,
      WAVE_HEIGHT_CHART_MAX,
    ]);
    expect(scalarLegendRange(identityForBundleId("perpw")!)).toEqual([
      0,
      WAVE_PERIOD_CHART_MAX,
    ]);
    // Wave height and period saturate short of their codebooks, so a probe
    // still tells a 15 m sea from a 10 m one; ice thickness reads the whole
    // codebook.
    expect(WAVE_HEIGHT_CHART_MAX).toBeLessThan(
      registry.htsgw!.quality.scale * registry.htsgw!.quality.maximumCode,
    );
    expect(WAVE_PERIOD_CHART_MAX).toBeLessThan(
      registry.perpw!.quality.scale * registry.perpw!.quality.maximumCode,
    );
    expect(ICE_THICKNESS_CHART_MAX).toBeCloseTo(
      registry.icetk!.quality.scale * registry.icetk!.quality.maximumCode,
      0,
    );
  });

  it("paints the sea surface with the temperature's own ramp", () => {
    const skin = buildPalette(bundleVariable("tmpsfc"));
    const air = buildPalette({
      ...bundleVariable("tmpsfc"),
      id: "tmp2m",
      parameter: undefined,
      quantization: {
        type: "linear",
        offset: -60,
        scale: 0.5,
        minimumCode: 0,
        maximumCode: 220,
        nodataCode: 255,
      },
    });
    // Both codebooks start at -60 °C in half degrees, so the same code is
    // the same value — and the same colour, 25 °C being code 170 in each.
    for (const code of [0, 60, 120, 170, 220])
      expect(rgba(skin, code)).toEqual(rgba(air, code));
    // The skin's codebook runs on to 67 °C: opaque, the ramp's last colour.
    expect(rgba(skin, 254)).toEqual(rgba(skin, 220));
    expect(rgba(skin, 254)[3]).toBe(255);
  });

  it("paints open water as nothing and the pack as a deepening blue", () => {
    const cover = buildPalette(bundleVariable("icec"));
    const at = (percent: number) =>
      rgba(cover, Math.round(percent / registry.icec!.quality.scale));
    expect(at(0)[3]).toBe(0);
    expect(at(10)[3]).toBe(0);
    // The ice edge is drawn at 15 %, the way an ice chart draws it.
    expect(at(15)[3]).toBeGreaterThan(100);
    expect(at(100)[3]).toBe(255);
    // Blue throughout, deepening with concentration: readable on white
    // paper as well as on the slate.
    for (const percent of [15, 40, 70, 100]) {
      const [r, , b] = at(percent);
      expect(b).toBeGreaterThan(r);
    }
    for (let code = 1; code <= 200; code += 1)
      expect(cover[code * 4 + 3]).toBeGreaterThanOrEqual(
        cover[(code - 1) * 4 + 3]!,
      );
    expect(at(100)[0]).toBeLessThan(at(15)[0]);
    // The compact profile paints the same value the same colour.
    const compact = buildPalette(bundleVariable("icec", "compact"));
    expect(rgba(compact, 50)).toEqual(at(50));
    // Thickness likewise: nothing at zero, violet at the 5 m ceiling.
    const thickness = buildPalette(bundleVariable("icetk"));
    expect(rgba(thickness, 0)[3]).toBe(0);
    const top = rgba(
      thickness,
      Math.round(ICE_THICKNESS_CHART_MAX / registry.icetk!.quality.scale),
    );
    expect(top[3]).toBe(255);
    expect(top[2]).toBeGreaterThan(top[1]);
  });

  it("paints a calm sea and land as the map and climbs to a storm sea", () => {
    const height = buildPalette(bundleVariable("htsgw"));
    const at = (metres: number) =>
      rgba(height, Math.round(metres / registry.htsgw!.quality.scale));
    // Code 0 — land in the file, or a flat calm — is exactly the map.
    expect(at(0)[3]).toBe(0);
    expect(at(0.5)[3]).toBeGreaterThan(100);
    // Blue at a metre, yellow at three, red past six, violet at the ceiling.
    const [, , b1] = at(1);
    expect(b1).toBeGreaterThan(150);
    const [r3, g3, b3] = at(3);
    expect(r3).toBeGreaterThan(200);
    expect(g3).toBeGreaterThan(180);
    expect(b3).toBeLessThan(120);
    const [r6, g6] = at(6);
    expect(r6).toBeGreaterThan(200);
    expect(g6).toBeLessThan(100);
    const [rTop, , bTop, aTop] = at(WAVE_HEIGHT_CHART_MAX);
    expect(bTop).toBeGreaterThan(rTop);
    expect(aTop).toBe(255);
    // Past the ceiling the ramp holds its last colour; alpha never falls.
    expect(at(25.4)).toEqual(at(WAVE_HEIGHT_CHART_MAX));
    for (let code = 1; code <= 254; code += 1)
      expect(height[code * 4 + 3]).toBeGreaterThanOrEqual(
        height[(code - 1) * 4 + 3]!,
      );
    // The period: transparent under a second (land), cool for a wind sea,
    // warm for a long swell.
    const period = buildPalette(bundleVariable("perpw"));
    const atSeconds = (seconds: number) =>
      rgba(period, Math.round(seconds / registry.perpw!.quality.scale));
    expect(atSeconds(0)[3]).toBe(0);
    expect(atSeconds(4)[2]).toBeGreaterThan(atSeconds(4)[0]);
    expect(atSeconds(18)[0]).toBeGreaterThan(atSeconds(18)[2]);
    expect(atSeconds(25.4)).toEqual(atSeconds(WAVE_PERIOD_CHART_MAX));
  });

  it("closes the direction's hue wheel and leaves the file's zero to the map", () => {
    const direction = buildPalette(bundleVariable("dirpw"));
    const at = (degrees: number) =>
      rgba(direction, Math.round(degrees / registry.dirpw!.quality.scale));
    expect(at(0)[3]).toBe(0);
    // North and the last code before north are the same red, so the wheel
    // closes; east is yellow, south cyan, west blue.
    const north = at(1.5);
    const back = at(358.5);
    for (let channel = 0; channel < 3; channel += 1)
      expect(Math.abs(north[channel]! - back[channel]!)).toBeLessThanOrEqual(3);
    expect(north[0]).toBeGreaterThan(north[2]);
    expect(at(90)[1]).toBeGreaterThan(150);
    expect(at(180)[2]).toBeGreaterThan(at(180)[0]);
    expect(at(270)[2]).toBeGreaterThan(at(270)[1]);
  });

  it("decodes no direction as 360", () => {
    // The direction's compact codebook stops at 357°: no code reads as 360.
    expect(
      decodeValue(
        bundleVariable("dirpw", "compact"),
        registry.dirpw!.compact.maximumCode,
      ),
    ).toBeLessThan(360);
  });
});
