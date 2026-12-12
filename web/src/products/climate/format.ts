/**
 * The warming page's figures as text: plain numbers in the reader's
 * language, and differences of temperature with the sign written out.
 *
 * An anomaly and a trend are differences, so they convert by the unit's
 * scale alone (`convertTemperatureDelta`), never by its zero. The locale and
 * the units are live bindings, read at each call.
 */

import { intlLocale, t } from "../../ui/i18n/i18n";
import { convertTemperatureDelta, UNIT_LABELS, units } from "../../ui/units";

const MINUS = "−";

/** A number with a fixed count of decimals. */
export function plainNumber(value: number, digits: number): string {
  return new Intl.NumberFormat(intlLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(
    value,
  );
}

/** A number with its sign written out: a plus, or the minus sign (U+2212).
 * A value that rounds to zero takes the plus. */
export function signedNumber(value: number, digits: number): string {
  const zero = Math.abs(value) < 0.5 / 10 ** digits;
  return `${value < 0 && !zero ? MINUS : "+"}${plainNumber(Math.abs(value), digits)}`;
}

/** The reader's temperature unit, as its label. */
export function temperatureUnit(): string {
  return UNIT_LABELS.temperature[units.temperature];
}

/** A difference in kelvin as text in the reader's unit: `+0.52 °C`. */
export function formatDifference(kelvin: number, digits: number): string {
  return `${signedNumber(convertTemperatureDelta(kelvin), digits)} ${temperatureUnit()}`;
}

/** The unit a trend is in, where the figure stands apart from it (a
 * column's head, a legend's caption): `°C / decade`. */
export function perDecadeUnit(): string {
  return t("warmingPerDecadeUnit", { unit: temperatureUnit() });
}

/** A trend in kelvin per decade, in words: `+0.19 °C per decade`. */
export function formatPerDecade(kelvin: number): string {
  return t("warmingPerDecade", { value: formatDifference(kelvin, 2) });
}
