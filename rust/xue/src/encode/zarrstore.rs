//! Xue bundles as Zarr v3 stores, written straight from their codes.
//!
//! Two layouts, both normative in `docs/zarr-profile.md`, and both mirroring
//! `xuebuild/zarrstore.py`, the reference, byte for byte. A **shared store**
//! (profile 2, `bundles[.<tier>].zarr`) holds every bundle of one resolution
//! tier: [`write_bundle_arrays`] writes one bundle's arrays and the
//! coordinates its dimension names name into it, [`write_part`] the partial
//! group document over the bundles one build wrote. The store's `zarr.json`
//! itself is never written here: the reference's `finalize_store` merges the
//! parts into it, so the group document has one implementation. A
//! **one-bundle store** (profile 1, [`write_store`]) is what a series store
//! is.
//!
//! Documents are serialized the way Python's `json.dumps(..., indent=2,
//! ensure_ascii=False)` does, plus a trailing newline; inner chunks are
//! padded and compressed by the same one-shot zstd call, with the same shard
//! index and CRC-32C. A bundle's arrays are a function of its metadata, its
//! codes, its tile, each variable's predictor and its dimension names, so
//! nothing here reads a container. Every chunk is decompressed again right
//! after it is compressed and compared with what went in, and every document
//! written is parsed back by the decoder's own store validators
//! (`crate::zarr`), the store's counterpart of the container's full
//! read-back.

use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use rayon::prelude::*;
use serde_json::{json, Map, Value};

use crate::encode::binformat::crc32_plane;
use crate::encode::errors::{EncodeError, Result};
use crate::encode::pyjson::dumps_indented;
use crate::encode::reproject::cf_attributes;
use crate::format::TileGeometry;
use crate::zarr;

/// Frames per time chunk of a map store: the bundle's own group length, on a
/// regular grid.
pub const TIME_CHUNK: usize = 6;
/// The spatial block of a series store, `(width, height)`.
pub const SERIES_BLOCK: (usize, usize) = (8, 8);
/// The most codes one shard of a series array holds; a larger array is cut
/// into bands of rows (`series_band_rows`), since a CDN caches no object
/// over 512 MB.
pub const SERIES_SHARD_CODES: usize = 250_000_000;
/// The inner chunks' zstd level, which the array documents declare.
pub const ZSTD_LEVEL: i32 = 15;
const PROFILE_VERSION: u64 = 1;
/// One `(offset, nbytes)` pair of a shard index.
const INDEX_ENTRY_BYTES: usize = 16;
/// The `xue_profile` of a shared store (`bundles[.<tier>].zarr`).
pub const SHARED_PROFILE_VERSION: u64 = 2;
/// The reserved stem of a shared store; no bundle may be named it.
pub const SHARED_STORE_STEM: &str = "bundles";
/// File name prefix of a partial group document inside a shared store
/// (`zarr.part.<first bundle id>.json`).
pub const PART_PREFIX: &str = "zarr.part.";
const DELTA_CODEC: &str = "xue.delta";
/// The primary dimension names, which are also the store's primary
/// coordinate arrays.
pub const DIMENSIONS: [&str; 3] = ["time", "latitude", "longitude"];
/// A projected store's primary dimensions.
const PROJECTED_DIMENSIONS: [&str; 3] = ["time", "y", "x"];
/// The scalar array a projected bundle's variables name as their `grid_mapping`.
const CRS_ARRAY: &str = "crs";
/// The coordinates a group document lists first, in this order.
const PRIMARY_COORDINATES: [&str; 6] = ["time", "latitude", "longitude", "y", "x", CRS_ARRAY];

/// One variable's codes: its planes in axis order, each `width * height`.
pub struct StoreVariable<'a> {
    pub id: String,
    /// Stored as residuals against the previous frame in the container
    /// (`previous`), or not (`raw`).
    pub previous: bool,
    pub planes: Vec<&'a [u8]>,
}

/// A bundle's codes as the writer reads them.
pub struct StoreCodes<'a> {
    /// The bundle's metadata document, exactly as a container embeds it.
    pub metadata: &'a Value,
    /// In the metadata's variable order, which is the store's array order.
    pub variables: Vec<StoreVariable<'a>>,
    /// `(width, height)` of the tile the bundle is cut with.
    pub tile: (usize, usize),
}

/// A code array's `data_type`: `uint16` exactly when the codebook's nodata
/// code does not fit a byte, which only a series codebook's does
/// (`docs/zarr-profile.md`, "Series store"); `uint8` otherwise. The
/// reference's `code_data_type`.
pub fn code_data_type(quantization: &Value) -> &'static str {
    if quantization["nodataCode"]
        .as_u64()
        .is_some_and(|code| code > 0xFF)
    {
        "uint16"
    } else {
        "uint8"
    }
}

/// A series store's metadata: the bundle's, with each variable named in
/// `quantizations` holding that block as its `quantization`, the codes the
/// store holds for it. The key keeps its place, so everything else, key
/// order included, is the bundle's, and a series store with no widened
/// variable carries the bundle's metadata exactly. The reference's
/// `series_metadata`.
pub fn series_metadata(metadata: &Value, quantizations: &[(&str, Map<String, Value>)]) -> Value {
    let mut copied = metadata.clone();
    if let Some(variables) = copied.get_mut("variables").and_then(Value::as_array_mut) {
        for variable in variables {
            let id = variable["id"].as_str().unwrap_or_default().to_owned();
            if let Some((_, block)) = quantizations.iter().find(|(name, _)| *name == id) {
                if let Some(object) = variable.as_object_mut() {
                    object.insert("quantization".into(), Value::Object(block.clone()));
                }
            }
        }
    }
    copied
}

/// A widened variable's sixteen-bit codes, which a series store reads a band
/// of rows at a time rather than holding the whole axis: planes in memory
/// ([`WidePlanes`]), or a build's spool on disk.
pub trait WideCodes: Sync {
    /// The planes on the axis.
    fn frame_count(&self) -> usize;
    /// The codes one plane holds, `width * height` on its grid.
    fn plane_length(&self, frame: usize) -> usize;
    /// `out.len()` codes of plane `frame` from cell `start` on, row-major.
    fn read_cells(&self, frame: usize, start: usize, out: &mut [u16]) -> Result<()>;
}

/// Sixteen-bit planes held in memory, in axis order.
pub struct WidePlanes<'a>(pub Vec<&'a [u16]>);

impl WideCodes for WidePlanes<'_> {
    fn frame_count(&self) -> usize {
        self.0.len()
    }

    fn plane_length(&self, frame: usize) -> usize {
        self.0[frame].len()
    }

    fn read_cells(&self, frame: usize, start: usize, out: &mut [u16]) -> Result<()> {
        let plane = self.0[frame];
        let cells = plane
            .get(start..start + out.len())
            .ok_or_else(|| EncodeError::bundle("a band of rows runs past its plane"))?;
        out.copy_from_slice(cells);
        Ok(())
    }
}

/// One widened variable of a series store: its codes, by the id its
/// [`StoreVariable`] (whose byte planes are then empty) names.
pub struct WideVariable<'a> {
    pub id: String,
    pub codes: &'a dyn WideCodes,
}

/// What one store write produced: the manifest descriptor's three values
/// plus the report fields `ExportReport.to_dict` carries.
#[derive(Debug, Clone)]
pub struct StoreReport {
    pub path: PathBuf,
    pub byte_length: u64,
    pub crc32: String,
    pub delta: bool,
    pub arrays: Vec<(String, u64)>,
    pub chunk_count: u64,
}

impl StoreReport {
    /// The report block, keyed as the reference's `ExportReport.to_dict`.
    pub fn to_value(&self) -> Value {
        let mut arrays = Map::new();
        for (name, written) in &self.arrays {
            arrays.insert(name.clone(), json!(written));
        }
        json!({
            "path": self.path.display().to_string(),
            "byteLength": self.byte_length,
            "crc32": self.crc32,
            "delta": self.delta,
            "indexLocation": "end",
            "arrays": Value::Object(arrays),
            "chunkCount": self.chunk_count,
            "comparableChunks": 0,
            "identicalChunks": 0,
        })
    }
}

/// How one array is cut (`ArrayGeometry` in the reference): inner chunk
/// `[time_chunk, tile_height, tile_width]`, each shard the whole axis rounded
/// up to whole time chunks over `shard_tile_rows` rows of whole tiles: the
/// whole grid, but for a series array cut into bands.
#[derive(Debug, Clone, Copy)]
struct Geometry {
    frame_count: usize,
    height: usize,
    width: usize,
    time_chunk: usize,
    tile_height: usize,
    tile_width: usize,
    shard_tile_rows: usize,
}

impl Geometry {
    /// The grid's tiling, the container's arithmetic over the same cells.
    fn tiles(&self) -> TileGeometry {
        TileGeometry {
            width: self.width as u32,
            height: self.height as u32,
            tile_width: self.tile_width as u32,
            tile_height: self.tile_height as u32,
        }
    }
    fn tile_rows(&self) -> usize {
        self.tiles().rows() as usize
    }
    fn tile_columns(&self) -> usize {
        self.tiles().columns() as usize
    }
    fn time_chunks(&self) -> usize {
        self.frame_count.div_ceil(self.time_chunk)
    }
    fn shard_frames(&self) -> usize {
        self.time_chunks() * self.time_chunk
    }
    fn chunks_per_shard(&self) -> usize {
        self.time_chunks() * self.shard_tile_rows * self.tile_columns()
    }
    fn shard_bands(&self) -> usize {
        self.tile_rows().div_ceil(self.shard_tile_rows)
    }
    fn inner_length(&self) -> usize {
        self.time_chunk * self.tile_height * self.tile_width
    }
    fn tile_origin(&self, tile: usize) -> (usize, usize) {
        let (row, column) = self.tiles().origin(tile as u32);
        (row as usize, column as usize)
    }
    fn tile_shape(&self, tile: usize) -> (usize, usize) {
        let (height, width) = self.tiles().shape(tile as u32);
        (height as usize, width as usize)
    }
}

pub(super) fn write_file(path: &Path, data: &[u8]) -> Result<u64> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| io_error(parent, &error))?;
    }
    fs::write(path, data).map_err(|error| io_error(path, &error))?;
    Ok(data.len() as u64)
}

fn io_error(path: &Path, error: &std::io::Error) -> EncodeError {
    EncodeError::conversion(format!("cannot write {}: {error}", path.display()))
}

// -- documents -----------------------------------------------------------------

