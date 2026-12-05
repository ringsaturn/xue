//! The Xue data API, served by the `xue-api-server` binary (`server.rs`, the
//! `server` feature) from a self-hosted origin behind a Cloudflare Tunnel;
//! `docs/contribution/api-origin.md` is how it is deployed.
//!
//! An additional read layer, not part of the pipeline: it resolves a run the
//! way the STAC catalog does (Collection → live pointer → manifest), reads the
//! bundle's Zarr store over ranges and decodes with the same `xue` crate the
//! browser's wasm decoder uses. The point products (soundings, airports,
//! surface and air-quality stations, alerts, storms) are read the same way — pointer → index → one
//! station's byte span — and answered as JSON a client need not decode
//! further. `docs/api.md` is the wire contract (routes, parameters, response
//! shapes, errors, caching); `docs/zarr-profile.md` is the store layout these
//! objects follow and `docs/stac.md` the catalog the resolution chain is
//! part of.
//!
//! The read paths are cached twice: immutable documents and shard indices in
//! the process (`cache.rs`), and whole 200 responses in the server's response
//! cache for their `max-age`, which the Cloudflare edge in front honours too.
//! A repeated query is then served without reading the origin again.

mod airport;
mod alerts;
mod backend;
mod bucket;
mod cache;
mod docs;
mod error;
#[cfg(feature = "server")]
mod metrics;
#[cfg(feature = "server")]
mod places;
mod point;
mod products;
pub mod reply;
mod route;
#[cfg(feature = "server")]
pub mod server;
mod sounding;
mod source;
mod stations;
mod tc;
mod timezone;

// What a binary serving its own data source needs: `server::serve` takes a
// `Data`, and `Data::from_source` wraps an `ObjectSource`.
pub use bucket::{Data, ObjectSource, ReadRange};
pub use error::HttpError;
// What a caller's own `server::Routes` answers with, and the API's own
// routes for an answer built on them.
pub use route::{cacheable, dispatch, normalize, Answer};

#[cfg(test)]
mod tests;
#[cfg(test)]
mod tests_products;
