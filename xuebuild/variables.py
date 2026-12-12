"""The variable registry: what a field is, in GRIB2's own terms.

Every variable — whether it arrives as a GRIB2 record or, like the radar
composite reflectivity, out of a NetCDF observation file — is identified the
way GRIB2 identifies a field: a parameter triple (discipline, category,
number) and a fixed surface (type plus an optional value). That identity is
both what the fetchers match records on and what a bundle's metadata carries
from schema version 3 onwards (docs/bundle.md), so there is one description
of a variable rather than one per pipeline stage.

Most entries are meteorological (discipline 0); the sea ice and wave fields
are GRIB2's oceanographic discipline (10), which is why the triple carries a
discipline at all.

The parameter numbers 192-254 in every category, and the surface types
192-254, are GRIB2's local-use ranges: ``dswrf`` (0/4/192) and ECMWF ``tp``
(0/1/193) already live there. Nothing here needs a locally *defined*
parameter of our own, but the format reserves no separate space for one —
a local number is an ordinary number.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from . import rules
from .rules import STANDARD_GRAVITY, Conversion, EnsembleIdentity, GdalRule  # noqa: F401  (re-exported)

#: The fill value of the EFAS series ``xue efas-series`` writes: a cell
#: that is not a river, or whose return-period class EFAS does not
#: evaluate. Every river variable declares it as its one ``fill_values``
#: entry, so both encoders fold it to the bottom of the range.
EFAS_SERIES_FILL = -9999.0


@dataclass(frozen=True)
class RecordAlternate:
    """Another record the same quantity arrives as at another centre, when
    it differs from the registered identity in more than the parameter
    number: another fixed surface (ECMWF's most-unstable CAPE departs from
    surface type 17, its skin temperature is 0/0/17 with no surface value),
    a statistical product (its ``10fg`` is the maximum gust over the
    interval ending at the frame), a unit GDAL spells differently (its
    ``tcc`` is a 0–1 fraction). Accepted when matching a record and never
    written: the primary identity is what a bundle declares, and a chart of
    the quantity is the same chart."""

    discipline: int
    category: int
    number: int
    level_type: int
    level_value: float | None = None
    """As :attr:`VariableSpec.grib2_level_value`: None accepts any."""
    statistical: int | None = None
    """As :attr:`VariableSpec.grib2_statistical`: 2 for a maximum."""
    gdal_unit: str = ""
    """The unit GDAL reports for this record when it differs from the
    primary's (:attr:`VariableSpec.gdal_unit`); empty for the same."""

    @property
    def triple(self) -> tuple[int, int, int]:
        return (self.discipline, self.category, self.number)


@dataclass(frozen=True)
class AerosolIdentity:
    """What a GRIB2 aerosol product carries beyond its parameter: the
    fields of product definition template 4.48 (and of 4.44 / 4.46, its
    subsets) between the parameter number and the generating process — the
    aerosol type (code table 4.233), a size interval and a wavelength
    interval (each a code table 4.91 type with two limits). A parameter
    triple on a surface names every one of GEFS-Aerosols' optical
    thicknesses at once (0/20/102 on the entire atmosphere is the total,
    the dust, the sea salt, ... at seven wavelengths), so for such a record
    the identity is the parameter block *and* this one, written beside it
    as the metadata's ``aerosol`` block (docs/bundle.md §"Band, Producer
    and Aerosol") and compared whole when matching a record.

    A limit is a ``(scaleFactor, scaledValue)`` pair, the value being
    ``scaledValue × 10^−scaleFactor`` metres, or None where GRIB2 encodes
    it as missing. An interval whose type is 255 (missing) carries no
    limits: both pairs are None here whatever the record wrote — NCEP
    writes zeros rather than the missing pattern for the wavelength of a
    particulate matter record — so the record matches the registered
    identity and the file never carries the zeros."""

    aerosol_type: int
    """Code table 4.233: 62000 total aerosol, 62001 dust, 62006 sulphate,
    62008 sea salt, 62009 black carbon, 62010 particulate organic matter."""
    size_type: int = 255
    """Code table 4.91 type of the size interval: 0 "smaller than first
    limit", 7 "between first and second limit", 255 missing."""
    size_first: tuple[int, int] | None = None
    size_second: tuple[int, int] | None = None
    wavelength_type: int = 255
    wavelength_first: tuple[int, int] | None = None
    wavelength_second: tuple[int, int] | None = None

    MISSING_TYPE = 255

    def __post_init__(self) -> None:
        for interval_type, first, second in (
            (self.size_type, self.size_first, self.size_second),
            (self.wavelength_type, self.wavelength_first, self.wavelength_second),
        ):
            if interval_type == self.MISSING_TYPE and (first is not None or second is not None):
                raise ValueError("an aerosol interval of the missing type carries no limits")

    def metadata(self) -> dict[str, object]:
        """The identity as the schema v3 ``aerosol`` block: every field of
        template 4.48, a missing limit written as GRIB2 encodes it, ``null``
        for both halves."""

        def pair(limit: tuple[int, int] | None) -> tuple[int | None, int | None]:
            return (None, None) if limit is None else limit

        size_first, size_second = pair(self.size_first), pair(self.size_second)
        wavelength_first, wavelength_second = pair(self.wavelength_first), pair(self.wavelength_second)
        return {
            "aerosolType": self.aerosol_type,
            "typeOfSizeInterval": self.size_type,
            "scaleFactorOfFirstSize": size_first[0],
            "scaledValueOfFirstSize": size_first[1],
            "scaleFactorOfSecondSize": size_second[0],
            "scaledValueOfSecondSize": size_second[1],
            "typeOfWavelengthInterval": self.wavelength_type,
            "scaleFactorOfFirstWavelength": wavelength_first[0],
            "scaledValueOfFirstWavelength": wavelength_first[1],
            "scaleFactorOfSecondWavelength": wavelength_second[0],
            "scaledValueOfSecondWavelength": wavelength_second[1],
        }


@dataclass(frozen=True)
class VariableSpec:
    id: str
    label: str
    """English label carried in bundle metadata."""
    output_unit: str
    """Unit of the values a bundle's codebook quantizes, carried in metadata."""
    value_range: tuple[float, float]
    grib_element: str = ""
    index_field: str = ""
    excluded_index_phrases: tuple[str, ...] = ()
    index_qualifier: str = ""
    """A second phrase the ``.idx`` line must also carry, for a record the
    element and surface do not name alone: GEFS-Aerosols lists a dozen
    ``:AOTK:entire atmosphere:`` records per frame, told apart by the
    aerosol type and wavelength the line spells out after the forecast
    hour (``:aerosol=Dust dry:aerosol_size <2e-05:aerosol_wavelength
    >=5.45e-07,<=5.65e-07``), matched without regard to case since the two
    mirrors of the GEFS bucket capitalise the type differently. Empty for
    a record its :attr:`index_field` names outright."""
    alternate_index_fields: tuple[str, ...] = ()
    """Other ``.idx`` phrases the same quantity goes by at another centre or
    in another product, tried when ``index_field`` finds no record: HRRR
    writes its sea level pressure as ``MSLMA``. Each pairs with a
    ``grib2_aliases`` entry, since the record found under it carries that
    other parameter number."""
    ecmwf_param: str = ""
    """The ``param`` value in ECMWF open data .index lines, empty when the
    variable is not fetched from ECMWF."""
    ecmwf_alternate_params: tuple[str, ...] = ()
    """Other ``param`` values the same field goes by at other steps of an
    ECMWF run, tried when :attr:`ecmwf_param` names no record: the gust is
    ``10fg`` while the model post-processes hourly and ``10fg3`` where the
    3-hourly steps beyond 90 hours carry a 3-hour maximum. The pair with
    :attr:`alternate_index_fields` on the NOAA side."""
    open_meteo: str = ""
    """The name Open-Meteo gives this quantity in its open data
    (``temperature_2m``, ``wind_gusts_10m``), empty when the variable is not
    fetched from there. It is another centre's spelling, like
    :attr:`ecmwf_param` and :attr:`mrms_product`, and it is used twice: the
    fetch names the variable with it (``om2nc fetch --var``), and the
    converter opens the series it wrote by it, since the NetCDF variable
    inside the file keeps the Open-Meteo name while the file itself is
    named by the Xue id (:func:`xuebuild.observation.series_files`).
    Mirrored in the native encoder's ``variables.rs``, which reads the
    series too."""
    dwd_param: str = ""
    """The parameter name DWD's open data server files this quantity under
    (``T_2M``, ``TOT_PREC``): the directory of one field per step under
    ``icon-eu/p/``. Empty when the
    variable is not fetched from DWD. Another centre's spelling, read by
    the fetch alone, like :attr:`ecmwf_param`."""
    mrms_product: str = ""
    """The MRMS product directory the variable is fetched from
    (``CONUS/<product>/<day>/`` on the ``noaa-mrms-pds`` bucket, one whole
    GRIB per frame), empty when the variable is not an MRMS product. The
    record found there carries the MRMS-local identity a
    :attr:`grib2_alternates` entry accepts."""
    grib2_discipline: int = 0
    grib2_category: int = -1
    grib2_number: int = -1
    grib2_level_type: int = -1
    """Code table 4.5 type of first fixed surface (1 ground/water surface,
    10 entire atmosphere, 103 height above ground)."""
    grib2_level_value: float | None = None
    """First fixed surface value in that surface's own unit; None when the
    surface carries none — GRIB2 encodes that as a missing scale factor and
    value, which is both what "entire atmosphere" means and what ECMWF writes
    for ``tp``, so matching on None also accepts any."""
    grib2_statistical: int | None = None
    """Code table 4.10 statistical process required of the record (0 average,
    1 accumulation); None requires an instantaneous product."""
    grib2_aliases: tuple[tuple[int, int, int], ...] = ()
    """Other ``(discipline, category, number)`` triples that carry this same
    quantity on the same surface, accepted when matching a record and never
    written: the primary triple is the identity a bundle declares. Centres
    disagree on a few codes — ECMWF encodes ``msl`` as plain pressure (0/3/0)
    on the mean sea level surface where NCEP writes PRMSL (0/3/1)."""
    grib2_alternates: tuple[RecordAlternate, ...] = ()
    """Whole other record identities the same quantity arrives as, when an
    alias triple is not enough (:class:`RecordAlternate`): accepted when
    matching, never written."""
    grib2_aerosol: AerosolIdentity | None = None
    """For a GRIB2 aerosol product (template 4.48 and its subsets), the
    rest of its identity: the aerosol type and the size and wavelength
    intervals (:class:`AerosolIdentity`), matched whole beside the
    parameter and written as the ``aerosol`` block beside it. None for
    every other variable, which matches no aerosol record. An aerosol
    variable takes no aliases and no alternates."""
    grib2_ensemble: EnsembleIdentity | None = None
    """For a field that is a statistic of an ensemble — a spread, a
    quartile, a probability — which statistic (:class:`EnsembleIdentity`),
    written as the ``ensemble`` block beside the parameter (docs/bundle.md
    §"Ensemble"). Its records are matched by its ``template-ensemble``
    rules alone, and it matches no record of a single forecast. None for
    every other variable; a source whose central fields stand in for the
    deterministic ones names their block itself
    (:attr:`~xuebuild.sources.SourceSpec.ensembles`)."""
    gdal_unit: str = ""
    """Unit string GDAL's GRIB driver reports for this record (it normalizes
    temperatures to Celsius); carried by header-indexed frames and
    cross-checked against a real gdalinfo pass once per run."""
    producer_id: str | None = None
    """For a field an algorithm derived from other variables rather than an
    instrument measured — a satellite composite — the ``producer.id`` of the
    block written beside its ``parameter`` (docs/bundle.md §"Band and
    Producer"): ``shachen`` for the Dust RGB guns. The algorithm's
    *version* is not registered: the fetch stage stamps it on the series
    it produced (:mod:`xuebuild.satellite.producers`), the converters read
    it off the series, and a series whose producer is not this one is
    refused. Such a variable's parameter is in GRIB2's local-use range and
    means nothing without the producer."""
    fill_values: tuple[float, ...] = ()
    """Values GDAL hands back where the record carries no data. A GRIB2
    record with a bitmap (the GFS-Wave fields, which cover water only) comes
    out of the GRIB driver with its masked points set to 9999; the format
    carries no bitmap, so the converter maps them to the bottom of the
    variable's codebook (``value_range[0]``) before anything else touches
    the plane — a value, not a gap, the way the radar mosaic's fill is
    handled (docs/bundle.md). Empty for a field that covers its whole
    grid."""
    static: bool = False
    """True for a field that does not vary in time — the model's own
    terrain height. Its record exists at the analysis and, on a source that
    recomputes it, repeats there; only the analysis frame is fetched and
    read, and its bundle carries the one frame (``time.frameCount`` 1)
    rather than the run's axis. A static variable is neither a scalar the
    source may lack at the analysis nor one the converter treats as part of
    the time series (:attr:`~xuebuild.sources.SourceSpec`).

    It is still an ordinary bundle: same grid, codebook, manifest entry,
    poster and resolution ladder. What marks it is this flag, mirrored in
    the native encoder's source table, and the one-frame axis the reader
    already knows how to draw."""
    conversion: Conversion = rules.NONE
    """The unit rule (:mod:`xuebuild.rules`): the arithmetic that takes a
    record's values to :attr:`output_unit` and the unit spellings a record
    may carry. ``none`` without spellings accepts any: a field that never
    arrives as a record, or a series written in its published unit."""
    gdal_rules: tuple[GdalRule, ...] | None = None
    """How the record is recognised among a GRIB's bands as GDAL describes
    them: a list of rules, any one of which accepts the band. Left None,
    it is derived from the identity (:func:`default_gdal_rules`): a
    surface-type-1 element on the surface, a 103 at its height, a 100 on
    its isobaric level, and so on; empty for a field no GRIB band carries.
    Set where a centre spells the record another way as well (ECMWF's
    gust on the 10 m surface, its skin temperature as SKINT)."""
    predictor: str = "delta"
    """``delta`` chains each chunk against the previous frame; ``raw``
    stacks the codes as they are, for a field that moves with the weather
    (precipitation, reflectivity, a categorical type) and so differences
    larger rather than smaller."""
    decimation: str = "sample"
    """How the reduced tiers sample the full one: ``sample`` keeps the
    site's own code, ``peak`` the warmest code around it (the 3.9 µm
    window, so a one-cell fire survives the half tier)."""
    companions: tuple[str, ...] = ("poster",)
    """Which of ``poster`` and ``video`` the variable's scalar bundle ships
    beside the store. ``video`` names the retired H.264 companion
    (``docs/format.md``): no encoder builds it, and it stays in the table
    only because the registry document carries it until its next schema.
    Empty for the contour-drawn pressure family, whose
    exact codes a chroma-subsampled frame cannot carry and whose filled
    poster the view never shows."""

    def __post_init__(self) -> None:
        if self.gdal_rules is None:
            object.__setattr__(self, "gdal_rules", default_gdal_rules(self))
        if self.predictor not in rules.PREDICTORS:
            raise ValueError(f"{self.id}: unknown predictor {self.predictor}")
        if self.decimation not in rules.DECIMATIONS:
            raise ValueError(f"{self.id}: unknown decimation {self.decimation}")
        if not set(self.companions) <= rules.COMPANIONS:
            raise ValueError(f"{self.id}: unknown companions {self.companions}")

    def parameter_metadata(self) -> dict[str, object]:
        """The variable's GRIB2 identity, as a schema v3 metadata block.

        A fixed surface with no value is written as GRIB2 encodes it: a
        missing scale factor and scaled value, ``null`` in JSON. Every value
        this pipeline publishes is a whole number of the surface's own unit,
        so the scale factor is always 0."""
        block: dict[str, object] = {
            "discipline": self.grib2_discipline,
            "parameterCategory": self.grib2_category,
            "parameterNumber": self.grib2_number,
            "typeOfFirstFixedSurface": self.grib2_level_type,
            "scaleFactorOfFirstFixedSurface": None,
            "scaledValueOfFirstFixedSurface": None,
        }
        if self.grib2_level_value is not None:
            scale_factor, scaled_value = _scaled_surface_value(self.grib2_level_value)
            block["scaleFactorOfFirstFixedSurface"] = scale_factor
            block["scaledValueOfFirstFixedSurface"] = scaled_value
        if self.grib2_ensemble is not None and self.grib2_statistical is not None:
            # A statistic of the members of a total over an interval (a
            # probability of 24-hour precipitation) is of that total, whatever
            # the source: the process is the identity's own, not a source's.
            block["typeOfStatisticalProcessing"] = self.grib2_statistical
        return block


