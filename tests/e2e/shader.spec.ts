/**
 * Pixel-level tests for the forecast layer's fragment shader.
 *
 * The shader decides, per pixel, whether there is data to paint. Getting that
 * wrong by one texel shows up as a hairline gap down the map — the kind of
 * thing every application-level test walks straight past and a viewer spots
 * immediately. So this compiles the real shader in a real WebGL2 context,
 * draws one strip of the world, and reads the pixels back.
 *
 * The grid here is a coarse 8 x 4 stand-in for a production one: what matters
 * is that its columns cover the full 360 degrees, which is what puts the last
 * half-cell before the antimeridian past u = 1.
 */

import { expect, test } from "@playwright/test";
import { gridForm, gridMapFor, gridTable, type LambertGrid, parseGrid } from "../../web/src/data/gridmap";
import {
  FRAGMENT_SHADER,
  gaussianWeights,
  MAX_SMOOTHING_RADIUS,
  SMOOTH_FRAGMENT_SHADER,
  SMOOTH_VERTEX_SHADER,
  VERTEX_SHADER,
} from "../../web/src/render/layer";

const GRID_WIDTH = 8;
const GRID_HEIGHT = 4;

/** Magnitude-mode uniforms, in the same terms the layer's VectorField uses,
 * plus the (u, v) code pair each column carries. */
interface VectorOptions {
  offset: [number, number];
  scale: [number, number];
  max: number;
  cells: [number, number][];
}

/** Composite-mode uniforms, in the same terms the layer's CompositeField
 * uses, plus the (r, g, b) code triple each column carries. */
interface CompositeOptions {
  offset: [number, number, number];
  scale: [number, number, number];
  cells: [number, number, number][];
}

/** Contour uniforms, in the same terms the layer's ContourStyle uses. */
interface ContourOptions {
  offset: number;
  scale: number;
  interval: number;
  emphasisInterval?: number;
  values?: number[];
  lineWidth?: number;
  emphasisWidth?: number;
  fillAlpha?: number;
}

interface StripOptions {
  wrap: boolean;
  cover: [number, number, number, number];
  /** Longitude of the first column, and degrees per column. Defaults to a
   * global grid: -180 and a full turn spread over its columns. */
  firstLongitude?: number;
  longitudeStep?: number;
  /** The code of each column, repeated down every row. Defaults to a flat
   * plane of mid codes. */
  columnCodes?: number[];
  /** Contour drawing; omitted leaves every contour uniform at zero, which is
   * how a filled field renders. */
  contour?: ContourOptions;
  /** Two-channel wind plane; omitted leaves u_vector at zero, which is how
   * every scalar field renders. Turns the palette into a ramp whose red
   * channel reports the index the shader looked up. */
  vector?: VectorOptions;
  /** Three-gun composite plane; omitted leaves u_composite at zero. The
   * pixel is then the guns themselves, so the read-back is the colour. */
  composite?: CompositeOptions;
  /** Latitude of the first row and degrees per row. Defaults to rows from
   * pole to pole. */
  firstLatitude?: number;
  latitudeStep?: number;
  /** The polar gap's uniforms; omitted leaves both ends off. */
  poles?: PoleOptions;
  /** The canvas row read back, counted from its bottom, which is the north
   * edge of the Mercator square. Defaults to the middle. */
  row?: number;
  /** Make a scalar palette report itself as the vector one does: red is the
   * index the shader looked up. */
  ramp?: boolean;
  /** The Mercator y the quad spans, north to south; defaults to [0, 1].
   * Past [0, 1] the fragments are in a polar cap. */
  quadY?: [number, number];
  /** A terrain shadows mask (`setFieldShadow`); omitted leaves the shadows
   * off. */
  shadow?: ShadowOptions;
}

/** The terrain shadows' uniforms: a sunlit mask, row-major and north row
 * first, over a Mercator rectangle (x0, y0, x1, y1). */
interface ShadowOptions {
  width: number;
  height: number;
  lit: number[];
  rect: [number, number, number, number];
  strength: number;
}

/** The polar gap's uniforms, in the layer's terms (`bindPoles`). */
interface PoleOptions {
  on: [number, number];
  v: [number, number];
  code?: [number, number, number, number];
  windA?: [number, number, number, number];
}

