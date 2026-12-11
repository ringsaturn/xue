/** The airport pages: one static HTML page per airport in `airports.json`
 * and an index of them grouped by country, in the storm pages' five
 * languages and layout (`stormpages.ts`): English at the root, the others
 * under a prefix, every translation named with `hreflang`, the English page
 * doubling as the language chooser.
 *
 * What a page states is static and comes from the checked-in list: the
 * airport's names, codes, place, position, elevation and time zone, what the
 * page shows and how often the product updates, and links to the map, the
 * point comparison and the nearest listed airports, and which models the
 * forecast section reads. The weather itself is the live block (`web/src/products/airports/live.ts`), a small module the page loads
 * that reads the airport product (`docs/airport.md`) in the browser; without
 * it the page is still whole.
 *
 * The list is edited by hand. Membership never depends on the live
 * product, so a page does not come and go with a station's reports.
 * Node-only: imported by `discovery.ts`, never by a page. */

import { readFileSync } from "node:fs";

import type { Plugin } from "vite";

import { renderYearChart } from "../src/products/airports/climate";
import { airportModelLabel, airportModels } from "../src/products/airports/modelchart";
import {
  airportIndexPath,
  airportPagePath,
  type ClimateConfig,
  HISTORY_ELEMENT_ID,
  LIVE_CONFIG_ID,
  LIVE_ELEMENT_ID,
  type LiveConfig,
  type LiveWords,
  MODELS_ELEMENT_ID,
  YEAR_ELEMENT_ID,
} from "../src/products/airports/pages";
import { checkAirportClimateIndex } from "../src/schema/generated/airport-climate-index";
import { checkProductPointer } from "../src/schema/generated/pointer";
import { SITE_NAME, SITE_ORIGIN } from "../src/site/site";
import { localizedPath } from "../src/site/sitepaths";
import { type RevisedDay, revisedDay } from "./gitdates";
import {
  LANGUAGE_REDIRECT,
  PAGE_LANGS,
  PAGES_CSS,
  type PageLang,
  pageFile,
  STORM_IMAGE_HEIGHT,
  STORM_IMAGE_WIDTH,
  siteNav,
  stylesheetHref,
} from "./stormpages";

// --- the list ----------------------------------------------------------------------

export interface Airport {
  icao: string;
  iata: string | null;
  /** English, from OurAirports. */
  name: string;
  city: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  lat: number;
  lon: number;
  /** Metres. */
  elev: number | null;
  /** IANA zone. */
  tz: string;
  wikidata: string | null;
  /** The name in the other page languages, where there is one. */
  names: Partial<Record<Exclude<PageLang, "en">, string>>;
  /** The city the airport serves, per language; English is `city`. */
  cityNames: Partial<Record<Exclude<PageLang, "en">, string>>;
}

export interface AirportList {
  schemaVersion: 1;
  /** The day the list last changed, `YYYY-MM-DD`: every page's `lastmod`
   * when the build has no git history to date the pages by. */
  updated: string;
  airports: Airport[];
}

const NAME_LANGS = ["zh", "zh-Hant", "ja", "ko"] as const;

function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The list, checked: a field missing or out of range, or an ICAO id twice,
 * fails the build rather than publishing a broken page. */
export function validateAirports(input: unknown): AirportList {
  const data = input as { schemaVersion?: unknown; updated?: unknown; airports?: unknown } | null;
  if (data?.schemaVersion !== 1) throw new Error("airports.json: unsupported schemaVersion");
  if (typeof data.updated !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.updated))
    throw new Error("airports.json: updated must be YYYY-MM-DD");
  if (!Array.isArray(data.airports) || data.airports.length === 0) throw new Error("airports.json: no airports");
  const seen = new Set<string>();
  const airports = data.airports.map((raw: unknown, index): Airport => {
    const entry = raw as Record<string, unknown>;
    const where = `airports.json: airports[${index}]`;
    const text = (key: string, pattern?: RegExp): string => {
      const value = entry[key];
      if (typeof value !== "string" || value.trim() === "" || (pattern && !pattern.test(value)))
        throw new Error(`${where}.${key} is missing or malformed`);
      return value;
    };
    const number = (key: string, min: number, max: number): number => {
      const value = entry[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
        throw new Error(`${where}.${key} is missing or out of range`);
      return value;
    };
    const icao = text("icao", /^[A-Z0-9]{4}$/);
    if (seen.has(icao)) throw new Error(`${where}: ${icao} is listed twice`);
    seen.add(icao);
    const tz = text("tz");
    if (!knownZone(tz)) throw new Error(`${where}.tz ${tz} is not a zone this engine knows`);
    const localized = (field: "names" | "cityNames"): Airport["names"] => {
      const out: Airport["names"] = {};
      const raw = (entry[field] ?? {}) as Record<string, unknown>;
      for (const lang of NAME_LANGS) {
        const value = raw[lang];
        if (value === undefined || value === null || value === "") continue;
        if (typeof value !== "string") throw new Error(`${where}.${field}.${lang} must be a string`);
        out[lang] = value;
      }
      return out;
    };
    return {
      icao,
      iata: entry.iata === null || entry.iata === undefined ? null : text("iata", /^[A-Z0-9]{3}$/),
      name: text("name"),
      city: text("city"),
      country: text("country", /^[A-Z]{2}$/),
      lat: number("lat", -90, 90),
      lon: number("lon", -180, 180),
      elev: entry.elev === null || entry.elev === undefined ? null : number("elev", -500, 9000),
      tz,
      wikidata: entry.wikidata === null || entry.wikidata === undefined ? null : text("wikidata", /^Q\d+$/),
      names: localized("names"),
      cityNames: localized("cityNames"),
    };
  });
  return { schemaVersion: 1, updated: data.updated, airports };
}

export function loadAirports(path: string): AirportList {
  return validateAirports(JSON.parse(readFileSync(path, "utf8")));
}

const AIRPORT_PAGES_MODULE = "virtual:airport-pages";

/** Vite plugin: `virtual:airport-pages` hands the shell the ids of the
 * airports with a page (the airport card links them), from the same list
 * the pages are built from, without bundling the list itself. */
export function airportPageIds(listPath: string): Plugin {
  const resolved = `\0${AIRPORT_PAGES_MODULE}`;
  return {
    name: "xue:airport-pages",
    resolveId: (id) => (id === AIRPORT_PAGES_MODULE ? resolved : null),
    load(id) {
      if (id !== resolved) return null;
      this.addWatchFile(listPath);
      const ids = loadAirports(listPath).airports.map((airport) => airport.icao);
      return `export const AIRPORT_PAGE_ICAOS = ${JSON.stringify(ids)};\n`;
    },
  };
}

// --- words ---------------------------------------------------------------------------

