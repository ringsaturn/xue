/*
 * Barb geometry derived from Matplotlib's lib/matplotlib/quiver.py
 * (Barbs._find_tails and Barbs._make_barbs).
 *
 * Copyright (c) 2002-2011 John D. Hunter; All Rights Reserved
 * Copyright (c) 2012- Matplotlib Development Team; All Rights Reserved
 * License: scripts/licenses/matplotlib.txt
 *
 * Changes from Matplotlib: ported to TypeScript and canvas; feathers are
 * drawn as separate strokes instead of one polygon; tails are counted in
 * half feathers; the shaft is lengthened when the tails outgrow it; the
 * feathers stand wider apart (0.18 of the shaft, not 0.125).
 */

/**
 * WMO wind barbs: the geometry and the stroke.
 *
 * A barb stands on the point it reports for, its shaft pointing into the wind
 * — toward where the air comes from — and carries a pennant per 50 kt, a full
 * feather per 10 and a half feather per 5, counted from the far end inward.
 * The feathers lie on one side of the shaft: the northern hemisphere's, the
 * side of the lower pressure — a westerly, its shaft to the left, carries its
 * feathers above it — and `side` -1 mirrors them for the southern hemisphere.
 *
 * Every size is a fraction of the shaft's length, so one `scale` draws the
 * barb at any size: the skew-T's column, the cross-section and the map's
 * icons. The proportions are Matplotlib's, which Cartopy and MetPy draw too,
 * but for the spacing.
 *
 * Speeds reach the geometry in knots, rounded to the five a barb can say
 * (`knots()`); `drawWindBarb` takes the wind in m/s as the rest of the viewer
 * does and rounds it itself. The module only draws: it never reads the DOM
 * and never asks what the theme is.
 */

/** Sizes as fractions of the shaft's length: Matplotlib's defaults but for the
 * spacing. Its 0.125 on a 14 px shaft leaves 1 px feathers less than a pixel
 * apart, a smear on a 1x screen; at 0.2 a 95 kt barb outgrows its half of the
 * skew-T's 34 px wind column. */
const BARB_SIZES = { spacing: 0.18, height: 0.4, width: 0.25, emptybarb: 0.15 } as const;
/** Knots one pennant, one full feather and one half feather stand for. */
const FLAG_KNOTS = 50;
const FULL_KNOTS = 10;
const HALF_KNOTS = 5;
/** The shaft's length in pixels at scale 1: the size the charts draw at. */
const BARB_SHAFT = 14;

/** Knots, rounded to the nearest five, which is the resolution a barb can
 * say. */
export function knots(metresPerSecond: number): number {
  return Math.round((metresPerSecond * 1.9438444924406046) / 5) * 5;
}

export interface BarbTails {
  nFlags: number;
  nBarbs: number;
  halfBarb: boolean;
  empty: boolean;
}

/** What a wind speed of `speed` knots draws: pennants, full feathers, a half
 * feather or the calm circle. Counted in half feathers — an integer — so 15 kt
 * is never read as 10 kt with a half feather lost to rounding. */
export function findBarbTails(speed: number): BarbTails {
  const halves = Number.isFinite(speed) ? Math.max(0, Math.round(speed / HALF_KNOTS)) : 0;
  const perFlag = FLAG_KNOTS / HALF_KNOTS;
  const perFull = FULL_KNOTS / HALF_KNOTS;
  const nFlags = Math.floor(halves / perFlag);
  let rest = halves - nFlags * perFlag;
  const nBarbs = Math.floor(rest / perFull);
  rest -= nBarbs * perFull;
  const halfBarb = rest >= 1;
  return { nFlags, nBarbs, halfBarb, empty: !halfBarb && nFlags === 0 && nBarbs === 0 };
}

export type BarbPoint = readonly [x: number, y: number];

export interface BarbGeometry {
  empty: boolean;
  /** Radius of the calm circle. */
  emptyRadius: number;
  /** The shaft, from the station point (first) to its far end (last). */
  shaft: readonly [BarbPoint, BarbPoint];
  /** Each pennant: two points on the shaft and the point it stands out to. */
  flags: readonly (readonly [BarbPoint, BarbPoint, BarbPoint])[];
  /** Each feather: its base on the shaft and its tip. */
  barbs: readonly (readonly [BarbPoint, BarbPoint])[];
  /** The first full feather starts at the shaft's far end, so it is stroked as
   * one line with the shaft. */
  firstBarbAtEnd: boolean;
}

/**
 * One barb's geometry in its own frame: the station point at `(0, 0)`, the
 * shaft along `+y` toward where the air comes from, `+x` toward the feathers
 * of `side`.
 */