def _scaled_surface_value(value: float) -> tuple[int, int]:
    """``(scaleFactor, scaledValue)`` with ``value = scaledValue * 10**-scaleFactor``,
    using the smallest scale factor that represents the value exactly."""
    for scale_factor in range(0, 7):
        scaled = value * 10**scale_factor
        if abs(scaled - round(scaled)) < 1e-9:
            return scale_factor, round(scaled)
    raise ValueError(f"fixed surface value is not representable: {value}")


def _aod_550nm_identity(aerosol_type: int) -> AerosolIdentity:
    """The identity every GEFS-Aerosols optical thickness at 550 nm shares
    but for the species: particles smaller than 20 µm (size type 0, the
    first limit 20 × 10⁻⁶ m, the unused second limit written 0 / 0 as NCEP
    does), between 545 and 565 nm (wavelength type 7, both limits in
    10⁻⁹ m)."""
    return AerosolIdentity(
        aerosol_type,
        size_type=0,
        size_first=(6, 20),
        size_second=(0, 0),
        wavelength_type=7,
        wavelength_first=(9, 545),
        wavelength_second=(9, 565),
    )


def default_gdal_rules(spec: VariableSpec) -> tuple[GdalRule, ...]:
    """The GDAL matching rules an entry's identity implies, for an entry
    that names none of its own: the element on the surface its type names
    (1 the ground or water surface, 103 a height above ground, 10 and
    NCEP's 200 the entire atmosphere, 101 mean sea level, 100 an isobaric
    level), the assembled template where the element and surface do not
    tell records apart (an aerosol product, a soil layer, a rank of an
    ordered sequence, an MRMS product on its altitude). Nothing for a
    field no GRIB band carries."""
    element = spec.grib_element
    if spec.grib2_aerosol is not None:
        return (rules.template_aerosol(),)
    if not element:
        return ()
    level_type, level_value = spec.grib2_level_type, spec.grib2_level_value
    if level_type == 1:
        return (rules.surface(element),)
    if level_type == 103 and level_value is not None:
        return (rules.height(element, int(level_value)),)
    if level_type in (10, 200):
        return (rules.entire_atmosphere(element),)
    if level_type == 101:
        return (rules.mean_sea_level(element),)
    if level_type == 100 and level_value is not None:
        return (rules.isobaric(element, int(level_value / 100)),)
    if level_type == 106:
        return (rules.template(),)
    if level_type == 241:
        return (rules.template_rank(),)
    if level_type == 102 and spec.mrms_product:
        return (rules.template_mrms(),)
    return ()


