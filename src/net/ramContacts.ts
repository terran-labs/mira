/**
 * Which vehicles touch this physics step, for the ram reports and rub sounds (index.ts
 * detectRams), without asking the physics engine about pairs that cannot touch.
 *
 * Each step every vehicle gets a bounding sphere round its body's origin, from its colliders as
 * they are now: each collider's offset from the body plus the farthest its shape reaches (a
 * ball's radius, a box's half diagonal, a hull's farthest vertex). That holds whatever the
 * colliders are: a jet scaled to any length, a Zorb's ball as it swells, a jet's gear box as it
 * folds, a tank's rebuilt chassis. Only two vehicles whose spheres come within the contact
 * distance, plus how far both could have moved since the contacts were found, have their
 * colliders' contacts read, and of those only the collider pairs whose own spheres do.
 *
 * The shortcut this replaces skipped vehicles more than 15 m apart, on the assumption that none
 * reaches past 5 m; a Zorb's ball reaches 0.5 * (15 * zorb.size + 3) m, up to 9 m, so two big
 * Zorbs could ram unreported.
 *
 * Per step: begin with the vehicles to consider, then ask touching(a, b) for any two of them.
 * Nothing is allocated per step once the tables have grown.
 */
import type RAPIER from '@dimforge/rapier3d-compat'

/** Seconds of travel at both vehicles' speeds allowed between finding contacts and asking: several steps. */
const MOTION_SLACK = 0.1
/** Metres added to every reach for rounding. */
const ROUND = 0.01

/** What this reads of a body this step: its origin and its speed. */
export interface RamMotion { x: number; y: number; z: number; speed: number }

type Collider = RAPIER.Collider
type Body = RAPIER.RigidBody
/** The parts of Rapier's World this reads. */
export interface RamWorld {
  bodies: unknown
  getCollider(handle: number): Collider | null | undefined
  narrowPhase: {
    contactPair(collider1: number, collider2: number, bodies: never, f: (manifold: RAPIER.TempContactManifold, flipped: boolean) => void): void
  }
}

// RAPIER.ShapeType, written out so this module needs no runtime import of the engine.
const BALL = 0, CUBOID = 1, CAPSULE = 2, TRIMESH = 6, CONVEX = 9, CYLINDER = 10, CONE = 11
const ROUND_CUBOID = 12, ROUND_CYLINDER = 14, ROUND_CONE = 15, ROUND_CONVEX = 16

const scratch = { x: 0, y: 0, z: 0 }
/** A hull's or mesh's farthest vertex from its own origin, by shape: a new shape is a new object (Collider.setShape). */
const vertexReach = new WeakMap<object, number>()

/** How far from its body's origin `c` can reach now; Infinity for a shape this does not bound. */
export function colliderReach(c: Collider): number {
  const t = c.translationWrtParent(scratch)
  const offset = t ? Math.sqrt(t.x * t.x + t.y * t.y + t.z * t.z) : 0
  const shape = c.shape as unknown as { type: number; vertices?: Float32Array }
  let r: number
  switch (shape.type) {
    case BALL: r = c.radius(); break
    case CUBOID: case ROUND_CUBOID: {
      const h = c.halfExtents(scratch)
      r = h ? Math.sqrt(h.x * h.x + h.y * h.y + h.z * h.z) : Infinity
      if (shape.type === ROUND_CUBOID) r += c.roundRadius()
      break
    }
    case CAPSULE: r = c.halfHeight() + c.radius(); break
    case CYLINDER: case CONE: case ROUND_CYLINDER: case ROUND_CONE: {
      const hh = c.halfHeight(), rad = c.radius()
      r = Math.sqrt(hh * hh + rad * rad)
      if (shape.type === ROUND_CYLINDER || shape.type === ROUND_CONE) r += c.roundRadius()
      break
    }
    case CONVEX: case ROUND_CONVEX: case TRIMESH: {
      let far = vertexReach.get(shape)
      if (far === undefined) {
        const v = shape.vertices ?? c.vertices()
        if (!v) {
          far = Infinity
        } else {
          far = 0
          for (let i = 0; i + 2 < v.length; i += 3) far = Math.max(far, Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]))
        }
        vertexReach.set(shape, far)
      }
      r = shape.type === ROUND_CONVEX ? far + c.roundRadius() : far
      break
    }
    default: r = Infinity
  }
  const reach = offset + r + ROUND
  // NaN (an unreadable shape) is treated as unbounded: such a pair is always asked.
  return reach === reach ? reach : Infinity
}

