//! Reading the Xue Zarr profile.
//!
//! `docs/zarr-profile.md` is normative, for both the one-bundle (profile 1)
//! and the shared (profile 2) store. This module is the format's read side in
//! Rust: the two metadata documents, the shard index, the arithmetic that
//! maps a frame and a tile to a byte span, the geographic cell a point
//! probes, and the codebook that turns a stored code into a physical value.
//!
//! It is deliberately IO-free — it takes `&str` / `&[u8]` and returns values —
//! so the same code serves the native worker and, through wasm-bindgen, the
//! browser. The container decoder in [`crate::decode`] shares its metadata
//! validation: [`parse_bundle_metadata`] calls the container's own
//! `parse_metadata`, so a group the container would refuse is refused here too.
//! The chunk payload itself is decoded by [`crate::decode_chunk`], the same
//! Zstandard + `PREVIOUS` residual path the `.xue` reader uses.

use serde_json::Value;

mod reader;

pub use reader::ArrayReader;

use crate::decode::metadata::{parse_gaussian, parse_projection};
use crate::format::{err, DecodeError, Predictor, TileGeometry, MAX_PLANE_LENGTH};
use crate::projection::{GaussianRows, LambertConformal};

/// Bytes of one `(offset, nbytes)` pair in a shard index.
pub(crate) const INDEX_ENTRY_BYTES: usize = 16;
/// The CRC-32C trailer of a shard index.
pub(crate) const INDEX_CHECKSUM_BYTES: usize = 4;
/// The array-to-array delta codec's name in an inner codec chain.
pub const DELTA_CODEC: &str = "xue.delta";
/// Padding frames and cells are this many bytes per value.
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

// -- grid ----------------------------------------------------------------------

/// A regular latitude/longitude grid. With `gaussian`, the rows are really a
/// Gaussian grid's: the regular fields stay the equidistant approximation a
/// renderer samples with, and the true latitudes are what a point read reports.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RegularGrid {
    pub width: u32,
    pub height: u32,
    pub first_longitude: f64,
    pub first_latitude: f64,
    pub longitude_step: f64,
    pub latitude_step: f64,
    /// Whether a longitude wraps around the antimeridian (a global or
    /// antimeridian-crossing grid).
    pub wraps: bool,
    pub gaussian: Option<GaussianRows>,
}

/// A grid on a map projection: the first cell's centre and the steps, in
/// projected metres, `dy` negative because rows run north to south.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LambertGrid {
    pub width: u32,
    pub height: u32,
    pub projection: LambertConformal,
    pub x0: f64,
    pub y0: f64,
    pub dx: f64,
    pub dy: f64,
}

/// The bundle's grid, in the container's row-major, north-to-south,
/// west-to-east order.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Grid {
    Regular(RegularGrid),
    Lambert(LambertGrid),
}

impl Grid {
    pub fn width(&self) -> u32 {
        match self {
            Grid::Regular(grid) => grid.width,
            Grid::Lambert(grid) => grid.width,
        }
    }

    pub fn height(&self) -> u32 {
        match self {
            Grid::Regular(grid) => grid.height,
            Grid::Lambert(grid) => grid.height,
        }
    }

    /// The grid a metadata document declares. A projected grid is complete or
    /// refused. A regular grid takes the defaults `web/src/features/probe/probe.ts::geoGrid`
    /// applies to a missing field, since metadata published before the fields
    /// were all written must keep reading.
    pub fn from_metadata(value: &Value) -> Result<Grid, DecodeError> {
        let grid = value.get("grid").unwrap_or(&Value::Null);
        let width = number(grid, "width").unwrap_or(0.0);
        let height = number(grid, "height").unwrap_or(0.0);
        if let Some(block) = grid.get("projection") {
            let block = parse_projection(block)?;
            return Ok(Grid::Lambert(LambertGrid {
                width: width as u32,
                height: height as u32,
                projection: block.projection,
                x0: block.x0,
                y0: block.y0,
                dx: block.dx,
                dy: block.dy,
            }));
        }
        let longitude_step = number(grid, "longitudeStep").unwrap_or(0.25);
        let wraps = grid
            .get("wrapLongitude")
            .and_then(|v| v.as_bool())
            .unwrap_or_else(|| (width * longitude_step - 360.0).abs() < 1e-6);
        let gaussian = grid
            .get("gaussian")
            .map(|block| parse_gaussian(block, height as u64))
            .transpose()?;
        Ok(Grid::Regular(RegularGrid {
            width: width as u32,
            height: height as u32,
            first_longitude: number(grid, "firstLongitude").unwrap_or(-180.0),
            first_latitude: number(grid, "firstLatitude").unwrap_or(90.0),
            longitude_step,
            latitude_step: number(grid, "latitudeStep").unwrap_or(-0.25),
            wraps,
            gaussian,
        }))
    }
}

/// The cell a point probes: the grid index and the cell's own coordinates.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProbeCell {
    pub column: u32,
    pub row: u32,
    pub longitude: f64,
    pub latitude: f64,
}

fn number(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(|v| v.as_f64())
}

fn wrap(value: f64, modulus: f64) -> f64 {
    ((value % modulus) + modulus) % modulus
}

fn normalize_longitude(longitude: f64) -> f64 {
    wrap(longitude + 180.0, 360.0) - 180.0
}

/// The cell a point reads, or `None` when it is off the grid (a regional
/// model's rectangle, a projected footprint, a satellite disk). On a regular
/// grid the rules are the shell probe's and the fragment shader's
/// (`web/src/features/probe/probe.ts::probeCell`).
pub fn probe_cell(grid: &Grid, longitude: f64, latitude: f64) -> Option<ProbeCell> {
    if !longitude.is_finite() || !latitude.is_finite() {
        return None;
    }
    match grid {
        Grid::Regular(regular) => probe_regular(regular, longitude, latitude),
        Grid::Lambert(lambert) => probe_lambert(lambert, longitude, latitude),
    }
}

fn probe_regular(grid: &RegularGrid, longitude: f64, latitude: f64) -> Option<ProbeCell> {
    if grid.width == 0
        || grid.height == 0
        || grid.longitude_step == 0.0
        || grid.latitude_step == 0.0
    {
        return None;
    }
    let delta = wrap(longitude - grid.first_longitude, 360.0);
    // `Math.round` rounds half toward +Infinity, not away from zero.
    let column = (delta / grid.longitude_step + 0.5).floor();
    let column = if grid.wraps {
        wrap(column, f64::from(grid.width))
    } else if column < 0.0 || column >= f64::from(grid.width) {
        return None;
    } else {
        column
    };
    let row = ((latitude - grid.first_latitude) / grid.latitude_step + 0.5).floor();
    let row = match grid.gaussian {
        Some(gaussian) => gaussian_row(grid, gaussian, row, latitude)?,
        None if row < 0.0 || row >= f64::from(grid.height) => return None,
        None => row as u32,
    };
    regular_cell(grid, column as u32, row)
}

/// The Gaussian row nearest `latitude`. `guess` is the row the equidistant
/// fields give, within a small fraction of a row of the true one, so its
/// neighbours settle it without building the latitude table. Past a grid edge
/// a point belongs to the edge row for half a row's spacing, as on a regular
/// grid, except that the whole Gaussian grid's outer rows own the polar caps.
fn gaussian_row(
    grid: &RegularGrid,
    gaussian: GaussianRows,
    guess: f64,
    latitude: f64,
) -> Option<u32> {
    if !(-90.0..=90.0).contains(&latitude) {
        return None;
    }
    let last = grid.height - 1;
    let centre = guess.clamp(0.0, f64::from(last)) as u32;
    let mut nearest = (centre, gaussian.latitude(centre)?);
    for row in [centre.saturating_sub(1), centre.saturating_add(1).min(last)] {
        let candidate = gaussian.latitude(row)?;
        if (latitude - candidate).abs() < (latitude - nearest.1).abs() {
            nearest = (row, candidate);
        }
    }
    let (row, centre_latitude) = nearest;
    let north = latitude > centre_latitude;
    let outer = (north && row == 0) || (!north && row == last);
    if !outer || gaussian.reaches_pole(row, north) {
        return Some(row);
    }
    let half_row = if last == 0 {
        (grid.latitude_step / 2.0).abs()
    } else {
        let inner = if row == 0 { 1 } else { last - 1 };
        (centre_latitude - gaussian.latitude(inner)?).abs() / 2.0
    };
    ((latitude - centre_latitude).abs() <= half_row).then_some(row)
}

fn probe_lambert(grid: &LambertGrid, longitude: f64, latitude: f64) -> Option<ProbeCell> {
    if !(-90.0..=90.0).contains(&latitude) {
        return None;
    }
    let (x, y) = grid.projection.forward_wrapped(longitude, latitude);
    let column = ((x - grid.x0) / grid.dx + 0.5).floor();
    let row = ((y - grid.y0) / grid.dy + 0.5).floor();
    // Written to refuse a NaN too: the far pole of a cone projects to infinity.
    if !(column >= 0.0
        && column < f64::from(grid.width)
        && row >= 0.0
        && row < f64::from(grid.height))
    {
        return None;
    }
    lambert_cell(grid, column as u32, row as u32)
}

/// A cell addressed by its indices, with its centre; `None` outside the grid.
/// The inverse of [`probe_cell`]: probing the centre returns the same cell.
pub fn grid_cell(grid: &Grid, column: u32, row: u32) -> Option<ProbeCell> {
    match grid {
        Grid::Regular(regular) => regular_cell(regular, column, row),
        Grid::Lambert(lambert) => lambert_cell(lambert, column, row),
    }
}

fn regular_cell(grid: &RegularGrid, column: u32, row: u32) -> Option<ProbeCell> {
    if column >= grid.width || row >= grid.height {
        return None;
    }
    let latitude = match grid.gaussian {
        Some(gaussian) => gaussian.latitude(row)?,
        None => grid.first_latitude + f64::from(row) * grid.latitude_step,
    };
    Some(ProbeCell {
        column,
        row,
        longitude: normalize_longitude(
            grid.first_longitude + f64::from(column) * grid.longitude_step,
        ),
        latitude,
    })
}

fn lambert_cell(grid: &LambertGrid, column: u32, row: u32) -> Option<ProbeCell> {
    if column >= grid.width || row >= grid.height {
        return None;
    }
    let (longitude, latitude) = grid.projection.inverse(
        grid.x0 + f64::from(column) * grid.dx,
        grid.y0 + f64::from(row) * grid.dy,
    );
    Some(ProbeCell {
        column,
        row,
        longitude: normalize_longitude(longitude),
        latitude,
    })
}

// -- quantisation --------------------------------------------------------------

/// A codebook: how a stored code maps back to a physical value
/// (`docs/bundle.md`, "Codebooks"). Its code keys are integers up to 65535;
/// which of them fit is the width of the array or container that holds them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Quantization {
    Linear {
        offset: f64,
        scale: f64,
        minimum_code: f64,
        maximum_code: f64,
        nodata_code: f64,
    },
    Log1p {
        trace: f64,
        scale: f64,
        maximum: f64,
        minimum_code: f64,
        maximum_code: f64,
        zero_code: f64,
        overflow_code: f64,
        nodata_code: f64,
    },
}

impl Quantization {
    /// The step a linear codebook quantises against, for a response's
    /// informational `quantization.step`.
    pub fn step(&self) -> Option<f64> {
        match self {
            Quantization::Linear { scale, .. } => Some(*scale),
            Quantization::Log1p { .. } => None,
        }
    }

    /// The codebook's no-data code.
    pub fn nodata_code(&self) -> f64 {
        match *self {
            Quantization::Linear { nodata_code, .. } | Quantization::Log1p { nodata_code, .. } => {
                nodata_code
            }
        }
    }

    /// Every code key the codebook names.
    pub(crate) fn codes(&self) -> Vec<f64> {
        match *self {
            Quantization::Linear {
                minimum_code,
                maximum_code,
                nodata_code,
                ..
            } => vec![minimum_code, maximum_code, nodata_code],
            Quantization::Log1p {
                minimum_code,
                maximum_code,
                zero_code,
                overflow_code,
                nodata_code,
                ..
            } => vec![
                minimum_code,
                maximum_code,
                zero_code,
                overflow_code,
                nodata_code,
            ],
        }
    }
}

