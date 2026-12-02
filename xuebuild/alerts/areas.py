"""``xue alerts-areas``: an upstream boundary release → one PMTiles file,
the boundary set a network's ``areas`` codes resolve against
(``docs/alerts.md`` §9).

Not part of the five-minute build. A set changes when its agency
publishes a new release, a few times a year; this runs by hand on the
downloaded release, and the file goes up once under a name that carries
the day it was built (``make upload-r2-alerts-areas``). The network table
(:mod:`.networks`) then pins the new file's length and CRC32, so a round
never names a set that is not on the bucket.

The work is two subprocesses, ``ogr2ogr`` (reproject to EPSG:4326, keep
only the code attribute) and ``tippecanoe`` (tile to PMTiles, simplified
below the deepest zoom only), with a pure-Python pass between them that
turns each layer's attributes into the one feature property ``id`` and
holds the layers a continental view does not need (counties, fire zones)
back to their minimum zoom. Beside the tiles it writes
``<set>.<version>.bbox.json``, every code's bounding box per layer, from
the boundaries as released: what the build puts in an index row for an
alert that names areas rather than drawing them.
"""

from __future__ import annotations

import json
import logging
import math
import re
import shutil
import subprocess
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import cnmaps
from .schema import COORDINATE_DECIMALS, AlertsProductError, areas_bbox_filename, areas_filename, crc32_hex, encode_json

LOG = logging.getLogger(__name__)

COORDINATE_PRECISION = 5

MAXZOOM = 11
"""The deepest tiles. A z11 tile unit (4096 to a tile) is about 5 m at
the equator, finer than the releases are drawn, so a map zoomed in past
it overzooms tiles that hold the boundaries as released."""

TIPPECANOE = ("--simplification=10", "--low-detail=11", "--detect-shared-borders", "--simplify-only-low-zooms")
"""Below :data:`MAXZOOM` lines are simplified to ten tile units (well under
a screen pixel at the zoom the tile is drawn at), shared borders once for
both neighbours so they still meet; at :data:`MAXZOOM` the boundaries are
kept as released. Nothing is simplified before tiling: ``ogr2ogr
-simplify`` treats every polygon alone and pulls neighbours apart."""


@dataclass(frozen=True)
class LayerSpec:
    name: str
    """The layer name in the PMTiles file, as the index's ``areas.layers``
    lists it."""
    pattern: re.Pattern[str]
    """The upstream file stem (``z_16ap26``, ``mz16ap26`` …), matched
    against ``.shp`` files under the source directory, then ``.geojson``
    files, then ``.zip`` files beside them."""
    fields: tuple[str, ...]
    code: Callable[[dict[str, Any]], str | None]
    """The upstream attributes → the code a round's ``areas`` lists."""
    minzoom: int = 0


@dataclass(frozen=True)
class AreaSet:
    id: str
    layers: tuple[LayerSpec, ...]
    maxzoom: int
    source_srs: str | None
    """Forced source CRS for releases that ship without a ``.prj``."""
    tippecanoe: tuple[str, ...]
    """The low-zoom thinning, tuned to the view budgets in
    ``docs/alerts.md`` §9."""
    prepare: Callable[[Path, Path], Path] | None = None
    """``prepare(source, scratch)`` → the directory the layers are found
    in, for a release that is not yet one file per layer in a datum
    ``ogr2ogr`` knows (cnmaps-data: a file per code, in GCJ-02)."""


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _zone_code(properties: dict[str, Any]) -> str | None:
    state, zone = _text(properties.get("STATE")), _text(properties.get("ZONE"))
    return f"{state}Z{zone}" if len(state) == 2 and len(zone) == 3 else None


def _county_code(properties: dict[str, Any]) -> str | None:
    """UGC county codes are the state's postal code, ``C`` and the last
    three digits of the five-digit FIPS code."""
    state, fips = _text(properties.get("STATE")), _text(properties.get("FIPS"))
    return f"{state}C{fips[2:]}" if len(state) == 2 and len(fips) == 5 else None


def _marine_code(properties: dict[str, Any]) -> str | None:
    code = _text(properties.get("ID"))
    return code or None


