// A showcase case on screen: its banner (title, summary, region, parts,
// the caption at the playhead), its markers and their cards, the camera
// held to its region, the relief and volume its view asks for, and the
// legend moved aside when the card reaches it. A regional model's framing
// shares the camera arithmetic.

import type { Map as MaplibreMap, Popup } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import type { ViewState } from "../../app/viewstate";
import { regionShareOfView } from "../../data/domain";
import { FORECAST_MODELS, type ForecastBundleId } from "../../data/manifest";
import { TERRAIN_MESH_SOURCE } from "../../map/terrain/terrain";
import type { RadarFeed } from "../../products/radar/feed";
import type { RiverCase } from "../../products/river/case";
import { PLANE_MIN_ZOOM } from "../../render/projection";
import { cardPopup } from "../../ui/cardpopup";
import { formatRegion } from "../../ui/format";
import { caseHref, locale, t } from "../../ui/i18n/i18n";
import { captionText } from "./casecaptions";
import { caseFactLine } from "./casefacts";
import { buildMarkerCard, CaseMarkerLayers, MARKER_GLYPHS } from "./casemarkers";
import { markCaseSeen } from "./seencases";
import {
  caseCameraLimits,
  localizedText,
  radarReachBox,
  type ShowcaseCase,
  type ShowcaseMarker,
} from "./showcase-catalog";

/** What this reads off the page, at call time. */
export interface CaseViewDeps {
  readonly MAX_ZOOM: number;
  readonly RADAR_REACH_KM: number;
  readonly adoptStationCard: (card: Popup) => void;
  readonly caseBanner: HTMLElement;
  readonly caseCaption: HTMLElement;
  readonly caseMarkerList: HTMLUListElement;
  readonly casePartList: HTMLElement;
  readonly caseRegion: HTMLElement;
  readonly caseFacts: HTMLElement;
  readonly caseRiverPanel: HTMLElement;
  readonly caseSummary: HTMLElement;
  readonly caseTitle: HTMLElement;
  readonly caseToggle: HTMLButtonElement;
  readonly closeStationCard: () => void;
  readonly closeTcCard: () => void;
  readonly formatDate: (value: string | number) => string;
  readonly legend: HTMLElement;
  readonly map: MaplibreMap;
  /** The case's radar feed and river, once their overlays have opened. */
  readonly radarFeed: Pick<RadarFeed, "live" | "sites"> | null;
  readonly riverCase: Pick<RiverCase, "renderPanel"> | null;
  readonly page: Readonly<Pick<PageState, "activeCase" | "activeCaseParts" | "mapStyleReady" | "selectedModelId">>;
  readonly phoneLayout: MediaQueryList;
  /** Whether the link said anything about the volume (`?volume=`). */
  readonly volumeRequested: boolean;
  readonly setCaseSummaryOpen: (open: boolean, remember: boolean) => void;
  readonly stationTime: () => number;
  readonly urlNamesTerrain: boolean;
  readonly view: ViewState;
}

/** The share of the view a regional model's region must fill for the
 * viewer to count as already looking at it. Below this the region is a
 * patch on a wider map — the world view overlaps every region and shows
 * none of them — and opening the model frames it; at or above it, a view
 * zoomed onto some part of the region stays where it is. */
export const REGION_IN_VIEW_SHARE = 0.5;

