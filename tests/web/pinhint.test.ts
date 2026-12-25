import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { say } from "../../web/src/app/livecopy";
import { createPinHint } from "../../web/src/features/probe/pinhint";

let element: HTMLElement;

function pointer(coarse: boolean): void {
  vi.stubGlobal("matchMedia", () => ({ matches: coarse }));
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<p id="hint" hidden></p>';
  element = document.getElementById("hint")!;
  pointer(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("the pin hint", () => {
  it("shows only while a click would pin", () => {
    const hint = createPinHint(element, false, say);
    expect(element.hidden).toBe(true);
    hint.sync(true);
    expect(element.hidden).toBe(false);
    expect(element.textContent).toBe("Click the map to read a point's time series");
    hint.sync(false);
    expect(element.hidden).toBe(true);
  });

  it("says tap where the pointer is a finger", () => {
    pointer(true);
    createPinHint(element, false, say).sync(true);
    expect(element.textContent).toBe("Tap the map to read a point's time series");
  });

  it("goes with the first pin and stays away on the next visit", () => {
    const hint = createPinHint(element, false, say);
    hint.sync(true);
    hint.pinned();
    expect(element.hidden).toBe(true);
    hint.sync(true);
    expect(element.hidden).toBe(true);
    createPinHint(element, false, say).sync(true);
    expect(element.hidden).toBe(true);
  });

  it("is left out of a visit that opened on a point, and returns on the next", () => {
    createPinHint(element, true, say).sync(true);
    expect(element.hidden).toBe(true);
    createPinHint(element, false, say).sync(true);
    expect(element.hidden).toBe(false);
  });

  it("still goes for this page where storage is refused", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("refused");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refused");
    });
    const hint = createPinHint(element, false, say);
    hint.sync(true);
    expect(element.hidden).toBe(false);
    hint.pinned();
    hint.sync(true);
    expect(element.hidden).toBe(true);
  });
});
