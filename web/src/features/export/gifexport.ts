import type { Map as MaplibreMap } from "maplibre-gl";
import { lightPaper } from "../../ui/tokens";
import type { GifWorkerRequest, GifWorkerResponse } from "./gif.worker";
import type { Mp4SizeId } from "./mp4export";

/**
 * The loop on screen saved as an animated GIF: the frames from the one
 * showing onward, each captured off the map's canvas as it is drawn, with
 * the variable, the valid time and the credits burnt in (a GIF travels
 * without the page around it, and the credits are owed wherever the picture
 * goes). The legend is not drawn: the colours are the palette's, and the
 * code names the field.
 */

/** Frames in one loop at most: two days of hourly frames. */
export const GIF_MAX_FRAMES = 48;
/** Wider than this the file grows past what a chat will take, for nothing a
 * phone can show. */
export const GIF_MAX_WIDTH = 720;
/** How long one frame may take to arrive before the export gives up. */
const FRAME_TIMEOUT_MS = 30_000;
/** How long a frame waits on the map's own sources (the imagery's tiles for
 * a new day, the fire marks' features for a new hour) before it is taken
 * as it stands. */
const SOURCES_TIMEOUT_MS = 10_000;
/** How long a picture waits on its contour labels' trace before it is
 * taken with the labels it has. */
const LABELS_TIMEOUT_MS = 5_000;

export interface GifCaption {
  /** The variable's name, `Precipitation Rate`. */
  title: string;
  /** The model and code line, `GFS / PRATE SFC`, with the cycle for a
   * forecast. */
  code: string;
  /** The frame's stamp: lead and valid time. */
  stamp: string;
  /** A showcase case's caption at the frame's valid time, drawn as a
   * subtitle over the stamp; absent or empty, none. */
  subtitle?: string;
  /** A swipe comparison on the map: where the split sits, as a fraction
   * of the width, and what each side is. The page's handle and tags are
   * not on the map's canvas, so the file draws its own. */
  sides?: { split: number; a: string; b: string } | null;
}

export interface GifHost {
  map: MaplibreMap;
  /** Show the frame if it is decoded, and ask for it otherwise. */
  show(index: number): boolean;
  caption(index: number): GifCaption;
  /** The credit line the data and the basemap ask for. */
  credit(): string;
  /** How long the frame is held in playback, in milliseconds. */
  holdMs(index: number): number;
  /** Sweep the picture `weight` of the way from the frame shown toward the
   * next, as playback does between steps; false when the next frame is not
   * decoded (the picture then holds, as it does on screen). Exports that
   * sample between frames use it; the GIF never does. */
  blend?(index: number, weight: number): boolean;
  /** Trace the contour labels for the picture about to be taken, `weight` of
   * the way toward the next frame, and resolve once they are on the map:
   * the lines sweep with the picture, and labels left on the frame before
   * would jump at every step. */
  settleLabels?(index: number, weight: number): Promise<void>;
  /** The size the MP4 is cut to (`mp4export.ts`); 1080p when absent. */
  mp4Size?(): Mp4SizeId;
  /** Put the animated marks (the wind particles) on a fixed step per
   * captured picture, or back on the wall clock with null. */
  holdMotion?(stepSeconds: number | null): void;
  /** Let the next render advance one step of the held clock. */
  stepMotion?(): void;
}

/** What the frames are drawn onto, once the basemap is in. */
export interface CaptureTarget {
  /** What the export is called in its errors: `GIF`, `MP4`. */
  kind: string;
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  credit: string;
}

export interface GifProgress {
  phase: "capture" | "encode";
  done: number;
  total: number;
}

/** The frames a loop covers: from the frame on screen onward, and back from
 * it when the axis ends first, so a loop opened near the end still runs
 * `max` frames long. */
export function gifFrameWindow(count: number, current: number, max = GIF_MAX_FRAMES): number[] {
  const length = Math.min(count, max);
  const start = Math.max(0, Math.min(current, count - length));
  return Array.from({ length }, (_, offset) => start + offset);
}

/** `xue-gfs-prate-sfc-20261005t1200z.gif`: the code line and the first
 * frame's valid time, in characters every file system takes. A frame of a
 * record of years has no valid time, and `stamp` is its year as text:
 * `xue-era5-tmp-2m-1979.gif`. */
