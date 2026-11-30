// The transport: PLAY and PAUSE, the rate, and the animation-frame loop
// that steps the playhead on each frame's own hold (`playback.ts` sizes the
// holds) and sweeps the blend toward the next frame between steps. What a
// step and a blend draw is `frameselection.ts::trySelectFrame` and
// `blendFrames`.
import { t } from "../ui/i18n/i18n";
import type { PlaybackFps } from "../ui/playback";
import type { PageState } from "./pagestate";

/** What this reads off the page, at call time. */
export interface PlaybackLoopDeps {
  readonly blendFrames: (index: number, next: number, weight: number) => boolean;
  /** Whether a loop export is running: it owns the playhead meanwhile. */
  readonly loopExporting: () => boolean;
  readonly frameCount: () => number;
  readonly frameHoldMs: (index: number) => number;
  readonly hideError: () => void;
  readonly imageryMode: () => boolean;
  readonly page: Readonly<Pick<PageState, "activeFrameIndex" | "activeVariable" | "ready">> &
    Pick<PageState, "playbackFps" | "playing">;
  readonly playButton: HTMLButtonElement;
  readonly playLabel: HTMLElement;
  readonly refreshLabels: () => void;
  readonly slider: HTMLInputElement;
  readonly speedLabel: HTMLElement;
  readonly syncShadowTime: (index?: number | null) => void;
  readonly refreshThicknessLabels: () => void;
  readonly trySelectFrame: (index: number) => boolean;
}

export const PLAYBACK_FPS_KEY = "xue-playback-fps";

/** The cross-fade between frames repaints the whole map, basemap and
 * every satellite disk, on each step of the blend weight; at a display's
 * own rate that is 120 repaints a second on a ProMotion screen for a
 * sweep the eye reads as smooth at thirty. */
export const BLEND_INTERVAL_MS = 1000 / 30;

