"""Per-model source registry: where a model's data comes from and how its
run directory, manifest identity, and time axis are named.

Every source publishes the same variable ids for the same quantities, so
the decoder and the frontend never care which model produced a bundle.
The source kinds (forecast, observation window, series file, satellite) and
the mechanisms a :class:`SourceSpec` field switches on are described in
``docs/contribution/sources.md``.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from .columnarrays import ColumnArraySpec, column_arrays
from .errors import DownloadError
from .satellite.platforms import GOES_EAST, GOES_WEST, HIMAWARI, METEOSAT, SatelliteBand
from .variables import (
    AEROSOL_VARIABLE_IDS,
    CLOUD_WATER_VARIABLE_IDS,
    ENSEMBLE_PROBABILITY_THRESHOLDS_MM,
    REFLECTIVITY_VARIABLE_IDS,
    RIVER_VARIABLE_IDS,
    SMOKE_DUST_VARIABLE_IDS,
    VARIABLES,
    EnsembleIdentity,
    ensemble_probability_id,
    ensemble_quartile_id,
    ensemble_spread_id,
)


def _quartiles(base_id: str) -> tuple[str, str]:
    return ensemble_quartile_id(base_id, 25), ensemble_quartile_id(base_id, 75)


#: CMA GRAPES GEPS's 24-hour precipitation probabilities, lowest threshold
#: first.
CMAGEPS_PROBABILITY_IDS = tuple(ensemble_probability_id(threshold) for threshold in ENSEMBLE_PROBABILITY_THRESHOLDS_MM)
#: What CMA GRAPES GEPS's fetch reads of each product file, each quantity's
#: centre then its spread or quartiles: the order the frame's records are
#: written in.
CMAGEPS_INPUT_IDS = (
    "hgt500",
    ensemble_spread_id("hgt500"),
    "prmsl",
    ensemble_spread_id("prmsl"),
    *CMAGEPS_PROBABILITY_IDS,
    "apcp",
    *_quartiles("apcp"),
    "tmp2m",
    *_quartiles("tmp2m"),
    "tmp850",
    *_quartiles("tmp850"),
    "gust",
    *_quartiles("gust"),
    "cape",
    *_quartiles("cape"),
    "tcdc",
    *_quartiles("tcdc"),
)

#: What ``ecmwf`` reads of the cycle's ensemble products (the ``ep``
#: companion family, xuebuild/fetch.py): the spreads of three quantities the
#: deterministic run publishes, then the same 24-hour precipitation
#: probabilities CMA GRAPES GEPS writes.
ECMWF_ENSEMBLE_PRODUCT_IDS = (
    ensemble_spread_id("prmsl"),
    ensemble_spread_id("hgt500"),
    ensemble_spread_id("tmp850"),
    *CMAGEPS_PROBABILITY_IDS,
)
#: ECMWF writes one 24-hour probability window ending every twelve hours,
#: the first ending at the 24th.
ECMWF_PROBABILITY_FIRST_HOUR = 24
ECMWF_PROBABILITY_STEP_HOURS = 12

#: The aerosol quantities a CAMS window carries (xuebuild/cams/), in file
#: order: GEFS-Aerosols' total and organic optical depth and its fine
#: particulate matter.
AEROSOL_SERIES_IDS = ("aod", "aodorg", "pm25")
# What RRFS's ``prslev`` file adds to its ``2dfld``.
RRFS_ISOBARIC_IDS = (
    "hgt850",
    "hgt700",
    "hgt500",
    "hgt250",
    "tmp925",
    "tmp850",
    "tmp500",
    "ugrd925",
    "vgrd925",
    "ugrd850",
    "vgrd850",
    "ugrd250",
    "vgrd250",
)

#: How a feed packs the GRIB records a frame is cut from
#: (:attr:`SourceSpec.packing`).
Packing = Literal["published", "ccsds", "jpeg2000"]


@dataclass(frozen=True)
class CompanionFile:
    """A second file family of the same cycle some of a source's inputs are
    read from. GFS publishes its wave model beside the atmosphere — one
    ``gfswave.tHHz.global.0p25.fFFF.grib2`` per forecast hour under
    ``wave/gridded/``, on the pgrb2 grid and axis — and ECMWF open data its
    own as the ``wave`` stream beside ``oper``, with an ``.index`` of its
    own; the fetcher appends the records it needs from the family to the
    frame's GRIB after the primary file's, so downstream of the download a
    frame is still one file. :mod:`xuebuild.fetch` knows each family's
    object name by ``id`` and source.

    A family that declares a :attr:`production_grid` is a *grid family*
    instead: its records are on another grid than the primary file's, and
    GDAL cannot read a GRIB whose messages disagree on the grid — it
    exposes every band at the first message's size and warns that the data
    access may be incomplete, which is a wrong plane rather than an error.
    So such a family's records are never appended to the frame; they are
    written to a sibling frame file of the same name under a directory
    named by the family id (``<run dir>/<id>/<frame file name>``), and the
    converter reads them from there with a :class:`GridInfo` of the
    family's own. ``discover_inputs`` lists files and not directories, so
    the primary frame list is unchanged."""

    id: str
    """The family: ``wave`` for GFS-Wave and for the ``wave`` stream of
    ECMWF open data — the same three quantities, so one id."""
    variable_ids: tuple[str, ...]
    """Which of the source's :attr:`SourceSpec.input_variable_ids` come
    from this family rather than the primary file, in assembly order."""
    production_grid: tuple[int, int] | None = None
    """Set when the family is on a grid of its own (CFSv2's 1° pressure-level
    series beside its T126 Gaussian surface series): the grid a complete
    build must find its records on, the way
    :attr:`SourceSpec.production_grid` is for the primary file. Setting it
    makes the family a grid family — its records live in their own frame
    file (above) and every bundle built from them carries this grid.
    None for a family on the source's own grid, which is the shape the wave
    families have and which is unchanged in every respect."""
    tile: tuple[int, int] | None = None
    """The container v2 tile size the family's bundles are cut with, as
    ``(width, height)`` in cells of *its* grid. Set together with
    :attr:`production_grid`; None on a family that shares the source's grid
    and therefore its :attr:`SourceSpec.tile`."""

    @property
    def own_grid(self) -> bool:
        """Whether the family is a grid family: its records are on their own
        grid, in their own frame file."""
        return self.production_grid is not None


def family_frame_path(frame: Path, family: str | None) -> Path:
    """Where one family's records of a frame live: the frame file itself for
    the primary family (and for a companion that shares the source's grid,
    whose records are appended to it), a sibling of the same name under a
    directory named by the family id for a grid family —
    ``cfs.2026091912/pgb/cfs.2026091912.f006.grib2`` beside
    ``cfs.2026091912/cfs.2026091912.f006.grib2``.

    The one place the layout is written down: the fetch writes it and the
    converter reads it. Mirrored in the native encoder."""
    return frame if family is None else frame.parent / family / frame.name


@dataclass(frozen=True)
class Downsample:
    """How a source's planes are thinned onto the grid its bundles carry:
    every ``factor`` x ``factor`` block of source cells becomes one cell.

    The MRMS mosaic is published at 0.01° (7000 x 3500 cells over the
    contiguous United States), which is more than a browser wants to move
    every two minutes; the bundles carry it at 0.02°. The reduction is the
    **block maximum**, not a sample and not a mean: a composite reflectivity
    is already the column maximum, and keeping the strongest return of each
    block is how a radar product is thinned — a sample drops convective
    cores at random and a mean dilutes them. The block maximum of a plane
    whose fills are already the codebook bottom has no floating-point order
    to disagree on, so the two encoders repeat it byte for byte for free.
    Runs after the fill rules and before any crop; the grid ``production_grid``
    and ``tile`` describe is the thinned one."""

    factor: int
    """Cells per block along each axis; the source dimensions must divide
    by it."""


@dataclass(frozen=True)
class SourceSpec:
    id: str
    """CLI / URL / directory id: "gfs", "ecmwf", "ifs", "aifs", "ifshres", "sflux", "hrrr", "rrfs", "woofnam", "gefsaero", "cfs",
    "iconeu", "arpege", "cmageps", "cmadust", "silam", "woof", "efas", "efaswb", "era5", "cma", "mrms", "mrms3d", "jma", "hkonowcast", "cwa", "himawari", "himawarijp", "goeseast", "goeswest", "meteosat" or
    "aurora"."""
    manifest_model: str
    """The manifest and bundle-metadata ``model`` string."""
    product: str
    """The manifest ``product`` string."""
    latest_filename: str | None
    """Per-model mutable live pointer at the data root. GFS uses the bare
    ``latest.json``; the other models use ``latest-<model>.json``. None for a
    source with no live feed — the WOOF nest, a forecast that exists only as
    showcase cases built from a local dataset. An observation source with a
    pointer (MRMS, JMA, the CMA mosaic) points at a rolling window: ``--run
    latest`` resolves to the window ending at the bucket's newest frame."""
    steps: tuple[tuple[int, int], ...]
    """The published time axis as ``(last_hour, step_hours)`` segments: the
    series runs at ``step_hours`` up to and including ``last_hour``, then the
    next segment takes over. No source publishes one cadence all the way to
    240 hours, so an axis that crosses a segment boundary is mixed-step and
    its bundles carry metadata schemaVersion 2 (docs/bundle.md)."""
    input_variable_ids: tuple[str, ...]
    """Variables fetched from the source, in GRIB assembly order: the primary
    file's records first, then each companion family's."""
    accumulated_precipitation: bool
    """True when precipitation arrives as a run-total accumulation (ECMWF
    ``tp``, metres) and must be de-accumulated into a rate."""
    feed: str
    """The feed family a run of the source is fetched through: a key of
    :data:`xuebuild.feeds.FEEDS`, whose fetcher knows the feed's object
    names, when a run of it has landed, what its newest frame is and how a
    run comes down (``docs/contribution/sources.md``, "Feeds"). Sources
    on one upstream service share a family (``ecmwf-open-data`` for the
    IFS at both resolutions and the AIFS, ``satellite`` for every disk,
    ``noaa-mrms`` for the mosaic and the volume); ``local`` for a source
    nothing fetches, read from a file or directory a tool wrote. Read on
    the Python side only: the native encoder never fetches, so the
    registry document leaves it out."""
    companion_files: tuple[CompanionFile, ...] = ()
    """Further file families of the same cycle some inputs come from. A run
    is complete only when every family has its first and last frame, and a
    frame's download is one range set per family."""
    averaged_precipitation: bool = False
    """True when precipitation arrives as an interval-averaged rate whose
    averaging window resets every :attr:`average_window_hours` (GFS sflux
    ``PRATE ave``) and must be de-averaged into per-step mean rates."""
    interval_precipitation: bool = False
    """True when precipitation arrives as the total that fell over the
    interval since the previous frame (Open-Meteo's ``precipitation``, in
    millimetres, which every ``.om`` file describes since the model's last
    native output time) and becomes a rate by one division
    (:func:`xuebuild.derive.interval_rate`). The third arrival shape
    beside :attr:`accumulated_precipitation` (a run total, differenced) and
    :attr:`averaged_precipitation` (a window average, de-averaged); a source
    declares at most one."""
    windowed_precipitation: bool = False
    """True when precipitation arrives as the total accumulated since the
    start of a window that resets every :attr:`accumulation_window_hours`
    (the NAM's ``APCP``: ``0-5 hour acc`` at F05, ``12-13 hour acc`` at F13,
    in millimetres) and becomes a rate by differencing against the previous
    frame of the same window, the window's first frame against zero
    (:func:`xuebuild.derive.dewindow_precipitation`). The fourth arrival
    shape: a run total that starts over, where
    :attr:`averaged_precipitation` is a mean that does. The fetch takes the
    record whose interval begins at the window's start and no other of the
    parameter (:func:`xuebuild.fetch.window_index_qualifier`)."""
    average_window_hours: int = 6
    """Length of the averaging-window reset cycle for averaged precipitation."""
    accumulation_window_hours: int = 12
    """Length of the accumulation-window reset cycle for windowed
    precipitation."""
    first_hour: int = 0
    """The first forecast hour the source publishes.

    Zero for every source whose cycle ships an analysis file: the series
    starts at the run time. CFSv2 is the exception — its per-variable time
    series begin at the first six-hour step and the cycle's analysis lives
    in another file family, encoded as an instantaneous analysis where every
    published frame is a six-hour mean, so the source declares its axis to
    start at hour 6 and no f000 is fetched at all. The WOOF nest starts at
    hour 1: its hour 0 is the driving GFS analysis interpolated onto the
    nest, not a WRF forecast, so the ``wrf-series`` tool drops it.
    :meth:`forecast_hours` counts from here, which is what every axis check
    downstream reads. Mirrored in the native encoder's source table."""
    optional_at_analysis: tuple[str, ...] = ()
    """Input variables absent from the analysis (f000) file — sflux carries no
    PRATE record at f000, ECMWF's gust is an interval maximum whose interval
    is empty there — so the series built from one starts at the first real
    step (mirroring the ECMWF de-accumulated prate axis)."""
    statistical_processes: tuple[tuple[str, int], ...] = ()
    """Published scalars whose values are a statistic over the step ending
    at the frame rather than the instantaneous field their identity names,
    with the code table 4.10 process: the rate a source derives by
    de-accumulating, de-averaging or differencing a window is a mean (0),
    ECMWF's gust a maximum (2). Written into the bundle's metadata as
    ``typeOfStatisticalProcessing`` (docs/bundle.md), which is what tells a
    reader that ECMWF's ``prate`` or ``gust`` and GFS's are not quite the
    same field under the same parameter."""
    bands: tuple[tuple[str, SatelliteBand], ...] = ()
    """Published variables that are satellite image channels, each with
    the band it was measured in; written into the bundle's metadata as the
    variable's ``band`` block beside ``parameter``. A satellite source lists
    one per channel it publishes (:meth:`~xuebuild.satellite.platforms.Platform.bands`);
    every other source lists none."""
    ensembles: tuple[tuple[str, EnsembleIdentity], ...] = ()
    """Published variables that are a statistic of an ensemble standing in
    for the deterministic field under its id, each with the statistic:
    CMA GRAPES GEPS's median ``tmp2m``, its mean ``prmsl``. Written into
    the bundle's metadata as the variable's ``ensemble`` block beside
    ``parameter`` (docs/bundle.md §"Ensemble"), as :attr:`bands` writes a
    channel's; a variable that is a statistic under an id of its own
    carries the block itself (:attr:`~xuebuild.variables.VariableSpec.grib2_ensemble`)."""
    interval_precipitation_pairs: tuple[tuple[str, str], ...] = ()
    """Further ``(rate, total)`` pairs an :attr:`interval_precipitation`
    source derives beside ``prate`` from its input: each total over the
    interval ending at the frame divided by the interval's hours, on the
    same axis and with the same handling of an analysis that carries no
    total (CMA GRAPES GEPS's precipitation quartiles, ``prateq25`` from
    ``apcpq25``). The rate is the published scalar, the total an input."""
    variable_first_hours: tuple[tuple[str, int], ...] = ()
    """Input variables absent from every frame before an hour, with that
    hour: their series, and the time axis of every bundle read from them,
    start there, and no earlier frame is read for them or required to carry
    them — CMA GRAPES GEPS's 24-hour precipitation probabilities, which the
    files carry from the 24th hour. Composes with
    :attr:`optional_at_analysis` and :attr:`variable_step_hours`."""
    variable_step_hours: tuple[tuple[str, int], ...] = ()
    """Input variables a source writes only every so many hours, with that
    step: a frame at hour ``h`` carries one exactly when ``h`` is at least
    its first hour (:attr:`variable_first_hours`, 0 when unnamed) and
    ``h - first`` is a multiple of the step. Off-cadence frames are neither
    asked for it nor required to carry it, and the time axis of every bundle
    read from it is the run's axis thinned to those hours, on a
    ``time_<id>`` axis of its own — ECMWF's ensemble probabilities, one
    24-hour window ending every 12 hours from the 24th on a three- and
    six-hourly run. The step is above 0."""
    platform: str | None = None
    """For a satellite source, the orbital role its files are read under
    in the platform registry (``xuebuild/satellite/platforms.py``):
    ``himawari``. The fetch lists, warps and stacks a window through that
    platform's reader and the source is otherwise a ``series_file``
    observation like the JMA nowcast. None for every other source."""
    open_meteo: str | None = None
    """For a source fetched from the Open-Meteo open data bucket, the model
    directory under ``data_spatial/`` its runs live in (``ecmwf_ifs``). The
    ``open-meteo`` feed reads it (:func:`xuebuild.fetch.fetch_run`), asks the
    ``om2nc`` tool for one CF NetCDF series per variable
    (:mod:`xuebuild.om2nccli`) and names each variable with the registry's
    :attr:`~xuebuild.variables.VariableSpec.open_meteo`. None for every
    other source."""
    grid_step: float | None = None
    """For a satellite source, the step of the plate carrée grid the
    frames are warped onto, in degrees; the extent is :attr:`region`, or
    the platform's region when that is None. ``production_grid`` must be
    that extent at this step."""
    region: tuple[float, float, float, float] | None = None
    """For a satellite source that publishes a box smaller than its
    platform's disk, the box as ``(west, south, east, north)`` in degrees,
    edges on whole cells of :attr:`grid_step`: the frames are warped onto
    it and a slot fetches only the tiles that reach into it. None — every
    full-disk source — takes the platform's region and every tile. Mirrored
    in the native encoder's source table."""
    bundle_scalar_ids: tuple[str, ...] = ("tmp2m", "prate")
    """Scalar variables published as single-variable bundles, in manifest
    order."""
    core_bundle_ids: tuple[str, ...] = ("tmp2m", "prate")
    """The bundles a complete run of this source must publish — what a live
    manifest is refused without (:mod:`xuebuild.manifest`). The temperature
    and precipitation pair for every forecast source, the composite
    reflectivity for a radar mosaic, which has no temperature to publish;
    a cropped showcase case or a ``--bundles`` build is exempt either
    way. Mirrored by ``MODEL_CORE_BUNDLES`` for the validators, which know
    a manifest by its ``model`` string."""
    bundle_vector_ids: tuple[str, ...] = ()
    """Two-variable bundles published, in manifest order: ``wind10m`` for the
    10 m pair, ``wind<level>`` for an isobaric pair, ``qflux<level>`` for the
    water vapour flux the converter derives on that surface, ``wave`` for
    the wave vector it derives from the height and direction. Listing one is
    not enough on its own — it ships only when every input it is built from
    (:func:`xuebuild.bundles.vector_input_ids`) is in
    :attr:`input_variable_ids`, and a run whose files turn out to lack them
    builds without it and says so."""
    bundle_composite_ids: tuple[str, ...] = ()
    """Composite bundles published after the vectors, in manifest order: a
    bundle of three or more variables an algorithm derived from the
    source's channels in the fetch stage — ``dustrgb``, the Dust RGB's
    three guns (:data:`xuebuild.bundles.COMPOSITE_BUNDLES`, produced by
    :mod:`xuebuild.satellite.producers`). Listing one publishes it only
    when every channel its producer reads is in :attr:`input_variable_ids`;
    the converter reads the produced components off the series the fetch
    stage wrote and never derives them itself."""
    bundle_volume_ids: tuple[str, ...] = ()
    """Volume bundles published after the composites, in manifest order: a
    bundle of many variables each read directly off the source's records —
    ``refl3d``, the MRMS reflectivity mosaic's 33 constant-altitude levels,
    and ``cloud3d``, a model's cloud water on 24
    (:data:`xuebuild.bundles.VOLUME_BUNDLES`), one bundle so a reader
    takes a column or a slab in one range. Listing one publishes it only
    when every member is in :attr:`input_variable_ids`; a member is not
    published as a scalar of its own."""
    production_grid: tuple[int, int] = (1440, 721)
    """Grid a complete (``require_complete``) build must arrive on."""
    tile: tuple[int, int] = (48, 52)
    """Container v2 tile size as ``(width, height)`` in grid cells.

    48 x 52 cuts the 0.25-degree global grid into 30 x 14 = 420 tiles of
    about 12 x 13 degrees: small enough that one cell's whole series costs
    ~100 KB rather than the megabytes a coarser tile would, and large enough
    that every published variable still compresses at or below what the
    plane-major container achieved. The last row is clipped (721 = 13 x 52 +
    45), which the format allows precisely because no tidy power of two
    divides 721. A reduced-resolution variant divides it by its factor
    (``ceil``, :attr:`variant_factors`), so a tile with the same number
    covers the same ground in every tier.

    Changing this is a data format change, not a runtime knob: the golden
    fixtures and the encoder-parity test are regenerated with it."""
    variant_factors: tuple[int, ...] = (2,)
    """The resolution ladder: the decimation factor of every reduced-
    resolution rendition of a bundle, ascending. Each factor is a power of
    two of at least 2 and names its tier (``2`` → ``.half``, ``4`` →
    ``.quarter``, ``8`` → ``.eighth``, :func:`xuebuild.ladder.variant_tier`);
    the variant's grid is the source grid decimated that many times over
    (every ``f``-th row and column from the origin, the same sample sites
    as the poster) and its tile the source tile divided by it (``ceil``).
    One rung, the half, for every grid a full plane of which is a million
    cells; two for the satellite disks, whose 3000 x 3000 grid is nine
    million a plane and whose half is still twice a full GFS plane, so a
    shell with a frame budget can land on the quarter.

    Every other rendition is unchanged by a longer or shorter ladder: a
    change adds or drops the coarsest files only, and readers take the
    tiers from the manifest, so a run published with another ladder (a
    satellite window with an ``.eighth``) still plays. Mirrored in
    the native encoder's source table."""
    series_bundle_ids: tuple[str, ...] = ()
    """Bundles that also ship a series companion store
    (``<bundle>.series.zarr``, docs/zarr-profile.md "Series store"): one inner
    chunk is a cell's whole series, so the point API's ``/point`` and the
    shell's pinned point read one chunk per variable instead of one per time
    chunk. Empty — the default — ships none,
    and a pinned point falls back to the map store's series path, which is
    correct and only slower.

    This is the rollout switch: a source opts in one at a time, so the extra
    storage per run (a companion is about the size of the bundle it mirrors,
    and it is retired with the run) and the API's read count can be watched
    on a single dataset before the next. Only full-resolution bundles are
    mirrored. The encoder derives the store from the bundle on the Python
    side, so the wheel's own source table carries nothing for it."""
    column_arrays: tuple[ColumnArraySpec, ...] = ()
    """The arrays of the run's column store (``columns.zarr``,
    docs/zarr-profile.md "Column store"), cut from the finished map stores by
    ``build-columns`` before the run goes live. Empty ships none, and a
    reader takes a column from the map stores. Set through
    :data:`COLUMN_STORE_SOURCES`. Read on the Python side only: either writer
    is handed the plan made of it."""
    packing: Packing = "published"
    """How the feed packs the GRIB records a frame is cut from.
    ``published``, every feed but six, is a packing the GDAL a build
    converts through reads as it comes. ``ccsds`` is CCSDS/AEC (DRS
    template 5.42) — the ECMWF open data, DWD's ICON-EU and Météo-France's
    ARPEGE — which GDAL builds without libaec cannot decode, and
    ``jpeg2000`` is DRS 5.40 — CMA GRAPES GEPS — which GDAL builds without
    OpenJPEG cannot; the fetch repacks every frame of either to
    ``grid_simple`` with eccodes' ``grib_set`` before writing it, and
    every build job of the source installs the eccodes tools
    (``assemble.group_needs_eccodes``, the matrix's ``eccodes``). Read on
    the Python side only, like :attr:`feed`."""
    fetch_concurrency: int = 4
    """Frames fetched in parallel. Each frame costs several fresh HTTPS
    round-trips, so sequential fetching is latency-bound. NOAA's bucket and
    Google's copy of the ECMWF open data take a few parallel streams
    happily; the mirrors that answer bursts with 503 Slow Down are paced
    per request (:mod:`xuebuild.fetch`), one shared clock across the
    threads, so falling back to one of them costs the same as it always
    did rather than a burst."""
    observation: bool = False
    """True for a source that is not a forecast at all: a series of observed
    analyses, with no cycle and no lead time. Its axis is whatever times
    the observations carry — including gaps where a publication was missed —
    so it has no published cadence to validate against. Read from one local
    file through :mod:`xuebuild.observation` when :attr:`window_hours` is
    None, fetched from a bucket frame by frame otherwise."""
    window_hours: int | None = None
    """Set for an observation source whose frames are fetched rather than
    read from a local file: the length of the window one build takes, in
    hours, which is what ``--hours`` defaults to the way
    :attr:`horizon_hours` is for a forecast. A run of such a source is the
    window that starts at the run's hour and reaches ``hours`` past it,
    inclusive; the run time is that hour, and the run id names it. None for
    an observation that is only ever read from a local file."""
    cadence_seconds: int | None = None
    """For a fetched observation: the product's nominal interval, which every
    frame's observation time is snapped *down* to before it becomes a frame
    offset. MRMS stamps each two-minute composite some forty seconds past
    the mark (``00:00:42``, ``00:02:41``, ...), and the container's axis
    has no room for the seconds: the frame at ``00:02:41`` is the frame at
    ``00:02``. It is also the ``unitSeconds`` such a bundle declares, since
    no coarser unit fits its axis."""
    object_cadence_seconds: int | None = None
    """For a fetched observation whose published :attr:`cadence_seconds` is
    a coarser multiple of the interval the bucket's objects come at: that
    interval. An object's slot is its observation time snapped down to it,
    and the slot is kept only when it is also a multiple of
    :attr:`cadence_seconds` — so the MRMS reflectivity volume, scanned every
    two minutes and published every ten, takes the scan stamped in
    ``[mark, mark + 120 s)`` at each ten-minute mark and drops the four
    scans between, and every level of a frame comes from the one scan (a
    mark one level lacks is a gap, not a frame stitched from two scans).
    None — every other source — snaps to :attr:`cadence_seconds` itself
    and keeps every slot. Read by the fetch alone (:mod:`xuebuild.fetch`);
    the converter snaps a frame's time to :attr:`cadence_seconds`, which a
    kept object's already is."""
    series_file: bool = False
    """True when a run of the source is one NetCDF file per variable holding
    that variable's whole series, one band per time, read through
    :mod:`xuebuild.observation` (the CMA mosaic read out of its archive; the
    JMA nowcast assembled by ``jma-radar``; a satellite window; the IFS HRES
    run ``om2nc`` resampled off the Open-Meteo bucket), rather than one GRIB
    per frame matched record by record. Orthogonal to :attr:`observation`:
    ``ifshres`` is a forecast whose frames arrive this way, so its series
    carry a run time and lead times like any cycle's. Orthogonal to
    :attr:`fetched` too: those are written by the fetch, a showcase case of
    the CMA mosaic may name a local file cut from the same mosaics instead,
    and the WOOF nest is only ever a local directory the ``wrf-series`` tool
    wrote."""
    downsample: Downsample | None = None
    """Set when the source is published on a grid coarser than it arrives
    on (:class:`Downsample`). ``production_grid`` and ``tile`` then describe
    the grid the bundles carry, not the source's."""
    cycle_hours: int = 6
    """Hours between the source's cycles: a run starts on a multiple of this
    (00/06/12/18 UTC for the global models, every hour for HRRR)."""
    long_cycles: tuple[int, ...] = ()
    """The UTC cycle hours that run past the end of :attr:`steps`, for a
    source whose cycles do not all reach the same lead (HRRR's synoptic
    cycles run to F48, the others to F18). Only a build that names one of
    these cycles may ask for those hours; the published axis is still
    :attr:`steps`, so :attr:`horizon_hours`, the ``--hours`` default and the
    live runs do not change."""
    long_cycle_steps: tuple[tuple[int, int], ...] = ()
    """The axis segments, in :attr:`steps`'s ``(last_hour, step_hours)``
    form, that continue :attr:`steps` on a :attr:`long_cycles` cycle."""
    grid_relative_winds: bool = False
    """True for a source whose records are on a map projection, published as
    they are (:mod:`xuebuild.reproject`), with their wind components along the
    grid's axes (GRIB2 template 3.30, resolution and component flags 0x08). Every
    vector bundle's pair is turned to east and north before it is quantized, so
    what a bundle publishes means one thing on every source, and the bundle's
    dimensions are ``y`` and ``x``. One flag for both because no source is
    projected with earth-relative winds; ``grid.grid_info`` refuses a file whose
    kind disagrees with it."""
    gaussian_n: int | None = None
    """Latitudes per hemisphere, on a source whose primary grid is a regular
    Gaussian one: the bundles keep their regular fields and carry a
    ``grid.gaussian`` block beside them, and a store's ``latitude`` coordinate
    holds the true rows (:func:`~xuebuild.reproject.gaussian_latitude`). A grid
    family of its own is not covered: CFSv2's 1° levels are regular."""
    video: bool = False
    """Always off: the H.264 companion is retired (``docs/format.md``) and
    nothing reads this. It stays a field only because the registry document
    (``docs/registry.md``) carries it until its next schema."""
    cat_calibration: tuple[tuple[int, float, float], ...] = ()
    """``(level_hpa, mean, standard deviation)`` of ln TI1 (s^-2) on each
    surface the source publishes a ``cat<level>`` bundle for: the
    lognormal fit the clear-air turbulence index is projected onto the
    climatological EDR distribution through (``derive.derive_cat``).
    Per source because the deformation a model resolves depends on its
    effective resolution, so one fit would make two models' EDR
    incomparable. Fitted once, offline, by ``scripts/cat_calibration.py``;
    a refit changes output bytes and goes through a release."""

    @property
    def live(self) -> bool:
        """Whether the source has a live feed to fetch and point at."""
        return self.latest_filename is not None

    @property
    def mrms(self) -> bool:
        """Whether the source is fetched off the MRMS bucket: an observation
        every input of which is an MRMS product
        (:attr:`~xuebuild.variables.VariableSpec.mrms_product`), one GRIB
        per frame rather than a series file — the composite mosaic and the
        reflectivity volume, but not the JMA nowcast, whose ``prate`` is
        also an MRMS product's quantity. Exactly the sources of the
        ``noaa-mrms`` :attr:`feed`."""
        return (
            self.observation
            and self.window_hours is not None
            and not self.series_file
            and bool(self.input_variable_ids)
            and all(VARIABLES[variable_id].mrms_product for variable_id in self.input_variable_ids)
        )

    @property
    def fetched(self) -> bool:
        """Whether a run of the source is fetched from a bucket — a forecast
        with a live pointer, and an observation with a :attr:`window_hours`
        — as opposed to read from a local file or directory. What ``fetch``
        and ``build-bin`` offer; ``convert-bin`` and a showcase case built
        from a ``dataset`` take the rest (the CMA file cases, the WOOF
        nest)."""
        if self.observation:
            return self.window_hours is not None
        return self.live

    @property
    def horizon_hours(self) -> int:
        """The last forecast hour the source publishes — what a live run
        carries, and what ``--hours`` defaults to. For a fetched observation
        it is the window length instead."""
        if self.observation and self.window_hours is not None:
            return self.window_hours
        if not self.steps:
            raise DownloadError(f"{self.manifest_model} publishes no forecast axis")
        return self.steps[-1][0]

    def companion_of(self, variable_id: str) -> CompanionFile | None:
        """The companion family ``variable_id`` is read from, or None for an
        input of the primary file."""
        for companion in self.companion_files:
            if variable_id in companion.variable_ids:
                return companion
        return None

    def carries_input(self, variable_id: str, hour: int) -> bool:
        """Whether a frame at ``hour`` carries an input, by
        :attr:`variable_first_hours` and :attr:`variable_step_hours` alone
        (the analysis-optional and static rules are the caller's)."""
        first = dict(self.variable_first_hours).get(variable_id, 0)
        if hour < first:
            return False
        step = dict(self.variable_step_hours).get(variable_id)
        return step is None or (hour - first) % step == 0

    def primary_input_ids(self) -> tuple[str, ...]:
        """The inputs read from the primary file, in assembly order."""
        return tuple(variable_id for variable_id in self.input_variable_ids if self.companion_of(variable_id) is None)

    @property
    def grid_families(self) -> tuple[CompanionFile, ...]:
        """The companion families on a grid of their own
        (:attr:`CompanionFile.production_grid`), in declaration order. Empty
        for every source but CFSv2."""
        return tuple(companion for companion in self.companion_files if companion.own_grid)

    def grid_family_of(self, variable_id: str) -> CompanionFile | None:
        """The grid family ``variable_id`` is read from, or None for an input
        on the source's own grid — which is every input of every source
        whose families share its grid, the wave families included."""
        companion = self.companion_of(variable_id)
        return companion if companion is not None and companion.own_grid else None

    def family_grid(self, family: str | None) -> tuple[tuple[int, int], tuple[int, int]]:
        """The ``(production_grid, tile)`` one family's bundles are built on:
        the source's own for the primary family (``None``), the family's for
        a grid family."""
        if family is None:
            return self.production_grid, self.tile
        for companion in self.grid_families:
            if companion.id == family:
                assert companion.production_grid is not None and companion.tile is not None
                return companion.production_grid, companion.tile
        raise DownloadError(f"{self.manifest_model} has no {family} grid family")

    def forecast_hours(self, last_hour: int, *, cycle: int | None = None) -> list[int]:
        """The published axis from :attr:`first_hour` — the analysis for
        every source but CFSv2 — through ``last_hour``.

        ``last_hour`` must itself lie on the axis — a cap that lands between
        steps (or beyond the published range) has no complete final frame to
        fetch and is rejected outright. Past the end of :attr:`steps` the
        axis continues by :attr:`long_cycle_steps` only when ``cycle`` (the
        run's UTC hour) is one of :attr:`long_cycles`."""
        if self.observation:
            raise DownloadError(f"{self.manifest_model} is an observation source and publishes no forecast axis")
        segments = self.steps
        if cycle is not None and cycle in self.long_cycles and self.steps and last_hour > self.steps[-1][0]:
            segments = self.steps + self.long_cycle_steps
        hours = [self.first_hour]
        for boundary, step in segments:
            while hours[-1] < min(boundary, last_hour):
                hours.append(hours[-1] + step)
            if hours[-1] >= last_hour:
                break
        if hours[-1] != last_hour:
            published = ", then ".join(f"{step}-hourly to f{boundary:03d}" for boundary, step in self.steps)
            if self.first_hour:
                published = f"from f{self.first_hour:03d}, {published}"
            if self.long_cycles:
                cycles = "/".join(f"{hour:02d}" for hour in self.long_cycles)
                extended = ", then ".join(
                    f"{step}-hourly to f{boundary:03d}" for boundary, step in self.long_cycle_steps
                )
                published = f"{published}; {extended} from the {cycles} UTC cycles"
            raise DownloadError(f"forecast hour {last_hour} is not on the {self.manifest_model} axis ({published})")
        return hours


