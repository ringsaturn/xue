/** Every page in every language (`/ja/hrrr`, `/showcase/<id>`): the path
 * mapping the shell and the build share, the language chooser and the
 * copies the build writes. */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { FORECAST_MODEL_IDS } from "../../web/src/data/modelpaths";
import type { ShowcaseCase } from "../../web/src/features/case/showcase-catalog";
import { CLIMATE_CASE_ID } from "../../web/src/products/climate/case";
import { pagePrefix, STORM_PAGE_LOCALES } from "../../web/src/products/tc/pages";
import { SITE_ORIGIN } from "../../web/src/site/site";
import {
  caseFromPath,
  isShellPath,
  LANGUAGE_CHOOSER,
  LOCALE_CODES,
  type Locale,
  localizedPath,
  relocalizePath,
  splitLocalePath,
} from "../../web/src/site/sitepaths";
import { LOCALES, localeMessages, normalizeLocale } from "../../web/src/ui/i18n/i18n";
import {
  absolutizeUrls,
  buildSitePages,
  PAGE_SOURCES,
  pageFileName,
  renderCasePage,
  renderShowcaseList,
  sitePathTarget,
  translateMarkup,
  writeHead,
} from "../../web/tooling/sitepages";

const REPO_ROOT = resolve(__dirname, "../..");
const INDEX_HTML = readFileSync(resolve(REPO_ROOT, "web/index.html"), "utf8");
const SHOWCASE_HTML = readFileSync(resolve(REPO_ROOT, "web/showcase.html"), "utf8");
const page = (name: string) => readFileSync(resolve(REPO_ROOT, "web", name), "utf8");

describe("the language in the path", () => {
  it("has a prefix for every locale but English", () => {
    expect(LOCALE_CODES).toEqual(LOCALES.map((item) => item.code));
    expect(localizedPath("en", "/hrrr")).toBe("/hrrr");
    expect(localizedPath("ja", "/")).toBe("/ja/");
    expect(localizedPath("zh-Hant", "/showcase/x")).toBe("/zh-hant/showcase/x");
    expect(localizedPath("de", "/?type=wind#map=3/1/2")).toBe("/de/?type=wind#map=3/1/2");
  });

  it("splits a path into its language and the page, round-tripping the writer", () => {
    expect(splitLocalePath("/")).toEqual({ locale: "en", path: "/", prefixed: false });
    expect(splitLocalePath("/hrrr")).toEqual({ locale: "en", path: "/hrrr", prefixed: false });
    expect(splitLocalePath("/ja")).toEqual({ locale: "ja", path: "/", prefixed: true });
    expect(splitLocalePath("/ja/")).toEqual({ locale: "ja", path: "/", prefixed: true });
    expect(splitLocalePath("/zh-hant/showcase/x")).toEqual({ locale: "zh-Hant", path: "/showcase/x", prefixed: true });
    // Not a prefix: a storm page, a dataset, a wrong case.
    expect(splitLocalePath("/tc/2025/").locale).toBe("en");
    expect(splitLocalePath("/japan").locale).toBe("en");
    expect(splitLocalePath("/zh-Hant/").locale).toBe("en");
    for (const code of LOCALE_CODES) {
      for (const path of ["/", "/hrrr", "/showcase", "/showcase/ida-2021"]) {
        expect(splitLocalePath(localizedPath(code, path)), `${code} ${path}`).toMatchObject({ locale: code, path });
      }
    }
    expect(relocalizePath("/ja/hrrr", "de")).toBe("/de/hrrr");
    expect(relocalizePath("/ja/", "en")).toBe("/");
  });

  it("never takes a dataset's name", () => {
    for (const code of LOCALE_CODES) {
      const slug = localizedPath(code, "/").split("/")[1]!;
      expect(FORECAST_MODEL_IDS as readonly string[]).not.toContain(slug);
    }
  });

  it("knows the shell's pages from the storm and airport pages", () => {
    const ids = new Set(["hrrr"]);
    for (const path of [
      "/",
      "/showcase",
      "/showcase/ida-2021",
      "/compare",
      "/metrics",
      "/typhoon",
      "/warming",
      "/workbench",
      "/api",
      "/hrrr",
    ]) {
      expect(isShellPath(path, ids), path).toBe(true);
    }
    for (const path of ["/tc/", "/airports/rjtt", "/llms.txt", "/gfs", "/showcase/a/b"])
      expect(isShellPath(path, ids), path).toBe(false);
    expect(caseFromPath("/showcase/ida-2021")).toBe("ida-2021");
    expect(caseFromPath("/showcase/IDA")).toBeNull();
  });

  it("keeps the storm and airport pages at their five languages", () => {
    expect(STORM_PAGE_LOCALES).toEqual(["en", "zh", "zh-Hant", "ja", "ko"]);
    expect(pagePrefix("ja")).toBe("/ja");
    expect(pagePrefix("de")).toBe("");
  });
});

