/**
 * What the shell's chart knowledge answers for every chart family and every
 * id of the registry: the palette, the legend span and ticks, the vector
 * ceiling, the wave, soil and aerosol kinds, and the level row's codes and
 * names. `chartknowledge.test.ts` holds it to the committed
 * `fixtures/chartknowledge.json`, so a change to how a field is drawn shows
 * up as a diff of that file.
 *
 * Only web/src is imported, so the same function writes the fixture
 * (`UPDATE_CHART_FIXTURE=1 npx vitest run tests/web/chartknowledge.test.ts`).
 */

import type { ChartFamily, VariableIdentity } from "../../web/src/data/identity";
import { identityForBundleId } from "../../web/src/data/identity";
import {
  aerosolChart,
  bundleLevel,
  familyLabel,
  familyOf,
  isAerosolFamily,
  isobaricCode,
  isobaricLegend,
  isobaricRange,
  isSoilMoisture,
  isSoilTemperature,
  isWaveDirection,
  isWaveHeight,
  isWavePeriod,
  isWaveVector,
  levelCode,
  levelLabel,
  scalarLegendRange,
  vectorMaxMagnitude,
} from "../../web/src/data/levels";
import type {
  BundleVariable,
  ForecastBundleId,
  LinearQuantization,
  LogQuantization,
} from "../../web/src/data/manifest";
import { REGISTRY } from "../../web/src/data/registry";
import { buildPalette, readingValue } from "../../web/src/render/palettes";

/** Every chart family, in `identity.ts`'s order. */
export const CHART_FAMILIES = [
  "hgt",
  "tmp",
  "rh",
  "spfh",
  "wind",
  "wind80m",
  "wind100m",
  "qflux",
  "vvel",
  "thetae",
  "cat",
  "relv",
  "prate",
  "dswrf",
  "cref",
  "orog",
  "gust",
  "tcdc",
  "lcdc",
  "mcdc",
  "hcdc",
  "cape",
  "cin",
  "vis",
  "dpt2m",
  "rh2m",
  "aptmp2m",
  "pwat",
  "hpbl",
  "ptype",
  "ptypeec",
  "cpofp",
  "fzlvl",
  "tmpsfc",
  "icec",
  "icetk",
  "htsgw",
  "perpw",
  "dirpw",
  "wave",
  "wvhgt",
  "wvper",
  "wvdir",
  "swhgt",
  "swper",
  "swdir",
  "windwave",
  "swell",
  "ir104",
  "ir039",
  "dustrgb",
  "dustcf",
  "zhouye",
  "truecolor",
  "aod",
  "aoddust",
  "aodsalt",
  "aodsulf",
  "aodorg",
  "aodbc",
  "pm25",
  "pm10",
  "pm10dust",
  "dustsfc",
  "smokesfc",
  "dustfine",
  "dustcoarse",
  "aotk",
  "aurora",
  "clw",
  "dis06",
  "disrp",
  "upstream",
  "hgtsd",
  "tmpsd",
  "pop",
  "tmpa2m",
  "tsoil1",
  "tsoil2",
  "tsoil3",
  "tsoil4",
  "soilw1",
  "soilw2",
  "soilw3",
  "soilw4",
] as const satisfies readonly ChartFamily[];

// A family added to `ChartFamily` and not listed above fails the type check.
type Unlisted = Exclude<ChartFamily, (typeof CHART_FAMILIES)[number]>;
export const LISTS_EVERY_FAMILY: [Unlisted] extends [never] ? true : Unlisted = true;

/** The surfaces a family's chart is asked about: none (a surface member or
 * a single layer), every registered one, and 875 hPa, on which nothing is
 * registered. */
const LEVELS: readonly (number | null)[] = [
  null,
  ...new Set([
    ...REGISTRY.isobaricLevels,
    ...REGISTRY.stratosphereLevels,
    ...REGISTRY.catLevels,
    ...REGISTRY.relvLevels,
  ]),
  875,
];

/** Codebooks no registered variable has, so a family's palette is read
 * apart from its own: two linear spans and two logarithmic shapes. */
const PROBE_CODEBOOKS: Record<string, LinearQuantization | LogQuantization> = {
  linearSmall: { type: "linear", offset: -100, scale: 1, minimumCode: 0, maximumCode: 254, nodataCode: 255 },
  linearLarge: { type: "linear", offset: 0, scale: 10, minimumCode: 0, maximumCode: 254, nodataCode: 255 },
  logSmall: {
    type: "log1p",
    trace: 0.01,
    scale: 0.05,
    maximum: 128,
    minimumCode: 1,
    maximumCode: 253,
    zeroCode: 0,
    overflowCode: 254,
    nodataCode: 255,
  },
  logLarge: {
    type: "log1p",
    trace: 0.1,
    scale: 10,
    maximum: 100000,
    minimumCode: 1,
    maximumCode: 253,
    zeroCode: 0,
    overflowCode: 254,
    nodataCode: 255,
  },
};

