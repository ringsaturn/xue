# The airport climate product

In the viewer: "Today so far" and "Temperature through the year" on an airport's page, e.g. [`/airports/rjtt`](https://xue.ringsaturn.me/airports/rjtt).

Ten whole years of routine METAR temperatures at the airports of
`web/tooling/airports.json`, reduced to what each hour of each calendar day
usually reads. `xue airport-climate-build` (`xuebuild/airport/climate.py`)
writes one edition a year from the archive the Iowa Environmental Mesonet
(IEM) keeps. This document is the normative description of the product,
schema v1.

## 1. Delivery

The product follows the
[point product contract](README.md#point-product-delivery). Its pointer is
`latest-airport-climate.json`:

```json
{"schemaVersion": 1, "product": "airport-climate", "issued": "2026-01-01T00:00:00Z",
 "path": "airport-climate/airport-climate.2016-2025/index.json", "byteLength": 47394, "crc32": "90cb251a"}
```

- An issue is an edition,
  `airport-climate/airport-climate.<first year>-<last year>/`. Another
  build of the same years, after a correction or with more airports, takes
  a revision from 2 up: `airport-climate.2016-2025.2/`.
- `issued` is the first instant after the years counted.
- The directory holds `index.json` (§3), `climate.zarr` (§4) and
  `item.json`.
- An edition is never written again and never pruned. A page names the
  edition it was built with and reads it without the pointer.

## 2. The statistics

Temperatures only, °C, from the archive's routine reports
(`report_type=3`).

- **Clock.** Hours and days are the airport's own, by its IANA zone `tz`.
  Where clocks change, the hours follow them.
- **An hour's reading** is the report nearest the whole hour, at most half
  an hour away, the earlier one on a tie. A reading outside −70 to 56 °C is
  dropped.
- **Days.** The day axis has 365 days. February 29 counts as February 28.
- **Window.** A day's statistics take in the seven days either side of it,
  across the end of the year, in every year: 15 days × 10 years is at most
  150 readings per hour.
- **Percentiles.** The 5th, 10th, 25th, 50th, 75th, 90th and 95th. Most
  airports report whole degrees, so a reading is taken as spread evenly
  over the degree it was rounded from, and the percentile is interpolated
  on that distribution. At an airport where more than 1 % of the readings
  are not whole degrees, the interval is a tenth.
- **Daily high and low** are the highest and lowest of a day's hourly
  readings, on days with at least 22 of them. They differ slightly from the
  extremes between the hours.
- **Rounding.** Every statistic is stored to a tenth, a half to the even
  one. It is first rounded to a millionth of a tenth, so that a half is
  one on every machine.
- **Minimums.** A percentile needs 50 readings, a day's mean high and low
  50 such days, a month's 100. Below that there is no value.

The reports are used as issued. They are not homogenised: an airport's
instruments and surroundings change over the years.

Of the 219 airports in the 2016–2025 edition, 191 have at least 95 % of the
readings a complete hourly record would hold, and 7 lack the mean high and
low of one month or more.

## 3. `index.json`

[Schema](schemas/airport-climate-index.schema.json).

| field | meaning |
|---|---|
| `schemaVersion` | 1 |
| `issued`, `generated` | the edition's instant (§1), when it was built |
| `period` | `{start, end}`, the years counted, both included |
| `store` | `{path, byteLength, crc32}` of the store: its directory beside the index, the bytes of its objects, the CRC32 of its root `zarr.json` |
| `stations` | one object per airport, sorted by `icao` |
| `sources` | `[{id, ok, url}]`, `iem-asos` alone |

A station:

| field | meaning |
|---|---|
| `icao`, `lat`, `lon`, `tz` | from the airport list |
| `coverage` | readings counted over those a complete record would hold, 0 to 1 |
| `high`, `low` | twelve means, January first: each month's mean daily high and low, °C to a tenth, both `null` where the month has none |

An airport with no percentile at any hour is left out of the edition.

## 4. `climate.zarr`

A [station store](zarr-profile.md#station-store). Its `xue_station` block
carries `product` `airport-climate`, the index's `period` and `windowDays`
15, beside the ICAO ids.

| array | type | dimensions | meaning |
|---|---|---|---|
| `temperature` | `int16` | `[station, quantile, hour, day]` | the percentiles, °C × 10 |
| `count` | `uint8` | `[station, hour, day]` | readings counted |
| `daily_mean` | `int16` | `[station, bound, day]` | the mean daily high (`bound` 0) and low (1), °C × 10 |

The `int16` arrays carry `scale_factor` 0.1 and the fill value −32768.
Coordinates: `latitude` and `longitude` per station, `quantile` (0.05 to
0.95), `hour` (0 to 23) and `day` (1 to 365).

The 2016–2025 edition is 8,774,288 bytes in 17 objects. One airport is
eight requests: the group, the quantiles, and for each of the three arrays
the shard index (3,508 bytes) and the airport's chunk (about 40 KB of
temperatures, 1 KB or less for the others).

## 5. Source and terms

The reports are the meteorological services', exchanged under WMO and ICAO
arrangements and archived by the [IEM](https://mesonet.agron.iastate.edu/request/download.phtml),
Iowa State University, which
[places its materials in the public domain](https://mesonet.agron.iastate.edu/disclaimer.php)
for any lawful use and appreciates attribution. The airport pages credit it
beside the year chart.

## 6. Building an edition

```sh
xue airport-climate-build --years 2016-2025   # fetch what is missing, then build
make upload-r2-airport-climate EDITION=2016-2025
```

The fetch is one request per airport, kept under
`data/raw/airport-climate/<years>/`; `--offline` builds from what is there.
The airport pages take the live edition's index at build time, so a new
edition reaches them with the next deploy of the site.
