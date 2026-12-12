/**
 * The warming page's data: the showcase case found in the catalog, its
 * anomaly bundle opened on a hub channel, a frame read for each year and a
 * pinned cell's years read from the series store.
 *
 * The case is read as any case is: the catalog row names the manifest, the
 * manifest the bundle's stores. Nothing here knows the case's layout; a
 * catalog without the row, a manifest without the bundle and a store that
 * does not open all reject, and the page then stands on the record alone.
 */

import type { DecodeChannel } from "../../app/session";
import { identifyBundle, type VariableIdentity } from "../../data/identity";
import {
  type BundleMetadata,
  type BundleVariable,
  frameOffsets,
  parseBundleMetadata,
  type ZarrDescriptor,
} from "../../data/manifest";
import { openZarrHubChannel, zarrInitMessage, zarrStoreFor } from "../../decode/zarr/channel";
import { fetchCaseManifest, fetchCatalog } from "../../features/case/showcase-catalog";
import { type ProbeCell, probeCell } from "../../features/probe/probe";
import { ANOMALY_BUNDLE, CLIMATE_CASE_ID } from "../../products/climate/case";
import { YEAR_COUNT } from "../../products/climate/warming";
import { decodeValue } from "../../render/palettes";
import { dataBaseUrl } from "../../site/site";

/** Compressed bytes a channel keeps. The page holds the decoded frames
 * itself, so the channel needs no more than the chunks it is reading. */
const HELD_BYTES = 24 * 1024 * 1024;

let nextRequest = 1;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** One store on a hub channel: open, then asked for frames or series. */
class StoreChannel {
  readonly ready: Promise<BundleMetadata>;
  private readonly channel: DecodeChannel = openZarrHubChannel();
  private readonly waiting = new Map<
    number,
    { resolve: (buffer: ArrayBuffer) => void; reject: (error: Error) => void }
  >();
  private closed = false;

  constructor(store: ZarrDescriptor, manifestUrl: string, key: string) {
    this.ready = new Promise<BundleMetadata>((resolve, reject) => {
      this.channel.onerror = (event) => {
        const error = new Error(event.message || "the decode worker failed");
        reject(error);
        this.drop(error);
      };
      this.channel.onmessage = (event: MessageEvent) => {
        const message = event.data as Record<string, unknown>;
        switch (message.type) {
          case "booted":
            this.channel.postMessage(zarrInitMessage(store, ANOMALY_BUNDLE, manifestUrl, key, true, HELD_BYTES));
            break;
          case "ready":
            try {
              resolve(parseBundleMetadata(message.metadataJson as string));
            } catch (error) {
              reject(asError(error));
            }
            break;
          case "frame":
          case "series": {
            const id = message.requestId as number;
            const asked = this.waiting.get(id);
            this.waiting.delete(id);
            asked?.resolve(message.buffer as ArrayBuffer);
            break;
          }
          case "error": {
            const error = new Error(String(message.message ?? "the store did not answer"));
            const id = message.requestId as number | undefined;
            const asked = id === undefined ? undefined : this.waiting.get(id);
            if (asked && id !== undefined) {
              this.waiting.delete(id);
              asked.reject(error);
            } else reject(error);
            break;
          }
          default:
            break;
        }
      };
    });
    // Nothing waits on a channel that failed before it was asked anything.
    this.ready.catch(() => undefined);
  }

