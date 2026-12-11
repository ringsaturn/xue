//! Python bindings for the Xue decoder and the native encoder.
//!
//! The decoder is [`Bundle`], the same reader the browser runs through wasm.
//! The encoder is exposed at two levels, both thin:
//!
//! * [`convert_bin`] runs the whole native conversion and hands back the same
//!   report dictionary `xuebuild.binconvert.convert_bin` returns, so a build can be
//!   driven from the existing Python tooling.
//! * The array helpers (`quantize`, `encode_residual`, `decimate`,
//!   `encode_poster`) take and return NumPy arrays through `rust-numpy`, so
//!   individual stages can be A/B-tested against `xuebuild/quantize.py` and
//!   `xuebuild/temporal.py` without running a whole build.
//!
//! Errors surface as `RuntimeError` carrying the encoder's own message, the
//! same text the Python CLI prints after `error: `. [`validate_build`]'s
//! refusal is `UnsupportedRegistry`, a `RuntimeError` of its own, so a
//! caller can tell "this wheel does not build that" from a failure.

use std::path::PathBuf;

use numpy::{PyArray1, PyReadonlyArray1, ToPyArray};
use pyo3::exceptions::{PyRuntimeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::PyDict;

use std::sync::{Arc, Mutex};

use xue::encode::columns;
use xue::encode::convert::{
    convert_bin as native_convert, decimate_codes, validate_build as native_validate_build,
    zstd_version, ConvertOptions,
};
use xue::encode::gdalio::info_json;
use xue::encode::grid::GridInfo;
use xue::encode::poster::encode_poster as native_encode_poster;
use xue::encode::registry::Registry;
use xue::encode::temporal::encode_residual as native_encode_residual;
use xue::encode::zarrstore;

fn to_py_error(error: xue::encode::EncodeError) -> PyErr {
    PyRuntimeError::new_err(error.to_string())
}

pyo3::create_exception!(
    _native,
    UnsupportedRegistry,
    PyRuntimeError,
    "This wheel does not build the source from the registry document it was handed."
);

/// The registry document (`docs/registry.md`) a caller hands in as JSON
/// text — `xuebuild.registry.document_json()` — parsed and validated whole
/// before anything is read. A document outside the closed sets this wheel
/// implements is refused here, with the field and value named.
///
/// A caller hands in the same half-megabyte document on every `quantize`
/// and `convert_bin`, so the last one parsed is kept and reused while the
/// text is unchanged.
fn parse_registry(text: &str) -> PyResult<Arc<Registry>> {
    static LAST: Mutex<Option<(String, Arc<Registry>)>> = Mutex::new(None);
    let mut last = LAST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((held, registry)) = last.as_ref() {
        if held == text {
            return Ok(Arc::clone(registry));
        }
    }
    let registry = Registry::parse(text).map_err(to_py_error)?;
    *last = Some((text.to_owned(), Arc::clone(&registry)));
    Ok(registry)
}

/// Turn a `serde_json::Value` into the equivalent Python object, so the report
/// reads like the dictionary the Python encoder returns rather than a string.
fn to_python(python: Python<'_>, value: &serde_json::Value) -> PyResult<Py<PyAny>> {
    Ok(match value {
        serde_json::Value::Null => python.None(),
        serde_json::Value::Bool(inner) => inner.into_pyobject(python)?.to_owned().into(),
        serde_json::Value::Number(inner) => {
            if let Some(integer) = inner.as_i64() {
                integer.into_pyobject(python)?.into_any().unbind()
            } else {
                inner
                    .as_f64()
                    .unwrap_or(f64::NAN)
                    .into_pyobject(python)?
                    .into_any()
                    .unbind()
            }
        }
        serde_json::Value::String(inner) => inner.into_pyobject(python)?.into_any().unbind(),
        serde_json::Value::Array(items) => {
            let list = pyo3::types::PyList::empty(python);
            for item in items {
                list.append(to_python(python, item)?)?;
            }
            list.into_any().unbind()
        }
        serde_json::Value::Object(entries) => {
            let mapping = PyDict::new(python);
            for (key, item) in entries {
                mapping.set_item(key, to_python(python, item)?)?;
            }
            mapping.into_any().unbind()
        }
    })
}

/// A complete `.xue` file, opened and validated.
///
/// The same reader the browser runs through wasm, so a bundle that decodes
/// here decodes there. Every plane comes back as a `uint8` NumPy array of
/// `width * height` quantized codes — what the shader uploads to an R8
/// texture — which the metadata's `quantization` block turns back into
/// physical values.
///
/// The file is held in memory. Reading a 75 MB wind bundle to decode one
/// frame works, but the streaming reader in the Rust crate is what a client
/// that only wants a few frames should use.
#[pyclass]
struct Bundle {
    inner: xue::Bundle,
}

#[pymethods]
impl Bundle {
    /// Open a bundle from its bytes, validating the whole structure.
    #[new]
    fn new(data: &[u8]) -> PyResult<Self> {
        xue::Bundle::open(data)
            .map(|inner| Self { inner })
            .map_err(|error| PyValueError::new_err(error.0))
    }

    /// Open a bundle from a path.
    #[staticmethod]
    fn open(path: PathBuf) -> PyResult<Self> {
        let data = std::fs::read(&path)?;
        Self::new(&data)
    }

    /// The metadata block, parsed. `docs/bundle.md` is the normative
    /// description of what is in it.
    #[getter]
    fn metadata(&self, python: Python<'_>) -> PyResult<Py<PyAny>> {
        let value: serde_json::Value = serde_json::from_str(self.inner.metadata_json())
            .map_err(|error| PyValueError::new_err(error.to_string()))?;
        to_python(python, &value)
    }

    /// The metadata block as it is stored, without a parse.
    #[getter]
    fn metadata_json(&self) -> &str {
        self.inner.metadata_json()
    }

    /// The file-local numeric ids of this bundle's variables, 1..n in the
    /// order the metadata lists them. They are not stable across bundles or
    /// sessions: identity is the metadata's GRIB2 `parameter` block.
    #[getter]
    fn variable_ids(&self) -> Vec<u8> {
        self.inner.variable_ids().to_vec()
    }

    /// Every frame offset on the bundle's time axis, in order. An offset is
    /// worth `unit_seconds` seconds from the run time — for every forecast
    /// source that makes it the forecast hour.
    #[getter]
    fn frame_offsets(&self) -> Vec<u16> {
        self.inner.frame_offsets().to_vec()
    }

    /// Seconds one frame offset is worth. 3600 for every forecast source; the
    /// radar mosaic publishes every six minutes and says 360.
    #[getter]
    fn unit_seconds(&self) -> u32 {
        self.inner.unit_seconds()
    }

    #[getter]
    fn frame_count(&self) -> u32 {
        self.inner.frame_count()
    }

    /// Points per plane, `grid.width * grid.height`.
    #[getter]
    fn plane_length(&self) -> usize {
        self.inner.plane_length()
    }

    /// The tile size `(width, height)` this file is cut with, or `None` for a
    /// plane-major container v1 file.
    ///
    /// Container v2 stores a payload per tile per temporal group rather than
    /// per whole plane, which is what makes :meth:`series` cheap.
    #[getter]
    fn tile(&self) -> Option<(u32, u32)> {
        self.inner
            .tile_geometry()
            .map(|geometry| (geometry.tile_width, geometry.tile_height))
    }

    /// The tile grid `(columns, rows)`, or `None` for a v1 file.
    #[getter]
    fn tile_grid(&self) -> Option<(u32, u32)> {
        self.inner
            .tile_geometry()
            .map(|geometry| (geometry.columns(), geometry.rows()))
    }

    /// Decode one plane to its quantized codes.
    ///
    /// Reconstruction follows the predictor the index records — RAW codes, a
    /// residual added to its anchor (v1), or a chunk's chain against the
    /// previous frame (v2) — and the result is checked against the CRC-32 the
    /// encoder wrote, so a corrupt file raises rather than returning wrong
    /// numbers.
    fn decode<'py>(
        &mut self,
        python: Python<'py>,
        variable_id: u8,
        frame_offset: u16,
    ) -> PyResult<Bound<'py, PyArray1<u8>>> {
        let plane = self
            .inner
            .decode_frame(xue::FrameRequest {
                variable_id,
                frame_offset,
            })
            .map_err(|error| PyValueError::new_err(error.0))?;
        Ok(plane.to_pyarray(python))
    }

    /// One grid cell's code on every frame of the axis, in axis order.
    ///
    /// Container v2 only. The cost is one chunk per temporal group of the
    /// single tile holding the cell — a few tens of KB for a whole 240-hour
    /// series — rather than a decode of every plane, which is the reason the
    /// container is tiled at all. `column` and `row` index the metadata grid,
    /// column 0 and row 0 being its first cell (`firstLongitude` and
    /// `firstLatitude`, or `x0` and `y0` of a projected grid).
    fn series<'py>(
        &mut self,
        python: Python<'py>,
        variable_id: u8,
        column: u32,
        row: u32,
    ) -> PyResult<Bound<'py, PyArray1<u8>>> {
        let series = self
            .inner
            .decode_series(variable_id, column, row)
            .map_err(|error| PyValueError::new_err(error.0))?;
        Ok(series.to_pyarray(python))
    }

    /// Drop the decode cache: a v1 reader keeps the anchor plane it last
    /// reconstructed, a v2 reader the chunks of the group it last read.
    fn clear_cache(&mut self) {
        self.inner.clear_cache();
    }

    fn __repr__(&self) -> String {
        format!(
            "<xue.Bundle v{} {} variable(s), {} frames of {} points>",
            if self.inner.tile_geometry().is_some() {
                2
            } else {
                1
            },
            self.inner.variable_ids().len(),
            self.inner.frame_count(),
            self.inner.plane_length()
        )
    }
}

