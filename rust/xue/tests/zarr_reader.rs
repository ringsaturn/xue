//! `zarr::ArrayReader` against the container.
//!
//! The web fixtures (`tests/prepare_web_fixture.py`) hold each bundle as a
//! `.xue` and as the stores exported from it. A frame the reader assembles
//! from a store's shards must be, byte for byte, the frame `Bundle` decodes
//! from the container, and a cell's series the container's: one shard with its index at the end (the shared
//! stores), the delta chain with its index at the start, a RAW variable and a
//! two-variable bundle. Series stores, uint8 and uint16, are built inline.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Once;

use xue::zarr::{self, ArrayLayout, ArrayReader, IndexLocation};
use xue::{Bundle, FrameRequest, TileRect};

fn repository_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn fixture_root() -> PathBuf {
    repository_root().join("tests/fixtures/generated/web")
}

/// The fixtures are generated and gitignored; build them once on a fresh
/// checkout, the way the web unit tests do.
fn ensure_fixtures() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        if fixture_root().join("tmp2m.delta.zarr/zarr.json").exists()
            && fixture_root().join("bundles.half.zarr/zarr.json").exists()
        {
            return;
        }
        let python = std::env::var("PYTHON").unwrap_or_else(|_| ".venv/bin/python".to_owned());
        let status = Command::new(&python)
            .arg("tests/prepare_web_fixture.py")
            .current_dir(repository_root())
            .status()
            .unwrap_or_else(|error| panic!("cannot run {python}: {error}"));
        assert!(status.success(), "tests/prepare_web_fixture.py failed");
    });
}

fn read(path: PathBuf) -> Vec<u8> {
    std::fs::read(&path).unwrap_or_else(|error| panic!("cannot read {path:?}: {error}"))
}

fn text(path: PathBuf) -> String {
    String::from_utf8(read(path)).expect("a metadata document is UTF-8")
}

/// One variable array of a fixture store with every shard in memory, the
/// way a caller that owns the requests would hold them.
struct Array {
    reader: ArrayReader,
    shards: Vec<Vec<u8>>,
}

impl Array {
    fn open(store: &Path, id: &str) -> Array {
        let document = zarr::parse_array_document(&text(store.join(id).join("zarr.json")))
            .expect("the fixture's array reads");
        let layout = document.layout;
        let mut reader = ArrayReader::new(layout);
        let length = zarr::shard_index_length(layout.chunks_per_shard as usize);
        let shards: Vec<Vec<u8>> = (0..layout.shard_count)
            .map(|shard| read(store.join(zarr::shard_path(&layout, id, shard))))
            .collect();
        for (shard, bytes) in shards.iter().enumerate() {
            let index = match layout.index_location {
                IndexLocation::End => &bytes[bytes.len() - length..],
                IndexLocation::Start => &bytes[..length],
            };
            reader
                .set_shard_index(shard as u32, index)
                .expect("the fixture's shard index verifies");
        }
        Array { reader, shards }
    }

    fn layout(&self) -> ArrayLayout {
        *self.reader.layout()
    }

    /// Hand the reader one inner chunk out of the shard that holds it.
    fn feed(&mut self, time_chunk: u32, tile: u32) {
        let shard = self.reader.shard_of(time_chunk, tile).unwrap();
        let payload = self
            .reader
            .chunk_range(time_chunk, tile)
            .unwrap()
            .map(|entry| {
                let start = entry.offset as usize;
                &self.shards[shard as usize][start..start + entry.length as usize]
            });
        self.reader.feed_chunk(time_chunk, tile, payload).unwrap();
    }

    /// One frame over `rects`, feeding whatever is not decoded yet.
    fn frame(&mut self, frame: u32, rects: Option<&[TileRect]>) -> Vec<u8> {
        let time_chunk = frame / self.layout().time_chunk;
        let tiles = self.reader.tiles_for(rects).unwrap();
        for tile in self.reader.undecoded_tiles(time_chunk, &tiles) {
            self.feed(time_chunk, tile);
        }
        assert!(self.reader.undecoded_tiles(time_chunk, &tiles).is_empty());
        self.reader.assemble_frame(frame, rects).unwrap()
    }
}

