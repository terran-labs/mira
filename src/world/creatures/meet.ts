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
import type { CreaturePlan } from './plan'
import { creaturePose, newCreaturePose, type CreatureGround } from './pose'

/** Where one animal is, and the way it faces: a unit vector over the ground. */
export interface Whereabouts {
  x: number; y: number; z: number
  hx: number; hz: number
}

/**
 * Every animal the link accepts. A family answers for the names it holds. `floe` is no animal: it starts a
 * visit standing on the widest ice floe of a frozen sea (#1019, terrain/floes), and no family is asked.
 */
export const MEET_ANIMALS = ['goat', 'floe'] as const
export type MeetAnimal = typeof MEET_ANIMALS[number]

/** The animal a link names, or undefined when it names none we know. */
export function meetAnimal(raw: string | null | undefined): MeetAnimal | undefined {
  const name = raw?.trim().toLowerCase().replace(/[\s_]+/g, '-')
  return (MEET_ANIMALS as readonly string[]).includes(name ?? '') ? name as MeetAnimal : undefined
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

/** A start beside an animal: a place on the ground and a heading (radians about +Y, 0 faces -Z). */
export interface MeetSpot { x: number; z: number; heading: number }

/** Distances tried, metres, the middle of the allowed 20 to 40 first. */
const RINGS = [30, 26, 34, 22, 38] as const
const AROUND = 16

/**
 * The best open place 20 to 40 m from the animal, facing it.
 *
 * `open` gives the height of the surface a vehicle would start on at a point, or NaN where it
 * may not start: rock, a tree, water it cannot be on, a slope. Of the open places the one most
 * nearly level with the animal wins, so a goat on a ledge is met from the ledge's own bench and
 * not from the foot of its cliff; then one in front of it, where its face is.
 */
export function meetSpot(animal: Whereabouts, open: (x: number, z: number) => number): MeetSpot | undefined {
  const facing = Math.atan2(animal.hz, animal.hx)
  let best: MeetSpot | undefined, least = Infinity
  for (const radius of RINGS) {
    for (let k = 0; k < AROUND; k++) {
      // Fan out from straight ahead of the animal: 0, one step left, one right, two left...
      const turn = (k + 1 >> 1) * (k & 1 ? 1 : -1) * Math.PI * 2 / AROUND
      const x = animal.x + Math.cos(facing + turn) * radius, z = animal.z + Math.sin(facing + turn) * radius
      const y = open(x, z)
      if (!Number.isFinite(y)) continue
      const cost = Math.abs(y - animal.y) + Math.abs(turn) * 1.5 + Math.abs(radius - RINGS[0]) * .15
      if (cost >= least) continue
      least = cost
      best = { x, z, heading: Math.atan2(x - animal.x, z - animal.z) }
    }
  }
  return best
}
