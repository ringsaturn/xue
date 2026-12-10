"""The ECMWF open data service: an object per forecast hour and stream with
an ``.index`` sidecar, on three mirrors."""

from __future__ import annotations

import functools
import logging
from collections.abc import Callable
from dataclasses import dataclass

from .. import http
from ..errors import DownloadError
from ..idx import ByteRange, ecmwf_ensemble_selector, ecmwf_field_byte_range, ecmwf_level_selector
from ..model import GfsRun
from ..sources import SourceSpec
from ..variables import VARIABLES
from .shared import frame_variable_ids

LOG = logging.getLogger(__name__)

ECMWF_FRAME_ATTEMPTS = 3


# The ECMWF open data stream one companion family is read from: the wave
# model's output sits beside the atmosphere's ``oper`` stream under its own
# directory, one file and one ``.index`` per step on the same 0.25° grid
# and axis.
ECMWF_COMPANION_STREAMS: dict[str, str] = {"wave": "wave"}
# The family read from the ensemble's products (``enfo`` stream, ``ep``
# type): not one object per step but two per cycle, each holding every
# step's means, spreads and probabilities over its part of the range, written
# only for the 00 and 12 cycles once the ensemble has run to its horizon.
ECMWF_ENSEMBLE_PRODUCTS_FAMILY = "ep"
# The last hour of each ensemble products object, which names it. The second
# starts where the first ends: ``240h`` holds the steps to 240 and ``360h``
# those from 246 on alone, a probability's step being the end of its window.
ECMWF_ENSEMBLE_PRODUCTS_HORIZONS: tuple[int, ...] = (240, 360)


@dataclass(frozen=True)
class EcmwfOpenData:
    """Where one source sits on the ECMWF open data service
    (``<date>/<cycle>z/<directory>/<resolution>/<stream>/``)."""

    directory: str
    """The model directory: ``ifs`` or ``aifs-single``."""
    resolution: str
    """``0p25`` or ``0p1``."""
    split: bool
    """Whether the ``oper`` stream is two objects, ``-sfc`` (every surface
    and soil record) and ``-pl`` (the pressure levels), and the ``wave``
    stream one object suffixed ``-sfc``; a combined stream is one object
    with no suffix."""
    short_cycle_hours: int | None
    """The last hour the 06 and 18 cycles reach, or None when every cycle
    reaches the published axis."""


# The sources served by the ECMWF open data service: the IFS at both of its
# published resolutions and the data-driven AIFS Single share the mirrors,
# the ``.index`` shape, the CCSDS packing and the two streams, and are
# fetched by one path. The 0.1° IFS objects (published since the 2026-10-20
# 06z cycle) carry the same records as the 0.25° ones, split by level type,
# and land about two hours later.
ECMWF_OPEN_DATA_MODELS: dict[str, EcmwfOpenData] = {
    "ecmwf": EcmwfOpenData("ifs", "0p25", False, 90),
    "aifs": EcmwfOpenData("aifs-single", "0p25", False, None),
    "ifs": EcmwfOpenData("ifs", "0p1", True, 144),
}


def ecmwf_open_data(model: str) -> EcmwfOpenData:
    """Where ``model`` sits on the service, or a :class:`DownloadError` for
    a source it does not carry."""
    try:
        return ECMWF_OPEN_DATA_MODELS[model]
    except KeyError:
        raise DownloadError(f"{model} is not served by the ECMWF open data service") from None


