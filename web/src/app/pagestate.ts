// What the viewer page has loaded and is showing, as one object the
// controllers read through their `Deps.page` instead of a getter each.
// `ViewState` (viewstate.ts) is what the visitor chose; this is what the
// page made of it: the run, the sessions, the playhead and the page's own
// lifecycle flags. `main.ts` owns the one instance and writes it; a
// controller is handed the fields it reads as a `Pick` and reads them at
// the point of use, never copying one out.

import type {
  BundleMetadata,
  BundleVariable,
  ForecastBundleId,
  ForecastManifest,
  ForecastModelId,
} from "../data/manifest";
import type { ShowcaseCase, ShowcasePart } from "../features/case/showcase-catalog";
import type { BasemapStyle } from "../map/basemap";
import type { PlaybackFps } from "../ui/playback";
import type { TimelinePlan } from "../ui/timeline";
import type { MosaicMember } from "./rasterslot";
import type { VariableSession } from "./session";

export interface PageState {
  /** Playback pacing (the ladder and the per-frame dwell live in
   * playback.ts). The rate is user-adjustable from the transport's speed
   * button because a dataset's loop length varies by two orders of
   * magnitude: a 240-hour run is 161 frames, a showcase case can be a
   * couple of dozen. */
  playbackFps: PlaybackFps;
  /** The basemap style the map currently carries, as built — what
   * `syncBasemapStyle` diffs the next build against. */
  appliedBasemapStyle: BasemapStyle;
  /** Set once the style has loaded. `map.isStyleLoaded()` is not that: it
   * also waits for every tile in flight, so it is false after each pan,
   * which is exactly when the labels are asked to come back. */
  mapStyleReady: boolean;
  /** Whether the slot layers are on the map yet (`ensureLayers`). */
  layersAdded: boolean;

  manifest: ForecastManifest | null;
  /** Absolute URL the manifest was loaded from; artifact paths resolve
   * against it. */
  manifestUrl: string | null;
  /** Run id from the latest.json live pointer, e.g. "2026081600". */
  currentRun: string | null;
  /** The crc of the live manifest on screen, off the pointer that named it
   * — what the pointer poll compares against; null for a case. */
  currentManifestCrc: string | null;
  metadata: BundleMetadata | null;
  /** The mosaic on screen (a `FORECAST_MODELS` entry with `mosaic`), or
   * null for an ordinary dataset. `primary` is the member whose run is
   * `manifest`, and whose session is `activeSession`. */
  mosaic: { members: MosaicMember[]; primary: ForecastModelId } | null;

  /** Shareable URL entry (e.g. /ecmwf?type=wind) picks the initial model
   * and layer; a missing or unrecognized one falls back to the default. */
  selectedModelId: ForecastModelId;
  /** The primary bundle: the fill's, or the lines' when nothing is
   * filled. */
  selectedVariableId: ForecastBundleId;
  /** Showcase case named by the path (`/showcase/<id>`): a past run
   * cropped to one weather event. A case pins its own dataset and run, so
   * while one is open the model switch is hidden, the live pointer is never
   * read, and the new-run poll is off — everything below the manifest is
   * the ordinary viewer. This is the case to open: the link's, then
   * whichever an embedding page switched to in place (`embedOpenCase`). */
  requestedCaseId: string | null;
  /** The cycle the live view is pinned to (`?run=`, the run picker), or
   * null for the live run. Only a forecast's run is pinned; a pinned run
   * stays on screen when a newer one goes live, until the bucket stops
   * keeping it (`runpicker.ts`). Never set while a case is open. */
  requestedRun: string | null;
  activeCase: ShowcaseCase | null;
  /** The parts of the event the open case is one part of, when it is. */
  activeCaseParts: ShowcasePart[] | null;

  activeSession: VariableSession | null;
  activeVariable: BundleVariable | null;
  activeFrameIndex: number | null;
  /** The frame the timeline points at, which is not the one on screen
   * while its planes are still decoding. A retry aims here rather than at
   * `activeFrameIndex`: re-requesting the displayed frame would walk the
   * readout backwards under a scrub that has not landed yet. */
  requestedFrameIndex: number | null;
  /** The track's geometry for the axis on screen: which frames carry a
   * tick and how the strip under them is divided (`timeline.ts`).
   * Recomputed whenever the axis, the track's width, the locale or the
   * display zone changes — the last two because the strip's segments are
   * months, and which month an instant falls in is a question about a
   * zone. */
  timeline: TimelinePlan;
  /** Bumped whenever the frames asked for go stale; a decode answered
   * under an older one is dropped. */
  generation: number;
  playing: boolean;
  ready: boolean;
  /** Set while `activateVariable` swaps the primary session. The rail,
   * the level row, the field and model sheets and the polls all refuse a
   * new switch or a re-open meanwhile, so it lives here where each of them
   * already reads the page. */
  switching: boolean;
  /** Where the next open puts the playhead; `hold` keeps the map's picture
   * through the open (`detachSlot`), for a case an embedding page steps on
   * to. Written by whoever asks for the re-open (the run poll, an embedding
   * page) and taken once by the open, so it lives on the page both see. */
  resume: { validTime: number; atEnd: boolean; playing: boolean; hold?: boolean } | null;
}