export function exportFileName(code: string, stamp: number | string, extension: string): string {
  const slug = (text: string): string =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const named =
    typeof stamp === "number"
      ? `${new Date(stamp).toISOString().slice(0, 16).replace(/[-:]/g, "").toLowerCase()}z`
      : slug(stamp);
  return `xue-${slug(code) || "map"}-${named}.${extension}`;
}

export function gifFileName(code: string, stamp: number | string): string {
  return exportFileName(code, stamp, "gif");
}

/** The captured size: the canvas's own pixels, scaled down to the cap. */
export function gifSize(width: number, height: number, maxWidth = GIF_MAX_WIDTH): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function exportCancelled(kind: string): DOMException {
  return new DOMException(`${kind} export cancelled`, "AbortError");
}

async function frameShown(host: GifHost, index: number, signal: AbortSignal, kind: string): Promise<void> {
  const deadline = performance.now() + FRAME_TIMEOUT_MS;
  while (!host.show(index)) {
    if (signal.aborted) throw exportCancelled(kind);
    if (performance.now() > deadline) throw new Error(`frame ${index} did not decode within ${FRAME_TIMEOUT_MS} ms`);
    await sleep(50);
  }
}

/** The basemap's tiles for this view, so the first frame is not drawn over
 * a half-loaded map. */
async function mapSettled(map: MaplibreMap): Promise<void> {
  if (map.areTilesLoaded()) return;
  await Promise.race([new Promise<void>((resolve) => map.once("idle", () => resolve())), sleep(10_000)]);
}

/** The map's sources caught up with the frame just shown: a step can move
 * the imagery to another day (new tiles) and the fire marks to another hour
 * (a GeoJSON rebuild in MapLibre's worker), and a capture taken before they
 * land shows them a step behind the field. Polled rather than awaited on
 * `idle`, which a continuously repainting layer never lets fire. */
async function sourcesSettled(map: MaplibreMap, signal: AbortSignal, kind: string): Promise<void> {
  const deadline = performance.now() + SOURCES_TIMEOUT_MS;
  while (!map.loaded() && performance.now() < deadline) {
    if (signal.aborted) throw exportCancelled(kind);
    await sleep(20);
  }
}

/** Draw the frame the map is about to render into `context`: the drawing
 * buffer is only readable in the task that drew it, which is the map's
 * `render` event, so the copy happens there. */
export function captureNextRender(map: MaplibreMap, context: CanvasRenderingContext2D): Promise<void> {
  return new Promise((resolve) => {
    map.once("render", () => {
      context.drawImage(map.getCanvas(), 0, 0, context.canvas.width, context.canvas.height);
      resolve();
    });
    map.triggerRepaint();
  });
}

export function drawCaption(context: CanvasRenderingContext2D, caption: GifCaption, credit: string): void {
  const { width, height } = context.canvas;
  // Sized off the short side, so a phone's tall frame reads like a wide one.
  const unit = Math.max(11, Math.round(Math.min(width, height) / 48));
  const pad = Math.round(unit * 0.9);
  const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace";
  context.save();
  context.textBaseline = "top";
  // The title floats on the map, so it takes the ink the page's own map
  // labels take over this basemap (--map-ink, from data-ground): dark with a
  // pale halo over a light ground, white with a dark one over a dark ground.
  const { ink, halo } = captionInk(context);
  const blur = Math.max(2, Math.round(unit / 3));
  const header = () => {
    context.font = `600 ${Math.round(unit * 1.5)}px system-ui, sans-serif`;
    context.fillText(caption.title, pad, pad);
    context.font = `500 ${unit}px ${mono}`;
    context.fillText(caption.code, pad, pad + Math.round(unit * 1.9));
  };
  context.fillStyle = ink;
  context.shadowColor = halo;
  // Twice, as the page's label shadow stacks two blurs: one alone is too
  // faint to lift the words off busy ground.
  context.shadowBlur = blur * 2;
  header();
  context.shadowBlur = blur;
  header();
  // The stamp and the credits sit on one strip along the bottom edge.
  const strip = Math.round(unit * 2.2);
  context.shadowBlur = 0;
  context.fillStyle = "rgba(0, 0, 0, 0.55)";
  context.fillRect(0, height - strip, width, strip);
  context.fillStyle = "#fff";
  context.textBaseline = "middle";
  context.font = `500 ${unit}px ${mono}`;
  context.fillText(caption.stamp, pad, height - strip / 2);
  const room = width - pad * 3 - context.measureText(caption.stamp).width;
  context.textAlign = "right";
  context.font = `500 ${Math.round(unit * 0.72)}px ${mono}`;
  let line = credit;
  while (line.length > 8 && context.measureText(line).width > room) line = `${line.slice(0, -2)}…`;
  context.fillText(line, width - pad, height - strip / 2);
  if (caption.subtitle) drawSubtitle(context, caption.subtitle, unit, height - strip - pad);
  if (caption.sides) drawSides(context, caption.sides, unit, height - strip);
  context.restore();
}

