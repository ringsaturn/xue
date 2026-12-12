/**
 * The warming page (`/warming`): the ERA5 annual mean 2 m temperature
 * anomaly a year at a time on a globe, beside the record's own series.
 *
 * Two sources, read apart. The record (`products/climate/record.ts`) ships
 * in the page: the global and band means of every year, which the dock's
 * year track and the panel's facts, charts and table are made of, so they
 * stand whatever the data root answers. The map is the showcase case's
 * anomaly bundle (`casedata.ts`), a frame a year, drawn through the shell's
 * palette for it; where the case cannot be read the map says so, offers to
 * try again, and the rest of the page is unchanged.
 *
 * The store's anomaly is against the record's own period. The anomaly
 * against 1991–2020 and the linear trend are derived here from the frames
 * (`products/climate/warming.ts`) and need every one of them: the year on
 * screen is read first, the others behind it, and the two controls that
 * need them open when they are in.
 *
 * Each piece of state has one control that owns it. The year is the dock's:
 * the play button, the track and its step buttons. The charts, the band
 * strips, the warmest years and the table set it too, by a click or an
 * arrow key, and read it back. What the map draws is the control laid over
 * it; the baseline is the panel's one control, and moves everything that is
 * an anomaly. The pinned place is the map's own.
 */

import type { ProbeCell } from "../../features/probe/probe";
import { formatCoordinate } from "../../map/grid/coordinates";
import { coordinateFormat, onMapPrefsChange } from "../../map/mapprefs";
import { ANOMALY_BUNDLE, CLIMATE_CASE_ID, formatYears } from "../../products/climate/case";
import {
  formatDifference,
  formatPerDecade,
  perDecadeUnit,
  plainNumber,
  signedNumber,
  temperatureUnit,
} from "../../products/climate/format";
import { CLIMATE_RECORD } from "../../products/climate/record";
import {
  type AnomalyScale,
  anomalyColour,
  rampGradient,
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
  type Period,
  rankOf,
  shiftedValue,
  shiftToBaseline,
  slopePerDecade,
  trendCodes,
  trendPerDecade,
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
import { type BandStrip, bandStrip, type ChartGeometry, type SeriesChart, seriesChart } from "./charts";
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

/** What the floating tip stands on, so that leaving one does not take
 * away another's. */
type TipOwner = "map" | "track" | "series" | "place" | "bands";

/** The year the page opens on, and the place the map opens over. */
const OPENING_YEAR = 2024;
const OPENING_VIEW: [number, number] = [100, 50];
/** Playback: a year's stay, and the last year's before it starts over. */
const STEP_MS = 420;
const LAST_STEP_MS = 1600;
/** Play pressed this near the record's end starts from its first year: a
 * playback of the last two or three years would be over as it began. */
const RESTART_WITHIN = 3;
const WARMEST = 5;
/** The field's 0.25° cell, as the scale a coordinate reference is cut to. */
const CELL_METRES = 25_000;
/** Frames against the other baseline kept made: the one on the map and the
 * ones a blend runs between. */
const SHIFTED_KEPT = 4;
/** The charts' heights, which `warming.css` keeps room for. */
const SERIES_HEIGHT = 180;
const PLACE_HEIGHT = 140;

function placeText(latitude: number, longitude: number): string {
  return (
    formatCoordinate(coordinateFormat, latitude, longitude, CELL_METRES) ??
    `${formatPointDegrees(latitude, "NS")} ${formatPointDegrees(longitude, "EW")}`
  );
}

interface Band {
  south: number;
  north: number;
}

function bandExtent(band: Band): string {
  return `${formatBboxDegrees(band.south, "NS")}–${formatBboxDegrees(band.north, "NS")}`;
}

/** A band's name, from where it lies: the record names its bands by their
 * latitudes alone. */
function bandName(band: Band): string {
  if (band.north >= 90) return t("warmingPresetArctic");
  if (band.south <= -90) return t("warmingPresetAntarctic");
  if (band.south < 0 && band.north > 0) return t("warmingBandTropics");
  return t(band.south >= 0 ? "warmingBandNorth" : "warmingBandSouth");
}

/** The year a key moves to, or null for another key. `vertical` takes the
 * up and down arrows too, for the table, whose years run down. */
function yearKey(event: KeyboardEvent, from: number, vertical = false): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  switch (event.key) {
    case "ArrowLeft":
      return Math.max(0, from - 1);
    case "ArrowRight":
      return Math.min(YEAR_COUNT - 1, from + 1);
    case "ArrowUp":
      return vertical ? Math.max(0, from - 1) : null;
    case "ArrowDown":
      return vertical ? Math.min(YEAR_COUNT - 1, from + 1) : null;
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
  const periodText = required("warming-period");
  const viewRow = required("warming-viewrow");
  const viewGroup = required("warming-view");
  const viewNote = required("warming-view-note");
  const presets = required("warming-presets");
  const zoomTile = required("warming-zoom");
  const zoomIn = required<HTMLButtonElement>("warming-zoom-in");
  const zoomOut = required<HTMLButtonElement>("warming-zoom-out");
  const notice = required("warming-map-notice");
  const mapStatus = required("warming-map-status");
  const retryButton = required<HTMLButtonElement>("warming-retry");
  const tip = required("warming-tip");
  const live = required("warming-live");
  const pinLine = required("warming-pinline");
  const pinDot = required("warming-pin-dot");
  const pinText = required("warming-pin-text");
  const pinClear = required<HTMLButtonElement>("warming-pin-clear");
  const timeline = required("warming-timeline");
  const playButton = required<HTMLButtonElement>("warming-play");
  const yearText = required("warming-year");
  const prevButton = required<HTMLButtonElement>("warming-prev");
  const nextButton = required<HTMLButtonElement>("warming-next");
  const track = required("warming-track");
  const stripes = required("warming-stripes");
  const marker = required("warming-marker");
  const slider = required<HTMLInputElement>("warming-slider");
  const yearLabels = required("warming-years");
  const stripeLow = required("warming-stripe-low");
  const stripeBar = required("warming-stripe-bar");
  const stripeHigh = required("warming-stripe-high");
  const legend = required("warming-legend");
  const legendBar = required("warming-legend-bar");
  const legendTicks = required("warming-legend-ticks");
  const legendUnit = required("warming-legend-unit");
  const caseLink = required<HTMLAnchorElement>("warming-case-link");
  const baselineGroup = required("warming-baseline");
  const baselineNote = required("warming-baseline-note");
  const factsYear = required("warming-facts-year");
  const factMean = required("warming-fact-mean");
  const factAnomaly = required("warming-fact-anomaly");
  const factRank = required("warming-fact-rank");
  const factTrend = required("warming-fact-trend");
  const seriesHost = required("warming-series");
  const placeBlock = required("warming-place-block");
  const placeName = required("warming-place-name");
  const placeHost = required("warming-place");
  const bandsScale = required("warming-bands-scale");
  const bandsHost = required("warming-bands");
  const warmest = required("warming-warmest");
  const tableDetails = required<HTMLDetailsElement>("warming-table-details");
  const tableBox = required("warming-tablebox");
  const table = required<HTMLTableElement>("warming-table");

  const state = {
    year: Math.max(0, Math.min(YEAR_COUNT - 1, OPENING_YEAR - FIRST_YEAR)),
    baseline: "record" as BaselineId,
    view: "anomaly" as View,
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
  /** Whether the browser gave the page a map at all. */
  let mapOpen = true;
  /** Whether the catalog lists the case: null until it has answered. */
  let listed: boolean | null = null;
  /** The read under way; a later one, or a failure, leaves it behind. */
  let attempt = 0;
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
  const field = new FieldMap(
    required("warming-map"),
    OPENING_VIEW,
    {
      hovered: (at) => hoverMap(at),
      pressed: (longitude, latitude) => pinAt(longitude, latitude),
      dismissed: () => clearPin(),
      zoomed: (stops) => {
        if (zoomOut.disabled !== stops.out) zoomOut.disabled = stops.out;
        if (zoomIn.disabled !== stops.in) zoomIn.disabled = stops.in;
      },
      failed: (reason) => failMap(reason === "lost" ? "webglLost" : "webglUnavailable"),
    },
    // The two controls laid over the map's top left corner, as one box.
    () => {
      const boxes = [viewGroup, presets].map((node) => node.getBoundingClientRect()).filter((box) => box.width > 0);
      if (boxes.length === 0) return null;
      const left = Math.min(...boxes.map((box) => box.left));
      const top = Math.min(...boxes.map((box) => box.top));
      const right = Math.max(...boxes.map((box) => box.right));
      const bottom = Math.max(...boxes.map((box) => box.bottom));
      return new DOMRect(left, top, right - left, bottom - top);
    },
  );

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

  // --- the tip -----------------------------------------------------------------------

  // A finger has no resting place to read a value at, and the mouse events
  // a browser makes up after a tap would leave a tip standing where it fell.
  let touching = false;
  for (const type of ["pointerdown", "pointermove"] as const) {
    window.addEventListener(
      type,
      (event) => {
        touching = event.pointerType === "touch";
      },
      { capture: true, passive: true },
    );
  }
  let tipOwner: TipOwner | null = null;

  /** Put the tip over a point of the window, held inside it. */
  function showTip(owner: TipOwner, text: string, clientX: number, clientY: number): void {
    if (text === "") {
      hideTip(owner);
      return;
    }
    tipOwner = owner;
    tip.textContent = text;
    tip.hidden = false;
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, clientX - width / 2));
    const above = clientY - height - 12;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(above < 8 ? clientY + 18 : above)}px)`;
  }

  function hideTip(owner: TipOwner): void {
    if (tipOwner !== owner) return;
    tipOwner = null;
    tip.hidden = true;
  }

  // --- the map -----------------------------------------------------------------------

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
    syncNotice();
  }

  /** The line in the middle of the map: the data is on its way, or is not
   * coming, with the way to ask for it again where asking can help. */
  function syncNotice(): void {
    const waiting = mapData === "opening" || (mapData !== "absent" && currentPlane() === null);
    const key: MessageKey | null = mapFailure ?? (waiting ? "warmingMapLoading" : null);
    notice.hidden = key === null;
    if (key !== null) mapStatus.textContent = t(key);
    retryButton.hidden = mapFailure !== "warmingMapUnavailable";
  }

  /** The map has no data to draw: the field comes off with everything that
   * acts on it alone, and what only the record needs stays. */
  function failMap(key: MessageKey): void {
    attempt += 1;
    mapFailure = key;
    mapData = "absent";
    field.hide();
    field.setPin(null);
    pin = null;
    // Nothing more is read: the frames still asked for are let go.
    source?.close();
    source = null;
    if (state.view === "trend") state.view = "anomaly";
    hideTip("map");
    renderAll();
    field.refit();
  }

  /** The next frame to read: the year on screen, else the first not read. */
  function nextFrame(): number | null {
    if (planes[state.year] === null) return state.year;
    const index = planes.indexOf(null);
    return index === -1 ? null : index;
  }

  /** Let the page take a turn between two passes over the grid. */
  const pause = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve));

  async function readFrames(opened: WarmingCase, codes: AnomalyScale, current: () => boolean): Promise<void> {
    const gathered = new FrameSums(
      opened.metadata.grid.width * opened.metadata.grid.height,
      YEAR_COUNT,
      [BASELINES.normal[0] - FIRST_YEAR, BASELINES.normal[1] - FIRST_YEAR],
      codes.codebook,
    );
    // The map may be given up while a frame is on its way (a WebGL context
    // lost for good, a second try begun): what arrives after that is dropped.
    for (let index = nextFrame(); index !== null; index = nextFrame()) {
      const plane = await opened.frame(index);
      if (!current()) return;
      planes[index] = plane;
      gathered.add(index, plane);
      loaded += 1;
      if (index === state.year && state.view === "anomaly") drawMap(state.playing);
      renderNotes();
    }
    // Every year is in: the two derived fields, a pass over the grid each.
    await pause();
    means = gathered.baselineMeans();
    await pause();
    slopes = gathered.slopes();
    await pause();
    if (!current()) return;
    trendPlane = trendCodes(slopes, codes.codebook, TREND_SPAN, codes.rampSpan);
    mapData = "ready";
    syncControls();
    renderNotes();
    drawMap(false);
  }

  async function openCase(): Promise<void> {
    attempt += 1;
    const mine = attempt;
    const current = (): boolean => mine === attempt;
    try {
      const opened = await openWarmingCase();
      if (!current()) {
        opened.close();
        return;
      }
      listed = true;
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
      await readFrames(opened, codes, current);
    } catch (error) {
      if (!current()) return;
      console.warn("warming: the map's data is not read:", error instanceof Error ? error.message : error);
      if (listed === null) listed = false;
      failMap("warmingMapUnavailable");
    }
  }

  /** Ask for the case again, from nothing: a frame read before the failure
   * may belong to a store the catalog no longer names. */
  function retry(): void {
    mapFailure = null;
    mapData = "opening";
    listed = null;
    planes.fill(null);
    loaded = 0;
    means = null;
    slopes = null;
    trendPlane = null;
    shifted.clear();
    // The button goes while the case is asked for: the keyboard that
    // pressed it waits on the map it asked about, and is back on the button
    // when the answer is another failure.
    field.focus();
    renderAll();
    field.refit();
    void openCase().then(() => {
      if (!retryButton.hidden && field.focused) retryButton.focus();
    });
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

  /** The place the pointer rests on, kept so its reading follows the year
   * through a playback. */
  let hovered: MapPlace | null = null;

  function hoverMap(at: MapPlace | null): void {
    hovered = touching ? null : at;
    syncMapTip();
  }

  function syncMapTip(): void {
    const at = hovered;
    const cell = at === null || mapData === "absent" ? null : (source?.cell(at.longitude, at.latitude) ?? null);
    const reading = cell === null ? null : cellText(cell);
    if (at === null || cell === null || reading === null) {
      hideTip("map");
      return;
    }
    showTip("map", `${placeText(cell.latitude, cell.longitude)} · ${reading}`, at.clientX, at.clientY);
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
    if (pin === null) return;
    pin = null;
    field.setPin(null);
    renderPinned();
  }

  /** The line over the dock: the pinned place, or with none what the map
   * takes. It keeps its room either way, so a pin moves nothing. */
  function renderPin(): void {
    pinLine.classList.toggle("is-pinned", pin !== null);
    pinDot.hidden = pin === null;
    pinClear.hidden = pin === null;
    if (pin === null) {
      pinText.textContent = mapData === "absent" ? "" : t(state.view === "trend" ? "warmingHintTrend" : "warmingHint");
      return;
    }
    const parts = [placeText(pin.cell.latitude, pin.cell.longitude)];
    const series = pinSeries();
    if (pin.failed) parts.push(t("warmingPinFailed"));
    else if (series === null) parts.push(t("warmingPinLoading"));
    else {
      // The trend map has no year: the place's line gives its trend alone.
      if (state.view === "anomaly") {
        const value = series[state.year] ?? null;
        parts.push(`${year()}: ${value === null ? "–" : formatDifference(value, 1)}`);
      }
      const whole = series.filter((each): each is number => each !== null);
      if (whole.length === series.length) parts.push(formatPerDecade(trendPerDecade(whole)));
    }
    pinText.textContent = parts.join(" · ");
  }

  function renderPinned(): void {
    renderPin();
    renderPlace();
  }

  // --- the facts ---------------------------------------------------------------------

  function renderFacts(): void {
    const { global } = CLIMATE_RECORD;
    factsYear.textContent = String(year());
    factMean.textContent = `${plainNumber(convertTemperature(global[state.year] ?? Number.NaN), 2)} ${temperatureUnit()}`;
    factAnomaly.textContent = formatDifference(globalAnomalies()[state.year] ?? 0, 2);
    factRank.textContent = `${rankOf(global, state.year)} / ${YEAR_COUNT}`;
    factTrend.textContent = formatDifference(trendPerDecade(global), 2);
  }

  // --- the charts --------------------------------------------------------------------

  const baselineIndices = (): [number, number] => {
    const [from, to] = period();
    return [from - FIRST_YEAR, to - FIRST_YEAR];
  };

  let seriesDrawn: SeriesChart | null = null;
  let seriesValues: number[] = [];

  const redrawSeries = fitted(seriesHost, (width) => {
    seriesValues = globalAnomalies();
    seriesDrawn = seriesChart({
      width,
      height: SERIES_HEIGHT,
      firstYear: FIRST_YEAR,
      values: seriesValues.map((value) => convertTemperatureDelta(value)),
      selected: state.year,
      baseline: baselineIndices(),
      tone: "global",
      signed: signedNumber,
    });
    seriesHost.innerHTML = seriesDrawn.svg;
  });

  const seriesTip = (index: number): string =>
    `${FIRST_YEAR + index} · ${formatDifference(seriesValues[index] ?? 0, 2)}`;

  let placeDrawn: SeriesChart | null = null;
  let placeValues: (number | null)[] = [];

  const redrawPlace = fitted(placeHost, (width) => {
    placeValues = pinSeries() ?? [];
    placeDrawn = seriesChart({
      width,
      height: PLACE_HEIGHT,
      firstYear: FIRST_YEAR,
      values: placeValues.map((value) => (value === null ? null : convertTemperatureDelta(value))),
      selected: state.year,
      baseline: baselineIndices(),
      tone: "place",
      signed: signedNumber,
    });
    placeHost.innerHTML = placeDrawn.svg;
  });

  const placeTip = (index: number): string => {
    const value = placeValues[index] ?? null;
    return `${FIRST_YEAR + index} · ${value === null ? "–" : formatDifference(value, 1)}`;
  };

  /** The pinned place's chart: there while its years are, on an axis of its
   * own, since a place's years swing several times as far as the globe's. */
  function renderPlace(): void {
    const series = pinSeries();
    placeBlock.hidden = pin === null || series === null;
    if (pin === null || series === null) return;
    placeName.textContent = placeText(pin.cell.latitude, pin.cell.longitude);
    redrawPlace();
  }

  let bandsDrawn: BandStrip | null = null;
  let bandValues: number[][] = [];

  const redrawBands = fitted(bandsHost, (width) => {
    const codes = scale;
    const trend = state.view === "trend";
    bandValues = CLIMATE_RECORD.bands.map((band) => anomalies(band.mean, FIRST_YEAR, period()));
    bandsDrawn = bandStrip({
      width,
      firstYear: FIRST_YEAR,
      years: YEAR_COUNT,
      // The figures follow the map: the year's anomaly, or under the trend
      // map each band's own trend.
      column: trend ? perDecadeUnit() : String(year()),
      rows: CLIMATE_RECORD.bands.map((band, row) => ({
        name: bandName(band),
        extent: bandExtent(band),
        colours: (bandValues[row] ?? []).map((value) => (codes === null ? null : anomalyColour(codes, value))),
        value: signedNumber(
          convertTemperatureDelta(trend ? trendPerDecade(band.mean) : (bandValues[row]?.[state.year] ?? 0)),
          2,
        ),
      })),
      selected: state.year,
    });
    bandsHost.innerHTML = bandsDrawn.svg;
  });

  function bandTip(index: number, row: number): string {
    const band = CLIMATE_RECORD.bands[row];
    const value = bandValues[row]?.[index];
    if (!band || value === undefined) return "";
    return `${FIRST_YEAR + index} · ${bandName(band)} · ${formatDifference(value, 2)}`;
  }

  /** What the strips' colours span. They are the map's anomaly scale, so
   * the map's legend is theirs while it shows that scale; under the trend
   * map, or with no map, the strips state their span themselves. */
  function renderBandScale(): void {
    if (scale === null) bandsScale.textContent = "";
    else if (state.view === "anomaly" && mapData !== "absent") bandsScale.textContent = t("warmingBandsShared");
    else {
      bandsScale.textContent = t("warmingBandsScale", {
        span: `${plainNumber(convertTemperatureDelta(scale.rampSpan), 1)} ${temperatureUnit()}`,
      });
    }
  }

  // --- the warmest years, the year track, the legend, the table --------------------------

  function renderWarmest(): void {
    warmest.replaceChildren(
      ...warmestIndices(CLIMATE_RECORD.global, WARMEST).map((index) => {
        const button = element("button", "", String(FIRST_YEAR + index));
        button.type = "button";
        button.dataset.index = String(index);
        return button;
      }),
    );
    syncWarmest();
  }

  function syncWarmest(): void {
    for (const button of warmest.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.index) === state.year));
    }
  }

  const stripeTip = (index: number): string =>
    `${FIRST_YEAR + index} · ${formatDifference(globalAnomalies()[index] ?? 0, 2)}`;

  function syncTrack(): void {
    // Centred on its stripe, and no narrower than its own border leaves
    // room in: a phone's stripes are a few pixels each.
    marker.style.left = `${((state.year + 0.5) / YEAR_COUNT) * 100}%`;
    marker.style.width = `max(${100 / YEAR_COUNT}%, 10px)`;
    slider.max = String(YEAR_COUNT - 1);
    slider.value = String(state.year);
    slider.setAttribute("aria-valuetext", `${year()}: ${formatDifference(globalAnomalies()[state.year] ?? 0, 2)}`);
    // The large year is the year on the map: the trend map is of them all.
    const trend = state.view === "trend";
    yearText.textContent = trend ? formatYears(BASELINES.record) : String(year());
    yearText.classList.toggle("is-span", trend);
    prevButton.disabled = trend || state.year === 0;
    nextButton.disabled = trend || state.year === YEAR_COUNT - 1;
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
    // A label a decade: every fifth year crowds a phone's track.
    yearLabels.replaceChildren(
      ...Array.from({ length: YEAR_COUNT }, (_, index) => index)
        .filter((index) => (FIRST_YEAR + index) % 10 === 0)
        .map((index) => {
          const label = element("span", "", String(FIRST_YEAR + index));
          label.style.left = `${((index + 0.5) / YEAR_COUNT) * 100}%`;
          return label;
        }),
    );
    // The stripes' own scale, by its two ends.
    stripeBar.style.background = scale === null ? "" : rampGradient(scale);
    stripeLow.textContent = signedNumber(convertTemperatureDelta(-STRIPE_SPAN), 1);
    stripeHigh.textContent = `${signedNumber(convertTemperatureDelta(STRIPE_SPAN), 1)} ${temperatureUnit()}`;
    syncTrack();
  }

  function renderLegend(): void {
    if (scale === null) return;
    const codes = scale;
    legendBar.style.background = rampGradient(codes);
    const end = state.view === "trend" ? TREND_SPAN : codes.rampSpan;
    const last = codes.tickShares.length - 1;
    const values = codes.tickShares.map((share) => Math.round(convertTemperatureDelta(share * end) * 100) / 100);
    // As many decimals as the finest tick has, to two, and the same on
    // every tick: 2.5 and 0.5, 1.80 and 0.36.
    const digits = Math.max(
      ...values.map((value) => (Number.isInteger(value) ? 0 : Number.isInteger(value * 10) ? 1 : 2)),
    );
    legendTicks.replaceChildren(
      ...codes.tickShares.map((share, index) => {
        const value = values[index] ?? 0;
        // The palette holds its end colours past the ends, so a tick at an
        // end reads "at or beyond".
        const edge = share === -1 ? "≤ " : share === 1 ? "≥ " : "";
        const place = index === 0 ? "is-start" : index === last ? "is-end" : "";
        const tick = element("span", place, `${edge}${value === 0 ? "0" : signedNumber(value, digits)}`);
        tick.style.left = `${(share + 1) * 50}%`;
        return tick;
      }),
    );
    legendUnit.textContent =
      state.view === "trend"
        ? t("warmingLegendTrend", { period: formatYears(BASELINES.record), unit: perDecadeUnit() })
        : t("warmingLegendAnomaly", { period: formatYears(period()), unit: temperatureUnit() });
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
      row.dataset.index = String(index);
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
    syncTable();
  }

  /** Mark the year's row, and keep it inside the table's own scroll. */
  function syncTable(): void {
    let current: HTMLTableRowElement | null = null;
    for (const row of table.tBodies[0]?.rows ?? []) {
      const shown = Number(row.dataset.index) === state.year;
      if (shown) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
      if (shown) current = row;
    }
    if (current === null || !tableDetails.open) return;
    const headHeight = table.tHead?.offsetHeight ?? 0;
    const top = current.offsetTop - headHeight;
    const bottom = current.offsetTop + current.offsetHeight;
    if (top < tableBox.scrollTop) tableBox.scrollTop = top;
    else if (bottom > tableBox.scrollTop + tableBox.clientHeight) tableBox.scrollTop = bottom - tableBox.clientHeight;
  }

  // --- the controls --------------------------------------------------------------------

  /** The words beside a locked control: why it is locked, and under the
   * baseline, while nothing locks it, what it is. */
  function renderNotes(): void {
    const reading = mapData === "opening" || mapData === "loading";
    viewNote.textContent = reading ? t("warmingFramesProgress", { loaded, total: YEAR_COUNT }) : "";
    baselineNote.textContent = t(
      state.view === "trend" ? "warmingBaselineTrend" : reading ? "warmingNeedsFrames" : "warmingBaselineNote",
    );
  }

  function syncControls(): void {
    const absent = mapData === "absent";
    const trend = state.view === "trend";
    // With no data on the map, what acts on the map alone goes with it.
    viewRow.hidden = absent;
    presets.hidden = absent;
    legend.hidden = absent || scale === null;
    zoomTile.hidden = !mapOpen;
    for (const button of viewGroup.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
      if (button.dataset.view === "trend") button.disabled = mapData !== "ready";
    }
    const [record, normal] = [formatYears(BASELINES.record), formatYears(BASELINES.normal)];
    for (const button of baselineGroup.querySelectorAll("button")) {
      const id = button.dataset.baseline;
      button.textContent = id === "normal" ? normal : record;
      button.setAttribute("aria-pressed", String(id === state.baseline));
      // The trend is of the whole record whatever the baseline. The other
      // baseline's map needs every frame; without a map to draw it is the
      // record's alone to show and needs none.
      button.disabled = trend || (id === "normal" && (mapData === "opening" || mapData === "loading"));
    }
    timeline.classList.toggle("is-off", trend);
    playButton.disabled = trend;
    slider.disabled = trend;
    playButton.setAttribute("aria-pressed", String(state.playing));
    playButton.setAttribute("aria-label", t(state.playing ? "pauseAnimation" : "playAnimation"));
    // The link keeps its room until the catalog has answered, and goes
    // only where the catalog lists no such case.
    caseLink.classList.toggle("is-pending", listed === null);
    caseLink.hidden = listed === false;
    caseLink.href = caseHref(CLIMATE_CASE_ID);
    syncTrack();
  }

  /** What changes with the year alone. */
  function renderYear(blend: boolean): void {
    renderFacts();
    renderPin();
    redrawSeries();
    if (!placeBlock.hidden) redrawPlace();
    redrawBands();
    syncWarmest();
    syncTrack();
    syncTable();
    if (state.view === "anomaly") drawMap(blend);
    syncMapTip();
  }

  function renderAll(): void {
    periodText.textContent = formatYears(BASELINES.record);
    for (const node of document.querySelectorAll("[data-warming-unit]")) node.textContent = temperatureUnit();
    field.setLabel(t("warmingMapAria"));
    syncControls();
    renderNotes();
    renderFacts();
    renderPin();
    renderPlace();
    redrawSeries();
    redrawBands();
    renderBandScale();
    renderWarmest();
    renderTrack();
    renderLegend();
    renderTable();
    drawMap(false);
    syncMapTip();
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
    if (state.view === "trend") return;
    state.playing = true;
    if (state.year >= YEAR_COUNT - RESTART_WITHIN) setYear(0, true);
    timer = window.setTimeout(tick, STEP_MS);
    syncControls();
  }

  /** A year chosen by hand: the playback gives way to it. */
  function choose(index: number): void {
    stop();
    setYear(index);
  }

  viewGroup.addEventListener("click", (event) => {
    const view = (event.target as Element).closest("button")?.dataset.view;
    if ((view !== "anomaly" && view !== "trend") || view === state.view) return;
    // The trend map has no year to step through.
    if (view === "trend") stop();
    state.view = view;
    renderAll();
  });
  baselineGroup.addEventListener("click", (event) => {
    const baseline = (event.target as Element).closest("button")?.dataset.baseline;
    if ((baseline !== "record" && baseline !== "normal") || baseline === state.baseline) return;
    state.baseline = baseline;
    renderAll();
  });
  presets.addEventListener("click", (event) => {
    const button = (event.target as Element).closest("button");
    const longitude = Number(button?.dataset.lon);
    const latitude = Number(button?.dataset.lat);
    if (button && Number.isFinite(longitude) && Number.isFinite(latitude)) field.lookAt(longitude, latitude);
  });
  zoomIn.addEventListener("click", () => field.zoomBy(1));
  zoomOut.addEventListener("click", () => field.zoomBy(-1));
  retryButton.addEventListener("click", retry);
  pinClear.addEventListener("click", () => {
    clearPin();
    // The button is gone with the pin: the keyboard goes back to the map
    // the place was pinned on.
    field.focus();
  });
  warmest.addEventListener("click", (event) => {
    const index = (event.target as Element).closest("button")?.dataset.index;
    if (index !== undefined) choose(Number(index));
  });
  playButton.addEventListener("click", () => (state.playing ? stop() : play()));
  prevButton.addEventListener("click", () => choose(state.year - 1));
  nextButton.addEventListener("click", () => choose(state.year + 1));
  slider.addEventListener("input", () => choose(Number(slider.value)));

  // The slider carries the keyboard and a screen reader. The pointer is read
  // off the stripes themselves: a range input places its value by its thumb,
  // which near either end is a stripe away from the one under the pointer.
  const trackIndex = (event: PointerEvent): number => {
    const box = stripes.getBoundingClientRect();
    const index = Math.floor(((event.clientX - box.left) / Math.max(1, box.width)) * YEAR_COUNT);
    return Math.max(0, Math.min(YEAR_COUNT - 1, index));
  };
  track.addEventListener("pointerdown", (event) => {
    if (state.view === "trend" || event.button !== 0) return;
    event.preventDefault();
    track.setPointerCapture(event.pointerId);
    slider.focus({ preventScroll: true });
    choose(trackIndex(event));
  });
  track.addEventListener("pointermove", (event) => {
    if (state.view === "trend") return;
    const index = trackIndex(event);
    if (track.hasPointerCapture(event.pointerId)) choose(index);
    if (event.pointerType === "touch") return;
    showTip("track", stripeTip(index), event.clientX, stripes.getBoundingClientRect().top);
  });
  track.addEventListener("pointerleave", () => hideTip("track"));

  /** Say a year's figures once, for a screen reader, after a key moved the
   * year on a chart; a playback says nothing. */
  function announce(text: string): void {
    live.textContent = text;
  }

  /** A chart as a second way to the year: the pointer reads a year's
   * figures in the tip and a click takes the year; with the keyboard on it
   * an arrow key takes the next year at once, as on the track. */
  function wireChart<T extends ChartGeometry>(
    owner: TipOwner,
    host: HTMLElement,
    drawn: () => T | null,
    textAt: (index: number, event: PointerEvent | null, chart: T) => string,
    cursor: (index: number | null, event: PointerEvent | null, chart: T) => void,
    spoken: (index: number) => string = (index) => textAt(index, null, drawn() as T),
  ): void {
    const indexOf = (chart: T, event: MouseEvent): number =>
      chart.indexAt(event.clientX - host.getBoundingClientRect().left);
    host.addEventListener("pointermove", (event) => {
      const chart = drawn();
      if (!chart || event.pointerType === "touch") return;
      const index = indexOf(chart, event);
      cursor(index, event, chart);
      showTip(owner, textAt(index, event, chart), event.clientX, event.clientY);
    });
    host.addEventListener("pointerleave", () => {
      const chart = drawn();
      if (chart) cursor(null, null, chart);
      hideTip(owner);
    });
    host.addEventListener("click", (event) => {
      const chart = drawn();
      if (chart) choose(indexOf(chart, event));
    });
    const tipAtYear = (): void => {
      const chart = drawn();
      if (!chart) return;
      const box = host.getBoundingClientRect();
      showTip(owner, textAt(state.year, null, chart), box.left + chart.x(state.year), box.top);
    };
    host.addEventListener("keydown", (event) => {
      const next = yearKey(event, state.year);
      if (next === null) return;
      event.preventDefault();
      choose(next);
      if (!drawn()) return;
      tipAtYear();
      announce(spoken(state.year));
    });
    host.addEventListener("focus", () => {
      if (host.matches(":focus-visible")) tipAtYear();
    });
    host.addEventListener("blur", () => hideTip(owner));
  }

  /** Move a line chart's cross to a year, or take it off. */
  const crossOf =
    (host: HTMLElement) =>
    (index: number | null, _event: PointerEvent | null, chart: SeriesChart): void => {
      const cross = host.querySelector(".warming-cross");
      if (!cross) return;
      if (index === null) cross.setAttribute("visibility", "hidden");
      else {
        const at = chart.x(index).toFixed(1);
        cross.setAttribute("x1", at);
        cross.setAttribute("x2", at);
        cross.setAttribute("visibility", "visible");
      }
    };

  wireChart("series", seriesHost, () => seriesDrawn, seriesTip, crossOf(seriesHost));
  wireChart("place", placeHost, () => placeDrawn, placeTip, crossOf(placeHost));

  /** The band under the pointer; with the keyboard the tip is the year's
   * alone, the strips' figures being printed at the rows' ends. */
  const bandRow = (event: PointerEvent | null, chart: BandStrip): number | null =>
    event === null ? null : chart.rowAt(event.clientY - bandsHost.getBoundingClientRect().top);
  wireChart(
    "bands",
    bandsHost,
    () => bandsDrawn,
    (index, event, chart) => {
      const row = bandRow(event, chart);
      return row === null ? String(FIRST_YEAR + index) : bandTip(index, row);
    },
    (index, event, chart) => {
      const mark = bandsHost.querySelector(".warming-band-cursor");
      const row = bandRow(event, chart);
      if (!mark) return;
      if (index === null || row === null) mark.setAttribute("visibility", "hidden");
      else {
        const at = chart.frame(index, row);
        mark.setAttribute("x", at.x.toFixed(2));
        mark.setAttribute("y", at.y.toFixed(2));
        mark.setAttribute("visibility", "visible");
      }
    },
    // The keyboard is on no one band: every band's figure of the year.
    (index) =>
      `${FIRST_YEAR + index}: ${CLIMATE_RECORD.bands
        .map((band, row) => `${bandName(band)} ${formatDifference(bandValues[row]?.[index] ?? 0, 2)}`)
        .join(", ")}`,
  );

  table.addEventListener("click", (event) => {
    const index = (event.target as Element).closest<HTMLTableRowElement>("tbody tr")?.dataset.index;
    if (index !== undefined) choose(Number(index));
  });
  tableBox.addEventListener("keydown", (event) => {
    const next = yearKey(event, state.year, true);
    if (next === null) return;
    event.preventDefault();
    choose(next);
    announce(`${year()}: ${factMean.textContent}, ${factAnomaly.textContent}`);
  });
  tableDetails.addEventListener("toggle", syncTable);

  /** The head in the page's language: the build writes each language's
   * copy its own, and a switch in place has to follow. */
  const syncHead = (): void => applyPageMeta({ path: "/warming", title: t("warmingTitle") });

  onLocaleChange(() => {
    syncHead();
    field.refresh();
    renderAll();
    // The words over the map's corner are another length now.
    field.refit();
  });
  onUnitsChange(renderAll);
  onThemeChange(() => field.refresh());
  onMapPrefsChange(() => {
    field.syncGrids();
    renderPinned();
    syncMapTip();
  });

  syncHead();
  renderAll();
  if (field.open()) {
    field.setLabel(t("warmingMapAria"));
    void openCase();
  } else {
    // No WebGL: there is no map to put the field on, and the record needs
    // none. The viewer the case would open in needs one too.
    mapOpen = false;
    listed = false;
    failMap("wbNoMap");
  }
}
