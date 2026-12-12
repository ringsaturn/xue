/** The stylesheets: parts by owner, one sheet per page that imports the
 * parts it uses, read statically off the sources.
 *
 * Every part has one place in `CASCADE`, the order of the single stylesheet
 * the parts were cut from. A page's sheet imports a subsequence of it, so
 * the rules a page loads keep that order whichever parts it leaves out, and
 * the cascade on every page is the one the single stylesheet gave. A new
 * part goes where its rules belong in this order; a page that starts using
 * a part's rules adds the part to its sheet at its place. Vite inlines a
 * sheet's imports into the page's one CSS file, which is why every entry
 * imports its sheet alone: two stylesheets imported side by side, one of
 * them shared, are linked in whatever order the chunks fall. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const WEB = resolve(import.meta.dirname, "../../web");
const SRC = resolve(WEB, "src");

const CASCADE: readonly string[] = [
  "ui/base.css",
  "app/title.css",
  "ui/iconbutton.css",
  "app/chrome.css",
  "ui/sheet.css",
  "ui/toolsheets.css",
  "ui/fieldchips.css",
  "app/sheetlists.css",
  "ui/popup.css",
  "app/cards.css",
  "features/probe/probe.css",
  "products/sounding/sounding.css",
  "app/errorpanel.css",
  "ui/sourcenote.css",
  "app/footer.css",
  "map/map.css",
  "map/placefield.css",
  "ui/responsive.css",
  "ui/subpage.css",
  "pages/showcase/showcase.css",
  "ui/subpagefooter.css",
  "pages/compare/compare.css",
  "products/tc/typhoon.css",
  "features/probe/probecompare.css",
  "pages/metrics/notsla.css",
  "pages/metrics/metrics.css",
  "pages/apiconsole/apiconsole.css",
  "pages/warming/warming.css",
  "ui/print.css",
  "features/probe/probetabs.css",
  "features/crosssection/crosssection.css",
  "features/swipe/swipe.css",
  "pages/workbench/workbench.css",
];

const MAPLIBRE = "maplibre-gl/dist/maplibre-gl.css";
const FONTS = "fonts/ibm-plex-mono/ibm-plex-mono.css";

/** The pages that import the shell's stylesheet: the build's HTML inputs
 * with a module entry, the dev-only skew-T page aside. */
const PAGES = readdirSync(WEB)
  .filter((name) => name.endsWith(".html") && name !== "skewt.html")
  .sort()
  .map((name) => {
    const html = readFileSync(resolve(WEB, name), "utf8");
    const script = /<script\b[^>]*\btype="module"[^>]*\bsrc="\/src\/([^"]+)"/.exec(html)?.[1];
    if (script === undefined) throw new Error(`${name} has no module entry`);
    return { name, entry: resolve(SRC, script) };
  });

function cssImports(file: string): string[] {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(/^import\s+["']([^"']+\.css)["'];/gm)].map((match) => match[1]!);
}

function sheetImports(sheet: string): string[] {
  return [...readFileSync(sheet, "utf8").matchAll(/@import\s+["']([^"']+)["']\s*;/g)].map((match) => match[1]!);
}

/** The modules a page's entry reaches, over relative static and dynamic
 * imports, type-only imports left out (as `domcontract.test.ts` reads them). */
function closure(entry: string): Set<string> {
  const seen = new Set([entry]);
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    const source = readFileSync(file, "utf8");
    const specifiers = [
      ...[...source.matchAll(/(?:^|[;\n}])\s*import\s+(type\s+)?(?:[\w*{}\s,$]*?\s+from\s+)?["']([^"']+)["']/g)]
        .filter((match) => !match[1])
        .map((match) => match[2]!),
      ...[...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]!),
    ];
    for (const specifier of specifiers) {
      if (!specifier.startsWith(".")) continue;
      const base = resolve(dirname(file), specifier);
      const next = [`${base}.ts`, base].find((candidate) => candidate.endsWith(".ts") && existsSync(candidate));
      if (next !== undefined && !seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return seen;
}

function filesEndingIn(directory: string, suffix: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "wasm" ? [] : filesEndingIn(path, suffix);
    return path.endsWith(suffix) ? [path] : [];
  });
}

