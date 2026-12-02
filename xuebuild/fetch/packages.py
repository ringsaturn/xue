"""Whole multi-step packages, downloaded before the frames are cut out of
them: Météo-France's ARPEGE and JMA's GSM off GISC Tokyo."""

from __future__ import annotations

import logging
import os
import shutil
import tempfile
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from typing import Any

from .. import http
from ..errors import ConversionError, DownloadError
from ..idx import ByteRange
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from .shared import frame_variable_ids

LOG = logging.getLogger(__name__)

# Météo-France's model packages on data.gouv.fr sit on an OVH S3 bucket that
# answers HEAD and Range. Override with XUE_METEOFRANCE_BASE_URL.
METEOFRANCE_BASE_URL = os.environ.get(
    "XUE_METEOFRANCE_BASE_URL", "https://meteofrance-pnt.s3.rbx.io.cloud.ovh.net"
).rstrip("/")
# The step ranges ARPEGE's 0.25° surface package (``SP1``) is cut into, one
# object each, bounds inclusive. The third holds 51 to 72 (three-hourly
# steps) though its name says 49.
ARPEGE_PACKAGES: tuple[tuple[int, int], ...] = ((0, 24), (25, 48), (49, 72), (73, 102))
# The packages are kept under the run's raw directory in a directory of
# their own, which the converter's listing of the frames does not descend.
ARPEGE_PACKAGE_DIRNAME = "SP1"
# The terrain is not in ``SP1``: the second surface package's first object
# (``SP2``, 0–24 hours) writes it once, at the analysis. It is one record of
# hundreds in a 400 MB object, so the fetch reads it by Range, walking the
# messages' heads; a head this long reaches the product definition section
# of a message on the regular latitude/longitude grid.
ARPEGE_STATIC_PACKAGE = "SP2"
ARPEGE_HEAD_BYTES = 512
# GISC Tokyo's open directory of JMA's WMO-exchanged products. It answers
# HEAD with the length and keeps the last five days. Override with
# XUE_JMA_GISC_BASE_URL.
JMA_GISC_BASE_URL = os.environ.get("XUE_JMA_GISC_BASE_URL", "https://www.wis-jma.go.jp/d/o/RJTD").rstrip("/")
# The two objects a GSM 1.25° cycle is cut into, bounds inclusive in hours,
# with the ``FDddhh-ddhh`` (days and hours) range their names carry. The
# second exists for the 00Z and 12Z cycles alone.
GSM_PACKAGES: tuple[tuple[int, int], ...] = ((0, 132), (144, 264))
GSM_PACKAGE_DIRNAME = "packages"


def arpege_package(forecast_hour: int) -> tuple[int, int]:
    """The step range of the ARPEGE package that carries one forecast hour."""
    for first, last in ARPEGE_PACKAGES:
        if first <= forecast_hour <= last:
            return first, last
    raise DownloadError(f"ARPEGE publishes no step {forecast_hour}")


def arpege_package_name(run: GfsRun, package: tuple[int, int], kind: str = ARPEGE_PACKAGE_DIRNAME) -> str:
    first, last = package
    stamp = run.time.strftime("%Y-%m-%dT%H:%M:%SZ")
    return f"arpege__025__{kind}__{first:03d}H{last:03d}H__{stamp}.grib2"


def arpege_package_url(run: GfsRun, package: tuple[int, int], kind: str = ARPEGE_PACKAGE_DIRNAME) -> str:
    """The ARPEGE 0.25° surface package object of one step range, of the
    package ``kind`` (``SP1``, or ``SP2`` for the terrain)."""
    stamp = run.time.strftime("%Y-%m-%dT%H:%M:%SZ")
    return f"{METEOFRANCE_BASE_URL}/pnt/{stamp}/arpege/025/{kind}/{arpege_package_name(run, package, kind)}"


