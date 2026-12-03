import { existsSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

import { routeStores } from "./artifacts";
import { fixtureJson, fixturePath, stubBasemap } from "./fixtures";

/**
 * The STAC route end to end: the viewer opens the live run from its
 * source's Item (`gfs/item.json`) and the showcase list from
 * `showcase/items.json`, without the pointer, the manifest or
 * `showcase.json`, each of which answers 404 here and is counted. The other
 * specs route the pointer and leave the Items unrouted, which is the
 * fallback.
 */

test.beforeEach(({ page }) => stubBasemap(page));

const FIXTURE_ROOT = fixturePath("");
const LIVE_ITEM = fixtureJson("gfs/item.json");
const SHOWCASE_ITEMS = fixtureJson("showcase/items.json");

/** Answers 404 and counts the requests a route matching `pattern` gets. */
async function refuse(page: Page, pattern: string): Promise<{ count: number }> {
  const counter = { count: 0 };
  await page.route(pattern, (route) => {
    counter.count += 1;
    return route.fulfill({ status: 404, body: "missing" });
  });
  return counter;
}

/** Serves a run's posters, stores and containers off the flat fixture. */
async function routeRunArtifacts(page: Page, prefix: string, root: string): Promise<void> {
  await routeStores(page, `${prefix}/*.zarr/**`, root);
  for (const pattern of [`${prefix}/*.poster.bin?*`, `${prefix}/*.xue?*`]) {
    await page.route(pattern, (route) => {
      const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      const path = `${root}${name}`;
      if (!existsSync(path)) return route.fulfill({ status: 404, body: "missing" });
      return route.fulfill({ status: 200, contentType: "application/octet-stream", body: readFileSync(path) });
    });
  }
}

test("the viewer opens the live run from its item alone", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const pointer = await refuse(page, "**/data/latest.json*");
  const manifest = await refuse(page, "**/data/gfs.*/manifest.json*");
  await page.route("**/data/gfs/item.json*", (route) => route.fulfill({ json: LIVE_ITEM }));
  await routeRunArtifacts(page, "**/data/gfs.*", FIXTURE_ROOT);
  await page.goto("/");
  await expect(page.locator("body")).toHaveAttribute("data-variable", "prate");
  await expect(page.locator("#preload-format")).toHaveText("Zarr");
  await expect(page.getByRole("slider", { name: "Forecast hour" })).toBeEnabled({ timeout: 20_000 });
  expect(pointer.count).toBe(0);
  expect(manifest.count).toBe(0);
});

test("the showcase list reads showcase/items.json", async ({ page }) => {
  const catalog = await refuse(page, "**/data/showcase.json*");
  await page.route("**/data/showcase/items.json*", (route) => route.fulfill({ json: SHOWCASE_ITEMS }));
  await routeRunArtifacts(page, "**/data/showcase/*", fixturePath("showcase/demo-typhoon/"));
  await page.goto("/showcase.html");
  const card = page.locator(".showcase-card").first();
  await expect(card.getByRole("heading", { name: "Demo typhoon case" })).toBeVisible();
  await expect(card.locator("a")).toHaveAttribute("href", "/showcase/demo-typhoon");
  await expect(page.locator("#showcase-status")).toBeHidden();
  expect(catalog.count).toBe(0);
});