/// Every frame of every variable of `bundle`, read from `store`, is the
/// container's.
fn frames_match_the_container(store: &str, bundle: &str, container: &str) {
    ensure_fixtures();
    let store = fixture_root().join(store);
    let group = zarr::parse_group_metadata_for(&text(store.join("zarr.json")), bundle)
        .expect("the fixture's group reads");
    let mut reference =
        Bundle::open(&read(fixture_root().join(container))).expect("the fixture's container opens");
    for variable in &group.metadata.variables {
        let mut array = Array::open(&store, &variable.id);
        assert_eq!(
            array.layout().frame_count as usize,
            group.metadata.offsets.len()
        );
        for (frame, &frame_offset) in group.metadata.offsets.iter().enumerate() {
            let plane = array.frame(frame as u32, None);
            let expected = reference
                .decode_frame(FrameRequest {
                    variable_id: variable.numeric_id,
                    frame_offset,
                })
                .expect("the container decodes the frame");
            assert!(
                plane == expected,
                "{} frame {frame} of {store:?} differs from {container}",
                variable.id
            );
        }
    }
}

/// One cell's series out of an array's shards.
fn series(array: &Array, row: u32, column: u32) -> Result<Vec<u16>, xue::DecodeError> {
    let layout = array.layout();
    let tile = zarr::tile_of(&layout, row, column)?;
    let chunks: Vec<Option<&[u8]>> = (0..layout.time_chunks)
        .map(|time_chunk| {
            let shard = array.reader.shard_of(time_chunk, tile).unwrap();
            array
                .reader
                .chunk_range(time_chunk, tile)
                .unwrap()
                .map(|entry| {
                    let start = entry.offset as usize;
                    &array.shards[shard as usize][start..start + entry.length as usize]
                })
        })
        .collect();
    zarr::series_from_chunks(&layout, row, column, chunks)
}

/// The series of a few cells of every variable of `bundle`, read from
/// `store`, are the container's: the corners, which sit in clipped tiles,
/// and a cell inside.
fn series_match_the_container(store: &str, bundle: &str, container: &str) {
    ensure_fixtures();
    let store = fixture_root().join(store);
    let group = zarr::parse_group_metadata_for(&text(store.join("zarr.json")), bundle)
        .expect("the fixture's group reads");
    let mut reference =
        Bundle::open(&read(fixture_root().join(container))).expect("the fixture's container opens");
    for variable in &group.metadata.variables {
        let array = Array::open(&store, &variable.id);
        let layout = array.layout();
        let (bottom, right) = (layout.height - 1, layout.width - 1);
        for (row, column) in [
            (0, 0),
            (0, right),
            (bottom, 0),
            (bottom, right),
            (bottom / 2, right / 3),
        ] {
            let expected = reference
                .decode_series(variable.numeric_id, column, row)
                .expect("the container decodes the series");
            assert_eq!(expected.len(), layout.frame_count as usize);
            assert!(
                series(&array, row, column).unwrap()
                    == expected
                        .iter()
                        .map(|&code| u16::from(code))
                        .collect::<Vec<u16>>(),
                "{} series at ({row}, {column}) of {store:?} differs from {container}",
                variable.id
            );
        }
    }
}

#[test]
fn a_series_reads_as_the_container_does() {
    series_match_the_container("bundles.zarr", "tmp2m", "tmp2m.xue");
    series_match_the_container("bundles.zarr", "prate", "prate.xue");
    series_match_the_container("bundles.zarr", "wind10m", "wind10m.xue");
    series_match_the_container("bundles.half.zarr", "tmp2m", "tmp2m.half.xue");
    series_match_the_container("tmp2m.delta.zarr", "tmp2m", "tmp2m.xue");
}

#[test]
fn a_series_takes_one_chunk_per_time_chunk_of_a_cell_on_the_grid() {
    ensure_fixtures();
    let array = Array::open(&fixture_root().join("bundles.zarr"), "tmp2m");
    let layout = array.layout();
    assert!(series(&array, layout.height, 0).is_err());
    assert!(series(&array, 0, layout.width).is_err());
    let none = |count: u32| (0..count).map(|_| None);
    assert!(zarr::series_from_chunks(&layout, 0, 0, none(layout.time_chunks - 1)).is_err());
    assert!(zarr::series_from_chunks(&layout, 0, 0, none(layout.time_chunks + 1)).is_err());
    // Chunks the shard never held read as the fill value, on the axis's
    // frames only: the last time chunk's padding is not part of a series.
    let filled = zarr::series_from_chunks(&layout, 0, 0, none(layout.time_chunks)).unwrap();
    assert_eq!(filled, vec![layout.fill_value; layout.frame_count as usize]);
    let garbage = (0..layout.time_chunks).map(|_| Some(&b"not a zstandard frame"[..]));
    assert!(zarr::series_from_chunks(&layout, 0, 0, garbage).is_err());
}