/** RGBA of every pixel across one horizontal strip of a world copy. */
async function renderStripPixels(page: import("@playwright/test").Page, options: StripOptions): Promise<number[][]> {
  return page.evaluate(
    ({
      vertexSource,
      fragmentSource,
      width,
      height,
      wrap,
      cover,
      firstLongitude,
      longitudeStep,
      columnCodes,
      contour,
      vector,
      composite,
      firstLatitude,
      latitudeStep,
      poles,
      row,
      ramp,
      quadY,
      shadow,
    }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 256;
      canvas.height = 16;
      const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error("no WebGL2 context");

      const program = gl.createProgram()!;
      for (const [kind, source] of [
        [gl.VERTEX_SHADER, vertexSource],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ] as const) {
        const shader = gl.createShader(kind)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(`compile failed: ${gl.getShaderInfoLog(shader)}`);
        }
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`link failed: ${gl.getProgramInfoLog(program)}`);
      }
      gl.useProgram(program);

      // One world copy across the canvas: v_mercator spans [0, 1] on both
      // axes, which is the whole Mercator square.
      const [y0, y1] = quadY;
      const quad = new Float32Array([0, y0, 1, y0, 0, y1, 0, y1, 1, y0, 1, y1]);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, "a_position");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

      const uniform = (name: string) => gl.getUniformLocation(program, name);
      // v_mercator is passed through untouched, so an identity matrix maps the
      // quad's [0, 1] x range onto clip space [-1, 1].
      // The quad's y range goes onto clip space the same way.
      const scaleY = 2 / (y1 - y0);
      gl.uniformMatrix4fv(uniform("u_matrix"), false, [
        2,
        0,
        0,
        0,
        0,
        scaleY,
        0,
        0,
        0,
        0,
        1,
        0,
        -1,
        -1 - y0 * scaleY,
        0,
        1,
      ]);
      if (shadow) {
        const mask = gl.createTexture();
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, mask);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        const lit = new Uint8Array(shadow.lit);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, shadow.width, shadow.height, 0, gl.RED, gl.UNSIGNED_BYTE, lit);
        gl.uniform1i(uniform("u_shadow"), 7);
        gl.uniform4f(uniform("u_shadow_rect"), shadow.rect[0], shadow.rect[1], shadow.rect[2], shadow.rect[3]);
        gl.uniform1f(uniform("u_shadow_strength"), shadow.strength);
      }
      gl.uniform2f(uniform("u_first"), firstLongitude, firstLatitude);
      gl.uniform2f(uniform("u_step"), longitudeStep, latitudeStep ?? -180 / (height - 1));
      if (poles) {
        gl.uniform2f(uniform("u_pole_on"), poles.on[0], poles.on[1]);
        gl.uniform2f(uniform("u_pole_v"), poles.v[0], poles.v[1]);
        const code = poles.code ?? [0, 0, 0, 0];
        gl.uniform4f(uniform("u_pole_code"), code[0], code[1], code[2], code[3]);
        const wind = poles.windA ?? [0, 0, 0, 0];
        gl.uniform4f(uniform("u_pole_wind_a"), wind[0], wind[1], wind[2], wind[3]);
        gl.uniform4f(uniform("u_pole_wind_b"), wind[0], wind[1], wind[2], wind[3]);
      }
      gl.uniform2f(uniform("u_size"), width, height);
      gl.uniform1f(uniform("u_mix"), 0);
      gl.uniform1f(uniform("u_wrap"), wrap ? 1 : 0);
      gl.uniform4f(uniform("u_cover"), cover[0], cover[1], cover[2], cover[3]);
      // Contour drawing. Left at zero the whole pass is skipped, which is
      // what every filled field does.
      gl.uniform2f(uniform("u_decode"), contour?.offset ?? 0, contour?.scale ?? 0);
      gl.uniform4f(
        uniform("u_contour"),
        contour?.interval ?? 0,
        contour?.emphasisInterval ?? 0,
        contour?.lineWidth ?? 0.6,
        contour?.emphasisWidth ?? 1.2,
      );
      const values = contour?.values ?? [];
      gl.uniform4f(uniform("u_contour_values"), values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 0);
      gl.uniform1f(uniform("u_contour_value_count"), values.length);
      // Pure red lines over an opaque white fill: a line pixel is the only
      // way green can leave 255.
      gl.uniform4f(uniform("u_line_color"), 1, 0, 0, 1);
      gl.uniform1f(uniform("u_fill_alpha"), contour?.fillAlpha ?? 1);

      // A data plane of mid codes, and a palette that is opaque everywhere, so
      // a transparent pixel can only mean the shader discarded it.
      const data = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      // A vector plane spends the two channels on the u and v codes instead
      // of on one code, which is what magnitude mode reads; a composite is
      // three R8 planes, one per gun, the red in u_data and the other two
      // in the gun samplers, the way the layer uploads the decoder's planes.
      const channels = vector ? 2 : 1;
      const plane = new Uint8Array(width * height * channels).fill(vector || composite ? 0 : 128);
      const guns = [new Uint8Array(width * height), new Uint8Array(width * height)];
      for (let row = 0; row < height; row += 1) {
        for (let column = 0; column < width; column += 1) {
          const cell = row * width + column;
          if (composite) {
            plane[cell] = composite.cells[column]![0];
            guns[0]![cell] = composite.cells[column]![1];
            guns[1]![cell] = composite.cells[column]![2];
          } else if (vector) {
            plane[cell * 2] = vector.cells[column]![0];
            plane[cell * 2 + 1] = vector.cells[column]![1];
          } else if (columnCodes) {
            plane[cell] = columnCodes[column]!;
          }
        }
      }
      if (composite) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
        gl.uniform1f(uniform("u_composite"), 1);
        gl.uniform3f(uniform("u_composite_offset"), composite.offset[0], composite.offset[1], composite.offset[2]);
        gl.uniform3f(uniform("u_composite_scale"), composite.scale[0], composite.scale[1], composite.scale[2]);
      } else if (vector) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, width, height, 0, gl.RG, gl.UNSIGNED_BYTE, plane);
        gl.uniform1f(uniform("u_vector"), 1);
        gl.uniform2f(uniform("u_vector_offset"), vector.offset[0], vector.offset[1]);
        gl.uniform2f(uniform("u_vector_scale"), vector.scale[0], vector.scale[1]);
        gl.uniform1f(uniform("u_vector_max"), vector.max);
        // The wind codebooks' reserved no-data code.
        gl.uniform1f(uniform("u_vector_nodata"), 1);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
      }
      gl.uniform1i(uniform("u_data"), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, data);
      gl.uniform1i(uniform("u_data_b"), 1);
      // The green and blue guns, bound whatever the mode as the layer binds
      // them (an unbound sampler is a draw-time error on some drivers); the
      // same texture serves frame A and frame B, as u_data does above.
      const gunNames = [
        ["u_green", 0],
        ["u_blue", 1],
        ["u_green_b", 0],
        ["u_blue_b", 1],
      ] as const;
      const gunTextures = guns.map((codes) => {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, codes);
        return texture;
      });
      for (const [at, [name, gun]] of gunNames.entries()) {
        gl.activeTexture(gl.TEXTURE3 + at);
        gl.bindTexture(gl.TEXTURE_2D, gunTextures[gun]!);
        gl.uniform1i(uniform(name), 3 + at);
      }

      const palette = gl.createTexture();
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, palette);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const colors = new Uint8Array(256 * 4).fill(255);
      // In magnitude mode the palette reports itself: red is the index, so a
      // read-back pixel says which speed fraction the shader looked up.
      if (vector || ramp) for (let index = 0; index < 256; index += 1) colors[index * 4] = index;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, colors);
      gl.uniform1i(uniform("u_palette"), 2);

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      const pixels = new Uint8Array(canvas.width * 4);
      // One row through the middle of the band, unless the test names one.
      gl.readPixels(0, row ?? canvas.height / 2, canvas.width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return Array.from({ length: canvas.width }, (_, x) => [
        pixels[x * 4]!,
        pixels[x * 4 + 1]!,
        pixels[x * 4 + 2]!,
        pixels[x * 4 + 3]!,
      ]);
    },
    {
      vertexSource: VERTEX_SHADER,
      fragmentSource: FRAGMENT_SHADER,
      width: GRID_WIDTH,
      height: GRID_HEIGHT,
      wrap: options.wrap,
      cover: options.cover,
      firstLongitude: options.firstLongitude ?? -180,
      longitudeStep: options.longitudeStep ?? 360 / GRID_WIDTH,
      columnCodes: options.columnCodes ?? null,
      contour: options.contour ?? null,
      vector: options.vector ?? null,
      composite: options.composite ?? null,
      firstLatitude: options.firstLatitude ?? 90,
      latitudeStep: options.latitudeStep ?? null,
      poles: options.poles ?? null,
      row: options.row ?? null,
      ramp: options.ramp ?? false,
      quadY: options.quadY ?? [0, 1],
      shadow: options.shadow ?? null,
    },
  );
}

