/**
 * The warming page (`/warming`): the ERA5 annual mean 2 m temperature
 * anomaly a year at a time on a map, beside the record's own series.
 *
 * Two sources, read apart. The record (`products/climate/record.ts`) ships
 * in the page: the global and band means of every year, which the readout,
 * the charts, the year track and the table are made of, so they stand
 * whatever the data root answers. The map is the showcase case's anomaly
 * bundle (`casedata.ts`), a frame a year, drawn through the shell's palette
 * for it; where the case cannot be read the map says so in one line and the
 * rest of the page is unchanged.
 *
 * The store's anomaly is against the record's own period. The anomaly
 * against 1991–2020 and the linear trend are derived here from the frames
 * (`products/climate/warming.ts`) and need every one of them: the year on
 * screen is read first, the others behind it, and the two controls that
 * need them open when they are in.
 */

import type { ProbeCell } from "../../features/probe/probe";
import { formatCoordinate } from "../../map/grid/coordinates";
import { coordinateFormat, onMapPrefsChange } from "../../map/mapprefs";
import { ANOMALY_BUNDLE, CLIMATE_CASE_ID, formatYears } from "../../products/climate/case";
import {
  formatDifference,
  formatPerDecade,
  plainNumber,
  signedNumber,
  temperatureUnit,
} from "../../products/climate/format";
import { CLIMATE_RECORD } from "../../products/climate/record";
import {
  type AnomalyScale,
  BAND_SPAN,
  codeColour,
  registeredScale,
  STRIPE_SPAN,
  scaleOf,
  stripeColours,
  TREND_SPAN,
} from "../../products/climate/scale";
import {
  anomalies,
  BASELINES,
  type BaselineId,
  codeValue,
  FIRST_YEAR,
  FrameSums,
  LAST_YEAR,
  type Period,
  rankOf,
  shiftedValue,
  shiftToBaseline,
  slopePerDecade,
  spanCode,
  trendCodes,
  trendPerDecade,
  valueCode,
  warmestIndices,
  YEAR_COUNT,
} from "../../products/climate/warming";
import { applyPageMeta } from "../../site/pagemeta";
import { element, required } from "../../ui/dom";
import { formatBboxDegrees, formatPointDegrees } from "../../ui/format";
import { caseHref, type MessageKey, onLocaleChange, t } from "../../ui/i18n/i18n";
import { onThemeChange } from "../../ui/theme";
import { convertTemperature, convertTemperatureDelta, onUnitsChange } from "../../ui/units";
import { openWarmingCase, type WarmingCase } from "./casedata";
import { type BandGrid, bandGrid, type SeriesChart, seriesChart } from "./charts";
import { FieldMap, type MapPlace } from "./fieldmap";

type View = "anomaly" | "trend";

/** Where the map's data stands: the case being opened, its frames being
 * read, every frame in and the derived fields made, or no data to draw. */
type MapData = "opening" | "loading" | "ready" | "absent";

interface Pin {
  cell: ProbeCell;
  /** The place's anomaly a year against the record's own period, as the
   * store holds it; null while it is being read. */
  series: (number | null)[] | null;
  failed: boolean;
}

/** The year the page opens on, and the place the map opens over. */
const OPENING_YEAR = 2024;
const OPENING_VIEW: [number, number] = [100, 50];
/** Playback: a year's stay, and the last year's before it starts over. */
const STEP_MS = 420;
const LAST_STEP_MS = 1600;
const WARMEST = 5;
/** The field's 0.25° cell, as the scale a coordinate reference is cut to. */
const CELL_METRES = 25_000;
/** Frames against the other baseline kept made: the one on the map and the
 * ones a blend runs between. */
const SHIFTED_KEPT = 4;
const LEGEND_STOPS = 32;
/** The legend's ticks, as shares of the scale's end. The palette holds its
 * end colours past the ends, so the two outer ticks read "at or beyond". */
const LEGEND_TICKS = [-1, -0.5, 0, 0.5, 1];

function placeText(latitude: number, longitude: number): string {
  return (
    formatCoordinate(coordinateFormat, latitude, longitude, CELL_METRES) ??
    `${formatPointDegrees(latitude, "NS")} ${formatPointDegrees(longitude, "EW")}`
  );
}

function bandLabel(band: { south: number; north: number }): string {
  return `${formatBboxDegrees(band.south, "NS")}–${formatBboxDegrees(band.north, "NS")}`;
}