/// One variable array's document. `bundle` is set in a shared store only,
/// where it leads the `xue` block so an array opened alone knows which
/// bundle's metadata describes it. On a `projected` grid the array names the
/// `crs` array, last among its attributes.
fn array_metadata(
    geometry: &Geometry,
    variable: &Value,
    predictor: &str,
    delta: bool,
    bundle: Option<&str>,
    dimensions: &[String; 3],
    projected: bool,
) -> Value {
    let quantization = &variable["quantization"];
    let mut xue = Map::new();
    if let Some(bundle) = bundle {
        xue.insert("bundle".into(), json!(bundle));
    }
    xue.insert("variable".into(), variable.clone());
    xue.insert("predictor".into(), json!(predictor));
    let mut attributes = Map::new();
    attributes.insert("xue".into(), Value::Object(xue));
    if quantization.get("type").and_then(Value::as_str) == Some("linear") {
        attributes.insert("scale_factor".into(), quantization["scale"].clone());
        attributes.insert("add_offset".into(), quantization["offset"].clone());
    }
    attributes.insert("_FillValue".into(), quantization["nodataCode"].clone());
    if projected {
        attributes.insert("grid_mapping".into(), json!(CRS_ARRAY));
    }
    let data_type = code_data_type(quantization);
    let mut inner = Vec::new();
    if delta {
        inner.push(json!({"name": DELTA_CODEC, "configuration": {"axis": 0}}));
    }
    // A byte has no order, so a uint8 array keeps the bare `bytes` every
    // store has been written with; a uint16 one spells its order out.
    if data_type == "uint8" {
        inner.push(json!({"name": "bytes"}));
    } else {
        inner.push(json!({"name": "bytes", "configuration": {"endian": "little"}}));
    }
    inner.push(json!({"name": "zstd", "configuration": {"level": ZSTD_LEVEL, "checksum": true}}));
    json!({
        "zarr_format": 3,
        "node_type": "array",
        "shape": [geometry.frame_count, geometry.height, geometry.width],
        "data_type": data_type,
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [
            geometry.shard_frames(),
            geometry.shard_tile_rows * geometry.tile_height,
            geometry.tile_columns() * geometry.tile_width,
        ]}},
        "chunk_key_encoding": {"name": "default"},
        "fill_value": quantization["nodataCode"].clone(),
        "codecs": [{
            "name": "sharding_indexed",
            "configuration": {
                "chunk_shape": [geometry.time_chunk, geometry.tile_height, geometry.tile_width],
                "codecs": inner,
                "index_codecs": [
                    {"name": "bytes", "configuration": {"endian": "little"}},
                    {"name": "crc32c"},
                ],
                "index_location": "end",
            },
        }],
        "attributes": Value::Object(attributes),
        "dimension_names": dimensions,
    })
}

pub(super) fn coordinate_metadata(
    length: usize,
    data_type: &str,
    fill_value: Value,
    attributes: Value,
    name: &str,
) -> Value {
    json!({
        "zarr_format": 3,
        "node_type": "array",
        "shape": [length],
        "data_type": data_type,
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [length]}},
        "chunk_key_encoding": {"name": "default"},
        "fill_value": fill_value,
        "codecs": [{"name": "bytes", "configuration": {"endian": "little"}}],
        "attributes": attributes,
        "dimension_names": [name],
    })
}

/// The `crs` array's document (`docs/zarr-profile.md`, "Coordinates"): a scalar
/// with no chunk, there for the grid mapping in its attributes.
fn crs_metadata(attributes: Value) -> Value {
    json!({
        "zarr_format": 3,
        "node_type": "array",
        "shape": [],
        "data_type": "int32",
        "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": []}},
        "chunk_key_encoding": {"name": "default"},
        "fill_value": 0,
        "codecs": [{"name": "bytes", "configuration": {"endian": "little"}}],
        "attributes": attributes,
        "dimension_names": [],
    })
}

fn number(value: &Value, what: &str) -> Result<f64> {
    value
        .as_f64()
        .ok_or_else(|| EncodeError::conversion(format!("metadata grid {what} is not a number")))
}

/// Write by rename: in a shared store several bundles write the same
/// coordinate array concurrently, always the same bytes, and a rename never
/// leaves a reader (or the last writer) a torn file.
pub(super) fn write_file_atomic(path: &Path, data: &[u8]) -> Result<u64> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let parent = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(parent).map_err(|error| io_error(parent, &error))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let temporary = parent.join(format!(
        ".{name}.{}.{}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    if let Err(error) = fs::write(&temporary, data) {
        let _ = fs::remove_file(&temporary);
        return Err(io_error(&temporary, &error));
    }
    if let Err(error) = fs::rename(&temporary, path) {
        let _ = fs::remove_file(&temporary);
        return Err(io_error(path, &error));
    }
    Ok(data.len() as u64)
}

