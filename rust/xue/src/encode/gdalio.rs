//! A thin safe wrapper over the handful of GDAL C entry points the encoder
//! needs.
//!
//! The Python encoder shells out to `gdalinfo -json` and `gdal_translate -of
//! ENVI -ot Float64`; this reads the same numbers in process, which is the
//! whole point of the experiment — a production GFS run wrote and re-read
//! several gigabytes of intermediate ENVI files per build.
//!
//! Only `gdal-sys` (georust's GDAL FFI crate) is used, not the high-level
//! `gdal` crate: as of `gdal` 0.19 the safe wrapper does not compile against
//! GDAL 3.13, whose `GDALDataType` and `GDALRasterIOExtraArg` changed shape.
//! The surface used here is a dozen stable C functions, so binding them
//! directly costs less than pinning an older GDAL.

use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::path::Path;
use std::ptr;
use std::sync::{Mutex, MutexGuard, Once};

use gdal_sys::{
    CPLErr, CPLGetLastErrorMsg, GDALAccess, GDALAllRegister, GDALClose, GDALDataType, GDALDatasetH,
    GDALGetDescription, GDALGetGeoTransform, GDALGetMetadata, GDALGetRasterBand,
    GDALGetRasterCount, GDALGetRasterNoDataValue, GDALGetRasterOffset, GDALGetRasterScale,
    GDALGetRasterUnitType, GDALGetRasterXSize, GDALGetRasterYSize, GDALGetSpatialRef, GDALOpen,
    GDALRWFlag, GDALRasterIO, OSRExportToWktEx, VSIFree,
};

use crate::encode::errors::{EncodeError, Result};

static REGISTER: Once = Once::new();

/// Serializes access to GDAL's netCDF driver.
///
/// libnetcdf and the HDF5 library under it are not thread-safe, and GDAL does
/// not lock for them: opening and reading one file from several threads at
/// once fails with "netCDF chunk fetch failed: NetCDF: HDF error". The Python
/// encoder never met this because every extraction was its own
/// `gdal_translate` process. GRIB reads are unaffected and stay parallel.
static NETCDF: Mutex<()> = Mutex::new(());

/// Whether a GDAL connection string names a dataset that must be read under
/// [`netcdf_guard`]. NetCDF subdatasets are spelled `NETCDF:"<file>":<var>`.
pub fn needs_serial_access(name: &Path) -> bool {
    name.to_string_lossy().starts_with("NETCDF:")
}

/// Hold this for as long as a netCDF dataset is open and being read.
pub fn netcdf_guard() -> MutexGuard<'static, ()> {
    // A poisoned lock only means some other worker failed mid-read; the driver
    // itself is no worse off, and the error has already been reported.
    NETCDF
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn register() {
    // SAFETY: GDALAllRegister takes no arguments; `Once` runs it a single
    // time, before any other GDAL call in this module.
    REGISTER.call_once(|| unsafe { GDALAllRegister() });
}

fn last_error() -> String {
    // SAFETY: CPLGetLastErrorMsg never returns null (an empty string when
    // there is no error) and the buffer is thread-local, so it stays valid
    // until this thread's next GDAL call; it is copied out before that.
    let message = unsafe { CStr::from_ptr(CPLGetLastErrorMsg()) };
    message.to_string_lossy().trim().to_string()
}

/// One band's default-domain metadata plus its description, the two things
/// `gdalinfo -json` reports that record matching reads.
#[derive(Debug, Clone, Default)]
pub struct BandInfo {
    pub number: usize,
    pub description: String,
    pub metadata: HashMap<String, String>,
    /// The band's unit string, what `gdalinfo -json` reports as `unit`.
    pub unit: String,
    pub scale: f64,
    pub offset: f64,
    pub nodata: Option<f64>,
}

impl BandInfo {
    pub fn item(&self, key: &str) -> &str {
        self.metadata.get(key).map_or("", String::as_str)
    }
}

/// An open GDAL dataset. Not `Sync`: GDAL dataset handles must not be shared
/// between threads, so each worker opens its own.
pub struct Dataset {
    handle: GDALDatasetH,
    width: usize,
    height: usize,
}

