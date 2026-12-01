import type { ViewportBounds } from "../render/tiles";
import { checkBundleMetadataV3 } from "../schema/generated/bundle-metadata";
import { checkRunManifest } from "../schema/generated/manifest";
import { t } from "../ui/i18n/i18n";
import { HRRR_DOMAIN, type LambertDomain } from "./domain";
import { fetchImmutable } from "./fetchimmutable";
// Type-only: both modules import this one at runtime.
import { gridMapFor, type LambertGrid, parseGrid, type RegularGrid } from "./gridmap";
import { FORECAST_MODEL_IDS, hasModelPage } from "./modelpaths";
import { REGISTRY } from "./registry";

type ForecastVariableId = "tmp2m" | "prate";
const FORECAST_VARIABLE_IDS: readonly ForecastVariableId[] = ["tmp2m", "prate"];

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

/** The datasets in the model switch's order (`modelpaths.ts`, which
 * `i18n.ts` reads without this module's graph). */
export { FORECAST_MODEL_IDS };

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

function modelForManifestString(model: unknown): ForecastModelInfo | null {
  for (const info of Object.values(FORECAST_MODELS)) {
    if (info.label === model) return info;
  }
  return null;
}

/** The isobaric surfaces every isobaric family is registered on, in hPa,
 * from the ground up, in the encoders' `variableId` order (the registry's
 * `ISOBARIC_LEVELS_HPA`). One bundle per level —
 * container v2 orders chunks group -> tile -> variable, so packing the levels
 * together would make a viewport pull every level to read one. */
export const ISOBARIC_LEVELS = REGISTRY.isobaricLevels;
export type IsobaricLevel = (typeof ISOBARIC_LEVELS)[number];

/** The surfaces the clear-air turbulence is published on, from the ground
 * up: the jet levels, where cruising aircraft meet it. The encoders derive
 * it from the wind and height on neighbouring published levels, so it
 * exists nowhere else (xuebuild/variables.py registers it on these three). */
export const CAT_LEVELS = REGISTRY.catLevels satisfies readonly IsobaricLevel[];
export type CatLevel = (typeof CAT_LEVELS)[number];

/** The surfaces the relative vorticity is published on, from the ground
 * up (xuebuild/variables.py registers it on these four). */
export const RELV_LEVELS = REGISTRY.relvLevels satisfies readonly IsobaricLevel[];
export type RelvLevel = (typeof RELV_LEVELS)[number];

/** The surfaces above 100 hPa, from the ground up, that some families are
 * registered on and some sources publish (the registry's
 * `STRATOSPHERE_LEVELS_HPA`). Unlike `ISOBARIC_LEVELS` they are not every
 * family's: which family has them is the registry's to say
 * (`registeredLevels`). */
export const STRATOSPHERE_LEVELS = REGISTRY.stratosphereLevels;
export type StratosphereLevel = (typeof STRATOSPHERE_LEVELS)[number];

/** Any isobaric surface a family can be registered on. */
export type PressureLevel = IsobaricLevel | StratosphereLevel;

/** The isobaric surfaces one family is registered on, from the ground up:
 * every one of `ISOBARIC_LEVELS`, then those of `STRATOSPHERE_LEVELS` the
 * registry holds the family's variable or bundle on (`hgt70`, `wind70`). */
export function registeredLevels(family: string): readonly PressureLevel[] {
  const above = STRATOSPHERE_LEVELS.filter(
    (level) => `${family}${level}` in REGISTRY.variables || `${family}${level}` in REGISTRY.bundles,
  );
  return above.length === 0 ? ISOBARIC_LEVELS : [...ISOBARIC_LEVELS, ...above];
}

/** The pressure family: mean sea level pressure and geopotential height on
 * the isobaric surfaces. What the viewer draws from them is contours; see
 * pressure.ts. */
export type PressureBundleId = "prmsl" | `hgt${PressureLevel}`;

/** The filled isobaric scalars: temperature, relative humidity, specific
 * humidity, vertical velocity and θe on the same surfaces, and the
 * clear-air turbulence on the jet levels (levels.ts). */
export type IsobaricScalarBundleId =
  | `tmp${PressureLevel}`
  | `rh${IsobaricLevel}`
  | `spfh${IsobaricLevel}`
  | `vvel${IsobaricLevel}`
  | `thetae${IsobaricLevel}`
  | `cat${CatLevel}`
  | `relv${RelvLevel}`;

/** The two-variable bundles: a u/v pair the viewer draws as a magnitude field
 * with optional particles — the 10 m wind, the 100 m wind (the turbine hub
 * height, the same parameters on surface type 103 value 100), the wind on
 * each isobaric surface, and the water vapour flux the encoder derives
 * there. */
type VectorBundleId = BundleOfKind<"vector">;

type RegistryBundles = typeof REGISTRY.bundles;
/** The registry's bundles of one kind, as a literal union of their ids. */
type BundleOfKind<Kind extends string> = {
  [Id in keyof RegistryBundles]: RegistryBundles[Id]["kind"] extends Kind ? Id : never;
}[keyof RegistryBundles];

/** The three-variable bundles: a colour composite a producer derived from
 * several satellite channels, whose variables are the three guns the viewer
 * draws straight as red, green and blue (the classic Dust RGB; the true
 * colour picture, from the visible bands by day and two infrared windows
 * by night). */
type CompositeBundleId = {
  [Id in BundleOfKind<"composite">]: RegistryBundles[Id]["members"] extends readonly [string, string, string]
    ? Id
    : never;
}[BundleOfKind<"composite">];

/** A bundle-level id in a manifest.
 *
 * Deliberately a plain string: the manifest is not a registry. What a bundle
 * *is* lives in the file, as the GRIB2 parameter block on each of its
 * variables (identity.ts); what the manifest carries is a name, admitted on
 * its shape alone (`isBundleVariableId`). A run may therefore publish a
 * bundle this shell has never heard of and still validate — it renders
 * generically rather than taking the whole manifest down with it.
 *
 * The ids the shell has chart knowledge about are `KnownBundleId`, and they
 * are a naming convention (`<family><level>`, `tmp2m`, `wind10m`), not a
 * closed set. */
export type ForecastBundleId = string;

/** The bundle ids this shell draws with a palette, legend and ceiling of
 * its own. Used for typing the chart registries, never for admission. */
export type KnownBundleId =
  | ForecastVariableId
  | "dswrf"
  | "cref"
  | "orog"
  | "ptypeec"
  | "aurora"
  | "cloud3d"
  | SurfaceDiagnosticId
  | OceanId
  | SoilId
  | SatelliteId
  | AerosolId
  | DustId
  | SmokeDustId
  | HydrologyId
  | EnsembleId
  | PressureBundleId
  | IsobaricScalarBundleId
  | VectorBundleId;

/** The surface diagnostics — wind gust, cloud cover (the total and the
 * three layers), surface-based CAPE and its twin convective inhibition,
 * visibility, 2 m dew point and 2 m apparent temperature, precipitable
 * water, planetary boundary layer height and the categorical precipitation
 * type — single layers like `dswrf`, in the registry's own order
 * (`xuebuild/quantize.py::SURFACE_VARIABLE_IDS`). */
export const SURFACE_DIAGNOSTIC_IDS = REGISTRY.families.surface;
type SurfaceDiagnosticId = (typeof SURFACE_DIAGNOSTIC_IDS)[number];

/** The ocean set — the surface (skin) temperature, which is the SST over
 * water, sea ice cover and thickness, and the GFS-Wave significant wave
 * height, primary wave period and direction, and the same three for the
 * wind sea and the first swell partition — single layers, the registry's
 * ocean set. The components of the `wave`, `windwave` and `swell` vector
 * bundles the encoders derive from each height and direction are
 * `WAVE_COMPONENT_IDS`, `WINDWAVE_COMPONENT_IDS`, `SWELL_COMPONENT_IDS`. */
export const OCEAN_IDS = REGISTRY.families.ocean;
type OceanId = (typeof OCEAN_IDS)[number];

/** The soil set — the land surface model's soil temperature and total
 * volumetric water content, layer by layer from the surface down. The id is
 * the layer's index, not its depth: GFS's Noah layers and the IFS's HTESSEL
 * layers are cut at different depths and share the ids (docs/sources.md). */
export const SOIL_IDS = REGISTRY.families.soil;
type SoilId = (typeof SOIL_IDS)[number];

/** The satellite bundles — brightness temperature in the 10.4 µm infrared
 * window, one bundle per channel, named by nominal wavelength and
 * instrument-neutral (AHI band 13 and ABI channel 13 are both `ir104`; the
 * file's `band` block says which), the 3.9 µm shortwave window the fire
 * pixels show in (`ir039`, one more channel of the same kind), the Dust RGB composite a producer
 * derives from four infrared channels (`dustrgb`, a `CompositeBundleId`),
 * the two dust confidences the same producer derives from five
 * (`dustcf`, the DEBRA factor, and `zhouye`, the same chain held to the
 * day's level through the night: each one scalar in 0–1, painted with a
 * ramp like a channel, not a composite), and the true colour picture the
 * encoder composes from the visible bands by day and the 3.9 and 10.4 µm
 * windows by night (`truecolor`, another `CompositeBundleId`; every
 * satellite source publishes it). The rail's satellite list, chart
 * knowledge: every id in it is a bundle of the registry. */
type SatelliteId = "ir104" | "ir039" | CompositeBundleId | "dustcf" | "zhouye";
export const SATELLITE_IDS: readonly SatelliteId[] = ["ir104", "ir039", "dustrgb", "dustcf", "zhouye", "truecolor"];

/** The aerosol set — the aerosol optical depth at 550 nm, for the whole
 * column and for each of five species, and the surface particulate matter
 * concentrations (PM2.5, PM10, and the dust part of PM10) — single layers
 * whose parameter block alone does not tell them apart: every optical
 * depth is one WMO parameter on the entire atmosphere, and the two PM10
 * fields one NCEP-local number on the ground, so each carries the
 * `aerosol` block beside its parameter (`BundleAerosol`), the species and
 * the size cut. */
