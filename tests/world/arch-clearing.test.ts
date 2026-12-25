/**
 * World arch scenery clearing (#993): with the arch on, nothing grows or stands on the plinth
 * or in the corridor a vehicle drives through it. A player would hit a tree in the opening.
 *
 * Checked where the game decides it: the forest's plants after the clearing, and the shared
 * reservation every rock, boulder and plant layout asks before it places anything
 * (structuralOccupancy). With no site on the data, the reservation is exactly what it was. The open
 * water in a frozen sea keeps off that ground too, whatever a host asks of the sea.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapCoord } from '../../shared/wrap'
import {
  ARCH_APPROACH, ARCH_CORRIDOR_HALF_WIDTH, ARCH_FOOTPRINT_RADIUS, ARCH_RUNOUT,
  archClearingDiscs, archFootprintRadius, archFootprintRadiusFor, inArchClearing, withoutArchPlants,
} from '../../src/world/arch/archClearing'
import { archGroundOf, archSite } from '../../src/world/arch/archLayout'
import type { ArchSite } from '../../src/world/arch/contract'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE, plantSpread } from '../../src/world/terrain/forest'
import { blankSolid, treeSolidsOf, type TreeSolid } from '../../src/world/terrain/trees'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { outsideArchClearing } from '../../src/world/terrain/TerrainOutcroppings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import * as leadParams from '../../shared/seaLeadParams'
import { sharedTerrain } from './sharedTerrain'

const previous = params.snapshot('world')
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).map(p => p.id)

describe('world arch clearing (#993)', () => {
  it.each(offered)('%s: no plant and no reserved-ground scenery in the footprint or the corridor', recipe => {
    const seed = canonicalSeed(recipe)
    // A public Alpine world is created with the Sierra settings (its forest, its lakes, no sea): `fresh`.
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    // A public world is played with its space bases (main.ts sets 2 on entry).
    params.set('world.spaceBases', 2, 'preset')
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sea = { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true }
    const site = archSite(archGroundOf(data, sea), recipe, seed)
    const [px, , pz] = site.pose.p
    const [nx, , nz] = site.pose.n

    // The forest: what is left has nothing in the clearing, and nothing outside it was taken.
    const cleared = withoutArchPlants(site, data.trees, data.treeOriginalSlots, TREE_STRIDE, data.size, wrapCoord, plantSpread)
    const trees = cleared?.trees ?? data.trees
    let inside = 0, outsideBefore = 0
    for (let i = 0; i + TREE_STRIDE <= data.trees.length; i += TREE_STRIDE) {
      if (!inArchClearing(site, wrapCoord(data.trees[i] - px, data.size), wrapCoord(data.trees[i + 2] - pz, data.size), plantSpread(data.trees[i + 4]))) outsideBefore++
    }
    for (let i = 0; i + TREE_STRIDE <= trees.length; i += TREE_STRIDE) {
      if (inArchClearing(site, wrapCoord(trees[i] - px, data.size), wrapCoord(trees[i + 2] - pz, data.size))) inside++
    }
    // Alpine is the forested world: if its forest is missing, this test is looking at the wrong world.
    if (recipe === 'alpine') expect(data.trees.length / TREE_STRIDE).toBeGreaterThan(1000)
    expect(inside).toBe(0)
    expect(trees.length / TREE_STRIDE).toBe(outsideBefore)
    if (cleared?.slots) expect(cleared.slots.length).toBe(trees.length / TREE_STRIDE)

    // A fallen redwood lies across its place: laid anywhere round the arch, none that stays reaches into the way through.
    const laid: number[] = []
    for (let x = -90; x <= 90; x += 2.5) for (let z = -90; z <= 90; z += 2.5) laid.push(px + x, 0, pz + z, 1.1, SPECIES.redwoodLog)
    const logs = withoutArchPlants(site, Float32Array.from(laid), undefined, TREE_STRIDE, data.size, wrapCoord, plantSpread)!
    let across = 0
    for (let i = 0; i * TREE_STRIDE < logs.trees.length; i++) {
      const at = [logs.trees[i * TREE_STRIDE] - px, logs.trees[i * TREE_STRIDE + 2] - pz]
      const solids: [TreeSolid, TreeSolid] = [blankSolid(), blankSolid()], count = treeSolidsOf({ trees: logs.trees, seed }, i, at[0], at[1], true, solids)
      for (const s of solids.slice(0, count)) for (const end of [-s.half, 0, s.half]) if (inArchClearing(site, s.x + s.ax * end, s.z + s.az * end, s.radius)) across++
    }
    expect(across, 'fallen trunks in the way through').toBe(0)

    // Rocks, boulders and plants: every place in the clearing is reserved once the site is on the data.
    const withArch = structuralOccupancy({ ...data, worldArch: site })
    const without = structuralOccupancy(data)
    const footprint = archFootprintRadius(site)
    let open = 0, samples = 0
    for (let along = -ARCH_RUNOUT; along <= ARCH_APPROACH; along += 3) {
      for (let across = -footprint; across <= footprint; across += 3) {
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
    // The forest list holds plants only on a forested world (Alpine). Elsewhere plants come from
    // their own layouts, which ask the reservation checked above; the Mire's is run here for real.
    const planted = data.trees.length / TREE_STRIDE
    let near = 0
    for (let i = 0; i + TREE_STRIDE <= data.trees.length; i += TREE_STRIDE) {
      const dx = wrapCoord(data.trees[i] - px, data.size), dz = wrapCoord(data.trees[i + 2] - pz, data.size)
      if (dx * dx + dz * dz < 40 * 40) near++
    }
    let mire = ''
    if (recipe === 'swamp') {
      const level = () => sea.level
      const plain = mireSites(new HeightSampler(data), level, [])
      const sites = mireSites(new HeightSampler({ ...data, worldArch: site }), level, [])
      const standing = (list: typeof sites) => list.filter(p => inArchClearing(site, wrapCoord(p.x - px, data.size), wrapCoord(p.z - pz, data.size))).length
      // The Mire grows something, or this check is looking at an empty world.
      expect(plain.length).toBeGreaterThan(0)
      expect(standing(sites)).toBe(0)
      mire = ` mirePlants=${plain.length} mireInClearingWithoutArch=${standing(plain)} mireInClearingWithArch=${standing(sites)}`
    }
    const forest = planted > 0
      ? `forest=${planted} within40m=${near} removed=${planted - trees.length / TREE_STRIDE}`
      : 'forest=none'
    console.log(`ARCH-CLEAR recipe=${recipe} ${forest} reservedSamples=${samples} footprintRadius=${footprint} corridorHalfWidth=${ARCH_CORRIDOR_HALF_WIDTH}${mire}`)
  }, 60_000)
})

/**
 * A frozen sea has long cracks and pools of open water. With the sea raised the arch stands out on the ice, and one such crack
 * lay across the way through it: a driver would have come out of the arch into the water.
 */
