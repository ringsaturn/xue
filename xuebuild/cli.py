"""The ``xue`` command line.

Each command's arguments and run live in a module beside the code it drives
(``xuebuild/tc/commands.py``, ``xuebuild/commands/run.py``, …), with two
functions: ``add_arguments(command, parser)`` and ``run(arguments, argv)``.
This module imports a command's module only when that command is chosen, so
a product whose imports fail takes down its own commands and no others; the
table below holds each command's one-line help so ``xue --help`` lists every
command without importing any of them."""

from __future__ import annotations

import argparse
import importlib
import logging
import sys
from types import ModuleType

from .errors import XueError

# (command, module, help), in the order ``xue --help`` lists them.
COMMANDS: tuple[tuple[str, str, str], ...] = (
    ("fetch", "xuebuild.commands.run", "download exact GRIB2 records from NOAA or ECMWF"),
    ("build-bin", "xuebuild.commands.run", "fetch a run and build per-variable Xue bundles and the manifest"),
    (
        "assemble-run",
        "xuebuild.commands.run",
        "merge the manifest.part.*.json of a run built with --bundles into its manifest.json, the shared "
        "stores' zarr.part.*.json into their group documents, and write the live pointer",
    ),
    (
        "build-columns",
        "xuebuild.commands.columns",
        "cut a built run's column store (docs/zarr-profile.md) from its map stores on disk, name it in the "
        "manifest and rewrite the live pointer and the STAC documents",
    ),
    (
        "column-inputs",
        "xuebuild.commands.columns",
        "print the run-relative objects build-columns reads, one per line (none on a source with no column store)",
    ),
    (
        "columns-missing",
        "xuebuild.commands.columns",
        "print true when the source ships a column store and this manifest names none, false otherwise",
    ),
    (
        "registry",
        "xuebuild.commands.registry",
        "print the registry document (docs/registry.md): the variables, bundles and sources this tree builds",
    ),
    (
        "stac",
        "xuebuild.commands.stac",
        "rewrite a published run's or point product issue's STAC documents (docs/stac.md) from the "
        "manifest or index on disk: its item.json, the source's or product's collection.json and live "
        "item.json, and the root catalog.json",
    ),
    (
        "live-item",
        "xuebuild.commands.liveitem",
        "print the run (run, manifest path, CRC32) a source's live STAC Item names and, with --pointer, how it "
        "stands to the live pointer (mk/r2.mk reads both before an upload, a check or a prune)",
    ),
    (
        "collection-runs",
        "xuebuild.commands.collectionruns",
        "print the run directories a source's Collection lists in xue:runs, or with --previous and --keep put "
        "the earlier runs the bucket's Collection lists into the local one (mk/r2.mk, docs/stac.md)",
    ),
    (
        "bundle-groups",
        "xuebuild.commands.run",
        "print the bundle groups a fanned-out publish builds, as a GitHub Actions matrix (JSON)",
    ),
    (
        "build-local",
        "xuebuild.commands.run",
        "rebuild one archived run into data/local/<model>.<run>/ (Zarr stores and manifest; nothing is uploaded)",
    ),
    (
        "showcase",
        "xuebuild.commands.showcase",
        "build the historical showcase cases (past runs cropped to one weather event)",
    ),
    (
        "tc-build",
        "xuebuild.tc.commands",
        "fetch the tropical cyclone track sources and write one tc.<issue>/ product directory and its pointer",
    ),
    (
        "tc-archive",
        "xuebuild.tc.commands",
        "fold the published hourly tc issues (or, with --backfill, the centres' own archives) into the "
        "monthly tc/archive/ tree and its catalog",
    ),
    (
        "tc-images",
        "xuebuild.tc.commands",
        "draw the archived storms and seasons whose best tracks changed into tc-images/ and its index "
        "(the static pages' pictures; needs the tcimages dependency group)",
    ),
    (
        "airport-images",
        "xuebuild.airport.commands",
        "draw the share cards of the airport pages whose airport or neighbours changed into airport-images/ "
        "and its index (needs the tcimages dependency group)",
    ),
    (
        "airport-build",
        "xuebuild.airport.commands",
        "fetch the airport METAR and TAF caches and write one airport/YYYY/MM/DD/airport.<round>/ index, its history.jsonl and the pointer",
    ),
    (
        "airport-climate-build",
        "xuebuild.airport.commands",
        "fetch whole years of METAR temperatures at the airports with a page and write one "
        "airport-climate/airport-climate.<years>/ index, its station store and the pointer",
    ),
    (
        "nexrad-build",
        "xuebuild.nexrad.commands",
        "fetch the WSR-88D sweeps newer than the live window and write one nexrad.<round>/ (a polar store per "
        "product and the window manifest), the pointer and the round's STAC item",
    ),
    (
        "nexrad-case",
        "xuebuild.nexrad.commands",
        "write a past interval's five-minute nexrad rounds into <output-dir>/<case id>/radar/ as one window store per product, the "
        "radar overlay of the showcase case of that id",
    ),
    (
        "nexrad-sites",
        "xuebuild.nexrad.commands",
        "write the shell's static radar site table: every NEXRAD station that published N0B yesterday (UTC)",
    ),
    (
        "synop-build",
        "xuebuild.synop.commands",
        "fetch the surface station networks and write one synop/YYYY/MM/DD/synop.<round>/ index, a <network>.jsonl per network "
        "and the pointer",
    ),
    (
        "aq-build",
        "xuebuild.aq.commands",
        "fetch the air-quality station networks and write one aq/YYYY/MM/DD/aq.<round>/ index, a <network>.jsonl and a "
        "<network>.stations.json per network, and the pointer (docs/aq.md)",
    ),
    (
        "alerts-build",
        "xuebuild.alerts.commands",
        "fetch the weather warning services and write one alerts/YYYY/MM/DD/alerts.<round>/ snapshot, a <network>.jsonl per network "
        "and the pointer (docs/alerts.md)",
    ),
    (
        "alerts-archive",
        "xuebuild.alerts.commands",
        "journal a published alerts round into the monthly archive and, at most once an hour, fold the journal "
        "into the month files (docs/alerts.md §12); prints the files to upload, in order",
    ),
    (
        "alerts-areas",
        "xuebuild.alerts.commands",
        "build a warning boundary set (one PMTiles file) from a downloaded upstream release with ogr2ogr and "
        "tippecanoe (docs/alerts.md §9); prints the length and CRC32 the network table pins",
    ),
    (
        "fire-build",
        "xuebuild.fire.commands",
        "fetch the NASA FIRMS active fire files and write one fire.<round>/ index, a <sensor>.jsonl per sensor "
        "and the pointer",
    ),
    (
        "sounding-build",
        "xuebuild.sounding.commands",
        "fetch the radiosonde bulletins and write one sounding.<issue>/ product directory and its pointer",
    ),
    (
        "indicators-build",
        "xuebuild.indicators.commands",
        "append each source's new run to the agriculture indicators (features/<source>/<yyyy-mm>.jsonl), "
        "rewrite season/ and then index.json (docs/indicators.md)",
    ),
    (
        "indicators-context",
        "xuebuild.indicators.commands",
        "fetch the CPC Oceanic Nino Index into the indicators' context/oni.json",
    ),
    (
        "metrics-latency",
        "xuebuild.commands.metrics",
        "read the forecast publish runs back from the GitHub Actions API and rewrite "
        "metrics/latency.json: when each run went live (docs/metrics.md)",
    ),
    (
        "wrf-series",
        "xuebuild.wrf.commands",
        "turn one domain of a Recast WOOF (WRF-ARW) run into the per-variable CF NetCDF series the "
        "woof source converts: wrfout files in, woof.<cycle>.<variable>.nc on a regular grid out",
    ),
    (
        "efas-series",
        "xuebuild.efas.commands",
        "turn one EFAS v5 dis06 GRIB (a HRES forecast cycle or a stretch of the water balance) into the "
        "per-variable CF NetCDF series the efas / efaswb sources convert: <model>.<run>.<variable>.nc for "
        "dis06, its return-period class disrp and the upstream area",
    ),
    (
        "era5-series",
        "xuebuild.era5.commands",
        "turn an ERA5 hourly single-levels window from the Copernicus Climate Data Store into the "
        "per-variable CF NetCDF series the era5 source converts: era5.<start>.<variable>.nc for the 2 m "
        "temperature and dew point, the 10 m wind and the hourly gust maximum",
    ),
    (
        "era5-annual",
        "xuebuild.era5.commands",
        "write the ERA5 annual mean 2 m temperature anomaly of a run of years as a showcase case (stores, "
        "manifest and catalog row, straight from the codes) from a Zarr array of monthly means, and its area "
        "means as the shell's record module",
    ),
    (
        "cams-series",
        "xuebuild.cams.commands",
        "turn a window of CAMS global aerosol analyses from the Copernicus Atmosphere Data Store into the "
        "per-variable CF NetCDF series the cams source converts: cams.<start>.<variable>.nc for the total and "
        "organic matter aerosol optical depth at 550 nm and the surface PM2.5, every 3 hours",
    ),
    (
        "river-case",
        "xuebuild.river.commands",
        "write one showcase case's river/ directory (docs/river.md: gauges, reaches, flood extents) "
        "from a river case definition; the same as python -m xuebuild.river build",
    ),
)

_MODULES = {command: module for command, module, _ in COMMANDS}


def command_module(command: str) -> ModuleType:
    return importlib.import_module(_MODULES[command])


def chosen_command(argv: list[str]) -> str | None:
    """The command ``argv`` names, read before parsing so that only its
    module is imported: the first token that is not an option, since the
    root's options (-h, -v) take no value."""
    for token in argv:
        if not token.startswith("-"):
            return token if token in _MODULES else None
    return None


def parser(command: str | None = None) -> argparse.ArgumentParser:
    """Every command listed with its help; ``command``'s arguments added
    from its module, the others' left out until one of them is chosen."""
    root = argparse.ArgumentParser(
        prog="xue", description="Pack weather forecasts into Xue bundles and build the viewer"
    )
    root.add_argument("-v", "--verbose", action="store_true", help="show detailed progress")
    commands = root.add_subparsers(dest="command", required=True)
    for name, _, help_text in COMMANDS:
        subparser = commands.add_parser(name, help=help_text)
        if name == command:
            command_module(name).add_arguments(name, subparser)
    return root


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    arguments = parser(chosen_command(argv)).parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if arguments.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )
    try:
        command_module(arguments.command).run(arguments, argv)
        return 0
    except XueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