export const AEROSOL_IDS = REGISTRY.families.aerosol;
type AerosolId = (typeof AEROSOL_IDS)[number];

/** The dust model's own field: the surface dust concentration of every
 * particle size (CMA-CW-DUST), the mass density (0,20,0) on the ground
 * with a dust `aerosol` block and no size cut. An aerosol like the set
 * above, but no GEFS-Aerosols field, so outside that set. */
type DustId = "dustsfc";
export const DUST_IDS: readonly DustId[] = ["dustsfc"];

/** RRFS-SD's fields, outside the GEFS-Aerosols set for the same reason. */
export const SMOKE_DUST_IDS = REGISTRY.families.smokeDust;
type SmokeDustId = (typeof SMOKE_DUST_IDS)[number];

/** The hydrology set — EFAS river discharge, the mean over each six-hour
 * step (`dis06`), the return-period class the encoder derives from it
 * against the EFAS thresholds (`disrp`), and the static upstream area of
 * each river cell (`upstream`) — single layers that exist only on river
 * cells: everything else is the codebook's no-data code. */
export const HYDROLOGY_IDS = REGISTRY.families.river;
type HydrologyId = (typeof HYDROLOGY_IDS)[number];

type RegistryVariables = typeof REGISTRY.variables;

/** The ensemble statistics published as bundles of their own — a
 * quantity's quartiles, the spread of the pressure family, the probability
 * of a precipitation total past a threshold: the registry's published
 * variables (the shell's copy lists no input-only one) whose entry carries
 * an `ensemble` block (`BundleEnsemble`), each a one-variable bundle under
 * its own id. An ensemble's centre (its median or mean) keeps the
 * quantity's own id and gets the block from the source, so it is not one
 * of these. */
type EnsembleId = {
  [Id in keyof RegistryVariables]: RegistryVariables[Id] extends { ensemble: object } ? Id : never;
}[keyof RegistryVariables];
export const ENSEMBLE_IDS: readonly EnsembleId[] = (
  Object.keys(REGISTRY.variables) as (keyof RegistryVariables)[]
).filter((id) => "ensemble" in REGISTRY.variables[id]) as EnsembleId[];

/** The `ensemble` block a registered variable carries, or null. */
export function registeredEnsemble(id: string): BundleEnsemble | null {
  return (REGISTRY.variables as Record<string, { ensemble?: BundleEnsemble }>)[id]?.ensemble ?? null;
}

/** A well-formed bundle/variable name: lowercase alphanumeric, starting with
 * a letter. This is the whole admission rule — a manifest is rejected for
 * naming a bundle badly, never for naming one this build does not know. */
export function isBundleVariableId(value: unknown): value is ForecastBundleId {
  return typeof value === "string" && /^[a-z][a-z0-9]*$/.test(value);
}

/** The component variables a vector bundle carries, both on one time axis. */
type VectorComponentId = RegistryBundles[VectorBundleId]["members"][number];

/** The component variables a composite bundle carries: the three guns of
 * the Dust RGB and the true colour picture, in the order the renderer
 * draws them. */
type CompositeComponentId = RegistryBundles[CompositeBundleId]["members"][number];

/** Data-level variable ids that can appear inside bundle metadata. A plain
 * string for the same reason `ForecastBundleId` is: a file names its own
 * variables, and the parameter block — not the name — says what they are. */
export type DataVariableId = string;

/** The data-level ids this shell knows by name (the v1/v2 fallback in
 * identity.ts, and the component pairs below). */
type KnownDataVariableId =
  | ForecastVariableId
  | "dswrf"
  | "cref"
  | SurfaceDiagnosticId
  | OceanId
  | SoilId
  | AerosolId
  | DustId
  | HydrologyId
  | PressureBundleId
  | IsobaricScalarBundleId
  | VectorComponentId
  | CompositeComponentId;

function perLevel<Prefix extends string>(prefix: Prefix): `${Prefix}${IsobaricLevel}`[] {
  return ISOBARIC_LEVELS.map((level) => `${prefix}${level}` as `${Prefix}${IsobaricLevel}`);
}

/** `perLevel` for a family the registry also has above 100 hPa. */
function perRegisteredLevel<Prefix extends "hgt" | "tmp" | "wind">(prefix: Prefix): `${Prefix}${PressureLevel}`[] {
  return registeredLevels(prefix).map((level) => `${prefix}${level}` as `${Prefix}${PressureLevel}`);
}

/** Every bundle id this shell has chart knowledge about, in the rail's
 * order (every scalar, then every vector — the order the encoders write).
 * This is what the layer rail and the level row are built from — *not* a
 * list a manifest is checked against. */
export const KNOWN_BUNDLE_IDS: readonly KnownBundleId[] = [
  "tmp2m",
  "prate",
  "dswrf",
  "cref",
  "orog",
  "ptypeec",
  "aurora",
  "cloud3d",
  ...SURFACE_DIAGNOSTIC_IDS,
  ...OCEAN_IDS,
  ...SOIL_IDS,
  ...SATELLITE_IDS,
  ...AEROSOL_IDS,
  ...DUST_IDS,
  ...SMOKE_DUST_IDS,
  ...HYDROLOGY_IDS,
  ...ENSEMBLE_IDS,
  "prmsl",
  ...perRegisteredLevel("hgt"),
  ...perRegisteredLevel("tmp"),
  ...perLevel("rh"),
  ...perLevel("spfh"),
  ...perLevel("vvel"),
  ...perLevel("thetae"),
  ...CAT_LEVELS.map((level) => `cat${level}` as const),
  ...RELV_LEVELS.map((level) => `relv${level}` as const),
  "wind10m",
  "wind80m",
  "wind100m",
  ...perRegisteredLevel("wind"),
  ...perLevel("qflux"),
  "wave",
  "windwave",
  "swell",
];
/** The registry's bundles of one kind, as id → members. */
function bundlesOfKind(kind: string): Record<string, readonly string[]> {
  return Object.fromEntries(
    Object.entries(REGISTRY.bundles)
      .filter(([, bundle]) => bundle.kind === kind)
      .map(([id, bundle]) => [id, bundle.members]),
  );
}

/** The u/v component pair of every vector bundle, u first. */
export const VECTOR_BUNDLES = bundlesOfKind("vector") as unknown as {
  readonly [Id in VectorBundleId]: RegistryBundles[Id]["members"];
};
export const WIND_COMPONENT_IDS: readonly KnownDataVariableId[] = VECTOR_BUNDLES.wind10m;
/** The wave vector's pair: the significant wave height laid along the
 * direction the waves travel, in metres, in the wind's u/v convention. */
export const WAVE_COMPONENT_IDS = VECTOR_BUNDLES.wave;
/** The same pair for the wind sea and for the first swell partition. */
export const WINDWAVE_COMPONENT_IDS = VECTOR_BUNDLES.windwave;
export const SWELL_COMPONENT_IDS = VECTOR_BUNDLES.swell;

/** Bundles drawn as a volume, by manifest id, with their level count: the
 * registry's volume kind. The count is what a tier is weighed by before
 * the bundle is opened; the levels themselves are read off its variables
 * (volume.ts). */
export const VOLUME_BUNDLE_LEVELS: ReadonlyMap<string, number> = new Map(
  Object.entries(bundlesOfKind("volume")).map(([id, members]) => [id, members.length]),
);

/** True when a bundle *named* by the convention carries a u/v pair rather
 * than one scalar. A guess from the id string, for use before the bundle is
 * open; an open session answers this from its variables' parameter blocks
 * instead (`VariableSession.vector`). */
export function isVectorBundle(id: ForecastBundleId): id is VectorBundleId {
  return id in VECTOR_BUNDLES;
}

/** The two components a conventionally named vector bundle carries, or null
 * for a scalar. Also a naming-convention guess; an open bundle names its own
 * components. */
export function vectorComponents(id: ForecastBundleId): readonly [VectorComponentId, VectorComponentId] | null {
  return isVectorBundle(id) ? VECTOR_BUNDLES[id] : null;
}

/** The three guns of every composite bundle, red, green, blue — the order
 * the encoders number them (1, 2, 3; 7, 8, 9) and the
 * renderer's RGB texture takes them in. */
export const COMPOSITE_BUNDLES = Object.fromEntries(
  Object.entries(bundlesOfKind("composite")).filter(([, members]) => members.length === 3),
) as unknown as { readonly [Id in CompositeBundleId]: RegistryBundles[Id]["members"] };

/** True when a bundle *named* by the convention carries three colour guns
 * rather than one scalar or a u/v pair. A guess from the id string like
 * `isVectorBundle`; an open session answers from its variables' parameter
 * and producer blocks instead (`VariableSession.composite`). */
export function isCompositeBundle(id: ForecastBundleId): id is CompositeBundleId {
  return id in COMPOSITE_BUNDLES;
}

/** The three components a conventionally named composite bundle carries,
 * or null for anything else. */
export function compositeComponents(
  id: ForecastBundleId,
): readonly [CompositeComponentId, CompositeComponentId, CompositeComponentId] | null {
  return isCompositeBundle(id) ? COMPOSITE_BUNDLES[id] : null;
}

export interface PosterDescriptor {
  path: string;
  width: number;
  height: number;
  byteLength: number;
  crc32: string;
  /** Bundle-shaped metadata scoped to this variable, with the POSTER grid
   * (half resolution) — enough to configure the WebGL layer and palette
   * before any bundle byte arrives. Parse with parseBundleMetadata(). */
  metadataJson: string;
}

/** One reduced-resolution rendition of a variable's bundle (HLS
 * STREAM-INF semantics). The bundle's own top-level path stays the
 * canonical full-resolution tier; variants are alternates the client may pick
 * by viewport need and network quality. */
