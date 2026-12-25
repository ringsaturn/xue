import { expect, type Page, test } from "@playwright/test";

import { fulfillWithRanges, withoutStores } from "./artifacts";
import { fixtureBytes, fixtureJson, stubBasemap } from "./fixtures";

// Empty tiles keep the basemap and the relief (and the network) out of the
// tests entirely.
test.beforeEach(({ page }) => stubBasemap(page, { relief: true }));

const TMP2M_FIXTURE = fixtureBytes("tmp2m.xue");
const PRATE_FIXTURE = fixtureBytes("prate.xue");
const WIND_FIXTURE = fixtureBytes("wind10m.xue");
// One upper-air fill: the temperature family's 850 hPa member, which is what
// gives the temperature tile a level row of its own.
const TMP850_FIXTURE = fixtureBytes("tmp850.xue");
// A field outside the rail's core tiles: reached through the MORE sheet,
// and on the rail only while on screen.
const GUST_FIXTURE = fixtureBytes("gust.xue");
const GUST_HALF_FIXTURE = fixtureBytes("gust.half.xue");
// One level of the pressure family: the viewer draws it as contour lines,
// and it ships no poster, so switching to it exercises the path where nothing
// paints until the first real plane decodes.
const HGT500_FIXTURE = fixtureBytes("hgt500.xue");
// Its half-resolution tier, which is what the level takes as lines over a
// filled field: the lines slot never needs the full grid.
const HGT500_HALF_FIXTURE = fixtureBytes("hgt500.half.xue");
// The manifest of a run published before the Zarr store existed: the
// fixture's `zarr` descriptors dropped, so every session here opens its
// `.xue` container. That is the shape of every run the bucket holds from
// before, of every showcase case and every MRMS round, none of which are
// rebuilt — the container path is a permanent one and this suite is its
// coverage. The default path, the store, is zarr.spec.ts's.
const MANIFEST_FIXTURE = withoutStores(fixtureJson("manifest.json"));
const LATEST_FIXTURE = fixtureJson("latest.json");
const POSTER_FIXTURES: Record<string, Buffer> = {
  "tmp2m.poster.bin": fixtureBytes("tmp2m.poster.bin"),
  "prate.poster.bin": fixtureBytes("prate.poster.bin"),
};
// The ECMWF model is its own dataset: own live pointer, own run directory,
// own 3-hourly time axis.
const ECMWF_TMP2M_FIXTURE = fixtureBytes("ecmwf/tmp2m.xue");
const ECMWF_PRATE_FIXTURE = fixtureBytes("ecmwf/prate.xue");
const ECMWF_MANIFEST_FIXTURE = fixtureJson("ecmwf/manifest.json");
const ECMWF_LATEST_FIXTURE = fixtureJson("latest-ecmwf.json");
// The GFS-SFLUX model: hourly axis, prate without an
// analysis frame, and the optional dswrf solar-radiation bundle.
const SFLUX_FIXTURES: Record<string, Buffer> = {
  "tmp2m.xue": fixtureBytes("sflux/tmp2m.xue"),
  "prate.xue": fixtureBytes("sflux/prate.xue"),
  "dswrf.xue": fixtureBytes("sflux/dswrf.xue"),
};
const SFLUX_MANIFEST_FIXTURE = fixtureJson("sflux/manifest.json");
const SFLUX_LATEST_FIXTURE = fixtureJson("latest-sflux.json");

interface BundleCounters {
  tmp2m: number;
  prate: number;
  /** Either tier of the height bundle; counted only when asked for. */
  hgt500?: number;
}

/** Serves the two-layer manifest contract: the mutable latest.json pointer,
 * the immutable per-run manifest it names, and the per-variable posters. */
async function routeManifest(page: Page): Promise<void> {
  await page.route("**/data/latest.json*", (route) => route.fulfill({ json: LATEST_FIXTURE }));
  await page.route("**/data/gfs.*/manifest.json*", (route) => route.fulfill({ json: MANIFEST_FIXTURE }));
  await page.route("**/data/latest-ecmwf.json*", (route) => route.fulfill({ json: ECMWF_LATEST_FIXTURE }));
  await page.route("**/data/ecmwf.*/manifest.json*", (route) => route.fulfill({ json: ECMWF_MANIFEST_FIXTURE }));
  await page.route("**/data/latest-sflux.json*", (route) => route.fulfill({ json: SFLUX_LATEST_FIXTURE }));
  await page.route("**/data/sflux.*/manifest.json*", (route) => route.fulfill({ json: SFLUX_MANIFEST_FIXTURE }));
  await page.route("**/data/**/*.poster.bin?*", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const body = POSTER_FIXTURES[name];
    if (!body) return route.fulfill({ status: 404, body: "missing" });
    return route.fulfill({ status: 200, contentType: "application/octet-stream", body });
  });
}

async function routeBundle(page: Page, counters?: BundleCounters, prateBody?: Buffer): Promise<void> {
  // Bundle URLs carry a ?v=<crc32> cache-busting query, so match with a
  // trailing wildcard and test the pathname, not the full URL.
  await page.route("**/data/**/*.xue?*", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    // Replying 200 to the app's range-support probe selects the full-download
    // path; probes are not full downloads, so keep them out of the counters.
    const isProbe = route.request().headers().range !== undefined;
    if (counters && !isProbe && (name === "tmp2m.xue" || name === "prate.xue")) {
      counters[name === "tmp2m.xue" ? "tmp2m" : "prate"] += 1;
    }
    if (counters?.hgt500 !== undefined && !isProbe && name.startsWith("hgt500.")) counters.hgt500 += 1;
    const pathname = new URL(route.request().url()).pathname;
    const isEcmwf = pathname.includes("/ecmwf.");
    const isSflux = pathname.includes("/sflux.");
    const body = isSflux
      ? SFLUX_FIXTURES[name]
      : isEcmwf
        ? name === "tmp2m.xue"
          ? ECMWF_TMP2M_FIXTURE
          : ECMWF_PRATE_FIXTURE
        : name === "tmp2m.xue"
          ? TMP2M_FIXTURE
          : name === "tmp850.xue"
            ? TMP850_FIXTURE
            : name === "gust.xue"
              ? GUST_FIXTURE
              : name === "gust.half.xue"
                ? GUST_HALF_FIXTURE
                : name === "wind10m.xue"
                  ? WIND_FIXTURE
                  : name === "hgt500.xue"
                    ? HGT500_FIXTURE
                    : name === "hgt500.half.xue"
                      ? HGT500_HALF_FIXTURE
                      : (prateBody ?? PRATE_FIXTURE);
    if (!body) return route.fulfill({ status: 404, body: "missing" });
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body,
    });
  });
}

interface RangeCounters {
  ranged: number;
  full: number;
  /** Length of every 206 response, in request order — how a narrowed view
   * shows up: a whole temporal group is one long range, a viewport's tiles
   * are several short ones. */
  lengths: number[];
}

/** Serves bundles like a range-capable host (R2): exact 206 responses for
 * single byte ranges, 200 with the whole body otherwise. `latencyMs` holds
 * every response back, which is what keeps a frame pending long enough to
 * interact with it. */
async function routeBundleWithRanges(page: Page, counters?: RangeCounters, latencyMs = 0): Promise<void> {
  await page.route("**/data/**/*.xue?*", async (route) => {
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    const pathname = new URL(route.request().url()).pathname;
    const body = pathname.endsWith("tmp2m.xue")
      ? TMP2M_FIXTURE
      : pathname.endsWith("wind10m.xue")
        ? WIND_FIXTURE
        : pathname.endsWith("gust.xue")
          ? GUST_FIXTURE
          : PRATE_FIXTURE;
    return fulfillWithRanges(
      body,
      route.request().headers().range,
      (length) => {
        if (counters) {
          counters.ranged += 1;
          counters.lengths.push(length);
        }
      },
      () => {
        if (counters) counters.full += 1;
      },
    )(route);
  });
}

