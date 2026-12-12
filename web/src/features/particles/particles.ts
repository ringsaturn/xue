import type { CustomLayerInterface, CustomRenderMethodInput, Map as MaplibreMap } from "maplibre-gl";

import { DOMAIN_GLSL, DOMAIN_UNIFORM_NAMES, GRID_GLSL, type LambertDomain, setDomainUniforms } from "../../data/domain";
import { type GeoGrid, type GridForm, geoGrid, gridForm, gridMapFor } from "../../data/gridmap";
import type { BundleMetadata, LinearQuantization } from "../../data/manifest";
import { type BundleVariable, type DataVariableId, WIND_COMPONENT_IDS } from "../../data/manifest";
import { buildProgramInfo, type ProgramInfo } from "../../render/glprogram";
import type { ScreenClip } from "../../render/layer";
import { mercatorY } from "../../render/mercator";
import { buildWindSpeedPalette, WIND_SPEED_MAX } from "../../render/palettes";
import { alignWindPoles } from "../../render/polarwind";
import {
  bindSurfaceTile,
  isGlobe,
  PROJECTION_UNIFORM_NAMES,
  projectionPrelude,
  setProjectionUniforms,
  surfaceTiles,
  TERRAIN_DEPTH_GLSL,
  TERRAIN_UNIFORM_NAMES,
  TERRAIN_VERTEX_GLSL,
  withDefines,
} from "../../render/projection";
import { t } from "../../ui/i18n/i18n";

/**
 * MapLibre custom layer that advects GPU particles through the 10 m wind
 * field. The u/v quantized code planes are packed into
 * the R/G channels of one texture (the industry-wide convention), particle
 * positions live in two ping-pong state textures (RGBA32F, or RGBA8 at 16
 * bits per axis in the webgl-wind encoding) as longitude and latitude
 * fractions — not Mercator, which stops at 85.05° and would leave a hole
 * around each pole on the globe — and trails come from ping-pong screen textures faded
 * a little every frame. Particles are colored through a 256x1 speed palette,
 * or — the everyday case since the scalar layer began drawing the speed
 * field underneath — in one ink set by `setInk`: two speed ramps stacked
 * read as mud, and up here the particles are carrying direction and pace,
 * not a value.
 *
 * The parameter set (count / speed factor / fade / drop a.k.a. reset rate /
 * speed color ramp) and its defaults follow the conventions shared by
 * webgl-wind, Windy and earth.nullschool.
 */

interface WindParticleOptions {
  /** Number of particles simulated (rounded up to a square texture). */
  count: number;
  /** Time-lapse multiplier applied to real wind speed: a particle in 10 m/s
   * wind crosses the globe in about 46 days of real time, so playback runs
   * tens of thousands of times faster to read as flow. */
  speedFactor: number;
  /** Per-frame trail retention; lower fades trails faster. */
  fadeOpacity: number;
  /** Base probability per frame that a particle respawns somewhere random. */
  dropRate: number;
  /** Extra respawn probability scaled by particle speed, so fast particles
   * do not all pile up along jet streaks. */
  dropRateBump: number;
  /** Overall layer opacity when composited onto the map. */
  opacity: number;
}

const WIND_PARTICLE_DEFAULTS: WindParticleOptions = {
  // Sparse: over the colored speed field the particles are a trace of
  // direction, and any denser their trails haze the field over.
  count: 16384,
  speedFactor: 55000,
  fadeOpacity: 0.955,
  dropRate: 0.003,
  dropRateBump: 0.01,
  opacity: 0.85,
};

const EARTH_RADIUS_M = 6378137;
/** The plane's edge: Mercator y = 0 and 1. */
const MERCATOR_LATITUDE_LIMIT = 85.05112878;

/** The zoom the speed factor is tuned at. Past it a particle's ground speed
 * halves with every zoom level, so it keeps its pace on screen: an
 * unscaled 10 m/s particle at a valley's zoom crosses the screen in a
 * fraction of a second and reads as scattered dots. */
const PACE_REFERENCE_ZOOM = 4;
export function zoomPace(zoom: number): number {
  return 2 ** -Math.max(0, zoom - PACE_REFERENCE_ZOOM);
}

/** From this zoom on (plane only) particles are seeded on the ground the
 * screen shows and respawned when they leave it. */
const SCREEN_SEEDING_ZOOM = 5;
/** Points per side of the screen lattice seeding interpolates within. */
const SEED_LATTICE = 9;

/** Where the point pass reads its particle index from, in every variant. */
const INDEX_ATTRIBUTE = 0;
/** Units 0..2 carry the state, wind and palette; the terrain rides above. */
const DEM_TEXTURE_UNIT = 3;
const DEPTH_TEXTURE_UNIT = 4;

const QUAD_VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_tex_pos;
void main() {
  v_tex_pos = a_pos;
  gl_Position = vec4(2.0 * a_pos - 1.0, 0.0, 1.0);
}`;

/** Copies the previous trail with a floored exponential fade, so every texel
 * provably reaches zero instead of asymptoting at a dim ghost value. */
const FADE_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 v_tex_pos;
uniform sampler2D u_screen;
uniform float u_fade;
out vec4 out_color;
void main() {
  vec4 color = texture(u_screen, v_tex_pos) * u_fade;
  out_color = floor(color * 255.0) / 255.0;
}`;

const SCREEN_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in vec2 v_tex_pos;
uniform sampler2D u_screen;
uniform float u_opacity;
out vec4 out_color;
void main() {
  out_color = texture(u_screen, v_tex_pos) * u_opacity;
}`;

/** Shared helpers: decode a particle position from the RGBA8 state texture
 * and sample the RG wind texture (codes) in m/s at a world position. */
const WIND_SAMPLING = `
const float PI = 3.141592653589793;

vec2 decodePosition(vec4 color) {
#ifdef XUE_FLOAT_STATE
  return color.rg;
#else
  return vec2(color.r / 255.0 + color.b, color.g / 255.0 + color.a);
#endif
}

// A particle's state is (longitude, latitude) as fractions: x = 0 at 180°W,
// y = 0 at the north pole and 1 at the south.
float latitudeOf(vec2 pos) {
  return 90.0 - 180.0 * pos.y;
}

// Mercator y of a latitude, unclamped: the globe's polar caps lie past
// [0, 1]. Held a hair short of the poles, where it is infinite.
float mercatorYOf(float latitude) {
  float phi = radians(clamp(latitude, -89.99, 89.99));
  return 0.5 - log(tan(PI / 4.0 + phi / 2.0)) / (2.0 * PI);
}

