"""``xue registry``: the registry document (docs/registry.md) and the
shell's trimmed copy of it."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from ..registry import document_json, shell_module


def add_arguments(command: str, registry_parser: argparse.ArgumentParser) -> None:
    registry_parser.add_argument("--output", type=Path, help="write the document here instead of standard output")
    registry_parser.add_argument(
        "--shell",
        type=Path,
        help="also write the shell's trimmed copy here (web/src/data/registry.ts, docs/registry.md)",
    )


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    text = document_json()
    if arguments.output is None:
        sys.stdout.write(text)
    else:
        arguments.output.write_text(text, encoding="utf-8")
    if arguments.shell is not None:
        arguments.shell.write_text(shell_module(), encoding="utf-8")