/// The three one-dimensional coordinate arrays, each one chunk: for xarray
/// and its kind, never read by the viewer. `names` are the bundle's
/// dimension names (`time` or `time_<bundle>`, and so on): a coordinate array
/// is named by the dimension it labels, and its encoding does not depend on
/// the name. A projected grid's two are in metres and the `crs` array follows
/// them; a Gaussian grid's latitudes are its true rows, not the regular fields'
/// even ones. `atomic` writes by rename, for a shared store.
pub(super) fn write_coordinates(
    metadata: &Value,
    (height, width): (usize, usize),
    store: &Path,
    names: &[String; 3],
    atomic: bool,
    documents: &mut Vec<(String, Value)>,
) -> Result<Vec<(String, u64)>> {
    let text = serde_json::to_string(metadata).expect("serializable metadata");
    let parsed = zarr::parse_bundle_metadata(&text)
        .map_err(|error| EncodeError::bundle(format!("store metadata is invalid: {}", error.0)))?;
    let grid = &metadata["grid"];
    let run_time = metadata["runTime"].as_str().unwrap_or_default();
    let unit_seconds = i64::from(parsed.unit_seconds);
    let mut time = Vec::with_capacity(parsed.offsets.len() * 4);
    for &offset in &parsed.offsets {
        let seconds = i32::try_from(i64::from(offset) * unit_seconds).map_err(|_| {
            EncodeError::conversion("a frame offset overflows the int32 time coordinate")
        })?;
        time.extend_from_slice(&seconds.to_le_bytes());
    }
    let axis = |first: f64, step: f64, count: usize| -> Vec<u8> {
        let mut bytes = Vec::with_capacity(count * 8);
        for index in 0..count {
            // Two roundings, as NumPy's `first + arange(n) * step` makes them.
            let value = first + (index as f64) * step;
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes
    };
    let layout = zarr::Grid::from_metadata(metadata)
        .map_err(|error| EncodeError::bundle(format!("store metadata is invalid: {}", error.0)))?;
    let mut crs = None;
    let (rows, row_attributes, columns, column_attributes) = match layout {
        zarr::Grid::Lambert(grid) => {
            crs = Some(grid.projection);
            (
                axis(grid.y0, grid.dy, height),
                json!({"units": "m", "standard_name": "projection_y_coordinate"}),
                axis(grid.x0, grid.dx, width),
                json!({"units": "m", "standard_name": "projection_x_coordinate"}),
            )
        }
        zarr::Grid::Regular(regular) => {
            let rows = match regular.gaussian {
                Some(gaussian) => {
                    let mut bytes = Vec::with_capacity(height * 8);
                    for row in 0..height {
                        let latitude = gaussian.latitude(row as u32).ok_or_else(|| {
                            EncodeError::bundle("a row runs past the Gaussian grid")
                        })?;
                        bytes.extend_from_slice(&latitude.to_le_bytes());
                    }
                    bytes
                }
                None => axis(
                    number(&grid["firstLatitude"], "firstLatitude")?,
                    number(&grid["latitudeStep"], "latitudeStep")?,
                    height,
                ),
            };
            (
                rows,
                json!({"units": "degrees_north", "standard_name": "latitude"}),
                axis(
                    number(&grid["firstLongitude"], "firstLongitude")?,
                    number(&grid["longitudeStep"], "longitudeStep")?,
                    width,
                ),
                json!({"units": "degrees_east", "standard_name": "longitude"}),
            )
        }
    };
    let coordinates = [
        (
            names[0].as_str(),
            time,
            parsed.offsets.len(),
            "int32",
            json!(0),
            json!({
                "units": format!("seconds since {run_time}"),
                "calendar": "proleptic_gregorian",
                "standard_name": "time",
            }),
        ),
        (
            names[1].as_str(),
            rows,
            height,
            "float64",
            json!("NaN"),
            row_attributes,
        ),
        (
            names[2].as_str(),
            columns,
            width,
            "float64",
            json!("NaN"),
            column_attributes,
        ),
    ];
    let write = if atomic {
        write_file_atomic
    } else {
        write_file
    };
    let mut sizes = Vec::new();
    for (name, values, length, data_type, fill_value, attributes) in coordinates {
        let document = coordinate_metadata(length, data_type, fill_value, attributes, name);
        let directory = store.join(name);
        let written = write(
            &directory.join("zarr.json"),
            &dumps_indented(&document).into_bytes(),
        )? + write(&directory.join("c").join("0"), &values)?;
        documents.push((name.to_owned(), document));
        sizes.push((name.to_owned(), written));
    }
    if let Some(projection) = crs {
        let document = crs_metadata(cf_attributes(&projection));
        let written = write(
            &store.join(CRS_ARRAY).join("zarr.json"),
            &dumps_indented(&document).into_bytes(),
        )?;
        documents.push((CRS_ARRAY.to_owned(), document));
        sizes.push((CRS_ARRAY.to_owned(), written));
    }
    Ok(sizes)
}

// -- chunks --------------------------------------------------------------------

/// One inner chunk at its full shape: the clipped tile's codes for the frames
/// the time chunk holds, `fill` beyond the grid and beyond the axis, then the
/// `xue.delta` encode over the padded block when asked (`_pad_block` and
/// `_delta_encode` in the reference).
fn inner_chunk(
    planes: &[&[u8]],
    geometry: &Geometry,
    time_chunk: usize,
    tile: usize,
    fill: u8,
    delta: bool,
) -> Vec<u8> {
    let mut block = vec![fill; geometry.inner_length()];
    let (row, column) = geometry.tile_origin(tile);
    let (height, width) = geometry.tile_shape(tile);
    let first = time_chunk * geometry.time_chunk;
    let last = (first + geometry.time_chunk).min(geometry.frame_count);
    let frame_cells = geometry.tile_height * geometry.tile_width;
    for (slot, frame) in (first..last).enumerate() {
        let plane = planes[frame];
        for line in 0..height {
            let source = (row + line) * geometry.width + column;
            let target = slot * frame_cells + line * geometry.tile_width;
            block[target..target + width].copy_from_slice(&plane[source..source + width]);
        }
    }
    if delta {
        for index in (frame_cells..block.len()).rev() {
            block[index] = block[index].wrapping_sub(block[index - frame_cells]);
        }
    }
    block
}

/// One block row of a series geometry over every frame of the axis:
/// `[frames, rows, width]`, the rows the block row covers and nothing more.
fn wide_band(codes: &dyn WideCodes, geometry: &Geometry, tile_row: usize) -> Result<Vec<u16>> {
    let first = tile_row * geometry.tile_height;
    let rows = geometry.tile_height.min(geometry.height - first);
    let cells = rows * geometry.width;
    let mut band = vec![0u16; geometry.frame_count * cells];
    for (frame, out) in band.chunks_exact_mut(cells).enumerate() {
        codes.read_cells(frame, first * geometry.width, out)?;
    }
    Ok(band)
}

/// [`inner_chunk`] on sixteen-bit codes, from a block row's band
/// ([`wide_band`]): the clipped tile's codes, `fill` beyond the grid, then
/// the `xue.delta` encode over the padded block modulo 65536.
fn wide_inner_chunk(
    band: &[u16],
    geometry: &Geometry,
    tile_row: usize,
    tile: usize,
    fill: u16,
    delta: bool,
) -> Vec<u16> {
    let mut block = vec![fill; geometry.inner_length()];
    let (row, column) = geometry.tile_origin(tile);
    debug_assert_eq!(row, tile_row * geometry.tile_height);
    let (height, width) = geometry.tile_shape(tile);
    let band_rows = geometry
        .tile_height
        .min(geometry.height - tile_row * geometry.tile_height);
    let frame_cells = geometry.tile_height * geometry.tile_width;
    for frame in 0..geometry.frame_count.min(geometry.time_chunk) {
        for line in 0..height {
            let source = (frame * band_rows + line) * geometry.width + column;
            let target = frame * frame_cells + line * geometry.tile_width;
            block[target..target + width].copy_from_slice(&band[source..source + width]);
        }
    }
    if delta {
        for index in (frame_cells..block.len()).rev() {
            block[index] = block[index].wrapping_sub(block[index - frame_cells]);
        }
    }
    block
}

/// The `bytes` codec's order for sixteen-bit codes: little-endian, whatever
/// the machine's.
fn wide_bytes(block: &[u16]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(block.len() * 2);
    for code in block {
        bytes.extend_from_slice(&code.to_le_bytes());
    }
    bytes
}

/// Compress one inner chunk and prove the frame decodes back to it.
pub(super) fn compress_chunk(block: &[u8], level: i32) -> Result<Vec<u8>> {
    let payload = crate::encode::convert::zstd_compress(block, level)?;
    let round_trip = zstd::bulk::decompress(&payload, block.len()).map_err(|error| {
        EncodeError::bundle(format!("store chunk does not decompress: {error}"))
    })?;
    if round_trip != block {
        return Err(EncodeError::bundle(
            "store chunk does not decompress to its codes",
        ));
    }
    Ok(payload)
}

/// One shard written as its inner chunks arrive: the payloads back to back,
/// then the index.
struct ShardFile {
    path: PathBuf,
    file: BufWriter<fs::File>,
    entries: Vec<u8>,
    cursor: u64,
}

impl ShardFile {
    fn create(path: PathBuf, chunk_count: usize) -> Result<ShardFile> {
        fs::create_dir_all(path.parent().expect("shard directory"))
            .map_err(|error| io_error(&path, &error))?;
        let file = fs::File::create(&path).map_err(|error| io_error(&path, &error))?;
        Ok(ShardFile {
            path,
            file: BufWriter::new(file),
            entries: Vec::with_capacity(INDEX_ENTRY_BYTES * chunk_count),
            cursor: 0,
        })
    }

    fn append(&mut self, payloads: &[Vec<u8>]) -> Result<()> {
        for payload in payloads {
            self.entries.extend_from_slice(&self.cursor.to_le_bytes());
            self.entries
                .extend_from_slice(&(payload.len() as u64).to_le_bytes());
            self.cursor += payload.len() as u64;
            self.file
                .write_all(payload)
                .map_err(|error| io_error(&self.path, &error))?;
        }
        Ok(())
    }

    /// Write the index and return the shard's length. The inner chunks not
    /// handed over are the shape's last ones and were never written, which
    /// the index says with an all-ones pair.
    fn finish(mut self, chunk_count: usize) -> Result<u64> {
        let mut index = self.entries;
        index.resize(INDEX_ENTRY_BYTES * chunk_count, 0xff);
        let checksum = zarr::crc32c(&index);
        index.extend_from_slice(&checksum.to_le_bytes());
        zarr::parse_shard_index(&index, chunk_count).map_err(|error| {
            EncodeError::bundle(format!(
                "{}: shard index is invalid: {}",
                self.path.display(),
                error.0
            ))
        })?;
        self.file
            .write_all(&index)
            .and_then(|()| self.file.flush())
            .map_err(|error| io_error(&self.path, &error))?;
        drop(self.file);
        let length = self.cursor + index.len() as u64;
        let on_disk = fs::metadata(&self.path)
            .map_err(|error| io_error(&self.path, &error))?
            .len();
        if on_disk != length {
            return Err(EncodeError::bundle(format!(
                "{}: shard is {on_disk} bytes, not {length}",
                self.path.display()
            )));
        }
        Ok(length)
    }
}

/// One variable's array: its document and its shards, one per band of rows,
/// each the inner chunks in row-major order (time chunk, then tile) followed
/// by the index. `bundle`
/// and `dimensions` are a shared store's ([`write_bundle_arrays`]).
///
/// A variable whose codebook is sixteen-bit ([`code_data_type`]) is written
/// from `wide`, which only a series geometry takes: map frames are bytes on
/// every reader's frame path.
#[allow(clippy::too_many_arguments)]
fn write_array(
    variable: &StoreVariable<'_>,
    wide: Option<&dyn WideCodes>,
    document_variable: &Value,
    geometry: &Geometry,
    directory: &Path,
    delta: bool,
    series: bool,
    pool: &rayon::ThreadPool,
    bundle: Option<&str>,
    dimensions: &[String; 3],
    projected: bool,
) -> Result<(u64, u64, Value)> {
    let predictor = if variable.previous { "previous" } else { "raw" };
    let use_delta = delta && variable.previous;
    let nodata = document_variable["quantization"]["nodataCode"]
        .as_u64()
        .and_then(|code| u16::try_from(code).ok())
        .ok_or_else(|| {
            EncodeError::conversion(format!("{}: nodataCode is not a code", variable.id))
        })?;
    let widened = code_data_type(&document_variable["quantization"]) == "uint16";
    let frame_count = if widened {
        if !series {
            return Err(EncodeError::bundle(format!(
                "{}: a uint16 array is a series array",
                variable.id
            )));
        }
        let Some(wide) = wide else {
            return Err(EncodeError::bundle(format!(
                "{}: its codebook's codes are sixteen-bit, and no sixteen-bit codes were given",
                variable.id
            )));
        };
        if !variable.planes.is_empty() {
            return Err(EncodeError::bundle(format!(
                "{}: holds byte codes besides its sixteen-bit ones",
                variable.id
            )));
        }
        if let Some(frame) = (0..wide.frame_count())
            .find(|&frame| wide.plane_length(frame) != geometry.width * geometry.height)
        {
            return Err(EncodeError::conversion(format!(
                "{}: a plane of {} codes on a {}x{} grid",
                variable.id,
                wide.plane_length(frame),
                geometry.width,
                geometry.height
            )));
        }
        wide.frame_count()
    } else {
        if wide.is_some() {
            // Codes of the other width are another codebook's: refused
            // rather than cast, which would keep the numbers and change
            // their meaning.
            return Err(EncodeError::bundle(format!(
                "{}: holds sixteen-bit codes where its codebook's are uint8",
                variable.id
            )));
        }
        if let Some(plane) = variable
            .planes
            .iter()
            .find(|plane| plane.len() != geometry.width * geometry.height)
        {
            return Err(EncodeError::conversion(format!(
                "{}: a plane of {} codes on a {}x{} grid",
                variable.id,
                plane.len(),
                geometry.width,
                geometry.height
            )));
        }
        variable.planes.len()
    };
    if frame_count != geometry.frame_count {
        return Err(EncodeError::conversion(format!(
            "{}: {} planes for an axis of {} frames",
            variable.id, frame_count, geometry.frame_count
        )));
    }
    let document = array_metadata(
        geometry,
        document_variable,
        predictor,
        use_delta,
        bundle,
        dimensions,
        projected,
    );
    let text = dumps_indented(&document).into_bytes();
    zarr::parse_array_metadata(std::str::from_utf8(&text).expect("UTF-8 JSON")).map_err(
        |error| {
            EncodeError::bundle(format!(
                "{}: array document is invalid: {}",
                variable.id, error.0
            ))
        },
    )?;
    let mut written = write_file(&directory.join("zarr.json"), &text)?;

    let chunk_count = geometry.chunks_per_shard();
    let columns = geometry.tile_columns();
    let mut chunks = 0u64;
    for band in 0..geometry.shard_bands() {
        let first = band * geometry.shard_tile_rows;
        let tile_rows = first..(first + geometry.shard_tile_rows).min(geometry.tile_rows());
        let expected = geometry.time_chunks() * tile_rows.len() * columns;
        let path = directory
            .join("c")
            .join("0")
            .join(band.to_string())
            .join("0");
        let mut shard = ShardFile::create(path, chunk_count)?;
        let mut stored = 0usize;
        match wide {
            Some(wide) if widened => {
                if geometry.time_chunks() != 1 {
                    return Err(EncodeError::bundle("a series geometry has one time chunk"));
                }
                // Cut a block row at a time, every frame of it read at once, so
                // the whole axis of the whole grid is never held; the payloads
                // still arrive in the tile order the index names them in.
                for tile_row in tile_rows {
                    let codes = wide_band(wide, geometry, tile_row)?;
                    let payloads = pool.install(|| {
                        (tile_row * columns..(tile_row + 1) * columns)
                            .into_par_iter()
                            .map(|tile| {
                                let block = wide_inner_chunk(
                                    &codes, geometry, tile_row, tile, nodata, use_delta,
                                );
                                compress_chunk(&wide_bytes(&block), ZSTD_LEVEL)
                            })
                            .collect::<Result<Vec<_>>>()
                    })?;
                    stored += payloads.len();
                    shard.append(&payloads)?;
                }
            }
            _ => {
                let fill = nodata as u8;
                for time_chunk in 0..geometry.time_chunks() {
                    let payloads = pool.install(|| {
                        (tile_rows.start * columns..tile_rows.end * columns)
                            .into_par_iter()
                            .map(|tile| {
                                compress_chunk(
                                    &inner_chunk(
                                        &variable.planes,
                                        geometry,
                                        time_chunk,
                                        tile,
                                        fill,
                                        use_delta,
                                    ),
                                    ZSTD_LEVEL,
                                )
                            })
                            .collect::<Result<Vec<_>>>()
                    })?;
                    stored += payloads.len();
                    shard.append(&payloads)?;
                }
            }
        }
        if stored != expected {
            return Err(EncodeError::bundle(
                "shard payload count disagrees with the geometry",
            ));
        }
        chunks += stored as u64;
        written += shard.finish(chunk_count)?;
    }
    Ok((written, chunks, document))
}

fn map_geometry(
    codes: &StoreCodes<'_>,
    frame_count: usize,
    width: usize,
    height: usize,
) -> Geometry {
    Geometry {
        frame_count,
        height,
        width,
        time_chunk: TIME_CHUNK,
        tile_height: codes.tile.1.min(height),
        tile_width: codes.tile.0.min(width),
        shard_tile_rows: height.div_ceil(codes.tile.1.min(height)),
    }
}

/// Block rows per shard of a series array: the fewest equal bands of at most
/// `shard_codes` codes each, padding included (docs/zarr-profile.md, "Series
/// store"). The codes are counted whatever their width, so every array of a
/// store is cut the same way. `block` is `(width, height)`.
fn series_band_rows(
    frame_count: usize,
    height: usize,
    width: usize,
    block: (usize, usize),
    shard_codes: usize,
) -> usize {
    let block_rows = height.div_ceil(block.1);
    let shard_width = width.div_ceil(block.0) * block.0;
    let fit = (shard_codes / (frame_count * block.1 * shard_width)).max(1);
    block_rows.div_ceil(block_rows.div_ceil(fit))
}

fn series_geometry(
    block: (usize, usize),
    frame_count: usize,
    width: usize,
    height: usize,
    shard_codes: usize,
) -> Geometry {
    Geometry {
        frame_count,
        height,
        width,
        time_chunk: frame_count,
        tile_height: block.1,
        tile_width: block.0,
        shard_tile_rows: series_band_rows(frame_count, height, width, block, shard_codes),
    }
}

/// The compression pool a caller outside the crate hands to [`write_store`].
pub fn compression_pool(workers: usize) -> Result<rayon::ThreadPool> {
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers.max(1))
        .build()
        .map_err(|error| EncodeError::conversion(format!("cannot start zstd pool: {error}")))
}