def ecmwf_object_url(
    run: GfsRun,
    forecast_hour: int,
    *,
    base_url: str | None = None,
    stream: str = "oper",
    model: str = "ecmwf",
    part: str | None = None,
) -> str:
    """ECMWF open data with an unpadded ``-{h}h-`` step in the object name:
    the ``oper`` atmosphere by default, or a companion family's stream, of
    the IFS by default or of another source the service carries
    (:data:`ECMWF_OPEN_DATA_MODELS`). On a split source the ``oper`` stream
    is named with its ``part`` (``sfc`` or ``pl``, required) and any other
    stream is its one ``-sfc`` object; a combined source takes no part."""
    service = ecmwf_open_data(model)
    if service.split:
        if stream == "oper":
            if part not in ("sfc", "pl"):
                raise DownloadError(f"{model} {stream} objects are split: name the part, sfc or pl")
            suffix = f"-{part}"
        else:
            if part not in (None, "sfc"):
                raise DownloadError(f"{model} {stream} is one -sfc object, not a {part} part")
            suffix = "-sfc"
    elif part is not None:
        raise DownloadError(f"{model} {stream} is one object with no {part} part")
    else:
        suffix = ""
    filename = f"{run.date}{run.cycle}0000-{forecast_hour}h-{stream}-fc{suffix}.grib2"
    base = (base_url or http.ECMWF_BASE_URLS[0]).rstrip("/")
    return f"{base}/{run.date}/{run.cycle}z/{service.directory}/{service.resolution}/{stream}/{filename}"


def ecmwf_object_part(variable_id: str) -> str:
    """The ``oper`` object of a split source that carries one variable:
    ``pl`` for a pressure-level record, ``sfc`` for every other, the soil
    layers (``levtype`` ``sol``) included."""
    levtype, _ = ecmwf_level_selector(VARIABLES[variable_id])
    return "pl" if levtype == "pl" else "sfc"


def ecmwf_ensemble_products_url(
    run: GfsRun, forecast_hour: int, *, base_url: str | None = None, model: str = "ecmwf"
) -> str:
    """The ensemble products object of one cycle on one mirror that holds
    ``forecast_hour`` (``<cycle>0000-<horizon>h-enfo-ep.grib2``, the horizon
    one of :data:`ECMWF_ENSEMBLE_PRODUCTS_HORIZONS`), beside the ensemble's
    members under the source's directory and resolution: the means, spreads
    and probabilities ECMWF disseminates."""
    service = ecmwf_open_data(model)
    if service.split:
        raise DownloadError(f"{model} has no ensemble products object at {service.resolution}")
    horizon = next((last for last in ECMWF_ENSEMBLE_PRODUCTS_HORIZONS if forecast_hour <= last), None)
    if horizon is None:
        raise DownloadError(f"{model} has no ensemble products at f{forecast_hour:03d}")
    filename = f"{run.date}{run.cycle}0000-{horizon}h-enfo-ep.grib2"
    base = (base_url or http.ECMWF_BASE_URLS[0]).rstrip("/")
    return f"{base}/{run.date}/{run.cycle}z/{service.directory}/{service.resolution}/enfo/{filename}"


def ecmwf_companion_object_url(
    run: GfsRun, forecast_hour: int, family: str, *, base_url: str | None = None, model: str = "ecmwf"
) -> str:
    """The object one companion family of an ECMWF open data source
    publishes for one forecast hour, on one mirror: for the ensemble
    products family, the one of the cycle's objects whose range holds the
    hour."""
    if family == ECMWF_ENSEMBLE_PRODUCTS_FAMILY:
        return ecmwf_ensemble_products_url(run, forecast_hour, base_url=base_url, model=model)
    try:
        stream = ECMWF_COMPANION_STREAMS[family]
    except KeyError:
        raise DownloadError(f"unknown ECMWF companion file family: {family}") from None
    return ecmwf_object_url(run, forecast_hour, base_url=base_url, stream=stream, model=model)


def ecmwf_run_is_complete(spec: SourceSpec, run: GfsRun, hours: int, exists: Callable[[str], bool]) -> bool:
    # Both ends of every object a frame touches, on one mirror: the wave
    # stream lands on its own schedule, and so does each part of a split
    # stream, and a run is complete only when all of them are there.
    model = spec.id
    label = spec.manifest_model
    parts: tuple[str | None, ...] = ("sfc", "pl") if ecmwf_open_data(model).split else (None,)
    transient_error: DownloadError | None = None
    for base_url in http.ECMWF_BASE_URLS:
        urls = [
            ecmwf_object_url(run, hour, base_url=base_url, model=model, part=part)
            for part in parts
            for hour in (0, hours)
        ]
        for companion in spec.companion_files:
            urls += [
                ecmwf_companion_object_url(run, hour, companion.id, base_url=base_url, model=model)
                for hour in (0, hours)
            ]
        # Both ends can fall in one ensemble products object, probed once.
        urls = list(dict.fromkeys(urls))
        try:
            if all(exists(url) for url in urls):
                return True
        except DownloadError as exc:
            transient_error = exc
            LOG.warning("could not probe %s mirror %s: %s", label, base_url, exc)
    if transient_error is not None:
        raise DownloadError(f"could not establish whether {label} run {run.id} is complete") from transient_error
    return False


