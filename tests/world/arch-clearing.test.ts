/**
 * World arch scenery clearing (#993): with the arch on, nothing grows or stands on the plinth
 * or in the corridor a vehicle drives through it. A player would hit a tree in the opening.
 *
 * Checked where the game decides it: the forest's plants after the clearing, and the shared
 * reservation every rock, boulder and plant layout asks before it places anything
 * (structuralOccupancy). With no site on the data, the reservation is exactly what it was.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapCoord } from '../../shared/wrap'
import {
  ARCH_APPROACH, ARCH_CORRIDOR_HALF_WIDTH, ARCH_FOOTPRINT_RADIUS, ARCH_RUNOUT,
  inArchClearing, withoutArchPlants,
} from '../../src/world/arch/archClearing'
import { archGroundOf, archSite } from '../../src/world/arch/archLayout'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

const previous = params.snapshot('world')
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).map(p => p.id)

describe('world arch clearing (#993)', () => {
  it.each(offered)('%s: no plant and no reserved-ground scenery in the footprint or the corridor', recipe => {
    const seed = canonicalSeed(recipe)
    applyPlanet(recipe, seed, { source: 'preset' })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sea = { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true }
    const site = archSite(archGroundOf(data, sea), recipe, seed)
    const [px, , pz] = site.pose.p
    const [nx, , nz] = site.pose.n

    // The forest: what is left has nothing in the clearing, and nothing outside it was taken.
    const cleared = withoutArchPlants(site, data.trees, data.treeOriginalSlots, TREE_STRIDE, data.size, wrapCoord)
    const trees = cleared?.trees ?? data.trees
    let inside = 0, outsideBefore = 0
    for (let i = 0; i + TREE_STRIDE <= data.trees.length; i += TREE_STRIDE) {
      if (!inArchClearing(site, wrapCoord(data.trees[i] - px, data.size), wrapCoord(data.trees[i + 2] - pz, data.size), 3)) outsideBefore++
    }
    for (let i = 0; i + TREE_STRIDE <= trees.length; i += TREE_STRIDE) {
      if (inArchClearing(site, wrapCoord(trees[i] - px, data.size), wrapCoord(trees[i + 2] - pz, data.size))) inside++
    }
    expect(inside).toBe(0)
    expect(trees.length / TREE_STRIDE).toBe(outsideBefore)
    if (cleared?.slots) expect(cleared.slots.length).toBe(trees.length / TREE_STRIDE)

    // Rocks, boulders and plants: every place in the clearing is reserved once the site is on the data.
    const withArch = structuralOccupancy({ ...data, worldArch: site })
    const without = structuralOccupancy(data)
    let open = 0, samples = 0
    for (let along = -ARCH_RUNOUT; along <= ARCH_APPROACH; along += 3) {
      for (let across = -ARCH_FOOTPRINT_RADIUS; across <= ARCH_FOOTPRINT_RADIUS; across += 3) {
        const dx = nx * along - nz * across, dz = nz * along + nx * across
        if (!inArchClearing(site, dx, dz)) continue
        samples++
        if (!withArch.overlaps(px + dx, pz + dz, 0.5)) open++
      }
    }
    expect(samples).toBeGreaterThan(0)
    expect(open).toBe(0)

    // Off is off: with no site on the data the reservation answers as it always has, here and far away.
    expect(data.worldArch).toBeUndefined()
    const farX = px - nx * 400, farZ = pz - nz * 400
    expect(withArch.overlaps(farX, farZ, 0.5)).toBe(without.overlaps(farX, farZ, 0.5))
    console.log(`ARCH-CLEAR recipe=${recipe} plantsBefore=${data.trees.length / TREE_STRIDE} plantsRemoved=${data.trees.length / TREE_STRIDE - trees.length / TREE_STRIDE} reservedSamples=${samples} corridorHalfWidth=${ARCH_CORRIDOR_HALF_WIDTH}`)
  }, 60_000)
})