/** Pick a forecast model. The title block is the trigger; the switch itself
 * lives in the sheet it opens. */
async function pickModel(page: Page, name: string): Promise<void> {
  await page.locator("#model-trigger").click();
  await page.locator("#model-sheet").getByRole("link", { name }).click();
}

async function waitForReady(page: Page): Promise<void> {
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered", { timeout: 20_000 });
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
}

test("missing manifest shows a recoverable error", async ({ page }) => {
  await page.route("**/data/latest.json*", (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("HTTP 404");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("a manifest this shell refuses reloads the tab once, then shows the error", async ({ page }) => {
  // A run published in a schema a newer shell reads would reach a tab
  // opened before that shell; the reload is what fetches the new shell.
  // Here the manifest is refused by every shell, so the second attempt
  // lands on the error and no third is made.
  let manifestRequests = 0;
  await page.route("**/data/latest.json*", (route) => route.fulfill({ json: LATEST_FIXTURE }));
  await page.route("**/data/gfs.*/manifest.json*", (route) => {
    manifestRequests += 1;
    return route.fulfill({ json: { ...MANIFEST_FIXTURE, schemaVersion: 4 } });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("schema", { timeout: 20_000 });
  expect(manifestRequests).toBe(2);
  await page.waitForTimeout(1_000);
  expect(manifestRequests).toBe(2);
});

test("bundle download failure keeps animation controls disabled", async ({ page }) => {
  await routeManifest(page);
  await page.route("**/data/**/*.xue?*", (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/");
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(page.getByRole("alert")).toContainText("HTTP 404");
  await expect(slider).toBeDisabled();
  await expect(page.getByRole("button", { name: "Play animation" })).toBeDisabled();
  await expect(page.locator("#data-card")).toContainText("Data loading interrupted");
});

test("corrupted bundle fails checksum verification and shows an error", async ({ page }) => {
  await routeManifest(page);
  const corrupted = Buffer.from(PRATE_FIXTURE);
  corrupted[corrupted.length - 100]! ^= 0xff;
  await routeBundle(page, undefined, corrupted);
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("checksum", { timeout: 20_000 });
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeDisabled();
});

test("initial load downloads only the selected variable's bundle", async ({ page }) => {
  const counters: BundleCounters = { tmp2m: 0, prate: 0 };
  await routeManifest(page);
  await routeBundle(page, counters);
  await page.goto("/");
  await waitForReady(page);
  await expect(page.locator("#preload-percent")).toHaveText("100%");
  await expect(page.locator("#preload-bytes")).not.toHaveText("0 B");
  await expect(page.getByRole("button", { name: "Pause animation" })).toBeVisible();
  expect(counters.tmp2m).toBe(0);
  expect(counters.prate).toBe(1);
});

test("the view tile keeps the globe in the column; a phone folds the rest behind its last button", async ({
  page,
}, testInfo) => {
  await routeManifest(page);
  await routeBundle(page, { tmp2m: 0, prate: 0 });
  await page.goto("/");
  await waitForReady(page);
  const tile = page.locator(".maplibregl-ctrl-top-right .view-control");
  await expect(tile.locator(".maplibregl-ctrl-globe")).toBeVisible();
  const terrain = tile.locator(".maplibregl-ctrl-terrain");
  const more = tile.locator(".view-control-more");
  if (testInfo.project.name === "desktop") {
    await expect(terrain).toBeVisible();
    await expect(more).toBeHidden();
    return;
  }
  await expect(terrain).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(terrain).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(terrain).toBeHidden();
});

test("stats panel opens from the map context menu and closes from the card", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // Once loading finishes the buffer card retires; only the context menu's
  // 「详细统计信息」 pins it back, YouTube style.
  const dataCard = page.locator("#data-card");
  await expect(dataCard).toBeHidden();
  await page.locator("#map").click({ button: "right", position: { x: 620, y: 300 } });
  const menu = page.getByRole("menu", { name: "Map options" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitemcheckbox", { name: "Stats for nerds" }).click();
  await expect(menu).toBeHidden();
  await expect(dataCard).toBeVisible();
  await expect(page.locator("#stat-dataset")).toContainText("gfs.");
  await expect(page.locator("#stat-grid")).not.toHaveText("--");
  await expect(page.locator("#stat-decode-rate")).toContainText("/s");
  await expect(page.locator("#stat-graph")).toBeVisible();
  await page.locator("#stats-close").click();
  await expect(dataCard).toBeHidden();
});

test("the legend waits for the field unless the address is the home view", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  const root = page.locator("html");
  await page.goto("/", { waitUntil: "commit" });
  await expect(page.locator("#legend")).toBeVisible();
  await expect(root).not.toHaveAttribute("data-field-opening");
  // The mark is read as the document is parsed, before any module runs.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const legend = document.getElementById("legend")!;
      (window as unknown as { opened: string }).opened = getComputedStyle(legend).visibility;
    });
  });
  await page.goto("/gfs?type=t2m");
  await waitForReady(page);
  expect(await page.evaluate(() => (window as unknown as { opened: string }).opened)).toBe("hidden");
  await expect(root).not.toHaveAttribute("data-field-opening");
  await expect(page.locator("#legend")).toBeVisible();
  await expect(page.locator("#legend-unit")).toHaveText("°C");
});

test("switching variables downloads the other bundle once and keeps both resident", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const counters: BundleCounters = { tmp2m: 0, prate: 0 };
  await routeManifest(page);
  await routeBundle(page, counters);
  await page.goto("/");
  await waitForReady(page);
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page.locator("#variable-title")).toContainText("Temperature");
  await expect(page.locator("#legend-unit")).toHaveText("°C");
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  expect(counters).toEqual({ tmp2m: 1, prate: 1 });
  await page.getByRole("button", { name: "PRECIP RATE" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  expect(counters).toEqual({ tmp2m: 1, prate: 1 });
});

test("wind variable opens the speed field with its particle switch", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const windButton = page.getByRole("button", { name: "WIND 10M" });
  await expect(windButton).toBeVisible();
  await windButton.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "wind10m");
  await expect(page.locator("#legend-unit")).toHaveText("m/s");
  await expect(page.locator("#variable-title")).toContainText("Wind");
  await expect(page.locator("#preload-format")).toHaveText("Xue");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  // Scrubbing a wind frame requires both u and v planes to decode.
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#frame-tooltip")).toContainText("F001");
  // The colored speed field is the layer; the particles are an overlay with
  // its own switch, which this page opens off because it asks for reduced
  // motion — a frozen scatter of dots would be worse than none.
  const particles = page.getByRole("button", { name: "Toggle wind particle animation" });
  await expect(particles).toBeVisible();
  await expect(particles).toHaveAttribute("aria-pressed", "false");
  // A default is not a choice: the link carries nothing until the switch is
  // used, so a reduced-motion visitor does not hand out links that turn the
  // overlay off for everyone else.
  await expect(page).not.toHaveURL(/particles=/);
  await particles.click();
  await expect(particles).toHaveAttribute("aria-pressed", "true");
  await expect(page).not.toHaveURL(/particles=/);
  await particles.click();
  await expect(particles).toHaveAttribute("aria-pressed", "false");
  // Switched off by hand, the link says so.
  await expect(page).toHaveURL(/particles=off/);
  // The switch belongs to the wind layer alone.
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(particles).toBeHidden();
});

test("a pressure level loads as its own contour session", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // The rail's pressure tile is the lines' switch in its overlay section;
  // the surface itself is picked on the capsule's level row. Over a field
  // the row offers the surfaces as lines, none pressed until one is, and
  // ALONE after them, which is the chart by itself.
  await expect(page.locator("#level-row")).toBeVisible();
  await expect(page.locator('#level-row [data-slot="lines"] button[aria-pressed="true"]')).toHaveCount(0);
  const pressureTile = page.getByRole("button", { name: "PRESSURE LINES" });
  await expect(pressureTile).toHaveAttribute("aria-pressed", "false");
  await pressureTile.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(pressureTile).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/lines=hgt500/);
  await page.locator("#level-row button[data-alone]").click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await expect(page.locator("#level-row")).toBeVisible();
  const heightButton = page.getByRole("button", { name: "500MB HEIGHT" });
  await expect(heightButton).toBeVisible();
  await expect(heightButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#variable-title")).toContainText("500 hPa");
  await expect(page.locator("#legend-unit")).toHaveText("m");
  // The level names itself in the URL — there is no separate ?level=.
  await expect.poll(() => new URL(page.url()).searchParams.get("type")).toBe("hgt500");
  // A bundle with no poster still reaches a decoded frame and a live slider.
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#frame-tooltip")).toContainText("F001");
});

test("?lines= draws a pressure surface over the filled field", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  // Every way onto and off the lines in one sitting: more than the default
  // budget holds.
  test.slow();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const counters: BundleCounters = { tmp2m: 0, prate: 0, hgt500: 0 };
  await routeManifest(page);
  await routeBundle(page, counters);
  await page.goto("/?type=precip&lines=hgt500");
  await waitForReady(page);
  // The field is the view: its ground, its legend, its data card. The lines
  // are a second session over it, taking the half tier and loading after
  // the field rather than gating it.
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(page.locator("#legend-unit")).toHaveText("mm/h");
  await expect(page.locator("#preload-format")).toHaveText("Xue");
  await expect.poll(() => counters.hgt500).toBe(1);
  expect(counters.prate).toBe(1);
  // The level row belongs to the lines slot, wherever the lines are drawn.
  await expect(page.locator("#level-row")).toBeVisible();
  await expect(page.getByRole("button", { name: "500MB HEIGHT" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "PRECIP RATE" })).toHaveAttribute("aria-pressed", "true");
  // The rail's pressure switch reads on while the lines are drawn.
  await expect(page.getByRole("button", { name: "PRESSURE LINES" })).toHaveAttribute("aria-pressed", "true");
  // The lines follow the timeline of the field.
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#frame-tooltip")).toContainText("F001");
  // A fill switch keeps the lines: the level row stays, the URL carries both.
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(page.locator("#level-row")).toBeVisible();
  await expect(page).toHaveURL(/type=temp/);
  await expect(page).toHaveURL(/lines=hgt500/);
  expect(counters).toEqual({ tmp2m: 1, prate: 1, hgt500: 1 });
  // The level row's ALONE member is the chart alone: the field goes, the
  // level names itself in `type` and `lines` goes, so the two never
  // contradict each other. The rail's switch stays on: the lines are drawn.
  const alone = page.locator("#level-row button[data-alone]");
  await expect(alone).toHaveAttribute("aria-pressed", "false");
  await alone.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await expect(alone).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/type=hgt500/);
  await expect(page).not.toHaveURL(/lines=/);
  await expect(page.locator("#legend")).toBeHidden();
  await expect(page.getByRole("button", { name: "PRESSURE LINES" })).toHaveAttribute("aria-pressed", "true");
  // ALONE again puts the field last on screen back under the lines.
  await alone.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(page).toHaveURL(/type=temp/);
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(page.locator("#legend")).toBeVisible();
  // Back to another field, and the lines stay over it.
  await page.getByRole("button", { name: "PRECIP RATE" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(page).toHaveURL(/type=precip/);
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(page.locator("#legend")).toBeVisible();
  // Every session stayed resident throughout.
  expect(counters).toEqual({ tmp2m: 1, prate: 1, hgt500: 1 });
  // Over a field the pressed lines member is the overlay's off switch:
  // pressing it again takes the lines away, and with them their level group
  // and the `lines` parameter, leaving the field as it was.
  const linesButton = page.locator('#level-row button[data-variable="hgt500"]');
  await expect(linesButton).toHaveClass(/is-removable/);
  await linesButton.click();
  await expect(page).not.toHaveURL(/lines=/);
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  const pressureTile = page.getByRole("button", { name: "PRESSURE LINES" });
  await expect(pressureTile).toHaveAttribute("aria-pressed", "false");
  // The group stays on the row with nothing pressed, so a slip is undone
  // with one press rather than a trip through the chart view.
  await expect(page.locator("#level-row")).toBeVisible();
  await expect(page.locator('#level-row [data-slot="lines"] button[aria-pressed="true"]')).toHaveCount(0);
  await expect(linesButton).not.toHaveClass(/is-removable/);
  await linesButton.click();
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(linesButton).toHaveAttribute("aria-pressed", "true");
  await expect(linesButton).toHaveClass(/is-removable/);
  expect(counters).toEqual({ tmp2m: 1, prate: 1, hgt500: 1 });
  // The rail's switch is the same off switch, and on again brings back the
  // surface last drawn.
  await pressureTile.click();
  await expect(page).not.toHaveURL(/lines=/);
  await expect(pressureTile).toHaveAttribute("aria-pressed", "false");
  await pressureTile.click();
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(pressureTile).toHaveAttribute("aria-pressed", "true");
  // As the view itself the lines cannot be switched off, only changed; the
  // rail's switch from there puts the field back rather than emptying the
  // screen.
  await alone.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await expect(page.locator('#level-row button[data-variable="hgt500"]')).not.toHaveClass(/is-removable/);
  await page.locator('#level-row button[data-variable="hgt500"]').click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await pressureTile.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(page).toHaveURL(/lines=hgt500/);
  expect(counters).toEqual({ tmp2m: 1, prate: 1, hgt500: 1 });
});

test("playback keeps moving with lines over the field", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/?type=precip&lines=hgt500");
  await waitForReady(page);
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(page.getByRole("button", { name: "Pause animation" })).toBeVisible();
  // Two sessions decode for every frame; the field gates the playhead and
  // the lines catch up, so the playhead has to keep walking the axis rather
  // than wait on both.
  await expect.poll(() => slider.inputValue().then(Number), { timeout: 15_000 }).toBeGreaterThan(8);
  await expect(page.locator("#level-row")).toBeVisible();
});

