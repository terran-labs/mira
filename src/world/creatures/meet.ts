/**
 * Meet an animal: `?meet=goat` starts a visit beside one (#1065).
 *
 * An animal on a two kilometre world is hard to find, and whoever is judging one wants to be
 * standing next to it. The link changes one thing: where the first start of the visit is. In
 * place of the pad the vehicle starts on open ground beside the animal, with the animal plain in
 * the first picture: left of the vehicle, large, and with nothing before it (`meetFind`). After
 * that it does nothing: the game never moves a player for where they are, and a rebuild, another
 * world or a reload without the link behaves as it always has. The animals treat this player as
 * they treat anyone.
 *
 * No place is written down here. Each family in `cast.ts` answers "where is one of you at this
 * room time" from the plan it already follows (`CastMember.whereabouts`), so the answer is the
 * same for everyone in the room and moves with the animal.
 */
import type { CrownsNear } from '../terrain/canopyCover'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { wrapCoord } from '../../../shared/wrap'
import type { MeetPose } from '../Terrain'
import type { CreaturePlan } from './plan'
import { creaturePose, newCreaturePose, type CreatureGround } from './pose'

/** Where one animal is, and the way it faces: a unit vector over the ground. */
export interface Whereabouts {
  x: number; y: number; z: number
  hx: number; hz: number
  /** It lives in the water: the visit starts on the water, in a vehicle that floats. */
  afloat?: boolean
  /**
   * The nearest a start should be, metres, when 6 m is not it: nearer for a small animal
   * (`MEET_SMALL`), further for a big one (`MEET_BIG`), or the room a big swimmer wants.
   */
  keep?: number
  /**
   * The furthest the first search looks, metres, when the family has its own band: 12 to 18 m
   * from the place a dolphin leaps, 25 to 40 from a great whale at its breath.
   */
  reach?: number
  /** Where the others of its herd are: no start is put within 5 m of one. */
  herd?: readonly { x: number; z: number }[]
  /**
   * Where it will be about ten seconds on (`MEET_LATER`), when whoever opened the link first sees
   * it: the start is chosen beside that place, and out of the way between here and there.
   */
  later?: { x: number; y: number; z: number }
  /**
   * Where it will be `MEET_STAY` seconds after that, when it is walking: six seconds into the visit
   * and a little more. A start is chosen so it is still in the picture there, and out of its way.
   */
  after?: { x: number; y: number; z: number }
  /** What the place is, when it is not simply where the animal stands now: for the console line. */
  note?: string
  /**
   * How tall it stands, metres, feet to head. An animal that says so is met for the picture: near
   * enough to be a tenth of its height (`MEET_SHARE`), never nearer than `keep`. One that does not
   * is met from its band of distances, as a swimmer is.
   */
  tall?: number
  /** The ground its family goes about on: no start is put on it. The owl flew under a car that stood between her mounds. */
  home?: { x: number; z: number; r: number }
  /** The way it can be seen from, along the ground, for one that clings to a leaf or a wall: the lens and the vehicle stand on that side. */
  faces?: { x: number; z: number }
  /**
   * Seconds from the asked time until it is best looked at first: the owl just down on a mound, the chipmunk standing where the grass
   * is short. 0 is now. Worked out only when asked. The arrival stays covered until then (`MEET_MOMENT_MOST` at the longest); the animal keeps its own round.
   */
  moment?(): number
  /** It turns its head to a parked vehicle by more than 60 degrees (`MEET`): met with the lens on the vehicle's side of it (`meetWatch`). */
  watches?: boolean
}

/**
 * Every animal the link accepts: the family in `cast.ts` that answers for it, and one world
 * where it surely lives, for the laboratory's and the preview page's "Meet in the world" links.
 * `afloat` marks the ones met on the water: a link that names no vehicle is given one that floats.
 * The animals of the hot vents are scenery of the sea bed and belong to no family: the terrain
 * answers for them (`at: 'vent'`), with a start on the surface straight above the first vent.
 * This is the one table. A new animal adds its line here and its answer in its family.
 */