describe("the language chooser", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Run the chooser on `path` for a reader, returning where it sends them. */
  function choose(
    path: string,
    languages: string[],
    stored: string | null = null,
    userAgent = "Mozilla/5.0",
  ): string | null {
    const url = new URL(path, SITE_ORIGIN);
    let target: string | null = null;
    const location = {
      pathname: url.pathname,
      search: url.search,
      hash: url.hash,
      replace: (next: string) => {
        target = next;
      },
    };
    const run = new Function("location", "navigator", "localStorage", LANGUAGE_CHOOSER);
    run(location, { userAgent, languages, language: languages[0] }, { getItem: () => stored });
    return target;
  }

  it("sends a reader to their language's copy, the path, query and fragment kept", () => {
    expect(choose("/", ["ja-JP", "en"])).toBe("/ja/");
    expect(choose("/hrrr?type=wind#map=3/1/2", ["zh-TW"])).toBe("/zh-hant/hrrr?type=wind#map=3/1/2");
    expect(choose("/showcase/x", ["it", "pt-BR"])).toBe("/pt/showcase/x");
  });

  it("follows the stored choice before the browser", () => {
    expect(choose("/", ["ja"], "de")).toBe("/de/");
    expect(choose("/", ["ja"], "en")).toBeNull();
  });

  it("agrees with the shell's tag rules", () => {
    for (const tag of ["zh", "zh-CN", "zh-HK", "zh-Hant", "zh-Hans-HK", "ne-NP", "TR", "en-GB", "it", "es-419"]) {
      const locale = normalizeLocale(tag);
      const expected = locale === null || locale === "en" ? null : localizedPath(locale, "/");
      expect(choose("/", [tag]), tag).toBe(expected);
    }
  });

  it("leaves a crawler, an English reader and a prefixed page alone", () => {
    expect(choose("/", ["ja"], null, "Mozilla/5.0 (compatible; Googlebot/2.1)")).toBeNull();
    expect(choose("/", ["en-US"])).toBeNull();
    expect(choose("/ja/hrrr", ["de"])).toBeNull();
  });
});

