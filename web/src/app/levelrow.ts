// The level row under the capsule: which surface of the fill's family,
// which statistic, the setup's flow, the lines over the field (or alone),
// the thickness switch and the precipitation's rate, totals and range. It
// is rebuilt from the manifest and the view on every change; what a press
// does goes back to `main.ts` through the deps.
import {
  type Accumulation,
  parseWindow,
  type RateKind,
  type TotalOn,
  windowCode,
} from "../features/totals/accumulation";
import { t } from "../ui/i18n/i18n";
import {
  bundleLevel,
  FAMILIES,
  familyLabel,
  familyLevels,
  familyOf,
  isobaricCode,
  levelCode,
  levelLabel,
  offeredMembers,
} from "../data/levels";
import {
  FORECAST_MODELS,
  type ForecastBundleId,
  type ForecastManifest,
  hasBundle,
  modelDefaultVariable,
} from "../data/manifest";
import { isPressureBundle, PRESSURE_BUNDLE_IDS, type PressureBundleId } from "../data/pressure";
import type { RasterSlot } from "./rasterslot";
import { statisticNote } from "../data/statistics";
import { DEFAULT_VARIABLE, type DerivedFireId } from "./urlstate";
import { type StatisticMember, statisticMembers } from "../data/variables";
import type { VariableSession } from "./session";
import { type ViewComposition, type ViewState } from "./viewstate";
import type { PageState } from "./pagestate";

/** What the row reads off the page, at call time. */
export interface LevelRowDeps {
  readonly accumulationOn: (session?: VariableSession | null) => TotalOn | null;
  readonly activateComposition: (
    next: ViewComposition,
    options?: { fire?: DerivedFireId | null; setup?: boolean; thickness?: boolean },
  ) => Promise<void>;
  readonly defaultRange: () => Accumulation | null;
  readonly fireField: () => DerivedFireId | null;
  readonly frameCount: () => number;
  /** The field last on screen, for the way back from the lines alone. */
  lastField: ForecastBundleId | null;
  readonly levelRow: HTMLElement;
  readonly offeredWindows: (
    session: VariableSession,
  ) => { kind: RateKind; windows: Map<number, number>; frames: (window: number) => number | null } | null;
  /** The radar's group, kept across a rebuild after the run's own. */
  readonly radarLevelGroup: { readonly root: HTMLElement } | null;
  readonly page: Readonly<
    Pick<PageState, "activeCase" | "activeSession" | "manifest" | "selectedModelId" | "switching">
  >;
  readonly preferredPressureVariable: () => PressureBundleId;
  readonly renderTcLevelGroup: () => void;
  readonly setAccumulation: (accumulation: Accumulation | null) => void;
  readonly setSetupFlow: (id: ForecastBundleId) => void;
  readonly setThicknessShown: (next: boolean) => void;
  readonly setupFlow: () => ForecastBundleId;
  readonly setupFlows: (run: ForecastManifest) => ForecastBundleId[];
  readonly setupOn: () => boolean;
  readonly showingObservations: () => boolean;
  readonly thicknessPublished: (run: ForecastManifest | null) => boolean;
  readonly view: ViewState;
}

/** One group of the level row: the members of a family the run publishes,
 * for one slot. */
export interface LevelGroup {
  caption: string;
  /** What a press changes: the fill, the lines, the setup's flow, or the
   * thickness lines' switch. */
  slot: RasterSlot["role"] | "flow" | "thickness";
  members: ForecastBundleId[];
  /** The pressed member; null for the lines group over a field with no
   * lines on it. */
  active: ForecastBundleId | null;
  /** The lines group's ALONE switch: pressed while the lines are the whole
   * view, and the way there and back. */
  alone?: boolean;
  /** The thickness group's one switch: pressed while the 1000–500 hPa
   * thickness is drawn. */
  thickness?: boolean;
  /** A statistic group's members as the row names them (MEDIAN, 75%,
   * SPREAD), in place of a surface's level code. */
  statistics?: readonly StatisticMember[];
}

