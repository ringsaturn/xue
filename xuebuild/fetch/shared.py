"""What every feed family's fetch shares: the inputs one frame carries, and
the fetch record an observation window leaves beside its frames."""

from __future__ import annotations

import json
from pathlib import Path

from ..errors import DownloadError
from ..sources import SourceSpec
from ..variables import VARIABLES

MRMS_FETCH_FILENAME = "fetch.json"
# What a built window holds, written beside its manifest by `build-bin` for
# an observation source (`xuebuild.cli`), from the fetch record below.
WINDOW_FILENAME = "window.json"


def window_summary(raw_dir: Path) -> dict[str, object]:
    """The frames a fetched window holds, off its ``fetch.json``: how many,
    and the first and newest slot. The newest slot is what a rolling
    publish compares the bucket against."""
    record_path = raw_dir / MRMS_FETCH_FILENAME
    try:
        record = json.loads(record_path.read_text(encoding="utf-8"))
        slots = [frame["slot"] for frame in record["frames"]]
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as exc:
        raise DownloadError(f"no fetch record at {record_path}: {exc}") from exc
    if not slots:
        raise DownloadError(f"the fetch record at {record_path} holds no frames")
    return {
        "model": record.get("model"),
        "cadenceSeconds": record.get("cadenceSeconds"),
        "frameCount": len(slots),
        "firstSlot": min(slots),
        "latestSlot": max(slots),
    }


def frame_variable_ids(
    spec: SourceSpec, forecast_hour: int, input_ids: tuple[str, ...] | None = None
) -> tuple[str, ...]:
    """Input variables one frame of this source actually carries — the
    analysis file can lack some (sflux has no PRATE record at f000), and a
    static field (the model terrain) is fetched from the analysis alone,
    since it does not vary in time and its bundle carries one frame.

    ``input_ids`` narrows the download to the variables a build needs, which
    is what lets a showcase case fetch only its own fields. A variable the
    source writes only from some hour on (``variable_first_hours``) is not
    asked of an earlier frame, nor one it writes only every so many hours
    (``variable_step_hours``) of a frame off that cadence."""
    wanted = spec.input_variable_ids if input_ids is None else input_ids
    wanted = tuple(variable_id for variable_id in wanted if spec.carries_input(variable_id, forecast_hour))
    if forecast_hour == 0:
        return tuple(variable_id for variable_id in wanted if variable_id not in spec.optional_at_analysis)
    return tuple(variable_id for variable_id in wanted if not VARIABLES[variable_id].static)
