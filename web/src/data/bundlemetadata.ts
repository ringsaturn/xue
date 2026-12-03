/**
 * Bundle metadata: the UTF-8 JSON a bundle carries (inside the `.xue`
 * container, or as a Zarr store's group attributes), its types and its one
 * parser. Imports no i18n, so the Zarr decode workers read it without the
 * manifest module's graph.
 */

import { checkBundleMetadataV3 } from "../schema/generated/bundle-metadata";
import type { DataVariableId } from "./bundleids";
import { parseGrid } from "./gridmap";
import { type BundleTimeAxis, HOUR_SECONDS } from "./timeaxis";

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("manifest node must be an object");
  }
  return value as Record<string, unknown>;
}

export interface LinearQuantization {
  type: "linear";
  offset: number;
  scale: number;
  minimumCode: number;
  maximumCode: number;
  nodataCode: number;
}

export interface LogQuantization {
  type: "log1p";
  trace: number;
  scale: number;
  maximum: number;
  minimumCode: number;
  maximumCode: number;
  zeroCode: number;
  overflowCode: number;
  nodataCode: number;
}

/** What a variable *is*, in GRIB2's own terms: the parameter triple and the
 * fixed surface it sits on, plus the statistical process a derived field
 * carries. Introduced by bundle metadata schemaVersion 3; absent below.
 * A surface with no value (entire atmosphere) writes both halves of the
 * value as null, the way GRIB2 writes them missing. */
export interface BundleParameter {
  discipline: number;
  parameterCategory: number;
  parameterNumber: number;
  typeOfFirstFixedSurface: number;
  scaleFactorOfFirstFixedSurface: number | null;
  scaledValueOfFirstFixedSurface: number | null;
  /** Code table 4.10; absent for an instantaneous field. */
  typeOfStatisticalProcessing?: number;
}

/** The spectral band a satellite image variable was measured in, in the
 * fields of GRIB2 product definition template 4.31: the spacecraft and
 * instrument by their WMO common code table numbers (C-5 and C-8) and the
 * band's central wave number, `scaledValue × 10^-scaleFactor` m⁻¹. Optional
 * beside `parameter` from schemaVersion 3; a chart classifies a channel by
 * its wave number, never by the spacecraft (docs/bundle.md §"Band and
 * Producer"). */
export interface BundleBand {
  satelliteSeries: number;
  satelliteNumber: number;
  instrumentType: number;
  scaleFactorOfCentralWaveNumber: number;
  scaledValueOfCentralWaveNumber: number;
}

/** The algorithm that derived a composite field from other variables; its
 * `parameter` is a local-use number that means something only together
 * with `id`. Optional beside `parameter` from schemaVersion 3. */
export interface BundleProducer {
  id: string;
  version: string;
}

/** What kind of aerosol a variable is a measure of, in the fields of GRIB2
 * product definition template 4.48: the species (code table 4.233), the
 * particle size interval and the wavelength interval, each interval a type
 * (code table 4.91) with two limits as `scaledValue × 10^-scaleFactor`
 * metres. A limit pair is both integers or both null, and an interval of
 * type 255 (missing — the particulate matter fields have no wavelength)
 * has both its pairs null. Optional beside `parameter` from schemaVersion
 * 3; the parameter alone is one number for every species' optical depth,
 * so this block is the rest of such a variable's identity (docs/bundle.md,
 * the aerosol block beside `band` and `producer`). */
export interface BundleAerosol {
  aerosolType: number;
  typeOfSizeInterval: number;
  scaleFactorOfFirstSize: number | null;
  scaledValueOfFirstSize: number | null;
  scaleFactorOfSecondSize: number | null;
  scaledValueOfSecondSize: number | null;
  typeOfWavelengthInterval: number;
  scaleFactorOfFirstWavelength: number | null;
  scaledValueOfFirstWavelength: number | null;
  scaleFactorOfSecondWavelength: number | null;
  scaledValueOfSecondWavelength: number | null;
}

