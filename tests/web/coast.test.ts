import Point from "@mapbox/point-geometry";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { describe, expect, it } from "vitest";
import { borrowDepth, COAST_PROPERTY, childAddresses, OPEN_LAND_PROPERTY, refineCoast } from "../../web/src/map/coast";
import { borrowCoast, clipRing, openPolarCoastTile, openRings, rawFields, seamless } from "../../web/src/map/coasttile";

describe("polar coast", () => {
  const point = (x: number, y: number) => new Point(x, y);

  it("opens a ring along the tile's south edge, a margin short of it", () => {
    // The coast stops 32 units (a 128th of the tile) short of the edge, so
    // no stroke reaches the rows MapLibre's terrain cap stretches to the pole.
    const ring = [point(0, 0), point(4096, 0), point(4096, 4224), point(0, 4224), point(0, 0)];
    const lines = openRings([ring], 4096, false)!;
    expect(lines.map((line) => line.map((p) => [p.x, p.y]))).toEqual([
      [
        [0, 0],
        [4096, 0],
        [4096, 4064],
      ],
      [
        [0, 4064],
        [0, 0],
      ],
    ]);
  });

  it("opens land that comes within the margin of the edge", () => {
    const ring = [point(100, 4000), point(200, 4080), point(300, 4000), point(100, 4000)];
    const lines = openRings([ring], 4096, false)!;
    const ys = lines.flat().map((p) => p.y);
    expect(Math.max(...ys)).toBe(4064);
  });

  it("stops short of the north edge too on z0's one tile", () => {
    const ring = [point(0, -128), point(4096, -128), point(4096, 2000), point(0, 2000), point(0, -128)];
    const ys = openRings([ring], 4096, true)!
      .flat()
      .map((p) => p.y);
    expect(Math.min(...ys)).toBe(32);
  });

  it("leaves land that stays inside the tile closed", () => {
    expect(openRings([[point(10, 10), point(20, 10), point(20, 20), point(10, 10)]], 4096, false)).toBeNull();
  });

  it("marks the open land and adds its coast as lines", () => {
    const polygon: VectorTileFeatureLike = {
      type: 3,
      properties: { kind: "earth" },
      id: 1,
      extent: 4096,
      loadGeometry: () => [[point(0, 3000), point(4096, 3000), point(4096, 4224), point(0, 4224), point(0, 3000)]],
    };
    const source = fromVectorTileJs({
      layers: {
        earth: { version: 2, name: "earth", extent: 4096, length: 1, feature: () => polygon },
      },
    });
    const opened = openPolarCoastTile(source.slice().buffer as ArrayBuffer, false);
    const tile = new VectorTile(new PbfReader(new Uint8Array(opened)));
    const earth = tile.layers.earth!;
    const features = Array.from({ length: earth.length }, (_, at) => earth.feature(at));
    expect(features.map((feature) => feature.type)).toEqual([3, 2]);
    expect(features[0]!.properties[OPEN_LAND_PROPERTY]).toBe(true);
    expect(features[0]!.properties.kind).toBe("earth");
    expect(features[1]!.properties[COAST_PROPERTY]).toBe(true);
    const ys = features[1]!
      .loadGeometry()
      .flat()
      .map((p) => p.y);
    expect(Math.max(...ys)).toBe(4064);
  });

  it("encodes only the land layer again and keeps every other layer's bytes", () => {
    const land: VectorTileFeatureLike = {
      type: 3,
      properties: { kind: "earth" },
      id: 1,
      extent: 4096,
      loadGeometry: () => [[point(0, 3000), point(4096, 3000), point(4096, 4224), point(0, 4224), point(0, 3000)]],
    };
    const label: VectorTileFeatureLike = {
      type: 1,
      properties: { name: "Ross Ice Shelf", "name:ja": "ロス棚氷", population: 1.5, rank: -3 },
      id: 7,
      extent: 4096,
      loadGeometry: () => [[point(2000, 3900)]],
    };
    const source = fromVectorTileJs({
      layers: {
        places: { version: 2, name: "places", extent: 4096, length: 1, feature: () => label },
        earth: { version: 2, name: "earth", extent: 4096, length: 1, feature: () => land },
        water: { version: 2, name: "water", extent: 4096, length: 1, feature: () => ({ ...label, type: 3 }) },
      },
    });
    const bytes = source.slice();
    const opened = new Uint8Array(openPolarCoastTile(bytes.buffer as ArrayBuffer, false));
    const layersOf = (data: Uint8Array) =>
      rawFields(data)
        .filter((field) => field.field === 3)
        .map((field) => data.subarray(field.start, field.end));
    const before = layersOf(bytes);
    const after = layersOf(opened);
    expect(after.length).toBe(3);
    // places and water, byte for byte and in their places; earth changed.
    expect(Array.from(after[0]!)).toEqual(Array.from(before[0]!));
    expect(Array.from(after[2]!)).toEqual(Array.from(before[2]!));
    expect(Array.from(after[1]!)).not.toEqual(Array.from(before[1]!));
    const tile = new VectorTile(new PbfReader(opened));
    expect(Object.keys(tile.layers)).toEqual(["places", "earth", "water"]);
    expect(tile.layers.places!.feature(0).properties).toEqual(label.properties);
    expect(tile.layers.earth!.length).toBe(2);
  });

  it("returns a tile with no land at the edge as it came", () => {
    const island: VectorTileFeatureLike = {
      type: 3,
      properties: { kind: "earth" },
      id: 1,
      extent: 4096,
      loadGeometry: () => [[point(10, 10), point(20, 10), point(20, 20), point(10, 10)]],
    };
    const source = fromVectorTileJs({
      layers: { earth: { version: 2, name: "earth", extent: 4096, length: 1, feature: () => island } },
    });
    const data = source.slice().buffer as ArrayBuffer;
    expect(openPolarCoastTile(data, false)).toBe(data);
  });
});

