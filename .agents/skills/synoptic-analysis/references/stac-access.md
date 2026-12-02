# Reading the catalog and the stores by hand

Everything is a plain file under `https://dataset.ringsaturn.me/xue/`,
readable by any program (CORS headers go only to the project's own sites,
so a browser page elsewhere cannot fetch it). No API, no key, no listing: you
must know a path or follow links.

## Documents

```
catalog.json                       root; `child` links to every Collection
<source>/collection.json           one per source; `xue:live` names the run, `item` -> item.json
<source>/item.json                 the live run's Item (stable path; hrefs are ../<source>.<run>/…)
<source>.<run>/item.json           the run's own Item, beside manifest.json (gone when superseded)
<source>.<run>/<HHMM>/               one round of a rolling window (radars, satellites, aurora): manifest and
                                   stores, no Item of its own; the live Item is the newest round's, relocated
<product>/item.json                a point product's live Item (sounding, airport, synop, aq, fire, alerts,
                                   tc); assets `index` + the data file(s)
showcase/collection.json           historical cases; showcase/<case>/item.json
latest.json, latest-<source>.json  the raw live pointer the viewer polls (run, runTime, manifestPath, manifestCrc32)
```

Fetch `catalog.json`, `collection.json`, `item.json` and the pointers with
caching disabled (they change under the same URL). Everything under a run
directory is immutable and versioned by `?v=<crc32>`.

Item fields to read: `id`, `bbox`, `properties.datetime` /
`start_datetime` / `end_datetime`, `forecast:reference_datetime` (the
cycle), `forecast:horizon`, `xue:observation`, `xue:frameCount`,
`cube:dimensions` (x/y step and extent), `cube:variables` (every array with
label and unit; a vector component carries `xue:bundle`), and `assets`
(`xue:kind` = `store` | `poster` | `video` | `manifest`, `xue:tier` = `full`
| `half` | `quarter` | `eighth`, `file:size`). Use the `full` tier for
numbers; a `half`/`quarter` tier is the same codes subsampled and is enough
for a whole-hemisphere overview at a quarter of the bytes.

## Stores

A run's bundles of one tier share one Zarr v3 group, `bundles.zarr/`
(`bundles.half.zarr/`, …), with inline consolidated metadata, so
`xarray.open_zarr(url, zarr_format=3, consolidated=True)` opens it over HTTP with no
listing; every bundle's asset has that href and names itself in
`xue:bundle`, and the arrays are named by variable (`tmp2m`, `ugrd10m`).
Runs published earlier have one group per bundle, `<bundle>.zarr/`.
Requirements: `xarray zarr>=3 fsspec aiohttp`. Facts:

- dims `(time, latitude, longitude)`; latitude runs **north to south**, so a
  latitude slice is `slice(north, south)`. A bundle off the run's axis or
  grid has dims of its own in a shared store (`time_prate` for a rate with
  no analysis frame, `latitude_pgb` / `longitude_pgb` on the CFSv2
  pressure levels); `xue_stac.open_store` renames them. A bundle on a map
  projection (`hrrr`, `rrfs`, `woofnam`) has dims `(time, y, x)` in metres and a `crs` array
  holding the CF grid mapping, with no latitude or longitude axis: project a place
  with `crs` before selecting. `xue_stac.sel_point` and `sel_box` take degrees and
  do this; `sel_box` returns the nearest cells on regular latitude and longitude
  axes, NaN off the domain. `sflux` and the `cfs` surface fields carry true Gaussian
  latitudes in `latitude`.
- `time` is a datetime64 coordinate (seconds since the run). Forecast
  frames are the valid times; `.sel(time=T, method="nearest")` after
  parsing T to `numpy.datetime64` (a bare string fails on a nearest lookup).
- Linear codebooks come back dequantized (xarray applies
  `scale_factor`/`add_offset`, `_FillValue` → NaN). The **log1p codebook**
  (`prate`) has no CF spelling and comes back as raw codes: decode with
  `p = scale·(exp(lo + (q−1)/span·(hi−lo)) − 1)`, `lo = ln(1+trace/scale)`,
  `hi = ln(1+maximum/scale)`, `span = maximumCode−1`, code 0 = 0 mm/h.
  `xue_stac.open_store` does both.
- One shard per array; reading one cell's series costs one range request
  per 6-frame time chunk (27 for GFS). Reading one frame over a region
  costs one request per tile row. Reading the whole globe for every frame
  of a bundle is 40 MB; do not do it for more than a couple of bundles.
- The group's `attributes.xue_bundles[<bundle>]` (one-bundle stores:
  `attributes.xue`) is the bundle metadata: `grid`, `time`
  (`unitSeconds`, `frameOffsets`), `variables[]` with `parameter` (GRIB2
  discipline/category/number/surface) and `quantization`.
- Satellite disks that cross the antimeridian carry longitudes above 180
  (`80.72 … 200.68`); HRRR's grid is a rectangle whose off-domain corners
  repeat the edge.

## The column store

