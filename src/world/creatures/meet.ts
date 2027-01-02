/**
 * Meet the Yetis: `?meet=yeti` and `?meet=polar-bear` start a visit beside them (#1012, #1065).
 *
 * The link changes one thing: where the first start of the visit is, and what its first picture shows. After that it does
 * nothing: the game never moves a player for where they are, and a rebuild, another world or a reload without the link behaves
 * as it always has. Nobody of Glacial is moved for it either. Where they are comes from the plan they already follow
 * (`whereabouts` in glacialFauna/index.ts), so the answer is the same for everyone in the room.
 *
 * Two pictures. When the Yeti family sits at its fire, the visit starts on the camp's own parking place with the whole ring
 * before the lens (`meetCamp`). At any other hour, and for a bear, it starts on open ground beside the one that is asked for,
 * and the lens stands on the vehicle's side of it, since both turn their heads to a visitor (`meetFind`).
 */
import { MAX_WORLD_VEHICLES } from '../../../shared/params'
import { wrapCoord, wrapDistance } from '../../../shared/wrap'
import { LINK_POSE_CLEAR, LINK_POSE_FAR, LINK_POSE_GIRTH } from '../../core/linkCamera'
import { drain, type SliceStep } from '../../core/sliced'
import { Vector3 } from 'three/webgpu'
import type { MeetAnswer, MeetPose, MeetSoFar, MeetStart } from '../Terrain'
import type { CreaturePlan } from './plan'
import { creaturePose, newCreaturePose, type CreatureGround } from './pose'

export { MEET, MEET_ANIMALS, meetAnimal, type MeetAnimal, type MeetEntry } from '../meetLinks'

/** The name another of an animal's family answers `whereabouts` by: 1 the first its `herd` lists, 2 the next. No link names one. */
const neighbourName = (animal: string, which: number): string => `${animal}:${which}`
/**
 * Which of `animal`'s family a name asks for: 0 the one a link names, 1 and up the others, `goat:1` the first its `herd` lists.
 * Undefined for any other animal. No link names one; a start does, for the one it was given (`Whereabouts.instead`, `neighbourName`).
 */
export function memberOf(name: string, animal: string): number | undefined {
  if (name === animal) return 0
  const which = name.startsWith(animal + ':') ? Number(name.slice(animal.length + 1)) : 0
  return Number.isInteger(which) && which > 0 ? which : undefined
}

type Place = { x: number; y: number; z: number }

/** The family at its fire: a ring of seats, open toward a parking place that everybody's walk keeps clear of (yetiCamp/life/site.ts). */
export interface MeetCamp {
  hearth: Place
  /** From the fire toward the visitor, a unit vector over the ground. */
  approach: { x: number; z: number }
  parking: { x: number; z: number }
  /** True when the one asked for sits there as the visitor first sees it. */
  seated: boolean
}

/** Another of an animal's family: where it is, and for a family that is met as one the way it faces and its height, metres. */
export interface Relative { x: number; z: number; y?: number; hx?: number; hz?: number; tall?: number }
/**
 * How an animal is shown that never comes near a place a vehicle can stand at, such as an eagle two hundred metres up or dolphins out at
 * sea: by a lens that goes with it and turns with it, while the vehicle waits on dry ground. Only where nothing else will do.
 */
export interface MeetFilm {
  /** The name of the one it shows, where that is another of the family. */
  of?: string
  /** Metres from it to the lens over the ground, for the shape of the screen. */
  back(aspect: number): number
  /** The sides it is tried from, radians round from the way it faces, the wanted one first. */
  sides: readonly number[]
  /** How far over the middle of it the lens stands, metres, for the shape of the screen where that matters. */
  up?: number | ((aspect: number) => number)
  /** The lens goes along with it and does not turn: for one whose way bends all the time. */
  level?: true
  /** The way over the ground such a lens is wanted from, a unit vector, which its `sides` are counted from then. */
  toward?: { hx: number; hz: number }
  /** The place whose nearest dry ground the vehicles wait on. The same at every moment, so that friends agree on it. */
  shore: { x: number; z: number }
  /** Logs lying in the water about it: the lens goes round them, and none lies between it and the animal. */
  wood?: readonly { start: Place; end: Place; radius: number }[]
}
/** Where one animal is, and the way it faces: a unit vector over the ground. */
interface Found extends Place {
  hx: number; hz: number
  /** How long it is, or how wide the pair it stands for, metres, where that asks for a lens further off than its height does. */
  long?: number
  /** The nearest a start may be, metres. */
  keep?: number
  /** Horizontal distance to the lens in metres, independent of the space the vehicle needs. */
  lensDistance?: number | ((aspect: number) => number)
  /** Height of the lens above the subject/bed in metres, e.g. for an elevated view of a ground pattern (#1259). */
  lensUp?: number
  /** True when the lens stays anchored over a fixed site (e.g. a pufferfish sand circle) while the animal moves within it (#1259). */
  fixedLens?: boolean
  /** Extra cost for an otherwise safe view, such as low branches along the subject's way. */
  lensCost?(angle: number, back: number, looks: NonNullable<Whereabouts['looks']>): number
  /** It lives among trees: a lens pays for the boughs before it, and another of its family is met while they cover it. */
  openly?: true
  /** The narrowest its picture may be drawn, in degrees from top to bottom, on a wide screen and on an upright one (`closeUp`). */
  close?: { wide: number; upright: number }
  /** Which of its `looks`, the first and the last, are most likely the visitor's first seconds (`meetSteps` says, for one met `openly`). */
  visit?: readonly [number, number]
  /** Signed angles from its face towards its work, in order of preference, in radians. */
  aside?: readonly number[]
  /** The way it is seen best from, where that is not straight before its face: with what it tends beside it. A unit vector over the ground. */
  best?: { hx: number; hz: number }
  /** The furthest a visitor may park for it to answer them, metres: a start within that goes before any other. */
  within?: number
  /** How tall it stands, metres. */
  tall?: number
  /** Can cross the whole camera range while the cover lifts. Only move a safe start for a better picture. */
  roaming?: boolean
  /** Lives on the seabed under liquid water: parking, lens and line of sight stay beneath the water surface and within water visibility (#1259). */
  underwater?: boolean
  /**
   * Its lens turns with it as well as going along, although the vehicle waits beside it: for a long one whose way bends. A whale shark's
   * lens only slid along, and once she had turned it looked at her tail (27 December 2026).
   */
  abreast?: true
  /** Where the others of its family are, in the order they answer in (`memberOf`): no start is put within `MEET_HERD` of one. */
  herd?: readonly Relative[]
  /** Others about it that are none of its family, with how wide each is, metres: no lens is wanted with one of them before the animal or larger in the picture. */
  among?: readonly { x: number; z: number; wide: number }[]
  film?: MeetFilm
  /** How wide it is across its wings, metres: what makes a bird large in a picture. */
  span?: number
  /**
   * The moment its family is drawn at, room seconds. A family that never jumps makes up a late frame slowly, so it can be drawn many seconds
   * behind the room's clock: an eagle flew 200 m from the lens that went by the clock (27 December 2026). For a lens that goes with it, never for a start.
   */
  drawnAt?: number
  /** Where the game draws it at this moment, for one whose drawn course can leave its timetable: for a lens that goes with it, never for a start. */
  drawn?(): (Place & { hx?: number; hz?: number }) | undefined
  /** Where it stands and the way it faces at each of `LOOKS`, while a visitor may be looking (`meetReply` asks). */
  looks?: readonly { x: number; z: number; hx: number; hz: number; y?: number; tall?: number; herd?: readonly Relative[]; among?: Found['among'] }[]
  /**
   * How many of its `herd` are to be whole in the picture with it, for a family that is met as one. Its lens steps back for them as
   * long as the animal stays over `MEET_LEAST`, and of all its starts the one whose picture holds them longest is taken (`companyIn`).
   */
  company?: number
  /** On an upright phone the lens is for the one that is met: its `company` is in the picture only if it stands near, and the one the link names goes before any other that stands clear. */
  uprightAlone?: true
  /** Its family's own ground, worked out only when a start is looked for. */
  about?(): MeetAbout
}
/** One that is met by itself or with its family. */
interface Met { instead?: undefined; lives?: undefined }
/** One that may have no room beside it, with others to be met in its place. Whoever names those says where its herd lives, or this does not typecheck. */
interface OneOfMany {
  /**
   * The names of others a link may meet in its place, in the order they are tried, where it has no lens or is without its `company`:
   * another of its family, or another family of its kind. Each answers `whereabouts` by that name.
   */
  instead: readonly string[] | undefined
  /** Where its herd lives and never leaves. The places round it are given out by this (`herdSeats`): without it two friends could get one. */
  lives: { x: number; z: number }
}
export type Whereabouts = Found & (Met | OneOfMany)

/** What a start beside a family has to know of it. */
export interface MeetAbout {
  /** Where its home is, east, metres: it keeps the hours of the sun there. */
  home: number
  /** The hour by that sun a visit opens at when the link names none, where it is best seen at one. */
  hour?: number
  /** Park across the line of sight to keep a night visitor's beams off the subject. */
  parkAcross?: boolean
  /** Where the family walks in the next while (`planWay`): no start is put on it. */
  way: readonly { x: number; z: number }[]
  /** Extra room for animals whose field would lift them over a vehicle beside the path. */
  wayRoom?: number
  camp?: MeetCamp
  /** A fixed centre for dry parking even while the swimmers move. */
  pool?: { x: number; z: number; water: number }
  /** A low obstacle like a pond keeps a car off it but leaves the lens above it clear. */
  solids?: readonly { x: number; z: number; radius: number; low?: boolean }[]
  /** A place chosen for looking at it: where the vehicle is put, where the lens stands and what it looks at. */
  view?: {
    entry: { x: number; z: number }; eye: Place; aim: Place
    /** Open water beside the school, in order of the flanks visible on arrival. */
    lanes?(arrival: number): readonly Place[]
    /** Optional field of view in degrees for a small subject on a wide screen. */
    fov?: number
    /** Frame these residents when others come and go. Parking still considers everyone. */
    subjects?: readonly { x: number; z: number; long?: number }[]
    /** Frame the beach itself even while its seals swim away. */
    portraitEye?: Place
    /** Look down a row of birds and leave room for each body. */
    portrait?: Place
    halfWidth?: number
  }
  /** For one that comes up in open water: where a visitor's hull rests to meet it, if they see the world from room time `t` on. */
  seat?(t: number): MeetSeat
}

/** A place to meet an animal from on the water. */
export interface MeetSeat {
  /** Which of the family is met there. */
  who: number
  /** Where hulls rest, each visitor's by their number. */
  places: readonly { x: number; z: number }[]
  /** Where its face shows, and in how many seconds. */
  aim: Place
  /** At night the raised head turns about this point between the two cheeks. */
  rise?: { x: number; z: number }
  up: number
  /** How much of it stands out of the water then, metres: how large it is in the picture. */
  shows: number
}

/** A creature's height from its own skeleton: on four legs the head is carried a little above the shoulder, on two the body stands on the hips. */
function tallOf({ species: { legs }, scale }: CreaturePlan['groups'][number]['members'][number]['spec']): number | undefined {
  let hip = 0
  for (const leg of legs) hip = Math.max(hip, leg.hipY)
  return hip > 0 ? hip * scale * (legs.length > 2 ? 1.4 : 2) : undefined
}