test("the temperature tile opens a family whose level row picks the surface", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // Precipitation is a single layer: the row carries its totals' windows
  // and the lines group, offering the run's pressure surfaces with none
  // pressed.
  await expect(page.locator("#level-row .level-group")).toHaveCount(2);
  await expect(page.locator('#level-row .level-group[data-slot="lines"]')).toBeVisible();
  // The family tile opens its surface member, and the row lists the members
  // the run publishes with the surface pressed.
  // The rail's family tile and the level row's surface member share a name,
  // so the rail is addressed by its own group.
  const temperatureTile = page.locator('.variable-rail button[data-variable="tmp2m"]');
  await temperatureTile.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(page.locator("#level-row")).toBeVisible();
  const surfaceButton = page.locator('#level-row button[data-variable="tmp2m"]');
  const upperButton = page.locator('#level-row button[data-variable="tmp850"]');
  await expect(surfaceButton).toHaveAttribute("aria-pressed", "true");
  await expect(upperButton).toHaveAttribute("aria-pressed", "false");
  // 850 hPa is its own session with its own codebook, palette and title,
  // and the family tile's gloss follows the member.
  await expect(temperatureTile.locator("small")).toHaveText("2M");
  await upperButton.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(upperButton).toHaveAttribute("aria-pressed", "true");
  await expect(temperatureTile.locator("small")).toHaveText("850");
  await expect(page.locator("#variable-title")).toContainText("850 hPa");
  await expect(page.locator("#legend-unit")).toHaveText("°C");
  await expect(page.locator("#legend")).toBeVisible();
  // The level names itself in the URL, and the family tile stays pressed.
  await expect.poll(() => new URL(page.url()).searchParams.get("type")).toBe("tmp850");
  await expect(temperatureTile).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  // Lines over the upper-air field put a second group beside the family's.
  await page.getByRole("button", { name: "PRESSURE LINES" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(page.locator("#level-row .level-group")).toHaveCount(2);
  await expect(page.locator('#level-row button[data-variable="hgt500"]')).toHaveAttribute("aria-pressed", "true");
  // Through the chart alone and back: the family reopens the member last
  // on screen, with the lines still over it.
  await page.locator("#level-row button[data-alone]").click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await expect(temperatureTile).toHaveAttribute("aria-pressed", "false");
  await temperatureTile.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(page).toHaveURL(/lines=hgt500/);
  await expect(page.locator("#level-row .level-group")).toHaveCount(2);
  await expect(page.locator('#level-row button[data-variable="hgt500"]')).toHaveAttribute("aria-pressed", "true");
});

test("the precipitation's level row sums the rate over a window", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const rate = page.locator('#level-row [data-accum] button[data-accum=""]');
  const day = page.locator('#level-row button[data-accum="86400"]');
  await expect(rate).toHaveAttribute("aria-pressed", "true");
  await expect(day).toHaveAttribute("aria-pressed", "false");
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/accum=24h/);
  await expect(page.locator("#legend-unit")).toHaveText("mm");
  await expect(page.locator("#variable-title")).toHaveText("Precipitation 24H Total");
  await expect(page.locator("#variable-code")).toContainText("APCP 24H");
  // The window is the precipitation's: another field drops it from the link,
  // and coming back draws the total again.
  await page.locator('.variable-rail button[data-variable="tmp2m"]').click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(page).not.toHaveURL(/accum=/);
  await page.locator('.variable-rail button[data-variable="prate"]').click();
  await expect(page).toHaveURL(/accum=24h/);
  await rate.click();
  await expect(page).not.toHaveURL(/accum=/);
  await expect(page.locator("#legend-unit")).toHaveText("mm/h");
});

