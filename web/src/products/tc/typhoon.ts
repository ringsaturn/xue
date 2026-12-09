import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./typhoon.page.css";

import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import { Map as MaplibreMap, NavigationControl, Popup, type StyleSpecification, setWorkerUrl } from "maplibre-gl";
// See main.ts: the worker has to be its own chunk once Vite has bundled.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { mountSettingsSheet } from "../../app/settingssheet";
import type { GifHost } from "../../features/export/gifexport";
import {
  deliverMp4,
  exportMp4,
  isMp4ExportSupported,
  MP4_MAX_FRAMES,
  mp4FileName,
} from "../../features/export/mp4export";
import { CoordinateGrid, quietGridInk } from "../../map/grid/gridlayer";
import { grid, onMapPrefsChange } from "../../map/mapprefs";
import { guardContextLoss } from "../../render/glguard";
import { applyPageMeta } from "../../site/pagemeta";
import { dataBaseUrl } from "../../site/site";
import { bootPage } from "../../ui/boot";
import { cardPopup } from "../../ui/cardpopup";
import { element, required } from "../../ui/dom";
import { formatUtcHour } from "../../ui/format";
import { applyStaticMessages, basemapLang, locale, onLocaleChange, t } from "../../ui/i18n/i18n";
import { isDark, onThemeChange } from "../../ui/theme";
import { convertDistance, formatPressure, formatWind, onUnitsChange, units } from "../../ui/units";
import { agencyCode, TC_AGENCIES, TC_MODELS } from "./agencies";
import {
  type ArchiveRecord,
  archiveBounds,
  type BestRecord,
  forecastsAt,
  isArchiveStormId,
  type ProvenanceSource,
  type SeasonIndex,
  type SeasonStorm,
  type StormErrors,
  seasonHasForecasts,
  seasonOfStorm,
  seasonQuality,
  sourcesOf,
  stormAt,
  stormCode,
  storyTimes,
  TcArchive,
  trackErrors,
  truthsOf,
} from "./archive";
import { buildTcCard } from "./card";
import { RADII_COLORS, SSHS_CLASSES } from "./intensity";
import { pointDataOf, StormLayers, TC_CLICKABLE_LAYERS, type TcPointData } from "./layers";
import { localStormName } from "./names";
import { seasonPagePath, stormPagePath } from "./pages";
import {
  BASIN_VIEWS,
  SEASON_TRACK_LAYER,
  SEASON_VIEW,
  SeasonLayers,
  type SeasonTrack,
  seasonTracks,
  trackInBasin,
} from "./seasonlayers";

/**
 * Past tropical cyclones, from the archive (`docs/tc.md` §8–9), on one map.
 *
 * The panel picks the storm — the archive's seasons, the season's basins,
 * one row per storm with forecasts — and the map draws it in place. The
 * map draws the centres' best tracks and, for one issue time, the
 * forecast each source started from it — the live product's own layers,
 * fed a storm put together from the archive, with the playhead held at the
 * issue time so each forecast is drawn from its start. The slider steps
 * through the issue times; the table beside it is how far each source
 * missed, over the storm and for the forecast on the map.
 *
 * A season opens as all its tracks at once (`products/tc/seasonlayers.ts`); a
 * track or a row picked loads that storm, the season staying behind it,
 * faded. The fragment names the season (`#season=2026`), or the storm and
 * the issue time (`#storm=WP062023&issue=2023080100`); the page writes it
 * back as it changes and follows it when it is changed by hand. Without
 * either it opens on the season running now. The view lives in the
 * fragment so that every view is the one page `/typhoon` to a crawler: a
 * storm's and a season's indexable addresses are their static pages.
 */

setWorkerUrl(maplibreWorkerUrl);
// The page's dictionary before its first render (`i18n.ts`).
await bootPage();

const LEADS = [0, 24, 48, 72, 96, 120] as const;
const SOURCE_ORDER = [...Object.keys(TC_AGENCIES), ...Object.keys(TC_MODELS)];
const PROTOMAPS_KEY = import.meta.env.VITE_PROTOMAPS_KEY || "249bb192fefe0a77";
const KNOT = 0.514444;

const status = required<HTMLParagraphElement>("typhoon-status");
const stormSection = required<HTMLElement>("typhoon-storm");
const seasonsGroup = required<HTMLDivElement>("typhoon-seasons");
const basinsGroup = required<HTMLDivElement>("typhoon-basins");
const stormList = required<HTMLUListElement>("typhoon-list");
const seasonNote = required<HTMLParagraphElement>("typhoon-season-note");
const qualityNote = required<HTMLParagraphElement>("typhoon-quality-note");
const provenance = required<HTMLElement>("typhoon-provenance");
const legend = required<HTMLDivElement>("typhoon-legend");
const seasonLink = required<HTMLAnchorElement>("typhoon-season-link");
const seasonHint = required<HTMLParagraphElement>("typhoon-season-hint");
const seasonBack = required<HTMLButtonElement>("typhoon-season-back");
const stormLink = required<HTMLAnchorElement>("typhoon-storm-link");
const titleNode = required<HTMLSpanElement>("typhoon-title");
const codeNode = required<HTMLSpanElement>("typhoon-code");
const facts = required<HTMLDListElement>("typhoon-facts");
const slider = required<HTMLInputElement>("typhoon-slider");
const issueLabel = required<HTMLOutputElement>("typhoon-issue-time");
const sourcesGroup = required<HTMLDivElement>("typhoon-sources");
const truthsGroup = required<HTMLDivElement>("typhoon-truths");
const table = required<HTMLTableElement>("typhoon-errors");
mountSettingsSheet(
  required("settings-toggle"),
  required("settings-sheet"),
  required("settings-body"),
  required("settings-languages"),
);

// --- the address ----------------------------------------------------------

interface PageState {
  /** A season to open on its tracks; ignored when a storm is named. */
  season: number | null;
  /** The basin the list and the season's tracks are narrowed to. */
  basin: string | null;
  storm: string | null;
  /** `YYYYMMDDHH`, or null for the storm's first issue time. */
  issue: string | null;
}

