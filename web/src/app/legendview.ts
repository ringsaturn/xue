// The headline and the legend for the field on screen: the instrument
// code and title, the legend's unit, ticks, bar or swatch key (a total's,
// the setup's, a fire field's, a radar's), the page's title and summary,
// and the eyebrow naming the dataset. `variableUi` and `legendGradientFor`
// read a session alone.

import { familyOf, type IsobaricFamily, niceStep, rangeLegend, scalarLegendRange } from "../data/levels";
import { FORECAST_MODELS, type ForecastBundleId, type ForecastManifest, HOUR_SECONDS } from "../data/manifest";
import { pressureLevelForIdentity } from "../data/pressure";
import { type LegendSwatch, variableSpec } from "../data/variables";
import { steppedPrecipitationLegend } from "../derive/composite";
import { localizedText } from "../features/case/showcase-catalog";
import { MOSAIC_MEMBER_CREDITS, MOSAIC_MEMBER_NAMES } from "../features/mosaic/mosaicview";
import { accumulationLegend, type TotalOn, windowCode } from "../features/totals/accumulation";
import type { RadarReadout } from "../products/radar/overlay";
import {
  buildPalette,
  encodeLog,
  hostPaletteCodes,
  hostPaletteLegend,
  legendGradient,
  logCodebookLegend,
} from "../render/palettes";
import { modelEyebrowText } from "../site/modelpage";
import { applyPageMeta } from "../site/pagemeta";
import { casePathname } from "../site/sitepaths";
import { locale, type MessageKey, t } from "../ui/i18n/i18n";
import {
  convertFileLegendLabel,
  convertLegendLabel,
  displayUnit,
  isDifferenceStatistic,
  variableDisplayUnit,
} from "../ui/units";
import type { PageState } from "./pagestate";
import type { VariableSession } from "./session";
import { vectorPalette } from "./sessions";
import { type DerivedFireId, SETUP_ANCHOR } from "./urlstate";
import type { ViewState } from "./viewstate";

/** What this reads off the page, at call time. */
export interface LegendViewDeps {
  readonly FIRE_FIELD_CODE: Readonly<Record<DerivedFireId, string>>;
  readonly FIRE_FIELD_TITLE: Readonly<Record<DerivedFireId, MessageKey>>;
  readonly accumulationOn: (session?: VariableSession | null) => TotalOn | null;
  readonly applyBasemapTheme: () => void;
  readonly applyPrecipPhase: () => void;
  readonly applyRadarTitle: (readout: RadarReadout) => void;
  readonly compositeFlowPublished: () => boolean;
  readonly dataCardTitle: HTMLElement;
  readonly endCaseOpening: () => void;
  readonly fireField: () => DerivedFireId | null;
  /** The fire wind, whose borrowed flow brings the particle switch. */
  readonly fireWind: { readonly borrowed: boolean };
  readonly frameCount: () => number;
  readonly frameLeadSeconds: (index: number) => number;
  /** Each family's member last on screen, which its rail tile reopens. */
  readonly lastFamilyMember: Map<IsobaricFamily, ForecastBundleId>;
  /** The field last on screen, for the way back from the lines alone. */
  lastField: ForecastBundleId | null;
  readonly legend: HTMLElement;
  readonly legendBar: HTMLElement;
  readonly legendKey: HTMLElement;
  readonly legendLabels: HTMLElement;
  readonly legendUnit: HTMLElement;
  readonly liveDescription: () => string;
  readonly modelEyebrow: HTMLElement;
  readonly modelRows: HTMLAnchorElement[];
  /** The radar's last readout, retitled when the legend is redrawn. */
  readonly lastRadarReadout: RadarReadout | null;
  readonly page: Readonly<Pick<PageState, "activeCase" | "manifest" | "mosaic" | "selectedModelId">>;
  readonly particlesToggle: HTMLButtonElement;
  readonly renderLevelRow: () => void;
  readonly renderRadarLegend: (product: "n0b" | "n0g", force?: boolean) => void;
  readonly setupOn: () => boolean;
  readonly showingObservations: () => boolean;
  readonly syncDerivedLegend: () => void;
  readonly syncFieldTiles: (run: ForecastManifest) => void;
  readonly syncRail: () => void;
  readonly syncRailDensity: () => void;
  readonly syncVolumeTile: () => void;
  readonly variableCode: HTMLElement;
  readonly variableTitle: HTMLElement;
  readonly view: ViewState;
  readonly viewPathname: () => string;
}

/** Per-variable UI copy; the `code` is prefixed with the active model's label
 * ("GFS / TMP 2M", "ECMWF / TMP 2M"). A registered field's is read off the
 * variable table (`variableUi`); an unknown field's off its own metadata. */
