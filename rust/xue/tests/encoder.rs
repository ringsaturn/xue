//! Unit tests for the pure stages, plus a golden test that encodes the shared
//! GRIB fixture and demands the same bytes the Python encoder wrote.
//!
//! The whole file compiles away without the feature: a decode-only build has
//! neither the encoder nor its dependencies.
#![cfg(feature = "encoder")]

use std::path::PathBuf;

use xue::encode::convert::{
    average_window_start, convert_bin, deaccumulate_precipitation, deaverage_precipitation,
    dewindow_precipitation, ConvertOptions,
};
use xue::encode::grid::{crop_grid, GridInfo};
use xue::encode::poster::encode_poster;
use xue::encode::registry::Registry;
use xue::encode::temporal::{encode_residual, group_forecast_hours, split_segments};
use xue::Bundle;

fn repository_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The snapshot embedded in the crate, which `tests/test_registry.py` at
/// the repository root holds to the Python tables.
fn registry() -> std::sync::Arc<Registry> {
    Registry::embedded()
}

// -- quantization ------------------------------------------------------------

#[test]
fn linear_codebook_declares_its_maximum_code() {
    for (variable, expected) in [
        ("tmp2m", 220),
        ("ugrd10m", 254),
        ("dswrf", 254),
        ("cref", 160),
    ] {
        let book = registry().codebook("quality", variable).expect("codebook");
        assert_eq!(
            book.as_linear().expect("linear").maximum_code(),
            expected,
            "{variable}"
        );
    }
}

#[test]
fn compact_and_balanced_profiles_differ_only_where_documented() {
    let registry = registry();
    let quality = registry.codebook("quality", "tmp2m").expect("codebook");
    let balanced = registry.codebook("balanced", "tmp2m").expect("codebook");
    let compact = registry.codebook("compact", "tmp2m").expect("codebook");
    assert_eq!(quality.metadata(), balanced.metadata());
    assert_ne!(quality.metadata(), compact.metadata());
    // Balanced keeps temperature at quality and drops precipitation to the
    // 128-level codebook.
    assert_eq!(
        registry
            .codebook("balanced", "prate")
            .expect("codebook")
            .metadata(),
        registry
            .codebook("compact", "prate")
            .expect("codebook")
            .metadata()
    );
}

// -- temporal ----------------------------------------------------------------

#[test]
fn segments_split_where_the_step_changes() {
    let axis: Vec<i64> = (0..=12).chain((15..=24).step_by(3)).collect();
    let segments = split_segments(&axis).expect("splits");
    assert_eq!(segments.len(), 2);
    assert_eq!(*segments[0].last().expect("last"), 12);
    assert_eq!(segments[1][0], 15);
}

#[test]
fn groups_never_straddle_a_cadence_change() {
    let axis: Vec<i64> = (0..=12).chain((15..=24).step_by(3)).collect();
    for group in group_forecast_hours(&axis).expect("groups") {
        let steps: Vec<i64> = group.windows(2).map(|pair| pair[1] - pair[0]).collect();
        assert!(steps.windows(2).all(|pair| pair[0] == pair[1]), "{group:?}");
        assert!(group.len() <= 6);
    }
}

#[test]
fn residuals_wrap_losslessly() {
    let current = [0u8, 255, 7, 128];
    let base = [1u8, 0, 250, 128];
    let residual = encode_residual(&current, &base).expect("residual");
    let restored: Vec<u8> = residual
        .iter()
        .zip(&base)
        .map(|(value, anchor)| value.wrapping_add(*anchor))
        .collect();
    assert_eq!(restored, current);
}

#[test]
fn ascending_unique_offsets_are_required() {
    assert!(split_segments(&[0, 1, 1]).is_err());
    assert!(split_segments(&[2, 1]).is_err());
}

// -- the grid ----------------------------------------------------------------

fn global_grid() -> GridInfo {
    GridInfo::new(1440, 721, -180.0, 90.0, 0.25, -0.25)
}

#[test]
fn a_global_grid_wraps() {
    assert!(global_grid().wraps());
    assert!(!GridInfo::new(35, 29, 105.0, 42.0, 0.5, -0.5).wraps());
}

#[test]
fn decimation_keeps_the_south_pole() {
    let half = global_grid().decimated();
    assert_eq!((half.width, half.height), (720, 361));
    assert_eq!(half.first_latitude + 360.0 * half.latitude_step, -90.0);
}

#[test]
fn cropping_covers_the_requested_box() {
    let grid = crop_grid(global_grid(), (105.0, 28.0, 122.0, 42.0)).expect("crops");
    assert!(!grid.wraps());
    assert!(grid.first_longitude <= 105.0);
    assert!(grid.first_latitude >= 42.0);
    let east = grid.first_longitude + (grid.width - 1) as f64 * grid.longitude_step;
    let south = grid.first_latitude + (grid.height - 1) as f64 * grid.latitude_step;
    assert!(east >= 122.0);
    assert!(south <= 28.0);
}

