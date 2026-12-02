"""Every request to an upstream goes through :func:`request`: a retry of
transient failures (the open and, through ``consume``, the body read) on a
bounded budget, with ECMWF's mirrors paced and given a longer one.
:func:`get_ok`, :func:`fetch_text`, :func:`fetch_range`,
:func:`remote_exists` and :func:`remote_length` are the shapes of it the
bucket readers use.

:func:`get` is the one way a point-product adapter asks an upstream for a
file: a custom User-Agent naming the project and how to reach it
(api.weather.gov refuses requests without one), a polite pause between
requests, and a 404 told apart from a failure — a retention running out, or
an hour not posted yet, is an answer, not an error. ``modified_since`` adds
``If-Modified-Since`` and a 304 is an answer too; ``compressed`` asks for
gzip on the wire and hands the body back decompressed."""

from __future__ import annotations

import gzip
import http.client
import logging
import os
import random
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import TYPE_CHECKING, Any

from . import __version__
from .errors import DownloadError

if TYPE_CHECKING:
    from .idx import ByteRange

LOG = logging.getLogger(__name__)

ECMWF_BASE_URLS = tuple(
    url.strip().rstrip("/")
    for url in os.environ.get(
        "XUE_ECMWF_BASE_URLS",
        ",".join(
            (
                "https://storage.googleapis.com/ecmwf-open-data",
                "https://ecmwf-forecasts.s3.eu-central-1.amazonaws.com",
                "https://data.ecmwf.int/forecasts",
            )
        ),
    ).split(",")
    if url.strip()
)
if not ECMWF_BASE_URLS:
    raise ValueError("XUE_ECMWF_BASE_URLS must contain at least one URL")
ECMWF_REQUEST_INTERVAL = float(os.environ.get("XUE_ECMWF_REQUEST_INTERVAL", "0.75"))
# Mirrors that answer bursts without throttling, so the pacing below does not
# apply to them. Google's copy took the whole 22-record set of eight frames
# four frames at a time — 184 range requests in one burst — with every
# response a 206; the S3 bucket and data.ecmwf.int are
# the ones that answer 503 Slow Down, and stay paced.
ECMWF_UNPACED_BASE_URLS = tuple(
    url.strip().rstrip("/")
    for url in os.environ.get("XUE_ECMWF_UNPACED_BASE_URLS", "https://storage.googleapis.com/ecmwf-open-data").split(
        ","
    )
    if url.strip()
)
CONTENT_RANGE_RE = re.compile(r"^bytes (\d+)-(\d+)/(\d+|\*)$")
USER_AGENT = "xue/0.1 (+https://registry.opendata.aws/noaa-gfs-bdp-pds/)"
_ECMWF_PACING_LOCK = threading.Lock()
_ECMWF_NEXT_REQUEST_AT = 0.0


def _is_ecmwf_url(url: str) -> bool:
    return any(url == base or url.startswith(base + "/") for base in ECMWF_BASE_URLS)


def _is_paced_url(url: str) -> bool:
    """Whether a request to ``url`` must wait its turn: an ECMWF mirror that
    is not on the unpaced list."""
    if not _is_ecmwf_url(url):
        return False
    return not any(url == base or url.startswith(base + "/") for base in ECMWF_UNPACED_BASE_URLS)


def _pace_ecmwf_request(url: str) -> None:
    global _ECMWF_NEXT_REQUEST_AT
    if not _is_paced_url(url) or ECMWF_REQUEST_INTERVAL <= 0:
        return
    with _ECMWF_PACING_LOCK:
        now = time.monotonic()
        delay = max(0.0, _ECMWF_NEXT_REQUEST_AT - now)
        if delay:
            time.sleep(delay)
        _ECMWF_NEXT_REQUEST_AT = time.monotonic() + ECMWF_REQUEST_INTERVAL