export const MEET = {
  goat: { family: 'alpine-valley-fauna', planet: 'alpine', seed: 894493, tall: 'rig', watches: true },
  deer: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), tall: 'rig', watches: true },
  cottontail: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), tall: .268, watches: true, waits: 'The cottontail is about to stop' },
  chipmunk: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), tall: .117, watches: true, waits: 'The chipmunk is about to stop' },
  // 0.45 m calm on the bank, sole to crown without ears or paddle (its builder, 24 December 2026; drawn at scale 1).
  beaver: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), tall: .45, watches: true, waits: 'The beaver is about to stop' },
  otter: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), afloat: true },
  'pond-turtle': { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), afloat: true },
  loon: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine'), afloat: true },
  yeti: { family: 'glacial-residents', planet: 'ice', seed: canonicalSeed('ice'), tall: 'rig', watches: true },
  'polar-bear': { family: 'glacial-residents', planet: 'ice', seed: canonicalSeed('ice'), tall: 'rig', watches: true },
  dolphin: { family: 'tropic-sea', planet: 'archipelago', seed: canonicalSeed('archipelago'), afloat: true },
  turtle: { family: 'tropic-sea', planet: 'archipelago', seed: canonicalSeed('archipelago'), afloat: true },
  penguin: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice'), tall: .678, watches: true },
  seal: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice'), tall: .765, watches: false },
  'arctic-fox': { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice'), tall: .399, watches: true },
  narwhal: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice'), afloat: true },
  'sand-grazer': { family: 'desert-sea', planet: 'desert', seed: canonicalSeed('desert'), afloat: true },
  'sand-ray': { family: 'desert-sea', planet: 'desert', seed: canonicalSeed('desert'), afloat: true },
  'mire-walker': { family: 'mire-sea', planet: 'swamp', seed: canonicalSeed('swamp'), afloat: true },
  'mud-hopper': { family: 'mire-sea', planet: 'swamp', seed: canonicalSeed('swamp'), tall: .0443, watches: false },
  'shell-drifter': { family: 'badlands-sea', planet: 'badlands', seed: canonicalSeed('badlands'), afloat: true },
  'basalt-tortoise': { family: 'volcanic-cast', planet: 'volcanic', seed: canonicalSeed('volcanic'), tall: 1.088, watches: false },
  'cinder-moth': { family: 'volcanic-cast', planet: 'volcanic', seed: canonicalSeed('volcanic'), aloft: true },
  emberling: { family: 'obsidian-cast', planet: 'obsidian', seed: canonicalSeed('obsidian'), tall: .61, watches: false },
  glasswing: { family: 'obsidian-cast', planet: 'obsidian', seed: canonicalSeed('obsidian'), aloft: true },
  // The burrow town is dug on the Badlands only (drylandFauna/plan.ts); the desert has the fox and the jerboa.
  'prairie-dog': { family: 'drylands-cast', planet: 'badlands', seed: canonicalSeed('badlands'), tall: .346, watches: false },
  // 0.246 m from its feet to the top of its head, measured on the drawn owl (the lane lead, 24 December 2026).
  // Every other height here is the desert animals' builder's measure of the drawn animal standing calm, sole to crown without
  // ears, crests or tails, the median of 15 samples (laboratory base f2dbffd95, 24 December 2026). The seal's is its back and
  // the tortoise's its shell, the tallest of each. 'rig' is a family that reads the height from its skeleton (`planWhereabouts`).
  'burrowing-owl': { family: 'drylands-cast', planet: 'badlands', seed: canonicalSeed('badlands'), tall: .246, watches: true, waits: 'The owl is coming in to land' },
  'fennec-fox': { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert'), tall: .248, watches: false },
  jerboa: { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert'), tall: .115, watches: false },
  capybara: { family: 'mire-cast', planet: 'swamp', seed: canonicalSeed('swamp'), tall: .737, watches: false },
  heron: { family: 'mire-cast', planet: 'swamp', seed: canonicalSeed('swamp'), tall: 1.035, watches: false },
  'tree-frog': { family: 'mire-cast', planet: 'swamp', seed: canonicalSeed('swamp'), tall: .0455, watches: false },
  'black-bear': { family: 'alpine-big', planet: 'alpine', seed: canonicalSeed('alpine'), tall: 'rig', watches: true },
  elk: { family: 'alpine-big', planet: 'alpine', seed: canonicalSeed('alpine'), tall: 'rig', watches: false },
  'rust-tumbler': { family: 'ares-cast', planet: 'ares', seed: canonicalSeed('ares'), tall: .383, watches: true },
  'dust-skimmer': { family: 'ares-cast', planet: 'ares', seed: canonicalSeed('ares'), aloft: true },
  eagle: { family: 'alpine-sky', planet: 'alpine', seed: canonicalSeed('alpine'), aloft: true },
  hawk: { family: 'alpine-sky', planet: 'alpine', seed: canonicalSeed('alpine'), aloft: true },
  peregrine: { family: 'alpine-sky', planet: 'alpine', seed: canonicalSeed('alpine'), aloft: true },
  raven: { family: 'alpine-sky', planet: 'alpine', seed: canonicalSeed('alpine'), aloft: true },
  'vent-shrimp': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
  'tube-worm': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
  'lantern-minnow': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
} as const satisfies Record<string, {
  family?: string; at?: 'vent'; planet: string; seed: number; afloat?: boolean
  /** How tall it stands, metres, or 'rig' where its family reads that from its skeleton. Every animal of the land says one or the other. */
  tall?: number | 'rig'
  /** True for one that is met in the air or at its roost: a height does not frame it. */
  aloft?: boolean
  /**
   * True for one whose head is turned by more than 60 degrees by a vehicle parked at its meeting place, against where it would be with
   * nobody near, its neck and its body and another walk all counted. Measured over ten minutes, not chosen (preview build 1eb22d525,
   * 24 December 2026). Every animal of the land says true or false.
   */
  watches?: boolean
  /** What the arrival's status line says while a link waits for this animal's moment (`Whereabouts.moment`). */
  waits?: string
}>
export type MeetAnimal = keyof typeof MEET

/**
 * How tall an animal of the table stands, metres, where the table gives a measure. Without a height an animal is met at the
 * general distance, and a small one is a dot: the Badlands owl of preview round 21, 0.246 m tall, on the right-hand mound.
 * A measure here is taken before what a skeleton gives (`planWhereabouts`): a cottontail measures 0.268 m where its hips
 * give 0.154, and a chipmunk 0.117 where they give 0.067, since neither stands on straight legs.
 */
export const meetTall = (animal: string): number | undefined => {
  const tall = (MEET as Record<string, { tall?: number | 'rig' }>)[animal]?.tall
  return typeof tall === 'number' ? tall : undefined
}
/** Whether an animal of the table watches a vehicle that stands beside it (`Whereabouts.watches`). */
export const meetWatches = (animal: string): boolean => (MEET as Record<string, { watches?: boolean }>)[animal]?.watches === true
/** What the arrival says while it waits for an animal of the table, where that has a moment to wait for. */
export const meetWaits = (animal: string): string | undefined => (MEET as Record<string, { waits?: string }>)[animal]?.waits
export const MEET_ANIMALS = Object.keys(MEET) as MeetAnimal[]
/** The vehicle a link is given when it names an animal of the water and no vehicle of its own. */
export const MEET_BOAT = 'hovercraft'
export const meetAfloat = (name: string): boolean => (MEET as Record<string, { afloat?: boolean }>)[name]?.afloat === true
/** True for an animal of the hot vents, which the terrain answers for. */
export const meetAtVent = (name: string): boolean => (MEET as Record<string, { at?: string }>)[name]?.at === 'vent'
/**
 * Places the link also accepts that are not animals, such as an ice floe to land on. The terrain
 * answers for each by name at the top of its `meetStart`; none needs a family or a line in MEET.
 */
export const MEET_PLACES: readonly string[] = []

/** The link for an animal: what a laboratory stand or the preview page puts after the address. */
export const meetLink = (animal: MeetAnimal): string => `?planet=${MEET[animal].planet}&seed=${MEET[animal].seed}&meet=${animal}`

/** The animal or place a link names, or undefined when it names none we know. */
export function meetAnimal(raw: string | null | undefined): string | undefined {
  const name = raw?.trim().toLowerCase().replace(/[\s_]+/g, '-') ?? ''
  return (MEET_ANIMALS as readonly string[]).includes(name) || MEET_PLACES.includes(name) ? name : undefined
}

/** Where a member of a walking plan is at room time `t`: for any family that plans with `plan.ts`. */
export function planWhereabouts(plan: CreaturePlan | undefined, group: number, index: number, t: number,
  ground: CreatureGround): Whereabouts | undefined {
  const member = plan?.groups[group]?.members[index]
  if (!plan || !member) return undefined
  const legs = member.spec.species.legs, pose = newCreaturePose(legs.length)
  // Its height from its own skeleton: on four legs the head is carried a little above the
  // shoulder, on two the body stands on the hips. One with no legs says nothing.
  let hip = 0
  for (const leg of legs) hip = Math.max(hip, leg.hipY)
  const tall = hip > 0 ? hip * member.spec.scale * (legs.length > 2 ? 1.4 : 2) : undefined
  const herd: { x: number; z: number }[] = [], members = plan.groups[group].members
  for (let i = 0; i < members.length; i++) {
    if (i === index) continue
    creaturePose(plan, group, i, t, ground, pose)
    if (Number.isFinite(pose.x) && Number.isFinite(pose.z)) herd.push({ x: pose.x, z: pose.z })
  }
  creaturePose(plan, group, index, t, ground, pose)
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, herd, ...(tall ? { tall } : {}) }
}

/**
 * The longest an arrival stays covered for an animal's moment, seconds, from when the world is ready (`Whereabouts.moment`). Where no
 * good moment falls inside, it opens at the best there is: a longer wait reads as a broken link (the lane lead, 24 December 2026).
 */
export const MEET_MOMENT_MOST = 6
/** How long a small animal is to stay where it stands when it is first seen, at the least, and to have stood there, seconds. */
const MOMENT_STAYS = 2.5, MOMENT_SETTLED = .5
/** How far round it the plant cover is asked, metres; a later moment has to be barer by this much, and by this much more a second; sitting up counts for as much as this. */
const MOMENT_ROUND = .45, MOMENT_BARER = .06, MOMENT_WAIT = .01, MOMENT_SITS = .1

/**
 * Seconds from `t` until a small walking animal stands where it is seen best: settled, for a while yet, with the least plant cover
 * round it (`cover`, 0 bare to 1 a lush sward), and up on its haunches before down on all fours. 0 where it never settles in the time.
 * The lens never looks down into tall grass instead: from above, a chipmunk is a striped back (the lane lead, 24 December 2026).
 */
export function planMoment(plan: CreaturePlan, group: number, index: number, t: number, ground: CreatureGround,
  cover?: (x: number, z: number) => number): number {
  const member = plan.groups[group]?.members[index]
  if (!member) return 0
  const pose = newCreaturePose(member.spec.species.legs.length)
  let least = Infinity, best = 0
  for (let wait = 0; wait <= MEET_MOMENT_MOST; wait += .25) {
    creaturePose(plan, group, index, t + wait, ground, pose)
    if (pose.moving || pose.since < MOMENT_SETTLED || pose.until < MOMENT_STAYS || !Number.isFinite(pose.x + pose.z)) continue
    let thick = cover?.(pose.x, pose.z) ?? 0
    for (let i = 0; i < 6 && cover; i++) thick = Math.max(thick, cover(pose.x + MOMENT_ROUND * Math.cos(i * Math.PI / 3), pose.z + MOMENT_ROUND * Math.sin(i * Math.PI / 3)))
    const cost = thick + MOMENT_WAIT * wait - MOMENT_SITS * Math.max(pose.graze, pose.drink)
    if (cost < least - MOMENT_BARER) { least = cost; best = wait }
  }
  return best
}

/**
 * Where an animal is, from the pose its family holds for it: one worked out for the asked time,
 * or, in the families that pose every animal each frame, the one it was last drawn with.
 */
export function poseWhereabouts(pose: { x: number; y: number; z: number; hx?: number; hz?: number } | undefined): Whereabouts | undefined {
  if (!pose || !Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  const hx = pose.hx ?? 1, hz = pose.hz ?? 0
  return { x: pose.x, y: pose.y, z: pose.z, hx: Number.isFinite(hx) ? hx : 1, hz: Number.isFinite(hz) ? hz : 0 }
}

/**
 * Where a swimmer is, from the pose its family draws it with: for the families of the water.
 * A big swimmer is given room (`MEET_SWIMMER`); a small one says how near it may be met.
 */
export function swimWhereabouts(pose: { x: number; y: number; z: number; hx: number; hz: number }, keep = MEET_SWIMMER): Whereabouts | undefined {
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, afloat: true, keep }
}

/**
 * The searches for a start, in the order they are tried. `easy` is the places of `near` again, on
 * the ground `wide` takes: a deer's bank has no bench under 12 degrees, and from the nearest one,
 * 15 m off, the deer is a twentieth of the picture's height (the first run of the picture's test
 * on real Alpine ground, 24 December 2026: every start on three worlds of four was a wide one).
 */
export type MeetSearch = 'near' | 'easy' | 'wide' | 'flattest' | 'steepest'

/** A start beside an animal: a place, the height of the surface there, and a heading (radians about +Y, 0 faces -Z). */
export interface MeetSpot {
  x: number; y: number; z: number; heading: number
  /**
   * The line the chase camera is given, a heading as well: the vehicle's nose is turned off it
   * toward the animal, so the camera's line and the vehicle's are two things (`MEET_AT`).
   */
  look: number
  /**
   * How far behind the vehicle the camera stands for the first picture, metres: its own 9.25
   * where the vehicle can stand beside the animal, and longer where it cannot (`MEET_ARM_MOST`).
   */
  arm: number
  /**
   * How far the camera's line is tipped, radians: down when positive, and up, from lower on its
   * arm, when negative (`meetTip`). 0 is level.
   */
  tip: number
  /** Where the animal shows in the first picture: its share of the width from the left, and of the height it stands, when it says how tall it is. */
  at: number
  share?: number
  /** False when a trunk or a rock stands on the line from the camera to the animal, and no place of this search was free of one. */
  open: boolean
  /** True when the lens stands among a tree's boughs or looks through them, and no place of these searches was free of that. */
  crowned?: boolean
  /** Metres from the animal, and the search that found the place. */
  distance: number
  by: MeetSearch
  /** False when no place in reach had the animal in view, and this is the best of those that did not. */
  seen: boolean
  /** True when the animal stands in the shadow of the ground or of a tree (`meetShaded`). Left out where the world does not say where the sun is, or it is down. */
  shaded?: boolean
  /** True when it is walking and no place of the search kept it in the picture for the visit's first seconds (`Whereabouts.after`). */
  leaves?: boolean
  /** A lens of its own beside the animal, for one too small to show from behind the vehicle (`meetPortrait`). */
  pose?: MeetPose
  /**
   * On a screen held upright, for an animal that says how tall it is and is in view: true when its feet show under the top of
   * the drag ring however the line is tipped (`meetFloor`), false when they stand over it. Left out on a screen wider than tall.
   */
  low?: boolean
}

/** Toward the sun along the ground from a place, a unit vector, and how steeply it stands: its height over its distance along the ground. */
export interface MeetSun { x: number; z: number; rise: number }

/** What the search asks of a world. Nothing is kept: every answer is the terrain's own. */
export interface MeetGround {
  heightAt(x: number, z: number): number
  /** The liquid's surface there, -Infinity where there is none. */
  liquidHeightAt(x: number, z: number): number
  lavaAt(x: number, z: number): boolean
  /** The upward part of the ground's unit normal: 1 on the level. */
  upAt(x: number, z: number): number
  /** False where a trunk or a rock fills the disc. */
  clear?(x: number, z: number, radius: number): boolean
  /** Every tree crown that reaches within `radius`, with how far its boughs reach: a trunk's girth (`clear`) says nothing of those. */
  crowns?: CrownsNear
  /** The width of a world that repeats. Every place is brought inside it, and no start is outside it. */
  size?: number
  /** Which way the sun is from that place now. Undefined when it is down, or too near overhead to light one flank more than the other. */
  sunAt?(x: number, z: number): MeetSun | undefined
  /**
   * The radius the planet is drawn at, metres, where it is drawn round and the chase camera keeps its true distance on it
   * (`meetFlat`). Left out for a flat world.
   */
  curve?: number
}

/**
 * How many metres of the world's own ground one metre of the picture is, at that height: 1 on a flat world, and less the
 * higher the place on a round one.
 *
 * The game draws its flat, wrapping world as a planet (world/curve.ts): a point `h` metres up and `d` along the ground from
 * the camera is drawn (R + h) / R times as far off as the ground says. So that a vehicle still shows at its true distance, the
 * chase camera stands nearer in the world's own metres by the inverse (ChaseCamera `placeCurvedCamera`). At sea level neither
 * is felt. On a goat's mountain, 138 m up a planet drawn 770 m in radius, the factor is 0.85: a 13 m arm stood 11 m behind
 * the vehicle, and a goat planned 29% across the picture showed 16% across with its feet at the picture's foot (the film of
 * the camera, 24 December 2026). A picture is planned in the metres that are drawn, and set out on the ground in the world's.
 */
export const meetFlat = (ground: Pick<MeetGround, 'curve'>, y: number): number => {
  const radius = ground.curve
  return radius !== undefined && Number.isFinite(radius) && radius > 0 && radius + y > 0 ? radius / (radius + y) : 1
}

/** Why a place is not fit to start on. */
export type MeetRule = 'outside the world' | 'no ground' | 'lava' | 'a rock or a tree' | 'water' | 'no open water' | 'too steep' | 'a ledge'
  | 'another of its herd' | 'out of sight' | 'in its way' | 'no room for the camera' | 'out of the picture' | 'its feet under the controls'
/** Places turned down, counted by the rule that did it. */
export type MeetTally = Partial<Record<MeetRule, number>>

/**
 * How near a start is wanted, metres: near enough to be among them. The chase camera stands 9 m
 * behind the vehicle, so an animal 14 m from the car is 23 m from the eye and about 25 pixels
 * tall (the lane lead, 24 December 2026, from the first pictures). Goats and deer are met 6 to
 * 9 m off (`MEET_NEAREST`), a small animal 5 to 7 (`MEET_SMALL`), a Yeti or a bear 8 to 11
 * (`MEET_BIG`); a big swimmer is given more room. And how far a start keeps from every other
 * member of the herd.
 */
export const MEET_NEAREST = 6, MEET_SMALL = 5, MEET_BIG = 8, MEET_SWIMMER = 25, MEET_HERD = 5
/**
 * A swimmer that shows itself above the water for a moment (a leap, a breath) is met beside that
 * place: this near and this far, metres, and with the moment this many seconds after the start
 * is chosen, which is 5 to 20 s after whoever opened the link first sees the sea (`MEET_LATER`).
 * From 25 to 35 m a leap is a splash on the horizon (the lane lead, 24 December 2026).
 */
export const MEET_SHOW = 12, MEET_SHOW_REACH = 18, MEET_SHOW_FROM = 15, MEET_SHOW_BY = 30
/** The distances of the second search, to 60 m, and of the last, to 130 m. */
const WIDE = [11, 13, 16, 19, 22, 26, 30, 34, 38, 44, 50, 56, 60] as const
const FAR = [75, 90, 110, 130] as const
const AROUND = 16
/** The furthest a start is ever put from the animal, metres. */
export const MEET_FURTHEST = 130
/**
 * Seconds between the moment a start is chosen and the moment its visitor first sees the world:
 * the arrival is covered for that long, and an animal walks on meanwhile. The first goat link
 * chose a place 14 m from a goat that stood 4.5 m behind the vehicle when the cover lifted.
 */
export const MEET_LATER = 10
/**
 * Seconds after that for which a walking animal is to stay in the picture: six, which is when a
 * first picture is judged a second time, and one more for the arrival's own time. A polar bear met
 * 9 m off in the first frame had walked to 14 m and out of the picture six seconds on (preview
 * round 20, 24 December 2026): the start looked as far ahead as the uncover and no further. Where
 * it may have walked to is wider than where it is first put: anywhere across the picture between
 * its left edge and the panel on a desktop's right, and not behind the vehicle (`STAYS_HULL`).
 */
export const MEET_STAY = 7
const STAYS_WIDE = [.1, .72] as const, STAYS_TALL = [.06, .94] as const, STAYS_HULL = .06
/**
 * How near a walking animal may pass the standing vehicle in those seconds, metres between their middles. Its family's
 * distance is how near a vehicle comes to it; where it walks by itself afterwards is its own, short of through the hull.
 */
export const MEET_PASS = 4
/** What a place costs that the animal walks out of the picture from: as much as one with a trunk before it. */
const GONE = 6
/**
 * The first picture (the lane lead, 24 December 2026, after the first frame of every link in
 * preview round 15: a deer 19 m off behind a bank, bears half behind the buggy's shoulder).
 *
 * The chase camera looks along its own line with the vehicle in the middle of the picture,
 * `MEET_CAMERA_BACK` behind it (camera.distance + camera.offset), level, through a lens of 80
 * degrees top to bottom (camera.fov; `MEET_LENS` is the tangent of half of it). The right of the
 * screen is under the game's panel and the middle holds the hull and the arrival's beam. So the
 * animal is put `MEET_AT` of the width from the left, and near enough to stand `MEET_SHARE` of
 * the picture's height.
 *
 * The two together are arithmetic, and they decide the picture. A deer 1.1 m tall is a tenth of
 * the height only within 6.4 m of the camera, which is nearer than the vehicle is. So the animal
 * stands abreast of the vehicle on its left, 4.5 to 6 m off; the vehicle is seen from its rear
 * right quarter with its nose turned toward the animal; and the camera's line (`MeetSpot.look`)
 * is not the vehicle's heading. Nothing of the camera is changed: when the player steers, it
 * follows as it always does. `tests/world/meet-1065.test.ts` holds these figures to the camera's
 * own parameters.
 */
export const MEET_CAMERA_BACK = 9.25, MEET_LENS = Math.tan(40 * Math.PI / 180)
/**
 * The camera's arm is the one thing of it a start may ask for (the lane lead, 24 December 2026,
 * after the second run of the picture's test: a deer on a bank and a bear that keeps a vehicle
 * eight metres off were a twentieth of the height at every moment, because the vehicle decided
 * how near the camera came). The size is the camera's distance from the animal and nothing else,
 * and the camera is behind the vehicle on a line through it. So where the vehicle cannot stand
 * 4.6 m from a deer, it stands where it can, further along that line, and the camera stays where
 * the picture wants it: the arm is longer, the vehicle smaller in the middle, the animal a tenth
 * of the height on the left. `MEET_ARM_MOST` is 16 m, inside what a player can zoom out to
 * (camera.zoomFar + camera.offset, 21 m): further, and the vehicle is lost in the picture and the
 * player does not know where they are (the lane lead, the same day). It puts the vehicle up to
 * 11 m from a deer. The game holds that arm until the player looks, zooms or drives, then eases
 * back to their own distance (`ChaseCamera.holdArm`); no setting is written.
 */
export const MEET_ARM_MOST = 16
/** The arms tried past the camera's own, metres. */
const ARMS = [11, 13, 15, MEET_ARM_MOST] as const
/** What a metre of arm past the camera's own costs a place: a long arm is one sixteenth of a turn round the animal worse than a place beside it. */
const ARM_COST = .2
/** The shape of the screen the picture is planned for when the link's world does not say: a desktop window, width over height. */
export const MEET_ASPECT = 1.6
/**
 * Where the animal's middle shows: this share of the picture's width from the left. Left of the
 * vehicle, and right of the map, which has the lowest fifth of a desktop's picture out to 13%
 * across. Not a third: that much nearer the vehicle's line, a vehicle kept eight metres off a
 * Yeti has no place inside the longest arm, and the Yeti is a twelfth of the height and not a
 * tenth (24 December 2026). What put a bear at 18% in preview round 19 was the camera turning
 * with a slide, which the link's hold on the line cures (core/linkCamera.ts), not the place.
 * And the share of the picture's height an animal stands.
 */
export const MEET_AT = .29, MEET_SHARE = .1
/**
 * How high in the picture an animal's feet stand at the least, as a share of its height from the
 * bottom: on a screen wider than tall, over the map; on a phone held upright, over the drag ring,
 * its hint and the map, which have the lower left to a third of the height (the ring's top is 33%
 * up a picture 780 by 1688; half a hundredth more here, which on level ground leaves a polar bear
 * a whole place: the lane lead, 24 December 2026). An animal near the camera stands low in a
 * level picture, since the camera is above it. So the camera is tipped up to look from lower on
 * its arm (`meetTip`), by no more than `MEET_LOOK_UP`, and never with its lens nearer the ground
 * than `MEET_EYE_LEAST` metres.
 */
export const MEET_FOOT_WIDE = .2, MEET_FOOT_TALL = .335, MEET_LOOK_UP = 12 * Math.PI / 180, MEET_EYE_LEAST = 1.2
export const meetFloor = (aspect: number = MEET_ASPECT): number => aspect < 1 ? MEET_FOOT_TALL : MEET_FOOT_WIDE
/**
 * On a phone held upright the tip alone does not lift a near animal's feet over the ring: the
 * vehicle is kept its family's distance off, further along the line, so the arm is long and its
 * lens high. On level ground a doe a tenth of the height has her feet 32% up with the line tipped
 * all it may be, a hair under the ring's top; at 9% of the height they are 33.7% up, and where she
 * stands a metre over the vehicle's ground she is whole at a tenth with no tip at all. So a phone
 * tries these distances in turn, as shares of the one that makes the animal a tenth, and takes the
 * first that has a place showing it whole: a tenth, a ninth, then smaller down to a sixteenth. "A
 * smaller whole animal beats a cropped one" (the lane lead, 24 December 2026). One too big to have
 * a vehicle before it inside the longest arm (a Yeti, which keeps it eight metres off) is whole
 * beyond the vehicle, left of its hull. Where none has, the search goes on as it does on a
 * desktop, and the start says its feet are low (`MeetSpot.low`).
 */
const WHOLE = [1, .9, 1.12, 1.25, 1.4, 1.6] as const
/**
 * The camera's height above the surface a vehicle starts on, metres: the vehicle's own ride
 * height and the camera's lift over it (the Yeti link's trace in round 15: the family 18 m ahead
 * showed 2 m under the middle of the picture). And how high an animal's back and its feet are
 * taken to be when it does not say how tall it is.
 */
export const MEET_CAMERA_UP = 2, MEET_BACK = .6, MEET_FEET = .25
/**
 * On a longer arm the camera rides higher: it is lifted `MEET_CAMERA_RISE` of the arm's length
 * over the vehicle (camera.height), which itself rides `MEET_RIDE` over the surface.
 */
export const MEET_CAMERA_RISE = .15, MEET_RIDE = .6
export const meetCameraUp = (arm: number = MEET_CAMERA_BACK): number => Math.max(MEET_CAMERA_UP, MEET_RIDE + MEET_CAMERA_RISE * arm)
/**
 * The tangent of the angle left of the camera's line that puts an animal `MEET_AT` across a
 * screen of that shape: 29 degrees on a desktop. Never less than 17 degrees, which is clear of
 * the hull (the rear wheels of the widest vehicle reach 15), and never more than six tenths of
 * the way to the edge, so a phone held upright still has the whole animal. An animal met in the
 * foreground (`fore`: one that says how tall it is, nearer the camera than the vehicle) has no
 * hull to clear, and on a narrow screen it comes in to three tenths across: at a fifth, a bear
 * side on was cut by the left edge of a phone (round 19).
 */
const SIDE_LEAST = .3, SIDE_MOST = .6, SIDE_FORE = .4
export const meetSide = (aspect: number = MEET_ASPECT, fore = false): number => {
  const half = MEET_LENS * (Number.isFinite(aspect) && aspect > 0 ? aspect : MEET_ASPECT)
  return Math.min(Math.max((1 - 2 * MEET_AT) * half, fore ? Math.min(SIDE_LEAST, SIDE_FORE * half) : SIDE_LEAST), SIDE_MOST * half)
}
/**
 * The nearest a vehicle starts to an animal that is met for the picture, metres, when its family
 * names no distance of its own (`Whereabouts.keep`); and the nearest the animal stands to the
 * camera, where it is a fifth of the picture's height and more would cut it off.
 */
export const MEET_CLOSEST = 4.5, MEET_AHEAD_LEAST = 4.5
/**
 * The most the nose is turned off the camera's line toward the animal, radians, and the share of
 * the way to the animal it is turned. On a long arm the animal is far behind the vehicle's door,
 * and the nose is turned further, until the animal is no more than `NOSE_ABREAST` round from it:
 * the vehicle is then seen from its side, facing the animal's half of the picture.
 */
const NOSE_MOST = 45 * Math.PI / 180, NOSE_SHARE = .5, NOSE_ABREAST = 85 * Math.PI / 180
/**
 * The distances from the camera that are tried for an animal met for the picture, as shares of
 * the one that makes it `MEET_SHARE` tall: that one first. `FRAMED` are those that show it a tenth
 * or more, tried at every arm before any of the others is.
 */
const FRAMED = [1, .9, .8] as const
const FRAMES = [1, .9, 1.12, .8, 1.25, 1.4] as const
/** How near the lens another of the herd may stand, metres: nearer, and it is the whole picture. */
const LENS_ROOM = 3
/** The picture's height the head may reach and the feet must clear, from the bottom: under the list at the top left, over the controls. */
const PICTURE_HEAD = .78, PICTURE_FOOT = .08
/**
 * A trunk or a rock on the line from the camera to the animal: how thick the line is taken to be,
 * metres, how far from the camera it starts and how short of the animal it stops (an animal may
 * stand at a tree), and what such a start costs beside one with nothing before it: more than a
 * whole turn round the animal.
 */
const SIGHT_GIRTH = .3, SIGHT_FROM = 2, SIGHT_SHORT = 1.5, HIDDEN = 6
/** What a place costs whose lens stands in a tree's boughs (`meetCrowned`): twice one with a trunk before the animal, since the boughs are the picture. */
const CROWNED = 12

/**
 * A place in the picture's depth: the animal this far ahead of the camera, the vehicle this far from the animal. With `side`,
 * the animal that far left of the camera's line and not where the search as a whole puts it (`beyondHull`).
 */
interface Ring { ahead: number; apart: number; arm: number; side?: number }

/** How far the vehicle is from an animal that stands `ahead` of the camera and `ahead * side` left of its line, on an arm that long. */
const apartAt = (ahead: number, side: number, arm: number = MEET_CAMERA_BACK): number => Math.hypot(arm - ahead, ahead * side)
/**
 * The arms tried for an animal `ahead` of the camera: the camera's own where that leaves the
 * vehicle `least` metres from the animal, else the shortest that does; then the longer ones.
 */
function armsFor(ahead: number, side: number, least: number): number[] {
  const across = ahead * side, arms: number[] = []
  if (apartAt(ahead, side) >= least) arms.push(MEET_CAMERA_BACK)
  else if (across < least) {
    // A hair more, so the square root never leaves the vehicle a rounding nearer than its family asks.
    const clear = ahead + Math.sqrt(least * least - across * across) + 1e-6
    if (clear > MEET_CAMERA_BACK && clear <= MEET_ARM_MOST) arms.push(clear)
  }
  for (const arm of ARMS) if (arm > (arms[0] ?? 0) + .5 && apartAt(ahead, side, arm) >= least) arms.push(arm)
  return arms
}
/**
 * An animal met in the foreground of a narrow screen comes in toward the camera's line, since no hull is before it
 * (`meetSide`). One beyond the vehicle has the hull to clear all the same: the phone Yeti of round 19 stood 29% across and
 * 22 m off, behind the left rear wheel. So a place that has the animal further from the camera than the vehicle is put
 * `hull` left of the line, as an animal that does not say how tall it is always was. On a desktop the two are one number.
 */
function beyondHull(rings: readonly Ring[], fore: number, hull: number): Ring[] {
  return rings.map(ring => hull !== fore && ring.ahead > ring.arm ? { ...ring, side: hull, apart: apartAt(ring.ahead, hull, ring.arm) } : ring)
}
/**
 * The places in the picture's depth that put the vehicle `apart` metres from the animal: one ahead
 * of the vehicle's nose and one behind its door, nearer the camera. The first alone unless `both`.
 * Nearer than the picture allows, the nearest it does.
 */
function ringsAt(apart: number, side: number, both = false): Ring[] {
  const q = 1 + side * side, root = Math.sqrt(Math.max(0, apart * apart * q - side * side * MEET_CAMERA_BACK * MEET_CAMERA_BACK))
  const far = (MEET_CAMERA_BACK + root) / q, near = (MEET_CAMERA_BACK - root) / q
  // The asked distance itself where the picture allows it, and not that distance by way of a square root.
  const rings = [{ ahead: far, apart: root > 0 ? apart : apartAt(far, side), arm: MEET_CAMERA_BACK }]
  if (both && root > 0 && near >= MEET_AHEAD_LEAST) rings.push({ ahead: near, apart, arm: MEET_CAMERA_BACK })
  return rings
}

/**
 * The room the camera is given: nothing solid within `MEET_CAMERA_SIDE` metres of the line back
 * from the vehicle, for `MEET_CAMERA_CLEAR` metres.
 */
export const MEET_CAMERA_CLEAR = 10, MEET_CAMERA_SIDE = 1.5
/**
 * Where another of the herd counts as in the picture: this far left and right of the way the
 * camera looks, radians (the right of the screen is under the panel), and no further off, metres.
 */
const HERD_LEFT = 40 * Math.PI / 180, HERD_RIGHT = 15 * Math.PI / 180, HERD_FAR = 45
/** What a start with none of the herd in view costs beside one that has one: a third of the way round the animal. */
const ALONE = 3
/**
 * What the camera's place round the animal costs (the lane lead, 24 December 2026, from preview
 * round 19's deer, met looking into the sun at its dark side and its tail): the lit flank first,
 * its side or three quarter front before its back, and its face toward the camera between two
 * places otherwise equal. `SHADE` for a camera that looks straight into the sun at the animal's
 * dark side, nothing for one with the sun behind it; `FACE` for each radian round from straight
 * ahead of it, so side on costs half a metre of arm; and `BACK` more for each radian past
 * `BEHIND`, where the picture is of its tail.
 */
const SHADE = 2, FACE = .3, BEHIND = 100 * Math.PI / 180, BACK = 3
/** How far toward the sun the ground is asked whether it shades an animal, metres; how far a trunk is, and how near the line it stands. */
const SHADE_FAR = 240, SHADE_TREE = 14, SHADE_GIRTH = 1.5

interface Eye { x: number; y: number; z: number }

/**
 * Where the chase camera of a vehicle started at (x, y, z) sits when it looks along `heading` on an
 * arm that long. The camera turns about a point over the vehicle (its lift), so a line tipped down
 * by `tip` radians raises the lens on its arm and brings it forward a little, and one tipped up (a
 * negative tip) lowers it and stands it back. On a round planet the arm is shorter along the
 * ground by `meetFlat` at the lens's height, and the lens a hair higher, as the camera has them.
 */
function meetEye(ground: MeetGround, x: number, y: number, z: number, heading: number, arm: number = MEET_CAMERA_BACK, tip = 0): Eye {
  const lift = meetCameraUp(arm) - MEET_RIDE, back = arm * Math.cos(tip) - lift * Math.sin(tip)
  const level = y + MEET_RIDE + lift * Math.cos(tip) + arm * Math.sin(tip), flat = meetFlat(ground, level)
  // Behind the vehicle on its own line: forward along a heading is (-sin, -cos).
  const cx = x + Math.sin(heading) * back * flat, cz = z + Math.cos(heading) * back * flat
  const under = ground.heightAt(cx, cz)
  // The far end of a straight arm stands a little over the round ground it started level with.
  const high = flat < 1 ? Math.hypot(ground.curve! + level, back) - ground.curve! : level
  return { x: cx, y: Math.max(high, Number.isFinite(under) ? under + 1 : -Infinity), z: cz }
}

/** Whether the ground leaves the line from the eye to a point open; with `solids`, whether every trunk and rock does. */
function sight(ground: MeetGround, eye: Eye, tx: number, ty: number, tz: number, solids = false): boolean {
  const size = ground.size
  const dx = size ? wrapCoord(tx - eye.x, size) : tx - eye.x, dz = size ? wrapCoord(tz - eye.z, size) : tz - eye.z
  const dy = ty - eye.y, length = Math.hypot(dx, dz), steps = Math.max(2, Math.ceil(length))
  for (let i = 1; i < steps; i++) {
    const k = i / steps, px = eye.x + dx * k, pz = eye.z + dz * k
    if (!solids) { if (ground.heightAt(px, pz) > eye.y + dy * k) return false }
    else if (length * k >= SIGHT_FROM && length * (1 - k) >= SIGHT_SHORT && ground.clear?.(px, pz, SIGHT_GIRTH) === false) return false
  }
  return true
}

/**
 * Whether the chase camera of a vehicle started at (x, y, z), looking along `heading`, sees the
 * whole animal over the ground, its feet as well as its back, and its head where it says how
 * tall it is: a deer behind the crest of a bank is not met, and a goat half over a rise is a few
 * pale dots. With `backOnly`, its back alone. The terrain's heights along the line are the whole
 * test; trees and rocks are `meetOpen`.
 */
export function meetSees(ground: MeetGround, x: number, y: number, z: number, heading: number,
  animal: { x: number; y: number; z: number; tall?: number }, backOnly = false, arm: number = MEET_CAMERA_BACK, tip = 0): boolean {
  const eye = meetEye(ground, x, y, z, heading, arm, tip)
  if (!sight(ground, eye, animal.x, animal.y + MEET_BACK, animal.z)) return false
  if (backOnly) return true
  return sight(ground, eye, animal.x, animal.y + MEET_FEET, animal.z) && (animal.tall === undefined || sight(ground, eye, animal.x, animal.y + animal.tall, animal.z))
}

/**
 * Whether no trunk and no rock stands on the line from that camera to the animal: the solids the
 * world keeps a list of (`MeetGround.clear`), from two metres off the camera to a metre and a half
 * short of the animal, which may stand at a tree.
 */
export function meetOpen(ground: MeetGround, x: number, y: number, z: number, heading: number, animal: { x: number; y: number; z: number },
  arm: number = MEET_CAMERA_BACK): boolean {
  return sight(ground, meetEye(ground, x, y, z, heading, arm), animal.x, animal.y, animal.z, true)
}

/**
 * How far a tree's boughs are taken to reach from its trunk at the height a lens stands, metres, and how far along the line
 * to the animal a tree that near still fills the picture. The world's list of solids (`MeetGround.clear`) knows a tree by the
 * girth of its trunk, and the camera's room (`meetCameraRoom`) keeps a metre and a half from that: a fir's boughs reach
 * further. The black bear of preview round 21 (24 December 2026) was met on a 16 m arm whose lens stood in a fir, and the
 * fir's needles were the left half of the picture, at the first frame and six seconds on.
 */
export const MEET_CROWN = 3.5
/** Room between the lens and the nearest bough, metres; and how much of a crown's reach is thick enough to hide an animal behind it. */
const BOUGH_ROOM = .5, BOUGH_THICK = .85
/**
 * Whether the lens stands among boughs or a tree's crown is between it and the animal, by the crowns' real size
 * (`MeetGround.crowns`). Preview round 22 (24 December 2026): the black bears live at a large fir, whose boughs reach over 8 m, and
 * a lens the 3.5 m of `MEET_CROWN` from its trunk stood deep inside it. An animal may rest under its own tree: that crown is in the
 * way only of a lens that does not look in from the side the animal is on.
 */
export function meetBoughs(ground: MeetGround, lens: { x: number; z: number }, animal: { x: number; z: number }): boolean {
  if (!ground.crowns) return false
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const dx = near(animal.x - lens.x), dz = near(animal.z - lens.z), long = Math.hypot(dx, dz)
  let blocked = false
  ground.crowns(near(lens.x + dx / 2), near(lens.z + dz / 2), long / 2 + BOUGH_ROOM, (tx, tz, reach) => {
    if (blocked) return
    const x = near(tx - lens.x), z = near(tz - lens.z), ax = dx - x, az = dz - z, own = Math.hypot(ax, az)
    if (Math.hypot(x, z) < reach + BOUGH_ROOM) blocked = true
    else if (own < reach) blocked = own > .5 && -(ax * dx + az * dz) < .3 * own * long
    else {
      const k = long > 0 ? Math.min(1, Math.max(0, (x * dx + z * dz) / (long * long))) : 0
      blocked = Math.hypot(x - dx * k, z - dz * k) < reach * BOUGH_THICK
    }
  })
  return blocked
}
const CROWN_AHEAD = 7, CROWN_BESIDE = 2

/**
 * The portrait (the lane lead, 24 December 2026, on the frames of preview round 20, where a jerboa and a prairie dog were
 * specks): an animal that would stand under about 8% of the picture's height from behind the vehicle is met by a lens that
 * leaves the vehicle and stands beside it, near enough that it is `MEET_PORTRAIT_SHARE` of the height, with the vehicle whole
 * behind it. The nearest any animal is put to the chase camera is 4.5 m, and from there one under `MEET_PORTRAIT_UNDER`
 * metres tall is under 8%.
 *
 * Only a link with `?meet=` makes this pose. Ordinary play never meets it. The lens is held by core/linkCamera.ts until the
 * controls are touched, and the view then eases back to the vehicle's own camera (ChaseCamera `holdPose`).
 */
export const MEET_PORTRAIT_UNDER = .65, MEET_PORTRAIT_SHARE = .15, MEET_PORTRAIT_NEAR = .1
/**
 * No nearer the animal than this, metres; the lens so many times its height over its feet, and where that is very low, as high
 * as `PORTRAIT_UP_LEAST` or 0.6 of its distance from the animal, whichever is lower.
 *
 * One under `PORTRAIT_TINY` metres tall (the tree frog and the mud hopper, 4.5 cm) is met at `PORTRAIT_TINY_SHARE` of the
 * height, from 15 cm: the lens then looks steeply down and the vehicle may leave the top of the picture. The lane lead,
 * 24 December 2026: the owner asked for the animal close with the vehicle out of the way, and the ease back shows where it is.
 */
const PORTRAIT_LEAST = .12, PORTRAIT_UP = 1.5, PORTRAIT_UP_LEAST = .15, PORTRAIT_TINY = .06, PORTRAIT_TINY_SHARE = .18
/** The near plane of that lens: this share of the way to where its lowest line of sight meets level ground, and never under this. */
const PORTRAIT_NEAR_SHARE = .8, PORTRAIT_NEAR_LEAST = .04
/** Its feet this far over what covers the foot of the picture; the room the lens keeps from a trunk or a rock, metres. */
const PORTRAIT_FOOT = .05
export const MEET_PORTRAIT_GIRTH = .45
/** On a desktop the lens is swung this far round the animal, so the animal shows left of the middle and the vehicle right of it. */
const PORTRAIT_SWING = 30 * Math.PI / 180
/** On a phone held upright the vehicle stands this far from the lens or further, so that so narrow a picture holds the whole of it. */
const PORTRAIT_TALL_OFF = 6.5

/** How far the portrait's lens stands from an animal so tall, metres. */
export const meetPortraitBack = (tall: number): number =>
  Math.max(PORTRAIT_LEAST, tall / (2 * MEET_LENS * (tall < PORTRAIT_TINY ? PORTRAIT_TINY_SHARE : MEET_PORTRAIT_SHARE)))

/**
 * The lens of a portrait, for a vehicle started at `spot` on the line `spot.look` with the animal between: `meetPortraitBack`
 * before the animal on that line, or swung `swing` radians round the animal from it, one and a half times the animal's height
 * over its feet, looking between the animal and the vehicle with the animal's feet clear of the foot of the picture.
 *
 * Undefined where the lens may not stand: in water or lava, within `MEET_PORTRAIT_GIRTH` of a trunk or a rock or with one on
 * its way to the animal, where the ground between rises toward the lens (the near plane would cut it, or it would hide the
 * animal's feet), or where the ground or a trunk hides the vehicle.
 */
export function meetPortrait(ground: MeetGround, spot: { x: number; y: number; z: number; look: number },
  animal: { x: number; y: number; z: number; tall?: number }, aspect: number = MEET_ASPECT, swing = 0): MeetPose | undefined {
  const tall = animal.tall
  if (tall === undefined || !(tall > 0)) return undefined
  const size = ground.size, back = meetPortraitBack(tall), toward = spot.look + swing
  const fx = -Math.sin(toward), fz = -Math.cos(toward)
  const x = size ? wrapCoord(animal.x - fx * back, size) : animal.x - fx * back, z = size ? wrapCoord(animal.z - fz * back, size) : animal.z - fz * back
  const under = ground.heightAt(x, z)
  if (!Number.isFinite(under)) return undefined
  const up = Math.max(tall * PORTRAIT_UP, Math.min(PORTRAIT_UP_LEAST, back * .6)), y = Math.max(animal.y, under) + up
  if (ground.liquidHeightAt(x, z) > under || ground.lavaAt(x, z) || ground.clear?.(x, z, MEET_PORTRAIT_GIRTH) === false) return undefined
  for (const k of [.25, .5, .75]) {
    const px = x + fx * back * k, pz = z + fz * back * k
    // The ground between stays under the line to its feet by most of the lens's own height there.
    if (ground.heightAt(px, pz) > y + (animal.y - y) * k - up * (1 - k) * .4) return undefined
    if (k < .7 && ground.clear?.(px, pz, MEET_PORTRAIT_GIRTH / 2) === false) return undefined
  }
  // The vehicle behind it, over the ground and past the trunks.
  const eye = { x, y, z }, hull = spot.y + MEET_RIDE + .6
  if (!sight(ground, eye, spot.x, hull, spot.z) || !sight(ground, eye, spot.x, hull, spot.z, true)) return undefined
  // The line: half way between the animal and the vehicle, which is the animal's own line where the lens was not swung.
  const vx = size ? wrapCoord(spot.x - x, size) : spot.x - x, vz = size ? wrapCoord(spot.z - z, size) : spot.z - z
  let between = Math.atan2(-vx, -vz) - toward
  between -= Math.round(between / (Math.PI * 2)) * Math.PI * 2
  const yaw = toward + between / 2, depth = back * Math.cos(between / 2)
  // Tipped so its feet stand that share of the height up the picture.
  const pitch = Math.atan2(animal.y - y, depth) - Math.atan((meetFloor(aspect) + PORTRAIT_FOOT - .5) * 2 * MEET_LENS)
  // The near plane short of where the lens's lowest line of sight meets the ground under it, so the ground is never cut.
  const reach = up / Math.tan(Math.min(Math.PI * .49, Math.atan(MEET_LENS) - pitch))
  return { x, y, z, yaw, pitch, near: Math.min(MEET_PORTRAIT_NEAR, Math.max(PORTRAIT_NEAR_LEAST, reach * PORTRAIT_NEAR_SHARE)) }
}

/**
 * The lens for an animal that watches the vehicle (the lane lead, 24 December 2026). From behind the vehicle's shoulder, or with
 * the animal between the lens and the vehicle, one that turns its head to the driver shows the picture its neck: the polar bear of
 * preview round 22 looked 160 degrees away from the lens for 100 seconds of every round. So the lens stands on the vehicle's side
 * of the animal, beside the line between them, by `WATCH_SWINGS` as the animal sees it and never more than `MEET_WATCH_WITHIN`.
 * It is nearer than the vehicle, which is behind it and out of the picture, and the animal stands `WATCH_SHARES` of the height.
 *
 * Like the portrait it exists only for a link with `?meet=`: ordinary play never meets this pose. It is held, follows and lets go
 * as the portrait does (core/linkCamera.ts).
 *
 * The side nearer the vehicle's own camera is tried first, since the view eases back there; where that is blocked, the other.
 * Undefined where neither will do, or where the vehicle stands too near for the lens to be in front of it: how far off it has to be
 * is `watchOff`, by the animal's height, and a start is looked for there first. The lane lead, 24 December 2026, on the Yeti, who waves
 * at the visitor and was filmed from behind her ear: too tall is a reason to stand further back, not to stay on the wrong side.
 */
export const MEET_WATCH_WITHIN = 60 * Math.PI / 180
const WATCH_SWINGS = [30, 40, 22, 48].map(degrees => degrees * Math.PI / 180), WATCH_SHARES = [.135, .15, .12] as const
/** Where it shows: left of the middle on a screen wider than tall, whose right the game's panel covers; and its feet this far up. */
const WATCH_AT = .42, WATCH_FOOT = .36
/** The vehicle as a disc round its middle, metres: no part of it is in the picture, nor nearer the lens than this and a stride more. */
const WATCH_HULL = 2.6, WATCH_ROOM = 1
/** The lens over the ground or the animal's feet, whichever is higher, metres, for one met from this height; and how near its near plane. */
const WATCH_UP = 1.1
/** Under reduced motion the lens stands still, so many times as far off: still on this side of the vehicle, and in the room it was given. */
const WATCH_STILL = 1.25
/** How near a watcher of this height the vehicle may stand for the lens to have its place before it, metres. */
const watchOff = (tall: number) => (tall < MEET_PORTRAIT_UNDER ? meetPortraitBack(tall) : tall / (2 * MEET_LENS * WATCH_SHARES[0])) * Math.cos(WATCH_SWINGS[0]) + WATCH_ROOM + .01
/** How far to the side of the way an animal can be seen from (`Whereabouts.faces`) its lens may stand. */
const WATCH_FACES = 50 * Math.PI / 180
/** A lens is on the sunny side of an animal within this of the way to the sun, a cosine: a dark animal against a bright sky stays dark. */
const WATCH_SUNNY = .25
/** How far left of the vehicle's own camera's line a watcher stands, as a share of its distance: clear of the vehicle when the view is back there. */
const WATCH_SIDE = .22

export function meetWatch(ground: MeetGround, spot: { x: number; y: number; z: number; look: number; arm: number },
  animal: Pick<Whereabouts, 'x' | 'y' | 'z' | 'tall' | 'herd' | 'after' | 'faces'>, aspect: number = MEET_ASPECT): { pose: MeetPose; share: number } | undefined {
  const tall = animal.tall
  if (tall === undefined || !(tall > 0)) return undefined
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  // From the animal to the vehicle, and to the vehicle's own camera.
  const cx = near(spot.x - animal.x), cz = near(spot.z - animal.z), car = Math.atan2(cx, cz), off = Math.hypot(cx, cz)
  const ex = cx + Math.sin(spot.look) * spot.arm, ez = cz + Math.cos(spot.look) * spot.arm
  const small = tall < MEET_PORTRAIT_UNDER, wide = aspect < 1 ? 0 : Math.atan((.5 - WATCH_AT) * 2 * MEET_LENS * aspect)
  // Where it goes in the visit's first seconds, and the lens with it.
  const mx = animal.after ? near(animal.after.x - animal.x) : 0, mz = animal.after ? near(animal.after.z - animal.z) : 0
  // The lens keeps clear of boughs, where one so high can stand in them; one beside a small animal is under them.
  const girth = small ? MEET_PORTRAIT_GIRTH : MEET_CROWN
  for (const share of small ? [0] : WATCH_SHARES) {
    const back = small ? meetPortraitBack(tall) : tall / (2 * MEET_LENS * share)
    if (back * Math.cos(WATCH_SWINGS[0]) > off - WATCH_ROOM) continue
    for (const swing of WATCH_SWINGS) {
      const sides = [car + swing, car - swing].map(way => ({ way, to: Math.hypot(Math.sin(way) * back - ex, Math.cos(way) * back - ez) })).sort((a, b) => a.to - b.to)
      for (const { way } of sides) {
        if (animal.faces && Math.cos(way - Math.atan2(animal.faces.x, animal.faces.z)) < Math.cos(WATCH_FACES)) continue
        const ox = Math.sin(way) * back, oz = Math.cos(way) * back, x = near(animal.x + ox), z = near(animal.z + oz), under = ground.heightAt(x, z)
        if (!Number.isFinite(under) || ground.liquidHeightAt(x, z) > under || ground.lavaAt(x, z) || ground.clear?.(x, z, girth) === false) continue
        if (!small && meetBoughs(ground, { x, z }, animal)) continue
        const up = small ? Math.max(tall * PORTRAIT_UP, Math.min(PORTRAIT_UP_LEAST, back * .6)) : Math.max(WATCH_UP, tall * .85), y = Math.max(animal.y, under) + up
        // Nothing between: the ground under the line to its feet, and no trunk or rock short of the animal, which may stand at one.
        let blocked = false
        for (const k of [.2, .4, .6, .8]) {
          const px = near(x - ox * k), pz = near(z - oz * k)
          if (ground.heightAt(px, pz) > y + (animal.y - y) * k - up * (1 - k) * .4) blocked = true
          if (k < .7 && ground.clear?.(px, pz, small ? girth / 2 : MEET_PORTRAIT_GIRTH) === false) blocked = true
        }
        // Nor another of its herd, at the lens or before it.
        for (const one of animal.herd ?? []) {
          const hx = near(one.x - animal.x), hz = near(one.z - animal.z), k = Math.min(1, Math.max(0, (hx * ox + hz * oz) / (back * back)))
          if (k > .3 && Math.hypot(hx - ox * k, hz - oz * k) < (small ? .5 : 1.5)) blocked = true
        }
        // Nor the vehicle, now or when the animal has walked on and the lens with it.
        for (const step of [0, .5, 1]) if (Math.hypot(ox + mx * step - cx, oz + mz * step - cz) < WATCH_HULL + (small ? 0 : WATCH_ROOM / 2)) blocked = true
        if (blocked) continue
        // Looking back along the line to the animal, turned a little to its right on a wide screen, and tipped so its feet stand clear.
        const toward = Math.atan2(ox, oz), yaw = toward - wide, foot = Math.max(WATCH_FOOT, meetFloor(aspect) + PORTRAIT_FOOT)
        const pitch = Math.atan2(animal.y - y, back * Math.cos(wide)) - Math.atan((foot - .5) * 2 * MEET_LENS)
        const reach = up / Math.tan(Math.min(Math.PI * .49, Math.max(.05, Math.atan(MEET_LENS) - pitch)))
        const pose: MeetPose = { x, y, z, yaw, pitch, near: Math.min(MEET_PORTRAIT_NEAR, Math.max(PORTRAIT_NEAR_LEAST, reach * PORTRAIT_NEAR_SHARE)), ...(small ? {} : { still: Math.max(1, Math.min(WATCH_STILL, off / (back * Math.cos(swing)))) }) }
        let seen = false
        for (let i = 0; i < 8 && !seen; i++) {
          const shows = meetThrough(pose, spot.x + WATCH_HULL * Math.cos(i * Math.PI / 4), spot.y + 1, spot.z + WATCH_HULL * Math.sin(i * Math.PI / 4), aspect, size)
          seen = shows.ahead > .1 && shows.at > 0 && shows.at < 1
        }
        if (!seen) return { pose, share: tall / (2 * back * MEET_LENS) }
      }
    }
  }
  return undefined
}

/**
 * Where a point shows through a portrait's lens: its share of the width from the left and of the height from the bottom, and
 * how far before the lens it is, metres. For a screen `aspect` wide for its height.
 */
export function meetThrough(pose: MeetPose, x: number, y: number, z: number, aspect: number = MEET_ASPECT, size?: number): { at: number; up: number; ahead: number } {
  const dx = size ? wrapCoord(x - pose.x, size) : x - pose.x, dz = size ? wrapCoord(z - pose.z, size) : z - pose.z, dy = y - pose.y
  const along = -Math.sin(pose.yaw) * dx - Math.cos(pose.yaw) * dz, across = Math.cos(pose.yaw) * dx - Math.sin(pose.yaw) * dz
  const c = Math.cos(pose.pitch), s = Math.sin(pose.pitch), ahead = along * c + dy * s
  return { at: .5 + across / (2 * ahead * MEET_LENS * aspect), up: .5 + (dy * c - along * s) / (2 * ahead * MEET_LENS), ahead }
}

/** Whether the lens of that camera stands under a tree's boughs, or looks through one within a few metres on its way to the animal. */
export function meetCrowned(ground: MeetGround, x: number, y: number, z: number, heading: number, animal: { x: number; z: number },
  arm: number = MEET_CAMERA_BACK): boolean {
  const eye = meetEye(ground, x, y, z, heading, arm), size = ground.size
  if (meetBoughs(ground, eye, animal)) return true
  if (!ground.clear) return false
  if (ground.clear(eye.x, eye.z, MEET_CROWN) === false) return true
  const dx = size ? wrapCoord(animal.x - eye.x, size) : animal.x - eye.x, dz = size ? wrapCoord(animal.z - eye.z, size) : animal.z - eye.z
  const length = Math.hypot(dx, dz)
  // Short of the animal, which may stand at a tree, and of the vehicle's own place, which the start has already cleared.
  for (let d = CROWN_BESIDE; d <= Math.min(CROWN_AHEAD, length - SIGHT_SHORT - CROWN_BESIDE); d += CROWN_BESIDE) {
    if (ground.clear(eye.x + dx * d / length, eye.z + dz * d / length, CROWN_BESIDE) === false) return true
  }
  return false
}

/**
 * Whether an animal stands in shadow: the ground rises over the line from the middle of it to
 * the sun within 240 m, or a trunk or a rock stands within a metre and a half of that line in
 * the first 14 m. A tree is taken for tall enough to shade what stands that near it.
 */
export function meetShaded(ground: MeetGround, animal: { x: number; y: number; z: number; tall?: number }, sun: MeetSun): boolean {
  const size = ground.size, y = animal.y + (animal.tall ?? MEET_BACK) / 2
  for (let d = 2; d <= SHADE_FAR; d += d < 30 ? 2 : 6) {
    const x = size ? wrapCoord(animal.x + sun.x * d, size) : animal.x + sun.x * d, z = size ? wrapCoord(animal.z + sun.z * d, size) : animal.z + sun.z * d
    if (ground.heightAt(x, z) > y + sun.rise * d) return true
    if (d <= SHADE_TREE && ground.clear?.(x, z, SHADE_GIRTH) === false) return true
  }
  return false
}

/**
 * Where an animal shows in the first picture of a start: its share of the width from the left
 * (`at`), the shares of the height from the bottom its head and its feet reach, the share of the
 * height it stands, and how far ahead of the camera it is, metres. For a screen `aspect` wide for its height.
 */
export function meetPicture(ground: MeetGround, spot: { x: number; y: number; z: number; look: number; arm?: number; tip?: number },
  animal: { x: number; y: number; z: number; tall?: number }, aspect: number = MEET_ASPECT): { at: number; head: number; foot: number; share: number; ahead: number } {
  const tip = spot.tip ?? 0, eye = meetEye(ground, spot.x, spot.y, spot.z, spot.look, spot.arm, tip), size = ground.size
  const dx = size ? wrapCoord(animal.x - eye.x, size) : animal.x - eye.x, dz = size ? wrapCoord(animal.z - eye.z, size) : animal.z - eye.z
  // Forward along the camera's line is (-sin, -cos), and its right (cos, -sin). As far off as it is drawn, which on a round planet is further than the ground says.
  const drawn = 1 / meetFlat(ground, animal.y)
  const along = (-Math.sin(spot.look) * dx - Math.cos(spot.look) * dz) * drawn, across = (Math.cos(spot.look) * dx - Math.sin(spot.look) * dz) * drawn
  const tall = animal.tall ?? MEET_BACK, c = Math.cos(tip), s = Math.sin(tip)
  // A point so far over the animal's feet, in the tipped camera's own frame: how far ahead of the lens, and its share of the height.
  const seen = (over: number) => {
    const dy = animal.y + over - eye.y, depth = along * c - dy * s
    return { depth, up: .5 + (along * s + dy * c) / (2 * depth * MEET_LENS) }
  }
  const foot = seen(0), head = seen(tall)
  return { at: .5 + across / (2 * foot.depth * MEET_LENS * aspect), head: head.up, foot: foot.up, share: head.up - foot.up, ahead: foot.depth }
}

/**
 * How far the camera's line is tipped for a start, radians, so that the animal's feet stand clear
 * of what covers the foot of the picture (`meetFloor`): 0 where a level camera already shows them
 * so, else up by a degree at a time, which lowers the lens on its arm and lifts a near animal in
 * the picture. It stops short of a lens too near the ground, a head out of the top of the
 * picture and ground come between. Only for an animal that says how tall it is.
 */
export function meetTip(ground: MeetGround, spot: { x: number; y: number; z: number; look: number; arm: number; seen: boolean },
  animal: { x: number; y: number; z: number; tall?: number }, aspect: number = MEET_ASPECT): number {
  if (animal.tall === undefined || !spot.seen) return 0
  const floor = meetFloor(aspect), step = Math.PI / 180
  let tip = 0
  for (let t = 0; t >= -MEET_LOOK_UP - 1e-9; t -= step) {
    const picture = meetPicture(ground, { ...spot, tip: t }, animal, aspect)
    if (t < 0) {
      const eye = meetEye(ground, spot.x, spot.y, spot.z, spot.look, spot.arm, t)
      const under = Math.max(ground.heightAt(eye.x, eye.z), ground.liquidHeightAt(eye.x, eye.z))
      if (!(eye.y >= under + MEET_EYE_LEAST) || !meetArmClear(ground, spot.x, spot.y, spot.z, spot.look, spot.arm, t) || picture.head > PICTURE_HEAD || !meetSees(ground, spot.x, spot.y, spot.z, spot.look, animal, false, spot.arm, t)) break
    }
    tip = t
    if (picture.foot >= floor) break
  }
  return tip
}

/**
 * Whether an animal that says how tall it is shows its feet under what covers the foot of the picture (`meetFloor`) from a
 * start, however its line is tipped. With `tip`, for the line tipped so far and no further.
 */
export function meetLow(ground: MeetGround, spot: { x: number; y: number; z: number; look: number; arm: number; seen: boolean },
  animal: { x: number; y: number; z: number; tall?: number }, aspect: number = MEET_ASPECT, tip: number = meetTip(ground, spot, animal, aspect)): boolean {
  return animal.tall !== undefined && meetPicture(ground, { ...spot, tip }, animal, aspect).foot < meetFloor(aspect) - 1e-9
}

/**
 * What the chase camera asks of the ground under an arm that is tipped (core/ChaseCamera.ts, `armLift`, `constrainCamera` and
 * the ring round its lens): `MEET_ARM_CLEAR` metres of air under every point of the line from the point it turns about to the
 * lens, past the first `MEET_ARM_FROM` of it, and under the lens and `MEET_LENS_RING` metres round it. A line tipped up from
 * lower brings the whole arm down toward the ground, not only its lens: a goat's line tipped 11 degrees on a 15 m arm passed
 * the test at the lens, and the camera lifted itself 1.25 m and came in 3 m in the first frame (the film of the camera, 24
 * December 2026). The camera's own clearance is 1.2 m; a tenth more here, so the line is never tipped to its edge.
 */
export const MEET_ARM_CLEAR = 1.3, MEET_ARM_FROM = .2, MEET_LENS_RING = 1.2

/**
 * Whether the ground and the water leave the chase camera's arm that room, for a vehicle started at (x, y, z) whose camera
 * looks along `heading` on an arm that long, tipped by `tip`: so it neither lifts nor draws in by itself.
 */
export function meetArmClear(ground: MeetGround, x: number, y: number, z: number, heading: number, arm: number = MEET_CAMERA_BACK, tip = 0): boolean {
  const lift = meetCameraUp(arm) - MEET_RIDE, bx = Math.sin(heading), bz = Math.cos(heading), size = ground.size
  // The point the camera turns about, over the vehicle, and the lens at the end of its arm: as `meetEye` has them.
  const py = y + MEET_RIDE + lift * Math.cos(tip), ly = py + arm * Math.sin(tip), flat = meetFlat(ground, ly)
  const pb = -lift * Math.sin(tip) * flat, lb = pb + arm * Math.cos(tip) * flat
  const over = (px: number, pz: number) => {
    const wx = size ? wrapCoord(px, size) : px, wz = size ? wrapCoord(pz, size) : pz
    return Math.max(ground.heightAt(wx, wz), ground.liquidHeightAt(wx, wz))
  }
  const steps = Math.max(4, Math.ceil(arm * 2))
  for (let i = Math.floor(steps * MEET_ARM_FROM); i <= steps; i++) {
    const k = i / steps, back = pb + (lb - pb) * k
    if (!(over(x + bx * back, z + bz * back) <= py + (ly - py) * k - MEET_ARM_CLEAR)) return false
  }
  const cx = x + bx * lb, cz = z + bz * lb
  for (let a = 0; a < 6; a++) if (!(over(cx + Math.cos(a * Math.PI / 3) * MEET_LENS_RING, cz + Math.sin(a * Math.PI / 3) * MEET_LENS_RING) <= ly - MEET_ARM_CLEAR)) return false
  return true
}

/**
 * Whether one more of the animal's herd is in the picture from there, where it has a herd: ahead
 * of the camera, left of the panel, and not behind the ground. An animal asked for by name is
 * better met among its own than alone at the edge of them.
 */
export function meetSeesHerd(ground: MeetGround, x: number, y: number, z: number, heading: number, animal: Pick<Whereabouts, 'herd'>,
  arm: number = MEET_CAMERA_BACK): boolean {
  const herd = animal.herd
  if (!herd?.length) return true
  const eye = meetEye(ground, x, y, z, heading, arm), size = ground.size
  const fx = -Math.sin(heading), fz = -Math.cos(heading), rx = Math.cos(heading), rz = -Math.sin(heading)
  for (const other of herd) {
    const dx = size ? wrapCoord(other.x - eye.x, size) : other.x - eye.x, dz = size ? wrapCoord(other.z - eye.z, size) : other.z - eye.z
    const ahead = dx * fx + dz * fz, across = dx * rx + dz * rz
    if (!(ahead > 0) || ahead * ahead + across * across > HERD_FAR * HERD_FAR) continue
    const turn = Math.atan2(across, ahead)
    if (turn < -HERD_LEFT || turn > HERD_RIGHT) continue
    const under = ground.heightAt(other.x, other.z)
    if (Number.isFinite(under) && sight(ground, eye, other.x, under + MEET_BACK, other.z)) return true
  }
  return false
}

/**
 * Whether the chase camera has room behind a vehicle started at (x, y, z) when it looks along `heading`: the
 * ground does not rise into the line from the roof to the camera, and no trunk or rock stands
 * within `MEET_CAMERA_SIDE` of it. Against a bank the camera rides up and looks over the car
 * (the Yeti link, 24 December 2026: the family in the picture and no buggy); among trunks it
 * swings round to the side (the deer link the same day: the buggy side on, the deer at the edge).
 */
export function meetCameraRoom(ground: MeetGround, x: number, y: number, z: number, heading: number, arm: number = MEET_CAMERA_BACK): boolean {
  const bx = Math.sin(heading), bz = Math.cos(heading), size = ground.size
  // The whole of the arm: ten metres for the camera's own, and as far as a longer one reaches.
  const up = meetCameraUp(arm), length = arm * meetFlat(ground, y + up), reach = Math.max(MEET_CAMERA_CLEAR, Math.ceil(length + .75))
  for (let back = 1; back <= reach; back++) {
    const px = size ? wrapCoord(x + bx * back, size) : x + bx * back, pz = size ? wrapCoord(z + bz * back, size) : z + bz * back
    const under = Math.max(ground.heightAt(px, pz), ground.liquidHeightAt(px, pz))
    // Half a metre at the tail, and at the camera a metre under it.
    if (!(under <= y + .5 + (up - 1.5) * back / length)) return false
    if (back >= 2 && ground.clear?.(px, pz, MEET_CAMERA_SIDE) === false) return false
  }
  return true
}

/**
 * The band a start is first looked for in, metres from the animal: 6 to 9; 5 to 7 for a small
 * animal (`MEET_SMALL`); 8 to 11 for a big one (`MEET_BIG`), so the whole of it is in the
 * picture; 25 to 35 for a big swimmer. A family that says how far (`reach`) has its own band.
 */
export function meetBand(animal: Pick<Whereabouts, 'keep' | 'reach' | 'tall' | 'afloat'>): [number, number] {
  // One met for the picture: as near as its family lets a vehicle come, and three metres of room to find a place in.
  if (meetFramed(animal)) { const near = Math.max(MEET_CLOSEST, animal.keep ?? 0); return [near, near + 3] }
  const from = Math.max(MEET_SMALL, animal.keep ?? MEET_NEAREST)
  if (animal.reach !== undefined && animal.reach > from) return [from, animal.reach]
  return [from, from + (from >= 20 ? 10 : from < MEET_NEAREST ? 2 : 3)]
}
/** True for an animal that is met for the picture: it says how tall it stands, has no band of its own, and is not of the water. */
export const meetFramed = (animal: Pick<Whereabouts, 'reach' | 'tall' | 'afloat'>): boolean =>
  animal.tall !== undefined && animal.tall > 0 && animal.reach === undefined && !animal.afloat

/**
 * The least upward part of the normal a start may have, by search: a slope under 12 degrees
 * across the length of the vehicle beside the animal, under 20 in the wider search, and 25 in the
 * search that has run out of benches. A vehicle left alone on a bank slides, and on a cliff face
 * rolls off before its driver has looked round, so nothing steeper is taken while anything
 * gentler is within reach. (The figures are the lane's, 24 December 2026, after a buggy slid down
 * a deer's bank; none has been measured against a braked vehicle.)
 */
export const MEET_BENCH = Math.cos(12 * Math.PI / 180), MEET_EASY = Math.cos(20 * Math.PI / 180), MEET_LEVEL = Math.cos(25 * Math.PI / 180)
/**
 * What the very last search accepts, when no ground within 130 m is that gentle: anything a
 * vehicle can be put on at all. The arrival's own check (`probePlayerMaterialization`,
 * net/index.ts) moves a start off anything under .65, so this stays above it and the start is
 * where the line in the console says.
 */
export const MEET_STAND = .68
/** Water under the hull for a start afloat, metres; room clear of trunks and rocks round a start, and the least the last search keeps. */
export const MEET_DRAUGHT = 1, MEET_ROOM = 4, MEET_HULL = 3
/** How far each way the ground under a start is measured, metres: a vehicle's length. */
export const MEET_REACH = 3

/**
 * The copy of a place inside the world, or undefined for a place that is not a finite one.
 *
 * A pod's or a flock's path over a world that repeats runs on without end, and its family brings
 * it back inside only where it draws it: asked late in a room's life, the plan answers billions
 * of metres away. This is the one place that is put right, for every family.
 */
export function meetWithin(at: Whereabouts, size: number | undefined): Whereabouts | undefined {
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || !Number.isFinite(at.z)) return undefined
  const hx = Number.isFinite(at.hx) ? at.hx : 1, hz = Number.isFinite(at.hz) ? at.hz : 0
  return size ? { ...at, x: wrapCoord(at.x, size), z: wrapCoord(at.z, size), hx, hz } : { ...at, hx, hz }
}

