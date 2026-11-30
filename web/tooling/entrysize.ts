/** The first load's budget: what a built viewer page pulls in before it can
 * draw — its entry script and every `modulepreload` link Vite wrote beside
 * it — summed raw and gzipped, and held to `size-budget.json`. Workers, the
 * WASM decoder, fonts, stylesheets and data come after and are not counted;
 * a chunk loaded with `import()` is not preloaded and so is not counted
 * either, which is the point of deferring one.
 *
 *   node web/tooling/entrysize.ts [dist] [budget.json]
 *
 * after `vite build`; it prints a table per page and exits non-zero when a
 * page's gzip total is over the budget, or a page or a file it names is
 * missing. `tests/web/entrysize.test.ts` holds the parsing and the sums. */

import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

/** The scripts a page's first load fetches, in document order and once
 * each: the module entry (`<script type="module" src>`) and the
 * `<link rel="modulepreload" href>` Vite writes for its static imports. An
 * inline script, a JSON-LD block and an external URL are not the page's own
 * bundle and are left out. */
export function entryScripts(html: string): string[] {
  const out: string[] = [];
  const add = (url: string | null): void => {
    if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//") || out.includes(url)) return;
    out.push(url);
  };
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (attribute(tag, "type") === "module") add(attribute(tag, "src"));
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = (attribute(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    if (rel.includes("modulepreload")) add(attribute(tag, "href"));
  }
  return out;
}

/** One attribute's value in a start tag, quoted or not; null when absent. */
function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

/** The file a page's URL names: a root path (`/assets/…`, the per-dataset
 * and per-language copies) from the build's root, a relative one
 * (`./assets/…`) from the page's own directory. */
export function assetPath(dist: string, page: string, url: string): string {
  const path = decodeURIComponent(url.replace(/[?#].*$/, ""));
  return path.startsWith("/") ? join(dist, path) : resolve(dirname(join(dist, page)), path);
}

export interface EntryFile {
  url: string;
  raw: number;
  gzip: number;
}

export interface EntrySize {
  page: string;
  files: EntryFile[];
  raw: number;
  gzip: number;
}

/** The sizes of what `page` (a path under `dist`) loads first. Gzip at the
 * default level, near what a CDN serves. */
export function measurePage(
  dist: string,
  page: string,
  read: (path: string) => Uint8Array = (path) => readFileSync(path),
): EntrySize {
  const urls = entryScripts(new TextDecoder().decode(read(join(dist, page))));
  if (urls.length === 0) throw new Error(`${page}: no module entry script`);
  const files = urls.map((url) => {
    const bytes = read(assetPath(dist, page, url));
    return { url, raw: bytes.byteLength, gzip: gzipSync(bytes).byteLength };
  });
  return {
    page,
    files,
    raw: files.reduce((sum, file) => sum + file.raw, 0),
    gzip: files.reduce((sum, file) => sum + file.gzip, 0),
  };
}

export interface SizeBudget {
  pages: string[];
  gzipBytes: number;
}

/** A budget file's pages and ceiling, refused when it is not one. */
export function parseBudget(text: string): SizeBudget {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) throw new Error("size budget: not an object");
  const { pages, gzipBytes } = value as Record<string, unknown>;
  if (!Array.isArray(pages) || pages.length === 0 || !pages.every((page) => typeof page === "string")) {
    throw new Error("size budget: pages must be a non-empty list of page files");
  }
  if (typeof gzipBytes !== "number" || !Number.isFinite(gzipBytes) || gzipBytes <= 0) {
    throw new Error("size budget: gzipBytes must be a positive number");
  }
  return { pages, gzipBytes };
}

const kib = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;

/** The table for one page, and the line that says how it stands. */
export function report(size: EntrySize, budget: number): string {
  const width = Math.max(4, ...size.files.map((file) => file.url.length));
  const row = (name: string, raw: string, gzip: string): string =>
    `${name.padEnd(width)}  ${raw.padStart(12)}  ${gzip.padStart(12)}`;
  const lines = [
    `${size.page}: entry + ${size.files.length - 1} modulepreload`,
    row("file", "raw", "gzip"),
    ...size.files.map((file) => row(file.url, kib(file.raw), kib(file.gzip))),
    row("total", kib(size.raw), kib(size.gzip)),
    `${size.gzip <= budget ? "ok" : "OVER"}: ${size.page} ${size.gzip} gzip bytes (${kib(size.gzip)}), ${size.raw} raw; budget ${budget} (${kib(budget)}), ${((size.gzip / budget) * 100).toFixed(1)}% of it`,
  ];
  return lines.join("\n");
}

/** Measure every page the budget names: whether all are within it, and
 * the numbers as a Markdown table. */
export function check(
  dist: string,
  budget: SizeBudget,
  log: (text: string) => void = console.log,
): { ok: boolean; summary: string } {
  let ok = true;
  const summary: string[] = ["| page | files | raw | gzip | budget |", "|---|---:|---:|---:|---:|"];
  for (const page of budget.pages) {
    let size: EntrySize;
    try {
      size = measurePage(dist, page);
    } catch (error) {
      log(`FAIL: ${page}: ${error instanceof Error ? error.message : String(error)}`);
      ok = false;
      continue;
    }
    log(report(size, budget.gzipBytes));
    log("");
    if (size.gzip > budget.gzipBytes) ok = false;
    summary.push(
      `| ${page} | ${size.files.length} | ${size.raw} (${kib(size.raw)}) | ${size.gzip} (${kib(size.gzip)}) | ${budget.gzipBytes} (${kib(budget.gzipBytes)}) |`,
    );
  }
  return { ok, summary: `### First-load JS\n\n${summary.join("\n")}\n` };
}

// Run as a script (`node web/tooling/entrysize.ts`), not when imported.
const script = process.argv[1];
if (script && /(^|[/\\])entrysize\.ts$/.test(script)) {
  const root = resolve(dirname(script), "../..");
  const dist = resolve(process.argv[2] ?? join(root, "dist"));
  const budget = parseBudget(readFileSync(process.argv[3] ?? join(root, "web/tooling/size-budget.json"), "utf8"));
  const { ok, summary } = check(dist, budget);
  // On a CI runner the numbers go on the run's page too, where the budget
  // is read off when it is tightened.
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  if (!ok) process.exitCode = 1;
}
