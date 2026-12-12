import { type ChartRamp, chartRow, TEMPERATURE_ANOMALY_CHART_MAX } from "../data/charts";
import { identityForBundleId, type VariableIdentity } from "../data/identity";
import {
  CAPE_CHART_MAX,
  CAT_CLASSES,
  CIN_CHART_RANGE,
  CLOUD_WATER_CHART_MAX,
  DEW_POINT_CHART_RANGE,
  DISRP_CLASSES,
  GUST_SPEED_MAX,
  ICE_THICKNESS_CHART_MAX,
  isobaricRange,
  OMEGA_PALETTE_MAX,
  PBL_CHART_MAX,
  PTYPE_CLASSES,
  PTYPE_ECMWF_CLASSES,
  PWAT_CHART_MAX,
  SOIL_MOISTURE_CHART_MAX,
  spreadChartMax,
  TEMPERATURE_SPREAD_CHART_MAX,
  temperaturePaletteDomain,
  thetaEPaletteDomain,
  VISIBILITY_CHART_MAX,
  VORTICITY_CHART_MAX,
  WAVE_HEIGHT_CHART_MAX,
  WAVE_PERIOD_CHART_MAX,
} from "../data/levels";
import type { BundleVariable, LinearQuantization, LogQuantization } from "../data/manifest";
import type { Sampling } from "../data/variables";

/**
 * Color ramps in physical units. The shader samples them per pixel, so the
 * decoded planes stay single-channel and coloring is a pure GPU concern.
 */
type Stop = [value: number, r: number, g: number, b: number, a: number];

const TEMPERATURE_STOPS: Stop[] = [
  [-60, 39, 25, 89, 255],
  [-50, 49, 54, 149, 255],
  [-40, 55, 103, 190, 255],
  [-30, 65, 155, 201, 255],
  [-20, 111, 201, 183, 255],
  [-10, 181, 226, 174, 255],
  [0, 238, 239, 179, 255],
  [10, 254, 217, 118, 255],
  [20, 253, 153, 66, 255],
  [30, 230, 85, 48, 255],
  [40, 179, 32, 55, 255],
  [50, 112, 20, 65, 255],
];

// The top of the ramp deepens through violet instead of washing out to
// near-white, and extends to the codebook's 128 mm/h ceiling so extreme
// cells keep their own gradation rather than sharing one color above 50.
// The low end (<= 2 mm/h) climbs from nearly transparent to opaque, which is
// what makes drizzle legible over the dark theme's basemap. One ramp serves
// both themes, so on the light theme's white ground those same faint blues
// read weaker than they do on a slate — a known trade, taken so a value is
// the same color in both themes rather than two palettes drifting apart.
const PRECIPITATION_STOPS: Stop[] = [
  [0, 8, 19, 28, 0],
  [0.05, 64, 131, 183, 70],
  [0.1, 82, 157, 205, 120],
  [0.5, 96, 186, 219, 175],
  [1, 90, 210, 200, 205],
  [2, 111, 219, 158, 225],
  [5, 213, 225, 101, 235],
  [10, 255, 190, 75, 245],
  [20, 245, 112, 72, 250],
  [30, 205, 61, 98, 255],
  [40, 155, 46, 133, 255],
  [50, 118, 37, 138, 255],
  [80, 84, 28, 125, 255],
  [128, 48, 14, 84, 255],
];

// Solar radiation ramp: night stays transparent so
// the terminator reads as the basemap fading through, then an inferno-like
// progression — deep violet dawn light through orange to near-white noon
// glare at the 1270 W/m² codebook ceiling. Values are W/m².
const SOLAR_STOPS: Stop[] = [
  [0, 12, 8, 34, 0],
  [30, 36, 15, 82, 80],
  [100, 84, 21, 110, 140],
  [200, 130, 37, 108, 180],
  [350, 180, 54, 92, 210],
  [500, 222, 81, 65, 230],
  [650, 246, 118, 34, 242],
  [800, 252, 163, 27, 250],
  [950, 250, 208, 58, 255],
  [1100, 252, 240, 130, 255],
  [1270, 255, 253, 210, 255],
];

// Radar composite reflectivity, in the dBZ classes a Chinese (and US) radar
// mosaic is read in: cyan and blue drizzle, green light rain, yellow through
// red for the convective core, magenta and violet for hail-sized echoes.
// The classes are interpolated rather than stepped because the shader
// reconstructs the code field bicubically and blends two frames before the
// lookup — hard class edges would shimmer as codes cross them. Alpha rises
// from nothing at 0 dBZ, which is both "no echo" and "outside radar
// coverage": a mosaic covers only the land its network watches, and the
// codebook has no separate value for the difference.
const REFLECTIVITY_STOPS: Stop[] = [
  [0, 0, 236, 236, 0],
  [5, 0, 236, 236, 70],
  [10, 1, 160, 246, 130],
  [15, 0, 80, 236, 185],
  [20, 0, 216, 96, 220],
  [25, 0, 200, 0, 235],
  [30, 0, 144, 0, 245],
  [35, 255, 255, 0, 255],
  [40, 231, 192, 0, 255],
  [45, 255, 144, 0, 255],
  [50, 255, 0, 0, 255],
  [55, 214, 0, 0, 255],
  [60, 192, 0, 0, 255],
  [65, 255, 0, 240, 255],
  [70, 150, 0, 180, 255],
  [80, 240, 233, 255, 255],
];

// The satellite infrared window, brightness temperature in the file's
// kelvin: the inverted grey scale every infrared picture is drawn in —
// warm sea and land dark, cloud brighter the colder its top — with the
// cold tops enhanced in colour the way the common convective IR products
// (and Windy's "Infra+") do it: the colour starts near -30 °C and runs
// light blue, blue, green, yellow, orange, red, purple and finally white
// at the coldest overshooting tops near -90 °C, so a reader tells a
// -50 °C anvil from a -75 °C core at a glance. Alpha rises from nothing
// at the codebook bottom, 180 K, which is also what the cells outside the
// disk carry; the warm end stays short of black and fully opaque, so the
// picture reads as a picture and the coastline drawn over it still shows.
// The stops are the shell's own, not another product's table.
const BRIGHTNESS_TEMPERATURE_STOPS: Stop[] = [
  [180, 255, 255, 255, 0],
  [181.5, 255, 255, 255, 255],
  [183.15, 250, 250, 255, 255],
  [188.15, 215, 170, 245, 255],
  [193.15, 140, 40, 200, 255],
  [198.15, 190, 20, 90, 255],
  [203.15, 225, 30, 30, 255],
  [208.15, 255, 100, 0, 255],
  [213.15, 255, 170, 0, 255],
  [218.15, 250, 235, 40, 255],
  [223.15, 70, 200, 70, 255],
  [228.15, 40, 150, 110, 255],
  [233.15, 40, 110, 230, 255],
  [238.15, 100, 180, 240, 255],
  [243.15, 190, 225, 240, 255],
  [246.15, 236, 236, 236, 255],
  [258.15, 205, 205, 205, 255],
  [273.15, 155, 155, 155, 255],
  [288.15, 100, 100, 100, 255],
  [300.15, 56, 56, 56, 255],
  [315.15, 32, 32, 32, 255],
  [332, 14, 14, 14, 255],
];

// The 3.9 µm shortwave window, in the file's kelvin: the infrared
// window's inverted grey for everything a cloud or the ground can be —
// cold tops light, warm ground dark — and then, past the 310 K a sunlit
// desert can still reach, the colours of heat: dark red, orange, yellow,
// white where the sensor nears saturation, so a burning pixel is the one
// bright point on a dark ground. No enhancement of cold tops: by day this
// channel carries reflected sunlight and its cloud temperatures are not
// the 10.4 µm picture's. Alpha rises from nothing at the 180 K fill.
const SHORTWAVE_WINDOW_STOPS: Stop[] = [
  [180, 255, 255, 255, 0],
  [181.5, 235, 235, 235, 255],
  [213.15, 225, 225, 225, 255],
  [253.15, 175, 175, 175, 255],
  [273.15, 120, 120, 120, 255],
  [293.15, 60, 60, 60, 255],
  [305.15, 28, 28, 28, 255],
  [312, 110, 18, 10, 255],
  [320, 205, 45, 10, 255],
  [330, 255, 120, 0, 255],
  [345, 255, 200, 30, 255],
  [365, 255, 245, 160, 255],
  [400, 255, 255, 255, 255],
];

