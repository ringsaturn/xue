import { describe, expect, it } from "vitest";
import {
  legacyModelUrl,
  livePathname,
  parseBackendFromSearch,
  parseCameraFromHash,
  parseFlowFromSearch,
  parseLinesFromSearch,
  parseModelFromLocation,
  parseModelFromSearch,
  parseParticlesFromSearch,
  parseResolutionFromSearch,
  parseSceneFromSearch,
  parseSetupFromSearch,
  parseVariableFromSearch,
  parseVerticalExaggerationFromSearch,
  parseVolumeFromSearch,
  searchForLiveModel,
  searchForVariable,
  searchWithLines,
  searchWithParticles,
  searchWithScene,
  searchWithSetup,
  searchWithVolume,
} from "../../web/src/app/urlstate";
import type { KnownBundleId } from "../../web/src/data/manifest";
import {
  FORECAST_MODELS,
  type ForecastModelId,
  isCaseOnlyModel,
  liveModelIds,
  pageModelIds,
} from "../../web/src/data/manifest";

describe("parseVariableFromSearch", () => {
  it("resolves the canonical type names", () => {
    expect(parseVariableFromSearch("?model=gfs&type=wind")).toBe("wind10m");
    expect(parseVariableFromSearch("?model=gfs&type=temp")).toBe("tmp2m");
    expect(parseVariableFromSearch("?model=gfs&type=precip")).toBe("prate");
  });

  it("accepts bundle ids and common aliases, case-insensitively", () => {
    expect(parseVariableFromSearch("?type=wind10m")).toBe("wind10m");
    expect(parseVariableFromSearch("?type=tmp2m")).toBe("tmp2m");
    expect(parseVariableFromSearch("?type=TEMPERATURE")).toBe("tmp2m");
    expect(parseVariableFromSearch("?type=rain")).toBe("prate");
    expect(parseVariableFromSearch("?type=Wind")).toBe("wind10m");
  });

  it("works without a model param and tolerates model casing", () => {
    expect(parseVariableFromSearch("?type=wind")).toBe("wind10m");
    expect(parseVariableFromSearch("?model=GFS&type=wind")).toBe("wind10m");
  });

  it("names every isobaric field by its id and a chart reader's spellings", () => {
    expect(parseVariableFromSearch("?type=tmp850")).toBe("tmp850");
    expect(parseVariableFromSearch("?type=T850")).toBe("tmp850");
    expect(parseVariableFromSearch("?type=temp500")).toBe("tmp500");
    expect(parseVariableFromSearch("?type=rh700")).toBe("rh700");
    expect(parseVariableFromSearch("?type=humidity850")).toBe("rh850");
    expect(parseVariableFromSearch("?type=q850")).toBe("spfh850");
    expect(parseVariableFromSearch("?type=wind850")).toBe("wind850");
    expect(parseVariableFromSearch("?type=qflux850")).toBe("qflux850");
    expect(parseVariableFromSearch("?type=vapor850")).toBe("qflux850");
    expect(parseVariableFromSearch("?type=moisture700")).toBe("qflux700");
    expect(parseVariableFromSearch("?type=z500")).toBe("hgt500");
    // The rule, not a table of the surfaces the encoders happen to
    // register today: an alias for a level this build has never rendered
    // still resolves to the id a manifest would carry, and whether the run
    // ships it is the manifest's answer.
    expect(parseVariableFromSearch("?type=t525")).toBe("tmp525");
    expect(parseVariableFromSearch("?type=wind1")).toBe("wind1");
    // The level is the layer: the canonical spelling is the id itself.
    expect(searchForVariable("tmp850", "")).toBe("?type=tmp850");
    expect(searchForVariable("qflux850", "?model=gfs")).toBe("?type=qflux850");
    // A filled isobaric field is never the lines slot.
    expect(parseLinesFromSearch("?lines=tmp850")).toBeNull();
    expect(parseLinesFromSearch("?lines=z500")).toBe("hgt500");
  });

  it("resolves types for every served model", () => {
    expect(parseVariableFromSearch("?model=ecmwf&type=wind")).toBe("wind10m");
    expect(parseVariableFromSearch("?model=ifs&type=temp")).toBe("tmp2m");
    expect(parseVariableFromSearch("?model=sflux&type=solar")).toBe("dswrf");
    expect(parseVariableFromSearch("?type=radiation")).toBe("dswrf");
    expect(parseVariableFromSearch("?type=DSWRF")).toBe("dswrf");
    // cref ships only on showcase cases, which pin their own dataset, so the
    // type alias has to resolve without a model param.
    expect(parseVariableFromSearch("?type=radar")).toBe("cref");
    expect(parseVariableFromSearch("?type=CREF")).toBe("cref");
    expect(parseVariableFromSearch("?type=reflectivity")).toBe("cref");
  });

  it("passes a well-formed name the tables do not know straight through", () => {
    // The shell is not the registry of what exists: a run may publish a
    // bundle this build has never heard of, and a link to it has to open.
    // main.ts falls back to the default when the manifest does not ship it.
    expect(parseVariableFromSearch("?model=gfs&type=vorticity")).toBe("vorticity");
    expect(parseVariableFromSearch("?type=CAPE")).toBe("cape");
    expect(parseVariableFromSearch("?type=gust10m")).toBe("gust10m");
    // A well-formed unknown name is still not a pressure surface.
    expect(parseLinesFromSearch("?lines=vorticity")).toBeNull();
    // Round-trips under its own name, since it has no canonical alias.
    expect(searchForVariable("vorticity", "")).toBe("?type=vorticity");
    expect(parseVariableFromSearch(searchForVariable("vorticity", ""))).toBe("vorticity");
  });

  it("falls back to null on unknown model, a malformed type, or no params", () => {
    expect(parseVariableFromSearch("?model=icon&type=wind")).toBeNull();
    // Not bundle names at all: a manifest could never carry these.
    expect(parseVariableFromSearch("?type=tmp-2m")).toBeNull();
    expect(parseVariableFromSearch("?type=2mtemp")).toBeNull();
    expect(parseVariableFromSearch("?type=")).toBeNull();
    expect(parseVariableFromSearch("?model=gfs")).toBeNull();
    expect(parseVariableFromSearch("")).toBeNull();
  });
});