#[test]
fn a_shared_store_reads_as_the_container_does() {
    frames_match_the_container("bundles.zarr", "tmp2m", "tmp2m.xue");
    // A RAW variable, and a bundle of two arrays.
    frames_match_the_container("bundles.zarr", "prate", "prate.xue");
    frames_match_the_container("bundles.zarr", "wind10m", "wind10m.xue");
}

#[test]
fn a_half_resolution_store_reads_as_its_container_does() {
    frames_match_the_container("bundles.half.zarr", "tmp2m", "tmp2m.half.xue");
}

#[test]
fn the_delta_chain_with_its_index_at_the_start_reads_as_the_container_does() {
    ensure_fixtures();
    let store = fixture_root().join("tmp2m.delta.zarr");
    let layout = Array::open(&store, "tmp2m").layout();
    assert!(layout.delta);
    assert_eq!(layout.index_location, IndexLocation::Start);
    frames_match_the_container("tmp2m.delta.zarr", "tmp2m", "tmp2m.xue");
}

#[test]
fn a_frame_over_rectangles_holds_their_tiles_and_zero_elsewhere() {
    ensure_fixtures();
    let store = fixture_root().join("bundles.zarr");
    let mut whole = Array::open(&store, "tmp2m");
    let layout = whole.layout();
    assert!(layout.tile_columns >= 3 && layout.tile_rows >= 3 && layout.time_chunks >= 2);
    // The second time chunk, so the frame is not the one a fresh reader
    // would hold by accident.
    let frame = layout.time_chunk + 1;
    let full = whole.frame(frame, None);

    // Two rectangles that overlap in one tile, and the clipped last tile.
    let rects = [
        TileRect {
            first_column: 1,
            first_row: 1,
            last_column: 2,
            last_row: 2,
        },
        TileRect {
            first_column: 2,
            first_row: 2,
            last_column: 2,
            last_row: 2,
        },
        TileRect {
            first_column: layout.tile_columns - 1,
            first_row: layout.tile_rows - 1,
            last_column: layout.tile_columns - 1,
            last_row: layout.tile_rows - 1,
        },
    ];
    let mut partial = Array::open(&store, "tmp2m");
    let tiles = partial.reader.tiles_for(Some(&rects)).unwrap();
    let columns = layout.tile_columns;
    assert_eq!(
        tiles,
        [
            columns + 1,
            columns + 2,
            2 * columns + 1,
            2 * columns + 2,
            layout.tile_count - 1
        ]
    );
    let plane = partial.frame(frame, Some(&rects));
    assert_eq!(plane.len(), full.len());
    for row in 0..layout.height {
        for column in 0..layout.width {
            let tile = zarr::tile_of(&layout, row, column).unwrap();
            let cell = (row * layout.width + column) as usize;
            let expected = if tiles.contains(&tile) { full[cell] } else { 0 };
            assert_eq!(plane[cell], expected, "cell ({row}, {column})");
        }
    }

    // No rectangle names no tile, which needs nothing fed, on any frame.
    let empty = partial.reader.assemble_frame(0, Some(&[])).unwrap();
    assert!(partial.reader.tiles_for(Some(&[])).unwrap().is_empty());
    assert!(empty.len() == full.len() && empty.iter().all(|&code| code == 0));

    // Only those tiles were fed: the whole plane, and another time chunk's
    // frame over the same tiles, are refused rather than assembled from
    // what is not there.
    assert!(partial.reader.assemble_frame(frame, None).is_err());
    assert!(partial.reader.assemble_frame(0, Some(&rects)).is_err());
    assert_eq!(partial.reader.undecoded_tiles(0, &tiles), tiles);
    // Reading the other time chunk drops this one's tiles.
    partial.frame(0, Some(&rects));
    assert_eq!(
        partial
            .reader
            .undecoded_tiles(frame / layout.time_chunk, &tiles),
        tiles
    );
    partial.reader.clear_cache();
    assert_eq!(partial.reader.undecoded_tiles(0, &tiles), tiles);
}

