// The variable rail down the right edge: its field tiles (the shell's own,
// a generic one for a field this build has never heard of), which of them
// the run ships and which is on screen, the pressed states of the overlay
// and mark tiles, the density the tiles take to fit, and the fade at a
// clipped end. A projection of the view; presses go back to `main.ts`.
import { type DerivedId } from "../derive/derived";
import { type MessageKey, t } from "../ui/i18n/i18n";
import { FAMILIES, familyMembers, familyOf, type IsobaricFamily, levelLabel, UNTILED_BUNDLE_IDS } from "../data/levels";
import { type ForecastBundleId, type ForecastManifest, hasBundle, modelRailCore } from "../data/manifest";
import { PRESSURE_BUNDLE_IDS } from "../data/pressure";
import { genericRailGlyph, genericRailTileIds } from "./railtiles";
import { statisticBase } from "../data/variables";
import { type ViewComposition, type ViewState } from "./viewstate";
import type { DerivedFireId } from "./urlstate";
import type { PageState } from "./pagestate";
import type { FieldSheetRow } from "./fieldsheet";

/** What this reads off the page, at call time. */
export interface RailDeps {
  readonly activateComposition: (
    next: ViewComposition,
    options?: { fire?: DerivedFireId | null; setup?: boolean; thickness?: boolean },
  ) => Promise<void>;
  readonly airportTile: HTMLButtonElement;
  readonly alertsTile: HTMLButtonElement;
  readonly aqTile: HTMLButtonElement;
  readonly caseImageryOn: () => boolean;
  readonly derivedButtons: () => HTMLButtonElement[];
  readonly fieldMore: HTMLButtonElement;
  readonly fieldSection: HTMLElement | null;
  readonly closeFieldSheet: () => void;
  readonly fieldSheetRows: (run: ForecastManifest) => FieldSheetRow[];
  readonly fieldTiles: () => HTMLButtonElement[];
  readonly fireField: () => DerivedFireId | null;
  readonly fireTile: HTMLButtonElement;
  readonly fireTileShown: (run: ForecastManifest, id: DerivedFireId) => boolean;
  readonly imageryMode: () => boolean;
  readonly isFireDerivedId: (id: DerivedId) => id is DerivedFireId;
  readonly page: Readonly<Pick<PageState, "selectedModelId" | "switching">>;
  readonly particlesToggle: HTMLButtonElement;
  readonly radarTile: HTMLButtonElement;
  readonly renderFieldSheet: (rows: FieldSheetRow[]) => void;
  readonly setupOn: () => boolean;
  readonly setupPublished: (run: ForecastManifest | null) => boolean;
  readonly setupTile: HTMLButtonElement;
  readonly soundingTile: HTMLButtonElement;
  readonly syncVolumeTile: () => void;
  readonly synopTile: HTMLButtonElement;
  readonly variableButtons: () => HTMLButtonElement[];
  readonly variableButtonsDisabled: boolean;
  readonly variableRail: HTMLElement | null;
  readonly view: ViewState;
}

/** A tile's height and the gap under it at the rail's full size, and the
 * rule between two sections with its margins: what the rail would need for
 * its visible tiles, against the box it has. */
export const RAIL_TILE_PITCH = 44 + 6;

export const RAIL_RULE_PITCH = 1 + 2 + 6;