def _jma_code(properties: dict[str, Any]) -> str | None:
    code = _text(properties.get("regioncode"))
    return code if re.fullmatch(r"\d{7}", code) else None


def _warncell_code(properties: dict[str, Any]) -> str | None:
    """A DWD warn cell as a MeteoAlarm line names it, the geocode's type
    and value (``WARNCELLID:501000005``)."""
    value = properties.get("WARNCELLID")
    code = str(value) if isinstance(value, int) else _text(value)
    return f"WARNCELLID:{code}" if re.fullmatch(r"\d{9}", code) else None


def _adcode(properties: dict[str, Any]) -> str | None:
    """A Chinese division's six-digit administrative code, the code a CMA
    line names (``docs/alerts.md`` §10.5)."""
    code = _text(properties.get("adcode"))
    return code if re.fullmatch(r"\d{6}", code) else None


def _tw_county_code(properties: dict[str, Any]) -> str | None:
    """A Taiwanese county or special municipality's five-digit code
    (``65000`` 新北市, ``10013`` 屏東縣), the code a CWA line names a
    whole county by (``docs/alerts.md`` §10.7)."""
    code = _text(properties.get("COUNTYCODE"))
    return code if re.fullmatch(r"\d{5}", code) else None


def _tw_town_code(properties: dict[str, Any]) -> str | None:
    """A township or district's eight-digit code (``65000260`` 貢寮區)."""
    code = _text(properties.get("TOWNCODE"))
    return code if re.fullmatch(r"\d{8}", code) else None


TW_TOWN = re.compile(r"^TOWN_MOI_\d{7}$")
"""The town boundary release's shapefile stem, its date in the ROC
calendar (``TOWN_MOI_1120317``, 2023-03-17)."""


def _tw_prepare(source: Path, scratch: Path) -> Path:
    """The MOI town boundaries → ``<scratch>/tw/tw_town.geojson`` and
    ``tw_county.geojson``, the counties dissolved from the towns (the
    release has them as a separate download that the NLSC site does not
    serve; the towns carry ``COUNTYCODE``), both in EPSG:4326. TWD97 is
    tied to ITRF and taken as WGS84, as GDAL does."""
    found = [path for path in sorted(source.rglob("*.shp")) if TW_TOWN.match(path.stem)]
    if len(found) != 1:
        raise AlertsProductError(
            f"tw-areas: expected one TOWN_MOI_*.shp under {source}, found {[p.name for p in found]}"
        )
    shapefile = found[0]
    directory = scratch / "tw"
    directory.mkdir(parents=True, exist_ok=True)
    common = ["ogr2ogr", "-f", "GeoJSON", "-t_srs", "EPSG:4326"]
    _run([*common, "-select", "TOWNCODE", str(directory / "tw_town.geojson"), str(shapefile)])
    _run(
        [
            *common,
            "-dialect",
            "sqlite",
            "-sql",
            f"SELECT COUNTYCODE, ST_Union(geometry) AS geometry FROM {shapefile.stem} GROUP BY COUNTYCODE",
            "-nln",
            "tw_county",
            str(directory / "tw_county.geojson"),
            str(shapefile),
        ]
    )
    return directory


FR_NUTS_PATH = Path(__file__).with_name("fr_nuts2013.json")


def _departement_code(properties: dict[str, Any]) -> str | None:
    """A French département as a MeteoAlarm line names it: Météo-France
    gives the NUTS 2013 level-3 code (``NUTS3:FR711``, Ain), which
    ``fr_nuts2013.json`` maps the département's INSEE code to."""
    table = json.loads(FR_NUTS_PATH.read_text(encoding="utf-8"))["nuts3"]
    nuts = table.get(_text(properties.get("code_insee")))
    return f"NUTS3:{nuts}" if nuts else None


