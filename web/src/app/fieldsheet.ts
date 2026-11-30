// The field sheet, hung from the rail's MORE tile: every field the run
// publishes, grouped as the variable table groups them, the published
// chart presets first and the bundles no tile stands for last. Its rows
// are rebuilt whenever the run or the field on screen changes.
import { type ChartPreset, publishedChartPresets } from "../data/chartpresets";
import {
  bundleLevel,
  familyLabel,
  familyMembers,
  familyOf,
  type IsobaricFamily,
  isobaricCode,
  levelLabel,
  offeredMembers,
} from "../data/levels";
import { type ForecastBundleId, type ForecastManifest, hasBundle, modelRailCore } from "../data/manifest";
import { type PressureBundleId, pressureCode } from "../data/pressure";
import { FIELD_GROUPS, type FieldGroup, variableIds, variableSpec } from "../data/variables";
import { type MessageKey, t } from "../ui/i18n/i18n";
import type { PageState } from "./pagestate";
import { DERIVED_FIRE_IDS, type DerivedFireId, FIRE_FIELD_ANCHOR, SETUP_ANCHOR } from "./urlstate";
import type { ViewComposition, ViewState } from "./viewstate";

/** What this reads off the page, at call time. */
export interface FieldSheetDeps {
  readonly FIRE_RAIL_CORE: readonly ("hotspot" | "ffwi" | "fwalert")[];
  readonly activateComposition: (
    next: ViewComposition,
    options?: { fire?: DerivedFireId | null; setup?: boolean; thickness?: boolean },
  ) => Promise<void>;
  readonly derivedButtons: () => HTMLButtonElement[];
  readonly fieldList: HTMLElement;
  /** Close the sheet after a row was pressed. */
  readonly closeSheet: () => void;
  readonly fieldTileCurrent: (button: HTMLButtonElement) => boolean;
  readonly fieldTileShipped: (button: HTMLButtonElement, run: ForecastManifest) => boolean;
  readonly fieldTiles: () => HTMLButtonElement[];
  readonly fireField: () => DerivedFireId | null;
  readonly fireInputsPublished: (run: ForecastManifest, id: DerivedFireId) => boolean;
  readonly openSetup: () => void;
  readonly page: Readonly<Pick<PageState, "selectedModelId" | "switching">>;
  readonly preferredFamilyMember: (family: IsobaricFamily) => ForecastBundleId;
  readonly railTileStandsFor: (id: string) => boolean;
  readonly setupOn: () => boolean;
  readonly setupPublished: (run: ForecastManifest | null) => boolean;
  readonly setupTile: HTMLButtonElement;
  readonly unknownRailIcon: () => SVGSVGElement;
  readonly variableButtonsDisabled: boolean;
  readonly view: ViewState;
}

/** The sheet's groups, in the order they are listed (`FIELD_GROUPS`, from
 * the variable table, which also says which group each field is in), then
 * a last one for every bundle the run publishes that no tile stands for. */
export type SheetGroup = "charts" | FieldGroup | "fire" | "other";

export const FIELD_GROUP_LABEL: Record<SheetGroup, MessageKey> = {
  charts: "fieldGroupCharts",
  temperature: "fieldGroupTemperature",
  moisture: "fieldGroupMoisture",
  soil: "fieldGroupSoil",
  wind: "fieldGroupWind",
  dynamics: "fieldGroupDynamics",
  radiation: "fieldGroupRadiation",
  aerosol: "fieldGroupAerosol",
  ocean: "fieldGroupOcean",
  hydrology: "fieldGroupHydrology",
  satellite: "fieldGroupSatellite",
  space: "fieldGroupSpace",
  fire: "fieldGroupFire",
  other: "fieldGroupOther",
};

export interface FieldSheetRow {
  group: SheetGroup;
  /** The bundle a press opens: the family's preferred member for a family
   * tile, the bundle itself otherwise. */
  id: ForecastBundleId;
  /** A family's offered surfaces and variants, one chip each; none for
   * a single field or a family with one member on this run. */
  members: ForecastBundleId[];
  /** The written tile the row is drawn from; null for a field this build
   * has no tile for. */
  tile: HTMLButtonElement | null;
  /** Whether the rail carries the field's tile whatever is on screen. */
  core: boolean;
  current: boolean;
  /** The fire field a press opens over `id`, its anchor; none for a
   * published field. */
  fire?: DerivedFireId;
  /** Whether a press opens the precipitation setup over `id`. */
  setup?: boolean;
  /** The classic chart a press opens: `id` filled under these lines. */
  chart?: ChartPreset;
}