def gsm_package(forecast_hour: int) -> tuple[int, int]:
    """The step range of the GSM object that carries one forecast hour."""
    for first, last in GSM_PACKAGES:
        if first <= forecast_hour <= last:
            return first, last
    raise DownloadError(f"GSM publishes no step {forecast_hour}")


def gsm_package_name(run: GfsRun, package: tuple[int, int]) -> str:
    first, last = package
    stamp = run.time.strftime("%Y%m%d%H%M%S")
    span = f"FD{first // 24:02d}{first % 24:02d}-{last // 24:02d}{last % 24:02d}"
    return f"W_jp-JMA-tokyo,MODEL,JMA+gsm+gpv,C_RJTD_{stamp}_GSM_GPV_Rgl_Gll1p25deg_L-all_{span}_grib2.bin"


def gsm_package_url(run: GfsRun, package: tuple[int, int]) -> str:
    """The GSM 1.25° global object of one step range on GISC Tokyo."""
    return (
        f"{JMA_GISC_BASE_URL}/GRIB/Global_Spectral_Model/Latitude_Longitude/1.25_1.25/"
        f"90.0_-90.0_0.0_358.75/Upper_air_layers/{run.time:%Y%m%d}/{run.time:%H%M%S}/"
        f"{gsm_package_name(run, package)}"
    )


def arpege_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # A package object appears whole once written: every package the
    # axis reaches must be there, and the one the terrain is read from.
    packages = dict.fromkeys(arpege_package(hour) for hour in spec.forecast_hours(hours))
    urls = [arpege_package_url(run, package) for package in packages]
    if any(VARIABLES[variable_id].static for variable_id in spec.input_variable_ids):
        urls.append(arpege_package_url(run, ARPEGE_PACKAGES[0], ARPEGE_STATIC_PACKAGE))
    return all(exists(url) for url in urls)


def gsm_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # Each object appears whole once written: every one the axis reaches
    # must be there.
    packages = dict.fromkeys(gsm_package(hour) for hour in spec.forecast_hours(hours))
    return all(exists(gsm_package_url(run, package)) for package in packages)


def _download_arpege_package(run: GfsRun, package: tuple[int, int], destination: Path, *, force: bool) -> Path:
    """One ARPEGE package on disk."""
    url = arpege_package_url(run, package)
    path = destination / ARPEGE_PACKAGE_DIRNAME / arpege_package_name(run, package)
    return _download_package(url, path, "ARPEGE", force=force)