impl Dataset {
    /// Open a dataset read-only. `name` is a GDAL connection string, not
    /// necessarily a filesystem path — the observation path passes
    /// `NETCDF:"file.nc":cref`.
    ///
    /// Crate-private because it is sound only while the caller holds
    /// [`netcdf_guard`] for a name that [`needs_serial_access`]: the netCDF
    /// driver is not thread-safe, and a public safe `open` would let two
    /// threads outside the crate race inside it. Every caller here takes the
    /// guard; outside callers go through [`info_json`], which does.
    pub(crate) fn open(name: &Path) -> Result<Self> {
        register();
        let text = name.to_string_lossy().into_owned();
        let c_name = CString::new(text.clone()).map_err(|_| {
            EncodeError::conversion(format!("dataset name contains a NUL byte: {text}"))
        })?;
        // SAFETY: `c_name` is a NUL-terminated string alive for the call, and
        // GDAL has been registered above.
        let handle = unsafe { GDALOpen(c_name.as_ptr(), GDALAccess::GA_ReadOnly) };
        if handle.is_null() {
            return Err(EncodeError::conversion(format!(
                "cannot open {text}: {}",
                last_error()
            )));
        }
        // SAFETY: `handle` is a non-null dataset just returned by GDALOpen.
        let width = unsafe { GDALGetRasterXSize(handle) };
        // SAFETY: as above.
        let height = unsafe { GDALGetRasterYSize(handle) };
        if width <= 0 || height <= 0 {
            // SAFETY: `handle` is open and owned here; it is not stored in a
            // `Dataset`, so Drop will not close it a second time.
            unsafe { GDALClose(handle) };
            return Err(EncodeError::conversion(format!("{text} has an empty grid")));
        }
        Ok(Self {
            handle,
            width: width as usize,
            height: height as usize,
        })
    }

    pub fn size(&self) -> (usize, usize) {
        (self.width, self.height)
    }

    pub fn band_count(&self) -> usize {
        // SAFETY: `self.handle` is non-null and open for as long as `self`
        // lives (`open` rejects null, only Drop closes it). The same holds
        // for every `self.handle` use below.
        (unsafe { GDALGetRasterCount(self.handle) }).max(0) as usize
    }

    /// The geotransform as `gdalinfo -json` reports it (`as_gdalinfo_json`),
    /// not the doubles GDAL holds: the reference encoder reads its grid out
    /// of that text, and this is what both the native grid and the wheel's
    /// `gdal_info` ([`info_json`]) are built from.
    pub fn geo_transform(&self) -> Result<[f64; 6]> {
        let mut transform = [0f64; 6];
        // SAFETY: open handle (see `band_count`); GDAL writes exactly six
        // doubles, which is the array's length.
        let status = unsafe { GDALGetGeoTransform(self.handle, transform.as_mut_ptr()) };
        if status != CPLErr::CE_None {
            return Err(EncodeError::conversion(format!(
                "dataset has no geotransform: {}",
                last_error()
            )));
        }
        Ok(transform.map(as_gdalinfo_json))
    }

    /// The dataset's coordinate system as WKT2, the text `gdalinfo -json`
    /// prints under `coordinateSystem.wkt` (the same export options:
    /// `FORMAT=WKT2`, multi-line); empty when the dataset declares none.
    /// A projected source (HRRR's Lambert conformal grid) is recognised
    /// from it (`reproject::lambert_conformal_from_wkt`).
    pub fn projection_wkt(&self) -> String {
        // SAFETY: open handle (see `band_count`). The reference it returns is
        // owned by the dataset, which `&self` keeps open, and is not released.
        let reference = unsafe { GDALGetSpatialRef(self.handle) };
        if reference.is_null() {
            return String::new();
        }
        let format = CString::new("FORMAT=WKT2").expect("static option");
        let multiline = CString::new("MULTILINE=YES").expect("static option");
        let options = [format.as_ptr(), multiline.as_ptr(), ptr::null()];
        let mut text: *mut std::ffi::c_char = ptr::null_mut();
        // SAFETY: `reference` is non-null; `options` is a null-terminated
        // array of NUL-terminated strings that outlive the call; `text` is a
        // valid out-pointer.
        let status = unsafe { OSRExportToWktEx(reference, &mut text, options.as_ptr()) };
        if status != gdal_sys::OGRErr::OGRERR_NONE || text.is_null() {
            return String::new();
        }
        // SAFETY: on success `text` is a non-null NUL-terminated string this
        // function owns until the VSIFree below.
        let wkt = unsafe { CStr::from_ptr(text) }
            .to_string_lossy()
            .into_owned();
        // SAFETY: the string is CPLMalloc'd and freed exactly once, after the
        // copy above; VSIFree is CPLFree by another name.
        unsafe { VSIFree(text.cast()) };
        wkt
    }