// The DEBRA dust confidence, in [0, 1], and the ZHOUYE confidence built
// on it, which reads on the same ramp: nothing under 0.1, where the
// combined factor is noise, then the yellow the operational product paints
// dust in — a translucent pale straw at the first evidence, the saturated
// golden yellow of a confident plume, orange where the tests all agree —
// with the alpha rising to opaque, so a plume reads as a plume and clear
// sky is the map beneath. Code 0 is no data (outside the disk, an input
// the slot lacked, land with no emissivity staged) and never reaches the
// ramp: the shell erodes it (`floorIsNoData`).
const DUST_CONFIDENCE_STOPS: Stop[] = [
  [0, 255, 240, 170, 0],
  [0.1, 255, 240, 170, 0],
  [0.2, 255, 234, 150, 120],
  [0.3, 255, 226, 122, 175],
  [0.45, 255, 200, 70, 215],
  [0.6, 255, 176, 0, 240],
  [0.8, 255, 130, 0, 255],
  [1, 255, 106, 0, 255],
];

/** Aurora visibility probability, 0–100 %: the auroral green through the
 * cyan of a bright substorm to the violet of a strong one, and fully
 * transparent at zero — a probability field is mostly zero, and painting
 * the quiet sky would hide the map under it. The first stop above zero
 * lifts slowly so a ten-percent night reads as a trace rather than a
 * wash. */
const AURORA_STOPS: Stop[] = [
  [0, 0, 0, 0, 0],
  [5, 30, 120, 70, 60],
  [15, 30, 190, 120, 130],
  [30, 40, 220, 200, 175],
  [50, 90, 230, 180, 205],
  [70, 160, 130, 235, 225],
  [85, 210, 90, 235, 245],
  [100, 255, 255, 255, 255],
];

// The pressure family shares one ramp, given in fractions of the level's own
// codebook range rather than absolute values: a fill under contour lines is
// read as "low here, high there", and every level would otherwise need its
// own table of metres. Low-saturation on purpose — the lines are the
// subject, and the fill is composited beneath them at partial alpha, so a
// vivid ramp would compete with them for the eye. Cool for troughs and lows,
// warm for ridges and highs, the way a filled height chart is conventionally
// coloured.
const PRESSURE_UNIT_STOPS: Stop[] = [
  [0.0, 52, 66, 120, 255],
  [0.2, 62, 104, 148, 255],
  [0.4, 82, 142, 150, 255],
  [0.55, 128, 166, 136, 255],
  [0.7, 186, 172, 116, 255],
  [0.85, 196, 132, 100, 255],
  [1.0, 168, 82, 92, 255],
];

/** The pressure ramp mapped onto one variable's own codebook range. */
function pressureStops(quantization: LinearQuantization): Stop[] {
  const low = quantization.offset;
  const high = quantization.offset + quantization.scale * quantization.maximumCode;
  return PRESSURE_UNIT_STOPS.map(([unit, r, g, b, a]) => [low + unit * (high - low), r, g, b, a] as Stop);
}

/** A ramp given over one range, laid over another: the stop values move
 * linearly, the colours stay. */
function remapStops(stops: Stop[], from: readonly [number, number], to: readonly [number, number]): Stop[] {
  const scale = (to[1] - to[0]) / (from[1] - from[0]);
  return stops.map(([value, r, g, b, a]) => [to[0] + (value - from[0]) * scale, r, g, b, a] as Stop);
}

// Relative humidity, the way a moisture chart is read: dry air in the browns
// of bare ground, the middle in paper tones, saturated air in greens deepening
// to blue past 90 %, where cloud and rain live. The field covers everything —
// there is no "nothing here" — but it is drawn as a light wash rather than a
// coat: the colours are kept pale and unsaturated, and the transparency runs
// from under half where dry to three quarters at saturation, so the map's
// coastlines and names stay legible under it and the pressure lines drawn
// over it (one ink per theme) keep their contrast against a ground the
// theme's slate or paper still shows through. On the dark theme it takes
// the precipitation slate (main.ts) so a wash this light has a ground.
const HUMIDITY_STOPS: Stop[] = [
  [0, 150, 104, 58, 110],
  [20, 192, 150, 100, 110],
  [40, 222, 206, 165, 110],
  [55, 232, 232, 210, 115],
  [70, 186, 220, 186, 140],
  [80, 130, 196, 165, 160],
  [90, 88, 162, 176, 180],
  [100, 60, 116, 176, 195],
];

// Specific humidity in fractions of the level's codebook ceiling: dry air is
// transparent (the map reads through as it does under precipitation), and
// the moist end runs pale green through teal to a deep blue.
const SPECIFIC_HUMIDITY_UNIT_STOPS: Stop[] = [
  [0.0, 200, 220, 200, 0],
  [0.08, 190, 222, 170, 120],
  [0.2, 140, 204, 140, 180],
  [0.35, 90, 184, 150, 215],
  [0.5, 60, 150, 170, 235],
  [0.7, 50, 104, 176, 245],
  [1.0, 56, 48, 140, 255],
];

// Water vapour flux magnitude, g·cm⁻¹·hPa⁻¹·s⁻¹. Nothing below 2 — dry or
// calm air is the map — then greens into teal, blue and violet for the
// conveyor belts a rainstorm feeds on (20–40 is strong transport). The
// transparency climbs slowly through the background flux (5–10 is most of
// an ocean) and only firms up past 15, so the belts stand out of the map
// instead of out of a green veil.
const VAPOUR_FLUX_STOPS: Stop[] = [
  [0, 160, 210, 170, 0],
  [2, 160, 210, 170, 0],
  [5, 130, 200, 140, 50],
  [10, 90, 186, 150, 120],
  [15, 70, 164, 176, 170],
  [20, 60, 132, 196, 210],
  [30, 72, 96, 200, 245],
  [40, 110, 70, 190, 252],
  [50, 140, 50, 170, 255],
];

// Wind speed ramp for the GPU particle layer: the
// familiar blue -> teal -> green -> yellow -> orange -> red -> violet
// progression (earth.nullschool / Windy convention). Values are m/s.
export const WIND_SPEED_MAX = 40;
const WIND_SPEED_STOPS: Stop[] = [
  [0, 110, 124, 195, 255],
  [5, 82, 157, 191, 255],
  [10, 92, 190, 140, 255],
  [15, 191, 205, 92, 255],
  [20, 235, 167, 74, 255],
  [25, 238, 112, 66, 255],
  [30, 212, 60, 87, 255],
  [35, 170, 51, 133, 255],
  [40, 129, 55, 168, 255],
];

// Total cloud cover: clear sky is the map, and cover is a grey veil that
// thickens with the fraction — the alpha carries the reading, the colour
// barely moves. One neutral grey rather than white on purpose: a white veil
// vanishes on the light theme's paper, and a light grey reads as cloud on
// the dark slate and as overcast on paper alike. Values are percent.
const CLOUD_STOPS: Stop[] = [
  [0, 170, 178, 190, 0],
  [10, 172, 180, 192, 40],
  [25, 176, 184, 196, 95],
  [50, 184, 191, 202, 160],
  [75, 192, 198, 208, 205],
  [90, 200, 206, 215, 232],
  [100, 208, 213, 221, 245],
];

// Cloud water mixing ratio, g/kg: grey-white turning bright white, clear
// at zero. The volume layer lights the cloud itself (volume.ts); this ramp
// is the legend's and a vertical section's, where a faint wisp has to stay
// visible against the section's pale panel, hence the grey low end.
const CLOUD_WATER_STOPS: Stop[] = [
  [0, 196, 202, 210, 0],
  [0.05, 190, 197, 207, 150],
  [0.3, 214, 219, 227, 215],
  [1, 238, 241, 245, 245],
  [CLOUD_WATER_CHART_MAX, 255, 255, 255, 255],
];

