import { expect, test } from "@playwright/test";

import { stubBasemap } from "./fixtures";

test.beforeEach(({ page }) => stubBasemap(page));

test("the warming page shows the record while its case is not published", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  // The catalog as a shell deployed ahead of the data finds it: neither of
  // its two documents answers, so the case is not listed.
  for (const pattern of ["**/data/showcase.json*", "**/data/showcase/items.json*"])
    await page.route(pattern, (route) => route.fulfill({ status: 404, body: "missing" }));
  await page.goto("/warming.html");
  await expect(page.getByRole("heading", { level: 1, name: "Global warming" })).toBeVisible();
  // The record ships with the page, so the year track, the charts and the
  // list of warmest years need no data.
  await expect(page.locator("#warming-year")).toHaveText("2024");
  await expect(page.locator("#warming-stripes > i")).toHaveCount(47);
  await expect(page.locator("#warming-series svg")).toBeVisible();
  await expect(page.locator("#warming-bands svg")).toBeVisible();
  await expect(page.locator("#warming-warmest button")).toHaveCount(5);
  // The map says in one line that it has nothing to draw; the view that
  // needs every frame stays off, and no link leads to a case that is absent.
  await expect(page.locator("#warming-map-status")).toHaveText("The map data could not be loaded.");
  await expect(page.locator('#warming-view [data-view="trend"]')).toBeDisabled();
  await expect(page.locator("#warming-case-link")).toBeHidden();
  // The year track still moves the readout.
  await page.locator("#warming-slider").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#warming-year")).toHaveText("2023");
});
