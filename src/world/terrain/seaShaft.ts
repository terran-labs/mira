/**
 * Flexible shafts for the sea's tall plants (issue 417): kelp, seaweed and lantern plumes give
 * way where a vehicle touches them, at any height up the shaft, and push back gently.
 *
 * Before it, kelp alone answered a vehicle: a rigid post over the lowest sixth of its height and
 * a drag measured against a straight line up from its root. Seaweed and plumes were ghosts, and
 * every plant drew its lean from the root whatever height it was touched at.
 *
 * Two parts, both here as plain functions so they can be tested without a renderer:
 *
 *  - `shaftBend`: the shape a shaft takes when it is pushed aside at a share `at` of its height.
 *    Rooted and upright at the bed, curving out to the full push at the touch, and trailing a
 *    little back above it, as a held reed does. The plant shader draws the same curve
 *    (SeabedLife.ts).
 *  - `shaftContact`: the change of velocity a vehicle takes in a step from a shaft it is
 *    pressing into. A soft spring out from the shaft and a drag on what the vehicle is doing.
 *    Both weaken up the shaft: the root is firm, the top is nearly water.
 *
 * What it may never do (AGENTS.md, nothing but physics moves a player, and never against
 * them): it never lifts or sinks a vehicle, never leaves one faster than it was (past walking
 * pace, which is all its push can ease a resting one out at), never holds one (the spring
 * points out of the shaft from wherever the vehicle is), and never returns anything that is
 * not finite.
 */
import type RAPIER from '@dimforge/rapier3d-compat'
import { chassisGap } from './sceneryContact'
import { KELP_FOOT_TOP } from './kelpFoot'

export type ShaftKind = 'kelp' | 'seaweed' | 'lantern' | 'softReef'
type OnShaftTouch = (x: number, y: number, z: number, alongX: number, alongZ: number, load: number, keel: number) => void

/** A plant's shaft: its root on the bed, how tall it stands, how wide it is at unit scale. */
export interface SeaShaft {
  x: number
  y: number
  z: number
  height: number
  /** Kelp's girth, or the plant's horizontal scale. */
  scale: number
  kind: ShaftKind
  /** The share of the seabed life setting from which this plant is drawn: below it, it is not there. */
  from: number
}

/** How firm each kind is at its root and its top (spring, 1 / s^2), how much it drags (1 / s), and its reach at root and top, metres at unit scale. */
export const SHAFT_KINDS: Readonly<Record<ShaftKind, { spring: number; springTop: number; drag: number; dragTop: number; reach: number; reachTop: number }>> = {
  // A kelp stipe is a rope of muscle at the bed and a spray of blades at the top.
  kelp: { spring: 9, springTop: 1.6, drag: 1.1, dragTop: 0.45, reach: 0.3, reachTop: 0.62 },
  seaweed: { spring: 4, springTop: 0.8, drag: 0.8, dragTop: 0.3, reach: 0.34, reachTop: 0.5 },
  lantern: { spring: 5, springTop: 1.2, drag: 0.6, dragTop: 0.3, reach: 0.26, reachTop: 0.36 },
  // The soft reef (anemone crowns, sea fans, staghorn; issue 533): its reach is the form's own,
  // measured by the reef (BenthicReef.ts), so the shares here are of a unit reach.
  softReef: { spring: 6, springTop: 1.4, drag: 0.9, dragTop: 0.35, reach: 1, reachTop: 1 },
}
/** The most a shaft changes a vehicle's velocity by its spring, metres a second each second, at full strength. */
export const SHAFT_PUSH_MOST = 3
/** The most of a vehicle's velocity a shaft's drag takes in one step. */
export const SHAFT_DRAG_MOST = 0.12
/** Walking pace, metres a second: the most a shaft's push alone brings a slow or resting vehicle to as it eases it out. */
export const SHAFT_EASE_SPEED = 1.5
/** A vehicle this far over a plant's top, metres, does not touch it. */
export const SHAFT_OVER_TOP = 0.5
/** The lowest a touch counts as on the shaft, as a share of its height: under it the bend's curve would have no length to turn in. */
export const SHAFT_TOUCH_LEAST = 0.12
/** How much of the push the shaft keeps above the touch at its very tip. */
export const SHAFT_TIP_KEEPS = 0.72

/** Seagrass tufts in a cell of the grid at which a meadow drags as much as it ever does. */
export const MEADOW_FULL = 60
/** The share of a vehicle's velocity a full meadow takes in a second, hull deep in it. */
export const MEADOW_DRAG = 0.35

