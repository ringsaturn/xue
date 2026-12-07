/**
 * The swipe comparison's arithmetic: where the split sits, how the keys
 * move it, and which comparisons are worth opening.
 *
 * The view on screen (A) keeps the left of a vertical split and another
 * run (B) — the same model's other kept cycle, or another model's live
 * run — the right, as a before/after reads. The split is a fraction of the map's width, so a resize
 * keeps it where the viewer left it.
 */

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
