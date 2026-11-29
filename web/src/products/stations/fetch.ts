/** Reading the station products off the data root: the pointer → index
 * fetch (`pointerindex.ts`, null when the root publishes no such product),
 * and the one range request that reads a single station out of the `.jsonl`
 * beside the index. Nothing here touches the map. */

import { fetchImmutable } from "../../data/fetchimmutable";
import { loadPointerIndex, type LoadedIndex } from "../../data/pointerindex";
import {
  AIRPORT_POINTER_FILENAME,
  SOUNDING_POINTER_FILENAME,
  SYNOP_POINTER_FILENAME,
  assembleSynopIndex,
  parseAirportIndex,
  parseAirportPointer,
  parseAirportStation,
  parseSoundingIndex,
  parseSoundingPointer,
  parseSoundingStation,
  parseSynopIndex,
  parseSynopPointer,
  parseSynopStation,
  parseSynopStationTable,
  type AirportIndex,
  type AirportPointer,
  type AirportStation,
  type AirportStationHistory,
  type SoundingIndex,
  type SoundingPointer,
  type SoundingStation,
  type SoundingStationEntry,
  type StationFile,
  type SynopIndex,
  type SynopPointer,
  type SynopStation,
  type SynopStationSeries,
} from "./schema";

export type LoadedSoundingIndex = LoadedIndex<SoundingPointer, SoundingIndex>;
export type LoadedAirportIndex = LoadedIndex<AirportPointer, AirportIndex>;
export type LoadedSynopIndex = LoadedIndex<SynopPointer, SynopIndex>;

export function fetchSoundingIndex(baseUrl: string): Promise<LoadedSoundingIndex | null> {
  return loadPointerIndex(
    baseUrl,
    SOUNDING_POINTER_FILENAME,
    parseSoundingPointer,
    parseSoundingIndex,
    "sounding",
  );
}

export function fetchAirportIndex(baseUrl: string): Promise<LoadedAirportIndex | null> {
  return loadPointerIndex(
    baseUrl,
    AIRPORT_POINTER_FILENAME,
    parseAirportPointer,
    parseAirportIndex,
    "airport",
  );
}

/** The live synop index, v1-shaped whichever version the round wrote. A
 * v2 index names one station table per network beside it; those are read
 * in parallel, and a network whose table fails to load or validate is
 * dropped from the index rather than taking the others down with it. */
export async function fetchSynopIndex(baseUrl: string): Promise<LoadedSynopIndex | null> {
  const loaded = await loadPointerIndex(
    baseUrl,
    SYNOP_POINTER_FILENAME,
    parseSynopPointer,
    parseSynopIndex,
    "synop",
  );
  if (loaded === null || loaded.index.schemaVersion < 2) return loaded;
  const { index, indexUrl } = loaded;
  const tables = await Promise.all(
    index.networks.map(async (network, position) => {
      try {
        if (!network.stations) throw new Error("the index names no station table");
        const response = await fetchImmutable(stationFileUrl(indexUrl, network.stations));
        if (!response.ok) throw new Error(`request failed: ${response.status}`);
        return parseSynopStationTable(await response.json(), index, position);
      } catch (error) {
        console.warn(`synop: dropping network ${network.id}:`, error);
        return null;
      }
    }),
  );
  return { ...loaded, index: assembleSynopIndex(index, tables) };
}

/** The URL of the file beside an index, under the `?v=` the index gives
 * it. */
export function stationFileUrl(indexUrl: string, file: StationFile): string {
  const url = new URL(file.path, indexUrl);
  url.searchParams.set("v", file.crc32);
  return url.href;
}

/** The header one station's span asks for. Inclusive at both ends, which
 * is what makes `length` bytes of it. */
export function rangeHeader(offset: number, length: number): string {
  return `bytes=${offset}-${offset + length - 1}`;
}

/** The span a `Content-Range` header describes, or null when it is not one
 * this reader can check. */
