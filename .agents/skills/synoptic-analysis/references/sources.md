# Sources in the Xue catalog

Root: `https://dataset.ringsaturn.me/xue/catalog.json`. One Collection per
source at `<source>/collection.json`; its live run is `<source>/item.json`
(stable path, hrefs reaching into `../<source>.<run>/`). Only the newest run
per source is online; superseded runs are deleted within minutes to hours,
so never cache a run URL across a session. The authoritative per-source
facts are `docs/sources.md` in the xue repository; `xue_stac.py sources`
lists what the catalog serves now.

## Forecast models

| id | model | grid | cycles | axis (frames) | lands after cycle | isobaric levels |
|---|---|---|---|---|---|---|
| `gfs` | NOAA GFS | 0.25° global, 1440×721 | 00/06/12/18Z | hourly to F120, 3-hourly to F240 (161) | ~4 h | 21 levels, 1000–100 hPa |
| `ecmwf` | ECMWF IFS open data | 0.25° global | 00/06/12/18Z | 3-hourly to F144, 6-hourly to F240 (65) | ~7–8 h | 1000/925/850/700/600/500/400/300/250/200/150/100 |
| `ifs` | ECMWF IFS open data at 0.1° | 0.1° global, 3600×1801 | 00/06/12/18Z | as `ecmwf` (65) | ~2 h after `ecmwf` | as `ecmwf` |
| `aifs` | ECMWF AIFS Single (data-driven) | 0.25° global | 00/06/12/18Z | 6-hourly to F360 (61) | ~5.5 h | 850/700/500/250 height, 925/850/500 T, no RH |
| `ifshres` | ECMWF IFS HRES 9 km via Open-Meteo | 0.1° global, 3600×1801 | 00/12Z only | hourly to F90, 3-hourly to F144, 6-hourly to F360 (145) | ~6.5 h | none |
| `sflux` | GFS surface fluxes | ~0.117° Gaussian | 00/06/12/18Z | as GFS | ~4 h | none |
| `hrrr` | NOAA HRRR 3 km | 3 km Lambert conformal over CONUS, 1799×1059, no wrap (runs published earlier: 0.03°, 2441×1051) | every hour | hourly to F18 (19) | ~1.5 h | 925/850/700/500 heights and temps |
| `rrfs` | NOAA RRFS 3 km | HRRR's grid | 00/06/12/18Z | hourly to F84 (85) | ~3.5 h | 850/700/500/250 height, 925/850/500 T |
| `woofnam` | WOOF-NAM by Recast (a GPU port of the retired NAM; not an official NOAA forecast) | 12.19 km Lambert conformal over North America, 614×428 | 00/06/12/18Z | hourly to F84 (85) | ~4 h 20 min | 850/700/500/250 height, 925/850/500 T |
| `iconeu` | DWD ICON-EU | 0.0625° over Europe, 23.5°W–62.5°E, 29.5–70.5°N | 00/06/12/18Z | hourly to F78, 3-hourly to F120 (93) | ~3.5 h | none |
| `arpege` | Météo-France ARPEGE | 0.25° global | 00/06/12/18Z | hourly to F48, 3-hourly to F102 (67) | 3–4 h (00/12Z), ~5 h (06/18Z) | none |
| `gsm` | JMA GSM, as exchanged through WMO | 1.25° global, 288×145 | 00/12Z | 6-hourly to F132, 12-hourly to F264 (34) | ~6.5 h | 17 levels, 1000–10 hPa |
| `cmageps` | CMA GRAPES GEPS ensemble *statistics* (no member) | 0.25° global without the pole rows, 1440×720 | 00/12Z | 6-hourly to F360 (61) | both cycles ~18–20 UTC the same day | 850 hPa T, 500 hPa height only |
| `cfs` | NCEP CFSv2, member 01 (seasonal) | T126 Gaussian (surface), 1° (upper air) | 00/12Z | 6-hourly F6 to F6552, 39 weeks (1092) | ~11.5 h | height 1000/850/700/500/200, T also 250, wind on seven from 1000 to 200 |
| `gefsaero` | NOAA GEFS-Aerosols | 0.25° global | 00/06/12/18Z | 3-hourly to F120 (41) | ~6 h | none |
| `cmadust` | CMA-CW/DUST sand and dust (WMO SDS-WAS Asian Center) | 0.15° over Asia, 25–150.1°E, 15–60°N | 00/12Z | hourly to F72, 3-hourly to F168 (105) | ~7.25 h | none |
| `silam` | FMI SILAM global air quality | 0.2° global, 1800×897 | 00Z only | hourly F1–F72, 3-hourly to F120 (88) | ~5 h | none |