describe("a page's copy in a language", () => {
  it("names its assets and links root-absolute", () => {
    expect(absolutizeUrls('<script src="./assets/a.js"></script><a href="./">x</a><a href="https://x/">y</a>')).toBe(
      '<script src="/assets/a.js"></script><a href="/">x</a><a href="https://x/">y</a>',
    );
  });

  it("carries the static copy and the links in its language", () => {
    const html = translateMarkup(INDEX_HTML, "ja");
    expect(html).toContain('<html lang="ja"');
    expect(html).toContain('<span class="sr-only" data-i18n="showcaseLink">過去事例</span>');
    expect(html).toMatch(/<a class="icon-button" href="\/ja\/showcase">/);
    expect(html).toMatch(/id="compare-link" href="\/ja\/compare"/);
    expect(html).toMatch(/data-i18n-aria="settingsAria" aria-label="設定"/);
    // A link outside the shell keeps its address.
    expect(html).toContain('<a href="/llms.txt">');
  });

  it("is canonical to itself with the whole hreflang set, and only English chooses", () => {
    const withChooser = INDEX_HTML.replace("<head>", "<head>\n    <script data-locale-chooser>x()</script>");
    const html = writeHead(withChooser, { path: "/hrrr", locale: "ko" });
    expect(html).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/ko/hrrr" />`);
    expect(html).toContain(`<meta property="og:url" content="${SITE_ORIGIN}/ko/hrrr" />`);
    expect(html).toContain('<meta property="og:locale" content="ko_KR" />');
    expect(html.match(/<link rel="alternate" hreflang=/g)).toHaveLength(LOCALES.length + 1);
    expect(html).toContain(`<link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}/hrrr" />`);
    expect(html).not.toContain("data-locale-chooser");
    expect(writeHead(withChooser, { path: "/hrrr", locale: "en" })).toContain("data-locale-chooser");
  });

  it("is written for every page in every language, at the path Pages serves it", () => {
    expect(pageFileName("en", "/")).toBe("index.html");
    expect(pageFileName("ja", "/")).toBe("ja/index.html");
    expect(pageFileName("zh-Hant", "/showcase/x")).toBe("zh-hant/showcase/x.html");
    const built = Object.fromEntries(
      [
        "index.html",
        "showcase.html",
        "compare.html",
        "metrics.html",
        "typhoon.html",
        "warming.html",
        "workbench.html",
        "api.html",
      ].map((name) => [name, page(name)]),
    );
    // Dated by the files each page is made from, through a stand-in for git.
    const days: Record<string, string> = {
      "web/index.html": "2026-11-20",
      "web/compare.html": "2026-11-02",
      "xuebuild/stac_prose.json": "2026-11-26",
      "web/showcase.html": "2026-11-03",
    };
    const asked: string[][] = [];
    const revised = (paths: readonly string[]) => {
      asked.push([...paths]);
      const found = paths.map((path) => days[path]).filter((day) => day !== undefined);
      return found.length === 0 ? null : found.sort().at(-1)!;
    };
    const site = buildSitePages({
      built,
      models: [{ id: "hrrr" }],
      cases: [GUADALUPE],
      catalogDay: "2026-10-28",
      revised,
    });
    // Home, one dataset, the list, one case, six other pages.
    expect(site.files).toHaveLength(LOCALES.length * 10);
    expect(new Set(site.files.map((file) => file.fileName)).size).toBe(site.files.length);
    expect(site.urls).toContain(`${SITE_ORIGIN}/ne/showcase/guadalupe-2025`);
    expect(site.urls.some((url) => /[?&](lang|case)=/.test(url))).toBe(false);
    expect(asked).toContainEqual(PAGE_SOURCES.model);
    expect(asked).toContainEqual(PAGE_SOURCES.showcase);
    expect(site.lastmod[`${SITE_ORIGIN}/ja/hrrr`]).toBe("2026-11-26");
    expect(site.lastmod[`${SITE_ORIGIN}/`]).toBe("2026-11-20");
    expect(site.lastmod[`${SITE_ORIGIN}/de/compare`]).toBe("2026-11-02");
    // No history for a page's files: no date rather than a guessed one.
    expect(site.lastmod[`${SITE_ORIGIN}/metrics`]).toBeUndefined();
    // A case's page: the later of the catalog's day and its files'.
    expect(site.lastmod[`${SITE_ORIGIN}/showcase/guadalupe-2025`]).toBe("2026-11-20");
    expect(site.lastmod[`${SITE_ORIGIN}/showcase`]).toBe("2026-11-20");
    const later = buildSitePages({ built, models: [], cases: [GUADALUPE], catalogDay: "2099-01-01", revised });
    expect(later.lastmod[`${SITE_ORIGIN}/showcase/guadalupe-2025`]).toBe("2099-01-01");
    const noHistory = buildSitePages({
      built,
      models: [{ id: "hrrr" }],
      cases: [GUADALUPE],
      catalogDay: "2026-10-28",
      revised: () => null,
    });
    expect(noHistory.lastmod[`${SITE_ORIGIN}/showcase/guadalupe-2025`]).toBe("2026-10-28");
    expect(noHistory.lastmod[`${SITE_ORIGIN}/hrrr`]).toBeUndefined();
    const compare = site.files.find((file) => file.fileName === "de/compare.html")!.source;
    expect(compare).toContain("<title>Vorhersagen vergleichen · Xue</title>");
    const source = (name: string) => site.files.find((file) => file.fileName === name)!.source;
    expect(source("ja/index.html")).toContain("<title>Xue · リアルタイムの気象モデル・レーダー・衛星</title>");
    expect(source("ja/hrrr.html")).toContain("<title>HRRR リアルタイム予報図 · Xue</title>");
    expect(source("ko/api.html")).toContain("<title>API 콘솔 · Xue</title>");
    expect(source("zh/warming.html")).toContain(`<title>${localeMessages("zh").warmingTitle} · Xue</title>`);
    expect(source("zh/warming.html")).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/zh/warming" />`);
  });

  it("gives the social card and the JSON-LD the title and description of its language", () => {
    const site = buildSitePages({
      built: Object.fromEntries(
        [
          "index.html",
          "showcase.html",
          "compare.html",
          "metrics.html",
          "typhoon.html",
          "warming.html",
          "workbench.html",
          "api.html",
        ].map((name) => [name, page(name)]),
      ),
      models: [],
      cases: [],
      catalogDay: null,
      revised: () => null,
    });
    const html = site.files.find((file) => file.fileName === "ja/compare.html")!.source;
    const ja = localeMessages("ja");
    const meta = (pattern: RegExp) => html.match(pattern)?.[1];
    expect(meta(/<meta name="description"[^>]*\scontent="([^"]*)"/)).toBe(ja.compareMetaDescription);
    expect(meta(/<meta property="og:description" content="([^"]*)"/)).toBe(ja.compareMetaDescription);
    expect(meta(/<meta name="twitter:description" content="([^"]*)"/)).toBe(ja.compareMetaDescription);
    expect(meta(/<meta property="og:title" content="([^"]*)"/)).toBe(`${ja.compareTitle} · Xue`);
    // The meta keeps its key for the shell's language switch.
    expect(html).toContain('data-i18n-content="compareMetaDescription"');
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)![1]!);
    expect(ld).toMatchObject({
      url: `${SITE_ORIGIN}/ja/compare`,
      name: `${ja.compareTitle} · Xue`,
      description: ja.compareMetaDescription,
    });
  });
});

