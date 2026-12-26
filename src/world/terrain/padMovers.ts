/**
 * Vehicles as floating pads feel them (floatingPads.ts, issue 1011): each body's hull box, pose and
 * speed, and whether it rides on a cushion or a downwash. Generic measures only; nothing here reads
 * a vehicle's kind.
 */
import type RAPIER from '@dimforge/rapier3d-compat'
import type { PadMover } from './floatingPads'
import { hullOf } from './seaShaft'

type Air = 'cushion' | 'downwash' | null
const airs = new WeakMap<object, () => Air>()

/** A vehicle tells the pads how it presses the water with air (`Vehicle.liquidAir`). */
export function setPadAir(body: RAPIER.RigidBody, air: () => Air): void {
  airs.set(body, air)
}

const pool: PadMover[] = []

/**
 * The movers for `body` and `extra`, written into a reused list. A cushion presses the water half a
 * hull's width past its skirt; a downwash a hull's width.
 */
export function padMovers(body: RAPIER.RigidBody, extra: readonly RAPIER.RigidBody[] | undefined, out: PadMover[]): PadMover[] {
  out.length = 0
  const count = 1 + (extra ? extra.length : 0)
  for (let i = 0; i < count; i++) {
    const b = i === 0 ? body : extra![i - 1]
    if (!b.isValid()) continue
    const p = b.translation(), r = b.rotation(), v = b.linvel()
    if (!Number.isFinite(p.x + p.y + p.z + v.x + v.z)) continue
    const hull = hullOf(b)
    // The nose: the body's -z, turned by its rotation, on the level (as landParting.ts).
    const fx = -(2 * (r.x * r.z + r.w * r.y)), fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
    const f = Math.hypot(fx, fz)
    const air = airs.get(b)?.() ?? null
    const m = pool[out.length] ??= { x: 0, z: 0, bottom: 0, top: 0, vx: 0, vz: 0, fx: 0, fz: 1, halfLength: 0, halfWidth: 0, air: 0 }
    m.x = p.x; m.z = p.z; m.bottom = p.y - hull.halfHeight; m.top = p.y + hull.halfHeight
    m.vx = v.x; m.vz = v.z
    m.fx = f > 1e-4 ? fx / f : 0; m.fz = f > 1e-4 ? fz / f : 1
    m.halfLength = hull.halfLength; m.halfWidth = hull.halfWidth
    m.air = air === 'cushion' ? hull.halfWidth * 0.5 : air === 'downwash' ? hull.halfWidth : 0
    out.push(m)
  }
  return out
}