#[test]
fn cropping_across_the_antimeridian_stays_contiguous() {
    let grid = crop_grid(global_grid(), (170.0, -10.0, -170.0, 10.0)).expect("crops");
    let window = grid.crop.expect("window");
    // The window continues past the last column and wraps to column 0.
    assert!(window.column_start + window.width > window.source_width);
    assert!(grid.first_longitude >= 169.0 && grid.first_longitude <= 171.0);
}

#[test]
fn a_grid_can_only_be_cropped_once() {
    let grid = crop_grid(global_grid(), (105.0, 28.0, 122.0, 42.0)).expect("crops");
    assert!(crop_grid(grid, (105.0, 28.0, 122.0, 42.0)).is_err());
}

// -- derived precipitation ---------------------------------------------------

#[test]
fn deaccumulation_clamps_backward_steps() {
    let current = [5.0, 1.0, 3.0];
    let previous = [2.0, 4.0, 3.0];
    let rate = deaccumulate_precipitation(&current, Some(&previous), 3);
    assert_eq!(rate, vec![1.0, 0.0, 0.0]);
    // The first frame has no preceding interval.
    assert_eq!(
        deaccumulate_precipitation(&current, None, 3),
        vec![0.0, 0.0, 0.0]
    );
}

#[test]
fn averaging_windows_reset_every_six_hours() {
    assert_eq!(average_window_start(1, 6).expect("start"), 0);
    assert_eq!(average_window_start(6, 6).expect("start"), 0);
    assert_eq!(average_window_start(7, 6).expect("start"), 6);
    assert!(average_window_start(0, 6).is_err());
}

#[test]
fn deaveraging_differences_within_the_window() {
    // f001 averages one hour from the window start, f002 two hours; a constant
    // average rate therefore yields the same per-step rate at both.
    let one_mm_per_hour = 1.0 / 3600.0;
    let first = deaverage_precipitation(&[one_mm_per_hour], 1, None, None, 6).expect("first frame");
    let second =
        deaverage_precipitation(&[one_mm_per_hour], 2, Some(&[one_mm_per_hour]), Some(1), 6)
            .expect("second frame");
    assert!((first[0] - 1.0).abs() < 1e-9);
    assert!((second[0] - 1.0).abs() < 1e-9);
    // A frame from the previous window is not a valid predecessor.
    assert!(deaverage_precipitation(&[0.0], 7, Some(&[0.0]), Some(6), 6).is_err());
}

#[test]
fn accumulation_windows_reset_every_twelve_hours() {
    assert_eq!(average_window_start(1, 12).expect("start"), 0);
    assert_eq!(average_window_start(12, 12).expect("start"), 0);
    assert_eq!(average_window_start(13, 12).expect("start"), 12);
    assert_eq!(average_window_start(84, 12).expect("start"), 72);
}

#[test]
fn dewindowing_differences_within_the_window() {
    // f001 holds the first hour's total, which is its own interval.
    let first = dewindow_precipitation(&[2.5, 0.0], 1, None, None, 12).expect("first frame");
    assert_eq!(first, vec![2.5, 0.0]);
    // f005 after f002: the total grew by 4.5 mm over three hours; a total
    // that dips under packing noise clamps to zero.
    let later = dewindow_precipitation(&[7.0, 1.0], 5, Some(&[2.5, 1.25]), Some(2), 12)
        .expect("later frame");
    assert_eq!(later, vec![1.5, 0.0]);
    // f013 opens the next window: its total is the hour's alone, whatever
    // f012 held, and f012 is no predecessor of it.
    let reopened =
        dewindow_precipitation(&[0.75], 13, None, None, 12).expect("the window's first frame");
    assert_eq!(reopened, vec![0.75]);
    assert!(dewindow_precipitation(&[0.75], 13, Some(&[9.0]), Some(12), 12).is_err());
    // A window read from its third hour on spans the three hours behind it.
    let sparse = dewindow_precipitation(&[6.0], 15, None, None, 12).expect("a window entered late");
    assert_eq!(sparse, vec![2.0]);
    assert!(dewindow_precipitation(&[0.0], 0, None, None, 12).is_err());
}

// -- posters ----------------------------------------------------------------

/// Reference decoder for `encode_poster`: inflate, then undo the "Up" filter.
fn decode_poster(payload: &[u8], width: usize, height: usize) -> Result<Vec<u8>, String> {
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    let mut plane = Vec::new();
    ZlibDecoder::new(payload)
        .read_to_end(&mut plane)
        .map_err(|error| format!("poster inflate failed: {error}"))?;
    if plane.len() != width * height {
        return Err("poster payload has the wrong size".into());
    }
    for row in 1..height {
        for column in 0..width {
            plane[row * width + column] =
                plane[row * width + column].wrapping_add(plane[(row - 1) * width + column]);
        }
    }
    Ok(plane)
}