/// Convert gridded input into per-variable Xue bundles.
///
/// Mirrors `xuebuild.binconvert.convert_bin`, minus the live pointer (`latest_path` and `run_id` are accepted and ignored).
/// Returns the build report as a dictionary. `registry` is the registry document
/// as JSON text (`xuebuild.registry.document_json()`): the variables,
/// bundles and sources the build is made from, which this wheel carries no
/// table of. `zarr` writes each bundle's Zarr store straight from the codes
/// (the default), `container` its `.xue` too (off by default; a build needs
/// at least one of the two); `series_bundle_ids` names the full-resolution
/// bundles that also ship a series store.
#[pyfunction]
#[pyo3(signature = (
    inputs,
    output_dir,
    *,
    registry,
    profile = "quality".to_string(),
    model = "gfs".to_string(),
    zstd_level = None,
    require_complete = false,
    expected_hours = 120,
    manifest_path = None,
    latest_path = None,
    run_id = None,
    force = false,
    skip_variants = false,
    bbox = None,
    bundle_ids = None,
    last_hour = None,
    extract_workers = None,
    compress_workers = None,
    verbose = false,
    zarr = true,
    container = false,
    series_bundle_ids = None,
))]
#[allow(clippy::too_many_arguments, clippy::fn_params_excessive_bools)]
fn convert_bin(
    python: Python<'_>,
    inputs: Vec<PathBuf>,
    output_dir: PathBuf,
    registry: &str,
    profile: String,
    model: String,
    zstd_level: Option<i32>,
    require_complete: bool,
    expected_hours: i64,
    manifest_path: Option<PathBuf>,
    latest_path: Option<PathBuf>,
    run_id: Option<String>,
    force: bool,
    skip_variants: bool,
    bbox: Option<(f64, f64, f64, f64)>,
    bundle_ids: Option<Vec<String>>,
    last_hour: Option<i64>,
    extract_workers: Option<usize>,
    compress_workers: Option<usize>,
    verbose: bool,
    zarr: bool,
    container: bool,
    series_bundle_ids: Option<Vec<String>>,
) -> PyResult<Py<PyAny>> {
    // Retired: the wheel writes no live pointer (`native.py` writes it once
    // the manifest is final). Still accepted so callers that pass
    // `latest_path=None, run_id=None` keep working; the next release drops them.
    let _ = (latest_path, run_id);
    let defaults = ConvertOptions::default();
    let options = ConvertOptions {
        profile,
        model,
        zstd_level: zstd_level.unwrap_or(defaults.zstd_level),
        require_complete,
        expected_hours,
        manifest_path,
        force,
        skip_variants,
        bbox,
        bundle_ids,
        last_hour,
        extract_workers: extract_workers.unwrap_or(defaults.extract_workers),
        compress_workers: compress_workers.unwrap_or(defaults.compress_workers),
        verbose,
        zarr,
        container,
        series_bundle_ids: series_bundle_ids.unwrap_or_default(),
    };
    let registry = parse_registry(registry)?;
    // The conversion is long and holds no Python objects; releasing the GIL
    // lets a caller keep using the interpreter while it runs.
    let report = python
        .detach(|| native_convert(&inputs, &output_dir, &options, &registry))
        .map_err(to_py_error)?;
    to_python(python, &report)
}

