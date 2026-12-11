//! One point's series, read straight from the published Zarr stores.
//!
//! Resolution is the published chain — Collection (`xue:pointer`) → pointer →
//! manifest — and decoding is `xue::zarr`'s: the read geometry, and the
//! container's chunk path behind `decode_inner_chunk`. No new format, no new artifact. The response
//! carries the source and run, the request, the probed cell and the ISO 8601
//! axis. `variables` is a flat map keyed by variable id — a vector bundle's
//! components are separate entries carrying their `bundle` — so a client types
//! it as one `map<string, Variable>` whatever it asked for; `null` marks a
//! missing code.

use std::collections::HashMap;
use std::rc::Rc;

use futures_util::future::join_all;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use url::Url;

use xue::zarr::{self, ArrayLayout, ProbeCell, Quantization, VariableMetadata};
use xue::DecodeError;

use crate::bucket::Data;
use crate::error::HttpError;
use crate::{products, timezone};

#[derive(Debug, Deserialize)]
struct Collection {
    #[serde(rename = "xue:pointer")]
    pointer: Option<String>,
}

/// A live pointer. A run's names its manifest; a point product's
/// (`latest-sounding.json`, …) names an index instead and carries `product`,
/// which is how `/v1/point` tells a client it asked the wrong route.
#[derive(Debug, Deserialize)]
struct Pointer {
    product: Option<String>,
    #[serde(rename = "runTime")]
    run_time: Option<String>,
    #[serde(rename = "manifestPath")]
    manifest_path: Option<String>,
    #[serde(rename = "manifestCrc32")]
    manifest_crc32: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Manifest {
    #[serde(rename = "runTime")]
    pub run_time: Option<String>,
    pub bundles: Vec<ManifestBundle>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct ManifestBundle {
    pub variable: String,
    pub zarr: Option<Store>,
    /// The series companion (`docs/zarr-profile.md`, "Series store"): one
    /// inner chunk is a cell's whole series, preferred over `zarr` when
    /// present because a point read then costs one chunk rather than one per
    /// time chunk.
    pub series: Option<Store>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Store {
    pub path: String,
    /// The store's CRC-32, its `?v=`; the identity the process cache keys the
    /// immutable group/array/index reads by.
    pub crc32: String,
}

pub(crate) struct Run {
    pub manifest: Rc<Manifest>,
    pub dir: String,
    pub run_time: Option<String>,
}

/// The longest source id accepted; the published ids are a few letters.
const MAX_SOURCE_LENGTH: usize = 64;

/// The most bundles one point or cell read may name, after repeats are
/// dropped. GFS, the largest source, publishes 133 bundles (106 scalar and
/// 27 vector in `rust/xue/registry.json`), so a whole run still fits in one
/// request with room to grow, while a request cannot make the handler walk
/// an unbounded list.
pub(crate) const MAX_VARIABLES: usize = 256;

/// Check that `source` can only name a Collection: one path segment of
/// letters, digits, `-` and `_`, as every published source id is. The id is
/// spliced into object paths (`<source>/collection.json`), and the query
/// string decodes `%3F`, `%2F` and `%2E` into characters that would make it
/// name another object.
pub(crate) fn check_source(source: &str) -> Result<(), HttpError> {
    let valid = !source.is_empty()
        && source.len() <= MAX_SOURCE_LENGTH
        && source
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    if valid {
        Ok(())
    } else {
        Err(HttpError::new(
            400,
            "invalid_parameter",
            "source must be a source id: letters, digits, '-' and '_'",
        ))
    }
}

/// Whether a run directory is one of `source`'s. The builds name every run
/// directory `<source>.<run id>` (a rolling window adds `/<round>`), so the
/// first segment's prefix is the source.
fn run_of_source(dir: &str, source: &str) -> bool {
    dir.split('/')
        .next()
        .and_then(|head| head.strip_prefix(source))
        .is_some_and(|rest| rest.starts_with('.'))
}

/// Resolve a run to its manifest. With `run` the manifest is read directly and
/// the live pointer is skipped; without it the published chain Collection →
/// pointer → manifest is followed.
pub(crate) async fn resolve_run(
    data: &Data,
    source: &str,
    run: Option<&str>,
) -> Result<Run, HttpError> {
    check_source(source)?;
    if let Some(run) = run {
        let dir = zarr::run_directory(run).ok_or_else(|| {
            HttpError::new(400, "invalid_parameter", format!("invalid run {run}"))
        })?;
        // Without this a pinned run of one source would be answered, and
        // cached for a day, under another source's name.
        if !run_of_source(&dir, source) {
            return Err(HttpError::new(
                400,
                "invalid_parameter",
                format!("run {run} is not a run of source {source}"),
            )
            .with_detail(json!({ "source": source, "run": run })));
        }
        let manifest: Manifest =
            data.json(&format!("{dir}/manifest.json"))
                .await
                .map_err(|error| {
                    if error.status == 404 {
                        HttpError::new(
                            404,
                            "unknown_run",
                            format!("no manifest at {dir}/manifest.json"),
                        )
                    } else {
                        error
                    }
                })?;
        let run_time = manifest.run_time.clone();
        return Ok(Run {
            manifest: Rc::new(manifest),
            dir,
            run_time,
        });
    }
    let collection: Collection = data
        .json(&format!("{source}/collection.json"))
        .await
        .map_err(|error| {
            if error.status == 404 {
                HttpError::new(404, "unknown_source", format!("unknown source {source}"))
            } else {
                error
            }
        })?;
    let pointer_name = collection.pointer.ok_or_else(|| {
        HttpError::new(
            404,
            "no_live_run",
            format!("source {source} has no live pointer"),
        )
    })?;
    let pointer: Pointer = data.json(&pointer_name).await?;
    let (manifest_path, manifest_crc32) = match (pointer.manifest_path, pointer.manifest_crc32) {
        (Some(path), Some(crc32)) => (path, crc32),
        _ => {
            let product = pointer.product.as_deref().unwrap_or(source);
            let endpoint = products::product(product).and_then(|product| product.endpoint);
            return Err(HttpError::new(
                400,
                "not_a_grid",
                match endpoint {
                    Some(endpoint) => {
                        format!("{source} is a point product, not a grid; use {endpoint}")
                    }
                    None => format!("{source} is a point product, not a grid"),
                },
            )
            .with_detail(json!({ "product": product, "endpoint": endpoint })));
        }
    };
    // The live manifest is immutable for this pointer's crc, so a process
    // that already read it answers the next request without the origin.
    let manifest: Rc<Manifest> = data.json_cached(&manifest_path, &manifest_crc32).await?;
    let dir = manifest_path
        .rsplit_once('/')
        .map(|(dir, _)| dir.to_owned())
        .unwrap_or_default();
    let run_time = pointer.run_time.or_else(|| manifest.run_time.clone());
    Ok(Run {
        manifest,
        dir,
        run_time,
    })
}

/// The parsed `/v1/point` query.
pub struct PointQuery {
    pub source: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub variables: Option<Vec<String>>,
    pub time: Option<String>,
    pub run: Option<String>,
}

fn param(url: &Url, key: &str) -> Option<String> {
    url.query_pairs()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.into_owned())
}

pub fn parse_query(url: &Url) -> PointQuery {
    // Both spellings: `?variables=a,b` (the OpenAPI `explode: false` form) and
    // `?variables=a&variables=b` (a repeated array).
    let mut variables: Vec<String> = Vec::new();
    for (name, value) in url.query_pairs() {
        if name == "variables" {
            for part in value.split(',') {
                let part = part.trim();
                if !part.is_empty() {
                    variables.push(part.to_owned());
                }
            }
        }
    }
    PointQuery {
        source: param(url, "source"),
        lat: param(url, "lat").and_then(|value| value.parse().ok()),
        lon: param(url, "lon").and_then(|value| value.parse().ok()),
        variables: (!variables.is_empty()).then_some(variables),
        time: param(url, "time"),
        run: param(url, "run"),
    }
}

fn storage_error(error: DecodeError) -> HttpError {
    HttpError::new(502, "upstream_failed", error.to_string())
}

/// A code index as JSON: an integer, as the STAC `xue:quantization` spells it.
/// A series store's widened codebook names codes up to 65535.
fn code(value: f64) -> Value {
    if value.fract() == 0.0 && (0.0..=f64::from(u16::MAX)).contains(&value) {
        json!(value as u16)
    } else {
        json!(value)
    }
}

/// The most decimals a linear codebook's offset and scale are looked for in.
const MAX_DECIMALS: i32 = 9;

/// How many decimals spell every value of a linear codebook: the fewest in
/// which both its offset and its scale are whole, or None when neither nine
/// do (the value is then left as computed).
fn linear_decimals(offset: f64, scale: f64) -> Option<i32> {
    (0..=MAX_DECIMALS).find(|&decimals| {
        let factor = 10f64.powi(decimals);
        [offset, scale].iter().all(|&term| {
            let scaled = term * factor;
            (scaled - scaled.round()).abs() <= 1e-9 * scaled.abs().max(1.0)
        })
    })
}

/// A code's value as the reply spells it. `offset + k × scale` in binary
/// lands a hair off the decimal the codebook names (12.900000000000006 for
/// 12.9), so a linear value is rounded to the codebook's own decimals, which
/// is the nearest double to that decimal and moves it by far less than
/// `scale / 2`. A log1p value is no decimal of the codebook's and is left as
/// computed.
pub(crate) fn point_value(quantization: &Quantization, code: u16) -> Option<f64> {
    let value = zarr::decode_value(quantization, code)?;
    match *quantization {
        Quantization::Linear { offset, scale, .. } => Some(match linear_decimals(offset, scale) {
            Some(decimals) => {
                let factor = 10f64.powi(decimals);
                (value * factor).round() / factor
            }
            None => value,
        }),
        Quantization::Log1p { .. } => Some(value),
    }
}

/// The variable's codebook in the shape of the STAC Item's
/// `xue:quantization`, so a client knows how fine `values` are: a linear
/// codebook's values are within half its `scale` of the field, a log1p one's
/// within half a step of its logarithmic grid (`docs/api.md`).
fn quantization_json(quantization: &Quantization) -> Value {
    match *quantization {
        Quantization::Linear {
            offset,
            scale,
            minimum_code,
            maximum_code,
            nodata_code,
        } => json!({
            "type": "linear",
            "offset": offset,
            "scale": scale,
            "minimumCode": code(minimum_code),
            "maximumCode": code(maximum_code),
            "nodataCode": code(nodata_code),
        }),
        Quantization::Log1p {
            trace,
            scale,
            maximum,
            minimum_code,
            maximum_code,
            zero_code,
            overflow_code,
            nodata_code,
        } => json!({
            "type": "log1p",
            "trace": trace,
            "scale": scale,
            "maximum": maximum,
            "minimumCode": code(minimum_code),
            "maximumCode": code(maximum_code),
            "zeroCode": code(zero_code),
            "overflowCode": code(overflow_code),
            "nodataCode": code(nodata_code),
        }),
    }
}

/// One entry of the flat `variables` map: the variable's own id keys it, and
/// `bundle` says which requested bundle it belongs to, so a vector bundle's
/// components are separate entries rather than a nested `components` object.
/// Every field is always present — `label`/`unit` are `null` when the metadata
/// has none — so a client types one struct whatever it asked for.
fn variable_json(variable: &VariableMetadata, bundle: &str, values: &[Option<f64>]) -> Value {
    json!({
        "bundle": bundle,
        "label": variable.label,
        "unit": variable.unit,
        "quantization": quantization_json(&variable.quantization),
        "values": values,
    })
}

/// The values of one variable at one cell across the requested frames.
async fn read_bundle_series(
    data: &Data,
    store_base: &str,
    version: &str,
    variable: &VariableMetadata,
    cell: ProbeCell,
    indices: &[u32],
) -> Result<Vec<Option<f64>>, HttpError> {
    let layout: ArrayLayout = *data
        .text_parsed_cached(
            &format!("{store_base}/{}/zarr.json", variable.id),
            version,
            "array",
            |text| zarr::parse_array_metadata(text).map_err(storage_error),
        )
        .await?;
    // The codebook is the group's of the store being read: a series store's
    // widened variable is a uint16 array whose codes only its own codebook
    // reads.
    zarr::check_codebook(&layout, &variable.quantization).map_err(storage_error)?;
    let tile_cell = zarr::tile_cell(&layout, cell.row, cell.column).map_err(storage_error)?;
    let tile = tile_cell.tile;

    // One chunk holds a time chunk's frames, so group the frames by the chunk
    // they fall in and read each chunk once.
    let mut by_chunk: Vec<(u32, Vec<usize>)> = Vec::new();
    for (position, &frame_index) in indices.iter().enumerate() {
        let time_chunk = frame_index / layout.time_chunk;
        match by_chunk.iter_mut().find(|(chunk, _)| *chunk == time_chunk) {
            Some((_, positions)) => positions.push(position),
            None => by_chunk.push((time_chunk, vec![position])),
        }
    }

    // The index per shard the requested frames touch: one, the cell's band of
    // rows, on a store cut over the whole axis, more on one cut along it.
    let mut shard_indices: Vec<(u32, Rc<Vec<Option<zarr::ShardIndexEntry>>>)> = Vec::new();
    for (time_chunk, _) in &by_chunk {
        let (shard, _) = zarr::shard_of(&layout, *time_chunk, tile);
        if shard_indices.iter().any(|(held, _)| *held == shard) {
            continue;
        }
        let index = data
            .suffix_parsed_cached(
                &format!(
                    "{store_base}/{}",
                    zarr::shard_path(&layout, &variable.id, shard)
                ),
                zarr::shard_index_length(layout.chunks_per_shard as usize) as u64,
                version,
                |bytes| {
                    zarr::parse_shard_index(bytes, layout.chunks_per_shard as usize)
                        .map_err(storage_error)
                },
            )
            .await?;
        shard_indices.push((shard, index));
    }

    // The chunks a series touches are independent, so read them together
    // rather than one after another: on a map store the whole axis is one
    // round trip per time chunk, and reading them sequentially turned a point
    // query into twenty-seven origin round trips. Batched so a very long axis (a
    // seasonal run) does not open hundreds of origin reads at once.
    let mut values: Vec<Option<f64>> = vec![None; indices.len()];
    for batch in by_chunk.chunks(12) {
        let chunk_results = join_all(batch.iter().map(|(time_chunk, positions)| {
            let (shard, entry) = zarr::shard_of(&layout, *time_chunk, tile);
            let index = &shard_indices
                .iter()
                .find(|(held, _)| *held == shard)
                .expect("the shard's index was fetched above")
                .1;
            // A chunk the shard never held reads as the fill value, which the
            // response spells `null`.
            let entry = index.get(entry as usize).copied().flatten();
            let path = format!(
                "{store_base}/{}",
                zarr::shard_path(&layout, &variable.id, shard)
            );
            let positions = positions.clone();
            async move {
                let count = positions.len();
                let Some(entry) = entry else {
                    return Ok::<_, HttpError>((positions, vec![None; count]));
                };
                let payload = data.range(&path, entry.offset, entry.length).await?;
                let codes = zarr::decode_inner_chunk(&layout, &payload).map_err(storage_error)?;
                let mut chunk_values = Vec::with_capacity(count);
                for &position in &positions {
                    let frame_in_chunk = indices[position] - *time_chunk * layout.time_chunk;
                    let code = tile_cell
                        .code(&layout, &codes, frame_in_chunk)
                        .map_err(storage_error)?;
                    chunk_values.push(point_value(&variable.quantization, code));
                }
                Ok((positions, chunk_values))
            }
        }))
        .await;
        for result in chunk_results {
            let (positions, chunk_values) = result?;
            for (position, value) in positions.into_iter().zip(chunk_values) {
                values[position] = value;
            }
        }
    }
    Ok(values)
}

/// Where a read lands on each bundle's grid.
#[derive(Clone, Copy)]
enum Target {
    /// A coordinate, probed on each bundle's own grid.
    Point { lon: f64, lat: f64 },
    /// A cell by index, which only means one place when every requested
    /// bundle shares a grid.
    Cell { column: u32, row: u32 },
}

/// The series of the requested bundles at a target.
struct Series {
    variables: Map<String, Value>,
    cell: Option<ProbeCell>,
    times: Option<Vec<String>>,
    unit_seconds: Option<u32>,
}

fn unknown_bundle(source: &str, manifest: &Manifest, bundle_id: &str) -> HttpError {
    let available: Vec<&str> = manifest
        .bundles
        .iter()
        .map(|bundle| bundle.variable.as_str())
        .collect();
    HttpError::new(
        404,
        "unknown_variable",
        format!("source {source} has no bundle {bundle_id}"),
    )
    .with_detail(json!({ "available": available }))
}

/// The bundles to read: those asked for, each once and in the order first
/// named, or the run's first. Every one is checked against the manifest
/// before any store is read, so naming an unknown bundle costs no store read.
fn bundle_ids(
    source: &str,
    manifest: &Manifest,
    asked: &Option<Vec<String>>,
) -> Result<Vec<String>, HttpError> {
    let bundle_ids: Vec<String> = match asked {
        Some(variables) if !variables.is_empty() => {
            let mut seen = std::collections::HashSet::new();
            let mut unique = Vec::new();
            for variable in variables {
                if !seen.insert(variable.as_str()) {
                    continue;
                }
                if unique.len() == MAX_VARIABLES {
                    return Err(HttpError::new(
                        400,
                        "invalid_parameter",
                        format!("at most {MAX_VARIABLES} distinct variables per request"),
                    )
                    .with_detail(json!({ "maxVariables": MAX_VARIABLES })));
                }
                unique.push(variable.clone());
            }
            unique
        }
        _ => manifest
            .bundles
            .first()
            .map(|bundle| vec![bundle.variable.clone()])
            .unwrap_or_default(),
    };
    if bundle_ids.is_empty() {
        return Err(HttpError::new(
            404,
            "no_live_run",
            format!("source {source} publishes no bundles"),
        ));
    }
    if let Some(unknown) = bundle_ids.iter().find(|id| {
        !manifest
            .bundles
            .iter()
            .any(|bundle| &&bundle.variable == id)
    }) {
        return Err(unknown_bundle(source, manifest, unknown));
    }
    Ok(bundle_ids)
}

async fn read_series(
    data: &Data,
    source: &str,
    run: &Run,
    bundle_ids: &[String],
    time: Option<&str>,
    target: Target,
) -> Result<Series, HttpError> {
    let Run {
        manifest,
        dir,
        run_time,
    } = run;
    let mut series = Series {
        variables: Map::new(),
        cell: None,
        times: None,
        unit_seconds: None,
    };
    let mut first_grid: Option<(&str, zarr::Grid)> = None;
    // Each variable read, with its bundle and its own axis, before the axes
    // are united.
    let mut read: Vec<(VariableMetadata, String, Vec<String>, Vec<Option<f64>>)> = Vec::new();

    for bundle_id in bundle_ids {
        let bundle = manifest
            .bundles
            .iter()
            .find(|bundle| &bundle.variable == bundle_id)
            .ok_or_else(|| unknown_bundle(source, manifest, bundle_id))?;
        let store = bundle
            .series
            .as_ref()
            .or(bundle.zarr.as_ref())
            .ok_or_else(|| {
                HttpError::new(
                    404,
                    "unknown_variable",
                    format!("bundle {bundle_id} ships no store"),
                )
            })?;
        let store_base = format!("{dir}/{}", store.path);
        // A shared store holds every bundle of its tier, so the group is
        // opened for this entry's bundle; a single-bundle store ignores it.
        let group = data
            .text_shared_parsed_cached(
                &format!("{store_base}/zarr.json"),
                &store.crc32,
                &format!("group:{bundle_id}"),
                |text| zarr::parse_group_metadata_for(text, bundle_id).map_err(storage_error),
            )
            .await?;
        let metadata = &group.metadata;
        let bundle_cell = match target {
            Target::Point { lon, lat } => {
                zarr::probe_cell(&metadata.grid, lon, lat).ok_or_else(|| {
                    HttpError::new(
                        422,
                        "point_off_grid",
                        format!("point is outside the {source}/{bundle_id} grid"),
                    )
                })?
            }
            Target::Cell { column, row } => {
                let grid = metadata.grid;
                match first_grid {
                    None => first_grid = Some((bundle_id, grid)),
                    Some((first, held)) if held != grid => {
                        return Err(HttpError::new(
                            400,
                            "grid_mismatch",
                            format!(
                                "{first} and {bundle_id} are on different grids; read them in separate requests"
                            ),
                        )
                        .with_detail(json!({ "bundles": [first, bundle_id] })));
                    }
                    Some(_) => {}
                }
                zarr::grid_cell(&grid, column, row).ok_or_else(|| {
                    HttpError::new(
                        400,
                        "invalid_parameter",
                        format!(
                            "cell ({row}, {column}) is outside the {source}/{bundle_id} grid of {} rows × {} columns",
                            grid.height(), grid.width()
                        ),
                    )
                    .with_detail(json!({ "rows": grid.height(), "columns": grid.width() }))
                })?
            }
        };
        series.cell.get_or_insert(bundle_cell);
        let run_time_ref = run_time.as_deref().or(metadata.run_time.as_deref());
        let indices =
            zarr::frame_indices(&metadata.offsets, metadata.unit_seconds, run_time_ref, time)
                .map_err(|error| HttpError::new(400, "invalid_parameter", error.to_string()))?;
        let times = zarr::axis_times(
            &metadata.offsets,
            metadata.unit_seconds,
            run_time_ref,
            &indices,
        );
        series.unit_seconds.get_or_insert(metadata.unit_seconds);

        for variable in &metadata.variables {
            let values = read_bundle_series(
                data,
                &store_base,
                &store.crc32,
                variable,
                bundle_cell,
                &indices,
            )
            .await?;
            read.push((variable.clone(), bundle_id.clone(), times.clone(), values));
        }
    }

    // Bundles of one run need not share an axis (a de-accumulated rate has
    // no analysis frame), so the answer's axis is the union of theirs and
    // each variable's values are laid on it, `null` where its own axis has
    // no frame: every `values` array then matches `time.times` index for
    // index, whatever order the bundles were asked in.
    let mut union: Vec<String> = read
        .iter()
        .flat_map(|(_, _, times, _)| times.iter().cloned())
        .collect();
    union.sort();
    union.dedup();
    for (variable, bundle_id, times, values) in &read {
        let at: HashMap<&str, Option<f64>> = times
            .iter()
            .map(String::as_str)
            .zip(values.iter().copied())
            .collect();
        let aligned: Vec<Option<f64>> = union
            .iter()
            .map(|time| at.get(time.as_str()).copied().flatten())
            .collect();
        series.variables.insert(
            variable.id.clone(),
            variable_json(variable, bundle_id, &aligned),
        );
    }
    series.times = Some(union);
    Ok(series)
}

fn cell_json(cell: Option<ProbeCell>) -> Value {
    cell.map(|cell| {
        json!({
            "column": cell.column,
            "row": cell.row,
            "longitude": cell.longitude,
            "latitude": cell.latitude,
        })
    })
    .unwrap_or(Value::Null)
}

/// One point's series across the requested bundles. Returns the response body
/// and the run directory it resolved to (the `x-xue-run` header).
pub async fn read_point(data: &Data, query: &PointQuery) -> Result<(Value, String), HttpError> {
    let source = query
        .source
        .clone()
        .ok_or_else(|| HttpError::new(400, "invalid_parameter", "source is required"))?;
    let lat = query
        .lat
        .filter(|value| value.is_finite() && (-90.0..=90.0).contains(value))
        .ok_or_else(|| HttpError::new(400, "invalid_parameter", "lat must be within [-90, 90]"))?;
    let lon = query
        .lon
        .filter(|value| value.is_finite() && (-180.0..=360.0).contains(value))
        .ok_or_else(|| {
            HttpError::new(400, "invalid_parameter", "lon must be within [-180, 360]")
        })?;

    let run = resolve_run(data, &source, query.run.as_deref()).await?;
    let bundle_ids = bundle_ids(&source, &run.manifest, &query.variables)?;
    let series = read_series(
        data,
        &source,
        &run,
        &bundle_ids,
        query.time.as_deref(),
        Target::Point { lon, lat },
    )
    .await?;

    let body = json!({
        "source": source,
        "run": run.dir,
        "runTime": run.run_time,
        "request": { "lat": lat, "lon": lon, "variables": bundle_ids },
        // The requested point's zone, not the cell's: on a coarse grid the
        // cell centre can sit across a border from the point.
        "timezone": timezone::name(lon, lat),
        "cell": cell_json(series.cell),
        "time": { "unitSeconds": series.unit_seconds, "times": series.times },
        "variables": series.variables,
    });
    Ok((body, run.dir))
}

/// The parsed `/v1/cell` query.
pub struct CellQuery {
    pub source: Option<String>,
    pub run: Option<String>,
    pub row: Option<String>,
    pub column: Option<String>,
    pub variables: Option<Vec<String>>,
    pub time: Option<String>,
}

pub fn parse_cell_query(url: &Url) -> CellQuery {
    let point = parse_query(url);
    CellQuery {
        source: point.source,
        run: point.run,
        row: param(url, "row"),
        column: param(url, "column"),
        variables: point.variables,
        time: point.time,
    }
}

fn index(name: &str, value: Option<&str>) -> Result<u32, HttpError> {
    value
        .ok_or_else(|| HttpError::new(400, "invalid_parameter", format!("{name} is required")))?
        .parse()
        .map_err(|_| {
            HttpError::new(
                400,
                "invalid_parameter",
                format!("{name} must be a non-negative integer"),
            )
        })
}

/// One grid cell's series in a named run: the cacheable form of a point read.
/// `run` is required, so the answer never changes for its URL; every
/// requested bundle must be on one grid, since `row`/`column` index it.
pub async fn read_cell(data: &Data, query: &CellQuery) -> Result<(Value, String), HttpError> {
    let source = query
        .source
        .clone()
        .ok_or_else(|| HttpError::new(400, "invalid_parameter", "source is required"))?;
    let run_name = query.run.as_deref().ok_or_else(|| {
        HttpError::new(
            400,
            "invalid_parameter",
            format!("run is required; /v1/sources/{source} names the live run"),
        )
    })?;
    let row = index("row", query.row.as_deref())?;
    let column = index("column", query.column.as_deref())?;

    let run = resolve_run(data, &source, Some(run_name)).await?;
    let bundle_ids = bundle_ids(&source, &run.manifest, &query.variables)?;
    let series = read_series(
        data,
        &source,
        &run,
        &bundle_ids,
        query.time.as_deref(),
        Target::Cell { column, row },
    )
    .await?;
    // The cell's own zone: there is no requested point to prefer.
    let timezone = series
        .cell
        .and_then(|cell| timezone::name(cell.longitude, cell.latitude));

    let body = json!({
        "source": source,
        "run": run.dir,
        "runTime": run.run_time,
        "request": { "row": row, "column": column, "variables": bundle_ids },
        "timezone": timezone,
        "cell": cell_json(series.cell),
        "time": { "unitSeconds": series.unit_seconds, "times": series.times },
        "variables": series.variables,
    });
    Ok((body, run.dir))
}