fn is_projected(metadata: &Value) -> bool {
    metadata["grid"].get("projection").is_some()
}

fn primary_dimensions(projected: bool) -> [String; 3] {
    if projected {
        PROJECTED_DIMENSIONS
    } else {
        DIMENSIONS
    }
    .map(str::to_owned)
}

/// The geometry a bundle's codes are cut with, and the metadata's variable
/// documents, which must name the codes' variables in order.
fn store_geometry<'m>(
    codes: &StoreCodes<'m>,
    series: Option<(usize, usize)>,
    shard_codes: usize,
) -> Result<(Geometry, &'m Vec<Value>)> {
    let metadata = codes.metadata;
    let grid = &metadata["grid"];
    let dimension = |key: &str| -> Result<usize> {
        grid[key]
            .as_u64()
            .filter(|&value| value > 0)
            .map(|value| value as usize)
            .ok_or_else(|| EncodeError::conversion(format!("metadata grid {key} is invalid")))
    };
    let width = dimension("width")?;
    let height = dimension("height")?;
    let frame_count = metadata["time"]["frameCount"]
        .as_u64()
        .filter(|&value| value > 0)
        .map(|value| value as usize)
        .ok_or_else(|| EncodeError::conversion("metadata frameCount is invalid"))?;
    let geometry = match series {
        Some(block) => {
            if block.0 == 0 || block.1 == 0 {
                return Err(EncodeError::conversion(
                    "a series block must be two positive cell counts",
                ));
            }
            series_geometry(block, frame_count, width, height, shard_codes)
        }
        None => map_geometry(codes, frame_count, width, height),
    };
    let document_variables = metadata["variables"]
        .as_array()
        .ok_or_else(|| EncodeError::conversion("metadata variables missing"))?;
    let names: Vec<&str> = document_variables
        .iter()
        .map(|variable| variable["id"].as_str().unwrap_or_default())
        .collect();
    let given: Vec<&str> = codes
        .variables
        .iter()
        .map(|variable| variable.id.as_str())
        .collect();
    if names != given {
        return Err(EncodeError::bundle(
            "the codes do not name the metadata's variables in order",
        ));
    }
    Ok((geometry, document_variables))
}

/// Write one bundle's store at `store` (replaced whole). `series` cuts the
/// series layout over that block instead of the map layout; `delta` puts
/// `xue.delta` in front of `bytes` on every previous-predicted variable.
pub fn write_store(
    codes: &StoreCodes<'_>,
    store: &Path,
    delta: bool,
    series: Option<(usize, usize)>,
    pool: &rayon::ThreadPool,
) -> Result<StoreReport> {
    write_store_widened(codes, &[], store, delta, series, pool)
}

