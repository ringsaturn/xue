/**
 * The vector-tile half of `polarcoast.ts`, loaded only for the bottom tile
 * row: decode the land layer, open its closing edge, encode that layer
 * again and splice it back between the others, which keep their bytes.
 */

import type Point from "@mapbox/point-geometry";
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike, type VectorTileLayerLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { COAST_PROPERTY, OPEN_LAND_PROPERTY, POLAR_COAST_LAYER } from "./polarcoast";

const POLYGON = 3;
const LINESTRING = 2;

/** How far short of the polar edge the coast stops, as a share of the
 * tile's extent. With the relief on, MapLibre draws the vector layers into
 * a texture per terrain tile and its polar cap stretches that texture's
 * last row to the pole: a coast stroke (or the round cap of one) that
 * reaches the last few rows becomes a line along the meridian to the pole.
 * A 128th of the tile is four texels or more of that texture (a vector
 * tile covers half a terrain tile's 1024 or more), past the stroke's half
 * width and its antialiasing; on the globe without relief it is a gap of
 * two to four pixels at the rim. */
const RIM_MARGIN = 1 / 128;

/** The y at which the coast stops toward the south edge, and toward the
 * north edge (the one tile of z0 is the top row too). */
function southStop(extent: number): number {
  return extent - Math.round(extent * RIM_MARGIN);
}
function northStop(extent: number): number {
  return Math.round(extent * RIM_MARGIN);
}

/** Whether a point lies past where the coast stops toward the tile's south
 * edge (its north edge too, for the one tile of z0). */
function pastEdge(point: Point, extent: number, north: boolean): boolean {
  return point.y >= southStop(extent) || (north && point.y <= northStop(extent));
}

/** Where a segment from a point inside the tile meets the stop it leaves by. */
function onEdge(inside: Point, outside: Point, extent: number): Point {
  const edge = outside.y >= southStop(extent) ? southStop(extent) : northStop(extent);
  const t = (edge - inside.y) / (outside.y - inside.y);
  const point = inside.clone();
  point.x = Math.round(inside.x + (outside.x - inside.x) * t);
  point.y = edge;
  return point;
}

/** The rings of a polygon as lines, without the segments that run along or
 * past the tile's polar edge (or come within `RIM_MARGIN` of it): the
 * coast, open where the land was closed off at the edge of the map. Null
 * when no ring comes that close. */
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

/** The fields of a protobuf message: each one's number, where it starts
 * and ends (key included) and, for a length-delimited one, where its
 * payload starts. */
interface RawField {
  field: number;
  start: number;
  payload: number;
  end: number;
}

function readVarint(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (let next = at; next < bytes.length; next += 1) {
    const byte = bytes[next]!;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, next + 1];
    scale *= 128;
  }
  throw new Error("truncated varint");
}

export function rawFields(bytes: Uint8Array, from = 0, to = bytes.length): RawField[] {
  const fields: RawField[] = [];
  let at = from;
  while (at < to) {
    const start = at;
    const [key, afterKey] = readVarint(bytes, at);
    const field = Math.floor(key / 8);
    const wire = key & 7;
    let payload = afterKey;
    if (wire === 0) at = readVarint(bytes, afterKey)[1];
    else if (wire === 1) at = afterKey + 8;
    else if (wire === 5) at = afterKey + 4;
    else if (wire === 2) {
      const [length, afterLength] = readVarint(bytes, afterKey);
      payload = afterLength;
      at = afterLength + length;
    } else throw new Error(`unsupported wire type ${wire}`);
    if (at > to) throw new Error("truncated field");
    fields.push({ field, start, payload, end: at });
  }
  return fields;
}

/** Field numbers of the vector tile schema: a tile's layers, a layer's name. */
const TILE_LAYER_FIELD = 3;
const LAYER_NAME_FIELD = 1;

function layerName(bytes: Uint8Array, layer: RawField): string | null {
  const name = rawFields(bytes, layer.payload, layer.end).find((field) => field.field === LAYER_NAME_FIELD);
  return name ? new TextDecoder().decode(bytes.subarray(name.payload, name.end)) : null;
}

/** The tile with its land's closing edge opened, or the bytes as they came
 * when no land reaches the edge. Only the land layer is encoded again; every
 * other layer (the labels and their localized names among them) is copied
 * byte for byte, in its place. */
export function openPolarCoastTile(data: ArrayBuffer, north: boolean): ArrayBuffer {
  const bytes = new Uint8Array(data);
  const tile = new VectorTile(new PbfReader(bytes));
  const land = tile.layers[POLAR_COAST_LAYER];
  const opened = land ? openedLayer(land, north) : null;
  if (!opened) return data;
  const encoded = fromVectorTileJs({ layers: { [POLAR_COAST_LAYER]: opened } });
  const parts: Uint8Array[] = [];
  for (const field of rawFields(bytes)) {
    const isLand = field.field === TILE_LAYER_FIELD && layerName(bytes, field) === POLAR_COAST_LAYER;
    parts.push(isLand ? encoded : bytes.subarray(field.start, field.end));
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}
