/**
 * A saved spot that a tree now stands on (#1044). Better worlds reach saves (the owner,
 * 24 December 2026), so a redwood, a fallen log or a stump can be planted where a player parked.
 * Left alone, the physics engine throws the vehicle out: measured from the middle of the widest
 * trunk on Alpine 894493, a buggy left at 28 m/s, rose 29 m and came down 79 m away.
 *
 * `clearOfTrees` finds the same spot moved the shortest way out of the tree, on the ground just
 * beside it. It reads the trees the world already has, at the sizes their colliders have
 * (`treeSolidsOf` in trees.ts, which the colliders themselves are made from), and measures the
 * vehicle's own colliders against them, so a vehicle merely leaning on a trunk is left exactly as
 * it was saved.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import { RAPIER } from '../../core/physics'
import type { Terrain } from '../Terrain'
import { hullOf } from './seaShaft'
import type { TreeSolid } from './trees'

/**
 * How deep, metres, a hull may sit in a tree's solid and still be a vehicle that drove up to it:
 * the engine's own contact give, and a hard hit caught between two steps. Deeper than this and the
 * tree was not there when the vehicle was.
 */
const TOUCHING = 0.2
/** The gap left between the vehicle and the tree it was moved out of, metres. */
const GAP = 0.15
/** A thicket can hand a vehicle from one trunk into the next: how many trunks it is moved out of before the spot stands. */
const ROUNDS = 6

type Point = { x: number; y: number; z: number }
type Turn = { x: number; y: number; z: number; w: number }
interface Part { shape: RAPIER.Shape; at: Vector3; turn: Quaternion }

const UP = new Vector3(0, 1, 0)
const UPRIGHT: Turn = { x: 0, y: 0, z: 0, w: 1 }
const partAt = new Vector3(), partTurn = new Quaternion(), bodyTurn = new Quaternion(), axis = new Vector3(), solidTurn = new Quaternion()

/** The vehicle's solid colliders, each with its place and turn in the body's frame. */
function partsOf(body: RAPIER.RigidBody): Part[] {
  const parts: Part[] = []
  for (let i = 0; i < body.numColliders(); i++) {
    const collider = body.collider(i)
    if (collider.isSensor()) continue
    const at = collider.translationWrtParent(), turn = collider.rotationWrtParent()
    parts.push({
      shape: collider.shape,
      at: at ? new Vector3(at.x, at.y, at.z) : new Vector3(),
      turn: turn ? new Quaternion(turn.x, turn.y, turn.z, turn.w) : new Quaternion(),
    })
  }
  return parts
}

/** The nearest point of a solid's outline seen from above (a point, or a lying capsule's line) to (x, z), written into `out`. */
function nearestInPlan(solid: Readonly<TreeSolid>, x: number, z: number, out: { x: number; z: number }): void {
  const ex = solid.shape === 'capsule' ? solid.ax * solid.half : 0, ez = solid.shape === 'capsule' ? solid.az * solid.half : 0
  const span = ex * ex + ez * ez
  const t = span > 1e-9 ? Math.min(1, Math.max(-1, ((x - solid.x) * ex + (z - solid.z) * ez) / span)) : 0
  out.x = solid.x + ex * t
  out.z = solid.z + ez * t
}

