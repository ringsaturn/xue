/**
 * The Zarr channel against the container.
 *
 * The pure parts — the shard index, the range coalescer, the metadata
 * validators — are tested on bytes built here. The assembly is tested
 * against the synthetic fixture run: `tests/prepare_web_fixture.py` writes
 * every bundle as a `.xue` and, for three of them, the shared stores derived
 * from them (`bundles.zarr` and `bundles.half.zarr`, each holding `tmp2m`,
 * `prate` for a RAW variable and `wind10m` for a two-variable bundle, plus
 * `tmp2m.delta.zarr` — the delta chain with its index at the start of each
 * shard — which the manifest never names). A session opens one bundle of a
 * store by id. The one-bundle form every published run and case still
 * carries (profile 1) is served out of the same objects by a fetch that
 * rewrites the group document into that bundle's own.
 * Every frame and series the session assembles out of a map store is
 * compared code for code to what the WASM `.xue` decoder gives for the same
 * bundle; a series store's widened variables hold 16-bit codes under books
 * of their own, so their series are compared as values, within the two
 * books' half steps. Both go through the
 * same WASM reader the worker uses, over a fetch that reads the fixture
 * directory with byte ranges. An array is one shard whose index is read
 * once as a suffix range; the profile's earlier form, one shard per time
 * chunk, is served out of the same fixture by a fetch that cuts the shard
 * up, since stores of that shape are still on the bucket.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants as zlibConstants, zstdCompressSync } from "node:zlib";

import { beforeAll, describe, expect, it } from "vitest";
import { type BundleVariable, parseBundleMetadata } from "../../web/src/data/manifest";
import { zarrInitMessage } from "../../web/src/decode/zarr/channel";
import { readArray, readGroup, type ZarrArrayReader } from "../../web/src/decode/zarr/documents";
import { canonicalTimeBlock, mergeSegmentMetadata, SegmentedZarrSession } from "../../web/src/decode/zarr/segmented";
import { ZarrSession } from "../../web/src/decode/zarr/session";
import { coalesceRanges, type FetchLike, ZarrStore } from "../../web/src/decode/zarr/store";
import { ProbeSeries, probeSeriesValues } from "../../web/src/features/probe/probe";
import { decodeLog, decodeValue } from "../../web/src/render/palettes";
import { type TileRect, viewportTileRects } from "../../web/src/render/tiles";
import { localFetch, newFetchLog } from "../../web/tooling/localfetch";
import { repositoryRoot } from "./helpers";

/** Under jsdom `import.meta.url` is not a file URL, so the repository is
 * found from the working directory: the directory holding pyproject.toml. */
const REPOSITORY_ROOT = repositoryRoot();
const FIXTURE_ROOT = join(REPOSITORY_ROOT, "tests/fixtures/generated/web");
const WASM_DIR = join(REPOSITORY_ROOT, "web/src/wasm/");

type Wasm = typeof import("../../web/src/wasm/xue");
let wasm: Wasm;

/** The fixtures are generated (and gitignored); a run of this file on a
 * fresh checkout builds them the way the Playwright global setup does. */
function ensureFixtures(): void {
  if (
    existsSync(`${FIXTURE_ROOT}/tmp2m.delta.zarr/zarr.json`) &&
    existsSync(`${FIXTURE_ROOT}/bundles.half.zarr/zarr.json`)
  )
    return;
  const python = process.env.PYTHON || ".venv/bin/python";
  const result = spawnSync(python, ["tests/prepare_web_fixture.py"], { cwd: REPOSITORY_ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `fixture generation failed (${python}): ${result.error?.message ?? result.stderr ?? result.stdout}`,
    );
  }
}

beforeAll(async () => {
  ensureFixtures();
  wasm = await import("../../web/src/wasm/xue");
  await wasm.default({ module_or_path: readFileSync(`${WASM_DIR}xue_bg.wasm`) });
  // Generating the fixtures on a fresh checkout encodes five runs of 121
  // frames through the Python encoder, well past vitest's 10 s hook default.
}, 300_000);

// -- pure parts ----------------------------------------------------------------

// The reader's index handling is the WASM module's; these build indices for
// the fixtures to hand it, so they are the test's own and are held to the
// reader below rather than shared with it.

const INDEX_ENTRY_BYTES = 16;

/** The byte length of a shard index naming `count` inner chunks: one
 * `(offset, nbytes)` pair of `uint64` each plus the CRC-32C. Plain
 * arithmetic, so it can size things before the WASM module is loaded. */
function indexLength(count: number): number {
  return count * INDEX_ENTRY_BYTES + 4;
}

const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte += 1) {
    let value = byte;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1;
    table[byte] = value >>> 0;
  }
  return table;
})();

