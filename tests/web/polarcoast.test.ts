import Point from "@mapbox/point-geometry";
import { VectorTile } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { describe, expect, it } from "vitest";
import { COAST_PROPERTY, OPEN_LAND_PROPERTY } from "../../web/src/map/polarcoast";
import { openPolarCoastTile, openRings } from "../../web/src/map/polarcoasttile";

describe("polar coast", () => {
  const point = (x: number, y: number) => new Point(x, y);

  it("opens a ring along the tile's south edge", () => {
    const ring = [point(0, 0), point(4096, 0), point(4096, 4224), point(0, 4224), point(0, 0)];
    const lines = openRings([ring], 4096, false)!;
    expect(lines.map((line) => line.map((p) => [p.x, p.y]))).toEqual([
      [
        [0, 0],
        [4096, 0],
        [4096, 4096],
      ],
      [
        [0, 4096],
        [0, 0],
      ],
    ]);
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
    expect(Math.max(...ys)).toBe(4096);
  });
});
