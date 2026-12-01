"""The ``cwa`` network: the weather warnings (天氣特報) and typhoon
warnings Taiwan's Central Weather Administration has issued, as the CAP
files of its open data bucket (``docs/alerts.md`` §10.7).

The bucket (``cwaopendata``, Tokyo region) is anonymous: a ``ListObjectsV2``
of ``Warning/`` names one CAP file per warning product
(``W-C0033-006.cap`` strong wind, ``W-C0034-001.cap`` typhoon …), each
holding the product's latest message and overwritten in place by the
next. A round lists the prefix and fetches every ``.cap`` file, a few
kilobytes each; most are long expired or a ``Cancel`` and are skipped.

A message's areas are CAP geocodes in the agency's own scheme:
``Taiwan_Geocode_103`` (a county's two- or five-digit code, a town's
seven digits) and, in typhoon warnings, ``Taiwan_Geocode_112`` (eight
digits, a county's with ``000``). :func:`area_code` turns each into the
code the ``tw-areas`` boundary set files it under, the MOI's five-digit
``COUNTYCODE`` or eight-digit ``TOWNCODE``.

A message may hold several ``info`` blocks in the same language, one per
colour tier (the heat information's orange and yellow towns): each block
is its own line, ``cwa:<identifier>/<colour>``; a message of one block is
``cwa:<identifier>``. An update is a new message naming its predecessors
in ``references``; a ``Cancel`` names the messages it lifts.

Terms: the CWA's open data is reusable under the Open Government Data
License, Taiwan, version 1.0 (政府資料開放授權條款－第1版), with the source
named.
"""

from __future__ import annotations

import logging
import re
import shutil
import urllib.error
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ..airport.fetch import SourceStatus
from ..errors import XueError
from ..http import get
from .alert import NetworkRead, network_directory, parse_utc, texts, utc
from .schema import LANGUAGE, iso_z, raw_directory, sha256_hex, write_bytes_atomic
from .tables import cwa_category, cwa_colour, cwa_colours, cwa_level

LOG = logging.getLogger(__name__)

NETWORK = "cwa"
SOURCE = "cwa-warning"
BUCKET = "https://cwaopendata.s3.ap-northeast-1.amazonaws.com/"
LIST_URL = f"{BUCKET}?list-type=2&prefix=Warning/"
PAGE = "https://www.cwa.gov.tw/V8/C/P/Warning/FIFOWS.html"

LIST_FILENAME = "listing.xml"
CAP_DIRECTORY = "cap"

S3_NS = "http://s3.amazonaws.com/doc/2006-03-01/"
CAP_NS = "urn:oasis:names:tc:emergency:cap:1.2"
_KEY = re.compile(r"^Warning/(W-C\d{4}-\d{3}\.cap)$")

GEOCODE_103 = "Taiwan_Geocode_103"
GEOCODE_112 = "Taiwan_Geocode_112"
MUNICIPALITIES = frozenset({"63", "64", "65", "66", "67", "68"})
"""The special municipalities' two-digit codes in ``Taiwan_Geocode_103``
(臺北 63, 高雄 64, 新北 65, 臺中 66, 臺南 67, 桃園 68); every other county
is five digits (``10013`` 屏東縣, ``09020`` 金門縣)."""


def area_code(scheme: str | None, value: str | None) -> str | None:
    """A CAP geocode → the ``tw-areas`` code it is drawn by: a county's
    five digits (``65`` → ``65000``) or a town's eight (``6502600`` →
    ``65000260`` 貢寮區, ``1001304`` → ``10013040`` 恆春鎮, ``10013040``
    as it is). None for a code of another form."""
    if not value or not value.isdigit():
        return None
    if scheme == GEOCODE_103:
        if len(value) == 2 and value in MUNICIPALITIES:
            return f"{value}000"
        if len(value) == 5:
            return value
        if len(value) == 7 and value[:2] in MUNICIPALITIES and value[2] == "0" and value[5:] == "00":
            return f"{value[:2]}000{value[3:5]}0"
        if len(value) == 7 and value[:2] not in MUNICIPALITIES:
            return f"{value}0"
        return None
    if scheme == GEOCODE_112 and len(value) == 8:
        return value[:5] if value.endswith("000") else value
    return None