export function createCaseView(deps: CaseViewDeps) {
  /** The case's markers, on the map and as the row of buttons under the
   * summary that opens each one's card. */
  let caseMarkers: CaseMarkerLayers | null = null;

  new ResizeObserver(placeLegendBesideCase).observe(deps.caseBanner);

  new ResizeObserver(placeLegendBesideCase).observe(deps.legend);

  window.addEventListener("resize", placeLegendBesideCase);

  // An open case card can run down past the legend's top (a river block adds
  // tracks, a key and credits), and the legend reads nothing on top of a
  // card. When the card reaches it, the legend moves to the card's right-hand
  // edge; the stylesheet reads --legend-left. The legend is measured in its
  // home position first, so the rule is about the card alone. On a phone the
  // legend hangs under the banner instead, and the stylesheet reads where that
  // ends from --case-bottom.
  function placeLegendBesideCase(): void {
    const root = document.documentElement.style;
    root.removeProperty("--legend-left");
    if (deps.caseBanner.hidden) root.removeProperty("--case-bottom");
    else root.setProperty("--case-bottom", `${Math.ceil(deps.caseBanner.getBoundingClientRect().bottom)}px`);
    if (deps.caseBanner.hidden || deps.caseBanner.hasAttribute("data-collapsed") || deps.legend.hidden) return;
    const card = deps.caseBanner.getBoundingClientRect();
    const home = deps.legend.getBoundingClientRect();
    if (card.bottom + 12 > home.top && card.right > home.left)
      root.setProperty("--legend-left", `${Math.round(card.right + 16)}px`);
  }

  /** Hold the camera to a case's own region. A case is the whole dataset, so
   * zooming out past the point where it fills the viewport only adds empty map,
   * and panning off it leaves nothing to look at. Both limits depend on the
   * viewport, so a resize recomputes them — without moving the camera, because
   * mobile browsers fire resize every time their toolbar slides.
   *
   * `recenter` is the first open without a `#map=` camera (the link's camera
   * outranks the case's). The camera is then the case's own `view` when it
   * names one — a mountain is looked at from a side, pitched, with the
   * relief up — else the fitted framing; the region's limits hold either
   * way, so the view's zoom cannot sit below the fit. */
  function applyCaseCamera(showcaseCase: ShowcaseCase, recenter: boolean): void {
    const canvas = deps.map.getCanvas();
    // Drop the standing limits first: they would otherwise constrain the very
    // camera the new ones are measured from.
    deps.map.setMaxBounds(null);
    deps.map.setMinZoom(PLANE_MIN_ZOOM);
    // A case with single-site radar holds the camera to its region and every
    // site's reach, so a sweep running off the region can still be panned to.
    const box =
      showcaseCase.radar && deps.radarFeed && !deps.radarFeed.live
        ? radarReachBox(showcaseCase.bbox, deps.radarFeed.sites, deps.RADAR_REACH_KM)
        : showcaseCase.bbox;
    const limits = caseCameraLimits(box, {
      width: canvas.clientWidth,
      height: canvas.clientHeight,
    });
    if (recenter) {
      const view = showcaseCase.view;
      if (view) {
        deps.map.jumpTo({
          center: view.center,
          zoom: Math.min(Math.max(view.zoom, limits.minZoom), deps.MAX_ZOOM),
          pitch: view.pitch ?? 0,
          bearing: view.bearing ?? 0,
        });
        applyCaseTerrain(view.terrain);
      } else {
        deps.map.jumpTo({ center: limits.center, zoom: limits.minZoom });
      }
    }
    deps.map.setMinZoom(limits.minZoom);
    deps.map.setMaxBounds(limits.bounds);
  }

  /** Put the ground in the relief a case's view asks for — through the same
   * `setTerrain` the view control's switch uses, so the `terrain` event keeps
   * the address bar, the switch, the lapse row and the peak labels in step.
   * A link that said how the ground is (`?terrain=`, on or off) wins, as
   * does a case that says nothing. */
  function applyCaseTerrain(terrain: number | false | undefined): void {
    if (terrain === undefined || deps.urlNamesTerrain || !deps.page.mapStyleReady) return;
    if (terrain === false) {
      if (deps.map.getTerrain()) deps.map.setTerrain(null);
    } else {
      deps.map.setTerrain({ source: TERRAIN_MESH_SOURCE, exaggeration: terrain });
    }
  }

  /** Open a case with the volume its view names drawn over the field: the
   * same `ViewState.volume` that `?volume=` and the overlay tile set, so the
   * tile, the address bar and the overlay follow from it once the manifest
   * is open (`applyVolumeOverlay` drops a volume the run does not ship). A
   * link that said anything about the volume (`?volume=`, `off` included)
   * wins, as `?terrain=` wins over the view's relief. Called on the first
   * entry into the case only: a retry or a new run of it never turns back on
   * what the viewer switched off. */
  function applyCaseVolume(volume: ForecastBundleId | undefined): void {
    if (volume === undefined || deps.volumeRequested) return;
    deps.view.volume = volume;
  }

  /** Move the camera onto a regional model's own region
   * (`FORECAST_MODELS[].region`) unless the view is already over it; a global
   * model has no region. Unlike a case's camera, nothing is pinned: the
   * limits are computed only to pick the framing, and the world around the
   * region stays reachable, empty as it is. */
  function frameModelRegion(): void {
    const region = FORECAST_MODELS[deps.page.selectedModelId].region;
    if (!region) return;
    const bounds = deps.map.getBounds();
    const view = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] as const;
    if (regionShareOfView(region, view) >= REGION_IN_VIEW_SHARE) return;
    const canvas = deps.map.getCanvas();
    const limits = caseCameraLimits([...region], {
      width: canvas.clientWidth,
      height: canvas.clientHeight,
    });
    deps.map.jumpTo({ center: limits.center, zoom: limits.minZoom });
  }

  /** Fill the showcase banner: which event this is, and the way back to the
   * list. The run itself is already on the station panel's "model run" line. */
  function updateCasePresentation(showcaseCase: ShowcaseCase): void {
    deps.caseTitle.textContent = localizedText(showcaseCase.title, locale);
    deps.caseSummary.textContent = localizedText(showcaseCase.summary, locale);
    deps.caseRegion.textContent = formatRegion(showcaseCase.bbox);
    deps.caseFacts.textContent = caseFactLine(showcaseCase, t);
    markCaseSeen(showcaseCase.id);
    renderCaseMarkers(showcaseCase);
    renderCaseParts(showcaseCase);
    syncCaseCaption();
    if (deps.riverCase) deps.riverCase.renderPanel(deps.caseRiverPanel);
    deps.caseBanner.hidden = false;
  }

  /** The event's parts as links, the open one marked: each part is a case of
   * its own, so moving to one is opening that case. */
  function renderCaseParts(showcaseCase: ShowcaseCase): void {
    const parts = deps.page.activeCaseParts ?? [];
    deps.casePartList.hidden = parts.length === 0;
    deps.casePartList.replaceChildren(
      ...parts.map((part) => {
        const link = document.createElement("a");
        link.href = caseHref(part.case);
        link.textContent = localizedText(part.label, locale);
        if (part.case === showcaseCase.id) link.setAttribute("aria-current", "page");
        return link;
      }),
    );
  }

  /** The case's caption at the playhead, in the UI locale; hidden between
   * captions and on a case that has none. */
  function syncCaseCaption(): void {
    const text = deps.page.activeCase?.captions
      ? captionText(deps.page.activeCase.captions, deps.stationTime(), locale)
      : "";
    if (deps.caseCaption.textContent !== text) deps.caseCaption.textContent = text;
    deps.caseCaption.hidden = text === "";
  }

  function renderCaseMarkers(showcaseCase: ShowcaseCase): void {
    const markers = showcaseCase.markers ?? [];
    deps.caseMarkerList.hidden = markers.length === 0;
    deps.caseMarkerList.replaceChildren(
      ...markers.map((marker) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.kind = marker.kind;
        const glyph = document.createElement("span");
        glyph.className = "case-marker-glyph";
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = MARKER_GLYPHS[marker.kind];
        const label = document.createElement("span");
        label.textContent = localizedText(marker.label, locale);
        button.append(glyph, label);
        button.addEventListener("click", () => {
          // A phone's summary would cover the card the marker opens.
          if (deps.phoneLayout.matches) {
            deps.setCaseSummaryOpen(false, false);
            deps.caseToggle.focus();
          }
          deps.map.easeTo({ center: [marker.lon, marker.lat], zoom: Math.max(deps.map.getZoom(), 8) });
          showMarkerCard(marker);
        });
        item.append(button);
        return item;
      }),
    );
    if (markers.length === 0 && caseMarkers === null) return;
    if (!deps.page.mapStyleReady) return;
    caseMarkers ??= new CaseMarkerLayers(deps.map);
    caseMarkers.setInk(document.body.dataset.ground === "dark");
    caseMarkers.setTime(deps.stationTime());
    caseMarkers.setMarkers(markers, locale);
  }

  /** A marker's card, in the station card's place: opening either closes
   * the other. */
  function showMarkerCard(marker: ShowcaseMarker): void {
    deps.closeStationCard();
    deps.closeTcCard();
    deps.adoptStationCard(
      cardPopup({ className: "station-popup", maxWidth: "320px", offset: 12 })
        .setLngLat([marker.lon, marker.lat])
        .setDOMContent(buildMarkerCard(marker, { locale, formatTime: (time) => deps.formatDate(time) }))
        .addTo(deps.map),
    );
  }

  return {
    /** The markers' layers, once a case with markers has drawn them. */
    get caseMarkers() {
      return caseMarkers;
    },
    applyCaseCamera,
    applyCaseVolume,
    frameModelRegion,
    updateCasePresentation,
    syncCaseCaption,
    showMarkerCard,
  };
}