describe("the fields' own ?type= spellings", () => {
  it.each([
    // Surface diagnostics.
    ["?type=gust", "gust"],
    ["?type=gusts", "gust"],
    ["?type=cloud", "tcdc"],
    ["?type=CloudCover", "tcdc"],
    ["?type=tcdc", "tcdc"],
    ["?type=cape", "cape"],
    ["?type=cin", "cin"],
    ["?type=inhibition", "cin"],
    ["?type=pwat", "pwat"],
    ["?type=precipitablewater", "pwat"],
    ["?type=hpbl", "hpbl"],
    ["?type=pbl", "hpbl"],
    ["?type=ptype", "ptype"],
    ["?type=preciptype", "ptype"],
    ["?type=wind100m", "wind100m"],
    // The isobaric surface, like every `<family><level>`: the 100 m pair
    // is spelled with its unit only.
    ["?type=wind100", "wind100"],
    ["?type=rh2m", "rh2m"],
    ["?type=humidity2m", "rh2m"],
    // Above 100 hPa, where GSM publishes the height, temperature and wind.
    ["?type=t50", "tmp50"],
    ["?type=wind30", "wind30"],
    ["?type=wind10", "wind10"],
    ["?type=vorticity", "relv500"],
    ["?type=vort700", "relv700"],
    ["?type=vorticity250", "relv250"],
    // Ocean.
    ["?type=sst", "tmpsfc"],
    ["?type=SkinTemp", "tmpsfc"],
    ["?type=seaice", "icec"],
    ["?type=ice", "icec"],
    ["?type=icethickness", "icetk"],
    ["?type=waves", "wave"],
    ["?type=wave", "wave"],
    ["?type=waveheight", "htsgw"],
    ["?type=swh", "htsgw"],
    ["?type=waveperiod", "perpw"],
    ["?type=wavedirection", "dirpw"],
    ["?type=windsea", "windwave"],
    ["?type=windwave", "windwave"],
    ["?type=windseaperiod", "wvper"],
    ["?type=swell", "swell"],
    ["?type=swellheight", "swhgt"],
    ["?type=swellperiod", "swper"],
    // Aerosol.
    ["?type=aod", "aod"],
    ["?type=aerosol", "aod"],
    ["?type=AOD550", "aod"],
    ["?type=aoddust", "aoddust"],
    ["?type=smoke", "smokesfc"],
    ["?type=blackcarbon", "aodbc"],
    ["?type=pm25", "pm25"],
    ["?type=pm2p5", "pm25"],
    ["?type=airquality", "pm25"],
    ["?type=pm10", "pm10"],
    ["?type=pm10dust", "pm10dust"],
    ["?type=dustsfc", "dustsfc"],
    ["?type=duststorm", "dustsfc"],
    // Satellite. The Dust RGB keeps `dust`.
    ["?type=infrared", "ir104"],
    ["?type=ir", "ir104"],
    ["?type=satellite", "ir104"],
    ["?type=ir104", "ir104"],
    ["?type=dustrgb", "dustrgb"],
    ["?type=dust", "dustrgb"],
    ["?type=debra", "dustcf"],
    ["?type=dustcf", "dustcf"],
    ["?type=dustconfidence", "dustcf"],
    ["?type=zhouye", "zhouye"],
    ["?type=zhouyecf", "zhouye"],
    ["?type=truecolor", "truecolor"],
    ["?type=visible", "truecolor"],
    ["?type=rgb", "truecolor"],
    ["?type=color", "truecolor"],
    ["?type=colour", "truecolor"],
  ])("reads %s as %s", (search, id) => {
    expect(parseVariableFromSearch(search)).toBe(id);
  });

  it.each<[KnownBundleId, string]>([
    ["gust", "gust"],
    ["tcdc", "cloud"],
    ["cape", "cape"],
    ["cin", "cin"],
    ["pwat", "pwat"],
    ["hpbl", "hpbl"],
    ["ptype", "ptype"],
    ["wind100m", "wind100m"],
    ["tmpsfc", "sst"],
    ["icec", "seaice"],
    ["icetk", "icethickness"],
    ["wave", "waves"],
    ["htsgw", "waveheight"],
    ["perpw", "waveperiod"],
    ["dirpw", "wavedirection"],
    ["windwave", "windsea"],
    ["wvhgt", "windseaheight"],
    ["swell", "swell"],
    ["swper", "swellperiod"],
    ["aod", "aod"],
    ["pm25", "pm25"],
    ["ir104", "infrared"],
    ["dustrgb", "dustrgb"],
    ["dustcf", "debra"],
    ["zhouye", "zhouye"],
    ["truecolor", "truecolor"],
  ])("writes %s as type=%s and reads it back", (id, spelling) => {
    expect(searchForVariable(id, "")).toBe(`?type=${spelling}`);
    expect(parseVariableFromSearch(searchForVariable(id, ""))).toBe(id);
  });
});

