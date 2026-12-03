//! The frames of a bundle in an API request. The manifest can name a single
//! store or a window cut at clock boundaries into several ordinary stores.

use super::{storage_error, ManifestBundle, Store};
use crate::{Data, HttpError};
use serde::Deserialize;
use serde_json::Value;
use std::rc::Rc;
use xue::format::{gcd, HOUR_SECONDS};
use xue::zarr::{self, ZarrGroup};

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub(super) enum MapStore {
    Segmented { segments: Vec<Store> },
    Single(Store),
}

fn invalid(message: &str) -> HttpError {
    HttpError::new(502, "upstream_failed", message)
}

/// Resolve a segment under the data root. Only the first two components
/// may climb out of the round (docs/zarr-profile.md, "Segmented stores").
fn segment_path(dir: &str, path: &str) -> Result<String, HttpError> {
    let mut base: Vec<_> = dir.split('/').collect();
    let mut tail = path;
    for _ in 0..2 {
        let Some(rest) = tail.strip_prefix("../") else {
            break;
        };
        base.pop()
            .ok_or_else(|| invalid("segment path leaves the data root"))?;
        tail = rest;
    }
    if !tail.ends_with(".zarr")
        || tail.starts_with("http:")
        || tail.starts_with("https:")
        || tail.contains(['?', '#', '%', '\\'])
        || tail.split('/').any(|part| part.is_empty() || part == "..")
    {
        return Err(invalid("invalid segment store path"));
    }
    base.extend(tail.split('/').filter(|part| *part != "."));
    Ok(base.join("/"))
}

pub(super) struct StoreRead<'a> {
    pub base: String,
    pub version: &'a str,
    pub indices: Vec<u32>,
}

pub(super) struct Selection<'a> {
    pub group: Rc<ZarrGroup>,
    pub reads: Vec<StoreRead<'a>>,
    pub times: Vec<String>,
    pub unit_seconds: u32,
}

struct Part<'a> {
    base: String,
    version: &'a str,
    group: Rc<ZarrGroup>,
}

/// Select the frames on the joined axis first, then map them to local
/// indices. A time in the gap between two segments selects just one frame.
pub(super) async fn select<'a>(
    data: &Data,
    dir: &str,
    bundle: &'a ManifestBundle,
    run_time: Option<&str>,
    time: Option<&str>,
) -> Result<Selection<'a>, HttpError> {
    let (stores, segmented) = match (&bundle.series, &bundle.zarr) {
        (Some(store), _) | (None, Some(MapStore::Single(store))) => {
            (std::slice::from_ref(store), false)
        }
        (None, Some(MapStore::Segmented { segments })) => (segments.as_slice(), true),
        (None, None) => {
            return Err(HttpError::new(
                404,
                "unknown_variable",
                format!("bundle {} ships no store", bundle.variable),
            ))
        }
    };
    let mut parts = Vec::with_capacity(stores.len());
    for store in stores {
        let base = if segmented {
            segment_path(dir, &store.path)?
        } else {
            format!("{dir}/{}", store.path)
        };
        let group = data
            .text_shared_parsed_cached(
                &format!("{base}/zarr.json"),
                &store.crc32,
                &format!("group:{}", bundle.variable),
                |text| {
                    zarr::parse_group_metadata_for(text, &bundle.variable).map_err(storage_error)
                },
            )
            .await?;
        parts.push(Part {
            base,
            version: &store.crc32,
            group,
        });
    }
    let group = parts
        .first()
        .ok_or_else(|| invalid("a segmented store has no segments"))?
        .group
        .clone();
    let metadata = &group.metadata;
    let (unit_seconds, offsets, origin) = if segmented {
        let (unit, offsets) = joined_axis(&parts)?;
        (unit, offsets, metadata.run_time.as_deref())
    } else {
        (
            metadata.unit_seconds,
            metadata.offsets.clone(),
            run_time.or(metadata.run_time.as_deref()),
        )
    };
    let indices = zarr::frame_indices(&offsets, unit_seconds, origin, time)
        .map_err(|error| HttpError::new(400, "invalid_parameter", error.to_string()))?;
    let times = zarr::axis_times(&offsets, unit_seconds, origin, &indices);

    let mut reads = Vec::new();
    let mut remaining = indices.as_slice();
    let mut start = 0;
    for part in parts {
        let end = start + part.group.metadata.offsets.len();
        let count = remaining.partition_point(|&i| (i as usize) < end);
        if count > 0 {
            reads.push(StoreRead {
                base: part.base,
                version: part.version,
                indices: remaining[..count]
                    .iter()
                    .map(|&i| i - start as u32)
                    .collect(),
            });
            remaining = &remaining[count..];
        }
        start = end;
    }
    Ok(Selection {
        group,
        reads,
        times,
        unit_seconds,
    })
}

fn joined_axis(parts: &[Part<'_>]) -> Result<(u32, Vec<u16>), HttpError> {
    let mut common = None;
    let mut origin = None;
    let mut leads = Vec::new();
    let mut unit = u64::from(HOUR_SECONDS);
    for part in parts {
        let mut document: serde_json::Map<String, Value> =
            serde_json::from_str(&part.group.metadata_json)
                .map_err(|_| invalid("invalid segment bundle metadata"))?;
        document.remove("time");
        document.remove("runTime");
        if common.get_or_insert_with(|| document.clone()) != &document {
            return Err(invalid("segments of a store describe different bundles"));
        }
        let metadata = &part.group.metadata;
        let start = metadata
            .run_time
            .as_deref()
            .and_then(zarr::parse_iso)
            .ok_or_else(|| invalid("segment has no valid runTime"))? as i64;
        let elapsed = start - *origin.get_or_insert(start);
        if elapsed < 0 || elapsed % 1000 != 0 {
            return Err(invalid("segments of a store are not on one clock"));
        }
        for &offset in &metadata.offsets {
            let lead =
                (elapsed / 1000) as u64 + u64::from(offset) * u64::from(metadata.unit_seconds);
            if leads.last().is_some_and(|previous| *previous >= lead) {
                return Err(invalid("segment frames are not in increasing time order"));
            }
            unit = gcd(unit, lead);
            leads.push(lead);
        }
    }
    let offsets = leads
        .into_iter()
        .map(|lead| {
            u16::try_from(lead / unit)
                .map_err(|_| invalid("joined segment axis exceeds the bundle offset range"))
        })
        .collect::<Result<_, _>>()?;
    Ok((unit as u32, offsets))
}
