// The primary session's lifecycle: opening a run (`initialize`), switching
// the field it shows (`activateVariable`), and weighing its resolution tier
// again once the camera rests (`retierPrimary`). Each of them may be
// overtaken by a newer open, so each takes its run's scope (`scope.ts`)
// before its first await and drops its result once that scope has ended; a
// field switch has a scope of its own inside the run's, so only the switch
// that holds the lock releases it.
// What an open resets, how a run is found, what committing a session
// means and what follows it are the page's (`main.ts`), passed in.
import {
  type ForecastBundleId,
  type ForecastManifest,
  ManifestRejectedError,
  type VariantDescriptor,
} from "../data/manifest";
import { t } from "../ui/i18n/i18n";
import type { createLoadStatus } from "./loadstatus";
import type { PageState } from "./pagestate";
import { createInnerLifetime, type RunEnd, type RunLifetime, type Scope } from "./scope";
import type { VariableSession } from "./session";
import { type SessionRegistry, StoreRejectedError } from "./sessions";

type BundleDescriptor = ForecastManifest["bundles"][number];

/** What this reads off the page, at call time. Built before most of what it
 * calls exists, so `main.ts` passes the later parts as arrows. */
export interface PrimarySwitchDeps {
  /** The run and the primary session. This writes the lifecycle flags
   * (`ready`, `switching`), takes `resume`, sets `selectedVariableId` on a
   * switch and bumps `generation` before placing the playhead. */
  readonly page: Pick<
    PageState,
    | "resume"
    | "ready"
    | "switching"
    | "playing"
    | "manifest"
    | "currentManifestCrc"
    | "layersAdded"
    | "activeSession"
    | "activeCase"
    | "selectedVariableId"
    | "generation"
  >;
  readonly sessionRegistry: Pick<SessionRegistry, "load" | "loading" | "resident" | "drawable">;
  readonly loadStatus: Pick<
    ReturnType<typeof createLoadStatus>,
    "showError" | "hideError" | "markLoading" | "markReady" | "setVariableButtonsDisabled" | "setTransportEnabled"
  >;
  /** The time a link opens on (`?time=`), taken by the first run that opens. */
  readonly linkedTime: number | null;
  /** The cells the data card starts an open with, before the run says how many. */
  readonly initialFrameCount: number;
  /** The run lifetime: an open begins a run and ends the one before it,
   * which runs everything that run leaves behind (`hold` keeps the map's
   * picture through the open). */
  readonly runs: Pick<RunLifetime, "begin" | "current">;
  /** The page says a run is on its way: the model line, the run stamp, the
   * imagery tiles it keeps or drops. */
  readonly runOpening: () => void;
  /** The imagery dataset has no run: its day axis is opened instead. */
  readonly imageryMode: () => boolean;
  readonly openImagery: () => void;
  /** Find the run (a case, a mosaic or the live pointer), settle the
   * composition and the rail on it, and say which bundle is primary
   * (`page.selectedVariableId`); rejects with `Superseded` when a newer
   * open overtook it. */
  readonly openRun: (run: Scope<RunEnd>, frame: boolean) => Promise<ForecastManifest>;
  /** Paint a bundle's poster while it opens (never awaited). */
  readonly showPoster: (variableId: ForecastBundleId, sequence: number) => Promise<void>;
  /** The slot layers, on the map before the first session commits. */
  readonly ensureLayers: () => void;
  /** Put a session on screen as the primary (`applyVariable`). */
  readonly commit: (session: VariableSession) => void;
  /** What follows a committed run: the cross-section, the linked point. */
  readonly afterOpen: () => void;
  /** The cross-section learns the open failed. */
  readonly runFailed: () => void;
  readonly disposeSession: (session: VariableSession) => void;
  /** The rung the view wants for the primary now (`settleBundleVariant`
   * over the view's budget). */
  readonly wantedTier: (session: VariableSession, descriptor: BundleDescriptor) => VariantDescriptor | null;
  /** The primary axis (`frameaxis.ts`). */
  readonly frameCount: () => number;
  readonly nearestFrameIndexForValidTime: (validTime: number) => number;
  readonly isStaticAxis: () => boolean;
  /** Put a frame on screen (`frameselection.ts`). */
  readonly selectFrame: (index: number) => void;
  readonly syncUrl: () => void;
  readonly setLoopExportEnabled: (enabled: boolean) => void;
  readonly stopPlayback: () => void;
  readonly startPlayback: () => void;
  readonly reducedMotion: () => boolean;
  /** The viewer asked for a field, so it is no longer the dataset's default. */
  readonly markChosen: () => void;
  /** The tab's session storage, read inside a try: reading it can throw. */
  readonly storage: () => Pick<Storage, "getItem" | "setItem">;
  readonly reload: () => void;
}