/** The view the fragment names (`#storm=WP062023&issue=2023080100`). */
function parseState(hash: string): PageState {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const storm = params.get("storm")?.toUpperCase() ?? null;
  const issue = params.get("issue");
  const season = params.get("season");
  const basin = params.get("basin")?.toUpperCase() ?? null;
  return {
    season: season !== null && /^\d{4}$/.test(season) ? Number(season) : null,
    basin: basin !== null && BASIN_ORDER.includes(basin) ? basin : null,
    storm: isArchiveStormId(storm) ? storm : null,
    issue: issue !== null && /^\d{10}$/.test(issue) ? issue : null,
  };
}

function issueKey(iso: string): string {
  return iso.slice(0, 13).replace(/[-T]/g, "");
}

/** Rewrite the fragment in place: the view follows the slider and the
 * picks without a history entry per step. */
function writeAddress(change: (params: URLSearchParams) => void): void {
  const url = new URL(window.location.href);
  const params = new URLSearchParams(url.hash.replace(/^#/, ""));
  change(params);
  // The basin chip, kept on a season and on a storm so the way back to the
  // season's tracks returns to the same basin.
  if (basin === null) params.delete("basin");
  else params.set("basin", basin);
  url.hash = params.toString();
  if (url.href !== window.location.href) history.replaceState(null, "", url);
}

function writeState(storm: string, issue: string | null): void {
  writeAddress((params) => {
    params.delete("season");
    params.set("storm", storm);
    if (issue === null) params.delete("issue");
    else params.set("issue", issueKey(issue));
  });
}

function writeSeasonState(year: number): void {
  writeAddress((params) => {
    params.delete("storm");
    params.delete("issue");
    params.set("season", String(year));
  });
}

function writeBasin(): void {
  writeAddress(() => {});
}

// --- what is loaded ----------------------------------------------------------

interface Loaded {
  entry: SeasonStorm;
  best: BestRecord | null;
  records: ArchiveRecord[];
  errors: StormErrors | null;
  /** The slider's stops: every best-track synoptic time and every issue
   * time (`storyTimes`), so a storm is followed past its last forecast. */
  issues: string[];
  sources: { agencies: string[]; models: string[] };
  /** Its season has static pages (`seasonHasForecasts`). */
  hasPage: boolean;
}

let loaded: Loaded | null = null;
let issueIndex = 0;
/** Sources switched off, by key; the best tracks under `best` and the
 * ensemble spaghetti under `members`. Members start off: fifty-one lines a
 * source hide the forecasts the page is about. */
const hidden = new Set<string>(["members"]);
let truth = "usa";

/** The storm's name in the reader's language where its basin has local
 * names (`products/tc/names.ts`), as issued otherwise. */
function stormName(entry: SeasonStorm): string {
  return localStormName(entry.name, entry.basin) ?? t("tcUnnamed");
}

// --- the map ------------------------------------------------------------------

function basemapStyle(): StyleSpecification {
  const flavorName = isDark ? "dark" : "white";
  return {
    version: 8,
    glyphs: "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf",
    sprite: `https://protomaps.github.io/basemaps-assets/sprites/v4/${flavorName}`,
    sources: {
      protomaps: {
        type: "vector",
        tiles: [`https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=${PROTOMAPS_KEY}`],
        maxzoom: 15,
        attribution: "Protomaps © OpenStreetMap contributors",
      },
    },
    layers: basemapLayers("protomaps", namedFlavor(flavorName), { lang: basemapLang }).filter(
      (layer) => layer.id !== "landcover" && layer.id !== "buildings",
    ),
  };
}

let map: MaplibreMap | null = null;
let storms: StormLayers | null = null;
let seasonLayers: SeasonLayers | null = null;
/** The season's tracks, from its overview; empty while it loads or when
 * its index names none. */
let tracks: SeasonTrack[] = [];
/** The track under the pointer or the list row. */
let hovered: string | null = null;
/** The name shown beside the pointer over a track. */
let trackTip: Popup | null = null;
let card: Popup | null = null;
/** The card on screen, rebuilt when the coordinate format changes. */
let rebuildCard: (() => HTMLElement) | null = null;
/** The address named the time on screen (`#storm=…&issue=…`): the next
 * draw opens the marker's card, so a link to a time shows its numbers. */
let linkedCard = false;
/** The MGRS grid and the graticule, for reading a storm's track against
 * the references a fleet's reports used (`?grid=`, the settings sheet). */
let coordinateGrid: CoordinateGrid | null = null;

function ensureMap(): MaplibreMap {
  if (map) return map;
  const created = new MaplibreMap({
    container: "typhoon-map",
    center: [130, 20],
    zoom: 2,
    attributionControl: { compact: true },
    style: basemapStyle(),
  });
  created.addControl(new NavigationControl({ showCompass: false }), "top-right");
  coordinateGrid = new CoordinateGrid({
    map: created,
    darkGround: () => isDark,
    // Clear of the zoom buttons in the top-right corner.
    edgeInsets: () => ({ top: 12, right: 56, bottom: 28, left: 12 }),
    // A track with no intensity class is drawn grey-white; the grid steps
    // back so the track stays the subject.
    ink: quietGridInk,
  });
  // See main.ts: a context lost on every restore cannot draw the storm.
  guardContextLoss(created.getContainer(), () => {
    setPlaying(false);
    fail(t("webglLost"));
  });
  // A style swap (theme, basemap language) drops every layer added to the
  // map; the storm layers are made again on the style it loads. The page
  // has no WebGL layers of its own, which is what the viewer's never-
  // setStyle rule protects.
  created.on("style.load", () => {
    // The grid goes in first, under the basemap's labels; the storm layers
    // then land above its lines and under its numbers.
    coordinateGrid?.setState(grid);
    const before = (created.getStyle().layers ?? []).find((layer) => layer.type === "symbol")?.id;
    // The season's tracks under the storm's.
    seasonLayers = new SeasonLayers(created);
    seasonLayers.ensure(before);
    seasonLayers.setTracks(tracks);
    applySeasonLayers();
    storms = new StormLayers(created);
    storms.ensure(before);
    storms.setInk(isDark);
    draw();
  });
  created.on("click", (event) => {
    card?.remove();
    card = null;
    const layers = TC_CLICKABLE_LAYERS.filter((id) => created.getLayer(id) !== undefined);
    if (!layers.length) return;
    const box: [[number, number], [number, number]] = [
      [event.point.x - 6, event.point.y - 6],
      [event.point.x + 6, event.point.y + 6],
    ];
    for (const feature of created.queryRenderedFeatures(box, { layers })) {
      const data = pointDataOf(feature);
      if (!data) continue;
      openCard(created, data);
      return;
    }
    // Nothing of the storm under the pointer: a season track opens its storm.
    const id = trackAt(created, box);
    const entry = id === null ? undefined : seasonIndex?.storms.find((storm) => storm.id === id);
    if (entry) void selectStorm(entry, null);
  });
  created.on("mousemove", (event) => {
    const box: [[number, number], [number, number]] = [
      [event.point.x - 4, event.point.y - 4],
      [event.point.x + 4, event.point.y + 4],
    ];
    const id = trackAt(created, box);
    created.getCanvas().style.cursor = id === null ? "" : "pointer";
    if (id !== hovered) setHovered(id);
    if (id === null) {
      trackTip?.remove();
      trackTip = null;
      return;
    }
    const entry = seasonIndex?.storms.find((storm) => storm.id === id);
    if (!entry) return;
    trackTip ??= new Popup({ closeButton: false, closeOnClick: false, className: "tc-track-tip", offset: 10 });
    trackTip
      .setLngLat(event.lngLat)
      .setText(`${stormName(entry)} · ${stormCode(entry.id)}`)
      .addTo(created);
  });
  created.getCanvas().addEventListener("mouseleave", () => {
    trackTip?.remove();
    trackTip = null;
    setHovered(null);
  });
  map = created;
  return created;
}

function openCard(target: MaplibreMap, data: TcPointData): void {
  card?.remove();
  rebuildCard = () => buildTcCard(data, { formatTime: formatUtcHour });
  card = cardPopup({ className: "tc-popup", maxWidth: "300px", offset: 12 })
    .setLngLat([data.lon, data.lat])
    .setDOMContent(rebuildCard())
    .addTo(target);
}

/** The storm id of the season track in the box, if any. */
function trackAt(target: MaplibreMap, box: [[number, number], [number, number]]): string | null {
  if (!target.getLayer(SEASON_TRACK_LAYER)) return null;
  const feature = target.queryRenderedFeatures(box, { layers: [SEASON_TRACK_LAYER] })[0];
  const id = feature?.properties?.id;
  return typeof id === "string" ? id : null;
}

function setHovered(id: string | null): void {
  hovered = id;
  applySeasonLayers();
}

/** The storms a basin chip shows: numbered there, or crossing into it
 * (`trackInBasin`), so a storm is listed and drawn under each basin it
 * reached. */
function basinMembers(code: string): Set<string> {
  const members = new Set(tracks.filter((track) => trackInBasin(track, code)).map((track) => track.id));
  for (const storm of seasonIndex?.storms ?? []) if (storm.basin === code) members.add(storm.id);
  return members;
}

function applySeasonLayers(): void {
  seasonLayers?.setState({
    visible: basin === null ? null : [...basinMembers(basin)],
    selected: loaded?.entry.id ?? pending,
    hover: hovered,
    darkGround: isDark,
  });
}

/** The basin's fixed frame, or every basin's: the view holds still from one
 * season to the next, and a track leaving it is cut at its edge. */
function fitSeason(): void {
  map?.fitBounds(basin === null ? SEASON_VIEW : (BASIN_VIEWS[basin] ?? SEASON_VIEW), { padding: 8, duration: 600 });
}

function draw(): void {
  drawStorm();
  if (!linkedCard || !storms || !map || !loaded) return;
  linkedCard = false;
  const target = map;
  const open = () => {
    const data = storms?.currentPoint();
    if (!data) return;
    openCard(target, data);
    // The card opens above or below its point, never beside it: one near
    // a side of the map is brought inside by panning the map. The card is
    // centred on its point; its element may not have followed the last
    // camera frame yet, so the point is projected here.
    const width = card?.getElement()?.offsetWidth ?? 0;
    if (width === 0) return;
    const x = target.project([data.lon, data.lat]).x;
    const frame = target.getContainer().clientWidth;
    const margin = 12;
    const right = x + width / 2 - (frame - margin);
    const left = margin - (x - width / 2);
    const shift = right > 0 ? right : left > 0 ? -left : 0;
    if (shift !== 0) target.panBy([shift, 0], { duration: 300 });
  };
  // A card picks its side when it opens: after the storm's fitBounds, so
  // it measures the camera it will be seen in.
  if (target.isMoving()) target.once("moveend", open);
  else open();
}

function drawStorm(): void {
  if (!storms || !loaded) return;
  const issue = loaded.issues[issueIndex];
  if (issue === undefined) {
    storms.clear();
    return;
  }
  const storm = stormAt(loaded.entry.id, loaded.entry.name, loaded.records, loaded.best, issue);
  // Between two times that draw the same forecasts only the time moves:
  // the tracks are not sent to the map's worker again.
  const signature = [
    loaded.entry.id,
    ...[...hidden].sort(),
    ...Object.entries({ ...storm.agencies, ...storm.models })
      .map(([key, forecast]) => `${key}@${forecast.base}`)
      .sort(),
  ].join("|");
  if (signature === drawnSignature && storms === drawnLayers) {
    storms.setTime(Date.parse(issue));
    return;
  }
  drawnSignature = signature;
  drawnLayers = storms;
  const on = (keys: Iterable<string>) => new Set([...keys].filter((key) => !hidden.has(key)));
  storms.update(
    [
      {
        storm,
        agencies: on(Object.keys(storm.agencies)),
        models: on(Object.keys(storm.models)),
        members: !hidden.has("members"),
        best: !hidden.has("best"),
        bestRadii: !hidden.has("radii"),
        bestIntensity: true,
      },
    ],
    Date.parse(issue),
  );
}

/** What the map was last sent, so a step that changes only the time
 * moves only the time; the layers are new after a style swap. */
let drawnSignature = "";
let drawnLayers: StormLayers | null = null;

// --- the controls ----------------------------------------------------------

function chip(label: string, pressed: boolean, onPress: () => void, title?: string): HTMLButtonElement {
  const button = element("button", "", label);
  button.type = "button";
  button.setAttribute("aria-pressed", String(pressed));
  if (title) button.title = title;
  button.addEventListener("click", onPress);
  return button;
}

function renderSources(): void {
  if (!loaded) return;
  const toggle = (key: string) => () => {
    if (hidden.has(key)) hidden.delete(key);
    else hidden.add(key);
    renderSources();
    renderLegend();
    draw();
  };
  const chips = [...loaded.sources.agencies, ...loaded.sources.models].map((key) =>
    chip(agencyCode(key), !hidden.has(key), toggle(key), TC_AGENCIES[key]?.name ?? TC_MODELS[key]?.name),
  );
  const tracks = Object.values(loaded.best?.best ?? {});
  if (tracks.some((track) => track.points.some((point) => point.radii)))
    chips.unshift(chip(t("tcPageRadii"), !hidden.has("radii"), toggle("radii")));
  if (tracks.length > 0) chips.unshift(chip(t("tcBest"), !hidden.has("best"), toggle("best")));
  if (loaded.sources.models.some((key) => TC_MODELS[key]?.ensemble))
    chips.push(chip(t("tcMembers"), !hidden.has("members"), toggle("members")));
  sourcesGroup.replaceChildren(...chips);
}

/** What the colors on the map mean: the best track's intensity classes
 * and, while they are drawn, the radii thresholds. */
function renderLegend(): void {
  if (!loaded) return;
  const tracks = Object.values(loaded.best?.best ?? {});
  const rows: HTMLElement[] = [];
  const row = (label: string, items: { code: string; color: string; ring?: boolean }[]) => {
    const line = element("div", "typhoon-legend-row");
    line.append(element("span", "typhoon-legend-label", label));
    for (const item of items) {
      const key = element("span", "typhoon-legend-item");
      const swatch = element("span", item.ring ? "typhoon-swatch is-ring" : "typhoon-swatch");
      swatch.style.setProperty("--swatch", item.color);
      key.append(swatch, item.code);
      line.append(key);
    }
    rows.push(line);
  };
  if (!hidden.has("best") && tracks.some((track) => track.points.some((point) => point.vmax !== null)))
    row(
      t("tcLegendIntensity"),
      SSHS_CLASSES.map((item) => ({ code: item.code, color: item.color })),
    );
  if (!hidden.has("best") && !hidden.has("radii") && tracks.some((track) => track.points.some((point) => point.radii)))
    row(
      t("tcPageRadii"),
      (["34", "50", "64"] as const).map((threshold) => ({
        code: `${threshold}KT`,
        color: RADII_COLORS[threshold],
        ring: true,
      })),
    );
  legend.replaceChildren(...rows);
  legend.hidden = rows.length === 0;
}

function renderIssue(): void {
  if (!loaded) return;
  const issue = loaded.issues[issueIndex];
  issueLabel.textContent = issue ? formatUtcHour(issue) : "--";
  // A time on the best track nobody forecast from (the storm left the
  // centre's area, or was not yet named): only the track is drawn.
  issueLabel.title = issue && !forecastsAt(loaded.records, issue) ? t("tcPageNoForecast") : "";
  issueLabel.classList.toggle("is-quiet", Boolean(issue) && !forecastsAt(loaded.records, issue!));
  slider.value = String(issueIndex);
  required<HTMLButtonElement>("typhoon-prev").disabled = issueIndex <= 0;
  required<HTMLButtonElement>("typhoon-next").disabled = issueIndex >= loaded.issues.length - 1;
}

function setIssue(index: number): void {
  if (!loaded || loaded.issues.length === 0) return;
  issueIndex = Math.max(0, Math.min(loaded.issues.length - 1, index));
  scheduleWrite();
  renderIssue();
  renderErrors();
  draw();
}

/** The address follows the time, but once the time has settled: browsers
 * throttle `history.replaceState` (Safari throws past a hundred calls in
 * thirty seconds), and a drag or playback would hit that in seconds. */
let writeTimer: number | null = null;

function scheduleWrite(): void {
  if (writeTimer !== null) window.clearTimeout(writeTimer);
  writeTimer = window.setTimeout(() => {
    writeTimer = null;
    if (!loaded) return;
    try {
      writeState(loaded.entry.id, loaded.issues[issueIndex] ?? null);
    } catch {
      // A refused write leaves the address one step behind, nothing more.
    }
  }, 400);
}

/** A drag fires `input` faster than the map draws; the latest position is
 * applied once per frame. */
let pendingSlide: number | null = null;

slider.addEventListener("input", () => {
  setPlaying(false);
  const first = pendingSlide === null;
  pendingSlide = Number(slider.value);
  if (!first) return;
  requestAnimationFrame(() => {
    const index = pendingSlide;
    pendingSlide = null;
    if (index !== null && index !== issueIndex) setIssue(index);
  });
});

// --- playback and the MP4 --------------------------------------------------

/** How long each time holds, in playback and in the MP4: four steps a
 * second, so a storm's fortnight of six-hourly times plays in about fifteen
 * seconds. */
const HOLD_MS = 250;
const playButton = required<HTMLButtonElement>("typhoon-play");
const mp4Button = required<HTMLButtonElement>("typhoon-mp4");
const exportStatus = required<HTMLSpanElement>("typhoon-export-status");
let playTimer: number | null = null;
let exporting: AbortController | null = null;

function setPlaying(on: boolean): void {
  if (playTimer !== null) window.clearInterval(playTimer);
  playTimer = null;
  if (on && loaded && loaded.issues.length > 1) {
    // From the end, a press plays the storm again from its start.
    if (issueIndex >= loaded.issues.length - 1) setIssue(0);
    playTimer = window.setInterval(() => {
      if (!loaded || issueIndex >= loaded.issues.length - 1) setPlaying(false);
      else setIssue(issueIndex + 1);
    }, HOLD_MS);
  }
  const playing = playTimer !== null;
  playButton.setAttribute("aria-pressed", String(playing));
  playButton.setAttribute("aria-label", t(playing ? "pauseAnimation" : "playAnimation"));
}

playButton.addEventListener("click", () => setPlaying(playTimer === null));

/** The frames of the file: every time, or 240 spread evenly over them. */
function exportFrames(count: number): number[] {
  if (count <= MP4_MAX_FRAMES) return Array.from({ length: count }, (_, index) => index);
  return Array.from({ length: MP4_MAX_FRAMES }, (_, index) => Math.round((index * (count - 1)) / (MP4_MAX_FRAMES - 1)));
}

async function exportStormMp4(): Promise<void> {
  if (!loaded || !map) return;
  if (exporting) {
    exporting.abort();
    return;
  }
  setPlaying(false);
  const story = loaded;
  const created = map;
  const back = issueIndex;
  const controller = new AbortController();
  exporting = controller;
  mp4Button.textContent = t("exportCancel");
  const host: GifHost = {
    map: created,
    show(index) {
      setIssue(index);
      return true;
    },
    caption(index) {
      const time = story.issues[index] ?? "";
      const storm = stormAt(story.entry.id, story.entry.name, story.records, story.best, time);
      const sources = [...Object.keys(storm.agencies), ...Object.keys(storm.models)].filter((key) => !hidden.has(key));
      return {
        title: stormName(story.entry),
        code: [story.entry.id, ...sources.map((key) => agencyCode(key))].join(" · "),
        stamp: formatUtcHour(time),
      };
    },
    // Google's tracks carry its citation wherever they are distributed.
    credit: () =>
      story.sources.models.includes("gdm") && !hidden.has("gdm")
        ? "IBTRACS · NHC · ECMWF OPEN DATA CC BY 4.0 · GDM: © 2023-25 GOOGLE LLC CC BY 4.0, RESEARCH ONLY · © OSM"
        : "IBTRACS · NHC · JTWC · UCAR · ECMWF OPEN DATA CC BY 4.0 · © OSM",
    holdMs: () => HOLD_MS,
  };
  try {
    const blob = await exportMp4(
      host,
      exportFrames(story.issues.length),
      (progress) => {
        exportStatus.textContent =
          progress.phase === "capture"
            ? t("exportCapturing", { done: progress.done, total: progress.total })
            : t("exportEncoding", { percent: Math.round((100 * progress.done) / Math.max(1, progress.total)) });
      },
      controller.signal,
    );
    exportStatus.textContent = "";
    await deliverMp4(
      blob,
      mp4FileName(`${story.entry.id}-${story.entry.name ?? ""}`, Date.parse(story.issues[0] ?? "")),
    );
  } catch (error) {
    exportStatus.textContent = error instanceof DOMException && error.name === "AbortError" ? "" : t("exportFailed");
    if (exportStatus.textContent) console.warn("tc mp4 export failed", error);
  } finally {
    exporting = null;
    mp4Button.textContent = "MP4";
    if (loaded === story) setIssue(back);
  }
}

mp4Button.addEventListener("click", () => void exportStormMp4());
void isMp4ExportSupported().then((supported) => {
  mp4Button.hidden = !supported;
});
document.getElementById("typhoon-prev")?.addEventListener("click", () => {
  setPlaying(false);
  setIssue(issueIndex - 1);
});
document.getElementById("typhoon-next")?.addEventListener("click", () => {
  setPlaying(false);
  setIssue(issueIndex + 1);
});
// The arrow keys step the issue time from anywhere on the page but a
// field, which has its own use for them (the slider steps itself).
window.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  if (event.key === "ArrowLeft") setIssue(issueIndex - 1);
  if (event.key === "ArrowRight") setIssue(issueIndex + 1);
});

