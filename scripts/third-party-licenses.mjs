#!/usr/bin/env node
// The site's third-party licence file, and the check that keeps its inputs
// permissive.
//
//   node scripts/third-party-licenses.mjs check
//     Every package the site ships (package-lock.json, not dev) is under an
//     allowed licence. Reads the lockfile only.
//   node scripts/third-party-licenses.mjs web <out.txt>
//     Writes the notice file published beside the site: the JS packages with
//     their licence texts (from node_modules), the fonts in web/src/fonts,
//     the crates compiled into the wasm decoder and into tzf-wasm
//     (cargo-about, rust/about.toml), and the data embedded in tzf-wasm.
//
// The allow-list matches rust/deny.toml, plus OFL-1.1 for a font package.
import { execFileSync } from "node:child_process";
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
    ? readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|ofl)/i.test(f)).sort()
    : [];
  if (files.length) return files.map((f) => readFileSync(join(dir, f), "utf8").trim()).join("\n\n");
  const vendored = join(ROOT, "scripts/licenses", `${name.replace("/", "__")}.txt`);
  return existsSync(vendored) ? readFileSync(vendored, "utf8").trim() : "";
}

const RULE = "=".repeat(80);

/** cargo-about's summary for one crate, from the workspace's config. */
function crateLicences(manifest) {
  return execFileSync(
    "cargo",
    ["about", "generate", "--fail", "-c", "about.toml", "-m", manifest, "licenses/about.hbs"],
    { cwd: join(ROOT, "rust"), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ).trim();
}

/** The crates compiled into tzf-wasm's own wasm. The npm package carries
 * only its MIT LICENSE, so this reads the manifest and lockfile of the
 * release the lockfile pins from its repository and runs cargo-about over
 * them. */
async function tzfWasmCrates(version) {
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
    return crateLicences(join(dir, "Cargo.toml"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function web(outPath) {
  const parts = [];
  parts.push(`Third-party software and data in the Xue viewer

This file lists what the static site at xue.ringsaturn.me ships to the
browser and is not Xue's own code: the JavaScript packages bundled into it,
the Rust crates compiled into its wasm decoder, the fonts it self-hosts and
the data embedded in its time-zone lookup. Xue itself is MIT OR Apache-2.0
(github.com/ringsaturn/xue). The weather data the viewer plays back keeps
each source's terms: see THIRD-PARTY-NOTICES.md in the repository and each
STAC Collection's license and providers.
`);

  parts.push(`${RULE}
Data: time-zone boundaries (tzf-wasm)
${RULE}
The time-zone lookup (tzf-wasm, tzf-rs) embeds a compressed form of the
time-zone boundaries from timezone-boundary-builder
(https://github.com/evansiroky/timezone-boundary-builder), made available
under the Open Database License v1.0 (ODbL):
https://opendatacommons.org/licenses/odbl/1-0/
Boundary data © OpenStreetMap contributors and timezone-boundary-builder
contributors. The packaging (tzf-rel, https://github.com/ringsaturn/tzf-rel)
is a derived database under the same licence.
`);

  const packages = shippedPackages();
  parts.push(`${RULE}
JavaScript packages (${packages.length})
${RULE}
${packages.map((p) => `${p.name} ${p.version}  ${p.license}`).join("\n")}
`);
  for (const p of packages) {
    const text = licenceText(p.name, join(ROOT, p.path));
    if (!text) {
      throw new Error(
        `no licence text for ${p.name}@${p.version}: run npm ci, or add scripts/licenses/${p.name.replace("/", "__")}.txt`,
      );
    }
    parts.push(`${RULE}
${p.name} ${p.version} (${p.license})
${"-".repeat(80)}
${text}
`);
  }

  // Fonts kept in the tree as their foundry releases them, each directory
  // with its licence beside the files.
  const fontRoot = join(ROOT, "web/src/fonts");
  for (const font of readdirSync(fontRoot).sort()) {
    const text = licenceText(font, join(fontRoot, font));
    if (!text) throw new Error(`no licence text beside web/src/fonts/${font}`);
    parts.push(`${RULE}
Font: ${font} (web/src/fonts/${font}, OFL-1.1)
${"-".repeat(80)}
${text}
`);
  }

  parts.push(`${RULE}
Rust crates in the wasm decoder (rust/xue-wasm)
${RULE}
${crateLicences("xue-wasm/Cargo.toml")}
`);

  const tzf = packages.find((p) => p.name === "tzf-wasm");
  if (tzf) {
    parts.push(`${RULE}
Rust crates in tzf-wasm ${tzf.version} (github.com/ringsaturn/tzf-wasm)
${RULE}
${await tzfWasmCrates(tzf.version)}
`);
  }

  writeFileSync(outPath, parts.join("\n"));
  console.log(`wrote ${outPath}`);
}

const [command, arg] = process.argv.slice(2);
if (command === "check") check();
else if (command === "web" && arg) await web(resolve(arg));
else {
  console.error("usage: third-party-licenses.mjs check | web <out.txt>");
  process.exit(2);
}