Bundles (store keys) per model:

- **GFS** (133): `hgt tmp rh wind` on all 21 levels (`hgt500`, `wind250`, …); surface `tmp2m dpt2m aptmp2m prate ptype cpofp fzlvl prmsl gust tcdc lcdc mcdc hcdc cape cin vis pwat hpbl tmpsfc icec icetk orog`; `vvel850 vvel700 vvel500 thetae850 cat300 cat250 cat200`; waves `htsgw perpw wvhgt wvper swhgt swper` + vectors `wave windwave swell`; soil `tsoil1`–`tsoil4`, `soilw1`–`soilw4`; vectors `wind10m wind100m qflux850`.
- **GFS column store** (`columns` asset, `columns.zarr`, every frame; read with `scripts/xue_columns.py`): `tmp rh hgt ugrd vgrd` on 21 levels (1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100 hPa) + `tmp2m dpt2m prmsl orog ugrd10m vgrd10m cape cin`; the only source with full profiles (model soundings, cross-sections).
- **ECMWF** (88): `hgt tmp rh wind` on its 12 levels; surface `tmp2m dpt2m prate ptypeec prmsl gust tcdc cape tmpsfc icetk orog`; `vvel850 vvel700 vvel500 thetae850 cat300 cat250 cat200`; `htsgw perpw` + `wave`; soil 1–4; `wind10m qflux850`; and from the ensemble the spreads `prmslsd hgt500sd tmp850sd` and the 24 h precipitation probabilities `apcp24gt1 apcp24gt5 apcp24gt10 apcp24gt25 apcp24gt50 apcp24gt100`. Its `gust` is the interval maximum ending at the frame and has no analysis frame; `cape` is most-unstable CAPE; `perpw` is the peak period.
- **IFS 0.1°** (79): ECMWF less the nine ensemble bundles (spreads and probabilities).
- **AIFS** (32): `tmp2m dpt2m prate prmsl hgt850 hgt700 hgt500 hgt250 tmp925 tmp850 tmp500 tcdc lcdc mcdc hcdc vvel850 vvel700 vvel500 thetae850 tmpsfc htsgw tsoil1 tsoil2 soilw1 soilw2 orog` + vectors `wind10m wind925 wind850 wind250 qflux850 wave`. `prate` is a six-hour mean rate.
- **IFS HRES** (15): `tmp2m prate dswrf prmsl gust tcdc lcdc mcdc hcdc cape vis dpt2m tmpsfc icetk wind10m`. `prate`, `dswrf`, `gust` have no analysis frame (series starts at F1).
- **SFLUX** (5): `tmp2m prate dswrf orog wind10m`.
- **HRRR** (26): `tmp2m prate prmsl hgt850 hgt700 hgt500 tmp925 tmp850 tmp500 gust tcdc lcdc mcdc hcdc cape vis dpt2m cpofp fzlvl cref orog` + `wind10m wind80m wind925 wind850 wind250`. `cref` is *forecast* composite reflectivity. Winds are east and north. On a run published on the older regular grid, corners of the rectangle outside the Lambert domain repeat the edge cell and are not forecast.
- **RRFS** (31): HRRR's set plus `hgt250`, and the smoke and dust the model carries inline: near-surface `smokesfc`, `dustfine` (under 2.5 µm), `dustcoarse` (2.5–10 µm), µg/m³, and the column optical thickness `aotk` (no species or wavelength, so not `aod`). Its `prmsl` is NCEP's Shuell reduction (`MSLET`).
- **WOOF-NAM** (23): `tmp2m dpt2m prate prmsl hgt850 hgt700 hgt500 hgt250 tmp925 tmp850 tmp500 gust tcdc cape vis cref fzlvl orog` + `wind10m wind80m wind925 wind850 wind250`. `prate` is the hourly mean from F1; no layer cloud.
- **ICON-EU** (7) and **ARPEGE** (7): `tmp2m prate prmsl gust tcdc orog wind10m`. `prate` is de-accumulated from F1; ICON-EU's gust is the maximum over the step ending at the frame, ARPEGE's over the hour.
- **GSM** (76): `tmp2m prate prmsl rh2m wind10m`; `hgt tmp wind` on 17 levels (1000, 925, 850, 700, 600, 500, 400, 300, 250, 200, 150, 100, 70, 50, 30, 20, 10 hPa); `rh` and `vvel` on the eight from 1000 to 300 hPa; relative vorticity `relv925 relv700 relv500 relv250` (10⁻⁵ s⁻¹). `prate` is the mean over the six or twelve hours ending at the frame, no analysis frame.
- **CMA GEPS** (28): every field carries an `ensemble` block. Ensemble mean `hgt500 prmsl` with spreads `hgt500sd prmslsd`; ensemble median `tmp2m tmp850 prate gust tcdc cape` with quartiles `<id>q25` / `<id>q75`; 24 h precipitation probabilities `apcp24gt1` … `apcp24gt100` (from F24). No wind components. A median is smoother than any member and drier than the mean where only some members rain.
- **CFS** (32): surface `tmp2m prate tcdc dswrf tmpsfc icec icetk` + `wind10m`; upper air `prmsl hgt1000 hgt850 hgt700 hgt500 hgt200 tmp1000 tmp850 tmp700 tmp500 tmp250 tmp200 vvel500` + `wind1000 wind925 wind850 wind700 wind500 wind250 wind200 qflux925 qflux850 qflux700 qflux500`. Precipitation, radiation and cloud are six-hour means ending at the frame. One member: a seasonal tendency, not a day-to-day forecast past two weeks.
- **GEFS-Aerosols** (9): optical depth at 550 nm `aod aoddust aodsalt aodsulf aodorg aodbc`; surface `pm25 pm10 pm10dust` (µg/m³).
- **CMA-CW/DUST** (2): surface dust concentration `dustsfc` (µg/m³, every particle size; not `pm10dust`) and `aoddust`. An optical depth past 5 takes the overflow code.
- **SILAM** (2): surface `pm25` and `pm10` (µg/m³, every aerosol the model carries), hourly means ending at the frame.