/** CRC-32C (Castagnoli), the `crc32c` codec's checksum. */
function crc32c(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    value = CRC32C_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

/** The reader's flattened `[offset, length, ...]` index as entries, `null`
 * for a chunk the shard never held. */
function indexEntries(flat: Float64Array): ({ offset: number; length: number } | null)[] {
  const entries: ({ offset: number; length: number } | null)[] = [];
  for (let at = 0; at < flat.length; at += 2) {
    entries.push(flat[at] === -1 ? null : { offset: flat[at]!, length: flat[at + 1]! });
  }
  return entries;
}

/** A shard index for the given entries, `null` for a chunk never written. */
function buildIndex(entries: ({ offset: number; length: number } | null)[]): Uint8Array {
  const bytes = new Uint8Array(indexLength(entries.length));
  const view = new DataView(bytes.buffer);
  entries.forEach((entry, position) => {
    const offset = entry ? BigInt(entry.offset) : 0xffffffffffffffffn;
    const length = entry ? BigInt(entry.length) : 0xffffffffffffffffn;
    view.setBigUint64(position * INDEX_ENTRY_BYTES, offset, true);
    view.setBigUint64(position * INDEX_ENTRY_BYTES + 8, length, true);
  });
  view.setUint32(
    entries.length * INDEX_ENTRY_BYTES,
    crc32c(bytes.subarray(0, entries.length * INDEX_ENTRY_BYTES)),
    true,
  );
  return bytes;
}

describe("crc32c", () => {
  it("is Castagnoli, not the container's IEEE polynomial", () => {
    // A known vector, so a wrong helper cannot pass by agreeing with
    // nothing but its own indices.
    expect(crc32c(new TextEncoder().encode("123456789"))).toBe(0xe3069283);
    expect(crc32c(new Uint8Array(0))).toBe(0);
  });

  it("seals an index the reader accepts", () => {
    expect(() => wasm.parseShardIndex(buildIndex([{ offset: 0, length: 40 }]), 1)).not.toThrow();
    expect(wasm.shardIndexLength(945)).toBe(indexLength(945));
  });
});

describe("parseShardIndex", () => {
  const entries = [{ offset: 0, length: 40 }, null, { offset: 40, length: 7 }];

  it("reads the pairs and the missing-chunk sentinel", () => {
    expect(indexEntries(wasm.parseShardIndex(buildIndex(entries), 3))).toEqual(entries);
  });

  it("verifies the CRC-32C", () => {
    const corrupt = buildIndex(entries);
    corrupt[3] = corrupt[3]! ^ 0x01;
    expect(() => wasm.parseShardIndex(corrupt, 3)).toThrow(/CRC-32C/);
  });

  it("rejects an index of the wrong length", () => {
    expect(() => wasm.parseShardIndex(buildIndex(entries), 2)).toThrow(/bytes/);
    expect(() => wasm.parseShardIndex(buildIndex(entries).subarray(1), 3)).toThrow(/bytes/);
  });

  it("rejects an entry naming an empty chunk", () => {
    expect(() => wasm.parseShardIndex(buildIndex([{ offset: 0, length: 0 }]), 1)).toThrow(/empty/);
  });
});

describe("coalesceRanges", () => {
  it("merges adjacent ranges and keeps the members", () => {
    const runs = coalesceRanges([
      { offset: 100, length: 50 },
      { offset: 0, length: 100 },
      { offset: 150, length: 10 },
    ]);
    expect(runs).toEqual([{ offset: 0, length: 160, members: [1, 0, 2] }]);
  });

  it("merges across a gap up to the threshold and not beyond", () => {
    const near = coalesceRanges(
      [
        { offset: 0, length: 10 },
        { offset: 20, length: 10 },
      ],
      10,
    );
    expect(near).toHaveLength(1);
    expect(near[0]).toMatchObject({ offset: 0, length: 30 });
    const far = coalesceRanges(
      [
        { offset: 0, length: 10 },
        { offset: 21, length: 10 },
      ],
      10,
    );
    expect(far).toHaveLength(2);
  });

  it("merges overlapping ranges", () => {
    expect(
      coalesceRanges(
        [
          { offset: 0, length: 100 },
          { offset: 50, length: 100 },
        ],
        0,
      ),
    ).toEqual([{ offset: 0, length: 150, members: [0, 1] }]);
  });

  it("is switched off by a negative gap", () => {
    expect(
      coalesceRanges(
        [
          { offset: 0, length: 10 },
          { offset: 10, length: 10 },
        ],
        -1,
      ),
    ).toHaveLength(2);
  });
});

function arrayMetadata(overrides: (document: Record<string, unknown>) => void = () => {}): string {
  const document: Record<string, unknown> = {
    zarr_format: 3,
    node_type: "array",
    shape: [121, 73, 144],
    data_type: "uint8",
    chunk_grid: { name: "regular", configuration: { chunk_shape: [126, 80, 144] } },
    chunk_key_encoding: { name: "default" },
    fill_value: 255,
    codecs: [
      {
        name: "sharding_indexed",
        configuration: {
          chunk_shape: [6, 16, 16],
          codecs: [{ name: "bytes" }, { name: "zstd", configuration: { level: 15, checksum: true } }],
          index_codecs: [{ name: "bytes", configuration: { endian: "little" } }, { name: "crc32c" }],
          index_location: "end",
        },
      },
    ],
    attributes: {},
    dimension_names: ["time", "latitude", "longitude"],
  };
  overrides(document);
  return JSON.stringify(document);
}

/** The 16-bit codebook a series store holds `tmp2m` under: tenths of a
 * degree from -90 °C, its no-data code past every byte. */
const TMP2M_SERIES_QUANTIZATION = {
  type: "linear",
  offset: -90.0,
  scale: 0.1,
  minimumCode: 0,
  maximumCode: 1500,
  nodataCode: 65535,
} as const;

/** The fixture's `tmp2m` variable as a series store's metadata carries it:
 * its own identity, the 16-bit codebook. */
const TMP2M_SERIES_VARIABLE = {
  numericId: 1,
  id: "tmp2m",
  label: "2 meter temperature",
  unit: "°C",
  parameter: {
    discipline: 0,
    parameterCategory: 0,
    parameterNumber: 0,
    typeOfFirstFixedSurface: 103,
    scaleFactorOfFirstFixedSurface: 0,
    scaledValueOfFirstFixedSurface: 2,
  },
  quantization: TMP2M_SERIES_QUANTIZATION,
};

/** A series store's uint16 array document: the whole axis one time chunk,
 * little-endian codes, the codebook's no-data code as the fill. */
function uint16ArrayMetadata(overrides: (document: Record<string, unknown>) => void = () => {}, delta = false): string {
  return arrayMetadata((document) => {
    document.data_type = "uint16";
    document.fill_value = 65535;
    (document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [121, 80, 144];
    const sharding = shardingConfiguration(document);
    sharding.chunk_shape = [121, 8, 8];
    sharding.codecs = [
      ...(delta ? [{ name: "xue.delta", configuration: { axis: 0 } }] : []),
      { name: "bytes", configuration: { endian: "little" } },
      { name: "zstd", configuration: { level: 15, checksum: true } },
    ];
    document.attributes = {
      xue: { variable: structuredClone(TMP2M_SERIES_VARIABLE), predictor: delta ? "previous" : "raw" },
      scale_factor: TMP2M_SERIES_QUANTIZATION.scale,
      add_offset: TMP2M_SERIES_QUANTIZATION.offset,
      _FillValue: 65535,
    };
    overrides(document);
  });
}

function shardingConfiguration(document: Record<string, unknown>): Record<string, unknown> {
  return (document.codecs as { configuration: Record<string, unknown> }[])[0]!.configuration;
}

/** Where a time chunk's first tile sits: its shard, and its position in that
 * shard's index. The reader keeps positions to itself, so they are read
 * back through an index whose every entry's offset is its own position. */
function locate(reader: ZarrArrayReader, timeChunk: number): { shard: number; position: number } {
  const shard = reader.shardOf(timeChunk, 0);
  if (!reader.hasShardIndex(shard)) {
    reader.setShardIndex(
      shard,
      buildIndex(Array.from({ length: reader.chunksPerShard }, (_, position) => ({ offset: position, length: 1 }))),
    );
  }
  return { shard, position: reader.chunkRange(timeChunk, 0)![0]! };
}

function arrayLayout(text: string) {
  return readArray(wasm, text).layout;
}

describe("readArray", () => {
  it("reads the profile's layout", () => {
    const { reader, layout } = readArray(wasm, arrayMetadata());
    expect(layout).toMatchObject({
      frameCount: 121,
      height: 73,
      width: 144,
      timeChunk: 6,
      tileHeight: 16,
      tileWidth: 16,
      tileRows: 5,
      tileColumns: 9,
      tileCount: 45,
      timeChunks: 21,
      shardFrames: 126,
      shardCount: 1,
      chunksPerShard: 945,
      delta: false,
      indexLocation: "end",
      fillValue: 255,
    });
    expect(reader.tileOf(72, 143)).toBe(44);
    expect(() => reader.tileOf(73, 0)).toThrow(/outside the grid/);
    expect(locate(reader, 0)).toEqual({ shard: 0, position: 0 });
    expect(locate(reader, 20)).toEqual({ shard: 0, position: 900 });
    expect(() => reader.shardOf(21, 0)).toThrow(/outside the array/);
  });

  it("reads a store cut one shard per time chunk, and refuses a shard of partial time chunks", () => {
    const legacy = readArray(
      wasm,
      arrayMetadata(
        (document) =>
          ((document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [
            6, 80, 144,
          ]),
      ),
    );
    expect(legacy.layout).toMatchObject({ shardFrames: 6, shardCount: 21, chunksPerShard: 45 });
    expect(locate(legacy.reader, 20)).toEqual({ shard: 20, position: 0 });
    const two = readArray(
      wasm,
      arrayMetadata(
        (document) =>
          ((document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [
            12, 80, 144,
          ]),
      ),
    );
    expect(two.layout).toMatchObject({ shardFrames: 12, shardCount: 11, chunksPerShard: 90 });
    expect(locate(two.reader, 7)).toEqual({ shard: 3, position: 45 });
    expect(() =>
      arrayLayout(
        arrayMetadata(
          (document) =>
            ((document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [
              9, 80, 144,
            ]),
        ),
      ),
    ).toThrow(/whole time chunks/);
  });

  it("accepts the delta chain and an index at the start", () => {
    const layout = arrayLayout(
      arrayMetadata((document) => {
        const sharding = shardingConfiguration(document);
        sharding.codecs = [{ name: "xue.delta", configuration: { axis: 0 } }, { name: "bytes" }, { name: "zstd" }];
        sharding.index_location = "start";
      }),
    );
    expect(layout.delta).toBe(true);
    expect(layout.indexLocation).toBe("start");
  });

  it("reads the width of a uint8 array, with or without the bytes codec's endian", () => {
    expect(arrayLayout(arrayMetadata()).dataType).toBe("uint8");
    const little = arrayLayout(
      arrayMetadata((document) => {
        const sharding = shardingConfiguration(document);
        sharding.codecs = [{ name: "bytes", configuration: { endian: "little" } }, { name: "zstd" }];
      }),
    );
    expect(little.dataType).toBe("uint8");
  });

  it("reads a uint16 series array, plain and through the delta chain", () => {
    const plain = readArray(wasm, uint16ArrayMetadata());
    expect(plain.layout).toMatchObject({
      dataType: "uint16",
      fillValue: 65535,
      delta: false,
      timeChunk: 121,
      timeChunks: 1,
    });
    const delta = arrayLayout(
      uint16ArrayMetadata((document) => {
        shardingConfiguration(document).codecs = [
          { name: "xue.delta", configuration: { axis: 0 } },
          { name: "bytes", configuration: { endian: "little" } },
          { name: "zstd", configuration: { level: 15, checksum: true } },
        ];
      }),
    );
    expect(delta).toMatchObject({ dataType: "uint16", delta: true });
  });

  it("rejects a data type other than uint8 or uint16", () => {
    for (const type of ["float32", "int32", "int16", "uint32"]) {
      expect(() => arrayLayout(arrayMetadata((document) => (document.data_type = type)))).toThrow();
    }
  });

  it("rejects a malformed uint16 array", () => {
    const variable = (document: Record<string, unknown>) =>
      (document.attributes as { xue: { variable: { quantization: Record<string, unknown> } } }).xue.variable
        .quantization;
    for (const [why, override] of [
      // The fill must be the codebook's no-data code.
      ["a fill that is not the no-data code", (document: Record<string, unknown>) => (document.fill_value = 255)],
      // 16-bit codes are little-endian on disk, and say so.
      [
        "big-endian codes",
        (document: Record<string, unknown>) =>
          (shardingConfiguration(document).codecs = [
            { name: "bytes", configuration: { endian: "big" } },
            { name: "zstd" },
          ]),
      ],
      [
        "a bytes codec that names no endian",
        (document: Record<string, unknown>) =>
          (shardingConfiguration(document).codecs = [{ name: "bytes" }, { name: "zstd" }]),
      ],
      // No code key past the type's range.
      ["a code key past 65535", (document: Record<string, unknown>) => (variable(document).maximumCode = 65536)],
    ] as const) {
      expect(() => arrayLayout(uint16ArrayMetadata(override)), why).toThrow();
    }
    // A 16-bit codebook does not fit a uint8 array.
    expect(() =>
      arrayLayout(
        uint16ArrayMetadata((document) => {
          document.data_type = "uint8";
          shardingConfiguration(document).codecs = [{ name: "bytes" }, { name: "zstd" }];
        }),
      ),
    ).toThrow();
  });

  it("rejects an array that is not sharded", () => {
    expect(() =>
      arrayLayout(arrayMetadata((document) => (document.codecs = [{ name: "bytes" }, { name: "zstd" }]))),
    ).toThrow(/sharding_indexed/);
  });

  it("rejects an inner chain this profile does not read", () => {
    for (const chain of [
      [{ name: "bytes" }],
      [{ name: "numcodecs.delta" }, { name: "bytes" }, { name: "zstd" }],
      [{ name: "bytes" }, { name: "blosc" }],
      [{ name: "xue.delta", configuration: { axis: 1 } }, { name: "bytes" }, { name: "zstd" }],
    ]) {
      expect(() =>
        arrayLayout(arrayMetadata((document) => (shardingConfiguration(document).codecs = chain))),
      ).toThrow();
    }
  });

  it("rejects a wrong index chain, location or outer chunk", () => {
    expect(() =>
      arrayLayout(arrayMetadata((document) => (shardingConfiguration(document).index_codecs = [{ name: "bytes" }]))),
    ).toThrow(/index codecs/);
    expect(() =>
      arrayLayout(arrayMetadata((document) => (shardingConfiguration(document).index_location = "middle"))),
    ).toThrow(/index location/);
    expect(() =>
      arrayLayout(
        arrayMetadata(
          (document) =>
            ((document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [
              126, 73, 144,
            ]),
        ),
      ),
    ).toThrow(/whole tiles/);
  });
});

/** The fixture's shared full-resolution store's group document. */
function sharedGroup(store = "bundles.zarr"): Record<string, any> {
  return JSON.parse(readFileSync(`${FIXTURE_ROOT}/${store}/zarr.json`, "utf8"));
}

/** One bundle's group document as a profile-1 store wrote it: that
 * bundle's metadata as `attributes.xue`, and only its own arrays and the
 * coordinates in the consolidated block. */
function profileOneGroup(bundle: string, store = "bundles.zarr"): Record<string, any> {
  const shared = sharedGroup(store);
  const xue = shared.attributes.xue_bundles[bundle];
  const ids = new Set<string>([
    ...xue.variables.map((variable: { id: string }) => variable.id),
    "time",
    "latitude",
    "longitude",
  ]);
  const metadata = Object.fromEntries(
    Object.entries(shared.consolidated_metadata.metadata).filter(([name]) => ids.has(name)),
  );
  return {
    zarr_format: 3,
    node_type: "group",
    attributes: { xue, xue_profile: 1 },
    consolidated_metadata: { ...shared.consolidated_metadata, metadata },
  };
}

/** The fixture manifest's entries that name `store`, in manifest order. */
function bundlesNaming(store: string): string[] {
  const manifest = JSON.parse(readFileSync(`${FIXTURE_ROOT}/manifest.json`, "utf8")) as {
    bundles: { variable: string; zarr?: { path?: string }; variants?: { zarr?: { path?: string } }[] }[];
  };
  return manifest.bundles
    .filter((bundle) =>
      [bundle.zarr, ...(bundle.variants ?? []).map((variant) => variant.zarr)].some((zarr) => zarr?.path === store),
    )
    .map((bundle) => bundle.variable);
}

describe("readGroup", () => {
  it("reads a shared store as the bundle asked for", () => {
    const text = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`, "utf8");
    const document = JSON.parse(text);
    expect(document.attributes.xue_profile).toBe(2);
    expect(document.attributes.xue).toBeUndefined();
    // Every bundle of the tier, in manifest order.
    expect(Object.keys(document.attributes.xue_bundles)).toEqual(bundlesNaming("bundles.zarr"));
    expect(Object.keys(document.attributes.xue_bundles)).toEqual(["tmp2m", "prate", "wind10m"]);
    for (const bundle of ["tmp2m", "prate", "wind10m"]) {
      const group = readGroup(wasm, text, bundle);
      expect(group.profile).toBe(2);
      expect(group.metadata).toEqual(parseBundleMetadata(JSON.stringify(document.attributes.xue_bundles[bundle])));
    }
    expect(readGroup(wasm, text, "tmp2m").metadata.variables.map((variable) => variable.id)).toEqual(["tmp2m"]);
    expect(readGroup(wasm, text, "wind10m").metadata.variables.map((variable) => variable.id)).toEqual([
      "ugrd10m",
      "vgrd10m",
    ]);
    // The consolidated block repeats every bundle's arrays and the shared
    // coordinates, so a generic client opens the store with no listing.
    for (const name of ["tmp2m", "prate", "ugrd10m", "vgrd10m", "time", "latitude", "longitude"]) {
      expect(Object.keys(document.consolidated_metadata.metadata)).toContain(name);
    }
    expect(Object.keys(sharedGroup("bundles.half.zarr").attributes.xue_bundles)).toEqual(
      bundlesNaming("bundles.half.zarr"),
    );
  });

  it("refuses a shared store opened without a bundle, or for one it does not hold", () => {
    const text = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`, "utf8");
    expect(() => readGroup(wasm, text)).toThrow(/bundle id/);
    expect(() => readGroup(wasm, text, "gust")).toThrow(/no bundle "gust"/);
    // Not a key the object inherits either.
    expect(() => readGroup(wasm, text, "constructor")).toThrow(/no bundle "constructor"/);
    const document = JSON.parse(text);
    delete document.attributes.xue_bundles;
    // With its only block gone the group declares no branch of the profile
    // at all, which is refused before its profile is looked at.
    expect(() => readGroup(wasm, JSON.stringify(document), "tmp2m")).toThrow(/no xue metadata block/);
    const broken = JSON.parse(text);
    broken.attributes.xue_bundles.tmp2m = { schemaVersion: 9 };
    expect(() => readGroup(wasm, JSON.stringify(broken), "tmp2m")).toThrow();
    // The prate entry is untouched, so only the bundle read is held to it.
    expect(readGroup(wasm, JSON.stringify(broken), "prate").metadata.variables[0]!.id).toBe("prate");
  });

  it("refuses a shared group whose xue_bundles is empty or not an object", () => {
    for (const value of [{}, [], "tmp2m", null, 7]) {
      const document = sharedGroup();
      document.attributes.xue_bundles = value;
      expect(() => readGroup(wasm, JSON.stringify(document), "tmp2m")).toThrow(/xue_bundles/);
    }
  });

  it("refuses a profile it does not implement", () => {
    for (const profile of [0, 3, 1.5, "2"]) {
      const document = sharedGroup();
      document.attributes.xue_profile = profile;
      expect(() => readGroup(wasm, JSON.stringify(document), "tmp2m")).toThrow(/xue_profile/);
    }
  });

  it("refuses a group carrying both a bundle's block and xue_bundles", () => {
    const shared = sharedGroup();
    const both = { ...shared, attributes: { ...shared.attributes, xue: shared.attributes.xue_bundles.tmp2m } };
    expect(() => readGroup(wasm, JSON.stringify(both), "tmp2m")).toThrow(/more than one of xue, xue_bundles/);
    const single = profileOneGroup("tmp2m");
    single.attributes.xue_bundles = shared.attributes.xue_bundles;
    expect(() => readGroup(wasm, JSON.stringify(single), "tmp2m")).toThrow(/more than one of xue, xue_bundles/);
  });

  it("reads a one-bundle store's attributes.xue through parseBundleMetadata, whichever bundle is named", () => {
    const document = profileOneGroup("tmp2m");
    const text = JSON.stringify(document);
    const group = readGroup(wasm, text);
    expect(group.profile).toBe(1);
    expect(group.metadata.variables[0]!.id).toBe("tmp2m");
    expect(group.metadata).toEqual(parseBundleMetadata(JSON.stringify(document.attributes.xue)));
    expect(readGroup(wasm, text, "tmp2m").metadataJson).toBe(group.metadataJson);
  });

  it("rejects a group without the block, or with a broken one", () => {
    expect(() => readGroup(wasm, JSON.stringify({ zarr_format: 3, node_type: "group", attributes: {} }))).toThrow(
      /xue/,
    );
    expect(() =>
      readGroup(
        wasm,
        JSON.stringify({
          zarr_format: 3,
          node_type: "group",
          attributes: { xue: { schemaVersion: 9 }, xue_profile: 1 },
        }),
      ),
    ).toThrow();
    // A profile-1 reader's refusal of the shared group is its missing block.
    expect(() =>
      readGroup(wasm, JSON.stringify({ zarr_format: 3, node_type: "group", attributes: { xue_profile: 1 } })),
    ).toThrow(/xue/);
  });

  it("ignores the whole-store index an earlier store declares", () => {
    const text = JSON.stringify(profileOneGroup("tmp2m"));
    const document = JSON.parse(text);
    document.attributes.xue_index = { path: "index.bin", shardIndexBytes: 724, timeChunks: 21, arrays: ["tmp2m"] };
    expect(readGroup(wasm, JSON.stringify(document)).metadataJson).toBe(readGroup(wasm, text).metadataJson);
  });
});

describe("a shared store's arrays", () => {
  it("each name their bundle", () => {
    for (const [bundle, ids] of [
      ["tmp2m", ["tmp2m"]],
      ["prate", ["prate"]],
      ["wind10m", ["ugrd10m", "vgrd10m"]],
    ] as const) {
      for (const store of ["bundles.zarr", "bundles.half.zarr"]) {
        for (const id of ids) {
          expect(arrayLayout(readFileSync(`${FIXTURE_ROOT}/${store}/${id}/zarr.json`, "utf8")).bundle).toBe(bundle);
        }
      }
    }
  });

  it("declare no bundle on an array written without one", () => {
    expect(arrayLayout(arrayMetadata()).bundle).toBeNull();
    expect(
      arrayLayout(arrayMetadata((document) => (document.attributes = { xue: { predictor: "raw" } }))).bundle,
    ).toBeNull();
    expect(() => arrayLayout(arrayMetadata((document) => (document.attributes = { xue: { bundle: 7 } })))).toThrow(
      /bundle/,
    );
  });
});

describe("zarrInitMessage", () => {
  it("names the bundle beside the store, which several bundles share", () => {
    const store = { path: "bundles.zarr", byteLength: 10, crc32: "0badf00d" };
    const manifestUrl = "https://example.test/data/gfs.2026081506/manifest.json?v=1";
    const tmp2m = zarrInitMessage(store, "tmp2m", manifestUrl, "a");
    const prate = zarrInitMessage(store, "prate", manifestUrl, "b");
    expect(tmp2m).toMatchObject({
      bundle: "tmp2m",
      url: "https://example.test/data/gfs.2026081506/bundles.zarr",
      crc32: "0badf00d",
    });
    expect(prate.bundle).toBe("prate");
    expect(prate.url).toBe(tmp2m.url);
  });
});

// -- the store over a directory -------------------------------------------------

function openStore(name: string, gap?: number) {
  const log = newFetchLog();
  const store = new ZarrStore(`local://${name}`, "deadbeef", { fetch: localFetch(FIXTURE_ROOT, log), gap });
  return { store, log };
}

describe("ZarrStore", () => {
  it("appends the store's ?v= to every object", () => {
    const { store } = openStore("bundles.zarr");
    expect(store.url("tmp2m/c/0/0/0")).toBe("local://bundles.zarr/tmp2m/c/0/0/0?v=deadbeef");
  });

  it("merges the ranges of one turn into one request and splits them back", async () => {
    const { store, log } = openStore("bundles.zarr");
    const whole = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`);
    const [a, b, c] = await Promise.all([
      store.getRange("zarr.json", { offset: 40, length: 10 }),
      store.getRange("zarr.json", { offset: 0, length: 20 }),
      store.getRange("zarr.json", { offset: 25, length: 5 }),
    ]);
    expect(log.requests).toBe(1);
    expect(log.entries[0]!.range).toBe("bytes=0-49");
    expect(store.stats).toEqual({ requests: 1, ranges: 3, bytes: 50 });
    expect(Buffer.from(a)).toEqual(whole.subarray(40, 50));
    expect(Buffer.from(b)).toEqual(whole.subarray(0, 20));
    expect(Buffer.from(c)).toEqual(whole.subarray(25, 30));
  });

  it("leaves ranges apart beyond the gap, and separate turns separate", async () => {
    const { store, log } = openStore("bundles.zarr", 4);
    await Promise.all([
      store.getRange("zarr.json", { offset: 0, length: 4 }),
      store.getRange("zarr.json", { offset: 9, length: 4 }),
    ]);
    expect(log.requests).toBe(2);
    await store.getRange("zarr.json", { offset: 0, length: 4 });
    await store.getRange("zarr.json", { offset: 4, length: 4 });
    expect(log.requests).toBe(4);
  });

  it("reads a suffix without knowing the length", async () => {
    const { store } = openStore("bundles.zarr");
    const whole = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`);
    const tail = await store.getRange("zarr.json", { suffixLength: 8 });
    expect(Buffer.from(tail)).toEqual(whole.subarray(whole.byteLength - 8));
  });

  it("refuses a missing object and a non-range answer", async () => {
    const { store } = openStore("bundles.zarr");
    await expect(store.get("nope/zarr.json")).rejects.toThrow(/HTTP 404/);
    await expect(store.getRange("nope/zarr.json", { offset: 0, length: 4 })).rejects.toThrow(/HTTP 404/);
  });

  it("asks again for a request that died on the wire, and gives up after the last wait", async () => {
    const whole = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`);
    const log = newFetchLog();
    const served = localFetch(FIXTURE_ROOT, log);
    let failures = 2;
    const flaky: FetchLike = (url, init) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return served(url, init);
    };
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", { fetch: flaky, retryDelays: [0, 0] });
    // The connection drops under it twice; the third try is answered, and
    // the caller never knew.
    expect(Buffer.from(await store.get("zarr.json"))).toEqual(whole);
    expect(store.stats.requests).toBe(1);
    expect(log.requests).toBe(1);
    // An origin that answers none of the tries is the caller's failure.
    failures = 3;
    await expect(store.get("zarr.json")).rejects.toThrow(/Failed to fetch/);
    expect(failures).toBe(0);
    // A status is an answer, and is not asked for again.
    await expect(store.get("nope/zarr.json")).rejects.toThrow(/HTTP 404/);
    expect(log.requests).toBe(2);
  });

  it("asks again for a range answered with the whole object", async () => {
    let ignored = 1;
    let asked = 0;
    const forgetful: FetchLike = async () => {
      asked += 1;
      if (ignored > 0) {
        ignored -= 1;
        return new Response(new Uint8Array(64), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 206 });
    };
    const store = new ZarrStore("local://anything", "deadbeef", { fetch: forgetful, retryDelays: [0, 0] });
    expect([...(await store.getRange("shard", { offset: 8, length: 4 }))]).toEqual([1, 2, 3, 4]);
    expect(asked).toBe(2);
    // An origin that ignores the range every time is the caller's failure.
    ignored = 3;
    await expect(store.getRange("shard", { suffixLength: 4 })).rejects.toThrow(
      /range requests unsupported \(HTTP 200\)/,
    );
    expect(asked).toBe(5);
  });

  it("keeps at most sixteen of a worker's requests on the wire", async () => {
    let active = 0;
    let peak = 0;
    const slow: FetchLike = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return new Response(new Uint8Array(4), { status: 206 });
    };
    const store = new ZarrStore("local://anything", "deadbeef", { fetch: slow });
    // A suffix range is never merged with another, so forty of them are
    // forty requests: sixteen go out and the rest wait their turn.
    const tails = await Promise.all(Array.from({ length: 40 }, () => store.getRange("shard", { suffixLength: 4 })));
    expect(tails).toHaveLength(40);
    expect(peak).toBe(16);
    expect(store.stats.requests).toBe(40);
  });

  it("gives up a request that goes quiet, and asks again", async () => {
    const whole = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`);
    const served = localFetch(FIXTURE_ROOT, newFetchLog());
    const signals: (AbortSignal | null | undefined)[] = [];
    let quiet = 1;
    const stalling: FetchLike = (url, init) => {
      signals.push(init?.signal);
      if (quiet > 0) {
        quiet -= 1;
        // Neither answered nor failed: what a connection closed under a
        // request can leave behind.
        return new Promise<Response>(() => {});
      }
      return served(url, init);
    };
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", {
      fetch: stalling,
      retryDelays: [0, 0],
      stallMs: 20,
    });
    expect(Buffer.from(await store.get("zarr.json"))).toEqual(whole);
    // The quiet one was told to stop; the caller made one request.
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(store.stats.requests).toBe(1);
  });

  it("gives up a body that stops arriving, but not one that is merely long", async () => {
    let calls = 0;
    const halting: FetchLike = async () => {
      calls += 1;
      if (calls > 1) return new Response(new Uint8Array(4), { status: 206 });
      // Two bytes, and then nothing.
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(2));
          },
        }),
        { status: 206 },
      );
    };
    const halted = new ZarrStore("local://anything", "deadbeef", { fetch: halting, retryDelays: [0], stallMs: 30 });
    expect((await halted.getRange("shard", { suffixLength: 4 })).byteLength).toBe(4);
    expect(calls).toBe(2);

    // Eight pieces 40 ms apart take longer than the stall allows a silence,
    // and the body is whole all the same: each piece is a sign of life.
    let drips = 0;
    const dripping: FetchLike = async () => {
      drips += 1;
      return new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            for (let index = 0; index < 8; index += 1) {
              await new Promise((resolve) => setTimeout(resolve, 40));
              controller.enqueue(new Uint8Array(2).fill(index));
            }
            controller.close();
          },
        }),
        { status: 206 },
      );
    };
    const slow = new ZarrStore("local://anything", "deadbeef", { fetch: dripping, retryDelays: [], stallMs: 200 });
    const body = await slow.getRange("shard", { suffixLength: 16 });
    expect([...body]).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]);
    expect(drips).toBe(1);
  });

  it("gets its places on the wire back from requests that never answer", async () => {
    let calls = 0;
    const deaf: FetchLike = () => {
      calls += 1;
      if (calls <= 16) return new Promise<Response>(() => {});
      return Promise.resolve(new Response(new Uint8Array(4), { status: 206 }));
    };
    const store = new ZarrStore("local://anything", "deadbeef", { fetch: deaf, retryDelays: [0], stallMs: 20 });
    // The first sixteen take every place a worker has and are never
    // answered. Without a limit on the silence the other four would wait
    // behind them for good, and so would everything the worker read after.
    const tails = await Promise.all(Array.from({ length: 20 }, () => store.getRange("shard", { suffixLength: 4 })));
    expect(tails).toHaveLength(20);
    expect(calls).toBe(36);
  });

  it("in whole-object mode fetches each object once and cuts every range from it", async () => {
    const log = newFetchLog();
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", {
      fetch: localFetch(FIXTURE_ROOT, log),
      ranges: false,
    });
    expect(store.streams).toBe(false);
    const whole = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`);
    const [a, b] = await Promise.all([
      store.getRange("zarr.json", { offset: 40, length: 10 }),
      store.getRange("zarr.json", { offset: 0, length: 20 }),
    ]);
    const tail = await store.getRange("zarr.json", { suffixLength: 8 });
    // One GET, no Range header, the object held for the later reads.
    expect(log.requests).toBe(1);
    expect(log.entries[0]!.range).toBeNull();
    expect(store.stats).toEqual({ requests: 1, ranges: 3, bytes: whole.byteLength });
    expect(Buffer.from(a)).toEqual(whole.subarray(40, 50));
    expect(Buffer.from(b)).toEqual(whole.subarray(0, 20));
    expect(Buffer.from(tail)).toEqual(whole.subarray(whole.byteLength - 8));
    await expect(store.getRange("zarr.json", { offset: whole.byteLength - 2, length: 4 })).rejects.toThrow(/beyond/);
    // A failed object is forgotten, so the next read tries again.
    await expect(store.getRange("nope/zarr.json", { offset: 0, length: 4 })).rejects.toThrow(/HTTP 404/);
    await expect(store.getRange("nope/zarr.json", { offset: 0, length: 4 })).rejects.toThrow(/HTTP 404/);
    expect(log.requests).toBe(3);
  });
});

// -- assembly against the container ---------------------------------------------

interface Opened {
  session: ZarrSession;
  bundle: InstanceType<Wasm["WasmBundle"]>;
  log: ReturnType<typeof newFetchLog>;
}

/** A fetch over the fixture directory that answers a shared store's group
 * document as `bundle`'s profile-1 one: the same arrays under the
 * one-bundle form. */
function profileOneFetch(bundle: string, log: ReturnType<typeof newFetchLog> = newFetchLog()): FetchLike {
  const base = localFetch(FIXTURE_ROOT, log);
  return async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname !== "/zarr.json") return base(url, init);
    log.requests += 1;
    log.entries.push({ path: `${parsed.hostname}/zarr.json`, range: new Headers(init?.headers).get("Range") });
    return new Response(JSON.stringify(profileOneGroup(bundle, parsed.hostname)), { status: 200 });
  };
}

/** Open `bundleId` out of `storeName` against the container `bundleFile`;
 * `profile: 1` serves the store in its one-bundle form. */
async function open(
  storeName: string,
  bundleId: string,
  bundleFile: string,
  gap?: number,
  profile: 1 | 2 = 2,
): Promise<Opened> {
  const log = newFetchLog();
  const fetch = profile === 1 ? profileOneFetch(bundleId, log) : localFetch(FIXTURE_ROOT, log);
  const store = new ZarrStore(`local://${storeName}`, "deadbeef", { fetch, gap });
  const session = await ZarrSession.open(store, wasm, { bundle: bundleId });
  const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/${bundleFile}`));
  return { session, bundle, log };
}

function region(
  plane: Uint8Array,
  width: number,
  rect: { row: number; column: number; height: number; width: number },
): Uint8Array {
  const out = new Uint8Array(rect.height * rect.width);
  for (let row = 0; row < rect.height; row += 1) {
    out.set(
      plane.subarray((rect.row + row) * width + rect.column, (rect.row + row) * width + rect.column + rect.width),
      row * rect.width,
    );
  }
  return out;
}

/** What one code of a codebook stands for: the values that round to it, or
 * null for a code that says no more than "at or past the edge" — a linear
 * book's first and last codes and a logarithmic one's last and overflow,
 * where a clamp may hide any distance. */
function codeBin(variable: BundleVariable, code: number): [number, number] | null {
  const quantization = variable.quantization;
  if (quantization.type === "linear") {
    if (code <= quantization.minimumCode || code >= quantization.maximumCode) return null;
    const value = decodeValue(variable, code)!;
    return [value - quantization.scale / 2, value + quantization.scale / 2];
  }
  if (code === quantization.zeroCode) return [0, quantization.trace];
  if (code >= quantization.maximumCode) return null;
  // The book's grid is continuous in the code; the half codes either side
  // bound what rounds to this one.
  const at = (fractional: number) => decodeLog(quantization, fractional)!;
  return [code === quantization.minimumCode ? quantization.trace : at(code - 0.5), at(code + 0.5)];
}

/** The same quantity read through a series store's 16-bit codebook and the
 * container's 8-bit one, both quantized from one float: no data in both or
 * neither, and otherwise within the two books' half steps of each other. */
function expectSameReading(
  wide: BundleVariable,
  wideCode: number,
  narrow: BundleVariable,
  narrowCode: number,
  where: string,
): void {
  const wideValue = decodeValue(wide, wideCode);
  const narrowValue = decodeValue(narrow, narrowCode);
  expect(wideValue === null, `${where}: no data in one book only`).toBe(narrowValue === null);
  if (wideValue === null || wideCode === wide.quantization.minimumCode || wideCode >= wide.quantization.maximumCode)
    return;
  const bin = codeBin(narrow, narrowCode);
  if (bin === null) return;
  const half = wide.quantization.type === "linear" ? wide.quantization.scale / 2 : 0;
  const slack = half + 1e-6;
  expect(wideValue, where).toBeGreaterThanOrEqual(bin[0] - slack);
  expect(wideValue, where).toBeLessThanOrEqual(bin[1] + slack);
}

describe("ZarrSession", () => {
  it("opens a shared store as one bundle's metadata and tiling", async () => {
    for (const [bundleId, bundleFile, ids] of [
      ["tmp2m", "tmp2m.xue", [1]],
      ["wind10m", "wind10m.xue", [1, 2]],
    ] as const) {
      const { session, bundle } = await open("bundles.zarr", bundleId, bundleFile);
      expect(parseBundleMetadata(session.metadataJson)).toEqual(parseBundleMetadata(bundle.metadataJson()));
      expect(session.planeLength).toBe(bundle.planeLength());
      expect([...session.tileGeometry()]).toEqual([...bundle.tileGeometry()!]);
      expect(session.numericIds).toEqual([...ids]);
      // The group carries every bundle of the tier and is not part of what
      // the descriptor sizes for this one, so progress leaves it out.
      const group = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`).byteLength;
      expect(session.fetchedBytes).toBe(session.store.stats.bytes - group);
    }
    const one = await open("bundles.zarr", "tmp2m", "tmp2m.xue", undefined, 1);
    expect(one.session.fetchedBytes).toBe(one.session.store.stats.bytes);
  });

  it("refuses a shared store opened without a bundle id", async () => {
    const { store } = openStore("bundles.zarr");
    await expect(ZarrSession.open(store, wasm)).rejects.toThrow(/bundle id/);
  });

  it("refuses an array that declares another bundle", async () => {
    const base = localFetch(FIXTURE_ROOT);
    const fetch: FetchLike = async (url, init) => {
      const response = await base(url, init);
      if (!new URL(url).pathname.endsWith("/tmp2m/zarr.json")) return response;
      const document = JSON.parse(await response.text());
      document.attributes.xue.bundle = "prate";
      return new Response(JSON.stringify(document), { status: 200 });
    };
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", { fetch });
    await expect(ZarrSession.open(store, wasm, { bundle: "tmp2m" })).rejects.toThrow(/belongs to bundle prate/);
  });

  for (const [storeName, bundleId, bundleFile, variables, profile] of [
    ["bundles.zarr", "tmp2m", "tmp2m.xue", [1], 2],
    ["bundles.zarr", "prate", "prate.xue", [1], 2],
    ["bundles.zarr", "wind10m", "wind10m.xue", [1, 2], 2],
    ["bundles.half.zarr", "tmp2m", "tmp2m.half.xue", [1], 2],
    ["bundles.half.zarr", "wind10m", "wind10m.half.xue", [1, 2], 2],
    ["tmp2m.delta.zarr", "tmp2m", "tmp2m.xue", [1], 2],
    // The one-bundle form every published run and case carries.
    ["bundles.zarr", "tmp2m", "tmp2m.xue", [1], 1],
    ["bundles.zarr", "wind10m", "wind10m.xue", [1, 2], 1],
  ] as const) {
    const name = `${bundleId} of ${storeName}${profile === 1 ? " (profile 1)" : ""}`;
    it(`assembles ${name} frames byte for byte as the container decodes ${bundleFile}`, async () => {
      const { session, bundle } = await open(storeName, bundleId, bundleFile, undefined, profile);
      // The chunk boundary at 6, the last frame of the axis in a padded
      // time chunk, and a frame in the middle of a chunk.
      for (const offset of [0, 5, 6, 7, 64, 120]) {
        for (const variable of variables) {
          const plane = await session.decodeFrame(variable, offset);
          expect(Buffer.from(plane)).toEqual(Buffer.from(bundle.decodeFrame(variable, offset)));
        }
      }
    });

    it(`reads ${name} series as the container does`, async () => {
      const { session, bundle } = await open(storeName, bundleId, bundleFile, undefined, profile);
      const metadata = parseBundleMetadata(session.metadataJson);
      const { width, height } = metadata.grid;
      // The grid's corners, a cell inside a tile, and one on the clipped
      // last tile row — scaled, since the half tier's grid is smaller.
      const cells: [number, number][] = [
        [0, 0],
        [width - 1, height - 1],
        [Math.floor(width / 4) + 1, Math.floor(height / 4) + 2],
        [Math.floor(width / 8) + 1, height - 2],
      ];
      for (const [column, row] of cells) {
        for (const variable of variables) {
          const series = await session.decodeSeries(variable, column, row);
          expect([...series]).toEqual([...bundle.decodeSeries(variable, column, row)]);
        }
      }
    });
  }

  for (const [storeName, bundleId, bundleFile, variables] of [
    ["tmp2m.series.zarr", "tmp2m", "tmp2m.xue", [1]],
    ["prate.series.zarr", "prate", "prate.xue", [1]],
    ["wind10m.series.zarr", "wind10m", "wind10m.xue", [1, 2]],
  ] as const) {
    it(`reads ${storeName} series as the container's values, from one chunk, through its own codebook`, async () => {
      const { session, bundle } = await open(storeName, bundleId, bundleFile);
      const metadata = parseBundleMetadata(session.metadataJson);
      const container = parseBundleMetadata(bundle.metadataJson());
      // The store's metadata is the bundle's but for the codebooks of the
      // variables it widens.
      const withoutCodebooks = (value: typeof metadata) => ({
        ...value,
        variables: value.variables.map(({ quantization: _, ...rest }) => rest),
      });
      expect(withoutCodebooks(metadata)).toEqual(withoutCodebooks(container));
      const { width, height } = metadata.grid;
      for (const variable of metadata.variables) {
        const layout = arrayLayout(readFileSync(`${FIXTURE_ROOT}/${storeName}/${variable.id}/zarr.json`, "utf8"));
        // The whole axis is one time chunk, so a cell's series is one inner
        // chunk, where the map store costs one per time chunk.
        expect(layout.timeChunk).toBe(layout.frameCount);
        expect(layout.timeChunks).toBe(1);
        // The width follows the store's own codebook: sixteen-bit where the
        // writer widened the variable, bytes otherwise.
        const nodata = variable.quantization.nodataCode;
        expect(layout.dataType).toBe(nodata > 255 ? "uint16" : "uint8");
        expect(layout.fillValue).toBe(nodata);
      }
      const cells: [number, number][] = [
        [0, 0],
        [width - 1, height - 1],
        [Math.floor(width / 4) + 1, Math.floor(height / 4) + 2],
        [Math.floor(width / 8) + 1, height - 2],
      ];
      for (const [column, row] of cells) {
        for (const numericId of variables) {
          const wide = metadata.variables.find((item) => item.numericId === numericId)!;
          const narrow = container.variables.find((item) => item.numericId === numericId)!;
          const series = await session.decodeSeries(numericId, column, row);
          const codes = bundle.decodeSeries(numericId, column, row);
          expect(series).toBeInstanceOf(Uint16Array);
          expect(series.length).toBe(codes.length);
          for (const [frame, code] of codes.entries()) {
            expectSameReading(
              wide,
              series[frame]!,
              narrow,
              code,
              `${storeName} ${wide.id} (${column}, ${row}) frame ${frame}`,
            );
          }
        }
      }
    });
  }

  it("drops the least recently used chunks under a payload budget and fetches them again on demand", async () => {
    const { session, bundle, log } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    expect(session.payloadBudgetBytes).toBe(Number.POSITIVE_INFINITY);
    // One whole time chunk's worth of chunks, measured rather than assumed.
    await session.decodeFrame(1, 0);
    const oneTimeChunk = session.payloadBytes;
    expect(oneTimeChunk).toBeGreaterThan(0);
    session.payloadBudgetBytes = 2 * oneTimeChunk;
    for (const offset of [6, 12, 18, 24]) {
      expect(Buffer.from(await session.decodeFrame(1, offset))).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
      expect(session.payloadBytes).toBeLessThanOrEqual(session.payloadBudgetBytes);
    }
    // The first time chunk went; asking for it again fetches it again,
    // and the frame is still the container's byte for byte.
    const before = log.requests;
    expect(Buffer.from(await session.decodeFrame(1, 0))).toEqual(Buffer.from(bundle.decodeFrame(1, 0)));
    expect(log.requests).toBeGreaterThan(before);
    expect(session.payloadBytes).toBeLessThanOrEqual(session.payloadBudgetBytes);
    // A series touches every time chunk of one tile — more than this budget
    // holds at once — and still reads as the container does.
    session.payloadBudgetBytes = 1;
    expect([...(await session.decodeSeries(1, 3, 4))]).toEqual([...bundle.decodeSeries(1, 3, 4)]);
    // The budget also governs what `residentBytes` reports: nothing held
    // is counted twice, and nothing evicted is still counted.
    expect(session.residentBytes).toBeGreaterThanOrEqual(session.payloadBytes);
  });

  it("gives every concurrent decode of one time chunk its own frame", async () => {
    const { session, bundle } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    // The chunk local first, so the decodes below all resume in one burst
    // of microtasks, as a precipitation total's window asks for them.
    await session.decodeFrame(1, 0);
    const offsets = [5, 4, 3, 2, 1, 0];
    const planes = await Promise.all(offsets.map((offset) => session.decodeFrame(1, offset)));
    for (const [at, offset] of offsets.entries()) {
      expect(Buffer.from(planes[at]!)).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
    }
    // Each plane is an array of its own, whole, so a worker can post its
    // buffer without a copy: nothing is shared for a later decode to write.
    expect(new Set(planes.map((plane) => plane.buffer)).size).toBe(planes.length);
    for (const plane of planes) {
      expect(plane.byteOffset).toBe(0);
      expect(plane.buffer.byteLength).toBe(session.planeLength);
    }
  });

  it("decodes frames of two time chunks at once, each from its own chunk", async () => {
    const { session, bundle } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    // Both time chunks local first, so the decodes interleave: the reader
    // holds one time chunk's tiles and is moved between the two.
    await Promise.all([session.decodeFrame(1, 0), session.decodeFrame(1, 6)]);
    const offsets = [0, 6, 1, 7, 5, 11];
    const planes = await Promise.all(offsets.map((offset) => session.decodeFrame(1, offset)));
    for (const [at, offset] of offsets.entries()) {
      expect(Buffer.from(planes[at]!)).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
    }
  });

  it("decodes again after its cache is cleared", async () => {
    const { session, bundle } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    await session.decodeFrame(1, 3);
    session.clearCache();
    expect(Buffer.from(await session.decodeFrame(1, 3))).toEqual(Buffer.from(bundle.decodeFrame(1, 3)));
  });

  it("assembles the same frames and series over whole objects, one GET per shard", async () => {
    const log = newFetchLog();
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", {
      fetch: localFetch(FIXTURE_ROOT, log),
      ranges: false,
    });
    const session = await ZarrSession.open(store, wasm, { bundle: "tmp2m", payloadBudgetBytes: 64 * 1024 * 1024 });
    expect(session.payloadBudgetBytes).toBe(64 * 1024 * 1024);
    const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/tmp2m.xue`));
    const opened = log.requests;
    for (const offset of [0, 5, 7, 120]) {
      expect(Buffer.from(await session.decodeFrame(1, offset))).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
    }
    // The array is one shard: one object, fetched once for its index and
    // held for every frame after, and every request went out without a
    // Range header.
    expect(log.requests - opened).toBe(1);
    expect(log.entries.every((entry) => entry.range === null)).toBe(true);
    expect([...(await session.decodeSeries(1, 3, 4))]).toEqual([...bundle.decodeSeries(1, 3, 4)]);
  });

  it("decodes only the tiles asked for, with the same coverage the container gives", async () => {
    const { session, bundle } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    const metadata = parseBundleMetadata(session.metadataJson);
    const rects = viewportTileRects(
      metadata,
      { tileWidth: 16, tileHeight: 16, columns: 9, rows: 5 },
      { west: -60, east: 30, south: -10, north: 40 },
      0,
    );
    expect(rects).not.toBeNull();
    const plane = await session.decodeFrame(1, 9, rects);
    const reference = bundle.decodeFrame(1, 9);
    for (const rect of rects as TileRect[]) {
      const box = {
        row: rect.firstRow * 16,
        column: rect.firstColumn * 16,
        height: Math.min((rect.lastRow + 1) * 16, 73) - rect.firstRow * 16,
        width: Math.min((rect.lastColumn + 1) * 16, 144) - rect.firstColumn * 16,
      };
      expect(Buffer.from(region(plane, 144, box))).toEqual(Buffer.from(region(reference, 144, box)));
    }
    // Outside the rectangles the plane is zero, at a corner none covers.
    expect(plane[0]).toBe(0);
    // No rectangle at all is no tile, not the whole plane.
    expect((await session.decodeFrame(1, 9, [])).every((code) => code === 0)).toBe(true);
  });

  const TMP2M_INDEX_BYTES = indexLength(21 * 45);

  /** A fetch over the fixture directory whose answer for the tmp2m shard's
   * index — the suffix range — is rewritten, so the session's index
   * handling can be walked. */
  function fetchWithIndex(
    log: ReturnType<typeof newFetchLog>,
    doctor: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>,
  ): FetchLike {
    const base = localFetch(FIXTURE_ROOT, log);
    return async (url, init) => {
      const response = await base(url, init);
      const range = new Headers(init?.headers).get("Range") ?? "";
      if (!new URL(url).pathname.endsWith("/tmp2m/c/0/0/0") || !range.startsWith("bytes=-")) return response;
      const bytes = doctor(new Uint8Array(await response.arrayBuffer()));
      return new Response(bytes, { status: 206, headers: { "content-range": `bytes 0-${bytes.byteLength - 1}/*` } });
    };
  }

  /** Edit the index in place and reseal its CRC-32C. */
  function resealed(bytes: Uint8Array<ArrayBuffer>, edit: (index: Uint8Array) => void): Uint8Array<ArrayBuffer> {
    edit(bytes);
    new DataView(bytes.buffer, bytes.byteOffset).setUint32(
      bytes.byteLength - 4,
      crc32c(bytes.subarray(0, bytes.byteLength - 4)),
      true,
    );
    return bytes;
  }

  it("fills a chunk the shard never held with the fill value", async () => {
    const { session } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    const metadata = parseBundleMetadata(session.metadataJson);
    // The first tile's pair of time chunk 0 becomes the all-ones sentinel.
    const log = newFetchLog();
    const doctored = new ZarrStore("local://bundles.zarr", "deadbeef", {
      fetch: fetchWithIndex(log, (bytes) => resealed(bytes, (index) => index.fill(0xff, 0, INDEX_ENTRY_BYTES))),
    });
    const doctoredSession = await ZarrSession.open(doctored, wasm, { bundle: "tmp2m" });
    const plane = await doctoredSession.decodeFrame(1, 0);
    const nodata = (metadata.variables[0]!.quantization as { nodataCode: number }).nodataCode;
    expect(plane[0]).toBe(nodata);
    expect(plane[15 * 144 + 15]).toBe(nodata);
    expect(plane[16 * 144 + 15]).not.toBe(nodata);
  });

  it("refuses a shard index that fails to verify", async () => {
    const log = newFetchLog();
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", {
      fetch: fetchWithIndex(log, (bytes) => {
        bytes[3] = bytes[3]! ^ 0x01;
        return bytes;
      }),
    });
    const session = await ZarrSession.open(store, wasm, { bundle: "tmp2m" });
    await expect(session.decodeFrame(1, 0)).rejects.toThrow(/CRC-32C/);
  });

  it("costs the requests the design predicts, before and after coalescing", async () => {
    const merged = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    await merged.session.decodeFrame(1, 0);
    // The group and the array document, the shard's index as one suffix
    // range — the whole array's index, since the array is one shard — and
    // the time chunk's body in one merged range.
    expect(merged.log.requests).toBe(4);
    expect(merged.log.entries.map((entry) => [entry.path, entry.range?.startsWith("bytes=-") ?? false])).toEqual([
      ["bundles.zarr/zarr.json", false],
      ["bundles.zarr/tmp2m/zarr.json", false],
      ["bundles.zarr/tmp2m/c/0/0/0", true],
      ["bundles.zarr/tmp2m/c/0/0/0", false],
    ]);
    expect(merged.log.entries[2]!.range).toBe(`bytes=-${TMP2M_INDEX_BYTES}`);
    expect(merged.session.store.stats.ranges).toBe(1 + 45);
    // Six tiles of one row are one request; a 3 x 2 rectangle two rows on,
    // whose index the session already holds.
    const before = merged.log.requests;
    await merged.session.decodeFrame(1, 6, [{ firstColumn: 2, firstRow: 1, lastColumn: 4, lastRow: 2 }]);
    expect(merged.log.requests - before).toBe(1);

    const separate = await open("bundles.zarr", "tmp2m", "tmp2m.xue", -1);
    await separate.session.decodeFrame(1, 0);
    expect(separate.log.requests).toBe(2 + 1 + 45);

    // A series is opening plus one chunk per time chunk — exactly what the
    // container costs beyond its prefix — and nothing proportional to the
    // frame count; on this small fixture neighbouring time chunks lie
    // within the coalescing gap, so the requests are fewer still.
    const series = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    await series.session.decodeSeries(1, 37, 20);
    expect(series.session.store.stats.ranges).toBe(1 + 21);
    expect(series.log.requests).toBeLessThanOrEqual(2 + 1 + 21);
  });

  /** A fetch that serves the fixture's tmp2m store in the profile's earlier
   * form — one shard per time chunk — by cutting the single shard up on the
   * way out, with the array document's chunk shape to match. */
  function legacyFetch(log: ReturnType<typeof newFetchLog>): FetchLike {
    const base = localFetch(FIXTURE_ROOT, log);
    const shard = readFileSync(`${FIXTURE_ROOT}/bundles.zarr/tmp2m/c/0/0/0`);
    const index = indexEntries(
      wasm.parseShardIndex(new Uint8Array(shard.subarray(shard.byteLength - TMP2M_INDEX_BYTES)), 21 * 45),
    );
    const shards = new Map<number, Buffer>();
    for (let timeChunk = 0; timeChunk < 21; timeChunk += 1) {
      const payloads = index
        .slice(timeChunk * 45, (timeChunk + 1) * 45)
        .map((entry) => shard.subarray(entry!.offset, entry!.offset + entry!.length));
      const table = new Uint8Array(indexLength(45));
      const view = new DataView(table.buffer);
      let cursor = 0;
      payloads.forEach((payload, tile) => {
        view.setBigUint64(tile * INDEX_ENTRY_BYTES, BigInt(cursor), true);
        view.setBigUint64(tile * INDEX_ENTRY_BYTES + 8, BigInt(payload.byteLength), true);
        cursor += payload.byteLength;
      });
      view.setUint32(45 * INDEX_ENTRY_BYTES, crc32c(table.subarray(0, 45 * INDEX_ENTRY_BYTES)), true);
      shards.set(timeChunk, Buffer.concat([...payloads, Buffer.from(table)]));
    }
    return async (url, init) => {
      const pathname = new URL(url).pathname;
      if (pathname.endsWith("/tmp2m/zarr.json")) {
        const document = JSON.parse(await (await base(url, init)).text());
        document.chunk_grid.configuration.chunk_shape = [6, 80, 144];
        return new Response(JSON.stringify(document), { status: 200 });
      }
      const match = /\/tmp2m\/c\/(\d+)\/0\/0$/.exec(pathname);
      if (!match) return base(url, init);
      const body = shards.get(Number(match[1]));
      if (!body) return new Response("missing", { status: 404 });
      const range = new Headers(init?.headers).get("Range") ?? "";
      log.requests += 1;
      log.entries.push({ path: pathname.slice(1), range: range || null });
      const suffix = /^bytes=-(\d+)$/.exec(range);
      const span = /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = suffix ? Math.max(0, body.byteLength - Number(suffix[1])) : Number(span![1]);
      const end = suffix ? body.byteLength - 1 : Math.min(Number(span![2]), body.byteLength - 1);
      return new Response(new Uint8Array(body.subarray(start, end + 1)), { status: 206 });
    };
  }

  it("reads a store cut one shard per time chunk as it reads the container", async () => {
    const log = newFetchLog();
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", { fetch: legacyFetch(log) });
    const session = await ZarrSession.open(store, wasm, { bundle: "tmp2m" });
    const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/tmp2m.xue`));
    for (const offset of [0, 5, 6, 64, 120]) {
      expect(Buffer.from(await session.decodeFrame(1, offset))).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
    }
    expect([...(await session.decodeSeries(1, 37, 20))]).toEqual([...bundle.decodeSeries(1, 37, 20)]);
    // Every shard's index was read as its own suffix range.
    expect(log.entries.filter((entry) => entry.range === `bytes=-${indexLength(45)}`)).toHaveLength(21);
  });

  it("refuses arrays of one store cut differently", async () => {
    const base = localFetch(FIXTURE_ROOT);
    const fetch: FetchLike = async (url, init) => {
      const response = await base(url, init);
      if (!new URL(url).pathname.endsWith("/vgrd10m/zarr.json")) return response;
      const document = JSON.parse(await response.text());
      document.chunk_grid.configuration.chunk_shape[0] = 6;
      return new Response(JSON.stringify(document), { status: 200 });
    };
    const store = new ZarrStore("local://bundles.zarr", "deadbeef", { fetch });
    await expect(ZarrSession.open(store, wasm, { bundle: "wind10m" })).rejects.toThrow(/cut the same way/);
  });

  it("refuses a cell or a frame outside the array", async () => {
    const { session } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    await expect(session.decodeSeries(1, 144, 0)).rejects.toThrow(/outside/);
    await expect(session.decodeFrame(1, 121)).rejects.toThrow(/no plane/);
    await expect(session.decodeFrame(2, 0)).rejects.toThrow(/no array/);
  });

  it("gives its arrays back when disposed and answers nothing afterwards", async () => {
    const { session } = await open("bundles.zarr", "tmp2m", "tmp2m.xue");
    await session.decodeSeries(1, 37, 20);
    session.dispose();
    expect(session.numericIds).toEqual([]);
    await expect(session.decodeSeries(1, 37, 20)).rejects.toThrow(/no array/);
  });
});

// -- a window cut along time -----------------------------------------------------

/** A segment's metadata document: the fixture bundle's, its frames at
 * `offsets` ten-minute steps from `runTime`, everything else held fixed. */
function segmentMetadata(runTime: string, offsets: number[], label?: string): string {
  const document = JSON.parse(readFileSync(`${FIXTURE_ROOT}/bundles.zarr/zarr.json`, "utf8")).attributes.xue_bundles
    .tmp2m;
  document.runTime = runTime;
  document.time = canonicalTimeBlock(offsets.map((offset) => offset * 600)).block;
  if (label !== undefined) document.variables[0].label = label;
  return JSON.stringify(document);
}

describe("canonicalTimeBlock", () => {
  it("writes the coarsest unit and the uniform or listed offsets", () => {
    expect(canonicalTimeBlock([0, 600, 1200]).block).toEqual({
      unitSeconds: 600,
      firstFrameOffset: 0,
      frameCount: 3,
      frameStep: 1,
    });
    expect(canonicalTimeBlock([0, 3600, 7200]).block).toEqual({
      unitSeconds: 3600,
      firstFrameOffset: 0,
      frameCount: 3,
      frameStep: 1,
    });
    expect(canonicalTimeBlock([0]).block).toEqual({
      unitSeconds: 3600,
      firstFrameOffset: 0,
      frameCount: 1,
      frameStep: 1,
    });
    const gap = canonicalTimeBlock([0, 600, 1800, 2400]);
    expect(gap.block).toEqual({ unitSeconds: 600, firstFrameOffset: 0, frameCount: 4, frameOffsets: [0, 1, 3, 4] });
    expect(Object.keys(gap.block)).toEqual(["unitSeconds", "firstFrameOffset", "frameCount", "frameOffsets"]);
  });
});

describe("mergeSegmentMetadata", () => {
  it("joins the segments' axes and maps each frame to the bundle's offset", () => {
    const merged = mergeSegmentMetadata([
      segmentMetadata("2026-10-12T02:00:00Z", [0, 1, 2, 3, 4, 5]),
      segmentMetadata("2026-10-12T03:00:00Z", [0, 2, 3]),
    ]);
    const document = JSON.parse(merged.metadataJson);
    expect(document.runTime).toBe("2026-10-12T02:00:00Z");
    expect(document.time).toEqual({
      unitSeconds: 600,
      firstFrameOffset: 0,
      frameCount: 9,
      frameOffsets: [0, 1, 2, 3, 4, 5, 6, 8, 9],
    });
    expect(Object.keys(document)).toEqual(Object.keys(JSON.parse(segmentMetadata("2026-10-12T02:00:00Z", [0, 1]))));
    expect(merged.offsets).toEqual([
      [0, 1, 2, 3, 4, 5],
      [6, 8, 9],
    ]);
    // The joined axis is a bundle axis like any other.
    expect(parseBundleMetadata(merged.metadataJson).time.frameCount).toBe(9);
  });

  it("writes a uniform joined axis as a step", () => {
    const merged = mergeSegmentMetadata([
      segmentMetadata("2026-10-12T00:00:00Z", [0, 1]),
      segmentMetadata("2026-10-12T00:20:00Z", [0]),
    ]);
    expect(JSON.parse(merged.metadataJson).time).toEqual({
      unitSeconds: 600,
      firstFrameOffset: 0,
      frameCount: 3,
      frameStep: 1,
    });
    expect(merged.offsets).toEqual([[0, 1], [2]]);
  });

  it("refuses segments that are not one bundle or not in time order", () => {
    expect(() =>
      mergeSegmentMetadata([
        segmentMetadata("2026-10-12T02:00:00Z", [0, 1]),
        segmentMetadata("2026-10-12T03:00:00Z", [0, 1], "other"),
      ]),
    ).toThrow(/one bundle/);
    expect(() =>
      mergeSegmentMetadata([
        segmentMetadata("2026-10-12T03:00:00Z", [0, 1]),
        segmentMetadata("2026-10-12T02:00:00Z", [0, 1]),
      ]),
    ).toThrow(/time order/);
    // Overlapping: the second segment's first frame is the first's last.
    expect(() =>
      mergeSegmentMetadata([
        segmentMetadata("2026-10-12T02:00:00Z", [0, 1, 2, 3, 4, 5, 6]),
        segmentMetadata("2026-10-12T03:00:00Z", [0, 1]),
      ]),
    ).toThrow(/time order/);
    expect(() => mergeSegmentMetadata([])).toThrow(/no segments/);
  });
});

describe("SegmentedZarrSession", () => {
  /** The fixture's shared store again, every bundle's run time moved
   * `hours` later: a second shared segment holding the same codes on the
   * next stretch of clock. */
  function shiftedStore(hours: number): ZarrStore {
    const base = localFetch(FIXTURE_ROOT);
    const fetch: FetchLike = async (url, init) => {
      const response = await base(url, init);
      if (new URL(url).pathname !== "/zarr.json" || hours === 0) return response;
      const document = JSON.parse(await response.text());
      for (const metadata of Object.values(document.attributes.xue_bundles) as { runTime: string }[]) {
        const runTime = Date.parse(metadata.runTime) + hours * 3_600_000;
        metadata.runTime = new Date(runTime).toISOString().replace(".000Z", "Z");
      }
      return new Response(JSON.stringify(document), { status: 200 });
    };
    return new ZarrStore("local://bundles.zarr", "deadbeef", { fetch });
  }

  const TMP2M = { bundle: "tmp2m" };

  it("reads two segments as one axis, frame by frame and as a series", async () => {
    const session = await SegmentedZarrSession.open([shiftedStore(0), shiftedStore(121)], wasm, TMP2M);
    const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/tmp2m.xue`));
    const metadata = parseBundleMetadata(session.metadataJson);
    expect(metadata.time.frameCount).toBe(242);
    expect(session.frameOffsets).toEqual(Array.from({ length: 242 }, (_, index) => index));
    // A frame of the second segment is that segment's chunks, fetched there.
    const keys = session.chunksFor(1, 125, null);
    expect(keys.every((key) => key.segment === 1)).toBe(true);
    expect(session.frameResident(1, 125, null)).toBe(false);
    await session.ensureChunks(keys);
    expect(session.frameResident(1, 125, null)).toBe(true);
    expect(session.frameResident(1, 4, null)).toBe(false);
    for (const offset of [0, 7, 120]) {
      expect(Buffer.from(await session.decodeFrame(1, offset))).toEqual(Buffer.from(bundle.decodeFrame(1, offset)));
      expect(Buffer.from(await session.decodeFrame(1, offset + 121))).toEqual(
        Buffer.from(bundle.decodeFrame(1, offset)),
      );
    }
    const series = await session.decodeSeries(1, 37, 20);
    const one = [...bundle.decodeSeries(1, 37, 20)];
    expect([...series]).toEqual([...one, ...one]);
    await expect(session.decodeFrame(1, 242)).rejects.toThrow(/no plane/);
  });

  it("reads another bundle over the same shared segments as its own", async () => {
    const session = await SegmentedZarrSession.open([shiftedStore(0), shiftedStore(121)], wasm, { bundle: "wind10m" });
    const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/wind10m.xue`));
    expect(session.numericIds).toEqual([1, 2]);
    expect(parseBundleMetadata(session.metadataJson).variables.map((variable) => variable.id)).toEqual([
      "ugrd10m",
      "vgrd10m",
    ]);
    for (const variable of [1, 2]) {
      expect(Buffer.from(await session.decodeFrame(variable, 7 + 121))).toEqual(
        Buffer.from(bundle.decodeFrame(variable, 7)),
      );
    }
    await expect(SegmentedZarrSession.open([shiftedStore(0), shiftedStore(121)], wasm)).rejects.toThrow(/bundle id/);
  });

  /** What the time chunk holding `frame` costs in compressed chunks: the
   * payload bytes a whole-plane decode of it leaves held. */
  async function timeChunkBytes(frame: number): Promise<number> {
    const session = await ZarrSession.open(shiftedStore(0), wasm, TMP2M);
    await session.decodeFrame(1, frame);
    return session.payloadBytes;
  }

  it("shares one payload budget over the segments, evicting the least recently used", async () => {
    const budget = await timeChunkBytes(0);
    const session = await SegmentedZarrSession.open([shiftedStore(0), shiftedStore(121)], wasm, {
      ...TMP2M,
      payloadBudgetBytes: budget,
    });
    // The whole budget is the first segment's to use while it plays...
    await session.decodeFrame(1, 0);
    expect(session.payloadBytes).toBe(budget);
    expect(session.frameResident(1, 0, null)).toBe(true);
    // ...and moving into the second takes it over, evicting the first's.
    const bundle = new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/tmp2m.xue`));
    expect(Buffer.from(await session.decodeFrame(1, 121))).toEqual(Buffer.from(bundle.decodeFrame(1, 0)));
    expect(session.frameResident(1, 121, null)).toBe(true);
    expect(session.frameResident(1, 0, null)).toBe(false);
    expect(session.payloadBytes).toBeLessThanOrEqual(budget);
  });

  it("leaves a plain session's own budget as it was", async () => {
    // Room for either time chunk, not both.
    const budget = Math.max(await timeChunkBytes(0), await timeChunkBytes(6));
    const session = await ZarrSession.open(shiftedStore(0), wasm, { ...TMP2M, payloadBudgetBytes: budget });
    expect(session.payloadBudgetBytes).toBe(budget);
    await session.decodeFrame(1, 0);
    await session.decodeFrame(1, 6);
    expect(session.frameResident(1, 6, null)).toBe(true);
    expect(session.frameResident(1, 0, null)).toBe(false);
    expect(session.payloadBytes).toBeLessThanOrEqual(budget);
  });

  it("refuses segments that overlap in time", async () => {
    await expect(SegmentedZarrSession.open([shiftedStore(0), shiftedStore(100)], wasm, TMP2M)).rejects.toThrow(
      /time order/,
    );
  });
});

