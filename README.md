# 雪 / Xue

[![test](https://github.com/ringsaturn/xue/actions/workflows/test.yml/badge.svg)](https://github.com/ringsaturn/xue/actions/workflows/test.yml)
[![docs](https://github.com/ringsaturn/xue/actions/workflows/deploy-pages.yml/badge.svg)](https://xue.ringsaturn.me/docs/)

> Xue (雪, pronounced /ɕɥɛ/, roughly "shweh"), Chinese for snow.

[![ECMWF 250 hPa wind on the globe, five days of the East Asian jet](docs/media/globe-jet.avif)](https://xue.ringsaturn.me/ecmwf?type=wind250&theme=dark&projection=globe#map=2.35/38/120)

Live weather models, radar and satellite, played back in the browser:
<https://xue.ringsaturn.me>

Documentation: <https://xue.ringsaturn.me/docs/>.

- Forecasts from GFS, ECMWF IFS and AIFS, HRRR, ICON-EU, ARPEGE, JMA GSM, the CMA GRAPES GEPS
  ensemble (median, quartiles, spread, precipitation probabilities) and CFSv2: temperature,
  precipitation, wind particles, isobars, upper-air charts, clear-air
  turbulence; skew-T soundings and point meteograms anywhere.
- Observations: MRMS, NEXRAD and JMA radar; Himawari, GOES and
  Meteosat imagery with dust products; METAR, soundings, typhoon tracks.
- A globe with terrain, 3D radar volumes, and replays of past events
  ([showcase](https://xue.ringsaturn.me/showcase)).

The title in the top-left corner switches between sources.

| | |
|---|---|
| [![ECMWF 850 hPa water vapour flux over the Pacific and North America](docs/media/ecmwf-qflux.avif)](https://xue.ringsaturn.me/ecmwf?type=qflux850&theme=dark#map=2.5/33/-115) | [![GFS precipitation setup: rain rate, isobars, warm moist inflow and frontal zones over the eastern United States](docs/media/precip-setup.avif)](https://xue.ringsaturn.me/gfs?type=precipsetup#map=4.3/38/-80) |
| ECMWF 850 hPa water vapour flux | GFS precipitation setup: rain rate, isobars, warm inflow, fronts |
| [![IFS 0.1° 2 m temperature draped over 3D terrain around Mount Fuji](docs/media/fuji-tmp.avif)](https://xue.ringsaturn.me/ifs?type=tmp2m&terrain=2#map=10.2/35.36/138.73/-60/62) | [![Workbench: 250 hPa wind with a cross-section through the jet, a model sounding and a time-height section](docs/media/workbench-jet.avif)](https://xue.ringsaturn.me/workbench?model=ecmwf&section=52,132,18,138&point=34,135.5&fill=wind&p=250&theme=dark) |
| IFS 0.1° 2 m temperature on 3D terrain, Mount Fuji | Workbench: cross-section, sounding and time-height section |

The viewer reads only static files. Every run is a set of per-variable Zarr v3
stores laid out for playback (quantized single-byte planes, small spatial
tiles × six consecutive steps per chunk, one shard per variable;
[`docs/zarr-profile.md`](docs/zarr-profile.md)) with a STAC catalog,
published as static files on a CDN. The page reads them with HTTP Range
requests: a Rust WebAssembly worker decodes chunks on demand, and a WebGL2
layer projects and colours them on the GPU. The same stores open in
Python with `xarray`. Code is MIT or Apache-2.0.
The earlier single-file container, `.xue` ([`docs/format.md`](docs/format.md)),
is no longer published and every decoder still reads it.

## Sources

| Source | Grid · cadence | Newest run (UTC) |
|---|---|---|
| [NOAA GFS](https://xue.ringsaturn.me/gfs) (`gfs`) | 0.25° global · hourly to F120, 3-hourly to F240 | <a href="https://dataset.ringsaturn.me/xue/latest.json"><img alt="the newest gfs run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest.json&query=%24.runTime&label=&color=0b7cbd&style=flat-square&cacheSeconds=600" width="170"></a> |
| [GFS surface flux](https://xue.ringsaturn.me/sflux) (`sflux`) | ~13 km Gaussian global · as GFS | <a href="https://dataset.ringsaturn.me/xue/latest-sflux.json"><img alt="the newest sflux run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-sflux.json&query=%24.runTime&label=&color=2b6cb0&style=flat-square&cacheSeconds=600" width="170"></a> |
| [ECMWF IFS open data](https://xue.ringsaturn.me/ecmwf) (`ecmwf`) | 0.25° global · 3-hourly to F144, 6-hourly to F240 | <a href="https://dataset.ringsaturn.me/xue/latest-ecmwf.json"><img alt="the newest ecmwf run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-ecmwf.json&query=%24.runTime&label=&color=1f6f8b&style=flat-square&cacheSeconds=600" width="170"></a> |
| [ECMWF IFS open data 0.1°](https://xue.ringsaturn.me/ifs) (`ifs`) | 0.1° global · as `ecmwf`, two hours later | <a href="https://dataset.ringsaturn.me/xue/latest-ifs.json"><img alt="the newest ifs run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-ifs.json&query=%24.runTime&label=&color=2b8ca8&style=flat-square&cacheSeconds=600" width="170"></a> |
| [ECMWF AIFS Single](https://xue.ringsaturn.me/aifs) (`aifs`) | 0.25° global · 6-hourly to F360 | <a href="https://dataset.ringsaturn.me/xue/latest-aifs.json"><img alt="the newest aifs run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-aifs.json&query=%24.runTime&label=&color=3c7a89&style=flat-square&cacheSeconds=600" width="170"></a> |
| [ECMWF IFS HRES via Open-Meteo](https://xue.ringsaturn.me/ifshres) (`ifshres`) | 0.1° global · hourly to F090, then 3- and 6-hourly to F360; 00Z/12Z | <a href="https://dataset.ringsaturn.me/xue/latest-ifshres.json"><img alt="the newest ifshres run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-ifshres.json&query=%24.runTime&label=&color=2a9d8f&style=flat-square&cacheSeconds=600" width="170"></a> |
| [NOAA HRRR](https://xue.ringsaturn.me/hrrr) (`hrrr`) | 3 km Lambert contiguous US · hourly to F18, hourly cycles | <a href="https://dataset.ringsaturn.me/xue/latest-hrrr.json"><img alt="the newest hrrr run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-hrrr.json&query=%24.runTime&label=&color=7b4ea3&style=flat-square&cacheSeconds=600" width="170"></a> |
| [NOAA RRFS with smoke and dust](https://xue.ringsaturn.me/rrfs) (`rrfs`) | 3 km Lambert contiguous US · hourly to F84 | <a href="https://dataset.ringsaturn.me/xue/latest-rrfs.json"><img alt="the newest rrfs run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-rrfs.json&query=%24.runTime&label=&color=8e5fb0&style=flat-square&cacheSeconds=600" width="170"></a> |
| [WOOF-NAM by Recast](https://xue.ringsaturn.me/woofnam) (`woofnam`) | 12 km Lambert North America · hourly to F84; not a NOAA forecast | <a href="https://dataset.ringsaturn.me/xue/latest-woofnam.json"><img alt="the newest woofnam run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-woofnam.json&query=%24.runTime&label=&color=a06bb8&style=flat-square&cacheSeconds=600" width="170"></a> |
| [DWD ICON-EU](https://xue.ringsaturn.me/iconeu) (`iconeu`) | 0.0625° Europe · hourly to F78, 3-hourly to F120 | <a href="https://dataset.ringsaturn.me/xue/latest-iconeu.json"><img alt="the newest iconeu run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-iconeu.json&query=%24.runTime&label=&color=5a6b8c&style=flat-square&cacheSeconds=600" width="170"></a> |
| [Météo-France ARPEGE](https://xue.ringsaturn.me/arpege) (`arpege`) | 0.25° global · hourly to F48, 3-hourly to F102 | <a href="https://dataset.ringsaturn.me/xue/latest-arpege.json"><img alt="the newest arpege run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-arpege.json&query=%24.runTime&label=&color=3d5a98&style=flat-square&cacheSeconds=600" width="170"></a> |
| [JMA GSM](https://xue.ringsaturn.me/gsm) (`gsm`) | 1.25° global · 6-hourly to F132, 12-hourly to F264; 00Z/12Z | <a href="https://dataset.ringsaturn.me/xue/latest-gsm.json"><img alt="the newest gsm run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-gsm.json&query=%24.runTime&label=&color=c0392b&style=flat-square&cacheSeconds=600" width="170"></a> |
| [CMA GRAPES GEPS ensemble](https://xue.ringsaturn.me/cmageps) (`cmageps`) | 0.25° global · 6-hourly to F360; 00Z/12Z | <a href="https://dataset.ringsaturn.me/xue/latest-cmageps.json"><img alt="the newest cmageps run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-cmageps.json&query=%24.runTime&label=&color=b5523b&style=flat-square&cacheSeconds=600" width="170"></a> |
| Recast WOOF-WRF (`woof`) | 0.005° (500 m) nest over Mount Fuji · hourly from F1 | showcase cases only, no live run |
| [NOAA GEFS-Aerosols](https://xue.ringsaturn.me/gefsaero) (`gefsaero`) | 0.25° global · 3-hourly to F120 | <a href="https://dataset.ringsaturn.me/xue/latest-gefsaero.json"><img alt="the newest gefsaero run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-gefsaero.json&query=%24.runTime&label=&color=8a6d3b&style=flat-square&cacheSeconds=600" width="170"></a> |
| [CMA-CW/DUST sand and dust](https://xue.ringsaturn.me/cmadust) (`cmadust`) | 0.15° Asia · hourly to F72, 3-hourly to F168; 00Z/12Z | <a href="https://dataset.ringsaturn.me/xue/latest-cmadust.json"><img alt="the newest cmadust run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-cmadust.json&query=%24.runTime&label=&color=a0703c&style=flat-square&cacheSeconds=600" width="170"></a> |
| [FMI SILAM air quality](https://xue.ringsaturn.me/silam) (`silam`) | 0.2° global · hourly F1–F72, 3-hourly to F120; 00Z | <a href="https://dataset.ringsaturn.me/xue/latest-silam.json"><img alt="the newest silam run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-silam.json&query=%24.runTime&label=&color=b08a4a&style=flat-square&cacheSeconds=600" width="170"></a> |
| [NCEP CFSv2](https://xue.ringsaturn.me/cfs) (`cfs`) | T126 Gaussian / 1° global · 6-hourly F6–F6552 (39 weeks); 00Z/12Z | <a href="https://dataset.ringsaturn.me/xue/latest-cfs.json"><img alt="the newest cfs run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-cfs.json&query=%24.runTime&label=&color=4f7942&style=flat-square&cacheSeconds=600" width="170"></a> |
| [NOAA MRMS radar](https://xue.ringsaturn.me/mrms) (`mrms`) | 0.02° contiguous US · 2 min, rolling 4 h | <a href="https://dataset.ringsaturn.me/xue/latest-mrms.json"><img alt="the newest mrms run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-mrms.json&query=%24.runTime&label=&color=b7472a&style=flat-square&cacheSeconds=600" width="170"></a> |
| [JMA precipitation nowcast](https://xue.ringsaturn.me/jma) (`jma`) | 0.005° Japan · 5 min, rolling 24 h | <a href="https://dataset.ringsaturn.me/xue/latest-jma.json"><img alt="the newest jma run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-jma.json&query=%24.runTime&label=&color=c25b2c&style=flat-square&cacheSeconds=600" width="170"></a> |
| [HKO rainfall nowcast](https://xue.ringsaturn.me/hkonowcast) (`hkonowcast`) | 0.019° × 0.018° Hong Kong · the newest issue, 30–120 min ahead | <a href="https://dataset.ringsaturn.me/xue/latest-hkonowcast.json"><img alt="the newest hkonowcast run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-hkonowcast.json&query=%24.runTime&label=&color=b5523b&style=flat-square&cacheSeconds=600" width="170"></a> |
| [CWA radar composite](https://xue.ringsaturn.me/cwa) (`cwa`) | 0.0125° Taiwan · 10 min, rolling 24 h | <a href="https://dataset.ringsaturn.me/xue/latest-cwa.json"><img alt="the newest cwa run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-cwa.json&query=%24.runTime&label=&color=a64b2a&style=flat-square&cacheSeconds=600" width="170"></a> |
| [Himawari-9](https://xue.ringsaturn.me/himawari) (`himawari`) | 0.04° disk at 140.7°E · 10 min, rolling 6 h | <a href="https://dataset.ringsaturn.me/xue/latest-himawari.json"><img alt="the newest himawari run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-himawari.json&query=%24.runTime&label=&color=6d597a&style=flat-square&cacheSeconds=600" width="170"></a> |
| [Himawari-9 over Japan](https://xue.ringsaturn.me/himawarijp) (`himawarijp`) | 0.01° Japan box, 24–46°N 122–148°E · 10 min, rolling 3 h | <a href="https://dataset.ringsaturn.me/xue/latest-himawarijp.json"><img alt="the newest himawarijp run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-himawarijp.json&query=%24.runTime&label=&color=6d597a&style=flat-square&cacheSeconds=600" width="170"></a> |
| [GOES-19 East](https://xue.ringsaturn.me/goeseast) (`goeseast`) | 0.04° disk at 75.2°W · 10 min, rolling 6 h | <a href="https://dataset.ringsaturn.me/xue/latest-goeseast.json"><img alt="the newest goeseast run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-goeseast.json&query=%24.runTime&label=&color=5c677d&style=flat-square&cacheSeconds=600" width="170"></a> |
| [GOES-18 West](https://xue.ringsaturn.me/goeswest) (`goeswest`) | 0.04° disk at 137°W · 10 min, rolling 6 h | <a href="https://dataset.ringsaturn.me/xue/latest-goeswest.json"><img alt="the newest goeswest run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-goeswest.json&query=%24.runTime&label=&color=5c677d&style=flat-square&cacheSeconds=600" width="170"></a> |
| [Meteosat-12](https://xue.ringsaturn.me/meteosat) (`meteosat`) | 0.04° disk at 0° · hourly, rolling 24 h | <a href="https://dataset.ringsaturn.me/xue/latest-meteosat.json"><img alt="the newest meteosat run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-meteosat.json&query=%24.runTime&label=&color=4a5d8f&style=flat-square&cacheSeconds=600" width="170"></a> |
| [NOAA SWPC aurora](https://xue.ringsaturn.me/aurora) (`aurora`) | 1° global · 5 min, rolling 12 h | <a href="https://dataset.ringsaturn.me/xue/latest-aurora.json"><img alt="the newest aurora run" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fdataset.ringsaturn.me%2Fxue%2Flatest-aurora.json&query=%24.runTime&label=&color=2e7d6f&style=flat-square&cacheSeconds=600" width="170"></a> |

The last column reads the source's live pointer: a forecast's cycle, or
the hour a rolling window starts at. Variables, grids and caveats per
source are in [`docs/sources.md`](docs/sources.md). The viewer opens a
source at its id (`https://xue.ringsaturn.me/hrrr`); `/geo` is a mosaic of
the geostationary imagers, a view rather than a dataset. Every page comes
in thirteen languages, English at the root and the others under a prefix
(`https://xue.ringsaturn.me/ja/hrrr`).

## Quick start

Requirements: Python ≥ 3.14 with [uv](https://docs.astral.sh/uv/), Node.js
≥ 22, a Rust toolchain with `wasm-pack`, and GDAL ≥ 3.8 with the GRIB
driver. Some sources need more (eccodes, om2nc, credentials); see
[`docs/contribution/setup.md`](docs/contribution/setup.md).

```sh
uv sync                   # creates .venv with NumPy and the xuepy wheel
make check                # verifies tool versions
make mvp                  # builds the latest GFS run and the frontend
make mvp MODEL=ecmwf      # or another forecast: ifs, aifs, ifshres, sflux, hrrr, rrfs, woofnam, gefsaero, cmadust, silam, cfs, iconeu, arpege, gsm, cmageps
make serve                # serves the result on 127.0.0.1
```

The public NOAA and ECMWF buckets need no credentials.

## Using the data

Everything is static files on `https://dataset.ringsaturn.me/xue/`, read
with HTTP Range requests. There is no registration and no key. If your own
code or app reads them, send a `User-Agent` that names it and a way to reach
you, and tell us what you are building or what broke in the
[issues](https://github.com/ringsaturn/xue/issues) or at <ringsaturn.me@gmail.com>.

- **STAC catalog**: `catalog.json` at the data root, one Collection per
  source with a stable live Item, an Item per run, and the showcase cases
  ([`docs/stac.md`](docs/stac.md)). The root's `index.html` lists them.
- **Zarr stores**: every bundle of a run is in one shared `bundles.zarr/`
  (and `bundles.half.zarr/`, …), a standard Zarr v3 store with CF
  `scale_factor` / `add_offset` / `_FillValue` and `time` / `latitude` /
  `longitude` coordinates, so `xarray.open_zarr` reads physical values for
  every variable with a linear codebook. A `log1p` variable (`prate` and
  the other rates and accumulations) has no CF spelling and comes back as
  codes, converted by its `xue.variable.quantization`
  ([`docs/zarr-profile.md`](docs/zarr-profile.md), [`docs/bundle.md`](docs/bundle.md)).

  ```python
  import pystac, xarray as xr

  run = next(pystac.Catalog.from_file("https://dataset.ringsaturn.me/xue/catalog.json").get_child("gfs").get_items())
  ds = xr.open_zarr(run.assets["tmp2m"].get_absolute_href(), zarr_format=3)["tmp2m"]
  ```

- **Data API** (experimental: no compatibility, reliability or freshness
  guarantee): a read-only JSON API at <https://xue-api.ringsaturn.me>
  (`/v1/catalog`, `/v1/sources/{source}`,
  `/v1/point?source=&lat=&lon=&variables=` with an optional ISO 8601
  `time` or a pinned `run`; OpenAPI at `/openapi.json`; contract in
  [`docs/api.md`](docs/api.md)). The site does not depend on it.
- **Decoders**: `pip install xuepy` (`import xue`) and the
  [`xue` crate](https://crates.io/crates/xue)
  ([API docs](https://xue.ringsaturn.me/docs/api/xue/)) read both containers.
- **Point products**: tropical cyclone tracks ([`docs/tc.md`](docs/tc.md)),
  airport METAR / TAF ([`docs/airport.md`](docs/airport.md)) and
  radiosonde soundings ([`docs/sounding.md`](docs/sounding.md)), each a
  pointer, an index and one file per issue.

## URL state

| Parameter | Values |
|---|---|
| `model` | a source id from the table (aliases such as `ifs`, `hres`, `radar`, `goes-east`), or `geo` |
| `type` | the field: `tmp2m`, `prate`, `wind10m`, `solar`, `radar`, `hgt500`, `tmp850` / `t850`, `rh700`, `qflux850` / `vapor850`, … (each isobaric field names its own level) |
| `lines` | a pressure surface drawn as contours over the field (`pressure`, `hgt500`) |
| `case` | a showcase case id; pins its dataset and run |
| `res` | `half` (alias `low`): smallest reduced tier; `full` (alias `high`): full resolution |
| `particles` | `off` hides the wind particles (also remembered per browser) |
| `stations` | `snd`, `apt`, `snd,apt` or `off`: sounding and airport marks |
| `tc`, `tcagency`, `tcmodel`, `tcmembers` | a tropical cyclone (`<id>` or `off`) and which tracks to draw |
| `backend` | `xue` reads the `.xue` container where a run still ships one |
| `lang`, `theme` | one of thirteen locales; `light` or `dark` |

Values are case-insensitive and unrecognized ones fall back to defaults.
The camera is in the fragment, `#map=<zoom>/<lat>/<lon>`; a link without
one opens on the dataset's region. Clicking the map pins a point: the
field's value, a meteogram from the same run, a skew-T from a radiosonde
within 150 km and the METARs and TAF of an airport within 40 km.

## Comparing models at a point

`/compare?lat=<deg>&lon=<deg>` lays every live forecast model at one
point on one clock: a block per model, a row per field
(`?fields=tmp2m,prate,wind10m`), five days hourly or fifteen days
three-hourly (`?span=360`), with the nearest airport's METARs above. Each
value is the model's nearest grid cell, never interpolated. The viewer's
point probe links here.

## Historical showcase

Cases are past weather events cropped to their region and hours, listed at
`/showcase` and played at `/showcase/<id>`. A case is a checked-in JSON
file under `showcase/cases/`, built with `make showcase CASE=<id>` and
published permanently. See [`showcase/README.md`](showcase/README.md).

Built on Xue: [Hong](https://hong.ringsaturn.me/), an independent project
that publishes GraphRiverCast's daily global river fields for 2000–2019 in
Xue's format and plays them in its viewer. How to build such a site:
[`docs/contribution/building-on-xue.md`](docs/contribution/building-on-xue.md).

## Documentation

The documents below are also published as a site,
<https://xue.ringsaturn.me/docs/>: the specifications at
[`/spec/`](https://xue.ringsaturn.me/docs/spec/), the developer
documentation at [`/dev/`](https://xue.ringsaturn.me/docs/dev/) and the
`xue` crate's API for `main` at
[`/api/xue/`](https://xue.ringsaturn.me/docs/api/xue/).

- Specifications: [`docs/zarr-profile.md`](docs/zarr-profile.md),
  [`docs/bundle.md`](docs/bundle.md) (bundle metadata and codebooks),
  [`docs/format.md`](docs/format.md) (the legacy `.xue` container),
  [`docs/stac.md`](docs/stac.md), [`docs/api.md`](docs/api.md) (data API),
  [`docs/encoder.md`](docs/encoder.md)
  (native encoder), [`docs/satellite.md`](docs/satellite.md),
  [`docs/tc.md`](docs/tc.md), [`docs/airport.md`](docs/airport.md),
  [`docs/sounding.md`](docs/sounding.md).
- Sources: [`docs/sources.md`](docs/sources.md).
- Developer documentation: [`docs/contribution/`](docs/contribution/README.md)
  (architecture, pipeline, setup, testing, publishing, releasing).
- Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Data and Licensing

Three things are licensed separately.

- **Code** is dual-licensed under MIT and Apache-2.0
  ([LICENSE-MIT](LICENSE-MIT) / [LICENSE-APACHE](LICENSE-APACHE)); use
  either at your option.
- **Specifications**, the documents under [`docs/`](docs/README.md) (the
  container, the Zarr profile, the STAC catalog, the point products, the
  data API), are licensed under [CC BY 4.0](LICENSE-CC-BY), as the Zarr
  specifications are. Implement them in anything; credit "the Xue
  specification (github.com/ringsaturn/xue)".
- **Published data** on `https://dataset.ringsaturn.me/xue/` (the stores,
  the catalog, pointers, indexes and point products) is derived from the
  sources listed below and keeps each source's terms, which every STAC
  Collection names under `license` and `providers`. Xue's own contribution to those
  objects (the layout, the quantization, the catalog) is licensed under
  [CC BY 4.0](LICENSE-CC-BY): credit the source as it asks and add "via
  Xue (xue.ringsaturn.me)", for example *Contains modified ECMWF open data
  (CC BY 4.0), via Xue*.

Each source's terms, the wording Xue credits it with, the services the
viewer calls (Protomaps and OpenStreetMap, Mapterhorn, NASA GIBS,
Wikidata) and the licences of the bundled software (including the ODbL
time-zone data in the viewer and the API) are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). In brief: NOAA, NASA
and the other US agencies' products are public domain (attribution
requested, no endorsement); ECMWF open data, ERA5, CAMS, DWD, FMI,
EUMETSAT and Recast data are CC BY 4.0; EFAS is under the CEMS-FLOODS
licence; Météo-France's are Licence Ouverte 2.0; WMO
core data (CMA, radiosondes) are free and unrestricted; JMA, HKO, CWA and
the warning services publish under their own open-data terms.

## Acknowledgments

This project is built with [Claude Code](https://claude.com/claude-code),
supported by a Claude Max (20x) subscription provided through Anthropic's
[Claude for OSS](https://claude.com/contact-sales/claude-for-oss) program.
Thank you.
