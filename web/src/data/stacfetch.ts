/** How the shell finds a live run: the source's STAC Item
 * (`<source>/item.json`, docs/stac.md), rebuilt into the manifest it stands
 * for, and the live pointer and the manifest it names where the Item cannot
 * be read. A source's Item is published after its pointer and replaced by
 * every publish, so it names the same run; one published before the fields
 * the manifest is rebuilt from (`xue:run` among them) fails the Item schema
 * and is read through the pointer instead. */

import { warnFallback } from "./fallbackwarn";
import { FetchError } from "./fetcherror";
import {
  adoptColumns,
  type Deadline,
  deadlineAfter,
  type ForecastManifest,
  type ForecastModelId,
  fetchLatestPointer,
  fetchPointedManifest,
  fetchRunManifest,
  type LatestPointer,
  type LoadedManifest,
  ManifestRejectedError,
  RUN_LOOKUP_MS,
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
 * Item could not be read is polled through its pointer, which every publish
 * still writes, so an unreadable Item costs one failed request per opened
 * run rather than one per poll; a new run asks the Item first again. */
const routes = new Map<ForecastModelId, LiveRoute>();

/** The route a source's run is polled through. */
export function liveRoute(model: ForecastModelId): LiveRoute {
  return routes.get(model) ?? "item";
}

/** Forget every source's route (tests). */
export function resetLiveRoutes(): void {
  routes.clear();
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

/** The live Item where it names `run`; null where it names another, cannot
 * be read, or does not answer by the deadline, without a request once that
 * passed. */
async function liveItemAt(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
  deadline: Deadline,
): Promise<LoadedManifest | null> {
  if (deadline.passed()) return null;
  try {
    const loaded = await Promise.race([fetchLiveItem(baseUrl, model), deadline.quiet]);
    return loaded?.latest.run === run ? loaded : null;
  } catch {
    return null;
  }
}

/** The run's own Item where it reads; null where it cannot be read, or
 * does not answer by the deadline, without a request once that passed. */
async function runItemAt(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
  deadline: Deadline,
): Promise<LoadedManifest | null> {
  if (deadline.passed()) return null;
  const url = new URL(`${baseUrl}${model}.${run}/item.json`, document.baseURI);
  const read = async () => runFromItem(await fetchStacJson(url), url, baseUrl, model);
  try {
    const loaded = await Promise.race([read(), deadline.quiet]);
    return loaded?.latest.run === run ? loaded : null;
  } catch (error) {
    warnFallback(url.href, error, "the run's manifest");
    return null;
  }
}

/** One cycle of a source, named by its run, from Items: the live Item where
 * it still names the run, else the run's own beside its manifest
 * (`<source>.<run>/item.json`, rewritten in place by a top-up, so read
 * `no-cache`), else the pointer and the manifests (`fetchRunManifest`).
 * The three lookups share one `RUN_LOOKUP_MS` deadline, so a slow root
 * delays a borrowing run no longer than the pointer alone would; past it
 * the manifest is read by its run. */
export async function fetchRunFromItems(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  const deadline = deadlineAfter(RUN_LOOKUP_MS);
  try {
    const found = (await liveItemAt(baseUrl, model, run, deadline)) ?? (await runItemAt(baseUrl, model, run, deadline));
    if (found) return { manifest: found.manifest, manifestUrl: found.manifestUrl };
    return await fetchRunManifest(baseUrl, model, run, deadline);
  } finally {
    deadline.cancel();
  }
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

/** The runs a source's Collection lists in `xue:runs` (docs/stac.md), live
 * first, as run ids (`2026120600`): the cycles the bucket keeps, which the
 * run picker offers. Entries that are not `<source>.<YYYYMMDDHH>` are
 * dropped; a Collection without the field (one published before it) lists
 * nothing. Throws where the Collection cannot be read. */
export async function fetchSourceRuns(baseUrl: string, model: ForecastModelId): Promise<string[]> {
  const collection = await fetchStacJson(new URL(`${baseUrl}${model}/collection.json`, document.baseURI));
  return sourceRuns(collection, model);
}

/** `fetchSourceRuns`'s reading of a Collection already fetched. */
export function sourceRuns(collection: unknown, model: ForecastModelId): string[] {
  const runs = (collection as { "xue:runs"?: unknown } | null)?.["xue:runs"];
  if (!Array.isArray(runs)) return [];
  const prefix = `${model}.`;
  const found: string[] = [];
  for (const entry of runs) {
    if (typeof entry !== "string" || !entry.startsWith(prefix)) continue;
    const run = entry.slice(prefix.length);
    if (/^[0-9]{10}$/.test(run) && !found.includes(run)) found.push(run);
  }
  return found;
}
