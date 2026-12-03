/** The contract between the pages' markup and the modules that run in them,
 * read statically off the sources (no build, no DOM):
 *
 * - every element id a module looks up by a literal is in the HTML of every
 *   page whose module graph reaches that module;
 * - every `data-i18n*` value in a page is a key of the English dictionary.
 *
 * A page is an HTML file at the top of `web/` (the build's HTML inputs in
 * `vite.config.ts`, and the dev-only pages the dev server serves beside
 * them); its graph is the closure of its module script over relative static
 * and dynamic imports, type-only imports left out. A module reached from
 * several pages must find the id in each, since a lookup in a shared module
 * runs on whichever page loaded it. A lookup that tolerates a missing element
 * (`getElementById("x")?.…`, a null check) and is meant to find nothing on
 * some page goes into `OPTIONAL` as `path:id`, with the path relative to
 * `web/`. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { en } from "../../web/src/ui/i18n/locales/en";

const WEB = resolve(import.meta.dirname, "../../web");
const SRC = resolve(WEB, "src");

const OPTIONAL = new Set<string>([
  // The header's theme toggle and language picker: the scrolling pages carry
  // them, the map pages keep both in their settings sheet.
  "src/ui/boot.ts:theme-toggle",
  "src/ui/boot.ts:lang-toggle",
  "src/ui/boot.ts:lang-sheet",
  "src/ui/boot.ts:lang-list",
]);

const STATIC_IMPORT = /(?:^|[;\n}])\s*(?:import|export)\s+(type\s+)?(?:[\w*{}\s,$]*?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** A relative or root (`/src/…`) specifier as the TypeScript file it names;
 * null for a package, an asset or anything outside the sources. */
function resolveModule(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return null;
  const path = specifier.replace(/\?.*$/, "");
  const base = path.startsWith("/") ? resolve(WEB, `.${path}`) : resolve(dirname(from), path);
  for (const candidate of [base, `${base}.ts`, base.replace(/\.js$/, ".ts"), `${base}/index.ts`]) {
    if (candidate.endsWith(".ts") && existsSync(candidate)) return candidate;
  }
  return null;
}

function imports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const found: (string | null)[] = [];
  for (const match of source.matchAll(STATIC_IMPORT)) if (!match[1]) found.push(resolveModule(file, match[2]!));
  for (const match of source.matchAll(DYNAMIC_IMPORT)) found.push(resolveModule(file, match[1]!));
  return found.filter((path): path is string => path !== null);
}

function closure(entry: string): Set<string> {
  const seen = new Set([entry]);
  const stack = [entry];
  while (stack.length > 0) {
    for (const next of imports(stack.pop()!)) {
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(next);
    }
  }
  return seen;
}

/** A module's own wrapper of `getElementById(id)` (`required`, `byId`, …):
 * its calls with a literal are lookups too. */
const LOOKUP_HELPER =
  /(?:function\s+(\w+)|const\s+(\w+)\s*=)\s*(?:<[^>]*>)?\s*\(\s*id\s*:\s*string\s*\)[^{]*\{?[^}]*?getElementById\(\s*id\s*\)/g;

function lookupHelpers(source: string): string[] {
  return [...source.matchAll(LOOKUP_HELPER)].map((match) => (match[1] ?? match[2])!);
}

/** The shared wrappers (`required`), lookups in every module that imports
 * them. */
const DOM_MODULE = resolve(SRC, "ui/dom.ts");
const SHARED_HELPERS = lookupHelpers(readFileSync(DOM_MODULE, "utf8"));

/** The ids a module looks up by a literal. */
function lookedUp(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const names = ["getElementById", ...lookupHelpers(source)];
  if (imports(file).includes(DOM_MODULE)) names.push(...SHARED_HELPERS);
  const call = new RegExp(`\\b(?:${names.join("|")})\\s*(?:<[^>]*>)?\\(\\s*["'\`]([\\w-]+)["'\`]\\s*\\)`, "g");
  const ids = [...source.matchAll(call)].map((match) => match[1]!);
  for (const match of source.matchAll(/querySelector(?:All)?\s*(?:<[^>]*>)?\(\s*["'`]#([\w-]+)["'`]\s*\)/g)) {
    ids.push(match[1]!);
  }
  return ids;
}

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "wasm" ? [] : sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

interface Page {
  name: string;
  html: string;
  ids: Set<string>;
  modules: Set<string>;
}

const PAGES: Page[] = readdirSync(WEB)
  .filter((name) => name.endsWith(".html"))
  .sort()
  .map((name) => {
    const html = readFileSync(resolve(WEB, name), "utf8");
    const script = /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/.exec(html)?.[1];
    const entry = script ? resolveModule(resolve(WEB, name), script) : null;
    return {
      name,
      html,
      ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!)),
      modules: entry ? closure(entry) : new Set<string>(),
    };
  });

describe("DOM contract", () => {
  it("reads every HTML input of the build, each with a module entry", () => {
    const config = readFileSync(resolve(WEB, "../vite.config.ts"), "utf8");
    const inputs = [...config.matchAll(/"web\/([\w-]+\.html)"/g)].map((match) => match[1]!);
    expect(inputs.length).toBeGreaterThanOrEqual(7);
    for (const input of inputs) expect(PAGES.map((page) => page.name)).toContain(input);
    for (const page of PAGES) expect(page.modules.size, page.name).toBeGreaterThan(1);
  });

  it("finds every id a module looks up in each page that loads the module", () => {
    const missing: string[] = [];
    const unreached: string[] = [];
    let checked = 0;
    for (const file of sources(SRC)) {
      const ids = lookedUp(file);
      if (ids.length === 0) continue;
      const module = relative(WEB, file);
      const pages = PAGES.filter((page) => page.modules.has(file));
      // A module no page here loads (the airport entry's, whose pages the
      // tooling writes) has no markup to hold a literal to: it looks up the
      // ids the tooling exports instead.
      if (pages.length === 0) unreached.push(module);
      for (const id of ids) {
        checked += 1;
        if (OPTIONAL.has(`${module}:${id}`)) continue;
        for (const page of pages)
          if (!page.ids.has(id)) missing.push(`${module} looks up #${id}, absent from ${page.name}`);
      }
    }
    // The scan itself is what the case trusts: it must see the viewer's lookups.
    expect(SHARED_HELPERS).toContain("required");
    expect(checked).toBeGreaterThan(150);
    expect(unreached).toEqual([]);
    expect(missing).toEqual([]);
  });

  it("lists no optional lookup that is gone", () => {
    for (const entry of OPTIONAL) {
      const [module, id] = entry.split(":") as [string, string];
      expect(lookedUp(resolve(WEB, module)), entry).toContain(id);
    }
  });

  it("names a key of the English dictionary in every data-i18n attribute", () => {
    const unknown: string[] = [];
    let checked = 0;
    for (const page of PAGES) {
      for (const match of page.html.matchAll(/\sdata-i18n(?:-[a-z]+)?="([^"]*)"/g)) {
        checked += 1;
        if (!Object.hasOwn(en, match[1]!)) unknown.push(`${page.name}: ${match[0].trim()}`);
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(unknown).toEqual([]);
  });
});
