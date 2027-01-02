/**
 * Who is in the world: the vehicles of this player and of every other person in the room, as
 * every client already knows them. Anything that wants to treat all players alike (an animal
 * choosing whom to notice) reads this one list in canonical ascending room-id order, so every
 * client makes the same choice from the same people. Bots are not people.
 */
export interface WorldPerson {
  id: number
  /** True on this client's own entry, regardless of where canonical id sorting places it. */
  local?: boolean
  /** Local cues for proposing a shared wildlife encounter. */
  honked?: boolean
  headlights?: boolean
  /** A local visit takes the kind once. Network visits use the room's record. */
  vehicle?: import('../../shared/protocol').WireVehicleKind
  x: number
  y: number
  z: number
  /** Linear velocity (m/s) from the physics body when available. */
  vx?: number
  vy?: number
  vz?: number
  /** Approximate horizontal envelope radius of the vehicle (m), including an active Zorb. */
  radius?: number
  /** A driver, Daydream or a bot asking to steer or pull away, even from rest. */
  driving?: boolean
  /** Solid chassis for close contact. A vehicle in a Zorb keeps its spherical shield instead. */
  chassis?: import('@dimforge/rapier3d-compat').RigidBody
  /** Radius of its solid hull seen from above (`Vehicle.hullPlanRadius`), or of an open Zorb round it (m). */
  hull?: number
  /** Half its width over the hull, wheels and track pods (m). Zero in a Zorb, where only the ball counts. */
  beam?: number
  /** Front and rear extents from the body centre in metres. */
  nose?: number
  tail?: number
  /** Height below the body centre to the ground and above it to the roof, in metres. */
  under?: number
  top?: number
  /** And half its length (m), by whichever end is further from its middle, of its wheels or its hull. 0 for one in an open Zorb. */
  long?: number
  /** The way its vehicle faces, radians about +Y with 0 facing -Z (a spawn heading), when known. */
  heading?: number
}

/**
 * Neutral physics bounce callback registered by whoever owns the vehicle bodies (`main.ts`).
 * Wildlife calls this to deflect a locally simulated vehicle off a planetary protective shield
 * without importing Rapier or Vehicle classes. Returns true when a real body received the bounce.
 */
export type VehicleDeflector = (
  id: number,
  vx: number, vy: number, vz: number,
  wx: number, wy: number, wz: number,
) => boolean

/**
 * Sort `list` in place by ascending room `id` using stable insertion sort.
 * O(n) when already ordered and allocates nothing.
 */
export function sortByIdInPlace<T extends { id: number }>(list: T[]): T[] {
  for (let i = 1; i < list.length; i++) {
    const item = list[i]
    const id = item.id
    let j = i - 1
    while (j >= 0 && list[j].id > id) {
      list[j + 1] = list[j]
      j--
    }
    list[j + 1] = item
  }
  return list
}

const sortedPeople: WorldPerson[] = []
const sortedVehicles: WorldPerson[] = []

function canonicalOrder(list: readonly WorldPerson[], scratch: WorldPerson[]): readonly WorldPerson[] {
  const n = list.length
  if (n <= 1) return list
  let ordered = true
  for (let i = 1; i < n; i++) {
    if (list[i - 1].id > list[i].id) { ordered = false; break }
  }
  if (ordered) return list
  for (let i = 0; i < n; i++) scratch[i] = list[i]
  scratch.length = n
  return sortByIdInPlace(scratch)
}

let source: () => readonly WorldPerson[] = () => []

/** Called once at start-up by whoever knows the vehicles and the room. */
export function setWorldPeople(list: () => readonly WorldPerson[]): void { source = list }

/** Every human player in the world in canonical ascending room-id order. */
export function worldPeople(): readonly WorldPerson[] { return canonicalOrder(source(), sortedPeople) }

/**
 * The local player's entry from `people` (defaults to `worldPeople()`), regardless of where
 * canonical id ordering placed it. Falls back to `people[0]` when a single-player test stub
 * omits the `local` flag.
 */
export function localPerson(people: readonly WorldPerson[] = worldPeople()): WorldPerson | undefined {
  for (let i = 0; i < people.length; i++) if (people[i].local) return people[i]
  return people[0]
}

let vehicles: () => readonly WorldPerson[] = () => []

/** Every vehicle in the world, whoever or whatever drives it: people's, and bots'. */
export function setWorldVehicles(list: () => readonly WorldPerson[]): void { vehicles = list }

/** Every vehicle in the world (players and bots) in canonical ascending room-id order. */
export function worldVehicles(): readonly WorldPerson[] { return canonicalOrder(vehicles(), sortedVehicles) }

let deflector: VehicleDeflector = () => false

/** Register the bounce handler that applies bounded elastic deflections to local vehicles. */
export function setVehicleDeflector(fn: VehicleDeflector): void { deflector = fn }

/** Deflect a vehicle off a planetary wildlife shield. No-op when no local physics handler is bound. */
export function deflectVehicle(
  id: number,
  vx: number, vy: number, vz: number,
  wx: number, wy: number, wz: number,
): boolean {
  return deflector(id, vx, vy, vz, wx, wy, wz)
}
