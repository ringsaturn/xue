/** Where the site and its data live, for everything that has to name an
 * absolute URL: the canonical and hreflang links, the social card, the
 * sitemap and the discovery files a crawler or an agent reads. Relative
 * paths elsewhere stay relative — a run directory can be served from either
 * origin — so these are the only places the production hostnames appear in
 * the frontend. */

export const SITE_ORIGIN = "https://xue.ringsaturn.me";
export const SITE_NAME = "Xue";
export const REPO_URL = "https://github.com/ringsaturn/xue";
/** The public R2 bucket the deploy build reads runs from (web/.env.deploy);
 * cited by the discovery files so an agent can fetch the same bytes. */
export const DATA_ORIGIN = "https://dataset.ringsaturn.me/xue/";
/** The place search's WebAssembly module (map/placesearch.ts), imported at
 * run time from xiangshan's immutable release directory: the module is not
 * on npm, and its types are vendored in web/src/vendor/xiangshan-search. */
export const PLACE_SEARCH_MODULE = "https://dataset.ringsaturn.me/xiangshan/place-search/v0.1.2/";
/** The place search's names: xiangshan's lite search
 * file, on the same bucket beside xue's data, not under its root. A build's
 * directory is immutable, so new names are a new build number here. */
export const PLACES_FILE =
  "https://dataset.ringsaturn.me/xiangshan/place-search-data/build-202612050559/divisions.xs-search-lite";
/** The public data API (`xue-api-server`), the API console's default. */
export const API_ORIGIN = "https://xue-api.ringsaturn.me";

/** The data root the shell reads pointers, manifests and stores from:
 * `VITE_DATA_BASE_URL` (the bucket, on a deploy build) else the site's own
 * `/data/`, root-absolute: a page sits up to three segments deep
 * (`/ja/showcase/<id>`). */
export function dataBaseUrl(): string {
  return import.meta.env.VITE_DATA_BASE_URL || "/data/";
}
