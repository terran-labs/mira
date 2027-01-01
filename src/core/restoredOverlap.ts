/**
 * What happens when a reload puts a vehicle back inside something solid (#830).
 *
 * A saved pose lives for ten minutes, so it can come back in a build whose scenery has a new
 * shape: a buggy parked against a rock may start with its nose in the rock's new edge. Left to
 * the solver it is thrown out, and the game never moves a player for where they parked. So any
 * static collider the vehicle is already well inside when it is restored is not there for that
 * vehicle until it has driven clear. Then it is solid again.
 *
 * It works on any vehicle and any static collider, only after a restore, and never on the ground:
 * terrain is skipped, and nothing is let go of unless something else within reach still holds the
 * vehicle up. While nothing is held it costs one null check a step and a ray.
 */
import { RAPIER } from './physics'

/** Deeper than the solver leaves a car at rest, so a car parked on a deck keeps its deck. */
const DEEP = 0.08
/** How far the hull and the wheels must be from it before it is solid again. */
const CLEAR = 0.25
/** Scenery near a restored pose streams in over the first steps. New colliders are looked at until then. */
const WATCH_STEPS = 100
/** How far below the vehicle's centre other support must be, metres. */
const SUPPORT_REACH = 3

export interface RestoredVehicle {
  body: RAPIER.RigidBody
  getWaterWheels(): readonly { x: number; y: number; z: number; radius: number }[]
}

interface Held { collider: RAPIER.Collider; handle: number }
interface Probe { shape: RAPIER.Shape; x: number; y: number; z: number; q: RAPIER.Rotation }

/** Terrain pieces that are not height fields (a tile with a cave mouth cut in it). */
const ground = new WeakSet<RAPIER.Collider>()
export function markGround(collider: RAPIER.Collider): RAPIER.Collider { ground.add(collider); return collider }
const isGround = (c: RAPIER.Collider) => c.shapeType() === RAPIER.ShapeType.HeightField || ground.has(c)

const NO_TURN = { x: 0, y: 0, z: 0, w: 1 }
/** `v` turned by `q`, plus `p`. */
function place(q: RAPIER.Rotation, v: RAPIER.Vector, p: RAPIER.Vector): RAPIER.Vector {
  const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x)
  return {
    x: p.x + v.x + q.w * tx + q.y * tz - q.z * ty,
    y: p.y + v.y + q.w * ty + q.z * tx - q.x * tz,
    z: p.z + v.z + q.w * tz + q.x * ty - q.y * tx,
  }
}
const turn = (a: RAPIER.Rotation, b: RAPIER.Rotation): RAPIER.Rotation => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
  y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
})

class RestoredOverlap {
  readonly held = new Map<number, Held>()
  /** For Rapier's queries: true keeps a collider in the answer. */
  readonly keeps = (handle: number): boolean => !this.held.has(handle)
  private seen = new WeakSet<RAPIER.Collider>()
  private watch = WATCH_STEPS
  private events: RAPIER.EventQueue | null = null
  private readonly hooked = new Map<number, RAPIER.ActiveHooks>()
  private readonly hooks: RAPIER.PhysicsHooks = {
    // Called inside the step: only look things up here, never call back into the world.
    filterContactPair: (a, b, bodyA, bodyB) =>
      (bodyA === this.vehicle.body.handle && this.held.has(b)) || (bodyB === this.vehicle.body.handle && this.held.has(a))
        ? null : RAPIER.SolverFlags.COMPUTE_IMPULSE,
    filterIntersectionPair: () => true,
  }

  constructor(readonly world: RAPIER.World, readonly vehicle: RestoredVehicle) { this.look() }

  get done(): boolean { return this.watch <= 0 && !this.held.size }

  /** Before a step: find what has just streamed in, let go of what the vehicle has cleared. */
  update(): void {
    if (this.watch > 0) { this.watch--; this.look() }
    if (this.held.size) this.release()
  }

  /** What `physicsPipeline.step` needs while something is held. Rapier reads hooks only with an event queue. */
  filter(): { events: RAPIER.EventQueue; hooks: RAPIER.PhysicsHooks } | null {
    if (!this.held.size) return null
    const body = this.vehicle.body
    // Every step, because a vehicle can gain a collider while it is inside (a Zorb opening).
    for (let i = 0; i < body.numColliders(); i++) {
      const c = body.collider(i)
      if (this.hooked.has(c.handle)) continue
      this.hooked.set(c.handle, c.activeHooks())
      c.setActiveHooks(c.activeHooks() | RAPIER.ActiveHooks.FILTER_CONTACT_PAIRS)
    }
    return { events: this.events ??= new RAPIER.EventQueue(true), hooks: this.hooks }
  }

  dispose(): void {
    this.held.clear()
    this.unhook()
    this.events?.free(); this.events = null
  }

