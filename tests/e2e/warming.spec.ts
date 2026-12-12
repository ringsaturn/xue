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
  // The record ships with the page, so the year track, the facts, the
  // charts and the list of warmest years need no data.
  await expect(page.locator("#warming-year")).toHaveText("2024");
  await expect(page.locator("#warming-facts-year")).toHaveText("2024");
  await expect(page.locator("#warming-stripes > i")).toHaveCount(47);
  await expect(page.locator("#warming-series svg")).toBeVisible();
  await expect(page.locator("#warming-bands svg")).toBeVisible();
  await expect(page.locator("#warming-warmest button")).toHaveCount(5);
  // The map says in one line that it has nothing to draw and offers to try
  // again; what acts on the map alone goes with the data, and no link leads
  // to a case that is absent.
  await expect(page.locator("#warming-map-status")).toHaveText("The map data could not be loaded.");
  await expect(page.locator("#warming-retry")).toBeVisible();
  await expect(page.locator("#warming-view")).toBeHidden();
  await expect(page.locator("#warming-presets")).toBeHidden();
  await expect(page.locator("#warming-legend")).toBeHidden();
  await expect(page.locator("#warming-case-link")).toBeHidden();
  // The year track still moves the year, and the panel follows it.
  await page.locator("#warming-slider").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#warming-year")).toHaveText("2023");
  await expect(page.locator("#warming-facts-year")).toHaveText("2023");
  // A warmest year is a second way to the year, and marks itself.
  const warmest = page.locator("#warming-warmest button", { hasText: "2024" });
  await warmest.click();
  await expect(page.locator("#warming-year")).toHaveText("2024");
  await expect(warmest).toHaveAttribute("aria-pressed", "true");
  // Asking again finds the same catalog, and says the same.
  await page.locator("#warming-retry").click();
  await expect(page.locator("#warming-map-status")).toHaveText("The map data could not be loaded.");
  await expect(page.locator("#warming-retry")).toBeVisible();
});