describe("parseModelFromSearch", () => {
  it("resolves every model the shell serves by its own id", () => {
    // A dataset with no live feed (the WOOF nest) has nothing to open
    // outside a case, so its own id falls back like an unknown one.
    for (const id of Object.keys(FORECAST_MODELS) as ForecastModelId[]) {
      expect(parseModelFromSearch(`?model=${id}`)).toBe(isCaseOnlyModel(id) ? "gfs" : id);
    }
    expect(parseModelFromSearch("?model=OVATION")).toBe("aurora");
  });

  it("resolves served models and their aliases, case-insensitively", () => {
    expect(parseModelFromSearch("?model=gfs")).toBe("gfs");
    expect(parseModelFromSearch("?model=ECMWF")).toBe("ecmwf");
    expect(parseModelFromSearch("?model=ifs")).toBe("ifs");
    expect(parseModelFromSearch("?model=IFS-0p1")).toBe("ifs");
    expect(parseModelFromSearch("?model=aifs")).toBe("aifs");
    expect(parseModelFromSearch("?model=AIFS-Single")).toBe("aifs");
    expect(parseModelFromSearch("?model=ifshres")).toBe("ifshres");
    expect(parseModelFromSearch("?model=HRES")).toBe("ifshres");
    expect(parseModelFromSearch("?model=ifs9km")).toBe("ifshres");
    expect(parseModelFromSearch("?model=cfs")).toBe("cfs");
    expect(parseModelFromSearch("?model=CFSv2")).toBe("cfs");
    expect(parseModelFromSearch("?model=sflux")).toBe("sflux");
    expect(parseModelFromSearch("?model=GFS-SFLUX")).toBe("sflux");
    expect(parseModelFromSearch("?model=hrrr")).toBe("hrrr");
    expect(parseModelFromSearch("?model=iconeu")).toBe("iconeu");
    expect(parseModelFromSearch("?model=ICON-EU")).toBe("iconeu");
    expect(parseModelFromSearch("?model=arpege")).toBe("arpege");
    expect(parseModelFromSearch("?model=ARPEGE")).toBe("arpege");
    expect(parseModelFromSearch("?model=gsm")).toBe("gsm");
    expect(parseModelFromSearch("?model=JMA-GSM")).toBe("gsm");
    expect(parseModelFromSearch("?model=cmadust")).toBe("cmadust");
    expect(parseModelFromSearch("?model=CMA-CW-DUST")).toBe("cmadust");
    expect(parseModelFromSearch("?model=silam")).toBe("silam");
    expect(parseModelFromSearch("?model=SILAM")).toBe("silam");
    expect(parseModelFromSearch("?model=silam-aq")).toBe("silam");
    expect(parseModelFromSearch("?model=MRMS")).toBe("mrms");
    expect(parseModelFromSearch("?model=mrms3d")).toBe("mrms3d");
    // The WOOF nest has no live feed: a bare link to it opens the default,
    // and a case pins its own model regardless.
    expect(parseModelFromSearch("?model=woof")).toBe("gfs");
    expect(parseModelFromSearch("?model=WRF")).toBe("gfs");
    expect(parseModelFromSearch("?model=MRMS-3D")).toBe("mrms3d");
    expect(parseModelFromSearch("?model=jma")).toBe("jma");
    expect(parseModelFromSearch("?model=hrpns")).toBe("jma");
    expect(parseModelFromSearch("?model=hkonowcast")).toBe("hkonowcast");
    expect(parseModelFromSearch("?model=HKO")).toBe("hkonowcast");
    expect(parseModelFromSearch("?model=cwa")).toBe("cwa");
    expect(parseModelFromSearch("?model=CWA-RADAR")).toBe("cwa");
    expect(parseModelFromSearch("?model=himawari")).toBe("himawari");
    expect(parseModelFromSearch("?model=Himawari-9")).toBe("himawari");
    expect(parseModelFromSearch("?model=himawarijp")).toBe("himawarijp");
    expect(parseModelFromSearch("?model=HIMAWARI-JP")).toBe("himawarijp");
    expect(parseModelFromSearch("?model=goeseast")).toBe("goeseast");
    expect(parseModelFromSearch("?model=GOES-19")).toBe("goeseast");
    expect(parseModelFromSearch("?model=goes-west")).toBe("goeswest");
    expect(parseModelFromSearch("?model=goes18")).toBe("goeswest");
    expect(parseModelFromSearch("?model=meteosat")).toBe("meteosat");
    expect(parseModelFromSearch("?model=Meteosat-12")).toBe("meteosat");
    expect(parseModelFromSearch("?model=mtg")).toBe("meteosat");
    expect(parseModelFromSearch("?model=MTG-I1")).toBe("meteosat");
    expect(parseModelFromSearch("?model=geo")).toBe("geo");
    expect(parseModelFromSearch("?model=mosaic")).toBe("geo");
    expect(parseModelFromSearch("?model=geostationary")).toBe("geo");
    expect(parseModelFromSearch("?model=cma")).toBe("cma");
    expect(parseModelFromSearch("?model=CMA-RADAR")).toBe("cma");
    expect(parseModelFromSearch("?model=radar")).toBe("cma");
  });

  it("falls back to the default on unknown or missing model", () => {
    expect(parseModelFromSearch("?model=icon")).toBe("gfs");
    expect(parseModelFromSearch("")).toBe("gfs");
  });
});

