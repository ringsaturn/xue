import type { CustomLayerInterface, CustomRenderMethodInput, Map as MaplibreMap } from "maplibre-gl";

import {
  DOMAIN_GLSL,
  DOMAIN_UNIFORM_NAMES,
  GRID_GLSL,
  GRID_TABLE_GLSL,
  type LambertDomain,
  setDomainUniforms,
} from "../data/domain";
import { type GeoGrid, type GridForm, type GridTable, geoGrid, gridForm, gridMapFor, gridTable } from "../data/gridmap";
import type { BundleMetadata } from "../data/manifest";
import type { Sampling } from "../data/variables";
import { SITE_TEMPERATURE_GLSL } from "../derive/lapse";
import type { LongitudeBand } from "../features/mosaic/mosaic";
import type { PhaseField } from "../features/precipphase/precipphase";
import { t } from "../ui/i18n/i18n";
import { sharedProgramInfo } from "./glprogram";
import { NO_POLAR_RINGS, type PlanePoles, type PolarRings, planePoles, polarRings } from "./polar";
import {
  bindSurfaceTile,
  createLinearSampler,
  DEM_FADE_LATITUDES,
  gridMesh,
  type IndexRun,
  isGlobe,
  NORTH_POLE_SENTINEL,
  PROJECTION_UNIFORM_NAMES,
  projectionPrelude,
  SIDE_SKIRT_OFFSET,
  SKIRT_OFFSET,
  SOUTH_POLE_SENTINEL,
  setProjectionUniforms,
  skirtedTileMesh,
  surfaceTiles,
  TERRAIN_SHADE_GLSL,
  TERRAIN_UNIFORM_NAMES,
  TERRAIN_VERTEX_GLSL,
  type TileMesh,
  terrainMeshSize,
  tileMeshRuns,
  withDefines,
  worldMesh,
} from "./projection";
import { type CoverageBox, WHOLE_PLANE_COVERAGE } from "./tiles";

/**
 * MapLibre custom layer that renders one quantized R8 forecast plane on the
 * shared WebGL2 context. The fragment shader applies inverse Web Mercator,
 * converts longitude and latitude to grid coordinates, samples the R8 data
 * texture, and colors codes through a 256x1 palette texture.
 *
 * Two data textures are held: slot A carries the displayed frame and slot B
 * the following one, and `u_mix` blends the two reconstructed CODE fields
 * before the palette lookup (WeatherLayers
 * `imageWeight` style). Scrubbing shows a single frame (mix 0); playback
 * sweeps mix 0->1 between frames so 12 fps reads as continuous motion and
 * streaming arrival jitter is masked. No raster opacity is ever animated.
 *
 * One layer also draws a two-channel field: the 10 m wind arrives as a u
 * plane and a v plane, and what the palette colors is their magnitude. That
 * is the same projection, the same blend and the same coverage clip, so it is
 * a mode of this layer rather than a second one — the data texture becomes
 * RG8 (u codes in red, v in green, the interleaving the particle layer
 * already builds), each channel is reconstructed on its own, and the palette
 * is looked up by speed / `maxMagnitude` instead of by code. Every scalar
 * field takes the single-channel path.
 *
 * A third mode draws a colour composite: the Dust RGB arrives as three
 * planes, one per gun, already stretched by the producer, and the picture
 * is those guns as red, green and blue with no palette at all. The guns
 * are three R8 textures (the red in the data texture, the green and blue
 * in samplers of their own; never interleaved on the CPU, which would cost
 * a pass over 27 MB per frame of a full satellite disk), each gun
 * reconstructed on its own through the same filter and clamp, and
 * a cell whose guns sit at the codebook's bottom code — outside the disk,
 * or where a channel was missing — is painted as nothing.
 *
 * A plane need not be whole. A container v2 bundle can be decoded for just
 * the tiles a viewport covers, and everything outside them is stale bytes
 * from whatever the decoder held before — so `u_cover` names the part of the
 * texture that is real and the shader discards the rest. Showing nothing
 * there is the honest answer: the alternative is painting another frame's
 * data. A whole plane sets the box to the whole texture, which passes every
 * sample and costs one comparison.
 *
 * The pressure family is drawn as contour lines from the same plane, and a
 * contour is where 8-bit quantization shows: sea level pressure is stored in
 * 1 hPa codes and drawn every 4 hPa, so in a weak gradient one code covers
 * several cells and a line traced through the raw codes walks the edges of
 * those plateaus as a staircase, with specks wherever the field sits on a
 * code boundary. The real field is smooth, and a local mean over a few cells
 * recovers what the quantization threw away. So when contours are on, the
 * layer runs a separable Gaussian over each uploaded plane in *grid* space —
 * an offscreen pass in `prerender`, once per plane rather than per pixel —
 * into a 16-bit fixed-point RG8 texture, and the contour shader samples that
 * instead of the codes. The pass renormalises its kernel by coverage, so a
 * partial plane's edge and the poles get a one-sided mean rather than a bleed
 * of stale texels. Filled fields never touch it; the probe still reads the
 * original codes.
 */

// Exported so a headless WebGL2 test can compile and sample the real
// fragment shader through a plain matrix: the antimeridian seam it clips at
// is a pixel-level property no application-level test sees. The map draws
// through `surfaceVertexShader` instead.
export const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
uniform mat4 u_matrix;
out vec2 v_mercator;
out vec3 v_sphere;
void main() {
  v_mercator = a_position;
  // Only the polar caps read it, and this quad has none.
  v_sphere = vec3(0.0, 0.0, 1.0);
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
}`;

/** A point of the Mercator square on the unit sphere (y toward the north
 * pole), and the sentinels a vertex carries in place of a Mercator y when it
 * is a pole: `worldMesh` puts them in a_position, the vertex stage in
 * v_mercator for the fragments of a cap. */
const SPHERE_GLSL = `
const float XUE_PI = 3.141592653589793;
vec3 sphereOf(vec2 mercator) {
  float longitude = (mercator.x * 2.0 - 1.0) * XUE_PI;
  float latitude = 2.0 * atan(exp(XUE_PI * (1.0 - 2.0 * mercator.y))) - 0.5 * XUE_PI;
  return vec3(cos(latitude) * sin(longitude), sin(latitude), cos(latitude) * cos(longitude));
}
`;

/** The map pass as the map draws it: through MapLibre's projection prelude,
 * so the same field lies on the plane or on the globe, and — with
 * XUE_TERRAIN — once per terrain tile, lifted onto that tile's DEM
 * (projection.ts). `u_tile` places the mesh in Mercator units: a world copy's
 * offset with side 1 for the world mesh, a tile's origin and side
 * otherwise. */
export function surfaceVertexShader(prelude: string): string {
  return `#version 300 es