/// Code → physical value, or `None` for a missing/overflow code
/// (`web/src/render/palettes.ts::decodeValue`, and the schema v3 block beside it).
pub fn decode_value(quantization: &Quantization, code: u16) -> Option<f64> {
    let code = f64::from(code);
    match *quantization {
        Quantization::Linear {
            offset,
            scale,
            maximum_code,
            nodata_code,
            ..
        } => {
            if code == nodata_code || code > maximum_code {
                None
            } else {
                Some(offset + code * scale)
            }
        }
        Quantization::Log1p {
            trace,
            scale,
            maximum,
            minimum_code,
            maximum_code,
            zero_code,
            overflow_code,
            nodata_code,
        } => {
            if code == nodata_code {
                return None;
            }
            if code == zero_code {
                return Some(0.0);
            }
            if code > overflow_code {
                return None;
            }
            let lo = (trace / scale).ln_1p();
            let hi = (maximum / scale).ln_1p();
            let unit = (code - minimum_code) / (maximum_code - minimum_code);
            Some(scale * (lo + unit * (hi - lo)).exp_m1())
        }
    }
}

pub(crate) fn parse_quantization(value: &Value) -> Result<Quantization, DecodeError> {
    let kind = value.get("type").and_then(|v| v.as_str());
    let number = |key: &str| -> Result<f64, DecodeError> {
        value
            .get(key)
            .and_then(|v| v.as_f64())
            .ok_or_else(|| err(format!("quantization {key} is invalid")))
    };
    // A code key is an integer a uint16 can hold; whether it also fits a
    // uint8 is the holding array's rule ([`check_codebook`]).
    let code = |key: &str| -> Result<f64, DecodeError> {
        number(key).and_then(|code| {
            if code.fract() == 0.0 && (0.0..=f64::from(u16::MAX)).contains(&code) {
                Ok(code)
            } else {
                Err(err(format!(
                    "quantization {key} is not a code in 0..=65535"
                )))
            }
        })
    };
    match kind {
        Some("linear") => Ok(Quantization::Linear {
            offset: number("offset")?,
            scale: number("scale")?,
            minimum_code: code("minimumCode")?,
            maximum_code: code("maximumCode")?,
            nodata_code: code("nodataCode")?,
        }),
        Some("log1p") => Ok(Quantization::Log1p {
            trace: number("trace")?,
            scale: number("scale")?,
            maximum: number("maximum")?,
            minimum_code: code("minimumCode")?,
            maximum_code: code("maximumCode")?,
            zero_code: code("zeroCode")?,
            overflow_code: code("overflowCode")?,
            nodata_code: code("nodataCode")?,
        }),
        _ => Err(err("unsupported bundle quantization")),
    }
}

// -- bundle metadata -----------------------------------------------------------

/// One variable in the group's metadata.
#[derive(Debug, Clone)]
pub struct VariableMetadata {
    pub numeric_id: u8,
    pub id: String,
    pub label: Option<String>,
    pub unit: Option<String>,
    pub quantization: Quantization,
}

/// The bundle metadata a store's group carries in `attributes.xue`, reduced to
/// what a reader needs: the grid, the materialized time axis and the variables
/// with their codebooks.
#[derive(Debug, Clone)]
pub struct BundleMetadata {
    pub schema_version: u8,
    pub run_time: Option<String>,
    pub unit_seconds: u32,
    pub offsets: Vec<u16>,
    pub grid: Grid,
    pub variables: Vec<VariableMetadata>,
}

/// Parse and validate a bundle metadata JSON document. Validation is the
/// container decoder's own (`crate::decode::metadata`), so the two readers
/// agree on what is a valid document; the geo and codebook fields the API
/// needs are read off the same object afterwards.
pub fn parse_bundle_metadata(text: &str) -> Result<BundleMetadata, DecodeError> {
    let validated = crate::decode::metadata::parse_metadata(text.as_bytes())?;
    let value: Value = serde_json::from_str(text).map_err(|_| err("metadata is not valid JSON"))?;
    let object = value
        .as_object()
        .ok_or_else(|| err("metadata must be a JSON object"))?;
    let variables = object
        .get("variables")
        .and_then(|v| v.as_array())
        .ok_or_else(|| err("metadata variables missing"))?;
    let mut parsed = Vec::with_capacity(variables.len());
    for variable in variables {
        let numeric_id = variable
            .get("numericId")
            .and_then(|v| v.as_u64())
            .filter(|&id| (1..=255).contains(&id))
            .ok_or_else(|| err("variable numericId is invalid"))?;
        let id = variable
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| err("variable id is invalid"))?;
        let quantization = parse_quantization(
            variable
                .get("quantization")
                .ok_or_else(|| err("variable quantization missing"))?,
        )?;
        parsed.push(VariableMetadata {
            numeric_id: numeric_id as u8,
            id: id.to_owned(),
            label: variable
                .get("label")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            unit: variable
                .get("unit")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            quantization,
        });
    }
    Ok(BundleMetadata {
        schema_version: validated.schema_version,
        run_time: object
            .get("runTime")
            .and_then(|v| v.as_str())
            .map(str::to_owned),
        unit_seconds: validated.unit_seconds,
        offsets: validated.offsets.clone(),
        grid: Grid::from_metadata(&value)?,
        variables: parsed,
    })
}

/// The `xue_profile` of a store holding one bundle, its metadata in
/// `attributes.xue`.
pub const PROFILE_SINGLE: u32 = 1;
/// The `xue_profile` of a shared store: every bundle of one resolution tier
/// in one group, each bundle's metadata under `attributes.xue_bundles[id]`.
pub const PROFILE_SHARED: u32 = 2;

/// A parsed group document, reduced to one bundle: the metadata, its compact
/// re-serialization, the profile version and, on a shared store, the id the
/// bundle was selected by.
#[derive(Debug, Clone)]
pub struct ZarrGroup {
    pub metadata: BundleMetadata,
    pub metadata_json: String,
    pub profile: u32,
    /// The bundle id selected out of a shared (profile 2) group; `None` on a
    /// single-bundle store, whose group does not name its bundle.
    pub bundle: Option<String>,
}

/// The profile's four branches (`docs/zarr-profile.md`): a bundle's grid
/// store, a radar's polar store, a river's network store and a run's column
/// store.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreKind {
    Grid,
    Polar,
    Network,
    Column,
}

/// The group attribute that names each branch. A grid store names it with
/// `xue` (one bundle) or `xue_bundles` (a shared store), never both.
const BRANCH_BLOCKS: [(&str, StoreKind); 5] = [
    ("xue", StoreKind::Grid),
    ("xue_bundles", StoreKind::Grid),
    ("xue_polar", StoreKind::Polar),
    ("xue_network", StoreKind::Network),
    ("xue_columns", StoreKind::Column),
];

/// A Zarr v3 group document's attributes, and the branch they declare: exactly
/// one of `xue`, `xue_bundles`, `xue_polar`, `xue_network` and `xue_columns` is
/// present, or the group is none of the profile's.
pub(crate) fn group_branch(
    text: &str,
) -> Result<(StoreKind, serde_json::Map<String, Value>), DecodeError> {
    let value: Value =
        serde_json::from_str(text).map_err(|_| err("group metadata is not valid JSON"))?;
    let (kind, attributes) = document_branch(&value)?;
    Ok((kind, attributes.clone()))
}

/// [`group_branch`] over a document already parsed.
pub(crate) fn document_branch(
    value: &Value,
) -> Result<(StoreKind, &serde_json::Map<String, Value>), DecodeError> {
    if value.get("zarr_format").and_then(|v| v.as_u64()) != Some(3)
        || value.get("node_type").and_then(|v| v.as_str()) != Some("group")
    {
        return Err(err("not a Zarr v3 group"));
    }
    let Some(Value::Object(attributes)) = value.get("attributes") else {
        return Err(err("group attributes missing"));
    };
    let mut present = BRANCH_BLOCKS
        .iter()
        .filter(|(key, _)| attributes.contains_key(*key))
        .map(|&(_, kind)| kind);
    match (present.next(), present.next()) {
        (Some(kind), None) => Ok((kind, attributes)),
        (None, _) => Err(err("group attributes carry no xue metadata block")),
        (Some(_), Some(_)) => Err(err(
            "group attributes carry more than one of xue, xue_bundles, xue_polar, xue_network and xue_columns",
        )),
    }
}

/// A branch block's `key`, which must be a non-empty string; `block_name`
/// names the block in the error.
pub(crate) fn nonempty_string(
    block: &serde_json::Map<String, Value>,
    block_name: &str,
    key: &str,
) -> Result<String, DecodeError> {
    block
        .get(key)
        .and_then(|v| v.as_str())
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| err(format!("{block_name} {key} must be a non-empty string")))
}

/// Which branch of the profile a store's group document declares.
pub fn store_kind(text: &str) -> Result<StoreKind, DecodeError> {
    group_branch(text).map(|(kind, _)| kind)
}

/// A grid store's attributes and its profile, held to the block that profile
/// carries: `xue` on profile 1, a non-empty `xue_bundles` object on profile 2.
/// Any other version is one this reader does not implement.
fn grid_group(text: &str) -> Result<(u32, serde_json::Map<String, Value>), DecodeError> {
    let (kind, attributes) = group_branch(text)?;
    if kind != StoreKind::Grid {
        return Err(err("group is not a grid store"));
    }
    let profile = attributes
        .get("xue_profile")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| err("group attributes carry no xue_profile version"))?;
    match profile {
        1 => {
            if !attributes.get("xue").is_some_and(Value::is_object) {
                return Err(err("group attributes carry no xue metadata block"));
            }
            Ok((PROFILE_SINGLE, attributes))
        }
        2 => {
            let held = attributes
                .get("xue_bundles")
                .and_then(|v| v.as_object())
                .ok_or_else(|| err("a profile 2 group carries no xue_bundles object"))?;
            if held.is_empty() {
                return Err(err("a profile 2 group's xue_bundles holds no bundle"));
            }
            Ok((PROFILE_SHARED, attributes))
        }
        other => Err(err(format!("xue_profile {other} is not implemented"))),
    }
}

/// One bundle's metadata block out of a grid store's attributes: `xue` on a
/// single-bundle store, whatever `bundle` says, since that group holds one
/// bundle and does not name it; `xue_bundles[bundle]` on a shared one, which
/// is refused without a bundle named, since nothing else in it says whose
/// metadata a reader would be holding.
fn group_block<'a>(
    attributes: &'a serde_json::Map<String, Value>,
    profile: u32,
    bundle: Option<&str>,
) -> Result<&'a Value, DecodeError> {
    if profile == PROFILE_SINGLE {
        return Ok(&attributes["xue"]);
    }
    let bundle = bundle.ok_or_else(|| {
        err("a shared (profile 2) group holds several bundles; open it by bundle id")
    })?;
    let metadata = attributes["xue_bundles"]
        .get(bundle)
        .ok_or_else(|| err(format!("shared group holds no bundle {bundle:?}")))?;
    if !metadata.is_object() {
        return Err(err(format!(
            "shared group's bundle {bundle:?} is not an object"
        )));
    }
    Ok(metadata)
}

fn group_of(
    metadata: &Value,
    profile: u32,
    bundle: Option<&str>,
) -> Result<ZarrGroup, DecodeError> {
    let metadata_json =
        serde_json::to_string(metadata).map_err(|_| err("xue metadata is not serializable"))?;
    let parsed = parse_bundle_metadata(&metadata_json)?;
    Ok(ZarrGroup {
        metadata: parsed,
        metadata_json,
        profile,
        bundle: bundle.map(str::to_owned),
    })
}

/// The root `zarr.json` of a single-bundle (profile 1) store
/// (`docs/zarr-profile.md`, "Attributes"). A shared store holds several
/// bundles and is refused here: open it with [`parse_group_metadata_for`].
pub fn parse_group_metadata(text: &str) -> Result<ZarrGroup, DecodeError> {
    let (profile, attributes) = grid_group(text)?;
    group_of(group_block(&attributes, profile, None)?, profile, None)
}

