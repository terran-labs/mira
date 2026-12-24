/**
 * A spot that lies inside a cliff wall or a granite boulder (#830). Better cliffs reach worlds
 * already saved (the owner, 24 December 2026, #1054), so rock can stand where a player parked.
 * The walls are hollow shells whose colliders load only around a placed vehicle: left alone, the
 * vehicle drops through the inside onto the ground under the wall and cannot drive out.
 *
 * `clearOfCliffs` finds the nearest place in the open to where the vehicle was: on top of the rock
 * or beside it, whichever is the smaller move. It reads the rock the world was built with, not the
 * colliders, so it can answer before they load.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../core/physics'
import type { Terrain } from '../Terrain'
import { hullOf } from './seaShaft'

/** Solid rock standing on the terrain, asked by place. */
export interface SolidRocks {
  /** Whether a point is inside a rock. */
  inside(x: number, y: number, z: number): boolean
  /** The highest rock surface over (x, z), or -Infinity where there is none. */
  topAt(x: number, z: number): number
}

/** How far, metres, a hull may reach into rock and still be a vehicle leaning on it: contact give and a hard hit. */
const TOUCHING = 0.2
/** Spacing of the places looked at, metres, and how far out to look: the widest wall is under 60 m across. */
const STEP = 2, FAR = 40
/** The steepest rise over the vehicle's own length that it can stand on: about 35 degrees. */
const LEVEL = 0.7

type Point = { x: number; y: number; z: number }
type Turn = { x: number; y: number; z: number; w: number }
type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'isInsideEnclosureAt' | 'rocks'>
const UP = new Vector3(0, 1, 0)
const corner = new Vector3(), pose = new Quaternion()

/** The turn `Vehicle.teleport` gives a vehicle facing `heading`. */
const uprightAt = (heading: number) => new Quaternion().setFromAxisAngle(UP, heading)

/**
 * Where a vehicle whose spot is inside rock stands instead, upright and facing `heading`. Null when
 * the spot is clear, which is nearly always: the caller then keeps the pose it had.
 *
 * `at` and `turn` are the pose to be tried (`turn` omitted: upright). `from` is where the vehicle
 * was, which the move is measured from, where that is not `at`. `rest` is the height its origin
 * rests at above the ground.
 */
export function clearOfCliffs(body: RAPIER.RigidBody, terrain: Ground, at: Point, turn: Turn | null, heading: number, rest: number, from: Point = at): Vector3 | null {
  const rocks = terrain.rocks
  if (!rocks || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  // A cave under a cliff is not cut out of the cliff's shell: whoever is parked in one is in the open.
  if (terrain.isInsideEnclosureAt?.(at.x, at.y, at.z)) return null
  const hull = hullOf(body)
  const within = (n: number) => Math.max(0, n - TOUCHING)
  pose.copy(turn ? new Quaternion(turn.x, turn.y, turn.z, turn.w) : uprightAt(heading))
  let buried = rocks.inside(at.x, at.y, at.z)
  for (let i = 0; i < 8 && !buried; i++) {
    corner.set((i & 1 ? 1 : -1) * within(hull.halfWidth), (i & 2 ? 1 : -1) * within(hull.halfHeight), (i & 4 ? 1 : -1) * within(hull.halfLength)).applyQuaternion(pose)
    buried = rocks.inside(at.x + corner.x, at.y + corner.y, at.z + corner.z)
  }
  if (!buried) return null

  const sin = Math.sin(heading), cos = Math.cos(heading), reach = Math.hypot(hull.halfLength, hull.halfWidth)
  const water = (x: number, z: number) => terrain.liquidHeightAt?.(x, z) ?? -Infinity
  const surface = (x: number, z: number) => Math.max(terrain.heightAt(x, z), rocks.topAt(x, z), water(x, z))
  /** The height an upright vehicle stands at over (x, z), clear of everything under its hull. NaN on water, in a cave or on a slope, unless `anywhere`. */
  const stand = (x: number, z: number, anywhere: boolean): number => {
    const middle = surface(x, z)
    if (!anywhere && (water(x, z) >= middle || terrain.isInsideEnclosureAt?.(x, middle + rest, z))) return NaN
    let high = middle, low = middle
    for (let i = 0; i < 4; i++) {
      const side = (i & 1 ? 1 : -1) * hull.halfWidth, along = (i & 2 ? 1 : -1) * hull.halfLength
      const h = surface(x + side * cos + along * sin, z - side * sin + along * cos)
      high = Math.max(high, h); low = Math.min(low, h)
    }
    return anywhere || high - low <= LEVEL * 2 * reach ? high + rest : NaN
  }
  let best: Vector3 | null = null, least = Infinity
  for (let r = 0; r <= FAR && r < least; r += STEP) {
    const around = Math.max(1, Math.ceil(2 * Math.PI * r / STEP))
    for (let i = 0; i < around; i++) {
      const a = i / around * 2 * Math.PI, x = at.x + Math.cos(a) * r, z = at.z + Math.sin(a) * r
      const y = stand(x, z, false), move = Math.hypot(x - from.x, y - from.y, z - from.z)
      if (move < least) { least = move; best = new Vector3(x, y, z) }
    }
  }
  // Nowhere level in reach: straight up onto the rock, and physics takes it from there.
  return best ?? new Vector3(at.x, stand(at.x, at.z, true), at.z)
}
