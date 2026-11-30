//! Bundle metadata JSON: schema version 3, or 4 on a projected grid.
//!
//! Key order and number formatting matter: the Python encoder writes this with
//! `json.dumps(..., ensure_ascii=False, separators=(",", ":"))`, and the two
//! encoders are meant to produce the same bytes, so the maps here are built in
//! insertion order (`serde_json`'s `preserve_order` feature) and integers stay
//! integers.

use serde_json::{json, Map, Value};
use time::OffsetDateTime;

use crate::encode::binformat::HOUR_SECONDS;
use crate::encode::errors::{EncodeError, Result};
use crate::encode::grid::GridInfo;
use crate::encode::registry::Registry;
use crate::encode::sources::SourceSpec;
use crate::format::gcd;

/// Bundle metadata schema this encoder writes: every variable descriptor
/// carries its GRIB2 parameter identity. Earlier versions remain readable;
/// nothing new is written at them.
pub const METADATA_SCHEMA_VERSION: u32 = 3;

/// The one version a grid can raise it to: a bundle on a map projection, whose
/// `grid` block has no regular fields for an older reader to place it by. Every
/// other bundle stays at [`METADATA_SCHEMA_VERSION`], the lowest that fits.
pub const PROJECTED_METADATA_SCHEMA_VERSION: u32 = 4;

/// `2026-08-14T06:00:00Z`, the shape every timestamp in the published
/// contract takes.
pub fn iso_z(value: OffsetDateTime) -> String {
    let value = value.to_offset(time::UtcOffset::UTC);
    let format =
        time::macros::format_description!("[year]-[month]-[day]T[hour]:[minute]:[second]Z");
    value.format(&format).expect("UTC timestamp formats")
}

/// The coarsest unit that expresses every frame's lead time exactly.
///
/// An hour for every forecast source, and whatever the file carries for an
/// observation series — six minutes for the radar mosaic. Capping at an hour
/// keeps a whole-hour axis indexed by its forecast hours.
pub fn axis_unit_seconds(lead_seconds: &[i64]) -> i64 {
    lead_seconds.iter().fold(HOUR_SECONDS, |unit, lead| {
        gcd(unit as u64, lead.unsigned_abs()) as i64
    })
}

/// `offset` as a whole number of hours, rounded up — how far a run reaches,
/// for the manifest's coarse `forecastHours`.
pub fn lead_hours(offset: i64, unit_seconds: i64) -> i64 {
    let seconds = offset * unit_seconds;
    (seconds + HOUR_SECONDS - 1) / HOUR_SECONDS
}

/// The metadata `time` block: offsets on a declared unit, uniform ones
/// declaring a `frameStep` and the rest listing their offsets outright.
fn time_metadata(offsets: &[i64], unit_seconds: i64) -> Map<String, Value> {
    let mut steps: Vec<i64> = offsets.windows(2).map(|pair| pair[1] - pair[0]).collect();
    steps.sort_unstable();
    steps.dedup();
    let mut block = Map::new();
    block.insert("unitSeconds".into(), json!(unit_seconds));
    block.insert("firstFrameOffset".into(), json!(offsets[0]));
    block.insert("frameCount".into(), json!(offsets.len()));
    if steps.len() <= 1 {
        block.insert(
            "frameStep".into(),
            json!(steps.first().copied().unwrap_or(1)),
        );
    } else {
        block.insert("frameOffsets".into(), json!(offsets));
    }
    block
}