SETS: dict[str, AreaSet] = {
    "nws-zones": AreaSet(
        id="nws-zones",
        layers=(
            LayerSpec("zone", re.compile(r"^z_\d{2}[a-z]{2}\d{2}$"), ("STATE", "ZONE"), _zone_code),
            LayerSpec("county", re.compile(r"^c_\d{2}[a-z]{2}\d{2}$"), ("STATE", "FIPS"), _county_code, minzoom=6),
            LayerSpec("marine", re.compile(r"^mz\d{2}[a-z]{2}\d{2}$"), ("ID",), _marine_code),
            LayerSpec("offshore", re.compile(r"^oz\d{2}[a-z]{2}\d{2}$"), ("ID",), _marine_code),
            LayerSpec("fire", re.compile(r"^fz\d{2}[a-z]{2}\d{2}$"), ("STATE", "ZONE"), _zone_code, minzoom=6),
        ),
        maxzoom=MAXZOOM,
        source_srs=None,
        tippecanoe=TIPPECANOE,
    ),
    "jma-class20": AreaSet(
        id="jma-class20",
        layers=(LayerSpec("class20", re.compile(r".*"), ("regioncode",), _jma_code),),
        maxzoom=MAXZOOM,
        source_srs="EPSG:6668",
        tippecanoe=TIPPECANOE,
    ),
    "cma-areas": AreaSet(
        id="cma-areas",
        layers=tuple(
            LayerSpec(name.removeprefix("cn_"), re.compile(f"^{name}$"), ("adcode",), _adcode)
            for name in ("cn_province", "cn_prefecture", "cn_county")
        ),
        maxzoom=MAXZOOM,
        source_srs="EPSG:4326",
        tippecanoe=TIPPECANOE,
        prepare=cnmaps.prepare,
    ),
    "tw-areas": AreaSet(
        id="tw-areas",
        layers=(
            LayerSpec("county", re.compile(r"^tw_county$"), ("COUNTYCODE",), _tw_county_code),
            LayerSpec("town", re.compile(r"^tw_town$"), ("TOWNCODE",), _tw_town_code),
        ),
        maxzoom=MAXZOOM,
        source_srs="EPSG:4326",
        tippecanoe=TIPPECANOE,
        prepare=_tw_prepare,
    ),
    "meteoalarm-areas": AreaSet(
        id="meteoalarm-areas",
        layers=(
            LayerSpec("de_kreise", re.compile(r"^Warngebiete_Kreise$"), ("WARNCELLID",), _warncell_code),
            LayerSpec("de_kueste", re.compile(r"^Warngebiete_Kueste$"), ("WARNCELLID",), _warncell_code),
            LayerSpec("de_binnenseen", re.compile(r"^Warngebiete_Binnenseen$"), ("WARNCELLID",), _warncell_code),
            LayerSpec(
                "fr_departement",
                re.compile(r"^ADMINEXPRESS-COG-CARTO_departement$"),
                ("code_insee",),
                _departement_code,
            ),
        ),
        maxzoom=MAXZOOM,
        source_srs="EPSG:4326",
        tippecanoe=TIPPECANOE,
    ),
}


# Tiling a continental boundary set takes tens of minutes at most; a run
# still going after this has hung.
RUN_TIMEOUT_SECONDS = 2 * 60 * 60


def _run(command: list[str], cwd: Path | None = None) -> None:
    LOG.info("%s", " ".join(command))
    try:
        completed = subprocess.run(
            command, capture_output=True, text=True, check=False, cwd=cwd, timeout=RUN_TIMEOUT_SECONDS
        )
    except FileNotFoundError as exc:
        raise AlertsProductError(f"{command[0]} is not on PATH; the boundary tool needs GDAL and tippecanoe") from exc
    except subprocess.TimeoutExpired as exc:
        raise AlertsProductError(f"{command[0]} did not finish within {RUN_TIMEOUT_SECONDS} s") from exc
    if completed.returncode != 0:
        raise AlertsProductError(f"{command[0]} failed ({completed.returncode}): {completed.stderr.strip()[-2000:]}")