/** Where a member of a walking plan is at room time `t`, how tall it is and where the rest of its group are. */
export function planWhereabouts(plan: CreaturePlan | undefined, group: number, index: number, t: number,
  ground: CreatureGround): Whereabouts | undefined {
  const member = plan?.groups[group]?.members[index]
  if (!plan || !member) return undefined
  const legs = member.spec.species.legs, pose = newCreaturePose(legs.length)
  const tall = tallOf(member.spec), herd: Relative[] = [], members = plan.groups[group].members
  for (let i = 0; i < members.length; i++) {
    if (i === index) continue
    creaturePose(plan, group, i, t, ground, pose)
    if (Number.isFinite(pose.x + pose.z)) herd.push({ x: pose.x, z: pose.z, y: pose.y, hx: pose.hx, hz: pose.hz, tall: tallOf(members[i].spec) })
  }
  creaturePose(plan, group, index, t, ground, pose)
  if (!Number.isFinite(pose.x + pose.y + pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, herd, ...(tall ? { tall } : {}) }
}

/** How long a parked visitor is kept off the family's way, seconds, and how often that way is asked. A step is shorter than `WAY_ROOM`. */
const WAY_FOR = 60, WAY_STEP = 2
/** Where a whole group goes from room time `t`: the places a start is kept off. */
export function planWay(plan: CreaturePlan, group: number, t: number, ground: CreatureGround): { x: number; z: number }[] {
  const members = plan.groups[group]?.members ?? [], out: { x: number; z: number }[] = []
  for (let i = 0; i < members.length; i++) {
    const pose = newCreaturePose(members[i].spec.species.legs.length)
    let x = NaN, z = NaN
    for (let s = 0; s <= WAY_FOR; s += WAY_STEP) {
      creaturePose(plan, group, i, t + s, ground, pose)
      if (!Number.isFinite(pose.x + pose.z) || Math.hypot(pose.x - x, pose.z - z) < .5) continue
      out.push({ x: x = pose.x, z: z = pose.z })
    }
  }
  return out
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
  clear?(x: number, z: number, radius: number, rayY?: number): boolean
  /** For the trees about a place: how much of a line between two others there their branches hide, 0 to 1. */
  boughs?(x: number, z: number): ((from: Place, to: Place) => number) | undefined
  /** The width of a world that repeats. Every place is brought inside it. */
  size?: number
  /** Toward the sun along the ground, a unit vector. Undefined when it is down, or too near overhead to light one flank more than the other. */
  sunAt?(x: number, z: number): { x: number; z: number } | undefined
  /** Underwater visibility in metres (distance at which a tenth of colour survives). Defaults to 38 m. */
  waterVisibility?: number
}

/** A start beside an animal: a place, the height of the surface there, and a heading (radians about +Y, 0 faces -Z). */
export interface MeetSpot extends Place {
  heading: number
  /** The line the chase camera is given, a heading as well: the nose is turned off it toward the animal. */
  look: number
  /** Metres from the animal along the ground. */
  distance: number
  /** False when no place in reach had the animal in view, and this is the best of those that did not. */
  seen: boolean
  /** The lens that shows it from the vehicle's side, where there was room for one. */
  pose?: MeetPose
}

/** The nearest a start is to a Yeti or a bear, and to any other of its family, metres. */
export const MEET_BIG = 8, MEET_HERD = 5
/** How near the way a family walks a start may be, metres: the room its camp gives a parked vehicle. */
export const WAY_ROOM = 3.3
/**
 * The most seconds between the moment a start is chosen and the moment its visitor first sees the world, on a slow device; and the
 * seconds after that for which one that walks is to stay in the picture. A quick one sees it at once.
 */
export const MEET_LATER = 10, MEET_STAY = 7
/**
 * When it is asked where the animal stands and which way it faces, seconds after a start is chosen: from the earliest look to the end
 * of the latest, and every second, since one that turns round does it in three or four and shows one side its back on the way.
 */
const LOOKS = Array.from({ length: MEET_LATER + MEET_STAY + 1 }, (_, second) => second)
/** The chase camera: how far behind the vehicle, how far over the ground there, and the tangent of half its angle top to bottom (camera.fov, 80 degrees). */
export const MEET_CAMERA_BACK = 9.25, MEET_CAMERA_UP = 2, MEET_LENS = Math.tan(40 * Math.PI / 180)
/** How high an animal's back is taken to be for a camera behind the vehicle, metres. */
export const MEET_BACK = .6
/** The shape of a screen when the link's world does not say: width over height. */
export const MEET_ASPECT = 1.6
/** The shape of a phone held upright. */
const MEET_PHONE = 390 / 844
/** The vehicle as a disc round its middle, metres, and the room a lens keeps from it. */
const HULL = 2.6, HULL_ROOM = 1
/** The least from the middle of a car that starts to anything solid, metres: its own radius and half a metre. */
export const MEET_BERTH = HULL + .5
/** The near plane of a link's lens, metres. */
const NEAR = .1

/** Vehicles that arrive together stand this far apart, metres (terrain/spawn.ts). */
const APART = 7
/**
 * Where people opened the same link before this visit: the room its lens keeps from any vehicle then, metres, how far off one
 * counts, and the furthest from the animal its own vehicle is put for a lens. */
export const CROWD_LENS = 5
const CROWD_REACH = 96, CROWD_FAR = 26
/**
 * The people who stand there already, and the lenses their own visits most likely opened with: on a wide screen and on a phone, since
 * nobody is told which they have. A vehicle arrives in a tall beam, so one anywhere across a picture fills it from top to bottom.
 */
interface MeetCrowd {
  cars: readonly Place[]
  lenses: readonly { pose: MeetPose; aspect: number }[]
}
/**
 * What a start for one more visitor may give up, and what each costs beside the views of the face (`viewCost`): the room between its
 * own vehicle and its lens, which any first visitor may be without; a vehicle in its picture, behind the animal; and coming down in
 * the picture of somebody else, behind their animal. Never one before an animal, nor at a lens.
 */
const OWN_NEAR = .5, IN_MINE = 4, IN_THEIRS = 3
/** Last-resort tier for camp parking: relax lens crowd penalties while still enforcing strict vehicle separation (APART). */
const CAMP_ANY_LENS = 100
/**
 * Concentric scenic viewing ring offsets (metres outward from the hero arrival distance)
 * and symmetric angular sweeps (degrees from the approach vector). Deriving radii from the
 * hero spot's distance lets `#1274` crowd slots compose seamlessly with any camp approach
 * distance (12 m baseline or >= 3x further back in `#1275`).
 */
const CAMP_ARC_OFFSETS = [0, 5, 8, 12, 17, 23, 30, 38] as const
const CAMP_ARC_ANGLES = [0, 12, -12, 24, -24, 36, -36, 48, -48, 60, -60, 74, -74, 88, -88, 104, -104, 122, -122, 145, -145, 170, -170] as const
const CAMP_ARC_TARGET = 16

/** Default underwater visibility (metres, matches UNDERWATER_DEFAULTS.visibility) and clear sight share (#1259). */
const WATER_VISIBILITY_DEFAULT = 38, WATER_VISIBILITY_SHARE = .45
/** Minimum water depth for seabed parking and minimum lens clearance below the water surface, metres (#1259). */
const WATER_PARK_DEPTH = 1.5, WATER_LENS_HEADROOM = .3
const waterSightLimit = (ground: MeetGround): number => Math.max(0, (ground.waterVisibility ?? WATER_VISIBILITY_DEFAULT) * WATER_VISIBILITY_SHARE)

/** The surface a vehicle may be put on: no lava, dry ground (or seabed under liquid water when `underwater`), nothing solid within its hull, no steeper than `least`. NaN where it may not. */
function footing(ground: MeetGround, x: number, z: number, least: number, room: number, underwater = false): number {
  const y = ground.heightAt(x, z)
  if (!Number.isFinite(y) || ground.lavaAt(x, z)) return NaN
  const liquid = ground.liquidHeightAt(x, z)
  if (underwater ? !(Number.isFinite(liquid) && liquid >= y + WATER_PARK_DEPTH) : liquid > y + .15) return NaN
  if (!(ground.upAt(x, z) >= least) || ground.clear?.(x, z, room) === false) return NaN
  // Nor a lip or the foot of a wall: no steeper than that across the length of a vehicle.
  const step = 3 * Math.sqrt(1 - least * least) / least + .2
  for (const [dx, dz] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) {
    const h = ground.heightAt(x + dx, z + dz), lh = ground.liquidHeightAt(x + dx, z + dz)
    // Nor with its nose over the edge of an open lead (#892), whose ice slopes down under the water.
    if (!(Math.abs(h - y) < step) || ground.lavaAt(x + dx, z + dz)) return NaN
    if (underwater ? !(Number.isFinite(lh) && lh >= h + .5) : lh > h + .15) return NaN
  }
  return y
}

/** Whether the ground leaves the line from a lens to a point open, and with `girth` whether every trunk and rock does. Underwater rays also check water visibility and stay beneath the surface (#1259). */
function sight(ground: MeetGround, eye: Place, to: Place, over: number, girth?: number, underwater = false): boolean {
  const size = ground.size, dx = size ? wrapCoord(to.x - eye.x, size) : to.x - eye.x, dz = size ? wrapCoord(to.z - eye.z, size) : to.z - eye.z
  const dy = to.y + over - eye.y, length = Math.hypot(dx, dz), steps = Math.max(2, Math.ceil(length))
  if (underwater && Math.hypot(length, dy) > waterSightLimit(ground)) return false
  for (let i = 1; i < steps; i++) {
    const k = i / steps, x = eye.x + dx * k, z = eye.z + dz * k, ry = eye.y + dy * k
    if (ground.heightAt(x, z) > ry) return false
    if (underwater && !(ground.liquidHeightAt(x, z) > ry + .25)) return false
    // A trunk is asked for from two metres off the lens to a metre and a half short of the animal, which may stand at one.
    if (girth !== undefined && length * k >= 2 && length * (1 - k) >= 1.5 && ground.clear?.(x, z, girth) === false) return false
  }
  return true
}

function lensTangent(pose: { fov?: number; uprightFov?: number }, aspect: number) {
  const fov = aspect >= 1 ? pose.fov : pose.uprightFov
  return fov !== undefined && fov > 0 && fov < 180 ? Math.tan(fov * Math.PI / 360) : MEET_LENS
}

/** Where a point shows through a lens: its share of the width from the left and of the height from the bottom, and how far before the lens it is, metres. */
export function meetThrough(pose: MeetPose, x: number, y: number, z: number, aspect: number = MEET_ASPECT, size?: number): { at: number; up: number; ahead: number } {
  const dx = size ? wrapCoord(x - pose.x, size) : x - pose.x, dz = size ? wrapCoord(z - pose.z, size) : z - pose.z, dy = y - pose.y
  const along = -Math.sin(pose.yaw) * dx - Math.cos(pose.yaw) * dz, across = Math.cos(pose.yaw) * dx - Math.sin(pose.yaw) * dz
  const c = Math.cos(pose.pitch), s = Math.sin(pose.pitch), ahead = along * c + dy * s
  const lens = lensTangent(pose, aspect)
  return { at: .5 + across / (2 * ahead * lens * aspect), up: .5 + (dy * c - along * s) / (2 * ahead * lens), ahead }
}

/** Whether any part of a vehicle there shows through that lens. */
function showsHull(pose: MeetPose, at: Place, aspect: number, size?: number): boolean {
  for (let i = 0; i < 8; i++) {
    const shows = meetThrough(pose, at.x + HULL * Math.cos(i * Math.PI / 4), at.y + 1, at.z + HULL * Math.sin(i * Math.PI / 4), aspect, size)
    if (shows.ahead > .1 && shows.at > 0 && shows.at < 1) return true
  }
  return false
}

/**
 * How a vehicle there stands to a lens that looks at the animal from `back` metres: 2 at the lens or before the animal, 1 in the picture
 * behind it, 0 neither. By the angle its disc covers, since it is asked of every lens that is tried. `by` is how far the lens has gone
 * with an animal that walks: there it keeps out of the vehicle, and what else it passes on the way counts as 1.
 */
function bars(pose: { x: number; z: number; yaw: number; fov?: number; uprightFov?: number }, car: { x: number; z: number }, aspect: number, back: number, size?: number, by?: { x: number; z: number }): 0 | 1 | 2 {
  let dx = car.x - pose.x - (by?.x ?? 0), dz = car.z - pose.z - (by?.z ?? 0)
  if (size) { dx = wrapCoord(dx, size); dz = wrapCoord(dz, size) }
  const off = Math.hypot(dx, dz)
  if (off < CROWD_LENS) return by && off > HULL + HULL_ROOM / 2 ? 1 : 2
  const along = -Math.sin(pose.yaw) * dx - Math.cos(pose.yaw) * dz, across = Math.cos(pose.yaw) * dx - Math.sin(pose.yaw) * dz
  if (Math.abs(Math.atan2(across, along)) > Math.atan(lensTangent(pose, aspect) * aspect) + Math.asin(HULL / off)) return 0
  return !by && off < back + HULL ? 2 : 1
}
/** How far round an animal has turned from the way it faced, radians. */
const turnedBy = (from: { hx: number; hz: number }, to: { hx: number; hz: number }): number => {
  const d = Math.atan2(to.hx, to.hz) - Math.atan2(from.hx, from.hz)
  return Math.atan2(Math.sin(d), Math.cos(d))
}
/** A lens as it stands once its animal has come from `from` to `to`: gone along with it, and round with it where it turns (linkCamera.ts). */
function carried<P extends Pick<MeetPose, 'x' | 'z' | 'yaw' | 'turn'>>(pose: P, from: { x: number; z: number }, to: { x: number; z: number; hx: number; hz: number }, size?: number): P {
  const near = (d: number) => size ? wrapCoord(d, size) : d, dx = near(to.x - from.x), dz = near(to.z - from.z)
  if (!pose.turn || pose.turn.level) return { ...pose, x: pose.x + dx, z: pose.z + dz }
  const by = turnedBy(pose.turn, to), c = Math.cos(by), s = Math.sin(by), ox = near(pose.x - from.x), oz = near(pose.z - from.z)
  return { ...pose, x: from.x + dx + ox * c + oz * s, z: from.z + dz + oz * c - ox * s, yaw: pose.yaw + by }
}
/** What it costs to put a vehicle there: Infinity at another's, or in the way of the picture its driver opened with. */
function crowdCost(crowd: MeetCrowd, at: Place, animal: { x: number; z: number }, size?: number): number {
  const off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(size ? wrapCoord(a.x - b.x, size) : a.x - b.x, size ? wrapCoord(a.z - b.z, size) : a.z - b.z)
  if (crowd.cars.some(car => off(car, at) < APART)) return Infinity
  let worst = 0
  for (const { pose, aspect } of crowd.lenses) worst = Math.max(worst, bars(pose, at, aspect, off(pose, animal), size))
  return worst > 1 ? Infinity : worst * IN_THEIRS
}

/** How far up the picture an animal's feet stand: over the map on a wide screen, and over the drag ring on a phone held upright, which reaches 33% up. */
const footOf = (aspect: number) => aspect < 1 ? .385 : .36

/**
 * The seated family: half the width of the ring with the bodies in it, metres; the nearest and furthest the lens stands from
 * the fire, and its height over the ground, to see the far side of the ring over the flames; and how far round the fire from
 * the visitor's line it is tried, radians. Not on the line itself: the visitors' sign stands there, before the fire.
 */
const RING = 4.6, CAMP_NEAR = 7.6, CAMP_FAR = 11.6, CAMP_UP = 2.3, CAMP_SWINGS = [.24, -.24, .33, -.33, .42, -.42, .5, -.5] as const
/** How far from its fire the camp's hut and sleds stand, metres. */
const CAMP_GROUND = 9.5
/** Flat enough to be left parked on. */
const BENCH = Math.cos(12 * Math.PI / 180), EASY = Math.cos(20 * Math.PI / 180)

/**
 * Deterministic, multi-ring scenic parking arc around a Yeti campfire (#1274).
 * Slot 0 is always the hero arrival spot (`hero ?? camp.parking`); concentric rings start at
 * that hero distance and step outward symmetrically behind and flanking the approach line so
 * up to 16+ simultaneous visitors each have a distinct, non-overlapping, terrain-valid,
 * tree-free, Yeti-walk-free spot. Composes cleanly with `#1275`'s `meetCampApproach` (`>= 36 m`,
 * chase camera aimed straight at the hearth) as well as close-up camp parking.
 */
export function campArrivalSlots(
  camp: MeetCamp,
  ground: MeetGround,
  about?: MeetAbout,
  aspect: number = MEET_ASPECT,
  hero?: { x: number; z: number },
  limit: number = CAMP_ARC_TARGET,
): Place[] {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(near(a.x - b.x), near(a.z - b.z))
  const anchor = hero ?? camp.parking
  const slots: Place[] = []
  const px = near(anchor.x), pz = near(anchor.z), py = footing(ground, px, pz, EASY, HULL)
  if (Number.isFinite(py)) slots.push({ x: px, y: py, z: pz })
  const parkDist = off(camp.hearth, camp.parking)
  const approachMin = Math.max(CAMP_APPROACH_MIN, parkDist * CAMP_APPROACH_MULT)
  const approachMode = hero !== undefined && off(camp.hearth, { x: px, z: pz }) >= approachMin - 1e-3
  const baseRadius = approachMode
    ? Math.max(approachMin, off(camp.hearth, { x: px, z: pz }))
    : Math.max(CAMP_GROUND + HULL, off(camp.hearth, { x: px, z: pz }))
  const shapes = aspect < 1 ? [aspect, MEET_ASPECT] : [aspect, MEET_PHONE]
  const heroLenses = approachMode ? [] : shapes.flatMap(shape => {
    const pose = meetCamp(camp, ground, shape)?.pose
    return pose ? [{ pose, aspect: shape, back: off(pose, camp.hearth) }] : []
  })
  const line = Math.atan2(camp.approach.x, camp.approach.z)
  const validAt = (x: number, z: number, strict: boolean): Place | null => {
    if (off(camp.hearth, { x, z }) < (approachMode ? approachMin - 1e-3 : CAMP_GROUND + HULL)) return null
    if (about?.way.some(one => off(one, { x, z }) < (about.wayRoom ?? WAY_ROOM))) return null
    if (slots.some(taken => off(taken, { x, z }) < APART)) return null
    if (approachMode) {
      if (strict) {
        const verified = meetCampApproach(camp, ground, undefined, { x, z }, 0)
        return verified ? { x: verified.x, y: verified.y, z: verified.z } : null
      }
      const y = footing(ground, x, z, EASY, HULL)
      if (!Number.isFinite(y)) return null
      const heading = Math.atan2(near(x - camp.hearth.x), near(z - camp.hearth.z))
      if (!cameraRoom(ground, x, y, z, heading)) return null
      return { x, y, z }
    }
    const y = footing(ground, x, z, EASY, HULL)
    if (!Number.isFinite(y)) return null
    const spot: Place = { x, y, z }
    for (const { pose, aspect: shape, back } of heroLenses) {
      if (off(pose, spot) < HULL + HULL_ROOM / 2) return null
      if (showsHull(pose, spot, shape, size)) return null
      if (strict && bars(pose, spot, shape, back, size) > 0) return null
    }
    return spot
  }
  for (const strict of [true, false]) {
    for (const delta of CAMP_ARC_OFFSETS) {
      const radius = baseRadius + delta
      for (const deg of CAMP_ARC_ANGLES) {
        if (slots.length >= limit) return slots
        const way = line + deg * Math.PI / 180
        const x = near(camp.hearth.x + Math.sin(way) * radius)
        const z = near(camp.hearth.z + Math.cos(way) * radius)
        const spot = validAt(x, z, strict)
        if (spot) slots.push(spot)
      }
    }
  }
  return slots
}

/**
 * The start for a family at its fire: the camp's parking place, facing the fire, and a lens that stands between the two with
 * the whole ring in the picture and the vehicle behind it. A narrow screen has it as far off as the ring is wide, beside the
 * vehicle. Undefined where the ground does not leave room for it. With `crowd` it is for one more visitor, whose vehicle stands
 * at `beside` when somebody has the parking place.
 */
export function meetCamp(camp: MeetCamp, ground: MeetGround, aspect: number = MEET_ASPECT, crowd?: MeetCrowd, beside?: { x: number; z: number }, most = 0): MeetSpot | undefined {
  const { hearth, approach } = camp, parking = beside ?? camp.parking, size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const x = near(parking.x), z = near(parking.z), y = footing(ground, x, z, EASY, MEET_BERTH)
  if (!Number.isFinite(y) || crowd && crowdCost(crowd, { x, y, z }, hearth, size) > most) return undefined
  // Forward along a heading is (-sin, -cos): with the fire ahead, the way back from it is the approach.
  const line = Math.atan2(approach.x, approach.z), heading = beside ? Math.atan2(near(x - hearth.x), near(z - hearth.z)) : line, spot = { x, y, z }
  const wanted = Math.min(CAMP_FAR, Math.max(CAMP_NEAR, RING / (MEET_LENS * aspect)))
  for (let back = wanted; back >= CAMP_NEAR - 1e-6; back -= 1) for (const swing of CAMP_SWINGS) {
    const yaw = line + swing, ox = Math.sin(yaw) * back, oz = Math.cos(yaw) * back
    const lx = near(hearth.x + ox), lz = near(hearth.z + oz), under = ground.heightAt(lx, lz)
    if (!Number.isFinite(under) || Math.hypot(near(lx - x), near(lz - z)) < HULL + HULL_ROOM / 2) continue
    if (ground.clear?.(lx, lz, NEAR * 5) === false) continue
    const ly = Math.max(hearth.y, under) + CAMP_UP
    if (!sight(ground, { x: lx, y: ly, z: lz }, hearth, .3)) continue
    const pitch = Math.atan2(hearth.y - ly, back) - Math.atan((footOf(aspect) + .04 - .5) * 2 * MEET_LENS)
    // Where motion is reduced it stands where it always does: everybody is in the picture and nobody walks.
    const pose: MeetPose = { x: lx, y: ly, z: lz, yaw, pitch, near: NEAR, still: 1 }
    if (showsHull(pose, spot, aspect, size) || crowd && (most < OWN_NEAR && Math.hypot(near(lx - x), near(lz - z)) < CROWD_LENS || crowd.cars.some(car => bars(pose, car, aspect, back, size) * IN_MINE > most))) continue
    return { ...spot, heading, look: heading, distance: Math.hypot(near(hearth.x - x), near(hearth.z - z)), seen: true, pose }
  }
  return undefined
}

/** Half a gardener's width, metres, and how far up the picture the middle of such a view stands. */
const VIEW_GIRTH = .9, VIEW_UP = .53
/**
 * The start for a family that has a place of its own to be looked at from: the vehicle where the way in begins, its nose to them, and a
 * lens where that way ends. Unless both views are supplied, pull back until the whole family fits.
 * Undefined where the ground does not leave room for it.
 */
export function meetView(view: NonNullable<MeetAbout['view']>, bodies: readonly { x: number; z: number }[], ground: MeetGround, aspect: number = MEET_ASPECT): MeetSpot | undefined {
  const { entry, aim } = view, size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const portrait = view.portraitEye ?? view.portrait
  const eye = aspect < 1 && portrait ? portrait : view.eye
  const x = near(entry.x), z = near(entry.z), y = footing(ground, x, z, EASY, MEET_BERTH)
  if (!Number.isFinite(y)) return undefined
  const dx = near(x - eye.x), dz = near(z - eye.z), room = Math.hypot(dx, dz) - HULL - HULL_ROOM / 2, high = eye.y - ground.heightAt(near(eye.x), near(eye.z))
  const lens = lensTangent(view, aspect)
  const turned = aspect < 1 ? 0 : Math.atan((.5 - LENS_AT) * 2 * lens * aspect), spot = { x, y, z }
  let pose: MeetPose | undefined
  for (let back = 0; back <= room; back += .5) {
    const k = back / Math.hypot(dx, dz), lx = near(eye.x + dx * k), lz = near(eye.z + dz * k), ly = ground.heightAt(lx, lz) + high
    if (!Number.isFinite(ly) || ground.liquidHeightAt(lx, lz) > ly - high || ground.clear?.(lx, lz, NEAR * 5) === false || !sight(ground, { x: lx, y: ly, z: lz }, aim, 0)) continue
    const ox = near(lx - aim.x), oz = near(lz - aim.z), pitch = Math.atan2(aim.y - ly, Math.hypot(ox, oz) * Math.cos(turned)) - Math.atan((VIEW_UP - .5) * 2 * lens)
    const tried: MeetPose = { x: lx, y: ly, z: lz, yaw: Math.atan2(ox, oz) - turned, pitch, near: NEAR, still: 1 }
    if (view.fov !== undefined) tried.fov = view.fov
    if (showsHull(tried, spot, aspect, size)) continue
    pose = tried
    if (view.portraitEye || (view.subjects ?? bodies).every((body, i) => {
      const length = view.subjects?.[i].long
      const girth = length === undefined ? (view.halfWidth ?? VIEW_GIRTH) : length / 2
      const { at, ahead } = meetThrough(tried, body.x, aim.y, body.z, aspect, size), half = girth / (2 * ahead * lens * aspect)
      return ahead > 1 && at - half > .02 && at + half < .98
    })) break
  }
  const heading = Math.atan2(near(x - aim.x), near(z - aim.z))
  return pose && { ...spot, heading, look: heading, distance: Math.hypot(near(aim.x - x), near(aim.z - z)), seen: true, pose }
}

/** How far round from the way to the vehicle the lens is tried, as the animal sees it, radians: never more than 60 degrees, so its face is to the lens. */
const SWINGS = [30, 40, 22, 48].map(degrees => degrees * Math.PI / 180)
/** The shares of the picture's height it stands, the wanted one first; and where it shows on a wide screen, whose right the panel covers. */
const SHARES = [.135, .15, .12] as const, LENS_AT = .42
/** The room its lens wants from a trunk, whose boughs reach further than it, metres. */
const LENS_CLEAR = 3.5
/**
 * One under this height, metres, is met by a lens low over the ground, so many times the animal's height over its feet or
 * `SMALL_LOW`, whichever is more. It stands under the boughs, so a trunk is all it keeps clear of.
 */
export const MEET_SMALL = .65
const SMALL_UP = 1.5, SMALL_LOW = .8, SMALL_CLEAR = .45, SMALL_GIRTH = .3
/**
 * No lens is nearer than this to a small animal, or to one a vehicle may stand nearer to than to a bear (`keep`), metres. It is
 * tried there first, then further off, as long as the animal stands `MEET_LEAST` of the picture's height: 40 of the 844 points of an
 * upright phone. The lead's rule, 25 December 2026: the picture decides, not the metre. One too small for that at the
 * nearest is given that lens all the same, and no link, which meet-any-1065.test.ts holds.
 */
export const MEET_NEAREST = 4, MEET_LEAST = 40 / 844
const SMALL_STEPS = [1, 1.375, 1.75] as const
/** The most of the picture's width a long animal may take, seen from its side. */
const WIDEST = .85
/**
 * What it costs a lens to see an animal from the dark side; for each radian it is off the way the face looks, up to `FACED`, where the
 * face still shows; and for each radian past that. So the lit side of a face goes before the shaded one, and any view of the face before
 * the back: a phone's visitor met three tortoises from behind, in the sun (25 December 2026). `ASIDE` is for each radian it is off
 * the way an animal says it is seen best from: enough to choose among views of the face, and never the back.
 */
const SHADE = 2, ASIDE = .8, FACE = .6, FACED = Math.PI / 3, TURNED = 4
const offCost = (off: number): number => off * FACE + Math.max(0, off - FACED) * (TURNED - FACE)
/**
 * What a view of the animal's face from that side of it costs, by the worst of the ways it faces while it may be looked at: a tortoise
 * that turns round between two walks is seen from its side, not from behind until it has turned. `less` is taken off every angle.
 */
const faceCost = (way: number, animal: Whereabouts, less = 0): number => offCost(Math.max(0, worstOff(way, animal) - less))
const angleTo = (way: number, { hx, hz }: { hx: number; hz: number }): number =>
  Math.acos(Math.max(-1, Math.min(1, (Math.sin(way) * hx + Math.cos(way) * hz) / (Math.hypot(hx, hz) || 1))))
/** How far off the way its face looks that side of it is, radians, at the worst while it may be looked at. */
function worstOff(way: number, animal: Whereabouts): number {
  const faces = animal.looks?.length && !animal.abreast ? animal.looks : [animal]
  let off = 0
  for (const face of faces) off = Math.max(off, angleTo(way, face))
  return off
}
// Where the subject has a written side, keep that view as the sun moves.
const viewCost = (way: number, animal: Whereabouts, sun?: { x: number; z: number }): number =>
  faceCost(way, animal) + (animal.best ? ASIDE * angleTo(way, animal.best) :
    sun ? (1 - (Math.sin(way) * sun.x + Math.cos(way) * sun.z)) / 2 * SHADE : 0)
/** What the side away from the vehicle's own camera costs a lens, whose view goes back there past the vehicle. */
const FAR_SIDE = .4
/** How many others its picture is to hold on a screen of that shape: three bears held together were a forest with a bear in it on a phone (28 December 2026). */
const companyOf = ({ company = 0, uprightAlone }: Whereabouts, aspect: number): number => uprightAlone && aspect < 1 ? 0 : company
/** How many times as far off as from one alone the lens is tried for an animal with its `company`. */
const COMPANY_STEPS = [1, 1.3, 1.65, 2.05, 2.5] as const
/** How far from an animal its lens stands, metres, the wanted distance first: for its share of the picture, with all its length in it. */
function lensBacks(animal: Whereabouts, aspect: number): readonly number[] {
  const { tall = 0, long = 0, keep, lensDistance } = animal
  const small = tall < MEET_SMALL, whole = long / (2 * MEET_LENS * aspect * WIDEST), nearest = Math.max(whole, small || keep !== undefined ? MEET_NEAREST : 0)
  if (lensDistance !== undefined) return [Math.max(nearest, typeof lensDistance === 'number' ? lensDistance : lensDistance(aspect))]
  const backs = small ? SMALL_STEPS.map(step => nearest * step) : SHARES.map(share => Math.max(nearest, tall / (2 * MEET_LENS * share)))
  if (companyOf(animal, aspect)) return COMPANY_STEPS.map(step => backs[0] * step).filter((back, i) => i === 0 || tall / (2 * MEET_LENS * back) >= MEET_LEAST)
  return backs.filter((back, i) => i === 0 || back !== backs[i - 1] && (!small || tall / (2 * MEET_LENS * back) >= MEET_LEAST))
}

/** What a lens costs whose animal is hidden by boughs all the time, and one with boughs right across the picture as the cover lifts. */
const HIDDEN_BY_BOUGHS = 16, BOUGHS_BEFORE = 8
/** How much of an animal boughs may hide before another of its family is tried, and how far off that one may be, metres: cubs play that far from their mother's tree. */
const COVERED = .1, FAMILY = 16
/** A few needles at the edge of a view are nothing: a share under this counts as none, and the search may end at the first such lens. */
const A_TWIG = .05
/** Where on it is looked: along its body from the middle, in parts of its length, and up it, in parts of its height. */
const ON_IT = [[-.35, .5], [0, .3], [0, .8], [.4, .7]] as const
/** The seconds of `looks` a visit begins in: planned, before the world is ready, and asked again as the cover lifts. */
const VISIT_PLANNED = [4, 16] as const, VISIT_NOW = [0, 8] as const
/**
 * How much of an `openly` animal its trees hide from a lens that goes with it, 0 to 1: three parts the worst of the visitor's first
 * seconds, for one that is clear at first and then walks behind a fir, and one part the whole time. Reckoned no further than `most`.
 */
function coveredBy(ground: MeetGround, animal: Whereabouts, pose: Place, most = Infinity): number {
  const through = animal.openly && ground.boughs?.(animal.x, animal.z)
  if (!through) return 0
  const { looks = [animal], tall = 1, long = tall, visit: [from, to] = VISIT_NOW } = animal, count = Math.ceil(looks.length / 2)
  let sum = 0, worst = 0
  for (const first of [true, false]) for (let i = 0; i < looks.length; i += 2) {
    if ((i >= from && i <= to) !== first) continue
    const at = looks[i], y = at.y ?? animal.y, eye = { x: pose.x + at.x - animal.x, y: pose.y + y - animal.y, z: pose.z + at.z - animal.z }
    let hidden = 0
    for (const [along, up] of ON_IT) hidden += through(eye, { x: at.x + at.hx * long * along, y: y + tall * up, z: at.z + at.hz * long * along }) / ON_IT.length
    if (hidden < A_TWIG) continue
    sum += hidden / count
    if (first) worst = Math.max(worst, hidden)
    if (.75 * worst + .25 * sum >= most) return most
  }
  return .75 * worst + .25 * sum
}
/** How much boughs within 3 m of the lens take of the middle of its first picture, 0 to 1. */
function boughsBefore(ground: MeetGround, animal: Whereabouts, pose: MeetPose, aspect: number): number {
  const through = animal.openly && ground.boughs?.(animal.x, animal.z)
  if (!through) return 0
  const at = animal.looks?.[animal.visit?.[0] ?? 0] ?? animal, eye = { x: pose.x + at.x - animal.x, y: pose.y + (at.y ?? animal.y) - animal.y, z: pose.z + at.z - animal.z }
  let sum = 0
  for (const across of [-.5, 0, .5]) for (const up of [0, .5]) {
    const yaw = pose.yaw - Math.atan(across * MEET_LENS * aspect), pitch = pose.pitch + Math.atan(up * MEET_LENS), flat = 3 * Math.cos(pitch)
    sum += through(eye, { x: eye.x - Math.sin(yaw) * flat, y: eye.y + 3 * Math.sin(pitch), z: eye.z - Math.cos(yaw) * flat }) / 6
  }
  return sum < A_TWIG ? 0 : sum
}
/** Of how many ways round an `openly` animal it is looked at before any lens is sought, and how many of them are to be open for it to be tried first. */
const VIEWS = 12, OPEN_VIEWS = 3
/** From how many of `VIEWS` it is clear of boughs and does not show its back. A quick look, so that no long search is spent on one under a fir. */
function openViews(ground: MeetGround, animal: Whereabouts, aspect: number): number {
  const back = lensBacks(animal, aspect)[0], up = Math.max(1.1, (animal.tall ?? 1) * .85)
  let open = 0
  for (let k = 0; k < VIEWS; k++) {
    const way = k * 2 * Math.PI / VIEWS, x = animal.x + Math.sin(way) * back, z = animal.z + Math.cos(way) * back
    if (worstOff(way, animal) > BACK || ground.clear?.(x, z, LENS_CLEAR) === false) continue
    if (coveredBy(ground, animal, { x, y: Math.max(animal.y, ground.heightAt(x, z)) + up, z }, COVERED) < COVERED) open++
  }
  return open
}
/** A wide screen's right is covered by the panel past this share of its width. */
const PANEL = .72
/**
 * The same lens with a narrower field, for a family that stands small in its picture (`close`): the eye stays where it is, and the new
 * picture is cut out of the old one, so nothing can come into it that was not there. As narrow as wanted where the animal and all of
 * its family who were whole stay whole over the first seconds of the visit, and wider for a family that stands further apart.
 *
 * For one with an upright phone's picture to itself (`uprightAlone`) as narrow as it takes for the wanted share of it at its lowest (`SHARES`),
 * whoever of the family goes out of it: a bear's lens was placed for her as she stood up, and she was 76 points high back on her feet (28 December 2026).
 */
function closeUp(pose: MeetPose, animal: Whereabouts, aspect: number, size?: number): MeetPose {
  const { close, looks = [animal], tall = 0, visit: [from, to] = VISIT_NOW } = animal
  if (!close) return pose
  const near = (d: number) => size ? wrapCoord(d, size) : d, upright = aspect < 1, [low, high] = wholeIn(aspect)
  const times = looks.filter((_, i) => i >= from && i <= to && i % 2 === 0)
  /** Who of the family is whole in it at each of those moments, and whether left of the panel. */
  const who = (lens: MeetPose, only: boolean) => (times.length ? times : [animal]).map(now => {
    const y = now.y ?? animal.y, eye = { ...lens, x: lens.x + near(now.x - animal.x), y: lens.y + y - animal.y, z: lens.z + near(now.z - animal.z) }
    return [{ ...now, y, tall }, ...only ? [] : now.herd ?? []].map(({ x, z, y: feet = y, hx = 0, hz = 0, tall: height = tall }) => {
      const at = [-.7, .7].flatMap(end => [0, height].map(over => meetThrough(eye, eye.x + near(x - eye.x) + hx * height * end, feet + over, eye.z + near(z - eye.z) + hz * height * end, aspect)))
      return !at.every(one => one.ahead > .3 && one.at > .02 && one.at < .98 && one.up > low && one.up < high) ? 0 : !upright && at.some(one => one.at > PANEL) ? 1 : 2
    })
  })
  const dx = near(pose.x - animal.x), dz = near(pose.z - animal.z), wide = Math.atan(MEET_LENS * aspect), tallest = Math.atan(MEET_LENS)
  const narrower = (from: number, only: boolean): MeetPose | undefined => {
    const before = who(pose, only)
    for (let fov = from; fov < 78; fov += 4) {
      const lens = Math.tan(fov * Math.PI / 360), turned = upright ? 0 : Math.atan((.5 - LENS_AT) * 2 * lens * aspect)
      const pitch = Math.atan2(animal.y - pose.y, Math.hypot(dx, dz) * Math.cos(turned)) - Math.atan((footOf(aspect) - .5) * 2 * lens)
      if (Math.abs(pitch - pose.pitch) + Math.atan(lens) > tallest) continue
      for (const aside of [0, 3, -3, 6, -6, 9, -9, 12, -12, 16, -16]) {
        const yaw = Math.atan2(dx, dz) - turned + aside * Math.PI / 180, off = yaw - pose.yaw
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) + Math.atan(lens * aspect) > wide) continue
        const tried: MeetPose = { ...pose, yaw, pitch, ...(upright ? { uprightFov: fov } : { fov }) }, after = who(tried, only)
        if (before.every((all, i) => all.every((one, k) => after[i][k] >= one))) return tried
      }
    }
    return undefined
  }
  const kept = narrower(upright ? close.upright : close.wide, false) ?? pose
  // A small one has its share by its length, from as near as a lens may come.
  if (!upright || !animal.uprightAlone || tall <= MEET_SMALL) return kept
  const lens = Math.min(tall, ...times.map(now => now.tall ?? tall)) / (2 * SHARES[0] * Math.hypot(dx, dz))
  return lens >= lensTangent(kept, aspect) ? kept : narrower(Math.atan(lens) * 360 / Math.PI, true) ?? kept
}
/** Every how many of its `looks` a family's picture is asked about; and past what angle off the way its face looks a lens sees an animal's back, radians. */
const JUDGED = 3, BACK = 100 * Math.PI / 180
/** What a picture costs that never holds the animal with its `company`: more than a vehicle behind them (`IN_MINE`), since two whole go before that. */
const ALONE = 8
/** The part of the picture's height a whole animal stands in: clear of the drag ring and the speed line of an upright phone. */
const wholeIn = (aspect: number): readonly [number, number] => aspect < 1 ? [.32, .72] : [.05, .95]
/** What a moment is worth with an animal and its company whole in the picture: one of them from behind, or all of them. Else 1. */
const ONE_BACK = .9, ALL_BACKS = .5
/**
 * How well a picture holds an animal and its `company` over the time a visitor may be looking, from 0 to 1: each whole, and with neither
 * the ground nor another of them before it. The lead's order of 25 December 2026: two whole goes before no back, so one that walks
 * off along a shelf is a fine first look beside one that shows its side. Not more than `atLeast` is given as 0.
 */
