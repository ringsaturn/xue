/** What a case is, in label and value pairs: the case's own panel, the list's
 * cards and the build's copies of both (`web/tooling/sitepages.ts`) state it
 * from here. */

import { isObservationModel } from "../../data/manifest";
import { formatYears, yearlySpan } from "../../products/climate/case";
import { formatBytes, formatUtcHour } from "../../ui/format";
import type { MessageKey } from "../../ui/i18n/i18n";
import type { ShowcaseCase } from "./showcase-catalog";

type Say = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Where the axis starts and how long it runs. Observations have no run
 * cycle and no lead time: the run line is where the series starts, and the
 * range is how long it lasts. A case whose frames are years states the years
 * it spans: its run time and hours are the nominal axis the years are stored
 * on. */
export function caseAxisFacts(row: ShowcaseCase, say: Say): [string, string][] {
  const years = yearlySpan(row);
  if (years) return [[say("showcaseSpanLabel"), formatYears(years)]];
  const observations = isObservationModel(row.modelId);
  return [
    [say(observations ? "showcaseSeriesLabel" : "showcaseRunLabel"), formatUtcHour(row.runTime)],
    [
      say(observations ? "showcaseSpanLabel" : "showcaseRangeLabel"),
      say("showcaseHours", { count: row.forecastHours }),
    ],
  ];
}

export function caseDataFacts(row: ShowcaseCase, say: Say): [string, string][] {
  return [
    [say("showcaseGridLabel"), `${row.grid.width}×${row.grid.height}`],
    [say("showcaseSizeLabel"), formatBytes(row.byteLength)],
  ];
}

/** The panel's line under the region. */
export function caseFactLine(row: ShowcaseCase, say: Say): string {
  return [...caseAxisFacts(row, say), ...caseDataFacts(row, say)]
    .map(([label, value]) => `${label} ${value}`)
    .join(" · ");
}

/** The one date a card carries: the day of the event (UTC), else the day the
 * data starts; the years of a yearly case. */
export function caseDate(row: ShowcaseCase): string {
  const years = yearlySpan(row);
  return years ? formatYears(years) : formatUtcHour(row.eventTime ?? row.runTime).slice(0, 10);
}
