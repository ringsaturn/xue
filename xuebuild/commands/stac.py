"""``xue stac``: a published run's or point product issue's STAC documents
rewritten from what is on disk (docs/stac.md)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from ..errors import XueError
from ..fetch import parse_run
from ..sources import source_spec
from ..stac import POINT_PRODUCTS, write_point_product_documents, write_run_documents
from .arguments import model_argument, round_name


def add_arguments(command: str, stac_parser: argparse.ArgumentParser) -> None:
    stac_parser.add_argument("--run", help="the run whose manifest is on disk, YYYYMMDDHH")
    stac_parser.add_argument("--round", type=round_name, metavar="HHMM", help="the round of a rolling window")
    model_argument(stac_parser)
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


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    if arguments.product is not None:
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
                write_point_product_documents(arguments.output_dir, product=arguments.product, index_path=index_path),
                indent=2,
            )
        )
        return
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
    print(json.dumps(write_run_documents(arguments.output_dir, source=source, manifest_path=manifest_path), indent=2))
