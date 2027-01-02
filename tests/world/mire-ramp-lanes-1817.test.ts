import { afterEach, expect, it } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import { plantGrottos } from '../../tools/lib/plantGround'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { plannedTrees, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GROTTO_SPECIES } from '../../src/world/terrain/grottoSpecies'
import { grow } from '../../src/world/terrain/mireFlora/flora'
import { mirePlants, mireWater } from '../../src/world/terrain/mireFlora/planting'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { MIRE_LANES } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { timberOf, timberSite } from '../../src/world/terrain/timber'

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('keeps solid scenery out of the approaches and landings of Mire ramps', () => {
  for (const seed of [83514, 274193, 618207, 957341, 129, 7, 333581]) {
    applyPlanet('swamp', seed, { fresh: true, resetWorld: true, source: 'preset', nameSeed: canonicalNameSeed('swamp') })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    const ground = new HeightSampler(data), water = mireWater(ground)
    const grottos = plantGrottos(ground, water)
    const { plants, lobes } = mirePlants(ground, water, grottos)
    const solid: { x: number; z: number; radius: number }[] = []
    for (const p of plants) if (!p.floating) solid.push(timberSite(p, timberOf(grow, p.kind), p.scale))
    for (const p of lobes) solid.push(p)
    for (const g of grottos) for (const p of g.plants) {
      solid.push({ x: p.x, z: p.z, radius: SceneryCatalog.mushroom.radius * p.scale * GROTTO_SPECIES[g.species].girth })
    }
    const trees = plannedTrees(data)
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      solid.push({ x: trees[i], z: trees[i + 2], radius: trees[i + 3] * SceneryCatalog.tree.radius })
    }
    solid.push(...plantShoreBoulders(data, ground).filter(p => p.solid), ...plantAlpineOutcroppings(data, ground).filter(p => p.solid))
    expect(solid.length).toBeGreaterThan(0)
    let checked = 0
    for (const ramp of data.architectures ?? []) {
      const lane = MIRE_LANES[ramp.kind]
      if (!lane) continue
      checked++
      // Check the actual rectangle, independently of how the reservation covers it.
      for (const p of solid) {
        const x = wrapDelta(ramp.x, p.x, data.size), z = wrapDelta(ramp.z, p.z, data.size)
        const along = x * ramp.dirX + z * ramp.dirZ
        const end = Math.max(0, -lane.back - along, along - lane.ahead)
        const side = Math.max(0, Math.abs(x * ramp.dirZ - z * ramp.dirX) - lane.halfWidth)
        if (end * end + side * side < p.radius * p.radius) {
          throw new Error(`Mire ${seed} ${ramp.kind} lane obstructed at ${p.x}, ${p.z}`)
        }
      }
    }
    expect(checked).toBeGreaterThan(0)
  }
}, 30_000)
