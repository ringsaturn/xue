# GRIB integration fixture

`gfs.2026081406.f000.crop.grib2` is an 80 by 80 cell crop of every record
the GFS source fetches from the 2026-08-14 06:00 UTC analysis: 2 m
temperature, surface precipitation rate, the 10 m and 100 m wind pairs, mean
sea level pressure, the geopotential height, temperature and relative
humidity on 1000 / 925 / 850 / 700 / 500 / 300 / 250 / 200 hPa, 850 hPa
specific humidity, the wind pair on the same eight surfaces, then the surface diagnostics (gust, total / low /
middle / high cloud cover, CAPE, convective inhibition, visibility, 2 m dew
point, apparent temperature, precipitable water, planetary boundary layer
height, the four categorical precipitation-type flags the `ptype` bundle
is derived from, the percent of frozen precipitation and the height of the
0 °C isotherm), the 850 / 700 / 500 hPa vertical velocity, the surface
temperature and the two sea ice fields, the surface orography (the
geopotential height 0/3/5 on the ground surface, `:HGT:surface:`), the
soil temperature and volumetric water in the four Noah layers
(`:TSOIL:0-0.1 m below ground:` … `:SOILW:1-2 m below ground:`), the
height and temperature on 975 / 950 / 900 / 600 / 400 / 150 / 100 hPa, the
relative humidity on the first five of them, the wind pair on all seven and
the relative humidity on the last two, the height, temperature, relative
humidity and wind pair on 800 / 750 / 650 / 550 / 450 / 350 hPa, and —
appended by the fetcher from the cycle's GFS-Wave file — the significant
wave height, primary wave period and direction, then the height, mean
period and direction of the wind sea and of the first swell partition: a
hundred and fifty-five records (a hundred and forty-six from pgrb2, nine
from GFS-Wave), in the order
`xuebuild/sources.py` lists them. It covers
approximately 118E to 138E and 18N to 38N, including the browser test's
initial viewport, so the record matchers, the GRIB2 header index, the
`ptype` derivation, the vapour flux derivation and the byte-identity parity
test all run against real records. About a sixth of the window is land,
which the wave records leave to their bitmap (and the sea, five sixths,
which the soil records leave to theirs), so the nodata fill runs against
real masked points too.

The fixture was recut from the downloaded analysis with:

```sh
python -m xuebuild fetch --run 2026081406 --hours 0 --raw-dir /tmp/raw
gdal_translate -srcwin 1192 208 80 80 -of GRIB \
  /tmp/raw/gfs.2026081406/gfs.2026081406.f000.grib2 \
  tests/fixtures/gfs.2026081406.f000.crop.grib2
```

Widening the GFS input list means recutting it the same way, so the parity
test keeps building the full published set.

The percent of frozen precipitation and the 0 °C isotherm's height were added
to it after the snow flag the same way as the soil records below: cut alone from
the same analysis with the same window (`:CPOFP:surface:anl:`,
`:HGT:0C isotherm:anl:`) and spliced in, so the other records are the bytes they
were.

The eight soil records were added to it, after the orography and before
the wave records, by cutting them alone from the same analysis with the
same window and splicing the messages in, so the records before them are
the bytes they were. GDAL's GRIB driver reads the NCEP soil temperature in
kelvin under a `[C]` label, and its writer then adds 273.15 to what it takes
for Celsius, so the four temperature bands are cut with an offset that
undoes it (`-scale 0 1000 -273.15 726.85` is `A − 273.15`; the bitmap
survives it):

```sh
# the eight records, by byte range off the pgrb2 .idx (xuebuild.fetch
# _download_noaa_records with the source's soil ids)
gdal_translate -b 1 -b 2 -b 3 -b 4 -srcwin 1192 208 80 80 -ot Float64 \
  -scale 0 1000 -273.15 726.85 -of GRIB /tmp/soil.grib2 /tmp/tsoil.crop.grib2
gdal_translate -b 5 -b 6 -b 7 -b 8 -srcwin 1192 208 80 80 -of GRIB \
  /tmp/soil.grib2 /tmp/soilw.crop.grib2
# then insert both, in that order, before the fixture's last three messages
```

The six wind-sea and swell records were appended after the other three
wave records the same way, cut alone from the cycle's GFS-Wave file
(`gfswave.t06z.global.0p25.f000.grib2` of 2026-08-14, records 8, 12, 16,
9, 13 and 17 by byte range off its `.idx`: `WVHGT`, `WVPER`, `WVDIR`, then
`SWELL`, `SWPER`, `SWDIR` at `1 in sequence`). Cropped on its own, the
wave file's 0.2500000111° step puts the window's origin a hair off the
pgrb2 grid, so the crop is pinned to the bounds the other records carry
(their grid section is identical):

```sh
gdal_translate -srcwin 1192 208 80 80 -a_ullr 117.875 38.125 137.875 18.125 \
  -of GRIB /tmp/six.grib2 /tmp/six.crop.grib2
cat tests/fixtures/gfs.2026081406.f000.crop.grib2 /tmp/six.crop.grib2 > /tmp/new.grib2
```

GDAL's writer keeps the swell records on surface 241 at rank 1.

The thirty-three records of the seven further isobaric surfaces were added
to it, after the soil and before the wave records, the same way: fetched
alone by byte range off the analysis's `.idx` (`fetch_frame(run, 0, …,
input_ids=…)` with the source's new ids, in source order), cut with the same
window and inserted before the fixture's last nine messages, so the records
before them are the bytes they were:

```sh
gdal_translate -srcwin 1192 208 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
  /tmp/levels.grib2 /tmp/levels.crop.grib2
```

The relative humidity on 150 and 100 hPa (`:RH:150 mb:anl:`, `:RH:100 mb:anl:`)
was added after them the same way, inserted after the 100 hPa wind pair and
before the wave records, the records before it untouched. The thirty
records of 800 / 750 / 650 / 550 / 450 / 350 hPa followed after those two the
same way.

`gfswave.2026091100.f000.jp2.crop.grib2` is the same window of the three
GFS-Wave records of the 2026-09-11 00:00 UTC analysis, packed the way
WAVEWATCH III publishes them: JPEG 2000 (DRS template 5.40) with a bitmap
over land. `gdal_translate` re-encodes what it crops and cannot write a
bitmap into a JPEG 2000 record, so the crop fixture above never carried
that packing; this one holds the wheel's GDAL — built with OpenJPEG for
exactly this — to the reference GDAL on the packing as published, in
`tests/test_native.py` and the wheel's release smoke test. Cut with:

```sh
# the three records, by byte range off the GFS-Wave .idx
curl -r <HTSGW offset>-<WVHGT offset - 1> \
  https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20260911/00/wave/gridded/gfswave.t00z.global.0p25.f000.grib2 \
  -o /tmp/wave3.grib2
gdal_translate -srcwin 1192 208 80 80 -of GRIB /tmp/wave3.grib2 /tmp/wave.crop.grib2
grib_set -r -s packingType=grid_jpeg /tmp/wave.crop.grib2 \
  tests/fixtures/gfswave.2026091100.f000.jp2.crop.grib2
```

`hrrr.2026091100.f000.crop.grib2` is a 120 by 120 cell window of every
record the HRRR source fetches from the 2026-09-11 00:00 UTC analysis,
thirty-one records in `xuebuild/sources.py` order — the 80 m wind pair
(`:UGRD:80 m above ground:anl:`, `:VGRD:…`) after the 10 m one, the surface
orography (`:HGT:surface:`) at the end — over the Gulf coast
(roughly 88W to 84W, 27N to 31N) and still on the model's own 3 km Lambert
conformal grid — a crop keeps the projection, and GDAL's GRIB writer
carries it — so the WKT parsing, the footprint, the turning of the winds, the
`MSLMA` / `REFC` aliases and the byte-identity
parity test all run against real projected records. Complex packing keeps
it about a third of a megabyte. Cut from the records assembled by byte
range off the `.idx` of `hrrr.20260911/conus/hrrr.t00z.wrfsfcf00.grib2` on
`noaa-hrrr-bdp-pds` (the order and phrases are the source's) with:

```sh
gdal_translate -srcwin 1220 800 120 120 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
  /tmp/hrrr.f00.grib2 tests/fixtures/hrrr.2026091100.f000.crop.grib2