function companyIn(ground: MeetGround, pose: MeetPose, animal: Whereabouts, aspect: number = MEET_ASPECT, atLeast = 0): number {
  const { looks, tall = 0 } = animal, company = companyOf(animal, aspect), size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  if (!company) return 1
  const times = looks?.length ? looks.filter((_, i) => i % JUDGED === 0) : [animal], [low, high] = wholeIn(aspect)
  let sum = 0
  const cos = Math.cos(pose.yaw), sin = Math.sin(pose.yaw), wide = lensTangent(pose, aspect) * aspect
  for (const [i, now] of times.entries()) {
    if (sum + times.length - i <= atLeast * times.length) return 0
    // The lens goes with the animal it was made for.
    const y = now.y ?? animal.y, x = near(pose.x + near(now.x - animal.x)), z = near(pose.z + near(now.z - animal.z))
    const eye: MeetPose = { ...pose, x, y: Math.max(pose.y + y - animal.y, ground.heightAt(x, z) + LINK_POSE_CLEAR), z }
    // It is let go before a trunk or a rock, and the rest of the visit is seen from behind the vehicle.
    if (ground.clear?.(x, z, LINK_POSE_GIRTH) === false) break
    const bodies = [{ ...now, y, tall }, ...now.herd ?? []].map(one => ({ ...one, ox: near(one.x - eye.x), oz: near(one.z - eye.z) }))
    let whole = 0, backs = 0
    for (const [k, { ox, oz, y: feet = y, hx = 0, hz = 0, tall: height = tall }] of bodies.entries()) {
      // Whole: its feet and its back at either end, for one a little longer than it is tall.
      const shows = Math.abs(cos * ox - sin * oz) < (1 - sin * ox - cos * oz) * wide && [-.7, .7].every(end => [0, height].every(over => {
        const { at, up, ahead } = meetThrough(eye, eye.x + ox + hx * height * end, feet + over, eye.z + oz + hz * height * end, aspect)
        return ahead > .3 && at > .02 && at < .98 && up > low && up < high
      })), off = Math.hypot(ox, oz)
      const seen = shows && !bodies.some((one, j) => {
        const along = (one.ox * ox + one.oz * oz) / off
        return j !== k && along > 0 && along < off && Math.abs(one.ox * oz - one.oz * ox) / off < .5 * height
      }) && sight(ground, eye, { x: eye.x + ox, y: feet, z: eye.z + oz }, height * .5)
      if (!seen) { if (k) continue; break }
      whole++
      if ((ox * hx + oz * hz) / off > -Math.cos(BACK)) backs++
    }
    if (whole > company) sum += backs === 0 ? 1 : backs < whole ? ONE_BACK : ALL_BACKS
  }
  return sum / times.length
}
/**
 * The way from a low lens to a small animal's feet stays over the ground and clear of trunks and rocks, which `sight` asks of too
 * few places for one so near the ground. Not of a trunk within the animal's own height of it, which it may sit against.
 */
function lowSight(ground: MeetGround, eye: Place, to: Place, up: number, tall: number, underwater = false): boolean {
  const size = ground.size, dx = size ? wrapCoord(to.x - eye.x, size) : to.x - eye.x, dz = size ? wrapCoord(to.z - eye.z, size) : to.z - eye.z
  const dy = to.y - eye.y, length = Math.hypot(dx, dz), steps = Math.max(5, Math.ceil(length / .5))
  if (underwater && Math.hypot(length, dy) > waterSightLimit(ground)) return false
  for (let i = 1; i < steps; i++) {
    const k = i / steps, x = eye.x + dx * k, z = eye.z + dz * k, ry = eye.y + dy * k
    if (ground.heightAt(x, z) > ry - up * (1 - k) * .4) return false
    if (underwater && !(ground.liquidHeightAt(x, z) > ry + .25)) return false
    if (length * (1 - k) > tall && ground.clear?.(x, z, SMALL_GIRTH, ry) === false) return false
  }
  return true
}

/**
 * The lens for an animal that watches the vehicle: on the vehicle's side of it, nearer than the vehicle, which is out of the
 * picture. From behind the vehicle's shoulder one that turns its head to the driver shows the picture its neck. The side that shows
 * its face, and that in the light, is tried first (`viewCost`), and else the one nearer the vehicle's own camera, since the view
 * eases back there. Undefined where neither side has room.
 */
export function meetWatch(ground: MeetGround, spot: Place & { look: number }, animal: Whereabouts, aspect: number = MEET_ASPECT): MeetPose | undefined {
  return watch(ground, spot, animal, aspect)?.pose
}
/** What a lens costs with one of another kind before the animal, and with one that is nearer and so larger in the picture. */
const AMONG_BEFORE = 60, AMONG_LARGER = 14
/** What those `among` it cost a lens on that side of it, over the time a visitor may be looking. */
function amongCost(animal: Whereabouts, way: number, back: number, aspect: number, size?: number): number {
  if (!animal.among) return 0
  const near = (d: number) => size ? wrapCoord(d, size) : d, sin = Math.sin(way), cos = Math.cos(way), half = Math.atan(MEET_LENS * aspect)
  let worst = 0
  for (const at of animal.looks ?? [animal]) for (const one of at.among ?? []) {
    // From the lens: how far along its line to the animal the other is, and how far off that line.
    const dx = near(one.x - at.x), dz = near(one.z - at.z), along = back - (dx * sin + dz * cos), across = Math.abs(dx * cos - dz * sin), off = Math.hypot(along, across)
    if (off < one.wide + 1 || along > 0 && along < back - .5 && across < one.wide) return AMONG_BEFORE
    if (off < back && Math.atan2(across, along) - Math.asin(Math.min(1, one.wide / off)) < half) worst = AMONG_LARGER
  }
  return worst
}

