import type { IControl, LngLatBoundsLike, Map as MaplibreMap } from "maplibre-gl";
import { API_ORIGIN, PLACE_SEARCH_MODULE, PLACES_FILE } from "../site/site";
import { escapes } from "../ui/escapestack";
import { basemapLang, onLocaleChange, t } from "../ui/i18n/i18n";

/**
 * Place search on the map's control column: a magnifier tile that opens a
 * field to its left, whose suggestions fly the camera to a place: a country
 * framed whole, anything smaller at its administrative center (the city's
 * own point for a city). Once the camera arrives the point is handed to
 * `onPlace`, which pins it the way a click on the field does, so the
 * place's data opens with it. No outline is drawn: the weather is what the
 * reader came for, and the place only says where to look.
 *
 * The names come from xiangshan's place search, a WebAssembly module that
 * searches one file held in memory, built from Overture Maps divisions:
 * every country and region, every division of at least 200,000 people, and
 * their parents, with names in the page's thirteen languages, pinyin and
 * Japanese readings. Both are loaded the first time the field opens and
 * never before; a query makes no request. Both are xiangshan's, not xue's,
 * and live outside the data root: the module is imported at run time from
 * `VITE_PLACE_SEARCH_URL` else `PLACE_SEARCH_MODULE` (it is not on npm), the
 * file is read from `VITE_PLACES_URL` else `PLACES_FILE`.
 *
 * The file holds only the larger places, so each query also asks the data
 * API's `/v1/places/search`, which answers from a fuller set ranked by the
 * same rules. The module's hits show at once; when the API's arrive they
 * lead, merged by `mergeHits`. The API is optional: the search works without it, and
 * `VITE_PLACE_SEARCH_API=none` leaves it out.
 */

/** One suggestion, as the module returns it (the fields this page reads). */
export interface PlaceHit {
  id: string;
  name: string;
  level: "country" | "dependency" | "region" | "county" | "local_admin" | "locality";
  country?: string;
  center?: [number, number];
  /** `[xmin, xmax, ymin, ymax]`; a point when the place has no outline. */
  bbox: [number, number, number, number];
  /** The place and its nearest parent on each level, by level. A
   * dependency (Hong Kong, Puerto Rico) has its own level, and `country` is
   * then the country it belongs to. */
  chain: Partial<Record<PlaceHit["level"], { id: string; name: string }>>;
  /** How the name matched: 0 exact, 1 variant, 2 prefix, 3–4 fuzzy. */
  match?: number;
}

export interface PlaceSearcher {
  search(query: string, options: { lang: string; limit: number; fuzzy: boolean }): PlaceHit[];
}

const SUGGESTIONS = 8;
const DEBOUNCE_MS = 120;
/** The API is asked from two characters on, and given this long. */
const REMOTE_MIN_CHARS = 2;
const REMOTE_TIMEOUT_MS = 2500;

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

/** Where a hit takes the camera: its center, else the middle of its box. */
export function placeCamera(hit: PlaceHit): { center: [number, number]; zoom: number } {
  const [xmin, xmax, ymin, ymax] = hit.bbox;
  const center = hit.center ?? [(xmin + xmax) / 2, (ymin + ymax) / 2];
  return { center, zoom: LEVEL_ZOOM[hit.level] ?? 8 };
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

/** The service's level names that the module reports as another: it names
 * a hit's level by the division's Overture subtype. */
const LEVEL_ALIASES: Record<string, PlaceHit["level"]> = {
  macroregion: "region",
  macrocounty: "county",
  localadmin: "local_admin",
};

/** A hit from the API as this page reads it, or null when it cannot show
 * it and fly to it: a level it knows, a name and a box of four numbers.
 * The API passes the service's answer on unread, and the service writes a
 * chain flat (`region: "神奈川県"`, `region_id: "…"`) where the module
 * writes `region: {id, name}`, and a level as its subtype (`localadmin`);
 * both are read. */
export function toHit(value: unknown): PlaceHit | null {
  if (typeof value !== "object" || value === null) return null;
  const hit = value as Record<string, unknown>;
  const { id, name, bbox, chain } = hit;
  if (typeof id !== "string" || typeof name !== "string") return null;
  const level = typeof hit.level === "string" ? (LEVEL_ALIASES[hit.level] ?? hit.level) : null;
  if (level === null || !(level in LEVEL_ZOOM)) return null;
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(Number.isFinite)) return null;
  if (typeof chain !== "object" || chain === null) return null;
  const links = chain as Record<string, unknown>;
  const read: PlaceHit["chain"] = {};
  for (const key of Object.keys(LEVEL_ZOOM) as PlaceHit["level"][]) {
    const link = links[key];
    if (typeof link === "string") {
      const linkId = links[`${key}_id`];
      read[key] = { id: typeof linkId === "string" ? linkId : "", name: link };
    } else if (typeof link === "object" && link !== null) {
      const { id: linkId, name: linkName } = link as Record<string, unknown>;
      if (typeof linkName === "string") read[key] = { id: typeof linkId === "string" ? linkId : "", name: linkName };
    }
  }
  const center = hit.center;
  return {
    id,
    name,
    level: level as PlaceHit["level"],
    country: typeof hit.country === "string" ? hit.country : undefined,
    center:
      Array.isArray(center) && center.length === 2 && center.every(Number.isFinite)
        ? [center[0], center[1]]
        : undefined,
    bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
    chain: read,
    match: typeof hit.match === "number" ? hit.match : undefined,
  };
}