/** Half a hull's length (along its nose), width and height, metres, in its own frame. */
export interface Hull { halfLength: number; halfWidth: number; halfHeight: number }
const HULLS = new WeakMap<object, Hull>()
const ORDINARY: Readonly<Hull> = Object.freeze({ halfLength: 2.2, halfWidth: 1.1, halfHeight: 0.9 })

/**
 * The box a vehicle's solid colliders fill in its own frame, measured once a body (issue 465):
 * a plant is parted by a hull's sides and brushed over its whole height, not by a point at its
 * middle. A body with no solid collider, or one whose shape cannot be measured, is an ordinary hull.
 */
export function hullOf(body: RAPIER.RigidBody): Readonly<Hull> {
  const known = HULLS.get(body)
  if (known) return known
  let hx = 0, hy = 0, hz = 0
  try {
    let bt: RAPIER.Vector | undefined, bq: RAPIER.Rotation | undefined
    for (let i = 0; i < body.numColliders(); i++) {
      const collider = body.collider(i)
      if (collider.isSensor()) continue
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const shape = collider.shape as any
      let ex = 0, ey = 0, ez = 0
      if (shape?.halfExtents) { ex = shape.halfExtents.x; ey = shape.halfExtents.y; ez = shape.halfExtents.z }
      else if (typeof shape?.halfHeight === 'number' && typeof shape?.radius === 'number') { ex = ez = shape.radius; ey = shape.halfHeight + shape.radius }
      else if (typeof shape?.radius === 'number') ex = ey = ez = shape.radius
      else if (shape?.vertices?.length >= 3) { for (let k = 0; k + 2 < shape.vertices.length; k += 3) { ex = Math.max(ex, Math.abs(shape.vertices[k])); ey = Math.max(ey, Math.abs(shape.vertices[k + 1])); ez = Math.max(ez, Math.abs(shape.vertices[k + 2])) } }
      else continue
      // The collider's place and turn in the body's frame.
      // Read wrt-parent directly so a far body.setTranslation(...) before world.step()
      // never reads a stale world-space collider.translation().
      const lt = typeof collider.translationWrtParent === 'function' ? collider.translationWrtParent() : null
      const lq = typeof collider.rotationWrtParent === 'function' ? collider.rotationWrtParent() : null
      let lx: number, ly: number, lz: number, rx: number, ry: number, rz: number, rw: number
      if (lt && lq) {
        lx = lt.x; ly = lt.y; lz = lt.z
        rx = lq.x; ry = lq.y; rz = lq.z; rw = lq.w
      } else {
        bt ??= body.translation()
        bq ??= body.rotation()
        const ct = collider.translation(), cq = collider.rotation()
        const qx = -bq.x, qy = -bq.y, qz = -bq.z, qw = bq.w
        const dx = ct.x - bt.x, dy = ct.y - bt.y, dz = ct.z - bt.z
        const tx = 2 * (qy * dz - qz * dy), ty = 2 * (qz * dx - qx * dz), tz = 2 * (qx * dy - qy * dx)
        lx = dx + qw * tx + (qy * tz - qz * ty); ly = dy + qw * ty + (qz * tx - qx * tz); lz = dz + qw * tz + (qx * ty - qy * tx)
        rx = qw * cq.x + qx * cq.w + qy * cq.z - qz * cq.y; ry = qw * cq.y - qx * cq.z + qy * cq.w + qz * cq.x
        rz = qw * cq.z + qx * cq.y - qy * cq.x + qz * cq.w; rw = qw * cq.w - qx * cq.x - qy * cq.y - qz * cq.z
      }
      // The turned box's reach along each of the body's axes: the rows of |R| times the half extents.
      const ax = Math.abs(1 - 2 * (ry * ry + rz * rz)) * ex + Math.abs(2 * (rx * ry - rz * rw)) * ey + Math.abs(2 * (rx * rz + ry * rw)) * ez
      const ay = Math.abs(2 * (rx * ry + rz * rw)) * ex + Math.abs(1 - 2 * (rx * rx + rz * rz)) * ey + Math.abs(2 * (ry * rz - rx * rw)) * ez
      const az = Math.abs(2 * (rx * rz - ry * rw)) * ex + Math.abs(2 * (ry * rz + rx * rw)) * ey + Math.abs(1 - 2 * (rx * rx + ry * ry)) * ez
      hx = Math.max(hx, Math.abs(lx) + ax); hy = Math.max(hy, Math.abs(ly) + ay); hz = Math.max(hz, Math.abs(lz) + az)
    }
  } catch { hx = hy = hz = 0 }
  const ok = Number.isFinite(hx + hy + hz) && hx > 0.05 && hy > 0.05 && hz > 0.05
  // Held to sizes a vehicle has: a broken collider must not part the whole sea.
  const hull: Hull = ok ? { halfLength: Math.min(12, Math.max(hz, hx)), halfWidth: Math.min(6, Math.min(hz, hx)), halfHeight: Math.min(6, hy) } : { ...ORDINARY }
  if (ok && hz < hx) { hull.halfLength = Math.min(12, hz); hull.halfWidth = Math.min(6, hx) }
  HULLS.set(body, hull)
  return hull
}