export interface VariableUi {
  code: string;
  title: readonly string[];
  bufferTitle: string;
  label: string;
  legend: readonly string[];
  /** Whether the ticks read in the file's own unit (a codebook's or a host
   * palette's) rather than the chart's hand-written one, which writes a
   * kelvin field in °C. */
  legendInFileUnit: boolean;
  /** A swatch key in place of the bar, for a picture (the Dust RGB). */
  legendKey: readonly LegendSwatch[] | null;
}

/** The legend bar's gradient for a field whose key is not in the stylesheet:
 * the upper-air fills, the surface diagnostics, solar radiation and every
 * unrecognized field read theirs off the palette they are actually drawn
 * with, over the range the legend's ticks span. */
export function legendGradientFor(session: VariableSession): string {
  // A field whose legend bar is a hand-written gradient in the stylesheet
  // (`body[data-variable=…] .legend-bar`) leaves it there; every other reads
  // its bar off the palette it is actually drawn with.
  const chartId = session.chartId;
  if (chartId !== null && variableSpec(chartId)?.legendGradient === "stylesheet") return "";
  // A composite's legend is a key of swatches, not a bar.
  if (session.composite) return "";
  if (session.vector) return legendGradient(vectorPalette(session));
  const variable = session.variable;
  // A palette the embedding page declared spans its own stops.
  const declared = hostPaletteCodes(variable);
  if (declared) return legendGradient(buildPalette(variable, session.identity), declared[0], declared[1]);
  // A registered field may read over less than its codebook — a windowed
  // temperature surface, a diagnostic whose ramp saturates before the
  // codebook ends; an unrecognized field's bar spans the codebook, which is
  // exactly what its legend's ticks say.
  const range = chartId !== null && session.identity ? scalarLegendRange(session.identity) : null;
  let from = 0;
  let to: number;
  if (variable.quantization.type === "linear") {
    const { offset, scale, maximumCode } = variable.quantization;
    to = maximumCode;
    if (range) {
      const [low, high] = range;
      from = Math.max(0, Math.round((low - offset) / scale));
      to = Math.min(maximumCode, Math.round((high - offset) / scale));
    }
  } else {
    // A logarithmic codebook (the aerosols; the precipitation's bar is the
    // stylesheet's) spans from its zero code, so the bar's foot is the
    // unpainted clean air the ticks start at.
    const quantization = variable.quantization;
    to = range ? encodeLog(quantization, range[1]) : quantization.maximumCode;
    if (range) from = encodeLog(quantization, range[0]);
  }
  return legendGradient(buildPalette(variable, session.identity), from, to);
}

/** The instrument-panel copy for a session: the registry's, keyed by what the
 * field is, and a generic card read off the file's own metadata when it is
 * nothing this build knows. The title and unit are then the encoder's own
 * label and unit, and the legend spans the codebook. */
export function variableUi(session: VariableSession): VariableUi {
  const spec = session.chartId === null ? null : variableSpec(session.chartId);
  // A volume's code says which altitudes it spans. The reflectivity cube
  // borrows the composite's colours, not its name: what is drawn is the
  // reflectivity on every altitude. The cloud water is a chart of its own.
  const volume = spec ? session.volume : null;
  if (spec && volume) {
    const km = (metres: number) => String(Number((metres / 1000).toFixed(2)));
    const cloud = spec.chart === "clw";
    const span = `${km(volume.altitudes[0]!)}–${km(volume.altitudes[volume.altitudes.length - 1]!)} KM`;
    return {
      code: `${cloud ? spec.code : session.id.toUpperCase()} ${span}`,
      title: cloud ? spec.title : ["3D", "Reflectivity"],
      bufferTitle: spec.bufferTitle,
      label: cloud ? spec.label() : t("varLabelRefl3d"),
      legend: spec.legend(),
      legendInFileUnit: false,
      legendKey: spec.legendKey?.() ?? null,
    };
  }
  const declared = session.vector ? null : hostPaletteLegend(session.variable);
  if (spec) {
    return {
      // A bundle that borrows a registered chart by its GRIB2 identity keeps
      // its own code: the chart's names the registered bundle's step (the
      // EFAS "DIS 6H"), which a daily field of the same parameter is not.
      code: session.id === spec.id ? spec.code : session.id.toUpperCase(),
      title: spec.title,
      bufferTitle: spec.bufferTitle,
      label: spec.label(),
      legend: declared ?? spec.legend(),
      legendInFileUnit: declared !== null,
      legendKey: declared ? null : (spec.legendKey?.() ?? null),
    };
  }
  const variable = session.variable;
  const quantization = variable.quantization;
  // A logarithmic codebook's bar is even in codes, not in values, so its
  // ticks are read off the codes.
  let legend: string[];
  if (declared) {
    legend = declared;
  } else if (quantization.type === "linear") {
    const range: readonly [number, number] = [
      quantization.offset,
      quantization.offset + quantization.scale * quantization.maximumCode,
    ];
    legend = rangeLegend(range, niceStep(range[1] - range[0]));
  } else {
    legend = logCodebookLegend(quantization);
  }
  return {
    code: session.id.toUpperCase(),
    title: [variable.label],
    bufferTitle: "Data buffer",
    label: variable.label,
    legend,
    legendInFileUnit: true,
    legendKey: null,
  };
}