VARIABLES: dict[str, VariableSpec] = {
    "tmp2m": VariableSpec(
        id="tmp2m",
        conversion=rules.CELSIUS,
        companions=("poster", "video"),
        label="2 meter temperature",
        dwd_param="T_2M",
        output_unit="°C",
        value_range=(-60, 50),
        grib_element="TMP",
        index_field=":TMP:2 m above ground:",
        ecmwf_param="2t",
        open_meteo="temperature_2m",
        grib2_category=0,
        grib2_number=0,
        grib2_level_type=103,
        grib2_level_value=2.0,
        gdal_unit="C",
    ),
    "prate": VariableSpec(
        id="prate",
        conversion=rules.PRECIPITATION_RATE,
        # pgrb2 fetches only the instantaneous PRATE record, so the surface
        # rule hits exactly it; the MRMS rate is its own product.
        gdal_rules=(rules.surface("PRATE"), rules.template_mrms()),
        # Precipitation moves with weather systems, so temporal differencing
        # makes its chunks larger, not smaller: the codes stack raw.
        predictor="raw",
        companions=("poster", "video"),
        label="Precipitation rate",
        output_unit="mm/h",
        value_range=(0, 50),
        grib_element="PRATE",
        index_field=":PRATE:surface:",
        # RRFS writes the hour's maximum beside the instantaneous rate.
        excluded_index_phrases=("ave fcst", "max fcst"),
        grib2_category=1,
        grib2_number=7,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="kg/(m^2 s)",
        # The MRMS radar-derived rate: the MRMS-local 209/6/1 on a "specific
        # altitude above mean sea level" surface at 0 m, already in mm/h
        # (GDAL spells it ``mm/hr``), so the converter's kg m⁻² s⁻¹ scaling
        # does not apply to it. Points outside radar coverage carry -3.
        mrms_product="PrecipRate_00.00",
        grib2_alternates=(RecordAlternate(209, 6, 1, 102, 0.0, gdal_unit="mm/hr"),),
        fill_values=(-3.0,),
    ),
    # ECMWF open data has no rate field: tp is the run-total precipitation
    # accumulation (metres, ECMWF-local GRIB2 parameter 0/1/193). It is an
    # input-only variable — the converter de-accumulates it into prate and tp
    # itself never reaches a bundle. AIFS writes the same run total under
    # the WMO 0/1/52 (which GDAL's tables call a rate, TPRATE, in
    # kg/(m^2*s)) as an accumulation in kg/m², a millimetre: the alternate
    # carries that unit so the converter leaves the values alone where the
    # IFS record's metres are scaled up. JMA's GSM writes it as the WMO
    # 0/1/8 accumulated from the analysis, in kg/m² too — apcp's parameter
    # and process, but over an interval from the run's start rather than a
    # window's (``accumulation-from-start``). The header index does not
    # read where an interval starts, so it would take an apcp record for tp
    # (and, the surface value present, the other way round): no source
    # reads both, and the converter holds the index to the GDAL rules.
    "tp": VariableSpec(
        id="tp",
        conversion=rules.PRECIPITATION_ACCUMULATION,
        gdal_rules=(rules.total_precipitation(), rules.accumulation_from_start()),
        label="Total precipitation",
        dwd_param="TOT_PREC",
        output_unit="m",
        value_range=(0, 1),
        grib_element="unknown",
        index_field="",
        ecmwf_param="tp",
        grib2_category=1,
        grib2_number=193,
        grib2_level_type=1,
        grib2_statistical=1,
        grib2_alternates=(
            RecordAlternate(0, 1, 52, 1, statistical=1, gdal_unit="kg/(m^2*s)"),
            RecordAlternate(0, 1, 8, 1, statistical=1, gdal_unit="kg/(m^2)"),
        ),
        gdal_unit="-",
    ),
    # Open-Meteo's ``precipitation`` is a third arrival shape: the total that
    # fell over the interval since the model's *previous native output time*
    # (one hour to +90 h on IFS HRES, three to +144, six beyond), in
    # millimetres. That is GRIB2's APCP, 0/1/8 accumulated (statistical
    # process 1) on the ground surface — an accumulation over an interval
    # rather than over the run, which is why it is not ECMWF's ``tp``. Like
    # tp and prate_ave it is an input-only variable: the converter divides it
    # by the interval into prate (``SourceSpec.interval_precipitation``) and
    # apcp itself never reaches a bundle. GFS pgrb2 carries APCP records too;
    # no source fetches them. Two GRIB bands are read as apcp. CMA GRAPES
    # GEPS's is the ensemble median of the total over the six hours ending
    # at each step (template 4.10), which stands in for the deterministic
    # total. The NAM's is the total since the start of a twelve-hour window
    # (template 4.8), which a source that says so differences into the rate
    # (``SourceSpec.windowed_precipitation``).
    "apcp": VariableSpec(
        id="apcp",
        gdal_rules=(
            # The surface value is missing on CMA's record, and the run-long
            # window beside it is the same percentile of the same parameter:
            # the interval's length is what picks the six hours.
            rules.template_ensemble(1, 8, 1, None, EnsembleIdentity.percentile_of(50), hours=6, statistical=1),
            # GDAL names an accumulation by its length in hours: ``APCP01``
            # to ``APCP12`` inside a twelve-hour window. The element does not
            # say where the interval begins, so a file that also holds the
            # last three hours' total (``APCP03`` beside ``APCP06``) has two
            # bands of the variable and is refused; the fetch downloads the
            # window's record alone.
            rules.surface(*(f"APCP{hours:02d}" for hours in range(1, 13))),
        ),
        label="Total precipitation",
        output_unit="mm",
        value_range=(0, 1000),
        grib_element="APCP",
        index_field=":APCP:surface:",
        open_meteo="precipitation",
        grib2_category=1,
        grib2_number=8,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_statistical=1,
        gdal_unit="kg/(m^2)",
    ),
    # GFS sflux has no instantaneous precipitation rate: PRATE arrives as the
    # mean rate over an averaging window that resets every 6 hours. It is an
    # input-only variable — the converter de-averages consecutive frames into
    # prate and prate_ave itself never reaches a bundle.
    "prate_ave": VariableSpec(
        id="prate_ave",
        # The expression is identity: the converter turns window averages
        # into per-step rates itself.
        conversion=rules.MASS_RATE,
        label="Window-averaged precipitation rate",
        output_unit="kg/m^2s",
        value_range=(0, 1),
        grib_element="PRATE",
        index_field=":PRATE:surface:",
        grib2_category=1,
        grib2_number=7,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_statistical=0,
        gdal_unit="kg/(m^2 s)",
    ),
    # Surface downward shortwave radiation flux (instantaneous), the
    # solar-radiation layer of the sflux source.
    "dswrf": VariableSpec(
        id="dswrf",
        conversion=rules.RADIATIVE_FLUX,
        companions=("poster", "video"),
        label="Downward shortwave radiation flux",
        output_unit="W/m²",
        value_range=(0, 1270),
        grib_element="DSWRF",
        index_field=":DSWRF:surface:",
        excluded_index_phrases=("ave fcst",),
        open_meteo="shortwave_radiation",
        grib2_category=4,
        grib2_number=192,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="W/(m^2)",
    ),
    # 10 m wind components, delivered together as the
    # two-variable wind10m bundle and rendered by the GPU particle layer.
    "ugrd10m": VariableSpec(
        id="ugrd10m",
        conversion=rules.SPEED,
        label="10 meter U wind component",
        dwd_param="U_10M",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="UGRD",
        index_field=":UGRD:10 m above ground:",
        ecmwf_param="10u",
        open_meteo="wind_u_component_10m",
        grib2_category=2,
        grib2_number=2,
        grib2_level_type=103,
        grib2_level_value=10.0,
        gdal_unit="m/s",
    ),
    "vgrd10m": VariableSpec(
        id="vgrd10m",
        conversion=rules.SPEED,
        label="10 meter V wind component",
        dwd_param="V_10M",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="VGRD",
        index_field=":VGRD:10 m above ground:",
        ecmwf_param="10v",
        open_meteo="wind_v_component_10m",
        grib2_category=2,
        grib2_number=3,
        grib2_level_type=103,
        grib2_level_value=10.0,
        gdal_unit="m/s",
    ),
    # 80 m wind components, delivered together as the ``wind80m`` bundle:
    # the same parameters on the 80 m surface (type 103, value 80), which
    # HRRR's wrfsfc writes for wind power where pgrb2 writes 100 m.
    "ugrd80m": VariableSpec(
        id="ugrd80m",
        conversion=rules.SPEED,
        label="80 meter U wind component",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="UGRD",
        index_field=":UGRD:80 m above ground:",
        grib2_category=2,
        grib2_number=2,
        grib2_level_type=103,
        grib2_level_value=80.0,
        gdal_unit="m/s",
    ),
    "vgrd80m": VariableSpec(
        id="vgrd80m",
        conversion=rules.SPEED,
        label="80 meter V wind component",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="VGRD",
        index_field=":VGRD:80 m above ground:",
        grib2_category=2,
        grib2_number=3,
        grib2_level_type=103,
        grib2_level_value=80.0,
        gdal_unit="m/s",
    ),
    # 100 m wind components, the hub height of a modern turbine, delivered
    # together as the ``wind100m`` bundle: the same parameters on the 100 m
    # surface (type 103, value 100), which pgrb2 writes for wind power.
    "ugrd100m": VariableSpec(
        id="ugrd100m",
        conversion=rules.SPEED,
        label="100 meter U wind component",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="UGRD",
        index_field=":UGRD:100 m above ground:",
        grib2_category=2,
        grib2_number=2,
        grib2_level_type=103,
        grib2_level_value=100.0,
        gdal_unit="m/s",
    ),
    "vgrd100m": VariableSpec(
        id="vgrd100m",
        conversion=rules.SPEED,
        label="100 meter V wind component",
        output_unit="m/s",
        value_range=(-64, 64),
        grib_element="VGRD",
        index_field=":VGRD:100 m above ground:",
        grib2_category=2,
        grib2_number=3,
        grib2_level_type=103,
        grib2_level_value=100.0,
        gdal_unit="m/s",
    ),
    # Mean sea level pressure. NCEP publishes several reductions; PRMSL
    # (0/3/1) is the same quantity ECMWF calls ``msl`` — encoded there as
    # plain pressure (0/3/0) on the mean sea level surface, hence the alias —
    # so the two sources carry the same field under one identity. HRRR
    # writes only the MAPS reduction, MSLMA (0/3/198, NCEP-local), the
    # reduction its own analysis system uses; it is the sea level pressure
    # of that model and is accepted under the same identity. RRFS writes only
    # NCEP's Shuell reduction, MSLET (0/3/192), the sea level pressure of that
    # model in the same way; it is read only where a file has no PRMSL, since
    # the index tries it after. Surface 101 is "mean sea level", which carries
    # no value.
    "prmsl": VariableSpec(
        id="prmsl",
        # GRIB2 carries pascals; the codebook quantizes hectopascals. Only
        # Pa is accepted: a file already in hPa would divide twice, and no
        # source publishes one.
        conversion=rules.PASCAL_TO_HECTOPASCAL,
        # GDAL names the ECMWF record PRES, HRRR's MSLMA and RRFS's MSLET; the
        # surface is what makes them the same field.
        gdal_rules=(rules.mean_sea_level("PRMSL", "PRES", "MSLMA", "MSLET"),),
        companions=(),
        label="Mean sea level pressure",
        dwd_param="PMSL",
        output_unit="hPa",
        value_range=(870, 1125),
        grib_element="PRMSL",
        index_field=":PRMSL:mean sea level:",
        alternate_index_fields=(":MSLMA:mean sea level:", ":MSLET:mean sea level:"),
        ecmwf_param="msl",
        open_meteo="pressure_msl",
        grib2_category=3,
        grib2_number=1,
        grib2_aliases=((0, 3, 0), (0, 3, 198), (0, 3, 192)),
        grib2_level_type=101,
        gdal_unit="Pa",
    ),
    # Composite reflectivity: the column maximum of the equivalent
    # reflectivity factor, so its fixed surface is the entire atmosphere
    # (code table 4.5 value 10, which carries no surface value). It arrives
    # two ways under one identity: as the radar mosaic's NetCDF observation
    # series (xue/observation.py), and as the reflectivity a
    # convection-allowing model forecasts — HRRR's ``REFC`` record, NCEP's
    # local 0/16/196 (the alias), which GDAL reports in dB. The same
    # quantity in the same unit, so a forecast bundle and an observation
    # bundle draw with one palette.
    "cref": VariableSpec(
        id="cref",
        # GDAL's GRIB tables spell dBZ "dB"; the radar mosaic's NetCDF spells
        # it in full.
        conversion=rules.REFLECTIVITY,
        gdal_rules=(rules.entire_atmosphere("REFC"), rules.template_mrms()),
        # Reflectivity moves with the weather like precipitation: raw codes.
        predictor="raw",
        companions=("poster", "video"),
        label="Composite radar reflectivity",
        output_unit="dBZ",
        value_range=(0, 80),
        grib_element="REFC",
        index_field=":REFC:entire atmosphere:",
        alternate_index_fields=(":REFC:entire atmosphere (considered as a single layer):",),
        grib2_category=16,
        grib2_number=5,
        grib2_aliases=((0, 16, 196),),
        grib2_level_type=10,
        gdal_unit="dB",
        # The MRMS mosaic's own composite: the MRMS-local 209/10/0, stamped on
        # a "specific altitude above mean sea level" surface at 500 m rather
        # than the entire atmosphere, in dBZ. Points outside radar coverage
        # carry -999 and points inside it with no echo -99 (the product's
        # missing and no-coverage sentinels); both are the codebook bottom,
        # which is the value a renderer paints as nothing, and the sub-zero
        # returns that remain are clamped there by the codebook.
        mrms_product="MergedReflectivityQCComposite_00.50",
        grib2_alternates=(
            RecordAlternate(209, 10, 0, 102, 500.0, gdal_unit="dBZ"),
            # RRFS: the WMO number on NCEP's single-layer atmosphere.
            RecordAlternate(0, 16, 5, 200),
            # The NAM's awphys output (WOOF-NAM): NCEP's local number on the
            # same single-layer atmosphere.
            RecordAlternate(0, 16, 196, 200),
        ),
        fill_values=(-999.0, -99.0),
    ),
    # The radar quality index: the MRMS mosaic's own estimate, 0 to 1 in
    # tenths, of how far each cell's reflectivity can be trusted near the
    # ground — 1 close to a radar with a clear beam, falling with range as
    # the beam rises above the surface and widens, and under terrain
    # blockage or the melting layer. It is the coverage the composite's code
    # 0 cannot state: ``cref`` paints "no echo" and "no radar" alike, and
    # this field tells them apart. There is no WMO parameter for it, so the
    # MRMS-local 209/8/0 on a "specific altitude above mean sea level"
    # surface at 0 m is the primary identity, as for the reflectivity
    # volume. Points outside coverage carry -3 and missing points -1; both
    # become the bottom of the range, one step below an index of 0, so the
    # codebook keeps "no coverage" and "no quality" apart (the soil layers'
    # rule). Unitless; GDAL spells it ``[non-dim]``. The field follows the
    # network rather than the weather, so its chunks difference against
    # the previous frame.
    "rqi": VariableSpec(
        id="rqi",
        conversion=rules.NON_DIMENSIONAL,
        gdal_rules=(rules.template_mrms(),),
        label="Radar quality index",
        output_unit="1",
        value_range=(-0.1, 1.0),
        grib_element="RadarQualityIndex",
        mrms_product="RadarQualityIndex_00.00",
        grib2_discipline=209,
        grib2_category=8,
        grib2_number=0,
        grib2_level_type=102,
        grib2_level_value=0.0,
        gdal_unit="non-dim",
        fill_values=(-3.0, -1.0),
    ),
    # Three more surface diagnostics, each a GRIB record of its own with no
    # unit conversion. Registered from the GFS pgrb2 set; ECMWF open data
    # carries neighbours rather than equivalents, each accepted through a
    # ``RecordAlternate`` so the two models publish one chart under one
    # identity. Registration is not publication: which sources ship these
    # is sources.py, and widening a source's input list means recutting its
    # crop fixture under tests/fixtures/ alongside.
    #
    # Wind gust: the instantaneous surface gust diagnostic, 0/2/22 on the
    # ground surface (the ``:GUST:surface:`` pgrb2 record). ECMWF's is the
    # same parameter on the 10 m surface as the *maximum* over the interval
    # ending at the frame (product template 4.8, statistical process 2):
    # an hour while the model post-processes hourly, then the three- and
    # six-hour steps' own length — and, under ``10fg3``, spelled
    # differently for the 3-hourly steps beyond 90 hours. At the analysis
    # the interval is empty and the record all zeros, so a source lists it
    # under ``optional_at_analysis`` and the series starts at the first
    # step, like a de-accumulated rate.
    "gust": VariableSpec(
        id="gust",
        conversion=rules.SPEED,
        # pgrb2's instantaneous gust on the ground surface, ECMWF's interval
        # maximum on the 10 m surface.
        gdal_rules=(rules.surface("GUST"), rules.height("GUST", 10)),
        label="Wind gust",
        dwd_param="VMAX_10M",
        output_unit="m/s",
        value_range=(0, 127),
        grib_element="GUST",
        index_field=":GUST:surface:",
        ecmwf_param="10fg",
        ecmwf_alternate_params=("10fg3",),
        open_meteo="wind_gusts_10m",
        grib2_category=2,
        grib2_number=22,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_alternates=(RecordAlternate(0, 2, 22, 103, 10.0, statistical=2),),
        gdal_unit="m/s",
    ),
    # Total cloud cover over the whole column, 0/6/1 on the entire atmosphere
    # (surface type 10, no value). pgrb2 carries the instantaneous record
    # beside an interval average of the same field; the ``ave fcst`` phrase
    # is excluded exactly as it is for prate, and the identity's missing
    # statistical process rejects the average at the GRIB2 header too.
    # ECMWF ``tcc`` is the ECMWF-local 0/6/192 as a 0–1 fraction on the
    # ground surface (GDAL reports its unit as "-"), which the converter
    # scales to percent; AIFS writes the same ``tcc`` under the WMO 0/6/1 in
    # percent, but as a layer from the ground surface to the top of the
    # atmosphere rather than on the entire-atmosphere surface.
    # NCEP spells the surface out in full in the CFSv2 sidecars
    # (``TCDC:entire atmosphere (considered as a single layer)``) where
    # pgrb2 abbreviates it, so the long spelling is an alternate phrase —
    # and writes the surface as the NCEP-local type 200 rather than the WMO
    # type 10 pgrb2 uses for the same "entire atmosphere" layer, which GDAL
    # renders ``0-EATM`` either way, so that is an alternate record too.
    "tcdc": VariableSpec(
        id="tcdc",
        conversion=rules.CLOUD_COVER,
        # pgrb2's entire-atmosphere record, IFS open data's local fraction
        # (0/6/192, which GDAL's tables do not know, so the element is
        # "unknown" and the comment carries the triple), or AIFS's WMO
        # record as a layer from the ground surface up.
        gdal_rules=(
            rules.entire_atmosphere("TCDC"),
            rules.local_parameter(6, 192),
            rules.surface("TCDC"),
        ),
        label="Total cloud cover",
        dwd_param="CLCT",
        output_unit="%",
        value_range=(0, 100),
        grib_element="TCDC",
        index_field=":TCDC:entire atmosphere:",
        excluded_index_phrases=("ave fcst",),
        alternate_index_fields=(":TCDC:entire atmosphere (considered as a single layer):",),
        ecmwf_param="tcc",
        open_meteo="cloud_cover",
        grib2_category=6,
        grib2_number=1,
        grib2_level_type=10,
        grib2_alternates=(
            RecordAlternate(0, 6, 192, 1, gdal_unit="-"),
            RecordAlternate(0, 6, 1, 1),
            RecordAlternate(0, 6, 1, 200),
        ),
        gdal_unit="%",
    ),
    # Surface-based convective available potential energy, 0/7/6 on the
    # ground surface. pgrb2 also carries the 180 mb and 255 mb mixed-layer
    # variants on surface type 108; the ``:CAPE:surface:`` phrase and the
    # surface type pick the surface-based one. ECMWF open data carries the
    # most-unstable CAPE (``mucape``), the same parameter departing from
    # surface type 17 (the level of the most unstable parcel): a different
    # parcel, the same chart.
    "cape": VariableSpec(
        id="cape",
        conversion=rules.ENERGY_PER_MASS,
        # ECMWF's mucape departs from surface type 17, which GDAL describes
        # as the most unstable parcel's level and gives no short name.
        gdal_rules=(rules.surface("CAPE"), rules.phrase("CAPE", "most unstable", "mudl")),
        label="Convective available potential energy",
        output_unit="J/kg",
        value_range=(0, 6350),
        grib_element="CAPE",
        index_field=":CAPE:surface:",
        ecmwf_param="mucape",
        open_meteo="cape",
        grib2_category=7,
        grib2_number=6,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_alternates=(RecordAlternate(0, 7, 6, 17),),
        gdal_unit="J/kg",
    ),
    # Convective inhibition, 0/7/7 on the ground surface: the negative area
    # under the parcel path, so never positive. GFS caps the field near
    # -1000 J/kg in the strongest cap; the codebook runs to -1016 at 4 J/kg
    # — far below the tens a CIN chart classes, and fine enough to keep the
    # weak 0 to -50 capping that decides whether a storm fires.
    "cin": VariableSpec(
        id="cin",
        conversion=rules.ENERGY_PER_MASS,
        label="Convective inhibition",
        output_unit="J/kg",
        value_range=(-1016.0, 0.0),
        grib_element="CIN",
        index_field=":CIN:surface:",
        grib2_category=7,
        grib2_number=7,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="J/kg",
    ),
    # Planetary boundary layer height, 0/3/18 in the WMO table but published
    # by NCEP under its local 0/3/196 on the ground surface, which is the
    # number pgrb2's ``:HPBL:surface:`` record carries. Metres, up to the
    # ~5 km a deep desert or marine boundary layer reaches.
    "hpbl": VariableSpec(
        id="hpbl",
        conversion=rules.METRES,
        label="Planetary boundary layer height",
        output_unit="m",
        value_range=(0.0, 5080.0),
        grib_element="HPBL",
        index_field=":HPBL:surface:",
        grib2_category=3,
        grib2_number=196,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="m",
    ),
    # Orography: the model's own terrain height, on the ground surface and
    # invariant in time, so its bundle carries one frame (``static``). GFS,
    # HRRR and sflux write it as the geopotential height 0/3/5 on the ground
    # surface (``:HGT:surface:``, gpm); ECMWF open data (IFS and AIFS) writes
    # the geopotential itself, 0/3/4 on the same surface, which the alternate
    # accepts and the converter divides by g to metres; DWD (``HSURF``) and
    # Météo-France write the geometric height 0/3/6 in metres, which a second
    # alternate takes as it is. The codebook's floor is the Dead Sea shore
    # and its 37 m step lifts the top past Everest, so one global scale
    # covers every model in the set. A reader draws it as a static relief
    # layer and, later, a finer DEM beside it.
    "orog": VariableSpec(
        id="orog",
        conversion=rules.GEOPOTENTIAL_TO_METRES,
        # NCEP's HGT on the surface; ECMWF's geopotential, which GDAL names
        # GP and describes only in the comment; the geometric height, which
        # GDAL names DIST.
        gdal_rules=(rules.surface("HGT", "DIST"), rules.geopotential_surface("GP", "Z")),
        label="Orography",
        output_unit="m",
        value_range=(-430.0, 8968.0),
        grib_element="HGT",
        index_field=":HGT:surface:",
        ecmwf_param="z",
        grib2_category=3,
        grib2_number=5,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_alternates=(
            # ECMWF's surface geopotential, in m² s⁻²: the same surface, the
            # parameter one number down the table. The alternate's unit is
            # the geopotential spelling so the converter scales it.
            RecordAlternate(0, 3, 4, level_type=1, gdal_unit="(m^2)/(s^2)"),
            # DWD's and Météo-France's geometric height of the surface, in
            # metres: the parameter two numbers further on.
            RecordAlternate(0, 3, 6, level_type=1, gdal_unit="m"),
        ),
        gdal_unit="gpm",
        dwd_param="HSURF",
        static=True,
    ),
    # The four categorical precipitation-type flags pgrb2 carries, each a 0/1
    # field on the ground surface (NCEP-local 0/1/192–195, GRIB2 code table
    # 4.222's "yes/no"): rain, freezing rain, ice pellets and snow. They are
    # input-only — the converter combines them into the one categorical
    # ``ptype`` a run publishes (:func:`xuebuild.derive.derive_ptype`) —
    # so none of the four ever reaches a bundle and none needs a codebook.
    "crain": VariableSpec(
        id="crain",
        # GDAL reports the flags under the code table's own name rather than
        # a physical unit: ``0=no; 1=yes``, or ``(Code table 4.222)`` from
        # another driver.
        conversion=rules.code_table("4.222"),
        label="Categorical rain",
        output_unit="1",
        value_range=(0.0, 1.0),
        grib_element="CRAIN",
        index_field=":CRAIN:surface:",
        # From f001 on pgrb2 carries an interval average of each flag beside
        # the instantaneous record (``0-1 hour ave fcst``); the type at the
        # frame is the instantaneous one, as for prate and the cloud covers.
        excluded_index_phrases=("ave fcst",),
        grib2_category=1,
        grib2_number=192,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="0=no; 1=yes",
    ),
    "cfrzr": VariableSpec(
        id="cfrzr",
        conversion=rules.code_table("4.222"),
        label="Categorical freezing rain",
        output_unit="1",
        value_range=(0.0, 1.0),
        grib_element="CFRZR",
        index_field=":CFRZR:surface:",
        excluded_index_phrases=("ave fcst",),
        grib2_category=1,
        grib2_number=193,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="0=no; 1=yes",
    ),
    "cicep": VariableSpec(
        id="cicep",
        conversion=rules.code_table("4.222"),
        label="Categorical ice pellets",
        output_unit="1",
        value_range=(0.0, 1.0),
        grib_element="CICEP",
        index_field=":CICEP:surface:",
        excluded_index_phrases=("ave fcst",),
        grib2_category=1,
        grib2_number=194,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="0=no; 1=yes",
    ),
    "csnow": VariableSpec(
        id="csnow",
        conversion=rules.code_table("4.222"),
        label="Categorical snow",
        output_unit="1",
        value_range=(0.0, 1.0),
        grib_element="CSNOW",
        index_field=":CSNOW:surface:",
        excluded_index_phrases=("ave fcst",),
        grib2_category=1,
        grib2_number=195,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="0=no; 1=yes",
    ),
    # Precipitation type: the four flags above combined into one categorical
    # field, derived by the converter and never fetched, so the record
    # matching fields stay empty. The values are WMO code table 4.201's own,
    # the codes a chart keys on: 0 no precipitation, 1 rain, 3 freezing rain,
    # 5 snow, 8 ice pellets (the codes between are other types GFS does not
    # report and are never written). When two flags disagree at a point —
    # NCEP's categorical fields are mutually exclusive by construction, and an
    # analysis has no multi-flag cell — the order rain, freezing
    # rain, ice pellets, snow decides, each later flag overriding; both
    # encoders must share that order to stay byte-identical.
    "ptype": VariableSpec(
        id="ptype",
        conversion=rules.code_table("4.201"),
        # A codebook of classes never differences: every class boundary moves
        # with the weather, and a category's code is not a number.
        predictor="raw",
        label="Precipitation type",
        output_unit="1",
        value_range=(0.0, 8.0),
        grib2_category=1,
        grib2_number=19,
        grib2_level_type=1,
        grib2_level_value=0.0,
    ),
    # The precipitation type as a field of its own, 0/1/19 on the ground surface:
    # what ECMWF publishes where NCEP has four flags (``ptype`` above is derived
    # from those, on a book that stops at 8). The values are WMO code table
    # 4.201's: 1 rain, 3 freezing rain, 5 snow, 6 wet snow, 7 a mixture of rain
    # and snow, 8 ice pellets, 12 freezing drizzle. The parameter is the WMO one
    # ``ptype`` carries too; ECMWF writes the surface with no value where ``ptype``
    # declares 0, which is what tells a viewer which book it is reading. GDAL's
    # tables name the record differently from one version to the next, hence the
    # template.
    "ptypeec": VariableSpec(
        id="ptypeec",
        conversion=rules.code_table("4.201"),
        gdal_rules=(rules.surface("PTYPE"), rules.template()),
        predictor="raw",
        label="Precipitation type",
        output_unit="1",
        value_range=(0.0, 12.0),
        grib_element="PTYPE",
        ecmwf_param="ptype",
        grib2_category=1,
        grib2_number=19,
        grib2_level_type=1,
        grib2_level_value=None,
        gdal_unit=(
            "0=No precipitation; 1=Rain; 2=Thunderstorm; 3=Freezing rain; 4=Mixed/ice; 5=Snow; 6=Wet snow; 7=Mixture of rain and snow; 8=Ice pellets; 9=Graupel; 10=Hail; 11=Drizzle; 12=Freezing drizzle; 13=Hail (less than 5 mm); 14=Hail (greater than or equal to 5 mm); 15-191=Reserved; 192-254=Reserved for local use; 255=Missing"
        ),
    ),
    # The height of the 0 °C isotherm above sea level, 0/3/5 on surface type 4.
    # NCEP writes 0 where the whole column is below freezing.
    "fzlvl": VariableSpec(
        id="fzlvl",
        conversion=rules.GEOPOTENTIAL_METRES,
        gdal_rules=(rules.phrase("HGT", "0deg"),),
        label="Height of the 0 °C isotherm",
        output_unit="m",
        value_range=(0.0, 6350.0),
        grib_element="HGT",
        index_field=":HGT:0C isotherm:",
        grib2_category=3,
        grib2_number=5,
        grib2_level_type=4,
        grib2_level_value=0.0,
        gdal_unit="gpm",
    ),
    # The model's own percentage of the precipitation falling frozen, 0/1/39 on
    # the ground surface: what says "both" where the four flags above name one
    # type a cell. A dry cell carries -50, and the flagless blend of that with
    # its wet neighbours is a negative number; the codebook starts at 0, so
    # either reads as nothing frozen.
    "cpofp": VariableSpec(
        id="cpofp",
        conversion=rules.PERCENT,
        label="Percent of frozen precipitation",
        output_unit="%",
        value_range=(0.0, 100.0),
        grib_element="CPOFP",
        index_field=":CPOFP:surface:",
        grib2_category=1,
        grib2_number=39,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="%",
    ),
    # Surface visibility, 0/19/0 on the ground surface. GRIB2 carries metres
    # (GFS caps it at ~24 km); the codebook quantizes kilometres.
    "vis": VariableSpec(
        id="vis",
        # Only metres are accepted: a file already in km would divide twice,
        # and no source publishes one.
        conversion=rules.METRE_TO_KILOMETRE,
        label="Visibility",
        output_unit="km",
        value_range=(0, 25),
        grib_element="VIS",
        index_field=":VIS:surface:",
        open_meteo="visibility",
        grib2_category=19,
        grib2_number=0,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="m",
    ),
    # 2 m dew point, 0/0/6 on the 2 m surface — the 2 m temperature's own
    # matching and unit rules (GDAL normalizes it to Celsius too). ECMWF open
    # data carries it as ``2d``.
    "dpt2m": VariableSpec(
        id="dpt2m",
        conversion=rules.CELSIUS,
        label="2 meter dew point temperature",
        output_unit="°C",
        value_range=(-70, 40),
        grib_element="DPT",
        index_field=":DPT:2 m above ground:",
        ecmwf_param="2d",
        open_meteo="dew_point_2m",
        grib2_category=0,
        grib2_number=6,
        grib2_level_type=103,
        grib2_level_value=2.0,
        gdal_unit="C",
    ),
    # 2 m relative humidity, 0/1/1 on the 2 m surface: the isobaric
    # humidity's identity and unit rule on the 2 m temperature's surface.
    "rh2m": VariableSpec(
        id="rh2m",
        conversion=rules.PERCENT,
        label="2 meter relative humidity",
        output_unit="%",
        value_range=(0, 100),
        grib_element="RH",
        index_field=":RH:2 m above ground:",
        grib2_category=1,
        grib2_number=1,
        grib2_level_type=103,
        grib2_level_value=2.0,
        gdal_unit="%",
    ),
    # NCEP's apparent temperature (heat index above 26.7 °C, wind chill below
    # 10 °C, the air temperature between), 0/0/21 on the 2 m surface. A
    # record of its own rather than a derivation, so it is GFS-only.
    "aptmp2m": VariableSpec(
        id="aptmp2m",
        conversion=rules.CELSIUS,
        label="2 meter apparent temperature",
        output_unit="°C",
        value_range=(-90, 60),
        grib_element="APTMP",
        index_field=":APTMP:2 m above ground:",
        grib2_category=0,
        grib2_number=21,
        grib2_level_type=103,
        grib2_level_value=2.0,
        gdal_unit="C",
    ),
    # The departure of the 2 m temperature from a reference period's mean,
    # 0/0/9 (temperature anomaly) on the 2 m surface. No source reads or
    # publishes it: ``xue era5-annual`` computes it from monthly means and
    # writes the codes itself, so it has no GRIB element and no band rule.
    # A departure, like a spread, has no offset between kelvin and degrees
    # Celsius, so the unit and the rule are the temperature spread's
    # (``tmp850sd``). Its frames are years, and the differences from one year
    # to the next compress worse than the values: no temporal predictor.
    "tmpa2m": VariableSpec(
        id="tmpa2m",
        conversion=rules.as_is("k", "c"),
        predictor="raw",
        label="2 meter temperature anomaly",
        output_unit="°C",
        value_range=(-8.0, 7.875),
        grib2_category=0,
        grib2_number=9,
        grib2_level_type=103,
        grib2_level_value=2.0,
    ),
    # Precipitable water: the vertically integrated water vapour of the whole
    # column, 0/1/3 on NCEP's local "entire atmosphere (considered as a single
    # layer)" surface (type 200, which carries no value, like the WMO type 10
    # pgrb2 writes the total cloud cover on). GRIB2 carries it in kg/m², which
    # is a millimetre of liquid water — the number a chart of it is read in —
    # so no unit conversion applies and the codebook quantizes it as it
    # arrives. ECMWF open data carries the same field as ``tcwv``.
    "pwat": VariableSpec(
        id="pwat",
        conversion=rules.COLUMN_MASS,
        label="Precipitable water",
        output_unit="kg/m²",
        value_range=(0.0, 127.0),
        grib_element="PWAT",
        index_field=":PWAT:entire atmosphere (considered as a single layer):",
        grib2_category=1,
        grib2_number=3,
        grib2_level_type=200,
        gdal_unit="kg/(m^2)",
    ),
    # The cloud layers: three parameters of their own (0/6/3, 0/6/4, 0/6/5),
    # each on its own layer surface (214 low, 224 middle, 234 high — code
    # table 4.5's cloud layers, which carry no value). pgrb2 writes an
    # instantaneous record beside an interval average of each; the average
    # is excluded by phrase and rejected by its statistical process, as for
    # the total. AIFS open data carries the three (``lcc`` / ``mcc`` /
    # ``hcc``, in percent) on surfaces of its own: the low layer from the
    # ground surface, the middle from the 800 hPa isobaric surface, the high
    # from 450 hPa — the ECMWF layer boundaries as first fixed surfaces.
    # IFS open data carries none of them.
    "lcdc": VariableSpec(
        id="lcdc",
        conversion=rules.CLOUD_COVER,
        # The layer surface as GDAL spells it (code table 4.5 type 214), with
        # the layer's name as the fallback for AIFS's own surfaces.
        gdal_rules=(rules.cloud_layer("LCDC", "0-LCY", "low cloud"),),
        label="Low cloud cover",
        output_unit="%",
        value_range=(0, 100),
        grib_element="LCDC",
        index_field=":LCDC:low cloud layer:",
        excluded_index_phrases=("ave fcst",),
        ecmwf_param="lcc",
        open_meteo="cloud_cover_low",
        grib2_category=6,
        grib2_number=3,
        grib2_level_type=214,
        grib2_alternates=(RecordAlternate(0, 6, 3, 1),),
        gdal_unit="%",
    ),
    "mcdc": VariableSpec(
        id="mcdc",
        conversion=rules.CLOUD_COVER,
        gdal_rules=(rules.cloud_layer("MCDC", "0-MCY", "middle cloud", "medium cloud"),),
        label="Middle cloud cover",
        output_unit="%",
        value_range=(0, 100),
        grib_element="MCDC",
        index_field=":MCDC:middle cloud layer:",
        excluded_index_phrases=("ave fcst",),
        ecmwf_param="mcc",
        open_meteo="cloud_cover_mid",
        grib2_category=6,
        grib2_number=4,
        grib2_level_type=224,
        grib2_alternates=(RecordAlternate(0, 6, 4, 100, 80000.0),),
        gdal_unit="%",
    ),
    "hcdc": VariableSpec(
        id="hcdc",
        conversion=rules.CLOUD_COVER,
        gdal_rules=(rules.cloud_layer("HCDC", "0-HCY", "high cloud"),),
        label="High cloud cover",
        output_unit="%",
        value_range=(0, 100),
        grib_element="HCDC",
        index_field=":HCDC:high cloud layer:",
        excluded_index_phrases=("ave fcst",),
        ecmwf_param="hcc",
        open_meteo="cloud_cover_high",
        grib2_category=6,
        grib2_number=5,
        grib2_level_type=234,
        grib2_alternates=(RecordAlternate(0, 6, 5, 100, 45000.0),),
        gdal_unit="%",
    ),
    # The ocean fields of the pgrb2 set. The surface temperature is the
    # model's ground-or-water skin temperature, 0/0/0 on surface type 1 (the
    # ``:TMP:surface:`` record) — over the sea it is the SST analysis the
    # cycle was started from, which is what a chart of it is read for, and
    # over land a skin that runs well past the 2 m air temperature, hence a
    # codebook that reaches 67 °C. The two sea ice fields are GRIB2's
    # oceanographic discipline (10): ice cover (10/2/0) arrives as a 0–1
    # proportion the codebook quantizes in percent, ice thickness (10/2/1)
    # in metres. The ice temperature beside them (10/2/8) is not registered:
    # pgrb2 writes it with a missing-value substitute GDAL reports under the
    # wrong unit. ECMWF writes the skin temperature as its own parameter,
    # 0/0/17 (``skt``, GDAL's SKINT), with no surface value, and the sea ice
    # thickness (``sithick``) under the same 10/2/1 with no surface value
    # and a bitmap over land; ECMWF open data carries no ice cover.
    "tmpsfc": VariableSpec(
        id="tmpsfc",
        conversion=rules.CELSIUS,
        # ECMWF's skin temperature is SKINT where pgrb2's surface TMP is the
        # same field.
        gdal_rules=(rules.surface("TMP", "SKINT"),),
        label="Surface temperature",
        output_unit="°C",
        value_range=(-60, 67),
        grib_element="TMP",
        index_field=":TMP:surface:",
        ecmwf_param="skt",
        open_meteo="surface_temperature",
        grib2_category=0,
        grib2_number=0,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_alternates=(RecordAlternate(0, 0, 17, 1),),
        gdal_unit="C",
    ),
    "icec": VariableSpec(
        id="icec",
        conversion=rules.PROPORTION_TO_PERCENT,
        label="Sea ice cover",
        output_unit="%",
        value_range=(0, 100),
        grib_element="ICEC",
        index_field=":ICEC:surface:",
        grib2_discipline=10,
        grib2_category=2,
        grib2_number=0,
        grib2_level_type=1,
        grib2_level_value=0.0,
        gdal_unit="Proportion",
    ),
    "icetk": VariableSpec(
        id="icetk",
        conversion=rules.METRES,
        label="Sea ice thickness",
        output_unit="m",
        value_range=(0, 5),
        grib_element="ICETK",
        index_field=":ICETK:surface:",
        ecmwf_param="sithick",
        open_meteo="sea_ice_thickness",
        grib2_discipline=10,
        grib2_category=2,
        grib2_number=1,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_alternates=(RecordAlternate(10, 2, 1, 1),),
        gdal_unit="m",
        fill_values=(9999.0,),
    ),
    # The wave fields, read from the cycle's second file family
    # (``sources.CompanionFile``: GFS-Wave's ``wave/gridded`` product, the
    # ``wave`` stream of ECMWF open data — both on the same 0.25° grid and
    # axis as their atmosphere): the significant height of combined wind
    # waves and swell (10/0/3), the primary wave mean period (10/0/11) and
    # the primary wave direction (10/0/10, degrees true, the direction the
    # waves come *from*). All three sit on the water surface (type 1), which
    # WAVEWATCH III writes with a surface value of 1 where every pgrb2
    # surface record carries 0 and ECMWF writes none — so the registry
    # declares no value and the matchers accept any, and the metadata
    # writes the surface as carrying none. ECMWF's period is the peak
    # period (``pp1d``, 10/0/34) and its direction the mean direction of
    # combined wind waves and swell (``mwd``, 10/0/14), each the nearest
    # neighbour of the WAVEWATCH III quantity and accepted as an alias. The
    # records carry a bitmap: land (and the ice edge) arrives as GDAL's
    # nodata value, 9999, and becomes the bottom of each codebook.
    "htsgw": VariableSpec(
        id="htsgw",
        conversion=rules.METRES,
        label="Significant wave height",
        output_unit="m",
        value_range=(0, 25),
        grib_element="HTSGW",
        index_field=":HTSGW:surface:",
        ecmwf_param="swh",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=3,
        grib2_level_type=1,
        gdal_unit="m",
        fill_values=(9999.0,),
    ),
    "perpw": VariableSpec(
        id="perpw",
        conversion=rules.SECONDS,
        # ECMWF's peak period, PWPER, stands in for WAVEWATCH III's PERPW.
        gdal_rules=(rules.surface("PERPW", "PWPER"),),
        label="Primary wave mean period",
        output_unit="s",
        value_range=(0, 25),
        grib_element="PERPW",
        index_field=":PERPW:surface:",
        ecmwf_param="pp1d",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=11,
        grib2_aliases=((10, 0, 34),),
        grib2_level_type=1,
        gdal_unit="s",
        fill_values=(9999.0,),
    ),
    "dirpw": VariableSpec(
        id="dirpw",
        # Degrees true (GDAL spells it "Degree true"); the converter reduces it
        # modulo 360 itself.
        conversion=rules.DEGREES_TRUE,
        # ECMWF's mean wave direction, WWSDIR, stands in for DIRPW.
        gdal_rules=(rules.surface("DIRPW", "WWSDIR"),),
        label="Primary wave direction",
        output_unit="°",
        value_range=(0, 358),
        grib_element="DIRPW",
        index_field=":DIRPW:surface:",
        ecmwf_param="mwd",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=10,
        grib2_aliases=((10, 0, 14),),
        grib2_level_type=1,
        gdal_unit="Degree true",
        fill_values=(9999.0,),
    ),
    # The sea split into its parts, from the same GFS-Wave file: the wind
    # sea — the waves the local wind is still raising — as a height
    # (10/0/5), a mean period (10/0/6) and a direction (10/0/4) on the water
    # surface like the combined fields, and the first swell partition — the
    # most energetic system of waves that have left the wind that raised
    # them — as the same three (10/0/8, 10/0/9, 10/0/7). WAVEWATCH III
    # writes up to three swell partitions as an ordered sequence: surface
    # type 241 (local to NCEP, "ordered sequence of data"), whose value is
    # the partition's rank, 1 being the strongest. The rank is the only thing
    # that tells the three apart — same parameter, same grid — so the swell
    # identities declare the value and match only 1. GDAL knows no name for
    # the surface and spells it ``1-RESERVED(241)``; the matcher reads the
    # rank off the assembled template instead (the ``template-rank`` rule).
    # The directions are degrees true the waves come *from*, like ``dirpw``,
    # and like it are inputs only: each ships inside the vector derived from
    # it and its height. Every record carries the bitmap the combined fields
    # do, and land becomes the bottom of each codebook the same way.
    "wvhgt": VariableSpec(
        id="wvhgt",
        conversion=rules.METRES,
        label="Significant height of wind waves",
        output_unit="m",
        value_range=(0, 25),
        grib_element="WVHGT",
        index_field=":WVHGT:surface:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=5,
        grib2_level_type=1,
        gdal_unit="m",
        fill_values=(9999.0,),
    ),
    "wvper": VariableSpec(
        id="wvper",
        conversion=rules.SECONDS,
        label="Mean period of wind waves",
        output_unit="s",
        value_range=(0, 25),
        grib_element="WVPER",
        index_field=":WVPER:surface:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=6,
        grib2_level_type=1,
        gdal_unit="s",
        fill_values=(9999.0,),
    ),
    "wvdir": VariableSpec(
        id="wvdir",
        conversion=rules.DEGREES_TRUE,
        label="Direction of wind waves",
        output_unit="°",
        value_range=(0, 358),
        grib_element="WVDIR",
        index_field=":WVDIR:surface:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=4,
        grib2_level_type=1,
        gdal_unit="Degree true",
        fill_values=(9999.0,),
    ),
    "swhgt": VariableSpec(
        id="swhgt",
        conversion=rules.METRES,
        label="Significant height of swell waves (first partition)",
        output_unit="m",
        value_range=(0, 25),
        grib_element="SWELL",
        index_field=":SWELL:1 in sequence:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=8,
        grib2_level_type=241,
        grib2_level_value=1.0,
        gdal_unit="m",
        fill_values=(9999.0,),
    ),
    "swper": VariableSpec(
        id="swper",
        conversion=rules.SECONDS,
        label="Mean period of swell waves (first partition)",
        output_unit="s",
        value_range=(0, 25),
        grib_element="SWPER",
        index_field=":SWPER:1 in sequence:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=9,
        grib2_level_type=241,
        grib2_level_value=1.0,
        gdal_unit="s",
        fill_values=(9999.0,),
    ),
    "swdir": VariableSpec(
        id="swdir",
        conversion=rules.DEGREES_TRUE,
        label="Direction of swell waves (first partition)",
        output_unit="°",
        value_range=(0, 358),
        grib_element="SWDIR",
        index_field=":SWDIR:1 in sequence:",
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=7,
        grib2_level_type=241,
        grib2_level_value=1.0,
        gdal_unit="Degree true",
        fill_values=(9999.0,),
    ),
    # The wave vector: the significant wave height laid along the direction
    # the waves travel, as an eastward and a northward component in metres
    # — derived by the converter from ``htsgw`` and ``dirpw``
    # (derive.derive_wave_vector), never fetched, so the record-matching
    # fields stay empty. It exists so a renderer can draw the sea the way it
    # draws the wind: the height as a filled magnitude, the direction as
    # particles. GRIB2 has no parameter for such a pair; 250 / 251 are
    # local-use numbers of our own in the waves category, the way the vapour
    # flux components are in the moisture category. Same water surface as
    # the inputs, with no value declared; land, 0 in both inputs, is (0, 0).
    "uwave": VariableSpec(
        id="uwave",
        label="U wave vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=250,
        grib2_level_type=1,
    ),
    "vwave": VariableSpec(
        id="vwave",
        label="V wave vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=251,
        grib2_level_type=1,
    ),
    # The wind-sea and swell vectors: each partition's height laid along its
    # own direction of travel, derived the way the wave vector is
    # (derive.derive_wave_vector) from ``wvhgt`` / ``wvdir`` and
    # ``swhgt`` / ``swdir``, under the next four local numbers in the waves
    # category. Each pair sits on the surface its inputs do: the wind sea's
    # on the water surface with no value, the swell's on the first rank of
    # the ordered sequence.
    "uwindwave": VariableSpec(
        id="uwindwave",
        label="U wind-wave vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=252,
        grib2_level_type=1,
    ),
    "vwindwave": VariableSpec(
        id="vwindwave",
        label="V wind-wave vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=253,
        grib2_level_type=1,
    ),
    "uswell": VariableSpec(
        id="uswell",
        label="U swell vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=254,
        grib2_level_type=241,
        grib2_level_value=1.0,
    ),
    "vswell": VariableSpec(
        id="vswell",
        label="V swell vector component",
        output_unit="m",
        value_range=(-25, 25),
        grib2_discipline=10,
        grib2_category=0,
        grib2_number=255,
        grib2_level_type=241,
        grib2_level_value=1.0,
    ),
    # The satellite channels: brightness temperature at the top of the
    # atmosphere (GRIB2 0/4/4 on surface 8, "nominal top of the
    # atmosphere"), one parameter for every infrared band of every imager,
    # so the ``band`` block beside it (xuebuild/satellite/platforms.py,
    # written from ``SourceSpec.bands``) is what says which channel of which
    # instrument this is. Not fetched from GRIB at all: a satellite source
    # arrives as the NetCDF series the fetch stage warps and stacks
    # (xuebuild/satellite/), read by xuebuild/observation.py, so the record
    # matching fields stay empty. The infrared window at 10.4 µm first
    # (AHI band 13, ABI channel 13): the cloud-top temperature every
    # weather picture is drawn from. Cells the disk never covers arrive as
    # the product's fill and become the bottom of the codebook, 180 K —
    # below any cloud top a 10 µm channel reports — which the renderer
    # paints as nothing, the way it paints the radar mosaic's no-coverage
    # cells.
    "ir104": VariableSpec(
        id="ir104",
        label="Brightness temperature, 10.4 µm",
        output_unit="K",
        value_range=(180, 332),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    # The three other infrared windows the Dust RGB reads (AHI bands 11, 14
    # and 15; ABI channels 11, 14 and 15), the same parameter and codebook
    # as ``ir104``: registered so a source can fetch them for a composite
    # (``SourceSpec.input_variable_ids``) or publish them by a source-table
    # line; no source publishes them.
    "ir086": VariableSpec(
        id="ir086",
        label="Brightness temperature, 8.6 µm",
        output_unit="K",
        value_range=(180, 332),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    "ir112": VariableSpec(
        id="ir112",
        label="Brightness temperature, 11.2 µm",
        output_unit="K",
        value_range=(180, 332),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    "ir123": VariableSpec(
        id="ir123",
        label="Brightness temperature, 12.3 µm",
        output_unit="K",
        value_range=(180, 332),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    # The two further windows DEBRA reads (Miller et al. 2017: the 3.9 µm
    # window for the night thin-cirrus test and the 6.2 µm water vapour
    # band for the deep-convection test; AHI bands 7 and 8, ABI channels 7
    # and 8), the same parameter again. The 3.9 µm window is also published
    # on the disks, to show fires: a burning pixel saturates the band near
    # 400 K, so its codebook runs to 407.7 K (quantize.py) where the other
    # windows stop at 331.8 K. The 6.2 µm band is fetched for the
    # confidence field and published by no source.
    "ir039": VariableSpec(
        id="ir039",
        # Published to show fires: a hot spot one cell wide sits on a kept row
        # and column only one time in four at the half tier, so the reduced
        # tiers keep the warmest code around each site. The full tier is
        # already the peak of the source pixels (the fetch's PEAK_CHANNEL_IDS).
        decimation="peak",
        label="Brightness temperature, 3.9 µm",
        output_unit="K",
        value_range=(180, 408),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    "wv062": VariableSpec(
        id="wv062",
        label="Brightness temperature, 6.2 µm",
        output_unit="K",
        value_range=(180, 332),
        grib2_discipline=0,
        grib2_category=4,
        grib2_number=4,
        grib2_level_type=8,
    ),
    # The visible and near-infrared channels the true colour composite
    # reads: top-of-atmosphere bidirectional reflectance as the products
    # deliver it (ISatSS and CMIPF: a reflectance factor, not yet divided
    # by the cosine of the solar zenith; the producer does that), a number
    # in 0–1 that a sunlit cloud takes a little past 1. GRIB2 has no
    # reflectance parameter for an arbitrary band, so every one takes the
    # satellite-image "scaled albedo" (discipline 3, category 0, number 1)
    # on the nominal top of the atmosphere, the ``band`` block beside it
    # saying which channel, the way the infrared windows share the
    # brightness temperature parameter. AHI bands 1–4 (0.47, 0.51, 0.64,
    # 0.86 µm), ABI channels 1–3 (0.47, 0.64, 0.86 µm; the ABI has no
    # 0.51 µm band), FCI VIS 0.4–0.8. Fetched for the composite, registered
    # variables, published by no source; their codebook (not spent on any
    # bundle) starts a hundredth below zero so code 0 is the fill and a
    # night side at 0.0 stays a value on both profiles.
    "vis047": VariableSpec(
        id="vis047",
        label="Reflectance, 0.47 µm",
        output_unit="1",
        value_range=(-0.01, 1.255),
        grib2_discipline=3,
        grib2_category=0,
        grib2_number=1,
        grib2_level_type=8,
    ),
    "vis051": VariableSpec(
        id="vis051",
        label="Reflectance, 0.51 µm",
        output_unit="1",
        value_range=(-0.01, 1.255),
        grib2_discipline=3,
        grib2_category=0,
        grib2_number=1,
        grib2_level_type=8,
    ),
    "vis064": VariableSpec(
        id="vis064",
        label="Reflectance, 0.64 µm",
        output_unit="1",
        value_range=(-0.01, 1.255),
        grib2_discipline=3,
        grib2_category=0,
        grib2_number=1,
        grib2_level_type=8,
    ),
    "nir086": VariableSpec(
        id="nir086",
        label="Reflectance, 0.86 µm",
        output_unit="1",
        value_range=(-0.01, 1.255),
        grib2_discipline=3,
        grib2_category=0,
        grib2_number=1,
        grib2_level_type=8,
    ),
    # The classic Dust RGB (Lensky and Rosenfeld 2008; EUMeTrain's recipe
    # compilation; the GOES-R Quick Guide), the three guns of one composite
    # bundle, ``dustrgb``: red is the 12.3 − 10.4 µm split window, green
    # 11.2 − 8.6 µm with a gamma, blue the 10.4 µm window, each stretched
    # to 0–1 by the ``shachen`` package in the fetch stage
    # (xuebuild/satellite/producers.py) and stored as a plain number. A
    # composite has no GRIB2 parameter: each gun takes a local-use number
    # (discipline 3 space products, category 192, numbers 1–3) that means
    # nothing without the ``producer`` block beside it, which is why the
    # producer id is registered here and the shell keys on both. The
    # codebook keeps code 0 below the gun's range so a cell the disk does
    # not cover — or one an input channel lacked — is "no data" for all
    # three guns at once, and black stays a value.
    "dustr": VariableSpec(
        id="dustr",
        label="Dust RGB, red gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=1,
        grib2_level_type=8,
        producer_id="shachen",
    ),
    "dustg": VariableSpec(
        id="dustg",
        label="Dust RGB, green gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=2,
        grib2_level_type=8,
        producer_id="shachen",
    ),
    "dustb": VariableSpec(
        id="dustb",
        label="Dust RGB, blue gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=3,
        grib2_level_type=8,
        producer_id="shachen",
    ),
    # The DEBRA dust confidence (Miller et al. 2017, Eqs. 1–22, as the
    # ``shachen`` package implements them with its ABI retune), the one
    # variable of the ``dustcf`` bundle: the combined confidence factor in
    # 0–1 with the split-window gate applied — a cell where neither
    # split-window test responded reads 0, since cloud has no split-window
    # signal and dust nearly always does — computed per slot in the fetch
    # stage (xuebuild/satellite/producers.py) from five infrared windows,
    # a GFS skin temperature and the CAMEL emissivity climatology. A
    # produced field like the guns: the next local-use number under the
    # same producer, and the guns' codebook, so code 0 — a cell the disk
    # does not cover, an input lacked, or no emissivity is staged for over
    # land — is "no data" and 0.0 confidence stays a value at code 1.
    "dustcf": VariableSpec(
        id="dustcf",
        label="DEBRA dust confidence",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=4,
        grib2_level_type=8,
        producer_id="shachen",
    ),
    # The ZHOUYE dust confidence (昼夜, "day and night": shachen 0.4.0's
    # diurnally consistent scheme on DEBRA's chain), the one variable of
    # the ``zhouye`` bundle and a second product beside ``dustcf``, not a
    # replacement: the same tests and cloud mask, the terminator and night
    # sums re-read (DT2 on a fixed interval, DT3 corroborated, Eq. 19
    # intervals fitted to the day), so by day it is DEBRA's confidence and
    # at night lit dust keeps the day's reading instead of fading; the
    # split-window gate applied to the day branch as ``dustcf`` applies it
    # to the whole. Composed in the same pass as ``dustcf`` from the same
    # inputs (xuebuild/satellite/producers.py), the next free local-use
    # number under the same producer (5 is the aurora's, under none), the
    # same codebook and no-data rule.
    "zhouye": VariableSpec(
        id="zhouye",
        label="ZHOUYE dust confidence",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=6,
        grib2_level_type=8,
        producer_id="shachen",
    ),
    # The true colour composite, the three guns of the ``truecolor``
    # bundle: the 0.64, 0.51 and 0.47 µm reflectances of a slot, each
    # divided by the cosine of the solar zenith and put through one fixed
    # brightness curve, the green on the ABI synthesized from the blue,
    # the red and the 0.86 µm band it has instead, blended across the
    # terminator into white cloud from the 10.4 and 3.9 µm windows over a
    # dark ground on the night side — the recipe is
    # ``xuebuild/satellite/producers.py``'s own (``TrueColorProducer``),
    # so the producer id is this pipeline's and the version the recipe's,
    # not the package's. The guns take the next three local-use numbers
    # (7, 8, 9: 1–3 are the Dust RGB's, 4 and 6 the confidences', 5 the
    # aurora's; 10–12 stay unused, since published windows carried them as
    # the night microphysics guns), the guns' codebook and no-data rule: code 0 is a cell
    # the disk does not cover or an input lacked; the night side has a
    # picture.
    "truer": VariableSpec(
        id="truer",
        label="True colour, red gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=7,
        grib2_level_type=8,
        producer_id="xue",
    ),
    "trueg": VariableSpec(
        id="trueg",
        label="True colour, green gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=8,
        grib2_level_type=8,
        producer_id="xue",
    ),
    "trueb": VariableSpec(
        id="trueb",
        label="True colour, blue gun",
        output_unit="1",
        value_range=(-0.004, 1),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=9,
        grib2_level_type=8,
        producer_id="xue",
    ),
    # EFAS v5 river discharge (the Copernicus Emergency Management Service's
    # European Flood Awareness System, LISFLOOD on a 1/60° grid): the mean
    # discharge over the six hours ending at the frame, as EFAS writes it —
    # WMO 1/0/7 "discharge from rivers or streams" on the ground or water
    # surface with no value, product template 4.72 with statistical process
    # 0 (average) over 6 h. ``grib2_statistical`` records what the record
    # carries; the bundle says it through ``SourceSpec.statistical_processes``.
    # The ``xue efas-series`` tool reads the GRIB with eccodes (GDAL reads
    # template 4.72's values but none of its metadata) and writes a series,
    # so no fetch matches on this identity; it is the one the bundle carries.
    # A cell that is not a river (three cells in five, the GRIB's bitmap) is
    # the series' fill, ``EFAS_SERIES_FILL``, which ``fill_values`` folds to
    # the bottom of the range: zero discharge, the zero code. The fill is
    # negative because 9999, the GRIB's own missing value, is a discharge a
    # large river reaches. A log codebook: one plane spans a trickle to the
    # Danube's mouth.
    "dis06": VariableSpec(
        id="dis06",
        label="River discharge, 6 h mean",
        output_unit="m³/s",
        value_range=(0, 100000),
        grib2_discipline=1,
        grib2_category=0,
        grib2_number=7,
        grib2_level_type=1,
        grib2_statistical=0,
        fill_values=(EFAS_SERIES_FILL,),
    ),
    # The return-period class of each frame's discharge against EFAS v5.1's
    # own flood thresholds (the 1.5-, 2-, 5- and 20-year return levels of its
    # long-term LISFLOOD run): 1 below the 1.5-year level, then 2, 3, 4, 5 at
    # or above each. EFAS evaluates a threshold only where the upstream area
    # exceeds 50 km² and the 1.5-year level exceeds 1 m³/s; any other cell
    # is the series' fill, which ``fill_values`` folds to the bottom of the
    # range, so class 0 is "not evaluated" and stays apart from every class,
    # as code 0 is "no soil" on the soil layers. A field this pipeline
    # derives (the ``efas-series`` tool), so it is a local-use number in the
    # hydrological discipline under the ``xue`` producer, and a class
    # codebook.
    "disrp": VariableSpec(
        id="disrp",
        label="Return-period class",
        output_unit="1",
        value_range=(0, 5),
        grib2_discipline=1,
        grib2_category=192,
        grib2_number=1,
        grib2_level_type=1,
        producer_id="xue",
        fill_values=(EFAS_SERIES_FILL,),
    ),
    # The area draining through each cell, from EFAS v5's static map
    # (``ec_upArea``, square metres, written here in km²); not a river where
    # the map has no value, which is the series' fill and zero area. Static, but published on every frame: a viewer
    # reads it beside the discharge at the same frame, and the delta codec
    # makes the repeats nearly free. The next local-use number.
    "upstream": VariableSpec(
        id="upstream",
        label="Upstream area",
        output_unit="km²",
        value_range=(0, 10000000),
        grib2_discipline=1,
        grib2_category=192,
        grib2_number=2,
        grib2_level_type=1,
        producer_id="xue",
        fill_values=(EFAS_SERIES_FILL,),
    ),
    # The GEFS-Aerosols fields (NOAA's GEFS ``chem`` member, the
    # GOCART aerosol model coupled to the GFS), the first aerosol products
    # this pipeline reads: GRIB2 product definition template 4.48, whose
    # identity is the parameter block plus an ``AerosolIdentity``. Six
    # optical thicknesses at 550 nm (WMO 0/20/102, "aerosol optical
    # thickness", on the entire atmosphere, dimensionless), the total and
    # five species, each told apart by the aerosol type alone: the file
    # carries every species over the same size interval (particles
    # smaller than 20 µm) and the same band (545–565 nm, the visible
    # window an AOD is quoted at). Then three surface concentrations
    # under NCEP's local PMTF / PMTC numbers (0/13/193 fine, 0/13/192
    # coarse), which GDAL reports in µg/m³ already, so no conversion
    # applies: PM2.5 (particles under 2.5 µm) and PM10 (under 10 µm), and
    # the PM10 of dust alone, since a dust storm's surface concentration
    # is what a dust forecast is read for. A PM record's wavelength
    # interval is missing (type 255) and carries no limits. The ``.idx``
    # phrase names the element and surface, and the qualifier the species
    # and interval, since a dozen AOTK lines share the surface.
    "aod": VariableSpec(
        id="aod",
        conversion=rules.DIMENSIONLESS,
        label="Aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Total aerosol:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62000),
        gdal_unit="Numeric",
    ),
    "aoddust": VariableSpec(
        id="aoddust",
        conversion=rules.DIMENSIONLESS,
        label="Dust aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Dust dry:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62001),
        gdal_unit="Numeric",
    ),
    "aodsalt": VariableSpec(
        id="aodsalt",
        conversion=rules.DIMENSIONLESS,
        label="Sea salt aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Sea salt dry:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62008),
        gdal_unit="Numeric",
    ),
    "aodsulf": VariableSpec(
        id="aodsulf",
        conversion=rules.DIMENSIONLESS,
        label="Sulphate aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Sulphate dry:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62006),
        gdal_unit="Numeric",
    ),
    "aodorg": VariableSpec(
        id="aodorg",
        conversion=rules.DIMENSIONLESS,
        label="Organic carbon aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Particulate organic matter dry:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62010),
        gdal_unit="Numeric",
    ),
    "aodbc": VariableSpec(
        id="aodbc",
        conversion=rules.DIMENSIONLESS,
        label="Black carbon aerosol optical depth at 550 nm",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere:",
        index_qualifier=":aerosol=Black carbon dry:aerosol_size <2e-05:aerosol_wavelength >=5.45e-07,<=5.65e-07",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=10,
        grib2_aerosol=_aod_550nm_identity(62009),
        gdal_unit="Numeric",
    ),
    "pm25": VariableSpec(
        id="pm25",
        conversion=rules.PARTICULATE,
        label="PM2.5 surface concentration",
        output_unit="µg/m³",
        value_range=(0, 1000),
        grib_element="PMTF",
        index_field=":PMTF:surface:",
        index_qualifier=":aerosol=Total aerosol:aerosol_size <2.5e-06:",
        grib2_category=13,
        grib2_number=193,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_aerosol=AerosolIdentity(62000, size_type=0, size_first=(7, 25), size_second=(0, 0)),
        gdal_unit="10^-6g/m^3",
    ),
    "pm10": VariableSpec(
        id="pm10",
        conversion=rules.PARTICULATE,
        label="PM10 surface concentration",
        output_unit="µg/m³",
        value_range=(0, 2000),
        grib_element="PMTC",
        index_field=":PMTC:surface:",
        index_qualifier=":aerosol=Total aerosol:aerosol_size <1e-05:",
        grib2_category=13,
        grib2_number=192,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_aerosol=AerosolIdentity(62000, size_type=0, size_first=(6, 10), size_second=(0, 0)),
        gdal_unit="10^-6g/m^3",
    ),
    "pm10dust": VariableSpec(
        id="pm10dust",
        conversion=rules.PARTICULATE,
        label="Dust PM10 surface concentration",
        output_unit="µg/m³",
        value_range=(0, 2000),
        grib_element="PMTC",
        index_field=":PMTC:surface:",
        index_qualifier=":aerosol=Dust dry:aerosol_size <1e-05:",
        grib2_category=13,
        grib2_number=192,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_aerosol=AerosolIdentity(62001, size_type=0, size_first=(6, 10), size_second=(0, 0)),
        gdal_unit="10^-6g/m^3",
    ),
    # CMA-CW/DUST's surface dust concentration: the mass of mineral dust of
    # every size the model carries in the air at the ground, not
    # GEFS-Aerosols' ``pm10dust`` (the part under 10 µm), so it reads higher
    # than that field in the same plume and is a quantity of its own. It
    # arrives only as a series (xuebuild/cmadust.py), so no GRIB band is
    # matched; the identity is WMO's own for what it is — the mass density
    # (0/20/0) on the ground surface, an aerosol product of the dust type
    # with no size or wavelength interval — written beside the parameter
    # as the ``aerosol`` block like every other aerosol field. A dust storm
    # core passes 30,000 µg/m³, so the scale runs to 50,000.
    "dustsfc": VariableSpec(
        id="dustsfc",
        conversion=rules.PARTICULATE,
        label="Surface dust concentration",
        output_unit="µg/m³",
        value_range=(0, 50000),
        grib2_category=20,
        grib2_number=0,
        grib2_level_type=1,
        grib2_level_value=0.0,
        grib2_aerosol=AerosolIdentity(62001),
        gdal_rules=(),
    ),
    # RRFS-SD, the smoke and dust RRFS carries inline: mass densities 8 m above
    # the ground, in kg/m³ under the WMO 0/20/0 of template 4.48, published in
    # µg/m³. The aerosol type is what tells them apart: smoke is written as
    # particulate organic matter under 2.5 µm, dust as two size cuts. RRFS has
    # no dust record of both cuts at this height, so each is a field.
    "smokesfc": VariableSpec(
        id="smokesfc",
        conversion=rules.MASS_DENSITY_TO_MICROGRAMS,
        label="Near-surface smoke concentration",
        output_unit="µg/m³",
        value_range=(0, 2000),
        grib_element="MASSDEN",
        index_field=":MASSDEN:8 m above ground:",
        index_qualifier=":aerosol=Particulate organic matter dry:aerosol_size <2.5e-06:",
        grib2_category=20,
        grib2_number=0,
        grib2_level_type=103,
        grib2_level_value=8.0,
        grib2_aerosol=AerosolIdentity(62010, size_type=0, size_first=(7, 25), size_second=(0, 0)),
        gdal_unit="kg/(m^3)",
    ),
    "dustfine": VariableSpec(
        id="dustfine",
        conversion=rules.MASS_DENSITY_TO_MICROGRAMS,
        label="Near-surface fine dust concentration",
        output_unit="µg/m³",
        value_range=(0, 1000),
        grib_element="MASSDEN",
        index_field=":MASSDEN:8 m above ground:",
        index_qualifier=":aerosol=Dust dry:aerosol_size <2.5e-06:",
        grib2_category=20,
        grib2_number=0,
        grib2_level_type=103,
        grib2_level_value=8.0,
        grib2_aerosol=AerosolIdentity(62001, size_type=0, size_first=(7, 25), size_second=(0, 0)),
        gdal_unit="kg/(m^3)",
    ),
    "dustcoarse": VariableSpec(
        id="dustcoarse",
        conversion=rules.MASS_DENSITY_TO_MICROGRAMS,
        label="Near-surface coarse dust concentration",
        output_unit="µg/m³",
        value_range=(0, 2000),
        grib_element="MASSDEN",
        index_field=":MASSDEN:8 m above ground:",
        index_qualifier=":aerosol=Dust dry:aerosol_size >=2.5e-06,<1e-05:",
        grib2_category=20,
        grib2_number=0,
        grib2_level_type=103,
        grib2_level_value=8.0,
        grib2_aerosol=AerosolIdentity(62001, size_type=2, size_first=(7, 25), size_second=(7, 100)),
        gdal_unit="kg/(m^3)",
    ),
    # RRFS's column optical thickness: template 4.0, so no species and no
    # wavelength said, which is why it is not GEFS-Aerosols' ``aod``.
    "aotk": VariableSpec(
        id="aotk",
        conversion=rules.DIMENSIONLESS,
        gdal_rules=(rules.entire_atmosphere("AOTK"),),
        label="Aerosol optical thickness",
        output_unit="1",
        value_range=(0, 5),
        grib_element="AOTK",
        index_field=":AOTK:entire atmosphere",
        grib2_category=20,
        grib2_number=102,
        grib2_level_type=200,
        gdal_unit="Numeric",
    ),
    # The NOAA SWPC OVATION model's aurora probability: the chance, in
    # percent, that aurora is visible overhead, on a regular 1° global grid
    # (360 × 181 cells, 0–359°E, 90°S–90°N). A space weather product rather
    # than a tropospheric one: it has no GRIB identity to match — the fetch
    # stage reads it from the model's JSON grid and writes the NetCDF series
    # the observation ingest already reads (xuebuild/aurora.py) — so it
    # takes a local-use number under GRIB2's space-products discipline (3)
    # that means nothing without the source's own documentation. The value
    # is a probability, not an intensity: 0 is no chance, 100 is certain.
    "aurora": VariableSpec(
        id="aurora",
        label="Aurora probability",
        output_unit="%",
        value_range=(0, 100),
        grib2_discipline=3,
        grib2_category=192,
        grib2_number=5,
        grib2_level_type=8,
    ),
}

# The ocean set: the three pgrb2 fields and the three GFS-Wave fields above,
# then the two derived wave vector components.
OCEAN_VARIABLE_IDS: tuple[str, ...] = ("tmpsfc", "icec", "icetk", "htsgw", "perpw", "dirpw")
WAVE_VECTOR_COMPONENT_IDS: tuple[str, str] = ("uwave", "vwave")
# The wind sea and the first swell partition, GFS-Wave only, with their two
# derived vectors' components.
WAVE_PARTITION_IDS: tuple[str, ...] = ("wvhgt", "wvper", "wvdir", "swhgt", "swper", "swdir")
WIND_WAVE_VECTOR_COMPONENT_IDS: tuple[str, str] = ("uwindwave", "vwindwave")
SWELL_VECTOR_COMPONENT_IDS: tuple[str, str] = ("uswell", "vswell")
# The water-surface directions the converter reduces modulo 360 before
# quantization, so a record's 360 is the codebook's 0.
WAVE_DIRECTION_IDS: tuple[str, ...] = ("dirpw", "wvdir", "swdir")
# The satellite channels, the composite guns and the confidences. The
# channels are what a platform's imager measures (a
# ``band`` block each when published): six infrared windows, which every
# source fetches first (the first is the one a listing walks), then the
# four visible and near-infrared bands the true colour composite reads;
# the guns are what the Dust RGB producer derives from four of the windows,
# the three variables of the ``dustrgb`` bundle in bundle order.
SATELLITE_INFRARED_IDS: tuple[str, ...] = ("ir039", "wv062", "ir086", "ir104", "ir112", "ir123")
SATELLITE_REFLECTANCE_IDS: tuple[str, ...] = ("vis047", "vis051", "vis064", "nir086")
SATELLITE_CHANNEL_IDS: tuple[str, ...] = SATELLITE_INFRARED_IDS + SATELLITE_REFLECTANCE_IDS
DUST_RGB_BUNDLE_ID = "dustrgb"
DUST_RGB_COMPONENT_IDS: tuple[str, str, str] = ("dustr", "dustg", "dustb")
# The DEBRA confidence is a composite bundle of one variable: produced in
# the fetch stage like the guns, read off the series as a variable of its
# own, never derived by a converter.
#: The EFAS river fields in bundle order: the discharge, its return-period
#: class and the upstream area.
RIVER_VARIABLE_IDS: tuple[str, ...] = ("dis06", "disrp", "upstream")
DUST_CF_BUNDLE_ID = "dustcf"
DUST_CF_COMPONENT_IDS: tuple[str] = ("dustcf",)
# The ZHOUYE confidence is the same shape: one produced variable, its own
# bundle, composed in the same pass as the DEBRA one.
ZHOUYE_BUNDLE_ID = "zhouye"
ZHOUYE_COMPONENT_IDS: tuple[str] = ("zhouye",)
# The true colour composite: three guns produced in the fetch stage from
# the reflectance channels by day and two infrared windows by night, by
# this pipeline's own recipe, in bundle order.
TRUE_COLOR_BUNDLE_ID = "truecolor"
TRUE_COLOR_COMPONENT_IDS: tuple[str, str, str] = ("truer", "trueg", "trueb")
SATELLITE_VARIABLE_IDS: tuple[str, ...] = (
    SATELLITE_CHANNEL_IDS
    + DUST_RGB_COMPONENT_IDS
    + DUST_CF_COMPONENT_IDS
    + ZHOUYE_COMPONENT_IDS
    + TRUE_COLOR_COMPONENT_IDS
)
# The aerosol set, in the order GEFS-Aerosols publishes it: the six optical
# thicknesses, then the three surface concentrations, each with its
# ``aerosol`` block beside its parameter.
AEROSOL_VARIABLE_IDS: tuple[str, ...] = (
    "aod",
    "aoddust",
    "aodsalt",
    "aodsulf",
    "aodorg",
    "aodbc",
    "pm25",
    "pm10",
    "pm10dust",
)
# RRFS-SD's smoke and dust, which GEFS-Aerosols does not publish.
SMOKE_DUST_VARIABLE_IDS: tuple[str, ...] = ("smokesfc", "dustfine", "dustcoarse", "aotk")
# The ids the Celsius rule applies to at the surface (and in the soil below
# it): GDAL normalizes every GRIB temperature to Celsius, and the converter
# accepts K and F as well.
SURFACE_TEMPERATURE_IDS: tuple[str, ...] = (
    "tmp2m",
    "dpt2m",
    "aptmp2m",
    "tmpsfc",
    "tsoil1",
    "tsoil2",
    "tsoil3",
    "tsoil4",
)


# The isobaric families: geopotential height, temperature, relative humidity,
# specific humidity, the wind components and the water vapour flux components,
# each on twenty-one isobaric surfaces from 1000 to 100 hPa. Within a family every
# level is the same GRIB2 parameter on the same surface type (100, isobaric),
# differing only in the surface's pressure — so the entries are generated from
# one table of levels rather than written out per level. The level appears
# three ways and all three must agree: hPa in the id and the ``.idx`` phrase
# GFS uses, Pa in the GRIB2 fixed surface. Registration is not publication:
# which levels a source actually ships is ``SourceSpec.bundle_scalar_ids`` and
# ``SourceSpec.bundle_vector_ids``.
ISOBARIC_LEVELS_HPA: tuple[int, ...] = (
    1000,
    975,
    950,
    925,
    900,
    850,
    800,
    750,
    700,
    650,
    600,
    550,
    500,
    450,
    400,
    350,
    300,
    250,
    200,
    150,
    100,
)
# The stratospheric surfaces above them, registered for the height, the
# temperature and the wind alone, the fields JMA's GSM exchanges there.
# GDAL spells 10 hPa ``1000-ISBL``, 1000 hPa's short name in hectopascals:
# the isobaric matcher reads the surface off the assembled template, which
# tells the two apart (``gdal._is_isobaric``).
STRATOSPHERE_LEVELS_HPA: tuple[int, ...] = (70, 50, 30, 20, 10)
HEIGHT_LEVELS_HPA = ISOBARIC_LEVELS_HPA + STRATOSPHERE_LEVELS_HPA

# The id prefixes of the isobaric families.
ISOBARIC_FAMILIES: tuple[str, ...] = (
    "hgt",
    "tmp",
    "rh",
    "spfh",
    "ugrd",
    "vgrd",
    "uqflx",
    "vqflx",
    "vvel",
    "thetae",
    "cat",
    "relv",
)

# The surfaces a family is registered on where that is not all of them. The
# clear-air turbulence index reads the wind on the surfaces above and below
# its own, and is registered on the jet levels only: 300, 250 and 200 hPa,
# where an aircraft at cruise meets it.
CAT_LEVELS_HPA: tuple[int, ...] = (300, 250, 200)
# The relative vorticity is registered on the surfaces JMA's GSM exchanges
# it on: the boundary layer's 925 hPa, 700, the 500 hPa trough chart's
# own surface and the jet's 250.
RELV_LEVELS_HPA: tuple[int, ...] = (925, 700, 500, 250)
_FAMILY_LEVELS_HPA: dict[str, tuple[int, ...]] = {
    "cat": CAT_LEVELS_HPA,
    "relv": RELV_LEVELS_HPA,
    **{family: HEIGHT_LEVELS_HPA for family in ("hgt", "tmp", "ugrd", "vgrd")},
}


def isobaric_family_levels(family: str) -> tuple[int, ...]:
    """The surfaces one isobaric family is registered on, in descending
    pressure (from the ground up): :data:`ISOBARIC_LEVELS_HPA`, followed by
    :data:`STRATOSPHERE_LEVELS_HPA` for the families that reach them."""
    return _FAMILY_LEVELS_HPA.get(family, ISOBARIC_LEVELS_HPA)


def isobaric_variable_id(family: str, level_hpa: int) -> str:
    return f"{family}{level_hpa}"


def height_variable_id(level_hpa: int) -> str:
    return isobaric_variable_id("hgt", level_hpa)


def isobaric_variable(variable_id: str) -> tuple[str, int] | None:
    """``(family, level_hpa)`` of an isobaric variable, or None for anything
    else — including a level that is not registered (``hgt525``)."""
    for family in ISOBARIC_FAMILIES:
        if variable_id.startswith(family) and variable_id[len(family) :].isdigit():
            level = int(variable_id[len(family) :])
            if level in isobaric_family_levels(family):
                return family, level
    return None


# The value range is the level's codebook coverage (xuebuild/quantize.py),
# which is what an observation fill would clamp to.
_HEIGHT_VALUE_RANGES: dict[int, tuple[float, float]] = {
    1000: (-905, 1635),
    975: (-1115, 1425),
    950: (-915, 1625),
    925: (-249, 1275),
    900: (-505, 2035),
    850: (423, 1947),
    800: (903, 2427),
    750: (1395, 2919),
    700: (1911, 3435),
    650: (2364, 4396),
    600: (2812, 4844),
    550: (3516, 5548),
    500: (4252, 6284),
    450: (4805, 7345),
    400: (5505, 8045),
    350: (6405, 8945),
    300: (7505, 10045),
    250: (8598, 11646),
    200: (10086, 13134),
    150: (11377.5, 15187.5),
    100: (13732.5, 17542.5),
    70: (16494, 19542),
    50: (18534, 21582),
    30: (21232.5, 25042.5),
    20: (23250, 28330),
    10: (27012.5, 33362.5),
}
# Temperature coverage per level: the low end holds the Antarctic winter at
# every level, the high end the extrapolated below-ground temperatures the
# lowest surfaces take under the Tibetan plateau and the Sahara.
_TEMPERATURE_VALUE_RANGES: dict[int, tuple[int, int]] = {
    1000: (-60, 60),
    975: (-62, 57),
    950: (-63, 56),
    925: (-65, 50),
    900: (-67, 52),
    850: (-70, 45),
    800: (-72, 45),
    750: (-74, 40),
    700: (-75, 35),
    650: (-78, 34),
    600: (-80, 30),
    550: (-82, 24),
    500: (-85, 15),
    450: (-88, 10),
    400: (-90, 5),
    350: (-92, 2),
    300: (-95, 0),
    250: (-100, -5),
    200: (-100, -10),
    150: (-105, -25),
    100: (-110, -25),
    70: (-110, -20),
    50: (-105, -10),
    30: (-100, 0),
    20: (-100, 5),
    10: (-100, 10),
}
# Specific humidity coverage per level, in g/kg: the saturated tropical
# boundary layer at the bottom, a fraction of a gram at the top.
_SPECIFIC_HUMIDITY_VALUE_RANGES: dict[int, tuple[float, float]] = {
    1000: (0.0, 50.8),
    975: (0.0, 50.8),
    950: (0.0, 50.8),
    925: (0.0, 50.8),
    900: (0.0, 38.1),
    850: (0.0, 25.4),
    800: (0.0, 25.4),
    750: (0.0, 25.4),
    700: (0.0, 25.4),
    650: (0.0, 20.32),
    600: (0.0, 15.24),
    550: (0.0, 12.7),
    500: (0.0, 5.08),
    450: (0.0, 8.89),
    400: (0.0, 6.35),
    350: (0.0, 5.08),
    300: (0.0, 2.54),
    250: (0.0, 1.27),
    200: (0.0, 1.27),
    150: (0.0, 1.27),
    100: (0.0, 1.27),
}
# Equivalent potential temperature coverage per level, in K: each range is
# the level's codebook (127 K at a 0.5 K step), placed so that the warm-moist
# tropical end fits — 850 hPa runs to 357 K, which holds the 99.9th
# percentile of a real analysis — and the Antarctic winter clamps at the
# bottom, as the temperature does. Up to 700 hPa no 127 K window holds a
# year of analyses (Antarctic winter near 220 K, the moist tropics past
# 400 K), so the lowest surfaces follow 850 hPa; from 650 hPa up the window
# holds the 99.9th percentile of each GFS analysis measured, 21 or 22 a
# level spread over 2021-2026, and at 150 and 100 hPa, where the air is dry and θe is the
# potential temperature, their whole range (313-409 K and 352-459 K).
_THETA_E_VALUE_RANGES: dict[int, tuple[int, int]] = {
    1000: (235, 362),
    975: (234, 361),
    950: (233, 360),
    925: (232, 359),
    900: (231, 358),
    850: (230, 357),
    800: (232, 359),
    750: (234, 361),
    700: (235, 362),
    650: (246, 373),
    600: (242, 369),
    550: (246, 373),
    500: (250, 377),
    450: (258, 385),
    400: (265, 392),
    350: (268, 395),
    300: (285, 412),
    250: (295, 422),
    200: (305, 432),
    150: (305, 432),
    100: (340, 467),
}


def _isobaric_spec(family: str, level_hpa: int) -> VariableSpec:
    common = dict(
        id=isobaric_variable_id(family, level_hpa),
        grib2_level_type=100,
        grib2_level_value=float(level_hpa) * 100.0,
    )
    if family == "hgt":
        return VariableSpec(
            label=f"{level_hpa} hPa geopotential height",
            output_unit="m",
            value_range=_HEIGHT_VALUE_RANGES[level_hpa],
            grib_element="HGT",
            index_field=f":HGT:{level_hpa} mb:",
            ecmwf_param="gh",
            grib2_category=3,
            grib2_number=5,
            gdal_unit="gpm",
            # A source spelling it "m" means the same number to within the
            # difference between geopotential and geometric height, far
            # below the codebook step at these levels.
            conversion=rules.GEOPOTENTIAL_METRES,
            # Contour-drawn: bundles only, like the sea level pressure.
            companions=(),
            **common,
        )
    if family == "tmp":
        # GDAL normalizes every GRIB temperature to Celsius, isobaric TMP
        # included; the converter accepts K as well.
        return VariableSpec(
            label=f"{level_hpa} hPa temperature",
            output_unit="°C",
            value_range=_TEMPERATURE_VALUE_RANGES[level_hpa],
            grib_element="TMP",
            index_field=f":TMP:{level_hpa} mb:",
            ecmwf_param="t",
            grib2_category=0,
            grib2_number=0,
            gdal_unit="C",
            conversion=rules.CELSIUS,
            **common,
        )
    if family == "rh":
        return VariableSpec(
            label=f"{level_hpa} hPa relative humidity",
            output_unit="%",
            value_range=(0, 100),
            grib_element="RH",
            index_field=f":RH:{level_hpa} mb:",
            ecmwf_param="r",
            grib2_category=1,
            grib2_number=1,
            gdal_unit="%",
            conversion=rules.PERCENT,
            **common,
        )
    if family == "spfh":
        # GRIB2 carries kg/kg; the codebook quantizes g/kg.
        low, high = _SPECIFIC_HUMIDITY_VALUE_RANGES[level_hpa]
        return VariableSpec(
            label=f"{level_hpa} hPa specific humidity",
            output_unit="g/kg",
            value_range=(int(low), int(high)),
            grib_element="SPFH",
            index_field=f":SPFH:{level_hpa} mb:",
            ecmwf_param="q",
            grib2_category=1,
            grib2_number=0,
            gdal_unit="kg/kg",
            conversion=rules.MASS_RATIO_TO_G_PER_KG,
            **common,
        )
    if family in ("ugrd", "vgrd"):
        element = "UGRD" if family == "ugrd" else "VGRD"
        return VariableSpec(
            label=f"{level_hpa} hPa {'U' if family == 'ugrd' else 'V'} wind component",
            output_unit="m/s",
            value_range=(-127, 127),
            grib_element=element,
            index_field=f":{element}:{level_hpa} mb:",
            ecmwf_param="u" if family == "ugrd" else "v",
            grib2_category=2,
            grib2_number=2 if family == "ugrd" else 3,
            gdal_unit="m/s",
            conversion=rules.SPEED,
            **common,
        )
    if family == "vvel":
        # Vertical velocity in pressure coordinates, ω = dp/dt: negative is
        # ascent. pgrb2 carries it on every registered level; ECMWF open
        # data as ``w``.
        return VariableSpec(
            label=f"{level_hpa} hPa vertical velocity",
            output_unit="Pa/s",
            value_range=(-6, 6),
            grib_element="VVEL",
            index_field=f":VVEL:{level_hpa} mb:",
            ecmwf_param="w",
            grib2_category=2,
            grib2_number=8,
            gdal_unit="Pa/s",
            conversion=rules.VERTICAL_VELOCITY,
            **common,
        )
    if family == "thetae":
        # Equivalent potential temperature, Bolton (1980) eq. 43, derived by
        # the converter from the temperature and the specific humidity on
        # the same surface (derive.derive_theta_e), never fetched, so
        # the record-matching fields stay empty. GRIB2's own number for the
        # quantity is 0/0/3 (EPOT).
        return VariableSpec(
            label=f"{level_hpa} hPa equivalent potential temperature",
            output_unit="K",
            value_range=_THETA_E_VALUE_RANGES[level_hpa],
            grib2_category=0,
            grib2_number=3,
            **common,
        )
    if family == "relv":
        # The relative vorticity, ζ = ∂v/∂x − ∂u/∂y, 0/2/12, which GDAL
        # names RELV in s⁻¹; published in 10⁻⁵ s⁻¹, the unit a vorticity
        # chart is read in (positive is cyclonic in the northern hemisphere).
        return VariableSpec(
            label=f"{level_hpa} hPa relative vorticity",
            output_unit="10⁻⁵ s⁻¹",
            value_range=(-127, 127),
            grib_element="RELV",
            index_field=f":RELV:{level_hpa} mb:",
            ecmwf_param="vo",
            grib2_category=2,
            grib2_number=12,
            gdal_unit="1/s",
            conversion=rules.PER_SECOND_TO_1E_5,
            **common,
        )
    if family == "cat":
        # Clear-air turbulence as an eddy dissipation rate: the Ellrod TI1
        # index (vertical shear times deformation) projected onto the
        # climatological EDR distribution, derived by the converter from the
        # wind and the height on its surface and the ones around it
        # (derive.derive_cat), never fetched. GRIB2's 0/19/29 is the
        # clear-air turbulence EDR, which is what this is; 0/19/30 (EDPARM)
        # is the all-sources eddy dissipation parameter, which this is not.
        return VariableSpec(
            label=f"{level_hpa} hPa clear-air turbulence (EDR)",
            output_unit="m^(2/3)/s",
            value_range=(0.0, 0.635),
            grib2_category=19,
            grib2_number=29,
            # Cell-scale structure that does not persist three hours: on a
            # real GFS and ECMWF run, chaining makes its chunks half as
            # large again as RAW.
            predictor="raw",
            **common,
        )
    # Water vapour flux, q·V/g in g·cm⁻¹·hPa⁻¹·s⁻¹ — the unit a Chinese
    # synoptic chart contours it in. Derived by the converter from the
    # specific humidity and the wind on the same surface, never fetched, so
    # the record-matching fields stay empty. GRIB2 has no standard parameter
    # for a per-level horizontal vapour flux; 250 / 251 are local-use numbers
    # of our own in the moisture category, clear of every NCEP and ECMWF
    # local number this pipeline meets.
    assert family in ("uqflx", "vqflx")
    return VariableSpec(
        label=f"{level_hpa} hPa {'U' if family == 'uqflx' else 'V'} water vapour flux component",
        output_unit="g/(cm·hPa·s)",
        value_range=(-64, 64),
        grib2_category=1,
        grib2_number=250 if family == "uqflx" else 251,
        **common,
    )


for _family in ISOBARIC_FAMILIES:
    for _level in isobaric_family_levels(_family):
        VARIABLES[isobaric_variable_id(_family, _level)] = _isobaric_spec(_family, _level)
del _family, _level


# The MRMS reflectivity volume: the radar mosaic's 33 constant-altitude
# planes (CAPPIs), 500 m to 19 km above mean sea level, densest near the
# ground. Every level is the same MRMS-local parameter (209/9/0,
# ``MergedReflectivityQC``) on the "specific altitude above mean sea level"
# surface (102) at the level's height in metres, so the family is generated
# from one table like the isobaric ones. MRMS publishes each level as a
# product of its own, ``MergedReflectivityQC_<km>`` with the height in
# kilometres to two decimals. Unlike the composite, which this pipeline
# publishes under the WMO identity a forecast reflectivity shares, there is
# no WMO parameter for a reflectivity on an altitude surface, so the
# MRMS-local identity is the primary one and is what a bundle declares.
# The order is the bundle's variable order (``refl3d``).
REFLECTIVITY_LEVELS_M: tuple[int, ...] = (
    500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750,
    3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500, 7000, 7500,
    8000, 8500, 9000, 10000, 11000, 12000, 13000, 14000, 15000,
    16000, 17000, 18000, 19000,
)  # fmt: skip


def reflectivity_variable_id(level_m: int) -> str:
    return f"refl{level_m}"


def reflectivity_level(variable_id: str) -> int | None:
    """The altitude in metres of a ``refl<metres>`` variable, or None for
    anything else — including a height that is not one of the volume's."""
    if variable_id.startswith("refl") and variable_id[len("refl") :].isdigit():
        level = int(variable_id[len("refl") :])
        if level in REFLECTIVITY_LEVELS_M:
            return level
    return None


REFLECTIVITY_VARIABLE_IDS: tuple[str, ...] = tuple(reflectivity_variable_id(level) for level in REFLECTIVITY_LEVELS_M)


def _reflectivity_spec(level_m: int) -> VariableSpec:
    # The same sentinels as the composite: -999 outside radar coverage
    # (which is most of a low level away from a radar, the beam being above
    # it), -99 inside coverage with no echo; both become the codebook bottom
    # and the sub-zero returns left are clamped there by the codebook.
    return VariableSpec(
        id=reflectivity_variable_id(level_m),
        label=f"Radar reflectivity at {level_m / 1000:g} km MSL",
        output_unit="dBZ",
        value_range=(0, 80),
        grib_element="MergedReflectivityQC",
        mrms_product=f"MergedReflectivityQC_{level_m / 1000:05.2f}",
        grib2_discipline=209,
        grib2_category=9,
        grib2_number=0,
        grib2_level_type=102,
        grib2_level_value=float(level_m),
        gdal_unit="dBZ",
        fill_values=(-999.0, -99.0),
        conversion=rules.REFLECTIVITY,
        predictor="raw",
    )


for _level in REFLECTIVITY_LEVELS_M:
    VARIABLES[reflectivity_variable_id(_level)] = _reflectivity_spec(_level)
del _level


# The cloud water volume: a model's liquid cloud water mixing ratio on 24
# constant-altitude planes, 250 m to 12 km above mean sea level — every
# 250 m to 3 km, every 500 m to 6 km, every kilometre to 12 km, densest
# where valley fog and boundary-layer cloud live. Each level is the WMO
# cloud mixing ratio (0/1/22, CLWMR) on the "specific altitude above mean
# sea level" surface (102) at the level's height in metres, the surface the
# reflectivity volume uses. The series a model writes for it are already in
# g/kg, so there is no unit rule; a level under the model terrain is NaN in
# the series, which the converter fills with the bottom of the codebook
# (no cloud). The order is the bundle's variable order (``cloud3d``).
CLOUD_WATER_LEVELS_M: tuple[int, ...] = (
    250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000,
    3500, 4000, 4500, 5000, 5500, 6000,
    7000, 8000, 9000, 10000, 11000, 12000,
)  # fmt: skip


def cloud_water_variable_id(level_m: int) -> str:
    return f"clw{level_m}"


def cloud_water_level(variable_id: str) -> int | None:
    """The altitude in metres of a ``clw<metres>`` variable, or None for
    anything else — including a height that is not one of the volume's."""
    if variable_id.startswith("clw") and variable_id[len("clw") :].isdigit():
        level = int(variable_id[len("clw") :])
        if level in CLOUD_WATER_LEVELS_M:
            return level
    return None


CLOUD_WATER_VARIABLE_IDS: tuple[str, ...] = tuple(cloud_water_variable_id(level) for level in CLOUD_WATER_LEVELS_M)


def _cloud_water_spec(level_m: int) -> VariableSpec:
    return VariableSpec(
        id=cloud_water_variable_id(level_m),
        label=f"Cloud water at {level_m / 1000:g} km MSL",
        output_unit="g/kg",
        value_range=(0, 3),
        grib2_discipline=0,
        grib2_category=1,
        grib2_number=22,
        grib2_level_type=102,
        grib2_level_value=float(level_m),
        gdal_unit="g/kg",
    )


for _level in CLOUD_WATER_LEVELS_M:
    VARIABLES[cloud_water_variable_id(_level)] = _cloud_water_spec(_level)
del _level


# The soil layers: the land surface model's temperature and volumetric water
# content in four layers counted from the surface. A layer is identified by
# its index, not its depth, because the centres cut the soil differently:
# GFS's Noah model at 0–10, 10–40, 40–100 and 100–200 cm, the IFS's HTESSEL
# at 0–7, 7–28, 28–100 and 100–289 cm (AIFS publishes the IFS's top two).
# The registered identity is the GFS record: each layer on the "depth below
# land surface" surface (106) from its upper bound, in metres — 0, 0.1, 0.4
# and 1 — with the temperature as 2/0/2 (TSOIL) and the water as the
# NCEP-local 2/0/192 (SOILW, the total volumetric content, liquid and
# frozen; SOILL, its liquid part, is not read). ECMWF writes the two as the
# WMO 2/3/18 (``sot``) and 2/0/25 (``vsw``) on its "soil level" surface
# (151), level n carrying the value n − 1, which the alternates accept and
# the ECMWF fetch turns back into the ``levelist`` n of its ``.index``
# (``idx.ecmwf_level_selector``).
#
# Neither field exists over open water. GFS writes both with a bitmap there
# — the water content over sea ice too, where the temperature is the ice's,
# and 1 over the ice sheets — as AIFS does its water content over the sea;
# GDAL hands the masked points back as 9999, and they become the
# bottom of each codebook, one step below the least real value
# (xuebuild/quantize.py) — so code 0 is "no soil" and stays apart from every
# value. The IFS writes no bitmap: its soil temperature over the sea is a
# value (the model's), and its water content there is 0.
SOIL_LAYERS: tuple[int, ...] = (1, 2, 3, 4)
_GFS_SOIL_LAYER_TOPS_M: tuple[float, ...] = (0.0, 0.1, 0.4, 1.0)
_GFS_SOIL_LAYER_PHRASES: tuple[str, ...] = ("0-0.1", "0.1-0.4", "0.4-1", "1-2")
SOIL_TEMPERATURE_IDS: tuple[str, ...] = tuple(f"tsoil{layer}" for layer in SOIL_LAYERS)
SOIL_MOISTURE_IDS: tuple[str, ...] = tuple(f"soilw{layer}" for layer in SOIL_LAYERS)
SOIL_VARIABLE_IDS: tuple[str, ...] = SOIL_TEMPERATURE_IDS + SOIL_MOISTURE_IDS
ECMWF_SOIL_LEVEL_TYPE = 151


def soil_layer(variable_id: str) -> int | None:
    """The layer index (1 at the surface) of a ``tsoil<n>`` / ``soilw<n>``
    variable, or None for anything else."""
    if variable_id in SOIL_VARIABLE_IDS:
        return int(variable_id[-1])
    return None


def _soil_spec(variable_id: str) -> VariableSpec:
    layer = soil_layer(variable_id)
    assert layer is not None
    common = dict(
        id=variable_id,
        grib2_discipline=2,
        grib2_level_type=106,
        grib2_level_value=_GFS_SOIL_LAYER_TOPS_M[layer - 1],
        fill_values=(9999.0,),
    )
    phrase = _GFS_SOIL_LAYER_PHRASES[layer - 1]
    if variable_id.startswith("tsoil"):
        common.update(
            label=f"Soil temperature, layer {layer}",
            output_unit="°C",
            value_range=(-61, 66),
            grib_element="TSOIL",
            index_field=f":TSOIL:{phrase} m below ground:",
            ecmwf_param="sot",
            grib2_category=0,
            grib2_number=2,
            grib2_alternates=(RecordAlternate(2, 3, 18, ECMWF_SOIL_LEVEL_TYPE, float(layer - 1)),),
            gdal_unit="C",
            conversion=rules.SOIL_TEMPERATURE,
        )
    else:
        common.update(
            label=f"Volumetric soil moisture, layer {layer}",
            output_unit="m³/m³",
            value_range=(-0.01, 1.0),
            grib_element="SOILW",
            index_field=f":SOILW:{phrase} m below ground:",
            ecmwf_param="vsw",
            grib2_category=0,
            grib2_number=192,
            grib2_alternates=(RecordAlternate(2, 0, 25, ECMWF_SOIL_LEVEL_TYPE, float(layer - 1), gdal_unit="m^3/m^3"),),
            gdal_unit="Fraction",
            conversion=rules.SOIL_MOISTURE,
        )
    return VariableSpec(**common)  # type: ignore[arg-type]


for _variable_id in SOIL_VARIABLE_IDS:
    VARIABLES[_variable_id] = _soil_spec(_variable_id)
del _variable_id

# CMA GRAPES GEPS's ensemble products (``cmageps``, xuebuild/cmageps.py):
# CMA exchanges no members, only statistics of them, each a GRIB2 record of
# an ensemble template whose identity is the parameter *and* the statistic
# (docs/bundle.md §"Ensemble"). The central statistic of each quantity — the
# median, or the mean where CMA writes no percentiles — stands in for the
# deterministic field under its own id, so the shared variable takes one
# more record rule and the source names the block it writes
# (``SourceSpec.ensembles``). The rest are variables of their own: the
# quartiles and the spread keep the quantity's parameter, unit and codebook
# (a quartile is the same quantity, drawn on the same scale), and the
# probabilities are the share of members whose 24-hour precipitation
# exceeds a threshold.

#: The quantities CMA writes percentiles of, by id, with the record's
#: parameter (category, number) and surface (type, value; None where CMA
#: leaves the value missing) — which is not always the published identity:
#: the gust is CMA's 10 m one, published on GFS's ground-surface identity.
ENSEMBLE_PERCENTILE_FIELDS: dict[str, tuple[int, int, int, float | None]] = {
    "tmp2m": (0, 0, 103, 2.0),
    "tmp850": (0, 0, 100, 85000.0),
    "gust": (2, 22, 103, 10.0),
    "tcdc": (6, 1, 1, None),
    "cape": (7, 6, 1, None),
}
#: The quantities CMA writes only the mean and the spread of.
ENSEMBLE_MEAN_FIELDS: dict[str, tuple[int, int, int, float | None]] = {
    "prmsl": (3, 1, 101, None),
    "hgt500": (3, 5, 100, 50000.0),
}
#: The quartiles each percentile field publishes, and the interval totals
#: they are read as beside the rate (``apcpq25`` → ``prateq25``).
ENSEMBLE_QUARTILES = (25, 75)
#: The 24-hour precipitation thresholds of the probabilities, in mm
#: (kg m⁻²), each written by CMA as scaled value / 10².
ENSEMBLE_PROBABILITY_THRESHOLDS_MM = (1, 5, 10, 25, 50, 100)
ENSEMBLE_PROBABILITY_HOURS = 24
UNWEIGHTED_MEAN = 0
SPREAD = 4
MEDIAN = 50
_ABOVE_LOWER_LIMIT = 3
_ACCUMULATION = 1
_PRECIPITATION_HOURS = 6


def ensemble_quartile_id(base_id: str, percentile: int) -> str:
    return f"{base_id}q{percentile}"


def ensemble_spread_id(base_id: str) -> str:
    return f"{base_id}sd"


def ensemble_probability_id(threshold_mm: int) -> str:
    return f"apcp{ENSEMBLE_PROBABILITY_HOURS}gt{threshold_mm}"


def _ordinal(value: int) -> str:
    return f"{value}{'th' if 10 <= value % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(value % 10, 'th')}"


def _ensemble_rule(fields: tuple[int, int, int, float | None], ensemble: EnsembleIdentity) -> GdalRule:
    category, number, level_type, level_value = fields
    return rules.template_ensemble(category, number, level_type, level_value, ensemble)


def _ensemble_statistic(
    base: VariableSpec, variable_id: str, label: str, ensemble: EnsembleIdentity, rule: GdalRule | None
) -> VariableSpec:
    """A statistic of ``base`` under its parameter, unit, unit rule and
    record conventions, matched by ``rule`` alone (None for one the
    converter derives). The fetch-side spellings of the deterministic
    record stay behind: the statistic is read only where CMA writes it."""
    return replace(
        base,
        id=variable_id,
        label=label,
        grib_element="",
        index_field="",
        excluded_index_phrases=(),
        index_qualifier="",
        alternate_index_fields=(),
        ecmwf_param="",
        ecmwf_alternate_params=(),
        open_meteo="",
        dwd_param="",
        mrms_product="",
        grib2_aliases=(),
        grib2_alternates=(),
        grib2_ensemble=ensemble,
        gdal_rules=(rule,) if rule is not None else (),
    )


def _register_ensemble_products() -> None:
    for base_id, fields in ENSEMBLE_PERCENTILE_FIELDS.items():
        base = VARIABLES[base_id]
        VARIABLES[base_id] = replace(
            base, gdal_rules=(*(base.gdal_rules or ()), _ensemble_rule(fields, EnsembleIdentity.percentile_of(MEDIAN)))
        )
        for percentile in ENSEMBLE_QUARTILES:
            ensemble = EnsembleIdentity.percentile_of(percentile)
            variable_id = ensemble_quartile_id(base_id, percentile)
            VARIABLES[variable_id] = _ensemble_statistic(
                base,
                variable_id,
                f"{base.label}, {_ordinal(percentile)} percentile",
                ensemble,
                _ensemble_rule(fields, ensemble),
            )
    for base_id, fields in ENSEMBLE_MEAN_FIELDS.items():
        base = VARIABLES[base_id]
        VARIABLES[base_id] = replace(
            base,
            gdal_rules=(*(base.gdal_rules or ()), _ensemble_rule(fields, EnsembleIdentity.derived(UNWEIGHTED_MEAN))),
        )
        ensemble = EnsembleIdentity.derived(SPREAD)
        variable_id = ensemble_spread_id(base_id)
        # A spread is a non-negative departure in the quantity's unit; its
        # codebook (quantize.py) starts at zero.
        VARIABLES[variable_id] = replace(
            _ensemble_statistic(
                base, variable_id, f"{base.label}, ensemble spread", ensemble, _ensemble_rule(fields, ensemble)
            ),
            value_range=_SPREAD_VALUE_RANGES[base_id],
        )
    # The precipitation's quartiles are totals over the six hours ending at
    # the step, input-only like ``apcp``: the converter divides each by the
    # interval into the rate quartile (``SourceSpec.interval_precipitation_pairs``),
    # which keeps the rate's identity and codebook.
    apcp, prate = VARIABLES["apcp"], VARIABLES["prate"]
    for percentile in ENSEMBLE_QUARTILES:
        ensemble = EnsembleIdentity.percentile_of(percentile)
        total_id = ensemble_quartile_id("apcp", percentile)
        VARIABLES[total_id] = _ensemble_statistic(
            apcp,
            total_id,
            f"{apcp.label}, {_ordinal(percentile)} percentile",
            ensemble,
            rules.template_ensemble(1, 8, 1, None, ensemble, hours=_PRECIPITATION_HOURS, statistical=_ACCUMULATION),
        )
        rate_id = ensemble_quartile_id("prate", percentile)
        VARIABLES[rate_id] = _ensemble_statistic(
            prate, rate_id, f"{prate.label}, {_ordinal(percentile)} percentile", ensemble, None
        )
    for threshold in ENSEMBLE_PROBABILITY_THRESHOLDS_MM:
        ensemble = EnsembleIdentity.probability(_ABOVE_LOWER_LIMIT, (2, threshold * 100), None)
        variable_id = ensemble_probability_id(threshold)
        VARIABLES[variable_id] = VariableSpec(
            id=variable_id,
            label=f"Probability of {ENSEMBLE_PROBABILITY_HOURS}-hour precipitation above {threshold} mm",
            output_unit="%",
            value_range=(0, 100),
            conversion=rules.PERCENT,
            # The probability moves with the rain systems it follows, as the
            # rate does: the codes stack raw.
            predictor="raw",
            # The retired video companion stays the rate's alone.
            companions=("poster",),
            grib2_category=1,
            grib2_number=8,
            grib2_level_type=1,
            grib2_level_value=0.0,
            grib2_statistical=_ACCUMULATION,
            grib2_ensemble=ensemble,
            gdal_rules=(
                rules.template_ensemble(
                    1, 8, 1, None, ensemble, hours=ENSEMBLE_PROBABILITY_HOURS, statistical=_ACCUMULATION
                ),
            ),
            gdal_unit="%",
        )


#: The spreads' value ranges: what their codebooks cover (quantize.py).
_SPREAD_VALUE_RANGES: dict[str, tuple[float, float]] = {"prmsl": (0.0, 25.0), "hgt500": (0.0, 250.0)}

_register_ensemble_products()

# ECMWF's ensemble products (the ``ep`` companion family of ``ecmwf``,
# xuebuild/fetch/ecmwf.py) write the same statistics in other spellings: the
# spread as code table 4.7 code 2 (the standard deviation with respect to
# the ensemble mean) where CMA writes 4, the mean sea-level pressure as
# pressure (0/3/0) on that surface, and a precipitation probability as one
# of the precipitation rate (0/1/52) with its threshold unscaled. Each is
# one more rule on the variable CMA's record already reads into, so the two
# centres' statistics share one id and one published identity — the
# registry's, as ECMWF's ``msl`` publishes under 0/3/1 — and a model switch
# keeps the layer.

#: ECMWF's spread records, by the quantity's id: the record's parameter
#: (category, number) and surface (type, value).
ECMWF_SPREAD_FIELDS: dict[str, tuple[int, int, int, float | None]] = {
    "prmsl": (3, 0, 101, None),
    "hgt500": (3, 5, 100, 50000.0),
    "tmp850": (0, 0, 100, 85000.0),
}
ECMWF_SPREAD = 2
#: ECMWF's spreads that no other centre writes, with their published
#: record (CMA's spelling, code 4) and value range.
_ECMWF_ONLY_SPREADS: dict[str, tuple[tuple[int, int, int, float | None], tuple[float, float]]] = {
    "tmp850": ((0, 0, 100, 85000.0), (0.0, 12.5)),
}
#: The ``param`` an ECMWF ``.index`` names each statistic by: the quantity's
#: own for a spread (the line's ``type`` says ``es``), ``tpg<mm>`` for a
#: probability.
_ECMWF_PROBABILITY_PARAM = "tpg{}"


def _register_ecmwf_ensemble_products() -> None:
    for base_id, (published, value_range) in _ECMWF_ONLY_SPREADS.items():
        base = VARIABLES[base_id]
        variable_id = ensemble_spread_id(base_id)
        ensemble = EnsembleIdentity.derived(SPREAD)
        VARIABLES[variable_id] = replace(
            _ensemble_statistic(
                base, variable_id, f"{base.label}, ensemble spread", ensemble, _ensemble_rule(published, ensemble)
            ),
            value_range=value_range,
            # A spread is a departure, not a temperature: no offset applies
            # between kelvin and degrees Celsius, and GDAL labels ECMWF's
            # code-2 spread [C] without having converted it.
            conversion=rules.as_is("k", "c"),
            gdal_unit="K",
        )
    for base_id, fields in ECMWF_SPREAD_FIELDS.items():
        variable_id = ensemble_spread_id(base_id)
        spec = VARIABLES[variable_id]
        VARIABLES[variable_id] = replace(
            spec,
            ecmwf_param=VARIABLES[base_id].ecmwf_param,
            gdal_rules=(*(spec.gdal_rules or ()), _ensemble_rule(fields, EnsembleIdentity.derived(ECMWF_SPREAD))),
        )
    for threshold in ENSEMBLE_PROBABILITY_THRESHOLDS_MM:
        variable_id = ensemble_probability_id(threshold)
        spec = VARIABLES[variable_id]
        ensemble = EnsembleIdentity.probability(_ABOVE_LOWER_LIMIT, (0, threshold), None)
        VARIABLES[variable_id] = replace(
            spec,
            ecmwf_param=_ECMWF_PROBABILITY_PARAM.format(threshold),
            gdal_rules=(
                *(spec.gdal_rules or ()),
                rules.template_ensemble(
                    1, 52, 1, None, ensemble, hours=ENSEMBLE_PROBABILITY_HOURS, statistical=_ACCUMULATION
                ),
            ),
        )


_register_ecmwf_ensemble_products()

#: Every variable an ensemble product file is read for, in registration
#: order: the quartiles, the spreads, the quartile totals and rates, the
#: probabilities.
ENSEMBLE_VARIABLE_IDS: tuple[str, ...] = tuple(
    variable_id for variable_id, spec in VARIABLES.items() if spec.grib2_ensemble is not None
)


def variable_spec(variable_id: str) -> VariableSpec:
    try:
        return VARIABLES[variable_id]
    except KeyError as exc:
        raise ValueError(f"unsupported variable: {variable_id}") from exc
