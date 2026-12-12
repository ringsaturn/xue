/**
 * The arithmetic that fits the globe to the warming page's map: how large a
 * sphere MapLibre has to draw for its disc to span a share of the box, and
 * the zoom that draws it.
 *
 * MapLibre's globe is a sphere seen in perspective. The camera stands a
 * fixed distance from the point of the sphere nearest it, and what it sees
 * of the sphere ends at the limb, where its line of sight is a tangent: the
 * disc on screen is smaller than the sphere's own radius at that distance,
 * by more the nearer the camera is, so a fit that takes the sphere's radius
 * for the disc's leaves the globe short of the box.
 *
 * Numbers in, numbers out: nothing here reads the map or the DOM.
 */

const RAD = Math.PI / 180;

/** MapLibre's world at zoom 0, in CSS pixels. */
const WORLD_PIXELS = 512;

/** How far the camera stands from the nearest point of the globe, in CSS
 * pixels: the distance at which the map's box spans the vertical field of
 * view, whatever the zoom. */
export function cameraDistance(boxHeight: number, fieldOfViewDegrees: number): number {
  return boxHeight / 2 / Math.tan((fieldOfViewDegrees * RAD) / 2);
}

/** The radius on screen of the disc a sphere shows to a camera `distance`
 * from its nearest point. */
export function discRadius(sphere: number, distance: number): number {
  return distance * Math.tan(Math.asin(sphere / (distance + sphere)));
}

/** The sphere whose disc has a radius of `disc` on screen: `discRadius`
 * the other way round. */
export function sphereRadius(disc: number, distance: number): number {
  const sine = Math.sin(Math.atan(disc / distance));
  return (distance * sine) / (1 - sine);
}

/** The zoom at which the globe is a sphere of `sphere` pixels around a
 * centre at `latitude`. MapLibre draws it with a radius of
 * `worldSize / (2π cos φ)`, so one sphere is a lower zoom the nearer its
 * centre is to a pole. */
export function sphereZoom(sphere: number, latitude: number): number {
  return Math.log2((2 * Math.PI * sphere * Math.cos(latitude * RAD)) / WORLD_PIXELS);
}

/** The latitude up to which a centre keeps that sphere at or above
 * `minZoom`, held to `cap`. */
export function centreLatitudeLimit(sphere: number, minZoom: number, cap: number): number {
  const cosine = Math.min(1, (WORLD_PIXELS * 2 ** minZoom) / (2 * Math.PI * sphere));
  return Math.min(cap, Math.acos(cosine) / RAD);
}

/** The disc that fits: its radius, and the height at the top of the box
 * kept clear of it. */
export interface FittedDisc {
  radius: number;
  top: number;
}

/** A corner block may reach this far into the disc. */
const CORNER_OVERLAP = 12;

/**
 * The disc that spans `fill` of the smaller side of the free part of a box.
 *
 * `block` is what is laid over the box's top left corner, by its right and
 * bottom edges. A disc centred in the box leaves the corners free, so the
 * whole box is the free part unless the block reaches into the disc. Then
 * there are two ways clear of it: the same centre and a disc drawn in to
 * the block's corner, or the full share of the box under the block. The
 * larger disc of the two is taken, so a block that only touches the disc
 * costs it a few pixels and one across the box's top moves it down.
 */
export function fittedDisc(
  width: number,
  height: number,
  block: { right: number; bottom: number } | null,
  fill: number,
): FittedDisc {
  const whole = (Math.min(width, height) * fill) / 2;
  if (block === null) return { radius: whole, top: 0 };
  // The block's corner nearest the centre of the box is its lower right one.
  const reach =
    Math.hypot(Math.max(0, width / 2 - block.right), Math.max(0, height / 2 - block.bottom)) + CORNER_OVERLAP;
  if (reach >= whole) return { radius: whole, top: 0 };
  const top = Math.min(block.bottom, height / 2);
  const under = (Math.min(width, height - top) * fill) / 2;
  return under > reach ? { radius: under, top } : { radius: reach, top: 0 };
}