describe("searchForVariable", () => {
  it("writes the canonical type", () => {
    expect(searchForVariable("wind10m", "")).toBe("?type=wind");
    expect(searchForVariable("tmp2m", "")).toBe("?type=temp");
    expect(searchForVariable("prate", "")).toBe("?type=precip");
  });

  it("rewrites an existing type while preserving unrelated params", () => {
    expect(searchForVariable("wind10m", "?debug=1&type=temp")).toBe("?debug=1&type=wind");
  });

  it("round-trips through parseVariableFromSearch", () => {
    for (const id of ["tmp2m", "prate", "dswrf", "wind10m"] as const) {
      expect(parseVariableFromSearch(searchForVariable(id, ""))).toBe(id);
    }
  });

  it("drops a model param: the dataset is the path's", () => {
    expect(searchForVariable("prate", "?model=ecmwf&units=si")).toBe("?units=si&type=precip");
  });
});

describe("the dataset in the path", () => {
  it("reads every dataset with a page from its own path, round-tripping the writer", () => {
    for (const id of pageModelIds()) {
      expect(parseModelFromLocation(livePathname(id, "/hrrr"), "")).toBe(id);
      expect(livePathname(id, "/hrrr")).toBe(`/${id}`);
      expect(searchForLiveModel("?model=x&type=temp", id)).toBe("?type=temp");
    }
  });

  it("keeps a dataset with no page on / and names it in the query", () => {
    expect(pageModelIds()).not.toContain("mrms3d");
    expect(liveModelIds()).toContain("mrms3d");
    expect(livePathname("mrms3d", "/hrrr")).toBe("/");
    expect(searchForLiveModel("?type=refl3d", "mrms3d")).toBe("?type=refl3d&model=mrms3d");
    // Read back from the query, not from a path.
    expect(parseModelFromLocation("/", "?type=refl3d&model=mrms3d")).toBe("mrms3d");
    expect(parseModelFromLocation("/mrms3d", "")).toBe("gfs");
    // Its link is left as it is: no redirect, the parameter kept.
    expect(legacyModelUrl("/", "?model=mrms3d&type=refl3d")).toBeNull();
    expect(legacyModelUrl("/", "?model=MRMS-3D")).toBeNull();
  });

  it("reads only the canonical id in the path, the one Pages serves a page at", () => {
    expect(parseModelFromLocation("/HRRR", "")).toBe("gfs");
    expect(parseModelFromLocation("/goes-east", "")).toBe("gfs");
    expect(parseModelFromLocation("/himawari.html", "")).toBe("gfs");
  });

  it("prefers the path to an old ?model=, and that to the default", () => {
    expect(parseModelFromLocation("/hrrr", "?model=ecmwf")).toBe("hrrr");
    expect(parseModelFromLocation("/", "?model=ecmwf")).toBe("ecmwf");
    expect(parseModelFromLocation("/", "")).toBe("gfs");
    expect(parseModelFromLocation("/index.html", "")).toBe("gfs");
  });

  it("falls back on a path naming no live dataset", () => {
    // Cases only, unknown, deeper than one segment.
    expect(parseModelFromLocation("/woof", "")).toBe("gfs");
    expect(parseModelFromLocation("/efas", "")).toBe("gfs");
    expect(parseModelFromLocation("/showcase", "")).toBe("gfs");
    expect(parseModelFromLocation("/hrrr/extra", "")).toBe("gfs");
    expect(parseModelFromLocation("/%E0%A4%A", "")).toBe("gfs");
  });

  it("keeps the home on / while it shows the default", () => {
    expect(livePathname("gfs", "/")).toBe("/");
    expect(livePathname("gfs", "/index.html")).toBe("/");
    expect(livePathname("gfs", "/hrrr")).toBe("/gfs");
    expect(livePathname("hrrr", "/")).toBe("/hrrr");
  });

  it("moves an old ?model= link to the path, keeping every other param", () => {
    expect(legacyModelUrl("/", "?model=HRRR&type=wind&units=si")).toBe("/hrrr?type=wind&units=si");
    expect(legacyModelUrl("/", "?type=wind&model=goes-east")).toBe("/goeseast?type=wind");
    expect(legacyModelUrl("/index.html", "?model=gfs")).toBe("/gfs");
    // A case-only or unknown dataset belongs at the home, without the param.
    expect(legacyModelUrl("/", "?model=woof&type=temp")).toBe("/?type=temp");
    expect(legacyModelUrl("/", "?model=icon")).toBe("/");
    // A case pins its own dataset; a path is already right; nothing named.
    expect(legacyModelUrl("/", "?case=ida-2021&model=hrrr")).toBeNull();
    expect(legacyModelUrl("/hrrr", "?model=ecmwf")).toBeNull();
    expect(legacyModelUrl("/", "?type=wind")).toBeNull();
  });

  it("reads and writes the dataset after a language's prefix", () => {
    expect(parseModelFromLocation("/ja/hrrr", "")).toBe("hrrr");
    expect(parseModelFromLocation("/zh-hant/", "")).toBe("gfs");
    expect(parseModelFromLocation("/ja/showcase", "")).toBe("gfs");
    expect(livePathname("gfs", "/ja/")).toBe("/");
    expect(livePathname("gfs", "/ja/hrrr")).toBe("/gfs");
    expect(legacyModelUrl("/ja/", "?model=hrrr&type=wind")).toBe("/ja/hrrr?type=wind");
    expect(legacyModelUrl("/de/hrrr", "?model=ecmwf")).toBeNull();
  });
});