// CAPE, in the classes a severe-weather chart draws: nothing under 100 J/kg
// (stable air is the map), pale straw through yellow for the marginal
// hundreds, amber and orange past 1000, red at 2000, crimson at 3000 and
// violet for the extreme — the SPC / Windy progression, so a reader who
// knows one reads the other. Saturates at 5000; the codebook runs on to
// 6350 so a probe still tells 5500 from 6000. Values are J/kg.
export const CAPE_STOPS: Stop[] = [
  [0, 250, 240, 180, 0],
  [100, 250, 240, 180, 60],
  [250, 240, 228, 120, 120],
  [500, 232, 208, 80, 170],
  [1000, 240, 170, 50, 210],
  [1500, 240, 128, 40, 230],
  [2000, 226, 80, 40, 245],
  [3000, 190, 30, 60, 252],
  [4000, 140, 30, 110, 255],
  [CAPE_CHART_MAX, 90, 30, 130, 255],
];

// Precipitable water in kg/m² — numerically a millimetre of water — as a
// rising moisture ramp: a dry column is nearly the map, the middle thickens
// through teal and blue, and a saturated tropical column deepens to violet
// at the 80 mm chart ceiling. The same reading as the humidity and dew point
// ramps, on the column's own scale. Values are kg/m².
const PWAT_STOPS: Stop[] = [
  [0, 200, 220, 200, 0],
  [5, 190, 222, 180, 70],
  [10, 170, 216, 165, 130],
  [20, 130, 205, 150, 185],
  [30, 90, 190, 160, 215],
  [45, 60, 160, 185, 240],
  [60, 50, 115, 195, 250],
  [PWAT_CHART_MAX, 60, 60, 150, 255],
];

// Convective inhibition in J/kg, one-sided the other way to CAPE: no cap at
// 0 J/kg is the map, and the ramp deepens down to a lifted parcel twice held
// back, through a cool blue that is the opposite side of the CAPE ramp's
// warm core — a violet at the -200 J/kg chart ceiling, past which the
// codebook runs on to -1016 for a probe. Values are J/kg, always <= 0.
const CIN_STOPS: Stop[] = [
  [CIN_CHART_RANGE[0], 90, 30, 130, 255],
  [-150, 70, 55, 165, 250],
  [-100, 55, 95, 190, 235],
  [-60, 70, 140, 205, 210],
  [-30, 120, 185, 215, 160],
  [-10, 180, 220, 225, 60],
  [0, 220, 225, 220, 0],
];

// Planetary boundary layer height in metres, drawn as a terrain ramp: a
// shallow night or winter layer is nearly the map, the mixing layer climbs
// through lowland green and tan, and a deep desert or marine layer runs to
// the brown of high ground at the 4 km chart ceiling. Values are metres.
const PBL_STOPS: Stop[] = [
  [0, 60, 120, 80, 0],
  [200, 90, 150, 90, 90],
  [500, 130, 175, 95, 150],
  [1000, 185, 195, 110, 195],
  [1500, 215, 195, 120, 220],
  [2000, 225, 170, 100, 240],
  [2500, 205, 130, 80, 248],
  [3000, 170, 95, 70, 252],
  [PBL_CHART_MAX, 150, 70, 60, 255],
];

// Orography: a hypsometric ramp, sea level to the high Himalaya, one
// opaque coat. Static, so the same colours read every frame — the ground a
// weather layer sits on rather than a field that changes.
const OROGRAPHY_STOPS: Stop[] = [
  [-430, 30, 60, 130, 255],
  [0, 45, 105, 145, 255],
  [200, 70, 145, 95, 255],
  [600, 130, 180, 90, 255],
  [1200, 200, 200, 120, 255],
  [2000, 205, 175, 105, 255],
  [3000, 165, 125, 85, 255],
  [4500, 135, 100, 80, 255],
  [6000, 205, 205, 205, 255],
  [8968, 255, 255, 255, 255],
];

// Precipitation type as a categorical palette over WMO code table 4.201's
// values: rain blue, freezing rain pink, snow a pale white-blue, ice pellets
// purple, with code 0 (no precipitation) transparent. A discrete field, so
// the stops sit exactly on the class codes; an interpolated code the encoder
// never writes (2, 4, 6, 7) blends between neighbours, which is harmless.
const PTYPE_STOPS: Stop[] = [
  [0, 0, 0, 0, 0],
  ...PTYPE_CLASSES.map(({ code, rgb }) => [code, rgb[0], rgb[1], rgb[2], 255] as Stop),
];

// The percent of the precipitation falling frozen: nothing frozen is no paint,
// then the mix's pink into the snow's blue, the colours the phase chart gives
// the same air (`PHASE_STOPS`).
const FROZEN_PERCENT_STOPS: Stop[] = [
  [0, 250, 176, 226, 0],
  [10, 250, 176, 226, 150],
  [50, 226, 84, 184, 235],
  [90, 110, 110, 240, 245],
  [100, 86, 92, 232, 255],
];

// The probability of a precipitation total past a threshold, percent of
// members: clear under 5 % (one member in twenty is no signal), a pale
// green at a low chance, through yellow and orange at even odds to a deep
// magenta where nearly every member agrees, so the colours read as the
// confidence a forecaster would put in words rather than as a rate.
const PROBABILITY_STOPS: Stop[] = [
  [0, 120, 200, 120, 0],
  [5, 120, 200, 120, 0],
  [10, 120, 200, 120, 110],
  [30, 70, 170, 90, 175],
  [50, 238, 200, 66, 215],
  [70, 236, 122, 44, 235],
  [90, 196, 30, 70, 248],
  [100, 140, 20, 120, 255],
];

// The ensemble spread, from zero to the chart's top as fractions: clear
// where the members agree, a cool grey-blue rising to violet where they
// part, so the spread reads as an absence of confidence, never as the
// quantity it is the spread of. Remapped onto each surface's own top
// (`charts.ts::spreadChartMax`).
const SPREAD_UNIT_STOPS: Stop[] = [
  [0, 150, 170, 200, 0],
  [0.1, 150, 170, 200, 60],
  [0.3, 120, 150, 210, 140],
  [0.55, 120, 110, 220, 195],
  [0.8, 160, 70, 210, 230],
  [1, 200, 40, 170, 250],
];

// The temperature anomaly: eleven colours evenly from the chart's cold end
// to its warm end (`charts.ts::TEMPERATURE_ANOMALY_CHART_MAX`), blue below
// zero, a neutral grey at it and red above, so the sign is the hue and the
// size its depth. Opaque throughout, like the 2 m temperature: a departure
// means something in every cell, the small ones included. One ramp for
// both themes.
const TEMPERATURE_ANOMALY_COLORS: readonly (readonly [number, number, number])[] = [
  [11, 47, 99],
  [27, 85, 153],
  [63, 131, 196],
  [127, 177, 220],
  [188, 213, 234],
  [239, 239, 239],
  [242, 201, 187],
  [232, 154, 133],
  [213, 99, 79],
  [176, 42, 53],
  [111, 15, 34],
];
const TEMPERATURE_ANOMALY_STOPS: Stop[] = TEMPERATURE_ANOMALY_COLORS.map(
  ([r, g, b], index): Stop => [
    -TEMPERATURE_ANOMALY_CHART_MAX +
      (index * 2 * TEMPERATURE_ANOMALY_CHART_MAX) / (TEMPERATURE_ANOMALY_COLORS.length - 1),
    r,
    g,
    b,
    255,
  ],
);

// The 0 °C isotherm's height, metres above sea level: ground-hugging cold in the
// blues, then through the greens of the mid-latitudes to the warm tropics.
const FREEZING_LEVEL_STOPS: Stop[] = [
  [0, 58, 80, 170, 0],
  [100, 58, 80, 170, 150],
  [1000, 70, 150, 210, 200],
  [2500, 96, 200, 170, 215],
  [4000, 225, 205, 100, 225],
  [5000, 240, 130, 70, 235],
  [6000, 190, 50, 80, 245],
];

// ECMWF's precipitation type, stepped on its class codes like NCEP's.
const PTYPE_ECMWF_STOPS: Stop[] = [
  [0, 0, 0, 0, 0],
  ...PTYPE_ECMWF_CLASSES.map(({ code, rgb }) => [code, rgb[0], rgb[1], rgb[2], 255] as Stop),
];

