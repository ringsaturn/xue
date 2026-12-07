// The module graph of web/src, read from the import and export-from
// specifiers without a build, held to the directory layering of
// docs/contribution/frontend.md ("Module map") and to what a worker or a
// page other than the viewer may load.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const SRC = join(ROOT, "web/src");

/** Lower layers first; a module imports only from its own rank or below.
 * Directories of one rank may import each other. */
const RANK: Record<string, number> = {
  schema: 0,
  site: 1,
  ui: 1,
  data: 2,
  decode: 3,
  render: 3,
  derive: 4,
  map: 4,
  features: 5,
  products: 5,
  app: 6,
  pages: 6,
};

/** Imports that go up the layers today. The list may only shrink: a new
 * upward import fails, and so does an entry that no longer exists. */
const UPWARD: Record<string, string[]> = {
  "data/chartpresets.ts": ["derive/thickness.ts"],
  "data/gridmap.ts": ["render/mercator.ts"],
  "data/tiers.ts": ["render/tiles.ts"],
  "decode/columnsource.ts": ["app/session.ts", "app/urlstate.ts"],
  "decode/zarr/channel.ts": ["app/session.ts", "app/urlstate.ts"],
  "derive/derived.ts": [
    "app/pagestate.ts",
    "app/session.ts",
    "app/urlstate.ts",
    "app/viewstate.ts",
    "features/particles/particles.ts",
  ],
  "features/case/caseview.ts": ["app/pagestate.ts", "app/viewstate.ts"],
  "features/crosssection/control.ts": ["app/urlstate.ts", "app/viewstate.ts", "pages/workbench/workbenchlink.ts"],
  "features/crosssection/panel.ts": ["pages/workbench/workbenchlink.ts"],
  "features/crosssection/shell.ts": ["app/urlstate.ts"],
  "features/crosssection/source.ts": ["app/session.ts", "app/urlstate.ts"],
  "features/export/exportsheet.ts": ["app/pagestate.ts"],
  "features/mosaic/mosaicview.ts": ["app/pagestate.ts", "app/rasterslot.ts", "app/session.ts", "app/sessions.ts"],
  "features/particles/particlesview.ts": ["app/pagestate.ts", "app/session.ts", "app/sessions.ts", "app/viewstate.ts"],
  "features/precipphase/precipphaseview.ts": [
    "app/pagestate.ts",
    "app/planecache.ts",
    "app/rasterslot.ts",
    "app/session.ts",
    "app/sessions.ts",
    "app/urlstate.ts",
    "app/viewstate.ts",
  ],
  "features/probe/probepanel.ts": [
    "app/pagestate.ts",
    "app/session.ts",
    "app/urlstate.ts",
    "app/viewstate.ts",
    "pages/workbench/workbenchlink.ts",
  ],
  "features/swipe/swipeview.ts": [
    "app/pagestate.ts",
    "app/rasterslot.ts",
    "app/runpicker.ts",
    "app/session.ts",
    "app/sessions.ts",
    "app/urlstate.ts",
  ],
  "features/totals/totalsview.ts": [
    "app/decodequeue.ts",
    "app/pagestate.ts",
    "app/planecache.ts",
    "app/rasterslot.ts",
    "app/session.ts",
    "app/sessions.ts",
    "app/urlstate.ts",
    "app/viewstate.ts",
  ],
  "features/volume/volumeview.ts": [
    "app/decodequeue.ts",
    "app/pagestate.ts",
    "app/planecache.ts",
    "app/session.ts",
    "app/sessions.ts",
    "app/urlstate.ts",
    "app/viewstate.ts",
  ],
  "map/mapdecor.ts": ["app/pagestate.ts", "app/urlstate.ts"],
  "map/measure.ts": ["features/case/casecontext.ts"],
  "map/relief.ts": ["app/pagestate.ts", "app/session.ts"],
  "products/airports/models.ts": ["pages/compare/series.ts"],
  "products/gibs/gibsview.ts": ["app/pagestate.ts", "app/rasterslot.ts", "app/viewstate.ts"],
  "products/tc/typhoon.ts": ["app/settingssheet.ts"],
  "render/contourlabels.ts": ["app/pagestate.ts", "app/session.ts", "map/basemap.ts"],
  "render/layer.ts": ["derive/lapse.ts", "features/mosaic/mosaic.ts", "features/precipphase/precipphase.ts"],
  "render/thicknesslabels.ts": ["app/pagestate.ts", "derive/thickness.ts"],
  "site/modelpage.ts": ["data/manifest.ts"],
  "ui/i18n/i18n.ts": ["data/modelpaths.ts", "products/tc/pages.ts"],
  "ui/units.ts": ["data/manifest.ts"],
};