describe("rawFields", () => {
  it("splits a message into its fields, keys included", () => {
    // field 1 varint 150; field 3 bytes "ab"; field 2 fixed64; field 4 fixed32
    const bytes = new Uint8Array([
      0x08, 0x96, 0x01, 0x1a, 0x02, 0x61, 0x62, 0x11, 1, 2, 3, 4, 5, 6, 7, 8, 0x25, 1, 2, 3, 4,
    ]);
    expect(rawFields(bytes)).toEqual([
      { field: 1, start: 0, payload: 1, end: 3 },
      { field: 3, start: 3, payload: 5, end: 7 },
      { field: 2, start: 7, payload: 8, end: 16 },
      { field: 4, start: 16, payload: 17, end: 21 },
    ]);
  });

  it("refuses a truncated message", () => {
    expect(() => rawFields(new Uint8Array([0x1a, 0x05, 0x61]))).toThrow();
  });
});

describe("borrowed coast", () => {
  const point = (x: number, y: number) => new Point(x, y);
  const xy = (points: Point[]) => points.map((p) => [p.x, p.y]);
  const polygon = (kind: string, ring: Point[]): VectorTileFeatureLike => ({
    type: 3,
    properties: { kind },
    id: 1,
    extent: 4096,
    loadGeometry: () => [ring],
  });
  const tileOf = (layers: Record<string, VectorTileFeatureLike[]>) =>
    fromVectorTileJs({
      layers: Object.fromEntries(
        Object.entries(layers).map(([name, features]) => [
          name,
          { version: 2, name, extent: 4096, length: features.length, feature: (at: number) => features[at]! },
        ]),
      ),
    }).slice().buffer as ArrayBuffer;
  const square = (x0: number, y0: number, x1: number, y1: number) => [
    point(x0, y0),
    point(x1, y0),
    point(x1, y1),
    point(x0, y1),
    point(x0, y0),
  ];

  it("borrows as many zooms as Mercator magnifies, toward 1:10m and OSM only", () => {
    // z5 rows: the middle of row 4 lies near 78.1°, of row 8 near 64.2°, of row 9 near 58.8°.
    expect(borrowDepth(5, 4)).toBe(1);
    expect(borrowDepth(5, 8)).toBe(1);
    expect(borrowDepth(5, 9)).toBe(0);
    // z4: two zooms (to OSM's z6) past 75.5°, one (to 1:10m) from 60°.
    expect(borrowDepth(4, 1)).toBe(2);
    expect(borrowDepth(4, 4)).toBe(1);
    expect(borrowDepth(4, 8)).toBe(0);
    // z3 reaches 1:10m only two zooms down; z2 would stay in 1:50m.
    expect(borrowDepth(3, 0)).toBe(2);
    expect(borrowDepth(3, 2)).toBe(0);
    expect(borrowDepth(2, 0)).toBe(0);
    // The south mirrors the north, and OSM's own zooms borrow nothing.
    expect(borrowDepth(4, 14)).toBe(2);
    expect(borrowDepth(6, 0)).toBe(0);
  });

  it("names the children row by row", () => {
    expect(childAddresses(4, 3, 1, 1)).toEqual([
      { z: 5, x: 6, y: 2, column: 0, row: 0 },
      { z: 5, x: 7, y: 2, column: 1, row: 0 },
      { z: 5, x: 6, y: 3, column: 0, row: 1 },
      { z: 5, x: 7, y: 3, column: 1, row: 1 },
    ]);
    expect(childAddresses(4, 0, 0, 2)).toHaveLength(16);
  });

  it("clips a ring to the square and keeps its winding", () => {
    const clipped = clipRing(square(-100, 1000, 2000, 5000), 4096);
    expect(xy(clipped)).toEqual([
      [0, 4096],
      [0, 1000],
      [2000, 1000],
      [2000, 4096],
      [0, 4096],
    ]);
    expect(clipRing(square(5000, 5000, 6000, 6000), 4096)).toEqual([]);
  });

  it("joins a shore that runs through the ring's first point", () => {
    // Starts mid-shore: the shore is x = 2000 from y 1000 down past the bottom.
    const ring = [
      point(2000, 3000),
      point(2000, 5000),
      point(-100, 5000),
      point(-100, 1000),
      point(2000, 1000),
      point(2000, 3000),
    ];
    const lines = seamless(clipRing(ring, 4096), 4096);
    expect(lines).toHaveLength(1);
    expect(xy(lines[0]!)).toEqual([
      [0, 1000],
      [2000, 1000],
      [2000, 3000],
      [2000, 4096],
    ]);
  });

  it("leaves the square's sides out of the coast", () => {
    const lines = seamless(clipRing(square(-100, 1000, 2000, 5000), 4096), 4096);
    expect(lines.map(xy)).toEqual([
      [
        [0, 1000],
        [2000, 1000],
        [2000, 4096],
      ],
    ]);
  });

  it("takes land and ocean from the children and keeps the parent's other water", () => {
    const parent = tileOf({
      earth: [polygon("earth", square(-64, -64, 2048, 4160))],
      water: [polygon("ocean", square(2048, -64, 4160, 4160)), polygon("lake", square(100, 100, 200, 200))],
      places: [{ type: 1, properties: { name: "Svalbard" }, id: 9, extent: 4096, loadGeometry: () => [[point(5, 5)]] }],
    });
    // Two children side by side: land in the left one runs past its east side.
    const left = tileOf({ earth: [polygon("earth", square(-64, -64, 4160, 4160))] });
    const right = tileOf({
      earth: [polygon("earth", square(-64, -64, 1000, 4160))],
      water: [polygon("ocean", square(1000, -64, 4160, 4160))],
    });
    const out = borrowCoast(
      parent,
      [
        { z: 1, x: 0, y: 0, column: 0, row: 0, data: left },
        { z: 1, x: 1, y: 0, column: 1, row: 0, data: right },
      ],
      1,
      false,
    );
    const tile = new VectorTile(new PbfReader(new Uint8Array(out)));
    expect(Object.keys(tile.layers)).toEqual(["earth", "water", "places"]);
    const earth = Array.from({ length: tile.layers.earth!.length }, (_, at) => tile.layers.earth!.feature(at));
    const polygons = earth.filter((f) => f.type === 3);
    expect(polygons).toHaveLength(2);
    expect(polygons.every((f) => f.properties[OPEN_LAND_PROPERTY] === true)).toBe(true);
    // The children's halves: x 0–2048 and 2048–2548 of the parent.
    expect(xy(polygons[1]!.loadGeometry()[0]!)).toEqual([
      [2048, 2048],
      [2048, 0],
      [2548, 0],
      [2548, 2048],
      [2048, 2048],
    ]);
    // The coast is the one true shore, x = 2548, not the seam or the edges.
    const coast = earth.filter((f) => f.type === 2);
    expect(coast).toHaveLength(1);
    expect(coast[0]!.properties[COAST_PROPERTY]).toBe(true);
    expect(coast[0]!.loadGeometry().map(xy)).toEqual([
      [
        [2548, 0],
        [2548, 2048],
      ],
    ]);
    const water = Array.from({ length: tile.layers.water!.length }, (_, at) => tile.layers.water!.feature(at));
    expect(water.map((f) => f.properties.kind)).toEqual(["ocean", "lake"]);
    expect(tile.layers.places!.feature(0).properties.name).toBe("Svalbard");
  });

  it("stops the borrowed coast short of the polar edge in the bottom row", () => {
    const parent = tileOf({ earth: [polygon("earth", square(-64, 2000, 4160, 4160))] });
    const child = tileOf({ earth: [polygon("earth", square(-64, 3000, 2000, 4160))] });
    const children = [0, 1].flatMap((row) =>
      [0, 1].map((column) => ({ z: 1, x: column, y: row, column, row, data: row === 1 ? child : new ArrayBuffer(0) })),
    );
    const tile = new VectorTile(new PbfReader(new Uint8Array(borrowCoast(parent, children, 1, true))));
    const earth = tile.layers.earth!;
    const coast = Array.from({ length: earth.length }, (_, at) => earth.feature(at)).filter((f) => f.type === 2);
    const ys = coast.flatMap((f) =>
      f
        .loadGeometry()
        .flat()
        .map((p) => p.y),
    );
    expect(Math.max(...ys)).toBe(4064);
  });

  it("keeps the parent's own coast when a child does not come", async () => {
    const parent = tileOf({ earth: [polygon("earth", square(10, 10, 20, 20))] });
    const failing = () => Promise.reject(new Error("offline"));
    // z4 row 1 borrows from z6; nothing reaches the polar edge there.
    expect(await refineCoast(Promise.resolve(parent), 4, 3, 1, failing)).toBe(parent);
  });

  it("does not fetch children for a tile that needs none", async () => {
    const parent = tileOf({ earth: [polygon("earth", square(10, 10, 20, 20))] });
    let fetched = 0;
    const fetchTile = async () => {
      fetched += 1;
      return new ArrayBuffer(0);
    };
    expect(await refineCoast(Promise.resolve(parent), 5, 3, 12, fetchTile)).toBe(parent);
    expect(fetched).toBe(0);
  });
});
