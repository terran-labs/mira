/**
 * No two kinds of plant cut through each other (issue 1016).
 *
 * The bug this catches: the owner's picture of 24 December 2026, a giant mushroom's cap passing
 * into a Cathedral Fig and a Sunscroll's trunk rising through the same fig's crown.
 *
 * No size is typed below. Rooms come from the generators through plantSpace.ts and the tolerances
 * from its constants. The second test holds the other half of the rule: a plant with no clash
 * stays exactly where the layout put it.
 */
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { glacialGroves } from '../../shared/previewParams'
import { glacialFloraPlanSteps, glacialPlantStack, planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { applyPlanet } from '../../src/world/planets'
import { plantGround, plantGrottos } from '../../tools/lib/plantGround'
import { reserveMushrooms } from '../../src/world/terrain/plantOrder'
import { firePlantStack } from '../../src/world/terrain/fireFlora/layout'
import { firePlantSites } from './firePlants'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { buildGrottoLayout, type GrottoSite } from '../../src/world/terrain/Grottos'
import { GROTTO_SPECIES } from '../../src/world/terrain/grottoSpecies'
import type { TerrainData } from '../../src/world/terrain/generate'
import {
  CROWN_ENTRY, CROWN_SHARE, PlantSpace, SLIDE_MAX, mushroomStack, plantStack, profileFrom, roomsCut, seat, seatFamily, seatInOrder, stacksClash, type PlantStack,
} from '../../src/world/terrain/plantSpace'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildTropicFloraLayout, tropicCanopyStack } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

