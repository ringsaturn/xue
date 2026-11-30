"""``synop-build``: one round's fetched files and the previous round's
network files → one immutable round directory and the live pointer.

The product is a rolling 24 hours, and a network hands over only what is
new, so each round is a merge rather than a snapshot: the previous round's
``<network>.jsonl`` files are the history, this round's observations are
laid over them keyed by (station, time) with the new one winning — an
agency that revises a value is believed — and anything older than
:data:`~.schema.HISTORY_HOURS` before the round falls off the end. A
network that delivered nothing this round keeps its history; a station
with nothing left in the window leaves.

Each network gets two files, a ``<network>.jsonl`` with one line per
station and a ``<network>.stations.json`` with every station's newest
values and the byte span of its line, so the files stay the size of a
network rather than of the world and a map loads only the networks it
shows. The index lists the networks and the files' lengths and CRC32s.

The pointer is withheld only when no network's observation source
arrived, in which case the previous round stays live.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .. import pointproduct
from ..airport.fetch import SourceStatus
from ..errors import SynopProductError, XueError
from ..stac import write_point_product_documents
from .fetch import read_fetch_record
from .networks import NETWORKS, Network
from .schema import (
    ELEMENT_TABLE,
    ELEMENTS,
    HISTORY_HOURS,
    INDEX_FILENAME,
    POINTER_FILENAME,
    PRODUCT,
    SCHEMA_VERSION,
    build_pointer,
    columns,
    crc32_hex,
    encode_json,
    iso_z,
    network_filename,
    read_index,
    local_round_directory,
    round_directory,
    round_name,
    stations_filename,
    validate_index,
    validate_station_line,
    validate_stations_file,
    write_bytes_atomic,
)
from .station import QC_KEY, NetworkRead

LOG = logging.getLogger(__name__)

META_KEYS = ("name", "names", "lat", "lon", "elev", "wmo", "wigos", "rank")
OPTIONAL_META = frozenset({"wigos"})
"""Keys a line carries only where the network gives a value."""

CURRENT_SECONDS = 3600
"""How far back from a station's newest time the stations file looks for
each element's current value. Some elements arrive on a slower beat than
the station reports — AMeDAS sends Mt. Fuji's humidity and pressure only on
the hour — and a map that read the newest time alone would blank them for
fifty minutes in every hour."""

ACCUMULATED = frozenset({"pr", "pr1h", "sun"})
"""Elements that are totals over a period ending at their time: an older
one is a different period, not a late copy of this one, so these are only
ever read at the station's newest time."""

ACCUMULATED_LAG = {"pr1h": 1200}
"""Seconds before the station's newest time an accumulation may still be
read from, by element. ``pr1h`` is a rolling hour: a network can stamp it
on its own beat (the Observatory's rain gauges every quarter hour, its
other sensors every ten minutes), and an hour ending a few minutes earlier
still says how wet the last hour was, where null would say nothing."""


_published = pointproduct.published_source


def _read_previous_network(
    output_root: Path, previous_index: dict[str, Any], network_id: str, quality_codes: bool = False
) -> dict[str, dict[str, Any]]:
    """The previous round's stations of one network, by id: their
    metadata and their observations by epoch. Read from the ``.jsonl``
    alone, which schema v1 and v2 share, so the round after the switch
    merges onto a v1 round like any other. A file that cannot be read is
    not fatal — the network's window starts again."""
    entries: dict[str, dict[str, Any]] = {}
    described = next(
        (network for network in previous_index.get("networks", []) if network.get("id") == network_id), None
    )
    if described is None:
        return entries
    issued = datetime.fromisoformat(previous_index["issued"])
    path = local_round_directory(output_root, issued) / described["file"]["path"]
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        LOG.warning("synop: %s is not readable (%s); the %s window starts again", path, exc, network_id)
        return entries
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            station = json.loads(line)
            station_id = station["id"]
            times = station["time"]
            columns = station.get("obs", {})
            codes = station.get("qc") or {}
            observations = {
                epoch: {key: values[position] for key, values in columns.items()}
                for position, epoch in enumerate(times)
            }
            if quality_codes:
                # A column the line leaves out is the one the values imply.
                for position, epoch in enumerate(times):
                    qc = {
                        key: codes[key][position] if key in codes else (None if values[position] is None else 0)
                        for key, values in columns.items()
                    } | {key: values[position] for key, values in codes.items() if key not in columns}
                    qc = {key: code for key, code in qc.items() if code is not None}
                    if qc:
                        observations[epoch][QC_KEY] = qc
        except (json.JSONDecodeError, KeyError, TypeError, IndexError) as exc:
            LOG.warning("synop: %s line %d is not a station (%s); skipping it", path, number, exc)
            continue
        entries[station_id] = {"meta": {key: station.get(key) for key in META_KEYS}, "obs": observations}
    return entries


