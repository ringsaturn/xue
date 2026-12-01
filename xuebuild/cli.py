from __future__ import annotations

import argparse
import json
import logging
import shlex
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .airport import images as airport_images
from .airport.build import build_product as build_airport_product
from .airport.build import load_previous_index as load_previous_airport_index
from .airport.fetch import fetch_round as fetch_airport_round
from .airport.schema import floor_round as floor_airport_round
from .airport.schema import parse_round as parse_airport_round
from .alerts.archive import archive_round as archive_alerts_round
from .alerts.areas import SETS as ALERTS_AREA_SETS
from .alerts.areas import build_area_set as build_alerts_area_set
from .alerts.boxes import DATA_ORIGIN as ALERTS_DATA_ORIGIN
from .alerts.build import build_product as build_alerts_product
from .alerts.build import load_previous_index as load_previous_alerts_index
from .alerts.fetch import fetch_round as fetch_alerts_round
from .alerts.networks import NETWORKS as ALERTS_NETWORKS
from .alerts.schema import floor_round as floor_alerts_round
from .alerts.schema import parse_round as parse_alerts_round
from .aq import cli as aq_cli
from .assemble import (
    DEFAULT_MAX_GROUPS,
    assemble_run,
    bundle_group_matrix,
    bundle_group_slug,
    missing_bundle_ids,
    partial_manifest_path,
    read_manifest,
)
from .columnbuild import build_columns, column_inputs, columns_missing
from .discover import bundle_input_ids, published_bundle_ids
from .encoder import convert_bin
from .errors import ConversionError, XueError
from .fetch import WINDOW_FILENAME, fetch_run, parse_run, resolve_run, window_summary
from .fire.build import build_product as build_fire_product
from .fire.build import load_previous_index as load_previous_fire_index
from .fire.fetch import fetch_round as fetch_fire_round
from .fire.schema import WINDOW_HOURS as FIRE_WINDOW_HOURS
from .fire.schema import floor_round as floor_fire_round
from .fire.schema import parse_round as parse_fire_round
from .fire.sensors import SOURCES as FIRE_SOURCES
from .localrun import LOCAL_DIRECTORY, build_local_run, parse_bbox
from .nexrad.build import build_case as build_nexrad_case
from .nexrad.build import catch_up as catch_up_nexrad
from .nexrad.build import load_previous_window as load_previous_nexrad_window
from .nexrad.build import load_stations as load_nexrad_stations
from .nexrad.build import shell_sites as nexrad_shell_sites
from .nexrad.build import write_pointer as write_nexrad_pointer
from .nexrad.fetch import published_sites as nexrad_published_sites
from .nexrad.schema import WINDOW_FILENAME as NEXRAD_WINDOW_FILENAME
from .nexrad.schema import floor_round as floor_nexrad_round
from .nexrad.schema import parse_round as parse_nexrad_round
from .nexrad.schema import round_directory as nexrad_round_directory
from .segments import cut_round as cut_round_segments
from .showcase import CASE_SIDECAR, build_case, load_cases, refresh_sidecar, write_catalog
from .sounding.build import build_product as build_sounding_product
from .sounding.build import load_previous_index as load_previous_sounding_index
from .sounding.build import previous_watermarks as sounding_watermarks
from .sounding.fetch import DEFAULT_SOURCES as SOUNDING_SOURCE_IDS
from .sounding.fetch import fetch_sources as fetch_sounding_sources
from .sounding.fetch import is_source as is_sounding_source
from .sounding.schema import parse_issue as parse_sounding_issue
from .sources import SOURCES, source_spec
from .stac import POINT_PRODUCTS, write_point_product_documents, write_run_documents
from .synop.build import build_product as build_synop_product
from .synop.build import load_previous_index as load_previous_synop_index
from .synop.fetch import fetch_round as fetch_synop_round
from .synop.networks import NETWORKS as SYNOP_NETWORKS
from .synop.schema import floor_round as floor_synop_round
from .synop.schema import parse_round as parse_synop_round
from .tc import images as tc_images
from .tc.archive import MONTH as TC_MONTH
from .tc.archive import Archive as TcArchive
from .tc.archive import BestMatcher as TcBestMatcher
from .tc.archive import rekey as tc_rekey
from .tc.backfill import SOURCES as TC_BACKFILL_SOURCES
from .tc.backfill import backfill as tc_backfill
from .tc.build import ECMWF_OWN_NUMBERING as TC_ECMWF_OWN_NUMBERING
from .tc.build import build_product as build_tc_product
from .tc.build import load_previous_index as load_previous_tc_index
from .tc.fetch import SOURCE_IDS as TC_SOURCE_IDS
from .tc.fetch import fetch_sources as fetch_tc_sources
from .tc.harvest import GENESIS_HOURS as TC_GENESIS_HOURS
from .tc.harvest import LOOKBACK_HOURS as TC_LOOKBACK_HOURS
from .tc.harvest import harvest_ibtracs as tc_harvest_ibtracs
from .tc.harvest import harvest_issues as tc_harvest_issues
from .tc.schema import parse_issue as parse_tc_issue
from .tc.score import score_stale as tc_score_stale

# The longest axis any source publishes — CFSv2's thirty-nine weeks, against
# the 240 to 384 hours every other forecast reaches. Derived rather than
# written down so a source that reaches further only has to say so once; the
# bound is a typo catcher, and each source rejects an hour off its own axis
# with the axis in the message (`SourceSpec.forecast_hours`).
MAX_FORECAST_HOURS = max(spec.horizon_hours for spec in SOURCES.values())


def forecast_hours(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("hours must be an integer") from exc
    if not 0 <= parsed <= MAX_FORECAST_HOURS:
        raise argparse.ArgumentTypeError(f"hours must be between 0 and {MAX_FORECAST_HOURS}")
    return parsed


def round_name(value: str) -> str:
    """``HHMM`` of a rolling-window round, or ``now`` for the current UTC
    minute."""
    if value == "now":
        return datetime.now(UTC).strftime("%H%M")
    if len(value) != 4 or not value.isdigit() or int(value[:2]) > 23 or int(value[2:]) > 59:
        raise argparse.ArgumentTypeError("round must be HHMM (UTC) or now")
    return value


def _common_run_arguments(parser: argparse.ArgumentParser, *, force_help: str) -> None:
    parser.add_argument(
        "--run",
        default="latest",
        help="latest or a UTC cycle in YYYYMMDDHH format; on an observation source, the window's "
        "first hour, or latest for the live window ending at the bucket's newest frame",
    )
    parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour, inclusive; must lie on the model's published axis "
        "(e.g. GFS: hourly to 120, then 3-hourly to 240); defaults to the whole axis "
        "the model publishes (240 for the global models, 18 for HRRR, 84 for RRFS and WOOF-NAM, 120 for GEFS-Aerosols, "
        "6552 for CFSv2, whose axis starts at 6); on an observation "
        "source, the window length in hours (3 for MRMS, its volume, JMA and the CMA mosaic)",
    )
    parser.add_argument("--force", action="store_true", help=force_help)