${prelude}
in vec2 a_position;
uniform vec4 u_tile;
out vec2 v_mercator;
// Where the vertex is on the unit sphere. Past the Mercator square, in a
// polar cap, a fragment's longitude and latitude come from this rather than
// from v_mercator, whose y is infinite at the pole.
out vec3 v_sphere;
${SPHERE_GLSL}
#ifdef XUE_TERRAIN
${TERRAIN_VERTEX_GLSL}
uniform float u_dem_texel_meters;
// Whether this tile's north and south edges are the globe's rim, where
// MapLibre's terrain turns the skirt into the cap.
uniform vec2 u_poles;
out vec2 v_dem;
#endif
void main() {
#ifdef XUE_TERRAIN
  // A skirt vertex (projection.ts) hangs below the edge vertex it copies.
  bool skirt = a_position.x >= ${SKIRT_OFFSET - 1}.0;
  // A side wall's skirt vertex sits a further offset down in y, so the
  // corner it shares a place with stays a wall rather than turning into
  // the pole below.
  bool side = skirt && a_position.y >= ${SIDE_SKIRT_OFFSET - 1}.0;
  vec2 position = skirt ? a_position - vec2(${SKIRT_OFFSET}.0, side ? ${SIDE_SKIRT_OFFSET}.0 : ${SKIRT_OFFSET}.0) : a_position;
  // On the globe the skirt of the top (bottom) tile row's north (south)
  // edge is the polar cap, as MapLibre builds its terrain mesh: every
  // vertex of it is the pole, at the elevation get_elevation gives a pole,
  // zero. The field's cap is then the terrain's own triangles, and the
  // terrain's depth settles it the way it settles the rest of the tile.
  bool northPole = skirt && !side && u_poles.x > 0.5 && position.y == 0.0;
  bool southPole = skirt && !side && u_poles.y > 0.5 && position.y == 1.0;
  v_mercator = u_tile.xy + position * u_tile.z;
  v_sphere = sphereOf(v_mercator);
  vec2 tilePosition = position * 8192.0;
  // A pole keeps its rim vertex's DEM coordinate, so the relief a cap
  // fragment reads runs along the rim rather than off the texture.
  v_dem = surfaceDemCoord(tilePosition);
  if (northPole || southPole) {
    v_mercator.y = northPole ? ${NORTH_POLE_SENTINEL.toFixed(1)} : ${SOUTH_POLE_SENTINEL.toFixed(1)};
    v_sphere = vec3(0.0, northPole ? 1.0 : -1.0, 0.0);
    gl_Position = projectTileFor3D(vec2(tilePosition.x, northPole ? -32768.0 : 32767.0), 0.0);
  } else {
    float drop = skirt ? u_terrain_dim * u_dem_texel_meters * 0.02 * u_terrain_exaggeration : 0.0;
    gl_Position = projectTileFor3D(tilePosition, surfaceElevation(v_dem) - drop);
  }
#else
  // The world mesh's pole vertices (worldMesh) sit at a sentinel y; the
  // projection takes the pole from MapLibre's own special tile y.
  bool northPole = a_position.y < ${NORTH_POLE_SENTINEL / 2};
  bool southPole = a_position.y > ${1 + (SOUTH_POLE_SENTINEL - 1) / 2};
  vec2 position = vec2(a_position.x, clamp(a_position.y, 0.0, 1.0));
  vec2 mercator = u_tile.xy + position * u_tile.z;
  v_mercator = mercator;
  v_sphere = sphereOf(mercator);
  if (northPole || southPole) {
    v_mercator.y = northPole ? ${NORTH_POLE_SENTINEL.toFixed(1)} : ${SOUTH_POLE_SENTINEL.toFixed(1)};
    v_sphere = vec3(0.0, northPole ? 1.0 : -1.0, 0.0);
  }
  gl_Position = projectTile(mercator, vec2(0.0, northPole ? -32768.0 : southPole ? 32767.0 : 0.0));
#endif
}`;
}

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_mercator;
in vec3 v_sphere;
${GRID_GLSL}
${GRID_TABLE_GLSL}
#ifdef XUE_TERRAIN
in vec2 v_dem;
${TERRAIN_SHADE_GLSL}
// Altitude correction of a near-surface temperature over the relief, off
// (weight 0) for every other field. The model's ground is its own smoothed
// orography, a quarter-degree grid's mountain a broad hill, so its 2 m
// temperature belongs to a height the real slope under the fragment is not
// at; lapse.ts moves it there, the same formula the meteogram's terrain row
// reads. u_orog is the run's orography on its own grid (u_orog_grid: first
// and steps, u_orog_cone: gridCell's; u_orog_decode: offset, metres per code),
// and u_lapse is (weight, codes per kelvin, highest value code), u_lapse_t
// the temperature codebook (offset, degrees per code) — the weight fades the
// correction in as the camera closes in. The column is the frame's isobaric
// surfaces over a window of the grid around the view, built on the CPU
// (relief.ts::columnWindow): per cell its heights sorted (u_column_a: the
// first four; u_column_b.x the fifth) with their temperatures (u_column_b.yzw,
// u_column_c.xy) and how many there are (u_column_c.z, 0 where the cell was
// not decoded); u_column_grid and u_column_cone are the window's as
// u_orog_grid and u_orog_cone are the orography's, u_column_size its width and
// height, u_column_on 0 where the run has no column.
uniform sampler2D u_orog;
uniform vec4 u_orog_grid;
uniform vec4 u_orog_cone;
uniform vec2 u_orog_size;
uniform vec2 u_orog_decode;
uniform vec3 u_lapse;
uniform vec2 u_lapse_t;
uniform highp sampler2D u_column_a;
uniform highp sampler2D u_column_b;
uniform highp sampler2D u_column_c;
uniform vec4 u_column_grid;
uniform vec4 u_column_cone;
uniform vec2 u_column_size;
uniform float u_column_on;
${SITE_TEMPERATURE_GLSL}
// The column at a point, bilinear between the four cells around it; no
// column (count 0) where any of the four is outside the window, undecoded,
// or holds another number of surfaces.
int columnSample(float longitude, float latitude, out float heights[COLUMN_CAPACITY], out float temperatures[COLUMN_CAPACITY]) {
  for (int k = 0; k < COLUMN_CAPACITY; k += 1) { heights[k] = 0.0; temperatures[k] = 0.0; }
  vec2 cell = tableCell(u_column_cone, u_column_grid.xy, u_column_grid.zw, v_mercator, longitude, latitude);
  vec2 base = floor(cell);
  vec2 f = cell - base;
  ivec2 size = ivec2(u_column_size);
  int count = -1;
  for (int corner = 0; corner < 4; corner += 1) {
    ivec2 p = ivec2(base) + ivec2(corner % 2, corner / 2);
    if (p.x < 0 || p.y < 0 || p.x >= size.x || p.y >= size.y) return 0;
    vec4 a = texelFetch(u_column_a, p, 0);
    vec4 b = texelFetch(u_column_b, p, 0);
    vec4 c = texelFetch(u_column_c, p, 0);
    int n = int(c.z + 0.5);
    if (n < 2 || (count >= 0 && n != count)) return 0;
    count = n;
    float w = (corner % 2 == 0 ? 1.0 - f.x : f.x) * (corner / 2 == 0 ? 1.0 - f.y : f.y);
    heights[0] += w * a.x; heights[1] += w * a.y; heights[2] += w * a.z; heights[3] += w * a.w; heights[4] += w * b.x;
    temperatures[0] += w * b.y; temperatures[1] += w * b.z; temperatures[2] += w * b.w;
    temperatures[3] += w * c.x; temperatures[4] += w * c.y;
  }
  return count;
}
// How far what the DEM says can be believed at a latitude: 1 short of
// DEM_FADE_LATITUDES, 0 from its end to the pole (projection.ts). The
// relief's shading and the altitude correction fade out with it, so neither
// reads the 0 m past the DEM's data (a dark band, a warm cap) nor steps at
// the rim.
float demTrust(float latitude) {
  return 1.0 - smoothstep(${DEM_FADE_LATITUDES[0].toFixed(1)}, ${DEM_FADE_LATITUDES[1].toFixed(1)}, abs(latitude));
}
float lapseCodes(float longitude, float latitude, float code) {
  vec2 uv = (tableCell(u_orog_cone, u_orog_grid.xy, u_orog_grid.zw, v_mercator, longitude, latitude) + 0.5) / u_orog_size;
  float model = u_orog_decode.x + texture(u_orog, uv).r * 255.0 * u_orog_decode.y;
  float site = surfaceSample(v_dem);
  float t2m = u_lapse_t.x + code * 255.0 * u_lapse_t.y;
  float heights[COLUMN_CAPACITY];
  float temperatures[COLUMN_CAPACITY];
  int count = u_column_on > 0.5 && site > model ? columnSample(longitude, latitude, heights, temperatures) : 0;
  return siteTemperatureDelta(t2m, model, site, heights, temperatures, count) * u_lapse.y;
}
#endif
uniform sampler2D u_data;
uniform sampler2D u_data_b;
// The green and blue guns of a composite, one R8 texture each beside the
// red in u_data / u_data_b: three planes uploaded as the decoder made
// them, never interleaved on the CPU.
uniform sampler2D u_green;
uniform sampler2D u_blue;
uniform sampler2D u_green_b;
uniform sampler2D u_blue_b;
uniform sampler2D u_palette;
// Terrain cast shadows (shadowlayer.ts), off (strength 0) unless switched
// on: a sunlit mask over a Mercator rectangle (x0, y0, x1, y1), 0 in shadow
// or night and 1 in full sun, and how far a shadowed fragment darkens.
uniform sampler2D u_shadow;
uniform vec4 u_shadow_rect;
uniform float u_shadow_strength;
// The grid, as gridCell reads it: u_grid_cone all zero on a regular grid,
// u_first and u_step in degrees there and in projected metres on a cone.
uniform vec2 u_first;
uniform vec2 u_step;
uniform vec4 u_grid_cone;
uniform vec2 u_size;
uniform float u_mix;
// 1.0 when the grid's columns cover the full 360 degrees. A regional grid
// (a showcase case) covers only part of the world, and every longitude
// outside it has no data to show.
uniform float u_wrap;
// The part of the data texture the plane actually filled, as
// (uStart, uEnd, vStart, vEnd). uStart > uEnd means the box wraps the
// antimeridian, which a viewport straddling it produces.
uniform vec4 u_cover;
// The polar gap (polar.ts): between a global grid's outermost row and the
// pole, a column runs from that row's value to one value at the pole.
// u_pole_on says which ends (north, south) have it, u_pole_v where each pole
// sits in v, u_pole_code the pole's code in each slot (north A, south A,
// north B, south B) and u_pole_wind_a / _b a wind's pole as a vector in the
// pole's tangent plane (north xy, south xy), x toward 0° and y toward 90°E.
uniform vec2 u_pole_on;
uniform vec2 u_pole_v;
uniform vec4 u_pole_code;
uniform vec4 u_pole_wind_a;
uniform vec4 u_pole_wind_b;
// Contour drawing, off (interval 0) for every filled field. The pressure
// family is drawn as lines instead: u_decode turns a sampled code back into
// its physical value, u_contour is (interval, emphasis interval, half width
// in px, emphasis half width), u_contour_values holds up to four particular
// contours drawn heavy (the 5880 / 5840 gpm pair at 500 hPa) with
// u_contour_value_count saying how many are real, and u_fill_alpha scales
// the palette fill under the lines — 0 draws lines alone.
uniform vec2 u_decode;
// 1 when the codebook's bottom code is no data rather than a value: a
// satellite image's cells outside the disk, or a scan segment the
// instrument never delivered, sit at code 0, and a sample reconstructed
// between such a cell and a real one would sweep every colour below the
// real value (the cold-top enhancement, for an infrared picture) along the
// edge. The radar mosaic's 0 is "no echo", an ordinary value, and stays 0.
uniform float u_floor_nodata;
// How a scalar is reconstructed between cell centres (variables.ts
// Sampling): 0 the bicubic reconstruction below; 1 the nearest cell's own
// code, for a field whose cells are features rather than samples of a
// surface (a river network one cell wide, which any filter would smear
// into its no-data neighbours); 2 the nearest cell, and the two frames
// stepped at the blend's midpoint rather than mixed, for a class field.
uniform float u_nearest;
// A band of longitude the layer is clipped to (the mosaic's seam between
// two disks): on (x > 0.5), its western edge in degrees (y) and its width
// eastward (z). A point is inside when its eastward distance from the
// edge, wrapped, is within the width — so the band reads the same in
// every copy of the world, the shader's and the grid's alike.
uniform vec3 u_band;
// A side of the screen the layer is clipped to (the swipe comparison): off
// (x < 0.5), the left of the split (x < 1.5) or its right, the split at y in
// drawing-buffer pixels. Two runs drawn on one map each keep their own side,
// so a transparent cell on one side never shows the other run through it.
uniform vec2 u_screen_clip;
uniform vec4 u_contour;
uniform vec4 u_contour_values;
uniform float u_contour_value_count;
uniform vec4 u_line_color;
uniform float u_fill_alpha;
// Magnitude mode, off (0) for every scalar field. The data texture then holds
// two fields rather than one — u codes in red, v in green — and each channel
// carries its own linear codebook: value = offset + code * 255 * scale.
// u_vector_max is the magnitude the palette's last entry stands for, and
// u_vector_nodata the codebooks' reserved no-data code as a texture value: a
// cell carrying it in either channel is painted as nothing, the way a scalar
// palette leaves its reserved entries transparent.
uniform float u_vector;
uniform vec2 u_vector_offset;
uniform vec2 u_vector_scale;
uniform float u_vector_max;
uniform float u_vector_nodata;
// Composite mode, off (0) for every other field. The data texture then
// holds three guns (red, green, blue), each with its own linear codebook —
// gun = offset + code * 255 * scale, clamped to [0, 1] — and the fragment is
// that colour, opaque. A gun at the bottom code is no data (the codebooks
// put 0.0 one code above it), and a cell with any gun there is not painted.
uniform float u_composite;
uniform vec3 u_composite_offset;
uniform vec3 u_composite_scale;
// The precipitation by phase (precipphase.ts): weights of snow, mix, freezing
// rain and ice pellets on a grid of their own, rain being the remainder, and a
// palette with one row per class. Inside the freezing rain the chart hatches
// and outlines the zone in u_phase_ink; u_phase_px is device pixels per CSS
// pixel, so the hatch has one pitch on every screen.
uniform float u_phase;
uniform sampler2D u_phase_weights;
uniform sampler2D u_phase_palette;
uniform vec2 u_phase_first;
uniform vec2 u_phase_step;
uniform vec2 u_phase_size;
uniform vec4 u_phase_cone;
uniform vec4 u_phase_ink;
uniform float u_phase_px;
// The footprint of a regional run resampled off its map projection
// (domain.ts): the encoder's regular grid extends past a conic domain's corners with the
// nearest cell, and those corners are not a forecast, so they are clipped
// here the way the cells outside the grid are.
${DOMAIN_GLSL}
out vec4 out_color;
const float PI = 3.141592653589793;

// Whether this fragment reconstructs with the 2x2 bilinear support alone
// instead of the 4x4 Catmull-Rom kernel, set once at the top of main: where
// a screen pixel already spans most of a texel (a zoomed-out view, a coarse
// tier) the cubic's extra twelve taps change nothing the eye can see, and
// on a three-gun composite blending two frames they are 72 of its 96
// fetches.
bool fastFilter = false;

// Catmull-Rom weights for the four taps around a sample at fraction t.
vec4 cubicWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2
  );
}

// Catmull-Rom weights for the four taps around a sample at fraction t, or
// the bilinear pair on the middle two under fastFilter.
vec4 filterWeights(float t) {
  if (fastFilter) return vec4(0.0, 1.0 - t, t, 0.0);
  return cubicWeights(t);
}

// One texel's code. A raw plane is an R8 texture, whose green channel reads
// as zero; a smoothed plane is RG8 with the fraction of a code in green, so
// one dot product decodes both without a branch or a uniform.
float fetchCode(sampler2D data, vec2 texel) {
  return dot(texture(data, texel).rg, vec2(1.0, 1.0 / 255.0));
}

// Bicubic Catmull-Rom reconstruction of the code field. Taps sit exactly on
// texel centers, so the texture's own REPEAT/CLAMP wrap modes keep handling
// the antimeridian and the poles. Catmull-Rom rings at sharp edges, and an
// overshot code would color a peak with a rain class the data never reached,
// so the result is clamped to the value range of the central 2x2 texels —
// the same envelope bilinear filtering can produce.
//
// With u_floor_nodata set, a bottom-code texel in the bilinear support
// makes the sample missing once its weight is more than a sliver, the rule
// the vector path applies to its reserved code (sampleCodes below): the
// half of a data cell facing a no-data neighbour is eroded, and the cell's
// own centre still paints.
float sampleCode(sampler2D data, vec2 uv, out bool missing) {
  missing = false;
  if (u_nearest > 0.5) {
    // The texel whose cell holds the sample: its centre is where the read
    // lands, so the texture's own filter has nothing to blend.
    return fetchCode(data, (floor(uv * u_size) + 0.5) / u_size);
  }
  vec2 position = uv * u_size - 0.5;
  vec2 base = floor(position);
  vec2 fraction = position - base;
  vec4 wx = filterWeights(fraction.x);
  vec4 wy = filterWeights(fraction.y);
  int first = fastFilter ? 1 : 0;
  int last = fastFilter ? 2 : 3;
  float code = 0.0;
  float lo = 1.0;
  float hi = 0.0;
  missing = false;
  for (int row = first; row <= last; row += 1) {
    float rowSum = 0.0;
    for (int column = first; column <= last; column += 1) {
      vec2 texel = (base + vec2(float(column - 1), float(row - 1)) + 0.5) / u_size;
      float value = fetchCode(data, texel);
      rowSum += wx[column] * value;
      if (row >= 1 && row <= 2 && column >= 1 && column <= 2) {
        lo = min(lo, value);
        hi = max(hi, value);
        float weight = (column == 1 ? 1.0 - fraction.x : fraction.x) * (row == 1 ? 1.0 - fraction.y : fraction.y);
        if (u_floor_nodata > 0.5 && weight > 1.0 / 64.0 && value < 0.5 / 255.0) missing = true;
      }
    }
    code += wy[row] * rowSum;
  }
  return clamp(code, lo, hi);
}

// The same reconstruction for a vector plane, whose two channels are two
// fields (u codes in red, v in green) rather than one code in sixteen bits.
// Each channel is filtered and clamped on its own, and the two share every
// tap: one texture read per texel serves both, which is what keeps magnitude
// mode at the scalar path's fetch count rather than double it.
//
// A reserved code is caught on the texels themselves, not on the result: a
// cell next to a no-data cell reconstructs to something between the two,
// and in mediump even a lone 255 comes back a fraction of a code short, so
// a threshold on the interpolated value would miss the very cell it is for.
// The central 2x2 is the bilinear support, and a no-data texel there makes
// the sample missing once its bilinear weight is more than a sliver — so the
// half of a data cell that faces a no-data neighbour is eroded, and the
// cell's own center still paints. The sliver is wider than the position
// error mediump makes on a production grid, or a cell center itself could
// fall on either side of it.
vec2 sampleCodes(sampler2D data, vec2 uv, out bool missing) {
  vec2 position = uv * u_size - 0.5;
  vec2 base = floor(position);
  vec2 fraction = position - base;
  vec4 wx = filterWeights(fraction.x);
  vec4 wy = filterWeights(fraction.y);
  int first = fastFilter ? 1 : 0;
  int last = fastFilter ? 2 : 3;
  vec2 codes = vec2(0.0);
  vec2 lo = vec2(1.0);
  vec2 hi = vec2(0.0);
  missing = false;
  for (int row = first; row <= last; row += 1) {
    vec2 rowSum = vec2(0.0);
    for (int column = first; column <= last; column += 1) {
      vec2 texel = (base + vec2(float(column - 1), float(row - 1)) + 0.5) / u_size;
      vec2 value = texture(data, texel).rg;
      rowSum += wx[column] * value;
      if (row >= 1 && row <= 2 && column >= 1 && column <= 2) {
        lo = min(lo, value);
        hi = max(hi, value);
        // An 8-bit texel is exact to well within half a code.
        float weight = (column == 1 ? 1.0 - fraction.x : fraction.x) * (row == 1 ? 1.0 - fraction.y : fraction.y);
        if (weight > 1.0 / 64.0 && abs(max(value.x, value.y) - u_vector_nodata) < 0.5 / 255.0) missing = true;
      }
    }
    codes += wy[row] * rowSum;
  }
  return clamp(codes, lo, hi);
}

// The same reconstruction for a composite: three guns in three textures,
// each filtered and clamped on its own from one read per texture per tap,
// and a bottom-code texel in the bilinear support of any gun makes the
// sample missing, the rule the scalar path applies with u_floor_nodata.
vec3 sampleGuns(sampler2D red, sampler2D green, sampler2D blue, vec2 uv, out bool missing) {
  vec2 position = uv * u_size - 0.5;
  vec2 base = floor(position);
  vec2 fraction = position - base;
  vec4 wx = filterWeights(fraction.x);
  vec4 wy = filterWeights(fraction.y);
  int first = fastFilter ? 1 : 0;
  int last = fastFilter ? 2 : 3;
  vec3 codes = vec3(0.0);
  vec3 lo = vec3(1.0);
  vec3 hi = vec3(0.0);
  missing = false;
  for (int row = first; row <= last; row += 1) {
    vec3 rowSum = vec3(0.0);
    for (int column = first; column <= last; column += 1) {
      vec2 texel = (base + vec2(float(column - 1), float(row - 1)) + 0.5) / u_size;
      vec3 value = vec3(texture(red, texel).r, texture(green, texel).r, texture(blue, texel).r);
      rowSum += wx[column] * value;
      if (row >= 1 && row <= 2 && column >= 1 && column <= 2) {
        lo = min(lo, value);
        hi = max(hi, value);
        float weight = (column == 1 ? 1.0 - fraction.x : fraction.x) * (row == 1 ? 1.0 - fraction.y : fraction.y);
        if (weight > 1.0 / 64.0 && min(value.r, min(value.g, value.b)) < 0.5 / 255.0) missing = true;
      }
    }
    codes += wy[row] * rowSum;
  }
  return clamp(codes, lo, hi);
}

// Coverage of one contour line, anti-aliased to a pixel.
//
// "distance" is how far this fragment is from the line in the field's own
// unit; dividing by the field's screen gradient turns that into pixels, so a
// line keeps its width at every zoom without a second texture or any CPU
// work. A gradient of zero means a flat neighbourhood — no line passes
// through it, whatever the value happens to be.
float lineCoverage(float distance, float gradient, float halfWidth) {
  if (gradient <= 0.0) return 0.0;
  float pixels = distance / gradient;
  return 1.0 - smoothstep(halfWidth - 0.5, halfWidth + 0.5, pixels);
}

// The whole family of contours at multiples of one interval.
//
// Where the field climbs a whole interval in a couple of pixels — a jet
// stream at a zoomed-out view — the family is finer than the screen can
// resolve, and drawing it anyway turns the gradient into a solid band. So
// the family fades out as its spacing approaches a pixel. Showing nothing
// is the honest answer, the same one u_cover gives outside the data; a
// named contour is a single line and never needs it.
float contourCoverage(float value, float gradient, float interval, float halfWidth) {
  if (interval <= 0.0 || gradient <= 0.0) return 0.0;
  float steps = value / interval;
  // Distance to the nearest multiple, back in the field's unit.
  float distance = abs(fract(steps + 0.5) - 0.5) * interval;
  float spacingPixels = interval / gradient;
  return lineCoverage(distance, gradient, halfWidth) * smoothstep(2.0, 6.0, spacingPixels);
}

// How sunlit the ground under a Mercator position is. The mask's x may run
// past [0, 1] (a view across the antimeridian) and the mesh's x does on a
// world copy, so the position is taken eastward of the rectangle's western
// edge, wrapped; outside the rectangle nothing was computed and nothing is
// shaded.
float sunlit(vec2 mercator) {
  if (u_shadow_strength <= 0.0) return 1.0;
  float sx = mod(mercator.x - u_shadow_rect.x, 1.0) / max(u_shadow_rect.z - u_shadow_rect.x, 1e-9);
  float sy = (mercator.y - u_shadow_rect.y) / max(u_shadow_rect.w - u_shadow_rect.y, 1e-9);
  if (sx > 1.0 || sy < 0.0 || sy > 1.0) return 1.0;
  return texture(u_shadow, vec2(sx, sy)).r;
}

vec4 phaseRow(float code, float row) {
  vec4 entry = texture(u_phase_palette, vec2((code * 255.0 + 0.5) / 256.0, (row + 0.5) / 5.0));
  return vec4(entry.rgb * entry.a, entry.a);
}

vec4 phaseColor(float code, float longitude, float latitude) {
  vec2 uv = (tableCell(u_phase_cone, u_phase_first, u_phase_step, v_mercator, longitude, latitude) + 0.5) / u_phase_size;
  vec4 weights = texture(u_phase_weights, uv);
  float zone = weights.b;
  // Taken here, where every fragment of the quad runs it.
  float zoneStep = fwidth(zone);
  float frozen = weights.r + weights.g + weights.b + weights.a;
  vec4 color;
  if (frozen <= 0.0) {
    // Nearly every fragment on most charts: one palette read, not five.
    color = texture(u_phase_palette, vec2((code * 255.0 + 0.5) / 256.0, 0.1));
  } else {
    // Blended premultiplied: a dry class must not dilute a wet one's colour.
    vec4 blended = max(0.0, 1.0 - frozen) * phaseRow(code, 0.0)
      + weights.r * phaseRow(code, 1.0)
      + weights.g * phaseRow(code, 2.0)
      + weights.b * phaseRow(code, 3.0)
      + weights.a * phaseRow(code, 4.0);
    color = blended.a > 0.0 ? vec4(blended.rgb / blended.a, blended.a) : vec4(0.0);
  }
  if (frozen <= 0.0) return color;
  // A model names a type far beyond what reaches the ground, so a zone is marked
  // only where it is falling: the freezing rain row's alpha turns past this near
  // ZONE_MINIMUM_RATE.
  float falling = smoothstep(0.45, 0.55, phaseRow(code, 3.0).a);
  if (zone > 0.5) {
    float pitch = 8.0 * u_phase_px;
    float hatch = 1.0 - step(1.5 * u_phase_px, mod(gl_FragCoord.x + gl_FragCoord.y, pitch));
    color = mix(color, u_phase_ink, hatch * u_phase_ink.a * falling);
  }
  return mix(color, u_phase_ink, lineCoverage(abs(zone - 0.5), zoneStep, 1.1 * u_phase_px) * falling);
}

// How far a v lies from the grid's edge toward a pole at poleV, 0 inside the
// grid and 1 at the pole.
float polarFraction(float v, float poleV) {
  float edge = poleV < 0.0 ? 0.0 : 1.0;
  return clamp((v - edge) / (poleV - edge), 0.0, 1.0);
}

// A wind's pole vector as east and north at a longitude: the inverse of the
// rotation polar.ts::vectorPole averaged the ring in.
vec2 poleWind(int pole, float longitude) {
  vec2 a = pole == 0 ? u_pole_wind_a.xy : u_pole_wind_a.zw;
  vec2 b = pole == 0 ? u_pole_wind_b.xy : u_pole_wind_b.zw;
  vec2 w = mix(a, b, u_mix);
  float lambda = radians(longitude);
  vec2 east = vec2(-sin(lambda), cos(lambda));
  vec2 northward = (pole == 0 ? -1.0 : 1.0) * vec2(cos(lambda), sin(lambda));
  return vec2(dot(w, east), dot(w, northward));
}

void main() {
  float longitude;
  float latitude;
  // Past the Mercator square the fragment is in a polar cap, where
  // v_mercator's y stands for the pole; its place is on the sphere.
  bool cap = v_mercator.y < 0.0 || v_mercator.y > 1.0;
  if (cap) {
    vec3 sphere = normalize(v_sphere);
    longitude = degrees(atan(sphere.x, sphere.z));
    latitude = degrees(asin(clamp(sphere.y, -1.0, 1.0)));
  } else {
    longitude = fract(v_mercator.x) * 360.0 - 180.0;
    latitude = 90.0 - (360.0 / PI) * atan(exp((v_mercator.y * 2.0 - 1.0) * PI));
  }
  // Degrees east of the grid origin, wrapped into [0, 360): a global grid
  // indexes from -180, and a regional window that crosses the
  // antimeridian stays contiguous instead of splitting in two.
  vec2 gridUv = (tableCell(u_grid_cone, u_first, u_step, v_mercator, longitude, latitude) + 0.5) / u_size;
  float u = gridUv.x;
  float v = gridUv.y;
  // In a polar gap the sample is the outermost row's, and the pole value is
  // mixed in below by the fraction of the way to the pole.
  int pole = -1;
  float polar = 0.0;
  for (int end = 0; end < 2; end += 1) {
    float poleV = end == 0 ? u_pole_v.x : u_pole_v.y;
    float f = polarFraction(v, poleV);
    if (pole < 0 && u_pole_on[end] > 0.5 && f > 0.0) {
      pole = end;
      polar = f;
      v = poleV < 0.0 ? 0.5 / u_size.y : 1.0 - 0.5 / u_size.y;
    }
  }
  // Texels per screen pixel, taken before any fragment of the quad can
  // discard. The wrap seam of u reads as a huge footprint along one column
  // and takes the bilinear path there, which is harmless.
  vec2 footprint = fwidth(vec2(u, v) * u_size);
  fastFilter = max(footprint.x, footprint.y) > 0.7;
  // Outside the grid there is no data. The pole-to-pole production grids
  // never leave the vertical range, so only a cropped grid is ever clipped;
  // without this the edge texels would smear across the whole map.
  if (v < 0.0 || v > 1.0 || (u_wrap < 0.5 && (u < 0.0 || u > 1.0))) discard;
  if (outsideDomain(longitude, latitude)) discard;
  if (u_band.x > 0.5 && mod(longitude - u_band.y, 360.0) > u_band.z) discard;
  if (u_screen_clip.x > 0.5 && (u_screen_clip.x < 1.5 ? gl_FragCoord.x > u_screen_clip.y : gl_FragCoord.x < u_screen_clip.y)) discard;
  // The coverage test runs on the wrapped coordinate. On a global grid the
  // half-cell before the antimeridian lands just past u = 1 (the cell center
  // is half a step east of 360 degrees) and the texture's own REPEAT resolves
  // it; comparing the raw u against the box would discard that sliver and
  // leave a hairline gap down the dateline.
  float cu = u_wrap > 0.5 ? fract(u) : u;
  bool coveredU = u_cover.x <= u_cover.y
    ? (cu >= u_cover.x && cu <= u_cover.y)
    : (cu >= u_cover.x || cu <= u_cover.y);
  if (!coveredU || v < u_cover.z || v > u_cover.w) discard;
  float code = 0.0;
  vec4 color;
  if (u_composite > 0.5) {
    // The guns are the colour: no palette, and the blend between frames
    // mixes the reconstructed codes like every other mode does.
    bool missing = false;
    vec3 codes = sampleGuns(u_data, u_green, u_blue, vec2(u, v), missing);
    if (missing) discard;
    if (u_mix > 0.0) {
      bool missingB = false;
      vec3 codesB = sampleGuns(u_data_b, u_green_b, u_blue_b, vec2(u, v), missingB);
      if (missingB) discard;
      codes = mix(codes, codesB, u_mix);
    }
    vec3 guns = clamp(u_composite_offset + codes * 255.0 * u_composite_scale, 0.0, 1.0);
    color = vec4(guns, 1.0);
  } else if (u_vector > 0.5) {
    // u and v are reconstructed separately and only then combined, so what
    // the bicubic filter interpolates is the wind vector rather than a speed:
    // two opposing 10 m/s cells read as the calm between them, which is what
    // the field does, instead of as a uniform 10 m/s.
    // A reserved code in either channel is no wind at all, not the fastest
    // wind the codebook can spell.
    bool missing = false;
    vec2 codes = sampleCodes(u_data, vec2(u, v), missing);
    if (missing) discard;
    if (u_mix > 0.0) {
      bool missingB = false;
      vec2 codesB = sampleCodes(u_data_b, vec2(u, v), missingB);
      if (missingB) discard;
      codes = mix(codes, codesB, u_mix);
    }
    vec2 wind = u_vector_offset + codes * 255.0 * u_vector_scale;
    if (pole >= 0) wind = mix(wind, poleWind(pole, longitude), polar);
    float speed = clamp(length(wind) / u_vector_max, 0.0, 1.0);
    color = texture(u_palette, vec2((speed * 255.0 + 0.5) / 256.0, 0.5));
  } else {
    bool missing = false;
    code = sampleCode(u_data, vec2(u, v), missing);
    if (missing) discard;
    if (u_mix > 0.0) {
      bool missingB = false;
      float codeB = sampleCode(u_data_b, vec2(u, v), missingB);
      if (missingB) discard;
      // A class field steps: halfway between two classes is a third.
      code = u_nearest > 1.5 ? (u_mix < 0.5 ? code : codeB) : mix(code, codeB, u_mix);
    }
    if (pole >= 0) {
      float poleA = pole == 0 ? u_pole_code.x : u_pole_code.y;
      float poleB = pole == 0 ? u_pole_code.z : u_pole_code.w;
      float poleCode = u_nearest > 1.5 ? (u_mix < 0.5 ? poleA : poleB) : mix(poleA, poleB, u_mix);
      // A nearest-cell field steps to the pole's value halfway, as it steps
      // between cells everywhere else.
      code = u_nearest > 0.5 ? (polar < 0.5 ? code : poleCode) : mix(code, poleCode, polar);
    }
#ifdef XUE_TERRAIN
    float lapse = u_lapse.x * demTrust(latitude);
    if (lapse > 0.0) code = clamp(code + lapse * lapseCodes(longitude, latitude, code), 0.0, u_lapse.z);
#endif
    color = u_phase > 0.5
      ? phaseColor(code, longitude, latitude)
      : texture(u_palette, vec2((code * 255.0 + 0.5) / 256.0, 0.5));
  }
  if (u_contour.x > 0.0) {
    // Codes mix linearly and the pressure family's codebooks are linear, so
    // dequantizing after the frame blend is the same as blending the values.
    float value = u_decode.x + code * 255.0 * u_decode.y;
    float gradient = fwidth(value);
    float lines = contourCoverage(value, gradient, u_contour.x, u_contour.z);
    lines = max(lines, contourCoverage(value, gradient, u_contour.y, u_contour.w));
    // Four is the length of the vec4 the named contours travel in; see
    // MAX_NAMED_CONTOURS.
    for (int index = 0; index < 4; index += 1) {
      if (float(index) >= u_contour_value_count) break;
      lines = max(
        lines,
        lineCoverage(abs(value - u_contour_values[index]), gradient, u_contour.w)
      );
    }
    color.a *= u_fill_alpha;
    color = mix(color, u_line_color, lines);
  }
  // The field covers the basemap's shadow layer, so it carries the shadows
  // itself.
  // A cap has no mask of its own (it lies past the Mercator square the mask
  // is cast over): it reads the rim's along its meridian, so a polar night
  // runs on to the pole rather than stopping at the rim.
  color.rgb *= mix(1.0, 1.0 - u_shadow_strength, 1.0 - sunlit(vec2(v_mercator.x, clamp(v_mercator.y, 0.0, 1.0))));
#ifdef XUE_TERRAIN
  // Over 3D terrain the field hides the hillshade beneath it, so it carries
  // the relief itself, where the DEM has any.
  color.rgb = min(color.rgb * mix(SURFACE_LEVEL_SHADE, surfaceShade(v_dem), demTrust(latitude)), vec3(1.0));
#endif
  out_color = vec4(color.rgb * color.a, color.a);
}`;

