/**
 * The ground's shading odometer (#784): metres added to the world position before any of the
 * ground's shading patterns (its noise, stones, cracks, bands and waves) are read, so crossing the
 * seam of a wrapping world changes nothing on screen.
 *
 * Why. A wrapping world moves the player and the camera back a whole tile when they cross its seam
 * (ProceduralTerrain.keepSeam). Heights wrap, so the land is continuous; but the patterns read the
 * unwrapped world position, so at the moment of the shift the rock, soil and snow breakup under the
 * whole view changed at once and stayed changed. Adding back the tiles the camera has been carried
 * keeps every pattern where it was. The patterns are the shipped ones: same noise, same cost.
 *
 * Limits. A place driven round the world to again shows the patterns it would have had a tile
 * along, and another player sees the patterns of their own crossings; neither shows in play. The
 * shift is held within SEAM_SHIFT_LIMIT tiles: past it the finest grain (23 cells a metre) would
 * start to lose 32-bit precision, so the shift returns to zero there, and that one crossing shows
 * the old change. Driving back and forth over a seam never reaches it.
 */
import * as THREE from 'three/webgpu'
import { renderGroup, uniform, vec3 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Tiles each way the shift may reach before it returns to zero (at 2048 m tiles, 16 km). */
export const SEAM_SHIFT_LIMIT = 8

/** Metres added to world x and z before the ground's shading patterns are read. */
export const seamShift: N = uniform(new THREE.Vector2()).setGroup(renderGroup)

/** A world point as the ground's shading patterns read it: x and z moved by the seam shift. */
export function shadeAt(p: N): N {
  return p.add(vec3(seamShift.x, 0, seamShift.y))
}

/**
 * The camera was moved (dx, dz) metres to cross the seam of a world `size` metres round: move
 * the patterns the other way. Returns whether the shift had to return to zero (a visible change).
 */
export function carrySeamShift(dx: number, dz: number, size: number): boolean {
  const s = seamShift.value as THREE.Vector2
  s.x -= dx
  s.y -= dz
  const limit = SEAM_SHIFT_LIMIT * size
  if (Math.abs(s.x) > limit || Math.abs(s.y) > limit) { s.set(0, 0); return true }
  return false
}

/** A new world starts with the patterns where its position says. */
export function resetSeamShift(): void {
  (seamShift.value as THREE.Vector2).set(0, 0)
}
