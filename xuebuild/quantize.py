"""Xue v1 quantization codebooks, vectorized with NumPy.

All rounding is round-half-up: ``round(x) = floor(x + 0.5)``. Every rounded
quantity here is non-negative, so this equals round-half-away-from-zero.
Round-half-even (Python's built-in ``round`` and the IEEE 754 default) must
not be used; it changes codes for values landing exactly on a half step.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, replace

import numpy as np

from .errors import ConversionError
from .variables import (
    AEROSOL_VARIABLE_IDS,
    CAT_LEVELS_HPA,
    CLOUD_WATER_VARIABLE_IDS,
    DUST_CF_COMPONENT_IDS,
    DUST_RGB_COMPONENT_IDS,
    ECMWF_SPREAD_FIELDS,
    ENSEMBLE_MEAN_FIELDS,
    ENSEMBLE_PERCENTILE_FIELDS,
    ENSEMBLE_PROBABILITY_THRESHOLDS_MM,
    ENSEMBLE_QUARTILES,
    ISOBARIC_LEVELS_HPA,
    OCEAN_VARIABLE_IDS,
    REFLECTIVITY_VARIABLE_IDS,
    RELV_LEVELS_HPA,
    RIVER_VARIABLE_IDS,
    SATELLITE_INFRARED_IDS,
    SATELLITE_REFLECTANCE_IDS,
    SOIL_MOISTURE_IDS,
    SOIL_TEMPERATURE_IDS,
    SOIL_VARIABLE_IDS,
    STRATOSPHERE_LEVELS_HPA,
    SWELL_VECTOR_COMPONENT_IDS,
    TRUE_COLOR_COMPONENT_IDS,
    WAVE_PARTITION_IDS,
    WAVE_VECTOR_COMPONENT_IDS,
    WIND_WAVE_VECTOR_COMPONENT_IDS,
    ZHOUYE_COMPONENT_IDS,
    ensemble_probability_id,
    ensemble_quartile_id,
    ensemble_spread_id,
    isobaric_variable_id,
)


def code_dtype(nodata_code: int) -> np.dtype:
    """The integer type a codebook's codes are held in: ``uint16`` when its
    nodata code does not fit a byte (a series codebook, ``SERIES_CODEBOOKS``),
    ``uint8`` otherwise — every map, container and column codebook."""
    return np.dtype(np.uint16 if nodata_code > 0xFF else np.uint8)


@dataclass(frozen=True)
class TemperatureCodebook:
    """Linear codebook, uint8 unless its nodata code needs sixteen bits (then
    uint16, :func:`code_dtype`). Not temperature-specific: it quantizes any
    linear field; the wind components reuse it with a symmetric m/s range."""

    minimum: float = -60.0
    maximum: float = 50.0
    step: float = 0.5
    nodata_code: int = 255
    name: str = "temperature"

    @property
    def maximum_code(self) -> int:
        return int(math.floor((self.maximum - self.minimum) / self.step + 0.5))

    @property
    def dtype(self) -> np.dtype:
        return code_dtype(self.nodata_code)

    def metadata(self) -> dict[str, object]:
        return {
            "type": "linear",
            "offset": self.minimum,
            "scale": self.step,
            "minimumCode": 0,
            "maximumCode": self.maximum_code,
            "nodataCode": self.nodata_code,
        }

    def quantize(self, values: np.ndarray) -> np.ndarray:
        if not np.isfinite(values).all():
            raise ConversionError(f"{self.name} plane contains non-finite values")
        clamped = np.clip(values.astype(np.float64), self.minimum, self.maximum)
        codes = np.floor((clamped - self.minimum) / self.step + 0.5)
        return codes.astype(self.dtype)

    def decode(self, codes: np.ndarray) -> np.ndarray:
        if (codes == self.nodata_code).any():
            raise ConversionError(f"{self.name} plane contains nodata codes")
        if (codes > self.maximum_code).any():
            raise ConversionError(f"{self.name} plane contains invalid codes")
        return self.minimum + codes.astype(np.float64) * self.step


@dataclass(frozen=True)
class PrecipitationCodebook:
    """Logarithmic (``log1p``) uint8 codebook. Not precipitation-specific
    either: it quantizes any one-sided field whose interesting range spans
    orders of magnitude — the aerosol optical depth and the particulate
    matter concentrations reuse it with their own trace, scale and maximum."""

    trace: float = 0.01
    scale: float = 0.05
    maximum: float = 128.0
    maximum_code: int = 253
    overflow_code: int = 254
    nodata_code: int = 255
    name: str = "precipitation"

    @property
    def dtype(self) -> np.dtype:
        return code_dtype(self.nodata_code)

    @property
    def _lo(self) -> float:
        return math.log1p(self.trace / self.scale)

    @property
    def _hi(self) -> float:
        return math.log1p(self.maximum / self.scale)

    @property
    def _span(self) -> int:
        return self.maximum_code - 1

    def metadata(self) -> dict[str, object]:
        return {
            "type": "log1p",
            "trace": self.trace,
            "scale": self.scale,
            "maximum": self.maximum,
            "minimumCode": 1,
            "maximumCode": self.maximum_code,
            "zeroCode": 0,
            "overflowCode": self.overflow_code,
            "nodataCode": self.nodata_code,
        }

    def quantize(self, values: np.ndarray) -> np.ndarray:
        if not np.isfinite(values).all():
            raise ConversionError(f"{self.name} plane contains non-finite values")
        rates = values.astype(np.float64)
        unit = (np.log1p(np.clip(rates, 0.0, self.maximum) / self.scale) - self._lo) / (self._hi - self._lo)
        codes = 1 + np.floor(self._span * unit + 0.5)
        codes = np.clip(codes, 1, self.maximum_code).astype(self.dtype)
        codes[rates < self.trace] = 0
        codes[rates > self.maximum] = self.overflow_code
        return codes

    def decode(self, codes: np.ndarray) -> np.ndarray:
        if (codes == self.nodata_code).any():
            raise ConversionError(f"{self.name} plane contains nodata codes")
        # The overflow code extends the logarithmic grid one step past the
        # maximum, so codes 253 and 254 decode to distinct, increasing values.
        unit = (codes.astype(np.float64) - 1) / self._span
        rates = self.scale * np.expm1(self._lo + unit * (self._hi - self._lo))
        rates[codes == 0] = 0.0
        return rates


QUALITY_TEMPERATURE = TemperatureCodebook()
QUALITY_PRECIPITATION = PrecipitationCodebook()
COMPACT_TEMPERATURE = TemperatureCodebook(step=1.0)
COMPACT_PRECIPITATION = PrecipitationCodebook(maximum_code=125, overflow_code=126, nodata_code=127)
# Each 10 m wind component gets a symmetric linear
# codebook. ±63.5 m/s covers every GFS 10 m wind with headroom (extremes
# clamp like temperature); the 0.5 m/s step (0.25 m/s error budget) is far
# below what a particle animation can resolve.
QUALITY_WIND = TemperatureCodebook(minimum=-63.5, maximum=63.5, step=0.5, name="wind")
COMPACT_WIND = TemperatureCodebook(minimum=-63.5, maximum=63.5, step=1.0, name="wind")
# Surface downward shortwave radiation: 0–1270 W/m²
# covers instantaneous surface DSWRF with headroom (clear-sky maxima stay
# below ~1200; rare cloud-edge enhancement clamps like temperature extremes);
# the 5 W/m² step uses the full 0..254 code space.
QUALITY_FLUX = TemperatureCodebook(minimum=0.0, maximum=1270.0, step=5.0, name="dswrf")
COMPACT_FLUX = TemperatureCodebook(minimum=0.0, maximum=1270.0, step=10.0, name="dswrf")
# Radar composite reflectivity: 0-80 dBZ covers every echo a ground mosaic
# reports (the strongest hail cores reach the mid-70s) and the 0.5 dB step is
# finer than the 5 dB classes a reflectivity palette draws. Code 0 is both
# "no echo" and "no radar coverage": a mosaic is a regional product on a
# rectangular grid, and the format carries no bitmap, so the bottom of the
# range is what a renderer paints as nothing. It is deliberately an ordinary
# linear code, not a reserved one — the shader interpolates codes before the
# palette lookup, and a reserved code between neighbours would colour the gap
# with a class the data never reached.
QUALITY_REFLECTIVITY = TemperatureCodebook(minimum=0.0, maximum=80.0, step=0.5, name="cref")
COMPACT_REFLECTIVITY = TemperatureCodebook(minimum=0.0, maximum=80.0, step=1.0, name="cref")
# The reflectivity volume's 33 levels quantize exactly as the composite does:
# the same quantity in the same unit, drawn with the same palette.
# The radar quality index: MRMS publishes it in tenths from 0 to 1, so the
# codebook takes the tenth as its step and starts one step below 0 — code 0
# is "outside radar coverage" (the product's -3 and -1 sentinels, filled
# with the bottom of the range), code 1 an index of 0, code 11 an index of
# 1. Twelve codes in every profile: there is no finer resolution to trade.
RADAR_QUALITY = TemperatureCodebook(minimum=-0.1, maximum=1.0, step=0.1, name="rqi")
QUALITY_REFLECTIVITY_VOLUME = {variable_id: QUALITY_REFLECTIVITY for variable_id in REFLECTIVITY_VARIABLE_IDS}
COMPACT_REFLECTIVITY_VOLUME = {variable_id: COMPACT_REFLECTIVITY for variable_id in REFLECTIVITY_VARIABLE_IDS}
# Cloud water mixing ratio: 0–2.53 g/kg at 0.01 g/kg. Liquid water content
# in a fog or a stratocumulus deck is a few tenths of a gram per kilogram
# and a convective core's rarely passes 2, so the range clamps only the
# extreme. Linear like the reflectivity volume: the volume renderer
# interpolates codes between levels. Code 0 is both "no cloud" and
# "under the terrain": the series write NaN there and the converter fills
# it with the bottom of the range, so no nodata code is ever written.
QUALITY_CLOUD_WATER = TemperatureCodebook(minimum=0.0, maximum=2.53, step=0.01, name="clw")
COMPACT_CLOUD_WATER = TemperatureCodebook(minimum=0.0, maximum=2.53, step=0.02, name="clw")
QUALITY_CLOUD_WATER_VOLUME = {variable_id: QUALITY_CLOUD_WATER for variable_id in CLOUD_WATER_VARIABLE_IDS}
COMPACT_CLOUD_WATER_VOLUME = {variable_id: COMPACT_CLOUD_WATER for variable_id in CLOUD_WATER_VARIABLE_IDS}
# Wind gust: a speed, so one-sided, at the 10 m components' 0.5 m/s step but
# over 0–127 m/s — the isobaric wind's ceiling, which no surface gust in a
# 0.25° model reaches (a category-5 core gusts in the 80s). Spends the full
# 0..254 code space.
QUALITY_GUST = TemperatureCodebook(minimum=0.0, maximum=127.0, step=0.5, name="gust")
COMPACT_GUST = TemperatureCodebook(minimum=0.0, maximum=127.0, step=1.0, name="gust")
# Total cloud cover: 0–100 % at half a percent, the relative humidity's own
# numbers — and, like it, a field of small-scale structure a chart reads in
# tens of percent, so the balanced profile takes the 1 % step here too.
QUALITY_CLOUD = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="tcdc")
COMPACT_CLOUD = TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name="tcdc")
# Convective available potential energy: 0–6350 J/kg at 25 J/kg spends the
# full 0..254 code space. A severe-weather chart classes CAPE in the
# hundreds and thousands, so the 12.5 J/kg error budget is far below any
# line it draws; the rare extreme past 6350 clamps like a temperature
# extreme. Linear rather than log1p on purpose — the zero plateau costs
# nothing either way, and a linear codebook is what every generic reader of
# the format (legend, probe, poster) already spreads a ramp over.
QUALITY_CAPE = TemperatureCodebook(minimum=0.0, maximum=6350.0, step=25.0, name="cape")
COMPACT_CAPE = TemperatureCodebook(minimum=0.0, maximum=6350.0, step=50.0, name="cape")
# Convective inhibition: cape's twin one-sided the other way, from the zero
# the whole column shares down to the -1016 J/kg a strong cap reaches at
# 4 J/kg — finer than cape's 25 J/kg because the interesting range (0 to
# -200, the cap a forecaster reads) is a fraction of cape's, and coarse
# enough to spend the full 0..254 code space on the field.
QUALITY_CIN = TemperatureCodebook(minimum=-1016.0, maximum=0.0, step=4.0, name="cin")
COMPACT_CIN = TemperatureCodebook(minimum=-1016.0, maximum=0.0, step=8.0, name="cin")
# Precipitable water: 0–127 kg/m² at half a kilogram (a millimetre of water
# per square metre) spends the full code space over the ~80 mm a saturated
# tropical column holds. The field is smooth, so the compact profile keeps
# the range at a whole kg/m².
QUALITY_PWAT = TemperatureCodebook(minimum=0.0, maximum=127.0, step=0.5, name="pwat")
COMPACT_PWAT = TemperatureCodebook(minimum=0.0, maximum=127.0, step=1.0, name="pwat")
# Planetary boundary layer height: 0–5080 m at 20 m spends the full code
# space over the ~5 km a deep desert or marine boundary layer reaches.
# Doubled in the compact profile.
QUALITY_PBL = TemperatureCodebook(minimum=0.0, maximum=5080.0, step=20.0, name="hpbl")
COMPACT_PBL = TemperatureCodebook(minimum=0.0, maximum=5080.0, step=40.0, name="hpbl")
# Orography: the model's terrain height, −430 m (the Dead Sea shore) to
# 8968 m at a 37 m step, spending the full 0..254 code space. The field is
# static, so the step is a display precision rather than a forecast
# resolution — 37 m is what one byte buys across a global DEM's range, and
# a relief basemap reads it the way it reads contour lines a hundred metres
# apart. The compact profile doubles the step and halves the code space.
QUALITY_OROGRAPHY = TemperatureCodebook(minimum=-430.0, maximum=8968.0, step=37.0, name="orog")
COMPACT_OROGRAPHY = TemperatureCodebook(minimum=-430.0, maximum=8968.0, step=74.0, name="orog")
# Precipitation type: a categorical codebook of WMO code table 4.201's own
# values (1 rain, 3 freezing rain, 5 snow, 8 ice pellets) with 0 for none —
# integer codes with no error budget, the same book in every profile since
# there is nothing to trade resolution for. The codes between are other
# types GFS does not report and are never written; a chart keys on the ones
# that are.
PTYPE = TemperatureCodebook(minimum=0.0, maximum=8.0, step=1.0, name="ptype")
# ECMWF's precipitation type as published, whose codes run past the book above.
PTYPE_ECMWF = TemperatureCodebook(minimum=0.0, maximum=12.0, step=1.0, name="ptypeec")
# The 0 °C isotherm's height: a chart reads it in hundreds of metres, and the
# line where it meets the ground is good to a code.
QUALITY_FREEZING_LEVEL = TemperatureCodebook(minimum=0.0, maximum=6350.0, step=25.0, name="fzlvl")
COMPACT_FREEZING_LEVEL = TemperatureCodebook(minimum=0.0, maximum=6350.0, step=50.0, name="fzlvl")
# The frozen share of the precipitation in percent: a chart reads it in tens.
QUALITY_CPOFP = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="cpofp")
COMPACT_CPOFP = TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name="cpofp")
# Visibility in kilometres: 0–25.4 km at 100 m spends the full code space
# over GFS's ~24 km ceiling; fog (under 1 km) keeps ten codes, enough for
# the 200 / 500 / 1000 m classes a visibility chart draws.
QUALITY_VISIBILITY = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.1, name="vis")
COMPACT_VISIBILITY = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.2, name="vis")
# 2 m dew point: the temperature's step over a range shifted ten degrees
# down — a dew point never passes 35 °C, and the Antarctic plateau's clamps
# like the temperature's own extremes.
QUALITY_DEW_POINT = TemperatureCodebook(minimum=-70.0, maximum=40.0, step=0.5, name="dpt2m")
COMPACT_DEW_POINT = TemperatureCodebook(minimum=-70.0, maximum=40.0, step=1.0, name="dpt2m")
# Apparent temperature spans wind chill on the Antarctic plateau (-90 °C in
# a real analysis) and a 49 °C heat index: 150 K, which no half-degree
# codebook holds, so it takes a whole degree — what a feels-like reading is
# quoted to anyway.
QUALITY_APPARENT = TemperatureCodebook(minimum=-90.0, maximum=60.0, step=1.0, name="aptmp2m")
COMPACT_APPARENT = TemperatureCodebook(minimum=-90.0, maximum=60.0, step=2.0, name="aptmp2m")
# The 2 m temperature anomaly is signed, so its codebook is laid about
# zero: a sixteenth of a degree a code from -8, where code 128 is exactly 0
# and the codes 0 to 254 reach +7.875; the compact profile an eighth of a
# degree over the same span.
QUALITY_ANOMALY = TemperatureCodebook(minimum=-8.0, maximum=7.875, step=0.0625, name="tmpa2m")
COMPACT_ANOMALY = TemperatureCodebook(minimum=-8.0, maximum=7.875, step=0.125, name="tmpa2m")
# The ocean fields. The surface (skin) temperature keeps the 2 m
# temperature's 0.5 °C step and its -60 °C floor — the Antarctic plateau
# clamps there as it does for tmp2m — but runs to 67 °C, spending all 254
# codes, because a desert skin in the afternoon passes 60 °C where the air
# at 2 m never does. Over the sea, where the field is the SST, the half
# degree is what resolves a front.
QUALITY_SURFACE_TEMPERATURE = TemperatureCodebook(minimum=-60.0, maximum=67.0, step=0.5, name="tmpsfc")
COMPACT_SURFACE_TEMPERATURE = TemperatureCodebook(minimum=-60.0, maximum=67.0, step=1.0, name="tmpsfc")
# Sea ice cover: a 0–1 proportion in GRIB2, percent in the codebook — the
# cloud cover's numbers, and its balanced rule too: an ice chart classes
# concentration in tenths, so production takes the compact 1 % step.
QUALITY_ICE_COVER = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="icec")
COMPACT_ICE_COVER = TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name="icec")
# Sea ice thickness: 0–5.08 m at 2 cm spends the full code space over the
# 5 m GFS caps the field at.
QUALITY_ICE_THICKNESS = TemperatureCodebook(minimum=0.0, maximum=5.08, step=0.02, name="icetk")
COMPACT_ICE_THICKNESS = TemperatureCodebook(minimum=0.0, maximum=5.08, step=0.04, name="icetk")
# The soil layers (xuebuild/variables.py). Both codebooks start one step
# below the least real value, so code 0 is "no soil" — the open water and,
# for the moisture, the sea ice, which the records leave to their bitmap and
# the converter fills with the bottom of the range — and a real value never
# lands on it. The temperature runs from that code at −61 °C to 66 °C at
# the skin temperature's half degree: a real analysis spans −57 °C (the
# top layer under the Antarctic plateau) to 58 °C (a desert's), and 0 °C,
# where a frozen layer thaws, is a code in both profiles. The volumetric
# water content runs from −0.01 to 1 m³/m³ at 0.005 (202 codes): a
# saturated loam holds about 0.45 and a dry sand 0.05, so a wilting point
# and a field capacity are tens of codes apart, and 0 is a code in both
# profiles, as the reflectance's is. The compact profile doubles the step
# over the same range. The balanced profile takes the quality codebooks:
# the fields are smooth.
QUALITY_SOIL_TEMPERATURE = TemperatureCodebook(minimum=-61.0, maximum=66.0, step=0.5, name="tsoil")
COMPACT_SOIL_TEMPERATURE = TemperatureCodebook(minimum=-61.0, maximum=66.0, step=1.0, name="tsoil")
QUALITY_SOIL_MOISTURE = TemperatureCodebook(minimum=-0.01, maximum=1.0, step=0.005, name="soilw")
COMPACT_SOIL_MOISTURE = TemperatureCodebook(minimum=-0.01, maximum=1.0, step=0.01, name="soilw")
# Aurora probability: 0–100 % at half a percent, the cloud cover's own
# numbers. The field is a smooth global probability with no fine structure
# to resolve, so the balanced profile takes its compact 1 % step the way
# every other percent field does, and 0 stays an ordinary code — the
# format carries no bitmap and the shader interpolates across the polar
# edge, where the data really does fall to zero.
QUALITY_AURORA = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="aurora")
COMPACT_AURORA = TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name="aurora")
# Significant wave height and primary wave period: 0–25.4 at a tenth spends
# the full code space over both — the highest significant wave height a
# global wave model analyses is about 20 m, the longest primary period about
# 25 s. Land is 0 (variables.py), the bottom of both, so a renderer paints
# nothing there, as it does for a dry precipitation cell.
QUALITY_WAVE_HEIGHT = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.1, name="htsgw")
COMPACT_WAVE_HEIGHT = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.2, name="htsgw")
QUALITY_WAVE_PERIOD = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.1, name="perpw")
COMPACT_WAVE_PERIOD = TemperatureCodebook(minimum=0.0, maximum=25.4, step=0.2, name="perpw")
# Primary wave direction, degrees true the waves come from: 1.5° over
# 0–358.5 (240 codes). The converter reduces the 360 a record can carry to 0
# before quantization, so the wrap is the codebook's own and no code aliases
# another; a direction is read off an arrow, not a legend, so the step is
# generous. The compact profile doubles the step and stops one code short
# (357°) for the same reason — 360/3 codes would put 360° back on the grid.
QUALITY_WAVE_DIRECTION = TemperatureCodebook(minimum=0.0, maximum=358.5, step=1.5, name="dirpw")
COMPACT_WAVE_DIRECTION = TemperatureCodebook(minimum=0.0, maximum=357.0, step=3.0, name="dirpw")
# The wave vector components, the significant height along the direction of
# travel: symmetric over the height codebook's own ±25.4 m at 0.2 m, so no
# sea the height field holds clamps in the vector, and the pair spends the
# full 0..254 code space. The 0.2 m step is twice the height's — the
# magnitude a renderer reconstructs from the pair is read off a ramp that
# saturates at 10 m, and the direction off a particle, neither to a tenth;
# a reader who wants either exactly has the scalar bundles. Land is (0, 0),
# the middle code of both — which is why the compact profile stops at
# ±25.2 rather than doubling the step over the same range: 25.4 / 0.4 codes
# either side would leave 0 between two codes, and land, which the
# magnitude palette must paint as nothing, a fifth of a metre off it.
QUALITY_WAVE_VECTOR = TemperatureCodebook(minimum=-25.4, maximum=25.4, step=0.2, name="wave vector")
COMPACT_WAVE_VECTOR = TemperatureCodebook(minimum=-25.2, maximum=25.2, step=0.4, name="wave vector")


# The satellite infrared window: brightness temperature from 180 K, which
# is also what the cells outside the disk become (variables.py), to 331.8 K
# at 0.6 K — 254 codes, the full space; the hottest desert surface a 10 µm
# channel sees is in the 330s and the coldest overshooting top near 180.
# 0.6 K is a display precision: a composite algorithm that needs the
# split-window difference to a tenth reads the fetch stage's packed series,
# not the codes. The compact profile doubles the step and stops a code
# short (331.2) like the other linear codebooks.
# Every infrared window shares the two (the name is the channel's own),
# except the 3.9 µm window, published to show fires: a burning pixel reads
# far above any surface — AHI band 7 saturates near 400 K — so it runs to
# 407.7 K at 0.9 K over the same 254 codes, and its compact profile to
# 406.8 K at 1.8 K. A hot spot is tens of kelvin above its background, so
# the coarser step costs the fire nothing; the other windows keep 0.6 K.
def _brightness_temperature(channel_id: str) -> tuple[TemperatureCodebook, TemperatureCodebook]:
    if channel_id == "ir039":
        return (
            TemperatureCodebook(minimum=180.0, maximum=407.7, step=0.9, name=channel_id),
            TemperatureCodebook(minimum=180.0, maximum=406.8, step=1.8, name=channel_id),
        )
    return (
        TemperatureCodebook(minimum=180.0, maximum=331.8, step=0.6, name=channel_id),
        TemperatureCodebook(minimum=180.0, maximum=331.2, step=1.2, name=channel_id),
    )


# A Dust RGB gun is a stretched, gamma-corrected number in 0–1 (the
# ``shachen`` producer, xuebuild/satellite/producers.py): 250 steps of
# 0.004 across the range, more than a display resolves. The codebook
# starts one step *below* zero so that code 0 is "no data" — a cell the
# disk does not cover, or one an input channel lacked, which the shell
# leaves unpainted when any gun carries it — while black (0, 0, 0) stays a
# value at code 1. One codebook for every profile: the quantity is already
# a display value, and a coarser one would band the picture.
DUST_RGB_GUN = TemperatureCodebook(minimum=-0.004, maximum=1.0, step=0.004, name="dustrgb")
# The DEBRA confidence is a number in 0–1 too, and takes the guns' codebook
# for the same reasons: code 0 is "no data", 0.0 confidence is code 1.
DUST_CF = TemperatureCodebook(minimum=-0.004, maximum=1.0, step=0.004, name="dustcf")
# The ZHOUYE confidence is the same number on the same scale.
ZHOUYE = TemperatureCodebook(minimum=-0.004, maximum=1.0, step=0.004, name="zhouye")
# A true colour gun is the same kind of number as a Dust RGB gun — a
# stretched display value in 0–1 from this pipeline's own recipe — and
# takes the same codebook: code 0 is "no data" (outside the disk or an
# input lacked), black stays a value at code 1.
TRUE_COLOR_GUN = TemperatureCodebook(minimum=-0.004, maximum=1.0, step=0.004, name="truecolor")


# A reflectance channel: the top-of-atmosphere reflectance factor in 0–1,
# which a sunlit cloud takes a little past 1 (the product's own ceiling is
# near 1.3). The codebook starts a hundredth below zero so code 0 is the
# fill outside the disk and the night side's 0.0 is a whole code on both
# profiles (one compact step, two quality ones; at a half step it would
# round either way), at 0.005 across 253 codes; the compact profile doubles
# the step and stops a code short, like the brightness temperature's. No
# source publishes one; the composite reads the fetch stage's packed series.
def _reflectance(channel_id: str) -> tuple[TemperatureCodebook, TemperatureCodebook]:
    return (
        TemperatureCodebook(minimum=-0.01, maximum=1.255, step=0.005, name=channel_id),
        TemperatureCodebook(minimum=-0.01, maximum=1.25, step=0.01, name=channel_id),
    )


# The aerosol fields, three log1p codebooks. Their interesting range spans
# orders of magnitude the way a rain rate's does — a clear sky reads an
# optical depth of 0.05, a dust plume 2, and a linear step fine enough for
# the haze would spend the codes on the plume — so each takes the
# precipitation codebook's shape with its own numbers. The optical depth
# runs to 5 (a severe dust storm's ceiling; the converter clamps there, so
# the overflow code is never written) at a scale of 0.05, which resolves
# 0.003 at 0.1 and 0.02 at 1. PM2.5 runs to 1000 µg/m³ and the two PM10
# fields to 2000, at a scale of 5 µg/m³ — a step below 1 µg/m³ through
# the air quality classes and 2.5 at 100 — with a trace of half a
# microgram, below the least concentration a model reports over the
# open ocean. The compact profile halves the code space as it does for
# precipitation; the balanced profile takes the quality codebooks, since
# the fields are smooth.
QUALITY_AOD = PrecipitationCodebook(trace=0.005, scale=0.05, maximum=5.0, name="aod")
COMPACT_AOD = PrecipitationCodebook(
    trace=0.005, scale=0.05, maximum=5.0, maximum_code=125, overflow_code=126, nodata_code=127, name="aod"
)
QUALITY_PM25 = PrecipitationCodebook(trace=0.5, scale=5.0, maximum=1000.0, name="pm25")
COMPACT_PM25 = PrecipitationCodebook(
    trace=0.5, scale=5.0, maximum=1000.0, maximum_code=125, overflow_code=126, nodata_code=127, name="pm25"
)
QUALITY_PM10 = PrecipitationCodebook(trace=0.5, scale=5.0, maximum=2000.0, name="pm10")
COMPACT_PM10 = PrecipitationCodebook(
    trace=0.5, scale=5.0, maximum=2000.0, maximum_code=125, overflow_code=126, nodata_code=127, name="pm10"
)


def _aerosol_codebooks(*, compact: bool) -> dict[str, PrecipitationCodebook]:
    aod, pm25, pm10 = (
        (COMPACT_AOD, COMPACT_PM25, COMPACT_PM10) if compact else (QUALITY_AOD, QUALITY_PM25, QUALITY_PM10)
    )
    books: dict[str, PrecipitationCodebook] = {}
    for variable_id in AEROSOL_VARIABLE_IDS:
        if variable_id.startswith("aod"):
            books[variable_id] = replace(aod, name=variable_id)
        elif variable_id == "pm25":
            books[variable_id] = replace(pm25, name=variable_id)
        else:
            books[variable_id] = replace(pm10, name=variable_id)
    return books


QUALITY_AEROSOL = _aerosol_codebooks(compact=False)
COMPACT_AEROSOL = _aerosol_codebooks(compact=True)
assert tuple(QUALITY_AEROSOL) == AEROSOL_VARIABLE_IDS
# CMA-CW/DUST's surface dust concentration, every particle size: the same
# logarithmic shape run twenty-five times further, since a storm core
# passes 30,000 µg/m³ where PM10 stops at 2000. A scale of 10 µg/m³ keeps a step of
# a few µg/m³ through the air quality classes and some 3 % of the value in a
# storm; anything under a microgram is clean air.
QUALITY_DUST_SURFACE = PrecipitationCodebook(trace=1.0, scale=10.0, maximum=50000.0, name="dustsfc")
COMPACT_DUST_SURFACE = PrecipitationCodebook(
    trace=1.0, scale=10.0, maximum=50000.0, maximum_code=125, overflow_code=126, nodata_code=127, name="dustsfc"
)
# RRFS-SD: the GEFS-Aerosols shapes. A fire's own plume passes 1000 µg/m³ at the
# ground, so the smoke takes the coarse scale's headroom; the column is coded
# like the optical depths.
QUALITY_SMOKE_DUST = {
    "smokesfc": replace(QUALITY_PM10, name="smokesfc"),
    "dustfine": replace(QUALITY_PM25, name="dustfine"),
    "dustcoarse": replace(QUALITY_PM10, name="dustcoarse"),
    "aotk": replace(QUALITY_AOD, name="aotk"),
}
COMPACT_SMOKE_DUST = {
    "smokesfc": replace(COMPACT_PM10, name="smokesfc"),
    "dustfine": replace(COMPACT_PM25, name="dustfine"),
    "dustcoarse": replace(COMPACT_PM10, name="dustcoarse"),
    "aotk": replace(COMPACT_AOD, name="aotk"),
}
QUALITY_SATELLITE = {
    **{channel_id: _brightness_temperature(channel_id)[0] for channel_id in SATELLITE_INFRARED_IDS},
    **{channel_id: _reflectance(channel_id)[0] for channel_id in SATELLITE_REFLECTANCE_IDS},
    **{gun_id: DUST_RGB_GUN for gun_id in DUST_RGB_COMPONENT_IDS},
    **{variable_id: DUST_CF for variable_id in DUST_CF_COMPONENT_IDS},
    **{variable_id: ZHOUYE for variable_id in ZHOUYE_COMPONENT_IDS},
    **{gun_id: TRUE_COLOR_GUN for gun_id in TRUE_COLOR_COMPONENT_IDS},
}
COMPACT_SATELLITE = {
    **{channel_id: _brightness_temperature(channel_id)[1] for channel_id in SATELLITE_INFRARED_IDS},
    **{channel_id: _reflectance(channel_id)[1] for channel_id in SATELLITE_REFLECTANCE_IDS},
    **{gun_id: DUST_RGB_GUN for gun_id in DUST_RGB_COMPONENT_IDS},
    **{variable_id: DUST_CF for variable_id in DUST_CF_COMPONENT_IDS},
    **{variable_id: ZHOUYE for variable_id in ZHOUYE_COMPONENT_IDS},
    **{gun_id: TRUE_COLOR_GUN for gun_id in TRUE_COLOR_COMPONENT_IDS},
}
assert tuple(QUALITY_SATELLITE) == (
    SATELLITE_INFRARED_IDS
    + SATELLITE_REFLECTANCE_IDS
    + DUST_RGB_COMPONENT_IDS
    + DUST_CF_COMPONENT_IDS
    + ZHOUYE_COMPONENT_IDS
    + TRUE_COLOR_COMPONENT_IDS
)
QUALITY_OCEAN = {
    "tmpsfc": QUALITY_SURFACE_TEMPERATURE,
    "icec": QUALITY_ICE_COVER,
    "icetk": QUALITY_ICE_THICKNESS,
    "htsgw": QUALITY_WAVE_HEIGHT,
    "perpw": QUALITY_WAVE_PERIOD,
    "dirpw": QUALITY_WAVE_DIRECTION,
    "uwave": QUALITY_WAVE_VECTOR,
    "vwave": QUALITY_WAVE_VECTOR,
}
COMPACT_OCEAN = {
    "tmpsfc": COMPACT_SURFACE_TEMPERATURE,
    "icec": COMPACT_ICE_COVER,
    "icetk": COMPACT_ICE_THICKNESS,
    "htsgw": COMPACT_WAVE_HEIGHT,
    "perpw": COMPACT_WAVE_PERIOD,
    "dirpw": COMPACT_WAVE_DIRECTION,
    "uwave": COMPACT_WAVE_VECTOR,
    "vwave": COMPACT_WAVE_VECTOR,
}
assert tuple(QUALITY_OCEAN) == OCEAN_VARIABLE_IDS + WAVE_VECTOR_COMPONENT_IDS
# The wind sea and the first swell partition read on the combined fields'
# own codebooks: a partition's height and period never exceed the
# combined sea's, and its direction wraps the same way. Their vectors take
# the wave vector's, so land is (0, 0) and the middle code here too.
QUALITY_WAVE_PARTITIONS = {
    "wvhgt": replace(QUALITY_WAVE_HEIGHT, name="wvhgt"),
    "wvper": replace(QUALITY_WAVE_PERIOD, name="wvper"),
    "wvdir": replace(QUALITY_WAVE_DIRECTION, name="wvdir"),
    "swhgt": replace(QUALITY_WAVE_HEIGHT, name="swhgt"),
    "swper": replace(QUALITY_WAVE_PERIOD, name="swper"),
    "swdir": replace(QUALITY_WAVE_DIRECTION, name="swdir"),
    **{variable_id: QUALITY_WAVE_VECTOR for variable_id in WIND_WAVE_VECTOR_COMPONENT_IDS + SWELL_VECTOR_COMPONENT_IDS},
}
COMPACT_WAVE_PARTITIONS = {
    "wvhgt": replace(COMPACT_WAVE_HEIGHT, name="wvhgt"),
    "wvper": replace(COMPACT_WAVE_PERIOD, name="wvper"),
    "wvdir": replace(COMPACT_WAVE_DIRECTION, name="wvdir"),
    "swhgt": replace(COMPACT_WAVE_HEIGHT, name="swhgt"),
    "swper": replace(COMPACT_WAVE_PERIOD, name="swper"),
    "swdir": replace(COMPACT_WAVE_DIRECTION, name="swdir"),
    **{variable_id: COMPACT_WAVE_VECTOR for variable_id in WIND_WAVE_VECTOR_COMPONENT_IDS + SWELL_VECTOR_COMPONENT_IDS},
}
assert tuple(QUALITY_WAVE_PARTITIONS) == (
    WAVE_PARTITION_IDS + WIND_WAVE_VECTOR_COMPONENT_IDS + SWELL_VECTOR_COMPONENT_IDS
)
QUALITY_SOIL = {
    **{variable_id: replace(QUALITY_SOIL_TEMPERATURE, name=variable_id) for variable_id in SOIL_TEMPERATURE_IDS},
    **{variable_id: replace(QUALITY_SOIL_MOISTURE, name=variable_id) for variable_id in SOIL_MOISTURE_IDS},
}
COMPACT_SOIL = {
    **{variable_id: replace(COMPACT_SOIL_TEMPERATURE, name=variable_id) for variable_id in SOIL_TEMPERATURE_IDS},
    **{variable_id: replace(COMPACT_SOIL_MOISTURE, name=variable_id) for variable_id in SOIL_MOISTURE_IDS},
}
assert tuple(QUALITY_SOIL) == SOIL_VARIABLE_IDS
# The cloud layers take the total's codebook, and its balanced rule.
QUALITY_CLOUD_LAYER = {
    "lcdc": TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="lcdc"),
    "mcdc": TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="mcdc"),
    "hcdc": TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="hcdc"),
}
COMPACT_CLOUD_LAYER = {
    variable_id: TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name=variable_id)
    for variable_id in QUALITY_CLOUD_LAYER
}

# Sea-level pressure and the pressure-level geopotential heights. Three rules
# fix these numbers:
#
# 1. The step is a fraction of the level's business contour interval and the
#    254 in-range codes cover the global envelope of GFS analyses with margin.
#    PRMSL is the coarsest at 1 hPa against a 4 hPa interval; the upper-air
#    fields get a quarter of that ratio or better.
# 2. **Half-code alignment**: every standard contour value falls exactly
#    halfway between two codes. A contour that coincides with a code value
#    turns each flat pair of cells into a plateau the shader's `fract`
#    test lights up wholesale; offset by half a step, the line always
#    crosses somewhere the code changes. The rule is
#    `(contour - offset) / step ≡ 0.5 (mod 1)`, which needs the step to
#    divide the interval and the offset to sit half a step off it. This is
#    an *encoder* rule: nothing in the container depends on it, and a
#    decoder must not assume it.
# 3. The coverage is fixed, not adapted per run — golden byte-identity, a
#    stable legend, and comparable probe series across runs all need one
#    codebook per variable for all time. A run that exceeds it flattens the
#    extreme core and leaves every other contour untouched.
#
# The `compact` profile doubles the step as everywhere else, which halves the
# code space and gives up rule 2: it is a size experiment, not a profile a
# contour view is drawn from.
_PRESSURE_STEPS: dict[str, tuple[float, float]] = {
    # variable id -> (offset, quality step)
    "prmsl": (870.5, 1.0),
    # 1000 hPa takes a 10 m step rather than the 6 m the other 30 m-interval
    # levels use: its envelope spans 1474 m (the Antarctic ice sheet's
    # extrapolated heights at one end, the Siberian high at the other) and
    # 6 m x 254 leaves no usable margin. 10 divides 30, so rule 2 still holds.
    # 975, 950 and 900 hPa take it for the same reason (their envelopes
    # span 1450-1530 m once a deep cyclone is allowed for), and 450, 400 and
    # 350 hPa for their 1900-2200 m; 150 and 100 hPa take 15 m against 120, for a 2700 m span
    # that the Antarctic winter vortex sets at the low end.
    "hgt1000": (-905.0, 10.0),
    "hgt975": (-1115.0, 10.0),
    "hgt950": (-915.0, 10.0),
    "hgt925": (-249.0, 6.0),
    "hgt900": (-505.0, 10.0),
    "hgt850": (423.0, 6.0),
    "hgt800": (903.0, 6.0),
    "hgt750": (1395.0, 6.0),
    "hgt700": (1911.0, 6.0),
    "hgt650": (2364.0, 8.0),
    "hgt600": (2812.0, 8.0),
    "hgt550": (3516.0, 8.0),
    "hgt500": (4252.0, 8.0),
    "hgt450": (4805.0, 10.0),
    "hgt400": (5505.0, 10.0),
    "hgt350": (6405.0, 10.0),
    "hgt300": (7505.0, 10.0),
    "hgt250": (8598.0, 12.0),
    "hgt200": (10086.0, 12.0),
    "hgt150": (11377.5, 15.0),
    "hgt100": (13732.5, 15.0),
    # The stratospheric surfaces, placed over one GSM cycle (2026-11-30
    # 00Z, its 34 steps): each window leaves 800 m or more under the
    # cycle's minimum for the Antarctic winter vortex it did not meet, and
    # 690 m or more above its maximum for the summer pole and a sudden
    # warming. 70 and 50 hPa keep the 12 m step against 120; 30 hPa takes
    # 15 m for a 3810 m window, and 20 hPa 20 m against 160 for 5080 m, the
    # spread between the two poles growing with height. 10 hPa spans 3420 m
    # over the cycle (28567-31987 m): 25 m against 200 gives a 6350 m
    # window, 1550 m under the minimum and 1370 m over the maximum, where
    # 20 m would leave 600 m or less above it.
    "hgt70": (16494.0, 12.0),
    "hgt50": (18534.0, 12.0),
    "hgt30": (21232.5, 15.0),
    "hgt20": (23250.0, 20.0),
    "hgt10": (27012.5, 25.0),
}

# The standard contour interval each level is drawn at, in the variable's own
# unit — what rule 2 aligns against, and what the frontend's isoline layer
# draws. Not part of the container: it never reaches a bundle.
CONTOUR_INTERVALS: dict[str, float] = {
    "prmsl": 4.0,
    "hgt1000": 30.0,
    "hgt975": 30.0,
    "hgt950": 30.0,
    "hgt925": 30.0,
    "hgt900": 30.0,
    "hgt850": 30.0,
    "hgt800": 30.0,
    "hgt750": 30.0,
    "hgt700": 30.0,
    "hgt650": 40.0,
    "hgt600": 40.0,
    "hgt550": 40.0,
    "hgt500": 40.0,
    "hgt450": 40.0,
    "hgt400": 40.0,
    "hgt350": 40.0,
    "hgt300": 120.0,
    "hgt250": 120.0,
    "hgt200": 120.0,
    "hgt150": 120.0,
    "hgt100": 120.0,
    "hgt70": 120.0,
    "hgt50": 120.0,
    "hgt30": 120.0,
    "hgt20": 160.0,
    "hgt10": 200.0,
}

# Contours a level draws heavier than the rest, two shapes because the two
# reasons differ. PRMSL emphasises a regular sub-family — every fifth line,
# the 20 hPa grid a surface chart is read on — so it is an interval. 500 hPa
# emphasises two *particular* adjacent contours, the pair the subtropical
# high is defined by (5880 and 5840 gpm, "588" and "584" on a Chinese chart),
# which no interval can express. Both are drawn from the same field the
# ordinary contours are, so they inherit the half-code alignment.
EMPHASIS_INTERVALS: dict[str, float] = {"prmsl": 20.0}
EMPHASIS_CONTOURS: dict[str, tuple[float, ...]] = {"hgt500": (5840.0, 5880.0)}


def _pressure_codebook(variable_id: str, *, compact: bool) -> TemperatureCodebook:
    """One pressure-family codebook.

    The quality profile spends all 254 in-range codes from the registered
    offset; the compact profile covers the same range at twice the step, so
    the coverage a plane clamps to never depends on the profile."""
    offset, step = _PRESSURE_STEPS[variable_id]
    return TemperatureCodebook(
        minimum=offset,
        maximum=offset + step * 254,
        step=step * 2.0 if compact else step,
        name=variable_id,
    )


PRESSURE_VARIABLE_IDS: tuple[str, ...] = tuple(_PRESSURE_STEPS)
QUALITY_PRESSURE = {
    variable_id: _pressure_codebook(variable_id, compact=False) for variable_id in PRESSURE_VARIABLE_IDS
}
COMPACT_PRESSURE = {variable_id: _pressure_codebook(variable_id, compact=True) for variable_id in PRESSURE_VARIABLE_IDS}

# The filled isobaric families — temperature, relative humidity, specific
# humidity, the wind components and the water vapour flux components on the
# same isobaric surfaces. None of these is contoured, so none carries the
# half-code rule above; what they share with the pressure family is fixed
# coverage per variable for all time (byte-identical re-encoding, a stable
# legend, comparable point series), and a compact profile at twice the step.
#
# Temperature keeps tmp2m's 0.5 °C step and takes its range per level: the
# low end has to hold the Antarctic winter at every surface, the high end the
# below-ground extrapolation the lowest surfaces take under the Tibetan
# plateau and the Sahara — no single 127-degree window covers both 850 hPa in
# summer and 200 hPa in winter.
_ISOBARIC_TEMPERATURE_RANGES: dict[int, tuple[float, float]] = {
    1000: (-60.0, 60.0),
    975: (-62.0, 57.0),
    950: (-63.0, 56.0),
    925: (-65.0, 50.0),
    900: (-67.0, 52.0),
    850: (-70.0, 45.0),
    800: (-72.0, 45.0),
    750: (-74.0, 40.0),
    700: (-75.0, 35.0),
    650: (-78.0, 34.0),
    600: (-80.0, 30.0),
    550: (-82.0, 24.0),
    500: (-85.0, 15.0),
    450: (-88.0, 10.0),
    400: (-90.0, 5.0),
    350: (-92.0, 2.0),
    300: (-95.0, 0.0),
    250: (-100.0, -5.0),
    200: (-100.0, -10.0),
    150: (-105.0, -25.0),
    100: (-110.0, -25.0),
    # The stratosphere: the Antarctic winter vortex at the low end, the
    # summer pole and a sudden warming at the high end (one GSM cycle in
    # late November spans -87 to -13 °C over 70-10 hPa).
    70: (-110.0, -20.0),
    50: (-105.0, -10.0),
    30: (-100.0, 0.0),
    20: (-100.0, 5.0),
    10: (-100.0, 10.0),
}
# Specific humidity spans two orders of magnitude between the surface and the
# upper troposphere, so its step follows the level: 0.2 g/kg where a saturated
# tropical boundary layer reaches 30 g/kg, 0.005 g/kg where saturation is a
# fraction of a gram. Every range spends the full 0..254 code space. 0.005 is
# also the floor: in the stratosphere (150 and 100 hPa, a few hundredths of a
# gram) a finer step would put the top of the range below 1 g/kg, which the
# registry's whole-number value range rounds to nothing.
_SPECIFIC_HUMIDITY_STEPS: dict[int, float] = {
    1000: 0.2,
    975: 0.2,
    950: 0.2,
    925: 0.2,
    900: 0.15,
    850: 0.1,
    800: 0.1,
    750: 0.1,
    700: 0.1,
    650: 0.08,
    600: 0.06,
    550: 0.05,
    500: 0.02,
    450: 0.035,
    400: 0.025,
    350: 0.02,
    300: 0.01,
    250: 0.005,
    200: 0.005,
    150: 0.005,
    100: 0.005,
}


def _isobaric_temperature_codebook(level_hpa: int, *, compact: bool) -> TemperatureCodebook:
    minimum, maximum = _ISOBARIC_TEMPERATURE_RANGES[level_hpa]
    return TemperatureCodebook(
        minimum=minimum, maximum=maximum, step=1.0 if compact else 0.5, name=isobaric_variable_id("tmp", level_hpa)
    )


def _specific_humidity_codebook(level_hpa: int, *, compact: bool) -> TemperatureCodebook:
    step = _SPECIFIC_HUMIDITY_STEPS[level_hpa]
    return TemperatureCodebook(
        minimum=0.0,
        maximum=step * 254,
        step=step * 2.0 if compact else step,
        name=isobaric_variable_id("spfh", level_hpa),
    )


# Relative humidity: 0–100 % at half a percent, one codebook for every level.
QUALITY_HUMIDITY = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="rh")
COMPACT_HUMIDITY = TemperatureCodebook(minimum=0.0, maximum=100.0, step=1.0, name="rh")
# Isobaric wind components: a jet core passes 100 m/s, so the isobaric pair
# takes ±127 m/s at a 1 m/s step — coarser than the 10 m pair's 0.5 m/s, and
# still far below what a colored field or a particle trace resolves.
QUALITY_ISOBARIC_WIND = TemperatureCodebook(minimum=-127.0, maximum=127.0, step=1.0, name="isobaric wind")
COMPACT_ISOBARIC_WIND = TemperatureCodebook(minimum=-127.0, maximum=127.0, step=2.0, name="isobaric wind")
# Relative vorticity in 10⁻⁵ s⁻¹, symmetric so that 0 is a code of its own
# (127) and a diverging palette centres on it: a synoptic trough or ridge is
# ±5 to 30, and one GSM cycle on its 1.25° grid reaches ±92 at 925 hPa (a
# tropical cyclone, the steepest terrain), so ±127 at a 1 unit step holds a
# whole cycle without a clamp, and the compact profile doubles the step.
QUALITY_VORTICITY = TemperatureCodebook(minimum=-127.0, maximum=127.0, step=1.0, name="relv")
COMPACT_VORTICITY = TemperatureCodebook(minimum=-127.0, maximum=127.0, step=2.0, name="relv")
# Water vapour flux components, q·V/g in g·cm⁻¹·hPa⁻¹·s⁻¹: strong transport
# is 20–40, so ±63.5 at a 0.5 step — the 10 m wind's own numbers — covers
# everything but a typhoon core, which clamps.
QUALITY_VAPOUR_FLUX = TemperatureCodebook(minimum=-63.5, maximum=63.5, step=0.5, name="vapour flux")
COMPACT_VAPOUR_FLUX = TemperatureCodebook(minimum=-63.5, maximum=63.5, step=1.0, name="vapour flux")
# Vertical velocity ω in Pa/s, symmetric like the wind components: synoptic
# ascent is -0.5 to -2, so 0.05 Pa/s gives that range forty codes, and
# ±6.35 keeps a convective core distinct from the ambient before the rare
# grid-point storm past it clamps.
QUALITY_VERTICAL_VELOCITY = TemperatureCodebook(minimum=-6.35, maximum=6.35, step=0.05, name="vvel")
COMPACT_VERTICAL_VELOCITY = TemperatureCodebook(minimum=-6.35, maximum=6.35, step=0.1, name="vvel")
# Equivalent potential temperature: the temperature's 0.5 K step over a
# 127 K window placed per level (xuebuild/variables.py).
_THETA_E_OFFSETS: dict[int, float] = {
    1000: 235.0,
    975: 234.0,
    950: 233.0,
    925: 232.0,
    900: 231.0,
    850: 230.0,
    800: 232.0,
    750: 234.0,
    700: 235.0,
    650: 246.0,
    600: 242.0,
    550: 246.0,
    500: 250.0,
    450: 258.0,
    400: 265.0,
    350: 268.0,
    300: 285.0,
    250: 295.0,
    200: 305.0,
    150: 305.0,
    100: 340.0,
}


def _theta_e_codebook(level_hpa: int, *, compact: bool) -> TemperatureCodebook:
    offset = _THETA_E_OFFSETS[level_hpa]
    return TemperatureCodebook(
        minimum=offset,
        maximum=offset + 127.0,
        step=1.0 if compact else 0.5,
        name=isobaric_variable_id("thetae", level_hpa),
    )


# Clear-air turbulence as an EDR in m^(2/3)/s: severe starts near 0.45, so
# 0–0.635 at 0.005 (127 codes) keeps every intensity threshold on a code and
# clamps only past anything an aircraft reports; the floor is also what the
# polar rows the index is not computed on are written as. Compact doubles the
# step over 0.64, the nearest top its step divides.
QUALITY_CAT = TemperatureCodebook(minimum=0.0, maximum=0.635, step=0.005, name="cat")
COMPACT_CAT = TemperatureCodebook(minimum=0.0, maximum=0.64, step=0.01, name="cat")


# The EFAS river fields (``RIVER_VARIABLE_IDS``). The
# discharge spans six orders of magnitude on one plane — a 50 km² headwater
# carries a few m³/s, the Danube's mouth ten thousand — so it takes the log
# codebook: 0.1 m³/s is the trace, 10 m³/s the knee (a step of about
# 0.4 m³/s below it, under 4 % of the value above it) and 100 000 m³/s the
# top. The upstream area the same way in km²: 1 km² trace, 100 km² knee,
# 10 million km² top (the largest European basin is under a million). The
# return-period class is a class codebook — the value is the class, the
# same book in every profile, as for the precipitation type — whose code 0
# is "not evaluated" (the series' fill, as on the soil layers) and 1–5 the
# classes from below the 1.5-year level to at or above the 20-year one. The
# compact profile halves the log books' code space, as for the
# precipitation rate.
QUALITY_DISCHARGE = PrecipitationCodebook(trace=0.1, scale=10.0, maximum=100000.0, name="dis06")
COMPACT_DISCHARGE = PrecipitationCodebook(
    trace=0.1, scale=10.0, maximum=100000.0, maximum_code=125, overflow_code=126, nodata_code=127, name="dis06"
)
RETURN_PERIOD_CLASS = TemperatureCodebook(minimum=0.0, maximum=5.0, step=1.0, name="disrp")
QUALITY_UPSTREAM = PrecipitationCodebook(trace=1.0, scale=100.0, maximum=10000000.0, name="upstream")
COMPACT_UPSTREAM = PrecipitationCodebook(
    trace=1.0, scale=100.0, maximum=10000000.0, maximum_code=125, overflow_code=126, nodata_code=127, name="upstream"
)
QUALITY_RIVER = {"dis06": QUALITY_DISCHARGE, "disrp": RETURN_PERIOD_CLASS, "upstream": QUALITY_UPSTREAM}
COMPACT_RIVER = {"dis06": COMPACT_DISCHARGE, "disrp": RETURN_PERIOD_CLASS, "upstream": COMPACT_UPSTREAM}
assert tuple(QUALITY_RIVER) == RIVER_VARIABLE_IDS == tuple(COMPACT_RIVER)


def _isobaric_codebooks(*, compact: bool) -> dict[str, TemperatureCodebook]:
    books: dict[str, TemperatureCodebook] = {}
    for level in ISOBARIC_LEVELS_HPA:
        books[isobaric_variable_id("tmp", level)] = _isobaric_temperature_codebook(level, compact=compact)
        books[isobaric_variable_id("rh", level)] = COMPACT_HUMIDITY if compact else QUALITY_HUMIDITY
        books[isobaric_variable_id("spfh", level)] = _specific_humidity_codebook(level, compact=compact)
        for family in ("ugrd", "vgrd"):
            books[isobaric_variable_id(family, level)] = COMPACT_ISOBARIC_WIND if compact else QUALITY_ISOBARIC_WIND
        for family in ("uqflx", "vqflx"):
            books[isobaric_variable_id(family, level)] = COMPACT_VAPOUR_FLUX if compact else QUALITY_VAPOUR_FLUX
        books[isobaric_variable_id("vvel", level)] = COMPACT_VERTICAL_VELOCITY if compact else QUALITY_VERTICAL_VELOCITY
        books[isobaric_variable_id("thetae", level)] = _theta_e_codebook(level, compact=compact)
    for level in STRATOSPHERE_LEVELS_HPA:
        books[isobaric_variable_id("tmp", level)] = _isobaric_temperature_codebook(level, compact=compact)
        for family in ("ugrd", "vgrd"):
            books[isobaric_variable_id(family, level)] = COMPACT_ISOBARIC_WIND if compact else QUALITY_ISOBARIC_WIND
    for level in CAT_LEVELS_HPA:
        books[isobaric_variable_id("cat", level)] = COMPACT_CAT if compact else QUALITY_CAT
    for level in RELV_LEVELS_HPA:
        books[isobaric_variable_id("relv", level)] = COMPACT_VORTICITY if compact else QUALITY_VORTICITY
    return books


QUALITY_ISOBARIC = _isobaric_codebooks(compact=False)
COMPACT_ISOBARIC = _isobaric_codebooks(compact=True)
ISOBARIC_VARIABLE_IDS: tuple[str, ...] = tuple(QUALITY_ISOBARIC)

# The surface diagnostics, in the order the shell's rail lists them
# (``web/src/data/registry.ts`` carries the list).
SURFACE_VARIABLE_IDS: tuple[str, ...] = (
    "gust",
    "tcdc",
    "cape",
    "cin",
    "vis",
    "dpt2m",
    "rh2m",
    "aptmp2m",
    "lcdc",
    "mcdc",
    "hcdc",
    "pwat",
    "hpbl",
    "ptype",
    "cpofp",
    "fzlvl",
)

PROFILES: dict[str, dict[str, TemperatureCodebook | PrecipitationCodebook]] = {
    "quality": {
        "tmp2m": QUALITY_TEMPERATURE,
        "prate": QUALITY_PRECIPITATION,
        "ugrd10m": QUALITY_WIND,
        "vgrd10m": QUALITY_WIND,
        "ugrd80m": QUALITY_WIND,
        "vgrd80m": QUALITY_WIND,
        "ugrd100m": QUALITY_WIND,
        "vgrd100m": QUALITY_WIND,
        "dswrf": QUALITY_FLUX,
        "cref": QUALITY_REFLECTIVITY,
        "rqi": RADAR_QUALITY,
        **QUALITY_REFLECTIVITY_VOLUME,
        **QUALITY_CLOUD_WATER_VOLUME,
        "gust": QUALITY_GUST,
        "tcdc": QUALITY_CLOUD,
        "cape": QUALITY_CAPE,
        "cin": QUALITY_CIN,
        "vis": QUALITY_VISIBILITY,
        "dpt2m": QUALITY_DEW_POINT,
        "rh2m": QUALITY_HUMIDITY,
        "aptmp2m": QUALITY_APPARENT,
        "tmpa2m": QUALITY_ANOMALY,
        "pwat": QUALITY_PWAT,
        "hpbl": QUALITY_PBL,
        "orog": QUALITY_OROGRAPHY,
        "ptype": PTYPE,
        "cpofp": QUALITY_CPOFP,
        "ptypeec": PTYPE_ECMWF,
        "fzlvl": QUALITY_FREEZING_LEVEL,
        "aurora": QUALITY_AURORA,
        **QUALITY_CLOUD_LAYER,
        **QUALITY_OCEAN,
        **QUALITY_WAVE_PARTITIONS,
        **QUALITY_SOIL,
        **QUALITY_SATELLITE,
        **QUALITY_AEROSOL,
        "dustsfc": QUALITY_DUST_SURFACE,
        **QUALITY_SMOKE_DUST,
        **QUALITY_RIVER,
        **QUALITY_PRESSURE,
        **QUALITY_ISOBARIC,
    },
    "compact": {
        "tmp2m": COMPACT_TEMPERATURE,
        "prate": COMPACT_PRECIPITATION,
        "ugrd10m": COMPACT_WIND,
        "vgrd10m": COMPACT_WIND,
        "ugrd80m": COMPACT_WIND,
        "vgrd80m": COMPACT_WIND,
        "ugrd100m": COMPACT_WIND,
        "vgrd100m": COMPACT_WIND,
        "dswrf": COMPACT_FLUX,
        "cref": COMPACT_REFLECTIVITY,
        "rqi": RADAR_QUALITY,
        **COMPACT_REFLECTIVITY_VOLUME,
        **COMPACT_CLOUD_WATER_VOLUME,
        "gust": COMPACT_GUST,
        "tcdc": COMPACT_CLOUD,
        "cape": COMPACT_CAPE,
        "cin": COMPACT_CIN,
        "vis": COMPACT_VISIBILITY,
        "dpt2m": COMPACT_DEW_POINT,
        "rh2m": COMPACT_HUMIDITY,
        "aptmp2m": COMPACT_APPARENT,
        "tmpa2m": COMPACT_ANOMALY,
        "pwat": COMPACT_PWAT,
        "hpbl": COMPACT_PBL,
        "orog": COMPACT_OROGRAPHY,
        "ptype": PTYPE,
        "cpofp": COMPACT_CPOFP,
        "ptypeec": PTYPE_ECMWF,
        "fzlvl": COMPACT_FREEZING_LEVEL,
        "aurora": COMPACT_AURORA,
        **COMPACT_CLOUD_LAYER,
        **COMPACT_OCEAN,
        **COMPACT_WAVE_PARTITIONS,
        **COMPACT_SOIL,
        **COMPACT_SATELLITE,
        **COMPACT_AEROSOL,
        "dustsfc": COMPACT_DUST_SURFACE,
        **COMPACT_SMOKE_DUST,
        **COMPACT_RIVER,
        **COMPACT_PRESSURE,
        **COMPACT_ISOBARIC,
    },
    # The production default: temperature keeps the 0.5°C step
    # (0.25°C error budget), while
    # precipitation drops to the 128-level codebook — halving its symbol
    # count cuts the prate bundle by roughly 13% for a codebook step that
    # stays well inside the palette's visual resolution.
    # Relative humidity is the noisiest field published — small-scale
    # structure at every level — and a 0.5 % step costs ~570 KB a frame on
    # the real 850 hPa plane against ~450 KB at 1 %, for a precision no
    # moisture chart reads. Balanced takes the compact (1 %) codebook there,
    # on every isobaric surface and at 2 m,
    # for total cloud cover, the same kind of field on the same scale, and
    # for sea ice cover, which is read in tenths.
    "balanced": {
        "tmp2m": QUALITY_TEMPERATURE,
        "prate": COMPACT_PRECIPITATION,
        "ugrd10m": QUALITY_WIND,
        "vgrd10m": QUALITY_WIND,
        "ugrd80m": QUALITY_WIND,
        "vgrd80m": QUALITY_WIND,
        "ugrd100m": QUALITY_WIND,
        "vgrd100m": QUALITY_WIND,
        "dswrf": QUALITY_FLUX,
        "cref": QUALITY_REFLECTIVITY,
        "rqi": RADAR_QUALITY,
        **QUALITY_REFLECTIVITY_VOLUME,
        **QUALITY_CLOUD_WATER_VOLUME,
        "gust": QUALITY_GUST,
        "tcdc": COMPACT_CLOUD,
        "cape": QUALITY_CAPE,
        "cin": QUALITY_CIN,
        "vis": QUALITY_VISIBILITY,
        "dpt2m": QUALITY_DEW_POINT,
        "rh2m": COMPACT_HUMIDITY,
        "aptmp2m": QUALITY_APPARENT,
        "tmpa2m": QUALITY_ANOMALY,
        "pwat": QUALITY_PWAT,
        "hpbl": QUALITY_PBL,
        "orog": QUALITY_OROGRAPHY,
        "ptype": PTYPE,
        "cpofp": QUALITY_CPOFP,
        "ptypeec": PTYPE_ECMWF,
        "fzlvl": QUALITY_FREEZING_LEVEL,
        "aurora": COMPACT_AURORA,
        **COMPACT_CLOUD_LAYER,
        **QUALITY_OCEAN,
        "icec": COMPACT_ICE_COVER,
        **QUALITY_WAVE_PARTITIONS,
        **QUALITY_SOIL,
        **QUALITY_SATELLITE,
        **QUALITY_AEROSOL,
        "dustsfc": QUALITY_DUST_SURFACE,
        **QUALITY_SMOKE_DUST,
        **QUALITY_RIVER,
        **QUALITY_PRESSURE,
        **QUALITY_ISOBARIC,
        **{variable_id: COMPACT_HUMIDITY for variable_id in QUALITY_ISOBARIC if variable_id.startswith("rh")},
    },
}

# The ensemble products (CMA GRAPES GEPS, variables.py). A quartile is the
# quantity itself, so it takes the quantity's codebook in every profile —
# the rate's quartiles the rate's. A spread is a departure from the mean in
# the quantity's unit, small beside the quantity's own range: the sea-level
# pressure's at 0.1 hPa to 25 hPa and the 500 hPa height's at 1 m to 250 m,
# both past any spread a 31-member global ensemble shows, clamped above
# like the quantity's own codebook; ECMWF's 850 hPa temperature's at
# 0.05 °C to 12.5 °C, past the 5 °C its 51 members reach at ten days. A probability is a percentage of the
# members at half a percent, finer than one member in 31. Neither has a
# coarser profile to trade: the same codebook everywhere.
SPREAD_CODEBOOKS: dict[str, TemperatureCodebook] = {
    ensemble_spread_id("prmsl"): TemperatureCodebook(minimum=0.0, maximum=25.0, step=0.1, name="prmslsd"),
    ensemble_spread_id("hgt500"): TemperatureCodebook(minimum=0.0, maximum=250.0, step=1.0, name="hgt500sd"),
    ensemble_spread_id("tmp850"): TemperatureCodebook(minimum=0.0, maximum=12.5, step=0.05, name="tmp850sd"),
}
assert set(SPREAD_CODEBOOKS) == {
    ensemble_spread_id(base_id) for base_id in (*ENSEMBLE_MEAN_FIELDS, *ECMWF_SPREAD_FIELDS)
}
PROBABILITY = TemperatureCodebook(minimum=0.0, maximum=100.0, step=0.5, name="probability")

for _books in PROFILES.values():
    for _base_id in (*ENSEMBLE_PERCENTILE_FIELDS, "prate"):
        for _percentile in ENSEMBLE_QUARTILES:
            _books[ensemble_quartile_id(_base_id, _percentile)] = _books[_base_id]
    _books.update(SPREAD_CODEBOOKS)
    for _threshold in ENSEMBLE_PROBABILITY_THRESHOLDS_MM:
        _books[ensemble_probability_id(_threshold)] = PROBABILITY
del _books, _base_id, _percentile, _threshold

# The series store's codebooks (docs/zarr-profile.md, "Series store"): a
# pinned point's chart and the point API read a cell's series, where a byte
# step shows as a staircase, so the variables a point is read for most take
# sixteen-bit codes there — map stores, containers and tiers keep the
# profile's byte codebooks, and a column store takes a surface field's codes
# from its series store where that one is widened. One codebook per variable,
# whatever the profile: a series store has no smaller sibling to trade
# precision against. Ranges are the map codebooks' widened to hold every
# observed extreme; the rate is linear here (0.01 mm/h to 655 mm/h, past any
# hourly record) where its byte codebook is logarithmic. The nodata code is
# 65535 throughout, which is what makes each of them uint16 (`code_dtype`).
SERIES_CODEBOOK_TABLE: dict[str, TemperatureCodebook] = {
    "tmp2m": TemperatureCodebook(minimum=-90.0, maximum=60.0, step=0.1, nodata_code=0xFFFF, name="tmp2m series"),
    "dpt2m": TemperatureCodebook(minimum=-90.0, maximum=60.0, step=0.1, nodata_code=0xFFFF, name="dpt2m series"),
    "prmsl": TemperatureCodebook(minimum=850.0, maximum=1100.0, step=0.1, nodata_code=0xFFFF, name="prmsl series"),
    "ugrd10m": TemperatureCodebook(minimum=-100.0, maximum=100.0, step=0.1, nodata_code=0xFFFF, name="ugrd10m series"),
    "vgrd10m": TemperatureCodebook(minimum=-100.0, maximum=100.0, step=0.1, nodata_code=0xFFFF, name="vgrd10m series"),
    "prate": TemperatureCodebook(minimum=0.0, maximum=655.0, step=0.01, nodata_code=0xFFFF, name="prate series"),
    "dswrf": TemperatureCodebook(minimum=0.0, maximum=1500.0, step=1.0, nodata_code=0xFFFF, name="dswrf series"),
}
assert all(
    codebook.dtype == np.uint16 and codebook.maximum_code < codebook.nodata_code
    for codebook in SERIES_CODEBOOK_TABLE.values()
)
# The series codebooks the registry carries, and so the variables a series
# store widens. A build through either encoder must write the same bytes, so
# a codebook enters here only with a wheel that writes it.
SERIES_CODEBOOKS: dict[str, TemperatureCodebook] = dict(SERIES_CODEBOOK_TABLE)


def codebook_from_metadata(
    quantization: dict[str, object], *, name: str = "codebook"
) -> TemperatureCodebook | PrecipitationCodebook:
    """The codebook a variable's ``quantization`` block describes (the
    inverse of ``metadata()``), for a reader that has a bundle's or a
    store's metadata and no profile table: the block is self-describing, so
    a codebook added later decodes without this module knowing its name.
    Refuses a block whose code range does not follow from its own
    parameters, since then it does not say one thing."""

    def number(key: str) -> float:
        value = quantization.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ConversionError(f"{name} quantization {key} must be a finite number")
        return float(value)

    # Any code a uint16 array can hold: a series codebook's run to 65535.
    # Whether the codes fit the array or container they sit in is for the
    # reader of that array to check, where the width is known.
    def code(key: str) -> int:
        value = quantization.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 0xFFFF:
            raise ConversionError(f"{name} quantization {key} must be a code from 0 to 65535")
        return value

    kind = quantization.get("type")
    if kind == "linear":
        step = number("scale")
        if step <= 0 or code("minimumCode") != 0:
            raise ConversionError(f"{name} linear quantization needs a positive scale and minimumCode 0")
        offset = number("offset")
        maximum_code = code("maximumCode")
        codebook = TemperatureCodebook(
            minimum=offset, maximum=offset + maximum_code * step, step=step, nodata_code=code("nodataCode"), name=name
        )
        if codebook.maximum_code != maximum_code or codebook.nodata_code <= maximum_code:
            raise ConversionError(f"{name} linear quantization code range is inconsistent")
        return codebook
    if kind == "log1p":
        if code("minimumCode") != 1 or code("zeroCode") != 0:
            raise ConversionError(f"{name} log1p quantization needs zeroCode 0 and minimumCode 1")
        codebook = PrecipitationCodebook(
            trace=number("trace"),
            scale=number("scale"),
            maximum=number("maximum"),
            maximum_code=code("maximumCode"),
            overflow_code=code("overflowCode"),
            nodata_code=code("nodataCode"),
            name=name,
        )
        if (
            not 0 < codebook.trace < codebook.maximum
            or codebook.scale <= 0
            or not (1 < codebook.maximum_code < codebook.overflow_code < codebook.nodata_code)
        ):
            raise ConversionError(f"{name} log1p quantization parameters are inconsistent")
        return codebook
    raise ConversionError(f"{name} quantization type {kind!r} is not one this reader decodes")
