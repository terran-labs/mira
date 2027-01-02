/**
 * Rapier setup and the conventions every system shares.
 *
 * COORDINATES (read this before porting any Unity code)
 *  - World: right handed, +Y up, metres.
 *  - Vehicle local frame: +X right, +Y up, -Z forward (the Three.js convention).
 *  - Unity is left handed with +Z forward. To port a Unity local vector (x, y, z) use
 *    (x, y, -z). To port a Unity local torque or angular velocity (x, y, z) use (-x, -y, z).
 *    `unityVec` and `unityTorque` below do exactly that.
 *
 * TIME
 *  - Physics runs at a fixed 50 Hz (FIXED_DT), Unity's default, which the original Mars
 *    Explorer constants were tuned for. Never step with the frame delta.
 */
import RAPIER from '@dimforge/rapier3d-compat'

export { RAPIER }

// A floor can be a heightfield, a chunk cut around a cave mouth or an ice
// mesh. Mark the actual surfaces so a placement query still sees mesh walls.
const floors = new WeakSet<RAPIER.Collider>()

/** Only the running surface of a loop may support a wheel through vertical.
 * Its walls and the rest of the world keep the normal wall rejection. */
export const loopSurfaces = new WeakSet<RAPIER.Collider>()
/** Camera cue for the banked surface. Ordinary wall rejection still applies. */
export const bankedSurfaces = new WeakSet<RAPIER.Collider>()

export function markTerrainFloor(collider: RAPIER.Collider): RAPIER.Collider {
  floors.add(collider)
  return collider
}

export function isTerrainFloor(collider: RAPIER.Collider): boolean {
  return floors.has(collider)
}

export const FIXED_HZ = 50
export const FIXED_DT = 1 / FIXED_HZ

/** Collision group bits, one meaning each. `tests/core/collision-bits-1011.test.ts` lists them all, and those kept in other files. */
export const GROUP_TERRAIN = 0x0001
export const GROUP_VEHICLE = 0x0002
export const GROUP_LIQUID = 0x0004
export const GROUP_PROJECTILE = 0x0008
/** Base guard rails stop bodies and support climbing, but never wheels. */
export const GROUP_BASE_GUARD = 0x0010
/** A wheel, track, skirt or landing gear feeling for ground to stand on. Only ever a probe: no collider is one. */
export const GROUP_WHEEL = 0x0040
/** Extra membership on curved decks so a vehicle can probe for one without hitting the ground below. */
export const GROUP_RAMP = 0x0080
/** Someone on foot, beside being a vehicle like any other: what only they are stopped by filters for this. */
export const GROUP_WALKER = 0x0020
/** A vehicle nobody can touch yet (world/arch/unseenCars.ts): it stands on the ground, and nothing may filter for it. */
export const GROUP_PASSING = 0x0100
export const GROUP_ALL = 0xffff

/** Pack Rapier interaction groups: what I am, and what I interact with. */
export function groups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff)
}

export const RAMP_DECK_GROUPS = groups(GROUP_TERRAIN | GROUP_RAMP, GROUP_ALL)
export const RAMP_PROBE_GROUPS = groups(GROUP_WHEEL, GROUP_RAMP)

/**
 * Standing timber: a tree's trunk and its roots (issue 1011). Solid to every body and to every
 * other ray, and never ground to a wheel.
 *
 * A prop root leans from the trunk to the ground like a ramp. While a wheel took it for ground, a
 * Buggy holding its throttle against a mangrove drove up the root and stood on its tail. So a
 * ground probe (`WHEEL_GROUND_GROUPS` and its kin below) does not see timber, and the hull still
 * hits it: a root is a wall to the body and nothing to the tyres.
 *
 * Only what is created with this is skipped. Ground, rock, logs, decks, build pieces, mushrooms
 * and other vehicles accept every probe, as they always did.
 */
export const TIMBER_GROUPS = groups(GROUP_TERRAIN, GROUP_ALL & ~GROUP_WHEEL)

/** The bark of a stem that gives under a bumper: solid to someone on foot, and nothing to a vehicle or its wheels. */
export const WALKER_ONLY_GROUPS = groups(GROUP_TERRAIN, GROUP_WALKER)
/** What someone on foot casts to feel a wall ahead of them, timber and such bark with it. */
export const WALKER_WALL_GROUPS = groups(GROUP_WALKER, GROUP_TERRAIN)

/**
 * What a wheel, track, hover skirt or landing gear casts to find the ground under it. Every
 * vehicle's ground probe uses one of these three, so a new vehicle skips timber without knowing.
 */
export const WHEEL_GROUND_GROUPS = groups(GROUP_WHEEL, GROUP_TERRAIN | GROUP_VEHICLE)
/** Climbing tracks bite the same solids as suspension probes. */
export const WHEEL_CLIMB_GROUPS = WHEEL_GROUND_GROUPS
/** As `WHEEL_GROUND_GROUPS`, for a track that stands on anything solid at all. */
export const WHEEL_ANY_GROUPS = groups(GROUP_WHEEL, GROUP_ALL)

/** Unity local vector to our local frame. */
export function unityVec(x: number, y: number, z: number): { x: number; y: number; z: number } {
  return { x, y, z: -z }
}

/** Unity local torque or angular velocity to our local frame. */
export function unityTorque(x: number, y: number, z: number): { x: number; y: number; z: number } {
  return { x: -x, y: -y, z }
}

let ready: Promise<void> | null = null

/**
 * Load the Rapier WASM module once. A failed load is forgotten, so the next call tries again
 * (physicsGate.ts): Rapier keeps nothing from a failed initialisation.
 */
export function initPhysics(): Promise<void> {
  if (!ready) ready = RAPIER.init().catch(error => {
    ready = null
    throw error
  })
  return ready
}

export function createWorld(gravityY: number): RAPIER.World {
  const g = Number.isFinite(gravityY) ? gravityY : 9.81
  const world = new RAPIER.World({ x: 0, y: -g, z: 0 })
  world.timestep = FIXED_DT
  return world
}