/** How deep, metres, a vehicle posed at `at` and `turn` sits in one tree's solid; 0 when clear of it. */
function depthIn(parts: readonly Part[], at: Point, turn: Turn, solid: Readonly<TreeSolid>, near: { x: number; z: number }): number {
  let depth = 0
  // The vehicle's own middle inside the solid: plain arithmetic, whatever the engine makes of the shapes.
  const tall = solid.shape === 'capsule' ? solid.half * Math.abs(solid.ay) + solid.radius : solid.shape === 'cylinder' ? solid.half : solid.radius
  if (Math.abs(at.y - solid.y) < tall) {
    nearestInPlan(solid, at.x, at.z, near)
    depth = Math.max(0, solid.radius - Math.hypot(at.x - near.x, at.z - near.z))
  }
  // Each of its colliders against the solid, as the engine would meet them.
  const shape = solid.shape === 'capsule' ? new RAPIER.Capsule(Math.max(0, solid.half), solid.radius)
    : solid.shape === 'cylinder' ? new RAPIER.Cylinder(solid.half, solid.radius) : new RAPIER.Ball(solid.radius)
  const solidRot = solid.shape === 'capsule' ? solidTurn.setFromUnitVectors(UP, axis.set(solid.ax, solid.ay, solid.az)) : UPRIGHT
  bodyTurn.set(turn.x, turn.y, turn.z, turn.w)
  for (const part of parts) {
    partAt.copy(part.at).applyQuaternion(bodyTurn)
    partAt.x += at.x; partAt.y += at.y; partAt.z += at.z
    partTurn.copy(bodyTurn).multiply(part.turn)
    try {
      const contact = part.shape.contactShape(partAt, partTurn, shape, solid, solidRot, 0)
      if (contact && -contact.distance > depth) depth = -contact.distance
    } catch { /* A pair of shapes the engine cannot measure: the depth of the vehicle's middle stands. */ }
  }
  return depth
}

/**
 * Where a vehicle whose spot lies inside a solid tree, log or stump stands instead: the shortest
 * way out of it, on the ground beside it, upright and facing `heading`. Null when the spot is
 * clear of every tree, which is nearly always: the caller then restores the saved pose untouched.
 *
 * `at` and `turn` are the pose to be restored. `seat(x, z)` is where the vehicle's origin rests at
 * a place on the map (resume.ts passes `reseatPosition`, as after a rebuild in play). The distance
 * out is the tree's own radius and the vehicle's own half length and width along that way, so a
 * jet is set farther off than a buggy.
 */
export function clearOfTrees(
  body: RAPIER.RigidBody, terrain: Pick<Terrain, 'forEachTreeSolidNear'>,
  at: Point, turn: Turn, heading: number, seat: (x: number, z: number) => Point,
): Point | null {
  if (!terrain.forEachTreeSolidNear || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  const parts = partsOf(body)
  if (!parts.length) return null
  const hull = hullOf(body), reach = Math.hypot(hull.halfLength, hull.halfWidth, hull.halfHeight) + 1
  // Upright, the vehicle's nose points along (fx, fz).
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const stood = new Quaternion().setFromAxisAngle(UP, heading)
  const near = { x: 0, z: 0 }
  const worst: { depth: number; solid: TreeSolid | null } = { depth: 0, solid: null }
  let spot = at, pose = turn, moved = false
  for (let round = 0; round < ROUNDS; round++) {
    worst.depth = TOUCHING
    worst.solid = null
    const here = spot, posed = pose
    terrain.forEachTreeSolidNear(here.x, here.z, reach, solid => {
      const depth = depthIn(parts, here, posed, solid, near)
      if (depth > worst.depth) { worst.depth = depth; worst.solid = { ...solid } }
    })
    // Read back as its declared type: the compiler does not see the visit above write it.
    const solid = worst.solid as TreeSolid | null
    if (!solid) break
    nearestInPlan(solid, spot.x, spot.z, near)
    let nx = spot.x - near.x, nz = spot.z - near.z
    const off = Math.hypot(nx, nz)
    // Dead on its middle every way out is as short: forward, which leaves the tree behind the vehicle.
    if (off < 1e-3) { nx = fx; nz = fz } else { nx /= off; nz /= off }
    // The upright hull's reach back towards the tree along that way.
    const hullReach = Math.abs(nx * fx + nz * fz) * hull.halfLength + Math.abs(nx * fz - nz * fx) * hull.halfWidth
    const out = solid.radius + hullReach + GAP
    spot = seat(near.x + nx * out, near.z + nz * out)
    pose = stood
    moved = true
  }
  return moved ? spot : null
}
