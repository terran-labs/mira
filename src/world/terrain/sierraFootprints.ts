import { nearestImage } from '../../../shared/wrap'
import { SPECIES, TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import type { MarsRock } from './marsRockLayout'
import { hash2 } from './noise'
import { SceneryCatalog } from './sceneryCatalog'
import { SceneryOccupancy } from './sceneryOccupancy'
import { isGlacialBasin } from './sierraBasin'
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

const roots = new WeakMap<TerrainData, SceneryOccupancy<ContactFootprint>>()
const stones = new WeakMap<TerrainData, SceneryOccupancy<ContactFootprint>>()

/** Use the seats the erratic renderer and colliders already receive. */
export function recordSierraErraticContacts(data: TerrainData, rocks: readonly MarsRock[]): void {
  if (!isGlacialBasin(data)) return
  const index = new SceneryOccupancy<ContactFootprint>(data.size)
  for (const rock of rocks) {
    // The area-equivalent radius softens the joint without outlining the rock mesh.
    const foot = Math.sqrt(rock.sx * rock.sz)
    index.register({ x: rock.x, z: rock.z, radius: foot + 0.9, core: foot * 0.93,
      weight: 0.36, clearance: PUDDLE_REACH, category: 'stone' })
  }
  stones.set(data, index)
}

export function prepareSierraRootContacts(data: TerrainData): void {
  if (!isGlacialBasin(data) || roots.has(data)) return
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

/** Paint only candidates in the camera's bucket, with the same wrap as the scenery. */
export function shadeSierraContacts(data: TerrainData, field: PuddleField): void {
  if (!isGlacialBasin(data)) return
  const { centreX, centreZ } = field
  const shade = (index?: SceneryOccupancy<ContactFootprint>) => {
    for (const foot of index?.candidates(centreX, centreZ) ?? []) {
      field.splatFootprint(nearestImage(foot.x, centreX, data.size), nearestImage(foot.z, centreZ, data.size),
        foot.radius, foot.weight, foot.core)
    }
  }
  shade(roots.get(data))
  shade(stones.get(data))
}