/** A swipe's split down the picture, and each side's tag beside it just
 * above the stamp strip (`bottom`), white on the strip's scrim: A's ending
 * left of the line, B's starting right of it, as on screen. */
function drawSides(
  context: CanvasRenderingContext2D,
  sides: { split: number; a: string; b: string },
  unit: number,
  bottom: number,
): void {
  const { width } = context.canvas;
  const x = Math.round(sides.split * width);
  const line = Math.max(2, Math.round(unit / 6));
  context.shadowBlur = 0;
  context.fillStyle = "rgba(0, 0, 0, 0.35)";
  context.fillRect(x - line, 0, line * 2, bottom);
  context.fillStyle = "#fff";
  context.fillRect(x - Math.floor(line / 2), 0, line, bottom);
  const size = Math.round(unit * 0.9);
  context.font = `500 ${size}px ${getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace"}`;
  context.textBaseline = "middle";
  const gap = Math.round(unit * 0.6);
  const padX = Math.round(size * 0.5);
  const boxHeight = Math.round(size * 1.7);
  const middle = bottom - gap - boxHeight / 2;
  const tag = (text: string, side: "a" | "b") => {
    const room = (side === "a" ? x : width - x) - gap * 2 - padX * 2;
    let label = text;
    while (label.length > 4 && context.measureText(label).width > room) label = `${label.slice(0, -2)}…`;
    if (room <= 0) return;
    const textWidth = context.measureText(label).width;
    const left = side === "a" ? x - gap - textWidth - padX * 2 : x + gap;
    context.fillStyle = "rgba(0, 0, 0, 0.55)";
    context.fillRect(left, middle - boxHeight / 2, textWidth + padX * 2, boxHeight);
    context.fillStyle = "#fff";
    context.textAlign = "left";
    context.fillText(label, left + padX, middle);
  };
  tag(sides.a, "a");
  tag(sides.b, "b");
}

/** The over-map ink of the page at this moment and a halo to set it off:
 * the canvas reads the colour back as `#rrggbb` or `rgba(…)`. */
function captionInk(context: CanvasRenderingContext2D): { ink: string; halo: string } {
  const declared = getComputedStyle(document.body).getPropertyValue("--map-ink").trim();
  context.fillStyle = "#fff";
  if (declared) context.fillStyle = declared;
  const ink = String(context.fillStyle);
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(ink);
  const [r = 255, g = 255, b = 255] = hex
    ? hex.slice(1).map((part) => Number.parseInt(part, 16))
    : (ink.match(/[\d.]+/g) ?? []).map(Number);
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b > 128;
  return { ink, halo: light ? "rgba(0, 0, 0, 0.75)" : lightPaper(0.95) };
}

/** The subtitle, centred over the stamp strip with its foot at `bottom`:
 * white on a dark scrim, as on screen, broken into at most two lines at
 * spaces or, for text written without them, anywhere. */
function drawSubtitle(context: CanvasRenderingContext2D, text: string, unit: number, bottom: number): void {
  const { width } = context.canvas;
  const size = Math.round(unit * 1.35);
  context.font = `600 ${size}px system-ui, sans-serif`;
  const room = width * 0.8;
  const lines = wrapLines(context, text, room).slice(0, 2);
  const lineHeight = Math.round(size * 1.35);
  const padX = Math.round(size * 0.8);
  const padY = Math.round(size * 0.35);
  const boxWidth = Math.max(...lines.map((line) => context.measureText(line).width)) + padX * 2;
  const boxHeight = lines.length * lineHeight + padY * 2;
  const left = (width - boxWidth) / 2;
  const top = bottom - boxHeight;
  context.fillStyle = "rgba(10, 12, 16, 0.72)";
  context.beginPath();
  context.roundRect(left, top, boxWidth, boxHeight, Math.round(size * 0.6));
  context.fill();
  context.fillStyle = "#fff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  lines.forEach((line, index) => context.fillText(line, width / 2, top + padY + lineHeight * (index + 0.5)));
}

