/** The live block of a static airport page: the newest METAR raw and
 * decoded, the day's observed high and low on the airport's clock, the
 * current TAF with its groups, and the last 24 hours as a table. One pointer, one index and one range read of the station's line
 * (`docs/airport.md` §1), through the shell's own reader.
 *
 * The page is complete without it: everything here is progressive, and a
 * failure leaves the page's static text with a one-line note. The words
 * come from the page (`#live-config`), so this module carries no
 * translations. Values read in the viewer's units (`units.ts`). Once the
 * reports are in (or are not), it hands the page to the model forecast
 * (`models.ts`), loaded only then. */

import { dataBaseUrl } from "../../site/site";
import { convertTemperature, formatPressure, formatTemperature, UNIT_LABELS, units } from "../../ui/units";
import { fetchAirportIndex, fetchAirportStation } from "../stations/fetch";
import { formatClouds, formatVisibility, formatWindGust } from "../stations/observations";
import type { AirportStationHistory, Metar, Taf, TafPeriod } from "../stations/schema";
import {
  type AirportClimate,
  type DayClimate,
  type DayPoint,
  dayClimate,
  dayPoints,
  rankSentence,
  renderDayChart,
  renderYearChart,
  windowDates,
} from "./climate";
import { drawFitted } from "./fit";
import {
  fill,
  HISTORY_ELEMENT_ID,
  LIVE_CONFIG_ID,
  LIVE_ELEMENT_ID,
  type LiveConfig,
  MODELS_ELEMENT_ID,
  YEAR_ELEMENT_ID,
} from "./pages";
import { type DayExtremes, dayExtremes, localDay } from "./today";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function clock(config: LiveConfig, withDay: boolean): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(config.lang, {
    timeZone: config.tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(withDay ? { month: "short", day: "numeric" } : {}),
  });
}

function ago(config: LiveConfig, time: string, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - Date.parse(time)) / 60000));
  return minutes < 120
    ? fill(config.words.minutesAgo, { n: minutes })
    : fill(config.words.hoursAgo, { n: Math.round(minutes / 60) });
}

/** Label and value; a `wide` one takes two columns where there are four.
 * A value breaks only at its separators. */
function rows(entries: readonly (readonly [string, string | null, "wide"?])[]): string {
  return entries
    .filter((entry): entry is readonly [string, string, "wide"?] => entry[1] !== null)
    .map(
      ([label, value, wide]) =>
        `<div${wide ? ' class="wide"' : ""}><dt>${escapeHtml(label)}</dt><dd>${value
          .split(" · ")
          .map((part) => `<span>${escapeHtml(part)}</span>`)
          .join(" · ")}</dd></div>`,
    )
    .join("");
}

/** The decimals the page's temperatures are written with: none where the
 * airport reports whole degrees, nor in °F, a finer unit. */
function precision(metars: readonly Metar[]): number {
  const whole = metars.every((metar) =>
    [metar.t, metar.td].every((value) => value === null || Number.isInteger(value)),
  );
  return whole || units.temperature === "F" ? 0 : 1;
}

function category(value: string | null): string {
  return value ? `<span class="category" data-category="${escapeHtml(value)}">${escapeHtml(value)}</span>` : "—";
}

function latest(config: LiveConfig, metar: Metar, decimals: number, nowMs: number): string {
  const w = config.words;
  const when = new Intl.DateTimeFormat(config.lang, {
    timeZone: config.tz,
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "short",
  }).format(Date.parse(metar.time));
  const facts = rows([
    [w.temperature, metar.t === null ? null : formatTemperature(metar.t, decimals)],
    [w.dewPoint, metar.td === null ? null : formatTemperature(metar.td, decimals)],
    [w.wind, formatWindGust(metar.wd, metar.ws, metar.gust)],
    [w.visibility, formatVisibility(metar.vis)],
    [w.pressure, metar.qnh === null ? null : `QNH ${formatPressure(metar.qnh, 0)}`],
    [w.clouds, formatClouds(metar.cloud), "wide"],
    [w.weather, metar.wx],
  ]);
  return `<h2>${escapeHtml(w.latest)}</h2>
    <p class="note">${escapeHtml(when)} · ${escapeHtml(ago(config, metar.time, nowMs))} · ${category(metar.category)}</p>
    <pre class="raw">${escapeHtml(metar.raw)}</pre>
    <dl class="facts">${facts}</dl>`;
}

