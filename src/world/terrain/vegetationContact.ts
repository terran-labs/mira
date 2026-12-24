/**
 * One contact rule for every plant with hard parts (issue 1011).
 *
 * The owner, 24 December 2026: "If it looks solid and it's taller than the vehicle, it shouldn't
 * just bend over easily. It should be more squishy and flexible like the mushrooms are, with
 * resistance that pushes back."
 *
 * A generator records the trunks, stems and roots it draws (hardParts.ts). This turns that record,
 * with one plant's girth and height, into what a vehicle meets. Nothing here knows a species' name:
 *
 *  - SOFT: thinner at a bumper's height than `world.plantChainSolidGirth`. It bends away.
 *  - LOW: solid, and no taller than `world.vegTallHeight`. A vehicle may press it over.
 *  - STANDING: solid and taller. It never gives way. It sways on the mushrooms' spring by at most
 *    `world.vegStandTilt`, less in proportion as it is thicker than `world.vegFlexGirth`.
 *
 * Its colliders are capsules along the drawn centre lines at the drawn radius, so a trunk that
 * wanders is followed and a prop root stands where it is drawn.
 */
import { defineParam } from '../../../shared/params'
import { type HardRole, type HardShape, type HardStrut, mainTrunk, strutRadiusAt } from './hardParts'
import { plantChainSolidGirth } from './plantChain'

/** Metres above the ground where a vehicle's nose meets a trunk: the radius there is the one that must be right. */
export const vegBumperHeight = defineParam({
  id: 'world.vegBumperHeight', label: 'Plants: height a bumper meets a trunk (metres)', group: 'World', scope: 'world',
  default: 0.5, min: 0.1, max: 1.5, step: 0.05,
})
/** Metres: a solid plant taller than this stands; it does not fold for a vehicle. About the tallest vehicle. */
export const vegTallHeight = defineParam({
  id: 'world.vegTallHeight', label: 'Plants: taller than this, a solid plant never folds (metres)', group: 'World', scope: 'world',
  default: 2.4, min: 0.5, max: 8, step: 0.1,
})
/** Radians: the most a standing plant sways at its top, for one as thin as `world.vegFlexGirth`. */
export const vegStandTilt = defineParam({
  id: 'world.vegStandTilt', label: 'Standing plants: most sway (radians)', group: 'World', scope: 'world',
  default: 0.2, min: 0, max: 0.5, step: 0.01,
})
/** Metres: a standing trunk this thick or thinner sways the full `world.vegStandTilt`; thicker ones less, in proportion. */
export const vegFlexGirth = defineParam({
  id: 'world.vegFlexGirth', label: 'Standing plants: trunk radius that sways fully (metres)', group: 'World', scope: 'world',
  default: 0.3, min: 0.05, max: 2, step: 0.05,
})
/** Metres: the thinnest a root's collider is made, so a fast hull cannot step over a thin root between two physics steps. */
export const vegRootFloor = defineParam({
  id: 'world.vegRootFloor', label: 'Roots: thinnest collider (metres)', group: 'World', scope: 'world',
  default: 0.18, min: 0.05, max: 0.5, step: 0.01,
})
/** Metres above the ground up to which roots collide: above it no vehicle on the ground reaches them. */
export const vegRootReach = defineParam({
  id: 'world.vegRootReach', label: 'Roots: collide up to this height (metres)', group: 'World', scope: 'world',
  default: 3.2, min: 1, max: 8, step: 0.1,
})

export type VegClass = 'soft' | 'low' | 'standing'

export interface VegContact {
  cls: VegClass
  /** Drawn radius of the main trunk at a bumper's height, metres as planted. 0 with no trunk. */
  bumperRadius: number
  /** Metres from root to the top of its trunks as planted. */
  height: number
  /** Radians: the most it leans. 0 for a soft or low plant: their own solvers decide. */
  sway: number
}

/** How one plant answers a vehicle, from its recorded shape, girth (horizontal scale) and height scale. */
export function vegetationContact(shape: HardShape, girth: number, scale: number): VegContact {
  const trunk = mainTrunk(shape)
  const height = shape.height * scale
  if (!trunk || !(girth > 0 && scale > 0)) return { cls: 'soft', bumperRadius: 0, height, sway: 0 }
  // A trunk shorter than a bumper is read at its middle.
  const top = trunk.points[trunk.points.length - 3] * scale
  const at = Math.min(vegBumperHeight.value, top * 0.5)
  const bumperRadius = strutRadiusAt(trunk, at / scale, Infinity) * girth
  if (bumperRadius < plantChainSolidGirth.value) return { cls: 'soft', bumperRadius, height, sway: 0 }
  if (height <= vegTallHeight.value) return { cls: 'low', bumperRadius, height, sway: 0 }
  const sway = vegStandTilt.value * Math.min(1, vegFlexGirth.value / bumperRadius)
  return { cls: 'standing', bumperRadius, height, sway }
}

/** One capsule in the plant's frame (root at the origin, girth, height and yaw applied). */
export interface HardCapsule {
  role: HardRole
  /** Centre. */
  x: number; y: number; z: number
  /** Unit axis, from its lower end to its upper. */
  ax: number; ay: number; az: number
  halfHeight: number
  radius: number
}