export interface VariantDescriptor {
  width: number;
  height: number;
  /** Average bits per second needed to sustain 12 fps playback while
   * downloading the whole tier — the STREAM-INF BANDWIDTH analogue. */
  bandwidth: number;
  /** This tier as a Zarr store, when the build wrote one. */
  zarr?: ZarrDescriptor;
  /** This tier as a `.xue` container — `path`, `byteLength` and `crc32`
   * are one unit, present whole or absent whole. A tier ships the
   * container, the store, or both; the validator refuses neither. */
  path?: string;
  byteLength?: number;
  crc32?: string;
}

/** The `.xue` container of a bundle or a tier, once the validator has
 * established the entry carries one. */
interface ContainerDescriptor {
  path: string;
  byteLength: number;
  crc32: string;
}

/** The container fields of an entry, or null when it ships only its store. */
export function containerOf(entry: { path?: string; byteLength?: number; crc32?: string }): ContainerDescriptor | null {
  if (entry.path === undefined || entry.byteLength === undefined || entry.crc32 === undefined) return null;
  return { path: entry.path, byteLength: entry.byteLength, crc32: entry.crc32 };
}

/** What an entry weighs on the wire: the container's bytes, or the store's
 * on an entry that ships only the store. */
export function deliveryBytes(entry: { byteLength?: number; zarr?: ZarrDescriptor }): number {
  return entry.byteLength ?? entry.zarr?.byteLength ?? 0;
}

/** The same bundle as a Zarr v3 store (docs/zarr-profile.md): `path` is the
 * store's root directory (relative, `.zarr`), `byteLength` the bytes of what
 * this bundle reads in it (every object of a one-bundle store; its own
 * arrays and the coordinates they use in a shared `bundles[.<tier>].zarr`,
 * which every bundle of the tier names), and `crc32` the CRC-32 of its root
 * `zarr.json` — the one value a client appends as `?v=` to every object it
 * fetches from the store, the same on every entry naming a shared store.
 * Optional on a bundle and on each of its variants; a run that ships none is
 * complete without it. */
export interface ZarrStoreDescriptor {
  path: string;
  byteLength: number;
  crc32: string;
}

/** A rolling window's store cut along time (docs/zarr-profile.md,
 * "Segmented store"): `segments` are ordinary stores in ascending time order
 * whose axes concatenate into the bundle's, and `byteLength` is their sum.
 * A segment that has filled its clock span is published once and named by
 * every later round's manifest, so its URLs, `?v=` included, stay the same
 * from round to round and a viewer's HTTP cache keeps serving it. */
export interface SegmentedStoreDescriptor {
  byteLength: number;
  segments: ZarrStoreDescriptor[];
}

/** What a bundle's or a tier's `zarr` field holds: one store, or a window's
 * segments. */
export type ZarrDescriptor = ZarrStoreDescriptor | SegmentedStoreDescriptor;

/** The stores a descriptor is made of, in time order: the store itself, or
 * the segments. */
export function zarrSegments(descriptor: ZarrDescriptor): ZarrStoreDescriptor[] {
  return "segments" in descriptor ? descriptor.segments : [descriptor];
}

export interface VariableBundleDescriptor {
  variable: ForecastBundleId;
  /** The canonical full-resolution `.xue` container — one unit like a
   * tier's, and absent as a whole on a bundle that ships only its store. */
  path?: string;
  byteLength?: number;
  crc32?: string;
  /** Reduced-resolution renditions. */
  variants?: VariantDescriptor[];
  /** Tiny first-frame artifact for instant paint on variable switch. */
  poster?: PosterDescriptor;
  /** The bundle as a Zarr store, when the build derived one. */
  zarr?: ZarrDescriptor;
  /** The bundle as a series store (`docs/zarr-profile.md`, "Series store"):
   * one inner chunk is a cell's whole series, so a point read is one chunk.
   * Full-resolution only, and derived only for the bundles a pinned point
   * reads; absent everywhere else, where the map store's series path stands. */
  series?: ZarrStoreDescriptor;
}

/** What a run reads from another's (`borrowBundles`). */
export interface Borrowed {
  bundles: ForecastBundleId[];
  /** The lender's column store, to be read for those bundles alone. */
  columns?: ZarrStoreDescriptor;
}

export interface ForecastManifest {
  schemaVersion: 5;
  model: string;
  product: string;
  runTime: string;
  /** Last forecast hour of the run (120-hour and 240-hour runs both exist). */
  forecastHours: number;
  bundles: VariableBundleDescriptor[];
  /** The run's column store (docs/zarr-profile.md, "Column store"): every
   * level and frame of a cell in one chunk per array, read by a pinned point
   * in place of a store per bundle. It says itself which bundles it holds. */
  columns?: ZarrStoreDescriptor;
  /** Never on the wire, and dropped off it: which of `bundles` are another
   * run's, added in memory with them. */
  borrowed?: Borrowed;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("manifest node must be an object");
  }
  return value as Record<string, unknown>;
}

function timestamp(value: unknown, label: string): number {
  if (typeof value !== "string") throw new Error(`${label} timestamp missing`);
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error(`${label} timestamp invalid`);
  return result;
}

const BUNDLE_SUFFIX = ".xue";

/** The final path component of a shared store (docs/zarr-profile.md,
 * profile 2): `bundles.zarr`, or `bundles.<tier>.zarr` for a reduced
 * tier. Every bundle of one tier names the same store, so the path repeats
 * across entries by design. */
const SHARED_STORE_NAME = /^bundles(?:\.([a-z]+))?\.zarr$/;

/** Whether a map-store path names a shared store, wherever it sits (a run's
 * directory, a round's, a window segment's). `bundles.series.zarr` is not
 * one: a series store is always one bundle's. */
export function isSharedStorePath(path: string): boolean {
  const match = SHARED_STORE_NAME.exec(path.slice(path.lastIndexOf("/") + 1));
  return match !== null && match[1] !== "series";
}

/** `shared` admits a path that `isSharedStorePath` names even when another
 * entry already named it; every other artifact path is unique. */
function relativePath(
  value: unknown,
  suffix: string | string[],
  paths: Set<string>,
  label: string,
  shared = false,
): string {
  const suffixes = Array.isArray(suffix) ? suffix : [suffix];
  if (
    typeof value !== "string" ||
    !suffixes.some((candidate) => value.endsWith(candidate)) ||
    value.startsWith("/") ||
    value.startsWith("http:") ||
    value.startsWith("https:") ||
    value.split("/").includes("..")
  ) {
    throw new Error(`invalid ${label} path`);
  }
  if (shared && isSharedStorePath(value)) return value;
  if (paths.has(value)) throw new Error("duplicate bundle path");
  paths.add(value);
  return value;
}

function metadataJsonField(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`invalid ${label} metadata`);
  try {
    JSON.parse(value);
  } catch {
    throw new Error(`${label} metadata is not valid JSON`);
  }
  return value;
}

/** The `.xue` container fields of a bundle or a variant: `path`,
 * `byteLength` and `crc32` are one unit. Since the Zarr store the unit may
 * be absent as a whole — an entry names the container, the store, or both,
 * never neither — and a `path` that is present is still held to `.xue`. */
function validateContainerFields(entry: Record<string, unknown>, paths: Set<string>, label: string): void {
  if (entry.path === undefined) {
    if (entry.byteLength !== undefined || entry.crc32 !== undefined) {
      throw new Error(`${label} carries container fields without a path`);
    }
    if (entry.zarr === undefined) throw new Error(`${label} has neither a bundle path nor a zarr store`);
    return;
  }
  relativePath(entry.path, BUNDLE_SUFFIX, paths, label);
  if (typeof entry.byteLength !== "number" || !Number.isInteger(entry.byteLength) || entry.byteLength <= 0) {
    throw new Error(`invalid ${label} byteLength`);
  }
  if (typeof entry.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(entry.crc32)) {
    throw new Error(`invalid ${label} crc32`);
  }
}

function validateStoreFields(store: Record<string, unknown>): void {
  if (typeof store.byteLength !== "number" || !Number.isInteger(store.byteLength) || store.byteLength <= 0) {
    throw new Error("invalid zarr store byteLength");
  }
  if (typeof store.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(store.crc32)) {
    throw new Error("invalid zarr store crc32");
  }
}

/** A map store (`suffix` `.zarr`, which may be shared) or a series store
 * (`.series.zarr`, one bundle's own, never shared). */
function validateStoreDescriptor(input: unknown, paths: Set<string>, suffix: string): ZarrStoreDescriptor {
  const store = object(input);
  const map = suffix === ".zarr";
  relativePath(store.path, suffix, paths, map ? "zarr store" : "series store", map);
  validateStoreFields(store);
  return store as unknown as ZarrStoreDescriptor;
}

const COLUMN_STORE_NAME = "columns.zarr";

/** The run's column store: one store of its own, `<dir>/columns.zarr`. */
function validateColumnsDescriptor(input: unknown, paths: Set<string>): void {
  const store = validateStoreDescriptor(input, paths, ".zarr");
  if (store.path.slice(store.path.lastIndexOf("/") + 1) !== COLUMN_STORE_NAME)
    throw new Error("invalid column store path");
}

/** The most `..` components a segment's path may begin with: a round's
 * manifest sits two directories below the data root
 * (`<model>.<run>/<round>/`) and the segments under `<model>.segments/`
 * beside the runs, so two climb out of the round and no further. */
const SEGMENT_MAX_CLIMB = 2;

/** A segment's store path: a relative `.zarr` path that may climb out of
 * the manifest's directory with leading `..` components only, never one
 * after a named component. A shared segment is named by every bundle of its
 * tier, so it repeats across entries, but never within one segment list
 * (`own`). */
function segmentPath(value: unknown, paths: Set<string>, own: Set<string>): string {
  if (typeof value !== "string") throw new Error("invalid zarr segment path");
  const parts = value.split("/");
  let climb = 0;
  while (parts[climb] === "..") climb += 1;
  if (climb > SEGMENT_MAX_CLIMB) throw new Error("invalid zarr segment path");
  relativePath(parts.slice(climb).join("/"), ".zarr", new Set<string>(), "zarr segment");
  if (own.has(value)) throw new Error("duplicate bundle path");
  own.add(value);
  if (isSharedStorePath(value)) return value;
  if (paths.has(value)) throw new Error("duplicate bundle path");
  paths.add(value);
  return value;
}

