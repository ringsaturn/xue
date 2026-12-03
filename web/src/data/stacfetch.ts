/** How the shell finds a live run: the source's STAC Item
 * (`<source>/item.json`, docs/stac.md), rebuilt into the manifest it stands
 * for, and the live pointer and the manifest it names where the Item cannot
 * be read. A source's Item is published after its pointer and replaced by
 * every publish, so it names the same run; one published before the fields
 * the manifest is rebuilt from (`xue:run` among them) fails the Item schema
 * and is read through the pointer instead. */

import { FetchError } from "./fetcherror";
import {
  adoptColumns,
  type ForecastManifest,
  type ForecastModelId,
  fetchLatestPointer,
  fetchPointedManifest,
  fetchRunManifest,
  type LatestPointer,
  type LoadedManifest,
  ManifestRejectedError,
  validateLatestPointer,
} from "./manifest";
import { manifestFromItem } from "./stacitem";

/** Which document a live run was read through. */
export type LiveRoute = "item" | "pointer";

/** A live run, with the route it was read through. */
export interface LiveRun extends LoadedManifest {
  route: LiveRoute;
}

/** The route each source's live run was last read through. A source whose
 * Item could not be read is polled through its pointer, as before Items
 * existed, until a new run is opened, which asks the Item first again. */
const routes = new Map<ForecastModelId, LiveRoute>();

/** The route a source's run is polled through. */
export function liveRoute(model: ForecastModelId): LiveRoute {
  return routes.get(model) ?? "item";
}

/** Forget every source's route (tests). */
export function resetLiveRoutes(): void {
  routes.clear();
}

/** The documents a fallback has been reported for this page load. */
const warned = new Set<string>();

/** Report once per page load that `document` could not be read and
 * `instead` is read in its place: a fallback is otherwise invisible, and a
 * poll would repeat the same line every minute. */
export function warnFallback(document: string, error: unknown, instead: string): void {
  if (warned.has(document)) return;
  warned.add(document);
  const reason = error instanceof Error ? error.message : String(error);
  console.warn(`xue: cannot read ${document} (${reason}); reading ${instead} instead`);
}

/** Forget which fallbacks were reported (tests). */
export function resetFallbackWarnings(): void {
  warned.clear();
}

/** `<source>/item.json`: a source's catalog directory is its id, gfs's too
 * (whose pointer is the bare `latest.json`). */
export function liveItemUrl(baseUrl: string, model: ForecastModelId): URL {
  return new URL(`${baseUrl}${model}/item.json`, document.baseURI);
}

/** A mutable STAC document, parsed. Throws on any answer but a 2xx JSON
 * body, a static host's HTML answer for a missing path included. */
export async function fetchStacJson(url: URL): Promise<unknown> {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok)
    throw new FetchError("item", url.href, response.status, `stac item request failed: ${response.status}`);
  return response.json();
}

/** `target` as a path under `baseUrl`'s directory, or null where it is not
 * under it. */
function pathUnder(target: URL, baseUrl: string): string | null {
  const base = new URL(baseUrl, document.baseURI);
  if (target.origin !== base.origin || !target.pathname.startsWith(base.pathname)) return null;
  return target.pathname.slice(base.pathname.length);
}

/** A run read from the Item at `itemUrl`, with the pointer the Item stands
 * for: the shape a pointer and its manifest give, so a caller holds either
 * the same way. Throws where the Item is not one this shell reads. */
export function runFromItem(item: unknown, itemUrl: URL, baseUrl: string, model: ForecastModelId): LoadedManifest {
  const rebuilt = manifestFromItem(item, itemUrl.href, { model });
  const manifestUrl = new URL(rebuilt.manifestUrl);
  const manifestPath = pathUnder(manifestUrl, baseUrl);
  if (manifestPath === null) throw new Error("stac item: manifest is outside the data root");
  const latest = validateLatestPointer(
    {
      schemaVersion: 1,
      model: rebuilt.manifest.model,
      product: rebuilt.manifest.product,
      run: rebuilt.run,
      runTime: rebuilt.manifest.runTime,
      manifestPath,
      manifestCrc32: rebuilt.manifestCrc32,
    },
    model,
  );
  return { manifest: rebuilt.manifest, latest, manifestUrl: rebuilt.manifestUrl };
}

/** A source's live run from its Item alone. */
export async function fetchLiveItem(baseUrl: string, model: ForecastModelId): Promise<LoadedManifest> {
  const url = liveItemUrl(baseUrl, model);
  return runFromItem(await fetchStacJson(url), url, baseUrl, model);
}

