"""``xue river-case``: one showcase case's river/ directory (docs/river.md),
the same build as ``python -m xuebuild.river build``."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .build import build as build_river
from .build import load_definition as load_river_definition


def add_arguments(command: str, river_case: argparse.ArgumentParser) -> None:
    river_case.add_argument("definition", type=Path, help="showcase/river-cases/<id>.json")
    river_case.add_argument("--work", type=Path, help="the work directory, in place of the definition's")
    river_case.add_argument("--output", type=Path, help="the river/ directory to write, in place of the definition's")


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    index = build_river(load_river_definition(arguments.definition, work=arguments.work, output=arguments.output))
    print(json.dumps({key: index[key] for key in index if key != "gauges"}, indent=2, ensure_ascii=False))