function renderTruths(): void {
  if (!loaded) return;
  const truths = truthsOf(loaded.errors);
  truthsGroup.hidden = truths.length < 2;
  truthsGroup.replaceChildren(
    ...truths.map((key) =>
      chip(key.toUpperCase(), key === truth, () => {
        truth = key;
        renderTruths();
        renderErrors();
      }),
    ),
  );
}

function renderErrors(): void {
  if (!loaded) return;
  const issue = loaded.issues[issueIndex];
  const mean = trackErrors(loaded.errors, truth, LEADS);
  const one = issue === undefined ? new Map() : trackErrors(loaded.errors, truth, LEADS, issue);
  const sources = SOURCE_ORDER.filter((key) => mean.has(key)).concat(
    [...mean.keys()].filter((key) => !SOURCE_ORDER.includes(key)),
  );
  if (sources.length === 0) {
    const row = element("tr", "");
    const cell = element("td", "typhoon-empty", t("tcPageErrorsNone"));
    row.append(cell);
    table.replaceChildren(row);
    return;
  }
  const head = element("thead", "");
  const headRow = element("tr", "");
  headRow.append(element("th", "", t("tcPageSource")));
  for (const lead of LEADS) headRow.append(element("th", "", `${lead}h`));
  head.append(headRow);
  const group = (label: string, cells: Map<string, Map<number, { km: number; n: number }>>, withCount: boolean) => {
    const section = element("tbody", "");
    const caption = element("tr", "typhoon-group");
    const captionCell = element("th", "", label);
    captionCell.colSpan = LEADS.length + 1;
    caption.append(captionCell);
    section.append(caption);
    for (const source of sources) {
      const row = element("tr", "");
      const name = element("th", "", agencyCode(source));
      name.scope = "row";
      const ink = TC_AGENCIES[source]?.color;
      if (ink) name.style.setProperty("--source-ink", ink);
      row.append(name);
      for (const lead of LEADS) {
        const value = cells.get(source)?.get(lead);
        const cell = element("td", "", value ? String(Math.round(convertDistance(value.km))) : "—");
        if (value && withCount) cell.append(element("span", "typhoon-n", String(value.n)));
        row.append(cell);
      }
      section.append(row);
    }
    return section;
  };
  table.replaceChildren(head, group(t("tcPageErrorsMean"), mean, true), group(t("tcPageErrorsThis"), one, false));
}

