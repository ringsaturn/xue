"""Regenerate the alerts product golden from the fetched fixture
directories.

``tests/fixtures/alerts/alerts.202611010000/`` and ``…0005/`` are two
consecutive rounds' raw directories as ``xue alerts-build`` fetches them,
cut from recorded upstream answers with their times moved onto the two
rounds:

- ``nws/active.json`` — round one: a flood warning with a polygon that
  expires between the rounds, a small craft advisory (zones only), a gale
  warning, two special weather statements (the second a copy of the first
  for another zone under a made-up identifier), a tornado warning marked
  CAP severity Extreme (a recorded flood warning's polygon under a tornado
  warning's event, codes and VTEC) and a test message. Round two: the
  expired flood warning still listed, the advisory and the tornado
  warning, a ``Cancel`` of the gale warning, a new winter storm watch, an
  ``Update`` of the first statement under a new identifier that
  references it (``replaced``), and no second statement (``gone``).
- ``jma/`` — round one: ``map_time.json`` and four ``map.json`` reports
  cut to a few areas (Wakkanai's thunder and snow accretion advisories,
  Niigata's landslide 危険警報 lowered to 注意報, a lifted storm surge
  危険警報, and a copy of Wakkanai's report under an office name the table
  does not know). Round two: the same ``map_time.json`` fetched 32 minutes
  after it — unchanged, so the network carries over as it stands.
- ``eccc/page-001.json`` — round one: a fog advisory that expires between
  the rounds, a wind warning and an ended snowfall warning. Round two's
  fetch failed (``fetch.json``), so the network carries over and loses the
  fog advisory to its expiry.

- ``meteoalarm/<country>.json`` — three of MeteoAlarm's per-country feeds
  as fetched on 2026-11-01, each warning cut to two or three languages and
  a few areas. Round one: Germany's two yellow snow warnings by DWD warn
  cell (the second's ``expires`` moved to 00:03 UTC) and a message from
  the week before, long expired; France's wind warning by NUTS 3
  départements and coastal warning by polygon (both moved to the evening
  before) and a green message; Italy's wind warning by ``EMMA_ID`` only
  and a green message. Round two: Germany's fetch failed, so its lines
  carry over less the expired one; France lists an ``Update`` of the wind
  warning under a made-up identifier that references it (``replaced``)
  and no coastal warning (``gone``); Italy unchanged. The other countries
  are not in ``fetch.json`` and so are recorded as not fetched.
- ``cma/`` — the SWIC listing cut to three China messages and one US
  entry, and the messages' CAP files (recorded on 2026-11-12, times moved
  onto the rounds). Round one: Baodi's yellow fog signal, Nong'an's blue
  gale signal (its ``expires`` moved to 00:03 UTC) and Yuhang's frost
  signal by a township code. Round two: the fog signal still listed but
  its file missing (carried over), the gale signal expired, an ``Update``
  of the frost signal under a made-up identifier that references it
  (``replaced``) and 新林区's road-ice signal, a code the boundary set
  draws with 呼玛县's outline.
- ``hko/`` — ``warnsum`` and ``warningInfo`` in three languages, written
  after the API documentation's example. Round one: an amber rainstorm
  signal, a thunderstorm warning expiring at 00:03 UTC and the strong
  monsoon signal. Round two: the rainstorm raised to red (a new alert,
  the amber one ``gone``), the thunderstorm warning still listed but
  expired and the monsoon signal cancelled.
- ``cwa/`` — the bucket listing of ``Warning/`` (a JSON file the adapter
  ignores and four CAP files) and the CAP files, recorded on 2026-12-01
  with times moved onto the rounds and areas cut. Round one: the strong
  wind warning (yellow, by town codes), the heat information in two
  blocks (orange and yellow towns), a dense fog warning expiring at 00:03
  UTC and a ``Cancel`` of a rain warning from the week before. Round two: an
  ``Update`` of the wind warning under a made-up identifier that
  references it (``replaced``), a ``Cancel`` of the heat information
  (both blocks ``cancelled``) and the fog warning still listed but
  expired.

``alerts-areas/`` holds the five boundary sets' box files exactly as
published (the CRC32s ``xuebuild/alerts/networks.py`` pins), where a
build's raw directory caches them, so the area-coded rows get their boxes
offline.

This script builds the first round, then the second on top of it, offline
and with fixed generation times, and writes both under
``tests/fixtures/alerts/expected/`` for ``tests/test_alerts.py`` to hold
the build to: the index pretty-printed, and each network file exactly as
published, one alert per line.

Run it after a deliberate change to an adapter, a table or the schema, and
commit the diff with the change::

    .venv/bin/python tests/prepare_alerts_golden.py
"""

from __future__ import annotations

import json
import shutil
import tempfile
from datetime import UTC, datetime
from pathlib import Path

from xuebuild.alerts.build import build_product, load_previous_index
from xuebuild.alerts.schema import parse_round, round_directory

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "alerts"
ROUNDS = ("202611010000", "202611010005")
GENERATED = (datetime(2026, 11, 1, 0, 1, 40, tzinfo=UTC), datetime(2026, 11, 1, 0, 12, 10, tzinfo=UTC))


def pretty(value: object, indent: int = 0) -> str:
    """JSON with objects and lists of objects one entry per line and lists
    of scalars — an index row — kept on one line, so the golden diffs by
    field rather than by array slot."""
    pad = " " * indent
    if isinstance(value, dict):
        if not value:
            return "{}"
        items = [f'{pad} "{key}": {pretty(item, indent + 1)}' for key, item in value.items()]
        return "{\n" + ",\n".join(items) + "\n" + pad + "}"
    if isinstance(value, list):
        if not value:
            return "[]"
        if all(not isinstance(item, (dict, list)) for item in value):
            return "[" + ", ".join(json.dumps(item, ensure_ascii=False) for item in value) + "]"
        items = [f"{pad} {pretty(item, indent + 1)}" for item in value]
        return "[\n" + ",\n".join(items) + "\n" + pad + "]"
    return json.dumps(value, ensure_ascii=False)


def _copy(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(pretty(json.loads(source.read_bytes())) + "\n", encoding="utf-8")


def build_rounds(output: Path) -> list[dict[str, object]]:
    """Both rounds into ``output``, the second against the first."""
    reports = []
    for name, generated in zip(ROUNDS, GENERATED):
        reports.append(
            build_product(
                parse_round(name),
                FIXTURES,
                output,
                previous_index=load_previous_index(None, output),
                force=True,
                now=generated,
            )
        )
    return reports


def build_expected(destination: Path) -> list[dict[str, object]]:
    with tempfile.TemporaryDirectory() as scratch:
        output = Path(scratch)
        reports = build_rounds(output)
        if destination.exists():
            shutil.rmtree(destination)
        destination.mkdir(parents=True)
        for name in ROUNDS:
            directory = round_directory(parse_round(name))
            index = json.loads((output / directory / "index.json").read_bytes())
            _copy(output / directory / "index.json", destination / directory / "index.json")
            for network in index["networks"]:
                path = network["file"]["path"]
                (destination / directory / path).write_bytes((output / directory / path).read_bytes())
        _copy(output / "latest-alerts.json", destination / "latest-alerts.json")
    return reports


if __name__ == "__main__":
    reports = build_expected(FIXTURES / "expected")
    print(
        json.dumps(
            [{key: report[key] for key in ("round", "alerts", "ended", "carried", "networks")} for report in reports],
            indent=2,
        )
    )
