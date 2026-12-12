// How a run is found (`openRun`): a showcase case from the catalog, a
// mosaic's members, or the live run (its STAC Item, else its pointer and
// manifest: `data/stacfetch.ts`); then the composition
// and the rail settled on what it ships. When it happens, and what an open
// resets and commits, is `primaryswitch.ts`'s. Each await is guarded by the
// open's run scope (`scope.ts`), so an open a newer one overtook writes
// nothing further to the page.
import {
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastManifest,
  type ForecastModelId,
  hasBundle,
  type LatestPointer,
  modelDefaultVariable,
} from "../data/manifest";
import { PRESSURE_BUNDLE_IDS } from "../data/pressure";
import { caseParts, type ShowcaseCase } from "../features/case/showcase-catalog";
import { dataBaseUrl } from "../site/site";
import { t } from "../ui/i18n/i18n";
import { type RunEnd, type Scope, Superseded } from "../ui/scope";
import { formatStamp } from "../ui/timezone";
import type { PageState } from "./pagestate";
import type { MosaicMember } from "./rasterslot";
import { DEFAULT_VARIABLE } from "./urlstate";
import {
  compositionForPrimary,
  compositionPrimary,
  resolveComposition,
  type ViewComposition,
  type ViewState,
} from "./viewstate";

/** What `openRun` reads and writes on the page, and what it calls. The
 * fetchers are passed in so that the order their answers arrive in can be
 * chosen. */
export interface RunOpenerDeps {
  /** The page this writes the run, the case or the mosaic, and the primary
   * (`selectedVariableId`) into. */
  readonly page: Pick<
    PageState,
    | "requestedCaseId"
    | "requestedRun"
    | "activeCase"
    | "activeCaseParts"
    | "selectedModelId"
    | "manifest"
    | "manifestUrl"
    | "currentRun"
    | "currentManifestCrc"
    | "mosaic"
    | "selectedVariableId"
  >;
  /** The view; this reads its lines and writes the imagery a case opens on. */
  readonly view: Pick<ViewState, "lines" | "imagery">;
  /** Whether the link named a field (`?type=`). */
  readonly requestedView: { readonly fieldRequested: boolean };
  /** Whether the link named imagery (`?gibs=`). */
  readonly requestedImageryFromUrl: boolean;
  /** Whether the visitor picked a field since the page loaded. */
  readonly variableChosen: () => boolean;
  readonly fetchCatalog: (baseUrl: string) => Promise<{ cases: ShowcaseCase[] }>;
  readonly fetchCaseManifest: (
    baseUrl: string,
    showcaseCase: ShowcaseCase,
  ) => Promise<{ manifest: ForecastManifest; manifestUrl: string }>;
  readonly openMosaicMembers: (model: ForecastModelId) => Promise<MosaicMember[]>;
  readonly fetchManifest: (
    baseUrl: string,
    model: ForecastModelId,
  ) => Promise<{
    manifest: ForecastManifest;
    manifestUrl: string;
    latest: Pick<LatestPointer, "run" | "manifestCrc32">;
  }>;
  /** One kept cycle of a source, by its run (`fetchRunFromItems`): what a
   * pinned run (`page.requestedRun`) opens. */
  readonly fetchPinnedRun: (
    baseUrl: string,
    model: ForecastModelId,
    run: string,
  ) => Promise<{ manifest: ForecastManifest; manifestUrl: string }>;
  /** A pinned run could not be opened (the bucket no longer keeps it): the
   * live run opens instead, and this says so. */
  readonly pinnedRunDropped: (run: string, live: string) => void;
  readonly withBorrowedBundles: (
    model: ForecastModelId,
    own: ForecastManifest,
    run: string,
  ) => Promise<ForecastManifest>;
  readonly mosaicPrimaryId: (members: readonly MosaicMember[]) => ForecastModelId | null;
  readonly applyCaseZone: (entry: ShowcaseCase) => void;
  readonly setComposition: (next: ViewComposition) => void;
  readonly viewComposition: () => ViewComposition;
  readonly applyCaseVolume: (volume: ForecastBundleId | undefined) => void;
  readonly updateCasePresentation: (showcaseCase: ShowcaseCase) => void;
  readonly loadCaseRadar: (showcaseCase: ShowcaseCase) => Promise<void>;
  readonly loadCaseFire: (showcaseCase: ShowcaseCase) => Promise<void>;
  readonly loadCaseRiver: (showcaseCase: ShowcaseCase) => Promise<void>;
  readonly loadCaseContext: (showcaseCase: ShowcaseCase) => Promise<void>;
  readonly syncGibs: () => void;
  readonly refreshParticleInk: () => void;
  readonly syncImageryRail: () => void;
  readonly syncFillSuppressed: () => void;
  readonly applyCaseCamera: (showcaseCase: ShowcaseCase, recenter: boolean) => void;
  readonly frameModelRegion: () => void;
  readonly applyMosaicBands: () => void;
  readonly updateModelPresentation: () => void;
  readonly applyDatasetWording: () => void;
  readonly applyTcView: () => Promise<void>;
  readonly applyStationView: () => void;
  readonly showingObservations: () => boolean;
  /** Whether the case is a record of days or of years (`frameaxis.ts`). */
  readonly showingRecord: () => boolean;
  readonly stampField: (text: string) => void;
  readonly variableButtons: () => HTMLButtonElement[];
  readonly syncFieldTiles: (run: ForecastManifest) => void;
  readonly syncDerivedTiles: (run: ForecastManifest) => void;
}