    /// Dataset-level metadata of one domain (`""` is the default domain).
    pub fn metadata(&self, domain: &str) -> HashMap<String, String> {
        let domain = CString::new(domain).unwrap_or_default();
        // SAFETY: open handle (see `band_count`), and `domain` is
        // NUL-terminated. The list is owned by the dataset and read by
        // `string_list` before `&self` is released.
        let list = unsafe { GDALGetMetadata(self.handle.cast(), domain.as_ptr()) };
        string_list(list)
    }

    fn band(&self, number: usize) -> Result<gdal_sys::GDALRasterBandH> {
        // SAFETY: open handle (see `band_count`). An out-of-range number
        // (including one that wraps negative in the cast) returns null,
        // which is checked.
        let handle = unsafe { GDALGetRasterBand(self.handle, number as i32) };
        if handle.is_null() {
            return Err(EncodeError::conversion(format!(
                "band {number} does not exist"
            )));
        }
        Ok(handle)
    }

    pub fn band_info(&self, number: usize) -> Result<BandInfo> {
        let band = self.band(number)?;
        let empty = CString::new("").expect("empty string");
        // SAFETY: for this and the calls below, `band` is a non-null band of the
        // open dataset, owned by it and valid while `&self` is borrowed. The
        // metadata list is copied out by `string_list` at once. The
        // description and unit type are never null (GDAL returns "" for
        // none) and are copied before any other call on the band. The
        // `has_*` out-pointers are valid locals.
        let metadata = string_list(unsafe { GDALGetMetadata(band.cast(), empty.as_ptr()) });
        // SAFETY: see above.
        let description = unsafe { CStr::from_ptr(GDALGetDescription(band.cast())) }
            .to_string_lossy()
            .into_owned();
        // SAFETY: see above.
        let unit = unsafe { CStr::from_ptr(GDALGetRasterUnitType(band)) }
            .to_string_lossy()
            .into_owned();
        let mut has_scale = 0;
        // SAFETY: see above.
        let scale = unsafe { GDALGetRasterScale(band, &mut has_scale) };
        let mut has_offset = 0;
        // SAFETY: see above.
        let offset = unsafe { GDALGetRasterOffset(band, &mut has_offset) };
        let mut has_nodata = 0;
        // SAFETY: see above.
        let nodata = unsafe { GDALGetRasterNoDataValue(band, &mut has_nodata) };
        Ok(BandInfo {
            number,
            description,
            metadata,
            unit,
            scale: if has_scale != 0 { scale } else { 1.0 },
            offset: if has_offset != 0 { offset } else { 0.0 },
            nodata: (has_nodata != 0).then_some(nodata),
        })
    }

    pub fn bands(&self) -> Result<Vec<BandInfo>> {
        (1..=self.band_count()).map(|n| self.band_info(n)).collect()
    }

    /// Read one whole band as float64, in the dataset's own layout — the same
    /// bytes `gdal_translate -of ENVI -ot Float64` would have written.
    pub fn read_band_f64(&self, number: usize) -> Result<Vec<f64>> {
        let band = self.band(number)?;
        let mut values = vec![0f64; self.width * self.height];
        // SAFETY: `band` belongs to the open dataset. The buffer holds
        // width × height f64s, exactly the buffer size and type passed, with
        // zero spacings meaning tightly packed. Width and height came from
        // GDAL as positive `c_int`s, so the casts back are lossless.
        let status = unsafe {
            GDALRasterIO(
                band,
                GDALRWFlag::GF_Read,
                0,
                0,
                self.width as i32,
                self.height as i32,
                values.as_mut_ptr().cast(),
                self.width as i32,
                self.height as i32,
                GDALDataType::GDT_Float64,
                0,
                0,
            )
        };
        if status != CPLErr::CE_None {
            return Err(EncodeError::conversion(format!(
                "cannot read band {number}: {}",
                last_error()
            )));
        }
        Ok(values)
    }
}

impl Drop for Dataset {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: the handle is open and owned by this Dataset alone; it
            // is nulled right after, so it is closed once.
            unsafe { GDALClose(self.handle) };
            self.handle = ptr::null_mut();
        }
    }
}

// SAFETY: a Dataset owns its handle exclusively and is not `Sync`, so only one
// thread uses it at a time; GDAL allows a dataset handle to move between
// threads under that condition. Moving one to the thread that will read it is
// what the extract pool does.
unsafe impl Send for Dataset {}

