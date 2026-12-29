/**
 * Which world the player is in, to tell entering a different world from the same world
 * rebuilt in place. The owner, on v26.11.1711: "I'm also activating Zorb on one planet,
 * switching to a different planet, and it's still activated when I drop in there. You need
 * to reset full vehicle state."
 *
 * The terrain rebuilds for both. Entering a world (a planet picked in the galaxy, or the room
 * moving everyone to another planet) gives the player a fresh vehicle. A rebuild of the same
 * world (anyone in the room dragging planet size or another terrain setting, a seed nudged)
 * leaves the vehicle as it is, raised only where the new ground would bury it: the player has
 * not gone anywhere. A graphics quality change never rebuilds the terrain.
 *
 * A world is its planet (the look recipe) and its name. The name comes from `world.nameSeed`,
 * which every newly rolled or galaxy world carries; a world with name seed 0 is named by its
 * terrain seed, so there a seed change is a new world.
 */
import * as THREE from 'three'
import { currentPlanet, currentWorldName } from '../world/planets'
import { SPAWN_CLEARANCE } from '../world/terrain/spawn'
import type { Terrain } from '../world/Terrain'
import type { Vehicle } from '../vehicles/Vehicle'
import type { Input } from './Input'

export const worldIdentity = (): string => `${currentPlanet().id}|${currentWorldName()}`

/**
 * Call on every terrain rebuild: true when the world is a different one from the last call's
 * (or the first call's own), false for the same world rebuilt.
 */
export function createWorldEntry(identity: () => string = worldIdentity): (alreadyHere?: boolean) => boolean {
  let last = identity()
  return (alreadyHere = false) => {
    const now = identity()
    if (now === last) return false
    // Still remember the room’s real identity after an arch release on provisional ground.
    last = now
    return !alreadyHere
  }
}

/**
 * The player's vehicle as built, for a different world. Resets: every input including the
 * toggles (wings, jet flight mode, Zorb), the Zorb ball outright, lava heat and the stuck
 * timer, a jet's gear, an autopilot run, an arrival hold. Keeps: kind, colours, name and every
 * parameter (tyre size, units, interface). The caller teleports it to the spawn point next,
 * which clears motion and the controller's mechanisms; the network client drops gear and
 * rescue timers on the same rebuild (net/index.ts onTerrainRegenerated).
 */
export function freshVehicle(
  vehicle: Vehicle, input: Pick<Input, 'releaseAll'>,
  also: { daydream?: { noteActivity(): void }; materialize?: { cancel(vehicle: Vehicle): void } } = {},
): void {
  // An autopilot run ends first, handing back what it borrowed, so nothing restores a toggle after.
  also.daydream?.noteActivity()
  input.releaseAll(true)
  vehicle.resetForWorld()
  // An arrival still holding the vehicle (a switch a moment ago) would pin it to the old world.
  also.materialize?.cancel(vehicle)
}

/**
 * A standing place at (x, z): on the ground or the liquid's surface, whichever is higher, at
 * the given clearance. For arriving in a different world (`seatAfterRebuild`) and for placing
 * things on a world. A same-world rebuild does not use it for the player any more (#945): it
 * leaves the vehicle where it is, see `reseatLift`.
 */
export function reseatPosition(at: { x: number; y?: number; z: number }, terrain: Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow' | 'floeTopAt'>, clearance = SPAWN_CLEARANCE): THREE.Vector3 {
  const x = Number.isFinite(at.x) ? at.x : 0
  const z = Number.isFinite(at.z) ? at.z : 0
  const safeClearance = Number.isFinite(clearance) ? clearance : SPAWN_CLEARANCE
  // From the vehicle's own height where it has one: under a roof (#705 trial) that is the floor beneath.
  const rawGround = terrain.supportBelow && at.y !== undefined && Number.isFinite(at.y) ? terrain.supportBelow(x, at.y, z) : terrain.heightAt(x, z)
  const ground = Number.isFinite(rawGround) ? rawGround : 0
  const liquid = terrain.liquidHeightAt?.(x, z) ?? -Infinity
  // On an ice floe (#1019) it stays on it: seated at the water it would be inside the slab. One in the water under a slab stays there.
  const slab = terrain.floeTopAt?.(x, z) ?? -Infinity
  const onSlab = slab > ground && at.y !== undefined && at.y > slab - 0.5
  return new THREE.Vector3(x, Math.max(ground, onSlab ? slab : -Infinity, Number.isFinite(liquid) ? liquid : -Infinity) + safeClearance, z)
}

