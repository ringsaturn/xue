import type { IControl, Map as MaplibreMap } from "maplibre-gl";
import { globeProjection, isGlobeProjection } from "../render/projection";
import { escapes } from "../ui/escapestack";
import { type MessageKey, onLocaleChange, t } from "../ui/i18n/i18n";

/**
 * The view tile under the zoom tile: the globe, the 3D relief and the
 * relief's contour lines as switches, then a way back to north and a way
 * back to a flat camera, then the ruler and the area tool (`measure.ts`).
 * The two ways back are there only while the camera has turned or tilted,
 * so the column is as short as the view lets it be; the north button's
 * needle turns with the map so it says which way north is before it is
 * pressed.
 *
 * One MapLibre control group for all of them, styled like the zoom tile: the
 * library's own globe and terrain controls are a group each, and the column
 * then reads as a stack of unrelated tiles.
 *
 * On a phone the column is short of room for the variable rail under it, so
 * the tile keeps the globe there, and the two ways back while they are
 * offered: the switches and tools sit in a drawer that the tile's last
 * button opens to the left, as a row, and a touch on the map or Escape
 * closes. The ways back are the tile's own children, after the drawer; the
 * stylesheet orders the column, and decides where the drawer shows: on a
 * wide screen it is part of the column and the button is not there.
 */

/** Below these the camera counts as facing north and as flat. */
const BEARING_EPSILON = 0.5;
const PITCH_EPSILON = 0.5;

export interface ViewControlOptions {
  /** The raster-dem source the relief is built from. */
  terrainSource: string;
  /** The exaggeration the relief is switched on at, read when it is. */
  exaggeration: () => number;
  /** The column's height changed (a reset button came or went). */
  onResize?: () => void;
  /** One of the drag tools was pressed (`main.ts` arms it, or clears what it
   * selected). */
  onVolumeTool?: (kind: "box" | "section") => void;
  /** The contour-lines switch was pressed; `setContours` reports the state. */
  onContours?: () => void;
  /** The ruler or the area tool was pressed (`main.ts` arms it or puts it
   * away); `setMeasure` reports which is armed. */
  onMeasure?: (kind: "distance" | "area") => void;
  /** The globe switch set a projection, the globe or the plane: the page
   * holds the zoom floor to it (`syncMinZoom`). */
  onProjection?: (globe: boolean) => void;
}

/** What the drag tools show: whether each is offered (the box over a volume,
 * the section over a volume or a run with a column store), and whether it is
 * armed or holds a selection. */
export interface VolumeToolState {
  boxAvailable: boolean;
  sectionAvailable: boolean;
  box: boolean;
  section: boolean;
}

const BOX_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <rect x="7.5" y="8.5" width="14" height="12" fill="none" stroke="#333" stroke-width="1.6" stroke-dasharray="2.6 2"/>
  <path d="M12 17.5v-5M14.5 17.5v-7M17 17.5v-4" fill="none" stroke="#333" stroke-width="1.4" stroke-linecap="round"/>
</svg>`;

const SECTION_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <path d="M7 20.5 22 9.5" fill="none" stroke="#333" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M10.5 18v-6.5M14.5 15v-7M18.5 12V6.5" fill="none" stroke="#333" stroke-width="1.3" stroke-linecap="round"/>
</svg>`;

const CONTOURS_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <path d="M6.5 21.5c3-6 6.5-9 10-9.5s6 2 7 5.5" fill="none" stroke="#333" stroke-width="1.3" stroke-linecap="round"/>
  <path d="M9.5 20.5c2-4 4.5-6.5 7.5-7s4.5 1.5 5.5 4.5" fill="none" stroke="#333" stroke-width="1.3" stroke-linecap="round"/>
  <path d="M12.5 19.5c1.2-2 2.8-3.5 4.5-3.8s3 .9 3.8 2.8" fill="none" stroke="#333" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

const DISTANCE_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <path d="M6 18.5 18.5 6 23 10.5 10.5 23z" fill="none" stroke="#333" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M10 14.5l2 2M13 11.5l1.4 1.4M16 8.5l2 2M11.5 13l1.4 1.4M14.5 10l1.4 1.4" fill="none" stroke="#333" stroke-width="1.2" stroke-linecap="round"/>
</svg>`;

const AREA_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <path d="M8 19.5 10 8.5l11 3-1.5 9.5z" fill="#333" fill-opacity="0.14" stroke="#333" stroke-width="1.5" stroke-linejoin="round" stroke-dasharray="2.6 1.8"/>
  <circle cx="8" cy="19.5" r="1.6" fill="#333"/><circle cx="10" cy="8.5" r="1.6" fill="#333"/>
  <circle cx="21" cy="11.5" r="1.6" fill="#333"/><circle cx="19.5" cy="21" r="1.6" fill="#333"/>
</svg>`;

