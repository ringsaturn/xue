/**
 * The datasets the shell can tune to: `FORECAST_MODELS`, the registry's
 * sources under the shell's chart knowledge plus the views it composes on
 * its own, the case-only datasets a showcase admits, and what the build
 * serves.
 */

import { FORECAST_VARIABLE_IDS, type ForecastBundleId } from "./bundleids";
import { HRRR_DOMAIN, type LambertDomain } from "./domain";
import { FORECAST_MODEL_IDS, hasModelPage } from "./modelpaths";
import { REGISTRY } from "./registry";

/** Datasets this app can tune to. Each is its own dataset: its own
 * immutable run directories and its own manifest identity, and — when it has
 * a live feed — its own mutable live pointer at the data root. GFS uses the
 * bare ``latest.json``; the other live models use ``latest-<model>.json``.
 * The WOOF nest and the two EFAS river-discharge runs have no live feed:
 * each is a forecast archive that reaches the app only as showcase cases. The radar mosaics, the JMA nowcast and the
 * imagers are observations *and* live, each a rolling window.
 *
 * Every source of the registry (`registry.ts`, generated from
 * xuebuild/sources.py) is one, plus the two views the shell composes on
 * its own: the geostationary mosaic and NASA GIBS's daily imagery. */
export type ForecastModelId = RegistrySourceId | ShellViewId;

type RegistrySourceId = keyof typeof REGISTRY.sources;
type ShellViewId = "geo" | "gibs";

interface ForecastModelInfo {
  id: ForecastModelId;
  /** Display label and the manifest/pointer ``model`` string. */
  label: string;
  /** The manifest/pointer ``product`` string. */
  product: string;
  /** Mutable live pointer filename at the data root, absent for a dataset
   * with no live feed — a mosaic, or an archive reached only through its
   * showcase cases, which the model switch and the model paths never offer
   * (`FORECAST_MODEL_IDS`). On an observation dataset the pointer follows a
   * rolling window: the run is the window's first hour and moves on every
   * hour, and the manifest it names is rebuilt every few minutes into a
   * round of its own (`<model>.<run>/<HHMM>/manifest.json`), so what says
   * "new" is the manifest's crc, not the run id. */
  latestFilename?: string;
  /** True when the dataset is observations rather than a forecast. It has no
   * run cycle and no lead time — its `runTime` is when the series starts and
   * a frame's offset is time elapsed since — so the viewer labels it as
   * such (mirrors `SourceSpec.observation` in xue/sources.py). */
  observation?: boolean;
  /** True on an observation dataset whose frames are stamped at a valid time
   * ahead of the clock: a model driven by an observation and valid when that
   * observation arrives — OVATION's grid is valid when the solar wind seen at
   * L1 reaches the Earth, about an hour after it was measured. The newest
   * frames are the near future, so the viewer calls them a nowcast and marks
   * where now falls on the track. */
  leadsClock?: boolean;
  /** The bundles a complete run of the dataset must ship — what a live
   * manifest is refused without: the tmp2m/prate pair on a forecast, the
   * reflectivity on a radar mosaic (mirrors `SourceSpec.core_bundle_ids`).
   * Absent means the forecast pair, `FORECAST_VARIABLE_IDS`. */
  coreBundles?: readonly string[];
  /** The layer the dataset opens on when nothing asked for one — no
   * `?type=`, no tile pressed this session: the reflectivity on a radar
   * mosaic, whose precipitation rate is the derived product. Absent means
   * the app's default, precipitation. */
  defaultVariable?: ForecastBundleId;
  /** The fields the layer rail always carries a tile for, in rail order
   * (each shown only when the run ships it): the forecast core of
   * temperature, precipitation, wind and cloud, the reflectivity and rate
   * on a radar mosaic. Every other field is reached through the rail's
   * MORE sheet and takes a tile of its own only while on screen. Absent
   * means `FORECAST_RAIL_CORE`. */
  railCore?: readonly ForecastBundleId[];
  /** The level row's code for the model's own field where the run also
   * publishes an ensemble's statistics of it but the field itself is a
   * single forecast, not the ensemble's centre: ECMWF's HRES fields beside
   * the IFS ENS spreads, `HRES`. Absent means the field is the centre — a
   * mean beside a spread, a median among percentiles — as on an ensemble
   * source (`variables.ts::statisticMembers`). */
  forecastCentre?: string;
  /** The part of the world a regional model covers, as [west, south, east,
   * north] in degrees: where the camera goes when the model is opened on a
   * view that shows none of it. A global model has none. */
  region?: readonly [number, number, number, number];
  /** The model's own grid on its map projection, for a model some of whose
   * runs the encoder resampled onto a regular grid (`domain.ts`): the
   * renderers clip to it, since the rectangle around a conic footprint
   * holds corners the model never forecast. */
  domain?: LambertDomain;
  /** For a geostationary imager, its sub-satellite longitude in degrees
   * east, 0–360: where the mosaic (`mosaic.ts`) draws the seam between it
   * and its neighbours. */
  subLongitude?: number;
  /** For an observation window, the step between its frames in seconds
   * (mirrors `SourceSpec.cadence_seconds`): what says which member of a
   * mosaic drives the timeline. */
  cadenceSeconds?: number;
  /** A mosaic is not a dataset but a view over several: it has no pointer
   * and no manifest of its own, and opens the published run of each member
   * that answers. */
  mosaic?: boolean;
  /** The datasets a mosaic composes, each clipped to its own band. */
  members?: readonly ForecastModelId[];
  /** Imagery served whole by someone else (NASA GIBS's daily pictures):
   * no pointer, no manifest, no bundles. The shell gives it a day axis of
   * its own and draws the picture as a raster layer (`gibs.ts`). */
  imagery?: boolean;
}

