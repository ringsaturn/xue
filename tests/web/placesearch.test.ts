import { describe, expect, it } from "vitest";

import { mergeHits, type PlaceHit, placeContext, placePoint, toHit } from "../../web/src/map/placefield";
import { LEVEL_ZOOM, placeBounds, placeCamera } from "../../web/src/map/placesearch";

const yokohama: PlaceHit = {
  id: "yokohama",
  name: "横浜市",
  level: "locality",
  country: "JP",
  center: [139.634, 35.45],
  bbox: [139.47, 139.79, 35.31, 35.6],
  chain: {
    country: { id: "jp", name: "日本" },
    region: { id: "kanagawa", name: "神奈川県" },
    locality: { id: "yokohama", name: "横浜市" },
  },
};

describe("place search", () => {
  it("flies to the center at the level's zoom", () => {
    expect(placeCamera(yokohama)).toEqual({ center: [139.634, 35.45], zoom: LEVEL_ZOOM.locality });
    expect(placeCamera({ ...yokohama, level: "country" }).zoom).toBe(LEVEL_ZOOM.country);
  });

  it("falls back to the middle of the box without a center", () => {
    const { center } = placeCamera({ ...yokohama, center: undefined, bbox: [0, 2, 10, 20] });
    expect(center).toEqual([1, 15]);
    expect(placePoint(yokohama)).toEqual([139.634, 35.45]);
  });

  it("frames a country by its box, anything smaller by its center", () => {
    const japan: PlaceHit = { ...yokohama, id: "jp", level: "country", bbox: [122.9, 153.99, 20.4, 45.6] };
    expect(placeBounds(japan)).toEqual([
      [122.9, 20.4],
      [153.99, 45.6],
    ]);
    expect(placeBounds(yokohama)).toBeNull();
  });

  it("flies to the capital of a country whose box spans the antimeridian", () => {
    const russia: PlaceHit = { ...yokohama, id: "ru", level: "country", bbox: [-180, 180, 41.2, 81.9] };
    expect(placeBounds(russia)).toBeNull();
    const point: PlaceHit = { ...yokohama, id: "va", level: "country", bbox: [12.45, 12.45, 41.9, 41.9] };
    expect(placeBounds(point)).toBeNull();
  });

  it("names the parents, not the place", () => {
    expect(placeContext(yokohama)).toBe("神奈川県 · 日本");
    const country: PlaceHit = {
      ...yokohama,
      id: "jp",
      name: "日本",
      level: "country",
      chain: { country: { id: "jp", name: "日本" } },
    };
    expect(placeContext(country)).toBe("");
  });

  it("names a dependency and the country it belongs to", () => {
    const district: PlaceHit = {
      ...yokohama,
      id: "ytm",
      name: "油尖旺區",
      level: "region",
      chain: {
        country: { id: "cn", name: "中国" },
        dependency: { id: "hk", name: "香港" },
        region: { id: "ytm", name: "油尖旺區" },
      },
    };
    expect(placeContext(district)).toBe("香港 · 中国");
    const hk: PlaceHit = {
      ...district,
      id: "hk",
      name: "香港",
      level: "dependency",
      chain: { country: { id: "cn", name: "中国" }, dependency: { id: "hk", name: "香港" } },
    };
    expect(placeContext(hk)).toBe("中国");
    expect(placeCamera(hk).zoom).toBe(LEVEL_ZOOM.dependency);
  });

  it("reads a county and a region of one name once", () => {
    const paris: PlaceHit = {
      ...yokohama,
      id: "paris",
      name: "Paris",
      chain: {
        country: { id: "fr", name: "France" },
        region: { id: "idf", name: "Île-de-France" },
        county: { id: "paris-dep", name: "Paris" },
        local_admin: { id: "paris-la", name: "Paris" },
        locality: { id: "paris", name: "Paris" },
      },
    };
    expect(placeContext(paris)).toBe("Île-de-France · France");
  });

  it("takes from the API only hits it can show and fly to", () => {
    expect(toHit(yokohama)).toEqual(yokohama);
    expect(toHit({ ...yokohama, level: "neighborhood" })).toBeNull();
    expect(toHit({ ...yokohama, bbox: [1, 2, 3] })).toBeNull();
    expect(toHit({ ...yokohama, bbox: [1, 2, 3, Number.NaN] })).toBeNull();
    expect(toHit({ ...yokohama, chain: undefined })).toBeNull();
    expect(toHit(null)).toBeNull();
    expect(toHit("横浜")).toBeNull();
  });

  it("reads the service's subtype levels as the module's levels", () => {
    expect(toHit({ ...yokohama, level: "localadmin" })?.level).toBe("local_admin");
    expect(toHit({ ...yokohama, level: "macroregion" })?.level).toBe("region");
    expect(toHit({ ...yokohama, level: "macrocounty" })?.level).toBe("county");
  });

  it("reads the service's flat chain as the module's", () => {
    const flat = {
      ...yokohama,
      chain: {
        country: "日本",
        region: "神奈川県",
        locality: "横浜市",
        country_id: "jp",
        region_id: "kanagawa",
        locality_id: "yokohama",
      },
      key: "横浜",
    };
    const hit = toHit(flat);
    expect(hit?.chain).toEqual(yokohama.chain);
    expect(hit && placeContext(hit)).toBe("神奈川県 · 日本");
  });

  it("lists the API's hits in its order, then the module's it left out", () => {
    const local: PlaceHit[] = [
      { ...yokohama, match: 1 },
      { ...yokohama, id: "kanagawa", name: "神奈川県", level: "region", match: 2 },
    ];
    // The API's order is kept even where `match` would sort it otherwise:
    // a name matched without its suffix ranks with an exact one.
    const remote: unknown[] = [
      { ...yokohama, id: "naka", name: "中区", level: "localadmin", match: 1 },
      { ...yokohama, id: "village", name: "横浜村", match: 0 },
      { ...yokohama, match: 1 },
      { ...yokohama, id: "bad", level: "neighborhood", match: 0 },
    ];
    const merged = mergeHits(local, remote, 8);
    expect(merged.map((hit) => hit.id)).toEqual(["naka", "village", "yokohama", "kanagawa"]);
    expect(merged[0]?.level).toBe("local_admin");
    expect(mergeHits(local, remote, 2).map((hit) => hit.id)).toEqual(["naka", "village"]);
  });

  it("keeps the module's order when the API answers nothing", () => {
    const local: PlaceHit[] = [
      { ...yokohama, id: "a" },
      { ...yokohama, id: "b" },
    ];
    expect(mergeHits(local, [], 8).map((hit) => hit.id)).toEqual(["a", "b"]);
  });
});
