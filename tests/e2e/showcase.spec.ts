import { expect, type Page, test } from "@playwright/test";

import { CLIMATE_CASE_ID } from "../../web/src/products/climate/case";
import { routeStores } from "./artifacts";
import { fixtureBytes, fixtureJson, fixturePath, stubBasemap } from "./fixtures";

test.beforeEach(({ page }) => stubBasemap(page));

const CATALOG_FIXTURE = fixtureJson("showcase.json");
const CASE_MANIFEST_FIXTURE = fixtureJson("showcase/demo-typhoon/manifest.json");
/** The case ships two of the four bundles, so the viewer has something to
 * hide and the case's own default layer differs from the app's. */
const CASE_ARTIFACTS: Record<string, Buffer> = Object.fromEntries(
  ["tmp2m.xue", "prate.xue", "tmp2m.poster.bin", "prate.poster.bin"].map((name) => [
    name,
    fixtureBytes(`showcase/demo-typhoon/${name}`),
  ]),
);

function artifact(url: string): Buffer | undefined {
  return CASE_ARTIFACTS[new URL(url).pathname.split("/").pop() ?? ""];
}

/** The showcase's own two layers: the mutable catalog and the immutable
 * per-case manifest and artifacts it names. */
async function routeShowcase(page: Page, catalog: unknown = CATALOG_FIXTURE): Promise<void> {
  await page.route("**/data/showcase.json*", (route) => route.fulfill({ json: catalog as object }));
  await page.route("**/data/showcase/*/manifest.json*", (route) => route.fulfill({ json: CASE_MANIFEST_FIXTURE }));
  await routeStores(page, "**/data/showcase/*/*.zarr/**", fixturePath("showcase/demo-typhoon/"));
  for (const pattern of ["**/data/showcase/*/*.poster.bin*", "**/data/showcase/*/*.xue*"]) {
    await page.route(pattern, (route) => {
      const body = artifact(route.request().url());
      if (!body) return route.fulfill({ status: 404, body: "missing" });
      return route.fulfill({ status: 200, contentType: "application/octet-stream", body });
    });
  }
}

test("the showcase list renders a card per case and links into the viewer", async ({ page }) => {
  await routeShowcase(page);
  await page.goto("/showcase.html");
  const card = page.locator(".showcase-card").first();
  await expect(card).toBeVisible();
  await expect(card.getByRole("heading", { name: "Demo typhoon case" })).toBeVisible();
  // The event's day; the run and the grid are on the case's own panel.
  await expect(card.locator("time")).toHaveText("2024-09-06");
  await expect(card).toContainText("110°E");
  await expect(card).not.toContainText("40×30");
  await expect(card.locator("a")).toHaveAttribute("href", "/showcase/demo-typhoon");
  // The card's thumbnail is the case's own first frame, decoded from the
  // poster with no WASM and no worker.
  await expect(card.locator("canvas.is-painted")).toBeVisible();
  await expect(page.locator("#showcase-status")).toBeHidden();
  // A case opened on this device is marked on its card.
  await expect(card.locator(".showcase-seen")).toBeHidden();
  await page.evaluate(() => localStorage.setItem("xue-seen-cases", '["demo-typhoon"]'));
  await page.reload();
  await expect(card.locator(".showcase-seen")).toHaveText("✓ Viewed");
  await expect(card.locator(".showcase-seen")).toBeVisible();
});

test("a case's own picture is its card's, and one that does not load leaves the first frame", async ({ page }) => {
  const thumbnail = "thumbnail.0badf00d.webp";
  const [row] = CATALOG_FIXTURE.cases;
  await routeShowcase(page, { ...CATALOG_FIXTURE, cases: [{ ...row, thumbnail }] });
  let asked = 0;
  await page.route(`**/data/showcase/demo-typhoon/${thumbnail}`, (route) => {
    asked += 1;
    return route.fulfill({ status: 404, body: "missing" });
  });
  await page.goto("/showcase.html");
  await expect(page.locator(".showcase-card canvas.is-painted").first()).toBeVisible();
  expect(asked).toBe(1);
});