describe("the precipitation setup in the link", () => {
  it("is the field `type=precipsetup` names, case-insensitively", () => {
    expect(parseSetupFromSearch("")).toBe(false);
    expect(parseSetupFromSearch("?type=precip")).toBe(false);
    expect(parseSetupFromSearch("?type=precipsetup")).toBe(true);
    expect(parseSetupFromSearch("?model=gfs&type=PRECIPSETUP")).toBe(true);
  });

  it("reads a wind or flux flow, and the default as none", () => {
    expect(parseFlowFromSearch("?flow=wind500")).toBe("wind500");
    expect(parseFlowFromSearch("?flow=Wind10m")).toBe("wind10m");
    expect(parseFlowFromSearch("?flow=qflux700")).toBe("qflux700");
    expect(parseFlowFromSearch("?flow=qflux850")).toBeNull();
    expect(parseFlowFromSearch("?flow=tmp2m")).toBeNull();
    expect(parseFlowFromSearch("")).toBeNull();
  });

  it("writes the setup, its flow and lines other than the sea level pressure", () => {
    expect(searchWithSetup("?model=gfs&type=precip&lines=prmsl", true, null, "prmsl")).toBe(
      "?model=gfs&type=precipsetup",
    );
    expect(searchWithSetup("?model=gfs&type=precip", true, null, null)).toBe("?model=gfs&type=precipsetup&lines=none");
    expect(searchWithSetup("?model=gfs&type=precip&lines=hgt500", true, "wind500", "hgt500")).toBe(
      "?model=gfs&type=precipsetup&lines=hgt500&flow=wind500",
    );
    expect(searchWithSetup("?model=gfs&type=temp&flow=wind500", false, "wind500", null)).toBe("?model=gfs&type=temp");
  });
});