/** A chart's lines by a short name: the height without "geopotential",
 * the sea level pressure abbreviated where the locale has one. */
export function chartLinesLabel(id: PressureBundleId): string {
  const level = bundleLevel(id);
  return level === null ? t("chartLinesPrmsl") : t("chartLinesHeight").replace("{level}", String(level));
}

export function createFieldSheet(deps: FieldSheetDeps) {
  /** One row per field the run publishes, grouped and ordered as the sheet
   * lists them. */
  function fieldSheetRows(run: ForecastManifest): FieldSheetRow[] {
    const core = modelRailCore(deps.page.selectedModelId);
    const tiles = new Map(deps.fieldTiles().map((button) => [button.dataset.variable!, button]));
    const rows: FieldSheetRow[] = [];
    // The classic charts first, each drawn with its fill's tile. Never core:
    // the rail has no tile for a pairing, so a run with charts keeps MORE.
    for (const chart of publishedChartPresets((id) => hasBundle(run, id))) {
      const family = familyOf(chart.fill);
      const tile =
        tiles.get(chart.fill) ??
        deps.fieldTiles().find((button) => family !== null && button.dataset.family === family) ??
        null;
      const current =
        deps.view.field === chart.fill &&
        deps.view.lines === chart.lines &&
        deps.view.thickness === (chart.thickness ?? false) &&
        deps.fireField() === null &&
        !deps.setupOn();
      rows.push({ group: "charts", id: chart.fill, members: [], tile, core: false, current, chart });
    }
    // The written tiles, in the table's order, each under its field's group.
    const tileIds = variableIds().filter((id) => tiles.has(id));
    for (const group of FIELD_GROUPS) {
      for (const id of tileIds) {
        if (variableSpec(id)?.group !== group) continue;
        const tile = tiles.get(id)!;
        if (!deps.fieldTileShipped(tile, run)) continue;
        const family = tile.dataset.family as IsobaricFamily | undefined;
        const shipped =
          family === undefined
            ? []
            : familyMembers(family, (member) => hasBundle(run, member)).filter((member) => hasBundle(run, member));
        const members = offeredMembers(shipped, deps.view.field);
        rows.push({
          group,
          id: family === undefined ? id : deps.preferredFamilyMember(family),
          members: members.length > 1 ? members : [],
          tile,
          core: core.includes(id),
          current: deps.fieldTileCurrent(tile),
        });
        // The setup is listed under the rate it is drawn on.
        if (id === SETUP_ANCHOR && deps.setupPublished(run)) {
          rows.push({
            group,
            id: SETUP_ANCHOR,
            members: [],
            tile: deps.setupTile,
            core: true,
            current: deps.setupOn(),
            setup: true,
          });
        }
      }
    }
    // The fire fields the run can feed, after the published ones: computed
    // here, not shipped, and only the hotspot on the rail.
    for (const fire of DERIVED_FIRE_IDS) {
      if (!deps.fireInputsPublished(run, fire)) continue;
      const tile = deps.derivedButtons().find((button) => button.dataset.derived === fire) ?? null;
      rows.push({
        group: "fire",
        id: FIRE_FIELD_ANCHOR[fire],
        members: [],
        tile,
        core: deps.FIRE_RAIL_CORE.includes(fire),
        current: deps.fireField() === fire,
        fire,
      });
    }
    for (const bundle of run.bundles) {
      const id = bundle.variable;
      if (deps.railTileStandsFor(id)) continue;
      rows.push({
        group: "other",
        id,
        members: [],
        tile: null,
        core: core.includes(id),
        current: deps.view.field === id,
      });
    }
    return rows;
  }

  /** A chart's fill by name: its member's label in a family, the tile's
   * name for a field of its own (the precipitation rate). */
  function chartFillLabel(row: FieldSheetRow): string {
    if (familyOf(row.id) !== null) return familyLabel(row.id);
    return row.tile?.dataset.tip ?? row.id;
  }

  /** Write the sheet's rows: a heading per group that has one, then each
   * field as its rail icon, its code with its gloss, and its full name, the
   * one on screen checked — and under a family, a chip per surface offered
   * and variant the run publishes, the one on screen pressed: the second way
   * onto a level, and the main way onto a variant. */
  function renderFieldSheet(rows: FieldSheetRow[]): void {
    const nodes: HTMLElement[] = [];
    let heading: SheetGroup | null = null;
    for (const row of rows) {
      if (row.group !== heading) {
        heading = row.group;
        const title = document.createElement("p");
        title.className = "field-group-heading";
        title.textContent = t(FIELD_GROUP_LABEL[row.group]);
        nodes.push(title);
      }
      const button = document.createElement("button");
      button.type = "button";
      // A chart row is named by its pair, so `data-field` stays one row per field.
      if (row.chart)
        button.dataset.chart = `${row.chart.fill}+${row.chart.lines}${row.chart.thickness ? "+thickness" : ""}`;
      else button.dataset.field = row.id;
      button.disabled = deps.variableButtonsDisabled || deps.page.switching;
      button.setAttribute("aria-pressed", String(row.current));
      const icon = document.createElement("span");
      icon.className = "field-row-icon";
      icon.setAttribute("aria-hidden", "true");
      const drawn = row.tile?.querySelector("svg.rail-icon");
      icon.append(drawn ? (drawn.cloneNode(true) as SVGSVGElement) : deps.unknownRailIcon());
      const text = document.createElement("span");
      text.className = "field-row-text";
      const code = document.createElement("span");
      code.className = "field-row-code";
      const codeWord = document.createElement("span");
      const gloss = document.createElement("small");
      const label = document.createElement("span");
      label.className = "field-row-label";
      if (row.chart) {
        // A chart reads as its two halves: "TMP 850MB" over "HGT 500MB".
        codeWord.textContent = isobaricCode(row.chart.fill);
        gloss.textContent = row.chart.thickness
          ? `${pressureCode(row.chart.lines)} · THK`
          : pressureCode(row.chart.lines);
        const parts = [chartFillLabel(row), chartLinesLabel(row.chart.lines)];
        const full = [chartFillLabel(row), familyLabel(row.chart.lines)];
        if (row.chart.thickness) {
          // The code line names the surfaces; the row's own line says only
          // "thickness", and the tooltip the whole name.
          parts.push(t("thicknessCaption"));
          full.push(t("chartThickness"));
        }
        label.textContent = parts.join(" + ");
        button.title = full.join(" + ");
      } else {
        codeWord.textContent = row.tile?.querySelector(".rail-name > span")?.textContent ?? row.id.toUpperCase();
        gloss.textContent = row.tile?.querySelector(".rail-name > small")?.textContent ?? t("varUnknownLayer");
        label.textContent = row.tile?.dataset.tip ?? row.id;
      }
      code.append(codeWord, gloss);
      text.append(code, label);
      const check = document.createElement("span");
      check.className = "model-check";
      check.setAttribute("aria-hidden", "true");
      button.append(icon, text, check);
      button.addEventListener("click", () => {
        deps.closeSheet();
        if (row.setup) deps.openSetup();
        else if (row.chart) {
          void deps.activateComposition(
            { fill: row.chart.fill, lines: row.chart.lines },
            { fire: null, setup: false, thickness: row.chart.thickness ?? false },
          );
        } else
          void deps.activateComposition(
            { fill: row.id, lines: deps.view.lines },
            { fire: row.fire ?? null, setup: false },
          );
      });
      if (row.members.length === 0) {
        nodes.push(button);
        continue;
      }
      const wrapper = document.createElement("div");
      wrapper.className = "field-row";
      const chips = document.createElement("div");
      chips.className = "field-chips";
      chips.setAttribute("role", "group");
      for (const member of row.members) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.dataset.member = member;
        chip.disabled = deps.variableButtonsDisabled || deps.page.switching;
        chip.setAttribute("aria-pressed", String(member === deps.view.field));
        chip.textContent = levelLabel(member);
        chip.title = familyLabel(member);
        chip.addEventListener("click", () => {
          deps.closeSheet();
          void deps.activateComposition({ fill: member, lines: deps.view.lines });
        });
        chips.append(chip);
      }
      wrapper.append(button, chips);
      nodes.push(wrapper);
    }
    deps.fieldList.replaceChildren(...nodes);
  }

  return {
    fieldSheetRows,
    renderFieldSheet,
  };
}
