/**
 * No two kinds of plant cut through each other (issue 1016). UNRUN as committed: written while a
 * release held the machines.
 *
 * The bug this catches: the owner's picture of 24 December 2026, a giant mushroom's cap passing
 * into a Cathedral Fig and a Sunscroll's trunk rising through the same fig's crown.
 *
 * No size is typed below. Rooms come from the generators through plantSpace.ts and the tolerances
 * from its constants. The second test holds the other half of the rule: a plant that survives is
 * exactly where the layout put it.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { buildGrottoLayout, type GrottoSite } from '../../src/world/terrain/Grottos'
import { GROTTO_SPECIES } from '../../src/world/terrain/grottoSpecies'
import type { TerrainData } from '../../src/world/terrain/generate'
import { canopySpace } from '../../src/world/terrain/plantOrder'
import {
  CROWN_ENTRY, CROWN_SHARE, PlantSpace, SLIDE_MAX, mushroomStack, plantStack, profileFrom, seat, stacksClash, type PlantStack,
} from '../../src/world/terrain/plantSpace'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildTropicFloraLayout, tropicCanopyStack } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const WORLD = 1024
const SEEDS = [42, 751482] as const

/** A square column of vertices: a trunk or a crown of half width `r` between heights y0 and y1. */
function column(r: number, y0: number, y1: number): number[] {
  const out: number[] = []
  for (const y of [y0, y1]) for (const [x, z] of [[r, 0], [-r, 0], [0, r], [0, -r]]) out.push(x, y, z)
  return out
}
const at = (x: number, z: number) => ({ x, y: 0, z, yaw: 0, girth: 1, height: 1 })

describe('a plant\'s room (plantSpace.ts)', () => {
  // A pole 0.5 m thick and 4 m tall, and a tree with a bare trunk below a crown 3 m in radius from 6 m up.
  const pole = profileFrom('test:pole', column(0.5, 0, 4), { height: 4, struts: [{ role: 'trunk', points: Float32Array.from([0, 0, 0, 0.5, 0, 4, 0, 0.5]) }] })
  const tree = profileFrom('test:tree', [...column(0.4, 0, 12), ...column(3, 6.5, 11.5)], { height: 12, struts: [{ role: 'trunk', points: Float32Array.from([0, 0, 0, 0.4, 0, 12, 0, 0.4]) }] })

  it('lets a short plant stand under a tall crown, and stops trunk meeting trunk', () => {
    const t = plantStack(tree, 'tree', at(0, 0))
    // 2 m from the trunk: inside the crown's radius, but the crown starts above the pole's top.
    expect(stacksClash(plantStack(pole, 'pole', at(2, 0)), t, WORLD)).toBe(false)
    // Trunks overlapping at the ground.
    expect(stacksClash(plantStack(pole, 'pole', at(0.6, 0)), t, WORLD)).toBe(true)
  })

  it('stops a hard part entering another kind\'s crown beyond the tolerance, and lets crowns touch', () => {
    const t = plantStack(tree, 'tree', at(0, 0))
    const tall = profileFrom('test:tall', column(0.5, 0, 10), { height: 10, struts: [{ role: 'trunk', points: Float32Array.from([0, 0, 0, 0.5, 0, 10, 0, 0.5]) }] })
    const crown = t.discs[t.discs.length - 2]
    // A tall pole well inside the crown clashes; one whose side only brushes the crown does not.
    expect(stacksClash(plantStack(tall, 'tall', at(crown - 1, 0)), t, WORLD)).toBe(true)
    expect(stacksClash(plantStack(tall, 'tall', at(crown + 0.5 - CROWN_ENTRY * 0.5, 0)), t, WORLD)).toBe(false)
    // Two crowns: a shallow overlap stands, a deep one does not.
    const other = plantStack(tree, 'other tree', at(2 * crown - CROWN_SHARE * crown * 0.5, 0))
    expect(stacksClash(other, t, WORLD)).toBe(false)
    expect(stacksClash(plantStack(tree, 'other tree', at(crown, 0)), t, WORLD)).toBe(true)
  })

  it('never sets one family against itself, and sees across the world\'s seam', () => {
    const a = plantStack(pole, 'pole', at(WORLD / 2 - 0.2, 0))
    expect(stacksClash(a, plantStack(pole, 'pole', at(-WORLD / 2 + 0.2, 0)), WORLD)).toBe(false)
    const space = new PlantSpace(WORLD)
    space.stand(a)
    expect(space.mayStand(plantStack(pole, 'other', at(-WORLD / 2 + 0.2, 0)))).toBe(false)
    expect(space.mayStand(plantStack(pole, 'other', at(-WORLD / 2 + 3, 0)))).toBe(true)
  })

  it('slides a clashing plant straight away until it stands clear, and drops it where it may not go', () => {
    const space = new PlantSpace(WORLD)
    space.stand(plantStack(pole, 'pole', at(0, 0)))
    const stackOf = (p: { x: number; z: number }) => plantStack(pole, 'other', at(p.x, p.z))
    const anywhere = { moved: (_: { x: number; z: number }, x: number, z: number) => ({ x, z }) }
    // 0.6 m east of the standing pole: it slides east, the way it already leans, and no further than the limit.
    const slid = seat(space, { x: 0.6, z: 0 }, stackOf, anywhere)
    expect(slid).not.toBeNull()
    expect(slid!.x).toBeGreaterThan(0.6)
    expect(slid!.z).toBeCloseTo(0, 6)
    expect(slid!.x - 0.6).toBeLessThanOrEqual(SLIDE_MAX + 1e-6)
    expect(space.mayStand(plantStack(pole, 'third', at(slid!.x, 0)))).toBe(false)
    // Ground that refuses every spot: dropped. And with no slide at all: dropped.
    expect(seat(space, { x: -0.6, z: 0 }, stackOf, { moved: () => null })).toBeNull()
    expect(seat(space, { x: -0.6, z: 0 }, stackOf)).toBeNull()
  })
})