/** What the shell knows about a dataset that the registry does not: the
 * chart knowledge (which tiles the rail opens on, where the camera goes,
 * the seam of a disk, a mosaic's members). The identity — label, product,
 * pointer, observation flag, core bundles, cadence — is the registry's
 * (`modelFromRegistry`); the two views that are no source carry their own. */
type ModelChart = Omit<
  ForecastModelInfo,
  "id" | "label" | "product" | "latestFilename" | "observation" | "coreBundles" | "cadenceSeconds"
>;

/** The rail's core tiles on a forecast model (`ForecastModelInfo.railCore`). */
const FORECAST_RAIL_CORE: readonly ForecastBundleId[] = ["tmp2m", "prate", "wind10m", "tcdc"];

/** The chart knowledge of every dataset, in the model switch's table order
 * (`Object.keys(FORECAST_MODELS)` is what the metrics and compare pages
 * order by). A registry source missing here fails the type check. */
const MODEL_CHARTS: { [Id in RegistrySourceId]: ModelChart } & { [Id in ShellViewId]: ForecastModelInfo } = {
  gfs: {},
  // GFS surface flux on the native ~13 km grid; the only source that ships
  // the dswrf solar-radiation bundle, which takes the cloud's place among
  // its core tiles: it publishes exactly four fields.
  sflux: {
    railCore: ["tmp2m", "prate", "wind10m", "dswrf"],
  },
  // The IFS HRES fields, with the IFS ENS spreads of the sea-level
  // pressure, the 500 hPa height and the 850 hPa temperature and the
  // ensemble's 24-hour precipitation probabilities (every 12 hours from
  // F024) beside them: the spreads are not of the field they sit with.
  ecmwf: {
    forecastCentre: "HRES",
  },
  // The same IFS cycle's records on the model's full 0.1° regular grid
  // (3600 × 1801, the ifshres grid), from ECMWF's 0p1 open data: the
  // ecmwf bundle set, pressure levels included, landing two hours later.
  ifs: {},
  // ECMWF's data-driven model, AIFS Single, from the same open data service
  // on the same 0.25° grid: six-hourly to 360 hours from every cycle.
  aifs: {},
  // ECMWF's operational IFS HRES on its native ~9 km grid, resampled to
  // 0.1° by Open-Meteo's forwarding of the centre's real-time archive:
  // surface fields only, hourly to F090 and out to F360, from the 00Z and
  // 12Z cycles alone.
  ifshres: {},
  // NOAA CFSv2, the coupled seasonal model: one nine-month forecast from
  // the 00Z and 12Z cycles, six-hourly on the model's own T126 Gaussian
  // grid. Its axis is the long one: 1092 frames (F6 to F6552) over 39 weeks, which the
  // track reads in months rather than in days (`timeline.ts`). Surface
  // fields only, so the rail opens on the medium-range core with the sea
  // surface beside it rather than the cloud.
  cfs: {
    railCore: ["tmp2m", "prate", "wind10m", "tmpsfc"],
  },
  // NOAA HRRR, 3 km over the contiguous United States, a new cycle every
  // hour. Older runs and published cases are resampled off its Lambert
  // conformal grid onto a 0.03° rectangle, and only those need `domain`.
  hrrr: {
    region: [-134.1, 21.12, -60.9, 52.62],
    domain: HRRR_DOMAIN,
  },
  // NOAA RRFS, over the footprint of HRRR's CONUS grid, hourly to F84 from the
  // 00/06/12/18Z cycles, with the smoke and dust it carries inline. Its bundles
  // are on the model's own grid, so nothing needs clipping.
  rrfs: {
    railCore: ["tmp2m", "prate", "wind10m", "smokesfc"],
    region: [-134.1, 21.12, -60.9, 52.62],
  },
  // WOOF-NAM by Recast, a GPU port of the retired NAM on NCEP grid 218:
  // 12 km Lambert conformal over North America, hourly to F84 from the
  // 00/06/12/18Z cycles, on the model's own grid, so nothing needs clipping.
  woofnam: {
    region: [-152.99, 12.12, -49.31, 61.35],
  },
  // DWD ICON-EU, the European nest of ICON at 0.0625°: a regional model
  // already on a regular latitude/longitude grid (1377 × 657 cells, centres
  // 23.5°W–62.5°E, 29.5°N–70.5°N), so the rectangle is the model's own
  // domain and nothing is clipped. Hourly to F078, three-hourly to F120.
  iconeu: {
    region: [-23.5, 29.5, 62.5, 70.5],
  },
  // Météo-France ARPEGE, the global model on its 0.25° grid: hourly to F048,
  // three-hourly to F102.
  arpege: {},
  // JMA GSM, the global spectral model on the 1.25° grid JMA exchanges
  // through WMO: six-hourly to F132, twelve-hourly to F264, from the 00Z
  // and 12Z cycles. The rail's core is the forecast trio and the synoptic
  // charts: the sea-level pressure and the 500 hPa height.
  gsm: {
    railCore: ["tmp2m", "prate", "wind10m", "prmsl", "hgt500"],
  },
  // CMA GRAPES GEPS, the China Meteorological Administration's global
  // ensemble, as WMO WIS2 carries it: no member, but the ensemble's
  // statistics — the median under each quantity's own id (the mean for the
  // 500 hPa height and the sea-level pressure), the quartiles and the
  // spreads beside it (the level row's statistic group), and the
  // probability of 24-hour precipitation past six thresholds (a family
  // tile of its own, from the 24th hour) — on the 0.25° grid without its
  // pole rows (1440 × 720). Six-hourly to F360 from the 00Z and 12Z
  // cycles. No wind components exist, only speeds, so the gust takes the
  // wind's tile.
  cmageps: {
    railCore: ["tmp2m", "prate", "apcp24gt1", "gust", "tcdc"],
  },
  // Recast WOOF: a WRF-ARW nest run at 500 m over Mount Fuji, hourly from
  // the first forecast hour (no analysis frame, as CFSv2 starts at F6).
  // Not a live feed: the run is a fixed archive published as showcase
  // cases alone (`/showcase/<id>`), so it has no pointer and no place in the
  // model switch or a path of its own; a case loads its manifest by path.
  // The whole 79 × 61 grid lies inside the model domain, so unlike HRRR
  // nothing is clipped, and a case frames its own region, so no `region`.
  // Opens on the skin temperature, where the mountain's own relief shows.
  // Its cloud water volume (`cloud3d`) is no rail field: it is drawn over
  // the field from the overlay section's volume switch (`?volume=`).
  woof: {
    defaultVariable: "tmpsfc",
    railCore: ["tmpsfc", "tmp2m", "wind10m", "lcdc"],
  },
  // Copernicus EMS EFAS v5, the European Flood Awareness System: LISFLOOD
  // river discharge on a 1-arcmin (1/60°) regular grid over Europe, cell
  // centres from 25.24°W, 72.24°N to 50.24°E, 22.76°N (4530 × 2970), six-
  // hourly from +6 to +120 h. Like the WOOF nest it is cases only: no
  // pointer, no place in the model switch, a case loads its manifest by
  // path and frames its own crop of the grid. The `hres` run is the
  // forecast forced by the IFS HRES; `efaswb` is the water-balance run
  // forced by observations, the analysis the forecast starts from, on the
  // same grid and axis. Both open on the return-period class, the field a
  // flood map is read by, with the discharge and the static upstream area
  // beside it. A river is one cell wide, so all three draw without
  // smoothing (`VariableSpec.sampling`).
  efas: {
    defaultVariable: "disrp",
    railCore: ["disrp", "dis06", "upstream"],
    region: [-25.25, 22.75, 50.25, 72.25],
  },
  efaswb: {
    defaultVariable: "disrp",
    railCore: ["disrp", "dis06", "upstream"],
    region: [-25.25, 22.75, 50.25, 72.25],
  },
  // ECMWF ERA5 for the Copernicus Climate Change Service: the reanalysis,
  // hourly on the 0.25° grid, every frame an analysis. Cases only, like
  // EFAS: a window of up to 1440 hours named by its first hour, cropped to
  // the case, with the 2 m temperature and dew point, the 10 m wind and
  // the hourly gust maximum. No pointer, no place in the model switch.
  era5: {
    railCore: ["tmp2m", "wind10m", "gust", "dpt2m"],
  },
  // The CAMS global aerosol analyses (ECMWF for the Copernicus Atmosphere
  // Monitoring Service): GEFS-Aerosols' total and organic optical depth
  // and surface PM2.5, three-hourly on the 0.4° grid, each frame a cycle's
  // analysis or a short step of it. Cases only, like ERA5: a window of up
  // to 1440 hours named by its first hour.
  cams: {
    defaultVariable: "aod",
    railCore: ["aod", "pm25"],
  },
  // NOAA GEFS-Aerosols, the global aerosol member of the GEFS: aerosol
  // optical depth at 550 nm for the whole column and by species, and the
  // surface PM2.5 / PM10 concentrations, on the GFS's 0.25° grid,
  // three-hourly to F120 from every cycle. No temperature and no
  // precipitation: the run's core is the total optical depth, and the rail
  // carries the two family tiles (optical depth, particulate matter) whose
  // species and size cuts are the sheet's chips.
  gefsaero: {
    defaultVariable: "aod",
    railCore: ["aod", "pm25"],
  },
  // The CMA's CMA-CW v1.0/DUST sand-and-dust forecast, the WMO SDS-WAS Asian
  // Center's model, as WMO WIS2 carries it: a regional model on a regular
  // 0.15° grid (835 × 301 cells, centres 25.0°E–150.1°E, 15.0°N–60.0°N)
  // over East and Central Asia, so like ICON-EU the rectangle is its own
  // domain and nothing is clipped. Hourly to F072, three-hourly to F168,
  // from the 00Z and 12Z cycles. Two fields: the surface dust
  // concentration, its core and the field it opens on, and the dust
  // optical depth, a variant of the optical depth family.
  cmadust: {
    defaultVariable: "dustsfc",
    railCore: ["dustsfc", "aod"],
    region: [25.0, 15.0, 150.1, 60.0],
  },
  // FMI's SILAM v6.1 global air-quality forecast, on its own regular 0.2°
  // grid (1800 × 897 cells, centres 180°W–179.8°E, 89.6°S–89.6°N). Hourly
  // from F001 to F072, then three-hourly to F120, from the 00Z cycle; every
  // value the mean over the hour ending at its time, so there is no
  // analysis frame. Total PM2.5 and PM10 on the GEFS-Aerosols identities:
  // PM2.5 is the core and the field it opens on, PM10 its family's other
  // member.
  silam: {
    defaultVariable: "pm25",
    railCore: ["pm25"],
  },
  // CMA weather radar level-3 mosaic composite reflectivity: the national
  // composite every six minutes on the data portal's plate carrée tile grid
  // (0.0439°, 67.5°E–146.25°E and 11.25°N–56.25°N), read by the encoder out
  // of a daily Zarr archive of the mosaics. Observations and live, like
  // MRMS: a rolling window of the last two to three hours, some forty
  // minutes behind real time (the portal publishes late and the archive
  // syncs every twenty minutes). The region is where the camera goes when
  // it is opened from elsewhere. The id was `radar` while the source was
  // cases only; the manifest identity CMA-RADAR is unchanged. Not in the
  // model sheet: it is reached through its path (`/cma`) and showcase cases.
  cma: {
    defaultVariable: "cref",
    railCore: ["cref"],
    region: [67.5, 11.25, 146.25, 56.25],
  },
  // NOAA MRMS, the national radar mosaic over the contiguous United States:
  // composite reflectivity and precipitation rate every two minutes on a
  // regular grid the encoder thins to 0.02°. Observations, and the one
  // dataset that is observations *and* live: the pointer names a rolling
  // window of the last three to four hours, rebuilt every five minutes.
  // The region is where the camera goes when it is opened from elsewhere.
  mrms: {
    defaultVariable: "cref",
    railCore: ["cref", "prate"],
    region: [-130, 20, -60, 55],
  },
  // The same NOAA mosaic's 3D reflectivity: 33 constant-altitude levels
  // (0.5 to 19 km above mean sea level) of one ten-minute scan each, in
  // one `refl3d` bundle thinned to 0.05°, drawn by the volume layer
  // (volume.ts) on the plane and on the globe. Not in the model sheet: it
  // is reached through showcase cases (and its path, `/mrms3d`).
  mrms3d: {
    defaultVariable: "refl3d",
    railCore: ["refl3d"],
    region: [-130, 20, -60, 55],
  },
  // JMA 高解像度降水ナウキャスト, the Japan Meteorological Agency's
  // precipitation nowcast analysis: precipitation intensity classes every
  // five minutes, decoded by the encoder from the agency's map tiles onto
  // a 0.005° grid over the radar coverage envelope. Not a reflectivity —
  // the agency publishes rate classes — so it ships `prate` alone, at each
  // class's representative rate, and opens on it. Observations and live,
  // like MRMS: a rolling window of the last two to three hours.
  jma: {
    defaultVariable: "prate",
    railCore: ["prate"],
    region: [121, 20.5, 149, 45.5],
  },
  // The Hong Kong Observatory's gridded rainfall nowcast over the Pearl
  // River Delta: the newest issue's four half-hourly accumulations, ending
  // 30 to 120 minutes after it, as mean rates under `prate` on a 0.019° x
  // 0.018° grid. A window is one issue, every frame of it ahead of the
  // clock, so it is read as a nowcast; a new issue every twelve minutes or
  // so replaces it.
  hkonowcast: {
    leadsClock: true,
    defaultVariable: "prate",
    railCore: ["prate"],
    region: [112.94, 21.32, 115.3, 23.5],
  },
  // The Central Weather Administration's composite reflectivity of Taiwan's
  // seven radars: one mosaic every ten minutes on the agency's 0.0125° grid
  // (921 × 881 cells, centres 115.0081°E–126.5081°E, 17.9982°N–28.9982°N
  // once moved from TWD67 onto WGS84). Observations and live, like MRMS: a
  // rolling three-hour window read from the agency's two-week history.
  cwa: {
    defaultVariable: "cref",
    railCore: ["cref"],
    region: [115.0, 17.99, 126.52, 29.01],
  },
  // Himawari-9, the JMA geostationary imager at 140.7°E, as NOAA
  // redistributes it: the 10.4 µm infrared window as brightness
  // temperature, one full-disk scan every ten minutes, warped by the
  // encoder from the geostationary view onto a 0.04° grid over the useful
  // disk. The source is named by its orbital slot, not the spacecraft —
  // the file's `band` block carries that — so a successor changes nothing
  // here. Observations and live, like MRMS: a rolling window of the last
  // five to six hours, some fifteen to twenty minutes behind real time.
  // The region runs past the antimeridian (200.7°E), which `domain.ts` and
  // `tiles.ts` take in the grid's own copy of the world.
  himawari: {
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
    region: [80.7, -60, 200.7, 60],
    subLongitude: 140.7,
  },
  // The same imager over Japan alone, 24–46°N, 122–148°E at 0.01° (about
  // 1.1 km): the encoder fetches only the disk's tiles that reach the box
  // and warps them onto a grid four times finer than the disk's, where the
  // visible bands' 0.5–1 km sampling shows. A regional dataset beside the
  // disk, as HRRR is beside GFS: a plain latitude/longitude box, so no
  // `domain` clip, and not a member of the `geo` mosaic, whose members
  // split the world into longitude bands rather than nest. Publishes the
  // infrared window, the Dust RGB and the true colour, no dust
  // confidence.
  himawarijp: {
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "truecolor"],
    region: [122, 24, 148, 46],
    subLongitude: 140.7,
  },
  // The two GOES-R imagers NOAA flies, read from NOAA's own buckets: the
  // same 10.4 µm window and the same Dust RGB as Himawari, one full-disk
  // scan every ten minutes, warped by the encoder onto a 0.04° grid over
  // each disk's useful extent. Named by the orbital slot (GOES-East at
  // 75.2°W is GOES-19 today, GOES-West at 137.0°W is GOES-18), never the
  // spacecraft, for the same reason as Himawari. GOES-West's region runs
  // past the antimeridian too — spelled 163…283 so it crosses 180 the
  // way Himawari's does, in the grid's own copy of the world.
  goeseast: {
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
    region: [-135.2, -60, -15.2, 60],
    subLongitude: 284.8,
  },
  goeswest: {
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
    region: [163, -60, 283, 60],
    subLongitude: 223,
  },
  // The four disks as one picture (`mosaic.ts`): a view, not a dataset. It
  // opens whichever members' pointers answer, clips each to the longitudes
  // it sees least obliquely, and follows one timeline by valid time. A
  // member absent from the data root leaves the basemap between its
  // neighbours' disk edges rather than failing the view.
  geo: {
    id: "geo",
    label: "GEO MOSAIC",
    product: "geo-mosaic",
    observation: true,
    coreBundles: ["ir104"],
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "dustcf", "zhouye", "truecolor"],
    region: [-180, -60, 180, 60],
    mosaic: true,
    members: ["meteosat", "himawari", "goeswest", "goeseast"],
  },
  // NASA GIBS's daily corrected reflectance from the polar orbiters, true
  // colour and the fire false colour: one picture a UTC day, read straight
  // from GIBS's tile service. A dataset of its own beside the models and
  // the disks, though nothing of it is published here.
  gibs: {
    id: "gibs",
    label: "NASA GIBS",
    product: "gibs-daily",
    observation: true,
    imagery: true,
  },
  // Meteosat-12 (MTG-I1) at 0°, EUMETSAT's FCI imager, read from the
  // EUMETSAT Data Store: the same 10.4 µm window (FCI's 10.5 µm channel),
  // the same Dust RGB and true colour, warped onto a
  // 0.04° grid over the disk's useful extent. The source publishes the
  // hourly repeat cycle alone — the one EUMETSAT's data policy releases
  // under CC-BY-4.0 for redistribution — so its window is a day of hourly
  // frames rather than hours of ten-minute ones. Named by the slot (0° is
  // Meteosat-12 today), never the spacecraft, as the other disks are.
  meteosat: {
    defaultVariable: "ir104",
    railCore: ["ir104", "dustrgb", "truecolor"],
    region: [-60, -60, 60, 60],
    subLongitude: 0,
  },
  // NOAA SWPC's OVATION aurora probability: the chance, in percent, that
  // aurora is visible overhead, on a 1° global grid, one grid every five
  // minutes. Live like MRMS: a rolling window grown from a frame cache — the
  // live feed carries only the newest grid. Each grid is valid at its
  // ``Forecast Time``, the solar wind's arrival about an hour after L1 saw
  // it, so the window's newest frames lie ahead of the clock. Global, so no
  // region: the camera stays where the reader left it.
  aurora: {
    leadsClock: true,
    defaultVariable: "aurora",
    railCore: ["aurora"],
  },
};

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, at) => id === b[at]);
}

