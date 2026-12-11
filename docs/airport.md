# The airport product

What an airport's day usually reads is a product of its own, the [airport climate](airport-climate.md).

In the viewer: one page per airport under [`/airports/`](https://xue.ringsaturn.me/airports/) (e.g. [`/airports/rjtt`](https://xue.ringsaturn.me/airports/rjtt)), the stations over the map with `?stations=apt` ([`/gfs?stations=apt`](https://xue.ringsaturn.me/gfs?stations=apt)), and the nearest airport's reports under a pinned point and in [`/compare`](https://xue.ringsaturn.me/compare).

An airport's weather is a line of text: a METAR every half hour, a TAF
every six. Five thousand of them are a few megabytes of JSON, not a
raster, so the airports are a third product published beside the runs and
beside the tropical cyclones (`docs/tc.md`) — aggregated every ten minutes
by `xue airport-build` (`xuebuild/airport/`) from the NOAA Aviation Weather
Center's decoded cache files, and taken live by the same pointer →
immutable directory contract the runs use. This document is the normative
description of that product, schema v1: the contract a reader can hold the publisher to.

## 1. Delivery

The product is delivered by the
[point product contract](README.md#point-product-delivery). Its pointer is
`latest-airport.json`:

```json
{"schemaVersion": 1, "product": "airport", "issued": "2026-09-16T14:40:00Z",
 "path": "airport/2026/09/16/airport.202609161440/index.json", "byteLength": 594322, "crc32": "9d70a57b"}
```

- An issue is a round, filed in the day tree:
  `airport/<YYYY>/<MM>/<DD>/airport.<YYYYMMDDHHMM>/`, the UTC minute the
  product was aggregated at, always a multiple of ten.
- The directory holds `index.json` (§4) and `history.jsonl` (§5), beside
  `item.json`.
- Directories are pruned after three hours; nothing reads an older round,
  because each round carries the whole history.

`history.jsonl` is the product's one file read by range, which is why the
history is one file: one station per line, sorted by ICAO id, and the
station's row in the index ends in the `offset` and `length` of its line.

The pointer is withheld only when *both* the METARs and the TAFs failed.

## 2. Units and conventions

SI throughout, converted at the parser:

| quantity | unit | note |
|---|---|---|
| temperature, dew point (`t`, `td`) | °C, to a tenth | as the service decodes them |
| wind speed and gust (`ws`, `gust`) | m/s, to a tenth | knots × 0.514444 |
| wind direction (`wd`) | degrees true, 0–360 | integer; `null` when the direction is variable |
| visibility (`vis`) | metres, to a hundred | statute miles × 1609.344 |
| pressure (`qnh`, `slp`) | hPa, to a tenth | `qnh` is the altimeter setting, inHg × 33.8639; `slp` the reported sea-level pressure |
| cloud base (`cloud`) | metres above ground, to ten | feet × 0.3048 |
| elevation (`elev`) | metres | from the station table where there is one |
| time | ISO 8601, UTC, `Z` suffix | |

`vis` has one convention: the service codes "ten kilometres or more" as
`6+`, `10+` or `P6SM` rather than a distance, and all of those are written
as exactly `10000`. A `vis` of 10000 therefore means *at least* ten
kilometres, not ten kilometres. Every other value is the reported distance
converted, which is why a report of 7 statute miles reads 11300 — a
measured 11.3 km, not the coded ceiling.

`wd` has one too. A variable direction (`VRB04KT`, and a TAF group's
`VRB`) is `null` with the speed kept: the direction is not known, and
writing the zero the CSV decodes it to would publish a north wind. `wd: 0`
therefore means due north, and `wd: 0` with `ws: 0` is calm.

`qnh` comes from the altimeter setting in inches of mercury, which is
itself a conversion of the `Qnnnn` hectopascals most of the world reports;
it can differ from the hectopascals in `raw` by a tenth. `raw` is the
report verbatim and is the authority.

`cloud` is `[[cover, base], …]` in the order reported, at most four layers,
with `cover` the three-letter code as it arrives (`FEW`, `SCT`, `BKN`,
`OVC`, `OVX`, and in a TAF also `NSC`, `SKC`, `CAVOK`). A layer that
reports no base — the sky-clear and no-significant-cloud codes, and an
obscured sky whose vertical visibility is in `raw` — has `base: null`.

Numbers are JSON numbers; a value not reported is `null`. A value outside
the range the contract admits is *also* `null`: the service codes some
unknowns as numbers (`-99.99` for a position it does not have), and one bad
cell must not cost a round. A report with no usable position at all is not
published, since the product could not place it.

The files are written compactly with ASCII escaping — a history line is one
such object and carries no whitespace of its own — and a file's identity is
its bytes: the CRC32 in the index, and the pointer's, is of the file
exactly as served. Given the same inputs, a round is byte-identical;
nothing in it is a function of when the build ran except the index's
`generated`.

## 3. Identity

A station is its ICAO id, uppercase (`RJTT`, `KABQ`, `ZBAA`). Nothing is
inferred: a station the station table does not know still enters the
product under the id its report carries, with a null name and the report's
own position. The id is the key everywhere — the index's rows and the
history's lines are both sorted by it, and each history line repeats it as
`icao` so a slice read by range identifies itself.

The three ids above, at the positions the published product gave them in
the round of 2026-12-09 07:40Z (`stations[]` of `index.json`, names from
`history.jsonl`):

```map {caption="RJTT, KABQ and ZBAA in the airport product" height="320px"}
- {name: "RJTT", lat: 35.553, lng: 139.781, text: "Tokyo/Haneda Intl, 5 m", link: "https://xue.ringsaturn.me/airports/rjtt"}
- {name: "KABQ", lat: 35.04189, lng: -106.61544, text: "Albuquerque Intl, 1620 m", link: "https://xue.ringsaturn.me/gfs?stations=apt#map=10/35.04189/-106.61544"}
- {name: "ZBAA", lat: 40.082, lng: 116.603, text: "Beijing Intl, 31 m", link: "https://xue.ringsaturn.me/airports/zbaa"}
```

## 4. `index.json`

The shape — every field, its type and range — is
[`schemas/airport-index.schema.json`](schemas/airport-index.schema.json);
the pointer's is [`schemas/pointer.schema.json`](schemas/pointer.schema.json).
This section says what the fields mean and the rules across them.

```json
{
  "schemaVersion": 1,
  "issued": "2026-09-16T14:40:00Z",
  "generated": "2026-09-16T14:46:20Z",
  "history": {"path": "history.jsonl", "byteLength": 114742, "crc32": "c34fab6d"},
  "columns": ["icao", "lat", "lon", "elev", "obsTime", "t", "td", "wd",
              "ws", "gust", "vis", "qnh", "category", "tafPresent", "offset", "length"],
  "stations": [
    ["RJTT", 35.553, 139.781, 5.0, "2026-09-16T14:30:00Z", 21.0, 20.0, 20, 6.7, null, 7000, 1016.9, "MVFR", 1, 76142, 1633]
  ],
  "sources": [ … ]
}
```

- `issued` is the round, `generated` when the build ran.
- `history` names the file beside the index, its length and the CRC32 of
  the whole file — the `?v=` a reader requests it under.
- `columns` names the rows' columns, and a reader finds a column by its
  name there. In v1 it is always the order below, so a reader that
  indexes by position reads it too. It is optional: rounds published
  before it (every airport round up to 2026-11-04) do not carry it, and a
  reader takes such an index's rows in the order below.
- `stations[]` is one compact row per station, sorted by ICAO id and
  unique, in this order:

  | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
  |---|---|---|---|---|---|---|---|
  | `icao` | `lat` | `lon` | `elev` | `obsTime` | `t` | `td` | `wd` |

  | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 |
  |---|---|---|---|---|---|---|---|
  | `ws` | `gust` | `vis` | `qnh` | `category` | `tafPresent` | `offset` | `length` |

  The values from index 4 to 12 are the station's newest observation;
  the whole of it, and its 23 hours of predecessors, are in the history
  file. `category` is the service's flight category (`VFR`, `MVFR`, `IFR`,
  `LIFR`) or `null`; `tafPresent` is 1 when the station has a current TAF,
  else 0. `offset` and `length` are the byte span of the station's line in
  `history.jsonl`, the JSON object alone: the spans are in row order, they
  do not overlap, and each lies inside `history.byteLength`.
- `sources[]` is §6.

The index is what a map layer reads: about 600 KB for five thousand
stations, every position and current condition, and no history.

## 5. `history.jsonl`

Each line's shape is [`schemas/airport-line.schema.json`](schemas/airport-line.schema.json).
One line per station, sorted by ICAO id, each the compact JSON object
below followed by `\n`:

```
{"icao": "RJTT", "name": "Tokyo/Haneda Intl" | null,
 "lat": 35.553, "lon": 139.781, "elev": 5.0,
 "iata": "HND" | null, "wmo": "47671" | null,
 "metars": [ Metar, … ],          — the last 24 hours, newest first
 "taf":    Taf | null}            — the current forecast

Metar  = { time, raw, t, td, wd, ws, gust, vis, qnh, slp, wx, cloud, category, auto, type }
Taf    = { issued, from, to, raw, amended, periods: [ Period, … ] }
Period = { from, to, change, prob, wd, ws, gust, vis, wx, cloud }
```

Metar. `time` is the observation time, and the entries are strictly
decreasing in it: `metars[0]` is the newest. `raw` is the report as
transmitted. `wx` is the present-weather string verbatim (`-SHRA BR`) or
`null`; `auto` says the report came from an automatic station; `type` is
`METAR` or `SPECI` (an off-schedule special). A station in the product has
at least one observation in the window; when its last one falls out of the
24 hours, the station leaves the index and the history until it reports
again.

Taf. `issued` is the bulletin's issue time, `from` and `to` its validity,
`amended` true for an amendment or a correction (`AMD` or `COR` in the
bulletin's remarks). `periods` are the decoded groups sorted by `from` and
then `to`. `change` is the group's change indicator — `FM`, `BECMG`,
`TEMPO`, `PROB` — and is `null` on the forecast's first, prevailing group;
a `PROB40 TEMPO` group is `change: "TEMPO"` with `prob: 40`. A period
carries only what its group states: a field the group does not restate is
`null` and the reader inherits it from the prevailing group, as the TAF
itself is read. The `BECMG` completion time is not carried in v1.

Each round merges that round's observations into the previous round's
history keyed by (station, observation time), the newer report replacing
the older, so a correction replaces what it corrects; the round also drops
what is older than 24 hours before the round. A station that did not
report keeps its history untouched.

Only stations that have observed are in the product: a TAF for a station
with no observation in the window is not published, since there would be
nothing to hang it on.

## 6. `sources[]`

One entry per source, in build order:

```json
{"id": "awc-metars", "ok": true, "fetched": "2026-09-16T14:45:32Z",
 "url": "https://aviationweather.gov/data/cache/metars.cache.csv.gz", "reports": 5189}
{"id": "awc-tafs", "ok": false, "fetched": "2026-09-16T14:45:32Z", "error": "request failed for …: HTTP Error 503"}
```

`ok: false` always carries `error`. `reports` is what the source
contributed: METARs read, TAFs read, stations in the table. `bytes` is
the size of the file the source served; `cached: true`, with the table's
`modified` (its `Last-Modified`, verbatim), marks a station table kept
from an earlier fetch.

Source ids in v1, all from the Aviation Weather Center's cache
(<https://aviationweather.gov/data/cache/>), a work of the United States
government and in the public domain:

- `awc-metars` — `metars.cache.csv.gz`, the world's decoded METARs of the
  last ninety minutes, rewritten every minute.
- `awc-tafs` — `tafs.cache.xml.gz`, every current TAF, rewritten every ten
  minutes.
- `awc-stations` — `stations.cache.json`, the station table (name, IATA and
  WMO identifiers, position, elevation), rewritten daily and fetched at
  most once a day with `If-Modified-Since`. When the request fails over a
  copy already on disk the source stays `ok` with the error noted: a
  day-old table names the same airports.

The service asks for at most a hundred requests a minute and a custom
`User-Agent` on every request; the publisher sends
`xue/<version> (+https://github.com/ringsaturn/xue)` and makes three
requests per round. The observations themselves are the world's
meteorological services', exchanged under WMO arrangements and
redistributed by NOAA/NWS; attribution names both.

## 7. Validation

The JSON Schemas of §4 and §5 are normative for shape: a file that does
not match them is not an airport file. `tests/test_schemas.py` holds
the committed golden (`tests/fixtures/airport/expected/`, two consecutive
rounds built from the fetched fixture
`tests/fixtures/airport/airport.202609161430/` and `…1440/`, the raw
rounds, which stay flat under the raw root, by
`tests/prepare_airport_golden.py`) to them, and the shell's validators are
generated from them (`web/src/schema/generated/`).
`xuebuild/airport/schema.py` validates every file as it is written, and
`tests/test_airport.py` holds the build to the golden and checks every
index row's span against the history file it addresses. What a schema
cannot say is each reader's own check: the history file's name,
`columns` the v1 order, every row sixteen values, the rows sorted by id
and unique, the spans in row order inside `history.jsonl`, the METARs
newest first, and a TAF and its periods not ending before they start.
Admission is structural: a station id, a sky cover or a weather string a
reader has never seen is not an error. A reader rejects a `schemaVersion`
above the one it implements.

## 8. Share cards

Each airport page's `og:image` is a card drawn from the pages' checked-in
list (`web/tooling/airports.json`), not from the product: `xue
airport-images` (`xuebuild/airport/images.py`, run when the list or the
drawing changes) writes them beside the product,
never inside `airport/`:

```
airport-images/index.json                  the one mutable name
airport-images/<ICAO>/card-<crc32>.png     an airport's card
```

- A card is a 1200 × 630 PNG on the storm pictures' dark map (docs/tc.md
  §10): Natural Earth 1:50m land around the airport, its mark and ICAO id,
  the other listed airports in the frame as dots, the airport's English
  name, its codes and city.
- A file's name carries the CRC32 of its bytes, so it is immutable
  (`max-age=31536000, immutable`) and a redrawn card is a new name.
  `index.json` is fetched with caching disabled and uploaded last.
- `index.json`: `product` (`"airport-images"`), `style`, `width`, `height`
  and `airports` by ICAO id, each entry `source` and `card` as `{path,
  byteLength}` with `path` relative to the index. `source` is
  `<style>:<crc32>` of what the card shows (the airport's codes, name, city
  and position, and the positions of the listed airports in its frame): a
  run draws again only the cards that changed, or all of them when `style`
  moves. An airport dropped from the list drops from the index.
- A file the index no longer names is deleted once it is 30 days old
  (`prune-r2-airport-images`). A page whose airport the index lacks, or a
  build that cannot read the index, keeps the site's card.

---

Part of the Xue specification, licensed under [CC BY 4.0](../LICENSE-CC-BY).