/// Whether this wheel builds `model` from `registry` with `profile` and
/// `bundle_ids` (every bundle the document publishes when `None`).
///
/// Decided from the document alone, by the same checks `convert_bin` makes
/// before it reads anything: nothing is read or written. Returns `None`
/// when it does; raises `UnsupportedRegistry` naming the reason when the
/// document, the source, the profile or a bundle is one this wheel does not
/// implement. The caller hands in its own tree's document, so every refusal
/// here means an older wheel, never a wrong argument; anything else that
/// escapes is a bug.
#[pyfunction]
#[pyo3(signature = (*, registry, model, profile = "quality".to_string(), bundle_ids = None))]
fn validate_build(
    registry: &str,
    model: String,
    profile: String,
    bundle_ids: Option<Vec<String>>,
) -> PyResult<()> {
    let registry = Registry::parse(registry)
        .map_err(|error| UnsupportedRegistry::new_err(error.to_string()))?;
    let options = ConvertOptions {
        model,
        profile,
        bundle_ids,
        ..ConvertOptions::default()
    };
    native_validate_build(&options, &registry)
        .map(|_| ())
        .map_err(|error| UnsupportedRegistry::new_err(error.to_string()))
}

/// One plane of codes as `write_store` takes it: the byte codes of every map
/// codebook, or a series codebook's sixteen-bit ones.
#[derive(FromPyObject)]
enum CodePlane<'py> {
    Bytes(PyReadonlyArray1<'py, u8>),
    Wide(PyReadonlyArray1<'py, u16>),
}

/// Write one bundle's Zarr v3 store straight from its codes.
///
/// The native counterpart of `xuebuild.zarrstore.write_store` over a
/// `CodesSource`, for holding the two writers to the same bytes without a
/// whole build. `metadata_json` is the bundle's metadata document;
/// `variables` lists `(id, previous, planes)` in the metadata's order, each
/// plane a flat array of `width * height` codes: `uint8`, or `uint16` for a
/// series store's widened variable, whose metadata names its sixteen-bit
/// codebook (`zarrstore.series_metadata`); one variable's planes share one
/// type. `tile` is the `(width, height)` the bundle is cut with. `series`
/// writes the series layout over `block` instead, a shard of it holding at most
/// `shard_codes` codes. Returns the store report.
#[pyfunction]
#[pyo3(signature = (metadata_json, variables, tile, path, *, delta = false, series = false, block = None, shard_codes = None, workers = None))]
#[allow(clippy::too_many_arguments)]
fn write_store<'py>(
    python: Python<'py>,
    metadata_json: &str,
    variables: Vec<(String, bool, Vec<CodePlane<'py>>)>,
    tile: (usize, usize),
    path: PathBuf,
    delta: bool,
    series: bool,
    block: Option<(usize, usize)>,
    shard_codes: Option<usize>,
    workers: Option<usize>,
) -> PyResult<Py<PyAny>> {
    let metadata: serde_json::Value = serde_json::from_str(metadata_json)
        .map_err(|error| PyValueError::new_err(format!("metadata is not JSON: {error}")))?;
    // Each variable's planes copied out of the interpreter: byte planes, or
    // sixteen-bit ones for a widened variable.
    let mut owned: Vec<(String, bool, Vec<Vec<u8>>, Option<Vec<Vec<u16>>>)> =
        Vec::with_capacity(variables.len());
    for (id, previous, planes) in &variables {
        let mut bytes = Vec::new();
        let mut wide = Vec::new();
        for plane in planes {
            match plane {
                CodePlane::Bytes(plane) => bytes.push(plane.as_slice()?.to_vec()),
                CodePlane::Wide(plane) => wide.push(plane.as_slice()?.to_vec()),
            }
        }
        if !bytes.is_empty() && !wide.is_empty() {
            return Err(PyValueError::new_err(format!(
                "{id}: uint8 and uint16 planes in one variable; its codebook's codes are one type"
            )));
        }
        let wide = (!wide.is_empty()).then_some(wide);
        owned.push((id.clone(), *previous, bytes, wide));
    }
    let workers = workers.unwrap_or_else(|| {
        std::thread::available_parallelism().map_or(4, std::num::NonZeroUsize::get)
    });
    let report = python
        .detach(|| {
            let codes = zarrstore::StoreCodes {
                metadata: &metadata,
                variables: owned
                    .iter()
                    .map(|(id, previous, planes, _)| zarrstore::StoreVariable {
                        id: id.clone(),
                        previous: *previous,
                        planes: planes.iter().map(Vec::as_slice).collect(),
                    })
                    .collect(),
                tile,
            };
            let held: Vec<(&str, zarrstore::WidePlanes<'_>)> = owned
                .iter()
                .filter_map(|(id, _, _, wide)| {
                    wide.as_ref().map(|planes| {
                        (
                            id.as_str(),
                            zarrstore::WidePlanes(planes.iter().map(Vec::as_slice).collect()),
                        )
                    })
                })
                .collect();
            let wide: Vec<zarrstore::WideVariable<'_>> = held
                .iter()
                .map(|(id, planes)| zarrstore::WideVariable {
                    id: (*id).to_owned(),
                    codes: planes,
                })
                .collect();
            let pool = zarrstore::compression_pool(workers)?;
            let layout = series.then(|| block.unwrap_or(zarrstore::SERIES_BLOCK));
            let shard_codes = shard_codes.unwrap_or(zarrstore::SERIES_SHARD_CODES);
            zarrstore::write_store_cut(&codes, &wide, &path, delta, layout, shard_codes, &pool)
        })
        .map_err(to_py_error)?;
    let mut value = report.to_value();
    // Byte identity with the reference holds only for the same libzstd, so
    // a caller comparing the two needs to know which one wrote this.
    if let Some(object) = value.as_object_mut() {
        object.insert("zstdVersion".into(), serde_json::json!(zstd_version()));
    }
    to_python(python, &value)
}

/// Cut a run's column store from its finished map stores, and from the
/// series store a widened surface member's plan entry names.
///
/// The native counterpart of `xuebuild.columns.write_column_store`
/// (`docs/zarr-profile.md`, "Column store"). `plan` is the plan document as
/// JSON text: `columnsPlan` 1 and the `arrays`, each an id, a predictor, the
/// levels of a levelled array and the members, whose `store` is relative to
/// `run_directory`. Everything else is read from the stores. `output` must not
/// exist; `jobs` defaults to one per core and moves no byte. Returns `path`,
/// `byteLength`, `crc32` and `arrays`, each array's shard bytes, and
/// `zstdVersion`.
#[pyfunction]
#[pyo3(signature = (run_directory, plan, output, *, jobs = None))]
fn write_columns(
    python: Python<'_>,
    run_directory: PathBuf,
    plan: &str,
    output: PathBuf,
    jobs: Option<usize>,
) -> PyResult<Py<PyAny>> {
    let jobs = jobs.filter(|&jobs| jobs > 0).unwrap_or_else(|| {
        std::thread::available_parallelism().map_or(4, std::num::NonZeroUsize::get)
    });
    let report = python
        .detach(|| columns::write_columns(&run_directory, plan, &output, jobs))
        .map_err(to_py_error)?;
    let mut value = report.to_value();
    // As `write_store`: byte identity holds only for the same libzstd.
    if let Some(object) = value.as_object_mut() {
        object.insert("zstdVersion".into(), serde_json::json!(zstd_version()));
    }
    to_python(python, &value)
}

/// Quantize one plane of physical values with a variable's codebook, read
/// from the registry document's `quantization.<profile>` block.
///
/// The NumPy counterpart of `xuebuild.quantize.PROFILES[profile][variable_id]`.
#[pyfunction]
#[pyo3(signature = (profile, variable_id, values, *, registry))]
fn quantize<'py>(
    python: Python<'py>,
    profile: &str,
    variable_id: &str,
    values: PyReadonlyArray1<'py, f64>,
    registry: &str,
) -> PyResult<Bound<'py, PyArray1<u8>>> {
    let book = parse_registry(registry)?
        .codebook(profile, variable_id)
        .map_err(to_py_error)?;
    let values = values.as_slice()?;
    let mut codes = vec![0u8; values.len()];
    book.quantize(values, &mut codes).map_err(to_py_error)?;
    Ok(codes.to_pyarray(python))
}