# The CFSv2 inputs that arrive on the 1° pressure-level grid rather than the
# T126 Gaussian surface grid — the ``pgb`` grid family of the ``cfs`` source
# below, in the order its sibling frame file carries them. NCEP writes a
# time-series object per quantity and surface (``z500``, ``t850``,
# ``wnd850``, ``q850``, ``vvel500``, ``prmsl``), and not every quantity is on
# every surface: there is no 925 hPa or 300 hPa height, no 300 hPa
# temperature, and the humidity stops at 500 hPa. The specific humidities
# feed the vapour flux alone.
CFS_PGB_IDS: tuple[str, ...] = (
    "prmsl",
    "hgt1000",
    "hgt850",
    "hgt700",
    "hgt500",
    "hgt200",
    "tmp1000",
    "tmp850",
    "tmp700",
    "tmp500",
    "tmp250",
    "tmp200",
    "ugrd1000",
    "vgrd1000",
    "ugrd925",
    "vgrd925",
    "ugrd850",
    "vgrd850",
    "ugrd700",
    "vgrd700",
    "ugrd500",
    "vgrd500",
    "ugrd250",
    "vgrd250",
    "ugrd200",
    "vgrd200",
    "spfh925",
    "spfh850",
    "spfh700",
    "spfh500",
    "vvel500",
)