export function createLegendView(deps: LegendViewDeps) {
  /** The swatch key a picture or a set of classes shows in place of the bar
   * and its ticks (the Dust RGB: what each colour is a sign of; the
   * turbulence: its intensity classes), or the bar again when the field has
   * none. The unit line stays only when it has a unit to say. */
  function renderLegendKey(key: readonly LegendSwatch[] | null): void {
    deps.legend.classList.toggle("has-key", key !== null);
    deps.legendKey.hidden = key === null;
    deps.legendKey.replaceChildren(
      ...(key ?? []).map((swatch) => {
        const item = document.createElement("li");
        const chip = document.createElement("span");
        chip.className = "legend-swatch";
        chip.setAttribute("aria-hidden", "true");
        chip.style.background = swatch.color;
        const label = document.createElement("span");
        label.textContent = swatch.label;
        item.append(chip, label);
        return item;
      }),
    );
  }

  function updateModelPresentation(): void {
    document.body.dataset.model = deps.page.selectedModelId;
    deps.modelEyebrow.textContent = modelEyebrowText(deps.page.selectedModelId);
    if (deps.page.mosaic) {
      // The eyebrow names the disks actually on screen, and the credit line
      // carries each one's notice (`body[data-credits~=…]` in the stylesheet).
      const names = deps.page.mosaic.members.map(
        (member) => MOSAIC_MEMBER_NAMES[member.id] ?? FORECAST_MODELS[member.id].label,
      );
      deps.modelEyebrow.textContent = `${modelEyebrowText(deps.page.selectedModelId)} / ${names.join(" · ")} (0.04°)`;
      const credits = new Set(
        deps.page.mosaic.members
          .map((member) => MOSAIC_MEMBER_CREDITS[member.id])
          .filter((credit): credit is string => credit !== undefined),
      );
      document.body.dataset.credits = [...credits].join(" ");
    } else {
      delete document.body.dataset.credits;
    }
    for (const row of deps.modelRows) {
      if (row.dataset.model === deps.page.selectedModelId) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
  }

  function updateVariablePresentation(session: VariableSession): void {
    const ui = variableUi(session);
    const model = FORECAST_MODELS[deps.page.selectedModelId];
    const pressure = pressureLevelForIdentity(session.identity) !== null;
    document.body.dataset.variable = session.id;
    delete document.documentElement.dataset.fieldOpening;
    document.body.classList.toggle("is-pressure", pressure);
    deps.applyBasemapTheme();
    updateModelPresentation();
    deps.variableCode.textContent = `${model.label} / ${ui.code}`;
    deps.dataCardTitle.textContent = ui.bufferTitle;
    // A case is its own page — its title and summary are what a search result
    // or a shared link should say; a live view is its dataset's page (or the
    // home), whose indexed title is whichever view rendered, so it names the
    // kind of thing this is ("forecast map") and not only the field — in the
    // page's language, unlike the English headline over the map.
    applyPageMeta(
      deps.page.activeCase
        ? {
            path: casePathname(deps.page.activeCase.id),
            title: localizedText(deps.page.activeCase.title, locale),
            description: localizedText(deps.page.activeCase.summary, locale),
          }
        : {
            path: deps.viewPathname(),
            title: t(deps.showingObservations() ? "pageTitleLiveObservation" : "pageTitleLive", {
              // The setup is named for itself, not for the rate it is drawn on.
              variable: deps.setupOn() && session.chartId === SETUP_ANCHOR ? t("varLabelPrecipSetup") : ui.label,
              model: model.label,
              hours: String(Math.round(deps.frameLeadSeconds(deps.frameCount() - 1) / HOUR_SECONDS)),
            }),
            description: deps.liveDescription(),
          },
    );
    // One line at display size: the title sits over the map, and a wrapped
    // serif headline there fights the data underneath it.
    deps.variableTitle.textContent = ui.title.join(" ");
    deps.legend.setAttribute("aria-label", t("legendAria", { label: ui.label }));
    const { unit, parameter } = session.variable;
    // A spread's ticks are spans of the quantity: no offset in °F.
    const difference = isDifferenceStatistic(session.variable.ensemble);
    deps.legendUnit.textContent = variableDisplayUnit(session.variable);
    deps.legendLabels.replaceChildren(
      ...ui.legend.map((label) => {
        const span = document.createElement("span");
        span.textContent = ui.legendInFileUnit
          ? convertFileLegendLabel(unit, label, parameter, difference)
          : convertLegendLabel(unit, label, parameter, difference);
        return span;
      }),
    );
    deps.legendBar.style.background = legendGradientFor(session);
    renderLegendKey(ui.legendKey);
    deps.syncDerivedLegend();
    deps.applyPrecipPhase();
    // A fire field names itself over the map; its key is the derived row,
    // the anchor's colour bar is hidden with the anchor (app/footer.css).
    if (deps.setupOn() && session.chartId === SETUP_ANCHOR) {
      const title = t("varLabelPrecipSetup");
      deps.variableCode.textContent = `${model.label} / SETUP`;
      deps.variableTitle.textContent = title;
      deps.legend.setAttribute("aria-label", t("legendAria", { label: title }));
    }
    const fire = deps.fireField();
    if (fire !== null) {
      const title = t(deps.FIRE_FIELD_TITLE[fire]);
      deps.variableCode.textContent = `${model.label} / ${deps.FIRE_FIELD_CODE[fire]}`;
      deps.variableTitle.textContent = title;
      deps.legend.setAttribute("aria-label", t("legendAria", { label: title }));
    }
    // A radar drawn alone keeps the legend for its own scale.
    const radarProduct = deps.legend.dataset.radar;
    if (radarProduct === "n0b" || radarProduct === "n0g") {
      deps.renderRadarLegend(radarProduct, true);
      if (deps.lastRadarReadout) deps.applyRadarTitle(deps.lastRadarReadout);
    }
    if (deps.setupOn() && session.chartId === SETUP_ANCHOR) {
      const key = steppedPrecipitationLegend();
      deps.legendBar.style.background = key.gradient;
      deps.legendLabels.replaceChildren(
        ...key.labels.map((label) => {
          const span = document.createElement("span");
          span.textContent = convertLegendLabel("mm/h", label);
          return span;
        }),
      );
    }
    const total = deps.accumulationOn(session);
    if (total) {
      const key = accumulationLegend();
      const code = windowCode(total.span);
      deps.variableCode.textContent = `${model.label} / APCP ${code}`;
      deps.variableTitle.textContent = `Precipitation ${code} Total`;
      deps.legend.setAttribute("aria-label", t("legendAria", { label: t("accumTotalGloss", { window: code }) }));
      deps.legendUnit.textContent = displayUnit("mm");
      deps.legendBar.style.background = key.gradient;
      deps.legendLabels.replaceChildren(
        ...key.labels.map((label) => {
          const span = document.createElement("span");
          span.textContent = convertLegendLabel("mm", label);
          return span;
        }),
      );
    }
    // Each family remembers the member last on screen, so its rail tile
    // reopens it; the field itself is remembered for the way back from the
    // lines-alone view.
    const lines = deps.view.lines;
    if (lines !== null) deps.lastFamilyMember.set("hgt", lines);
    const fillFamily = deps.view.field === null ? null : familyOf(deps.view.field);
    if (deps.view.field !== null && fillFamily !== null) deps.lastFamilyMember.set(fillFamily, deps.view.field);
    if (deps.view.field !== null) deps.lastField = deps.view.field;
    // The level row: the fill's surfaces when its family has several, and the
    // lines' whenever the run has a surface to chart, with ALONE for the
    // lines-alone view.
    deps.renderLevelRow();
    // The particle overlay belongs to the vector fields, so its switch appears
    // with them.
    deps.particlesToggle.hidden = !session.vector && !deps.compositeFlowPublished() && !deps.fireWind.borrowed;
    // The volume switch belongs to a 2D field on a run that ships a volume.
    deps.syncVolumeTile();
    // The field section follows the field on screen: its tile shows beside
    // the core ones while it is there.
    if (deps.page.manifest) deps.syncFieldTiles(deps.page.manifest);
    deps.syncRail();
    deps.syncRailDensity();
    if (deps.page.activeCase !== null) deps.endCaseOpening();
  }

  return {
    renderLegendKey,
    updateModelPresentation,
    updateVariablePresentation,
  };
}
