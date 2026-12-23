/**
 * Point probe: one grid cell, read across the whole time axis.
 *
 * A click gives a longitude and latitude, and the bundle's own grid turns
 * that into a cell index. There are two ways the series behind it fills in.
 *
 * On a container v2 bundle the whole series is read outright: one chunk per
 * temporal group of the single tile holding the cell, which the worker
 * fetches and replays in one `series` round trip regardless of how many
 * frames the axis has. `adopt` takes that result.
 *
 * Otherwise — a v1 bundle, which cannot address a cell — the probe samples opportunistically: every plane the app
 * decodes anyway (the frame on screen, the playback prefetch, a scrub)
 * contributes that cell's code through `sample`, and a frame that was never
 * decoded is simply a gap. That keeps the probe compatible with windowed
 * streaming, where the client deliberately holds only the frames around the
 * playhead.
 *
 * The cell lookup mirrors the fragment shader in layer.ts, with one
 * difference the UI has to be honest about: the shader paints a bicubic
 * reconstruction of the code field, while a probe reads the single nearest
 * cell — the model's own value, not an interpolation of it.
 */

import { geoGrid, gridMapFor, wrap } from "../../data/gridmap";
import { identifyBundle } from "../../data/identity";
import type { BundleMetadata, BundleVariable } from "../../data/manifest";
import { decodeValue, readingValue } from "../../render/palettes";
import { normalizeLongitude } from "../../ui/format";

/** The grid cell a probe reads, and the coordinates of its center. */
export interface ProbeCell {
  column: number;
  row: number;
  /** Offset into a decoded plane (row-major from the grid's first corner). */
  index: number;
  longitude: number;
  latitude: number;
}

/** The cell containing a point, or null when the point is off the grid — a
 * cropped showcase grid covers one region, and everything outside it has no
 * data, exactly as the shader discards it. */
export function probeCell(metadata: BundleMetadata, longitude: number, latitude: number): ProbeCell | null {
  const grid = geoGrid(metadata);
  const map = gridMapFor(grid);
  const at = map.lonLatToCell(longitude, latitude);
  if (!at) return null;
  // The last column's east half rounds up to `width`, which is column 0 again
  // on a global grid. Adding zero folds Math.round's negative zero (a point
  // exactly on the first row) back to zero, so neither the index nor the
  // readout carries it.
  const column = (grid.wraps ? wrap(Math.round(at[0]), grid.width) : Math.round(at[0])) + 0;
  const row = Math.round(at[1]) + 0;
  const [cellLongitude, cellLatitude] = map.cellToLonLat(column, row);
  return {
    column,
    row,
    index: row * grid.width + column,
    longitude: normalizeLongitude(cellLongitude),
    latitude: cellLatitude,
  };
}

/** The four cells around a point and their bilinear weights, each cell as
 * the coordinates of its centre (a `ProbeSeries` pinned there reads exactly
 * that cell): what a probe needs to read a field the way the map's shader
 * filters it rather than at the nearest cell. Columns wrap on a global
 * grid; past a cropped grid's edge, or its last row, the edge cell takes
 * the weight. Null off the grid. */
export function bilinearCells(
  metadata: BundleMetadata,
  longitude: number,
  latitude: number,
): { cells: { longitude: number; latitude: number }[]; weights: number[] } | null {
  if (!probeCell(metadata, longitude, latitude)) return null;
  const grid = geoGrid(metadata);
  const map = gridMapFor(grid);
  const [x, y] = map.lonLatToCell(longitude, latitude)!;
  const column0 = Math.floor(x);
  const row0 = Math.floor(y);
  const fx = x - column0;
  const fy = y - row0;
  const columnAt = (column: number) =>
    grid.wraps ? wrap(column, grid.width) : Math.min(grid.width - 1, Math.max(0, column));
  const rowAt = (row: number) => Math.min(grid.height - 1, Math.max(0, row));
  const cells: { longitude: number; latitude: number }[] = [];
  const weights: number[] = [];
  for (const [dr, wy] of [
    [0, 1 - fy],
    [1, fy],
  ] as const) {
    for (const [dc, wx] of [
      [0, 1 - fx],
      [1, fx],
    ] as const) {
      const [cellLongitude, cellLatitude] = map.cellToLonLat(columnAt(column0 + dc), rowAt(row0 + dr));
      cells.push({ longitude: normalizeLongitude(cellLongitude), latitude: cellLatitude });
      weights.push(wx * wy);
    }
  }
  return { cells, weights };
}

/** Values of the same frame at the four cells, weighted: no data where any
 * cell has none, not yet where any is still to come. */
export function blendValues(values: readonly ProbeValue[], weights: readonly number[]): ProbeValue {
  let sum = 0;
  for (const [index, value] of values.entries()) {
    if (value === undefined) return undefined;
    if (value === null) return null;
    sum += value * weights[index]!;
  }
  return sum;
}

function seriesKey(variableKey: string, frameOffset: number): string {
  return `${variableKey}|${frameOffset}`;
}

/**
 * The codes seen so far at one pinned point, keyed by variable and frame
 * offset. Only codes are kept, never planes: a sampled plane is free to be
 * evicted from the frame cache and recycled into the worker right after.
 *
 * Grids differ per session (resolution tiers, and per-variable crops), so the
 * cell is resolved against the metadata of whichever bundle a plane came
 * from, memoized on that metadata's identity.
 *
 * `variableKey` is an opaque string the caller scopes to the session a plane
 * came from — never a bare numericId, which is file-local and repeats across
 * open bundles (main.ts `probeKey`). One series holds several sessions'
 * samples, and they must not read each other's.
 */
