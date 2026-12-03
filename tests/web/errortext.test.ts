import { describe, expect, it } from "vitest";

import { errorText, fetchErrorText, requestFailedKey } from "../../web/src/app/errortext";
import { FetchError, type FetchedDocument } from "../../web/src/data/fetcherror";

const failed = (document: FetchedDocument, status: number) =>
  new FetchError(document, "https://example.test/xue/x.json", status, `${document} request returned HTTP ${status}`);

describe("errortext", () => {
  it("keys a failed pointer or manifest request by its class and document", () => {
    expect(requestFailedKey(failed("pointer", 404))).toBe("pointerRequestFailed");
    expect(requestFailedKey(failed("manifest", 503))).toBe("manifestRequestFailed");
    for (const document of ["item", "index", "poster"] as const)
      expect(requestFailedKey(failed(document, 404))).toBeNull();
    expect(requestFailedKey(new Error("pointer request returned HTTP 404"))).toBeNull();
    expect(requestFailedKey("HTTP 404")).toBeNull();
  });

  it("words the key with the status", () => {
    expect(fetchErrorText(failed("pointer", 404))).toBe("Live pointer request returned HTTP 404");
    expect(fetchErrorText(failed("manifest", 503))).toBe("Manifest request returned HTTP 503");
    expect(fetchErrorText(failed("item", 404))).toBeNull();
  });

  it("falls back to the message, then to the generic failure", () => {
    expect(errorText(failed("manifest", 500))).toBe("Manifest request returned HTTP 500");
    expect(errorText(failed("index", 500))).toBe("index request returned HTTP 500");
    expect(errorText(new Error("unsupported manifest schema version"))).toBe("unsupported manifest schema version");
    expect(errorText("nope")).toBe("Forecast bundle failed to load");
  });
});