// -- a series store's widths -------------------------------------------------------

/** The cell the stores below carry a series at, inside the first 8 x 8 block. */
const SERIES_CELL = { column: 3, row: 2 } as const;
const SERIES_BLOCK = 8;
const SERIES_FRAMES = 121;

interface SeriesStoreOptions {
  /** uint16 codes under the 16-bit book, or uint8 under the map's. */
  wide: boolean;
  delta: boolean;
  /** The cell's code on every frame. */
  codes: readonly number[];
  /** The codebook the group names for the variable, where it is to differ
   * from the one the array is written in. */
  groupQuantization?: Record<string, unknown>;
  /** Cut the array into bands of five block rows, the cell's block the
   * second band's first, `SERIES_BAND_ROWS` rows down the grid. */
  banded?: boolean;
}

/** Rows of one band of a banded series store: five blocks of the ten the
 * fixture's grid has. */
const SERIES_BAND_ROWS = 5 * SERIES_BLOCK;

/** The fixture container's `tmp2m` metadata, the map's 8-bit book in it. */
function containerMetadata(): Record<string, any> {
  return JSON.parse(new wasm.WasmBundle(readFileSync(`${FIXTURE_ROOT}/tmp2m.xue`)).metadataJson()) as Record<
    string,
    any
  >;
}

