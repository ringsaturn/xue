# Third-party notices

What Xue ships that is not its own, under which terms, and where each
licence text travels. Xue's own code is MIT OR Apache-2.0 and its
specifications are CC BY 4.0 ([README](README.md#data-and-licensing)).
Nothing here is legal advice; each licence's own text governs.

## Software, by what is distributed

| Distributed as | Carries | Licence texts |
|---|---|---|
| The viewer (`xue.ringsaturn.me`, built by `make deploy-build`) | about 40 JS packages (BSD-3-Clause, BSD-2-Clause, ISC, MIT), wind barb geometry ported from Matplotlib (its own PSF-style licence), the wasm decoder's crates, IBM Plex Mono (OFL-1.1), `tzf-wasm` with its own crates and its time-zone data (ODbL-1.0); xiangshan's place search module (MIT) with its crates, imported at run time from its release directory on the dataset bucket rather than bundled | [`/third-party-licenses`](https://xue.ringsaturn.me/third-party-licenses) (and `.txt`) beside the site, written by `scripts/third-party-licenses.mjs`, linked from the credits sheet |
| `xue-api-server` (the `api-server` prerelease) | about 95 crates (MIT, Apache-2.0, ISC, BSD-3-Clause, Unicode-3.0, CDLA-Permissive-2.0 for `webpki-roots`, bzip2-1.0.6) and the time-zone data (ODbL-1.0) | `xue-api-server-x86_64-linux-gnu.third-party-licenses.txt`, an asset of the same release |
| The `xuepy` wheel | GDAL, PROJ (with `proj.db`), HDF5, netCDF-C, OpenJPEG, libaec, on Linux SQLite; the crates linked into `_native` | `xue/licenses/` inside the wheel: each C library's own file, `rust-crates.txt`, `proj.EPSG-terms.txt` |
| Source, crates.io | source only | each file's own header and `LICENSE-*` |

The crate lists come from [cargo-about](https://github.com/EmbarkStudios/cargo-about)
(`rust/about.toml`, `rust/licenses/about.hbs`); the three JS packages that
publish no licence file to npm have their upstream text in
`scripts/licenses/`. Code ported into the source is in no lockfile: the
Matplotlib barb geometry in `web/src/products/sounding/barbs.ts` names its
origin and changes in the file's header, its licence is
`scripts/licenses/matplotlib.txt`, and the page lists it from `PORTED` in
the script. The place search module is not on npm and its source
is not public: the page takes its licence and its crates from the
`LICENSE` and `THIRD_PARTY_NOTICES.md` in the release directory
`web/src/site/site.ts` pins, checked against that directory's
`manifest.json`. None of the shipped dependencies carries an Apache
`NOTICE` file, so there is no NOTICE to reproduce.

The `licenses` workflow keeps every crate (`rust/deny.toml`, through
`cargo deny check licenses`) and every shipped JS package
(`scripts/third-party-licenses.mjs check`) on a permissive allow-list. A
dependency under any other licence fails CI until someone has read it and
added it to both lists.

## Data compiled into the software

- **Time-zone boundaries.** The zones come down one chain, every link
  under the [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/):
  © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors →
  [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder)
  (the boundary polygons) → [tzf-dist](https://github.com/ringsaturn/tzf-dist)
  (the derived, compressed database) → [tzf-rs](https://github.com/ringsaturn/tzf-rs)
  (the API's `timezone` fields) → [tzf-wasm](https://github.com/ringsaturn/tzf-wasm)
  (the viewer's clock for a pinned point or a case). The ODbL text travels
  in both licence files above. The notice is shown wherever a zone from it
  is: the viewer's credits sheet, the airport pages' footer (each airport's
  zone, looked up once with tzf into `web/tooling/airports.json`), and the
  API's OpenAPI document and
  [`docs/api.md`](docs/api.md#limits-and-attribution).
- **The EPSG dataset.** The wheel's `proj.db` contains the
  [EPSG Geodetic Parameter Dataset](https://epsg.org/terms-of-use.html),
  © IOGP, which has its own terms of use on top of PROJ's MIT licence;
  they travel as `proj.EPSG-terms.txt`.
- **Fonts.** IBM Plex Mono 400 and 500 (© IBM Corp., Reserved Font Name
  "Plex"), the complete woff2 files exactly as IBM releases them
  (`@ibm/plex-mono` 2.5.0), kept in `web/src/fonts/ibm-plex-mono/` with
  their [SIL Open Font License 1.1](https://openfontlicense.org) text.
  They are not subset: the OFL counts a subset as a Modified Version, which
  may not carry the Reserved Font Name.
- **Place names.** The place search reads xiangshan's lite search file
  (`divisions.xs-search-lite`), a derived database of
  [Overture Maps](https://docs.overturemaps.org/attribution/) divisions,
  whose OpenStreetMap part is under the
  [Open Database License (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/)
  (© [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors,
  Overture Maps Foundation), ranked with populations from [Kontur](https://www.kontur.io/portfolio/population-dataset/)
  under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The file
  is published under the ODbL, its `LICENSE` and `NOTICE.md` beside it in
  each build directory under `dataset.ringsaturn.me/xiangshan/place-search-data/`,
  and the credits sheet names all three.
- **Mountain peaks.** The viewer's `peaks.json` is drawn from
  [Wikidata](https://www.wikidata.org), whose structured data is CC0; the
  map credits it as "Wikidata".

- **Share cards.** The airport and storm pages' cards draw their land from
  [Natural Earth](https://www.naturalearthdata.com) (public domain) and
  credit it on the card.

## Services the viewer calls at runtime

The viewer fetches these from their hosts; the credit column is what the
map shows while a layer is on.

| Service | What | Credit |
|---|---|---|
| [Protomaps](https://protomaps.com) hosted API | vector basemap tiles, an ODbL Produced Work of OpenStreetMap | Protomaps © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors |
| [basemaps-assets](https://github.com/protomaps/basemaps-assets) (GitHub Pages) | the basemap's glyphs (Noto Sans, OFL-1.1) and sprites (from tangrams/icons, MIT) | none required on the map; a mirror (`VITE_BASEMAP_ASSETS`) keeps both licences with the files |
| [Mapterhorn](https://mapterhorn.com) | terrain-RGB elevation tiles for relief and the 3D view | © Mapterhorn, linking [its per-source attribution](https://mapterhorn.com/attribution/), which is where the obligations lie |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software-policies) | the daily true-colour layers | NASA GIBS / Worldview |

## Data sources

Every published object keeps its source's terms. The single structured
record is [`xuebuild/stac_prose.json`](xuebuild/stac_prose.json): each STAC
Collection carries its `license`, its `providers` and a `license` link to
the terms read, and the point products also name the network on every
record (`attribution`, `license`). The table below is that record in
brief; `tests/test_notices.py` keeps its ids and licences in step with it.
`other` means the terms are not an SPDX licence; the Collection's licence
link names them.

| Id | Dataset | Licensor | `license` |
|---|---|---|---|
| `gfs` | NOAA GFS 0.25° | NOAA / NCEP | `other` |
| `ecmwf` | ECMWF IFS open data 0.25° | ECMWF | `CC-BY-4.0` |
| `ifs` | ECMWF IFS open data 0.1° | ECMWF | `CC-BY-4.0` |
| `aifs` | ECMWF AIFS Single open data 0.25° | ECMWF | `CC-BY-4.0` |
| `ifshres` | ECMWF IFS HRES 0.1° (via Open-Meteo) | ECMWF | `CC-BY-4.0` |
| `sflux` | NOAA GFS surface fluxes | NOAA / NCEP | `other` |
| `hrrr` | NOAA HRRR 3 km | NOAA / NCEP | `other` |
| `rrfs` | NOAA RRFS 3 km | NOAA / NCEP | `other` |
| `woofnam` | WOOF-NAM by Recast 12 km | Recast | `CC-BY-4.0` |
| `gefsaero` | NOAA GEFS-Aerosols 0.25° | NOAA / NCEP | `other` |
| `cmadust` | CMA-CW/DUST sand and dust forecast 0.15° | China Meteorological Administration | `other` |
| `silam` | FMI SILAM global air quality 0.2° | Finnish Meteorological Institute | `CC-BY-4.0` |
| `cfs` | NCEP CFSv2 seasonal | NOAA / NCEP | `other` |
| `iconeu` | DWD ICON-EU 0.0625° | Deutscher Wetterdienst | `CC-BY-4.0` |
| `arpege` | Météo-France ARPEGE 0.25° | Météo-France | `etalab-2.0` |
| `gsm` | JMA GSM 1.25° | Japan Meteorological Agency | `other` |
| `cmageps` | CMA GRAPES GEPS ensemble products 0.25° | China Meteorological Administration | `other` |
| `woof` | Recast WOOF (WRF-ARW) nested run | NOAA / NCEP, Copernicus | `other` |
| `efas` | Copernicus EFAS v5 HRES river discharge forecast | ECMWF / Copernicus Emergency Management Service | `other` |
| `efaswb` | Copernicus EFAS v5 water balance river discharge | ECMWF / Copernicus Emergency Management Service | `other` |
| `era5` | ECMWF ERA5 hourly reanalysis | ECMWF / Copernicus Climate Change Service | `CC-BY-4.0` |
| `cams` | CAMS global aerosol analyses | ECMWF / Copernicus Atmosphere Monitoring Service | `CC-BY-4.0` |
| `cma` | CMA radar mosaic | China Meteorological Administration | `other` |
| `mrms` | NOAA MRMS radar mosaic | NOAA / NCEP | `other` |
| `mrms3d` | NOAA MRMS 3D reflectivity | NOAA / NCEP | `other` |
| `jma` | JMA precipitation nowcast (hrpns) | Japan Meteorological Agency | `other` |
| `hkonowcast` | Hong Kong Observatory gridded rainfall nowcast | Hong Kong Observatory | `other` |
| `cwa` | CWA radar composite over Taiwan | Central Weather Administration | `other` |
| `himawari` | Himawari-9 AHI full disk | Japan Meteorological Agency | `other` |
| `himawarijp` | Himawari-9 AHI over Japan | Japan Meteorological Agency | `other` |
| `goeseast` | GOES-19 ABI full disk | NOAA NESDIS | `other` |
| `goeswest` | GOES-18 ABI full disk | NOAA NESDIS | `other` |
| `meteosat` | Meteosat-12 FCI full disk, hourly | EUMETSAT | `CC-BY-4.0` |
| `aurora` | NOAA SWPC OVATION aurora probability | NOAA Space Weather Prediction Center | `other` |
| `sounding` | Radiosonde soundings (WIS2) | The originating national meteorological and hydrological services, Météo-France | `other` |
| `airport` | Airport observations and forecasts (METAR / TAF) | NOAA / NWS Aviation Weather Center | `other` |
| `airport-climate` | Airport climate (METAR, ten years) | Iowa Environmental Mesonet, Iowa State University; the world's meteorological services | `other` |
| `synop` | Surface weather stations | Japan Meteorological Agency, Deutscher Wetterdienst, Hong Kong Observatory | `other` |
| `tc` | Tropical cyclone tracks | NOAA / NWS National Hurricane Center, Joint Typhoon Warning Center, Hong Kong Observatory, NOAA / NCEP, ECMWF, NOAA NCEI / IBTrACS | `other` |
| `nexrad` | Single-site weather radar (NEXRAD Level III) | NOAA / NWS Radar Operations Center | `other` |
| `fire` | Active fires (NASA FIRMS) | NASA FIRMS / LANCE | `other` |
| `aq` | Air-quality stations | AirNow (U.S. EPA) and the reporting agencies, Environmental Protection Department, HKSAR Government | `other` |
| `alerts` | Weather warnings | US National Weather Service, Japan Meteorological Agency, Environment and Climate Change Canada, EUMETNET – MeteoAlarm, China Meteorological Administration, Hong Kong Observatory, Central Weather Administration | `other` |

### Attribution wording

Where a source prescribes how it is credited, this is that wording; add "via Xue (xue.ringsaturn.me)" when republishing what Xue
derived, for example *Contains modified ECMWF open data (CC BY 4.0), via
Xue*.

Weather data comes from
[NOAA GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/),
[NOAA GEFS](https://registry.opendata.aws/noaa-gefs-bdp-pds/) (the
GEFS-Aerosols member) and
[NCEP CFSv2](https://registry.opendata.aws/noaa-cfs/) (all three works of
the United States government and so in the public domain; NOAA requests
attribution and does not endorse this use)
and [ECMWF open data](https://www.ecmwf.int/en/forecasts/datasets/open-data),
the IFS and the AIFS (CC BY 4.0, © European Centre for Medium-Range Weather
Forecasts; this project distributes converted derivatives: "Contains
modified ECMWF open data"). The IFS HRES surface fields (`ifshres`) are
ECMWF's ~9 km operational forecast as [Open-Meteo](https://open-meteo.com)
forwards it under CC BY 4.0: "Adapted from ECMWF IFS by ECMWF, licensed
under CC BY 4.0", via Open-Meteo. Neither ECMWF nor Open-Meteo endorses
this use.

The other sources:

- ICON-EU (`iconeu`): Source: [Deutscher Wetterdienst](https://opendata.dwd.de/)
  open data, under CC BY 4.0; based on data from Deutscher Wetterdienst,
  gridded data quantized and reproduced graphically.
- ARPEGE (`arpege`): Source: Météo-France, the
  [data.gouv.fr ARPEGE 0.25° packages](https://www.data.gouv.fr/datasets/paquets-arpege-resolution-0-25deg/),
  under the Licence Ouverte / Etalab 2.0; quantized derivative.
- GSM (`gsm`): Source: Japan Meteorological Agency (JMA), the Global
  Spectral Model at the 1.25° resolution JMA exchanges through WMO, from
  the open directory of [GISC Tokyo](https://www.wis-jma.go.jp/cms/), whose
  [terms](https://www.wis-jma.go.jp/cms/gisc_tokyo/terms_and_conditions.html)
  make it public as essential data; quantized derivative.
- WOOF-NAM (`woofnam`): [WOOF-NAM by Recast](https://woof-nam.recastsystems.com/README.txt),
  licensed under CC BY 4.0; quantized derivative. Not an official forecast
  of NOAA or the National Weather Service.

- HRRR, RRFS, the GFS surface fluxes (`sflux`), MRMS and MRMS 3D, NEXRAD
  Level III, GOES-East / GOES-West imagery and the SWPC OVATION aurora
  model are NOAA products, works of the United States government in the
  public domain; NOAA requests attribution and does not endorse this use.
- JMA precipitation nowcast: Source: Japan Meteorological Agency website
  (出典：気象庁ホームページ), regridded and reclassified by
  [jma-radar](https://github.com/ringsaturn/jma-radar).
- HKO rainfall nowcast (`hkonowcast`): Source: Hong Kong Observatory
  (DATA.GOV.HK), under the
  [DATA.GOV.HK terms](https://data.gov.hk/en/terms-and-conditions);
  resampled onto a regular grid and converted to a rate.
- CWA radar composite (`cwa`): Source: Central Weather Administration
  (中央氣象署), [dataset O-A0059-001](https://opendata.cwa.gov.tw/dataset/observation/O-A0059-001),
  under the [Open Government Data License, version 1.0](https://data.gov.tw/license);
  quantized, and its grid moved from TWD67 onto WGS84.
- CMA radar mosaic: a product of the China Meteorological Administration
  (中国气象局国家气象中心, www.nmc.cn).
- CMA GRAPES GEPS (`cmageps`): Source: China Meteorological Administration
  (CMA), via WMO WIS2, where its ensemble products are exchanged as core
  data under the WMO Unified Data Policy (free and unrestricted); what is
  published are statistics of the members (median or mean, quartiles,
  spread, 24-hour precipitation probabilities), not a member.
- CMA-CW/DUST sand and dust forecast: the China Meteorological
  Administration's CMA-CW v1.0/DUST, run for the WMO SDS-WAS Asian Center,
  obtained through the WMO WIS2 global caches, where it is exchanged as
  core data under the WMO Unified Data Policy (free and unrestricted).
- SILAM global air-quality forecast: Source: Finnish Meteorological
  Institute, SILAM (silam.fmi.fi), licensed under CC BY 4.0; obtained from
  FMI's open data on AWS.
- Himawari-9 imagery is the Japan Meteorological Agency's, distributed by
  NOAA; reprojected here, no endorsement implied by either agency.
- Meteosat: Contains modified EUMETSAT Meteosat data 2026 (the year of
  distribution is stamped wherever the attribution is shown). Only the
  hourly Level 1 cycle, released by EUMETSAT under CC BY 4.0, is
  published; no endorsement implied.
- Radiosonde soundings are WMO core data under the WMO Unified Data Policy
  — free and unrestricted, attribution of the original source requested.
  The originating national meteorological and hydrological services are
  the source of every ascent; the WMO WIS2 Global Cache and, for Canada and
  India, NOAA's National Weather Service are the distribution.
- Airport METARs and TAFs come from the NOAA Aviation Weather Center's
  cache files (public domain).
- ERA5 (`era5`, showcase cases only): Contains modified Copernicus Climate
  Change Service information [year]. Neither the European Commission nor
  ECMWF is responsible for any use that may be made of the Copernicus
  information or data it contains. Cite the catalogue entry: Copernicus
  Climate Change Service (2023): ERA5 hourly data on single levels from
  1940 to present, doi:10.24381/cds.adbb2d47.
- CAMS (`cams`, showcase cases only): Contains modified Copernicus
  Atmosphere Monitoring Service information [year], with the same
  disclaimer; catalogue entry doi:10.24381/04a0b097.
- EFAS (`efas`, `efaswb`, showcase cases only): Contains modified
  Copernicus Emergency Management Service information [year], under the
  [CEMS-FLOODS datasets licence](https://ewds.climate.copernicus.eu/licences/cems-floods).
  The European Commission is not responsible for any use that may be made
  of the Copernicus information or data it contains. It is not a flood
  warning: only national and regional authorities issue those.
- WOOF-WRF (`woof`, showcase case only): a run on Recast's WOOF service,
  driven by NOAA GFS, with terrain from the Copernicus DEM GLO-30; credit
  Recast WOOF, NOAA GFS and the Copernicus DEM.
- Active fires (`fire`): NASA FIRMS (LANCE) near-real-time VIIRS and
  MODIS detections; NASA asks that its data be acknowledged and does not
  restrict their use.
- Air quality (`aq`): AirNow (U.S. EPA and the reporting agencies; the
  values are preliminary and unaltered, credited to their agency) and the
  Environmental Protection Department of the HKSAR Government
  (DATA.GOV.HK).
- Airport climate (`airport-climate`): statistics Xue computed from METAR
  archived by the Iowa Environmental Mesonet, Iowa State University (public
  domain, attribution appreciated).
- Surface stations (`synop`): Japan Meteorological Agency (出典：気象庁ホームページ),
  Deutscher Wetterdienst (Source: Deutscher Wetterdienst, CC BY 4.0) and
  the Hong Kong Observatory (DATA.GOV.HK).
- Tropical cyclones (`tc`): the National Hurricane Center, the Joint
  Typhoon Warning Center and NOAA NCEI's IBTrACS (public domain), the
  NCEP tracker, the Hong Kong Observatory (DATA.GOV.HK) and ECMWF's open
  data tracks (CC BY 4.0).
- Warnings (`alerts`): each warning names its issuing service (the US
  National Weather Service, the Japan Meteorological Agency, Environment
  and Climate Change Canada under the Open Government Licence – Canada,
  the national services through EUMETNET MeteoAlarm, the China
  Meteorological Administration through the WMO Severe Weather
  Information Centre, the Hong Kong Observatory, Taiwan's Central Weather
  Administration under the Open Government Data License, Taiwan 1.0).
  Area outlines come from DWD (CC BY 4.0), IGN ADMIN EXPRESS (Licence
  Ouverte 2.0), in China Amap outlines packaged by
  [cnmaps-data](https://github.com/cnmaps/cnmaps-data) and moved from
  GCJ-02 onto WGS84 by Xue, and in Taiwan the Ministry of the Interior's
  township boundaries (NLSC, Open Government Data License, Taiwan 1.0).

Every point product also carries the credit of its network on each
record (`attribution`, `license`), and every STAC Collection the link to
the terms read.