/** A segmented store: no `path` or `crc32` of its own, a non-empty list of
 * segment stores, and a `byteLength` that is exactly their sum, which is
 * what the shell budgets the tier by. Time order is checked when the
 * segments are opened, since only their metadata carries the axis. */
function validateSegmentedDescriptor(store: Record<string, unknown>, paths: Set<string>): SegmentedStoreDescriptor {
  if (store.path !== undefined || store.crc32 !== undefined) {
    throw new Error("a segmented zarr store carries no path or crc32 of its own");
  }
  if (!Array.isArray(store.segments) || store.segments.length === 0) throw new Error("invalid zarr segment list");
  let sum = 0;
  const own = new Set<string>();
  for (const item of store.segments) {
    const segment = object(item);
    segmentPath(segment.path, paths, own);
    validateStoreFields(segment);
    sum += segment.byteLength as number;
  }
  if (typeof store.byteLength !== "number" || store.byteLength !== sum) {
    throw new Error("zarr segment byteLengths do not sum to the store's");
  }
  return store as unknown as SegmentedStoreDescriptor;
}

/** A bundle's or a tier's `zarr` field: one store, or segments. */
function validateZarrDescriptor(input: unknown, paths: Set<string>): ZarrDescriptor {
  const store = object(input);
  if (store.segments !== undefined) return validateSegmentedDescriptor(store, paths);
  return validateStoreDescriptor(store, paths, ".zarr");
}

function validateVariantDescriptor(input: unknown, paths: Set<string>): VariantDescriptor {
  const variant = object(input);
  validateContainerFields(variant, paths, "variant");
  for (const key of ["width", "height", "bandwidth"] as const) {
    if (typeof variant[key] !== "number" || !Number.isInteger(variant[key]) || (variant[key] as number) <= 0) {
      throw new Error(`invalid variant ${key}`);
    }
  }
  if (variant.zarr !== undefined) validateZarrDescriptor(variant.zarr, paths);
  return variant as unknown as VariantDescriptor;
}

function validatePosterDescriptor(input: unknown, paths: Set<string>): PosterDescriptor {
  const poster = object(input);
  relativePath(poster.path, ".poster.bin", paths, "poster");
  for (const key of ["width", "height", "byteLength"] as const) {
    if (typeof poster[key] !== "number" || !Number.isInteger(poster[key]) || (poster[key] as number) <= 0) {
      throw new Error(`invalid poster ${key}`);
    }
  }
  if (typeof poster.crc32 !== "string" || !/^[0-9a-f]{8}$/.test(poster.crc32)) {
    throw new Error("invalid poster crc32");
  }
  metadataJsonField(poster.metadataJson, "poster");
  return poster as unknown as PosterDescriptor;
}

interface ManifestValidationOptions {
  /** Whether the manifest must ship its dataset's core bundles
   * (`ForecastModelInfo.coreBundles`: the tmp2m and prate pair on a
   * forecast). True for a live run, which always covers every core
   * variable; false for a showcase case, which ships only the bundles its
   * event is about. */
  requireCoreVariables?: boolean;
}

export function validateManifest(
  input: unknown,
  expectedModel?: ForecastModelId,
  options: ManifestValidationOptions = {},
): ForecastManifest {
  const value = object(input);
  // The version gate first, so another version is refused as such; then
  // the shape (docs/schemas/manifest.schema.json); then what a schema
  // cannot say: the registered dataset, unique names and paths, the
  // container unit, segment sums and the core set.
  if (value.schemaVersion !== 5) throw new Error("unsupported manifest schema version");
  checkRunManifest(value, "manifest");
  const modelInfo = modelForManifestString(value.model);
  if (!modelInfo || value.product !== modelInfo.product) throw new Error("unsupported manifest product");
  if (expectedModel !== undefined && modelInfo.id !== expectedModel)
    throw new Error("manifest model does not match the request");
  // A year of lead time. The bound is a sanity check on a number the shell
  // sizes readouts from, not a statement about what a run may publish: it
  // was 384 while the deepest horizon was a 16-day medium-range run, and
  // the seasonal model reaches 6552 hours (39 weeks) in one run. Widening
  // it is a two-sided deploy — an old cached shell refuses the new range —
  // so the shell goes out before a run in it does.
  if (
    typeof value.forecastHours !== "number" ||
    !Number.isInteger(value.forecastHours) ||
    value.forecastHours <= 0 ||
    value.forecastHours > 8760
  ) {
    throw new Error("invalid manifest forecast range");
  }
  timestamp(value.runTime, "runTime");

  if (!Array.isArray(value.bundles) || value.bundles.length === 0) throw new Error("manifest has no bundle list");
  const variables: string[] = [];
  const paths = new Set<string>();
  for (const item of value.bundles) {
    const bundle = object(item);
    // Structural, not a registry lookup: a name this build has never seen is
    // a layer it renders generically, not a manifest it refuses. Order is
    // not constrained either — the rail has its own.
    if (!isBundleVariableId(bundle.variable)) throw new Error("malformed bundle variable name");
    if (variables.includes(bundle.variable)) throw new Error("manifest contains duplicate variable bundles");
    validateContainerFields(bundle, paths, "bundle");
    if (bundle.variants !== undefined) {
      if (!Array.isArray(bundle.variants) || bundle.variants.length === 0) {
        throw new Error("invalid bundle variant list");
      }
      for (const variant of bundle.variants) validateVariantDescriptor(variant, paths);
    }
    // A `video` block (the retired H.264 companion, docs/format.md) is
    // left unread: published runs and cases still carry it.
    if (bundle.poster !== undefined) {
      validatePosterDescriptor(bundle.poster, paths);
    }
    if (bundle.zarr !== undefined) {
      validateZarrDescriptor(bundle.zarr, paths);
    }
    if (bundle.series !== undefined) {
      validateStoreDescriptor(bundle.series, paths, ".series.zarr");
    }
    variables.push(bundle.variable);
  }
  if (value.columns !== undefined) validateColumnsDescriptor(value.columns, paths);
  // The shell's own field: on the wire it would name a store past every check
  // on a path above.
  delete (value as Record<string, unknown>).borrowed;
  if (options.requireCoreVariables ?? true) {
    for (const id of modelInfo.coreBundles ?? FORECAST_VARIABLE_IDS) {
      if (!variables.includes(id)) throw new Error(`manifest has no bundle for variable ${id}`);
    }
  }
  return value as unknown as ForecastManifest;
}

/** True when the manifest ships the given optional bundle (wind10m, dswrf). */
export function hasBundle(manifest: ForecastManifest, id: ForecastBundleId): boolean {
  return manifest.bundles.some((bundle) => bundle.variable === id);
}

/** True when the manifest ships the optional two-variable wind bundle. */
export function hasWindBundle(manifest: ForecastManifest): boolean {
  return hasBundle(manifest, "wind10m");
}

/** What the session asked for on the resolution ladder: let the viewport and
 * the connection decide (the default), or pin one end of it. `?res=` carries
 * this; see urlstate.ts. */
export type ResolutionPreference = "auto" | "half" | "full";

/** What one frame of a tier may cost in memory, for `pickBundleVariant`:
 * `cells` is the ceiling in grid cells per plane, `fullGrid` the canonical
 * tier's dimensions (the descriptor names those of every variant but not
 * of the bundle itself), and `visibleShare` the fraction of the grid the
 * view shows, in [0, 1] — a streaming session decodes only the viewport's
 * tiles, so what a frame costs on a zoomed-in view is that share of the
 * plane, though the plane itself is always allocated whole. */
export interface VariantBudget {
  cells: number;
  fullGrid: { width: number; height: number };
  visibleShare: number;
}

/** Tier selection (pure so it can be unit-tested): pick the reduced
 * rendition to load instead of the canonical full-resolution bundle, or null
 * to stay on full resolution.
 *
 * - A pinned `preference` short-circuits the heuristic: "full" never takes a
 *   variant, "half" always takes the smallest tier offered. A dataset that
 *   ships no variants at all (showcase cases) has only full resolution, so
 *   "half" gets it too rather than failing.
 * - On a constrained network the smallest tier always wins — the ladder
 *   exists exactly so those clients stop paying for pixels they cannot see.
 * - Otherwise pick the smallest tier that still covers `neededGridWidth`,
 *   the horizontal grid samples the current view can actually display
 *   across the whole world (world CSS width x devicePixelRatio); if no
 *   tier suffices, use full. A variant's width covers only the grid's own
 *   longitude span — 360° on a global grid, 70° on the MRMS mosaic — so
 *   the need is scaled to `longitudeSpan` before the comparison: a
 *   regional grid compared against the world's width would never take the
 *   half tier, however far out the view.
 * - Then, given a `budget`, the choice must also fit in memory: a tier
 *   costs `width × height × visibleShare` cells per plane, and one that
 *   costs more than `budget.cells` gives way to the largest rung that
 *   fits, or to the smallest rung when none does. The satellite sources
 *   are why: a 3000 × 3000 disk is nine million cells a plane, three
 *   planes a Dust RGB frame, and the view's pixel count alone would take
 *   the full tier at any zoom a phone can show — but zoomed in on a storm
 *   the view covers a sliver of the grid, the session decodes only that
 *   sliver's tiles, and the full tier is still the right answer. */
