/**
 * The light ground's paper and ink, for a color that has to leave CSS.
 *
 * `base.css` is the one place the two are written (`--paper-rgb`,
 * `--ink-rgb`), and every light token there derives from them. A canvas, a
 * MapLibre paint property and an exported frame cannot take a `var()`, so
 * they read the pair here, at the point of use, and never spell a tone of
 * their own. The build writes the static pages' own sheet from the same
 * readers (`tooling/stormpages.ts`), with the quiet ink and the sheet the
 * pages also need.
 *
 * The pair does not follow the theme. It is what a light ground is inked
 * with, the dark theme leaves it alone, and the callers already branch on
 * the ground they draw over (`darkGround`).
 */

type Rgb = readonly [number, number, number];

/** What a context without computed styles gets: a unit test, a stylesheet
 * not applied yet, the build that writes the static pages.
 * tests/web/tokens.test.ts holds it to base.css. */
export const FALLBACK: { paper: Rgb; ink: Rgb; sheet: Rgb; muted: string } = {
  paper: [242, 245, 248],
  ink: [16, 26, 36],
  sheet: [251, 252, 253],
  muted: "#5c6873",
};

function read(name: "--paper-rgb" | "--ink-rgb" | "--sheet-rgb", fallback: Rgb): Rgb {
  if (typeof document === "undefined") return fallback;
  const parts = getComputedStyle(document.documentElement).getPropertyValue(name).split(",").map(Number);
  const [r, g, b] = parts;
  if (parts.length !== 3 || r === undefined || g === undefined || b === undefined) return fallback;
  return parts.every(Number.isFinite) ? [r, g, b] : fallback;
}

function css([r, g, b]: Rgb, alpha: number): string {
  return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** The paper: a halo or a casing that sets a mark off from the field. */
export function lightPaper(alpha = 1): string {
  return css(read("--paper-rgb", FALLBACK.paper), alpha);
}

/** The ink: a line, a label, a coast. */
export function lightInk(alpha = 1): string {
  return css(read("--ink-rgb", FALLBACK.ink), alpha);
}

/** The sheet: a card or a panel laid over the paper. */
export function lightSheet(alpha = 1): string {
  return css(read("--sheet-rgb", FALLBACK.sheet), alpha);
}

/** The quiet ink: a caption, a unit, a second line. */
export function lightMuted(): string {
  if (typeof document === "undefined") return FALLBACK.muted;
  return getComputedStyle(document.documentElement).getPropertyValue("--ink-muted").trim() || FALLBACK.muted;
}

/** An opaque tone between the two as `#rrggbb`, 0 the ink and 1 the paper:
 * a softer label, the stock a chart is drawn on. */
export function lightTone(towardPaper: number): string {
  const from = read("--ink-rgb", FALLBACK.ink);
  const to = read("--paper-rgb", FALLBACK.paper);
  const t = Math.min(1, Math.max(0, towardPaper));
  const channel = (index: 0 | 1 | 2): string =>
    Math.round(from[index] + (to[index] - from[index]) * t)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}
