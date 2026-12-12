/**
 * The polar gap of a global grid: the strip between its outermost row and
 * the pole itself. A grid whose rows stop short of ±90° (a Gaussian grid's
 * first root, a cell-centred regular grid's half step) leaves a small disk
 * at each pole that the texture does not reach. The field fills it by
 * running each column from the outermost row's value toward one value at
 * the pole, so the disk closes without a seam and without sampling past
 * the texture.
 *
 * The pole value is the outermost row's mean. A wind is not: its u and v
 * are east and north of each column's own meridian, and at the pole those
 * axes turn once around, so a uniform flow across the pole reads as u and v
 * of every sign along the ring. The ring is rotated into one tangent plane
 * at the pole first, averaged there, and the shader turns that vector back
 * into east and north at the fragment's own longitude.
 */

import type { GridForm } from "../data/gridmap";
import type { CoverageBox } from "./tiles";

/** How close to the pole the outermost row must sit to count as a ring
 * around it, in cells: a cell-centred grid's half step, a Gaussian grid's
 * first root, with room to spare; a regional grid that ends at 60°N is not
 * a ring. */
const RING_CELLS = 2;

/** Which ends of a grid are rings around a pole, and where the pole sits in
 * the texture's v (0 at the first row's outer edge, 1 at the last row's).
 * Rows may run either way: `step[1]` is negative when the first row is the
 * northernmost. */
export interface PolarRings {
  /** The row index at the north and south ends, or -1 when that end is
   * not a ring around its pole. */
  northRow: number;
  southRow: number;
  /** The v of each pole; outside [0, 1], on the side of its row, wherever
   * that end has a gap. */
  northV: number;
  southV: number;
}

export const NO_POLAR_RINGS: PolarRings = { northRow: -1, southRow: -1, northV: 0, southV: 1 };

export function polarRings(form: GridForm, width: number, height: number, wraps: boolean): PolarRings {
  // Only a regular grid whose columns go all the way round has a ring.
  if (!wraps || form.cone[0] !== 0 || height < 2 || width < 3) return NO_POLAR_RINGS;
  const [, firstLatitude] = form.first;
  const step = form.step[1];
  if (step === 0) return NO_POLAR_RINGS;
  const lastLatitude = firstLatitude + (height - 1) * step;
  const vOf = (latitude: number) => ((latitude - firstLatitude) / step + 0.5) / height;
  const reach = RING_CELLS * Math.abs(step);
  const northFirst = step < 0;
  const northLatitude = northFirst ? firstLatitude : lastLatitude;
  const southLatitude = northFirst ? lastLatitude : firstLatitude;
  const northV = vOf(90);
  const southV = vOf(-90);
  // A pole inside [0, 1] is a row of the grid (a 0.25° grid's ±90°) or
  // within its outer half cell, which the texture's clamp already covers:
  // there is no gap to fill.
  const gap = (v: number) => v < 0 || v > 1;
  return {
    northRow: gap(northV) && 90 - northLatitude <= reach ? (northFirst ? 0 : height - 1) : -1,
    southRow: gap(southV) && southLatitude + 90 <= reach ? (northFirst ? height - 1 : 0) : -1,
    northV,
    southV,
  };
}

/** Whether the decoded part of a plane holds the whole of row `row`: a
 * partial decode leaves stale bytes in the columns it skipped, and a mean
 * over them would be another frame's. */
export function ringCovered(coverage: CoverageBox, row: number, height: number): boolean {
  if (row < 0) return false;
  const wholeWidth = coverage.uStart <= 0 && coverage.uEnd >= 1;
  const v = (row + 0.5) / height;
  return wholeWidth && v >= coverage.vStart && v <= coverage.vEnd;
}

/** The code at the pole from one row of a scalar plane, or null when the
 * row has no data. A class field takes the commonest class, since the mean
 * of two classes is a third; `floorNoData` leaves code 0 out. */
export function scalarPole(
  plane: Uint8Array,
  width: number,
  row: number,
  options: { classes: boolean; floorNoData: boolean },
): number | null {
  const start = row * width;
  if (options.classes) {
    const counts = new Uint32Array(256);
    for (let column = 0; column < width; column += 1) counts[plane[start + column]!]! += 1;
    let best = -1;
    for (let code = options.floorNoData ? 1 : 0; code < 256; code += 1) {
      if (counts[code]! > 0 && (best < 0 || counts[code]! > counts[best]!)) best = code;
    }
    return best < 0 ? null : best;
  }
  let sum = 0;
  let count = 0;
  for (let column = 0; column < width; column += 1) {
    const code = plane[start + column]!;
    if (options.floorNoData && code === 0) continue;
    sum += code;
    count += 1;
  }
  return count === 0 ? null : sum / count;
}

/** East and north at longitude `lambda` (radians), in the tangent plane at
 * a pole: x toward 0°, y toward 90°E. North points at the north pole and
 * away from the south one. */
export function poleBasis(lambda: number, north: boolean): { east: [number, number]; northward: [number, number] } {
  const c = Math.cos(lambda);
  const s = Math.sin(lambda);
  return { east: [-s, c], northward: north ? [-c, -s] : [c, s] };
}

/** The mean wind of one row of an interleaved (u, v) plane, as a vector in
 * the pole's tangent plane (`poleBasis`), or null when every cell of the
 * row is no data. */
export function vectorPole(
  plane: Uint8Array,
  width: number,
  row: number,
  field: {
    offset: readonly [number, number];
    scale: readonly [number, number];
    nodataCode: number;
  },
  firstLongitude: number,
  longitudeStep: number,
  north: boolean,
): [number, number] | null {
  let x = 0;
  let y = 0;
  let count = 0;
  for (let column = 0; column < width; column += 1) {
    const at = (row * width + column) * 2;
    const uCode = plane[at]!;
    const vCode = plane[at + 1]!;
    if (uCode === field.nodataCode || vCode === field.nodataCode) continue;
    const u = field.offset[0] + uCode * field.scale[0];
    const v = field.offset[1] + vCode * field.scale[1];
    const { east, northward } = poleBasis(((firstLongitude + column * longitudeStep) * Math.PI) / 180, north);
    x += u * east[0] + v * northward[0];
    y += u * east[1] + v * northward[1];
    count += 1;
  }
  return count === 0 ? null : [x / count, y / count];
}

/** What the shader needs about the two poles for one plane: each pole's
 * code (0..1, as the texture reads) or wind, null where that end is not a
 * ring, not decoded, or holds no data. */
export interface PlanePoles {
  north: number | [number, number] | null;
  south: number | [number, number] | null;
}

export function planePoles(
  plane: Uint8Array,
  rings: PolarRings,
  width: number,
  height: number,
  coverage: CoverageBox,
  form: GridForm,
  mode:
    | { kind: "scalar"; classes: boolean; floorNoData: boolean }
    | {
        kind: "vector";
        field: { offset: readonly [number, number]; scale: readonly [number, number]; nodataCode: number };
      },
): PlanePoles {
  const end = (row: number, north: boolean): PlanePoles["north"] => {
    if (!ringCovered(coverage, row, height)) return null;
    if (mode.kind === "vector") {
      return vectorPole(plane, width, row, mode.field, form.first[0], form.step[0], north);
    }
    const code = scalarPole(plane, width, row, mode);
    return code === null ? null : code / 255;
  };
  return { north: end(rings.northRow, true), south: end(rings.southRow, false) };
}
