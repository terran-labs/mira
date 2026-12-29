// Tool only. Use the game's eight height bands of solid wood and crown mass.
// A leaf gap, a billboard and a change of detail on a phone must not choose a site.
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import '../../../src/world/terrain/conifers/rawGeometry'
import { withoutArchPlants } from '../../../src/world/arch/archClearing'
import { archForest } from '../../../src/world/arch/archForest'
import { archWorldSea } from '../../../src/world/arch/archGround'
import type { ArchGround } from '../../../src/world/arch/archLayout'
import { ARCH_RING_OUTER_RADIUS } from '../../../src/world/arch/contract'
import { buildDesertFloraLayout, desertPlantStack } from '../../../src/world/terrain/biomeFlora/desertLayout'
import { CONIFER_VARIANTS, growVariant, plantedConiferVariant } from '../../../src/world/terrain/conifers/coniferVariants'
import { willowLeanYaw } from '../../../src/world/terrain/conifers/riparianPlanting'
import { firePlantStack, fireSites } from '../../../src/world/terrain/fireFlora/layout'
import { forestKindsPlanted, plantSpread, SPECIES, TREE_STRIDE } from '../../../src/world/terrain/forest'
import { FOOT_SINK, krumHalfYaw } from '../../../src/world/terrain/forestWood'
import type { TerrainData } from '../../../src/world/terrain/generate'
import { glacialPlantStack, planGlacialFlora } from '../../../src/world/terrain/glacialFlora/glacialPlacement'
import { mirePlants } from '../../../src/world/terrain/mireFlora/planting'
import { mirePlantStack } from '../../../src/world/terrain/mireFlora/sites'
import { hash2 } from '../../../src/world/terrain/noise'
import { plantStack, profileFrom, type KindProfile, type PlantStack } from '../../../src/world/terrain/plantSpace'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { tropicCanopyStack, tropicFloraAt } from '../../../src/world/terrain/tropicFlora/tropicLayout'
import { plantGround, plantGrottos } from '../../lib/plantGround'

const kinds: Record<number, Parameters<typeof plantedConiferVariant>[0]> = {
  [SPECIES.alpinePine]: 'sierraPine', [SPECIES.aspen]: 'aspen', [SPECIES.willow]: 'willow',
  [SPECIES.cottonwood]: 'cottonwood', [SPECIES.redwood]: 'redwood', [SPECIES.redwoodYoung]: 'redwoodYoung',
  [SPECIES.alpineKrum]: 'krum', [SPECIES.alpineHemlock]: 'pine', [SPECIES.broadleaf]: 'alder',
  [SPECIES.alpineFir]: 'fir', [SPECIES.conifer]: 'fir',
}
const profiles = new Map<number, KindProfile>()
function profile(i: number) {
  const cached = profiles.get(i)
  if (cached) return cached
  const def = CONIFER_VARIANTS[i], { base, detail, far } = growVariant(def, true)
  const a = base.getAttribute('position').array, b = detail?.getAttribute('position').array ?? []
  const vertices = new Float32Array(a.length + b.length)
  vertices.set(a)
  vertices.set(b, a.length)
  const { height, radius, tip, lean } = def.stem
  const points = new Float32Array([0, 0, 0, radius, lean, height, 0, tip])
  const result = profileFrom(def.form, vertices, { height, struts: [{ role: 'trunk', points }] })
  base.dispose()
  detail?.dispose()
  far?.dispose()
  profiles.set(i, result)
  return result
}

// Match Trees.plantConiferSteps on the public Sierra recipe, including its original slot after a clearing.
function forest(sampler: HeightSampler, sight = false) {
  const data = sampler.data
  if (!forestKindsPlanted(data)) throw Error('Expected the public Alpine forest planted by kind')
  const rows = sight ? archForest(data, data.worldArch!, archWorldSea({ recipe: 'alpine', seed: data.seed }))
    : withoutArchPlants(data.worldArch!, data.trees, data.treeOriginalSlots,
    TREE_STRIDE, data.size, wrapCoord, plantSpread)
  const trees = rows?.trees ?? data.trees, slots = rows?.slots ?? data.treeOriginalSlots
  const result: PlantStack[] = []
  for (let k = 0; k < trees.length; k += TREE_STRIDE) {
    const x = trees[k], y = trees[k + 1], z = trees[k + 2], s = trees[k + 3], species = trees[k + 4]
    if (!kinds[species]) continue
    const h = hash2(slots?.[k / TREE_STRIDE] ?? k / TREE_STRIDE, 7, data.seed)
    let yaw = 2 * (species === SPECIES.alpineKrum ? krumHalfYaw(h, true) : (h & 255) * Math.PI / 255)
    if (species === SPECIES.willow) yaw = willowLeanYaw(sampler, x, z) ?? yaw
    const variant = plantedConiferVariant(kinds[species], s, h >>> 20, y)
    result.push(plantStack(profile(variant), 'forest', {
      x, y: y - (FOOT_SINK[species] ?? 0.4) * s, z, yaw, girth: s * (0.85 + 0.3 * ((h >>> 8) & 255) / 255), height: s,
    }))
  }
  return result
}