const refuse = (tally: MeetTally | undefined, rule: MeetRule): number => {
  if (tally) tally[rule] = (tally[rule] ?? 0) + 1
  return NaN
}

/**
 * The height of the surface a visit may start on at a point, or NaN where it may not: lava, rock,
 * a tree, a slope, a lip, and water unless the start is `onWater`, which wants water deep enough.
 * `footing` is the rule of the searches that have run out of benches: no lip test, and the least
 * upward part of the normal they take (`MEET_LEVEL`, then `MEET_STAND`). Without it the place
 * must be a bench: no steeper than `bench` where the vehicle stands and across its length.
 */
export function meetSurface(ground: MeetGround, x: number, z: number, onWater: boolean, tally?: MeetTally, footing?: number,
  bench: number = MEET_BENCH): number {
  const anyFooting = footing !== undefined
  const half = ground.size ? ground.size / 2 : Infinity
  if (!(Math.abs(x) <= half && Math.abs(z) <= half)) return refuse(tally, 'outside the world')
  const y = ground.heightAt(x, z)
  if (!Number.isFinite(y)) return refuse(tally, 'no ground')
  if (ground.lavaAt(x, z)) return refuse(tally, 'lava')
  if (ground.clear?.(x, z, anyFooting ? MEET_HULL : MEET_ROOM) === false) return refuse(tally, 'a rock or a tree')
  const liquid = ground.liquidHeightAt(x, z)
  if (onWater) return liquid > y + MEET_DRAUGHT ? liquid : refuse(tally, 'no open water')
  if (liquid > y + .15) return refuse(tally, 'water')
  if (!(ground.upAt(x, z) >= (footing ?? bench))) return refuse(tally, 'too steep')
  if (anyFooting) return y
  // No steeper than that for a vehicle's length each way, so the start is not on a lip, a bank or against a wall.
  const step = MEET_REACH * Math.sqrt(1 - bench * bench) / bench + .2
  for (let i = 0; i < 4; i++) {
    const dx = i === 0 ? MEET_REACH : i === 1 ? -MEET_REACH : 0, dz = i === 2 ? MEET_REACH : i === 3 ? -MEET_REACH : 0
    if (!(Math.abs(ground.heightAt(x + dx, z + dz) - y) < step)) return refuse(tally, 'a ledge')
  }
  return y
}

