// The data card's download readout: the frame count, a bar of cells
// filling with the bytes in, the percentage and the state line.
import { formatBytes } from "../ui/format";
import { say } from "./livecopy";

/** What this reads off the page, at call time. */
export interface PreloadCardDeps {
  readonly dataCard: HTMLElement;
  readonly dataCardIndex: HTMLElement;
  readonly preloadBytes: HTMLOutputElement;
  readonly preloadFormat: HTMLOutputElement;
  readonly preloadFrames: HTMLOutputElement;
  readonly preloadPercent: HTMLOutputElement;
  readonly preloadSegments: HTMLElement;
  readonly preloadState: HTMLElement;
}

/** The data card's progress bar is a row of cells, one per frame — but the
 * bar is a couple of hundred pixels wide and the cells are a grid with a
 * pixel between them, so past this many the gaps alone are wider than the
 * card and nothing is drawn at all. A long axis (a seasonal run is 1092
 * frames) fills a fixed number of cells proportionally instead; the frame
 * count itself is read beside the bar. */
export const PRELOAD_SEGMENT_LIMIT = 120;

export function createPreloadCard(deps: PreloadCardDeps) {
  function buildPreloadSegments(total: number): void {
    const cells = Math.max(1, Math.min(total, PRELOAD_SEGMENT_LIMIT));
    deps.preloadSegments.replaceChildren();
    deps.preloadSegments.style.setProperty("--frame-count", String(cells));
    for (let index = 0; index < cells; index += 1) {
      deps.preloadSegments.append(document.createElement("i"));
    }
    deps.preloadSegments.setAttribute("aria-valuemax", String(cells));
  }

  function resetPreloadCard(total: number): void {
    deps.dataCard.classList.remove("is-complete", "is-error");
    deps.dataCardIndex.textContent = `${total}F`;
    buildPreloadSegments(total);
    updateDownloadProgress(0, 1);
    deps.preloadFrames.value = `0 / ${total}`;
    deps.preloadFormat.value = "--";
    say(deps.preloadState, "awaitingManifest");
  }

  function updateDownloadProgress(bytes: number, total: number): void {
    const fraction = total === 0 ? 0 : Math.min(1, bytes / total);
    const segments = deps.preloadSegments.children.length;
    const filled = Math.floor(fraction * segments);
    deps.preloadBytes.value = formatBytes(bytes);
    deps.preloadPercent.value = `${Math.round(fraction * 100)}%`;
    deps.preloadSegments.setAttribute("aria-valuenow", String(filled));
    [...deps.preloadSegments.children].forEach((segment, index) => {
      segment.classList.toggle("is-loaded", index < filled);
    });
  }

  return {
    buildPreloadSegments,
    resetPreloadCard,
    updateDownloadProgress,
  };
}