#[test]
fn a_chunk_the_shard_never_held_reads_as_the_fill_value() {
    ensure_fixtures();
    let mut array = Array::open(&fixture_root().join("bundles.zarr"), "tmp2m");
    let layout = array.layout();
    let rect = [TileRect {
        first_column: 0,
        first_row: 0,
        last_column: 1,
        last_row: 0,
    }];
    array.feed(0, 0);
    array.reader.feed_chunk(0, 1, None).unwrap();
    let plane = array.reader.assemble_frame(0, Some(&rect)).unwrap();
    let (rows, columns) = zarr::tile_shape(&layout, 1);
    let (origin_row, origin_column) = zarr::tile_origin(&layout, 1);
    for row in origin_row..origin_row + rows {
        for column in origin_column..origin_column + columns {
            assert_eq!(
                u16::from(plane[(row * layout.width + column) as usize]),
                layout.fill_value
            );
        }
    }
}

#[test]
fn a_reader_refuses_what_is_outside_the_array_or_not_a_chunk() {
    ensure_fixtures();
    let mut array = Array::open(&fixture_root().join("bundles.zarr"), "tmp2m");
    let layout = array.layout();
    let outside = [TileRect {
        first_column: 0,
        first_row: 0,
        last_column: layout.tile_columns,
        last_row: 0,
    }];
    assert!(array.reader.tiles_for(Some(&outside)).is_err());
    assert!(array
        .reader
        .feed_chunk(layout.time_chunks, 0, None)
        .is_err());
    assert!(array.reader.feed_chunk(0, layout.tile_count, None).is_err());

    // A payload that is not the chunk is refused, and leaves what is held.
    array.frame(0, None);
    let tiles = array.reader.tiles_for(None).unwrap();
    assert!(array
        .reader
        .feed_chunk(1, 0, Some(b"not a zstandard frame"))
        .is_err());
    assert!(array.reader.undecoded_tiles(0, &tiles).is_empty());
    assert!(array.reader.assemble_frame(0, None).is_ok());
    assert!(array
        .reader
        .assemble_frame(layout.frame_count, None)
        .is_err());
}

// -- series stores built inline ------------------------------------------------

/// A series store's geometry (`docs/zarr-profile.md`, "Series store"): the
/// whole axis in one inner chunk of a 2 × 4 block, a 3 × 5 grid so the last
/// block row and column are padding.
const SERIES_FRAMES: usize = 5;
const SERIES_HEIGHT: usize = 3;
const SERIES_WIDTH: usize = 5;
const BLOCK_HEIGHT: usize = 2;
const BLOCK_WIDTH: usize = 4;
const BLOCK_ROWS: usize = SERIES_HEIGHT.div_ceil(BLOCK_HEIGHT);
const BLOCK_COLUMNS: usize = SERIES_WIDTH.div_ceil(BLOCK_WIDTH);

/// One width of series array: its `data_type`, its codebook and how a code
/// is written.
#[derive(Clone, Copy)]
struct SeriesWidth {
    data_type: &'static str,
    nodata: u16,
    maximum: u16,
    scale: f64,
    offset: f64,
}

const UINT16: SeriesWidth = SeriesWidth {
    data_type: "uint16",
    nodata: 65_535,
    maximum: 1500,
    scale: 0.1,
    offset: -90.0,
};
const UINT8: SeriesWidth = SeriesWidth {
    data_type: "uint8",
    nodata: 255,
    maximum: 220,
    scale: 0.5,
    offset: -60.0,
};

/// The code at `(frame, row, column)`. Cell (0, 0) walks through the
/// no-data code into 0 and back down, so the stored residuals wrap both
/// ways; the rest are a pattern under the maximum code.
fn series_code(width: SeriesWidth, frame: usize, row: usize, column: usize) -> u16 {
    if (row, column) == (0, 0) {
        let wide = [width.nodata, 0, width.maximum, 2, width.nodata];
        return wide[frame];
    }
    ((frame * 97 + row * 7 + column * 13) % (usize::from(width.maximum) + 1)) as u16
}

