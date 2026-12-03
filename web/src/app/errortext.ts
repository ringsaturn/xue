/** The words a page shows for a failed read. `data/` throws English
 * diagnostics; a failure the page has copy for is worded here, from the
 * error's class and fields, in the page's language at the time it is shown. */

import { FetchError, type FetchedDocument } from "../data/fetcherror";
import { type MessageKey, t } from "../ui/i18n/i18n";

/** The documents whose failed request has copy of its own. The others are
 * shown, where at all, by their diagnostic. */
const REQUEST_FAILED: Partial<Record<FetchedDocument, MessageKey>> = {
  pointer: "pointerRequestFailed",
  manifest: "manifestRequestFailed",
};

/** The message key a failed read is worded by, or null where it has none. */
export function requestFailedKey(error: unknown): MessageKey | null {
  return error instanceof FetchError ? (REQUEST_FAILED[error.document] ?? null) : null;
}

/** A failed read in the page's words, or null where it has none. */
export function fetchErrorText(error: unknown): string | null {
  const key = requestFailedKey(error);
  return key === null ? null : t(key, { status: (error as FetchError).status });
}

/** A failure for the error card: worded where it can be, else its message,
 * else the generic load failure. */
export function errorText(error: unknown): string {
  return fetchErrorText(error) ?? (error instanceof Error ? error.message : t("bundleLoadFailed"));
}
