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
import { RAPIER, WHEEL_GROUND_GROUPS } from '../core/physics'
import { restoredOverlapFilter } from '../core/restoredOverlap'
import { wheelSupportFor } from './chassis/VehicleContact'

type Raw = RAPIER.World['broadPhase']['raw']
type RawVector = ReturnType<typeof RAPIER.VectorOps.intoRaw>
type RawShape = ReturnType<RAPIER.Shape['intoRaw']>
type Hit = RAPIER.RayColliderIntersection
type ShapeHit = RAPIER.ColliderShapeCastHit

/** Result of `ShapeCaster.castCylinder`: distinguishes unsupported mock worlds from an airborne miss. */
export interface ShapeCastOutcome {
  readonly supported: boolean
  readonly hit: ShapeHit | null
}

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
    if (
      !Number.isFinite(origin.x + origin.y + origin.z + dir.x + dir.y + dir.z + maxToi) ||
      maxToi < 0 ||
      slot < 0 || slot >= this.hits.length
    ) {
      return null
    }
    const wheel = groups === WHEEL_GROUND_GROUPS && flags === RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    const wheelSupport = wheelSupportFor(exclude)
    const broad = (world as Partial<RAPIER.World>).broadPhase as { raw?: Raw } | undefined
    if (!broad?.raw) {
      this.ray.origin = origin; this.ray.dir = dir
      return world.castRayAndGetNormal(this.ray, maxToi, solid, wheel ? undefined : flags, groups, undefined, exclude, wheel ? wheelSupport : undefined)
    }
    // Undefined (so no call backs) unless this body was restored inside something (#830).
    const keeps = restoredOverlapFilter(exclude)
    const o = this.origin ??= RAPIER.VectorOps.intoRaw(origin), d = this.dir ??= RAPIER.VectorOps.intoRaw(dir)
    o.x = origin.x; o.y = origin.y; o.z = origin.z
    d.x = dir.x; d.y = dir.y; d.z = dir.z
    const raw = broad.raw.castRayAndGetNormal(
      world.narrowPhase.raw, world.bodies.raw, world.colliders.raw, o, d, maxToi, solid, wheel ? 0 : flags,
      groups, null, exclude ? exclude.handle : null, keeps as () => boolean,
    )
    if (!raw) return null
    const hit = RAPIER.RayColliderIntersection.fromBuffer(world.colliders, raw, this.hits[slot])
    // Keep the raw cast free of JS callbacks. Only pay for filtering if an unrelated
    // sensor obscures the nearest surface, which may itself be a vehicle canopy.
    if (!wheel || wheelSupport(hit.collider)) return hit
    this.ray.origin = origin; this.ray.dir = dir
    return world.castRayAndGetNormal(this.ray, maxToi, solid, undefined, groups, undefined, exclude,
      keeps ? c => keeps(c.handle) && wheelSupport(c) : wheelSupport)
  }

  /** Release the two wasm vectors (the finalization registry would, later). */
  dispose(): void { this.origin?.free(); this.dir?.free(); this.origin = this.dir = null }
}

/**
 * Zero-garbage swept-cylinder shape caster matching `RayCaster` (#691).
 *
 * Rapier's `World.castShape` allocates and frees 4 wasm objects (pos, rot, vel, shape) plus a
 * JS filter closure and a fresh `ColliderShapeCastHit` on every call. `ShapeCaster` caches the
 * raw vectors, quaternion, `RoundCylinder` raw shape (rebuilt only when wheel dimensions change),
 * 13-float unpack buffer, and reusable `ColliderShapeCastHit` across fixed steps.
 */
export class ShapeCaster {
  private pos: RawVector | null = null
  private vel: RawVector | null = null
  private rawShape: RawShape | null = null
  private shapeObj: RAPIER.RoundCylinder | null = null
  private cachedHalfHeight = Number.NaN
  private cachedRadius = Number.NaN
  private cachedBevel = Number.NaN
  private readonly buf = new Float32Array(13)
  private readonly hit = new RAPIER.ColliderShapeCastHit(
    null as unknown as RAPIER.Collider,
    0,
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
  )
  private readonly outcome: { supported: boolean; hit: ShapeHit | null } = { supported: false, hit: null }

  private ensureCylinder(coreHalfHeight: number, coreRadius: number, bevel: number): RAPIER.RoundCylinder {
    if (
      this.shapeObj &&
      Math.abs(coreHalfHeight - this.cachedHalfHeight) <= 1e-4 &&
      Math.abs(coreRadius - this.cachedRadius) <= 1e-4 &&
      Math.abs(bevel - this.cachedBevel) <= 1e-4
    ) {
      return this.shapeObj
    }
    this.rawShape?.free()
    this.rawShape = null
    this.shapeObj = new RAPIER.RoundCylinder(coreHalfHeight, coreRadius, bevel)
    this.cachedHalfHeight = coreHalfHeight
    this.cachedRadius = coreRadius
    this.cachedBevel = bevel
    return this.shapeObj
  }

