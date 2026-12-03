// The chart knowledge of every family and every registered id, held to the
// committed record: what a field is drawn and labelled with does not move
// unless the fixture moves with it (`chartknowledge.ts`).
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { setLocale } from "../../web/src/ui/i18n/i18n";
import { chartKnowledge, formatRecord } from "./chartknowledge";

const FIXTURE = resolve(import.meta.dirname, "fixtures/chartknowledge.json");

describe("chart knowledge", () => {
  it("answers what the committed record says for every family and id", async () => {
    await setLocale("en");
    const actual = chartKnowledge();
    if (process.env.UPDATE_CHART_FIXTURE) writeFileSync(FIXTURE, `${formatRecord(actual)}\n`);
    const expected: unknown = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(actual).toEqual(expected);
  });
});
