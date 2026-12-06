// The live poll: every few minutes (more often for an observation window)
// the dataset's Item (or its pointer, where the run was read through it,
// `stacfetch.ts`) is read again, and a new manifest either
// re-opens the view onto the new run, keeping the playhead's time where
// the axis allows, or — when only the column store moved — is adopted in
// place. A mosaic polls its members (`mosaicview.ts`).
import {
  type ForecastModelId,
  isObservationModel,
  type LoadedManifest,
  ManifestRejectedError,
  pointedManifestUrl,
  sameColumns,
} from "../data/manifest";
import { adoptColumnsAcross, headManifest, type LiveHead, pollLiveRun } from "../data/stacfetch";
import { dataBaseUrl } from "../site/site";
import { type RunLifetime, Superseded } from "../ui/scope";
import type { EmbedHub } from "./embed";
import type { PageState } from "./pagestate";

/** What this reads off the page, at call time. */
export interface RunPollDeps {
  readonly checkMosaicForNewRuns: () => Promise<void>;
  /** The poll of a pinned run (`runpicker.ts`): it stays on screen while
   * the bucket keeps it, and gives way to the live run when it does not. */
  readonly checkPinnedRun: () => Promise<void>;
  readonly crossSection: { runOpened(): void };
  readonly embedHub: Pick<EmbedHub, "emitSource"> | null;
  readonly ensureProbeSessions: () => void;
  readonly frameCount: () => number;
  readonly frameValidTime: (index: number) => number;
  readonly initialize: (options?: { frame?: boolean }) => Promise<void>;
  readonly page: Readonly<
    Pick<
      PageState,
      | "activeCase"
      | "activeFrameIndex"
      | "currentRun"
      | "metadata"
      | "mosaic"
      | "playing"
      | "requestedRun"
      | "selectedModelId"
      | "switching"
    >
  > &
    Pick<PageState, "currentManifestCrc" | "manifest" | "manifestUrl" | "resume">;
  /** The run lifetime (`scope.ts`): a republish is taken up only into the
   * run it was read for. */
  readonly runs: Pick<RunLifetime, "current">;
  readonly sessionRegistry: { readonly columns: { end(): void } };
  readonly showingObservations: () => boolean;
  readonly slider: HTMLInputElement;
}

/** How often the live run is re-checked: a forecast cycle lands every hour
 * at most, an observation window is rebuilt every five minutes, and the
 * Item (or the pointer) is a no-cache object an unchanged answer
 * revalidates, so the
 * observation feed is polled more often than the forecasts (the storm
 * product keeps the forecasts' cadence). */
export const LATEST_POLL_MS = 5 * 60_000;

export const OBSERVATION_POLL_MS = 2 * 60_000;

export function createRunPoll(deps: RunPollDeps) {
  function latestPollMs(): number {
    return isObservationModel(deps.page.selectedModelId) ? OBSERVATION_POLL_MS : LATEST_POLL_MS;
  }

  /** Take up the run on screen's manifest published again under the same path,
   * where nothing in it moved but the column store, which is cut and named after
   * the run is live: no session is closed and no frame moves, and a pin reads
   * the store from here on. False when the run is to be opened again. A manifest
   * this build refuses is left to that open, which knows what to do with it. */
  async function adoptRepublishedManifest(model: ForecastModelId, head: LiveHead): Promise<boolean> {
    const { latest } = head;
    const run = deps.runs.current();
    const crc = deps.page.currentManifestCrc;
    const path = deps.page.manifestUrl?.split("?")[0];
    if (latest.run !== deps.page.currentRun || pointedManifestUrl(dataBaseUrl(), latest).href !== path) return false;
    let loaded: LoadedManifest;
    try {
      loaded = await run.guard(headManifest(dataBaseUrl(), model, head));
    } catch (error) {
      // The page moved on meanwhile, by an open: the next poll asks again.
      if (error instanceof Superseded) return true;
      if (error instanceof ManifestRejectedError) return !run.live;
      throw error;
    }
    // Or by another poll's answer, or it is between two fields.
    if (model !== deps.page.selectedModelId || deps.page.currentManifestCrc !== crc || deps.page.switching) return true;
    const adopted = deps.page.manifest && adoptColumnsAcross(deps.page.manifest, loaded.manifest);
    if (!deps.page.manifest || !adopted) return false;
    const moved = !sameColumns(deps.page.manifest, adopted);
    deps.page.manifest = adopted;
    deps.page.manifestUrl = loaded.manifestUrl;
    deps.page.currentManifestCrc = latest.manifestCrc32;
    deps.embedHub?.emitSource();
    if (moved) {
      deps.sessionRegistry.columns.end();
      deps.ensureProbeSessions();
      deps.crossSection.runOpened();
    }
    return true;
  }

  /** Poll the live run; a changed manifest re-initializes onto the new
   * run ("排播型电视直播" — the client tunes itself to the newest broadcast),
   * unless only its column store moved.
   * The manifest's crc is what says "new": a forecast's changes with its run
   * id, an observation window's every few minutes under the same id. */
  async function checkForNewRun(): Promise<void> {
    // A case is a fixed historical run; there is no newer one to move to.
    if (
      deps.page.activeCase ||
      !deps.page.currentRun ||
      deps.page.currentManifestCrc === null ||
      document.hidden ||
      deps.page.switching
    )
      return;
    if (deps.page.mosaic) {
      try {
        await deps.checkMosaicForNewRuns();
      } catch {
        // Transient poll failures never disturb the running app.
      }
      return;
    }
    // A pinned cycle does not follow the live run (its viewer chose it).
    if (deps.page.requestedRun !== null) {
      try {
        await deps.checkPinnedRun();
      } catch {
        // As below: a failed poll leaves the page as it is.
      }
      return;
    }
    try {
      const model = deps.page.selectedModelId;
      const head = await pollLiveRun(dataBaseUrl(), model);
      const { latest } = head;
      if (model !== deps.page.selectedModelId || deps.page.activeCase || deps.page.currentManifestCrc === null) return;
      if (latest.manifestCrc32 === deps.page.currentManifestCrc) return;
      if (await adoptRepublishedManifest(model, head)) return;
      // A rolling window moves under the viewer: the playhead keeps its
      // place by observation time, and one left at the newest frame follows
      // the window's end — the live default. The same run topped up with a
      // bundle keeps its place too (the axis is the same). A new forecast
      // cycle opens at its analysis as it always has.
      if ((deps.showingObservations() || latest.run === deps.page.currentRun) && deps.page.metadata) {
        const index = deps.page.activeFrameIndex ?? Number(deps.slider.value);
        deps.page.resume = {
          validTime: deps.frameValidTime(index),
          atEnd: index >= deps.frameCount() - 1,
          playing: deps.page.playing,
        };
      }
      void deps.initialize();
    } catch (error) {
      // An Item for a newer shell: the open refuses it too and reloads the
      // tab, once per manifest, as for a refused manifest.
      if (
        error instanceof ManifestRejectedError &&
        error.manifestCrc32 !== deps.page.currentManifestCrc &&
        !deps.page.activeCase
      ) {
        void deps.initialize();
      }
      // Transient poll failures never disturb the running app.
    }
  }

  /** The live poll, rescheduled after each check so the interval follows
   * the dataset on screen. */
  function schedulePointerPoll(): void {
    window.setTimeout(() => {
      void checkForNewRun().finally(schedulePointerPoll);
    }, latestPollMs());
  }

  return {
    checkForNewRun,
    schedulePointerPoll,
  };
}