def _listed(body: bytes) -> list[str]:
    """The CAP file names a ``ListObjectsV2`` answer holds, sorted."""
    root = ET.fromstring(body)
    if root.tag != f"{{{S3_NS}}}ListBucketResult":
        raise ValueError("not an S3 listing")
    names = []
    for key in root.iter(f"{{{S3_NS}}}Key"):
        match = _KEY.match((key.text or "").strip())
        if match:
            names.append(match.group(1))
    return sorted(set(names))


def _download(url: str, accept: str) -> bytes:
    response = get(url, accept=accept, compressed=True)
    if response.body is None:
        raise XueError(f"{url}: HTTP {response.status}")
    ET.fromstring(response.body)
    return response.body


def fetch(
    raw_root: Path, moment: datetime, since: datetime | None, *, force: bool = False, now: datetime
) -> list[SourceStatus]:
    """The listing into ``<round>/cwa/listing.xml`` and every CAP file it
    names into ``<round>/cwa/cap/``; any one failing fails the source, and
    the network carries over."""
    directory = network_directory(raw_root, moment, NETWORK)
    relative = f"{raw_directory(moment)}/{NETWORK}"
    try:
        listing = _download(LIST_URL, "application/xml")
        names = _listed(listing)
        caps = {name: _download(f"{BUCKET}Warning/{name}", "application/xml") for name in names}
    except (XueError, urllib.error.URLError, OSError, ValueError, ET.ParseError) as exc:
        LOG.warning("alerts cwa: %s", exc)
        return [SourceStatus(SOURCE, False, fetched=now, url=LIST_URL, error=str(exc))]
    target = directory / CAP_DIRECTORY
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    for name, body in caps.items():
        write_bytes_atomic(target / name, body)
    write_bytes_atomic(directory / LIST_FILENAME, listing)
    return [SourceStatus(SOURCE, True, fetched=now, url=LIST_URL, file=relative, detail={"files": len(caps)})]


def _q(name: str) -> str:
    return f"{{{CAP_NS}}}{name}"


def _text(element: ET.Element | None, name: str) -> str | None:
    if element is None:
        return None
    value = element.findtext(_q(name))
    return value.strip() if isinstance(value, str) and value.strip() else None


def _parameter(info: ET.Element, name: str) -> str | None:
    for parameter in info.findall(_q("parameter")):
        if _text(parameter, "valueName") == name:
            return _text(parameter, "value")
    return None


def _areas(info: ET.Element) -> tuple[list[str], list[str], list[str]]:
    """An info block's areas → the ``tw-areas`` codes, the geocodes as
    given (``<scheme>:<value>``) and the area descriptions."""
    codes: list[str] = []
    geocodes: list[str] = []
    descriptions: list[str] = []
    for area in info.findall(_q("area")):
        description = _text(area, "areaDesc")
        if description:
            descriptions.append(description)
        for geocode in area.findall(_q("geocode")):
            scheme, value = _text(geocode, "valueName"), _text(geocode, "value")
            if scheme and value:
                geocodes.append(f"{scheme}:{value}")
            code = area_code(scheme, value)
            if code:
                codes.append(code)
    return list(dict.fromkeys(codes)), list(dict.fromkeys(geocodes)), descriptions


def _references(alert: ET.Element) -> list[str]:
    """The identifiers CAP ``references`` names (``sender,identifier,sent``
    triples)."""
    found = []
    for triple in (_text(alert, "references") or "").split():
        parts = triple.split(",")
        if len(parts) == 3 and parts[1]:
            found.append(parts[1])
    return list(dict.fromkeys(found))


def _suffix(info: ET.Element, position: int, several: bool) -> str:
    """``/<colour>`` for a block of a message that has several, by its
    tier's colour (``/orange``), else by its position (``/2``); nothing
    for a message of one block."""
    if not several:
        return ""
    return f"/{cwa_colour(_parameter(info, 'alert_color')) or position}"


