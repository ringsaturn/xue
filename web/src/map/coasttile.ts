/**
 * The vector-tile half of `coast.ts`, loaded only for the tiles it rewrites:
 * decode the land layer (and, for a tile that borrows its children's, the
 * water layer), rewrite it, encode it again and splice it back between the
 * others, which keep their bytes.
 */

import Point from "@mapbox/point-geometry";
import { VectorTile, type VectorTileFeature, type VectorTileLayer } from "@mapbox/vector-tile";
import { fromVectorTileJs, type VectorTileFeatureLike, type VectorTileLayerLike } from "@maplibre/vt-pbf";
import { PbfReader } from "pbf";
import { type ChildAddress, COAST_PROPERTY, OPEN_LAND_PROPERTY, POLAR_COAST_LAYER } from "./coast";

const POLYGON = 3;
const LINESTRING = 2;

/** The basemap's water layer and the kind of its ocean polygons. */
const WATER_LAYER = "water";
const OCEAN_KIND = "ocean";
/** The extent a layer gets when the parent has none of its own. */
const DEFAULT_EXTENT = 4096;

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
  return spliceLayers(bytes, [opened]);
}

/** The tile with the given layers encoded in place of those of the same
 * name (or after the rest, for one the tile lacks); every other layer is
 * copied byte for byte, in its place. */
function spliceLayers(bytes: Uint8Array, layers: VectorTileLayerLike[]): ArrayBuffer {
  const encoded = new Map(layers.map((layer) => [layer.name, fromVectorTileJs({ layers: { [layer.name]: layer } })]));
  const parts: Uint8Array[] = [];
  for (const field of rawFields(bytes)) {
    const name = field.field === TILE_LAYER_FIELD ? layerName(bytes, field) : null;
    const replaced = name === null ? undefined : encoded.get(name);
    parts.push(replaced ?? bytes.subarray(field.start, field.end));
    if (replaced) encoded.delete(name!);
  }
  parts.push(...encoded.values());
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}

/** Which side of a child's square a clip runs along: 0 and 1 are x = 0 and
 * x = size, 2 and 3 are y = 0 and y = size. */
type Side = 0 | 1 | 2 | 3;

function inside(point: Point, side: Side, size: number): boolean {
  if (side === 0) return point.x >= 0;
  if (side === 1) return point.x <= size;
  if (side === 2) return point.y >= 0;
  return point.y <= size;
}

function crossing(a: Point, b: Point, side: Side, size: number): Point {
  const vertical = side < 2;
  const edge = side === 0 || side === 2 ? 0 : size;
  const t = vertical ? (edge - a.x) / (b.x - a.x) : (edge - a.y) / (b.y - a.y);
  return vertical ? new Point(edge, a.y + (b.y - a.y) * t) : new Point(a.x + (b.x - a.x) * t, edge);
}

/** A ring clipped to the square [0, size]² (Sutherland–Hodgman, which keeps
 * the ring's winding), closed again; empty when nothing of it is left. A
 * concave ring may come back with edges doubled along the square's side,
 * which fill nothing and which `seamless` leaves out of the coast. */
export function clipRing(ring: Point[], size: number): Point[] {
  let points = ring.length > 1 && ring[0]!.equals(ring[ring.length - 1]!) ? ring.slice(0, -1) : ring.slice();
  for (const side of [0, 1, 2, 3] as const) {
    const input = points;
    points = [];
    for (let at = 0; at < input.length; at += 1) {
      const current = input[at]!;
      const previous = input[(at + input.length - 1) % input.length]!;
      const currentIn = inside(current, side, size);
      if (currentIn !== inside(previous, side, size)) points.push(crossing(previous, current, side, size));
      if (currentIn) points.push(current);
    }
    if (points.length === 0) return [];
  }
  return points.length >= 3 ? [...points, points[0]!] : [];
}

function onSide(point: Point, side: Side, size: number): boolean {
  if (side === 0) return point.x === 0;
  if (side === 1) return point.x === size;
  if (side === 2) return point.y === 0;
  return point.y === size;
}

/** A clipped ring as lines, without the segments that run along a side of
 * the square: what is left is the ring's own coast, open at the seams. */
export function seamless(ring: Point[], size: number): Point[][] {
  const lines: Point[][] = [];
  let line: Point[] = [];
  let firstKept = false;
  const close = () => {
    if (line.length >= 2) lines.push(line);
    line = [];
  };
  for (let at = 0; at + 1 < ring.length; at += 1) {
    const a = ring[at]!;
    const b = ring[at + 1]!;
    if (([0, 1, 2, 3] as const).some((side) => onSide(a, side, size) && onSide(b, side, size))) {
      close();
      continue;
    }
    if (at === 0) firstKept = true;
    if (line.length === 0) line.push(a);
    line.push(b);
  }
  // A shore that runs through the ring's first point is one line, not two.
  const wraps = firstKept && line.length >= 2 && lines.length > 0;
  if (wraps) lines[0] = [...line, ...lines[0]!.slice(1)];
  else close();
  return lines;
}