/// The subset of `gdalinfo -json` that `xuebuild` actually reads, from the
/// linked GDAL rather than the CLI.
///
/// `xuebuild/gdal.py` uses this to inspect GRIB and netCDF inputs without a
/// system `gdalinfo` on PATH — a scheduled build converting through the
/// native encoder then needs no system GDAL at all. Only the keys the Python
/// side consumes are emitted; this is deliberately not a general
/// reimplementation of `gdalinfo`, and the fields are pinned by
/// `tests/test_gdalinfo.py`, which diffs them against the real CLI.
///
/// A dataset with no geotransform simply omits the key, the way `gdalinfo`
/// does; the caller decides whether that is fatal.
pub fn info_json(name: &Path) -> Result<serde_json::Value> {
    let _serial = needs_serial_access(name).then(netcdf_guard);
    let dataset = Dataset::open(name)?;
    let (width, height) = dataset.size();

    let mut info = serde_json::Map::new();
    info.insert("size".into(), serde_json::json!([width, height]));
    if let Ok(transform) = dataset.geo_transform() {
        info.insert("geoTransform".into(), serde_json::json!(transform));
    }
    let wkt = dataset.projection_wkt();
    if !wkt.is_empty() {
        info.insert("coordinateSystem".into(), serde_json::json!({ "wkt": wkt }));
    }
    info.insert(
        "metadata".into(),
        serde_json::json!({ "": metadata_object(&dataset.metadata("")) }),
    );

    let mut bands = Vec::with_capacity(dataset.band_count());
    for band in dataset.bands()? {
        let mut entry = serde_json::Map::new();
        entry.insert("band".into(), serde_json::json!(band.number));
        entry.insert("description".into(), serde_json::json!(band.description));
        // gdalinfo omits unit when the band declares none, scale and offset
        // at their identity values, and noDataValue when there is no fill.
        // The Python readers default all four, so matching the omissions
        // keeps the two sources indistinguishable rather than merely
        // equivalent — which is what tests/test_gdalinfo.py asserts.
        if !band.unit.is_empty() {
            entry.insert("unit".into(), serde_json::json!(band.unit));
        }
        if band.scale != 1.0 {
            entry.insert("scale".into(), serde_json::json!(band.scale));
        }
        if band.offset != 0.0 {
            entry.insert("offset".into(), serde_json::json!(band.offset));
        }
        if let Some(nodata) = band.nodata {
            entry.insert("noDataValue".into(), serde_json::json!(nodata));
        }
        entry.insert(
            "metadata".into(),
            serde_json::json!({ "": metadata_object(&band.metadata) }),
        );
        bands.push(serde_json::Value::Object(entry));
    }
    info.insert("bands".into(), serde_json::Value::Array(bands));
    Ok(serde_json::Value::Object(info))
}

/// One geotransform coefficient as `gdalinfo -json` prints it, read back.
///
/// `gdalinfo` writes each coefficient with
/// `json_object_new_double_with_precision(value, 16)`, whose serializer is
/// `OGRFormatDouble` in fixed notation (3.8 and 3.13 alike): sixteen
/// decimals, then GDAL's `intelliround`, which takes a trailing `00000x` or
/// `99999x` for binary noise and cuts it, then trailing zeros dropped. A
/// netCDF axis GDAL turns into a geotransform carries exactly such noise
/// (the CWA radar's 0.0125° step arrives as 0.012500000000000292), the
/// reference sees the cleaned text, and no snap in `grid.rs` cleans a step
/// that is neither whole thousandths nor whole arc-minutes, so the native
/// grid reads the same text. Rust's `{:.16}` rounds the exact binary value
/// half to even, as glibc's `%.16f` does.
pub(crate) fn as_gdalinfo_json(value: f64) -> f64 {
    // gdalinfo prints these with %.17g/%.18g, which round-trips exactly.
    if !value.is_finite() || value.abs() > 1e50 {
        return value;
    }
    let mut text = format!("{value:.16}");
    intelliround(&mut text);
    text.parse().unwrap_or(value)
}

