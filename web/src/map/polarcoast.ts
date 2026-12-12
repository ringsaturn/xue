import { VectorTileLayer } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";

type Ring = ReturnType<VectorTileFeatureLike["loadGeometry"]>[number];

/** The edge closing Antarctica across the bottom of the Mercator world
 * becomes a circle on a globe. Keep the actual coastline, including the
 * two ends that meet at the antimeridian, as open lines for the stroke. */
function coastLines(rings: Ring[], extent: number, x: number, last: number): Ring[] | null {
  const lines: Ring[] = [];
  // Terrain stretches the last row of the draped texture to the pole.
  // Leave room for the round line cap and its antialiasing. Intersect
  // the stroke with this limit, never move the polygon or its fill.
  const limit = Math.floor(extent * (1 - 2 / 512));
  function endpoint(point: Ring[number], other: Ring[number]) {
    if (point.y <= limit) return point;
    const clipped = point.clone();
    clipped.x = Math.round(point.x + ((other.x - point.x) * (limit - point.y)) / (other.y - point.y));
    clipped.y = limit;
    return clipped;
  }
  let clipped = false;
  for (const ring of rings) {
    let line: Ring = [];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      if (
        (a.y >= limit && b.y >= limit) ||
        (a.x === b.x && ((x === 0 && a.x === 0) || (x === last && a.x === extent)) && Math.max(a.y, b.y) >= extent)
      ) {
        clipped = true;
        line = [];
        continue;
      }
      if (!line.length) {
        line.push(endpoint(a, b));
        lines.push(line);
      }
      line.push(endpoint(b, a));
      if (b.y > limit) {
        clipped = true;
        line = [];
      }
    }
  }
  return clipped ? lines : null;
}

/** Rewrite only an affected earth layer. Leave its fill polygons intact
 * for MapLibre's polar triangulation, and other MVT layers byte-for-byte
 * intact (in particular the labels and their localized properties). */
export function polarCoastTile(data: ArrayBuffer, x: number, last: number): ArrayBuffer {
  const reader = new PbfReader(data);
  while (reader.pos < reader.length) {
    const start = reader.pos;
    const tag = reader.readVarint();
    if (tag !== 26) {
      reader.skip(tag);
      continue;
    }
    // MVT Tile.layers is a length-delimited field numbered 3.
    const end = reader.readVarint() + reader.pos;
    const layer = new VectorTileLayer(reader, end);
    if (layer.name !== "earth") continue;
    const features: VectorTileFeatureLike[] = [];
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i);
      features.push(feature);
      if (feature.type !== 3 || feature.bbox()[3]! < layer.extent) continue;
      const lines = coastLines(feature.loadGeometry(), layer.extent, x, last);
      if (!lines) continue;
      feature.properties.xue_coast = false;
      if (lines.length) {
        features.push({
          id: undefined,
          type: 2,
          extent: layer.extent,
          properties: { xue_coast: true },
          loadGeometry: () => lines,
        });
      }
    }
    if (!features.some((feature) => feature.properties.xue_coast === false)) return data;
    const earth = {
      name: layer.name,
      version: layer.version,
      extent: layer.extent,
      length: features.length,
      feature: (i: number) => features[i]!,
    };
    const bytes = fromVectorTileJs({ layers: { earth } });
    const tile = new Uint8Array(start + bytes.length + data.byteLength - end);
    tile.set(new Uint8Array(data, 0, start));
    tile.set(bytes, start);
    tile.set(new Uint8Array(data, end), start + bytes.length);
    return tile.buffer;
  }
  return data;
}
