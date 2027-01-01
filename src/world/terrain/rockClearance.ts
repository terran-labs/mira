/**
 * A saved spot that a rock has grown over (#1239). The Alpine meadow rocks were low heaps and now
 * stand up to 9.5 m in the same places (#1033), in saved worlds too (the owner, 24 December 2026),
 * so a vehicle parked on or against an old one can come back in the middle of the new stone. Its
 * collider is a hollow surface: nothing in the middle pushes the vehicle out, and its driver has to
 * break out through the wall.
 *
 * `clearOfRocks` finds the nearest open ground beside the rock. It asks only whether the vehicle's
 * middle is inside the stone's own shell. The circle bots steer round is wider than the rock, and
 * would move a vehicle that was parked well clear of it.
 */
import type { RAPIER } from '../../core/physics'
import type { Terrain } from '../Terrain'
import { hullOf } from './seaShaft'
import { GAP, hullGap, outlineOf, type Outline } from './treeClearance'

/** The farthest a vehicle is moved, metres: out from the middle of the widest cliff piece, and room beside it. */
const MOVE_MOST = 60
/** How finely the way out is searched, metres, and in how many directions. */
const STEP = 0.1
const WAYS = 48
/** How closely the ground under the hull is looked at for stone, metres. The rocks' own ledges are wider. */
const LOOK = 0.25
/** Stone standing no more than this over the ground is ground to a vehicle, metres. */
const SHOWS = 0.05

type Point = { x: number; y: number; z: number }

/**
 * Where a vehicle whose saved middle lies inside a rock stands instead: the nearest ground beside it
 * where the upright hull, facing `heading`, has no stone under it and stands on dry land, `GAP` clear of
 * trees and the terrain's other solids. Null when the middle is outside every rock, which is nearly always: the
 * caller then restores the pose it had, on a rock, against one or astride its edge.
 *
 * `seat(x, z)` is where the vehicle's origin rests on the open ground at a place on the map.
 */
export function clearOfRocks(
  body: RAPIER.RigidBody, terrain: Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'rocksNear' | 'forEachTreeSolidNear' | 'staticObstacles'>,
  at: Point, heading: number, seat: (x: number, z: number) => Point,
): Point | null {
  if (!terrain.rocksNear || !Number.isFinite(at.x + at.y + at.z + heading)) return null
  // Under the ground is a cave. A rock on the hill above it is open at its buried foot, so from
  // below it would read as closed over the vehicle.
  if (at.y < terrain.heightAt(at.x, at.z)) return null
  if (!terrain.rocksNear(at.x, at.z, 0).some(rock => rock.holds(at.x, at.y, at.z))) return null

  const { halfLength, halfWidth } = hullOf(body), reach = MOVE_MOST + Math.hypot(halfLength, halfWidth) + GAP
  const rocks = terrain.rocksNear(at.x, at.z, reach)
  const about: Outline[] = []
  terrain.forEachTreeSolidNear?.(at.x, at.z, reach, solid => { about.push(outlineOf(solid)) })
  for (const o of terrain.staticObstacles?.() ?? []) {
    // The rocks answer for themselves, by their own surfaces.
    if (o.airOnly || !(o.radius > 0) || Math.hypot(o.x - at.x, o.z - at.z) > reach + o.radius || rocks.some(rock => rock.x === o.x && rock.z === o.z)) continue
    about.push({ ax: o.x, az: o.z, bx: o.x, bz: o.z, r: o.radius })
  }
  // Upright, the vehicle's nose points along (fx, fz) and its right side along (-fz, fx).
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const long = halfLength + GAP, wide = halfWidth + GAP
  const rows = Math.ceil(2 * long / LOOK), columns = Math.ceil(2 * wide / LOOK)
  const stoneAt = (x: number, z: number): boolean => {
    const ground = terrain.heightAt(x, z) + SHOWS
    return rocks.some(rock => rock.topAt(x, z) > ground)
  }
  const wet = (x: number, z: number): boolean => (terrain.liquidHeightAt?.(x, z) ?? -Infinity) > terrain.heightAt(x, z)
  const open = (x: number, z: number, of: readonly Outline[], dry: boolean): boolean => {
    if (stoneAt(x, z) || dry && wet(x, z)) return false
    for (const o of of) if (hullGap(x, z, fx, fz, halfLength, halfWidth, o) < GAP) return false
    for (let i = 0; i <= rows; i++) for (let j = 0; j <= columns; j++) {
      const u = (2 * i / rows - 1) * long, v = (2 * j / columns - 1) * wide
      if (stoneAt(x + fx * u - fz * v, z + fz * u + fx * v)) return false
    }
    return true
  }
  const search = (of: readonly Outline[], dry: boolean): Point | null => {
    for (let move = STEP; move <= MOVE_MOST; move += STEP) for (let way = 0; way < WAYS; way++) {
      const a = heading + way / WAYS * Math.PI * 2, x = at.x - Math.sin(a) * move, z = at.z - Math.cos(a) * move
      if (open(x, z, of, dry)) return seat(x, z)
    }
    return null
  }
  // Dry and clear of everything; where water, trees and piers leave no room for that, clear of the rocks.
  return search(about, true) ?? search([], false)
}
