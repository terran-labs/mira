/**
 * A spot that lies inside a cliff wall, a granite boulder or a landmark's stone (#830). Better cliffs reach worlds
 * already saved (the owner, 24 December 2026, #1054), so rock can stand where a player parked.
 * The walls are hollow shells whose colliders load only around a placed vehicle: left alone, the
 * vehicle drops through the inside onto the ground under the wall and cannot drive out.
 *
 * `onTopOfCliffs` counts the rock as ground, as `reseatPosition` counts a hill that has risen: the
 * same place on the map, on top. It reads the rock the world was built with, not the colliders, so
 * it can answer before they load.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../Terrain'
import { hullOf } from './seaShaft'

/** Solid rock or built stone standing on the terrain, asked by place. */
export interface SolidRocks {
  /** Whether a point is inside a rock. */
  inside(x: number, y: number, z: number): boolean
  /** The highest rock surface over (x, z), or -Infinity where there is none. */
  topAt(x: number, z: number): number
}

/** How far, metres, a hull may reach into rock and still be a vehicle leaning on it: contact give and a hard hit. */
const TOUCHING = 0.2

type Point = { x: number; y: number; z: number }
type Turn = { x: number; y: number; z: number; w: number }
type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'isInsideEnclosureAt' | 'rocks'>
const UP = new Vector3(0, 1, 0)
const corner = new Vector3(), pose = new Quaternion()

/** The turn `Vehicle.teleport` gives a vehicle facing `heading`. */
const uprightAt = (heading: number) => new Quaternion().setFromAxisAngle(UP, heading)

/**
 * Where a vehicle whose spot is inside rock stands instead: straight up, upright, facing `heading`.
 * Null when the spot is clear, which is nearly always: the caller then keeps the pose it had.
 *
 * `at` and `turn` are the pose to be tried (`turn` null: upright).
 */
export function onTopOfCliffs(vehicle: Pick<Vehicle, 'body' | 'restHeight'>, terrain: Ground, at: Point, turn: Turn | null, heading: number): Vector3 | null {
  const rocks = terrain.rocks
  if (!rocks || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  // A cave under a cliff is not cut out of the cliff's shell: whoever is parked in one is in the open.
  if (terrain.isInsideEnclosureAt?.(at.x, at.y, at.z)) return null
  const hull = hullOf(vehicle.body)
  const within = (n: number) => Math.max(0, n - TOUCHING)
  pose.copy(turn ? new Quaternion(turn.x, turn.y, turn.z, turn.w) : uprightAt(heading))
  let buried = rocks.inside(at.x, at.y, at.z)
  for (let i = 0; i < 8 && !buried; i++) {
    corner.set((i & 1 ? 1 : -1) * within(hull.halfWidth), (i & 2 ? 1 : -1) * within(hull.halfHeight), (i & 4 ? 1 : -1) * within(hull.halfLength)).applyQuaternion(pose)
    buried = rocks.inside(at.x + corner.x, at.y + corner.y, at.z + corner.z)
  }
  if (!buried) return null
  // Clear of the highest thing under the upright hull, its middle and its four corners.
  const surface = (x: number, z: number) => Math.max(terrain.heightAt(x, z), rocks.topAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  const sin = Math.sin(heading), cos = Math.cos(heading)
  let top = surface(at.x, at.z)
  for (let i = 0; i < 4; i++) {
    const side = (i & 1 ? 1 : -1) * hull.halfWidth, along = (i & 2 ? 1 : -1) * hull.halfLength
    top = Math.max(top, surface(at.x + side * cos + along * sin, at.z - side * sin + along * cos))
  }
  return new Vector3(at.x, top + vehicle.restHeight(), at.z)
}