/** The same, and what it gives up of the animal's `company`, and with `crowd` for one more visitor: the first lens that gives up nothing, or else the one that costs least, under `limit`. */
function watch(ground: MeetGround, spot: Place & { look: number }, animal: Whereabouts, aspect: number, crowd?: MeetCrowd, limit = Infinity): { pose: MeetPose; price: number } | undefined {
  let least: { pose: MeetPose; price: number } | undefined
  const tall = animal.tall
  if (!tall) return undefined
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const cx = near(spot.x - animal.x), cz = near(spot.z - animal.z), car = Math.atan2(cx, cz), off = Math.hypot(cx, cz)
  const ex = cx + Math.sin(spot.look) * MEET_CAMERA_BACK, ez = cz + Math.cos(spot.look) * MEET_CAMERA_BACK
  const turned = aspect < 1 ? 0 : Math.atan((.5 - LENS_AT) * 2 * MEET_LENS * aspect), small = tall < MEET_SMALL, sun = ground.sunAt?.(animal.x, animal.z)
  const underwater = animal.underwater === true, maxWater = underwater ? waterSightLimit(ground) : Infinity
  // How far from there it stands whenever it may be looked at, and the lens with it: before it has come there, and as it walks on.
  const moves = [animal, ...(animal.looks ?? [])].map(at => ({ at, x: near(at.x - animal.x), z: near(at.z - animal.z) }))
  const turn = animal.abreast ? { turn: { hx: animal.hx, hz: animal.hz, car: true as const } } : {}
  // A row of writing disappears behind its maker in a head-on view.
  // Try the written side first, subject to the same ground and hull checks.
  const preferred = animal.aside?.map(angle => Math.atan2(animal.hx, animal.hz) - angle)
    .filter(way => Math.cos(way - car) >= .5)
  const swings = preferred?.length ? [0, ...SWINGS] : SWINGS
  // A vehicle that stands is looked for from a few of those: the lens goes between them in a line.
  const passes = crowd ? [undefined, ...[1, 6, 12, 18].flatMap(i => moves[i] ?? [])] : []
  for (const back of lensBacks(animal, aspect)) {
    if (back * Math.cos(SWINGS[0]) > off - HULL_ROOM || (underwater && back > maxWater)) continue
    for (const swing of swings) {
      const [beside, across] = [car + swing, car - swing].sort((a, b) => Math.hypot(Math.sin(a) * back - ex, Math.cos(a) * back - ez) - Math.hypot(Math.sin(b) * back - ex, Math.cos(b) * back - ez))
      const ways = swing === 0 && preferred ? preferred :
        viewCost(across, animal, sun) + FAR_SIDE < viewCost(beside, animal, sun) ? [across, beside] : [beside, across]
      for (const way of ways) {
        const ox = Math.sin(way) * back, oz = Math.cos(way) * back, x = near(animal.x + ox), z = near(animal.z + oz)
        let price = 0
        if (crowd) {
          const flat = { x, z, yaw: way - turned, ...turn }
          let worst = Math.hypot(ox - cx, oz - cz) < CROWD_LENS ? OWN_NEAR / IN_MINE : 0
          for (const car of crowd.cars) for (const by of worst < 2 ? passes : []) worst = Math.max(worst, bars(by && animal.abreast ? carried(flat, animal, { ...by.at, x: animal.x, z: animal.z }, size) : flat, car, aspect, back, size, by))
          price = worst > 1 ? Infinity : worst * IN_MINE
          if (price >= (least?.price ?? limit)) continue
        }
        if (animal.among) {
          price += amongCost(animal, way, back, aspect, size)
          if (price >= (least?.price ?? limit)) continue
        }
        if (animal.lensCost) {
          price += animal.lensCost(way, back, animal.looks ?? [animal])
          if (price >= (least?.price ?? limit)) continue
        }
        const under = ground.heightAt(x, z), surface = ground.liquidHeightAt(x, z)
        if (!Number.isFinite(under) || ground.lavaAt(x, z) || ground.clear?.(x, z, small ? SMALL_CLEAR : LENS_CLEAR) === false) continue
        if (underwater ? !(Number.isFinite(surface) && surface > under + .5) : surface > under) continue
        const up = animal.lensUp ?? (small ? Math.max(tall * SMALL_UP, SMALL_LOW) : Math.max(1.1, tall * .85))
        const rawEyeY = Math.max(animal.y, under) + up
        const eye = { x, y: underwater ? Math.min(rawEyeY, surface - WATER_LENS_HEADROOM) : rawEyeY, z }
        if (underwater && (eye.y <= under + LINK_POSE_CLEAR || eye.y > surface - WATER_LENS_HEADROOM || Math.hypot(ox, eye.y - animal.y, oz) > maxWater)) continue
        if (!(small ? lowSight(ground, eye, animal, up, tall, underwater) : sight(ground, eye, animal, .25, .45, underwater))) continue
        // Nor another of its family at the lens or before it, nor the vehicle, wherever the lens goes with the animal.
        let blocked = false
        for (const one of animal.herd ?? []) {
          const hx = near(one.x - animal.x), hz = near(one.z - animal.z), k = Math.min(1, Math.max(0, (hx * ox + hz * oz) / (back * back)))
          if (k > .3 && Math.hypot(hx - ox * k, hz - oz * k) < (small ? .5 : 1.5)) blocked = true
        }
        if (moves.some(by => {
          const round = animal.abreast ? turnedBy(animal, by.at) : 0, c = Math.cos(round), s = Math.sin(round)
          return Math.hypot(ox * c + oz * s + by.x - cx, oz * c - ox * s + by.z - cz) < HULL + HULL_ROOM / 2
        })) blocked = true
        if (blocked) continue
        const pitch = Math.atan2(animal.y - eye.y, back * Math.cos(turned)) - Math.atan((footOf(aspect) - .5) * 2 * MEET_LENS)
        // The ground at the bottom of a low lens's picture may be nearer than the near plane: it stops short of it, so the ground is
        // never cut, nor when the lens goes with the animal and comes as near the ground as it may.
        const low = Math.atan(MEET_LENS), foot = LINK_POSE_CLEAR * Math.cos(low) / Math.sin(Math.max(.05, low - pitch))
        const pose: MeetPose = { ...eye, yaw: Math.atan2(ox, oz) - turned, pitch, near: small ? Math.min(NEAR, foot * .8) : NEAR, still: Math.max(1, Math.min(1.25, off / (back * Math.cos(way - car)))), ...(animal.fixedLens ? { fixed: true } : {}), ...turn }
        if (moves.some(by => showsHull(carried(pose, animal, by.at, size), spot, aspect, size))) continue
        if (animal.openly) {
          price += BOUGHS_BEFORE * boughsBefore(ground, animal, pose, aspect)
          if (price >= (least?.price ?? limit)) continue
          price += HIDDEN_BY_BOUGHS * coveredBy(ground, animal, pose, ((least?.price ?? limit) - price) / HIDDEN_BY_BOUGHS)
          if (price >= (least?.price ?? limit)) continue
        }
        // Then the family: what is missing of it is one more part of the price, and is reckoned no further than the best so far.
        if (companyOf(animal, aspect)) {
          const room = (least?.price ?? limit) - price
          price += (1 - companyIn(ground, pose, animal, aspect, 1 - room / ALONE)) * ALONE
          if (price >= (least?.price ?? limit)) continue
        }
        if (!price) return { pose, price }
        least = { pose, price }
      }
    }
  }
  return least
}

/** Room behind a vehicle for the chase camera: no bank and nothing solid on its line. */
function cameraRoom(ground: MeetGround, x: number, y: number, z: number, look: number, underwater = false): boolean {
  const bx = Math.sin(look), bz = Math.cos(look)
  for (let back = 1; back <= 10; back++) {
    const px = x + bx * back, pz = z + bz * back
    const ceiling = underwater ? ground.heightAt(px, pz) : Math.max(ground.heightAt(px, pz), ground.liquidHeightAt(px, pz))
    if (!(ceiling <= y + .5 + .5 * back / MEET_CAMERA_BACK)) return false
    if (underwater && !(ground.liquidHeightAt(px, pz) > y + .5)) return false
    if (back >= 2 && ground.clear?.(px, pz, 1.5) === false) return false
  }
  return true
}

function chaseEye({ x, y, z }: Place, look: number): Place {
  return { x: x + Math.sin(look) * MEET_CAMERA_BACK, y: y + MEET_CAMERA_UP, z: z + Math.cos(look) * MEET_CAMERA_BACK }
}

// The first parking search and the view from a parked car must agree even while the terrain is still planting.
function withSolids(ground: MeetGround, solids: MeetAbout['solids']): MeetGround {
  if (!solids?.length) return ground
  const { size } = ground, near = (d: number) => size ? wrapCoord(d, size) : d
  return { ...ground, clear: (x, z, r, rayY) => !solids.some(p =>
    (!p.low || r >= HULL) && Math.hypot(near(p.x - x), near(p.z - z)) < p.radius + r) && ground.clear?.(x, z, r, rayY) !== false }
}

/**
 * How far the chase camera's line is turned off the way to an animal that far from the vehicle, radians, so that it shows left
 * of the hull (17 degrees left of the line as the camera sees it) and on a narrow screen still inside the picture.
 */
const asideAt = (distance: number, aspect: number): number => {
  const left = Math.min(.3, MEET_LENS * aspect * .6)
  return Math.atan(left) + Math.asin(Math.min(1, left * MEET_CAMERA_BACK / (distance * Math.hypot(1, left))))
}
/** The distances a start is looked for at past the nearest, metres, and the places round the animal at each. */
const PAST = [0, 1, 2, 3, 5] as const, WIDE = [16, 19, 22, 26, 30, 36, 44, 52, 60, 75, 90, 110, 130] as const, AROUND = 24
/** What a place costs with something before the animal. */
const HIDDEN = 6

/**
 * A place to start a visit beside the animal. Beside it on a bench with a lens on the vehicle's side of it (`meetWatch`), then on
 * easier ground, then further off with the chase camera's own picture, and last where the ground may hide it. An animal that
 * walks is met at the place given, where a slow visitor first sees it, and the picture is to hold wherever it stands in `looks`.
 * Lava, water, a trunk or a rock, the family, its camp and the way it walks are refused by all of them. Undefined when nothing
 * within 130 m will do. With `crowd` it is for one more visitor, and undefined when nowhere
 * is clear of the others. Where no lens fits, only the places are asked, not whether a vehicle shows from behind this one.
 */
export function meetFind(animal: Whereabouts, ground: MeetGround, aspect?: number, about?: MeetAbout, crowd?: MeetCrowd): MeetSpot | undefined {
  return drain(findSteps(animal, ground, aspect, about, crowd))
}
/** `meetFind`, a lens at a time. `better` is told of every place that is the best so far. */
function* findSteps(animal: Whereabouts, ground: MeetGround, aspect: number = MEET_ASPECT, about?: MeetAbout, crowd?: MeetCrowd, better?: (spot: MeetSpot) => void): Generator<SliceStep, MeetSpot | undefined> {
  if (!Number.isFinite(animal.x + animal.y + animal.z)) return undefined
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const at: Whereabouts = { ...animal, x: near(animal.x), z: near(animal.z) }, { way: walked = [], camp } = about ?? {}, underwater = animal.underwater === true
  ground = withSolids(ground, about?.solids)
  // One that answers only a near visitor is met by the nearer lens, so that the vehicle behind that lens is near enough.
  const backs = animal.tall ? lensBacks(animal, aspect) : [0], first = animal.within === undefined ? backs[0] : Math.min(...backs)
  const least = Math.max(animal.keep ?? MEET_BIG, animal.tall ? first * Math.cos(SWINGS[0]) + HULL_ROOM + .01 : 0)
  const facing = Math.atan2(at.hx, at.hz), sun = ground.sunAt?.(at.x, at.z), family = animal.herd ?? []
  const look = function* (distances: readonly number[], bench: number, lens: boolean, seen = true): Generator<SliceStep, MeetSpot | undefined> {
    let best: MeetSpot | undefined, cost = Infinity
    for (const distance of distances) for (let k = 0; k < AROUND; k++) {
      // Round the animal from straight before its face, a step to one side, a step to the other.
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / AROUND, way = facing + turn, sx = Math.sin(way), sz = Math.cos(way)
      // With a lens of its own it is the lens that sees the animal, and that stands no further round it than its widest swing,
      // or 60 degrees where the animal names the angles it likes (`aside`).
      const lit = sun ? (1 - (sx * sun.x + sz * sun.z)) / 2 * SHADE : 0, seenFrom = lens ? faceCost(way, at, at.aside?.length ? Math.PI / 3 : Math.max(...SWINGS)) : Math.abs(turn) * FACE + lit
      const base = seenFrom + (distance - distances[0]) * .15
      if (base >= cost) continue
      const x = near(at.x + sx * distance), z = near(at.z + sz * distance), y = footing(ground, x, z, bench, 4, underwater)
      if (!Number.isFinite(y)) continue
      const within = (p: { x: number; z: number }, r: number) => Math.hypot(near(p.x - x), near(p.z - z)) < r
      const joins = crowd ? crowdCost(crowd, { x, y, z }, at, size) : 0
      if (base + joins >= cost) continue
      if (family.some(one => within(one, MEET_HERD)) || walked.some(one => within(one, about?.wayRoom ?? WAY_ROOM))) continue
      // The camp's own ground, its hut and its sleds, with the whole of the vehicle off it.
      if (camp && within(camp.hearth, CAMP_GROUND + HULL)) continue
      // The nose to the animal, and the chase camera's line off it, so that the animal shows left of the vehicle.
      const heading = way, line = way - asideAt(distance, aspect)
      if (!cameraRoom(ground, x, y, z, line, underwater)) continue
      const spot: MeetSpot = { x, y, z, heading, look: line, distance, seen }
      let more = joins
      if (lens) {
        const lensed = watch(ground, spot, at, aspect, crowd, cost - base - joins)
        yield
        if (!lensed) continue
        spot.pose = lensed.pose
        more += lensed.price + viewCost(Math.atan2(near(spot.pose.x - at.x), near(spot.pose.z - at.z)), at, sun) - seenFrom
      } else if (seen) {
        const eye = chaseEye(spot, line)
        if (!sight(ground, eye, at, MEET_BACK, undefined, underwater)) continue
        if (!sight(ground, eye, at, MEET_BACK, .3, underwater)) more += HIDDEN
      }
      // Level with it or a little over it is best; up at it from below is worst.
      const rise = y - at.y, all = base + more + (rise < 0 ? -rise * 1.5 : Math.max(0, rise - 3))
      if (all < cost) { cost = all; best = spot; better?.(spot) }
    }
    return best
  }
  const beside = PAST.map(more => least + more), wide = [...beside, ...WIDE.filter(d => d > least + 5)]
  // Small animals need the close lens. On a busy ledge the first clear parking place can also be
  // further out than the usual five metres of search. Keep the lens close in either case.
  const tryWideLens = animal.tall !== undefined && (animal.tall < MEET_SMALL || about?.wayRoom !== undefined)
  const heard = animal.within === undefined ? [] : beside.filter(distance => distance <= animal.within!)
  // One more visitor's vehicle may stand further off, since the lens does not go with it.
  if (crowd) return (yield* look(heard, EASY, true)) ?? (yield* look(beside, BENCH, true)) ?? (yield* look(wide.filter(d => d <= CROWD_FAR), EASY, true)) ?? (yield* look(wide, EASY, false))
  return (yield* look(heard, BENCH, true)) ?? (yield* look(heard, EASY, true)) ?? (yield* look(beside, BENCH, true)) ?? (yield* look(beside, EASY, true)) ?? (tryWideLens ? (yield* look(wide.filter(d => d < LINK_POSE_FAR && d > least + 5), EASY, true)) : undefined) ?? (yield* look(wide, EASY, false)) ?? (yield* look(wide, EASY, false, false))
}

/**
 * Where others who open the same link stand while somebody is at the start: in rows behind it, away from the family, and then
 * beside it. Off the way they walk and the camp's ground, as the start is.
 */
function besideStart(spot: MeetSpot, from: Place, room: number, ground: MeetGround, about?: MeetAbout, underwater = false): { x: number; z: number }[] {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d, out: { x: number; z: number }[] = []
  const dx = near(spot.x - from.x), dz = near(spot.z - from.z), long = Math.hypot(dx, dz) || 1, ax = dx / long, az = dz / long
  for (const back of [1, 2, 3, 4, 0]) for (const across of [0, 1, -1, 2, -2, 3, -3]) {
    if (!back && !across) continue
    const x = near(spot.x + (ax * back + az * across) * APART), z = near(spot.z + (az * back - ax * across) * APART)
    const off = (p: { x: number; z: number }) => Math.hypot(near(p.x - x), near(p.z - z))
    if (off(from) < room || about?.camp && off(about.camp.hearth) < CAMP_GROUND + HULL || about?.way.some(one => off(one) < (about.wayRoom ?? WAY_ROOM))) continue
    if (Number.isFinite(footing(ground, x, z, EASY, MEET_BERTH, underwater))) out.push({ x, z })
  }
  return out
}

/**
 * Seated camp approach (#1275): drop visitors at least 3x further back than the camp's 12 m parking apron (`>= 36 m`,
 * targeting ~44 m) pointed straight at the hearth so they arrive behind their vehicle in chase camera and drive up
 * slowly in suspense. Small angular fans stay inside the open entrance arc when straight ahead hits a tree, cliff or lead.
 */
export const CAMP_APPROACH_MULT = 3, CAMP_APPROACH_MIN = 36
const CAMP_APPROACH_DISTANCES = [44, 48, 40, 52, 36, 56, 62, 68] as const
const CAMP_APPROACH_ANGLES = [0, 6, -6, 12, -12, 18, -18, 24, -24, 30, -30].map(degrees => degrees * Math.PI / 180)
const CAMP_BERTH = HULL + .5

/** Whether the straight drive-up lane from `(x, z)` into the camp opening (`CAMP_GROUND + HULL`) is dry, smooth and unobstructed. */
function drivableCampApproach(ground: MeetGround, hearth: Place, x: number, z: number, checkClear: boolean): boolean {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const dx = near(x - hearth.x), dz = near(z - hearth.z), length = Math.hypot(dx, dz)
  const start = CAMP_GROUND + HULL
  if (!(length >= start)) return false
  const ux = dx / length, uz = dz / length
  let prevY = ground.heightAt(near(hearth.x + ux * start), near(hearth.z + uz * start))
  if (!Number.isFinite(prevY)) return false
  for (let d = start; d <= length; d = Math.min(length, d + 2)) {
    const px = near(hearth.x + ux * d), pz = near(hearth.z + uz * d), py = ground.heightAt(px, pz)
    if (!Number.isFinite(py) || ground.lavaAt(px, pz) || ground.liquidHeightAt(px, pz) > py + .15) return false
    if (!(ground.upAt(px, pz) >= EASY) || Math.abs(py - prevY) > 1.2) return false
    if (checkClear && ground.clear?.(px, pz, HULL) === false) return false
    prevY = py
    if (d === length) break
  }
  return true
}

/**
 * The drive-up approach for a family at its fire (#1275): at least 3x further back from the hearth than the camp's
 * 12 m parking apron (`>= 36 m`), along a clean drivable lane pointed straight at the hearth, with the chase camera
 * landing directly behind the vehicle looking over the hood toward the glowing camp (no close-up portrait lens).
 */
export function meetCampApproach(camp: MeetCamp, ground: MeetGround, crowd?: MeetCrowd, beside?: { x: number; z: number }, most = 0): MeetSpot | undefined {
  const { hearth, approach } = camp, size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const parkDistance = Math.hypot(near(camp.parking.x - hearth.x), near(camp.parking.z - hearth.z))
  const minDistance = Math.max(CAMP_APPROACH_MIN, parkDistance * CAMP_APPROACH_MULT)
  const evaluate = (rawX: number, rawZ: number, bench: number, needLane: boolean, clearLane: boolean, girth?: number): MeetSpot | undefined => {
    const x = near(rawX), z = near(rawZ)
    const dx = near(x - hearth.x), dz = near(z - hearth.z), distance = Math.hypot(dx, dz)
    if (distance < minDistance - 1e-3) return undefined
    const y = footing(ground, x, z, bench, CAMP_BERTH)
    if (!Number.isFinite(y) || crowd && crowdCost(crowd, { x, y, z }, hearth, size) > most) return undefined
    // Forward along a heading is (-sin, -cos): pointing straight at the hearth from (x, z).
    const heading = Math.atan2(dx, dz)
    if (!cameraRoom(ground, x, y, z, heading)) return undefined
    const eye = { x: near(x + Math.sin(heading) * MEET_CAMERA_BACK), y: y + MEET_CAMERA_UP, z: near(z + Math.cos(heading) * MEET_CAMERA_BACK) }
    if (!sight(ground, eye, hearth, .5, girth)) return undefined
    if (needLane && !drivableCampApproach(ground, hearth, x, z, clearLane)) return undefined
    return { x, y, z, heading, look: heading, distance, seen: true }
  }
  if (beside) {
    return evaluate(beside.x, beside.z, EASY, true, true, .3)
      ?? evaluate(beside.x, beside.z, EASY, true, false)
      ?? evaluate(beside.x, beside.z, EASY, false, false)
  }
  const line = Math.atan2(approach.x, approach.z)
  const distances = CAMP_APPROACH_DISTANCES.some(d => d >= minDistance - 1e-3)
    ? CAMP_APPROACH_DISTANCES.filter(d => d >= minDistance - 1e-3)
    : [minDistance * 1.2, minDistance * 1.35, minDistance, minDistance * 1.55]
  const passes: readonly [bench: number, needLane: boolean, clearLane: boolean, girth: number | undefined][] = [
    [BENCH, true, true, .3],
    [EASY, true, true, .3],
    [EASY, true, false, undefined],
    [EASY, false, false, undefined],
  ]
  for (const [bench, needLane, clearLane, girth] of passes) {
    for (const distance of distances) for (const swing of CAMP_APPROACH_ANGLES) {
      const yaw = line + swing
      const spot = evaluate(hearth.x + Math.sin(yaw) * distance, hearth.z + Math.cos(yaw) * distance, bench, needLane, clearLane, girth)
      if (spot) return spot
    }
  }
  return undefined
}

