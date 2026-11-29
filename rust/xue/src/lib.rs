// docs.rs passes --cfg docsrs (see Cargo.toml), which is the only build
// where `doc(cfg(...))` is available — it is a nightly rustdoc feature.
#![cfg_attr(docsrs, feature(doc_cfg))]

//! Xue bundle parser and frame decoder.
//!
//! The contract is defined in `docs/bundle.md` (metadata, codebooks),
//! `docs/zarr-profile.md` (stores) and `docs/format.md` (the legacy
//! container), mirrored by the Python reference implementation in
//! `xuebuild/`. Every
//! integer computation on untrusted input uses checked arithmetic, and no
//! allocation is sized from a file value before it is validated against the
//! metadata grid and the file length.
//!
//! Both container versions are read. In v1 a payload is one whole plane of
//! one frame; in v2 it is a chunk — one spatial tile of one temporal group
//! for one variable — which is what lets a reader fetch only the tiles a
//! viewport covers ([`Bundle::decode_frame_tiles`]) and read one cell's
//! whole series at one chunk per group ([`Bundle::decode_series`]).
//!
//! Two readers share the same structural validation and decode logic:
//! [`Bundle`] opens a complete file, while [`StreamingBundle`] opens only the
//! structural prefix (header + metadata + index) and accepts payload bytes
//! incrementally as HTTP range responses arrive.
//!
//! The crate is arranged as the format in the middle and the two directions
//! around it:
//!
//! * [`mod@format`] — the container's byte layout, and nothing else: the
//!   constants, the enums, and the pack/unpack pair for each structure. Both
//!   directions go through it, so a field cannot drift between them.
//! * [`decode`] — reading, re-exported here. Links nothing, compiles to wasm.
//! * [`mod@level3`] — NEXRAD Level 3 N0B / N0G sweeps, a port of the
//!   Python reader the polar store is built from, so the browser can read a
//!   live site's sweeps straight from the public bucket.
//! * [`mod@network`] — the Zarr profile's network store: one value per
//!   river reach per frame, read IO-free like [`mod@zarr`].
//! * [`mod@column`] — the Zarr profile's column store: a run's codes cut so
//!   one cell's whole column over the whole axis is one inner chunk, read
//!   IO-free too.
//! * [`mod@projection`] — the grid geometry both directions share: the
//!   Lambert conformal projection and true Gaussian latitudes.
//! * `encode` — the native encoder, behind the off-by-default `encoder`
//!   feature because it links GDAL. Not a link: on a decode-only build
//!   the module does not exist, so linking it would dangle there.

pub mod column;
pub mod format;
pub mod decode;
pub mod level3;
pub mod network;
pub mod projection;
pub mod zarr;

#[cfg(test)]
mod schematie;

pub use decode::{decode_chunk, decode_chunk_u16, Bundle, StreamingBundle};
pub use level3::{read_level3, Level3Sweep, LEVEL3_BEAMS};
pub use format::{
    align8, ChunkEntry, Compression, DecodeError, FixedHeader, FrameRequest, GroupEntry,
    IndexHeader, IndexHeaderV2, PlaneEntry, Predictor, TileGeometry, TileRect, VariableEntry,
    CHUNK_ENTRY_SIZE, ENTRY_SIZE, FLAG_ZSTD_CHECKSUM, GROUP_ENTRY_SIZE, HEADER_SIZE, HOUR_SECONDS,
    INDEX_HEADER_SIZE, INDEX_HEADER_SIZE_V2, INDEX_MAGIC, INDEX_MAGIC_V2, INDEX_VERSION,
    INDEX_VERSION_V2, MAGIC, MAX_PLANE_LENGTH, NO_DEPENDENCY, VARIABLE_ENTRY_SIZE, VERSION,
    VERSION_V2,
};

// The experimental native encoder, behind an off-by-default feature because it
// links GDAL. Everything else in this crate is the decoder, which links nothing.
#[cfg(feature = "encoder")]
#[cfg_attr(docsrs, doc(cfg(feature = "encoder")))]
pub mod encode;