/** One source's entry: the registry's identity under the shell's chart.
 * `coreBundles` stays absent on the forecast pair, which is what absent
 * means (callers tell a forecast model apart by it). */
function modelFromRegistry(id: RegistrySourceId, chart: ModelChart): ForecastModelInfo {
  const source = REGISTRY.sources[id];
  return {
    id,
    label: source.label,
    product: source.product,
    ...(source.latestFilename === null ? {} : { latestFilename: source.latestFilename }),
    ...(source.observation ? { observation: true } : {}),
    ...(sameIds(source.coreBundleIds, FORECAST_VARIABLE_IDS) ? {} : { coreBundles: source.coreBundleIds }),
    ...(source.cadenceSeconds === null ? {} : { cadenceSeconds: source.cadenceSeconds }),
    ...chart,
  };
}

export const FORECAST_MODELS: Record<ForecastModelId, ForecastModelInfo> = Object.fromEntries(
  Object.entries(MODEL_CHARTS).map(([id, chart]) => [
    id,
    id in REGISTRY.sources
      ? modelFromRegistry(id as RegistrySourceId, chart as ModelChart)
      : (chart as ForecastModelInfo),
  ]),
) as Record<ForecastModelId, ForecastModelInfo>;

/** The ids the table above ships with: a case never replaces one. */
const BUILT_IN_MODEL_IDS: ReadonlySet<string> = new Set(Object.keys(FORECAST_MODELS));