def _model_argument(parser: argparse.ArgumentParser, *, fetched_only: bool = True) -> None:
    """The --model choice. Fetching and building are for the sources with a
    bucket to fetch from — every forecast and the three observation feeds;
    conversion also takes any source's run directory or, for a series-file
    observation, one NetCDF file."""
    choices = tuple(name for name, source in SOURCES.items() if source.fetched or not fetched_only)
    parser.add_argument(
        "--model",
        choices=choices,
        default="gfs",
        help=(
            "data source: NOAA GFS 0.25 degree (hourly), ECMWF IFS open data "
            "(3-hourly, with the ensemble's spreads and 24-hour precipitation probabilities on 00Z and 12Z), "
            "ifs, the same ECMWF IFS open data at 0.1 degree (3-hourly to 144, 6-hourly to 240), "
            "ECMWF AIFS Single open data (6-hourly to 360), "
            "ifshres, ECMWF IFS HRES at 0.1 degree from its native 9 km grid via Open-Meteo "
            "(hourly to 90, 3-hourly to 144, 6-hourly to 360; 00Z and 12Z, fetched through the om2nc tool), "
            "GFS surface flux on the native ~13 km grid (hourly, adds dswrf), "
            "NOAA HRRR over the contiguous US (3 km, a cycle every hour, hourly to 18), "
            "rrfs, NOAA RRFS over the contiguous US with its smoke and dust (3 km, hourly to 84; "
            "00Z, 06Z, 12Z and 18Z), "
            "woofnam, WOOF-NAM by Recast over North America on NCEP grid 218 (12 km, hourly to 84; "
            "00Z, 06Z, 12Z and 18Z; not a NOAA forecast), "
            "gefsaero, NOAA GEFS-Aerosols at 0.25 degree (3-hourly to 120: aerosol optical "
            "depth by species and the surface PM2.5 / PM10), "
            "cmadust, CMA-CW/DUST over Asia at 0.15 degree (hourly to 72, 3-hourly to 168; 00Z and 12Z, "
            "from the WMO WIS2 global caches: surface dust concentration and dust optical depth), "
            "silam, FMI SILAM global air quality at 0.2 degree (hourly from 1 to 72, 3-hourly to 120; 00Z, "
            "from the FMI AWS open data bucket: surface PM2.5 and PM10), "
            "cfs, NCEP CFSv2 seasonal on its T126 Gaussian grid (6-hourly from 6 to 6552 hours, "
            "thirty-nine weeks; 00Z and 12Z), "
            "iconeu, DWD ICON-EU over Europe at 0.0625 degree (hourly to 78, 3-hourly to 120), "
            "arpege, Meteo-France ARPEGE at 0.25 degree (hourly to 48, 3-hourly to 102), "
            "gsm, JMA GSM at 1.25 degree (6-hourly to 132, 12-hourly to 264; 00Z and 12Z, "
            "from GISC Tokyo: no precipitation), "
            "cmageps, the CMA GRAPES GEPS ensemble's centre, quartiles, spreads and precipitation probabilities at 0.25 degree (6-hourly to 360; "
            "00Z and 12Z, from the WMO WIS2 global caches), "
            "NOAA MRMS, the radar mosaic over the contiguous US (an observation every "
            "two minutes; --run names the window's first hour and --hours its length, 3 by default), "
            "mrms3d, its reflectivity volume on 33 levels from 0.5 to 19 km (a frame every ten "
            "minutes at 0.05 degree; a window the same way), "
            "JMA, the precipitation nowcast over Japan (an observation every five minutes, "
            "fetched through the jma-radar tool; a window the same way), "
            "hkonowcast, the Hong Kong Observatory rainfall nowcast over the Pearl River Delta "
            "(the newest issue's four half-hourly accumulations as rates, sampled onto 0.019 x 0.018 degree; "
            "--run names the hour its first frame falls in, and only the newest issue can be fetched), "
            "cwa, the CWA radar composite reflectivity over Taiwan (an observation every ten minutes "
            "at 0.0125 degree, read from the agency's two-week history; a window the same way), "
            "cma, the CMA composite reflectivity mosaic over China (an observation every "
            "six minutes, read out of its daily Zarr archive; "
            "a window the same way"
            + ("" if fetched_only else ", or one NetCDF file the tool wrote")
            + "), himawari, the Himawari-9 10.4 µm infrared window and Dust RGB (an observation every ten "
            "minutes, warped from NOAA's ISatSS tiles onto a 0.04° grid; a window the same way), "
            "himawarijp, the same over Japan alone at 0.01° with the true colour "
            "(only the tiles reaching 24–46°N, 122–148°E), "
            "goeseast / goeswest, the same from GOES-19 and GOES-18 (NOAA's CMIPF full-disk files), "
            "or meteosat, the same from Meteosat-12 FCI on the hour alone (the EUMETSAT Data Store, an "
            "account's EUMETSAT_CONSUMER_KEY / EUMETSAT_CONSUMER_SECRET in the environment)"
            + (
                ""
                if fetched_only
                else "; with no feed, read from the directory a local tool wrote: woof, a Recast WOOF (WRF-ARW) "
                "nest (xue wrf-series), and efas / efaswb, the Copernicus EFAS v5 river discharge forecast "
                "and water balance on its 1/60 degree grid (6-hourly from 6 to 120 hours, xue efas-series), and "
                "era5, the ECMWF ERA5 reanalysis on its 0.25 degree grid (hourly from the window's first hour "
                "to 1440 hours, xue era5-series), and cams, the CAMS global aerosol analyses on their 0.4 degree "
                "grid (3-hourly from the window's first hour to 1440 hours, xue cams-series)"
            )
        ),
    )


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(
        prog="xue", description="Pack weather forecasts into Xue bundles and build the viewer"
    )
    root.add_argument("-v", "--verbose", action="store_true", help="show detailed progress")
    commands = root.add_subparsers(dest="command", required=True)

    fetch = commands.add_parser("fetch", help="download exact GRIB2 records from NOAA or ECMWF")
    _common_run_arguments(fetch, force_help="download and replace existing GRIB files")
    _model_argument(fetch)
    fetch.add_argument("--raw-dir", type=Path, default=Path("data/raw"))

    build_bin_parser = commands.add_parser(
        "build-bin", help="fetch a run and build per-variable Xue bundles and the manifest"
    )
    _common_run_arguments(build_bin_parser, force_help="replace existing bundle and manifest")
    _model_argument(build_bin_parser)
    build_bin_parser.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    build_bin_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    build_bin_parser.add_argument("--work-dir", type=Path, default=Path("data/work"))
    build_bin_parser.add_argument("--profile", choices=("quality", "compact", "balanced"), default="quality")
    build_bin_parser.add_argument(
        "--force-download",
        action="store_true",
        help="download GRIB files again even when valid local files exist",
    )
    build_bin_parser.add_argument(
        "--skip-variants",
        action="store_true",
        help="do not build the reduced-resolution variant bundles (the .half tier; on the satellite sources the .quarter tier too)",
    )
    build_bin_parser.add_argument(
        "--xue",
        dest="container",
        action="store_true",
        help="also write each bundle's .xue container (and name it in the manifest) beside its Zarr store, "
        "from the same codes; a build writes the store alone otherwise",
    )
    build_bin_parser.add_argument(
        "--no-series",
        dest="series",
        action="store_false",
        help="do not write the series companion stores (<bundle>.series.zarr) the point-read bundles "
        "would otherwise ship (docs/zarr-profile.md)",
    )
    build_bin_parser.add_argument(
        "--bundles",
        nargs="+",
        metavar="BUNDLE",
        help="build only these bundles (one job of a fanned-out publish): fetch just their inputs, "
        "write a manifest.part.<group>.json beside them instead of manifest.json and a zarr.part.<bundle>.json "
        "in each shared store instead of its group document, and no live pointer",
    )
    build_bin_parser.add_argument(
        "--round",
        type=round_name,
        metavar="HHMM",
        help="one round of a rolling window (the live MRMS feed): write the run into the "
        "<model>.<run>/<HHMM>/ subdirectory, so a rebuild of the same run never overwrites artifacts "
        "a viewer may still be reading, and point the live pointer at that round; now for the current "
        "UTC minute",
    )
    build_bin_parser.add_argument(
        "--segments",
        action="store_true",
        help="with --round: cut every store into clock-aligned segments under <model>.segments/ "
        '(docs/zarr-profile.md, "Segmented stores"), naming again the ones the live round already published',
    )
    build_bin_parser.add_argument(
        "--live-pointer",
        type=Path,
        metavar="PATH",
        help="with --segments: the live pointer (make live-pointer), whose manifestPath places the live round",
    )
    build_bin_parser.add_argument(
        "--live-manifest",
        type=Path,
        metavar="PATH",
        help="with --segments: the live round's manifest (make live-manifest), whose segments are reused",
    )

    assemble_parser = commands.add_parser(
        "assemble-run",
        help="merge the manifest.part.*.json of a run built with --bundles into its manifest.json, the shared "
        "stores' zarr.part.*.json into their group documents, and write the live pointer",
    )
    assemble_parser.add_argument("--run", required=True, help="the UTC cycle the parts were built from, YYYYMMDDHH")
    assemble_parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour the parts were built to, inclusive (default: the whole axis the model publishes)",
    )
    assemble_parser.add_argument("--force", action="store_true", help="replace an existing manifest")
    assemble_parser.add_argument(
        "--base-manifest",
        type=Path,
        help=(
            "top up instead of assemble: the run's live manifest, whose entries the parts are merged onto "
            "(a part replaces the live entry for the same bundle)"
        ),
    )
    assemble_parser.add_argument(
        "--base-stores",
        type=Path,
        help=(
            "with --base-manifest: a directory holding the live run's shared group documents at their manifest "
            "paths (<dir>/bundles.zarr/zarr.json, …; make live-store-groups), merged under the parts"
        ),
    )
    assemble_parser.add_argument(
        "--columns",
        type=Path,
        help=(
            "the descriptor ({run, stores, columns}) the columns job left: its store is named in the manifest when it "
            "was cut for this run against these group documents, otherwise a warning and the run has none"
        ),
    )
    _model_argument(assemble_parser)
    assemble_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))

    columns_parser = commands.add_parser(
        "build-columns",
        help="cut a built run's column store (docs/zarr-profile.md) from its map stores on disk, name it in the "
        "manifest and rewrite the live pointer and the STAC documents",
    )
    columns_parser.add_argument("--run", required=True, help="the UTC cycle whose manifest is on disk, YYYYMMDDHH")
    columns_parser.add_argument("--jobs", type=int, default=None, help="shards cut at once (default: one per core)")
    columns_parser.add_argument(
        "--dry", action="store_true", help="check the inputs and print the arrays; write nothing"
    )
    _model_argument(columns_parser)
    columns_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))

    inputs_parser = commands.add_parser(
        "column-inputs",
        help="print the run-relative objects build-columns reads, one per line (none on a source with no column store)",
    )
    inputs_parser.add_argument("--manifest", type=Path, required=True, help="the run's manifest")

    missing_parser = commands.add_parser(
        "columns-missing",
        help="print true when the source ships a column store and this manifest names none, false otherwise",
    )
    _model_argument(missing_parser)
    missing_parser.add_argument("--base-manifest", type=Path, required=True, help="the run's manifest as published")

    registry_parser = commands.add_parser(
        "registry",
        help="print the registry document (docs/registry.md): the variables, bundles and sources this tree builds",
    )
    registry_parser.add_argument("--output", type=Path, help="write the document here instead of standard output")
    registry_parser.add_argument(
        "--shell",
        type=Path,
        help="also write the shell's trimmed copy here (web/src/data/registry.ts, docs/registry.md)",
    )

    stac_parser = commands.add_parser(
        "stac",
        help="rewrite a published run's or point product issue's STAC documents (docs/stac.md) from the "
        "manifest or index on disk: its item.json, the source's or product's collection.json and live "
        "item.json, and the root catalog.json",
    )
    stac_parser.add_argument("--run", help="the run whose manifest is on disk, YYYYMMDDHH")
    stac_parser.add_argument("--round", type=round_name, metavar="HHMM", help="the round of a rolling window")
    _model_argument(stac_parser)
    stac_parser.add_argument(
        "--product",
        choices=POINT_PRODUCTS,
        help="a point product instead of a run (docs/sounding.md, docs/airport.md, docs/synop.md, docs/tc.md, "
        "docs/nexrad.md, docs/fire.md); "
        "needs --issue",
    )
    stac_parser.add_argument(
        "--issue",
        help="the point product issue whose index.json is on disk: YYYYMMDDHH for sounding and tc, "
        "YYYYMMDDHHMM for an airport, synop, nexrad or fire round",
    )
    stac_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))

    groups_parser = commands.add_parser(
        "bundle-groups",
        help="print the bundle groups a fanned-out publish builds, as a GitHub Actions matrix (JSON)",
    )
    _model_argument(groups_parser)
    groups_parser.add_argument(
        "--max-jobs",
        type=int,
        default=DEFAULT_MAX_GROUPS,
        help=f"most groups to split the run into (default {DEFAULT_MAX_GROUPS})",
    )
    groups_parser.add_argument(
        "--base-manifest",
        type=Path,
        help=(
            "group only the published bundles this manifest (the run as R2 serves it) lacks — "
            "the top-up's build jobs; prints [] when it lacks none"
        ),
    )

    local_parser = commands.add_parser(
        "build-local",
        help="rebuild one archived run into data/local/<model>.<run>/ (Zarr stores and manifest; nothing is uploaded)",
    )
    _model_argument(local_parser)
    local_parser.add_argument("--run", required=True, help="the UTC cycle to rebuild, YYYYMMDDHH (not latest)")
    local_parser.add_argument(
        "--hours",
        type=forecast_hours,
        default=None,
        help="last forecast hour, inclusive, on the model's published axis; defaults to the whole axis",
    )
    local_parser.add_argument(
        "--bbox", metavar="W,S,E,N", help="crop to this box in degrees; the whole domain when omitted"
    )
    local_parser.add_argument(
        "--bundles",
        nargs="+",
        metavar="BUNDLE",
        help="build only these bundles (and fetch only their inputs); every published bundle when omitted",
    )
    local_parser.add_argument("--output-dir", type=Path, default=Path("data") / LOCAL_DIRECTORY)
    local_parser.add_argument(
        "--raw-dir",
        type=Path,
        default=Path("data/raw"),
        help=f"raw root; the run's GRIB files land in <raw-dir>/{LOCAL_DIRECTORY}/<model>.<run>/",
    )
    local_parser.add_argument("--work-dir", type=Path, default=Path("data/work"))
    local_parser.add_argument("--profile", choices=("quality", "compact", "balanced"), default="quality")
    local_parser.add_argument(
        "--no-series",
        dest="series",
        action="store_false",
        help="do not derive the series companion stores (<bundle>.series.zarr) of the source's point-read bundles",
    )
    local_parser.add_argument("--force", action="store_true", help="replace an existing local manifest and stores")
    local_parser.add_argument(
        "--force-download",
        action="store_true",
        help="download GRIB files again even when valid local files exist",
    )

    showcase_parser = commands.add_parser(
        "showcase",
        help="build the historical showcase cases (past runs cropped to one weather event)",
    )
    showcase_commands = showcase_parser.add_subparsers(dest="showcase_command", required=True)

    showcase_build = showcase_commands.add_parser("build", help="fetch, crop and encode one or more cases")
    showcase_build.add_argument(
        "cases",
        nargs="*",
        help="case ids to build; every definition in --cases-dir when omitted",
    )
    showcase_build.add_argument("--cases-dir", type=Path, default=Path("showcase/cases"))
    showcase_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    showcase_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    showcase_build.add_argument("--work-dir", type=Path, default=Path("data/work"))
    showcase_build.add_argument("--force", action="store_true", help="replace an existing case manifest")
    showcase_build.add_argument(
        "--force-download",
        action="store_true",
        help="download GRIB files again even when valid local files exist",
    )
    showcase_build.add_argument(
        "--skip-catalog",
        action="store_true",
        help="do not rewrite showcase.json after building",
    )
    showcase_build.add_argument(
        "--xue",
        dest="container",
        action="store_true",
        help="also write each bundle's .xue container (and name it in the manifest) beside its Zarr store, "
        "from the same codes; a build writes the store alone otherwise",
    )

    showcase_catalog = showcase_commands.add_parser(
        "catalog", help="rewrite showcase.json from the cases already built on disk"
    )
    showcase_catalog.add_argument("--output-dir", type=Path, default=Path("web/public/data"))

    showcase_refresh = showcase_commands.add_parser(
        "refresh",
        help="rewrite built cases' catalog rows (title, summary, tags, credit) from their definitions, without rebuilding",
    )
    showcase_refresh.add_argument(
        "cases", nargs="*", help="case ids; every built definition in --cases-dir when omitted"
    )
    showcase_refresh.add_argument("--cases-dir", type=Path, default=Path("showcase/cases"))
    showcase_refresh.add_argument("--output-dir", type=Path, default=Path("web/public/data"))

    showcase_check = showcase_commands.add_parser("check", help="validate the case definitions without building")
    showcase_check.add_argument("cases", nargs="*")
    showcase_check.add_argument("--cases-dir", type=Path, default=Path("showcase/cases"))

    tc_build = commands.add_parser(
        "tc-build",
        help="fetch the tropical cyclone track sources and write one tc.<issue>/ product directory and its pointer",
    )
    tc_build.add_argument(
        "--issue",
        default="now",
        help="the aggregation hour, YYYYMMDDHH in UTC, or now (the current hour); one directory per hour",
    )
    tc_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    tc_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_build.add_argument(
        "--sources",
        help=f"comma-separated subset of the sources to build from (default: all of {','.join(TC_SOURCE_IDS)})",
    )
    tc_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous hour's index.json, whose system ids carry over (default: the one the local "
        "latest-tc.json names, if any; `make live-tc-index` fetches the live one)",
    )
    tc_build.add_argument("--offline", action="store_true", help="build from what is already fetched; touch no network")
    tc_build.add_argument("--force", action="store_true", help="rebuild an issue whose directory exists")
    tc_build.add_argument("--force-download", action="store_true", help="fetch every source again")

    tc_archive = commands.add_parser(
        "tc-archive",
        help="fold the published hourly tc issues (or, with --backfill, the centres' own archives) into the "
        "monthly tc/archive/ tree and its catalog",
    )
    tc_archive.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the hourly issues and the published archive are read from",
    )
    tc_archive.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_archive.add_argument(
        "--offline",
        action="store_true",
        help="work on the archive already under --output-dir; read nothing from --base-url",
    )
    tc_archive.add_argument("--lookback", type=int, default=TC_LOOKBACK_HOURS, help="hours of issues to harvest")
    tc_archive.add_argument(
        "--genesis",
        type=int,
        default=TC_GENESIS_HOURS,
        help="hours to read back for a newly numbered system's earlier forecasts",
    )
    tc_archive.add_argument("--no-ibtracs", action="store_true", help="leave the season best tracks to the next run")
    tc_archive.add_argument(
        "--no-score",
        action="store_true",
        help="leave the track-error scores of the seasons this run changed to the next run",
    )
    tc_archive.add_argument(
        "--rescore",
        help="comma-separated seasons to score again even when nothing they depend on changed",
    )
    tc_archive.add_argument(
        "--backfill",
        help=f"instead of harvesting, backfill from these comma-separated sources: {','.join(TC_BACKFILL_SOURCES)}",
    )
    tc_archive.add_argument(
        "--rekey",
        action="store_true",
        help="instead of harvesting, move the archived ECMWF tracks of the basins where ECMWF numbers storms "
        "itself onto the storm their start lies on, for the months --from to --to",
    )
    tc_archive.add_argument("--from", dest="first", help="first month to backfill, YYYY-MM")
    tc_archive.add_argument("--to", dest="last", help="last month to backfill, YYYY-MM (default: the current one)")
    tc_archive.add_argument(
        "--ibtracs-csv",
        type=Path,
        help="backfill ibtracs from this copy of the CSV instead of downloading it; --from and --to name its seasons by year",
    )

    tc_images_parser = commands.add_parser(
        "tc-images",
        help="draw the archived storms and seasons whose best tracks changed into tc-images/ and its index "
        "(the static pages' pictures; needs the tcimages dependency group)",
    )
    tc_images_parser.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the archive and the live picture index are read from",
    )
    tc_images_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    tc_images_parser.add_argument("--cache-dir", type=Path, default=Path("data/cache/naturalearth"))
    tc_images_parser.add_argument("--force", action="store_true", help="draw every picture again")

    airport_images_parser = commands.add_parser(
        "airport-images",
        help="draw the share cards of the airport pages whose airport or neighbours changed into airport-images/ "
        "and its index (needs the tcimages dependency group)",
    )
    airport_images_parser.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data origin the live card index is read from",
    )
    airport_images_parser.add_argument("--airports", type=Path, default=Path("web/tooling/airports.json"))
    airport_images_parser.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    airport_images_parser.add_argument("--cache-dir", type=Path, default=Path("data/cache/naturalearth"))
    airport_images_parser.add_argument("--force", action="store_true", help="draw every card again")

    airport_build = commands.add_parser(
        "airport-build",
        help="fetch the airport METAR and TAF caches and write one airport/YYYY/MM/DD/airport.<round>/ index, its history.jsonl and the pointer",
    )
    airport_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of ten, or now (this minute floored to ten)",
    )
    airport_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    airport_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    airport_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose history.jsonl this round merges onto (default: the one the "
        "local latest-airport.json names, if any; `make live-airport-index` fetches the live one and its history)",
    )
    airport_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    airport_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    airport_build.add_argument(
        "--force-download", action="store_true", help="fetch every source again, station table included"
    )

    nexrad_build = commands.add_parser(
        "nexrad-build",
        help="fetch the WSR-88D sweeps newer than the live window and write one nexrad.<round>/ (a polar store per "
        "product and the window manifest), the pointer and the round's STAC item",
    )
    nexrad_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of five, or now (this minute floored to five)",
    )
    nexrad_build.add_argument(
        "--sites",
        required=True,
        help="comma-separated three-letter site ids (TLX,GWX,…), or `all` for every NEXRAD site in the station table",
    )
    nexrad_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    nexrad_build.add_argument(
        "--offline", action="store_true", help="build from the sweeps already on disk; touch no network"
    )

    nexrad_case = commands.add_parser(
        "nexrad-case",
        help="write a past interval's five-minute nexrad rounds into <output-dir>/<case id>/radar/ as one window store per product, the "
        "radar overlay of the showcase case of that id",
    )
    nexrad_case.add_argument("case", type=Path, help="the case definition: {id, start, end, sites}")
    nexrad_case.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_case.add_argument("--output-dir", type=Path, default=Path("web/public/data/showcase"))
    nexrad_case.add_argument("--offline", action="store_true", help="build from the sweeps already on disk")

    nexrad_sites = commands.add_parser(
        "nexrad-sites",
        help="write the shell's static radar site table: every NEXRAD station that published N0B yesterday (UTC)",
    )
    nexrad_sites.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    nexrad_sites.add_argument("--output", type=Path, default=Path("web/src/products/radar/sites.json"))

    synop_build = commands.add_parser(
        "synop-build",
        help="fetch the surface station networks and write one synop/YYYY/MM/DD/synop.<round>/ index, a <network>.jsonl per network "
        "and the pointer",
    )
    synop_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of ten, or now (this minute floored to ten)",
    )
    synop_build.add_argument(
        "--networks",
        help=f"comma-separated networks to fetch (default: all of {', '.join(network.id for network in SYNOP_NETWORKS)}); "
        "the others carry their history over",
    )
    synop_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    synop_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    synop_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose network files this round merges onto (default: the one the "
        "local latest-synop.json names, if any; `make live-synop-index` fetches the live one and its files)",
    )
    synop_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    synop_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    synop_build.add_argument(
        "--force-download", action="store_true", help="fetch every source again, station tables included"
    )

    aq_cli.add_parser(commands)
    alerts_build = commands.add_parser(
        "alerts-build",
        help="fetch the weather warning services and write one alerts/YYYY/MM/DD/alerts.<round>/ snapshot, a <network>.jsonl per network "
        "and the pointer (docs/alerts.md)",
    )
    alerts_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHHMM in UTC with the minute a multiple of five, or now (this minute floored to five)",
    )
    alerts_build.add_argument(
        "--networks",
        help=f"comma-separated networks to fetch (default: all of {', '.join(network.id for network in ALERTS_NETWORKS)}); "
        "the others carry the previous round's alerts over",
    )
    alerts_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    alerts_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    alerts_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, against which ended[] is measured and from whose network files a failed "
        "network carries over (default: the one the local latest-alerts.json names, if any; `make live-alerts-index` "
        "fetches the live one and its files)",
    )
    alerts_build.add_argument(
        "--areas-base-url",
        default=ALERTS_DATA_ORIGIN,
        help="the data origin a boundary set's bbox file is fetched from when the raw directory's alerts-areas/ "
        "lacks it (not with --offline)",
    )
    alerts_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    alerts_build.add_argument(
        "--force", action="store_true", help="rebuild a round whose index exists, and fetch it again"
    )

    alerts_archive = commands.add_parser(
        "alerts-archive",
        help="journal a published alerts round into the monthly archive and, at most once an hour, fold the journal "
        "into the month files (docs/alerts.md §12); prints the files to upload, in order",
    )
    alerts_archive.add_argument("--round", required=True, help="the round just published, YYYYMMDDHHMM")
    alerts_archive.add_argument(
        "--output-dir", type=Path, default=Path("web/public/data"), help="where the round and the one before it are"
    )
    alerts_archive.add_argument(
        "--archive-dir",
        type=Path,
        default=Path("data/alerts-archive"),
        help="the publisher's persistent archive state: the journal and alerts/archive/ as published",
    )
    alerts_archive.add_argument(
        "--base-url",
        default=ALERTS_DATA_ORIGIN,
        help="the data origin the published catalog and missing months are read from",
    )
    alerts_archive.add_argument(
        "--offline", action="store_true", help="read no published catalog; the archive directory's own stands for it"
    )
    alerts_archive.add_argument("--compact", action="store_true", help="fold the journal now, whatever the hour")

    alerts_areas = commands.add_parser(
        "alerts-areas",
        help="build a warning boundary set (one PMTiles file) from a downloaded upstream release with ogr2ogr and "
        "tippecanoe (docs/alerts.md §9); prints the length and CRC32 the network table pins",
    )
    alerts_areas.add_argument("--set", required=True, choices=tuple(ALERTS_AREA_SETS), dest="area_set")
    alerts_areas.add_argument(
        "--source", type=Path, required=True, help="the directory holding the release's shapefiles or zips"
    )
    alerts_areas.add_argument(
        "--version",
        required=True,
        help="the day the set is built, YYYYMMDD (a letter after it for a second build that day)",
    )
    alerts_areas.add_argument("--output", type=Path, default=Path("web/public/data/alerts-areas"))

    fire_build = commands.add_parser(
        "fire-build",
        help="fetch the NASA FIRMS active fire files and write one fire.<round>/ index, a <sensor>.jsonl per sensor "
        "and the pointer",
    )
    fire_build.add_argument(
        "--round",
        default="now",
        help="the round, YYYYMMDDHH00 in UTC, or now (this hour)",
    )
    fire_build.add_argument(
        "--sources",
        help=f"comma-separated FIRMS files to fetch (default: all of {', '.join(source.id for source in FIRE_SOURCES)}); "
        "the others' sensors carry their history over",
    )
    fire_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    fire_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    fire_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous round's index.json, whose sensor files this round merges onto (default: the one the "
        "local latest-fire.json names, if any; `make live-fire-index` fetches the live one and its files)",
    )
    fire_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    fire_build.add_argument("--force", action="store_true", help="rebuild a round whose index exists")
    fire_build.add_argument("--force-download", action="store_true", help="fetch every file again")
    fire_build.add_argument(
        "--window-hours",
        type=int,
        default=FIRE_WINDOW_HOURS,
        help=f"how far back the round's files reach (default: {FIRE_WINDOW_HOURS}, the live product's seven days); "
        "a showcase case's round holds its whole event",
    )

    sounding_build = commands.add_parser(
        "sounding-build",
        help="fetch the radiosonde bulletins and write one sounding.<issue>/ product directory and its pointer",
    )
    sounding_build.add_argument(
        "--issue",
        default="now",
        help="the aggregation hour, YYYYMMDDHH in UTC, or now (the current hour); one directory per hour",
    )
    sounding_build.add_argument("--raw-dir", type=Path, default=Path("data/raw"))
    sounding_build.add_argument("--output-dir", type=Path, default=Path("web/public/data"))
    sounding_build.add_argument(
        "--sources",
        help=f"comma-separated sources to build from: the gateways, wis2 (every national WIS2 node with a TEMP "
        f"topic, discovered each hour), one wis2:<centre>, or meteofrance (Météo-France's open-data files) "
        f"(default: {','.join(SOUNDING_SOURCE_IDS)})",
    )
    sounding_build.add_argument(
        "--previous-index",
        type=Path,
        help="the previous hour's index.json, whose watermark bounds the fetch and whose soundings.jsonl carries "
        "forward the stations with no new ascent (default: the one the local latest-sounding.json names, if any; "
        "`make live-sounding-index` fetches the live one and its soundings.jsonl)",
    )
    sounding_build.add_argument(
        "--offline", action="store_true", help="build from what is already fetched; touch no network"
    )
    sounding_build.add_argument("--force", action="store_true", help="rebuild an issue whose directory exists")
    sounding_build.add_argument(
        "--force-download", action="store_true", help="list and fetch each source again, ignoring the watermark"
    )

    indicators_build = commands.add_parser(
        "indicators-build",
        help="append each source's new run to the agriculture indicators (features/<source>/<yyyy-mm>.jsonl), "
        "rewrite season/ and then index.json (docs/indicators.md)",
    )
    indicators_build.add_argument(
        "--sources",
        default="gfs,ecmwf,aifs,ifshres",
        help="comma-separated sources to read (default: gfs,ecmwf,aifs,ifshres)",
    )
    indicators_build.add_argument(
        "--round",
        default="now",
        help="now (the run each live pointer names) or a run, YYYYMMDDHH, read from <source>.<run>/manifest.json",
    )
    indicators_build.add_argument(
        "--output-dir",
        type=Path,
        default=Path("web/public/data/indicators"),
        help="the product root, holding the live index.json, the month files and season/ as the bucket has them",
    )
    indicators_build.add_argument(
        "--base-url",
        default="https://dataset.ringsaturn.me/xue/",
        help="the data root the pointers, manifests and stores are read from",
    )
    indicators_build.add_argument(
        "--weights-dir", type=Path, help="where the <grid>.zarr weights stores are (default: <output-dir>/weights)"
    )
    indicators_build.add_argument(
        "--force", action="store_true", help="recompute a run already in the index; it must reproduce its line"
    )
    indicators_build.add_argument("--dry-run", action="store_true", help="compute and report; write nothing")

    indicators_context = commands.add_parser(
        "indicators-context",
        help="fetch the CPC Oceanic Nino Index into the indicators' context/oni.json",
    )
    indicators_context.add_argument("--output-dir", type=Path, default=Path("web/public/data/indicators"))
    indicators_context.add_argument(
        "--input", type=Path, help="read the oni.ascii.txt table from this file instead of fetching it"
    )
    indicators_context.add_argument("--dry-run", action="store_true", help="fetch and report; write nothing")

    metrics_latency = commands.add_parser(
        "metrics-latency",
        help="read the forecast publish runs back from the GitHub Actions API and rewrite "
        "metrics/latency.json: when each run went live (docs/metrics.md)",
    )
    metrics_latency.add_argument(
        "--output-dir",
        type=Path,
        default=Path("web/public/data"),
        help="the data root, holding the previous metrics/latency.json as the bucket has it",
    )
    metrics_latency.add_argument(
        "--workflows-dir", type=Path, default=Path(".github/workflows"), help="where the publish-*.yml callers are"
    )
    metrics_latency.add_argument(
        "--repo", default="ringsaturn/xue", help="owner/name of the repository whose runs to read"
    )
    metrics_latency.add_argument(
        "--budget",
        type=int,
        default=600,
        help="API calls one build may make; the rest waits for the next (default 600)",
    )
    metrics_latency.add_argument("--window-days", type=int, default=30, help="days the summaries cover (default 30)")
    metrics_latency.add_argument("--dry-run", action="store_true", help="fetch and report; write nothing")

    wrf_series = commands.add_parser(
        "wrf-series",
        help="turn one domain of a Recast WOOF (WRF-ARW) run into the per-variable CF NetCDF series the "
        "woof source converts: wrfout files in, woof.<cycle>.<variable>.nc on a regular grid out",
    )
    wrf_series.add_argument("run_dir", type=Path, help="the run directory holding experiment.toml and run/wrfout/")
    wrf_series.add_argument("--domain", default="d04", help="the nest to convert, as its files name it (default d04)")
    wrf_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    wrf_series.add_argument(
        "--step", type=float, default=0.005, help="cell size of the regular grid in degrees (default 0.005)"
    )
    wrf_series.add_argument("--force", action="store_true", help="replace series files already in --out")

    efas_series = commands.add_parser(
        "efas-series",
        help="turn one EFAS v5 dis06 GRIB (a HRES forecast cycle or a stretch of the water balance) into the "
        "per-variable CF NetCDF series the efas / efaswb sources convert: <model>.<run>.<variable>.nc for "
        "dis06, its return-period class disrp and the upstream area",
    )
    efas_series.add_argument("grib", type=Path, help="the EFAS GRIB2 file, every message dis06 on the EFAS grid")
    efas_series.add_argument(
        "--model",
        choices=("efas", "efaswb"),
        default="efas",
        help="efas, a HRES forecast cycle (default); efaswb, the water balance",
    )
    efas_series.add_argument(
        "--thresholds",
        type=Path,
        required=True,
        help="directory holding the four EFAS v5.1 return levels, flood_threshold_efas_v5.1_rl_{1.5,2.0,5.0,20.0}.nc",
    )
    efas_series.add_argument(
        "--upstream", type=Path, required=True, help="the EFAS v5 upstream area map (ec_upArea, m²)"
    )
    efas_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    efas_series.add_argument(
        "--start",
        help="the run as ISO 8601 UTC: required for the water balance, which has no cycle (its frames are the "
        "six-hour means ending 6 ... --hours hours later); optional for a forecast, whose cycle it must repeat",
    )
    efas_series.add_argument("--hours", type=int, help="the last forecast hour written (default: the whole 120 h axis)")
    efas_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (default: the whole EFAS grid)",
    )
    efas_series.add_argument("--force", action="store_true", help="replace series files already in --out")

    era5_series = commands.add_parser(
        "era5-series",
        help="turn an ERA5 hourly single-levels window from the Copernicus Climate Data Store into the "
        "per-variable CF NetCDF series the era5 source converts: era5.<start>.<variable>.nc for the 2 m "
        "temperature and dew point, the 10 m wind and the hourly gust maximum",
    )
    era5_series.add_argument(
        "--input",
        type=Path,
        help="a Data Store download (the NetCDF file, or the zip it sends for a request that mixes step types); "
        "without it the window is requested with cdsapi (the key from CDSAPI_KEY or ~/.cdsapirc) and saved "
        "beside the series as era5.<start>.cds.zip",
    )
    era5_series.add_argument("--start", required=True, help="the window's first hour as ISO 8601 UTC; it names the run")
    era5_series.add_argument(
        "--hours", type=int, help="the window's last hour after --start (default: the whole 1440 h axis)"
    )
    era5_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (required to request a window)",
    )
    era5_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    era5_series.add_argument("--force", action="store_true", help="replace series files already in --out")

    cams_series = commands.add_parser(
        "cams-series",
        help="turn a window of CAMS global aerosol analyses from the Copernicus Atmosphere Data Store into the "
        "per-variable CF NetCDF series the cams source converts: cams.<start>.<variable>.nc for the total and "
        "organic matter aerosol optical depth at 550 nm and the surface PM2.5, every 3 hours",
    )
    cams_series.add_argument(
        "--input",
        type=Path,
        help="a Data Store download (the zip of NetCDF it sends); without it the window is requested with cdsapi "
        "(the key from CDSAPI_KEY or ~/.cdsapirc) and saved beside the series as cams.<start>.ads.zip",
    )
    cams_series.add_argument(
        "--start", required=True, help="the window's first hour as ISO 8601 UTC, a multiple of 3 h; it names the run"
    )
    cams_series.add_argument(
        "--hours", type=int, help="the window's last hour after --start (default: the whole 1440 h axis)"
    )
    cams_series.add_argument(
        "--bbox",
        help="west,south,east,north: write only the cells whose centres lie inside (required to request a window)",
    )
    cams_series.add_argument("--out", type=Path, required=True, help="directory the series files are written into")
    cams_series.add_argument("--force", action="store_true", help="replace series files already in --out")

    river_case = commands.add_parser(
        "river-case",
        help="write one showcase case's river/ directory (docs/river.md: gauges, reaches, flood extents) "
        "from a river case definition; the same as python -m xuebuild.river build",
    )
    river_case.add_argument("definition", type=Path, help="showcase/river-cases/<id>.json")
    river_case.add_argument("--work", type=Path, help="the work directory, in place of the definition's")
    river_case.add_argument("--output", type=Path, help="the river/ directory to write, in place of the definition's")

    return root