/** How many share a room, each with a number of their own (`slot`). */
const SEATS = MAX_WORLD_VEHICLES
const mod = (n: number, by: number): number => (n % by + by) % by, numberOf = (slot: number): number => mod(slot, SEATS)
/** The least between two places of the ground's own pattern, metres: `APART`, and a little for a vehicle that settles. */
const PLACE = 7.05
/** How far from the lens a vehicle may be put, metres, short of where the hold lets the lens go, and how far with no lens. */
const SEAT_REACH = LINK_POSE_FAR - 3, SEAT_FAR = 130
/** The clocks of two who come in one second may be this far apart, seconds: a start is chosen for the nearest whole step of the room's time. */
const SEAT_STEP = 3
/** The members of one band are never further from the first of it, metres. */
const BAND_WIDE = 30
/** How far an animal may walk on, metres, between the first look and the one as the cover lifts. */
const WALKS_ON = 8
/** The room kept from the places a first visitor may have been given meanwhile, on whichever screen, metres. */
const FIRST_ROOM = APART + 1
interface GroundPlace { x: number; z: number; number: number; /** Of three neighbours each has another turn. */ turn: number }
/** How far a place may be moved to where a vehicle can stand, metres: two that move in one turn are never nearer than `PLACE` after it. */
const NUDGE = PLACE * (Math.sqrt(3) - 1) / 2 - .01
/** Where a place is moved to, the nearest first. */
const NUDGES = [NUDGE / 2, NUDGE].flatMap((r, ring) => Array.from({ length: 6 }, (_, k) => ({ x: r * Math.cos((k + ring / 2) * Math.PI / 3), z: r * Math.sin((k + ring / 2) * Math.PI / 3) })))
/** The six neighbours of a place in the pattern, in steps along a row and of rows, and how far their turns are on. */
const NEXT_ONES = [[1, 0, 2], [-1, 0, 1], [0, 1, 1], [0, -1, 2], [1, -1, 1], [-1, 1, 2]] as const
/**
 * Where a place of the pattern is once it is settled. Between cliffs few are where a vehicle can stand, so one that is no good is moved to
 * the next ledge, clear of its six neighbours. It hangs on nothing but the ground close by: whoever asks, at whatever moment, finds the same.
 */
function settler(ground: MeetGround, underwater = false) {
  // Not on what grows or stands there: that is set out late, and by then somebody may have asked.
  const size = ground.size, bare: MeetGround = { ...ground, clear: undefined }, near = (d: number) => size ? wrapCoord(d, size) : d
  const stands = (at: { x: number; z: number }) => footing(bare, at.x, at.z, EASY, MEET_BERTH, underwater), { dx, dz } = patternOf(size), known = new Map<string, Place | null>(), firm = new Map<string, number>()
  const key = (at: { x: number; z: number }) => `${at.x.toFixed(1)} ${at.z.toFixed(1)}`
  const firmAt = (at: { x: number; z: number }) => { const id = key(at), y = firm.get(id) ?? stands(at); firm.set(id, y); return y }
  const settle = (at: { x: number; z: number; turn: number }): Place | null => {
    const id = key(at), done = known.get(id)
    if (done !== undefined) return done
    let place: Place | null = null
    const y = firmAt(at)
    if (Number.isFinite(y)) place = { x: at.x, y, z: at.z }
    else {
      let beside: Place[] | undefined
      for (const by of NUDGES) {
        const to = { x: near(at.x + by.x), z: near(at.z + by.z) }, high = stands(to)
        if (!Number.isFinite(high)) continue
        // Its neighbours that stand where they are, and those moved in a turn before its own.
        beside ??= NEXT_ONES.flatMap(([i, j, on]) => {
          const one = { x: near(at.x + (i + j / 2) * dx), z: near(at.z + j * dz), turn: (at.turn + on) % 3 }, y = firmAt(one), moved = Number.isFinite(y) ? { ...one, y } : one.turn < at.turn ? settle(one) : null
          return moved ? [moved] : []
        })
        if (beside.some(one => Math.hypot(near(one.x - to.x), near(one.z - to.z)) < PLACE)) continue
        place = { x: to.x, y: high, z: to.z }
        break
      }
    }
    known.set(id, place)
    return place
  }
  return settle
}
/** The steps of the pattern. On a world that repeats a whole number of patterns goes round, so that it meets itself at the seam. */
function patternOf(size?: number) {
  const high = PLACE * Math.sqrt(3) / 2
  return { dx: size ? size / (Math.max(1, Math.floor(size / PLACE / 6)) * 6) : PLACE, dz: size ? size / (Math.max(1, Math.floor(size / high / 4)) * 4) : high }
}
/**
 * The places of the ground near a point, each with the number it belongs to: the ground of every world is laid out in one pattern of
 * places `PLACE` apart, a triangle to its neighbours, and each number has every twelfth. So two visitors never have one place, though
 * neither has heard of the other, they asked at different moments, their screens differ, or the animal walked on between.
 */
function groundPlaces(at: { x: number; z: number }, reach: number, size?: number): GroundPlace[] {
  const { dx, dz } = patternOf(size), out: GroundPlace[] = []
  for (let j = Math.ceil((at.z - reach) / dz); j * dz <= at.z + reach; j++) for (let i = Math.ceil((at.x - reach) / dx - j / 2); (i + j / 2) * dx <= at.x + reach; i++) {
    const x = (i + j / 2) * dx, z = j * dz, number = mod(i, 2) * 6 + mod(j - i, 6), turn = mod(j - i, 3)
    if (Math.hypot(x - at.x, z - at.z) <= reach) out.push(size ? { x: wrapCoord(x, size), z: wrapCoord(z, size), number, turn } : { x, z, number, turn })
  }
  return out
}

type Seated = { spot: MeetSpot; how: string; beside: { x: number; z: number }[] }
/** A place given to one number. */
interface Seat extends Place { of: number; /** Counted off round one that answers only near. */ hears?: boolean }
type SeatLens = { pose: MeetPose; aspect: number; back: number }
/** One who is met and what goes with it. */
interface SeatRound {
  /** Who is met, with its `looks`. */
  met: Whereabouts
  its?: MeetAbout
  /** What the first visitor of all is given here, on a wide screen and on a phone. */
  firsts: readonly (MeetSpot & { shape: number })[]
  /** Nobody opens the link here by themselves: the best place is free to be given. */
  spare?: boolean
  /** Where those stand who opened it by themselves a moment before or after. */
  begins?: readonly { x: number; z: number }[]
}
/** What a place gives up. */
function seatRules(ground: MeetGround, { met, its, firsts, spare, begins = [] }: SeatRound, away: number) {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d, off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(near(a.x - b.x), near(a.z - b.z))
  const underwater = met.underwater === true
  const family = [met, ...met.herd ?? []], way = its?.way ?? []
  const lenses: SeatLens[] = firsts.flatMap(({ pose, shape }) => pose ? [{ pose, aspect: shape, back: off(pose, met) }] : [])
  /** Off the family, its way and its camp. */
  const free = (at: { x: number; z: number }) => !family.some(one => off(one, at) < MEET_HERD) && !way.some(one => off(one, at) < (its?.wayRoom ?? WAY_ROOM)) && !(its?.camp && off(its.camp.hearth, at) < CAMP_GROUND + HULL)
    && !its?.solids?.some(p => off(p, at) < MEET_BERTH + p.radius)
  const firm = (at: { x: number; z: number }) => footing(ground, at.x, at.z, EASY, MEET_BERTH, underwater)
  /** Infinity where a vehicle may not stand at all, else the less the better. `more` are the lenses of those heard from. */
  const price = (car: Place & { hears?: boolean }, more: readonly SeatLens[] = []): number => {
    if ([...spare ? [] : firsts, ...begins].some(one => off(one, car) < FIRST_ROOM)) return Infinity
    // Round one that answers only near the places are counted off (`hearingPlaces`): the ground's own begin beyond them.
    if (off(car, met) < (met.within === undefined || car.hears ? away : met.within + PLACE)) return Infinity
    let price = 0
    for (const one of [...lenses, ...more]) {
      const bar = bars(one.pose, car, one.aspect, one.back, size)
      if (bar > 1) return Infinity
      if (bar) price = 200
    }
    if (!spare && firsts.some(one => off(car, met) < off(one, met) + APART)) price += 100
    const distance = off(car, met)
    if (!cameraRoom(ground, car.x, car.y, car.z, Math.atan2(near(car.x - met.x), near(car.z - met.z)) - asideAt(distance, MEET_ASPECT), underwater)) price += 50
    return price
  }
  return { near, off, family, firsts, lenses, free, firm, price, from: firsts[0]?.pose ?? firsts[0] ?? met }
}
/** The order in which few places are dealt out. A link is mostly opened by two or three, so the first friends have three times the choice. */
const DEAL = [1, 2, 3, 4, 5, 6, 1, 2, 7, 8, 9, 10, 1, 2, 11, 0]
/**
 * The places round where several herds live, each given to one number and to no other. They are given by the ground alone, so two who ask
 * never have the same, whenever each of them asks and whoever else either has heard of. Where there are many round a herd each number has
 * its own of the ground's pattern (`groundPlaces`). Where there are few, as between cliffs, they go round by turns over one herd after
 * another, so that everybody has one somewhere.
 */
function herdSeats(ground: MeetGround, homes: readonly { x: number; z: number }[], away: number, settle: ReturnType<typeof settler>): Seat[][] {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d, off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(near(a.x - b.x), near(a.z - b.z)), given: Seat[] = []
  // The nearest that are not in the herd's own way are dealt out first, so that the first to come are beside each other.
  const worth = (d: number) => Math.abs(d - away - PLACE / 2)
  let turn = 0
  return homes.map(home => {
    const all = groundPlaces(home, SEAT_REACH, size).flatMap(at => { const place = settle(at); return place ? [{ ...place, of: at.number }] : [] }), few = all.length < 2 * SEATS
    const here = all.filter(at => !given.some(one => off(one, at) < 1)).sort((a, b) => worth(off(a, home)) - worth(off(b, home)) || a.of - b.of)
    if (few) for (const seat of here) seat.of = DEAL[turn++ % DEAL.length]
    given.push(...here)
    return all.map(at => given.find(one => off(one, at) < 1)!)
  })
}

interface SeatAsk extends SeatRound {
  number: number
  /** The places of herds that live here, for whom they are given. Else each number has its own of the ground's pattern. */
  herds?: { seats: readonly Seat[]; all: readonly Seat[] }
  settle: ReturnType<typeof settler>
  /** The lens this visitor would have with nobody else there. */
  alone?: MeetPose
  /** The animals as they stand now. */
  stand: readonly { x: number; z: number }[]
  /** Where the visitor's vehicle stands already. */
  mine?: { x: number; z: number }
  /** The start with the best picture, for which only the vehicle may have to stand elsewhere. */
  spot: MeetSpot
  /** The nearest a start is to it, metres. */
  away: number
  cars: readonly Place[]
  crowd?: MeetCrowd
  aspect: number
  ground: MeetGround
  /** The lenses of those who look at another of its kind near. */
  elsewhere?: readonly SeatLens[]
  /** Round one that answers only near: where first visitors stand on the bare ground, from which its places are counted off. */
  counted?: readonly Place[]
}
/**
 * Where one visitor's vehicle stands for a picture that is chosen: the best of their own places, out of the pictures of others
 * and of their own, never before the animal in somebody's picture nor within `CROWD_LENS` of a lens: further back is better than in the way.
 * One who has a place already keeps it while it is clear of plants, people and the animals and has a picture. `near` is a place with a
 * picture, `far` one further off, for when no herd has any.
 */
function ownSeat({ number, herds, settle, stand, alone, mine, spot, away, cars, crowd, aspect, ground, elsewhere = [], counted = [], ...round }: SeatAsk): { places: readonly Seat[]; near?: Seated; far: () => Seated | undefined } {
  const size = ground.size, { met } = round, { near, off, free, firm, price, from } = seatRules(ground, round, away), pose = spot.pose
  const lenses: SeatLens[] = [...(crowd?.lenses ?? []).map(one => ({ ...one, back: off(one.pose, met) })), ...elsewhere]
  const seats: Seat[] = []
  // As they are now: something may have been set out there since they were given.
  const seat = (at: Seat) => { const y = at.of === number && free(at) ? firm(at) : NaN; if (Number.isFinite(y)) seats.push({ ...at, y }) }
  const around = (centre: Place) => {
    for (const at of groundPlaces(centre, SEAT_REACH, size)) if (at.number === number) {
      const place = settle(at)
      if (place) seat({ ...place, of: number })
    }
  }
  if (herds) herds.seats.forEach(seat)
  else {
    if (met.within !== undefined) hearingPlaces(met, met.within, away, ground, free, counted).forEach(seat)
    around(from)
  }
  /** Its own lens wherever that goes with the animal, and where it stands for somebody who asked for less motion. */
  const eyes = pose ? [pose, ...(met.looks ?? []).filter((_, i) => i % JUDGED === 0).map(at => carried(pose, met, at, size)),
    { ...pose, x: met.x + near(pose.x - met.x) * (pose.still ?? 1), z: met.z + near(pose.z - met.z) * (pose.still ?? 1) }] : []
  const hidden = (car: Place) => eyes.every(eye => off(eye, car) >= CROWD_LENS && !showsHull(eye, car, aspect, size))
  const put = (car: Place, lens: MeetPose | undefined): MeetSpot => {
    const heading = Math.atan2(near(car.x - met.x), near(car.z - met.z)), distance = off(car, met)
    return { x: car.x, y: car.y, z: car.z, heading, look: heading - asideAt(distance, aspect), distance, seen: spot.seen, ...(lens ? { pose: lens } : {}) }
  }
  /** The picture for a vehicle there: the one chosen, while it does not show the vehicle; else one from the vehicle's own side. */
  const pictured = (car: Place): MeetSpot => {
    if (pose && hidden(car) && off(pose, car) <= SEAT_REACH) return put(car, pose)
    const bare = put(car, undefined), own = watch(ground, bare, met, aspect, crowd)
    if (own && off(own.pose, car) <= SEAT_REACH) return { ...bare, pose: own.pose }
    // Its own vehicle behind the animal, small, is still a picture of the animal.
    return pose && off(pose, car) <= SEAT_REACH && bars(pose, car, aspect, off(pose, met), size) < 2 ? put(car, pose) : bare
  }
  const taken = (car: { x: number; z: number }, room: number) => cars.some(one => off(one, car) < room)
  /** What a place costs this visitor, now. It is theirs alone, so nothing here can send two to one place. */
  const cost = (car: Seat): number => {
    if (taken(car, APART) || !free(car)) return Infinity
    const lens = off(pose ?? from, car)
    // On the animal's own side of the lava, where there is one, so that the visitor can drive up to it.
    const cutOff = [.25, .5, .75].some(k => ground.lavaAt(near(car.x + near(met.x - car.x) * k), near(car.z + near(met.z - car.z) * k)))
    return price(car, lenses) + lens + (cutOff ? 60 : 0) + (pose && !hidden(car) ? 400 : 0) + (pose && lens > SEAT_REACH ? 2000 : pose && lens > SEAT_REACH - WALKS_ON ? 30 : 0)
  }
  /** One that answers only near is there to be heard: a place in its hearing with a picture goes before any other, however much nicer. */
  const answered = ({ car, cost }: { car: Seat; cost: number }) => !!car.hears && cost < 2000
  const sorted = (some: readonly Seat[], most: number) => some.map(car => ({ car, cost: cost(car) })).filter(one => one.cost < most).sort((a, b) => Number(answered(b)) - Number(answered(a)) || a.cost - b.cost).map(one => one.car)
  const places = sorted(seats, 2000), seated = (car: Place, how: string, others: readonly Place[]): Seated => ({ spot: pictured(car), how, beside: others.filter(one => off(one, car) >= APART).slice(0, 6).map(({ x, z }) => ({ x, z })) })
  let kept: Seated | undefined
  if (mine) {
    // Off everybody as they stand, and off where they walk while it is looked at. Where they go a minute from now is no reason to move anybody.
    const y = firm(mine), distant = off(mine, met) > SEAT_REACH + WALKS_ON
    const stays = Number.isFinite(y) && !taken(mine, APART - .5) && (!distant || free(mine))
      && stand.every(one => off(one, mine) >= MEET_HERD) && (met.looks ?? []).every(one => off(one, mine) >= WAY_ROOM)
    if (stays) kept = seated({ x: near(mine.x), y, z: near(mine.z) }, ', where they stood', places)
    // The others who came may have sent the best lens elsewhere. One this visitor would have by themselves is as good, while nobody is before it.
    if (kept && !kept.spot.pose) {
      const car = kept.spot, plain = [alone, watch(ground, car, met, aspect)?.pose].find(one => one && off(one, car) <= SEAT_REACH && [car, ...cars].every(at => bars(one, at, aspect, off(one, met), size) < 2))
      if (plain) kept = { ...kept, spot: put(car, plain) }
    }
    if (kept?.spot.pose) return { places, near: kept, far: () => kept }
  }
  // Where others stand about it, the first of the nearer places whose picture has none of them before the animal.
  // One with none of them nearer the lens than the animal, at the edge of the picture either, goes before that.
  let open: Seat | undefined, clearest: Seat | undefined, least = Infinity
  if (met.among) for (const car of places) {
    const { pose: lens } = pictured(car), price = lens ? amongCost(met, Math.atan2(near(lens.x - met.x), near(lens.z - met.z)), off(lens, met), aspect, size) : Infinity
    if (price < least) { least = price; clearest = car }
    if (price < AMONG_BEFORE) open ??= car
    if (price < AMONG_LARGER) { open = car; break }
  }
  // Everywhere of their own somebody is before it, seen from their own side: they share the picture of whoever comes first, while no vehicle shows in it.
  // Whoever came first stands close behind that lens, as in their own picture: it is enough that no vehicle is in it or shows through it
  // wherever it goes. The newcomer's own, far off beyond the animal, may be in it, as in any picture (`pictured`).
  let shared: Seated | undefined
  if (met.among && !open) {
    const theirs = round.firsts.flatMap(({ pose: lens, shape }) => lens && shape < 1 === aspect < 1 && amongCost(met, Math.atan2(near(lens.x - met.x), near(lens.z - met.z)), off(lens, met), aspect, size) < AMONG_BEFORE ? [lens] : [])
    const goes = (lens: MeetPose) => [lens, ...(met.looks ?? []).filter((_, i) => i % JUDGED === 0).map(at => ({ ...lens, x: lens.x + near(at.x - met.x), z: lens.z + near(at.z - met.z) }))]
    const bare = theirs.filter(lens => goes(lens).every(eye => cars.every(at => off(eye, at) > HULL + HULL_ROOM / 2 && !showsHull(eye, at, aspect, size))))
    for (const wholly of [true, false]) for (const car of shared ? [] : places) {
      const lens = bare.find(one => off(one, car) <= SEAT_REACH && (wholly ? off(one, car) >= CROWD_LENS && !showsHull(one, car, aspect, size) : bars(one, car, aspect, off(one, met), size) < 2))
      if (lens) { shared = { ...seated(car, ', at their own place, with the first one\'s picture', places), spot: put(car, lens) }; break }
    }
  }
  const best = open ?? clearest ?? places[0]
  const how = kept ? ', at their own place, since it is out of sight from where they stood' : ', at their own place'
  const first = shared ?? (best && seated(best, how, places))
  // Beyond the hearing ring, a place across the animal can be too far from the
  // first visitor's lens but close to its own. Try this slot's ground pattern
  // around the animal before parking out of sight. Keep the same lens limit.
  if (!first && !herds && pose && met.within !== undefined) {
    seats.length = 0
    around(met)
    for (const car of sorted(seats, Infinity)) {
      const near = seated(car, how, places)
      if (near.spot.pose) return { places, near, far: () => near }
    }
  }
  const farther = () => {
    const given = herds?.all ?? [], far = groundPlaces(from, SEAT_FAR, size).filter(at => at.number === number && free(at) && !given.some(one => off(one, at) < PLACE)).map(at => ({ x: at.x, y: firm(at), z: at.z, of: number })).filter(at => Number.isFinite(at.y)), [best] = sorted(far, Infinity)
    return best && seated(best, ', at their own place', [])
  }
  if (!kept || first?.spot.pose) return { places, near: first, far: farther }
  const parked = kept.spot
  if (parked.distance <= SEAT_REACH + WALKS_ON) return { places, near: kept, far: () => kept }
  // Try the other herds for a close picture first. Out of lens range, judge each car's own
  // view, since the original search's `seen` describes a different parking place.
  return { places, far: () => {
    const next = first ?? farther()
    if (!next) return kept
    if (next.spot.pose) return next
    const world = withSolids(ground, round.its?.solids), underwater = met.underwater === true
    const sees = (p: MeetSpot) => cameraRoom(world, p.x, p.y, p.z, p.look, underwater) && sight(world, chaseEye(p, p.look), met, MEET_BACK, .3, underwater)
    if (!sees(next.spot)) return kept
    if (next.spot.distance >= parked.distance && sees(parked)) return kept
    return { ...next, how: ', at their own place' }
  } }
}
/**
 * The places round one that answers only near, and stays where it is: there are too few for the pattern of the whole ground. They are
 * counted off from where the first visitor on a wide screen begins, and all by the bare ground alone. So a place has one owner, whether the
 * plants stood already when somebody asked or not. Those where first visitors begin (`starts`) are given last: the first friends would only lose them.
 */
