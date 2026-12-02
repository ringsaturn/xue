"""``xue showcase build | catalog | refresh | check``: the historical
showcase cases, past runs cropped to one weather event."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from ..showcase import CASE_SIDECAR, build_case, load_cases, refresh_sidecar, write_catalog


def add_arguments(command: str, showcase_parser: argparse.ArgumentParser) -> None:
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


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    if arguments.showcase_command == "catalog":
        print(write_catalog(arguments.output_dir))
    elif arguments.showcase_command == "refresh":
        specs = load_cases(arguments.cases_dir, tuple(arguments.cases))
        if not arguments.cases:
            # Every definition that has a build on disk; the rest are
            # simply not published yet.
            specs = [
                spec for spec in specs if (arguments.output_dir / spec.output_subdirectory / CASE_SIDECAR).is_file()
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