def _read_network(
    network: Network, raw_root: Path, record_statuses: dict[str, SourceStatus]
) -> tuple[NetworkRead, list[SourceStatus]]:
    statuses = {
        source: record_statuses.get(source) or SourceStatus(source, False, error="not fetched")
        for source in network.sources
    }
    try:
        result = network.read(raw_root, statuses)
    except (XueError, OSError, ValueError) as exc:
        LOG.warning("synop %s: read failed: %s", network.id, exc)
        first = network.sources[0]
        statuses[first] = SourceStatus(
            first, False, fetched=statuses[first].fetched, url=statuses[first].url, error=f"parse: {exc}"
        )
        result = NetworkRead({}, [], False)
    return result, [statuses[source] for source in network.sources]


def _current_values(observations: dict[int, dict[str, Any]], newest: int) -> list[Any]:
    """Each element's newest non-null value at most :data:`CURRENT_SECONDS`
    before ``newest`` (an accumulation: at ``newest`` only, or within its
    :data:`ACCUMULATED_LAG`), in :data:`ELEMENTS` order."""
    recent = sorted((epoch for epoch in observations if epoch >= newest - CURRENT_SECONDS), reverse=True)
    values: list[Any] = []
    for key in ELEMENTS:
        if key in ACCUMULATED:
            lag = ACCUMULATED_LAG.get(key, 0)
            epochs = tuple(epoch for epoch in recent if epoch >= newest - lag)
        else:
            epochs = recent
        values.append(
            next((observations[epoch][key] for epoch in epochs if observations[epoch].get(key) is not None), None)
        )
    return values


def _station_line(
    station_id: str, meta: dict[str, Any], observations: dict[int, dict[str, Any]], quality_codes: bool = False
) -> dict[str, Any]:
    times = sorted(observations)
    columns: dict[str, list[Any]] = {}
    codes: dict[str, list[Any]] = {}
    for key in ELEMENTS:
        values = [observations[epoch].get(key) for epoch in times]
        if any(value is not None for value in values):
            columns[key] = values
        if not quality_codes:
            continue
        qc = [(observations[epoch].get(QC_KEY) or {}).get(key) for epoch in times]
        # A column is written only where it says more than the values do:
        # without one, a value had code 0 and a null had no code.
        if any(code != (None if value is None else 0) for code, value in zip(qc, values)):
            codes[key] = qc
    head = {key: meta.get(key) for key in META_KEYS if key not in OPTIONAL_META or meta.get(key) is not None}
    line = {"id": station_id, **head, "time": times, "obs": columns}
    if codes:
        line["qc"] = codes
    return line


def _observed(elements: dict[str, Any]) -> bool:
    """Whether a report holds a value; quality codes alone are not one."""
    return any(value is not None for key, value in elements.items() if key != QC_KEY)


def _lay_over(old: dict[str, Any] | None, new: dict[str, Any], partial: bool) -> dict[str, Any]:
    """A new report at a time a station already has. Whole, for a network
    that sends a time's elements together; element by element for one
    that sends them in several messages (``Network.partial``), where a
    later message leaving an element out says nothing about it."""
    if old is None or not partial:
        return new
    return old | {key: value for key, value in new.items() if value is not None}