/** The module's hits and the API's as one list, each place once and at
 * most `limit`: the API's in its order, then the module's it left out. The
 * two rank with the same rules, the API over every place, so its order is
 * the one to keep; `match` is not an order of its own (a Chinese or
 * Japanese name matched without its suffix ranks with an exact one). */
export function mergeHits(local: readonly PlaceHit[], remote: readonly unknown[], limit: number): PlaceHit[] {
  const seen = new Set<string>();
  const merged: PlaceHit[] = [];
  const checked = remote.map(toHit).filter((hit): hit is PlaceHit => hit !== null);
  for (const hit of [...checked, ...local]) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    merged.push(hit);
  }
  return merged.slice(0, limit);
}

/** The line under a suggestion's name: its two nearest parents from the
 * region up, the place's own name left out ("神奈川県 · 日本", a Hong Kong
 * district's "香港 · 中国"). */
export function placeContext(hit: PlaceHit): string {
  const parts: string[] = [];
  for (const level of ["local_admin", "county", "region", "dependency", "country"] as const) {
    const item = hit.chain[level];
    if (item && item.id !== hit.id && !parts.includes(item.name)) parts.push(item.name);
  }
  // A county and a city of one name (Tokyo's wards, Paris) read once.
  return parts.slice(-2).join(" · ");
}

type PlaceSearchModule = typeof import("../vendor/xiangshan-search/xiangshan_search_wasm");

/** The module's release directory, ending with `/`. */
function moduleBase(): string {
  const base = import.meta.env.VITE_PLACE_SEARCH_URL || PLACE_SEARCH_MODULE;
  return base.endsWith("/") ? base : `${base}/`;
}

function placesUrl(): string {
  return import.meta.env.VITE_PLACES_URL || PLACES_FILE;
}

/** The API's search route, or null when it is turned off. */
function placesApiUrl(): string | null {
  const url = import.meta.env.VITE_PLACE_SEARCH_API || `${API_ORIGIN}/v1/places/search`;
  return url === "none" ? null : url;
}

let searcher: Promise<PlaceSearcher | null> | null = null;