const clamp01 = (x: number) => (x > 0 ? (x < 1 ? x : 1) : 0)
const smooth = (t: number) => t * t * (3 - 2 * t)

/**
 * How far aside a point of a shaft is drawn, as a share of the push at the touch, for a point a
 * share `u` up the shaft pushed at a share `at`. 0 at the root with no slope there (the shaft
 * leaves the bed upright), 1 at the touch, easing to SHAFT_TIP_KEEPS at the tip.
 */
export function shaftBend(u: number, at: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(at)) return 0
  const touch = Math.min(1, Math.max(SHAFT_TOUCH_LEAST, at)), up = clamp01(u)
  if (up <= touch) return smooth(up / touch)
  return 1 - (1 - SHAFT_TIP_KEEPS) * smooth((up - touch) / Math.max(1e-6, 1 - touch))
}

/** How far the push at the touch moves the shaft, metres, for a plant `height` tall touched at a share `at`: more for a taller plant and a higher touch. */
export function shaftPush(height: number, at: number): number {
  const touch = Math.min(1, Math.max(SHAFT_TOUCH_LEAST, Number.isFinite(at) ? at : 1))
  return (0.16 * Math.max(0, Number.isFinite(height) ? height : 0) + 1.4) * (0.55 + 0.45 * touch)
}

/** A shaft's reach from its axis at a share `u` of its height, metres. */
export function shaftReach(shaft: SeaShaft, u: number): number {
  const kind = SHAFT_KINDS[shaft.kind], up = clamp01(u)
  return Math.max(0, shaft.scale) * (kind.reach + (kind.reachTop - kind.reach) * up)
}

export interface ShaftForce { x: number; y: number; z: number }
const NONE: Readonly<ShaftForce> = Object.freeze({ x: 0, y: 0, z: 0 })

/**
 * The change of a vehicle's velocity in a step of `dt` from a shaft it has pressed `depth`
 * metres into at a share `u` of the shaft's height. (`nx`, `nz`) points level out of the shaft
 * toward the vehicle; (`vx`, `vy`, `vz`) is the vehicle's velocity; `strength` is the setting.
 * Written into `out` and returned. Nothing is returned for a touch that is not one.
 */
