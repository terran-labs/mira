/**
 * Glacial's Yeti family (#1012) as clients of the ground animal system (`world/creatures`). The
 * owner, 24 December 2026: "We should have an adorable, fairly large family of Yeti-like creatures
 * on the glacial world."
 *
 * A Yeti walks on two legs through the same planner and footfall code as the deer walk on four:
 * `plan.ts` and `pose.ts` take any number of legs. Lengths are metres at unit scale, which is a
 * grown adult about 2.6 m tall, in the body frame: +X forward, +Y up from the ground, +Z right.
 * Legs are listed right, then left.
 *
 * Both legs hang from one hip line under the body, so the trunk takes no pitch from the slope it
 * stands on and stays upright (`settlePose` reads pitch from fore against hind, and there is no
 * fore). It rolls with the ground from side to side as any animal does.
 *
 * There is no fast gait. An adult's `fast` is its walk, so no stretch of ground and nothing a
 * player does can make one run (owner, 18 December 2026: "Animals should never show fear"). The
 * young have shorter legs, and the planner makes a follower match its leader's speed: their `fast`
 * is a quick toddle, still a walk with a foot always down, never a bound.
 */
import type { GaitSpec, GroupSpec, LegSpec, MemberSpec, SpeciesSpec } from '../plan'
import { YETI_WALKERS } from '../../../../shared/creatureEvents'

// Plantigrade: thigh, shin, then a short heel block where a deer has its cannon. The pivot sits
// inside the pelvis, a hand above the bottom of the trunk.
const leg = { hipX: 0, hipY: 1.05, upper: .47, lower: .43, cannon: .12, ankle: .1, footX: .05, fore: false }
const legs: readonly LegSpec[] = [{ ...leg, hipZ: .23, footZ: .27 }, { ...leg, hipZ: -.23, footZ: -.27 }]

/** A heavy, unhurried step: each foot down for most of the stride, the weight rolling over it. */
const stroll: GaitSpec = { phases: [0, .5], duty: .64, stride: 1.3, speed: .95, lift: .13, bob: .028, bobRate: 2, rock: 0, ramp: 1.4 }
/** A young one keeping up: quicker, shorter steps. A foot is always on the snow. */
const toddle: GaitSpec = { phases: [0, .5], duty: .58, stride: 1.55, speed: 2.5, lift: .16, bob: .04, bobRate: 2, rock: 0, ramp: .9 }
/** An adolescent's is between the two. */
const lope: GaitSpec = { phases: [0, .5], duty: .6, stride: 1.45, speed: 1.5, lift: .14, bob: .032, bobRate: 2, rock: 0, ramp: 1.1 }

/** `hurryOver` is beyond any path, so the leader never chooses its fast gait; and that is its walk anyway. */
export const YETI: SpeciesSpec = { legs, radius: .6, walk: stroll, fast: stroll, turnRadius: 1.3, hurryOver: Infinity }
export const YETI_ADOLESCENT: SpeciesSpec = { ...YETI, fast: lope, turnRadius: 1.2 }
export const YETI_YOUNG: SpeciesSpec = { ...YETI, radius: .7, fast: toddle, turnRadius: 1.1 }

export type YetiAge = 'elder' | 'adult' | 'adolescent' | 'young'

export interface YetiMember {
  age: YetiAge
  name: string
  /** Sculpt seed, so each has its own face and coat. */
  salt: number
  spec: MemberSpec
  /** Carries the smallest young on its shoulders between places. */
  carries?: boolean
}

const member = (age: YetiAge, name: string, salt: number, species: SpeciesSpec, scale: number, lag: number, side: number, carries = false): YetiMember =>
  ({ age, name, salt, spec: { species, scale, lag, side }, carries })

/**
 * The family in its order of march: an elder leads, the young walk in the middle with grown ones
 * ahead and behind, and the other elder comes last. `side` is where each stands at a place, metres
 * to the leader's right, so they gather in a loose knot and not a queue.
 */
export const YETI_FAMILY: readonly YetiMember[] = [
  member('elder', 'Yeti elder', 0x1e1d3, YETI, .93, 0, 0),
  member('adult', 'Yeti', 0x2a7f1, YETI, 1, 2.6, 1.3),
  member('adolescent', 'Young Yeti', 0x35c09, YETI_ADOLESCENT, .7, 5, -1.2),
  member('young', 'Yeti child', 0x41b6d, YETI_YOUNG, .44, 7, .7),
  member('adult', 'Yeti carrying its child', 0x5d2a7, YETI, .97, 9, -1.9, true),
  member('young', 'Small Yeti child', 0x6934b, YETI_YOUNG, .4, 11.2, 1.9),
  member('adolescent', 'Young Yeti', 0x7f8e5, YETI_ADOLESCENT, .74, 13.2, -.6),
  member('adult', 'Yeti', 0x8c411, YETI, 1.02, 15.6, 2.7),
  member('adult', 'Yeti', 0x9a6d3, YETI, .98, 18, -2.7),
  member('elder', 'Old Yeti', 0xab057, YETI, .9, 20.6, .3),
]
if (YETI_FAMILY.length !== YETI_WALKERS) throw new Error('The Yeti family and its room record shape disagree')

/** The smallest of all, carried between places and set down at each. It has no round of its own. */
// A wide stance leaves room for the carrier's neck. The longer folded legs
// still have these same lengths when the little one is standing in the snow.
const riderLegs = legs.map(l => ({ ...l, hipZ: Math.sign(l.hipZ) * .29, upper: .57, lower: .51, cannon: .14 }))
export const YETI_RIDER = {
  name: 'Yeti baby', salt: 0xb71e9, scale: .37, species: { ...YETI_YOUNG, legs: riderLegs },
} as const

/** The steepest ground the family walks, rise over run: about 17 degrees. */
export const YETI_MAX_SLOPE = .3
/** The widest its home range is, metres from the middle. */
export const YETI_HOME_RADIUS = 58

/** The family's group at a home. `linger` scales how long it stays at each place. */
export function yetiGroup(home: { x: number; z: number }, linger: number): GroupSpec {
  return {
    id: 60,
    home: { x: home.x, z: home.z, radius: YETI_HOME_RADIUS },
    members: YETI_FAMILY.map(m => m.spec),
    stops: 4,
    drinks: false,
    linger: [45 * linger, 95 * linger],
    // No coarser: the planner lets a smoothed path cross a cell's width of blocked ground, and on
    // a 1.2 m grid that let these animals through anything, each other included (#1012).
    cell: .75,
    // Ten in a file: each walks round whoever is standing, or they pass through one another.
    courteous: true,
    // Room to walk out between two who are standing, and to sit down without sitting on anyone.
    spread: 1.1,
    reach: 44,
    maxSlope: YETI_MAX_SLOPE,
  }
}
