# The nexrad product

In the viewer: the WSR-88D sites over the MRMS mosaic ([`/mrms?type=radar&radar=on`](https://xue.ringsaturn.me/mrms?type=radar&radar=on)), one site's sweep with `?radar=<site>`, and the Rolling Fork case [`/showcase/rolling-fork-2023`](https://xue.ringsaturn.me/showcase/rolling-fork-2023).

A single weather radar sees what no mosaic shows: the wind along its own
beams, and the reflectivity close to the antenna at a quarter of a
kilometre. The US WSR-88D network publishes both for every site as Level 3
products, and `nexrad` carries two of them for every site — the lowest
sweep's reflectivity (`n0b`) and radial velocity (`n0g`) — as a rolling
three-hour window of [polar stores](zarr-profile.md#polar-store), one
immutable store per product per five-minute round. Reflectivity mosaics
stay the `mrms` source's; velocity cannot be mosaicked at all, since each
radar measures it along its own beams. This document is the normative
description of the product, schema v1.

The shell's live view does not read those stores: it reads the source's
own Level 3 objects straight out of the source bucket (§7), so nothing is
built for a site nobody opens. The stores are what `xue nexrad-build`
writes and what a showcase case keeps.

## 1. Delivery

The product is delivered by the
[point product contract](README.md#point-product-delivery), with polar
stores where the other products have JSON files.

- `latest-nexrad.json` is the pointer. It names the newest round's window
  manifest:

  ```json
  {"schemaVersion": 1, "product": "nexrad", "issued": "2026-10-05T08:05:00Z",
   "path": "nexrad.202610050805/index.json", "byteLength": 61234, "crc32": "1c0ffee5"}
  ```

  `path` is always `nexrad.<round>/index.json`: the rounds have no day
  tree.
- `nexrad.<YYYYMMDDHHMM>/` is one immutable directory per round: the UTC
  minute the round was built for, a multiple of five. It holds one polar
  store per product, `n0b.zarr/` and `n0g.zarr/`, the round's
  `index.json` (§4) and its STAC `item.json`. Nothing in it changes once
  the pointer has named it. Rounds are flat under the data root.
- A round's stores hold the sweeps that became available since the
  previous round (§3), not the whole window: a round is written once and
  never rebuilt, and the window is the list of rounds its manifest names.
  Rounds older than the window are pruned after the pointer has moved past
  them.

A showcase case is a closed window, rebuilt never: it is written as
one [window store](zarr-profile.md#polar-store) per product for the whole
case instead of one round store per round, beside one window manifest:
`showcase/<id>/radar/n0b.zarr/`, `n0g.zarr/` and `index.json`. The rounds
are the same rounds (§3), replayed over the case's interval with a window
as long as the case; only where their sweeps are stored differs (§4). A
case has no pointer and no per-round directories or STAC items: the
showcase catalog names its `index.json`.

## 2. Products, codes and geometry

| product | source | quantity | unit | beams × gates | `quantization` | reserved codes |
|---|---|---|---|---|---|---|
| `n0b` | Level 3 N0B (153) | base reflectivity, lowest sweep | dBZ | 720 × 1840 | linear, `scale` 0.5, `offset` −33.0, codes 2–255 (−32.0 … 94.5 dBZ) | 0 below threshold, 1 range folded |
| `n0g` | Level 3 N0G (154) | base radial velocity, lowest sweep | m/s | 720 × 1200 | linear, `scale` 0.5, `offset` −64.5, codes 2–255 (−63.5 … 63.0 m/s) | 0 below threshold, 1 range folded |

- The codes are the source's own: the product's data levels are copied
  byte for byte, so the codebook above is the source's (`value = −32.0 +
  0.5 × (code − 2)` for N0B, `−63.5 + 0.5 × (code − 2)` for N0G, written
  as `code × scale + offset`). A file whose threshold header describes any
  other codebook is refused rather than requantized.
- Velocity sign: positive is motion away from the radar
  (`signConvention: "positive_away"`). The source's velocity is already
  dealiased; range-folded gates keep code 1.
- Geometry: beams every 0.5° from 0° (true north, clockwise), each source
  radial binned by its centre azimuth; gates every 0.25 km of slant range
  from the antenna, the first gate starting at 0. N0B therefore reaches
  460 km and N0G 300 km.
- `scan_time` is the sweep's own start time from the product header. For a
  supplemental low-level sweep (SAILS / MESO-SAILS) it is that sweep's
  start, not the volume's, so every sweep of a site has a distinct time;
  it equals the time in the source object's key.
- `elevation` is the sweep's elevation angle from the product header
  (nominally 0.5°).

## 3. Rounds

A round `R` (UTC, minute divisible by five) takes, per site and product,
every source sweep with `scan_time ≤ R` that no earlier round of the
window carries — the window manifest records each site's newest sweep, and
the next round starts after it. A sweep that arrives late therefore lands
in the next round rather than being lost, and no sweep is in two rounds.
`n0b` and `n0g` are assembled independently; a site may have a sweep in
one product's store and not yet in the other's.

A round's store lists only the sites with at least one sweep in it, in the
order of the window's site table (§4). A round in which no site has a new
sweep for a product writes no store for it.

## 4. `index.json`, the window manifest

A round's `index.json` is the window manifest: a read accelerator over the
round stores, which are complete without it. It takes the place a point
product's index takes, so the pointer is the point products' exactly.

```json
{
  "schemaVersion": 1,
  "issued": "2026-10-05T08:05:00Z",
  "generated": "2026-10-05T08:06:41Z",
  "windowSeconds": 10800,
  "sites": [["TLX", "KTLX", 35.33306, -97.27750, 384.0], …],
  "rounds": [
    {"round": "2026-10-05T05:10:00Z", "path": "../nexrad.202610050510/",
     "n0b": {"group": {"byteLength": 2104, "crc32": "…"},
             "shard": {"byteLength": 52114096, "crc32": "…"},
             "chunks": [[0, 0, 604642, 2], [3, 604642, 598210, 1], …],
             "scans": [[0, [1791133536, 1791133692]], [3, [1791133701]], …]},
     "n0g": { … }},
    …
  ],
  "sources": [ … ]
}
```

- `sites` is the window's site table: `[id, icao, latitude, longitude,
  height]`, the source's three-letter id, the four-letter ICAO, the
  antenna's WGS84 position and its height above mean sea level in metres.
  Every index below is a position in it.
- `rounds` is oldest first, every round inside `windowSeconds` before
  `issued`. `path` is the directory holding the round's stores, relative
  to this manifest: `../nexrad.<round>/` for a round store, `./` for a
  window store beside the manifest (a case, §1).
- Per product: `group` measures the store's root `zarr.json` (its `?v=`),
  `shard` the data array's one shard object (`<product>/c/0/0/0/0`), and
  `chunks` gives one `[site, offset, length, sweeps]` per site the store
  holds, in store order: the byte span of that site's inner chunk in the
  shard and how many of its `scan` slots are real sweeps. A reader fetches
  `[offset, offset + length)` of the shard directly, without the shard
  index, decompresses it to `depth × 720 × gates` bytes and keeps the
  first `sweeps` slots. `depth` is the store's inner chunk depth: in a
  round store the largest `sweeps` of the round's rows; in a window store
  the product block says it as `"depth": 3`, the same in every round,
  since the store's chunk is padded to its busiest site's busiest round.
  In a window store every round's `group` and `shard` measure the same
  two objects, and a round's `chunks` are spans in that one shard.
- `scans` gives, per site in the store, the sweeps' start times (Unix
  seconds UTC, ascending) — the store's `scan_time` row without its
  padding, so a player builds a site's timeline from the manifest alone.
  It is per product, since the two products of a round are assembled
  independently (§3).
- A product with no store in a round (no site had a new sweep) is absent
  from that round's entry.
- `sources` is the point products' `sources[]`
  ([delivery](README.md#point-product-delivery)): one entry per
  source with `ok`, `error` where not ok, and `reports` (sweeps read).

Reading one site's window: the pointer, the manifest, then one range per
round per product — 37 requests for three hours of one product at a
five-minute cadence, about 7 MB of `n0b` for a typical site.

## 5. Sources

`unidata-nexrad-level3` (AWS Open Data, us-east-1, maintained by Unidata),
keys `<SITE>_<PRODUCT>_<YYYY>_<MM>_<DD>_<HH>_<MM>_<SS>`: the source id
`unidata-n0b` / `unidata-n0g`. Only the WSR-88D sites are read: the
terminal Doppler radars share the bucket under airport codes and never
publish N0B or N0G. Sites and positions come from the NCEI station list
(`nexrad-stations.txt`, station type NEXRAD); the product header's own
position is used where the list has none.

Terms: NOAA data disseminated through the NOAA Open Data Dissemination
program, open to the public with attribution requested and no endorsement
implied (<https://registry.opendata.aws/noaa-nexrad/>). Attribution:
"NOAA / NWS NEXRAD Level III via Unidata".

## 6. Validation

The builder validates every store against the [polar store](zarr-profile.md#polar-store)
rules and every manifest against §4 as it writes them; a reader validates
the same shapes on read, refuses a `schemaVersion` or `xue_polar` version
above the one it implements, and treats an unknown site id or source id as
data, not an error.

## 7. The live view

The shell's live single-site view reads the source (§5) directly; no
pointer, round or store is published for it.

The map shows nine of the sites at the positions
`web/src/products/radar/sites.json` gives them, the three of the Rolling
Fork case (`showcase/nexrad-cases/rolling-fork-2023.json`) among them.

```map {caption="Nine WSR-88D sites from web/src/products/radar/sites.json" height="320px"}
- {name: "ATX", lat: 48.194611, lng: -122.49569, text: "KATX, 195.7 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=ATX#map=7/48.194611/-122.49569"}
- {name: "MUX", lat: 37.155222, lng: -121.89844, text: "KMUX, 1082.0 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=MUX#map=7/37.155222/-121.89844"}
- {name: "FTG", lat: 39.786639, lng: -104.5458, text: "KFTG, 1710.2 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=FTG#map=7/39.786639/-104.5458"}
- {name: "TLX", lat: 35.333361, lng: -97.277761, text: "KTLX, 389.5 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=TLX#map=7/35.333361/-97.277761"}
- {name: "DGX", lat: 32.279944, lng: -89.984444, text: "KDGX, 185.6 m, Rolling Fork case", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=DGX#map=7/32.279944/-89.984444"}
- {name: "GWX", lat: 33.896917, lng: -88.329194, text: "KGWX, 179.8 m, Rolling Fork case", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=GWX#map=7/33.896917/-88.329194"}
- {name: "NQA", lat: 35.344722, lng: -89.873333, text: "KNQA, 132.6 m, Rolling Fork case", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=NQA#map=7/35.344722/-89.873333"}
- {name: "OKX", lat: 40.865528, lng: -72.863917, text: "KOKX, 60.7 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=OKX#map=7/40.865528/-72.863917"}
- {name: "AMX", lat: 25.611083, lng: -80.412667, text: "KAMX, 33.8 m", link: "https://xue.ringsaturn.me/mrms?type=radar&radar=AMX#map=7/25.611083/-80.412667"}
```

- **Sites.** The marks are a static table in the shell,
  `web/src/products/radar/sites.json`: the window manifest's site rows (§4) for
  every station in NCEI's table that published N0B on the day before
  `xue nexrad-sites` wrote it. Rerun it when the network changes. They
  are offered only while the field on screen is the reflectivity `cref`;
  a case's radar stays on whatever field is up.
- **Timeline.** An open site lists `<SITE>_<PRODUCT>_<YYYY_MM_DD_HH>` for
  every UTC hour of the newest three hours — the current hour first, the
  rest together — then once a minute from its newest key on
  (`start-after`); its newest sweep is read before any other, then the
  rest outward from the playhead; a hidden page skips the minute and
  catches up when shown. A sweep's time is its key's (§2); a sweep older
  than three hours leaves the timeline. Only the product shown is listed.
- **Sweeps.** Each sweep is one object read whole and decoded by the
  WASM `decodeLevel3`, a port of the builder's reader (`level3.py`) held
  to it by a pinned digest of the fixture's sweeps
  (`tests/fixtures/nexrad/expected/level3.json`). It yields the same codes
  on the same beam grid a polar store holds, so §2 applies unchanged.
- **Cross-origin.** The bucket answers objects, listings and `Range`
  preflights with `Access-Control-Allow-Origin: *`. Should it stop, the
  bucket URL in `web/src/products/radar/live.ts` is the one place a pass-through
  proxy would go.

---

Part of the Xue specification, licensed under [CC BY 4.0](../LICENSE-CC-BY).