test("the precipitation's RANGE sums a span dragged out on the track", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const range = page.locator('#level-row button[data-accum="range"]');
  const band = page.locator("#track-range");
  await expect(band).toBeHidden();
  await range.click();
  await expect(range).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/accum=\d{10}-\d{10}/);
  await expect(band).toBeVisible();
  await expect(page.locator("#legend-unit")).toHaveText("mm");
  await expect(page.locator("#variable-code")).toContainText("APCP");
  const before = new URL(page.url()).searchParams.get("accum");
  // A drag across the middle of the track is a new range.
  const box = (await page.locator("#frame-slider").boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, y, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => new URL(page.url()).searchParams.get("accum")).not.toBe(before);
  await expect(page).toHaveURL(/accum=\d{10}-\d{10}/);
  await expect(band).toBeVisible();
  // A drag inside the band slides it, keeping its length.
  const dragged = new URL(page.url()).searchParams.get("accum");
  const code = await page.locator("#variable-code").textContent();
  await page.mouse.move(box.x + box.width * 0.45, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, y, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.35, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => new URL(page.url()).searchParams.get("accum")).not.toBe(dragged);
  await expect(page.locator("#variable-code")).toHaveText(code!);
});

test("a level row wider than the capsule stays where the press was", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  await page.addStyleTag({ content: "#level-row { flex: 0 0 220px; max-width: 220px; }" });
  const row = page.locator("#level-row");
  const lines = page.locator('#level-row button[data-variable="hgt500"]');
  await lines.scrollIntoViewIfNeeded();
  const scrollLeft = () => row.evaluate((element) => element.scrollLeft);
  const before = await scrollLeft();
  expect(await row.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  // The rate stays pressed further along the row, and must not pull it there:
  // not when the lines go on, and not when they come off.
  await lines.click();
  await expect(lines).toHaveAttribute("aria-pressed", "true");
  expect(await scrollLeft()).toBe(before);
  await lines.click();
  await expect(lines).toHaveAttribute("aria-pressed", "false");
  expect(await scrollLeft()).toBe(before);
});

test("the rail is three sections, and MORE lists the fields the core tiles do not", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // The field section: the core tiles the run ships (temperature,
  // precipitation, wind — no cloud on this fixture) and MORE; the gust is
  // published but not core, so it has no tile until it is on screen.
  const rail = page.locator(".variable-rail");
  const fieldSection = rail.locator('.rail-section[data-section="field"]');
  await expect(fieldSection.locator("button:visible")).toHaveCount(4);
  await expect(fieldSection.locator('button[data-variable="tmp2m"]')).toBeVisible();
  await expect(fieldSection.locator('button[data-variable="prate"]')).toBeVisible();
  await expect(fieldSection.locator('button[data-variable="wind10m"]')).toBeVisible();
  const gustTile = fieldSection.locator('button[data-variable="gust"]');
  await expect(gustTile).toBeHidden();
  const more = page.locator("#field-more");
  await expect(more).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  // The overlay section carries the pressure switch; the marks section is
  // empty — the fixture publishes no station product, and the radar sites
  // are offered only over a reflectivity.
  await expect(rail.locator('.rail-section[data-section="overlay"] button:visible')).toHaveCount(1);
  await expect(rail.locator('.rail-section[data-section="mark"] button:visible')).toHaveCount(0);
  await expect(page.locator("#radar-tile")).toBeHidden();
  // MORE opens the sheet: every field the run publishes, in its group, the
  // one on screen checked.
  await more.click();
  const sheet = page.locator("#field-sheet");
  await expect(sheet).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.locator("button[data-field]")).toHaveCount(4);
  await expect(sheet.locator('button[data-field="prate"]')).toHaveAttribute("aria-pressed", "true");
  // The charts come first: of the classic pairs, the fixture ships both
  // halves of 850 hPa temperature under 500 hPa height alone.
  await expect(sheet.locator(".field-group-heading")).toHaveText(["Charts", "Temperature", "Moisture", "Wind"]);
  const chart = sheet.locator("button[data-chart]");
  await expect(chart).toHaveCount(1);
  await expect(chart).toHaveAttribute("data-chart", "tmp850+hgt500");
  await expect(chart).toHaveAttribute("aria-pressed", "false");
  // A family's row carries a chip per surface the run publishes, the
  // second way onto a level; a chip opens its member and the tile's gloss
  // follows it.
  await expect(sheet.locator("button[data-member]")).toHaveText(["2M", "850"]);
  await sheet.locator('button[data-member="tmp850"]').click();
  await expect(sheet).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(fieldSection.locator('button[data-variable="tmp2m"] small')).toHaveText("850");
  await expect(fieldSection.locator('button[data-variable="tmp2m"]')).toHaveAttribute("aria-pressed", "true");
  await more.click();
  await expect(sheet.locator('button[data-member="tmp850"]')).toHaveAttribute("aria-pressed", "true");
  // A row closes the sheet and opens its field, which then has a tile on
  // the rail beside the core ones.
  await sheet.locator('button[data-field="gust"]').click();
  await expect(sheet).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "gust");
  await expect(page).toHaveURL(/type=gust/);
  await expect(gustTile).toBeVisible();
  await expect(gustTile).toHaveAttribute("aria-pressed", "true");
  await expect(fieldSection.locator("button:visible")).toHaveCount(5);
  // Back on a core tile the extra tile goes; the family reopens the member
  // last on screen, and its gloss follows.
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(fieldSection.locator('button[data-variable="tmp2m"] small')).toHaveText("850");
  await expect(gustTile).toBeHidden();
  await expect(fieldSection.locator("button:visible")).toHaveCount(4);
  // A chart opens its fill under its lines in one press, and reads as
  // pressed while that pair is on screen.
  await more.click();
  await chart.click();
  await expect(sheet).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(page).toHaveURL(/type=tmp850/);
  await expect(page).toHaveURL(/lines=hgt500/);
  await more.click();
  await expect(chart).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // Escape closes the sheet and hands focus back to MORE.
  await more.click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(more).toBeFocused();
});

