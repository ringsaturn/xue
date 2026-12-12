// The export sheet: both loop exports start here. The capture and the
// encoders are gifexport.ts and mp4export.ts; this is the controller.
import type { Map as MaplibreMap } from "maplibre-gl";
import type { PageState } from "../../app/pagestate";
import { formatBytes } from "../../ui/format";
import { locale, onLocaleChange, t } from "../../ui/i18n/i18n";
import { FPS_LADDER, type PlaybackFps, parseStoredFps } from "../../ui/playback";
import { createSheet } from "../../ui/sheet";
import { captionText } from "../case/casecaptions";
import type { WindParticleLayer } from "../particles/particles";
import {
  deliverFile,
  deliverGif,
  exportFileName,
  exportGif,
  GIF_MAX_FRAMES,
  type GifHost,
  type GifProgress,
  gifFileName,
  gifFrameWindow,
  gifSize,
} from "./gifexport";
import {
  deliverMp4,
  exportMp4,
  isMp4ExportSupported,
  MP4_DEFAULT_SIZE,
  MP4_FPS,
  MP4_MAX_FRAMES,
  type Mp4SizeId,
  mp4Bitrate,
  mp4FileName,
  mp4Size,
  mp4SizeChoices,
  mp4SizeRung,
  parseStoredMp4Size,
} from "./mp4export";
import { chartReady, leavePaper, type PrintSheetDeps, prepareChart, printAllowedNow, printPrepared } from "./printmap";

/** What the export sheet reads off the page: its own elements, the
 * playhead and the axis (live, through getters), and the transport it
 * drives while a loop is cut. */
export interface ExportSheetDeps {
  /** The page state this controller reads (`pagestate.ts`). */
  readonly page: Readonly<
    Pick<PageState, "activeCase" | "activeFrameIndex" | "activeVariable" | "playbackFps" | "playing">
  >;
  /** The localStorage keys the choices are kept under. */
  readonly MP4_SIZE_KEY: string;
  readonly EXPORT_FORMAT_KEY: string;
  readonly EXPORT_FPS_KEY: string;
  readonly map: MaplibreMap;
  readonly slider: HTMLInputElement;
  readonly exportTrigger: HTMLButtonElement;
  readonly exportSheet: HTMLElement;
  readonly exportFormatGroup: HTMLElement;
  readonly exportSizeGroup: HTMLElement;
  readonly exportFpsGroup: HTMLElement;
  readonly exportStart: HTMLInputElement;
  readonly exportEnd: HTMLInputElement;
  readonly exportStartValue: HTMLOutputElement;
  readonly exportEndValue: HTMLOutputElement;
  readonly exportSummary: HTMLElement;
  readonly exportProgress: HTMLElement;
  readonly exportRun: HTMLButtonElement;
  readonly exportPrint: HTMLButtonElement;
  readonly exportImage: HTMLButtonElement;
  readonly legend: HTMLElement;
  /** What the printed chart reads off the page. */
  readonly printDeps: PrintSheetDeps;
  readonly exportRing: SVGCircleElement;
  readonly variableCode: HTMLElement;
  readonly variableTitle: HTMLElement;
  readonly windLayer: WindParticleLayer | null;
  readonly formatDate: (value: string | number) => string;
  readonly frameCount: () => number;
  readonly isStaticAxis: () => boolean;
  readonly frameHoldMs: (index: number) => number;
  readonly showingObservations: () => boolean;
  readonly showingDailyRecord: () => boolean;
  /** Whether the case is a record of years, whose frames `formatLead`
   * names by their year and nothing names by an instant. */
  readonly showingYearlyRecord: () => boolean;
  readonly formatUtcDay: (validTime: number) => string;
  readonly frameValidTime: (index: number) => number;
  readonly formatLead: (index: number) => string;
  readonly stopPlayback: () => void;
  readonly blendFrames: (index: number, next: number, weight: number) => boolean;
  readonly traceExportLabels: (index: number, weight: number) => Promise<void>;
  readonly startPlayback: () => void;
  readonly trySelectFrame: (index: number) => boolean;
  /** A swipe comparison open on the map, as the file draws it. */
  readonly compareSides: () => { split: number; a: string; b: string } | null;
}

/** The export sheet's controller: format, size, rate and span choices,
 * the size estimate, and the GIF / MP4 loop export it runs. */
