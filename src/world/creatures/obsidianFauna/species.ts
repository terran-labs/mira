/**
 * Obsidian residents (issue #863) as clients of the ground animal system (`world/creatures`).
 *
 * Emberlings: a pack of five knee-high feathered bipeds that travel the black glass in file.
 * Lengths are metres at unit scale in the body frame: +X forward, +Y up from the ground, +Z
 * right. Both legs are hind legs to the rig: knee forward, ankle back, as a bird's.
 *
 * Planning here uses integer hashing and + - * / sqrt only (see plan.ts).
 */
import type { CreatureWorld, GroupSpec, LegSpec, SpeciesSpec } from '../plan'
import { hash2, subSeed } from '../../terrain/noise'

const leg = { hipX: -.02, hipY: .40, upper: .13, lower: .19, cannon: .14, ankle: .03, footX: 0, fore: false }
export const EMBERLING_LEGS: readonly LegSpec[] = [{ ...leg, hipZ: .055, footZ: .06 }, { ...leg, hipZ: -.055, footZ: -.06 }]

/** Hip height standing, and with the body settled onto folded legs (the part contract's curl). */
export const EMBERLING_HIP = .40
export const EMBERLING_CURLED_HIP = .115

export const EMBERLING: SpeciesSpec = {
  legs: EMBERLING_LEGS,
  radius: .2,
  // A strutting walk, one foot always down; the run is a ground bird's, long low strides.
  walk: { phases: [0, .5], duty: .62, stride: .36, speed: .72, lift: .075, bob: .007, bobRate: 2, rock: 0, ramp: .5 },
  fast: { phases: [0, .5], duty: .4, stride: .64, speed: 2.1, lift: .1, bob: .013, bobRate: 2, rock: 0, ramp: .4 },
  turnRadius: .35,
  hurryOver: 9,
  // It balances between its chest and the root of its tail.
  trunk: { fore: .15, aft: -.2 },
}

/** Who is who in the pack, leader first. The last is the smallest, and always a few steps late. */
export const EMBERLING_PACK = [
  { scale: 1, lag: 0, side: 0 },
  { scale: .94, lag: .9, side: .5 },
  { scale: .9, lag: 1.8, side: -.5 },
  { scale: .97, lag: 2.7, side: .9 },
  // Looks at something else, notices everyone has gone, and runs to catch up. Late, never worried.
  { scale: .78, lag: 5.2, side: -.9, hurry: 1.5 },
] as const
export const EMBERLING_LATE = EMBERLING_PACK.length - 1

export const EMBERLING_GROUP_ID = 61

/** The leader from its beak to the end of its tail, metres. */
export const EMBERLING_SIZE = 1.1

export function emberlingPack(home: { x: number; z: number; radius?: number }): GroupSpec {
  return {
    id: EMBERLING_GROUP_ID,
    home: { x: home.x, z: home.z, radius: home.radius ?? 38 },
    members: EMBERLING_PACK.map(member => ({ species: EMBERLING, ...member })),
    stops: 5,
    drinks: false,
    // Long enough at a stop for a pile nap, or for the whole pack to walk over to a visitor and back.
    linger: [24, 36],
    cell: .4,
    reach: 20,
    maxSlope: .42,
  }
}

/** How far every route keeps from lava, metres on the ground, and how far above its surface. */
export const LAVA_MARGIN = 2.5
export const LAVA_FREEBOARD = .35

export type Level = (x: number, z: number) => number

/**
 * The world as the pack plans on it. `liquid` is the lava's resting surface at a point, or
 * -Infinity (or anything below the ground) where there is none; the sea of lava stands at
 * `sea`. Ground counts as solid only where no lava stands within LAVA_MARGIN of it, so no route
 * point, stop or nap is ever closer to lava than that.
 */
export function emberWorld(seed: number, ground: Level, liquid: Level, sea: number,
  keepOut?: (x: number, z: number, radius: number) => boolean): CreatureWorld {
  // Lava is asked on a half-metre lattice and remembered: the planner asks about every cell
  // of its grid, and a ring of points round each.
  const LATTICE = .5
  const wet = new Map<number, boolean>()
  const lavaAt = (x: number, z: number): boolean => {
    const i = Math.round(x / LATTICE), j = Math.round(z / LATTICE)
    const key = (i + 32768) * 65536 + (j + 32768)
    let is = wet.get(key)
    if (is === undefined) {
      const px = i * LATTICE, pz = j * LATTICE, g = ground(px, pz), l = Math.max(sea, liquid(px, pz))
      is = !(g > l + LAVA_FREEBOARD)
      wet.set(key, is)
    }
    return is
  }
  return {
    seed, ground, water: sea + LAVA_FREEBOARD,
    clear(x, z, radius) {
      if (keepOut && !keepOut(x, z, radius)) return false
      if (lavaAt(x, z)) return false
      const far = radius + LAVA_MARGIN
      for (const reach of [far, far * .5]) for (let k = 0; k < 16; k += 2) {
        if (lavaAt(x + RING[k] * reach, z + RING[k + 1] * reach)) return false
      }
      return true
    },
  }
}

// Eight unit directions as literals: planning takes no trigonometry.
const D = .7071067811865476
const RING = [1, 0, D, D, 0, 1, -D, D, -1, 0, -D, -D, 0, -1, D, -D]

/** Whether a pack could live round a point: level, dry glass, and most of the ground out to `reach` solid and not a cliff. */
export function emberlingRoom(x: number, z: number, world: CreatureWorld, reach = 16): boolean {
  const h = world.ground(x, z)
  if (!Number.isFinite(h) || !(world.clear?.(x, z, 3) ?? true)) return false
  let open = 0
  for (const r of [reach * .5, reach]) for (let j = 0; j < 16; j += 2) {
    const px = x + RING[j] * r, pz = z + RING[j + 1] * r, ph = world.ground(px, pz)
    if (Number.isFinite(ph) && (ph - h) * (ph - h) < 36 && (world.clear?.(px, pz, 1) ?? true)) open++
  }
  return open >= 11
}

/**
 * Where the pack lives: the nearest stretch of level, dry glass to the first arrival pad that is
 * outside the pad's own ground, tried ring by ring on seeded bearings. Undefined when the world
 * has none (the pack then does not exist there).
 */
export function emberlingHome(seed: number, pad: { x: number; z: number }, world: CreatureWorld): { x: number; z: number } | undefined {
  const turn = hash2(seed | 0, 0x3b1, subSeed(seed, 0x0b51)) % 8
  for (const ring of [46, 62, 80, 100, 124]) {
    for (let step = 0; step < 8; step++) {
      const k = 2 * ((step * 3 + turn) % 8)
      const x = pad.x + RING[k] * ring, z = pad.z + RING[k + 1] * ring
      if (emberlingRoom(x, z, world)) return { x, z }
    }
  }
}
