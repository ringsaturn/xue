import { afterEach, describe, expect, it } from "vitest";

import { createLoadStatus } from "../../web/src/app/loadstatus";

function page() {
  document.body.innerHTML = `
    <p id="load-status" class="load-status"></p>
    <section id="data-card"><span id="preload-state"></span></section>
    <div id="error-panel" hidden><p id="error-message"></p></div>
    <input id="slider" type="range" />
    <button id="play"></button>
    <button id="speed"></button>
    <nav id="rail"><button data-variable="t2m"></button><button data-variable="wind"></button></nav>
    <div id="level-row"><button></button><input type="checkbox" /></div>
    <div id="field-list"><button></button></div>
    <a data-model="gfs"></a><a data-model="ecmwf"></a>
  `;
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const log: string[] = [];
  const status = createLoadStatus({
    loadStatus: get("load-status"),
    dataCard: get("data-card"),
    preloadState: get("preload-state"),
    errorPanel: get("error-panel"),
    errorMessage: get("error-message"),
    slider: get<HTMLInputElement>("slider"),
    playButton: get<HTMLButtonElement>("play"),
    speedButton: get<HTMLButtonElement>("speed"),
    levelRow: get("level-row"),
    fieldList: get("field-list"),
    modelRows: [...document.querySelectorAll<HTMLElement>("a[data-model]")],
    variableButtons: () => document.querySelectorAll<HTMLButtonElement>("#rail button"),
    resetPreloadCard: (frames) => log.push(`reset ${frames}`),
    endCaseOpening: () => log.push("endCaseOpening"),
    stopPlayback: () => log.push("stopPlayback"),
  });
  return { status, get, log };
}

function locked(): boolean[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
      "#rail button, #level-row button, #level-row input, #field-list button",
    ),
  ].map((b) => b.disabled);
}

function modelRowsDisabled(): (string | null)[] {
  return [...document.querySelectorAll("a[data-model]")].map((a) => a.getAttribute("aria-disabled"));
}

afterEach(() => {
  document.body.className = "";
  document.body.innerHTML = "";
});

describe("load status", () => {
  it("locks the switches and reads busy while loading", () => {
    const { status, get, log } = page();
    expect(status.variableButtonsDisabled).toBe(false);
    status.markLoading(161);
    expect(status.variableButtonsDisabled).toBe(true);
    expect(locked().every(Boolean)).toBe(true);
    expect(modelRowsDisabled()).toEqual(["true", "true"]);
    expect(document.body.classList.contains("is-data-loading")).toBe(true);
    expect(get("data-card").getAttribute("aria-busy")).toBe("true");
    expect(get("load-status").className).toBe("load-status is-loading");
    expect(log).toEqual(["reset 161"]);
  });

  it("reads ready and settles without touching the locks", () => {
    const { status, get } = page();
    status.markLoading(10);
    status.markDataSettled();
    status.markReady(12);
    expect(document.body.classList.contains("is-data-loading")).toBe(false);
    expect(get("data-card").getAttribute("aria-busy")).toBe("false");
    expect(get("load-status").className).toBe("load-status");
    expect(get("load-status").textContent).toContain("12");
    expect(status.variableButtonsDisabled).toBe(true);
    status.setVariableButtonsDisabled(false);
    expect(status.variableButtonsDisabled).toBe(false);
    expect(locked().some(Boolean)).toBe(false);
    expect(modelRowsDisabled()).toEqual([null, null]);
  });

  it("switches the transport as one", () => {
    const { status, get } = page();
    status.setTransportEnabled(false);
    expect([
      get<HTMLInputElement>("slider").disabled,
      get<HTMLButtonElement>("play").disabled,
      get<HTMLButtonElement>("speed").disabled,
    ]).toEqual([true, true, true]);
    status.setTransportEnabled(true);
    expect([
      get<HTMLInputElement>("slider").disabled,
      get<HTMLButtonElement>("play").disabled,
      get<HTMLButtonElement>("speed").disabled,
    ]).toEqual([false, false, false]);
  });

  it("shows an error: stops playback, unlocks, and marks the card", () => {
    const { status, get, log } = page();
    status.markLoading(10);
    status.showError("boom");
    expect(log).toEqual(["reset 10", "endCaseOpening", "stopPlayback"]);
    expect(document.body.classList.contains("is-data-loading")).toBe(false);
    expect(get("data-card").getAttribute("aria-busy")).toBe("false");
    expect(get("data-card").classList.contains("is-error")).toBe(true);
    expect(get("error-panel").hidden).toBe(false);
    expect(get("error-message").textContent).toContain("boom");
    expect(get("load-status").className).toBe("load-status is-error");
    expect(status.variableButtonsDisabled).toBe(false);
    expect(locked().some(Boolean)).toBe(false);
    status.hideError();
    expect(get("error-panel").hidden).toBe(true);
  });

  it("says a lost context without clearing the card's busy flag", () => {
    const { status, get } = page();
    status.markLoading(10);
    status.markContextLost();
    expect(document.body.classList.contains("is-data-loading")).toBe(false);
    expect(get("data-card").getAttribute("aria-busy")).toBe("true");
    expect(get("load-status").className).toBe("load-status is-error");
  });
});