export function shaftContact(kind: ShaftKind, u: number, depth: number, reach: number, nx: number, nz: number, vx: number, vy: number, vz: number, dt: number, strength: number, out: ShaftForce = { x: 0, y: 0, z: 0 }): ShaftForce {
  out.x = out.y = out.z = 0
  if (!(depth > 0 && reach > 0 && dt > 0 && strength > 0) || !Number.isFinite(depth + reach + nx + nz + vx + vy + vz + dt + strength + u)) return out
  const k = SHAFT_KINDS[kind], up = clamp01(u)
  // Firm at the root, soft at the top: the square keeps most of the height soft.
  const firm = (1 - up) * (1 - up)
  const share = Math.min(1, depth / reach)
  const length = Math.hypot(nx, nz)
  const ux = length > 1e-6 ? nx / length : 0, uz = length > 1e-6 ? nz / length : 0
  // The spring: out of the shaft, by how deep the vehicle is in it. Held to a gentle most.
  const spring = (k.springTop + (k.spring - k.springTop) * firm) * depth
  const push = Math.min(SHAFT_PUSH_MOST, spring) * Math.min(2, strength) * dt
  // The drag: on what the vehicle is doing, level and up or down alike. It takes a share of the
  // velocity and so can only slow, never turn it round.
  const drag = Math.min(SHAFT_DRAG_MOST, (k.dragTop + (k.drag - k.dragTop) * firm) * share * Math.min(2, strength) * dt)
  // The vehicle's level velocity after the push and the drag. The push turns it; it may also
  // ease a slow or resting vehicle out of the shaft, up to walking pace and no faster. It never
  // leaves a vehicle going faster than it was, past that pace: nothing is thrown.
  const speed = Math.hypot(vx, vz)
  let px = ux * push, pz = uz * push
  // A plant parts round a moving hull; it does not stand against it. So the part of the push
  // that would oppose the vehicle's own travel fades out as it moves, and is gone at walking
  // pace: what is left turns the vehicle aside. Only the drag slows it, and a drag cannot turn
  // a vehicle back the way it came.
  if (speed > 1e-6) {
    const against = (px * vx + pz * vz) / speed
    if (against < 0) { const keep = 1 - Math.min(1, speed / SHAFT_EASE_SPEED); px -= vx / speed * against * (1 - keep); pz -= vz / speed * against * (1 - keep) }
  }
  let nvx = vx + px - vx * drag, nvz = vz + pz - vz * drag
  const most = speed > SHAFT_EASE_SPEED ? speed : SHAFT_EASE_SPEED, now = Math.hypot(nvx, nvz)
  if (now > most) { nvx *= most / now; nvz *= most / now }
  out.x = nvx - vx
  out.y = -vy * drag
  out.z = nvz - vz
  if (!Number.isFinite(out.x + out.y + out.z)) out.x = out.y = out.z = 0
  return out
}

/**
 * The sea's shafts in a grid of cells, so a vehicle asks only about the plants beside it.
 * Built once for a world.
 */
export class SeaShafts {
  static readonly CELL = 16
  private readonly cells = new Map<number, SeaShaft[]>()
  private readonly across: number
  private readonly probe = { x: 0, y: 0, z: 0 }
  private readonly force: ShaftForce = { x: 0, y: 0, z: 0 }
  private readonly impulse = { x: 0, y: 0, z: 0 }
  private readonly closest = { x: 0, y: 0, z: 0 }
  private readonly contactPoint = { x: 0, y: 0, z: 0 }
  /** Seagrass by cell: how many tufts, and the sum of their tops' heights. */
  private readonly meadows = new Map<number, { tufts: number; tops: number }>()
  count = 0

  constructor(private readonly size: number) {
    this.across = Math.max(1, Math.round(size / SeaShafts.CELL))
  }

  private cellOf(x: number, z: number): number {
    const n = this.across, cell = this.size / n, half = this.size * 0.5
    const i = ((Math.floor((x + half) / cell) % n) + n) % n, j = ((Math.floor((z + half) / cell) % n) + n) % n
    return j * n + i
  }

  add(shaft: SeaShaft): void {
    if (!Number.isFinite(shaft.x + shaft.y + shaft.z + shaft.height + shaft.scale) || !(shaft.height > 0)) return
    const key = this.cellOf(shaft.x, shaft.z)
    const list = this.cells.get(key)
    if (list) list.push(shaft); else this.cells.set(key, [shaft])
    this.count++
  }

  /** A tuft of seagrass rooted at (x, y, z), `height` tall: a meadow is felt as a soft drag, never as a thing struck. */
  addMeadow(x: number, y: number, z: number, height: number): void {
    if (!Number.isFinite(x + y + z + height) || !(height > 0)) return
    const key = this.cellOf(x, z), cell = this.meadows.get(key)
    if (cell) { cell.tufts++; cell.tops += y + height } else this.meadows.set(key, { tufts: 1, tops: y + height })
  }

  /** The share of a vehicle's velocity the meadow under it takes in a step: more for a thicker meadow and a hull deeper in it. Never more than a little, so it can only slow. */
  meadowDrag(x: number, lowest: number, z: number, dt: number, strength: number, density: number): number {
    const cell = this.meadows.get(this.cellOf(x, z))
    if (!cell || !(dt > 0 && strength > 0 && density > 0) || !Number.isFinite(lowest + dt + strength + density)) return 0
    const top = cell.tops / cell.tufts
    const deep = clamp01((top - lowest) / 0.6)
    if (deep <= 0) return 0
    return Math.min(0.02, MEADOW_DRAG * Math.min(1, cell.tufts * Math.min(1, density) / MEADOW_FULL) * deep * Math.min(2, strength) * dt)
  }

