/**
 * A saved spot that a tree now stands on (#1044). Better worlds reach saves (the owner,
 * 24 December 2026), so a redwood, a fallen log or a stump can be planted where a player parked.
 * Left alone, the physics engine throws the vehicle out: measured from the middle of the widest
 * trunk on Alpine 894493, a buggy left at 28 m/s, rose 29 m and came down 79 m away.
 *
 * `clearOfTrees` finds the same spot moved the shortest way out of the tree, on the ground just
 * beside it. It reads the trees the world already has, at the sizes their colliders have
 * (`treeSolidsOf` in trees.ts, which the colliders themselves are made from), and measures the
 * vehicle's own colliders against them in the pose that was saved, so a vehicle merely leaning on
 * a trunk is left exactly as it was.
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
/** The clear ground left between the vehicle's hull and anything solid where it is set down, metres. */
export const GAP = 0.1
/** How finely the way out is searched, metres. With `GAP`, the move past a trunk's side is under its radius, the hull's half width and 15 cm. */
const STEP = 0.025
/** The farthest a vehicle is moved, metres: the length of the longest fallen log, and room beside it. */
const MOVE_MOST = 20

type Point = { x: number; y: number; z: number }
type Turn = { x: number; y: number; z: number; w: number }
interface Part { shape: RAPIER.Shape; at: Vector3; turn: Quaternion }
/** A solid seen from above: everything within `r` of the line from (ax, az) to (bx, bz), a point for an upright one. */
export interface Outline { ax: number; az: number; bx: number; bz: number; r: number }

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

export function outlineOf(solid: Readonly<TreeSolid>): Outline {
  const ex = solid.shape === 'capsule' ? solid.ax * solid.half : 0, ez = solid.shape === 'capsule' ? solid.az * solid.half : 0
  return { ax: solid.x - ex, az: solid.z - ez, bx: solid.x + ex, bz: solid.z + ez, r: solid.radius }
}

/** Metres from (px, pz) to the line from (ax, az) to (bx, bz). */
function toLine(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az, span = dx * dx + dz * dz
  const t = span > 1e-9 ? Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / span)) : 0
  return Math.hypot(px - ax - dx * t, pz - az - dz * t)
}

/** Metres from a point to a box of half extents (hl, hw) about the origin, 0 inside it. */
const toBox = (x: number, z: number, hl: number, hw: number): number => Math.hypot(Math.max(0, Math.abs(x) - hl), Math.max(0, Math.abs(z) - hw))

/**
 * Clear ground, metres, between an upright hull and an outline, seen from above; negative when
 * they overlap. The hull is the box of half length `hl` along (fx, fz) and half width `hw`,
 * centred on (x, z).
 */
export function hullGap(x: number, z: number, fx: number, fz: number, hl: number, hw: number, o: Readonly<Outline>): number {
  // The outline's line in the hull's own frame: x along its length, z across it.
  const ax = (o.ax - x) * fx + (o.az - z) * fz, az = (o.az - z) * fx - (o.ax - x) * fz
  const bx = (o.bx - x) * fx + (o.bz - z) * fz, bz = (o.bz - z) * fx - (o.bx - x) * fz
  // Whether the line crosses the box: clip it against the two slabs.
  let t0 = 0, t1 = 1, crosses = true
  for (let k = 0; k < 2 && crosses; k++) {
    const from = k ? az : ax, by = k ? bz - az : bx - ax, half = k ? hw : hl
    if (Math.abs(by) < 1e-9) { if (Math.abs(from) > half) crosses = false; continue }
    const near = (-half - from) / by, far = (half - from) / by
    t0 = Math.max(t0, Math.min(near, far)); t1 = Math.min(t1, Math.max(near, far))
    if (t0 > t1) crosses = false
  }
  if (crosses) return -o.r
  let gap = Math.min(toBox(ax, az, hl, hw), toBox(bx, bz, hl, hw))
  for (let k = 0; k < 4; k++) gap = Math.min(gap, toLine(k & 1 ? hl : -hl, k & 2 ? hw : -hw, ax, az, bx, bz))
  return gap - o.r
}

/** How deep, metres, a vehicle posed at `at` and `turn` sits in one tree's solid; 0 when clear of it. */
function depthIn(parts: readonly Part[], at: Point, turn: Turn, solid: Readonly<TreeSolid>): number {
  let depth = 0
  // The vehicle's own middle inside the solid: plain arithmetic, whatever the engine makes of the shapes.
  const tall = solid.shape === 'capsule' ? solid.half * Math.abs(solid.ay) + solid.radius : solid.shape === 'ball' ? solid.radius : solid.half
  if (Math.abs(at.y - solid.y) < tall) {
    const o = outlineOf(solid)
    const radius = solid.shape === 'cone' ? solid.radius * (solid.y + tall - at.y) / (2 * tall) : solid.radius
    depth = Math.max(0, radius - toLine(at.x, at.z, o.ax, o.az, o.bx, o.bz))
  }
  // Each of its colliders against the solid, as the engine would meet them.
  const shape = solid.shape === 'capsule' ? new RAPIER.Capsule(Math.max(0, solid.half), solid.radius)
    : solid.shape === 'cone' ? new RAPIER.Cone(solid.half, solid.radius)
    : solid.shape === 'cylinder' ? new RAPIER.Cylinder(solid.half, solid.radius) : new RAPIER.Ball(solid.radius)
  const solidRot = solid.shape === 'capsule' ? solidTurn.setFromUnitVectors(UP, axis.set(solid.ax, solid.ay, solid.az)) : UPRIGHT
  bodyTurn.set(turn.x, turn.y, turn.z, turn.w)
  for (const part of parts) {
    partAt.copy(part.at).applyQuaternion(bodyTurn)
    partAt.x += at.x; partAt.y += at.y; partAt.z += at.z
    partTurn.copy(bodyTurn).multiply(part.turn)
    const contact = part.shape.contactShape(partAt, partTurn, shape, solid, solidRot, 0)
    if (contact && -contact.distance > depth) depth = -contact.distance
  }
  return depth
}

