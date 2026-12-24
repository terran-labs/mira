/**
 * A vehicle body's per-step velocity, force and torque writes, without per-call garbage.
 *
 * RigidBody.setLinvel, setAngvel, addForce and addTorque each make a wasm vector, register it
 * with a finalization registry, make the call and free the vector again. A vehicle makes two to
 * four of them every step; in the nine-bot bench they were the largest share of Rapier's script
 * glue. BodyWriter makes the same calls on the world's rigid body set (public, as
 * `world.bodies.raw`) with one vector of its own, set in place, so the same f32 values reach
 * Rapier. A stand-in world without that set gets the body's own methods.
 *
 * The body's own setters are wrapped by its snapshot (bodyState.ts) to mark the copies stale.
 * These writes go past the wrappers, so the velocity writes mark them stale themselves (forces
 * and torques act only at the next step, and never did).
 */
import { RAPIER } from '../core/physics'

type V3 = { x: number; y: number; z: number }

export class BodyWriter {
  private raw: ReturnType<typeof RAPIER.VectorOps.intoRaw> | null = null

  constructor(readonly body: RAPIER.RigidBody, private readonly world: RAPIER.World, private readonly state?: { invalidate(): void }) {}

  setLinvel(v: V3, wake = true): void { this.write(0, v, wake); this.state?.invalidate() }
  setAngvel(v: V3, wake = true): void { this.write(1, v, wake); this.state?.invalidate() }
  addForce(v: V3, wake = true): void { this.write(2, v, wake) }
  addTorque(v: V3, wake = true): void { this.write(3, v, wake) }
  applyImpulse(v: V3, wake = true): void { this.write(4, v, wake); this.state?.invalidate() }

  private write(kind: 0 | 1 | 2 | 3 | 4, v: V3, wake: boolean): void {
    if (!Number.isFinite(v.x + v.y + v.z)) return
    const set = (this.world as Partial<RAPIER.World>).bodies?.raw
    const b = this.body
    if (!set) {
      if (kind === 0) b.setLinvel(v, wake)
      else if (kind === 1) b.setAngvel(v, wake)
      else if (kind === 2) b.addForce(v, wake)
      else if (kind === 3) b.addTorque(v, wake)
      else b.applyImpulse(v, wake)
      return
    }
    // Made at the first write, not with the writer: the body may be built before Rapier loads.
    const r = this.raw ??= RAPIER.VectorOps.intoRaw(v)
    r.x = v.x; r.y = v.y; r.z = v.z
    if (kind === 0) set.rbSetLinvel(b.handle, r, wake)
    else if (kind === 1) set.rbSetAngvel(b.handle, r, wake)
    else if (kind === 2) set.rbAddForce(b.handle, r, wake)
    else if (kind === 3) set.rbAddTorque(b.handle, r, wake)
    else set.rbApplyImpulse(b.handle, r, wake)
  }
}