/// One bundle's view of a store's root `zarr.json`, whichever profile wrote
/// it: on a shared (profile 2) store, `attributes.xue_bundles[bundle]`; on a
/// single-bundle (profile 1) store, `attributes.xue`, with `bundle` ignored,
/// since that group holds one bundle and does not name it. A reader opens a
/// store by `(path, bundle id)` and the manifest entry gives it both.
pub fn parse_group_metadata_for(text: &str, bundle: &str) -> Result<ZarrGroup, DecodeError> {
    let (profile, attributes) = grid_group(text)?;
    let selected = (profile == PROFILE_SHARED).then_some(bundle);
    group_of(
        group_block(&attributes, profile, Some(bundle))?,
        profile,
        selected,
    )
}

/// The group document read no further than its envelope: the profile, and
/// the selected bundle's metadata block as compact JSON, selected as
/// [`parse_group_metadata_for`] selects it and refused without a bundle named
/// on a shared store. The block itself is not validated here. This is for a
/// reader that holds the block to the metadata rules with a validator of its
/// own, as the shell does; every other caller wants [`parse_group_metadata_for`].
///
/// The JSON keeps the document's key order only where `serde_json` keeps
/// insertion order (the `encoder` feature turns that on); otherwise the keys
/// come out sorted.
pub fn group_metadata_json(text: &str, bundle: Option<&str>) -> Result<(u32, String), DecodeError> {
    let (profile, attributes) = grid_group(text)?;
    let block = group_block(&attributes, profile, bundle)?;
    let metadata_json =
        serde_json::to_string(block).map_err(|_| err("xue metadata is not serializable"))?;
    Ok((profile, metadata_json))
}

/// The bundle ids a store's group holds: every key of `xue_bundles` on a
/// shared store, `None` on a single-bundle store, whose group does not name
/// its bundle. They come in the group's order only where `serde_json` keeps
/// insertion order (the `encoder` feature turns that on); otherwise sorted.
pub fn group_bundle_ids(text: &str) -> Result<Option<Vec<String>>, DecodeError> {
    let (profile, attributes) = grid_group(text)?;
    if profile == PROFILE_SINGLE {
        return Ok(None);
    }
    Ok(Some(
        attributes["xue_bundles"]
            .as_object()
            .map(|held| held.keys().cloned().collect())
            .unwrap_or_default(),
    ))
}

// -- array metadata ------------------------------------------------------------

/// Where a shard's index sits within the object.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexLocation {
    Start,
    End,
}

/// The code width a variable array declares in `data_type`. Every map,
/// column and network array is `uint8`; a series store's widened variable is
/// `uint16`, little-endian on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataType {
    U8,
    U16,
}

impl DataType {
    /// The `data_type` string a document spells it with.
    pub fn name(self) -> &'static str {
        match self {
            DataType::U8 => "uint8",
            DataType::U16 => "uint16",
        }
    }

    /// The largest code the type holds.
    pub fn max_code(self) -> u16 {
        match self {
            DataType::U8 => u16::from(u8::MAX),
            DataType::U16 => u16::MAX,
        }
    }

    fn from_name(name: &str) -> Option<DataType> {
        match name {
            "uint8" => Some(DataType::U8),
            "uint16" => Some(DataType::U16),
            _ => None,
        }
    }
}

/// How one variable's array is cut (`docs/zarr-profile.md`, "Array
/// metadata"). `time_chunk`, `tile_height` and `tile_width` are the inner
/// chunk; `shard_frames` is the outer chunk's time extent, a positive multiple
/// of the time chunk, and `shard_tile_rows` its extent in tile rows: all of
/// them, or fewer where the array is cut into bands of rows.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArrayLayout {
    pub frame_count: u32,
    pub height: u32,
    pub width: u32,
    pub time_chunk: u32,
    pub tile_height: u32,
    pub tile_width: u32,
    pub tile_rows: u32,
    pub tile_columns: u32,
    pub tile_count: u32,
    pub time_chunks: u32,
    pub shard_frames: u32,
    pub shard_tile_rows: u32,
    /// Bands of rows the grid is cut into: one where a shard spans it.
    pub shard_bands: u32,
    /// Shards of the array, over the axis and the bands.
    pub shard_count: u32,
    pub chunks_per_shard: u32,
    pub delta: bool,
    pub index_location: IndexLocation,
    pub data_type: DataType,
    pub fill_value: u16,
}

fn positive_ints(value: &Value, count: usize, what: &str) -> Result<Vec<u64>, DecodeError> {
    let list = value
        .as_array()
        .filter(|list| list.len() == count)
        .ok_or_else(|| err(format!("{what} must list {count} entries")))?;
    let mut out = Vec::with_capacity(count);
    for item in list {
        let number = item
            .as_u64()
            .filter(|&number| number > 0)
            .ok_or_else(|| err(format!("{what} must be positive integers")))?;
        out.push(number);
    }
    Ok(out)
}

fn codec_names(value: &Value, what: &str) -> Result<Vec<String>, DecodeError> {
    let list = value
        .as_array()
        .ok_or_else(|| err(format!("{what} must be a list")))?;
    let mut names = Vec::with_capacity(list.len());
    for item in list {
        let name = item
            .as_object()
            .and_then(|codec| codec.get("name"))
            .and_then(|name| name.as_str())
            .ok_or_else(|| err(format!("{what} entry is not an object")))?;
        names.push(name.to_owned());
    }
    Ok(names)
}

/// The fields every sharded array of the profile shares — a grid
/// variable, a network store's `streamflow`, a column store's array — once the
/// document is held to the codec rules: a regular chunk grid, the default key encoding, exactly one
/// `sharding_indexed` codec, an inner chain of `[bytes, zstd]` or
/// `[xue.delta{axis: 0}, bytes, zstd]`, index codecs `[bytes, crc32c]`
/// little-endian at the `start` or `end`, and a fill value the data type
/// holds. The shapes are checked for their rank and for being positive; how
/// they relate is each branch's own rule.
#[derive(Debug, Clone)]
pub(crate) struct ShardedArray {
    pub(crate) value: Value,
    pub(crate) shape: Vec<u64>,
    pub(crate) shard_shape: Vec<u64>,
    pub(crate) inner_shape: Vec<u64>,
    pub(crate) delta: bool,
    pub(crate) index_location: IndexLocation,
    pub(crate) data_type: DataType,
    pub(crate) fill_value: u16,
}

/// A `uint8` sharded array: what the network and column branches hold.
pub(crate) fn parse_sharded_array(text: &str, rank: usize) -> Result<ShardedArray, DecodeError> {
    let value: Value =
        serde_json::from_str(text).map_err(|_| err("array metadata is not valid JSON"))?;
    sharded_array(value, rank)
}

/// [`parse_sharded_array`] over a document already parsed, as one out of a
/// group's consolidated metadata is.
pub(crate) fn sharded_array(value: Value, rank: usize) -> Result<ShardedArray, DecodeError> {
    sharded_array_of(value, rank, &[DataType::U8])
}

/// A sharded array of one of the `widths` named.
pub(crate) fn sharded_array_of(
    value: Value,
    rank: usize,
    widths: &[DataType],
) -> Result<ShardedArray, DecodeError> {
    if value.get("zarr_format").and_then(|v| v.as_u64()) != Some(3)
        || value.get("node_type").and_then(|v| v.as_str()) != Some("array")
    {
        return Err(err("not a Zarr v3 array"));
    }
    let data_type = value
        .get("data_type")
        .and_then(|v| v.as_str())
        .and_then(DataType::from_name)
        .filter(|data_type| widths.contains(data_type))
        .ok_or_else(|| {
            let names: Vec<&str> = widths.iter().map(|width| width.name()).collect();
            err(format!("array data type must be {}", names.join(" or ")))
        })?;
    let shape = positive_ints(
        value
            .get("shape")
            .ok_or_else(|| err("array shape missing"))?,
        rank,
        "array shape",
    )?;
    let chunk_grid = value
        .get("chunk_grid")
        .and_then(|v| v.as_object())
        .ok_or_else(|| err("chunk grid missing"))?;
    if chunk_grid.get("name").and_then(|v| v.as_str()) != Some("regular") {
        return Err(err("chunk grid must be regular"));
    }
    let shard_shape = positive_ints(
        chunk_grid
            .get("configuration")
            .and_then(|v| v.get("chunk_shape"))
            .ok_or_else(|| err("chunk shape missing"))?,
        rank,
        "chunk shape",
    )?;
    let key_encoding = value
        .get("chunk_key_encoding")
        .and_then(|v| v.as_object())
        .ok_or_else(|| err("chunk key encoding missing"))?;
    if key_encoding.get("name").and_then(|v| v.as_str()) != Some("default") {
        return Err(err("chunk key encoding must be default"));
    }
    // A configuration is optional and so is its separator, but one that is
    // present must say `/`: anything else names objects this reader never
    // asks for.
    match key_encoding.get("configuration") {
        None => {}
        Some(Value::Object(configuration)) => match configuration.get("separator") {
            None => {}
            Some(Value::String(separator)) if separator == "/" => {}
            Some(_) => return Err(err("chunk key separator must be /")),
        },
        Some(_) => return Err(err("chunk key encoding configuration is not an object")),
    }
    let fill_value = value
        .get("fill_value")
        .and_then(|v| v.as_u64())
        .filter(|&fill| fill <= u64::from(data_type.max_code()))
        .ok_or_else(|| err(format!("fill value must be a {} code", data_type.name())))?;

    let outer = codec_names(
        value.get("codecs").ok_or_else(|| err("codecs missing"))?,
        "codecs",
    )?;
    if outer != ["sharding_indexed"] {
        return Err(err("array must carry exactly one sharding_indexed codec"));
    }
    let sharding = value
        .get("codecs")
        .and_then(|v| v.as_array())
        .and_then(|list| list.first())
        .and_then(|codec| codec.get("configuration"))
        .and_then(|v| v.as_object())
        .ok_or_else(|| err("sharding configuration missing"))?;
    let inner_shape = positive_ints(
        sharding
            .get("chunk_shape")
            .ok_or_else(|| err("inner chunk shape missing"))?,
        rank,
        "inner chunk shape",
    )?;
    let inner = codec_names(
        sharding
            .get("codecs")
            .ok_or_else(|| err("inner codecs missing"))?,
        "inner codecs",
    )?;
    let inner_names: Vec<&str> = inner.iter().map(String::as_str).collect();
    let bytes_codec = sharding
        .get("codecs")
        .and_then(|v| v.as_array())
        .and_then(|list| {
            list.iter()
                .find(|codec| codec.get("name").and_then(|v| v.as_str()) == Some("bytes"))
        });
    // Codes wider than a byte are little-endian and must say so; a uint8
    // array's `bytes` carries no configuration, and one that is there must
    // say little-endian too.
    match bytes_codec.and_then(|codec| codec.get("configuration")) {
        None if data_type == DataType::U8 => {}
        None => return Err(err("a uint16 array's bytes codec must say endian little")),
        Some(configuration) => {
            if configuration.get("endian").and_then(|v| v.as_str()) != Some("little") {
                return Err(err("array bytes codec must be little-endian"));
            }
        }
    }
    let delta = if inner_names == [DELTA_CODEC, "bytes", "zstd"] {
        let axis = sharding
            .get("codecs")
            .and_then(|v| v.as_array())
            .and_then(|list| list.first())
            .and_then(|codec| codec.get("configuration"))
            .and_then(|v| v.get("axis"))
            .and_then(|v| v.as_u64());
        if axis != Some(0) {
            return Err(err("xue.delta must run along axis 0"));
        }
        true
    } else if inner_names == ["bytes", "zstd"] {
        false
    } else {
        return Err(err("inner codec chain is not one this profile reads"));
    };
    let index = codec_names(
        sharding
            .get("index_codecs")
            .ok_or_else(|| err("index codecs missing"))?,
        "index codecs",
    )?;
    if index != ["bytes", "crc32c"] {
        return Err(err("index codecs must be [bytes, crc32c]"));
    }
    // Little-endian is the `bytes` codec's default only where it carries no
    // configuration at all; one that is there has to say so.
    let little = match sharding
        .get("index_codecs")
        .and_then(|v| v.as_array())
        .and_then(|list| list.first())
        .and_then(|codec| codec.get("configuration"))
    {
        None => true,
        Some(configuration) => {
            configuration.get("endian").and_then(|v| v.as_str()) == Some("little")
        }
    };
    if !little {
        return Err(err("shard index must be little-endian"));
    }
    let index_location = match sharding.get("index_location") {
        None | Some(Value::Null) => IndexLocation::End,
        Some(Value::String(location)) if location == "start" => IndexLocation::Start,
        Some(Value::String(location)) if location == "end" => IndexLocation::End,
        Some(other) => return Err(err(format!("unknown index location {other}"))),
    };
    Ok(ShardedArray {
        value,
        shape,
        shard_shape,
        inner_shape,
        delta,
        index_location,
        data_type,
        // Bounded by the data type above.
        fill_value: fill_value as u16,
    })
}