```

Its `:CPOFP:surface:anl:` and `:HGT:0C isotherm:anl:` records were cut alone the
same way and spliced in before the reflectivity, so the other records are the
bytes they were.

`ecmwf.2026112612.f000.crop.grib2` and `ecmwf.2026112612.f003.crop.grib2`
are an 80 by 80 cell window of the analysis and the first step of the
2026-11-26 12:00 UTC ECMWF open data cycle, every record the ECMWF source
fetches in `xuebuild/sources.py` order — the `oper` stream's, then the
three `wave` stream records and the three ensemble spreads (`msl`, `gh`
500 and `t` 850, `type` `es`, from the cycle's `enfo` `ep` object) the
fetcher appends: ninety records at each frame, the analysis carrying the
surface geopotential (`z` at `sfc`, the orography the source fetches at
the analysis alone) and the first step the gust (the interval maximum,
empty at the analysis and therefore optional there), and both the soil
temperature and volumetric water in HTESSEL's four layers (`sot` / `vsw`
at `levtype` `sol`, `levelist` 1–4: the WMO 2/3/18 and 2/0/25 on the soil
level surface 151, layer n at value n − 1). The ensemble's precipitation
probabilities start at F024 and are in neither frame. The window is
the Kara Sea, 60E to 80E and 65N to 85N: sea ice (the ice thickness
carries a bitmap over land), open water (the wave records' bitmap covers
the ice and the land) and Novaya Zemlya and Yamal, so every fill rule meets
real masked points, and the records that arrive under another identity
than GFS's — the template-4.8 gust on the 10 m surface, the cloud cover as
ECMWF-local 0/6/192 in a 0–1 fraction, the most-unstable CAPE on surface
type 17, the skin temperature as 0/0/17, the peak wave period and mean
wave direction under 10/0/34 and 10/0/14, the spreads as template 4.2
code 2 with the sea-level pressure's as 0/3/0 — are matched by both
matchers and built by both encoders (`tests/test_ecmwf.py`). The window sits away
from the GFS crop's because the sea ice thickness is all bitmap there,
which GDAL's GRIB writer cannot pack. GDAL's writer keeps each record's
product definition template, the ensemble ones included. Cut, after the
fetcher had assembled and repacked the frames, with:

```sh
python -m xuebuild fetch --model ecmwf --run 2026112612 --hours 3 --raw-dir /tmp/raw
for h in 000 003; do
  gdal_translate -srcwin 960 20 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/ecmwf.2026112612/ecmwf.2026112612.f$h.grib2 \
    tests/fixtures/ecmwf.2026112612.f$h.crop.grib2
done
```

`ifs.2026102012.f000.crop.grib2` and `ifs.2026102012.f003.crop.grib2`
are a 100 by 100 cell window of the analysis and the first step of the
2026-10-20 12:00 UTC ECMWF open data cycle at 0.1° (the `0p1` objects,
published since the 2026-10-20 06z cycle), the same eighty-seven records as
the ecmwf crop's deterministic ones in the same order — the `ifs` source
fetches `ecmwf`'s inputs less the ensemble products — assembled by the fetcher from the three objects the resolution
is split into (`oper` `-sfc` and `-pl`, `wave` `-sfc`), so the fixture
proves the split fetch reassembles one frame per step. The window is the
north of Novaya Zemlya and the Kara Sea beyond it, 60E to 70E and 75N to
85N: sea ice, open water and land, the ecmwf crop's idea at the finer
step. Complex packing keeps each near half a megabyte. Cut, after the fetcher had
assembled and repacked the frames, with:

```sh
python -m xuebuild fetch --model ifs --run 2026102012 --hours 3 --raw-dir /tmp/raw
for h in 000 003; do
  gdal_translate -srcwin 2400 50 100 100 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/ifs.2026102012/ifs.2026102012.f$h.grib2 \
    tests/fixtures/ifs.2026102012.f$h.crop.grib2
done
```

The precipitation type (`ptype`, in the fetched cycle's CCSDS packing) was added
to both after the 2 m dew point: repacked with `grib_set -r -s
packingType=grid_simple`, cut alone with the same window and spliced in, so the
other records are the bytes they were.

`aifs.2026091700.f000.crop.grib2` and `aifs.2026091700.f006.crop.grib2`
are the same 80 by 80 cell Kara Sea window (`-srcwin 960 20 80 80`) of the
analysis and the first step of the 2026-09-17 00:00 UTC ECMWF AIFS Single
open data cycle, every record the AIFS source fetches in
`xuebuild/sources.py` order — the `oper` stream's twenty-nine, then the
two `wave` records (the significant height and the mean direction; the
AIFS wave stream carries a mean, not a peak, period, which the source
leaves out): thirty-five at the analysis — the surface geopotential, the
source's static orography, among them — and thirty-four at the step, the
run total being an all-zero record at the analysis. The four soil records
(`sot` and `vsw` on the top two soil levels, the water content with a
bitmap over the sea) sit after the orography. They hold the four encodings the AIFS open data
writes differently from the IFS — the run-total precipitation as the WMO
0/1/52 (GDAL's TPRATE) accumulated in kg/m², the total cloud cover as the
WMO 0/6/1 in percent from the ground surface up, and the low / middle /
high cloud covers on the ground, 800 hPa and 450 hPa surfaces, none of
which IFS open data carries — matched by both matchers under the GFS
identities and built by both encoders (`tests/test_aifs.py`). Cut with:

```sh
python -m xuebuild fetch --model aifs --run 2026091700 --hours 6 --raw-dir /tmp/raw
for h in 000 006; do
  gdal_translate -srcwin 960 20 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/aifs.2026091700/aifs.2026091700.f$h.grib2 \
    tests/fixtures/aifs.2026091700.f$h.crop.grib2
done
```

`iconeu.2026102512.f000.crop.grib2` and `iconeu.2026102512.f001.crop.grib2`
are an 80 by 80 cell window of the analysis and the first step of the
2026-10-25 12:00 UTC DWD ICON-EU cycle on its 0.0625° grid, 6.5°E to
11.4375°E and 43.0625°N to 48°N (the western Alps, the Po valley and the
Ligurian Sea, raining that afternoon), every record the source fetches in
`xuebuild/sources.py` order: seven at the analysis (`VMAX_10M` is not
fetched there; the terrain `HSURF`, fetched there alone, last) and seven at
the step. The fetcher had decompressed the
per-field `.bz2` objects, joined them and repacked the CCSDS records to
grid_simple. Cut with:

```sh
python -m xuebuild fetch --model iconeu --run 2026102512 --hours 1 --raw-dir /tmp/raw
for h in 000 001; do
  gdal_translate -srcwin 480 360 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/iconeu.2026102512/iconeu.2026102512.f$h.grib2 \
    tests/fixtures/iconeu.2026102512.f$h.crop.grib2
done
```

`arpege.2026102512.f000.crop.grib2` and `arpege.2026102512.f001.crop.grib2`
are an 80 by 80 cell window of the analysis and the first step of the
2026-10-25 12:00 UTC Météo-France ARPEGE cycle on its 0.25° grid, 2°E to
21.75°E and 30.25°N to 50°N, every record the source fetches in source
order, cut by the fetcher out of the cycle's `000H024H` surface package:
seven at the analysis — the run-total precipitation among them as the zero
record the fetcher writes there, since the package has none, and the
terrain last, read by the fetcher out of the cycle's first `SP2` package —
and seven at the step. GDAL reads the global grid from 180°W, hence the
column offset. Cut with:

```sh
python -m xuebuild fetch --model arpege --run 2026102512 --hours 1 --raw-dir /tmp/raw
for h in 000 001; do
  gdal_translate -srcwin 728 160 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/arpege.2026102512/arpege.2026102512.f$h.grib2 \
    tests/fixtures/arpege.2026102512.f$h.crop.grib2
