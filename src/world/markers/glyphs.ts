import { Vector3 } from 'three/webgpu'
import { Ribbons } from './hologram'

/**
 * Two four-sided cuts joined at the girdle. Keep the facets flat and the
 * ridge sharp, including on the underside when the bearing rolls through.
 * The outline runs anticlockwise from the tip, looking at the front.
 */
function jewel(tip: Vector3, left: Vector3, tail: Vector3, right: Vector3, front: Vector3, back: Vector3) {
  const cut = new Ribbons()
  for (const apex of [front, back]) {
    const [a, b] = apex === front ? [left, right] : [right, left]
    cut.facet(tip, a, apex, 0.58)
    cut.facet(a, tail, apex, 1.55)
    cut.facet(tail, b, apex, 0.42)
    cut.facet(b, tip, apex, 1.18)
  }
  return cut
}

/** A swept wing with a recessed tail and a raised keel. Local -Z is the bearing. */
export function buildGuideArrowGeometry() {
  const tip = new Vector3(0, 0, -0.59)
  const dart = jewel(
    tip, new Vector3(-0.36, 0, 0.44),
    new Vector3(0, 0, 0.24), new Vector3(0.36, 0, 0.44),
    new Vector3(0, 0.145, 0.12), new Vector3(0, -0.145, 0.12),
  )
  const geometry = dart.geometry()
  // The placement radius must cover a full turn about the pivot, including the tip.
  geometry.boundingSphere!.set(new Vector3(), tip.length())
  return geometry
}

export const EMBLEM_RADIUS = 0.46
export const EMBLEM_DEPTH = 0.18
export const BEAM_FOOT = EMBLEM_RADIUS + 0.12
export const BEAM_HALF_WIDTH = 0.04

/** The same cut upright, with a higher crown and a long lower point. */
export function buildItMarkerGeometry() {
  const diamond = jewel(
    new Vector3(0, EMBLEM_RADIUS, 0), new Vector3(-0.33, 0.065, 0),
    new Vector3(0, -EMBLEM_RADIUS, 0), new Vector3(0.33, 0.065, 0),
    new Vector3(0, 0.065, EMBLEM_DEPTH), new Vector3(0, 0.065, -EMBLEM_DEPTH),
  )
  // Keep the full height for a distant driver, but leave air above the tip
  // and let the shaft dissolve into the sky at both ends.
  const stops = [[0, 0], [0.55, 0.34], [3, 0.24], [13, 0.12], [40, 0]]
  const at = (y: number, side: number) => new Vector3(side * (BEAM_HALF_WIDTH + y * 0.0015), BEAM_FOOT + y, 0)
  for (let i = 1; i < stops.length; i++) {
    const [a, start] = stops[i - 1], [b, end] = stops[i]
    diamond.band(at(a, -1), at(a, 1), at(b, -1), at(b, 1), start, end, 1)
  }
  return diamond.geometry()
}