/// One schema v3 variable descriptor: what the field is (GRIB2 parameter and
/// fixed surface), what its values mean, and how they are quantized.
///
/// `numeric_id` is the file-local `variableId` handle that ties this
/// descriptor to the index (docs/bundle.md): the variable's 1-based position
/// in the bundle's variable list, assigned by [`build_metadata`].
/// `producers` is what the observation series was stamped with, by variable
/// id: a produced variable's `producer` block is its registered id and that
/// version (docs/bundle.md §"Band, Producer and Aerosol").
fn variable_metadata(
    variable_id: &str,
    numeric_id: u8,
    source: &SourceSpec,
    profile: &str,
    producers: &[(String, (String, String))],
    registry: &Registry,
) -> Result<Value> {
    let spec = registry.variable(variable_id)?;
    let mut parameter = spec.parameter_metadata();
    if let Some((_, process)) = source
        .statistical_processes
        .iter()
        .find(|(statistical_id, _)| *statistical_id == variable_id)
    {
        // A statistic over the step, not the instantaneous field GFS pgrb2
        // carries under the same parameter: the rate derived from a
        // run-total accumulation (ECMWF) or a window average (sflux) is a
        // mean, ECMWF's gust a maximum.
        parameter.insert("typeOfStatisticalProcessing".into(), json!(process));
    }
    let mut block = Map::new();
    block.insert("numericId".into(), json!(numeric_id));
    block.insert("id".into(), json!(variable_id));
    block.insert("label".into(), json!(spec.label));
    block.insert("unit".into(), json!(spec.output_unit));
    block.insert("parameter".into(), Value::Object(parameter));
    if let Some((_, band)) = source
        .bands
        .iter()
        .find(|(band_id, _)| *band_id == variable_id)
    {
        // A satellite channel: the brightness temperature parameter is the
        // same for every infrared band, so the band block beside it says
        // which channel of which instrument this one is.
        block.insert("band".into(), Value::Object(band.metadata()));
    }
    if let Some(registered) = spec.producer_id.as_deref() {
        // A composite's gun: the algorithm that derived it, whose version is
        // the series' stamp (the fetch stage ran it; the converter did not).
        let stamp = producers
            .iter()
            .find(|(id, _)| id == variable_id)
            .map(|(_, stamp)| stamp)
            .filter(|(id, _)| id == registered)
            .ok_or_else(|| {
                EncodeError::conversion(format!(
                    "{variable_id} must be stamped by producer '{registered}' to be written"
                ))
            })?;
        block.insert(
            "producer".into(),
            json!({ "id": stamp.0, "version": stamp.1 }),
        );
    }
    if let Some(aerosol) = &spec.aerosol {
        // An aerosol product: the parameter names the quantity, the block
        // beside it the species and the intervals it was computed over —
        // the rest of the identity a template 4.48 record carries.
        block.insert("aerosol".into(), Value::Object(aerosol.clone()));
    }
    if let Some(ensemble) = registry.ensemble(source, variable_id)? {
        // An ensemble statistic: the parameter names the quantity, the
        // block which statistic of the members this is — a median under
        // the id of the single forecast it stands in for, a quartile, a
        // spread, a probability.
        block.insert("ensemble".into(), Value::Object(ensemble.metadata()));
    }
    block.insert(
        "quantization".into(),
        Value::Object(registry.codebook(profile, variable_id)?.metadata()),
    );
    Ok(Value::Object(block))
}

#[allow(clippy::too_many_arguments)]
pub fn build_metadata(
    run_time: OffsetDateTime,
    offsets: &[i64],
    grid: &GridInfo,
    profile: &str,
    variable_ids: &[&str],
    source: &SourceSpec,
    unit_seconds: i64,
    producers: &[(String, (String, String))],
    registry: &Registry,
) -> Result<Value> {
    let mut block = Map::new();
    let schema_version = if grid.projection.is_some() {
        PROJECTED_METADATA_SCHEMA_VERSION
    } else {
        METADATA_SCHEMA_VERSION
    };
    block.insert("schemaVersion".into(), json!(schema_version));
    block.insert("model".into(), json!(source.manifest_model));
    block.insert("product".into(), json!(source.product));
    block.insert("runTime".into(), json!(iso_z(run_time)));
    block.insert("profile".into(), json!(profile));
    block.insert(
        "time".into(),
        Value::Object(time_metadata(offsets, unit_seconds)),
    );
    block.insert("grid".into(), Value::Object(grid.metadata()));
    // variableId is a file-local handle: 1..n by position in the bundle's
    // variable list, which is the same list that fixes chunk order in
    // `bundle_chunks`. Nothing outside one file reads these numbers — a
    // variable's identity is its GRIB2 parameter block.
    block.insert(
        "variables".into(),
        Value::Array(
            variable_ids
                .iter()
                .enumerate()
                .map(|(index, variable_id)| {
                    variable_metadata(
                        variable_id,
                        index as u8 + 1,
                        source,
                        profile,
                        producers,
                        registry,
                    )
                })
                .collect::<Result<Vec<_>>>()?,
        ),
    );
    Ok(Value::Object(block))
}