test("?type=tmp850 opens the upper-air field straight from the URL", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/?type=t850");
  await waitForReady(page);
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp850");
  await expect(page.locator("#level-row")).toBeVisible();
  await expect(page.locator("#variable-code")).toContainText("TMP 850MB");
});

test("?type=hgt500 opens the height view straight from the URL", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/?type=hgt500");
  await waitForReady(page);
  await expect(page.locator("body")).toHaveAttribute("data-variable", "hgt500");
  await expect(page.locator("#variable-code")).toContainText("HGT 500MB");
});

test("switching to ECMWF loads its own run on a mixed-cadence 240-hour timeline", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  await pickModel(page, "ECMWF IFS 0.25°");
  await expect(page.locator("body")).toHaveAttribute("data-model", "ecmwf");
  await waitForReady(page);
  await expect(page).toHaveURL(/\/ecmwf(\?|$)/);
  await expect(page.locator("#variable-code")).toContainText("ECMWF");
  // The mixed axis (schemaVersion 2 bundles): 3-hourly to 144 hours, then
  // 6-hourly to 240. The de-accumulated prate has no analysis frame:
  // 49 + 16 - 1 = 64 frames starting at F003; the horizon reads +240H.
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toHaveAttribute("max", "63");
  await expect(page.locator("#forecast-hour")).toHaveText("F003");
  await expect(page.locator("#track-start")).toHaveText("+3H");
  await expect(page.locator("#track-horizon")).toHaveText("+240H");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#frame-tooltip")).toContainText("F006");
  // Temperature keeps its analysis frame: 65 frames from F000, and the
  // playhead stays on the same forecast hour across the axis change.
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  await expect(slider).toHaveAttribute("max", "64");
  await expect(page.locator("#forecast-hour")).toHaveText("F006");
  // The 6-hourly tail past the cadence change scrubs like any other frame.
  await slider.focus();
  await page.keyboard.press("End");
  await expect(page.locator("#forecast-hour")).toHaveText("F240");
  // And back: GFS re-tunes to its own hourly axis.
  await pickModel(page, "GFS NOAA 0.25°");
  await waitForReady(page);
  await expect(page.locator("body")).toHaveAttribute("data-model", "gfs");
  await expect(slider).toHaveAttribute("max", "120");
});

test("the SFLUX station reveals and renders the solar radiation layer", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // GFS ships no dswrf bundle, so the SOLAR button stays hidden there.
  await expect(page.getByRole("button", { name: "SOLAR FLUX" })).toBeHidden();
  await pickModel(page, "GFS sflux 13 km");
  await expect(page.locator("body")).toHaveAttribute("data-model", "sflux");
  await waitForReady(page);
  await expect(page).toHaveURL(/\/sflux(\?|$)/);
  const solarButton = page.getByRole("button", { name: "SOLAR FLUX" });
  await expect(solarButton).toBeVisible();
  // The de-averaged prate has no analysis frame: 120 hourly frames from F001.
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toHaveAttribute("max", "119");
  await expect(page.locator("#forecast-hour")).toHaveText("F001");
  await solarButton.click();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "dswrf");
  await expect(page.locator("#legend-unit")).toHaveText("W/m²");
  await expect(page.locator("#variable-title")).toContainText("Radiation");
  await expect(page.locator("#variable-code")).toContainText("GFS-SFLUX");
  await expect(page).toHaveURL(/\/sflux\?type=solar/);
  // dswrf keeps its analysis frame: 121 hourly frames from F000.
  await expect(slider).toHaveAttribute("max", "120");
  await expect(slider).toBeEnabled();
  // Back on GFS the solar button hides again and the selection falls back.
  await pickModel(page, "GFS NOAA 0.25°");
  await waitForReady(page);
  await expect(page.locator("body")).toHaveAttribute("data-model", "gfs");
  await expect(page.getByRole("button", { name: "SOLAR FLUX" })).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
});

test("URL entry /gfs?type=wind opens the wind layer directly", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/gfs?type=wind");
  await expect(page.locator("body")).toHaveAttribute("data-variable", "wind10m", { timeout: 20_000 });
  await expect(page.locator("#legend-unit")).toHaveText("m/s");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/gfs\?type=wind/);
});

// `vorticity` is a well-formed bundle name, so the URL parser passes it
// through rather than rejecting it — the shell is not the registry of what
// exists. What decides is the manifest: this run does not ship it, so the
// composition falls back to the default and the URL is rewritten.
test("a type the run does not ship falls back to the default variable", async ({ page }) => {
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/?type=vorticity");
  await waitForReady(page);
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(page).toHaveURL(/\/\?type=precip/);
});

test("switching variables updates the shareable URL", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  await expect(page).toHaveURL(/\/\?type=precip/);
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page).toHaveURL(/\/\?type=temp/);
  await page.getByRole("button", { name: "WIND 10M" }).click();
  await expect(page).toHaveURL(/\/\?type=wind/, { timeout: 20_000 });
});

test("cold start fetches the selected variable's first-frame poster", async ({ page }) => {
  const posters: string[] = [];
  await routeManifest(page);
  await routeBundle(page);
  page.on("request", (request) => {
    if (request.url().includes(".poster.bin")) posters.push(request.url());
  });
  await page.goto("/");
  await waitForReady(page);
  expect(posters.length).toBeGreaterThan(0);
  expect(posters[0]).toContain("prate.poster.bin");
});

test("animation starts automatically, advances, and can pause", async ({ page }) => {
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  const pause = page.getByRole("button", { name: "Pause animation" });
  await expect(pause).toBeVisible();
  await expect(slider).not.toHaveValue("0", { timeout: 10_000 });
  await pause.click();
  await expect(page.getByRole("button", { name: "Play animation" })).toBeVisible();
  const pausedAt = await slider.inputValue();
  await page.waitForTimeout(1_400);
  await expect(slider).toHaveValue(pausedAt);
});

test("the speed button cycles the frame rate and remembers the choice", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // 121 frames loop for ten seconds at the default rate — no step-down.
  const speed = page.getByRole("button", { name: "Playback speed" });
  await expect(speed).toHaveText("12 FPS");
  await speed.click();
  await expect(speed).toHaveText("24 FPS");
  await speed.click();
  await expect(speed).toHaveText("3 FPS");

  // A chosen rate outranks the per-dataset default on the next visit.
  await page.reload();
  await waitForReady(page);
  await expect(speed).toHaveText("3 FPS");
});