/**
 * Where a vehicle whose saved pose lies inside a solid tree, log or stump stands instead: the
 * shortest way out of it, on the ground beside it, to be set upright and facing `heading`. Null
 * when the pose is clear of every tree, which is nearly always: the caller then restores the saved
 * pose untouched.
 *
 * `at` and `turn` are the pose to be restored. `seat(x, z)` is where the vehicle's origin rests at
 * a place on the map (resume.ts passes `reseatPosition`, as after a rebuild in play).
 *
 * The place it is set down is clear, by `GAP`, of every trunk, log and stump about it and of the
 * terrain's rocks and piers (`staticObstacles`), measured to the vehicle's own hull standing
 * upright there, so a jet is set farther off than a buggy. The way out is searched along the
 * hull's own sides and length and straight away from the tree; the shortest that ends clear is
 * taken. Out past a trunk's side that is never more than the trunk's radius, the hull's half
 * width and 15 cm.
 */
export function clearOfTrees(
  body: RAPIER.RigidBody, terrain: Pick<Terrain, 'forEachTreeSolidNear' | 'staticObstacles'>,
  at: Point, turn: Turn, heading: number, seat: (x: number, z: number) => Point,
): Point | null {
  if (!terrain.forEachTreeSolidNear || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  const parts = partsOf(body)
  if (!parts.length) return null
  const hull = hullOf(body), reach = Math.hypot(hull.halfLength, hull.halfWidth, hull.halfHeight) + 1
  // Every solid near enough to stand in the way out, and the one the saved pose is deepest in.
  const about: Outline[] = []
  let deepest = TOUCHING, inside: Outline | null = null
  terrain.forEachTreeSolidNear(at.x, at.z, reach + MOVE_MOST, solid => {
    const outline = outlineOf(solid)
    about.push(outline)
    if (toLine(at.x, at.z, outline.ax, outline.az, outline.bx, outline.bz) > reach + solid.radius) return
    const depth = depthIn(parts, at, turn, solid)
    if (depth > deepest) { deepest = depth; inside = outline }
  })
  // Read back as its declared type: the compiler does not see the visit above write it.
  const tree = inside as Outline | null
  if (!tree) return null
  for (const rock of terrain.staticObstacles?.() ?? []) {
    if (rock.airOnly || !(rock.radius > 0) || Math.hypot(rock.x - at.x, rock.z - at.z) > reach + MOVE_MOST + rock.radius) continue
    about.push({ ax: rock.x, az: rock.z, bx: rock.x, bz: rock.z, r: rock.radius })
  }
  // Upright, the vehicle's nose points along (fx, fz) and its right side along (-fz, fx).
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const { halfLength, halfWidth } = hull
  const clearAt = (x: number, z: number, of: readonly Outline[]): boolean => {
    for (const outline of of) if (hullGap(x, z, fx, fz, halfLength, halfWidth, outline) < GAP) return false
    return true
  }
  // The ways out: along the hull's sides and length, straight away from the tree, and square off a log.
  const ways: [number, number][] = [[-fz, fx], [fz, -fx], [fx, fz], [-fx, -fz]]
  const lx = tree.bx - tree.ax, lz = tree.bz - tree.az, long = Math.hypot(lx, lz)
  const t = long > 1e-6 ? Math.min(1, Math.max(0, ((at.x - tree.ax) * lx + (at.z - tree.az) * lz) / (long * long))) : 0
  const ox = at.x - tree.ax - lx * t, oz = at.z - tree.az - lz * t, off = Math.hypot(ox, oz)
  if (off > 1e-3) ways.push([ox / off, oz / off])
  if (long > 1e-3) ways.push([-lz / long, lx / long], [lz / long, -lx / long])
  const search = (of: readonly Outline[]): { x: number; z: number } | null => {
    let least = Infinity, found: { x: number; z: number } | null = null
    for (const [ux, uz] of ways) {
      for (let move = STEP; move < least && move <= MOVE_MOST; move += STEP) {
        const x = at.x + ux * move, z = at.z + uz * move
        if (!clearAt(x, z, of)) continue
        least = move; found = { x, z }
        break
      }
    }
    return found
  }
  // Clear of everything; in a thicket too tight for that, clear of the tree it was inside.
  const spot = search(about) ?? search([tree])
  return spot ? seat(spot.x, spot.z) : null
}
