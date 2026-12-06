"""What a source's two mutable documents name: the live pointer
(``latest*.json``) and the live Item (``<source>/item.json``, docs/stac.md).

The shell opens a run from the Item first and from the pointer only where
the Item cannot be read, so either one can send viewers to a run's objects.
The delivery targets (mk/r2.mk) read both through this module: an upload
refuses a pointer whose Item names another run, a publish warns when R2's
two disagree (it rewrites both), and a prune keeps every run either one
names, and every run the source's Collection lists (``collection_runs``).

Standard library only: the prune job runs on a runner with nothing but a
checkout and the system ``python3``."""

from __future__ import annotations

import json
import posixpath
import re
from dataclasses import dataclass
from typing import Any

from .errors import XueError

# ``<source>.<run>/manifest.json``, or ``<source>.<run>/<HHMM>/manifest.json``
# for a round of a rolling window: what a pointer's ``manifestPath`` holds.
_MANIFEST_PATH = re.compile(
    r"^(?P<source>[a-z0-9][a-z0-9_-]*)\.(?P<run>[0-9]{10})(?:/(?P<round>[0-9]{4}))?/manifest\.json$"
)
_CRC32 = re.compile(r"^[0-9a-f]{8}$")


class LiveDocumentError(XueError):
    """A live pointer or live Item that does not say which run it names."""


@dataclass(frozen=True, order=True)
class LiveRun:
    """The run a live document names: ``run`` (``YYYYMMDDHH``), the
    manifest's path from the data root and its CRC32, the three fields a
    pointer carries. Orders by run, then by path (a later round of the same
    run sorts after an earlier one), then by CRC32."""

    run: str
    manifest_path: str
    manifest_crc32: str

    @property
    def directory(self) -> str:
        """The directory a prune keeps: ``<source>.<run>``, with ``/<HHMM>``
        for a round."""
        return posixpath.dirname(self.manifest_path)

    def line(self) -> str:
        """``run manifestPath crc32``, the line the Makefile compares."""
        return f"{self.run} {self.manifest_path} {self.manifest_crc32}"


def _checked(run: object, manifest_path: object, crc32: object, *, what: str, source: str | None) -> LiveRun:
    if not isinstance(manifest_path, str) or (match := _MANIFEST_PATH.match(manifest_path)) is None:
        raise LiveDocumentError(f"{what} names {manifest_path!r}, not <source>.<run>[/<HHMM>]/manifest.json")
    if source is not None and match["source"] != source:
        raise LiveDocumentError(f"{what} names {manifest_path}, a run of another source than {source}")
    if not isinstance(crc32, str) or _CRC32.match(crc32) is None:
        raise LiveDocumentError(f"{what} carries manifest CRC32 {crc32!r}, not eight lowercase hex digits")
    if run is not None and run != match["run"]:
        raise LiveDocumentError(f"{what} names run {run!r} but its manifest {manifest_path} is run {match['run']}")
    return LiveRun(match["run"], manifest_path, crc32)


def pointer_run(pointer: Any, *, source: str | None = None) -> LiveRun:
    """The run a live pointer names."""
    if not isinstance(pointer, dict):
        raise LiveDocumentError("the live pointer is not a JSON object")
    return _checked(
        pointer.get("run"),
        pointer.get("manifestPath"),
        pointer.get("manifestCrc32"),
        what="the live pointer",
        source=source,
    )


