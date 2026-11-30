// The raster slots the page draws fields in, and the mosaic members that
// bring one of their own. `main.ts` owns the slots; the controllers that
// fill one (the phase, the mosaic) take it as a `RasterSlot`.

import type { BundleMetadata, ForecastBundleId, ForecastManifest, ForecastModelId } from "../data/manifest";
import type { LongitudeBand } from "../features/mosaic/mosaic";
import { ForecastLayer } from "../render/layer";
import type { VariableSession } from "./session";

/** A slot's raster layer and what it is showing. Two exist for the life
 * of the page and a session takes the slot its kind belongs to: a pressure
 * surface always draws in `lines`, everything else in `fill`, whichever of
 * them is primary at the time. A mosaic's other members each bring one of
 * their own. */
export interface RasterSlot {
  role: "fill" | "lines" | "member" | "phase";
  layer: ForecastLayer;
  /** The session feeding this slot, or null while it is empty. */
  session: VariableSession | null;
  /** Metadata object whose grid the layer is currently configured for.
   * Sessions can legitimately differ in grid (resolution tiers), so this
   * tracks the exact metadata identity rather than a poster/full flag. */
  gridSource: BundleMetadata | null;
  /** Bundle whose REAL (bundle-decoded) frame is on screen, if any. */
  displayedReal: ForecastBundleId | null;
  /** Cache key of the plane on screen, kept so the labels can be traced
   * again and the eviction pass knows to leave it alone. */
  shownKey: string | null;
  /** The other guns' keys while a composite is on screen, held from
   * eviction with `shownKey`; empty for one plane. */
  shownGuns: string[];
  /** Cache key of the plane an overlay is waiting on: the frame at the
   * primary's lead time, not decoded yet. The overlay keeps its last frame
   * up meanwhile and swaps when this one lands. */
  wantedKey: string | null;
  /** The longitudes this slot draws in: a mosaic member's band, or null
   * for the whole grid. The primary's slot takes its member's band while
   * a mosaic is the view. */
  band: LongitudeBand | null;
  /** A member slot follows the playhead by valid time (`mosaic.ts`), not
   * by lead seconds as the lines do; null for the two fixed slots. */
  member: MosaicMember | null;
}

/** An empty slot with its own layer, `forecast-<name>` on the map. */
export function makeSlot(
  role: RasterSlot["role"],
  onError: (message: string) => void,
  name: string = role,
): RasterSlot {
  return {
    role,
    layer: new ForecastLayer(onError, `forecast-${name}`),
    session: null,
    gridSource: null,
    displayedReal: null,
    shownKey: null,
    shownGuns: [],
    wantedKey: null,
    band: null,
    member: null,
  };
}

/** One dataset of the geostationary mosaic that answered: its own run
 * (manifest, pointer crc) and, unless it is the primary — whose session
 * takes the fill slot like any dataset's — a slot of its own, clipped to
 * its band and following the primary by valid time. */
export interface MosaicMember {
  id: ForecastModelId;
  manifest: ForecastManifest;
  manifestUrl: string;
  run: string;
  manifestCrc: string;
  band: LongitudeBand;
  slot: RasterSlot | null;
  /** The bundle and rung the member's slot is opening or showing
   * (`memberWantedKey`), so a repeat of the same request is a no-op. */
  wanted: string | null;
}