/** Alpha of every pixel across one horizontal strip of a world copy. */
async function renderStripAlpha(page: import("@playwright/test").Page, options: StripOptions): Promise<number[]> {
  return (await renderStripPixels(page, options)).map((pixel) => pixel[3]!);
}

test.beforeEach(async ({ page }) => {
  await page.goto("about:blank");
});

test("a global grid paints every longitude, the antimeridian included", async ({ page }) => {
  // The half-cell before 180 degrees lands past u = 1 — the cell center is
  // half a step east of a full turn — and the texture's REPEAT resolves it.
  // A coverage test on the raw u would discard exactly that sliver, leaving a
  // hairline gap down the dateline.
  const alpha = await renderStripAlpha(page, { wrap: true, cover: [0, 1, 0, 1] });
  expect(alpha.filter((value) => value === 0)).toEqual([]);
});

test("a coverage box clips to itself and still wraps at the antimeridian", async ({ page }) => {
  // The eastern quarter of the world plus the western eighth: the box the two
  // rectangles of a viewport straddling the dateline collapse to.
  const alpha = await renderStripAlpha(page, { wrap: true, cover: [0.75, 0.125, 0, 1] });
  const painted = alpha.map((value) => value > 0);
  // Painted at both edges of the strip, blank in the middle.
  expect(painted[0]).toBe(true);
  expect(painted[alpha.length - 1]).toBe(true);
  expect(painted[Math.floor(alpha.length / 2)]).toBe(false);
  // One run of blank pixels, not two: the box is contiguous across the seam.
  const runs = painted.filter((value, index) => index > 0 && value !== painted[index - 1]).length;
  expect(runs).toBe(2);
});

test("a cropped grid paints only its own window", async ({ page }) => {
  // Eight columns of five degrees from 100 E: a showcase-shaped window over
  // one region, and nothing outside it has data to show. The wrapped
  // coordinate must not sneak those longitudes back in.
  const alpha = await renderStripAlpha(page, {
    wrap: false,
    cover: [0, 1, 0, 1],
    firstLongitude: 100,
    longitudeStep: 5,
  });
  const painted = alpha.map((value) => value > 0);
  // The window is 40 of 360 degrees, a ninth of the strip, and contiguous.
  const count = painted.filter(Boolean).length;
  expect(count).toBeGreaterThan(alpha.length / 12);
  expect(count).toBeLessThan(alpha.length / 6);
  const runs = painted.filter((value, index) => index > 0 && value !== painted[index - 1]).length;
  expect(runs).toBe(2);
});

// -- magnitude mode ---------------------------------------------------------
//
// The wind speed field: one RG plane, u codes in red and v in green, colored
// by the magnitude of the pair rather than by either code. Nothing else in
// the suite exercises that path, and getting it wrong looks plausible — a
// field that is merely the u component would still animate and still be
// blue where it is calm.