/** What the search found: the animal's place inside the world, a start if there is one, and what stood in the way. */
export interface MeetFound {
  animal: Whereabouts
  spot?: MeetSpot
  /**
   * Places turned down, by rule. With a start, those the wanted searches refused before it was
   * found (empty when the first search found it); with none, those the last search refused.
   */
  refused: MeetTally
}

/**
 * A place to start a visit beside the animal, with the animal plain in the first picture.
 *
 * In which metres each number lives: the picture's (how far `ahead` of the lens, the arm, a ring's `apart`, a share of the
 * height) are metres as the round planet draws them; the ground's (x, z, a family's `keep`, a herd's spacing, `MeetSpot.distance`)
 * are the world's own. `meetFlat` turns one into the other, and at the sea they are the same.
 *
 * The picture comes first (`MEET_AT`). Every place tried is a camera, a vehicle 9.25 m ahead of it
 * in the middle of the picture and the animal `MEET_AT` of the way across from the left. An animal
 * that says how tall it is (`Whereabouts.tall`) is put as far from the camera as makes it a tenth
 * of the picture's height, which is abreast of the vehicle and nearer the camera than it; one
 * that does not is met from its band of distances (`meetBand`), ahead of the nose. Never nearer
 * than its family lets a vehicle come (`keep`). The nose is turned half way from the camera's line
 * toward the animal, 45 degrees at the most.
 *
 * A tenth of the height is a rule, not a wish. Where the vehicle cannot stand that near (a bank, a
 * bear that keeps it eight metres off), the camera stays where the picture wants it and the
 * vehicle stands further along its line, on an arm of up to 16 m (`MEET_ARM_MOST`): every such
 * place, on a bench and then on a bank, is tried before any that shows the animal smaller.
 *
 * Five searches, each wider than the last: those places on a bench, open ground no steeper than
 * 12 degrees with no lip beside it; the same places on ground no steeper than 20, so the animal
 * is still beside the vehicle; then out to 60 m on such ground; then, out to
 * 130 m, the flattest ground under 25 degrees, lip or no lip, because a goat on a ridge has no bench
 * near it and the visit should still start on its mountain; and only when nothing within 130 m is
 * that gentle, the least steep footing a vehicle can be put on at all. Lava, water, the inside of
 * a rock or a tree and a place within 5 m of another of the herd (or as near as the one asked for
 * is met, where that is nearer) are refused by all five. So is a
 * place the whole animal cannot be seen from over the ground (`meetSees`), one that has it off the
 * top or the bottom of the picture, or one with no room behind it for the chase camera
 * (`meetCameraRoom`), unless no place of that slope has all three. A place with nothing solid
 * between the camera and the animal (`meetOpen`) is taken before one with a trunk there, and one
 * with another of its herd in the picture before one without (`meetSeesHerd`).
 *
 * An animal that is walking is met where it will be ten seconds on (`Whereabouts.later`), when
 * the arrival's cover lifts, from a place it does not pass within its own distance of on the way.
 * Where its family says where it goes next (`Whereabouts.after`), a place it stays in the picture
 * from for those seconds is taken before one it walks out of, and none it walks into.
 *
 * An animal of the water is met on the water by a vehicle that `floats`. One that does not
 * float, or finds no open water within 60 m (a narwhal under the sea ice), is offered dry
 * ground or ice by the same three searches. Of the places a start may be, the one most nearly
 * level with the animal or a little above it wins, so a goat on a ledge is met from the ledge's
 * own bench and not from the foot of its cliff; then one on its sunny side (`MeetGround.sunAt`),
 * then one the camera sees its face or its flank from and not its tail.
 *
 * `aspect` is the screen's width over its height: where the animal is put across the picture
 * holds for a phone as for a desktop. On a phone held upright the lowest third of the picture is
 * the drag ring and the buttons, so before any of the five an animal that says how tall it is is
 * looked for whole, its feet over the ring, a little further from the camera where it must be
 * (`WHOLE`). Undefined only when the animal's place is not a finite one.
 */