# The isobaric surfaces JMA's 1.25° GSM carries the height, temperature and
# wind on, from the ground up to 10 hPa, the ones it carries the relative
# humidity and the vertical velocity on, and the ones it carries the
# relative vorticity on (the registry's own, ``RELV_LEVELS_HPA``).
GSM_LEVELS_HPA: tuple[int, ...] = (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20, 10)
GSM_HUMIDITY_LEVELS_HPA: tuple[int, ...] = (1000, 925, 850, 700, 600, 500, 400, 300)
GSM_VORTICITY_LEVELS_HPA: tuple[int, ...] = (925, 700, 500, 250)


SOURCES: dict[str, SourceSpec] = {
    "gfs": SourceSpec(
        id="gfs",
        feed="noaa-gfs",
        manifest_model="GFS",
        product="pgrb2.0p25",
        latest_filename="latest.json",
        # Hourly through f120, then three-hourly through f240.
        steps=((120, 1), (240, 3)),
        # The pressure family ships mean sea level pressure and the
        # geopotential height on all twenty-one registered isobaric surfaces
        # (1000 to 100 hPa). The upper-air fills are the temperature,
        # relative humidity and wind on the same twenty-one — the mandatory
        # levels of a radiosonde ascent, the boundary layer's 975 / 950 /
        # 900 hPa and the rest of every 50 hPa up to 100, so the model
        # column the skew-T lays over a sounding is complete, its dew point up to the tropical tropopause
        # near 100 hPa as well as its temperature — with the water
        # vapour flux derived from the 850 hPa wind and the specific humidity
        # there (so spfh850 is fetched as an input only — it also feeds the
        # 850 hPa equivalent potential temperature the converter derives).
        # Then the surface diagnostics — gust, the total and
        # the three cloud layers, CAPE, visibility, dew point, apparent
        # temperature, the precipitable water and boundary layer height,
        # and the four categorical precipitation-type flags the ptype
        # bundle is derived from (input-only, like spfh850) — and the
        # vertical velocity on the three surfaces a rainfall chart reads
        # ascent on. The 100 m wind pair joins the 10 m pair as a wind
        # bundle of its own. Then the ocean: the surface (skin)
        # temperature, which is the SST over water, and the two sea ice
        # fields from pgrb2, and the significant wave height, primary wave
        # period and direction from the cycle's GFS-Wave file — the
        # direction as an input only, like spfh850: it ships inside the
        # wave vector the converter derives from it and the height, not as
        # a scalar of its own — and the same three again for the wind sea
        # and for the first swell partition, whose directions likewise ship
        # only inside the wind-sea and swell vectors. Then the land: the
        # soil temperature and the total volumetric soil water in the Noah
        # model's four layers (0–10, 10–40, 40–100 and 100–200 cm), read
        # after the orography. The isobaric records of 975, 950, 900, 600,
        # 400, 150 and 100 hPa come last of the pgrb2 records, after the
        # soil: the height and temperature on all seven and the humidity on
        # the first five, then the wind pairs, then the humidity on 150 and
        # 100 hPa; then 800, 750, 650, 550, 450 and 350 hPa, the height,
        # temperature and humidity on the six and their wind pairs — each
        # read last so that every record before it keeps its
        # band, and the crop fixture its bytes, rather than in family order.
        # The specific humidity above 850 hPa, the other vapour fluxes and
        # the other vertical velocities stay unpublished: a hundred and
        # forty-six pgrb2 records and nine wave records per frame, one of the
        # pgrb2 records the static orography.
        input_variable_ids=(
            "tmp2m",
            "prate",
            "ugrd10m",
            "vgrd10m",
            "prmsl",
            "hgt1000",
            "hgt925",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt300",
            "hgt250",
            "hgt200",
            "tmp1000",
            "tmp925",
            "tmp850",
            "tmp700",
            "tmp500",
            "tmp300",
            "tmp250",
            "tmp200",
            "rh1000",
            "rh925",
            "rh850",
            "rh700",
            "rh500",
            "rh300",
            "rh250",
            "rh200",
            "spfh850",
            "ugrd1000",
            "vgrd1000",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd700",
            "vgrd700",
            "ugrd500",
            "vgrd500",
            "ugrd300",
            "vgrd300",
            "ugrd250",
            "vgrd250",
            "ugrd200",
            "vgrd200",
            "ugrd100m",
            "vgrd100m",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "cin",
            "vis",
            "dpt2m",
            "aptmp2m",
            "pwat",
            "hpbl",
            "crain",
            "cfrzr",
            "cicep",
            "csnow",
            "cpofp",
            "fzlvl",
            "vvel850",
            "vvel700",
            "vvel500",
            "tmpsfc",
            "icec",
            "icetk",
            "orog",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "hgt975",
            "hgt950",
            "hgt900",
            "hgt600",
            "hgt400",
            "hgt150",
            "hgt100",
            "tmp975",
            "tmp950",
            "tmp900",
            "tmp600",
            "tmp400",
            "tmp150",
            "tmp100",
            "rh975",
            "rh950",
            "rh900",
            "rh600",
            "rh400",
            "ugrd975",
            "vgrd975",
            "ugrd950",
            "vgrd950",
            "ugrd900",
            "vgrd900",
            "ugrd600",
            "vgrd600",
            "ugrd400",
            "vgrd400",
            "ugrd150",
            "vgrd150",
            "ugrd100",
            "vgrd100",
            "rh150",
            "rh100",
            "hgt800",
            "hgt750",
            "hgt650",
            "hgt550",
            "hgt450",
            "hgt350",
            "tmp800",
            "tmp750",
            "tmp650",
            "tmp550",
            "tmp450",
            "tmp350",
            "rh800",
            "rh750",
            "rh650",
            "rh550",
            "rh450",
            "rh350",
            "ugrd800",
            "vgrd800",
            "ugrd750",
            "vgrd750",
            "ugrd650",
            "vgrd650",
            "ugrd550",
            "vgrd550",
            "ugrd450",
            "vgrd450",
            "ugrd350",
            "vgrd350",
            "htsgw",
            "perpw",
            "dirpw",
            "wvhgt",
            "wvper",
            "wvdir",
            "swhgt",
            "swper",
            "swdir",
        ),
        accumulated_precipitation=False,
        companion_files=(
            CompanionFile(
                id="wave",
                variable_ids=("htsgw", "perpw", "dirpw", "wvhgt", "wvper", "wvdir", "swhgt", "swper", "swdir"),
            ),
        ),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "ptype",
            "cpofp",
            "fzlvl",
            "prmsl",
            "hgt1000",
            "hgt975",
            "hgt950",
            "hgt925",
            "hgt900",
            "hgt850",
            "hgt800",
            "hgt750",
            "hgt700",
            "hgt650",
            "hgt600",
            "hgt550",
            "hgt500",
            "hgt450",
            "hgt400",
            "hgt350",
            "hgt300",
            "hgt250",
            "hgt200",
            "hgt150",
            "hgt100",
            "tmp1000",
            "tmp975",
            "tmp950",
            "tmp925",
            "tmp900",
            "tmp850",
            "tmp800",
            "tmp750",
            "tmp700",
            "tmp650",
            "tmp600",
            "tmp550",
            "tmp500",
            "tmp450",
            "tmp400",
            "tmp350",
            "tmp300",
            "tmp250",
            "tmp200",
            "tmp150",
            "tmp100",
            "rh1000",
            "rh975",
            "rh950",
            "rh925",
            "rh900",
            "rh850",
            "rh800",
            "rh750",
            "rh700",
            "rh650",
            "rh600",
            "rh550",
            "rh500",
            "rh450",
            "rh400",
            "rh350",
            "rh300",
            "rh250",
            "rh200",
            "rh150",
            "rh100",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "cin",
            "vis",
            "dpt2m",
            "aptmp2m",
            "pwat",
            "hpbl",
            "vvel850",
            "vvel700",
            "vvel500",
            "thetae850",
            "cat300",
            "cat250",
            "cat200",
            "tmpsfc",
            "icec",
            "icetk",
            "htsgw",
            "perpw",
            "wvhgt",
            "wvper",
            "swhgt",
            "swper",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "orog",
        ),
        bundle_vector_ids=(
            "wind10m",
            "wind100m",
            "wind1000",
            "wind975",
            "wind950",
            "wind925",
            "wind900",
            "wind850",
            "wind800",
            "wind750",
            "wind700",
            "wind650",
            "wind600",
            "wind550",
            "wind500",
            "wind450",
            "wind400",
            "wind350",
            "wind300",
            "wind250",
            "wind200",
            "wind150",
            "wind100",
            "qflux850",
            "wave",
            "windwave",
            "swell",
        ),
        # Series companions for the point API's core rows, so
        # `/point?variables=tmp2m,wind10m` and the pinned temperature/wind
        # rows read one chunk each. Other sources opt in the same way.
        series_bundle_ids=("tmp2m", "dpt2m", "prate", "wind10m", "prmsl"),
        # ln TI1 over |lat| <= 85°, cos(lat)-weighted: ten 00Z/12Z runs
        # 2024-03 to 2026-06, F000/F024/F048, 29.4 million cells per level.
        cat_calibration=((300, -15.5314, 1.1545), (250, -15.8164, 1.1271), (200, -15.6885, 1.1422)),
    ),
    "ecmwf": SourceSpec(
        id="ecmwf",
        feed="ecmwf-open-data",
        packing="ccsds",
        manifest_model="ECMWF",
        product="ifs-0p25",
        latest_filename="latest-ecmwf.json",
        # Three-hourly through 144 hours, then six-hourly through 240.
        steps=((144, 3), (240, 6)),
        # The same pressure family and upper-air fills as GFS, from the
        # open data pressure-level records (``levtype`` ``pl``), so the two
        # models offer one set of layers — but for GFS's 975 / 950 / 900 and
        # 800 / 750 / 650 / 550 / 450 / 350 hPa, which the open data does not
        # carry; 600, 400, 150 and 100 hPa are
        # read after the soil, as on GFS. ECMWF ``msl`` is matched through
        # the registry's 0/3/0 alias. Then as much of the GFS surface, vertical-velocity and
        # ocean set as the open data carries, each under its GFS identity
        # through the registry's alternates: the interval-maximum gust
        # (``10fg`` / ``10fg3``, all zeros at the analysis, hence optional
        # there), the total cloud cover as a fraction, the most-unstable
        # CAPE, the 2 m dew point, the vertical velocity on the three
        # surfaces, the skin temperature and the sea ice thickness, and from
        # the cycle's ``wave`` stream the significant wave height, the peak
        # period and the mean direction — the direction an input only, like
        # spfh850, carried by the derived wave vector — and the soil
        # temperature and water in HTESSEL's four layers (0–7, 7–28, 28–100
        # and 100–289 cm; ``sot`` / ``vsw`` on ``levtype`` ``sol``), under
        # the GFS layer ids. Not in the open data:
        # the layer cloud covers, the visibility, the sea ice cover, and an
        # apparent temperature record.
        input_variable_ids=(
            "tmp2m",
            "tp",
            "ugrd10m",
            "vgrd10m",
            "prmsl",
            "hgt1000",
            "hgt925",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt300",
            "hgt250",
            "hgt200",
            "tmp1000",
            "tmp925",
            "tmp850",
            "tmp700",
            "tmp500",
            "tmp300",
            "tmp250",
            "tmp200",
            "rh1000",
            "rh925",
            "rh850",
            "rh700",
            "rh500",
            "rh300",
            "rh250",
            "rh200",
            "spfh850",
            "ugrd1000",
            "vgrd1000",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd700",
            "vgrd700",
            "ugrd500",
            "vgrd500",
            "ugrd300",
            "vgrd300",
            "ugrd250",
            "vgrd250",
            "ugrd200",
            "vgrd200",
            "gust",
            "tcdc",
            "cape",
            "dpt2m",
            "ptypeec",
            "vvel850",
            "vvel700",
            "vvel500",
            "tmpsfc",
            "icetk",
            "orog",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "hgt600",
            "hgt400",
            "hgt150",
            "hgt100",
            "tmp600",
            "tmp400",
            "tmp150",
            "tmp100",
            "rh600",
            "rh400",
            "ugrd600",
            "vgrd600",
            "ugrd400",
            "vgrd400",
            "ugrd150",
            "vgrd150",
            "ugrd100",
            "vgrd100",
            "rh150",
            "rh100",
            "htsgw",
            "perpw",
            "dirpw",
            *ECMWF_ENSEMBLE_PRODUCT_IDS,
        ),
        accumulated_precipitation=True,
        companion_files=(
            CompanionFile(id="wave", variable_ids=("htsgw", "perpw", "dirpw")),
            CompanionFile(id="ep", variable_ids=ECMWF_ENSEMBLE_PRODUCT_IDS),
        ),
        optional_at_analysis=("gust",),
        statistical_processes=(("prate", 0), ("gust", 2)),
        variable_first_hours=tuple(
            (probability_id, ECMWF_PROBABILITY_FIRST_HOUR) for probability_id in CMAGEPS_PROBABILITY_IDS
        ),
        variable_step_hours=tuple(
            (probability_id, ECMWF_PROBABILITY_STEP_HOURS) for probability_id in CMAGEPS_PROBABILITY_IDS
        ),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            *CMAGEPS_PROBABILITY_IDS,
            "ptypeec",
            "prmsl",
            ensemble_spread_id("prmsl"),
            "hgt1000",
            "hgt925",
            "hgt850",
            "hgt700",
            "hgt600",
            "hgt500",
            ensemble_spread_id("hgt500"),
            "hgt400",
            "hgt300",
            "hgt250",
            "hgt200",
            "hgt150",
            "hgt100",
            "tmp1000",
            "tmp925",
            "tmp850",
            ensemble_spread_id("tmp850"),
            "tmp700",
            "tmp600",
            "tmp500",
            "tmp400",
            "tmp300",
            "tmp250",
            "tmp200",
            "tmp150",
            "tmp100",
            "rh1000",
            "rh925",
            "rh850",
            "rh700",
            "rh600",
            "rh500",
            "rh400",
            "rh300",
            "rh250",
            "rh200",
            "rh150",
            "rh100",
            "gust",
            "tcdc",
            "cape",
            "dpt2m",
            "vvel850",
            "vvel700",
            "vvel500",
            "thetae850",
            "cat300",
            "cat250",
            "cat200",
            "tmpsfc",
            "icetk",
            "htsgw",
            "perpw",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "orog",
        ),
        bundle_vector_ids=(
            "wind10m",
            "wind1000",
            "wind925",
            "wind850",
            "wind700",
            "wind600",
            "wind500",
            "wind400",
            "wind300",
            "wind250",
            "wind200",
            "wind150",
            "wind100",
            "qflux850",
            "wave",
        ),
        # The GFS fit's runs, leads and cells, from the open data records.
        cat_calibration=((300, -15.8093, 1.1601), (250, -16.0237, 1.1220), (200, -15.9364, 1.1154)),
    ),
    # The same records as ``ecmwf`` from the same cycle at the model's full
    # 0.1° regular grid (the ``0p1`` objects ECMWF has published since the
    # 2026-10-20 06z cycle), landing about two hours after the 0p25 set. At
    # this resolution the ``oper`` stream is split into ``sfc`` and ``pl``
    # objects, which the fetch stage reassembles so the converter sees one
    # frame per step as for ``ecmwf``. Grid, tile and ladder as ``ifshres``.
    "ifs": SourceSpec(
        id="ifs",
        feed="ecmwf-open-data",
        packing="ccsds",
        manifest_model="IFS",
        product="ifs-0p1",
        latest_filename="latest-ifs.json",
        steps=((144, 3), (240, 6)),
        # Inputs, companions, bundles and axis rules as ``ecmwf``.
        input_variable_ids=(
            "tmp2m",
            "tp",
            "ugrd10m",
            "vgrd10m",
            "prmsl",
            "hgt1000",
            "hgt925",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt300",
            "hgt250",
            "hgt200",
            "tmp1000",
            "tmp925",
            "tmp850",
            "tmp700",
            "tmp500",
            "tmp300",
            "tmp250",
            "tmp200",
            "rh1000",
            "rh925",
            "rh850",
            "rh700",
            "rh500",
            "rh300",
            "rh250",
            "rh200",
            "spfh850",
            "ugrd1000",
            "vgrd1000",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd700",
            "vgrd700",
            "ugrd500",
            "vgrd500",
            "ugrd300",
            "vgrd300",
            "ugrd250",
            "vgrd250",
            "ugrd200",
            "vgrd200",
            "gust",
            "tcdc",
            "cape",
            "dpt2m",
            "ptypeec",
            "vvel850",
            "vvel700",
            "vvel500",
            "tmpsfc",
            "icetk",
            "orog",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "hgt600",
            "hgt400",
            "hgt150",
            "hgt100",
            "tmp600",
            "tmp400",
            "tmp150",
            "tmp100",
            "rh600",
            "rh400",
            "ugrd600",
            "vgrd600",
            "ugrd400",
            "vgrd400",
            "ugrd150",
            "vgrd150",
            "ugrd100",
            "vgrd100",
            "rh150",
            "rh100",
            "htsgw",
            "perpw",
            "dirpw",
        ),
        accumulated_precipitation=True,
        companion_files=(CompanionFile(id="wave", variable_ids=("htsgw", "perpw", "dirpw")),),
        optional_at_analysis=("gust",),
        statistical_processes=(("prate", 0), ("gust", 2)),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "ptypeec",
            "prmsl",
            "hgt1000",
            "hgt925",
            "hgt850",
            "hgt700",
            "hgt600",
            "hgt500",
            "hgt400",
            "hgt300",
            "hgt250",
            "hgt200",
            "hgt150",
            "hgt100",
            "tmp1000",
            "tmp925",
            "tmp850",
            "tmp700",
            "tmp600",
            "tmp500",
            "tmp400",
            "tmp300",
            "tmp250",
            "tmp200",
            "tmp150",
            "tmp100",
            "rh1000",
            "rh925",
            "rh850",
            "rh700",
            "rh600",
            "rh500",
            "rh400",
            "rh300",
            "rh250",
            "rh200",
            "rh150",
            "rh100",
            "gust",
            "tcdc",
            "cape",
            "dpt2m",
            "vvel850",
            "vvel700",
            "vvel500",
            "thetae850",
            "cat300",
            "cat250",
            "cat200",
            "tmpsfc",
            "icetk",
            "htsgw",
            "perpw",
            "tsoil1",
            "tsoil2",
            "tsoil3",
            "tsoil4",
            "soilw1",
            "soilw2",
            "soilw3",
            "soilw4",
            "orog",
        ),
        bundle_vector_ids=(
            "wind10m",
            "wind1000",
            "wind925",
            "wind850",
            "wind700",
            "wind600",
            "wind500",
            "wind400",
            "wind300",
            "wind250",
            "wind200",
            "wind150",
            "wind100",
            "qflux850",
            "wave",
        ),
        production_grid=(3600, 1801),
        tile=(90, 95),
        variant_factors=(2, 4),
        # The 0.25° fit of ``ecmwf``, pending a refit on 0.1° runs.
        cat_calibration=((300, -15.8093, 1.1601), (250, -16.0237, 1.1220), (200, -15.9364, 1.1154)),
    ),
    # ECMWF's data-driven model, AIFS Single, from the same open data
    # service under ``aifs-single/0p25/`` — an ``oper`` and a ``wave``
    # stream with the IFS ``.index`` shape, CCSDS-packed on the same 0.25°
    # grid, every cycle six-hourly to 360 hours (no short cycles), landing
    # about five and a half hours after the cycle.
    "aifs": SourceSpec(
        id="aifs",
        feed="ecmwf-open-data",
        packing="ccsds",
        manifest_model="AIFS",
        product="aifs-single-0p25",
        latest_filename="latest-aifs.json",
        steps=((360, 6),),
        # What the IFS source publishes, less what AIFS does not carry — no
        # relative humidity on the pressure levels (``q`` only, so the
        # ``rh`` fills are absent while the 850 hPa specific humidity still
        # feeds the vapour flux and the equivalent potential temperature),
        # no gust, no CAPE, no sea ice thickness, and a mean rather than a
        # peak wave period, which is not the same field and is left out —
        # plus the three layer cloud covers IFS open data lacks. Its run
        # total ``tp`` is in millimetres under the WMO 0/1/52, its ``tcc``
        # the WMO 0/6/1 in percent from the ground surface up, and the
        # layers sit on the ECMWF layer boundaries; the registry's
        # alternates accept all five under the GFS identities. Its soil is
        # the IFS's top two layers (0–7 and 7–28 cm), all AIFS open data
        # carries, the water content with a bitmap over the sea.
        input_variable_ids=(
            "tmp2m",
            "tp",
            "ugrd10m",
            "vgrd10m",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt250",
            "tmp925",
            "tmp850",
            "tmp500",
            "spfh850",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd250",
            "vgrd250",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "dpt2m",
            "vvel850",
            "vvel700",
            "vvel500",
            "tmpsfc",
            "orog",
            "tsoil1",
            "tsoil2",
            "soilw1",
            "soilw2",
            "htsgw",
            "dirpw",
        ),
        accumulated_precipitation=True,
        companion_files=(CompanionFile(id="wave", variable_ids=("htsgw", "dirpw")),),
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt250",
            "tmp925",
            "tmp850",
            "tmp500",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "dpt2m",
            "vvel850",
            "vvel700",
            "vvel500",
            "thetae850",
            "tmpsfc",
            "htsgw",
            "tsoil1",
            "tsoil2",
            "soilw1",
            "soilw2",
            "orog",
        ),
        bundle_vector_ids=("wind10m", "wind925", "wind850", "wind250", "qflux850", "wave"),
    ),
    # ECMWF IFS HRES, the deterministic high-resolution forecast on its
    # native O1280 grid (~9 km), as Open-Meteo redistributes it: one ``.om``
    # file per time step on ``s3://openmeteo/data_spatial/ecmwf_ifs/``, every
    # variable of a step in one file. The ``om2nc`` tool
    # (:mod:`xuebuild.om2nccli`) reads the byte ranges of the variables asked
    # for, resamples the reduced Gaussian grid onto a regular 0.1° one by
    # nearest neighbour — the cell selection the Open-Meteo API itself makes
    # — and writes one CF NetCDF series per variable, so this is a
    # ``series_file`` source (the first that is not an observation) and
    # neither encoder ever learns the Gaussian arithmetic. Two cycles a day
    # (00Z and 12Z, ``cycle_hours`` 12: the 06/18Z cycles reach only 144
    # hours, which one ``horizon_hours`` cannot express), landing about six
    # and a half hours after the cycle. The variable set is the GFS surface
    # diagnostics and the sflux radiation, so a layer survives a switch
    # between the models; Open-Meteo carries no pressure levels, no waves and
    # no ice cover, which ``ifs`` provides at the same 0.1° grid.
    # Precipitation arrives as the total over the interval since the previous
    # native step (``interval_precipitation``, the registry's ``apcp``), the
    # radiation as that interval's mean and the gust as its maximum, which is
    # what ``statistical_processes`` declares; none of the three exists at
    # the analysis.
    "ifshres": SourceSpec(
        id="ifshres",
        feed="open-meteo",
        manifest_model="ECMWF-HRES",
        product="ifs-hres-0p1",
        latest_filename="latest-ifshres.json",
        # Hourly through 90 hours, three-hourly to 144, six-hourly to 360:
        # 145 frames, the run's own native output cadence.
        steps=((90, 1), (144, 3), (360, 6)),
        input_variable_ids=(
            "tmp2m",
            "apcp",
            "ugrd10m",
            "vgrd10m",
            "dswrf",
            "prmsl",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "dpt2m",
            "vis",
            "tmpsfc",
            "icetk",
        ),
        accumulated_precipitation=False,
        interval_precipitation=True,
        optional_at_analysis=("apcp", "dswrf", "gust"),
        statistical_processes=(("prate", 0), ("dswrf", 0), ("gust", 2)),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "dswrf",
            "prmsl",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "vis",
            "dpt2m",
            "tmpsfc",
            "icetk",
        ),
        bundle_vector_ids=("wind10m",),
        # The 0.1° global grid om2nc resamples onto: −180 to 179.9 and both
        # poles, the 0.25° grid's shape at two and a half times its step.
        production_grid=(3600, 1801),
        # 90 x 95 cells is 9° x 9.5° — 40 x 19 = 760 tiles, the last row 91
        # cells high (1801 = 18 x 95 + 91). The tidy divisors of 1800 leave a
        # one-row tile at the south pole instead, which is why the height is
        # not one of them.
        tile=(90, 95),
        # Two rungs: a full plane is 6.5 M cells, past the shell's frame
        # budget, so a view of the whole world plays the half (1800 x 901,
        # about a full GFS plane) or the quarter on a small device.
        variant_factors=(2, 4),
        # om2nc fetches the steps of one variable in parallel; the bucket is
        # S3 and answers a burst.
        fetch_concurrency=8,
        series_file=True,
        open_meteo="ecmwf_ifs",
        cycle_hours=12,
    ),
    # GFS surface flux files on the native ~13 km T1534 Gaussian grid
    # (3072x1536; GDAL reports a uniform geoTransform, which stays what the
    # bundles' regular fields say, a tiny deviation from the true Gaussian
    # latitudes below any filter's resolution, and the true ones are declared
    # beside it for whatever names a place).
    # Adds the dswrf solar-radiation layer; prate is de-averaged from the
    # window-cumulative PRATE averages.
    "sflux": SourceSpec(
        id="sflux",
        feed="noaa-sflux",
        manifest_model="GFS-SFLUX",
        product="sfluxgrb",
        latest_filename="latest-sflux.json",
        # Same cadence as pgrb2: hourly through f120, three-hourly to f240.
        steps=((120, 1), (240, 3)),
        input_variable_ids=("tmp2m", "prate_ave", "ugrd10m", "vgrd10m", "dswrf", "orog"),
        accumulated_precipitation=False,
        averaged_precipitation=True,
        optional_at_analysis=("prate_ave",),
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=("tmp2m", "prate", "dswrf", "orog"),
        bundle_vector_ids=("wind10m",),
        series_bundle_ids=("tmp2m", "prate", "dswrf", "wind10m"),
        production_grid=(3072, 1536),
        # 3072 x 1536 divides exactly into 32 x 16 = 512 tiles with no
        # clipped edge, at about the same 11-degree ground scale as the
        # 0p25 grid's 48 x 52.
        tile=(96, 96),
        gaussian_n=768,
    ),
    # NOAA HRRR: the 3 km convection-allowing model over the contiguous
    # United States, a new cycle every hour, hourly to F18 (the four
    # synoptic cycles run to F48, which is not published here so every
    # cycle reads the same; a build that names one of them may ask for it). Computed on a Lambert conformal conic grid
    # (1799 x 1059), which the bundles carry as it is, its winds turned to east
    # and north (xuebuild/reproject.py). The records come from the
    # 2-D surface file (``wrfsfcf``), which carries the surface set and a
    # handful of pressure levels: no 250 hPa height, no isobaric humidity
    # (dew point instead), no apparent temperature. Its sea level pressure
    # is the MAPS reduction (``MSLMA``, matched through the registry's
    # 0/3/198 alias), and the composite reflectivity the model forecasts is
    # published under the radar mosaic's ``cref`` — the same quantity in
    # the same unit, so the shell draws the forecast the way it draws the
    # observation.
    "hrrr": SourceSpec(
        id="hrrr",
        feed="noaa-hrrr",
        manifest_model="HRRR",
        product="wrfsfc",
        latest_filename="latest-hrrr.json",
        steps=((18, 1),),
        input_variable_ids=(
            "tmp2m",
            "prate",
            "ugrd10m",
            "vgrd10m",
            "ugrd80m",
            "vgrd80m",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "tmp925",
            "tmp850",
            "tmp500",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd250",
            "vgrd250",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "vis",
            "dpt2m",
            "cpofp",
            "fzlvl",
            "cref",
            "orog",
        ),
        accumulated_precipitation=False,
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "tmp925",
            "tmp850",
            "tmp500",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "vis",
            "dpt2m",
            "cpofp",
            "fzlvl",
            "cref",
            "orog",
        ),
        bundle_vector_ids=("wind10m", "wind80m", "wind925", "wind850", "wind250"),
        # The model's own domain, 3 km Lambert conformal.
        production_grid=(1799, 1059),
        # 64 x 64 cells is 192 km: 29 x 17 = 493 tiles, each a series of
        # nineteen 4 KB planes.
        tile=(64, 64),
        cycle_hours=1,
        long_cycles=(0, 6, 12, 18),
        long_cycle_steps=((48, 1),),
        grid_relative_winds=True,
    ),
    # NOAA RRFS, the convection-allowing model that replaced the NAM, with its
    # smoke and dust inline (RRFS-SD): the deterministic run's CONUS output, on
    # the very grid HRRR's is, so the same domain and tile. The
    # synoptic cycles run to F84 and the others stop at F18, which HRRR covers,
    # so only the long ones are published. The surface set and the smoke and
    # dust are in ``2dfld``, the isobaric levels in ``prslev`` beside it.
    "rrfs": SourceSpec(
        id="rrfs",
        feed="noaa-rrfs",
        manifest_model="RRFS",
        product="2dfld.3km.conus",
        latest_filename="latest-rrfs.json",
        steps=((84, 1),),
        companion_files=(CompanionFile(id="prslev", variable_ids=RRFS_ISOBARIC_IDS),),
        input_variable_ids=(
            "tmp2m",
            "prate",
            "ugrd10m",
            "vgrd10m",
            "ugrd80m",
            "vgrd80m",
            "prmsl",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "vis",
            "dpt2m",
            "cpofp",
            "fzlvl",
            "cref",
            "orog",
            *SMOKE_DUST_VARIABLE_IDS,
            *RRFS_ISOBARIC_IDS,
        ),
        accumulated_precipitation=False,
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt250",
            "tmp925",
            "tmp850",
            "tmp500",
            "gust",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "cape",
            "vis",
            "dpt2m",
            "cpofp",
            "fzlvl",
            "cref",
            "orog",
            *SMOKE_DUST_VARIABLE_IDS,
        ),
        bundle_vector_ids=("wind10m", "wind80m", "wind925", "wind850", "wind250"),
        production_grid=(1799, 1059),
        tile=(64, 64),
        fetch_concurrency=8,
        grid_relative_winds=True,
    ),
    # WOOF-NAM, Recast's GPU port of the NAM (NMMB) that NOAA retired: the
    # ``awphys`` output on NCEP grid 218, 12.19 km Lambert conformal over
    # North America, in NOAA's NAM file layout under NCEP's centre number
    # with a generating process of its own, so every record is read by the
    # rules the NOAA sources are. Four cycles a day to F84, each started
    # from the GFS analysis and complete some four hours twenty minutes
    # after it. Not a NOAA forecast: CC BY 4.0, credited to Recast. The
    # files carry no precipitation rate: ``APCP`` is the total since the
    # start of a window that resets every twelve hours (``0-5 hour acc``,
    # ``12-13 hour acc``), differenced into the rate within each window
    # (``windowed_precipitation``); the analysis's covers no interval and
    # is not read. Where a forecast hour is a multiple of three past its
    # window's first three, the file carries the last three hours' total as
    # a second ``APCP`` record, which the fetch leaves behind.
    "woofnam": SourceSpec(
        id="woofnam",
        feed="recast-woof-nam",
        manifest_model="WOOF-NAM",
        product="awphys",
        latest_filename="latest-woofnam.json",
        steps=((84, 1),),
        input_variable_ids=(
            "tmp2m",
            "apcp",
            "ugrd10m",
            "vgrd10m",
            "ugrd80m",
            "vgrd80m",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt250",
            "tmp925",
            "tmp850",
            "tmp500",
            "ugrd925",
            "vgrd925",
            "ugrd850",
            "vgrd850",
            "ugrd250",
            "vgrd250",
            "gust",
            "tcdc",
            "cape",
            "vis",
            "cref",
            "dpt2m",
            "fzlvl",
            "orog",
        ),
        accumulated_precipitation=False,
        windowed_precipitation=True,
        optional_at_analysis=("apcp",),
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "prmsl",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt250",
            "tmp925",
            "tmp850",
            "tmp500",
            "gust",
            "tcdc",
            "cape",
            "vis",
            "cref",
            "dpt2m",
            "fzlvl",
            "orog",
        ),
        bundle_vector_ids=("wind10m", "wind80m", "wind925", "wind850", "wind250"),
        production_grid=(614, 428),
        # 16 x 16 cells is 195 km, the ground an HRRR tile covers: 39 x 27 =
        # 1053 tiles.
        tile=(16, 16),
        grid_relative_winds=True,
    ),
    # GEFS-Aerosols: the GEFS cycle's ``chem`` member, the GOCART aerosol
    # model coupled to the GFS, whose two-dimensional output sits beside the
    # ensemble on NOAA's GEFS bucket at 0.25° (``chem/pgrb2ap25/``,
    # ``a2d_0p25``: the only product of the member at that resolution),
    # three-hourly to 120 hours from every cycle, complete some six hours
    # after it. Every record is GRIB2 template 4.48, an aerosol product
    # whose identity is the parameter block plus the aerosol block beside
    # it (variables.py ``AerosolIdentity``); the ``.idx`` sidecar and the
    # pgrb2 record path read it. The aerosol optical depth at 550 nm, total
    # and by species, and the surface concentrations of fine and coarse
    # particulate matter — the forecast that pairs with the satellite
    # sources' Dust RGB and DEBRA confidence. No temperature and no rain,
    # so the core set is the total optical depth alone.
    "gefsaero": SourceSpec(
        id="gefsaero",
        feed="noaa-gefs-aerosols",
        manifest_model="GEFS-AEROSOLS",
        product="chem-a2d-0p25",
        latest_filename="latest-gefsaero.json",
        steps=((120, 3),),
        input_variable_ids=AEROSOL_VARIABLE_IDS,
        accumulated_precipitation=False,
        bundle_scalar_ids=AEROSOL_VARIABLE_IDS,
        core_bundle_ids=("aod",),
    ),
    # CMA-CW v1.0/DUST, the China Meteorological Administration's sand and
    # dust storm forecast for the WMO SDS-WAS Asian Center, exchanged
    # through WMO WIS2 as ``core`` data. Every lead time is one uncompressed
    # NetCDF classic file of some 112 MB, nearly all of it four
    # pressure-level fields, on two WIS2 global caches that each miss a few
    # files of a run but between them hold all of it; the fetch
    # (xuebuild/cmadust.py) reads the header and the two surface fields of
    # each file by byte range, a megabyte apiece, and writes one CF series
    # per variable (``cmadust.<run>.<variable>.nc``), so this is a
    # ``series_file`` forecast like ``ifshres`` and neither encoder learns
    # the product. The grid is the model's own, 0.15° from 25°E to 150.1°E
    # and 15°N to 60°N; the file runs south first, which GDAL turns
    # north-up as it does every ascending series. Two cycles a day (00Z and
    # 12Z), landing about seven and a quarter hours after the cycle. The
    # surface concentration is the core: it is the field an air-quality
    # reader looks for, the dust optical depth the one a satellite image
    # is compared with. A plane is a quarter of a GFS plane, so there is no
    # ladder.
    "cmadust": SourceSpec(
        id="cmadust",
        feed="cmadust",
        manifest_model="CMA-CW-DUST",
        product="cma-cw-dust-0p15",
        latest_filename="latest-cmadust.json",
        # Hourly through 72 hours, three-hourly to 168: 105 frames, a file
        # each.
        steps=((72, 1), (168, 3)),
        input_variable_ids=("dustsfc", "aoddust"),
        accumulated_precipitation=False,
        bundle_scalar_ids=("dustsfc", "aoddust"),
        core_bundle_ids=("dustsfc",),
        production_grid=(835, 301),
        # 56 x 43 cells is 8.4° x 6.45°: 15 x 7 = 105 tiles, the rows exact
        # (301 = 7 x 43) and the last column 51 cells wide, about the cell
        # count of the GFS tile.
        tile=(56, 43),
        variant_factors=(),
        # Each frame is two or three Range reads on a public S3 bucket.
        fetch_concurrency=8,
        series_file=True,
        cycle_hours=12,
    ),
    # SILAM v6.1, the Finnish Meteorological Institute's global air-quality
    # forecast on a 0.2° grid, from FMI's AWS open data bucket
    # (``fmi-opendata-silam-surface-netcdf``). One NetCDF-4 file per field
    # and forecast day, 24 hourly frames from +1 h; the fetch
    # (xuebuild/silam.py) reads the five day files of each field and writes
    # one CF series per variable (``silam.<run>.<variable>.nc``), so this is
    # a ``series_file`` forecast like ``cmadust``. The run starts at +1 h:
    # each value is the mean over the hour ending at its time, and the bucket
    # carries no analysis. Total PM2.5 and PM10 on the GEFS-Aerosols
    # identities, every aerosol the model carries (dust, sea salt, sulphate,
    # smoke, anthropogenic); the bucket has no dust-only field.
    "silam": SourceSpec(
        id="silam",
        feed="fmi-silam",
        manifest_model="SILAM",
        product="silam-glob02",
        latest_filename="latest-silam.json",
        # Hourly through 72 hours, three-hourly to 120: 88 frames.
        steps=((72, 1), (120, 3)),
        first_hour=1,
        input_variable_ids=("pm25", "pm10"),
        accumulated_precipitation=False,
        bundle_scalar_ids=("pm25", "pm10"),
        core_bundle_ids=("pm25",),
        production_grid=(1800, 897),
        # 1800 x 897 divides exactly into 30 x 13 = 390 tiles of 12° x 13.8°,
        # about the 0p25 grid's 48 x 52 on the ground.
        tile=(60, 69),
        # Ten day files of some 35 MB on S3.
        fetch_concurrency=4,
        series_file=True,
        cycle_hours=24,
    ),
    # NCEP CFSv2 member 01, nine months of six-hourly output from the 00Z
    # and 12Z cycles, fetched as one series-major object per variable
    # (docs/contribution/sources.md, "cfs"). The horizon is a calendar, not
    # a count: a run ends at the first 00Z of the tenth calendar month after
    # its cycle (6564 to 6888 hours), and a source carries one axis, so the
    # published one is what every cycle reaches: 6552 hours, 1092 frames.
    "cfs": SourceSpec(
        id="cfs",
        feed="noaa-cfs",
        manifest_model="CFSv2",
        product="time-grib-01",
        latest_filename="latest-cfs.json",
        steps=((6552, 6),),
        first_hour=6,
        cycle_hours=12,
        input_variable_ids=(
            "tmp2m",
            "prate",
            "ugrd10m",
            "vgrd10m",
            "tcdc",
            "dswrf",
            "tmpsfc",
            "icec",
            "icetk",
            # The pressure-level family, on its own 1° grid (below).
            *CFS_PGB_IDS,
        ),
        # The pressure-level and sea level pressure series are published on a
        # regular 1° grid rather than the T126 Gaussian grid the surface
        # series use, so they are a grid family: their records are fetched
        # into a sibling frame file of their own and every bundle built from
        # them carries the 1° grid. 90 x 91 cells cuts it into 4 x 2 = 8
        # tiles, the same shape as the surface grid's, with the last tile row
        # one cell short of the pole row (181 = 91 + 90).
        companion_files=(CompanionFile(id="pgb", variable_ids=CFS_PGB_IDS, production_grid=(360, 181), tile=(90, 91)),),
        # PRATE is already a rate; nothing is de-accumulated or de-averaged.
        accumulated_precipitation=False,
        # NCEP encodes every CFSv2 record as product definition template 4.0
        # (an instantaneous field), but the three flux quantities are means
        # over the six hours ending at the frame. The metadata says what the
        # values are, not what the template claims.
        statistical_processes=(("prate", 0), ("dswrf", 0), ("tcdc", 0)),
        # The seven surface scalars on the Gaussian grid, then the thirteen
        # the 1° family publishes: sea level pressure, the geopotential
        # height and temperature on the surfaces CFSv2 writes a series for,
        # and the 500 hPa vertical velocity. The specific humidities are
        # read and never published — they ship inside the vapour flux the
        # converter derives from them and the wind on their surface.
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "tcdc",
            "dswrf",
            "tmpsfc",
            "icec",
            "icetk",
            "prmsl",
            "hgt1000",
            "hgt850",
            "hgt700",
            "hgt500",
            "hgt200",
            "tmp1000",
            "tmp850",
            "tmp700",
            "tmp500",
            "tmp250",
            "tmp200",
            "vvel500",
        ),
        bundle_vector_ids=(
            "wind10m",
            "wind1000",
            "wind925",
            "wind850",
            "wind700",
            "wind500",
            "wind250",
            "wind200",
            "qflux925",
            "qflux850",
            "qflux700",
            "qflux500",
        ),
        core_bundle_ids=("tmp2m", "prate"),
        production_grid=(384, 190),
        # 96 x 95 cells cuts the grid into 4 x 2 = 8 tiles with no clipped
        # edge, about 90° x 90° of ground: a whole plane is 73 000 cells, so
        # a tile is what keeps one cell's nine-month series to a few
        # hundred kilobytes rather than the whole grid's.
        tile=(96, 95),
        gaussian_n=95,
    ),
    # DWD ICON-EU: the European nest of DWD's ICON model at 0.0625° (about
    # 7 km), already on a regular latitude/longitude grid, so nothing is
    # resampled: 1377 x 657 cells, centres from 23.5°W to 62.5°E and 29.5°N
    # to 70.5°N. DWD's open data server writes one bzip2-compressed GRIB2
    # field per parameter and step (``icon-eu/grib/<HH>/<param>/``, no
    # index), CCSDS packed, and keeps only about a day of cycles; the fetch
    # decompresses, joins and repacks each frame. The 00/06/12/18Z cycles
    # run to 120 hours, hourly to 78 and three-hourly after; the cycles
    # between stop at 30 hours and are not published. A basic set: the
    # temperature, the run-total ``TOT_PREC`` (the WMO 0/1/52 in kg/m² that
    # AIFS writes, under the same alternate) de-accumulated into the rate,
    # the 10 m wind pair, the sea level pressure, ``VMAX_10M`` (the maximum
    # gust over the hour or three hours ending at the step, ECMWF's gust
    # alternate; an empty interval at the analysis), ``CLCT`` (the total
    # cloud cover on the ground surface in percent, AIFS's alternate) and the
    # terrain ``HSURF`` (the geometric height 0/3/6 in metres, one
    # time-invariant object per cycle).
    "iconeu": SourceSpec(
        id="iconeu",
        feed="dwd-icon-eu",
        packing="ccsds",
        manifest_model="ICON-EU",
        product="iconeu",
        latest_filename="latest-iconeu.json",
        # Hourly through 78 hours, three-hourly to 120: 93 frames.
        steps=((78, 1), (120, 3)),
        input_variable_ids=("tmp2m", "tp", "ugrd10m", "vgrd10m", "prmsl", "gust", "tcdc", "orog"),
        accumulated_precipitation=True,
        optional_at_analysis=("gust",),
        statistical_processes=(("prate", 0), ("gust", 2)),
        bundle_scalar_ids=("tmp2m", "prate", "prmsl", "gust", "tcdc", "orog"),
        bundle_vector_ids=("wind10m",),
        production_grid=(1377, 657),
        # 81 x 73 cells (about 5° x 4.6°) divides the grid exactly into
        # 17 x 9 = 153 tiles with no clipped edge.
        tile=(81, 73),
        # Each frame is one request per parameter to DWD's server.
        fetch_concurrency=8,
    ),
    # Météo-France ARPEGE, the global model, on its 0.25° GLOB025 grid —
    # the GFS grid, 0°E to 359.75°E and pole to pole. Météo-France publishes
    # it on data.gouv.fr as packages: the surface package ``SP1`` of a cycle
    # is four multi-field GRIB2 objects on an S3 bucket, one per range of
    # steps (0–24, 25–48, 49–72, 73–102 hours), CCSDS packed, no index. The
    # fetch downloads the packages the axis reaches and cuts one frame per
    # step out of them by the records' GRIB2 identities. Every cycle runs to
    # 102 hours, hourly to 48 and three-hourly after. The same basic set as
    # ``iconeu``: the run-total ``tp`` (WMO 0/1/52 in kg/m²) has no record
    # at the analysis, where a run total is zero by definition, so the fetch
    # writes that zero record for the converter to difference the first step
    # against; the gust is the maximum over the hour ending at each step, and
    # the total cloud cover is the WMO 0/6/1 on the ground surface. The
    # terrain (the geometric height 0/3/6 in metres) is not in ``SP1``: the
    # fetch reads its one record out of the first ``SP2`` package by Range.
    "arpege": SourceSpec(
        id="arpege",
        feed="meteofrance-arpege",
        packing="ccsds",
        manifest_model="ARPEGE",
        product="arpege",
        latest_filename="latest-arpege.json",
        # Hourly through 48 hours, three-hourly to 102: 67 frames.
        steps=((48, 1), (102, 3)),
        input_variable_ids=("tmp2m", "tp", "ugrd10m", "vgrd10m", "prmsl", "gust", "tcdc", "orog"),
        accumulated_precipitation=True,
        optional_at_analysis=("gust",),
        statistical_processes=(("prate", 0), ("gust", 2)),
        bundle_scalar_ids=("tmp2m", "prate", "prmsl", "gust", "tcdc", "orog"),
        bundle_vector_ids=("wind10m",),
    ),
    # JMA GSM, the Japan Meteorological Agency's global spectral model, as
    # WMO exchanges it: the 1.25° grid (288 x 145, 0°E to 358.75°E and pole
    # to pole) GISC Tokyo serves on its open directory with no registration
    # — the low-resolution product the WMO data policy makes essential. A
    # cycle is two multi-field GRIB2 objects, simple packed: 0 to 132 hours
    # six-hourly (about 140 MB, from every cycle) and 144 to 264 hours
    # twelve-hourly (about 70 MB, from the 00Z and 12Z cycles alone), which
    # the fetch downloads whole and cuts one frame per step out of by the
    # records' GRIB2 identities, the ARPEGE way. Only the 00Z and 12Z cycles
    # are read, so every published run reaches 264 hours. The objects carry
    # the height, temperature and wind on seventeen isobaric surfaces from
    # 1000 to 10 hPa, the relative humidity and the vertical velocity from
    # 1000 to 300 hPa, the relative vorticity on 925, 700, 500 and 250 hPa,
    # the sea-level pressure, the 2 m temperature and relative humidity, the
    # 10 m wind and the run-total precipitation, and all of it is read. The
    # precipitation is the run total under the WMO 0/1/8 (GDAL's
    # ``APCP<hours>``), which ``tp`` takes by its interval starting at the
    # run (``accumulation-from-start``) and the converter de-accumulates
    # into the rate; the objects carry none at the analysis, so the fetch
    # writes a zero record there (``grib2.zero_accumulation_at_analysis``),
    # as for ARPEGE.
    "gsm": SourceSpec(
        id="gsm",
        feed="jma-gisc",
        manifest_model="GSM",
        product="gsm-gpv-1p25",
        latest_filename="latest-gsm.json",
        # Six-hourly through 132 hours, twelve-hourly to 264: 34 frames.
        steps=((132, 6), (264, 12)),
        input_variable_ids=(
            "tmp2m",
            "tp",
            "rh2m",
            "ugrd10m",
            "vgrd10m",
            "prmsl",
            *(f"hgt{level}" for level in GSM_LEVELS_HPA),
            *(f"tmp{level}" for level in GSM_LEVELS_HPA),
            *(f"rh{level}" for level in GSM_HUMIDITY_LEVELS_HPA),
            *(f"vvel{level}" for level in GSM_HUMIDITY_LEVELS_HPA),
            *(f"relv{level}" for level in GSM_VORTICITY_LEVELS_HPA),
            *(f"{component}{level}" for level in GSM_LEVELS_HPA for component in ("ugrd", "vgrd")),
        ),
        accumulated_precipitation=True,
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "prmsl",
            "rh2m",
            *(f"hgt{level}" for level in GSM_LEVELS_HPA),
            *(f"tmp{level}" for level in GSM_LEVELS_HPA),
            *(f"rh{level}" for level in GSM_HUMIDITY_LEVELS_HPA),
            *(f"vvel{level}" for level in GSM_HUMIDITY_LEVELS_HPA),
            *(f"relv{level}" for level in GSM_VORTICITY_LEVELS_HPA),
        ),
        bundle_vector_ids=("wind10m", *(f"wind{level}" for level in GSM_LEVELS_HPA)),
        production_grid=(288, 145),
        # 48 x 29 cells is 60° x 36.25°: 6 x 5 = 30 tiles with no clipped
        # edge. A whole plane is 41,760 cells, so there is no ladder.
        tile=(48, 29),
        variant_factors=(),
        cycle_hours=12,
    ),
    # CMA GRAPES GEPS v1.3, the China Meteorological Administration's
    # global ensemble (30 perturbed members and the control), as WMO WIS2
    # exchanges it: no members, one file of ensemble products per lead time
    # on the two global caches (xuebuild/cmageps.py), each record matched by
    # the ``template-ensemble`` rules of the registry. The ensemble's centre
    # is published under the deterministic identities, with the block that
    # says which statistic it is (``ensembles``): the mean of the 500 hPa
    # height and the sea-level pressure, the only centre CMA writes of them,
    # and the median (50th percentile) of every other field. Beside the
    # centre: the 25th and 75th percentiles of the median fields, the spread
    # of the two mean fields, and the probabilities of more than 1, 5, 10,
    # 25, 50 and 100 mm of precipitation in the 24 hours ending at each step,
    # which the files carry from the 24th hour (``variable_first_hours``).
    # The precipitation and its quartiles are totals over the six hours
    # ending at each step (``interval_precipitation`` and its pairs), which
    # no analysis carries; the gust is CMA's instantaneous 10 m gust,
    # published on GFS's instantaneous gust identity. The files are on the
    # 0.25° grid without its pole rows (cell centres 89.875°N to 89.875°S),
    # JPEG2000 packed. The 00Z and 12Z cycles run to 360 hours,
    # three-hourly to 78 and six-hourly after; only the six-hourly files are
    # read.
    "cmageps": SourceSpec(
        id="cmageps",
        feed="cmageps",
        packing="jpeg2000",
        manifest_model="CMA-GEPS",
        product="cma-geps-0p25",
        latest_filename="latest-cmageps.json",
        # Six-hourly through 360 hours: 61 frames.
        steps=((360, 6),),
        input_variable_ids=CMAGEPS_INPUT_IDS,
        accumulated_precipitation=False,
        interval_precipitation=True,
        # The analysis file carries the gust and the cloud cover as fields of
        # zeros (the analysis has no such diagnostic), so none of their
        # percentiles is read there: their series start at the first step,
        # like the rates'.
        optional_at_analysis=(
            "apcp",
            *_quartiles("apcp"),
            "gust",
            *_quartiles("gust"),
            "tcdc",
            *_quartiles("tcdc"),
        ),
        statistical_processes=(
            ("prate", 0),
            *((rate_id, 0) for rate_id in _quartiles("prate")),
        ),
        ensembles=(
            *(
                (variable_id, EnsembleIdentity.percentile_of(50))
                for variable_id in ("tmp2m", "prate", "gust", "tcdc", "cape", "tmp850")
            ),
            *((variable_id, EnsembleIdentity.derived(0)) for variable_id in ("prmsl", "hgt500")),
        ),
        interval_precipitation_pairs=tuple(zip(_quartiles("prate"), _quartiles("apcp"))),
        variable_first_hours=tuple((probability_id, 24) for probability_id in CMAGEPS_PROBABILITY_IDS),
        bundle_scalar_ids=(
            "tmp2m",
            *_quartiles("tmp2m"),
            "prate",
            *_quartiles("prate"),
            *CMAGEPS_PROBABILITY_IDS,
            "prmsl",
            ensemble_spread_id("prmsl"),
            "gust",
            *_quartiles("gust"),
            "tcdc",
            *_quartiles("tcdc"),
            "cape",
            *_quartiles("cape"),
            "tmp850",
            *_quartiles("tmp850"),
            "hgt500",
            ensemble_spread_id("hgt500"),
        ),
        production_grid=(1440, 720),
        # 48 x 48 cells is 12° x 12°: 30 x 15 = 450 tiles, no clipped edge.
        tile=(48, 48),
        # Each frame is a walk of some ninety message heads over Range and
        # thirty record reads, on public S3 buckets.
        fetch_concurrency=8,
        cycle_hours=12,
    ),
    # Recast Systems' WOOF service: a WRF-ARW run commissioned for the Mount
    # Fuji showcase, nested 12 → 3 → 1 → 0.5 km from the GFS analysis, read
    # on its innermost 500 m domain. There is no feed to fetch (the run was
    # ordered once and sits on local disk), so ``latest_filename`` is None
    # and the source is reached only through showcase cases naming a
    # ``dataset`` directory — the first forecast that is not ``fetched``.
    # The ``xue wrf-series`` tool (xuebuild/wrf/) owns every WRF particular:
    # destaggering, rotating the grid-relative wind, the dewpoint, the layered
    # cloud maxima, the precipitation differencing, the 80 m wind read off
    # the model levels, the surface pressure reduced to sea level, the cloud
    # water interpolated from the model levels onto the ``cloud3d`` volume's
    # 24 altitudes (NaN under the terrain, which the converter fills as no
    # cloud) and the bilinear regrid from the Lambert conformal nest onto a
    # regular 0.005° grid; it writes
    # one CF NetCDF series per variable (``woof.<run>.<variable>.nc``), so
    # this is a ``series_file`` forecast like ``ifshres`` and neither encoder
    # learns any WRF arithmetic. The axis is hourly to 72 hours — WOOF's
    # usual cap — from f001: f000 is the GFS analysis on the nest, not a
    # WRF forecast, and the tool drops it (``first_hour``). Precipitation
    # arrives as the hour's total (``interval_precipitation``, the registry's
    # ``apcp``) at every frame, so nothing is analysis-optional. The nominal
    # grid is d04 inscribed in the regular grid, 79 x 61 cells (138.540 to
    # 138.930°E, 35.220 to 35.520°N): a whole plane is under 5000 cells, so
    # there is no ladder.
    "woof": SourceSpec(
        id="woof",
        feed="local",
        manifest_model="WOOF-WRF",
        product="nest",
        latest_filename=None,
        steps=((72, 1),),
        first_hour=1,
        input_variable_ids=(
            "tmp2m",
            "dpt2m",
            "tmpsfc",
            "ugrd10m",
            "vgrd10m",
            "apcp",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "hpbl",
            "dswrf",
            "orog",
            "ugrd80m",
            "vgrd80m",
            "prmsl",
            *CLOUD_WATER_VARIABLE_IDS,
        ),
        accumulated_precipitation=False,
        interval_precipitation=True,
        optional_at_analysis=(),
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=(
            "tmp2m",
            "prate",
            "tmpsfc",
            "dpt2m",
            "tcdc",
            "lcdc",
            "mcdc",
            "hcdc",
            "hpbl",
            "dswrf",
            "orog",
            "prmsl",
        ),
        bundle_vector_ids=("wind10m", "wind80m"),
        bundle_volume_ids=("cloud3d",),
        core_bundle_ids=("tmp2m",),
        production_grid=(79, 61),
        # Two tiles across, one down; the eastern tile is 15 cells wide.
        tile=(64, 64),
        variant_factors=(),
        series_file=True,
    ),
    # EFAS v5 (the Copernicus Emergency Management Service's European Flood
    # Awareness System, run by ECMWF): LISFLOOD's river discharge on a
    # regular 1/60° grid over Europe, 4530 x 2970 cells from 25.25°W to
    # 50.25°E and 22.75°N to 72.25°N. The open data on the Early Warning
    # Data Store reach the public thirty days after the cycle, so there is
    # no live feed (``latest_filename`` None, like the WOOF nest): a run is
    # requested by hand and converted locally by ``xue efas-series``
    # (xuebuild/efas/), which reads the GRIB with eccodes, derives the
    # return-period class against EFAS v5.1's thresholds and writes one CF
    # series per variable (``efas.<run>.<variable>.nc``) — the ``woof``
    # series-file forecast path, so neither encoder learns any EFAS rule.
    # ``dis06`` is the mean over the six hours ending at the frame, so the
    # axis starts at f006 (``first_hour``) and the value is declared a mean;
    # the upstream area is the static map repeated on every frame. One
    # forecast cycle every twelve hours (00Z, 12Z) to 120 hours at the
    # 6-hourly step the HRES dis06 is published at. A plane is 13.5 M cells,
    # but a case is a box of a few thousand, so there is no ladder; 64 x 64
    # cells is about a degree.
    "efas": SourceSpec(
        id="efas",
        feed="local",
        manifest_model="EFAS-v5",
        product="hres",
        latest_filename=None,
        steps=((120, 6),),
        first_hour=6,
        input_variable_ids=RIVER_VARIABLE_IDS,
        accumulated_precipitation=False,
        statistical_processes=(("dis06", 0),),
        bundle_scalar_ids=RIVER_VARIABLE_IDS,
        core_bundle_ids=("dis06",),
        production_grid=(4530, 2970),
        tile=(64, 64),
        variant_factors=(),
        series_file=True,
        cycle_hours=12,
    ),
    # The EFAS water balance: the same LISFLOOD forced by observed rain
    # rather than a forecast (the CEMS ``efas-historical`` dataset), the
    # analysis the forecasts start from. It has no cycle; ``xue efas-series
    # --model efaswb --start`` names a window's start as the run, and the
    # frames are the six-hour means ending 6 ... 120 hours after it, so the
    # axis, the grid and everything else are the forecast's own and a viewer
    # compares the two frame for frame.
    "efaswb": SourceSpec(
        id="efaswb",
        feed="local",
        manifest_model="EFAS-v5-WB",
        product="water_balance",
        latest_filename=None,
        steps=((120, 6),),
        first_hour=6,
        input_variable_ids=RIVER_VARIABLE_IDS,
        accumulated_precipitation=False,
        statistical_processes=(("dis06", 0),),
        bundle_scalar_ids=RIVER_VARIABLE_IDS,
        core_bundle_ids=("dis06",),
        production_grid=(4530, 2970),
        tile=(64, 64),
        variant_factors=(),
        series_file=True,
        cycle_hours=6,
    ),
    # ERA5, the Copernicus Climate Change Service's global reanalysis from
    # ECMWF: hourly fields on the 0.25° regular grid, what the weather was
    # rather than what a model expected. A reanalysis has no cycle and no
    # feed (the Climate Data Store releases a day about five days behind
    # real time), so like the EFAS water balance it is reached through
    # showcase cases alone: ``xue era5-series --start`` names a window's
    # first hour as the run, asks the Data Store for it (xuebuild/era5/) and
    # writes one CF series per variable (``era5.<run>.<variable>.nc``), the
    # ``woof`` series-file path, so neither encoder learns anything ERA5.
    # Every hour is an analysis, so the axis starts at the run (f000) and
    # steps hourly; a window may start at any hour (``cycle_hours`` 1). The
    # gust is ``fg10``, the maximum over the hour ending at the frame,
    # declared a maximum like ECMWF's. A case is a box of a few hundred
    # cells, so there is no ladder.
    "era5": SourceSpec(
        id="era5",
        feed="local",
        manifest_model="ERA5",
        product="reanalysis-single-levels",
        latest_filename=None,
        steps=((1440, 1),),
        input_variable_ids=("tmp2m", "dpt2m", "ugrd10m", "vgrd10m", "gust"),
        accumulated_precipitation=False,
        statistical_processes=(("gust", 2),),
        bundle_scalar_ids=("tmp2m", "dpt2m", "gust"),
        bundle_vector_ids=("wind10m",),
        core_bundle_ids=("tmp2m",),
        production_grid=(1440, 721),
        variant_factors=(),
        series_file=True,
        cycle_hours=1,
    ),
    # CAMS, the Copernicus Atmosphere Monitoring Service's global
    # atmospheric composition system at ECMWF: the IFS with aerosol and
    # chemistry, assimilating satellite aerosol optical depth, its fire
    # emissions from GFAS's satellite fire radiative power, on a 0.4°
    # regular grid. Like ERA5 it is reached through showcase cases alone:
    # ``xue cams-series --start`` asks the Atmosphere Data Store for every
    # 00Z and 12Z cycle's analysis and its +3, +6 and +9 h steps
    # (xuebuild/cams/), so the frames run three-hourly, each the newest the
    # system had at its valid time, and writes one CF series per variable
    # (``cams.<run>.<variable>.nc``), the ``woof`` series-file path. The
    # bundles are GEFS-Aerosols' own quantities, so neither encoder nor the
    # shell learns a new one: the organic matter optical depth is CAMS's
    # spelling of the component ``aodorg`` names. A window may start at any
    # frame (``cycle_hours`` 3) and run up to sixty days; a case is a box of
    # a few thousand cells, so there is no ladder.
    "cams": SourceSpec(
        id="cams",
        feed="local",
        manifest_model="CAMS",
        product="global-composition-analysis",
        latest_filename=None,
        steps=((1440, 3),),
        input_variable_ids=AEROSOL_SERIES_IDS,
        accumulated_precipitation=False,
        bundle_scalar_ids=AEROSOL_SERIES_IDS,
        core_bundle_ids=("aod",),
        production_grid=(900, 451),
        variant_factors=(),
        series_file=True,
        cycle_hours=3,
    ),
    # CMA weather radar level-3 mosaic composite reflectivity
    # (RADAR_L3_MST_CREF): the China Meteorological Administration's national
    # composite, a mosaic every six minutes, published on its data portal as
    # BIN tiles on a plate carrée tile grid. A private sync job decodes
    # the zoom-5 tiles (0.0439°, 1792 x 1024 cells from 67.5E to 146.25E and
    # 56.25N to 11.25N) and keeps them as one Zarr v3 store per UTC day on a
    # private bucket (``sync``, every ten minutes); a run of this source
    # is a window read back out of those stores as one NetCDF series
    # (xuebuild/cmaarchive.py), the shape the observation ingest has
    # always read. An
    # observation source, live like MRMS and JMA: ``--run latest`` is the
    # window ending at the archive's newest written slot, rebuilt every few
    # minutes into a round (.github/workflows/publish-cma.yml), and the
    # six-minute slots are the axis (``cadence_seconds``: the source stamps
    # each mosaic on the mark, so the snap is a formality). A showcase case
    # may name a window of the archive by its first hour, or a local file
    # cut from the mosaics (``dataset``), as the cases before the archive did.
    "cma": SourceSpec(
        id="cma",
        feed="cma-archive",
        manifest_model="CMA-RADAR",
        product="l3-mst-cref",
        latest_filename="latest-cma.json",
        steps=(),
        input_variable_ids=("cref",),
        accumulated_precipitation=False,
        bundle_scalar_ids=("cref",),
        core_bundle_ids=("cref",),
        # The zoom-5 tile grid over the archive's bbox (xuebuild/fetch.py,
        # CMA_ZOOM): 7 x 4 tiles of 256 cells.
        production_grid=(1792, 1024),
        # The mosaic arrives on a 256 * 2^z tile grid, which any power of two
        # divides; 64 x 64 cells is 2.8° at this step — 28 x 16 = 448 tiles,
        # each a series of thirty 4 KB planes over a three-hour window.
        tile=(64, 64),
        observation=True,
        series_file=True,
        cycle_hours=1,
        window_hours=3,
        cadence_seconds=360,
    ),
    # NOAA MRMS: the radar mosaic over the contiguous United States, a
    # composite every two minutes at 0.01°, fetched as a rolling window of
    # whole gzipped GRIBs (docs/contribution/sources.md, "mrms"). The
    # 7000 x 3500 grid is thinned two to one by block maximum onto 0.02°:
    # about 420 KB a frame raw on a convective evening, half that against
    # the previous frame, so a three-hour window is tens of megabytes.
    "mrms": SourceSpec(
        id="mrms",
        feed="noaa-mrms",
        manifest_model="NOAA-MRMS",
        product="conus-cref",
        latest_filename="latest-mrms.json",
        steps=(),
        input_variable_ids=("cref", "prate", "rqi"),
        accumulated_precipitation=False,
        bundle_scalar_ids=("cref", "prate", "rqi"),
        core_bundle_ids=("cref",),
        # The thinned 0.02° grid: 130W to 60W, 55N to 20N.
        production_grid=(3500, 1750),
        # 64 x 64 cells is 1.28° at this step — 55 x 28 = 1540 tiles, each a
        # series of ninety 4 KB planes over a three-hour window.
        tile=(64, 64),
        # S3 answers bursts without throttling, and a frame is one object.
        fetch_concurrency=8,
        observation=True,
        cycle_hours=1,
        window_hours=3,
        cadence_seconds=120,
        downsample=Downsample(factor=2),
    ),
    # NOAA MRMS, the reflectivity volume: the same mosaic as ``mrms`` as 33
    # constant-altitude planes, 500 m to 19 km above mean sea level, each a
    # product of its own on the bucket (``MergedReflectivityQC_<km>``),
    # scanned every two minutes at 0.01° (docs/contribution/sources.md,
    # "mrms3d"). A frame is about 26 MB of GRIB, so the volume is published
    # every ten minutes (``cadence_seconds``) from the scan stamped in the
    # first two minutes after each mark (``object_cadence_seconds``), and
    # thinned five to one by block maximum onto 0.05°. The 33 levels ship as
    # one ``refl3d`` bundle, so a column or a slab is one range.
    "mrms3d": SourceSpec(
        id="mrms3d",
        feed="noaa-mrms",
        manifest_model="NOAA-MRMS3D",
        product="conus-refl3d",
        latest_filename="latest-mrms3d.json",
        steps=(),
        input_variable_ids=REFLECTIVITY_VARIABLE_IDS,
        accumulated_precipitation=False,
        bundle_scalar_ids=(),
        bundle_volume_ids=("refl3d",),
        core_bundle_ids=("refl3d",),
        # The thinned 0.05° grid: 130W to 60W, 55N to 20N.
        production_grid=(1400, 700),
        # 50 x 50 cells is 2.5° at this step — 28 x 14 tiles.
        tile=(50, 50),
        # S3 answers bursts without throttling; a frame is 33 objects.
        fetch_concurrency=8,
        observation=True,
        cycle_hours=1,
        window_hours=3,
        cadence_seconds=600,
        object_cadence_seconds=120,
        downsample=Downsample(factor=5),
    ),
    # JMA 高解像度降水ナウキャスト (high-resolution precipitation nowcast,
    # ``hrpns``): the Japan Meteorological Agency's radar-and-gauge analysis
    # of precipitation intensity over Japan, a frame every five minutes,
    # published on its website as Web Mercator map tiles whose palette
    # encodes ten intensity classes (no data, 0 mm/h, then 0.25–1, 1–5,
    # 5–10, 10–20, 20–30, 30–50, 50–80 and ≥ 80 mm/h). Not a reflectivity —
    # the agency publishes the rate classes, not dBZ — so it is published
    # under ``prate`` at each class's representative value (0.5, 3, 7.5,
    # 15, 25, 40, 65, 100 mm/h; the codebook reaches 128, so every class
    # keeps its own code) and the core bundle is ``prate``. The ``jma-radar``
    # tool (:mod:`xuebuild.jmacli`) decodes the zoom-8 tiles (624 a frame,
    # about 0.0055° a pixel) onto a regular 0.005° grid by the strongest
    # class in each cell, over the radar coverage envelope 121–149°E and
    # 20.5–45.5°N, and writes a window's frames as one NetCDF series
    # (``series_file``), the shape the CMA mosaic arrives in. The tile
    # service lists only the last three hours of analyses, but the tool
    # caches one file per decoded frame, synced with the bucket and kept a
    # week, and reads the slots older than the listing back from it; so a
    # window is a day (``window_hours``), ``--run latest`` starts 23 hours
    # before the newest frame's hour, and a rolling publish rebuilds it
    # every five minutes into a round (.github/workflows/publish-jma.yml),
    # fetching the agency's tiles only for the frame the listing gained.
    "jma": SourceSpec(
        id="jma",
        feed="jma-nowcast",
        manifest_model="JMA-HRPNS",
        product="japan-prate",
        latest_filename="latest-jma.json",
        steps=(),
        input_variable_ids=("prate",),
        accumulated_precipitation=False,
        bundle_scalar_ids=("prate",),
        core_bundle_ids=("prate",),
        # The 0.005° grid over the coverage envelope: 121E to 149E, 45.5N to
        # 20.5N (xuebuild/fetch.py, JMA_BBOX / JMA_GRID_STEP).
        production_grid=(5600, 5000),
        # 128 x 128 cells is 0.64° at this step — 44 x 40 = 1760 tiles, each
        # a series of up to three hundred 16 KB planes over a day's window,
        # mostly the codebook bottom and compressing to little.
        tile=(128, 128),
        observation=True,
        series_file=True,
        cycle_hours=1,
        window_hours=24,
        cadence_seconds=300,
    ),
    # The Hong Kong Observatory's gridded rainfall nowcast over the Pearl
    # River Delta, from DATA.GOV.HK: one CSV holding the newest issue alone
    # (every twelve minutes or so, no archive), four half-hourly
    # accumulations ending 30 to 120 minutes after the issue on 121 x 121
    # points spaced evenly in Mercator. The fetch (xuebuild/hkonowcast.py)
    # samples the points onto a regular 0.019° x 0.018° grid by nearest
    # point and writes each accumulation as the mean rate over its half
    # hour, so this is a ``series_file`` window like the JMA nowcast. A
    # window is one issue: its four valid times, under the hour the first
    # falls in (``window_hours`` 3 reaches the last from any issue minute),
    # every one ahead of the clock. Issues land on twelve-minute marks, so
    # every valid time is on a six-minute one, the cadence the axis is
    # counted in. Each round is a new issue, so nothing is cached and
    # nothing is carried from the round before.
    "hkonowcast": SourceSpec(
        id="hkonowcast",
        feed="hko-nowcast",
        manifest_model="HKO-NOWCAST",
        product="hongkong-prate",
        latest_filename="latest-hkonowcast.json",
        steps=(),
        input_variable_ids=("prate",),
        accumulated_precipitation=False,
        statistical_processes=(("prate", 0),),
        bundle_scalar_ids=("prate",),
        core_bundle_ids=("prate",),
        # 112.955°E to 115.292°E by 0.019°, 21.33°N to 23.49°N by 0.018°
        # (xuebuild/hkonowcast.py, regular_axis).
        production_grid=(124, 121),
        # Two by two tiles, the last column and row clipped; a plane is
        # fifteen thousand cells, so there is no ladder.
        tile=(64, 64),
        variant_factors=(),
        observation=True,
        series_file=True,
        cycle_hours=1,
        window_hours=3,
        cadence_seconds=360,
    ),
    # The Central Weather Administration's composite reflectivity over
    # Taiwan (dataset O-A0059-001), from the agency's anonymous open data
    # bucket, which keeps the last two weeks or so of ten-minute mosaics
    # under paths built from their Taiwan time (xuebuild/cwaradar.py). A
    # window is its slots' documents, each fetched once into a frame cache
    # under data/raw/cwa-frames/, mirrored on the bucket, so a round
    # downloads only the slots the cache lacks. The grid is the agency's
    # own, 0.0125° from 115.0°E 18.0°N on TWD67, moved onto WGS84 by one
    # offset rather than resampled. The window is a day: the agency keeps two
    # weeks, so every slot of it can be fetched, and the cache holds it.
    "cwa": SourceSpec(
        id="cwa",
        feed="cwa-radar",
        manifest_model="CWA-RADAR",
        product="taiwan-cref",
        latest_filename="latest-cwa.json",
        steps=(),
        input_variable_ids=("cref",),
        accumulated_precipitation=False,
        bundle_scalar_ids=("cref",),
        core_bundle_ids=("cref",),
        # 921 longitudes by 881 latitudes (xuebuild/cwaradar.py, GRID_SHAPE).
        production_grid=(921, 881),
        # 64 x 64 cells is 0.8° at this step — 15 x 14 = 210 tiles, the last
        # column and row clipped, each a series of up to a hundred and fifty
        # 4 KB planes over a day's window, mostly the codebook bottom.
        tile=(64, 64),
        # No half: a plane is 0.8 million cells and the full store a few
        # megabytes, while a half store is nine more objects (each a Class A
        # operation) written every round.
        variant_factors=(),
        observation=True,
        series_file=True,
        cycle_hours=1,
        window_hours=24,
        cadence_seconds=600,
    ),
    # Himawari-9 AHI, the JMA geostationary imager at 140.7°E, as NOAA
    # redistributes it on its own bucket: the ISatSS product, each channel
    # of each ten-minute full-disk scan already calibrated and cut into 88
    # NetCDF tiles on the geostationary projection. A satellite source is a
    # ``series_file`` observation like the JMA nowcast: the fetch
    # (``xuebuild/satellite/``) lists a slot's tiles, mosaics them, warps
    # them with ``gdalwarp`` onto a 0.04° plate carrée grid over the disk's
    # useful extent (80.7–200.7°E, ±60°: it crosses the antimeridian, and
    # the encoders' ``crop_grid`` and the shell take the grid in its own
    # copy of the world), caches the frame and stacks the window's frames
    # into one NetCDF series, so the converter downstream never learns the
    # geostationary arithmetic. The source id is the orbital role, not the
    # spacecraft (Himawari-10 takes the slot around 2029 and changes the
    # platform row alone); the spacecraft and channel are the ``band``
    # block on the variable (``bands``, docs/bundle.md). Four channels are
    # fetched, the infrared windows at 8.6, 10.4, 11.2 and 12.3 µm (AHI
    # bands 11, 13, 14, 15); the 10.4 µm one is published as brightness
    # temperature (``ir104``), and all four feed the Dust RGB composite
    # (``dustrgb``: the classic three-gun dust picture, computed per slot in
    # the fetch stage by the ``shachen`` producer,
    # xuebuild/satellite/producers.py, and read off the series like any
    # channel). The visible and near-infrared bands 1–4 feed the true
    # colour composite (``truecolor``, this pipeline's own recipe in the
    # same module) and are published by no source; its night side reads
    # the 3.9 and 10.4 µm windows. The other channels are
    # platform-registry rows a source-table line publishes. The tiles are generated about eight
    # minutes after a scan starts and listed some fifteen minutes after it,
    # so the live window ends fifteen to twenty minutes behind real time; a
    # rolling publish rebuilds the six-hour window every ten minutes into a round
    # (.github/workflows/publish-himawari.yml), each round warping one new
    # slot and reading the rest from the frame cache mirrored on the
    # bucket.
    "himawari": SourceSpec(
        id="himawari",
        feed="satellite",
        manifest_model="HIMAWARI",
        product="ahi-fldk-0p04",
        latest_filename="latest-himawari.json",
        steps=(),
        # The six infrared windows first (the first is the one a listing
        # walks), then the four visible and near-infrared bands the true
        # colour composite reads: AHI bands 1–4 at 1, 1, 0.5 and 1 km,
        # some 700 MB of tiles a slot against the windows' 140 MB, which
        # is what a true colour picture costs a round.
        input_variable_ids=(
            "ir039",
            "wv062",
            "ir086",
            "ir104",
            "ir112",
            "ir123",
            "vis047",
            "vis051",
            "vis064",
            "nir086",
        ),
        accumulated_precipitation=False,
        bands=HIMAWARI.bands(
            ("ir039", "wv062", "ir086", "ir104", "ir112", "ir123", "vis047", "vis051", "vis064", "nir086")
        ),
        bundle_scalar_ids=("ir104", "ir039"),
        bundle_composite_ids=("dustrgb", "dustcf", "zhouye", "truecolor"),
        core_bundle_ids=("ir104",),
        # The platform's region at 0.04°: 120° x 120° is 3000 x 3000 cells,
        # 9 M a frame, 4.6 MB quantized and compressed (an infrared image
        # has texture everywhere, and cloud
        # motion between ten-minute frames leaves the temporal residual
        # little to save).
        production_grid=(3000, 3000),
        # 64 x 64 cells is 2.56° at this step — 47 x 47 = 2209 tiles, each
        # a series of thirty-seven 4 KB planes over a six-hour window; a
        # phone over Tokyo takes thirty of them.
        tile=(64, 64),
        # Two rungs (1500 and 750 cells a side): the half is still twice
        # the cells of a full GFS plane, and a full Dust RGB frame is
        # three 9 MB planes, so a shell zoomed out to the whole disk needs
        # the quarter to keep its frame budget. No eighth: it would be a
        # quarter of the disk's bucket objects for the coarsest zoom alone.
        variant_factors=(2, 4),
        observation=True,
        series_file=True,
        platform="himawari",
        grid_step=0.04,
        cycle_hours=1,
        # Six hours: long enough to watch a system develop, at 37 frames
        # some 170 MB of stores a round at full resolution, which a runner
        # uploads in a minute.
        window_hours=6,
        cadence_seconds=600,
    ),
    # Himawari-9 over Japan at 0.01° (about 1.1 km): the same platform,
    # reader and producers as the disk above on a box of its own,
    # 24–46°N, 122–148°E, where the 0.64 µm band's 0.5 km and the other
    # solar bands' 1 km sampling (some 0.7–1 km effective at Japan's 42°
    # viewing angle) are worth a grid four times finer than the disk's.
    # A regional source, like ``hrrr`` beside ``gfs``, not a finer rung of
    # the disk: a variant is the same extent decimated. The box is whole
    # degrees on a 0.01° step, so its cells nest the JMA nowcast's 0.005°
    # ones 2:1. A slot fetches only the six ISatSS tiles reaching into the
    # box (T009–T011, T018–T020) and its frames cache under
    # ``himawarijp-frames``, apart from the disk's. Three bundles: the
    # 10.4 µm window, the Dust RGB and the true colour; the dust
    # confidences are not published here, their ancillary fields being
    # staged on the disk grids.
    "himawarijp": SourceSpec(
        id="himawarijp",
        feed="satellite",
        manifest_model="HIMAWARI-JP",
        product="ahi-japan-0p01",
        latest_filename="latest-himawarijp.json",
        steps=(),
        # The 3.9 µm window the true colour's night side reads (the first,
        # as on the disk, is the one a listing walks), the Dust RGB's four
        # windows, then the true colour's four solar bands: a subset of
        # the disk's channels in the disk's order.
        input_variable_ids=("ir039", "ir086", "ir104", "ir112", "ir123", "vis047", "vis051", "vis064", "nir086"),
        accumulated_precipitation=False,
        bands=HIMAWARI.bands(("ir039", "ir086", "ir104", "ir112", "ir123", "vis047", "vis051", "vis064", "nir086")),
        bundle_scalar_ids=("ir104", "ir039"),
        bundle_composite_ids=("dustrgb", "truecolor"),
        core_bundle_ids=("ir104",),
        # 26° x 22° at 0.01°: 5.7 M cells a frame, under the disk's 9 M.
        production_grid=(2600, 2200),
        # 0.64° tiles, 41 x 35 = 1435 a plane.
        tile=(64, 64),
        # 0.02° and 0.04° (the disk's own step).
        variant_factors=(2, 4),
        observation=True,
        series_file=True,
        platform="himawari",
        grid_step=0.01,
        region=(122.0, 24.0, 148.0, 46.0),
        cycle_hours=1,
        # Three hours: a sunlit hour of the three bundles and their ladder
        # is some 155 MB of stores (seven frames: the true colour 90 MB,
        # the Dust RGB 51, ir104 13), some 0.45 GB a round by day, so six
        # would be some 0.9 GB; the true colour's night side, white cloud
        # over a flat dark ground, costs less than its day.
        window_hours=3,
        cadence_seconds=600,
    ),
    # The two GOES-R imagers, GOES-19 at 75.2°W (East) and GOES-18 at
    # 137.0°W (West), from NOAA's own buckets: the CMIPF product, each
    # channel of each ten-minute full-disk scan as one calibrated netCDF
    # on the geostationary projection (sweep x), read by the same stage
    # through ``CMIPFReader`` — a slot is one file, the file lands some
    # ten minutes after the scan starts. Each source is the himawari one on
    # its own disk: the same six windows and the three ABI visible bands
    # fetched, ir104, the Dust RGB (with the GOES-R Quick Guide's ABI
    # stretches, which the producer picks by instrument), the confidences,
    # and the true colour published, the same grid step and window. The
    # East disk sits on negative longitudes (−135.2 … −15.2); the West
    # disk crosses the antimeridian and is spelled 163 … 283, the shape
    # Himawari's grid already takes.
    "goeseast": SourceSpec(
        id="goeseast",
        feed="satellite",
        manifest_model="GOES-EAST",
        product="abi-fldk-0p04",
        latest_filename="latest-goeseast.json",
        steps=(),
        # The six windows, then the three ABI bands the true colour
        # composite reads (channels 1–3 at 1, 0.5 and 1 km; the ABI has no
        # green band, so the producer synthesizes one).
        input_variable_ids=("ir039", "wv062", "ir086", "ir104", "ir112", "ir123", "vis047", "vis064", "nir086"),
        accumulated_precipitation=False,
        bands=GOES_EAST.bands(("ir039", "wv062", "ir086", "ir104", "ir112", "ir123", "vis047", "vis064", "nir086")),
        bundle_scalar_ids=("ir104", "ir039"),
        bundle_composite_ids=("dustrgb", "dustcf", "zhouye", "truecolor"),
        core_bundle_ids=("ir104",),
        production_grid=(3000, 3000),
        tile=(64, 64),
        variant_factors=(2, 4),
        observation=True,
        series_file=True,
        platform="goeseast",
        grid_step=0.04,
        cycle_hours=1,
        window_hours=6,
        cadence_seconds=600,
    ),
    "goeswest": SourceSpec(
        id="goeswest",
        feed="satellite",
        manifest_model="GOES-WEST",
        product="abi-fldk-0p04",
        latest_filename="latest-goeswest.json",
        steps=(),
        # The six windows, then the three ABI bands the true colour
        # composite reads (channels 1–3 at 1, 0.5 and 1 km; the ABI has no
        # green band, so the producer synthesizes one).
        input_variable_ids=("ir039", "wv062", "ir086", "ir104", "ir112", "ir123", "vis047", "vis064", "nir086"),
        accumulated_precipitation=False,
        bands=GOES_WEST.bands(("ir039", "wv062", "ir086", "ir104", "ir112", "ir123", "vis047", "vis064", "nir086")),
        bundle_scalar_ids=("ir104", "ir039"),
        bundle_composite_ids=("dustrgb", "dustcf", "zhouye", "truecolor"),
        core_bundle_ids=("ir104",),
        production_grid=(3000, 3000),
        tile=(64, 64),
        variant_factors=(2, 4),
        observation=True,
        series_file=True,
        platform="goeswest",
        grid_step=0.04,
        cycle_hours=1,
        window_hours=6,
        cadence_seconds=600,
    ),
    # Meteosat-12 (MTG-I1) FCI at 0°, EUMETSAT's prime full-disk service,
    # from the EUMETSAT Data Store rather than a public bucket: the search
    # is anonymous, the download takes a registered account's key and
    # secret (``xuebuild/satellite/eumetsat.py``, the two ``EUMETSAT_*``
    # environment variables). The reader (``FCIReader``) turns each chunk's
    # radiances into brightness temperature or reflectance factor and
    # georeferences the strips itself, since GDAL reads neither the file's
    # HDF5 filter nor its grid mapping unaided. FCI has no 11.2 µm window,
    # so three channels feed the Dust RGB and the green gun reads
    # 10.5 − 8.7 µm, the original SEVIRI recipe; IR 3.8 and IR 10.5 feed
    # the true colour's night side. The imager scans every ten
    # minutes; this source publishes **the cycle on the hour alone**
    # (``cadence_seconds`` 3600 against the platform's 600), because the
    # EUMETSAT data policy releases the hourly Level 1 cycle as Core data
    # under CC-BY-4.0 and keeps the sub-hourly cycles under a licence that
    # forbids operational use within an hour of sensing and redistribution
    # of the numbers after it. A 24-hour window at that cadence is 25 frames.
    "meteosat": SourceSpec(
        id="meteosat",
        feed="satellite",
        manifest_model="METEOSAT",
        product="fci-fldk-0p04",
        latest_filename="latest-meteosat.json",
        steps=(),
        # The 3.8 µm window the true colour's night side reads (FCI ir_38 under
        # the family id ir039), the three windows the Dust RGB reads, then
        # the four solar channels the true colour composite reads,
        # converted by the reader from radiance to reflectance factor on
        # the 1 km grid (FCI vis_04 at 0.444 µm under the family id
        # vis047, the band block carrying its own wave number). Every chunk
        # carries every channel, so they cost no download, only reading.
        input_variable_ids=("ir039", "ir086", "ir104", "ir123", "vis047", "vis051", "vis064", "nir086"),
        accumulated_precipitation=False,
        bands=METEOSAT.bands(("ir039", "ir086", "ir104", "ir123", "vis047", "vis051", "vis064", "nir086")),
        bundle_scalar_ids=("ir104", "ir039"),
        bundle_composite_ids=("dustrgb", "truecolor"),
        core_bundle_ids=("ir104",),
        production_grid=(3000, 3000),
        tile=(64, 64),
        variant_factors=(2, 4),
        observation=True,
        series_file=True,
        platform="meteosat",
        grid_step=0.04,
        cycle_hours=1,
        window_hours=24,
        cadence_seconds=3600,
    ),
    # NOAA SWPC's OVATION model aurora probability: the chance, in percent,
    # that aurora is visible overhead, on a regular 1° global grid
    # (360 × 181, 0–359°E, 90°S–90°N). A space weather product on the same
    # shape as the weather observations above: a live feed, a rolling
    # window, ``series_file``. The live JSON service keeps only the newest
    # grid (there is no gridded history — see plans/027-aurora.md), so the
    # window is grown from a frame cache: xuebuild/aurora.py writes each
    # round's grid as one frame under ``data/raw/aurora-frames/``, the
    # fetch assembles the window's frames into the NetCDF series the
    # observation ingest reads, and the cache is mirrored on the bucket by
    # the same ``make pull-r2-frames`` / ``push-r2-frames`` the JMA and
    # satellite feeds use (FRAME_CACHE in scripts/window_rounds.sh). A cold
    # window holds the one frame fetched that round; it fills as the
    # rolling publish runs, five minutes a frame, up to twelve hours (a
    # whole night at aurora latitudes). The probability is read off the
    # ``Forecast Time`` the model stamps it with, snapped to the
    # five-minute mark.
    "aurora": SourceSpec(
        id="aurora",
        feed="ovation",
        manifest_model="SWPC-AURORA",
        product="ovation-aurora-1p00",
        latest_filename="latest-aurora.json",
        steps=(),
        input_variable_ids=("aurora",),
        accumulated_precipitation=False,
        bundle_scalar_ids=("aurora",),
        core_bundle_ids=("aurora",),
        # The OVATION grid: 360 longitudes by 181 latitudes at 1°.
        production_grid=(360, 181),
        # 12 x 13 cells is 12° x 13° at this step — the same ground a GFS
        # tile covers — so 30 x 14 = 420 tiles, the last row clipped to 12
        # latitudes as the format allows. One tile's whole series is tens
        # of KB.
        tile=(12, 13),
        observation=True,
        series_file=True,
        cycle_hours=1,
        window_hours=12,
        cadence_seconds=300,
    ),
}

COLUMN_STORE_SOURCES: tuple[str, ...] = ("gfs", "ecmwf")
"""The sources whose runs ship a column store of everything they publish that
:func:`~xuebuild.columnarrays.column_arrays` recognizes."""

for _source_id in COLUMN_STORE_SOURCES:
    SOURCES[_source_id] = replace(SOURCES[_source_id], column_arrays=column_arrays(SOURCES[_source_id]))

MODEL_PRODUCTS: dict[str, str] = {spec.manifest_model: spec.product for spec in SOURCES.values()}
MODEL_CORE_BUNDLES: dict[str, tuple[str, ...]] = {
    spec.manifest_model: spec.core_bundle_ids for spec in SOURCES.values()
}
"""The bundles a complete run of each dataset must publish, by the manifest
``model`` string the validators know a manifest by."""


def source_spec(model: str) -> SourceSpec:
    try:
        return SOURCES[model]
    except KeyError as exc:
        raise DownloadError(f"unsupported model: {model}") from exc