export function createRail(deps: RailDeps) {
  /** Whether one of the shell's own rail tiles stands for a bundle: a tile
   * of its own, its family's, or the pressure family's for a surface it
   * charts. A registered family the shell writes no tile for (specific
   * humidity, which no source publishes) reads as unknown here, so a run
   * that does ship it still gets a way onto the screen. */
  function railTileStandsFor(id: string): boolean {
    if (UNTILED_BUNDLE_IDS.includes(id)) return true;
    // A statistic is behind its field's tile, reached on the level row.
    const base = statisticBase(id);
    if (base !== null) return railTileStandsFor(base);
    const family = familyOf(id as ForecastBundleId);
    return deps
      .variableButtons()
      .some(
        (button) =>
          !("unknown" in button.dataset) &&
          (button.dataset.variable === id ||
            (family !== null && button.dataset.family === family) ||
            (button.dataset.group === "pressure" && (PRESSURE_BUNDLE_IDS as readonly string[]).includes(id))),
      );
  }

  /** A generic tile's icon — stacked layers, since the shell knows nothing
   * of the quantity — drawn the way the written tiles' icons are. */
  function unknownRailIcon(): SVGSVGElement {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "rail-icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.7");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M12 4l8.5 4.5L12 13 3.5 8.5z M3.5 12.5L12 17l8.5-4.5 M3.5 16.5L12 21l8.5-4.5");
    svg.append(path);
    return svg;
  }

  /** A generic tile for a field on screen that this build has no tile
   * written for: the stacked-layers icon, lettered with the id's initial. */
  function unknownRailTile(id: ForecastBundleId): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.variable = id;
    button.dataset.unknown = "";
    button.disabled = deps.variableButtonsDisabled || deps.page.switching;
    button.setAttribute("aria-pressed", "false");
    // The id is all the tooltip can say before the bundle is open.
    button.dataset.tip = id;
    button.append(unknownRailIcon());
    const glyph = document.createElement("b");
    glyph.className = "rail-glyph";
    glyph.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "rail-name";
    const code = document.createElement("span");
    code.textContent = id.toUpperCase();
    const gloss = document.createElement("small");
    gloss.textContent = t("varUnknownLayer");
    name.append(code, " ", gloss);
    button.append(glyph, name);
    button.addEventListener("click", () => {
      void deps.activateComposition({ fill: id, lines: deps.view.lines });
    });
    return button;
  }

  /** Whether a written field tile has anything to show on a run: the family's
   * published members for a family tile, the bundle itself otherwise. */
  function fieldTileShipped(button: HTMLButtonElement, run: ForecastManifest): boolean {
    const id = button.dataset.variable!;
    const family = button.dataset.family as IsobaricFamily | undefined;
    if (family === undefined) return hasBundle(run, id);
    return familyMembers(family, (member) => hasBundle(run, member)).some((member) => hasBundle(run, member));
  }

  /** Whether a written field tile stands for the field on screen: its
   * family's member, or the bundle itself. */
  function fieldTileCurrent(button: HTMLButtonElement): boolean {
    const field = deps.view.field;
    // The setup's tile is the pressed one while the setup stands for the rate.
    if (field === null || deps.fireField() !== null || deps.setupOn()) return false;
    // A statistic of a field is that field's tile's, so the tile stays
    // pressed while the level row switches between them.
    const fill = statisticBase(field) ?? field;
    const family = button.dataset.family as IsobaricFamily | undefined;
    return family === undefined ? button.dataset.variable === fill : familyOf(fill) === family;
  }

  /** A family tile's gloss follows the member on screen: TEMP reads 2M on
   * the surface and 850 on the 850 hPa member, ICE reads COVER or THICK.
   * The gloss is the localized word (the markup's, restored here) while the
   * family is not on screen or its surface member is, and the member's
   * instrument code otherwise — English in every locale, as the level row
   * is. The sheet's rows read it off the tile. */
  function syncFamilyGloss(button: HTMLButtonElement, current: boolean): void {
    const family = button.dataset.family as IsobaricFamily | undefined;
    const gloss = button.querySelector<HTMLElement>(".rail-name > small");
    if (family === undefined || !gloss) return;
    const fill = deps.view.field === null ? null : (statisticBase(deps.view.field) ?? deps.view.field);
    const info = FAMILIES[family];
    const followed = current && fill !== null && fill !== info.surface ? levelLabel(fill) : null;
    const key = gloss.dataset.i18n as MessageKey | undefined;
    gloss.textContent = followed ?? (key ? t(key) : gloss.textContent);
  }

  /** The rail's field section for the run and the field on screen: a core
   * tile (`FORECAST_MODELS[].railCore`) shows whenever the run ships it, any
   * other written tile only while its field is on screen, a field this build
   * has no tile for gets a generic one if it is core or on screen, and MORE shows when the
   * sheet reaches a field the core tiles do not. The sheet's rows are
   * rebuilt with it. */
  function syncFieldTiles(run: ForecastManifest): void {
    if (!deps.fieldSection) return;
    const core = modelRailCore(deps.page.selectedModelId);
    for (const button of deps.fieldTiles()) {
      const isCore = core.includes(button.dataset.variable!);
      if (isCore) button.dataset.core = "";
      else delete button.dataset.core;
      const current = fieldTileCurrent(button);
      button.hidden = !fieldTileShipped(button, run) || !(isCore || current);
      syncFamilyGloss(button, current);
    }
    const generic = genericRailTileIds(
      core,
      (id) => hasBundle(run, id as ForecastBundleId),
      deps.view.field,
      railTileStandsFor,
    );
    for (const stale of deps.fieldSection.querySelectorAll<HTMLButtonElement>("button[data-unknown]")) {
      if (!generic.includes(stale.dataset.variable!)) stale.remove();
    }
    for (const id of generic) {
      const tile =
        deps.fieldSection.querySelector<HTMLButtonElement>(`button[data-unknown][data-variable="${id}"]`) ??
        deps.fieldSection.appendChild(unknownRailTile(id as ForecastBundleId));
      tile.querySelector(".rail-glyph")!.textContent = genericRailGlyph(id, generic);
    }
    for (const button of deps.derivedButtons()) {
      const id = button.dataset.derived as DerivedId;
      if (deps.isFireDerivedId(id)) button.hidden = deps.imageryMode() || !deps.fireTileShown(run, id);
    }
    deps.setupTile.hidden = deps.imageryMode() || !deps.setupPublished(run);
    const rows = deps.fieldSheetRows(run);
    deps.fieldMore.hidden = rows.every((row) => row.core);
    if (deps.fieldMore.hidden) deps.closeFieldSheet();
    deps.renderFieldSheet(rows);
    syncRailDensity();
  }

  /** A rail section with nothing to show is hidden whole, and the rule
   * between sections goes with it. */
  function syncRailSections(): void {
    if (!deps.variableRail) return;
    for (const section of deps.variableRail.querySelectorAll<HTMLElement>(".rail-section")) {
      section.hidden = ![...section.querySelectorAll<HTMLButtonElement>("button")].some((button) => !button.hidden);
    }
  }

  /** Whether the rail's visible tiles fit its box at full size; past that
   * the stylesheet's dense variant takes over (see `.variable-rail`).
   * Measured from the count rather than the rendered height, so the dense
   * tiles fitting never argues the rail back out of dense. Nothing about
   * which tiles show changes — only their height and icon. */
  function syncRailDensity(): void {
    if (!deps.variableRail) return;
    syncRailSections();
    const sections = [...deps.variableRail.querySelectorAll<HTMLElement>(".rail-section")].filter(
      (section) => !section.hidden,
    );
    const visible = sections.reduce(
      (count, section) =>
        count + [...section.querySelectorAll<HTMLButtonElement>("button")].filter((button) => !button.hidden).length,
      0,
    );
    const needed = visible * RAIL_TILE_PITCH + Math.max(0, sections.length - 1) * RAIL_RULE_PITCH;
    const box = deps.variableRail.clientHeight - 8;
    if (box > 0 && needed > box) deps.variableRail.dataset.dense = "";
    else delete deps.variableRail.dataset.dense;
    syncRailFade();
  }

  /** Every pressed state on the rail, from the view: a field tile for the
   * field on screen (its family's, for a family tile), the pressure switch
   * while lines are drawn, the particles, the setup's derived layers,
   * and the two station products where their tiles show. The one exception
   * is the storm tile, pressed while tracks are drawn, which `applyTcView`
   * sets from what actually loaded. */
  function syncRail(): void {
    // A fire field or a case's picture stands in for the field: its own tile
    // is the pressed one.
    // A statistic of a field presses that field's tile.
    const field = deps.fireField() === null && !deps.caseImageryOn() && !deps.setupOn() ? deps.view.field : null;
    const fill = field === null ? null : (statisticBase(field) ?? field);
    const fillFamily = fill === null ? null : familyOf(fill);
    for (const button of deps.variableButtons()) {
      const family = button.dataset.family as IsobaricFamily | undefined;
      const pressed =
        button.dataset.group === "pressure"
          ? deps.view.lines !== null
          : family !== undefined
            ? fillFamily === family
            : button.dataset.variable === fill;
      button.setAttribute("aria-pressed", String(pressed));
      // A rail taller than its box scrolls, and the tile on screen belongs in
      // view — clear of the fade, which is what the rail's scroll padding is.
      if (pressed && !button.hidden) button.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    deps.setupTile.setAttribute("aria-pressed", String(deps.setupOn() && !deps.caseImageryOn()));
    deps.particlesToggle.setAttribute("aria-pressed", String(deps.view.particles));
    deps.syncVolumeTile();
    for (const button of deps.derivedButtons()) {
      button.setAttribute("aria-pressed", String(deps.view.derived[button.dataset.derived as DerivedId]));
    }
    deps.soundingTile.setAttribute(
      "aria-pressed",
      String(!deps.soundingTile.hidden && deps.view.marks.stations.soundings),
    );
    deps.airportTile.setAttribute(
      "aria-pressed",
      String(!deps.airportTile.hidden && deps.view.marks.stations.airports),
    );
    deps.synopTile.setAttribute("aria-pressed", String(!deps.synopTile.hidden && deps.view.marks.stations.synop));
    deps.fireTile.setAttribute("aria-pressed", String(!deps.fireTile.hidden && deps.view.marks.stations.fire));
    deps.aqTile.setAttribute("aria-pressed", String(!deps.aqTile.hidden && deps.view.marks.stations.aq));
    deps.alertsTile.setAttribute("aria-pressed", String(!deps.alertsTile.hidden && deps.view.marks.stations.alerts));
    deps.radarTile.setAttribute("aria-pressed", String(!deps.radarTile.hidden && deps.view.marks.radar.on));
  }

  /** How far the rail is clipped at each end, as the two lengths the
   * stylesheet's mask fades over, the way `syncLevelRowFade` does for the
   * level row; a column that fits its box is not marked clipped at all, so
   * the mask (which costs the tiles their backdrop blur) is only ever on a
   * rail that scrolls. */
  function syncRailFade(): void {
    if (!deps.variableRail) return;
    const clipped = deps.variableRail.scrollHeight - deps.variableRail.clientHeight;
    const start = clipped > 1 && deps.variableRail.scrollTop > 1 ? 28 : 0;
    const end = clipped > 1 && deps.variableRail.scrollTop < clipped - 1 ? 28 : 0;
    deps.variableRail.style.setProperty("--fade-start", `${start}px`);
    deps.variableRail.style.setProperty("--fade-end", `${end}px`);
    if (clipped > 1) deps.variableRail.dataset.clipped = "";
    else delete deps.variableRail.dataset.clipped;
  }

  return {
    railTileStandsFor,
    unknownRailIcon,
    fieldTileShipped,
    fieldTileCurrent,
    syncFieldTiles,
    syncRailDensity,
    syncRail,
    syncRailFade,
  };
}