done
```

The terrain records of both were added later: the same cycles' analysis
fetched for `orog` alone (`fetch_frame(run, 0, …, input_ids=("orog",))`),
cut with the window above and appended to each `f000` crop, the records
before them untouched.

`gsm.2026113000.f000.crop.grib2` and `gsm.2026113000.f006.crop.grib2` are a
32 by 24 cell window of the analysis and the first step of the 2026-11-30
00:00 UTC JMA GSM cycle on its 1.25° grid, 110°E to 148.75°E and 55°N to
26.25°N, every record the source fetches in source order (ninety-four at
each), cut by the fetcher out of the cycle's `FD0000-0512` object after it
split the object one message per field; the analysis's precipitation is
the zero record the fetch writes from the first step's (the object has
none there), which GDAL's writer re-encodes. GDAL reads the global grid from
180°W, hence the column offset; its writer re-encodes the surfaces, so the
crops do not carry JMA's `0x82` scale octet (`tests/test_gsm.py` writes it
into a record). Cut with:

```sh
python -m xuebuild fetch --model gsm --run 2026113000 --hours 6 --raw-dir /tmp/raw
for h in 000 006; do
  gdal_translate -srcwin 232 28 32 24 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/gsm.2026113000/gsm.2026113000.f$h.grib2 \
    tests/fixtures/gsm.2026113000.f$h.crop.grib2
done
```

`cmageps.2026111012.f000.crop.grib2` through `cmageps.2026111012.f024.crop.grib2`
are an 80 by 80 cell window of the analysis and the first four six-hourly
steps of the 2026-11-10 12:00 UTC CMA GRAPES GEPS cycle, 130°E to 149.75°E
and 49.875°N to 30.125°N (Japan and the Pacific east of it, with up to
16 mm of median precipitation in six hours, and every member past 1 mm in
the 24 hours to the last step somewhere in it), every record the fetcher
writes in source order, as CMA wrote them (templates 4.2, 4.6, 4.9 and
4.10) and repacked: thirteen at the analysis (no precipitation, gust or
cloud cover is read there), twenty-two at +6 h to +18 h, and twenty-eight
at +24 h, where the 24-hour probabilities begin. GDAL reads the global grid
from 180°W, hence the column offset; the grid has no pole rows, so the
first row is 89.875°N. GDAL's GRIB writer keeps each record's product
definition template whole. Cut with:

```sh
python -m xuebuild fetch --model cmageps --run 2026111012 --hours 24 --raw-dir /tmp/raw
for h in 000 006 012 018 024; do
  gdal_translate -srcwin 1240 160 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/cmageps.2026111012/cmageps.2026111012.f$h.grib2 \
    tests/fixtures/cmageps.2026111012.f$h.crop.grib2
done
```

The soil records of both ECMWF sources were added later the way the GFS
ones were: fetched alone by byte range off each frame's `.index` (the
Google mirror still served the September cycles), repacked to grid_simple
as the fetcher does, cut with the command above, and spliced in before
each frame's wave records, the records before them untouched. GDAL's
writer leaves the ECMWF soil temperature in kelvin, so no offset is needed
there.

The eighteen records of the 600 / 400 / 150 / 100 hPa surfaces (the height,
temperature and wind on all four, the relative humidity on the first two)
were added to the four frames of both ECMWF sources the same way: fetched
alone off each frame's `.index` (`fetch_frame` with those ids, which
repacks them to grid_simple), cut with each source's command above and
inserted before the frame's three wave records. The relative humidity on
150 and 100 hPa followed the same way, inserted after the 100 hPa wind pair
and before the wave records, the records before it untouched.

`rrfs.2026110500.f000.crop.grib2` is a 120 by 120 cell window over the
Sierra Nevada and the Mojave (120W to 115W, 35N to 38N) of the 2026-11-05
00:00 UTC analysis of the RRFS CONUS files, the thirty-six records the source
fetches in `xuebuild/sources.py` order, the `prslev` ones after the `2dfld`
ones, still on the Lambert conformal grid. The window holds surface smoke to
139 µg/m³ and optical thickness to 1.2, and the crop reads back the same as the
source window in every record, so the 10⁻¹⁰ kg/m³ of the dust survive the
writer. Cut from the frame `fetch._download_noaa_payload` assembled, with:

```sh
gdal_translate -srcwin 240 480 120 120 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
  /tmp/rrfs.f000.grib2 tests/fixtures/rrfs.2026110500.f000.crop.grib2
```

`woofnam.2026111600.f000.crop.grib2` is an 80 by 80 cell window over
California and the Sierra Nevada (125W to 113W, 32N to 42N) of the 2026-11-16
00:00 UTC analysis of WOOF-NAM by Recast (CC BY 4.0), the twenty-seven records
the source fetches in `xuebuild/sources.py` order, still on NCEP grid 218's
Lambert conformal grid, with NCEP's centre number, the generating process of
Recast's own (254) and the cloud cover on NCEP's single-layer surface (type
200) as the files carry them. The window runs from the Pacific to 3135 m of
model terrain, far enough west of the grid's 95W meridian that the wind turn
shows. GDAL's writer repacks each record, and the crop reads back within
0.2 °C, 0.04 gpm and 0.33 m of the source window. Fetched and cut with:

```sh
python -m xuebuild fetch --model woofnam --run 2026111600 --hours 0 --raw-dir /tmp/raw
gdal_translate -srcwin 130 190 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
  /tmp/raw/woofnam.2026111600/woofnam.2026111600.f000.grib2 \
  tests/fixtures/woofnam.2026111600.f000.crop.grib2
```

`woofnam.2026111600.f001.crop.grib2` and `woofnam.2026111600.f002.crop.grib2`
are the same window of the run's first two hours, twenty-seven records
each: the analysis's less the terrain, and, second in the file, the
precipitation total, GRIB2 template 4.8 `APCP` accumulated since the run
began (`0-1 hour acc`, `0-2 hour acc`), which GDAL names `APCP01` and
`APCP02`. The first is the opening frame of its twelve-hour window and the
second is differenced against it. Northern California is wet in both: up
to 3.4 mm in the first hour and 7.4 mm by the end of the second, on one cell
in twenty-three and then one in eleven, the rest of the window dry. Fetched
and cut with:

```sh
python -m xuebuild fetch --model woofnam --run 2026111600 --hours 2 --raw-dir /tmp/raw
for h in 001 002; do
  gdal_translate -srcwin 130 190 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/woofnam.2026111600/woofnam.2026111600.f$h.grib2 \
    tests/fixtures/woofnam.2026111600.f$h.crop.grib2
done
```

`woofnam.2026111600.f006.apcp.crop.grib2` is the same window of the two
`APCP` records the sixth hour's file holds, which no frame the fetch writes
does: the total since the run began (`0-6 hour acc`, record 371) and the
last three hours' (`3-6 hour acc`, record 450). Both are the same parameter
on the same surface under the same process, so both inspection paths find
two bands of the one variable and refuse the file. Fetched by the byte
ranges the hour's `.idx` gives and cut with:

```sh
url=https://woof-nam.recastsystems.com/woof-nam/12km/20261116/00z/woof-nam.t00z.awphys06.tm00.grib2
curl -s -r 51633947-51701150 "$url" > /tmp/apcp.f006.grib2
curl -s -r 63458536-63520003 "$url" >> /tmp/apcp.f006.grib2
gdal_translate -srcwin 130 190 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
  /tmp/apcp.f006.grib2 tests/fixtures/woofnam.2026111600.f006.apcp.crop.grib2
```

`gefsaero.2026091900.f000.crop.grib2` and `gefsaero.2026091900.f003.crop.grib2`
are an 80 by 80 cell window over the Sahara and the Gulf of Guinea
(`-srcwin 680 240 80 80`: 10W to 10E, 10N to 30N) of the analysis and the
first step of the 2026-09-19 00:00 UTC GEFS-Aerosols cycle (the GEFS
`chem` member's `a2d_0p25` file), the nine records the source fetches in
`xuebuild/sources.py` order: the aerosol optical depth at 550 nm in total
and for dust, sea salt, sulphate, organic carbon and black carbon, then
the surface PM2.5, PM10 and dust PM10. Every record is GRIB2 product
definition template 4.48, whose aerosol type and size and wavelength
intervals are the rest of a variable's identity, and `gdal_translate`
carries the template through the crop, so the header index, the band
matcher's read of `GRIB_PDS_TEMPLATE_ASSEMBLED_VALUES`, the `aerosol`
metadata block and the byte-identity parity test all run against real
template 4.48 records (`tests/test_aerosol.py`). The window holds a
Saharan plume (dust AOD to 0.96, dust PM10 to 1600 µg/m³), sea salt over
the gulf and the sulphate haze off the coast, so every codebook meets a
real gradient. Cut with:

```sh
python -m xuebuild fetch --model gefsaero --run 2026091900 --hours 3 --raw-dir /tmp/raw
for h in 000 003; do
  gdal_translate -srcwin 680 240 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/gefsaero.2026091900/gefsaero.2026091900.f$h.grib2 \
    tests/fixtures/gefsaero.2026091900.f$h.crop.grib2
