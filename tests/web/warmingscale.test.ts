/** The warming page's colours (`products/climate/scale.ts`): the shell's
 * own palette for the anomaly, read by value, and the places its legend is
 * ticked at. */

import { describe, expect, it } from "vitest";

import { chartRow, TEMPERATURE_ANOMALY_CHART_MAX } from "../../web/src/data/charts";
import { identityForBundleId } from "../../web/src/data/identity";
import { ANOMALY_BUNDLE } from "../../web/src/products/climate/case";
import {
  type AnomalyScale,
  anomalyColour,
  codeColour,
  rampGradient,
  registeredScale,
  stripeColours,
} from "../../web/src/products/climate/scale";
import { valueCode, YEAR_COUNT } from "../../web/src/products/climate/warming";

function scale(): AnomalyScale {
  const registered = registeredScale();
  if (registered === null) throw new Error("the registry has no anomaly variable");
  return registered;
}

describe("the anomaly's scale", () => {
  it("spans the chart table's range for the field", () => {
    expect(scale().rampSpan).toBe(TEMPERATURE_ANOMALY_CHART_MAX);
  });

  it("ticks its legend where the viewer's legend for the field is ticked", () => {
    const identity = identityForBundleId(ANOMALY_BUNDLE);
    const ticks = identity === null ? null : (chartRow(identity.family)?.ticks(identity.level) ?? null);
    expect(ticks).not.toBeNull();
    const { rampSpan, tickShares } = scale();
    expect(tickShares.map((share) => Number((share * rampSpan).toFixed(6)))).toEqual(
      (ticks ?? []).map(Number).sort((a, b) => a - b),
    );
    // Lowest first, from one end of the ramp to the other.
    expect(tickShares[0]).toBe(-1);
    expect(tickShares[tickShares.length - 1]).toBe(1);
    expect([...tickShares].sort((a, b) => a - b)).toEqual(tickShares);
  });

  it("colours a value by the palette's entry for its code, and holds it to the ramp's ends", () => {
    const codes = scale();
    expect(anomalyColour(codes, 0)).toBe(codeColour(codes, valueCode(codes.codebook, 0)));
    expect(anomalyColour(codes, 99)).toBe(anomalyColour(codes, codes.rampSpan));
    expect(anomalyColour(codes, -99)).toBe(anomalyColour(codes, -codes.rampSpan));
    expect(anomalyColour(codes, codes.rampSpan)).not.toBe(anomalyColour(codes, -codes.rampSpan));
  });

  it("writes the ramp as a gradient from its cold end to its warm one", () => {
    const codes = scale();
    const gradient = rampGradient(codes, 4);
    expect(gradient.startsWith(`linear-gradient(to right, ${anomalyColour(codes, -codes.rampSpan)} 0.0%`)).toBe(true);
    expect(gradient.endsWith(`${anomalyColour(codes, codes.rampSpan)} 100.0%)`)).toBe(true);
    expect(gradient.match(/%/g)).toHaveLength(5);
  });

  it("colours a stripe a year, differently against each baseline", () => {
    const codes = scale();
    const record = stripeColours(codes, "record");
    expect(record).toHaveLength(YEAR_COUNT);
    expect(stripeColours(codes, "normal")).not.toEqual(record);
  });
});