// River discharge, m³/s, on a logarithmic ramp: a stop per half decade,
// so the linear interpolation between stops reads as even steps of the
// logarithm — a light blue for a brook through blue for a river to the
// purple of a great river or a flood, from 1 to 10 000 m³/s. Under 1 m³/s
// the trickle fades rather than vanishes, since a river cell is a river.
// A cell that is not a river is the codebook's zero (0 m³/s) and is
// painted as nothing, so the land between the rivers stays the map.
const DISCHARGE_STOPS: Stop[] = [
  [0, 190, 225, 245, 0],
  [0.1, 190, 225, 245, 90],
  [1, 170, 215, 245, 170],
  [3, 135, 195, 240, 200],
  [10, 95, 170, 235, 225],
  [30, 60, 140, 225, 240],
  [100, 40, 105, 215, 250],
  [300, 45, 75, 200, 255],
  [1000, 75, 55, 190, 255],
  [3000, 110, 45, 180, 255],
  [10000, 135, 30, 160, 255],
];

// The return-period classes (`charts.ts::DISRP_CLASSES`), a stop on each
// class code: the field is drawn cell by cell and never blended between
// classes, so every code that reaches the palette is a class. Code 0 is
// no class (not a river, or not evaluated) and is painted as nothing.
const DISRP_STOPS: Stop[] = [
  [0, 0, 0, 0, 0],
  ...DISRP_CLASSES.map(({ code, rgb, alpha }) => [code, rgb[0], rgb[1], rgb[2], alpha] as Stop),
];

// Upstream area, km², the static map of the network a discharge field
// sits on: a grey ramp, a stop per decade from the 10 km² headwater to a
// 100 000 km² basin, rising in weight and opacity so the trunk rivers
// stand out of the capillaries. A cell that is not a river is the
// codebook's zero (0 km²) and is painted as nothing.
const UPSTREAM_STOPS: Stop[] = [
  [0, 200, 200, 200, 0],
  [1, 200, 200, 200, 60],
  [10, 190, 190, 190, 110],
  [100, 160, 160, 160, 160],
  [1000, 125, 125, 125, 205],
  [10000, 90, 90, 90, 235],
  [100000, 50, 50, 50, 255],
];

// Clear-air turbulence as stepped intensity classes (`charts.ts::CAT_CLASSES`):
// each class edge is two stops at the same value, so every code inside a
// class takes the class's one colour and nil is transparent. The edge sits
// a hair to the side of the threshold its class says is inclusive or not,
// so a code exactly on a threshold falls where ICAO puts it.
function catStops(): Stop[] {
  const first = CAT_CLASSES[0]!;
  const stops: Stop[] = [[0, first.rgb[0], first.rgb[1], first.rgb[2], 0]];
  for (const entry of CAT_CLASSES) {
    const previous = stops[stops.length - 1]!;
    const edge = entry.exclusive ? entry.from + 1e-6 : entry.from - 1e-6;
    stops.push([edge, previous[1], previous[2], previous[3], previous[4]]);
    stops.push([edge, entry.rgb[0], entry.rgb[1], entry.rgb[2], entry.alpha]);
  }
  return stops;
}

// Vertical velocity ω, a diverging ramp about zero: nothing within
// ±0.1 Pa/s, where most of a field sits and the small values are noise,
// ascent (negative ω, the side a rainfall chart shades) in blues deepening
// to violet, descent in a fainter amber to brown — subsidence is the quieter
// half of the story, so it gets the quieter colours. Values are Pa/s; the
// ramp saturates at ±2.5 and the codebook runs on to ±6.35.
const OMEGA_STOPS: Stop[] = [
  [-OMEGA_PALETTE_MAX, 70, 30, 130, 255],
  [-1.5, 60, 70, 180, 250],
  [-1.0, 50, 120, 200, 240],
  [-0.5, 90, 170, 210, 200],
  [-0.25, 150, 205, 220, 120],
  [-0.1, 190, 225, 230, 0],
  [0, 220, 220, 210, 0],
  [0.1, 235, 215, 170, 0],
  [0.25, 232, 195, 130, 110],
  [0.5, 222, 165, 90, 180],
  [1.0, 200, 125, 60, 225],
  [1.5, 170, 90, 45, 240],
  [OMEGA_PALETTE_MAX, 130, 60, 35, 250],
];

// Relative vorticity, a diverging ramp about zero in 10⁻⁵ s⁻¹, coloured the
// way JMA's charts are: cyclonic (positive in the northern hemisphere) in
// warm colours deepening to crimson, anticyclonic in blues deepening to
// navy. Nothing within ±2, where a field is mostly noise, so the map and
// the lines over it read through; the ramp saturates at ±30 and a typhoon
// core's 90 holds the last colour.
const VORTICITY_STOPS: Stop[] = [
  [-VORTICITY_CHART_MAX, 35, 55, 145, 240],
  [-20, 55, 105, 185, 220],
  [-10, 115, 165, 215, 175],
  [-4, 175, 205, 232, 80],
  [-2, 205, 222, 240, 0],
  [0, 230, 230, 230, 0],
  [2, 246, 226, 200, 0],
  [4, 245, 200, 150, 80],
  [10, 240, 150, 90, 180],
  [20, 215, 70, 50, 225],
  [VORTICITY_CHART_MAX, 150, 20, 45, 245],
];

// Equivalent potential temperature in fractions of the level's hundred-kelvin
// window: cold dry air in deep blue, through teal and green, to the yellow,
// orange and red of a warm moist tropical air mass — the way a Chinese
// 850 hPa θse chart is filled, so the energy front reads as the colour edge.
// Opaque: the field covers everything.
const THETA_E_UNIT_STOPS: Stop[] = [
  [0.0, 40, 40, 120, 245],
  [0.15, 50, 90, 170, 245],
  [0.3, 60, 150, 180, 245],
  [0.45, 110, 190, 140, 245],
  [0.6, 200, 215, 100, 245],
  [0.72, 245, 190, 70, 245],
  [0.85, 235, 120, 50, 245],
  [1.0, 170, 30, 50, 245],
];

// 2 m dew point, read as moisture rather than as heat: arid air in the
// browns of bare ground, the middle in paper tones, humid air in greens
// deepening through teal to a saturated tropical blue at 25 °C and above.
// The same convention as the relative humidity ramp, so the two moisture
// fields agree on what "dry" looks like. Opaque like temperature.
const DEW_POINT_STOPS: Stop[] = [
  [DEW_POINT_CHART_RANGE[0], 110, 72, 36, 240],
  [-20, 150, 108, 66, 240],
  [-10, 190, 156, 108, 240],
  [0, 222, 208, 168, 240],
  [5, 214, 222, 178, 240],
  [10, 168, 210, 150, 245],
  [15, 110, 190, 140, 245],
  [20, 60, 160, 150, 250],
  [25, 40, 110, 160, 255],
  [DEW_POINT_CHART_RANGE[1], 40, 60, 140, 255],
];

// Visibility in kilometres, painted where it is *reduced*: clear air above
// ten kilometres is the map, haze from ten down to five comes in as a
// translucent straw, mist below five as amber, then orange, red and violet
// as fog closes in under two, one and half a kilometre — the classes an
// aviation or road chart draws, with the worst the most saturated.
const VISIBILITY_STOPS: Stop[] = [
  [0, 90, 30, 130, 250],
  [0.5, 150, 40, 110, 245],
  [1, 205, 55, 60, 240],
  [2, 235, 120, 50, 225],
  [3, 240, 170, 70, 200],
  [5, 236, 210, 120, 160],
  [8, 230, 225, 170, 90],
  [10, 225, 225, 200, 0],
  [VISIBILITY_CHART_MAX, 225, 225, 200, 0],
];

// Sea ice cover in percent. Open water is the map; the ice edge — 15 %,
// the concentration an ice chart draws its edge at — comes in as a pale
// cyan, and the pack deepens through sky blue to a saturated blue at full
// cover. Blue rather than the white an ice chart paints on a blue sea: the
// same ramp has to read on the light theme's white paper, where white ice
// would vanish, and on the dark slate, where it reads lighter than the
// water either way.
const ICE_COVER_STOPS: Stop[] = [
  [0, 200, 232, 245, 0],
  [10, 200, 232, 245, 0],
  [15, 200, 232, 245, 140],
  [40, 150, 210, 235, 200],
  [70, 100, 175, 225, 240],
  [100, 60, 130, 200, 255],
];

