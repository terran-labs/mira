/**
 * World arch (#993): the shared contract between its parts.
 *
 * One great ring stands on each world. Through its opening the player sees another world as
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
 * the front of one arch is out at the back of the other, away from the landing. `archFacePose` gives
 * the face a driver is on and `archExitPose` the face they come out of; the crossing and the
 * far view use those two poses and nothing else, so what is seen is where the driver goes.
 */
import type { PortalPose, Vec3Tuple } from '../../gear/portal/portalMath'

export type { PortalPose, Vec3Tuple }

/**
 * Clear opening of the arch, metres: a circle of radius 14 whose centre stands 11 above the deck, cut
 * off level by the deck. So 28 across at its widest, 25 from deck to crown and 17.3 across at the deck.
 * The owner chose the shape on 24 December 2026: Alpine's ring landmark (the Oculus in
 * terrain/monumentShapes.ts, clear radius about 9 to 14), a little larger.
 * Every vehicle passes, and so does the default Zorb ball round a jet (radius about 5.95 m).
 */
export const ARCH_RING_RADIUS = 14
/** Height of the ring's centre above the deck, metres. */
export const ARCH_RING_CENTRE = 11
/** The opening's bounds. A pose's `p` is the middle of them, so the deck is always `p` less half the height. */
export const ARCH_OPENING_WIDTH = ARCH_RING_RADIUS * 2
export const ARCH_OPENING_HEIGHT = ARCH_RING_CENTRE + ARCH_RING_RADIUS
/** The ring's centre above the pose's `p`, metres: 1.5 below it. */
export const ARCH_RING_CENTRE_Y = ARCH_RING_CENTRE - ARCH_OPENING_HEIGHT / 2
/**
 * The band round the opening, metres: how far its outer edge stands from the ring's centre and how
 * deep it is front to back. For what has to know its bulk without building it, such as its shadow in
 * the far view; the stone (archShapes.ts) stays within them.
 */
export const ARCH_RING_OUTER_RADIUS = 18.2
export const ARCH_RING_DEPTH = 4
/** Half the opening's width where the deck cuts the circle, metres (8.66): what traffic has to drive through. */
export const ARCH_SILL_HALF_WIDTH = Math.sqrt(ARCH_RING_RADIUS * ARCH_RING_RADIUS - ARCH_RING_CENTRE * ARCH_RING_CENTRE)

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
 * How a ramp off the deck is laid, metres: its length, and its end's height over the deck, a little
 * under the ground there. `ground` is the ground's height over the deck so far out from the ramp's top.
 */
export function archRampRun(ground: (out: number) => number): { length: number; end: number } {
  let length = 5
  for (let i = 0; i < 4; i++) length = Math.max(5, Math.min(ARCH_RAMP_MAX_LENGTH, Math.abs(ground(length) - 0.35) / ARCH_RAMP_SLOPE))
  return { length, end: ground(length) - 0.35 }
}
/** How far past the deck a wet site's causeway runs at most, metres. */
const ARCH_CAUSEWAY_REACH = 140
/**
 * Where a wet site's causeway comes ashore, metres from the opening: the first place the ground is
 * within a metre of the deck, else as far as a causeway runs. There is one off each end, because a
 * driver leaves by the front and arrives by the back. `deck` is where that end's deck stops, `ground`
 * its height over the deck so far straight out. The one walk: the stone is built by it (archShapes.ts
 * `footing`), the far view draws by it (farMesh.ts) and the site search measures by it (archLayout.ts),
 * so the ground kept clear always reaches the stone's own foot.
 */
export function archShore(deck: number, ground: (out: number) => number): number {
  const last = deck + ARCH_CAUSEWAY_REACH
  for (let out = deck + 2; out <= last; out += 2) if (ground(out) > -1) return out
  return last
}
/** The foot of the ramp that causeway ends in, metres from the opening. */
export function archCausewayFoot(deck: number, ground: (out: number) => number): number {
  const shore = archShore(deck, ground)
  return shore + archRampRun(out => ground(shore + out)).length
}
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
 * The opening's outline at `x` metres from the centre line, as heights above the pose's `p`: the
 * circle's upper arc, and its lower arc where that is above the deck. The one outline: the stone
 * (archShapes.ts), the far view's sheet (farMesh.ts) and the crossing test (archCrossing.ts) all
 * read these, so the hole you see, the picture in it and the hole you fit through cannot drift apart.
 */
export function archOpeningOutlineTop(x: number): number {
  return ARCH_RING_CENTRE_Y + ringRise(x)
}
export function archOpeningOutlineBottom(x: number): number {
  return Math.max(-ARCH_OPENING_HEIGHT / 2, ARCH_RING_CENTRE_Y - ringRise(x))
}
function ringRise(x: number): number {
  return Math.sqrt(Math.max(0, ARCH_RING_RADIUS * ARCH_RING_RADIUS - x * x))
}

/** Metres of clear air between a point of the opening's plane (right, up from `p`) and the ring round it; negative in the ring. */
export function archRingGap(x: number, y: number): number {
  return ARCH_RING_RADIUS - Math.sqrt(x * x + (y - ARCH_RING_CENTRE_Y) * (y - ARCH_RING_CENTRE_Y))
}

/** Which of the three planned looks to build (owner card pending, docs/ART-STYLE.md). */
export type ArchLook = 0 | 1 | 2

/** A world an arch can show and lead to: a recipe (`shared/recipes.ts`) and its seed. */
export interface ArchDestination {
  readonly recipe: string
  readonly seed: number
  /** A public planet or private home's name, kept with its terrain seed. */
  readonly nameSeed?: number
  /** The public seat pictured, if the connection should ask to return to one. */
  readonly preferredRoom?: string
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
  /** True when the footing stands in liquid and the monolith needs its causeways. */
  readonly wet: boolean
  /** Wet sites only: how far in front of the opening and how far behind it the causeways' ramps have their feet, metres (`archCausewayFoot`). */
  readonly causeways?: { readonly front: number; readonly back: number }
}

/** The arch as seen from one side: the site's own pose from the front, turned about from the back. */
export function archFacePose(pose: PortalPose, front: boolean): PortalPose {
  return front ? pose : { p: pose.p, n: [-pose.n[0], -pose.n[1], -pose.n[2]], up: pose.up }
}

/**
 * The face of the far arch a driver comes out of, its `n` pointing the way they leave. In at the
 * front, out at the back: straight on, as through any door. The front must face the landing to be
 * seen from it, so what it looks out on is chance; the site search is free to pick the view behind.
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