/// A variable array's document: how the array is cut, and the bundle it says
/// it belongs to.
#[derive(Debug, Clone, PartialEq)]
pub struct ArrayDocument {
    pub layout: ArrayLayout,
    /// `attributes.xue.bundle`, which a shared store's arrays carry; `None`
    /// where the array declares none.
    pub bundle: Option<String>,
}

/// The array's `zarr.json`, held to the profile: `uint8` (or `uint16`, a
/// series store's widened variable), three dimensions, a regular chunk grid,
/// exactly one `sharding_indexed` codec, an inner chain of `[bytes, zstd]` or
/// `[xue.delta{axis: 0}, bytes, zstd]`, index codecs `[bytes, crc32c]`
/// little-endian, and an outer chunk of whole time chunks of whole tiles.
/// Where the array carries its variable's codebook
/// (`attributes.xue.variable.quantization`) it is held to [`check_codebook`];
/// a `uint16` array must carry one.
pub fn parse_array_metadata(text: &str) -> Result<ArrayLayout, DecodeError> {
    parse_array_document(text).map(|document| document.layout)
}

/// [`parse_array_metadata`], with the bundle the array names.
///
/// Every size a reader later allocates from is bounded here: a plane and an
/// inner chunk by the container's own limit on a decoded plane, and a shard's
/// index by the same limit in bytes.
pub fn parse_array_document(text: &str) -> Result<ArrayDocument, DecodeError> {
    let ShardedArray {
        value,
        shape,
        shard_shape,
        inner_shape,
        delta,
        index_location,
        data_type,
        fill_value,
    } = sharded_array_of(
        serde_json::from_str(text).map_err(|_| err("array metadata is not valid JSON"))?,
        3,
        &[DataType::U8, DataType::U16],
    )?;
    let [frames, height, width] = [shape[0], shape[1], shape[2]];
    let [time_chunk, tile_height, tile_width] = [inner_shape[0], inner_shape[1], inner_shape[2]];
    let within = |cells: Option<u64>| cells.is_some_and(|cells| cells <= MAX_PLANE_LENGTH);
    let shard_frames = shard_shape[0];
    if frames.max(shard_frames) > u64::from(u32::MAX) || !within(height.checked_mul(width)) {
        return Err(err("array shape exceeds the decoded size limit"));
    }
    if !within(
        tile_height
            .checked_mul(tile_width)
            .and_then(|cells| cells.checked_mul(time_chunk)),
    ) {
        return Err(err("inner chunk exceeds the decoded size limit"));
    }
    // Bounded above: a tile is at least one cell, so there are no more tiles
    // along an axis than cells.
    let tile_rows = height.div_ceil(tile_height);
    let tile_columns = width.div_ceil(tile_width);
    let tile_count = tile_rows * tile_columns;
    let shard_tile_rows = shard_shape[1] / tile_height;
    if shard_frames % time_chunk != 0
        || shard_shape[1] % tile_height != 0
        || shard_tile_rows > tile_rows
        || shard_shape[2] != tile_columns * tile_width
    {
        return Err(err("outer chunk must be whole time chunks of whole tiles"));
    }
    // At least one tile row: the shape is positive and a whole number of them.
    let shard_bands = tile_rows.div_ceil(shard_tile_rows);
    let shard_count = frames
        .div_ceil(shard_frames)
        .checked_mul(shard_bands)
        .filter(|&count| count <= u64::from(u32::MAX))
        .ok_or_else(|| err("array has too many shards"))?;
    let chunks_per_shard = (shard_frames / time_chunk)
        .checked_mul(shard_tile_rows * tile_columns)
        .filter(|&count| count.saturating_mul(INDEX_ENTRY_BYTES as u64) <= MAX_PLANE_LENGTH)
        .ok_or_else(|| err("shard index exceeds the decoded size limit"))?;
    // Every value below is under one of the limits above, or counts
    // something one of them bounds.
    let layout = ArrayLayout {
        frame_count: frames as u32,
        height: height as u32,
        width: width as u32,
        time_chunk: time_chunk as u32,
        tile_height: tile_height as u32,
        tile_width: tile_width as u32,
        tile_rows: tile_rows as u32,
        tile_columns: tile_columns as u32,
        tile_count: tile_count as u32,
        time_chunks: frames.div_ceil(time_chunk) as u32,
        shard_frames: shard_frames as u32,
        shard_tile_rows: shard_tile_rows as u32,
        shard_bands: shard_bands as u32,
        shard_count: shard_count as u32,
        chunks_per_shard: chunks_per_shard as u32,
        delta,
        index_location,
        data_type,
        fill_value,
    };
    match array_codebook(&value)? {
        Some(quantization) => check_codebook(&layout, &quantization)?,
        None if data_type == DataType::U16 => {
            return Err(err("a uint16 array must carry its variable's quantization"))
        }
        None => {}
    }
    Ok(ArrayDocument {
        layout,
        bundle: array_bundle(&value)?,
    })
}

/// `attributes.xue.variable.quantization`, where an array carries one.
fn array_codebook(array: &Value) -> Result<Option<Quantization>, DecodeError> {
    array
        .get("attributes")
        .and_then(|attributes| attributes.get("xue"))
        .and_then(|xue| xue.get("variable"))
        .and_then(|variable| variable.get("quantization"))
        .map(parse_quantization)
        .transpose()
}

/// Hold a codebook to the array whose codes it reads: the array's fill value
/// is the codebook's `nodataCode`, and every code key fits the array's data
/// type. A reader dequantizing an array with metadata held elsewhere (the
/// group's) checks that block against the array with this.
pub fn check_codebook(
    layout: &ArrayLayout,
    quantization: &Quantization,
) -> Result<(), DecodeError> {
    if quantization.nodata_code() != f64::from(layout.fill_value) {
        return Err(err("array fill_value must be the codebook's nodataCode"));
    }
    let max = f64::from(layout.data_type.max_code());
    if quantization.codes().into_iter().any(|code| code > max) {
        return Err(err(format!(
            "a codebook on a {} array names a code past {max}",
            layout.data_type.name()
        )));
    }
    Ok(())
}

/// `attributes.xue.bundle`, where an array carries one. Anything else in the
/// attributes is informational and left alone.
fn array_bundle(array: &Value) -> Result<Option<String>, DecodeError> {
    let Some(bundle) = array
        .get("attributes")
        .and_then(|attributes| attributes.get("xue"))
        .and_then(|xue| xue.get("bundle"))
    else {
        return Ok(None);
    };
    match bundle.as_str() {
        Some(id) if !id.is_empty() => Ok(Some(id.to_owned())),
        _ => Err(err("array attributes name no bundle id")),
    }
}

// -- shard index ---------------------------------------------------------------

/// The CRC-32C (Castagnoli) checksum the `crc32c` codec puts over a shard
/// index — a different polynomial from the container's CRC-32/IEEE.
pub fn crc32c(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0x82f6_3b78 & mask);
        }
    }
    !crc
}

/// The byte length of a shard's index: one pair per inner chunk plus the
/// checksum.
pub fn shard_index_length(chunk_count: usize) -> usize {
    INDEX_ENTRY_BYTES * chunk_count + INDEX_CHECKSUM_BYTES
}

/// One inner chunk's byte span within its shard.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShardIndexEntry {
    pub offset: u64,
    pub length: u64,
}

/// The `(offset, nbytes)` pairs of one shard, CRC-32C verified. `None` marks an
/// inner chunk the shard never held — the all-ones sentinel — which reads as
/// the fill value. `bytes` is exactly the index.
pub fn parse_shard_index(
    bytes: &[u8],
    chunk_count: usize,
) -> Result<Vec<Option<ShardIndexEntry>>, DecodeError> {
    let expected = shard_index_length(chunk_count);
    if bytes.len() != expected {
        return Err(err(format!(
            "shard index is {} bytes, not {expected}",
            bytes.len()
        )));
    }
    let entries = &bytes[..INDEX_ENTRY_BYTES * chunk_count];
    let checksum = u32::from_le_bytes(
        bytes[INDEX_ENTRY_BYTES * chunk_count..]
            .try_into()
            .map_err(|_| err("shard index checksum is malformed"))?,
    );
    if checksum != crc32c(entries) {
        return Err(err("shard index CRC-32C mismatch"));
    }
    let mut index = Vec::with_capacity(chunk_count);
    for position in 0..chunk_count {
        let pair = &entries[position * INDEX_ENTRY_BYTES..][..INDEX_ENTRY_BYTES];
        let offset = u64::from_le_bytes(pair[..8].try_into().unwrap());
        let length = u64::from_le_bytes(pair[8..].try_into().unwrap());
        if offset == u64::MAX && length == u64::MAX {
            index.push(None);
            continue;
        }
        if offset > MAX_SAFE_INTEGER || length > MAX_SAFE_INTEGER {
            return Err(err("shard index entry exceeds the safe integer range"));
        }
        if length == 0 {
            return Err(err("shard index names an empty chunk"));
        }
        index.push(Some(ShardIndexEntry { offset, length }));
    }
    Ok(index)
}

// -- geometry ------------------------------------------------------------------

/// The object holding shard `s` of a variable's array: the default chunk key
/// encoding. Shards are numbered along the axis and, within it, band of rows
/// by band of rows; the column dimension is at chunk 0 because a shard spans
/// the grid's whole width.
pub fn shard_path(layout: &ArrayLayout, variable_id: &str, shard: u32) -> String {
    let (along_axis, band) = (shard / layout.shard_bands, shard % layout.shard_bands);
    format!("{variable_id}/c/{along_axis}/{band}/0")
}

/// Which shard holds a tile of a time chunk, and the inner chunk's position
/// in that shard's index (row-major over the shard's chunk grid). The caller
/// has held both to the array.
pub fn shard_of(layout: &ArrayLayout, time_chunk: u32, tile: u32) -> (u32, u32) {
    let per_shard = layout.shard_frames / layout.time_chunk;
    let tiles_per_band = layout.shard_tile_rows * layout.tile_columns;
    (
        (time_chunk / per_shard) * layout.shard_bands + tile / tiles_per_band,
        (time_chunk % per_shard) * tiles_per_band + tile % tiles_per_band,
    )
}

impl ArrayLayout {
    /// The grid's tiling, the container's arithmetic over the same cells.
    /// Built from the parsed fields directly: a store's chunk may exceed a
    /// small grid, which `TileGeometry::new` refuses for a container.
    pub fn tiles(&self) -> TileGeometry {
        TileGeometry {
            width: self.width,
            height: self.height,
            tile_width: self.tile_width,
            tile_height: self.tile_height,
        }
    }
}

/// The row and column a tile starts at.
pub fn tile_origin(layout: &ArrayLayout, tile: u32) -> (u32, u32) {
    layout.tiles().origin(tile)
}

/// A tile's clipped shape: what of it lies inside the grid.
pub fn tile_shape(layout: &ArrayLayout, tile: u32) -> (u32, u32) {
    layout.tiles().shape(tile)
}

/// The tile a cell falls in.
pub fn tile_of(layout: &ArrayLayout, row: u32, column: u32) -> Result<u32, DecodeError> {
    layout.tiles().tile_of(row, column)
}

/// How many of a time chunk's frames lie on the axis: fewer than the chunk
/// shape on the last one, none past it.
pub fn frames_in_time_chunk(layout: &ArrayLayout, time_chunk: u32) -> u32 {
    let first = u64::from(time_chunk) * u64::from(layout.time_chunk);
    u64::from(layout.frame_count)
        .saturating_sub(first)
        .min(u64::from(layout.time_chunk)) as u32
}