/** The lowest central pressure the best tracks report (hPa), chosen the way
 * the season index chooses the peak wind (docs/tc.md §8.3): the US track
 * when it has one, else the first track with a pressure, lowered by a
 * curated track that observed lower. A storm reconstructed from ships'
 * logs (Cobra, 1944) has a measured pressure and no wind, so this is its
 * only intensity. */
function lowestPressure(best: BestRecord | null): number | null {
  if (!best) return null;
  const lowest = (key: string): number | null => {
    const values = (best.best[key]?.points ?? [])
      .map((point) => point.pmin)
      .filter((value): value is number => value !== null);
    return values.length > 0 ? Math.min(...values) : null;
  };
  const keys = Object.keys(best.best).filter((key) => key !== "curated");
  const ordered = keys.includes("usa") ? ["usa", ...keys.filter((key) => key !== "usa")] : keys;
  let found: number | null = null;
  for (const key of ordered) {
    found = lowest(key);
    if (found !== null) break;
  }
  const curated = lowest("curated");
  if (curated !== null && (found === null || curated < found)) found = curated;
  return found;
}

/** A peak wind (m/s) in the list: the centres' knots when knots are the
 * choice, else the viewer's unit alone, as the row has room for one. */
function peakLabel(vmax: number): string {
  return units.wind === "kt" ? `${Math.round(vmax / KNOT)} kt` : formatWind(vmax, 0);
}