export function meetFind(animal: Whereabouts, ground: MeetGround, floats = false, aspect: number = MEET_ASPECT): MeetFound | undefined {
  const now = meetWithin(animal, ground.size)
  if (!now) return undefined
  // Where it will be when it is first seen, if its family said; where it is now is then where it comes from.
  const next = now.later && meetWithin({ ...now, ...now.later, later: undefined }, ground.size)
  const at = next ?? now, from0 = next ? { x: now.x, y: now.y, z: now.z } : undefined
  const wanted: MeetTally = {}, last: MeetTally = {}
  const onWater = at.afloat === true && floats
  // Its family's distances are the world's own metres; the picture's rings are drawn ones.
  const flat = meetFlat(ground, at.y), [nearest, furthest] = meetBand(at)
  const side = meetSide(aspect, meetFramed(at)), hull = meetSide(aspect), from = nearest / flat, to = furthest / flat, band = to - from
  let near: Ring[] = [], framed: Ring[] = []
  // As far from the camera as makes it a tenth of the picture's height: the size every place is weighed against.
  const want = meetFramed(at) ? Math.max(MEET_AHEAD_LEAST, at.tall! / (2 * MEET_LENS * MEET_SHARE)) : undefined
  if (want !== undefined) {
    // A tenth or more, on every arm that leaves the vehicle as far off as its family asks: the size is a rule, and the vehicle stands where it can.
    for (const share of FRAMED) {
      const ahead = want * share
      if (ahead < MEET_AHEAD_LEAST) continue
      for (const arm of armsFor(ahead, side, from)) framed.push({ ahead, apart: apartAt(ahead, side, arm), arm })
    }
    // Then smaller, where no such place is fit to start on.
    // That far, then a little nearer and a little further, where the vehicle is then inside its band.
    for (const share of FRAMES) {
      const ahead = want * share, apart = apartAt(ahead, side)
      if (ahead >= MEET_AHEAD_LEAST && apart >= from && apart <= to) near.push({ ahead, apart, arm: MEET_CAMERA_BACK })
    }
    // And as near as its family lets a vehicle come, out to three metres more: ahead of the nose, or behind the door.
    for (let more = 0; more <= 3; more++) near.push(...ringsAt(from + more, side, true))
  } else {
    // The middle of the wanted band first; the wider rings never nearer than the band.
    for (const apart of [from + band / 2, from + band / 4, from + band * 3 / 4, from, to]) near.push(...ringsAt(apart, side))
  }
  // Beyond the vehicle, clear of its hull; and then no nearer the animal than its family asks.
  const clear = (rings: readonly Ring[]) => beyondHull(rings, side, hull)
  framed = clear(framed)
  near = clear(near)
  const wide = clear(WIDE.filter(radius => radius > to).flatMap(radius => ringsAt(radius, side))), far = clear(FAR.flatMap(radius => ringsAt(radius, side)))
  const all = [...framed, ...near, ...wide, ...far]
  const look = (rings: readonly Ring[], by: MeetSearch, afloat: boolean, tally: MeetTally | undefined, inView = true, whole = false, lens?: Lens) =>
    rings.length ? search(at, from0, nearest, ground, rings, by, afloat, tally, side, aspect, by === 'near' || by === 'easy' ? want : undefined, inView, whole, lens) : undefined
  // One that watches the vehicle: the vehicle's own camera behind it, the vehicle, the lens and then the animal, all on one side of it.
  // So its face is to the lens, and when the controls are touched the view goes back over the vehicle and never round the animal.
  const watching = (): MeetSpot | undefined => {
    if (!(at.watches || at.faces) || want === undefined || onWater) return undefined
    const least = Math.max(from, watchOff(at.tall!) / flat), rings: Ring[] = [], b = MEET_CAMERA_BACK, lean = 1 + WATCH_SIDE * WATCH_SIDE
    for (let more = 0; more <= 3; more++) {
      const apart = least + more, ahead = (b + Math.sqrt(Math.max(0, b * b - lean * (b * b - apart * apart)))) / lean
      rings.push({ ahead, apart, arm: b, side: WATCH_SIDE })
    }
    const lens: Lens = (x, y, z, line, arm) => meetWatch(ground, { x, y, z, look: line, arm }, at, aspect)?.pose
    // With the sun behind the lens where there is such a place. A small one is met on a bank for it; for a large one a bench comes first.
    const sun = ground.sunAt?.(at.x, at.z), away = (d: number) => ground.size ? wrapCoord(d, ground.size) : d
    const lit: Lens = (x, y, z, line, arm) => {
      const pose = lens(x, y, z, line, arm), dx = pose ? away(pose.x - at.x) : 0, dz = pose ? away(pose.z - at.z) : 0
      return pose && sun && dx * sun.x + dz * sun.z > WATCH_SUNNY * Math.hypot(dx, dz) ? pose : undefined
    }
    const on = (by: MeetSearch, eye: Lens) => look(rings, by, false, wanted, false, false, eye)
    if (!sun) return on('near', lens) ?? on('easy', lens)
    return at.tall! < MEET_PORTRAIT_UNDER ? on('near', lit) ?? on('easy', lit) ?? on('near', lens) ?? on('easy', lens)
      : on('near', lit) ?? on('near', lens) ?? on('easy', lit) ?? on('easy', lens)
  }
  // One too small to show from behind the vehicle: a lens of its own beside it, the vehicle behind it on the same line (`meetPortrait`).
  const portrait = (): MeetSpot | undefined => {
    if (want === undefined || onWater || !(at.tall! < MEET_PORTRAIT_UNDER)) return undefined
    const back = meetPortraitBack(at.tall!), swings = aspect < 1 ? [0] : [PORTRAIT_SWING, -PORTRAIT_SWING, 0]
    // Beside the animal on one side, and where a trunk or a bank is in the way there, on the other.
    const lens: Lens = (x, y, z, line, arm) => {
      // One that watches the vehicle is seen from the vehicle's side, or not by a lens of its own at all.
      if (at.watches || at.faces) return meetWatch(ground, { x, y, z, look: line, arm }, at, aspect)?.pose
      for (const swing of swings) {
        const pose = meetPortrait(ground, { x, y, z, look: line }, at, aspect, swing)
        if (pose) return pose
      }
      return undefined
    }
    // The vehicle as near as its family lets one come, and three metres of room to find a place in; the chase camera's own
    // place, which the view eases back to, is behind the lens on the same line.
    const least = aspect < 1 ? Math.max(from, PORTRAIT_TALL_OFF - back) : from, rings: Ring[] = []
    for (let more = 0; more <= 3; more++) {
      const apart = least + more, ahead = Math.max(back + 1, MEET_CAMERA_BACK - apart)
      rings.push({ ahead, apart, arm: ahead + apart, side: 0 })
    }
    return look(rings, 'near', false, wanted, false, false, lens) ?? look(rings, 'easy', false, wanted, false, false, lens)
  }
  // The first that is free of boughs; where none is, the first of all.
  const clean = (...searches: (() => MeetSpot | undefined)[]): MeetSpot | undefined => {
    let least: MeetSpot | undefined
    for (const one of searches) {
      const got = one()
      if (got && !got.crowned) return got
      least ??= got
    }
    return least
  }
  // A phone held upright: the largest picture that has its feet over the drag ring, on a bench and then on a bank (`WHOLE`).
  const upright = (): MeetSpot | undefined => {
    if (want === undefined || !(aspect < 1) || onWater) return undefined
    let least: MeetSpot | undefined
    for (const share of WHOLE) {
      const ahead = want * share
      if (ahead < MEET_AHEAD_LEAST) continue
      const rings = clear(armsFor(ahead, side, from).map(arm => ({ ahead, apart: apartAt(ahead, side, arm), arm })))
      const got = clean(() => look(rings, 'near', false, wanted, true, true), () => look(rings, 'easy', false, wanted, true, true))
      if (got && !got.crowned) return got
      least ??= got
    }
    return least
  }
  const spot = (onWater ? look(near, 'near', true, wanted) ?? look(wide, 'wide', true, wanted) : undefined)
    ?? watching()
    ?? portrait()
    // A tenth of the height first, on a bench and then on a bank a vehicle holds on, before any smaller picture.
    ?? clean(upright, () => look(framed, 'near', false, onWater ? undefined : wanted), () => look(framed, 'easy', false, onWater ? undefined : wanted))
    ?? look(near, 'near', false, onWater ? undefined : wanted)
    // Beside it still, on the ground the wider search takes, before going further off for a bench.
    ?? look(near, 'easy', false, onWater ? undefined : wanted)
    ?? look(wide, 'wide', false, onWater ? undefined : wanted)
    // Ground a vehicle holds on, in view of the animal or not, before any that it may roll from.
    ?? look(all, 'flattest', false, undefined)
    ?? look(all, 'flattest', false, undefined, false)
    ?? look(all, 'steepest', false, last)
    ?? look(all, 'steepest', false, undefined, false)
  // The line is tipped last, for the place that was chosen: it moves nothing but the lens on its arm.
  if (spot && !spot.pose) spot.tip = meetTip(ground, spot, at, aspect)
  if (spot && !spot.pose && aspect < 1 && meetFramed(at) && spot.seen) spot.low = meetLow(ground, spot, at, aspect, spot.tip)
  // The same lens for a start the ordinary search found; and how large it shows the animal, and where, for every start that has it.
  const watch = spot && (at.watches || at.faces) && !at.afloat ? meetWatch(ground, spot, at, aspect) : undefined
  if (spot && watch) { spot.pose = watch.pose; spot.share = watch.share; spot.at = aspect < 1 ? .5 : WATCH_AT; spot.low = undefined }
  // Where it stands is its own affair: a start only says whether that is in the sun, for choosing between two of its kind.
  const sun = spot && !at.afloat ? ground.sunAt?.(at.x, at.z) : undefined
  if (spot && sun) spot.shaded = meetShaded(ground, at, sun)
  return { animal: at, spot, refused: spot ? spot.by === 'near' && !meetSmall(spot) ? {} : wanted : last }
}

