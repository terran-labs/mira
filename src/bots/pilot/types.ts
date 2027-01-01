/**
 * Contracts between the three layers of a self-driving vehicle.
 *
 *   mind       decides what to do next (explore, cruise a road, chase, play) and picks a place
 *   navigator  turns "get from here to there" into a route this kind of vehicle can travel
 *   pilot      turns "head for this point at this speed" into the vehicle's own controls
 *
 * Bots and the Daydream autopilot (the player's own vehicle driving itself) share all three.
 * Nothing here knows about a particular vehicle; a pilot only ever writes an `InputState`,
 * exactly what a keyboard, a touch stick or the network would write.
 */
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'

/** A place on the map. `y` is a surface height when known (roads carry it). */
export interface NavPoint { x: number; z: number; y?: number }

/** What one kind of vehicle can cross. The navigator plans against this. */
export interface NavProfile {
  /**
   * Steepest grade it can climb, rise over run (0.5 is about 27 degrees). Descents and
   * traverses are allowed up to 1.5 times this. Ignored when `flies`.
   */
  maxGrade: number
  /**
   * 'blocked': liquid is impassable (wheels, tracks). 'surface': it rides on top of water and
   * lava (hovercraft). 'ignored': it is far above it (aircraft).
   */
  liquid: 'blocked' | 'surface' | 'ignored'
  /** True for aircraft: straight lines are fine, the route only has to clear the terrain. */
  flies: boolean
  /** Cost multiplier for travelling on a road, 0..1. 0.35 strongly prefers roads; 1 ignores them. */
  roadCost: number
  /** Metres above the surface an aircraft cruises at. Ignored unless `flies`. */
  cruiseAltitude: number
  /**
   * Horizontal deceleration this pilot plans its stops with, m/s^2. When set, a hold's approach
   * is slowed to a stop at the hold rather than run in at cruise speed (Mind). Left unset, the
   * vehicle approaches a hold as it always has.
   */
  stopAccel?: number
}

/** A planned route. `points[0]` is near the start; the last point is the goal or as near as it got. */
export interface Route {
  points: NavPoint[]
  /** Sum of step costs, in metres of flat ground equivalent. */
  cost: number
  /** False when the goal was unreachable and the route ends at the closest reachable place. */
  reached: boolean
}

/** Plans a route for one profile. Returns null only when the start itself is unusable. */
export type RoutePlan = Generator<void, Route | null, void>

export interface Navigator {
  /** Live navigators queue work for the next rendered frame. */
  plan?(from: NavPoint, to: NavPoint, profile: NavProfile): RoutePlan
  route(from: NavPoint, to: NavPoint, profile: NavProfile): Route | null
  /**
   * True when this profile may stand at (x, z): inside the world, dry enough, not a cliff, clear of what is
   * built. `from`: where the asker is. One that stands on a deck itself may go outwards, or it could never leave.
   */
  passable(x: number, z: number, profile: NavProfile, from?: NavPoint): boolean
  /** Forget everything cached. Call after the terrain regenerates. */
  invalidate(): void
}

/** Snapshot of the vehicle's rigid-body pose already read this step by Mind, avoiding duplicate Rapier FFI calls in pilots. */
export interface PilotPose {
  pos: { x: number; y: number; z: number }
  linvel: { x: number; y: number; z: number }
  rot: { x: number; y: number; z: number; w: number }
}

/** A live animal and its horizontal clearance from the craft's centre. Coordinates use the goal's wrapped image. */
export interface SwimTarget {
  animalX: number
  animalZ: number
  clearance: number
  /** A live tow owns motion while the craft is tethered to the animal. */
  tethered?: boolean
}

/** Something standing on the ground, to an aircraft (`DriveGoal.standing`). `far`: big enough to begin the climb for from far off. */
export interface StandingThing { x: number; z: number; r: number; topY: number; far: boolean }