fn series_document(
    width: SeriesWidth,
    delta: bool,
    edit: impl FnOnce(&mut serde_json::Value),
) -> String {
    use serde_json::json;
    let bytes = if width.data_type == "uint8" {
        json!({"name": "bytes"})
    } else {
        json!({"name": "bytes", "configuration": {"endian": "little"}})
    };
    let mut inner = Vec::new();
    if delta {
        inner.push(json!({"name": "xue.delta", "configuration": {"axis": 0}}));
    }
    inner.push(bytes);
    inner.push(json!({"name": "zstd", "configuration": {"level": 15, "checksum": true}}));
    let quantization = json!({"type": "linear", "offset": width.offset, "scale": width.scale,
        "minimumCode": 0, "maximumCode": width.maximum, "nodataCode": width.nodata});
    let mut document = json!({
        "zarr_format": 3,
        "node_type": "array",
        "shape": [SERIES_FRAMES, SERIES_HEIGHT, SERIES_WIDTH],
        "data_type": width.data_type,
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [
            SERIES_FRAMES, BLOCK_ROWS * BLOCK_HEIGHT, BLOCK_COLUMNS * BLOCK_WIDTH]}},
        "chunk_key_encoding": {"name": "default"},
        "fill_value": width.nodata,
        "codecs": [{"name": "sharding_indexed", "configuration": {
            "chunk_shape": [SERIES_FRAMES, BLOCK_HEIGHT, BLOCK_WIDTH],
            "codecs": inner,
            "index_codecs": [{"name": "bytes", "configuration": {"endian": "little"}}, {"name": "crc32c"}],
            "index_location": "end"}}],
        "attributes": {
            "xue": {"variable": {"numericId": 1, "id": "tmp2m", "quantization": quantization.clone()},
                    "predictor": if delta { "previous" } else { "raw" }},
            "scale_factor": width.scale, "add_offset": width.offset, "_FillValue": width.nodata
        },
        "dimension_names": ["time", "latitude", "longitude"]
    });
    edit(&mut document);
    serde_json::to_string(&document).unwrap()
}

/// The shard of a series array as a writer lays it out: each block padded
/// with the no-data code, delta'd along the axis modulo the type, written
/// little-endian and compressed, the blocks in row-major order and the index
/// at the end. Block `skipped`, if any, is one the shard never held.
fn series_shard(width: SeriesWidth, delta: bool, skipped: Option<usize>) -> Vec<u8> {
    use ruzstd::encoding::{compress_to_vec, CompressionLevel};
    let mut payloads = Vec::new();
    let mut entries = Vec::new();
    for block in 0..BLOCK_ROWS * BLOCK_COLUMNS {
        if Some(block) == skipped {
            entries.push(None);
            continue;
        }
        let (origin_row, origin_column) = (
            (block / BLOCK_COLUMNS) * BLOCK_HEIGHT,
            (block % BLOCK_COLUMNS) * BLOCK_WIDTH,
        );
        let mut codes = [width.nodata; SERIES_FRAMES * BLOCK_HEIGHT * BLOCK_WIDTH];
        for frame in 0..SERIES_FRAMES {
            for row in 0..BLOCK_HEIGHT {
                for column in 0..BLOCK_WIDTH {
                    let (r, c) = (origin_row + row, origin_column + column);
                    if r < SERIES_HEIGHT && c < SERIES_WIDTH {
                        codes[(frame * BLOCK_HEIGHT + row) * BLOCK_WIDTH + column] =
                            series_code(width, frame, r, c);
                    }
                }
            }
        }
        let stride = BLOCK_HEIGHT * BLOCK_WIDTH;
        if delta {
            let modulus = u32::from(width.nodata) + 1;
            for index in (stride..codes.len()).rev() {
                let residual = (u32::from(codes[index]) + modulus
                    - u32::from(codes[index - stride]))
                    % modulus;
                codes[index] = residual as u16;
            }
        }
        let bytes: Vec<u8> = if width.data_type == "uint8" {
            codes.iter().map(|&code| code as u8).collect()
        } else {
            codes.iter().flat_map(|code| code.to_le_bytes()).collect()
        };
        let payload = compress_to_vec(&bytes[..], CompressionLevel::Fastest);
        entries.push(Some((payloads.len() as u64, payload.len() as u64)));
        payloads.extend(payload);
    }
    let mut index = Vec::new();
    for entry in &entries {
        let (offset, length) = entry.unwrap_or((u64::MAX, u64::MAX));
        index.extend(offset.to_le_bytes());
        index.extend(length.to_le_bytes());
    }
    let checksum = zarr::crc32c(&index);
    index.extend(checksum.to_le_bytes());
    payloads.extend(index);
    payloads
}