/** Which statistic of an ensemble of forecasts a variable is, in the
 * fields of GRIB2 product definition templates 4.2/4.12 (a derived
 * forecast, code table 4.7: 0 the mean, 4 the spread), 4.6/4.10 (a
 * percentile) and 4.5/4.9 (a probability, code table 4.9, with limits as
 * `scaledValue × 10^-scaleFactor` in the GRIB2 unit of the parameter's
 * quantity). Exactly one shape is present; a probability carries the limits
 * its type uses as integers and the others null. Optional beside
 * `parameter` from schemaVersion 3 (docs/bundle.md, "Ensemble"). */
export type BundleEnsemble =
  | { derivedForecast: number }
  | { percentileValue: number }
  | {
      probabilityType: number;
      scaleFactorOfLowerLimit: number | null;
      scaledValueOfLowerLimit: number | null;
      scaleFactorOfUpperLimit: number | null;
      scaledValueOfUpperLimit: number | null;
    };

export interface BundleVariable {
  numericId: number;
  id: DataVariableId;
  label: string;
  unit: string;
  /** Present from schemaVersion 3 onwards. */
  parameter?: BundleParameter;
  /** A satellite channel's band, when the variable is one. */
  band?: BundleBand;
  /** The producer of a derived (composite) field, when the variable is one. */
  producer?: BundleProducer;
  /** The species, size and wavelength of an aerosol field, when the
   * variable is one. */
  aerosol?: BundleAerosol;
  /** The ensemble statistic (mean, spread, percentile, probability), when
   * the variable is one rather than a single forecast. */
  ensemble?: BundleEnsemble;
  quantization: LinearQuantization | LogQuantization;
}

export interface BundleMetadata {
  schemaVersion: 1 | 2 | 3 | 4;
  model: string;
  runTime: string;
  time: BundleTimeAxis;
  /** Read through `gridmap.ts::geoGrid`; only its size is the same on every
   * shape of grid. */
  grid: { width: number; height: number };
  variables: BundleVariable[];
}

const V3_TIME_FIELDS = ["unitSeconds", "firstFrameOffset", "frameStep", "frameOffsets"] as const;

/** The lowest schema version able to express a time axis: 1 for a uniform
 * whole-hour axis declaring `stepHours`, 2 for one listing its `hours`, and 3
 * for the unit-neutral block. */
function validateTimeAxis(time: Record<string, unknown>, schemaVersion: number): 1 | 2 | 3 {
  const frameCount = time.frameCount;
  if (typeof frameCount !== "number" || !Number.isInteger(frameCount) || frameCount <= 0) {
    throw new Error("invalid bundle time axis");
  }
  if (schemaVersion >= 3) return validateOffsetAxis(time, frameCount);
  if (V3_TIME_FIELDS.some((field) => field in time)) {
    throw new Error("a unit-neutral time axis requires schema version 3");
  }
  const firstForecastHour = time.firstForecastHour;
  if (typeof firstForecastHour !== "number" || !Number.isInteger(firstForecastHour) || firstForecastHour < 0) {
    throw new Error("invalid bundle time axis");
  }
  const stepHours = time.stepHours;
  const hours = time.hours;
  // Exactly one encoding per axis: a uniform axis declares stepHours, an
  // axis that changes step lists its hours outright.
  if ((stepHours === undefined) === (hours === undefined)) throw new Error("invalid bundle time axis");
  if (stepHours !== undefined) {
    if (typeof stepHours !== "number" || !Number.isInteger(stepHours) || stepHours <= 0) {
      throw new Error("invalid bundle time axis");
    }
    return 1;
  }
  if (
    !Array.isArray(hours) ||
    hours.length !== frameCount ||
    hours[0] !== firstForecastHour ||
    hours.some(
      (hour, index) =>
        typeof hour !== "number" ||
        !Number.isInteger(hour) ||
        hour > 65534 ||
        (index > 0 && hour <= (hours[index - 1] as number)),
    )
  ) {
    throw new Error("invalid bundle time axis");
  }
  checkListedSteps(hours as number[]);
  return 2;
}