/** How many particular contours one level may name; the shader holds them in
 * a vec4 because two (the 5880 / 5840 pair at 500 hPa) is what a chart wants
 * and a loop over a texture would cost far more than it bought. */
export const MAX_NAMED_CONTOURS = 4;

/** The widest half-kernel the smoothing pass compiles, in cells: three
 * standard deviations of the widest smoothing a level asks for. */
export const MAX_SMOOTHING_RADIUS = 9;

// The smoothing pass: one axis of a separable Gaussian over a plane, drawn
// with the viewport set to the plane's own size so every fragment is one
// texel. The quad it draws is the same one the map pass uses; clip space
// keeps the [0, 1] part.
export const SMOOTH_VERTEX_SHADER = `#version 300 es
in vec2 a_position;
void main() {
  gl_Position = vec4(a_position * 2.0 - 1.0, 0.0, 1.0);
}`;

export const SMOOTH_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_source;
uniform vec2 u_size;
// The direction of this pass in texels: (1, 0) then (0, 1).
uniform vec2 u_axis;
uniform float u_wrap;
uniform vec4 u_cover;
// Gaussian weights by distance from the center, u_radius of them in use.
uniform int u_radius;
uniform float u_weights[${MAX_SMOOTHING_RADIUS + 1}];
out vec4 out_color;

