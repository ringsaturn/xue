# Changelog

Changes to the published contract: the specifications under `docs/`, the
formats and their schema versions, the catalog and the data API. Code
releases are the `v*` tags (the `xue` crate and the `xuepy` wheel); their
changes are in `git log`.

## 2026-12-12

- A showcase case's `timeline` admits `yearly`, a record of years, one
  frame a calendar year (`showcase/README.md`, `docs/stac.md`). The axis of
  such a case is nominal: a frame's year is the UTC year of `runTime` plus
  the frame's offset in axis units, and the stores' `time` coordinate does
  not hold it. The case's Item carries `xue:timeline: "yearly"` (the
  `stac-item` schema's enum is wider by that value), is dated by its years
  (`start_datetime` the first year's first instant, `end_datetime` the last
  year's last second, a `time` dimension with `step: "P1Y"`) and declares
  no forecast fields. A shell built before this leaves such a row out of
  its list and reads the rest of the catalog as before.
- New registered variable `tmpa2m`, the 2 m temperature anomaly (GRIB2
  0/0/9 at 2 m above ground, °C, a sixteenth of a degree a code from −8;
  `docs/bundle.md`). No source publishes it in its runs.
- New showcase case `global-warming-1979-2025` (`docs/sources.md`, `era5`):
  the ERA5 annual mean 2 m temperature from 1979 to 2025 as `tmpa2m`
  against the mean of those years, on the whole 0.25° grid, with a series
  store. It is the first case with a `yearly` timeline.

## 2026-12-11

- New product `airport-climate`, schema 1 (`docs/airport-climate.md`): the
  5th to 95th percentiles of METAR temperature at each local hour of each
  calendar day, and the mean daily highs and lows, at the airports with a
  page, from ten whole years. One edition a year,
  `airport-climate/airport-climate.<years>/`, with a Collection and an Item
  (`docs/stac.md`).
- The Zarr profile has a fifth branch, the station store (`xue_station`
  version 1; `docs/zarr-profile.md`, "Station store"). New schemas
  `station-group` and `airport-climate-index`; `store-array` admits `int16`
  and a negative `_FillValue`, and `pointer` a product name with a hyphen.
  Existing stores and their readers are unaffected.
- A reader takes the rows of a grid store's shard from the array's own
  chunk shape, so an array may be cut into bands of rows, one object each
  (`docs/zarr-profile.md`, "Reading"). `xue_profile` is unchanged: a reader
  written before this refuses such an array, and every array published so far
  is one band.
- A series array of more than 250,000,000 codes is written as bands of rows,
  `c/0/<band>/0`: the series stores of `sflux`, four shards an array. Every
  other series store is one shard an array, byte for byte as before
  (`docs/zarr-profile.md`, "Series store").

## 2026-12-03

- A run's STAC Item carries every manifest field the shell reads: the
  bundle order (`xue:bundles`), the pointer's run id (`xue:run`), each bundle's full grid on its full-tier
  assets (`xue:bundleGrid`), each reduced tier's `xue:bandwidth`, and each
  poster's bundle metadata (`xue:metadata`); `docs/stac.md` says how a
  reader rebuilds the manifest from them (segments ordered by
  `xue:segment`, the manifest asset's `?v=` checked against its
  `xue:crc32`). Every asset of a bundle names
  it in `xue:bundle`, not only a shared store's. Additive: no field
  changes meaning.
- A showcase case's Item carries the rest of its `showcase.json` row
  verbatim (`xue:dataBbox`, `xue:timeZone`, `xue:view`, `xue:markers`, …;
  `docs/stac.md`).
- New `showcase/items.json`: every case Item in one static STAC
  ItemCollection, named by the showcase Collection's `items` link
  (`docs/stac.md`).
- New schemas `stac-item` and `stac-itemcollection` (`docs/schemas/`):
  the shape of a run or case Item a viewer opens a run from, and of
  `showcase/items.json`.
- `stac-item.schema.json` admits a poster's `xue:metadata` of bundle
  metadata `schemaVersion` 1 or 2 beside 3 and 4: any version a manifest's
  poster may hold, so an Item derived from an older manifest is read
  (`docs/stac.md`). Widening: every Item valid before stays valid.

## 2026-12-01

- New source `gsm`: the JMA Global Spectral Model as JMA exchanges it
  through WMO (`docs/sources.md`). The 2 m relative humidity, the height,
  temperature and wind on 70, 50, 30, 20 and 10 hPa and the relative
  vorticity on 925, 700, 500 and 250 hPa (in 10⁻⁵ s⁻¹) are registered for
  it alone (`docs/bundle.md`).
- The root catalog no longer has a child for `nexrad`, which publishes no
  Collection (`docs/stac.md`).

## 2026-11-29

- The series companions of `gfs` (`tmp2m`, `dpt2m`, `prate`, `wind10m`,
  `prmsl`) and `sflux` (`tmp2m`, `prate`, `dswrf`, `wind10m`), and `gfs`'s
  column surface arrays for them, are sixteen-bit: one linear codebook per
  variable (`docs/bundle.md`, `docs/zarr-profile.md`).
- The data API spells a linear value with as many decimals as its
  codebook's offset and scale need (`docs/api.md`).

## 2026-11-28

- `jma` and `cwa` publish a 24-hour window; `cwa` has no half tier
  (`docs/sources.md`).
- A rolling round writes no STAC Item beside its manifest; the Collection
  points at the live Item (`docs/stac.md`).

## 2026-11-27

- New source `cwa`: the Central Weather Administration's radar composite
  over Taiwan, `cref` (`docs/sources.md`).

## 2026-11-26

- The workbench, `/workbench`: one run read in depth along a line or at a
  point, the vertical section, the sounding and the hours ahead on one
  pressure axis, from a run's column store. The viewer takes a pinned point
  and a valid time from a link, `?point=` and `?time=`
  (`web/public/llms.txt`). Nothing published changes.

## 2026-11-25

- Six more isobaric levels are registered for every isobaric family: 800,
  750, 650, 550, 450 and 350 hPa, twenty-one in all, each with a codebook of
  its own (`docs/bundle.md`).
- `gfs` publishes the height, temperature, relative humidity and wind on
  them, so on all twenty-one surfaces: 133 bundles a run. Its column store's
  levelled arrays hold the same twenty-one levels. The open data of `ecmwf`
  and `ifs` carries none of the six (`docs/sources.md`).
- The viewer draws a vertical cross-section along a line of the map from a
  run's column store, and takes the line from a link: `?section=` with two
  points, latitudes first (`web/public/llms.txt`). Nothing published
  changes; the store's readers gained a read of several cells of one block
  (`xue::column::decode_cells`).

## 2026-11-22

- Seven more isobaric levels are registered for every isobaric family:
  975, 950, 900, 600, 400, 150 and 100 hPa, fifteen in all, each with a
  codebook of its own (`docs/bundle.md`).
- `gfs` publishes the height, temperature, relative humidity and wind on
  all fifteen surfaces: `hgt`, `tmp`, `rh` and `wind` on 975 / 950 / 900 /
  600 / 400 / 150 / 100 hPa, 109 bundles a run.
- `ecmwf` and `ifs` publish the same on 600 / 400 / 150 / 100 hPa, which
  the open data carries, 79 bundles a run. 975, 950 and 900 hPa are GFS's
  alone (`docs/sources.md`).

## 2026-11-17

- `woofnam`'s core set is `tmp2m` and `prate`, the forecast default: a
  run that lacks the rate is refused by the validators.

## 2026-11-16

- `woofnam` publishes `prate`: the mean rate over each hour, differenced
  from the model's `APCP` totals, which restart every twelve hours. Its
  series starts at F001, and the source's core set is unchanged
  (`docs/sources.md`).
- The registry document's sources carry `windowedPrecipitation` and
  `accumulationWindowHours`, a fourth way a source's precipitation input
  becomes `prate`; a reader that predates them does not derive that rate
  (`docs/registry.md`).

## 2026-11-12

- New source `hkonowcast`: the Hong Kong Observatory's rainfall nowcast,
  the newest issue's four half-hourly frames as `prate` (`docs/sources.md`).

## 2026-11-11

- New source `cmageps`: ensemble statistics of the CMA GRAPES GEPS global
  ensemble (`docs/sources.md`).

## 2026-11-06

- Bundle metadata `schemaVersion` 4: a grid on a map projection, a
  `grid.projection` block in place of the four regular grid fields
  (`docs/bundle.md`). `hrrr` and the new source `rrfs` publish on their
  native Lambert conformal grid with winds rotated to east and north; a
  reader that implements only version 3 refuses these runs.

## 2026-11-04

- New source `silam`: FMI SILAM PM2.5 and PM10 (`docs/sources.md`).

## 2026-11-02

- `mrms` publishes `rqi`, the MRMS radar quality index (0–1 in tenths,
  MRMS-local 209 / 8 / 0 on surface 102 at 0 m), beside `cref` and
  `prate`. Its code 0 marks cells outside radar coverage and code 1 an
  index of 0, so a reader can tell "no radar" from "no echo", which
  `cref` code 0 does not (`docs/format.md`, `docs/sources.md`).

## 2026-11-01

- New point products: weather warnings, `alerts` (`docs/alerts.md`), and
  air-quality stations, `aq` (`docs/aq.md`), each with a schema, a live
  pointer and a STAC Collection.

## 2026-10-30

- Fixed: a `/v1/point` or `/v1/cell` request for bundles on different axes
  (ECMWF `tmp2m` with `prate`, which has no analysis frame) answered with
  the first bundle's axis and values arrays of other lengths. `time.times`
  is now the union of the bundles' axes, each variable `null` where its
  own axis has no frame (`docs/api.md`).
- The data API reports each variable's codebook: `quantization` on every
  entry of `/v1/point`, `/v1/cell` and `/v1/sources/{source}` `variables`,
  shaped as the STAC Item's `xue:quantization`, so a client knows how fine
  the values are (`docs/api.md`).
- The data API may answer `429 rate_limited` with `Retry-After` when a
  self-hosted origin's per-minute budget of computed answers is spent;
  cached answers are not limited (`docs/api.md`).
- The data API has `GET /v1/cell?source&run&row&column`: one grid cell's
  series in a named run, `run` required, cached for a day. `/v1/point`
  already reports the `run` and `cell` to use. Bundles on different grids
  answer `400 grid_mismatch` (`docs/api.md`).
- The data API may answer `503 overloaded` with `Retry-After` when a
  self-hosted origin is computing too many requests at once
  (`docs/api.md`).

## 2026-10-26

- New sources `iconeu` (DWD ICON-EU) and `arpege` (Météo-France ARPEGE)
  (`docs/sources.md`).

## 2026-10-23

- Zarr profile 2: every bundle of a run, round or segment is an array of
  one shared store per tier, `bundles.zarr` and `bundles.<tier>.zarr`, with
  the coordinates written once; the group document carries `xue_profile` 2
  and `xue_bundles`. Manifest entries keep their shape and share the
  store's path. Profile 1 stores stay readable (`docs/zarr-profile.md`).

## 2026-10-15

- New bundles on `gfs`, from the GFS-Wave file already read for the
  combined sea: the wind sea's significant height `wvhgt` (m) and mean
  period `wvper` (s), the first swell partition's `swhgt` (m) and `swper`
  (s), and the derived vectors `windwave` (`uwindwave`/`vwindwave`,
  10/0/252–253) and `swell` (`uswell`/`vswell`, 10/0/254–255, surface 241
  rank 1), each a height laid along the direction its waves travel, as
  `wave` is (`docs/format.md`). The directions are inputs only.

## 2026-10-14

- Changed: the `truecolor` recipe is version 3 (`docs/satellite.md`): each
  reflectance has the molecular sky taken out by an analytic Rayleigh
  correction before the brightness curve, which is now NASA Worldview's
  corrected-reflectance stretch; the night side is unchanged.
- Fixed: Himawari frames (`himawari`, `himawarijp`) were placed one of
  each band's own pixels north-west of their ground (the ISatSS tiles'
  coordinates are a pixel off); the reader now corrects it, so the bands
  of a composite line up.

