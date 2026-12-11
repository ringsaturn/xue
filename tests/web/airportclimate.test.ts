// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type FetchLike, ZarrStore } from "../../web/src/decode/zarr/store";
import {
  type AirportClimate,
  bandAt,
  climateDay,
  dayBands,
  dayClimate,
  dayPoints,
  rankOf,
  rankSentence,
  renderDayChart,
  renderYearChart,
  windowDates,
} from "../../web/src/products/airports/climate";
import { readAirportClimate, type StationCodec } from "../../web/src/products/airports/climatestore";
import { renderToday } from "../../web/src/products/airports/live";
import type { LiveConfig } from "../../web/src/products/airports/pages";
import type { Metar } from "../../web/src/products/stations/schema";
import { convertTemperature } from "../../web/src/ui/units";
import {
  airportClimates,
  loadAirportClimates,
  loadAirports,
  renderAirportPage,
  WORDS,
} from "../../web/tooling/airportpages";
import { repositoryRoot } from "./helpers";

const EDITION = "airport-climate/airport-climate.2016-2025";
const FIXTURE = join(repositoryRoot(), "tests/fixtures/airport-climate/expected", EDITION);
const INDEX = JSON.parse(readFileSync(join(FIXTURE, "index.json"), "utf8")) as Record<string, unknown>;
const CLIMATES = airportClimates(INDEX, EDITION);
const LIST = loadAirports(join(repositoryRoot(), "web/tooling/airports.json"));
const RJTT = LIST.airports.find((airport) => airport.icao === "RJTT")!;

let codec: StationCodec;

beforeAll(async () => {
  const wasm = await import("../../web/src/wasm/xue");
  await wasm.default({ module_or_path: readFileSync(join(repositoryRoot(), "web/src/wasm/xue_bg.wasm")) });
  codec = wasm;
});

/** The golden store behind a range-capable origin, `edit` applied to its
 * group document. */
function open(edit: (text: string) => string = (text) => text) {
  const requests: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    const path = url.replace(/^mem:\/\/store\//, "").replace(/\?.*$/, "");
    const range = new Headers(init?.headers).get("Range");
    requests.push(`${path} ${range ?? "whole"}`);
    const file = readFileSync(join(FIXTURE, "climate.zarr", path));
    const body = path === "zarr.json" ? new TextEncoder().encode(edit(file.toString("utf8"))) : new Uint8Array(file);
    if (range === null) return new Response(body, { status: 200 });
    const suffix = /^bytes=-(\d+)$/.exec(range);
    const span = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = suffix ? Math.max(0, body.byteLength - Number(suffix[1])) : Number(span![1]);
    const end = suffix ? body.byteLength : Number(span![2]) + 1;
    return new Response(body.slice(start, end), { status: 206 });
  };
  return { store: new ZarrStore("mem://store", "00000000", { fetch }), requests };
}

function metar(time: string, t: number | null): Metar {
  return { time, raw: `METAR ${time}`, t } as Metar;
}

const config: LiveConfig = {
  icao: "RJTT",
  tz: "Asia/Tokyo",
  lat: 35.553,
  lon: 139.781,
  lang: "en",
  words: WORDS.en.live,
  climate: CLIMATES.get("RJTT")!,
};

describe("the station store", () => {
  it("reads one airport: the group, three shard indexes and three chunks", async () => {
    const { store, requests } = open();
    const climate = (await readAirportClimate(store, codec, "RJTT"))!;
    expect(climate.quantiles.map((value) => Number(value.toFixed(2)))).toEqual([0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95]);
    expect(climate.count[0]).toBe(150);
    expect(climate.temperature).toHaveLength(7 * 24 * 365);
    expect(climate.dailyMean[0]).toBeGreaterThan(climate.dailyMean[365]!);
    expect(requests).toHaveLength(8);
    // The quantiles climb at every hour of every day.
    for (let cell = 0; cell < 24 * 365; cell += 1)
      for (let level = 1; level < 7; level += 1)
        expect(climate.temperature[level * 24 * 365 + cell]!).toBeGreaterThanOrEqual(
          climate.temperature[(level - 1) * 24 * 365 + cell]!,
        );
  });

  it("has no value where the reports are too few", async () => {
    const climate = (await readAirportClimate(open().store, codec, "HAAB"))!;
    const bands = dayBands(climate, 100);
    expect(bands).toHaveLength(25);
    expect(bands.slice(0, 24).filter((band) => band !== null)).toHaveLength(12);
    expect(climate.dailyMean.every(Number.isNaN)).toBe(true);
  });

  it("answers null for an airport it does not hold", async () => {
    expect(await readAirportClimate(open().store, codec, "KJFK")).toBeNull();
  });

  it("refuses another branch, a later version and an array cut otherwise", async () => {
    const read = (edit: (text: string) => string) => readAirportClimate(open(edit).store, codec, "RJTT");
    const replace = (from: string, to: string) => (text: string) => {
      expect(text).toContain(from);
      return text.replace(from, to);
    };
    await expect(read(replace('"version": 1', '"version": 2'))).rejects.toThrow(/version/);
    await expect(read(replace('"xue_station": {', '"xue_polar": {}, "xue_station": {'))).rejects.toThrow(
      /not a station store/,
    );
    await expect(read(replace('"index_location": "end"', '"index_location": "start"'))).rejects.toThrow(
      /index_location|not a station array/,
    );
  });
});

