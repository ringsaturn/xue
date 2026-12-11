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
| [zarr-profile.md](zarr-profile.md) | The Zarr v3 store a bundle is published as, the series companion, the polar store, the column store, the station store: what is published today, so read this first |
| [bundle.md](bundle.md) | What every bundle carries: the metadata JSON (`schemaVersion` 1–4), the codebooks and the residual arithmetic |
| [format.md](format.md) | The legacy `.xue` container (v1, v2) that runs published before the stores still carry |
| [schemas/](schemas/) | The JSON Schemas (draft 2020-12) normative for shape: the manifest, bundle metadata v3, a store's group and array documents, the pointer, the point products' files and the run and case STAC Items the shell opens |
| [stac.md](stac.md) | The STAC catalog: layout, run Items, source Collections, point products, the showcase |
| [registry.md](registry.md) | The registry document: the variables, bundles and sources an encoder builds, the closed sets of rules it names |
| [encoder.md](encoder.md) | The native encoder and its parity rule with the reference encoder |
| [sources.md](sources.md) | What each source publishes: variables, grids, axes, caveats |
| [tc.md](tc.md), [airport.md](airport.md), [sounding.md](sounding.md), [synop.md](synop.md), [aq.md](aq.md), [alerts.md](alerts.md), [nexrad.md](nexrad.md) | The point and single-site radar products: pointer, index, files, `schemaVersion` |
| [airport-climate.md](airport-climate.md) | The airport climate: ten years of METAR temperatures by hour and calendar day, one edition a year |
| [fire.md](fire.md) | The active fire product: FIRMS detections aggregated hourly, pointer, index, sensor files |
| [river.md](river.md) | River flow in a showcase case: the `river/` directory, the network and gauge kinds |
| [satellite.md](satellite.md) | Geostationary imagery and its composites |
| [indicators.md](indicators.md) | The agriculture indicators: crop-area-weighted daily quantities per forecast run, appended to monthly files read by byte range |
| [metrics.md](metrics.md) | The run metrics: when each forecast run went live, measured from the publish workflows |
| [api.md](api.md) | The data API (experimental) |

## From the viewer to its specification

