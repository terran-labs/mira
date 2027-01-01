import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { SPECIES, TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import type { MarsRock } from './marsRockLayout'
import { hash2, smoothstep } from './noise'
import { SceneryCatalog } from './sceneryCatalog'
import { SceneryOccupancy } from './sceneryOccupancy'
import { isFreshwaterWorld } from './worldTraits'
import type { ShoreBoulder } from './shoreBoulderLayout'
import { PUDDLE_REACH, type PuddleField } from './vegBlend'

interface ContactFootprint {
  x: number
  z: number
  radius: number
  core: number
  weight: number
  clearance: number
  category: string
}

interface ShoreStoneFootprint extends ContactFootprint {
  /** Horizontal footprint radius of the boulder mesh itself, for waterline plant pockets. */
  stoneRadius: number
}

export interface ShoreBoulderProximity {
  /** True when the point lies deep inside a solid shore boulder core. */
  inside: boolean
  /** 0..1 pocket weight peaking tightly around a shore boulder's base collar. */
  rim: number
}

const roots = new WeakMap<TerrainData, SceneryOccupancy<ContactFootprint>>()
const fanRoots = new WeakMap<TerrainData, SceneryOccupancy<ContactFootprint>>()
const fanClearings = new WeakMap<TerrainData, SceneryOccupancy>()
export const paddleClearings = (data: TerrainData) => fanClearings.get(data)
const stones = new WeakMap<TerrainData, SceneryOccupancy<ContactFootprint>>()
const shoreStones = new WeakMap<TerrainData, SceneryOccupancy<ShoreStoneFootprint>>()

/** Use the seats the erratic renderer and colliders already receive. */
export function recordSierraErraticContacts(data: TerrainData, rocks: readonly MarsRock[]): void {
  if (!isFreshwaterWorld(data)) return
  const index = new SceneryOccupancy<ContactFootprint>(data.size)
  for (const rock of rocks) {
    // The area-equivalent radius softens the joint without outlining the rock mesh.
    const foot = Math.sqrt(rock.sx * rock.sz)
    index.register({ x: rock.x, z: rock.z, radius: foot + 0.9, core: foot * 0.93,
      weight: 0.36, clearance: PUDDLE_REACH, category: 'stone' })
  }
  stones.set(data, index)
}

/**
 * Record shoreline boulders for both strong terrain contact AO puddles and tight waterline
 * plant pockets (sedge, ferns, lupines tucked against boulder bases, #762).
 */
export function recordSierraShoreStoneContacts(data: TerrainData, list: readonly ShoreBoulder[]): void {
  if (!isFreshwaterWorld(data)) return
  const index = new SceneryOccupancy<ShoreStoneFootprint>(data.size)
  for (const stone of list) {
    if (stone.kind !== 0) continue
    const foot = Math.sqrt(stone.sx * stone.sz)
    // Stronger grounding shadow under large shoreline boulders so they sit heavily in the bank.
    const weight = Math.min(0.88, 0.50 + 0.24 * Math.min(1.6, stone.radius * 0.48))
    index.register({
      x: stone.x,
      z: stone.z,
      radius: foot + 1.15,
      core: foot * 0.96,
      weight,
      clearance: PUDDLE_REACH,
      category: 'shore-stone',
      stoneRadius: stone.radius,
    })
  }
  shoreStones.set(data, index)
}

/**
 * Fast spatial lookup for groundcover planting around shore boulders (#762): keeps blades out of
 * a boulder's interior and returns a 0..1 rim weight right along its base collar.
 */
export function sierraShoreBoulderProximity(
  data: TerrainData,
): ((x: number, z: number, out: ShoreBoulderProximity) => void) | null {
  const index = shoreStones.get(data)
  if (!index) return null
  const size = data.size
  return (x: number, z: number, out: ShoreBoulderProximity): void => {
    out.inside = false
    out.rim = 0
    for (const foot of index.candidates(x, z)) {
      const dx = wrapDelta(x, foot.x, size)
      const dz = wrapDelta(z, foot.z, size)
      const outer = foot.stoneRadius + 2.6
      if (Math.abs(dx) > outer || Math.abs(dz) > outer) continue
      const d = Math.hypot(dx, dz)
      if (d < foot.stoneRadius * 0.68) {
        out.inside = true
        out.rim = 0
        return
      }
      if (d < outer) {
        const innerRise = smoothstep(foot.stoneRadius * 0.66, foot.stoneRadius * 0.92, d)
        const outerFall = 1 - smoothstep(foot.stoneRadius + 0.55, outer, d)
        const w = innerRise * outerFall
        if (w > out.rim) out.rim = w
      }
    }
  }
}

export function prepareSierraRootContacts(data: TerrainData): void {
  if (!isFreshwaterWorld(data) || roots.has(data)) return
  const index = new SceneryOccupancy<ContactFootprint>(data.size)
  const trees = data.trees
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const species = trees[i + 4]
    if (species !== SPECIES.alpineFir && species !== SPECIES.alpineHemlock && species !== SPECIES.alpineKrum) continue
    // Match the rendered girth and use the shared planted trunk footprint, not the canopy.
    const slot = data.treeOriginalSlots?.[i / TREE_STRIDE] ?? i / TREE_STRIDE
    const hash = hash2(slot, 7, data.seed)
    const girth = trees[i + 3] * (0.85 + 0.3 * (((hash >>> 8) & 255) / 255))
    const foot = girth * SceneryCatalog.tree.radius
    index.register({ x: trees[i], z: trees[i + 2], radius: foot + 0.32, core: foot * 0.35,
      weight: 0.44, clearance: PUDDLE_REACH, category: 'root' })
  }
  roots.set(data, index)
}

