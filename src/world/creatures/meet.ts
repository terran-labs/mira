/**
 * Meet an animal: `?meet=goat` starts a visit beside one (#1065).
 *
 * An animal on a two kilometre world is hard to find, and whoever is judging one wants to be
 * standing next to it. The link changes one thing: where the first start of the visit is. In
 * place of the pad the vehicle starts on open ground 20 to 40 m from the animal, facing it. After
 * that it does nothing: the game never moves a player for where they are, and a rebuild, another
 * world or a reload without the link behaves as it always has. The animals treat this player as
 * they treat anyone.
 *
 * No place is written down here. Each family in `cast.ts` answers "where is one of you at this
 * room time" from the plan it already follows (`CastMember.whereabouts`), so the answer is the
 * same for everyone in the room and moves with the animal.
 */
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import type { CreaturePlan } from './plan'
import { creaturePose, newCreaturePose, type CreatureGround } from './pose'

/** Where one animal is, and the way it faces: a unit vector over the ground. */
export interface Whereabouts {
  x: number; y: number; z: number
  hx: number; hz: number
  /** It lives in the water: the visit starts on the water, in a vehicle that floats. */
  afloat?: boolean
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
} as const satisfies Record<string, { family?: string; at?: 'vent'; planet: string; seed: number; afloat?: boolean }>
export type MeetAnimal = keyof typeof MEET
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
  const pose = newCreaturePose(member.spec.species.legs.length)
  creaturePose(plan, group, index, t, ground, pose)
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz }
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

/** Where a swimmer is, from the pose its family draws it with: for the families of the water. */
export function swimWhereabouts(pose: { x: number; y: number; z: number; hx: number; hz: number }): Whereabouts | undefined {
  if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y) || !Number.isFinite(pose.z)) return undefined
  return { x: pose.x, y: pose.y, z: pose.z, hx: pose.hx, hz: pose.hz, afloat: true }
}

/** A start beside an animal: a place, the height of the surface there, and a heading (radians about +Y, 0 faces -Z). */
export interface MeetSpot { x: number; y: number; z: number; heading: number }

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
}

/** Distances tried, metres, the middle of the allowed 20 to 40 first. */
const RINGS = [30, 26, 34, 22, 38] as const
const AROUND = 16
/** The least upward part of the normal a start may have, and how far the ground may step within a vehicle's length. */
export const MEET_LEVEL = .8, MEET_STEP = 1.6
/** Water under the hull for a start afloat, metres, and room clear of trunks and rocks round any start. */
export const MEET_DRAUGHT = 1, MEET_ROOM = 4

/**
 * The height of the surface a visit may start on at a point, or NaN where it may not: lava, rock,
 * a tree, a slope, a lip, and water unless the start is `onWater`, which wants water deep enough.
 */
export function meetSurface(ground: MeetGround, x: number, z: number, onWater: boolean): number {
  const y = ground.heightAt(x, z)
  if (!Number.isFinite(y) || ground.lavaAt(x, z) || ground.clear?.(x, z, MEET_ROOM) === false) return NaN
  const liquid = ground.liquidHeightAt(x, z)
  if (onWater) return liquid > y + MEET_DRAUGHT ? liquid : NaN
  if (liquid > y + .15 || ground.upAt(x, z) < MEET_LEVEL) return NaN
  // Level for a vehicle's length each way, so the start is not on a lip or against a wall.
  for (let i = 0; i < 4; i++) {
    const dx = i === 0 ? 3 : i === 1 ? -3 : 0, dz = i === 2 ? 3 : i === 3 ? -3 : 0
    if (!(Math.abs(ground.heightAt(x + dx, z + dz) - y) < MEET_STEP)) return NaN
  }
  return y
}

/**
 * The best place 20 to 40 m from the animal to start a visit, facing it.
 *
 * An animal of the water is met on the water by a vehicle that `floats`. One that does not
 * float, or finds no open water that near, is offered dry ground or ice, if any is in reach. Of the places a start may be, the one most nearly
 * level with the animal wins, so a goat on a ledge is met from the ledge's own bench and not
 * from the foot of its cliff; then one in front of it, where its face is.
 */
export function meetStartAt(animal: Whereabouts, ground: MeetGround, floats = false): MeetSpot | undefined {
  const onWater = animal.afloat === true && floats
  // No open water in reach, as round a narwhal under the sea ice: then the ice at the edge of its
  // lead, where a person would stand to see one.
  return startRound(animal, ground, onWater) ?? (onWater ? startRound(animal, ground, false) : undefined)
}

function startRound(animal: Whereabouts, ground: MeetGround, onWater: boolean): MeetSpot | undefined {
  const facing = Math.atan2(animal.hz, animal.hx)
  let best: MeetSpot | undefined, least = Infinity
  for (const radius of RINGS) {
    for (let k = 0; k < AROUND; k++) {
      // Fan out from straight ahead of the animal: 0, one step to one side, one to the other, two...
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / AROUND
      const x = animal.x + Math.cos(facing + turn) * radius, z = animal.z + Math.sin(facing + turn) * radius
      const y = meetSurface(ground, x, z, onWater)
      if (!Number.isFinite(y)) continue
      const cost = (onWater ? 0 : Math.abs(y - animal.y)) + Math.abs(turn) * 1.5 + Math.abs(radius - RINGS[0]) * .15
      if (cost >= least) continue
      least = cost
      best = { x, y, z, heading: Math.atan2(x - animal.x, z - animal.z) }
    }
  }
  return best
}