test("the wind field colors by the magnitude of both channels", async ({ page }) => {
  // Codes of 0.1 m/s each: 200 is 20 m/s, half of the 40 m/s ceiling. The
  // columns are calm, 20 m/s of pure u, 20 m/s of pure v, and 20 m/s of each
  // — which is 28.3 m/s, not 20 and not 40.
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    vector: {
      offset: [0, 0],
      scale: [0.1, 0.1],
      max: 40,
      cells: [
        [0, 0],
        [200, 0],
        [0, 200],
        [200, 200],
        [0, 0],
        [200, 0],
        [0, 200],
        [200, 200],
      ],
    },
  });
  // One column is 32 pixels of the 256-wide strip, and a column's center
  // lands half a pixel below x = 32i — read there, not at the strip's own
  // midpoint, which sits between two columns and interpolates them.
  const columnIndex = (column: number): number => pixels[column * 32]![0]!;
  expect(columnIndex(0)).toBeLessThan(8);
  // Half the ceiling, whichever component carries it: the same color.
  expect(columnIndex(1)).toBeGreaterThan(120);
  expect(columnIndex(1)).toBeLessThan(136);
  expect(Math.abs(columnIndex(2) - columnIndex(1))).toBeLessThan(8);
  // sqrt(2) * 20 / 40 of the ramp, which is 180 of 255.
  expect(Math.abs(columnIndex(3) - 180)).toBeLessThan(10);
  expect(pixels.every((pixel) => pixel[3]! > 0)).toBe(true);
});

test("a reserved code in either wind channel paints nothing", async ({ page }) => {
  // 255 is the codebook's no-data code. Decoded as a value it would be the
  // fastest wind the codebook can spell, so the shader has to leave it out —
  // in whichever channel it appears, and with the other channel calm or not.
  // 254 is the last data code, and one code is all that separates the two,
  // so the test also holds the ceiling to be data — read at the cell's own
  // center, which is the one place a no-data neighbour never reaches.
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    vector: {
      offset: [0, 0],
      scale: [0.1, 0.1],
      max: 40,
      cells: [
        [255, 0],
        [0, 255],
        [255, 200],
        [100, 100],
        [254, 0],
        [0, 254],
        [255, 255],
        [0, 0],
      ],
    },
  });
  const alphaAt = (column: number): number => pixels[column * 32]![3]!;
  expect(alphaAt(0)).toBe(0);
  expect(alphaAt(1)).toBe(0);
  expect(alphaAt(2)).toBe(0);
  expect(alphaAt(6)).toBe(0);
  expect(alphaAt(3)).toBeGreaterThan(0);
  expect(alphaAt(4)).toBeGreaterThan(0);
  expect(alphaAt(5)).toBeGreaterThan(0);
  expect(alphaAt(7)).toBeGreaterThan(0);
});

test("a composite paints its three guns straight as colour", async ({ page }) => {
  // The Dust RGB's codebooks: code 1 is 0.0 and code 251 is 1.0 in every
  // gun (offset -0.004, scale 0.004). The columns are black, pure red at
  // full stretch, a mid grey (code 126 is 0.5), and a dust-pink mix — and
  // each pixel is that colour, since there is no palette between them. The
  // premultiplied output is opaque, so the channels come back as written.
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    composite: {
      offset: [-0.004, -0.004, -0.004],
      scale: [0.004, 0.004, 0.004],
      cells: [
        [1, 1, 1],
        [251, 1, 1],
        [126, 126, 126],
        [251, 76, 201],
        [1, 1, 1],
        [251, 1, 1],
        [126, 126, 126],
        [251, 76, 201],
      ],
    },
  });
  const at = (column: number): number[] => pixels[column * 32]!;
  const near = (pixel: number[], expected: number[]) =>
    expected.every((value, channel) => Math.abs(pixel[channel]! - value) < 8);
  expect(near(at(0), [0, 0, 0, 255])).toBe(true);
  expect(near(at(1), [255, 0, 0, 255])).toBe(true);
  expect(near(at(2), [128, 128, 128, 255])).toBe(true);
  // 0.3 and 0.8 of the green and blue stretch: 76 and 204 of 255.
  expect(near(at(3), [255, 76, 204, 255])).toBe(true);
  expect(pixels.every((pixel) => pixel[3]! > 0)).toBe(true);
});

test("a gun at the bottom code paints nothing, in whichever gun it sits", async ({ page }) => {
  // Code 0 is no data in every gun — outside the disk, or a channel the
  // scan lacked — and one code is all that separates it from black (code
  // 1), so the test reads at each cell's own centre, the one place a
  // no-data neighbour never reaches.
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    composite: {
      offset: [-0.004, -0.004, -0.004],
      scale: [0.004, 0.004, 0.004],
      cells: [
        [0, 126, 126],
        [126, 0, 126],
        [126, 126, 0],
        [1, 1, 1],
        [0, 0, 0],
        [251, 251, 251],
        [0, 251, 0],
        [126, 126, 126],
      ],
    },
  });
  const alphaAt = (column: number): number => pixels[column * 32]![3]!;
  expect(alphaAt(0)).toBe(0);
  expect(alphaAt(1)).toBe(0);
  expect(alphaAt(2)).toBe(0);
  expect(alphaAt(4)).toBe(0);
  expect(alphaAt(6)).toBe(0);
  expect(alphaAt(3)).toBeGreaterThan(0);
  expect(alphaAt(5)).toBeGreaterThan(0);
  expect(alphaAt(7)).toBeGreaterThan(0);
});

// -- contours ---------------------------------------------------------------
//
// The pressure family is drawn as lines by the same shader, and the whole
// reason its codebooks are offset half a code is what the first test here
// checks: a contour that coincides with a code value would paint every flat
// cell instead of a line. These render an 8-column plane, so a "column" is
// 32 pixels of the 256-wide strip.