describe("parseBackendFromSearch", () => {
  it("is the store unless the URL asks for the container", () => {
    expect(parseBackendFromSearch("")).toBe("zarr");
    expect(parseBackendFromSearch("?model=gfs&type=temp")).toBe("zarr");
    expect(parseBackendFromSearch("?backend=zarr")).toBe("zarr");
  });

  it("accepts xue case-insensitively", () => {
    expect(parseBackendFromSearch("?backend=xue")).toBe("xue");
    expect(parseBackendFromSearch("?backend=Xue")).toBe("xue");
    expect(parseBackendFromSearch("?model=gfs&backend=xue&type=temp")).toBe("xue");
  });

  it("treats any other value as the store rather than erroring", () => {
    expect(parseBackendFromSearch("?backend=")).toBe("zarr");
    expect(parseBackendFromSearch("?backend=hdf5")).toBe("zarr");
    expect(parseBackendFromSearch("?backend=true")).toBe("zarr");
  });

  it("survives a layer switch, which preserves unrelated params", () => {
    expect(parseBackendFromSearch(searchForVariable("tmp2m", "?backend=xue&type=precip"))).toBe("xue");
  });
});

describe("parseParticlesFromSearch", () => {
  it("says nothing when the URL does not, so the stored choice can decide", () => {
    expect(parseParticlesFromSearch("")).toBeNull();
    expect(parseParticlesFromSearch("?model=gfs&type=wind")).toBeNull();
  });

  it("accepts the usual on and off spellings, case-insensitively", () => {
    for (const value of ["on", "1", "true", "TRUE", "yes"]) {
      expect(parseParticlesFromSearch(`?particles=${value}`)).toBe(true);
    }
    for (const value of ["off", "0", "false", "No"]) {
      expect(parseParticlesFromSearch(`?particles=${value}`)).toBe(false);
    }
    expect(parseParticlesFromSearch("?model=gfs&particles=off&type=wind")).toBe(false);
  });

  it("treats an unrecognized value as unsaid rather than erroring", () => {
    expect(parseParticlesFromSearch("?particles=maybe")).toBeNull();
    expect(parseParticlesFromSearch("?particles=")).toBeNull();
    expect(parseParticlesFromSearch("?particles=2")).toBeNull();
  });

  it("survives a layer switch, which preserves unrelated params", () => {
    expect(parseParticlesFromSearch(searchForVariable("prate", "?particles=off"))).toBe(false);
  });
});

describe("searchWithParticles", () => {
  it("writes only the switched-off state, and clears it again", () => {
    expect(searchWithParticles("?model=gfs&type=wind", false)).toBe("?model=gfs&type=wind&particles=off");
    expect(searchWithParticles("?model=gfs&type=wind&particles=off", true)).toBe("?model=gfs&type=wind");
    expect(searchWithParticles("", true)).toBe("?");
  });

  it("round-trips through parseParticlesFromSearch", () => {
    expect(parseParticlesFromSearch(searchWithParticles("?type=wind", false))).toBe(false);
    // On is the default, so an on link carries nothing and reads as unsaid.
    expect(parseParticlesFromSearch(searchWithParticles("?type=wind", true))).toBeNull();
  });
});

