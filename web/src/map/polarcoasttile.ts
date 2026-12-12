/**
 * The vector-tile half of `polarcoast.ts`, loaded only for the bottom tile
 * row: decode the tile, open the land's closing edge, encode it again.
 */

import type Point from "@mapbox/point-geometry";
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike, type VectorTileLayerLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { COAST_PROPERTY, OPEN_LAND_PROPERTY, POLAR_COAST_LAYER } from "./polarcoast";

const POLYGON = 3;
const LINESTRING = 2;

/** Whether a point lies on or past the tile's south edge (its north edge
 * too, for the one tile of z0). */
function pastEdge(point: Point, extent: number, north: boolean): boolean {
  return point.y >= extent || (north && point.y <= 0);
}

/** Where a segment from a point inside the tile meets the edge it leaves by. */
function onEdge(inside: Point, outside: Point, extent: number): Point {
  const edge = outside.y >= extent ? extent : 0;
  const t = (edge - inside.y) / (outside.y - inside.y);
  const point = inside.clone();
  point.x = Math.round(inside.x + (outside.x - inside.x) * t);
  point.y = edge;
  return point;
}

/** The rings of a polygon as lines, without the segments that run along or
 * past the tile's polar edge: the coast, open where the land was closed
 * off at the edge of the map. Null when no ring reaches the edge. */
export function openRings(rings: Point[][], extent: number, north: boolean): Point[][] | null {
  if (!rings.some((ring) => ring.some((point) => pastEdge(point, extent, north)))) return null;
  const lines: Point[][] = [];
  for (const ring of rings) {
    let line: Point[] = [];
    const close = () => {
      if (line.length >= 2) lines.push(line);
      line = [];
    };
    for (let at = 0; at + 1 < ring.length; at += 1) {
      const a = ring[at]!;
      const b = ring[at + 1]!;
      const aOut = pastEdge(a, extent, north);
      const bOut = pastEdge(b, extent, north);
      if (aOut && bOut) {
        close();
      } else if (aOut) {
        close();
        line.push(onEdge(b, a, extent), b);
      } else if (bOut) {
        if (line.length === 0) line.push(a);
        line.push(onEdge(a, b, extent));
        close();
      } else {
        if (line.length === 0) line.push(a);
        line.push(b);
      }
    }
    close();
  }
  return lines;
}

function feature(
  type: VectorTileFeatureLike["type"],
  properties: VectorTileFeatureLike["properties"],
  id: number | undefined,
  extent: number,
  geometry: Point[][],
): VectorTileFeatureLike {
  return { type, properties, id, extent, loadGeometry: () => geometry };
}

/** The land layer with every polygon that reaches the polar edge marked open,
 * and its coast added beside it as lines. */
function openedLayer(layer: VectorTileLayer, north: boolean): VectorTileLayerLike | null {
  const features: VectorTileFeatureLike[] = [];
  let opened = false;
  for (let index = 0; index < layer.length; index += 1) {
    const source: VectorTileFeature = layer.feature(index);
    const geometry = source.loadGeometry();
    const lines = source.type === POLYGON ? openRings(geometry, layer.extent, north) : null;
    if (!lines) {
      features.push(feature(source.type, source.properties, source.id, layer.extent, geometry));
      continue;
    }
    opened = true;
    features.push(
      feature(source.type, { ...source.properties, [OPEN_LAND_PROPERTY]: true }, source.id, layer.extent, geometry),
    );
    if (lines.length > 0) {
      features.push(feature(LINESTRING, { [COAST_PROPERTY]: true }, undefined, layer.extent, lines));
    }
  }
  if (!opened) return null;
  return {
    version: layer.version,
    name: layer.name,
    extent: layer.extent,
    length: features.length,
    feature: (index) => features[index]!,
  };
}

/** The tile with its land's closing edge opened, or the bytes as they came
 * when no land reaches the edge. */
export function openPolarCoastTile(data: ArrayBuffer, north: boolean): ArrayBuffer {
  const tile = new VectorTile(new PbfReader(new Uint8Array(data)));
  const land = tile.layers[POLAR_COAST_LAYER];
  const opened = land ? openedLayer(land, north) : null;
  if (!opened) return data;
  const encoded = fromVectorTileJs({ layers: { ...tile.layers, [POLAR_COAST_LAYER]: opened } });
  return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength) as ArrayBuffer;
}