export function buildBarbGeometry(speed: number, length: number, side: 1 | -1 = 1): BarbGeometry {
  const spacing = length * BARB_SIZES.spacing;
  const height = length * BARB_SIZES.height * side;
  const width = length * BARB_SIZES.width;
  const emptyRadius = length * BARB_SIZES.emptybarb;
  const tails = findBarbTails(speed);
  if (tails.empty) {
    return {
      empty: true,
      emptyRadius,
      shaft: [
        [0, 0],
        [0, length],
      ],
      flags: [],
      barbs: [],
      firstBarbAtEnd: false,
    };
  }

  const flags: [BarbPoint, BarbPoint, BarbPoint][] = [];
  const barbs: [BarbPoint, BarbPoint][] = [];
  let offset = length;
  let lowest = 0;
  for (let i = 0; i < tails.nFlags; i += 1) {
    // Pennants stand clear of each other, half a spacing apart.
    if (offset !== length) offset += spacing / 2;
    flags.push([
      [0, offset],
      [height, offset - width / 2],
      [0, offset - width],
    ]);
    lowest = Math.min(lowest, offset - width);
    offset -= width + spacing;
  }
  for (let i = 0; i < tails.nBarbs; i += 1) {
    barbs.push([
      [0, offset],
      [height, offset + width / 2],
    ]);
    lowest = Math.min(lowest, offset);
    offset -= spacing;
  }
  if (tails.halfBarb) {
    // A half feather never sits at the very end of a bare shaft, where it
    // reads as a full one: it is set in by one and a half spacings.
    if (offset === length) offset -= 1.5 * spacing;
    barbs.push([
      [0, offset],
      [height / 2, offset + width / 4],
    ]);
    lowest = Math.min(lowest, offset);
  }

  // A wind too strong for its shaft (a 195 kt jet: three pennants, four
  // feathers and a half) lengthens the shaft at its far end instead of
  // running past the station point: the drawing is lifted by the overflow.
  const lift = -lowest;
  const liftPoint = ([x, y]: BarbPoint): BarbPoint => [x, y + lift];
  return {
    empty: false,
    emptyRadius,
    shaft: [
      [0, 0],
      [0, length + lift],
    ],
    flags: flags.map(([a, b, c]) => [liftPoint(a), liftPoint(b), liftPoint(c)] as const),
    barbs: barbs.map(([a, b]) => [liftPoint(a), liftPoint(b)] as const),
    firstBarbAtEnd: tails.nFlags === 0 && tails.nBarbs > 0,
  };
}

/**
 * Draw one wind barb standing on `(cx, cy)`: `wd` is the meteorological wind
 * direction (degrees from which the air comes), `ws` the wind in m/s, `scale`
 * of the chart's size (the shaft is 14 px at 1) and `side` the hemisphere's
 * feather side. The line caps are the caller's: the cross-section's halo needs
 * round ones to reach past the ends of the ink.
 */
export function drawWindBarb(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  cx: number,
  cy: number,
  wd: number,
  ws: number,
  scale = 1,
  side: 1 | -1 = 1,
): void {
  if (!Number.isFinite(wd) || !Number.isFinite(ws)) return;
  const geometry = buildBarbGeometry(knots(ws), BARB_SHAFT * scale, side);
  if (geometry.empty) {
    context.beginPath();
    context.arc(cx, cy, geometry.emptyRadius, 0, Math.PI * 2);
    context.stroke();
    return;
  }

  const angle = (wd * Math.PI) / 180;
  // The direction the air comes from, on a canvas whose y axis points down,
  // and the quarter turn from it the feathers lie on.
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const px = -dy;
  const py = dx;
  const atX = (lx: number, ly: number): number => cx + px * lx + dx * ly;
  const atY = (lx: number, ly: number): number => cy + py * lx + dy * ly;

  const lineJoin = context.lineJoin;
  const miterLimit = context.miterLimit;
  try {
    context.lineJoin = "miter";
    context.miterLimit = 3;
    context.beginPath();
    const [foot, end] = geometry.shaft;
    context.moveTo(atX(foot[0], foot[1]), atY(foot[0], foot[1]));
    context.lineTo(atX(end[0], end[1]), atY(end[0], end[1]));
    let first = 0;
    if (geometry.firstBarbAtEnd && geometry.barbs.length > 0) {
      const tip = geometry.barbs[0]![1];
      context.lineTo(atX(tip[0], tip[1]), atY(tip[0], tip[1]));
      first = 1;
    }
    for (let i = first; i < geometry.barbs.length; i += 1) {
      const [base, tip] = geometry.barbs[i]!;
      context.moveTo(atX(base[0], base[1]), atY(base[0], base[1]));
      context.lineTo(atX(tip[0], tip[1]), atY(tip[0], tip[1]));
    }
    context.stroke();

    if (geometry.flags.length > 0) {
      context.lineJoin = "round";
      context.beginPath();
      for (const [a, b, c] of geometry.flags) {
        context.moveTo(atX(a[0], a[1]), atY(a[0], a[1]));
        context.lineTo(atX(b[0], b[1]), atY(b[0], b[1]));
        context.lineTo(atX(c[0], c[1]), atY(c[0], c[1]));
        context.closePath();
      }
      context.fill();
      context.stroke();
    }
  } finally {
    context.lineJoin = lineJoin;
    context.miterLimit = miterLimit;
  }
}