interface Words {
  home: string;
  index: string;
  indexIntro: (airports: number, countries: number) => string;
  /** The h1: the name with the language's word for weather. */
  heading: (name: string) => string;
  title: (name: string, codes: string) => string;
  description: (name: string, codes: string, place: string) => string;
  facts: {
    icao: string;
    iata: string;
    city: string;
    country: string;
    position: string;
    elevation: string;
    zone: string;
  };
  /** The heading over the airport's facts and what the page reads. */
  about: string;
  shows: (zone: string) => string;
  noscript: string;
  map: string;
  compare: string;
  nearby: string;
  /** The model forecast's heading, and what it shows: `models` names the
   * runs this airport reads, as a list in the page language. */
  models: string;
  modelsIntro: (models: string) => string;
  /** The year chart's heading, and what it shows: the years counted, with
   * the unit and the archive's link as markup. */
  year: string;
  yearNote: (start: number, end: number, unit: string, archive: string) => string;
  languages: string;
  live: LiveWords;
}

export const WORDS: Record<PageLang, Words> = {
  en: {
    home: "Xue",
    index: "Airport weather",
    indexIntro: (airports, countries) =>
      `Live METAR and TAF for ${airports} airports in ${countries} countries and regions: the latest report decoded, the last 24 hours of observations, today's high and low and the current forecast.`,
    heading: (name) => `${name} weather`,
    title: (name, codes) => `${name} (${codes}) weather: METAR, TAF and observations`,
    description: (name, codes, place) =>
      `Latest METAR and TAF for ${name} (${codes}), ${place}: current conditions decoded, the last 24 hours of observations, today's high and low and the aerodrome forecast. Updated about every 30 minutes.`,
    facts: {
      icao: "ICAO",
      iata: "IATA",
      city: "City",
      country: "Country or region",
      position: "Position",
      elevation: "Elevation",
      zone: "Time zone",
    },
    about: "About this airport",
    shows: (zone) =>
      `This page reads the airport's reports as they are published: the latest METAR (the routine observation, about every 30 minutes) raw and decoded, today's observed high and low on the local clock, the last 24 hours of observations and the current TAF (the aerodrome forecast, issued about every 6 hours). Times are local (${zone}).`,
    noscript: "The live reports need JavaScript; the live map shows them too.",
    map: "Open the live map at this airport",
    compare: "Compare the forecast models here",
    nearby: "Nearby airports",
    models: "Model forecast",
    modelsIntro: (models) =>
      `The next five days from ${models}, the latest run of each read at the model grid cell nearest the airport, with the airport's own reports of the past day as dots. Times are local.`,
    year: "Temperature through the year",
    yearNote: (start, end, unit, archive) =>
      `Mean daily high and low of each month (${unit}), from this airport's METAR in ${start}–${end}. Archive: ${archive}.`,
    languages: "Languages",
    live: {
      loading: "Reading the latest reports…",
      unavailable: "The live reports are not available right now.",
      latest: "Latest observation",
      minutesAgo: "{n} min ago",
      hoursAgo: "{n} h ago",
      temperature: "Temperature",
      dewPoint: "Dew point",
      wind: "Wind",
      visibility: "Visibility",
      pressure: "Pressure",
      clouds: "Clouds",
      weather: "Weather",
      category: "Flight category",
      columns: {
        temperature: "Temp",
        dewPoint: "Dew",
        wind: "Wind",
        visibility: "Vis",
        pressure: "QNH",
        category: "Cat.",
      },
      today: "Today so far",
      todayNote: "Highest and lowest of {n} reports on {since}, local time.",
      high: "High",
      low: "Low",
      history: "Last 24 hours",
      time: "Time",
      forecast: "Aerodrome forecast (TAF)",
      forecastValid: "Valid {from} – {to}",
      noForecast: "No current TAF for this airport.",
      prevailing: "Initial",
      modelsLoading: "Reading the model forecast…",
      modelsUnavailable: "The model forecast is not available right now.",
      precipitation: "Precipitation rate",
      observed: "Observed (METAR)",
      now: "now",
      climateWarmer:
        "{value} at {time}: warmer than about {p}% of the reports at this hour around this date in the past {n} years.",
      climateColder:
        "{value} at {time}: colder than about {p}% of the reports at this hour around this date in the past {n} years.",
      climateNear: "{value} at {time}: close to the median for this hour around this date in the past {n} years.",
      climateWarmest:
        "{value} at {time}: warmer than over {p}% of the reports at this hour around this date in the past {n} years.",
      climateColdest:
        "{value} at {time}: colder than over {p}% of the reports at this hour around this date in the past {n} years.",
      climateToday: "Today",
      climateMedian: "Median",
      highSoFar: "High so far",
      lowSoFar: "Low so far",
      climateHigh: "Usual high",
      climateLow: "Usual low",
      climateNote:
        "Usual: this airport's METAR from {from} to {to}, {start}–{end}, {n} reports at each hour; the usual high and low are means of the daily ones.",
    },
  },
  zh: {
    home: "Xue",
    index: "机场天气",
    indexIntro: (airports, countries) =>
      `${countries} 个国家和地区的 ${airports} 个机场的实时 METAR 与 TAF：最新报文解读、过去 24 小时观测、今日最高最低气温和当前预报。`,
    heading: (name) => `${name}天气`,
    title: (name, codes) => `${name}（${codes}）天气：METAR、TAF 与实况`,
    description: (name, codes, place) =>
      `${name}（${codes}，${place}）的最新 METAR 与 TAF：当前天气解读、过去 24 小时观测、今日最高最低气温和机场预报，约每 30 分钟更新。`,
    facts: {
      icao: "ICAO",
      iata: "IATA",
      city: "城市",
      country: "国家或地区",
      position: "位置",
      elevation: "海拔",
      zone: "时区",
    },
    about: "关于这个机场",
    shows: (zone) =>
      `本页按发布读取机场的报文：最新的 METAR（例行观测，约每 30 分钟一次）原文与解读、当地今日已观测的最高和最低气温、过去 24 小时的观测，以及当前的 TAF（机场预报，约每 6 小时发布一次）。时间为当地时间（${zone}）。`,
    noscript: "实时报文需要 JavaScript；实时地图上也能查看。",
    map: "在实时地图上打开这个机场",
    compare: "在这里对比各预报模式",
    nearby: "附近机场",
    models: "模式预报",
    modelsIntro: (models) =>
      `${models}未来五天的预报（各取最新一次运行，读离机场最近的模式格点），圆点是机场过去一天的实测报文。时间为当地时间。`,
    year: "全年气温",
    yearNote: (start, end, unit, archive) =>
      `各月平均最高与平均最低气温（${unit}），${start}–${end} 年本机场 METAR。资料整理：${archive}。`,
    languages: "语言",
    live: {
      loading: "正在读取最新报文…",
      unavailable: "实时报文暂时无法读取。",
      latest: "最新观测",
      minutesAgo: "{n} 分钟前",
      hoursAgo: "{n} 小时前",
      temperature: "气温",
      dewPoint: "露点",
      wind: "风",
      visibility: "能见度",
      pressure: "气压",
      clouds: "云",
      weather: "天气现象",
      category: "飞行条件",
      columns: {
        temperature: "气温",
        dewPoint: "露点",
        wind: "风",
        visibility: "能见度",
        pressure: "气压",
        category: "条件",
      },
      today: "今日至今",
      todayNote: "当地 {since} 的 {n} 份报文中的最高和最低值。",
      high: "最高",
      low: "最低",
      history: "过去 24 小时",
      time: "时间",
      forecast: "机场预报（TAF）",
      forecastValid: "有效期 {from} – {to}",
      noForecast: "这个机场目前没有 TAF。",
      prevailing: "起始",
      modelsLoading: "正在读取模式预报…",
      modelsUnavailable: "模式预报暂时无法读取。",
      precipitation: "降水率",
      observed: "实测（METAR）",
      now: "现在",
      climateWarmer: "{time} 的 {value}，比近 {n} 年同期同一时刻约 {p}% 的观测暖。",
      climateColder: "{time} 的 {value}，比近 {n} 年同期同一时刻约 {p}% 的观测冷。",
      climateNear: "{time} 的 {value}，接近近 {n} 年同期同一时刻的中位数。",
      climateWarmest: "{time} 的 {value}，比近 {n} 年同期同一时刻 {p}% 以上的观测暖。",
      climateColdest: "{time} 的 {value}，比近 {n} 年同期同一时刻 {p}% 以上的观测冷。",
      climateToday: "今天",
      climateMedian: "中位数",
      highSoFar: "今日最高（至今）",
      lowSoFar: "今日最低（至今）",
      climateHigh: "同期平均最高",
      climateLow: "同期平均最低",
      climateNote: "同期：本机场 {start}–{end} 年 {from}至{to}的 METAR，每个整点 {n} 份。",
    },
  },
  "zh-Hant": {
    home: "Xue",
    index: "機場天氣",
    indexIntro: (airports, countries) =>
      `${countries} 個國家和地區的 ${airports} 個機場的即時 METAR 與 TAF：最新報文解讀、過去 24 小時觀測、今日最高最低氣溫和當前預報。`,
    heading: (name) => `${name}天氣`,
    title: (name, codes) => `${name}（${codes}）天氣：METAR、TAF 與實況`,
    description: (name, codes, place) =>
      `${name}（${codes}，${place}）的最新 METAR 與 TAF：當前天氣解讀、過去 24 小時觀測、今日最高最低氣溫和機場預報，約每 30 分鐘更新。`,
    facts: {
      icao: "ICAO",
      iata: "IATA",
      city: "城市",
      country: "國家或地區",
      position: "位置",
      elevation: "海拔",
      zone: "時區",
    },
    about: "關於這個機場",
    shows: (zone) =>
      `本頁按發布讀取機場的報文：最新的 METAR（例行觀測，約每 30 分鐘一次）原文與解讀、當地今日已觀測的最高和最低氣溫、過去 24 小時的觀測，以及當前的 TAF（機場預報，約每 6 小時發布一次）。時間為當地時間（${zone}）。`,
    noscript: "即時報文需要 JavaScript；即時地圖上也能查看。",
    map: "在即時地圖上開啟這個機場",
    compare: "在這裡比較各預報模式",
    nearby: "附近機場",
    models: "模式預報",
    modelsIntro: (models) =>
      `${models}未來五天的預報（各取最新一次運行，讀離機場最近的模式格點），圓點是機場過去一天的實測報文。時間為當地時間。`,
    year: "全年氣溫",
    yearNote: (start, end, unit, archive) =>
      `各月平均最高與平均最低氣溫（${unit}），${start}–${end} 年本機場 METAR。資料整理：${archive}。`,
    languages: "語言",
    live: {
      loading: "正在讀取最新報文…",
      unavailable: "即時報文暫時無法讀取。",
      latest: "最新觀測",
      minutesAgo: "{n} 分鐘前",
      hoursAgo: "{n} 小時前",
      temperature: "氣溫",
      dewPoint: "露點",
      wind: "風",
      visibility: "能見度",
      pressure: "氣壓",
      clouds: "雲",
      weather: "天氣現象",
      category: "飛行條件",
      columns: {
        temperature: "氣溫",
        dewPoint: "露點",
        wind: "風",
        visibility: "能見度",
        pressure: "氣壓",
        category: "條件",
      },
      today: "今日至今",
      todayNote: "當地 {since} 的 {n} 份報文中的最高和最低值。",
      high: "最高",
      low: "最低",
      history: "過去 24 小時",
      time: "時間",
      forecast: "機場預報（TAF）",
      forecastValid: "有效期 {from} – {to}",
      noForecast: "這個機場目前沒有 TAF。",
      prevailing: "起始",
      modelsLoading: "正在讀取模式預報…",
      modelsUnavailable: "模式預報暫時無法讀取。",
      precipitation: "降水率",
      observed: "實測（METAR）",
      now: "現在",
      climateWarmer: "{time} 的 {value}，比近 {n} 年同期同一時刻約 {p}% 的觀測暖。",
      climateColder: "{time} 的 {value}，比近 {n} 年同期同一時刻約 {p}% 的觀測冷。",
      climateNear: "{time} 的 {value}，接近近 {n} 年同期同一時刻的中位數。",
      climateWarmest: "{time} 的 {value}，比近 {n} 年同期同一時刻 {p}% 以上的觀測暖。",
      climateColdest: "{time} 的 {value}，比近 {n} 年同期同一時刻 {p}% 以上的觀測冷。",
      climateToday: "今天",
      climateMedian: "中位數",
      highSoFar: "今日最高（至今）",
      lowSoFar: "今日最低（至今）",
      climateHigh: "同期平均最高",
      climateLow: "同期平均最低",
      climateNote: "同期：本機場 {start}–{end} 年 {from}至{to}的 METAR，每個整點 {n} 份。",
    },
  },
  ja: {
    home: "Xue",
    index: "空港の天気",
    indexIntro: (airports, countries) =>
      `${countries} の国と地域、${airports} 空港の METAR と TAF をリアルタイムで：最新の通報の解読、過去 24 時間の観測、今日の最高・最低気温、現在の予報。`,
    heading: (name) => `${name}の天気`,
    title: (name, codes) => `${name}（${codes}）の天気：METAR・TAF・観測`,
    description: (name, codes, place) =>
      `${name}（${codes}、${place}）の最新の METAR と TAF：現在の天気の解読、過去 24 時間の観測、今日の最高・最低気温、飛行場予報。約 30 分ごとに更新。`,
    facts: {
      icao: "ICAO",
      iata: "IATA",
      city: "都市",
      country: "国・地域",
      position: "位置",
      elevation: "標高",
      zone: "タイムゾーン",
    },
    about: "この空港について",
    shows: (zone) =>
      `このページは空港の通報を発表どおりに読み込みます：最新の METAR（定時観測、約 30 分ごと）の原文と解読、現地時間で今日観測された最高・最低気温、過去 24 時間の観測、現在の TAF（飛行場予報、約 6 時間ごとに発表）。時刻は現地時間（${zone}）です。`,
    noscript: "リアルタイムの通報には JavaScript が必要です。リアルタイム地図でも確認できます。",
    map: "この空港をリアルタイム地図で開く",
    compare: "この地点で予報モデルを比較する",
    nearby: "近くの空港",
    models: "数値予報モデル",
    modelsIntro: (models) =>
      `${models}による今後 5 日間の予報（各モデルの最新の実行を、空港に最も近い格子点で読んだもの）と、過去 1 日の空港の観測（点）。時刻は現地時間です。`,
    year: "年間の気温",
    yearNote: (start, end, unit, archive) =>
      `各月の平均最高気温と平均最低気温（${unit}）、${start}～${end}年のこの空港のMETARによる。アーカイブ：${archive}。`,
    languages: "言語",
    live: {
      loading: "最新の通報を読み込んでいます…",
      unavailable: "現在、リアルタイムの通報を読み込めません。",
      latest: "最新の観測",
      minutesAgo: "{n} 分前",
      hoursAgo: "{n} 時間前",
      temperature: "気温",
      dewPoint: "露点",
      wind: "風",
      visibility: "視程",
      pressure: "気圧",
      clouds: "雲",
      weather: "天気",
      category: "飛行条件",
      columns: {
        temperature: "気温",
        dewPoint: "露点",
        wind: "風",
        visibility: "視程",
        pressure: "気圧",
        category: "条件",
      },
      today: "今日これまで",
      todayNote: "現地 {since} の通報 {n} 件の最高と最低。",
      high: "最高",
      low: "最低",
      history: "過去 24 時間",
      time: "時刻",
      forecast: "飛行場予報（TAF）",
      forecastValid: "有効期間 {from} – {to}",
      noForecast: "この空港には現在 TAF がありません。",
      prevailing: "初期",
      modelsLoading: "モデル予報を読み込んでいます…",
      modelsUnavailable: "モデル予報は現在利用できません。",
      precipitation: "降水強度",
      observed: "観測（METAR）",
      now: "現在",
      climateWarmer: "{time}の{value}は、過去{n}年の同じ時期・同じ時刻の観測の約{p}%より高い気温です。",
      climateColder: "{time}の{value}は、過去{n}年の同じ時期・同じ時刻の観測の約{p}%より低い気温です。",
      climateNear: "{time}の{value}は、過去{n}年の同じ時期・同じ時刻の中央値に近い気温です。",
      climateWarmest: "{time}の{value}は、過去{n}年の同じ時期・同じ時刻の観測の{p}%超より高い気温です。",
      climateColdest: "{time}の{value}は、過去{n}年の同じ時期・同じ時刻の観測の{p}%超より低い気温です。",
      climateToday: "今日",
      climateMedian: "中央値",
      highSoFar: "今日の最高（現在まで）",
      lowSoFar: "今日の最低（現在まで）",
      climateHigh: "同時期の平均最高",
      climateLow: "同時期の平均最低",
      climateNote: "同じ時期：この空港の{start}～{end}年、{from}から{to}までのMETAR、毎正時{n}件。",
    },
  },
  ko: {
    home: "Xue",
    index: "공항 날씨",
    indexIntro: (airports, countries) =>
      `${countries}개 국가·지역 ${airports}개 공항의 실시간 METAR와 TAF: 최신 보고 해독, 지난 24시간 관측, 오늘의 최고·최저 기온과 현재 예보.`,
    heading: (name) => `${name} 날씨`,
    title: (name, codes) => `${name}(${codes}) 날씨: METAR, TAF, 관측`,
    description: (name, codes, place) =>
      `${name}(${codes}, ${place})의 최신 METAR와 TAF: 현재 날씨 해독, 지난 24시간 관측, 오늘의 최고·최저 기온과 비행장 예보. 약 30분마다 갱신.`,
    facts: {
      icao: "ICAO",
      iata: "IATA",
      city: "도시",
      country: "국가 또는 지역",
      position: "위치",
      elevation: "표고",
      zone: "시간대",
    },
    about: "이 공항 정보",
    shows: (zone) =>
      `이 페이지는 공항의 보고를 발표되는 대로 읽습니다: 최신 METAR(정시 관측, 약 30분마다)의 원문과 해독, 현지 시각으로 오늘 관측된 최고·최저 기온, 지난 24시간의 관측, 현재 TAF(비행장 예보, 약 6시간마다 발표). 시각은 현지 시각(${zone})입니다.`,
    noscript: "실시간 보고에는 JavaScript가 필요합니다. 실시간 지도에서도 볼 수 있습니다.",
    map: "실시간 지도에서 이 공항 열기",
    compare: "이 지점에서 예보 모델 비교하기",
    nearby: "근처 공항",
    models: "수치 예보 모델",
    modelsIntro: (models) =>
      `${models}의 향후 5일 예보(각 모델의 최신 실행을 공항에서 가장 가까운 격자점에서 읽은 값)와 지난 하루 공항 관측(점). 시간은 현지 시각입니다.`,
    year: "연중 기온",
    yearNote: (start, end, unit, archive) =>
      `월별 평균 최고 기온과 평균 최저 기온(${unit}), ${start}–${end}년 이 공항의 METAR. 자료 보관: ${archive}.`,
    languages: "언어",
    live: {
      loading: "최신 보고를 읽는 중…",
      unavailable: "지금은 실시간 보고를 읽을 수 없습니다.",
      latest: "최신 관측",
      minutesAgo: "{n}분 전",
      hoursAgo: "{n}시간 전",
      temperature: "기온",
      dewPoint: "이슬점",
      wind: "바람",
      visibility: "시정",
      pressure: "기압",
      clouds: "구름",
      weather: "일기",
      category: "비행 조건",
      columns: {
        temperature: "기온",
        dewPoint: "이슬점",
        wind: "바람",
        visibility: "시정",
        pressure: "기압",
        category: "조건",
      },
      today: "오늘 지금까지",
      todayNote: "현지 {since}의 보고 {n}건 중 최고와 최저.",
      high: "최고",
      low: "최저",
      history: "지난 24시간",
      time: "시각",
      forecast: "비행장 예보(TAF)",
      forecastValid: "유효 {from} – {to}",
      noForecast: "이 공항은 현재 TAF가 없습니다.",
      prevailing: "초기",
      modelsLoading: "모델 예보를 읽는 중…",
      modelsUnavailable: "모델 예보를 지금은 읽을 수 없습니다.",
      precipitation: "강수 강도",
      observed: "관측(METAR)",
      now: "현재",
      climateWarmer: "{time} {value}: 지난 {n}년 같은 시기, 같은 시각 관측의 약 {p}%보다 따뜻합니다.",
      climateColder: "{time} {value}: 지난 {n}년 같은 시기, 같은 시각 관측의 약 {p}%보다 춥습니다.",
      climateNear: "{time} {value}: 지난 {n}년 같은 시기, 같은 시각의 중앙값에 가깝습니다.",
      climateWarmest: "{time} {value}: 지난 {n}년 같은 시기, 같은 시각 관측의 {p}% 이상보다 따뜻합니다.",
      climateColdest: "{time} {value}: 지난 {n}년 같은 시기, 같은 시각 관측의 {p}% 이상보다 춥습니다.",
      climateToday: "오늘",
      climateMedian: "중앙값",
      highSoFar: "오늘 최고(현재까지)",
      lowSoFar: "오늘 최저(현재까지)",
      climateHigh: "같은 시기 평균 최고",
      climateLow: "같은 시기 평균 최저",
      climateNote: "같은 시기: 이 공항의 {start}–{end}년 {from}부터 {to}까지의 METAR, 매 정시 {n}건.",
    },
  },
};