/// GDAL's `intelliround` (`ogr/ogrutils.cpp`), on the fixed-notation text of
/// [`as_gdalinfo_json`], whose sixteen decimals always leave the last nine
/// characters digits. The trailing zeros it leaves change no value, so they
/// are not dropped.
fn intelliround(text: &mut String) {
    let s = text.as_bytes();
    let len = s.len();
    if len <= 10 {
        return;
    }
    let Some(dot) = text.find('.') else {
        return;
    };
    // GDAL's count is one short of the digits before the point.
    let before = dot - 1 - usize::from(s[0] == b'-');
    // Five of `digit` just before the last character; or two of them eight
    // and nine from the end, with the five after those also `digit` unless
    // enough digits before the point vouch for them (GDAL's own rule).
    let short_run = |digit: u8| (2..=6).all(|k| s[len - k] == digit);
    let long_run = |digit: u8, bound: usize| {
        dot < len - bound
            && (3..=7).all(|k| before > k || s[len - k] == digit)
            && s[len - 8] == digit
            && s[len - 9] == digit
    };
    if short_run(b'0') {
        text.truncate(len - 1);
    } else if long_run(b'0', 8) {
        text.truncate(len - 8);
    } else if short_run(b'9') {
        text.truncate(len - 6);
        round_up_last_digit(text);
    } else if long_run(b'9', 9) {
        text.truncate(len - 9);
        round_up_last_digit(text);
    }
}

/// GDAL's `roundup`: one more in the last digit, carrying through nines.
fn round_up_last_digit(text: &mut String) {
    let negative = text.starts_with('-');
    let mut digits: Vec<u8> = text.bytes().skip(usize::from(negative)).collect();
    let mut carried = true;
    for digit in digits.iter_mut().rev() {
        if *digit == b'.' {
            continue;
        }
        if *digit == b'9' {
            *digit = b'0';
        } else {
            *digit += 1;
            carried = false;
            break;
        }
    }
    if carried {
        digits.insert(0, b'1');
    }
    let digits = String::from_utf8(digits).expect("ASCII digits");
    *text = if negative {
        format!("-{digits}")
    } else {
        digits
    };
}

/// A metadata domain as a JSON object with its keys in GDAL's own order.
///
/// `HashMap` iteration order is arbitrary, and the metadata block ends up in
/// a report a human reads and a test diffs, so it is sorted rather than left
/// to vary run to run.
fn metadata_object(items: &HashMap<String, String>) -> serde_json::Value {
    let mut keys: Vec<&String> = items.keys().collect();
    keys.sort();
    let mut object = serde_json::Map::with_capacity(keys.len());
    for key in keys {
        object.insert(key.clone(), serde_json::json!(items[key]));
    }
    serde_json::Value::Object(object)
}

fn string_list(list: *mut *mut std::ffi::c_char) -> HashMap<String, String> {
    let mut items = HashMap::new();
    if list.is_null() {
        return items;
    }
    let mut index = 0isize;
    loop {
        // SAFETY: `list` is a non-null, null-terminated CSL from
        // GDALGetMetadata, owned by an object the caller keeps alive, and the
        // loop stops at the terminator, so `index` never passes its end.
        let entry = unsafe { *list.offset(index) };
        if entry.is_null() {
            break;
        }
        // SAFETY: each entry before the terminator is a NUL-terminated string
        // of the same list.
        let text = unsafe { CStr::from_ptr(entry) }.to_string_lossy();
        if let Some((key, value)) = text.split_once('=') {
            items.insert(key.to_string(), value.to_string());
        }
        index += 1;
    }
    items
}

#[cfg(test)]
mod tests {
    use super::as_gdalinfo_json;

    /// Doubles GDAL holds and what `gdalinfo -json` (3.13.3, the same
    /// formatting as 3.8) printed for each, read back.
    #[test]
    fn a_coefficient_reads_as_gdalinfo_prints_it() {
        let cases = [
            // The CWA radar series: GDAL's geotransform from its netCDF axes.
            (0.012500000000000292, 0.0125),
            (-0.012500000000000018, -0.0125),
            (25.991950000000003, 25.99195),
            (122.60185, 122.60185),
            // A trailing 00000x and 99999x, one decimal from the point too.
            (40.300000000000004, 40.3),
            (31.999999999999996, 32.0),
            (0.9999999999999999, 1.0),
            (-0.9999999999999999, -1.0),
            (0.00999999371069204, 0.009999993710692),
            // The longer runs that count digits before the point.
            (-84128361028.39314, -84128361028.39314),
            (343187.2543801, 343187.2543801),
            // Noise-free or genuinely fine: left as GDAL holds them (the
            // GFS-Wave grid's origin and step, a hair over 0.25°).
            (117.87501299367088, 117.87501299367088),
            (0.2500000126582278, 0.2500000126582278),
            (12345.000000011, 12345.000000011),
            (99999.99999999999, 99999.99999999999),
            (0.0, 0.0),
            (1e60, 1e60),
        ];
        for (held, printed) in cases {
            assert_eq!(as_gdalinfo_json(held), printed, "{held:?}");
        }
        assert!(as_gdalinfo_json(-0.0).is_sign_negative());
    }
}
