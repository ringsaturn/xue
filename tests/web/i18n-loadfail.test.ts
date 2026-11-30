/** A dictionary that fails to load (`i18n.ts::loadLocale`): the French one
 * here, as a dropped connection would leave it. The page keeps the
 * language it reads in, and never blanks. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { en } from "../../web/src/ui/i18n/locales/en";
import { ja } from "../../web/src/ui/i18n/locales/ja";

vi.mock("../../web/src/ui/i18n/locales/fr", () => {
  throw new Error("offline");
});

type I18n = typeof import("../../web/src/ui/i18n/i18n");

async function freshI18n(): Promise<I18n> {
  vi.resetModules();
  return import("../../web/src/ui/i18n/i18n");
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("a dictionary that does not load", () => {
  it("leaves the page in the language it was in", async () => {
    const i18n = await freshI18n();
    await i18n.setLocale("ja");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const heard = vi.fn();
    i18n.onLocaleChange(heard);
    await expect(i18n.setLocale("fr")).resolves.toBeUndefined();
    expect(i18n.locale).toBe("ja");
    expect(i18n.htmlLang).toBe("ja");
    expect(document.documentElement.lang).toBe("ja");
    expect(i18n.t("metaWorldwide")).toBe(ja.metaWorldwide);
    expect(localStorage.getItem("xue-locale")).toBe("ja");
    expect(heard).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it("is not remembered as loaded", async () => {
    const i18n = await freshI18n();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(i18n.loadLocale("fr")).rejects.toThrow();
    await expect(i18n.loadLocale("fr")).rejects.toThrow();
    expect(i18n.localeMessages("fr")).toEqual(en);
  });

  it("reads the page's own language in English, and settles", async () => {
    localStorage.setItem("xue-locale", "fr");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const i18n = await freshI18n();
    expect(i18n.locale).toBe("fr");
    await expect(i18n.localeReady).resolves.toBeUndefined();
    expect(i18n.t("metaWorldwide")).toBe(en.metaWorldwide);
    expect(warn).toHaveBeenCalled();
  });
});
