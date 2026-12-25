/**
 * Who is in the world: the vehicles of this player and of every other person in the room, as
 * every client already knows them. Anything that wants to treat all players alike (an animal
 * choosing whom to notice) reads this one list, so every client makes the same choice from the
 * same people. Bots are not people.
 */
export interface WorldPerson {
  id: number
  x: number
  y: number
  z: number
  /** Linear velocity (m/s) from the physics body when available. */
  vx?: number
  vy?: number
  vz?: number
  /** Approximate horizontal envelope radius of the vehicle (m), including an active Zorb. */
  radius?: number
  /** Radius of its solid hull seen from above (`Vehicle.hullPlanRadius`), or of an open Zorb round it (m). */
  hull?: number
  /** Half its width where it stands (m), over the outside of its wheels or track pods, or of its hull where it has none (`Vehicle.standingPlan`): what
   * an animal beside it has to be clear of. `radius` is only roughly that. 0 for one in an open Zorb, which is all ball. */
  beam?: number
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

let source: () => readonly WorldPerson[] = () => []

/** Called once at start-up by whoever knows the vehicles and the room. */
export function setWorldPeople(list: () => readonly WorldPerson[]): void { source = list }

export function worldPeople(): readonly WorldPerson[] { return source() }

let vehicles: () => readonly WorldPerson[] = () => []

/** Every vehicle in the world, whoever or whatever drives it: people's, and bots'. */
export function setWorldVehicles(list: () => readonly WorldPerson[]): void { vehicles = list }

export function worldVehicles(): readonly WorldPerson[] { return vehicles() }

/**
 * What a vehicle told the room of itself: where it was, metres, how fast it was going, metres a second, and the room time at which it
 * was so. Everybody there gets the same numbers in the same order, one a moment after another, and the driver's own screen hears
 * them as they are sent, rounded alike. What is reckoned from these alone comes out the same for all.
 */
export interface VehicleState {
  id: number
  t: number
  p: readonly [number, number, number]
  v: readonly [number, number, number]
}

const listeners = new Set<(state: VehicleState) => void>()

/** Hear what every vehicle in the room says of itself, ours included. Returns how to stop. */
export function onVehicleState(listener: (state: VehicleState) => void): () => void { listeners.add(listener); return () => { listeners.delete(listener) } }

/** Whether anybody is listening. */
export const vehicleStatesHeard = () => listeners.size > 0

export function tellVehicleState(state: VehicleState): void { for (const listener of listeners) listener(state) }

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