function probeVariable(quantization: LinearQuantization | LogQuantization): BundleVariable {
  return { numericId: 1, id: "probe", label: "probe", unit: "1", quantization };
}

/** FNV-1a over a palette's bytes: the fixture names a palette by its hash. */
export function paletteHash(palette: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of palette) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function palettes(identity: VariableIdentity | null): Record<string, string> {
  return Object.fromEntries(
    Object.entries(PROBE_CODEBOOKS).map(([name, quantization]) => [
      name,
      paletteHash(buildPalette(probeVariable(quantization), identity)),
    ]),
  );
}

/** What a family's chart answers on one surface. */
function onLevel(family: ChartFamily, level: number | null): Record<string, unknown> {
  const scalar: VariableIdentity = { family, level, vector: false };
  const vector: VariableIdentity = { family, level, vector: true };
  return {
    scalarLegendRange: scalarLegendRange(scalar),
    scalarLegend: isobaricLegend(scalar),
    vectorLegend: isobaricLegend(vector),
    vectorMaxMagnitude: vectorMaxMagnitude(family, level),
    isobaricRange: isobaricRange(family, level),
    palettes: palettes(scalar),
  };
}

/** One family: its kinds, and each of its answers grouped by the surfaces
 * that share it. */
function familyRow(family: ChartFamily): Record<string, unknown> {
  const byLevel: Record<string, { levels: (number | null)[]; value: unknown }[]> = {};
  for (const level of LEVELS) {
    for (const [question, value] of Object.entries(onLevel(family, level))) {
      const groups = (byLevel[question] ??= []);
      const key = JSON.stringify(value);
      const group = groups.find((entry) => JSON.stringify(entry.value) === key);
      if (group) group.levels.push(level);
      else groups.push({ levels: [level], value });
    }
  }
  return {
    isWaveHeight: isWaveHeight(family),
    isWavePeriod: isWavePeriod(family),
    isWaveDirection: isWaveDirection(family),
    isWaveVector: isWaveVector(family),
    isSoilTemperature: isSoilTemperature(family),
    isSoilMoisture: isSoilMoisture(family),
    isAerosolFamily: isAerosolFamily(family),
    aerosolChart: aerosolChart(family),
    byLevel,
  };
}

function attempt<T>(read: () => T): T | { throws: string } {
  try {
    return read();
  } catch (error) {
    return { throws: String(error) };
  }
}

/** Every id the registry names, variables first, then the bundles not
 * among them. */
function registryIds(): string[] {
  return [...new Set([...Object.keys(REGISTRY.variables), ...Object.keys(REGISTRY.bundles)])];
}

/** One id: what its name says it is, the level row's words for it, and
 * the palette its own codebook paints, where it has one. */
function idRow(id: string): Record<string, unknown> {
  const bundle = id as ForecastBundleId;
  const row: Record<string, unknown> = {
    identity: identityForBundleId(id),
    familyOf: familyOf(bundle),
    bundleLevel: bundleLevel(bundle),
    levelCode: attempt(() => levelCode(bundle)),
    levelLabel: attempt(() => levelLabel(bundle)),
    familyLabel: attempt(() => familyLabel(bundle)),
    isobaricCode: attempt(() => isobaricCode(bundle)),
  };
  const registered = (REGISTRY.variables as Record<string, { quality?: LinearQuantization | LogQuantization }>)[id];
  if (registered?.quality) {
    const variable: BundleVariable = { numericId: 1, id, label: id, unit: "1", quantization: registered.quality };
    row.palette = paletteHash(buildPalette(variable));
    row.readingAtZero = readingValue(variable, 0);
  }
  return row;
}

/** The record as the fixture's text: objects opened onto lines down to
 * `depth`, anything deeper on one line, so a change reads as a short diff. */
export function formatRecord(value: unknown, depth = 4, indent = ""): string {
  if (depth === 0 || value === null || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value);
  const inner = `${indent} `;
  const lines = Object.entries(value).map(
    ([key, entry]) => `${inner}${JSON.stringify(key)}: ${formatRecord(entry, depth - 1, inner)}`,
  );
  return lines.length === 0 ? "{}" : `{\n${lines.join(",\n")}\n${indent}}`;
}

/** The whole record, as plain JSON. */
export function chartKnowledge(): unknown {
  const record = {
    unrecognized: palettes(null),
    families: Object.fromEntries(CHART_FAMILIES.map((family) => [family, familyRow(family)])),
    ids: Object.fromEntries(registryIds().map((id) => [id, idRow(id)])),
  };
  return JSON.parse(JSON.stringify(record));
}
