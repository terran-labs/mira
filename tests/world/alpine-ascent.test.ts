import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import {
  ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, alpineAscentActive, alpineAscentBranchRoute, alpineAscentRoute,
  alpineValleyActive, sampleAlpineAscentRoute,
} from '../../src/world/terrain/alpineValley'
import { alpineIceLine, terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { materializationPointOf, SPAWN_CLEARANCE } from '../../src/world/terrain/spawn'
import { ROAD_FLAT_HALF, MAX_GRADE } from '../../src/world/terrain/roadConstants'

const alpine = PLANETS.find(planet => planet.id === 'alpine')!
const settings = { ...settingsForRecipe(alpine), alpineAscent: 1, alpineValleyPilot: 0 }

describe('Alpine ascent playtest', () => {
  it('activates only on the opted-in Alpine seed and also activates the valley contract', () => {
    const enabled = { seed: ALPINE_VALLEY_SEED, settings }
    expect(alpineAscentActive(enabled)).toBe(true)
    expect(alpineValleyActive(enabled)).toBe(true)
    expect(alpineAscentActive({ ...enabled, seed: enabled.seed + 1 })).toBe(false)
    expect(alpineAscentActive({ ...enabled, settings: { ...settings, kind: 0 } })).toBe(false)
    expect(alpineAscentActive({ ...enabled, settings: { ...settings, alpineAscent: 0 } })).toBe(false)
  })

  it('seats the player on a dry pad, and connects the stock roads to a reversible snowy turnaround', () => {
    const data = generateTerrain(ALPINE_VALLEY_SEED, settings)
    const region = data.alpineAscent
    expect(region).toBeDefined()
    if (!region) return
    const sampler = new HeightSampler(data)
    const start = sampleAlpineAscentRoute(data, 0)!
    const finish = sampleAlpineAscentRoute(data, region.length)!
    const returnStart = sampleAlpineAscentRoute(data, 0, true)!
    const returnFinish = sampleAlpineAscentRoute(data, region.length, true)!
    const arrival = materializationPointOf(sampler)
    expect(start).toMatchObject(ALPINE_VALLEY_START)
    expect(arrival).toMatchObject({ x: start.x, z: start.z, heading: start.heading })
    expect(arrival.y).toBeCloseTo(sampler.heightAt(start.x, start.z) + SPAWN_CLEARANCE)
    expect(returnStart).toMatchObject({ x: finish.x, z: finish.z })
    expect(returnFinish).toMatchObject({ x: start.x, z: start.z })
    expect(Math.cos(returnStart.heading - finish.heading)).toBeCloseTo(-1)
    expect(alpineAscentRoute(data, true)).toEqual([...alpineAscentRoute(data)].reverse())
    expect(finish.y).toBeGreaterThan(terrainSnowHeight(data))
    expect(region.crest.turnRadius).toBeGreaterThan(ROAD_FLAT_HALF)

    for (let i = 1; i < region.road.points.length; i++) {
      const a = region.road.points[i - 1], b = region.road.points[i]
      const dist = Math.hypot(b.x - a.x, b.z - a.z)
      expect(Math.abs(b.y - a.y) / dist).toBeLessThanOrEqual(MAX_GRADE)
      expect(lavaSurfaceAt(data.lava, b.x, b.z, -Infinity)).toBeLessThan(sampler.heightAt(b.x, b.z))
    }
    for (let i = 0; i < 8; i++) {
      const theta = i * Math.PI / 4
      const x = start.x + 6.8 * Math.cos(theta), z = start.z + 6.8 * Math.sin(theta)
      expect(lavaSurfaceAt(data.lava, x, z, -Infinity)).toBeLessThan(sampler.heightAt(x, z))
      expect(Math.abs(sampler.heightAt(x, z) - start.y)).toBeLessThan(.15)
    }

    const lake = region.lake
    expect(lake).not.toBeNull()
    if (lake) {
      expect(data.lava.pools).toContain(lake)
      expect(lavaSurfaceAt(data.lava, lake.x, lake.z, -Infinity)).toBe(lake.surface)
      expect(lake.surface).toBeGreaterThan(sampler.heightAt(lake.x, lake.z))
      expect(lake.surface).toBeLessThan(alpineIceLine(data))
    }

    expect(region.branches.map(branch => branch.id)).toEqual(['shoulder', 'spine'])
    for (const branch of region.branches) {
      const onward = alpineAscentBranchRoute(data, branch.id)
      const wayBack = alpineAscentBranchRoute(data, branch.id, true)
      expect(onward[0]).toMatchObject({ x: finish.x, z: finish.z })
      expect(branch.junctionStation).toBe(region.length)
      expect(wayBack).toEqual([...onward].reverse())
      expect(wayBack[0]).toMatchObject({ x: branch.turnaround.x, z: branch.turnaround.z })
      expect(branch.turnaround.turnRadius).toBeGreaterThan(ROAD_FLAT_HALF)
      expect(branch.turnaround.y).toBeGreaterThan(terrainSnowHeight(data))
      for (let i = 1; i < onward.length; i++) {
        const a = onward[i - 1], b = onward[i]
        expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThan(data.cell * 1.5)
        expect(Number.isFinite(b.y)).toBe(true)
        expect(sampler.heightAt(b.x, b.z)).toBeGreaterThan(lavaSurfaceAt(data.lava, b.x, b.z, -Infinity))
      }
    }
  })
})