/** True for a start whose animal says how tall it is and shows smaller than a tenth of the picture's height. */
export const meetSmall = (spot: Pick<MeetSpot, 'share'>): boolean => spot.share !== undefined && spot.share < MEET_SHARE - 1e-6

/**
 * How good a start is, for choosing between two animals of a kind: 0 for one found by the first
 * search with the animal in view, a tenth of the height, in the sun and nothing before it, and
 * more for each thing it lacks. A small picture is worse than a bank: `?meet=deer` asks for a deer, not for a
 * certain one, and the next of the herd may stand where it can be shown. On a phone held upright one with
 * its feet under the drag ring is worse than any that is whole, and a whole one a little smaller than a
 * tenth is worse than a tenth on a bank by one.
 */
export function meetRank(spot: MeetSpot | undefined): number {
  if (!spot) return 99
  return (spot.by === 'near' ? 0 : spot.by === 'easy' ? 4 : spot.by === 'wide' ? 8 : spot.by === 'flattest' ? 12 : 16)
    + (meetSmall(spot) ? spot.low === false ? 5 : 6 : 0) + (spot.low ? 10 : 0) + (spot.seen ? 0 : 2) + (spot.open ? 0 : 1) + (spot.shaded ? 1 : 0)
    // Behind a clean picture of any other of its kind beside the vehicle, a small one too: boughs before the lens are no picture of it.
    + (spot.crowned ? 7 : 0)
    // One that walks out of the picture is behind one on a bank that stays in it, and before one too small to see.
    + (spot.leaves ? 4.5 : 0)
}

