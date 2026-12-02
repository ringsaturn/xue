//! The native encoder for Xue's Zarr stores and `.xue` bundles.
//!
//! The reference encoder is Python (`xuebuild/` at the repository root),
//! driving GDAL as CLI subprocesses. Scheduled builds convert through this
//! module, the same pipeline in Rust with the external tools linked in
//! process, held to the reference by byte-identical output:
//!
//! * **GDAL** through `gdal-sys` (georust) replaces `gdalinfo -json` and
//!   `gdal_translate -of ENVI` — a production GFS run wrote and re-read
//!   several gigabytes of intermediate ENVI files per build, which the
//!   Python-side profiling identified as the remaining wall.
//! * **grib-rs** replaces the hand-rolled GRIB2 header index that locates each
//!   variable's band.
//! * **zstd** is linked rather than piped through the CLI.
//! * The decoder in this same crate is the read-back verifier, so every bundle
//!   the encoder writes is decoded, and every store's documents and shard
//!   indexes parsed, by the code the browser and the API run.
//!
//! Scope is `convert-bin`: gridded input to Zarr stores (`zarrstore`) and,
//! when asked for, `.xue` bundles, reduced-resolution variants, posters and
//! the manifest, and `columns`, the column store cut from a finished run's
//! map stores. Fetching, the showcase driver and the optional
//! H.264 companion artifacts stay in Python.
//!
//! It is behind the off-by-default `encoder` feature: it links GDAL, which the
//! decoder does not, and nothing that only decodes should have to find a GDAL
//! to build. `docs/bundle.md`, `docs/zarr-profile.md` and `docs/format.md` are
//! the normative specs for everything written here, and `xuebuild/binconvert.py` is the reference the outputs are diffed
//! against.

/// An `INFO` line on stderr when the build asked for a verbose log.
macro_rules! log {
    ($options:expr, $($argument:tt)*) => {
        if $options.verbose {
            eprintln!("INFO {}", format!($($argument)*));
        }
    };
}

// Only what something outside this crate actually links against is public:
// `xue-py` imports columns, convert, gdalio, grid, poster, quantize, registry and
// temporal, and the xue-encode binary — a separate crate against the lib, not
// part of it — adds errors. The rest is pipeline interior, crate-private so
// it stays free to move; what used to be tested through `tests/encoder.rs`
// is tested from inside those modules instead.
pub(crate) mod binformat;
pub mod columns;
pub mod convert;
pub(crate) mod derive;
pub(crate) mod discover;
pub mod errors;
pub mod gdalio;
pub(crate) mod gribindex;
pub(crate) mod gribpng;
pub mod grid;
pub(crate) mod inspect;
pub(crate) mod ladder;
pub(crate) mod manifest;
pub(crate) mod metadata;
pub(crate) mod model;
pub(crate) mod observation;
pub(crate) mod parallel;
pub mod poster;
pub(crate) mod pyjson;
pub mod quantize;
pub mod registry;
pub(crate) mod report;
pub(crate) mod reproject;
pub(crate) mod sources;
pub(crate) mod spool;
pub mod temporal;
pub(crate) mod units;
pub(crate) mod variables;
pub mod zarrstore;

pub use convert::{convert_bin, ConvertOptions};
pub use errors::{EncodeError, Result};
pub use registry::Registry;