function renderFacts(): void {
  if (!loaded) return;
  const { entry } = loaded;
  titleNode.textContent = stormName(entry);
  // The name as the centres issue it stays beside a local one, so the
  // storm can be found in their bulletins.
  const issued = entry.name && stormName(entry) !== entry.name ? `${entry.name} · ` : "";
  codeNode.textContent = `${issued}${stormCode(entry.id)} · ${entry.id.slice(-4)}`;
  const definition = (label: string, value: string) => {
    const item = element("div", "");
    item.append(element("dt", "", label), element("dd", "", value));
    return item;
  };
  // A storm with no ATCF number is known by its IBTrACS id.
  const items = [
    entry.atcf.length > 0
      ? definition(t("tcPageId"), entry.id)
      : entry.sid
        ? definition("IBTrACS SID", entry.sid)
        : definition(t("tcPageArchiveId"), entry.id),
  ];
  if (entry.first && entry.last)
    items.push(definition(t("tcPageLife"), `${formatUtcHour(entry.first)} → ${formatUtcHour(entry.last)}`));
  // The peak is the centres' knots, with the viewer's unit beside it.
  if (entry.vmax !== null) {
    const knots = `${Math.round(entry.vmax / KNOT)} kt`;
    items.push(definition(t("tcPagePeak"), units.wind === "kt" ? knots : `${knots} · ${peakLabel(entry.vmax)}`));
  }
  const pressure = lowestPressure(loaded.best);
  // An agency's whole hectopascals read whole; a measured 922.8 keeps its tenth.
  if (pressure !== null)
    items.push(definition(t("tcPageMinPressure"), formatPressure(pressure, Number.isInteger(pressure) ? 0 : 1)));
  items.push(definition(t("tcPageForecasts"), String(loaded.records.length)));
  facts.replaceChildren(...items);
  renderProvenance(loaded.best?.provenance ?? []);
  // A storm with a best track in a season of forecasts has a static page.
  stormLink.hidden = loaded.best === null || !loaded.hasPage;
  const pagePath = stormPagePath(locale, seasonOfStorm(entry.id), entry);
  stormLink.href = pagePath;
  stormLink.textContent = `${t("tcPageDetails")} →`;
  applyStormMeta(entry);
}