def _retry_after_seconds(error: Exception) -> float | None:
    if not isinstance(error, urllib.error.HTTPError):
        return None
    value = error.headers.get("Retry-After") if error.headers else None
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        try:
            retry_at = parsedate_to_datetime(value)
            if retry_at.tzinfo is None:
                retry_at = retry_at.replace(tzinfo=UTC)
            return max(0.0, (retry_at - datetime.now(UTC)).total_seconds())
        except TypeError, ValueError, OverflowError:
            return None


def http_error_code(error: BaseException) -> int | None:
    current: BaseException | None = error
    while current is not None:
        if isinstance(current, urllib.error.HTTPError):
            return current.code
        current = current.__cause__
    return None


def request(
    url: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    attempts: int | None = None,
    timeout: float = 30,
    max_elapsed: float | None = None,
    opener: Callable[..., object] = urllib.request.urlopen,
    consume: Callable[[Any], Any] | None = None,
) -> Any:
    """Open ``url``, retrying transient failures, and return the response;
    with ``consume``, return ``consume(response)`` instead. A body can stall
    or be cut off long after the status line arrived, so a reader goes in
    ``consume``: its read is retried with the open, on the same budget."""
    is_ecmwf = _is_ecmwf_url(url)
    attempts = attempts or (4 if is_ecmwf else 6)
    max_elapsed = max_elapsed or (180 if is_ecmwf else 60)
    base_delay = 10.0 if is_ecmwf else 0.5
    max_delay = 60.0 if is_ecmwf else 8.0
    request_headers = {"User-Agent": USER_AGENT, **(headers or {})}
    prepared = urllib.request.Request(url, method=method, headers=request_headers)
    last_error: Exception | None = None
    started = time.monotonic()
    for attempt in range(attempts):
        if attempt and time.monotonic() - started >= max_elapsed:
            break
        try:
            _pace_ecmwf_request(url)
            response = opener(prepared, timeout=timeout)
            if consume is None:
                return response
            with response:  # type: ignore[attr-defined]
                return consume(response)
        except (urllib.error.HTTPError, urllib.error.URLError, http.client.HTTPException, OSError) as exc:
            last_error = exc
            retryable = not isinstance(exc, urllib.error.HTTPError) or exc.code in {
                408,
                429,
                500,
                502,
                503,
                504,
            }
            if not retryable or attempt + 1 == attempts:
                break
            retry_after = _retry_after_seconds(exc)
            delay_cap = min(max_delay, base_delay * (2**attempt))
            delay = retry_after if retry_after is not None else random.uniform(0, delay_cap)
            remaining = max_elapsed - (time.monotonic() - started)
            if remaining <= 0:
                break
            delay = min(delay, remaining)
            LOG.warning("request failed (%s), retrying in %.1fs: %s", exc, delay, url)
            time.sleep(delay)
    raise DownloadError(f"request failed for {url}: {last_error}") from last_error


def remote_exists(url: str) -> bool:
    try:
        response = request(url, method="HEAD", timeout=15)
        with response:
            return getattr(response, "status", None) == 200
    except DownloadError as exc:
        if http_error_code(exc) == 404:
            return False
        raise


def remote_length(url: str) -> int | None:
    """How many bytes of an object the bucket is serving, or None when it
    does not exist or will not say. What tells an object still being
    written from one whose sidecar simply runs ahead of it."""
    try:
        response = request(url, method="HEAD", timeout=15)
    except DownloadError as exc:
        if http_error_code(exc) == 404:
            return None
        raise
    with response:
        if getattr(response, "status", None) != 200:
            return None
        value = getattr(response, "headers", {}).get("Content-Length")
    try:
        return int(value)
    except TypeError, ValueError:
        return None


def _read_response(response: object) -> bytes:
    return response.read()  # type: ignore[attr-defined]


def get_ok(url: str, **options: Any) -> bytes:
    """GET through :func:`request` (``options`` are its retry budget,
    headers and timeout) and return the body of an HTTP 200; any other
    status is a :class:`DownloadError`."""

    def consume(response: object) -> bytes:
        status = getattr(response, "status", None)
        if status != 200:
            raise DownloadError(f"expected HTTP 200 for {url}, received {status}")
        return _read_response(response)

    return request(url, consume=consume, **options)