// Compare identities against the independent mesh survey, including worlds whose lane must stay untouched.
export function checkLane(data: TerrainData, g: ArchGround, trees: PlantStack[], rays: Ray[]) {
  const after = forest(new HeightSampler(data), true)
  const kept = new Set(after.map(t => t.x + '/' + t.z))
  const lost = trees.filter(t => !kept.has(t.x + '/' + t.z))
  const view = lane(g, after, rays), before = lane(g, trees, rays)
  const expected = rays.length === 37 && !before.visible && before.cuts <= 8 ? before.cuts : 0
  console.log('LANE alpine:' + data.seed, 'lost', lost.length, 'expected', expected, 'rim', before.visible, 'to', view.visible)
  if (lost.length !== expected || (lost.length && view.visible !== 37)) process.exitCode = 1
  return after
}

export function standing(recipe: string, data: TerrainData, sea: number): PlantStack[] {
  const sampler = new HeightSampler(data)
  if (recipe === 'moon') return []
  if (recipe === 'alpine') return forest(sampler)
  if (recipe === 'archipelago') return tropicFloraAt(data, sea).canopy.map(tropicCanopyStack)
  const { liquid, banks } = plantGround(sampler, sea)
  if (recipe === 'desert') return buildDesertFloraLayout(data, sampler, liquid,
    (x, z) => sampler.heightAt(x, z) < liquid(x, z)).sites.map(desertPlantStack)
  const grottos = plantGrottos(sampler, liquid)
  if (recipe === 'swamp') return mirePlants(sampler, liquid, grottos).plants.filter(p => !p.floating).map(mirePlantStack)
  if (recipe === 'ice') return planGlacialFlora(sampler, { grottos }).map(glacialPlantStack)
  return fireSites(sampler, liquid, banks, undefined, { grottos }).map(firePlantStack)
}

export interface Ray { dx: number; dz: number; distance: number; rise: number; eye: number; fall: number }

// Intersect the curved sight line with the entire chord through each band. A metre walk misses trunks.
function hits({ dx, dz, distance, rise, eye, fall }: Ray, x: number, z: number, r: number, low: number, high: number) {
  const cross = (x * dz - z * dx) / distance
  if (Math.abs(cross) > r) return false
  const along = (x * dx + z * dz) / distance, half = Math.sqrt(r * r - cross * cross)
  const a = Math.max(0, along - half), b = Math.min(distance, along + half)
  if (a > b) return false
  const y = (d: number) => eye + d * (rise / distance + fall * d)
  const bottom = Math.max(a, Math.min(b, -rise / (2 * distance * fall)))
  return y(bottom) <= high && Math.max(y(a), y(b)) >= low
}

export function lane(g: ArchGround, trees: PlantStack[], rays: Ray[]) {
  const { landing, size } = g, hidden = new Set<Ray>()
  let cuts = 0
  if (rays.length) for (const tree of trees) {
    const x = wrapDelta(landing.x, tree.x, size), z = wrapDelta(landing.z, tree.z, size)
    const { dx, dz, distance } = rays[0], t = Math.max(0, Math.min(1, (dx * x + dz * z) / distance ** 2))
    if ((x - dx * t) ** 2 + (z - dz * t) ** 2 > (tree.reach + 2 * ARCH_RING_OUTER_RADIUS) ** 2) continue
    const a = tree.discs
    let cut = false
    for (let i = 0; i < a.length; i += 6) {
      const u = wrapDelta(landing.x, a[i + 2], size), v = wrapDelta(landing.z, a[i + 3], size)
      for (const ray of rays) if (hits(ray, u, v, a[i + 4], a[i], a[i + 1])) {
        hidden.add(ray)
        cut = true
      }
    }
    if (cut) cuts++
  }
  return { before: rays.length, visible: rays.length - hidden.size, cuts }
}