done
```

`cfs.2026091900.f006.crop.grib2` and `cfs.2026091900.f012.crop.grib2` are a
48 by 40 cell East Asian window (`-srcwin 96 32 48 40`: about 89.5E to
134.5E and 59.4N to 21.5N) of the first two frames of the 2026-09-19 00Z
CFSv2 cycle, the nine records the source fetches in `xuebuild/sources.py`
order: 2 m temperature, precipitation rate, the 10 m wind pair, total cloud
cover, downward shortwave radiation, surface temperature and the two sea ice
fields. There is no f000 fixture because the source publishes none — its
time series begin at the first six-hour step (`SourceSpec.first_hour`), so
these two frames are the axis's first two.

The window holds what the source needs exercising on: the T126 Gaussian
grid, which GDAL reports at a 0.9375° longitude step and a uniform
0.947368° latitude one and which the regional step snap must leave alone;
real precipitation structure over the Yangtze and the Sea of Japan; total
cloud cover from 3 % to overcast; and a sea ice thickness whose `9999`
nodata covers five sixths of the window (land and open water alike), so the
fill rule runs against real masked points. NCEP writes the total cloud
cover on its local "entire atmosphere" surface (type 200) rather than the
WMO type 10 pgrb2 uses, which is what the registry's alternate is for, and
every record is the instantaneous template 4.0 although three of the fields
are six-hour means.

`cfs.2026091900.pgb.f006.crop.grib2` and `cfs.2026091900.pgb.f012.crop.grib2`
are the same two frames of the source's **pressure-level grid family**: the
thirty-one records CFSv2 publishes on a regular 1° grid rather than on the
Gaussian one (`sources.CFS_PGB_IDS` order — sea level pressure, the
geopotential height on five surfaces, the temperature on six, the wind pair
on seven, the specific humidity on four and the 500 hPa vertical velocity),
over the same East Asian ground at that step: 45 by 38 cells,
`-srcwin 270 30 45 38`, 90E to 134E and 60N to 23N. A GRIB whose messages
disagree on the grid is not a file GDAL can read, so the family's records
live in a sibling frame file of the same name under `pgb/`
(`sources.family_frame_path`) rather than in the frame; the tests stage the
two fixtures into that layout. The window spans the mid-latitude westerlies
from the subtropics to 60N, so it holds real structure for every field it
carries: 500 hPa heights from 5483 to 5942 gpm, sea level pressure from
1004 to 1031 hPa, 850 hPa winds to 17 m/s in both components and specific
humidity from near nothing in the north to 21 g/kg in the south, which is
what the contour family, the wind pairs and the derived vapour flux run
against. GDAL reports the grid at exactly 1° from a first cell centre
already on a whole degree — nothing to snap and nothing to roll.

Both sets are cut from the records assembled by byte range off each
variable's time-series `.idx` (one object per variable, the order the
source's) with:

```sh
python -m xuebuild fetch --model cfs --run 2026091900 --hours 12 --raw-dir /tmp/raw
for h in 006 012; do
  gdal_translate -srcwin 96 32 48 40 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/cfs.2026091900/cfs.2026091900.f$h.grib2 \
    tests/fixtures/cfs.2026091900.f$h.crop.grib2
  gdal_translate -srcwin 270 30 45 38 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/cfs.2026091900/pgb/cfs.2026091900.f$h.grib2 \
    tests/fixtures/cfs.2026091900.pgb.f$h.crop.grib2
done
```

`sflux.2026120100.f000.crop.grib2`, `sflux.2026120100.f001.crop.grib2` and
`sflux.2026120100.f002.crop.grib2` are an 80 by 80 cell window
(`-srcwin 1195 383 80 80`: about 140E to 149.4E and 45.1N to 35.7N, Hokkaido
and the sea around it) of the first three frames of the 2026-12-01 00Z GFS
surface flux cycle on its T1534 Gaussian grid, the records the source fetches
in `xuebuild/sources.py` order: 2 m temperature, the precipitation rate
averaged since the window's start (template 4.8, `0-1 hour ave` and `0-2 hour
ave`; the analysis has none), the 10 m wind pair, downward shortwave
radiation, and the surface orography at the analysis only. Three frames
because sflux is the one source whose precipitation arrives as a window
average: f002 is de-averaged against f001, so `tests/test_sflux.py`'s parity
test runs the de-averaging past a window's first frame in both encoders. The
window carries up to about 4.5 mm/h of precipitation and land as well as
sea. Cut with:

```sh
python -m xuebuild fetch --model sflux --run 2026120100 --hours 2 --raw-dir /tmp/raw
for h in 000 001 002; do
  gdal_translate -srcwin 1195 383 80 80 -of GRIB -co DATA_ENCODING=COMPLEX_PACKING \
    /tmp/raw/sflux.2026120100/sflux.2026120100.f$h.grib2 \
    tests/fixtures/sflux.2026120100.f$h.crop.grib2
done
```

`mrms.2026091300.t0000.crop.grib2` and `mrms.2026091300.t0002.crop.grib2`
are a 160 by 160 cell window of two consecutive frames of the MRMS mosaic,
each the composite reflectivity (`MergedReflectivityQCComposite_00.50`,
stamped 2026-09-13 00:00:42 and 00:02:42) followed by the precipitation
rate (`PrecipRate_00.00`, stamped 00:00 and 00:02) and the radar quality
index (`RadarQualityIndex_00.00`, stamped 00:00 and 00:02) — three
messages per file, in the source's input order, the way the fetcher
assembles a frame from the three products' objects; the names are the fetcher's, the slot's
offset from the run (`t<HHMM>`). The window is the James Bay shore in
Quebec (77.6W to 76W, 51.8N to 50.2N), at the edge of the Canadian radar
coverage on a night with a rain band on the coast: about a quarter of it
is outside coverage (`-999`), half inside with no echo (`-99`), and a
quarter echo to 39.5 dBZ; the quality index is `-3` outside coverage and
0 to 0.4 inside it, the low end of the scale at the edge of the network, so every sentinel rule, the block-maximum
thinning (160 cells become 80, two by two tiles at 64), the slot snapping
and the byte-identity parity test all run against real records. PNG
packing (DRS template 5.41), as MRMS publishes — which is what holds the
wheel's GDAL to the reference on that packing. Cut, from the six objects
gunzipped, with:

```sh
for f in MRMS_MergedReflectivityQCComposite_00.50_20260913-000042 \
         MRMS_MergedReflectivityQCComposite_00.50_20260913-000242 \
         MRMS_PrecipRate_00.00_20260913-000000 MRMS_PrecipRate_00.00_20260913-000200 \
         MRMS_RadarQualityIndex_00.00_20260913-000000 MRMS_RadarQualityIndex_00.00_20260913-000200; do
  gdal_translate -srcwin 5240 320 160 160 -of GRIB -co DATA_ENCODING=PNG $f.grib2 crop.$f.grib2
done
cat crop.MRMS_MergedReflectivityQCComposite_00.50_20260913-000042.grib2 \
    crop.MRMS_PrecipRate_00.00_20260913-000000.grib2 \
    crop.MRMS_RadarQualityIndex_00.00_20260913-000000.grib2 > tests/fixtures/mrms.2026091300.t0000.crop.grib2
cat crop.MRMS_MergedReflectivityQCComposite_00.50_20260913-000242.grib2 \
    crop.MRMS_PrecipRate_00.00_20260913-000200.grib2 \
    crop.MRMS_RadarQualityIndex_00.00_20260913-000200.grib2 > tests/fixtures/mrms.2026091300.t0002.crop.grib2