/** The head for the view: always the page `/typhoon`, indexable, as the
 * view is in the fragment; the tab names the storm open. */
function applyStormMeta(entry: SeasonStorm | null): void {
  applyPageMeta({
    path: "/typhoon",
    ...(entry
      ? { title: `${stormName(entry)} (${entry.id})`, description: t("tcPageMetaDescription") }
      : { title: t("tcHistoryHeading"), description: t("tcHistoryIntro") }),
  });
}

/** Where a curated track's data comes from, so it does not read as an
 * agency's best track. */
function renderProvenance(sources: readonly ProvenanceSource[]): void {
  provenance.hidden = sources.length === 0;
  if (sources.length === 0) return;
  const uses = {
    position: t("tcPageUsePosition"),
    pressure: t("tcPageUsePressure"),
    wind: t("tcPageUseWind"),
    check: t("tcPageUseCheck"),
  };
  const list = element("ul", "");
  for (const source of sources) {
    const item = element("li", "");
    const link = element("a", "", source.title);
    link.href = source.url;
    link.target = "_blank";
    link.rel = "noopener";
    item.append(element("span", "typhoon-label", uses[source.use]), " ", `${source.publisher}: `, link);
    list.append(item);
  }
  provenance.replaceChildren(
    element("h3", "", t("tcPageSourcesHeading")),
    element("p", "", t("tcPageCuratedNote")),
    list,
  );
}

function renderAll(): void {
  renderFacts();
  renderSources();
  renderLegend();
  renderTruths();
  renderIssue();
  renderErrors();
}

/** Where a link without an issue time opens: the first forecast that
 * verified, since a storm's earliest ones often start before it was a
 * tropical cyclone and have nothing in the table. */
function firstVerifiedIssue(issues: readonly string[], errors: StormErrors | null, against: string): number {
  const verified = new Set<number>();
  for (const columns of Object.values(errors?.truths[against] ?? {}))
    for (const base of columns.base) verified.add(Date.parse(base));
  const found = issues.findIndex((issue) => verified.has(Date.parse(issue)));
  return found >= 0 ? found : 0;
}

// --- the picker ---------------------------------------------------------------

const archive = new TcArchive(dataBaseUrl());
const BASIN_ORDER = ["WP", "EP", "AL", "CP", "IO", "SH"];
let seasons: number[] = [];
let season: number | null = null;
let basin: string | null = null;
let seasonIndex: SeasonIndex | null = null;

/** The season's storms with forecasts, or with best tracks in a season that
 * predates the forecasts, in the order they formed (by id where an index
 * predates the summary). */
