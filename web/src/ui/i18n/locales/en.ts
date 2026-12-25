/** English — the source of truth for the message set.
 *
 * `MessageKey` is `keyof typeof en`, so every other locale module is typed
 * `Record<MessageKey, string>` and `tsc` rejects a missing or stray key. The
 * design notes on each group live here and here only; a translator reads
 * them to know what a string has to fit and what must stay untranslated.
 *
 * Technical diagnostics (thrown Error messages, the worker, debug info) stay
 * English in every locale; only human-facing UI copy lives here. */

export const en = {
  metaDescription:
    "Free live weather maps in your browser: GFS, ECMWF and AIFS forecasts, radar and satellite loops, typhoon tracks, 3D radar and skew-T soundings.",
  /** The live viewer's document title, what a search result for `/` shows:
   * the field by its localized label, the kind of thing this is, and the
   * model with its horizon (`{hours}H` stays as the instrument reads it).
   * `· Xue` is appended by pagemeta.ts. */
  pageTitleLive: "{variable} forecast map · {model} {hours}H",
  /** The same for a live observation dataset (a rolling window): no
   * forecast, and `{hours}` is how far back the window reaches. */
  pageTitleLiveObservation: "{variable} observation map · {model} · last {hours}H",
  /** The static titles of the pages the build writes per language (the
   * shell retitles a live view at run time with `pageTitleLive`): the home
   * after `Xue · `, a dataset's page by its kind (`{model}` is the table's
   * label, `HRRR`), and the API console; `· Xue` follows the last two. */
  pageTitleHome: "Live weather models, radar and satellite",
  pageTitleModelForecast: "{model} live forecast maps",
  pageTitleModelObservation: "{model} live observation maps",
  pageTitleModelNowcast: "{model} live nowcast maps",
  pageTitleModelMosaic: "{model} live satellite mosaic",
  pageTitleModelImagery: "{model} daily imagery map",
  /** A dataset's page's description by its kind (`modelpage.ts`): `{name}`
   * is the title block's line ("NOAA / GFS (0.25°)"), `{where}` the region's
   * corners or `metaWorldwide`, `{layers}` the core fields' `varLabel*`
   * joined with " · ", `{members}` the mosaic's datasets. A search result
   * shows about 150 characters. */
  metaModelForecast:
    "{name}: the newest run as animated forecast maps, {where}. Layers: {layers}. Free, in your browser.",
  metaModelObservation:
    "{name}: the latest observations as an animated map, {where}, a frame every {minutes} minutes. Layers: {layers}. Free, in your browser.",
  metaModelNowcast:
    "{name}: the newest nowcast as an animated map, {where}, with frames ahead of the clock. Layers: {layers}. Free, in your browser.",
  metaModelMosaic:
    "{members} as one satellite picture, each disk clipped to the longitudes it sees best, animated. Layers: {layers}. Free, in your browser.",
  metaModelImagery:
    "{name}: daily satellite imagery on an interactive map, {where}, one picture a UTC day. Free, in your browser.",
  metaWorldwide: "worldwide",
  apiConsoleTitle: "API console",
  mapAria: "Global temperature and precipitation forecast map",
  modelSwitchAria: "Dataset",
  variableSwitchAria: "Weather variable",
  /** The variable buttons' small label, carried visually hidden beside the
   * code for the accessible name: in Chinese it glosses the English code
   * (TEMP 气温); repeating the code in English would be redundant, so there
   * it carries the instrument detail instead (TEMP 2M), matching the model
   * buttons' code + detail structure. Keep a translation short — it reads
   * aloud right after the code. */
  varTemp: "2M",
  varPrecip: "RATE",
  /** The precipitation setup tile's gloss under its SETUP code: what
   * it is a setup of. */
  varPrecipSetup: "PRECIP",
  /** The probability tile's gloss: the window its total is over. */
  varPop: "24H",
  varWind: "10M",
  varSolar: "FLUX",
  varRadar: "CREF",
  varOrog: "OROG",
  /** The aurora tile: the field is a probability, so the gloss is the
   * unit. */
  varAurora: "PROB",
  /** The river tiles: the discharge's six-hour step, the return period
   * (RP), and the upstream area's unit-less word. */
  varDis06: "6H",
  varDisrp: "RP",
  varUpstream: "AREA",
  /** The satellite tile: the channel's nominal wavelength in µm after the
   * code (SAT IR 10.4). */
  varInfrared: "IR 10.4",
  varShortwave: "IR 3.9",
  // The composite's gloss: RGB is the term in every language.
  varDustRgb: "RGB",
  // The confidence field's gloss: the algorithm's name, an instrument code
  // in every language.
  varDustCf: "DEBRA",
  varZhouye: "ZHOUYE",
  // The true colour picture's gloss: the tile reads TRUE COLOR.
  varTrueColor: "COLOR",
  /** The surface diagnostics: gust and CAPE are surface fields (SFC,
   * the same detail the codes carry), cloud cover is the whole column. */
  varGust: "SFC",
  varCloud: "TOTAL",
  varCape: "SFC",
  /** The new GFS fields' rail glosses: precipitable water is the whole
   * column, the precipitation type and the inhibition are surface fields,
   * the boundary layer height is a depth. */
  varPwat: "COLUMN",
  varPtype: "SFC",
  varCin: "SFC",
  varHpbl: "HEIGHT",
  varCpofp: "%",
  varFzlvl: "HEIGHT",
  /** Visibility is a surface field; the dew point and apparent temperature
   * are 2 m fields; the two upper-air families name their quantity. */
  varVis: "SFC",
  varDewPoint: "2M",
  varFeelsLike: "2M",
  varOmega: "VERT",
  varThetaE: "EQUIV",
  varVorticity: "REL",
  /** Clear-air turbulence names its quantity, EDR, in every Latin-script
   * locale (the instrument word, like CAT beside it); CJK glosses the code. */
  varCat: "EDR",
  // The precipitation setup's derived layers' captions: one word under the code.
  varInflow: "INFLOW",
  varFront: "FRONT",
  varHotspot: "IR 3.9",
  varFfwi: "FIRE WX",
  varFwalert: "RED FLAG",
  /** The ocean set's tiles: the skin temperature is read as the SST it is
   * over water but the gloss says what the field is, sea ice heads with
   * its cover, the waves with their significant height. */
  varSst: "SKIN",
  varIce: "COVER",
  varWave: "HEIGHT",
  /** The aerosol families' tiles: the optical depth heads with the whole
   * column (its species are the sheet's chips), the particulate matter
   * with the 2.5 µm cut — a size, so the same in every language. */
  varAod: "TOTAL",
  varPm: "2.5",
  varSmoke: "8 M",
  /** The surface dust concentration's own tile: a surface field (SFC);
   * CJK glosses name the quantity. */
  varDustsfc: "SFC",
  /** The soil families' tiles: the top layer heads each, and the level
   * row picks the others by index (a layer is not a depth: the models
   * cut the soil differently). CJK glosses name the quantity. */
  varTsoil: "LAYER 1",
  varSoilw: "LAYER 1",
  /** The upper-air families' tiles: relative humidity and the water vapour
   * flux have no surface member, so the gloss names the field rather than a
   * level. */
  varHumidity: "REL",
  varVapourFlux: "FLUX",
  // The pressure family's buttons carry the level in the code ("MSLP",
  // "500MB"); the gloss says what the field is, once for all eight heights.
  varPressure: "SEA LVL",
  varHeight: "HEIGHT",
  /** The rail tile standing for the whole pressure family; the surface
   * itself is picked on the timeline capsule's level row. */
  varPressureField: "FIELD",
  /** The gloss on a generic rail tile: a bundle the run publishes that this
   * build has no tile of its own for. Before it is opened the id is all
   * there is to say about it. */
  varUnknownLayer: "LAYER",

  /** The layer rail shows one character per layer — a single-glyph name in
   * the CJK locales, or the Latin symbol the field is written with (Z for
   * radar reflectivity) everywhere else. These are WMO symbols, not words:
   * a locale whose script has no conventional single glyph keeps them. The
   * code and its gloss ride along, visually hidden, so each tile still names
   * itself. */
  glyphTmp2m: "T",
  glyphPrate: "R",
  glyphPrecipSetup: "S",
  glyphPop: "%",
  glyphWind10m: "W",
  glyphDswrf: "S",
  glyphCref: "Z",
  // I for the infrared imagery.
  glyphIr104: "I",
  glyphIr039: "S",
  // D for the dust composite.
  glyphDustrgb: "D",
  // C for the dust confidence.
  glyphDustcf: "C",
  // Z for the ZHOUYE confidence, after its name.
  glyphZhouye: "Z",
  // T for the true colour picture.
  glyphTruecolor: "T",
  // The aurora probability: its initial.
  glyphAurora: "A",
  // N is the synoptic-code letter for total cloud amount; the gust and CAPE
  // take their initials.
  glyphGust: "G",
  glyphTcdc: "N",
  glyphCape: "C",
  // ω and θ are the symbols the two upper-air quantities are written with
  // in every script; the surface fields take their initials.
  glyphVis: "V",
  // The new GFS fields take their initials: precipitable water, inhibition,
  // the boundary layer and the precipitation type.
  glyphPwat: "P",
  glyphCin: "I",
  glyphHpbl: "B",
  glyphCpofp: "F",
  glyphFzlvl: "0",
  glyphPtype: "Y",
  glyphDpt2m: "D",
  glyphAptmp2m: "A",
  glyphVvel: "ω",
  glyphThetae: "θ",
  glyphRelv: "ζ",
  // ε is the eddy dissipation rate's own symbol in every script.
  glyphCat: "ε",
  // The precipitation setup's two derived layers: M for moist, F for front.
  glyphInflow: "M",
  glyphFront: "F",
  glyphHotspot: "H",
  glyphFfwi: "W",
  glyphFwalert: "R",
  // S for the sea surface, I for ice, H for Hs — the significant wave
  // height's own symbol (W is the wind's).
  glyphTmpsfc: "S",
  glyphIce: "I",
  glyphWave: "H",
  // τ is the optical depth's own symbol in every script; µ, of the
  // microgram per cubic metre a particulate concentration is read in.
  glyphAod: "τ",
  glyphPm: "µ",
  glyphSmoke: "S",
  // D for dust: the glyph of the tile, not a WMO letter.
  glyphDustsfc: "D",
  // E is the station model's letter for the state of the ground; M the
  // initial of moisture.
  glyphTsoil: "E",
  glyphSoilw: "M",
  glyphPressure: "P",
  // U is the WMO symbol for relative humidity; the vapour flux takes the F
  // of flux.
  glyphRh: "U",
  glyphQflux: "F",
  /** The rail tiles' hover tooltip: the full name of the layer, in plain
   * words, since an icon and a WMO letter do not explain themselves. A
   * family tile names the quantity (the level row picks the surface); a
   * single layer reuses its data-card label (`varLabel*`). */
  tipTemp: "Temperature",
  tipHumidity: "Relative humidity",
  tipWind: "Wind",
  tipPressure: "Pressure and geopotential height",
  tipVapourFlux: "Water vapour flux",
  tipCloud: "Cloud cover",
  tipPop: "Precipitation probability",
  tipOmega: "Vertical velocity",
  tipThetaE: "Equivalent potential temperature",
  tipVorticity: "Relative vorticity",
  tipCat: "Clear-air turbulence",
  /** Sea ice and the waves are family tiles; the skin temperature reuses
   * its data-card label. */
  tipIce: "Sea ice",
  tipWave: "Waves",
  /** The aerosol families' tiles: the optical depth and the particulate
   * matter, each a family whose species and size cuts are chips. */
  tipAod: "Aerosol optical depth",
  tipPm: "Particulate matter",
  tipSmoke: "Smoke and dust",
  tipTsoil: "Soil temperature",
  tipSoilw: "Soil moisture",
  /** The satellite tile: a family tile, the infrared window and the
   * Dust RGB composite behind it. */
  tipSatellite: "Satellite imagery",
  levelSwitchAria: "Level",
  levelCaption: "Level",
  /** The level row's caption for the lines' group when the fill has a level
   * row of its own beside it. */
  linesCaption: "Lines",
  /** The level row's caption for the statistic group: which statistic
   * of an ensemble is drawn (MEDIAN, 25%, 75%; MEAN, SPREAD — those
   * codes stay English). */
  statisticCaption: "Statistic",
  /** The level row's caption for the probability's thresholds (>10). */
  thresholdCaption: "Threshold",
  /** The statistic a reading is, on the probe's line and as a statistic
   * button's gloss: short, lower case like the other notes. `{n}` is a
   * percentile ("75th pct"); `{code}` a code table 4.7 number. */
  statMedian: "median",
  statMean: "mean",
  statSpread: "spread",
  /** The gloss of a run's own single forecast offered beside an
   * ensemble's statistics (ECMWF's HRES field beside the IFS ENS spread,
   * coded HRES): one model run, neither a mean nor a median. */
  statForecast: "single run",
  statPercentile: "{n}th pct",
  statDerived: "derived {code}",
  /** The level row's caption for the precipitation's own group: the rate,
   * then the windows it is summed over (`?accum=`). */
  accumCaption: "Total",
  /** The level row's captions for the precipitation setup's flow: the
   * vapour flux surfaces and the wind surfaces its particles can run on. */
  flowFluxCaption: "Flux",
  flowWindCaption: "Wind",
  /** The rate button's gloss in that group. */
  accumRateGloss: "rate",
  /** A window button's gloss; `{window}` is its instrument code ("24H"). */
  accumTotalGloss: "{window} total",
  /** The RANGE button's gloss in that group, before a range is on screen:
   * how to pick one (`?accum=<from>-<to>`). */
  accumRangeGloss: "drag on the track",
  /** The typed window field's label and tooltip: what it takes. */
  accumWindowInputAria: "window length: 9h, 2h, 20m",
  /** Its tooltip when the typed window is shorter than a step, longer
   * than the axis or more frames than the cache holds. */
  accumWindowUnavailable: "this dataset cannot sum over that window",
  modelHeading: "Datasets",
  /** The pressed lines member over a filled field is the overlay's off
   * switch; the tooltip says so, since the × alone is a hint. */
  linesRemoveTitle: "Press again to remove the lines",
  /** The layer rail's three sections, each a group with a name: the
   * fields (one on screen at a time), the overlays drawn over it, the
   * marks of the point products. */
  fieldSectionAria: "Field",
  overlaySectionAria: "Overlays",
  markSectionAria: "Marks",
  /** The rail's MORE tile, which opens the field sheet: its tooltip, its
   * gloss (visually hidden after the code MORE) and its glyph, a plus in
   * every script. The sheet's name and heading, in sentence case like the model
   * sheet's; the group headings inside it, in the same style. */
  tipMore: "All layers of this run",
  varMore: "Layers",
  glyphMore: "+",
  fieldSheetAria: "Layers",
  fieldSheetHeading: "Layers",
  fieldGroupTemperature: "Temperature",
  fieldGroupMoisture: "Moisture",
  fieldGroupSoil: "Soil",
  fieldGroupWind: "Wind",
  fieldGroupDynamics: "Dynamics",
  fieldGroupRadiation: "Radiation & visibility",
  fieldGroupAerosol: "Aerosols & air quality",
  fieldGroupOcean: "Ocean",
  fieldGroupHydrology: "Rivers & floods",
  fieldGroupSatellite: "Satellite",
  fieldGroupSpace: "Space weather",
  fieldGroupFire: "Fire",
  /** The field sheet's first group: classic pairings of a fill and the
   * contour lines read over it (`chartpresets.ts`), one press each. */
  fieldGroupCharts: "Charts",
  /** A chart row's lines, short: the code above already names the
   * surface, so the row's second line drops "geopotential". */
  chartLinesHeight: "{level} hPa height",
  chartLinesPrmsl: "MSLP",
  /** The level row's thickness group (its caption, the switch's tooltip)
   * and a chart row's name for the same lines (thickness.ts). */
  thicknessCaption: "Thickness",
  thicknessTitle: "1000–500 hPa thickness: a line every 60 gpm, 5400 heavier",
  chartThickness: "1000–500 hPa thickness",
  modelGroupForecast: "Forecast models",
  modelGroupRadar: "Radar",
  /** The model sheet's last group: links to the site's static pages, the
   * airports' index and (`tcHistoryHeading`) the storm archive. */
  modelGroupPages: "Airports & storms",
  airportIndexHeading: "Airport weather",
  fieldGroupOther: "Other",
  gibsTrueColor: "TRUE",
  gibsFalseColor: "FIRE",
  gibsTipTrue: "True colour",
  gibsTipFire: "Fire false colour: burn scars dark red",
  /** The particle switch as a rail tile in the overlay section: the gloss
   * after the code PARTICLES, and its glyph (the tooltip and accessible
   * name are `particlesToggle` / `particlesToggleAria` below). */
  varParticles: "FLOW",
  glyphParticles: "≈",
  /** The volume switch in the overlay section, which draws a cloud volume
   * over the field: its gloss after the code CLW3D and its glyph (q, the
   * mixing ratio; its tooltip is `varLabelCloud3d`). */
  varVolume: "3D CLOUD",
  glyphVolume: "Q",
  /** The level row's ALONE member, a switch after the lines' surfaces:
   * its gloss (the visually hidden word after the instrument code ALONE,
   * which stays English) and its tooltip. */
  levelAlone: "Lines only",
  levelAloneTitle: "Lines alone: the field goes; press again to put it back",
  /** The credits: a round mark at the foot of the right-hand column opening
   * a sheet with one row per source, with the map's own credit line beside
   * it where the screen has room. The trigger's string is the mark's
   * accessible name (the mark itself is a glyph); the row names are proper
   * nouns and stay as they are; the glosses are translated, in sentence case,
   * with a colon after the kind of data and commas or semicolons after that
   * (never a middle dot). */
  creditsTrigger: "Sources",
  creditsHeading: "Data & credits",
  creditsGfs: "Forecast data: GFS 0.25° and sflux",
  creditsHrrr: "Forecast data: HRRR 3 km, contiguous US",
  creditsRrfs: "Forecast data: RRFS 3 km with smoke and dust, contiguous US",
  creditsWoofNam: "Forecast data: WOOF-NAM 12 km, North America; CC BY 4.0, not an official NOAA forecast",
  creditsGefsAero: "Aerosol forecast: GEFS-Aerosols 0.25°, AOD and surface PM",
  /** The CMA's sand-and-dust model, the WMO SDS-WAS Asian Center's,
   * carried by WMO WIS2; the model and programme names stay as written. */
  creditsCmaDust: "Dust forecast: CMA-CW v1.0/DUST (WMO SDS-WAS Asian Center) 0.15° over Asia, via WMO WIS2",
  creditsIconEu: "Forecast data: DWD ICON-EU 0.0625° over Europe, CC BY 4.0",
  creditsArpege: "Forecast data: Météo-France ARPEGE 0.25°, Licence Ouverte 2.0",
  creditsGsm: "Forecast data: Japan Meteorological Agency GSM 1.25°, via GISC Tokyo (WMO)",
  creditsCmaGeps: "Ensemble forecast: CMA GRAPES GEPS 0.25°, median and mean, via WMO WIS2",
  /** The `cma-areas` boundaries the China and Hong Kong warnings are drawn
   * by (docs/alerts.md §9.4): whose outlines they are; cnmaps-data and
   * Amap stay as written. */
  creditsCnmaps: "Warning area boundaries in China: Amap outlines via cnmaps-data (MIT), GCJ-02 → WGS84 by xue",
  /** China's warnings as WMO's SWIC aggregates them; SWIC's terms ask
   * that the issuing services be named. The gap clause says what SWIC
   * does not carry (docs/alerts.md §10.5). */
  creditsSwic:
    "Weather warnings in China: CMA observatories' CAP warnings via the WMO Severe Weather Information Centre, which lacks most provincial observatories and some provinces",
  creditsHkoWarnings: "Weather warnings in Hong Kong: Hong Kong Observatory via DATA.GOV.HK",
  /** Taiwan's warnings from the CWA's open data bucket (docs/alerts.md
   * §10.7); the agency is named as its licence asks. */
  creditsCwaWarnings: "Weather warnings in Taiwan: Central Weather Administration CAP warnings, OGDL-Taiwan 1.0",
  /** The `tw-areas` boundaries the Taiwan warnings are drawn by
   * (docs/alerts.md §9.5). */
  creditsMoiTowns:
    "Warning area boundaries in Taiwan: MOI township boundaries (NLSC), OGDL-Taiwan 1.0, counties merged and tiled by xue",
  /** FMI's global air-quality model; the model name stays as written. */
  creditsSilam: "Air-quality forecast: FMI SILAM v6.1 global 0.2°, CC BY 4.0",
  /** The seasonal run: one forecast nine months deep, so the strip under
   * the track reads in months rather than in days. */
  creditsCfs: "Seasonal forecast: CFSv2, 9 months, 6-hourly",
  creditsEcmwf: "Contains modified ECMWF data, CC BY 4.0",
  creditsMrms: "Radar observations: MRMS, contiguous US",
  creditsNexrad: "Single-site radar: base reflectivity and velocity, US",
  /** The JMA line carries the attribution its terms of use ask for (a
   * source named and the processing noted); the sheet row's name is the
   * agency's website, as the terms spell it. */
  creditsJma: "Radar precipitation: JMA nowcast, Japan (regridded)",
  /** The HKO line, with the sheet row's name, is the attribution the
   * DATA.GOV.HK terms ask for ("Hong Kong Observatory (DATA.GOV.HK)"), the
   * processing noted. */
  creditsHko: "Rainfall nowcast: HKO gridded nowcast, Hong Kong (resampled)",
  /** The CWA line, with the sheet row's name, is the attribution Taiwan's
   * Open Government Data License asks for ("Central Weather
   * Administration"). */
  creditsCwa: "Radar composite: CWA reflectivity mosaic, Taiwan",
  /** The Himawari line names the agency, the spacecraft and the host, and
   * notes the processing, as NOAA's terms ask. */
  creditsHimawari: "Satellite imagery: Himawari-9 AHI, JMA, on NOAA Open Data (reprojected)",
  /** The GOES line names the programme, the two spacecraft by slot and
   * the host; NOAA's open data asks for the source to be named. */
  creditsGoes: "Satellite imagery: GOES-19 East & GOES-18 West ABI, NOAA NESDIS, on NOAA Open Data (reprojected)",
  /** The Meteosat line carries the attribution EUMETSAT's data policy
   * asks for on redistributed data ("Contains modified EUMETSAT Meteosat
   * data [year]"), the licence, and the hourly cadence that licence
   * allows. `{year}` is the year of distribution, the current one, which
   * `applyStaticMessages` stamps at render time so the copy never goes
   * stale. */
  creditsMeteosat:
    "Satellite imagery: contains modified EUMETSAT Meteosat data {year}; Meteosat-12 FCI, hourly cycle, CC-BY-4.0 (reprojected)",
  /** The aurora line names the model and the agency; NOAA's US
   * government work needs no licence but asks for the source. */
  creditsAurora: "Space weather: aurora probability, NOAA SWPC OVATION model",
  creditsEfas: "River discharge: Copernicus EMS EFAS v5, Europe 1′; cases only",
  /** ERA5 is CC-BY-4.0 on the Climate Data Store, which asks for the
   * service to be named; the map line carries the "contains modified"
   * credit itself. */
  creditsEra5: "Reanalysis: Copernicus C3S ERA5 (ECMWF), global 0.25°, hourly, CC-BY-4.0; cases only",
  /** CAMS is CC-BY-4.0 on the Atmosphere Data Store, credited like ERA5. */
  creditsCams: "Aerosol analysis: Copernicus CAMS (ECMWF), global 0.4°, 3-hourly, CC-BY-4.0; cases only",
  /** Météo-France's radiosonde files are under Licence Ouverte 2.0,
   * which asks for the source to be named; the date of the last
   * update is each sounding's own observation time. */
  creditsSounding:
    "Radiosonde soundings: GTS TEMP via WIS2, national met services; France: Météo-France open data (Licence Ouverte 2.0)",
  creditsAirport: "Airport METAR & TAF: world met services via NOAA/NWS AWC",
  creditsFirms: "Active fires: LANCE FIRMS NRT, VIIRS 375 m and MODIS, NASA ESDIS",
  creditsGibs: "Daily imagery: MODIS and VIIRS corrected reflectance, NASA ESDIS",
  creditsRadar: "Radar mosaic",
  creditsBasemap: "Basemap: © OpenStreetMap contributors",
  /** The relief under the fields. Mapterhorn asks for the project to be
   * named; the elevation models behind each region are far too many to list
   * here, so the row links to Mapterhorn's own attribution page, which does. */
  creditsTerrain: "Terrain relief: © Mapterhorn, elevation model sources",
  creditsPeaks: "Mountain peak names & heights: CC0",
  /** The pinned point's and an open case's zone come from tzf-wasm. Its
   * polygons are OpenStreetMap's, built by timezone-boundary-builder,
   * packaged by tzf-dist and read by tzf-rs; all of it is ODbL, which asks
   * the notice to sit where the zone is used. */
  creditsTimezones:
    "Time zones of pinned points and cases: © OpenStreetMap contributors via timezone-boundary-builder, tzf-dist, tzf-rs and tzf-wasm (ODbL)",
  /** The place search's names and centers are Overture Maps divisions,
   * whose OpenStreetMap part is ODbL, ranked with Kontur populations
   * (CC BY 4.0) where Overture has none; the data's NOTICE.md asks for
   * OpenStreetMap, the Overture Maps Foundation and Kontur by name. */
  creditsPlaces:
    "Place search: Overture Maps divisions (ODbL), © OpenStreetMap contributors, Overture Maps Foundation; populations from Kontur (CC BY 4.0)",
  /** The documentation site under /docs/: written in English only, which
   * the row says in every language. */
  creditsDocs: "Specifications, developer notes and the Rust API (English)",
  creditsCode: "Source code: ringsaturn/xue",
  creditsLicences: "Licences of the bundled software and data",
  caseTag: "Case",
  caseSummaryAria: "Case summary",
  runCycle: "Model run",
  // The run picker (runpicker.ts): the live cycle and any other the
  // bucket keeps. "Not latest" stands beside a pinned cycle's stamp in the
  // warning ink; the notice says a pinned cycle was dropped and the view
  // moved to the live one at the same valid time.
  runLatest: "Latest",
  runNotLatest: "Not latest",
  runUpdated: "Data updated",
  runUpdatedNow: "Now on the {run} run",
  runUpdatedDropped: "The {old} run is no longer kept · same valid time",
  // The swipe comparison (swipeview.ts): another run drawn on the
  // right of a split the viewer drags, the view on screen on the left.
  swipe: "Swipe",
  swipeExit: "Close the comparison",
  swipeActive: "Comparing",
  swipeMissing: "no such field",
  swipeGone: "{run} is no longer kept · comparison closed",
  swipeSplitAria: "Comparison split",
  swipeWithAria: "Swipe against {name}",
  // The span on the timeline where the swipe's B has a frame (swipeview.ts::syncTrack),
  // its band's title and the slider's description; {span} is two valid times.
  swipeOverlap: "B has frames: {span}",
  swipeNoOverlap: "No overlapping hours",
  // B drawn from the other of the reflectivity/rain-rate pair, on A's
  // ramp (swipe.ts::zrCounterpart): B's model rate under a radar's dBZ, a
  // radar's dBZ under a model's rate; the title names the relation.
  swipeZrRate: "rain rate as dBZ (Z-R)",
  swipeZrReflectivity: "reflectivity as rain rate (Z-R)",
  swipeZrTitle: "Converted with Marshall–Palmer, Z = 200R^1.6",
  // A record of days (a case whose timeline is `daily`) has no cycle:
  // the line that names one names the days the record spans.
  recordSpan: "Record span",
  // A record of years (`timeline: "yearly"`): what the slider and a printed
  // chart call a frame's year, the label of the line that counts the frame
  // in the record ("46 / 47"), and the strip of decade marks.
  recordYear: "Year",
  recordFrame: "Frame",
  recordDecadesAria: "Decades",
  // An observation dataset has no run cycle and no lead time: the line that
  // names a forecast's cycle names the window's newest observation instead,
  // and a frame is an observation, not a forecast.
  latestObservation: "Latest observation",
  // A nowcast's frames are valid ahead of the clock (the aurora grid is valid
  // when the solar wind it was computed from reaches the Earth), so its newest
  // frame is a forecast a little way off, not an observation.
  latestNowcast: "Latest nowcast",
  awaitingData: "Awaiting data",
  validTimeLabel: "Valid time",
  observationTimeLabel: "Observation time",
  statsAria: "Stats for nerds",
  statsCloseAria: "Close stats",
  bufferedFrames: "Buffered",
  downloadedBytes: "Downloaded",
  formatLabel: "Format",
  // The data card's readout for a session on the Zarr channel — the
  // default wherever a run ships a store; "Xue" is the container a run
  // published before, or `?backend=xue`. A format name is instrument text
  // — "Xue", "Zarr" — so it stays "Zarr" in every locale.
  formatZarr: "Zarr",
  preloadProgressAria: "Forecast data preload progress",
  statDataset: "Dataset",
  statGrid: "Grid",
  statFrameCache: "Frame cache",
  statDecodeTime: "Decode time",
  statDecodeRate: "Decode rate",
  statViewport: "Viewport sampling",
  statConnection: "Connection",
  awaitingManifest: "Awaiting manifest",
  legendPrateAria: "Precipitation rate color scale",
  timelineAria: "Forecast time controls",
  playAnimation: "Play animation",
  pauseAnimation: "Pause animation",
  /** The speed button reads "12 FPS" in every locale (an instrument value,
   * like the forecast hour); only its accessible name is translated. */
  playbackSpeed: "Playback speed",
  /** The corner button that opens the export sheet (a long press saves
   * again with the last settings); while a file is being made it opens the
   * sheet again, where the export can be cancelled. The sheet's format, size and rate options
   * ("GIF", "1080P", "12 FPS") stay as the instrument reads them; its
   * captions are short sentence-case labels like the other sheet headings.
   * `exportSummary` says what the file will come to: `{size}` reads
   * `1920×1080`, `{bytes}` `14 MB`. */
  exportOpenAria: "Export the loop",
  exportSheetAria: "Export the loop",
  exportHeading: "Export",
  exportFormat: "Format",
  exportSize: "Size",
  exportFps: "Rate",
  exportRange: "Frames",
  exportFrom: "From",
  exportTo: "To",
  exportRun: "Export",
  /** The export sheet's second action: the map as a printed chart, on a
   * white sheet with the controls gone. */
  exportPrint: "Print chart",
  /** The export sheet's still: the frame on screen as a PNG, legend and
   * credits burnt in. */
  exportImage: "Save image",
  /** The print button while the paper chart is made ready. */
  exportPrintPreparing: "Preparing…",
  /** The print button once the chart is ready but the phone needs a
   * fresh tap to open the print dialog. */
  exportPrintReady: "Tap to print",
  exportCancel: "Cancel",
  exportSummary: "{size}, {frames} frames, {seconds} s, about {bytes}",
  exportCapturing: "Capturing {done}/{total}",
  exportEncoding: "Encoding {percent}%",
  exportFailed: "Export failed",
  readingManifest: "Loading manifest",
  forecastHourAria: "Forecast hour",
  /** The title over the timeline's readout, beside `forecastHourAria` (a
   * forecast), `validTimeLabel` (a case's) and `recordYear` (a record of
   * years): an observation window, a nowcast, a record of days. The column
   * is about 128 px wide. */
  leadObserved: "Observed",
  leadNowcast: "Nowcast",
  leadDate: "Date",
  forecastDaysAria: "Daily forecast segments",
  observationDaysAria: "Daily segments",
  mapMenuAria: "Map options",
  menuStats: "Stats for nerds",
  menuCopyDebug: "Copy debug info",
  errorTitle: "Data unavailable",
  retry: "Retry",
  /** The language picker: a round icon button in the top-right column and a
   * panel of endonyms under it. The endonyms themselves are never
   * translated — each language names itself, in its own script — so the only
   * copy here is the word "Language" on the trigger and the panel heading.
   * The heading is a sheet heading, in sentence case like the model
   * sheet's. */
  langPickerAria: "Language",
  langPickerHeading: "Language",
  themeToggleAria: "Toggle light / dark",
  /** The settings sheet behind the gear in the top-right row: the theme,
   * the language, the display units (a preset, then one row per quantity
   * whose unit symbols are never translated), the coordinate grids (MGRS is
   * a code and stays as is) and the format a pinned point's coordinates are
   * written in. Captions are short sheet captions, sentence case. */
  settingsAria: "Settings",
  settingsHeading: "Settings",
  settingsTheme: "Appearance",
  settingsThemeLight: "Light",
  settingsThemeDark: "Dark",
  settingsLanguage: "Language",
  /** The clock row: `Auto` follows the pinned point (the hint is its tooltip), `Local` holds the device's zone and is followed by its offset, UTC is a code; `zoneOther` heads the list of every IANA zone. */
  settingsZone: "Time zone",
  zoneAuto: "Auto",
  zoneAutoHint: "Your device's zone, or the event's own in a case; the pinned point's while a point is pinned",
  zoneLocal: "Local",
  zoneOther: "Other zone",
  settingsUnits: "Units",
  unitsAuto: "Auto",
  unitsMetric: "Metric",
  unitsImperial: "Imperial",
  unitTemperature: "Temperature",
  unitWind: "Wind",
  unitPressure: "Pressure",
  unitPrecipitation: "Precipitation",
  unitHeight: "Height",
  unitDistance: "Distance",
  settingsGrid: "Grid",
  gridLatlon: "Lat / lon",
  settingsCoordinates: "Coordinates",
  coordsLatlon: "Lat / lon",
  /** The view tile under the zoom buttons (viewcontrol.ts): the globe, the
   * 3D relief and its cast shadows as switches, then back to north and back to a flat camera —
   * the last two shown only while the map is turned or tilted — and the
   * ruler and the area tool (measure.ts), whose names say how to end a
   * shape. Tooltips and accessible names. */
  /** The locate button on the map's control column (main.ts): flies to
   * the reader's position; the second name replaces it when that fails. */
  viewLocateAria: "Show my location",
  viewLocateFailed: "Location unavailable",
  /** The place search on the map's control column (map/placesearch.ts) and
   * on the compare page: the magnifier's name and the field's, the field's hint, and the
   * one row shown when nothing matches or the search could not load. */
  placeSearchAria: "Find a place",
  placeSearchPlaceholder: "City, region or country",
  placeSearchEmpty: "No place found",
  placeSearchFailed: "Place search unavailable",
  viewGlobeAria: "Globe",
  /** The view tile's last button on a phone (map/viewcontrol.ts): it opens
   * the switches folded behind the globe. */
  viewMoreAria: "More map tools",
  viewTerrainAria: "3D terrain",
  viewContoursAria: "Contour lines",
  viewResetNorthAria: "Reset to north",
  viewResetPitchAria: "Reset tilt",
  viewBoxAria: "Storm close-up: drag a box over it",
  viewSectionAria: "Vertical section: drag a line",
  viewDistanceAria:
    "Measure distance: click points, click the last again to finish; with 3D terrain, click the end again for the elevation profile",
  viewAreaAria: "Measure area: click corners, click the first or last again to finish",
  /** A finished distance's reading on the map, under its length (the
   * horizontal distance on the WGS84 ellipsoid): the length along the
   * ground with the climb and the descent, the straight line between the
   * two ends at their heights, and the spacing the DEM was read at — a
   * surface length depends on it. Short: they are map labels. */
  measureSurface: "Along the ground {length} · ↑{climb} ↓{descent}",
  measureStraight: "Straight line {length}",
  measureDem: "DEM sampled every {resolution}",
  /** The profile card's chart, with the 3D terrain on: its accessible
   * name. */
  measureProfileAria: "Elevation along the line",
  /** The vertical cross-section's panel (features/crosssection/panel.ts). The title
   * is the words of the tool's name; the notices beside it say what the
   * chart is waiting for or lacks, and the ones a drag shows (shortened, too
   * short, ends opposite, off the map) are read beside the pointer: short.
   * `{model}` is the dataset's label, `{length}` a distance with its unit. */
  sectionTitle: "Vertical section",
  sectionCloseAria: "Close the section",
  sectionLoading: "Loading {percent}%",
  sectionNoModel: "No vertical section for {model}",
  sectionNoRun: "This run has no vertical data yet",
  sectionNoRanges: "The data server does not answer partial reads",
  sectionFailed: "The section could not be read",
  sectionNoFrame: "No data at this time",
  sectionClamped: "Shortened to {length}",
  sectionTooShort: "Too short: at least {length}",
  sectionAntipodal: "Ends too nearly opposite on the globe",
  sectionOffMap: "Not on the map",
  /** Its controls: the fill is a select (the temperature, humidity and
   * theta-e rows reuse the field sheet's names), the rest are chips, as short
   * as they read. `{freezing}` as above. θ and θe are never translated. */
  sectionFillAria: "Fill",
  sectionFillWind: "Wind speed",
  sectionFillCross: "Wind across the section",
  sectionIsotachs: "Isotachs",
  sectionZeroLine: "{freezing} line",
  sectionThetaAria: "Potential temperature",
  sectionBarbs: "Wind barbs",
  sectionTopAria: "Top of the chart",
  sectionPlotAria: "Section chart; the arrow keys move the crosshair",
  /** On the chart and under it. The cross component's sign: positive blows
   * out of the page, towards whoever is looking at the chart. The terrain is
   * the model's own, on its grid step (`0.25°`). */
  sectionBelowGround: "Below ground · surface {pressure}",
  sectionCrossNote: "positive out of the page",
  sectionTerrainNote: "Model terrain ({step})",
  /** The workbench (`/workbench`). The three coordinates are named in the bar
   * as short as they read; the heads of the three charts say which of them a
   * chart holds. `{run}` is a run's name (`GFS 2026-11-26 12Z`), `{distance}` a
   * length with its unit, `{place}` a position. */
  wbTitle: "Workbench",
  wbMetaDescription:
    "A forecast read in depth along a line or at a point: the vertical section, the sounding and the hours ahead on one pressure axis.",
  wbNotes: "About this profile",
  wbProfileAria: "Sounding chart of the place and time chosen",
  wbWhere: "Where",
  wbWhen: "When",
  wbHeight: "Height",
  wbFromA: "{distance} from A",
  wbCell: "Grid cell {place}",
  wbBlended: "Interpolated along the line",
  wbAlong: "Along the line",
  wbHere: "Here and now",
  wbThrough: "Through time",
  wbOpenMap: "Show on the map",
  wbCopyLink: "Copy link",
  wbLinkCopied: "Link copied",
  wbOpening: "Opening {model}",
  wbNewRun: "{run} has arrived",
  wbTakeRun: "Switch to {run}",
  wbRunReplaced: "The earlier run is gone; now showing {run}",
  wbLine: "Line",
  wbPoint: "Point",
  wbShapeAria: "Section along a line, or a single point",
  wbModelAria: "Model",
  wbBack: "Back along the line",
  wbForward: "On along the line",
  wbEarlier: "Earlier",
  wbLater: "Later",
  wbLower: "Lower",
  wbHigher: "Higher",
  wbLaneTemperature: "Temperature · dew point",
  wbLaneWind: "10 m wind · gust",
  wbLanePressure: "Sea-level pressure",
  wbLaneRain: "Precipitation, at the instant",
  wbTimeOutside: "That time is outside this run; showing the nearest",
  wbThroughAria: "Time–height chart; left and right change the time, up and down the height",
  wbLanesAria: "Surface values; left and right move along the axis",
  wbProbeAria: "The place read",
  wbEndAria: "End {letter} of the line",
  wbNoMap: "The map needs WebGL; the charts do not",
  wbUseModel: "Open {model} instead",
  wbSpanAria: "Hours shown",
  wbMapSizeAria: "Map size",
  wbMapMost: "Mostly map",
  wbMapEven: "Map and charts alike",
  wbChartsMost: "Mostly charts",
  wbMapIsotherms: "isotherms every 5 °C",
  wbDays: "{count} days",
  /** The wind layer's own control, in the transport capsule: the colored
   * speed field is always drawn, and this turns the particle animation over
   * it on and off. Icon-only, like the three circles above, so the name is
   * carried by the accessible label and a visually hidden word. */
  particlesToggle: "Particles",
  particlesToggleAria: "Toggle wind particle animation",
  /** `{freezing}`, `{fwGust}` and `{distanceUnit}` are filled by `t` in
   * the viewer's units (0 °C or 32 °F, 10 m/s or 22 mph, km or mi): keep
   * them as whole words a number-and-unit can stand in for. */
  phaseToggle: "Precipitation phase and {freezing} line",
  phaseToggleAria: "Toggle precipitation phase and the {freezing} line",
  glyphPhase: "P",
  varPhase: "RAIN/SNOW",

  dataInterrupted: "Data loading interrupted",
  /** The error card on a local server only (`main.ts::showError`); the
   * deployed site shows the message alone. */
  errorHint: "{message}. Make sure make mvp has been run and the page is served via make serve.",
  loadFailed: "Load failed",
  /** The map's WebGL context is lost again on every restore (a wedged GPU
   * process); only restarting the browser brings it back. */
  webglLost: "WebGL unavailable: quit the browser fully and reopen it",
  saveData: "saver",
  debugCopied: "Debug info copied",
  copyFailed: "Copy failed",
  bundleResident: "Bundle fully buffered",
  // A narrowed view fetches only the tiles it shows, so it never reaches
  // whole-bundle residency — and saying so beats a progress bar that stalls.
  viewportResident: "Viewport fully buffered",
  streamingOnDemand: "Streaming on demand",
  receivingBundle: "Receiving forecast bundle",
  receivingBundlePercent: "Receiving bundle {percent}%",
  readingIndex: "Reading data index",
  initializingDecoder: "Initializing decoder",
  framesReady: "{count} frames ready",
  readingData: "Loading data",
  bundleLoadFailed: "Forecast bundle failed to load",
  workerStartFailed: "Decode worker failed to start",
  workerUnresponsive: "Decode worker stopped responding",
  decodeFailed: "Decode failed",
  frameDecodeFailed: "Frame decode failed: {message}",
  legendAria: "{label} color scale",
  // The precipitation setup's key: one row per derived
  // layer beside its swatch, under the fill's bar. Short — a noun phrase
  // that fits on one line at 10px mono next to a 10px square.
  legendInflow: "Warm moist inflow",
  legendFront: "Frontal zone (θe gradient)",
  legendHotspot: "Fire hotspot (3.9 µm contextual test)",
  legendFfwi: "Fosberg fire weather index",
  legendFwalert: "RH under 30 % with gusts of {fwGust} or more",
  /** The Dust RGB's key: what each colour of the composite is a sign
   * of, one row per swatch in place of the bar (the GOES-R Quick Guide's
   * reading). Short noun phrases, one line at 10px mono. */
  legendDustDust: "Dust",
  legendDustThickHigh: "Thick high cloud",
  legendDustThinHigh: "Thin high cloud",
  legendDustMid: "Mid-level cloud",
  legendDustLow: "Low warm cloud",
  legendDustDesert: "Hot desert surface",
  legendDustSurface: "Sea and vegetated land",
  legendTruecolorCloud: "Cloud and snow",
  legendTruecolorSea: "Sea",
  legendTruecolorLand: "Land and vegetation",
  legendTruecolorNightCloud: "Cloud at night (infrared)",
  legendTruecolorNightGround: "Clear sky at night",
  /** The precipitation type's key: one row per WMO code table 4.201 class
   * GFS reports, in place of the bar (the field is categorical). Short noun
   * phrases, one line at 10px mono; "no precipitation" has no swatch. */
  legendPtypeRain: "Rain",
  legendPtypeFreezingRain: "Freezing rain",
  legendPtypeSnow: "Snow",
  legendPtypeIcePellets: "Ice pellets",
  legendPtypeWetSnow: "Wet snow",
  legendPtypeFreezingDrizzle: "Freezing drizzle",
  legendPhaseMix: "Sleet / rain to snow",
  legendPhaseFrostLine: "Freezing line ({freezing})",
  legendPhaseFreezingZone: "Freezing rain zone",
  /** The EFAS return-period classes, each the flood level a river cell's
   * discharge has reached; the years stay numerals. */
  legendDisrpBelow: "Below 1.5-year level",
  legendDisrp1p5: "≥ 1.5-year level",
  legendDisrp2: "≥ 2-year level",
  legendDisrp5: "≥ 5-year level",
  legendDisrp20: "≥ 20-year level",
  /** The turbulence key's intensity words (ICAO's light / moderate /
   * severe, with the WAFS severe-forecast threshold splitting moderate);
   * the EDR span after each word is appended untranslated. Keep them as
   * short as an aviation report says them. */
  legendCatLight: "Light",
  legendCatModerate: "Moderate",
  legendCatModerateSevere: "Moderate–severe",
  legendCatSevere: "Severe",
  varLabelTmp2m: "2 m temperature",
  /** The 2 m temperature's departure from the mean of a reference
   * period: a difference, in the temperature's unit. */
  varLabelTmpa2m: "2 m temperature anomaly",
  varLabelPrate: "Precipitation rate",
  /** The precipitation setup: the rate with the pressure, the flow, the
   * warm moist inflow and the frontal zone that make it. */
  varLabelPrecipSetup: "Precipitation setup",
  /** An ensemble statistic's name, built on the quantity's own label
   * (`{label}`); `{n}` is the percentile. The probability names its
   * window in hours and its threshold in millimetres. */
  varLabelPercentile: "{label}, {n}th percentile",
  varLabelSpread: "{label}, ensemble spread",
  varLabelProbability: "Probability of {hours}-hour precipitation above {threshold} mm",
  varLabelDswrf: "Solar radiation",
  varLabelWind10m: "10 m wind",
  varLabelWind80m: "80 m wind",
  varLabelWind100m: "100 m wind",
  varLabelCref: "Composite radar reflectivity",
  varLabelRefl3d: "3D radar reflectivity",
  varLabelCloud3d: "3D cloud water",
  varLabelOrog: "Orography",
  varLabelAurora: "Aurora visibility probability",
  varLabelDis06: "River discharge (6 h mean)",
  varLabelDisrp: "Return-period class",
  varLabelUpstream: "Upstream area",
  varLabelIr104: "Infrared imagery (10.4 µm brightness temperature)",
  varLabelIr039: "Shortwave infrared (3.9 µm brightness temperature)",
  varLabelDustrgb: "Dust RGB (infrared composite)",
  varLabelDustcf: "DEBRA dust confidence",
  varLabelZhouye: "ZHOUYE dust confidence",
  varLabelTruecolor: "True colour by day, infrared cloud by night",
  varLabelGust: "Wind gust",
  varLabelTcdc: "Total cloud cover",
  varLabelCape: "Convective available potential energy",
  varLabelCin: "Convective inhibition",
  varLabelVis: "Visibility",
  varLabelDpt2m: "2 m dew point",
  varLabelRh2m: "2 m relative humidity",
  varLabelAptmp2m: "2 m apparent temperature",
  varLabelLcdc: "Low cloud cover",
  varLabelMcdc: "Middle cloud cover",
  varLabelHcdc: "High cloud cover",
  // Precipitable water is the vapour column's depth; the boundary layer
  // height is a depth too; the precipitation type is the categorical field
  // the four flags are combined into.
  varLabelPwat: "Precipitable water",
  varLabelHpbl: "Planetary boundary layer height",
  varLabelPtype: "Precipitation type",
  varLabelCpofp: "Percent of frozen precipitation",
  varLabelFzlvl: "Height of the {freezing} level",
  // The ocean set. The skin temperature is one field that is the SST over
  // water and the ground's skin over land; the label says both, since the
  // tile reads "SST".
  varLabelTmpsfc: "Sea surface temperature (skin temperature over land)",
  varLabelIcec: "Sea ice cover",
  varLabelIcetk: "Sea ice thickness",
  /** The wave vector: the height as the fill, the direction as particles —
   * the label names both, since the tile reads "WAVE HEIGHT". */
  varLabelWave: "Waves: significant height and direction",
  varLabelHtsgw: "Significant wave height",
  varLabelPerpw: "Primary wave period",
  varLabelDirpw: "Primary wave direction",
  /** The wind sea and the first swell partition, drawn like the waves:
   * the vector labels name height and direction both. */
  varLabelWindwave: "Wind sea: significant height and direction",
  varLabelSwell: "Swell: significant height and direction (first partition)",
  /** The wave family's chips and level-row glyphs ("WAVE" is the
   * family code): short, a chip each. */
  waveChipHeight: "HEIGHT",
  waveChipPeriod: "PERIOD",
  waveChipWindSea: "WIND SEA",
  waveChipSeaPeriod: "SEA PERIOD",
  waveChipSwell: "SWELL",
  waveChipSwellPeriod: "SWELL PERIOD",
  varLabelWvhgt: "Significant height of wind waves",
  varLabelWvper: "Mean period of wind waves",
  varLabelWvdir: "Direction of wind waves",
  varLabelSwhgt: "Significant height of swell (first partition)",
  varLabelSwper: "Mean period of swell (first partition)",
  varLabelSwdir: "Direction of swell (first partition)",
  // The aerosol set: the optical depth at 550 nm for the whole column and
  // by species, and the surface particulate concentrations by size cut.
  varLabelAod: "Aerosol optical depth at 550 nm",
  varLabelAoddust: "Dust optical depth",
  varLabelAodsalt: "Sea salt optical depth",
  varLabelAodsulf: "Sulphate optical depth",
  varLabelAodorg: "Organic carbon optical depth",
  varLabelAodbc: "Black carbon optical depth",
  varLabelPm25: "PM2.5 surface concentration",
  varLabelPm10: "PM10 surface concentration",
  varLabelPm10dust: "Dust PM10 surface concentration",
  // The surface dust concentration of every particle size, as a dust
  // model forecasts it: not the PM10 cut above.
  varLabelDustsfc: "Surface dust concentration",
  varLabelSmokesfc: "Near-surface smoke concentration",
  varLabelDustfine: "Near-surface fine dust concentration",
  varLabelDustcoarse: "Near-surface coarse dust concentration",
  varLabelAotk: "Aerosol optical thickness",
  // The soil layers, by index from the surface down: the depths are the
  // source's (GFS 0–10/10–40/40–100/100–200 cm, IFS 0–7/7–28/28–100/
  // 100–289 cm), so no label names one.
  varLabelTsoil1: "Soil temperature, layer 1",
  varLabelTsoil2: "Soil temperature, layer 2",
  varLabelTsoil3: "Soil temperature, layer 3",
  varLabelTsoil4: "Soil temperature, layer 4",
  varLabelSoilw1: "Volumetric soil moisture, layer 1",
  varLabelSoilw2: "Volumetric soil moisture, layer 2",
  varLabelSoilw3: "Volumetric soil moisture, layer 3",
  varLabelSoilw4: "Volumetric soil moisture, layer 4",
  varLabelPrmsl: "Mean sea level pressure",
  // One string for eight levels: pressure.ts and levels.ts substitute {level}.
  varLabelHeightAtLevel: "{level} hPa geopotential height",
  varLabelTempAtLevel: "{level} hPa temperature",
  varLabelRhAtLevel: "{level} hPa relative humidity",
  varLabelSpfhAtLevel: "{level} hPa specific humidity",
  varLabelWindAtLevel: "{level} hPa wind",
  varLabelQfluxAtLevel: "{level} hPa water vapour flux",
  varLabelVvelAtLevel: "{level} hPa vertical velocity",
  varLabelRelvAtLevel: "{level} hPa relative vorticity",
  varLabelThetaeAtLevel: "{level} hPa equivalent potential temperature",
  varLabelCatAtLevel: "{level} hPa clear-air turbulence (EDR)",
  webglUnavailable: "This browser does not provide a WebGL2 context",
  pointerRequestFailed: "Live pointer request returned HTTP {status}",
  manifestRequestFailed: "Manifest request returned HTTP {status}",
  bundleRequestFailed: "Bundle request returned HTTP {status}",
  bundleTooLong: "Bundle exceeds the length declared by the manifest",
  bundleLengthMismatch: "Bundle length does not match the manifest",
  bundleChecksumMismatch: "Bundle checksum mismatch",
  bundleRunMismatch: "Bundle run cycle does not match the manifest",
  bundleMissingVariable: "Bundle is missing variable {id}",
  manifestMissingBundle: "Manifest has no bundle for variable {id}",
  // The geostationary mosaic could open none of its members: every pointer
  // missing or every manifest refused.
  mosaicNoMembers: "No satellite dataset of the mosaic is available",

  // The point probe: click the map to read one grid cell across the axis.
  // Its heading ("POINT") and every number stay English, like the rest of
  // the instrument panel; only the prose below the chart is translated.
  probeAria: "Point data series",
  /** Beside the count of frames read, while the series is short of some:
   * `probeHint` where decoded frames fill it in, `probeReading` where one
   * read brings the whole axis. */
  probeHint: "Play or scrub to fill the series",
  probeReading: "Reading the series",
  /** Over the capsule until the reader has pinned a point; the second is
   * for a finger. One short line. */
  pinHint: "Click the map to read a point's time series",
  pinHintTouch: "Tap the map to read a point's time series",
  probeOutside: "Outside this dataset's grid",
  probeNoData: "No data at this frame",
  probeAwaiting: "Waiting for this frame",
  /** The centre of the model cell the probe's readings are for, beside the
   * clicked point's own coordinates: the two are different places. */
  probeCell: "Cell {position}",
  /** The model's own terrain height, read beside the DEM's (`probeDemLabel`):
   * the two elevations the pin stands together, and the pair a terrain
   * correction is the difference of. Each names its source so neither is
   * mistaken for the other. */
  probeModelElevationLabel: "Model",
  /** The relief the map draws, read beside the model's own terrain. An
   * acronym the field reads as itself in every language, so the dictionary
   * carries the same three letters throughout. */
  probeDemLabel: "DEM",
  probeCloseAria: "Close point data",
  /** A phone's panel takes half the screen, so the map and the pin stay in
   * view above it; this button gives it the whole height and takes it back.
   * Screen-reader copy only. */
  probeGrowAria: "Show the whole panel",
  probeShrinkAria: "Shrink the panel to half the screen",
  /** The close button of the sounding's card beside the map, on a wide
   * screen. Screen-reader copy only. */
  soundingCloseAria: "Close the sounding",
  /** The pages of the pinned point's panel where it shows one at a time
   * (a phone, a narrow window): the forecast rows over the time axis, and
   * the observations of the station nearby. The sounding's page takes
   * `stationSounding`. Short: three of them share a phone's width. */
  probeTabSeries: "Time series",
  probeTabObservations: "Observations",
  /** The close button on a map card (a storm point, a station, a fire,
   * the warnings in force at a spot). Screen-reader copy only. */
  cardCloseAria: "Close card",

  // The letter on a pressure center, following each country's own chart
  // convention: H/L in English, 高/低 on a Chinese or Japanese chart, 고/저
  // in Korean, H/T in German, A/D in French, A/B in Spanish and Portuguese,
  // В/Н in Russian. Either way it is the one glyph on the map that is not a
  // number.
  centerHigh: "H",
  centerLow: "L",

  // Historical showcase: the list page and the viewer's case banner. The
  // footer link keeps the footer's code-word style in English.
  showcaseLink: "Cases",
  showcaseBack: "← All cases",
  showcaseHome: "Live forecast",
  showcaseHeading: "Weather events, replayed",
  showcaseMetaDescription:
    "Replays of past weather events: cropped forecast and radar datasets for typhoons, rainstorms, heatwaves and more",
  showcaseLoading: "Loading case catalog",
  showcaseEmpty: "No cases published yet",
  showcaseLoadFailed: "Case catalog failed to load: {message}",
  showcaseCaseMissing: "No showcase case named {id}",
  showcaseEventLabel: "Event",
  showcaseRunLabel: "Run",
  showcaseSeriesLabel: "Start",
  showcaseRangeLabel: "Range",
  showcaseSpanLabel: "Span",
  showcaseRegionLabel: "Region",
  showcaseGridLabel: "Grid",
  showcaseSizeLabel: "Size",
  showcaseHours: "{count} h",
  showcaseCaseAria: "Open case {title}",
  showcaseListAria: "Showcase case list",
  /** The section under the cases that links projects built on Xue's
   * format and viewer elsewhere. */
  showcaseBuiltOn: "Built on Xue",
  showcaseHongSummary:
    "Hong: GraphRiverCast daily global river discharge, depth and storage, 2000–2019, on Xue's stores and viewer. An independent project.",

  /** The tropical cyclone marks: the rail tile (its gloss and glyph — the
   * CJK locales use their one character for a typhoon, the others C for
   * cyclone, a letter CAPE shares the way solar and skin share S), the
   * storm sheet's heading, groups, rows and chips. Agency
   * and model codes (`NHC`, `JTWC`, `GEFS`) and a storm's class as its
   * centre spells it (`TS`, `TY`) are instrument text and stay as they
   * are. `{count}` is a number. */
  tcTileTip: "Tropical cyclones",
  varTc: "TRACKS",
  glyphTc: "C",
  tcSheetAria: "Tropical cyclones",
  tcHeading: "Tropical cyclones",
  tcAllSystems: "All named systems",
  tcNone: "No active systems",
  tcUnnamed: "Unnamed system",
  tcDisturbances: "Disturbances and depressions",
  tcPotential: "Potential systems",
  tcPotentialShow: "Show {count} model-only systems",
  tcModelOnly: "model only",
  tcAgencies: "Official forecasts",
  tcModels: "Model tracks",
  tcMembers: "Ensemble members",
  tcBest: "Best track",
  tcOptionsAria: "Storm options",

  /** The past tropical cyclones (typhoon.html), linked from the showcase
   * header: the map page's panel picking a storm from the archive by
   * season and basin, the slider over its issue times, the track switches
   * and the table of track errors in km. ATCF ids, basin codes (`WP`), agency and model
   * codes and the truth keys (`USA`, `JMA`) are instrument text and stay as
   * they are. `{name}` is a storm's name with its id, `{id}` an ATCF id. */
  tcHistoryHeading: "Past tropical cyclones",
  tcHistoryIntro:
    "The archive's storms: the centres' best tracks and, where archived, each forecast made for them and how far it missed.",
  tcHistorySeasonsAria: "Season",
  tcHistoryBasinsAria: "Basin",
  tcHistoryAll: "All",
  /** Under the basins on a season: the tracks on the map and what a pick does. */
  tcHistorySeasonHint:
    "{count} storms on the map. Point at a track for its name; pick a track or a row to open the storm.",
  /** On a storm: back to its season’s tracks; the page puts an arrow before it. */
  tcHistorySeasonBack: "All tracks of {season}",
  tcHistoryEmpty: "No storms with forecasts in this season and basin",
  tcHistoryStormAria: "Open {name}",
  tcHistorySouthernNote:
    "Southern hemisphere seasons run from July to June and are named after the year they end in: the {season} season is {from} to {to}.",
  tcHistoryEarlyNote:
    "Before the modern satellite era (1980 in IBTrACS), tracks and intensities are less certain. Storms with no wind speed this season: {missing} of {count}.",
  tcHistoryDuplicateNote:
    "IBTrACS warns that some storms before 1950 were not matched, so one storm can appear several times and the count runs high.",
  tcPageMetaDescription:
    "A past tropical cyclone: the centres' best tracks, every archived forecast made for it, and how far each one missed.",
  tcPageLoading: "Loading storm",
  tcPageMissing: "No archived storm named {id}",
  tcPageFailed: "Storm failed to load: {message}",
  tcPageIssue: "Time",
  tcPageNoForecast: "no forecast starts here",
  tcPagePrev: "Earlier forecast",
  tcPageNext: "Later forecast",
  tcPageSources: "Tracks shown",
  tcPageErrorsHeading: "Track error, {distanceUnit}",
  tcPageTruth: "Against the best track of",
  tcPageSource: "Source",
  tcPageErrorsMean: "Mean over the storm",
  tcPageErrorsThis: "The forecast on the map",
  tcPageErrorsNone: "No forecast of this storm has been verified against this best track yet",
  tcPageNote:
    "Distance to the best track at the synoptic hours, counted only while the system is a tropical or subtropical cyclone; an ensemble is scored by its mean. The official forecasts are set beside models started at the same hour, which finished after the official forecast was written.",
  tcPageId: "ATCF id",
  tcPageArchiveId: "Archive id",
  tcPageSourcesHeading: "Data sources",
  tcPageCuratedNote:
    "The CURATED track is no agency's best track: it was reconstructed for this archive from the sources below. What they do not measure is left empty.",
  tcPageUsePosition: "Position",
  tcPageUsePressure: "Pressure",
  tcPageUseWind: "Wind",
  tcPageUseCheck: "Cross-check",
  tcPageLife: "Life",
  tcPagePeak: "Peak wind",
  tcPageMinPressure: "Lowest pressure",
  tcPageForecasts: "Forecasts",
  tcCardSeasons: "Seasons",
  tcCardStorms: "Storms",
  tcPageDetails: "Storm page",
  tcPageSeasonList: "All storms of the season",
  tcCardBrowse: "Browse by season",
  tcPageRadii: "Wind radii",
  tcLegendIntensity: "Intensity: US best track, 1-min wind",

  /** The point products drawn as station marks over whatever is on
   * screen (`docs/sounding.md`, `docs/airport.md`, `docs/synop.md`): the
   * rail tiles —
   * their gloss and glyph, the CJK locales using their own character the
   * way the storm tile does — and the card a clicked mark opens. A
   * station's identifiers (an ICAO id, a WMO number), the flight
   * categories (`VFR`, `LIFR`), `METAR` and every unit (`hPa`, `gpm`,
   * `m/s`) are instrument text and stay as they are; these are the words
   * around them. "Precipitable water" is the depth of the vapour column,
   * "Levels" the number of levels the published ascent carries. The
   * surface stations' tile is national weather-station networks (AMeDAS
   * first); "Station pressure" is the pressure at the station's own
   * height, as opposed to the sea-level reduction, and a network's credit
   * line on the card stays as the network words it. */
  soundingTileTip: "Radiosonde soundings",
  varSounding: "UPPER AIR",
  glyphSounding: "S",
  airportTileTip: "Airport observations",
  varAirport: "METAR",
  glyphAirport: "A",
  synopTileTip: "Surface weather stations",
  varSynop: "SURFACE",
  glyphSynop: "W",
  radarTileTip: "Single-site radar",
  varRadarSite: "SITE",
  glyphRadarSite: "D",
  radarLatest: "newest",
  radarCloseAria: "Back to the mosaic",
  radarReflectivity: "Reflectivity",
  radarVelocity: "Velocity",
  stationSounding: "Sounding",
  stationAirport: "Airport",
  stationObserved: "Observed",
  stationFreezingLevel: "Freezing level",
  stationPw: "Precipitable water",
  stationCategory: "Flight category",
  stationVisibility: "Visibility",
  stationQnh: "QNH",
  stationLevels: "Levels",
  stationSynop: "Weather station",
  stationHumidity: "Humidity",
  stationPrecipitation: "Precipitation",
  stationPressure: "Station pressure",
  stationSeaLevelPressure: "Sea-level pressure",
  stationSunshine: "Sunshine",
  stationSnowDepth: "Snow depth",
  /** A tide gauge's water level, which the product gives above the
   * network's chart datum (docs/synop.md §2), not above mean sea level. */
  stationTide: "Tide (above chart datum)",
  stationElevation: "Elevation",
  /** The card's button: pins the probe on the station, and for a sounding
   * also opens the chart under the panel. */
  stationOpenSounding: "Open sounding",
  stationPinHere: "Pin here",
  /** On an airport's card when the airport has a static page of its own
   * (`/airports/<icao>`): the link to it. */
  stationAirportPage: "Airport page →",
  /** The station card's 24-hour charts: their title and two row labels. */
  stationLast24h: "Last 24 h",
  stationTemperature: "Temperature",
  stationWind: "Wind",

  /** The active fire marks (`docs/fire.md`): satellite fire detections from
   * NASA FIRMS over the day before the playhead. "Radiative power" is the
   * fire radiative power the product carries (MW); the confidence words
   * are the product's own low / nominal / high classes, and the overpass
   * is the satellite's day or night pass. The sensor names (`VIIRS
   * NOAA-20`) and the credit line stay as the product words them. */
  fireTileTip: "Active fires (NASA FIRMS, last 24 h)",
  varFire: "FIRMS",
  glyphFire: "F",
  fireDetection: "Active fire",
  fireAcquired: "Acquired",
  fireRadiativePower: "Radiative power",
  fireBrightness: "Brightness temperature",
  fireConfidence: "Confidence",
  fireConfidenceLow: "low",
  fireConfidenceNominal: "nominal",
  fireConfidenceHigh: "high",
  fireOverpass: "Overpass",
  fireDay: "day",
  fireNight: "night",
  /** The air-quality stations (`docs/aq.md`): monitoring stations of
   * national networks (US EPA AirNow, Hong Kong EPD), drawn as dots
   * coloured by the station's current PM2.5 concentration. Never call it an
   * index or "AQI": the product publishes concentrations only, and the
   * networks' terms forbid publishing a derived index. `PM2.5`, `PM10`,
   * `O₃` and units are instrument text. "Agency" is the body that runs the
   * station and owns its data; "Network" the national network it reports
   * through. The preliminary note is what the networks' terms require a
   * display of their real-time data to say. `{km}` is a distance. */
  aqTileTip: "Air quality stations (PM2.5)",
  varAq: "PM2.5",
  glyphAq: "Q",
  aqStation: "Air quality",
  aqAgency: "Agency",
  aqNetwork: "Network",
  aqPreliminary: "Preliminary data: not validated, subject to change",
  aqNearest: "Nearest air-quality station, {distance}",
  /** The weather warnings (`docs/alerts.md`): every warning a national
   * service (US NWS, JMA, ECCC, Europe's through MeteoAlarm) has in force
   * now, drawn as areas on one 1–5 level scale; a snapshot of now, not of
   * the forecast hour on screen. The event names on the card are the services' own and are not
   * translated; the category words are this product's sixteen classes. A
   * JMA warning is in force until it is lifted ("until cancelled"). */
  alertsTileTip: "Weather warnings in force now",
  varAlerts: "WARNINGS",
  glyphAlerts: "!",
  alertsCardTitle: "Warnings",
  alertsInForceNow: "In force now",
  alertsAsOf: "as of {time}",
  alertsLevel: "Level {level}",
  alertsUntilCancelled: "until cancelled",
  alertsIssued: "issued {time}",
  /** Under the warnings card: a second click on the same area pins the point. */
  alertsClickAgain: "Click the area again for this point's data",
  alertCategoryRain: "Heavy rain",
  alertCategoryFlood: "Flood",
  alertCategoryLandslide: "Landslide",
  alertCategoryWind: "Wind",
  alertCategoryThunderstorm: "Thunderstorm",
  alertCategorySnowIce: "Snow and ice",
  alertCategoryHeat: "Heat",
  alertCategoryCold: "Cold",
  alertCategoryFog: "Fog",
  alertCategoryDust: "Dust",
  alertCategoryFire: "Fire weather",
  alertCategoryAir: "Air quality",
  alertCategoryCoastal: "Coastal",
  alertCategoryMarine: "Marine",
  alertCategoryTsunami: "Tsunami",
  alertCategoryOther: "Other",
  /** A showcase case's markers (`casemarkers.ts`): labelled points of
   * context on the map. The kind word heads the card a marker opens;
   * `markerSources` heads its list of links; `caseMarkersAria` names
   * the list of markers under the case summary. */
  markerPlace: "Place",
  markerEvent: "Event",
  markerSources: "Sources",
  caseMarkersAria: "Places and events in this case",
  /** The row of links to the other parts of an event split across cases. */
  casePartsAria: "Parts of this event",
  /** A showcase case's river data (`river/`, docs/river.md): the block
   * in the case panel — `riverHeading`, the track switch (`riverTracksAria`;
   * the analysis, or a forecast named by its UTC cycle, which stays an
   * instrument stamp), the key of flow against the reach's usual flow
   * (`riverRatio*`, numerals in every locale) or, on a case coloured
   * through a bundle's palette, the note that says so, the flood extents' switch,
   * the hint that the circles are gauges — and the gauge's hydrograph in
   * the probe panel: the two series' words and the peaks list's heading.
   * The index's disclaimer and credits are shown as published, in English. */
  riverHeading: "River flow",
  riverTracksAria: "River model run",
  riverTrackAnalysis: "Analysis",
  riverTrackForecast: "Forecast {cycle}",
  riverKeyAria: "Flow against its usual flow",
  riverRatio2: "< 2× usual",
  riverRatio10: "2–10×",
  riverRatio100: "10–100×",
  riverRatioMax: "≥ 100×",
  riverKeyField: "Coloured by flow, on the field’s scale",
  riverExtents: "Flood extents",
  riverGaugeHint: "Circles are gauges: click one for its hydrograph.",
  riverObserved: "observed",
  riverModelled: "model",
  riverPeaks: "Reported peaks",
  riverGaugeLoading: "loading…",
  riverGaugeUnavailable: "unavailable",

  /** The sounding section of the pinned point's panel: the nearest ascent
   * drawn as a skew-T under the meteogram rows, and the full-height sheet
   * the chart opens into.
   *
   * `soundingObserved` and `soundingModel` are the two words the chart's
   * legend and every readout tell the curves apart by — the solid trace the
   * sonde measured and the dotted one the run forecast — and the same
   * `soundingObserved` labels the airport's measurement beside a row's
   * readout. Keep both to four or five characters: they sit inside a legend
   * line that also carries the run's name, and beside a number in a row
   * 30 px tall. Everything around them is instrument text and is not
   * translated — the station's WMO number, the distance in kilometres, the
   * pressure in hPa, the flight category (`VFR`), `PROB40`.
   *
   * `soundingNoModel` is why there is only one curve: the run has no frame
   * within twelve hours of the ascent. Within that, the legend names both
   * times and the gap (`+6 h`), so the comparison is always labelled. */
  soundingObserved: "OBS",
  soundingModel: "MODEL",
  soundingNoModel: "no model within 12 h",
  soundingLoading: "Reading the ascent…",
  soundingUnavailable: "Ascent unavailable",
  soundingExpand: "Full chart",
  soundingClose: "Close",
  soundingSheetHeading: "Sounding",
  soundingSheetAria: "Sounding chart",

  /** The chart's legend. `T` and `Td` are written by the code in every
   * locale; `soundingTemperature` and `soundingDewPoint` gloss them
   * (`T temperature`). `soundingParcel` is also the word written on the
   * chart where the lifted parcel's path ends, so keep it to one short
   * word; `soundingParcelMixed` / `soundingParcelSurface` say which air
   * was lifted (`Parcel: mean of the lowest 100 hPa`). `{gap}` is whole
   * hours (`12 h`), `{spread}` a temperature difference with its unit
   * (`3 °C`), and `{full}` / `{half}` / `{flag}` what a long barb, a short
   * barb and a pennant are worth in the viewer's wind unit. */
  soundingTemperature: "temperature",
  soundingDewPoint: "dew point",
  soundingParcel: "Parcel",
  soundingParcelMixed: "mean of the lowest 100 hPa",
  soundingParcelSurface: "surface air",
  soundingGapNote: "Model frame is {gap} from the ascent: part of the difference is the weather moving on",
  soundingMoistLayer: "moist layer (T − Td ≤ {spread})",
  soundingInversion: "inversion",
  soundingDryAdiabat: "dry adiabats",
  soundingMoistAdiabat: "moist adiabats",
  soundingMixingRatio: "mixing ratio",
  soundingBarbKey: "Barbs point into the wind: long {full}, short {half}, flag {flag}",

  /** The profile in a few sentences, for a reader who is not a forecaster:
   * one line per finding, each complete on its own. Heights (`{from}`,
   * `{to}`, `{height}`) arrive formatted with their unit, as do
   * `{strength}` (a temperature difference), `{speed}` and `{spread}`;
   * `{cape}` is a whole number of J/kg. Say what the profile suggests
   * ("cloud likely"), never that it is there: a sounding cannot see cloud. */
  soundingSayMoist: "Moist {from}–{to}: cloud likely",
  soundingSayMoistSurface: "Moist from the ground to {to}: fog or low cloud likely",
  soundingSayDry: "Dry throughout: no layer within {spread} of saturation",
  soundingSayInversionSurface: "Surface inversion up to {to}, {strength} warmer at its top",
  soundingSayInversion: "Inversion {from}–{to}, {strength} warmer at its top",
  soundingSayFreezing: "Freezing level {height}",
  soundingSayFrozen: "Below freezing at the ground",
  soundingSayStable: "Stable: lifted air stays colder than its surroundings",
  soundingSayCapeWeak: "Weakly unstable: CAPE {cape} J/kg",
  soundingSayCapeModerate: "Moderately unstable: CAPE {cape} J/kg",
  soundingSayCapeStrong: "Strongly unstable: CAPE {cape} J/kg",

  /** What the lines above add up to for precipitation, said after them.
   * Conditions, never a forecast: a profile holds no lift, so each line says
   * what the air could support, or what would reach the ground if anything
   * fell. `{depth}` is a thickness with its unit (`2.4 km`, `380 m`).
   * `soundingSayPrecipShallow` is for moist layers too thin for more than
   * drizzle, `…Evaporates` for a deep moist layer over dry air, `…Showery`
   * for unstable air; the three `soundingSayPhase…` lines are written only
   * where the answer is not plain rain. */
  soundingSayPrecipDeep: "Moist layer {depth} deep: enough moisture for steady rain or snow",
  soundingSayPrecipShallow: "Moist layers {depth} deep at most: drizzle or a few flakes at best",
  soundingSayPrecipEvaporates: "Dry air under the moist layer: part of what falls evaporates on the way down",
  soundingSayPrecipShowery:
    "Unstable: any precipitation comes as showers, with thunder where the instability is strong",
  soundingSayPhaseSnow: "Cold enough all the way down: anything that falls reaches the ground as snow",
  soundingSayPhaseMix: "Only {depth} of air above freezing at the ground: rain mixed with snow, or wet snow",
  soundingSayPhaseFreezing: "Warm layer aloft over a frozen surface: freezing rain or ice pellets if anything falls",
  soundingSayJet: "Jet stream {speed} at {height}",
  soundingSayWind: "Strongest wind {speed} at {height}",

  /** The names of the numbers under the summary. The abbreviations (`LCL`,
   * `CCL`, and `CAPE` / `CIN`, which the code writes untranslated) are what
   * a forecaster searches for and stay as they are; the words around them
   * say what each one is. `{freezing}` is zero Celsius in the viewer's
   * unit (`0 °C`, `32 °F`). */
  soundingIndexFreezing: "{freezing} level",
  soundingIndexTropopause: "Tropopause",
  soundingIndexPw: "Precipitable water",
  soundingIndexLapse: "Lapse rate 850–500 hPa",
  soundingIndexLcl: "Cloud base (LCL), above ground",
  soundingIndexCcl: "Convective cloud base (CCL), above ground",
  soundingIndexTcon: "Convective temperature",

  /** How to read a skew-T, for someone who has never seen one: six plain
   * sentences behind a disclosure, in the order the eye meets the chart —
   * the axes, the two traces, an inversion, the freezing level, the lifted
   * parcel and its two tinted areas, the wind barbs. Describe what is on
   * the chart ("the dashed line", "the warm tint"), not the theory. */
  soundingGuideTitle: "How to read this chart",
  soundingGuideAxes:
    "Up is higher: the left edge is pressure, the right edge the height it corresponds to. Temperature lines slant up to the right, so to read a temperature follow a slanted line to the number at its end, on the bottom edge or the top.",
  soundingGuideMoisture:
    "The solid line is temperature and the dashed line dew point. Where they run close together the air is moist and cloud is likely; where they spread apart it is dry.",
  soundingGuideInversion:
    "Where the temperature line bends to the right, the air gets warmer with height: an inversion. It caps the air beneath it, which is where fog, haze and low cloud collect.",
  soundingGuideFreezing:
    "The freezing level is where the temperature line crosses the heavier {freezing} line; above it precipitation is snow or ice.",
  soundingGuideParcel:
    "The parcel line is the temperature that air from near the ground would have if it were lifted. Where it lies to the right of the temperature line (warm tint) the air keeps rising by itself, and the larger that area the stronger the convection; where it lies to the left (cool tint) it has to be pushed.",
  soundingGuideWind:
    "The barbs on the right point into the wind: a long barb is {full}, a short one {half}, a flag {flag}. Read them from the bottom up to see how the wind changes with height.",

  /** Where there is no ascent the chart shows the run's own column instead:
   * a dozen pressure levels and the surface, at the frame on screen.
   * `soundingColumnLevels` follows the run and the frame in the legend
   * (`MODEL GFS 2026112200 · F036 · 12 levels and the surface`);
   * `soundingSayColumn` is the summary's last line and says what such a
   * coarse profile cannot show (`{top}` is a pressure with its unit,
   * `200 hPa`); `soundingIndexModelOutput` labels a number the run
   * computed itself rather than one read off the chart (`{name}` is `CAPE`
   * or `CIN`, untranslated). */
  soundingColumnLevels: "{count} levels and the surface",
  soundingSayColumn: "A model profile on {count} levels, up to {top}: thin cloud layers and inversions do not show",
  soundingIndexModelOutput: "{name}, model output",

  /* The comparison page (compare.html): every live forecast model at one
   * point on one clock, Windy's "compare" shape — one block per model,
   * hourly columns, a row per field — with the nearest airport's reports
   * as a block of their own. The heading is display type and short.
   * `compareLink` is the probe panel's button into the page and keep it to one
   * short word.
   *
   * `compareSpan5` / `compareSpan15` are the two horizons, a pair of
   * chips, and `compareLatitude` / `compareLongitude` label two numeric
   * inputs. `compareHide` / `compareShow` / `comparePin` are per-model
   * buttons; `compareHidden` heads the list of blocks taken off the page.
   * `compareLoading` names the model still being read, and
   * `compareModelFailed` carries the decoder's own English message after
   * the model's name. `compareObservationsFrom` heads the airport block
   * with the ICAO id (`RJTT`), which stays as it is. `compareCells` is the
   * one-line note under the blocks on what a value is. */
  compareLink: "Compare",
  compareTitle: "Compare forecasts",
  compareHeading: "Model comparison",
  compareIntro:
    "Every live forecast model at one point, on one clock: what each run says for the hours ahead, beside the nearest airport's own reports.",
  compareMetaDescription:
    "Compare GFS, ECMWF, AIFS and HRRR forecasts at one point, hour by hour, against the nearest airport's METAR reports.",
  compareLatitude: "Latitude",
  compareLongitude: "Longitude",
  compareLocate: "Use my location",
  compareLocateFailed: "Location unavailable",
  compareSpan5: "5 days",
  compareSpan15: "15 days",
  compareFieldsAria: "Fields to compare",
  compareModelsAria: "Model comparison blocks",
  compareLoading: "Reading {model}…",
  compareModelFailed: "{model}: {message}",
  compareOffGrid: "outside this model's grid",
  compareNoModels: "No model covers this point",
  compareHide: "Hide",
  compareShow: "Show",
  comparePin: "Pin to top",
  compareHidden: "Hidden models",
  compareRun: "Run",
  compareObservationsFrom: "Reports from {icao}",
  compareHours: "Hours",
  compareNow: "now",
  compareCells:
    "Each value is the model's own grid cell nearest the point, never an interpolation; times read in your zone.",
  /* The run-metrics page (metrics.html): when each forecast run went live,
   * measured from the publish workflows (docs/metrics.md). The heading is
   * display type, as on the comparison page. `metricsNotSla` must say plainly that these are
   * measurements and no availability commitment. Fact labels
   * (`metricsLatest` … `metricsRuns`) sit in sentence case over a narrow
   * value: keep them to two or three words. Values beside them — run codes
   * (`2026-10-12 06Z`), h:mm latencies, `P90` — are instrument text and
   * stay as they are. `metricsTypical` heads an experience value, not a
   * measurement, and `metricsTypicalNote` (starting with the same `*`)
   * says so. `metricsOutcome*` follow a count (`11 landed`).
   * `metricsCommonest` heads the column of the cycle most often live at a
   * deadline, and `metricsNoneLive` fills a day with nothing live yet.
   * `metricsFailed` carries an English diagnostic after the colon. */
  metricsMetaDescription:
    "When each Xue forecast run went live, measured from the publish workflows: latency after the cycle time, missing cycles, and what was live at the ERCOT day-ahead close.",
  metricsHeading: "Run arrival",
  metricsIntro:
    "When each forecast run went live on this site, read from the publish workflows' own records: the moment the live pointer was written, and how long after the model's cycle time that was.",
  metricsNotSla: "These are measurements, not a service level: Xue makes no availability commitment.",
  metricsGenerated: "Built {time}, last {days} days",
  metricsLoading: "Reading metrics…",
  metricsEmpty:
    "No metrics yet. They are built every six hours from the publish workflows; check back after the next build.",
  metricsFailed: "Metrics could not be read: {message}",
  metricsSourcesHeading: "By source",
  metricsLatencyNote:
    "Latency runs from the cycle time to the moment the run went live, so it includes the model's own production time. All times are UTC.",
  metricsTimelineNote:
    "Each strip is the window: one bar per cycle that went live, at its cycle time, its height the latency against the source's own longest; a mark under the line is a cycle that never arrived.",
  metricsTypicalNote:
    "* Typical upstream: an experience value for when the model's own data is usually complete after its cycle time, not a measurement. Blank where there is none.",
  metricsTimelineAria: "{model} arrivals over the window",
  metricsCadence: "every {hours} h",
  metricsLatest: "Latest run",
  metricsLanded: "Live at",
  metricsLatency: "Latency",
  metricsMedian: "Median",
  metricsMax: "Max",
  metricsTypical: "Typical upstream",
  metricsCycles: "Cycles landed",
  metricsMissing: "Missing",
  metricsMissingList: "Missing cycles",
  metricsRuns: "Workflow runs",
  metricsOutcomeLanded: "landed",
  metricsOutcomeSkipped: "skipped",
  metricsOutcomeDryRun: "dry run",
  metricsOutcomeFailed: "failed",
  metricsBacklog: "{count} workflow runs not read yet; the next build reads them.",
  metricsDeadlinesHeading: "At the deadline",
  metricsDeadlineIntro:
    "For each local day, the newest run already live at the cutoff, and how old its cycle was then.",
  metricsSource: "Source",
  metricsCommonest: "Usually",
  metricsNoneLive: "none",
  // The warming page (`/warming`): the ERA5 annual mean 2 m temperature of
  // every year since 1979 as an anomaly map, with the record's global and
  // latitude-band means beside it. `{period}` is a span of years written by
  // the page ("1991–2020"), `{unit}` the reader's temperature unit and
  // `{span}` a difference with its unit; a difference is never a
  // temperature, so "per decade" follows a signed figure.
  // `warmingPerDecadeUnit` is that unit standing apart from its figures (a
  // legend's caption, a column's head). The four `warmingFact…` labels and
  // the three `warmingBand…` names each share a line with a figure, so they
  // stay short; the two polar bands take the presets' names.
  // `warmingBaselineNote`, `warmingBaselineTrend` and `warmingNeedsFrames`
  // take turns as the one line under the baseline control.
  // `warmingPinLoading` and `warmingPinFailed` follow the pinned place's
  // coordinates after a middle dot, so they start in lower case where the
  // language has one. The card on the case list uses the last four and
  // `warmingFactTrend`.
  warmingTitle: "Global warming",
  warmingMetaDescription:
    "ERA5 annual mean 2 m temperature since 1979: an anomaly map for each year, the global mean, five latitude bands and the linear trend.",
  warmingEyebrow: "ERA5 · 2 m temperature",
  warmingViewLabel: "Map",
  warmingViewAnomaly: "Anomaly",
  warmingViewTrend: "Trend",
  warmingBaselineLabel: "Baseline",
  warmingBaselineNote: "Anomalies are differences from this period's mean.",
  warmingBaselineTrend: "The trend does not depend on the baseline.",
  warmingNeedsFrames: "Available once every year has loaded",
  warmingMapAria:
    "Temperature anomaly map. Arrow keys move it; Enter pins the place at its centre; Escape clears the pinned place.",
  warmingMapLoading: "Loading the map data",
  warmingMapUnavailable: "The map data could not be loaded.",
  warmingFramesProgress: "Loading every year for the trend: {loaded} / {total}",
  warmingZoomIn: "Zoom in",
  warmingZoomOut: "Zoom out",
  warmingPresetsAria: "Turn the map to",
  warmingPresetAsia: "Asia",
  warmingPresetArctic: "Arctic",
  warmingPresetEurope: "Europe",
  warmingPresetAmericas: "Americas",
  warmingPresetAntarctic: "Antarctic",
  warmingLegendAnomaly: "Annual mean minus the {period} mean, {unit}",
  warmingLegendTrend: "Linear trend over {period}, {unit}",
  warmingPerDecadeUnit: "{unit} / decade",
  warmingHint: "Drag to turn the map. Click a place to pin it and chart its years.",
  warmingHintTrend: "Drag to turn the map. Click a place to pin it and read its trend.",
  warmingFactMean: "Global mean",
  warmingFactAnomaly: "Anomaly",
  warmingFactRank: "Rank, warmest first",
  warmingFactTrend: "Trend per decade",
  warmingPerDecade: "{value} per decade",
  warmingPinClear: "Clear",
  warmingPinLoading: "loading its years",
  warmingPinFailed: "its years could not be loaded",
  warmingSeriesHeading: "Global mean anomaly",
  warmingChartKeys: "Arrow keys change the year.",
  warmingPlace: "Pinned place",
  warmingKeyTrend: "Linear trend",
  warmingKeyBaseline: "Baseline period",
  warmingBandsHeading: "Anomaly by latitude band",
  warmingBandsShared: "The colour scale is the map's.",
  warmingBandsScale: "The colour scale ends at ±{span}.",
  warmingBandNorth: "Northern mid-latitudes",
  warmingBandTropics: "Tropics",
  warmingBandSouth: "Southern mid-latitudes",
  warmingWarmestHeading: "Warmest five years",
  warmingYear: "Year",
  warmingPrevYear: "Previous year",
  warmingNextYear: "Next year",
  warmingStripeScale: "Stripes: global mean",
  warmingTableSummary: "The global mean of every year as a table",
  warmingTableMean: "Global mean, {unit}",
  warmingTableAnomaly: "Against {period}, {unit}",
  warmingNote:
    "The map shows the ERA5 annual mean 2 m temperature minus the mean of the baseline period. The record used here begins in 1979, so the page gives no figure relative to pre-industrial levels.",
  warmingCaseLink: "Open this record in the viewer",
  warmingCardSummary:
    "ERA5 annual mean 2 m temperature: an anomaly map for each year, the global mean, five latitude bands and the trend.",
  warmingCardYears: "Years",
  warmingCardWarmest: "Warmest year",
  warmingCardViewer: "In the viewer",
} as const;

/** Every key the UI can ask for. Each locale module is typed against this,
 * so a missing or stray key is a compile error rather than a blank label. */
export type MessageKey = keyof typeof en;