/** What a showcase row says about a dataset this build has no entry for. */
export interface CaseDataset {
  id: string;
  label: string;
  product: string;
  defaultVariable: ForecastBundleId;
  variables: readonly ForecastBundleId[];
  /** The cells' extent, [west, south, east, north]. */
  dataBbox: readonly [number, number, number, number];
}

/** Admit a dataset a showcase case names that this build has no entry for,
 * as a case-only one (no pointer, absent from the switch and the model paths), so
 * the case plays like any other and its fields draw generically: the
 * catalog row says everything a case needs from the table. Returns its id.
 * Throws when the id is not a slug, belongs to a built-in dataset, or was
 * admitted before with another label or product, and when the label is
 * already another dataset's: a manifest names its dataset by the label
 * (`modelForManifestString`), so two entries may never share one. */
export function registerCaseDataset(dataset: CaseDataset): ForecastModelId {
  const { id, label, product } = dataset;
  if (!/^[a-z][a-z0-9]*$/.test(id)) throw new Error(`case dataset id ${id} is not a slug`);
  if (BUILT_IN_MODEL_IDS.has(id)) throw new Error(`case dataset ${id} collides with a built-in dataset`);
  const table = FORECAST_MODELS as Record<string, ForecastModelInfo>;
  const admitted = table[id];
  if (admitted) {
    if (admitted.label !== label || admitted.product !== product) {
      throw new Error(`case dataset ${id} was admitted as ${admitted.label} ${admitted.product}`);
    }
    return admitted.id;
  }
  const owner = modelForManifestString(label);
  if (owner) throw new Error(`case dataset ${id} reuses the label of ${owner.id}`);
  const [west, south, east, north] = dataset.dataBbox;
  // A grid around the whole globe has nowhere to send the camera to.
  const global = east - west >= 359;
  table[id] = {
    id: id as ForecastModelId,
    label,
    product,
    coreBundles: [],
    defaultVariable: dataset.defaultVariable,
    railCore: [...dataset.variables],
    ...(global ? {} : { region: [west, south, east, north] as const }),
  };
  return id as ForecastModelId;
}