/** The day's section: its extremes, and once the climate is read, the
 * newest report's standing and the day's line over the usual range. */
export function renderToday(
  config: LiveConfig,
  metars: readonly Metar[],
  nowMs: number,
  climate: AirportClimate | null = null,
  width?: number,
): string {
  const extremes = dayExtremes(metars, config.tz, nowMs);
  if (extremes === null) return "";
  const w = config.words;
  const at = clock(config, false);
  const decimals = precision(metars);
  if (climate !== null && config.climate !== null) {
    const points = dayPoints(metars, config.tz, extremes.day);
    const usual = dayClimate(climate, extremes.day, points);
    if (usual !== null) return usualToday(config, extremes, points, usual, climate.quantiles, decimals, width);
  }
  const facts = rows([
    [w.high, `${formatTemperature(extremes.high.t, decimals)} · ${at.format(Date.parse(extremes.high.time))}`],
    [w.low, `${formatTemperature(extremes.low.t, decimals)} · ${at.format(Date.parse(extremes.low.time))}`],
  ]);
  return `<h2>${escapeHtml(w.today)}</h2><dl class="facts">${facts}</dl>
    <p class="note">${escapeHtml(fill(w.todayNote, { n: extremes.reports, since: extremes.day }))}</p>`;
}

function usualToday(
  config: LiveConfig,
  extremes: DayExtremes,
  points: readonly DayPoint[],
  usual: DayClimate,
  quantiles: readonly number[],
  decimals: number,
  width: number | undefined,
): string {
  const w = config.words;
  const { start, end } = config.climate!;
  const at = clock(config, false);
  const newest = points.at(-1)!;
  const sentence =
    usual.rank === null
      ? ""
      : rankSentence(w, usual.rank, {
          time: at.format(Date.parse(newest.time)),
          value: formatTemperature(newest.t, 0),
          n: String(end - start + 1),
        });
  const chart = renderDayChart({
    bands: usual.bands,
    quantiles,
    points,
    convert: convertTemperature,
    ...(width === undefined ? {} : { width }),
    label: escapeHtml(`${w.temperature} ${UNIT_LABELS.temperature[units.temperature]}`),
  });
  const key = (name: string, label: string) => `<li><i class="${name}"></i>${escapeHtml(label)}</li>`;
  const facts = rows([
    [w.highSoFar, `${formatTemperature(extremes.high.t, decimals)} · ${at.format(Date.parse(extremes.high.time))}`],
    [w.lowSoFar, `${formatTemperature(extremes.low.t, decimals)} · ${at.format(Date.parse(extremes.low.time))}`],
    [w.climateHigh, usual.high === null ? null : formatTemperature(usual.high, units.temperature === "F" ? 0 : 1)],
    [w.climateLow, usual.low === null ? null : formatTemperature(usual.low, units.temperature === "F" ? 0 : 1)],
  ]);
  const [fewest, most] = usual.count;
  const note = fill(w.climateNote, {
    ...windowDates(extremes.day, config.lang),
    start,
    end,
    n: fewest === most ? most : `${fewest}–${most}`,
  });
  return `<h2>${escapeHtml(w.today)}</h2>${sentence ? `<p class="standing">${escapeHtml(sentence)}</p>` : ""}${chart}
    <ul class="ckey">${key("today", w.climateToday)}${key("median", w.climateMedian)}${key("inner", "25%–75%")}${key("outer", "10%–90%")}</ul>
    <dl class="facts">${facts}</dl>
    <p class="note">${escapeHtml(note)}</p>`;
}

/** A value without the unit its column's head names. One in another unit (a
 * visibility under a kilometre, in metres) keeps it. */
function bare(text: string | null, unit: string): string {
  return text === null ? "—" : escapeHtml(text.replace(` ${unit}`, ""));
}