function hearingPlaces(at: Whereabouts, within: number, away: number, ground: MeetGround, free: (at: { x: number; z: number }) => boolean, starts: readonly Place[]): Seat[] {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d, off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(near(a.x - b.x), near(a.z - b.z))
  const bare: MeetGround = { ...ground, clear: undefined }, from = starts[0] ? Math.atan2(near(starts[0].x - at.x), near(starts[0].z - at.z)) : 0, out: Place[] = []
  const begin = (one: { x: number; z: number }) => starts.some(start => off(one, start) < FIRST_ROOM)
  for (const last of [false, true]) for (let k = 0; k <= 180; k += 2) for (const side of k ? [1, -1] : [1]) for (const r of [within - .2, (within + away) / 2, away + .1]) {
    const way = from + side * k * Math.PI / 180, x = near(at.x + Math.sin(way) * r), z = near(at.z + Math.cos(way) * r)
    if (r < away || begin({ x, z }) !== last || !free({ x, z }) || out.some(one => off(one, { x, z }) < PLACE)) continue
    const y = footing(bare, x, z, EASY, MEET_BERTH, at.underwater === true)
    if (Number.isFinite(y)) out.push({ x, y, z })
  }
  return out.map((one, i) => ({ ...one, of: (i + 1) % SEATS, hears: true }))
}

/** A neighbour this near, metres, may be the one the lens goes round to an animal's back. */
const NEIGHBOUR = 3.5
/** What a start is worth that shares the picture of those who are there: less than any of its own, and more than one far from them. */
const SHARED = .8
/** What a world answers a link with: a start, or only where the animal is when nowhere near it will do. */
export type MeetReply = MeetStart | (MeetAnswer & { position?: undefined })

/**
 * The start for a link, at room time `now`. `ask` is the family's own answer to where the animal is at a time, undefined where
 * none lives. A family at its fire is met as a family, and one with a place to be looked at from is met there; else the one asked
 * for, where it will be as the arrival's cover lifts.
 * `others` are the people who stand there already: a link is shared, and the next to open it is not put before their lens, nor
 * given one that stands at their vehicle. Of an animal that answers only near, they get no start where it does not hear them.
 *
 * One that names others `instead` is met in the first of them with a picture of it and its company, beginning with those somebody
 * stands by already, so that friends who open one link are beside each other. `ask` answers for each by the name given. Nobody
 * else of its family is met: a kid by itself is no meeting.
 *
 * One of a herd that names nobody may have a neighbour standing before its face, and the lens, which looks through nobody, shows its
 * back (nine of 64 capybara starts, 25 December 2026). Then the neighbour is met, if its own face is free, and else the one asked
 * for all the same.
 */
export function meetReply(animal: string, ask: (t: number, name?: string) => Whereabouts | undefined, now: number, ground: MeetGround, aspect?: number, others?: readonly Place[], slot?: number, mine?: { x: number; z: number }): MeetReply | undefined {
  return drain(meetSteps(animal, ask, now, ground, aspect, others, slot, mine))
}

/** Keep the original five rows first. If rocks or slopes leave too few spots,
 * add the perimeter of each larger square around the middle row. */
function* cyberGrid(): Generator<[number, number]> {
  for (let row = 0; row < 5; row++) {
    for (const column of [0, -1, 1, -2, 2]) yield [row, column]
  }
  for (let ring = 3; ring * FIRST_ROOM <= SEAT_FAR; ring++) {
    for (let i = -ring; i <= ring; i++) {
      yield [2 + ring, i]
      yield [2 - ring, i]
      if (Math.abs(i) < ring) {
        yield [2 + i, ring]
        yield [2 + i, -ring]
      }
    }
  }
}

/** The plain south of the shield volcano on public Mars. Park in rows facing the
 * mountain. Filter the terrain before indexing by server slot so every screen
 * agrees on the parking order even before the other vehicles are visible. */
function cyberStart(ground: MeetGround, others: readonly Place[], slot: number, mine?: { x: number; z: number }): MeetReply {
  const heading = -Math.PI / 8, dx = Math.sin(heading), dz = Math.cos(heading)
  const home = -160, anchor = { x: home, y: ground.heightAt(home, 100), z: 100 }
  const free: Vector3[] = []
  let count = 0, position: Vector3 | undefined
  for (const [row, column] of cyberGrid()) {
    const x = home + (row * dx + column * dz) * FIRST_ROOM
    const z = anchor.z + (row * dz - column * dx) * FIRST_ROOM
    const y = footing(ground, x, z, BENCH, MEET_BERTH)
    if (!Number.isFinite(y) || y <= ground.liquidHeightAt(x, z)) continue
    // Number dry places before checking peers. Every twelfth place belongs
    // to the same slot, so a blocked car never takes another slot's start.
    const own = count++ % SEATS === slot
    if (others.some(car => wrapDistance(x, z, car.x, car.z, ground.size ?? 0) < APART)) continue
    const p = new Vector3(x, y, z)
    free.push(p)
    if (own && (!position || (mine && wrapDistance(x, z, mine.x, mine.z, ground.size ?? 0) < 1))) position = p
    if (position && count >= (mine ? SEATS * 2 : SEATS + 4)) break
  }
  const answer = { animal: anchor, home, hour: 10 }
  if (!position) return answer
  return { ...answer, position, heading, look: heading, beside: free.filter(p => p !== position), note: 'facing the Martian shield volcano' }
}

// The lens follows Bigfoot with a constant offset. Check the whole sweep once, after parking,
// including the first frame. A clear view ten seconds ahead can start inside a redwood (#1417).
function forestLens(ground: MeetGround, spot: MeetSpot, at: Whereabouts, path: readonly Whereabouts[], cars: readonly Place[], aspect = MEET_ASPECT) {
  const near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d
  const back = lensBacks(at, aspect)[0], toward = spot.pose ?? spot
  const angle = Math.atan2(near(toward.x - at.x), near(toward.z - at.z))
  const turned = aspect < 1 ? 0 : Math.atan((.5 - LENS_AT) * 2 * MEET_LENS * aspect)
  // Keep the chosen view if possible. Otherwise try the smallest change of angle on either side.
  for (let i = 0; i < 36; i++) {
    const way = angle + Math.ceil(i / 2) * (i % 2 ? 1 : -1) * Math.PI / 18
    const dx = Math.sin(way) * back, dz = Math.cos(way) * back
    const x = near(at.x + dx), z = near(at.z + dz), yaw = way - turned
    if (Math.hypot(near(x - spot.x), near(z - spot.z)) > LINK_POSE_FAR) continue
    const blocked = path.some(p => {
      const eye = { x: near(p.x + dx), z: near(p.z + dz), yaw }
      if (ground.clear?.(eye.x, eye.z, .8) === false || cars.some(car => bars(eye, car, aspect, back, ground.size) === 2)) return true
      // Leave room between half-second samples for the stride and the camera's easing.
      for (let d = .5; d < back; d += .5) {
        if (ground.clear?.(near(p.x + dx * d / back), near(p.z + dz * d / back), .65) === false) return true
      }
      return false
    })
    if (blocked) continue
    const under = ground.heightAt(x, z)
    if (!Number.isFinite(under) || ground.liquidHeightAt(x, z) > under || ground.lavaAt(x, z)) continue
    const y = Math.max(at.y, under) + Math.max(1.1, (at.tall ?? 0) * .85)
    if (!sight(ground, { x, y, z }, at, .25, .45)) continue
    const pitch = Math.atan2(at.y - y, back * Math.cos(turned)) - Math.atan((footOf(aspect) - .5) * 2 * MEET_LENS)
    spot.pose = { x, y, z, yaw, pitch, near: NEAR, still: 1 }
    return
  }
}

// Everyone uses the same seats around the pool, even if they see the
// family at opposite ends of its circuit or arrive on different screens.
export function* shorePlaces(pool: NonNullable<MeetAbout['pool']>, ground: MeetGround, lilies = false, firstOnly = false) {
  const seats: Place[] = []
  const near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d
  const end = firstOnly ? 15 : LINK_POSE_FAR + 12
  for (let r = lilies ? 8 : 18; r <= end && seats.length < SEATS * 2; r += r < 15 ? 1 : 2) {
    const count = Math.ceil(2 * Math.PI * r / 1.6)
    for (let i = 0; i < count; i++) {
      if (i % 24 === 0) yield
      const angle = i * 2 * Math.PI / count
      const x = near(pool.x + r * Math.cos(angle)), z = near(pool.z + r * Math.sin(angle))
      if (ground.heightAt(x, z) <= pool.water + .2 ||
          seats.some(p => Math.hypot(near(p.x - x), near(p.z - z)) < APART)) continue
      const y = footing(ground, x, z, EASY, MEET_BERTH)
      if (Number.isFinite(y)) {
        seats.push({ x, y, z })
        if (firstOnly) return seats
      }
    }
  }
  return seats
}

/** The manatees' round, seconds, and how often the lens that goes with her is asked about on it. */
const ROUND_FOR = 96, ROUND_STEP = 6
/** The first look for dry ground, metres between the tries and how many; the room between two vehicles there, and how far they are spread. */
const DRY_STEP = 14, DRY_TRIES = 7000, DRY_APART = APART + .1, DRY_REACH = 230
/**
 * The places vehicles wait at while a lens goes with the animal: the dry ground nearest to a fixed place and round it, in an order that
 * depends on the bare ground alone. So everybody counts them the same way, whether or not the plants stood already when they asked.
 */
function* dryPlaces(at: { x: number; z: number }, ground: MeetGround): Generator<SliceStep, Place[]> {
  const bare = { ...ground, clear: undefined }, near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d, places: Place[] = []
  let middle: Place | undefined
  for (let i = 0; i < DRY_TRIES && !middle; i++) {
    if (i % 48 === 47) yield
    const r = DRY_STEP * Math.sqrt(i), a = i * 2.399963229728653, x = near(at.x + r * Math.cos(a)), z = near(at.z + r * Math.sin(a)), y = footing(bare, x, z, EASY, HULL)
    if (Number.isFinite(y)) middle = { x, y, z }
  }
  if (!middle) return places
  for (let ring = 0; ring * DRY_APART <= DRY_REACH && places.length < SEATS * 5; ring++) {
    yield
    for (let i = 0, count = Math.max(1, ring * 6); i < count; i++) {
      const a = i * 2 * Math.PI / count, x = near(middle.x + ring * DRY_APART * Math.cos(a)), z = near(middle.z + ring * DRY_APART * Math.sin(a)), y = footing(bare, x, z, EASY, HULL)
      if (Number.isFinite(y)) places.push({ x, y, z })
    }
  }
  return places
}

/** How long a lens that goes with its animal is looked ahead for, seconds, and how often. The first of those looks count for more. */
const ALONG_STEP = 2, ALONG_LOOKS = 30, ALONG_FIRST = 5
/** How near another of the family may come to such a lens, or to its line to the animal, metres. */
const ALONG_NEAR = 1.6, ALONG_BEFORE = .7
/** Where a lens stands on that side of an animal that is somewhere: in the water with it, or over the ground. */
function alongEye(at: Whereabouts, side: number, back: number, up: number, ground: MeetGround): { eye: Place; way: number; bed: number; sunk: boolean } {
  const near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d, middle = at.y + (at.tall ?? 0) / 2
  const way = Math.atan2(at.hx, at.hz) + side, x = near(at.x + back * Math.sin(way)), z = near(at.z + back * Math.cos(way))
  const bed = ground.heightAt(x, z), top = ground.liquidHeightAt(x, z), sunk = ground.liquidHeightAt(at.x, at.z) > at.y
  return { eye: { x, y: Math.max(bed + LINK_POSE_CLEAR + .1, sunk ? Math.min(middle + up, top - WATER_LENS_HEADROOM) : Math.max(middle + up, top + .4)), z }, way, bed, sunk }
}
/**
 * The lens that goes with an animal and turns with it (`MeetPose.turn`), from the side where the bank, the bed, a rock and its own family are
 * least in the way over the next minute. `path` is where the animal is every `ALONG_STEP` seconds of it, beginning with the first picture.
 */
function lensAlong(path: readonly Whereabouts[], back: number, sides: readonly number[], up: number, ground: MeetGround, aspect: number, wood: MeetFilm['wood'] = []): MeetPose | undefined {
  const near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d, first = path[0], turned = aspect < 1 ? 0 : Math.atan((.5 - LENS_AT) * 2 * MEET_LENS * aspect)
  /** Metres from a point to the middle line of a log. */
  const offLog = (x: number, y: number, z: number, { start, end }: { start: Place; end: Place }) => {
    const lx = near(end.x - start.x), ly = end.y - start.y, lz = near(end.z - start.z), px = near(x - start.x), py = y - start.y, pz = near(z - start.z)
    const k = Math.max(0, Math.min(1, (px * lx + py * ly + pz * lz) / (lx * lx + ly * ly + lz * lz || 1)))
    return Math.hypot(px - lx * k, py - ly * k, pz - lz * k)
  }
  let best: MeetPose | undefined, fewest = Infinity
  for (const side of sides) {
    let poor = 0
    for (const [i, at] of path.entries()) {
      const { eye, way, bed, sunk } = alongEye(at, side, back, up, ground), middle = (at.tall ?? 0) / 2, sin = Math.sin(way), cos = Math.cos(way)
      const wall = bed > at.y + middle + Math.max(up, 0) || sunk && !(ground.liquidHeightAt(eye.x, eye.z) > bed + .8)
      const before = (at.herd ?? []).some(one => {
        const dx = near(one.x - at.x), dz = near(one.z - at.z), along = back - (dx * sin + dz * cos), across = Math.abs(dx * cos - dz * sin), high = (one.y ?? at.y) - at.y
        return Math.abs(high) < 2 && (Math.hypot(along, across) < ALONG_NEAR || along > 0 && along < back - .6 && across < ALONG_BEFORE)
      })
      const log = wood.some(one => offLog(eye.x, eye.y, eye.z, one) < one.radius + LINK_POSE_GIRTH
        || [.25, .5, .75].some(k => offLog(eye.x + near(at.x - eye.x) * k, eye.y + (at.y + middle - eye.y) * k, eye.z + near(at.z - eye.z) * k, one) < one.radius))
      if (wall || before || log || ground.clear?.(eye.x, eye.z, LINK_POSE_GIRTH) === false || !sight(ground, eye, at, middle, LINK_POSE_GIRTH)) poor += i < ALONG_FIRST ? 6 : 1
      if (poor >= fewest) break
    }
    if (poor >= fewest) continue
    fewest = poor
    const { eye, way, sunk } = alongEye(first, side, back, up, ground)
    best = { ...eye, yaw: way - turned, pitch: Math.atan2(first.y + (first.tall ?? 0) / 2 - eye.y, back * Math.cos(turned)), near: NEAR, still: 1, turn: { hx: first.hx, hz: first.hz }, ...(sunk ? { under: true } : {}) }
    if (!poor) break
  }
  return best
}

/**
 * A start for a visitor whose time was up before the first piece of a look: the first picture there is, which the bears' look has after a
 * hundredth of its work, or else a plain place beside the animal.
 */
export function meetPlain(animal: string, ask: (t: number, name?: string) => Whereabouts | undefined, now: number, ground: MeetGround, aspect?: number, others?: readonly Place[], slot?: number): MeetStart | undefined {
  let late: MeetSoFar | undefined
  const steps = meetSteps(animal, ask, now, ground, aspect, others, slot, undefined, one => { late = one })
  for (let i = 0; i < LATE_PIECES && !late?.found; i++) {
    const step = steps.next()
    if (!step.done) continue
    if (step.value?.position) return step.value
    break
  }
  return late?.start()
}

/** A lens over the water: how far from the face, and on a tall screen, which cut her side off at that; how far over the calm sea, and the least water under a hull, metres. */
const SEAT_BACK = 12, SEAT_BACK_TALL = 18, SEAT_UP = 2.2, SEAT_DEEP = 3
/**
 * The start on the water beside an animal that comes up: a hull at rest, its nose to where the face shows, and a lens between them that
 * waits there and never moves. Undefined where there is no water for one.
 */
function seatAfloat(place: { x: number; z: number }, aim: Place, ground: MeetGround, aspect: number, others: readonly Place[]): MeetSpot | undefined {
  const size = ground.size, near = (d: number) => size ? wrapCoord(d, size) : d
  const turned = aspect < 1 ? 0 : Math.atan((.5 - LENS_AT) * 2 * MEET_LENS * aspect)
  const x = near(place.x), z = near(place.z), y = ground.liquidHeightAt(x, z)
  if (!(y - ground.heightAt(x, z) > SEAT_DEEP) || ground.lavaAt(x, z) || ground.clear?.(x, z, HULL + HULL_ROOM) === false) return undefined
  if (others.some(one => Math.hypot(near(one.x - x), near(one.z - z)) < APART)) return undefined
  const dx = near(x - aim.x), dz = near(z - aim.z), distance = Math.hypot(dx, dz), way = Math.atan2(dx, dz)
  // As far as the vehicle leaves room for: it stays behind the lens.
  const back = aspect < 1 ? Math.max(SEAT_BACK, Math.min(SEAT_BACK_TALL, distance - HULL - HULL_ROOM)) : SEAT_BACK
  const eye = { x: near(aim.x + Math.sin(way) * back), y: y + SEAT_UP, z: near(aim.z + Math.cos(way) * back) }
  if (distance < SEAT_BACK + HULL + HULL_ROOM || distance > SEAT_BACK + LINK_POSE_FAR - 3 || !(ground.liquidHeightAt(eye.x, eye.z) > ground.heightAt(eye.x, eye.z))) return undefined
  const pitch = Math.atan2(aim.y - eye.y, back * Math.cos(turned)) - Math.atan((VIEW_UP - .5) * 2 * MEET_LENS)
  return { x, y, z, heading: way, look: way - asideAt(distance, aspect), distance, seen: true, pose: { ...eye, yaw: way - turned, pitch, near: NEAR, still: 1 } }
}

/** How many places a visitor whose time is up is tried a lens at; and how many pieces of a look are made for one who had none, a few milliseconds. */
const LATE_TRIES = 8, LATE_PIECES = 40
/** One who is met, with where it goes while it is looked at, and the place found beside it. */
interface Held { name: string; met: Whereabouts; seen: Whereabouts; its?: MeetAbout; spot?: MeetSpot }
/**
 * `meetReply`, a piece at a time: a long look for a place, under the arrival's cover, that holds up no frame. `soFar` is told, before
 * the first piece is over, how to have a start at any moment, should there be no time for the whole look.
 */