/** Paddle fans can be replanted over the same terrain when detail changes. */
export function recordPaddleContacts(data: TerrainData,
  fans: readonly { x: number; z: number; age: number; length: number; landing: {x: number; z: number} }[],
  runs: readonly { x: number; z: number; dx: number; dz: number; length: number }[] = []) {
  const index = new SceneryOccupancy<ContactFootprint>(data.size)
  const clear = new SceneryOccupancy(data.size)
  // The buried rim of the largest Desert stone reaches .69 m. The cover
  // already queries with a grass radius. Reserve the rest here, once,
  // independent of whether a leaf has fallen or a rider is present.
  const reserve = (x: number, z: number, radius: number) => clear.register({
    x, z, radius, clearance: .72 - SceneryCatalog.grass.radius, category: 'paddle',
  })
  for (const { x, z, age, landing, length } of fans) {
    index.register({ x, z, radius: .49 + .13 * age, core: .15, weight: .85, clearance: PUDDLE_REACH, category: 'root' })
    reserve(x, z, .36)
    // Cover the whole blade as it rolls onto the slope, including the curl.
    reserve(landing.x, landing.z, .58 * length)
  }
  for (const { x, z, dx, dz, length } of runs) {
    // Overlapping discs enclose the full 7 m strip, including a board
    // laid across either end. Only the real roots cast contact shade.
    const steps = Math.ceil(length / 2)
    for (let i = 0; i <= steps; i++) {
      const d = length * i / steps
      reserve(x + dx * d, z + dz * d, Math.hypot(3.5, 1) + .9)
    }
  }
  fanRoots.set(data, index)
  fanClearings.set(data, clear)
  return () => {
    if (fanRoots.get(data) !== index) return
    fanRoots.delete(data)
    fanClearings.delete(data)
  }
}

/** Paint only candidates in the camera's bucket, with the same wrap as the scenery. */
export function shadeSceneryContacts(data: TerrainData, field: PuddleField): void {
  const fans = fanRoots.get(data)
  if (!fans && !isFreshwaterWorld(data)) return
  const { centreX, centreZ } = field
  const shade = (index?: SceneryOccupancy<ContactFootprint>) => {
    for (const foot of index?.candidates(centreX, centreZ) ?? []) {
      field.splatFootprint(nearestImage(foot.x, centreX, data.size), nearestImage(foot.z, centreZ, data.size),
        foot.radius, foot.weight, foot.core)
    }
  }
  if (fans) shade(fans)
  shade(roots.get(data))
  shade(stones.get(data))
  shade(shoreStones.get(data))
}