Which model to use:

- Global synoptic pattern out to 10 days: GFS (hourly, most fields) and
  ECMWF (usually the better medium-range skill). Read both and report where
  they disagree; that is the confidence statement. ARPEGE and GSM are
  further independent global opinions over shorter or coarser axes; CMA
  GEPS gives an ensemble spread and rain probabilities to day 15.
- Beyond day 10: AIFS, IFS HRES, CMA GEPS and GSM reach F264–F360. AIFS is
  smoother (data-driven) and has no RH or CAPE; IFS HRES has no upper air.
  CFS is a single seasonal member: use it only for week-scale tendencies.
- Surface detail (coastal wind, temperature in terrain, precipitation
  gradients): IFS HRES and `ifs` at 0.1°, ICON-EU at 0.0625° over Europe,
  and HRRR / RRFS at 3 km over the US (RRFS to F84). WOOF-NAM covers North
  America to F84 at 12 km.
- Dust, smoke and air quality: GEFS-Aerosols (global), CMA-CW/DUST (Asian
  dust), SILAM (global PM), RRFS (US smoke and dust).
- Solar radiation: SFLUX, IFS HRES and CFS.

## Observations (rolling windows, `xue:observation: true`)

| id | what | grid | cadence | window | latency |
|---|---|---|---|---|---|
| `mrms` | NOAA MRMS radar mosaic, CONUS: `cref` (dBZ), `prate` (mm/h), `rqi` (radar quality index; 0 marks no coverage) | 0.02°, 130°W–60°W, 20–55°N | 2 min (scans every 4–6 min) | last 3–4 h | ~3 min |
| `jma` | JMA precipitation nowcast analysis, Japan: `prate` only, class representative rates 0.5/3/7.5/15/25/40/65/100 mm/h | 0.005°, 121–149°E, 20.5–45.5°N | 5 min | last 23–24 h | minutes |
| `cma` | CMA radar mosaic, China: `cref` | 0.0439°, 67.5–146.25°E, 11.25–56.25°N | 6 min | last 2–3 h | 20–30 min |
| `cwa` | CWA radar composite, Taiwan: `cref` (no echo and no coverage are both missing) | 0.0125°, 115.0–126.5°E, 18.0–29.0°N | 10 min | last 23–24 h | minutes |
| `hkonowcast` | HKO gridded rainfall nowcast, Hong Kong and the Pearl River Delta: `prate`, the mean over each half hour of the next two hours | ~0.019°, 112.96–115.29°E, 21.33–23.49°N | ~12 min (one issue per window) | the newest issue only, all frames ahead of the clock | minutes |
| `himawari` | Himawari-9 AHI (140.7°E): `ir104` (K), `ir039` (K), `dustrgb` (3 guns), `dustcf`, `zhouye`, `truecolor` (3 guns: visible by day, infrared cloud over a dark ground by night) | 0.04°, 80.7°E–200.7°E (past 180), 60°S–60°N | 10 min | last 5–6 h | 15–20 min |
| `himawarijp` | Himawari-9 AHI over Japan: `ir104`, `ir039`, `dustrgb`, `truecolor` | **0.01°**, 122–148°E, 24–46°N | 10 min | last 2–3 h | 15–20 min |
| `goeseast` | GOES-19 ABI (75.2°W): same six | 0.04°, 135.2°W–15.2°W | 10 min | last 5–6 h | ~15 min |
| `goeswest` | GOES-18 ABI (137°W): same six | 0.04°, 163°E–283°E (past 180) | 10 min | last 5–6 h | ~15 min |
| `meteosat` | Meteosat-12 FCI (0°): `ir104`, `ir039`, `dustrgb`, `truecolor` | 0.04°, 60°W–60°E | **hourly** | last 24 h | ~1 h |
| `aurora` | NOAA SWPC OVATION: `aurora`, probability (%) of aurora visible overhead | 1° global | 5 min | last 12 h | a frame is the model's forecast ~1 h ahead of its solar-wind input |

