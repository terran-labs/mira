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
 * Whatever leans is a ramp to a hull, and real drives stood a Buggy on its tail on a root and then
 * on a Sunscroll's trunk. So as high as a vehicle reaches, everything is upright: a trunk is posts
 * (`trunkPosts`) and a root is fins (`rootFins`), standing where they are drawn. Above that a trunk
 * is capsules along its drawn centre line at the drawn radius, so one that wanders is followed.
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
/**
 * Metres above the ground up to which roots collide and trunks collide as upright posts. Higher than
 * a vehicle stands: a Buggy kicks its nose up off anything upright (#1121), and at 3.2 m it hung by
 * its nose on the posts' flat tops. Taller than 4 m gained nothing.
 */
export const vegRootReach = defineParam({
  id: 'world.vegRootReach', label: 'Roots and trunk posts: collide up to this height (metres)', group: 'World', scope: 'world',
  default: 4, min: 1, max: 8, step: 0.1,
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

/** Capsules for the segments of `strut` that reach below `ceiling`, cut off at `from` metres at their lower end. */
function pushStrut(out: HardCapsule[], strut: HardStrut, girth: number, scale: number, cos: number, sin: number,
  bumperY: number, floor: number, ceiling: number, from = -Infinity): void {
  const p = strut.points, n = p.length / 4
  for (let i = 1; i < n; i++) {
    const a = (i - 1) * 4, b = i * 4
    let y0 = p[a + 1] * scale, y1 = p[b + 1] * scale
    if (Math.min(y0, y1) > ceiling || Math.max(y0, y1) <= from) continue
    // As the instance matrix: scale, then turn about +y (plantChain.ts `posed`).
    let x0 = p[a] * girth, z0 = p[a + 2] * girth, x1 = p[b] * girth, z1 = p[b + 2] * girth, r0 = p[a + 3], r1 = p[b + 3]
    if (Math.min(y0, y1) < from) {
      const t = (from - y0) / (y1 - y0), x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t, r = r0 + (r1 - r0) * t
      if (y0 < y1) { y0 = from; x0 = x; z0 = z; r0 = r } else { y1 = from; x1 = x; z1 = z; r1 = r }
    }
    const wx0 = x0 * cos + z0 * sin, wz0 = -x0 * sin + z0 * cos
    const wx1 = x1 * cos + z1 * sin, wz1 = -x1 * sin + z1 * cos
    const dx = wx1 - wx0, dy = y1 - y0, dz = wz1 - wz0
    const length = Math.hypot(dx, dy, dz)
    // The segment a bumper meets takes the radius drawn at the bumper, not its ends' mean: that is
    // the radius a driver sees stop the car.
    const spansBumper = Math.min(y0, y1) <= bumperY && Math.max(y0, y1) >= bumperY && Math.abs(y1 - y0) > 1e-6
    const drawn = spansBumper
      ? r0 + (r1 - r0) * ((bumperY - y0) / (y1 - y0))
      : (r0 + r1) * 0.5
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
 * Metres up to which a trunk or stem stands as posts, 0 for one that has none: it starts above a
 * bumper (a side arm, and a post under it would be a wall with nothing drawn there) or ends below one.
 */
function postTop(strut: HardStrut, scale: number): number {
  if (strut.role === 'root') return 0
  const p = strut.points, foot = p[1] * scale, own = p[p.length - 3] * scale
  if (foot > vegBumperHeight.value || own <= vegBumperHeight.value) return 0
  return own >= vegRootReach.value ? vegRootReach.value : Math.max(own, vegTallHeight.value)
}

/**
 * The capsules of a plant's trunks and stems, in its own frame, followed to their tops. One that
 * stands as posts (`trunkPosts`) has capsules only above them. `yaw` is radians about +y as
 * `Quaternion.setFromAxisAngle`.
 */
export function trunkCapsules(shape: HardShape, girth: number, scale: number, yaw: number): HardCapsule[] {
  const out: HardCapsule[] = []
  if (!(girth > 0 && scale > 0) || !Number.isFinite(yaw)) return out
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  for (const strut of shape.struts) {
    if (strut.role === 'root') continue
    pushStrut(out, strut, girth, scale, cos, sin, vegBumperHeight.value, 0, Infinity, postTop(strut, scale) || -Infinity)
  }
  return out
}

/** One upright post of a trunk as a vehicle meets it, in the plant's frame. */
export interface TrunkPost {
  /** Centre. */
  x: number; y: number; z: number
  halfHeight: number
  radius: number
}

/**
 * A plant's trunks and stems as upright posts, as high as a vehicle reaches (issue 1011). A post
 * stands wherever the trunk is drawn between a bumper's height and `world.vegRootReach`, at the
 * radius drawn there. One that stands inside another is dropped, so a straight trunk is one post
 * as thick as it is at the bumper, and a trunk that wanders is a short row of them.
 *
 * Why not capsules along the drawn trunk: a trunk that leans, or thins as it rises, is a ramp, just
 * as a root is. A real drive (24 December 2026) put a Buggy on its tail at 95 degrees on a
 * Sunscroll at 16 m/s, and in the rig most tapering or leaning kinds could leave one standing there.
 */
export function trunkPosts(shape: HardShape, girth: number, scale: number, yaw: number): TrunkPost[] {
  const out: TrunkPost[] = []
  if (!(girth > 0 && scale > 0) || !Number.isFinite(yaw)) return out
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const bumperY = vegBumperHeight.value
  for (const strut of shape.struts) {
    const top = postTop(strut, scale)
    if (!top) continue
    const first = out.length, p = strut.points
    const stand = (x: number, z: number, radius: number) => {
      if (!(radius > 0) || !Number.isFinite(x + z + radius)) return
      const wx = x * cos + z * sin, wz = -x * sin + z * cos
      for (let k = first; k < out.length; k++) {
        if (Math.hypot(out[k].x - wx, out[k].z - wz) + radius <= out[k].radius + 0.02) return
      }
      out.push({ x: wx, y: (top - FOOT) * 0.5, z: wz, halfHeight: (top + FOOT) * 0.5, radius })
    }
    for (let a = 0, b = 4; b < p.length; a += 4, b += 4) {
      const y0 = p[a + 1] * scale, y1 = p[b + 1] * scale
      if (Math.max(y0, y1) < bumperY || Math.min(y0, y1) > top) continue
      // The stretch of this segment between the bumper and the posts' top, as shares of its length.
      const at = (y: number) => y1 === y0 ? 0 : Math.min(1, Math.max(0, (y - y0) / (y1 - y0)))
      const t0 = y1 === y0 ? 0 : at(y0 < y1 ? bumperY : top), t1 = y1 === y0 ? 1 : at(y0 < y1 ? top : bumperY)
      // Close enough together that a hull finds no gap between two posts of one trunk.
      const run = Math.hypot(p[b] - p[a], p[b + 2] - p[a + 2]) * girth * (t1 - t0)
      const steps = Math.min(16, Math.max(1, Math.ceil(run / Math.max(0.1, Math.min(p[a + 3], p[b + 3]) * girth))))
      for (let i = 0; i <= steps; i++) {
        const t = t0 + (t1 - t0) * i / steps
        stand((p[a] + (p[b] - p[a]) * t) * girth, (p[a + 2] + (p[b + 2] - p[a + 2]) * t) * girth, (p[a + 3] + (p[b + 3] - p[a + 3]) * t) * girth)
      }
    }
  }
  return out
}

/**
 * One piece of a root as a vehicle meets it, in the plant's frame: an upright slab standing on the
 * piece's shadow on the ground.
 */
export interface RootFin {
  /** Centre. */
  x: number; y: number; z: number
  /** Half extents: along the root's shadow, upward, and across the root. */
  halfLength: number; halfHeight: number; halfWidth: number
  /** Radians about +y that turn +x onto the shadow's line, as `Quaternion.setFromAxisAngle`. */
  yaw: number
}

/**
 * Metres a fin or a post goes on below its plant's root: on a slope the ground under a downhill root
 * is lower than the root of the tree, and a fin that ended at the tree's own level would stand on air there.
 */
const FOOT = 1

/**
 * A plant's roots as fins (issue 1011). Each drawn segment of a root, from where it rises past
 * `world.vegBumperHeight`, is an upright slab as wide as the root is drawn and as tall as the root
 * itself, or `world.vegTallHeight` if that is more.
 *
 * Why not capsules along the root: a prop root leans, and a leaning capsule is a ramp. On the
 * owner's "mangrove" the first real drive (24 December 2026) stopped a Buggy on the roots and then
 * stood it on its tail at 67 degrees, 88 with the wheel thrown about, because thrust pushed its hull
 * up the lean. Slabs only as tall as each segment are a staircase, and a hull moving fast mounts a
 * step lower than its nose just the same. A fin is taller than any vehicle, so a hull can only meet
 * its side: it stops level and backs away. Below the bumper nothing collides, so the wall stands
 * where the root is seen to meet a nose and not out at its toe. Wheels do not feel timber at all
 * (`TIMBER_GROUPS`, physics.ts), so nothing ever stands on a fin.
 */
export function rootFins(shape: HardShape, girth: number, scale: number, yaw: number): RootFin[] {
  const out: RootFin[] = []
  if (!(girth > 0 && scale > 0) || !Number.isFinite(yaw)) return out
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const bumperY = vegBumperHeight.value, floor = vegRootFloor.value, ceiling = vegRootReach.value
  const segments: HardCapsule[] = []
  for (const strut of shape.struts) {
    if (strut.role !== 'root') continue
    segments.length = 0
    pushStrut(segments, strut, girth, scale, cos, sin, bumperY, floor, ceiling)
    let own = 0
    for (const c of segments) own = Math.max(own, c.y + Math.abs(c.ay) * c.halfHeight + c.radius)
    const top = Math.max(own, vegTallHeight.value)
    for (const c of segments) {
      // The stretch of this segment at or above the bumper, as distances along its axis from its centre.
      let t0 = -c.halfHeight, t1 = c.halfHeight
      if (Math.abs(c.ay) < 1e-6) {
        if (c.y < bumperY) continue
      } else {
        const cross = (bumperY - c.y) / c.ay
        if (c.ay > 0) t0 = Math.max(t0, cross)
        else t1 = Math.min(t1, cross)
        if (t1 < t0) continue
      }
      const mid = (t0 + t1) * 0.5, flat = Math.hypot(c.ax, c.az)
      out.push({
        x: c.x + c.ax * mid, y: (top - FOOT) * 0.5, z: c.z + c.az * mid,
        halfLength: (t1 - t0) * 0.5 * flat + c.radius, halfHeight: (top + FOOT) * 0.5, halfWidth: c.radius,
        yaw: flat > 1e-6 ? Math.atan2(-c.az, c.ax) : 0,
      })
    }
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
 * A standing plant's body: the capsules of its trunk and stems above a vehicle's reach, which lean
 * together on one spring along the mushrooms' curve, and its posts and roots, which stay planted.
 */
export interface StandContact {
  /** Trunk and stems above their posts, in the plant's frame at rest. */
  capsules: HardCapsule[]
  /** Trunk and stems as high as a vehicle reaches, as upright posts. Never posed: a post that leaned would be a ramp. */
  posts: TrunkPost[]
  /** Roots, as fins in the plant's frame. Never posed. */
  roots: RootFin[]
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
    capsules: trunkCapsules(shape, girth, scale, yaw),
    posts: trunkPosts(shape, girth, scale, yaw),
    roots: rootFins(shape, girth, scale, yaw),
    height: contact.height, neck, sway: Math.max(1e-3, contact.sway), resistance,
  }
}