def build_product(
    moment: datetime,
    raw_root: Path,
    output_root: Path,
    *,
    previous_index: dict[str, Any] | None = None,
    force: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Read the round's fetched files and the previous round's network
    files, write ``synop/YYYY/MM/DD/synop.<round>/`` — two files per network and the index
    over them — and, unless no network's observations arrived, the
    pointer."""
    now = now or datetime.now(UTC)
    directory = output_root / round_directory(moment)
    if (directory / INDEX_FILENAME).exists() and not force:
        raise SynopProductError(f"{directory / INDEX_FILENAME} exists; pass --force to rebuild the round")

    record = read_fetch_record(raw_root, moment)
    record_statuses = {status.id: status for status in record.sources} if record is not None else {}
    horizon = int((moment - timedelta(hours=HISTORY_HOURS)).timestamp())
    end = int(moment.timestamp())
    issued = iso_z(moment)

    published_networks: list[dict[str, Any]] = []
    sources: list[SourceStatus] = []
    station_files: list[tuple[str, dict[str, Any]]] = []
    any_ok = False
    station_count = 0
    observation_count = 0
    for network in NETWORKS:
        result, statuses = _read_network(network, raw_root, record_statuses)
        sources.extend(statuses)
        any_ok = any_ok or result.ok
        entries = (
            _read_previous_network(output_root, previous_index, network.id, network.quality_codes)
            if previous_index
            else {}
        )
        for station_id, meta in result.stations.items():
            # The table wins over what the previous round carried: a moved
            # or renamed station is placed by today's table.
            entries.setdefault(station_id, {"meta": {}, "obs": {}})["meta"] = meta.to_json()
        for station_id, epoch, elements in result.observations:
            entry = entries.get(station_id)
            if entry is None:
                continue  # the adapter places every station it reports; a stray is dropped
            entry["obs"][epoch] = _lay_over(entry["obs"].get(epoch), elements, network.partial)

        lines: list[bytes] = []
        rows: list[list[Any]] = []
        offset = 0
        latest = 0
        for station_id in sorted(entries):
            entry = entries[station_id]
            kept = {
                epoch: elements
                for epoch, elements in entry["obs"].items()
                if horizon <= epoch <= end and _observed(elements)
            }
            if not kept or entry["meta"].get("lat") is None:
                continue  # nothing observed in the window: the station leaves
            station = _station_line(station_id, entry["meta"], kept, network.quality_codes)
            validate_station_line(station, f"{network.id}[{station_id}]")
            line = encode_json(station)
            newest_epoch = station["time"][-1]
            latest = max(latest, newest_epoch)
            rows.append(
                [
                    station_id,
                    station["lat"],
                    station["lon"],
                    station["elev"],
                    station["rank"],
                    station["name"],
                    iso_z(datetime.fromtimestamp(newest_epoch, UTC)),
                    *_current_values(kept, newest_epoch),
                    offset,
                    len(line),
                ]
            )
            lines.append(line)
            offset += len(line) + 1  # the newline
            observation_count += len(station["time"])
        if not lines:
            LOG.warning("synop %s: no station observed in the window; the network is left out", network.id)
            continue
        body = b"\n".join(lines) + b"\n"
        stations_payload = {
            "schemaVersion": SCHEMA_VERSION,
            "network": network.id,
            "issued": issued,
            "elements": list(ELEMENTS),
            "columns": columns(list(ELEMENTS)),
            "stations": rows,
        }
        stations_bytes = encode_json(stations_payload)
        write_bytes_atomic(directory / network_filename(network.id), body)
        write_bytes_atomic(directory / stations_filename(network.id), stations_bytes)
        published_networks.append(
            network.to_json()
            | {
                "latest": iso_z(datetime.fromtimestamp(latest, UTC)),
                "file": {"path": network_filename(network.id), "byteLength": len(body), "crc32": crc32_hex(body)},
                "stations": {
                    "path": stations_filename(network.id),
                    "byteLength": len(stations_bytes),
                    "crc32": crc32_hex(stations_bytes),
                    "count": len(rows),
                },
            }
        )
        station_files.append((network.id, stations_payload))
        station_count += len(rows)

    index_payload = {
        "schemaVersion": SCHEMA_VERSION,
        "issued": issued,
        "generated": iso_z(now),
        "networks": published_networks,
        "elements": list(ELEMENTS),
        "elementTable": ELEMENT_TABLE,
        "sources": [_published(status) for status in sources],
        "builder": pointproduct.builder_block(),
    }
    validate_index(index_payload)
    for network_id, stations_payload in station_files:
        validate_stations_file(stations_payload, index_payload, network_id)
    index_bytes = encode_json(index_payload)
    write_bytes_atomic(directory / INDEX_FILENAME, index_bytes)

    pointer_path: Path | None = None
    if any_ok:
        pointer = build_pointer(moment, f"{round_directory(moment)}/{INDEX_FILENAME}", index_bytes)
        pointer_path = output_root / POINTER_FILENAME
        write_bytes_atomic(pointer_path, encode_json(pointer))
    else:
        LOG.warning("synop: no network's observations arrived; the pointer is not written")
    stac_paths = write_point_product_documents(
        output_root, product=PRODUCT, index_path=directory / INDEX_FILENAME, live=pointer_path is not None
    )
    return {
        "round": round_name(moment),
        "directory": str(directory),
        "stations": station_count,
        "observations": observation_count,
        "networks": [
            {
                "id": network["id"],
                "latest": network["latest"],
                "stations": network["stations"]["count"],
                "byteLength": network["file"]["byteLength"],
            }
            for network in published_networks
        ],
        "sources": index_payload["sources"],
        "pointer": None if pointer_path is None else str(pointer_path),
        "stac": stac_paths,
    }


def load_previous_index(path: Path | None, output_root: Path) -> dict[str, Any] | None:
    """The previous round's index, whose network files are this round's
    history: the one given, else the one the local pointer names, else
    nothing (a first build — the window then starts from what the networks
    still hold). A v1 index is as good as a v2 one here: only its
    ``networks`` are read."""
    return pointproduct.load_previous_index(
        path,
        output_root,
        product=PRODUCT,
        pointer_filename=POINTER_FILENAME,
        read_index=read_index,
        error=SynopProductError,
        log=LOG,
    )