const WORLD = 1024
const SEEDS = [8526, 751482] as const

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

  it('only tries a seeded fallback when a chime has no room along the three ordinary turns', () => {
    const space = new PlantSpace(WORLD)
    space.stand(plantStack(pole, 'tree', at(0, 0)))
    const chime = at(.6, 0)
    const stack = (p: typeof chime) => plantStack(pole, 'chime', p)
    const moved = (p: typeof chime, x: number, z: number) => x < -1 ? { ...p, x, z } : null
    expect(seat(space, chime, stack, { moved })).toBeNull()
    const kept = seat(space, chime, stack, { moved, fallbackHeading: p => p.yaw })
    expect(kept).not.toBeNull()
    expect(Math.hypot(kept!.x - chime.x, kept!.z)).toBeLessThanOrEqual(SLIDE_MAX)
    expect(stacksClash(stack(kept!), plantStack(pole, 'tree', at(0, 0)), WORLD)).toBe(false)
  })

  it('keeps the original place of a clear neighbour planted after the clashing pair', () => {
    const plants = [{ kind: 'tree', x: 0, z: 0 }, { kind: 'fern', x: .6, z: 0 }, { kind: 'flower', x: 1.8, z: 0 }]
    const stack = (p: typeof plants[number]) => plantStack(pole, p.kind, at(p.x, p.z))
    const kept = seatInOrder(plants, ['tree', 'fern', 'flower'], p => p.kind, stack,
      new PlantSpace(WORLD), { moved: (p, x, z) => ({ ...p, x, z }) })
    expect(kept).toHaveLength(3)
    expect(kept[2]).toBe(plants[2])
    expect(stacksClash(stack(kept[1]), stack(kept[2]), WORLD)).toBe(false)
  })

  it('finds a nearby opening behind the mushroom before a distant one ahead', () => {
    const space = new PlantSpace(WORLD)
    space.stand(plantStack(pole, 'tree', at(0, 0)))
    const placed = seatFamily([{ x: 0.8, z: 0 }], space, p => plantStack(pole, 'mushroom', at(p.x, p.z)),
      (_, x, z) => z > 0.9 || x > 3 ? { x, z } : null, () => false)
    expect(placed).toHaveLength(1)
    expect(Math.hypot(placed[0].x - 0.8, placed[0].z)).toBeCloseTo(1)
  })

  it('never slides a mushroom into a neighbour\'s cap it was clear of, unless that is the only way to stand', () => {
    // A made-up stand: caps 2 m in radius above thin stems, beside a tree trunk 1 m in radius at the origin.
    const cap = profileFrom('test:cap', [...column(0.3, 0, 2), ...column(2, 2, 3)], { height: 3, struts: [
      { role: 'trunk', points: Float32Array.from([0, 0, 0, 0.3, 0, 2, 0, 0.3]) },
      { role: 'stem', points: Float32Array.from([0, 2.01, 0, 2, 0, 3, 0, 2]) },
    ] })
    const trunk = profileFrom('test:trunk', column(1, 0, 6), { height: 6, struts: [{ role: 'trunk', points: Float32Array.from([0, 0, 0, 1, 0, 6, 0, 1]) }] })
    type M = { x: number; z: number }
    const stackOf = (p: M) => plantStack(cap, 'mushroom', at(p.x, p.z))
    const space = new PlantSpace(WORLD)
    space.stand(plantStack(trunk, 'tree', at(0, 0)))
    const anywhere = (_: M, x: number, z: number): M => ({ x, z })
    const stems = (_: M, x: number, z: number, other: M) => Math.hypot(other.x - x, other.z - z) < 1
    const first: M = { x: 1.5, z: 0 }

    // A neighbour off to one side: straight away from the trunk would put cap into cap, a turn does not.
    const aside: M = { x: 5, z: -2.6 }
    expect(roomsCut(stackOf(first), stackOf(aside), WORLD)).toBe(false)
    const turned = seatFamily([first, aside], space, stackOf, anywhere, stems)
    expect(turned.length).toBe(2)
    expect(turned[1]).toBe(aside)
    expect(space.mayStand(stackOf(turned[0]))).toBe(true)
    expect(roomsCut(stackOf(turned[0]), stackOf(aside), WORLD)).toBe(false)

    // A neighbour dead ahead: no spot clears both, so it stands by the stems' distance and is not dropped.
    const ahead: M = { x: 6.5, z: 0 }
    const kept = seatFamily([first, ahead], space, stackOf, anywhere, stems)
    expect(kept.length).toBe(2)
    expect(space.mayStand(stackOf(kept[0]))).toBe(true)

    // Caps that overlap as planted stay as they are: nothing here touches the tree.
    const pair: M[] = [{ x: 20, z: 0 }, { x: 22, z: 0 }]
    expect(seatFamily(pair, space, stackOf, anywhere, stems)).toEqual(pair)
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
  const space = filtered ? new PlantSpace(data.size) : undefined
  const layout = buildTropicFloraLayout(data, 0, 1, false, { unfiltered: !filtered, canopyOnly: true, space })
  const sites = buildGrottoLayout(
    data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y, () => 0, (x, z) => height(x, z) < 0, 1, 0, 1,
    space,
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
    const original = new PlantSpace(size)
    for (const stack of [...before.canopy, ...before.mushrooms]) original.stand(stack)
    const remaining = new Set([...after.canopy, ...after.mushrooms].map(key))
    for (const stack of [...before.canopy, ...before.mushrooms]) {
      if (!remaining.has(key(stack))) expect(original.clashWith(stack), key(stack)).toBeDefined()
    }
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

it('keeps Fire free of woodland mushroom grottos (#1296) and keeps Fire plants clear of each other', () => {
  const seed = canonicalSeed('volcanic')
  applyPlanet('volcanic', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data), space = new PlantSpace(data.size)
  const sites = plantGrottos(sampler, plantGround(sampler, seaLevel()).liquid)
  // Biome Canon P1 #3 (#1296): woodland mushroom stands are excluded from Fire (volcanic).
  expect(sites).toEqual([])
  reserveMushrooms(space, sites, data.seed)
  for (const plant of firePlantSites(sampler, seaLevel())) {
    const room = firePlantStack(plant)
    expect(space.clashWith(room)).toBeUndefined()
    space.stand(room)
  }
})

describe('one Glacial planting for both the animals and the drawing', () => {
  it('keeps the same clear sites if a room changes the grove switch while the planner is paused', () => {
    const old = glacialGroves.value
    try {
      applyPlanet('ice', 526290)
      snapSeaLevel()
      const data = sharedTerrain(526290, currentTerrainSettings(), { sealed: true })
      const sampler = new HeightSampler(data)
      const grottos = plantGrottos(sampler, plantGround(sampler, seaLevel()).liquid)
      expect(grottos.length).toBeGreaterThan(0)
      for (const mode of [0, 1]) {
        params.set(glacialGroves.def.id, mode)
        const all = planGlacialFlora(sampler, { grottos })
        const pieces = glacialFloraPlanSteps(sampler, { grottos })
        let result = pieces.next()
        params.set(glacialGroves.def.id, 1 - mode)
        while (!result.done) result = pieces.next()
        expect(result.value).toEqual(all)
        const space = new PlantSpace(data.size)
        reserveMushrooms(space, grottos, data.seed)
        for (const site of all) {
          const room = glacialPlantStack(site)
          expect(space.clashWith(room)).toBeUndefined()
          space.stand(room)
        }
      }
    } finally {
      params.set(glacialGroves.def.id, old)
    }
  })
})
