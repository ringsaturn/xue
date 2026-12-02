# xuepy

Xue (雪) weather bundles for Python: an experimental native encoder and the
reader for legacy `.xue` files — the [Xue](https://github.com/ringsaturn/xue)
Rust crate through PyO3.

The service publishes every run as Zarr v3 stores, specified in
[`docs/zarr-profile.md`](https://github.com/ringsaturn/xue/blob/main/docs/zarr-profile.md),
with the metadata and codebooks of
[`docs/bundle.md`](https://github.com/ringsaturn/xue/blob/main/docs/bundle.md).
Reading a store needs no part of this package: `xarray.open_zarr` returns
physical values through the stores' CF attributes for every variable with a
linear codebook; a `log1p` variable such as `prate` comes back as codes,
converted by its `xue.variable.quantization`. This wheel writes those
stores, and reads the single-file `.xue` container
([`docs/format.md`](https://github.com/ringsaturn/xue/blob/main/docs/format.md))
that runs published before the stores carry.

## Installing

```sh
pip install xuepy
```

Linux wheels are `manylinux_2_39` (Ubuntu 24.04+, Debian 13+) and macOS is
arm64 only. There is no sdist: building from source needs GDAL, libclang and
cmake, and an unsupported platform is better served by a clear "no matching
distribution" than by a confusing build failure.

## Encoding

Experimental, and held to the Python reference pipeline by byte-for-byte
identical output on every source it supports — GFS, ECMWF, GFS surface flux,
and the CMA radar mosaic.

```python
report = xue.convert_bin(["data/raw/gfs.2026082006"], "out/", model="gfs")
```

A build writes the run's Zarr v3 stores by default; `container=True` writes
each bundle's `.xue` beside them, and `zarr=False, container=True` the
`.xue` alone.

The stages are also exposed on their own — `quantize`, `encode_residual`,
`decimate`, `encode_poster`, `write_store` — taking and returning NumPy
arrays.

`write_columns` cuts a run's column store (`columns.zarr`: one cell's whole
profile over the run in a few chunks) from the map stores the run already
holds. It takes the run directory, a plan naming the arrays and where their
codes are, and a path that does not exist yet:

```python
plan = {
    "columnsPlan": 1,
    "arrays": [
        {
            "id": "tmp",
            "predictor": "previous",
            "levels": [850, 500],
            "members": [
                {"bundle": "tmp850", "variable": "tmp850", "store": "bundles.zarr"},
                {"bundle": "tmp500", "variable": "tmp500", "store": "bundles.zarr"},
            ],
        },
    ],
}
report = xue.write_columns("out/gfs.2026112400", json.dumps(plan), "out/gfs.2026112400/columns.zarr", jobs=4)
```

## Reading a `.xue` file

`Bundle` is the same container reader the browser runs through wasm, so a bundle that
decodes here decodes there. A plane comes back as the `uint8` NumPy array of
quantized codes the shader would have uploaded to an R8 texture; the
metadata's `quantization` block turns it back into physical values.

```python
import xue

bundle = xue.Bundle.open("tmp2m.xue")
plane = bundle.decode(variable_id=1, frame_offset=24)  # uint8, width * height

codebook = bundle.metadata["variables"][0]["quantization"]
celsius = codebook["offset"] + plane * codebook["scale"]
```

`bundle.frame_offsets`, `bundle.unit_seconds` and `bundle.metadata` describe
the time axis and the grid. Reconstruction is checked against the CRC-32 the
encoder wrote, so a corrupt file raises rather than returning wrong numbers.

## Wheel contents

Its own minimal GDAL: the GRIB and netCDF drivers, the OpenJPEG codec the
GRIB driver needs for JPEG 2000-packed records (GFS-Wave), and nothing else,
with GDAL's and PROJ's data directories beside it, because the GRIB driver
cannot read a band without them. Eight shared libraries rather than the 227 a
distribution GDAL pulls in, all permissively licensed, with their notices in
`xue/licenses/`. Nothing needs to be installed alongside it and no environment
variable needs setting.

See [`docs/encoder.md`](https://github.com/ringsaturn/xue/blob/main/docs/encoder.md)
for how it is built and what it is measured against.