test("the climate record has the pinned card that opens its own page, and no case card", async ({ page }) => {
  const record = {
    ...CATALOG_FIXTURE.cases[0],
    id: CLIMATE_CASE_ID,
    manifestPath: `showcase/${CLIMATE_CASE_ID}/manifest.json`,
  };
  await routeShowcase(page, { ...CATALOG_FIXTURE, cases: [...CATALOG_FIXTURE.cases, record] });
  await page.goto("/showcase.html");
  const pinned = page.locator('.showcase-card.is-pinned:has(a[href="/warming"])');
  await expect(pinned).toHaveCount(1);
  await expect(pinned.getByRole("heading", { name: "Global warming" })).toBeVisible();
  // The card is named by the page it opens, and carries a second link to
  // the record as a case of the viewer.
  await expect(pinned.locator('a[href="/warming"]')).toHaveAttribute("aria-label", "Global warming");
  const viewer = pinned.locator(`a.showcase-card-link[href="/showcase/${CLIMATE_CASE_ID}"]`);
  await expect(viewer).toHaveCount(1);
  await expect(viewer).toContainText("In the viewer");
  // The other cases keep their cards, and the record has none of theirs:
  // its one link to the viewer is the pinned card's.
  await expect(page.locator('.showcase-card a[href="/showcase/demo-typhoon"]')).toHaveCount(1);
  await expect(page.locator(`.showcase-card a[href="/showcase/${CLIMATE_CASE_ID}"]`)).toHaveCount(1);
  await expect(page.locator("#showcase-status")).toBeHidden();
});

test("a catalog without the climate record pins no card for it", async ({ page }) => {
  await routeShowcase(page);
  await page.goto("/showcase.html");
  await expect(page.locator('.showcase-card a[href="/showcase/demo-typhoon"]')).toHaveCount(1);
  await expect(page.locator('.showcase-card a[href="/warming"]')).toHaveCount(0);
});

test("an empty catalog says so instead of rendering nothing", async ({ page }) => {
  await routeShowcase(page, { schemaVersion: 1, generatedAt: "2026-08-30T00:00:00Z", cases: [] });
  await page.goto("/showcase.html");
  await expect(page.locator("#showcase-status")).toHaveText("No cases published yet");
  await expect(page.locator(".showcase-card")).toHaveCount(0);
});