export function pickBundleVariant(
  variants: VariantDescriptor[] | undefined,
  neededGridWidth: number,
  constrained: boolean,
  preference: ResolutionPreference = "auto",
  longitudeSpan = 360,
  budget?: VariantBudget,
): VariantDescriptor | null {
  if (preference === "full") return null;
  if (!variants || variants.length === 0) return null;
  const sorted = [...variants].sort((a, b) => a.width - b.width);
  if (preference === "half" || constrained) return sorted[0] ?? null;
  const needed = (neededGridWidth * Math.min(360, Math.max(0, longitudeSpan))) / 360;
  const choice = sorted.find((variant) => variant.width >= needed) ?? null;
  if (!budget) return choice;
  const share = Math.min(1, Math.max(0, budget.visibleShare));
  const cost = (tier: VariantDescriptor | null): number =>
    (tier ? tier.width * tier.height : budget.fullGrid.width * budget.fullGrid.height) * share;
  if (cost(choice) <= budget.cells) return choice;
  // Only the rungs no wider than the choice are candidates: a wider one
  // was already more than the view could show.
  const candidates = choice ? sorted.filter((variant) => variant.width <= choice.width) : sorted;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const rung = candidates[index]!;
    if (cost(rung) <= budget.cells) return rung;
  }
  return sorted[0] ?? null;
}

/** Cells in a whole plane below which a grid counts as coarse: 512 × 512.
 * A global 0.25° grid (1440 × 721) is four times this and every finer grid
 * further still, so only the degree-scale grids fall under it. */
const COARSE_GRID_CELLS = 512 * 512;

/** True when a bundle's canonical grid is coarse enough that stepping down
 * the ladder throws away detail the renderer needs rather than pixels the
 * view cannot show. `fullGrid` is `VariantBudget.fullGrid`, undefined when
 * the run says nothing about the grid — then the grid is treated as fine,
 * which is what every source before the degree-scale ones was. */
export function isCoarseGrid(fullGrid?: { width: number; height: number } | null): boolean {
  if (!fullGrid) return false;
  const cells = fullGrid.width * fullGrid.height;
  return cells > 0 && cells <= COARSE_GRID_CELLS;
}

/** The tier preference an overlay session opens on. An overlay draws over
 * a field the viewer is reading, so it normally takes the smallest rung and
 * leaves the bytes to the primary — contour lines are smoothed in the
 * shader anyway. On a coarse grid that reasoning inverts: a 1° field's half
 * tier is 0.5 samples per 2° of sky, and contours traced from it are a
 * staircase no amount of smoothing recovers, while the whole plane is a
 * rounding error against the budget. So a coarse grid's overlay opens full.
 * `?res=` is a pin and wins either way. */
export function overlayResolutionPreference(
  preference: ResolutionPreference,
  fullGrid?: { width: number; height: number } | null,
): ResolutionPreference {
  if (preference !== "auto") return preference;
  return isCoarseGrid(fullGrid) ? "full" : "half";
}

/** The tier a session already open on `current` should be on now that the
 * view has moved: `pickBundleVariant` again, with a dead band so a camera
 * resting near a boundary does not reopen the session on every nudge.
 * A change is taken only when it survives the inputs leaning against it
 * by `margin`: a finer rung must still be picked with the view needing
 * fewer columns and the budget tighter, a coarser one with the view
 * needing more and the budget looser. The pins and a constrained
 * connection pick a constant, so they never move. `current` is the
 * session's own descriptor, or null on the full tier; the answer is the
 * rung to be on, `current` itself when nothing changes. */
export function settleBundleVariant(
  current: VariantDescriptor | null,
  variants: VariantDescriptor[] | undefined,
  neededGridWidth: number,
  constrained: boolean,
  preference: ResolutionPreference = "auto",
  longitudeSpan = 360,
  budget?: VariantBudget,
  margin = 0.2,
): VariantDescriptor | null {
  const pick = (lean: number): VariantDescriptor | null =>
    pickBundleVariant(
      variants,
      neededGridWidth * lean,
      constrained,
      preference,
      longitudeSpan,
      budget ? { ...budget, cells: budget.cells * lean } : undefined,
    );
  // The full tier is the widest of all; a rung is as fine as it is wide.
  const width = (tier: VariantDescriptor | null): number => (tier ? tier.width : Number.POSITIVE_INFINITY);
  const plain = pick(1);
  if (width(plain) === width(current)) return current;
  const finer = width(plain) > width(current);
  const confirmed = pick(finer ? 1 - margin : 1 + margin);
  if (finer ? width(confirmed) > width(current) : width(confirmed) < width(current)) return confirmed;
  return current;
}

/** The fraction of a grid the map bounds show, in [0, 1] — the longitude
 * overlap times the latitude overlap, each over the grid's own extent — for
 * `VariantBudget.visibleShare`. The bounds are MapLibre's: `east ≥ west`,
 * and either may lie outside −180..180 once the map has been panned across
 * the antimeridian or zoomed out past one world; a grid may cross it too
 * (Himawari runs 80.7° to 200.7°). Longitude is therefore measured on the
 * circle: the view arc is laid down at every whole-turn offset that can
 * touch the grid arc and the overlaps summed, which is exact because a view
 * narrower than a turn never meets its own copy. A view a turn or wider
 * shows every longitude. A degenerate grid or bounds count as fully shown,
 * the answer that spends the least memory. */
export function visibleGridShare(
  grid:
    | (Pick<RegularGrid, "width" | "height" | "firstLongitude" | "firstLatitude" | "longitudeStep" | "latitudeStep"> & {
        projection?: undefined;
      })
    | LambertGrid,
  bounds: ViewportBounds,
): number {
  if (grid.projection) {
    // The cells around the view over all of them: a view is a curved patch
    // of a projected grid, and only its size matters here.
    const cover = gridMapFor(grid).coverOfBounds(bounds);
    if (!cover) return 0;
    return (
      ((cover.lastColumn - cover.firstColumn + 1) * (cover.lastRow - cover.firstRow + 1)) / (grid.width * grid.height)
    );
  }
  const longitudeSpan = Math.abs(grid.width * grid.longitudeStep);
  const latitudeSpan = Math.abs(grid.height * grid.latitudeStep);
  const viewSpan = bounds.east - bounds.west;
  const viewHeight = bounds.north - bounds.south;
  if (
    !(longitudeSpan > 0) ||
    !(latitudeSpan > 0) ||
    !Number.isFinite(viewSpan) ||
    !Number.isFinite(viewHeight) ||
    viewSpan < 0 ||
    viewHeight < 0
  ) {
    return 1;
  }
  const gridWest = Math.min(grid.firstLongitude, grid.firstLongitude + grid.width * grid.longitudeStep);
  const gridEast = gridWest + longitudeSpan;
  let longitudeVisible = 0;
  if (viewSpan >= 360) {
    longitudeVisible = longitudeSpan;
  } else {
    const firstTurn = Math.floor((gridWest - bounds.east) / 360);
    const lastTurn = Math.ceil((gridEast - bounds.west) / 360);
    for (let turn = firstTurn; turn <= lastTurn; turn += 1) {
      const overlap = Math.min(gridEast, bounds.east + turn * 360) - Math.max(gridWest, bounds.west + turn * 360);
      if (overlap > 0) longitudeVisible += overlap;
    }
  }
  const gridSouth = Math.min(grid.firstLatitude, grid.firstLatitude + grid.height * grid.latitudeStep);
  const gridNorth = gridSouth + latitudeSpan;
  const latitudeVisible = Math.max(0, Math.min(gridNorth, bounds.north) - Math.max(gridSouth, bounds.south));
  const share = (longitudeVisible / Math.min(360, longitudeSpan)) * (latitudeVisible / latitudeSpan);
  return Math.min(1, Math.max(0, share));
}

// ---------------------------------------------------------------------------
// Live pointer (latest.json). Two-layer delivery: the
// only mutable object is this tiny pointer; the run manifest and every heavy
// artifact it names are immutable and cache-busted via ?v=<crc32>.

export interface LatestPointer {
  schemaVersion: 1;
  model: string;
  run: string;
  runTime: string;
  manifestPath: string;
  manifestCrc32: string;
}

export function validateLatestPointer(input: unknown, expectedModel?: ForecastModelId): LatestPointer {
  const value = object(input);
  if (value.schemaVersion !== 1) throw new Error("unsupported live pointer schema version");
  const modelInfo = modelForManifestString(value.model);
  if (!modelInfo || value.product !== modelInfo.product) throw new Error("unsupported live pointer product");
  if (expectedModel !== undefined && modelInfo.id !== expectedModel)
    throw new Error("live pointer model does not match the request");
  if (typeof value.run !== "string" || !/^\d{10}$/.test(value.run)) throw new Error("invalid live pointer run id");
  timestamp(value.runTime, "live pointer");
  relativePath(value.manifestPath, "manifest.json", new Set(), "manifest");
  if (typeof value.manifestCrc32 !== "string" || !/^[0-9a-f]{8}$/.test(value.manifestCrc32)) {
    throw new Error("invalid live pointer manifest crc32");
  }
  return value as unknown as LatestPointer;
}

export async function fetchLatestPointer(baseUrl: string, model: ForecastModelId = "gfs"): Promise<LatestPointer> {
  const latestFilename = FORECAST_MODELS[model].latestFilename;
  if (latestFilename === undefined) throw new Error(`${model} has no live feed`);
  const url = new URL(`${baseUrl}${latestFilename}`, document.baseURI);
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) throw new Error(t("pointerRequestFailed", { status: response.status }));
  return validateLatestPointer(await response.json(), model);
}

export interface LoadedManifest {
  manifest: ForecastManifest;
  latest: LatestPointer;
  /** Absolute manifest URL (with its ?v=); artifact paths resolve against it. */
  manifestUrl: string;
}

/** A live manifest this build's validator refused. Carries the pointer's
 * crc32 so the shell can tell a manifest it will never accept from one a
 * newer build would: a run published in a widened schema reaches a tab
 * opened before the shell that reads it, and the tab's cure is a reload,
 * once (`primaryswitch.ts`). */
export class ManifestRejectedError extends Error {
  constructor(
    message: string,
    readonly manifestCrc32: string,
  ) {
    super(message);
    this.name = "ManifestRejectedError";
  }
}

export async function fetchManifest(baseUrl: string, model: ForecastModelId = "gfs"): Promise<LoadedManifest> {
  return fetchPointedManifest(baseUrl, model, await fetchLatestPointer(baseUrl, model));
}