float latitudeOfMercatorY(float y) {
  return 90.0 - (360.0 / PI) * atan(exp((y * 2.0 - 1.0) * PI));
}

// World Mercator of a particle, what MapLibre's projection takes.
vec2 mercatorOf(vec2 pos) {
  return vec2(pos.x, mercatorYOf(latitudeOf(pos)));
}

uniform vec4 u_grid_cone;
${GRID_GLSL}

// Grid coordinates of a world position. The longitude offset wraps into
// [0, 360) so a global grid indexes from -180 and a regional
// window that crosses the antimeridian stays contiguous.
vec2 gridUv(vec2 pos) {
  float longitude = fract(pos.x) * 360.0 - 180.0;
  float latitude = latitudeOf(pos);
  return (gridCell(u_grid_cone, u_first, u_step, longitude, latitude) + 0.5) / u_size;
}

${DOMAIN_GLSL}

// A regional grid (a showcase case) has no wind outside its window, and a
// resampled regional run none outside its own footprint (domain.ts); a particle
// that drifts out has to be respawned rather than pushed by the clamped
// edge texel forever.
bool inGrid(vec2 pos) {
  vec2 uv = gridUv(pos);
  if (uv.y < 0.0 || uv.y > 1.0) return false;
  if (u_wrap < 0.5 && (uv.x < 0.0 || uv.x > 1.0)) return false;
  return !outsideDomain(fract(pos.x) * 360.0 - 180.0, latitudeOf(pos));
}

vec2 windAt(vec2 pos) {
  vec2 code = texture(u_wind, gridUv(pos)).rg;
  return u_wind_offset + code * 255.0 * u_wind_scale;
}`;

const UPDATE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_tex_pos;
uniform sampler2D u_particles;
uniform sampler2D u_wind;
uniform vec2 u_wind_offset;
uniform vec2 u_wind_scale;
uniform vec2 u_first;
uniform vec2 u_step;
uniform vec2 u_size;
uniform float u_wrap;
// Respawn window, the grid's own footprint so particles are seeded where
// there is data: (x, width) in longitude fractions, (north, south) in
// degrees.
uniform vec4 u_spawn;
// 1 on the globe: particles spread evenly over the sphere's area and keep
// going past 85.05°; 0 on the plane, evenly over the Mercator square, and
// one that leaves the square is respawned.
uniform float u_globe;
// Screen-space seeding, on (1) once the view is a small part of the world:
// u_seeds is the ground under a 9x9 lattice of screen points, as Mercator
// (x unwrapped) over the clip w, and 1 / w — a homogeneous point, so a
// spot interpolated across a lattice cell is spread evenly over the cell's
// pixels rather than over its ground, most of which, near the horizon, is
// a sliver of screen; a point with 1 / w <= 0 lies on the sky. A particle is
// respawned at a random spot in a random cell, and one that leaves the
// screen (u_forward, at the height u_plane) is respawned — so the whole
// budget stays in view at an even density per pixel instead of thinning out
// as the camera closes in.
uniform float u_screen_spawn;
uniform vec3 u_seeds[${SEED_LATTICE * SEED_LATTICE}];
uniform mat4 u_forward;
uniform float u_plane;
// 1 for the one frame after the camera settles: every particle is reseeded
// onto the lattice at once, rather than over the minute the drop rate takes.
uniform float u_reseed;
uniform float u_rand_seed;
uniform float u_speed_factor;
uniform float u_elapsed;
uniform float u_drop_rate;
uniform float u_drop_rate_bump;
uniform float u_max_speed;
out vec4 out_color;
${WIND_SAMPLING}

const vec3 rand_constants = vec3(12.9898, 78.233, 4375.85453);
float rand(const vec2 co) {
  float t = dot(rand_constants.xy, co);
  return fract(sin(t) * (rand_constants.z + t));
}

bool onScreen(vec2 pos) {
  for (int copy = -1; copy <= 1; copy += 1) {
    vec2 world = mercatorOf(pos);
    vec4 clip = u_forward * vec4(world.x + float(copy), world.y, u_plane, 1.0);
    if (clip.w > 0.0 && all(lessThanEqual(abs(clip.xy / clip.w), vec2(1.05)))) return true;
  }
  return false;
}

// A random spot on the ground the screen shows, or false when the cells
// tried lie on the sky or off the data (a few tries, then the caller falls
// back to the grid).
bool screenSpawn(vec2 seed, out vec2 result) {
  const int side = ${SEED_LATTICE};
  for (int attempt = 0; attempt < 4; attempt += 1) {
    vec2 pick = vec2(rand(seed + float(attempt) * 3.7 + 0.3), rand(seed + float(attempt) * 5.3 + 0.7)) * float(side - 1);
    ivec2 cell = min(ivec2(floor(pick)), ivec2(side - 2));
    vec2 f = pick - vec2(cell);
    int at = cell.y * side + cell.x;
    vec3 a = u_seeds[at];
    vec3 b = u_seeds[at + 1];
    vec3 c = u_seeds[at + side];
    vec3 d = u_seeds[at + side + 1];
    if (min(min(a.z, b.z), min(c.z, d.z)) <= 0.0) continue;
    vec3 homogeneous = mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    vec2 world = homogeneous.xy / homogeneous.z;
    if (world.y < 0.0 || world.y > 1.0) continue;
    vec2 ground = vec2(fract(world.x), (90.0 - latitudeOfMercatorY(world.y)) / 180.0);
    if (!inGrid(ground)) continue;
    result = ground;
    return true;
  }
  return false;
}

void main() {
  vec2 pos = decodePosition(texture(u_particles, v_tex_pos));
  vec2 wind = windAt(pos);
  float speed_t = clamp(length(wind) / u_max_speed, 0.0, 1.0);

  // Step on the sphere rather than in longitude and latitude, which pinch
  // to a point at each pole: along the local east and north by the wind's
  // ground distance as an angle, so a particle runs over the pole and down
  // the far meridian.
  float lambda = radians(fract(pos.x) * 360.0 - 180.0);
  float phi = radians(latitudeOf(pos));
  vec3 point = vec3(cos(phi) * cos(lambda), cos(phi) * sin(lambda), sin(phi));
  vec3 east = vec3(-sin(lambda), cos(lambda), 0.0);
  vec3 north = vec3(-sin(phi) * cos(lambda), -sin(phi) * sin(lambda), cos(phi));
  point = normalize(point + (wind.x * east + wind.y * north) * (u_speed_factor * u_elapsed / ${EARTH_RADIUS_M.toFixed(1)}));
  pos = vec2(
    fract(atan(point.y, point.x) / (2.0 * PI) + 0.5),
    0.5 - atan(point.z, length(point.xy)) / PI
  );

  // Randomly respawn: a base rate plus a speed-scaled bump, and always once
  // the particle has left the grid (or, on the plane, the Mercator square).
  vec2 seed = (pos + v_tex_pos) * u_rand_seed;
  bool kept = inGrid(pos) && (u_globe > 0.5 || abs(latitudeOf(pos)) < ${MERCATOR_LATITUDE_LIMIT});
  float drop = max(
    step(1.0 - u_drop_rate - speed_t * u_drop_rate_bump, rand(seed)),
    kept && (u_screen_spawn < 0.5 || (onScreen(pos) && u_reseed < 0.5)) ? 0.0 : 1.0
  );
  float pick = rand(seed + 2.1);
  float latitude;
  if (u_globe > 0.5) {
    latitude = degrees(asin(mix(sin(radians(u_spawn.z)), sin(radians(u_spawn.w)), pick)));
  } else {
    float top = mercatorYOf(min(u_spawn.z, ${MERCATOR_LATITUDE_LIMIT}));
    float bottom = mercatorYOf(max(u_spawn.w, -${MERCATOR_LATITUDE_LIMIT}));
    latitude = latitudeOfMercatorY(mix(top, bottom, pick));
  }
  vec2 random_pos = vec2(fract(u_spawn.x + rand(seed + 1.3) * u_spawn.y), (90.0 - latitude) / 180.0);
  if (drop > 0.5 && u_screen_spawn > 0.5) {
    vec2 ground;
    if (screenSpawn(seed + 4.1, ground)) random_pos = ground;
  }
  pos = mix(pos, random_pos, drop);

#ifdef XUE_FLOAT_STATE
  out_color = vec4(pos, 0.0, 1.0);
#else
  out_color = vec4(fract(pos * 255.0), floor(pos * 255.0) / 255.0);
#endif
}`;