// --- helpers -------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** JSON inside a `<script>`: `<` escaped so no string closes the element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function spec(lang: PageLang) {
  return PAGE_LANGS.find((item) => item.code === lang)!;
}

/** The airport's name in a page language, English where the list has none. */
export function airportName(airport: Airport, lang: PageLang): string {
  return lang === "en" ? airport.name : (airport.names[lang] ?? airport.name);
}

/** The city the airport serves in the page's language, English when the
 * list has no name in it. */
export function localCity(airport: Airport, lang: PageLang): string {
  return lang === "en" ? airport.city : (airport.cityNames[lang] ?? airport.city);
}

export function countryName(code: string, lang: PageLang): string {
  try {
    return new Intl.DisplayNames([spec(lang).htmlLang], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function codes(airport: Airport): string {
  return airport.iata ? `${airport.icao} / ${airport.iata}` : airport.icao;
}

function formatPosition(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(3)}°${lon >= 0 ? "E" : "W"}`;
}

/** Great-circle distance, km. */
function distanceKm(a: Airport, b: Airport): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The `count` listed airports nearest to one, nearest first. */
export function nearestAirports(
  airport: Airport,
  all: readonly Airport[],
  count = 4,
): { airport: Airport; km: number }[] {
  return all
    .filter((other) => other.icao !== airport.icao)
    .map((other) => ({ airport: other, km: distanceKm(airport, other) }))
    .sort((a, b) => a.km - b.km || a.airport.icao.localeCompare(b.airport.icao))
    .slice(0, count);
}

/** The live map at the airport with the airport marks on, and the point
 * comparison there. */
export function mapLink(airport: Airport, lang: PageLang): string {
  return localizedPath(lang, `/?stations=apt#map=10/${airport.lat}/${airport.lon}`);
}

export function compareLink(airport: Airport, lang: PageLang): string {
  return localizedPath(lang, `/compare?lat=${airport.lat.toFixed(2)}&lon=${airport.lon.toFixed(2)}`);
}

// --- the share cards -----------------------------------------------------------------

/** An airport's share card is drawn apart from the pages
 * (`xuebuild/airport/images.py`, docs/airport.md §8) and named by the
 * published index; the file's name carries its CRC32. */
const CARD_PATH = /^[A-Z0-9]{4}\/card-[0-9a-f]{8}\.png$/;

/** The card index's entries as absolute URLs by ICAO id, malformed entries
 * left out. */
export function airportCards(raw: unknown, root: string): Map<string, string> {
  const airports = (raw as { product?: unknown; airports?: unknown } | null)?.airports;
  if ((raw as { product?: unknown } | null)?.product !== "airport-images" || !airports || typeof airports !== "object")
    throw new Error("airport-images/index.json: not a card index");
  const result = new Map<string, string>();
  for (const [icao, entry] of Object.entries(airports as Record<string, { card?: { path?: unknown } }>)) {
    const path = entry?.card?.path;
    if (typeof path === "string" && CARD_PATH.test(path) && path.startsWith(`${icao}/`))
      result.set(icao, new URL(path, root).href);
  }
  return result;
}

/** The published cards; none (the site's card on every page) when the index
 * cannot be read. */
export async function loadAirportCards(dataBaseUrl: string): Promise<Map<string, string>> {
  const root = new URL("airport-images/", dataBaseUrl).href;
  try {
    const response = await fetch(`${root}index.json?t=${Date.now()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return airportCards(await response.json(), root);
  } catch {
    return new Map();
  }
}

// --- the climate ---------------------------------------------------------------------

/** What a page takes of the climate edition's index
 * (`docs/airport-climate.md`), by ICAO id. `directory` is the index's own,
 * relative to the data root. */
export function airportClimates(raw: unknown, directory: string): Map<string, ClimateConfig> {
  checkAirportClimateIndex(raw, "airport climate index");
  return new Map(
    raw.stations.map((station) => [
      station.icao,
      {
        store: `${directory}/${raw.store.path}`,
        crc32: raw.store.crc32,
        start: raw.period.start,
        end: raw.period.end,
        high: station.high,
        low: station.low,
      },
    ]),
  );
}

/** The waits before a failed read of the edition is tried again. */
const CLIMATE_RETRY_MS: readonly number[] = [1000, 4000];

/** The live edition's airports; none (the pages without the two climate
 * blocks) when the root publishes no edition or, after the retries and a
 * warning, when it cannot be read. */
export async function loadAirportClimates(
  dataBaseUrl: string,
  warn: (message: string) => void = console.warn,
  retryMs: readonly number[] = CLIMATE_RETRY_MS,
): Promise<Map<string, ClimateConfig>> {
  const get = async (path: string): Promise<unknown> => {
    const response = await fetch(new URL(path, dataBaseUrl));
    // A bucket answers 403 for a key it does not hold.
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      const pointer = await get(`latest-airport-climate.json?t=${Date.now()}`);
      if (pointer === null) return new Map();
      checkProductPointer(pointer, "airport climate pointer");
      const index = await get(`${pointer.path}?v=${pointer.crc32}`);
      return airportClimates(index, pointer.path.replace(/\/index\.json$/, ""));
    } catch (error) {
      const delay = retryMs[attempt];
      if (delay === undefined) {
        const cause = error instanceof Error && error.cause ? ` (${String(error.cause)})` : "";
        warn(`airport pages without their climate: ${error instanceof Error ? error.message : String(error)}${cause}`);
        return new Map();
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** The year chart's section, in °C; the live block draws it again in the
 * viewer's unit. "" where the airport has no month to show. */
function yearSection(climate: ClimateConfig | null, lang: PageLang): string {
  if (climate === null) return "";
  const words = WORDS[lang];
  const chart = renderYearChart({
    high: climate.high,
    low: climate.low,
    lang: spec(lang).htmlLang,
    convert: (celsius) => celsius,
    current: null,
    label: escapeHtml(`${words.year} °C`),
  });
  if (!chart) return "";
  const note = words.yearNote(
    climate.start,
    climate.end,
    "<span data-unit>°C</span>",
    '<a href="https://mesonet.agron.iastate.edu/request/download.phtml">Iowa Environmental Mesonet</a>',
  );
  return `
      <section id="${YEAR_ELEMENT_ID}"><h2>${escapeHtml(words.year)}</h2><div data-year>${chart}</div><p class="note">${note}</p></section>`;
}

// --- the frame -----------------------------------------------------------------------

interface PageShell {
  lang: PageLang;
  paths: Record<PageLang, string>;
  title: string;
  description: string;
  crumbs: { name: string; path: string }[];
  /** Further JSON-LD objects beside the breadcrumb. */
  data: object[];
  body: string;
  /** The live block's module, root-relative, when the page has one. */
  script: string | null;
  /** The page's share card, absolute; the site's otherwise. */
  image?: string | null;
}

function frame(shell: PageShell): string {
  const own = spec(shell.lang);
  const url = SITE_ORIGIN + shell.paths[shell.lang];
  const words = WORDS[shell.lang];
  const alternates = PAGE_LANGS.map(
    (item) => `<link rel="alternate" hreflang="${item.htmlLang}" href="${SITE_ORIGIN}${shell.paths[item.code]}">`,
  ).join("\n    ");
  const ogAlternates = PAGE_LANGS.filter((item) => item.code !== shell.lang)
    .map((item) => `<meta property="og:locale:alternate" content="${item.ogLocale}">`)
    .join("\n    ");
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: shell.crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: SITE_ORIGIN + crumb.path,
    })),
  };
  const page = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": url,
    url,
    name: shell.title,
    description: shell.description,
    inLanguage: own.htmlLang,
    isPartOf: { "@type": "WebSite", "@id": `${SITE_ORIGIN}/#website`, url: `${SITE_ORIGIN}/`, name: SITE_NAME },
    ...(shell.image
      ? {
          primaryImageOfPage: {
            "@type": "ImageObject",
            contentUrl: shell.image,
            url: shell.image,
            width: STORM_IMAGE_WIDTH,
            height: STORM_IMAGE_HEIGHT,
            caption: shell.title,
          },
          image: shell.image,
        }
      : {}),
  };
  const ld = [breadcrumb, page, ...shell.data]
    .map((item) => `<script type="application/ld+json">${scriptJson(item)}</script>`)
    .join("\n    ");
  const crumbs = shell.crumbs
    .map((crumb, index) =>
      index === shell.crumbs.length - 1
        ? `<span>${escapeHtml(crumb.name)}</span>`
        : `<a href="${crumb.path}">${escapeHtml(crumb.name)}</a>`,
    )
    .join(" › ");
  const switcher = PAGE_LANGS.map((item) =>
    item.code === shell.lang
      ? `<li aria-current="true">${item.endonym}</li>`
      : `<li><a href="${shell.paths[item.code]}" hreflang="${item.htmlLang}" lang="${item.htmlLang}" data-locale="${item.code}">${item.endonym}</a></li>`,
  ).join("");
  return `<!doctype html>
<html lang="${own.htmlLang}">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(shell.title)} · ${SITE_NAME}</title>
    <meta name="description" content="${escapeHtml(shell.description)}">
    <link rel="canonical" href="${url}">
    ${alternates}
    <link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${shell.paths.en}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="${SITE_NAME}">
    <meta property="og:url" content="${url}">
    <meta property="og:title" content="${escapeHtml(shell.title)}">
    <meta property="og:description" content="${escapeHtml(shell.description)}">
    <meta property="og:image" content="${shell.image ?? `${SITE_ORIGIN}/og-image.jpg`}">${
      shell.image
        ? `\n    <meta property="og:image:width" content="${STORM_IMAGE_WIDTH}">\n    <meta property="og:image:height" content="${STORM_IMAGE_HEIGHT}">`
        : ""
    }
    <meta property="og:locale" content="${own.ogLocale}">
    ${ogAlternates}
    <meta name="twitter:card" content="summary_large_image">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="stylesheet" href="${stylesheetHref(`/${AIRPORT_CSS_FILE}`, AIRPORT_CSS)}">
    ${ld}${shell.lang === "en" ? LANGUAGE_REDIRECT : ""}${shell.script ? `\n    <script type="module" src="${shell.script}"></script>` : ""}
  </head>
  <body>
    <main>
      <nav class="crumbs" aria-label="Breadcrumb">${crumbs}</nav>
      ${shell.body}
      ${siteNav(shell.lang)}
      <nav class="langs" aria-label="${words.languages}"><ul>${switcher}</ul></nav>
      <footer>OBSERVATIONS AND FORECASTS: THE WORLD'S METEOROLOGICAL SERVICES UNDER WMO ARRANGEMENTS, REDISTRIBUTED BY <a href="https://aviationweather.gov">NOAA/NWS AVIATION WEATHER CENTER</a> · AIRPORTS: <a href="https://ourairports.com/data/">OURAIRPORTS</a> · <a href="https://www.wikidata.org">WIKIDATA</a> · TIME ZONES: © <a href="https://www.openstreetmap.org/copyright">OPENSTREETMAP</a> CONTRIBUTORS VIA <a href="https://github.com/evansiroky/timezone-boundary-builder">TIMEZONE-BOUNDARY-BUILDER</a> AND <a href="https://github.com/ringsaturn/tzf-rs">TZF</a>, <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODBL</a> · <a href="${localizedPath(shell.lang, "/")}">${SITE_NAME}</a></footer>
    </main>
    <script>
      document.querySelectorAll("[data-locale]").forEach(function (link) {
        link.addEventListener("click", function () {
          try { localStorage.setItem("xue-locale", link.getAttribute("data-locale")); } catch (error) {}
        });
      });
    </script>
  </body>
</html>
`;
}

function allPaths(path: (lang: PageLang) => string): Record<PageLang, string> {
  return Object.fromEntries(PAGE_LANGS.map((item) => [item.code, path(item.code)])) as Record<PageLang, string>;
}

// --- the pages -----------------------------------------------------------------------

export function renderAirportPage(
  airport: Airport,
  all: readonly Airport[],
  lang: PageLang,
  script: string | null,
  card: string | null = null,
  climate: ClimateConfig | null = null,
): { path: string; html: string } {
  const words = WORDS[lang];
  const paths = allPaths((code) => airportPagePath(code, airport.icao));
  const name = airportName(airport, lang);
  const country = countryName(airport.country, lang);
  const place = `${localCity(airport, lang)}, ${country}`;
  const title = words.title(name, codes(airport));
  const description = words.description(name, codes(airport), place);
  const factRows = [
    [words.facts.icao, airport.icao],
    [words.facts.iata, airport.iata ?? "—"],
    [words.facts.city, localCity(airport, lang)],
    [words.facts.country, country],
    [words.facts.position, formatPosition(airport.lat, airport.lon)],
    [
      words.facts.elevation,
      airport.elev === null ? "—" : `${Math.round(airport.elev)} m · ${Math.round(airport.elev / 0.3048)} ft`,
    ],
    [words.facts.zone, airport.tz],
  ]
    .map(([label, value]) => `<div><dt>${escapeHtml(label!)}</dt><dd>${escapeHtml(value!)}</dd></div>`)
    .join("");
  const nearby = nearestAirports(airport, all)
    .map(
      ({ airport: other, km }) =>
        `<li><a href="${airportPagePath(lang, other.icao)}"><span class="code">${escapeHtml(codes(other))}</span> <span class="name">${escapeHtml(airportName(other, lang))}</span> <span class="meta">${Math.round(km)} km</span></a></li>`,
    )
    .join("");
  const config: LiveConfig = {
    icao: airport.icao,
    tz: airport.tz,
    lat: airport.lat,
    lon: airport.lon,
    lang: spec(lang).htmlLang,
    words: words.live,
    climate,
  };
  const modelNames = new Intl.ListFormat(spec(lang).htmlLang, { type: "conjunction" }).format(
    airportModels(airport.lon, airport.lat).map(airportModelLabel),
  );
  const body = `<article class="airport"><header>
        <p class="eyebrow">${escapeHtml(place)}</p>
        <h1>${escapeHtml(words.heading(name))} <span class="issued">${escapeHtml(codes(airport))}</span></h1>
        <p class="links"><a class="open" href="${escapeHtml(mapLink(airport, lang))}">${escapeHtml(words.map)} →</a> <a class="open" href="${escapeHtml(compareLink(airport, lang))}">${escapeHtml(words.compare)} →</a></p>
      </header>
      <section id="${LIVE_ELEMENT_ID}" aria-live="polite" data-pending><script type="application/json" id="${LIVE_CONFIG_ID}">${scriptJson(config)}</script><p class="note" data-status>${escapeHtml(words.live.loading)}</p><noscript><p class="note">${escapeHtml(words.noscript)}</p></noscript></section>
      <section id="${MODELS_ELEMENT_ID}" data-pending><h2>${escapeHtml(words.models)}</h2><p class="note">${escapeHtml(words.modelsIntro(modelNames))}</p><p class="note" data-status></p></section>${yearSection(climate, lang)}
      <section id="${HISTORY_ELEMENT_ID}" hidden></section>
      <section><h2>${escapeHtml(words.nearby)}</h2><ul class="list">${nearby}</ul></section>
      <section><h2>${escapeHtml(words.about)}</h2><dl class="facts">${factRows}</dl><p class="note shows">${escapeHtml(words.shows(airport.tz))}</p></section></article>`;
  const airportData = {
    "@context": "https://schema.org",
    "@type": "Airport",
    name,
    ...(name !== airport.name ? { alternateName: airport.name } : {}),
    ...(airport.iata ? { iataCode: airport.iata } : {}),
    icaoCode: airport.icao,
    geo: {
      "@type": "GeoCoordinates",
      latitude: airport.lat,
      longitude: airport.lon,
      ...(airport.elev === null ? {} : { elevation: airport.elev }),
    },
    address: { "@type": "PostalAddress", addressLocality: localCity(airport, lang), addressCountry: airport.country },
    ...(airport.wikidata ? { sameAs: `https://www.wikidata.org/wiki/${airport.wikidata}` } : {}),
  };
  return {
    path: paths[lang],
    html: frame({
      lang,
      paths,
      title,
      description,
      crumbs: [
        { name: words.home, path: localizedPath(lang, "/") },
        { name: words.index, path: airportIndexPath(lang) },
        { name, path: paths[lang] },
      ],
      data: [airportData],
      body,
      script: script === null ? null : `/${script}`,
      image: card,
    }),
  };
}

export function renderAirportIndex(all: readonly Airport[], lang: PageLang): { path: string; html: string } {
  const words = WORDS[lang];
  const paths = allPaths(airportIndexPath);
  const collator = new Intl.Collator(spec(lang).htmlLang);
  const byCountry = new Map<string, Airport[]>();
  for (const airport of all) byCountry.set(airport.country, [...(byCountry.get(airport.country) ?? []), airport]);
  const groups = [...byCountry]
    .map(([code, members]) => ({ code, name: countryName(code, lang), members }))
    .sort((a, b) => collator.compare(a.name, b.name))
    .map(({ code, name, members }) => {
      const items = members
        .map((airport) => ({ airport, name: airportName(airport, lang) }))
        .sort((a, b) => collator.compare(a.name, b.name))
        .map(
          ({ airport, name: local }) =>
            `<li><a href="${airportPagePath(lang, airport.icao)}"><span class="code">${escapeHtml(codes(airport))}</span> <span class="name">${escapeHtml(local)}</span> <span class="meta">${escapeHtml(localCity(airport, lang))}</span></a></li>`,
        )
        .join("");
      return `<section id="${code.toLowerCase()}"><h2>${escapeHtml(name)}</h2><ul class="list">${items}</ul></section>`;
    })
    .join("");
  const description = words.indexIntro(all.length, byCountry.size);
  return {
    path: paths[lang],
    html: frame({
      lang,
      paths,
      title: words.index,
      description,
      crumbs: [
        { name: words.home, path: localizedPath(lang, "/") },
        { name: words.index, path: paths[lang] },
      ],
      data: [],
      body: `<header><h1>${escapeHtml(words.index)}</h1><p class="lead">${escapeHtml(description)}</p></header>${groups}`,
      script: null,
    }),
  };
}

/** The pages' stylesheet: the storm pages' plus the live block's. */
export const AIRPORT_CSS_FILE = "airports/pages.css";
export const AIRPORT_CSS = `${PAGES_CSS}.links{display:flex;flex-wrap:wrap;gap:8px}
.list{list-style:none;margin:0;padding:0}.list a{display:flex;gap:10px;align-items:baseline;padding:8px 0;border-bottom:1px solid var(--line);text-decoration:none}.list a:hover{background:var(--surface)}
.list .code,.list .meta{font:11px var(--mono);color:var(--muted)}.list .code,.list .meta{flex:none;white-space:nowrap}.list .name{font-weight:600}.list .meta{margin-left:auto;text-align:right}
.raw{margin:8px 0;padding:10px 12px;border:1px solid var(--line);border-radius:6px;background:var(--surface);font:13px/1.5 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.mlegend{display:flex;flex-wrap:wrap;gap:4px 14px;list-style:none;margin:8px 0;padding:0;font:11px var(--mono);color:var(--muted)}.mlegend li{display:flex;align-items:center;gap:6px}.mlegend svg{width:28px;height:8px}
.mrow{margin:6px 0 0}.mrow figcaption{font-size:12px;font-weight:600}.mrow .unit{font:11px var(--mono);color:var(--muted);font-weight:400}.mrow svg,.maxis{display:block;width:100%}
.models .trace{fill:none;stroke:var(--text);stroke-width:1.3}.models .obs{fill:var(--text)}.models .day{stroke:var(--line)}.models .now{stroke:var(--muted);stroke-dasharray:1 2}.models text{font:10px var(--mono);fill:var(--muted)}.maxis text{text-anchor:start}
.climate{display:block;width:100%;margin:6px 0 4px}.climate text{font:10px var(--mono);fill:var(--muted)}.climate .grid{stroke:var(--line)}.climate .band{fill:var(--text);fill-opacity:.11}.climate .band.outer{fill-opacity:.09}
.climate .median{fill:none;stroke:var(--muted);stroke-width:1.2;stroke-dasharray:4 3}.climate .today{fill:none;stroke:var(--text);stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round}.climate circle{fill:var(--text);stroke:var(--bg);stroke-width:2}.climate text.value{font-size:12px;font-weight:700;fill:var(--text)}
.climate rect.month{fill:var(--text);fill-opacity:.42}.climate rect.month.current{fill-opacity:1}.climate text.month.current{fill:var(--text);font-weight:700}.climate text.end{font-size:9.5px;fill:var(--text)}
.standing{font-size:16px;margin:4px 0 2px}.ckey{display:flex;flex-wrap:wrap;gap:3px 14px;list-style:none;margin:2px 0 8px;padding:0;font:11px var(--mono);color:var(--muted)}.ckey li{display:flex;gap:6px;align-items:center}.ckey i{display:inline-block;width:16px;height:8px;border-radius:2px;background:color-mix(in srgb,var(--text) 9%,transparent)}.ckey .inner{background:color-mix(in srgb,var(--text) 19%,transparent)}.ckey .today{height:2px;background:var(--text)}.ckey .median{height:0;border-top:1.5px dashed var(--muted);border-radius:0;background:none}
.category{display:inline-block;padding:0 6px;border-radius:8px;color:#fff;background:#78808c;font:11px var(--mono)}.category[data-category=VFR]{background:#1f8a4c}.category[data-category=MVFR]{background:#1d61c4}.category[data-category=IFR]{background:#c62828}.category[data-category=LIFR]{background:#a52bab}
.airport h1{font-size:clamp(26px,7.2vw,34px)}.airport h1 .issued{white-space:nowrap}
.airport h2{margin:36px 0 10px;padding-top:12px;border-top:1px solid var(--text);font-size:13px}
.airport .facts{grid-template-columns:repeat(2,1fr);gap:14px 18px;margin:14px 0}.airport .facts div{border-top:0;padding-top:0}.airport .facts dd span{white-space:nowrap}#live .facts dd{font-size:15px}
.airport .shows{max-width:40em}
.airport th:first-child,.airport td:first-child{padding-left:0}.airport th:last-child,.airport td:last-child{padding-right:0}.history th{vertical-align:top}.history small{display:block;font-weight:400}
@media (min-width:600px){.taf th:nth-child(2),.taf td:nth-child(2){text-align:left}.airport .facts{grid-template-columns:repeat(4,1fr)}.airport .facts .wide{grid-column:span 2}}
@media (max-width:599px){.history th,.history td{padding-left:4px;padding-right:4px}
.taf thead{display:none}.taf tr{display:flex;flex-wrap:wrap;gap:2px 14px;padding:8px 0;border-bottom:1px solid var(--line)}.taf td{padding:0;border:0;text-align:left;white-space:normal}.taf td:empty{display:none}.taf td:nth-child(1){min-width:4.5em}.taf td:nth-child(2){flex:1 0 70%}}
@media (scripting:enabled){#live[data-pending]{min-height:900px}#live [data-today][data-pending]{min-height:470px}#models[data-pending]{min-height:440px}}
@media screen and (prefers-color-scheme:dark){.climate .band{fill-opacity:.16}.climate .band.outer{fill-opacity:.14}.ckey i{background:color-mix(in srgb,var(--text) 14%,transparent)}.ckey .inner{background:color-mix(in srgb,var(--text) 28%,transparent)}}
`;

// --- the site ------------------------------------------------------------------------

export interface AirportSite {
  files: { fileName: string; source: string }[];
  /** Absolute addresses, for the sitemap. */
  urls: string[];
  /** One day for every address, the last commit to the files the pages
   * are made from (`AIRPORT_PAGE_SOURCES`), the list among them, or the
   * list's `updated` where the history cannot say: the pages' text changes
   * with the list and with their own copy, whatever the live block shows. */
  lastmod: Record<string, string>;
}

/** The Vite entry that builds the live block (`vite.config.ts`). */
export const LIVE_ENTRY = "airport";

/** The live block's file in the bundle, or null when the build has no such
 * entry (the pages are whole without it). */
export function liveScript(
  bundle: Readonly<Record<string, { type: string; fileName: string; name?: string; isEntry?: boolean }>>,
): string | null {
  for (const output of Object.values(bundle))
    if (output.type === "chunk" && output.isEntry && output.name === LIVE_ENTRY) return output.fileName;
  return null;
}

/** The files the pages are made from: the list, the copy and structured
 * data written here, the paths and live-block ids, and which models the
 * forecast section names. The layout shared with the storm pages
 * (`stormpages.ts`) is left out, as it mostly changes with what the storm
 * pages say. */
export const AIRPORT_PAGE_SOURCES: readonly string[] = [
  "web/tooling/airports.json",
  "web/tooling/airportpages.ts",
  "web/src/products/airports/pages.ts",
  "web/src/products/airports/modelchart.ts",
  "web/src/products/airports/climate.ts",
  "web/src/products/airports/fit.ts",
];

/** Every page in every language, and their stylesheet. */
export function buildAirportSite(
  list: AirportList,
  script: string | null,
  cards: ReadonlyMap<string, string> = new Map(),
  climates: ReadonlyMap<string, ClimateConfig> = new Map(),
  revised: RevisedDay = revisedDay,
): AirportSite {
  const files: AirportSite["files"] = [{ fileName: AIRPORT_CSS_FILE, source: AIRPORT_CSS }];
  const urls: string[] = [];
  const lastmod: Record<string, string> = {};
  const day = revised(AIRPORT_PAGE_SOURCES) ?? list.updated;
  const add = (page: { path: string; html: string }) => {
    files.push({ fileName: pageFile(page.path), source: page.html });
    const url = SITE_ORIGIN + page.path;
    urls.push(url);
    lastmod[url] = day;
  };
  const sorted = [...list.airports].sort((a, b) => a.icao.localeCompare(b.icao));
  for (const lang of PAGE_LANGS.map((item) => item.code)) {
    add(renderAirportIndex(sorted, lang));
    for (const airport of sorted) {
      const card = cards.get(airport.icao) ?? null;
      add(renderAirportPage(airport, sorted, lang, script, card, climates.get(airport.icao) ?? null));
    }
  }
  return { files, urls, lastmod };
}
