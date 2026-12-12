/**
 * The showcase case behind the warming page (`/warming`), and its place on
 * the showcase list.
 *
 * The case is an ordinary one in the catalog and opens in the viewer at its
 * own address. On the list it is shown once, as the card pinned after the
 * storm archive's, which opens the warming page; it is not among the cases'
 * own cards. The id is written here and nowhere else.
 */

/** The case's id in the showcase catalog. */
export const CLIMATE_CASE_ID = "global-warming-1979-2025";

/** The bundle of the case the page draws: the annual mean 2 m temperature
 * anomaly. */
export const ANOMALY_BUNDLE = "tmpa2m";

/** A catalog's cases as the showcase list shows them: whether the pinned
 * card stands (the catalog lists the case, so the page it opens has data
 * to read) and the cases that get a card of their own, the record left out. */
export function splitClimateCase<T extends { id: string }>(cases: readonly T[]): { pinned: boolean; ordinary: T[] } {
  return {
    pinned: cases.some((item) => item.id === CLIMATE_CASE_ID),
    ordinary: cases.filter((item) => item.id !== CLIMATE_CASE_ID),
  };
}

/** The first and last year of a case whose frames are years (a catalog row
 * with `timeline: "yearly"`), or null for every other case. Such a case's
 * axis is nominal, an hour a year from `runTime`: frame `i` is the UTC year
 * of `runTime` plus `i`, so its hours count the years after the first. A
 * card and a page print this span where another case's run and hours go. */
export function yearlySpan(row: {
  timeline?: string;
  runTime: string;
  forecastHours: number;
}): readonly [number, number] | null {
  if (row.timeline !== "yearly") return null;
  const first = new Date(row.runTime).getUTCFullYear();
  return Number.isFinite(first) ? [first, first + row.forecastHours] : null;
}

/** A span of years as text: `1979–2025`. */
export function formatYears([from, to]: readonly [number, number]): string {
  return `${from}–${to}`;
}
