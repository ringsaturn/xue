/**
 * The swipe comparison's arithmetic: where the split sits, how the keys
 * move it, and which comparisons are worth opening.
 *
 * The view on screen (A) keeps the left of a vertical split and another
 * run (B) — the same model's other kept cycle, or another model's live
 * run — the right, as a before/after reads. The split is a fraction of the map's width, so a resize
 * keeps it where the viewer left it.
 */
import type { Feature, Position } from "geojson";

/** The split's travel: a sliver of either side always stays on screen, so
 * the handle never hides under the edge controls. */
export const SPLIT_MIN = 0.05;
export const SPLIT_MAX = 0.95;
export const SPLIT_DEFAULT = 0.5;

/** One arrow press moves the split this far; with Shift, `SPLIT_BIG_STEP`. */
export const SPLIT_STEP = 0.02;
export const SPLIT_BIG_STEP = 0.1;

/** A fraction held to the split's travel; anything not a number is the
 * default. */
export function clampSplit(fraction: number): number {
  if (!Number.isFinite(fraction)) return SPLIT_DEFAULT;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, fraction));
}

/** Where a key moves the split, or null for a key the handle leaves to the
 * page. */
export function splitAfterKey(fraction: number, key: string, shift: boolean): number | null {
  const step = shift ? SPLIT_BIG_STEP : SPLIT_STEP;
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return clampSplit(fraction - step);
    case "ArrowRight":
    case "ArrowUp":
      return clampSplit(fraction + step);
    case "Home":
      return SPLIT_MIN;
    case "End":
      return SPLIT_MAX;
    default:
      return null;
  }
}

/** The split under a pointer at `clientX`, over a map whose box starts at
 * `left` and is `width` wide. */
export function splitAtPointer(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return SPLIT_DEFAULT;
  return clampSplit((clientX - left) / width);
}

/** Whether B is the view on screen itself, which would compare a run with
 * itself: the same model, on the cycle A shows (B's `run` null naming the
 * live cycle, `liveRun`). */
export function comparesWithItself(
  a: { model: string; run: string | null },
  b: { model: string; run: string | null },
  liveRun: string | null,
): boolean {
  if (a.model !== b.model) return false;
  const aRun = a.run ?? liveRun;
  const bRun = b.run ?? liveRun;
  return aRun !== null && aRun === bRun;
}

/** The fields a radar window publishes that a forecast publishes too, under
 * the same bundle id: the composite reflectivity (MRMS, CMA, CWA beside
 * HRRR and RRFS) and the precipitation rate (MRMS, JMA beside any model). */
export const RADAR_SWIPE_FIELDS: readonly string[] = ["cref", "prate"];

/** What a side of a comparison is read from: whether the dataset is an
 * observation window, a mosaic of other datasets, and the bundles it
 * publishes (a run's manifest, or the registry's core bundles before one is
 * read). */
export interface SwipeSideInfo {
  observation?: boolean;
  mosaic?: boolean;
  bundles: readonly string[];
}

/** Marshall–Palmer, Z = a·R^b with Z in mm⁶/m³ and R in mm/h: the
 * relation a radar's reflectivity and a model's rain rate are set against
 * each other by when the two sides publish only one of the pair. */
export const ZR_A = 200;
export const ZR_B = 1.6;

/** The rain rate (mm/h) a reflectivity (dBZ) stands for. */
export function rainRateFromDbz(dbz: number): number {
  return (10 ** (dbz / 10) / ZR_A) ** (1 / ZR_B);
}

/** The reflectivity (dBZ) a rain rate (mm/h) stands for; -Infinity for no
 * rain. */
export function dbzFromRainRate(rate: number): number {
  return rate > 0 ? 10 * Math.log10(ZR_A * rate ** ZR_B) : Number.NEGATIVE_INFINITY;
}

/** What B opens for A's bundle when B lacks it but publishes the other of
 * the reflectivity/rain-rate pair: that bundle, and how B's values carry
 * into A's units so B can be coloured on A's ramp and read on A's legend.
 * Null when B has A's bundle (or neither), which needs no conversion. */
export function zrCounterpart(
  aBundle: string,
  bHas: (id: string) => boolean,
): { bundle: string; toAUnits: (value: number) => number } | null {
  if (bHas(aBundle)) return null;
  if (aBundle === "cref" && bHas("prate")) return { bundle: "prate", toAUnits: dbzFromRainRate };
  if (aBundle === "prate" && bHas("cref")) return { bundle: "cref", toAUnits: rainRateFromDbz };
  return null;
}

/** Whether a dataset can be a side of a comparison: any forecast, and an
 * observation window publishing a radar field. A mosaic is several datasets
 * already; a satellite, a volume or the aurora shares no field with a
 * forecast. */
