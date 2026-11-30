// The NASA GIBS daily imagery: a dataset of its own (`/gibs?gibs=`) and a
// case's picture in place of its field. The colour tiles, the platform
// chips on the level row, the headline, and the raster under the field on
// the playhead's UTC day (`gibs.ts` holds the layer and the WMTS reads).
// Opening the dataset stays in `main.ts::openImagery`.
import type { Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import type { RasterSlot } from "../../app/rasterslot";
import type { ViewState } from "../../app/viewstate";
import { FORECAST_MODELS } from "../../data/manifest";
import { FIELD_ANCHOR_LAYER } from "../../map/basemap";
import { t } from "../../ui/i18n/i18n";
import {
  GIBS_PLATFORM_GLYPH,
  GIBS_PLATFORMS,
  GibsImagery,
  gibsDate,
  gibsLayer,
  gibsLayerFor,
  gibsLayerOnDay,
} from "./gibs";

/** What this reads off the page, at call time. */
export interface GibsViewDeps {
  readonly derivedButtons: () => HTMLButtonElement[];
  readonly fieldMore: HTMLButtonElement;
  readonly frameValidTime: (index: number) => number;
  readonly imageryTiles: HTMLButtonElement[];
  readonly levelRow: HTMLElement;
  readonly map: MaplibreMap;
  readonly page: Readonly<Pick<PageState, "activeCase" | "mapStyleReady" | "selectedModelId">>;
  readonly refreshParticleInk: () => void;
  readonly renderTcLevelGroup: () => void;
  readonly slots: { readonly fill: RasterSlot };
  readonly stationTime: () => number;
  readonly syncFillSuppressed: () => void;
  readonly syncRail: () => void;
  readonly syncUrl: () => void;
  readonly variableButtons: () => HTMLButtonElement[];
  readonly variableCode: HTMLElement;
  readonly variableTitle: HTMLElement;
  readonly view: ViewState;
}

/** The days the NASA GIBS dataset offers, ending today. */
export const GIBS_DAY_COUNT = 7;

/** The picture it opens on when the URL names none. */
export const GIBS_DEFAULT_LAYER = "noaa20";

export function createGibsView(deps: GibsViewDeps) {
  /** The picture on screen on the NASA GIBS dataset (`?gibs=`); null for
   * none. */
  function setImagery(id: string | null): void {
    if (deps.view.imagery === id) return;
    deps.view.imagery = id;
    syncGibs();
    deps.syncUrl();
  }

  let gibsImagery: GibsImagery | null = null;

  /** Whether the dataset on screen is the NASA GIBS imagery: no manifest
   * and no session, a day axis of the shell's own and a raster layer. */
  function imageryMode(): boolean {
    return !deps.page.activeCase && FORECAST_MODELS[deps.page.selectedModelId].imagery === true;
  }

  /** Whether a case's daily picture stands in for its field: the case names
   * one (`showcase-catalog.ts` `imagery`) and the view has one up. */
  function caseImageryOn(): boolean {
    return deps.page.activeCase?.imagery !== undefined && deps.view.imagery !== null;
  }

  /** Put a case's picture up in place of its field, or take it down. */
  function setCaseImagery(id: string | null): void {
    setImagery(id);
    deps.refreshParticleInk();
    syncImageryRail();
    deps.syncFillSuppressed();
    deps.syncRail();
  }

  /** A day of the imagery axis as its UTC date, `2026-10-12`. */
  function formatGibsDay(index: number): string {
    return new Date(deps.frameValidTime(index)).toISOString().slice(0, 10);
  }

  /** The rail on the imagery dataset: its two colour tiles alone in the
   * field section, nothing over them; the marks keep their own tiles. */
  function syncImageryRail(): void {
    const on = imageryMode();
    document.body.classList.toggle("is-imagery", on);
    const layer = gibsLayer(deps.view.imagery);
    // A case with a picture keeps its fields and offers the two colours
    // beside them; pressing one puts the picture in place of the field.
    if (deps.page.activeCase?.imagery !== undefined) {
      for (const tile of deps.imageryTiles) {
        tile.hidden = false;
        tile.setAttribute(
          "aria-pressed",
          String(layer !== null && layer.falseColor === (tile.dataset.imageryColour === "fire")),
        );
      }
      return;
    }
    for (const tile of deps.imageryTiles) {
      tile.hidden = !on;
      tile.setAttribute(
        "aria-pressed",
        String(on && layer !== null && layer.falseColor === (tile.dataset.imageryColour === "fire")),
      );
    }
    if (!on) return;
    for (const button of deps.variableButtons()) button.hidden = true;
    for (const button of deps.derivedButtons()) button.hidden = true;
    deps.fieldMore.hidden = true;
  }

  /** The level row on the imagery dataset: the platforms, one chip each. */
  function renderImageryLevelRow(): void {
    const layer = gibsLayer(deps.view.imagery);
    deps.levelRow.hidden = false;
    deps.levelRow.replaceChildren();
    const container = document.createElement("div");
    container.className = "level-group";
    container.dataset.slot = "fill";
    const caption = document.createElement("span");
    caption.className = "level-caption";
    caption.textContent = "SAT";
    container.append(caption);
    for (const platform of GIBS_PLATFORMS) {
      const target = gibsLayerFor(platform, layer?.falseColor ?? false);
      if (!target) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.level = "";
      button.setAttribute("aria-pressed", String(layer?.platform === platform));
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = GIBS_PLATFORM_GLYPH[platform] ?? target.code;
      const name = document.createElement("span");
      name.className = "rail-name";
      const code = document.createElement("span");
      code.textContent = target.code;
      name.append(code);
      button.append(glyph, name);
      button.addEventListener("click", () => selectImagery(target.id));
      container.append(button);
    }
    deps.levelRow.append(container);
    deps.renderTcLevelGroup();
  }

  /** The headline on the imagery dataset: the platform and the colour. */
  function applyImageryTitle(): void {
    const layer = gibsLayer(deps.view.imagery);
    if (!layer) return;
    deps.variableCode.textContent = `${FORECAST_MODELS.gibs.label} / ${layer.code}`;
    deps.variableTitle.textContent = `${layer.code} ${t(layer.falseColor ? "gibsFalseColor" : "gibsTrueColor")}`;
  }

  /** Another picture on the imagery dataset, from a colour tile or a
   * platform chip. */
  function selectImagery(id: string): void {
    setImagery(id);
    syncImageryRail();
    renderImageryLevelRow();
    applyImageryTitle();
  }

  /** Draw the picture the view names under the field — under the fill
   * layer once there is one, under the coastline before — on the
   * playhead's UTC day, and its notice on the credit line. Called on every
   * frame step; the layer does nothing unless the day changed. */
  function syncGibs(): void {
    const layer = gibsLayer(deps.view.imagery);
    if (layer) document.body.dataset.imagery = layer.id;
    else delete document.body.dataset.imagery;
    if (!deps.page.mapStyleReady || (layer === null && gibsImagery === null)) return;
    gibsImagery ??= new GibsImagery(deps.map);
    const fill = deps.slots.fill.layer.id;
    const before = deps.map.getLayer(fill)
      ? fill
      : deps.map.getLayer(FIELD_ANCHOR_LAYER)
        ? FIELD_ANCHOR_LAYER
        : undefined;
    const date = gibsDate(deps.stationTime(), Date.now());
    gibsImagery.show(layer && gibsLayerOnDay(layer, date, deps.page.activeCase?.imagery?.days), date, before);
  }

  for (const tile of deps.imageryTiles) {
    tile.addEventListener("click", () => {
      const falseColor = tile.dataset.imageryColour === "fire";
      if (deps.page.activeCase?.imagery !== undefined) {
        // Pressed again, the field comes back.
        const current = gibsLayer(deps.view.imagery);
        if (current !== null && current.falseColor === falseColor) {
          setCaseImagery(null);
          return;
        }
        const platform =
          current?.platform ?? gibsLayer(deps.page.activeCase.imagery.layer)?.platform ?? GIBS_DEFAULT_LAYER;
        const target = gibsLayerFor(platform, falseColor);
        if (target) setCaseImagery(target.id);
        return;
      }
      const platform = gibsLayer(deps.view.imagery)?.platform ?? GIBS_DEFAULT_LAYER;
      const target = gibsLayerFor(platform, falseColor);
      if (target) selectImagery(target.id);
    });
  }

  return {
    imageryMode,
    caseImageryOn,
    setCaseImagery,
    formatGibsDay,
    syncImageryRail,
    renderImageryLevelRow,
    applyImageryTitle,
    syncGibs,
  };
}
