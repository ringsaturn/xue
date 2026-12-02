# Specifications

The documents in this directory are the normative contract for what Xue
writes and what every reader must accept. They take precedence over the code, over the
developer documentation ([`contribution/`](contribution/README.md)) and
over any comment. They are licensed under [CC BY 4.0](../LICENSE-CC-BY);
the code is MIT / Apache-2.0 and the published data keeps its sources'
terms (see the [README](../README.md#data-and-licensing)). They are also
published at <https://xue.ringsaturn.me/docs/spec/>.

| Document | Specifies |
|---|---|
| [zarr-profile.md](zarr-profile.md) | The Zarr v3 store a bundle is published as, the series companion, the polar store, the column store: what is published today, so read this first |
| [bundle.md](bundle.md) | What every bundle carries: the metadata JSON (`schemaVersion` 1–4), the codebooks and the residual arithmetic |
| [format.md](format.md) | The legacy `.xue` container (v1, v2) that runs published before the stores still carry |
| [schemas/](schemas/) | The JSON Schemas (draft 2020-12) normative for shape: the manifest, bundle metadata v3, a store's group and array documents, the pointer and the point products' files |
| [stac.md](stac.md) | The STAC catalog: layout, run Items, source Collections, point products, the showcase |
| [registry.md](registry.md) | The registry document: the variables, bundles and sources an encoder builds, the closed sets of rules it names |
| [encoder.md](encoder.md) | The native encoder and its parity rule with the reference encoder |
| [sources.md](sources.md) | What each source publishes: variables, grids, axes, caveats |
| [tc.md](tc.md), [airport.md](airport.md), [sounding.md](sounding.md), [synop.md](synop.md), [aq.md](aq.md), [alerts.md](alerts.md), [nexrad.md](nexrad.md) | The point and single-site radar products: pointer, index, files, `schemaVersion` |
| [fire.md](fire.md) | The active fire product: FIRMS detections aggregated hourly, pointer, index, sensor files |
| [river.md](river.md) | River flow in a showcase case: the `river/` directory, the network and gauge kinds |
| [satellite.md](satellite.md) | Geostationary imagery and its composites |
| [indicators.md](indicators.md) | The agriculture indicators: crop-area-weighted daily quantities per forecast run, appended to monthly files read by byte range |
| [metrics.md](metrics.md) | The run metrics: when each forecast run went live, measured from the publish workflows |
| [api.md](api.md) | The data API (experimental) |

## From the viewer to its specification

| In the viewer | Shows | Specified in |
|---|---|---|
| [`/gfs`](https://xue.ringsaturn.me/gfs), [`/sflux`](https://xue.ringsaturn.me/sflux), [`/ecmwf`](https://xue.ringsaturn.me/ecmwf), [`/ifs`](https://xue.ringsaturn.me/ifs), [`/aifs`](https://xue.ringsaturn.me/aifs), [`/ifshres`](https://xue.ringsaturn.me/ifshres), [`/arpege`](https://xue.ringsaturn.me/arpege), [`/cmageps`](https://xue.ringsaturn.me/cmageps), [`/cfs`](https://xue.ringsaturn.me/cfs) | Global forecasts | [sources.md](sources.md#forecasts), [zarr-profile.md](zarr-profile.md) |
| [`/hrrr`](https://xue.ringsaturn.me/hrrr), [`/rrfs`](https://xue.ringsaturn.me/rrfs), [`/woofnam`](https://xue.ringsaturn.me/woofnam), [`/iconeu`](https://xue.ringsaturn.me/iconeu) | Regional forecasts | [sources.md](sources.md#forecasts) |
| [`/gefsaero`](https://xue.ringsaturn.me/gefsaero), [`/cmadust`](https://xue.ringsaturn.me/cmadust), [`/silam`](https://xue.ringsaturn.me/silam) | Aerosol, dust and air-quality forecasts | [sources.md](sources.md#forecasts) |
| [`/mrms`](https://xue.ringsaturn.me/mrms), [`/jma`](https://xue.ringsaturn.me/jma), [`/hkonowcast`](https://xue.ringsaturn.me/hkonowcast), [`/cwa`](https://xue.ringsaturn.me/cwa) | Radar and precipitation nowcasts, rolling windows | [sources.md](sources.md#observations-rolling-windows) |
| [`/himawari`](https://xue.ringsaturn.me/himawari), [`/himawarijp`](https://xue.ringsaturn.me/himawarijp), [`/goeseast`](https://xue.ringsaturn.me/goeseast), [`/goeswest`](https://xue.ringsaturn.me/goeswest), [`/meteosat`](https://xue.ringsaturn.me/meteosat) | Geostationary imagery and its composites | [satellite.md](satellite.md) |
| [`/aurora`](https://xue.ringsaturn.me/aurora) | The aurora forecast | [sources.md](sources.md#observations-rolling-windows) |
| [`/showcase`](https://xue.ringsaturn.me/showcase) | Historical cases, some with river flow or fires | [stac.md](stac.md), [river.md](river.md), [fire.md](fire.md) |
| [`/typhoon`](https://xue.ringsaturn.me/typhoon), [`/tc/`](https://xue.ringsaturn.me/tc/) | Tropical cyclone tracks, forecasts and track errors | [tc.md](tc.md) |
| [`/airports/`](https://xue.ringsaturn.me/airports/) | One page per airport: METAR and TAF | [airport.md](airport.md) |
| `?stations=snd,apt,syn,aq,fire,alerts` on any map | Soundings, airports, surface and air-quality stations, fires, warnings | [sounding.md](sounding.md), [airport.md](airport.md), [synop.md](synop.md), [aq.md](aq.md), [fire.md](fire.md), [alerts.md](alerts.md) |
| `?radar=<site>` on [`/mrms`](https://xue.ringsaturn.me/mrms?type=radar&radar=on) | One WSR-88D site's sweep | [nexrad.md](nexrad.md) |
| [`/compare`](https://xue.ringsaturn.me/compare) | Every live model at one point | [sources.md](sources.md) |
| [`/workbench`](https://xue.ringsaturn.me/workbench) | A GFS run along a line or at a point: section, sounding, time-height | [zarr-profile.md](zarr-profile.md) (the column store) |
| [`/metrics`](https://xue.ringsaturn.me/metrics) | When each run went live | [metrics.md](metrics.md) |
| [`/api`](https://xue.ringsaturn.me/api) | A console for the data API | [api.md](api.md) |

## Versions

Every artifact carries its own version, none tied to a code release.

| Artifact | Written today | Read |
|---|---|---|
| Bundle metadata (`schemaVersion`) | 3, or 4 on a projected grid | 1 to 4 |
| Container (`FixedHeader.version`) | 2, only when a build asks (`--xue`) | 1 and 2 |
| Manifest | schema 5 | 5; unknown fields ignored |
| Live pointer | schema 1 | 1 |
| Zarr store (`zarr_format`; `xue_profile`) | 3; profile 2 | 3; profiles 1 and 2 |
| STAC (`stac_version`) | 1.1.0 | — |
| Point products (`schemaVersion`, one per product) | see each document | up to the one a reader implements |
| Indicators (`schemaVersion`) | 2 | 2 |
| Run metrics (`schemaVersion`) | 1 | 1 |

## Compatibility

- A reader keeps every version it has ever read. Published runs, rounds and
  cases are never rebuilt, so a version once published stays readable.
- An optional new field (a widening) does not change a version: readers
  ignore fields they do not know. A widening reaches the readers (the shell,
  the API) before the first data that carries it.
- A change a current reader could misread is a new version number. Readers
  reject a version above the one they implement, so a reader that knows the
  new version is deployed before the first data in it, and the old version
  keeps being read.
- Nothing is removed from a specification. A retired artifact (the
  container) stays specified for the files that exist.

How these are built, tested and released is in
[`contribution/`](contribution/README.md); why the format looks as it does,
in [`contribution/architecture-rationale.md`](contribution/architecture-rationale.md).

Changes to these documents are listed in [`CHANGELOG.md`](../CHANGELOG.md).
