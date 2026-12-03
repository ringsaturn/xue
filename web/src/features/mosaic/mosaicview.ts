// The geostationary mosaic's controller (`mosaic.ts` cuts the bands): a
// view over several satellite datasets. The primary member's run is
// `manifest` and its session the fill slot's, as for any dataset; every
// other member that answered has a slot of its own, clipped to its band and
// following the playhead by valid time, opened for whichever bundle the
// primary shows. Wired up by `main.ts`.
import type { Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import { type MosaicMember, makeSlot, type RasterSlot } from "../../app/rasterslot";
import type { RunLifetime } from "../../app/scope";
import type { VariableSession } from "../../app/session";
import type { createSessionRegistry } from "../../app/sessions";
import {
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastModelId,
  hasBundle,
  mosaicMembers,
  type VariantDescriptor,
} from "../../data/manifest";
import { fetchLiveRun, headManifest, pollLiveRun } from "../../data/stacfetch";
import { FIELD_ANCHOR_LAYER } from "../../map/basemap";
import { dataBaseUrl } from "../../site/site";
import { bandContains, mosaicBands, primaryMember } from "./mosaic";

/** What the mosaic reads off the page, at call time. */
export interface MosaicDeps {
  readonly page: Readonly<
    Pick<
      PageState,
      | "activeFrameIndex"
      | "activeSession"
      | "layersAdded"
      | "ready"
      | "requestedFrameIndex"
      | "selectedModelId"
      | "switching"
    >
  > &
    Pick<PageState, "mosaic">;
  /** The run lifetime (`scope.ts`): a member's session is taken up only
   * into the run it was opened for. */
  readonly runs: Pick<RunLifetime, "current">;
  readonly map: MaplibreMap;
  readonly slots: { readonly fill: RasterSlot };
  readonly slider: HTMLInputElement;
  readonly sessionRegistry: Pick<ReturnType<typeof createSessionRegistry>, "endMembers" | "load" | "member">;
  readonly showError: (message: string) => void;
  /** The pinned point, while there is one. */
  readonly probe: { readonly longitude: number } | null;
  /** The primary member's run moved: reopen the view the way a new run of
   * any dataset does, keeping the playhead by observation time. */
  readonly reopenForNewRun: () => void;
  readonly sendPrefetchWindow: (index: number) => void;
  readonly detachSlot: (slot: RasterSlot) => void;
  readonly sameTier: (a: VariantDescriptor | null, b: VariantDescriptor | null) => boolean;
  readonly disposeSession: (session: VariableSession) => void;
  readonly configureSlotLayer: (slot: RasterSlot, session: VariableSession, overlay: boolean) => void;
  readonly refreshViewportTiles: () => void;
  readonly trySelectOverlayFrame: (slot: RasterSlot, index: number) => void;
  readonly requestOverlayDecode: (slot: RasterSlot, index: number) => void;
  readonly requestProbeSeries: (session: VariableSession) => void;
  readonly frameAxis: () => readonly number[];
  readonly memberOffsetForFrame: (session: VariableSession, index: number) => number | null;
  readonly updateModelPresentation: () => void;
}

/** The spacecraft a member's run comes from, for the eyebrow. */
export const MOSAIC_MEMBER_NAMES: Partial<Record<ForecastModelId, string>> = {
  himawari: "HIMAWARI-9",
  goeswest: "GOES-18",
  goeseast: "GOES-19",
  meteosat: "METEOSAT-12",
} as Partial<Record<ForecastModelId, string>>;

/** The credit line's notice for a member (`data-credit-model`). */
export const MOSAIC_MEMBER_CREDITS: Partial<Record<ForecastModelId, string>> = {
  himawari: "himawari",
  goeswest: "goes",
  goeseast: "goes",
  meteosat: "meteosat",
} as Partial<Record<ForecastModelId, string>>;

/** Read every member's live run at once (its Item, else its pointer and
 * manifest); a member with neither, whose manifest this shell refuses, or
 * whose feed fails outright is left out — the mosaic never fails on one
 * disk. */
export async function openMosaicMembers(model: ForecastModelId): Promise<MosaicMember[]> {
  const infos = mosaicMembers(model);
  const settled = await Promise.allSettled(infos.map((info) => fetchLiveRun(dataBaseUrl(), info.id)));
  const members: MosaicMember[] = [];
  for (const [index, result] of settled.entries()) {
    const info = infos[index]!;
    if (result.status === "rejected") {
      // Diagnostics stay English: an absent disk is a console note.
      console.warn(
        `mosaic: ${info.id} not opened:`,
        result.reason instanceof Error ? result.reason.message : result.reason,
      );
      continue;
    }
    members.push({
      id: info.id,
      manifest: result.value.manifest,
      manifestUrl: result.value.manifestUrl,
      run: result.value.latest.run,
      manifestCrc: result.value.latest.manifestCrc32,
      band: { start: 0, width: 360 },
      slot: null,
      wanted: null,
    });
  }
  return members;
}

/** The rung of a member's own ladder at the primary's: the variant of
 * the same width, else the nearest one, or the full grid when the primary
 * is on it. Every disk of a mosaic is cut on the same step and size, so
 * the widths match rung for rung. */
function memberTier(
  member: MosaicMember,
  variableId: ForecastBundleId,
  shown: VariantDescriptor | null,
): VariantDescriptor | null {
  if (!shown) return null;
  const variants = member.manifest.bundles.find((bundle) => bundle.variable === variableId)?.variants ?? [];
  let best: VariantDescriptor | null = null;
  for (const variant of variants) {
    if (!best || Math.abs(variant.width - shown.width) < Math.abs(best.width - shown.width)) best = variant;
  }
  return best;
}

function memberWantedKey(variableId: ForecastBundleId, tier: VariantDescriptor | null): string {
  return `${variableId}@${tier?.width ?? "full"}`;
}

export function createMosaic(deps: MosaicDeps) {
  /** Which member drives the timeline (`primaryMember`): the finest cadence,
   * then the disk under the camera, then the newest window. */
  function mosaicPrimaryId(members: readonly MosaicMember[]): ForecastModelId | null {
    const bands = mosaicBands(
      members.map((member) => ({ id: member.id, subLongitude: FORECAST_MODELS[member.id].subLongitude ?? 0 })),
    );
    return primaryMember(
      members.map((member) => ({
        id: member.id,
        cadenceSeconds: FORECAST_MODELS[member.id].cadenceSeconds ?? 600,
        runTime: Date.parse(member.manifest.runTime),
        band: bands.get(member.id),
      })),
      deps.map.getCenter().lng,
    );
  }

  /** Cut the globe between the present members and hand each its band: the
   * primary's to the fill slot, the others' to their own. */
  function applyMosaicBands(): void {
    if (!deps.page.mosaic) return;
    const bands = mosaicBands(
      deps.page.mosaic.members.map((member) => ({
        id: member.id,
        subLongitude: FORECAST_MODELS[member.id].subLongitude ?? 0,
      })),
    );
    for (const member of deps.page.mosaic.members) {
      member.band = bands.get(member.id) ?? { start: 0, width: 360 };
      if (member.id === deps.page.mosaic.primary) {
        deps.slots.fill.band = member.band;
        deps.slots.fill.layer.setBand(member.band);
      } else if (member.slot) {
        member.slot.band = member.band;
        member.slot.layer.setBand(member.band);
      }
    }
  }

  /** Forget the mosaic: its member slots leave the map, their sessions end,
   * and the fill slot draws the whole grid again. */
  function resetMosaic(): void {
    if (deps.page.mosaic) {
      for (const member of deps.page.mosaic.members) {
        if (!member.slot) continue;
        deps.detachSlot(member.slot);
        if (deps.map.getLayer(member.slot.layer.id)) deps.map.removeLayer(member.slot.layer.id);
        member.slot = null;
      }
    }
    deps.sessionRegistry.endMembers();
    deps.page.mosaic = null;
    deps.slots.fill.band = null;
    deps.slots.fill.layer.setBand(null);
    delete document.body.dataset.credits;
  }

  /** The member slot for a non-primary member, made on first use and put on
   * the map with the fill, under the relief and the lines, so a chart drawn
   * over the mosaic stays on top. */
  function ensureMemberSlot(member: MosaicMember): RasterSlot {
    if (member.slot) return member.slot;
    const slot = makeSlot("member", deps.showError, `member-${member.id}`);
    slot.member = member;
    slot.band = member.band;
    slot.layer.setBand(member.band);
    member.slot = slot;
    if (deps.page.layersAdded) deps.map.addLayer(slot.layer, FIELD_ANCHOR_LAYER);
    return slot;
  }

  /** Reconcile every other member with the primary: each opens the bundle
   * the primary shows on the primary's rung — after it, never blocking it —
   * and a member whose run does not ship that bundle empties for it. A
   * change of rung keeps the member's frame up until the new session's
   * first one lands, as the primary's does. */
  function applyMosaicMembers(): void {
    if (!deps.page.mosaic || !deps.page.activeSession || !deps.page.layersAdded) return;
    const wanted = deps.page.activeSession.id;
    const scope = deps.runs.current();
    for (const member of deps.page.mosaic.members) {
      if (member.id === deps.page.mosaic.primary) continue;
      const slot = ensureMemberSlot(member);
      const tier = memberTier(member, wanted, deps.page.activeSession.variant);
      const key = memberWantedKey(wanted, tier);
      if (member.wanted === key) continue;
      member.wanted = key;
      if (slot.session && slot.session.id !== wanted) deps.detachSlot(slot);
      if (!hasBundle(member.manifest, wanted)) {
        if (slot.session) deps.detachSlot(slot);
        continue;
      }
      const resident = deps.sessionRegistry.member(member.id, wanted);
      const stale = resident && !deps.sameTier(resident.variant, tier) ? resident : null;
      deps.sessionRegistry
        .load(wanted, scope.sequence, "overlay", member, { replace: stale !== null, tier })
        .then((session) => {
          if (!scope.live || !deps.page.ready) return;
          if (member.wanted !== key || member.slot !== slot) return;
          attachMember(slot, session);
          if (stale && stale !== session) deps.disposeSession(stale);
          // A load already in flight for the bundle answered at its own rung:
          // weigh the member again now that it has settled.
          if (!deps.sameTier(session.variant, tier)) {
            member.wanted = null;
            applyMosaicMembers();
          }
        })
        .catch((error: unknown) => {
          if (!scope.live) return;
          if (error instanceof DOMException && error.name === "AbortError") return;
          console.warn(`mosaic: ${member.id} ${wanted} not opened:`, error instanceof Error ? error.message : error);
        });
    }
  }

  /** Put a member's session in its slot and hand it the frame on screen. */
  function attachMember(slot: RasterSlot, session: VariableSession): void {
    deps.configureSlotLayer(slot, session, true);
    deps.refreshViewportTiles();
    const index = deps.page.activeFrameIndex ?? deps.page.requestedFrameIndex ?? Number(deps.slider.value);
    deps.sendPrefetchWindow(index);
    if (deps.page.activeFrameIndex !== null) deps.trySelectOverlayFrame(slot, deps.page.activeFrameIndex);
    else deps.requestOverlayDecode(slot, index);
    if (deps.probe) deps.requestProbeSeries(session);
  }

  /** The session the pinned point reads on a mosaic: the member whose band
   * holds the pin's longitude, else the primary's as on any dataset. */
  function probeSession(): VariableSession | null {
    if (!deps.page.mosaic || !deps.probe) return deps.page.activeSession;
    for (const member of deps.page.mosaic.members) {
      if (member.id === deps.page.mosaic.primary || !member.slot?.session) continue;
      if (bandContains(member.band, deps.probe.longitude)) return member.slot.session;
    }
    return deps.page.activeSession;
  }

  /** A member's frame keys for every primary frame, by valid time, -1 where
   * it has none: what the pinned point's series is read by. */
  function memberProbeOffsets(session: VariableSession): number[] {
    return deps.frameAxis().map((_, index) => deps.memberOffsetForFrame(session, index) ?? -1);
  }

  /** Poll the members' live runs (each through the route it was read
   * through): a changed primary reopens the view as any
   * new run does; a changed other member swaps its own sessions alone; a
   * member that has appeared changes the bands. */
  async function checkMosaicForNewRuns(): Promise<void> {
    if (!deps.page.mosaic || document.hidden || deps.page.switching) return;
    const current = deps.page.mosaic;
    const infos = mosaicMembers(deps.page.selectedModelId);
    const settled = await Promise.allSettled(infos.map((info) => pollLiveRun(dataBaseUrl(), info.id)));
    if (deps.page.mosaic !== current || !deps.page.ready) return;
    let bandsChanged = false;
    for (const [index, result] of settled.entries()) {
      const info = infos[index]!;
      const member = current.members.find((item) => item.id === info.id);
      if (result.status === "rejected") continue;
      const head = result.value;
      if (member && head.latest.manifestCrc32 === member.manifestCrc) continue;
      if (member?.id === current.primary) {
        // The primary's run moved: the ordinary new-run path, keeping the
        // playhead by observation time.
        deps.reopenForNewRun();
        return;
      }
      try {
        const loaded = await headManifest(dataBaseUrl(), info.id, head);
        if (deps.page.mosaic !== current || !deps.page.ready) return;
        if (member) {
          member.manifest = loaded.manifest;
          member.manifestUrl = loaded.manifestUrl;
          member.run = loaded.latest.run;
          member.manifestCrc = loaded.latest.manifestCrc32;
          member.wanted = null;
          deps.sessionRegistry.endMembers(member.id);
          if (member.slot) deps.detachSlot(member.slot);
        } else {
          current.members.push({
            id: info.id,
            manifest: loaded.manifest,
            manifestUrl: loaded.manifestUrl,
            run: loaded.latest.run,
            manifestCrc: loaded.latest.manifestCrc32,
            band: { start: 0, width: 360 },
            slot: null,
            wanted: null,
          });
          bandsChanged = true;
        }
      } catch {
        // A member that cannot be read stays as it was until the next poll.
      }
    }
    if (bandsChanged) {
      applyMosaicBands();
      deps.updateModelPresentation();
    }
    applyMosaicMembers();
  }

  return {
    mosaicPrimaryId,
    applyMosaicBands,
    resetMosaic,
    applyMosaicMembers,
    probeSession,
    memberProbeOffsets,
    checkMosaicForNewRuns,
  };
}
