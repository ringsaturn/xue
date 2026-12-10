import type { IControl, LngLatBoundsLike, Map as MaplibreMap } from "maplibre-gl";
import { escapes } from "../ui/escapestack";
import { onLocaleChange, t } from "../ui/i18n/i18n";
import { PlaceField, type PlaceHit, placePoint } from "./placefield";

/**
 * Place search on the map's control column: a magnifier tile that opens a
 * field (`placefield.ts`) to its left, whose suggestions fly the camera to a
 * place: a country framed whole, anything smaller at its administrative
 * center (the city's own point for a city). Once the camera arrives the
 * point is handed to `onPlace`, which pins it the way a click on the field
 * does, so the place's data opens with it. No outline is drawn: the weather
 * is what the reader came for, and the place only says where to look.
 */

/** The zoom a place opens at: a country whole, a region, a city and its
 * weather; as the locate button, never closer than a city. */
export const LEVEL_ZOOM: Record<PlaceHit["level"], number> = {
  country: 4,
  dependency: 6,
  region: 6,
  county: 7.5,
  local_admin: 8,
  locality: 8,
};

/** Where a hit takes the camera. */
export function placeCamera(hit: PlaceHit): { center: [number, number]; zoom: number } {
  return { center: placePoint(hit), zoom: LEVEL_ZOOM[hit.level] ?? 8 };
}

/** The box a country is framed by, or null to fly to its center. A box is
 * plain min and max longitude, so a country across the antimeridian (Russia,
 * Fiji) or with far territories spans most of the globe: wider than half of
 * it, the capital at the country zoom shows more. */
export function placeBounds(hit: PlaceHit): LngLatBoundsLike | null {
  if (hit.level !== "country") return null;
  const [xmin, xmax, ymin, ymax] = hit.bbox;
  if (xmax - xmin > 180 || xmax <= xmin || ymax <= ymin) return null;
  return [
    [xmin, ymin],
    [xmax, ymax],
  ];
}

const SEARCH_ICON = `<svg viewBox="0 0 29 29" width="29" height="29" aria-hidden="true">
  <circle cx="13" cy="13" r="5.5" fill="none" stroke="#333" stroke-width="1.8"/>
  <path d="M17 17l5 5" fill="none" stroke="#333" stroke-width="1.8" stroke-linecap="round"/>
</svg>`;

export interface PlaceSearchOptions {
  /** A chosen place's point, once the camera has arrived there. */
  onPlace?: (longitude: number, latitude: number) => void;
}

export class PlaceSearchControl implements IControl {
  private map: MaplibreMap | null = null;
  private container: HTMLElement | null = null;
  private button: HTMLButtonElement | null = null;
  private panel: HTMLElement | null = null;
  private field: PlaceField | null = null;
  private unlisten: (() => void) | null = null;
  private readonly surface = {
    isOpen: () => this.isOpen(),
    close: () => this.close(),
  };

  constructor(private readonly options: PlaceSearchOptions = {}) {}

  onAdd(map: MaplibreMap): HTMLElement {
    this.map = map;
    const container = document.createElement("div");
    container.className = "maplibregl-ctrl maplibregl-ctrl-group place-search";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "place-search-button";
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", "place-search-panel");
    const icon = document.createElement("span");
    icon.className = "maplibregl-ctrl-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = SEARCH_ICON;
    button.append(icon);
    button.addEventListener("click", () => (this.isOpen() ? this.close() : this.open()));

    const panel = document.createElement("div");
    panel.className = "place-search-panel";
    panel.id = "place-search-panel";
    panel.hidden = true;
    const field = new PlaceField((hit) => this.flyTo(hit));
    panel.append(field.input, field.list);
    container.append(button, panel);

    // A click on the map puts the field away; one inside it does not.
    map.on("mousedown", this.closeOnMap);
    map.on("touchstart", this.closeOnMap);

    this.container = container;
    this.button = button;
    this.panel = panel;
    this.field = field;
    this.label();
    this.unlisten = onLocaleChange(() => this.label());
    return container;
  }

  onRemove(): void {
    this.map?.off("mousedown", this.closeOnMap);
    this.map?.off("touchstart", this.closeOnMap);
    escapes.forget(this.surface);
    this.unlisten?.();
    this.unlisten = null;
    this.field?.destroy();
    this.field = null;
    this.container?.remove();
    this.map = null;
  }

  isOpen(): boolean {
    return this.panel !== null && !this.panel.hidden;
  }

  open(): void {
    if (!this.panel || !this.field || !this.button) return;
    this.panel.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    escapes.opened(this.surface);
    this.field.input.focus();
    this.field.input.select();
    this.field.load();
  }

  close(): void {
    if (!this.panel || !this.button) return;
    this.field?.dismiss();
    this.panel.hidden = true;
    this.button.setAttribute("aria-expanded", "false");
    escapes.forget(this.surface);
  }

  private readonly closeOnMap = (): void => {
    if (this.isOpen()) this.close();
  };

  private label(): void {
    const text = t("placeSearchAria");
    this.button?.setAttribute("aria-label", text);
    if (this.button) this.button.title = text;
  }

  private flyTo(hit: PlaceHit): void {
    if (!this.map) return;
    const camera = placeCamera(hit);
    const bounds = placeBounds(hit);
    // Pinned after the flight: the probe re-aims the camera when its panel
    // covers the pin, which would cut a flight still under way short.
    const [longitude, latitude] = camera.center;
    this.map.once("moveend", () => this.options.onPlace?.(longitude, latitude));
    if (bounds)
      this.map.fitBounds(bounds, { padding: 48, maxZoom: LEVEL_ZOOM.locality, duration: 900, essential: true });
    else this.map.flyTo({ ...camera, duration: 900, essential: true });
    this.close();
  }
}
