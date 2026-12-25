#!/usr/bin/env node
import { execFileSync } from "node:child_process";
// The site's third-party licence page, and the check that keeps its inputs
// permissive.
//
//   node scripts/third-party-licenses.mjs check
//     Every package the site ships (package-lock.json, not dev) is under an
//     allowed licence. Reads the lockfile only.
//   node scripts/third-party-licenses.mjs web <out-dir>
//     Writes the notice published beside the site, as a page
//     (third-party-licenses.html) and as plain text (third-party-licenses.txt):
//     the JS packages with their licence texts (from node_modules), the fonts
//     in web/src/fonts, the code ported into web/src (PORTED),
//     the crates compiled into the wasm decoder and into tzf-wasm
//     (cargo-about, rust/about.toml), the data embedded in tzf-wasm, and
//     xiangshan's place search module with the crates compiled into it
//     (from its release directory, the one web/src/site/site.ts pins).
//
// The allow-list matches rust/deny.toml, plus OFL-1.1 for a font package.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED = new Set([
  "Apache-2.0",
  "MIT",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "Zlib",
  "Unlicense",
  "BlueOak-1.0.0",
  "OFL-1.1",
]);

/** Every package the build can bundle: the lockfile's non-dev entries. */
function shippedPackages() {
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  const out = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev || entry.devOptional || entry.link) continue;
    const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
    out.push({ name, path, version: entry.version, license: entry.license ?? "UNKNOWN" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

/** True when an SPDX expression is satisfiable from the allow-list: OR
 * needs one allowed side, AND needs both. Parentheses are only grouping. */
function allowed(expression) {
  const tokens = expression.replace(/[()]/g, " ").trim().split(/\s+/);
  // Our packages never mix AND and OR in one expression; treat a mixed
  // one conservatively as all-AND.
  const ids = tokens.filter((t) => t !== "AND" && t !== "OR");
  if (tokens.includes("OR") && !tokens.includes("AND")) return ids.some((id) => ALLOWED.has(id));
  return ids.length > 0 && ids.every((id) => ALLOWED.has(id));
}

function check() {
  const bad = shippedPackages().filter((p) => !allowed(p.license));
  for (const p of bad) console.error(`not allowed: ${p.name}@${p.version} (${p.license})`);
  if (bad.length) {
    console.error("A shipped JS package has a licence outside the allow-list in scripts/third-party-licenses.mjs.");
    process.exit(1);
  }
  console.log(`${shippedPackages().length} shipped JS packages, all under allowed licences`);
}

/** The package's own licence files; for the few that publish none to npm,
 * the upstream text kept in scripts/licenses/<name, / as __>.txt. */
function licenceText(name, dir) {
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => /^(licen[cs]e|copying|notice|ofl)/i.test(f))
        .sort()
    : [];
  if (files.length) return files.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("\n\n");
  const vendored = join(ROOT, "scripts/licenses", `${name.replace("/", "__")}.txt`);
  return existsSync(vendored) ? readFileSync(vendored, "utf8").trim() : "";
}

/** cargo-about's licence groups for one crate: one per distinct licence
 * text, with the crates that use it. */
function crateGroups(manifest) {
  const json = execFileSync(
    "cargo",
    ["about", "generate", "--fail", "--format", "json", "-c", "about.toml", "-m", manifest],
    { cwd: join(ROOT, "rust"), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 << 20 },
  );
  // cargo-about keeps one entry per distinct text (the copyright lines
  // differ); the page folds them into one row per licence, the texts in it.
  const groups = new Map();
  for (const licence of JSON.parse(json).licenses) {
    const crates = licence.used_by.map((use) => `${use.crate.name} ${use.crate.version}`);
    const group = groups.get(licence.id) ?? { licence: licence.name, spdx: licence.id, crates: [], texts: [] };
    group.crates.push(...crates);
    group.texts.push({ crates, text: licence.text.trim() });
    groups.set(licence.id, group);
  }
  return [...groups.values()].sort((a, b) => b.crates.length - a.crates.length);
}

/** The crates compiled into tzf-wasm's own wasm. The npm package carries
 * only its MIT LICENSE, so this reads the manifest and lockfile of the
 * release the lockfile pins from its repository and runs cargo-about over
 * them. */
async function tzfWasmGroups(version) {
  const dir = mkdtempSync(join(tmpdir(), "tzf-wasm-"));
  try {
    for (const file of ["Cargo.toml", "Cargo.lock"]) {
      const url = `https://raw.githubusercontent.com/ringsaturn/tzf-wasm/v${version}/${file}`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      writeFileSync(join(dir, file), await response.text());
    }
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/lib.rs"), "");
    return crateGroups(join(dir, "Cargo.toml"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** xiangshan's place search module, which the viewer imports at run time
 * from the release directory `PLACE_SEARCH_MODULE` in web/src/site/site.ts
 * names. It is not on npm and its source is not public, so its licence and
 * its crates come from the LICENSE and THIRD_PARTY_NOTICES.md published in
 * that directory, checked against its manifest.json. */
async function placeSearchSection() {
  const site = readFileSync(join(ROOT, "web/src/site/site.ts"), "utf8");
  const base = /PLACE_SEARCH_MODULE\s*=\s*"([^"]+)"/.exec(site)?.[1];
  if (!base) throw new Error("PLACE_SEARCH_MODULE not found in web/src/site/site.ts");
  const get = async (file) => {
    const response = await fetch(new URL(file, base));
    if (!response.ok) throw new Error(`${base}${file}: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  };
  const manifest = JSON.parse((await get("manifest.json")).toString("utf8"));
  const read = async (file) => {
    const bytes = await get(file);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== manifest.files?.[file]?.sha256)
      throw new Error(`${base}${file}: SHA-256 does not match manifest.json`);
    return bytes.toString("utf8");
  };
  const module = `xiangshan-search-wasm ${manifest.version}`;
  const groups = new Map();
  const add = (spdx, crate, text) => {
    const group = groups.get(spdx) ?? { licence: spdx, spdx, crates: [], texts: [] };
    group.crates.push(crate);
    group.texts.push({ crates: [crate], text });
    groups.set(spdx, group);
  };
  add(manifest.license, module, (await read("LICENSE")).trim());
  // One "## <crate> <version>" section per crate: a "License:" line, then
  // each licence text in a fence, a line naming it before every one after
  // the first ("Unicode-3.0:"). A section without a "License:" line is a
  // note, its texts under "###" headings. The page keeps every text and
  // its label, without the Markdown around them.
  for (const section of (await read("THIRD_PARTY_NOTICES.md")).split(/^## /m).slice(1)) {
    const [head, ...rest] = section.split("\n");
    const body = rest.join("\n");
    const spdx = /^License:\s*(.+)$/m.exec(body)?.[1].trim();
    const text = body
      .replace(/^License:.*$/m, "")
      .replace(/^```.*$/gm, "")
      .replace(/^###\s+/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    add(spdx ?? "Notice", head.trim(), text);
  }
  return {
    id: "place-search",
    title: `Rust crates · ${module}`,
    note: `Compiled into the place search, which the viewer loads from ${base}.`,
    groups: [...groups.values()].sort((a, b) => b.crates.length - a.crates.length),
  };
}

const TZ_DATA = {
  name: "Time-zone boundaries",
  version: "",
  licence: "ODbL-1.0",
  text: `The time-zone lookup contains information from timezone-boundary-builder
(https://github.com/evansiroky/timezone-boundary-builder), which is made
available here under the Open Database License (ODbL):
https://opendatacommons.org/licenses/odbl/1-0/

The chain, every link under the ODbL:
  © OpenStreetMap contributors (https://www.openstreetmap.org/copyright)
  → timezone-boundary-builder, the boundary polygons
  → tzf-dist (https://github.com/ringsaturn/tzf-dist), the derived, compressed database
  → tzf-rs (https://github.com/ringsaturn/tzf-rs), which reads it
  → tzf-wasm (https://github.com/ringsaturn/tzf-wasm), which the viewer loads.`,
};

/** Code ported into web/src rather than installed, which the lockfile does
 * not know: each with its licence in scripts/licenses/ and, as Matplotlib's
 * asks, a summary of what was changed. */
const PORTED = [
  {
    name: "Matplotlib (wind barb geometry)",
    version: "",
    licence: "Matplotlib",
    file: "matplotlib.txt",
    changes: `web/src/products/sounding/barbs.ts is derived from Barbs._find_tails and
Barbs._make_barbs in Matplotlib's lib/matplotlib/quiver.py.
Changes from Matplotlib: ported to TypeScript and canvas; feathers are drawn
as separate strokes instead of one polygon; tails are counted in half
feathers; the shaft is lengthened when the tails outgrow it; the feathers
stand wider apart (0.18 of the shaft, not 0.125).`,
  },
];

/** Everything the page lists, in order. A section holds either entries
 * (one package, one licence text) or groups (one licence text, many
 * crates). */
async function collect() {
  const packages = shippedPackages();
  const js = packages.map((p) => {
    const text = licenceText(p.name, join(ROOT, p.path));
    if (!text) {
      throw new Error(
        `no licence text for ${p.name}@${p.version}: run npm ci, or add scripts/licenses/${p.name.replace("/", "__")}.txt`,
      );
    }
    return { name: p.name, version: p.version, licence: p.license, text };
  });
  // Fonts kept in the tree as their foundry releases them, each directory
  // with its licence beside the files.
  const fontRoot = join(ROOT, "web/src/fonts");
  const fonts = readdirSync(fontRoot)
    .sort()
    .map((font) => {
      const text = licenceText(font, join(fontRoot, font));
      if (!text) throw new Error(`no licence text beside web/src/fonts/${font}`);
      // The stylesheet beside the files names the family and the release.
      const css = readFileSync(join(fontRoot, font, `${font}.css`), "utf8");
      const family = /font-family:\s*"([^"]+)"/.exec(css)?.[1] ?? font;
      const version = /@[\w/-]+ (\d[\w.]*)/.exec(css)?.[1] ?? "";
      return { name: family, version, licence: "OFL-1.1", text };
    });
  const sections = [
    { id: "data", title: "Data", note: "Compiled into the viewer's time-zone lookup.", entries: [TZ_DATA] },
    { id: "fonts", title: "Fonts", note: "Self-hosted, unmodified as their foundry releases them.", entries: fonts },
    {
      id: "javascript",
      title: "JavaScript packages",
      note: "Bundled into the viewer (package-lock.json, not dev).",
      entries: js,
    },
    {
      id: "ported",
      title: "Ported code",
      note: "Adapted into the viewer's own source, with what was changed.",
      entries: PORTED.map(({ file, changes, ...entry }) => ({
        ...entry,
        text: `${changes}\n\n${readFileSync(join(ROOT, "scripts/licenses", file), "utf8").trim()}`,
      })),
    },
    {
      id: "decoder",
      title: "Rust crates · wasm decoder",
      note: "Compiled into Xue's own decoder (rust/xue-wasm).",
      groups: crateGroups("xue-wasm/Cargo.toml"),
    },
  ];
  const tzf = packages.find((p) => p.name === "tzf-wasm");
  if (tzf) {
    sections.push({
      id: "tzf-wasm",
      title: `Rust crates · tzf-wasm ${tzf.version}`,
      note: "Compiled into the time-zone lookup (github.com/ringsaturn/tzf-wasm).",
      groups: await tzfWasmGroups(tzf.version),
    });
  }
  sections.push(await placeSearchSection());
  return sections;
}

const INTRO = `What the viewer at xue.ringsaturn.me ships to the browser that is not
Xue's own code, with each licence in full. Xue itself is MIT OR Apache-2.0.
The weather data it plays back keeps each source's terms, listed in
THIRD-PARTY-NOTICES.md and in every STAC Collection's license and providers.`;

const RULE = "=".repeat(80);

function renderText(sections) {
  const parts = [`Third-party licences in the Xue viewer\n\n${INTRO}\n`];
  for (const section of sections) {
    parts.push(`${RULE}\n${section.title}\n${section.note}\n${RULE}`);
    for (const entry of section.entries ?? []) {
      parts.push(
        `${entry.name}${entry.version ? ` ${entry.version}` : ""} (${entry.licence})\n${"-".repeat(80)}\n${entry.text}\n`,
      );
    }
    for (const group of section.groups ?? []) {
      for (const variant of group.texts) {
        parts.push(`${group.licence}\nUsed by: ${variant.crates.join(", ")}\n${"-".repeat(80)}\n${variant.text}\n`);
      }
    }
  }
  return parts.join("\n\n");
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Bare URLs in a licence text become links; everything else is text. */
const linkify = (text) =>
  escapeHtml(text).replace(
    /https?:\/\/[^\s)&<>"]+[^\s)&<>".,;:]/g,
    (url) => `<a href="${url}" rel="noreferrer">${url}</a>`,
  );

function count(section) {
  return section.entries ? section.entries.length : new Set(section.groups.flatMap((group) => group.crates)).size;
}

function renderHtml(sections) {
  const stats = [
    ["JavaScript packages", count(sections.find((s) => s.id === "javascript"))],
    [
      "Rust crates",
      // A notice (the place search's Unicode tables) is listed but is not a crate.
      new Set(
        sections
          .filter((s) => s.groups)
          .flatMap((s) => s.groups.filter((g) => g.spdx !== "Notice").flatMap((g) => g.crates)),
      ).size,
    ],
    ["Fonts", count(sections.find((s) => s.id === "fonts"))],
    ["Databases", count(sections.find((s) => s.id === "data"))],
  ];
  const rows = (section) =>
    section.entries
      ? section.entries
          .map(
            (entry) => `
        <details class="row" data-search="${escapeHtml(`${entry.name} ${entry.licence}`.toLowerCase())}">
          <summary>
            <span class="name">${escapeHtml(entry.name)}</span>
            <span class="version">${escapeHtml(entry.version)}</span>
            <span class="pill${/ODbL|OFL/.test(entry.licence) ? " pill-accent" : ""}">${escapeHtml(entry.licence)}</span>
            <span class="chevron" aria-hidden="true"></span>
          </summary>
          <pre>${linkify(entry.text)}</pre>
        </details>`,
          )
          .join("")
      : section.groups
          .map(
            (group) => `
        <details class="row group" data-search="${escapeHtml(`${group.licence} ${group.spdx} ${group.crates.join(" ")}`.toLowerCase())}">
          <summary>
            <span class="name">${escapeHtml(group.licence)}</span>
            <span class="version">${group.crates.length} ${group.crates.length === 1 ? "crate" : "crates"}</span>
            <span class="pill${/ODbL/.test(group.spdx) ? " pill-accent" : ""}">${escapeHtml(group.spdx)}</span>
            <span class="chevron" aria-hidden="true"></span>
            <span class="crates">${group.crates.map((crate) => `<span>${escapeHtml(crate)}</span>`).join("")}</span>
          </summary>
          ${group.texts
            .map(
              (variant) =>
                `${group.texts.length > 1 ? `<p class="variant">${escapeHtml(variant.crates.join(", "))}</p>` : ""}<pre>${linkify(variant.text)}</pre>`,
            )
            .join("")}
        </details>`,
          )
          .join("");

  return `<!doctype html>
<!-- Written by scripts/third-party-licenses.mjs at deploy time; static and
     self-contained, like 404.html. -->
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Third-party licences · Xue</title>
    <meta name="description" content="The open-source software, fonts and data the Xue weather viewer ships, with each licence in full." />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <script>
      try {
        var stored = localStorage.getItem("xue-theme");
        if (stored === "light" || stored === "dark") document.documentElement.dataset.theme = stored;
      } catch (error) {}
    </script>
    <style>
      :root {
        color-scheme: light;
        --bg: #f2f5f8;
        --sheet: #fbfcfd;
        --text: #101a24;
        --muted: #5c6873;
        --line: rgba(16, 26, 36, 0.16);
        --hover: rgba(16, 26, 36, 0.05);
        --accent: #b3541e;
        --mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      @media (prefers-color-scheme: dark) {
        :root:not([data-theme="light"]) {
          color-scheme: dark;
          --bg: #000;
          --sheet: #0a0a0a;
          --text: #fff;
          --muted: rgba(255, 255, 255, 0.62);
          --line: rgba(255, 255, 255, 0.18);
          --hover: rgba(255, 255, 255, 0.06);
          --accent: #7fd1ff;
        }
      }
      :root[data-theme="dark"] {
        color-scheme: dark;
        --bg: #000;
        --sheet: #0a0a0a;
        --text: #fff;
        --muted: rgba(255, 255, 255, 0.62);
        --line: rgba(255, 255, 255, 0.18);
        --hover: rgba(255, 255, 255, 0.06);
        --accent: #7fd1ff;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        background: var(--bg);
        color: var(--text);
        font: 15px/1.55 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      a { color: inherit; text-underline-offset: 2px; }
      main { max-width: 880px; margin: 0 auto; padding: 56px 16px 96px; }
      .eyebrow {
        margin: 0 0 12px;
        font: 500 12px/1 var(--mono);
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .eyebrow a { text-decoration: none; }
      h1 { margin: 0 0 16px; font-size: 32px; line-height: 1.15; font-weight: 600; letter-spacing: -0.01em; }
      .lede { margin: 0; max-width: 62ch; color: var(--muted); }
      .stats {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        margin: 32px 0 0;
        border-top: 1px solid var(--line);
        border-bottom: 1px solid var(--line);
      }
      .stats div { padding: 16px 0 14px; }
      .stats div + div { padding-left: 16px; border-left: 1px solid var(--line); }
      .stats strong { display: block; font: 500 28px/1.1 var(--mono); }
      .stats span { font-size: 12px; color: var(--muted); }
      .toolbar {
        position: sticky;
        top: 0;
        z-index: 1;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 16px;
        margin: 0 -16px;
        padding: 12px 16px;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
      }
      .toolbar input {
        flex: 1 1 220px;
        min-width: 0;
        padding: 8px 12px;
        border: 1px solid var(--line);
        border-radius: 8px;
        background: var(--sheet);
        color: var(--text);
        font: 14px var(--mono);
      }
      .toolbar input:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
      .toolbar nav { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 13px; }
      .toolbar nav a { color: var(--muted); text-decoration: none; }
      .toolbar nav a:hover { color: var(--text); }
      section { margin-top: 40px; scroll-margin-top: 72px; }
      section header { display: flex; align-items: baseline; gap: 12px; margin-bottom: 4px; }
      h2 { margin: 0; font-size: 20px; font-weight: 600; }
      .count { font: 13px var(--mono); color: var(--muted); }
      .note { margin: 0 0 12px; font-size: 13px; color: var(--muted); }
      .list { border-top: 1px solid var(--line); }
      .row { border-bottom: 1px solid var(--line); }
      .row summary {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto auto 16px;
        align-items: center;
        gap: 4px 16px;
        padding: 11px 8px;
        cursor: pointer;
        list-style: none;
      }
      .row summary::-webkit-details-marker { display: none; }
      .row summary:hover { background: var(--hover); }
      .name { font: 500 14px var(--mono); overflow-wrap: anywhere; }
      .group .name { font-family: inherit; font-size: 15px; }
      .version { font: 13px var(--mono); color: var(--muted); white-space: nowrap; }
      .pill {
        padding: 2px 8px;
        border: 1px solid var(--line);
        border-radius: 999px;
        font: 12px var(--mono);
        white-space: nowrap;
      }
      .pill-accent { border-color: var(--accent); color: var(--accent); }
      .chevron {
        width: 8px;
        height: 8px;
        border-right: 1.5px solid var(--muted);
        border-bottom: 1.5px solid var(--muted);
        transform: rotate(-45deg);
        transition: transform 0.15s;
        justify-self: center;
      }
      .row[open] .chevron { transform: rotate(45deg); }
      .crates {
        grid-column: 1 / -1;
        display: flex;
        flex-wrap: wrap;
        gap: 2px 12px;
        font: 12px var(--mono);
        color: var(--muted);
      }
      pre {
        margin: 0 8px 16px;
        padding: 16px;
        max-height: 420px;
        overflow: auto;
        background: var(--sheet);
        border: 1px solid var(--line);
        border-radius: 8px;
        font: 12px/1.6 var(--mono);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .variant { margin: 4px 8px 6px; font: 12px var(--mono); color: var(--muted); }
      .empty { display: none; padding: 24px 8px; color: var(--muted); }
      footer { margin-top: 56px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 13px; color: var(--muted); }
      footer a { margin-right: 16px; }
      @media (max-width: 600px) {
        main { padding-top: 32px; }
        h1 { font-size: 26px; }
        .stats { grid-template-columns: repeat(2, 1fr); }
        .stats div:nth-child(3) { padding-left: 0; border-left: 0; border-top: 1px solid var(--line); }
        .stats div:nth-child(4) { border-top: 1px solid var(--line); }
        .row summary { grid-template-columns: minmax(0, 1fr) auto 16px; }
        .row summary .version { grid-column: 1; grid-row: 2; }
      }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow"><a href="/">Xue</a> · Credits</p>
      <h1>Third-party licences</h1>
      <p class="lede">What the viewer ships to your browser that is not Xue's own code, with each licence in full. Xue itself is MIT OR Apache-2.0. The weather data it plays back keeps each source's terms, listed in <a href="https://github.com/ringsaturn/xue/blob/main/THIRD-PARTY-NOTICES.md" rel="noreferrer">THIRD-PARTY-NOTICES.md</a> and in every STAC Collection.</p>
      <div class="stats">${stats.map(([label, value]) => `<div><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`).join("")}</div>
      <div class="toolbar">
        <input id="filter" type="search" placeholder="Filter by name or licence" aria-label="Filter by name or licence" autocomplete="off" />
        <nav>${sections.map((section) => `<a href="#${section.id}">${escapeHtml(section.title.split(" · ").pop())}</a>`).join("")}</nav>
      </div>
${sections
  .map(
    (section) => `      <section id="${section.id}">
        <header><h2>${escapeHtml(section.title)}</h2><span class="count">${count(section)}</span></header>
        <p class="note">${escapeHtml(section.note)}</p>
        <div class="list">${rows(section)}
          <p class="empty">Nothing here matches.</p>
        </div>
      </section>`,
  )
  .join("\n")}
      <footer>
        <a href="./third-party-licenses.txt">Plain text</a>
        <a href="https://github.com/ringsaturn/xue" rel="noreferrer">Source code</a>
        <a href="/">Back to the map</a>
      </footer>
    </main>
    <script>
      var input = document.getElementById("filter");
      input.addEventListener("input", function () {
        var query = input.value.trim().toLowerCase();
        document.querySelectorAll("section").forEach(function (section) {
          var shown = 0;
          section.querySelectorAll(".row").forEach(function (row) {
            var match = !query || row.dataset.search.indexOf(query) !== -1;
            row.hidden = !match;
            if (match) shown += 1;
          });
          section.querySelector(".empty").style.display = shown ? "none" : "block";
        });
      });
    </script>
  </body>
</html>
`;
}

async function web(outDir) {
  const sections = await collect();
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "third-party-licenses.txt"), renderText(sections));
  writeFileSync(join(outDir, "third-party-licenses.html"), renderHtml(sections));
  console.log(`wrote ${join(outDir, "third-party-licenses.{html,txt}")}`);
}

const [command, arg] = process.argv.slice(2);
if (command === "check") check();
else if (command === "web" && arg) await web(resolve(arg));
else {
  console.error("usage: third-party-licenses.mjs check | web <out-dir>");
  process.exit(2);
}