function checkListedSteps(listed: number[]): void {
  const steps = new Set<number>();
  for (let index = 1; index < listed.length; index += 1) steps.add(listed[index]! - listed[index - 1]!);
  if (steps.size < 2) throw new Error("a uniform axis must be encoded as a step");
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** The schemaVersion 3 time block: offsets on a declared unit. */
function validateOffsetAxis(time: Record<string, unknown>, frameCount: number): 3 {
  for (const key of Object.keys(time)) {
    if (key !== "frameCount" && !V3_TIME_FIELDS.includes(key as (typeof V3_TIME_FIELDS)[number])) {
      throw new Error("bundle time block has an unknown field");
    }
  }
  const unitSeconds = time.unitSeconds;
  if (
    typeof unitSeconds !== "number" ||
    !Number.isInteger(unitSeconds) ||
    unitSeconds < 1 ||
    unitSeconds > HOUR_SECONDS ||
    HOUR_SECONDS % unitSeconds !== 0
  ) {
    throw new Error("bundle unitSeconds must be a whole divisor of 3600");
  }
  const first = time.firstFrameOffset;
  if (typeof first !== "number" || !Number.isInteger(first) || first < 0) {
    throw new Error("invalid bundle firstFrameOffset");
  }
  const frameStep = time.frameStep;
  const listed = time.frameOffsets;
  if ((frameStep === undefined) === (listed === undefined)) throw new Error("invalid bundle time axis");
  let offsets: number[];
  if (frameStep !== undefined) {
    if (typeof frameStep !== "number" || !Number.isInteger(frameStep) || frameStep <= 0) {
      throw new Error("invalid bundle frameStep");
    }
    if (first + (frameCount - 1) * frameStep > 65534) throw new Error("frame offsets exceed the u16 range");
    offsets = Array.from({ length: frameCount }, (_, index) => first + index * frameStep);
  } else {
    if (
      !Array.isArray(listed) ||
      listed.length !== frameCount ||
      listed[0] !== first ||
      listed.some(
        (offset, index) =>
          typeof offset !== "number" ||
          !Number.isInteger(offset) ||
          offset > 65534 ||
          (index > 0 && offset <= (listed[index - 1] as number)),
      )
    ) {
      throw new Error("invalid bundle time axis");
    }
    checkListedSteps(listed as number[]);
    offsets = listed as number[];
  }
  // The unit is the coarsest one that expresses every offset exactly, so an
  // axis has one encoding rather than one per divisor of its step.
  if (offsets.reduce((divisor, offset) => gcd(divisor, offset), HOUR_SECONDS / unitSeconds) !== 1) {
    throw new Error("bundle unitSeconds is finer than the axis needs");
  }
  return 3;
}

const PARAMETER_CODE_FIELDS = [
  "discipline",
  "parameterCategory",
  "parameterNumber",
  "typeOfFirstFixedSurface",
] as const;
// Present but nullable: a surface with no value writes both halves as null,
// and only a derived field carries a statistical process at all.
const PARAMETER_NULLABLE_FIELDS = [
  "scaleFactorOfFirstFixedSurface",
  "scaledValueOfFirstFixedSurface",
  "typeOfStatisticalProcessing",
] as const;

/** Validate a variable's GRIB2 identity block, which schemaVersion 3
 * introduces: required at version 3, forbidden below. */
function validateParameter(parameter: unknown, schemaVersion: number): void {
  if (schemaVersion < 3) {
    if (parameter !== undefined) throw new Error("a GRIB2 parameter block requires schema version 3");
    return;
  }
  if (typeof parameter !== "object" || parameter === null || Array.isArray(parameter)) {
    throw new Error("schema version 3 requires a parameter block on every variable");
  }
  const block = parameter as Record<string, unknown>;
  const known = new Set<string>([...PARAMETER_CODE_FIELDS, ...PARAMETER_NULLABLE_FIELDS]);
  for (const key of Object.keys(block)) {
    if (!known.has(key)) throw new Error("bundle parameter block has an unknown field");
  }
  for (const field of PARAMETER_CODE_FIELDS) {
    const code = block[field];
    if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255) {
      throw new Error(`invalid bundle parameter ${field}`);
    }
  }
  if (!("scaleFactorOfFirstFixedSurface" in block) || !("scaledValueOfFirstFixedSurface" in block)) {
    throw new Error("bundle parameter fixed surface value is incomplete");
  }
  const scaleFactor = block.scaleFactorOfFirstFixedSurface;
  const scaledValue = block.scaledValueOfFirstFixedSurface;
  // GRIB2 encodes a surface with no value by writing both as missing.
  if ((scaleFactor === null) !== (scaledValue === null)) {
    throw new Error("bundle parameter fixed surface must be wholly present or wholly null");
  }
  if (scaleFactor !== null && (!Number.isInteger(scaleFactor) || !Number.isInteger(scaledValue))) {
    throw new Error("invalid bundle parameter fixed surface value");
  }
  const statistical = block.typeOfStatisticalProcessing;
  if (statistical !== undefined && (!Number.isInteger(statistical) || (statistical as number) < 0)) {
    throw new Error("invalid bundle parameter typeOfStatisticalProcessing");
  }
}