export function parseContentRange(header: string | null): { offset: number; length: number } | null {
  const match = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/.exec((header ?? "").trim());
  if (!match) return null;
  const first = Number(match[1]);
  const last = Number(match[2]);
  if (last < first) return null;
  return { offset: first, length: last - first + 1 };
}

/** One station's bytes out of a `.jsonl`, in one request.
 *
 * A 206 is the everyday answer and must describe the span that was asked
 * for; a server that answers one range with another is serving the wrong
 * station, not a slow one, so it is an error rather than something to
 * work around. A 200 is a server (or a dev server) that ignores `Range`
 * and sent the whole file: the slice is taken from it at the same offsets,
 * which costs the download but reads the right station. Slicing is done on
 * the bytes, not on the decoded text: the offsets the index publishes are
 * byte offsets. */
async function fetchSpan(url: string, offset: number, length: number): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await fetchSpanBytes(url, offset, length))) as unknown;
}

/** The bytes of one span of a `.jsonl`, checked as `fetchSpan` describes;
 * the fire product reads several consecutive lines this way. */
export async function fetchSpanBytes(url: string, offset: number, length: number): Promise<Uint8Array> {
  const response = await fetchImmutable(url, {
    headers: { Range: rangeHeader(offset, length) },
  });
  if (!response.ok)
    throw new Error(`station range request failed: ${response.status}`);
  const body = new Uint8Array(await response.arrayBuffer());
  let slice: Uint8Array;
  if (response.status === 206) {
    // Across origins the header is readable only when the bucket's CORS
    // policy exposes it, and the data origin's does not; a 206 the browser
    // shows without one is still the span asked for when it is exactly as
    // long, and the caller checks the id the slice names on top.
    const header = response.headers.get("Content-Range");
    if (header !== null) {
      const range = parseContentRange(header);
      if (range === null || range.offset !== offset || range.length !== length)
        throw new Error("station range response does not match the span asked for");
    }
    if (body.length !== length)
      throw new Error("station range response length mismatch");
    slice = body;
  } else {
    if (body.length < offset + length)
      throw new Error("station file is shorter than the span the index names");
    slice = body.subarray(offset, offset + length);
  }
  return slice;
}

/** One station's whole window of soundings, read by range out of
 * `soundings.jsonl`. */
export async function fetchSoundingStation(
  loaded: LoadedSoundingIndex,
  station: SoundingStationEntry,
): Promise<SoundingStation> {
  const url = stationFileUrl(loaded.indexUrl, loaded.index.soundings);
  const parsed = parseSoundingStation(await fetchSpan(url, station.offset, station.length));
  if (parsed.id !== station.id)
    throw new Error(`soundings.jsonl span names ${parsed.id}, not ${station.id}`);
  return parsed;
}

/** One airport's last 24 hours and current forecast, read by range out of
 * `history.jsonl`. */
export async function fetchAirportStation(
  loaded: LoadedAirportIndex,
  station: AirportStation,
): Promise<AirportStationHistory> {
  const url = stationFileUrl(loaded.indexUrl, loaded.index.history);
  const parsed = parseAirportStation(await fetchSpan(url, station.offset, station.length));
  if (parsed.icao !== station.icao)
    throw new Error(`history.jsonl span names ${parsed.icao}, not ${station.icao}`);
  return parsed;
}

/** One surface station's window, read by range out of its network's file. */
export async function fetchSynopStation(
  loaded: LoadedSynopIndex,
  station: SynopStation,
): Promise<SynopStationSeries> {
  const network = loaded.index.networks[station.network]!;
  const url = stationFileUrl(loaded.indexUrl, network.file);
  const parsed = parseSynopStation(await fetchSpan(url, station.offset, station.length));
  if (parsed.id !== station.id)
    throw new Error(`${network.file.path} span names ${parsed.id}, not ${station.id}`);
  return parsed;
}