it.each([0, 6, 20])('ice, the sea at %i m and as much open water as a host can ask for: solid ice under the arch and all along the way through it', level => {
  applyPlanet('ice', 90210, { source: 'preset', fresh: true })
  params.set('world.spaceBases', 0, 'preset')
  params.set(worldLavaAltitude.def.id, level, 'preset')
  for (const p of Object.values(leadParams)) if (typeof p === 'object') params.set(p.def.id, p.def.max!, 'preset')
  snapSeaLevel()
  const data = { ...sharedTerrain(90210, currentTerrainSettings()) }
  const site = data.worldArch = archSite(archGroundOf(data, { level, frozen: true }), 'ice', 90210)
  const leads = new LeadKeeper()
  leads.sync(data, 1, true)
  expect(leads.plan.count).toBeGreaterThan(0)
  const wet = archClearingDiscs(site).flatMap(({ x, z, radius }) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => {
    const out = k ? radius : 0
    return leadEdgeAt(leads.plan, x + Math.cos(k * Math.PI / 4) * out, z + Math.sin(k * Math.PI / 4) * out)
  })).filter(edge => !(edge > 0))
  expect(wet).toEqual([])
})

// Outcroppings place themselves by their own rules, so they are filtered against the same shape.
it('keeps outcroppings off the plinth and out of the corridor, and leaves the rest alone', () => {
  const site: ArchSite = { pose: { p: [100, 20, -50], n: [1, 0, 0], up: [0, 1, 0] }, groundY: 14, wet: false }
  const rock = (x: number, z: number, radius = 3, sx = 4, sz = 4) => ({ x, z, radius, sx, sz })
  const onPlinth = rock(104, -46)
  const onApproach = rock(100 + ARCH_APPROACH - 5, -50 + ARCH_CORRIDOR_HALF_WIDTH - 2)
  const onRunout = rock(100 - ARCH_RUNOUT + 5, -50)
  // A long wall whose centre is outside the corridor but whose length reaches into it.
  const wallReachingIn = rock(130, -50 + ARCH_CORRIDOR_HALF_WIDTH + 6, 3, 30, 4)
  const beside = rock(130, -50 + ARCH_CORRIDOR_HALF_WIDTH + 12)
  const far = rock(-400, 300)
  // The same place seen across the world's seam is the same place.
  const acrossSeam = rock(104 + 2048, -46)
  const kept = outsideArchClearing([onPlinth, onApproach, onRunout, wallReachingIn, beside, far, acrossSeam], site, 2048)
  expect(kept).toEqual([beside, far])
  expect(kept[0]).toBe(beside)
  // A deck on terraces keeps a wider footing clear: one tread more for each lift past the first.
  expect(archFootprintRadiusFor(3.9, false)).toBe(ARCH_FOOTPRINT_RADIUS)
  expect(archFootprintRadiusFor(4.82, false)).toBe(ARCH_FOOTPRINT_RADIUS + 4)
  expect(archFootprintRadiusFor(5, true)).toBe(ARCH_FOOTPRINT_RADIUS)
})