/** Write a one-bundle series store of the fixture's `tmp2m` to a directory
 * of its own and return a store over it. Only the first block's chunk is
 * written — the cell's series, every other cell no data — and the rest of
 * the index names chunks the shard never held. */
function seriesStore(options: SeriesStoreOptions): ZarrStore {
  const container = containerMetadata();
  const narrowQuantization = container.variables[0].quantization as { nodataCode: number };
  const quantization = options.wide ? TMP2M_SERIES_QUANTIZATION : narrowQuantization;
  const metadata = structuredClone(container);
  metadata.variables[0].quantization = options.groupQuantization ?? quantization;
  const group = { zarr_format: 3, node_type: "group", attributes: { xue: metadata, xue_profile: 1 } };
  const whole = options.wide
    ? uint16ArrayMetadata(() => {}, options.delta)
    : arrayMetadata((document) => {
        (document.chunk_grid as { configuration: { chunk_shape: number[] } }).configuration.chunk_shape = [
          121, 80, 144,
        ];
        const sharding = shardingConfiguration(document);
        sharding.chunk_shape = [SERIES_FRAMES, SERIES_BLOCK, SERIES_BLOCK];
        sharding.codecs = [
          ...(options.delta ? [{ name: "xue.delta", configuration: { axis: 0 } }] : []),
          { name: "bytes" },
          { name: "zstd", configuration: { level: 15, checksum: true } },
        ];
        document.fill_value = narrowQuantization.nodataCode;
        document.attributes = {
          xue: { variable: container.variables[0], predictor: options.delta ? "previous" : "raw" },
          _FillValue: narrowQuantization.nodataCode,
        };
      });
  const nodata = quantization.nodataCode;
  const modulus = options.wide ? 0x10000 : 0x100;
  const cells = SERIES_BLOCK * SERIES_BLOCK;
  const codes = new Uint32Array(SERIES_FRAMES * cells).fill(nodata);
  const cell = SERIES_CELL.row * SERIES_BLOCK + SERIES_CELL.column;
  options.codes.forEach((code, frame) => (codes[frame * cells + cell] = code));
  // PREVIOUS: each frame stored as its difference from the one before,
  // modulo the type's range, cell by cell along the time axis.
  const stored = Uint32Array.from(codes, (code, at) =>
    options.delta && at >= cells ? (code - codes[at - cells]! + modulus) % modulus : code,
  );
  const raw = new Uint8Array(stored.length * (options.wide ? 2 : 1));
  const view = new DataView(raw.buffer);
  stored.forEach((code, at) => (options.wide ? view.setUint16(at * 2, code, true) : view.setUint8(at, code)));
  const payload = new Uint8Array(zstdCompressSync(raw, { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }));
  const document = JSON.parse(whole);
  if (options.banded) document.chunk_grid.configuration.chunk_shape[1] = SERIES_BAND_ROWS;
  const array = JSON.stringify(document);
  const blockRows = document.chunk_grid.configuration.chunk_shape[1] / SERIES_BLOCK;
  const tiles = blockRows * Math.ceil(144 / SERIES_BLOCK);
  const index = buildIndex(
    Array.from({ length: tiles }, (_, position) => (position === 0 ? { offset: 0, length: payload.byteLength } : null)),
  );
  const root = mkdtempSync(join(tmpdir(), "xue-series-"));
  const band = options.banded ? 1 : 0;
  mkdirSync(join(root, `series.zarr/tmp2m/c/0/${band}`), { recursive: true });
  writeFileSync(join(root, "series.zarr/zarr.json"), JSON.stringify(group));
  writeFileSync(join(root, "series.zarr/tmp2m/zarr.json"), array);
  writeFileSync(join(root, `series.zarr/tmp2m/c/0/${band}/0`), Buffer.concat([payload, index]));
  return new ZarrStore("local://series.zarr", "deadbeef", { fetch: localFetch(root) });
}