/** How long the camera must rest before the primary's tier is weighed again. */
const RETIER_SETTLE_MS = 400;

/** The session storage key naming the manifest the tab last reloaded for. */
const RELOADED_FOR_KEY = "xue-reloaded-for-manifest";

export function sameTier(a: VariantDescriptor | null, b: VariantDescriptor | null): boolean {
  return (a?.width ?? null) === (b?.width ?? null);
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function createPrimarySwitch(deps: PrimarySwitchDeps) {
  const { page, runs, sessionRegistry, loadStatus } = deps;
  /** Field switches, each live while it is the newest and its run is. */
  const switches = createInnerLifetime(() => runs.current());

  /** The link's time, held until the first run that opens is not a case's. */
  let linkedTime = deps.linkedTime;
  let retierTimer: ReturnType<typeof setTimeout> | null = null;
  let retiering = false;
  let retierAgain = false;

  /** Weigh the primary's tier again once the camera has rested. */
  function scheduleRetier(): void {
    if (retierTimer !== null) clearTimeout(retierTimer);
    retierTimer = setTimeout(() => {
      retierTimer = null;
      void retierPrimary();
    }, RETIER_SETTLE_MS);
  }

  async function retierPrimary(): Promise<void> {
    const session = page.activeSession;
    if (!session || !page.manifest || !page.ready || page.switching) return;
    if (retiering) {
      retierAgain = true;
      return;
    }
    if (sessionRegistry.loading(session.id)) return;
    const descriptor = page.manifest.bundles.find((bundle) => bundle.variable === session.id);
    if (!descriptor?.variants?.length) return;
    const wanted = deps.wantedTier(session, descriptor);
    if (sameTier(wanted, session.variant)) return;
    retiering = true;
    const run = runs.current();
    try {
      const replacement = await run.guard(
        sessionRegistry.load(session.id, run.sequence, "primary", null, {
          replace: true,
          tier: wanted,
        }),
      );
      // Whatever the view did meanwhile, the replacement now stands under
      // the bundle id, and the session it replaced is nowhere else.
      if (sessionRegistry.resident(session.id) === replacement) deps.disposeSession(session);
      if (page.activeSession !== session) return;
      const wasPlaying = page.playing;
      deps.stopPlayback();
      deps.commit(replacement);
      if (wasPlaying && !deps.reducedMotion()) deps.startPlayback();
    } catch (error) {
      if (!run.live) return;
      if (isAbort(error)) return;
      // Diagnostics stay English: the session on screen keeps working at
      // the rung it has.
      console.warn(`retier: ${session.id} not reopened:`, error instanceof Error ? error.message : error);
    } finally {
      retiering = false;
      if (retierAgain) {
        retierAgain = false;
        scheduleRetier();
      }
    }
  }

  async function activateVariable(variableId: ForecastBundleId): Promise<void> {
    deps.markChosen();
    if (!page.manifest || !page.layersAdded || page.switching || variableId === page.activeSession?.id) return;
    // A pin's series store session may stand under the id; it holds no
    // frames, so the field then opens through `load` like any other.
    const resident = sessionRegistry.drawable(variableId);
    if (resident) {
      deps.commit(resident);
      // Frame counts can differ per variable (ECMWF prate has no analysis
      // frame), so the readiness line follows the session it now describes.
      loadStatus.markReady(deps.frameCount());
      return;
    }
    // The lock is this switch's: a newer open clears it and ends the
    // switch, and a switch begun after that open holds a lock of its own.
    const change = switches.begin();
    const { sequence } = runs.current();
    page.switching = true;
    const wasPlaying = page.playing;
    deps.stopPlayback();
    loadStatus.markLoading(deps.frameCount());
    page.selectedVariableId = variableId;
    void deps.showPoster(variableId, sequence);
    try {
      const session = await change.guard(sessionRegistry.load(variableId, sequence));
      deps.commit(session);
      loadStatus.markReady(deps.frameCount());
      if (wasPlaying && !deps.reducedMotion()) deps.startPlayback();
    } catch (error) {
      if (!change.live) return;
      if (isAbort(error)) return;
      loadStatus.showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
    } finally {
      if (change.live) {
        page.switching = false;
        if (page.ready) loadStatus.setVariableButtonsDisabled(false);
      }
      change.end();
    }
  }

  /** Tune to the dataset the URL names and open its first layer.
   *
   * `frame` says whether the camera goes to the dataset's own region — a
   * case's box, a regional model's footprint. A switch frames; the first
   * open frames unless the link fixed the view; a retry or a new run of the
   * same model never moves a camera the viewer has since placed. */
  async function initialize({ frame = false }: { frame?: boolean } = {}): Promise<void> {
    const previous = runs.current();
    const run = runs.begin();
    // Taken here, so a resume the poll asked for never outlives the open it
    // was meant for.
    const resume = page.resume;
    page.resume = null;
    deps.stopPlayback();
    page.ready = false;
    page.switching = false;
    previous.end({ hold: resume?.hold === true });
    loadStatus.hideError();
    loadStatus.markLoading(deps.initialFrameCount);
    deps.runOpening();
    if (deps.imageryMode()) {
      deps.openImagery();
      return;
    }

    try {
      // A newer open may begin while the run's answer is on its way.
      await run.guard(deps.openRun(run, frame));

      // Paint the poster while the bundle opens (never blocks the load).
      void deps.showPoster(page.selectedVariableId, run.sequence);

      const session = await run.guard(sessionRegistry.load(page.selectedVariableId, run.sequence));

      deps.ensureLayers();
      // If a poster is on screen, keep it: ensureSlotGrid() switches the
      // layer to the session's bundle grid the moment the first real plane
      // is ready (trySelectFrame's cached branch).

      page.ready = true;
      // The commit adopts the session's time axis (syncTimeline) and builds
      // the slider, ticks, and day strip from it.
      deps.commit(session);
      deps.afterOpen();
      // A case is of its own place and time.
      if (page.activeCase) linkedTime = null;
      // A link to a time is to a frame, and stays on it.
      const held = linkedTime !== null && resume === null;
      if (held) {
        page.generation += 1;
        deps.selectFrame(deps.nearestFrameIndexForValidTime(linkedTime!));
      }
      linkedTime = null;
      deps.syncUrl();
      if (resume) {
        // The same dataset, a newer window: back to the observation time the
        // viewer was on, or to the new end for one who was at the old end.
        const index = resume.atEnd ? deps.frameCount() - 1 : deps.nearestFrameIndexForValidTime(resume.validTime);
        page.generation += 1;
        deps.selectFrame(index);
      }

      loadStatus.markReady(deps.frameCount());
      // The transport first: playback will not start on a disabled slider.
      loadStatus.setTransportEnabled(!deps.isStaticAxis());
      deps.setLoopExportEnabled(!deps.isStaticAxis());
      loadStatus.setVariableButtonsDisabled(false);
      if (!deps.isStaticAxis() && !deps.reducedMotion() && !held && (resume === null || resume.playing))
        deps.startPlayback();
    } catch (error) {
      if (!run.live) return;
      if (isAbort(error)) return;
      if (error instanceof ManifestRejectedError && reloadForNewerShell(error.manifestCrc32)) return;
      if (
        error instanceof StoreRejectedError &&
        page.currentManifestCrc !== null &&
        reloadForNewerShell(page.currentManifestCrc)
      )
        return;
      deps.runFailed();
      loadStatus.showError(error instanceof Error ? error.message : t("bundleLoadFailed"));
    }
  }

  /** The one cure for a tab older than the data: a live manifest this shell
   * refuses is, far more often than not, one published in a schema a newer
   * shell reads — a run that ships only its Zarr stores reaching a tab that
   * predates the store — and the pointer poll would otherwise leave the tab
   * on an error until someone refreshes it. Reload once per manifest: the
   * crc32 is remembered for the tab's life, so a manifest the new shell
   * refuses too shows its error instead of looping. */
  function reloadForNewerShell(manifestCrc32: string): boolean {
    try {
      const storage = deps.storage();
      if (storage.getItem(RELOADED_FOR_KEY) === manifestCrc32) return false;
      storage.setItem(RELOADED_FOR_KEY, manifestCrc32);
    } catch {
      return false;
    }
    deps.reload();
    return true;
  }

  return { initialize, activateVariable, scheduleRetier, retierPrimary };
}

export type PrimarySwitch = ReturnType<typeof createPrimarySwitch>;
