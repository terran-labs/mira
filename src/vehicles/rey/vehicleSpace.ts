import { Quaternion, Vector3 } from 'three/webgpu'
import { GROUP_TERRAIN, GROUP_VEHICLE, groups, isTerrainFloor, RAPIER } from '../../core/physics'
import type { Terrain } from '../../world/Terrain'
import { hullOf } from '../../world/terrain/seaShaft'
import type { PlayerSwapPose } from '../swap'
import type { Vehicle } from '../Vehicle'
import { boardingGround, boardingPosition } from './omegaTransfer'
import { Rey } from './Rey'

const UP = new Vector3(0, 1, 0)
const SOLIDS = groups(GROUP_VEHICLE, GROUP_TERRAIN | GROUP_VEHICLE)
const RANGE = 7.5 // The chase camera cuts at eight metres.

/** One search per switch. A truck needs the width of its body even if Rey
 * is walking, in the ride camera or skipping the climb for reduced motion. */
export function vehicleSpace(world: RAPIER.World, terrain: Terrain, previous: Vehicle, next: Vehicle,
  pose: PlayerSwapPose, inPlace: Vector3, rotation: Quaternion, climb: boolean,
  parked?: { at: Vector3; facing: Quaternion }) {
  const ordinary = { at: inPlace, facing: rotation, climb: false }
  const { x, y, z } = pose.position
  const floor = boardingGround(terrain, x, y, z)
  // A tree on the hill above a tunnel says nothing about the tunnel floor.
  // Keep the ordinary swap on other levels and in flight or liquid.
  if (!(Math.abs(y - previous.restHeight() - floor) <= .5)
    || (previous instanceof Rey && (previous.isHoverboarding || previous.isGliding))
    || !(pose.atRest || previous.wheelsGrounded)) return ordinary

  const { halfWidth, halfLength } = hullOf(next.body)
  const third = halfLength / 3
  const radius = Math.hypot(halfWidth, third)
  const height = next.restHeight()
  const probe = new Vector3(), turn = new Quaternion(), partTurn = new Quaternion()
  const from = new Vector3(x, y, z)
  const ray = new RAPIER.Ray(from, probe)
  const skip = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  // A level hull can cut into a slope before the suspension settles.
  // Ignore only the floor itself, never the walls beside it.
  const obstacle = (c: RAPIER.Collider) => !isTerrainFloor(c) && c.parent()?.handle !== next.body.handle

  function clear(at: Vector3, facing: Quaternion, ground: number) {
    // The arrival query sees trees before their colliders load. Cover the
    // corners of long vehicles as well as the middle of the chassis.
    for (const dz of [0, -2 * third, 2 * third]) {
      probe.set(0, 0, dz).applyQuaternion(facing).add(at)
      if (terrain.meetClear?.(probe.x, probe.z, radius) === false) return false
    }
    // Stay on this side of a wall even when there is space beyond it.
    if (at.x !== x || at.z !== z) {
      probe.set(at.x - x, ground - floor, at.z - z)
      if (world.castRay(ray, 1, true, skip, SOLIDS, undefined, previous.body, obstacle)) return false
    }
    // Check the actual hull at rest. A building wall need not be a tree,
    // and a parked vehicle's colliders may still be disabled.
    for (let i = 0; i < next.body.numColliders(); i++) {
      const part = next.body.collider(i)
      if (part.isSensor()) continue
      const offset = part.translationWrtParent(), local = part.rotationWrtParent()
      probe.set(0, 0, 0)
      if (offset) probe.copy(offset).applyQuaternion(facing)
      probe.x += at.x
      probe.y += ground + height + .05
      probe.z += at.z
      turn.copy(facing)
      if (local) turn.multiply(partTurn.set(local.x, local.y, local.z, local.w))
      if (world.intersectionWithShape(probe, turn, part.shape, skip, SOLIDS, undefined, previous.body, obstacle)) return false
    }
    return true
  }

  // A parked car has a fixed position and door. Recheck the path and hull
  // here too, in case another player has occupied the landing or the seat.
  if (parked) {
    const { at, facing } = parked
    const ground = boardingGround(terrain, at.x, at.y, at.z)
    if (Number.isFinite(ground) && clear(at, facing, ground)) return { at, facing, climb: true }
    if (next instanceof Rey) return ordinary
  }

  if (next instanceof Rey) {
    // A tree can stand right outside the door. The space the truck is
    // vacating stays available even if Rey cannot perform the climb down.
    const at = boardingPosition(pose, rotation, false, height, terrain)
    return at && clear(at, rotation, at.y - height) ? { at, facing: rotation, climb: true } : ordinary
  }

  if (climb) {
    // Turning the truck round puts the same driver's door on the other side.
    const opposite = rotation.clone().premultiply(new Quaternion().setFromAxisAngle(UP, Math.PI))
    for (const facing of [rotation, opposite]) {
      const at = boardingPosition(pose, facing, true, height, terrain)
      if (at && clear(at, facing, at.y - height)) return { at, facing, climb: true }
    }
  }
  if (clear(inPlace, rotation, floor)) return ordinary

  // Nearest ring first. Try along the trunk before stepping away. Beyond
  // arm's reach, use the normal arrival so Rey never slides to a distant door.
  const end = new Vector3()
  function supported(at: Vector3, dz: number) {
    end.set(0, 0, dz).applyQuaternion(rotation).add(at)
    return Math.abs(boardingGround(terrain, end.x, y, end.z) - floor) <= 2
  }
  const at = new Vector3()
  for (let distance = .5; distance <= RANGE; distance += .5) {
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8
      at.set(Math.sin(angle), 0, -Math.cos(angle)).applyQuaternion(rotation).setY(0)
        .setLength(distance).add(from)
      const ground = boardingGround(terrain, at.x, y, at.z)
      if (!Number.isFinite(ground) || Math.abs(ground - floor) > 2) continue
      if (clear(at, rotation, ground) && supported(at, -halfLength) && supported(at, halfLength)) {
        at.y = ground + Math.max(height, inPlace.y - floor)
        return { at, facing: rotation, climb: false }
      }
    }
  }
  return null
}
