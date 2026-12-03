"""``xue live-item``: the run a source's live Item names, beside its live
pointer (``xuebuild/liveitem.py``, mk/r2.mk)."""

from __future__ import annotations

import argparse

from ..liveitem import LiveDocumentError, compare, item_run, pointer_run, read_json


def add_arguments(command: str, parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--dir", required=True, help="the Item's catalog directory, the source id (gfs for gfs/item.json)"
    )
    parser.add_argument("--item", required=True, help="the live Item, - for standard input")
    parser.add_argument(
        "--pointer",
        help="the live pointer: print how the Item stands to it (agree, behind, ahead or none) before the Item's run",
    )
    parser.add_argument(
        "--require-agree",
        action="store_true",
        help="with --pointer, fail unless the Item names the pointer's run, manifest path and CRC32",
    )


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    item = item_run(read_json(arguments.item), directory=arguments.dir)
    if arguments.pointer is None:
        if arguments.require_agree:
            raise LiveDocumentError("--require-agree needs --pointer")
        if item is not None:
            print(item.line())
        return
    pointer = pointer_run(read_json(arguments.pointer), source=arguments.dir)
    relation = compare(pointer, item)
    if arguments.require_agree and relation != "agree":
        named = "no run" if item is None else item.line()
        raise LiveDocumentError(
            f"{arguments.dir}/item.json names {named}, the pointer {pointer.line()}: "
            "a pointer goes up only with the Item of the same run (xue stac --model/--run rewrites it)"
        )
    print(relation if item is None else f"{relation} {item.line()}")