/** Points from a child's square into the parent's, rounded, with the
 * repeats rounding makes dropped. */
function intoParent(points: Point[], child: ChildAddress, childExtent: number, side: number, extent: number): Point[] {
  const scale = extent / (childExtent * side);
  const out: Point[] = [];
  for (const point of points) {
    const x = Math.round((child.column * childExtent + point.x) * scale);
    const y = Math.round((child.row * childExtent + point.y) * scale);
    const last = out[out.length - 1];
    if (last && last.x === x && last.y === y) continue;
    out.push(new Point(x, y));
  }
  return out;
}

export interface ChildTile extends ChildAddress {
  data: ArrayBuffer;
}

/** The parent with its land and its ocean taken from its children (`depth`
 * zooms down): every child's land and ocean polygons clipped to its own
 * square, the land marked open, and its coast added as lines without the
 * seams between the children (stopping short of the polar edge too, in the
 * bottom row). The parent's other water (lakes, rivers) and anything in its
 * land layer that is not a polygon stay. */
export function borrowCoast(data: ArrayBuffer, children: ChildTile[], depth: number, polar: boolean): ArrayBuffer {
  const bytes = new Uint8Array(data);
  const tile = new VectorTile(new PbfReader(bytes));
  const parentLand = tile.layers[POLAR_COAST_LAYER];
  const parentWater = tile.layers[WATER_LAYER];
  const landExtent = parentLand?.extent ?? DEFAULT_EXTENT;
  const waterExtent = parentWater?.extent ?? DEFAULT_EXTENT;
  const side = 2 ** depth;
  const land: VectorTileFeatureLike[] = [];
  const ocean: VectorTileFeatureLike[] = [];
  const coast: Point[][] = [];
  for (const child of children) {
    if (child.data.byteLength === 0) continue;
    const layers = new VectorTile(new PbfReader(new Uint8Array(child.data))).layers;
    const childLand = layers[POLAR_COAST_LAYER];
    for (let index = 0; childLand && index < childLand.length; index += 1) {
      const source = childLand.feature(index);
      if (source.type !== POLYGON) continue;
      const rings: Point[][] = [];
      for (const ring of source.loadGeometry()) {
        const clipped = clipRing(ring, childLand.extent);
        if (clipped.length === 0) continue;
        const parentRing = intoParent(clipped, child, childLand.extent, side, landExtent);
        if (parentRing.length >= 4) rings.push(parentRing);
        for (const line of seamless(clipped, childLand.extent)) {
          const parentLine = intoParent(line, child, childLand.extent, side, landExtent);
          if (parentLine.length >= 2) coast.push(parentLine);
        }
      }
      if (rings.length === 0) continue;
      const properties = { ...source.properties, [OPEN_LAND_PROPERTY]: true };
      land.push(feature(POLYGON, properties, source.id, landExtent, rings));
    }
    const childWater = layers[WATER_LAYER];
    for (let index = 0; childWater && index < childWater.length; index += 1) {
      const source = childWater.feature(index);
      if (source.type !== POLYGON || source.properties.kind !== OCEAN_KIND) continue;
      const rings = source
        .loadGeometry()
        .map((ring) => clipRing(ring, childWater.extent))
        .filter((ring) => ring.length > 0)
        .map((ring) => intoParent(ring, child, childWater.extent, side, waterExtent))
        .filter((ring) => ring.length >= 4);
      if (rings.length > 0) ocean.push(feature(POLYGON, source.properties, source.id, waterExtent, rings));
    }
  }
  // In the bottom row the coast stops short of the polar edge as well.
  const lines = polar ? coast.flatMap((line) => openRings([line], landExtent, false) ?? [line]) : coast;
  if (lines.length > 0) land.push(feature(LINESTRING, { [COAST_PROPERTY]: true }, undefined, landExtent, lines));
  for (let index = 0; parentLand && index < parentLand.length; index += 1) {
    const source = parentLand.feature(index);
    if (source.type !== POLYGON)
      land.push(feature(source.type, source.properties, source.id, landExtent, source.loadGeometry()));
  }
  for (let index = 0; parentWater && index < parentWater.length; index += 1) {
    const source = parentWater.feature(index);
    if (source.type === POLYGON && source.properties.kind === OCEAN_KIND) continue;
    ocean.push(feature(source.type, source.properties, source.id, waterExtent, source.loadGeometry()));
  }
  const layer = (name: string, extent: number, version: number | undefined, features: VectorTileFeatureLike[]) => ({
    version: version ?? 2,
    name,
    extent,
    length: features.length,
    feature: (index: number) => features[index]!,
  });
  const layers: VectorTileLayerLike[] = [];
  if (parentLand || land.length > 0) layers.push(layer(POLAR_COAST_LAYER, landExtent, parentLand?.version, land));
  if (parentWater || ocean.length > 0) layers.push(layer(WATER_LAYER, waterExtent, parentWater?.version, ocean));
  return spliceLayers(bytes, layers);
}