/** The layer a dataset opens on when nothing asked for one. */
export function modelDefaultVariable(model: ForecastModelId, fallback: ForecastBundleId): ForecastBundleId {
  return FORECAST_MODELS[model].defaultVariable ?? fallback;
}

/** The fields the rail always carries a tile for on a dataset. */
export function modelRailCore(model: ForecastModelId): readonly ForecastBundleId[] {
  return FORECAST_MODELS[model].railCore ?? FORECAST_RAIL_CORE;
}

/** True when a dataset is observations, not a forecast. */
export function isObservationModel(model: ForecastModelId): boolean {
  return FORECAST_MODELS[model].observation === true;
}

/** True when a dataset's frames run ahead of the clock (`leadsClock`). */
export function isNowcastModel(model: ForecastModelId): boolean {
  return FORECAST_MODELS[model].leadsClock === true;
}

/** True when a dataset is reached through its showcase cases alone: no
 * live pointer to poll and no members to open in its place. The switch
 * and the model paths never offer it; a case loads its manifest by path. */
export function isCaseOnlyModel(model: ForecastModelId): boolean {
  const info = FORECAST_MODELS[model];
  return info.latestFilename === undefined && info.mosaic !== true && info.imagery !== true;
}

/** The datasets this build offers: `VITE_SOURCES`, comma-separated ids, for
 * a deployment that publishes only some of them; empty offers every one. */