/** The URL of the manifest a pointer names, without its `?v=`. */
export function pointedManifestUrl(baseUrl: string, latest: LatestPointer): URL {
  return new URL(latest.manifestPath, new URL(baseUrl, document.baseURI));
}

/** The manifest a pointer names. */
export async function fetchPointedManifest(
  baseUrl: string,
  model: ForecastModelId,
  latest: LatestPointer,
): Promise<LoadedManifest> {
  const url = pointedManifestUrl(baseUrl, latest);
  url.searchParams.set("v", latest.manifestCrc32);
  const response = await fetchImmutable(url);
  if (!response.ok) throw new Error(t("manifestRequestFailed", { status: response.status }));
  const payload: unknown = await response.json();
  let manifest: ForecastManifest;
  try {
    manifest = validateManifest(payload, model);
  } catch (error) {
    throw new ManifestRejectedError(error instanceof Error ? error.message : String(error), latest.manifestCrc32);
  }
  return { manifest, latest, manifestUrl: url.href };
}

/** How long the pointer is waited for before a run's manifest is read
 * without it. */
const RUN_POINTER_MS = 3000;

/** A model's pointer where it names `run`; null where it names another, or
 * does not answer. */
async function livePointerAt(baseUrl: string, model: ForecastModelId, run: string): Promise<LatestPointer | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const quiet = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RUN_POINTER_MS);
  });
  try {
    const latest = await Promise.race([fetchLatestPointer(baseUrl, model), quiet]);
    return latest?.run === run ? latest : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One cycle of a model's manifest, named by its run: for a dataset reading
 * the same cycle of another (`borrowBundles`), whose pointer may already have
 * moved on. Where the pointer still names the run it is read under the
 * pointer's crc, since a run's manifest can be published again (a top-up, its
 * column store) and the browser holds the one read before for a year. Past
 * that, the run in the `?v=` keeps this request apart from any other's cache
 * entry. */
export async function fetchRunManifest(
  baseUrl: string,
  model: ForecastModelId,
  run: string,
): Promise<{ manifest: ForecastManifest; manifestUrl: string }> {
  const latest = await livePointerAt(baseUrl, model, run);
  if (latest) {
    try {
      const { manifest, manifestUrl } = await fetchPointedManifest(baseUrl, model, latest);
      return { manifest, manifestUrl };
    } catch {
      // Read by its run, as where no pointer names it.
    }
  }
  const url = new URL(`${model}.${run}/manifest.json`, new URL(baseUrl, document.baseURI));
  url.searchParams.set("v", run);
  const response = await fetchImmutable(url);
  if (!response.ok) throw new Error(t("manifestRequestFailed", { status: response.status }));
  return { manifest: validateManifest(await response.json(), model), manifestUrl: url.href };
}

/** Every artifact path under a descriptor, made absolute against its manifest. */
function absolutePaths<T>(node: T, manifestUrl: string): T {
  if (Array.isArray(node)) return node.map((item: unknown) => absolutePaths(item, manifestUrl)) as T;
  if (typeof node !== "object" || node === null) return node;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    copy[key] =
      key === "path" && typeof value === "string"
        ? new URL(value, manifestUrl).href.split("?")[0]
        : absolutePaths(value, manifestUrl);
  }
  return copy as T;
}

/** A manifest that also lists bundles another run publishes, read from that
 * run's own stores: nothing is copied or built. Artifact paths resolve through
 * `new URL(path, manifestUrl)`, so an absolute one leaves the owner's in charge.
 * A bundle the manifest has of its own stays its own, and the lender's column
 * store comes along for the borrowed ones alone. */