An observation Item's `datetime` / `xue:runTime` is the window's *first*
hour, not an analysis time; the `time` coordinate is the observation time.
The window's newest frame is `end_datetime`. Rolling-window rounds live one
directory deeper (`mrms.<run>/<HHMM>/`), which the live Item's hrefs
already handle. Satellite stores carry longitudes past 180 on the disks
that cross the antimeridian; select with 180–360 longitudes there.

## Point products

| id | what | files | cadence |
|---|---|---|---|
| `sounding` | radiosonde ascents from the WIS2 GTS gateways, ~490 stations, thinned TEMP levels | `index.json` (stations, headline t500/td500/freezing level/PW, byte spans), `soundings.jsonl` | hourly issue, ascents at 00/12Z |
| `airport` | METAR (24 h) + TAF from NOAA AWC, ~5500 airports | `index.json` (16-value rows), `history.jsonl` | every 10 min |
| `synop` | surface weather stations of national networks (JMA AMeDAS, DWD, HKO), 24 h of records in SI units | `index.json`, one NDJSON file and one stations file per network | every 10 min |
| `aq` | air-quality stations (AirNow, HKSAR EPD), hourly pollutant means, 24 h | `index.json`, one NDJSON file and one stations file per network | twice an hour |
| `fire` | NASA FIRMS VIIRS and MODIS active fires, a seven-day window | `index.json`, one NDJSON file per sensor, one UTC hour per line | hourly |
| `alerts` | weather warnings in force from national services (NWS, JMA, ECCC, MeteoAlarm, CMA, HKO, CWA), one category list and five-level scale | `index.json`, one NDJSON file per network | every 5 min |
| `tc` | tropical cyclone tracks: best tracks (IBTrACS + NHC/JTWC working), agency forecasts, GFS/ECMWF/GEFS/ENS model tracks | `index.json` (storms), `<storm id>.json` | hourly |

