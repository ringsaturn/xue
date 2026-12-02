"""``xue metrics-latency``: when each forecast run went live
(docs/metrics.md)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from ..metrics import run_metrics_latency


def add_arguments(command: str, metrics_latency: argparse.ArgumentParser) -> None:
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


def run(arguments: argparse.Namespace, argv: list[str]) -> None:
    report = run_metrics_latency(
        output_dir=arguments.output_dir,
        workflows_dir=arguments.workflows_dir,
        repo=arguments.repo,
        budget=arguments.budget,
        window_days=arguments.window_days,
        dry_run=arguments.dry_run,
    )
    print(json.dumps(report, indent=2))