/** The year a key moves a chart's cursor to, or null for another key. */
function yearKey(event: KeyboardEvent, from: number): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  switch (event.key) {
    case "ArrowLeft":
      return Math.max(0, from - 1);
    case "ArrowRight":
      return Math.min(YEAR_COUNT - 1, from + 1);
    case "Home":
      return 0;
    case "End":
      return YEAR_COUNT - 1;
    default:
      return null;
  }
}

/** Draw into `host` at its width, and again whenever the width changes;
 * the call returned draws again at the same width. */
function fitted(host: HTMLElement, draw: (width: number) => void): () => void {
  let drawn = 0;
  const run = (again: boolean): void => {
    const width = Math.round(host.clientWidth);
    if (width === 0 || (!again && width === drawn)) return;
    drawn = width;
    draw(width);
  };
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => run(false)).observe(host);
  return () => run(true);
}

export function mountWarming(): void {
  const eyebrow = required("warming-eyebrow");
  const viewGroup = required("warming-view");
  const baselineGroup = required("warming-baseline");
  const projectionGroup = required("warming-projection");
  const mapBox = required("warming-mapbox");
  const mapStatus = required("warming-map-status");
  const tip = required("warming-tip");
  const presets = required("warming-presets");
  const legend = required("warming-legend");
  const legendBar = required("warming-legend-bar");
  const legendTicks = required("warming-legend-ticks");
  const legendUnit = required("warming-legend-unit");
  const hint = required("warming-hint");
  const progress = required("warming-progress");
  const yearText = required("warming-year");
  const facts = required("warming-facts");
  const pinRow = required("warming-pin");
  const pinText = required("warming-pin-text");
  const seriesHeading = required("warming-series-heading");
  const seriesKey = required("warming-series-key");
  const seriesHost = required("warming-series");
  const seriesReadout = required("warming-series-readout");
  const bandsHeading = required("warming-bands-heading");
  const bandsHost = required("warming-bands");
  const bandsReadout = required("warming-bands-readout");
  const warmest = required("warming-warmest");
  const playButton = required<HTMLButtonElement>("warming-play");
  const stripes = required("warming-stripes");
  const marker = required("warming-marker");
  const slider = required<HTMLInputElement>("warming-slider");
  const yearLabels = required("warming-years");
  const stripeCaption = required("warming-stripe-caption");
  const table = required<HTMLTableElement>("warming-table");
  const caseLink = required<HTMLAnchorElement>("warming-case-link");

  const state = {
    year: Math.max(0, Math.min(YEAR_COUNT - 1, OPENING_YEAR - FIRST_YEAR)),
    baseline: "record" as BaselineId,
    view: "anomaly" as View,
    globe: true,
    playing: false,
  };
  let pin: Pin | null = null;
  /** The codebook and palette: the registry's until the store is open,
   * then the store's own. Null on a build that knows neither. */
  let scale: AnomalyScale | null = registeredScale();
  let source: WarmingCase | null = null;
  let mapData: MapData = "opening";
  /** Why the map has nothing to draw, when it has not. */
  let mapFailure: MessageKey | null = null;
  const planes: (Uint8Array | null)[] = Array.from({ length: YEAR_COUNT }, () => null);
  let loaded = 0;
  let means: Float32Array | null = null;
  let slopes: Float32Array | null = null;
  let trendPlane: Uint8Array | null = null;
  const shifted = new Map<number, Uint8Array>();
  let timer = 0;

  // The basemap takes its ground from the field named on the body
  // (`map/basemap.ts`), as the viewer's does from the layer on screen.
  document.body.dataset.variable = ANOMALY_BUNDLE;
  const field = new FieldMap(required("warming-map"), OPENING_VIEW, {
    hovered: (at) => showTip(at),
    pressed: (longitude, latitude) => pinAt(longitude, latitude),
    failed: (reason) => failMap(reason === "lost" ? "webglLost" : "webglUnavailable"),
  });

  // --- the record's series, against the baseline on screen -----------------------

  const year = (): number => FIRST_YEAR + state.year;
  const period = (): Period => BASELINES[state.baseline];
  const globalAnomalies = (): number[] => anomalies(CLIMATE_RECORD.global, FIRST_YEAR, period());

  /** The pinned place's years against the baseline on screen. The store's
   * values are against the record's own period already; for the other
   * baseline the place's own mean over it is taken off. */
  function pinSeries(): (number | null)[] | null {
    const raw = pin?.series ?? null;
    if (raw === null || state.baseline === "record") return raw;
    const [from, to] = period();
    let sum = 0;
    let count = 0;
    raw.forEach((value, index) => {
      const at = FIRST_YEAR + index;
      if (value === null || at < from || at > to) return;
      sum += value;
      count += 1;
    });
    return raw.map((value) => (value === null || count === 0 ? null : value - sum / count));
  }

  // --- the map ---------------------------------------------------------------------

  /** The plane the view asks for, or null while what it is made of is not
   * read yet. */
  function currentPlane(): Uint8Array | null {
    if (state.view === "trend") return trendPlane;
    const plane = planes[state.year] ?? null;
    if (plane === null || state.baseline === "record") return plane;
    if (means === null || scale === null) return null;
    let made = shifted.get(state.year);
    if (!made) {
      made = shiftToBaseline(plane, means, scale.codebook);
      shifted.set(state.year, made);
      // The oldest goes: a Map keeps the order its keys were set in.
      if (shifted.size > SHIFTED_KEPT) shifted.delete(shifted.keys().next().value as number);
    }
    return made;
  }

  function drawMap(blend: boolean): void {
    if (mapData !== "absent") {
      const plane = currentPlane();
      if (plane) field.show(plane, blend);
    }
    syncMapStatus();
  }

  function syncMapStatus(): void {
    const waiting = mapData === "opening" || (mapData !== "absent" && currentPlane() === null);
    const key: MessageKey | null = mapFailure ?? (waiting ? "warmingMapLoading" : null);
    mapStatus.hidden = key === null;
    if (key !== null) mapStatus.textContent = t(key);
    hint.hidden = mapData === "absent";
  }

  /** The map has no data to draw, for good: the field comes off, and the
   * controls that only the record needs stay. */
  function failMap(key: MessageKey): void {
    mapFailure = key;
    mapData = "absent";
    field.hide();
    field.setPin(null);
    pin = null;
    // Nothing more is read: the frames still asked for are let go.
    source?.close();
    if (state.view === "trend") state.view = "anomaly";
    renderAll();
  }

  /** The next frame to read: the year on screen, else the first not read. */
  function nextFrame(): number | null {
    if (planes[state.year] === null) return state.year;
    const index = planes.indexOf(null);
    return index === -1 ? null : index;
  }

  /** Let the page take a turn between two passes over the grid. */
  const pause = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve));

  async function readFrames(opened: WarmingCase, codes: AnomalyScale): Promise<void> {
    const gathered = new FrameSums(
      opened.metadata.grid.width * opened.metadata.grid.height,
      YEAR_COUNT,
      [BASELINES.normal[0] - FIRST_YEAR, BASELINES.normal[1] - FIRST_YEAR],
      codes.codebook,
    );
    // The map may be given up while a frame is on its way (a WebGL context
    // lost for good): what arrives after that is dropped.
    const givenUp = (): boolean => mapData === "absent";
    for (let index = nextFrame(); index !== null; index = nextFrame()) {
      const plane = await opened.frame(index);
      if (givenUp()) return;
      planes[index] = plane;
      gathered.add(index, plane);
      loaded += 1;
      if (index === state.year && state.view === "anomaly") drawMap(state.playing);
      renderProgress();
    }
    // Every year is in: the two derived fields, a pass over the grid each.
    await pause();
    means = gathered.baselineMeans();
    await pause();
    slopes = gathered.slopes();
    await pause();
    if (givenUp()) return;
    trendPlane = trendCodes(slopes, codes.codebook, TREND_SPAN, codes.rampSpan);
    mapData = "ready";
    syncControls();
    renderProgress();
    drawMap(false);
  }

  async function openCase(): Promise<void> {
    try {
      const opened = await openWarmingCase();
      const codes = scaleOf(opened.variable, opened.identity);
      if (codes === null) {
        opened.close();
        throw new Error("the anomaly's codebook is not linear");
      }
      source = opened;
      scale = codes;
      mapData = "loading";
      field.setGrid(opened.metadata);
      field.setPalette(codes.palette);
      renderAll();
      await readFrames(opened, codes);
    } catch (error) {
      console.warn("warming: the map's data is not read:", error instanceof Error ? error.message : error);
      // A failure the map has already named (no WebGL) keeps its line.
      if (mapFailure === null) failMap("warmingMapUnavailable");
    }
  }

  /** A cell's reading for the view on screen, as text; null where there is
   * none to give. */
  function cellText(cell: ProbeCell): string | null {
    if (scale === null) return null;
    if (state.view === "trend") {
      const slope = slopes === null ? null : slopePerDecade(scale.codebook, slopes[cell.index] ?? Number.NaN);
      return slope === null ? null : formatPerDecade(slope);
    }
    const code = planes[state.year]?.[cell.index];
    if (code === undefined) return null;
    const value =
      state.baseline === "record"
        ? codeValue(scale.codebook, code)
        : means === null
          ? null
          : shiftedValue(scale.codebook, code, means[cell.index] ?? Number.NaN);
    return value === null ? null : formatDifference(value, 1);
  }

  function showTip(at: MapPlace | null): void {
    const cell = at === null || mapData === "absent" ? null : (source?.cell(at.longitude, at.latitude) ?? null);
    const reading = cell === null ? null : cellText(cell);
    tip.hidden = at === null || cell === null || reading === null;
    if (at === null || cell === null || reading === null) return;
    tip.textContent = `${placeText(cell.latitude, cell.longitude)} · ${reading}`;
    tip.style.left = `${at.x}px`;
    tip.style.top = `${at.y}px`;
  }

  // --- the pinned place --------------------------------------------------------------

  function pinAt(longitude: number, latitude: number): void {
    if (source === null || scale === null || mapData === "absent") return;
    const cell = source.cell(longitude, latitude);
    if (cell === null) return;
    const next: Pin = { cell, series: null, failed: false };
    pin = next;
    field.setPin([cell.longitude, cell.latitude]);
    if (mapData === "ready") {
      // Every frame is in memory: the cell's years are a byte of each.
      const { codebook } = scale;
      next.series = planes.map((plane) =>
        plane ? codeValue(codebook, plane[cell.index] ?? codebook.nodataCode) : null,
      );
    } else {
      source
        .series(cell)
        .then((series) => {
          if (pin !== next) return;
          if (series.length !== YEAR_COUNT) throw new Error(`a series of ${series.length} values`);
          next.series = series;
          renderPinned();
        })
        .catch((error: unknown) => {
          if (pin !== next) return;
          console.warn("warming: the place's series is not read:", error instanceof Error ? error.message : error);
          next.failed = true;
          renderPinned();
        });
    }
    renderPinned();
  }

  function clearPin(): void {
    pin = null;
    field.setPin(null);
    renderPinned();
  }

  function renderPin(): void {
    pinRow.hidden = pin === null;
    if (pin === null) return;
    const place = placeText(pin.cell.latitude, pin.cell.longitude);
    const series = pinSeries();
    if (pin.failed) pinText.textContent = `${place} · ${t("warmingPinFailed")}`;
    else if (series === null) pinText.textContent = `${place} · ${t("warmingPinLoading")}`;
    else {
      const value = series[state.year] ?? null;
      const parts = [place, `${year()}: ${value === null ? "–" : formatDifference(value, 1)}`];
      const whole = series.filter((each): each is number => each !== null);
      if (whole.length === series.length) parts.push(formatPerDecade(trendPerDecade(whole)));
      pinText.textContent = parts.join(" · ");
    }
  }

  function renderPinned(): void {
    renderPin();
    redrawSeries();
  }

  // --- the readout -------------------------------------------------------------------

  function renderReadout(): void {
    const { global } = CLIMATE_RECORD;
    yearText.textContent = String(year());
    const rows: [string, string][] = [
      [
        t("warmingFactMean"),
        `${plainNumber(convertTemperature(global[state.year] ?? Number.NaN), 2)} ${temperatureUnit()}`,
      ],
      [
        t("warmingFactAnomaly", { period: formatYears(period()) }),
        formatDifference(globalAnomalies()[state.year] ?? 0, 2),
      ],
      [t("warmingFactRank", { count: YEAR_COUNT }), `${rankOf(global, state.year)} / ${YEAR_COUNT}`],
      [t("warmingFactTrend"), formatPerDecade(trendPerDecade(global))],
    ];
    facts.replaceChildren(
      ...rows.map(([term, value]) => {
        const row = element("div", "");
        row.append(element("dt", "", term), element("dd", "", value));
        return row;
      }),
    );
  }

  // --- the series chart --------------------------------------------------------------

  let seriesDrawn: SeriesChart | null = null;
  let seriesValues: { global: number[]; place: (number | null)[] | null } = { global: [], place: null };
  let seriesCursor: number | null = null;

  function seriesText(index: number): string {
    const parts = [String(FIRST_YEAR + index)];
    const global = seriesValues.global[index];
    if (global !== undefined) parts.push(`${t("warmingGlobal")} ${signedNumber(global, 2)} ${temperatureUnit()}`);
    const place = seriesValues.place?.[index] ?? null;
    if (place !== null) parts.push(`${t("warmingPlace")} ${signedNumber(place, 1)} ${temperatureUnit()}`);
    return parts.join(" · ");
  }

  function syncSeriesCursor(): void {
    const cross = seriesHost.querySelector(".warming-cross");
    if (cross && seriesDrawn) {
      if (seriesCursor === null) cross.setAttribute("visibility", "hidden");
      else {
        const at = seriesDrawn.x(seriesCursor).toFixed(1);
        cross.setAttribute("x1", at);
        cross.setAttribute("x2", at);
        cross.setAttribute("visibility", "visible");
      }
    }
    seriesReadout.textContent = seriesText(seriesCursor ?? state.year);
  }

  const redrawSeries = fitted(seriesHost, (width) => {
    const [from, to] = period();
    const place = pinSeries();
    seriesValues = {
      global: globalAnomalies().map((value) => convertTemperatureDelta(value)),
      place: place?.map((value) => (value === null ? null : convertTemperatureDelta(value))) ?? null,
    };
    seriesDrawn = seriesChart({
      width,
      firstYear: FIRST_YEAR,
      global: seriesValues.global,
      place: seriesValues.place,
      selected: state.year,
      baseline: [from - FIRST_YEAR, to - FIRST_YEAR],
      signed: signedNumber,
    });
    seriesHost.innerHTML = seriesDrawn.svg;
    const heading = t("warmingSeriesHeading", { unit: temperatureUnit() });
    seriesHeading.textContent = heading;
    seriesHost.setAttribute("aria-label", `${heading}. ${t("warmingChartKeys")}`);
    const key: [string, string][] = [["is-global", t("warmingGlobal")]];
    if (pin) key.push(["is-place", `${t("warmingPlace")} ${placeText(pin.cell.latitude, pin.cell.longitude)}`]);
    key.push(["is-fit", t("warmingFactTrend")], ["is-base", `${t("warmingKeyBaseline")} ${formatYears(period())}`]);
    seriesKey.replaceChildren(
      ...key.map(([mark, label]) => {
        const item = element("li", "");
        const swatch = element("i", `warming-key-mark ${mark}`);
        swatch.setAttribute("aria-hidden", "true");
        item.append(swatch, label);
        return item;
      }),
    );
    syncSeriesCursor();
  });

  // --- the band grid -----------------------------------------------------------------

  let bandsDrawn: BandGrid | null = null;
  let bandValues: number[][] = [];
  let bandCursor: { index: number; row: number } | null = null;

  function bandText(cursor: { index: number; row: number }): string {
    const band = CLIMATE_RECORD.bands[cursor.row];
    const value = bandValues[cursor.row]?.[cursor.index];
    if (!band || value === undefined) return "";
    return [
      String(FIRST_YEAR + cursor.index),
      `${bandLabel(band)} ${formatDifference(value, 2)}`,
      formatPerDecade(trendPerDecade(band.mean)),
    ].join(" · ");
  }

  function syncBandCursor(): void {
    const mark = bandsHost.querySelector(".warming-band-cursor");
    if (mark && bandsDrawn) {
      if (bandCursor === null) mark.setAttribute("visibility", "hidden");
      else {
        const box = bandsDrawn.cell(bandCursor.index, bandCursor.row);
        mark.setAttribute("x", box.x.toFixed(2));
        mark.setAttribute("y", box.y.toFixed(2));
        mark.setAttribute("visibility", "visible");
      }
    }
    // With no cell under the cursor the line says what the colours span.
    bandsReadout.textContent =
      bandCursor === null
        ? t("warmingBandsScale", { span: `${plainNumber(convertTemperatureDelta(BAND_SPAN), 1)} ${temperatureUnit()}` })
        : bandText(bandCursor);
  }

  const redrawBands = fitted(bandsHost, (width) => {
    const codes = scale;
    bandValues = CLIMATE_RECORD.bands.map((band) => anomalies(band.mean, FIRST_YEAR, period()));
    bandsDrawn = bandGrid({
      width,
      firstYear: FIRST_YEAR,
      years: YEAR_COUNT,
      rows: CLIMATE_RECORD.bands.map((band, row) => ({
        label: bandLabel(band),
        colours: (bandValues[row] ?? []).map((value) =>
          codes === null ? null : codeColour(codes, spanCode(codes.codebook, value, BAND_SPAN, codes.rampSpan)),
        ),
        value: signedNumber(convertTemperatureDelta(bandValues[row]?.[state.year] ?? 0), 2),
      })),
      selected: state.year,
    });
    bandsHost.innerHTML = bandsDrawn.svg;
    const heading = t("warmingBandsHeading", { year: year(), unit: temperatureUnit() });
    bandsHeading.textContent = heading;
    bandsHost.setAttribute("aria-label", `${heading}. ${t("warmingChartKeys")}`);
    syncBandCursor();
  });

  // --- the warmest years, the year track, the legend, the table --------------------------

  function renderWarmest(): void {
    const { global } = CLIMATE_RECORD;
    warmest.replaceChildren(
      ...warmestIndices(global, WARMEST).map((index) => {
        const item = element("li", "");
        const button = element("button", "", String(FIRST_YEAR + index));
        button.type = "button";
        button.dataset.index = String(index);
        button.setAttribute("aria-pressed", String(index === state.year));
        button.append(
          element(
            "small",
            "",
            `${plainNumber(convertTemperature(global[index] ?? Number.NaN), 2)} ${temperatureUnit()}`,
          ),
        );
        item.append(button);
        return item;
      }),
    );
  }

  function stripeTitle(index: number): string {
    return `${FIRST_YEAR + index}: ${formatDifference(globalAnomalies()[index] ?? 0, 2)}`;
  }

  function syncTrack(): void {
    marker.style.left = `${(state.year / YEAR_COUNT) * 100}%`;
    marker.style.width = `${100 / YEAR_COUNT}%`;
    slider.max = String(YEAR_COUNT - 1);
    slider.value = String(state.year);
    slider.setAttribute("aria-valuetext", stripeTitle(state.year));
  }

  function renderTrack(): void {
    const colours = scale === null ? null : stripeColours(scale, state.baseline);
    stripes.replaceChildren(
      ...Array.from({ length: YEAR_COUNT }, (_, index) => {
        const stripe = element("i", "");
        const colour = colours?.[index];
        if (colour !== undefined) stripe.style.background = colour;
        return stripe;
      }),
    );
    yearLabels.replaceChildren(
      ...Array.from({ length: YEAR_COUNT }, (_, index) => index)
        .filter((index) => (FIRST_YEAR + index) % 5 === 0)
        .map((index) => {
          const label = element("span", "", String(FIRST_YEAR + index));
          label.style.left = `${((index + 0.5) / YEAR_COUNT) * 100}%`;
          return label;
        }),
    );
    stripeCaption.textContent = t("warmingStripeCaption", {
      period: formatYears(period()),
      span: `${plainNumber(convertTemperatureDelta(STRIPE_SPAN), 1)} ${temperatureUnit()}`,
    });
    syncTrack();
  }

  function renderLegend(): void {
    legend.hidden = scale === null;
    if (scale === null) return;
    const codes = scale;
    const stops = Array.from({ length: LEGEND_STOPS + 1 }, (_, index) => {
      const share = index / LEGEND_STOPS;
      const colour = codeColour(codes, valueCode(codes.codebook, (share * 2 - 1) * codes.rampSpan));
      return `${colour} ${(share * 100).toFixed(1)}%`;
    });
    legendBar.style.background = `linear-gradient(to right, ${stops.join(", ")})`;
    const end = state.view === "trend" ? TREND_SPAN : codes.rampSpan;
    legendTicks.replaceChildren(
      ...LEGEND_TICKS.map((share) => {
        // As many decimals as the value has, to two: 2.5, 1.25, 1.
        const value = Math.round(convertTemperatureDelta(share * end) * 100) / 100;
        const digits = Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2;
        const edge = share === -1 ? "≤ " : share === 1 ? "≥ " : "";
        const place = share === -1 ? "is-start" : share === 1 ? "is-end" : "";
        const tick = element("span", place, `${edge}${value === 0 ? "0" : signedNumber(value, digits)}`);
        tick.style.left = `${(share + 1) * 50}%`;
        return tick;
      }),
    );
    legendUnit.textContent =
      state.view === "trend"
        ? t("warmingLegendTrend", { period: formatYears(BASELINES.record), unit: temperatureUnit() })
        : t("warmingLegendAnomaly", { year: year(), period: formatYears(period()), unit: temperatureUnit() });
  }

  function renderTable(): void {
    const { global } = CLIMATE_RECORD;
    const against = globalAnomalies();
    const head = element("tr", "");
    for (const label of [
      t("warmingYear"),
      t("warmingTableMean", { unit: temperatureUnit() }),
      t("warmingTableAnomaly", { period: formatYears(period()), unit: temperatureUnit() }),
    ]) {
      const cell = element("th", "", label);
      cell.scope = "col";
      head.append(cell);
    }
    const thead = element("thead", "");
    thead.append(head);
    const tbody = element("tbody", "");
    global.forEach((value, index) => {
      const row = element("tr", "");
      const first = element("th", "", String(FIRST_YEAR + index));
      first.scope = "row";
      row.append(
        first,
        element("td", "", plainNumber(convertTemperature(value), 2)),
        element("td", "", signedNumber(convertTemperatureDelta(against[index] ?? 0), 2)),
      );
      tbody.append(row);
    });
    table.replaceChildren(thead, tbody);
  }

  function renderProgress(): void {
    progress.hidden = mapData !== "loading";
    if (mapData !== "loading") return;
    progress.textContent = t("warmingFramesProgress", {
      period: formatYears(BASELINES.normal),
      loaded,
      total: YEAR_COUNT,
    });
  }

  // --- the controls --------------------------------------------------------------------

  /** A control whose field needs every frame is shut until they are in,
   * and says why. */
  function lock(button: HTMLButtonElement, locked: boolean): void {
    button.disabled = locked;
    button.title = locked ? t("warmingNeedsFrames") : "";
  }

  function syncControls(): void {
    for (const button of viewGroup.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
      if (button.dataset.view === "trend") lock(button, mapData !== "ready");
    }
    const [record, normal] = [formatYears(BASELINES.record), formatYears(BASELINES.normal)];
    for (const button of baselineGroup.querySelectorAll("button")) {
      const id = button.dataset.baseline;
      button.textContent = id === "normal" ? normal : record;
      button.setAttribute("aria-pressed", String(id === state.baseline));
      // Without a map to draw, the other baseline is the record's alone to
      // show and needs no frame.
      if (id === "normal") lock(button, mapData === "opening" || mapData === "loading");
    }
    for (const button of projectionGroup.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String((button.dataset.projection === "globe") === state.globe));
    }
    mapBox.dataset.projection = state.globe ? "globe" : "flat";
    playButton.setAttribute("aria-pressed", String(state.playing));
    playButton.setAttribute("aria-label", t(state.playing ? "pauseAnimation" : "playAnimation"));
    caseLink.hidden = source === null;
    caseLink.href = caseHref(CLIMATE_CASE_ID);
  }

  /** What changes with the year alone. */
  function renderYear(blend: boolean): void {
    renderReadout();
    renderPin();
    redrawSeries();
    redrawBands();
    for (const button of warmest.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.index) === state.year));
    }
    syncTrack();
    renderLegend();
    if (state.view === "anomaly") drawMap(blend);
  }

  function renderAll(): void {
    eyebrow.textContent = t("warmingEyebrow", { from: FIRST_YEAR, to: LAST_YEAR });
    field.setLabel(t("warmingMapAria"));
    syncControls();
    renderReadout();
    renderPin();
    redrawSeries();
    redrawBands();
    renderWarmest();
    renderTrack();
    renderLegend();
    renderTable();
    renderProgress();
    drawMap(false);
  }

  function setYear(index: number, blend = false): void {
    const next = Math.max(0, Math.min(YEAR_COUNT - 1, Math.round(index)));
    if (!Number.isFinite(next) || next === state.year) return;
    state.year = next;
    renderYear(blend);
  }

  function stop(): void {
    if (!state.playing) return;
    state.playing = false;
    window.clearTimeout(timer);
    syncControls();
  }

  function tick(): void {
    if (!state.playing) return;
    setYear(state.year === YEAR_COUNT - 1 ? 0 : state.year + 1, true);
    timer = window.setTimeout(tick, state.year === YEAR_COUNT - 1 ? LAST_STEP_MS : STEP_MS);
  }

  function play(): void {
    state.playing = true;
    if (state.year === YEAR_COUNT - 1) setYear(0, true);
    timer = window.setTimeout(tick, STEP_MS);
    syncControls();
  }

  viewGroup.addEventListener("click", (event) => {
    const view = (event.target as Element).closest("button")?.dataset.view;
    if ((view !== "anomaly" && view !== "trend") || view === state.view) return;
    state.view = view;
    syncControls();
    renderLegend();
    drawMap(false);
  });
  baselineGroup.addEventListener("click", (event) => {
    const baseline = (event.target as Element).closest("button")?.dataset.baseline;
    if ((baseline !== "record" && baseline !== "normal") || baseline === state.baseline) return;
    state.baseline = baseline;
    renderAll();
  });
  projectionGroup.addEventListener("click", (event) => {
    const projection = (event.target as Element).closest("button")?.dataset.projection;
    if (projection !== "globe" && projection !== "flat") return;
    state.globe = projection === "globe";
    // The box takes the projection's shape before the map measures it.
    syncControls();
    field.setGlobe(state.globe);
  });
  presets.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    const longitude = Number(button?.dataset.lon);
    const latitude = Number(button?.dataset.lat);
    if (button && Number.isFinite(longitude) && Number.isFinite(latitude)) field.lookAt(longitude, latitude);
  });
  required("warming-pin-clear").addEventListener("click", clearPin);
  warmest.addEventListener("click", (event) => {
    const index = (event.target as Element).closest("button")?.dataset.index;
    if (index === undefined) return;
    stop();
    setYear(Number(index));
  });
  playButton.addEventListener("click", () => (state.playing ? stop() : play()));
  slider.addEventListener("input", () => {
    stop();
    setYear(Number(slider.value));
  });
  // The slider lies over the stripes, so a stripe's own title would never
  // show: the slider says the year under the pointer instead.
  slider.addEventListener("pointermove", (event) => {
    const box = slider.getBoundingClientRect();
    const index = Math.floor(((event.clientX - box.left) / Math.max(1, box.width)) * YEAR_COUNT);
    slider.title = stripeTitle(Math.max(0, Math.min(YEAR_COUNT - 1, index)));
  });

  const pointerIndex = (host: HTMLElement, drawn: { indexAt(x: number): number }, event: MouseEvent): number =>
    drawn.indexAt(event.clientX - host.getBoundingClientRect().left);

  seriesHost.addEventListener("pointermove", (event) => {
    if (!seriesDrawn) return;
    seriesCursor = pointerIndex(seriesHost, seriesDrawn, event);
    syncSeriesCursor();
  });
  seriesHost.addEventListener("pointerleave", () => {
    seriesCursor = null;
    syncSeriesCursor();
  });
  seriesHost.addEventListener("click", (event) => {
    if (!seriesDrawn) return;
    stop();
    setYear(pointerIndex(seriesHost, seriesDrawn, event));
  });
  seriesHost.addEventListener("focus", () => {
    // Read out only while the chart has the keyboard: the line also follows
    // the year, and would otherwise be spoken at every step of a playback.
    seriesReadout.setAttribute("aria-live", "polite");
    seriesCursor = state.year;
    syncSeriesCursor();
  });
  seriesHost.addEventListener("blur", () => {
    seriesReadout.removeAttribute("aria-live");
    seriesCursor = null;
    syncSeriesCursor();
  });
  seriesHost.addEventListener("keydown", (event) => {
    const from = seriesCursor ?? state.year;
    const next = yearKey(event, from);
    if (next !== null) {
      event.preventDefault();
      seriesCursor = next;
      syncSeriesCursor();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      stop();
      setYear(from);
    }
  });

  bandsHost.addEventListener("pointermove", (event) => {
    if (!bandsDrawn) return;
    const box = bandsHost.getBoundingClientRect();
    bandCursor = {
      index: bandsDrawn.indexAt(event.clientX - box.left),
      row: bandsDrawn.rowAt(event.clientY - box.top),
    };
    syncBandCursor();
  });
  bandsHost.addEventListener("pointerleave", () => {
    bandCursor = null;
    syncBandCursor();
  });
  bandsHost.addEventListener("click", (event) => {
    if (!bandsDrawn) return;
    stop();
    setYear(pointerIndex(bandsHost, bandsDrawn, event));
  });
  bandsHost.addEventListener("focus", () => {
    bandsReadout.setAttribute("aria-live", "polite");
    bandCursor = { index: state.year, row: 0 };
    syncBandCursor();
  });
  bandsHost.addEventListener("blur", () => {
    bandsReadout.removeAttribute("aria-live");
    bandCursor = null;
    syncBandCursor();
  });
  bandsHost.addEventListener("keydown", (event) => {
    const from = bandCursor ?? { index: state.year, row: 0 };
    const next = yearKey(event, from.index);
    const rows = CLIMATE_RECORD.bands.length;
    if (next !== null) bandCursor = { index: next, row: from.row };
    else if (event.key === "ArrowUp") bandCursor = { index: from.index, row: Math.max(0, from.row - 1) };
    else if (event.key === "ArrowDown") bandCursor = { index: from.index, row: Math.min(rows - 1, from.row + 1) };
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      stop();
      setYear(from.index);
      return;
    } else return;
    event.preventDefault();
    syncBandCursor();
  });

  /** The head in the page's language: the build writes each language's
   * copy its own, and a switch in place has to follow. */
  const syncHead = (): void => applyPageMeta({ path: "/warming", title: t("warmingTitle") });

  onLocaleChange(() => {
    syncHead();
    field.refresh();
    renderAll();
  });
  onUnitsChange(renderAll);
  onThemeChange(() => field.refresh());
  onMapPrefsChange(() => {
    field.syncGrids();
    renderPinned();
  });

  syncHead();
  renderAll();
  if (field.open()) {
    field.setLabel(t("warmingMapAria"));
    void openCase();
  } else {
    // No WebGL: there is no map to put the field on, and the record needs none.
    presets.hidden = true;
    failMap("wbNoMap");
  }
}
