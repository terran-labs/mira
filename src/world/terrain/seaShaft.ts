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

export type ShaftKind = 'kelp' | 'seaweed' | 'lantern'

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
   * pushes and drags it (shaftContact). `density` is the seabed life setting: plants it does not
   * draw do not touch. Returns how many shafts touched it.
   */
  step(body: RAPIER.RigidBody, dt: number, strength: number, density: number): number {
    if (!(strength > 0) || !this.count || !body.isDynamic()) return 0
    const p = body.translation(), v = body.linvel(), size = this.size, mass = body.mass()
    if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + mass)) return 0
    let touched = 0
    this.near(p.x, p.z, shaft => {
      if (density < shaft.from) return
      const top = shaft.y + shaft.height
      if (p.y < shaft.y - 1.5 || p.y > top + SHAFT_OVER_TOP + 1.5) return
      let dx = p.x - shaft.x, dz = p.z - shaft.z
      dx -= Math.round(dx / size) * size; dz -= Math.round(dz / size) * size
      if (dx * dx + dz * dz > 100) return
      // The point of the shaft level with the vehicle, held to the shaft's own length.
      const y = Math.min(top, Math.max(shaft.y, p.y))
      const u = (y - shaft.y) / shaft.height
      const reach = shaftReach(shaft, u)
      this.probe.x = p.x - dx; this.probe.y = y; this.probe.z = p.z - dz
      const gap = chassisGap(body, this.probe)
      if (!(gap < reach)) return
      const force = shaftContact(shaft.kind, u, reach - gap, reach, dx, dz, v.x, v.y, v.z, dt, strength, this.force)
      if (force.x === 0 && force.y === 0 && force.z === 0) return
      this.impulse.x = force.x * mass; this.impulse.y = force.y * mass; this.impulse.z = force.z * mass
      body.applyImpulse(this.impulse, true)
      touched++
    })
    return touched
  }
}

export { NONE as NO_SHAFT_FORCE }