#[test]
fn posters_round_trip() {
    let grid = GridInfo::new(8, 6, -180.0, 90.0, 45.0, -30.0);
    let codes: Vec<u8> = (0..48).map(|index| (index * 7 % 251) as u8).collect();
    let (payload, poster_grid) = encode_poster(&codes, &grid).expect("encodes");
    let decoded = decode_poster(&payload, poster_grid.width, poster_grid.height).expect("decodes");
    let mut expected: Vec<u8> = Vec::new();
    for row in (0..grid.height).step_by(2) {
        for column in (0..grid.width).step_by(2) {
            expected.push(codes[row * grid.width + column]);
        }
    }
    assert_eq!(decoded, expected);
}

// -- the golden encode -------------------------------------------------------

/// Encode the shared cropped GRIB fixture and demand the exact bytes the
/// Python encoder wrote for it.
///
/// Skipped (rather than failed) when the Python fixture is absent, since it is
/// generated: `.venv/bin/python tests/prepare_bin_fixture.py`.
#[test]
fn golden_encode_matches_the_python_reference() {
    let root = repository_root();
    let fixture = root.join("tests/fixtures/gfs.2026081406.f000.crop.grib2");
    let expected_dir = root.join("tests/fixtures/generated");
    if !fixture.is_file() || !expected_dir.join("tmp2m.xue").is_file() {
        eprintln!(
            "skipping: run `.venv/bin/python tests/prepare_bin_fixture.py` to generate the fixture"
        );
        return;
    }
    let output = std::env::temp_dir().join("xue-encode-golden");
    let _ = std::fs::remove_dir_all(&output);
    // The golden fixture is the container: ask for it, and for nothing else.
    let options = ConvertOptions {
        container: true,
        zarr: false,
        ..ConvertOptions::default()
    };
    convert_bin(&[fixture], &output, &options, &registry()).expect("conversion");
    for name in [
        "tmp2m.xue",
        "tmp2m.half.xue",
        "tmp2m.poster.bin",
        "prate.xue",
        "prate.half.xue",
        "prate.poster.bin",
    ] {
        let expected = std::fs::read(expected_dir.join(name)).expect("reference artifact");
        let actual = std::fs::read(output.join(name)).expect("encoded artifact");
        assert_eq!(
            actual.len(),
            expected.len(),
            "{name} differs in length from the Python encoder's output"
        );
        assert!(
            actual == expected,
            "{name} differs from the Python encoder's output"
        );
    }
}

// -- grid families -----------------------------------------------------------

/// The CFSv2 fixture laid out the way a fetched run is: the primary frame
/// file per frame, and the pressure-level family's records in a sibling of
/// the same name under `pgb/` (`sources::family_frame_path`), which is what
/// `stage_run` in `tests/test_cfs.py` does on the reference side.
fn stage_cfs_run(root: &std::path::Path) -> Vec<PathBuf> {
    let fixtures = repository_root().join("tests/fixtures");
    let run = root.join("cfs.2026091900");
    std::fs::create_dir_all(run.join("pgb")).expect("run directory");
    let mut frames = Vec::new();
    for hour in ["f006", "f012"] {
        let primary = fixtures.join(format!("cfs.2026091900.{hour}.crop.grib2"));
        let family = fixtures.join(format!("cfs.2026091900.pgb.{hour}.crop.grib2"));
        if !primary.is_file() || !family.is_file() {
            return Vec::new();
        }
        let frame = run.join(format!("cfs.2026091900.{hour}.grib2"));
        std::fs::copy(&primary, &frame).expect("primary frame");
        std::fs::copy(
            &family,
            run.join("pgb").join(frame.file_name().expect("name")),
        )
        .expect("family frame");
        frames.push(frame);
    }
    frames
}

/// One bundle's `(width, height)` as its metadata declares it.
fn bundle_grid(path: &std::path::Path) -> (u64, u64) {
    let bytes = std::fs::read(path).unwrap_or_else(|_| panic!("{} was written", path.display()));
    let bundle = Bundle::open(&bytes).expect("a readable bundle");
    let metadata: serde_json::Value =
        serde_json::from_str(bundle.metadata_json()).expect("metadata json");
    let grid = &metadata["grid"];
    (
        grid["width"].as_u64().expect("width"),
        grid["height"].as_u64().expect("height"),
    )
}