```

`mrms3d.2026100423.t0030.crop.grib2` and `mrms3d.2026100423.t0040.crop.grib2`
are a 300 by 140 cell window of two ten-minute frames of the MRMS
reflectivity volume: each the 33 levels of one scan
(`MergedReflectivityQC_00.50` to `MergedReflectivityQC_19.00`, stamped
2026-10-04 23:30:40 and 23:40:38, the scans the slot rule takes at the 23:30
and 23:40 marks) concatenated in level order, the way the fetcher assembles
a frame; the names are the fetcher's. The window is the Georgia and South
Carolina coast (81.75W to 78.75W, 32N to 30.6N) under a line of storms:
echo to 55 dBZ near the ground, above 30 dBZ to about 9 km and tops near
17 km, outside coverage (`-999`) over most of the sea at 500 m where the
beams overshoot, and clear air (`-99`) above the tops, so the per-level
record matching, both sentinels, the five-to-one block maximum (300 by 140
cells become 60 by 28, two tiles of 50), the ten-minute axis and the
byte-identity parity test all run against real records. Cut, from the 66
objects gunzipped, with:

```sh
levels="00.50 00.75 01.00 01.25 01.50 01.75 02.00 02.25 02.50 02.75 03.00 03.50 04.00 04.50 05.00
        05.50 06.00 06.50 07.00 07.50 08.00 08.50 09.00 10.00 11.00 12.00 13.00 14.00 15.00 16.00
        17.00 18.00 19.00"
for f in MRMS_MergedReflectivityQC_*_20261004-233040 MRMS_MergedReflectivityQC_*_20261004-234038; do
  gdal_translate -srcwin 4825 2300 300 140 -of GRIB -co DATA_ENCODING=PNG $f.grib2 crop.$f.grib2
done
for pair in "233040 t0030" "234038 t0040"; do
  set -- $pair
  for m in $levels; do cat crop.MRMS_MergedReflectivityQC_${m}_20261004-$1.grib2; done \
    > tests/fixtures/mrms3d.2026100423.$2.crop.grib2
done
```

`jma.2026091601.crop.nc` is a NetCDF series of three frames of the JMA
precipitation nowcast (01:05, 01:10 and 01:20 UTC on 2026-09-16; 01:15 left
out so the axis lists its offsets) cropped to 400 by 300 cells of the
published 0.005° grid over the Kii Peninsula and Shikoku (135E to 137E,
34.5N to 33N) on a rainy morning: every intensity class from 0 mm/h to the
50–80 mm/h band is present, and a corner is outside radar coverage (the
255 fill). The shape is exactly what `jma-radar window --variable prate`
writes — `prate(time, lat, lon)` as a byte with `scale_factor` 0.5 and
`_FillValue` 255, `level(time, lat, lon)`, `time` in seconds since the
epoch — so the cadence snapping, the run-hour rule, the unscaling and the
byte-identity parity test all run against real frames. Cut from the
tool's frame cache with a few lines of NumPy: `jma_radar.fetch_window(
"2026091601", 1, zoom=8, step=0.005, bbox=(121, 20.5, 149, 45.5),
method="max", frames_dir=...)`, the three frames sliced to rows 2200–2500
and columns 2800–3200 of the 5000 x 5600 grid, and
`jma_radar.to_series_dataset(..., variable="prate")` written with
`jma_radar.write_netcdf`.

`cma.2026091609.crop.nc` is a NetCDF series of three frames of the CMA
radar mosaic (09:00, 09:06 and 09:18 UTC on 2026-09-16; 09:12 left out so
the axis lists its offsets) cropped to 128 by 128 cells of the zoom-5 tile
grid over Hubei and Hunan (112.5E to 118.1E, 33.75N to 28.1N), a
convective afternoon with returns to 62.5 dBZ and no cell outside radar
coverage. The shape is exactly what `xuebuild.cmaarchive.write_series` writes —
`cref(time, lat, lon)` as int16 with `scale_factor` 0.1 and `_FillValue`
32767, `time` in seconds since the epoch — so the six-minute cadence
snapping, the run-hour rule and the byte-identity parity test all run
against real frames. Cut from a copy of the archive's 2026-09-16 store:
the 09Z window read with `cmaarchive.read_window` and written with
`write_series`, then `xarray.open_dataset("window.nc").isel(time=[0, 1,
3], lat=slice(512, 640), lon=slice(1024, 1152))` written back the same way.

`aurora.2026100304.crop.nc` is a NetCDF series of three frames of the SWPC
OVATION aurora probability (04:40, 04:45 and 04:55 UTC on 2026-10-03; 04:50
left out so the axis lists its offsets) cropped to 60 by 40 cells of the
published 1° grid over the Arctic (0E to 59E, 50N to 89N): the real 04:40
grid and two scaled copies, so a plane is distinguishable from its
neighbour. The shape is what `xuebuild/aurora.py` writes — `aurora(time,
lat, lon)` as uint8 with `scale_factor` 0.5 and `_FillValue` 255, unit `%`,
`time` in seconds since the epoch — so the five-minute snapping, the
run-hour rule, the unscaling and the byte-identity parity test all run
against a real grid. Cut with a few lines of xarray: the
`json/ovation_aurora_latest.json` `coordinates` mapped onto a 181 x 360
array and sliced to latitudes 50–89 and longitudes 0–59, the second and
third frames scaled 0.8 and 0.6, written with the same encoding
`xuebuild/aurora.py` uses.

`hkonowcast.202611122000.crop.csv` and `hkonowcast.202611122036.crop.csv`
are two real issues of the Hong Kong Observatory's
`Gridded_rainfall_nowcast.csv` (DATA.GOV.HK; issued 20:00 and 20:36 Hong
Kong time on 2026-11-12, 12:00 and 12:36 UTC), byte for byte as served bar
the rows left out: the header and the 24 x 24 points of each of the four
accumulations from 21.708N to 22.124N and 113.034E to 113.482E, around the
showers west of Hong Kong (80 and 216 rows with rain). The first issue's
frames fall in its own hour, the second's in the next, so the run-hour rule
and both axis units (1800 s and 360 s) are held to real files. Cut with

```sh
awk -F, 'NR==1 || ($3>=21.70 && $3<=22.13 && $4>=113.03 && $4<=113.49)' \
  Gridded_rainfall_nowcast.csv > hkonowcast.<issue, HKT>.crop.csv
```

`cwa.202611271120.crop.xml` and `cwa.202611271130.crop.xml` are two real
history documents of the Central Weather Administration's radar composite,
dataset `O-A0059-001`, on the agency's `cwaopendata` bucket
(`history/Observation/202611271920compref_mosaic.xml` and `…1930…`, 19:20
and 19:30 Taiwan time on 2026-11-27, 11:20 and 11:30 UTC), with the header
kept and the values cut to the 40 x 40 points of rows 600–639 and columns 608–647
(25.5–25.9875N, 122.6–123.0875E on TWD67), the showers northeast of the
island (901 and 577 points with an echo, the rest `-99`). The header's grid
dimensions and start point are rewritten to the box; everything else is
byte for byte as served. Cut with

```python
import re

text = open("202611271920compref_mosaic.xml", encoding="utf-8").read()
row, col, height, width = 600, 608, 40, 40
start, end = text.index("<content>") + len("<content>"), text.index("</content>")
tokens = text[start:end].split(",")
text = (
    text[:start] + ",".join(tokens[(row + r) * 921 + col + c] for r in range(height) for c in range(width)) + text[end:]
)
for name, value in (
    ("GridDimensionX", "40"),
    ("GridDimensionY", "40"),
    ("StartPointLongitude", "122.6"),
    ("StartPointLatitude", "25.5"),
):
    text = re.sub(rf"<{name}>[^<]*</{name}>", f"<{name}>{value}</{name}>", text)