/** Modules under `data/` that import `ui/` today, all for the labels of
 * fields, levels and statistics (may only shrink). A failed read is worded
 * by the page (`app/errortext.ts`), never under `data/`. */
const DATA_TO_UI = ["data/charts.ts", "data/levels.ts", "data/pressure.ts", "data/statistics.ts", "data/variables.ts"];

/** Modules under `ui/` or `app/` a worker reaches today (may only shrink). */
const WORKER_REACH: Record<string, string[]> = {};

/** What the pages other than the viewer share with it under `app/`: the
 * settings sheet, the URL codec and the words for a failed read. Every
 * other `app/` module is the viewer's own. */
const SHARED_APP = ["app/errortext.ts", "app/settingssheet.ts", "app/urlstate.ts"];

interface Edge {
  to: string;
  /** False for a type-only import, which the build erases. */
  runtime: boolean;
}

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    // web/src/wasm is generated, and not TypeScript.
    if (entry.isDirectory()) {
      if (path !== join(SRC, "wasm")) sources(path, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(relative(SRC, path));
    }
  }
  return out;
}

/** A relative specifier as the module it names under web/src, or null for
 * a package, an asset or a generated file. */
function resolveSpecifier(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = join(dirname(from), specifier.replace(/\?.*$/, ""));
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (candidate.endsWith(".ts") && existsSync(join(SRC, candidate))) return candidate;
  }
  return null;
}

// An import clause holds no parentheses or `=`, which keeps the lazy match
// inside one statement.
const STATIC_IMPORT = /^\s*(?:import|export)\s+(type\s+)?(?:([^;()=]*?)\s+from\s+)?["']([^"']+)["']/gm;
const DYNAMIC_IMPORT = /(typeof\s+)?\bimport\(\s*["']([^"']+)["']\s*\)/g;

function edgesOf(file: string): Edge[] {
  const text = readFileSync(join(SRC, file), "utf8");
  const edges: Edge[] = [];
  for (const [, typeKeyword, clause, specifier] of text.matchAll(STATIC_IMPORT)) {
    const to = resolveSpecifier(file, specifier!);
    if (!to) continue;
    const named = /^\{([\s\S]*)\}$/.exec((clause ?? "").trim());
    const typesOnly = named !== null && named[1]!.split(",").every((name) => /^(type\s|$)/.test(name.trim()));
    edges.push({ to, runtime: !typeKeyword && !typesOnly });
  }
  for (const [, typeOf, specifier] of text.matchAll(DYNAMIC_IMPORT)) {
    const to = resolveSpecifier(file, specifier!);
    if (to) edges.push({ to, runtime: !typeOf });
  }
  return edges;
}

const FILES = sources(SRC);
const GRAPH = new Map(FILES.map((file) => [file, edgesOf(file)]));
const top = (file: string): string => file.split("/")[0]!;

/** Every module an entry loads at run time, lazy chunks included. */
function reach(entry: string): string[] {
  const seen = new Set([entry]);
  const stack = [entry];
  while (stack.length > 0) {
    for (const edge of GRAPH.get(stack.pop()!) ?? []) {
      if (edge.runtime && !seen.has(edge.to)) {
        seen.add(edge.to);
        stack.push(edge.to);
      }
    }
  }
  return [...seen].sort();
}

/** The page entries the build names (vite.config.ts), as modules: each
 * HTML input's module script, or the input itself when it is a script. */
function pageEntries(): Record<string, string> {
  const config = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
  const entries: Record<string, string> = {};
  for (const [, name, input] of config.matchAll(/(\w+): resolve\(import\.meta\.dirname, "web\/([^"]+)"\)/g)) {
    if (input!.endsWith(".ts")) {
      entries[name!] = relative("src", input!);
      continue;
    }
    const html = readFileSync(join(ROOT, "web", input!), "utf8");
    const script = /<script type="module"[^>]*\ssrc="\/src\/([^"]+\.ts)"/.exec(html);
    if (script) entries[name!] = script[1]!;
  }
  return entries;
}

