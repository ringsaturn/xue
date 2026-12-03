"""Regenerate the STAC fixture pairs under ``tests/fixtures/stac/``: a
synthetic manifest beside the Item ``xuebuild/stac.py`` derives from it, so
the shell's reader (an Item in, the manifest's fields out) is held to the
same pairs the Python tests hold the writer to (``tests/test_stac.py``).

- ``gfs.manifest.json`` / ``gfs.item.json``: a forecast run with a shared
  store at two tiers, a series store, a bundle shipping its store and its
  container at both tiers, a container-only vector bundle, posters, every
  bundle's grid and a column store. The Item is the live one, at
  ``gfs/item.json``, its hrefs reaching into ``gfs.2026081406/``.
- ``himawari.manifest.json`` / ``himawari.item.json``: a rolling window's
  round whose full and half tiers are cut into segments; the live Item at
  ``himawari/item.json`` for the round at ``himawari.2026120220/2210/``.
- ``case.manifest.json`` / ``case.row.json`` / ``case.item.json``: a
  showcase case, its ``showcase.json`` row and its Item beside its
  manifest at ``showcase/<id>/``; ``items.json`` is ``showcase/items.json``
  for a showcase of that one case.

Nothing here is fetched or encoded; the bytes the descriptors name do not
exist. Run it after a deliberate change to what an Item carries, and commit
the diff with the change::

    .venv/bin/python tests/prepare_stac_fixture.py
"""

from __future__ import annotations

import json
import zlib
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from xuebuild import stac
from xuebuild.grid import GridInfo
from xuebuild.manifest import build_bin_manifest
from xuebuild.metadata import build_metadata
from xuebuild.sources import source_spec

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "stac"

GFS_RUN = datetime(2026, 8, 14, 6, tzinfo=UTC)
GFS_GRID = GridInfo(
    width=1440, height=721, first_longitude=-180.0, first_latitude=90.0, longitude_step=0.25, latitude_step=-0.25
)
HIMAWARI_RUN = datetime(2026, 12, 2, 20, tzinfo=UTC)
HIMAWARI_GRID = GridInfo(
    width=2000, height=1500, first_longitude=100.0, first_latitude=50.0, longitude_step=0.04, latitude_step=-0.04
)
CASE_RUN = datetime(2021, 8, 29, 12, tzinfo=UTC)
CASE_GRID = GridInfo(
    width=501, height=301, first_longitude=-95.01, first_latitude=33.01, longitude_step=0.02, latitude_step=-0.02
)


