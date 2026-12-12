import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, GeoJSONWrapper } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { describe, expect, it } from "vitest";
import { polarCoastTile } from "../../web/src/map/polarcoast";
import { coastRequest } from "../../web/src/map/polarcoastprotocol";

function fixture(bottom: number): ArrayBuffer {
  const earth = new GeoJSONWrapper([
    {
      type: 3,
      id: 1,
      tags: { kind: "earth" },
      geometry: [
        [
          [0, 3800],
          [2000, 3600],
          [4096, 3800],
          [4096, bottom],
          [0, bottom],
          [0, 3800],
        ],
      ],
    },
    {
      type: 3,
      id: 2,
      tags: { kind: "island" },
      geometry: [
        [
          [700, 700],
          [720, 680],
          [740, 700],
          [700, 700],
        ],
      ],
    },
  ]);
  earth.name = "earth";
  const places = new GeoJSONWrapper([{ type: 1, tags: { name: "昆仑站" }, geometry: [[12, 3400]] }]);
  places.name = "places";
  return fromVectorTileJs({ layers: { earth, places } }).slice().buffer;
}

describe("globe coastline", () => {
  it("leaves ordinary tiles on the native path and preserves the configured tile URL", () => {
    const url = "https://example.com/tiles/abc.mvt?version=1";
    expect(coastRequest(url)).toBeUndefined();
    expect(coastRequest(`${url}#xue-coast/2/1/2`)).toEqual({ url });
    expect(coastRequest(`${url}#xue-coast/2/1/3`)).toEqual({ url: `xue-coast://1/3/${url}` });
    const data = fixture(4000);
    expect(polarCoastTile(data, 0, 0)).toBe(data);
  });

  it("keeps the fill, opens the coastline at the date line and preserves the islands and names", () => {
    const data = fixture(4096);
    const original = new VectorTile(new PbfReader(data)).layers.earth!;
    const tile = new VectorTile(new PbfReader(polarCoastTile(data, 0, 0)));
    const earth = tile.layers.earth!;
    expect(earth.feature(0).loadGeometry()).toEqual(original.feature(0).loadGeometry());
    expect(earth.feature(0).properties.xue_coast).toBe(false);
    const line = earth.feature(1);
    expect(line.type).toBe(2);
    expect(line.properties.xue_coast).toBe(true);
    expect(line.loadGeometry()).toEqual([original.feature(0).loadGeometry()[0]!.slice(0, 3)]);
    expect(earth.feature(2).loadGeometry()).toEqual(original.feature(1).loadGeometry());
    expect(earth.feature(2).properties).toEqual({ kind: "island" });
    expect(tile.layers.places!.feature(0).properties.name).toBe("昆仑站");
  });

  it("stops an interior tile's coast before the row terrain stretches to the pole", () => {
    const tile = new VectorTile(new PbfReader(polarCoastTile(fixture(4096), 1, 3)));
    const coast = tile.layers.earth!.feature(1).loadGeometry().flat();
    expect(coast.some(({ x, y }) => x === 2000 && y === 3600)).toBe(true);
    expect(Math.max(...coast.map(({ y }) => y))).toBe(4080);
    expect(tile.layers.earth!.feature(0).bbox()[3]).toBe(4096);
  });
});