// `?.`: Playwright specs import this module outside Vite, where `env` is unset.
const SERVED_MODELS: ReadonlySet<string> | null = (() => {
  const ids = (import.meta.env?.VITE_SOURCES ?? "")
    .split(",")
    .map((id: string) => id.trim())
    .filter((id: string) => id !== "");
  return ids.length > 0 ? new Set(ids) : null;
})();

/** True when the model switch and a model path offer this dataset. */
export function isServedModel(model: ForecastModelId): boolean {
  return SERVED_MODELS === null || SERVED_MODELS.has(model);
}

/** The datasets with a live view of their own, what `?model=` opens:
 * served, and not reached through cases alone. `served` is the build's own
 * answer in the page and the build tooling's (which reads `VITE_SOURCES`
 * itself) when the pages are emitted. */
export function liveModelIds(served: (model: ForecastModelId) => boolean = isServedModel): ForecastModelId[] {
  return FORECAST_MODEL_IDS.filter((id) => served(id) && !isCaseOnlyModel(id));
}

/** The live datasets with a page at their path (`/<id>`, `modelpaths.ts`):
 * every one but `NO_PAGE_MODEL_IDS`, which stay on `/?model=<id>`. */
export function pageModelIds(served: (model: ForecastModelId) => boolean = isServedModel): ForecastModelId[] {
  return liveModelIds(served).filter(hasModelPage);
}

/** The members of a mosaic this build knows, in the mosaic's order; a
 * member id the table lacks (a dataset this shell predates) is skipped the
 * way a member whose pointer is missing is. */
export function mosaicMembers(model: ForecastModelId): ForecastModelInfo[] {
  const info = FORECAST_MODELS[model];
  if (!info.mosaic || !info.members) return [];
  const members: ForecastModelInfo[] = [];
  for (const id of info.members) {
    const member = (FORECAST_MODELS as Record<string, ForecastModelInfo | undefined>)[id];
    if (member && !member.mosaic && member.latestFilename !== undefined) members.push(member);
  }
  return members;
}

export function modelForManifestString(model: unknown): ForecastModelInfo | null {
  for (const info of Object.values(FORECAST_MODELS)) {
    if (info.label === model) return info;
  }
  return null;
}
