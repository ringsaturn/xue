/** The one console line a fallback from a STAC document leaves. Imports
 * nothing, so a point product's page reads it without the run readers. */

/** The documents a fallback has been reported for this page load. */
const warned = new Set<string>();

/** Report once per page load that `document` could not be read and
 * `instead` is read in its place: a fallback is otherwise invisible, and a
 * poll would repeat the same line every minute. */
export function warnFallback(document: string, error: unknown, instead: string): void {
  if (warned.has(document)) return;
  warned.add(document);
  const reason = error instanceof Error ? error.message : String(error);
  console.warn(`xue: cannot read ${document} (${reason}); reading ${instead} instead`);
}

/** Forget which fallbacks were reported (tests). */
export function resetFallbackWarnings(): void {
  warned.clear();
}