test("a mixed-cadence axis holds its longer steps longer", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "timing-sensitive, one project is enough");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  // ECMWF temperature: 65 frames, 3-hourly to F144 then 6-hourly to F240.
  await pickModel(page, "ECMWF IFS 0.25°");
  await waitForReady(page);
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toHaveAttribute("max", "64");

  // The slowest rung keeps decode well ahead of playback, so what the clock
  // measures is the pacing and nothing else.
  const speed = page.getByRole("button", { name: "Playback speed" });
  for (let click = 0; click < 4 && (await speed.innerText()).trim() !== "3 FPS"; click += 1) {
    await speed.click();
  }
  await expect(speed).toHaveText("3 FPS");
  const play = page.getByRole("button", { name: "Play animation" });
  const pause = page.getByRole("button", { name: "Pause animation" });

  // The window is closed by the page's own clock, not by a round-tripped
  // pause.click(): on a loaded machine that click lands well after the
  // timeout, and every millisecond of its lateness would be counted as
  // playback progress. Pausing still happens, just after the measurement.
  async function framesAdvancedFrom(index: number): Promise<number> {
    await slider.fill(String(index));
    await play.click();
    const advanced = await page.evaluate(
      ([start, windowMs]) =>
        new Promise<number>((resolve) => {
          const control = document.querySelector("input[type=range]") as HTMLInputElement;
          window.setTimeout(() => resolve(Number(control.value) - start), windowMs);
        }),
      [index, 2_400] as const,
    );
    await pause.click();
    return advanced;
  }

  // 2.4 s at 3 fps buys ~7 three-hourly frames at the head; the tail's steps
  // are twice as long (index 49 is F150), so it must advance at about half
  // the rate. The assertion is that ratio rather than absolute counts: how
  // many frames actually land depends on how fast the machine decodes and
  // paints, but the pacing between the two segments does not.
  const head = await framesAdvancedFrom(0);
  const tail = await framesAdvancedFrom(49);
  // Printed so a failure on a machine this cannot be reproduced on says
  // which half broke: a head that also crawls is a slow runner, a tail that
  // keeps pace with the head is the dwell not being applied at all.
  console.log(`dwell: head=${head} tail=${tail}`);
  expect(head).toBeGreaterThanOrEqual(4);
  expect(tail).toBeGreaterThan(0);
  expect(tail * 1.5).toBeLessThanOrEqual(head);
});

test("reduced motion disables autostart and keeps keyboard scrubbing", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(page.getByRole("button", { name: "Play animation" })).toBeEnabled();
  await page.waitForTimeout(1_200);
  await expect(slider).toHaveValue("0");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("1");
  await expect(page.locator("#frame-tooltip")).toContainText("F001");
});

test("range-capable server streams on demand and never downloads the full body", async ({ page }, testInfo) => {
  // A view that spans the grid fetches whole temporal groups; the narrow
  // phone viewport does not, and has its own test below.
  test.skip(testInfo.project.name !== "desktop", "a global view is a desktop-width view");
  // Full residency needs several playback loops. Budget well past the
  // measured worst case (a tripled test.slow() once left no room) so only a real
  // stall fails.
  test.setTimeout(180_000);
  const counters: RangeCounters = { ranged: 0, full: 0, lengths: [] };
  await routeManifest(page);
  await routeBundleWithRanges(page, counters);
  await page.goto("/");
  // Streaming mode: the page becomes interactive on the structural prefix.
  // With windowed prefetch the bundle only becomes fully resident as
  // playback sweeps the timeline, so residency takes roughly one full loop —
  // and more than one whenever a group's range fetch misses its window pass.
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered", { timeout: 120_000 });
  await expect(page.locator("#preload-percent")).toHaveText("100%");
  await expect(page.locator("#preload-format")).toHaveText("Xue");
  expect(counters.ranged).toBeGreaterThan(1);
  expect(counters.full).toBe(0);
});

test("the credit mark opens the sources sheet, and the line folds into it on a phone", async ({ page }, testInfo) => {
  // This is a test of the chrome, not of playback: with the animation running
  // under software GL every round trip below waited on a frame (the phone
  // project took 27 s of its 30 s budget, and a slower runner ran out), so it
  // opens the page still, the way the language and appearance tests do.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  // The line sits beside the capsule where the screen has room for it; a
  // phone never had that room, and keeps only the mark.
  const line = page.locator(".source-note .source-line");
  if (testInfo.project.name === "mobile") await expect(line).toBeHidden();
  else await expect(line).toContainText("OpenStreetMap");
  // GFS is on screen: the line carries the basemap credit and nothing else.
  // The dataset notices stay in the markup and are hidden by the stylesheet,
  // so this is a visibility check, not a text one — textContent has them.
  await expect(page.locator('.source-credit[data-credit-model="ecmwf"]')).toBeHidden();
  await expect(page.locator('.source-credit[data-credit-model="cma"]')).toBeHidden();
  const trigger = page.getByRole("button", { name: "SOURCES" });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const sheet = page.getByRole("dialog", { name: "Data & credits" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("link", { name: /ECMWF Open Data/ })).toBeVisible();
  await expect(sheet.getByRole("link", { name: /Protomaps/ })).toHaveAttribute("href", "https://protomaps.com");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
});

test("a phone-sized view buffers its own tiles and says so", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "the phone viewport is the narrow one");
  // The viewport residency is a WASM decode of the phone's tiles under
  // software GL: ~90 s on a quiet runner, and the 120 s it used to allow was
  // inside the spread, so a loaded runner failed a session that was only
  // slow. Give it the room the desktop residency test has.
  test.setTimeout(240_000);
  const counters: RangeCounters = { ranged: 0, full: 0, lengths: [] };
  await routeManifest(page);
  await routeBundleWithRanges(page, counters);
  await page.goto("/");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  // The phone shows a fraction of the world, so the session never fetches
  // the rest of the grid — and the card reports what it did buffer rather
  // than stalling short of "fully buffered".
  await expect(page.locator("#preload-state")).toHaveText("Viewport fully buffered", { timeout: 180_000 });
  await expect(page.locator("#preload-percent")).not.toHaveText("100%");
  await expect(page.locator("#preload-format")).toContainText("Xue");
  expect(counters.ranged).toBeGreaterThan(1);
  expect(counters.full).toBe(0);
});

test("scrubbing works while data arrives through range requests", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundleWithRanges(page);
  await page.goto("/");
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toBeEnabled({ timeout: 20_000 });
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("1");
  await expect(page.locator("#frame-tooltip")).toContainText("F001");
});

// The UI locale is the path's prefix (`/zh/`; English has none, and
// Playwright's en-US browser stays on it, so every other test runs the
// English UI). The settings sheet lists the thirteen languages, each naming
// itself in its own script. Picking one persists it, moves the address to
// that language's prefix and switches the page in place — no reload, the
// session and its frames stay. The basemap label language rides the same
// locale, but the tests stub out the tile API.
test("/zh/ renders the Chinese UI and the picker switches back", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/zh/");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.locator("#preload-state")).toHaveText("数据包已驻留内存", { timeout: 20_000 });
  await expect(page.getByRole("slider", { name: "预报时次" })).toBeEnabled({ timeout: 20_000 });
  // toHaveText (not toBeVisible): a rail tile shows its glyph and carries the
  // code and gloss visually hidden, for the accessible name.
  const tempLabel = page.locator('button[data-variable="tmp2m"] small');
  await expect(tempLabel).toHaveText("气温");
  await expect(page.locator('button[data-variable="tmp2m"] .rail-glyph')).toHaveText("温");
  // The gear opens the settings sheet; its language row lists the
  // endonyms, with the current language checked.
  const trigger = page.locator("#settings-toggle");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  const sheet = page.locator("#settings-sheet");
  await expect(sheet).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.locator('button[data-locale="zh"]')).toHaveAttribute("aria-current", "true");
  await expect(sheet.locator('button[data-locale="ja"]')).toHaveText("日本語");
  await expect(sheet.locator("button[data-locale]")).toHaveCount(13);
  // A marker on the window survives only if the document does.
  await page.evaluate(() => {
    (window as unknown as { __xueSameDocument: boolean }).__xueSameDocument = true;
  });
  await sheet.locator('button[data-locale="en"]').click();
  // The address follows: English has no prefix.
  await expect(page).toHaveURL(/^http:\/\/[^/]+\/(\?|$)/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(tempLabel).toHaveText("2M");
  // Copy the shell composed itself follows too: the data card's state line,
  // the picker's check, the slider's name.
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered");
  await expect(sheet.locator('button[data-locale="en"]')).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled();
  expect(await page.evaluate(() => (window as unknown as { __xueSameDocument?: boolean }).__xueSameDocument)).toBe(
    true,
  );
});