const text = (en: string, zh: string) => ({ en, zh, ja: `${en} (ja)` });

const GUADALUPE: ShowcaseCase = {
  id: "guadalupe-2025",
  title: text("Guadalupe River flash flood, July 2025", "2025 年 7 月瓜达卢佩河山洪"),
  summary: text("Thunderstorms stalled over the Texas Hill Country.", "雷暴在得克萨斯山地停滞。"),
  modelId: "hrrr",
  model: "HRRR",
  product: "wrfsfc",
  run: "2025070400",
  runTime: "2025-07-04T00:00:00Z",
  eventTime: "2025-07-04T10:05:00Z",
  timeZone: "America/Chicago",
  forecastHours: 18,
  bbox: [-100.55, 29.0, -97.45, 31.0],
  dataBbox: [-100.55, 29.0, -97.45, 31.0],
  grid: { width: 120, height: 80 },
  variables: ["prate", "cref"],
  defaultVariable: "prate",
  manifestPath: "showcase/guadalupe-2025/manifest.json",
  manifestCrc32: "00000000",
  byteLength: 1_234_567,
  tags: ["flood"],
  markers: [
    {
      id: "hunt",
      kind: "place",
      lon: -99.3217,
      lat: 30.0699,
      time: Date.parse("2025-07-04T09:00:00Z"),
      label: text("Hunt", "亨特"),
      note: text("USGS 08165500, Guadalupe River at Hunt.", "USGS 08165500 瓜达卢佩河亨特站。"),
      sources: [{ title: "USGS 08165500", url: "https://waterdata.usgs.gov/monitoring-location/08165500/" }],
    },
  ],
};