function seasonStorms(): SeasonStorm[] {
  const withForecasts = seasonIndex !== null && seasonHasForecasts(seasonIndex);
  return (seasonIndex?.storms ?? [])
    .filter((storm) => (withForecasts ? storm.months.length > 0 : storm.offset !== null))
    .sort((a, b) => (a.first ?? "9").localeCompare(b.first ?? "9") || a.id.localeCompare(b.id));
}

/** `25–26`: the July-to-June southern season a `SH..2026` storm is
 * numbered in. */
function southernSeason(id: string): string {
  const year = seasonOfStorm(id);
  return `${String(year - 1).slice(-2)}–${String(year).slice(-2)}`;
}

/** `07-27 → 08-10`, the year left to the season chip. */
function stormSpan(storm: SeasonStorm): string {
  if (!storm.first || !storm.last) return "";
  const day = (iso: string) => iso.slice(5, 10);
  return `${day(storm.first)} → ${storm.first.slice(0, 4) === storm.last.slice(0, 4) ? day(storm.last) : storm.last.slice(0, 10)}`;
}

function renderPicker(): void {
  seasonsGroup.replaceChildren(
    ...seasons.map((year) =>
      chip(String(year), year === season, () => {
        if (year === season) return;
        season = year;
        // The basin carries over to the new season; loadSeason drops it
        // when that season has none of its storms.
        void loadSeason(null);
      }),
    ),
  );
  // The list scrolls past a few rows of years: keep the season on screen.
  const chosen = seasonsGroup.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (chosen) {
    const top = chosen.offsetTop;
    if (top < seasonsGroup.scrollTop || top + chosen.offsetHeight > seasonsGroup.scrollTop + seasonsGroup.clientHeight)
      seasonsGroup.scrollTop = top;
  }
  const storms = seasonStorms();
  const members = new Map(BASIN_ORDER.map((code) => [code, basinMembers(code)] as const));
  const counted = (code: string) => storms.filter((storm) => members.get(code)!.has(storm.id)).length;
  const basins = BASIN_ORDER.filter((code) => counted(code) > 0);
  basinsGroup.replaceChildren(
    chip(t("tcHistoryAll"), basin === null, () => {
      basin = null;
      writeBasin();
      renderPicker();
      applySeasonLayers();
      if (!loaded && !pending) fitSeason();
    }),
    ...basins.map((code) =>
      chip(`${code} ${counted(code)}`, code === basin, () => {
        basin = code;
        writeBasin();
        renderPicker();
        applySeasonLayers();
        if (!loaded && !pending) fitSeason();
      }),
    ),
  );
  // The southern hemisphere numbers its storms by a July-to-June season
  // named after the year it ends in (ATCF, JTWC): say so wherever such a
  // season is on screen, or "2027" reads as a storm from the future.
  const southern = season !== null && storms.some((storm) => storm.basin === "SH");
  seasonNote.hidden = !southern;
  if (southern && season !== null)
    seasonNote.textContent = t("tcHistorySouthernNote", { season, from: `${season - 1}-07`, to: `${season}-06` });
  const quality = season !== null && seasonIndex !== null ? seasonQuality(season, storms) : null;
  qualityNote.hidden = quality === null;
  if (quality) {
    const early = t("tcHistoryEarlyNote", { missing: quality.missing, count: quality.count });
    qualityNote.textContent = quality.duplicates ? `${early} ${t("tcHistoryDuplicateNote")}` : early;
  }
  seasonLink.hidden =
    season === null || storms.length === 0 || seasonIndex === null || !seasonHasForecasts(seasonIndex);
  if (season !== null) {
    seasonLink.href = seasonPagePath(locale, season);
    seasonLink.textContent = `${t("tcPageSeasonList")} →`;
  }
  const selected = loaded?.entry.id ?? pending;
  stormList.replaceChildren(
    ...storms
      .filter((storm) => basin === null || members.get(basin)?.has(storm.id))
      .map((storm) => {
        const item = element("li", "");
        const button = element("button", "typhoon-row");
        button.type = "button";
        button.setAttribute("aria-current", String(storm.id === selected));
        const name = stormName(storm);
        button.setAttribute("aria-label", t("tcHistoryStormAria", { name: `${name} (${storm.id})` }));
        button.append(
          element(
            "span",
            "typhoon-row-code",
            storm.basin === "SH" ? `${stormCode(storm.id)} ${southernSeason(storm.id)}` : stormCode(storm.id),
          ),
          element("span", "typhoon-row-name", name),
          element("span", "typhoon-row-span", stormSpan(storm)),
          element("span", "typhoon-row-peak", storm.vmax === null ? "" : peakLabel(storm.vmax)),
        );
        button.addEventListener("click", () => void selectStorm(storm, null));
        button.addEventListener("mouseenter", () => setHovered(storm.id));
        button.addEventListener("mouseleave", () => setHovered(null));
        item.append(button);
        return item;
      }),
  );
  if (storms.length === 0 && seasonIndex) {
    stormList.replaceChildren(element("li", "typhoon-empty", t("tcHistoryEmpty")));
  }
  stormList.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  // On a season: how many tracks the map holds and what they do; on a
  // storm: the way back to its season's tracks.
  const onStorm = loaded !== null || pending !== null;
  const shown = basin === null ? tracks.length : tracks.filter((track) => members.get(basin!)?.has(track.id)).length;
  seasonHint.hidden = onStorm || shown === 0;
  seasonHint.textContent = t("tcHistorySeasonHint", { count: shown });
  seasonBack.hidden = !onStorm || season === null;
  if (season !== null) seasonBack.textContent = `← ${t("tcHistorySeasonBack", { season })}`;
}

// --- loading -----------------------------------------------------------------

function fail(message: string): void {
  // The message is this load's, not the markup's: a language switch must
  // not put "Loading" back over it.
  status.removeAttribute("data-i18n");
  status.hidden = false;
  status.classList.add("is-error");
  status.textContent = message;
}

/** The storm being loaded, so a second pick made before the first has
 * arrived wins, and the list marks it at once. */
let pending: string | null = null;