def fetch_text(url: str) -> str:
    body = get_ok(url)
    try:
        return body.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise DownloadError(f".idx response was not UTF-8: {url}") from exc


def fetch_range(url: str, byte_range: ByteRange) -> bytes:
    expected_header = f"bytes={byte_range.start}-{byte_range.end}"
    status, content_range, body = request(
        url,
        headers={"Range": expected_header},
        consume=lambda response: (
            getattr(response, "status", None),
            getattr(response, "headers", {}).get("Content-Range"),
            _read_response(response),
        ),
    )
    if status != 206:
        raise DownloadError(f"expected HTTP 206 for Range request, received {status}")
    match = CONTENT_RANGE_RE.match(content_range or "")
    if not match:
        raise DownloadError(f"missing or invalid Content-Range: {content_range!r}")
    start, end = int(match.group(1)), int(match.group(2))
    if (start, end) != (byte_range.start, byte_range.end):
        raise DownloadError(
            f"Content-Range mismatch: requested {byte_range.start}-{byte_range.end}, received {start}-{end}"
        )
    if len(body) != byte_range.length:
        raise DownloadError(f"Range body length mismatch: expected {byte_range.length}, received {len(body)}")
    return body


PRODUCT_USER_AGENT = f"xue/{__version__} (+https://github.com/ringsaturn/xue)"
REQUEST_INTERVAL = 0.3
"""Seconds between requests. A round is a handful of requests; a day of
synop backfill is 144, which this keeps under a minute and well clear of
looking like a crawl."""

_last_request = 0.0


@dataclass(frozen=True)
class Response:
    status: int
    """200, 304 (unchanged since ``modified_since``) or 404 (not there)."""
    body: bytes | None
    last_modified: str | None = None


def _pace() -> None:
    global _last_request
    wait = REQUEST_INTERVAL - (time.monotonic() - _last_request)
    if wait > 0:
        time.sleep(wait)
    _last_request = time.monotonic()


def get(
    url: str,
    *,
    modified_since: str | None = None,
    accept: str | None = None,
    compressed: bool = False,
    timeout: float = 60,
    pace: bool = True,
    max_elapsed: float = 90,
) -> Response:
    """Fetch ``url``. Raises :class:`DownloadError` for anything but 200,
    304 and 404. ``pace=False`` skips the pause, for an adapter that bounds
    its own concurrency against one host (the pause is process-wide, not
    per thread)."""
    headers = {"User-Agent": PRODUCT_USER_AGENT}
    if compressed:
        headers["Accept-Encoding"] = "gzip"
    if accept:
        headers["Accept"] = accept
    if modified_since:
        headers["If-Modified-Since"] = modified_since
    if pace:
        _pace()

    def consume(response: Any) -> tuple[int | None, bytes | None, str | None, str]:
        status = getattr(response, "status", None)
        if status == 304:
            return status, None, None, ""
        if status != 200:
            raise DownloadError(f"expected HTTP 200 for {url}, received {status}")
        body = response.read()
        headers_in = getattr(response, "headers", None)
        last_modified = headers_in.get("Last-Modified") if headers_in is not None else None
        encoding = headers_in.get("Content-Encoding", "") if headers_in is not None else ""
        return status, body, last_modified, encoding

    try:
        status, body, last_modified, encoding = request(
            url, headers=headers, timeout=timeout, attempts=3, max_elapsed=max_elapsed, consume=consume
        )
    except DownloadError as exc:
        code = http_error_code(exc)
        if code == 304:
            return Response(304, None, modified_since)
        if code == 404:
            return Response(404, None)
        raise
    if status == 304:
        return Response(304, None, modified_since)
    assert body is not None
    if compressed and (encoding.lower() == "gzip" or body[:2] == b"\x1f\x8b"):
        try:
            body = gzip.decompress(body)
        except (OSError, EOFError) as exc:
            raise DownloadError(f"{url}: a gzip body that does not decompress: {exc}") from exc
    return Response(200, body, last_modified)