/// A fanned-out publish job of both CFSv2 families at once: each bundle comes
/// out on the grid of the family it was read from — the 48 x 40 window of the
/// T126 Gaussian grid for the surface field, the 45 x 38 window of the 1°
/// grid for the pressure-level ones — with its own half tier and its own
/// poster. Skipped (rather than failed) when the fixtures are absent.
#[test]
fn a_group_of_both_cfs_families_builds_each_on_its_own_grid() {
    let root = std::env::temp_dir().join("xue-encode-cfs-families");
    let _ = std::fs::remove_dir_all(&root);
    let frames = stage_cfs_run(&root);
    if frames.is_empty() {
        eprintln!("skipping: the CFSv2 fixtures are absent");
        return;
    }
    let output = root.join("out");
    let options = ConvertOptions {
        model: "cfs".into(),
        bundle_ids: Some(
            ["tmp2m", "hgt500", "qflux850"]
                .iter()
                .map(|id| (*id).to_string())
                .collect(),
        ),
        manifest_path: Some(output.join("manifest.part.json")),
        container: true,
        zarr: false,
        ..ConvertOptions::default()
    };
    convert_bin(&frames, &output, &options, &registry()).expect("conversion");
    assert_eq!(bundle_grid(&output.join("tmp2m.xue")), (48, 40));
    assert_eq!(bundle_grid(&output.join("tmp2m.half.xue")), (24, 20));
    for bundle_id in ["hgt500", "qflux850"] {
        assert_eq!(
            bundle_grid(&output.join(format!("{bundle_id}.xue"))),
            (45, 38),
            "{bundle_id}"
        );
        assert_eq!(
            bundle_grid(&output.join(format!("{bundle_id}.half.xue"))),
            (23, 19),
            "{bundle_id}"
        );
    }
    // The contour-drawn pressure family ships no poster; the others do, each
    // on its own family's grid.
    assert!(output.join("tmp2m.poster.bin").is_file());
    assert!(!output.join("hgt500.poster.bin").exists());
    let manifest: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(output.join("manifest.part.json")).expect("manifest"),
    )
    .expect("manifest json");
    let variables: Vec<&str> = manifest["bundles"]
        .as_array()
        .expect("bundles")
        .iter()
        .map(|bundle| bundle["variable"].as_str().expect("variable"))
        .collect();
    assert_eq!(variables, ["tmp2m", "hgt500", "qflux850"]);
    let _ = std::fs::remove_dir_all(&root);
}

/// The other shape a fanned-out publish takes: a run directory holding the
/// family's frames and no primary frame at all, because the job's bundles
/// fetch none. The frames are listed from the family's own directory.
#[test]
fn a_group_of_the_cfs_family_alone_builds_from_the_family_directory() {
    let root = std::env::temp_dir().join("xue-encode-cfs-family-only");
    let _ = std::fs::remove_dir_all(&root);
    let frames = stage_cfs_run(&root);
    if frames.is_empty() {
        eprintln!("skipping: the CFSv2 fixtures are absent");
        return;
    }
    for frame in &frames {
        std::fs::remove_file(frame).expect("the primary frame goes");
    }
    let output = root.join("out");
    let options = ConvertOptions {
        model: "cfs".into(),
        bundle_ids: Some(vec!["hgt500".to_string(), "qflux850".to_string()]),
        container: true,
        zarr: false,
        ..ConvertOptions::default()
    };
    convert_bin(
        &[root.join("cfs.2026091900")],
        &output,
        &options,
        &registry(),
    )
    .expect("conversion");
    for bundle_id in ["hgt500", "qflux850"] {
        assert_eq!(
            bundle_grid(&output.join(format!("{bundle_id}.xue"))),
            (45, 38),
            "{bundle_id}"
        );
    }
    let _ = std::fs::remove_dir_all(&root);
}

/// A frame whose family file the fetch did not write is a conversion error
/// naming the family, not a build on half a run.
#[test]
fn a_frame_whose_family_file_is_missing_is_refused() {
    let root = std::env::temp_dir().join("xue-encode-cfs-short");
    let _ = std::fs::remove_dir_all(&root);
    let frames = stage_cfs_run(&root);
    if frames.is_empty() {
        eprintln!("skipping: the CFSv2 fixtures are absent");
        return;
    }
    let missing = root
        .join("cfs.2026091900/pgb")
        .join(frames[1].file_name().expect("name"));
    std::fs::remove_file(&missing).expect("the family frame goes");
    let options = ConvertOptions {
        model: "cfs".into(),
        bundle_ids: Some(vec!["tmp2m".to_string(), "hgt500".to_string()]),
        container: true,
        zarr: false,
        ..ConvertOptions::default()
    };
    let error =
        convert_bin(&frames, &root.join("out"), &options, &registry()).expect_err("refused");
    assert!(error.to_string().contains("pgb"), "{error}");
    let _ = std::fs::remove_dir_all(&root);
}