def _run_hours(arguments: argparse.Namespace) -> int:
    """``--hours`` as given, else the whole axis the model publishes."""
    if arguments.hours is not None:
        return arguments.hours
    return source_spec(arguments.model).horizon_hours


def main(argv: list[str] | None = None) -> int:
    arguments = parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if arguments.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )
    try:
        if arguments.command in ("fetch", "build-bin", "assemble-run"):
            arguments.hours = _run_hours(arguments)
        if arguments.command == "fetch":
            run = resolve_run(arguments.run, hours=arguments.hours, model=arguments.model, raw_root=arguments.raw_dir)
            paths = fetch_run(run, arguments.hours, arguments.raw_dir, force=arguments.force, model=arguments.model)
            print("\n".join(str(path) for path in paths))
        elif arguments.command == "wrf-series":
            from .wrf import convert_run  # noqa: PLC0415 - the one command that reads NetCDF in-process

            for summary in convert_run(
                arguments.run_dir,
                arguments.domain,
                arguments.out,
                step=arguments.step,
                force=arguments.force,
                command=shlex.join(["xue", *(argv if argv is not None else sys.argv[1:])]),
            ):
                print(summary.line())
        elif arguments.command == "efas-series":
            from .efas import convert as convert_efas  # noqa: PLC0415 - reads GRIB and NetCDF in-process

            start = None
            if arguments.start:
                try:
                    start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
                except ValueError as exc:
                    raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
                start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
            for summary in convert_efas(
                arguments.grib,
                arguments.thresholds,
                arguments.upstream,
                arguments.out,
                model=arguments.model,
                start=start,
                hours=arguments.hours,
                bbox=parse_bbox(arguments.bbox) if arguments.bbox else None,
                force=arguments.force,
                command=shlex.join(["xue", *(argv if argv is not None else sys.argv[1:])]),
            ):
                print(summary.line())
        elif arguments.command == "era5-series":
            from .era5 import convert as convert_era5  # noqa: PLC0415 - the era5 group
            from .era5 import request as request_era5

            try:
                start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
            except ValueError as exc:
                raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
            start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
            bbox = parse_bbox(arguments.bbox) if arguments.bbox else None
            download = arguments.input
            if download is None:
                if bbox is None:
                    raise XueError("requesting an ERA5 window needs --bbox (or name a download with --input)")
                hours = arguments.hours if arguments.hours is not None else source_spec("era5").horizon_hours
                download = request_era5(start, hours, bbox, arguments.out / f"era5.{start:%Y%m%d%H}.cds.zip")
            for summary in convert_era5(
                download,
                arguments.out,
                start=start,
                hours=arguments.hours,
                bbox=bbox,
                force=arguments.force,
                command=shlex.join(["xue", *(argv if argv is not None else sys.argv[1:])]),
            ):
                print(summary.line())
        elif arguments.command == "cams-series":
            from .cams import convert as convert_cams  # noqa: PLC0415 - the era5 group
            from .cams import request as request_cams

            try:
                start = datetime.fromisoformat(arguments.start.replace("Z", "+00:00"))
            except ValueError as exc:
                raise XueError(f"--start {arguments.start!r} is not an ISO 8601 time") from exc
            start = (start if start.tzinfo else start.replace(tzinfo=UTC)).astimezone(UTC)
            bbox = parse_bbox(arguments.bbox) if arguments.bbox else None
            download = arguments.input
            if download is None:
                if bbox is None:
                    raise XueError("requesting a CAMS window needs --bbox (or name a download with --input)")
                hours = arguments.hours if arguments.hours is not None else source_spec("cams").horizon_hours
                download = request_cams(start, hours, bbox, arguments.out / f"cams.{start:%Y%m%d%H}.ads.zip")
            for summary in convert_cams(
                download,
                arguments.out,
                start=start,
                hours=arguments.hours,
                bbox=bbox,
                force=arguments.force,
                command=shlex.join(["xue", *(argv if argv is not None else sys.argv[1:])]),
            ):
                print(summary.line())
        elif arguments.command == "river-case":
            from .river.build import build as build_river  # noqa: PLC0415
            from .river.build import load_definition as load_river_definition

            index = build_river(
                load_river_definition(arguments.definition, work=arguments.work, output=arguments.output)
            )
            print(json.dumps({key: index[key] for key in index if key != "gauges"}, indent=2, ensure_ascii=False))
        elif arguments.command == "build-local":
            source = source_spec(arguments.model)
            report = build_local_run(
                arguments.model,
                arguments.run,
                _run_hours(arguments),
                bbox=parse_bbox(arguments.bbox) if arguments.bbox else None,
                bundle_ids=tuple(dict.fromkeys(arguments.bundles)) if arguments.bundles else None,
                output_dir=arguments.output_dir / f"{source.id}.{arguments.run}",
                raw_root=arguments.raw_dir / LOCAL_DIRECTORY,
                work_root=arguments.work_dir,
                profile=arguments.profile,
                force=arguments.force,
                force_download=arguments.force_download,
                series=arguments.series,
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "showcase":
            if arguments.showcase_command == "catalog":
                print(write_catalog(arguments.output_dir))
            elif arguments.showcase_command == "refresh":
                specs = load_cases(arguments.cases_dir, tuple(arguments.cases))
                if not arguments.cases:
                    # Every definition that has a build on disk; the rest are
                    # simply not published yet.
                    specs = [
                        spec
                        for spec in specs
                        if (arguments.output_dir / spec.output_subdirectory / CASE_SIDECAR).is_file()
                    ]
                entries = [refresh_sidecar(spec, arguments.output_dir) for spec in specs]
                write_catalog(arguments.output_dir)
                print(json.dumps(entries, indent=2, ensure_ascii=False))
            elif arguments.showcase_command == "check":
                for spec in load_cases(arguments.cases_dir, tuple(arguments.cases)):
                    origin = spec.run or str(spec.dataset_path)
                    print(f"{spec.id}: {spec.model} {origin} f000-f{spec.hours:03d} {list(spec.variables)}")
            else:
                entries = [
                    build_case(
                        spec,
                        output_root=arguments.output_dir,
                        raw_root=arguments.raw_dir,
                        work_root=arguments.work_dir,
                        force=arguments.force,
                        force_download=arguments.force_download,
                        container=arguments.container,
                    )
                    for spec in load_cases(arguments.cases_dir, tuple(arguments.cases))
                ]
                if not arguments.skip_catalog:
                    write_catalog(arguments.output_dir)
                print(json.dumps(entries, indent=2, ensure_ascii=False))
        elif arguments.command == "build-bin":
            source = source_spec(arguments.model)
            bundle_ids = tuple(dict.fromkeys(arguments.bundles)) if arguments.bundles else None
            if bundle_ids is not None:
                unknown = [bundle_id for bundle_id in bundle_ids if bundle_id not in published_bundle_ids(source)]
                if unknown:
                    raise ConversionError(
                        f"{source.manifest_model} publishes {list(published_bundle_ids(source))}, not {unknown}"
                    )
            if arguments.round is not None and bundle_ids is not None:
                raise ConversionError("--round builds a whole run; it cannot be combined with --bundles")
            if arguments.segments and (arguments.round is None or not source.observation):
                raise ConversionError(
                    "--segments cuts a rolling window's round; it needs --round on an observation source"
                )
            run = resolve_run(arguments.run, hours=arguments.hours, model=arguments.model, raw_root=arguments.raw_dir)
            run_directory = f"{source.id}.{run.id}"
            output_directory = arguments.output_dir / run_directory
            if arguments.round is not None:
                output_directory = output_directory / arguments.round
            if bundle_ids is None:
                raw_root = arguments.raw_dir
                input_ids = None
                # The manifest is immutable and lives inside the run
                # directory; the tiny mutable per-model latest pointer at the
                # data root is what takes a new run live.
                manifest_path = output_directory / "manifest.json"
                # A rolling window's pointer names the round's manifest
                # inside the run directory; the pointer itself stays at the
                # root like every other model's.
                latest_path: Path | None = (
                    arguments.output_dir / source.latest_filename if source.latest_filename else None
                )
            else:
                # One group of a fanned-out publish: only these bundles'
                # inputs are fetched, into a raw directory of their own so the
                # narrowed GRIB files are never mistaken for a full fetch of
                # the run, and the manifest written is a part for
                # `assemble-run` to merge — no pointer until then.
                raw_root = arguments.raw_dir / "partial" / bundle_group_slug(bundle_ids)
                input_ids = tuple(
                    dict.fromkeys(
                        input_id for bundle_id in bundle_ids for input_id in bundle_input_ids(source, bundle_id)
                    )
                )
                manifest_path = partial_manifest_path(output_directory, bundle_ids)
                latest_path = None
            fetch_run(
                run,
                arguments.hours,
                raw_root,
                force=arguments.force_download,
                model=arguments.model,
                input_ids=input_ids,
            )
            window: dict[str, object] | None = None
            if source.observation:
                # What the window holds, beside its manifest: the rolling
                # publish reads the live round's copy to know whether the
                # bucket has a newer frame than the one it last built to.
                window = window_summary(raw_root / run_directory)
                window.update({"run": run.id, "round": arguments.round, "hours": arguments.hours})
                output_directory.mkdir(parents=True, exist_ok=True)
                (output_directory / WINDOW_FILENAME).write_text(json.dumps(window, indent=2) + "\n", encoding="utf-8")
            report = convert_bin(
                raw_root / run_directory,
                output_directory,
                profile=arguments.profile,
                work_root=arguments.work_dir,
                require_complete=True,
                expected_hours=arguments.hours,
                manifest_path=manifest_path,
                latest_path=latest_path,
                run_id=run.id if latest_path is not None else None,
                force=arguments.force,
                skip_variants=arguments.skip_variants,
                model=arguments.model,
                bundle_ids=bundle_ids,
                container=arguments.container,
                series=arguments.series,
                partial=bundle_ids is not None,
            )
            if arguments.segments:
                report["segments"] = cut_round_segments(
                    output_directory,
                    data_root=arguments.output_dir,
                    source_id=source.id,
                    latest_path=latest_path,
                    live_pointer=arguments.live_pointer,
                    live_manifest=arguments.live_manifest,
                )
            report["run"] = run.id
            if arguments.round is not None:
                report["round"] = arguments.round
            if window is not None:
                report["window"] = window
            if latest_path is not None:
                # A whole live run, by either encoder: the STAC face of the
                # manifest just written (docs/stac.md). A piece of a fanned-out
                # publish gets its Item from assemble-run instead.
                report["stac"] = write_run_documents(
                    arguments.output_dir,
                    source=source,
                    manifest_path=manifest_path,
                    run_item_copy=arguments.round is None,
                )
            print(json.dumps(report, indent=2))
        elif arguments.command == "assemble-run":
            # The parts were built from one concrete cycle; nothing here
            # touches the network to find one.
            if arguments.run == "latest":
                raise XueError("assemble-run needs the cycle the parts were built from: --run YYYYMMDDHH")
            run = parse_run(arguments.run, arguments.model)
            report = assemble_run(
                arguments.output_dir,
                model=arguments.model,
                run_id=run.id,
                expected_hours=arguments.hours,
                force=arguments.force,
                base_manifest=arguments.base_manifest,
                base_stores=arguments.base_stores,
                columns=arguments.columns,
            )
            report["stac"] = write_run_documents(
                arguments.output_dir, source=source_spec(arguments.model), manifest_path=Path(report["manifest"])
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "build-columns":
            if arguments.jobs is not None and arguments.jobs < 1:
                raise XueError("--jobs must be at least 1")
            run = parse_run(arguments.run, arguments.model)
            report = build_columns(
                arguments.output_dir, model=arguments.model, run_id=run.id, jobs=arguments.jobs, dry=arguments.dry
            )
            if "manifest" in report:
                report["stac"] = write_run_documents(
                    arguments.output_dir, source=source_spec(arguments.model), manifest_path=Path(report["manifest"])
                )
            print(json.dumps(report, indent=2))
        elif arguments.command == "column-inputs":
            for path in column_inputs(read_manifest(arguments.manifest)):
                print(path)
        elif arguments.command == "columns-missing":
            live = read_manifest(arguments.base_manifest, what="live manifest")
            print("true" if columns_missing(source_spec(arguments.model), live) else "false")
        elif arguments.command == "registry":
            from .registry import document_json, shell_module  # noqa: PLC0415

            text = document_json()
            if arguments.output is None:
                sys.stdout.write(text)
            else:
                arguments.output.write_text(text, encoding="utf-8")
            if arguments.shell is not None:
                arguments.shell.write_text(shell_module(), encoding="utf-8")
        elif arguments.command == "stac" and arguments.product is not None:
            if arguments.issue is None:
                raise XueError(f"stac --product {arguments.product} needs the issue it describes: --issue YYYYMMDDHH")
            # The hourly products file an issue under its year, month and day;
            # an issue built before that layout sits flat under the root.
            flat = arguments.output_dir / f"{arguments.product}.{arguments.issue}" / "index.json"
            candidates = [flat]
            if arguments.product in ("tc", "sounding"):
                issue = arguments.issue
                candidates.insert(
                    0,
                    arguments.output_dir
                    / arguments.product
                    / issue[:4]
                    / issue[4:6]
                    / issue[6:8]
                    / flat.parent.name
                    / "index.json",
                )
            index_path = next((path for path in candidates if path.is_file()), None)
            if index_path is None:
                raise XueError(f"no index at {candidates[0]}")
            print(
                json.dumps(
                    write_point_product_documents(
                        arguments.output_dir, product=arguments.product, index_path=index_path
                    ),
                    indent=2,
                )
            )
        elif arguments.command == "stac":
            if arguments.run is None:
                raise XueError("stac takes a run (--model/--run) or a point product issue (--product/--issue)")
            source = source_spec(arguments.model)
            run = parse_run(arguments.run, arguments.model)
            run_directory = arguments.output_dir / f"{source.id}.{run.id}"
            if arguments.round is not None:
                run_directory = run_directory / arguments.round
            manifest_path = run_directory / "manifest.json"
            if not manifest_path.is_file():
                raise XueError(f"no manifest at {manifest_path}")
            print(
                json.dumps(
                    write_run_documents(arguments.output_dir, source=source, manifest_path=manifest_path), indent=2
                )
            )
        elif arguments.command == "bundle-groups":
            source = source_spec(arguments.model)
            bundle_ids = None
            if arguments.base_manifest is not None:
                bundle_ids = missing_bundle_ids(source, read_manifest(arguments.base_manifest, what="live manifest"))
            print(json.dumps(bundle_group_matrix(source, arguments.max_jobs, bundle_ids)))
        elif arguments.command == "tc-build":
            if arguments.issue == "now":
                issue = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
            else:
                issue = parse_tc_issue(arguments.issue)
            sources = TC_SOURCE_IDS
            if arguments.sources:
                sources = tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip()))
                unknown = [item for item in sources if item not in TC_SOURCE_IDS]
                if unknown:
                    raise XueError(f"unknown tc sources {unknown}; choose from {', '.join(TC_SOURCE_IDS)}")
            if not arguments.offline:
                fetch_tc_sources(arguments.raw_dir, issue, sources, force=arguments.force_download)
            previous = load_previous_tc_index(arguments.previous_index, arguments.output_dir)
            report = build_tc_product(
                issue,
                arguments.raw_dir,
                arguments.output_dir,
                sources=sources,
                previous_index=previous,
                force=arguments.force,
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "tc-archive":
            archive = TcArchive.open(arguments.output_dir, None if arguments.offline else arguments.base_url)
            if arguments.rekey:
                last = arguments.last or datetime.now(UTC).strftime("%Y-%m")
                if not arguments.first or not TC_MONTH.match(arguments.first) or not TC_MONTH.match(last):
                    raise XueError("--rekey needs --from (and optionally --to) as YYYY-MM")
                months = sorted(m["month"] for m in archive.catalog["months"] if arguments.first <= m["month"] <= last)
                report = {
                    "rekey": tc_rekey(
                        archive, TcBestMatcher(archive), months, {"ecmwf", "ecmwfens"}, set(TC_ECMWF_OWN_NUMBERING)
                    )
                }
            elif arguments.backfill:
                sources = tuple(dict.fromkeys(item.strip() for item in arguments.backfill.split(",") if item.strip()))
                unknown = [item for item in sources if item not in TC_BACKFILL_SOURCES]
                if unknown:
                    raise XueError(f"unknown backfill sources {unknown}; choose from {', '.join(TC_BACKFILL_SOURCES)}")
                last = arguments.last or datetime.now(UTC).strftime("%Y-%m")
                if not arguments.first or not TC_MONTH.match(arguments.first) or not TC_MONTH.match(last):
                    raise XueError("--backfill needs --from (and optionally --to) as YYYY-MM")
                if arguments.first > last:
                    raise XueError("--from is after --to")
                report = {
                    "backfill": tc_backfill(archive, sources, arguments.first, last, ibtracs_csv=arguments.ibtracs_csv)
                }
            else:
                if arguments.offline:
                    raise XueError("harvesting reads the published issues; --offline is for --backfill only")
                report = {
                    "harvest": tc_harvest_issues(
                        archive,
                        arguments.base_url,
                        datetime.now(UTC),
                        lookback=arguments.lookback,
                        genesis=arguments.genesis,
                    )
                }
                if not arguments.no_ibtracs:
                    report["ibtracs"] = tc_harvest_ibtracs(archive)
            catalog = archive.write()
            if not arguments.no_score:
                rescore = [int(item) for item in arguments.rescore.split(",")] if arguments.rescore else None
                report["score"] = tc_score_stale(archive, seasons=rescore)
                catalog = archive.catalog
            report["written"] = archive.written
            report["months"] = len(catalog["months"])
            report["seasons"] = len(catalog["seasons"])
            print(json.dumps(report, indent=2))
        elif arguments.command == "tc-images":
            seasons = tc_images.published_seasons(arguments.base_url)
            live = tc_images.live_index(arguments.base_url)
            todo, _ = tc_images.plan(live, tc_images.subjects(seasons), arguments.force)
            # The map and matplotlib are loaded only when something is drawn.
            draw = (
                tc_images.painter_draw(tc_images.Painter(tc_images.Land.load(arguments.cache_dir)))
                if todo
                else (lambda subject, kind: b"")
            )
            report = tc_images.run(seasons, live, arguments.output_dir, draw, force=arguments.force)
            print(json.dumps(report, indent=2))
        elif arguments.command == "airport-images":
            airports = airport_images.load_list(arguments.airports)
            live = airport_images.live_index(arguments.base_url)
            todo, _ = airport_images.plan(live, airport_images.subjects(airports), arguments.force)
            # The map and matplotlib are loaded only when something is drawn.
            draw = (
                airport_images.painter_draw(airport_images.AirportPainter(tc_images.Land.load(arguments.cache_dir)))
                if todo
                else (lambda subject: b"")
            )
            report = airport_images.run(airports, live, arguments.output_dir, draw, force=arguments.force)
            print(json.dumps(report, indent=2))
        elif arguments.command == "airport-build":
            if arguments.round == "now":
                moment = floor_airport_round(datetime.now(UTC))
            else:
                moment = parse_airport_round(arguments.round)
            if not arguments.offline:
                fetch_airport_round(arguments.raw_dir, moment, force=arguments.force_download)
            previous = load_previous_airport_index(arguments.previous_index, arguments.output_dir)
            report = build_airport_product(
                moment,
                arguments.raw_dir,
                arguments.output_dir,
                previous_index=previous,
                force=arguments.force,
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "nexrad-build":
            moment = (
                floor_nexrad_round(datetime.now(UTC))
                if arguments.round == "now"
                else parse_nexrad_round(arguments.round)
            )
            stations = load_nexrad_stations(arguments.raw_dir, fetch=not arguments.offline)
            sites = (
                sorted(stations)
                if arguments.sites.strip().lower() == "all"
                else [site.strip().upper() for site in arguments.sites.split(",") if site.strip()]
            )
            unknown = [site for site in sites if site not in stations]
            if unknown:
                raise XueError(f"unknown nexrad sites {unknown}")
            built = catch_up_nexrad(
                moment,
                raw_root=arguments.raw_dir,
                output_root=arguments.output_dir,
                stations=stations,
                sites=sites,
                previous=load_previous_nexrad_window(arguments.output_dir),
                fetch=not arguments.offline,
            )
            if not built:
                raise XueError(f"nexrad round {moment:%Y%m%d%H%M} is not newer than the live window")
            report = built[-1]
            moment = datetime.strptime(report["round"], "%Y%m%d%H%M").replace(tzinfo=UTC)
            ok = any(source["ok"] for source in report["sources"])
            pointer = write_nexrad_pointer(arguments.output_dir, moment, report["windowBytes"]) if ok else None
            stac_paths = write_point_product_documents(
                arguments.output_dir,
                product="nexrad",
                index_path=arguments.output_dir / nexrad_round_directory(moment) / NEXRAD_WINDOW_FILENAME,
                live=pointer is not None,
            )
            print(
                json.dumps(
                    {
                        "round": report["round"],
                        "built": [entry["round"] for entry in built],
                        "stores": report["stores"],
                        "rounds": len(report["window"]["rounds"]),
                        "sites": len(report["window"]["sites"]),
                        "sources": report["sources"],
                        "pointer": None if pointer is None else str(pointer),
                        "stac": stac_paths,
                    },
                    indent=2,
                )
            )
        elif arguments.command == "nexrad-case":
            case = json.loads(arguments.case.read_text(encoding="utf-8"))
            report = build_nexrad_case(
                start=datetime.fromisoformat(case["start"]),
                end=datetime.fromisoformat(case["end"]),
                sites=list(case["sites"]),
                raw_root=arguments.raw_dir,
                output_root=arguments.output_dir / case["id"] / "radar",
                fetch=not arguments.offline,
            )
            print(
                json.dumps(
                    {
                        "case": case["id"],
                        "rounds": len(report["window"]["rounds"]),
                        "stores": report["stores"],
                        "sources": report["sources"],
                    },
                    indent=2,
                )
            )
        elif arguments.command == "nexrad-sites":
            day = datetime.now(UTC) - timedelta(days=1)
            table = nexrad_shell_sites(load_nexrad_stations(arguments.raw_dir), nexrad_published_sites("n0b", day))
            rows = ",\n".join(f"  {json.dumps(row)}" for row in table)
            arguments.output.write_text(f"[\n{rows}\n]\n", encoding="utf-8")
            print(json.dumps({"sites": len(table), "output": str(arguments.output)}))
        elif arguments.command == "synop-build":
            moment = (
                floor_synop_round(datetime.now(UTC)) if arguments.round == "now" else parse_synop_round(arguments.round)
            )
            networks = None
            if arguments.networks:
                known = tuple(network.id for network in SYNOP_NETWORKS)
                networks = tuple(dict.fromkeys(item.strip() for item in arguments.networks.split(",") if item.strip()))
                unknown = [item for item in networks if item not in known]
                if unknown:
                    raise XueError(f"unknown synop networks {unknown}; choose from {', '.join(known)}")
            previous = load_previous_synop_index(arguments.previous_index, arguments.output_dir)
            if not arguments.offline:
                fetch_synop_round(
                    arguments.raw_dir,
                    moment,
                    previous_index=previous,
                    networks=networks,
                    force=arguments.force_download,
                )
            report = build_synop_product(
                moment,
                arguments.raw_dir,
                arguments.output_dir,
                previous_index=previous,
                force=arguments.force,
            )
            print(json.dumps(report, indent=2, ensure_ascii=False))
        elif arguments.command == aq_cli.COMMAND:
            aq_cli.run(arguments)
        elif arguments.command == "alerts-build":
            moment = (
                floor_alerts_round(datetime.now(UTC))
                if arguments.round == "now"
                else parse_alerts_round(arguments.round)
            )
            alerts_networks = None
            if arguments.networks:
                known = tuple(network.id for network in ALERTS_NETWORKS)
                alerts_networks = tuple(
                    dict.fromkeys(item.strip() for item in arguments.networks.split(",") if item.strip())
                )
                unknown = [item for item in alerts_networks if item not in known]
                if unknown:
                    raise XueError(f"unknown alerts networks {unknown}; choose from {', '.join(known)}")
            previous = load_previous_alerts_index(arguments.previous_index, arguments.output_dir)
            if not arguments.offline:
                fetch_alerts_round(
                    arguments.raw_dir, moment, previous_index=previous, networks=alerts_networks, force=arguments.force
                )
            report = build_alerts_product(
                moment,
                arguments.raw_dir,
                arguments.output_dir,
                previous_index=previous,
                force=arguments.force,
                areas_base_url=None if arguments.offline else arguments.areas_base_url,
            )
            print(json.dumps(report, indent=2, ensure_ascii=False))
        elif arguments.command == "alerts-archive":
            report = archive_alerts_round(
                arguments.output_dir,
                arguments.archive_dir,
                parse_alerts_round(arguments.round),
                base_url=None if arguments.offline else arguments.base_url,
                compact=arguments.compact,
            )
            print(json.dumps(report, indent=2, ensure_ascii=False))
        elif arguments.command == "alerts-areas":
            report = build_alerts_area_set(arguments.area_set, arguments.source, arguments.version, arguments.output)
            print(json.dumps(report, indent=2, ensure_ascii=False))
        elif arguments.command == "fire-build":
            moment = (
                floor_fire_round(datetime.now(UTC)) if arguments.round == "now" else parse_fire_round(arguments.round)
            )
            fire_sources = None
            if arguments.sources:
                known = tuple(source.id for source in FIRE_SOURCES)
                fire_sources = tuple(
                    dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip())
                )
                unknown = [item for item in fire_sources if item not in known]
                if unknown:
                    raise XueError(f"unknown fire sources {unknown}; choose from {', '.join(known)}")
            previous = load_previous_fire_index(arguments.previous_index, arguments.output_dir)
            if not arguments.offline:
                fetch_fire_round(arguments.raw_dir, moment, sources=fire_sources, force=arguments.force_download)
            report = build_fire_product(
                moment,
                arguments.raw_dir,
                arguments.output_dir,
                previous_index=previous,
                force=arguments.force,
                window_hours=arguments.window_hours,
            )
            print(json.dumps(report, indent=2, ensure_ascii=False))
        elif arguments.command == "sounding-build":
            if arguments.issue == "now":
                issue = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
            else:
                issue = parse_sounding_issue(arguments.issue)
            sources = SOUNDING_SOURCE_IDS
            if arguments.sources:
                sources = tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip()))
                unknown = [item for item in sources if not is_sounding_source(item)]
                if unknown:
                    raise XueError(
                        f"unknown sounding sources {unknown}; choose from {', '.join(SOUNDING_SOURCE_IDS)} "
                        "or wis2:<centre>"
                    )
            previous = load_previous_sounding_index(arguments.previous_index, arguments.output_dir)
            if not arguments.offline:
                fetch_sounding_sources(
                    arguments.raw_dir,
                    issue,
                    sources,
                    watermarks=None if arguments.force_download else sounding_watermarks(previous),
                    force=arguments.force_download,
                )
            report = build_sounding_product(
                issue,
                arguments.raw_dir,
                arguments.output_dir,
                sources=sources,
                previous_index=previous,
                force=arguments.force,
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "indicators-build":
            from .indicators.build import build as build_indicators  # noqa: PLC0415
            from .indicators.build import parse_round as parse_indicators_round  # noqa: PLC0415

            report = build_indicators(
                arguments.output_dir,
                sources=tuple(dict.fromkeys(item.strip() for item in arguments.sources.split(",") if item.strip())),
                round_run=parse_indicators_round(arguments.round),
                base_url=arguments.base_url,
                weights_dir=arguments.weights_dir,
                force=arguments.force,
                dry_run=arguments.dry_run,
            )
            print(json.dumps(report, indent=2, ensure_ascii=False))
            # A build that could not read a single source has nothing to
            # publish; a green job over a hollow index would hide an outage.
            if report["sources"] and all(source["status"] == "failed" for source in report["sources"]):
                raise XueError("indicators-build: every source failed; see the report")
        elif arguments.command == "metrics-latency":
            from .metrics import run_metrics_latency  # noqa: PLC0415

            report = run_metrics_latency(
                output_dir=arguments.output_dir,
                workflows_dir=arguments.workflows_dir,
                repo=arguments.repo,
                budget=arguments.budget,
                window_days=arguments.window_days,
                dry_run=arguments.dry_run,
            )
            print(json.dumps(report, indent=2))
        elif arguments.command == "indicators-context":
            from .indicators.context import update_context  # noqa: PLC0415

            text = arguments.input.read_text(encoding="ascii") if arguments.input else None
            report = update_context(arguments.output_dir, datetime.now(UTC), text=text, dry_run=arguments.dry_run)
            print(json.dumps(report, indent=2))
        return 0
    except XueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
