//! The places the published objects are read from, one [`ObjectSource`] each.
//!
//! [`http`] is the public origin over `reqwest` (the `server` feature, the
//! `xue-api-server` binary), the same ranged GET the browser makes, and
//! [`memory`] is how the tests feed the handlers a fixture bucket and count
//! the reads a query costs. Any other [`ObjectSource`] a caller supplies (a
//! mirror on local disk, another store) is served by the same routes through
//! `server::serve`.
//!
//! [`ObjectSource`]: crate::bucket::ObjectSource

#[cfg(feature = "server")]
pub mod http;
#[cfg(test)]
pub mod memory;