/// One-byte modulo-256 wrapping residual, the container's only predictor
/// arithmetic.
#[pyfunction]
fn encode_residual<'py>(
    python: Python<'py>,
    current: PyReadonlyArray1<'py, u8>,
    base: PyReadonlyArray1<'py, u8>,
) -> PyResult<Bound<'py, PyArray1<u8>>> {
    let residual =
        native_encode_residual(current.as_slice()?, base.as_slice()?).map_err(to_py_error)?;
    Ok(residual.to_pyarray(python))
}

/// Reduced copy of one quantized plane: every `factor`-th row and column
/// from row and column 0 (the half tier's rows/columns 0, 2, 4, … by
/// default), the sampling `decimate_codes(codes, grid, factor)` in
/// `xuebuild/ladder.py` applies for every rung of the resolution ladder.
#[pyfunction]
#[pyo3(signature = (codes, width, height, factor = 2))]
fn decimate<'py>(
    python: Python<'py>,
    codes: PyReadonlyArray1<'py, u8>,
    width: usize,
    height: usize,
    factor: usize,
) -> PyResult<Bound<'py, PyArray1<u8>>> {
    if factor == 0 {
        return Err(PyValueError::new_err("decimation factor must be positive"));
    }
    let codes = codes.as_slice()?;
    if codes.len() < width * height {
        return Err(PyValueError::new_err(format!(
            "plane holds {} codes, fewer than {width} x {height}",
            codes.len()
        )));
    }
    // The sampling reads the grid's shape alone; the georeference is a
    // placeholder.
    let grid = GridInfo::new(width, height, -180.0, 90.0, 360.0 / width as f64, -1.0);
    Ok(decimate_codes(codes, &grid, factor).to_pyarray(python))
}