describe("parseResolutionFromSearch", () => {
  it("is automatic unless the URL pins a tier", () => {
    expect(parseResolutionFromSearch("")).toBe("auto");
    expect(parseResolutionFromSearch("?model=gfs&type=temp")).toBe("auto");
  });

  it("accepts both ends of the ladder and their aliases, case-insensitively", () => {
    expect(parseResolutionFromSearch("?res=half")).toBe("half");
    expect(parseResolutionFromSearch("?res=LOW")).toBe("half");
    expect(parseResolutionFromSearch("?res=full")).toBe("full");
    expect(parseResolutionFromSearch("?res=High")).toBe("full");
    expect(parseResolutionFromSearch("?res=auto")).toBe("auto");
    expect(parseResolutionFromSearch("?model=gfs&res=half&type=temp")).toBe("half");
  });

  it("treats an unknown value as automatic rather than erroring", () => {
    expect(parseResolutionFromSearch("?res=quarter")).toBe("auto");
    expect(parseResolutionFromSearch("?res=")).toBe("auto");
    expect(parseResolutionFromSearch("?res=720")).toBe("auto");
  });

  it("survives a layer switch, which preserves unrelated params", () => {
    expect(parseResolutionFromSearch(searchForVariable("prate", "?res=half"))).toBe("half");
  });
});

describe("parseLinesFromSearch", () => {
  it("says nothing when the URL names no lines", () => {
    expect(parseLinesFromSearch("")).toBeNull();
    expect(parseLinesFromSearch("?model=gfs&type=precip")).toBeNull();
  });

  it("accepts every spelling ?type= takes for a pressure surface", () => {
    expect(parseLinesFromSearch("?lines=pressure")).toBe("prmsl");
    expect(parseLinesFromSearch("?lines=MSLP")).toBe("prmsl");
    expect(parseLinesFromSearch("?lines=prmsl")).toBe("prmsl");
    expect(parseLinesFromSearch("?lines=hgt500")).toBe("hgt500");
    expect(parseLinesFromSearch("?lines=subtropicalhigh")).toBe("hgt500");
    expect(parseLinesFromSearch("?type=precip&lines=hgt850")).toBe("hgt850");
  });

  it("refuses a filled field as lines, and anything unknown, rather than erroring", () => {
    expect(parseLinesFromSearch("?lines=temp")).toBeNull();
    expect(parseLinesFromSearch("?lines=wind")).toBeNull();
    expect(parseLinesFromSearch("?lines=vorticity")).toBeNull();
    expect(parseLinesFromSearch("?lines=")).toBeNull();
  });
});

describe("searchWithLines", () => {
  it("writes the canonical name over a field and clears it again", () => {
    expect(searchWithLines("?model=gfs&type=precip", "prmsl")).toBe("?model=gfs&type=precip&lines=pressure");
    expect(searchWithLines("?model=gfs&type=temp", "hgt500")).toBe("?model=gfs&type=temp&lines=hgt500");
    expect(searchWithLines("?model=gfs&type=precip&lines=pressure", null)).toBe("?model=gfs&type=precip");
  });

  it("round-trips through parseLinesFromSearch and leaves the field alone", () => {
    const search = searchWithLines(searchForVariable("prate", ""), "hgt500");
    expect(parseLinesFromSearch(search)).toBe("hgt500");
    expect(parseVariableFromSearch(search)).toBe("prate");
    // A layer switch preserves the lines, which is what keeps them sticky.
    expect(parseLinesFromSearch(searchForVariable("tmp2m", search))).toBe("hgt500");
  });
});

