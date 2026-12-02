from __future__ import annotations

import functools
import http.client
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import Mock, patch

from xuebuild import http as xhttp
from xuebuild.airport import fetch as airport_fetch
from xuebuild.fetch import packages


class _Response:
    """An opened response whose body either arrives whole or is cut off
    with :class:`http.client.IncompleteRead` partway through."""

    def __init__(self, body: bytes, *, truncated: bool = False) -> None:
        self.status = 200
        self.headers = {"Last-Modified": "Wed, 02 Dec 2026 00:00:00 GMT"}
        self._body = body
        self._truncated = truncated
        self._offset = 0
        self.closed = False

    def read(self, amount: int | None = None) -> bytes:
        if self._truncated:
            raise http.client.IncompleteRead(self._body[:3], len(self._body) - 3)
        end = len(self._body) if amount is None or amount < 0 else self._offset + amount
        chunk = self._body[self._offset : end]
        self._offset += len(chunk)
        return chunk

    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *exc: object) -> bool:
        self.closed = True
        return False


def _truncated_then_whole(body: bytes) -> tuple[Mock, _Response]:
    cut = _Response(body, truncated=True)
    return Mock(side_effect=[cut, _Response(body)]), cut


def _request_through(opener: Mock) -> Any:
    return functools.partial(xhttp.request, opener=opener)


class TruncatedBodyTest(unittest.TestCase):
    """A body cut off after the status line is a transient failure: the
    read is retried with the open, at every call site that reads one."""

    def setUp(self) -> None:
        sleep = patch("xuebuild.http.time.sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def test_get_retries_a_truncated_body(self) -> None:
        opener, cut = _truncated_then_whole(b"payload")
        with patch("xuebuild.http.request", _request_through(opener)):
            response = xhttp.get("https://example.test/file", pace=False)

        self.assertEqual(response.status, 200)
        self.assertEqual(response.body, b"payload")
        self.assertEqual(response.last_modified, "Wed, 02 Dec 2026 00:00:00 GMT")
        self.assertEqual(opener.call_count, 2)
        self.assertTrue(cut.closed)

    def test_airport_get_retries_a_truncated_body(self) -> None:
        opener, _ = _truncated_then_whole(b"METAR")
        with (
            patch("xuebuild.airport.fetch.request", _request_through(opener)),
            patch("xuebuild.airport.fetch._pace"),
        ):
            body, last_modified = airport_fetch._get("https://example.test/metars.cache.csv")

        self.assertEqual(body, b"METAR")
        self.assertEqual(last_modified, "Wed, 02 Dec 2026 00:00:00 GMT")
        self.assertEqual(opener.call_count, 2)

    def test_package_download_retries_a_truncated_body(self) -> None:
        body = b"GRIB" * 1000
        opener, _ = _truncated_then_whole(body)
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("xuebuild.http.request", _request_through(opener)),
            patch("xuebuild.http.remote_length", return_value=len(body)),
        ):
            path = Path(directory) / "package.grib2"
            result = packages._download_package("https://example.test/package.grib2", path, "ARPEGE", force=False)

            self.assertEqual(result, path)
            self.assertEqual(path.read_bytes(), body)
            self.assertFalse(path.with_suffix(".grib2.part").exists())
        self.assertEqual(opener.call_count, 2)


if __name__ == "__main__":
    unittest.main()