// Sea ice thickness in metres, transparent at zero (open water and land),
// climbing from the pale blue of new ice through the blues of first-year
// ice to the violet of a multi-year floe at the codebook's 5 m.
const ICE_THICKNESS_STOPS: Stop[] = [
  [0, 200, 235, 240, 0],
  [0.1, 200, 235, 240, 120],
  [0.5, 150, 215, 235, 190],
  [1, 100, 185, 225, 225],
  [2, 60, 140, 205, 245],
  [3, 50, 95, 180, 255],
  [4, 70, 50, 150, 255],
  [ICE_THICKNESS_CHART_MAX, 90, 20, 110, 255],
];

// Significant wave height in metres: a calm sea under half a metre is
// nearly the map (and land, 0 in the file, is exactly the map), then the
// ramp climbs the way a marine chart's does — blue through teal and green
// to yellow at 3 m, orange and red through 5 and 6, and the violet of a
// storm sea at the 10 m ceiling.
const WAVE_HEIGHT_STOPS: Stop[] = [
  [0, 20, 60, 100, 0],
  [0.25, 60, 130, 185, 120],
  [0.5, 70, 160, 200, 160],
  [1, 80, 195, 195, 195],
  [1.5, 110, 210, 150, 215],
  [2, 170, 220, 110, 230],
  [3, 240, 215, 80, 240],
  [4, 250, 165, 60, 245],
  [5, 245, 110, 55, 250],
  [6, 225, 60, 70, 255],
  [8, 170, 40, 120, 255],
  [WAVE_HEIGHT_CHART_MAX, 110, 30, 130, 255],
];

// Primary wave period in seconds, cool for a short wind sea and warm for a
// long swell: a period under a second does not occur at sea, so the ramp
// is transparent there and land (0) stays the map.
const WAVE_PERIOD_STOPS: Stop[] = [
  [0, 90, 120, 170, 0],
  [1, 90, 120, 170, 150],
  [4, 90, 160, 200, 190],
  [8, 110, 200, 180, 215],
  [12, 200, 210, 110, 235],
  [16, 245, 170, 70, 250],
  [WAVE_PERIOD_CHART_MAX, 225, 80, 60, 255],
];

// Aerosol optical depth at 550 nm, one ramp for the whole column and for
// every species: clear air under 0.05 is the map, haze comes in as a
// translucent straw and deepens through amber and orange to the brown of
// a dust plume at 1, then a violet at the thickest storms, so the darker
// the thicker, the way an AOD map is read. The codebook is logarithmic,
// so the stops crowd the low end where most of the world's sky is.
const AEROSOL_OPTICAL_DEPTH_STOPS: Stop[] = [
  [0, 245, 225, 150, 0],
  [0.05, 245, 225, 150, 60],
  [0.1, 240, 205, 110, 120],
  [0.2, 235, 175, 75, 170],
  [0.5, 220, 130, 50, 210],
  [1, 175, 85, 35, 235],
  [2, 120, 50, 40, 250],
  [5, 80, 25, 70, 255],
];

// Surface particulate matter in µg/m³, in the US AQI's bands: green while
// the air is good, yellow when moderate, orange when unhealthy for the
// sensitive, red when unhealthy, purple when very unhealthy and maroon
// past hazardous — the colours every air quality index map paints, so a
// reader who knows one knows this. The breakpoints are PM2.5's
// (12 / 35 / 55 / 150 / 250) and PM10's (54 / 154 / 254 / 354 / 424); clean
// air is the map, and a band blends into the next at its breakpoint.
const FINE_PARTICULATE_STOPS: Stop[] = [
  [0, 80, 190, 80, 0],
  [4, 80, 190, 80, 90],
  [12, 120, 200, 70, 160],
  [35, 240, 220, 60, 200],
  [55, 245, 145, 40, 225],
  [150, 225, 50, 50, 245],
  [250, 140, 60, 160, 255],
  [500, 120, 20, 60, 255],
];
const COARSE_PARTICULATE_STOPS: Stop[] = [
  [0, 80, 190, 80, 0],
  [15, 80, 190, 80, 90],
  [54, 120, 200, 70, 160],
  [154, 240, 220, 60, 200],
  [254, 245, 145, 40, 225],
  [354, 225, 50, 50, 245],
  [424, 140, 60, 160, 255],
  [1000, 120, 20, 60, 255],
];

// Surface dust concentration of every particle size in µg/m³, over the
// four decades a dust model spans: the PM10 ramp's colours, spread over
// 1-2-5 breakpoints, so a plume reads in the hues it does on the PM10 map
// (green under 50, yellow by 200, orange, red at 1000), then the purple
// and maroon PM10 ends on, then the browns of a dust storm's core,
// darkest at the codebook's 50000, so a core past 20000 still stands out
// from one at 10000. Clean air under 20 is the map.
const DUST_CONCENTRATION_STOPS: Stop[] = [
  [0, 80, 190, 80, 0],
  [20, 80, 190, 80, 90],
  [50, 120, 200, 70, 160],
  [100, 190, 215, 65, 185],
  [200, 240, 220, 60, 200],
  [500, 245, 145, 40, 225],
  [1000, 225, 50, 50, 245],
  [2000, 140, 60, 160, 255],
  [5000, 120, 20, 60, 255],
  [10000, 130, 65, 35, 255],
  [20000, 90, 40, 25, 255],
  [50000, 50, 20, 12, 255],
];

// Soil temperature: the 2 m ramp at the same values, so frozen ground is
// the blue frozen air is and 0 °C keeps its pale yellow, opaque like the
// air's. The codebook's bottom, −61 °C, is no soil (open water) rather than
// a value: transparent, so the sea is the map; the shell also erodes it
// rather than interpolating across the coast (`floorIsNoData`).
const SOIL_TEMPERATURE_STOPS: Stop[] = [[-61, 39, 25, 89, 0], [-60.5, 39, 25, 89, 255], ...TEMPERATURE_STOPS];

// Volumetric soil moisture in m³/m³, read the way a drought map is: the
// browns of dry ground under 0.1, paper tones through the wilting range,
// greens as the root zone wets and blue at the 0.5 a saturated loam
// holds. Translucent like the humidity wash, so the map's names still read
// over the land. Nothing at or below 0: the codebook's bottom is no soil
// (open water and, on GFS, sea ice), and the IFS writes 0.0 over the sea
// with no bitmap, which no real soil holds either.
const SOIL_MOISTURE_STOPS: Stop[] = [
  [0, 140, 96, 52, 0],
  [0.004, 140, 96, 52, 200],
  [0.05, 166, 118, 66, 200],
  [0.1, 200, 160, 100, 205],
  [0.15, 226, 206, 150, 210],
  [0.2, 200, 220, 160, 215],
  [0.25, 140, 200, 130, 220],
  [0.3, 80, 170, 120, 225],
  [0.4, 50, 130, 170, 235],
  [SOIL_MOISTURE_CHART_MAX, 40, 80, 160, 245],
];

// Primary wave direction, degrees true the waves come from, on a hue wheel
// that closes: north red, east yellow, south cyan, west blue, north red
// again. Not a fill the rail offers (levels.ts) — the file's 0 is both
// north and land, so the first code alone is left transparent; a coast
// blends through the wheel. Reachable by URL for a look at the data.
const WAVE_DIRECTION_STOPS: Stop[] = [
  [0, 220, 60, 60, 0],
  [1.5, 220, 60, 60, 255],
  [90, 230, 200, 60, 255],
  [180, 60, 190, 200, 255],
  [270, 70, 90, 210, 255],
  [360, 220, 60, 60, 255],
];

function interpolate(stops: Stop[], value: number): [number, number, number, number] {
  const first = stops[0]!;
  const last = stops[stops.length - 1]!;
  if (value <= first[0]) return [first[1], first[2], first[3], first[4]];
  if (value >= last[0]) return [last[1], last[2], last[3], last[4]];
  for (let index = 1; index < stops.length; index += 1) {
    const upper = stops[index]!;
    if (value <= upper[0]) {
      const lower = stops[index - 1]!;
      const t = (value - lower[0]) / (upper[0] - lower[0]);
      return [
        Math.round(lower[1] + (upper[1] - lower[1]) * t),
        Math.round(lower[2] + (upper[2] - lower[2]) * t),
        Math.round(lower[3] + (upper[3] - lower[3]) * t),
        Math.round(lower[4] + (upper[4] - lower[4]) * t),
      ];
    }
  }
  return [last[1], last[2], last[3], last[4]];
}