describe("parseCameraFromHash", () => {
  it("reads MapLibre's named hash, zoom then latitude then longitude", () => {
    expect(parseCameraFromHash("#map=4.5/38.5/-97.5")).toEqual({ center: [-97.5, 38.5], zoom: 4.5 });
    // Bearing and pitch may follow; the camera is still the first three.
    expect(parseCameraFromHash("#map=4.5/38.5/-97.5/30/45")).toEqual({ center: [-97.5, 38.5], zoom: 4.5 });
    // Other fragment params beside it are left to whoever owns them.
    expect(parseCameraFromHash("#other=1&map=2/28/128")).toEqual({ center: [128, 28], zoom: 2 });
  });

  it("reads no camera from an empty, foreign or malformed fragment", () => {
    expect(parseCameraFromHash("")).toBeNull();
    expect(parseCameraFromHash("#")).toBeNull();
    expect(parseCameraFromHash("#4.5/38.5/-97.5")).toBeNull();
    expect(parseCameraFromHash("#map=4.5/38.5")).toBeNull();
    expect(parseCameraFromHash("#map=zoom/lat/lon")).toBeNull();
    expect(parseCameraFromHash("#map=4.5/91/0")).toBeNull();
  });

  it("reads a camera below z0, where a globe centred near a pole sits, held to the globe's floor", () => {
    expect(parseCameraFromHash("#map=-1.4/85/0")).toEqual({ center: [0, 85], zoom: -1.4 });
    expect(parseCameraFromHash("#map=-2.11/83/45")).toEqual({ center: [45, 83], zoom: -2 });
  });
});

describe("terrain contour lines in the scene", () => {
  it("are off unless the link says on", () => {
    expect(parseSceneFromSearch("").contours).toBe(false);
    expect(parseSceneFromSearch("?contours=off").contours).toBe(false);
    expect(parseSceneFromSearch("?contours=on").contours).toBe(true);
    expect(parseSceneFromSearch("?contours=1").contours).toBe(true);
  });

  it("are written as on and dropped when off", () => {
    const on = searchWithScene("?model=gfs", { globe: false, terrain: null, shadow: false, contours: true });
    expect(new URLSearchParams(on).get("contours")).toBe("on");
    expect(
      searchWithScene("?model=gfs&contours=on", { globe: false, terrain: null, shadow: false, contours: false }),
    ).toBe("?model=gfs");
  });
});

describe("terrain shadows in the scene", () => {
  it("are off unless the URL switches them on, in any switch spelling", () => {
    expect(parseSceneFromSearch("").shadow).toBe(false);
    expect(parseSceneFromSearch("?shadow=off").shadow).toBe(false);
    expect(parseSceneFromSearch("?shadow=banana").shadow).toBe(false);
    for (const on of ["on", "ON", "1", "true", "yes", " On "]) {
      expect(parseSceneFromSearch(`?shadow=${encodeURIComponent(on)}`).shadow).toBe(true);
    }
  });

  it("are read beside the globe and the relief", () => {
    expect(parseSceneFromSearch("?projection=globe&terrain=2&shadow=on")).toEqual({
      globe: true,
      terrain: 2,
      shadow: true,
      contours: false,
    });
  });

  it("write shadow=on when on, nothing when off, and round-trip", () => {
    const on = searchWithScene("?model=gfs", { globe: false, terrain: null, shadow: true, contours: false });
    expect(on).toBe("?model=gfs&shadow=on");
    expect(parseSceneFromSearch(on).shadow).toBe(true);
    expect(
      searchWithScene("?model=gfs&shadow=on", { globe: false, terrain: null, shadow: false, contours: false }),
    ).toBe("?model=gfs");
  });
});

describe("the volume parameters", () => {
  it("round-trips ?volume= and drops what is not a volume bundle", () => {
    expect(parseVolumeFromSearch(searchWithVolume("?case=x", "cloud3d"))).toBe("cloud3d");
    expect(searchWithVolume("?case=x&volume=cloud3d", null)).toBe("?case=x");
    expect(parseVolumeFromSearch("?volume=refl3d")).toBe("refl3d");
    expect(parseVolumeFromSearch("?volume=cloud")).toBeNull();
    expect(parseVolumeFromSearch("?volume=")).toBeNull();
  });

  it("reads ?vexag= as a positive number up to 200, or the volume's default", () => {
    expect(parseVerticalExaggerationFromSearch("?vexag=3")).toBe(3);
    expect(parseVerticalExaggerationFromSearch("?vexag=0.5")).toBe(0.5);
    expect(parseVerticalExaggerationFromSearch("")).toBeNull();
    expect(parseVerticalExaggerationFromSearch("?vexag=")).toBeNull();
    expect(parseVerticalExaggerationFromSearch("?vexag=0")).toBeNull();
    expect(parseVerticalExaggerationFromSearch("?vexag=500")).toBeNull();
    expect(parseVerticalExaggerationFromSearch("?vexag=tall")).toBeNull();
  });
});
