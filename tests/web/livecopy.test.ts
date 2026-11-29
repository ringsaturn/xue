import { describe, expect, it } from "vitest";

import { t } from "../../web/src/ui/i18n/i18n";
import { resayAll, say, sayText } from "../../web/src/app/livecopy";

describe("live copy", () => {
  it("says a message again after the element was written over", () => {
    const element = document.createElement("p");
    element.dataset.i18n = "loadFailed";
    say(element, "loadFailed");
    expect(element.textContent).toBe(t("loadFailed"));
    expect(element.dataset.i18n).toBeUndefined();
    element.textContent = "stale";
    resayAll();
    expect(element.textContent).toBe(t("loadFailed"));
  });

  it("forgets the message once plain text is written", () => {
    const element = document.createElement("p");
    say(element, "loadFailed");
    sayText(element, "2026-11-29 10:00");
    resayAll();
    expect(element.textContent).toBe("2026-11-29 10:00");
  });
});
