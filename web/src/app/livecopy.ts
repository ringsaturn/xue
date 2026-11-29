// Long-lived status copy: an element that shows a message keeps its key,
// so a locale switch rewrites it in place (`say`, `resayAll`).
import { t, type MessageKey } from "../ui/i18n/i18n";

/** Status copy that stays up for a long time — the load status, the data
 * card's state line, the run stamp before a manifest, the error hint — is
 * written through here so that a language switch can say it again in the
 * new language: each element remembers the message it is showing. A stamp
 * that is not a message (a date, a copied-notice restore) goes through
 * `sayText`, which forgets the message. */
const liveCopy = new Map<HTMLElement, () => string>();

export function say(element: HTMLElement, key: MessageKey, params?: Record<string, string | number>): void {
  const speak = () => t(key, params);
  // The markup's own key was the pre-JS copy; from here on the element is
  // this registry's, and the static pass must not write over it again.
  delete element.dataset.i18n;
  liveCopy.set(element, speak);
  element.textContent = speak();
}

export function sayText(element: HTMLElement, text: string): void {
  delete element.dataset.i18n;
  liveCopy.delete(element);
  element.textContent = text;
}

/** Write every element's message again, in the language now in force. */
export function resayAll(): void {
  for (const [element, speak] of liveCopy) element.textContent = speak();
}