// Through MapLibre's projection prelude, so particles fly over the plane or
// the globe alike. With XUE_TERRAIN the pass is drawn once per terrain tile
// (projection.ts): a particle outside the tile is sent off clip space, one
// inside is lifted onto the tile's DEM, and one the terrain's depth says is
// behind a ridge reads as calm, which the fragment stage leaves undrawn.
// u_tile is a world copy's offset in the flat pass and the tile's Mercator
// origin and side on the terrain.
// MapLibre's prelude declares PI already.
const PI_DECLARATION = /const float PI\s*=[^;]*;/;
function drawVertexShader(prelude: string): string {
  return `#version 300 es
precision highp float;
${prelude}
in float a_index;
uniform sampler2D u_particles;
uniform sampler2D u_wind;
uniform vec2 u_wind_offset;
uniform vec2 u_wind_scale;
uniform vec2 u_first;
uniform vec2 u_step;
uniform vec2 u_size;
uniform float u_wrap;
uniform float u_particles_res;
uniform float u_point_size;
uniform vec4 u_tile;
uniform float u_max_speed;
// The clip w of the ground under the screen's centre, or 0 on the globe:
// a particle's own w against it says how much nearer or farther than the
// centre it is, so a pitched view draws the foreground wider and brighter
// and the far ground thinner and dimmer. Flat, every w is the centre's.
uniform float u_depth_ref;
out float v_speed_t;
// The perspective weight: 1 at the centre's depth, more for nearer ground.
out float v_near;
${WIND_SAMPLING.replace(PI_DECLARATION, "")}
#ifdef XUE_TERRAIN
${TERRAIN_VERTEX_GLSL}
${TERRAIN_DEPTH_GLSL}
#endif

// How much wider a particle draws for its pace and its nearness: a fast
// one over a slow one by a quarter, the foreground over the far ground by
// the square root of the depth ratio, held to a range so a horizon under a
// steep pitch does not vanish and the foreground does not blot.
float pointScale(float speed_t, float near) {
  return mix(0.8, 1.25, speed_t) * clamp(sqrt(near), 0.6, 1.6);
}

void main() {
  vec2 lookup = vec2(
    fract(a_index / u_particles_res) + 0.5 / u_particles_res,
    floor(a_index / u_particles_res) / u_particles_res + 0.5 / u_particles_res
  );
  vec2 pos = decodePosition(texture(u_particles, lookup));
  // A particle waiting to be respawned off the model's footprint reads as
  // calm, which the fragment stage leaves undrawn.
  v_speed_t = inGrid(pos) ? clamp(length(windAt(pos)) / u_max_speed, 0.0, 1.0) : 0.0;
  v_near = 1.0;
#ifdef XUE_TERRAIN
  vec2 world = mercatorOf(pos);
  vec2 local = vec2(fract(world.x - u_tile.x), world.y - u_tile.y) / u_tile.z;
  if (local.x >= 1.0 || local.y < 0.0 || local.y >= 1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = u_point_size;
    v_speed_t = 0.0;
    return;
  }
  vec2 tilePosition = local * 8192.0;
  gl_Position = projectTileFor3D(tilePosition, surfaceMeshElevation(tilePosition));
  if (surfaceOccluded(gl_Position)) v_speed_t = 0.0;
#else
  vec2 world = mercatorOf(pos);
  gl_Position = projectTile(vec2(world.x + u_tile.x, world.y));
#endif
  if (u_depth_ref > 0.0 && gl_Position.w > 0.0) v_near = clamp(u_depth_ref / gl_Position.w, 0.25, 4.0);
  gl_PointSize = u_point_size * pointScale(v_speed_t, v_near);
}`;
}

const DRAW_FRAGMENT_SHADER = `#version 300 es
precision mediump float;
in float v_speed_t;
in float v_near;
uniform sampler2D u_palette;
// One tone for every particle, used when u_monochrome is on; the speed
// palette is still compiled in and is what an overlay drawn on its own uses.
uniform vec4 u_ink;
uniform float u_monochrome;
out vec4 out_color;
void main() {
  // A particle sitting in a null field — the wave vector's land, (0, 0)
  // exactly — would otherwise stand still as a dot; a wind is never that
  // calm, so the threshold (a hundredth of a percent of the ceiling) costs
  // it nothing.
  if (v_speed_t < 1e-4) discard;
  vec4 color = u_monochrome > 0.5
    ? u_ink
    : texture(u_palette, vec2((v_speed_t * 255.0 + 0.5) / 256.0, 0.5));
  // Brighter with pace and nearness, as the width is (pointScale), but
  // never below half: the far ground under a pitched camera is where the
  // flow is read across the whole region, and a calm is still a flow.
  float weight = mix(0.6, 1.0, v_speed_t) * clamp(sqrt(v_near), 0.5, 1.0);
  color.a *= weight;
  out_color = vec4(color.rgb * color.a, color.a);
}`;