describe("a day on the climate's axis", () => {
  it("counts without February 29", () => {
    expect(climateDay("2026-01-01")).toBe(0);
    expect(climateDay("2028-02-29")).toBe(58);
    expect(climateDay("2028-03-01")).toBe(59);
    expect(climateDay("2026-12-31")).toBe(364);
  });

  it("ends the last day's bands with the first day's midnight", () => {
    const climate: AirportClimate = {
      quantiles: [0.5],
      temperature: Float32Array.from({ length: 24 * 365 }, (_, cell) => cell % 365),
      count: new Uint8Array(24 * 365),
      dailyMean: new Float32Array(730),
    };
    expect(dayBands(climate, 364)[23]).toEqual([364]);
    expect(dayBands(climate, 364)[24]).toEqual([0]);
  });

  it("reads the bands between two hours, and nowhere beside a gap", () => {
    expect(bandAt([[10], [14], null], 0.25)).toEqual([11]);
    expect(bandAt([[10], [14], null], 1)).toEqual([14]);
    expect(bandAt([[10], [14], null], 1.5)).toBeNull();
  });

  it("names the window's dates in the page's language", () => {
    expect(windowDates("2026-01-03", "en")).toEqual({ from: "December 27", to: "January 10" });
    expect(windowDates("2026-12-11", "zh-CN")).toEqual({ from: "12月4日", to: "12月18日" });
  });
});

describe("where a report stands", () => {
  const levels = [0.05, 0.25, 0.5, 0.75, 0.95];
  const values = [0, 10, 20, 20, 30];

  it("interpolates between the quantiles", () => {
    expect(rankOf(5, levels, values)).toBeCloseTo(0.15);
    expect(rankOf(20, levels, values)).toBeCloseTo(0.625);
    expect(rankOf(0, levels, values)).toBeCloseTo(0.05);
    expect(rankOf(-1, levels, values)).toBe(0);
    expect(rankOf(31, levels, values)).toBe(1);
  });

  it("says it to five percent, from the side it is on", () => {
    const say = (rank: number) => rankSentence(WORDS.en.live, rank, { time: "17:00", value: "13 °C", n: "10" });
    expect(say(0.71)).toContain("warmer than about 70%");
    expect(say(0.18)).toContain("colder than about 80%");
    expect(say(0.5)).toContain("close to the median");
    expect(say(1)).toContain("warmer than over 95%");
    expect(say(0)).toContain("colder than over 95%");
    expect(say(0.71)).toContain("past 10 years");
  });
});

describe("the day's section", () => {
  const now = Date.parse("2026-12-11T08:10:00Z");
  const metars = [
    metar("2026-12-11T08:00:00Z", 30),
    metar("2026-12-10T21:30:00Z", 3),
    metar("2026-12-10T14:00:00Z", 2),
  ];

  it("places the day's reports on the airport's clock", () => {
    expect(dayPoints(metars, "Asia/Tokyo", "2026-12-11").map((point) => point.hour)).toEqual([6.5, 17]);
  });

  it("sets the newest report, the chart and the usual extremes", async () => {
    const climate = (await readAirportClimate(open().store, codec, "RJTT"))!;
    const html = renderToday(config, metars, now, climate);
    expect(html).toContain("30 °C at 17:00: warmer than over 95%");
    expect(html).toContain('<svg class="climate"');
    expect(html).toContain(WORDS.en.live.climateHigh);
    expect(html).toContain("from December 4 to December 18, 2016–2025, 150 reports");
  });

  it("stays as it was without the climate, or with too few of its hours", async () => {
    const plain = renderToday(config, metars, now);
    expect(plain).toContain("2 reports");
    expect(plain).not.toContain("svg");
    const climate = (await readAirportClimate(open().store, codec, "RJTT"))!;
    climate.temperature.fill(Number.NaN);
    expect(dayClimate(climate, "2026-12-11", [])).toBeNull();
    expect(renderToday(config, metars, now, climate)).toBe(plain);
  });
});