float fetchCode(vec2 texel) {
  return dot(texture(u_source, texel).rg, vec2(1.0, 1.0 / 255.0));
}

// Whether a tap lands on real data: inside the grid (past the poles, or past
// the edge of a cropped grid, there is nothing) and inside the coverage box,
// tested on the wrapped coordinate exactly as the map pass tests it.
bool covered(vec2 uv) {
  if (uv.y < 0.0 || uv.y > 1.0) return false;
  if (u_wrap < 0.5 && (uv.x < 0.0 || uv.x > 1.0)) return false;
  float cu = u_wrap > 0.5 ? fract(uv.x) : uv.x;
  bool coveredU = u_cover.x <= u_cover.y
    ? (cu >= u_cover.x && cu <= u_cover.y)
    : (cu >= u_cover.x || cu <= u_cover.y);
  return coveredU && uv.y >= u_cover.z && uv.y <= u_cover.w;
}

// A code in [0, 1] as sixteen fixed-point bits across two channels: the
// whole codes in red, the fraction of one in green. Reading it back is the
// same dot product the map pass applies to every plane.
vec2 pack(float code) {
  float scaled = clamp(code, 0.0, 1.0) * 255.0;
  float whole = floor(scaled);
  return vec2(whole / 255.0, scaled - whole);
}