  /**
   * Sweep a rounded cylinder along unit vector `vel` over `maxToi` metres.
   * Returns `{ supported: true, hit }` on real Rapier worlds (so `hit === null` proves airborne)
   * and `{ supported: false, hit: null }` on ray-only mock worlds so callers fall back to rays.
   */
  castCylinder(
    world: RAPIER.World,
    pos: RAPIER.Vector,
    rot: RAPIER.Rotation,
    vel: RAPIER.Vector,
    coreHalfHeight: number,
    coreRadius: number,
    bevel: number,
    maxToi: number,
    flags: RAPIER.QueryFilterFlags,
    groups: number | undefined,
    exclude: RAPIER.RigidBody | undefined,
  ): ShapeCastOutcome {
    const wheel = groups === WHEEL_GROUND_GROUPS && flags === RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    const wheelSupport = wheelSupportFor(exclude)
    const broad = (world as Partial<RAPIER.World>).broadPhase as { raw?: Raw } | undefined
    const valid =
      Number.isFinite(pos.x + pos.y + pos.z + rot.x + rot.y + rot.z + rot.w + vel.x + vel.y + vel.z + maxToi) &&
      Number.isFinite(coreHalfHeight + coreRadius + bevel) &&
      coreHalfHeight > 0 && coreRadius > 0 && bevel >= 0 && maxToi >= 0
    if (!valid) {
      this.outcome.supported = Boolean(broad?.raw || typeof (world as Partial<RAPIER.World>).castShape === 'function')
      this.outcome.hit = null
      return this.outcome
    }
    if (!broad?.raw) {
      if (typeof (world as Partial<RAPIER.World>).castShape !== 'function') {
        this.outcome.supported = false
        this.outcome.hit = null
        return this.outcome
      }
      const shape = this.ensureCylinder(coreHalfHeight, coreRadius, bevel)
      this.outcome.supported = true
      this.outcome.hit = world.castShape(pos, rot, vel, shape, 0, maxToi, true, wheel ? undefined : flags, groups, undefined, exclude, wheel ? wheelSupport : undefined)
      return this.outcome
    }
    const shape = this.ensureCylinder(coreHalfHeight, coreRadius, bevel)
    const rawShape = this.rawShape ??= shape.intoRaw()
    const p = this.pos ??= RAPIER.VectorOps.intoRaw(pos)
    const v = this.vel ??= RAPIER.VectorOps.intoRaw(vel)
    p.x = pos.x; p.y = pos.y; p.z = pos.z
    v.x = vel.x; v.y = vel.y; v.z = vel.z
    // Rapier's RawRotation has read-only x/y/z/w, so construct per cast and free immediately.
    const r = RAPIER.RotationOps.intoRaw(rot)
    let raw: ReturnType<Raw['castShape']>
    try {
      raw = broad.raw.castShape(
        world.narrowPhase.raw,
        world.bodies.raw,
        world.colliders.raw,
        p,
        r,
        v,
        rawShape,
        0,
        maxToi,
        true,
        wheel ? 0 : flags,
        groups,
        null,
        exclude ? exclude.handle : null,
        restoredOverlapFilter(exclude) as () => boolean,
      )
    } finally {
      r.free()
    }
    this.outcome.supported = true
    if (!raw) {
      this.outcome.hit = null
      return this.outcome
    }
    const handle = raw.colliderHandle()
    const collider = world.colliders.get(handle)
    if (!collider) {
      raw.free()
      this.outcome.hit = null
      return this.outcome
    }
    if (wheel && !wheelSupport(collider)) {
      raw.free()
      const keeps = restoredOverlapFilter(exclude)
      this.outcome.hit = world.castShape(pos, rot, vel, shape, 0, maxToi, true, undefined, groups, undefined, exclude,
        keeps ? c => keeps(c.handle) && wheelSupport(c) : wheelSupport)
      return this.outcome
    }
    raw.getComponents(this.buf)
    this.outcome.hit = RAPIER.ColliderShapeCastHit.fromBuffer(collider, this.buf, this.hit)
    raw.free()
    return this.outcome
  }

  /** Release cached wasm vectors and shape. */
  dispose(): void {
    this.pos?.free(); this.pos = null
    this.vel?.free(); this.vel = null
    this.rawShape?.free(); this.rawShape = null
    this.shapeObj = null
    this.cachedHalfHeight = this.cachedRadius = this.cachedBevel = Number.NaN
  }
}
