// The MapLibre members the shell reads that are no public API: underscored
// fields of the map and the locate control, and the terrain's tile manager
// and GPU data that the raster layer drapes itself over. Each read is
// written to fall back quietly (a flat field under the relief, an English
// button, a flickering export), so a rename in an upgrade would fail
// nothing else. This holds each name to the installed maplibre-gl: its
// declarations (checked by `tsc`, since `projection.ts` reads the terrain
// through a structural cast the compiler does not check), its unminified
// build class by class, and the minified build the page ships.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GeolocateControl, Map as MaplibreMap } from "maplibre-gl";
import { describe, expect, expectTypeOf, it } from "vitest";

const DIST = resolve(import.meta.dirname, "../../node_modules/maplibre-gl/dist");
const DEV_BUILD = readFileSync(resolve(DIST, "maplibre-gl-dev.mjs"), "utf8");
const SHIPPED_BUILD = readFileSync(resolve(DIST, "maplibre-gl.mjs"), "utf8");

/** One class of the unminified build: from its `var Name = class` line to
 * the next top-level `var`. */
function classBody(name: string): string {
  const start = DEV_BUILD.indexOf(`\nvar ${name} = class`);
  if (start < 0) throw new Error(`maplibre-gl-dev.mjs has no class ${name}`);
  const end = DEV_BUILD.indexOf("\nvar ", start + 1);
  return DEV_BUILD.slice(start, end < 0 ? undefined : end);
}

/** One method's body within a class, to its first line closing at the
 * method's own indent. */
function methodBody(body: string, signature: string): string {
  const start = body.indexOf(`\n\t${signature} {`);
  if (start < 0) throw new Error(`no method ${signature}`);
  const end = body.indexOf("\n\t}", start);
  return body.slice(start, end);
}

type Terrain = MaplibreMap["terrain"];
type TerrainData = ReturnType<Terrain["getTerrainData"]>;

/** Every internal read, where it is made and why. */
const INTERNALS: readonly { name: string; owner: string; text: string; why: string }[] = [
  {
    name: "_fadeDuration",
    owner: "Map$1",
    text: "this._fadeDuration =",
    why: "features/export/exportsheet.ts sets it to 0 while a loop is exported, so contour labels placed anew in each picture are captured at full strength rather than mid-fade",
  },
  {
    name: "_locale",
    owner: "Map$1",
    text: "this._locale =",
    why: "app/main.ts writes the locate button's two strings into the map's UI strings, which MapLibre reads again when the position fails, so the button follows the page's language",
  },
  {
    name: "_geolocateButton",
    owner: "GeolocateControl",
    text: "this._geolocateButton =",
    why: "app/main.ts names the locate button and spins it while the browser looks for the position",
  },
  {
    name: "_container",
    owner: "GeolocateControl",
    text: "this._container =",
    why: "app/main.ts adds the class that places the locate control in the right-edge column",
  },
  {
    name: "terrain",
    owner: "Map$1",
    text: "this.terrain =",
    why: "render/projection.ts reads the map's terrain to drape the raster layer over the relief",
  },
  {
    name: "tileManager",
    owner: "Terrain",
    text: "this.tileManager = new TerrainTileManager",
    why: "render/projection.ts lists the terrain tiles on screen through it (surfaceTiles, terrainDepthTexture)",
  },
  {
    name: "getRenderableTiles",
    owner: "TerrainTileManager",
    text: "\tgetRenderableTiles() {",
    why: "render/projection.ts: the terrain tiles a layer draws itself over, one draw per tile",
  },
  {
    name: "getTerrainData",
    owner: "Terrain",
    text: "\tgetTerrainData(tileID) {",
    why: "render/projection.ts: each tile's DEM texture, its matrix, unpack vector and exaggeration, and the packed depth texture",
  },
  {
    name: "meshSize",
    owner: "Terrain",
    text: "this.meshSize =",
    why: "render/projection.ts::terrainMeshSize: the cells per side of the terrain's mesh, which a draped layer matches",
  },
  {
    name: "tileID",
    owner: "Tile",
    text: "this.tileID =",
    why: "render/projection.ts reads the DEM source tile's zoom off the terrain data's tile, for the ground size of a DEM texel",
  },
];

/** The fields of `getTerrainData`'s result that `surfaceTiles` reads. */
const TERRAIN_DATA_FIELDS = [
  '"u_terrain_dim":',
  '"u_terrain_matrix":',
  '"u_terrain_unpack":',
  '"u_terrain_exaggeration":',
  "texture:",
  "depthTexture:",
  "tile:",
];

describe("MapLibre internals the shell relies on", () => {
  it("are declared by the installed types", () => {
    expectTypeOf<MaplibreMap["_fadeDuration"]>().toEqualTypeOf<number>();
    expectTypeOf<MaplibreMap["_locale"]>().toEqualTypeOf<Record<string, string>>();
    expectTypeOf<GeolocateControl["_geolocateButton"]>().toEqualTypeOf<HTMLButtonElement>();
    expectTypeOf<GeolocateControl["_container"]>().toEqualTypeOf<HTMLElement>();
    expectTypeOf<Terrain["meshSize"]>().toEqualTypeOf<number>();
    expectTypeOf<Terrain["tileManager"]["getRenderableTiles"]>().toBeFunction();
    expectTypeOf<Terrain["getTerrainData"]>().toBeFunction();
    expectTypeOf<TerrainData["u_terrain_dim"]>().toEqualTypeOf<number>();
    expectTypeOf<TerrainData["u_terrain_exaggeration"]>().toEqualTypeOf<number>();
    expectTypeOf<TerrainData["u_terrain_unpack"]>().toEqualTypeOf<number[]>();
    expectTypeOf<TerrainData["texture"]>().toEqualTypeOf<WebGLTexture>();
    expectTypeOf<TerrainData["depthTexture"]>().toEqualTypeOf<WebGLTexture>();
    expectTypeOf<TerrainData["tile"]["tileID"]["canonical"]["z"]>().toEqualTypeOf<number>();
    expectTypeOf<TerrainData["tile"]["dem"]["dim"]>().toEqualTypeOf<number>();
  });

  for (const { name, owner, text, why } of INTERNALS) {
    it(`${owner}.${name} exists`, () => {
      expect(classBody(owner), why).toContain(text);
      expect(SHIPPED_BUILD, why).toContain(name);
    });
  }

  it("Terrain.getTerrainData returns every field surfaceTiles reads", () => {
    const body = methodBody(classBody("Terrain"), "getTerrainData(tileID)");
    for (const field of TERRAIN_DATA_FIELDS) expect(body).toContain(field);
    for (const field of TERRAIN_DATA_FIELDS) expect(SHIPPED_BUILD).toContain(field.replace(/[":]/g, ""));
  });
});