def _download_package(url: str, path: Path, label: str, *, force: bool) -> Path:
    """One multi-field package object on disk, streamed to a ``.part`` file
    and renamed once its length is the object's: a package is a hundred
    megabytes or more, every field of a range of steps, with no index to
    read a record by."""
    expected = http.remote_length(url)
    if expected is None:
        raise DownloadError(f"{label} package is not on the server: {url}")
    if path.exists() and not force and path.stat().st_size == expected:
        LOG.info("reusing %s package %s", label, path)
        return path
    LOG.info("downloading %s package %s (%d MB)", label, url, expected // 1_000_000)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".part")

    def consume(response: Any) -> None:
        status = getattr(response, "status", None)
        if status != 200:
            raise DownloadError(f"expected HTTP 200 for {url}, received {status}")
        # Opened per attempt, so a retried body starts the file afresh.
        with temporary.open("wb") as handle:
            shutil.copyfileobj(response, handle, 1 << 22)

    # A package runs to hundreds of MB, so a body cut off minutes into the
    # download must still be inside the retry budget.
    http.request(url, timeout=120, max_elapsed=600, consume=consume)
    if temporary.stat().st_size != expected:
        size = temporary.stat().st_size
        temporary.unlink()
        raise DownloadError(f"{label} package {url} arrived {size} bytes long, not {expected}")
    temporary.replace(path)
    return path


def _package_records(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, variable_ids: tuple[str, ...], package: Path
) -> list[bytes]:
    """The records of ``variable_ids`` valid at one step, cut out of the
    package that carries the step by their GRIB2 identities, in the order
    given: exactly one record each."""
    from .. import grib2

    valid = run.time + timedelta(hours=forecast_hour)
    messages = list(zip(grib2.index_messages(package), grib2.message_spans(package)))
    records: list[bytes] = []
    with package.open("rb") as handle:
        for variable_id in variable_ids:
            variable = VARIABLES[variable_id]
            found = [
                span
                for message, span in messages
                if message.valid_time == valid and grib2.matches_variable(variable, message)
            ]
            if len(found) != 1:
                raise DownloadError(
                    f"expected one {variable_id} record at f{forecast_hour:03d} in {package.name}, found {len(found)}"
                )
            offset, length = found[0]
            handle.seek(offset)
            records.append(handle.read(length))
    return records


def _arpege_static_record(run: GfsRun, variable_id: str) -> bytes:
    """The one record of a static field (the terrain) in the cycle's first
    ``SP2`` package, found by walking the object's messages a head at a
    time over Range and then read whole: the package is hundreds of
    megabytes and the record well under one."""
    from .. import grib2

    url = arpege_package_url(run, ARPEGE_PACKAGES[0], ARPEGE_STATIC_PACKAGE)
    size = http.remote_length(url)
    if size is None:
        raise DownloadError(f"ARPEGE package is not on the bucket: {url}")
    variable = VARIABLES[variable_id]
    offset = 0
    while offset < size:
        head = http.fetch_range(url, ByteRange(offset, min(offset + ARPEGE_HEAD_BYTES, size) - 1))
        try:
            length, message = grib2.message_head(head, url)
        except ConversionError as exc:
            raise DownloadError(f"could not index the ARPEGE package {url}: {exc}") from exc
        if length < 20 or offset + length > size:
            raise DownloadError(f"GRIB2 message length is out of bounds at offset {offset} in {url}")
        if grib2.matches_variable(variable, message):
            return http.fetch_range(url, ByteRange(offset, offset + length - 1))
        offset += length
    raise DownloadError(f"no {variable_id} record in {url}")


def download_arpege_payload(
    run: GfsRun,
    forecast_hour: int,
    spec: SourceSpec,
    destination: Path,
    input_ids: tuple[str, ...] | None = None,
) -> bytes:
    """One ARPEGE frame from the packages :func:`fetch_arpege_packages`
    left in ``destination``, in the source's input order. The package
    writes no precipitation total at the analysis; the run total there is
    zero by definition, so the frame takes the first step's record
    restamped to the analysis with every value zero
    (:func:`~xuebuild.eccodescli.zero_accumulation_at_analysis`), the record
    the converter differences the first step against. A static field is
    not in the packages at all (:func:`_arpege_static_record`)."""
    from ..eccodescli import zero_accumulation_at_analysis

    wanted = frame_variable_ids(spec, forecast_hour, input_ids)
    package = destination / ARPEGE_PACKAGE_DIRNAME / arpege_package_name(run, arpege_package(forecast_hour))
    accumulated = {"tp"} if forecast_hour == 0 and spec.accumulated_precipitation else set()
    static = {variable_id for variable_id in wanted if VARIABLES[variable_id].static}
    present = tuple(variable_id for variable_id in wanted if variable_id not in accumulated | static)
    by_id = dict(zip(present, _package_records(run, forecast_hour, spec, present, package))) if present else {}
    for variable_id in static:
        by_id[variable_id] = _arpege_static_record(run, variable_id)
    for variable_id in accumulated & set(wanted):
        (first_step,) = _package_records(run, 1, spec, (variable_id,), package)
        with tempfile.TemporaryDirectory(prefix="xue-arpege-") as scratch:
            source = Path(scratch) / "step.grib2"
            zeroed = Path(scratch) / "analysis.grib2"
            source.write_bytes(first_step)
            try:
                zero_accumulation_at_analysis(source, zeroed)
            except Exception as exc:
                raise DownloadError(f"could not write the ARPEGE {variable_id} analysis record: {exc}") from exc
            by_id[variable_id] = zeroed.read_bytes()
    return b"".join(by_id[variable_id] for variable_id in wanted)


def fetch_arpege_packages(run: GfsRun, forecast_hours: list[int], destination: Path, *, force: bool) -> None:
    """Every package the frames to cut reach, downloaded side by side."""
    packages = list(dict.fromkeys(arpege_package(hour) for hour in forecast_hours))
    with ThreadPoolExecutor(max_workers=len(packages)) as executor:
        list(executor.map(lambda package: _download_arpege_package(run, package, destination, force=force), packages))


def _gsm_package_path(run: GfsRun, package: tuple[int, int], destination: Path) -> Path:
    return destination / GSM_PACKAGE_DIRNAME / gsm_package_name(run, package)


def _gsm_fields_path(run: GfsRun, package: tuple[int, int], destination: Path) -> Path:
    """The package rewritten one message per field
    (:func:`~xuebuild.grib2.split_fields`), which the frames are cut from."""
    path = _gsm_package_path(run, package, destination)
    return path.with_name(path.name + ".fields.grib2")


def _fetch_gsm_package(run: GfsRun, package: tuple[int, int], destination: Path, *, force: bool) -> None:
    from .. import grib2

    path = _gsm_package_path(run, package, destination)
    fields = _gsm_fields_path(run, package, destination)
    _download_package(gsm_package_url(run, package), path, "GSM", force=force)
    if fields.exists() and not force and fields.stat().st_mtime >= path.stat().st_mtime:
        return
    temporary = fields.with_suffix(".part")
    try:
        count = grib2.split_fields(path, temporary)
    except ConversionError as exc:
        raise DownloadError(f"could not split the GSM package {path.name}: {exc}") from exc
    temporary.replace(fields)
    LOG.info("split GSM package %s into %d fields", path.name, count)


def fetch_gsm_packages(run: GfsRun, forecast_hours: list[int], destination: Path, *, force: bool) -> None:
    """Every GSM object the frames to cut reach, downloaded side by side
    and split one message per field: JMA writes each as a single message
    of thousands of fields."""
    packages = list(dict.fromkeys(gsm_package(hour) for hour in forecast_hours))
    with ThreadPoolExecutor(max_workers=len(packages)) as executor:
        list(executor.map(lambda package: _fetch_gsm_package(run, package, destination, force=force), packages))


def download_gsm_payload(
    run: GfsRun,
    forecast_hour: int,
    spec: SourceSpec,
    destination: Path,
    input_ids: tuple[str, ...] | None = None,
) -> bytes:
    """One GSM frame from the objects :func:`fetch_gsm_packages` left in
    ``destination``, in the source's input order. The objects write no
    precipitation total at the analysis; the run total there is zero by
    definition, so the frame takes the first step's record restamped to the
    analysis with every value zero
    (:func:`~xuebuild.grib2.zero_accumulation_at_analysis`), the record the
    converter differences the first step against."""
    from .. import grib2

    wanted = frame_variable_ids(spec, forecast_hour, input_ids)
    fields = _gsm_fields_path(run, gsm_package(forecast_hour), destination)
    accumulated = {"tp"} & set(wanted) if forecast_hour == 0 and spec.accumulated_precipitation else set()
    present = tuple(variable_id for variable_id in wanted if variable_id not in accumulated)
    by_id = dict(zip(present, _package_records(run, forecast_hour, spec, present, fields)))
    first_step = spec.steps[0][1]
    for variable_id in accumulated:
        (record,) = _package_records(run, first_step, spec, (variable_id,), fields)
        try:
            by_id[variable_id] = grib2.zero_accumulation_at_analysis(record, f"{fields.name} f{first_step:03d}")
        except ConversionError as exc:
            raise DownloadError(f"could not write the GSM {variable_id} analysis record: {exc}") from exc
    return b"".join(by_id[variable_id] for variable_id in wanted)
