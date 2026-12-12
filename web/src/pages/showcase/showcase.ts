import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./showcase.page.css";

import { isObservationModel, type PosterDescriptor, parseBundleMetadata } from "../../data/manifest";
import { fetchPoster, isPosterSupported } from "../../decode/poster";
import {
  fetchCaseManifest,
  fetchCatalog,
  listedCases,
  localizedText,
  type ShowcaseCase,
} from "../../features/case/showcase-catalog";
import { CLIMATE_CASE_ID, formatYears, splitClimateCase, yearlySpan } from "../../products/climate/case";
import { formatDifference } from "../../products/climate/format";
import { CLIMATE_RECORD } from "../../products/climate/record";
import { paintStripes, registeredScale, stripeColours } from "../../products/climate/scale";
import { FIRST_YEAR, LAST_YEAR, trendPerDecade, warmestIndices } from "../../products/climate/warming";
import { type ArchiveCatalog, TcArchive } from "../../products/tc/archive";
import { archivePagePath } from "../../products/tc/pages";
import { paintSeason } from "../../products/tc/poster";
import { buildPalette } from "../../render/palettes";
import { applyPageMeta, pageUrl } from "../../site/pagemeta";
import { dataBaseUrl, SITE_NAME } from "../../site/site";
import { casePathname } from "../../site/sitepaths";
import { bootPage } from "../../ui/boot";
import { required } from "../../ui/dom";
import { formatBytes, formatRegion, formatUtcHour } from "../../ui/format";
import { caseHref, locale, type MessageKey, onLocaleChange, shellPath, t } from "../../ui/i18n/i18n";

/**
 * The historical showcase list.
 *
 * A separate, static page: it reads the mutable catalog (`showcase/items.json`,
 * else `showcase.json`: `fetchCatalog`) and
 * renders one card per case, each linking to the case's page, the ordinary
 * viewer at `/showcase/<id>` (`/ja/showcase/<id>` in Japanese). The build
 * writes each language's copy of this page with the cards already in it
 * (`web/tooling/sitepages.ts`); the catalog read here replaces them, and they
 * stay when it cannot be read. No decoder, no map — the only heavy thing it touches is
 * each case's first-frame poster, which it paints as the card's thumbnail
 * through the same `DecompressionStream` path the viewer uses (a poster is
 * under a kilobyte, so a card costs about as much as an icon).
 *
 * Two cards are pinned ahead of the cases' and stand outside them: the
 * storm archive's, and the climate record's, which opens the warming page.
 * The record is a case of the catalog too; the list shows it once, as that
 * card, and leaves it out of the cases' own (`products/climate/case.ts`).
 */

// The page's dictionary before its first render (`i18n.ts`).
// Title and description stay the markup's, which the build wrote in the
// page's language; this keeps the canonical and the hreflang set on the
// language the page is in after a switch. A pick in the language picker
// re-renders the cards in place; the thumbnails, already painted, are
// carried over rather than fetched again.
await bootPage({ path: "/showcase", print: true });

const list = required<HTMLUListElement>("showcase-list");
const status = required<HTMLParagraphElement>("showcase-status");

function definition(label: string, value: string, wide = false): HTMLElement {
  const item = document.createElement("div");
  if (wide) item.className = "is-wide";
  const term = document.createElement("dt");
  term.textContent = label;
  const description = document.createElement("dd");
  description.textContent = value;
  item.append(term, description);
  return item;
}

/** One card. The canvas is the thumbnail's, and a card rebuilt for another
 * language takes the one already painted. */