const cssFiles = (directory: string) => filesEndingIn(directory, ".css");
const tsFiles = (directory: string) => filesEndingIn(directory, ".ts");

const SHEETS = PAGES.map(({ name, entry }) => {
  const imports = cssImports(entry).map((specifier) => resolve(dirname(entry), specifier));
  const sheets = imports.filter((path) => path.endsWith(".page.css"));
  if (sheets.length !== 1) throw new Error(`${name}: ${sheets.length} page sheets`);
  const sheet = sheets[0]!;
  const parts = sheetImports(sheet).map((specifier) =>
    specifier === MAPLIBRE ? MAPLIBRE : relative(SRC, resolve(dirname(sheet), specifier)),
  );
  return { name, entry, imports, sheet, parts };
});

describe("the stylesheets", () => {
  it("give every page an entry that imports the fonts and its own sheet, nothing else", () => {
    expect(SHEETS.map(({ name }) => name)).toEqual([
      "api.html",
      "compare.html",
      "index.html",
      "metrics.html",
      "showcase.html",
      "typhoon.html",
      "warming.html",
      "workbench.html",
    ]);
    for (const { name, entry, imports, sheet } of SHEETS) {
      expect(
        imports.map((path) => relative(SRC, path)),
        name,
      ).toEqual([FONTS, relative(SRC, sheet)]);
      // The sheet sits beside its entry, named for it.
      expect(sheet, name).toBe(entry.replace(/\.ts$/, ".page.css"));
    }
    // No other module brings a stylesheet of its own.
    const entries = new Set(SHEETS.map(({ entry }) => entry));
    const importers = tsFiles(SRC).filter((file) => !entries.has(file) && cssImports(file).length > 0);
    expect(importers.map((file) => relative(SRC, file))).toEqual([]);
  });

  it("import the parts in the cascade's order, each at most once", () => {
    for (const { name, parts } of SHEETS) {
      const own = parts.filter((part) => part !== MAPLIBRE);
      for (const part of own) expect(CASCADE, `${name} imports ${part}`).toContain(part);
      const places = own.map((part) => CASCADE.indexOf(part));
      expect(
        places.every((place, at) => at === 0 || place > places[at - 1]!),
        `${name}: ${own.join(", ")}`,
      ).toBe(true);
      // Every page starts from the tokens.
      expect(own[0], name).toBe("ui/base.css");
    }
  });

  it("load MapLibre's sheet first on the pages that draw a map, and only there", () => {
    for (const { name, entry, parts } of SHEETS) {
      const drawsMap = [...closure(entry)].some((file) => /\bnew MaplibreMap\(/.test(readFileSync(file, "utf8")));
      expect(parts.includes(MAPLIBRE), name).toBe(drawsMap);
      if (drawsMap) expect(parts[0], name).toBe(MAPLIBRE);
    }
    const mapPages = SHEETS.filter(({ parts }) => parts.includes(MAPLIBRE)).map(({ name }) => name);
    expect(mapPages).toEqual(["index.html", "typhoon.html", "warming.html", "workbench.html"]);
  });

  it("keep every part a leaf that some page loads, and leave no stylesheet out of the order", () => {
    const loaded = new Set(SHEETS.flatMap(({ parts }) => parts));
    for (const part of CASCADE) {
      expect(existsSync(resolve(SRC, part)), part).toBe(true);
      expect(loaded.has(part), `no page loads ${part}`).toBe(true);
      expect(sheetImports(resolve(SRC, part)), part).toEqual([]);
    }
    expect(new Set(CASCADE).size).toBe(CASCADE.length);
    const sheets = new Set(SHEETS.map(({ sheet }) => relative(SRC, sheet)));
    const others = cssFiles(SRC)
      .map((path) => relative(SRC, path))
      .filter((path) => path !== FONTS && !sheets.has(path));
    expect(others.sort()).toEqual([...CASCADE].sort());
  });
});