export function swipeComparable(info: SwipeSideInfo): boolean {
  if (info.mosaic) return false;
  if (!info.observation) return true;
  return info.bundles.some((id) => RADAR_SWIPE_FIELDS.includes(id));
}

/** A cycle by its hour alone, `18Z`: the short name a phone's tag has room
 * for. */
export function runHourLabel(run: string): string {
  return `${run.slice(8, 10)}Z`;
}

/** A side's name on a phone: a forecast by its model and cycle hour (A's
 * model is the title's, so A's by its hour alone), an observation window
 * by its source alone, since its "run" is only where the window starts. */
export function shortSideLabel(side: "A" | "B", model: string, run: string | null, observation: boolean): string {
  if (observation || run === null) return `${side} · ${model}`;
  return side === "A" ? `A · ${runHourLabel(run)}` : `B · ${model} ${runHourLabel(run)}`;
}

/** How far B's frame and the playhead may be apart and still be the same
 * moment, as for a mosaic member (`mosaic.ts::VALID_TIME_TOLERANCE_MS`). */
export const SWIPE_TOLERANCE_MS = 60 * 1000;

/** How long B's frame at `index` stays up: until B's next frame, and the
 * last one for the step before it (`fallbackMs` on an axis of one frame).
 * A forecast's steps widen along its axis (hourly, then three-hourly), so
 * the hold is each frame's own step, not the axis's shortest: a 3-hourly
 * frame stays up for its three hours under an hourly A. */
function holdOf(validTimes: readonly number[], index: number, fallbackMs: number): number {
  const next = validTimes[index + 1];
  if (next !== undefined) return next - validTimes[index]!;
  const before = validTimes[index - 1];
  return before !== undefined ? validTimes[index]! - before : fallbackMs;
}

/** B's frame for a playhead valid time: the latest one not later than the
 * playhead, held until B's next frame (the last for one step); null before
 * B's axis starts and past its last step. `validTimes` ascend; returns the
 * frame's index on B's axis. */
export function heldFrameIndex(
  validTimes: readonly number[],
  playhead: number,
  fallbackMs: number,
  toleranceMs: number = SWIPE_TOLERANCE_MS,
): number | null {
  let found = -1;
  for (let index = 0; index < validTimes.length; index += 1) {
    if (validTimes[index]! <= playhead + toleranceMs) found = index;
    else break;
  }
  if (found < 0) return null;
  // The tolerance lets a playhead a little early take a frame; it never
  // stretches the hold, which ends where the next step would begin.
  if (playhead - validTimes[found]! >= holdOf(validTimes, found, fallbackMs)) return null;
  return found;
}

/** Where B has a frame on A's timeline: the first and last of A's frames
 * B shows one at (`heldFrameIndex`'s rule), and the same as fractions of
 * the track, `from` to `to`, the slider's own scale (index over the last
 * index). A's frames between them all have one, since B's frames hold
 * until the next. Null when B shows nothing anywhere on A's axis. */
export function overlapOnAxis(
  aValidTimes: readonly number[],
  bValidTimes: readonly number[],
  fallbackMs: number,
): { first: number; last: number; from: number; to: number } | null {
  let first = -1;
  let last = -1;
  for (const [index, time] of aValidTimes.entries()) {
    if (heldFrameIndex(bValidTimes, time, fallbackMs) === null) continue;
    if (first < 0) first = index;
    last = index;
  }
  if (first < 0) return null;
  const span = Math.max(1, aValidTimes.length - 1);
  // A one-frame axis is one point on the track: the whole of it.
  if (aValidTimes.length === 1) return { first, last, from: 0, to: 1 };
  return { first, last, from: first / span, to: last / span };
}

/** The part of each label feature on one side of the split at screen `x`:
 * a line cut into its runs of points on that side (each its own line, to
 * be labelled where it lies), a point kept or dropped. `project` puts a
 * coordinate on the screen. A run is cut at its last point inside, so a
 * value can sit a little short of the split, never across it. */
export function clipFeaturesToSide(
  features: readonly Feature[],
  project: (coordinate: [number, number]) => number,
  x: number,
  keep: "left" | "right",
): Feature[] {
  const inside = (coordinate: Position) => {
    const at = project([coordinate[0]!, coordinate[1]!]);
    return keep === "left" ? at < x : at >= x;
  };
  const kept: Feature[] = [];
  for (const feature of features) {
    const geometry = feature.geometry;
    if (geometry.type === "Point") {
      if (inside(geometry.coordinates)) kept.push(feature);
    } else if (geometry.type === "LineString") {
      let run: Position[] = [];
      const flush = () => {
        if (run.length >= 2) {
          kept.push({ ...feature, geometry: { type: "LineString", coordinates: run } });
        }
        run = [];
      };
      for (const coordinate of geometry.coordinates) {
        if (inside(coordinate)) run.push(coordinate);
        else flush();
      }
      flush();
    }
  }
  return kept;
}