/** The notices the credit line shows for the data on screen, then the
 * basemap's, after the site's address. Which notices are on is the
 * stylesheet's call (`body[data-model]`, `body[data-credits]`), and a
 * notice's own display reads it even where the line itself is hidden. */
export function sourceCredit(): string {
  const notices = [...document.querySelectorAll<HTMLElement>(".source-credit")]
    .filter((credit) => getComputedStyle(credit).display !== "none")
    .map((credit) =>
      (credit.textContent ?? "")
        .replace(/\s+/g, " ")
        .replace(/\s*;\s*$/, "")
        .trim(),
    );
  return [window.location.host, ...notices, "© OpenStreetMap, Protomaps"].join("; ");
}

export function createExportSheet(deps: ExportSheetDeps) {
  const {
    MP4_SIZE_KEY,
    EXPORT_FORMAT_KEY,
    EXPORT_FPS_KEY,
    map,
    slider,
    exportTrigger,
    exportSheet,
    exportFormatGroup,
    exportSizeGroup,
    exportFpsGroup,
    exportStart,
    exportEnd,
    exportStartValue,
    exportEndValue,
    exportSummary,
    exportProgress,
    exportRun,
    exportPrint,
    exportImage,
    exportRing,
    variableCode,
    variableTitle,
    formatDate,
    frameCount,
    isStaticAxis,
    frameHoldMs,
    showingObservations,
    showingDailyRecord,
    showingYearlyRecord,
    formatUtcDay,
    frameValidTime,
    formatLead,
    stopPlayback,
    blendFrames,
    traceExportLabels,
    startPlayback,
    trySelectFrame,
  } = deps;
  /** The loop export under way, GIF or MP4, aborted by a second press or by a
   * new dataset. One at a time: an export drives the playhead. */
  let loopExport: AbortController | null = null;

  /** The model and code line, with the forecast cycle the frames come
   * from as the page's stamp names it: a lead alone says little once an
   * older cycle can be on screen. An observation window has no cycle, and
   * neither has a record of days or of years. */
  function runnedCode(): string {
    const code = variableCode.textContent ?? "";
    if (showingObservations() || showingDailyRecord() || showingYearlyRecord()) return code;
    const label = document.getElementById("run-time-label")?.textContent?.trim() ?? "";
    const run = document.getElementById("run-time")?.textContent?.trim() ?? "";
    return run && run !== "--" ? `${code} · ${label} ${run}` : code;
  }

  const gifHost: GifHost = {
    map,
    show: (index) => trySelectFrame(index),
    blend: (index, weight) => index + 1 < frameCount() && blendFrames(index, index + 1, weight),
    settleLabels: traceExportLabels,
    caption: (index) => ({
      title: variableTitle.textContent ?? "",
      code: runnedCode(),
      // The file travels without the capsule that names the zone, so the
      // stamp carries the offset itself.
      stamp: frameReadout(index),
      subtitle: deps.page.activeCase?.captions
        ? captionText(deps.page.activeCase.captions, frameValidTime(index), locale)
        : "",
      sides: deps.compareSides(),
    }),
    credit: sourceCredit,
    holdMs: exportHoldMs,
    mp4Size: () => mp4SizeChoice,
    holdMotion: (stepSeconds) => deps.windLayer?.setFixedStep(stepSeconds),
    stepMotion: () => deps.windLayer?.armStep(),
  };

  type ExportFormat = "gif" | "mp4";

  /** What the sheet is set to; format, size and rate are kept across visits,
   * so saving again is a press on the corner button and one on EXPORT. */
  let exportFormat: ExportFormat = "gif";
  let mp4SizeChoice: Mp4SizeId = MP4_DEFAULT_SIZE;
  /** The file's rate, null while it follows the playback rate. */
  let exportFpsChoice: PlaybackFps | null = null;
  let mp4Supported = false;
  /** The span of frames, kept while the time axis keeps its length; a new
   * axis starts again from the frame on screen. */
  let exportRange: { start: number; end: number; count: number } | null = null;
  /** What the running export last reported, for the sheet opened mid-way. */
  let exportStatus = "";
  /** Set when the last export failed, until the next one or a new dataset. */
  let exportFailed = false;

  /** GIF bytes per pixel per frame, a rough mean of map loops through the
   * 256-colour encoder (a dry, flat field comes in under it, a busy radar
   * loop over); the sheet's figure is labelled as an estimate. */
  const GIF_BYTES_PER_PIXEL = 0.35;

  function exportFps(): PlaybackFps {
    return exportFpsChoice ?? deps.page.playbackFps;
  }

  /** A frame's hold in the file: its playback hold at the rate chosen for the
   * file rather than the rate playing. */
  function exportHoldMs(index: number): number {
    return (frameHoldMs(index) * deps.page.playbackFps) / exportFps();
  }

  function remember(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Preference just won't persist.
    }
  }

  /** One of the two files the loop is saved as. */
  interface LoopExportKind {
    /** What the format reads in the sheet, an instrument word in every locale. */
    idle: string;
    /** Frames of data in one file at most. */
    maxFrames: number;
    /** The share of the progress the capture takes; encoding takes the rest. */
    captureShare: number;
    run: (
      host: GifHost,
      frames: number[],
      onProgress: (progress: GifProgress) => void,
      signal: AbortSignal,
    ) => Promise<Blob>;
    fileName: (code: string, stamp: number | string) => string;
    deliver: (blob: Blob, name: string) => Promise<void>;
  }

  const LOOP_EXPORTS: Record<ExportFormat, LoopExportKind> = {
    gif: {
      idle: "GIF",
      maxFrames: GIF_MAX_FRAMES,
      // The GIF's palette and LZW pass happen after the capture, in a worker.
      captureShare: 0.8,
      run: exportGif,
      fileName: gifFileName,
      deliver: deliverGif,
    },
    mp4: {
      idle: "MP4",
      maxFrames: MP4_MAX_FRAMES,
      // The MP4 is encoded as it is captured; the flush at the end is short.
      captureShare: 0.95,
      run: exportMp4,
      fileName: mp4FileName,
      deliver: deliverMp4,
    },
  };

  /** The frames the file will hold: the span set in the sheet, or the
   * stretch from the frame on screen onward, cut to the format's ceiling. */
  function exportFrames(): number[] {
    const count = frameCount();
    const max = LOOP_EXPORTS[exportFormat].maxFrames;
    if (!exportRange || exportRange.count !== count) {
      const span = gifFrameWindow(count, deps.page.activeFrameIndex ?? Number(slider.value), max);
      exportRange = { start: span[0] ?? 0, end: span[span.length - 1] ?? 0, count };
    }
    const start = Math.min(Math.max(0, exportRange.start), count - 1);
    const end = Math.min(Math.max(start, exportRange.end), count - 1, start + max - 1);
    exportRange = { start, end, count };
    return Array.from({ length: end - start + 1 }, (_, offset) => start + offset);
  }

  /** The pixel size of the file for the canvas as it is now. */
  function exportPixels(): { width: number; height: number } {
    const canvas = map.getCanvas();
    if (exportFormat === "gif") return gifSize(canvas.width, canvas.height);
    const rung = mp4SizeRung(mp4SizeChoice, canvas.width, canvas.height);
    return mp4Size(canvas.width, canvas.height, rung.width, rung.height);
  }

  /** A frame as the file's stamp and the sheet's span name it: a record's
   * year or UTC day, an observation's time, a forecast's lead and valid
   * time. */
  function frameReadout(index: number): string {
    if (showingYearlyRecord()) return formatLead(index);
    if (showingDailyRecord()) return `${formatUtcDay(frameValidTime(index))} UTC`;
    return showingObservations()
      ? formatDate(frameValidTime(index))
      : `${formatLead(index)} · ${formatDate(frameValidTime(index))}`;
  }

  /** What a file is named by (`exportFileName`): the frame's valid time, or
   * its year on a record of years. */
  function fileStamp(index: number): number | string {
    return showingYearlyRecord() ? formatLead(index) : frameValidTime(index);
  }

  /** A row of mutually exclusive choices; the pressed one is checked. */
  function renderChoices<Value extends string | number>(
    group: HTMLElement,
    options: readonly { value: Value; label: string }[],
    current: Value,
    pick: (value: Value) => void,
  ): void {
    group.replaceChildren(
      ...options.map(({ value, label }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(value === current));
        button.textContent = label;
        button.disabled = loopExport !== null;
        button.addEventListener("click", () => {
          pick(value);
          renderExportSheet();
        });
        return button;
      }),
    );
  }

  /** Write the sheet from the state: the choices, the span, what the file
   * comes to, and the button's reading. */
  function renderExportSheet(): void {
    const running = loopExport !== null;
    const formats: { value: ExportFormat; label: string }[] = [{ value: "gif", label: "GIF" }];
    if (mp4Supported) formats.push({ value: "mp4", label: "MP4" });
    renderChoices(exportFormatGroup, formats, exportFormat, (value) => {
      exportFormat = value;
      remember(EXPORT_FORMAT_KEY, value);
    });
    const canvas = map.getCanvas();
    const pixels = exportPixels();
    if (exportFormat === "mp4") {
      const choices = mp4SizeChoices(canvas.width, canvas.height);
      const current = mp4SizeRung(mp4SizeChoice, canvas.width, canvas.height).id;
      renderChoices(
        exportSizeGroup,
        choices.map((rung) => ({ value: rung.id, label: rung.label })),
        current,
        (value) => {
          mp4SizeChoice = value;
          remember(MP4_SIZE_KEY, value);
        },
      );
    } else {
      // The GIF has one size, the canvas cut to what a chat takes.
      renderChoices(exportSizeGroup, [{ value: "gif", label: `${pixels.width}×${pixels.height}` }], "gif", () => {});
    }
    renderChoices(
      exportFpsGroup,
      FPS_LADDER.map((fps) => ({ value: fps, label: `${fps} FPS` })),
      exportFps(),
      (value) => {
        exportFpsChoice = value;
        remember(EXPORT_FPS_KEY, String(value));
      },
    );

    const frames = exportFrames();
    const last = Math.max(0, frameCount() - 1);
    for (const input of [exportStart, exportEnd]) {
      input.max = String(last);
      input.disabled = running || last === 0;
    }
    exportStart.value = String(frames[0] ?? 0);
    exportEnd.value = String(frames[frames.length - 1] ?? 0);
    exportStartValue.value = frameReadout(frames[0] ?? 0);
    exportEndValue.value = frameReadout(frames[frames.length - 1] ?? 0);

    exportProgress.hidden = !running;
    exportRun.textContent = t(running ? "exportCancel" : "exportRun");
    exportRun.classList.toggle("is-busy", running);
    exportRun.disabled = !running && (!deps.page.activeVariable || isStaticAxis());
    if (running) {
      exportSummary.textContent = exportStatus;
      return;
    }
    const seconds = frames.reduce((sum, index) => sum + exportHoldMs(index), 0) / 1000;
    const bytes =
      exportFormat === "mp4"
        ? (mp4Bitrate(pixels.width, pixels.height, MP4_FPS) * seconds) / 8
        : pixels.width * pixels.height * frames.length * GIF_BYTES_PER_PIXEL;
    const summary = t("exportSummary", {
      size: `${pixels.width}×${pixels.height}`,
      frames: frames.length,
      seconds: seconds.toFixed(seconds < 10 ? 1 : 0),
      bytes: formatBytes(bytes),
    });
    exportSummary.textContent = exportFailed ? `${t("exportFailed")} · ${summary}` : summary;
  }

  /** Move one end of the span; the other follows when the span would turn
   * over or outgrow the format's ceiling. */
  function setExportBound(which: "start" | "end", value: number): void {
    const frames = exportFrames();
    const max = LOOP_EXPORTS[exportFormat].maxFrames;
    let start = frames[0] ?? 0;
    let end = frames[frames.length - 1] ?? 0;
    if (which === "start") {
      start = value;
      end = Math.min(Math.max(end, start), start + max - 1);
    } else {
      end = value;
      start = Math.max(Math.min(start, end), end - max + 1);
    }
    exportRange = { start, end, count: frameCount() };
    renderExportSheet();
  }

  /** The progress on the corner button's ring and in the open sheet. */
  function showExportProgress(kind: LoopExportKind, progress: GifProgress): void {
    const share = progress.phase === "capture" ? kind.captureShare : 1 - kind.captureShare;
    const base = progress.phase === "capture" ? 0 : kind.captureShare;
    const fraction = base + share * (progress.total > 0 ? progress.done / progress.total : 0);
    const percentDone = Math.round(fraction * 100);
    exportRing.style.strokeDasharray = `${percentDone} 100`;
    exportProgress.style.setProperty("--export-progress", String(percentDone));
    exportStatus =
      progress.phase === "capture"
        ? t("exportCapturing", { done: progress.done, total: progress.total })
        : t("exportEncoding", { percent: percentDone });
    if (!exportSheet.hidden) exportSummary.textContent = exportStatus;
  }

  function setExportRunning(running: boolean): void {
    exportTrigger.classList.toggle("is-busy", running);
    exportRing.style.strokeDasharray = "0 100";
    exportProgress.style.setProperty("--export-progress", "0");
    // A running export stays reachable to cancel even once the axis is gone.
    if (running) exportTrigger.disabled = false;
    if (!exportSheet.hidden) renderExportSheet();
  }

  /** Whether the loop can be saved now: a time axis, and no export running. */
  function setLoopExportEnabled(enabled: boolean): void {
    exportTrigger.disabled = !enabled && !loopExport;
    if (!enabled) exportFailed = false;
    if (!exportSheet.hidden) renderExportSheet();
  }

  /** Capture the loop as the sheet is set and hand the file over, then put
   * the frame and the playback back as they were; a press while it runs
   * cancels it. */
  async function saveLoop(): Promise<void> {
    if (loopExport) {
      loopExport.abort();
      return;
    }
    if (!deps.page.activeVariable || isStaticAxis()) return;
    const kind = LOOP_EXPORTS[exportFormat];
    const controller = new AbortController();
    loopExport = controller;
    exportFailed = false;
    exportStatus = "";
    const resumeVariable = deps.page.activeVariable;
    const resumeIndex = deps.page.activeFrameIndex ?? Number(slider.value);
    const resumePlaying = deps.page.playing;
    stopPlayback();
    const frames = exportFrames();
    setExportRunning(true);
    const name = kind.fileName(variableCode.textContent ?? "", fileStamp(frames[0]!));
    // A label placed anew fades in over the map's fade duration (300 ms), and
    // every picture of a loop places the contour labels anew: captured
    // mid-fade they flicker from picture to picture. The file has its own
    // clock, so its labels are placed at full strength.
    const fadeDuration = map._fadeDuration;
    map._fadeDuration = 0;
    try {
      const blob = await kind.run(gifHost, frames, (progress) => showExportProgress(kind, progress), controller.signal);
      await kind.deliver(blob, name);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        console.error(`${kind.idle} export failed`, error);
        exportFailed = true;
      }
    } finally {
      map._fadeDuration = fadeDuration;
      loopExport = null;
      setExportRunning(false);
      exportTrigger.classList.toggle("is-failed", exportFailed);
      if (exportFailed) {
        setTimeout(() => exportTrigger.classList.remove("is-failed"), 3000);
      }
      // A new dataset aborts the export and owns the frame from then on.
      if (deps.page.activeVariable === resumeVariable) {
        trySelectFrame(resumeIndex);
        if (resumePlaying) startPlayback();
      } else {
        exportTrigger.disabled = isStaticAxis();
      }
    }
  }

  /** The still under way, one at a time. */
  let stillBusy = false;

  /** Save the frame on screen as a PNG, with its legend and credits. */
  async function saveStill(): Promise<void> {
    if (stillBusy) return;
    stillBusy = true;
    exportImage.disabled = true;
    exportFailed = false;
    try {
      const index = deps.page.activeFrameIndex ?? Number(slider.value);
      // The legend painter comes with the first still saved.
      const { exportStill } = await import("./stillexport");
      const blob = await exportStill(gifHost, index, deps.legend);
      await deliverFile(blob, exportFileName(variableCode.textContent ?? "", fileStamp(index), "png"), "image/png");
    } catch (error) {
      console.error("PNG export failed", error);
      exportFailed = true;
    } finally {
      stillBusy = false;
      exportImage.disabled = false;
      if (!exportSheet.hidden) renderExportSheet();
    }
  }

  /** Where the print button stands: the chart being made ready, or ready
   * and waiting for the tap that opens the dialog. */
  let printState: "idle" | "preparing" | "ready" = "idle";
  /** Set while the sheet is shut for the print itself, which keeps the
   * paper ground for it. */
  let closingForPrint = false;

  function renderPrintButton(): void {
    exportPrint.textContent = t(
      printState === "preparing" ? "exportPrintPreparing" : printState === "ready" ? "exportPrintReady" : "exportPrint",
    );
    exportPrint.disabled = printState === "preparing";
    exportPrint.classList.toggle("is-ready", printState === "ready");
  }

  function printNow(): void {
    printState = "idle";
    closingForPrint = true;
    sheetControl?.close();
    closingForPrint = false;
    renderPrintButton();
    printPrepared();
  }

  /** The print: the paper chart is made ready first, which takes the
   * basemap's tiles; a phone drops a print opened that long after the tap,
   * so the button then asks for a second tap and prints in that. */
  async function startPrint(): Promise<void> {
    if (chartReady()) {
      printNow();
      return;
    }
    if (printState !== "idle") return;
    printState = "preparing";
    renderPrintButton();
    try {
      await prepareChart(deps.printDeps);
    } catch (error) {
      console.error("print preparation failed", error);
    }
    if (!chartReady()) {
      printState = "idle";
      renderPrintButton();
      return;
    }
    if (printAllowedNow()) {
      printNow();
      return;
    }
    printState = "ready";
    renderPrintButton();
    exportPrint.focus();
  }

  /** The trigger, the sheet's controls and the stored choices, wired where
   * the page's other transport controls are. */
  let sheetControl: ReturnType<typeof createSheet> | null = null;

  function attachExportSheet(): void {
    // A tap opens the sheet; a long press saves again as the sheet was last
    // set, and the tap that ends it must not open the sheet as well.
    let exportLongPress = 0;
    let exportLongPressed = false;
    const EXPORT_LONG_PRESS_MS = 550;
    sheetControl = createSheet({
      trigger: exportTrigger,
      sheet: exportSheet,
      canOpen: () => {
        if (!exportLongPressed) return true;
        exportLongPressed = false;
        return false;
      },
      initialFocus: () => exportRun,
      onClose: () => {
        // Shut without printing: the screen comes back.
        if (closingForPrint || printState === "idle") return;
        printState = "idle";
        leavePaper();
        renderPrintButton();
      },
    });
    exportTrigger.addEventListener("click", () => {
      if (!exportSheet.hidden) renderExportSheet();
    });
    exportTrigger.addEventListener("pointerdown", (event) => {
      exportLongPressed = false;
      if (event.button !== 0 || loopExport) return;
      window.clearTimeout(exportLongPress);
      exportLongPress = window.setTimeout(() => {
        exportLongPressed = true;
        navigator.vibrate?.(12);
        void saveLoop();
      }, EXPORT_LONG_PRESS_MS);
    });
    for (const type of ["pointerup", "pointerleave", "pointercancel"] as const) {
      exportTrigger.addEventListener(type, () => window.clearTimeout(exportLongPress));
    }
    // The press is held on purpose; no callout or menu over it.
    exportTrigger.addEventListener("contextmenu", (event) => event.preventDefault());
    exportRun.addEventListener("click", () => void saveLoop());
    exportImage.addEventListener("click", () => void saveStill());
    exportPrint.addEventListener("click", () => void startPrint());
    exportStart.addEventListener("input", () => setExportBound("start", Number(exportStart.value)));
    exportEnd.addEventListener("input", () => setExportBound("end", Number(exportEnd.value)));
    // MP4 is offered only where the browser can encode H.264 itself.
    void isMp4ExportSupported().then((supported) => {
      mp4Supported = supported;
      if (!supported && exportFormat === "mp4") exportFormat = "gif";
      if (!exportSheet.hidden) renderExportSheet();
    });
    // The choices stick across visits like the playback rate; the size the
    // canvas cannot fill falls to the largest it can when the file is cut.
    try {
      mp4SizeChoice = parseStoredMp4Size(localStorage.getItem(MP4_SIZE_KEY)) ?? MP4_DEFAULT_SIZE;
      const format = localStorage.getItem(EXPORT_FORMAT_KEY);
      if (format === "gif" || format === "mp4") exportFormat = format;
      exportFpsChoice = parseStoredFps(localStorage.getItem(EXPORT_FPS_KEY));
    } catch {
      // Defaults stand.
    }
    window.addEventListener("resize", () => {
      if (!exportSheet.hidden) renderExportSheet();
    });
    onLocaleChange(() => {
      renderPrintButton();
      if (!exportSheet.hidden) renderExportSheet();
    });
  }

  return {
    setLoopExportEnabled,
    attachExportSheet,
    get loopExport() {
      return loopExport;
    },
  };
}
