/**
 * The lamps that light the froxel volume (froxelFog.ts): the front headlights the cone batch
 * already walks each frame (vehicles/effects/cones.ts), kept as plain numbers so the volume
 * needs nothing from the vehicles. The nearest FROXEL_LAMPS to the camera are kept.
 *
 * `froxelLampsActive` is 1 while the volume is drawing the beams: the simulated cones go dark
 * then, by a uniform, so a beam is never drawn twice and nothing is rebuilt when it changes.
 */
import { renderGroup, uniform } from 'three/tsl'
import { FROXEL_LAMPS, FROXEL_NO_WATER_CEIL, type FroxelLamp } from './froxelGrid'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const lamps: FroxelLamp[] = Array.from({ length: FROXEL_LAMPS }, () => ({ x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 1, reach: 0, slope: 0, r: 0, g: 0, b: 0, waterY: FROXEL_NO_WATER_CEIL }))
const distance = new Float64Array(FROXEL_LAMPS)
let count = 0, generation = 0, eyeX = 0, eyeY = 0, eyeZ = 0

/** Start a frame's list, for a camera at (x, y, z). */
export function beginFroxelLamps(x: number, y: number, z: number): void {
  count = 0; generation++
  eyeX = Number.isFinite(x) ? x : 0
  eyeY = Number.isFinite(y) ? y : 0
  eyeZ = Number.isFinite(z) ? z : 0
}

/** Add a lamp at (x, y, z) pointing along the unit vector (dx, dy, dz). A dark or broken one is left out. */
export function addFroxelLamp(x: number, y: number, z: number, dx: number, dy: number, dz: number, reach: number, slope: number, r: number, g: number, b: number, waterY = FROXEL_NO_WATER_CEIL): void {
  if (!(reach > 0) || !(r + g + b > 0) || !Number.isFinite(x + y + z + dx + dy + dz + reach + slope + r + g + b)) return
  const d = (x - eyeX) * (x - eyeX) + (y - eyeY) * (y - eyeY) + (z - eyeZ) * (z - eyeZ)
  let at = count
  if (count === FROXEL_LAMPS) {
    // Full: it replaces the farthest, if it is nearer.
    at = 0
    for (let i = 1; i < count; i++) if (distance[i] > distance[at]) at = i
    if (!(d < distance[at])) return
  } else count++
  const lamp = lamps[at]
  lamp.x = x; lamp.y = y; lamp.z = z; lamp.dx = dx; lamp.dy = dy; lamp.dz = dz
  lamp.reach = reach; lamp.slope = Math.max(0, slope); lamp.r = r; lamp.g = g; lamp.b = b
  lamp.waterY = Number.isFinite(waterY) ? waterY : FROXEL_NO_WATER_CEIL
  distance[at] = d
}

let seen = -1

/** Whether this draw has real lamp input, without consuming it before injection. */
export function hasFreshFroxelLamps(): boolean { return generation !== seen && count > 0 }
/**
 * The lamps of the frame being drawn, for the volume. A list nobody refreshed since the last
 * call is stale (no vehicle drew this frame): it reads as empty, so a beam never lingers.
 */
export function froxelLampsNow(): { lamps: readonly FroxelLamp[]; count: number } {
  const fresh = generation !== seen
  seen = generation
  return { lamps, count: fresh ? count : 0 }
}

const state = { active: 0, volumeEnabled: false }
/** Set by the volume each frame it draws the beams, and to 0 when it stops. */
export function setFroxelLampsActive(on: boolean): void { state.active = on ? 1 : 0 }
/** Whether the active post graph has a live froxel volume consuming headlight lamps. */
export function setFroxelVolumeEnabled(on: boolean): void { state.volumeEnabled = on }
/** True when the post graph's froxel volume handles headlight beams (simulated cones can be skipped). */
export function isFroxelVolumeEnabled(): boolean { return state.volumeEnabled }
/** Whether the froxel volume is actively drawing the lamps' beams (simulated cones are redundant). */
export function isFroxelLampsActive(): boolean { return state.active > 0 }
/** 1 while the froxel volume is drawing the lamps' beams. */
export const froxelLampsActive: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => state.active)