def find_datasource(source: Path, layer: LayerSpec, area_set: AreaSet) -> str:
    """The one shapefile under ``source`` the layer reads, else the one
    ``.geojson`` file (a layer saved from a WFS), else the one
    zip holding it (read through ``/vsizip/``). Two candidates is an
    error: the agencies post the current and the next release side by
    side."""
    shapefiles = [path for path in sorted(source.rglob("*.shp")) if layer.pattern.match(path.stem)]
    if not shapefiles:
        shapefiles = [path for path in sorted(source.rglob("*.geojson")) if layer.pattern.match(path.stem)]
    if not shapefiles:
        archives = [path for path in sorted(source.rglob("*.zip")) if layer.pattern.match(path.stem)]
        if len(archives) == 1:
            return f"/vsizip/{archives[0]}"
        shapefiles = []
        if len(archives) > 1:
            raise AlertsProductError(
                f"{area_set.id} {layer.name}: several releases under {source}: {[path.name for path in archives]}"
            )
    if len(shapefiles) != 1:
        found = [path.name for path in shapefiles]
        raise AlertsProductError(
            f"{area_set.id} {layer.name}: expected one shapefile under {source}, found {found or 'none'}"
        )
    return str(shapefiles[0])


def _features(path: Path, layer: LayerSpec) -> Iterator[tuple[str, dict[str, Any]]]:
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip().lstrip("\x1e")
            if not line:
                continue
            feature = json.loads(line)
            geometry = feature.get("geometry")
            if not geometry:
                continue
            code = layer.code(feature.get("properties") or {})
            if code is None:
                continue
            yield code, geometry


def _positions(geometry: dict[str, Any]) -> Iterator[tuple[float, float]]:
    def walk(value: Any) -> Iterator[tuple[float, float]]:
        if (
            isinstance(value, list)
            and len(value) >= 2
            and all(isinstance(number, (int, float)) for number in value[:2])
        ):
            yield float(value[0]), float(value[1])
        elif isinstance(value, list):
            for item in value:
                yield from walk(item)

    yield from walk(geometry.get("coordinates"))


def _outward(box: list[float]) -> list[float]:
    """A box to the index's four decimals, rounded outward so it still
    holds the area: plain minimum and maximum, like an index row's."""
    scale = 10**COORDINATE_DECIMALS
    west, south, east, north = box
    return [
        max(-180.0, math.floor(west * scale) / scale),
        max(-90.0, math.floor(south * scale) / scale),
        min(180.0, math.ceil(east * scale) / scale),
        min(90.0, math.ceil(north * scale) / scale),
    ]


def layer_boxes(datasource: str, layer: LayerSpec, area_set: AreaSet, scratch: Path) -> dict[str, list[float]]:
    """Every code of a layer → the bounding box of all its features, read
    from the boundaries as released (reprojected), so a tile never lies
    outside the box."""
    raw = scratch / f"{layer.name}.bbox.geojsonl"
    command = ["ogr2ogr", "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326"]
    if area_set.source_srs:
        command += ["-s_srs", area_set.source_srs]
    command += ["-select", ",".join(layer.fields), str(raw), datasource]
    _run(command)
    boxes: dict[str, list[float]] = {}
    for code, geometry in _features(raw, layer):
        for lon, lat in _positions(geometry):
            box = boxes.get(code)
            if box is None:
                boxes[code] = [lon, lat, lon, lat]
            else:
                box[0], box[1], box[2], box[3] = min(box[0], lon), min(box[1], lat), max(box[2], lon), max(box[3], lat)
    raw.unlink()
    return {code: _outward(boxes[code]) for code in sorted(boxes)}


def boxes_payload(set_id: str, version: str, layers: dict[str, dict[str, list[float]]]) -> bytes:
    """``<set>.<version>.bbox.json``: ``{"set", "version", "layers": {layer:
    {code: [west, south, east, north]}}}``, layers in the set's order and
    codes sorted, so the same release gives the same bytes."""
    return encode_json({"set": set_id, "version": version, "layers": layers})