/// The subset of `gdalinfo -json` that `xuebuild` reads, from the GDAL linked
/// into this wheel.
///
/// `name` is a GDAL connection string, not necessarily a filesystem path:
/// the observation path passes `NETCDF:"file.nc":cref`.
///
/// This exists so a build that converts through the native encoder needs no
/// system GDAL at all — the inspection pass that used to shell out to
/// `gdalinfo` was the last thing that did. Only the keys `xuebuild` consumes
/// are reported: `size`, `geoTransform`, dataset `metadata`, and per-band
/// `band`, `description`, `unit`, `scale`, `offset`, `noDataValue` and
/// `metadata`.
#[pyfunction]
fn gdal_info(python: Python<'_>, name: PathBuf) -> PyResult<Py<PyAny>> {
    let info = info_json(&name).map_err(to_py_error)?;
    to_python(python, &info)
}

/// Encode one quantized plane as a first-frame poster; returns
/// `(payload, width, height)`.
#[pyfunction]
fn encode_poster<'py>(
    codes: PyReadonlyArray1<'py, u8>,
    width: usize,
    height: usize,
) -> PyResult<(Vec<u8>, usize, usize)> {
    // Only the extent matters to the poster encoder; the origin and steps go
    // unread, so a placeholder grid keeps the signature small.
    let grid = GridInfo::new(width, height, -180.0, 90.0, 360.0 / width as f64, -1.0);
    let (payload, poster_grid) =
        native_encode_poster(codes.as_slice()?, &grid).map_err(to_py_error)?;
    Ok((payload, poster_grid.width, poster_grid.height))
}

#[pymodule]
fn _native(module: &Bound<'_, PyModule>) -> PyResult<()> {
    module.add("__doc__", "Xue bundle decoder and native encoder")?;
    module.add_class::<Bundle>()?;
    module.add_function(wrap_pyfunction!(convert_bin, module)?)?;
    module.add_function(wrap_pyfunction!(validate_build, module)?)?;
    module.add(
        "UnsupportedRegistry",
        module.py().get_type::<UnsupportedRegistry>(),
    )?;
    module.add_function(wrap_pyfunction!(quantize, module)?)?;
    module.add_function(wrap_pyfunction!(encode_residual, module)?)?;
    module.add_function(wrap_pyfunction!(decimate, module)?)?;
    module.add_function(wrap_pyfunction!(encode_poster, module)?)?;
    module.add_function(wrap_pyfunction!(gdal_info, module)?)?;
    module.add_function(wrap_pyfunction!(write_store, module)?)?;
    module.add_function(wrap_pyfunction!(write_columns, module)?)?;
    Ok(())
}