function buildCard(
  showcaseCase: ShowcaseCase,
  canvas: HTMLCanvasElement = document.createElement("canvas"),
): { item: HTMLLIElement; canvas: HTMLCanvasElement } {
  const item = document.createElement("li");
  item.className = "showcase-card";
  const link = document.createElement("a");
  link.href = caseHref(showcaseCase.id);
  link.setAttribute("aria-label", t("showcaseCaseAria", { title: localizedText(showcaseCase.title, locale) }));

  const figure = document.createElement("div");
  figure.className = "showcase-thumb";
  canvas.setAttribute("aria-hidden", "true");
  // The dataset rides on the thumbnail, the way a contact sheet is stamped
  // rather than captioned; the case page lists its variables.
  const code = document.createElement("span");
  code.className = "showcase-code";
  code.textContent = showcaseCase.model;
  figure.append(canvas, code);

  const body = document.createElement("div");
  body.className = "showcase-body";

  const title = document.createElement("h2");
  title.textContent = localizedText(showcaseCase.title, locale);

  const summary = document.createElement("p");
  summary.className = "showcase-summary";
  summary.textContent = localizedText(showcaseCase.summary, locale);
  // The card shows two lines of it; the whole of it on hover.
  summary.title = summary.textContent;

  const facts = document.createElement("dl");
  facts.className = "showcase-facts";
  // Observations have no run cycle and no lead time: the run line is where
  // the series starts, and the range is how long it runs. A case whose
  // frames are years states the years it spans: its run time and hours are
  // the nominal axis the years are stored on.
  const observations = isObservationModel(showcaseCase.modelId);
  const years = yearlySpan(showcaseCase);
  if (showcaseCase.eventTime) facts.append(definition(t("showcaseEventLabel"), formatUtcHour(showcaseCase.eventTime)));
  if (years) facts.append(definition(t("showcaseSpanLabel"), formatYears(years)));
  else {
    facts.append(
      definition(t(observations ? "showcaseSeriesLabel" : "showcaseRunLabel"), formatUtcHour(showcaseCase.runTime)),
      definition(
        t(observations ? "showcaseSpanLabel" : "showcaseRangeLabel"),
        t("showcaseHours", { count: showcaseCase.forecastHours }),
      ),
    );
  }
  facts.append(
    definition(t("showcaseRegionLabel"), formatRegion(showcaseCase.bbox), true),
    definition(t("showcaseGridLabel"), `${showcaseCase.grid.width}×${showcaseCase.grid.height}`),
    definition(t("showcaseSizeLabel"), formatBytes(showcaseCase.byteLength)),
  );

  body.append(title, summary, facts);
  // The foot pins the play affordance to the card's bottom edge, so a row of
  // cards ends on one line however long their summaries run.
  const foot = document.createElement("div");
  foot.className = "showcase-foot";
  const play = document.createElement("span");
  play.className = "showcase-play";
  play.setAttribute("aria-hidden", "true");
  foot.append(play);
  body.append(foot);

  link.append(figure, body);
  item.append(link);
  return { item, canvas };
}

/** The storm archive's card: always the list's first, opening the storm
 * map. Its thumbnail is the season running now, every track in its
 * intensity colors (`products/tc/poster.ts`); its facts are the archive's own. */