/// Every cell's series out of an inline series store, against the codes it
/// was written from.
fn series_store_reads_back(width: SeriesWidth, delta: bool) {
    let document = zarr::parse_array_document(&series_document(width, delta, |_| {}))
        .expect("the series array reads");
    let layout = document.layout;
    assert_eq!(layout.data_type.name(), width.data_type);
    assert_eq!(layout.fill_value, width.nodata);
    assert_eq!(
        (layout.time_chunk, layout.time_chunks, layout.tile_count),
        (SERIES_FRAMES as u32, 1, 4)
    );
    let skipped = BLOCK_ROWS * BLOCK_COLUMNS - 1;
    let shard = series_shard(width, delta, Some(skipped));
    let length = zarr::shard_index_length(layout.chunks_per_shard as usize);
    let mut reader = ArrayReader::new(layout);
    reader
        .set_shard_index(0, &shard[shard.len() - length..])
        .unwrap();
    for row in 0..SERIES_HEIGHT as u32 {
        for column in 0..SERIES_WIDTH as u32 {
            let tile = zarr::tile_of(&layout, row, column).unwrap();
            let payload = reader
                .chunk_range(0, tile)
                .unwrap()
                .map(|entry| &shard[entry.offset as usize..(entry.offset + entry.length) as usize]);
            let series = zarr::series_from_chunks(&layout, row, column, [payload]).unwrap();
            let expected: Vec<u16> = if tile as usize == skipped {
                vec![width.nodata; SERIES_FRAMES]
            } else {
                (0..SERIES_FRAMES)
                    .map(|frame| series_code(width, frame, row as usize, column as usize))
                    .collect()
            };
            assert_eq!(
                series, expected,
                "{} cell ({row}, {column})",
                width.data_type
            );
        }
    }
}

#[test]
fn a_uint16_series_store_reads_every_cell() {
    series_store_reads_back(UINT16, true);
    series_store_reads_back(UINT16, false);
}

#[test]
fn a_uint8_series_store_still_reads_every_cell() {
    series_store_reads_back(UINT8, true);
    series_store_reads_back(UINT8, false);
}

#[test]
fn a_uint16_series_dequantizes_past_a_byte() {
    let layout = zarr::parse_array_metadata(&series_document(UINT16, true, |_| {})).unwrap();
    let shard = series_shard(UINT16, true, None);
    let length = zarr::shard_index_length(layout.chunks_per_shard as usize);
    let index = zarr::parse_shard_index(
        &shard[shard.len() - length..],
        layout.chunks_per_shard as usize,
    )
    .unwrap();
    let entry = index[0].unwrap();
    let payload = &shard[entry.offset as usize..(entry.offset + entry.length) as usize];
    let series = zarr::series_from_chunks(&layout, 0, 0, [Some(payload)]).unwrap();
    assert_eq!(series, vec![65_535, 0, 1500, 2, 65_535]);
    let quantization = zarr::Quantization::Linear {
        offset: UINT16.offset,
        scale: UINT16.scale,
        minimum_code: 0.0,
        maximum_code: 1500.0,
        nodata_code: 65_535.0,
    };
    zarr::check_codebook(&layout, &quantization).unwrap();
    let values: Vec<Option<f64>> = series
        .iter()
        .map(|&code| zarr::decode_value(&quantization, code))
        .collect();
    assert_eq!(values[0], None);
    assert!((values[1].unwrap() + 90.0).abs() < 1e-9);
    assert!((values[2].unwrap() - 60.0).abs() < 1e-9);
    assert_eq!(values[4], None);
    // The same chunk decoded on its own, cell by cell.
    let codes = zarr::decode_inner_chunk(&layout, payload).unwrap();
    let cell = zarr::tile_cell(&layout, 1, 3).unwrap();
    for frame in 0..SERIES_FRAMES as u32 {
        assert_eq!(
            cell.code(&layout, &codes, frame).unwrap(),
            series_code(UINT16, frame as usize, 1, 3)
        );
    }
}