/** What the mind asks of the pilot each physics step. */
export interface DriveGoal {
  /** The point to head for now (already a look-ahead point on the route, not the far goal). */
  x: number
  z: number
  /** Ground speed to hold, m/s. The pilot slows further for corners by itself. */
  speed: number
  /** Aircraft only: metres above the surface (ground or liquid) to hold. */
  altitude?: number
  /** When set, come to rest within this many metres of the point instead of driving through. */
  stopWithin?: number
  /**
   * The ground behind is not safe to back onto (water, a drop, the world's edge). A pilot that
   * would reverse out of trouble must find another way: the mind can see behind, it cannot.
   */
  noReverse?: boolean
  /**
   * Ask a ground pilot to back away immediately (for example, nosed against a tree trunk or
   * boxed in ahead) instead of waiting for the 1.5 s progress check. Ignored when `noReverse` is set.
   */
  reverse?: boolean
  /** Ask for the vehicle's special mode (buggy wings, jet forward flight) where the pilot supports it. */
  special?: boolean
  /** Aircraft only: hold winged forward flight through turns and passes (requires stopWithin undefined). */
  keepWings?: boolean
  /** Aircraft only: target world Y altitude for formation or flight matching (clamped above terrain floor). */
  targetAltitudeY?: number
  /**
   * Aircraft only, and only from a filmed timeline (bots/choreo.ts `clearance`, `floor`,
   * `fixedAltitude`, issue 535): how high to fly in place of the pilot's own terrain margin.
   * `ahead`: the pilot's scan of the ground ahead and to each side, `clearance` metres over it
   * instead of its usual 14 m or more. `below`: `clearance` metres over the ground or water
   * directly beneath only, with no scan ahead, no climb over a crest and no turn round a ridge.
   * Never set for a bot in play; a goal without it flies exactly as before.
   */
  heightRule?: { floor: 'ahead' | 'below'; clearance: number }
  /** Aircraft only: target horizontal airspeed in winged flight, m/s. */
  matchSpeed?: number
  /**
   * Aircraft only: a grappled vehicle hangs off this one (a player riding a bot jet's cord, a sky
   * tow hoist). The pilot keeps more clearance, plans a slower climb and flies slower.
   */
  tow?: boolean
  /** Fly at the requested altitude plus the full tow margin on a low pass. */
  lowPass?: boolean
  /** Aircraft only: nearby airborne vehicle positions to keep clear of in flight. */
  avoidPeers?: readonly { x: number; y: number; z: number }[]
  /**
   * Aircraft only: what stands on the ground near the way (space bases, arches, the monument), each a
   * disc `r` metres round and `topY` high. The pilot takes one for a hill of that height, and climbs
   * over it or turns round it as it does a hill (#1208).
   */
  standing?: readonly StandingThing[]
  /** Aircraft only: how far off the place it is really going to is, m. It climbs early for nothing that stands beyond. */
  placeAt?: number
  /** Aircraft only: it comes to rest at that place, so it need not clear what stands beyond at all. */
  rests?: boolean
  /**
   * Hovercraft only (issue 455): 'dive' goes under where the water is deep enough and stays there, holding
   * `subDepth`; 'breach' drives up through the surface at full thrust and lets go of the planes in the air.
   * The pilot alone toggles the craft's submarine latch, so a hint never desyncs it.
   */
  subMode?: 'dive' | 'breach'
  /** Hovercraft only: metres under the surface to cruise at with `subMode`, never nearer the bed than the pilot's clearance. */
  subDepth?: number
  /** Hovercraft only: track a moving animal using x/z as its offset, speed as a cap and subDepth as trim. */
  swim?: SwimTarget
  /** Optional rigid-body pose snapshot from Mind to skip redundant WASM FFI reads inside the pilot. */
  pose?: PilotPose
}

/** What the pilot reports back, so the mind can replan or ask for a rescue. */
export interface PilotStatus {
  /** Seconds it has been trying and failing to make progress. 0 while moving. */
  stuckFor: number
  /** No wheel, track or hover cushion on the ground this step. */
  airborne: boolean
  /** Upside down or on its side. */
  flipped: boolean
}

/**
 * Drives one vehicle. One instance per vehicle; it may keep filter state between steps.
 * `drive` must fully define `input` every call (start from `emptyInput()` values), except
 * `special`, which is a latch: set it to the wanted state, never toggle it.
 */
export interface Pilot {
  readonly profile: NavProfile
  drive(goal: DriveGoal, input: InputState, dt: number): PilotStatus
  /** Clear filters and timers, after a teleport or when control is handed back. */
  reset(): void
}

export type PilotFactory = (vehicle: Vehicle, terrain: Terrain) => Pilot