export function createLevelRow(deps: LevelRowDeps) {
  /** The level row's groups for the composition on screen: the fill's family
   * when it has more than one published surface, then the lines. The lines
   * group is on the row whenever the run has a surface to chart, with no
   * member pressed while the lines are off — so the overlay is one press
   * away, and one press back after it was taken off — and ALONE after the
   * surfaces, pressed while the lines are the view itself. */
  function levelGroups(): LevelGroup[] {
    if (!deps.page.manifest) return [];
    const run = deps.page.manifest;
    const groups: LevelGroup[] = [];
    const fill = deps.view.field;
    const fillFamily = fill === null || deps.fireField() !== null ? null : familyOf(fill);
    if (fill !== null && fillFamily !== null) {
      // The row answers one question — which surface — so a family's
      // variants (sea ice cover and thickness) are not on it; the field
      // sheet lists those.
      const shipped = familyLevels(fillFamily, (id) => hasBundle(run, id)).filter((id) => hasBundle(run, id));
      const levels = offeredMembers(shipped, fill);
      if (levels.length > 1 && levels.includes(fill)) {
        const captionKey = FAMILIES[fillFamily].captionKey ?? "levelCaption";
        groups.push({ caption: t(captionKey), slot: "fill", members: levels, active: fill });
      }
    }
    const published = (id: string) => hasBundle(run, id);
    const forecastCentre =
      FORECAST_MODELS[deps.page.activeCase ? deps.page.activeCase.modelId : deps.page.selectedModelId].forecastCentre;
    const fillStatistics =
      fill === null || deps.fireField() !== null ? [] : statisticMembers(fill, published, forecastCentre);
    if (fillStatistics.length > 1) groups.push(statisticGroup(fillStatistics));
    // The setup's flow: which vapour flux or wind surface its particles run
    // on, from what the run ships.
    if (deps.setupOn()) {
      const flows = deps.setupFlows(run);
      const flow = deps.setupFlow();
      const flux = flows.filter((id) => familyOf(id) === "qflux");
      const winds = flows.filter((id) => familyOf(id) === "wind");
      if (flux.length > 0)
        groups.push({
          caption: t("flowFluxCaption"),
          slot: "flow",
          members: flux,
          active: flux.includes(flow) ? flow : null,
        });
      if (winds.length > 0)
        groups.push({
          caption: t("flowWindCaption"),
          slot: "flow",
          members: winds,
          active: winds.includes(flow) ? flow : null,
        });
    }
    const surfaces = offeredMembers(PRESSURE_BUNDLE_IDS, deps.view.lines).filter((id) => hasBundle(run, id));
    if (surfaces.length > 0 || deps.view.lines !== null) {
      groups.push({
        caption: t("linesCaption"),
        slot: "lines",
        members: surfaces,
        active: deps.view.lines,
        alone: fill === null,
      });
    }
    // The lines' own statistics — the spread under the mean's isobars —
    // after the lines, unless the fill's group above already is them.
    const lineStatistics = deps.view.lines === null ? [] : statisticMembers(deps.view.lines, published, forecastCentre);
    if (lineStatistics.length > 1 && !lineStatistics.some((member) => member.id === fill)) {
      groups.push(statisticGroup(lineStatistics));
    }
    // The thickness lines, a switch of their own after the heights, wherever
    // the run ships both surfaces.
    if (deps.thicknessPublished(run)) {
      groups.push({
        caption: t("thicknessCaption"),
        slot: "thickness",
        members: [],
        active: null,
        thickness: deps.view.thickness,
      });
    }
    return groups;
  }

  /** A statistic group of the level row: which statistic of one field is
   * drawn. The pressed member is the fill when it is one of them, else the
   * field's centre (the lines' mean, under a fill that is no statistic of
   * theirs). */
  function statisticGroup(members: readonly StatisticMember[]): LevelGroup {
    const fill = deps.view.field;
    const shown = members.find((member) => member.id === fill) ?? members.find((member) => isPressureBundle(member.id));
    return {
      caption: t("statisticCaption"),
      slot: "fill",
      members: members.map((member) => member.id),
      active: shown?.id ?? null,
      statistics: members,
    };
  }

  /** The fill a spread was put under the lines in place of, to put back when
   * the lines' mean is pressed again; null for none (the lines alone). */
  let fillUnderSpread: ForecastBundleId | null = null;

  /** Press one statistic of a group. A field's statistics are fills and
   * swap the fill. A lines field's (the pressure's mean and spread) keep
   * the mean as the lines: the spread is drawn as the fill under them, and
   * the mean takes it away again, putting back the fill it replaced. */
  function chooseStatistic(id: ForecastBundleId, members: readonly ForecastBundleId[]): void {
    const linesBase = members.find((member) => isPressureBundle(member));
    if (linesBase === undefined) {
      void deps.activateComposition({ fill: id, lines: deps.view.lines });
      return;
    }
    const fillIsStatistic = deps.view.field !== null && members.includes(deps.view.field);
    if (id === linesBase) {
      if (fillIsStatistic) void deps.activateComposition({ fill: fillUnderSpread, lines: linesBase });
      return;
    }
    if (!fillIsStatistic) fillUnderSpread = deps.view.field;
    void deps.activateComposition({ fill: id, lines: deps.view.lines ?? linesBase });
  }

  /** The field to put back when the lines-alone view is left: the one last
   * on screen, else the dataset's own default. */
  function fieldToRestore(): ForecastBundleId {
    return (
      deps.lastField ??
      deps.page.activeCase?.defaultVariable ??
      modelDefaultVariable(deps.page.selectedModelId, DEFAULT_VARIABLE)
    );
  }

  /** Leave the lines-alone view with the field put back under the lines. */
  function restoreField(): void {
    void deps.activateComposition({ fill: fieldToRestore(), lines: deps.view.lines });
  }

  /** Drop the field and leave the lines by themselves, charting the surface
   * on screen or the preferred one when none is drawn yet. */
  function showLinesAlone(): void {
    if (deps.view.field !== null) deps.lastField = deps.view.field;
    void deps.activateComposition({ fill: null, lines: deps.view.lines ?? deps.preferredPressureVariable() });
  }

  /** The visually hidden name of one level button: the instrument code and its
   * gloss, the same shape the rail tiles carry. */
  function levelButtonName(id: ForecastBundleId): [string, string] {
    if (isPressureBundle(id)) {
      return id === "prmsl" ? ["MSLP", t("varPressure")] : [`${bundleLevel(id)}MB`, t("varHeight")];
    }
    const family = familyOf(id);
    if (family !== null && bundleLevel(id) === null) {
      const { code, glossKey, levels, variants } = FAMILIES[family];
      // A listed member (the cloud layers) is named for itself; a surface
      // member repeats its family tile's gloss.
      const gloss = levels || variants || glossKey === null ? familyLabel(id) : t(glossKey);
      return [`${code} ${levelCode(id)}`, gloss];
    }
    return [isobaricCode(id), familyLabel(id)];
  }

  /** Rebuild the level row for the composition on screen. The buttons are
   * generated from the manifest rather than written out: every family has
   * the same registered surfaces, a run publishes some of each, and the row
   * offers some of those (`offeredMembers`). */
  function renderLevelRow(): void {
    const scrolled = deps.levelRow.scrollLeft;
    const wasPressed = new Set(pressedLevelButtons().map(levelButtonKey));
    const groups = levelGroups();
    deps.levelRow.hidden = groups.length === 0;
    deps.levelRow.replaceChildren();
    for (const group of groups) {
      const container = document.createElement("div");
      container.className = "level-group";
      container.dataset.slot = group.slot;
      const caption = document.createElement("span");
      caption.className = "level-caption";
      caption.textContent = group.caption;
      container.append(caption);
      for (const id of group.members) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.variable = id;
        button.dataset.level = "";
        button.dataset.slot = group.slot;
        button.disabled = deps.page.switching;
        button.setAttribute("aria-pressed", String(id === group.active));
        const statistic = group.statistics?.find((member) => member.id === id);
        if (statistic) button.dataset.statistic = statistic.statistic;
        const glyph = document.createElement("b");
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = statistic?.code ?? levelLabel(id);
        const name = document.createElement("span");
        name.className = "rail-name";
        const [code, gloss] = statistic
          ? [statistic.code, statisticNote(statistic.statistic, "") ?? ""]
          : levelButtonName(id);
        const codeSpan = document.createElement("span");
        codeSpan.textContent = code;
        const glossSmall = document.createElement("small");
        glossSmall.textContent = gloss;
        name.append(codeSpan, " ", glossSmall);
        button.append(glyph, name);
        // Over a filled field the lines are an overlay, and the pressed member
        // is also its off switch: pressing it again takes the lines away. As
        // the view itself the lines cannot be switched off, only changed.
        const removable = group.slot === "lines" && id === group.active && deps.view.field !== null;
        if (removable) {
          button.classList.add("is-removable");
          button.title = t("linesRemoveTitle");
        }
        button.addEventListener("click", () => {
          // A level changes its own slot: the fill's family member, or the
          // lines wherever they are — the view, or the chart over a field.
          if (group.statistics) {
            chooseStatistic(id, group.members);
          } else if (group.slot === "flow") {
            deps.setSetupFlow(id);
          } else if (group.slot === "lines") {
            const fire = { fire: deps.fireField() };
            if (removable) void deps.activateComposition({ fill: deps.view.field, lines: null }, fire);
            else if (isPressureBundle(id)) void deps.activateComposition({ fill: deps.view.field, lines: id }, fire);
          } else {
            void deps.activateComposition({ fill: id, lines: deps.view.lines });
          }
        });
        container.append(button);
      }
      if (group.thickness !== undefined) {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.switch = "thickness";
        button.dataset.slot = group.slot;
        button.disabled = deps.page.switching;
        button.setAttribute("aria-pressed", String(group.thickness));
        button.title = t("thicknessTitle");
        const glyph = document.createElement("b");
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = "1000–500";
        const name = document.createElement("span");
        name.className = "rail-name";
        const codeSpan = document.createElement("span");
        codeSpan.textContent = "THK 1000-500MB";
        const glossSmall = document.createElement("small");
        glossSmall.textContent = t("thicknessCaption");
        name.append(codeSpan, " ", glossSmall);
        button.append(glyph, name);
        button.addEventListener("click", () => deps.setThicknessShown(!deps.view.thickness));
        container.append(button);
      }
      if (group.alone !== undefined) {
        // ALONE: a switch after the surfaces, not a surface. On, the field
        // goes and the lines are the view; off, the field last on screen
        // comes back under them (the two slots are never both empty).
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.alone = "";
        button.dataset.slot = group.slot;
        button.disabled = deps.page.switching;
        button.setAttribute("aria-pressed", String(group.alone));
        button.title = t("levelAloneTitle");
        const glyph = document.createElement("b");
        glyph.setAttribute("aria-hidden", "true");
        glyph.textContent = "Alone";
        const name = document.createElement("span");
        name.className = "rail-name";
        const codeSpan = document.createElement("span");
        codeSpan.textContent = "ALONE";
        const glossSmall = document.createElement("small");
        glossSmall.textContent = t("levelAlone");
        name.append(codeSpan, " ", glossSmall);
        button.append(glyph, name);
        button.addEventListener("click", () => {
          if (deps.view.field === null) restoreField();
          else showLinesAlone();
        });
        container.append(button);
      }
      deps.levelRow.append(container);
    }
    renderTotalGroup();
    // The radar's group is the overlay's, not the run's: kept across a
    // rebuild, after the run's own groups.
    if (deps.radarLevelGroup) {
      deps.levelRow.append(deps.radarLevelGroup.root);
      deps.levelRow.hidden = false;
    }
    // The storms' chip likewise belongs to the marks, not the run.
    deps.renderTcLevelGroup();
    // A row wider than the capsule scrolls, and emptying it above cleared the
    // position. The row stays where it was, moving only for a member that this
    // render pressed: another group's standing press must not pull it away from
    // the one just used. Backwards, so the leftmost of several is the one left
    // in view when a whole composition arrives at once.
    deps.levelRow.scrollLeft = scrolled;
    for (const pressed of pressedLevelButtons().reverse()) {
      if (!wasPressed.has(levelButtonKey(pressed))) {
        pressed.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
    syncLevelRowFade();
  }

  function pressedLevelButtons(): HTMLButtonElement[] {
    return [...deps.levelRow.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')];
  }

  /** What a level button stands for, the same across the rebuilds that replace
   * the element. */
  function levelButtonKey(button: HTMLButtonElement): string {
    const { slot, variable, accum, alone, statistic } = button.dataset;
    return [slot, variable, accum, alone, statistic].join("/");
  }

  /** The precipitation's own group on the level row: the rate, then each
   * window the dataset offers a total over (`?accum=`), the one on screen
   * pressed. */
  function renderTotalGroup(): void {
    const session = deps.page.activeSession;
    // The setup is the rate's own picture: no total is made of it.
    if (!session || deps.view.field !== session.id || deps.fireField() !== null || deps.setupOn()) return;
    const offered = deps.offeredWindows(session);
    // A range needs two frames; a window, one the dataset offers.
    if (!offered || deps.frameCount() < 2) return;
    const on = deps.accumulationOn(session);
    const shown = on?.window ?? null;
    const container = document.createElement("div");
    container.className = "level-group";
    container.dataset.slot = "fill";
    container.dataset.accum = "";
    const caption = document.createElement("span");
    caption.className = "level-caption";
    caption.textContent = t("accumCaption");
    container.append(caption);
    // A typed window that is not a preset sits among them while it is shown.
    const windows = [...offered.windows.keys()];
    if (shown !== null && !windows.includes(shown)) windows.push(shown);
    windows.sort((a, b) => a - b);
    for (const window of [null, ...windows]) {
      const code = window === null ? "RATE" : windowCode(window);
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.accum = window === null ? "" : String(window);
      button.disabled = deps.page.switching;
      button.setAttribute("aria-pressed", String(window === shown));
      const glyph = document.createElement("b");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = code;
      const name = document.createElement("span");
      name.className = "rail-name";
      const codeSpan = document.createElement("span");
      codeSpan.textContent = code;
      const glossSmall = document.createElement("small");
      glossSmall.textContent = window === null ? t("accumRateGloss") : t("accumTotalGloss", { window: code });
      name.append(codeSpan, " ", glossSmall);
      button.append(glyph, name);
      button.addEventListener("click", () =>
        deps.setAccumulation(window === null ? null : { type: "window", seconds: window }),
      );
      container.append(button);
    }
    container.append(windowInput(offered.frames), rangeButton(on));
    deps.levelRow.append(container);
    deps.levelRow.hidden = false;
  }

  /** The level row's field for a window of any length (`9h`, `2h`, `20m`; a
   * bare number is hours), ending at the playhead like the presets. One the
   * dataset cannot make — shorter than a step, longer than the axis, more
   * frames than the cache holds — is refused where it was typed. */
  function windowInput(frames: (window: number) => number | null): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "level-input";
    input.inputMode = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.size = 4;
    input.placeholder = deps.showingObservations() ? "20M" : "9H";
    input.disabled = deps.page.switching;
    input.setAttribute("aria-label", t("accumWindowInputAria"));
    input.title = t("accumWindowInputAria");
    const commit = () => {
      const text = input.value.trim();
      if (text === "") {
        input.removeAttribute("aria-invalid");
        return;
      }
      const window = parseWindow(/^\d+$/.test(text) ? `${text}h` : text);
      if (window === null || frames(window) === null) {
        input.setAttribute("aria-invalid", "true");
        input.title = t("accumWindowUnavailable");
        return;
      }
      deps.setAccumulation({ type: "window", seconds: window });
    };
    input.addEventListener("keydown", (event) => {
      // The track's arrow keys and the page's shortcuts stay out of a field
      // being typed in.
      event.stopPropagation();
      if (event.key === "Enter") commit();
      if (event.key === "Escape") input.blur();
    });
    input.addEventListener("change", commit);
    input.addEventListener("input", () => {
      input.removeAttribute("aria-invalid");
      input.title = t("accumWindowInputAria");
    });
    return input;
  }

  /** The level row's RANGE: the total over a span dragged out on the track.
   * Pressed, it names the span; pressing it opens the span the window on
   * screen covered, or a day (an hour of an observation window) up to the
   * playhead. */
  function rangeButton(on: TotalOn | null): HTMLButtonElement {
    const pressed = on?.range != null;
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.accum = "range";
    button.disabled = deps.page.switching;
    button.setAttribute("aria-pressed", String(pressed));
    const glyph = document.createElement("b");
    glyph.setAttribute("aria-hidden", "true");
    glyph.textContent = "RANGE";
    const name = document.createElement("span");
    name.className = "rail-name";
    const codeSpan = document.createElement("span");
    codeSpan.textContent = "RANGE";
    const glossSmall = document.createElement("small");
    glossSmall.textContent = pressed ? t("accumTotalGloss", { window: windowCode(on!.span) }) : t("accumRangeGloss");
    name.append(codeSpan, " ", glossSmall);
    button.append(glyph, name);
    button.addEventListener("click", () => {
      if (!pressed) deps.setAccumulation(deps.defaultRange());
    });
    return button;
  }

  /** How far the level row is clipped at each end, as the two lengths the
   * stylesheet's mask fades over; both zero for a row that fits. */
  function syncLevelRowFade(): void {
    const clipped = deps.levelRow.scrollWidth - deps.levelRow.clientWidth;
    const start = clipped > 1 && deps.levelRow.scrollLeft > 1 ? 28 : 0;
    const end = clipped > 1 && deps.levelRow.scrollLeft < clipped - 1 ? 28 : 0;
    deps.levelRow.style.setProperty("--fade-start", `${start}px`);
    deps.levelRow.style.setProperty("--fade-end", `${end}px`);
  }

  deps.levelRow.addEventListener("scroll", syncLevelRowFade, { passive: true });
  window.addEventListener("resize", syncLevelRowFade);

  return {
    renderLevelRow,
    restoreField,
  };
}