  /** Every shaft within a cell of a place: the one it is in and the eight round it. */
  near(x: number, z: number, visit: (shaft: SeaShaft) => void): void {
    const n = this.across, cell = this.size / n, half = this.size * 0.5
    const ci = Math.floor((x + half) / cell), cj = Math.floor((z + half) / cell)
    const span = n < 3 ? 0 : 1
    for (let dj = -span; dj <= span; dj++) for (let di = -span; di <= span; di++) {
      const list = this.cells.get((((cj + dj) % n) + n) % n * n + (((ci + di) % n) + n) % n)
      if (list) for (let k = 0; k < list.length; k++) visit(list[k])
    }
  }

  /**
   * One physics step for a vehicle among the shafts: every shaft its chassis presses into
   * pushes and drags it (shaftContact), and a seagrass meadow it is down in drags it a little.
   * A shaft is tried at the height of the hull's middle and near its top and its keel (issue 465:
   * a tall hull's roof or a deep keel brushed nothing when only its middle was asked about), and
   * the deepest of those touches is the one that counts. It is for any vehicle: the player's, a
   * bot's, a Zorb. `density` is the seabed life setting: plants it does not draw do not touch.
   * Returns how many things touched it.
   */
  step(body: RAPIER.RigidBody, dt: number, strength: number, density: number, rooted = false, onTouch?: OnShaftTouch): number {
    if (!(strength > 0) || (!this.count && !this.meadows.size) || !body.isDynamic()) return 0
    const p = body.translation(), v = body.linvel(), size = this.size, mass = body.mass()
    if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + mass)) return 0
    const hull = hullOf(body), tall = hull.halfHeight, far = hull.halfLength + 8
    let touched = 0
    if (this.count) this.near(p.x, p.z, shaft => {
      if (density < shaft.from) return
      const fixedBase = rooted && shaft.kind === 'kelp'
      const base = fixedBase ? shaft.y + shaft.height * KELP_FOOT_TOP : shaft.y
      const top = shaft.y + shaft.height
      if (p.y + tall < base - (fixedBase ? 0 : 0.5) || p.y - tall > top + SHAFT_OVER_TOP + 0.5) return
      let dx = p.x - shaft.x, dz = p.z - shaft.z
      dx -= Math.round(dx / size) * size; dz -= Math.round(dz / size) * size
      if (dx * dx + dz * dz > far * far) return
      this.probe.x = p.x - dx; this.probe.z = p.z - dz
      // The points of the shaft level with the hull's middle, its upper part and its lower, held to the shaft's own length.
      let depth = 0, u = 0, reach = 0, last = NaN
      for (let k = 0; k < 3; k++) {
        const y = Math.min(top, Math.max(base, p.y + (k === 0 ? 0 : k === 1 ? tall * 0.8 : -tall * 0.8)))
        if (k > 0 && (Math.abs(y - last) < 0.3 || tall < 0.5)) continue
        if (k === 0) last = y
        const at = (y - shaft.y) / shaft.height, r = shaftReach(shaft, at)
        this.probe.y = y
        const gap = chassisGap(body, this.probe, fixedBase ? this.closest : undefined)
        if (gap < r && r - gap > depth) {
          depth = r - gap; u = at; reach = r
          if (fixedBase) {
            this.contactPoint.x = this.closest.x
            this.contactPoint.y = this.closest.y
            this.contactPoint.z = this.closest.z
          }
        }
      }
      if (!(depth > 0)) return
      const force = shaftContact(shaft.kind, u, depth, reach, dx, dz, v.x, v.y, v.z, dt, strength, this.force)
      if (force.x === 0 && force.y === 0 && force.z === 0) return
      this.impulse.x = force.x * mass; this.impulse.y = force.y * mass; this.impulse.z = force.z * mass
      if (fixedBase) {
        body.applyImpulseAtPoint(this.impulse, this.contactPoint, true)
        // The same load and height that met the hull now bend the visible shaft.
        onTouch?.(shaft.x, shaft.y + u * shaft.height, shaft.z, -force.x, -force.z, Math.min(1, depth / reach), p.y - tall)
      } else body.applyImpulse(this.impulse, true)
      touched++
    })
    const drag = this.meadowDrag(p.x, p.y - tall, p.z, dt, strength, density)
    if (drag > 0) {
      this.impulse.x = -v.x * drag * mass; this.impulse.y = -v.y * drag * mass; this.impulse.z = -v.z * drag * mass
      body.applyImpulse(this.impulse, true)
      touched++
    }
    return touched
  }
}

export { NONE as NO_SHAFT_FORCE }