open("cwa.<mosaic, UTC>.crop.xml", "w", encoding="utf-8").write(text)
```

`himawari/` holds twenty-four ISatSS tiles of the Himawari-9 AHI infrared
channels (bands 7, 8, 11, 13, 14 and 15) exactly as NOAA's
`noaa-himawari9` bucket serves them: tiles T020 and T021 of the 03:00 and
03:10 UTC full-disk scans of 2026-09-17 (`AHI-L2-FLDK-ISatSS/2026/09/17/0300/`
and `0310/`), the two 550 x 550 tiles east of the sub-satellite point
between 20.7N and 32.5N, 140.7E and 162.9E — the western Pacific south of
Japan, with cold cloud tops down to 188 K and clear sea near 301 K.
Untouched (220 KB each) rather than cropped so that the reader
(`xuebuild/satellite/readers.py`) sees the real file: the `Sectorized_CMI`
variable packed as Int16 with `scale_factor` 0.064208984375 and
`add_offset` 69, the CF `geostationary` projection whose x/y are in
microradians (GDAL warns about the unit and computes the geotransform
correctly; a GDAL that stopped would fail `tests/test_satellite.py` here),
and the file-name fields the listing filters on. Beside them are the same
four slots' tiles in the solar bands 1–4 (0.47, 0.51, 0.64 and 0.86 µm,
the true colour composite's inputs), which come at 1 km (1100 x 1100,
1.3 MB) and 0.5 km (band 3: 2200 x 2200, 4.7 MB) and are cut to their
north-west corner — a sixteenth of the area, 275 or 550 cells a side,
the sea between 30N and 32.5N — by `tests/prepare_himawari_fixture.py`
with `gdal_translate -of netCDF -srcwin`, deflated, the product's packing
(reflectance at 1/2048, unit `1`, fill −32767) and names kept. The tests
mosaic them, warp them onto the 0.04° grid (the solar bands as block
means), stack them into the window series and convert that through both
encoders. `himawari/partial/` holds one more
tile, T036 of the 13:50 UTC scan, four fifths of which the instrument never
delivered: ISatSS writes such a segment as 0 K rather than as its fill
value, and the reader's lookup table is tested on it.

`ifshres.2026091800/` holds the first four steps of the ECMWF IFS HRES
2026-09-18 00Z cycle as `om2nc` writes them: one CF NetCDF per variable,
`ifshres.2026091800.<xue id>.nc`, the variable inside keeping Open-Meteo's
own name (`temperature_2m`), 81 by 81 cells of the published 0.1° grid over
the East China Sea, Kyushu and western Honshu (130E to 138E, 30N to 38N).
Sixteen files, the source's whole input list. The thirteen instantaneous
quantities carry steps 0 to 3; `apcp`, `dswrf` and `gust` carry 1 to 3,
because the `.om` files hold no interval quantity at the analysis — which
is the axis rule (`optional_at_analysis`) the fixture exists to exercise.
The box was chosen for what it holds: a typhoon's rain band (`precipitation`
to 42.9 mm in an hour), visibilities from 420 m to 60 km — past the top of
the codebook — and land under about a quarter of it, which
`sea_ice_thickness` writes as NaN, so the NaN fill rule runs against real
points. Cut with om2nc 0.1.0 on the day of the run (the bucket keeps
`data_spatial/` for about seven days), one call per variable:

```sh
om2nc -q fetch --model ecmwf_ifs --init 2026-09-18T00Z --step 0,1,2,3 \
  --var temperature_2m --bbox 130,30,138,38 --resolution 0.1 \
  --deflate 6 --overwrite -o tests/fixtures/ifshres.2026091800/ifshres.2026091800.tmp2m.nc
```

and the same for `precipitation` (apcp), `wind_u_component_10m` /
`wind_v_component_10m` (ugrd10m / vgrd10m), `shortwave_radiation` (dswrf),
`pressure_msl` (prmsl), `wind_gusts_10m` (gust), `cloud_cover` /
`cloud_cover_low` / `cloud_cover_mid` / `cloud_cover_high` (tcdc / lcdc /
mcdc / hcdc), `cape`, `dew_point_2m` (dpt2m), `visibility` (vis),
`surface_temperature` (tmpsfc) and `sea_ice_thickness` (icetk), with
`--step 1,2,3` for `precipitation`, `shortwave_radiation` and
`wind_gusts_10m`. `--deflate 6` keeps the sixteen files under a megabyte
together; the pipeline itself writes at `--deflate 1`, which changes
nothing a decoder sees. Widening the source's input list means cutting the
new variable the same way, against whichever run is still on the bucket.

`woof.2026101006/` holds forecast hours 1 and 2 of the Recast WOOF
(WRF-ARW) Fuji run of 2026-10-10 06Z — the 500 m `d04` nest — as `xue
wrf-series` writes them (`xuebuild/wrf/`): one CF NetCDF per variable,
`woof.2026101006.<xue id>.nc`, the variable inside carrying the Xue id
(`observation.series_variable_name`), on a regular 0.005° grid inscribed
in the nest, latitudes ascending, `time` in hours since the cycle and the
registry's output unit (`degC`, `m s-1`, `mm`, `%`, `m`, `W m-2`, `g/kg`),
but for the sea level pressure, which is in `Pa` the way a GRIB record
carries it. Forty files: `tmp2m`, `dpt2m`, `tmpsfc`, `ugrd10m`, `vgrd10m`,
`apcp`, `tcdc`, `lcdc`, `mcdc`, `hcdc`, `hpbl`, `dswrf`, `orog`,
`ugrd80m`, `vgrd80m`, `prmsl` and the
24 cloud water levels `clw250` … `clw12000` of the `cloud3d` volume, NaN
under the model terrain (in this window everything below 1.25 km, and the
summit column to 3.5 km). The tool's whole output is 79 by 61 cells
(138.540–138.930°E, 35.220–35.520°N); the fixture keeps a 20 by 16 cell
window of it (columns 28–47, rows 21–36: 138.680–138.775°E,
35.325–35.400°N) around the summit cell, whose `orog` reaches 3633 m, so
the lapse and the terrain under the series are real; hour 2 carries cloud
water up to 0.86 g/kg on the flanks at 1.5–2.25 km. The run itself is
not published; the files are cut from a local copy of the run directory
(`experiment.toml`, `events.jsonl`, `run/wrfout/wrfout_d04_*`) with:

```sh
.venv/bin/python tests/prepare_woof_fixture.py ~/Downloads/run_20294738511688ee
```

which runs the tool into a scratch directory and cuts the window with every
attribute intact. The copies are classic NetCDF (`NETCDF3_CLASSIC`, no
zlib) where the tool writes NETCDF4: a NETCDF4 file carries some 25 KB of
HDF5 bookkeeping around a 2.5 KB plane, so the 40 files are 183 KB rather
than 1.4 MB, and `gdalinfo` reports both alike but for the block shape,
which the converter does not read. A change to what the tool writes means
regenerating the fixture the same way and saying so in the commit.

`efas.2024102712/` and `efaswb.2024102600/` are the EFAS v5 river fields
as `xue efas-series` writes them (`xuebuild/efas/`): one CF NetCDF per
variable, `<model>.<run>.<xue id>.nc` for `dis06` (m³/s), `disrp` (the
return-period class, `1`) and `upstream` (km²), the last two stamped
`producer_id = xue`, `producer_version = 1`, latitudes ascending, `time`
in hours since the run, the declared fill −9999 (`_FillValue`, the
registry's `fill_values`) off the rivers and where no class is evaluated;
`disrp` is 1–5 elsewhere. Each is every frame (f006 … f120, six-hourly) of a 21 by 15
cell window of the 1/60° EFAS grid (rows 1962–1976 from the north,
columns 1470–1490: 0.742–0.408°W, 39.308–39.542°N) over the Rambla del
Poyo and the lower Turia: the HRES cycle of 2024-10-27 12Z, in which the
cell standing for the Poyo A-3 gauge (196 km² upstream, row 4 column 9 of
the window counted from the north) passes its 20-year level (class 5) at f060; and
the water balance from 2024-10-26 00Z, in which it stays below its
1.5-year level. They were cut by the tool itself, from the Early Warning
Data Store GRIBs (`efas-forecast`: HRES `dis06` leads 6–120 h of the
cycle; `efas-historical`: the water balance `dis06` of 2024-10-26 00Z to
10-31 18Z), the four EFAS v5.1 threshold maps from the CEMS auxiliary data
page and the v5 upstream area map, in a directory laid out as `raw/` is
here:

```sh
cd raw
xue efas-series efas-forecast/2024102712_hres_dis06_lead006-120.grib --model efas \
    --thresholds aux --upstream static/efas-historical_upstream_area_v5_0.nc \
    --bbox=-0.75,39.3,-0.4,39.55 --out <repo>/tests/fixtures/efas.2024102712
xue efas-series efas-historical/2024102600-2024103118_v5_dis06.grib --model efaswb \
    --start 2024-10-26T00:00:00Z --thresholds aux \
    --upstream static/efas-historical_upstream_area_v5_0.nc \
    --bbox=-0.75,39.3,-0.4,39.55 --out <repo>/tests/fixtures/efaswb.2024102600
