import { describe, expect, it } from 'vitest'
import {
  SUNKEN_HEADROOM, SUNKEN_KIND_COUNT, SUNKEN_KIND_HEIGHT, SUNKEN_KIND_RADIUS, buildSunkenLayout, buildSunkenShape,
} from '../../src/world/terrain/sunkenStructures'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { expectSolid, printOf } from './solidChecks'

const SEEDS = [1, 12345, 0x9e3779b1, 4242424242, 77, 2026]

describe('sunken structures on ocean beds (issue #145 prototype)', () => {
  it('builds every design, on every seed, as closed outward-facing solids with colliders', () => {
    // Bugs this catches: a hull drawn inside-out or open, a wreck with nothing to collide
    // with, and one that stands taller or wider than the room placement leaves for it.
    for (let kind = 0; kind < SUNKEN_KIND_COUNT; kind++) {
      for (const seed of SEEDS) {
        const shape = buildSunkenShape({ kind, seed })
        const where = `sunken kind ${kind} seed ${seed}`
        expectSolid(shape, where)
        expect(shape.hulls.length, where).toBeGreaterThan(4)
        expect(shape.top, where).toBeLessThanOrEqual(SUNKEN_KIND_HEIGHT[kind])
        let reach = 0
        for (let i = 0; i < shape.position.length; i += 3) reach = Math.max(reach, Math.hypot(shape.position[i], shape.position[i + 2]))
        expect(reach, where).toBeLessThanOrEqual(SUNKEN_KIND_RADIUS[kind])
      }
    }
  })

  it('shapes each wreck from its seed, and the same seed always gives the same wreck', () => {
    for (let kind = 0; kind < SUNKEN_KIND_COUNT; kind++) {
      const prints = SEEDS.map(seed => printOf(buildSunkenShape({ kind, seed })))
      expect(new Set(prints).size, `kind ${kind} varies with the seed`).toBe(SEEDS.length)
      expect(printOf(buildSunkenShape({ kind, seed: SEEDS[3] })), `kind ${kind} repeats`).toBe(prints[3])
    }
  })

  it('lays one of each design under water on ocean worlds, apart from each other, and none on dry ones', () => {
    // Bugs this catches: a wreck breaching the surface or on land, two piled on each other,
    // a site that moves between two builds of one world, and reef growing through a hull.
    for (const [planet, seed] of [['archipelago', 17], ['alpine', 4], ['swamp', 9]] as const) {
      applyPlanet(planet, seed)
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const sites = buildSunkenLayout(data, 0)
      const where = `${planet} seed ${seed}`
      expect(sites.length, where).toBeGreaterThanOrEqual(SUNKEN_KIND_COUNT)
      expect(new Set(sites.map(s => s.kind)).size, where).toBe(SUNKEN_KIND_COUNT)
      expect(buildSunkenLayout(data, 0), where).toEqual(sites)
      sites.forEach((s, i) => {
        expect([s.x, s.y, s.z, s.dirX, s.dirZ, s.scale, s.radius].every(Number.isFinite), where).toBe(true)
        expect(s.y, where).toBeCloseTo(sampler.heightAt(s.x, s.z), 5)
        expect(-s.y, `${where} site ${i} keeps its top under the sea`).toBeGreaterThanOrEqual(SUNKEN_KIND_HEIGHT[s.kind] * s.scale + SUNKEN_HEADROOM - 1e-6)
        expect(Math.hypot(s.dirX, s.dirZ), where).toBeCloseTo(1, 6)
        for (const o of sites.slice(i + 1)) {
          expect(Math.hypot(wrapDelta(s.x, o.x, data.size), wrapDelta(s.z, o.z, data.size)), where).toBeGreaterThan(s.radius + o.radius)
        }
      })
      const reef = buildBenthicLayout(data, 0, 1).instances
      for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
        for (const s of sites) {
          expect(Math.hypot(wrapDelta(reef[i], s.x, data.size), wrapDelta(reef[i + 2], s.z, data.size)), where).toBeGreaterThanOrEqual(s.radius)
        }
      }
    }
    applyPlanet('moon', 3)
    expect(buildSunkenLayout(sharedTerrain(3, currentTerrainSettings()), 0)).toEqual([])
    applyPlanet('volcanic', 1)
  })
})