// The optional blocks beside `parameter`, each present whole or absent,
// valid from schemaVersion 3 and raising no version floor.
const BAND_FIELDS: ReadonlyArray<readonly [keyof BundleBand, number, number]> = [
  ["satelliteSeries", 0, 0xffff],
  ["satelliteNumber", 0, 0xffff],
  ["instrumentType", 0, 0xffff],
  ["scaleFactorOfCentralWaveNumber", -127, 127],
  ["scaledValueOfCentralWaveNumber", 0, 0xfffffffe],
];
const PRODUCER_ID = /^[a-z][a-z0-9]*$/;

function validateBand(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("band" in variable)) return;
  if (schemaVersion < 3) throw new Error("a band block requires schema version 3");
  const band = object(variable.band);
  if (Object.keys(band).length !== BAND_FIELDS.length) {
    throw new Error("bundle band block must carry exactly its five fields");
  }
  for (const [field, low, high] of BAND_FIELDS) {
    const value = band[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
      throw new Error(`invalid bundle band ${field}`);
    }
  }
}

function validateProducer(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("producer" in variable)) return;
  if (schemaVersion < 3) throw new Error("a producer block requires schema version 3");
  const producer = object(variable.producer);
  if (Object.keys(producer).length !== 2) {
    throw new Error("bundle producer block must carry exactly id and version");
  }
  if (typeof producer.id !== "string" || !PRODUCER_ID.test(producer.id)) {
    throw new Error("invalid bundle producer id");
  }
  if (typeof producer.version !== "string" || producer.version.length === 0) {
    throw new Error("invalid bundle producer version");
  }
}

/** The interval types of the aerosol block, each with the two limit pairs
 * it governs, in the block's own order. */
const AEROSOL_INTERVALS: ReadonlyArray<
  readonly [
    type: keyof BundleAerosol,
    pairs: ReadonlyArray<readonly [scale: keyof BundleAerosol, value: keyof BundleAerosol]>,
  ]
> = [
  [
    "typeOfSizeInterval",
    [
      ["scaleFactorOfFirstSize", "scaledValueOfFirstSize"],
      ["scaleFactorOfSecondSize", "scaledValueOfSecondSize"],
    ],
  ],
  [
    "typeOfWavelengthInterval",
    [
      ["scaleFactorOfFirstWavelength", "scaledValueOfFirstWavelength"],
      ["scaleFactorOfSecondWavelength", "scaledValueOfSecondWavelength"],
    ],
  ],
];
const AEROSOL_FIELD_COUNT = 11;
/** Code table 4.91's "missing": an interval the record does not carry. */
const MISSING_INTERVAL = 255;