## 2026-10-13

- New: `metrics/latency.json` (`docs/metrics.md`, `schemaVersion` 1), when
  each forecast run went live over the last 30 days, measured from the
  publish workflows: latency from cycle time to the pointer write, missing
  cycles, and the newest run live at the ERCOT day-ahead close.

## 2026-10-12

- New scalar bundles on `gfs` and `ecmwf`: the soil temperature `tsoil1`–`tsoil4`
  (°C) and the volumetric soil water `soilw1`–`soilw4` (m³/m³) in four
  layers counted from the surface; `aifs` publishes layers 1 and 2. The id
  is the layer's index; its depth is the model's (GFS 0–10, 10–40, 40–100,
  100–200 cm; IFS 0–7, 7–28, 28–100, 100–289 cm), documented in
  `docs/sources.md`. The parameter block is the GFS record's (2/0/2 and the
  NCEP-local 2/0/192 on surface 106 at the layer's upper bound); ECMWF's
  2/3/18 and 2/0/25 on its soil level surface are read under it. Both
  codebooks start one step below the least real value (−61 °C, −0.01
  m³/m³), so code 0 is "no soil" where the record has none (open water, and
  sea ice for GFS's water content); `soil-registry.json` holds the
  numbers.
- `indicators` schema 2: each day carries `tsoil1`–`tsoil4` and
  `soilw1`–`soilw4` (null where the source has no such layer), `summary`
  covers the first 7 complete days and adds `soilw1_change`, and the
  season files come from `ecmwf` instead of `gfs` (rebuilt whole from the
  ECMWF lines). Month files keep their version 1 lines; each line names its
  version. `context/oni.json` is now refreshed by the publish job.

## 2026-10-11

- New source `woof` (manifest model `WOOF-WRF`, product `nest`): a WRF-ARW
  nest run on Recast's WOOF service, read from its `wrfout` files by the
  `xue wrf-series` tool into CF series on a regular 0.005° grid and
  published only as showcase cases (no live pointer). Hourly from f001;
  `tmp2m`, `dpt2m`, `tmpsfc`, `wind10m`, `wind80m`, `prate`, `tcdc`,
  `lcdc`/`mcdc`/`hcdc` (cloud fraction in 0–2 / 2–6 / >6 km MSL bands),
  `hpbl`, `dswrf`, `orog`, `prmsl` and the `cloud3d` volume.
- New volume bundle `cloud3d`: the cloud water mixing ratio (GRIB2 0/1/22,
  g/kg) on 24 altitudes from 250 m to 12 km, variables `clw<m>` in the
  `volume-registry.json` codebook (linear, 0–2.53 g/kg); the same shape as
  `refl3d`. Below the model terrain the value is 0, not a no-data code.
- Showcase case definitions take an optional `view.volume`, a volume
  bundle among the case's variables that the case opens drawn over its
  field; `?volume=` on the link outranks it.
- The viewer's `?contours=on` draws elevation contour lines cut in the
  browser from the terrain tiles; `?volume=<bundle>` draws a volume over
  the field; the MP4 export of the loop is new beside the GIF.

- The data API reads the point products (`docs/api.md` § Point products):
  `/v1/soundings[/{station}]`, `/v1/airports[/{icao}]`,
  `/v1/synop[/{station}]` and `/v1/storms[/{storm}]`, each a list of the
  live issue's stations and one station's record sliced out of the
  product's file by byte range. Lists take `lat`/`lon` (nearest first,
  `distanceKm`), `radius`, `bbox` and `limit`; records take `time`
  (nearest); every route takes `issue=` to pin an issue. Soundings' levels
  and storms' ensembles are decoded from fixed point. `/v1/sources/{source}`
  gains `kind` and `endpoint`; `/v1/point` on a point product is `400
  not_a_grid`. New error codes `unknown_issue`, `unknown_station`,
  `unknown_network`, `unknown_storm`.

## 2026-10-08

- New product: the agriculture indicators (`indicators/`, `docs/indicators.md`,
  `schemaVersion` 1): crop-area-weighted daily temperature, precipitation,
  dry and hot area fractions and degree days over sixteen soybean regions,
  one line per forecast run appended to a monthly file and indexed by byte
  range; the weights are a Zarr v3 store per grid.
- HRRR publishes `wind80m`, the 80 m wind pair (GRIB2 surface type 103,
  value 80), beside `wind10m`; a new bundle id, no schema change.
- Series companion stores on HRRR (`tmp2m`, `wind10m`, `gust`, `tcdc`,
  `wind80m`) and sflux (`tmp2m`, `dswrf`, `wind10m`), as on GFS.
- Licensing stated in three parts: the code MIT / Apache-2.0, the
  specifications CC BY 4.0 (`LICENSE-CC-BY`), the published data under each
  source's terms with Xue's own contribution CC BY 4.0.
- `docs/README.md` lists the specifications, the versions in use and the
  compatibility rules they follow.