def item_run(item: Any, *, directory: str) -> LiveRun | None:
    """The run the live Item at ``<directory>/item.json`` names, through its
    ``manifest`` asset (resolved against ``directory``, its ``?v=`` the
    asset's ``xue:crc32``), or None when the Item has no manifest asset,
    which no reader opens a run from.

    ``xue:run`` is checked where the Item carries it and not required: a
    source whose live feed stopped before the field existed keeps an Item
    without it, and that Item still names its manifest, so a prune must
    still keep the run."""
    if not isinstance(item, dict) or item.get("type") != "Feature" or not isinstance(item.get("assets"), dict):
        raise LiveDocumentError(f"{directory}/item.json is not a STAC Item")
    manifests = [
        asset for asset in item["assets"].values() if isinstance(asset, dict) and asset.get("xue:kind") == "manifest"
    ]
    if not manifests:
        return None
    if len(manifests) > 1:
        raise LiveDocumentError(f"{directory}/item.json has {len(manifests)} manifest assets")
    asset = manifests[0]
    href = asset.get("href")
    if not isinstance(href, str) or href.startswith(("http:", "https:", "/")):
        raise LiveDocumentError(f"{directory}/item.json's manifest asset has href {href!r}, not a relative path")
    path, _, query = href.partition("?")
    crc32 = asset.get("xue:crc32")
    # The same refusal a viewer makes of an Item (docs/stac.md, "Rebuilding
    # the manifest from the Item").
    if query != f"v={crc32}":
        raise LiveDocumentError(f"{directory}/item.json's manifest href {href} does not carry its xue:crc32 {crc32!r}")
    resolved = posixpath.normpath(posixpath.join(directory, path))
    properties = item.get("properties") if isinstance(item.get("properties"), dict) else {}
    return _checked(properties.get("xue:run"), resolved, crc32, what=f"{directory}/item.json", source=directory)


def compare(pointer: LiveRun, item: LiveRun | None) -> str:
    """How the live Item stands to the pointer: ``agree``; ``none`` (the
    Item names no run); ``behind`` (an earlier run or round, or the same
    manifest path under another CRC32: a flip that wrote the pointer and
    stopped before the Item, which the next publish of the source repairs);
    ``ahead`` (a later run or round: the pointer was moved back without its
    Item, and viewers on the Item still read the later run). Rounds of one
    run compare by name, which a run straddling midnight would order wrong;
    only the prune reads both of a rolling window's documents, and it keeps
    whatever either names without asking which is later."""
    if item is None:
        return "none"
    if item == pointer:
        return "agree"
    if (item.run, item.manifest_path) <= (pointer.run, pointer.manifest_path):
        return "behind"
    return "ahead"


def read_json(path: str) -> Any:
    """A JSON document from ``path``, ``-`` for standard input."""
    import sys

    try:
        if path == "-":
            return json.load(sys.stdin)
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError) as exc:
        raise LiveDocumentError(f"cannot read {path}: {exc}") from exc


RUNS_FIELD = "xue:runs"
# A run directory as a Collection lists it: ``<source>.<YYYYMMDDHH>``. The
# list becomes hrefs and a prune's keep-set, so nothing else passes.
_RUN_DIRECTORY = re.compile(r"[a-z0-9]+\.[0-9]{10}")


def own_item_href(directory: str) -> str:
    """A run's own Item beside its manifest, as its Collection links it."""
    return f"../{directory}/item.json"


def collection_runs(collection: dict[str, Any]) -> list[str]:
    """The run directories a source's Collection says are on the bucket,
    the live one first: its ``xue:runs``, or for a Collection written
    before the field only the live run, and that only when the run has an
    Item of its own (a rolling round has none, and nothing lists it)."""
    runs = collection.get(RUNS_FIELD)
    live = collection.get("xue:live")
    if runs is not None:
        if not (
            isinstance(runs, list)
            and runs
            and all(isinstance(run, str) and _RUN_DIRECTORY.fullmatch(run) for run in runs)
            and len(set(runs)) == len(runs)
        ):
            raise LiveDocumentError(f"{RUNS_FIELD} must be a non-empty list of distinct <source>.<YYYYMMDDHH>")
        if runs[0] != live:
            raise LiveDocumentError(f"{RUNS_FIELD} must start with the live run {live!r}, not {runs[0]!r}")
        return list(runs)
    links = collection.get("links", [])
    hrefs = {link.get("href") for link in links if isinstance(link, dict) and link.get("rel") == "alternate"}
    if isinstance(live, str) and own_item_href(live) in hrefs:
        return [live]
    return []