// The language's prefix: the same page, a different dictionary and a
// different <html lang>.
test("/ja/ renders the Japanese UI", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/ja/");
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator("#preload-state")).toHaveText("バンドルをすべて保持しました", { timeout: 20_000 });
  await expect(page.locator('button[data-variable="tmp2m"] small')).toHaveText("気温");
  await expect(page.locator('button[data-variable="tmp2m"] .rail-glyph')).toHaveText("温");
  // Escape closes the settings sheet and hands focus back to the gear.
  const trigger = page.locator("#settings-toggle");
  await expect(trigger).toHaveAttribute("aria-label", "設定");
  await trigger.click();
  await expect(page.locator("#settings-sheet")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#settings-sheet")).toBeHidden();
  await expect(trigger).toBeFocused();
});

// Appearance is resolved before the first paint (an inline script in the
// shell); the settings sheet persists the other side and restamps the document
// in place — the session, its decoded frames and the playhead all stay.
test("the appearance toggle round-trips between paper and void", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "light");
  await page.evaluate(() => {
    (window as unknown as { __xueSameDocument: boolean }).__xueSameDocument = true;
  });
  await page.locator("#settings-toggle").click();
  await page.locator("#settings-sheet").getByRole("radio", { name: "Dark" }).click();
  await expect(page).toHaveURL(/theme=dark/);
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered");
  expect(await page.evaluate(() => (window as unknown as { __xueSameDocument?: boolean }).__xueSameDocument)).toBe(
    true,
  );
  // The choice outlives the URL: a fresh visit with no param reads it back.
  await page.goto("/");
  await expect(root).toHaveAttribute("data-theme", "dark");
  // An explicit param outranks both the stored choice and the OS preference.
  await page.goto("/?theme=light");
  await expect(root).toHaveAttribute("data-theme", "light");
});

test("clicking the map pins a point and reads its whole series at once", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const panel = page.locator("#probe-panel");
  await expect(panel).toBeHidden();
  // The line that says so stands until the first pin.
  const hint = page.locator("#pin-hint");
  await expect(hint).toHaveText("Click the map to read a point's time series");
  // The panel docks over the capsule at its width — 960px centred on the
  // 1280px viewport, x 160–1120 — so every point pinned here sits left of
  // both, where a second click still reaches the map.
  await page.locator("#map").click({ position: { x: 100, y: 300 } });
  await expect(panel).toBeVisible();
  await expect(hint).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem("xue-pinned"))).toBe("1");
  // The probe names the variable it reads, the point clicked and, apart
  // from it, the model cell whose numbers those are.
  await expect(page.locator("#probe-code")).toHaveText("PRATE SFC");
  await expect(page.locator("#probe-coords")).toContainText("°");
  await expect(page.locator("#probe-cell")).toHaveText(/^Cell \d+\.\d{2}°[NS] \d+\.\d{2}°[EW]$/);
  await expect(page.locator("#probe-value")).toContainText("mm/h");
  // The container is tiled, so the whole series comes out of the one tile
  // holding the cell rather than filling in frame by frame as playback walks
  // the axis.
  const count = page.locator("#probe-count");
  await expect(count).toHaveText("121 / 121");
  // With every frame in hand the progress line is off the screen.
  await expect(count).toBeHidden();
  await expect(page.locator("#probe-hint")).toBeHidden();
  // The track's tooltip and the slider carry the pin's reading too.
  const reading = await page.locator("#probe-value").innerText();
  await expect(page.locator("#frame-tooltip")).toHaveText(new RegExp(`^F\\d{3} · .+ · ${reading}$`));
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toHaveAttribute(
    "aria-valuetext",
    new RegExp(`, ${reading}$`),
  );
  // Under the sparkline, the meteogram rows the run can fill — the fixture
  // publishes the three surface bundles — each labelled by its code. The
  // precipitation row reads the session already on screen; the others
  // would need their bundles opened as probe sessions, which a host that
  // cannot serve ranges (this stub answers 200) never gets, so they stay
  // empty rather than downloading a bundle whole behind a click.
  const rows = page.locator("#probe-rows .probe-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-row", "temperature");
  await expect(rows.nth(1)).toHaveAttribute("data-row", "precipitation");
  await expect(rows.nth(2)).toHaveAttribute("data-row", "wind");
  await expect(rows.nth(0).locator(".probe-row-code")).toHaveText("TMP 2M");
  await expect(rows.nth(2).locator(".probe-row-code")).toHaveText("WIND · GUST 10M");
  await expect(rows.nth(1)).toHaveAttribute("data-state", "complete");
  await expect(rows.nth(1).locator(".probe-row-value")).toHaveText(/^\d+\.\d+$/);
  await expect(rows.nth(1).locator(".probe-row-note")).toHaveText("mm/h");
  await expect(rows.nth(0)).toHaveAttribute("data-state", "empty");
  await expect(rows.nth(0).locator(".probe-row-value")).toHaveText("--");
  // Pinning a second point re-reads the series there: the panel follows the
  // new cell instead of holding the first one's numbers.
  const coords = page.locator("#probe-coords");
  const first = await coords.textContent();
  await page.locator("#map").click({ position: { x: 100, y: 520 } });
  await expect(coords).not.toHaveText(first ?? "");
  await expect(count).toHaveText("121 / 121");
  // And back to the first point, which the request bookkeeping must not
  // mistake for a series it already has.
  await page.locator("#map").click({ position: { x: 100, y: 300 } });
  await expect(coords).toHaveText(first ?? "");
  await expect(count).toHaveText("121 / 121");
  // Scrubbing changes the reading, not the series behind it.
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await slider.focus();
  for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveValue("3");
  await expect(count).toHaveText("121 / 121");
  // Escape retires the panel.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test.describe("the clock", () => {
  // A viewer in New York: the fixture's 06Z run is 02:00 there in August.
  test.use({ timezoneId: "America/New_York" });

  test("reads in the browser's zone, then in a pinned point's, then back", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await routeManifest(page);
    await routeBundle(page);
    // The camera over Tokyo, so a click at the middle of the map pins a
    // point well inside one zone.
    await page.goto("/#map=5/35.68/139.77");
    await waitForReady(page);
    const validTime = page.locator("#valid-time");
    await expect(validTime).toHaveText("08/15 02:00 UTC-4");
    // The run cycle is named in UTC whatever the clock reads in.
    const runTime = page.locator("#run-time");
    await expect(runTime).toHaveText("08/15 06:00 UTC");
    await page.locator("#map").click({ position: { x: 640, y: 300 } });
    const panel = page.locator("#probe-panel");
    await expect(panel).toBeVisible();
    // The zone index is 4 MB and loads behind the first pin.
    await expect(page.locator("#probe-zone")).toHaveText("Asia/Tokyo", { timeout: 20_000 });
    await expect(validTime).toHaveText("08/15 15:00 UTC+9");
    await expect(runTime).toHaveText("08/15 06:00 UTC");
    await expect(page.locator("#frame-tooltip")).toContainText("08/15 15:00");
    // Unpinned, the clock is the viewer's own again.
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(validTime).toHaveText("08/15 02:00 UTC-4");
  });
});