def encode(payload: Any) -> bytes:
    return (json.dumps(payload, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def crc32(data: bytes) -> str:
    return f"{zlib.crc32(data) & 0xFFFFFFFF:08x}"


def _poster(
    variable: str, run: datetime, offsets: list[int], grid: GridInfo, ids: tuple[str, ...], **kw: Any
) -> dict[str, Any]:
    poster = grid.decimated()
    return {
        "path": f"{variable}.poster.bin",
        "width": poster.width,
        "height": poster.height,
        "byteLength": 48_211,
        "crc32": crc32(variable.encode()),
        "metadataJson": json.dumps(build_metadata(run, offsets, poster, "quality", ids, **kw)),
    }


def gfs_manifest() -> dict[str, Any]:
    hours = [0, 1, 2, 3, 6]
    grid = GFS_GRID.metadata()
    half = GFS_GRID.decimated()
    shared_half = {"path": "bundles.half.zarr", "byteLength": 3_021_344, "crc32": "3b1db02c"}
    bundles = [
        {
            "variable": "tmp2m",
            "grid": grid,
            "zarr": {"path": "bundles.zarr", "byteLength": 9_204_117, "crc32": "55535049"},
            "variants": [{"width": half.width, "height": half.height, "bandwidth": 8_488_275, "zarr": shared_half}],
            "series": {"path": "tmp2m.series.zarr", "byteLength": 1_840_233, "crc32": "2f8e2935"},
            "poster": _poster("tmp2m", GFS_RUN, hours, GFS_GRID, ("tmp2m",)),
        },
        {
            "variable": "prate",
            "grid": grid,
            "path": "prate.xue",
            "byteLength": 7_310_002,
            "crc32": "0badf00d",
            "zarr": {"path": "bundles.zarr", "byteLength": 6_100_450, "crc32": "55535049"},
            "variants": [
                {
                    "width": half.width,
                    "height": half.height,
                    "bandwidth": 5_000_001,
                    "path": "prate.half.xue",
                    "byteLength": 2_000_003,
                    "crc32": "feedface",
                    "zarr": {**shared_half, "byteLength": 1_800_120},
                }
            ],
            "poster": _poster("prate", GFS_RUN, hours[1:], GFS_GRID, ("prate",)),
        },
        {
            "variable": "wind10m",
            "grid": grid,
            "path": "wind10m.xue",
            "byteLength": 12_000_000,
            "crc32": "deadbeef",
            "poster": _poster("wind10m", GFS_RUN, hours, GFS_GRID, ("ugrd10m", "vgrd10m")),
        },
    ]
    source = source_spec("gfs")
    return build_bin_manifest(
        GFS_RUN,
        bundles=bundles,
        expected_hours=6,
        model=source.manifest_model,
        product=source.product,
        columns={"path": "columns.zarr", "byteLength": 22_000_000, "crc32": "c0105eed"},
    )


def himawari_manifest() -> dict[str, Any]:
    source = source_spec("himawari")
    offsets = list(range(12))  # two hours of ten-minute frames
    half = HIMAWARI_GRID.decimated()

    def segments(name: str, size: int) -> dict[str, Any]:
        stores = [
            {
                "path": f"../../himawari.segments/{start}/{digest}/{name}",
                "byteLength": size,
                "crc32": crc32(f"{start}{name}".encode()),
            }
            for start, digest in (("202612022000", "0a1b2c3d"), ("202612022100", "4e5f6a7b"))
        ]
        return {"byteLength": size * len(stores), "segments": stores}

    bundles = [
        {
            "variable": "ir104",
            "grid": HIMAWARI_GRID.metadata(),
            "zarr": segments("bundles.zarr", 4_000_000),
            "variants": [
                {
                    "width": half.width,
                    "height": half.height,
                    "bandwidth": 2_400_000,
                    "zarr": segments("bundles.half.zarr", 1_000_000),
                }
            ],
            "poster": _poster(
                "ir104", HIMAWARI_RUN, offsets, HIMAWARI_GRID, ("ir104",), source=source, unit_seconds=600
            ),
        }
    ]
    return build_bin_manifest(
        HIMAWARI_RUN,
        bundles=bundles,
        expected_hours=2,
        model=source.manifest_model,
        product=source.product,
        require_core_variables=False,
    )


def case_manifest() -> dict[str, Any]:
    source = source_spec("mrms")
    offsets = list(range(0, 361, 60))  # twelve hours, a frame every two hours, in two-minute units
    bundles = [
        {
            "variable": "cref",
            "grid": CASE_GRID.metadata(),
            "zarr": {"path": "bundles.zarr", "byteLength": 2_400_000, "crc32": "760cef95"},
            "poster": _poster("cref", CASE_RUN, offsets, CASE_GRID, ("cref",), source=source, unit_seconds=120),
        }
    ]
    return build_bin_manifest(
        CASE_RUN,
        bundles=bundles,
        expected_hours=12,
        model=source.manifest_model,
        product=source.product,
        require_core_variables=False,
    )


def case_row(manifest_bytes: bytes) -> dict[str, Any]:
    """The row ``showcase.py`` would write for the case, with every block
    the shell reads."""
    source = source_spec("mrms")
    return {
        "id": "ida-2021",
        "title": {"en": "Hurricane Ida on radar", "zh": "雷达上的飓风艾达"},
        "summary": {"en": "Ida's eyewall comes ashore at Port Fourchon.", "zh": "艾达的眼墙在福雄港登陆。"},
        "modelId": "mrms",
        "model": source.manifest_model,
        "product": source.product,
        "run": "2021082912",
        "runTime": "2021-08-29T12:00:00Z",
        "forecastHours": 12,
        "bbox": [-95.0, 27.0, -85.0, 33.0],
        "dataBbox": [-95.01, 27.01, -84.99, 33.01],
        "grid": {"width": CASE_GRID.width, "height": CASE_GRID.height},
        "variables": ["cref"],
        "defaultVariable": "cref",
        "manifestPath": "showcase/ida-2021/manifest.json",
        "manifestCrc32": crc32(manifest_bytes),
        "byteLength": 2_400_000,
        "eventTime": "2021-08-29T16:55:00Z",
        "timeZone": "America/Chicago",
        "tags": ["hurricane", "radar"],
        "credit": "NOAA MRMS",
        "view": {"center": [-90.2, 29.4], "zoom": 6.5, "pitch": 30, "bearing": 10},
        "markers": [
            {
                "id": "port-fourchon",
                "kind": "place",
                "lon": -90.2,
                "lat": 29.11,
                "label": {"en": "Port Fourchon", "zh": "福雄港"},
                "note": {"en": "Landfall.", "zh": "登陆点。"},
                "sources": [{"title": "NHC report", "url": "https://www.nhc.noaa.gov/data/tcr/AL092021_Ida.pdf"}],
            }
        ],
    }


def fixtures() -> dict[str, bytes]:
    """Every fixture file by name, as this script writes it."""
    files: dict[str, bytes] = {}
    for name, manifest, run_dir, source in (
        ("gfs", gfs_manifest(), "gfs.2026081406", "gfs"),
        ("himawari", himawari_manifest(), "himawari.2026120220/2210", "himawari"),
    ):
        manifest_bytes = encode(manifest)
        item = stac.run_item(
            manifest,
            crc32(manifest_bytes),
            source=source_spec(source),
            manifest_relative_path=f"{run_dir}/manifest.json",
        )
        files[f"{name}.manifest.json"] = manifest_bytes
        files[f"{name}.item.json"] = encode(stac.relocate_item(item, from_dir=run_dir, to_dir=source))
    manifest = case_manifest()
    manifest_bytes = encode(manifest)
    row = case_row(manifest_bytes)
    item = stac.case_item(row, manifest, crc32(manifest_bytes))
    files["case.manifest.json"] = manifest_bytes
    files["case.row.json"] = encode(row)
    files["case.item.json"] = encode(item)
    files["items.json"] = encode(stac.showcase_item_collection([(f"{row['id']}/item.json", item)]))
    return files


def main() -> None:
    FIXTURES.mkdir(parents=True, exist_ok=True)
    for name, data in fixtures().items():
        (FIXTURES / name).write_bytes(data)
        print(f"wrote tests/fixtures/stac/{name} ({len(data)} bytes)")


if __name__ == "__main__":
    main()