#[test]
fn a_uint16_array_is_not_read_as_map_frames() {
    let layout = zarr::parse_array_metadata(&series_document(UINT16, true, |_| {})).unwrap();
    let shard = series_shard(UINT16, true, None);
    let length = zarr::shard_index_length(layout.chunks_per_shard as usize);
    let mut reader = ArrayReader::new(layout);
    reader
        .set_shard_index(0, &shard[shard.len() - length..])
        .unwrap();
    let entry = reader.chunk_range(0, 0).unwrap().unwrap();
    let payload = &shard[entry.offset as usize..(entry.offset + entry.length) as usize];
    let error = reader.feed_chunk(0, 0, Some(payload)).unwrap_err();
    assert!(error.0.contains("series"), "{}", error.0);
    assert!(reader.feed_chunk(0, 0, None).is_err());
    assert!(zarr::decode_frame_chunk(&layout, payload).is_err());
    let mut plane = vec![0u8; SERIES_HEIGHT * SERIES_WIDTH];
    assert!(zarr::place_tile(&mut plane, &layout, 0, None, 0).is_err());
}

#[test]
fn malformed_uint16_arrays_are_refused() {
    use serde_json::{json, Value};
    let edits: [fn(&mut Value); 9] = [
        // The fill value is not the codebook's no-data code.
        |d| d["fill_value"] = json!(255),
        // A fill value past the type, or a code key past 65535.
        |d| d["fill_value"] = json!(65_536),
        |d| d["attributes"]["xue"]["variable"]["quantization"]["nodataCode"] = json!(70_000),
        |d| d["attributes"]["xue"]["variable"]["quantization"]["maximumCode"] = json!(65_536),
        // Big-endian, or no endian at all on a 16-bit array.
        |d| d["codecs"][0]["configuration"]["codecs"][1]["configuration"]["endian"] = json!("big"),
        |d| {
            d["codecs"][0]["configuration"]["codecs"][1]
                .as_object_mut()
                .unwrap()
                .remove("configuration");
        },
        |d| d["codecs"][0]["configuration"]["codecs"][1]["configuration"] = json!({}),
        // A 16-bit array must say what its codes mean.
        |d| {
            d["attributes"]["xue"]
                .as_object_mut()
                .unwrap()
                .remove("variable");
        },
        |d| d["data_type"] = json!("uint32"),
    ];
    for edit in edits {
        let text = series_document(UINT16, true, edit);
        assert!(
            zarr::parse_array_document(&text).is_err(),
            "{text} was accepted"
        );
    }
    // A uint8 array's codebook must fit a byte, and its bytes codec may not
    // say big-endian either.
    let wide = series_document(UINT8, true, |d| {
        d["attributes"]["xue"]["variable"]["quantization"]["maximumCode"] = json!(300);
    });
    assert!(zarr::parse_array_document(&wide).is_err());
    let big = series_document(UINT8, true, |d| {
        d["codecs"][0]["configuration"]["codecs"][1]["configuration"] = json!({"endian": "big"});
    });
    assert!(zarr::parse_array_document(&big).is_err());
    // A uint8 array saying little-endian, or carrying no codebook, reads.
    let little = series_document(UINT8, true, |d| {
        d["codecs"][0]["configuration"]["codecs"][1]["configuration"] = json!({"endian": "little"});
    });
    assert!(zarr::parse_array_document(&little).is_ok());
    let bare = series_document(UINT8, false, |d| d["attributes"] = json!({}));
    assert!(zarr::parse_array_document(&bare).is_ok());
}

#[test]
fn a_codebook_held_elsewhere_is_checked_against_the_array() {
    let wide = zarr::parse_array_metadata(&series_document(UINT16, true, |_| {})).unwrap();
    let narrow = zarr::parse_array_metadata(&series_document(UINT8, true, |_| {})).unwrap();
    let codebook = |maximum: f64, nodata: f64| zarr::Quantization::Linear {
        offset: 0.0,
        scale: 1.0,
        minimum_code: 0.0,
        maximum_code: maximum,
        nodata_code: nodata,
    };
    assert!(zarr::check_codebook(&wide, &codebook(1500.0, 65_535.0)).is_ok());
    // The map store's uint8 codebook does not read a widened array.
    assert!(zarr::check_codebook(&wide, &codebook(220.0, 255.0)).is_err());
    assert!(zarr::check_codebook(&narrow, &codebook(220.0, 255.0)).is_ok());
    assert!(zarr::check_codebook(&narrow, &codebook(1500.0, 255.0)).is_err());
}