A run that ships one (the Item's asset `columns`, `xue:columns: true`;
`gfs` today) has `<model>.<run>/columns.zarr`: one cell's whole profile over
the whole axis is one chunk per quantity. `xue_columns.py` reads it; the
facts, for reading it by hand (`docs/zarr-profile.md`, "Column store", is
the spec):

- The group's `attributes.xue_columns` lists `arrays`: a **levelled** array
  (`tmp rh hgt ugrd vgrd`) is `uint8 [frame, level, lat, lon]` with `levels`
  in hPa, highest pressure first, and `members[i].variable.quantization` per
  level (offsets may differ by level, so there is no CF `scale_factor`); a
  **surface** array (`tmp2m dpt2m prmsl orog ugrd10m vgrd10m cape cin`) is
  `[frame, lat, lon]`. An array on an axis of its own has `time_<id>` and its
  own `time` block, as `orog` (one frame).
- Inner chunk = every frame × every level × an 8 × 8 block of cells; a shard
  is a band of 96 rows over the whole width (`c/0/0/<s>/0`, surface
  `c/0/<s>/0`). The shard index is at the **start**: `16 × blocks + 4` bytes
  of little-endian `(offset, nbytes)` pairs and a CRC-32C; block `(r, c)` of a
  band is entry `r × (shardWidth / 8) + c`.
- A block is one Zstandard frame; under `xue.delta{axis: 0}` decode with a
  running sum along frames modulo 256 (`np.cumsum(cube, axis=0,
  dtype=np.uint8)`), then the cell is `[..., row % 8, col % 8]` and a value is
  `offset + scale × code` of its level's member, `nodataCode` → NaN.
- Projected grids (`hrrr`, `rrfs`, `woofnam`) have no column store.

**Through xarray.** zarr-python looks a codec up by its name and refuses one
it does not know, so register `xue.delta` before opening; `open_zarr` then
works as on any store. The levelled arrays carry no `scale_factor` (their
levels' codebooks may differ) and come back as codes with nodata as NaN:
dequantize them by member. The surface arrays carry CF attributes and come
back in their units. A cell's `.load()` reads one block per array, as
`xue_columns.py` does; use `xue_columns.py` for the profile on the model's
ground, the indices and the sections, xarray for anything else.

```python
from dataclasses import dataclass

import numpy as np
import xarray as xr
from zarr.abc.codec import ArrayArrayCodec
from zarr.registry import register_codec


@dataclass(frozen=True)
class XueDelta(ArrayArrayCodec):
    """`xue.delta`: decode = running sum along `axis`, modulo 256 (read-only)."""

    is_fixed_size = True
    axis: int = 0

    @classmethod
    def from_dict(cls, data):
        return cls(**data.get("configuration", {}))

    def to_dict(self):
        return {"name": "xue.delta", "configuration": {"axis": self.axis}}

    def resolve_metadata(self, chunk_spec):
        return chunk_spec

    async def _decode_single(self, chunk, chunk_spec):
        a = np.cumsum(chunk.as_numpy_array(), axis=self.axis, dtype=np.uint8)
        return chunk_spec.prototype.nd_buffer.from_numpy_array(a)

    async def _encode_single(self, chunk, chunk_spec):
        raise NotImplementedError("read-only")

    def compute_encoded_size(self, n, chunk_spec):
        return n


register_codec("xue.delta", XueDelta)

ds = xr.open_zarr("https://dataset.ringsaturn.me/xue/gfs.2026112518/columns.zarr", zarr_format=3, consolidated=True)
cell = ds.sel(latitude=35.7, longitude=139.7, method="nearest").load()  # one block per array
for a in ds.attrs["xue_columns"]["arrays"]:
    if "levels" in a:  # per-level codebooks: dequantize by member
        q = [m["variable"]["quantization"] for m in a["members"]]
        off = xr.DataArray([x["offset"] for x in q], dims="level")
        scale = xr.DataArray([x["scale"] for x in q], dims="level")
        cell[a["id"]] = off + scale * cell[a["id"]]  # nodata is already NaN
```

(In the repository, `from xuebuild import zarrcodec; zarrcodec.register()`
registers the same codec.)

With pystac:

```python
import pystac, xarray as xr

cat = pystac.Catalog.from_file("https://dataset.ringsaturn.me/xue/catalog.json")
item = next(cat.get_child("ecmwf").get_items())
ds = xr.open_zarr(item.assets["hgt500"].get_absolute_href(), zarr_format=3, consolidated=True)["hgt500"]
```

## Point products by Range

```python
idx = requests.get(f"{root}sounding/item.json") …assets["index"]["href"]  # then the index JSON
line = requests.get(soundings_url, headers={"Range": f"bytes={offset}-{offset+length-1}"}).json()
```

`xue_stac.py sounding <wmo|wigos>`, `airport <ICAO>`, `storm <id>` and the
`nearest_*` helpers wrap this. A 206 answers the exact span; a 200 (a proxy
that ignored Range) must be sliced at the same offsets.
