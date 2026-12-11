/** One airport out of the climate edition's station store
 * (`docs/zarr-profile.md`, "Station store"): the group with its arrays'
 * documents, then for each array the shard index and the airport's chunk.
 * The requests and the chunk decoder are the grid reader's own
 * (`ZarrStore`, the WASM module's `parseShardIndex` and `decodeChunk`,
 * which checks each Zstandard frame's checksum). */

import type { ZarrStore } from "../../decode/zarr/store";
import { checkStationGroup } from "../../schema/generated/station-group";
import type { StoreArray } from "../../schema/generated/store-array";
import type * as Wasm from "../../wasm/xue";
import type { AirportClimate } from "./climate";

const PREDICTOR_RAW = 0;
const OTHER_BLOCKS = ["xue", "xue_bundles", "xue_polar", "xue_network", "xue_columns"];
const ELEMENT_BYTES: Partial<Record<StoreArray["data_type"], number>> = { uint8: 1, int16: 2 };

export type StationCodec = Pick<typeof Wasm, "decodeChunk" | "parseShardIndex" | "shardIndexLength">;

/** One station of one data array: its raw little-endian elements. */
async function readStation(
  store: ZarrStore,
  codec: StationCodec,
  name: string,
  array: StoreArray,
  stations: number,
  row: number,
  dimensions: readonly string[],
  shape: readonly number[],
): Promise<Uint8Array> {
  const width = ELEMENT_BYTES[array.data_type];
  const sharding = array.codecs[0];
  const configuration = sharding?.configuration as Record<string, unknown> | undefined;
  const inner = (configuration?.codecs as { name?: string }[] | undefined)?.map((entry) => entry.name).join();
  if (
    width === undefined ||
    array.shape.join() !== [stations, ...shape].join() ||
    array.dimension_names?.join() !== ["station", ...dimensions].join() ||
    array.chunk_grid.configuration.chunk_shape.join() !== array.shape.join() ||
    array.codecs.length !== 1 ||
    sharding?.name !== "sharding_indexed" ||
    (configuration?.chunk_shape as number[] | undefined)?.join() !== [1, ...shape].join() ||
    inner !== "bytes,zstd" ||
    configuration?.index_location !== "end"
  )
    throw new Error(`${name} is not a station array this reader takes`);
  const path = `${name}/c/${array.shape.map(() => "0").join("/")}`;
  const index = codec.parseShardIndex(
    await store.getRange(path, { suffixLength: codec.shardIndexLength(stations) }),
    stations,
  );
  const offset = index[row * 2]!;
  if (offset < 0) throw new Error(`${name} holds no chunk for the station`);
  const bytes = await store.getRange(path, { offset, length: index[row * 2 + 1]! });
  const cells = shape.reduce((product, length) => product * length, 1);
  // The decoder counts bytes: an int16 array is read as rows twice as wide.
  return codec.decodeChunk(bytes, 1, 1, cells * width, PREDICTOR_RAW);
}

/** An int16 array's values, its fill value NaN. */
function scaled(bytes: Uint8Array, array: StoreArray): Float32Array {
  const scale = array.attributes?.scale_factor ?? 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Float32Array(bytes.byteLength / 2);
  for (let index = 0; index < values.length; index += 1) {
    const code = view.getInt16(index * 2, true);
    values[index] = code === array.fill_value ? Number.NaN : code * scale;
  }
  return values;
}

/** The airport's climate, or null when the store does not hold it. */
export async function readAirportClimate(
  store: ZarrStore,
  codec: StationCodec,
  icao: string,
): Promise<AirportClimate | null> {
  const group: unknown = JSON.parse(new TextDecoder().decode(await store.get("zarr.json")));
  checkStationGroup(group, "group metadata");
  if (OTHER_BLOCKS.some((key) => key in group.attributes)) throw new Error("group is not a station store");
  const { stations, product } = group.attributes.xue_station;
  if (product !== "airport-climate") throw new Error(`station store holds ${product}`);
  const row = stations.indexOf(icao);
  if (row < 0) return null;
  const arrays = group.consolidated_metadata.metadata;
  const document = (name: string): StoreArray => {
    const array = arrays[name];
    if (!array) throw new Error(`station store has no ${name}`);
    return array;
  };
  const read = (name: string, dimensions: readonly string[], shape: readonly number[]) =>
    readStation(store, codec, name, document(name), stations.length, row, dimensions, shape);
  const levels = document("quantile").shape[0]!;
  const [quantile, temperature, count, dailyMean] = await Promise.all([
    store.get("quantile/c/0"),
    read("temperature", ["quantile", "hour", "day"], [levels, 24, 365]),
    read("count", ["hour", "day"], [24, 365]),
    read("daily_mean", ["bound", "day"], [2, 365]),
  ]);
  if (quantile.byteLength !== levels * 4) throw new Error("quantile is not one float32 per level");
  const view = new DataView(quantile.buffer, quantile.byteOffset, quantile.byteLength);
  return {
    quantiles: Array.from({ length: levels }, (_, index) => view.getFloat32(index * 4, true)),
    temperature: scaled(temperature, document("temperature")),
    count,
    dailyMean: scaled(dailyMean, document("daily_mean")),
  };
}