const part = (id: string): ShowcaseCase => ({ ...GUADALUPE, id, title: text(`Haze ${id}`, `烟霾 ${id}`), markers: [] });
const LEAD: ShowcaseCase = {
  ...part("haze-lead"),
  parts: [
    { case: "haze-lead", label: text("Season smoke", "整季烟羽") },
    { case: "haze-day", label: text("One day", "一天") },
  ],
};
const CASES: ShowcaseCase[] = [LEAD, part("haze-day"), GUADALUPE];

/** A case whose frames are years: the run time and the hours are the
 * nominal axis the years are stored on, 1979 and 46 years after it. The
 * value is typed as the catalog types it, wherever that type stands. */
const YEARLY: string = "yearly";
const RECORD = {
  ...GUADALUPE,
  id: CLIMATE_CASE_ID,
  title: text("Annual mean temperature, 1979–2025", "1979–2025 年平均气温"),
  summary: text("ERA5 annual mean 2 m temperature anomaly.", "ERA5 年平均 2 米气温距平。"),
  timeline: YEARLY,
  run: "1979010100",
  runTime: "1979-01-01T00:00:00Z",
  forecastHours: 46,
  markers: [],
} as ShowcaseCase;

describe("a case's page", () => {
  it("is the viewer under the case's head, in its language", () => {
    const html = renderCasePage(INDEX_HTML, GUADALUPE, CASES, "zh");
    expect(html).toContain("<title>2025 年 7 月瓜达卢佩河山洪 · Xue</title>");
    expect(html).toContain('<meta name="description" content="雷暴在得克萨斯山地停滞。" />');
    expect(html).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/zh/showcase/guadalupe-2025" />`);
    expect(html).toContain(
      `<link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}/showcase/guadalupe-2025" />`,
    );
    expect(html).toContain('<html lang="zh-CN" data-case-opening=""');
    const graphs = [...html.matchAll(/<script type="application\/ld\+json">(\{"@context[\s\S]*?)<\/script>/g)].map(
      (match) => JSON.parse(match[1]!) as Record<string, unknown>,
    );
    expect(graphs.map((graph) => graph["@type"])).toEqual(["BreadcrumbList", "Dataset"]);
    expect(graphs[1]).toMatchObject({
      url: `${SITE_ORIGIN}/zh/showcase/guadalupe-2025`,
      temporalCoverage: "2025-07-04T00:00:00Z/2025-07-04T18:00:00Z",
    });
  });

  it("names the case's producers and licence, and its own dataset over the map", () => {
    const provenance = { licenses: ["https://example.org/licence"], producers: [{ name: "NOAA / NCEP" }] };
    const html = renderCasePage(INDEX_HTML, GUADALUPE, CASES, "zh", provenance);
    expect(html).toContain('"creator":[{"@type":"Organization","name":"NOAA / NCEP"}]');
    expect(html).toContain('"license":"https://example.org/licence"');
    expect(html).toContain('<span id="model-eyebrow">NOAA / HRRR CONUS (3 KM)</span>');
    // The site's own Dataset is the home's alone.
    expect(html).not.toContain("Xue live forecast bundles");
  });

  it("has the case panel filled in, which the shell fills again", () => {
    const html = renderCasePage(INDEX_HTML, GUADALUPE, CASES, "ja");
    expect(html).toContain('<div class="case-banner" id="case-banner">');
    expect(html).toContain('<h2 id="case-title">Guadalupe River flash flood, July 2025 (ja)</h2>');
    expect(html).toContain('<p id="case-summary">Thunderstorms stalled over the Texas Hill Country. (ja)</p>');
    expect(html).toMatch(
      /<ul class="case-markers" id="case-markers" data-i18n-aria[^>]*><li><button type="button" data-kind="place">/,
    );
    expect(html).toMatch(/<nav class="case-parts" id="case-parts" hidden[^>]*><\/nav>/);
    // The no-script note says what the map would.
    expect(html).toContain("USGS 08165500, Guadalupe River at Hunt. (ja)");
    expect(html).toContain("2025-07-04 04:00 UTC−05:00 (America/Chicago)");
  });

  it("states the years of a case whose frames are years, in place of its nominal run and hours", () => {
    const html = renderCasePage(INDEX_HTML, RECORD, [...CASES, RECORD], "en");
    const words = localeMessages("en");
    const note = html.match(/<div class="noscript-note">[\s\S]*?<\/noscript>/)![0];
    expect(note).toContain(`<dt>${words.showcaseSpanLabel}</dt><dd>1979–2025</dd>`);
    expect(note).not.toContain(`<dt>${words.showcaseRunLabel}</dt>`);
    expect(note).not.toContain(`<dt>${words.showcaseSeriesLabel}</dt>`);
    expect(note).not.toContain("46 h");
    expect(note).not.toContain("1979-01-01");
    const dataset = [...html.matchAll(/<script type="application\/ld\+json">(\{"@context[\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]!) as Record<string, unknown>)
      .find((graph) => graph["@type"] === "Dataset")!;
    expect(dataset.temporalCoverage).toBe("1979/2025");
    // Every other case keeps its run, its hours and its interval of instants.
    const other = renderCasePage(INDEX_HTML, GUADALUPE, CASES, "en");
    expect(other).toContain(`<dt>${words.showcaseRunLabel}</dt><dd>2025-07-04 00Z</dd>`);
    expect(other).toContain(`<dt>${words.showcaseRangeLabel}</dt><dd>18 h</dd>`);
    expect(other).toContain('"temporalCoverage":"2025-07-04T00:00:00Z/2025-07-04T18:00:00Z"');
  });

  it("links the other parts of its event, the open one marked", () => {
    const html = renderCasePage(INDEX_HTML, part("haze-day"), CASES, "zh-Hant");
    expect(html).toContain(
      '<a href="/zh-hant/showcase/haze-lead">整季烟羽</a><a href="/zh-hant/showcase/haze-day" aria-current="page">一天</a>',
    );
  });
});

describe("the case list", () => {
  it("carries the cards of the listed cases and their ItemList", () => {
    const html = renderShowcaseList(
      absolutizeUrls(SHOWCASE_HTML),
      CASES.filter((row) => row.id !== "haze-day"),
      "ja",
    );
    expect(html.match(/<li class="showcase-card">/g)).toHaveLength(2);
    expect(html).toContain('<a href="/ja/showcase/guadalupe-2025"');
    expect(html).toMatch(/<p id="showcase-status"[^>]* hidden>/);
    expect(html).toContain('<script type="application/ld+json" id="showcase-cases">');
    const list = JSON.parse(
      html.match(/<script type="application\/ld\+json" id="showcase-cases">(.*?)<\/script>/)![1]!,
    );
    expect(list.name).toBe(`${localeMessages("ja").showcaseHeading} · Xue`);
    expect(html).toContain(`<link rel="canonical" href="${SITE_ORIGIN}/ja/showcase" />`);
  });

  it("gives the climate record no card of its own: the list shows it as the pinned card", () => {
    const listed = [LEAD, GUADALUPE, RECORD];
    const html = renderShowcaseList(absolutizeUrls(SHOWCASE_HTML), listed, "en");
    // The other cases' cards, as without it.
    expect(html.match(/<li class="showcase-card">/g)).toHaveLength(2);
    expect(html).toContain('<a href="/showcase/guadalupe-2025"');
    expect(html).not.toContain(`<a href="/showcase/${CLIMATE_CASE_ID}"`);
    // The cases' ItemList still names its page.
    const list = JSON.parse(
      html.match(/<script type="application\/ld\+json" id="showcase-cases">(.*?)<\/script>/)![1]!,
    );
    expect(list.numberOfItems).toBe(3);
    expect(list.itemListElement.map((item: { url: string }) => item.url)).toContain(
      `${SITE_ORIGIN}/showcase/${CLIMATE_CASE_ID}`,
    );
    // A catalog of that case alone leaves the list empty for the page to fill.
    const alone = renderShowcaseList(absolutizeUrls(SHOWCASE_HTML), [RECORD], "en");
    expect(alone).not.toContain('<li class="showcase-card">');
    expect(alone).not.toMatch(/<p id="showcase-status"[^>]* hidden>/);
  });

  it("states a yearly case's span on a card, with the region still the wide fact", () => {
    const yearly = { ...RECORD, id: "another-record" } as ShowcaseCase;
    const html = renderShowcaseList(absolutizeUrls(SHOWCASE_HTML), [yearly], "en");
    const words = localeMessages("en");
    expect(html).toContain(`<div><dt>${words.showcaseSpanLabel}</dt><dd>1979–2025</dd></div>`);
    expect(html).toContain(`<div class="is-wide"><dt>${words.showcaseRegionLabel}</dt>`);
    expect(html).not.toContain(`<dt>${words.showcaseRunLabel}</dt>`);
    expect(html.match(/class="is-wide"/g)).toHaveLength(1);
  });
});

describe("the dev and preview servers", () => {
  const ids = new Set(["hrrr"]);

  it("serve every language's copy as Pages does", () => {
    expect(sitePathTarget("/", ids, true)).toBeNull();
    expect(sitePathTarget("/ja/", ids, true)).toBe("/ja/index.html");
    expect(sitePathTarget("/ja", ids, true)).toBe("/ja/index.html");
    expect(sitePathTarget("/hrrr", ids, true)).toBe("/hrrr.html");
    expect(sitePathTarget("/de/hrrr", ids, true)).toBe("/de/hrrr.html");
    expect(sitePathTarget("/showcase/x", ids, true)).toBe("/showcase/x.html");
    expect(sitePathTarget("/fr/compare", ids, true)).toBe("/fr/compare.html");
    expect(sitePathTarget("/workbench", ids, true)).toBe("/workbench.html");
    expect(sitePathTarget("/ja/warming", ids, true)).toBe("/ja/warming.html");
    expect(sitePathTarget("/tc/2025/", ids, true)).toBeNull();
    expect(sitePathTarget("/gfs", ids, true)).toBeNull();
  });

  it("serve the source pages on the dev server", () => {
    expect(sitePathTarget("/ja/hrrr", ids, false)).toBe("/index.html");
    expect(sitePathTarget("/zh/showcase/x", ids, false)).toBe("/index.html");
    expect(sitePathTarget("/zh/showcase", ids, false)).toBe("/showcase.html");
    expect(sitePathTarget("/zh/warming", ids, false)).toBe("/warming.html");
  });
});

const LOCALE_SAMPLE: Locale[] = ["en", "ne", "ar"];
describe("every locale", () => {
  it.each(LOCALE_SAMPLE)("translates the viewer's markup without a stray placeholder (%s)", (locale) => {
    expect(translateMarkup(INDEX_HTML, locale)).not.toMatch(/data-i18n="[A-Za-z0-9]+">[^<]*\{year\}/);
  });
});