function isLinear(quantization: BundleVariable["quantization"]): quantization is LinearQuantization {
  return quantization.type === "linear";
}

/** `spawnWindow` for any grid: a projected grid's cells are no rectangle
 * of the map, so it takes the box around them, and a particle seeded in a
 * corner of the box outside the grid is dropped on its next step. */
export function gridSpawnWindow(grid: GeoGrid): [number, number, number, number] {
  if (grid.projection) {
    const box = gridMapFor(grid).bounds();
    return [((((box.west + 180) / 360) % 1) + 1) % 1, (box.east - box.west) / 360, box.north, box.south];
  }
  return spawnWindow(
    grid.firstLongitude,
    grid.firstLatitude,
    grid.longitudeStep,
    grid.latitudeStep,
    grid.width,
    grid.height,
    grid.wraps,
  );
}

/** The grid's own footprint, where the update shader respawns particles:
 * (x, width) as fractions of the world's longitude, (north, south) in
 * degrees. A global grid returns every longitude, pole to pole; a regional
 * one just its window, with the x origin wrapped into [0, 1) so a window
 * crossing the antimeridian still works (the shader takes `fract` of the
 * seeded x). */
export function spawnWindow(
  firstLongitude: number,
  firstLatitude: number,
  longitudeStep: number,
  latitudeStep: number,
  width: number,
  height: number,
  wraps: boolean,
): [number, number, number, number] {
  const lastLatitude = firstLatitude + (height - 1) * latitudeStep;
  const north = Math.min(90, Math.max(firstLatitude, lastLatitude));
  const south = Math.max(-90, Math.min(firstLatitude, lastLatitude));
  if (wraps) return [0, 1, north, south];
  const x = ((((firstLongitude + 180) / 360) % 1) + 1) % 1;
  return [x, ((width - 1) * longitudeStep) / 360, north, south];
}

export class WindParticleLayer implements CustomLayerInterface {
  readonly id = "wind-particles";
  readonly type = "custom" as const;
  readonly renderingMode = "2d" as const;

  /** When false the layer neither simulates nor draws (another variable is on
   * screen); flipping it back on restarts from fresh trails. */
  private visible = false;
  /** The side of the screen the trails are drawn on (a swipe comparison's
   * split), or null for all of it. */
  private screenClip: ScreenClip | null = null;
  /** When false (prefers-reduced-motion) the simulation is frozen: the
   * current particle positions still draw, but nothing advects. */
  animate = true;

  private readonly options: WindParticleOptions;
  private map: MaplibreMap | null = null;
  private gl: WebGL2RenderingContext | null = null;

  private updateProgram: ProgramInfo | null = null;
  private drawProgram: ProgramInfo | null = null;
  /** Whether particle positions are RGBA32F (EXT_color_buffer_float) rather
   * than two bytes per axis. */
  private floatState = false;
  /** Screen-space seeding's lattice, refreshed when the camera settles. */
  private seeds: { points: Float32Array; plane: number } | null = null;
  private reseed = false;
  /** The plane's projection matrix of the last frame drawn, which the
   * lattice's homogeneous points are taken through. */
  private lastMatrix: number[] | null = null;
  private seedRefreshQueued = false;
  /** Whether the lattice was tried since the camera last settled: a view
   * with no ground to seed on is not retried every frame. */
  private seedsAttempted = false;
  private readonly onMoveEnd = (): void => {
    this.refreshSeeds();
  };
  /** The point pass per projection variant and terrain mode. */
  private drawPrograms = new Map<string, ProgramInfo>();
  private fadeProgram: ProgramInfo | null = null;
  private screenProgram: ProgramInfo | null = null;

  private quadVertexArray: WebGLVertexArrayObject | null = null;
  private indexVertexArray: WebGLVertexArrayObject | null = null;
  private framebuffer: WebGLFramebuffer | null = null;

  private windTexture: WebGLTexture | null = null;
  private paletteTexture: WebGLTexture | null = null;
  private stateTextures: [WebGLTexture, WebGLTexture] | null = null;
  private screenTextures: [WebGLTexture, WebGLTexture] | null = null;
  private screenSize: [number, number] = [0, 0];

  private particleRes = 0;
  private particleCount = 0;

  // Grid + quantization of the wind bundle currently configured.
  private width = 0;
  private height = 0;
  private form: GridForm = { first: [0, 0], step: [1, 1], cone: [0, 0, 0, 0] };
  private wraps = true;
  /** The model's own footprint when the grid extends past it (domain.ts):
   * no particle is drawn or kept outside. */
  private domain: LambertDomain | null = null;
  /** Respawn window: (x, width) in longitude fractions, (north, south) in degrees. */
  private spawn: [number, number, number, number] = [0, 1, 90, -90];
  private windOffset: [number, number] = [0, 0];
  private windScale: [number, number] = [0, 0];
  /** The magnitude the speed palette tops out at — and the scale a particle's
   * pace is read against. The 10 m wind's 40 m/s by default; an isobaric wind
   * or a vapour flux field sets its own. */
  private maxSpeed = WIND_SPEED_MAX;
  private pace = 1;
  /** Single tone every particle is drawn in, or null for the speed palette. */
  private ink: readonly [number, number, number, number] | null = null;

  // Pending planes survive context loss and re-apply in onAdd.
  private pendingU: Uint8Array | null = null;
  private pendingV: Uint8Array | null = null;
  private uploadedU: Uint8Array | null = null;
  private alignPoles: ((packed: Uint8Array) => void) | null = null;
  private interleaved: Uint8Array | null = null;
  private windUploaded = false;

  private lastFrameTime = 0;
  /** An export's clock: the seconds one captured picture advances, and
   * whether the next render is that picture. Off it, the renders between
   * captures (waiting on decodes and tiles) neither advect nor fade, so the
   * file's particles move at the file's rate rather than the wall's. */
  private fixedStep: { seconds: number; armed: boolean } | null = null;
  private trailsStale = true;
  private readonly requestTrailClear = (): void => {
    this.trailsStale = true;
  };

