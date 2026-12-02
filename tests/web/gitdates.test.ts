/** The sitemap's dates from git: a day from the history, or none where the
 * history cannot say. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { gitRevisedDay, laterDay } from "../../web/tooling/gitdates";

describe("the day a page's files last changed", () => {
  it("is null outside a repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "xue-gitdates-"));
    try {
      expect(gitRevisedDay(dir)(["web/index.html"])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is a UTC day, or null for a path with no history", () => {
    // CI's checkout may be shallow, where every answer is null.
    const revised = gitRevisedDay();
    const day = revised(["web/index.html"]);
    if (day !== null) expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(revised(["no/such/file"])).toBeNull();
    expect(revised([])).toBeNull();
  });

  it("takes the later of two days", () => {
    expect(laterDay("2026-11-01", "2026-11-02")).toBe("2026-11-02");
    expect(laterDay(null, "2026-11-02")).toBe("2026-11-02");
    expect(laterDay("2026-11-01", null)).toBe("2026-11-01");
    expect(laterDay(null, null)).toBeNull();
  });
});