/// The predictor an inner chunk of this array decodes with.
pub fn chunk_predictor(layout: &ArrayLayout) -> Predictor {
    Predictor::for_chunk(layout.delta)
}

/// One inner chunk's payload decoded to codes at the full inner shape,
/// `time_chunk × tile_height × tile_width`, padding included: the container's
/// chunk path, with the Zstandard frame's content checksum required. Codes
/// come out as `u16` whatever the array's width, so a series reader reads
/// both widths through one path.
pub fn decode_inner_chunk(layout: &ArrayLayout, payload: &[u8]) -> Result<Vec<u16>, DecodeError> {
    let (frames, height, width, predictor) = (
        layout.time_chunk,
        layout.tile_height,
        layout.tile_width,
        chunk_predictor(layout),
    );
    match layout.data_type {
        DataType::U8 => Ok(
            crate::decode_chunk(payload, frames, height, width, predictor)?
                .into_iter()
                .map(u16::from)
                .collect(),
        ),
        DataType::U16 => crate::decode_chunk_u16(payload, frames, height, width, predictor),
    }
}

/// A map frame is a plane of bytes, which only a `uint8` array fills.
fn require_map_array(layout: &ArrayLayout) -> Result<(), DecodeError> {
    match layout.data_type {
        DataType::U8 => Ok(()),
        DataType::U16 => Err(err(
            "a uint16 array is a series array: read it as a series, not as map frames",
        )),
    }
}

/// [`decode_inner_chunk`] for a map frame: the bytes of a `uint8` array's
/// chunk, refused on a `uint16` one.
pub fn decode_frame_chunk(layout: &ArrayLayout, payload: &[u8]) -> Result<Vec<u8>, DecodeError> {
    require_map_array(layout)?;
    crate::decode_chunk(
        payload,
        layout.time_chunk,
        layout.tile_height,
        layout.tile_width,
        chunk_predictor(layout),
    )
}

/// Copy frame `frame_in_chunk` of one decoded inner chunk into a plane of
/// `height × width` codes, trimming the padding past the grid's edge. `chunk`
/// is `None` for a chunk the shard never held, which is the fill value
/// throughout. `chunk` is [`decode_frame_chunk`]'s; a `uint16` array has no
/// map frame and is refused.
pub fn place_tile(
    plane: &mut [u8],
    layout: &ArrayLayout,
    tile: u32,
    chunk: Option<&[u8]>,
    frame_in_chunk: u32,
) -> Result<(), DecodeError> {
    require_map_array(layout)?;
    // Bounded by the data type, which the check above holds to uint8.
    let fill = layout.fill_value as u8;
    let stride = layout.tile_height as usize * layout.tile_width as usize;
    if plane.len() != layout.height as usize * layout.width as usize {
        return Err(err("plane buffer does not fit the grid"));
    }
    if tile >= layout.tile_count || frame_in_chunk >= layout.time_chunk {
        return Err(err("tile or frame is outside the inner chunk grid"));
    }
    if chunk.is_some_and(|chunk| chunk.len() != stride * layout.time_chunk as usize) {
        return Err(err("decoded chunk does not fit the inner chunk shape"));
    }
    let (origin_row, origin_column) = tile_origin(layout, tile);
    let (rows, columns) = tile_shape(layout, tile);
    let columns = columns as usize;
    for row in 0..rows as usize {
        let target = (origin_row as usize + row) * layout.width as usize + origin_column as usize;
        let cells = &mut plane[target..target + columns];
        match chunk {
            None => cells.fill(fill),
            Some(chunk) => {
                let source = frame_in_chunk as usize * stride + row * layout.tile_width as usize;
                cells.copy_from_slice(&chunk[source..source + columns]);
            }
        }
    }
    Ok(())
}

/// A cell's place in the inner chunk grid: the tile it falls in, and its
/// offset within one frame of that tile's decoded chunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TileCell {
    pub tile: u32,
    pub offset: usize,
}

/// Where a grid cell sits in its tile's chunks.
pub fn tile_cell(layout: &ArrayLayout, row: u32, column: u32) -> Result<TileCell, DecodeError> {
    let tile = tile_of(layout, row, column)?;
    let (origin_row, origin_column) = tile_origin(layout, tile);
    Ok(TileCell {
        tile,
        offset: (row - origin_row) as usize * layout.tile_width as usize
            + (column - origin_column) as usize,
    })
}

impl TileCell {
    /// The cell's code on frame `frame_in_chunk` of its tile's decoded chunk
    /// ([`decode_inner_chunk`]).
    pub fn code(
        &self,
        layout: &ArrayLayout,
        chunk: &[u16],
        frame_in_chunk: u32,
    ) -> Result<u16, DecodeError> {
        let stride = layout.tile_height as usize * layout.tile_width as usize;
        if frame_in_chunk >= layout.time_chunk {
            return Err(err("frame is outside the time chunk"));
        }
        chunk
            .get(frame_in_chunk as usize * stride + self.offset)
            .copied()
            .ok_or_else(|| err("decoded chunk does not fit the inner chunk shape"))
    }
}

/// One cell's code on every frame of the axis, in axis order. `chunks` holds
/// the payload of the cell's tile ([`tile_cell`]) in each time chunk, in
/// order, `None` for a chunk the shard never held, which reads as the fill
/// value. Each chunk is decoded and let go: a series touches every one once.
/// Codes come out as `u16` for either width.
pub fn series_from_chunks<'a>(
    layout: &ArrayLayout,
    row: u32,
    column: u32,
    chunks: impl IntoIterator<Item = Option<&'a [u8]>>,
) -> Result<Vec<u16>, DecodeError> {
    let cell = tile_cell(layout, row, column)?;
    // Grown as chunks arrive, never sized from the frame count alone.
    let mut series = Vec::new();
    let mut time_chunk = 0u32;
    for payload in chunks {
        if time_chunk >= layout.time_chunks {
            return Err(err("a series takes one chunk per time chunk"));
        }
        let frames = frames_in_time_chunk(layout, time_chunk);
        match payload {
            None => series.extend(std::iter::repeat_n(layout.fill_value, frames as usize)),
            Some(payload) => {
                let chunk = decode_inner_chunk(layout, payload)?;
                for frame in 0..frames {
                    series.push(cell.code(layout, &chunk, frame)?);
                }
            }
        }
        time_chunk += 1;
    }
    if time_chunk != layout.time_chunks {
        return Err(err("a series takes one chunk per time chunk"));
    }
    Ok(series)
}

// -- time ----------------------------------------------------------------------

/// Parse an ISO 8601 instant to milliseconds since the Unix epoch, without a
/// date library: the same arithmetic `Date.parse` does for the forms the
/// pipeline emits.
pub fn parse_iso(text: &str) -> Option<f64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let digit = |start: usize, len: usize| -> Option<i64> {
        let part = text.get(start..start + len)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())?
    };
    let year = digit(0, 4)?;
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let month = digit(5, 2)?;
    let day = digit(8, 2)?;
    let separator = bytes[10];
    if separator != b'T' && separator != b't' && separator != b' ' {
        return None;
    }
    let hour = digit(11, 2)?;
    if bytes[13] != b':' {
        return None;
    }
    let minute = digit(14, 2)?;
    let mut index = 16;
    let mut second = 0i64;
    if bytes.get(16) == Some(&b':') {
        second = digit(17, 2)?;
        index = 19;
    }
    let mut millis = 0i64;
    if bytes.get(index) == Some(&b'.') {
        let start = index + 1;
        let mut end = start;
        while end < bytes.len() && bytes[end].is_ascii_digit() {
            end += 1;
        }
        let digits = &text[start..end];
        let scale = 10i64.pow((3 - digits.len().min(3)) as u32);
        let value: i64 = digits.get(..digits.len().min(3))?.parse().ok()?;
        millis = value * scale;
        index = end;
    }
    // The numeric spelling (`2026-09-25T06:00:00Z`) is what the pipeline
    // publishes; the offset forms are accepted too.
    let offset_minutes = match bytes.get(index) {
        None | Some(b'Z') | Some(b'z') => 0i64,
        Some(b'+') | Some(b'-') => {
            let sign = if bytes[index] == b'+' { 1 } else { -1 };
            let oh = digit(index + 1, 2)?;
            if bytes.get(index + 3) != Some(&b':') {
                return None;
            }
            let om = digit(index + 4, 2)?;
            sign * (oh * 60 + om)
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day)?;
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second - offset_minutes * 60;
    Some((seconds * 1000 + millis) as f64)
}

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant's
/// `days_from_civil`).
fn days_from_civil(year: i64, month: i64, day: i64) -> Option<i64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    Some(era * 146_097 + day_of_era - 719_468)
}

/// A run directory under the data root. Accepts the STAC Item id form with a
/// 4-digit round (`mrms.2026092509.1455` → `mrms.2026092509/1455`), the run
/// directory itself (`mrms.2026092509/1455`), or a plain run id
/// (`gfs.2026092506`). `None` is a spelling no run directory may take.
pub fn run_directory(run: &str) -> Option<String> {
    let valid = !run.is_empty()
        && run
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'/' | b'-'));
    if !valid {
        return None;
    }
    // No empty or all-dot path segment: `run=../x` is not a run directory, and
    // a run never has a `//`.
    if run
        .split('/')
        .any(|segment| segment.is_empty() || segment.bytes().all(|byte| byte == b'.'))
    {
        return None;
    }
    if run.contains('/') {
        return Some(run.to_owned());
    }
    let parts: Vec<&str> = run.split('.').collect();
    let last = parts.last().copied().unwrap_or_default();
    if parts.len() >= 2 && last.len() == 4 && last.bytes().all(|byte| byte.is_ascii_digit()) {
        Some(format!("{}/{}", parts[..parts.len() - 1].join("."), last))
    } else {
        Some(run.to_owned())
    }
}

/// Frame indices to read: all of them, or the one nearest the requested valid
/// time. `run_time` settles where offset 0 sits; without it the axis starts at
/// the epoch, as the shell's probe does.
pub fn frame_indices(
    offsets: &[u16],
    unit_seconds: u32,
    run_time: Option<&str>,
    time: Option<&str>,
) -> Result<Vec<u32>, DecodeError> {
    let Some(time) = time else {
        return Ok((0..offsets.len() as u32).collect());
    };
    let target =
        parse_iso(time).ok_or_else(|| err(format!("time must be ISO 8601, got {time}")))?;
    let run_ms = run_time.and_then(parse_iso).unwrap_or(0.0);
    let unit_ms = f64::from(unit_seconds) * 1000.0;
    let mut best = 0usize;
    let mut best_distance = f64::INFINITY;
    for (index, &offset) in offsets.iter().enumerate() {
        let distance = (run_ms + f64::from(offset) * unit_ms - target).abs();
        if distance < best_distance {
            best_distance = distance;
            best = index;
        }
    }
    Ok(vec![best as u32])
}

/// The ISO 8601 instants of the selected frames.
pub fn axis_times(
    offsets: &[u16],
    unit_seconds: u32,
    run_time: Option<&str>,
    indices: &[u32],
) -> Vec<String> {
    let run_ms = run_time.and_then(parse_iso).unwrap_or(0.0);
    let unit_ms = f64::from(unit_seconds) * 1000.0;
    indices
        .iter()
        .map(|&index| {
            let offset = offsets.get(index as usize).copied().unwrap_or_default();
            format_iso_millis(run_ms + f64::from(offset) * unit_ms)
        })
        .collect()
}

/// Format milliseconds since the Unix epoch as `YYYY-MM-DDTHH:MM:SS.sssZ`, the
/// spelling `Date#toISOString` produces.
pub fn format_iso_millis(millis: f64) -> String {
    let total = millis.floor() as i64;
    let seconds = total.div_euclid(1000);
    let millis_part = total.rem_euclid(1000);
    let days = seconds.div_euclid(86_400);
    let time = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let (hour, minute, second) = (time / 3600, (time % 3600) / 60, time % 60);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis_part:03}Z")
}