  constructor(
    private readonly onUnsupported: (message: string) => void,
    options: Partial<WindParticleOptions> = {},
  ) {
    this.options = { ...WIND_PARTICLE_DEFAULTS, ...options };
    this.particleRes = Math.ceil(Math.sqrt(this.options.count));
    this.particleCount = this.particleRes * this.particleRes;
  }

  /** The magnitude the palette (and the pace) is normalised by. */
  setMaxSpeed(maxSpeed: number): void {
    this.maxSpeed = maxSpeed;
    this.map?.triggerRepaint();
  }

  /** How fast the particles run for a given field magnitude, as a multiple
   * of the wind's pace — 1 where the field is a speed in m/s, more where it
   * is not (the wave vector's magnitude is a height in metres). */
  setPace(pace: number): void {
    this.pace = pace;
    this.map?.triggerRepaint();
  }

  /** Adopt a vector bundle's grid and both components' linear quantization.
   * Clears any uploaded planes — the caller re-feeds them for the new grid.
   * `components` names the u/v pair inside the metadata; the 10 m wind's by
   * default. */
  configureGrid(
    metadata: BundleMetadata,
    components: readonly [DataVariableId, DataVariableId] = [WIND_COMPONENT_IDS[0]!, WIND_COMPONENT_IDS[1]!],
  ): void {
    const grid = geoGrid(metadata);
    this.width = grid.width;
    this.height = grid.height;
    this.form = gridForm(grid);
    this.wraps = grid.wraps;
    this.spawn = gridSpawnWindow(grid);
    const [u, v] = components.map((id) => metadata.variables.find((item) => item.id === id));
    if (!u || !v || !isLinear(u.quantization) || !isLinear(v.quantization)) {
      throw new Error("vector bundle is missing linear-quantized u/v components");
    }
    this.windOffset = [u.quantization.offset, v.quantization.offset];
    this.windScale = [u.quantization.scale, v.quantization.scale];
    this.alignPoles = (packed) => alignWindPoles(packed, grid, u.quantization, v.quantization);
    this.pendingU = null;
    this.pendingV = null;
    this.uploadedU = null;
    this.interleaved = null;
    this.windUploaded = false;
  }

  /** Feed the current frame's u and v quantized code planes. */
  setWindPlanes(u: Uint8Array, v: Uint8Array): void {
    this.pendingU = u;
    this.pendingV = v;
    this.uploadWind();
    this.map?.triggerRepaint();
  }

  /** Draw every particle in one tone (r, g, b, a in 0..1), or pass null to
   * color them by speed again. */
  setInk(ink: readonly [number, number, number, number] | null): void {
    this.ink = ink;
    this.map?.triggerRepaint();
  }

  /** Keep the particles to a regional model's own footprint, or to the
   * grid alone. */
  setDomain(domain: LambertDomain | null): void {
    if (this.domain === domain) return;
    this.domain = domain;
    this.trailsStale = true;
    this.map?.triggerRepaint();
  }

  /** Run on a fixed step per `armStep` instead of the wall clock, or back
   * on the wall clock with null. */
  setFixedStep(seconds: number | null): void {
    this.fixedStep = seconds === null ? null : { seconds, armed: false };
    this.lastFrameTime = 0;
    this.map?.triggerRepaint();
  }

  /** Let the next render advance one fixed step. */
  armStep(): void {
    if (this.fixedStep) this.fixedStep.armed = true;
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.trailsStale = true;
    this.lastFrameTime = 0;
    this.map?.triggerRepaint();
  }

  /** Draw the trails on one side of a vertical split of the screen, or on
   * all of it. The particles still run everywhere, so moving the split
   * reveals trails already under way. */
  setScreenClip(clip: ScreenClip | null): void {
    const was = this.screenClip;
    if (was === clip || (was && clip && was.x === clip.x && was.keep === clip.keep)) return;
    this.screenClip = clip;
    this.map?.triggerRepaint();
  }

  hasWind(): boolean {
    return this.pendingU !== null && this.pendingV !== null;
  }

  onAdd(map: MaplibreMap, gl: WebGLRenderingContext | WebGL2RenderingContext): void {
    if (!(gl instanceof WebGL2RenderingContext)) {
      this.onUnsupported(t("webglUnavailable"));
      return;
    }
    this.map = map;
    this.gl = gl;
    map.on("move", this.requestTrailClear);
    map.on("moveend", this.onMoveEnd);
    map.on("terrain", this.onMoveEnd);
    this.seeds = null;

    // Float positions where the GPU can render to them: a 16-bit position is
    // 600 m on the ground, a step a particle at a valley's zoom never makes.
    this.floatState = gl.getExtension("EXT_color_buffer_float") !== null;
    this.updateProgram = this.createProgram(
      gl,
      QUAD_VERTEX_SHADER,
      withDefines(UPDATE_FRAGMENT_SHADER, this.stateDefines()),
      [
        "u_particles",
        "u_wind",
        "u_wind_offset",
        "u_wind_scale",
        "u_first",
        "u_step",
        "u_grid_cone",
        "u_size",
        "u_wrap",
        "u_spawn",
        "u_rand_seed",
        "u_speed_factor",
        "u_elapsed",
        "u_drop_rate",
        "u_drop_rate_bump",
        "u_max_speed",
        "u_screen_spawn",
        "u_seeds",
        "u_forward",
        "u_plane",
        "u_reseed",
        "u_globe",
        ...DOMAIN_UNIFORM_NAMES,
      ],
    );
    this.drawPrograms.clear();
    this.fadeProgram = this.createProgram(gl, QUAD_VERTEX_SHADER, FADE_FRAGMENT_SHADER, ["u_screen", "u_fade"]);
    this.screenProgram = this.createProgram(gl, QUAD_VERTEX_SHADER, SCREEN_FRAGMENT_SHADER, ["u_screen", "u_opacity"]);

    // Unit quad for the update / fade / screen passes.
    this.quadVertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.quadVertexArray);
    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    const quadPosition = gl.getAttribLocation(this.updateProgram.program, "a_pos");
    gl.enableVertexAttribArray(quadPosition);
    gl.vertexAttribPointer(quadPosition, 2, gl.FLOAT, false, 0, 0);