function buildStormCard(
  catalog: ArchiveCatalog,
  canvas: HTMLCanvasElement = document.createElement("canvas"),
): { item: HTMLLIElement; canvas: HTMLCanvasElement } {
  const item = document.createElement("li");
  item.className = "showcase-card is-pinned";
  const link = document.createElement("a");
  link.href = shellPath("/typhoon");
  link.setAttribute("aria-label", t("showcaseCaseAria", { title: t("tcHistoryHeading") }));
  const seasons = catalog.seasons.map((entry) => entry.season);
  const span = seasons.length ? `${Math.min(...seasons)}–${Math.max(...seasons)}` : "";

  const figure = document.createElement("div");
  figure.className = "showcase-thumb";
  canvas.setAttribute("aria-hidden", "true");
  const code = document.createElement("span");
  code.className = "showcase-code";
  code.textContent = span;
  figure.append(canvas, code);

  const body = document.createElement("div");
  body.className = "showcase-body";
  const title = document.createElement("h2");
  title.textContent = t("tcHistoryHeading");
  const summary = document.createElement("p");
  summary.className = "showcase-summary";
  summary.textContent = t("tcHistoryIntro");
  const facts = document.createElement("dl");
  facts.className = "showcase-facts";
  facts.append(
    definition(t("tcCardSeasons"), span),
    definition(t("tcCardStorms"), String(catalog.seasons.reduce((sum, entry) => sum + entry.storms, 0))),
    definition(t("tcPageForecasts"), String(catalog.months.reduce((sum, entry) => sum + entry.records, 0))),
  );
  body.append(title, summary, facts);
  const foot = document.createElement("div");
  foot.className = "showcase-foot";
  // The tags' place holds the link to the static season pages, a sibling
  // of the card's own link (a link cannot hold another) laid over it.
  const spacer = document.createElement("span");
  const play = document.createElement("span");
  play.className = "showcase-play";
  play.setAttribute("aria-hidden", "true");
  foot.append(spacer, play);
  body.append(foot);
  link.append(figure, body);
  const browse = document.createElement("a");
  browse.className = "showcase-card-link";
  browse.href = archivePagePath(locale);
  browse.textContent = `${t("tcCardBrowse")} →`;
  item.append(link, browse);
  return { item, canvas };
}

/** The climate record's card: after the storm archive's, opening the
 * warming page. Its thumbnail is the record's 47 years as stripes in the
 * colour of each year's global mean anomaly; its facts are the record's
 * own, which ships in the page (`products/climate/record.ts`). */
function buildWarmingCard(canvas: HTMLCanvasElement = document.createElement("canvas")): {
  item: HTMLLIElement;
  canvas: HTMLCanvasElement;
} {
  const item = document.createElement("li");
  item.className = "showcase-card is-pinned";
  const link = document.createElement("a");
  link.href = shellPath("/warming");
  // The card opens the page, which is no case of the viewer: it is named
  // by the page's own title.
  link.setAttribute("aria-label", t("warmingTitle"));

  const figure = document.createElement("div");
  figure.className = "showcase-thumb";
  canvas.setAttribute("aria-hidden", "true");
  const code = document.createElement("span");
  code.className = "showcase-code";
  code.textContent = "ERA5";
  figure.append(canvas, code);

  const body = document.createElement("div");
  body.className = "showcase-body";
  const title = document.createElement("h2");
  title.textContent = t("warmingTitle");
  const summary = document.createElement("p");
  summary.className = "showcase-summary";
  summary.textContent = t("warmingCardSummary");
  summary.title = summary.textContent;
  const facts = document.createElement("dl");
  facts.className = "showcase-facts";
  const warmest = warmestIndices(CLIMATE_RECORD.global, 1)[0];
  facts.append(
    definition(t("warmingCardYears"), formatYears([FIRST_YEAR, LAST_YEAR])),
    definition(t("warmingCardWarmest"), warmest === undefined ? "" : String(FIRST_YEAR + warmest)),
    definition(t("warmingFactTrend"), formatDifference(trendPerDecade(CLIMATE_RECORD.global), 2), true),
  );
  body.append(title, summary, facts);
  const foot = document.createElement("div");
  foot.className = "showcase-foot";
  // The tags' place holds the link to the record as a case of the viewer,
  // a sibling of the card's own link laid over it, as on the storm card.
  const spacer = document.createElement("span");
  const play = document.createElement("span");
  play.className = "showcase-play";
  play.setAttribute("aria-hidden", "true");
  foot.append(spacer, play);
  body.append(foot);
  link.append(figure, body);
  const viewer = document.createElement("a");
  viewer.className = "showcase-card-link";
  viewer.href = caseHref(CLIMATE_CASE_ID);
  viewer.textContent = `${t("warmingCardViewer")} →`;
  item.append(link, viewer);
  return { item, canvas };
}

/** Paint the record's stripes into its card: the palette is the shell's own
 * for the anomaly, so a build that does not know the field leaves the
 * placeholder, as a case without a poster does. */