```

(`xue` is `.venv/bin/python -m xuebuild` after `uv sync --group efas
--inexact`.) The three files are 144 KB a directory. A change to what the
tool writes means regenerating them the same way and saying so in the
commit.

`era5.2026100800/` is ERA5 as `xue era5-series` writes it
(`xuebuild/era5/`): one CF NetCDF per variable, `era5.2026100800.<xue
id>.nc` for `tmp2m` and `dpt2m` (`degC`, from ERA5's kelvin), `ugrd10m`,
`vgrd10m` and `gust` (`m s-1`), latitudes ascending, `time` in hours since
the window's first hour, a NaN fill. Hours 0–2 of the window from
2026-10-08 00Z over a 5 by 4 cell box (119.0–120.0°E, 46.5–47.25°N) at the
Mongolia–China border west of Arxan, cut by the tool from a Climate Data
Store download of `reanalysis-era5-single-levels` (hourly, 2026-10-08 to
10-16, area 49°N 116.5°E 45°N 122.5°E, the five variables, NetCDF; the
store's zip of `…stepType-instant.nc` and `…stepType-max.nc`):

```sh
xue era5-series --input era5-raw.zip --start 2026-10-08T00Z --hours 2 \
    --bbox 119,46.5,120,47.25 --out <repo>/tests/fixtures/era5.2026100800
```

(`xue` is `.venv/bin/python -m xuebuild` after `uv sync --group era5
--inexact`.) The five files are 176 KB. A change to what the tool writes
means regenerating them the same way and saying so in the commit.

`cams.2026100900/` is the CAMS global aerosol analyses as
`xue cams-series` writes them (`xuebuild/cams/`): one CF NetCDF per
variable, `cams.2026100900.<xue id>.nc` for `aod` and `aodorg` (`1`) and
`pm25` (`µg/m³`, from CAMS's kg m**-3), latitudes ascending, `time` in
hours since the window's first hour, a NaN fill. Hours 0, 3 and 6 of the
window from 2026-10-09 00Z over a 4 by 3 cell box (103.6–104.8°E,
1.2°S–0.4°S) over the smoke of southern Sumatra, cut by the tool from an
Atmosphere Data Store download of `cams-global-atmospheric-composition-forecasts`
(2026-10-09, the 00Z and 12Z cycles at +0/+3/+6/+9 h, area 8°N 95°E 8°S
118°E, the three variables and total column CO, `netcdf_zip`):

```sh
xue cams-series --input cams-raw.zip --start 2026-10-09T00Z --hours 6 \
    --bbox 103.6,-1.2,104.8,-0.4 --out cams.2026100900
```

run in the directory holding the download, then moved here (the files'
`history` records the command). The three files are 108 KB. A change to
what the tool writes means regenerating them the same way and saying so in
the commit.

`cmadust.2026103000/` is CMA-CW v1.0/DUST as the `cmadust` fetch writes
it (`xuebuild/cmadust.py`): one NetCDF classic series per variable,
`cmadust.2026103000.<xue id>.nc` for `dustsfc` (`ug/m3`, the file's
`sconc_dust`) and `aoddust` (`1`, its `aod550_dust`), latitudes ascending
as the product has them, `time` in hours since the cycle, a NaN fill.
Hours 0, 1 and 2 of the 2026-10-30 00Z run over a 5 by 4 cell box
(97.3–97.9°E, 39.75–40.2°N) on the Hexi Corridor, where the analysis holds
a dust core past 10,000 µg/m³ and optical depths past the codebook's 5.
Fetched whole (`xue fetch --model cmadust --run 2026103000 --raw-dir
raw`, from the WIS2 caches, which keep a run a few days), then cut with
the module's own reader and writer:

```python
from pathlib import Path
import numpy as np
from xuebuild import cmadust
from xuebuild.fetch import parse_run

raw, out = Path("raw/cmadust.2026103000"), Path("tests/fixtures/cmadust.2026103000")
run = parse_run("2026103000", "cmadust")
latitudes, longitudes = cmadust.grid_coordinates()
rows = np.flatnonzero((latitudes >= 39.75 - 1e-6) & (latitudes <= 40.2 + 1e-6))
columns = np.flatnonzero((longitudes >= 97.3 - 1e-6) & (longitudes <= 97.9 + 1e-6))
out.mkdir(parents=True, exist_ok=True)
for variable_id in ("dustsfc", "aoddust"):
    data = (raw / cmadust.series_name(run, variable_id)).read_bytes()
    header = cmadust.parse_header(data)
    series = cmadust.read_variable("series", header, variable_id, lambda _, span: data[span.start : span.end + 1])
    cmadust.write_series(
        out / cmadust.series_name(run, variable_id),
        variable_id,
        run.time,
        [0, 1, 2],
        latitudes[rows],
        longitudes[columns],
        series[:3][:, rows][:, :, columns],
        cmadust.series_attributes(
            run, "cut from xue fetch --model cmadust --run 2026103000 (tests/fixtures/README.md)"
        ),
    )
```

The two files are 3.3 KB. A change to what the fetch writes means
regenerating them the same way and saying so in the commit.

`silam.2026110300/` is FMI's SILAM v6.1 global air-quality forecast as
the `silam` fetch writes it (`xuebuild/silam.py`): one NetCDF classic
series per variable, `silam.2026110300.<xue id>.nc` for `pm25` and `pm10`
(`ug/m3`, the files' `PM25` / `PM10`), latitudes ascending as the product
has them, longitudes from -180°, `time` in hours since the cycle, a NaN
fill. Hours 1, 2 and 3 of the 2026-11-03 00Z run over a 5 by 4 cell box
(116.0–116.8°E, 39.6–40.2°N) over Beijing, PM2.5 42–223 µg/m³ and PM10
155–419 µg/m³. Cut from the run's fetched series (`xue fetch --model silam
--run 2026110300 --raw-dir <raw>`; the bucket keeps a few days):

```python
from pathlib import Path
import netCDF4
import numpy as np
from xuebuild import silam
from xuebuild.cmadust import write_series
from xuebuild.fetch import parse_run

run = parse_run("2026110300", "silam")
raw = Path("<raw>/silam.2026110300")
out = Path("tests/fixtures/silam.2026110300")
out.mkdir(parents=True, exist_ok=True)
for v in ("pm25", "pm10"):
    with netCDF4.Dataset(raw / silam.series_name(run, v)) as series:
        latitudes, longitudes = series["latitude"][:], series["longitude"][:]
        rows = np.flatnonzero((latitudes > 39.5) & (latitudes < 40.3))
        columns = np.flatnonzero((longitudes > 115.9) & (longitudes < 116.9))
        frames = np.asarray(series[v][0:3, rows[0] : rows[-1] + 1, columns[0] : columns[-1] + 1], dtype=np.float32)
    write_series(
        out / silam.series_name(run, v),
        v,
        run.time,
        [1, 2, 3],
        latitudes[rows],
        longitudes[columns],
        frames,
        silam.series_attributes(run, "cut from the FMI S3 day files of run 2026110300 (tests/fixtures/README.md)"),
        long_name=silam.LONG_NAMES[v],
        units=silam.SERIES_UNIT,
    )
```

The two files are 1.6 KB each. A change to what the fetch writes means
regenerating them the same way and saying so in the commit.

`volume-registry.json` is the registry golden for the volume bundles'
levels, in bundle order: the 33 `refl<m>` levels of `refl3d`, then the 24
`clw<m>` levels of `cloud3d`, each with its label, unit, GRIB2 parameter
block and quality / compact codebooks (`tests/test_woof.py`; the Rust
encoder and the frontend read the same file). Regenerate it with the
change that meant it:

```sh
.venv/bin/python -c "import json; from tests._support import registry_entry; \
    from xuebuild.binconvert import VOLUME_BUNDLES; \
    print(json.dumps({v: registry_entry(v) for ids in VOLUME_BUNDLES.values() for v in ids}, \
    indent=2, ensure_ascii=False))" > tests/fixtures/volume-registry.json
```

`soil-registry.json` is the registry golden for the soil layers, the
temperature then the volumetric water in layers 1–4, each with its label,
unit, GRIB2 parameter block (the GFS record's) and quality / compact
codebooks (`tests/test_soil.py`; the Rust encoder reads the same file).
Regenerate it with the change that meant it:

```sh
.venv/bin/python -c "import json; from tests._support import registry_entry; \
    from xuebuild.variables import SOIL_VARIABLE_IDS; \
    print(json.dumps({v: registry_entry(v) for v in SOIL_VARIABLE_IDS}, \
    indent=2, ensure_ascii=False))" > tests/fixtures/soil-registry.json