/**
 * After a reshape of the same world (a player's brush, road, river, plants or pieces; see
 * Terrain.regeneratedByReshape), a vehicle is where it was: the game moves nobody for an edit
 * (AGENTS.md, "nothing but physics moves a player for where they drove"). One case is not left to
 * physics, because a body inside the ground is a broken state: where the ground rose through the
 * vehicle it is lifted straight up, just clear, as far above the new ground as it stood above the
 * old (never more than its rest height). Its velocity, spin and attitude are kept. A jet in the
 * air, a vehicle on a deck above the ground, and anything the edit did not reach are not touched.
 * Returns true when it lifted the vehicle.
 */
export function settleAfterReshape(
  vehicle: Pick<Vehicle, 'body' | 'restHeight' | 'snapPose'>,
  terrain: Pick<Terrain, 'heightAt' | 'groundRiseAt'>,
): boolean {
  // The ground's collider was replaced: a parked body asleep on the old one must find the new.
  vehicle.body.wakeUp()
  const t = vehicle.body.translation()
  const rise = terrain.groundRiseAt?.(t.x, t.z) ?? 0
  if (!(rise > 0.02) || !Number.isFinite(t.x + t.y + t.z)) return false
  const ground = terrain.heightAt(t.x, t.z)
  if (!Number.isFinite(ground)) return false
  const rest = vehicle.restHeight()
  // What it stood above the old ground: less than rest for a vehicle on its side or roof.
  const stood = Math.max(0.2, Math.min(Number.isFinite(rest) ? rest : 0.9, t.y - (ground - rise)))
  if (t.y - ground >= stood) return false
  const r = vehicle.body.rotation()
  vehicle.snapPose(new THREE.Vector3(t.x, ground + stood, t.z), new THREE.Quaternion(r.x, r.y, r.z, r.w))
  return true
}

/** The heading a vehicle faces, from its forward axis on the ground (its up axis when nose-down). */
export function headingOf(r: { x: number; y: number; z: number; w: number }): number {
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.z) || !Number.isFinite(r.w)) return 0
  let fx = -2 * (r.w * r.y + r.x * r.z)
  let fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
  if (fx * fx + fz * fz < 0.01) {
    fx = 2 * (r.w * r.z - r.x * r.y)
    fz = -2 * (r.y * r.z + r.w * r.x)
  }
  const heading = Math.atan2(-fx, -fz)
  return Number.isFinite(heading) ? heading : 0
}

/** How far under its resting height a vehicle's origin may sit before a rebuild lifts it, in metres: a suspension's squat. */
const RESEAT_SQUAT = 0.15
/** The least share of its resting height a vehicle lying on its side or roof needs under its origin. */
const RESEAT_TILTED_SHARE = 0.35

/**
 * How far a same-world rebuild must raise a vehicle so the new ground does not bury it, in
 * metres; 0 when it is clear of the ground, which is every vehicle in flight, on a deck or
 * bridge, floating, sunk on a bed, or standing on ground that did not rise (#945). The ground
 * is the one beneath the vehicle's own height, so in a cavern it is the floor and not the hill
 * above. Liquid never counts: a vehicle the new world leaves under water floats up by physics.
 */
