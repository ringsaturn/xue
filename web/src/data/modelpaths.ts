/** Which dataset a viewer URL names.
 *
 * The live viewer's dataset is the first path segment after the language
 * prefix (`sitepaths.ts`) — `/hrrr?type=wind`, `/ja/himawari` — with `/`
 * (`/ja/`) the home on the default model.
 *
 * Nothing here imports the manifest at run time: `i18n.ts` reads this
 * module, and the manifest reads `i18n.ts`. */

import type { ForecastModelId } from "./models";

/** The datasets in the model switch's order: the twelve live forecasts, the
 * twelve rolling observation windows (MRMS and its 3D volume, the JMA
 * and HKO nowcasts, the CWA and CMA mosaics, the four geostationary imagers and Himawari's
 * Japan box, and the SWPC aurora probability) and the geostationary
 * mosaic, a view over the imagers with no feed of its own. The switch
 * offers the ones index.html has a button for. A dataset with no pointer
 * that is not a mosaic (the WOOF nest, the two EFAS runs) is absent: it is
 * reached through its showcase cases alone. Each one here but `NO_PAGE_MODEL_IDS` has a
 * path of its own (`/<id>`) on a build that serves it. */
export const FORECAST_MODEL_IDS: readonly ForecastModelId[] = [
  "gfs",
  "sflux",
  "ecmwf",
  "ifs",
  "aifs",
  "ifshres",
  "cfs",
  "hrrr",
  "rrfs",
  "woofnam",
  "iconeu",
  "arpege",
  "gsm",
  "cmageps",
  "gefsaero",
  "cmadust",
  "silam",
  "mrms",
  "mrms3d",
  "jma",
  "hkonowcast",
  "cwa",
  "cma",
  "himawari",
  "himawarijp",
  "goeseast",
  "goeswest",
  "meteosat",
  "aurora",
  "geo",
  "gibs",
];

/** The datasets reached only through their showcase cases: no live
 * pointer and no page. A `?model=` naming one beside `?case=` reads as the
 * case, not as a bad model. */
const CASE_ONLY_MODEL_IDS: readonly ForecastModelId[] = ["woof", "efas", "efaswb", "era5", "cams"];

const KNOWN_MODEL_IDS: ReadonlySet<string> = new Set([...FORECAST_MODEL_IDS, ...CASE_ONLY_MODEL_IDS]);

/** The dataset a `?model=` value names (its canonical id, case-insensitive),
 * or null for one no dataset owns. */
export function modelFromParam(value: string): ForecastModelId | null {
  const key = value.trim().toLowerCase();
  return KNOWN_MODEL_IDS.has(key) ? (key as ForecastModelId) : null;
}

/** Live datasets with no page of their own, reached as `/?model=<id>` on
 * the home and through their cases. */
export const NO_PAGE_MODEL_IDS: ReadonlySet<ForecastModelId> = new Set<ForecastModelId>([
  // MRMS 3D: its live publishing is paused, so a page would index an empty view.
  "mrms3d",
]);

/** True when a live dataset is written at a path of its own (`/<id>`). */
export function hasModelPage(model: ForecastModelId): boolean {
  return !NO_PAGE_MODEL_IDS.has(model);
}

/** The dataset a path within a language (`splitLocalePath`'s `path`)
 * names, or null when it names none of `pathIds`: the one segment Pages
 * serves a dataset's page at, its canonical id. Any other path answers
 * with the 404 page and never reaches the shell. */
export function modelFromPathname(pathname: string, pathIds: ReadonlySet<string>): ForecastModelId | null {
  const segment = /^\/([a-z0-9]+)$/.exec(pathname)?.[1];
  return segment !== undefined && pathIds.has(segment) ? (segment as ForecastModelId) : null;
}

/** The path a live view of `model` is written at. */
export function modelPathname(model: ForecastModelId): string {
  return `/${model}`;
}