/// The inverse of [`days_from_civil`].
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn array_document(overrides: impl FnOnce(&mut Value)) -> String {
        let mut document = json!({
            "zarr_format": 3,
            "node_type": "array",
            "shape": [121, 73, 144],
            "data_type": "uint8",
            "chunk_grid": {"name": "regular", "configuration": {"chunk_shape": [126, 80, 144]}},
            "chunk_key_encoding": {"name": "default"},
            "fill_value": 255,
            "codecs": [{
                "name": "sharding_indexed",
                "configuration": {
                    "chunk_shape": [6, 16, 16],
                    "codecs": [{"name": "bytes"}, {"name": "zstd", "configuration": {"level": 15, "checksum": true}}],
                    "index_codecs": [{"name": "bytes", "configuration": {"endian": "little"}}, {"name": "crc32c"}],
                    "index_location": "end"
                }
            }],
            "attributes": {},
            "dimension_names": ["time", "latitude", "longitude"]
        });
        overrides(&mut document);
        serde_json::to_string(&document).unwrap()
    }

    fn build_index(entries: &[Option<(u64, u64)>]) -> Vec<u8> {
        let mut bytes = vec![0u8; shard_index_length(entries.len())];
        for (position, entry) in entries.iter().enumerate() {
            let (offset, length) = entry.unwrap_or((u64::MAX, u64::MAX));
            bytes[position * 16..position * 16 + 8].copy_from_slice(&offset.to_le_bytes());
            bytes[position * 16 + 8..position * 16 + 16].copy_from_slice(&length.to_le_bytes());
        }
        let count = entries.len() * 16;
        let checksum = crc32c(&bytes[..count]);
        bytes[count..count + 4].copy_from_slice(&checksum.to_le_bytes());
        bytes
    }

    #[test]
    fn crc32c_is_castagnoli() {
        assert_eq!(crc32c(b"123456789"), 0xe306_9283);
        assert_eq!(crc32c(&[]), 0);
    }

    #[test]
    fn reads_the_profile_layout() {
        let layout = parse_array_metadata(&array_document(|_| {})).unwrap();
        assert_eq!(layout.frame_count, 121);
        assert_eq!(layout.height, 73);
        assert_eq!(layout.width, 144);
        assert_eq!(layout.time_chunk, 6);
        assert_eq!(layout.tile_height, 16);
        assert_eq!(layout.tile_width, 16);
        assert_eq!(layout.tile_rows, 5);
        assert_eq!(layout.tile_columns, 9);
        assert_eq!(layout.tile_count, 45);
        assert_eq!(layout.time_chunks, 21);
        assert_eq!(layout.shard_frames, 126);
        assert_eq!(layout.shard_count, 1);
        assert_eq!(layout.chunks_per_shard, 945);
        assert!(!layout.delta);
        assert_eq!(layout.index_location, IndexLocation::End);
        assert_eq!(layout.fill_value, 255);
        assert_eq!(tile_shape(&layout, 44), (9, 16));
        assert_eq!(tile_of(&layout, 72, 143).unwrap(), 44);
        assert_eq!((layout.shard_tile_rows, layout.shard_bands), (5, 1));
        assert_eq!(shard_of(&layout, 0, 0), (0, 0));
        assert_eq!(shard_of(&layout, 20, 0), (0, 900));
        assert_eq!(shard_of(&layout, 20, 44), (0, 944));
        assert_eq!(shard_path(&layout, "tmp2m", 0), "tmp2m/c/0/0/0");
    }

    #[test]
    fn reads_shards_that_are_bands_of_rows() {
        let cut = |shape: Value| {
            parse_array_metadata(&array_document(|document| {
                document["chunk_grid"]["configuration"]["chunk_shape"] = shape;
            }))
        };
        // Five tile rows in bands of two: the last band runs past the grid.
        let bands = cut(json!([126, 32, 144])).unwrap();
        assert_eq!((bands.shard_tile_rows, bands.shard_bands), (2, 3));
        assert_eq!((bands.shard_count, bands.chunks_per_shard), (3, 378));
        assert_eq!(shard_of(&bands, 0, 17), (0, 17));
        assert_eq!(shard_of(&bands, 0, 18), (1, 0));
        assert_eq!(shard_of(&bands, 20, 44), (2, 368));
        assert_eq!(shard_path(&bands, "tmp2m", 2), "tmp2m/c/0/2/0");
        // Cut along the axis as well.
        let both = cut(json!([12, 32, 144])).unwrap();
        assert_eq!((both.shard_count, both.chunks_per_shard), (33, 36));
        assert_eq!(shard_of(&both, 7, 18), (10, 18));
        assert_eq!(shard_path(&both, "tmp2m", 10), "tmp2m/c/3/1/0");
        // A part of a tile row, more rows than the grid's, a part of its width.
        assert!(cut(json!([126, 40, 144])).is_err());
        assert!(cut(json!([126, 96, 144])).is_err());
        assert!(cut(json!([126, 32, 128])).is_err());
    }

    #[test]
    fn reads_a_legacy_shard_per_time_chunk_and_refuses_a_partial_one() {
        let legacy = parse_array_metadata(&array_document(|document| {
            document["chunk_grid"]["configuration"]["chunk_shape"] = json!([6, 80, 144]);
        }))
        .unwrap();
        assert_eq!(legacy.shard_frames, 6);
        assert_eq!(legacy.shard_count, 21);
        assert_eq!(legacy.chunks_per_shard, 45);
        assert_eq!(shard_of(&legacy, 20, 0), (20, 0));
        assert_eq!(shard_path(&legacy, "tmp2m", 20), "tmp2m/c/20/0/0");
        let two = parse_array_metadata(&array_document(|document| {
            document["chunk_grid"]["configuration"]["chunk_shape"] = json!([12, 80, 144]);
        }))
        .unwrap();
        assert_eq!(shard_of(&two, 7, 0), (3, 45));
        assert!(parse_array_metadata(&array_document(|document| {
            document["chunk_grid"]["configuration"]["chunk_shape"] = json!([9, 80, 144]);
        }))
        .is_err());
    }

    #[test]
    fn accepts_delta_and_an_index_at_the_start() {
        let layout = parse_array_metadata(&array_document(|document| {
            document["codecs"][0]["configuration"]["codecs"] =
                json!([{"name": "xue.delta", "configuration": {"axis": 0}}, {"name": "bytes"}, {"name": "zstd"}]);
            document["codecs"][0]["configuration"]["index_location"] = json!("start");
        }))
        .unwrap();
        assert!(layout.delta);
        assert_eq!(layout.index_location, IndexLocation::Start);
    }

    #[test]
    fn rejects_documents_off_the_profile() {
        for edit in [
            |d: &mut Value| d["data_type"] = json!("float32"),
            |d: &mut Value| d["codecs"] = json!([{"name": "bytes"}, {"name": "zstd"}]),
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["index_codecs"] = json!([{"name": "bytes"}]);
            },
            |d: &mut Value| d["codecs"][0]["configuration"]["index_location"] = json!("middle"),
            |d: &mut Value| d["chunk_grid"]["configuration"]["chunk_shape"] = json!([126, 73, 144]),
        ] {
            assert!(parse_array_metadata(&array_document(edit)).is_err());
        }
    }

    #[test]
    fn rejects_configuration_that_is_present_and_wrong() {
        for edit in [
            |d: &mut Value| d["chunk_key_encoding"]["configuration"] = json!(null),
            |d: &mut Value| d["chunk_key_encoding"]["configuration"] = json!({"separator": "."}),
            |d: &mut Value| d["chunk_key_encoding"]["configuration"] = json!({"separator": 5}),
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["index_codecs"][0]["configuration"] = json!({})
            },
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["index_codecs"][0]["configuration"] =
                    json!({"endian": "big"});
            },
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["index_codecs"][0]["configuration"] = json!(7)
            },
            |d: &mut Value| d["codecs"][0]["configuration"]["index_location"] = json!(5),
            |d: &mut Value| d["codecs"][0]["configuration"]["index_location"] = json!(true),
        ] {
            let text = array_document(edit);
            assert!(parse_array_metadata(&text).is_err(), "{text} was accepted");
        }
        // Absent, the same fields take the codec's defaults.
        for edit in [
            |d: &mut Value| d["chunk_key_encoding"]["configuration"] = json!({}),
            |d: &mut Value| d["chunk_key_encoding"]["configuration"] = json!({"separator": "/"}),
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["index_codecs"] =
                    json!([{"name": "bytes"}, {"name": "crc32c"}])
            },
            |d: &mut Value| d["codecs"][0]["configuration"]["index_location"] = json!(null),
            |d: &mut Value| {
                d["codecs"][0]["configuration"]
                    .as_object_mut()
                    .unwrap()
                    .remove("index_location");
            },
        ] {
            let layout = parse_array_metadata(&array_document(edit)).unwrap();
            assert_eq!(layout.index_location, IndexLocation::End);
        }
    }

    #[test]
    fn refuses_shapes_past_what_a_reader_may_allocate() {
        const BIG: u64 = 1 << 32;
        for edit in [
            // A height that would read as 720 once cut to 32 bits.
            |d: &mut Value| {
                d["shape"] = json!([121, BIG + 720, 144]);
                d["chunk_grid"]["configuration"]["chunk_shape"] = json!([126, 720, 144]);
                d["codecs"][0]["configuration"]["chunk_shape"] = json!([6, 720, 16]);
            },
            // A tile height that would read as zero.
            |d: &mut Value| d["codecs"][0]["configuration"]["chunk_shape"] = json!([6, BIG, 16]),
            |d: &mut Value| d["codecs"][0]["configuration"]["chunk_shape"] = json!([BIG, 16, 16]),
            |d: &mut Value| d["shape"] = json!([BIG, 73, 144]),
            // More cells than a decoded plane may hold.
            |d: &mut Value| {
                d["shape"] = json!([121, 16_000, 16_000]);
                d["chunk_grid"]["configuration"]["chunk_shape"] = json!([126, 16_000, 16_000]);
            },
            // A shard whose index alone passes the limit.
            |d: &mut Value| {
                d["shape"] = json!([121, 8_000, 8_000]);
                d["chunk_grid"]["configuration"]["chunk_shape"] = json!([126, 8_000, 8_000]);
                d["codecs"][0]["configuration"]["chunk_shape"] = json!([6, 1, 1]);
            },
        ] {
            let text = array_document(edit);
            assert!(parse_array_metadata(&text).is_err(), "{text} was accepted");
        }
    }

    /// A series store's widened variable: uint16, little-endian bytes, its
    /// codebook's no-data code as the fill.
    fn uint16_document(edit: impl FnOnce(&mut Value)) -> String {
        array_document(|d| {
            d["data_type"] = json!("uint16");
            d["fill_value"] = json!(65_535);
            d["codecs"][0]["configuration"]["codecs"] = json!([
                {"name": "xue.delta", "configuration": {"axis": 0}},
                {"name": "bytes", "configuration": {"endian": "little"}},
                {"name": "zstd", "configuration": {"level": 15, "checksum": true}}
            ]);
            d["attributes"] = json!({"xue": {"variable": {"numericId": 1, "id": "tmp2m",
                "quantization": {"type": "linear", "offset": -90.0, "scale": 0.1,
                    "minimumCode": 0, "maximumCode": 1500, "nodataCode": 65_535}}}});
            edit(d);
        })
    }

    #[test]
    fn reads_a_uint16_array() {
        let layout = parse_array_metadata(&uint16_document(|_| {})).unwrap();
        assert_eq!(layout.data_type, DataType::U16);
        assert_eq!(layout.fill_value, 65_535);
        assert!(layout.delta);
        let narrow = parse_array_metadata(&array_document(|_| {})).unwrap();
        assert_eq!(narrow.data_type, DataType::U8);
        // A chunk the shard never held is the 16-bit fill on every frame.
        let series =
            series_from_chunks(&layout, 0, 0, (0..layout.time_chunks).map(|_| None)).unwrap();
        assert_eq!(series, vec![65_535; layout.frame_count as usize]);
        // A uint16 chunk decodes as one, the delta replayed modulo 65536.
        // The first frame is no-data, so the second frame's residuals wrap
        // past 65535 to its codes.
        let codes: Vec<u16> = (0..6 * 16 * 16)
            .map(|i| if i < 256 { 65_535 } else { (i % 1501) as u16 })
            .collect();
        let mut residuals = codes.clone();
        for i in 256..codes.len() {
            residuals[i] = codes[i].wrapping_sub(codes[i - 256]);
        }
        let bytes: Vec<u8> = residuals
            .iter()
            .flat_map(|code| code.to_le_bytes())
            .collect();
        let payload = ruzstd::encoding::compress_to_vec(
            &bytes[..],
            ruzstd::encoding::CompressionLevel::Fastest,
        );
        let chunk = decode_inner_chunk(&layout, &payload).unwrap();
        assert_eq!(chunk, codes);
        let cell = tile_cell(&layout, 0, 3).unwrap();
        assert_eq!(cell.code(&layout, &chunk, 1).unwrap(), 259);
        // It has no map frame.
        assert!(decode_frame_chunk(&layout, &payload).is_err());
        let mut plane = vec![0u8; 73 * 144];
        assert!(place_tile(&mut plane, &layout, 0, None, 0).is_err());
    }

    #[test]
    fn rejects_uint16_arrays_off_the_profile() {
        for edit in [
            |d: &mut Value| d["fill_value"] = json!(255),
            |d: &mut Value| d["fill_value"] = json!(65_536),
            |d: &mut Value| {
                d["attributes"]["xue"]["variable"]["quantization"]["nodataCode"] = json!(65_536)
            },
            |d: &mut Value| {
                d["attributes"]["xue"]["variable"]["quantization"]["minimumCode"] = json!(0.5)
            },
            |d: &mut Value| {
                d["codecs"][0]["configuration"]["codecs"][1]["configuration"] =
                    json!({"endian": "big"})
            },
            |d: &mut Value| d["codecs"][0]["configuration"]["codecs"][1] = json!({"name": "bytes"}),
            |d: &mut Value| d["attributes"] = json!({}),
            |d: &mut Value| d["data_type"] = json!("int16"),
        ] {
            let text = uint16_document(edit);
            assert!(parse_array_metadata(&text).is_err(), "{text} was accepted");
        }
        // The network and column branches stay uint8.
        let value: Value = serde_json::from_str(&uint16_document(|_| {})).unwrap();
        assert!(sharded_array(value, 3).is_err());
        // A uint8 array's codebook must fit a byte.
        let wide = array_document(|d| {
            d["attributes"] = json!({"xue": {"variable": {"quantization": {"type": "linear",
                "offset": 0.0, "scale": 1.0, "minimumCode": 0, "maximumCode": 1500, "nodataCode": 255}}}});
        });
        assert!(parse_array_metadata(&wide).is_err());
        let big = array_document(|d| {
            d["codecs"][0]["configuration"]["codecs"][0] =
                json!({"name": "bytes", "configuration": {"endian": "big"}});
        });
        assert!(parse_array_metadata(&big).is_err());
    }

    #[test]
    fn an_array_names_its_bundle_or_none() {
        assert_eq!(
            parse_array_document(&array_document(|_| {}))
                .unwrap()
                .bundle,
            None
        );
        let named = array_document(|d| {
            d["attributes"] = json!({"xue": {"bundle": "tmp2m", "predictor": "raw"}})
        });
        assert_eq!(
            parse_array_document(&named).unwrap().bundle.as_deref(),
            Some("tmp2m")
        );
        let unnamed = array_document(|d| d["attributes"] = json!({"xue": {"predictor": "raw"}}));
        assert_eq!(parse_array_document(&unnamed).unwrap().bundle, None);
        let absent = array_document(|d| {
            d.as_object_mut().unwrap().remove("attributes");
        });
        assert_eq!(parse_array_document(&absent).unwrap().bundle, None);
        for bundle in [json!(7), json!(""), json!(null)] {
            let text = array_document(|d| d["attributes"] = json!({"xue": {"bundle": bundle}}));
            assert!(parse_array_document(&text).is_err(), "{text} was accepted");
        }
    }

    #[test]
    fn a_group_gives_one_bundle_block_without_reading_it() {
        // Not a valid bundle metadata document: this entry point leaves the
        // block to the caller's validator.
        let single = json!({"zarr_format": 3, "node_type": "group",
            "attributes": {"xue_profile": 1, "xue": {"anything": [1, 2.5]}}})
        .to_string();
        assert_eq!(
            group_metadata_json(&single, None).unwrap(),
            (PROFILE_SINGLE, r#"{"anything":[1,2.5]}"#.to_owned())
        );
        assert_eq!(
            group_metadata_json(&single, Some("whichever")).unwrap(),
            group_metadata_json(&single, None).unwrap()
        );
        let shared = json!({"zarr_format": 3, "node_type": "group",
            "attributes": {"xue_profile": 2, "xue_bundles": {"tmp2m": {"a": 1}, "prate": {"a": 2}, "gust": 3}}})
        .to_string();
        assert_eq!(
            group_metadata_json(&shared, Some("prate")).unwrap(),
            (PROFILE_SHARED, r#"{"a":2}"#.to_owned())
        );
        assert!(group_metadata_json(&shared, None).is_err());
        assert!(group_metadata_json(&shared, Some("tmp")).is_err());
        assert!(group_metadata_json(&shared, Some("gust")).is_err());
        assert!(group_metadata_json(&shared, Some("constructor")).is_err());
    }

    #[test]
    fn a_reader_places_chunks_through_the_indices_it_was_given() {
        // Two shards of one time chunk each would not hold 121 frames; cut the
        // axis to twelve so the array is two shards of 45 tiles.
        let layout = parse_array_metadata(&array_document(|d| {
            d["shape"] = json!([12, 73, 144]);
            d["chunk_grid"]["configuration"]["chunk_shape"] = json!([6, 80, 144]);
        }))
        .unwrap();
        assert_eq!((layout.shard_count, layout.chunks_per_shard), (2, 45));
        let mut reader = ArrayReader::new(layout);
        assert_eq!(reader.shard_of(0, 0).unwrap(), 0);
        assert_eq!(reader.shard_of(1, 44).unwrap(), 1);
        assert!(reader.shard_of(2, 0).is_err());
        assert!(reader.shard_of(0, 45).is_err());

        // Nothing is answered about a shard whose index was never handed over.
        assert!(!reader.has_shard_index(1));
        assert!(reader.chunk_range(1, 0).is_err());

        let mut entries = vec![None; 45];
        entries[0] = Some((0, 40));
        entries[44] = Some((40, 7));
        let index = build_index(&entries);
        assert!(reader.set_shard_index(2, &index).is_err());
        let mut corrupt = index.clone();
        corrupt[3] ^= 1;
        assert!(reader.set_shard_index(1, &corrupt).is_err());
        assert!(reader
            .set_shard_index(1, &index[..index.len() - 16])
            .is_err());
        assert!(!reader.has_shard_index(1));

        reader.set_shard_index(1, &index).unwrap();
        assert!(reader.has_shard_index(1));
        assert!(!reader.has_shard_index(0));
        assert_eq!(
            reader.chunk_range(1, 0).unwrap(),
            Some(ShardIndexEntry {
                offset: 0,
                length: 40
            })
        );
        assert_eq!(reader.chunk_range(1, 1).unwrap(), None);
        assert_eq!(
            reader.chunk_range(1, 44).unwrap(),
            Some(ShardIndexEntry {
                offset: 40,
                length: 7
            })
        );
        assert!(reader.chunk_range(1, 45).is_err());
        assert!(reader.chunk_range(0, 0).is_err());
    }

    #[test]
    fn reads_the_shard_index_and_verifies_its_checksum() {
        let entries = [Some((0, 40)), None, Some((40, 7))];
        let parsed = parse_shard_index(&build_index(&entries), 3).unwrap();
        assert_eq!(
            parsed[0],
            Some(ShardIndexEntry {
                offset: 0,
                length: 40
            })
        );
        assert_eq!(parsed[1], None);
        assert_eq!(
            parsed[2],
            Some(ShardIndexEntry {
                offset: 40,
                length: 7
            })
        );

        let mut corrupt = build_index(&entries);
        corrupt[3] ^= 1;
        assert!(parse_shard_index(&corrupt, 3).is_err());
        assert!(parse_shard_index(&build_index(&entries)[1..], 3).is_err());
        assert!(parse_shard_index(&build_index(&[Some((0, 0))]), 1).is_err());
    }

    #[test]
    fn probes_cells_as_the_shell_does() {
        let grid = Grid::Regular(RegularGrid {
            width: 1440,
            height: 721,
            first_longitude: -180.0,
            first_latitude: 90.0,
            longitude_step: 0.25,
            latitude_step: -0.25,
            wraps: true,
            gaussian: None,
        });
        let cell = probe_cell(&grid, 139.7, 35.7).unwrap();
        assert_eq!(cell.column, 1279);
        assert_eq!(cell.row, 217);
        assert!((cell.longitude - 139.75).abs() < 1e-9);
        assert!((cell.latitude - 35.75).abs() < 1e-9);
        assert!(probe_cell(&grid, -180.1, 0.0).is_some());

        let addressed = grid_cell(&grid, 1279, 217).unwrap();
        assert_eq!(addressed, cell);
        assert_eq!(
            probe_cell(&grid, addressed.longitude, addressed.latitude),
            Some(addressed)
        );
        assert!(grid_cell(&grid, 1440, 0).is_none());
        assert!(grid_cell(&grid, 0, 721).is_none());
    }

    fn hrrr() -> Grid {
        Grid::Lambert(LambertGrid {
            width: 1799,
            height: 1059,
            projection: LambertConformal {
                radius: 6371229.0,
                standard_parallel_1: 38.5,
                standard_parallel_2: 38.5,
                latitude_of_origin: 38.5,
                central_meridian: -97.5,
            },
            x0: -2697520.143,
            y0: 1586693.847,
            dx: 3000.0,
            dy: -3000.0,
        })
    }

    #[test]
    fn probes_a_lambert_grid_through_the_projection() {
        let grid = hrrr();
        for (column, row) in [
            (0, 0),
            (1798, 0),
            (0, 1058),
            (1798, 1058),
            (899, 529),
            (1200, 300),
        ] {
            let cell = grid_cell(&grid, column, row).unwrap();
            assert_eq!((cell.column, cell.row), (column, row));
            assert_eq!(probe_cell(&grid, cell.longitude, cell.latitude), Some(cell));
        }
        // Denver is well inside, whichever way its longitude is spelled.
        let denver = probe_cell(&grid, -104.99, 39.74).unwrap();
        assert!((denver.longitude + 104.99).abs() < 0.03);
        assert!((denver.latitude - 39.74).abs() < 0.03);
        assert_eq!(probe_cell(&grid, 255.01, 39.74), Some(denver));
        // The corner of the old rectangle the cone never covered, the other
        // side of the world, both poles and a latitude that is none.
        for (longitude, latitude) in [
            (-134.0, 21.2),
            (139.7, 35.7),
            (0.0, 90.0),
            (0.0, -90.0),
            (-97.5, 91.0),
        ] {
            assert_eq!(
                probe_cell(&grid, longitude, latitude),
                None,
                "{longitude} {latitude}"
            );
        }
        assert!(grid_cell(&grid, 1799, 0).is_none());
        assert!(grid_cell(&grid, 0, 1059).is_none());
    }

    /// A crop of the n = 95 grid, its regular fields the equidistant ones GDAL
    /// reports: the true end rows and an even step between them.
    fn gaussian_grid(first_row: u32, row_stride: u32, height: u32) -> Grid {
        let first = crate::projection::gaussian_latitude(95, 0);
        let step = -2.0 * first / 189.0;
        Grid::Regular(RegularGrid {
            width: 384,
            height,
            first_longitude: 0.0,
            first_latitude: first + f64::from(first_row) * step,
            longitude_step: 0.9375,
            latitude_step: step * f64::from(row_stride),
            wraps: true,
            gaussian: Some(GaussianRows {
                n: 95,
                first_row,
                row_stride,
            }),
        })
    }

    #[test]
    fn a_gaussian_grid_reports_and_selects_true_latitudes() {
        let grid = gaussian_grid(0, 1, 190);
        let Grid::Regular(regular) = grid else {
            unreachable!()
        };
        let cell = grid_cell(&grid, 0, 47).unwrap();
        assert_eq!(cell.latitude, crate::projection::gaussian_latitude(95, 47));
        assert_ne!(
            cell.latitude,
            regular.first_latitude + 47.0 * regular.latitude_step
        );
        for row in [0, 1, 94, 95, 188, 189] {
            let cell = grid_cell(&grid, 7, row).unwrap();
            assert_eq!(probe_cell(&grid, cell.longitude, cell.latitude), Some(cell));
        }
        // The outer rows own the polar caps.
        assert_eq!(probe_cell(&grid, 10.0, 90.0).unwrap().row, 0);
        assert_eq!(probe_cell(&grid, 10.0, -90.0).unwrap().row, 189);
        assert_eq!(probe_cell(&grid, 10.0, 90.5), None);
    }

    #[test]
    fn a_cropped_gaussian_grid_stops_half_a_row_past_its_edge() {
        let grid = gaussian_grid(10, 2, 20);
        let first = grid_cell(&grid, 0, 0).unwrap();
        assert_eq!(first.latitude, crate::projection::gaussian_latitude(95, 10));
        let last = grid_cell(&grid, 0, 19).unwrap();
        assert_eq!(last.latitude, crate::projection::gaussian_latitude(95, 48));
        assert_eq!(probe_cell(&grid, 0.0, first.latitude + 0.9).unwrap().row, 0);
        assert_eq!(probe_cell(&grid, 0.0, first.latitude + 1.0), None);
        assert_eq!(probe_cell(&grid, 0.0, last.latitude - 0.9).unwrap().row, 19);
        assert_eq!(probe_cell(&grid, 0.0, last.latitude - 1.0), None);
        assert_eq!(probe_cell(&grid, 0.0, 89.0), None);
    }

    #[test]
    fn a_grid_is_read_from_its_metadata() {
        let projected: Value = serde_json::from_str(
            r#"{"grid": {"width": 1799, "height": 1059, "wrapLongitude": false, "projection": {
                "kind": "lambert-conformal", "radius": 6371229.0,
                "standardParallel1": 38.5, "standardParallel2": 38.5,
                "latitudeOfOrigin": 38.5, "centralMeridian": -97.5,
                "x0": -2697520.143, "y0": 1586693.847, "dx": 3000.0, "dy": -3000.0}}}"#,
        )
        .unwrap();
        assert_eq!(Grid::from_metadata(&projected).unwrap(), hrrr());

        let mut incomplete = projected.clone();
        incomplete["grid"]["projection"]
            .as_object_mut()
            .unwrap()
            .remove("x0");
        assert!(Grid::from_metadata(&incomplete).is_err());

        let older: Value =
            serde_json::from_str(r#"{"grid": {"width": 1440, "height": 721}}"#).unwrap();
        let Grid::Regular(regular) = Grid::from_metadata(&older).unwrap() else {
            panic!("a grid without a projection is regular");
        };
        assert_eq!(
            (regular.first_longitude, regular.latitude_step),
            (-180.0, -0.25)
        );
        assert!(regular.wraps);
        assert_eq!(regular.gaussian, None);
    }

    #[test]
    fn a_v4_group_opens_and_a_v3_labelled_one_does_not() {
        let metadata = |version: u64| -> String {
            format!(
                r#"{{"zarr_format": 3, "node_type": "group", "attributes": {{"xue_profile": 1, "xue": {{
                    "schemaVersion": {version}, "runTime": "2026-11-05T00:00:00Z",
                    "time": {{"unitSeconds": 3600, "firstFrameOffset": 0, "frameStep": 1, "frameCount": 2}},
                    "grid": {{"width": 1799, "height": 1059, "wrapLongitude": false, "projection": {{
                        "kind": "lambert-conformal", "radius": 6371229.0,
                        "standardParallel1": 38.5, "standardParallel2": 38.5,
                        "latitudeOfOrigin": 38.5, "centralMeridian": -97.5,
                        "x0": -2697520.143, "y0": 1586693.847, "dx": 3000.0, "dy": -3000.0}}}},
                    "variables": [{{"numericId": 1, "id": "tmp2m", "label": "t", "unit": "C",
                        "parameter": {{"discipline": 0, "parameterCategory": 0, "parameterNumber": 0,
                            "typeOfFirstFixedSurface": 103, "scaleFactorOfFirstFixedSurface": 0,
                            "scaledValueOfFirstFixedSurface": 2}},
                        "quantization": {{"type": "linear", "offset": -60.0, "scale": 0.5,
                            "minimumCode": 0, "maximumCode": 220, "nodataCode": 255}}}}]
                }}}}}}"#
            )
        };
        let group = parse_group_metadata(&metadata(4)).unwrap();
        assert_eq!(group.metadata.schema_version, 4);
        assert_eq!(group.metadata.grid, hrrr());
        assert_eq!(group.metadata.grid.width(), 1799);
        assert!(parse_group_metadata(&metadata(3)).is_err());
    }

    #[test]
    fn decodes_linear_and_log_codebooks() {
        let linear = Quantization::Linear {
            offset: -60.0,
            scale: 0.5,
            minimum_code: 0.0,
            maximum_code: 220.0,
            nodata_code: 255.0,
        };
        assert_eq!(decode_value(&linear, 163), Some(21.5));
        assert_eq!(decode_value(&linear, 255), None);
        assert_eq!(decode_value(&linear, 221), None);

        let log = Quantization::Log1p {
            trace: 0.01,
            scale: 0.05,
            maximum: 128.0,
            minimum_code: 1.0,
            maximum_code: 253.0,
            zero_code: 0.0,
            overflow_code: 254.0,
            nodata_code: 255.0,
        };
        assert_eq!(decode_value(&log, 0), Some(0.0));
        assert_eq!(decode_value(&log, 255), None);
        // 254 is the overflow code the profile defines, not a missing one.
        assert!(decode_value(&log, 254).is_some());
        assert!(decode_value(&log, 1).unwrap() < decode_value(&log, 253).unwrap());
    }

    #[test]
    fn run_directories_take_every_spelling() {
        assert_eq!(
            run_directory("gfs.2026092506").as_deref(),
            Some("gfs.2026092506")
        );
        assert_eq!(
            run_directory("mrms.2026092509.1455").as_deref(),
            Some("mrms.2026092509/1455")
        );
        assert_eq!(
            run_directory("mrms.2026092509/1455").as_deref(),
            Some("mrms.2026092509/1455")
        );
        assert_eq!(run_directory("../etc/passwd"), None);
        assert_eq!(run_directory(""), None);
    }

    #[test]
    fn frame_selection_picks_the_nearest_instant() {
        let offsets = [0u16, 6, 12, 18];
        assert_eq!(
            frame_indices(&offsets, 3600, Some("2026-09-25T00:00:00Z"), None).unwrap(),
            vec![0, 1, 2, 3]
        );
        assert_eq!(
            frame_indices(
                &offsets,
                3600,
                Some("2026-09-25T00:00:00Z"),
                Some("2026-09-25T07:00:00Z")
            )
            .unwrap(),
            vec![1]
        );
        assert!(frame_indices(&offsets, 3600, None, Some("not-a-time")).is_err());
    }

    #[test]
    fn axis_times_are_iso_instants() {
        assert_eq!(
            axis_times(&[0, 6], 3600, Some("2026-09-25T00:00:00Z"), &[0, 1]),
            vec!["2026-09-25T00:00:00.000Z", "2026-09-25T06:00:00.000Z"]
        );
    }

    #[test]
    fn formats_and_parses_iso_instants() {
        assert_eq!(parse_iso("2026-09-25T06:00:00Z"), Some(1_790_316_000_000.0));
        assert_eq!(
            parse_iso("2026-09-25T06:00:00.000Z"),
            Some(1_790_316_000_000.0)
        );
        assert_eq!(
            format_iso_millis(1_790_316_000_000.0),
            "2026-09-25T06:00:00.000Z"
        );
        assert_eq!(format_iso_millis(0.0), "1970-01-01T00:00:00.000Z");
    }
}

