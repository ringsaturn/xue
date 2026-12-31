# The STAC catalog

The encoder derives a static [SpatioTemporal Asset
Catalog](https://stacspec.org/) (STAC 1.1.0) beside the JSON it always
writes (a run's `manifest.json`, schema v5; the per-model live pointer,
schema v1; `showcase.json`). The shell opens runs from it: a live run from
its source's live Item, rebuilt into the manifest it stands for
(§"Rebuilding the manifest from the Item"), a mosaic's members from theirs,
the showcase list from `showcase/items.json` and a case from its Item, a
point product's index from its live Item's `index` asset. It reads the
pointer and the manifest (or `showcase.json`, a point product's pointer)
only where the Item is missing or is not one it reads, such as an Item
published before the fields the manifest is rebuilt from, and polls a
source through whichever of the two it opened the run with. The Zarr
stores can be found the way the STAC ecosystem finds data too: `pystac` walks the catalog,
[`xpystac`](https://github.com/stac-utils/xpystac) / `odc-stac` open an
Item's `application/vnd.zarr` asset into xarray, and a STAC browser lists
the runs. This document is the contract: the layout, what each document
carries, and where it comes from.

The catalog is derived. Every document is a pure
function of a manifest, a point product's `index.json`, a `showcase.json`
row and the source registry
(`xuebuild/stac.py`), with no timestamps and no host names, which lets a
run built whole and a run built in pieces write the same bytes
(`tests/test_assemble.py`) and lets any document be regenerated from what
is on disk. The manifest the shell validates is the one rebuilt from the
Item, held to the same rules as a fetched one; a field the catalog has and
the manifest lacks is a summary.

## Layout

At the data root (`https://dataset.ringsaturn.me/xue/`), beside the
pointers:

| Path | STAC object | Mutable | Written by |
|---|---|---|---|
| `catalog.json` | the root Catalog: one `child` per source with a live feed (but a paused one: its prose in `xuebuild/stac_prose.json` says `"paused": true`, its runs are off the bucket), one per point product a pipeline publishes (all but `nexrad`), one for the showcase | yes (a pure function of the registry) | every publish, `showcase catalog` |
| `<source>/collection.json` | one Collection per source (`gfs`, `ecmwf`, `ifs`, `aifs`, `sflux`, `hrrr`, `mrms`, `jma`, `cma`), the STAC face of the live pointer | yes | `build-bin` (whole run), `assemble-run` |
| `<source>/item.json` | the live Item: the run's Item relocated to a path that never changes | yes, replaced by every publish | same |
| `<source>.<run>/item.json` | one Item per published run, beside its manifest | rewritten in place by a top-up, like the manifest | `build-bin` (whole run), `assemble-run` |
| `<product>/collection.json` | one Collection per point product (`sounding`, `airport`, `synop`, `tc`, `nexrad`, `fire`, `aq`, `alerts`), the STAC face of its live pointer; `nexrad` has no scheduled pipeline (the shell reads the public bucket), so its Collection is written only by a hand build and the root catalog does not name it | yes | the product's build, `xue stac --product` |
| `<product>/item.json` | the live Item: the newest issue's Item relocated to a path that never changes | yes, replaced by every issue | same |
| `<product>.<issue>/item.json` | one Item per issue, beside its `index.json` | no | same |
| `showcase/collection.json` | the Collection of the historical cases | yes | `showcase build` / `refresh` / `catalog` |
| `showcase/<case>/item.json` | one Item per case, beside its manifest | rewritten by `showcase refresh` | same |
| `showcase/items.json` | a static ItemCollection: every case Item, relocated to `showcase/` | yes | same |
| `index.html` | not a STAC object: the root's landing page for a reader arriving in a browser, naming `catalog.json` and these documents, listing every Collection with its licence (`xuebuild/stacindex.py`, from the registry and the prose, so a pure function like the catalog); the live run and extent are read from each Collection in the browser | yes (with the catalog) | wherever the catalog is, uploaded with it |

The flowchart below is the hierarchy of the documents in this table, with
the links between them as the sections below define them.

```mermaid
flowchart TD
    cat["catalog.json"] -->|child| sc["‹source›/collection.json"]
    cat -->|child| pc["‹product›/collection.json"]
    cat -->|child| shc["showcase/collection.json"]
    sc -->|item| li["‹source›/item.json<br>live Item"]
    sc -->|"alternate, xue:runs"| ri["‹source›.‹run›/item.json"]
    li --> ast["assets: manifest, bundles.zarr,<br>series, columns"]
    ri --> ast
    pc -->|item| pli["‹product›/item.json<br>live Item"]
    pc -->|alternate| pi["‹product›.‹issue›/item.json"]
    pli --> idx["index asset: index.json"]
    pi --> idx
    shc -->|item| cs["showcase/‹case›/item.json"]
    shc -->|items| ic["showcase/items.json"]
```

Mutable documents are served `no-cache`, like the pointer; an Item is too,
since a STAC client fetches it by its plain name rather than under a `?v=`
and a top-up rewrites it. Links are relative (`../catalog.json`,
`../gfs/collection.json`, `bundles.zarr`), so a client resolves them against
whichever origin it read the document from, and no document names a host.
There are no `self` links for the same reason.

The point products' documents are the same three shapes over an
`index.json` instead of a manifest; §"Point products" below.

The bucket keeps a source's newest `KEEP` runs (`prune-r2`; two for a
forecast model, so the live run and the one before it), and a run lasts
a few cycles at most: an hour or two for HRRR, minutes for an MRMS
round. A link into `<source>.<run>/` stops resolving when the run is
pruned, and a client that bookmarked one, or held a Collection in its
cache, would get a 404. The live run is therefore reached through one Item
at a stable path: `<source>/item.json`, the run's
Item with every relative href rewritten to reach into the run directory
(`../gfs.2026091512/bundles.zarr`) and nothing else changed
(`relocate_item`). Its `item` and `latest-version` links both name it; an
`alternate` link names the run's own copy beside its manifest (a round of a
rolling window has none: below). A client
that needs the live run follows `item`; one that needs the pointer's own
fields follows `xue:pointer` (`../latest.json`, `../latest-<source>.json`).
One that needs an earlier run still on the bucket reads the Collection's
`xue:runs` (§"The source Collection").
The live Item's assets still name objects that are deleted when the run is
superseded, so a client holds it no longer than the source's cadence, the
way the shell polls the pointer.

## The run Item

`<source>.<run>/item.json`, derived from `manifest.json` in the same
directory and nothing else. Id: the directory with `/` as `.`
(`gfs.2026091512`, `mrms.2026091509.1455`). Extensions declared:
[forecast v0.2.0](https://github.com/stac-extensions/forecast) (forecast
sources only), [datacube v2.3.0](https://github.com/stac-extensions/datacube),
[file v2.1.0](https://github.com/stac-extensions/file).

Time. The Item covers the run's whole axis: `start_datetime` /
`end_datetime` are the union of every axis the manifest's bundle metadata
carries (a rate that starts at the first step widens nothing; the last
frame is the end), and `datetime` repeats the start so a client that sorts on it can.
The `time` dimension carries `step` when the axis is uniform and `values`
(the exact instants, the datacube extension's spelling) when it is not —
GFS is hourly to F120 and 3-hourly after, which one step cannot state — so
a client reads the whole axis off the Item.
`forecast:reference_datetime` is the cycle (`runTime`), `forecast:horizon`
the longest lead as an ISO 8601 duration (`PT240H`), `forecast:perturbed`
`false`, since every published run is a deterministic control. An
observation (MRMS) declares no forecast fields; its `xue:observation` is
`true`.

Space. Every bundle entry carries the bundle's own full grid as `grid` — the
same block a store's `attributes.xue.grid` holds — so the Item reads an
exact grid and states it again, verbatim, as `xue:grid`, for a client that
needs the origin and steps without parsing `cube:dimensions`. A manifest
written before the field falls back to the bundle metadata a run's core
scalars always carry: the retired H.264 companion's on a run published with
one (the full grid), else a poster's, which is the grid decimated two to one
(`GridInfo.decimated`: same origin, doubled step), whose steps are halved
back — the origin is then exact and a regional far edge is right to within
one full cell. A wrapping grid is `[-180, -90, 180, 90]`. `bbox` and
`geometry` follow (two polygons when a window crosses the antimeridian).
On a grid on a map projection the block has no origin and steps in degrees:
`bbox` is the extremes of longitude and latitude its boundary cell centers reach
(over a rectangle its trapezoid does not fill), `cube:dimensions` `x` and `y` are
the grid's own axes in metres with its WKT2 as `reference_system`, and the Item
uses the [projection](https://github.com/stac-extensions/projection) extension:
`proj:code` null, `proj:wkt2`, `proj:shape` `[height, width]`, and `proj:bbox`
and `proj:transform` over the cells' outer edges.
The store's own `attributes.xue` stays the decode-time authority; a manifest
with no metadata at all (only the synthetic ones in tests) gets a null
geometry and a time dimension alone.

Variables. `cube:variables` has one entry per array the run publishes: a
scalar bundle is one, a vector bundle its two components (`ugrd10m` /
`vgrd10m` under `wind10m`, marked `xue:bundle`), each with the registry's
label and unit, and with the variable's codebook as `xue:quantization`
(the same block a store's `attributes.xue.variables[].quantization`
carries), so a client turns a stored code into a value without opening the
store. A bundle the registry does not know (a manifest admits any
well-formed name) is listed by name alone.

Assets. One per artifact, keyed by bundle:

| Key | What | `type` | `roles` |
|---|---|---|---|
| `manifest` | `manifest.json?v=<crc32>`, the manifest under the `?v=` a viewer fetches it with | `application/json` | `metadata` |
| `<bundle>` | the Zarr store the bundle is in (the run's shared `bundles.zarr`, `<bundle>.zarr` on a run published before shared stores), or the `.xue` container when the entry ships no store | `application/vnd.zarr` / `application/octet-stream` | `data` |
| `<bundle>-series` | the series companion (`<bundle>.series.zarr`) when the run publishes one, marked `xue:series: true` (`docs/zarr-profile.md`, "Series store") | `application/vnd.zarr` | `data` |
| `columns` | the run's column store (`columns.zarr`, `docs/zarr-profile.md`, "Column store") when the manifest names one, marked `xue:columns: true`; its `xue:kind` is `store`, `xue:tier` `full`, and `xue:crc32` its group document's CRC-32 (which carries every shard's CRC-32), and `file:size` the sum of the store's objects. It is absent from the Item until the run's `columns` job has attached it | `application/vnd.zarr` | `data` |
| `<bundle>-xue` | the container, when it ships beside a store | `application/octet-stream` | `data` |
| `<bundle>-<tier>`, `-<tier>-xue` | each reduced-resolution tier, likewise: `-half` on every source, `-quarter` too on the satellite disks and the 0.1° grids (`SourceSpec.variant_factors`), `-eighth` on a run published with it | | `data`, `overview` |
| `<bundle>-poster` | the first-frame poster (`.poster.bin`) | `application/octet-stream` | `overview` |
| `<bundle>-video`, `-video-index` | the retired H.264 companion and its index, on a run published with them (`docs/format.md`, "Retired artifacts readers still accept") | `video/H264`, `application/json` | `data`, `metadata` |

A store and a container beside it are not alternates in the
[alternate-assets](https://github.com/stac-extensions/alternate-assets)
sense (different bytes, different checksums), so each is an asset of its
own. Every asset carries `xue:kind` (`store`, `container`, `poster`,
`video`, `video-index`, `manifest`), data assets `xue:tier` (`full`, or
the rung's name `half` / `quarter` / `eighth`, read off the variant's
file suffix; the manifest lists a bundle's rungs in ascending factor
order), and reduced ones `xue:grid` (`width`, `height`). Every asset of a
bundle (its stores and containers at every tier, its segments, its series
store, its poster, the retired video and its index) carries `xue:bundle`,
the bundle's id; only the `manifest` and `columns` assets belong to none. A
shared store (`bundles[.<tier>].zarr`, or a segment of one) is the href of
every bundle's asset of its tier, one asset per bundle as before; there
`xue:bundle` is also the id a reader selects in the group's `xue_bundles`
(`docs/zarr-profile.md`, "Reading"), whereas a store of one bundle
(`<bundle>.zarr`, a series store) carries its metadata in
`attributes.xue`. Sizes and checksums use the file
extension: `file:size` is the manifest's `byteLength` (for a store, the
bundle's share of its objects: its arrays and the coordinates it uses), and
`file:checksum` is
the manifest's `crc32` as a multihash: the multicodec table gives CRC-32
the code `0x0132`, so the value is `b20204` + the eight hex digits. A store
is many objects and its `crc32` is that of its root `zarr.json` (the same
on every asset naming a shared store), so it gets no `file:checksum`; the
bare `xue:crc32` on every asset is the artifact's `?v=`.

`application/vnd.zarr` is the media type pystac 1.14 registers for a Zarr
store (`MediaType.VND_ZARR`); the `application/vnd+zarr` spelling older
catalogs carry is the same thing.

### Rebuilding the manifest from the Item

Every manifest field the shell reads is in the run Item, so a viewer can
open a run from its Item alone and the Item can stand in for the manifest.
Beside the fields above, the Item carries:

| Field | On | Value | From the manifest |
|---|---|---|---|
| `xue:bundles` | properties | the bundle ids in the manifest's order | `bundles[].variable` |
| `xue:run` | properties | the live pointer's `run` (`2026120218`): the hour of `runTime` as `YYYYMMDDHH`, for a rolling round too (on a case Item, the row's `run`), so no reader parses the Item id | `runTime` |
| `xue:bundleGrid` | every full-tier store and container asset of a bundle whose entry has a `grid` | that block, verbatim (bundles of one run may differ, so the Item-level `xue:grid` does not stand for each; an asset's `xue:grid` stays a tier's `{width, height}`) | `bundles[].grid` |
| `xue:bandwidth` | every reduced-tier store and container asset (both, when the tier ships both) | an integer, bits per second | `bundles[].variants[].bandwidth` |
| `xue:metadata` | every `<bundle>-poster` asset | the poster's bundle metadata, parsed: an object equal to what `metadataJson` parses to (its axis, profile and variables, and the poster's grid), of any `schemaVersion` a manifest's poster may hold (1 and 2 included, which readers read forever) | `bundles[].poster.metadataJson` |

A reader rebuilds the manifest this way. It first checks that the
`manifest` asset's href carries the `?v=` its `xue:crc32` states, the same
check a viewer makes of a pointer and the manifest it names; an Item where
the two differ is refused. `schemaVersion`, `model`,
`product`, `runTime` and `forecastHours` are `xue:manifestSchemaVersion`,
`xue:model`, `xue:product`, `xue:runTime` and `xue:forecastHours`. One
bundle entry per id of `xue:bundles`, in that order; its assets are those
whose `xue:bundle` is the id. The keys follow a grammar (the bundle id,
then `-xue`, `-series`, `-<tier>`, `-<tier>-xue`, `-poster` or
`@<segment>`), which is informative only: a reader selects by the fields,
never by parsing a key.

- the full tier is the assets with `xue:tier` `full`, `xue:kind` `store`
  or `container` and no `xue:series`. A store is the entry's `zarr`
  (`path` the href, `byteLength` `file:size`, `crc32` `xue:crc32`), a
  container its `path`, `byteLength` and `crc32`; `grid` is the asset's
  `xue:bundleGrid` when it carries one;
- a store cut into segments is one asset per segment, each with
  `xue:segment`. The writer lists them in ascending time order (the
  manifest's), but a reader orders them by `xue:segment`, whose
  `YYYYMMDDHHMM` strings sort chronologically, and never by the order of
  the keys: the entry's `zarr` is `{byteLength, segments}`, `segments`
  those assets as stores in that order and `byteLength` the sum of their
  `file:size`;
- the asset with `xue:series` is `series`;
- each reduced tier is a variant, in ascending factor order (`half`,
  `quarter`, `eighth`): `width` and `height` from its `xue:grid`,
  `bandwidth` from `xue:bandwidth`, its store (or segments) and its
  container as for the full tier;
- the asset with `xue:kind` `poster` is `poster`: `width` and `height` from `xue:grid`,
  `path`, `byteLength`, `crc32`, and `metadataJson` the serialization of
  `xue:metadata`;
- `columns` is the manifest's `columns`.

The shape a viewer holds such an Item to is
[`schemas/stac-item.schema.json`](schemas/stac-item.schema.json) (run and
case Items alike; `schemas/stac-itemcollection.schema.json` for
`showcase/items.json`), beside the STAC specification's own schemas.
Hrefs are relative to the Item, so a reader resolves them against the
Item's own URL: the live Item's reach into the run's directory
(`../gfs.2026091512/bundles.zarr`). The retired video block is not
rebuilt; the shell leaves it unread. What the shell adds in memory and
never reads off the wire (a borrowed bundle's `borrowed` block) has no
field here.

## The source Collection

`<source>/collection.json`. Id: the source id. `title`, `description`,
`license` (an SPDX id, `CC-BY-4.0` for ECMWF, or `other` with a `license`
link, the NOAA open data policy) and `providers` come from a table in
`xuebuild/stac.py`; `keywords` name the kind (`forecast` / `observation`)
and the model. `extent` is the live run's: its bbox, its
`[start_datetime, end_datetime]`. A forecast source's `summaries` carry
`forecast:reference_datetime`. Links: `root` and `parent` to the catalog,
`item` and `latest-version` to the live Item beside it, `alternate` to the
run's own Item, `xue:pointer` to the live pointer, `license`. A round of a
rolling window (`build-bin --round`: MRMS, JMA, the radars, the satellites)
writes no Item beside its manifest, so its Collection has no `alternate`:
a round is kept minutes, nothing reads its own copy, and on a feed that
publishes every few minutes the object would be one more bucket write per
round. The live Item is still the round's Item, relocated (its id
`<source>.<run>.<HHMM>`). `xue:live`
repeats the Item id and `xue:pointer` the pointer's file name.

A run with an Item of its own also lists the runs the bucket keeps beside
it. `xue:runs` names their directories, the live run first and then the
earlier ones, newest first (`["gfs.2026120606", "gfs.2026120600"]`), and
each earlier run has an `item` link to its own Item beside its manifest
(`../gfs.2026120600/item.json`), titled with that run's title. The
writer never lists the bucket: the list is the one the Collection on the
bucket carried, with the run going live put in front and cut to the
publish's `KEEP` (`xue collection-runs`, run by `upload-r2-pointer` just
before the Collection goes up). Publishing the live run again (a top-up, a
column attach) leaves the list as it is. A Collection written before the
field counts as listing only its live run. `prune-r2` keeps every run the
live Collection lists, so a listed Item is never deleted while the
Collection names it. The extent and the `forecast:reference_datetime`
summary stay the live run's. A rolling round's Collection carries no
`xue:runs`.

## Point products

Nine products beside the runs have no run manifest: the radiosonde
soundings (`docs/sounding.md`), the airport reports (`docs/airport.md`),
the surface station observations (`docs/synop.md`), the tropical cyclone
tracks (`docs/tc.md`), the single-site radar (`docs/nexrad.md`), whose
data are polar Zarr stores but whose index is a window manifest, and the
active fire detections (`docs/fire.md`), the air-quality stations
(`docs/aq.md`), the weather warnings (`docs/alerts.md`) and the airport
climate (`docs/airport-climate.md`), whose data are a station Zarr store.
Each publishes a mutable `latest-<product>.json` naming an immutable
`<product>.<issue>/index.json`, and each gets the same three documents a
source does — a Collection, a live Item, an Item per issue — derived from
that `index.json` alone and from nothing else.

`<product>/collection.json`. Id: the product id. `title`, `description`,
`license`, `keywords` and `providers` come from the `pointProducts` entry in
`xuebuild/stac_prose.json`; none of them has an SPDX identifier to name, so
all are `other` with the terms linked: the WMO Unified Data Policy
(Resolution 1, Cg-Ext(2021)) for the soundings, with the Licence Ouverte
2.0 beside it for Météo-France's, the NWS disclaimer for the
airport caches (a work of the US government is in the public domain, which
is not CC0), each network's terms for the surface stations (JMA's website
terms, the Public Data License v1.0, for AMeDAS), NOAA Open Data
Dissemination (attribution requested, no endorsement) for the radar,
NASA's Earth science data use guidance (no restriction, the FIRMS
acknowledgement requested, which the description carries in full) for the
fires, and both of the first two plus CC BY 4.0 for the tracks, whose sources are
several agencies at once; the AirNow Data Exchange Guidelines and the
DATA.GOV.HK terms for the air-quality stations, and the NWS disclaimer,
JMA's website terms, the Public Data License 1.0 (with a `via` link to
the agency's GIS data page, whose credit and survey approval notice the
JMA provider's description carries for the warning area boundaries) and
the Open Government Licence – Canada for the warnings; the Iowa
Environmental Mesonet's disclaimer (public domain, attribution appreciated)
for the airport climate. `extent` is the whole world and
`[[null, null]]`: every issue is a rolling window whose start moves, so a
Collection stating the live issue's bounds would be wrong as soon as the
next one lands, and the description says so. The airport climate counts
whole past years, so its Collection states the live edition's interval.
Links: `root` and `parent` to
the catalog, `item` and `latest-version` to the live Item beside it,
`alternate` to the issue's own copy, `xue:pointer` to the live pointer,
`describedby` to the product's document, and the `license` links.
`xue:live` repeats the Item id and `xue:pointer` the pointer's file name.

the issue directory's `item.json`: `sounding/2026/09/14/sounding.2026091402/`,
`tc/2026/09/13/tc.2026091301/`, `airport/2026/09/16/airport.202609161430/`,
`synop/2026/10/05/synop.202610050010/`, `aq/2026/10/31/aq.202610311545/`,
`alerts/2026/11/01/alerts.202611010005/`, `nexrad.202610050805/`,
`fire.202610120500/` (the NEXRAD and fire rounds stay flat; an issue published
before its product's archive tree sits flat too). Id: the directory's own name
(`sounding.2026091402`, `aq.202610311545`, `alerts.202611010005`,
`airport.202609161430`, `synop.202610050010`,
`nexrad.202610050805`, `fire.202610120500`, `tc.2026091301`). An airport
climate edition is named by its years,
`airport-climate/airport-climate.2016-2025/`, not by an instant.
Extensions: [file v2.1.0](https://github.com/stac-extensions/file) alone —
a point product is a set of stations, not a cube, and declares no
`cube:dimensions` and no forecast fields.

Space. `geometry` and `bbox` are the box around the stations the index
lists: the soundings', the airports' and the surface stations' own
positions, the radars' antennas in the window's site table, a storm's headline
position. It is the plain minimum and maximum over those points, so two
storms either side of the Pacific make a box the long way round rather
than one across the antimeridian. A fire index carries no positions —
the detections are wherever something burns — so a fire round with any
detection is the whole world, `[-180, -90, 180, 90]`, and one without is
`null`. A warnings round is the union of its index rows' boxes (each
warning's polygon, or its area codes' boxes from the boundary set,
`docs/alerts.md` §5); a round whose warnings have no box at all is the
whole world, and one with no warning `null`. The air-quality stations, like the surface
stations from synop schema v2, keep their positions in the per-network
stations files, which the Item is built from with the index. An index whose storms have nothing
observed has no positions at all, and then `geometry` is `null` with no
`bbox`, which STAC allows.

Time. `datetime` is the issue (`issued`), what a client sorts on, and the
period it covers is in the two bounds: for a sounding issue the oldest
nominal time any station still carries to the newest ascent in it, for an
airport, synop or aq round the 24 hours of history it holds (`issued − 24 h`
to the newest observation), for a warnings round the oldest `sent` of a
warning still in force to the round, for a nexrad round the first to the newest
sweep the window holds, for a fire round its `window.start` to the newest
acquisition any sensor carries, for a tc issue the earliest and latest headline
position, for an airport climate edition the first to the last second of
its years. An empty index is the instant it was issued.

Properties. `xue:product`, `xue:schemaVersion`, `xue:issued`,
`xue:stations` (`xue:storms` for the tracks; the window's sites for the
radar; `xue:detections`, the detections in the window, for the fires;
`xue:alerts`, the warnings in force, for the warnings) and
`xue:sources`, the
index's own `sources[]` reduced to `{id, ok}` so a client sees which
gateway or centre was down without reading the index. A sounding issue
also carries `xue:watermark`, the product's account per source of how
current it is.

Assets. One per file the issue publishes, each under the `?v=<crc32>` a
reader fetches it with, with `file:size` and `file:checksum` (the crc32 as
a multihash, as a run's artifacts carry):

| Key | What | `type` | `roles` |
|---|---|---|---|
| `index` | `index.json?v=<crc32>`, under the CRC the pointer carries | `application/json` | `metadata` |
| `soundings` / `history` | the product's one NDJSON file | `application/x-ndjson` | `data` |
| `<network id>` | a synop or aq round's NDJSON file per network, with `xue:network` | `application/x-ndjson` | `data` |
| `<network id>.stations` | a synop (schema v2) or aq round's stations file per network, `xue:kind` `stations`, with `xue:network` and `xue:stations` | `application/json` | `data` |
| `<network id>` | an alerts round's NDJSON file per network, one warning per line, `xue:kind` `alerts`, with `xue:network` | `application/x-ndjson` | `data` |
| `<network id>.areas` | the boundary set an alerts network's area codes resolve against, outside the round (`../alerts-areas/<set>.<version>.pmtiles`), `xue:kind` `areas` | `application/vnd.pmtiles` | `data` |
| `<sensor id>` | a fire round's NDJSON file per sensor, one UTC hour per line, with `xue:sensor` | `application/x-ndjson` | `data` |
| `<storm id>` | one JSON file per system a tc issue lists | `application/json` | `data` |
| `n0b` / `n0g` | a nexrad round's own polar store per product (`n0b.zarr`), `xue:kind` `store`; `file:size` is the root document and the shard, and the store carries `xue:crc32` (its root document's, the `?v=`) rather than `file:checksum`, as a run's stores do | `application/vnd.zarr` | `data` |
| `climate` | an airport climate edition's station store (`climate.zarr`), `xue:kind` `store`, with `xue:crc32` (its root document's) and no `file:checksum` | `application/vnd.zarr` | `data` |

The NDJSON asset's `description` states the addressing rule, which is the
point of the layout: one station per line, sorted by id, and a station's
`offset` and `length` in the index are the byte span of its line's object
(the newline excluded), so one station is one `Range` request and the
whole file still streams. A fire sensor file is one hour per line instead,
and one sensor's hours are consecutive, so a span of hours is one `Range`
request. A nexrad round's Item names only that round's
stores: the older rounds of the window are their own Items, and the index
asset — the window manifest — spans them all. Assets carry `xue:kind`
(`index`, `series`, `store`, `storm`), and a storm's also `xue:level` and
`xue:basin`.

The live Item at `<product>/item.json` is that Item relocated
(`relocate_item`), every href reaching into the issue directory, so
the URL a client bookmarks still resolves after the issue it named is
pruned (each product's retention is in its own document).
An issue whose build withheld the pointer (no source contributed, both
observation sources failed, no FIRMS file arrived) gets its own Item and nothing else: the
Collection and the live Item follow the pointer, as a source's do.

## The showcase

`showcase/collection.json` lists one `item` link per case in
`showcase.json`'s order (newest event first), and an `items` link to
`showcase/items.json`; its extent is the union of
theirs (first) followed by each case's own, and its `license` is `other`
because the cases come from several sources; each Item states its own
under `license`. `showcase/<case>/item.json` derives from the case's
`showcase.json` row and its manifest: `id` is the case id; `bbox` is the
row's `dataBbox` (exact); `datetime` is the `eventTime`, what a search
should find the case by, with the period in `start_datetime` /
`end_datetime`; `title` and `description` are the English strings, and the
whole thirteen-locale maps sit under `xue:title` / `xue:summary`, with
`xue:tags`, `xue:credit`, `xue:defaultVariable`, `xue:eventTime`. A
forecast case declares the forecast fields like a run; an observation case
does not, and neither does a record of years (below). Assets are the same
per-bundle set as a run's, and the manifest is rebuilt from them the same
way.

Every other field of the row the shell reads is carried verbatim, so a
viewer lists and opens a case from its Item alone: `xue:run`,
`xue:dataBbox`, `xue:variables`, `xue:byteLength`, and, when the row has
them, `xue:timeZone`, `xue:timeline`, `xue:view`, `xue:markers`,
`xue:captions`, `xue:parts`, `xue:wind`, `xue:imagery`, `xue:radar`,
`xue:fire`, `xue:river`, `xue:context`, `xue:thumbnail` (the blocks' paths
stay relative to the case's directory, as in the row; `xue:thumbnail` is the
name of a WebP there, `thumbnail.<crc32>.webp`, for a list to show). The rest of the row is a field the
Item has under another name: `id` is the Item's `id` and `xue:case`,
`title` and `summary` `xue:title` and `xue:summary`, `modelId`
`xue:source`, `model`, `product`, `runTime` and `forecastHours` the
manifest's (`xue:model`, …), `bbox` `xue:bbox`, `grid` `xue:grid` (the
row's `{width, height}`), `manifestPath` `showcase/<id>/manifest.json`, and
`manifestCrc32` the `manifest` asset's `xue:crc32`.

`xue:timeline` says how a case's axis is read where its dataset does not
([`showcase/README.md`](../showcase/README.md)). `daily` is a record of
days, each frame read by its UTC date; the Item's times are the axis's own,
as on any case. `yearly` is a record of years, one frame a calendar year. A
bundle's axis reaches 65534 hours at most, under eight years
([`bundle.md`](bundle.md), "Time Axis"), so on such a case the axis is
nominal:

> A frame's year is the UTC year of `xue:runTime` plus the frame's offset
> on the axis, in axis units.

With `xue:runTime` `1979-01-01T00:00:00Z`, `unitSeconds` 3600 and offsets 0
to 46 the frames are the years 1979 to 2025, an hour of the axis a year.
The Item of a yearly case is dated by its years. `start_datetime` is the
first year's `-01-01T00:00:00Z` and `end_datetime` the last year's
`-12-31T23:59:59Z`; `datetime` is the `eventTime` where the row has one and
the `start_datetime` otherwise, as on every case. The `time` dimension
states each frame at the first instant of its year, over the union of the
bundles' axes: `step` is the years between them (`P1Y`) where the record
misses none, and `values` lists them where it does. The Item declares no
forecast fields, whatever its source: its run time is no cycle and its
offsets are no leads. `xue:runTime`, `xue:forecastHours` and
`xue:frameCount` stay the manifest's, which a viewer rebuilds from them.

The stores are not dated this way. On a yearly case a store's `time`
coordinate and a bundle's `runTime` hold the nominal axis (on the example,
47 values an hour apart from 1979-01-01 00Z). A reader of the Zarr stores
must take each frame's year from the rule above; the coordinate does not
hold it.

A case's `xue:source`, whether it declares the forecast fields, and its
`license` come from the registry's entry for the row's `modelId`. A
showcase published outside this catalog may hold cases of a source the
registry does not have; its publisher describes each such source to
`write_showcase_documents` (`sources`, by `modelId`: `id`, the same
`modelId`; `observation`, a boolean; `license`, an SPDX license id, or
`other` with the terms linked from its own pages, matching STAC's
`^[\w\-\.\+]+$`). A registered source cannot be described again, and every
description is checked whether a case names it or not.

Such a showcase also describes itself (`site`): its root catalog's `id`
(not `xue`), `title` and `description`, and its Collection's `title`,
`description` and `providers` (STAC Provider objects: `name`, and
optionally `description`, `roles` out of `licensor`, `producer`,
`processor`, `host`, and an absolute `url`). Its `showcase/collection.json`
then carries those in place of this catalog's, and its `catalog.json`,
beside `showcase/`, is a Catalog of that id with one `child`, the
showcase, so every `root` and `parent` link of its Items, Collection and
`items.json` reaches a document. No landing page is written. `root=False`
writes no root catalog at all, for a publisher that keeps its own there.
Its `showcase/items.json` is what the shell lists the cases from;
`showcase.json` is read only while the shell still falls back to it.

`showcase/items.json` is every case Item in one document, so a reader
lists the cases (the viewer's showcase page) in one request: a static
STAC ItemCollection (`{"type": "FeatureCollection", "features", "links"}`)
whose features are the case Items in `showcase.json`'s order, each
relocated from `showcase/<case>/` to `showcase/` (`relocate_item`: the
same Item, its hrefs reaching the same objects, `<case>/bundles.zarr`,
`../catalog.json`), and whose links are `root` (`../catalog.json`) and
`parent` (`collection.json`). The Collection names it with rel `items`,
type `application/geo+json`: the rel OGC API Features and the STAC API
give a Collection's items endpoint, which here is one static file rather
than a paged search. It is written with the Collection and served
`no-cache` like it.

## Producing it

`xuebuild build-bin` for a whole run and `xuebuild assemble-run` for one
built in pieces write the run's Item, the live Item, the Collection and the
catalog right after the manifest and the pointer (the report's `stac` names
the four files); a piece of a fanned-out publish (`build-bin --bundles`)
writes none, since an Item describes a whole run. `showcase build`,
`refresh` and `catalog` write the cases' documents (the Items,
`items.json`, the Collection) whenever they rewrite `showcase.json`. The run's Item is uploaded with the manifest; the live
Item, the Collection and the catalog with the pointer, the Item first, so
the Collection never names a live Item that is not there yet; the
showcase's with the showcase. The live Item and the pointer are a source's
two mutable documents and name the same run: neither is uploaded without
the other, and a run either names is never pruned
([`contribution/publishing.md`](contribution/publishing.md#the-pointer-and-the-live-item)).
`showcase/items.json` and `showcase.json` likewise go up together. Which targets do it is in
[`contribution/publishing.md`](contribution/publishing.md#stac-catalog).
A publish that predates this document has no Item, and that is not an
error.

A point product's build (`xue sounding-build`, `airport-build`,
`tc-build`) writes the same four documents right after its index and
pointer, from the index on disk, and reports them the same way;
`xue stac --product sounding|airport|tc --issue <YYYYMMDDHH|YYYYMMDDHHMM>`
rewrites them for an issue already built. The issue's Item is uploaded
with its index (`no-cache`, `application/geo+json`, held out of the
immutable sync), then the pointer, then the live Item, the Collection and
the catalog — the same order as a run's.

Every document is validated on write against a structural contract
(`validate_item` / `validate_collection` / `validate_catalog` in
`xuebuild/stac.py`: the required fields, the link rels, a bbox in range,
the checksum matching the crc); the published JSON Schemas are not fetched
in the pipeline. `tests/test_stac.py` holds the shapes above and, when
`pystac` is installed, round-trips them through it.

## Reading it

```python
import pystac, xarray as xr

catalog = pystac.Catalog.from_file("https://dataset.ringsaturn.me/xue/catalog.json")
gfs = catalog.get_child("gfs")
run = next(gfs.get_items())  # the live Item, …/gfs/item.json
asset = run.assets["tmp2m"]
store = asset.get_absolute_href()  # …/gfs.<run>/bundles.zarr, every bundle of the run
ds = xr.open_zarr(store, zarr_format=3)  # the profile in docs/zarr-profile.md
tmp2m = ds["tmp2m"]  # arrays are named by variable; xue:bundle names the bundle
```

`run.properties["cube:variables"]` says what else the run carries and in
which unit; `run.assets["manifest"].href` is the manifest under its `?v=`,
for a client that needs the shell's own view of the same run.

---

Part of the Xue specification, licensed under [CC BY 4.0](../LICENSE-CC-BY).