export class RamContacts<V extends { body: Body }> {
  private readonly vehicles: V[] = []
  /** Per vehicle this step, five numbers: origin x, y, z, speed, and reach (the farthest any of its colliders does). */
  private readonly at: number[] = []
  /** Each vehicle's colliders this step, flat, with their reaches: vehicle s's run is start[s] to start[s + 1]. */
  private readonly colliders: Collider[] = []
  private readonly reach: number[] = []
  private readonly start: number[] = []
  /** Each body's colliders from the last step it was seen: still right while it has as many and each is still the live one under its handle. */
  private readonly known = new WeakMap<Body, Collider[]>()
  /** How many vehicles this step: the tables are written in place, never emptied, so a step allocates nothing. */
  private nv = 0
  private world: RamWorld | null = null
  private readonly motion: RamMotion = { x: 0, y: 0, z: 0, speed: 0 }
  private hit = false
  private readonly check = (m: RAPIER.TempContactManifold): void => {
    if (this.hit) return
    for (let k = 0; k < m.numContacts(); k++) if (m.contactDist(k) < this.within) { this.hit = true; return }
  }

  /**
   * `within`: the contact distance in metres under which two colliders count as touching.
   * `read`: a vehicle's body origin and speed this step, into `out`.
   */
  constructor(private readonly within: number, private readonly read: (v: V, out: RamMotion) => void) {}

  /** This step's vehicles: every pair among them can then be asked about. */
  begin(world: RamWorld, vehicles: readonly V[]): void {
    this.world = world
    const list = this.vehicles, at = this.at, cols = this.colliders, reach = this.reach, start = this.start, m = this.motion
    let nc = 0
    for (let s = 0; s < vehicles.length; s++) {
      const v = vehicles[s], body = v.body
      list[s] = v
      this.read(v, m)
      start[s] = nc
      const n = body.numColliders()
      let mine = this.known.get(body)
      let valid = mine !== undefined && mine.length === n
      for (let i = 0; valid && i < n; i++) valid = world.getCollider(mine![i].handle) === mine![i]
      if (!valid) {
        if (!mine) this.known.set(body, (mine = []))
        mine.length = 0
        for (let i = 0; i < n; i++) mine.push(body.collider(i))
      }
      let far = 0
      for (let i = 0; i < n; i++, nc++) {
        const c = mine![i], r = colliderReach(c)
        cols[nc] = c; reach[nc] = r
        if (r > far) far = r
      }
      const o = s * 5
      at[o] = m.x; at[o + 1] = m.y; at[o + 2] = m.z; at[o + 3] = m.speed < 0 ? 0 : m.speed; at[o + 4] = far
    }
    start[vehicles.length] = nc
    // Drop what a larger step left past the ends, so no removed vehicle or collider is held.
    if (list.length > vehicles.length) list.length = vehicles.length
    if (cols.length > nc) cols.length = nc
    this.nv = vehicles.length
  }

  /** Whether `a` and `b`, both given to begin this step, have a contact closer than `within`. */
  touching(a: V, b: V): boolean {
    const world = this.world
    if (!world || a === b) return false
    const list = this.vehicles, nv = this.nv
    let sa = -1, sb = -1
    for (let s = 0; s < nv; s++) { const v = list[s]; if (v === a) sa = s; else if (v === b) sb = s }
    if (sa < 0 || sb < 0) return false
    const at = this.at, ia = sa * 5, ib = sb * 5
    const dx = at[ia] - at[ib], dy = at[ia + 1] - at[ib + 1], dz = at[ia + 2] - at[ib + 2]
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const slack = this.within + (at[ia + 3] + at[ib + 3]) * MOTION_SLACK
    // Written as "farther than": a NaN position or speed fails it and the pair is asked.
    if (d > at[ia + 4] + at[ib + 4] + slack) return false
    const cols = this.colliders, reach = this.reach, start = this.start
    this.hit = false
    for (let i = start[sa]; i < start[sa + 1] && !this.hit; i++) {
      for (let j = start[sb]; j < start[sb + 1] && !this.hit; j++) {
        if (d > reach[i] + reach[j] + slack) continue
        world.narrowPhase.contactPair(cols[i].handle, cols[j].handle, world.bodies as never, this.check)
      }
    }
    return this.hit
  }
}