/** The start alone: see `meetFind`. */
export function meetStartAt(animal: Whereabouts, ground: MeetGround, floats = false): MeetSpot | undefined {
  return meetFind(animal, ground, floats)?.spot
}

/** The rule that turned down the most places, as the console line says it; empty when none was. */
export function meetRefused(refused: MeetTally): string {
  let top: MeetRule | undefined, most = 0, all = 0
  for (const rule of Object.keys(refused) as MeetRule[]) {
    const count = refused[rule] ?? 0
    all += count
    if (count > most) { most = count; top = rule }
  }
  return top ? `refused most for ${top}, ${most} of ${all} places` : ''
}

/** Where a lens of its own would stand for a vehicle started there on that line, or undefined where it may not (`meetPortrait`). */
type Lens = (x: number, y: number, z: number, look: number, arm: number) => MeetPose | undefined

function search(animal: Whereabouts, was: { x: number; y: number; z: number } | undefined, keep: number, ground: MeetGround, rings: readonly Ring[],
  by: MeetSearch, onWater: boolean, tally: MeetTally | undefined, side: number, aspect: number, want: number | undefined, inView = true,
  whole = false, lens?: Lens): MeetSpot | undefined {
  const facing = Math.atan2(animal.hz, animal.hx), size = ground.size
  const footing = by === 'flattest' ? MEET_LEVEL : by === 'steepest' ? MEET_STAND : undefined, anyFooting = footing !== undefined
  const herd = animal.herd ?? [], first = rings[0], bench = by === 'near' ? MEET_BENCH : MEET_EASY
  // As near to the others of its herd as to the one asked for, and no nearer than five metres where that one is met from further.
  const crowd = Math.min(MEET_HERD, keep)
  // Where it comes from, from where it will be: the way it walks meanwhile.
  const wx = was ? (size ? wrapCoord(was.x - animal.x, size) : was.x - animal.x) : 0, wz = was ? (size ? wrapCoord(was.z - animal.z, size) : was.z - animal.z) : 0
  const walked = wx * wx + wz * wz
  // And where it goes in the visit's first seconds, from where it will be: the way it walks while it is watched.
  const then = animal.after
  const tx = then ? (size ? wrapCoord(then.x - animal.x, size) : then.x - animal.x) : 0, tz = then ? (size ? wrapCoord(then.z - animal.z, size) : then.z - animal.z) : 0
  const going = tx * tx + tz * tz, stays = aspect < 1 ? STAYS_TALL : STAYS_WIDE
  // Where that is, for the picture: one that only shifts its feet is not asked about.
  const there = then && going > 1 ? { x: size ? wrapCoord(then.x, size) : then.x, y: then.y, z: size ? wrapCoord(then.z, size) : then.z } : undefined
  const sun = ground.sunAt?.(animal.x, animal.z)
  // The picture's metres are drawn ones: on the ground they are this much shorter (`meetFlat`).
  const flat = meetFlat(ground, animal.y)
  let best: MeetSpot | undefined, least = Infinity
  for (const { ahead, apart: radius, arm, side: own } of rings) {
    // The far rings are long: twice the places round them, so a bench is not stepped over.
    const around = radius > 60 ? AROUND * 2 : AROUND
    // How far left of the camera's line the animal is put, and where that is across the picture.
    const left = own ?? side, aside = Math.atan(left), across = .5 - left / (2 * MEET_LENS * aspect)
    // The vehicle from the animal, along the camera's line and to its right; and the nose, turned toward the animal.
    const along = arm - ahead, right = ahead * left, round = Math.atan2(right, -along)
    const beside = Math.min(NOSE_MOST, round * NOSE_SHARE), nose = arm > MEET_CAMERA_BACK ? Math.max(beside, round - NOSE_ABREAST) : beside
    for (let k = 0; k < around; k++) {
      // The camera fans out from straight ahead of the animal: 0, one step to one side, one to the other, two...
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / around
      // The camera's line that has the animal `ahead` along it and `ahead * side` to its left, from that side of it.
      const look = Math.PI / 2 - aside - (facing + turn)
      const fx = -Math.sin(look), fz = -Math.cos(look), rx = Math.cos(look), rz = -Math.sin(look)
      const ox = (along * fx + right * rx) * flat, oz = (along * fz + right * rz) * flat
      const x = size ? wrapCoord(animal.x + ox, size) : animal.x + ox, z = size ? wrapCoord(animal.z + oz, size) : animal.z + oz
      const y = meetSurface(ground, x, z, onWater, tally, footing, bench)
      if (!Number.isFinite(y)) continue
      // Not in among the herd: the one asked for is met from outside it.
      let crowded = false
      for (let i = 0; i < herd.length && !crowded; i++) {
        const dx = size ? wrapCoord(herd[i].x - x, size) : herd[i].x - x, dz = size ? wrapCoord(herd[i].z - z, size) : herd[i].z - z
        crowded = dx * dx + dz * dz < crowd * crowd
      }
      if (crowded) { refuse(tally, 'another of its herd'); continue }
      // Nor on the ground the family goes about on, the vehicle's whole hull off it.
      if (animal.home) {
        const dx = size ? wrapCoord(animal.home.x - x, size) : animal.home.x - x, dz = size ? wrapCoord(animal.home.z - z, size) : animal.home.z - z
        if (dx * dx + dz * dz < (animal.home.r + WATCH_HULL) ** 2) { refuse(tally, 'in its way'); continue }
      }
      // Not on its way either: it is not to walk through the vehicle, or up to its tail, before it is seen.
      let apart = 0
      if (walked > .01) {
        const k = Math.min(1, Math.max(0, (ox * wx + oz * wz) / walked))
        if (Math.hypot(ox - wx * k, oz - wz * k) < Math.min(keep, radius * flat) - .01) { refuse(tally, 'in its way'); continue }
        // The angle, from the start, between where it is and where it will be: small is a walk towards or away, in the picture all the way.
        apart = Math.abs(Math.atan2(-ox * (wz - oz) + oz * (wx - ox), -ox * (wx - ox) - oz * (wz - oz)))
      }
      // Nor on the way it goes on: it is not to walk into the vehicle while it is watched.
      if (there) {
        const k = Math.min(1, Math.max(0, (ox * tx + oz * tz) / going))
        if (Math.hypot(ox - tx * k, oz - tz * k) < Math.min(MEET_PASS, keep, radius * flat) - .01) { refuse(tally, 'in its way'); continue }
      }
      // Met by a lens of its own: no place for the lens, no start here.
      const pose = lens?.(x, y, z, look, arm)
      if (lens && !pose) { refuse(tally, 'no room for the camera'); continue }
      let alone = 0, hidden = 0, gone = 0, crowned = false
      if (inView) {
        // Room behind for the chase camera, or the animal is out of the picture however well the place sees it.
        if (!meetCameraRoom(ground, x, y, z, look, arm)) { refuse(tally, 'no room for the camera'); continue }
        // What swims is looked for on the water, and the water hides nothing of the land.
        if (!animal.afloat) {
          // The whole of it where it will be, and its back where it is now, in the first picture.
          if (!meetSees(ground, x, y, z, look, animal, false, arm) || (was && !meetSees(ground, x, y, z, look, was, true, arm))) { refuse(tally, 'out of sight'); continue }
          // Between the list at the top and the controls at the bottom: one high on a ledge is met from further off.
          const eye = meetEye(ground, x, y, z, look, arm), span = 2 * ahead * MEET_LENS
          if (.5 + (animal.y + (animal.tall ?? MEET_BACK) - eye.y) / span > PICTURE_HEAD || .5 + (animal.y - eye.y) / span < PICTURE_FOOT) { refuse(tally, 'out of the picture'); continue }
          // On a long arm the lens is out among the herd: none of them stands at it.
          let lens = false
          for (let i = 0; i < herd.length && !lens && arm > MEET_CAMERA_BACK; i++) {
            const dx = size ? wrapCoord(herd[i].x - eye.x, size) : herd[i].x - eye.x, dz = size ? wrapCoord(herd[i].z - eye.z, size) : herd[i].z - eye.z
            lens = dx * dx + dz * dz < LENS_ROOM * LENS_ROOM
          }
          if (lens) { refuse(tally, 'another of its herd'); continue }
          // One that walks is still in the picture where it will be a few seconds into the visit: before the lens, between
          // the picture's edges, in sight, and not behind the vehicle.
          if (there) {
            const shows = meetPicture(ground, { x, y, z, look, arm }, there, aspect)
            if (!(shows.ahead > 1 && shows.at >= stays[0] && shows.at <= stays[1]) || (shows.ahead > arm && Math.abs(shows.at - .5) < STAYS_HULL)
              || !meetSees(ground, x, y, z, look, there, true, arm)) gone = GONE
          }
          // On a phone held upright: its feet over the drag ring, with the line tipped as far as it may be from there.
          if (whole && meetLow(ground, { x, y, z, look, arm, seen: true }, animal, aspect)) { refuse(tally, 'its feet under the controls'); continue }
          if (!meetSeesHerd(ground, x, y, z, look, animal, arm)) alone = ALONE
          if (!meetOpen(ground, x, y, z, look, animal, arm)) hidden = HIDDEN
          if (meetCrowned(ground, x, y, z, look, animal, arm)) { hidden = CROWNED; crowned = true }
        }
      }
      // From the animal to the lens along the ground is `right` along the camera's right less `ahead` along its line: the flank
      // the picture shows is the lit one when that is toward the sun.
      const dark = sun ? (1 - ((right * rx - ahead * fx) * sun.x + (right * rz - ahead * fz) * sun.z) / Math.hypot(ahead, right)) / 2 * SHADE : 0
      // Its face, its side, and only then its tail.
      const about = Math.abs(turn) * FACE + Math.max(0, Math.abs(turn) - BEHIND) * BACK
      // Level with the animal or a little above it is best; looking up at it from below is worst.
      const rise = y - animal.y, level = onWater ? 0 : rise < 0 ? -rise * 1.5 : Math.max(0, rise - 3)
      // The size it was wanted at, for one met for the picture; else the middle of its band.
      const off = want !== undefined ? Math.abs(ahead - want) * .3 : Math.abs(radius - first.apart) * .15
      const cost = anyFooting
        // Flat first, then near: ten degrees flatter is worth about sixty metres further off.
        ? (1 - ground.upAt(x, z)) * 200 + radius * .2 + Math.abs(turn) * .5 + alone + hidden + dark + gone
        : level + about + dark + off + apart * 2 + alone + hidden + gone + (arm - MEET_CAMERA_BACK) * ARM_COST
      if (cost >= least) continue
      least = cost
      // Both headings are taken from the way out, which holds across the world's seam too.
      best = { x, y, z, heading: look + nose, look, arm, tip: 0, at: across, distance: radius * flat, by, seen: inView || pose !== undefined, open: hidden === 0,
        ...(animal.tall ? { share: animal.tall / (2 * (pose ? meetPortraitBack(animal.tall) : ahead) * MEET_LENS) } : {}), ...(gone ? { leaves: true } : {}), ...(crowned ? { crowned: true } : {}),
        ...(pose ? { pose } : {}) }
    }
  }
  return best
}

