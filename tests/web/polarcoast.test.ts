import Point from "@mapbox/point-geometry";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { describe, expect, it } from "vitest";
import { COAST_PROPERTY, OPEN_LAND_PROPERTY } from "../../web/src/map/polarcoast";
import { openPolarCoastTile, openRings, rawFields } from "../../web/src/map/polarcoasttile";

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