export function decodeLinear(quantization: LinearQuantization, code: number): number | null {
  if (code === quantization.nodataCode || code > quantization.maximumCode) return null;
  return quantization.offset + code * quantization.scale;
}

export function decodeLog(quantization: LogQuantization, code: number): number | null {
  if (code === quantization.nodataCode) return null;
  if (code === quantization.zeroCode) return 0;
  if (code > quantization.overflowCode) return null;
  // The overflow code extends the logarithmic grid one step past the maximum.
  const lo = Math.log1p(quantization.trace / quantization.scale);
  const hi = Math.log1p(quantization.maximum / quantization.scale);
  const unit = (code - quantization.minimumCode) / (quantization.maximumCode - quantization.minimumCode);
  return quantization.scale * Math.expm1(lo + unit * (hi - lo));
}

/** Six legend ticks for a logarithmic codebook, largest first, at codes
 * evenly spaced from `to` down to `from` (the last code and the zero code
 * unless a bar spans less) — where the bar, which spans the codes, actually
 * shows them. Values print compactly, so a codebook reaching 1e11 still
 * fits the legend's column. */
export function logCodebookLegend(
  quantization: LogQuantization,
  from: number = quantization.zeroCode,
  to: number = quantization.maximumCode,
): string[] {
  const ticks: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    const code = Math.round(to - (index * (to - from)) / 5);
    ticks.push(compactTick(decodeLog(quantization, code) ?? 0));
  }
  return ticks;
}

/** Palettes a page that builds this shell declares for its own bundles, by
 * bundle id, in `window.xuePalettes` before the shell loads
 * (`docs/contribution/frontend.md`, "Embedding"): each either an array of at
 * least two `[value, r, g, b, a]` stops in increasing value, channels
 * 0–255, or `{ stops, sampling }` to say how the field is reconstructed
 * between cells as well (`nearest` for a field one cell wide, such as a
 * river network, whose neighbours are no data). A declared palette replaces
 * the one the field's identity would pick, on the map and in the legend; a
 * malformed declaration is ignored whole, so the shell's own palette stands.
 * Read once, on first use. */
interface HostPalette {
  stops: Stop[];
  sampling: Sampling | null;
}

let hostPalettes: ReadonlyMap<string, HostPalette> | null = null;

const HOST_SAMPLINGS: readonly Sampling[] = ["smooth", "nearest"];

function readHostStops(stops: unknown): Stop[] | null {
  if (!Array.isArray(stops) || stops.length < 2) return null;
  const parsed: Stop[] = [];
  for (const stop of stops) {
    if (
      !Array.isArray(stop) ||
      stop.length !== 5 ||
      !stop.every((part) => typeof part === "number" && Number.isFinite(part))
    )
      return null;
    const [value, r, g, b, a] = stop as number[];
    if (![r, g, b, a].every((channel) => channel! >= 0 && channel! <= 255)) return null;
    if (parsed.length > 0 && !(value! > parsed[parsed.length - 1]![0])) return null;
    parsed.push([value!, Math.round(r!), Math.round(g!), Math.round(b!), Math.round(a!)]);
  }
  return parsed;
}

export function readHostPalettes(input: unknown): Map<string, HostPalette> {
  const palettes = new Map<string, HostPalette>();
  if (typeof input !== "object" || input === null || Array.isArray(input)) return palettes;
  for (const [id, declared] of Object.entries(input)) {
    if (Array.isArray(declared)) {
      const stops = readHostStops(declared);
      if (stops) palettes.set(id, { stops, sampling: null });
      continue;
    }
    if (typeof declared !== "object" || declared === null) continue;
    const { stops: rawStops, sampling, ...rest } = declared as Record<string, unknown>;
    if (Object.keys(rest).length > 0) continue;
    if (sampling !== undefined && !HOST_SAMPLINGS.includes(sampling as Sampling)) continue;
    const stops = readHostStops(rawStops);
    if (stops) palettes.set(id, { stops, sampling: (sampling as Sampling | undefined) ?? null });
  }
  return palettes;
}

function hostPalette(id: string): HostPalette | null {
  hostPalettes ??= readHostPalettes((globalThis as { xuePalettes?: unknown }).xuePalettes);
  return hostPalettes.get(id) ?? null;
}

export function hostPaletteStops(id: string): Stop[] | null {
  return hostPalette(id)?.stops ?? null;
}

/** The reconstruction a page declared for a bundle, or null to keep the
 * chart's own. */
export function hostPaletteSampling(id: string): Sampling | null {
  return hostPalette(id)?.sampling ?? null;
}

/** The codes a declared palette's legend bar spans — its first stop's
 * value to its last's — or null for a bundle with no declared palette. */
export function hostPaletteCodes(variable: BundleVariable): [number, number] | null {
  const stops = hostPaletteStops(variable.id);
  if (!stops) return null;
  const low = stops[0]![0];
  const high = stops[stops.length - 1]![0];
  const quantization = variable.quantization;
  if (quantization.type === "log1p") {
    return [encodeLog(quantization, low), Math.min(quantization.maximumCode, encodeLog(quantization, high))];
  }
  const code = (value: number) =>
    Math.min(quantization.maximumCode, Math.max(0, Math.round((value - quantization.offset) / quantization.scale)));
  return [code(low), code(high)];
}

/** Six ticks across a declared palette's bar, largest first, at the codes
 * the bar shows them at; null for a bundle with no declared palette. */
export function hostPaletteLegend(variable: BundleVariable): string[] | null {
  const codes = hostPaletteCodes(variable);
  if (!codes) return null;
  const [from, to] = codes;
  const quantization = variable.quantization;
  if (quantization.type === "log1p") return logCodebookLegend(quantization, from, to);
  const ticks: string[] = [];
  for (let index = 0; index < 6; index += 1) {
    ticks.push(compactTick(decodeLinear(quantization, Math.round(to - (index * (to - from)) / 5)) ?? 0));
  }
  return ticks;
}

/** A tick's value in two significant figures, in exponent form outside
 * 0.01–10000 (`2.4e10`, `5e-3`). */
export function compactTick(value: number): string {
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  if (magnitude >= 1e4 || magnitude < 0.01) {
    const [mantissa, exponent] = value.toExponential(1).split("e");
    return `${mantissa!.replace(/\.0$/, "")}e${Number(exponent)}`;
  }
  return String(Number(value.toPrecision(2)));
}

/** The code a logarithmic codebook holds a value at — the encoder's
 * rounding, so a legend's range lands on the codes the bar spans. Zero and
 * anything under the trace take the zero code; a value that rounds past
 * the last code takes the overflow code (the maximum itself, decoded and
 * encoded again, lands back on the last code). */
export function encodeLog(quantization: LogQuantization, value: number): number {
  if (!(value >= quantization.trace)) return quantization.zeroCode;
  const lo = Math.log1p(quantization.trace / quantization.scale);
  const hi = Math.log1p(quantization.maximum / quantization.scale);
  const span = quantization.maximumCode - quantization.minimumCode;
  const unit = (Math.log1p(value / quantization.scale) - lo) / (hi - lo);
  const code = quantization.minimumCode + Math.floor(span * unit + 0.5);
  return code > quantization.maximumCode ? quantization.overflowCode : code;
}

/** The speed field's own transparency, by speed: the ramp above was drawn
 * for particles over a bare map and is opaque, but as a filled field it has
 * to let the ground read through — a calm sea is mostly map, and even a gale
 * keeps a little of it, the way the precipitation palette does. */
const WIND_FIELD_ALPHA: [number, number][] = [
  [0, 0.4],
  [10, 0.55],
  [20, 0.7],
  [40, 0.8],
];

function windFieldAlpha(speed: number): number {
  const first = WIND_FIELD_ALPHA[0]!;
  const last = WIND_FIELD_ALPHA[WIND_FIELD_ALPHA.length - 1]!;
  if (speed <= first[0]) return first[1];
  if (speed >= last[0]) return last[1];
  for (let index = 1; index < WIND_FIELD_ALPHA.length; index += 1) {
    const [upperSpeed, upperAlpha] = WIND_FIELD_ALPHA[index]!;
    if (speed > upperSpeed) continue;
    const [lowerSpeed, lowerAlpha] = WIND_FIELD_ALPHA[index - 1]!;
    return lowerAlpha + ((speed - lowerSpeed) / (upperSpeed - lowerSpeed)) * (upperAlpha - lowerAlpha);
  }
  return last[1];
}