function validateAerosol(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("aerosol" in variable)) return;
  if (schemaVersion < 3) throw new Error("an aerosol block requires schema version 3");
  const aerosol = object(variable.aerosol);
  if (Object.keys(aerosol).length !== AEROSOL_FIELD_COUNT) {
    throw new Error("bundle aerosol block must carry exactly its eleven fields");
  }
  const code = (field: keyof BundleAerosol, high: number): number => {
    const value = aerosol[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > high) {
      throw new Error(`invalid bundle aerosol ${field}`);
    }
    return value;
  };
  code("aerosolType", 0xffff);
  for (const [typeField, pairs] of AEROSOL_INTERVALS) {
    const type = code(typeField, 0xff);
    for (const [scaleField, valueField] of pairs) {
      if (!(scaleField in aerosol) || !(valueField in aerosol)) {
        throw new Error(`bundle aerosol ${scaleField} pair is incomplete`);
      }
      const scale = aerosol[scaleField];
      const value = aerosol[valueField];
      // A limit is written the way GRIB2 writes a missing one: both halves
      // at once — and an interval the record does not carry has none.
      if ((scale === null) !== (value === null)) {
        throw new Error(`bundle aerosol ${scaleField} pair must be wholly present or wholly null`);
      }
      if (type === MISSING_INTERVAL) {
        if (scale !== null) throw new Error(`bundle aerosol ${typeField} is missing but carries limits`);
        continue;
      }
      if (
        typeof scale !== "number" ||
        !Number.isInteger(scale) ||
        scale < -127 ||
        scale > 127 ||
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 0xfffffffe
      ) {
        throw new Error(`invalid bundle aerosol ${scaleField} pair`);
      }
    }
  }
}

/** Which limits a probability type uses (code table 4.9): below, above or
 * equal to the lower limit; above or below the upper one; between both. */
const PROBABILITY_LIMITS: ReadonlyArray<readonly [lower: boolean, upper: boolean]> = [
  [true, false],
  [false, true],
  [true, true],
  [true, false],
  [false, true],
  [true, false],
];
const PROBABILITY_FIELDS = [
  "probabilityType",
  "scaleFactorOfLowerLimit",
  "scaledValueOfLowerLimit",
  "scaleFactorOfUpperLimit",
  "scaledValueOfUpperLimit",
] as const;

function validateEnsemble(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("ensemble" in variable)) return;
  if (schemaVersion < 3) throw new Error("an ensemble block requires schema version 3");
  const ensemble = object(variable.ensemble);
  const keys = Object.keys(ensemble);
  const integer = (field: string, low: number, high: number): void => {
    const value = ensemble[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
      throw new Error(`invalid bundle ensemble ${field}`);
    }
  };
  if (keys.length === 1 && keys[0] === "derivedForecast") {
    integer("derivedForecast", 0, 0xff);
    return;
  }
  if (keys.length === 1 && keys[0] === "percentileValue") {
    integer("percentileValue", 0, 100);
    return;
  }
  if (keys.length !== PROBABILITY_FIELDS.length || !PROBABILITY_FIELDS.every((field) => field in ensemble)) {
    throw new Error("bundle ensemble block must be exactly one of its three shapes");
  }
  integer("probabilityType", 0, PROBABILITY_LIMITS.length - 1);
  const [lowerUsed, upperUsed] = PROBABILITY_LIMITS[ensemble.probabilityType as number]!;
  for (const [limit, used] of [
    ["Lower", lowerUsed],
    ["Upper", upperUsed],
  ] as const) {
    const scale = ensemble[`scaleFactorOf${limit}Limit`];
    const value = ensemble[`scaledValueOf${limit}Limit`];
    // Both halves of a limit at once, as GRIB2 writes a missing one.
    if ((scale === null) !== (value === null)) {
      throw new Error(`bundle ensemble ${limit.toLowerCase()} limit must be wholly present or wholly null`);
    }
    if (!used) {
      if (scale !== null)
        throw new Error(`bundle ensemble probability type does not use the ${limit.toLowerCase()} limit`);
      continue;
    }
    if (scale === null) throw new Error(`bundle ensemble probability type requires the ${limit.toLowerCase()} limit`);
    integer(`scaleFactorOf${limit}Limit`, -127, 127);
    integer(`scaledValueOf${limit}Limit`, 0, 0xfffffffe);
  }
}