def convert(body: bytes, name: str, moment: datetime) -> tuple[list[dict[str, Any]], set[str]]:
    """One CAP file → the lines of its blocks in force, and the ids a
    ``Cancel`` lifts. An expired message, one not ``Actual``, and a
    ``Cancel`` give no lines."""
    alert = ET.fromstring(body)
    if alert.tag != _q("alert"):
        return [], set()
    identifier = _text(alert, "identifier")
    sent = utc(_text(alert, "sent"))
    status = (_text(alert, "status") or "").lower()
    message = _text(alert, "msgType")
    if identifier is None or sent is None or status != "actual":
        return [], set()
    infos = alert.findall(_q("info"))
    several = len(infos) > 1
    references = _references(alert)
    if (message or "").lower() == "cancel":
        lifted = {f"{NETWORK}:{reference}" for reference in [*references, identifier]}
        return [], lifted | {f"{line}/{colour}" for line in lifted for colour in cwa_colours()}
    lines = []
    for position, info in enumerate(infos, start=1):
        event = _text(info, "event")
        if event is None:
            continue
        expires = parse_utc(_text(info, "expires"))
        if expires is not None and expires <= moment:
            continue
        codes, geocodes, descriptions = _areas(info)
        language = _text(info, "language") or ""
        colour_name = _parameter(info, "alert_color")
        severity = _text(info, "severity")
        suffix = _suffix(info, position, several)
        line: dict[str, Any] = {
            "id": f"{NETWORK}:{identifier}{suffix}",
            "network": NETWORK,
            "category": cwa_category(event),
            "level": cwa_level(colour_name, severity),
            "native": {
                "event": event,
                "code": _text(info.find(_q("eventCode")), "value"),
                "level": _parameter(info, "severity_level") or severity,
                "colour": cwa_colour(colour_name),
                "severity": severity,
                "urgency": _text(info, "urgency"),
                "certainty": _text(info, "certainty"),
                "msgType": message,
                "geocodes": geocodes,
            },
            "sent": sent,
            "onset": utc(_text(info, "onset")) or utc(_text(info, "effective")),
            "expires": iso_z(expires.astimezone(UTC)) if expires is not None else None,
            "status": "actual",
            "texts": {},
            "areas": codes,
            "geometry": None,
            "url": _text(info, "web") or PAGE,
            "sender": _text(info, "senderName"),
        }
        text = texts(
            headline=_text(info, "headline"),
            description=_text(info, "description"),
            instruction=_text(info, "instruction"),
            area="; ".join(descriptions),
        )
        if text and LANGUAGE.match(language):
            line["texts"] = {language: text}
        replaces = sorted({f"{NETWORK}:{reference}{suffix}" for reference in references} - {line["id"]})
        if replaces:
            line["replaces"] = replaces
        lines.append(line)
    return lines, set()


def read(raw_root: Path, moment: datetime, statuses: dict[str, SourceStatus]) -> NetworkRead:
    status = statuses.get(SOURCE)
    if status is None or not status.ok or not status.file:
        return NetworkRead([], False)
    directory = raw_root / status.file
    listing = (directory / LIST_FILENAME).read_bytes()
    names = _listed(listing)
    alerts: dict[str, dict[str, Any]] = {}
    cancelled: set[str] = set()
    latest: datetime | None = None
    skipped = 0
    bodies: list[bytes] = []
    for name in names:
        body = (directory / CAP_DIRECTORY / name).read_bytes()
        bodies.append(body)
        try:
            lines, lifted = convert(body, name, moment)
            stamp = parse_utc(_text(ET.fromstring(body), "sent"))
        except ET.ParseError as exc:
            LOG.warning("alerts cwa %s: %s", name, exc)
            skipped += 1
            continue
        if stamp is not None and (latest is None or stamp > latest):
            latest = stamp
        cancelled |= lifted
        if not lines:
            skipped += 1
        for line in lines:
            alerts.setdefault(line["id"], line)
    status.detail.update({"reports": len(names), "skipped": skipped, "sha256": sha256_hex(listing, *bodies)})
    return NetworkRead(list(alerts.values()), True, latest=latest, cancelled=cancelled - set(alerts))