/** A source's live run: its Item, else its pointer and manifest. Every
 * failure of the Item (missing, refused by the schema, published before the
 * fields the manifest is rebuilt from) falls back, but one in a schema newer
 * than this shell reads, which throws `ManifestRejectedError` as a refused
 * manifest does; a failure of the pointer path is the caller's. */
export async function fetchLiveRun(baseUrl: string, model: ForecastModelId): Promise<LiveRun> {
  try {
    const run = await fetchLiveItem(baseUrl, model);
    routes.set(model, "item");
    return { ...run, route: "item" };
  } catch (error) {
    if (error instanceof ManifestRejectedError) throw error;
    warnFallback(liveItemUrl(baseUrl, model).href, error, "the pointer and the manifest");
    routes.set(model, "pointer");
    const pointer = await fetchLatestPointer(baseUrl, model);
    return { ...(await fetchPointedManifest(baseUrl, model, pointer)), route: "pointer" };
  }
}

/** What a poll of a live source answers: the pointer (read, or stood for by
 * the Item) and, on the Item route, the run itself, which the Item carries
 * whole. */
export interface LiveHead {
  latest: LatestPointer;
  loaded: LoadedManifest | null;
  route: LiveRoute;
}

/** Poll a source through the route its run was read through. An Item that
 * stops reading moves the source onto its pointer for this poll and the
 * next; one in a newer schema throws `ManifestRejectedError`. */
export async function pollLiveRun(baseUrl: string, model: ForecastModelId): Promise<LiveHead> {
  if (liveRoute(model) === "item") {
    try {
      const loaded = await fetchLiveItem(baseUrl, model);
      return { latest: loaded.latest, loaded, route: "item" };
    } catch (error) {
      if (error instanceof ManifestRejectedError) throw error;
      warnFallback(liveItemUrl(baseUrl, model).href, error, "the pointer");
      routes.set(model, "pointer");
    }
  }
  return { latest: await fetchLatestPointer(baseUrl, model), loaded: null, route: "pointer" };
}

/** The run a poll names: the one the Item carried, else the manifest the
 * pointer names. */
export async function headManifest(baseUrl: string, model: ForecastModelId, head: LiveHead): Promise<LoadedManifest> {
  return head.loaded ?? fetchPointedManifest(baseUrl, model, head.latest);
}

/** How long the live Item is waited for before a run is read by its own. */
const RUN_ITEM_MS = 3000;

/** The live Item where it names `run`; null where it names another, cannot
 * be read, or does not answer. */
async function liveItemAt(baseUrl: string, model: ForecastModelId, run: string): Promise<LoadedManifest | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RUN_ITEM_MS);
  });
  try {
    const loaded = await Promise.race([fetchLiveItem(baseUrl, model), quiet]);
    return loaded?.latest.run === run ? loaded : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One cycle of a source, named by its run, from Items: the live Item where
 * it still names the run, else the run's own beside its manifest
 * (`<source>.<run>/item.json`, rewritten in place by a top-up, so read
 * `no-cache`), else the pointer and the manifests (`fetchRunManifest`). */
export async function fetchRunFromItems(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  const live = await liveItemAt(baseUrl, model, run);
  if (live) return { manifest: live.manifest, manifestUrl: live.manifestUrl };
  const url = new URL(`${baseUrl}${model}.${run}/item.json`, document.baseURI);
  try {
    const loaded = runFromItem(await fetchStacJson(url), url, baseUrl, model);
    if (loaded.latest.run === run) return { manifest: loaded.manifest, manifestUrl: loaded.manifestUrl };
  } catch (error) {
    warnFallback(url.href, error, "the run's manifest");
  }
  return fetchRunManifest(baseUrl, model, run);
}

/** A manifest with each poster's metadata parsed: a rebuilt manifest's
 * `metadataJson` is this shell's serialization of the Item's object, a
 * fetched one's the writer's bytes, and the two are one run's alike. */
function parsedPosters(manifest: ForecastManifest): ForecastManifest {
  return {
    ...manifest,
    bundles: manifest.bundles.map((bundle) =>
      bundle.poster
        ? { ...bundle, poster: { ...bundle.poster, metadataJson: JSON.parse(bundle.poster.metadataJson) } }
        : bundle,
    ),
  };
}

/** `adoptColumns`, comparing the posters' metadata by value, so a run read
 * through its pointer and published again under the same path is taken up
 * from its Item, and the other way round. */
export function adoptColumnsAcross(current: ForecastManifest, next: ForecastManifest): ForecastManifest | null {
  if (adoptColumns(parsedPosters(current), parsedPosters(next)) === null) return null;
  const { columns: _, ...rest } = current;
  return next.columns === undefined ? rest : { ...rest, columns: next.columns };
}
