/**
 * Meet an animal: `?meet=goat` starts a visit beside one (#1065).
 *
 * An animal on a two kilometre world is hard to find, and whoever is judging one wants to be
 * standing next to it. The link changes one thing: where the first start of the visit is. In
 * place of the pad the vehicle starts on open ground beside the animal, 6 to 9 m off where the
 * ground allows it (25 to 35 m from a big swimmer), facing it. After
 * that it does nothing: the game never moves a player for where they are, and a rebuild, another
 * world or a reload without the link behaves as it always has. The animals treat this player as
 * they treat anyone.
 *
 * No place is written down here. Each family in `cast.ts` answers "where is one of you at this
 * room time" from the plan it already follows (`CastMember.whereabouts`), so the answer is the
 * same for everyone in the room and moves with the animal.
 */
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { wrapCoord } from '../../../shared/wrap'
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
  /** What the place is, when it is not simply where the animal stands now: for the console line. */
  note?: string
  /**
   * Where it is under the water, when it shows nothing above it for now (a turtle on its dive,
   * a narwhal pod between crossings): a vehicle that dives starts under the water beside this
   * place (`meetUnder`), and every other vehicle beside the place above.
   */
  below?: Whereabouts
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
  goat: { family: 'alpine-valley-fauna', planet: 'alpine', seed: 894493 },
  deer: { family: 'alpine-valley-fauna', planet: 'alpine', seed: canonicalSeed('alpine') },
  yeti: { family: 'glacial-residents', planet: 'ice', seed: canonicalSeed('ice') },
  'polar-bear': { family: 'glacial-residents', planet: 'ice', seed: canonicalSeed('ice') },
  dolphin: { family: 'tropic-sea', planet: 'archipelago', seed: canonicalSeed('archipelago'), afloat: true },
  turtle: { family: 'tropic-sea', planet: 'archipelago', seed: canonicalSeed('archipelago'), afloat: true },
  penguin: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice') },
  seal: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice') },
  'arctic-fox': { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice') },
  narwhal: { family: 'glacial-ice', planet: 'ice', seed: canonicalSeed('ice'), afloat: true },
  'sand-grazer': { family: 'desert-sea', planet: 'desert', seed: canonicalSeed('desert'), afloat: true },
  'sand-ray': { family: 'desert-sea', planet: 'desert', seed: canonicalSeed('desert'), afloat: true },
  'mire-walker': { family: 'mire-sea', planet: 'swamp', seed: canonicalSeed('swamp'), afloat: true },
  'shell-drifter': { family: 'badlands-sea', planet: 'badlands', seed: canonicalSeed('badlands'), afloat: true },
  'basalt-tortoise': { family: 'volcanic-cast', planet: 'volcanic', seed: canonicalSeed('volcanic') },
  emberling: { family: 'obsidian-cast', planet: 'obsidian', seed: canonicalSeed('obsidian') },
  'prairie-dog': { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert') },
  'burrowing-owl': { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert') },
  'fennec-fox': { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert') },
  jerboa: { family: 'drylands-cast', planet: 'desert', seed: canonicalSeed('desert') },
  capybara: { family: 'mire-cast', planet: 'swamp', seed: canonicalSeed('swamp') },
  'black-bear': { family: 'alpine-big', planet: 'alpine', seed: canonicalSeed('alpine') },
  elk: { family: 'alpine-big', planet: 'alpine', seed: canonicalSeed('alpine') },
  'rust-tumbler': { family: 'ares-cast', planet: 'ares', seed: canonicalSeed('ares') },
  'dust-skimmer': { family: 'ares-cast', planet: 'ares', seed: canonicalSeed('ares') },
  eagle: { family: 'alpine-sky', planet: 'alpine', seed: canonicalSeed('alpine') },
  'vent-shrimp': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
  'tube-worm': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
  'lantern-minnow': { at: 'vent', planet: 'archipelago', seed: 8526, afloat: true },
  // The whale sharks are the water's and not the cast's (#717): their own system answers (`at: 'sea'`).
  'whale-shark': { at: 'sea', planet: 'archipelago', seed: canonicalSeed('archipelago'), afloat: true },
} as const satisfies Record<string, { family?: string; at?: 'vent' | 'sea'; planet: string; seed: number; afloat?: boolean }>
export type MeetAnimal = keyof typeof MEET
export const MEET_ANIMALS = Object.keys(MEET) as MeetAnimal[]
/** The vehicle a link is given when it names an animal of the water and no vehicle of its own. */
export const MEET_BOAT = 'hovercraft'
export const meetAfloat = (name: string): boolean => (MEET as Record<string, { afloat?: boolean }>)[name]?.afloat === true
/** True for an animal of the hot vents, which the terrain answers for. */
export const meetAtVent = (name: string): boolean => (MEET as Record<string, { at?: string }>)[name]?.at === 'vent'
/** True for an animal the sea's own systems hold and no family of the cast: the whale shark. */
export const meetInSea = (name: string): boolean => (MEET as Record<string, { at?: string }>)[name]?.at === 'sea'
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
  const pose = newCreaturePose(member.spec.species.legs.length)
  const herd: { x: number; z: number }[] = [], members = plan.groups[group].members
  for (let i = 0; i < members.length; i++) {
    if (i === index) continue
    creaturePose(plan, group, i, t, ground, pose)
    if (Number.isFinite(pose.x) && Number.isFinite(pose.z)) herd.push({ x: pose.x, z: pose.z })
  }
  creaturePose(plan, group, index, t, ground, pose)
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, herd }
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

/** The three searches for a start, in the order they are tried. */
export type MeetSearch = 'near' | 'wide' | 'flattest' | 'steepest'

/** A start beside an animal: a place, the height of the surface there, and a heading (radians about +Y, 0 faces -Z). */
export interface MeetSpot {
  x: number; y: number; z: number; heading: number
  /** Metres from the animal, and the search that found the place. */
  distance: number
  by: MeetSearch
  /** False when no place in reach had the animal in view, and this is the best of those that did not. */
  seen: boolean
}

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
  /** The width of a world that repeats. Every place is brought inside it, and no start is outside it. */
  size?: number
}

/** Why a place is not fit to start on. */
export type MeetRule = 'outside the world' | 'no ground' | 'lava' | 'a rock or a tree' | 'water' | 'no open water' | 'too steep' | 'a ledge'
  | 'another of its herd' | 'out of sight' | 'in its way' | 'no room for the camera'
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
/**
 * A start under the water: this far clear of the bed, this far under the surface (the chase
 * camera rides `MEET_CAMERA_UP` above the hull and stays under it too), no more than this above
 * or below the animal, and no further out than this past its band, since water hides what is far.
 */
export const MEET_OFF_BED = 1.5, MEET_UNDER = 3.5, MEET_DEPTH_APART = 4, MEET_UNDER_PAST = 8
/** How far from a hot vent its link starts, metres, at the bed (the lane lead, 24 December 2026). */
export const MEET_VENT = 8, MEET_VENT_REACH = 12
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
 * How far the vehicle is turned off the line to the animal, radians: the animal shows left of the
 * middle of the picture. Dead ahead, the hull and the arrival beam stand between the chase camera
 * and the animal, and the right of the screen is under the game's panel. Near to, that angle is
 * not enough: at 6 m an animal 18 degrees off the nose has its feet behind the hull, so it is
 * kept `MEET_WIDE` metres to the side of the line through the nose (where a visiting animal
 * stops, `VISIT_BESIDE` in visit.ts).
 */
export const MEET_ASIDE = 18 * Math.PI / 180, MEET_WIDE = 3
/** The turn off the line to an animal `distance` metres away. */
export const meetAside = (distance: number): number => Math.max(MEET_ASIDE, Math.asin(Math.min(1, MEET_WIDE / Math.max(distance, MEET_WIDE))))
/**
 * Where the chase camera sits at a start: metres behind the vehicle and above it. And how high an
 * animal's back and its feet are taken to be.
 */
export const MEET_CAMERA_BACK = 9, MEET_CAMERA_UP = 3, MEET_BACK = .6, MEET_FEET = .25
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

interface Eye { x: number; y: number; z: number }

/** Where the chase camera of a vehicle started at (x, y, z) on `heading` sits. */
function meetEye(ground: MeetGround, x: number, y: number, z: number, heading: number): Eye {
  // Behind the vehicle: its forward is (-sin, -cos) of the heading.
  const cx = x + Math.sin(heading) * MEET_CAMERA_BACK, cz = z + Math.cos(heading) * MEET_CAMERA_BACK
  const under = ground.heightAt(cx, cz)
  return { x: cx, y: Math.max(y + MEET_CAMERA_UP, Number.isFinite(under) ? under + 1 : -Infinity), z: cz }
}

/** Whether the ground leaves the line from the eye to a point open. */
function sight(ground: MeetGround, eye: Eye, tx: number, ty: number, tz: number): boolean {
  const size = ground.size
  const dx = size ? wrapCoord(tx - eye.x, size) : tx - eye.x, dz = size ? wrapCoord(tz - eye.z, size) : tz - eye.z
  const dy = ty - eye.y, steps = Math.max(2, Math.ceil(Math.hypot(dx, dz)))
  for (let i = 1; i < steps; i++) {
    const k = i / steps
    if (ground.heightAt(eye.x + dx * k, eye.z + dz * k) > eye.y + dy * k) return false
  }
  return true
}

/**
 * Whether the chase camera of a vehicle started at (x, y, z) on `heading` sees the whole animal
 * over the ground, its feet as well as its back: a deer behind the crest of a bank is not met,
 * and a goat half over a rise is a few pale dots. With `backOnly`, its back alone. The terrain's
 * heights along the line are the whole test; trees and rocks are thin enough to look round.
 */
export function meetSees(ground: MeetGround, x: number, y: number, z: number, heading: number, animal: { x: number; y: number; z: number }, backOnly = false): boolean {
  const eye = meetEye(ground, x, y, z, heading)
  return sight(ground, eye, animal.x, animal.y + MEET_BACK, animal.z) && (backOnly || sight(ground, eye, animal.x, animal.y + MEET_FEET, animal.z))
}

/**
 * Whether one more of the animal's herd is in the picture from there, where it has a herd: ahead
 * of the camera, left of the panel, and not behind the ground. An animal asked for by name is
 * better met among its own than alone at the edge of them.
 */
export function meetSeesHerd(ground: MeetGround, x: number, y: number, z: number, heading: number, animal: Pick<Whereabouts, 'herd'>): boolean {
  const herd = animal.herd
  if (!herd?.length) return true
  const eye = meetEye(ground, x, y, z, heading), size = ground.size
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
 * Whether the chase camera has room behind a vehicle started at (x, y, z) on `heading`: the
 * ground does not rise into the line from the roof to the camera, and no trunk or rock stands
 * within `MEET_CAMERA_SIDE` of it. Against a bank the camera rides up and looks over the car
 * (the Yeti link, 24 December 2026: the family in the picture and no buggy); among trunks it
 * swings round to the side (the deer link the same day: the buggy side on, the deer at the edge).
 * `under` the water only the bed can be in the way, not the water's surface.
 */
export function meetCameraRoom(ground: MeetGround, x: number, y: number, z: number, heading: number, under = false): boolean {
  const bx = Math.sin(heading), bz = Math.cos(heading), size = ground.size
  for (let back = 1; back <= MEET_CAMERA_CLEAR; back++) {
    const px = size ? wrapCoord(x + bx * back, size) : x + bx * back, pz = size ? wrapCoord(z + bz * back, size) : z + bz * back
    const floor = under ? ground.heightAt(px, pz) : Math.max(ground.heightAt(px, pz), ground.liquidHeightAt(px, pz))
    // Half a metre at the tail, and at the camera a metre under it.
    if (!(floor <= y + .5 + (MEET_CAMERA_UP - 1.5) * back / MEET_CAMERA_BACK)) return false
    if (back >= 2 && ground.clear?.(px, pz, MEET_CAMERA_SIDE) === false) return false
  }
  return true
}

/**
 * The band a start is first looked for in, metres from the animal: 6 to 9; 5 to 7 for a small
 * animal (`MEET_SMALL`); 8 to 11 for a big one (`MEET_BIG`), so the whole of it is in the
 * picture; 25 to 35 for a big swimmer. A family that says how far (`reach`) has its own band.
 */
export function meetBand(animal: Pick<Whereabouts, 'keep' | 'reach'>): [number, number] {
  const from = Math.max(MEET_SMALL, animal.keep ?? MEET_NEAREST)
  if (animal.reach !== undefined && animal.reach > from) return [from, animal.reach]
  return [from, from + (from >= 20 ? 10 : from < MEET_NEAREST ? 2 : 3)]
}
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
 * A place to start a visit beside the animal, facing it.
 *
 * Four searches, each wider than the last: 6 to 9 m off on a bench, open ground no steeper than
 * 12 degrees with no lip beside it (`meetBand`); then out to 60 m on one no steeper than 20; then,
 * out to 130 m, the flattest ground under 25 degrees, lip or no lip, because a goat on a ridge has no bench
 * near it and the visit should still start on its mountain; and only when nothing within 130 m is
 * that gentle, the least steep footing a vehicle can be put on at all. Lava, water, the inside of
 * a rock or a tree and a place within 5 m of another of the herd are refused by all four. So is a
 * place the whole animal cannot be seen from (`meetSees`), or one with no room behind it for the
 * chase camera (`meetCameraRoom`), unless no place of that slope has both. A place with another of
 * its herd in the picture is taken before one without (`meetSeesHerd`).
 *
 * An animal that is walking is met where it will be ten seconds on (`Whereabouts.later`), when
 * the arrival's cover lifts, from a place it does not pass within its own distance of on the way.
 *
 * The vehicle is turned off the line to the animal (`meetAside`), so the animal shows left of the
 * middle of the picture and clear of the hull.
 *
 * An animal of the water is met on the water by a vehicle that `floats`. One that does not
 * float, or finds no open water within 60 m (a narwhal under the sea ice), is offered dry
 * ground or ice by the same three searches. Of the places a start may be, the one most nearly
 * level with the animal or a little above it wins, so a goat on a ledge is met from the ledge's
 * own bench and not from the foot of its cliff; then one in front of it, where its face is.
 *
 * Undefined only when the animal's place is not a finite one.
 */
export function meetFind(animal: Whereabouts, ground: MeetGround, floats = false): MeetFound | undefined {
  const now = meetWithin(animal, ground.size)
  if (!now) return undefined
  // Where it will be when it is first seen, if its family said; where it is now is then where it comes from.
  const next = now.later && meetWithin({ ...now, ...now.later, later: undefined }, ground.size)
  const at = next ?? now, from0 = next ? { x: now.x, y: now.y, z: now.z } : undefined
  const wanted: MeetTally = {}, last: MeetTally = {}
  const onWater = at.afloat === true && floats
  // The middle of the wanted band first; the wider rings never nearer than the band.
  const [from, to] = meetBand(at), band = to - from
  const near = [from + band / 2, from + band / 4, from + band * 3 / 4, from, to], wide = WIDE.filter(radius => radius > to)
  const all = [...near, ...wide, ...FAR]
  const look = (rings: readonly number[], by: MeetSearch, afloat: boolean, tally: MeetTally | undefined, inView = true) =>
    search(at, from0, from, ground, rings, by, afloat, tally, inView)
  const spot = (onWater ? look(near, 'near', true, wanted) ?? look(wide, 'wide', true, wanted) : undefined)
    ?? look(near, 'near', false, onWater ? undefined : wanted)
    ?? look(wide, 'wide', false, onWater ? undefined : wanted)
    // Ground a vehicle holds on, in view of the animal or not, before any that it may roll from.
    ?? look(all, 'flattest', false, undefined)
    ?? look(all, 'flattest', false, undefined, false)
    ?? look(all, 'steepest', false, last)
    ?? look(all, 'steepest', false, undefined, false)
  return { animal: at, spot, refused: spot ? spot.by === 'near' ? {} : wanted : last }
}

/**
 * A start under the water beside an animal that is under it, for a vehicle that dives: in the
 * animal's band, level with it or as near that as the water allows, clear of the bed
 * (`MEET_OFF_BED`) and well under the surface (`MEET_UNDER`), turned so the animal shows left of
 * the middle, with the bed neither between the camera and the animal nor in the camera's own
 * room. Undefined where the water round it is too shallow for that or the bed hides it: the
 * visit then starts on the surface, as for any vehicle that floats.
 *
 * It chooses a place and a depth and nothing more. The arrival puts a hovercraft there
 * (net/index.ts, `submergedStart`), and the craft becomes the submarine by its own rule (#716).
 */
export function meetUnder(animal: Whereabouts, ground: MeetGround): { animal: Whereabouts; spot: MeetSpot } | undefined {
  const now = meetWithin(animal, ground.size)
  if (!now) return undefined
  const at = (now.later && meetWithin({ ...now, ...now.later, later: undefined }, ground.size)) ?? now
  const size = ground.size, half = size ? size / 2 : Infinity, facing = Math.atan2(at.hz, at.hx)
  const [from, to] = meetBand(at), band = to - from
  const rings = [from + band / 2, from + band / 4, from + band * 3 / 4, from, to, ...WIDE.filter(radius => radius > to && radius <= to + MEET_UNDER_PAST)]
  let best: MeetSpot | undefined, least = Infinity
  for (const radius of rings) {
    for (let k = 0; k < AROUND; k++) {
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / AROUND
      const ox = Math.cos(facing + turn) * radius, oz = Math.sin(facing + turn) * radius
      const x = size ? wrapCoord(at.x + ox, size) : at.x + ox, z = size ? wrapCoord(at.z + oz, size) : at.z + oz
      if (!(Math.abs(x) <= half && Math.abs(z) <= half)) continue
      const bed = ground.heightAt(x, z), top = ground.liquidHeightAt(x, z)
      if (!Number.isFinite(bed) || ground.lavaAt(x, z) || !(top - MEET_UNDER >= bed + MEET_OFF_BED)) continue
      if (ground.clear?.(x, z, MEET_ROOM) === false) continue
      // Level with it, or a little above: then held between the bed and the surface.
      const y = Math.min(top - MEET_UNDER, Math.max(bed + MEET_OFF_BED, at.y + .5))
      if (Math.abs(y - at.y) > MEET_DEPTH_APART) continue
      const heading = Math.atan2(ox, oz) - meetAside(radius)
      if (!meetCameraRoom(ground, x, y, z, heading, true) || !meetSees(ground, x, y, z, heading, at)) continue
      const cost = Math.abs(turn) * 1.5 + Math.abs(radius - rings[0]) * .15 + Math.abs(y - at.y) * .5
      if (cost >= least) continue
      least = cost
      best = { x, y, z, heading, distance: radius, by: radius > to ? 'wide' : 'near', seen: true }
    }
  }
  return best && { animal: at, spot: best }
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

function search(animal: Whereabouts, was: { x: number; y: number; z: number } | undefined, keep: number, ground: MeetGround, rings: readonly number[],
  by: MeetSearch, onWater: boolean, tally: MeetTally | undefined, inView = true): MeetSpot | undefined {
  const facing = Math.atan2(animal.hz, animal.hx), size = ground.size
  const footing = by === 'flattest' ? MEET_LEVEL : by === 'steepest' ? MEET_STAND : undefined, anyFooting = footing !== undefined
  const herd = animal.herd ?? [], wantedAt = rings[0], bench = by === 'near' ? MEET_BENCH : MEET_EASY
  // Where it comes from, from where it will be: the way it walks meanwhile.
  const wx = was ? (size ? wrapCoord(was.x - animal.x, size) : was.x - animal.x) : 0, wz = was ? (size ? wrapCoord(was.z - animal.z, size) : was.z - animal.z) : 0
  const walked = wx * wx + wz * wz
  let best: MeetSpot | undefined, least = Infinity
  for (const radius of rings) {
    // The far rings are long: twice the places round them, so a bench is not stepped over.
    const around = radius > 60 ? AROUND * 2 : AROUND
    for (let k = 0; k < around; k++) {
      // Fan out from straight ahead of the animal: 0, one step to one side, one to the other, two...
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / around
      const ox = Math.cos(facing + turn) * radius, oz = Math.sin(facing + turn) * radius
      const x = size ? wrapCoord(animal.x + ox, size) : animal.x + ox, z = size ? wrapCoord(animal.z + oz, size) : animal.z + oz
      const y = meetSurface(ground, x, z, onWater, tally, footing, bench)
      if (!Number.isFinite(y)) continue
      // Not in among the herd: the one asked for is met from outside it.
      let crowded = false
      for (let i = 0; i < herd.length && !crowded; i++) {
        const dx = size ? wrapCoord(herd[i].x - x, size) : herd[i].x - x, dz = size ? wrapCoord(herd[i].z - z, size) : herd[i].z - z
        crowded = dx * dx + dz * dz < MEET_HERD * MEET_HERD
      }
      if (crowded) { refuse(tally, 'another of its herd'); continue }
      // Not on its way either: it is not to walk through the vehicle, or up to its tail, before it is seen.
      let apart = 0
      if (walked > .01) {
        const k = Math.min(1, Math.max(0, (ox * wx + oz * wz) / walked))
        if (Math.hypot(ox - wx * k, oz - wz * k) < keep - .01) { refuse(tally, 'in its way'); continue }
        // The angle, from the start, between where it is and where it will be: small is a walk towards or away, in the picture all the way.
        apart = Math.abs(Math.atan2(-ox * (wz - oz) + oz * (wx - ox), -ox * (wx - ox) - oz * (wz - oz)))
      }
      // Back along the way out is the animal; off that by enough that it shows beside the hull.
      const heading = Math.atan2(ox, oz) - meetAside(radius)
      let alone = 0
      if (inView) {
        // Room behind for the chase camera, or the animal is out of the picture however well the place sees it.
        if (!meetCameraRoom(ground, x, y, z, heading)) { refuse(tally, 'no room for the camera'); continue }
        // What swims is looked for on the water, and the water hides nothing of the land.
        if (!animal.afloat) {
          // The whole of it where it will be, and its back where it is now, in the first picture.
          if (!meetSees(ground, x, y, z, heading, animal) || (was && !meetSees(ground, x, y, z, heading, was, true))) { refuse(tally, 'out of sight'); continue }
          if (!meetSeesHerd(ground, x, y, z, heading, animal)) alone = ALONE
        }
      }
      // Level with the animal or a little above it is best; looking up at it from below is worst.
      const rise = y - animal.y, level = onWater ? 0 : rise < 0 ? -rise * 1.5 : Math.max(0, rise - 3)
      const cost = anyFooting
        // Flat first, then near: ten degrees flatter is worth about sixty metres further off.
        ? (1 - ground.upAt(x, z)) * 200 + radius * .2 + Math.abs(turn) * .5 + alone
        : level + Math.abs(turn) * 1.5 + Math.abs(radius - wantedAt) * .15 + apart * 2 + alone
      if (cost >= least) continue
      least = cost
      // The heading is taken from the way out, which holds across the world's seam too.
      best = { x, y, z, heading, distance: radius, by, seen: inView }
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