def write_layer(datasource: str, layer: LayerSpec, area_set: AreaSet, scratch: Path) -> tuple[Path, int, int]:
    """One layer → a GeoJSONSeq file of ``{"id": code}`` features ready
    for tippecanoe; returns it, its feature count and its distinct codes."""
    raw = scratch / f"{layer.name}.ogr.geojsonl"
    command = ["ogr2ogr", "-f", "GeoJSONSeq", "-t_srs", "EPSG:4326"]
    if area_set.source_srs:
        command += ["-s_srs", area_set.source_srs]
    command += [
        "-select",
        ",".join(layer.fields),
        "-lco",
        f"COORDINATE_PRECISION={COORDINATE_PRECISION}",
        str(raw),
        datasource,
    ]
    _run(command)
    ready = scratch / f"{layer.name}.geojsonl"
    count = 0
    codes: set[str] = set()
    with ready.open("w", encoding="utf-8") as handle:
        for code, geometry in _features(raw, layer):
            feature: dict[str, Any] = {"type": "Feature", "properties": {"id": code}, "geometry": geometry}
            if layer.minzoom:
                feature["tippecanoe"] = {"minzoom": layer.minzoom}
            handle.write(json.dumps(feature, separators=(",", ":")) + "\n")
            count += 1
            codes.add(code)
    raw.unlink()
    return ready, count, len(codes)


def build_area_set(set_id: str, source: Path, version: str, output: Path) -> dict[str, Any]:
    """Build ``<output>/<set>.<version>.pmtiles`` from the release
    under ``source`` and report what the network table pins."""
    area_set = SETS.get(set_id)
    if area_set is None:
        raise AlertsProductError(f"unknown boundary set {set_id!r}; choose from {', '.join(SETS)}")
    if not re.fullmatch(r"\d{8}[a-z]?", version):
        raise AlertsProductError(
            "version must be the day the set is built, YYYYMMDD, and a letter for a second build that day"
        )
    if not source.is_dir():
        raise AlertsProductError(f"{source} is not a directory of the downloaded release")
    if shutil.which("tippecanoe") is None:
        raise AlertsProductError("tippecanoe is not on PATH")
    output.mkdir(parents=True, exist_ok=True)
    destination = output / areas_filename(set_id, version)
    boxes_destination = output / areas_bbox_filename(set_id, version)
    layers: list[dict[str, Any]] = []
    boxes: dict[str, dict[str, list[float]]] = {}
    with tempfile.TemporaryDirectory(prefix=f"alerts-areas-{set_id}-") as scratch_name:
        scratch = Path(scratch_name)
        if area_set.prepare is not None:
            source = area_set.prepare(source, scratch)
        inputs: list[str] = []
        for layer in area_set.layers:
            datasource = find_datasource(source, layer, area_set)
            path, count, codes = write_layer(datasource, layer, area_set, scratch)
            boxes[layer.name] = layer_boxes(datasource, layer, area_set, scratch)
            layers.append(
                {"layer": layer.name, "source": datasource, "features": count, "codes": codes, "minzoom": layer.minzoom}
            )
            inputs.append(f"--named-layer={layer.name}:{path.name}")
        # tippecanoe records its command line in the file's metadata: run
        # it inside the scratch directory on relative names, so the bytes —
        # and the CRC32 the network table pins — do not depend on where
        # the temporary directory happened to be.
        tiles = areas_filename(set_id, version)
        _run(
            [
                "tippecanoe",
                "--output",
                tiles,
                "--force",
                "--quiet",
                "--minimum-zoom=0",
                f"--maximum-zoom={area_set.maxzoom}",
                "--no-tile-size-limit",
                "--no-feature-limit",
                "--no-tiny-polygon-reduction",
                f"--name={set_id}.{version}",
                *area_set.tippecanoe,
                *inputs,
            ],
            cwd=scratch,
        )
        shutil.move(scratch / tiles, destination)
    payload = destination.read_bytes()
    boxes_bytes = boxes_payload(set_id, version, boxes)
    boxes_destination.write_bytes(boxes_bytes)
    return {
        "set": set_id,
        "version": version,
        "path": str(destination),
        "byteLength": len(payload),
        "crc32": crc32_hex(payload),
        "bbox": {"path": str(boxes_destination), "byteLength": len(boxes_bytes), "crc32": crc32_hex(boxes_bytes)},
        "layers": layers,
    }
