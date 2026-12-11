/** A chart drawn at the width it is shown at. An SVG scaled to its container
 * scales its text and strokes too, so a chart made for a phone turns coarse
 * on a desktop and the other way round is too small to read. */

/** The left gutter of every chart on the page, where its value labels
 * stand, and the margin at its right end: one pair, so that the plots line
 * up under each other. */
export const PLOT_LEFT = 34;
export const PLOT_RIGHT_MARGIN = 6;

/** The width a chart is drawn at where none can be measured: the static
 * page's, a phone's column. */
export const DEFAULT_WIDTH = 354;

/** Fill `host` with what `draw` returns for its width, and again whenever
 * the width changes. */
export function drawFitted(host: HTMLElement, draw: (width: number) => string): void {
  let drawn = 0;
  const run = () => {
    const width = Math.round(host.clientWidth);
    if (width === 0 || width === drawn) return;
    drawn = width;
    host.innerHTML = draw(width);
  };
  run();
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(run).observe(host);
}