describe("the charts", () => {
  // Takes one value and nothing else, so a caller that hands it an array's
  // index as the unit is caught.
  const fahrenheit = (...given: number[]) =>
    given.length === 1 ? convertTemperature(given[0]!, "F") : Number.POSITIVE_INFINITY;
  const bands = Array.from({ length: 25 }, () => [8, 9, 10, 11, 12]);
  const quantiles = [0.1, 0.25, 0.5, 0.75, 0.9];

  it("draws the bands and the line in one unit", () => {
    const svg = renderDayChart({
      bands,
      quantiles,
      points: [{ hour: 3, t: 10, time: "" }],
      convert: fahrenheit,
      label: "",
    });
    const median = /class="median" d="M[\d.]+ ([\d.]+)/.exec(svg)![1];
    const report = /<circle cx="[\d.]+" cy="([\d.]+)"/.exec(svg)![1];
    expect(report).toBe(median);
    expect(svg).toContain(">50°</text>");
  });

  it("is drawn at the width it is shown at", () => {
    const draw = (width: number) =>
      renderDayChart({ bands, quantiles, points: [], convert: (value) => value, label: "", width });
    expect(draw(884)).toContain('viewBox="0 0 884 230" height="230"');
    expect(draw(354)).toContain('viewBox="0 0 354 192" height="192"');
    expect(draw(354)).not.toContain(">03:00<");
  });

  it("breaks the bands at a gap", () => {
    const gap = bands.map((band, hour) => (hour === 5 ? null : band));
    const svg = renderDayChart({ bands: gap, quantiles, points: [], convert: (value) => value, label: "" });
    expect(/class="median" d="([^"]*)"/.exec(svg)![1]!.match(/M/g)).toHaveLength(2);
  });

  it("draws the months there are and marks the present one", () => {
    const high = [10, null, ...Array.from({ length: 10 }, () => 20)];
    const low = [1, null, ...Array.from({ length: 10 }, () => 12)];
    const svg = renderYearChart({ high, low, lang: "en", convert: (value) => value, current: 11, label: "" });
    expect(svg.match(/<rect/g)).toHaveLength(11);
    expect(svg).toMatch(/class="month current"[^>]*>Dec</);
    const none = Array.from({ length: 12 }, () => null);
    expect(
      renderYearChart({ high: none, low: none, lang: "en", convert: (value) => value, current: 0, label: "" }),
    ).toBe("");
  });
});

describe("the static page", () => {
  it("carries the year chart and where the climate is read", () => {
    const { html } = renderAirportPage(RJTT, LIST.airports, "zh", null, null, CLIMATES.get("RJTT")!);
    expect(html).toContain('<section id="year"><h2>全年气温</h2>');
    expect(html).toContain("2016–2025 年本机场 METAR");
    expect(html).toContain(`"store":"${EDITION}/climate.zarr"`);
    expect(html.indexOf('id="year"')).toBeLessThan(html.indexOf(WORDS.zh.nearby));
  });

  it("leaves the chart out without a month to show, and both without an edition", () => {
    const half = renderAirportPage(RJTT, LIST.airports, "en", null, null, CLIMATES.get("HAAB")!).html;
    expect(half).not.toContain('id="year"');
    const none = renderAirportPage(RJTT, LIST.airports, "en", null).html;
    expect(none).not.toContain('id="year"');
    expect(none).toContain('"climate":null');
  });

  it("refuses an index of another shape", () => {
    expect(() => airportClimates({ ...INDEX, schemaVersion: 2 }, EDITION)).toThrow(/schemaVersion/);
  });
});

describe("the build's read of the live edition", () => {
  const pointer = readFileSync(join(FIXTURE, "../../latest-airport-climate.json"), "utf8");
  const root = "https://data.example/xue/";
  const serve = (answer: (path: string) => Response) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      asked.push(url.pathname);
      return answer(url.pathname);
    });
    return asked;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows the pointer to the index", async () => {
    const asked = serve((path) => new Response(path.endsWith("index.json") ? JSON.stringify(INDEX) : pointer));
    expect((await loadAirportClimates(root)).get("RJTT")).toEqual(CLIMATES.get("RJTT"));
    expect(asked).toEqual(["/xue/latest-airport-climate.json", `/xue/${EDITION}/index.json`]);
  });

  it("is silent where the root publishes none", async () => {
    const warnings: string[] = [];
    const asked = serve(() => new Response("", { status: 404 }));
    expect((await loadAirportClimates(root, (message) => warnings.push(message), [0])).size).toBe(0);
    expect(asked).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it("tries a failed read again, and says when it gives up", async () => {
    const warnings: string[] = [];
    const asked = serve(() => new Response("", { status: 503 }));
    expect((await loadAirportClimates(root, (message) => warnings.push(message), [0, 0])).size).toBe(0);
    expect(asked).toHaveLength(3);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("HTTP 503");
  });
});
