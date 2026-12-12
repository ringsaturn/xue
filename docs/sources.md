# Sources

What each source publishes, and the one home of those facts: the README's
table summarises it with live run badges, `llms.txt` lists the ids, and the
engineering notes (fetch stages, quirks) are in
[`contribution/sources.md`](contribution/sources.md). Every source is an independent dataset under
`<model>.<run>/` on the data root, taken live by its pointer
(`latest.json` for GFS, `latest-<model>.json` for the rest). The id in each
heading is the `--model` value and, for a live source, the viewer path
(`/<id>`). Time axes with
mixed steps are listed outright in the bundle metadata
([`bundle.md`](bundle.md), schema v3).

The geostationary mosaic (`/geo`) is a view with no data of its own: the
viewer opens whichever imager runs answer, clips each disk at the
midpoints between sub-satellite longitudes and plays them on one timeline
by valid time.

Twenty-one levels of the isobaric families are registered (1000 / 975 /
950 / 925 / 900 / 850 / 800 / 750 / 700 / 650 / 600 / 550 / 500 / 450 / 400 /
350 / 300 / 250 / 200 / 150 / 100 hPa); which of them a source publishes is
its own table, and publishing one more is a source-table change, not a format
change.

## Forecasts

Five forecast sources are regional, `hrrr`, `rrfs`, `woofnam`, `cmadust`
and `iconeu`; the others are global. The Eurasian two are below; the North
American grids overlap, so each is drawn in its own section
([`hrrr`, `rrfs`](#noaa-hrrr-hrrr), [`woofnam`](#woof-nam-by-recast-woofnam)).

```map {caption="Regional forecast grids over Europe and Asia" height="320px"}
- {name: "cmadust", box: {south: 15, west: 25, north: 60, east: 150.1}, text: "CMA-CW/DUST, 0.15°", link: "https://xue.ringsaturn.me/cmadust"}
- {name: "iconeu", box: {south: 29.5, west: -23.5, north: 70.5, east: 62.5}, text: "DWD ICON-EU, 0.0625°", link: "https://xue.ringsaturn.me/iconeu"}
```

### NOAA GFS (`gfs`)

In the viewer: [`/gfs`](https://xue.ringsaturn.me/gfs).

0.25° global, hourly to F120 and 3-hourly to F384, four cycles a day.

- 2 m temperature, precipitation rate, categorical precipitation type
  (derived from the rain / freezing-rain / ice-pellet / snow flags), 10 m
  and 100 m wind.
- Surface diagnostics: gust, total / low / middle / high cloud cover, CAPE
  and CIN, visibility, 2 m dew point, apparent temperature, precipitable
  water, boundary layer height, the model orography (one static frame).
- Vertical velocity at 850 / 700 / 500 hPa, 850 hPa equivalent potential
  temperature (derived).
- Ocean: skin temperature, sea ice cover and thickness, significant wave
  height and primary period (GFS-Wave), and a derived wave vector (height
  laid along the direction of travel); the same height, period and vector
  for the wind sea and for the first swell partition.
- Soil: temperature (`tsoil1`–`tsoil4`) and total volumetric water
  (`soilw1`–`soilw4`) in the Noah land model's four layers, 0–10, 10–40,
  40–100 and 100–200 cm below ground; no soil (code 0) over open water, and
  for the water content over sea ice too (the temperature there is the
  ice's; the water content is 1 over the ice sheets).
- Mean sea level pressure; geopotential height, temperature, relative
  humidity and wind on all twenty-one isobaric surfaces; 850 hPa water vapour
  flux (`q·V/g`, derived).

### ECMWF IFS open data (`ecmwf`)

In the viewer: [`/ecmwf`](https://xue.ringsaturn.me/ecmwf).

0.25° global, 3-hourly to F144 and 6-hourly to F360. The subset of the GFS
set that open data carries, under the same identities so a model switch
keeps the layer. `tp` is differenced into an interval-mean rate and the gust
is an interval maximum, so both series start at F003. The soil layers are
HTESSEL's, under the GFS layer ids: `tsoil1`–`tsoil4` and `soilw1`–`soilw4`
span 0–7, 7–28, 28–100 and 100–289 cm, not GFS's depths; the open data
carries no bitmap, so the sea holds the model's soil temperature and a water
content of 0. The isobaric fields are GFS's on twelve surfaces: the open data
has no 975, 950, 900, 800, 750, 650, 550, 450 or 350 hPa record, so those
nine are GFS's alone and a model switch on one of them leaves the layer. Not
available: layer cloud covers, visibility, sea ice cover, apparent
temperature.

### ECMWF IFS open data 0.1° (`ifs`)

In the viewer: [`/ifs`](https://xue.ringsaturn.me/ifs).

The same cycle's records as `ecmwf` on the model's full 0.1° regular grid
(3600 × 1801), the bundle set, pressure levels and waves included, on the
same axis, landing about two hours later. It is a separate source with its
own pointer.

### ECMWF AIFS Single (`aifs`)

In the viewer: [`/aifs`](https://xue.ringsaturn.me/aifs).

0.25° global, 6-hourly to F360 from every cycle, landing about 5.5 h after
it. ECMWF's data-driven model from the same open data service, including
the layer clouds IFS open data lacks. Soil in the IFS's top two layers only
(`tsoil1`, `tsoil2`, `soilw1`, `soilw2`: 0–7 and 7–28 cm), the water content
masked over the sea (code 0). No isobaric relative humidity, gust, CAPE, ice
thickness or wave period.

### ECMWF IFS HRES via Open-Meteo (`ifshres`, aliases `hres`, `ifs9km`)

Paused: nothing publishes it, its runs are off the bucket and the viewer
does not offer it. The encoders still build it.

0.1° global, hourly to F090, 3-hourly to F144, 6-hourly to F360, from the
00Z and 12Z cycles only (complete about 6.5 h after the cycle). ECMWF's
~9 km operational forecast as Open-Meteo forwards it, resampled once from
the reduced Gaussian O1280 grid (nearest neighbour) by
[om2nc](https://github.com/ringsaturn/om2nc). Fifteen surface bundles with
the GFS ids and charts: 2 m temperature and dew point, precipitation, 10 m
wind, shortwave radiation, sea level pressure, gust, four cloud covers,
CAPE, visibility, skin temperature, sea ice thickness. No isobaric levels,
no waves. Precipitation, radiation and gust have no analysis frame.

### GFS surface flux (`sflux`)

In the viewer: [`/sflux`](https://xue.ringsaturn.me/sflux).

~13 km Gaussian global (T1534, `gaussian` block `n` 768), the GFS axis. 2 m
temperature, precipitation (de-averaged from window means, from F001), 10 m wind
and instantaneous downward shortwave radiation.

### NOAA HRRR (`hrrr`)

In the viewer: [`/hrrr`](https://xue.ringsaturn.me/hrrr).

3 km Lambert conformal over the contiguous US (the model's own grid, 1799 × 1059),
hourly to F18, a cycle every hour; the 00 / 06 / 12 /
18 UTC cycles run to F48, which a local build may request but the published
runs do not. The core pair, sea level pressure, 850 / 700 / 500 hPa heights,
925 / 850 / 500 hPa temperature, 10 m / 80 m (`wind80m`, the hub-height
pair) / 925 / 850 / 250 hPa winds, the surface diagnostics and forecast
composite reflectivity (`cref`). Nothing is resampled; the winds are turned from
the model's grid-relative components to east and north. Runs published earlier
are on a regular 0.03° grid (2441 × 1051), and the viewer clips those to the
model's footprint.

The map traces the grid's edge cells, one every 60 cells and the corners,
through the inverse projection (standard parallel 38.5°N, central meridian
97.5°W, the constants of `tests/test_hrrr.py`); `rrfs` is on the same grid.

```map {caption="The HRRR and RRFS domain, 1799 × 1059 cells of 3 km" height="320px"}
- name: "hrrr / rrfs"
  polygon: [[47.84, -134.1], [48.44, -131.88], [49.0, -129.62], [49.53, -127.33], [50.01, -124.99], [50.46, -122.62], [50.86, -120.21], [51.23, -117.77], [51.55, -115.29], [51.83, -112.8], [52.07, -110.28], [52.27, -107.74], [52.42, -105.18], [52.53, -102.62], [52.59, -100.04], [52.62, -97.46], [52.59, -94.89], [52.53, -92.31], [52.42, -89.74], [52.26, -87.19], [52.07, -84.65], [51.83, -82.13], [51.54, -79.64], [51.22, -77.17], [50.85, -74.73], [50.45, -72.32], [50.0, -69.95], [49.51, -67.61], [48.99, -65.31], [48.42, -63.06], [47.84, -60.92], [46.36, -61.82], [44.87, -62.67], [43.38, -63.49], [41.87, -64.28], [40.35, -65.03], [38.83, -65.75], [37.31, -66.43], [35.78, -67.09], [34.25, -67.73], [32.72, -68.34], [31.19, -68.92], [29.66, -69.48], [28.13, -70.02], [26.61, -70.55], [25.1, -71.05], [23.59, -71.53], [22.09, -72.0], [21.14, -72.29], [21.55, -73.9], [21.93, -75.52], [22.28, -77.16], [22.61, -78.81], [22.91, -80.47], [23.19, -82.14], [23.43, -83.83], [23.65, -85.52], [23.84, -87.22], [24.0, -88.93], [24.13, -90.64], [24.23, -92.36], [24.31, -94.08], [24.35, -95.81], [24.36, -97.53], [24.35, -99.26], [24.3, -100.98], [24.23, -102.71], [24.13, -104.43], [23.99, -106.14], [23.83, -107.85], [23.64, -109.55], [23.42, -111.24], [23.18, -112.92], [22.9, -114.6], [22.6, -116.26], [22.27, -117.91], [21.91, -119.54], [21.53, -121.17], [21.14, -122.72], [22.63, -123.18], [24.14, -123.65], [25.65, -124.14], [27.17, -124.65], [28.69, -125.18], [30.22, -125.73], [31.75, -126.3], [33.28, -126.9], [34.81, -127.51], [36.34, -128.16], [37.86, -128.83], [39.39, -129.53], [40.91, -130.26], [42.42, -131.02], [43.92, -131.81], [45.42, -132.65], [46.9, -133.52]]
  text: "3 km Lambert conformal"
  link: "https://xue.ringsaturn.me/hrrr"
```

### NOAA RRFS (`rrfs`)

In the viewer: [`/rrfs`](https://xue.ringsaturn.me/rrfs).

3 km Lambert conformal over the contiguous US, HRRR's grid to the last digit,
nothing resampled and the winds turned to east and north. Hourly to F84 from the
00 / 06 / 12 / 18 UTC cycles,
complete about 3.5 h after the cycle (the other hourly cycles stop at F18 and
are not published). HRRR's grid and field set plus 250 hPa height, and the
smoke and dust the model carries inline (RRFS-SD): near-surface smoke, fine dust
(under 2.5 µm) and coarse dust (2.5–10 µm), 8 m above the ground in µg/m³
(`smokesfc`, `dustfine`, `dustcoarse`), and the column optical thickness
(`aotk`), whose record names no species or wavelength, so it is not `aod`. Its
sea level pressure is the model's only one, NCEP's Shuell reduction (`MSLET`),
published as `prmsl`. The viewer clips to the model's footprint.

### WOOF-NAM by Recast (`woofnam`)

In the viewer: [`/woofnam`](https://xue.ringsaturn.me/woofnam).

12.19 km Lambert conformal over North America, NCEP grid 218 (614 × 428),
nothing resampled and the winds turned to east and north. Hourly to F84 from
the 00 / 06 / 12 / 18 UTC cycles, complete about 4 h 20 min after the cycle.
A GPU port of the NAM (NMMB) that NOAA retired, run by Recast from the GFS
analysis of the same cycle, in NOAA's NAM `awphys` layout; not an official
forecast of NOAA or the National Weather Service. 2 m temperature and dew
point, precipitation, sea level pressure, 850 / 700 / 500 / 250 hPa heights,
925 / 850 / 500 hPa temperature, 10 m / 80 m / 925 / 850 / 250 hPa winds,
gust, total cloud cover, CAPE, visibility, composite reflectivity, the
freezing level and the terrain. The files carry no precipitation rate: the
published one is the mean over each hour, differenced from the model's
totals, which restart every 12 hours, and it starts at F001. No layer cloud.
Data: WOOF-NAM by Recast, CC BY 4.0.

The map traces grid 218's edge cells, one every 30 cells and the corners,
through the inverse projection (tangent at 25°N, central meridian 95°W,
first cell 12.19°N, 133.459°W, 12 191 m apart).

```map {caption="The WOOF-NAM domain, NCEP grid 218, 614 × 428 cells of 12.19 km" height="320px"}
- name: "woofnam"
  polygon: [[12.19, -133.46], [13.05, -130.29], [13.85, -127.07], [14.57, -123.82], [15.21, -120.54], [15.78, -117.22], [16.27, -113.88], [16.68, -110.51], [17.01, -107.13], [17.26, -103.73], [17.43, -100.32], [17.52, -96.9], [17.52, -93.48], [17.45, -90.06], [17.29, -86.65], [17.05, -83.25], [16.72, -79.86], [16.32, -76.49], [15.84, -73.15], [15.28, -69.83], [14.64, -66.54], [14.34, -65.13], [17.51, -64.38], [20.7, -63.59], [23.89, -62.77], [27.08, -61.9], [30.27, -60.98], [33.43, -60.01], [36.55, -58.99], [39.64, -57.91], [42.67, -56.76], [45.64, -55.54], [48.54, -54.24], [51.35, -52.86], [54.09, -51.38], [56.73, -49.8], [57.33, -49.42], [58.18, -54.23], [58.92, -59.15], [59.57, -64.17], [60.11, -69.28], [60.55, -74.46], [60.89, -79.7], [61.13, -84.99], [61.27, -90.32], [61.31, -95.65], [61.25, -100.98], [61.08, -106.3], [60.82, -111.58], [60.45, -116.81], [59.99, -121.97], [59.42, -127.06], [58.75, -132.06], [57.98, -136.95], [57.11, -141.74], [56.13, -146.41], [55.06, -150.95], [54.57, -152.88], [51.96, -150.93], [49.26, -149.1], [46.47, -147.38], [43.62, -145.77], [40.69, -144.24], [37.71, -142.8], [34.68, -141.44], [31.61, -140.15], [28.51, -138.93], [25.39, -137.77], [22.26, -136.67], [19.13, -135.62], [16.01, -134.63], [12.91, -133.67]]
  text: "12.19 km Lambert conformal"
  link: "https://xue.ringsaturn.me/woofnam"
```

### NOAA GEFS-Aerosols (`gefsaero`)

In the viewer: [`/gefsaero`](https://xue.ringsaturn.me/gefsaero).

0.25° global, 3-hourly to F120, complete about 6 h after the cycle. Aerosol
optical depth at 550 nm in total (`aod`) and for dust, sea salt, sulphate,
organic and black carbon (`aoddust`, `aodsalt`, `aodsulf`, `aodorg`,
`aodbc`), and surface PM2.5, PM10 and dust PM10 in µg/m³ (`pm25`, `pm10`,
`pm10dust`). The aerosol type and size / wavelength intervals are written
as the `aerosol` block of the bundle metadata.

### CMA-CW/DUST sand and dust forecast (`cmadust`)

In the viewer: [`/cmadust`](https://xue.ringsaturn.me/cmadust).

0.15° over Asia (835 × 301 cells, 25°E–150.1°E, 15°N–60°N; the model's
own grid, nothing resampled), hourly to F072 and 3-hourly to F168 from the
00Z and 12Z cycles, complete about 7.25 h after the cycle. The China
Meteorological Administration's CMA-CW v1.0/DUST forecast for the WMO
SDS-WAS Asian Center, read from the WMO WIS2 global caches. Two bundles:
the surface dust concentration (`dustsfc`, µg/m³ to 50,000, every particle
size the model carries — not `pm10dust`, GEFS-Aerosols' dust under 10 µm;
WMO 0/20/0 on the ground with a dust `aerosol` block of no size interval)
and the dust optical depth at 550 nm (`aoddust`, GEFS-Aerosols' identity
and codebook to 5; a storm core's optical depth often exceeds 5 and takes
the overflow code, drawn at the top colour, null at a point). Negative
model concentrations are coded 0. Data: China
Meteorological Administration, WMO core data under the WMO Unified Data
Policy (free and unrestricted).

### FMI SILAM global air quality (`silam`)

In the viewer: [`/silam`](https://xue.ringsaturn.me/silam).

0.2° global (1800 × 897 cells, 180°W–179.8°E, 89.6°S–89.6°N; the model's
own grid, nothing resampled), hourly from F001 to F072 and 3-hourly to
F120 from the 00Z cycle, complete about five hours after the cycle. The
Finnish Meteorological Institute's SILAM v6.1 atmospheric composition and
air-quality forecast, read from FMI's open data on AWS. Two bundles on the
GEFS-Aerosols identities and codebooks: the surface PM2.5 (`pm25`, the
core) and PM10 (`pm10`) concentrations in µg/m³, each the total of every
aerosol the model carries (dust, sea salt, sulphate, nitrate, carbon,
fire smoke, secondary organics). Every value is the mean over the hour
ending at its time, a 3-hourly frame included; the bucket carries no
analysis, so the run starts at F001. Data: Finnish Meteorological
Institute, SILAM, CC BY 4.0.

### NCEP CFSv2 (`cfs`)

In the viewer: [`/cfs`](https://xue.ringsaturn.me/cfs).

Seasonal: ensemble member 01 of the 00Z and 12Z cycles, 6-hourly from F6 to
F6552 (39 weeks, 1092 frames), landing about 11:30Z and 23:25Z. Surface
fields on the T126 Gaussian grid (0.9375°, `gaussian` block `n` 95): the core pair, total cloud
cover, shortwave radiation, surface temperature, two sea ice fields and
10 m wind. Upper air on a regular 1° grid: sea level pressure, height,
temperature, 500 hPa vertical velocity, wind at seven levels and water
vapour flux at four. Precipitation, radiation and cloud cover are six-hour
means ending at the frame (`typeOfStatisticalProcessing` 0 in the
metadata).

### DWD ICON-EU (`iconeu`)

In the viewer: [`/iconeu`](https://xue.ringsaturn.me/iconeu).

0.0625° regular grid over Europe (23.5°W–62.5°E, 29.5°N–70.5°N), hourly
to F78 and 3-hourly to F120 from the 00 / 06 / 12 / 18 UTC cycles, landing
about 3.5 h after the cycle. A basic set: the core pair, sea level pressure,
gust (the maximum over the step ending at the frame, from F001), total
cloud cover, 10 m wind and the model terrain. Precipitation is de-accumulated from the run
total, from F001. Data: Deutscher Wetterdienst, CC BY 4.0
("Source: Deutscher Wetterdienst").

### Météo-France ARPEGE (`arpege`)

In the viewer: [`/arpege`](https://xue.ringsaturn.me/arpege).

0.25° global, hourly to F48 and 3-hourly to F102 from the 00 / 06 / 12 /
18 UTC cycles, from the surface packages of the data.gouv.fr ARPEGE 0.25°
dataset; the 00/12 UTC cycles land about 3–4 h after the cycle, the 06/18
UTC ones about 5 h. The same basic set as `iconeu`; the gust is the
maximum over the hour ending at the frame. Data: Météo-France, Licence
Ouverte / Etalab 2.0.

### JMA GSM (`gsm`)

In the viewer: [`/gsm`](https://xue.ringsaturn.me/gsm).

1.25° global (288 × 145 cells, pole to pole), 6-hourly to F132 and
12-hourly to F264 from the 00 / 12 UTC cycles: the Japan Meteorological
Agency's Global Spectral Model at the resolution JMA exchanges through WMO,
from the open data directory of GISC Tokyo. A run is complete about 6.5 h
after the cycle, when the second object (F144 to F264) lands. Published:
`tmp2m`, `prate`, `prmsl`, the 2 m relative humidity `rh2m`, the vector
pair `wind10m`, and on seventeen isobaric surfaces (1000, 925, 850, 700,
600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20 and 10 hPa) the
geopotential height (`hgt<level>`), temperature (`tmp<level>`) and wind
(`wind<level>`), with the relative humidity (`rh<level>`) and the vertical
velocity (`vvel<level>`) on the eight from 1000 to 300 hPa and the
relative vorticity (`relv<level>`, in 10⁻⁵ s⁻¹) on 925, 700, 500 and
250 hPa. `prate` is de-accumulated from the run total, the mean rate over
the six or twelve hours ending at the frame, and has no analysis frame.
The objects also carry the divergence, stream function and velocity
potential, none of them published. JMA's
higher-resolution GSM products are not open and are not used. Data: Japan
Meteorological Agency, via GISC Tokyo, essential data under the WMO data
policy.

### CMA GRAPES GEPS ensemble products (`cmageps`)

In the viewer: [`/cmageps`](https://xue.ringsaturn.me/cmageps).

0.25° global without the pole rows (1440 × 720 cells, centres 89.875°N to
89.875°S), 6-hourly to F360 from the 00 / 12 UTC cycles. Not a member
and not a deterministic run: statistics of the ensemble (CMA GRAPES GEPS
v1.3, 30 perturbed members and the control), which is all CMA exchanges.
Every field carries an `ensemble` block saying which statistic it is
(docs/bundle.md, "Ensemble").

- **The centre**, under the ids and identities the deterministic sources
  use, so it compares with them directly: the ensemble mean of the 500 hPa
  geopotential height (`hgt500`) and the mean sea level pressure (`prmsl`),
  the only centre CMA publishes of those two, and the ensemble median
  (50th percentile) of 2 m and 850 hPa temperature (`tmp2m`, `tmp850`),
  precipitation rate (`prate`: the median of the total over the six hours
  ending at the frame, divided by six; from F006), 10 m gust (`gust`, the
  instantaneous gust, published under GFS's gust identity; from F006), total
  cloud cover (`tcdc`, from F006, since the analysis file's is a field of
  zeros) and CAPE (`cape`). A median is smoother than any member, and a
  precipitation median is drier than the mean wherever only some members
  rain.
- **The quartiles** of each median field, in its unit and on its codebook:
  `tmp2mq25` / `tmp2mq75`, `tmp850q25` / `tmp850q75`, `prateq25` /
  `prateq75` (the 25th and 75th percentile six-hour totals divided by six),
  `gustq25` / `gustq75`, `tcdcq25` / `tcdcq75`, `capeq25` / `capeq75`. Half
  the members lie between them.
- **The spread** of the two mean fields: `prmslsd` (hPa, 0.1 hPa steps to
  25 hPa) and `hgt500sd` (m, 1 m steps to 250 m).
- **The probabilities** of more than 1, 5, 10, 25, 50 and 100 mm of
  precipitation in the 24 hours ending at the frame (`apcp24gt1` …
  `apcp24gt100`): the percentage of members past the threshold, at 0.5 %
  steps, from F024.

No wind components (CMA exchanges only speeds). Nothing else of the model
is exchanged: no member fields, no deterministic CMA-GFS run, no isobaric
level beyond the 850 hPa temperature and wind speed, the 500 hPa height and
the 250 hPa wind speed, and no humidity. The National Meteorological
Centre's website draws more of the same ensemble over China (stamp maps of
the 31 members, spaghetti plots, the extreme forecast index), but as images
whose reuse needs CMA's permission, so they are not a source. A run is
complete on the caches about 18–20 UTC the same day for both cycles. Data: China
Meteorological Administration (CMA), via WMO WIS2, core data under the WMO
Unified Data Policy, free and unrestricted.

## Observations (rolling windows)

A rolling window is rebuilt every few minutes; each build is a round under
`<model>.<run>/<HHMM>/`.

The East Asian windows cover the boxes below; `mrms` is drawn in
[its section](#noaa-mrms-radar-mrms) and `himawarijp` with the other imagers in [its section](#geostationary-imagers-himawari-himawarijp-goeseast-goeswest-meteosat).

```map {caption="Regional observation grids around Japan, Taiwan and Hong Kong" height="320px"}
- {name: "jma", box: {south: 20.5, west: 121, north: 45.5, east: 149}, text: "JMA precipitation nowcast, 0.005°", link: "https://xue.ringsaturn.me/jma"}
- {name: "cwa", box: {south: 17.9982, west: 115.0081, north: 28.9982, east: 126.5081}, text: "CWA radar composite, 0.0125° (cell centres)", link: "https://xue.ringsaturn.me/cwa"}
- {name: "hkonowcast", box: {south: 21.33, west: 112.955, north: 23.49, east: 115.292}, text: "HKO rainfall nowcast, about 0.019° × 0.018°", link: "https://xue.ringsaturn.me/hkonowcast"}
```

### NOAA MRMS radar (`mrms`)

In the viewer: [`/mrms`](https://xue.ringsaturn.me/mrms).

0.02° over the contiguous US (130°W–60°W, 20°N–55°N; 3500 × 1750), every
2 min, a 4 h window. Composite reflectivity
(`cref`), radar precipitation rate (`prate`) and the radar quality index
(`rqi`), thinned two to one by block maximum. `rqi` is MRMS's estimate,
0 to 1 in tenths, of how far the reflectivity near the ground can be
trusted (falling with range from the radars, under beam blockage and in the
melting layer); its code 0 marks cells outside radar coverage, which
`cref` code 0 does not tell from "no echo". The block maximum keeps the
best cell of each block.

```map {caption="The MRMS grid, 130°W–60°W, 20°N–55°N" height="300px"}
- {name: "mrms", box: {south: 20, west: -130, north: 55, east: -60}, text: "NOAA MRMS radar, 0.02°, 3500 × 1750", link: "https://xue.ringsaturn.me/mrms"}
```

### JMA precipitation nowcast (`jma`)

In the viewer: [`/jma`](https://xue.ringsaturn.me/jma).

0.005° over Japan (121–149°E, 20.5–45.5°N), every 5 min, a 24 h window. The
agency's high-resolution precipitation nowcast (高解像度降水ナウキャスト)
publishes intensity classes, not reflectivity, so it ships `prate` alone at
each class's representative rate (0.5, 3, 7.5, 15, 25, 40, 65, 100 mm/h).
Fetched through [jma-radar](https://github.com/ringsaturn/jma-radar).

### HKO rainfall nowcast (`hkonowcast`)

In the viewer: [`/hkonowcast`](https://xue.ringsaturn.me/hkonowcast).

0.019° × 0.018° over Hong Kong and the Pearl River Delta (112.955–115.292°E,
21.33–23.49°N, 124 × 121), one issue every twelve minutes or so. The Hong
Kong Observatory's gridded rainfall nowcast: four half-hourly accumulations
ending 30, 60, 90 and 120 minutes after the issue, published as `prate`,
the mean rate over each half hour (`typeOfStatisticalProcessing` 0). A
window is the newest issue alone, under the hour its first frame falls in,
and every frame of it lies ahead of the clock; there is no archive, so a
missed issue is not published. The Observatory's points are evenly spaced
in Mercator, not in latitude, and are sampled onto the regular grid by
nearest point. No reduced tier. Attribution: Hong Kong Observatory
(DATA.GOV.HK).

### CWA radar composite (`cwa`)

In the viewer: [`/cwa`](https://xue.ringsaturn.me/cwa).

0.0125° over Taiwan and its seas (921 × 881 cells, centres
115.0081–126.5081°E, 17.9982–28.9982°N), every 10 min, a 24 h window. The
Central Weather Administration's (中央氣象署) composite reflectivity of
its seven radars, dataset
[`O-A0059-001`](https://opendata.cwa.gov.tw/dataset/observation/O-A0059-001),
read from the agency's anonymous open-data bucket and published as `cref`
(dBZ). The bucket keeps about two weeks of mosaics, so a window is whole
from its first round, and a slot the agency never wrote is absent from the
time axis.
The agency publishes the grid on TWD67, from 115.0°E 18.0°N; it is moved
onto WGS84 by one offset, 0.0081° east and 0.0018° south (the mean over
the agency's station tables, which give both datums), not resampled, so
every value keeps its cell. Points with no echo and points outside radar
coverage are both missing, the codebook bottom. One reduced tier, at half resolution. Licence:
Taiwan's [Open Government Data License, version 1.0](https://data.gov.tw/license);
attribution: Central Weather Administration.

### Geostationary imagers (`himawari`, `himawarijp`, `goeseast`, `goeswest`, `meteosat`)

In the viewer: [`/himawari`](https://xue.ringsaturn.me/himawari), [`/himawarijp`](https://xue.ringsaturn.me/himawarijp), [`/goeseast`](https://xue.ringsaturn.me/goeseast), [`/goeswest`](https://xue.ringsaturn.me/goeswest), [`/meteosat`](https://xue.ringsaturn.me/meteosat).

| Source | Spacecraft | Disk | Cadence and window |
|---|---|---|---|
| `himawari` | Himawari-9 at 140.7°E (NOAA `noaa-himawari9`) | 80.7–200.7°E | 10 min, 6 h |
| `himawarijp` | Himawari-9, the same files, the tiles over Japan only | 122–148°E, 24–46°N at 0.01° | 10 min, 3 h |
| `goeseast` | GOES-19 at 75.2°W (`noaa-goes19`) | 135.2°W–15.2°W | 10 min, 6 h |
| `goeswest` | GOES-18 at 137°W (`noaa-goes18`) | 163–283°E | 10 min, 6 h |
| `meteosat` | Meteosat-12 at 0° (EUMETSAT Data Store) | 60°W–60°E | hourly, 24 h |

```map {caption="Imager extents: four disks cut at 60°S–60°N and the himawarijp box" height="360px"}
- {name: "himawari", box: {south: -60, west: 80.7, north: 60, east: -159.3}, text: "80.7–200.7°E, across the antimeridian", link: "https://xue.ringsaturn.me/himawari"}
- {name: "himawarijp", box: {south: 24, west: 122, north: 46, east: 148}, text: "122–148°E, 24–46°N at 0.01°", link: "https://xue.ringsaturn.me/himawarijp"}
- {name: "goeseast", box: {south: -60, west: -135.2, north: 60, east: -15.2}, text: "135.2°W–15.2°W", link: "https://xue.ringsaturn.me/goeseast"}
- {name: "goeswest", box: {south: -60, west: 163, north: 60, east: -77}, text: "163–283°E, across the antimeridian", link: "https://xue.ringsaturn.me/goeswest"}
- {name: "meteosat", box: {south: -60, west: -60, north: 60, east: 60}, text: "60°W–60°E", link: "https://xue.ringsaturn.me/meteosat"}
```

The disks are on a 0.04° plate carrée grid, 60°S–60°N; `himawarijp` is
Himawari-9 over a box around Japan at 0.01° (about 1.1 km, where the
visible bands' 0.5–1 km sampling shows), built from the six of the disk's
88 tiles that reach the box. All have half and quarter reduced tiers. Each publishes:

- `ir104`: 10.4 µm brightness temperature (180–332 K at 0.6 K; shown in
  °C).
- `ir039`: 3.9 µm brightness temperature (180–407.7 K at 0.9 K), the
  warmest 2 km pixel under each cell and, in the reduced tiers, the
  warmest code around each site, so a fire's hot spot is kept on the grid.
  See [`satellite.md`](satellite.md).
- `dustrgb`: the Dust RGB composite (red 12.3 − 10.4 µm, green 11.2 −
  8.6 µm, blue 10.4 µm), computed per scan by
  [shachen](https://github.com/ringsaturn/shachen); dust reads pink to
  magenta, day and night. Code 0 means no data in every gun. FCI has no
  11.2 µm channel, so Meteosat's green gun is 10.5 − 8.7 µm.
- `dustcf` (not Meteosat or `himawarijp`): the DEBRA dust confidence (Miller
  et al. 2017), 0–1, over water and inside staged emissivity regions (the
  Gobi through Japan, the US Southwest, the Saharan corridor). See
  [`satellite.md`](satellite.md).
- `zhouye` (not Meteosat or `himawarijp`): the ZHOUYE dust confidence,
  shachen's day-and-night scheme on the same chain: DEBRA's by day, and
  after dark a reading at the day's level instead of a fading one. Same
  grid, coverage and scale as `dustcf`; a second product, not a
  replacement.
- `truecolor`: one picture day and night. By day the visible picture — the
  0.64, 0.51 and 0.47 µm reflectances (0.444 µm on Meteosat) as red, green
  and blue, each divided by the cosine of the solar zenith, the molecular
  sky's scattering taken out (an analytic Rayleigh correction, faded out
  towards the terminator and the limb) and put through one brightness
  curve, the green a hybrid with the 0.86 µm band (synthesized from blue,
  red and 0.86 µm on the ABI, which has no green band). After dark white cloud over a dark
  ground: the 10.4 µm window from 280 K (clear) to 220 K (white) and, for
  fog and low cloud, the 10.4 − 3.9 µm difference as a softer grey. The two
  blend across solar zenith 80–90°. Code 0 is no data in every gun (outside
  the disk, or an input missing). Xue's own recipe (producer `xue`, version
  the recipe's). See [`satellite.md`](satellite.md).

The live windows end 15–20 min behind real time. Meteosat publishes only
the cycle on each hour: EUMETSAT releases that cycle under CC BY 4.0 and
the cycles between under terms that do not allow this use. Building it
needs `EUMETSAT_CONSUMER_KEY` / `EUMETSAT_CONSUMER_SECRET` (free at
<https://api.eumetsat.int/api-key>).

### NOAA SWPC aurora (`aurora`)

In the viewer: [`/aurora`](https://xue.ringsaturn.me/aurora).

1° global (360 × 181), every 5 min, a 12 h window. The OVATION model's
probability (percent) that aurora is visible overhead. A frame's valid
time is the model's forecast time, about an hour after the solar-wind
observation driving it, so the window is a sequence of successive
forecasts. The feed carries only its newest grid, so the window grows from
a frame cache.

## Cases only

These have no live pointer and no place in the model switch; a showcase
case ([`showcase/README.md`](../showcase/README.md)) opens them.

### Recast WOOF-WRF (`woof`)

Case: [`/showcase/fuji-woof-2026-10-10`](https://xue.ringsaturn.me/showcase/fuji-woof-2026-10-10).

A WRF-ARW nest at 500 m over Mount Fuji: a regular 0.005° grid of 79 × 61
cells, 138.54°E–138.93°E and 35.22°N–35.52°N, every cell inside the model
domain, hourly from F1 with no analysis frame. `volume=cloud3d` draws its
cloud water in 3D.

### Copernicus EFAS river discharge (`efas`, `efaswb`)

Cases: [`/showcase/valencia-2024-efas`](https://xue.ringsaturn.me/showcase/valencia-2024-efas) and [`/showcase/valencia-2024-efaswb`](https://xue.ringsaturn.me/showcase/valencia-2024-efaswb).

EFAS v5 (LISFLOOD) discharge on its 1-arcmin regular grid over Europe
(4530 × 2970 cells, 25.25°W–50.25°E and 22.75°N–72.25°N; a case ships a
crop), six-hourly from +6 to +120 h. `efas` is the forecast forced by the
ECMWF HRES; `efaswb` is the water-balance run forced by observations, the
analysis the forecast starts from, on the same grid and axis. A case opens
them on the return-period class.

### ECMWF ERA5 (`era5`)

Cases: [`/showcase/sumatra-haze-2026-era5`](https://xue.ringsaturn.me/showcase/sumatra-haze-2026-era5) and [`/showcase/arxan-fire-2026`](https://xue.ringsaturn.me/showcase/arxan-fire-2026).

The reanalysis (`reanalysis-single-levels`), hourly on the 0.25° grid over a
window of up to 1440 hours from any hour; every frame is an analysis. A case
ships a crop of the 2 m temperature and dew point, the 10 m wind and the
hourly gust maximum.

[`/showcase/global-warming-1979-2025`](https://xue.ringsaturn.me/showcase/global-warming-1979-2025)
is the same reanalysis as annual means: the 2 m temperature of each year
from 1979 to 2025 minus its mean over those 47 years, on the whole 0.25°
grid, one frame a year. Its one bundle is `tmpa2m` (2 m temperature anomaly,
GRIB2 0/0/9 at 2 m above ground, a difference of temperatures in °C, a
sixteenth of a degree a code from −8 °C), a registered variable that no
source publishes in its runs; the series store beside it holds each cell's
47 years. The record is built from monthly means of the hourly fields, held
to a tenth of a degree and cut into months in local solar time, and the
anomaly is against the record's own years, which is another baseline than
1850–1900 or 1991–2020.

ERA5 is licensed CC BY 4.0. Contains modified Copernicus Climate Change
Service information 2026. Neither the European Commission nor ECMWF is
responsible for any use that may be made of the Copernicus information or
data it contains. Hersbach et al. (2023): ERA5 hourly data on single levels
from 1940 to present, Copernicus Climate Change Service Climate Data Store,
doi:10.24381/cds.adbb2d47.

### Copernicus CAMS aerosol analyses (`cams`)

Case: [`/showcase/sumatra-haze-2026-cams`](https://xue.ringsaturn.me/showcase/sumatra-haze-2026-cams).

The global composition analyses (`global-composition-analysis`) on the 0.4°
grid, three-hourly over a window of up to 1440 hours; each frame is a 00Z or
12Z cycle's analysis or its +3/+6/+9 h step. Total and organic optical depth
(`aod`, `aodorg`) and surface PM2.5 (`pm25`).

### NOAA MRMS 3D reflectivity (`mrms3d`)

Case: [`/showcase/rolling-fork-2023-3d`](https://xue.ringsaturn.me/showcase/rolling-fork-2023-3d).

The MRMS mosaic's 33 constant-altitude levels, 0.5 to 19 km above mean sea
level (every 0.25 km to 3 km, 0.5 km to 9 km, 1 km above), one frame every
ten minutes from the scan at each mark, thinned by block maximum to 0.05°,
all in one `refl3d` bundle (`refl500` … `refl19000`, dBZ, GRIB2 209/9/0 on
surface 102 at the altitude in metres). The viewer draws it as a raymarched
volume (`?vexag=` sets the vertical exaggeration). The live window is
paused: its scheduled publish is disabled, and the volume is published
through showcase cases.

## Point products

Not runs, but published beside them and drawn as marks in the viewer:
tropical cyclone tracks ([`tc.md`](tc.md), hourly), airport METAR / TAF
([`airport.md`](airport.md), every ten minutes) and radiosonde soundings
([`sounding.md`](sounding.md), hourly).

## Archive depth

A showcase case can only be cut where the upstream archive reaches: GFS and
sflux to about 2021-01, ECMWF open data to about 2024-02, Himawari-9's
ISatSS tiles to 2022-12. See [`showcase/README.md`](../showcase/README.md).

---

Part of the Xue specification, licensed under [CC BY 4.0](../LICENSE-CC-BY).