function loadSearcher(): Promise<PlaceSearcher | null> {
  searcher ??= (async () => {
    try {
      const base = new URL(moduleBase(), location.href).href;
      const [module, response] = await Promise.all([
        import(/* @vite-ignore */ `${base}xiangshan_search_wasm.js`) as Promise<PlaceSearchModule>,
        fetch(placesUrl()),
      ]);
      if (!response.ok) throw new Error(`places file: HTTP ${response.status}`);
      await module.default({ module_or_path: `${base}xiangshan_search_wasm_bg.wasm` });
      return new module.LiteSearch(new Uint8Array(await response.arrayBuffer())) as PlaceSearcher;
    } catch (error) {
      console.warn("place search unavailable", error);
      searcher = null; // a later opening tries again
      return null;
    }
  })();
  return searcher;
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
  private input: HTMLInputElement | null = null;
  private list: HTMLElement | null = null;
  private hits: PlaceHit[] = [];
  private active = -1;
  private timer = 0;
  private remote: AbortController | null = null;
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
    const input = document.createElement("input");
    input.type = "search";
    input.className = "place-search-input";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", "place-search-list");
    input.setAttribute("aria-expanded", "false");
    const list = document.createElement("ul");
    list.className = "place-search-list";
    list.id = "place-search-list";
    list.setAttribute("role", "listbox");
    panel.append(input, list);
    container.append(button, panel);

    input.addEventListener("input", () => this.schedule());
    input.addEventListener("keydown", (event) => this.key(event));
    // A click on the map puts the field away; one inside it does not.
    map.on("mousedown", this.closeOnMap);
    map.on("touchstart", this.closeOnMap);

    this.container = container;
    this.button = button;
    this.panel = panel;
    this.input = input;
    this.list = list;
    this.label();
    this.unlisten = onLocaleChange(() => {
      this.label();
      if (this.isOpen()) void this.run(); // names follow the language
    });
    return container;
  }

  onRemove(): void {
    this.map?.off("mousedown", this.closeOnMap);
    this.map?.off("touchstart", this.closeOnMap);
    escapes.forget(this.surface);
    this.unlisten?.();
    this.unlisten = null;
    window.clearTimeout(this.timer);
    this.container?.remove();
    this.map = null;
  }

  isOpen(): boolean {
    return this.panel !== null && !this.panel.hidden;
  }

  open(): void {
    if (!this.panel || !this.input || !this.button) return;
    this.panel.hidden = false;
    this.button.setAttribute("aria-expanded", "true");
    escapes.opened(this.surface);
    this.input.focus();
    this.input.select();
    void loadSearcher().then((found) => {
      if (this.input?.value.trim()) void this.run();
      else if (!found && !placesApiUrl()) this.status("placeSearchFailed");
    });
  }

  close(): void {
    if (!this.panel || !this.button) return;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.remote?.abort();
    this.remote = null;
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
    this.input?.setAttribute("aria-label", text);
    if (this.input) this.input.placeholder = t("placeSearchPlaceholder");
  }

  private schedule(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      void this.run();
    }, DEBOUNCE_MS);
  }

  private async run(): Promise<void> {
    const query = this.input?.value.trim() ?? "";
    this.remote?.abort();
    this.remote = null;
    if (!query) {
      this.show([]);
      return;
    }
    const remote = this.ask(query);
    const found = await loadSearcher();
    // The field may have moved on while the module loaded.
    if (this.query() !== query) return;
    let local: PlaceHit[] = [];
    try {
      local = found?.search(query, { lang: basemapLang, limit: SUGGESTIONS, fuzzy: true }) ?? [];
    } catch (error) {
      console.warn("place search failed", error);
    }
    // The module's hits at once; an empty list until the API answers.
    this.show(local);
    const merged = mergeHits(local, await remote, SUGGESTIONS);
    if (this.query() !== query) return;
    if (merged.length > 0) this.show(merged, this.hits[this.active]?.id);
    else this.status(found || placesApiUrl() ? "placeSearchEmpty" : "placeSearchFailed");
  }

  private query(): string {
    return this.input?.value.trim() ?? "";
  }

  /** The API's hits for `query`, unchecked; none when it is off, the query
   * is short, or it fails, is slow or is superseded. */
  private async ask(query: string): Promise<unknown[]> {
    const base = placesApiUrl();
    if (!base || [...query].length < REMOTE_MIN_CHARS) return [];
    const controller = new AbortController();
    this.remote = controller;
    const timer = window.setTimeout(() => controller.abort(), REMOTE_TIMEOUT_MS);
    try {
      const url = new URL(base, location.href);
      url.searchParams.set("q", query);
      url.searchParams.set("lang", basemapLang);
      url.searchParams.set("limit", String(SUGGESTIONS));
      url.searchParams.set("fuzzy", "1");
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) return [];
      const body: unknown = await response.json();
      const hits = (body as { hits?: unknown } | null)?.hits;
      return Array.isArray(hits) ? hits : [];
    } catch {
      return [];
    } finally {
      window.clearTimeout(timer);
      if (this.remote === controller) this.remote = null;
    }
  }

  private status(key: "placeSearchEmpty" | "placeSearchFailed"): void {
    this.show([]);
    if (!this.list) return;
    const row = document.createElement("li");
    row.className = "place-search-status";
    row.textContent = t(key);
    this.list.append(row);
  }

  /** List `hits`, the one whose id is `keep` still highlighted when it is
   * among them (the API's hits arrive while the reader may be choosing). */
  private show(hits: PlaceHit[], keep?: string): void {
    if (!this.list || !this.input) return;
    this.hits = hits;
    const kept = keep === undefined ? -1 : hits.findIndex((hit) => hit.id === keep);
    this.active = kept >= 0 ? kept : hits.length > 0 ? 0 : -1;
    this.list.replaceChildren(
      ...hits.map((hit, index) => {
        const row = document.createElement("li");
        row.id = `place-search-option-${index}`;
        row.className = "place-search-option";
        row.setAttribute("role", "option");
        const name = document.createElement("span");
        name.className = "place-search-name";
        name.textContent = hit.name;
        const context = document.createElement("span");
        context.className = "place-search-context";
        context.textContent = placeContext(hit);
        row.append(name, context);
        // mousedown, not click: the field keeps focus until the camera moves.
        row.addEventListener("mousedown", (event) => {
          event.preventDefault();
          this.choose(index);
        });
        return row;
      }),
    );
    this.input.setAttribute("aria-expanded", String(hits.length > 0));
    this.highlight();
  }

  private highlight(): void {
    this.list?.querySelectorAll<HTMLElement>(".place-search-option").forEach((row, index) => {
      row.setAttribute("aria-selected", String(index === this.active));
    });
    if (this.active >= 0) this.input?.setAttribute("aria-activedescendant", `place-search-option-${this.active}`);
    else this.input?.removeAttribute("aria-activedescendant");
  }

  private key(event: KeyboardEvent): void {
    if (event.isComposing) return; // an IME is still choosing characters
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (this.hits.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      this.active = (this.active + step + this.hits.length) % this.hits.length;
      this.highlight();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (this.timer) {
        // Typed within the debounce: the list on screen answers an older
        // query, so search the field as it reads and take the first hit.
        window.clearTimeout(this.timer);
        this.timer = 0;
        const query = this.input?.value;
        void this.run().then(() => {
          if (this.input?.value === query && this.hits.length > 0) this.choose(0);
        });
      } else if (this.active >= 0) this.choose(this.active);
    }
  }

  private choose(index: number): void {
    const hit = this.hits[index];
    if (!hit || !this.map) return;
    if (this.input) this.input.value = hit.name;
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