/** `text` broken into lines no wider than `room`: at spaces where it has
 * them, between characters where it does not (Chinese, Japanese). */
export function wrapLines(
  context: Pick<CanvasRenderingContext2D, "measureText">,
  text: string,
  room: number,
): string[] {
  const tokens = text.includes(" ") ? text.split(/(?<= )/) : [...text];
  const lines: string[] = [];
  let line = "";
  for (const token of tokens) {
    if (line && context.measureText(line + token).width > room) {
      lines.push(line.trimEnd());
      line = token.trimStart();
    } else {
      line += token;
    }
  }
  if (line) lines.push(line.trimEnd());
  return lines;
}

/** The canvas an export draws its frames onto, ready once the basemap's
 * tiles are in. */
export async function prepareCapture(
  host: GifHost,
  size: { width: number; height: number },
  kind: string,
): Promise<CaptureTarget> {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(`2D canvas unavailable for the ${kind}`);
  await mapSettled(host.map);
  return { kind, canvas, context, credit: host.credit() };
}

/** Draw one frame onto the target: shown, captured as the map renders it,
 * captioned. With a weight the picture is swept toward the next frame first;
 * when that frame is not decoded yet it is shown once to ask for it, and the
 * sweep is retried from the frame itself. */
export async function captureFrame(
  host: GifHost,
  index: number,
  target: CaptureTarget,
  signal: AbortSignal,
  weight = 0,
): Promise<void> {
  await frameShown(host, index, signal, target.kind);
  if (weight > 0 && host.blend && !host.blend(index, weight)) {
    await frameShown(host, index + 1, signal, target.kind);
    await frameShown(host, index, signal, target.kind);
    host.blend(index, weight);
  }
  if (host.settleLabels) {
    await Promise.race([host.settleLabels(index, weight), sleep(LABELS_TIMEOUT_MS)]);
  }
  await sourcesSettled(host.map, signal, target.kind);
  host.stepMotion?.();
  await captureNextRender(host.map, target.context);
  drawCaption(target.context, host.caption(index), target.credit);
}

/** Capture the frames and encode them; resolves to the file. The map keeps
 * whatever frame was last captured, and the caller puts its own back. */
export async function exportGif(
  host: GifHost,
  frames: number[],
  onProgress: (progress: GifProgress) => void,
  signal: AbortSignal,
): Promise<Blob> {
  const source = host.map.getCanvas();
  const size = gifSize(source.width, source.height);
  const target = await prepareCapture(host, size, "GIF");
  const captured: ArrayBuffer[] = [];
  const delays: number[] = [];
  for (const [position, index] of frames.entries()) {
    await captureFrame(host, index, target, signal);
    captured.push(target.context.getImageData(0, 0, size.width, size.height).data.buffer as ArrayBuffer);
    delays.push(host.holdMs(index));
    onProgress({ phase: "capture", done: position + 1, total: frames.length });
  }
  if (signal.aborted) throw exportCancelled("GIF");
  const worker = new Worker(new URL("./gif.worker.ts", import.meta.url), { type: "module" });
  try {
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(exportCancelled("GIF")), { once: true });
      worker.onerror = (event) => reject(new Error(event.message || "GIF worker failed"));
      worker.onmessage = (event: MessageEvent<GifWorkerResponse>) => {
        const message = event.data;
        if (message.type === "progress") onProgress({ phase: "encode", done: message.done, total: message.total });
        else resolve(message.bytes);
      };
      const request: GifWorkerRequest = { width: size.width, height: size.height, frames: captured, delays };
      worker.postMessage(request, captured);
    });
    return new Blob([bytes], { type: "image/gif" });
  } finally {
    worker.terminate();
  }
}

export function deliverGif(blob: Blob, name: string): Promise<void> {
  return deliverFile(blob, name, "image/gif");
}

/** Hand the file over: the share sheet where a phone has one for files,
 * a download everywhere else. */
export async function deliverFile(blob: Blob, name: string, type: string): Promise<void> {
  const file = new File([blob], name, { type });
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  if (coarse && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      // Dismissing the sheet is not a failure; anything else falls through
      // to the download.
      if (error instanceof DOMException && error.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