// ---------------------------------------------------------------------------------------------
// `?start=X,Z,HEADING`: the same placement for a thing that stays where it is (a grove of glowing
// plants, a cave mouth, a view), which no family answers for.
// ---------------------------------------------------------------------------------------------

/** A place a link asks to start at: world metres, and a compass heading in degrees (0 north, clockwise, as the map shows it). */
export interface StartAsk { x: number; z: number; degrees?: number }

/** What `?start=` holds, or undefined when it is not two or three numbers. */
export function startAsked(raw: string | null | undefined): StartAsk | undefined {
  if (!raw) return undefined
  const parts = raw.split(',').map(part => part.trim())
  if (parts.length < 2 || parts.length > 3 || parts.some(part => part === '')) return undefined
  const [x, z, degrees] = parts.map(Number)
  if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined
  if (parts.length === 2) return { x, z }
  return Number.isFinite(degrees) ? { x, z, degrees } : undefined
}

/** The game's heading (radians about +Y, 0 faces -Z) for a compass heading in degrees: the map's `bearing`, turned about. */
export const headingOf = (degrees: number): number => {
  const turn = ((degrees % 360) + 360) % 360
  return turn === 0 ? 0 : -turn * Math.PI / 180
}

const tidy = (value: number): number => Math.round(value * 10) / 10
/** The link for a place: what a page puts after the address to start a visit there, facing `heading` degrees by the compass. */
export const startLink = (planet: string, seed: number, x: number, z: number, heading?: number): string =>
  `?planet=${planet}&seed=${seed}&start=${tidy(x)},${tidy(z)}${heading === undefined ? '' : `,${tidy(heading)}`}`

/** A start at or beside an asked place: how far it is from that place, and why the place itself would not do. */
export interface StartSpot {
  x: number; y: number; z: number; heading: number
  /** Metres from the asked place: 0 when it is the place itself. */
  moved: number
  why?: MeetRule
}

/** How far out a place to stand is looked for when the asked one will not do, metres, nearest first. */
const START_RINGS = [2, 4, 6, 9, 12, 16, 22, 30, 40, 55, 75, 100, 130] as const

/**
 * The ground a place to start is looked for on, gentlest first, as for an animal: a bench under
 * 12 degrees within 15 m of the asked place, one under 20 within 30 m, then ground under 25
 * degrees, lip or no lip, and last the least steep a vehicle can be put on at all. A link to a
 * plant or a view is worth nothing if the car leaves (the lane lead, 24 December 2026).
 */
const START_TIERS: readonly { bench?: number; footing?: number; within: number }[] = [
  { bench: MEET_BENCH, within: 15 }, { bench: MEET_EASY, within: 30 },
  { footing: MEET_LEVEL, within: MEET_FURTHEST }, { footing: MEET_STAND, within: MEET_FURTHEST },
]
/** How far a place with room for the camera is looked for before one without is taken, metres. */
const START_CAMERA_WITHIN = 30
/** What a place past the asked one costs beside one behind it, in the upward part of the normal: more than a bench varies by. */
const START_PAST = .03

/** The surface a vehicle is seated on at a point: the water for one that floats, else ground of that tier. */
function startSurface(ground: MeetGround, x: number, z: number, floats: boolean, tier: { bench?: number; footing?: number }, tally?: MeetTally): number {
  if (floats) {
    const y = ground.heightAt(x, z), liquid = ground.liquidHeightAt(x, z)
    if (Number.isFinite(y) && liquid > y + .15 && !ground.lavaAt(x, z)) return liquid
  }
  return meetSurface(ground, x, z, false, tally, tier.footing, tier.bench)
}

/**
 * The asked place itself if a vehicle holds there with room behind it for the chase camera, on
 * the ground or, for one that `floats`, on the water; else the nearest place that will do, the
 * flattest at that distance and behind the asked place before past it, so that what was asked
 * for is in front of the nose. Gentle ground is looked for before steep (`START_TIERS`), and on
 * each, a place with room for the camera within 30 m before one without. Facing the asked
 * heading either way. Undefined when nothing within 130 m will do.
 */
export function startNear(ask: StartAsk, ground: MeetGround, floats = false): StartSpot | undefined {
  if (!Number.isFinite(ask.x) || !Number.isFinite(ask.z)) return undefined
  const size = ground.size, inside = (v: number) => size ? wrapCoord(v, size) : v
  const heading = headingOf(ask.degrees ?? 0), x0 = inside(ask.x), z0 = inside(ask.z)
  const fx = -Math.sin(heading), fz = -Math.cos(heading)
  const first: MeetTally = {}
  let why: MeetRule | undefined
  for (const tier of START_TIERS) for (const room of [true, false]) {
    const fits = (x: number, y: number, z: number) => !room || meetCameraRoom(ground, x, y, z, heading)
    const y0 = startSurface(ground, x0, z0, floats, tier, why ? undefined : first)
    if (Number.isFinite(y0) && fits(x0, y0, z0)) return { x: x0, y: y0, z: z0, heading, moved: 0 }
    why ??= Number.isFinite(y0) ? 'no room for the camera' : Object.keys(first)[0] as MeetRule | undefined
    const reach = room ? Math.min(tier.within, START_CAMERA_WITHIN) : tier.within
    for (const radius of START_RINGS) {
      if (radius > reach) break
      // A place about every two metres round the ring.
      const around = Math.min(48, Math.max(8, Math.round(radius * Math.PI)))
      let best: StartSpot | undefined, most = -Infinity
      for (let k = 0; k < around; k++) {
        const a = k / around * Math.PI * 2, ox = Math.cos(a) * radius, oz = Math.sin(a) * radius
        const x = inside(x0 + ox), z = inside(z0 + oz)
        const y = startSurface(ground, x, z, floats, tier)
        if (!Number.isFinite(y) || !fits(x, y, z)) continue
        const score = ground.upAt(x, z) - Math.max(0, ox * fx + oz * fz) / radius * START_PAST
        if (score > most) { most = score; best = { x, y, z, heading, moved: radius, why } }
      }
      if (best) return best
    }
  }
  return undefined
}
