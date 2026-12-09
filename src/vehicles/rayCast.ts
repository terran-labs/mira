/**
 * The world's `castRayAndGetNormal`, without its garbage, for rays cast every physics step.
 *
 * Per call, Rapier's `World.castRayAndGetNormal` makes two wasm vectors for the ray (each
 * registered with, then removed from, a finalization registry), a closure for the filter even
 * when there is none, a call back into script for every collider the ray's bounds touch (the
 * closure answers "no opinion", which Rapier takes as keep), and a new hit with a new normal.
 * With nine bots casting three rays a wheel that is about 1 MB a second.
 *
 * `RayCaster` makes the same call one level down: the same broad phase, narrow phase, bodies,
 * colliders, filter flags, groups and excluded body, its own two vectors set in place, no filter
 * closure (so no call backs: every collider is kept, as before), and the hit written into a hit
 * of its own. The answer is the same to the bit. What is left per call is Rapier's raw result.
 *
 * A hit is the caster's until its next cast into the same slot: read it before casting again, or
 * cast into another slot (a track pod compares three hits).
 */
import { RAPIER } from '../core/physics'

type Raw = RAPIER.World['broadPhase']['raw']
type RawVector = ReturnType<typeof RAPIER.VectorOps.intoRaw>
type Hit = RAPIER.RayColliderIntersection

export class RayCaster {
  // Made at the first cast, not with the caster: a vehicle part may be built before Rapier's
  // wasm is loaded (in tests), and these are wasm objects.
  private origin: RawVector | null = null
  private dir: RawVector | null = null
  private readonly hits: Hit[]
  /** For worlds without a raw broad phase (test stand-ins): the plain call, with this ray. */
  private readonly ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 })

  constructor(slots = 1) {
    this.hits = Array.from({ length: slots }, () => new RAPIER.RayColliderIntersection(null as unknown as RAPIER.Collider, 0, { x: 0, y: 0, z: 0 }))
  }

  /**
   * As `world.castRayAndGetNormal({ origin, dir }, maxToi, solid, flags, groups, undefined, exclude)`,
   * the hit written into slot `slot`.
   */
  cast(
    world: RAPIER.World, origin: RAPIER.Vector, dir: RAPIER.Vector, maxToi: number, solid: boolean,
    flags: RAPIER.QueryFilterFlags, groups: number | undefined, exclude: RAPIER.RigidBody | undefined, slot = 0,
  ): Hit | null {
    const broad = (world as Partial<RAPIER.World>).broadPhase as { raw?: Raw } | undefined
    if (!broad?.raw) {
      this.ray.origin = origin; this.ray.dir = dir
      return world.castRayAndGetNormal(this.ray, maxToi, solid, flags, groups, undefined, exclude)
    }
    const o = this.origin ??= RAPIER.VectorOps.intoRaw(origin), d = this.dir ??= RAPIER.VectorOps.intoRaw(dir)
    o.x = origin.x; o.y = origin.y; o.z = origin.z
    d.x = dir.x; d.y = dir.y; d.z = dir.z
    const raw = broad.raw.castRayAndGetNormal(
      world.narrowPhase.raw, world.bodies.raw, world.colliders.raw, o, d, maxToi, solid, flags,
      groups, null, exclude ? exclude.handle : null, undefined as unknown as () => boolean,
    )
    return raw ? RAPIER.RayColliderIntersection.fromBuffer(world.colliders, raw, this.hits[slot]) : null
  }

  /** Release the two wasm vectors (the finalization registry would, later). */
  dispose(): void { this.origin?.free(); this.dir?.free(); this.origin = this.dir = null }
}