/** Every module spawned as a worker (`new Worker(new URL("./x.ts", …))`). */
function workerEntries(): string[] {
  const out = new Set<string>();
  for (const file of FILES) {
    const text = readFileSync(join(SRC, file), "utf8");
    for (const [, specifier] of text.matchAll(/new Worker\(\s*new URL\(\s*["']([^"']+)["']/g)) {
      const to = resolveSpecifier(file, specifier!);
      if (to) out.add(to);
    }
  }
  return [...out].sort();
}

/** `found` against an exception list: what is new, and what is stale. */
function ratchet(found: string[], allowed: string[]): { added: string[]; stale: string[] } {
  const covered = (item: string, rule: string) => (rule.endsWith("/") ? item.startsWith(rule) : item === rule);
  return {
    added: found.filter((item) => !allowed.some((rule) => covered(item, rule))),
    stale: allowed.filter((rule) => !found.some((item) => covered(item, rule))),
  };
}

describe("import graph", () => {
  it("reads the tree", () => {
    expect(GRAPH.get("app/main.ts")!.length).toBeGreaterThan(50);
    expect(Object.keys(pageEntries())).toEqual(expect.arrayContaining(["main", "typhoon", "workbench"]));
    expect(workerEntries()).toEqual(expect.arrayContaining(["decode/worker.ts", "decode/zarr/worker.ts"]));
  });

  it("puts every module in a layer directory", () => {
    expect(FILES.filter((file) => RANK[top(file)] === undefined)).toEqual([]);
  });

  it("imports down the layers, but for the listed exceptions", () => {
    const upward: Record<string, string[]> = {};
    for (const [from, edges] of GRAPH) {
      const targets = edges.filter((edge) => RANK[top(edge.to)]! > RANK[top(from)]!).map((edge) => edge.to);
      if (targets.length > 0) upward[from] = [...new Set(targets)].sort();
    }
    for (const file of new Set([...Object.keys(upward), ...Object.keys(UPWARD)])) {
      const { added, stale } = ratchet(upward[file] ?? [], UPWARD[file] ?? []);
      expect(added, `${file} imports up the layers`).toEqual([]);
      expect(stale, `${file}: no longer imported, drop from UPWARD`).toEqual([]);
    }
  });

  it("keeps ui/ out of data/, but for the listed labels", () => {
    const found = [...GRAPH]
      .filter(([file, edges]) => top(file) === "data" && edges.some((edge) => top(edge.to) === "ui"))
      .map(([file]) => file);
    const { added, stale } = ratchet(found, DATA_TO_UI);
    expect(added, "data/ modules importing ui/").toEqual([]);
    expect(stale, "no longer importing ui/, drop from DATA_TO_UI").toEqual([]);
  });

  it("keeps ui/ and app/ out of every worker", () => {
    for (const worker of workerEntries()) {
      const found = reach(worker).filter((file) => top(file) === "ui" || top(file) === "app");
      const { added, stale } = ratchet(found, WORKER_REACH[worker] ?? []);
      expect(added, `${worker} reaches`).toEqual([]);
      expect(stale, `${worker}: no longer reached, drop from WORKER_REACH`).toEqual([]);
    }
  });

  it("keeps the viewer's controllers out of the other pages", () => {
    const pages = Object.entries(pageEntries()).filter(([, entry]) => !entry.startsWith("app/"));
    expect(pages.map(([name]) => name)).toEqual(expect.arrayContaining(["typhoon", "workbench", "compare"]));
    for (const [name, entry] of pages) {
      const found = reach(entry).filter((file) => top(file) === "app" && !SHARED_APP.includes(file));
      expect(found, `${name} (${entry}) reaches`).toEqual([]);
    }
  });

  it("imports app/main.ts from nowhere", () => {
    const importers = [...GRAPH].filter(([, edges]) => edges.some((edge) => edge.to === "app/main.ts"));
    expect(importers.map(([file]) => file)).toEqual([]);
  });
});
