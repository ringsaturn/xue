// The swipe comparison's controller (`swipe.ts` holds its arithmetic):
// another run (B) drawn on the same map as the view on screen (A), each on
// its side of a vertical split the viewer drags. B is the same model's other
// kept cycle or another model's live run. Like a mosaic member it has a raster
// slot of its own, a session opened on its run for the bundle A shows, and
// it follows the playhead by valid time (`main.ts::swipeOffsetForFrame`),
// so a 12Z run sits under an 18Z one at the same moment, not the same lead;
// A's timeline marks where B has a frame at all.
// Wired up by `main.ts`.
import type { Feature } from "geojson";
import type { Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import { type MosaicMember, makeSlot, type RasterSlot } from "../../app/rasterslot";
import { runLabel } from "../../app/runpicker";
import type { VariableSession } from "../../app/session";
import type { SessionRegistry } from "../../app/sessions";
import type { CompareTarget } from "../../app/urlstate";
import {
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastManifest,
  hasBundle,
  isObservationModel,
  type VariantDescriptor,
} from "../../data/manifest";
import { fetchLiveRun, fetchRunFromItems } from "../../data/stacfetch";
import type { ScreenClip } from "../../render/layer";
import { buildPaletteOnRamp } from "../../render/palettes";
import { dataBaseUrl } from "../../site/site";
import { onLocaleChange, t } from "../../ui/i18n/i18n";
import type { RunLifetime } from "../../ui/scope";
import {
  clampSplit,
  clipFeaturesToSide,
  comparesWithItself,
  overlapOnAxis,
  SPLIT_DEFAULT,
  shortSideLabel,
  splitAfterKey,
  splitAtPointer,
  zrCounterpart,
} from "./swipe";

/** The label layers traced over A's alone that B has no twin of: they would
 * name B's side wrongly, so they stand down while a comparison is open. The
 * isobars' values and centres are traced on both sides, each held to its
 * own (`clipLabels`). */
const LABEL_LAYERS = ["thickness-contour-labels"];

/** A layer that can be held to one side of the split: a field's, or the
 * wind particles'. */
export interface ScreenClippable {
  setScreenClip(clip: ScreenClip | null): void;
}

export interface SwipeElements {
  /** The split: a line down the map and the knob on it. */
  readonly handle: HTMLElement;
  readonly knob: HTMLElement;
  readonly tagA: HTMLElement;
  readonly tagB: HTMLElement;
  /** Beside the run stamp: what B is, and the way out. */
  readonly chip: HTMLElement;
  readonly chipLabel: HTMLElement;
  readonly chipExit: HTMLButtonElement;
  /** On A's timeline: the overlap's band, the dimmed track either side of
   * it, the text naming the span, and the slider it describes. */
  readonly track: HTMLElement;
  readonly trackBand: HTMLElement;
  readonly trackBefore: HTMLElement;
  readonly trackAfter: HTMLElement;
  readonly trackLabel: HTMLElement;
  readonly slider: HTMLInputElement;
}

export interface SwipeDeps {
  readonly page: Readonly<
    Pick<
      PageState,
      | "activeFrameIndex"
      | "activeSession"
      | "currentRun"
      | "layersAdded"
      | "ready"
      | "requestedFrameIndex"
      | "requestedRun"
      | "selectedModelId"
      | "switching"
    >
  >;
  readonly runs: Pick<RunLifetime, "current">;
  readonly map: MaplibreMap;
  readonly slider: HTMLInputElement;
  readonly sessionRegistry: Pick<SessionRegistry, "endMembers" | "load">;
  readonly elements: SwipeElements;
  /** The comparison the address named, opened once A is. */
  readonly initial: CompareTarget | null;
  /** Whether the view on screen can be a side (`main.ts::swipePickable`):
   * a live forecast or radar window; a case, a mosaic, a record and a
   * window with no radar field have nothing to set beside them. */
  readonly pickable: () => boolean;
  /** Every layer A draws in (its fields, its particles), which keeps the
   * left of the split. */
  readonly primaryLayers: () => ScreenClippable[];
  /** The map layer A's slot for a bundle sits under, which B's takes too:
   * a field under the relief, a pressure chart over it. */
  readonly anchorFor: (id: ForecastBundleId) => string;
  readonly showError: (message: string) => void;
  readonly syncUrl: () => void;
  /** Say something once under the run stamp (`runpicker.ts`). */
  readonly say: (title: string, line: string) => void;
  /** Point B's layer at its session as A's own slot is pointed, without
   * touching A's state. */
  readonly configureLayer: (slot: RasterSlot, session: VariableSession) => void;
  readonly detachSlot: (slot: RasterSlot) => void;
  /** The surface A draws as lines over its field, null for none (or with
   * the lines as A's own field, which B's slot then carries). */
  readonly linesWanted: () => ForecastBundleId | null;
  /** Point B's lines layer at its session as A's lines slot is pointed. */
  readonly configureLines: (slot: RasterSlot, session: VariableSession) => void;
  /** The rung of B's bundle the view would open as its own field. B is
   * read side by side with A, so it takes a primary's rung, never the half
   * tier an overlay's lines settle for. Given the rung B holds (`shown`,
   * null for the full grid), it is weighed with a retier's dead band. */
  readonly pickTier: (
    variableId: ForecastBundleId,
    run: ForecastManifest,
    shown?: VariantDescriptor | null,
  ) => VariantDescriptor | null;
  /** End a session B no longer draws: the one a retier replaced. */
  readonly disposeSession: (session: VariableSession) => void;
  readonly refreshViewportTiles: () => void;
  /** The split moved or the comparison closed: cut the contour labels
   * again. */
  readonly labelsMoved: () => void;
  /** B's field opened: the pin reads it too. */
  readonly sessionOpened: (session: VariableSession) => void;
  readonly sendPrefetchWindow: (index: number) => void;
  readonly trySelectOverlayFrame: (slot: RasterSlot, index: number) => void;
  readonly requestOverlayDecode: (slot: RasterSlot, index: number) => void;
  /** A's frames as valid times (ms), the timeline's axis. */
  readonly frameValidTimes: () => number[];
  /** A session's frames as valid times (ms), with the step its last frame
   * is held for on an axis of one. */
  readonly sessionValidTimes: (session: VariableSession) => { validTimes: number[]; cadenceMs: number };
  /** A valid time as the timeline writes one, in the display zone. */
  readonly formatTime: (ms: number) => string;
}

/** B's run as read, whichever way. */
interface ReadRun {
  manifest: ForecastManifest;
  manifestUrl: string;
  run: string;
  crc: string;
}

/** How often a live radar window on B's side is read again: A's own poll
 * re-opens A, never B, and a window moves every few minutes. */
const OBSERVATION_REFRESH_MS = 2 * 60_000;

/** How long the camera rests before B's rung is weighed again, as A's is
 * (`primaryswitch.ts`). */
const RETIER_SETTLE_MS = 400;

/** `?vs=`'s key for a target, to tell whether B's run is already the one
 * open. */
function targetKey(target: CompareTarget): string {
  return `${target.model}.${target.run ?? "live"}`;
}

export function createSwipe(deps: SwipeDeps) {
  const { page, map, elements } = deps;
  let target: CompareTarget | null = deps.initial;
  /** B's run, once read: the member a session is opened for. */
  let member: MosaicMember | null = null;
  let memberKey: string | null = null;
  /** The read of B's run under way, so a later request wins. */
  let reading = 0;
  /** Whether B's run lacks the bundle A shows. */
  let missing = false;
  /** The other of the reflectivity/rain-rate pair B is drawn from when it
   * lacks A's bundle (`swipe.ts::zrCounterpart`), null when it has it. */
  let converted: "prate" | "cref" | null = null;
  let split = SPLIT_DEFAULT;
  /** Whether the comparison has taken over A's layers and labels: what
   * `release` gives back. */
  let engaged = false;
  /** B's lines over its field, made on first use: the surface A draws as
   * lines, from B's run. */
  let lines: RasterSlot | null = null;
  /** The surface B's lines slot was last opened for, null for none. */
  let linesFor: ForecastBundleId | null = null;
  /** The tags as last written, long form: what an exported picture names
   * its sides with. */
  const tagTexts = { a: "", b: "" };
  /** The labels' re-cut, one per animation frame while the split drags. */
  let labelsFrame = 0;

  function modelLabel(id: CompareTarget["model"]): string {
    return FORECAST_MODELS[id].label;
  }

  /** A dataset as a tag names it: the model, and the cycle where it has
   * one (a forecast's, once read); an observation window by its source
   * alone, its "run" being only where the window starts. */
  function sideLabel(model: CompareTarget["model"], run: string | null): string {
    return run && !isObservationModel(model) ? `${modelLabel(model)} ${runLabel(run)}` : modelLabel(model);
  }

  function bLabel(): string {
    return target ? sideLabel(target.model, member?.run ?? target.run) : "";
  }

  /** A tag's two spellings, the phone's short one shown in its place by
   * the stylesheet. */
  function setTag(tag: HTMLElement, long: string, short: string): void {
    const full = document.createElement("span");
    full.className = "swipe-tag-long";
    full.textContent = long;
    const brief = document.createElement("span");
    brief.className = "swipe-tag-short";
    brief.textContent = short;
    tag.replaceChildren(full, brief);
  }

  function render(): void {
    const on = target !== null && engaged;
    elements.handle.hidden = !on;
    elements.chip.hidden = target === null;
    if (target === null) {
      syncTrack();
      return;
    }
    elements.chipLabel.textContent = `⇆ ${bLabel()}`;
    const aModel = page.selectedModelId;
    tagTexts.a = `A · ${sideLabel(aModel, page.currentRun)}`;
    setTag(
      elements.tagA,
      tagTexts.a,
      shortSideLabel("A", modelLabel(aModel), page.currentRun, isObservationModel(aModel)),
    );
    const bRun = member?.run ?? target.run;
    const bObservation = isObservationModel(target.model);
    const overlap = syncTrack();
    const absent = missing
      ? ` · ${t("swipeMissing")}`
      : overlap === null && member?.slot?.session
        ? ` · ${t("swipeNoOverlap")}`
        : "";
    const via =
      missing || converted === null ? "" : converted === "prate" ? t("swipeZrRate") : t("swipeZrReflectivity");
    tagTexts.b = `B · ${bLabel()}${via ? ` · ${via}` : ""}${absent}`;
    setTag(
      elements.tagB,
      tagTexts.b,
      `${shortSideLabel("B", modelLabel(target.model), bRun, bObservation)}${via ? " · Z-R" : ""}${absent}`,
    );
    if (via) elements.tagB.title = t("swipeZrTitle");
    else elements.tagB.removeAttribute("title");
    placeSplit();
  }

  /** Mark on A's timeline where B has a frame: a band over the overlap,
   * the track dimmed either side, the whole track dimmed when there is
   * none. Nothing while B's frames are not known yet (its session is
   * opening) or B lacks the field, which B's tag says. Returns the
   * overlap, null for none. */
  function syncTrack(): ReturnType<typeof overlapOnAxis> {
    const session = target !== null && !missing ? (member?.slot?.session ?? null) : null;
    const aTimes = session ? deps.frameValidTimes() : [];
    if (!session || aTimes.length === 0) {
      elements.track.hidden = true;
      elements.trackLabel.textContent = "";
      elements.slider.removeAttribute("aria-describedby");
      return null;
    }
    const b = deps.sessionValidTimes(session);
    const overlap = overlapOnAxis(aTimes, b.validTimes, b.cadenceMs);
    const from = overlap ? overlap.from * 100 : 100;
    const to = overlap ? overlap.to * 100 : 100;
    elements.track.hidden = false;
    elements.trackBefore.style.left = "0%";
    elements.trackBefore.style.width = `${from.toFixed(2)}%`;
    elements.trackBefore.hidden = from <= 0;
    elements.trackAfter.style.left = `${to.toFixed(2)}%`;
    elements.trackAfter.style.width = `${(100 - to).toFixed(2)}%`;
    elements.trackAfter.hidden = !overlap || to >= 100;
    elements.trackBand.hidden = overlap === null;
    elements.trackBand.style.left = `${from.toFixed(2)}%`;
    elements.trackBand.style.width = `${(to - from).toFixed(2)}%`;
    const text = overlap
      ? t("swipeOverlap", {
          span: `${deps.formatTime(aTimes[overlap.first]!)}–${deps.formatTime(aTimes[overlap.last]!)}`,
        })
      : t("swipeNoOverlap");
    elements.trackBand.title = text;
    elements.trackLabel.textContent = text;
    elements.slider.setAttribute("aria-describedby", elements.trackLabel.id);
    return overlap;
  }

  /** Put the handle and every layer's clip where the split is. */
  function placeSplit(): void {
    const percent = Math.round(split * 100);
    elements.handle.style.left = `${split * 100}%`;
    // Each side's room, which keeps its tag clear of the edge controls.
    const width = map.getCanvas().clientWidth;
    elements.handle.style.setProperty("--swipe-room-a", `${Math.round(split * width)}px`);
    elements.handle.style.setProperty("--swipe-room-b", `${Math.round((1 - split) * width)}px`);
    elements.knob.setAttribute("aria-valuenow", String(percent));
    elements.knob.setAttribute("aria-valuetext", `${percent}%`);
    if (!engaged) return;
    const x = split * width;
    for (const layer of deps.primaryLayers()) layer.setScreenClip({ x, keep: "left" });
    member?.slot?.layer.setScreenClip({ x, keep: "right" });
    lines?.layer.setScreenClip({ x, keep: "right" });
    moveLabels();
  }

  function moveLabels(): void {
    if (labelsFrame !== 0) return;
    labelsFrame = requestAnimationFrame(() => {
      labelsFrame = 0;
      deps.labelsMoved();
    });
  }

  function setSplit(fraction: number): void {
    split = clampSplit(fraction);
    placeSplit();
  }

  /** Take over A's layers: clipped to the left, labels held. Repeated on
   * every apply, since a label layer or the particles may have been made
   * since. */
  function engage(): void {
    engaged = true;
    holdLabels();
    render();
  }

  /** Hide A's labels, which would name A's values on B's side too. */
  function holdLabels(): void {
    for (const id of LABEL_LAYERS) {
      if (map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none") {
        map.setLayoutProperty(id, "visibility", "none");
      }
    }
  }

  /** Give A its whole screen back. */
  function release(): void {
    if (!engaged) return;
    engaged = false;
    for (const layer of deps.primaryLayers()) layer.setScreenClip(null);
    for (const id of LABEL_LAYERS) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", "visible");
    }
    moveLabels();
  }

  /** Empty B's lines slot; the next apply opens them again. */
  function emptyLines(): void {
    linesFor = null;
    if (!lines) return;
    if (lines.session) deps.detachSlot(lines);
    lines.layer.setVisible(false);
  }

  /** Empty B's slot and end its sessions; its run stays read. */
  function emptyMember(): void {
    if (!member) return;
    member.wanted = null;
    if (member.slot) {
      deps.detachSlot(member.slot);
      member.slot.layer.setVisible(false);
    }
    emptyLines();
    deps.sessionRegistry.endMembers(member.id);
  }

  /** Close the comparison: B leaves the map, A has it all. */
  function teardown(): void {
    reading += 1;
    emptyMember();
    if (member?.slot && map.getLayer(member.slot.layer.id)) map.removeLayer(member.slot.layer.id);
    if (lines && map.getLayer(lines.layer.id)) map.removeLayer(lines.layer.id);
    lines = null;
    member = null;
    memberKey = null;
    missing = false;
    converted = null;
    release();
    render();
  }

  /** The slot B draws in, made on first use, under the anchor A's slot for
   * the bundle sits under. */
  function ensureSlot(current: MosaicMember, id: ForecastBundleId): RasterSlot {
    const anchor = deps.anchorFor(id);
    if (!current.slot) {
      const slot = makeSlot("member", deps.showError, "compare");
      slot.member = current;
      current.slot = slot;
    }
    const slot = current.slot;
    if (page.layersAdded) {
      if (!map.getLayer(slot.layer.id)) map.addLayer(slot.layer, anchor);
      else map.moveLayer(slot.layer.id, anchor);
    }
    return slot;
  }

  /** Reconcile B with the bundle A shows: open it on B's run at the rung
   * the camera wants, or empty B's side where the run does not ship it. A
   * change of rung alone keeps B's frame up until the new session's first
   * one lands, as A's own retier does. */
  function apply(): void {
    if (!target || !member || !page.activeSession || !page.layersAdded) return;
    const current = member;
    const session = page.activeSession;
    const wanted = session.id;
    const slot = ensureSlot(current, wanted);
    engage();
    applyLines(current);
    // A volume draws in its own layer, which A's view holds; B's side of it
    // would be a second volume on one map.
    // A radar publishing only reflectivity against a model's rain rate (or
    // the reverse) is drawn from the other of the pair, coloured on A's ramp.
    const counterpart = zrCounterpart(wanted, (id) => hasBundle(current.manifest, id as ForecastBundleId));
    const opened = (counterpart?.bundle as ForecastBundleId | undefined) ?? wanted;
    const absent = !hasBundle(current.manifest, opened) || session.volume !== null;
    const held = slot.session?.id === opened ? slot.session : null;
    const tier = absent ? null : deps.pickTier(opened, current.manifest, held ? held.variant : undefined);
    const key = `${wanted}>${opened}@${tier?.width ?? "full"}`;
    if (current.wanted === key) return;
    current.wanted = key;
    // The same bundle at another rung: the session on screen stays until
    // its replacement has a frame.
    const stale = held !== null && !absent && (held.variant?.width ?? null) !== (tier?.width ?? null) ? held : null;
    if (!stale) {
      if (slot.session) deps.detachSlot(slot);
      slot.layer.setVisible(false);
    }
    converted = counterpart ? (opened as "prate" | "cref") : null;
    missing = absent;
    render();
    if (missing) return;
    const scope = deps.runs.current();
    deps.sessionRegistry
      .load(opened, scope, "overlay", current, { tier, replace: stale !== null })
      .then((loaded) => {
        if (!scope.live || !page.ready || member !== current || current.wanted !== key) return;
        deps.configureLayer(slot, loaded);
        if (stale && loaded !== stale) deps.disposeSession(stale);
        deps.sessionOpened(loaded);
        if (counterpart) {
          // A's ramp in B's codes, so B reads on A's legend unchanged.
          slot.layer.setPalette(
            buildPaletteOnRamp(loaded.variable, session.variable, session.identity, counterpart.toAUnits),
          );
        }
        render();
        deps.refreshViewportTiles();
        const index = page.activeFrameIndex ?? page.requestedFrameIndex ?? Number(deps.slider.value);
        deps.sendPrefetchWindow(index);
        if (page.activeFrameIndex !== null) deps.trySelectOverlayFrame(slot, page.activeFrameIndex);
        else deps.requestOverlayDecode(slot, index);
        // A load already in flight answered at its own rung: weigh B again.
        if ((loaded.variant?.width ?? null) !== (tier?.width ?? null)) {
          current.wanted = null;
          apply();
        }
      })
      .catch((error: unknown) => {
        if (!scope.live) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.warn(`swipe: ${current.id} ${opened} not opened:`, error instanceof Error ? error.message : error);
        if (member === current && current.wanted === key && !stale) {
          missing = true;
          render();
        }
      });
  }

  /** Reconcile B's lines with A's: the surface A draws over its field, from
   * B's run where it ships it, opened after B's field and never gating it. */
  function applyLines(current: MosaicMember): void {
    const asked = deps.linesWanted();
    const wanted = asked !== null && hasBundle(current.manifest, asked) ? asked : null;
    if (wanted === linesFor && (wanted === null || lines?.member === current)) return;
    emptyLines();
    linesFor = wanted;
    if (wanted === null) return;
    const anchor = deps.anchorFor(wanted);
    if (!lines) lines = makeSlot("member", deps.showError, "compare-lines");
    const slot = lines;
    slot.member = current;
    if (!map.getLayer(slot.layer.id)) map.addLayer(slot.layer, anchor);
    else map.moveLayer(slot.layer.id, anchor);
    const scope = deps.runs.current();
    deps.sessionRegistry
      .load(wanted, scope, "overlay", current)
      .then((loaded) => {
        if (!scope.live || !page.ready || member !== current || linesFor !== wanted || lines !== slot) return;
        deps.configureLines(slot, loaded);
        placeSplit();
        deps.refreshViewportTiles();
        const index = page.activeFrameIndex ?? page.requestedFrameIndex ?? Number(deps.slider.value);
        deps.sendPrefetchWindow(index);
        if (page.activeFrameIndex !== null) deps.trySelectOverlayFrame(slot, page.activeFrameIndex);
        else deps.requestOverlayDecode(slot, index);
      })
      .catch((error: unknown) => {
        if (!scope.live) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.warn(
          `swipe: ${current.id} ${wanted} lines not opened:`,
          error instanceof Error ? error.message : error,
        );
      });
  }

  /** Read B's run, then show it. A run the bucket no longer keeps closes
   * the comparison and says so. */
  function readMember(wanted: CompareTarget): void {
    const key = targetKey(wanted);
    if (member && memberKey === key) {
      apply();
      refreshLive();
      return;
    }
    emptyMember();
    if (member?.slot && map.getLayer(member.slot.layer.id)) map.removeLayer(member.slot.layer.id);
    member = null;
    memberKey = key;
    missing = false;
    render();
    const token = ++reading;
    readRun(wanted)
      .then((opened) => {
        if (token !== reading || target !== wanted) return;
        member = memberOf(wanted, opened);
        // B's live run read as the very cycle A shows is no comparison.
        if (
          comparesWithItself(
            { model: page.selectedModelId, run: page.currentRun },
            { model: wanted.model, run: opened.run },
            null,
          )
        ) {
          stop();
          return;
        }
        render();
        apply();
      })
      .catch((error: unknown) => {
        if (token !== reading || target !== wanted) return;
        console.warn(`swipe: ${key} not read:`, error instanceof Error ? error.message : error);
        const name = bLabel();
        stop();
        deps.say(t("swipe"), t("swipeGone", { run: name }));
      });
  }

  /** B's run as read: a kept cycle through the Items, a live run (a
   * forecast's or a window's) through its Item or pointer. */
  function readRun(wanted: CompareTarget): Promise<ReadRun> {
    return wanted.run === null
      ? fetchLiveRun(dataBaseUrl(), wanted.model).then((live) => ({
          manifest: live.manifest,
          manifestUrl: live.manifestUrl,
          run: live.latest.run,
          crc: live.latest.manifestCrc32,
        }))
      : fetchRunFromItems(dataBaseUrl(), wanted.model, wanted.run).then((found) => ({
          ...found,
          run: wanted.run!,
          crc: "",
        }));
  }

  function memberOf(wanted: CompareTarget, opened: ReadRun): MosaicMember {
    return {
      id: wanted.model,
      manifest: opened.manifest,
      manifestUrl: opened.manifestUrl,
      run: opened.run,
      manifestCrc: opened.crc,
      band: { start: 0, width: 360 },
      slot: null,
      wanted: null,
    };
  }

  /** Read a live B again, and take up its new run where it moved: a
   * forecast's next cycle, a radar window rebuilt every few minutes. An
   * unchanged run costs one revalidated read; a moved one empties B's side
   * until the new run's frame lands, as a re-opened A does. */
  function refreshLive(): void {
    const wanted = target;
    const current = member;
    if (!wanted || wanted.run !== null || !current || page.switching) return;
    const token = reading;
    readRun(wanted)
      .then((opened) => {
        if (token !== reading || target !== wanted || member !== current) return;
        if (opened.crc === current.manifestCrc) return;
        const slot = current.slot;
        deps.sessionRegistry.endMembers(current.id);
        const next = memberOf(wanted, opened);
        next.slot = slot;
        if (slot) slot.member = next;
        member = next;
        render();
        apply();
      })
      .catch(() => {
        // A failed read leaves B as it is until the next.
      });
  }

  /** Whether B would be the view on screen itself. */
  function isSelf(wanted: CompareTarget): boolean {
    return comparesWithItself(
      { model: page.selectedModelId, run: page.currentRun },
      wanted,
      page.requestedRun === null ? page.currentRun : null,
    );
  }

  /** Open the comparison with `wanted` as B. */
  function start(wanted: CompareTarget): void {
    if (!deps.pickable() || page.switching || isSelf(wanted)) return;
    if (target && targetKey(target) === targetKey(wanted)) return;
    target = wanted;
    split = SPLIT_DEFAULT;
    deps.syncUrl();
    readMember(wanted);
  }

  /** Close the comparison. */
  function stop(): void {
    if (target === null) return;
    target = null;
    teardown();
    deps.syncUrl();
  }

  // The knob: dragged, or stepped with the keys. The line beside it drags
  // too, so a viewer need not find the knob first.
  let dragging = false;
  function follow(event: PointerEvent): void {
    const box = map.getCanvas().getBoundingClientRect();
    setSplit(splitAtPointer(event.clientX, box.left, box.width));
  }
  elements.handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    dragging = true;
    elements.handle.setPointerCapture(event.pointerId);
    elements.handle.classList.add("is-dragging");
    event.preventDefault();
    follow(event);
  });
  elements.handle.addEventListener("pointermove", (event) => {
    if (dragging) follow(event);
  });
  const endDrag = (event: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    elements.handle.classList.remove("is-dragging");
    if (elements.handle.hasPointerCapture(event.pointerId)) elements.handle.releasePointerCapture(event.pointerId);
  };
  elements.handle.addEventListener("pointerup", endDrag);
  elements.handle.addEventListener("pointercancel", endDrag);
  elements.knob.addEventListener("keydown", (event) => {
    const next = splitAfterKey(split, event.key, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    setSplit(next);
  });
  elements.chipExit.addEventListener("click", () => stop());
  window.setInterval(() => {
    if (target?.run === null && isObservationModel(target.model) && !document.hidden) refreshLive();
  }, OBSERVATION_REFRESH_MS);
  map.on("resize", placeSplit);
  // B's rung follows the camera as A's does, weighed once the camera rests.
  let retierTimer: ReturnType<typeof setTimeout> | null = null;
  map.on("moveend", () => {
    if (retierTimer !== null) clearTimeout(retierTimer);
    retierTimer = setTimeout(() => {
      retierTimer = null;
      if (engaged && !page.switching) apply();
    }, RETIER_SETTLE_MS);
  });
  // A label layer made after the comparison opened (lines switched on over
  // the field) is held as soon as it is added.
  map.on("styledata", () => {
    if (engaged) holdLabels();
  });
  onLocaleChange(render);

  return {
    /** The comparison open, or asked for by the address: what `?vs=` says. */
    target: (): CompareTarget | null => target,
    /** Whether a comparison can be opened on the view on screen. */
    offered: (): boolean => deps.pickable() && !page.switching,
    start,
    stop,
    /** A's run opened (or failed to): open B beside it, or close a
     * comparison the view can no longer hold. */
    opened(): void {
      if (target === null) {
        render();
        return;
      }
      if (!deps.pickable() || isSelf(target)) {
        stop();
        return;
      }
      readMember(target);
    },
    /** A's run ended: B's sessions ended with it (the registry's members'
     * all do); its run stays read for the next open. */
    runEnded(): void {
      if (!member) return;
      member.wanted = null;
      if (member.slot) {
        deps.detachSlot(member.slot);
        member.slot.layer.setVisible(false);
      }
      emptyLines();
    },
    /** A's bundle moved (another field or level): B follows. */
    apply,
    /** A moved to another dataset: a comparison is of the view it was
     * opened on. */
    modelChanged: stop,
    /** B's slot while it holds a session, for the page's slot lists. */
    slot: (): RasterSlot | null => (member?.slot?.session ? member.slot : null),
    /** B's lines over its field while they hold a session. */
    linesSlot: (): RasterSlot | null => (lines?.session ? lines : null),
    /** The part of the contour labels traced on one side that belongs on
     * it: everything while no comparison holds the map. */
    clipLabels: (features: Feature[], keep: "left" | "right"): Feature[] => {
      if (!engaged) return keep === "left" ? features : [];
      const x = split * map.getCanvas().clientWidth;
      return clipFeaturesToSide(features, (coordinate) => map.project(coordinate).x, x, keep);
    },
    /** What an exported picture draws of the comparison: the split as a
     * fraction of the width and each side's tag; null with none open. */
    exportSides: (): { split: number; a: string; b: string } | null =>
      target !== null && engaged ? { split, a: tagTexts.a, b: tagTexts.b } : null,
    /** B's field for the pin, with its name: null while it opens, lacks
     * A's bundle or is drawn through Z-R from the other of the pair. */
    probeTarget: (): { session: VariableSession; label: string } | null => {
      const session = member?.slot?.session;
      if (!target || !session || missing || converted !== null) return null;
      const label = shortSideLabel(
        "B",
        modelLabel(target.model),
        member?.run ?? target.run,
        isObservationModel(target.model),
      );
      return { session, label };
    },
    /** B's slots holding a session, its field's and its lines', for the
     * page's slot lists. */
    slots: (): RasterSlot[] => [member?.slot, lines].filter((slot): slot is RasterSlot => !!slot?.session),
    /** B's slot made before the map's layers were, to add with them. */
    pendingSlot: (): RasterSlot | null => member?.slot ?? null,
  };
}