#[cfg(test)]
mod schema_tie_tests {
    //! The group and array fields this reader reads, and the metadata fields
    //! it reads beside the decoder's own validation, are the ones
    //! `docs/schemas/` names: `store-group`, `polar-group`, `network-group`,
    //! `column-group`, `store-array` and `bundle-metadata`.
    use super::{StoreKind, BRANCH_BLOCKS};
    use crate::schematie::assert_named;

    #[test]
    fn every_branch_block_is_named_by_its_schema() {
        for (block, kind) in BRANCH_BLOCKS {
            let (schema, pointer) = match kind {
                StoreKind::Grid => ("store-group", "/$defs/Attributes"),
                StoreKind::Polar => ("polar-group", "/properties/attributes"),
                StoreKind::Network => ("network-group", "/properties/attributes"),
                StoreKind::Column => ("column-group", "/properties/attributes"),
            };
            assert_named(schema, pointer, &[block]);
        }
        assert_named("store-group", "/$defs/Attributes", &["xue_profile"]);
        for schema in [
            "store-group",
            "polar-group",
            "network-group",
            "column-group",
        ] {
            assert_named(schema, "", &["zarr_format", "node_type", "attributes"]);
        }
    }

    #[test]
    fn the_array_fields_read_are_the_schemas() {
        assert_named(
            "store-array",
            "",
            &[
                "zarr_format",
                "node_type",
                "data_type",
                "shape",
                "chunk_grid",
                "chunk_key_encoding",
                "fill_value",
                "codecs",
                "dimension_names",
                "attributes",
            ],
        );
        assert_named(
            "store-array",
            "/properties/chunk_grid",
            &["name", "configuration"],
        );
        assert_named(
            "store-array",
            "/properties/chunk_grid/properties/configuration",
            &["chunk_shape"],
        );
        assert_named(
            "store-array",
            "/properties/chunk_key_encoding",
            &["name", "configuration"],
        );
        assert_named(
            "store-array",
            "/properties/chunk_key_encoding/properties/configuration",
            &["separator"],
        );
        assert_named("store-array", "/$defs/Codec", &["name", "configuration"]);
        assert_named("store-array", "/$defs/Attributes", &["xue", "xue_network"]);
        assert_named("store-array", "/$defs/NetworkArrayBlock", &["variable"]);
        assert_named(
            "store-array",
            "/$defs/GridArrayBlock",
            &["bundle", "variable"],
        );
    }

