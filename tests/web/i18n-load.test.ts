/** The dictionaries load on demand (`i18n.ts::loadLocale`): English is
 * bundled, the page's own language is fetched as the module evaluates and
 * every other one when it is picked. Each test reads a fresh copy of the
 * module, so what one loads the next has not. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ALL_MESSAGES } from "../../web/src/ui/i18n/alllocales";
import { en } from "../../web/src/ui/i18n/locales/en";
import { ja } from "../../web/src/ui/i18n/locales/ja";
import { ko } from "../../web/src/ui/i18n/locales/ko";
import { zh } from "../../web/src/ui/i18n/locales/zh";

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

describe("the page's own dictionary", () => {
  it("reads English until it is in, then the page's language", async () => {
    localStorage.setItem("xue-locale", "ja");
    const i18n = await freshI18n();
    expect(i18n.locale).toBe("ja");
    expect(i18n.t("metaWorldwide")).toBe(en.metaWorldwide);
    await i18n.localeReady;
    expect(i18n.t("metaWorldwide")).toBe(ja.metaWorldwide);
  });

  it("is ready at once for an English page", async () => {
    const i18n = await freshI18n();
    expect(i18n.locale).toBe("en");
    await i18n.localeReady;
    expect(i18n.t("metaWorldwide")).toBe(en.metaWorldwide);
  });
});

describe("switching languages", () => {
  it("swaps the dictionary only once the new one is in", async () => {
    const i18n = await freshI18n();
    await i18n.localeReady;
    const heard = vi.fn();
    i18n.onLocaleChange(heard);
    const switching = i18n.setLocale("zh");
    expect(i18n.locale).toBe("en");
    expect(heard).not.toHaveBeenCalled();
    await switching;
    expect(i18n.locale).toBe("zh");
    expect(i18n.htmlLang).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(i18n.t("metaWorldwide")).toBe(zh.metaWorldwide);
    expect(heard).toHaveBeenCalledOnce();
  });

  it("lands on the latest pick, whichever load finishes first", async () => {
    const i18n = await freshI18n();
    await i18n.localeReady;
    const heard = vi.fn();
    i18n.onLocaleChange(heard);
    await Promise.all([i18n.setLocale("ja"), i18n.setLocale("ko")]);
    expect(i18n.locale).toBe("ko");
    expect(i18n.t("metaWorldwide")).toBe(ko.metaWorldwide);
    expect(heard).toHaveBeenCalledOnce();
  });

  it("goes back to English without a load", async () => {
    const i18n = await freshI18n();
    await i18n.setLocale("ja");
    await i18n.setLocale("en");
    expect(i18n.locale).toBe("en");
    expect(i18n.t("metaWorldwide")).toBe(en.metaWorldwide);
  });
});

describe("every language", () => {
  it("loads the dictionary its module carries", async () => {
    const i18n = await freshI18n();
    for (const { code } of i18n.LOCALES) {
      await i18n.loadLocale(code);
      expect(i18n.localeMessages(code), code).toEqual(ALL_MESSAGES[code]);
    }
  });

  it("reads English from localeMessages for one not loaded", async () => {
    const i18n = await freshI18n();
    expect(i18n.localeMessages("ko")).toEqual(en);
  });
});
