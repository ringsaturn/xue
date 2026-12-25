/** The line over the capsule that says a click on the map reads a point.
 * It stands until the reader has pinned a point once, on this device; the
 * panels that open in its place cover it (`probe.css`). */

import type { MessageKey } from "../../ui/i18n/i18n";

const PINNED_KEY = "xue-pinned";

function pinnedBefore(): boolean {
  try {
    return localStorage.getItem(PINNED_KEY) === "1";
  } catch {
    return false;
  }
}

/** `linked`: the page opened on a link to a point, which shows the panel
 * itself, so this visit goes without the line. `say` writes the line and
 * keeps it in the page's language. */
export function createPinHint(
  element: HTMLElement,
  linked: boolean,
  say: (element: HTMLElement, key: MessageKey) => void,
) {
  let wanted = !linked && !pinnedBefore();

  return {
    /** `open`: a click on the map would pin a point now. */
    sync(open: boolean): void {
      const shown = wanted && open;
      if (shown) say(element, window.matchMedia("(pointer: coarse)").matches ? "pinHintTouch" : "pinHint");
      element.hidden = !shown;
    },
    /** The reader pinned a point. */
    pinned(): void {
      wanted = false;
      element.hidden = true;
      try {
        localStorage.setItem(PINNED_KEY, "1");
      } catch {
        // It still holds for this page.
      }
    },
  };
}