test("a broken catalog reports the failure", async ({ page }) => {
  await page.route("**/data/showcase.json*", (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/showcase.html");
  await expect(page.locator("#showcase-status")).toContainText("404");
});

test("/showcase/<id> plays the case back in the ordinary viewer", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeShowcase(page);
  await page.goto("/showcase/demo-typhoon");
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered", { timeout: 20_000 });
  // A case replays its event: the timeline reads by valid time.
  const slider = page.getByRole("slider", { name: "Valid time" });
  await expect(slider).toBeEnabled({ timeout: 20_000 });

  // The banner names the event and offers the way back to the list.
  await expect(page.locator("#case-title")).toHaveText("Demo typhoon case");
  await expect(page.locator("#case-region")).toContainText("110°E");
  await expect(page.locator("#case-facts")).toContainText("2024-09-03 00Z");
  await expect(page.locator("#case-facts")).toContainText("24 h");
  await expect(page.locator("#case-facts")).toContainText("40×30");
  expect(await page.evaluate(() => localStorage.getItem("xue-seen-cases"))).toBe('["demo-typhoon"]');
  await expect(page.getByRole("link", { name: "← All cases" })).toHaveAttribute("href", "/showcase");

  // A case is one fixed dataset and run: the title stops being the model
  // switch, and the run stamp shows the historical cycle rather than a live one.
  await expect(page.locator(".model-switch")).toBeHidden();
  await page.locator("#model-trigger").click();
  await expect(page.locator(".model-switch")).toBeHidden();
  await expect(page.locator("body")).toHaveClass(/is-showcase/);
  await expect(page.locator("#run-time")).toContainText("09/03");
  // Only the case's own variables are offered, and it opens on the layer its
  // event is about rather than on the app's usual default.
  await expect(page.getByRole("button", { name: "TEMP 2M" })).toBeVisible();
  await expect(page.getByRole("button", { name: "PRECIP RATE" })).toBeVisible();
  await expect(page.getByRole("button", { name: "WIND 10M" })).toBeHidden();
  await expect(page.getByRole("button", { name: "SOLAR FLUX" })).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-variable", "tmp2m");
  // 25 hourly frames, f000 through f024.
  await expect(slider).toHaveAttribute("max", "24");
  await expect(page.locator("#lead-label")).toHaveText("Valid time");
  await expect(slider).toHaveAttribute("aria-valuetext", /F000$/);
});

test("the case's summary folds, and a phone opens with it folded", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeShowcase(page);
  await page.goto("/showcase/demo-typhoon");
  await expect(page.getByRole("slider", { name: "Valid time" })).toBeEnabled({ timeout: 20_000 });
  const phone = (page.viewportSize()?.width ?? 0) <= 720;
  const toggle = page.getByRole("button", { name: "Case summary" });
  const summary = page.locator("#case-summary");
  const legend = page.locator("#legend");
  await expect(toggle).toHaveAttribute("aria-expanded", String(!phone));
  if (!phone) await toggle.click();
  await expect(summary).toBeHidden();
  await expect(legend).toBeVisible();
  // Folded, the legend starts below the banner on a phone.
  if (phone) {
    const banner = (await page.locator("#case-banner").boundingBox())!;
    expect((await legend.boundingBox())!.y).toBeGreaterThanOrEqual(banner.y + banner.height);
  }

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(summary).toBeVisible();
  // A phone's open card takes the legend's place; a wide window has room for both.
  if (phone) await expect(legend).toBeHidden();
  else await expect(legend).toBeVisible();

  // The choice outlives the page.
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(summary).toBeVisible();
});

test("a short case axis opens at a slower frame rate", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeShowcase(page);
  await page.goto("/showcase/demo-typhoon");
  await expect(page.getByRole("slider", { name: "Valid time" })).toBeEnabled({ timeout: 20_000 });
  // 25 frames flash past in two seconds at 12 fps, so the case opens a rung
  // down — a four-second loop.
  await expect(page.getByRole("button", { name: "Playback speed" })).toHaveText("6 FPS");
});

test("an explicit ?type= overrides the case's own default layer", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await routeShowcase(page);
  await page.goto("/showcase/demo-typhoon?type=precip");
  await expect(page.locator("#preload-state")).toHaveText("Bundle fully buffered", { timeout: 20_000 });
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  // Switching layers keeps the case in the address bar and drops the model.
  await page.getByRole("button", { name: "TEMP 2M" }).click();
  await expect(page).toHaveURL(/\/showcase\/demo-typhoon\?/);
  await expect(page).not.toHaveURL(/case=/);
  await expect(page).toHaveURL(/type=temp/);
  await expect(page).not.toHaveURL(/model=/);
});

test("an unknown case id fails recoverably", async ({ page }) => {
  await routeShowcase(page);
  await page.goto("/showcase/not-a-case");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("not-a-case");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("the live viewer links to the showcase and never reads the catalog", async ({ page }) => {
  let catalogRequests = 0;
  await page.route("**/data/showcase.json*", (route) => {
    catalogRequests += 1;
    return route.fulfill({ json: CATALOG_FIXTURE });
  });
  await page.route("**/data/latest.json*", (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("link", { name: "CASES" })).toHaveAttribute("href", "/showcase");
  expect(catalogRequests).toBe(0);
});
