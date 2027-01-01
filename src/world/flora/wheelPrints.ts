/**
 * Where a vehicle's wheels and track pods press the ground cover (issue 533, owner 9 December 2026).
 *
 * Before it a ground vehicle pressed one capsule at its middle into the grass's track map
 * (swish.ts), sized by its kind's name, and plants were parted out from that middle line; a
 * vehicle the map did not name fluttered the grass from its centre like a hovercraft. On Obsidian
 * the purple flora bent radially away from the truck and swung round as it passed.
 *
 * Now each wheel or pod the vehicle reports (`Vehicle.getWaterWheels`, every one it has, in its
 * own frame) presses its own contact patch, only while that wheel is down on the ground. A plant
 * between the wheels under a high body stands; one under a tyre is laid over along the way the
 * vehicle is travelling, not out from its middle. Nothing here names a vehicle or counts wheels.
 *
 * Plain arithmetic: no three.js, no allocation once a vehicle's arrays exist.
 */
import { defineParam } from '../../../shared/params'
import { SWISH_CELL, type Footprint } from '../terrain/swish'

/**
 * Preview: ground cover is pressed by each wheel's contact patch and laid along the travel, and a
 * plant already lying turns only slowly when a vehicle comes back over it. 0 is the grass as shipped.
 */
export const coverWheelPrints = defineParam({
  id: 'cover.wheelPrints', label: 'Grass pressed by each wheel, laid along the travel (preview)', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/** Radians a second a plant already lying in a track may turn toward a new pass (a reverse over it). */
export const coverTrackTurn = defineParam({
  id: 'cover.trackTurn', label: 'Laid grass turns to a new pass, radians a second', group: 'Graphics', scope: 'client',
  default: 0.6, min: 0, max: 6, step: 0.05,
})

/**
 * How wide a strip of ground cover each wheel or pod lays over, metres (issue 708). The track map
 * holds one bend per 0.5 m cell and presses a cell only when its centre falls inside the patch, so
 * a patch as wide as a 0.34 m tyre missed the map about half the time and the grass stood up under
 * the wheels. A tyre also pushes over the plants beside its tread. A pod or tyre wider than this
 * presses its own width.
 */
export const coverWheelPatch = defineParam({
  id: 'cover.wheelPatch', label: 'Grass laid over by each wheel, metres across', group: 'Graphics', scope: 'client',
  default: 1, min: 0.8, max: 2.5, step: 0.05,
})

/**
 * The least half width a wheel's patch may have: a little over half a cell's diagonal, so the cell
 * under any contact point always has its centre inside the patch, whatever the setting.
 */
export const WHEEL_PATCH_MIN_HALF = SWISH_CELL * Math.SQRT1_2 * 1.06

/** A wheel or pod in the body's frame (x right, y up, z back), as `Vehicle.getWaterWheels` gives it. */
export interface PrintWheel {
  x: number; y: number; z: number; radius: number; width: number
  /** A track pod's belt length on the ground, metres (issue 708); omitted for a tyre. */
  length?: number
}

/** The bottom of a tyre this close to the ground, metres, presses fully; it presses nothing from WHEEL_LIFT_NONE up. */
export const WHEEL_LIFT_FULL = 0.25
export const WHEEL_LIFT_NONE = 0.6

/** Per vehicle: where each wheel's patch was last frame (x, z pairs), NaN before the first. */
export type WheelTrail = Float64Array

export function wheelTrail(count: number, prior?: WheelTrail): WheelTrail {
  if (prior && prior.length === count * 2) return prior
  return new Float64Array(count * 2).fill(NaN)
}

/**
 * Write a footprint for each wheel that is down into `out` from `at`, and return how many. `pos`
 * and `quat` are the body's pose; `travelX`, `travelZ` the unit way it is going on the ground (its
 * heading when it is barely moving); `groundAt` the ground height at a point. `trail` holds each
 * wheel's last patch and is updated.
 */
export function wheelFootprints(
  pos: { x: number; y: number; z: number }, quat: { x: number; y: number; z: number; w: number },
  wheels: readonly PrintWheel[], groundAt: (x: number, z: number) => number,
  travelX: number, travelZ: number, trail: WheelTrail, out: Footprint[], at: number, turnRate: number,
  patch = coverWheelPatch.value,
  // Snow resolves the tyre itself. Grass needs a larger minimum to reach a cell centre.
  minHalf = WHEEL_PATCH_MIN_HALF,
): number {
  const patchHalf = Math.max(minHalf, patch * 0.5)
  const qx = quat.x, qy = quat.y, qz = quat.z, qw = quat.w
  if (!Number.isFinite(pos.x + pos.y + pos.z + qx + qy + qz + qw + travelX + travelZ)) return 0
  // Heading on the ground: the body's forward (-z), flattened.
  let fx = -2 * (qx * qz + qw * qy), fz = -(1 - 2 * (qx * qx + qy * qy))
  const n = Math.hypot(fx, fz)
  if (n > 1e-6) { fx /= n; fz /= n } else { fx = 0; fz = -1 }
  let written = 0
  for (let i = 0; i < wheels.length; i++) {
    const wh = wheels[i]
    // The bottom of the tyre below the hub, turned into the world.
    const lx = wh.x, ly = wh.y - wh.radius, lz = wh.z
    if (!Number.isFinite(lx + ly + lz + wh.radius + wh.width)) continue
    const tx = 2 * (qy * lz - qz * ly), ty = 2 * (qz * lx - qx * lz), tz = 2 * (qx * ly - qy * lx)
    const cx = pos.x + lx + qw * tx + (qy * tz - qz * ty)
    const cy = pos.y + ly + qw * ty + (qz * tx - qx * tz)
    const cz = pos.z + lz + qw * tz + (qx * ty - qy * tx)
    const px = trail[i * 2], pz = trail[i * 2 + 1]
    trail[i * 2] = cx; trail[i * 2 + 1] = cz
    const gap = cy - groundAt(cx, cz)
    if (!Number.isFinite(gap)) continue
    const w = gap <= WHEEL_LIFT_FULL ? 1 : gap >= WHEEL_LIFT_NONE ? 0 : (WHEEL_LIFT_NONE - gap) / (WHEEL_LIFT_NONE - WHEEL_LIFT_FULL)
    if (!(w > 0)) continue
    const p = out[at + written] ?? (out[at + written] = { x: 0, z: 0, px: 0, pz: 0, fx: 0, fz: -1, halfLength: 0, halfWidth: 0, w: 0 })
    const halfWidth = Math.max(patchHalf, wh.width * 0.5)
    p.x = cx; p.z = cz
    p.px = Number.isFinite(px) ? px : cx; p.pz = Number.isFinite(pz) ? pz : cz
    p.fx = fx; p.fz = fz
    p.travelX = travelX; p.travelZ = travelZ
    // The contact patch: the tread and the plants it pushes aside, a little longer than wide; the sweep from last frame does the rest.
    p.halfWidth = halfWidth
    // The shader interpolates between cell centres. Fading inside the patch left tall
    // blades half upright under the tread. Let the fade reach the next half cell (#1375).
    p.shoulder = SWISH_CELL * 0.5
    // A track pod presses its whole belt: the patch's straight part is the belt and its round ends
    // reach past it, so pods in a line leave one strip, not a row of patches (issue 708).
    const belt = wh.length !== undefined && wh.length > 0 ? wh.length * 0.5 + halfWidth : 0
    p.halfLength = Math.max(halfWidth, Math.max(0, wh.radius) * 0.4, belt)
    p.w = w
    p.part = 0
    p.turnRate = turnRate
    written++
  }
  return written
}