const MORE_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <circle cx="8.5" cy="14.5" r="1.8" fill="#333"/><circle cx="14.5" cy="14.5" r="1.8" fill="#333"/><circle cx="20.5" cy="14.5" r="1.8" fill="#333"/>
</svg>`;

const PITCH_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <path d="M7 19.5h15" fill="none" stroke="#333" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M8.5 15.5 20.5 9.5" fill="none" stroke="#333" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="2 2.2"/>
  <path d="M12 19.5a5.5 5.5 0 0 0-.9-3.1" fill="none" stroke="#333" stroke-width="1.3" stroke-linecap="round"/>
</svg>`;

export class ViewControl implements IControl {
  private map: MaplibreMap | null = null;
  private container: HTMLElement | null = null;
  private globe: HTMLButtonElement | null = null;
  private terrain: HTMLButtonElement | null = null;
  private contours: HTMLButtonElement | null = null;
  private north: HTMLButtonElement | null = null;
  private needle: HTMLElement | null = null;
  private flat: HTMLButtonElement | null = null;
  private box: HTMLButtonElement | null = null;
  private section: HTMLButtonElement | null = null;
  private distance: HTMLButtonElement | null = null;
  private area: HTMLButtonElement | null = null;
  private more: HTMLButtonElement | null = null;
  private readonly drawerSurface = {
    isOpen: () => this.container?.classList.contains("expanded") ?? false,
    close: () => this.fold(),
  };
  /** Locale listeners cannot be removed; one is enough for the page. */
  private listening = false;

  constructor(private readonly options: ViewControlOptions) {}

  onAdd(map: MaplibreMap): HTMLElement {
    this.map = map;
    const tile = document.createElement("div");
    tile.className = "maplibregl-ctrl maplibregl-ctrl-group view-control";
    this.globe = this.button(tile, "maplibregl-ctrl-globe", "viewGlobeAria", () => {
      const globe = !isGlobeProjection(map);
      map.setProjection(globe ? globeProjection(map.getTerrain() !== null) : { type: "mercator" });
      this.options.onProjection?.(globe);
    });
    // The switches and tools: the drawer a phone folds away.
    const drawer = document.createElement("div");
    drawer.className = "view-control-drawer";
    drawer.id = "view-control-drawer";
    tile.append(drawer);
    this.terrain = this.button(drawer, "maplibregl-ctrl-terrain", "viewTerrainAria", () => {
      if (map.getTerrain()) map.setTerrain(null);
      else map.setTerrain({ source: this.options.terrainSource, exaggeration: this.options.exaggeration() });
    });
    this.contours = this.button(drawer, "view-control-contours", "viewContoursAria", () => this.options.onContours?.());
    this.contours.querySelector(".maplibregl-ctrl-icon")!.innerHTML = CONTOURS_ICON;
    this.north = this.button(tile, "maplibregl-ctrl-compass", "viewResetNorthAria", () => {
      map.easeTo({ bearing: 0 });
    });
    this.needle = this.north.querySelector<HTMLElement>(".maplibregl-ctrl-icon");
    this.flat = this.button(tile, "view-control-flat", "viewResetPitchAria", () => {
      map.easeTo({ pitch: 0 });
    });
    this.flat.querySelector(".maplibregl-ctrl-icon")!.innerHTML = PITCH_ICON;
    this.box = this.button(drawer, "view-control-box", "viewBoxAria", () => this.options.onVolumeTool?.("box"));
    this.box.querySelector(".maplibregl-ctrl-icon")!.innerHTML = BOX_ICON;
    this.section = this.button(drawer, "view-control-section", "viewSectionAria", () =>
      this.options.onVolumeTool?.("section"),
    );
    this.section.querySelector(".maplibregl-ctrl-icon")!.innerHTML = SECTION_ICON;
    this.distance = this.button(drawer, "view-control-distance", "viewDistanceAria", () =>
      this.options.onMeasure?.("distance"),
    );
    this.distance.querySelector(".maplibregl-ctrl-icon")!.innerHTML = DISTANCE_ICON;
    this.area = this.button(drawer, "view-control-area", "viewAreaAria", () => this.options.onMeasure?.("area"));
    this.area.querySelector(".maplibregl-ctrl-icon")!.innerHTML = AREA_ICON;
    this.more = this.button(tile, "view-control-more", "viewMoreAria", () =>
      tile.classList.contains("expanded") ? this.fold() : this.unfold(),
    );
    this.more.querySelector(".maplibregl-ctrl-icon")!.innerHTML = MORE_ICON;
    this.more.setAttribute("aria-controls", drawer.id);
    this.more.setAttribute("aria-expanded", "false");
    this.setMeasure(null);
    this.box.hidden = true;
    this.section.hidden = true;
    this.container = tile;
    map.on("mousedown", this.foldOnMap);
    map.on("touchstart", this.foldOnMap);
    map.on("projectiontransition", this.sync);
    map.on("terrain", this.sync);
    map.on("rotate", this.sync);
    map.on("pitch", this.sync);
    map.on("styledata", this.sync);
    if (!this.listening) {
      onLocaleChange(this.label);
      this.listening = true;
    }
    this.label();
    this.sync();
    return tile;
  }