/// [`write_store`] for a series store whose `wide` variables hold
/// sixteen-bit codes: the metadata names their series codebooks
/// ([`series_metadata`]), their [`StoreVariable`]s carry no byte planes,
/// and their arrays are `uint16`.
pub fn write_store_widened(
    codes: &StoreCodes<'_>,
    wide: &[WideVariable<'_>],
    store: &Path,
    delta: bool,
    series: Option<(usize, usize)>,
    pool: &rayon::ThreadPool,
) -> Result<StoreReport> {
    write_store_cut(codes, wide, store, delta, series, SERIES_SHARD_CODES, pool)
}

/// [`write_store_widened`] with the bound on a series shard's codes named:
/// [`SERIES_SHARD_CODES`] everywhere but in a test of the cut.
pub fn write_store_cut(
    codes: &StoreCodes<'_>,
    wide: &[WideVariable<'_>],
    store: &Path,
    delta: bool,
    series: Option<(usize, usize)>,
    shard_codes: usize,
    pool: &rayon::ThreadPool,
) -> Result<StoreReport> {
    let metadata = codes.metadata;
    let (geometry, document_variables) = store_geometry(codes, series, shard_codes)?;
    if let Some(stray) = wide.iter().find(|held| {
        !codes
            .variables
            .iter()
            .any(|variable| variable.id == held.id)
    }) {
        return Err(EncodeError::bundle(format!(
            "{}: sixteen-bit codes for no variable of the bundle",
            stray.id
        )));
    }
    let projected = is_projected(metadata);
    let dimensions = primary_dimensions(projected);

    if store.exists() {
        if !store.is_dir() {
            return Err(EncodeError::conversion(format!(
                "{} exists and is not a directory",
                store.display()
            )));
        }
        fs::remove_dir_all(store).map_err(|error| io_error(store, &error))?;
    }
    fs::create_dir_all(store).map_err(|error| io_error(store, &error))?;

    let mut report = StoreReport {
        path: store.to_path_buf(),
        byte_length: 0,
        crc32: String::new(),
        delta,
        arrays: Vec::new(),
        chunk_count: 0,
    };
    let mut documents: Vec<(String, Value)> = Vec::new();
    for (variable, document_variable) in codes.variables.iter().zip(document_variables) {
        let held = wide
            .iter()
            .find(|held| held.id == variable.id)
            .map(|held| held.codes);
        let (written, chunks, document) = write_array(
            variable,
            held,
            document_variable,
            &geometry,
            &store.join(&variable.id),
            delta,
            series.is_some(),
            pool,
            None,
            &dimensions,
            projected,
        )?;
        report.arrays.push((variable.id.clone(), written));
        report.byte_length += written;
        report.chunk_count += chunks;
        documents.push((variable.id.clone(), document));
    }
    for (name, written) in write_coordinates(
        metadata,
        (geometry.height, geometry.width),
        store,
        &dimensions,
        false,
        &mut documents,
    )? {
        report.arrays.push((name, written));
        report.byte_length += written;
    }
    // The root group last, its consolidated metadata every array document
    // just written; its CRC-32 is the store's `?v=`.
    let mut consolidated = Map::new();
    for (name, document) in documents {
        consolidated.insert(name, document);
    }
    let root = json!({
        "zarr_format": 3,
        "node_type": "group",
        "attributes": {"xue": metadata.clone(), "xue_profile": PROFILE_VERSION},
        "consolidated_metadata": {
            "kind": "inline",
            "must_understand": false,
            "metadata": Value::Object(consolidated),
        },
    });
    let text = dumps_indented(&root).into_bytes();
    zarr::parse_group_metadata(std::str::from_utf8(&text).expect("UTF-8 JSON"))
        .map_err(|error| EncodeError::bundle(format!("group document is invalid: {}", error.0)))?;
    report.byte_length += write_file(&store.join("zarr.json"), &text)?;
    report.crc32 = format!("{:08x}", crc32_plane(&text));
    Ok(report)
}

// -- the shared store (profile 2) ----------------------------------------------

/// `bundles.zarr` for the full tier, `bundles.<tier>.zarr` for a rung of the
/// resolution ladder.
pub fn shared_store_name(tier: Option<&str>) -> String {
    match tier {
        Some(tier) => format!("{SHARED_STORE_STEM}.{tier}.zarr"),
        None => format!("{SHARED_STORE_STEM}.zarr"),
    }
}

/// `<store>/zarr.part.<first bundle id>.json`: a build's bundles are disjoint
/// from every other build's of the same run, so the first one names the part
/// uniquely.
pub fn part_path(store: &Path, first_bundle_id: &str) -> PathBuf {
    store.join(format!("{PART_PREFIX}{first_bundle_id}.json"))
}

/// `^[a-z][a-z0-9]*$`: a bundle id, and the suffix of a coordinate named
/// for a grid family.
pub fn is_coordinate_suffix(text: &str) -> bool {
    let mut bytes = text.bytes();
    bytes.next().is_some_and(|first| first.is_ascii_lowercase())
        && bytes.all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

/// `Some("")` for the primary name, `Some(family)` for `<primary>_<family>`,
/// `None` for anything else.
fn grid_suffix<'a>(name: &'a str, primary: &str) -> Option<&'a str> {
    if name == primary {
        return Some("");
    }
    name.strip_prefix(primary)
        .and_then(|rest| rest.strip_prefix('_'))
        .filter(|family| is_coordinate_suffix(family))
}

/// A bundle's dimension names (`docs/zarr-profile.md`, "Coordinates"): `time`
/// or `time_<bundle id>`, then `latitude` / `longitude` or `latitude_<family>`
/// / `longitude_<family>` of one family id, or on a projected grid `y` / `x` or
/// `y_<family>` / `x_<family>`. `projected` is what the bundle's `grid` block
/// says, when the caller has it: the names must agree with it.
fn check_dimensions(bundle_id: &str, dimensions: &[String], projected: Option<bool>) -> Result<()> {
    let named = |row: &str, column: &str| {
        grid_suffix(&dimensions[1], row)
            .is_some_and(|suffix| grid_suffix(&dimensions[2], column) == Some(suffix))
    };
    let valid = dimensions.len() == 3
        && (dimensions[0] == "time" || dimensions[0] == format!("time_{bundle_id}"))
        && ((projected != Some(true) && named("latitude", "longitude"))
            || (projected != Some(false) && named("y", "x")));
    if valid {
        Ok(())
    } else {
        Err(EncodeError::bundle(format!(
            "{bundle_id}: dimension names {dimensions:?} are not the profile's"
        )))
    }
}

/// A variable array names the `crs` array exactly when its bundle's grid is
/// projected, so xarray and rioxarray find the CRS the metadata declares.
fn check_grid_mapping(
    bundle_id: &str,
    name: &str,
    document: &Value,
    projected: bool,
) -> Result<()> {
    let mapping = document["attributes"]
        .get("grid_mapping")
        .and_then(Value::as_str);
    if mapping != projected.then_some(CRS_ARRAY) {
        return Err(EncodeError::bundle(format!(
            "{bundle_id}: array {name} has grid_mapping {mapping:?} on a grid that says otherwise"
        )));
    }
    Ok(())
}

/// The `crs` array: zero-dimensional, holding only its attributes.
fn check_crs(bundle_id: &str, document: Option<&Value>) -> Result<()> {
    let document = document.ok_or_else(|| {
        EncodeError::bundle(format!("{bundle_id}: no array document for {CRS_ARRAY}"))
    })?;
    if document.get("shape") != Some(&json!([])) {
        return Err(EncodeError::bundle(format!(
            "{bundle_id}: {CRS_ARRAY} must be a scalar array"
        )));
    }
    Ok(())
}

/// One bundle written into a shared store (`BundleWrite` in the reference).
///
/// `documents` holds every array document the bundle uses, its variable
/// arrays in the metadata's order and then the coordinate arrays its
/// dimensions name; `byte_length` is those arrays' objects (each `zarr.json`
/// plus shard or chunk), which is what a viewer downloads for the bundle
/// alone and what its manifest entry reports. `crc32` is the CRC-32 of the
/// group document naming the bundle, stamped once that is written: here the
/// part's.
#[derive(Debug, Clone)]
pub struct BundleWrite {
    pub bundle_id: String,
    pub path: PathBuf,
    pub metadata: Value,
    pub dimensions: [String; 3],
    pub documents: Vec<(String, Value)>,
    pub byte_length: u64,
    pub arrays: Vec<(String, u64)>,
    pub chunk_count: u64,
    pub crc32: String,
}

impl BundleWrite {
    /// The report block, keyed as the reference's `BundleWrite.to_dict`.
    pub fn to_value(&self) -> Value {
        let mut arrays = Map::new();
        for (name, written) in &self.arrays {
            arrays.insert(name.clone(), json!(written));
        }
        json!({
            "path": self.path.display().to_string(),
            "bundle": self.bundle_id,
            "byteLength": self.byte_length,
            "crc32": self.crc32,
            "delta": false,
            "indexLocation": "end",
            "dimensions": self.dimensions,
            "arrays": Value::Object(arrays),
            "chunkCount": self.chunk_count,
            "comparableChunks": 0,
            "identicalChunks": 0,
        })
    }
}

/// Write one bundle's variable arrays and the coordinate arrays its
/// `dimensions` name into the shared store `store`, which is created if
/// absent and otherwise left as it is: other bundles' arrays, written before
/// or concurrently, stay. The group document is not touched.
///
/// `dimensions` is what the encoder decided for the bundle
/// (`convert::store_dimensions`); a coordinate shared with another bundle is
/// the same bytes from either, and is written by rename so two concurrent
/// writers never tear it. Arrays, codecs and chunking are exactly a
/// one-bundle store's, with `attributes.xue.bundle` added.
pub fn write_bundle_arrays(
    codes: &StoreCodes<'_>,
    store: &Path,
    bundle_id: &str,
    dimensions: &[String; 3],
    pool: &rayon::ThreadPool,
) -> Result<BundleWrite> {
    if !is_coordinate_suffix(bundle_id) || bundle_id == SHARED_STORE_STEM {
        return Err(EncodeError::bundle(format!(
            "{bundle_id:?} cannot name a bundle of a shared store"
        )));
    }
    let metadata = codes.metadata;
    let projected = is_projected(metadata);
    check_dimensions(bundle_id, dimensions, Some(projected))?;
    let (geometry, document_variables) = store_geometry(codes, None, SERIES_SHARD_CODES)?;
    if store.exists() && !store.is_dir() {
        return Err(EncodeError::conversion(format!(
            "{} exists and is not a directory",
            store.display()
        )));
    }
    fs::create_dir_all(store).map_err(|error| io_error(store, &error))?;

    let mut report = BundleWrite {
        bundle_id: bundle_id.to_owned(),
        path: store.to_path_buf(),
        metadata: metadata.clone(),
        dimensions: dimensions.clone(),
        documents: Vec::new(),
        byte_length: 0,
        arrays: Vec::new(),
        chunk_count: 0,
        crc32: String::new(),
    };
    for (variable, document_variable) in codes.variables.iter().zip(document_variables) {
        if dimensions.contains(&variable.id) || variable.id == CRS_ARRAY {
            return Err(EncodeError::bundle(format!(
                "{bundle_id}: variable {} is named like a coordinate",
                variable.id
            )));
        }
        let (written, chunks, document) = write_array(
            variable,
            None,
            document_variable,
            &geometry,
            &store.join(&variable.id),
            false,
            false,
            pool,
            Some(bundle_id),
            dimensions,
            projected,
        )?;
        report.arrays.push((variable.id.clone(), written));
        report.chunk_count += chunks;
        report.documents.push((variable.id.clone(), document));
    }
    let sizes = write_coordinates(
        metadata,
        (geometry.height, geometry.width),
        store,
        dimensions,
        true,
        &mut report.documents,
    )?;
    report.arrays.extend(sizes);
    report.byte_length = report.arrays.iter().map(|(_, written)| written).sum();
    Ok(report)
}

/// A shared store's group document over `bundles`, in manifest order
/// (`group_document` in the reference).
///
/// Key order is part of the bytes (`docs/zarr-profile.md`, "Group
/// document"): `attributes` holds `xue_profile` then `xue_bundles`, the
/// bundles in the given order; `consolidated_metadata.metadata` holds every
/// variable array, bundle by bundle and in each bundle's `variables` order,
/// then the primary coordinates `time`, `latitude`, `longitude` that some
/// bundle uses, then every other coordinate in the order its first bundle
/// names it. Two bundles naming one coordinate must carry the same document
/// for it.
pub fn group_document(bundles: &[&BundleWrite]) -> Result<Value> {
    if bundles.is_empty() {
        return Err(EncodeError::bundle(
            "a shared store holds at least one bundle",
        ));
    }
    let mut metadata_by_bundle = Map::new();
    let mut variable_arrays = Map::new();
    let mut coordinates = Map::new();
    for bundle in bundles {
        let bundle_id = bundle.bundle_id.as_str();
        if metadata_by_bundle.contains_key(bundle_id) {
            return Err(EncodeError::bundle(format!(
                "bundle {bundle_id} appears twice in one shared store"
            )));
        }
        metadata_by_bundle.insert(bundle_id.to_owned(), bundle.metadata.clone());
        let document_of = |name: &str| {
            bundle
                .documents
                .iter()
                .find(|(held, _)| held == name)
                .map(|(_, document)| document)
        };
        let variables = bundle.metadata["variables"].as_array().ok_or_else(|| {
            EncodeError::bundle(format!("{bundle_id}: metadata variables missing"))
        })?;
        let projected = is_projected(&bundle.metadata);
        let mut dimensions: Option<Vec<String>> = None;
        for variable in variables {
            let name = variable["id"].as_str().unwrap_or_default();
            let document = document_of(name).ok_or_else(|| {
                EncodeError::bundle(format!("{bundle_id}: no array document for {name}"))
            })?;
            if variable_arrays.contains_key(name) || coordinates.contains_key(name) {
                return Err(EncodeError::bundle(format!(
                    "array {name} appears twice in one shared store"
                )));
            }
            let names: Vec<String> = document["dimension_names"]
                .as_array()
                .map(|names| {
                    names
                        .iter()
                        .map(|name| name.as_str().unwrap_or_default().to_owned())
                        .collect()
                })
                .unwrap_or_default();
            match &dimensions {
                None => dimensions = Some(names),
                Some(held) if *held != names => {
                    return Err(EncodeError::bundle(format!(
                        "{bundle_id}: its arrays do not share one set of dimension names"
                    )))
                }
                Some(_) => {}
            }
            check_grid_mapping(bundle_id, name, document, projected)?;
            variable_arrays.insert(name.to_owned(), document.clone());
        }
        let mut dimensions = dimensions.unwrap_or_default();
        check_dimensions(bundle_id, &dimensions, Some(projected))?;
        if projected {
            check_crs(bundle_id, document_of(CRS_ARRAY))?;
            dimensions.push(CRS_ARRAY.to_owned());
        }
        for name in &dimensions {
            let document = document_of(name).ok_or_else(|| {
                EncodeError::bundle(format!(
                    "{bundle_id}: no array document for its coordinate {name}"
                ))
            })?;
            if variable_arrays.contains_key(name) {
                return Err(EncodeError::bundle(format!(
                    "coordinate {name} is named like a variable"
                )));
            }
            match coordinates.get(name) {
                Some(held) if held != document => {
                    return Err(EncodeError::bundle(format!(
                        "coordinate {name} differs between the bundles that use it"
                    )))
                }
                Some(_) => {}
                None => {
                    coordinates.insert(name.clone(), document.clone());
                }
            }
        }
    }
    let mut ordered = variable_arrays;
    for name in PRIMARY_COORDINATES {
        if let Some(document) = coordinates.get(name) {
            ordered.insert(name.to_owned(), document.clone());
        }
    }
    for (name, document) in &coordinates {
        if !PRIMARY_COORDINATES.contains(&name.as_str()) {
            ordered.insert(name.clone(), document.clone());
        }
    }
    Ok(json!({
        "zarr_format": 3,
        "node_type": "group",
        "attributes": {
            "xue_profile": SHARED_PROFILE_VERSION,
            "xue_bundles": Value::Object(metadata_by_bundle),
        },
        "consolidated_metadata": {
            "kind": "inline",
            "must_understand": false,
            "metadata": Value::Object(ordered),
        },
    }))
}

/// The partial group document over the bundles one build wrote into `store`,
/// in manifest order: [`group_document`] over them alone, at
/// [`part_path`] of the first. Returns its path and its CRC-32, which the
/// build's entries carry until the reference's `finalize_store` writes the
/// store's group document from the parts.
///
/// The part is parsed back as every bundle's view of a profile-2 group, the
/// decoder's own check (`zarr::parse_group_metadata_for`), so a part the
/// readers would refuse once merged never leaves the encoder.
pub fn write_part(store: &Path, bundles: &[&BundleWrite]) -> Result<(PathBuf, String)> {
    let text = dumps_indented(&group_document(bundles)?).into_bytes();
    let utf8 = std::str::from_utf8(&text).expect("UTF-8 JSON");
    for bundle in bundles {
        zarr::parse_group_metadata_for(utf8, &bundle.bundle_id).map_err(|error| {
            EncodeError::bundle(format!(
                "{}: partial group document is invalid: {}",
                bundle.bundle_id, error.0
            ))
        })?;
    }
    let path = part_path(store, &bundles[0].bundle_id);
    write_file(&path, &text)?;
    Ok((path, format!("{:08x}", crc32_plane(&text))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool() -> rayon::ThreadPool {
        rayon::ThreadPoolBuilder::new()
            .num_threads(2)
            .build()
            .expect("pool")
    }

    #[test]
    fn a_padded_chunk_differences_every_frame_against_the_one_before() {
        let geometry = Geometry {
            frame_count: 2,
            height: 3,
            width: 3,
            time_chunk: 6,
            tile_height: 2,
            tile_width: 2,
            shard_tile_rows: 2,
        };
        let first: Vec<u8> = (0..9).collect();
        let second: Vec<u8> = (10..19).collect();
        let planes: Vec<&[u8]> = vec![&first, &second];
        let raw = inner_chunk(&planes, &geometry, 0, 3, 255, false);
        // The south-east tile is one cell; the rest is fill, and so are the
        // four frames past the axis.
        assert_eq!(&raw[..4], &[8, 255, 255, 255]);
        assert_eq!(&raw[4..8], &[18, 255, 255, 255]);
        assert!(raw[8..].iter().all(|&code| code == 255));
        let stored = inner_chunk(&planes, &geometry, 0, 3, 255, true);
        assert_eq!(&stored[..4], &[8, 255, 255, 255]);
        assert_eq!(&stored[4..8], &[10, 0, 0, 0]);
        assert_eq!(&stored[8..12], &[255u8.wrapping_sub(18), 0, 0, 0]);
    }

    #[test]
    fn a_store_reads_back_through_the_decoder_validators() {
        let metadata = json!({
            "schemaVersion": 1,
            "model": "TEST",
            "product": "test",
            "runTime": "2026-08-14T06:00:00Z",
            "profile": "quality",
            "time": {"firstForecastHour": 0, "stepHours": 1, "frameCount": 7},
            "grid": {"width": 5, "height": 3, "firstLongitude": -180.0, "firstLatitude": 90.0,
                     "longitudeStep": 72.0, "latitudeStep": -90.0, "wrapLongitude": true},
            "variables": [{"numericId": 1, "id": "tmp2m", "label": "T", "unit": "°C",
                           "quantization": {"type": "linear", "offset": -60.0, "scale": 0.5,
                                            "minimumCode": 0, "maximumCode": 220, "nodataCode": 255}}],
        });
        let planes: Vec<Vec<u8>> = (0..7u8)
            .map(|frame| (0..15u8).map(|cell| cell * 3 + frame).collect())
            .collect();
        let codes = StoreCodes {
            metadata: &metadata,
            variables: vec![StoreVariable {
                id: "tmp2m".into(),
                previous: true,
                planes: planes.iter().map(Vec::as_slice).collect(),
            }],
            tile: (2, 2),
        };
        let root = std::env::temp_dir().join(format!("xue-zarrstore-{}", std::process::id()));
        let report =
            write_store(&codes, &root.join("tmp2m.zarr"), false, None, &pool()).expect("map store");
        // Seven frames make two time chunks, of six tiles each.
        assert_eq!(report.chunk_count, 12);
        let series = write_store(
            &codes,
            &root.join("tmp2m.series.zarr"),
            true,
            Some(SERIES_BLOCK),
            &pool(),
        )
        .expect("series store");
        assert_eq!(series.chunk_count, 1);
        let on_disk: u64 = ["tmp2m.zarr"]
            .iter()
            .map(|store| walk(&root.join(store)))
            .sum();
        assert_eq!(on_disk, report.byte_length);
        let _ = fs::remove_dir_all(&root);
    }

    fn bundle_metadata(variables: &[&str], frame_count: u64) -> Value {
        json!({
            "schemaVersion": 1,
            "model": "TEST",
            "product": "test",
            "runTime": "2026-08-14T06:00:00Z",
            "profile": "quality",
            "time": {"firstForecastHour": 0, "stepHours": 1, "frameCount": frame_count},
            "grid": {"width": 5, "height": 3, "firstLongitude": -180.0, "firstLatitude": 90.0,
                     "longitudeStep": 72.0, "latitudeStep": -90.0, "wrapLongitude": true},
            "variables": variables.iter().enumerate().map(|(index, id)| json!({
                "numericId": index + 1, "id": id, "label": id, "unit": "1",
                "quantization": {"type": "linear", "offset": 0.0, "scale": 1.0,
                                 "minimumCode": 0, "maximumCode": 250, "nodataCode": 255},
            })).collect::<Vec<_>>(),
        })
    }

    fn dimensions(names: [&str; 3]) -> [String; 3] {
        names.map(str::to_owned)
    }

    /// The part's key order is the reference's: `xue_profile` before
    /// `xue_bundles`, bundles in the order given, then every variable array
    /// bundle by bundle, the primary coordinates, and the other coordinates
    /// in first-appearance order; arrays lead their `xue` block with the
    /// bundle and carry the bundle's dimension names.
    #[test]
    fn a_part_orders_bundles_arrays_and_coordinates_like_the_reference() {
        let root = std::env::temp_dir().join(format!("xue-shared-store-{}", std::process::id()));
        let store = root.join(shared_store_name(None));
        let wind = bundle_metadata(&["ugrd10m", "vgrd10m"], 3);
        let rate = bundle_metadata(&["prate"], 2);
        let height = bundle_metadata(&["hgt500"], 3);
        let planes: Vec<Vec<u8>> = (0..3u8).map(|frame| vec![frame; 15]).collect();
        let variable = |id: &str, count: usize| StoreVariable {
            id: id.into(),
            previous: true,
            planes: planes[..count].iter().map(Vec::as_slice).collect(),
        };
        let write = |metadata: &Value,
                     variables: Vec<StoreVariable<'_>>,
                     bundle_id: &str,
                     names: [&str; 3]| {
            let codes = StoreCodes {
                metadata,
                variables,
                tile: (2, 2),
            };
            write_bundle_arrays(&codes, &store, bundle_id, &dimensions(names), &pool())
                .expect("bundle")
        };
        let prate = write(
            &rate,
            vec![variable("prate", 2)],
            "prate",
            ["time_prate", "latitude", "longitude"],
        );
        let wind10m = write(
            &wind,
            vec![variable("ugrd10m", 3), variable("vgrd10m", 3)],
            "wind10m",
            ["time", "latitude", "longitude"],
        );
        let hgt500 = write(
            &height,
            vec![variable("hgt500", 3)],
            "hgt500",
            ["time", "latitude_pgb", "longitude_pgb"],
        );

        let (path, crc32) = write_part(&store, &[&prate, &wind10m, &hgt500]).expect("part");
        assert_eq!(path, store.join("zarr.part.prate.json"));
        assert!(
            !store.join("zarr.json").exists(),
            "the group document is the reference's to write"
        );
        let text = fs::read(&path).expect("part");
        assert_eq!(crc32, format!("{:08x}", crc32_plane(&text)));
        let part: Value = serde_json::from_slice(&text).expect("JSON");
        let keys = |value: &Value| {
            value
                .as_object()
                .expect("object")
                .keys()
                .cloned()
                .collect::<Vec<_>>()
        };
        assert_eq!(
            keys(&part),
            [
                "zarr_format",
                "node_type",
                "attributes",
                "consolidated_metadata"
            ]
        );
        assert_eq!(keys(&part["attributes"]), ["xue_profile", "xue_bundles"]);
        assert_eq!(
            keys(&part["attributes"]["xue_bundles"]),
            ["prate", "wind10m", "hgt500"]
        );
        assert_eq!(
            keys(&part["consolidated_metadata"]["metadata"]),
            [
                "prate",
                "ugrd10m",
                "vgrd10m",
                "hgt500",
                "time",
                "latitude",
                "longitude",
                "time_prate",
                "latitude_pgb",
                "longitude_pgb",
            ]
        );
        let array = &part["consolidated_metadata"]["metadata"]["hgt500"];
        assert_eq!(
            keys(&array["attributes"]["xue"]),
            ["bundle", "variable", "predictor"]
        );
        assert_eq!(array["attributes"]["xue"]["bundle"], "hgt500");
        assert_eq!(
            array["dimension_names"],
            json!(["time", "latitude_pgb", "longitude_pgb"])
        );
        assert_eq!(
            keys(&wind10m.to_value())[..3],
            ["path", "bundle", "byteLength"]
        );
        // A bundle's size is its arrays and the coordinates it uses.
        let used: u64 = ["ugrd10m", "vgrd10m", "time", "latitude", "longitude"]
            .iter()
            .map(|name| walk(&store.join(name)))
            .sum();
        assert_eq!(wind10m.byte_length, used);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn names_outside_the_profile_are_refused() {
        assert!(check_dimensions(
            "prate",
            &dimensions(["time_prate", "latitude", "longitude"]),
            None
        )
        .is_ok());
        assert!(check_dimensions(
            "prate",
            &dimensions(["time_gust", "latitude", "longitude"]),
            None
        )
        .is_err());
        assert!(check_dimensions(
            "hgt500",
            &dimensions(["time", "latitude_pgb", "longitude_pgb"]),
            None
        )
        .is_ok());
        assert!(check_dimensions(
            "hgt500",
            &dimensions(["time", "latitude_pgb", "longitude"]),
            None
        )
        .is_err());
        assert!(check_dimensions(
            "hgt500",
            &dimensions(["time", "latitude_", "longitude_"]),
            None
        )
        .is_err());
        assert!(check_dimensions(
            "hgt500",
            &dimensions(["time", "latitude_Pgb", "longitude_Pgb"]),
            None
        )
        .is_err());
        // The names must agree with the grid block when the caller has it.
        assert!(check_dimensions("tmp2m", &dimensions(["time", "y", "x"]), None).is_ok());
        assert!(check_dimensions("tmp2m", &dimensions(["time", "y", "x"]), Some(true)).is_ok());
        assert!(
            check_dimensions("tmp2m", &dimensions(["time", "y_pgb", "x_pgb"]), Some(true)).is_ok()
        );
        assert!(check_dimensions("tmp2m", &dimensions(["time", "y", "x"]), Some(false)).is_err());
        assert!(check_dimensions(
            "tmp2m",
            &dimensions(["time", "latitude", "longitude"]),
            Some(true)
        )
        .is_err());
        assert!(check_dimensions("tmp2m", &dimensions(["time", "y", "longitude"]), None).is_err());
        assert_eq!(shared_store_name(Some("half")), "bundles.half.zarr");
    }

    /// One `tmp2m` bundle of three frames at the schema the two native grid
    /// blocks need.
    fn native_grid_metadata(schema_version: u64, grid: Value) -> Value {
        json!({
            "schemaVersion": schema_version,
            "model": "TEST",
            "product": "test",
            "runTime": "2026-08-14T06:00:00Z",
            "profile": "quality",
            "time": {"unitSeconds": 3600, "firstFrameOffset": 0, "frameCount": 3, "frameStep": 1},
            "grid": grid,
            "variables": [{
                "numericId": 1, "id": "tmp2m", "label": "T", "unit": "°C",
                "parameter": {"discipline": 0, "parameterCategory": 0, "parameterNumber": 0,
                              "typeOfFirstFixedSurface": 103, "scaleFactorOfFirstFixedSurface": 0,
                              "scaledValueOfFirstFixedSurface": 2},
                "quantization": {"type": "linear", "offset": -60.0, "scale": 0.5,
                                 "minimumCode": 0, "maximumCode": 220, "nodataCode": 255},
            }],
        })
    }

    /// A projected bundle's coordinates are in metres, its `crs` array is a
    /// document with no chunk, every variable names it, and the part lists it
    /// after `y` and `x`.
    #[test]
    fn a_projected_bundle_writes_y_x_and_its_crs() {
        let root = std::env::temp_dir().join(format!("xue-projected-store-{}", std::process::id()));
        let store = root.join(shared_store_name(None));
        let metadata = native_grid_metadata(
            4,
            json!({
                "width": 5, "height": 3, "wrapLongitude": false,
                "projection": {"kind": "lambert-conformal", "radius": 6371229.0, "standardParallel1": 38.5,
                               "standardParallel2": 38.5, "latitudeOfOrigin": 38.5, "centralMeridian": -97.5,
                               "x0": -1500.0, "y0": 1500.0, "dx": 3000.0, "dy": -3000.0},
            }),
        );
        let planes: Vec<Vec<u8>> = (0..3u8).map(|frame| vec![frame; 15]).collect();
        let codes = StoreCodes {
            metadata: &metadata,
            variables: vec![StoreVariable {
                id: "tmp2m".into(),
                previous: true,
                planes: planes.iter().map(Vec::as_slice).collect(),
            }],
            tile: (2, 2),
        };
        let bundle = write_bundle_arrays(
            &codes,
            &store,
            "tmp2m",
            &dimensions(["time", "y", "x"]),
            &pool(),
        )
        .expect("bundle");
        let (path, _) = write_part(&store, &[&bundle]).expect("part");
        let part: Value = serde_json::from_slice(&fs::read(&path).expect("part")).expect("JSON");
        let held = &part["consolidated_metadata"]["metadata"];
        assert_eq!(
            held.as_object()
                .expect("object")
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            ["tmp2m", "time", "y", "x", "crs"]
        );
        assert_eq!(held["tmp2m"]["attributes"]["grid_mapping"], "crs");
        assert_eq!(
            held["y"]["attributes"]["standard_name"],
            "projection_y_coordinate"
        );
        assert_eq!(held["crs"]["shape"], json!([]));
        assert_eq!(held["crs"]["attributes"]["earth_radius"], 6371229.0);
        let y = fs::read(store.join("y").join("c").join("0")).expect("y");
        assert_eq!(y[8..16], (-1500.0_f64).to_le_bytes());
        assert!(store.join("crs").join("zarr.json").is_file());
        assert!(!store.join("crs").join("c").exists());
        assert_eq!(
            bundle.byte_length,
            ["tmp2m", "time", "y", "x", "crs"]
                .iter()
                .map(|name| walk(&store.join(name)))
                .sum::<u64>()
        );

        // A latitude pair on this grid, or y and x on a regular one, is refused.
        assert!(write_bundle_arrays(
            &codes,
            &store,
            "tmp2m",
            &dimensions(["time", "latitude", "longitude"]),
            &pool()
        )
        .is_err());
        let series = write_store(
            &codes,
            &root.join("tmp2m.series.zarr"),
            true,
            Some(SERIES_BLOCK),
            &pool(),
        )
        .expect("series");
        assert!(series.arrays.iter().any(|(name, _)| name == "crs"));
        assert!(root.join("tmp2m.series.zarr").join("y").is_dir());
        let _ = fs::remove_dir_all(&root);
    }

    /// A Gaussian grid's `latitude` holds its true rows.
    #[test]
    fn a_gaussian_grid_writes_its_true_latitudes() {
        let root = std::env::temp_dir().join(format!("xue-gaussian-store-{}", std::process::id()));
        let metadata = native_grid_metadata(
            3,
            json!({
                "width": 5, "height": 3, "firstLongitude": -180.0, "firstLatitude": 86.0,
                "longitudeStep": 72.0, "latitudeStep": -2.0, "wrapLongitude": true,
                "gaussian": {"n": 95, "firstRow": 4, "rowStride": 2},
            }),
        );
        let planes: Vec<Vec<u8>> = (0..3u8).map(|frame| vec![frame; 15]).collect();
        let codes = StoreCodes {
            metadata: &metadata,
            variables: vec![StoreVariable {
                id: "tmp2m".into(),
                previous: true,
                planes: planes.iter().map(Vec::as_slice).collect(),
            }],
            tile: (2, 2),
        };
        write_store(&codes, &root.join("tmp2m.zarr"), false, None, &pool()).expect("store");
        let latitude = fs::read(root.join("tmp2m.zarr").join("latitude").join("c").join("0"))
            .expect("latitude");
        assert_eq!(
            latitude[8..16],
            crate::projection::gaussian_latitude(95, 6).to_le_bytes()
        );
        let _ = fs::remove_dir_all(&root);
    }

    /// The pair a series store holds, `tmp2m` under the sixteen-bit
    /// codebook of the reference's `SERIES_CODEBOOK_TABLE` and `ugrd10m` on
    /// its byte codes.
    fn widened_metadata(frame_count: u64) -> Value {
        let block = json!({"type": "linear", "offset": -90.0, "scale": 0.1, "minimumCode": 0, "maximumCode": 1500, "nodataCode": 65535});
        series_metadata(
            &bundle_metadata(&["tmp2m", "ugrd10m"], frame_count),
            &[("tmp2m", block.as_object().unwrap().clone())],
        )
    }

    /// Codes that run the codebook and fall from its top to its bottom
    /// between frames, so the delta wraps modulo 65536, with one nodata cell.
    fn wide_planes(frame_count: usize) -> Vec<Vec<u16>> {
        (0..frame_count)
            .map(|frame| {
                let mut plane: Vec<u16> = (0..15usize)
                    .map(|cell| ((cell * 41 + frame * 911) % 1501) as u16)
                    .map(|code| if frame % 2 == 1 { 1500 - code } else { code })
                    .collect();
                plane[0] = 65535;
                plane
            })
            .collect()
    }

    #[test]
    fn a_widened_series_store_holds_sixteen_bit_codes_little_endian() {
        let frame_count = 7;
        let metadata = widened_metadata(frame_count as u64);
        // The key keeps its place: the block is the variable's last, as the
        // bundle's own quantization was.
        let keys: Vec<&String> = metadata["variables"][0]
            .as_object()
            .unwrap()
            .keys()
            .collect();
        assert_eq!(keys.last().map(|key| key.as_str()), Some("quantization"));
        assert_eq!(
            metadata["variables"][0]["quantization"]["nodataCode"],
            json!(65535)
        );
        assert_eq!(
            metadata["variables"][1],
            bundle_metadata(&["tmp2m", "ugrd10m"], 7)["variables"][1]
        );

        let wide = wide_planes(frame_count);
        let bytes: Vec<Vec<u8>> = (0..frame_count as u8)
            .map(|frame| (0..15u8).map(|cell| cell * 5 + frame).collect())
            .collect();
        let codes = StoreCodes {
            metadata: &metadata,
            variables: vec![
                StoreVariable {
                    id: "tmp2m".into(),
                    previous: true,
                    planes: Vec::new(),
                },
                StoreVariable {
                    id: "ugrd10m".into(),
                    previous: true,
                    planes: bytes.iter().map(Vec::as_slice).collect(),
                },
            ],
            tile: (2, 2),
        };
        let planes = WidePlanes(wide.iter().map(Vec::as_slice).collect());
        let held = [WideVariable {
            id: "tmp2m".into(),
            codes: &planes,
        }];
        let root = std::env::temp_dir().join(format!("xue-zarrstore-wide-{}", std::process::id()));
        let store = root.join("pair.series.zarr");
        // A 2x2 block over a 5x3 grid: three block columns, two block rows,
        // the last of them one row high.
        let report = write_store_widened(&codes, &held, &store, true, Some((2, 2)), &pool())
            .expect("series store");
        assert_eq!(report.chunk_count, 12);

        let group: Value =
            serde_json::from_slice(&fs::read(store.join("zarr.json")).unwrap()).unwrap();
        assert_eq!(
            group["attributes"]["xue"], metadata,
            "the group carries the series metadata"
        );
        let text = fs::read_to_string(store.join("tmp2m").join("zarr.json")).unwrap();
        let document: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(document["data_type"], json!("uint16"));
        assert_eq!(document["fill_value"], json!(65535));
        assert_eq!(document["attributes"]["_FillValue"], json!(65535));
        assert_eq!(document["attributes"]["scale_factor"], json!(0.1));
        assert_eq!(document["attributes"]["add_offset"], json!(-90.0));
        assert_eq!(
            document["attributes"]["xue"]["variable"],
            metadata["variables"][0]
        );
        assert_eq!(
            document["codecs"][0]["configuration"]["codecs"],
            json!([
                {"name": "xue.delta", "configuration": {"axis": 0}},
                {"name": "bytes", "configuration": {"endian": "little"}},
                {"name": "zstd", "configuration": {"level": ZSTD_LEVEL, "checksum": true}},
            ])
        );
        let narrow: Value =
            serde_json::from_slice(&fs::read(store.join("ugrd10m").join("zarr.json")).unwrap())
                .unwrap();
        assert_eq!(narrow["data_type"], json!("uint8"));
        assert_eq!(
            narrow["codecs"][0]["configuration"]["codecs"][1],
            json!({"name": "bytes"})
        );

        // Every chunk decodes, through the decoder's own reader, to the
        // codes at the full inner shape, the nodata code beyond the grid.
        let layout = zarr::parse_array_metadata(&text).unwrap();
        assert_eq!(layout.data_type, zarr::DataType::U16);
        let shard = fs::read(store.join("tmp2m").join("c").join("0").join("0").join("0")).unwrap();
        let count = layout.chunks_per_shard as usize;
        let index = zarr::parse_shard_index(
            &shard[shard.len() - zarr::shard_index_length(count)..],
            count,
        )
        .unwrap();
        for tile in 0..layout.tile_count {
            let entry = index[tile as usize].expect("stored");
            let payload = &shard[entry.offset as usize..(entry.offset + entry.length) as usize];
            let block = zarr::decode_inner_chunk(&layout, payload).unwrap();
            let (row, column) = zarr::tile_origin(&layout, tile);
            let (height, width) = zarr::tile_shape(&layout, tile);
            for frame in 0..frame_count {
                for line in 0..2usize {
                    for cell in 0..2usize {
                        let held = block[frame * 4 + line * 2 + cell];
                        let expected = if line < height as usize && cell < width as usize {
                            wide[frame][(row as usize + line) * 5 + column as usize + cell]
                        } else {
                            65535
                        };
                        assert_eq!(
                            held, expected,
                            "tile {tile} frame {frame} cell {line},{cell}"
                        );
                    }
                }
            }
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_series_array_over_the_bound_is_cut_into_bands_of_rows() {
        // The published grids: sflux in four bands of 384 rows, gfs whole.
        let rows =
            |height, width| series_band_rows(209, height, width, SERIES_BLOCK, SERIES_SHARD_CODES);
        assert_eq!(rows(1536, 3072), 48);
        assert_eq!(rows(721, 1440), 91);
        // Never less than a block row, whatever the bound.
        assert_eq!(series_band_rows(209, 1536, 3072, SERIES_BLOCK, 1), 1);

        // Three block rows of one row each over a 5x3 grid, two to a shard:
        // the second band's last row is off the grid.
        let metadata = widened_metadata(7);
        let wide = wide_planes(7);
        let bytes: Vec<Vec<u8>> = vec![vec![1; 15]; 7];
        let codes = StoreCodes {
            metadata: &metadata,
            variables: vec![
                StoreVariable {
                    id: "tmp2m".into(),
                    previous: true,
                    planes: Vec::new(),
                },
                StoreVariable {
                    id: "ugrd10m".into(),
                    previous: true,
                    planes: bytes.iter().map(Vec::as_slice).collect(),
                },
            ],
            tile: (2, 2),
        };
        let planes = WidePlanes(wide.iter().map(Vec::as_slice).collect());
        let held = [WideVariable {
            id: "tmp2m".into(),
            codes: &planes,
        }];
        let root = std::env::temp_dir().join(format!("xue-zarrstore-bands-{}", std::process::id()));
        let store = root.join("pair.series.zarr");
        let block = Some((2, 1));
        let report = write_store_cut(&codes, &held, &store, true, block, 2 * 7 * 6, &pool())
            .expect("series store");
        assert_eq!(report.chunk_count, 18);
        for id in ["tmp2m", "ugrd10m"] {
            let text = fs::read_to_string(store.join(id).join("zarr.json")).unwrap();
            let layout = zarr::parse_array_metadata(&text).unwrap();
            assert_eq!((layout.shard_tile_rows, layout.shard_bands), (2, 2));
            let shards: Vec<Vec<u8>> = (0..layout.shard_count)
                .map(|shard| fs::read(store.join(zarr::shard_path(&layout, id, shard))).unwrap())
                .collect();
            let mut reader = zarr::ArrayReader::new(layout);
            let length = zarr::shard_index_length(layout.chunks_per_shard as usize);
            for (shard, bytes) in shards.iter().enumerate() {
                reader
                    .set_shard_index(shard as u32, &bytes[bytes.len() - length..])
                    .unwrap();
            }
            for (row, column) in [(0, 0), (1, 4), (2, 0), (2, 4)] {
                let tile = zarr::tile_of(&layout, row, column).unwrap();
                let shard = reader.shard_of(0, tile).unwrap() as usize;
                assert_eq!(shard, row as usize / 2);
                let entry = reader.chunk_range(0, tile).unwrap().expect("stored");
                let payload =
                    &shards[shard][entry.offset as usize..(entry.offset + entry.length) as usize];
                let series =
                    zarr::series_from_chunks(&layout, row, column, [Some(payload)]).unwrap();
                let cell = row as usize * 5 + column as usize;
                let expected: Vec<u16> = (0..7)
                    .map(|frame| match id {
                        "tmp2m" => wide[frame][cell],
                        _ => u16::from(bytes[frame][cell]),
                    })
                    .collect();
                assert_eq!(series, expected, "{id} at ({row}, {column})");
            }
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sixteen_bit_codes_are_a_series_store_s_and_their_codebook_s_alone() {
        let metadata = widened_metadata(2);
        let wide = wide_planes(2);
        let bytes: Vec<Vec<u8>> = vec![vec![1; 15]; 2];
        let planes = WidePlanes(wide.iter().map(Vec::as_slice).collect());
        let root =
            std::env::temp_dir().join(format!("xue-zarrstore-wide-refused-{}", std::process::id()));
        let byte_planes: Vec<&[u8]> = bytes.iter().map(Vec::as_slice).collect();
        let pair = |metadata| StoreCodes {
            metadata,
            variables: vec![
                StoreVariable {
                    id: "tmp2m".into(),
                    previous: true,
                    planes: Vec::new(),
                },
                StoreVariable {
                    id: "ugrd10m".into(),
                    previous: true,
                    planes: byte_planes.clone(),
                },
            ],
            tile: (2, 2),
        };
        let mut codes = pair(&metadata);
        let held = [WideVariable {
            id: "tmp2m".into(),
            codes: &planes,
        }];
        // A map layout never holds them.
        let message =
            write_store_widened(&codes, &held, &root.join("map.zarr"), true, None, &pool())
                .err()
                .unwrap()
                .to_string();
        assert!(
            message.contains("a uint16 array is a series array"),
            "{message}"
        );
        // A sixteen-bit codebook with no sixteen-bit codes.
        let message = write_store(&codes, &root.join("none.zarr"), true, Some((2, 2)), &pool())
            .err()
            .unwrap()
            .to_string();
        assert!(message.contains("no sixteen-bit codes"), "{message}");
        // Byte codes beside them.
        codes.variables[0].planes = byte_planes.clone();
        let message = write_store_widened(
            &codes,
            &held,
            &root.join("both.zarr"),
            true,
            Some((2, 2)),
            &pool(),
        )
        .err()
        .unwrap()
        .to_string();
        assert!(message.contains("byte codes besides"), "{message}");
        // Sixteen-bit codes under a byte codebook, or for no variable.
        let narrow = bundle_metadata(&["tmp2m", "ugrd10m"], 2);
        let codes = pair(&narrow);
        let message = write_store_widened(
            &codes,
            &held,
            &root.join("narrow.zarr"),
            true,
            Some((2, 2)),
            &pool(),
        )
        .err()
        .unwrap()
        .to_string();
        assert!(
            message.contains("where its codebook's are uint8"),
            "{message}"
        );
        let stray = [WideVariable {
            id: "prmsl".into(),
            codes: &planes,
        }];
        let message = write_store_widened(
            &codes,
            &stray,
            &root.join("stray.zarr"),
            true,
            Some((2, 2)),
            &pool(),
        )
        .err()
        .unwrap()
        .to_string();
        assert!(message.contains("prmsl"), "{message}");
        let _ = fs::remove_dir_all(&root);
    }

    fn walk(path: &Path) -> u64 {
        fs::read_dir(path)
            .expect("store directory")
            .map(|entry| {
                let path = entry.expect("entry").path();
                if path.is_dir() {
                    walk(&path)
                } else {
                    fs::metadata(&path).expect("file").len()
                }
            })
            .sum()
    }
}

#[cfg(test)]
mod schema_tie_tests {
    //! The attributes a projected store writes are the ones
    //! `docs/schemas/store-array.schema.json` names.
    use crate::schematie::assert_named;

    #[test]
    fn the_projected_attributes_are_the_schemas() {
        assert_named(
            "store-array",
            "/$defs/Attributes",
            &[
                "grid_mapping",
                "grid_mapping_name",
                "latitude_of_projection_origin",
                "longitude_of_central_meridian",
                "standard_parallel",
                "earth_radius",
                "crs_wkt",
            ],
        );
    }
}