```

# Xue fixtures

`tests/prepare_bin_fixture.py` encodes the same cropped GRIB into per-variable
bundles `tests/fixtures/generated/tmp2m.xue` and `generated/prate.xue` plus
golden planes (`expected.<variable>.f000.bin`), the codes those containers
were written from, read back out of the shared store the same build writes
by the NumPy reader (`zarrstore.read_frames`). The Rust tests
in `rust/xue/tests/golden.rs` and the browser tests in
`rust/xue-wasm/tests/web.rs` compare their decode output byte for byte
against those planes.

`tests/prepare_web_fixture.py` builds synthetic 121-frame per-variable bundles
on a coarse 144x73 global grid (`generated/web/tmp2m.xue`,
`generated/web/prate.xue`, half-resolution `<variable>.half.xue` variants,
posters, and a matching schema v5 `manifest.json` + `latest.json`) so
Playwright can exercise the full download, checksum, decode, on-demand variable
loading, and playback path with tiny payloads. It also builds a second,
independent ECMWF-identity dataset (`generated/web/ecmwf/` with 3-hourly
41-frame scalar bundles and `generated/web/latest-ecmwf.json`) so the model
switcher can be exercised end to end. Playwright global setup runs it
automatically. All generated files stay in ignored directories.

# Tropical cyclone fixture

`tc/tc.2026091206/` is one issue hour's raw directory as `xue tc-build`
fetches it (`xuebuild/tc/fetch.py`), one subdirectory per source with the
`fetch.json` the fetcher leaves: JTWC's warning for 14E (Norbert) and the
formation alert for invest 97E, taken 2026-09-12 ~07 UTC; NHC's
`CurrentStorms.json`, the `EP142026` b-deck cut at the 2026-09-12 00Z
line and the a-deck cut to the `OFCL` / `AVNO` / `AEMN` / `EMXI` / `CARQ`
lines of the 2026-09-11 18Z and 2026-09-12 00Z bases (so "the newest
base wins" has two to choose from); the NCEP tracker's `avno` file of the
2026-09-12 00Z cycle and four of the GEFS member files (`ac00`, `aemn`,
`ap01`, `ap02`) of the same cycle; ECMWF's 2026-09-12 00Z `oper` `tf`
BUFR cut to `14E` and `70W` and the 2026-09-11 00Z `enfo` file cut to
`14E` (51 subsets, compressed), both with `bufr_filter`; and the IBTrACS
active list cut to Norbert and one other system. Its `hko/tc_list.xml` is
the Hong Kong Observatory's list as served on 2026-11-12 with no system
active, which is byte for byte what it serves whenever none is. About 180 KB.

`tc/hko/` holds real Observatory track documents. The Observatory leaves
each storm's last bulletin at its address after the storm has left the
list, so `hko_tctrack_2649.xml` (CEMPAKA, 2026-11-10 06Z, leaving the
Observatory's area with timed and interpolated forecast positions),
`hko_tctrack_2648.xml` (IN-FA, 2026-11-05 00Z, first seen as a super
typhoon) and `hko_tctrack_2620.xml` (an unnamed low pressure area,
2026-08-03 03Z, no forecast) are the bytes served at
`https://www.weather.gov.hk/wxinfo/currwx/hko_tctrack_<tcid>.xml` on
2026-11-12, unaltered. A list naming a storm is not left behind like that
and neither the Observatory nor the Wayback Machine keeps one, so
`tc_list_2102.xml` (the list naming SURIGAE in 2021) is the copy an
open-source client of the feed committed as a test resource
(`test/resources/typhoonExample.xml` of `github.com/chilicizz/chilicizz`),
re-indented there. The data are the Observatory's, reused under the
DATA.GOV.HK terms with the attribution "Hong Kong Observatory
(DATA.GOV.HK)".

`tc/expected/` is the product built from it, offline, pretty-printed
with scalar arrays kept on one line; `tests/prepare_tc_golden.py`
regenerates it after a deliberate change, and `tests/test_tc.py` holds
the build to it (skipped without `bufr_dump`).

The BUFR crops were cut with:

```sh
printf 'set unpack=1;\nif (stormIdentifier is "14E" || stormIdentifier is "70W") { write; }\n' > sel.filter
bufr_filter -o 2026091200-oper-tf.bufr sel.filter 20260912000000-360h-oper-tf.bufr
```

The point products' goldens carry the STAC documents their builds
write beside the data: `<product>.<issue>/item.json` in each, and for the
airport, synop and fire rounds also `<product>/collection.json` and the live
`<product>/item.json`. The synop fixture (`synop/`) is two rounds of three
networks, regenerated by `tests/prepare_synop_golden.py` (which needs
`bufr_dump`): JMA AMeDAS map snapshots cut to fifteen stations; DWD
national SYNOP BUFR batches; and the Hong Kong Observatory's five
regional-weather CSVs, beside live samples of its hourly rainfall (the
2026-11-12 20:30 HKT document cut to fifteen stations) and tide file (the
20:35 and 20:45 HKT ones), re-dated to the rounds. `synop/v1/` is the golden as schema v1 wrote it
(both rounds' index and `amedas.jsonl`, and the pointer; AMeDAS only),
kept for the readers that must still accept v1 and for the first v2 round,
which must merge onto a v1 round. The DWD batches are real
2026-10-31 batches — the 14:00 and 14:05 ones in the first round, 14:05
again and 14:24 in the second, as the fetch rule picks them — cut to seven
stations (Lindenberg 10393, Neuruppin 10271, Zugspitze 10961, Ellrich-Werna
M031 precipitation only, Bertsdorf-Hoernitz O598, Foehr A116 wind only,
and 10004's NIL report) and re-dated by 26 days 14 h 20 min so that 14:30
falls on the second round. Each subset is cut out of its message and
re-dated with eccodes:

```sh
bufr_copy -w count=<message> batch.bin message.bin
printf 'set unpack=1;\nset extractSubset=<n>;\nset doExtractSubsets=1;\nwrite;\n' > cut.rules
bufr_filter -o subset.bin cut.rules message.bin
printf 'set unpack=1;\nset year=…;\nset month=…;\nset day=…;\nset hour=…;\nset minute=…;\n'\
'set typicalYear=…;\n…\nset pack=1;\nwrite;\n' > date.rules
bufr_filter -o dated.bin date.rules subset.bin
cat dated-*.bin > Z__C_EDZW_<re-dated stamp>_bda01,synop_bufr_GER_999999_999999__MW_<seq>.bin
```

so every value is the batch's own, one subset per message. The HKO CSVs
are the 2026-10-31 21:50 and 23:00 HKT files with the time column re-dated
to 08:00 and 08:10 HKT, the second without Waglan Island. The fire fixture (`fire/`) is two hourly
rounds of NASA FIRMS's four last-24-hour CSVs of 2026-10-12, cut to a few
dozen rows each (mostly the Arxan border fire, 46–50°N 110–124°E), with
both MODIS platforms, a detection older than the second round's window,
one revised between the rounds and three rows the reader rejects,
regenerated by `tests/prepare_fire_golden.py`. The nexrad fixture (`nexrad/nexrad/`) is
seven real Level 3 sweeps from the Rolling Fork tornado night (DGX N0B and
N0G, three of GWX's MESO-SAILS N0G sweeps) and two rows of NCEI's station
list; `tests/prepare_nexrad_golden.py` writes the window manifest and STAC
documents of two rounds built from it. The column store fixture
(`column/`) is a synthetic run's map store, the plan both writers take, the
store cut from it and the codes of some cells, regenerated by
`tests/prepare_column_golden.py` (no GDAL); `docs/zarr-profile.md`, "Column
store". The root `catalog.json` is a function of the source
registry rather than of any one product and is pinned in
`tests/test_stac.py` instead. The STAC fixture (`stac/`) is synthetic
manifest and Item pairs — a forecast run, a segmented window's round, a
showcase case with its row and `showcase/items.json` — for the shell's
reader of an Item, regenerated by `tests/prepare_stac_fixture.py` (no
GDAL); `docs/stac.md`, "Rebuilding the manifest from the Item".
