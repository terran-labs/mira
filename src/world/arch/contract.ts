/**
 * World arch (#993): the shared contract between its parts.
 *
 * One monolith arch stands on each world. Through its opening the player sees another world as
 * it really is, and driving through carries the vehicle there with its speed. This file holds
 * only types and constants so the parts (placement, the monolith, the far view, the crossing)
 * can be built apart and joined in `WorldArch.ts`. No three.js imports: it also runs in tests,
 * workers and the room server.
 *
 * Frame convention, the same as the gateway gun's (`src/gear/portal/portalMath.ts`): `p` is the
 * centre of the opening, `n` is the unit normal pointing OUT of the front face (the side toward
 * the landing, which a new arrival approaches from), `up` is the opening's up.
 *
 * The arch is a door in a wall, open both ways, and a driver goes straight on through it: in at
 * the front of one arch is out at the back of the other, heading inland. `archFacePose` gives
 * the face a driver is on and `archExitPose` the face they come out of; the crossing and the
 * far view use those two poses and nothing else, so what is seen is where the driver goes.
 */
import type { PortalPose, Vec3Tuple } from '../../gear/portal/portalMath'

export type { PortalPose, Vec3Tuple }

/** Clear opening of the arch, metres: 14 wide to a springing at 6, then a half circle to a 13 m crown.
 * Every vehicle passes, and so does the default Zorb ball round a jet (radius about 5.95 m) with a metre
 * of air. A ball enlarged past radius 6.5 m does not fit and meets the stone. */
export const ARCH_OPENING_WIDTH = 14
export const ARCH_OPENING_HEIGHT = 13

/**
 * The footing every look stands on, metres. The one copy: the stone (archShapes.ts) builds it and
 * the site search (archLayout.ts, which also runs in the far world's worker) measures ground for it.
 * The level deck is this wide either side of the centre line, runs this far in front of the opening
 * (the forecourt) and this far behind it.
 */
export const ARCH_DECK_HALF_WIDTH = 16.5
export const ARCH_DECK_FRONT = 15
export const ARCH_DECK_BACK = 7
/** The steepest a ramp off the deck is laid (about 11 degrees) and the longest it runs: it meets
 * ground at most slope times length, 9 m, below or above the deck. */
export const ARCH_RAMP_SLOPE = 0.2
export const ARCH_RAMP_MAX_LENGTH = 45
/**
 * The footing's terraces, metres: no wall of it stands taller than this clear of what is below, and
 * each lower terrace is this much wider all round. The stone builds them and the site search keeps
 * their ground clear.
 */
export const ARCH_TERRACE_WALL = 4
export const ARCH_TERRACE_TREAD = 4
/** How many equal lifts a footing stands in where the ground falls `fall` metres below its deck. A wet one never steps. */
export function archTerraceLifts(fall: number, wet: boolean): number {
  return wet || !(fall > 0) ? 1 : Math.max(1, Math.ceil(fall / ARCH_TERRACE_WALL))
}

/**
 * Height of the opening's top edge above its centre at `x` metres from the centre line. The one
 * outline: the stone (archShapes.ts), the far view's sheet (farMesh.ts) and the crossing test
 * (archCrossing.ts) all read this, so the hole you see, the picture in it and the hole you fit
 * through cannot drift apart.
 */
export function archOpeningOutlineTop(x: number): number {
  const half = ARCH_OPENING_WIDTH / 2
  const u = Math.min(1, Math.abs(x) / half)
  return ARCH_OPENING_HEIGHT / 2 - half + half * Math.sqrt(1 - u * u)
}

/** Which of the three planned looks to build (owner card pending, docs/ART-STYLE.md). */
export type ArchLook = 0 | 1 | 2

/** A world an arch can show and lead to: a recipe (`shared/recipes.ts`) and its seed. */
export interface ArchDestination {
  readonly recipe: string
  readonly seed: number
  /** `world.spaceBases` of a private home world, read while the player stood in it. Unset: as a public world is played. */
  readonly spaceBases?: number
}

/**
 * Where a world's arch stands. Pure function of the world: the same recipe and seed give the
 * same pose on every client and the server, with no message needed to agree on it.
 */
export interface ArchSite {
  /** Centre of the opening, world metres, canonical (inside the wrap tile). */
  readonly pose: PortalPose
  /** Ground height under the sill, metres. The plinth fills from here up to the opening's foot. */
  readonly groundY: number
  /** True when the footing stands in liquid and the monolith needs its causeway. */
  readonly wet: boolean
}

/** The arch as seen from one side: the site's own pose from the front, turned about from the back. */
export function archFacePose(pose: PortalPose, front: boolean): PortalPose {
  return front ? pose : { p: pose.p, n: [-pose.n[0], -pose.n[1], -pose.n[2]], up: pose.up }
}

/**
 * The face of the far arch a driver comes out of, its `n` pointing the way they leave. In at the
 * front, out at the back: landings stand near the rim and face inland, so the front looks out
 * over the rim at almost nothing (24 December 2026: outlook 0 to 0.4 at every site measured but Alpine, 0.9) and
 * the back looks at the country an arrival is meant to see.
 */
export function archExitPose(far: PortalPose, enteredFront: boolean): PortalPose {
  return archFacePose(far, !enteredFront)
}

/** The two floor plates that step the destination, in the arch's own frame (right, up, n), metres. */
export interface ArchStepPlate {
  readonly dir: -1 | 1
  readonly centre: Vec3Tuple
  readonly radius: number
}

/** How the far view is produced, set per quality level by the `arch.farView` preset row. */
export const FAR_VIEW_PAINTED = 0
export const FAR_VIEW_LOW_RATE = 1
export const FAR_VIEW_LIVE = 2
export type FarViewTier = typeof FAR_VIEW_PAINTED | typeof FAR_VIEW_LOW_RATE | typeof FAR_VIEW_LIVE

/** A vehicle's motion expressed in an arch's frame, carried across a change of world. */
export interface ArchCarry {
  /** Offset from the opening's centre in (right, up, n), metres. */
  readonly offset: Vec3Tuple
  /** Linear and angular velocity in (right, up, n). */
  readonly linvel: Vec3Tuple
  readonly angvel: Vec3Tuple
  /** Orientation relative to the arch's frame. */
  readonly rot: { x: number; y: number; z: number; w: number }
}