  onRemove(): void {
    const map = this.map;
    if (map) {
      map.off("projectiontransition", this.sync);
      map.off("terrain", this.sync);
      map.off("rotate", this.sync);
      map.off("pitch", this.sync);
      map.off("styledata", this.sync);
      map.off("mousedown", this.foldOnMap);
      map.off("touchstart", this.foldOnMap);
    }
    escapes.forget(this.drawerSurface);
    this.container?.remove();
    this.map = null;
  }

  private button(container: HTMLElement, className: string, label: MessageKey, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.label = label;
    const icon = document.createElement("span");
    icon.className = "maplibregl-ctrl-icon";
    icon.setAttribute("aria-hidden", "true");
    button.append(icon);
    button.addEventListener("click", onClick);
    container.append(button);
    return button;
  }

  private readonly label = (): void => {
    for (const button of [
      this.globe,
      this.terrain,
      this.contours,
      this.north,
      this.flat,
      this.box,
      this.section,
      this.distance,
      this.area,
      this.more,
    ]) {
      if (!button) continue;
      const text = t(button.dataset.label as MessageKey);
      button.title = text;
      button.setAttribute("aria-label", text);
    }
  };

  private unfold(): void {
    this.container?.classList.add("expanded");
    this.more?.setAttribute("aria-expanded", "true");
    escapes.opened(this.drawerSurface);
  }

  private fold(): void {
    this.container?.classList.remove("expanded");
    this.more?.setAttribute("aria-expanded", "false");
    escapes.forget(this.drawerSurface);
  }

  private readonly foldOnMap = (): void => {
    if (this.drawerSurface.isOpen()) this.fold();
  };

  /** Mark the drawer's button while something in the drawer is on, so a
   * folded drawer still says so. */
  private markMore(): void {
    const on = [this.terrain, this.contours, this.box, this.section, this.distance, this.area].some(
      (button) => button?.getAttribute("aria-pressed") === "true",
    );
    if (this.more) this.more.dataset.on = String(on);
  }

  /** Show whether the contour lines are drawn. */
  setContours(on: boolean): void {
    this.contours?.setAttribute("aria-pressed", String(on));
    this.markMore();
  }

  /** Show which measuring tool is armed, if any. */
  setMeasure(kind: "distance" | "area" | null): void {
    this.distance?.setAttribute("aria-pressed", String(kind === "distance"));
    this.area?.setAttribute("aria-pressed", String(kind === "area"));
    this.markMore();
  }

  /** Offer the drag tools, or not, and show which is armed or active. */
  setVolumeTools(state: VolumeToolState): void {
    if (!this.box || !this.section) return;
    this.box.setAttribute("aria-pressed", String(state.box));
    this.section.setAttribute("aria-pressed", String(state.section));
    this.markMore();
    if (this.box.hidden === state.boxAvailable || this.section.hidden === state.sectionAvailable) {
      this.box.hidden = !state.boxAvailable;
      this.section.hidden = !state.sectionAvailable;
      this.options.onResize?.();
    }
  }

  private readonly sync = (): void => {
    const map = this.map;
    if (!map || !this.globe || !this.terrain || !this.north || !this.flat) return;
    // On reads in the rail's language (an inked tile, the stylesheet's), not
    // in MapLibre's blue "enabled" icons.
    this.globe.setAttribute("aria-pressed", String(isGlobeProjection(map)));
    this.terrain.setAttribute("aria-pressed", String(map.getTerrain() !== null));
    this.markMore();
    const bearing = map.getBearing();
    if (this.needle) this.needle.style.transform = `rotate(${-bearing}deg)`;
    const turned = Math.abs(bearing) > BEARING_EPSILON;
    const tilted = map.getPitch() > PITCH_EPSILON;
    if (this.north.hidden === turned || this.flat.hidden === tilted) {
      this.north.hidden = !turned;
      this.flat.hidden = !tilted;
      this.options.onResize?.();
    }
  };
}