export function createRunOpener(deps: RunOpenerDeps) {
  const { page, view, requestedView, requestedImageryFromUrl } = deps;

  /** A case's own default layer applies on the first load only; after that the
   * viewer keeps whatever the visitor picked, even across a retry. */
  let caseDefaultApplied = false;
  /** Whether a case's picture was put up once already: re-entering the case
   * keeps what the viewer chose since. */
  let caseImageryApplied = false;

  /** Find the run to open — a showcase case, a mosaic's members or the live
   * run — and settle the composition and the rail on it, naming the
   * primary in `page.selectedVariableId`. Rejects with `Superseded` when a
   * newer open overtook this one. */
  async function openRun(run: Scope<RunEnd>, frame: boolean): Promise<ForecastManifest> {
    // Two ways in, one manifest contract. The live feed reads the source's
    // mutable Item (or pointer) for the current run; a showcase case reads
    // the mutable catalog for its fixed historical one. Either way the
    // artifacts below are immutable and cached via ?v=<crc32>.
    let loadedManifest: ForecastManifest;
    if (page.requestedCaseId !== null) {
      const catalog = await run.guard(deps.fetchCatalog(dataBaseUrl()));
      const found = catalog.cases.find((item) => item.id === page.requestedCaseId);
      if (!found) throw new Error(t("showcaseCaseMissing", { id: page.requestedCaseId }));
      page.activeCase = found;
      page.activeCaseParts = caseParts(catalog.cases, found.id);
      deps.applyCaseZone(found);
      page.selectedModelId = found.modelId;
      // The case names the layer its event is about — a heat dome opens on
      // temperature, not on the app's usual precipitation. Only an explicit
      // ?type= overrides it.
      if (!caseDefaultApplied && !requestedView.fieldRequested) {
        deps.setComposition(compositionForPrimary(found.defaultVariable, view.lines));
      }
      // Likewise the volume its view names (a cloud over the mountain), on
      // the first entry alone.
      if (!caseDefaultApplied) deps.applyCaseVolume(found.view?.volume);
      caseDefaultApplied = true;
      document.body.classList.add("is-showcase");
      deps.updateCasePresentation(found);
      void deps.loadCaseRadar(found);
      void deps.loadCaseFire(found);
      void deps.loadCaseRiver(found);
      void deps.loadCaseContext(found);
      // A case with a picture opens on it unless the link names one or a
      // field (or the case was entered before); one without drops any it
      // was handed.
      if (!found.imagery) view.imagery = null;
      else if (!requestedImageryFromUrl && !requestedView.fieldRequested && !caseImageryApplied) {
        view.imagery = found.imagery.layer;
      }
      caseImageryApplied = true;
      deps.syncGibs();
      deps.refreshParticleInk();
      deps.syncImageryRail();
      deps.syncFillSuppressed();
      // Frame the event before any byte lands, so the first painted plane
      // arrives on the region it belongs to rather than on the world view.
      deps.applyCaseCamera(found, frame);
      const loadedCase = await run.guard(deps.fetchCaseManifest(dataBaseUrl(), found));
      loadedManifest = loadedCase.manifest;
      page.manifestUrl = loadedCase.manifestUrl;
      page.currentRun = found.run;
    } else if (FORECAST_MODELS[page.selectedModelId].mosaic) {
      // A view over several datasets: whichever members answer are opened,
      // the finest-cadence one under the camera is the run below, and the rest
      // follow it from slots of their own (applyMosaicMembers).
      if (frame) deps.frameModelRegion();
      const members = await run.guard(deps.openMosaicMembers(page.selectedModelId));
      const primary = deps.mosaicPrimaryId(members);
      if (primary === null) throw new Error(t("mosaicNoMembers"));
      const lead = members.find((member) => member.id === primary)!;
      loadedManifest = lead.manifest;
      page.manifestUrl = lead.manifestUrl;
      page.currentRun = lead.run;
      page.currentManifestCrc = lead.manifestCrc;
      page.mosaic = { members, primary };
      deps.applyMosaicBands();
      deps.updateModelPresentation();
    } else {
      // A regional model opened on a view showing little of it would paint
      // nothing worth the name: frame its region first, the way a case is
      // framed, but without holding the camera there.
      if (frame) deps.frameModelRegion();
      const loaded = await run.guard(deps.fetchManifest(dataBaseUrl(), page.selectedModelId));
      let own: { manifest: ForecastManifest; manifestUrl: string } = loaded;
      let ownRun = loaded.latest.run;
      // A pinned cycle is read beside the live one, which names the cycle
      // the poll compares against (`currentManifestCrc` stays the live
      // run's): a pin on the live run is no pin at all, and one the bucket
      // dropped opens the live run instead.
      const pinned = page.requestedRun;
      if (pinned !== null && (pinned === ownRun || FORECAST_MODELS[page.selectedModelId].observation)) {
        page.requestedRun = null;
      } else if (pinned !== null) {
        try {
          own = await run.guard(deps.fetchPinnedRun(dataBaseUrl(), page.selectedModelId, pinned));
          ownRun = pinned;
        } catch (error) {
          if (error instanceof Superseded) throw error;
          page.requestedRun = null;
          deps.pinnedRunDropped(pinned, ownRun);
        }
      }
      loadedManifest = await run.guard(deps.withBorrowedBundles(page.selectedModelId, own.manifest, ownRun));
      page.manifestUrl = own.manifestUrl;
      page.currentRun = ownRun;
      page.currentManifestCrc = loaded.latest.manifestCrc32;
    }
    page.manifest = loadedManifest;
    // The dataset is settled here (a case pins its own), so the timeline can
    // be titled for what it actually shows.
    deps.applyDatasetWording();
    // A case is a fixed past; the live storms and stations have no place
    // over it.
    void deps.applyTcView();
    deps.applyStationView();
    // The cycle is named in UTC wherever it is stamped (00Z is its name),
    // whatever zone the valid times below read in. An observation window's
    // runTime is only where it starts; its line is stamped with the newest
    // frame once the session's axis is known (syncTimeline). A record has no
    // cycle either: its line is the span it covers, stamped there too.
    if (!deps.showingObservations() && !deps.showingRecord())
      deps.stampField(formatStamp(loadedManifest.runTime, "UTC"));

    // A slot this run does not ship empties; a case names its own default
    // for when that leaves nothing, and a live run always carries its core
    // set — the forecast pair, or the reflectivity on a radar mosaic, which
    // is what a switch onto one opens.
    if (!page.activeCase && !deps.variableChosen()) {
      deps.setComposition(
        compositionForPrimary(modelDefaultVariable(page.selectedModelId, DEFAULT_VARIABLE), view.lines),
      );
    }
    deps.setComposition(
      resolveComposition(
        deps.viewComposition(),
        loadedManifest,
        page.activeCase?.defaultVariable ?? FORECAST_MODELS[page.selectedModelId].coreBundles?.[0] ?? DEFAULT_VARIABLE,
      ),
    );
    page.selectedVariableId = compositionPrimary(deps.viewComposition(), DEFAULT_VARIABLE);
    // The rail for this run: the field section from what it ships and what
    // is about to be on screen (a showcase case ships only the fields its
    // event is about, so even the core can be missing), the pressure switch
    // when it has a surface to chart, the derived tiles on their inputs.
    for (const button of deps.variableButtons()) {
      if (button.dataset.group !== "pressure") continue;
      button.hidden = !PRESSURE_BUNDLE_IDS.some((id) => hasBundle(loadedManifest, id));
    }
    deps.syncFieldTiles(loadedManifest);
    deps.syncDerivedTiles(loadedManifest);
    return loadedManifest;
  }

  return { openRun };
}