function pushStrut(out: HardCapsule[], strut: HardStrut, girth: number, scale: number, cos: number, sin: number,
  bumperY: number, floor: number, ceiling: number): void {
  const p = strut.points, n = p.length / 4
  for (let i = 1; i < n; i++) {
    const a = (i - 1) * 4, b = i * 4
    const y0 = p[a + 1] * scale, y1 = p[b + 1] * scale
    if (Math.min(y0, y1) > ceiling) continue
    // As the instance matrix: scale, then turn about +y (plantChain.ts `posed`).
    const x0 = p[a] * girth, z0 = p[a + 2] * girth, x1 = p[b] * girth, z1 = p[b + 2] * girth
    const wx0 = x0 * cos + z0 * sin, wz0 = -x0 * sin + z0 * cos
    const wx1 = x1 * cos + z1 * sin, wz1 = -x1 * sin + z1 * cos
    const dx = wx1 - wx0, dy = y1 - y0, dz = wz1 - wz0
    const length = Math.hypot(dx, dy, dz)
    // The segment a bumper meets takes the radius drawn at the bumper, not its ends' mean: that is
    // the radius a driver sees stop the car.
    const spansBumper = Math.min(y0, y1) <= bumperY && Math.max(y0, y1) >= bumperY && Math.abs(y1 - y0) > 1e-6
    const drawn = spansBumper
      ? p[a + 3] + (p[b + 3] - p[a + 3]) * ((bumperY - y0) / (y1 - y0))
      : (p[a + 3] + p[b + 3]) * 0.5
    const radius = Math.max(floor, drawn * girth)
    if (!(radius > 0) || !Number.isFinite(length + radius)) continue
    const inv = length > 1e-6 ? 1 / length : 0
    out.push({
      role: strut.role,
      x: (wx0 + wx1) * 0.5, y: (y0 + y1) * 0.5, z: (wz0 + wz1) * 0.5,
      ax: inv ? dx * inv : 0, ay: inv ? dy * inv : 1, az: inv ? dz * inv : 0,
      halfHeight: length * 0.5, radius,
    })
  }
}

/**
 * The capsules of a plant's hard parts of the given roles, in its own frame. `yaw` is radians about
 * +y as `Quaternion.setFromAxisAngle`. Trunks and stems are followed to their tops; roots only up
 * to `world.vegRootReach`, and never thinner than `world.vegRootFloor`.
 */
export function hardCapsules(shape: HardShape, girth: number, scale: number, yaw: number, roles: readonly HardRole[]): HardCapsule[] {
  const out: HardCapsule[] = []
  if (!(girth > 0 && scale > 0) || !Number.isFinite(yaw)) return out
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const bumperY = vegBumperHeight.value
  for (const strut of shape.struts) {
    if (!roles.includes(strut.role)) continue
    const root = strut.role === 'root'
    pushStrut(out, strut, girth, scale, cos, sin, bumperY, root ? vegRootFloor.value : 0, root ? vegRootReach.value : Infinity)
  }
  return out
}

/**
 * The radius a bot must keep clear of round a plant's root, metres: its trunk at the bumper, or
 * with `withRoots` the reach of its root cage within a vehicle's height.
 */
export function hardFootprint(shape: HardShape, girth: number, scale: number, withRoots: boolean): number {
  let reach = 0
  const ceiling = vegRootReach.value
  for (const s of shape.struts) {
    if (s.role === 'root' && !withRoots) continue
    const p = s.points
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 1] * scale > ceiling) continue
      reach = Math.max(reach, (Math.hypot(p[i], p[i + 2]) + p[i + 3]) * girth)
    }
  }
  return reach
}

/**
 * A standing plant's body: the capsules of its trunk and stems, which lean together on one spring
 * along the mushrooms' curve, and its roots, which stay planted.
 */
export interface StandContact {
  /** Trunk and stems, in the plant's frame at rest. */
  capsules: HardCapsule[]
  /** Roots, in the plant's frame. Never posed. */
  roots: HardCapsule[]
  /** Metres from root to top as planted. */
  height: number
  /** Metres up the main trunk the bend curve runs; above it everything rides the curve's tangent. */
  neck: number
  /** Radians: the most it leans. */
  sway: number
  /** Inertia against a push, as a mushroom's (`mushroomResistance`): 1 for a slight plant, more with size. */
  resistance: number
}

/** A standing plant's body from its recorded shape and how it is planted. */
export function standContact(shape: HardShape, girth: number, scale: number, yaw: number, contact: VegContact): StandContact {
  const trunk = mainTrunk(shape)
  const neck = Math.max(0.5, (trunk ? trunk.points[trunk.points.length - 3] : shape.height) * scale)
  // As a chain's (plantChain.ts): a grown 3.6 m mushroom resists 2.5, growing as the square of
  // size; a trunk slighter than a cubic metre for each metre of height gives a little more.
  const volume = Math.PI * contact.bumperRadius * contact.bumperRadius * contact.height
  const resistance = Math.pow(Math.max(0.5, 2.5 * (contact.height / 3.6) ** 2
    * Math.min(1, Math.sqrt(volume / Math.max(0.1, contact.height)))), 0.85)
  return {
    capsules: hardCapsules(shape, girth, scale, yaw, ['trunk', 'stem']),
    roots: hardCapsules(shape, girth, scale, yaw, ['root']),
    height: contact.height, neck, sway: Math.max(1e-3, contact.sway), resistance,
  }
}