export function borrowBundles(
  own: ForecastManifest,
  lender: ForecastManifest,
  lenderUrl: string,
  wanted: (id: ForecastBundleId) => boolean,
): ForecastManifest {
  const held = new Set(own.bundles.map((bundle) => bundle.variable));
  const borrowed = lender.bundles
    .filter((bundle) => wanted(bundle.variable) && !held.has(bundle.variable))
    .map((bundle) => absolutePaths(bundle, lenderUrl));
  const manifest: ForecastManifest = { ...own, bundles: [...own.bundles, ...borrowed] };
  if (borrowed.length > 0) {
    manifest.borrowed = { bundles: borrowed.map((bundle) => bundle.variable) };
    if (lender.columns) manifest.borrowed.columns = absolutePaths(lender.columns, lenderUrl);
  }
  return manifest;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

/** The manifest on screen with a newer one's column store, where the newer
 * one differs in that alone, and null where it differs in anything else. The
 * store is published after the run it is cut from, as a manifest of its own
 * under the same path. What the run borrows stays as it is. */
export function adoptColumns(current: ForecastManifest, next: ForecastManifest): ForecastManifest | null {
  const { columns: _, borrowed, ...own } = current;
  const { columns, ...published } = next;
  own.bundles = own.bundles.filter((bundle) => !borrowed?.bundles.includes(bundle.variable));
  if (!sameJson(own, published)) return null;
  const { columns: _old, ...rest } = current;
  return columns === undefined ? rest : { ...rest, columns };
}

/** True when two manifests of one run name the same column store. */
export function sameColumns(a: ForecastManifest, b: ForecastManifest): boolean {
  return sameJson(a.columns ?? null, b.columns ?? null);
}

// ---------------------------------------------------------------------------
// Bundle metadata (embedded UTF-8 JSON inside the .xue file).

export interface LinearQuantization {
  type: "linear";
  offset: number;
  scale: number;
  minimumCode: number;
  maximumCode: number;
  nodataCode: number;
}

export interface LogQuantization {
  type: "log1p";
  trace: number;
  scale: number;
  maximum: number;
  minimumCode: number;
  maximumCode: number;
  zeroCode: number;
  overflowCode: number;
  nodataCode: number;
}

/** What a variable *is*, in GRIB2's own terms: the parameter triple and the
 * fixed surface it sits on, plus the statistical process a derived field
 * carries. Introduced by bundle metadata schemaVersion 3; absent below.
 * A surface with no value (entire atmosphere) writes both halves of the
 * value as null, the way GRIB2 writes them missing. */
export interface BundleParameter {
  discipline: number;
  parameterCategory: number;
  parameterNumber: number;
  typeOfFirstFixedSurface: number;
  scaleFactorOfFirstFixedSurface: number | null;
  scaledValueOfFirstFixedSurface: number | null;
  /** Code table 4.10; absent for an instantaneous field. */
  typeOfStatisticalProcessing?: number;
}

/** The spectral band a satellite image variable was measured in, in the
 * fields of GRIB2 product definition template 4.31: the spacecraft and
 * instrument by their WMO common code table numbers (C-5 and C-8) and the
 * band's central wave number, `scaledValue × 10^-scaleFactor` m⁻¹. Optional
 * beside `parameter` from schemaVersion 3; a chart classifies a channel by
 * its wave number, never by the spacecraft (docs/bundle.md §"Band and
 * Producer"). */
export interface BundleBand {
  satelliteSeries: number;
  satelliteNumber: number;
  instrumentType: number;
  scaleFactorOfCentralWaveNumber: number;
  scaledValueOfCentralWaveNumber: number;
}

/** The algorithm that derived a composite field from other variables; its
 * `parameter` is a local-use number that means something only together
 * with `id`. Optional beside `parameter` from schemaVersion 3. */
export interface BundleProducer {
  id: string;
  version: string;
}

/** What kind of aerosol a variable is a measure of, in the fields of GRIB2
 * product definition template 4.48: the species (code table 4.233), the
 * particle size interval and the wavelength interval, each interval a type
 * (code table 4.91) with two limits as `scaledValue × 10^-scaleFactor`
 * metres. A limit pair is both integers or both null, and an interval of
 * type 255 (missing — the particulate matter fields have no wavelength)
 * has both its pairs null. Optional beside `parameter` from schemaVersion
 * 3; the parameter alone is one number for every species' optical depth,
 * so this block is the rest of such a variable's identity (docs/bundle.md,
 * the aerosol block beside `band` and `producer`). */
export interface BundleAerosol {
  aerosolType: number;
  typeOfSizeInterval: number;
  scaleFactorOfFirstSize: number | null;
  scaledValueOfFirstSize: number | null;
  scaleFactorOfSecondSize: number | null;
  scaledValueOfSecondSize: number | null;
  typeOfWavelengthInterval: number;
  scaleFactorOfFirstWavelength: number | null;
  scaledValueOfFirstWavelength: number | null;
  scaleFactorOfSecondWavelength: number | null;
  scaledValueOfSecondWavelength: number | null;
}

/** Which statistic of an ensemble of forecasts a variable is, in the
 * fields of GRIB2 product definition templates 4.2/4.12 (a derived
 * forecast, code table 4.7: 0 the mean, 4 the spread), 4.6/4.10 (a
 * percentile) and 4.5/4.9 (a probability, code table 4.9, with limits as
 * `scaledValue × 10^-scaleFactor` in the GRIB2 unit of the parameter's
 * quantity). Exactly one shape is present; a probability carries the limits
 * its type uses as integers and the others null. Optional beside
 * `parameter` from schemaVersion 3 (docs/bundle.md, "Ensemble"). */
export type BundleEnsemble =
  | { derivedForecast: number }
  | { percentileValue: number }
  | {
      probabilityType: number;
      scaleFactorOfLowerLimit: number | null;
      scaledValueOfLowerLimit: number | null;
      scaleFactorOfUpperLimit: number | null;
      scaledValueOfUpperLimit: number | null;
    };

export interface BundleVariable {
  numericId: number;
  id: DataVariableId;
  label: string;
  unit: string;
  /** Present from schemaVersion 3 onwards. */
  parameter?: BundleParameter;
  /** A satellite channel's band, when the variable is one. */
  band?: BundleBand;
  /** The producer of a derived (composite) field, when the variable is one. */
  producer?: BundleProducer;
  /** The species, size and wavelength of an aerosol field, when the
   * variable is one. */
  aerosol?: BundleAerosol;
  /** The ensemble statistic (mean, spread, percentile, probability), when
   * the variable is one rather than a single forecast. */
  ensemble?: BundleEnsemble;
  quantization: LinearQuantization | LogQuantization;
}

/** The bundle time axis.
 *
 * Metadata schemaVersion 3 states it in units it names: `unitSeconds` (an
 * hour for every forecast source, six minutes for the radar mosaic) plus
 * offsets in that unit, exactly one of `frameStep` (uniform) and
 * `frameOffsets` (listed outright). Versions 1 and 2 used a whole-hour axis
 * with `firstForecastHour` plus `stepHours` or `hours`; both shapes are
 * still read, and `axisUnitSeconds`/`frameOffsets` normalize them
 * (docs/bundle.md). */
export interface BundleTimeAxis {
  frameCount: number;
  /** Schema v3. */
  unitSeconds?: number;
  firstFrameOffset?: number;
  frameStep?: number;
  frameOffsets?: number[];
  /** Schema v1 and v2. */
  firstForecastHour?: number;
  stepHours?: number;
  hours?: number[];
}

export const HOUR_SECONDS = 3600;
export const DAY_SECONDS = 24 * HOUR_SECONDS;

export interface BundleMetadata {
  schemaVersion: 1 | 2 | 3 | 4;
  model: string;
  runTime: string;
  time: BundleTimeAxis;
  /** Read through `gridmap.ts::geoGrid`; only its size is the same on every
   * shape of grid. */
  grid: { width: number; height: number };
  variables: BundleVariable[];
}

/** Seconds per axis unit. A v1/v2 axis is always whole hours. */
export function axisUnitSeconds(time: BundleTimeAxis): number {
  return time.unitSeconds ?? HOUR_SECONDS;
}

/** The materialized frame-offset list of a bundle time axis. Multiply by
 * `axisUnitSeconds` for seconds from the run time. */
export function frameOffsets(time: BundleTimeAxis): number[] {
  if (time.frameOffsets) return time.frameOffsets;
  if (time.hours) return time.hours;
  const first = time.firstFrameOffset ?? time.firstForecastHour ?? 0;
  const step = time.frameStep ?? time.stepHours ?? 1;
  return Array.from({ length: time.frameCount }, (_, index) => first + index * step);
}

/** True when two time axes describe the same frames at the same instants. */
export function sameTimeAxis(a: BundleTimeAxis, b: BundleTimeAxis): boolean {
  if (a === b) return true;
  if (axisUnitSeconds(a) !== axisUnitSeconds(b)) return false;
  const offsetsA = frameOffsets(a);
  const offsetsB = frameOffsets(b);
  return offsetsA.length === offsetsB.length && offsetsA.every((offset, index) => offset === offsetsB[index]);
}

const V3_TIME_FIELDS = ["unitSeconds", "firstFrameOffset", "frameStep", "frameOffsets"] as const;

/** The lowest schema version able to express a time axis: 1 for a uniform
 * whole-hour axis declaring `stepHours`, 2 for one listing its `hours`, and 3
 * for the unit-neutral block. */
function validateTimeAxis(time: Record<string, unknown>, schemaVersion: number): 1 | 2 | 3 {
  const frameCount = time.frameCount;
  if (typeof frameCount !== "number" || !Number.isInteger(frameCount) || frameCount <= 0) {
    throw new Error("invalid bundle time axis");
  }
  if (schemaVersion >= 3) return validateOffsetAxis(time, frameCount);
  if (V3_TIME_FIELDS.some((field) => field in time)) {
    throw new Error("a unit-neutral time axis requires schema version 3");
  }
  const firstForecastHour = time.firstForecastHour;
  if (typeof firstForecastHour !== "number" || !Number.isInteger(firstForecastHour) || firstForecastHour < 0) {
    throw new Error("invalid bundle time axis");
  }
  const stepHours = time.stepHours;
  const hours = time.hours;
  // Exactly one encoding per axis: a uniform axis declares stepHours, an
  // axis that changes step lists its hours outright.
  if ((stepHours === undefined) === (hours === undefined)) throw new Error("invalid bundle time axis");
  if (stepHours !== undefined) {
    if (typeof stepHours !== "number" || !Number.isInteger(stepHours) || stepHours <= 0) {
      throw new Error("invalid bundle time axis");
    }
    return 1;
  }
  if (
    !Array.isArray(hours) ||
    hours.length !== frameCount ||
    hours[0] !== firstForecastHour ||
    hours.some(
      (hour, index) =>
        typeof hour !== "number" ||
        !Number.isInteger(hour) ||
        hour > 65534 ||
        (index > 0 && hour <= (hours[index - 1] as number)),
    )
  ) {
    throw new Error("invalid bundle time axis");
  }
  checkListedSteps(hours as number[]);
  return 2;
}

function checkListedSteps(listed: number[]): void {
  const steps = new Set<number>();
  for (let index = 1; index < listed.length; index += 1) steps.add(listed[index]! - listed[index - 1]!);
  if (steps.size < 2) throw new Error("a uniform axis must be encoded as a step");
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** The schemaVersion 3 time block: offsets on a declared unit. */
function validateOffsetAxis(time: Record<string, unknown>, frameCount: number): 3 {
  for (const key of Object.keys(time)) {
    if (key !== "frameCount" && !V3_TIME_FIELDS.includes(key as (typeof V3_TIME_FIELDS)[number])) {
      throw new Error("bundle time block has an unknown field");
    }
  }
  const unitSeconds = time.unitSeconds;
  if (
    typeof unitSeconds !== "number" ||
    !Number.isInteger(unitSeconds) ||
    unitSeconds < 1 ||
    unitSeconds > HOUR_SECONDS ||
    HOUR_SECONDS % unitSeconds !== 0
  ) {
    throw new Error("bundle unitSeconds must be a whole divisor of 3600");
  }
  const first = time.firstFrameOffset;
  if (typeof first !== "number" || !Number.isInteger(first) || first < 0) {
    throw new Error("invalid bundle firstFrameOffset");
  }
  const frameStep = time.frameStep;
  const listed = time.frameOffsets;
  if ((frameStep === undefined) === (listed === undefined)) throw new Error("invalid bundle time axis");
  let offsets: number[];
  if (frameStep !== undefined) {
    if (typeof frameStep !== "number" || !Number.isInteger(frameStep) || frameStep <= 0) {
      throw new Error("invalid bundle frameStep");
    }
    if (first + (frameCount - 1) * frameStep > 65534) throw new Error("frame offsets exceed the u16 range");
    offsets = Array.from({ length: frameCount }, (_, index) => first + index * frameStep);
  } else {
    if (
      !Array.isArray(listed) ||
      listed.length !== frameCount ||
      listed[0] !== first ||
      listed.some(
        (offset, index) =>
          typeof offset !== "number" ||
          !Number.isInteger(offset) ||
          offset > 65534 ||
          (index > 0 && offset <= (listed[index - 1] as number)),
      )
    ) {
      throw new Error("invalid bundle time axis");
    }
    checkListedSteps(listed as number[]);
    offsets = listed as number[];
  }
  // The unit is the coarsest one that expresses every offset exactly, so an
  // axis has one encoding rather than one per divisor of its step.
  if (offsets.reduce((divisor, offset) => gcd(divisor, offset), HOUR_SECONDS / unitSeconds) !== 1) {
    throw new Error("bundle unitSeconds is finer than the axis needs");
  }
  return 3;
}

const PARAMETER_CODE_FIELDS = [
  "discipline",
  "parameterCategory",
  "parameterNumber",
  "typeOfFirstFixedSurface",
] as const;
// Present but nullable: a surface with no value writes both halves as null,
// and only a derived field carries a statistical process at all.
const PARAMETER_NULLABLE_FIELDS = [
  "scaleFactorOfFirstFixedSurface",
  "scaledValueOfFirstFixedSurface",
  "typeOfStatisticalProcessing",
] as const;

/** Validate a variable's GRIB2 identity block, which schemaVersion 3
 * introduces: required at version 3, forbidden below. */
function validateParameter(parameter: unknown, schemaVersion: number): void {
  if (schemaVersion < 3) {
    if (parameter !== undefined) throw new Error("a GRIB2 parameter block requires schema version 3");
    return;
  }
  if (typeof parameter !== "object" || parameter === null || Array.isArray(parameter)) {
    throw new Error("schema version 3 requires a parameter block on every variable");
  }
  const block = parameter as Record<string, unknown>;
  const known = new Set<string>([...PARAMETER_CODE_FIELDS, ...PARAMETER_NULLABLE_FIELDS]);
  for (const key of Object.keys(block)) {
    if (!known.has(key)) throw new Error("bundle parameter block has an unknown field");
  }
  for (const field of PARAMETER_CODE_FIELDS) {
    const code = block[field];
    if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255) {
      throw new Error(`invalid bundle parameter ${field}`);
    }
  }
  if (!("scaleFactorOfFirstFixedSurface" in block) || !("scaledValueOfFirstFixedSurface" in block)) {
    throw new Error("bundle parameter fixed surface value is incomplete");
  }
  const scaleFactor = block.scaleFactorOfFirstFixedSurface;
  const scaledValue = block.scaledValueOfFirstFixedSurface;
  // GRIB2 encodes a surface with no value by writing both as missing.
  if ((scaleFactor === null) !== (scaledValue === null)) {
    throw new Error("bundle parameter fixed surface must be wholly present or wholly null");
  }
  if (scaleFactor !== null && (!Number.isInteger(scaleFactor) || !Number.isInteger(scaledValue))) {
    throw new Error("invalid bundle parameter fixed surface value");
  }
  const statistical = block.typeOfStatisticalProcessing;
  if (statistical !== undefined && (!Number.isInteger(statistical) || (statistical as number) < 0)) {
    throw new Error("invalid bundle parameter typeOfStatisticalProcessing");
  }
}

// The optional blocks beside `parameter`, each present whole or absent,
// valid from schemaVersion 3 and raising no version floor.
const BAND_FIELDS: ReadonlyArray<readonly [keyof BundleBand, number, number]> = [
  ["satelliteSeries", 0, 0xffff],
  ["satelliteNumber", 0, 0xffff],
  ["instrumentType", 0, 0xffff],
  ["scaleFactorOfCentralWaveNumber", -127, 127],
  ["scaledValueOfCentralWaveNumber", 0, 0xfffffffe],
];
const PRODUCER_ID = /^[a-z][a-z0-9]*$/;

function validateBand(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("band" in variable)) return;
  if (schemaVersion < 3) throw new Error("a band block requires schema version 3");
  const band = object(variable.band);
  if (Object.keys(band).length !== BAND_FIELDS.length) {
    throw new Error("bundle band block must carry exactly its five fields");
  }
  for (const [field, low, high] of BAND_FIELDS) {
    const value = band[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
      throw new Error(`invalid bundle band ${field}`);
    }
  }
}

