import type { GeoGrid } from "../data/gridmap";
import type { BundleVariable, LinearQuantization } from "../data/manifest";
import { type CoverageBox, WHOLE_PLANE_COVERAGE } from "./tiles";

function encode(value: number, q: LinearQuantization): number {
  const code = Math.round((value - q.offset) / q.scale);
  return Math.max(q.minimumCode, Math.min(q.maximumCode, code));
}

/** One wind at a geographic pole has a different east/north pair at
 * every longitude. As in NCEP's POLFIXV, rotate to a common tangent
 * basis, average there and rotate back. Only the interleaved display
 * copy changes, and only for a complete row exactly at a pole. */
export function alignWindPoles(
  packed: Uint8Array,
  grid: GeoGrid,
  u: BundleVariable["quantization"],
  v: BundleVariable["quantization"],
  coverage: CoverageBox = WHOLE_PLANE_COVERAGE,
): void {
  if (!grid.wraps || grid.gaussian || coverage.uStart !== 0 || coverage.uEnd !== 1) return;
  if (u.type !== "linear" || v.type !== "linear") return;
  const { width, height, firstLatitude, latitudeStep, longitudeStep } = grid;
  if (packed.length !== 2 * width * height) return;
  for (const row of [0, height - 1]) {
    if (row === 0 ? coverage.vStart !== 0 : coverage.vEnd !== 1) continue;
    const latitude = firstLatitude + row * latitudeStep;
    if (Math.abs(Math.abs(latitude) - 90) > 1e-6) continue;
    // Measure angles relative to the first meridian. Its absolute
    // longitude cancels when we return to the local basis.
    const step = (Math.sign(latitude) * longitudeStep * Math.PI) / 180;
    const start = 2 * row * width;
    let east = 0;
    let north = 0;
    let complete = true;
    for (let i = 0; i < width; i++) {
      const a = packed[start + 2 * i]!;
      const b = packed[start + 2 * i + 1]!;
      if (a === u.nodataCode || b === v.nodataCode) {
        complete = false;
        break;
      }
      const x = u.offset + a * u.scale;
      const y = v.offset + b * v.scale;
      const c = Math.cos(i * step);
      const s = Math.sin(i * step);
      east += c * x - s * y;
      north += s * x + c * y;
    }
    if (!complete) continue;
    east /= width;
    north /= width;
    for (let i = 0; i < width; i++) {
      const c = Math.cos(i * step);
      const s = Math.sin(i * step);
      packed[start + 2 * i] = encode(c * east + s * north, u);
      packed[start + 2 * i + 1] = encode(-s * east + c * north, v);
    }
  }
}