void main() {
  vec2 texel = floor(gl_FragCoord.xy);
  float sum = 0.0;
  float weight = 0.0;
  for (int offset = -${MAX_SMOOTHING_RADIUS}; offset <= ${MAX_SMOOTHING_RADIUS}; offset += 1) {
    if (abs(offset) > u_radius) continue;
    vec2 uv = (texel + float(offset) * u_axis + 0.5) / u_size;
    if (!covered(uv)) continue;
    float w = u_weights[abs(offset)];
    sum += w * fetchCode(uv);
    weight += w;
  }
  // Renormalising by the weight that landed makes the mean one-sided at an
  // edge instead of pulling it toward whatever lies beyond. A texel outside
  // the coverage gathers nothing and is discarded by the map pass anyway.
  out_color = vec4(pack(weight > 0.0 ? sum / weight : 0.0), 0.0, 1.0);
}`;

/** Contour drawing for one variable, all of it in the variable's own physical
 * unit. Widths are half-widths in device pixels. */
export interface ContourStyle {
  /** Dequantization: `value = offset + code * scale`, straight off the
   * bundle's linear codebook. */
  offset: number;
  scale: number;
  /** Ordinary contour interval; 0 turns contour drawing off entirely. */
  interval: number;
  /** A regular sub-family drawn heavier (every 20 hPa on a surface chart), or
   * 0 for none. */
  emphasisInterval: number;
  /** Particular contours drawn heavier, at most MAX_NAMED_CONTOURS of them. */
  values: readonly number[];
  lineWidth: number;
  emphasisWidth: number;
  lineColor: readonly [number, number, number, number];
  /** Opacity of the palette fill beneath the lines; 0 draws lines alone. */
  fillAlpha: number;
  /** Standard deviation, in grid cells, of the Gaussian the plane is
   * smoothed with before contouring; 0 contours the raw codes. */
  smoothing: number;
}

/** What `setPhase` paints the precipitation by. */
export interface PhaseOverlay {
  field: PhaseField;
  /** `buildPhasePalette`. */
  palette: Uint8Array;
  /** The freezing rain zone's outline and hatch. */
  ink: readonly [number, number, number, number];
}

/** A two-channel field drawn as its magnitude: the 10 m wind, whose plane
 * carries the u codes in red and the v codes in green. Each channel has its
 * own linear codebook, and `maxMagnitude` is the value the palette's last
 * entry stands for — the palette is indexed by magnitude / maxMagnitude
 * rather than by code, so it is a ramp in the field's own unit. */
export interface VectorField {
  /** Dequantization per channel: `value = offset + code * scale`, straight
   * off each component's linear codebook. */
  offset: readonly [number, number];
  scale: readonly [number, number];
  /** The reserved no-data code (the same in both channels); a cell carrying
   * it in either is not painted. */
  nodataCode: number;
  maxMagnitude: number;
}

/** A three-gun colour composite drawn as itself: the Dust RGB, whose frame
 * is the red, green and blue guns as three planes, each with its own
 * linear codebook. The shader clamps each dequantized gun to [0, 1] and
 * paints the colour; the codebooks' bottom code is no data in every gun. */
export interface CompositeField {
  /** Dequantization per gun: `value = offset + code * scale`, straight off
   * each gun's linear codebook. */
  offset: readonly [number, number, number];
  scale: readonly [number, number, number];
}

/** The two textures one frame slot owns, and what each currently holds. The
 * raw plane is what the decoder produced; the smoothed one is derived from
 * it by the prerender pass, and is only as current as its bookkeeping says. */
interface FrameSlot {
  raw: WebGLTexture;
  smooth: WebGLTexture;
  /** The green and blue guns of a composite frame, R8 each; `raw` holds
   * the red. Allocated with the slot, filled only in composite mode. */
  guns: [WebGLTexture, WebGLTexture];
  /** Plane uploaded to `raw` (the first of a composite's three), compared
   * by identity so redundant per-rAF uploads are skipped during blend
   * sweeps. */
  plane: Uint8Array | null;
  /** The three planes a composite frame was uploaded from, or null. */
  planes: readonly Uint8Array[] | null;
  /** Plane `smooth` was built from, and the coverage and kernel it was built
   * with; a mismatch on either means the pass has to run again. */
  smoothedPlane: Uint8Array | null;
  smoothedKey: string;
  /** The poles last worked out from `plane` (polar.ts), and under what
   * coverage, mode and rings. */
  poles: { plane: Uint8Array; key: string; value: PlanePoles } | null;
}

/** A Gaussian's weights out to three standard deviations, unnormalised: the
 * pass divides by the weight that actually lands. */
export function gaussianWeights(sigma: number): number[] {
  const radius = Math.min(MAX_SMOOTHING_RADIUS, Math.ceil(3 * sigma));
  const weights: number[] = [];
  for (let offset = 0; offset <= radius; offset += 1) {
    weights.push(Math.exp(-(offset * offset) / (2 * sigma * sigma)));
  }
  return weights;
}

/** A side of a vertical split of the screen, at `x` CSS pixels from the
 * map's left edge. */
export interface ScreenClip {
  x: number;
  keep: "left" | "right";
}

/** What one frame is handed to the layer as: one plane of codes (two
 * channels interleaved for a vector field), or a composite's three guns as
 * the three planes the decoder produced. */
export type FramePlanes = Uint8Array | readonly Uint8Array[];

/** Borrowed scalar textures for layers that colour geometry by the field.
 * They remain owned by the field and must never be changed or deleted.
 * `mix` is already stepped for a class field, so a consumer blends `a` and
 * `b` the same way whatever the sampling. */
export interface ScalarColorTextures {
  a: WebGLTexture;
  b: WebGLTexture;
  palette: WebGLTexture;
  form: GridForm;
  table: { texture: WebGLTexture; box: GridTable["box"]; cone: GridTable["cone"] } | null;
  size: readonly [number, number];
  wraps: boolean;
  mix: number;
  coverage: CoverageBox;
  /** The clips the field itself is drawn with. */
  domain: LambertDomain | null;
  band: LongitudeBand | null;
}

/** The plane a frame's identity is read from: the first gun of a
 * composite, the plane itself otherwise. */
function firstPlane(planes: FramePlanes): Uint8Array | null {
  return planes instanceof Uint8Array ? planes : (planes[0] ?? null);
}

export class ForecastLayer implements CustomLayerInterface {
  readonly type = "custom" as const;
  readonly renderingMode = "2d" as const;

  private map: MaplibreMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vertexArray: WebGLVertexArrayObject | null = null;
  /** Slot A carries the displayed frame, slot B the following one. */
  private slots: [FrameSlot, FrameSlot] | null = null;
  private paletteTexture: WebGLTexture | null = null;
  private phase: PhaseOverlay | null = null;
  private phaseWeightsTexture: WebGLTexture | null = null;
  private phasePaletteTexture: WebGLTexture | null = null;
  private phaseUploaded: PhaseField | null = null;
  private phaseWeightsSize: readonly [number, number] = [0, 0];
  private phasePaletteUploaded: Uint8Array | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  /** The map pass compiled per projection variant and terrain mode, since
   * MapLibre's prelude differs between them (projection.ts). */
  private surfacePrograms = new Map<
    string,
    { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> }
  >();
  /** Pole-to-pole mesh of one world copy for the globe, the one quad the
   * plane needs (its projection is linear, so two triangles are exact and
   * a software rasteriser is spared a hundred thousand more), and the mesh
   * one terrain tile is drawn with: positions in the unit square plus
   * indices, all three. */
  private worldMesh: { vertexArray: WebGLVertexArrayObject; count: number } | null = null;
  private planeMesh: { vertexArray: WebGLVertexArrayObject; count: number } | null = null;
  private tileMesh: { vertexArray: WebGLVertexArrayObject; count: number; size: number; runs: TileMesh } | null = null;
  private demSampler: WebGLSampler | null = null;
  /** The shadow mask as this layer last uploaded it (its version), or a
   * white texel while there is none. */
  private shadowTexture: WebGLTexture | null = null;
  private shadowVersion = -1;
  /** Altitude correction over the relief: its inputs, and the orography
   * texture they are uploaded to. */
  private lapse: LapseCorrection | null = null;
  private orographyTexture: WebGLTexture | null = null;
  private columnTextures: WebGLTexture[] = [];
  private uploadedColumn: ColumnWindow | null = null;
  private uploadedOrography: Uint8Array | null = null;
  // The smoothing pass: its program, the texture the horizontal pass writes
  // and the vertical one reads, and the framebuffer both draw through.
  private smoothProgram: WebGLProgram | null = null;
  private smoothUniforms: Record<string, WebGLUniformLocation | null> = {};
  private scratchTexture: WebGLTexture | null = null;
  private framebuffer: WebGLFramebuffer | null = null;
  /** Grid size the smoothed and scratch textures were last allocated for. */
  private smoothSize: [number, number] = [0, 0];
  private mixWeight = 0;
  /** The part of the texture the displayed plane actually filled. */
  private coverage: CoverageBox = WHOLE_PLANE_COVERAGE;
  /** Contour drawing, off by default: a filled field draws no contours. */
  private contours: ContourStyle | null = null;
  private floorNoData = false;
  private sampling: Sampling = "smooth";
  /** Magnitude mode, off by default: a plane is one code per cell unless a
   * vector field says otherwise. */
  private vector: VectorField | null = null;
  /** Composite mode, off by default: three guns per cell, drawn as colour. */
  private composite: CompositeField | null = null;

  private width = 0;
  private height = 0;
  private form: GridForm = { first: [0, 0], step: [1, 1], cone: [0, 0, 0, 0] };
  private gridTable: GridTable | null = null;
  private gridTableTexture: WebGLTexture | null = null;
  private gridTableUploaded: GridTable | null = null;
  /** The size of a cell in degrees, for what scales with it on screen. */
  private cellDegrees = 0.25;
  /** Whether the columns cover the full 360 degrees. Drives both the
   * horizontal texture wrap mode and the shader's out-of-grid clip. */
  private wraps = true;
  /** The model's own footprint, when a resampled grid extends past it (domain.ts);
   * the shader draws nothing outside. */
  private domain: LambertDomain | null = null;
  /** The longitudes the layer draws in, or null for all of them. */
  private band: LongitudeBand | null = null;
  /** The side of the screen the layer draws in, or null for all of it. */
  private screenClip: ScreenClip | null = null;
  private hasFrame = false;
  /** Hidden while no weather layer is on screen. */
  private visible = true;
  private suppressed = false;

  // Pending state survives context loss and is re-applied in onAdd.
  private pendingPlaneA: FramePlanes | null = null;
  private pendingPlaneB: FramePlanes | null = null;
  private pendingPalette: Uint8Array | null = null;

  /** One instance per raster slot on the map — the filled field and the
   * contour lines are two planes from two bundles — so the MapLibre layer
   * id is the caller's to name. */
  constructor(
    private readonly onUnsupported: (message: string) => void,
    readonly id: string = "forecast-plane",
  ) {}

  configureGrid(metadata: BundleMetadata): void {
    const grid = geoGrid(metadata);
    this.width = grid.width;
    this.height = grid.height;
    this.form = gridForm(grid);
    this.gridTable = grid.projection ? gridTable(grid) : null;
    this.gridTableUploaded = null;
    this.cellDegrees = gridMapFor(grid).nominalStepDegrees();
    this.wraps = grid.wraps;
    this.hasFrame = false;
    // Texture dimensions changed; every plane must be re-uploaded.
    this.forgetPlanes();
    this.coverage = WHOLE_PLANE_COVERAGE;
    this.pendingPlaneA = null;
    this.pendingPlaneB = null;
    this.mixWeight = 0;
  }

  /** Correct a near-surface temperature for altitude over the 3D relief, or
   * stop (null). Applies only on the terrain path, faded in by zoom. */
  setLapseCorrection(lapse: LapseCorrection | null): void {
    if (this.lapse === lapse) return;
    this.lapse = lapse;
    this.uploadOrography();
    this.uploadColumn();
    this.map?.triggerRepaint();
  }

  private uploadColumn(): void {
    const gl = this.gl;
    const column = this.lapse?.column ?? null;
    if (!gl || !column || this.uploadedColumn === column) return;
    const { width, height } = column.grid;
    if ([column.a, column.b, column.c].some((plane) => plane.length !== width * height * 4)) return;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const [index, plane] of [column.a, column.b, column.c].entries()) {
      if (!this.columnTextures[index]) this.columnTextures[index] = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.columnTextures[index]!);
      // Read with texelFetch, so no filter applies (a float texture is not
      // filterable without an extension anyway); nearest keeps it complete.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, plane);
    }
    this.uploadedColumn = column;
  }

  private emptyColumn: WebGLTexture | null = null;

  /** One float texel, what the column samplers hold while unused. */
  private emptyColumnTexture(gl: WebGL2RenderingContext): WebGLTexture {
    if (this.emptyColumn) return this.emptyColumn;
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
    this.emptyColumn = texture;
    return texture;
  }

  private uploadOrography(): void {
    const gl = this.gl;
    const lapse = this.lapse;
    if (!gl || !lapse || this.uploadedOrography === lapse.orography) return;
    if (lapse.orography.length !== lapse.grid.width * lapse.grid.height) return;
    if (!this.orographyTexture) this.orographyTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.orographyTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, lapse.grid.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      lapse.grid.width,
      lapse.grid.height,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      lapse.orography,
    );
    this.uploadedOrography = lapse.orography;
  }

  /** Clip to a regional model's own footprint, or to nothing but the grid. */
  setDomain(domain: LambertDomain | null): void {
    if (this.domain === domain) return;
    this.domain = domain;
    this.map?.triggerRepaint();
  }

  /** Clip to a band of longitude — a mosaic member's share of the globe —
   * or to none. */
  setBand(band: LongitudeBand | null): void {
    if (this.band === band) return;
    if (this.band && band && this.band.start === band.start && this.band.width === band.width) return;
    this.band = band;
    this.map?.triggerRepaint();
  }

  /** Clip to one side of a vertical split of the screen — a swipe
   * comparison's — or to none. */
  setScreenClip(clip: ScreenClip | null): void {
    const was = this.screenClip;
    if (was === clip || (was && clip && was.x === clip.x && was.keep === clip.keep)) return;
    this.screenClip = clip;
    this.map?.triggerRepaint();
  }

  onAdd(map: MaplibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (!(gl instanceof WebGL2RenderingContext)) {
      this.onUnsupported(t("webglUnavailable"));
      return;
    }
    this.map = map;
    this.gl = gl;
    this.surfacePrograms.clear();
    this.worldMesh = { ...uploadMesh(gl, worldMesh(WORLD_MESH_COLUMNS, WORLD_MESH_ROWS)) };
    this.planeMesh = uploadMesh(gl, gridMesh(1, 1));
    this.tileMesh = null;
    this.demSampler = createLinearSampler(gl);
    this.shadowTexture = null;
    this.shadowVersion = -1;
    this.orographyTexture = null;
    this.columnTextures = [];
    this.emptyColumn = null;
    this.uploadedColumn = null;
    this.uploadedOrography = null;
    this.uploadOrography();
    this.uploadColumn();
    this.program = null;
    const smooth = sharedProgramInfo(
      gl,
      SMOOTH_VERTEX_SHADER,
      SMOOTH_FRAGMENT_SHADER,
      SMOOTH_UNIFORM_NAMES,
      POSITION_ATTRIBUTES,
    );
    this.smoothProgram = smooth.program;
    this.smoothUniforms = smooth.uniforms;

    // The smoothing pass draws one quad; its clip space keeps the [0, 1]
    // part. (The map pass draws the meshes above.)
    this.vertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.vertexArray);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 0, 2, 0, -1, 1, -1, 1, 2, 0, 2, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(POSITION_ATTRIBUTE);
    gl.vertexAttribPointer(POSITION_ATTRIBUTE, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.slots = [this.createSlot(gl), this.createSlot(gl)];
    this.scratchTexture = this.createDataTexture(gl);
    this.framebuffer = gl.createFramebuffer();
    this.smoothSize = [0, 0];
    this.paletteTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    this.phaseWeightsTexture = this.createPhaseTexture(gl);
    this.phasePaletteTexture = this.createPhaseTexture(gl);
    this.phaseUploaded = null;
    this.phasePaletteUploaded = null;
    this.phaseWeightsSize = [0, 0];

    this.hasFrame = false;
    if (this.pendingPalette) this.setPalette(this.pendingPalette);
    if (this.pendingPlaneA) {
      this.setBlend(this.pendingPlaneA, this.pendingPlaneB, this.mixWeight, this.coverage);
    }
  }

  private createSlot(gl: WebGL2RenderingContext): FrameSlot {
    return {
      raw: this.createDataTexture(gl),
      smooth: this.createDataTexture(gl),
      guns: [this.createDataTexture(gl), this.createDataTexture(gl)],
      plane: null,
      planes: null,
      smoothedPlane: null,
      smoothedKey: "",
      poles: null,
    };
  }

  /** Forget what the slots hold, so every plane is uploaded and smoothed
   * afresh: after a grid change, and after the context comes back. */
  private forgetPlanes(): void {
    for (const slot of this.slots ?? []) {
      slot.plane = null;
      slot.planes = null;
      slot.smoothedPlane = null;
      slot.smoothedKey = "";
      slot.poles = null;
    }
  }

  private createDataTexture(gl: WebGL2RenderingContext): WebGLTexture {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // A global grid's columns cover the full 360 degrees, so REPEAT blends
    // across the antimeridian; a cropped grid's do not, and uploadPlane
    // switches S to CLAMP_TO_EDGE for it. Rows end at the poles either way,
    // so T always clamps.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return texture;
  }

  onRemove(): void {
    this.gl = null;
    this.map = null;
    this.program = null;
    this.surfacePrograms.clear();
    this.worldMesh = null;
    this.planeMesh = null;
    this.tileMesh = null;
    this.demSampler = null;
    this.shadowTexture = null;
    this.gridTableTexture = null;
    this.gridTableUploaded = null;
    this.orographyTexture = null;
    this.columnTextures = [];
    this.emptyColumn = null;
    this.uploadedColumn = null;
    this.uploadedOrography = null;
    this.smoothProgram = null;
    this.slots = null;
    this.scratchTexture = null;
    this.framebuffer = null;
    this.paletteTexture = null;
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.map?.triggerRepaint();
  }

  /** Hold the field off screen whatever its slot says: the single-site
   * radar draws one radar alone over the basemap, and the slot's own
   * show/hide keeps running underneath so letting go is instant. */
  setSuppressed(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    this.map?.triggerRepaint();
  }

  /** Upload a palette (256x1 RGBA). */
  setPalette(palette: Uint8Array): void {
    this.pendingPalette = palette;
    const gl = this.gl;
    if (!gl || !this.paletteTexture) return;
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, palette);
    this.map?.triggerRepaint();
  }

  /** Paint this plane's codes by phase, or pass null for the one palette.
   * Uploaded when next drawn, so a frame that is replaced before the map
   * repaints costs nothing. */
  setPhase(phase: PhaseOverlay | null): void {
    this.phase = phase;
    this.phaseUploaded = null;
    this.map?.triggerRepaint();
  }

  private createPhaseTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return texture;
  }

  /** The phase's textures, as of what `setPhase` last said. MapLibre leaves
   * premultiplied unpacking on after its own images, which would empty every
   * weight of a cell whose alpha channel, the ice pellets, is zero. */
  private uploadPhase(gl: WebGL2RenderingContext): void {
    const phase = this.phase;
    if (!phase) return;
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) as boolean;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.phasePaletteUploaded !== phase.palette) {
      gl.bindTexture(gl.TEXTURE_2D, this.phasePaletteTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        256,
        phase.palette.length / (256 * 4),
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        phase.palette,
      );
      this.phasePaletteUploaded = phase.palette;
    }
    if (this.phaseUploaded !== phase.field) {
      const { grid, weights } = phase.field;
      gl.bindTexture(gl.TEXTURE_2D, this.phaseWeightsTexture);
      // Every frame step lands here: the storage is allocated once a grid.
      if (this.phaseWeightsSize[0] === grid.width && this.phaseWeightsSize[1] === grid.height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, grid.width, grid.height, gl.RGBA, gl.UNSIGNED_BYTE, weights);
      } else {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, grid.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, grid.width, grid.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, weights);
        this.phaseWeightsSize = [grid.width, grid.height];
      }
      this.phaseUploaded = phase.field;
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  }

  /** The projected metres a Lambert grid's raster reads (`GRID_TABLE_GLSL`). A
   * regular grid leaves the cone at zero, which `tableCell` never matches. */
  private bindGridTable(gl: WebGL2RenderingContext): void {
    const table = this.gridTable;
    gl.activeTexture(gl.TEXTURE0 + GRID_TABLE_TEXTURE_UNIT);
    if (!this.gridTableTexture) {
      this.gridTableTexture = gl.createTexture();
      this.gridTableUploaded = null;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.gridTableTexture);
    if (table && this.gridTableUploaded !== table) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, table.width, table.height, 0, gl.RG, gl.FLOAT, table.data);
      this.gridTableUploaded = table;
    }
    gl.uniform1i(this.uniforms.u_grid_table!, GRID_TABLE_TEXTURE_UNIT);
    const cone = table?.cone ?? [0, 0, 0, 0];
    gl.uniform4f(this.uniforms.u_grid_table_cone!, cone[0], cone[1], cone[2], cone[3]);
    if (table) gl.uniform4f(this.uniforms.u_grid_table_box!, table.box[0], table.box[1], table.box[2], table.box[3]);
  }

  /** The phase's uniforms and samplers. The samplers are bound whatever the
   * mode, for the same reason the guns are. */
  private bindPhase(gl: WebGL2RenderingContext): void {
    this.uploadPhase(gl);
    const phase = this.phase;
    gl.uniform1f(this.uniforms.u_phase!, phase ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0 + PHASE_WEIGHTS_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.phaseWeightsTexture);
    gl.uniform1i(this.uniforms.u_phase_weights!, PHASE_WEIGHTS_TEXTURE_UNIT);
    gl.activeTexture(gl.TEXTURE0 + PHASE_PALETTE_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.phasePaletteTexture);
    gl.uniform1i(this.uniforms.u_phase_palette!, PHASE_PALETTE_TEXTURE_UNIT);
    if (!phase) return;
    const { grid } = phase.field;
    const form = gridForm(grid);
    gl.uniform2f(this.uniforms.u_phase_first!, form.first[0], form.first[1]);
    gl.uniform2f(this.uniforms.u_phase_step!, form.step[0], form.step[1]);
    gl.uniform4f(this.uniforms.u_phase_cone!, form.cone[0], form.cone[1], form.cone[2], form.cone[3]);
    gl.uniform2f(this.uniforms.u_phase_size!, grid.width, grid.height);
    gl.uniform4f(this.uniforms.u_phase_ink!, phase.ink[0], phase.ink[1], phase.ink[2], phase.ink[3]);
    gl.uniform1f(this.uniforms.u_phase_px!, window.devicePixelRatio || 1);
  }

  /** Draw this plane as contour lines instead of (or over) a filled field,
   * or pass null to go back to plain fill. The style carries the variable's
   * own dequantization, so the layer never needs the bundle metadata for it.
   */
  setContours(style: ContourStyle | null): void {
    this.contours = style;
    this.map?.triggerRepaint();
  }

  /** Whether the codebook's bottom code is no data rather than a value
   * (`VariableSpec.floorIsNoData`): a sample next to such a cell is then
   * not painted rather than reconstructed through every colour below its
   * neighbour. Off for every field whose 0 is a value. */
  setFloorNoData(flag: boolean): void {
    if (this.floorNoData === flag) return;
    this.floorNoData = flag;
    this.map?.triggerRepaint();
  }

  /** How a scalar field is reconstructed between cell centres
   * (`VariableSpec.sampling`): bicubic for a model field, the nearest
   * cell for a river network, and the nearest cell stepped between frames
   * for a class field. The vector and composite modes always filter. */
  setSampling(mode: Sampling): void {
    if (this.sampling === mode) return;
    this.sampling = mode;
    this.map?.triggerRepaint();
  }

  /** Draw planes as the magnitude of two interleaved channels instead of as
   * single codes, or pass null to go back to the scalar path. The mode
   * changes the data texture's format, so the slots forget what they hold:
   * the caller feeds the next plane in the new shape.
   *
   * Between the two calls there is nothing valid to draw — an RG plane read
   * as R8 is half a world of noise — so the layer holds its fire until that
   * plane arrives, the same as it does before the first frame of a session. */
  setVectorField(field: VectorField | null): void {
    if (this.vector === field) return;
    const before = this.textureFormat();
    this.vector = field;
    if (field) this.composite = null;
    this.noteFormatChange(before);
    this.map?.triggerRepaint();
  }

  /** Draw planes as three colour guns instead of as single codes, or pass
   * null to go back to the scalar path. As with `setVectorField`, the data
   * texture's format changes, so the slots forget what they hold and the
   * layer holds its fire until a plane in the new shape arrives. */
  setCompositeField(field: CompositeField | null): void {
    if (this.composite === field) return;
    const before = this.textureFormat();
    this.composite = field;
    if (field) this.vector = null;
    this.noteFormatChange(before);
    this.map?.triggerRepaint();
  }

  /** Bytes per cell the data texture takes in the current mode. */
  private textureFormat(): 1 | 2 | 3 {
    return this.composite ? 3 : this.vector ? 2 : 1;
  }

  private noteFormatChange(before: 1 | 2 | 3): void {
    if (this.textureFormat() === before) return;
    this.forgetPlanes();
    this.hasFrame = false;
  }

  /** Show a single frame (slot A, blend weight 0). Interleaved RG bytes
   * while a vector field is set, the three guns as three planes while a
   * composite is, one code per cell otherwise. */
  setFrame(plane: FramePlanes, coverage: CoverageBox = WHOLE_PLANE_COVERAGE): void {
    this.setBlend(plane, null, 0, coverage);
  }

  /** Share the scalar field already on the GPU, including its frame blend.
   * `null` when there is no scalar fill to borrow (a vector or composite
   * field, or the fill hidden): the caller uses its own colours. `"pending"`
   * while a new grid has no frame or its projection table is not uploaded:
   * the caller leaves its marks unpainted rather than show stale colours. */
  scalarColorTextures(): ScalarColorTextures | "pending" | null {
    if (!this.visible || this.suppressed || this.vector || this.composite) return null;
    if (!this.hasFrame || !this.slots || !this.paletteTexture) return "pending";
    if (this.gridTable && (!this.gridTableTexture || this.gridTableUploaded !== this.gridTable)) return "pending";
    // A class field steps at the midpoint between frames, as the fill does
    // (u_nearest > 1.5): a blend of two classes' codes would be a third class.
    const classes = this.sampling === "classes";
    const second = this.mixWeight > 0 && (!classes || this.mixWeight >= 0.5);
    return {
      a: classes && second ? this.slots[1].raw : this.slots[0].raw,
      b: second ? this.slots[1].raw : this.slots[0].raw,
      palette: this.paletteTexture,
      form: this.form,
      table: this.gridTable
        ? { texture: this.gridTableTexture!, box: this.gridTable.box, cone: this.gridTable.cone }
        : null,
      size: [this.width, this.height],
      wraps: this.wraps,
      mix: classes ? 0 : this.mixWeight,
      coverage: this.coverage,
      domain: this.domain,
      band: this.band,
    };
  }

  /** Show `mix`-weighted blend between plane A (slot A) and plane B (slot B).
   * Uploads are skipped when a slot already holds the given plane, so calling
   * this every animation frame with a sweeping weight is cheap. */
  setBlend(
    planeA: FramePlanes,
    planeB: FramePlanes | null,
    mix: number,
    coverage: CoverageBox = WHOLE_PLANE_COVERAGE,
  ): void {
    this.pendingPlaneA = planeA;
    this.pendingPlaneB = planeB;
    this.mixWeight = planeB ? Math.min(1, Math.max(0, mix)) : 0;
    this.coverage = coverage;
    const gl = this.gl;
    if (!gl || !this.slots || !this.width || !this.height) return;
    // A frame step promotes the upcoming plane to the current one; swap the
    // slots so the promotion costs a pointer flip, not a re-upload of
    // megabytes of texels (and a re-smoothing) inside one animation frame.
    const first = firstPlane(planeA);
    if (first && this.slots[0].plane !== first && this.slots[1].plane === first) {
      this.slots = [this.slots[1], this.slots[0]];
    }
    this.uploadPlane(gl, this.slots[0], planeA);
    if (planeB) this.uploadPlane(gl, this.slots[1], planeB);
    this.hasFrame = true;
    this.map?.triggerRepaint();
  }

  private uploadPlane(gl: WebGL2RenderingContext, slot: FrameSlot, planes: FramePlanes): void {
    if (!(planes instanceof Uint8Array)) {
      // A composite's guns: three R8 uploads straight from the decoder's
      // planes. Interleaving them on the CPU cost a pass over 27 MB per
      // frame of a full satellite disk; the shader reads three textures
      // instead. The same three planes are already up when each is the
      // one uploaded before.
      if (
        slot.planes &&
        slot.planes.length === planes.length &&
        slot.planes.every((plane, at) => plane === planes[at])
      ) {
        return;
      }
      const targets = [slot.raw, slot.guns[0], slot.guns[1]];
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (const [at, plane] of planes.slice(0, 3).entries()) {
        gl.bindTexture(gl.TEXTURE_2D, targets[at]!);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.width, this.height, 0, gl.RED, gl.UNSIGNED_BYTE, plane);
      }
      slot.plane = planes[0] ?? null;
      slot.planes = [...planes];
      return;
    }
    if (slot.plane === planes && slot.planes === null) return;
    if (this.composite) {
      // The shader reads a composite's guns from three textures; one
      // interleaved plane would leave two of them stale.
      throw new Error("a composite frame is three planes, one per gun");
    }
    gl.bindTexture(gl.TEXTURE_2D, slot.raw);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    // Two bytes per cell in magnitude mode (u, v), one otherwise.
    const [internal, format] = this.vector ? [gl.RG8, gl.RG] : [gl.R8, gl.RED];
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, this.width, this.height, 0, format, gl.UNSIGNED_BYTE, planes);
    slot.plane = planes;
    slot.planes = null;
  }

  /** What the smoothing pass would be built from right now, or null when
   * contours are off or unsmoothed. Coverage is part of it because the
   * kernel is renormalised against the box: a plane re-covered by a wider
   * decode has different edges. */
  private smoothingKey(): string | null {
    const sigma = this.contours?.smoothing ?? 0;
    if (!this.contours || this.contours.interval <= 0 || sigma <= 0) return null;
    const box = this.coverage;
    return `${sigma}|${box.uStart},${box.uEnd},${box.vStart},${box.vEnd}`;
  }

  /** The smoothing pass, run by the map before the layers draw. It costs one
   * plane-sized draw per axis per slot, and only for a slot whose raw plane
   * (or coverage, or kernel) changed since it last ran, which during
   * playback is one slot per frame step. */
  prerender(gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (!(gl instanceof WebGL2RenderingContext)) return;
    if (!this.visible || !this.hasFrame || !this.slots || !this.smoothProgram || !this.framebuffer) return;
    const key = this.smoothingKey();
    if (key === null) return;
    const stale = this.slots.filter(
      (slot) => slot.plane && (slot.smoothedPlane !== slot.plane || slot.smoothedKey !== key),
    );
    if (stale.length === 0) return;

    if (this.smoothSize[0] !== this.width || this.smoothSize[1] !== this.height) {
      for (const texture of [this.scratchTexture!, this.slots[0].smooth, this.slots[1].smooth]) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, this.width, this.height, 0, gl.RG, gl.UNSIGNED_BYTE, null);
      }
      this.smoothSize = [this.width, this.height];
    }

    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.useProgram(this.smoothProgram);
    gl.bindVertexArray(this.vertexArray);
    const weights = gaussianWeights(this.contours!.smoothing);
    gl.uniform2f(this.smoothUniforms.u_size!, this.width, this.height);
    gl.uniform1f(this.smoothUniforms.u_wrap!, this.wraps ? 1 : 0);
    gl.uniform4f(
      this.smoothUniforms.u_cover!,
      this.coverage.uStart,
      this.coverage.uEnd,
      this.coverage.vStart,
      this.coverage.vEnd,
    );
    gl.uniform1i(this.smoothUniforms.u_radius!, weights.length - 1);
    const padded = new Float32Array(MAX_SMOOTHING_RADIUS + 1);
    padded.set(weights);
    gl.uniform1fv(this.smoothUniforms.u_weights!, padded);
    gl.uniform1i(this.smoothUniforms.u_source!, 0);
    gl.activeTexture(gl.TEXTURE0);
    for (const slot of stale) {
      // Rows first into the scratch texture, then columns into the slot's own.
      for (const [source, target, axis] of [
        [slot.raw, this.scratchTexture!, [1, 0]],
        [this.scratchTexture!, slot.smooth, [0, 1]],
      ] as const) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
        gl.bindTexture(gl.TEXTURE_2D, source);
        gl.uniform2f(this.smoothUniforms.u_axis!, axis[0], axis[1]);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      slot.smoothedPlane = slot.plane;
      slot.smoothedKey = key;
    }
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.viewport(previousViewport[0]!, previousViewport[1]!, previousViewport[2]!, previousViewport[3]!);
  }

  /** The polar gap's uniforms (polar.ts). An end is on only where it is a
   * ring around its pole with a value there in every slot the frame shows;
   * a composite, a regional grid, or a ring not yet decoded keeps the gap
   * empty, as before. */
  private bindPoles(gl: WebGL2RenderingContext): void {
    const slots = this.slots!;
    const rings = this.composite ? NO_POLAR_RINGS : polarRings(this.form, this.width, this.height, this.wraps);
    const a = this.slotPoles(slots[0], rings);
    const b = slots[1].plane && this.mixWeight > 0 ? this.slotPoles(slots[1], rings) : a;
    const on = (end: keyof PlanePoles) => a[end] !== null && b[end] !== null;
    const code = (value: PlanePoles["north"]) => (typeof value === "number" ? value : 0);
    const wind = (value: PlanePoles["north"]): readonly [number, number] => (Array.isArray(value) ? value : [0, 0]);
    gl.uniform2f(this.uniforms.u_pole_on!, on("north") ? 1 : 0, on("south") ? 1 : 0);
    gl.uniform2f(this.uniforms.u_pole_v!, rings.northV, rings.southV);
    gl.uniform4f(this.uniforms.u_pole_code!, code(a.north), code(a.south), code(b.north), code(b.south));
    for (const [name, poles] of [
      ["u_pole_wind_a", a],
      ["u_pole_wind_b", b],
    ] as const) {
      const [nx, ny] = wind(poles.north);
      const [sx, sy] = wind(poles.south);
      gl.uniform4f(this.uniforms[name]!, nx, ny, sx, sy);
    }
  }

  /** One slot's poles, worked out again only when its plane, the coverage,
   * the mode or the rings changed: a row of codes per pole, per frame step. */
  private slotPoles(slot: FrameSlot, rings: PolarRings): PlanePoles {
    const none: PlanePoles = { north: null, south: null };
    const plane = slot.plane;
    if (!plane || slot.planes || (rings.northRow < 0 && rings.southRow < 0)) return none;
    const vector = this.vector;
    const mode = vector
      ? ({ kind: "vector", field: vector } as const)
      : ({ kind: "scalar", classes: this.sampling === "classes", floorNoData: this.floorNoData } as const);
    const box = this.coverage;
    const key = [
      box.uStart,
      box.uEnd,
      box.vStart,
      box.vEnd,
      rings.northRow,
      rings.southRow,
      vector ? `v${vector.offset}|${vector.scale}|${vector.nodataCode}` : `s${this.sampling}|${this.floorNoData}`,
    ].join(",");
    if (slot.poles?.plane === plane && slot.poles.key === key) return slot.poles.value;
    const value = planePoles(plane, rings, this.width, this.height, box, this.form, mode);
    slot.poles = { plane, key, value };
    return value;
  }

  /** The map pass for this frame's projection, compiled on first use by
   * whichever layer on the context draws that projection first
   * (`sharedProgramInfo`): every uniform it reads is set in `render`. */
  private surfaceProgram(
    gl: WebGL2RenderingContext,
    args: CustomRenderMethodInput,
    terrain: boolean,
  ): { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } {
    const key = `${args.shaderData.variantName}:${terrain ? "terrain" : "flat"}`;
    const cached = this.surfacePrograms.get(key);
    if (cached) return cached;
    const defines = terrain ? ["XUE_TERRAIN"] : [];
    const built = sharedProgramInfo(
      gl,
      withDefines(surfaceVertexShader(projectionPrelude(args)), defines),
      withDefines(FRAGMENT_SHADER, defines),
      [...MAP_UNIFORM_NAMES, ...PROJECTION_UNIFORM_NAMES, ...TERRAIN_UNIFORM_NAMES],
      POSITION_ATTRIBUTES,
    );
    this.surfacePrograms.set(key, built);
    return built;
  }

  /** The mesh one terrain tile is drawn with, at the terrain's own mesh
   * resolution so the field's triangles are the terrain's triangles and the
   * depth test against it is an equality, not a race. */
  private ensureTileMesh(
    gl: WebGL2RenderingContext,
    size: number,
  ): { vertexArray: WebGLVertexArrayObject; count: number; runs: TileMesh } {
    if (this.tileMesh?.size === size) return this.tileMesh;
    const mesh = skirtedTileMesh(size);
    this.tileMesh = { ...uploadMesh(gl, mesh), size, runs: mesh };
    return this.tileMesh;
  }

  /** The altitude correction's uniforms for this frame: off unless a scalar
   * field has one and the camera is close enough for it to matter. */
  private bindLapse(gl: WebGL2RenderingContext): void {
    const lapse = this.lapse;
    const ready = lapse !== null && this.uploadedOrography === lapse.orography && !this.vector && !this.composite;
    const weight = ready && this.map ? lapseWeight(this.cellDegrees, this.map.getZoom()) : 0;
    gl.activeTexture(gl.TEXTURE0 + OROGRAPHY_TEXTURE_UNIT);
    // A sampler is bound whatever the mode: an unbound one is a draw-time
    // error on some drivers.
    gl.bindTexture(gl.TEXTURE_2D, ready ? this.orographyTexture : this.paletteTexture);
    gl.uniform1i(this.uniforms.u_orog!, OROGRAPHY_TEXTURE_UNIT);
    gl.uniform3f(
      this.uniforms.u_lapse!,
      weight,
      lapse ? 1 / (255 * lapse.temperatureScale) : 0,
      lapse ? lapse.maximumCode / 255 : 1,
    );
    gl.uniform2f(this.uniforms.u_lapse_t!, lapse?.temperatureOffset ?? 0, lapse?.temperatureScale ?? 0);
    const column = ready ? (lapse.column ?? null) : null;
    const columnReady = column !== null && this.uploadedColumn === column;
    for (const [index, unit] of COLUMN_TEXTURE_UNITS.entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      // A float sampler needs a float texture bound even while unused.
      gl.bindTexture(gl.TEXTURE_2D, columnReady ? this.columnTextures[index]! : this.emptyColumnTexture(gl));
    }
    gl.uniform1i(this.uniforms.u_column_a!, COLUMN_TEXTURE_UNITS[0]);
    gl.uniform1i(this.uniforms.u_column_b!, COLUMN_TEXTURE_UNITS[1]);
    gl.uniform1i(this.uniforms.u_column_c!, COLUMN_TEXTURE_UNITS[2]);
    gl.uniform1f(this.uniforms.u_column_on!, columnReady ? 1 : 0);
    if (columnReady) {
      const form = gridForm(column.grid);
      gl.uniform4f(this.uniforms.u_column_grid!, form.first[0], form.first[1], form.step[0], form.step[1]);
      gl.uniform4f(this.uniforms.u_column_cone!, form.cone[0], form.cone[1], form.cone[2], form.cone[3]);
      gl.uniform2f(this.uniforms.u_column_size!, column.grid.width, column.grid.height);
    }
    if (!lapse) return;
    const orogForm = gridForm(lapse.grid);
    gl.uniform4f(this.uniforms.u_orog_grid!, orogForm.first[0], orogForm.first[1], orogForm.step[0], orogForm.step[1]);
    gl.uniform4f(this.uniforms.u_orog_cone!, orogForm.cone[0], orogForm.cone[1], orogForm.cone[2], orogForm.cone[3]);
    gl.uniform2f(this.uniforms.u_orog_size!, lapse.grid.width, lapse.grid.height);
    gl.uniform2f(this.uniforms.u_orog_decode!, lapse.orographyOffset, lapse.orographyScale);
  }

  /** The terrain shadows' uniforms for this frame, uploading the mask when
   * it changed since this layer last drew. */
  private bindShadow(gl: WebGL2RenderingContext): void {
    const shadow = fieldShadow;
    gl.activeTexture(gl.TEXTURE0 + SHADOW_TEXTURE_UNIT);
    if (!this.shadowTexture) {
      this.shadowTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.shadowVersion = -1;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
    if (this.shadowVersion !== fieldShadowVersion) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (shadow && shadow.lit.length >= shadow.width * shadow.height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, shadow.width, shadow.height, 0, gl.RED, gl.UNSIGNED_BYTE, shadow.lit);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]));
      }
      this.shadowVersion = fieldShadowVersion;
    }
    gl.uniform1i(this.uniforms.u_shadow!, SHADOW_TEXTURE_UNIT);
    const rect = shadow?.rect ?? { x0: 0, y0: 0, x1: 1, y1: 1 };
    gl.uniform4f(this.uniforms.u_shadow_rect!, rect.x0, rect.y0, rect.x1, rect.y1);
    gl.uniform1f(this.uniforms.u_shadow_strength!, shadow?.strength ?? 0);
    // Zero is the shader's "unset": the printed map's north-west light.
    const light = shadow?.light ?? [0, 0, 0];
    if (this.uniforms.u_light) gl.uniform3f(this.uniforms.u_light, light[0], light[1], light[2]);
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    if (!(gl instanceof WebGL2RenderingContext)) return;
    if (
      !this.visible ||
      this.suppressed ||
      !this.map ||
      !this.worldMesh ||
      !this.planeMesh ||
      !this.slots ||
      !this.hasFrame ||
      !this.pendingPalette
    )
      return;
    const input = args as CustomRenderMethodInput;
    if (!input?.shaderData || !input.defaultProjectionData) return;
    const tiles = surfaceTiles(this.map, input);
    const surface = this.surfaceProgram(gl, input, tiles !== null);
    this.program = surface.program;
    this.uniforms = surface.uniforms;

    // A slot reads through its smoothed texture only when that is current;
    // prerender runs first in the same frame, so it is, but a raw plane is
    // the right fallback rather than a stale one.
    const key = this.smoothingKey();
    const textureOf = (slot: FrameSlot): WebGLTexture =>
      key !== null && slot.smoothedPlane === slot.plane && slot.smoothedKey === key ? slot.smooth : slot.raw;

    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.u_first!, this.form.first[0], this.form.first[1]);
    gl.uniform2f(this.uniforms.u_step!, this.form.step[0], this.form.step[1]);
    gl.uniform4f(
      this.uniforms.u_grid_cone!,
      this.form.cone[0],
      this.form.cone[1],
      this.form.cone[2],
      this.form.cone[3],
    );
    gl.uniform2f(this.uniforms.u_size!, this.width, this.height);
    gl.uniform1f(this.uniforms.u_mix!, this.slots[1].plane ? this.mixWeight : 0);
    gl.uniform1f(this.uniforms.u_wrap!, this.wraps ? 1 : 0);
    gl.uniform4f(
      this.uniforms.u_cover!,
      this.coverage.uStart,
      this.coverage.uEnd,
      this.coverage.vStart,
      this.coverage.vEnd,
    );
    this.bindPoles(gl);
    setDomainUniforms(gl, this.uniforms, this.domain);
    gl.uniform3f(this.uniforms.u_band!, this.band ? 1 : 0, this.band?.start ?? 0, this.band?.width ?? 360);
    const clip = this.screenClip;
    // The split is in CSS pixels; gl_FragCoord counts the drawing buffer's.
    const cssWidth = this.map?.getCanvas().clientWidth || gl.drawingBufferWidth;
    gl.uniform2f(
      this.uniforms.u_screen_clip!,
      clip ? (clip.keep === "left" ? 1 : 2) : 0,
      clip ? (clip.x * gl.drawingBufferWidth) / cssWidth : 0,
    );
    const contours = this.contours;
    gl.uniform2f(this.uniforms.u_decode!, contours?.offset ?? 0, contours?.scale ?? 0);
    gl.uniform1f(this.uniforms.u_floor_nodata!, this.floorNoData ? 1 : 0);
    gl.uniform1f(this.uniforms.u_nearest!, this.sampling === "classes" ? 2 : this.sampling === "nearest" ? 1 : 0);
    gl.uniform4f(
      this.uniforms.u_contour!,
      contours?.interval ?? 0,
      contours?.emphasisInterval ?? 0,
      contours?.lineWidth ?? 0,
      contours?.emphasisWidth ?? 0,
    );
    const values = contours?.values ?? [];
    gl.uniform4f(this.uniforms.u_contour_values!, values[0] ?? 0, values[1] ?? 0, values[2] ?? 0, values[3] ?? 0);
    gl.uniform1f(this.uniforms.u_contour_value_count!, Math.min(values.length, MAX_NAMED_CONTOURS));
    const line = contours?.lineColor ?? [1, 1, 1, 1];
    gl.uniform4f(this.uniforms.u_line_color!, line[0], line[1], line[2], line[3]);
    gl.uniform1f(this.uniforms.u_fill_alpha!, contours?.fillAlpha ?? 1);
    const vector = this.vector;
    gl.uniform1f(this.uniforms.u_vector!, vector ? 1 : 0);
    gl.uniform2f(this.uniforms.u_vector_offset!, vector?.offset[0] ?? 0, vector?.offset[1] ?? 0);
    gl.uniform2f(this.uniforms.u_vector_scale!, vector?.scale[0] ?? 0, vector?.scale[1] ?? 0);
    // Never zero: it divides the magnitude.
    gl.uniform1f(this.uniforms.u_vector_max!, vector?.maxMagnitude || 1);
    // Off the code space entirely when no field is set, so nothing matches.
    gl.uniform1f(this.uniforms.u_vector_nodata!, vector ? vector.nodataCode / 255 : -1);
    const composite = this.composite;
    gl.uniform1f(this.uniforms.u_composite!, composite ? 1 : 0);
    gl.uniform3f(
      this.uniforms.u_composite_offset!,
      composite?.offset[0] ?? 0,
      composite?.offset[1] ?? 0,
      composite?.offset[2] ?? 0,
    );
    gl.uniform3f(
      this.uniforms.u_composite_scale!,
      composite?.scale[0] ?? 0,
      composite?.scale[1] ?? 0,
      composite?.scale[2] ?? 0,
    );
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, textureOf(this.slots[0]));
    gl.uniform1i(this.uniforms.u_data!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, textureOf(this.slots[1]));
    gl.uniform1i(this.uniforms.u_data_b!, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    gl.uniform1i(this.uniforms.u_palette!, 2);
    // The guns are bound whatever the mode: an unbound sampler is a
    // draw-time error on some drivers, and the textures exist regardless.
    const guns = [
      ["u_green", this.slots[0].guns[0]],
      ["u_blue", this.slots[0].guns[1]],
      ["u_green_b", this.slots[1].guns[0]],
      ["u_blue_b", this.slots[1].guns[1]],
    ] as const;
    for (const [at, [name, texture]] of guns.entries()) {
      gl.activeTexture(gl.TEXTURE3 + at);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(this.uniforms[name]!, 3 + at);
    }
    this.bindShadow(gl);
    this.bindPhase(gl);
    this.bindGridTable(gl);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    if (tiles) {
      // On the terrain: the field's triangles coincide with the terrain's,
      // so the depth it left decides what a ridge hides, and a nudge toward
      // the camera settles the ties in the field's favour. Nothing is
      // written, so the layers above still see the terrain's depth.
      const mesh = this.ensureTileMesh(gl, terrainMeshSize(this.map));
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      this.bindLapse(gl);
      gl.bindVertexArray(mesh.vertexArray);
      for (const tile of tiles) {
        bindSurfaceTile(gl, this.uniforms, tile, DEM_TEXTURE_UNIT, this.demSampler, null);
        const runs = tileMeshRuns(mesh.runs, tile.poles);
        gl.polygonOffset(-1, -2);
        drawRun(gl, runs.surface);
        // A wall, seen edge-on, has a steep depth slope, and the slope
        // term would pull a pixel's width of it in front of the
        // neighbouring tile's surface: a translucent field would blend
        // twice along every tile edge. The constant term alone still
        // settles its ties with the terrain's own wall in a real gap.
        gl.polygonOffset(0, -2);
        for (const run of runs.walls) drawRun(gl, run);
      }
      gl.bindSampler(DEM_TEXTURE_UNIT, null);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    } else {
      // On the plane, three world copies so a wrapped view stays covered;
      // on the globe, one, or the copies would overlap and double the blend.
      gl.disable(gl.DEPTH_TEST);
      setProjectionUniforms(gl, this.uniforms, input.defaultProjectionData);
      const globe = isGlobe(input);
      const mesh = globe ? this.worldMesh : this.planeMesh;
      gl.bindVertexArray(mesh.vertexArray);
      for (const offset of globe ? [0] : [-1, 0, 1]) {
        gl.uniform4f(this.uniforms.u_tile!, offset, 0, 1, 0);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
      }
    }
    gl.bindVertexArray(null);
  }
}

/** Columns and rows of the world mesh: fine enough that the sphere reads
 * round and a cell of it is under a degree and a half. */
const WORLD_MESH_COLUMNS = 256;
const WORLD_MESH_ROWS = 128;

/** Units 0..6 carry the data, palette and guns; the DEM rides above them,
 * and the model's orography above that. */
const DEM_TEXTURE_UNIT = 7;
const OROGRAPHY_TEXTURE_UNIT = 8;
/** The column's three textures. */
const COLUMN_TEXTURE_UNITS = [9, 10, 11] as const;
/** The terrain shadows' sunlit mask; WebGL2 guarantees 16 units. */
const SHADOW_TEXTURE_UNIT = 12;
const PHASE_WEIGHTS_TEXTURE_UNIT = 13;
const PHASE_PALETTE_TEXTURE_UNIT = 14;
const GRID_TABLE_TEXTURE_UNIT = 15;

/** The terrain shadows every field layer darkens by (shadowlayer.ts): the
 * latest sunlit mask over its Mercator rectangle, how strongly a shadow
 * darkens, and the sun as the relief's light (east, north, up). One for the
 * page, since every field lies on the same ground. */
export interface FieldShadow {
  rect: { x0: number; y0: number; x1: number; y1: number };
  width: number;
  height: number;
  /** Row-major, north row first, 0 shadow .. 255 sunlit. */
  lit: Uint8Array;
  strength: number;
  light: readonly [number, number, number];
}

let fieldShadow: FieldShadow | null = null;
/** Bumped on every change, so each layer re-uploads the mask once. */
let fieldShadowVersion = 0;

/** Hand the field layers a new mask, or switch the shadows off (null). The
 * caller repaints the map. */
export function setFieldShadow(shadow: FieldShadow | null): void {
  fieldShadow = shadow;
  fieldShadowVersion += 1;
}

const MAP_UNIFORM_NAMES = [
  "u_data",
  "u_data_b",
  "u_green",
  "u_blue",
  "u_green_b",
  "u_blue_b",
  "u_palette",
  "u_first",
  "u_step",
  "u_grid_cone",
  "u_size",
  "u_mix",
  "u_wrap",
  "u_cover",
  "u_pole_on",
  "u_pole_v",
  "u_pole_code",
  "u_pole_wind_a",
  "u_pole_wind_b",
  "u_decode",
  "u_floor_nodata",
  "u_nearest",
  "u_contour",
  "u_contour_values",
  "u_contour_value_count",
  "u_line_color",
  "u_fill_alpha",
  "u_vector",
  "u_vector_offset",
  "u_vector_scale",
  "u_vector_max",
  "u_vector_nodata",
  "u_composite",
  "u_composite_offset",
  "u_composite_scale",
  "u_phase",
  "u_phase_weights",
  "u_phase_palette",
  "u_phase_first",
  "u_phase_step",
  "u_phase_size",
  "u_phase_cone",
  "u_phase_ink",
  "u_phase_px",
  ...DOMAIN_UNIFORM_NAMES,
  "u_grid_table",
  "u_grid_table_box",
  "u_grid_table_cone",
  "u_band",
  "u_screen_clip",
  "u_orog",
  "u_orog_grid",
  "u_orog_cone",
  "u_orog_size",
  "u_orog_decode",
  "u_lapse",
  "u_lapse_t",
  "u_column_a",
  "u_column_b",
  "u_column_c",
  "u_column_grid",
  "u_column_cone",
  "u_column_size",
  "u_column_on",
  "u_shadow",
  "u_shadow_rect",
  "u_shadow_strength",
  "u_light",
];

/** A grid a correction input is laid on. */
export type CorrectionGrid = GeoGrid;

/** The frame's isobaric column over a window of the grid around the view
 * (lapse.ts), three RGBA texels per cell: heights sorted with their
 * temperatures and the count of surfaces (see the fragment shader). The
 * window's grid does not wrap: a view across the antimeridian takes a
 * window that runs past the grid's last column. */
export interface ColumnWindow {
  a: Float32Array;
  b: Float32Array;
  c: Float32Array;
  grid: GeoGrid;
}

/** The model's terrain, the frame's column and the temperature codebook an
 * altitude correction needs (see `lapseCodes` in the fragment shader). */
export interface LapseCorrection {
  orography: Uint8Array;
  grid: CorrectionGrid;
  /** Orography codebook: metres = offset + code * scale. */
  orographyOffset: number;
  orographyScale: number;
  /** Temperature codebook: degrees = offset + code * scale, and the
   * highest value code. */
  temperatureOffset: number;
  temperatureScale: number;
  maximumCode: number;
  /** The isobaric column for the frame on screen, or null: a run without
   * one, or before its first planes land. */
  column: ColumnWindow | null;
}

/** How much of the altitude correction applies at a zoom, from the size of a
 * model cell on screen: none while a cell is a few pixels (the relief and
 * the grid are then about as coarse as each other), all of it once a cell
 * spans most of a finger — GFS from about zoom 6 to 7.5, HRRR's 3 km grid
 * from about 9 to 10.5. */
export function lapseWeight(cellDegrees: number, zoom: number): number {
  const cellPixels = (Math.abs(cellDegrees) / 360) * 512 * 2 ** zoom;
  const t = Math.min(1, Math.max(0, (cellPixels - 24) / (64 - 24)));
  return t * t * (3 - 2 * t);
}

/** A mesh from `gridMesh` on the GPU, positions at attribute 0. */
export function uploadMesh(
  gl: WebGL2RenderingContext,
  mesh: { positions: Float32Array; indices: Uint32Array },
): { vertexArray: WebGLVertexArrayObject; count: number } {
  const vertexArray = gl.createVertexArray();
  gl.bindVertexArray(vertexArray);
  const positions = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, positions);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(POSITION_ATTRIBUTE);
  gl.vertexAttribPointer(POSITION_ATTRIBUTE, 2, gl.FLOAT, false, 0, 0);
  const indices = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vertexArray, count: mesh.indices.length };
}

/** Draw one run of the bound mesh's indices. */
function drawRun(gl: WebGL2RenderingContext, [start, count]: IndexRun): void {
  if (count > 0) gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, start * Uint32Array.BYTES_PER_ELEMENT);
}

/** Attribute index both programs bind `a_position` to, so one vertex array
 * serves the map pass and the smoothing pass alike. */
const POSITION_ATTRIBUTE = 0;

const POSITION_ATTRIBUTES = { a_position: POSITION_ATTRIBUTE };

const SMOOTH_UNIFORM_NAMES = ["u_source", "u_size", "u_axis", "u_wrap", "u_cover", "u_radius", "u_weights"];

/** MapLibre v4 passed a mat4 directly; v5 wraps it in projection data. */
export function extractMatrix(args: unknown): Float32Array | number[] | null {
  if (Array.isArray(args) || args instanceof Float32Array || args instanceof Float64Array) {
    return args instanceof Float64Array ? new Float32Array(args) : args;
  }
  if (typeof args === "object" && args !== null) {
    const record = args as Record<string, unknown>;
    const projection = record.defaultProjectionData as Record<string, unknown> | undefined;
    const candidate = projection?.mainMatrix ?? record.modelViewProjectionMatrix ?? record.projectionMatrix;
    if (Array.isArray(candidate) || candidate instanceof Float32Array) return candidate;
    if (candidate instanceof Float64Array) return new Float32Array(candidate);
  }
  return null;
}