def _ecmwf_record_object(run: GfsRun, forecast_hour: int, spec: SourceSpec, variable_id: str, base_url: str) -> str:
    """The object of one mirror that carries one variable of a frame: a
    companion family's stream, or the ``oper`` stream — the part of it the
    record's level type selects when the source's objects are split."""
    companion = spec.companion_of(variable_id)
    if companion is not None:
        return ecmwf_companion_object_url(run, forecast_hour, companion.id, base_url=base_url, model=spec.id)
    part = ecmwf_object_part(variable_id) if ECMWF_OPEN_DATA_MODELS[spec.id].split else None
    return ecmwf_object_url(run, forecast_hour, base_url=base_url, model=spec.id, part=part)


@functools.lru_cache(maxsize=4)
def _ecmwf_products_index_text(index_url: str) -> str:
    return http.fetch_text(index_url)


def _ecmwf_index_text(object_url: str) -> str:
    """The ``.index`` of one object. An ensemble products object serves
    many frames of the cycle, so its index (some 300 kB) is read once per
    process rather than once per frame; a per-step object's is read by its
    one frame."""
    index_url = object_url.removesuffix(".grib2") + ".index"
    if object_url.endswith("-enfo-ep.grib2"):
        return _ecmwf_products_index_text(index_url)
    return http.fetch_text(index_url)


def _download_ecmwf_records(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, variable_ids: tuple[str, ...], base_url: str
) -> bytes:
    """The requested records of one frame from one mirror, in the order
    given: each located through the ``.index`` sidecar of the object that
    carries it — loaded once per object, however many records it serves
    — and fetched as a byte range."""
    indexes: dict[str, str] = {}
    located: list[tuple[str, ByteRange]] = []
    for variable_id in variable_ids:
        url = _ecmwf_record_object(run, forecast_hour, spec, variable_id, base_url)
        if url not in indexes:
            indexes[url] = _ecmwf_index_text(url)
        variable = VARIABLES[variable_id]
        levtype, levelist = ecmwf_level_selector(variable)
        record_type, step = ecmwf_ensemble_selector(variable, forecast_hour)
        located.append(
            (
                url,
                ecmwf_field_byte_range(
                    indexes[url],
                    variable.ecmwf_param,
                    levtype=levtype,
                    levelist=levelist,
                    alternate_params=variable.ecmwf_alternate_params,
                    record_type=record_type,
                    step=step,
                ),
            )
        )
    return b"".join(http.fetch_range(url, byte_range) for url, byte_range in located)


def download_ecmwf_payload(
    run: GfsRun, forecast_hour: int, spec: SourceSpec, input_ids: tuple[str, ...] | None = None
) -> bytes:
    """One frame's GRIB from the first mirror that serves the whole of it,
    the records in the source's input order whichever object each comes
    from — so a frame narrowed to one family's or one level type's
    variables touches only that object, as on the NOAA side."""
    errors: list[str] = []
    wanted = frame_variable_ids(spec, forecast_hour, input_ids)
    for base_url in http.ECMWF_BASE_URLS:
        try:
            # Index offsets are scoped to a particular replica. Restart the
            # whole frame on the next mirror if any range request fails.
            return _download_ecmwf_records(run, forecast_hour, spec, wanted, base_url)
        except DownloadError as exc:
            errors.append(f"{base_url}: {exc}")
            LOG.warning(
                "%s mirror failed for f%03d, switching source: %s",
                spec.manifest_model,
                forecast_hour,
                base_url,
            )
    raise DownloadError(
        f"all {spec.manifest_model} mirrors failed for run {run.id} f{forecast_hour:03d}: " + "; ".join(errors)
    )