  /** Post a request and wait for the buffer it is answered with. */
  ask(request: Record<string, unknown>): Promise<ArrayBuffer> {
    if (this.closed) return Promise.reject(new Error("the store's channel is closed"));
    return new Promise((resolve, reject) => {
      const requestId = nextRequest++;
      this.waiting.set(requestId, { resolve, reject });
      this.channel.postMessage({ ...request, requestId, generation: 0 });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.channel.terminate();
    this.drop(new Error("the store's channel is closed"));
  }

  private drop(error: Error): void {
    for (const asked of this.waiting.values()) asked.reject(error);
    this.waiting.clear();
  }
}

/** The case, open: its grid and variable, and what the page reads of it. */
export interface WarmingCase {
  metadata: BundleMetadata;
  /** The anomaly, with the codebook the frames' codes are in. */
  variable: BundleVariable;
  /** What the field is by its parameter block, or null where this build
   * does not know it. */
  identity: VariableIdentity | null;
  /** One year's codes, a byte a cell, by frame index. */
  frame(index: number): Promise<Uint8Array>;
  /** The grid cell holding a point, or null off the grid. */
  cell(longitude: number, latitude: number): ProbeCell | null;
  /** A cell's anomaly in every year, null where the store holds no value. */
  series(cell: ProbeCell): Promise<(number | null)[]>;
  close(): void;
}

/** Find the case in the catalog and open its anomaly bundle. */
export async function openWarmingCase(): Promise<WarmingCase> {
  const base = dataBaseUrl();
  const catalog = await fetchCatalog(base);
  const row = catalog.cases.find((item) => item.id === CLIMATE_CASE_ID);
  if (!row) throw new Error(`the catalog lists no case ${CLIMATE_CASE_ID}`);
  const { manifest, manifestUrl } = await fetchCaseManifest(base, row);
  const descriptor = manifest.bundles.find((bundle) => bundle.variable === ANOMALY_BUNDLE);
  const store = descriptor && zarrStoreFor("zarr", descriptor, null);
  if (!descriptor || !store) throw new Error(`case ${CLIMATE_CASE_ID} ships no ${ANOMALY_BUNDLE} store`);

  const frames = new StoreChannel(store, manifestUrl, `${ANOMALY_BUNDLE}@warming`);
  let metadata: BundleMetadata;
  try {
    metadata = await frames.ready;
  } catch (error) {
    frames.close();
    throw asError(error);
  }
  const offsets = frameOffsets(metadata.time);
  const identified = identifyBundle(metadata.variables);
  const variable = identified?.variables[0] ?? metadata.variables[0];
  if (!variable || offsets.length !== YEAR_COUNT) {
    frames.close();
    throw new Error(`case ${CLIMATE_CASE_ID} holds ${offsets.length} frames, the record ${YEAR_COUNT} years`);
  }
  const cells = metadata.grid.width * metadata.grid.height;

  // A cell's years come from the series store where the case ships one (a
  // chunk holds the cell's whole series), else from the map store. It is
  // opened at the first pin, and read through its own metadata: the two
  // stores may hold the variable under different codebooks.
  const pointStore = descriptor.series ?? store;
  let points: { channel: StoreChannel; opened: Promise<BundleMetadata> } | null = null;
  const pointChannel = (): { channel: StoreChannel; opened: Promise<BundleMetadata> } => {
    if (points === null) {
      const channel = new StoreChannel(pointStore, manifestUrl, `${ANOMALY_BUNDLE}@warming-point`);
      points = { channel, opened: channel.ready };
    }
    return points;
  };

  return {
    metadata,
    variable,
    identity: identified?.identity ?? null,
    async frame(index) {
      const frameOffset = offsets[index];
      if (frameOffset === undefined) throw new Error(`no frame ${index}`);
      const plane = new Uint8Array(await frames.ask({ type: "decode", variableId: variable.numericId, frameOffset }));
      if (plane.length !== cells) throw new Error(`frame ${index} is not the grid's size`);
      return plane;
    },
    cell: (longitude, latitude) => probeCell(metadata, longitude, latitude),
    async series(cell) {
      const { channel, opened } = pointChannel();
      const own = await opened;
      const at = probeCell(own, cell.longitude, cell.latitude);
      const ownVariable = identifyBundle(own.variables)?.variables[0] ?? own.variables[0];
      if (!at || !ownVariable) throw new Error("the series store does not hold the cell");
      const codes = new Uint16Array(
        await channel.ask({ type: "series", variableId: ownVariable.numericId, column: at.column, row: at.row }),
      );
      return Array.from(codes, (code) => decodeValue(ownVariable, code));
    },
    close() {
      frames.close();
      points?.channel.close();
    },
  };
}