    // One float index per particle for the point pass.
    this.indexVertexArray = gl.createVertexArray();
    gl.bindVertexArray(this.indexVertexArray);
    const indices = new Float32Array(this.particleCount);
    for (let index = 0; index < this.particleCount; index += 1) indices[index] = index;
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    // Every variant of the point pass binds a_index here (drawProgramFor).
    gl.enableVertexAttribArray(INDEX_ATTRIBUTE);
    gl.vertexAttribPointer(INDEX_ATTRIBUTE, 1, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.framebuffer = gl.createFramebuffer();

    // Random initial particle positions, spread over the world square of
    // longitude and latitude fractions.
    if (this.floatState) {
      const state = new Float32Array(this.particleCount * 4);
      for (let index = 0; index < this.particleCount; index += 1) {
        state[index * 4] = Math.random();
        state[index * 4 + 1] = Math.random();
      }
      this.stateTextures = [
        this.createFloatTexture(gl, this.particleRes, this.particleRes, state),
        this.createFloatTexture(gl, this.particleRes, this.particleRes, state),
      ];
    } else {
      // The update pass's encoding: the low byte of each axis in r/g, the
      // high in b/a.
      const state = new Uint8Array(this.particleCount * 4);
      for (let index = 0; index < this.particleCount; index += 1) {
        for (let axis = 0; axis < 2; axis += 1) {
          const code = Math.floor(Math.random() * 65025);
          state[index * 4 + axis] = code % 255;
          state[index * 4 + 2 + axis] = Math.floor(code / 255);
        }
      }
      this.stateTextures = [
        this.createTexture(gl, gl.NEAREST, gl.RGBA, this.particleRes, this.particleRes, state),
        this.createTexture(gl, gl.NEAREST, gl.RGBA, this.particleRes, this.particleRes, state),
      ];
    }

    this.paletteTexture = this.createTexture(gl, gl.LINEAR, gl.RGBA, 256, 1, buildWindSpeedPalette());
    this.windTexture = null;
    this.windUploaded = false;
    this.screenTextures = null;
    this.screenSize = [0, 0];
    this.trailsStale = true;
    this.lastFrameTime = 0;
    this.uploadWind();
  }

  onRemove(): void {
    this.map?.off("move", this.requestTrailClear);
    this.map?.off("moveend", this.onMoveEnd);
    this.map?.off("terrain", this.onMoveEnd);
    this.map = null;
    this.gl = null;
    this.updateProgram = null;
    this.drawProgram = null;
    this.drawPrograms.clear();
    this.fadeProgram = null;
    this.screenProgram = null;
    this.quadVertexArray = null;
    this.indexVertexArray = null;
    this.framebuffer = null;
    this.windTexture = null;
    this.paletteTexture = null;
    this.stateTextures = null;
    this.screenTextures = null;
    this.windUploaded = false;
  }

  /** The point pass for this frame's projection, compiled on first use. */
  private drawProgramFor(gl: WebGL2RenderingContext, args: CustomRenderMethodInput, terrain: boolean): ProgramInfo {
    const key = `${args.shaderData.variantName}:${terrain ? "terrain" : "flat"}`;
    const cached = this.drawPrograms.get(key);
    if (cached) return cached;
    const defines = [...(terrain ? ["XUE_TERRAIN"] : []), ...this.stateDefines()];
    const info = this.createProgram(
      gl,
      withDefines(drawVertexShader(projectionPrelude(args)), defines),
      DRAW_FRAGMENT_SHADER,
      [
        "u_particles",
        "u_wind",
        "u_wind_offset",
        "u_wind_scale",
        "u_first",
        "u_step",
        "u_grid_cone",
        "u_size",
        "u_wrap",
        "u_particles_res",
        "u_point_size",
        "u_max_speed",
        "u_palette",
        "u_ink",
        "u_monochrome",
        "u_depth_ref",
        ...DOMAIN_UNIFORM_NAMES,
        ...PROJECTION_UNIFORM_NAMES,
        ...TERRAIN_UNIFORM_NAMES,
      ],
      { a_index: INDEX_ATTRIBUTE },
    );
    this.drawPrograms.set(key, info);
    return info;
  }

  private createProgram(
    gl: WebGL2RenderingContext,
    vertex: string,
    fragment: string,
    uniformNames: string[],
    attributes: Record<string, number> = {},
  ): ProgramInfo {
    return buildProgramInfo(gl, vertex, fragment, uniformNames, attributes, "wind");
  }

  private stateDefines(): string[] {
    return this.floatState ? ["XUE_FLOAT_STATE"] : [];
  }

  private createFloatTexture(
    gl: WebGL2RenderingContext,
    width: number,
    height: number,
    data: Float32Array,
  ): WebGLTexture {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
    return texture;
  }