/** How many pixels of the strip the line colour reached. Fill is opaque
 * white, lines are pure red, so green below 255 can only be a line. */
function linePixels(pixels: number[][]): number {
  return pixels.filter((pixel) => pixel[3]! > 0 && pixel[1]! < 200).length;
}

test("a flat field draws no contour, even sitting exactly on one", async ({ page }) => {
  // Code 128 with offset 0 and scale 1 is the value 128, which is a multiple
  // of the 32-unit interval — the worst case. There is no gradient, so no
  // line passes through here, and the plateau must stay unpainted.
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    contour: { offset: 0, scale: 1, interval: 32 },
  });
  expect(pixels.every((pixel) => pixel[3]! > 0)).toBe(true);
  expect(linePixels(pixels)).toBe(0);
});

test("a sloped field draws thin contours where the value crosses one", async ({ page }) => {
  // A ramp of 24 codes per column: over eight columns the value climbs from
  // 116 to 284, crossing the 32-unit contours at 128, 160, 192, 224 and 256.
  const columnCodes = Array.from({ length: GRID_WIDTH }, (_, column) => 116 + column * 24);
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    columnCodes: columnCodes.map((code) => Math.min(255, code)),
    contour: { offset: 0, scale: 1, interval: 32 },
  });
  const lines = linePixels(pixels);
  expect(lines).toBeGreaterThan(3);
  // Lines, not a wash: even with the seam's own steep descent they cover a
  // small part of the strip.
  expect(lines).toBeLessThan(pixels.length / 3);
});

test("a named contour is drawn heavier than the ordinary family", async ({ page }) => {
  // The 5880 / 5840 mechanism, in the ramp's own units: naming a value the
  // interval does not reach must still draw it, and wider.
  const columnCodes = Array.from({ length: GRID_WIDTH }, (_, column) => 100 + column * 6);
  const base = {
    wrap: true as const,
    cover: [0, 1, 0, 1] as [number, number, number, number],
    columnCodes,
  };
  const plain = await renderStripPixels(page, {
    ...base,
    contour: { offset: 0, scale: 1, interval: 1000 },
  });
  const named = await renderStripPixels(page, {
    ...base,
    contour: { offset: 0, scale: 1, interval: 1000, values: [120], emphasisWidth: 2.5 },
  });
  // An interval far outside the ramp draws nothing at all on its own.
  expect(linePixels(plain)).toBe(0);
  expect(linePixels(named)).toBeGreaterThan(0);
});

test("a contour family too fine for the screen fades out instead of smearing", async ({ page }) => {
  // The same steep ramp read at two intervals. At 64 units the lines are tens
  // of pixels apart and draw; at 1 unit they would be closer together than a
  // pixel, and a solid band is a worse answer than nothing.
  const columnCodes = Array.from({ length: GRID_WIDTH }, (_, column) => column * 36);
  const base = {
    wrap: true as const,
    cover: [0, 1, 0, 1] as [number, number, number, number],
    columnCodes,
  };
  const resolvable = await renderStripPixels(page, {
    ...base,
    contour: { offset: 0, scale: 1, interval: 64 },
  });
  const unresolvable = await renderStripPixels(page, {
    ...base,
    contour: { offset: 0, scale: 1, interval: 1 },
  });
  expect(linePixels(resolvable)).toBeGreaterThan(0);
  expect(linePixels(unresolvable)).toBe(0);
});

// -- smoothing --------------------------------------------------------------
//
// Before a plane is contoured it is smoothed in grid space by an offscreen
// pass, which is what turns the 1 hPa staircase of a quantized surface chart
// into a line. What these check is the pass's bookkeeping rather than its
// looks: it wraps where the grid wraps, it stops at the coverage box, and a
// code survives the sixteen-bit round trip exactly.

interface SmoothingOptions {
  wrap: boolean;
  cover: [number, number, number, number];
  /** Code of each column, repeated down every row. */
  columnCodes: number[];
  sigma: number;
}

/** The smoothed code of every column along the middle row, in code units:
 * both passes of the real program run over a plane of the given columns. */