/** Move the playhead without playing: the app treats a slider `input` the
 * same way whether it came from a drag or a keypress. */
async function scrubTo(page: Page, index: number): Promise<void> {
  await page.getByRole("slider", { name: "Forecast hour" }).evaluate((element: HTMLInputElement, value: number) => {
    element.value = String(value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, index);
}

test("zooming in narrows a streaming session to the viewport's tiles", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  const counters: RangeCounters = { ranged: 0, full: 0, lengths: [] };
  await routeBundleWithRanges(page, counters);
  // The stats panel is what reports the narrowing; pin it the way a returning
  // viewer would have.
  await page.addInitScript(() => window.localStorage.setItem("g2pv-stats-visible", "1"));
  await page.goto("/");
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toBeEnabled({ timeout: 20_000 });
  // A global view fetches whole temporal groups, every tile of them, and says
  // so by naming no tile subset at all.
  const viewport = page.locator("#stat-viewport");
  await expect(viewport).not.toContainText("tiles");
  await scrubTo(page, 30);
  await expect(page.locator("#frame-tooltip")).toContainText("F030");
  const globalLongest = Math.max(...counters.lengths);

  // Zoom deep into one region. Everything fetched from here on is the tiles
  // that region covers.
  const box = (await page.locator("#map").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -400);
  await expect(viewport).toContainText(/\d+ \/ 45 tiles/, { timeout: 10_000 });

  counters.lengths.length = 0;
  await scrubTo(page, 90);
  await expect(page.locator("#frame-tooltip")).toContainText("F090");
  await expect.poll(() => counters.lengths.length).toBeGreaterThan(0);
  // A viewport's worth of tiles is strictly less than a whole group, and the
  // frame still arrives: no error, and no fallback to the whole body.
  expect(Math.max(...counters.lengths)).toBeLessThan(globalLongest);
  expect(counters.full).toBe(0);
  await expect(page.getByRole("alert")).toBeHidden();
});

test("a view change under a pending scrub keeps the timeline on the new frame", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  // Slow enough that the frame scrubbed to is still decoding when the view
  // moves under it.
  await routeBundleWithRanges(page, undefined, 300);
  await page.addInitScript(() => window.localStorage.setItem("g2pv-stats-visible", "1"));
  await page.goto("/");
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toBeEnabled({ timeout: 20_000 });
  // Only a narrowed session re-requests anything on a view change, so zoom in
  // until the view names a tile subset of its own.
  const viewport = page.locator("#stat-viewport");
  const box = (await page.locator("#map").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let step = 0; step < 6; step += 1) await page.mouse.wheel(0, -400);
  await expect(viewport).toContainText(/\d+ \/ 45 tiles/, { timeout: 10_000 });
  const tilesBefore = /\d+ \/ 45 tiles/.exec((await viewport.textContent()) ?? "")![0];

  await scrubTo(page, 90);
  await expect(page.locator("#frame-tooltip")).toContainText("F090");
  // A narrower window covers fewer tiles, so the frame is requested again for
  // the new view — and the frame to request is the one asked for, not the one
  // still on screen while it decodes.
  await page.setViewportSize({ width: 600, height: 720 });
  await expect(viewport).not.toContainText(tilesBefore, { timeout: 10_000 });
  await expect(page.locator("#frame-tooltip")).toContainText("F090");
  await expect(page.getByRole("alert")).toBeHidden();
});

test("a streaming session reads a pinned series with a few range requests", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  const counters: RangeCounters = { ranged: 0, full: 0, lengths: [] };
  await routeBundleWithRanges(page, counters);
  await page.goto("/");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  const before = counters.ranged;
  await page.locator("#map").click({ position: { x: 620, y: 300 } });
  await expect(page.locator("#probe-count")).toHaveText("121 / 121", { timeout: 20_000 });
  // One chunk per temporal group of one tile, never one request per frame.
  expect(counters.ranged - before).toBeLessThan(121);
  expect(counters.full).toBe(0);
  // The meteogram's other rows open their bundles the same way: the prefix
  // and one tile's chunks each, never a whole bundle, and every row fills.
  const rows = page.locator("#probe-rows .probe-row");
  await expect(rows).toHaveCount(3);
  for (const row of ["temperature", "precipitation", "wind"]) {
    await expect(page.locator(`#probe-rows .probe-row[data-row="${row}"]`)).toHaveAttribute("data-state", "complete", {
      timeout: 20_000,
    });
  }
  await expect(page.locator('#probe-rows .probe-row[data-row="temperature"] .probe-row-note')).toHaveText("°C");
  // The wind row reads the speed and the gust, with the unit beside them
  // and the direction too where the label column has room for it (the
  // chart draws it as arrows either way).
  await expect(page.locator('#probe-rows .probe-row[data-row="wind"] .probe-row-value')).toHaveText(
    /^\d+\.\d+ · \d+\.\d+$/,
  );
  await expect(page.locator('#probe-rows .probe-row[data-row="wind"] .probe-row-note')).toHaveText(
    /^m\/s( · \d{3}°)?$/,
  );
  expect(counters.full).toBe(0);
  // A press on the rows scrubs the timeline to the frame under it.
  const chart = page.locator("#probe-rows .probe-rows-chart");
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  await chart.click({ position: { x: box!.width / 2, y: box!.height / 2 } });
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toHaveValue("60");
});

test("stepping the transport while a pinned point's series are on the wire loses none of them", async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "desktop interaction coverage");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  // Every range takes long enough that each row's series is still on its
  // way when the transport moves under it.
  await routeBundleWithRanges(page, undefined, 150);
  await page.goto("/");
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await expect(slider).toBeEnabled({ timeout: 20_000 });
  await page.locator("#map").click({ position: { x: 620, y: 300 } });
  // A series is asked for once per pin, and each step is a new frame-request
  // generation: a reply that a step overtook has to be taken all the same.
  // The steps go on for three seconds, past the rows that open their bundle
  // before they can ask.
  for (let step = 1; step <= 20; step += 1) {
    await slider.evaluate((element: HTMLInputElement, value) => {
      element.value = String(value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, step);
    await page.waitForTimeout(150);
  }
  await expect(page.locator("#probe-count")).toHaveText("121 / 121", { timeout: 30_000 });
  for (const row of ["temperature", "precipitation", "wind"]) {
    await expect(page.locator(`#probe-rows .probe-row[data-row="${row}"]`)).toHaveAttribute("data-state", "complete", {
      timeout: 30_000,
    });
  }
});

test("rapid scrubbing settles on the final slider value", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeManifest(page);
  await routeBundle(page);
  await page.goto("/");
  await waitForReady(page);
  const slider = page.getByRole("slider", { name: "Forecast hour" });
  await slider.evaluate((element: HTMLInputElement) => {
    for (let value = 0; value <= 120; value += 7) {
      element.value = String(value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
    element.value = "97";
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator("#forecast-hour")).toHaveText("F097");
  await expect(slider).toHaveValue("97");
});