#[cfg(test)]
mod tests {
    use super::{axis_unit_seconds, build_metadata, lead_hours};
    use crate::encode::grid::GridInfo;
    use crate::encode::registry::Registry;
    use crate::encode::reproject::{LambertConformal, ProjectedGrid};
    use crate::encode::sources::SatelliteBand;
    use crate::projection::GaussianRows;

    #[test]
    fn the_axis_unit_is_the_coarsest_that_fits() {
        assert_eq!(axis_unit_seconds(&[0, 3600, 7200]), 3600);
        // The radar mosaic publishes every six minutes.
        assert_eq!(axis_unit_seconds(&[0, 360, 720, 1440]), 360);
        assert_eq!(lead_hours(2, 3600), 2);
        // A partial hour rounds up: the manifest's forecastHours is coarse.
        assert_eq!(lead_hours(11, 360), 2);
    }

    #[test]
    fn metadata_is_schema_version_three_and_compact() {
        let registry = Registry::embedded();
        let source = registry.source("gfs").expect("gfs");
        let grid = GridInfo::new(16, 8, -180.0, 90.0, 22.5, -22.5);
        let run_time = time::macros::datetime!(2026-08-14 06:00:00 UTC);
        let uniform = build_metadata(
            run_time,
            &[0, 1, 2],
            &grid,
            "quality",
            &["tmp2m"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&uniform).expect("json");
        assert!(text.starts_with(r#"{"schemaVersion":3,"model":"GFS","product":"pgrb2.0p25""#));
        assert!(text.contains(
            r#""time":{"unitSeconds":3600,"firstFrameOffset":0,"frameCount":3,"frameStep":1}"#
        ));
        assert!(text.contains(r#""parameter":{"discipline":0,"parameterCategory":0,"parameterNumber":0,"typeOfFirstFixedSurface":103,"scaleFactorOfFirstFixedSurface":0,"scaledValueOfFirstFixedSurface":2}"#));
        assert!(text.contains(r#""quantization":{"type":"linear","offset":-60.0,"scale":0.5,"minimumCode":0,"maximumCode":220,"nodataCode":255}"#));

        // A mixed-cadence axis lists its offsets rather than declaring a step.
        let mixed = build_metadata(
            run_time,
            &[0, 1, 2, 5],
            &grid,
            "quality",
            &["tmp2m"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&mixed).expect("json");
        assert!(text.contains(r#""frameOffsets":[0,1,2,5]"#));
        assert!(!text.contains("frameStep"));
    }

    #[test]
    fn a_satellite_channel_writes_its_band_beside_the_parameter() {
        // No registered source images from a spacecraft yet; the block is
        // written from the source table's `bands` and decoded back by the
        // reader, whose own tests hold its shape.
        let registry = Registry::embedded();
        let mut source = registry.source("cma").expect("cma").clone();
        source.bands = vec![(
            "cref".to_string(),
            SatelliteBand {
                satellite_series: 0,
                satellite_number: 174,
                instrument_type: 297,
                central_wavenumber: 96061,
            },
        )];
        let grid = GridInfo::new(16, 8, -180.0, 90.0, 22.5, -22.5);
        let run_time = time::macros::datetime!(2026-08-14 06:00:00 UTC);
        let metadata = build_metadata(
            run_time,
            &[0, 1],
            &grid,
            "quality",
            &["cref"],
            &source,
            360,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&metadata).expect("json");
        assert!(text.contains(r#"},"band":{"satelliteSeries":0,"satelliteNumber":174,"instrumentType":297,"scaleFactorOfCentralWaveNumber":0,"scaledValueOfCentralWaveNumber":96061},"quantization":{"#));
        crate::decode::metadata::parse_metadata(text.as_bytes())
            .expect("the decoder reads it back");
        let plain = build_metadata(
            run_time,
            &[0, 1],
            &grid,
            "quality",
            &["cref"],
            registry.source("cma").unwrap(),
            360,
            &[],
            &registry,
        )
        .expect("metadata");
        assert!(!serde_json::to_string(&plain).unwrap().contains("band"));
    }

    /// An aerosol variable writes its `aerosol` block between the parameter
    /// and the quantization, the registered identity whole, and the
    /// decoder reads it back; an ordinary variable writes none.
    #[test]
    fn an_aerosol_product_writes_its_identity_beside_the_parameter() {
        let registry = Registry::embedded();
        let source = registry.source("gefsaero").expect("gefsaero");
        let grid = GridInfo::new(16, 8, -180.0, 90.0, 22.5, -22.5);
        let run_time = time::macros::datetime!(2026-09-19 00:00:00 UTC);
        let metadata = build_metadata(
            run_time,
            &[0, 3],
            &grid,
            "balanced",
            &["aoddust", "pm25"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&metadata).expect("json");
        assert!(text.contains(
            r#"},"aerosol":{"aerosolType":62001,"typeOfSizeInterval":0,"scaleFactorOfFirstSize":6,"scaledValueOfFirstSize":20,"scaleFactorOfSecondSize":0,"scaledValueOfSecondSize":0,"typeOfWavelengthInterval":7,"scaleFactorOfFirstWavelength":9,"scaledValueOfFirstWavelength":545,"scaleFactorOfSecondWavelength":9,"scaledValueOfSecondWavelength":565},"quantization":{"type":"log1p","#
        ));
        assert!(text.contains(
            r#""aerosolType":62000,"typeOfSizeInterval":0,"scaleFactorOfFirstSize":7,"scaledValueOfFirstSize":25,"scaleFactorOfSecondSize":0,"scaledValueOfSecondSize":0,"typeOfWavelengthInterval":255,"scaleFactorOfFirstWavelength":null,"scaledValueOfFirstWavelength":null,"scaleFactorOfSecondWavelength":null,"scaledValueOfSecondWavelength":null}"#
        ));
        crate::decode::metadata::parse_metadata(text.as_bytes())
            .expect("the decoder reads it back");
        let plain = build_metadata(
            run_time,
            &[0, 3],
            &grid,
            "balanced",
            &["tmp2m"],
            registry.source("gfs").unwrap(),
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        assert!(!serde_json::to_string(&plain).unwrap().contains("aerosol"));
    }

    /// An ensemble statistic writes its `ensemble` block after the parameter
    /// (and any aerosol block) and before the quantization, in the spec's
    /// key order: a source's override of a single-forecast variable, or the
    /// variable's own; the decoder reads it back, and a variable the source
    /// does not override writes none.
    #[test]
    fn an_ensemble_statistic_writes_its_identity_beside_the_parameter() {
        let registry =
            Registry::parse(&crate::encode::registry::ensemble_fixture::document().to_string())
                .unwrap();
        let source = registry.source("cmageps").expect("cmageps");
        let grid = GridInfo::new(16, 8, -180.0, 90.0, 22.5, -22.5);
        let run_time = time::macros::datetime!(2026-11-11 12:00:00 UTC);
        let ids = ["tmp2m", "tmp2mq25", "prmslsd", "apcp24gt10"];
        let metadata = build_metadata(
            run_time,
            &[24, 30],
            &grid,
            "quality",
            &ids,
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&metadata).expect("json");
        for block in [
            r#""ensemble":{"percentileValue":50},"quantization""#,
            r#""ensemble":{"percentileValue":25},"quantization""#,
            r#""ensemble":{"derivedForecast":4},"quantization""#,
            r#""ensemble":{"probabilityType":3,"scaleFactorOfLowerLimit":2,"scaledValueOfLowerLimit":1000,"scaleFactorOfUpperLimit":null,"scaledValueOfUpperLimit":null},"quantization""#,
        ] {
            assert!(text.contains(block), "{block}");
        }
        crate::decode::metadata::parse_metadata(text.as_bytes())
            .expect("the decoder reads it back");
        let plain = build_metadata(
            run_time,
            &[0, 6],
            &grid,
            "quality",
            &["tmp850"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        assert!(!serde_json::to_string(&plain).unwrap().contains("ensemble"));
        let gfs = build_metadata(
            run_time,
            &[0, 1],
            &grid,
            "quality",
            &["tmp2m"],
            registry.source("gfs").unwrap(),
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        assert!(!serde_json::to_string(&gfs).unwrap().contains("ensemble"));
    }

    /// Only a projected grid raises the version, and the decoder reads the
    /// document back; a Gaussian block sits beside the regular fields at 3.
    #[test]
    fn a_projected_grid_raises_the_version_and_nothing_else_does() {
        let registry = Registry::embedded();
        let source = registry.source("hrrr").expect("hrrr");
        let run_time = time::macros::datetime!(2026-09-11 00:00:00 UTC);
        let grid = GridInfo::projected(
            ProjectedGrid {
                projection: LambertConformal {
                    radius: 6371229.0,
                    standard_parallel_1: 38.5,
                    standard_parallel_2: 38.5,
                    latitude_of_origin: 38.5,
                    central_meridian: -97.5,
                },
                width: 16,
                height: 8,
                x0: -1500.0,
                y0: 1500.0,
                dx: 3000.0,
                dy: -3000.0,
            },
            None,
        );
        let metadata = build_metadata(
            run_time,
            &[0, 1],
            &grid,
            "quality",
            &["tmp2m"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&metadata).expect("json");
        assert!(text.starts_with(r#"{"schemaVersion":4,"#));
        assert!(text.contains(
            r#""wrapLongitude":false,"projection":{"kind":"lambert-conformal","radius":6371229.0,"#
        ));
        assert!(!text.contains("firstLongitude"));
        crate::decode::metadata::parse_metadata(text.as_bytes())
            .expect("the decoder reads it back");

        let mut gaussian = GridInfo::new(16, 8, -180.0, 89.0, 22.5, -1.0);
        gaussian.gaussian = Some(GaussianRows {
            n: 95,
            first_row: 0,
            row_stride: 1,
        });
        let metadata = build_metadata(
            run_time,
            &[0, 1],
            &gaussian,
            "quality",
            &["tmp2m"],
            source,
            3600,
            &[],
            &registry,
        )
        .expect("metadata");
        let text = serde_json::to_string(&metadata).expect("json");
        assert!(text.starts_with(r#"{"schemaVersion":3,"#));
        assert!(text
            .contains(r#""wrapLongitude":true,"gaussian":{"n":95,"firstRow":0,"rowStride":1}}"#));
        crate::decode::metadata::parse_metadata(text.as_bytes())
            .expect("the decoder reads it back");
    }

    #[test]
    fn a_derived_rate_declares_its_statistical_process() {
        let grid = GridInfo::new(16, 8, -180.0, 90.0, 22.5, -22.5);
        let run_time = time::macros::datetime!(2026-08-14 06:00:00 UTC);
        let registry = Registry::embedded();
        for (model, expected) in [
            ("gfs", false),
            ("ecmwf", true),
            ("ifs", true),
            ("sflux", true),
        ] {
            let source = registry.source(model).expect("source");
            let metadata = build_metadata(
                run_time,
                &[3],
                &grid,
                "quality",
                &["prate"],
                source,
                3600,
                &[],
                &registry,
            )
            .expect("metadata");
            let text = serde_json::to_string(&metadata).expect("json");
            assert_eq!(
                text.contains(r#""typeOfStatisticalProcessing":0"#),
                expected,
                "{model}"
            );
        }
    }
}

#[cfg(test)]
mod schema_tie_tests {
    //! The fields this writer writes are the ones
    //! `docs/schemas/bundle-metadata.schema.json` names; the Python test
    //! holds the documents themselves to it.
    use crate::schematie::assert_named;

    const SCHEMA: &str = "bundle-metadata";

    #[test]
    fn the_fields_written_are_the_schemas() {
        assert_named(
            SCHEMA,
            "",
            &[
                "schemaVersion",
                "model",
                "product",
                "runTime",
                "profile",
                "time",
                "grid",
                "variables",
            ],
        );
        assert_named(
            SCHEMA,
            "/$defs/Grid",
            &[
                "width",
                "height",
                "layout",
                "rowOrder",
                "columnOrder",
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
            SCHEMA,
            "/$defs/Projection",
            &[
                "kind",
                "radius",
                "standardParallel1",
                "standardParallel2",
                "latitudeOfOrigin",
                "centralMeridian",
                "x0",
                "y0",
                "dx",
                "dy",
            ],
        );
        assert_named(SCHEMA, "/$defs/Gaussian", &["n", "firstRow", "rowStride"]);
        assert_named(
            SCHEMA,
            "/$defs/Time",
            &[
                "unitSeconds",
                "firstFrameOffset",
                "frameCount",
                "frameStep",
                "frameOffsets",
            ],
        );
        assert_named(
            SCHEMA,
            "/$defs/Variable",
            &[
                "numericId",
                "id",
                "label",
                "unit",
                "parameter",
                "band",
                "producer",
                "aerosol",
                "ensemble",
                "quantization",
            ],
        );
        assert_named(SCHEMA, "/$defs/Parameter", &["typeOfStatisticalProcessing"]);
        assert_named(SCHEMA, "/$defs/Producer", &["id", "version"]);
    }
}