function paintWarmingCard(canvas: HTMLCanvasElement): void {
  const scale = registeredScale();
  if (scale === null) return;
  canvas.width = 640;
  canvas.height = 360;
  if (paintStripes(canvas, stripeColours(scale, "record"))) canvas.classList.add("is-painted");
}

/** The archive, once its catalog has loaded, and the storm card's
 * thumbnail, kept across a language switch like the cases'. */
const stormArchive = new TcArchive(dataBaseUrl());
let stormCatalog: ArchiveCatalog | null = null;
let stormCanvas: HTMLCanvasElement | null = null;

/** Paint the season running now (not the southern one already named after
 * next year), else the latest; best effort, like the posters. */
async function paintStormCard(canvas: HTMLCanvasElement, catalog: ArchiveCatalog): Promise<void> {
  const year = new Date().getUTCFullYear();
  const seasons = catalog.seasons.map((entry) => entry.season).sort((a, b) => b - a);
  const season = seasons.find((item) => item <= year) ?? seasons[0];
  if (season === undefined) return;
  const overview = await stormArchive.overview(season);
  if (!overview) return;
  canvas.width = 640;
  canvas.height = 360;
  if (paintSeason(canvas, overview)) canvas.classList.add("is-painted");
}

/** Paint one case's first frame into its card. Best effort: a card without a
 * thumbnail is still a complete card, so any failure just leaves the
 * placeholder in place. */
async function paintThumbnail(showcaseCase: ShowcaseCase, canvas: HTMLCanvasElement): Promise<void> {
  if (!isPosterSupported()) return;
  const loaded = await fetchCaseManifest(dataBaseUrl(), showcaseCase);
  // The wind bundle ships no poster, so a wind-first case falls back to
  // whichever bundle has one.
  const bundle =
    loaded.manifest.bundles.find((item) => item.variable === showcaseCase.defaultVariable && item.poster) ??
    loaded.manifest.bundles.find((item) => item.poster);
  const poster = bundle?.poster as PosterDescriptor | undefined;
  if (!poster) return;
  const url = new URL(poster.path, loaded.manifestUrl);
  url.searchParams.set("v", poster.crc32);
  const [codes, metadata] = [await fetchPoster(url.href, poster), parseBundleMetadata(poster.metadataJson)];
  const palette = buildPalette(metadata.variables[0]!);
  const context = canvas.getContext("2d");
  if (!context) return;
  canvas.width = poster.width;
  canvas.height = poster.height;
  const image = context.createImageData(poster.width, poster.height);
  for (let index = 0; index < codes.length; index += 1) {
    const entry = codes[index]! * 4;
    image.data[index * 4] = palette[entry]!;
    image.data[index * 4 + 1] = palette[entry + 1]!;
    image.data[index * 4 + 2] = palette[entry + 2]!;
    image.data[index * 4 + 3] = palette[entry + 3]!;
  }
  context.putImageData(image, 0, 0);
  canvas.classList.add("is-painted");
}

/** The cases as structured data — an ItemList of the pages they open — so
 * an indexer that ran the page sees the same list the cards show. One
 * element per load, rewritten when the cards are (a language switch): the
 * one the build wrote with the cards (`CASE_LIST_ID`), else a new one. */
const CASE_LIST_ID = "showcase-cases";
let caseListScript = document.getElementById(CASE_LIST_ID) as HTMLScriptElement | null;

function publishCaseList(cases: readonly ShowcaseCase[]): void {
  const script = caseListScript ?? document.createElement("script");
  script.type = "application/ld+json";
  script.id = CASE_LIST_ID;
  script.textContent = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "ItemList",
    "@id": `${pageUrl("/showcase", locale)}#cases`,
    name: `Historical Weather Cases · ${SITE_NAME}`,
    numberOfItems: cases.length,
    itemListElement: cases.map((showcaseCase, index) => ({
      "@type": "ListItem",
      position: index + 1,
      url: pageUrl(casePathname(showcaseCase.id), locale),
      name: localizedText(showcaseCase.title, locale),
      description: localizedText(showcaseCase.summary, locale),
    })),
  });
  if (!caseListScript) {
    caseListScript = script;
    document.head.appendChild(script);
  }
}