    #[test]
    fn the_metadata_fields_read_are_the_schemas() {
        assert_named("bundle-metadata", "", &["runTime", "variables", "grid"]);
        assert_named(
            "bundle-metadata",
            "/$defs/Grid",
            &[
                "width",
                "height",
                "firstLongitude",
                "firstLatitude",
                "longitudeStep",
                "latitudeStep",
                "wrapLongitude",
                "projection",
                "gaussian",
            ],
        );
        assert_named(
            "bundle-metadata",
            "/$defs/Variable",
            &["numericId", "id", "label", "unit", "quantization"],
        );
        assert_named(
            "bundle-metadata",
            "/$defs/LinearQuantization",
            &[
                "type",
                "offset",
                "scale",
                "minimumCode",
                "maximumCode",
                "nodataCode",
            ],
        );
        assert_named(
            "bundle-metadata",
            "/$defs/LogQuantization",
            &[
                "type",
                "trace",
                "scale",
                "maximum",
                "minimumCode",
                "maximumCode",
                "zeroCode",
                "overflowCode",
                "nodataCode",
            ],
        );
    }

    #[test]
    fn the_network_block_read_is_the_schemas() {
        assert_named("network-group", "", &["consolidated_metadata"]);
        assert_named("store-group", "/$defs/ConsolidatedMetadata", &["metadata"]);
        assert_named(
            "network-group",
            "/$defs/Network",
            &[
                "version",
                "model",
                "product",
                "runTime",
                "time",
                "geometry",
                "variables",
            ],
        );
        assert_named(
            "network-group",
            "/$defs/Geometry",
            &[
                "path",
                "byteLength",
                "crc32",
                "featureCount",
                "rowGroupRows",
            ],
        );
        assert_named(
            "store-array",
            "/$defs/NetworkVariable",
            &["numericId", "id", "label", "unit", "quantization"],
        );
        assert_named(
            "bundle-metadata",
            "/$defs/Time",
            &[
                "unitSeconds",
                "firstFrameOffset",
                "frameCount",
                "frameStep",
                "frameOffsets",
            ],
        );
    }
}
