// The page's loading and error state as the visitor sees it: the status
// line under the transport, the data card's busy flag and the body's
// loading class, the error card, and which controls are locked while a run
// or a field opens. One place, so an open, a field switch and a failure all
// leave the same controls in the same state.
import { say, sayText } from "./livecopy";

/** On a local server an error usually means the data was never built, and
 * the card says how to (`errorHint`); a reader of the site can do nothing
 * with that. */
const ON_LOCAL_SERVER = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

/** What this reads off the page, at call time. */
export interface LoadStatusDeps {
  readonly loadStatus: HTMLElement;
  readonly dataCard: HTMLElement;
  readonly preloadState: HTMLElement;
  readonly errorPanel: HTMLElement;
  readonly errorMessage: HTMLElement;
  readonly slider: HTMLInputElement;
  readonly playButton: HTMLButtonElement;
  readonly speedButton: HTMLButtonElement;
  readonly levelRow: HTMLElement;
  readonly fieldList: HTMLElement;
  readonly modelRows: readonly HTMLElement[];
  /** The rail's bundle tiles, read live: tiles are written as runs open. */
  readonly variableButtons: () => Iterable<HTMLButtonElement>;
  readonly resetPreloadCard: (frames: number) => void;
  readonly endCaseOpening: () => void;
  /** Lazy: the playback loop is built after this. */
  readonly stopPlayback: () => void;
}

export function createLoadStatus(deps: LoadStatusDeps) {
  /** Whether the layer switches are locked, so a tile built while a run is
   * still loading opens in the same state as the ones already on the rail. */
  let variableButtonsDisabled = false;

  function setVariableButtonsDisabled(disabled: boolean): void {
    variableButtonsDisabled = disabled;
    for (const button of deps.variableButtons()) button.disabled = disabled;
    for (const row of deps.modelRows) {
      if (disabled) row.setAttribute("aria-disabled", "true");
      else row.removeAttribute("aria-disabled");
    }
    for (const button of deps.levelRow.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input"))
      button.disabled = disabled;
    for (const button of deps.fieldList.querySelectorAll("button")) button.disabled = disabled;
  }

  /** The slider, play and speed buttons. Enable them before starting
   * playback: the loop will not run on a disabled slider. */
  function setTransportEnabled(enabled: boolean): void {
    deps.slider.disabled = !enabled;
    deps.playButton.disabled = !enabled;
    deps.speedButton.disabled = !enabled;
  }

  /** The data is in hand, or will not come: the page stops reading busy. */
  function markDataSettled(): void {
    document.body.classList.remove("is-data-loading");
    deps.dataCard.setAttribute("aria-busy", "false");
  }

  /** A run or a field is being read: the switches lock, the page reads
   * busy, and the data card starts over at `frames` cells. */
  function markLoading(frames: number): void {
    setVariableButtonsDisabled(true);
    document.body.classList.add("is-data-loading");
    deps.dataCard.setAttribute("aria-busy", "true");
    deps.resetPreloadCard(frames);
    say(deps.loadStatus, "readingData");
    deps.loadStatus.className = "load-status is-loading";
  }

  /** The status line reads ready with the frame count of what is on screen. */
  function markReady(count: number): void {
    say(deps.loadStatus, "framesReady", { count });
    deps.loadStatus.className = "load-status";
  }

  /** The WebGL context cannot be kept: the status line says so. */
  function markContextLost(): void {
    document.body.classList.remove("is-data-loading");
    say(deps.loadStatus, "webglLost");
    deps.loadStatus.className = "load-status is-error";
  }

  function showError(message: string): void {
    deps.endCaseOpening();
    deps.stopPlayback();
    markDataSettled();
    deps.dataCard.classList.add("is-error");
    say(deps.preloadState, "dataInterrupted");
    if (ON_LOCAL_SERVER) say(deps.errorMessage, "errorHint", { message });
    else sayText(deps.errorMessage, message);
    deps.errorPanel.hidden = false;
    say(deps.loadStatus, "loadFailed");
    deps.loadStatus.className = "load-status is-error";
    setVariableButtonsDisabled(false);
  }

  function hideError(): void {
    deps.errorPanel.hidden = true;
  }

  return {
    get variableButtonsDisabled() {
      return variableButtonsDisabled;
    },
    setVariableButtonsDisabled,
    setTransportEnabled,
    markDataSettled,
    markLoading,
    markReady,
    markContextLost,
    showError,
    hideError,
  };
}