async function smoothColumns(page: import("@playwright/test").Page, options: SmoothingOptions): Promise<number[]> {
  return page.evaluate(
    ({ vertexSource, fragmentSource, height, wrap, cover, columnCodes, weights, weightSlots }) => {
      const width = columnCodes.length;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const gl = canvas.getContext("webgl2", { antialias: false });
      if (!gl) throw new Error("no WebGL2 context");

      const program = gl.createProgram()!;
      for (const [kind, source] of [
        [gl.VERTEX_SHADER, vertexSource],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ] as const) {
        const shader = gl.createShader(kind)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
          throw new Error(`compile failed: ${gl.getShaderInfoLog(shader)}`);
        }
        gl.attachShader(program, shader);
      }
      gl.bindAttribLocation(program, 0, "a_position");
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`link failed: ${gl.getProgramInfoLog(program)}`);
      }
      gl.useProgram(program);

      const quad = new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      const texture = (internalFormat: number, format: number, data: Uint8Array | null) => {
        const created = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, created);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, gl.UNSIGNED_BYTE, data);
        return created;
      };
      const plane = new Uint8Array(width * height);
      for (let row = 0; row < height; row += 1) {
        for (let column = 0; column < width; column += 1) {
          plane[row * width + column] = columnCodes[column]!;
        }
      }
      const raw = texture(gl.R8, gl.RED, plane);
      const scratch = texture(gl.RG8, gl.RG, null);
      const smooth = texture(gl.RG8, gl.RG, null);

      const uniform = (name: string) => gl.getUniformLocation(program, name);
      gl.uniform2f(uniform("u_size"), width, height);
      gl.uniform1f(uniform("u_wrap"), wrap ? 1 : 0);
      gl.uniform4f(uniform("u_cover"), cover[0], cover[1], cover[2], cover[3]);
      gl.uniform1i(uniform("u_radius"), weights.length - 1);
      const padded = new Float32Array(weightSlots);
      padded.set(weights);
      gl.uniform1fv(uniform("u_weights"), padded);
      gl.uniform1i(uniform("u_source"), 0);
      gl.activeTexture(gl.TEXTURE0);

      const framebuffer = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, width, height);
      for (const [source, target, axis] of [
        [raw, scratch, [1, 0]],
        [scratch, smooth, [0, 1]],
      ] as const) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.uniform2f(uniform("u_axis"), axis[0], axis[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }

      const pixels = new Uint8Array(width * 4);
      gl.readPixels(0, Math.floor(height / 2), width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      // The map pass's own decode: whole codes in red, the fraction in green.
      return Array.from({ length: width }, (_, x) => pixels[x * 4]! + pixels[x * 4 + 1]! / 255);
    },
    {
      vertexSource: SMOOTH_VERTEX_SHADER,
      fragmentSource: SMOOTH_FRAGMENT_SHADER,
      height: GRID_HEIGHT,
      wrap: options.wrap,
      cover: options.cover,
      columnCodes: options.columnCodes,
      weights: gaussianWeights(options.sigma),
      weightSlots: MAX_SMOOTHING_RADIUS + 1,
    },
  );
}

/** Eight columns of one code then eight of another: the staircase's edge. */
const STEP_COLUMNS = [...Array<number>(8).fill(100), ...Array<number>(8).fill(200)];

test("smoothing turns a code step into a ramp and leaves the far cells alone", async ({ page }) => {
  const codes = await smoothColumns(page, {
    wrap: false,
    cover: [0, 1, 0, 1],
    columnCodes: STEP_COLUMNS,
    sigma: 2,
  });
  for (let column = 1; column < codes.length; column += 1) {
    expect(codes[column]!).toBeGreaterThanOrEqual(codes[column - 1]!);
  }
  // The cells beside the step now hold something in between.
  expect(codes[7]!).toBeGreaterThan(110);
  expect(codes[8]!).toBeLessThan(190);
  // A cropped grid ends at its edge: the first column sees only its own
  // side and keeps its code exactly, sixteen-bit round trip included.
  expect(codes[0]).toBeCloseTo(100, 6);
  expect(codes[codes.length - 1]).toBeCloseTo(200, 6);
});

test("smoothing wraps across the antimeridian when the grid does", async ({ page }) => {
  const codes = await smoothColumns(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    columnCodes: STEP_COLUMNS,
    sigma: 2,
  });
  // The first column is now next to the last one, and each feels the other.
  expect(codes[0]!).toBeGreaterThan(110);
  expect(codes[codes.length - 1]!).toBeLessThan(190);
});

test("smoothing stops at the coverage box instead of bleeding stale texels", async ({ page }) => {
  // Only the western half is real data; the eastern half is whatever the
  // texture held before. The last real column must not see it.
  const codes = await smoothColumns(page, {
    wrap: true,
    cover: [0, 0.5, 0, 1],
    columnCodes: STEP_COLUMNS,
    sigma: 2,
  });
  for (let column = 0; column < 8; column += 1) {
    expect(codes[column]).toBeCloseTo(100, 6);
  }
});

test("a flat plane comes back from the smoothing pass unchanged", async ({ page }) => {
  const codes = await smoothColumns(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    columnCodes: Array<number>(16).fill(128),
    sigma: 2,
  });
  for (const code of codes) expect(code).toBeCloseTo(128, 6);
});

// -- a projected grid ---------------------------------------------------------
//
// The shader and gridmap.ts each project a point to a cell, one in single
// precision on the GPU, one in doubles. A disagreement is a field drawn beside
// where the probe reads it, and nothing but pixels shows that.

/** HRRR's own cone and origin at twenty times its spacing. */
const LAMBERT_GRID = parseGrid({
  width: 90,
  height: 53,
  wrapLongitude: false,
  projection: {
    kind: "lambert-conformal",
    radius: 6371229,
    standardParallel1: 38.5,
    standardParallel2: 38.5,
    latitudeOfOrigin: 38.5,
    centralMeridian: -97.5,
    x0: -2697520.142,
    y0: 1586693.847,
    dx: 60000,
    dy: -60000,
  },
});

/** The Mercator square the pixels below span: the whole footprint and a margin. */
const VIEW = { x0: 0.12, x1: 0.34, y0: 0.26, y1: 0.46 };
const VIEW_PIXELS = 256;

/** The grid drawn by nearest texel with `code(column, row)` as its codes, and a
 * palette whose red is the code: every pixel reports the cell the shader chose.
 * RGBA, row by row with the Mercator y growing down the array. */