interface World { data: TerrainData; canopy: PlantStack[]; mushrooms: PlantStack[]; sites: GrottoSite[] }

function tropic(seed: number, filtered: boolean): World {
  applyPlanet('archipelago', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const normal = { x: 0, y: 1, z: 0 }
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const layout = buildTropicFloraLayout(data, 0, 1, false, { unfiltered: !filtered, canopyOnly: true })
  const sites = buildGrottoLayout(
    data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y, () => 0, (x, z) => height(x, z) < 0, 1, 0, 1,
    filtered ? canopySpace(data, 0) : undefined,
  )
  const mushrooms = sites.flatMap(site => site.plants.map(p =>
    mushroomStack(site.style, p, data.seed, GROTTO_SPECIES[site.species].girth, GROTTO_SPECIES[site.species].tall)))
  return { data, canopy: layout.canopy.map(tropicCanopyStack), mushrooms, sites }
}

describe.each(SEEDS)('Tropic, seed %i', seed => {
  it('has no two kinds of plant cutting through each other', () => {
    const { data, canopy, mushrooms } = tropic(seed, true)
    expect(canopy.length).toBeGreaterThan(0)
    const space = new PlantSpace(data.size)
    const clashes: string[] = []
    for (const stack of [...canopy, ...mushrooms]) {
      const hit = space.clashWith(stack)
      if (hit) clashes.push(`${stack.kind} at ${stack.x.toFixed(1)}, ${stack.z.toFixed(1)} cuts ${hit.kind} at ${hit.x.toFixed(1)}, ${hit.z.toFixed(1)}`)
      space.stand(stack)
    }
    expect(clashes).toEqual([])
  })

  it('leaves every plant where the layout put it or within the slide of it, and every grotto standing', () => {
    const before = tropic(seed, false), after = tropic(seed, true)
    const key = (s: PlantStack) => `${s.kind} ${s.x} ${s.z}`
    const size = before.data.size
    const wasAt = new Set(before.canopy.map(key))
    expect(after.canopy.length).toBeLessThanOrEqual(before.canopy.length)
    for (const stack of after.canopy) {
      if (wasAt.has(key(stack))) continue
      // A tree that moved: one of its kind was planted within the slide's reach of where it stands.
      const near = before.canopy.some(p => p.kind === stack.kind && wrapDistance(p.x, p.z, stack.x, stack.z, size) <= SLIDE_MAX + 1e-6)
      expect(near, key(stack)).toBe(true)
    }
    // A mushroom may slide anywhere inside its own stand, and no further out than the stand was planted.
    for (let i = 0; i < after.sites.length; i++) {
      const site = before.sites[i]
      const reach = Math.max(...site.plants.map(p => wrapDistance(p.x, p.z, site.x, site.z, size)))
      expect(after.sites[i].plants.length).toBeLessThanOrEqual(site.plants.length)
      for (const p of after.sites[i].plants) expect(wrapDistance(p.x, p.z, site.x, site.z, size)).toBeLessThanOrEqual(reach + 1e-6)
    }
    // Every grotto is still a grotto, with the count it was planted with on record.
    expect(after.sites.length).toBe(before.sites.length)
    for (let i = 0; i < after.sites.length; i++) expect(after.sites[i].planned).toBe(before.sites[i].plants.length)
  })
})