/** The wind ramp as colour stops in m/s with the field's transparency folded
 * in, stretched so the last stop stands for `maxSpeed` — the gust layer's
 * ramp, a scalar the shader looks up by value like any other. */
export function windFieldStops(maxSpeed = WIND_SPEED_MAX): Stop[] {
  const stretch = maxSpeed / WIND_SPEED_MAX;
  return remapStops(WIND_SPEED_STOPS, [0, WIND_SPEED_MAX], [0, maxSpeed]).map(
    ([speed, r, g, b, a]) => [speed, r, g, b, Math.round(a * windFieldAlpha(speed / stretch))] as Stop,
  );
}

/** The same ramp as a filled field: indexed by speed like the particle
 * palette, with the field's transparency folded in. `maxSpeed` is the
 * speed the last entry stands for; the ramp and its transparency stretch
 * with it, so an isobaric wind with a higher ceiling keeps the same colours
 * at the same fraction of its own scale. The 100 m pair is a wind at hub
 * height and takes the 10 m wind's own 40 m/s ceiling (`charts.ts::
 * vectorMaxMagnitude`), so a speed is the same colour on both. */
export function buildWindFieldPalette(maxSpeed = WIND_SPEED_MAX): Uint8Array {
  const palette = buildWindSpeedPalette(maxSpeed);
  const stretch = maxSpeed / WIND_SPEED_MAX;
  for (let index = 0; index < 256; index += 1) {
    const speed = (index / 255) * maxSpeed;
    palette[index * 4 + 3] = Math.round(palette[index * 4 + 3]! * windFieldAlpha(speed / stretch));
  }
  return palette;
}

/** Build the 256x1 RGBA speed palette for the wind particle layer: index i
 * maps speed (i / 255) * maxSpeed m/s to a color; faster wind above the
 * ramp ceiling keeps the last color. */
export function buildWindSpeedPalette(maxSpeed = WIND_SPEED_MAX): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  const stops =
    maxSpeed === WIND_SPEED_MAX ? WIND_SPEED_STOPS : remapStops(WIND_SPEED_STOPS, [0, WIND_SPEED_MAX], [0, maxSpeed]);
  for (let index = 0; index < 256; index += 1) {
    const speed = (index / 255) * maxSpeed;
    palette.set(interpolate(stops, speed), index * 4);
  }
  return palette;
}

/** A magnitude palette indexed like the wind field's: entry i is the
 * magnitude (i / 255) * maxMagnitude on the given ramp. */
function buildMagnitudePalette(stops: Stop[], maxMagnitude: number): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  for (let index = 0; index < 256; index += 1) {
    palette.set(interpolate(stops, (index / 255) * maxMagnitude), index * 4);
  }
  return palette;
}

/** The vapour flux magnitude palette. */
export function buildVapourFluxPalette(maxMagnitude: number): Uint8Array {
  return buildMagnitudePalette(VAPOUR_FLUX_STOPS, maxMagnitude);
}

/** The wave vector's magnitude palette: its magnitude is the significant
 * wave height, so the ramp is the height's own — land, (0, 0) in the pair,
 * is the map, and a storm sea saturates at the chart ceiling. */
export function buildWaveFieldPalette(maxHeight: number): Uint8Array {
  return buildMagnitudePalette(WAVE_HEIGHT_STOPS, maxHeight);
}

/** A CSS gradient reading a palette top-down — the legend bar of a field
 * whose key is not hand-written in the stylesheet. `from`/`to` pick the index
 * range the legend spans (a codebook's valid codes, or the whole magnitude
 * scale). */
export function legendGradient(palette: Uint8Array, from = 0, to = 255, samples = 12): string {
  const stops: string[] = [];
  for (let sample = 0; sample < samples; sample += 1) {
    const index = Math.round(to - (sample / (samples - 1)) * (to - from));
    const at = index * 4;
    stops.push(`rgba(${palette[at]}, ${palette[at + 1]}, ${palette[at + 2]}, ${(palette[at + 3]! / 255).toFixed(3)})`);
  }
  return `linear-gradient(to bottom, ${stops.join(", ")})`;
}

/** The codebook's own coverage, in the variable's unit — the range an
 * unrecognized field's ramp is spread over. */
function codebookRange(quantization: LinearQuantization): readonly [number, number] {
  return [quantization.offset, quantization.offset + quantization.scale * quantization.maximumCode];
}

/** Each ramp of `charts.ts`'s table as stops in physical units, given the
 * surface the field is on and its codebook when that is linear. */
type RampStops = (level: number | null, linear: LinearQuantization | null) => Stop[];

/** The ramp of a family with none of its own (the vectors, whose magnitude
 * the wind, vapour flux and wave palettes draw, and the composites) and of
 * a family name outside the table: the temperature ramp on a linear
 * codebook, the precipitation ramp on a logarithmic one. */
const codebookStops: RampStops = (_level, linear) => (linear ? TEMPERATURE_STOPS : PRECIPITATION_STOPS);

const RAMPS: Readonly<Record<ChartRamp, RampStops>> = {
  codebook: codebookStops,
  // The pressure family reads its codebook.
  pressure: (level, linear) => (linear ? pressureStops(linear) : codebookStops(level, linear)),
  temperature: () => TEMPERATURE_STOPS,
  temperatureOnLevel: (level) => remapStops(TEMPERATURE_STOPS, [-60, 50], temperaturePaletteDomain(level)),
  humidity: () => HUMIDITY_STOPS,
  specificHumidity: (level, linear) => {
    const range = isobaricRange("spfh", level);
    return range ? remapStops(SPECIFIC_HUMIDITY_UNIT_STOPS, [0, 1], [0, range[1]]) : codebookStops(level, linear);
  },
  omega: () => OMEGA_STOPS,
  thetaE: (level) => remapStops(THETA_E_UNIT_STOPS, [0, 1], thetaEPaletteDomain(level)),
  turbulence: () => catStops(),
  vorticity: () => VORTICITY_STOPS,
  precipitation: () => PRECIPITATION_STOPS,
  solar: () => SOLAR_STOPS,
  reflectivity: () => REFLECTIVITY_STOPS,
  orography: () => OROGRAPHY_STOPS,
  // The gust borrows the wind speed ramp, stretched to its own ceiling.
  gust: () => windFieldStops(GUST_SPEED_MAX),
  cloud: () => CLOUD_STOPS,
  cape: () => CAPE_STOPS,
  cin: () => CIN_STOPS,
  visibility: () => VISIBILITY_STOPS,
  dewPoint: () => DEW_POINT_STOPS,
  pwat: () => PWAT_STOPS,
  pbl: () => PBL_STOPS,
  ptype: () => PTYPE_STOPS,
  ptypeEcmwf: () => PTYPE_ECMWF_STOPS,
  frozenPercent: () => FROZEN_PERCENT_STOPS,
  freezingLevel: () => FREEZING_LEVEL_STOPS,
  iceCover: () => ICE_COVER_STOPS,
  iceThickness: () => ICE_THICKNESS_STOPS,
  waveHeight: () => WAVE_HEIGHT_STOPS,
  wavePeriod: () => WAVE_PERIOD_STOPS,
  waveDirection: () => WAVE_DIRECTION_STOPS,
  brightnessTemperature: () => BRIGHTNESS_TEMPERATURE_STOPS,
  shortwaveWindow: () => SHORTWAVE_WINDOW_STOPS,
  dustConfidence: () => DUST_CONFIDENCE_STOPS,
  opticalDepth: () => AEROSOL_OPTICAL_DEPTH_STOPS,
  fineParticulate: () => FINE_PARTICULATE_STOPS,
  coarseParticulate: () => COARSE_PARTICULATE_STOPS,
  dustConcentration: () => DUST_CONCENTRATION_STOPS,
  aurora: () => AURORA_STOPS,
  cloudWater: () => CLOUD_WATER_STOPS,
  discharge: () => DISCHARGE_STOPS,
  returnPeriod: () => DISRP_STOPS,
  upstream: () => UPSTREAM_STOPS,
  heightSpread: (level) => remapStops(SPREAD_UNIT_STOPS, [0, 1], [0, spreadChartMax(level)]),
  temperatureSpread: () => remapStops(SPREAD_UNIT_STOPS, [0, 1], [0, TEMPERATURE_SPREAD_CHART_MAX]),
  probability: () => PROBABILITY_STOPS,
  temperatureAnomaly: () => TEMPERATURE_ANOMALY_STOPS,
  soilTemperature: () => SOIL_TEMPERATURE_STOPS,
  soilMoisture: () => SOIL_MOISTURE_STOPS,
};