export function* meetSteps(animal: string, ask: (t: number, name?: string) => Whereabouts | undefined, now: number, ground: MeetGround, aspect?: number, others: readonly Place[] = [], slot?: number, mine?: { x: number; z: number }, soFar?: (one: MeetSoFar) => void): Generator<SliceStep, MeetReply | undefined> {
  const number = slot !== undefined && Number.isInteger(slot) && slot >= 0 ? numberOf(slot) : undefined
  if (animal === 'cyber') return cyberStart(ground, others, number ?? 0, mine)
  const arrival = now
  if (number !== undefined) now = Math.round(now / SEAT_STEP) * SEAT_STEP
  const here = ask(now)
  if (!here) return undefined
  const about = here.about?.(), camp = about?.camp, home = about?.home ?? here.x, hour = about?.hour, underwater = here.underwater === true
  function parkHeading(spot: MeetSpot, across = false) {
    if (!across || !spot.pose) return spot.heading
    const dx = spot.pose.x-spot.x, dz = spot.pose.z-spot.z
    const side = dx*Math.cos(spot.heading)-dz*Math.sin(spot.heading)
    // Aim the beam a little outside the tangent, away from the dancers.
    return spot.heading + (side>0 ? 1 : -1)*(Math.PI/2+.38)
  }
  const reply = (at: Place, spot: MeetSpot, note: string, follow?: string, its = about, row = besideStart(spot, at, here.keep ?? MEET_BIG, ground, its, underwater)): MeetStart => ({
    animal: { x: at.x, y: at.y, z: at.z }, home: its?.home ?? home, hour, position: new Vector3(spot.x, spot.y, spot.z), heading: parkHeading(spot,its?.parkAcross), look: spot.look,
    ...(spot.pose ? { pose: spot.pose, follow } : {}), note, beside: row,
  })
  const near = (d: number) => ground.size ? wrapCoord(d, ground.size) : d
  const off = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(near(a.x - b.x), near(a.z - b.z))
  const crowdAt = function* (at: Place, lensOf: (car: Place, aspect: number) => MeetPose | undefined): Generator<SliceStep, MeetCrowd | undefined> {
    const cars = others.filter(one => Math.hypot(near(one.x - at.x), near(one.z - at.z)) < CROWD_REACH)
    const lenses: MeetCrowd['lenses'][number][] = []
    for (const car of cars) for (const shape of [MEET_ASPECT, MEET_PHONE]) { const pose = lensOf(car, shape); if (pose) lenses.push({ pose, aspect: shape }); yield }
    return cars.length ? { cars, lenses } : undefined
  }
  /** One of them with where it goes while it is looked at. */
  const lookedAt = (name: string, met: Whereabouts, t = now): Whereabouts => ({ ...met, looks: LOOKS.map(later => ask(t + later, name) ?? met), ...(met.openly ? { visit: mine ? VISIT_NOW : VISIT_PLANNED } : {}) })
  const covers = (seen: Whereabouts, pose?: MeetPose) => pose ? coveredBy(ground, seen, pose) : 0
  /** For the console, so that a picture and a number can be laid side by side. */
  const said = (seen: Whereabouts, pose?: MeetPose) => seen.openly && pose ? `, ${Math.round(covers(seen, pose) * 100)} % behind boughs` : ''
  /** The picture as it is drawn. Every place was chosen by the whole field, of which this is a part. */
  const drawn = (seat: MeetSpot, seen: Whereabouts): MeetSpot => seat.pose && seen.close ? { ...seat, pose: closeUp(seat.pose, seen, aspect ?? MEET_ASPECT, ground.size) } : seat
  const frame = (seat: MeetSpot, met: Whereabouts, its?: MeetAbout) => {
    if (animal !== 'bigfoot') return
    // Seats share a rounded clock. The camera starts at the actual time the visitor asked.
    const path = Array.from({ length: 25 }, (_, i) => ask(arrival + i / 2) ?? met)
    forestLens(withSolids(ground, its?.solids), seat, met, path, [seat, ...others], aspect)
  }
  /** The best picture so far. Once a whole search has given one, only another whole search changes it. */
  let held: Held | undefined, whole = false
  const hold = <T extends Held>(one: T): T => { if (one.spot) { held = one; whole = true }; return one }
  /**
   * A start for a visitor whose time is up before the search is: the best picture so far, and before there is any a plain place beside
   * them, facing them. Each number has places of its own here too. A few milliseconds, whatever the search still had before it.
   */
  const late = (): MeetStart | undefined => {
    const open = (at: { x: number; z: number }) => others.every(one => off(one, at) >= APART)
    if (held?.spot && !number && open(held.spot)) {
      const { spot, seen, met, name, its } = held
      frame(spot, met, its)
      return reply(met, drawn(spot, seen), `${spot.distance.toFixed(0)} m from it, the best found in time${said(seen, spot.pose)}`, name, its)
    }
    const shape = aspect ?? MEET_ASPECT, size = ground.size, met = held?.met ?? ask(now + MEET_LATER) ?? here, its = held?.its ?? about, seen = held?.seen ?? lookedAt(animal, met)
    // One in the sky or out at sea is faced from its shore.
    const shore = here.film?.shore, from = shore ?? met, world = withSolids(ground, its?.solids), family = [met, ...met.herd ?? []], sun = ground.sunAt?.(met.x, met.z)
    const away = shore ? 0 : here.keep ?? MEET_BIG, least = shore ? 0 : Math.max(away, met.tall ? lensBacks(seen, shape)[0] * Math.cos(SWINGS[0]) + HULL_ROOM + .01 : 0)
    const wayTo = (at: { x: number; z: number }) => Math.atan2(near(at.x - met.x), near(at.z - met.z)), facing = Math.atan2(met.hx, met.hz)
    const rings = [...PAST.map(more => least + more), ...WIDE.filter(d => d > least + 5), ...(shore ? [160, 190, DRY_REACH] : [])]
    const places = number !== undefined ? groundPlaces({ x: near(from.x), z: near(from.z) }, shore ? DRY_REACH : SEAT_FAR, size).filter(at => at.number === number)
      : rings.flatMap(d => Array.from({ length: AROUND }, (_, k) => { const way = facing + k * Math.PI * 2 / AROUND; return { x: near(from.x + Math.sin(way) * d), z: near(from.z + Math.cos(way) * d) } }))
    const ordered = places.map(({ x, z }) => ({ x, z, cost: off({ x, z }, from) * .15 + (shore ? 0 : viewCost(wayTo({ x, z }), seen, sun)) })).sort((a, b) => a.cost - b.cost)
    const eyes = held?.spot?.pose ? [held.spot.pose, ...(seen.looks ?? []).filter((_, i) => i % JUDGED === 0).map(at => carried(held!.spot!.pose!, met, at, size))] : []
    const cars = others.filter(one => off(one, met) < CROWD_REACH), crowd = cars.length ? { cars, lenses: [] } : undefined
    let plain: MeetSpot | undefined, roomy = false, best: { spot: MeetSpot; price: number } | undefined, tries = 0
    for (const { x, z } of ordered) {
      if (tries >= LATE_TRIES) break
      if (!open({ x, z }) || off({ x, z }, met) < away || !shore && family.some(one => off(one, { x, z }) < MEET_HERD) || its?.way.some(one => off(one, { x, z }) < (its.wayRoom ?? WAY_ROOM))) continue
      if (its?.camp && off(its.camp.hearth, { x, z }) < CAMP_GROUND + HULL || number && held?.spot && off(held.spot, { x, z }) < FIRST_ROOM) continue
      const y = footing(world, x, z, EASY, MEET_BERTH, underwater)
      if (!Number.isFinite(y)) continue
      const heading = wayTo({ x, z }), distance = off({ x, z }, met), spot: MeetSpot = { x, y, z, heading, look: heading - asideAt(distance, shape), distance, seen: true }
      if (!roomy) {
        const room = cameraRoom(world, x, y, z, spot.look, underwater)
        if (room || !plain) { plain = spot; roomy = room }
      }
      if (shore || about?.pool || !met.tall) { if (roomy) break; continue }
      if (eyes.length && off(eyes[0], spot) <= SEAT_REACH && eyes.every(eye => off(eye, spot) >= CROWD_LENS && !showsHull(eye, spot, shape, size))) { best = { spot: { ...spot, pose: held!.spot!.pose }, price: 0 }; break }
      tries++
      const lens = watch(world, spot, { ...seen, company: undefined }, shape, crowd, best?.price)
      if (lens && off(lens.pose, spot) <= SEAT_REACH) best = { spot: { ...spot, pose: lens.pose }, price: lens.price }
      if (best && best.price < HIDDEN_BY_BOUGHS * COVERED) break
    }
    const spot = best?.spot ?? plain
    if (!spot) return undefined
    if (spot.pose) frame(spot, met, its)
    return reply(met, drawn(spot, seen), `${spot.distance.toFixed(0)} m from it, a plain place found in time${spot.pose ? '' : ', from behind the vehicle'}${said(seen, spot.pose)}`, held?.name ?? animal, its)
  }
  soFar?.({ home, hour, wanders: !!here.instead, get found() { return held !== undefined }, start: late })
  const fire = camp?.seated ? meetCampApproach(camp, ground) : undefined
  if (camp && fire) {
    // Drop >= 3x back facing the hearth in chase camera (#1275); slot 0 takes the hero approach
    // and higher server-assigned slots fan symmetrically along the multi-ring viewing arc so
    // all 12 simultaneous arrivals get distinct >= 7 m separated spots before states arrive (#1274).
    const crowd = yield* crowdAt(camp.hearth, () => undefined)
    const slots = campArrivalSlots(camp, ground, about, aspect, fire)
    const slotIndex = slot !== undefined && Number.isInteger(slot) && slot > 0 && slots.length > 0 ? slot % slots.length : 0
    const ordered: Place[] = []
    if (slots[slotIndex]) ordered.push(slots[slotIndex])
    for (let i = 0; i < slots.length; i++) {
      if (i !== slotIndex) ordered.push(slots[i])
    }
    const faceHearth = (p: Place): MeetSpot => {
      const dx = near(p.x - camp.hearth.x), dz = near(p.z - camp.hearth.z)
      const heading = Math.atan2(dx, dz)
      return { x: p.x, y: p.y, z: p.z, heading, look: heading, distance: Math.hypot(dx, dz), seen: true }
    }
    let spot: MeetSpot | undefined
    if (!crowd) {
      if (slotIndex === 0) spot = fire
      else {
        for (const place of ordered) spot ??= meetCampApproach(camp, ground, undefined, place, 0)
        if (!spot && ordered[0]) spot = faceHearth(ordered[0])
      }
    } else {
      for (const most of [0, OWN_NEAR, IN_MINE, CAMP_ANY_LENS]) {
        const activeCrowd = most >= CAMP_ANY_LENS ? { cars: crowd.cars, lenses: [] } : crowd
        for (const place of ordered) spot ??= meetCampApproach(camp, ground, activeCrowd, place, most)
        if (spot) break
      }
      if (!spot) {
        const free = ordered.find(place => crowd.cars.every(car => off(car, place) >= APART))
        if (free) spot = faceHearth(free)
      }
    }
    const chosen = spot ?? fire
    const backup = slots
      .filter(p => off(p, chosen) >= APART - .5)
      .sort((a, b) => off(a, chosen) - off(b, chosen))
      .map(({ x, z }) => ({ x, z }))
    return reply(camp.hearth, chosen, 'the family at its fire', undefined, about, backup)
  }
  const lilies = animal === 'glow-shrimp' || animal === 'archerfish'
  if ((animal === 'manatee' || lilies) && about?.pool) {
    // The first plan has to allow time to enter. Once the Buggy is
    // placed the cover asks again. Frame the middle of the first four
    // seconds of swimming so a fixed lens also sees the pair arrive.
    const first = ask(mine ? arrival + 2 : now + MEET_LATER) ?? here
    const portrait = (aspect ?? MEET_ASPECT) < 1
    // Come level with the nearest row of shrimp and the striped flanks.
    // The heads of the archerfish are only centimetres below a bright
    // reflection. Stay under it, including on a narrow screen.
    const closeRow = animal === 'glow-shrimp' && portrait
    const back = animal === 'glow-shrimp' ? (portrait ? 1.48 : 1.04) : lilies ? 1.28 : portrait ? 6.1 : 2.95
    const aim = first.y + (first.tall ?? 1) * .5
    // Look in from the calf's side first. Test the whole line to the
    // swimmer and keep the lens over the bed, clear of rocks and hulls.
    // It turns with her, so test her whole round too: from outside it the
    // lens may meet the bank after a few seconds, and never from inside.
    const round: Whereabouts[] = []
    for (let s = 0; !lilies && s < ROUND_FOR; s += ROUND_STEP) { const at = ask((mine ? arrival : now + MEET_LATER) + 2 + s); if (at) round.push(at); yield }
    const passes = (angle: number) => round.every(at => {
      const { eye, bed } = alongEye(at, angle, back, -.08, ground)
      return ground.liquidHeightAt(eye.x, eye.z) > bed + .8 && ground.clear?.(eye.x, eye.z, LINK_POSE_GIRTH) !== false
    })
    const angles = [portrait ? .9 : 1.3, portrait ? 1.3 : .94, 1.8, -.95, -1.5, .4, -2.3, 2.5, 0, Math.PI]
    const bank = (seats: Place[]): MeetStart | undefined => {
      const free = (p: Place) => others.every(other => off(p, other) >= APART)
      const index = number ?? 0, reserved = seats[index]
      const keep = mine && seats.find(p => off(p, mine) < .5 && free(p))
      const park = keep || (reserved && free(reserved) ? reserved : seats.slice(SEATS).find(free) ?? seats.find(free))
      if (!park) return
      const heading = Math.atan2(near(park.x - first.x), near(park.z - first.z))
      const spot: MeetSpot = { ...park, heading, look: heading, distance: off(park, first), seen: false }
      // In portrait, look along the offset of the nearest stem so a
      // feeding shrimp has room for its fan as well as its antennae.
      const side = closeRow ? 1.26 : 1.42
      for (const angle of lilies ? [side, -side, ...angles] : [...angles.filter(passes), ...angles]) {
        if (spot.pose) break
        const yaw = Math.atan2(first.hx, first.hz) + angle
        const x = near(first.x + back * Math.sin(yaw)), z = near(first.z + back * Math.cos(yaw))
        const surface = ground.liquidHeightAt(x, z)
        const beside = animal === 'archerfish' ? aim - .36 : aim + .04
        const y = Math.max(ground.heightAt(x, z) + LINK_POSE_CLEAR + .22, lilies ? Math.min(beside, surface - .34) : aim - .08)
        const eye = { x, y, z }
        if (!Number.isFinite(surface + y) || y > surface - .2 || ground.lavaAt(x, z) ||
            off(park, eye) > LINK_POSE_FAR || off(park, eye) < CROWD_LENS ||
            others.some(p => off(p, eye) < CROWD_LENS) || ground.clear?.(x, z, LINK_POSE_GIRTH) === false ||
            !sight(ground, eye, first, aim - first.y, LINK_POSE_GIRTH)) continue
        // The near row rises from the stems between bouts of grazing.
        // Leave space above it when a trough pushes the lens down.
        const pitch = Math.atan2(aim + (closeRow ? .09 : 0) - y, back)
        spot.pose = { ...eye, yaw, pitch, near: NEAR, still: 1, turn: { hx: first.hx, hz: first.hz } }
        if (lilies) {
          spot.pose.under = true
          spot.pose.fov = animal === 'glow-shrimp' ? 42 : 44
          spot.pose.uprightFov = animal === 'glow-shrimp' ? 72 : 76
        }
        spot.seen = true
        break
      }
      const beside = seats.filter(p => off(p, park) >= APART && free(p)).slice(0, 6).map(({ x, z }) => ({ x, z }))
      if (lilies) return reply(first, spot, spot.pose ? 'under the lilies' : 'on the bank by the lilies', animal, about, beside)
      return reply(first, spot, spot.pose ? 'underwater beside the manatees' : 'on the bank by the manatees', animal, about, beside)
    }
    const pool = about.pool
    // The first dry bay is also the first bay in the full seat list.
    // Even if interrupted before that ring, the first visitor can open
    // under the lilies without searching for everybody else's parking.
    if (lilies && !number) soFar?.({
      home, hour, wanders: false, found: false,
      start: () => bank(drain(shorePlaces(pool, ground, true, true))) ?? late(),
    })
    return bank(yield* shorePlaces(pool, ground, lilies))
  }
  if (here.film) {
    const { film } = here, name = film.of ?? animal, from = mine ? arrival : now + MEET_LATER, first = ask(from, name) ?? here
    const places = yield* dryPlaces(film.shore, ground), index = number ?? 0
    const free = (p: { x: number; z: number }) => others.every(other => off(p, other) >= APART)
    const stand = (p: { x: number; z: number }, room = MEET_BERTH): Place | undefined => { const y = free(p) ? footing(ground, p.x, p.z, EASY, room) : NaN; return Number.isFinite(y) ? { x: near(p.x), y, z: near(p.z) } : undefined }
    // Whoever stands somewhere already stays while it is clear of plants and people. Else the first clear one of their own places.
    let park = mine && places.length && off(mine, places[0]) <= DRY_REACH + APART ? stand(mine, HULL) : undefined
    for (let i = index; i < places.length && !park; i += number === undefined ? 1 : SEATS) park = stand(places[i])
    if (!park) return { animal: { x: here.x, y: here.y, z: here.z }, home, hour }
    const path = [first]
    for (let i = 1; i < ALONG_LOOKS; i++) { const at = ask(from + i * ALONG_STEP, name); if (at) path.push(at); if (i % 6 === 0) yield }
    const shape = aspect ?? MEET_ASPECT, { hx, hz } = film.toward ?? first, up = typeof film.up === 'function' ? film.up(shape) : film.up ?? 0
    const pose = lensAlong(film.level ? path.map(at => ({ ...at, hx, hz })) : path, film.back(shape), film.sides, up, ground, shape, film.wood)
    if (film.level && pose?.turn) pose.turn.level = true
    yield
    const heading = Math.atan2(near(park.x - first.x), near(park.z - first.z)), spot: MeetSpot = { ...park, heading, look: heading, distance: off(park, first), seen: !!pose, ...(pose ? { pose } : {}) }
    const beside: { x: number; z: number }[] = []
    for (const p of places) if (beside.length < 6 && off(p, park) >= APART && stand(p)) beside.push({ x: p.x, z: p.z })
    return reply(first, spot, pose ? 'the lens goes with it, and the vehicle waits on dry ground' : 'on the dry ground nearest to it', name, about, beside)
  }
  if (about?.seat) {
    const seat = about.seat(mine ? arrival : now + MEET_LATER), shape = aspect ?? MEET_ASPECT, own = seat.places[number ?? 0]
    // Whoever rests on the water there already keeps their place, and the lens looks from it.
    const best = (mine && seatAfloat(mine, seat.aim, ground, shape, others)) ?? (own && seatAfloat(own, seat.aim, ground, shape, others))
      ?? seat.places.slice(SEATS).concat(number === undefined ? seat.places : []).map(place => seatAfloat(place, seat.aim, ground, shape, others)).find(Boolean)
    if (!best) return { animal: { x: here.x, y: here.y, z: here.z }, home, hour }
    // On a wide screen the usual sideways framing puts her near eye under
    // the steering control. Keep the hull and lens on the forecast line,
    // but look over the centre of the rise as she turns to either cheek.
    if (seat.rise && best.pose && shape >= 1) {
      best.pose.yaw = Math.atan2(near(best.pose.x - seat.rise.x), near(best.pose.z - seat.rise.z))
    }
    const beside = seat.places.filter(p => off(p, best) >= APART && others.every(other => off(p, other) >= APART)).slice(0, 6).map(({ x, z }) => ({ x: near(x), z: near(z) }))
    return reply(seat.aim, best, `afloat, ${best.distance.toFixed(0)} m from number ${seat.who + 1}, ${seat.up > 0 ? `up in ${seat.up.toFixed(0)} s` : 'who is up'}, ${seat.shows.toFixed(1)} m of it out of the water`, undefined, about, beside)
  }
  // A second look under the lifting cover is already at the animal. Looking ten seconds
  // further ahead again can put a fast skimmer sixty metres beyond a perfectly good lens.
  const untilView = mine && here.roaming ? 0 : MEET_LATER
  const settle = settler(ground, underwater), first = ask(now + untilView) ?? here, names = [animal, ...first.instead ?? []]
  // Two who tend one place are seen together from where the way to it begins, so neither is met in the other's stead.
  if (about?.view) {
    const looks = LOOKS.map(later => ask(now + later) ?? first), best = meetView(about.view, looks.flatMap(at => [at, ...at.herd ?? []]), ground, aspect)
    if (best) {
      const aim = about.view.aim, cars = others.filter(one => off(one, aim) < CROWD_REACH)
      const herd = looks.flatMap(at => [at, ...at.herd ?? []]).map(({ x, z }) => ({ x, z }))
      // The second check under cover can keep a distant fallback bay.
      // Prefer the reserved bay if it lets the animal reach a lone visitor.
      const inReach = here.within !== undefined && best.distance <= here.within &&
        herd.every(one => off(one, best) >= MEET_HERD)
      // Pick the lens only after allocating the usual dry bay. The
      // visitor's angle must never change where friends can park.
      const fromBay = (spot: MeetSpot, how = '', beside?: Seated['beside']) => {
        const start = reply(aim, spot, 'where it is seen best from' + how, undefined, about, beside)
        if (animal !== 'golden-trout' || !about.view?.lanes) return start
        const shape = aspect ?? MEET_ASPECT, back = 2.95
        for (const lane of about.view.lanes(arrival)) {
          const x = near(lane.x - back * here.hx), z = near(lane.z - back * here.hz)
          const surface = ground.liquidHeightAt(x, z)
          const eye = { x, z, y: surface - .52 }
          const centre = { ...lane, y: lane.y - .23 }
          if (!Number.isFinite(surface) || ground.lavaAt(x, z) || eye.y < ground.heightAt(x, z) + LINK_POSE_CLEAR ||
              off(spot, eye) < CROWD_LENS || off(spot, eye) > LINK_POSE_FAR || others.some(p => off(p, eye) < CROWD_LENS) ||
              ground.clear?.(x, z, LINK_POSE_GIRTH) === false || !sight(ground, eye, centre, 0, LINK_POSE_GIRTH)) continue
          // Allow both tips of the fins at either end of the 2 m run.
          const angle = (ratio: number) => 360 / Math.PI * Math.atan(1.48 / (back * ratio))
          start.pose = { ...eye, yaw: Math.atan2(-here.hx, -here.hz), pitch: Math.atan2(centre.y - eye.y, back),
            fov: angle(shape >= 1 ? shape : MEET_ASPECT), uprightFov: Math.min(100, angle(shape < 1 ? shape : MEET_PHONE)),
            near: NEAR, still: 1, fixed: true }
          start.animal = centre
          start.note = 'beside the trout' + how
          break
        }
        return start
      }
      if (number === undefined || !number && !cars.length && (!mine || inReach)) return fromBay(best)
      const own = ownSeat({ met: { ...aim, hx: first.hx, hz: first.hz, herd }, its: about, firsts: [MEET_ASPECT, MEET_PHONE].flatMap(shape => { const one = meetView(about.view!, herd, ground, shape); return one ? [{ ...one, shape }] : [] }), alone: best.pose, number, settle, stand: [here, ...here.herd ?? []], mine, spot: best, away: MEET_BIG, cars: others, crowd: cars.length ? { cars, lenses: [] } : undefined, aspect: aspect ?? MEET_ASPECT, ground })
      const seat = own.near ?? own.far()
      return seat ? fromBay(seat.spot, seat.how, seat.beside) : fromBay(best)
    }
  }
  /** A calf beside a grown one is met by the grown one's lens, not by the one close to the ground. */
  const grown = (met: Whereabouts): Whereabouts => first.tall && first.tall >= MEET_SMALL ? { ...met, tall: Math.max(MEET_SMALL, met.tall ?? 0) } : met
  /** The lens somebody parked there has on one of them. */
  const lensBy = (car: Place, seen: Whereabouts, shape: number) => {
    const dx = near(car.x - seen.x), dz = near(car.z - seen.z)
    return meetWatch(ground, { ...car, look: Math.atan2(dx, dz) - asideAt(Math.hypot(dx, dz), shape) }, seen, shape)
  }
  const find = function* (name: string, met: Whereabouts, its: MeetAbout | undefined) {
    const seen = lookedAt(name, met), crowd = yield* crowdAt(met, (car, shape) => lensBy(car, seen, shape))
    const better = (spot: MeetSpot) => { if (!whole) held = { name, met, seen, its, spot } }
    const apart = crowd && (yield* findSteps(seen, ground, aspect, its, crowd, better))
    let spot = apart ?? (yield* findSteps(seen, ground, aspect, its, undefined, better)), row: { x: number; z: number }[] | undefined
    const pose = spot?.pose
    // With no place clear of the others, friends who may be sent to another animal share a picture instead: parked in a row, where the
    // room calls a place free (terrain/spawn.ts), and only a picture that shows no vehicle, theirs or their own, while the lens goes
    // with the animal too. Nor is the newcomer parked in the picture of somebody there, whose screen may be the wider one.
    if (spot && pose && crowd && !apart && names.length > 1) {
      const eyes = seen.looks!.filter((_, i) => i % JUDGED === 0).map(at => carried(pose, met, at, ground.size))
      const hidden = (car: Place) => eyes.every(eye => off(car, eye) > HULL + HULL_ROOM / 2 && !showsHull(eye, car, aspect ?? MEET_ASPECT, ground.size))
      const free = (car: Place) => crowd.cars.every(one => off(one, car) >= APART - .5) && hidden(car) && !crowd.lenses.some(one => showsHull(one.pose, car, one.aspect, ground.size))
      row = crowd.cars.every(hidden) ? besideStart(spot, met, here.keep ?? MEET_BIG, ground, its, underwater).filter(p => free({ ...p, y: ground.heightAt(p.x, p.z) })) : []
      if (row.length) spot = { ...spot, x: row[0].x, y: ground.heightAt(row[0].x, row[0].z), z: row[0].z, distance: off(row[0], met) }
    }
    // A lens at all, then the company in it: nothing else is asked of one that is to be met in another's place.
    const worth = !spot ? -1 : !spot.pose ? 0 : row ? row.length ? SHARED : .4 : 1 + companyIn(ground, spot.pose, { ...seen, x: near(met.x), z: near(met.z) }, aspect)
    // How far off its face the lens stands, for one with a neighbour before it.
    const turned = pose ? worstOff(Math.atan2(near(pose.x - near(met.x)), near(pose.z - near(met.z))), seen) : Infinity
    return { name, met, seen, spot, its, crowd, clear: !crowd || !!apart, worth, turned, covered: covers(seen, pose), row: row?.length ? row.slice(1) : undefined }
  }
  type Tried = ReturnType<typeof find> extends Generator<unknown, infer One> ? One : never
  /** The first of `some` that is worth `enough`, or else the best of them and of `best`. */
  const bestOf = function* (some: readonly string[], enough: number, best?: Tried): Generator<SliceStep, Tried | undefined> {
    for (const name of some) {
      if (best && best.worth >= enough) break
      const met = name === animal ? first : ask(now + untilView, name), tried = met && (yield* find(name, met, name === animal ? about : ask(now, name)?.about?.()))
      if (tried && !(best && tried.worth <= best.worth)) best = hold(tried)
    }
    return best
  }
  let best: Tried
  if (first.instead) {
    const joined = others.length ? names.filter(name => {
      const at = ask(now, name)
      return at && others.some(one => off(one, at) < CROWD_REACH)
    }) : []
    // Any picture beside a friend goes before the best there is, their own as well; among the others the first with its company is taken, else the best.
    const friend = yield* bestOf(joined, 1)
    best = (friend && friend.worth >= SHARED ? friend : yield* bestOf(names.filter(name => !joined.includes(name)), 1 + ONE_BACK, friend))!
  } else {
    const family = (first.herd ?? []).map((one, i) => ({ name: neighbourName(animal, i + 1), away: off(one, first) }))
    if (first.openly) best = yield* inTheOpen(family.filter(one => one.away <= FAMILY).map(one => one.name))
    else {
      best = hold(yield* find(animal, first, about))
      if (best.spot?.pose && best.turned > BACK) for (const { name, away } of family) {
        const met = away <= NEIGHBOUR && ask(now + untilView, name), tried = met && (yield* find(name, grown(met), about))
        // Nor is a neighbour met at somebody's vehicle when the one asked for has a place clear of them.
        if (tried && tried.spot && (tried.clear || !best.clear) && tried.turned <= BACK && tried.turned < best.turned) best = hold(tried)
      }
    }
  }
  /** On a phone the one that was asked for goes first, and is met wherever it stands clear. */
  function itFirst(name: string): boolean { return name === animal && !!first.uprightAlone && (aspect ?? MEET_ASPECT) < 1 }
  /** One that lives among trees, or another of its family while boughs cover it: the one asked for, unless hardly any view of it is open. */
  function* inTheOpen(family: readonly string[]): Generator<SliceStep, Tried> {
    const all: { name: string; met: Whereabouts; open: number }[] = []
    for (const name of [animal, ...family]) {
      const met = name === animal ? first : ask(now + untilView, name)
      if (met) all.push({ name, met: name === animal ? met : grown(met), open: 0 })
    }
    if (all.length > 1) for (const one of all) { one.open = openViews(ground, lookedAt(one.name, one.met), aspect ?? MEET_ASPECT); yield }
    if (all[0].open < OPEN_VIEWS) all.sort((a, b) => Number(itFirst(b.name)) - Number(itFirst(a.name)) || b.open - a.open)
    /** What is wrong with a picture, the worst first: none at all, one behind boughs, an animal's back. */
    const wrong = (one: Tried) => (one.spot?.pose ? 0 : 4) + (one.covered > COVERED ? 2 : 0) + (one.turned > BACK && !itFirst(one.name) ? 1 : 0)
    let top: Tried | undefined
    for (const { name, met } of all) {
      if (top && !wrong(top)) break
      const tried = yield* find(name, met, about)
      if (!top || tried.spot && (tried.clear || !top.clear) && (wrong(tried) < wrong(top) || wrong(tried) === wrong(top) && tried.covered < top.covered)) top = hold(tried)
    }
    return top!
  }
  const { met, its, crowd, clear } = best
  const { spot, row } = best
  if (spot && number !== undefined) {
    const shape = aspect ?? MEET_ASPECT, away = here.keep ?? MEET_BIG
    type Opened = { name: string; spot: MeetSpot; met: Whereabouts; worth: number } | undefined
    const memo = new Map<string, Opened>(), opens = function* (some: readonly string[], screen: number, t: number): Generator<SliceStep, Opened> {
      const key = `${some[0]} ${screen} ${t}`, known: Opened = memo.has(key) ? memo.get(key) : yield* openedBy(some, screen, t)
      memo.set(key, known)
      return known
    }
    /** What the first visitor of all is given by some of them on a screen of that shape: the first that has its company, else the best. */
    function* openedBy(some: readonly string[], screen: number, t: number): Generator<SliceStep, Opened> {
      let top: Opened
      for (const name of some) {
        const at = ask(t + untilView, name)
        if (!at || top && top.worth >= 1 + ONE_BACK) continue
        const met = lookedAt(name, first.openly && name !== animal ? grown(at) : at, t), one = yield* findSteps(met, ground, screen, ask(t, name)?.about?.()), worth = !one ? -1 : !one.pose ? 0 : 1 + companyIn(ground, one.pose, { ...met, x: near(at.x), z: near(at.z) }, screen)
        if (one && !(top && worth <= top.worth)) top = { name, spot: one, met, worth }
      }
      return top
    }
    /** The bands, where there are several to be met, always in one order: whoever has no place at one goes on to the next. */
    const bands: { names: string[]; at: Whereabouts }[] = []
    for (const name of first.instead ? names : [best.name]) {
      const at = ask(now + untilView, name), one = at && bands.find(band => at.lives && band.at.lives ? off(band.at.lives, at.lives) < 1 : off(band.at, at) < BAND_WIDE)
      if (one) one.names.push(name)
      else if (at) bands.push({ names: [name], at })
    }
    const bandOf = (name?: string) => bands.findIndex(band => name !== undefined && band.names.includes(name)), all = bands.flatMap(band => band.names)
    // Where those begin who open the link by themselves, on a wide screen and on a phone, and where they did a moment ago or will in one, if it walks.
    const opened: Opened[] = []
    for (const screen of [MEET_ASPECT, MEET_PHONE]) opened.push(yield* opens(all, screen, now))
    const begun = bands.length > 1 ? opened.map(one => bands[bandOf(one?.name)]) : bands
    const begins: MeetSpot[] = []
    for (const t of [now - SEAT_STEP, now, now + SEAT_STEP]) for (const [i, screen] of [MEET_ASPECT, MEET_PHONE].entries()) {
      const one = opened[i], then = one && ask(t + untilView, one.name), at = t === now ? one : then && off(then, one.met) > .3 ? yield* opens(all, screen, t) : undefined
      if (at && (bands.length > 1 || t !== now)) begins.push(at.spot)
    }
    yield
    const seats = first.instead ? herdSeats(ground, bands.map(band => band.at.lives ?? band.at), away, settle) : undefined, given = seats?.flat()
    // Beside a friend, or where everybody begins; and whoever stands somewhere already looks there first.
    const stood = mine ? bands.findIndex(band => band.at.roaming || off(band.at, mine) <= SEAT_REACH + WALKS_ON) : -1, begin = Math.max(0, stood >= 0 ? stood : crowd || !number ? bandOf(best.name) : bandOf(opened[0]?.name))
    let far: (() => MeetStart | undefined) | undefined
    for (const [i, band] of bands.map((band, i) => [i, band] as const).sort(([a], [b]) => Number(b === begin) - Number(a === begin))) {
      const which = bands.length < 2 || band.names.includes(best.name) ? best : yield* bestOf(band.names, 1 + ONE_BACK)
      if (!which?.spot || i !== begin && !which.spot.pose) continue
      const { met, its, spot } = which, seen = lookedAt(which.name, met)
      const told = (one: Seated) => {
        frame(one.spot, met, its)
        return reply(met, drawn(one.spot, seen), `${one.spot.distance.toFixed(0)} m from it${one.spot.pose ? '' : ', from behind the vehicle'}${which.name === animal ? '' : first.instead ? ', met in its place' : ', met in place of its neighbour'}${one.how}${said(seen, one.spot.pose)}`, which.name, its, one.beside)
      }
      /**
       * Another of the family, where boughs stand before the one met here as seen from the visitor's own place: every one was chosen by the
       * best view of it from anywhere, and the vehicle does not go there. A bear's face opened behind a branch (28 December 2026). Cubs at
       * play turn all the time, so one in the open that shows its back for a while goes before one behind boughs: of such, the one whose
       * face is seen best as the picture opens.
       */
      const clearer = ({ spot: car, beside }: Seated): MeetStart | undefined => {
        const before = first.openly && car.pose ? covers(seen, car.pose) : 0
        if (before <= COVERED) return undefined
        // Behind boughs 1 and more, in the open and turned away for a while less than 1, nothing wrong 0.
        let least = 1 + before, top: MeetStart | undefined
        for (const name of [animal, ...(first.herd ?? []).flatMap((one, i) => off(one, first) <= FAMILY ? [neighbourName(animal, i + 1)] : [])]) {
          const at = name === which.name ? undefined : ask(now + untilView, name)
          if (!at) continue
          const met = name === animal ? at : grown(at), one = lookedAt(name, met), heading = Math.atan2(near(car.x - met.x), near(car.z - met.z)), distance = off(car, met)
          const spot: MeetSpot = { x: car.x, y: car.y, z: car.z, heading, look: heading - asideAt(distance, shape), distance, seen: true }, pose = watch(ground, spot, one, shape, which.crowd)?.pose
          if (!pose || off(pose, car) > SEAT_REACH) continue
          const way = Math.atan2(near(pose.x - met.x), near(pose.z - met.z)), hidden = covers(one, pose), turns = worstOff(way, one) > BACK && !itFirst(name)
          const wrong = hidden > COVERED ? turns ? 2 : 1 + hidden : turns ? angleTo(way, one.looks![0]) / Math.PI : 0
          if (wrong >= least) continue
          least = wrong
          top = reply(met, drawn({ ...spot, pose }, one), `${distance.toFixed(0)} m from it, clearer from their place than its neighbour${said(one, pose)}`, name, its, beside)
          if (!least) break
        }
        return top
      }
      // Somebody who stands by another band looks at that one, not at the one met here; and whoever stands by one at any of its grown ones.
      const elsewhere: SeatLens[] = []
      if (others.length) for (const one of bands) if (off(one.at, met) < CROWD_REACH) for (const screen of [MEET_ASPECT, MEET_PHONE]) {
        const cars = others.filter(car => off(car, one.at) < SEAT_REACH), theirs = one !== band && cars.length ? yield* opens(one.names, screen, now) : undefined
        if (theirs?.spot.pose) elsewhere.push({ pose: theirs.spot.pose, aspect: screen, back: off(theirs.spot.pose, theirs.met) })
        for (const name of cars.length ? one.names : []) {
          const at = name === which.name ? undefined : ask(now + untilView, name), looked = at && lookedAt(name, at)
          if (looked) for (const car of cars) { const pose = lensBy(car, looked, screen); if (pose) elsewhere.push({ pose, aspect: screen, back: off(pose, looked) }); yield }
        }
      }
      const firsts: (MeetSpot & { shape: number })[] = [], openHere = function* (screen: number) { return bands.length > 1 || first.openly ? (yield* opens(band.names, screen, now))?.spot : yield* findSteps(seen, ground, screen, its) }
      for (const shape of [MEET_ASPECT, MEET_PHONE]) { const one = yield* openHere(shape); if (one) firsts.push({ ...one, shape }) }
      const alone = i === stood && mine ? (yield* openHere(shape))?.pose : undefined
      const counted: Place[] = []
      if (met.within !== undefined) for (const shape of [MEET_ASPECT, MEET_PHONE]) { const one = yield* findSteps(seen, { ...ground, clear: undefined, sunAt: undefined }, shape, its); if (one) counted.push(one) }
      // Outside every band's close seats, the old park is still a fallback for the visit.
      const there = ask(now, which.name) ?? met, seat = ownSeat({ number, settle, counted, herds: seats && { seats: seats[i], all: given! }, stand: [there, ...there.herd ?? []], begins, mine: stood < 0 || i === stood ? mine : undefined, spot, met: seen, its, away, cars: others, crowd: which.crowd, aspect: shape, ground, elsewhere, spare: !begun.includes(band), firsts, alone })
      // The first in a room, with nobody heard from, has the best place itself.
      if (!number && !others.length && !mine) return told({ spot, how: '', beside: seat.places.filter(one => off(one, spot) >= APART).slice(0, 6).map(({ x, z }) => ({ x, z })) })
      if (seat.near) return clearer(seat.near) ?? told(seat.near)
      yield
      far ??= () => { const one = seat.far(); return one && told(one) }
    }
    const start = far?.()
    if (start) return start
  }
  // With no number, or no place of one's own anywhere. One that answers only a near visitor would keep silent for a friend sent further
  // off: they get the start everybody has.
  const silent = crowd && met.within !== undefined && (!clear || !!spot && spot.distance > met.within)
  if (!spot || silent) return { animal: { x: here.x, y: here.y, z: here.z }, home, hour }
  frame(spot, met, its)
  const how = `${spot.pose ? '' : spot.seen ? ', from behind the vehicle' : ', where the ground may hide it'}${best.name === animal ? '' : first.instead ? ', met in its place' : ', met in place of its neighbour'}${row ? ', in a row with those there' : ''}${said(lookedAt(best.name, met), spot.pose)}`
  return reply(met, drawn(spot, lookedAt(best.name, met)), `${spot.distance.toFixed(0)} m from it${how}`, best.name, its, row)
}