/** The cards the build wrote into the page: they stand until the catalog
 * replaces them, and for a reader whose catalog never loads — a crawler kept
 * off the data host above all, which finds the cases' pages through them. */
const builtCards = [...list.children];

/** The catalog once it has loaded, and each case's thumbnail canvas, so
 * the cards can be built again in another language: every case the list
 * stands for (`listed`, what the ItemList names), the ones with a card of
 * their own (`cases`), and whether the climate record is among the listed,
 * which is what its pinned card waits for. */
let listed: readonly ShowcaseCase[] = [];
let cases: readonly ShowcaseCase[] = [];
let climateListed = false;
let climateCanvas: HTMLCanvasElement | null = null;
const thumbnails = new Map<string, HTMLCanvasElement>();

/** The status line's message, kept so a language switch can say it again. */
let statusMessage: { key: MessageKey; params?: Record<string, string | number> } | null = null;

function setStatus(key: MessageKey, params?: Record<string, string | number>): void {
  statusMessage = { key, params };
  status.textContent = t(key, params);
}

function renderCards(): void {
  const cards = cases.map((showcaseCase) => ({
    showcaseCase,
    ...buildCard(showcaseCase, thumbnails.get(showcaseCase.id)),
  }));
  for (const card of cards) thumbnails.set(card.showcaseCase.id, card.canvas);
  const pinned = stormCatalog ? buildStormCard(stormCatalog, stormCanvas ?? undefined) : null;
  if (pinned) stormCanvas = pinned.canvas;
  const climate = climateListed ? buildWarmingCard(climateCanvas ?? undefined) : null;
  if (climate && climateCanvas === null) {
    climateCanvas = climate.canvas;
    paintWarmingCard(climate.canvas);
  }
  // The build's cards stand until a catalog has been read.
  const items = listed.length > 0 ? cards.map((card) => card.item) : builtCards;
  list.replaceChildren(...(pinned ? [pinned.item] : []), ...(climate ? [climate.item] : []), ...items);
  if (listed.length > 0) publishCaseList(listed);
}

async function render(): Promise<void> {
  try {
    const catalog = await fetchCatalog(dataBaseUrl());
    listed = listedCases(catalog.cases);
    const split = splitClimateCase(listed);
    cases = split.ordinary;
    climateListed = split.pinned;
    // The empty state is the cases' own: a pinned card stands outside it,
    // the record's as the storm archive's does.
    if (cases.length === 0) setStatus("showcaseEmpty");
    else status.hidden = true;
    if (listed.length === 0) return;
    renderCards();
    // Thumbnails are posters — under a kilobyte each — so the handful a
    // catalog holds can all be fetched at once.
    await Promise.allSettled(
      cases.map((showcaseCase) => paintThumbnail(showcaseCase, thumbnails.get(showcaseCase.id)!)),
    );
  } catch (error) {
    if (builtCards.length > 0) {
      console.warn("showcase catalog not loaded, the page's own cards stay", error);
      return;
    }
    status.hidden = false;
    status.classList.add("is-error");
    setStatus("showcaseLoadFailed", { message: error instanceof Error ? error.message : String(error) });
  }
}

onLocaleChange(() => {
  applyPageMeta({ path: "/showcase" });
  if (statusMessage) setStatus(statusMessage.key, statusMessage.params);
  if (listed.length > 0 || stormCatalog) renderCards();
});

void render();
// The storm card stands apart from the case catalog: it is placed when the
// archive answers, and a data root without one simply has no such card.
stormArchive
  .catalog()
  .then(async (catalog) => {
    stormCatalog = catalog;
    renderCards();
    await paintStormCard(stormCanvas!, catalog);
  })
  .catch((error: unknown) => console.warn("tc archive card not shown", error));