/** The table of the window's reports. */
export function renderHistory(config: LiveConfig, metars: readonly Metar[]): string {
  const w = config.words;
  const at = clock(config, false);
  const unit = {
    temperature: UNIT_LABELS.temperature[units.temperature],
    wind: UNIT_LABELS.wind[units.wind],
    distance: UNIT_LABELS.distance[units.distance],
    pressure: UNIT_LABELS.pressure[units.pressure],
  };
  const head = (short: string, full: string, symbol: string) =>
    `<th title="${escapeHtml(full)}">${escapeHtml(short)}<small>${escapeHtml(symbol)}</small></th>`;
  const temperature = (value: number | null) =>
    bare(value === null ? null : formatTemperature(value, 0), unit.temperature);
  const body = metars
    .map(
      (metar) =>
        `<tr><td>${escapeHtml(at.format(Date.parse(metar.time)))}</td><td>${temperature(metar.t)}</td><td>${temperature(metar.td)}</td><td>${bare(formatWindGust(metar.wd, metar.ws, metar.gust), unit.wind)}</td><td>${bare(formatVisibility(metar.vis), unit.distance)}</td><td>${bare(metar.qnh === null ? null : formatPressure(metar.qnh, 0), unit.pressure)}</td><td>${category(metar.category)}</td></tr>`,
    )
    .join("");
  const columns = [
    head(w.columns.temperature, w.temperature, unit.temperature),
    head(w.columns.dewPoint, w.dewPoint, unit.temperature),
    head(w.columns.wind, w.wind, unit.wind),
    head(w.columns.visibility, w.visibility, unit.distance),
    head(w.columns.pressure, w.pressure, unit.pressure),
    head(w.columns.category, w.category, ""),
  ];
  return `<h2>${escapeHtml(w.history)}</h2>
    <div class="scroll"><table class="history"><thead><tr><th>${escapeHtml(w.time)}</th>${columns.join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function periodName(period: TafPeriod, words: LiveConfig["words"]): string {
  if (period.change === null && period.prob === null) return words.prevailing;
  const prob = period.prob === null ? "" : `PROB${period.prob}`;
  const change = period.change === null || period.change === "PROB" ? "" : period.change;
  return [prob, change].filter(Boolean).join(" ");
}

function forecast(config: LiveConfig, taf: Taf | null): string {
  const w = config.words;
  if (taf === null) return `<h2>${escapeHtml(w.forecast)}</h2><p class="note">${escapeHtml(w.noForecast)}</p>`;
  const at = clock(config, true);
  const time = clock(config, false);
  const span = (from: number, to: number) =>
    `${at.format(from)} – ${localDay(from, config.tz) === localDay(to, config.tz) ? time.format(to) : at.format(to)}`;
  const weather = taf.periods.some((period) => period.wx);
  const body = taf.periods
    .map(
      (period) =>
        `<tr><td>${escapeHtml(periodName(period, w))}</td><td>${escapeHtml(span(Date.parse(period.from), Date.parse(period.to)))}</td><td>${escapeHtml(formatWindGust(period.wd, period.ws, period.gust) ?? "")}</td><td>${escapeHtml(formatVisibility(period.vis) ?? "")}</td>${weather ? `<td>${escapeHtml(period.wx ?? "")}</td>` : ""}<td>${escapeHtml(formatClouds(period.cloud) ?? "")}</td></tr>`,
    )
    .join("");
  const valid = fill(w.forecastValid, { from: at.format(Date.parse(taf.from)), to: at.format(Date.parse(taf.to)) });
  return `<h2>${escapeHtml(w.forecast)}</h2>
    <p class="note">${escapeHtml(valid)}</p>
    <pre class="raw">${escapeHtml(taf.raw)}</pre>
    <div class="scroll"><table class="taf"><thead><tr><th></th><th>${escapeHtml(w.time)}</th><th>${escapeHtml(w.wind)}</th><th>${escapeHtml(w.visibility)}</th>${weather ? `<th>${escapeHtml(w.weather)}</th>` : ""}<th>${escapeHtml(w.clouds)}</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

export function renderLive(config: LiveConfig, station: AirportStationHistory, nowMs: number): string {
  const newest = station.metars[0];
  return [
    newest ? latest(config, newest, precision(station.metars), nowMs) : "",
    `<div data-today${config.climate ? " data-pending" : ""}>${renderToday(config, station.metars, nowMs)}</div>`,
    forecast(config, station.taf),
  ].join("");
}

/** The page's year chart, drawn again in the viewer's unit with the present
 * month marked: the build knows neither. */
function showYear(config: LiveConfig, nowMs: number): void {
  const section = document.getElementById(YEAR_ELEMENT_ID);
  const chart = section?.querySelector<HTMLElement>("[data-year]");
  if (!section || !chart || !config.climate) return;
  const unit = UNIT_LABELS.temperature[units.temperature];
  const label = section.querySelector("h2")?.textContent ?? "";
  const { high, low } = config.climate;
  drawFitted(chart, (width) =>
    renderYearChart({
      high,
      low,
      lang: config.lang,
      convert: convertTemperature,
      current: Number(localDay(nowMs, config.tz).slice(5, 7)) - 1,
      label: escapeHtml(`${label} ${unit}`),
      width,
    }),
  );
  for (const element of section.querySelectorAll("[data-unit]")) element.textContent = unit;
}

/** Read the airport's climate and draw the day's section again with it. The
 * section stands as it was when the read fails. */
async function showClimate(root: HTMLElement, config: LiveConfig, base: string, metars: readonly Metar[]) {
  const block = root.querySelector<HTMLElement>("[data-today]");
  if (!config.climate || !block?.childElementCount) return;
  try {
    const [{ readAirportClimate }, { ZarrStore }, { loadNetworkCodec }] = await Promise.all([
      import("./climatestore"),
      import("../../decode/zarr/store"),
      import("../river/decode"),
    ]);
    const store = new ZarrStore(new URL(config.climate.store, base).href, config.climate.crc32);
    const climate = await readAirportClimate(store, await loadNetworkCodec(), config.icao);
    const nowMs = Date.now();
    if (climate) drawFitted(block, (width) => renderToday(config, metars, nowMs, climate, width));
  } catch (error) {
    console.warn("airport: climate not read:", error);
  } finally {
    block.removeAttribute("data-pending");
  }
}

async function start(): Promise<void> {
  const root = document.getElementById(LIVE_ELEMENT_ID);
  const source = document.getElementById(LIVE_CONFIG_ID);
  if (!root || !source?.textContent) return;
  const config = JSON.parse(source.textContent) as LiveConfig;
  const status = root.querySelector<HTMLElement>("[data-status]");
  const say = (text: string) => {
    if (status) status.textContent = text;
  };
  say(config.words.loading);
  showYear(config, Date.now());
  // The shell's data root is relative to the site's root, not to this
  // page's directory.
  const base = new URL(dataBaseUrl(), new URL("/", location.href)).href;
  let metars: readonly Metar[] = [];
  try {
    const loaded = await fetchAirportIndex(base);
    const row = loaded?.index.stations.find((station) => station.icao === config.icao);
    if (!loaded || !row) {
      say(config.words.unavailable);
    } else {
      const station = await fetchAirportStation(loaded, row);
      const content = document.createElement("div");
      content.innerHTML = renderLive(config, station, Date.now());
      root.replaceChildren(source, content);
      metars = station.metars;
      const history = document.getElementById(HISTORY_ELEMENT_ID);
      if (history && metars.length > 0) {
        history.innerHTML = renderHistory(config, metars);
        history.hidden = false;
      }
    }
  } catch (error) {
    console.warn("airport: live block failed:", error);
    say(config.words.unavailable);
  }
  root.removeAttribute("data-pending");
  // The climate and the models come after the reports, whatever became of
  // them: the decoder's chunks load only now.
  void showClimate(root, config, base, metars);
  const models = document.getElementById(MODELS_ELEMENT_ID);
  if (!models) return;
  try {
    const { renderModels } = await import("./models");
    await renderModels(models, config, base, metars);
  } catch (error) {
    console.warn("airport: model forecast failed:", error);
    const note = models.querySelector<HTMLElement>("[data-status]");
    if (note) note.textContent = config.words.modelsUnavailable;
  }
  models.removeAttribute("data-pending");
}

if (typeof document !== "undefined") void start();