/** Color stops for one variable's physical values, chosen by what the field
 * *is* (identity.ts) rather than by what it is called: the family's ramp in
 * `charts.ts`'s table. A field this build does not recognize gets the
 * temperature ramp spread over its own codebook, so it is at least legible
 * — or, on a logarithmic codebook, the precipitation ramp, the one ramp
 * drawn in that shape before the aerosols. */
function stopsFor(variable: BundleVariable, identity: VariableIdentity | null): Stop[] {
  const host = hostPaletteStops(variable.id);
  if (host) return host;
  const linear = variable.quantization.type === "linear" ? variable.quantization : null;
  if (identity === null) {
    return linear ? remapStops(TEMPERATURE_STOPS, [-60, 50], codebookRange(linear)) : PRECIPITATION_STOPS;
  }
  const row = chartRow(identity.family);
  return RAMPS[row?.ramp ?? "codebook"](identity.level, linear);
}

/** One code in a variable's own codebook, or null for the reserved codes
 * (no data, and anything past the codebook's maximum). */
export function decodeValue(variable: BundleVariable, code: number): number | null {
  return variable.quantization.type === "linear"
    ? decodeLinear(variable.quantization, code)
    : decodeLog(variable.quantization, code);
}

/** One code as a reading at a pin: its value, or null where the code is
 * no reading though the codebook decodes it — the river fields' code 0,
 * which is a cell that is not a river (0 m³/s, 0 km²) or a class EFAS
 * does not evaluate. `identity` is the bundle's, as for `buildPalette`. */
export function readingValue(
  variable: BundleVariable,
  code: number,
  identity: VariableIdentity | null = identityForBundleId(variable.id),
): number | null {
  if (code === 0 && identity !== null && RIVER_FAMILIES.has(identity.family)) return null;
  return decodeValue(variable, code);
}
const RIVER_FAMILIES: ReadonlySet<string> = new Set(["dis06", "disrp", "upstream"]);

/** The precipitation ramp's colour at one rate in mm/h — the same stops
 * the continuous palette is built from, so a stepped key that samples this
 * per band is the viewer's own ramp banded, not another palette. */
export function precipitationColor(rate: number): [number, number, number, number] {
  return interpolate(PRECIPITATION_STOPS, rate);
}

/** One variable's ramp by physical value rather than by code: what a page
 * colours a reading with when the codes it read may be a series store's
 * sixteen-bit ones, which a 256-entry palette cannot index. `identity` is
 * the field's, as for `buildPalette`. */
export function rampLookup(
  variable: BundleVariable,
  identity: VariableIdentity | null = identityForBundleId(variable.id),
): (value: number) => [number, number, number, number] {
  const stops = stopsFor(variable, identity);
  return (value) => interpolate(stops, value);
}

/** Build the 256x1 RGBA palette texture for one variable's code space.
 *
 * `identity` is what the field is, from its parameter block; omit it and the
 * id string is read as the naming convention instead, which is all a poster
 * (metadata without an open session) has. An explicit `null` means the field
 * is not one this build recognizes. */
export function buildPalette(
  variable: BundleVariable,
  identity: VariableIdentity | null = identityForBundleId(variable.id),
): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  const stops = stopsFor(variable, identity);
  for (let code = 0; code < 256; code += 1) {
    let color: [number, number, number, number] = [0, 0, 0, 0];
    const value = decodeValue(variable, code);
    if (value !== null) {
      // A logarithmic codebook's zero code is dry — or clean — and is not
      // painted.
      if (variable.quantization.type === "linear" || value > 0) color = interpolate(stops, value);
    }
    palette.set(color, code * 4);
  }
  return palette;
}

/** `variable`'s codes coloured on another field's ramp: each code's value
 * is carried into that field's units by `toUnits` and looked up on the
 * ramp `buildPalette` would give `rampVariable`. A value with no
 * counterpart there (`toUnits` not finite) is not painted, nor is a
 * logarithmic codebook's zero, which is dry. Converting each code rather
 * than moving the ramp's stops keeps the ramp's own interpolation, so a
 * colour on one side is the colour at the same reading on the other. */
export function buildPaletteOnRamp(
  variable: BundleVariable,
  rampVariable: BundleVariable,
  rampIdentity: VariableIdentity | null,
  toUnits: (value: number) => number,
): Uint8Array {
  const palette = new Uint8Array(256 * 4);
  const stops = stopsFor(rampVariable, rampIdentity);
  for (let code = 0; code < 256; code += 1) {
    const value = decodeValue(variable, code);
    if (value === null || (variable.quantization.type !== "linear" && value <= 0)) continue;
    const converted = toUnits(value);
    if (Number.isFinite(converted)) palette.set(interpolate(stops, converted), code * 4);
  }
  return palette;
}

// The ramps of the precipitation by phase (`precipphase.ts`). Rain is the
// ordinary ramp, so a chart with no cold air in it is the chart it always was.
// Each of the others keeps to one hue that the rain ramp only reaches at rates
// frozen precipitation never falls at, deepening with the rate. A frozen rate
// is small (a heavy snowfall is a few mm/h of water), so these turn opaque
// sooner than the rain does and spend their range under 20 mm/h.
function frozenRamp(
  pale: readonly [number, number, number],
  full: readonly [number, number, number],
  deep: readonly [number, number, number],
): Stop[] {
  return [
    [0, pale[0], pale[1], pale[2], 0],
    [0.05, pale[0], pale[1], pale[2], 110],
    [0.5, pale[0], pale[1], pale[2], 215],
    [2, full[0], full[1], full[2], 240],
    [20, deep[0], deep[1], deep[2], 255],
    [128, deep[0], deep[1], deep[2], 255],
  ];
}

const PHASE_STOPS: readonly Stop[][] = [
  PRECIPITATION_STOPS,
  frozenRamp([168, 182, 255], [86, 92, 232], [34, 22, 138]), // snow
  frozenRamp([250, 176, 226], [226, 84, 184], [136, 22, 116]), // sleet and rain to snow
  frozenRamp([255, 150, 122], [226, 44, 44], [124, 0, 26]), // freezing rain
  frozenRamp([222, 186, 130], [166, 108, 46], [84, 48, 18]), // ice pellets
];

/** One phase class's ramp at a rate in mm/h — what the stepped phase key
 * (composite.ts) samples per band, as the stepped rain key samples the
 * rain's own. */
export function phaseColor(row: number, rate: number): [number, number, number, number] {
  return interpolate(PHASE_STOPS[row]!, rate);
}

/** How many phase classes the phase palette has rows for. */
export const PHASE_ROW_COUNT = PHASE_STOPS.length;

/** The phase palette: 256 x one row per class, in `precipphase.ts`'s order,
 * each row indexed by the precipitation's code like the ordinary palette. */
export function buildPhasePalette(variable: BundleVariable): Uint8Array {
  const palette = new Uint8Array(256 * PHASE_STOPS.length * 4);
  for (const [row, stops] of PHASE_STOPS.entries()) {
    for (let code = 0; code < 256; code += 1) {
      const value = decodeValue(variable, code);
      if (value === null || !(value > 0)) continue;
      palette.set(interpolate(stops, value), (row * 256 + code) * 4);
    }
  }
  return palette;
}

/** One phase's ramp as a CSS gradient, light rates to the left, for its key. */
export function phaseLegendGradient(row: number): string {
  const rates = [0.1, 0.5, 2, 5, 10, 20];
  const colors = rates.map((rate) => {
    const [r, g, b, a] = interpolate(PHASE_STOPS[row]!, rate);
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  });
  return `linear-gradient(to right, ${colors.join(", ")})`;
}