  private createTexture(
    gl: WebGL2RenderingContext,
    filter: number,
    format: number,
    width: number,
    height: number,
    data: Uint8Array | null,
  ): WebGLTexture {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const internal = format === gl.RG ? gl.RG8 : gl.RGBA;
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, gl.UNSIGNED_BYTE, data);
    return texture;
  }

  /** Interleave the pending u/v planes into the RG wind texture. */
  private uploadWind(): void {
    const gl = this.gl;
    if (!gl || !this.pendingU || !this.pendingV || !this.width || !this.height) return;
    if (this.uploadedU === this.pendingU && this.windUploaded) return;
    const length = this.width * this.height;
    if (this.pendingU.length !== length || this.pendingV.length !== length) return;
    if (!this.interleaved || this.interleaved.length !== length * 2) {
      this.interleaved = new Uint8Array(length * 2);
    }
    const packed = this.interleaved;
    const u = this.pendingU;
    const v = this.pendingV;
    for (let index = 0; index < length; index += 1) {
      packed[index * 2] = u[index]!;
      packed[index * 2 + 1] = v[index]!;
    }
    this.alignPoles?.(packed);
    if (!this.windTexture) {
      this.windTexture = this.createTexture(gl, gl.LINEAR, gl.RG, this.width, this.height, packed);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.windTexture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, this.width, this.height, 0, gl.RG, gl.UNSIGNED_BYTE, packed);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.windTexture);
    // 1440 columns cover the full 360 degrees, so REPEAT blends across the
    // antimeridian exactly like the scalar data texture.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, this.wraps ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    this.uploadedU = this.pendingU;
    this.windUploaded = true;
  }

  private ensureScreenTextures(gl: WebGL2RenderingContext): void {
    const width = gl.canvas.width;
    const height = gl.canvas.height;
    if (this.screenTextures && this.screenSize[0] === width && this.screenSize[1] === height) return;
    this.screenTextures = [
      this.createTexture(gl, gl.NEAREST, gl.RGBA, width, height, null),
      this.createTexture(gl, gl.NEAREST, gl.RGBA, width, height, null),
    ];
    this.screenSize = [width, height];
    this.trailsStale = false;
  }

  private bindTarget(gl: WebGL2RenderingContext, texture: WebGLTexture, width: number, height: number): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.viewport(0, 0, width, height);
  }

  private bindWindUniforms(
    gl: WebGL2RenderingContext,
    info: ProgramInfo,
    particleUnit: number,
    windUnit: number,
  ): void {
    gl.uniform1i(info.uniforms.u_particles!, particleUnit);
    gl.uniform1i(info.uniforms.u_wind!, windUnit);
    gl.uniform2f(info.uniforms.u_wind_offset!, this.windOffset[0], this.windOffset[1]);
    gl.uniform2f(info.uniforms.u_wind_scale!, this.windScale[0], this.windScale[1]);
    gl.uniform2f(info.uniforms.u_first!, this.form.first[0], this.form.first[1]);
    gl.uniform2f(info.uniforms.u_step!, this.form.step[0], this.form.step[1]);
    gl.uniform4f(
      info.uniforms.u_grid_cone!,
      this.form.cone[0],
      this.form.cone[1],
      this.form.cone[2],
      this.form.cone[3],
    );
    gl.uniform2f(info.uniforms.u_size!, this.width, this.height);
    gl.uniform1f(info.uniforms.u_wrap!, this.wraps ? 1 : 0);
    setDomainUniforms(gl, info.uniforms, this.domain);
    if (info.uniforms.u_spawn) {
      gl.uniform4f(info.uniforms.u_spawn, this.spawn[0], this.spawn[1], this.spawn[2], this.spawn[3]);
    }
    gl.uniform1f(info.uniforms.u_max_speed!, this.maxSpeed);
  }

  private drawQuadTexture(
    gl: WebGL2RenderingContext,
    info: ProgramInfo,
    texture: WebGLTexture,
    value: number,
    valueName: string,
  ): void {
    gl.useProgram(info.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(info.uniforms.u_screen!, 0);
    gl.uniform1f(info.uniforms[valueName]!, value);
    gl.bindVertexArray(this.quadVertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  /** The clip w of the ground under the screen's centre, through the
   * plane's main matrix — what the point pass weighs each particle's own
   * depth against — or 0 on the globe, whose w is not a distance over the
   * ground. The centre's height is the terrain's where there is one, as
   * the seeds take it; flat, w is the same everywhere and the weight 1. */
  private depthReference(input: CustomRenderMethodInput): number {
    if (!this.map || isGlobe(input)) return 0;
    const matrix = input.defaultProjectionData.mainMatrix as ArrayLike<number>;
    const center = this.map.getCenter();
    const mx = (center.lng + 180) / 360;
    const my = mercatorY(center.lat);
    const plane = this.map.getTerrain() ? (this.map.queryTerrainElevation(center) ?? 0) : 0;
    const w = matrix[3]! * mx + matrix[7]! * my + matrix[11]! * plane + matrix[15]!;
    return Number.isFinite(w) && w > 0 ? w : 0;
  }

  /** What screen-space seeding needs this frame, or null where it is off:
   * on the globe and while the view still holds a large part of the world. */
  private screenSeeding(
    input: CustomRenderMethodInput,
  ): { forward: Float32Array; seeds: Float32Array; plane: number } | null {
    if (!this.map || isGlobe(input) || this.map.getZoom() < SCREEN_SEEDING_ZOOM) return null;
    const forward = Array.from(input.defaultProjectionData.mainMatrix as ArrayLike<number>);
    this.lastMatrix = forward;
    if (!this.seeds) {
      // Never inside a render: unproject reads the terrain's framebuffer and
      // leaves the default one bound under whatever pass is drawing.
      if (!this.seedRefreshQueued && !this.seedsAttempted) {
        this.seedRefreshQueued = true;
        window.setTimeout(() => {
          this.seedRefreshQueued = false;
          this.refreshSeeds();
          this.map?.triggerRepaint();
        }, 0);
      }
      return null;
    }
    return {
      forward: new Float32Array(forward),
      seeds: this.seeds.points,
      plane: this.seeds.plane,
    };
  }

  /** The ground under a lattice of screen points, through the map's own
   * unproject (which reads the terrain where there is one): a few dozen
   * reads, so done when the camera settles, not every frame. Up each column
   * the ground must keep receding from the bottom of the screen; where it
   * stops, the column has reached the sky. */
  private refreshSeeds(): void {
    const map = this.map;
    const matrix = this.lastMatrix;
    if (!map || !matrix || map.getZoom() < SCREEN_SEEDING_ZOOM) {
      this.seeds = null;
      return;
    }
    this.seedsAttempted = true;
    const canvas = map.getCanvas();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const plane = map.getTerrain() ? (map.queryTerrainElevation(map.getCenter()) ?? 0) : 0;
    const points = new Float32Array(SEED_LATTICE * SEED_LATTICE * 3);
    let valid = 0;
    for (let column = 0; column < SEED_LATTICE; column += 1) {
      const x = (column / (SEED_LATTICE - 1)) * width;
      let origin: [number, number] | null = null;
      let reach = -1;
      let sky = false;
      for (let row = SEED_LATTICE - 1; row >= 0; row -= 1) {
        const at = (row * SEED_LATTICE + column) * 3;
        const ground = sky ? null : map.unproject([x, (row / (SEED_LATTICE - 1)) * height]);
        const mx = ground ? (ground.lng + 180) / 360 : 0;
        const my = ground ? mercatorY(ground.lat) : 0;
        origin ??= [mx, my];
        const distance = Math.hypot(mx - origin[0], my - origin[1]);
        const w = matrix[3]! * mx + matrix[7]! * my + matrix[11]! * plane + matrix[15]!;
        if (!ground || !Number.isFinite(my) || distance < reach || w <= 0) {
          sky = true;
          points[at + 2] = -1;
          continue;
        }
        reach = distance;
        points[at] = mx / w;
        points[at + 1] = my / w;
        points[at + 2] = 1 / w;
        valid += 1;
      }
    }
    this.seeds = valid >= 4 ? { points, plane } : null;
    this.reseed = this.seeds !== null;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: unknown): void {
    if (!(gl instanceof WebGL2RenderingContext)) return;
    if (
      !this.visible ||
      !this.windUploaded ||
      !this.windTexture ||
      !this.stateTextures ||
      !this.updateProgram ||
      !this.map ||
      !this.fadeProgram ||
      !this.screenProgram
    ) {
      return;
    }
    const input = args as CustomRenderMethodInput;
    if (!input?.shaderData || !input.defaultProjectionData) return;
    const tiles = surfaceTiles(this.map, input);
    this.drawProgram = this.drawProgramFor(gl, input, tiles !== null);

    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const previousViewport = gl.getParameter(gl.VIEWPORT) as Int32Array;

    this.ensureScreenTextures(gl);
    const fixed = this.fixedStep;
    if (fixed && !fixed.armed && !this.trailsStale) {
      // Held between an export's captures: the last trails as they were.
      this.compositeTrails(gl, this.screenTextures![0], previousFramebuffer, previousViewport);
      return;
    }
    let elapsed: number;
    if (fixed) {
      elapsed = fixed.armed ? fixed.seconds : 0;
      fixed.armed = false;
    } else {
      const now = performance.now();
      elapsed = this.lastFrameTime === 0 ? 0 : Math.min((now - this.lastFrameTime) / 1000, 0.1);
      this.lastFrameTime = now;
    }
    const [previousScreen, targetScreen] = this.screenTextures!;
    const [currentState, nextState] = this.stateTextures;
    const [screenWidth, screenHeight] = this.screenSize;

    gl.disable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.DEPTH_TEST);

    // 1. Trails: previous screen faded into the target, particles on top.
    this.bindTarget(gl, targetScreen, screenWidth, screenHeight);
    if (this.trailsStale) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Also clear the other screen texture so the next swap starts clean.
      this.bindTarget(gl, previousScreen, screenWidth, screenHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.bindTarget(gl, targetScreen, screenWidth, screenHeight);
      this.trailsStale = false;
    } else {
      this.drawQuadTexture(gl, this.fadeProgram, previousScreen, this.options.fadeOpacity, "u_fade");
    }

    const draw = this.drawProgram;
    gl.useProgram(draw.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, currentState);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.windTexture);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.paletteTexture);
    this.bindWindUniforms(gl, draw, 0, 1);
    gl.uniform1i(draw.uniforms.u_palette!, 2);
    const ink = this.ink;
    gl.uniform1f(draw.uniforms.u_monochrome!, ink ? 1 : 0);
    gl.uniform4f(draw.uniforms.u_ink!, ink?.[0] ?? 1, ink?.[1] ?? 1, ink?.[2] ?? 1, ink?.[3] ?? 1);
    gl.uniform1f(draw.uniforms.u_particles_res!, this.particleRes);
    gl.uniform1f(draw.uniforms.u_point_size!, Math.min(3, Math.max(1, 1.3 * (window.devicePixelRatio || 1))));
    gl.uniform1f(draw.uniforms.u_depth_ref!, this.depthReference(input));
    gl.bindVertexArray(this.indexVertexArray);
    if (tiles) {
      for (const tile of tiles) {
        bindSurfaceTile(gl, draw.uniforms, tile, DEM_TEXTURE_UNIT, null, DEPTH_TEXTURE_UNIT);
        gl.drawArrays(gl.POINTS, 0, this.particleCount);
      }
    } else {
      setProjectionUniforms(gl, draw.uniforms, input.defaultProjectionData);
      for (const worldOffset of isGlobe(input) ? [0] : [-1, 0, 1]) {
        gl.uniform4f(draw.uniforms.u_tile!, worldOffset, 0, 1, 0);
        gl.drawArrays(gl.POINTS, 0, this.particleCount);
      }
    }
    gl.bindVertexArray(null);

    // 2. Advance the simulation into the ping-pong state texture.
    if (this.animate && elapsed > 0) {
      this.bindTarget(gl, nextState, this.particleRes, this.particleRes);
      const update = this.updateProgram;
      gl.useProgram(update.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, currentState);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.windTexture);
      this.bindWindUniforms(gl, update, 0, 1);
      gl.uniform1f(update.uniforms.u_rand_seed!, Math.random());
      gl.uniform1f(
        update.uniforms.u_speed_factor!,
        this.options.speedFactor * this.pace * zoomPace(this.map.getZoom()),
      );
      const seeding = this.screenSeeding(input);
      gl.uniform1f(update.uniforms.u_screen_spawn!, seeding ? 1 : 0);
      gl.uniform1f(update.uniforms.u_globe!, isGlobe(input) ? 1 : 0);
      if (seeding) {
        gl.uniformMatrix4fv(update.uniforms.u_forward!, false, seeding.forward);
        gl.uniform3fv(update.uniforms.u_seeds!, seeding.seeds);
        gl.uniform1f(update.uniforms.u_plane!, seeding.plane);
      }
      gl.uniform1f(update.uniforms.u_reseed!, seeding && this.reseed ? 1 : 0);
      if (seeding) this.reseed = false;
      gl.uniform1f(update.uniforms.u_elapsed!, elapsed);
      gl.uniform1f(update.uniforms.u_drop_rate!, this.options.dropRate);
      gl.uniform1f(update.uniforms.u_drop_rate_bump!, this.options.dropRateBump);
      gl.bindVertexArray(this.quadVertexArray);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.bindVertexArray(null);
      this.stateTextures = [nextState, currentState];
    }

    // 3. Composite the fresh trail texture onto the map.
    this.compositeTrails(gl, targetScreen, previousFramebuffer, previousViewport);
    this.screenTextures = [targetScreen, previousScreen];

    if (this.animate && !fixed) this.map?.triggerRepaint();
  }

  private compositeTrails(
    gl: WebGL2RenderingContext,
    trails: WebGLTexture,
    framebuffer: WebGLFramebuffer | null,
    viewport: Int32Array,
  ): void {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(viewport[0]!, viewport[1]!, viewport[2]!, viewport[3]!);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const clip = this.screenClip;
    if (!clip) {
      this.drawQuadTexture(gl, this.screenProgram!, trails, this.options.opacity, "u_opacity");
      return;
    }
    // The map's own scissor state is put back as it was found.
    const scissored = gl.isEnabled(gl.SCISSOR_TEST);
    const box = gl.getParameter(gl.SCISSOR_BOX) as Int32Array;
    const cssWidth = this.map?.getCanvas().clientWidth || viewport[2]!;
    const split = Math.round((clip.x * viewport[2]!) / cssWidth);
    gl.enable(gl.SCISSOR_TEST);
    if (clip.keep === "right")
      gl.scissor(viewport[0]! + split, viewport[1]!, Math.max(0, viewport[2]! - split), viewport[3]!);
    else gl.scissor(viewport[0]!, viewport[1]!, Math.max(0, split), viewport[3]!);
    this.drawQuadTexture(gl, this.screenProgram!, trails, this.options.opacity, "u_opacity");
    gl.scissor(box[0]!, box[1]!, box[2]!, box[3]!);
    if (!scissored) gl.disable(gl.SCISSOR_TEST);
  }
}