| In the viewer | Shows | Specified in |
|---|---|---|
| [`/gfs`](https://xue.ringsaturn.me/gfs), [`/sflux`](https://xue.ringsaturn.me/sflux), [`/ecmwf`](https://xue.ringsaturn.me/ecmwf), [`/ifs`](https://xue.ringsaturn.me/ifs), [`/aifs`](https://xue.ringsaturn.me/aifs), [`/arpege`](https://xue.ringsaturn.me/arpege), [`/cmageps`](https://xue.ringsaturn.me/cmageps), [`/cfs`](https://xue.ringsaturn.me/cfs) | Global forecasts | [sources.md](sources.md#forecasts), [zarr-profile.md](zarr-profile.md) |
| [`/hrrr`](https://xue.ringsaturn.me/hrrr), [`/rrfs`](https://xue.ringsaturn.me/rrfs), [`/woofnam`](https://xue.ringsaturn.me/woofnam), [`/iconeu`](https://xue.ringsaturn.me/iconeu) | Regional forecasts | [sources.md](sources.md#forecasts) |
| [`/gefsaero`](https://xue.ringsaturn.me/gefsaero), [`/cmadust`](https://xue.ringsaturn.me/cmadust), [`/silam`](https://xue.ringsaturn.me/silam) | Aerosol, dust and air-quality forecasts | [sources.md](sources.md#forecasts) |
| [`/mrms`](https://xue.ringsaturn.me/mrms), [`/jma`](https://xue.ringsaturn.me/jma), [`/hkonowcast`](https://xue.ringsaturn.me/hkonowcast), [`/cwa`](https://xue.ringsaturn.me/cwa) | Radar and precipitation nowcasts, rolling windows | [sources.md](sources.md#observations-rolling-windows) |
| [`/himawari`](https://xue.ringsaturn.me/himawari), [`/himawarijp`](https://xue.ringsaturn.me/himawarijp), [`/goeseast`](https://xue.ringsaturn.me/goeseast), [`/goeswest`](https://xue.ringsaturn.me/goeswest), [`/meteosat`](https://xue.ringsaturn.me/meteosat) | Geostationary imagery and its composites | [satellite.md](satellite.md) |
| [`/aurora`](https://xue.ringsaturn.me/aurora) | The aurora forecast | [sources.md](sources.md#observations-rolling-windows) |
| [`/showcase`](https://xue.ringsaturn.me/showcase) | Historical cases, some with river flow or fires | [stac.md](stac.md), [river.md](river.md), [fire.md](fire.md) |
| [`/typhoon`](https://xue.ringsaturn.me/typhoon), [`/tc/`](https://xue.ringsaturn.me/tc/) | Tropical cyclone tracks, forecasts and track errors | [tc.md](tc.md) |
| [`/airports/`](https://xue.ringsaturn.me/airports/) | One page per airport: METAR and TAF, and the usual temperatures | [airport.md](airport.md), [airport-climate.md](airport-climate.md) |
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

## Point product delivery

The point products ([tc.md](tc.md), [airport.md](airport.md),
[sounding.md](sounding.md), [synop.md](synop.md), [aq.md](aq.md),
[fire.md](fire.md), [alerts.md](alerts.md),
[airport-climate.md](airport-climate.md)) and the single-site radar
([nexrad.md](nexrad.md)) are delivered the same way. This section is that
contract; each product's §1 names its pointer, its directory and its files,
and states where it differs.

Everything is a static file under the data root, beside the run pointers
(`latest.json`, `latest-<model>.json`), `showcase.json` and the other
products' pointers.

**The pointer.** `latest-<product>.json` is the product's one mutable
object. Request it with caching disabled — `Cache-Control: no-cache`, in a
browser `fetch(url, {cache: "no-cache"})`; without it a browser cache may
answer with a pointer up to four hours old. It names the newest issue's
index ([schema](schemas/pointer.schema.json)):

```json
{"schemaVersion": 1, "product": "tc", "issued": "2026-09-13T01:00:00Z",
 "path": "tc/2026/09/13/tc.2026091301/index.json", "byteLength": 15930, "crc32": "5ca38836"}
```

- `schemaVersion` is the pointer's own and is 1; the index carries the
  product's.
- `path` is relative to the pointer and names the issue's `index.json`;
  which directories it may name is the product's rule.
- `byteLength` and `crc32` (zlib CRC32 of the file's bytes, eight lowercase
  hex digits) are the index's, so it can be requested as
  `<path>?v=<crc32>` through an immutable cache.

**The issue directory.** Each issue — an hour or a round, as the product
says — is one immutable directory, `<product>.<stamp>`, the stamp being
the UTC time the product was built for (`YYYYMMDDHH` or `YYYYMMDDHHMM`,
as the product says). A product with a day tree files it under the
stamp's UTC day, `<product>/<YYYY>/<MM>/<DD>/<product>.<stamp>/`, so the
data root does not carry a prefix per issue and an archive can be kept
for years without any listing level growing past a few dozen prefixes;
its pointer's `path` is then always
`<product>/<YYYY>/<MM>/<DD>/<product>.<stamp>/index.json`. A pointer
written before that layout names the flat `<product>.<stamp>/index.json`,
and a reader accepts both. A product without a day tree keeps its
directories flat under the data root.

The directory holds `index.json`, the product's own files and `item.json`,
the issue's STAC Item — a pure function of the index, read by a catalog
client and by nothing in the product ([stac.md](stac.md#point-products)).
Nothing in it changes once the pointer names it. Where a product allows a
manual rebuild of an issue, the rebuild writes the directory again, and
every file is addressed by its CRC, so a cache never serves one issue's
bytes under another's key. Paths
inside `index.json` are relative to it, a file name beside it unless the
product says otherwise; request each as `<path>?v=<crc32>` with the CRC
the index carries. Directories are pruned after the time each product
states.

**One file, read by range.** A product that carries many stations (or
warnings) in an issue puts them in one NDJSON file — per issue, or per
network — rather than one object each: one complete JSON object per line,
sorted by id. The row that names one (in the index, or in a network's
stations file) ends in the byte `offset` and `length` of its line's
object, so there are two ways to read it:

- **One.** Issue `GET <issue directory>/<file>?v=<crc32>` with
  `Range: bytes=<offset>-<offset + length - 1>`. The span stops before the
  newline, so the bytes that come back are that object exactly and parse
  on their own. One request, a few kilobytes.
- **All of it.** Fetch the file and read it line by line. No listing, no
  thousand small objects, and the file streams.

One file rather than one object per station is deliberate: a bucket full
of small objects is slow and expensive to traverse for anyone doing
statistics over the archive, and it bills per object.

The sequence below shows a reader reading one station of a product's live
issue by the pointer, index and range rules above.

```mermaid
sequenceDiagram
    participant Reader
    participant Root as Data root
    Reader->>Root: GET latest-‹product›.json, Cache-Control: no-cache
    Root-->>Reader: pointer: path, byteLength, crc32
    Note over Root: issue directory ‹product›.‹stamp›, immutable
    Reader->>Root: GET ‹path›?v=‹crc32›
    Root-->>Reader: index.json: files, CRCs, offset and length per row
    Reader->>Root: GET ‹file›?v=‹crc32›, Range: bytes=offset-(offset+length-1)
    Root-->>Reader: one station's JSON object
```

**Publishing.** A source that is late or unreachable is recorded in the
index's `sources[]` and the issue publishes without it. The pointer is
withheld only when the product's own condition holds (its §1 states it),
and then the previous issue stays live. The
pointer is written last, once every file the index names is in place. An
issue the pointer already names is finished: a build that resolves to it
builds nothing, unless it is a manual rebuild. When the reference
deployment builds each product is described in
[`contribution/publishing.md`](contribution/publishing.md#point-products)
and binds no reader.

**Deployment.** One-sided: a product is new files under a new pointer, so
a shell that does not know it never asks for it. A `schemaVersion` bump
follows the [compatibility](#compatibility) rule (ship the shell first);
an added optional field does not bump the version. In a product with
networks or sensors, a new one is a new entry in the index and new files,
which a reader of the same schema admits.

How these are built, tested and released is in
[`contribution/`](contribution/README.md); why the format looks as it does,
in [`contribution/architecture-rationale.md`](contribution/architecture-rationale.md).

Changes to these documents are listed in [`CHANGELOG.md`](../CHANGELOG.md).