const MAX_CODE = 0xffff;
const LINEAR_CODE_KEYS = ["minimumCode", "maximumCode", "nodataCode"] as const;
const LOG_CODE_KEYS = ["minimumCode", "maximumCode", "zeroCode", "overflowCode", "nodataCode"] as const;

export function parseBundleMetadata(json: string): BundleMetadata {
  const value = object(JSON.parse(json));
  const schemaVersion = value.schemaVersion;
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3 && schemaVersion !== 4) {
    throw new Error("unsupported bundle metadata schema version");
  }
  // Versions 3 and 4, what the writers produce, have a schema
  // (docs/schemas/bundle-metadata.schema.json); versions 1 and 2 are held
  // to the hand checks below alone. Those then add what a schema cannot
  // say, for every version: the lowest version that fits, the one encoding
  // of an axis, and the pairs that are null together.
  if (schemaVersion >= 3) checkBundleMetadataV3(value, "bundle metadata");
  const time = object(value.time);
  const grid = object(value.grid);
  const axisVersion = validateTimeAxis(time, schemaVersion);
  const parsedGrid = parseGrid(grid);
  if (parsedGrid.gaussian && schemaVersion !== 3) throw new Error("a gaussian block requires schema version 3");
  const variables = value.variables;
  if (!Array.isArray(variables) || variables.length === 0) throw new Error("bundle metadata has no variables");
  let parameters = 0;
  for (const item of variables) {
    const variable = object(item);
    if (typeof variable.numericId !== "number" || typeof variable.id !== "string") {
      throw new Error("invalid bundle variable descriptor");
    }
    validateParameter(variable.parameter, schemaVersion);
    if (variable.parameter !== undefined) parameters += 1;
    validateBand(variable, schemaVersion);
    validateProducer(variable, schemaVersion);
    validateAerosol(variable, schemaVersion);
    validateEnsemble(variable, schemaVersion);
    const quantization = object(variable.quantization);
    if (quantization.type !== "linear" && quantization.type !== "log1p") {
      throw new Error("unsupported bundle quantization");
    }
    // A code is 16-bit at most: a series store holds some variables in
    // uint16 under a book of their own. Whether a book fits the 8-bit codes
    // of a map store or a container is the reader's of those to say, where
    // the width is known. Which keys a book must carry is the schema's
    // (versions 3 and 4); versions 1 and 2 are held only to what they carry.
    for (const key of quantization.type === "linear" ? LINEAR_CODE_KEYS : LOG_CODE_KEYS) {
      if (!(key in quantization)) continue;
      const code = quantization[key];
      if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > MAX_CODE) {
        throw new Error(`invalid bundle quantization ${key}`);
      }
    }
  }
  // Every axis and every variable set has exactly one valid encoding: the
  // declared version must be the lowest able to express both.
  const requiredVersion = Math.max(axisVersion, parameters > 0 ? 3 : 1, parsedGrid.projection ? 4 : 1);
  if (schemaVersion !== requiredVersion) {
    throw new Error(`bundle metadata must declare schema version ${requiredVersion}`);
  }
  return value as unknown as BundleMetadata;
}