  private unhook(): void {
    // A world that has been freed took its colliders with it.
    if (this.world.colliders) for (const [handle, was] of this.hooked) this.world.getCollider(handle)?.setActiveHooks(was)
    this.hooked.clear()
  }

  /** The hull's own colliders and a ball just inside each tyre, where the body is now. */
  private probes(): Probe[] {
    const body = this.vehicle.body, p = body.translation(), q = body.rotation(), out: Probe[] = []
    for (let i = 0; i < body.numColliders(); i++) {
      const c = body.collider(i)
      if (c.isSensor() || !c.isEnabled()) continue
      // From the body, not the collider: a pose just set reaches the colliders at the next step.
      out.push({ shape: c.shape, ...place(q, c.translationWrtParent() ?? NO_TURN, p), q: turn(q, c.rotationWrtParent() ?? NO_TURN) })
    }
    for (const w of this.vehicle.getWaterWheels()) if (w.radius > 0) out.push({ shape: new RAPIER.Ball(w.radius * 0.8), ...place(q, w, p), q: NO_TURN })
    return out
  }

  private look(): void {
    let probes: Probe[] | null = null
    this.world.colliders.forEach(c => {
      if (this.seen.has(c)) return
      const parent = c.parent()
      if (parent && !parent.isFixed()) { this.seen.add(c); return }
      if (c.isSensor() || !c.isEnabled() || isGround(c)) { this.seen.add(c); return }
      probes ??= this.probes()
      const deep = probes.some(s => { const hit = c.contactShape(s.shape, s, s.q, 0); return hit !== null && hit.distance < -DEEP })
        || this.encloses(c)
      // A rock found before the ground under it has streamed in is looked at again next step.
      if (deep && !this.supported(c)) return
      this.seen.add(c)
      if (deep) this.held.set(c.handle, { collider: c, handle: c.handle })
    })
  }

  private release(): void {
    const probes = this.probes()
    for (const [handle, h] of this.held) {
      if (!h.collider.isValid()) {
        // It streamed out and may be made again around the vehicle: look for it afresh.
        this.held.delete(handle)
        this.watch = WATCH_STEPS
      } else if (!probes.some(s => h.collider.contactShape(s.shape, s, s.q, CLEAR)) && !this.encloses(h.collider)) this.held.delete(handle)
    }
    if (!this.held.size) this.unhook()
  }

  /** A mesh is only a skin to a shape test, so a small vehicle wholly inside one needs its own: count the way out. */
  private encloses(c: RAPIER.Collider): boolean {
    if (c.shapeType() !== RAPIER.ShapeType.TriMesh) return false
    const p = this.vehicle.body.translation(), dir = { x: 0.031, y: 0.999, z: 0.027 }
    let at = 0, crossings = 0
    for (; crossings < 32; crossings++) {
      const t = c.castRay(new RAPIER.Ray({ x: p.x + dir.x * at, y: p.y + dir.y * at, z: p.z + dir.z * at }, dir), 60, false)
      if (t < 0) break
      at += t + 1e-3
    }
    return crossings % 2 === 1
  }

  /** Whether anything else solid lies close under the vehicle, so letting go of `c` cannot drop it through the world. */
  private supported(c: RAPIER.Collider): boolean {
    const ray = new RAPIER.Ray(this.vehicle.body.translation(), { x: 0, y: -1, z: 0 })
    let found = false
    this.world.colliders.forEach(o => {
      if (found || o === c || this.held.has(o.handle) || o.isSensor() || !o.isEnabled()) return
      const parent = o.parent()
      if ((!parent || parent.isFixed()) && o.castRay(ray, SUPPORT_REACH, true) >= 0) found = true
    })
    return found
  }
}

let current: RestoredOverlap | null = null

/** Call once, straight after a saved pose has been put back. */
export function holdRestoredOverlap(world: RAPIER.World, vehicle: RestoredVehicle): void {
  current?.dispose()
  current = new RestoredOverlap(world, vehicle)
}

/** Leaving the world or the session: whatever was let go of is solid again. */
export function endRestoredOverlap(): void { current?.dispose(); current = null }

/** Before each physics step. Null unless this world has a restored vehicle still inside something. */
export function restoredOverlapStep(world: RAPIER.World): ReturnType<RestoredOverlap['filter']> {
  if (!current || current.world !== world) return null
  if (!current.vehicle.body.isValid()) { current = null; return null }
  current.update()
  if (current.done) { current.dispose(); current = null; return null }
  return current.filter()
}

/** The query filter for a ray or shape cast by `body`, or undefined when it holds nothing. */
export function restoredOverlapFilter(body: RAPIER.RigidBody | undefined): ((handle: number) => boolean) | undefined {
  return current?.held.size && current.vehicle.body === body ? current.keeps : undefined
}

/** How many colliders the restored vehicle is still passing through. For tests and the session log. */
export const restoredOverlapCount = (): number => current?.held.size ?? 0