function validateProducer(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("producer" in variable)) return;
  if (schemaVersion < 3) throw new Error("a producer block requires schema version 3");
  const producer = object(variable.producer);
  if (Object.keys(producer).length !== 2) {
    throw new Error("bundle producer block must carry exactly id and version");
  }
  if (typeof producer.id !== "string" || !PRODUCER_ID.test(producer.id)) {
    throw new Error("invalid bundle producer id");
  }
  if (typeof producer.version !== "string" || producer.version.length === 0) {
    throw new Error("invalid bundle producer version");
  }
}

/** The interval types of the aerosol block, each with the two limit pairs
 * it governs, in the block's own order. */
const AEROSOL_INTERVALS: ReadonlyArray<
  readonly [
    type: keyof BundleAerosol,
    pairs: ReadonlyArray<readonly [scale: keyof BundleAerosol, value: keyof BundleAerosol]>,
  ]
> = [
  [
    "typeOfSizeInterval",
    [
      ["scaleFactorOfFirstSize", "scaledValueOfFirstSize"],
      ["scaleFactorOfSecondSize", "scaledValueOfSecondSize"],
    ],
  ],
  [
    "typeOfWavelengthInterval",
    [
      ["scaleFactorOfFirstWavelength", "scaledValueOfFirstWavelength"],
      ["scaleFactorOfSecondWavelength", "scaledValueOfSecondWavelength"],
    ],
  ],
];
const AEROSOL_FIELD_COUNT = 11;
/** Code table 4.91's "missing": an interval the record does not carry. */
const MISSING_INTERVAL = 255;

function validateAerosol(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("aerosol" in variable)) return;
  if (schemaVersion < 3) throw new Error("an aerosol block requires schema version 3");
  const aerosol = object(variable.aerosol);
  if (Object.keys(aerosol).length !== AEROSOL_FIELD_COUNT) {
    throw new Error("bundle aerosol block must carry exactly its eleven fields");
  }
  const code = (field: keyof BundleAerosol, high: number): number => {
    const value = aerosol[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > high) {
      throw new Error(`invalid bundle aerosol ${field}`);
    }
    return value;
  };
  code("aerosolType", 0xffff);
  for (const [typeField, pairs] of AEROSOL_INTERVALS) {
    const type = code(typeField, 0xff);
    for (const [scaleField, valueField] of pairs) {
      if (!(scaleField in aerosol) || !(valueField in aerosol)) {
        throw new Error(`bundle aerosol ${scaleField} pair is incomplete`);
      }
      const scale = aerosol[scaleField];
      const value = aerosol[valueField];
      // A limit is written the way GRIB2 writes a missing one: both halves
      // at once — and an interval the record does not carry has none.
      if ((scale === null) !== (value === null)) {
        throw new Error(`bundle aerosol ${scaleField} pair must be wholly present or wholly null`);
      }
      if (type === MISSING_INTERVAL) {
        if (scale !== null) throw new Error(`bundle aerosol ${typeField} is missing but carries limits`);
        continue;
      }
      if (
        typeof scale !== "number" ||
        !Number.isInteger(scale) ||
        scale < -127 ||
        scale > 127 ||
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 0xfffffffe
      ) {
        throw new Error(`invalid bundle aerosol ${scaleField} pair`);
      }
    }
  }
}

/** Which limits a probability type uses (code table 4.9): below, above or
 * equal to the lower limit; above or below the upper one; between both. */
const PROBABILITY_LIMITS: ReadonlyArray<readonly [lower: boolean, upper: boolean]> = [
  [true, false],
  [false, true],
  [true, true],
  [true, false],
  [false, true],
  [true, false],
];
const PROBABILITY_FIELDS = [
  "probabilityType",
  "scaleFactorOfLowerLimit",
  "scaledValueOfLowerLimit",
  "scaleFactorOfUpperLimit",
  "scaledValueOfUpperLimit",
] as const;

function validateEnsemble(variable: Record<string, unknown>, schemaVersion: number): void {
  if (!("ensemble" in variable)) return;
  if (schemaVersion < 3) throw new Error("an ensemble block requires schema version 3");
  const ensemble = object(variable.ensemble);
  const keys = Object.keys(ensemble);
  const integer = (field: string, low: number, high: number): void => {
    const value = ensemble[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
      throw new Error(`invalid bundle ensemble ${field}`);
    }
  };
  if (keys.length === 1 && keys[0] === "derivedForecast") {
    integer("derivedForecast", 0, 0xff);
    return;
  }
  if (keys.length === 1 && keys[0] === "percentileValue") {
    integer("percentileValue", 0, 100);
    return;
  }
  if (keys.length !== PROBABILITY_FIELDS.length || !PROBABILITY_FIELDS.every((field) => field in ensemble)) {
    throw new Error("bundle ensemble block must be exactly one of its three shapes");
  }
  integer("probabilityType", 0, PROBABILITY_LIMITS.length - 1);
  const [lowerUsed, upperUsed] = PROBABILITY_LIMITS[ensemble.probabilityType as number]!;
  for (const [limit, used] of [
    ["Lower", lowerUsed],
    ["Upper", upperUsed],
  ] as const) {
    const scale = ensemble[`scaleFactorOf${limit}Limit`];
    const value = ensemble[`scaledValueOf${limit}Limit`];
    // Both halves of a limit at once, as GRIB2 writes a missing one.
    if ((scale === null) !== (value === null)) {
      throw new Error(`bundle ensemble ${limit.toLowerCase()} limit must be wholly present or wholly null`);
    }
    if (!used) {
      if (scale !== null)
        throw new Error(`bundle ensemble probability type does not use the ${limit.toLowerCase()} limit`);
      continue;
    }
    if (scale === null) throw new Error(`bundle ensemble probability type requires the ${limit.toLowerCase()} limit`);
    integer(`scaleFactorOf${limit}Limit`, -127, 127);
    integer(`scaledValueOf${limit}Limit`, 0, 0xfffffffe);
  }
}

const MAX_CODE = 0xffff;
const LINEAR_CODE_KEYS = ["minimumCode", "maximumCode", "nodataCode"] as const;
const LOG_CODE_KEYS = ["minimumCode", "maximumCode", "zeroCode", "overflowCode", "nodataCode"] as const;

export function parseBundleMetadata(json: string): BundleMetadata {
  const value = object(JSON.parse(json));
  const schemaVersion = value.schemaVersion;
  if (schemaVersion !== 1 && schemaVersion !== 2 && schemaVersion !== 3 && schemaVersion !== 4) {
    throw new Error("unsupported bundle metadata schema version");
  }
  // Versions 3 and 4, what the writers produce, have a schema
  // (docs/schemas/bundle-metadata.schema.json); versions 1 and 2 are held
  // to the hand checks below alone. Those then add what a schema cannot
  // say, for every version: the lowest version that fits, the one encoding
  // of an axis, and the pairs that are null together.
  if (schemaVersion >= 3) checkBundleMetadataV3(value, "bundle metadata");
  const time = object(value.time);
  const grid = object(value.grid);
  const axisVersion = validateTimeAxis(time, schemaVersion);
  const parsedGrid = parseGrid(grid);
  if (parsedGrid.gaussian && schemaVersion !== 3) throw new Error("a gaussian block requires schema version 3");
  const variables = value.variables;
  if (!Array.isArray(variables) || variables.length === 0) throw new Error("bundle metadata has no variables");
  let parameters = 0;
  for (const item of variables) {
    const variable = object(item);
    if (typeof variable.numericId !== "number" || typeof variable.id !== "string") {
      throw new Error("invalid bundle variable descriptor");
    }
    validateParameter(variable.parameter, schemaVersion);
    if (variable.parameter !== undefined) parameters += 1;
    validateBand(variable, schemaVersion);
    validateProducer(variable, schemaVersion);
    validateAerosol(variable, schemaVersion);
    validateEnsemble(variable, schemaVersion);
    const quantization = object(variable.quantization);
    if (quantization.type !== "linear" && quantization.type !== "log1p") {
      throw new Error("unsupported bundle quantization");
    }
    // A code is 16-bit at most: a series store holds some variables in
    // uint16 under a book of their own. Whether a book fits the 8-bit codes
    // of a map store or a container is the reader's of those to say, where
    // the width is known. Which keys a book must carry is the schema's
    // (versions 3 and 4); versions 1 and 2 are held only to what they carry.
    for (const key of quantization.type === "linear" ? LINEAR_CODE_KEYS : LOG_CODE_KEYS) {
      if (!(key in quantization)) continue;
      const code = quantization[key];
      if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > MAX_CODE) {
        throw new Error(`invalid bundle quantization ${key}`);
      }
    }
  }
  // Every axis and every variable set has exactly one valid encoding: the
  // declared version must be the lowest able to express both.
  const requiredVersion = Math.max(axisVersion, parameters > 0 ? 3 : 1, parsedGrid.projection ? 4 : 1);
  if (schemaVersion !== requiredVersion) {
    throw new Error(`bundle metadata must declare schema version ${requiredVersion}`);
  }
  return value as unknown as BundleMetadata;
}