export function createPlaybackLoop(deps: PlaybackLoopDeps) {
  /** Wall-clock time one shortest-step frame holds. */
  let frameIntervalMs = 1000 / deps.page.playbackFps;

  /** The hold in force for the frame on screen — the interval scaled by that
   * frame's own forecast step. The blend sweep divides by it, so it is tracked
   * rather than recomputed. */
  let currentHoldMs = frameIntervalMs;

  /** Set once the viewer picks a speed: from then on their choice outranks the
   * per-dataset default, here and on later visits. */
  let playbackFpsChosen = false;

  let playbackFrame: number | null = null;

  let nextFrameAt = 0;

  /** When playback last moved the cross-fade between two frames. */
  let lastBlendAt = 0;

  function updateTransport(): void {
    deps.playButton.classList.toggle("is-playing", deps.page.playing);
    const transportLabel = deps.page.playing ? t("pauseAnimation") : t("playAnimation");
    deps.playButton.setAttribute("aria-label", transportLabel);
    deps.playButton.title = transportLabel;
    deps.playLabel.textContent = deps.page.playing ? "PAUSE" : "PLAY";
  }

  /** (Re)start the frame cadence on the frame now on screen, holding it for its
   * own forecast step. */
  function restartCadence(index: number): void {
    currentHoldMs = deps.frameHoldMs(index);
    nextFrameAt = performance.now() + currentHoldMs;
  }

  /** Adopt a playback rate: relabel the button and re-base the cadence so the
   * change lands on the next frame rather than after the interval the old rate
   * already scheduled. `remember` marks it as the viewer's own choice. */
  function setPlaybackFps(fps: PlaybackFps, remember: boolean): void {
    deps.page.playbackFps = fps;
    frameIntervalMs = 1000 / fps;
    deps.speedLabel.textContent = `${fps} FPS`;
    if (deps.page.playing) restartCadence(deps.page.activeFrameIndex ?? Number(deps.slider.value));
    if (!remember) return;
    playbackFpsChosen = true;
    try {
      localStorage.setItem(PLAYBACK_FPS_KEY, String(fps));
    } catch {
      // Preference just won't persist.
    }
  }

  function stopPlayback(): void {
    deps.page.playing = false;
    if (playbackFrame !== null) {
      window.cancelAnimationFrame(playbackFrame);
      playbackFrame = null;
    }
    updateTransport();
    // Playback throttles the labels; the frame it stopped on gets them now.
    deps.refreshLabels();
    deps.refreshThicknessLabels();
    deps.syncShadowTime();
  }

  function advancePlayback(timestamp: number): void {
    playbackFrame = null;
    if (!deps.page.playing || (!deps.page.activeVariable && !deps.imageryMode())) return;
    if (timestamp >= nextFrameAt) {
      // Until a frame of this session is on screen there is nothing to advance
      // from: hold on the pending frame instead of walking the slider forward.
      // Advancing here spun the playhead at rAF rate ahead of the decoder, and
      // once the plane cache was eviction-bound (13 resident frames of a
      // 120-frame loop on sflux) the sweep could never land on a still-cached
      // plane — playback never showed a single frame while decodes churned.
      const next =
        deps.page.activeFrameIndex === null
          ? Number(deps.slider.value)
          : (deps.page.activeFrameIndex + 1) % deps.frameCount();
      const shown = deps.trySelectFrame(next);
      if (shown) {
        // Under one hold late is normal rAF quantization: keep the fixed
        // cadence so playback averages exactly the selected rate. Later than
        // that was a decode/network stall — re-base so the following frame
        // waits its whole hold instead of a leftover fraction of one.
        const elapsedHold = currentHoldMs;
        currentHoldMs = deps.frameHoldMs(next);
        nextFrameAt = timestamp - nextFrameAt < elapsedHold ? nextFrameAt + currentHoldMs : timestamp + currentHoldMs;
      }
      // When the frame is still decoding, hold the current image; the decode
      // completion will pull playback forward without touching opacity.
      lastBlendAt = timestamp;
    } else if (!deps.imageryMode() && timestamp - lastBlendAt >= BLEND_INTERVAL_MS - 1) {
      // A millisecond of slack keeps a 60 Hz display on every other frame
      // rather than skipping to every third on rAF jitter.
      lastBlendAt = timestamp;
      blendTowardNext(timestamp);
    }
    playbackFrame = window.requestAnimationFrame(advancePlayback);
  }

  /** Between frame steps, sweep the shader blend weight toward the
   * next frame's plane so playback reads as continuous motion. Skipped across
   * the loop seam (last -> first frame is a restart, not a transition) and
   * whenever either plane is not decoded yet — the current image just holds.
   *
   * Wind blends like every other field: its codes mix linearly, and taking the
   * magnitude after the mix is a blend of the two wind vectors rather than of
   * two speeds. */
  function blendTowardNext(timestamp: number): void {
    if (deps.page.activeFrameIndex === null) return;
    const next = deps.page.activeFrameIndex + 1;
    if (next >= deps.frameCount()) return;
    deps.blendFrames(deps.page.activeFrameIndex, next, 1 - (nextFrameAt - timestamp) / currentHoldMs);
  }

  function startPlayback(): void {
    if (
      (!deps.page.activeVariable && !deps.imageryMode()) ||
      deps.slider.disabled ||
      deps.page.playing ||
      !deps.page.ready ||
      deps.loopExporting()
    )
      return;
    deps.hideError();
    deps.page.playing = true;
    restartCadence(deps.page.activeFrameIndex ?? Number(deps.slider.value));
    updateTransport();
    deps.syncShadowTime();
    playbackFrame = window.requestAnimationFrame(advancePlayback);
  }

  return {
    updateTransport,
    restartCadence,
    setPlaybackFps,
    stopPlayback,
    startPlayback,
    /** Wall-clock time one shortest-step frame holds. */
    get frameIntervalMs() {
      return frameIntervalMs;
    },
    /** Whether the viewer picked the rate (`setPlaybackFps` with `remember`). */
    get fpsChosen() {
      return playbackFpsChosen;
    },
  };
}