/** A series of tmp2m codes in the 16-bit book: 1234 (33.4 °C) and its
 * neighbours, with no data on frame 5 and code 0 on frame 6, a step down
 * that wraps the delta's modulus. */
const WIDE_CODES = Array.from({ length: SERIES_FRAMES }, (_, frame) =>
  frame === 5 ? 65535 : frame === 6 ? 0 : 1234 + (frame % 7),
);
/** The same in the map's book, for a uint8 store as published so far. */
const NARROW_CODES = Array.from({ length: SERIES_FRAMES }, (_, frame) => (frame === 5 ? 255 : 186 + (frame % 7)));

/** The centre of `SERIES_CELL` on the fixture's grid, which a pin there
 * reads. */
function seriesCellCentre(metadata: ReturnType<typeof parseBundleMetadata>): { longitude: number; latitude: number } {
  const grid = metadata.grid as unknown as {
    firstLongitude: number;
    firstLatitude: number;
    longitudeStep: number;
    latitudeStep: number;
  };
  return {
    longitude: grid.firstLongitude + SERIES_CELL.column * grid.longitudeStep,
    latitude: grid.firstLatitude + SERIES_CELL.row * grid.latitudeStep,
  };
}

describe("a series store", () => {
  it("reads a cell out of the band of rows that holds it, and no other shard", async () => {
    const store = seriesStore({ wide: true, delta: true, codes: WIDE_CODES, banded: true });
    const session = await ZarrSession.open(store, wasm, { bundle: "tmp2m" });
    // Only the second band is on disk: asking for the first would fail.
    const row = SERIES_BAND_ROWS + SERIES_CELL.row;
    expect([...(await session.decodeSeries(1, SERIES_CELL.column, row))]).toEqual(WIDE_CODES);
    await expect(session.decodeSeries(1, SERIES_CELL.column, SERIES_CELL.row)).rejects.toThrow();
  });

  for (const delta of [false, true]) {
    const chain = delta ? "through the delta chain" : "under [bytes, zstd]";

    it(`reads a uint16 series ${chain} through the store's own 16-bit codebook`, async () => {
      const session = await ZarrSession.open(seriesStore({ wide: true, delta, codes: WIDE_CODES }), wasm, {
        bundle: "tmp2m",
      });
      const series = await session.decodeSeries(1, SERIES_CELL.column, SERIES_CELL.row);
      expect(series).toBeInstanceOf(Uint16Array);
      expect([...series]).toEqual(WIDE_CODES);
      // Elsewhere in the block, and in a block the shard never held: no data.
      expect([...(await session.decodeSeries(1, 0, 0))].every((code) => code === 65535)).toBe(true);
      expect([...(await session.decodeSeries(1, 100, 50))].every((code) => code === 65535)).toBe(true);
      // The values come out of the store's book, not the map's.
      const variable = parseBundleMetadata(session.metadataJson).variables[0]!;
      expect(variable.quantization).toEqual(TMP2M_SERIES_QUANTIZATION);
      expect(decodeValue(variable, series[0]!)).toBeCloseTo(33.4, 6);
      expect(decodeValue(variable, series[5]!)).toBeNull();
      expect(decodeValue(variable, series[6]!)).toBeCloseTo(-90, 6);
    });

    it(`still reads a uint8 series store ${chain}`, async () => {
      const session = await ZarrSession.open(seriesStore({ wide: false, delta, codes: NARROW_CODES }), wasm, {
        bundle: "tmp2m",
      });
      const series = await session.decodeSeries(1, SERIES_CELL.column, SERIES_CELL.row);
      expect(series).toBeInstanceOf(Uint16Array);
      expect([...series]).toEqual(NARROW_CODES);
      const variable = parseBundleMetadata(session.metadataJson).variables[0]!;
      // The map's book: half degrees from -60 °C.
      expect(decodeValue(variable, series[0]!)).toBeCloseTo(33, 6);
      expect(decodeValue(variable, series[5]!)).toBeNull();
    });
  }

  it("draws no frame out of a uint16 array", async () => {
    const session = await ZarrSession.open(seriesStore({ wide: true, delta: false, codes: WIDE_CODES }), wasm, {
      bundle: "tmp2m",
    });
    await expect(session.decodeFrame(1, 0)).rejects.toThrow();
  });

  it("refuses an array whose width is not its group's codebook", async () => {
    const narrow = containerMetadata().variables[0].quantization as Record<string, unknown>;
    // 16-bit codes under the map's book, and 8-bit ones under the series book.
    await expect(
      ZarrSession.open(seriesStore({ wide: true, delta: false, codes: WIDE_CODES, groupQuantization: narrow }), wasm, {
        bundle: "tmp2m",
      }),
    ).rejects.toThrow(/codebook/);
    await expect(
      ZarrSession.open(
        seriesStore({
          wide: false,
          delta: false,
          codes: NARROW_CODES,
          groupQuantization: { ...TMP2M_SERIES_QUANTIZATION },
        }),
        wasm,
        { bundle: "tmp2m" },
      ),
    ).rejects.toThrow(/codebook/);
  });

  it("gives a pin the 16-bit reading, and no data where the code is 65535", async () => {
    const session = await ZarrSession.open(seriesStore({ wide: true, delta: true, codes: WIDE_CODES }), wasm, {
      bundle: "tmp2m",
    });
    const metadata = parseBundleMetadata(session.metadataJson);
    const offsets = [...session.frameOffsets];
    // What the worker posts, a Uint16Array's buffer, read back as the panel
    // reads it.
    const posted = new Uint16Array(await session.decodeSeries(1, SERIES_CELL.column, SERIES_CELL.row)).buffer;
    const centre = seriesCellCentre(metadata);
    const probe = new ProbeSeries(centre.longitude, centre.latitude);
    expect(probe.cellFor(metadata)).toMatchObject(SERIES_CELL);
    expect(probe.adopt(metadata, "series", offsets, new Uint16Array(posted))).toBe(true);
    const values = probeSeriesValues(probe, [{ key: "series", variable: metadata.variables[0]! }], offsets);
    expect(values[0]).toBeCloseTo(33.4, 6);
    expect(values[1]).toBeCloseTo(33.5, 6);
    expect(values[5]).toBeNull();
    expect(values[6]).toBeCloseTo(-90, 6);
  });
});