export function reseatLift(
  at: { x: number; y: number; z: number }, rotation: { x: number; y: number; z: number; w: number },
  terrain: Pick<Terrain, 'heightAt' | 'supportBelow'>, restHeight: number,
): number {
  if (!Number.isFinite(at.x + at.y + at.z) || !Number.isFinite(restHeight)) return 0
  const ground = terrain.supportBelow ? terrain.supportBelow(at.x, at.y, at.z) : terrain.heightAt(at.x, at.z)
  if (!Number.isFinite(ground)) return 0
  return liftAbove(ground, at.y, rotation, restHeight)
}

function liftAbove(ground: number, y: number, rotation: { x: number; z: number }, restHeight: number): number {
  // Upright it needs its whole resting height; on its side or roof, less (its up axis's height).
  const upY = 1 - 2 * (rotation.x * rotation.x + rotation.z * rotation.z)
  const share = Number.isFinite(upY) ? Math.min(1, Math.max(RESEAT_TILTED_SHARE, upY)) : 1
  const stand = ground + Math.max(0, restHeight) * share
  return y < stand - RESEAT_SQUAT ? stand - y : 0
}

type RebuiltTerrain = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow' | 'floeTopAt' |
  'spawnPoint' | 'materializationPoint' | 'afterRockRebuild' | 'rocksNear' | 'isInsideEnclosureAt'>

/** A raised cliff can swallow the entire vehicle. Its hollow collider cannot push it back out (#1102). */
function clearRebuiltRock(vehicle: Vehicle, terrain: RebuiltTerrain): void {
  const { x, y, z } = vehicle.body.translation()
  // The shells are open underneath. A tunnel below their buried feet is not inside the stone.
  if (!terrain.rocksNear || !Number.isFinite(x + y + z) || y < terrain.heightAt(x, z) || terrain.isInsideEnclosureAt?.(x, y, z)) return
  const ball = vehicle.zorb.active
  const rotation = ball ? { x: 0, z: 0 } : vehicle.body.rotation()
  const rest = ball ? vehicle.bottomOffset : vehicle.restHeight()
  let top = -Infinity
  for (const rock of terrain.rocksNear(x, z, 0)) {
    // A ledge overhead counts only if the new stone actually intersects the vehicle.
    if (rock.holds(x, y, z) || rock.holds(x, y - rest, z)) top = Math.max(top, rock.topAt(x, z))
  }
  const lift = liftAbove(top, y, rotation, rest)
  if (lift > 0) vehicle.liftBy(lift)
}

/**
 * The player's vehicle after a terrain rebuild. A different world starts at the designated
 * materialization pad, level and at rest. The same world rebuilt (a terrain slider or seed,
 * the player's own or another player's in the room, a preset, the room's world on a
 * reconnect) leaves the vehicle exactly as it is: pose, velocity and modes. Only a vehicle
 * the new ground would bury is raised, straight up, just far enough to stand on it
 * (`reseatLift`), still keeping its rotation and velocity. Anything else is the game moving a
 * player who has not gone anywhere (the owner's rule of 18 November 2026, AGENTS.md; #945: a
 * jet at 200 m was parked on the ground by another player's slider).
 */
export function seatAfterRebuild(vehicle: Vehicle, terrain: RebuiltTerrain, entered: boolean, slot: number): void {
  if (entered) {
    const s = terrain.materializationPoint?.() ?? terrain.spawnPoint(slot)
    vehicle.teleport(reseatPosition(s.position, terrain, vehicle.restHeight()), s.heading)
    return
  }
  // In a Zorb the ball stands on the ground, whichever way the vehicle inside is turned.
  const zorbed = vehicle.zorb.active
  const lift = reseatLift(
    vehicle.body.translation(), zorbed ? { x: 0, y: 0, z: 0, w: 1 } : vehicle.body.rotation(),
    terrain, zorbed ? vehicle.bottomOffset : vehicle.restHeight(),
  )
  if (lift > 0) vehicle.liftBy(lift)
  // A parked vehicle is asleep in the physics. Ground that dropped away under it must wake it,
  // or it would hang in the air where the ground used to be.
  else vehicle.body.wakeUp()
  terrain.afterRockRebuild?.(vehicle.body, () => clearRebuiltRock(vehicle, terrain))
}
