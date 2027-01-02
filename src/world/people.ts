/**
 * Who is in the world: the vehicles of this player and of every other person in the room, as
 * every client already knows them. Anything that wants to treat all players alike (an animal
 * choosing whom to notice) reads this one list, so every client makes the same choice from the
 * same people. Bots are not people.
 */
export interface WorldPerson {
  id: number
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
 * Every game lists its own player first. Copy the entries into `into` in ascending room id, so an
 * animal that makes room for one car and then the next ends up in the same place on every screen
 * (#2056). `into` is reused: nothing is allocated unless the list grows.
 */
function byRoomId(list: readonly WorldPerson[], into: WorldPerson[]): readonly WorldPerson[] {
  for (let n = 0; n < list.length; n++) {
    const entry = list[n]
    let i = n
    for (; i > 0 && into[i - 1].id > entry.id; i--) into[i] = into[i - 1]
    into[i] = entry
  }
  if (into.length > list.length) into.length = list.length
  return into
}

let source: () => readonly WorldPerson[] = () => []
const people: WorldPerson[] = []

/** Called once at start-up by whoever knows the vehicles and the room. The player at this screen comes first. */
export function setWorldPeople(list: () => readonly WorldPerson[]): void { source = list }

/** Everybody in the world in ascending room id. The first is not the player at this screen: see `ownPerson`. */
export function worldPeople(): readonly WorldPerson[] { return byRoomId(source(), people) }

/** The player at this screen. */
export function ownPerson(): WorldPerson | undefined { return source()[0] }

let traffic: () => readonly WorldPerson[] = () => []
const vehicles: WorldPerson[] = []

/** Every vehicle in the world, whoever or whatever drives it: people's, and bots'. */
export function setWorldVehicles(list: () => readonly WorldPerson[]): void { traffic = list }

/** Every vehicle in the world in ascending room id. */
export function worldVehicles(): readonly WorldPerson[] { return byRoomId(traffic(), vehicles) }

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
