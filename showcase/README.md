# Historical showcase cases

A case is one past weather event — a forecast run, or a series of
observations — cropped to the region and hours the event is about, and
published as a permanent dataset alongside the live feed. Cases are what
`showcase.html` lists and what `/showcase/<id>` plays back.

Everything about a case comes out of the ordinary pipeline: same encoder, same
Zarr stores (`showcase build` writes them alone, the way live runs are
published; `--xue` adds the `.xue` containers; cases built before 2026-09-15
were `.xue` containers and have been rebuilt), same schema v5 manifest. Only two knobs differ from a live
run — a bounding box (`--bbox`, `crop_grid`) and a subset of variables — and
both keep the output small enough that a case can stay published forever.
`make prune-r2` only ever deletes `<model>.<run>/` directories, so nothing
retires a case.

## Adding a case

1. Write `showcase/cases/<id>.json` (the filename must match the `id`):

   ```json
   {
     "id": "zhengzhou-2021",
     "title": { "zh": "郑州「7·20」特大暴雨", "en": "Zhengzhou 7·20 rainstorm" },
     "summary": { "zh": "…", "en": "…" },
     "model": "gfs",
     "run": "2021071800",
     "hours": 120,
     "bbox": [105.0, 28.0, 122.0, 42.0],
     "variables": ["prate", "wind10m"],
     "defaultVariable": "prate",
     "eventTime": "2021-07-20T08:00:00Z",
     "tags": ["rainstorm", "asia"],
     "credit": "NOAA GFS"
   }
   ```

   - `title` and `summary` must carry every UI locale — the thirteen in
     `web/src/ui/i18n/i18n.ts` (`zh`, `zh-Hant`, `en`, `ja`, `ko`, `de`, `fr`, `es`,
     `pt`, `tr`, `ru`, `ne`, `ar`; `tests/fixtures/locales.json` holds the two lists
     to one). A case is published content: a shell offered in thirteen
     languages must not show an English card in ten of them.
   - `bbox` is `[west, south, east, north]` in degrees. `west > east` crosses
     the antimeridian. The crop rounds outward to whole grid cells, so the
     published data always covers the box outright.
   - `hours` must land on the model's published axis (GFS and sflux: hourly to
     f120, then 3-hourly to f240; ECMWF: 3-hourly to 144, then 6-hourly;
     HRRR: hourly to 18, from a cycle at any hour). On
     an observation source it is where to stop, and must be a whole hour the
     dataset carries a frame at — the frames in between come at whatever
     cadence the file has (six minutes for the radar mosaic).
   - `variables` is any subset of what the model publishes, in any order —
     `tmp2m`, `prate`, `wind10m`, `dswrf` on sflux only, and `cref` on radar
     and HRRR. The manifest ships just these, and the viewer hides the
     buttons for the rest. An HRRR case is cropped from the regular grid the
     encoder resamples the model onto, so its `bbox` works like any other.
   - Optional: `defaultVariable` (defaults to the first), `eventTime`, `tags`,
     `credit`, `profile`, `timeline`.
   - `timeline: "daily"` marks a record of days — a model's simulated or
     reanalysed days, one frame each, rather than a forecast run or an
     observation window. The viewer then reads each frame by its UTC date
     (`2010-05-01`, not a lead hour nor a clock in the viewer's zone), names
     the case by the days it spans instead of a cycle, and labels the
     track's ends with their dates. The row carries it on unchanged.
   - `timeline: "yearly"` marks a record of years, one frame a calendar
     year. A bundle's axis reaches 65534 hours at most, under eight years
     ([`docs/bundle.md`](../docs/bundle.md), "Time Axis"), so on such a
     case the axis is nominal:

     > A frame's year is the UTC year of the bundle's `runTime` plus the
     > frame's offset on the axis, in axis units.

     With `runTime` `1979-01-01T00:00:00Z`, `unitSeconds` 3600 and offsets
     0 to 46 the frames are the years 1979 to 2025, an hour of the axis a
     year. The viewer reads each frame by its year (`YEAR` `2024`, with the
     frame's place in the record beside it, `46 / 47`), names the case by
     its first and last year (`1979 – 2025`), labels the track's ends with
     them, stands a tick on every year, full height on the years divisible
     by ten, and names the decades under them. It offers no cycle to pick
     and no swipe comparison, as on a daily record, and opens at the
     slowest playback rate unless the viewer has chosen one.

     The store's `time` coordinate and the bundle's `runTime` hold that
     nominal axis as they hold any other: on the example the coordinate
     runs from 1979-01-01 00Z to 1979-01-02 22Z, an hour apart, and the
     row's `forecastHours` is 46, the last offset. A reader of the Zarr
     store outside the viewer must take each frame's year from the rule
     above; the coordinate does not hold it. What the viewer keys by valid
     time (`captions`, a marker's `time`, `imagery`, `fire`, `river`,
     `radar`, a borrowed `wind`) is keyed by the nominal instants on a
     yearly case, so leave those blocks out of one. The case's Item is
     dated by its years ([`docs/stac.md`](../docs/stac.md), "The
     showcase").

     The one yearly case, `global-warming-1979-2025`, has no definition
     under `showcase/cases/` and is not built by `xue showcase build`:
     `xue era5-annual` writes its directory, `case.json` included, from
     monthly means
     ([`docs/contribution/sources.md`](../docs/contribution/sources.md),
     "era5, the annual record"), and `xue showcase catalog` lists it from
     that `case.json` as it lists every case on the data root.

   An observation case on the CMA radar mosaic is the same file with one
   substitution: instead of a `run` to fetch it names the local `dataset`
   it is built from, and `hours` counts from the first frame of that file
   rather than from an analysis.

   ```json
   {
     "id": "shadel-2026",
     "model": "cma",
     "dataset": "typhoon_shadel/shadel_track_hourly_20260826-0903_z4.nc",
     "hours": 212,
     "variables": ["cref"]
   }
   ```

   A relative `dataset` resolves against `$XUE_OBSERVATION_ROOT` (default
   `data/observations`).
   Nothing publishes them, so an observation case is only rebuildable by
   someone who has the dataset — the built output is an ordinary case like any
   other.

   A forecast without a feed takes the same shape. The WOOF nest
   (`woof`, a WRF run commissioned on Recast's service) is never fetched:
   its case names the `dataset` *directory* the `xue wrf-series` tool wrote
   (one `woof.<run>.<variable>.nc` per variable) and no `run` — the cycle
   comes out of the series' own time axis — while `hours` is still a point
   on the source's axis, hourly from f001 to f072.

   ```json
   {
     "id": "fuji-woof-2026-10-10",
     "model": "woof",
     "dataset": "woof/fuji-2026-10-10/",
     "hours": 12,
     "variables": ["tmpsfc", "tmp2m", "wind10m", "lcdc", "cloud3d"]
   }
   ```

   `cloud3d` is the volume of the run's cloud water on 24 altitudes
   (0.25–12 km MSL), drawn in 3D over the terrain.

   An MRMS case is the third shape — an observation that is *fetched*:
   like a forecast case it names a `run`, the first hour of its window
   (any hour, `YYYYMMDDHH`), and `hours` is the window's length; there is
   no `dataset`. The frames come off the NOAA bucket every two minutes,
   the reflectivity and the rate as separate objects, and a slot either
   product lacks is a gap on the axis; a window the archive cannot fill to
   its last hour is refused rather than shortened. Expect the picture to
   advance in steps: a radar volume scan takes four to six minutes, so
   about every other frame repeats the last one over a radar's coverage. `variables` is `cref`
   and, optionally, `prate`.

   ```json
   {
     "id": "ida-2021",
     "model": "mrms",
     "run": "2021082912",
     "hours": 12,
     "bbox": [-95.0, 27.0, -85.0, 33.0],
     "variables": ["cref", "prate"]
   }
   ```

   Watch the size: an observation case keeps the source cadence, so it is
   frames × grid, not hours × grid. The radar mosaic at six minutes is ten
   times an hourly case, and MRMS at two minutes thirty times, which is
   what the `bbox` is for — on the thinned 0.02° grid a 10° × 6° box is
   150 000 cells, a few tens of kilobytes a frame. The download is the
   whole national mosaic for every frame (about 1.5 MB gzipped per
   product), so a twelve-hour case fetches half a gigabyte per product.

   An `mrms` case may carry the single-site radars of the same night
   beside the mosaic: an optional `radar` block names the NEXRAD window
   built for it, which the viewer draws one site at a time in place of the
   mosaic ([`docs/nexrad.md`](../docs/nexrad.md)).

   ```json
   "radar": {"window": "radar/index.json", "defaultSite": "GWX", "defaultProduct": "n0g"}
   ```

   `window` is relative to `showcase/<id>/`. The window is built
   separately, as one polar store per product for the whole case (`xue
   nexrad-case showcase/nexrad-cases/<id>.json`, writing
   `web/public/data/showcase/<id>/radar/`), and the catalog row gains its
   `byteLength` and `crc32` when the case is refreshed or rebuilt. A shell
   that does not know the block plays the mosaic alone.

   A case may carry active fires over its axis: an optional `fire`
   block names a fire round built into the case's directory
   ([`docs/fire.md`](../docs/fire.md)), which the viewer draws in place of
   the live product, switched on: every detection from the round's start up
   to the playhead, the newest overpass and the one before it set apart
   from the older ground, with the mean wind since the newest pass drawn
   from it when the case has a wind (its own `wind10m`, or a borrowed one).

   ```json
   "fire": {"window": "fire/index.json"}
   ```

   Build the round with `xue fire-build --offline --window-hours <h>` from
   a raw directory of FIRMS-format files, long enough a window that its
   start reaches the first detection, and copy its `index.json` and sensor
   files to `showcase/<id>/fire/`. The catalog row gains the index's
   `byteLength` and `crc32` when the catalog is written, as for a radar
   window.

   A flood case may carry river flow beside its field: an optional
   `river` block names a river index built into the case's directory
   ([`docs/river.md`](../docs/river.md)). On a network case it is a
   hydrological model's streamflow on every reach (the National Water
   Model for `guadalupe-2025`), one network store per track over the
   reaches' GeoParquet; on a grid case, whose model discharge is the case's
   own field (EFAS), it carries the gauges' observed series, their
   reported peaks and the mapped flood extents.

   ```json
   "river": {"index": "river/index.json"}
   ```

   The reaches are coloured by their flow against their usual flow. A
   block may instead name one of the case's variables as `color`
   (`{"index": "river/index.json", "color": "dis"}`): the reaches are then
   coloured by their flow through that bundle's palette and codebook, on
   the field's own legend.

   Build the directory with `python -m xuebuild.river build
   showcase/river-cases/<id>.json` (writing
   `web/public/data/showcase/<id>/river/` from the work directory the
   definition names; GeoParquet needs pyarrow), then refresh the case. The
   catalog row gains the index's `byteLength` and `crc32` when the catalog
   is written, after every store, gauge line and extent the index names is
   checked against the files beside it. A shell that does not know the
   block plays the field alone.

   A case may also name a daily picture: `imagery` is one of the NASA
   GIBS layers the shell draws (`web/src/products/gibs/gibs.ts`, the `?gibs=` spellings),
   which the viewer offers beside the case's fields in true and false
   colour and opens on, in place of the field, on the playhead's UTC day,
   unless the link names a field (`?type=`). Nothing is built for it; the
   tiles come from GIBS.

   ```json
   "imagery": {"layer": "noaa21-fc", "days": {"2026-10-13": "terra-721"}}
   ```

   GIBS serves a black picture for a day an orbiter has none, so the
   optional `days` maps a UTC date to another layer whose platform is drawn
   on that day instead, in whichever colour the viewer has up. A shell that
   does not know `days` draws the case's own platform every day.

   A case that ships no wind of its own may borrow another case's:
   `wind` names that case, which must be in the same catalog and ship
   `wind10m`. The viewer reads it on this case's clock (each frame takes the
   other case's latest wind not later than it) for the particles and for
   the wind arrow over the fire marks; a shell that does not know the block
   plays the case without.

   ```json
   "wind": {"case": "arxan-fire-2026"}
   ```

   A case may name the camera the viewer opens it on with an optional
   `view` block, carried onto the catalog row as written: `center` as
   `[lon, lat]` and `zoom` (0–22), optionally `pitch` (0–85), `bearing`
   (−180..180) and `terrain`, the vertical exaggeration (a positive number)
   or `false` for an explicitly flat view. Without one the viewer frames the
   `bbox` as before; a shell that does not know the block does the same.
   The block may also name the volume the case opens with drawn over
   its field — `volume`, one of the volume bundles (`cloud3d`) among the
   case's own `variables` — the same switch a link's `&volume=` throws, so
   a visitor sees the cloud without pressing the overlay tile. A link that
   names `volume=` itself (`off` included) takes precedence, and the tile still turns it
   off; a shell that does not know the field opens on the field alone.

   ```json
   "view": {"center": [138.73, 35.36], "zoom": 11.6, "pitch": 62, "bearing": -35, "terrain": 1.5, "volume": "cloud3d"}
   ```

   A case may carry markers: labelled points of context the viewer
   draws over the map — a `place` (a border crossing, a town) or an
   `event` (an ignition) — each opening a card with its note and its
   sources when clicked, and listed under the summary for a reader who
   does not use the map. An event with a `time` is drawn faint until the
   playhead reaches it.

   ```json
   "markers": [
     {
       "id": "ignition",
       "kind": "event",
       "lon": 119.395,
       "lat": 46.883,
       "time": "2026-10-08T03:46:00Z",
       "label": { "zh": "起火点", "en": "Ignition", "…": "…" },
       "note": { "zh": "…", "en": "…", "…": "…" },
       "sources": [{ "title": "NEMA bulletin, 12 Oct 2026", "url": "https://nema.gov.mn/post/180594" }]
     }
   ]
   ```

   `id` is a slug, unique within the case; `kind` is `place` or `event`;
   `lon`/`lat` must lie inside the case's `bbox`; `time` is optional and
   carries its zone; `label` and `note` carry every UI locale, as `title`
   and `summary` do; `sources` is optional, each a `title` and an `https`
   `url`. At most 24 markers. The notes are held to the same rule as the
   summary: what a cited source says, nothing more. A shell that does not
   know the field draws none.

   A case may carry captions: lines of text timed on its clock, shown
   over the map like subtitles while the playhead is inside each one's span,
   and drawn into the loop the export button saves.

   ```json
   "captions": [
     {
       "from": "2026-10-08T03:40:00Z",
       "to": "2026-10-08T10:00:00Z",
       "text": { "zh": "10 月 8 日北京时间 11:41–11:51 起火", "en": "8 Oct: the fire starts between 11:41 and 11:51 Beijing time", "…": "…" }
     }
   ]
   ```

   `from` and `to` carry their zone; a caption shows from `from` up to, not
   including, `to`. The spans run forward and never overlap, though one may
   start where the last ends. `text` carries every UI locale, one line of at
   most 160 characters each. At most 64 captions. The viewer stamps frames
   in the reader's own zone, so a clock time inside a caption names its
   zone. Captions are held to the same rule as the summary. A shell that
   does not know the field shows none.

   An event no single dataset spans — a haze season told by a reanalysis's
   wind over weeks, a smoke forecast for each episode and a satellite's
   peak days — is one case split into parts. Each part is built as a
   case of its own; one of them, the lead, names them all, itself among
   them, in the order the viewer offers them:

   ```json
   "parts": [
     { "case": "sumatra-haze-2026-era5", "label": { "zh": "整季风场", "en": "Season wind", "…": "…" } },
     { "case": "sumatra-haze-2026-0928", "label": { "zh": "9 月 28 日烟羽", "en": "Smoke from 28 Sep", "…": "…" } }
   ]
   ```

   The showcase lists the lead alone for the whole set, and every part
   opens with a row of the labels, the way to the others. Each `label`
   carries every UI locale, one line of at most 32 characters. At most 16
   parts, at least two. The catalog is refused unless every part is in it,
   no part carries parts of its own and no case is in two sets. A shell
   that does not know the field lists every part as a case of its own.

   A case may carry context: reference lines and areas drawn under its
   markers and its detections — a national border, a protected area, rivers,
   roads and tracks, the route the story follows. The block names a GeoJSON
   file in the case's directory and the credit for its geometry, which the
   credit line shows while the case is open:

   ```json
   "context": {"file": "context/context.geojson", "credit": "ROADS, RIVERS, BORDER AND RESERVE © OPENSTREETMAP CONTRIBUTORS (ODbL)"}
   ```

   Each feature is a line or a polygon whose `properties.kind` is all the
   shell styles it by: `border`, `protected-area`, `river`, `stream`,
   `road`, `track`, `route`, `trace` (a line read off imagery whose nature
   is not known), or `measure` (a distance between two points). A feature
   may carry a `label`, one line of at most 40 characters drawn midway along
   it — a measure's distance, `"49.4 km"`. Every position lies inside the
   case's `bbox`; the file is at most 4 MB. Build it from OpenStreetMap with

   ```sh
   uv sync --all-groups   # shapely, in the context group
   .venv/bin/python -m xuebuild.context showcase/cases-local/arxan-fire-2026.json \
       --detail-area 7304690 --protected 21785019 --extra routes.geojson
   ```

   which clips borders and rivers to the box, roads, tracks and streams to
   the OSM relation `--detail-area` names, takes each `--protected` relation
   as an area, and merges `--extra` GeoJSON files whose features already
   carry their `kind`. The catalog row gains the file's `byteLength` and
   `crc32` when the catalog is written. A shell that does not know the block
   draws none.

   A case may carry a thumbnail, the picture its card in the showcase list
   shows; without one the card paints the first frame, which is often from
   before the event. It is a WebP in the case's directory named for the CRC32
   of its bytes, so that a new picture is a new object: 16:9, 960 px wide,
   at most 200 KB, the viewer's own map at the event's hour with the labels
   off (it is one picture for every language).

   ```json
   "thumbnail": "thumbnail.0badf00d.webp"
   ```

   Prose is the definition's to change after the fact: a translation added
   or a summary corrected reaches the catalog with

   ```sh
   make showcase-refresh
   ```

   which rewrites each built case's `case.json` (title, summary, default
   variable, event time, tags, credit, radar, fire, river, imagery, wind, context, markers, captions, view, parts, thumbnail) from its definition and regenerates
   `showcase.json`, refetching nothing — the bundles are untouched, and a
   definition that now names a different run, box, range or variable set
   is refused and needs a rebuild.

2. Validate without downloading anything:

   ```sh
   make showcase-check
   ```

3. Build it. One case at a time — the fetch pulls every frame of an archived
   run, which is minutes of downloading and gigabytes on sflux:

   ```sh
   make showcase CASE=zhengzhou-2021
   ```

   This writes `web/public/data/showcase/<id>/` (bundles, posters, manifest,
   and a `case.json` sidecar) and rewrites `web/public/data/showcase.json`,
   the mutable catalog collected from every sidecar on disk, with its STAC
   face (each case's `item.json`, `showcase/items.json`,
   `showcase/collection.json`). Every bundle
   is a Zarr store, the way `build-bin` writes a run, and the viewer plays
   the case from the stores; `--xue` also writes each bundle's `.xue`.

   Scratch cases for local development go in `showcase/cases-local/`
   (gitignored) and build with `make showcase CASES_DIR=showcase/cases-local`,
   so experiments never reach the curated set.

4. Check it locally with `npm run dev` at `/showcase.html`, then publish:

   ```sh
   make upload-r2-showcase
   ```

   Cases upload immutable and `?v=<crc32>`-addressed; then, `no-cache`, each
   case's `item.json`, `showcase/items.json` (the list the viewer reads, so
   the one that makes a new case visible), `showcase.json` and the showcase
   Collection. The build writes those together, and the upload refuses a tree
   that lacks one or whose `items.json` and `showcase.json` disagree.

   The case's own pages (`/showcase/<id>`, one per language) and the sitemap
   are written at shell build time from that catalog. Until the next Pages
   deploy the list shows the new case's card and the card's link answers 404,
   so the upload is followed by a deploy: run the `deploy pages` workflow by
   hand unless a push is about to start one.

## Choosing a run

The public archives do not go back forever:

| Source | Reaches back to | Notes |
|---|---|---|
| `gfs`, `sflux` | about 2021-01 | NOAA moved the files under `atmos/` on 2021-03-23; `xue.fetch` picks the layout by run id |
| `ecmwf` | about 2024-02 | Only the 00z and 12z oper cycles reach far enough for a long case |
| `hrrr` | about 2014-08 | Every hour's cycle, hourly to f18 |
| `mrms` | 2020-10-14 | Every two minutes; a case is a window from any hour |
| `mrms3d` | 2020-10-14 | The 33 `MergedReflectivityQC` altitudes every ten minutes; a case is a window from any hour, like `mrms`. Build it with the native encoder (`XUE_ENCODER=native`, xuepy 0.30 or later): the reference path needs about 14 GB a frame |
| `jma` | — | No archive: the agency lists three hours and its tiles expire after days. A window can only be built from the decoded-frame cache the live feed keeps on the bucket (`make pull-r2-frames`), and cases are not wired up yet |
| `himawari` | 2022-12-13 | Every ten minutes from NOAA's `noaa-himawari9` bucket (the ISatSS tiles); a case is a window from any hour, like `mrms`. The window is warped onto the cells the case's `bbox` keeps, from only the tiles reaching into them: a few degrees' box is three tiles, about 1 MB a channel a scan, where the disk is 26 MB. The scans are fetched one after another, so a window of days is hours of downloading; a long one is still a job for a runner (`showcase.yml`). Himawari-8's bucket (2019–2022) needs a platform row not written yet |
| `cma` | 2026-09-06 | Every six minutes from a private daily Zarr archive (`XUE_CMA_ARCHIVE`, read with the `R2_*` credentials, `uv sync --group cma`); a case is a window from any hour, like `mrms`. A case may instead name a local NetCDF series (`dataset`), which is how the cases before the archive were cut |
| `era5` | 1940-01 | The ERA5 reanalysis, about five days behind real time on the Climate Data Store (`uv sync --group era5`, a CDS key in `~/.cdsapirc`); `xue era5-series --start <first hour> --hours <h> --bbox <case box> --out <dir>` requests and converts a window, and a case names that directory (`dataset`), hourly from f000 to at most f1440 (sixty days) — the observed situation, where a forecast run would drift from it |
| `cams` | 2015-01 | The CAMS global aerosol analyses, a day behind real time on the Atmosphere Data Store (`uv sync --group era5`, the same key as the CDS, the store's terms accepted once on its site); `xue cams-series --start <first hour> --hours <h> --bbox <case box> --out <dir>` requests and converts a window, and a case names that directory (`dataset`), three-hourly from f000 to at most f1440 — where the smoke or dust was, with `aod`, `aodorg` and `pm25` |
| `woof` | — | No feed and no archive: a run is ordered on Recast's WOOF service and converted locally with `xue wrf-series` (`uv sync --group wrf`); a case names the directory it wrote (`dataset`), hourly from f001 to at most f072 |

Pick a cycle a day or two before the event peaks, so the case is a *forecast*
of the event rather than an analysis of it, and give it enough `hours` to run
past the peak.

Two constraints worth knowing:

- On sflux there is no `PRATE` record at f000, so a prate-only sflux case has
  no variable present in every file to key its frames by. Add another variable
  (`wind10m` is the natural companion) — the case validator says so outright.
- Cases skip the half-resolution ladder and the H.264 companion. At a few
  megabytes there is nothing left for either to save.

## Copy

The `summary` is read by people who were not there. Keep it factual: what
happened, where, when, and which run this is. Do not editorialize, and do not
state figures you have not checked.
