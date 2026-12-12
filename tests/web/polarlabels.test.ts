import { layers, namedFlavor } from "@protomaps/basemaps";
import { describe, expect, it } from "vitest";
import { polarDetail, polarLayer, polarPlaces } from "../../web/src/map/globelabels";

describe("polar labels", () => {
  it.each(["white", "dark"] as const)("shares the %s basemap's typography, placement and paint", (theme) => {
    const basemap = layers("protomaps", namedFlavor(theme), { lang: "zh-Hans" });
    const styles = new Set(polarPlaces().features.map((place) => place.properties?.style));
    expect(styles).toEqual(new Set(["water_label_ocean", "earth_label_islands", "places_region", "places_locality"]));
    for (const style of styles) {
      const template = basemap.find((layer) => layer.id === style);
      if (template?.type !== "symbol") throw new Error(`missing basemap label ${style}`);
      const layer = polarLayer(template);
      expect(layer.layout).toEqual({ ...template.layout, "text-field": ["get", "name"] });
      expect(layer.paint).toEqual(template.paint);
      expect(layer).not.toHaveProperty("source-layer");
    }
  });

  it("keeps the same detail for the same apparent globe size", () => {
    expect(polarDetail(3.5, 0)).toBe(0);
    expect(polarDetail(2.5, 60)).toBe(3);
    expect(polarDetail(2.5, -60)).toBe(3);
    expect(polarDetail(0.5, 83)).toBe(3);
  });

  it("names both hemispheres and keeps tiled labels inside the Mercator limit", () => {
    const places = polarPlaces().features;
    for (const sign of [1, -1]) {
      expect(places.some((p) => p.geometry.coordinates[1]! * sign > 70 && p.properties?.rank === 2)).toBe(true);
    }
    for (const place of places) {
      expect(Math.abs(place.geometry.coordinates[1]!)).toBeLessThan(85.05113);
      expect(place.properties?.name).toBeTruthy();
    }
  });
});