async function renderCells(page: import("@playwright/test").Page, axis: "column" | "row"): Promise<number[]> {
  const form = gridForm(LAMBERT_GRID);
  const table = gridTable(LAMBERT_GRID as LambertGrid);
  return page.evaluate(
    ({ vertexSource, fragmentSource, width, height, form, table, axis, view, size }) => {
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error("no WebGL2 context");
      const program = gl.createProgram()!;
      for (const [kind, source] of [
        [gl.VERTEX_SHADER, vertexSource],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ] as const) {
        const shader = gl.createShader(kind)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw new Error(`compile failed: ${gl.getShaderInfoLog(shader)}`);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(`link failed: ${gl.getProgramInfoLog(program)}`);
      gl.useProgram(program);
      const { x0, x1, y0, y1 } = view;
      const quad = new Float32Array([x0, y0, x1, y0, x0, y1, x0, y1, x1, y0, x1, y1]);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
      const position = gl.getAttribLocation(program, "a_position");
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      const uniform = (name: string) => gl.getUniformLocation(program, name);
      // The view's Mercator rectangle onto the whole of clip space, y up so the
      // read-back's first row is the view's y0.
      const sx = 2 / (x1 - x0);
      const sy = 2 / (y1 - y0);
      gl.uniformMatrix4fv(uniform("u_matrix"), false, [
        sx,
        0,
        0,
        0,
        0,
        sy,
        0,
        0,
        0,
        0,
        1,
        0,
        -1 - x0 * sx,
        -1 - y0 * sy,
        0,
        1,
      ]);
      gl.uniform2f(uniform("u_first"), form.first[0], form.first[1]);
      gl.uniform2f(uniform("u_step"), form.step[0], form.step[1]);
      gl.uniform4f(uniform("u_grid_cone"), form.cone[0], form.cone[1], form.cone[2], form.cone[3]);
      gl.uniform2f(uniform("u_size"), width, height);
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RG32F,
        table.width,
        table.height,
        0,
        gl.RG,
        gl.FLOAT,
        new Float32Array(table.data),
      );
      gl.uniform1i(uniform("u_grid_table"), 15);
      gl.uniform4f(uniform("u_grid_table_box"), table.box[0], table.box[1], table.box[2], table.box[3]);
      gl.uniform4f(uniform("u_grid_table_cone"), table.cone[0], table.cone[1], table.cone[2], table.cone[3]);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1f(uniform("u_mix"), 0);
      gl.uniform1f(uniform("u_wrap"), 0);
      gl.uniform4f(uniform("u_cover"), 0, 1, 0, 1);
      gl.uniform1f(uniform("u_nearest"), 1);
      gl.uniform1f(uniform("u_fill_alpha"), 1);
      const plane = new Uint8Array(width * height);
      for (let row = 0; row < height; row += 1) {
        for (let column = 0; column < width; column += 1)
          plane[row * width + column] = axis === "column" ? column : row;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      for (const [name, value] of [
        [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
        [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ] as const)
        gl.texParameteri(gl.TEXTURE_2D, name, value);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
      gl.uniform1i(uniform("u_data"), 0);
      gl.uniform1i(uniform("u_data_b"), 0);
      const colors = new Uint8Array(256 * 4).fill(255);
      for (let index = 0; index < 256; index += 1) colors[index * 4] = index;
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, colors);
      gl.uniform1i(uniform("u_palette"), 2);
      gl.viewport(0, 0, size, size);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      const pixels = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return Array.from(pixels);
    },
    {
      vertexSource: VERTEX_SHADER,
      fragmentSource: FRAGMENT_SHADER,
      width: LAMBERT_GRID.width,
      height: LAMBERT_GRID.height,
      form,
      table: {
        width: table.width,
        height: table.height,
        box: table.box,
        cone: table.cone,
        data: Array.from(table.data),
      },
      axis,
      view: VIEW,
      size: VIEW_PIXELS,
    },
  );
}

test("the shader and the CPU find a projected grid's cells in the same place", async ({ page }) => {
  const map = gridMapFor(LAMBERT_GRID);
  const columns = await renderCells(page, "column");
  const rows = await renderCells(page, "row");
  let painted = 0;
  let blank = 0;
  const wrong: string[] = [];
  for (let py = 0; py < VIEW_PIXELS; py += 1) {
    for (let px = 0; px < VIEW_PIXELS; px += 1) {
      const mercatorX = VIEW.x0 + ((px + 0.5) / VIEW_PIXELS) * (VIEW.x1 - VIEW.x0);
      const mercatorY = VIEW.y0 + ((py + 0.5) / VIEW_PIXELS) * (VIEW.y1 - VIEW.y0);
      const longitude = mercatorX * 360 - 180;
      const latitude = 90 - (360 / Math.PI) * Math.atan(Math.exp((mercatorY * 2 - 1) * Math.PI));
      const at = map.lonLatToCell(longitude, latitude);
      const pixel = (py * VIEW_PIXELS + px) * 4;
      if (!at) {
        // Just outside a half cell the two may differ by a float's error; well
        // outside, the shader must have discarded it.
        const near = [-0.002, 0.002].some((d) => map.lonLatToCell(longitude + d, latitude + d));
        if (!near && columns[pixel + 3] !== 0) wrong.push(`pixel ${px},${py} painted off the grid`);
        blank += 1;
        continue;
      }
      // The nearest texel, unless the point is so close to a cell's edge that a
      // float's error may choose the other: a five-hundredth of a cell, 120 m
      // here. The tolerance is what proves no trigonometry runs per pixel, whose
      // error on a real GPU can reach kilometres; hold it to this.
      const edge = (value: number) => Math.abs(value - Math.floor(value) - 0.5) < 0.002;
      if (edge(at[0]) || edge(at[1])) continue;
      if (at[0] > LAMBERT_GRID.width - 0.502 || at[1] > LAMBERT_GRID.height - 0.502 || at[0] < -0.498 || at[1] < -0.498)
        continue;
      if (columns[pixel + 3] === 0) wrong.push(`pixel ${px},${py} unpainted`);
      if (columns[pixel] !== Math.round(at[0]))
        wrong.push(`column at pixel ${px},${py}: ${columns[pixel]} for ${at[0]}`);
      if (rows[pixel] !== Math.round(at[1])) wrong.push(`row at pixel ${px},${py}: ${rows[pixel]} for ${at[1]}`);
      painted += 1;
    }
  }
  // One assertion for the whole picture: an `expect` a pixel, each its own step
  // in the trace, took this test ten minutes.
  expect(wrong.slice(0, 20)).toEqual([]);
  // The view holds the footprint and ground outside it.
  expect(painted).toBeGreaterThan(1000);
  expect(blank).toBeGreaterThan(1000);
});

// A grid whose rows stop at 50°: four rows 100/3 degrees apart, so the
// north pole sits at v = ((90 - 50) / (-100 / 3) + 0.5) / 4 = -0.175, past
// the texture's top edge. The bottom canvas row is the north edge of the
// Mercator square, about 84° N, most of the way from the grid to the pole.
const GAP_LATITUDES = { firstLatitude: 50, latitudeStep: -100 / 3 } as const;
const NORTH_POLE_V = (40 / (-100 / 3) + 0.5) / GRID_HEIGHT;
/** v at the bottom canvas row's centre (Mercator y 1/32), and how far that
 * is from the grid's edge (v = 0) toward the pole. */
const GAP_FRACTION = (() => {
  const latitude = (2 * Math.atan(Math.exp((0.5 - 1 / 32) * 2 * Math.PI)) - Math.PI / 2) * (180 / Math.PI);
  const v = ((latitude - 50) / (-100 / 3) + 0.5) / GRID_HEIGHT;
  return v / NORTH_POLE_V;
})();

test("the polar gap runs from the outermost row to the pole's value", async ({ page }) => {
  const base = { wrap: true, cover: [0, 1, 0, 1] as [number, number, number, number], ...GAP_LATITUDES, row: 0 };
  // Off, the gap has no data and is not painted.
  const off = await renderStripPixels(page, { ...base, columnCodes: Array(GRID_WIDTH).fill(100) });
  expect(off.every((pixel) => pixel[3] === 0)).toBe(true);
  const on = await renderStripPixels(page, {
    ...base,
    ramp: true,
    columnCodes: Array(GRID_WIDTH).fill(100),
    poles: { on: [1, 0], v: [NORTH_POLE_V, 2], code: [200 / 255, 0, 200 / 255, 0] },
  });
  const expected = 100 + (200 - 100) * GAP_FRACTION;
  for (const pixel of on) {
    expect(pixel[3]).toBe(255);
    expect(Math.abs(pixel[0]! - expected)).toBeLessThanOrEqual(2);
  }
});

test("a wind keeps its speed across the polar gap when the ring and the pole agree", async ({ page }) => {
  // A uniform 6 m/s flow over the pole, toward 0° in the pole's tangent
  // plane: at each column's longitude it is u = -6 sin λ, v = -6 cos λ (the
  // east and north of polar.ts::poleBasis). The pole carries the same
  // vector; mixed in the wrong basis, the two would cancel part way.
  const offset = -10;
  const scale = 0.1;
  const cells = Array.from({ length: GRID_WIDTH }, (_, column) => {
    const lambda = ((-180 + column * 45) * Math.PI) / 180;
    const code = (value: number) => Math.round((value - offset) / scale);
    return [code(-6 * Math.sin(lambda)), code(-6 * Math.cos(lambda))] as [number, number];
  });
  const pixels = await renderStripPixels(page, {
    wrap: true,
    cover: [0, 1, 0, 1],
    ...GAP_LATITUDES,
    row: 0,
    vector: { offset: [offset, offset], scale: [scale, scale], max: 12, cells },
    poles: { on: [1, 0], v: [NORTH_POLE_V, 2], windA: [6, 0, 0, 0] },
  });
  // Column centres, where the ring's sample is that column's own vector:
  // 6 m/s of 12 is the palette's middle.
  for (let column = 0; column < GRID_WIDTH; column += 1) {
    const pixel = pixels[column * 32]!;
    expect(pixel[3]).toBe(255);
    expect(Math.abs(pixel[0]! - 127.5)).toBeLessThanOrEqual(4);
  }
});

test("a polar cap reads the shadow mask at the rim along its meridian", async ({ page }) => {
  // A mask of polar night over the whole Mercator square, strength one
  // half: a cap past the north rim (Mercator y below 0) stays in the night
  // the rim is in rather than lighting up where the mask ends.
  const shadow: ShadowOptions = { width: 2, height: 2, lit: [0, 0, 0, 0], rect: [0, 0, 1, 1], strength: 0.5 };
  const cap = await renderStripPixels(page, { wrap: true, cover: [0, 1, 0, 1], quadY: [-0.5, 0], shadow });
  const plane = await renderStripPixels(page, { wrap: true, cover: [0, 1, 0, 1], shadow });
  for (const [red, , , alpha] of cap) {
    expect(alpha).toBe(255);
    expect(red).toBeGreaterThanOrEqual(126);
    expect(red).toBeLessThanOrEqual(129);
  }
  // The same darkening as on the square itself.
  expect(cap[128]![0]).toBe(plane[128]![0]);
});
