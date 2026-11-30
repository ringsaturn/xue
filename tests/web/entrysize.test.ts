/** The first-load budget (`web/tooling/entrysize.ts`): which scripts a
 * built page counts, where their files are, and the sums held to the
 * checked-in budget. */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { assetPath, check, entryScripts, measurePage, parseBudget, report } from "../../web/tooling/entrysize";

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <script data-locale-chooser>(function () {})();</script>
    <script type="application/ld+json">{"@graph": []}</script>
    <script type="module" crossorigin src="./assets/main-abc.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/maplibre-def.js">
    <link rel="modulepreload" crossorigin href="./assets/i18n-ghi.js">
    <link rel="modulepreload" crossorigin href="./assets/maplibre-def.js">
    <link rel="stylesheet" crossorigin href="./assets/main-jkl.css">
    <link rel="preload" href="./fonts/plex.woff2" as="font">
    <script type="module" src="https://example.org/elsewhere.js"></script>
  </head>
</html>`;

const encoder = new TextEncoder();

/** A built tree in memory: the page and its three scripts. */
function tree(dist: string, page: string, html: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  files.set(join(dist, page), encoder.encode(html));
  files.set(join(dist, "assets/main-abc.js"), encoder.encode("console.log('main');".repeat(40)));
  files.set(join(dist, "assets/maplibre-def.js"), encoder.encode("var m = 1;".repeat(400)));
  files.set(join(dist, "assets/i18n-ghi.js"), encoder.encode("export const t = 1;"));
  return files;
}

function reader(files: Map<string, Uint8Array>): (path: string) => Uint8Array {
  return (path) => {
    const bytes = files.get(path);
    if (!bytes) throw new Error(`ENOENT: ${path}`);
    return bytes;
  };
}

describe("entry scripts", () => {
  it("counts the module entry and each modulepreload once, in document order", () => {
    expect(entryScripts(PAGE)).toEqual(["./assets/main-abc.js", "./assets/maplibre-def.js", "./assets/i18n-ghi.js"]);
  });

  it("reads single-quoted and unquoted attributes, and a rel with several tokens", () => {
    const html = `<script src='/assets/a.js' type=module></script><link href=/assets/b.js rel="modulepreload prefetch">`;
    expect(entryScripts(html)).toEqual(["/assets/a.js", "/assets/b.js"]);
  });

  it("finds nothing on a page without a module script", () => {
    expect(entryScripts("<html><script>inline()</script></html>")).toEqual([]);
  });
});

describe("asset paths", () => {
  const dist = resolve("/build/dist");

  it("takes a root path from the build's root and a relative one from the page's directory", () => {
    expect(assetPath(dist, "gfs.html", "/assets/a.js")).toBe(join(dist, "assets/a.js"));
    expect(assetPath(dist, "ja/gfs.html", "/assets/a.js")).toBe(join(dist, "assets/a.js"));
    expect(assetPath(dist, "index.html", "./assets/a.js")).toBe(join(dist, "assets/a.js"));
    expect(assetPath(dist, "ja/index.html", "../assets/a.js?v=1#x")).toBe(join(dist, "assets/a.js"));
  });
});

describe("page sums", () => {
  const dist = resolve("/build/dist");

  it("sums raw and gzip bytes over the entry and its preloads", () => {
    const files = tree(dist, "index.html", PAGE);
    const size = measurePage(dist, "index.html", reader(files));
    const scripts = ["assets/main-abc.js", "assets/maplibre-def.js", "assets/i18n-ghi.js"].map(
      (path) => files.get(join(dist, path))!,
    );
    expect(size.files.map((file) => file.url)).toEqual([
      "./assets/main-abc.js",
      "./assets/maplibre-def.js",
      "./assets/i18n-ghi.js",
    ]);
    expect(size.raw).toBe(scripts.reduce((sum, bytes) => sum + bytes.byteLength, 0));
    expect(size.gzip).toBe(scripts.reduce((sum, bytes) => sum + gzipSync(bytes).byteLength, 0));
    expect(size.gzip).toBeLessThan(size.raw);
  });

  it("refuses a page with no entry, and a file the page names but the build lacks", () => {
    expect(() => measurePage(dist, "index.html", reader(tree(dist, "index.html", "<html></html>")))).toThrow(
      /no module entry/,
    );
    const files = tree(dist, "index.html", PAGE);
    files.delete(join(dist, "assets/i18n-ghi.js"));
    expect(() => measurePage(dist, "index.html", reader(files))).toThrow(/ENOENT/);
  });

  it("says how a page stands against the budget", () => {
    const size = measurePage(dist, "index.html", reader(tree(dist, "index.html", PAGE)));
    expect(report(size, size.gzip)).toMatch(/^ok: index\.html /m);
    expect(report(size, size.gzip - 1)).toMatch(/^OVER: index\.html /m);
    expect(report(size, size.gzip)).toContain("entry + 2 modulepreload");
  });

  it("fails the check for a page the build did not write", () => {
    const lines: string[] = [];
    expect(
      check(resolve("/nonexistent/dist"), { pages: ["index.html"], gzipBytes: 1 }, (line) => lines.push(line)).ok,
    ).toBe(false);
    expect(lines.join("\n")).toMatch(/FAIL: index\.html/);
  });
});

describe("the budget file", () => {
  it("parses the checked-in budget", () => {
    const budget = parseBudget(
      readFileSync(resolve(import.meta.dirname, "../../web/tooling/size-budget.json"), "utf8"),
    );
    expect(budget.pages).toContain("index.html");
    expect(budget.gzipBytes).toBeGreaterThan(0);
  });

  it("refuses one without pages or a ceiling", () => {
    expect(() => parseBudget('{"gzipBytes": 1}')).toThrow(/pages/);
    expect(() => parseBudget('{"pages": ["index.html"], "gzipBytes": 0}')).toThrow(/gzipBytes/);
  });
});