async function selectStorm(entry: SeasonStorm, issue: string | null): Promise<void> {
  if (!seasonIndex || loaded?.entry.id === entry.id || exporting) return;
  setPlaying(false);
  pending = entry.id;
  trackTip?.remove();
  trackTip = null;
  hovered = null;
  applySeasonLayers();
  renderPicker();
  status.hidden = false;
  status.classList.remove("is-error");
  status.textContent = t("tcPageLoading");
  const index = seasonIndex;
  const [best, records, errors] = await Promise.all([
    archive.best(index, entry),
    archive.forecasts(entry),
    archive.errors(index.season, entry.id).catch(() => null),
  ]);
  if (pending !== entry.id) return;
  pending = null;
  const issues = storyTimes(records, best);
  loaded = {
    entry,
    best,
    records,
    errors,
    issues,
    sources: sourcesOf(records, SOURCE_ORDER),
    hasPage: seasonHasForecasts(index),
  };
  card?.remove();
  if (truthsOf(errors).length > 0 && !truthsOf(errors).includes(truth)) truth = truthsOf(errors)[0]!;
  const wanted = issue === null ? -1 : issues.findIndex((item) => issueKey(item) === issue);
  issueIndex = wanted >= 0 ? wanted : firstVerifiedIssue(issues, errors, truth);
  slider.max = String(Math.max(0, issues.length - 1));
  writeState(entry.id, issues[issueIndex] ?? null);
  status.hidden = true;
  stormSection.hidden = false;
  renderAll();
  renderPicker();
  applySeasonLayers();
  const created = ensureMap();
  const bounds = archiveBounds(best, records);
  // The track and its widest winds, with a narrow margin: the radii are
  // in the bounds already, so the padding is only room to breathe.
  if (bounds) created.fitBounds(bounds, { padding: 24, maxZoom: 6, duration: 600 });
  linkedCard = wanted >= 0;
  draw();
}

/** The season's tracks with no storm open: the page's view of a season. */
function showSeason(): void {
  if (season === null || exporting) return;
  setPlaying(false);
  loaded = null;
  pending = null;
  card?.remove();
  card = null;
  storms?.clear();
  drawnSignature = "";
  stormSection.hidden = true;
  status.hidden = true;
  writeSeasonState(season);
  applyStormMeta(null);
  applySeasonLayers();
  renderPicker();
  fitSeason();
}

/** Show the season's tracks and storms; open `wanted` when given and
 * listed. */
async function loadSeason(wanted: { id: string; issue: string | null } | null): Promise<void> {
  if (season === null) return;
  const year = season;
  seasonIndex = null;
  tracks = [];
  seasonLayers?.setTracks(tracks);
  renderPicker();
  const [index, overview] = await Promise.all([archive.season(year), archive.overview(year).catch(() => null)]);
  if (year !== season) return;
  seasonIndex = index;
  tracks = seasonTracks(overview);
  if (basin !== null && basinMembers(basin).size === 0) basin = null;
  seasonLayers?.setTracks(tracks);
  if (wanted) {
    renderPicker();
    const entry = index?.storms.find((storm) => storm.id === wanted.id || storm.atcf.includes(wanted.id));
    if (!entry) {
      fail(t("tcPageMissing", { id: wanted.id }));
      return;
    }
    // A link naming a storm of another basin shows every basin, so the
    // list holds the storm on the map.
    if (basin !== null && !basinMembers(basin).has(entry.id)) basin = null;
    await selectStorm(entry, wanted.issue);
  } else {
    showSeason();
  }
}

seasonBack.addEventListener("click", () => {
  card?.remove();
  showSeason();
});

/** Open the view a fragment names, the season running now without one. */
async function openState(state: PageState): Promise<void> {
  basin = state.basin;
  // The season running now, not the southern one already named after next
  // year — unless the link names a storm of another.
  const year = new Date().getUTCFullYear();
  season = state.storm
    ? seasonOfStorm(state.storm)
    : state.season !== null && seasons.includes(state.season)
      ? state.season
      : (seasons.find((item) => item <= year) ?? seasons[0]!);
  if (!seasons.includes(season)) {
    fail(t("tcPageMissing", { id: state.storm ?? "" }));
    season = seasons.find((item) => item <= year) ?? seasons[0]!;
    await loadSeason(null);
    return;
  }
  await loadSeason(state.storm ? { id: state.storm, issue: state.issue } : null);
}

async function load(): Promise<void> {
  const state = parseState(window.location.hash);
  basin = state.basin;
  applyStormMeta(null);
  ensureMap();
  const catalog = await archive.catalog();
  seasons = catalog.seasons.map((entry) => entry.season).sort((a, b) => b - a);
  if (seasons.length === 0) {
    fail(t("tcHistoryEmpty"));
    return;
  }
  await openState(state);
}

// The page's own writes replace the fragment and fire nothing; this is a
// fragment edited by hand, or a step back or forward between such edits.
window.addEventListener("hashchange", () => {
  if (seasons.length === 0) return;
  const state = parseState(window.location.hash);
  const open = loaded?.entry;
  if (open && state.storm !== null && (open.id === state.storm || open.atcf.includes(state.storm))) {
    if (state.issue === null) return;
    const index = loaded!.issues.findIndex((item) => issueKey(item) === state.issue);
    if (index < 0) return;
    linkedCard = true;
    if (index !== issueIndex) setIssue(index);
    else draw();
    return;
  }
  void openState(state);
});

onThemeChange(() => {
  map?.setStyle(basemapStyle());
});

onMapPrefsChange(() => {
  coordinateGrid?.setState(grid);
  if (card && rebuildCard) card.setDOMContent(rebuildCard());
});

onLocaleChange(() => {
  map?.setStyle(basemapStyle());
  if (loaded) renderAll();
  renderPicker();
});

onUnitsChange(() => {
  // The track-error heading names the distance unit (`{distanceUnit}`).
  applyStaticMessages();
  renderPicker();
  if (loaded) {
    renderErrors();
    renderFacts();
  }
  if (card && rebuildCard) card.setDOMContent(rebuildCard());
});

load().catch((error: unknown) =>
  fail(t("tcPageFailed", { message: error instanceof Error ? error.message : String(error) })),
);
