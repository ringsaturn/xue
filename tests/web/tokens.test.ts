/** The light ground's paper and ink are written once, in `web/src/ui/base.css`.
 *
 * Read statically off the sources (no build, no DOM):
 *
 * - `ui/tokens.ts` falls back to the stylesheet's own pair, and mixes its
 *   tones from it;
 * - the dark theme leaves the pair alone;
 * - no other module or stylesheet under `web/src`, and no page generator
 *   under `web/tooling`, spells either tone;
 * - the storm and airport pages' own sheet is written from the readers;
 * - the static pages that cannot load the stylesheet (the `theme-color`
 *   metas, the 404 page, the skew-T dev page, the licences page) carry the
 *   stylesheet's values. */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { FALLBACK, lightInk, lightMuted, lightPaper, lightSheet, lightTone } from "../../web/src/ui/tokens";
import { AIRPORT_CSS } from "../../web/tooling/airportpages";
import { PAGES_CSS } from "../../web/tooling/stormpages";

const ROOT = resolve(import.meta.dirname, "../..");
const WEB = join(ROOT, "web");
const SRC = join(WEB, "src");

const text = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const SHEET = text("web/src/ui/base.css");

/** A custom property's value in the sheet's first (light) `:root` block. */
function declared(name: string): string {
  const block = /:root \{([^}]*)\}/.exec(SHEET)?.[1] ?? "";
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(block)?.[1];
  if (value === undefined) throw new Error(`base.css declares no ${name}`);
  return value.trim();
}

const triplet = (name: string): number[] => declared(name).split(",").map(Number);
const hex = (rgb: number[]): string => `#${rgb.map((part) => part.toString(16).padStart(2, "0")).join("")}`;

const PAPER = triplet("--paper-rgb");
const INK = triplet("--ink-rgb");
const SHEET_TONE = triplet("--sheet-rgb");
const MUTED = declared("--ink-muted");

/** The first capture of `pattern` in a file, lower-cased. */
function found(path: string, pattern: RegExp): string {
  const value = pattern.exec(text(path))?.[1];
  if (value === undefined) throw new Error(`${path} has no ${pattern}`);
  return value.toLowerCase();
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "wasm" || entry.name === "vendor" ? [] : sources(path);
    return /\.(ts|css)$/.test(entry.name) ? [path] : [];
  });
}

describe("the light ground's tokens", () => {
  it("fall back to the stylesheet's pair", () => {
    expect([...FALLBACK.paper]).toEqual(PAPER);
    expect([...FALLBACK.ink]).toEqual(INK);
    expect([...FALLBACK.sheet]).toEqual(SHEET_TONE);
    expect(FALLBACK.muted).toBe(MUTED);
  });

  it("are handed out as colors a canvas and a map layer take", () => {
    expect(lightPaper()).toBe(`rgb(${PAPER.join(", ")})`);
    expect(lightInk(0.6)).toBe(`rgba(${INK.join(", ")}, 0.6)`);
    expect(lightSheet(0.88)).toBe(`rgba(${SHEET_TONE.join(", ")}, 0.88)`);
    expect(lightMuted()).toBe(MUTED);
    expect(lightTone(0)).toBe(hex(INK));
    expect(lightTone(1)).toBe(hex(PAPER));
    expect(lightTone(0.5)).toMatch(/^#[\da-f]{6}$/);
  });

  it("are written once in the stylesheet, and not by the dark theme", () => {
    for (const name of ["--paper-rgb", "--ink-rgb", "--ink-muted", "--sheet-rgb"]) {
      expect(SHEET.split(`${name}:`).length - 1, name).toBe(1);
    }
  });

  it("are spelled by no other module or stylesheet", () => {
    const own = new Set([join(SRC, "ui/base.css"), join(SRC, "ui/tokens.ts")]);
    const spelled = [PAPER, INK].flatMap((rgb) => [hex(rgb), rgb.join(", "), rgb.join(",")]);
    const offenders = [...sources(SRC), ...sources(join(WEB, "tooling"))]
      .filter((path) => !own.has(path))
      .filter((path) => {
        const source = readFileSync(path, "utf8").toLowerCase();
        return spelled.some((tone) => source.includes(tone));
      })
      .map((path) => relative(WEB, path));
    expect(offenders).toEqual([]);
  });
});

describe("the storm and airport pages' sheet", () => {
  it("opens on the light ground, read from the stylesheet", () => {
    const light = /^:root\{color-scheme:light dark;([^}]*)\}/.exec(PAGES_CSS)?.[1];
    expect(light).toBe(
      [
        `--bg:rgb(${PAPER.join(", ")})`,
        `--text:rgb(${INK.join(", ")})`,
        `--muted:${MUTED}`,
        `--line:rgba(${INK.join(", ")}, 0.16)`,
        `--surface:rgba(${SHEET_TONE.join(", ")}, 0.88)`,
      ].join(";"),
    );
    expect(AIRPORT_CSS.startsWith(PAGES_CSS)).toBe(true);
  });
});

describe("the static copies of the light ground", () => {
  const pages = readdirSync(WEB).filter((name) => name.endsWith(".html"));

  it("every page's light theme-color is the paper", () => {
    const meta = /<meta name="theme-color" media="\(prefers-color-scheme: light\)" content="(#[\da-f]{6})"/i;
    const carrying = pages.filter((name) => meta.test(text(`web/${name}`)));
    expect(carrying.length).toBeGreaterThan(0);
    for (const name of carrying) expect(found(`web/${name}`, meta), name).toBe(hex(PAPER));
  });

  it("the 404 page", () => {
    expect(found("web/public/404.html", /--paper: (#[\da-f]{6});/i)).toBe(hex(PAPER));
    expect(found("web/public/404.html", /--ink: (#[\da-f]{6});/i)).toBe(hex(INK));
    expect(found("web/public/404.html", /--muted: (#[\da-f]{6});/i)).toBe(MUTED);
  });

  it("the skew-T dev page", () => {
    expect(found("web/skewt.html", /--page: (#[\da-f]{6});/i)).toBe(hex(PAPER));
    expect(found("web/skewt.html", /--ink: (#[\da-f]{6});/i)).toBe(hex(INK));
    expect(found("web/skewt.html", /--muted: (#[\da-f]{6});/i)).toBe(MUTED);
    expect(found("web/skewt.html", /--line: rgba\(([\d, ]+), 0\.16\);/)).toBe(INK.join(", "));
    expect(found("web/src/products/sounding/dev.ts", /inkMuted: "(#[\da-f]{6})"/i)).toBe(MUTED);
    expect(found("web/src/products/sounding/dev.ts", /paper: "(#[\da-f]{6})"/i)).toBe(declared("--skewt-paper"));
  });

  it("the licences page", () => {
    const script = "scripts/third-party-licenses.mjs";
    expect(found(script, /--bg: (#[\da-f]{6});/i)).toBe(hex(PAPER));
    expect(found(script, /--sheet: (#[\da-f]{6});/i)).toBe(hex(SHEET_TONE));
    expect(found(script, /--text: (#[\da-f]{6});/i)).toBe(hex(INK));
    expect(found(script, /--muted: (#[\da-f]{6});/i)).toBe(MUTED);
    expect(found(script, /--line: rgba\(([\d, ]+), 0\.16\);/)).toBe(INK.join(", "));
  });
});
