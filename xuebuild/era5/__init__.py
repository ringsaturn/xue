"""ERA5: an hourly single-levels window as CF NetCDF series files, and the
annual mean 2 m temperature anomaly of a run of years as a showcase case.

``xue era5-series`` reads what the Copernicus Climate Data Store hands back
for a ``reanalysis-era5-single-levels`` request in NetCDF — one file, or the
zip of one file per step type it sends when a request mixes instantaneous
fields with the hourly gust maximum — and writes one series file per Xue
variable in the shape :mod:`xuebuild.observation` reads for a series-file
forecast (the ``woof`` layout: ``era5.<run>.<id>.nc``, ``time`` counted in
hours from the run, ascending latitudes). A reanalysis has no cycle: the run
is the window's first hour, named by ``--start``. With no input file the
tool asks the Data Store itself (``cdsapi``, the key in ``~/.cdsapirc``).

netCDF4 and cdsapi are the ``era5`` dependency group (``uv sync --group era5
--inexact``) and are imported where they are used.

``xue era5-annual`` reads a Zarr array of monthly mean 2 m temperature on
the reanalysis's 0.25° grid and writes the anomaly of each year's mean from
the mean of all the years as a showcase case, one frame a year
(:mod:`.annual` is the arithmetic, :mod:`.annualcase` the files). The case is
written straight from its codes with the converter's store writer: there is
no series file and no GDAL. Its variable, ``tmpa2m``, is registered and
published by no source, so only this command writes it. zarr-python is the
``zarr`` dependency group, imported where the array is opened.
"""

from __future__ import annotations

from .series import VARIABLE_IDS, Era5Error, convert, request

__all__ = ["VARIABLE_IDS", "Era5Error", "convert", "request"]