export class ProbeSeries {
  private readonly codes = new Map<string, number>();
  private cellSource: BundleMetadata | null = null;
  private cell: ProbeCell | null = null;

  constructor(
    readonly longitude: number,
    readonly latitude: number,
  ) {}

  /** The cell this point falls in on one bundle's grid, or null when it
   * falls outside that grid. */
  cellFor(metadata: BundleMetadata): ProbeCell | null {
    if (metadata !== this.cellSource) {
      this.cellSource = metadata;
      this.cell = probeCell(metadata, this.longitude, this.latitude);
    }
    return this.cell;
  }

  /** Take a whole series read out of a container or a store: one code per
   * frame, in the axis order `frameOffsets` gives. A series store's codes may
   * be 16-bit, so they are only ever read back through the codebook of the
   * session that read them, the one `variableKey` is scoped to. Returns false
   * when the point is off this bundle's grid or the series does not match the
   * axis. */
  adopt(
    metadata: BundleMetadata,
    variableKey: string,
    frameOffsets: readonly number[],
    codes: ArrayLike<number>,
  ): boolean {
    if (!this.cellFor(metadata) || codes.length !== frameOffsets.length) return false;
    for (const [index, offset] of frameOffsets.entries()) {
      this.codes.set(seriesKey(variableKey, offset), codes[index]!);
    }
    return true;
  }

  /** Record this plane's code at the pinned point. Returns false when the
   * point is off the bundle's grid or the plane is short of the cell. */
  sample(metadata: BundleMetadata, variableKey: string, frameOffset: number, plane: Uint8Array): boolean {
    const cell = this.cellFor(metadata);
    if (!cell || cell.index >= plane.length) return false;
    this.codes.set(seriesKey(variableKey, frameOffset), plane[cell.index]!);
    return true;
  }

  /** The code sampled for one frame, or undefined when that frame has not
   * been decoded since the point was pinned. */
  code(variableKey: string, frameOffset: number): number | undefined {
    return this.codes.get(seriesKey(variableKey, frameOffset));
  }

  /** Drop every sample, keeping the pin — what a new run or a new model
   * needs, since their planes are a different dataset. */
  clear(): void {
    this.codes.clear();
    this.cellSource = null;
    this.cell = null;
  }
}

/** Where the pinned series stands: `filling` while decoded planes fill it
 * in frame by frame, `reading` while one read of the whole axis is on its
 * way, `partial` once that read was given up on, `complete` with every frame
 * in hand. */
export type SeriesState = "filling" | "reading" | "partial" | "complete";

/** The state of a series of `total` frames with `sampled` read. `whole` is
 * whether its session answers the whole axis in one read, `failed` whether
 * that read has used up its retries. */
export function probeSeriesState(sampled: number, total: number, whole: boolean, failed: boolean): SeriesState {
  if (sampled >= total) return "complete";
  if (!whole) return "filling";
  return failed ? "partial" : "reading";
}

/** One frame of a probed series: a physical value, `null` where the codebook
 * says no data, `undefined` where the frame has not been decoded yet. */
export type ProbeValue = number | null | undefined;

/** One of a session's variables together with the key its samples are filed
 * under — the pair every read of a series needs. */
export interface ProbeVariable {
  key: string;
  variable: BundleVariable;
}

/**
 * The series a set of variables reads at the pinned point, over the given
 * frame offsets. A scalar bundle has one variable; a vector bundle has the
 * u/v pair, and its series is the magnitude, so a frame counts only once both
 * components are sampled.
 */
export function probeSeriesValues(
  series: ProbeSeries,
  variables: readonly ProbeVariable[],
  frameOffsets: readonly number[],
): ProbeValue[] {
  // A scalar reads through its identity, which says where a code the
  // codebook decodes is still no reading (the river fields' code 0).
  const identity = variables.length === 1 ? (identifyBundle([variables[0]!.variable])?.identity ?? null) : null;
  return frameOffsets.map((offset) => {
    const values: (number | null)[] = [];
    for (const { key, variable } of variables) {
      const code = series.code(key, offset);
      if (code === undefined) return undefined;
      values.push(identity === null ? decodeValue(variable, code) : readingValue(variable, code, identity));
    }
    if (values.some((value) => value === null)) return null;
    if (values.length === 1) return values[0]!;
    return Math.hypot(...(values as number[]));
  });
}

/** Meteorological wind direction (degrees the wind comes FROM) at one frame,
 * or null when either component is missing at that frame. */
export function probeWindDirection(
  series: ProbeSeries,
  variables: readonly ProbeVariable[],
  frameOffset: number,
): number | null {
  if (variables.length < 2) return null;
  const [u, v] = variables as [ProbeVariable, ProbeVariable];
  const uCode = series.code(u.key, frameOffset);
  const vCode = series.code(v.key, frameOffset);
  if (uCode === undefined || vCode === undefined) return null;
  const uValue = decodeValue(u.variable, uCode);
  const vValue = decodeValue(v.variable, vCode);
  if (uValue === null || vValue === null) return null;
  return wrap((Math.atan2(-uValue, -vValue) * 180) / Math.PI, 360);
}
