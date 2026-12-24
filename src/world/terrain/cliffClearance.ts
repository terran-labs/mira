/**
 * A spot that lies inside a cliff wall, a granite boulder or a landmark's stone (#830). Better cliffs reach worlds
 * already saved (the owner, 24 December 2026, #1054), so rock can stand where a player parked.
 * The walls are hollow shells whose colliders load only around a placed vehicle: left alone, the
 * vehicle drops through the inside onto the ground under the wall and cannot drive out.
 *
 * `onTopOfCliffs` counts the rock as ground, as `reseatPosition` counts a hill that has risen: the
 * same place on the map, on top. Where the rock there is too steep to stand on, the most even place
 * within the vehicle's own length; where there is none, straight up, and what follows is physics.
 * Never further: that would be the game choosing a place for the player. It reads the rock the world was built with, not the colliders, so
 * it can answer before they load.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import type { RAPIER } from '../../core/physics'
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
/** Ways to look, each metre out, for rock even enough to stand on. */
const DIRECTIONS = 12

type Point = { x: number; y: number; z: number }
type Turn = { x: number; y: number; z: number; w: number }
type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'isInsideEnclosureAt' | 'rocks'>
const UP = new Vector3(0, 1, 0)
const corner = new Vector3()

/**
 * The corners of a body's own solid shapes in its frame, each drawn in by `TOUCHING`. Its shapes and
 * not the box round them (`hullOf`): a hull tapers, and a corner of the box can lie in a step the
 * vehicle is parked across.
 */
function outlineOf(body: RAPIER.RigidBody): Vector3[] {
  const points: Vector3[] = []
  for (let i = 0; i < body.numColliders(); i++) {
    const collider = body.collider(i), at = collider.translationWrtParent(), turn = collider.rotationWrtParent()
    if (collider.isSensor() || !at || !turn) continue
    const shape = collider.shape, corners: Vector3[] = []
    if ('vertices' in shape) {
      const v = shape.vertices as Float32Array
      for (let k = 0; k + 2 < v.length; k += 3) corners.push(new Vector3(v[k], v[k + 1], v[k + 2]))
    } else {
      // A box by its corners, anything round by the ends of its three axes.
      const box = 'halfExtents' in shape ? shape.halfExtents as Point : null
      const r = 'radius' in shape ? shape.radius as number : 0, tall = r + ('halfHeight' in shape ? shape.halfHeight as number : 0)
      for (let k = 0; k < 8 && box; k++) corners.push(new Vector3((k & 1 ? 1 : -1) * box.x, (k & 2 ? 1 : -1) * box.y, (k & 4 ? 1 : -1) * box.z))
      for (const side of box ? [] : [-1, 1]) corners.push(new Vector3(side * r, 0, 0), new Vector3(0, side * tall, 0), new Vector3(0, 0, side * r))
    }
    const set = new Quaternion(turn.x, turn.y, turn.z, turn.w)
    for (const p of corners) {
      p.setLength(Math.max(0, p.length() - TOUCHING)).applyQuaternion(set)
      points.push(p.set(p.x + at.x, p.y + at.y, p.z + at.z))
    }
  }
  return points
}

/** The turn `Vehicle.teleport` gives a vehicle facing `heading`. */
const uprightAt = (heading: number) => new Quaternion().setFromAxisAngle(UP, heading)

/**
 * Where a vehicle whose spot is inside rock stands instead: on top of it, upright, facing `heading`. Rock
 * is even enough to hold a vehicle when no part under it is lower than another by over half its length.
 * Null when the spot is clear, which is nearly always: the caller then keeps the pose it had.
 *
 * `at` and `turn` are the pose to be tried (`turn` null: upright).
 */
export function onTopOfCliffs(vehicle: Pick<Vehicle, 'body' | 'restHeight'>, terrain: Ground, at: Point, turn: Turn | null, heading: number): Vector3 | null {
  const rocks = terrain.rocks
  if (!rocks || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  // A cave under a cliff is not cut out of the cliff's shell: whoever is parked in one is in the open,
  // and must never be lifted through its roof. A guard only: 19 Alpine worlds, about 150,000 places on
  // cave floors, had none under a cliff (24 December 2026).
  if (terrain.isInsideEnclosureAt?.(at.x, at.y, at.z)) return null
  const pose = turn ? new Quaternion(turn.x, turn.y, turn.z, turn.w) : uprightAt(heading)
  let buried = rocks.inside(at.x, at.y, at.z)
  for (const point of outlineOf(vehicle.body)) {
    if (buried) break
    corner.copy(point).applyQuaternion(pose)
    buried = rocks.inside(at.x + corner.x, at.y + corner.y, at.z + corner.z)
  }
  if (!buried) return null
  const hull = hullOf(vehicle.body), sin = Math.sin(heading), cos = Math.cos(heading)
  const surface = (x: number, z: number) => Math.max(terrain.heightAt(x, z), rocks.topAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  /** The highest thing under the upright hull at a place, and how far its lowest is below that. */
  const footprint = (x: number, z: number) => {
    let top = -Infinity, low = Infinity
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const side = i * hull.halfWidth, along = j * hull.halfLength, y = surface(x + side * cos + along * sin, z - side * sin + along * cos)
      top = Math.max(top, y); low = Math.min(low, y)
    }
    return { x, z, top, spread: top - low }
  }
  const here = footprint(at.x, at.z)
  let best = here
  if (here.spread > hull.halfLength) {
    const reach = 2 * hull.halfLength
    for (let ring = 1; ring < reach + 1; ring++) for (let i = 0; i < DIRECTIONS; i++) {
      const r = Math.min(ring, reach), a = i / DIRECTIONS * 2 * Math.PI, there = footprint(at.x + r * Math.cos(a), at.z + r * Math.sin(a))
      if (there.spread < best.spread) best = there
    }
    if (best.spread > hull.halfLength) best = here
  }
  return new Vector3(best.x, best.top + vehicle.restHeight(), best.z)
}