A station's line is one HTTP Range request (`offset`/`length` in the
index); `xue_stac.py` does it for soundings, airports and storms, and
`xue_stac.py fires` reads the fire product. Sounding values are fixed point:
`p` Pa, `z` gpm, `t`/`td` K×100, `ws` m/s×10, `−32768` missing. TC `vmax`
is m/s (1-min for NHC/JTWC, 10-min for other agencies), `pmin` hPa; storm
ids are ATCF (`WP242026`) or `x-<basin>-<hour>-<n>` for unnumbered systems.
The product specifications (`docs/synop.md`, `aq.md`, `fire.md`,
`alerts.md` in the xue repository) give each line's fields.

## Showcase

`showcase/collection.json` lists historical cases (heat dome 2021, Ida
2021, quad-state tornado 2021, ...). Each case Item has the same asset shape
as a run, `xue:eventTime`, `xue:tags`, and an English `description` written
by the maintainer. Use a case only when the user asks about that past event.
Some sources appear only in cases, with no live run: `woof` (a 500 m WRF
nest), `efas` / `efaswb` (river discharge), `era5` (reanalysis), `cams`
(aerosol analyses) and `mrms3d` (3D radar reflectivity, whose live window
is paused).

## Attribution (required in any published output)

NOAA GFS / GEFS-Aerosols / CFS / HRRR / RRFS / MRMS / GOES / SWPC aurora:
public domain, name the source. ECMWF open data (`ecmwf`, `ifs`) and AIFS:
CC BY 4.0, "Contains modified ECMWF open data". IFS HRES: "Adapted from
ECMWF IFS by ECMWF, licensed under CC BY 4.0", via Open-Meteo. ICON-EU:
"Source: Deutscher Wetterdienst", CC BY 4.0. ARPEGE: Météo-France,
Licence Ouverte / Etalab 2.0. GSM: Japan Meteorological Agency, via GISC
Tokyo. WOOF-NAM: "WOOF-NAM by Recast", CC BY 4.0, not an official NOAA
forecast. CMA GEPS and CMA-CW/DUST: China Meteorological Administration,
via WMO WIS2 (WMO Unified Data Policy). SILAM: Finnish Meteorological
Institute, CC BY 4.0. JMA nowcast: 出典：気象庁ホームページ, regridded and
reclassified. HKO nowcast: Hong Kong Observatory (DATA.GOV.HK). CWA radar:
Central Weather Administration (中央氣象署), Open Government Data License
1.0. Himawari: JMA imagery distributed by NOAA. Meteosat: "Contains
modified EUMETSAT Meteosat data <year>". CMA radar: CMA / NMC product.
Soundings: WMO Unified Data Policy. Airports: NWS. Surface stations, air
quality and warnings: each record names its network or issuing service.
Fires: NASA FIRMS. Tracks: the agencies' own terms plus CC BY 4.0. None of
the agencies endorses the derivative.
