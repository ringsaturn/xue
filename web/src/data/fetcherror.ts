/** The errors a read of the data root throws. Their messages are English
 * diagnostics; a page that shows one to a reader words it from the error's
 * fields (`app/errortext.ts`), so nothing under `data/` builds copy. */

/** What a failed request was for: a live pointer (a run's or a point
 * product's), the manifest one names, a STAC Item standing for either, a
 * point product's index, a run's first-frame poster. */
export type FetchedDocument = "pointer" | "manifest" | "item" | "index" | "poster";

/** A request answered with a status outside 2xx. */
export class FetchError extends Error {
  constructor(
    readonly document: FetchedDocument,
    /** The URL asked, with its `?v=`. */
    readonly url: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "FetchError";
  }
}
