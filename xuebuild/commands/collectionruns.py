"""``xue collection-runs``: the runs a source's Collection lists in
``xue:runs`` (docs/stac.md), read by ``prune-r2`` and written into the local
Collection by ``upload-r2-pointer`` just before it goes up.

Reading needs the standard library only: the prune job runs on a bare
checkout with the system ``python3``. Writing (``--previous``) imports the
STAC writer, which the publish's own environment has."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from ..errors import XueError
from ..liveitem import collection_runs


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--collection", type=Path, required=True, help="the Collection to read (or to rewrite)")
    parser.add_argument(
        "--previous",
        type=Path,
        help="the Collection on the bucket now (an empty file when there is none): rewrite --collection in place "
        "with the runs it lists behind the live one",
    )
    parser.add_argument("--keep", type=int, help="with --previous, the runs the bucket keeps (KEEP)")


def _read(path: Path) -> dict | None:
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        return None
    try:
        document = json.loads(text)
    except json.JSONDecodeError as error:
        raise XueError(f"{path} is not JSON: {error}") from error
    if not isinstance(document, dict):
        raise XueError(f"{path} is not a JSON object")
    return document


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    collection = _read(arguments.collection)
    if arguments.previous is None:
        if arguments.keep is not None:
            raise XueError("--keep goes with --previous")
        for directory in collection_runs(collection) if collection is not None else []:
            print(directory)
        return
    if collection is None:
        raise XueError(f"{arguments.collection} is empty")
    if arguments.keep is None:
        raise XueError("--previous needs --keep")
    from ..stac import retain_runs

    retained = retain_runs(collection, _read(arguments.previous), keep=arguments.keep)
    arguments.collection.write_text(json.dumps(retained, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for directory in collection_runs(retained):
        print(directory)
