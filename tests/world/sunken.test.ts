import { describe, expect, it } from 'vitest'
import {
  SUNKEN_BREACH_MIN, SUNKEN_HEADROOM, SUNKEN_KIND, SUNKEN_KIND_COUNT, SUNKEN_KIND_HEIGHT, SUNKEN_KIND_RADIUS,
  biomeSunkenKinds, buildSunkenLayout, buildSunkenShape, sunkenGateForceAt,
} from '../../src/world/terrain/sunkenStructures'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { expectSolid, printOf } from './solidChecks'

const SEEDS = [1, 12345, 0x9e3779b1, 4242424242, 77, 2026]

describe('sunken structures on ocean beds (issue #145)', () => {
  it('builds every design, on every seed, as closed outward-facing solids with colliders', () => {
    // Bugs this catches: a hull drawn inside-out or open, a wreck with nothing to collide
    // with, and one that stands taller or wider than the room placement leaves for it.
    for (let kind = 0; kind < SUNKEN_KIND_COUNT; kind++) {
      for (const seed of SEEDS) {
        const shape = buildSunkenShape({ kind, seed, look: 3, breaching: kind === SUNKEN_KIND.beacon })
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

  it('shapes each wreck from its seed and adapts alien ring gates to the planet biome', () => {
    for (let kind = 0; kind < SUNKEN_KIND_COUNT; kind++) {
      const prints = SEEDS.map(seed => printOf(buildSunkenShape({ kind, seed, look: 3 })))
      expect(new Set(prints).size, `kind ${kind} varies with the seed`).toBe(SEEDS.length)
      expect(printOf(buildSunkenShape({ kind, seed: SEEDS[3], look: 3 })), `kind ${kind} repeats`).toBe(prints[3])
    }
    const volcanicGate = buildSunkenShape({ kind: SUNKEN_KIND.ringGate, seed: 77, look: 0 })
    const alpineGate = buildSunkenShape({ kind: SUNKEN_KIND.ringGate, seed: 77, look: 2 })
    let diff = 0
    for (let i = 0; i < volcanicGate.color.length; i++) diff = Math.max(diff, Math.abs(volcanicGate.color[i] - alpineGate.color[i]))
    expect(diff, 'alien ring gate colors adapt to biome look').toBeGreaterThan(0.05)
  })

  it('lays one breaching coastal landmark plus biome-curated wrecks per ocean world, and none on dry ones', () => {
    // Bugs this catches: missing coastal surface landmark, deep wrecks breaching surface,
    // two sites piled on each other, unstable placement, and reef growing through a hull.
    const seenAcrossBiomes = new Set<number>()
    for (const [planet, seed] of [['archipelago', 17], ['alpine', 4], ['swamp', 9]] as const) {
      applyPlanet(planet, seed)
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const sites = buildSunkenLayout(data, 0)
      const where = `${planet} seed ${seed}`
      const expectedKinds = new Set(biomeSunkenKinds(Math.round(data.settings.look)))
      expect(sites.length, where).toBeGreaterThanOrEqual(5)
      const foundKinds = new Set(sites.map(s => s.kind))
      for (const k of expectedKinds) expect(foundKinds.has(k), `${where} includes biome structure ${k}`).toBe(true)
      for (const k of foundKinds) seenAcrossBiomes.add(k)
      expect(buildSunkenLayout(data, 0), where).toEqual(sites)
      const breaching = sites.filter(s => s.breaching)
      expect(breaching.length, `${where}: exactly one breaching coastal landmark`).toBe(1)

      sites.forEach((s, i) => {
        expect([s.x, s.y, s.z, s.dirX, s.dirZ, s.scale, s.radius].every(Number.isFinite), where).toBe(true)
        expect(s.y, where).toBeCloseTo(sampler.heightAt(s.x, s.z), 5)
        if (s.breaching) {
          expect(-s.y, `${where} breaching site ${i} base submerged`).toBeGreaterThanOrEqual(6)
          expect(s.y + SUNKEN_KIND_HEIGHT[s.kind] * s.scale, `${where} breaching site ${i} breaks sea`).toBeGreaterThanOrEqual(SUNKEN_BREACH_MIN)
        } else {
          expect(-s.y, `${where} site ${i} keeps its top under the sea`).toBeGreaterThanOrEqual(SUNKEN_KIND_HEIGHT[s.kind] * s.scale + SUNKEN_HEADROOM - 1e-6)
        }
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
    expect(seenAcrossBiomes.size, 'all 7 sunken structure designs appear across ocean biomes').toBe(SUNKEN_KIND_COUNT)
    applyPlanet('moon', 3)
    expect(buildSunkenLayout(sharedTerrain(3, currentTerrainSettings()), 0)).toEqual([])
    applyPlanet('volcanic', 1)
  })

  it('applies a gentle bi-directional physics push inside alien ring gates and zero outside or on lava/dry worlds', () => {
    applyPlanet('archipelago', 17)
    const data = sharedTerrain(17, currentTerrainSettings())
    const sites = buildSunkenLayout(data, 0)
    const gate = sites.find(s => s.kind === SUNKEN_KIND.ringGate)
    expect(gate).toBeDefined()
    const cy = gate!.y + 4.6 * gate!.scale

    const out = { x: 0, y: 0, z: 0 }
    // Stationary driver gets gentle baseline current + buoyant lift.
    expect(sunkenGateForceAt(data, 0, 1, 2.5, gate!.x, cy, gate!.z, out, 0, 0, 1)).toBe(true)
    expect([out.x, out.y, out.z].every(Number.isFinite)).toBe(true)
    expect(out.x * gate!.dirX + out.z * gate!.dirZ).toBeGreaterThan(0.5)
    expect(out.y).toBeGreaterThan(0.2)

    // Driving along +dir boosts +dir; driving along -dir boosts -dir.
    const fwd = { x: 0, y: 0, z: 0 }
    sunkenGateForceAt(data, 0, 1, 2.5, gate!.x, cy, gate!.z, fwd, gate!.dirX * 10, gate!.dirZ * 10, 1)
    expect(fwd.x * gate!.dirX + fwd.z * gate!.dirZ).toBeGreaterThan(out.x * gate!.dirX + out.z * gate!.dirZ)

    const rev = { x: 0, y: 0, z: 0 }
    sunkenGateForceAt(data, 0, 1, 2.5, gate!.x, cy, gate!.z, rev, -gate!.dirX * 10, -gate!.dirZ * 10, 1)
    expect(rev.x * gate!.dirX + rev.z * gate!.dirZ).toBeLessThan(-1)

    // Disabled / outside / lava sea apply zero force.
    const zero = { x: 0, y: 0, z: 0 }
    expect(sunkenGateForceAt(data, 0, 1, 2.5, gate!.x, cy, gate!.z, zero, 5, 5, 0)).toBe(false)
    expect(sunkenGateForceAt(data, 0, 1, 2.5, gate!.x + 80, cy, gate!.z, zero, 5, 5, 1)).toBe(false)
    expect(sunkenGateForceAt(data, 0, 0, 2.5, gate!.x, cy, gate!.z, zero, 5, 5, 1)).toBe(false)
    expect(zero).toEqual({ x: 0, y: 0, z: 0 })

    applyPlanet('moon', 3)
    expect(sunkenGateForceAt(sharedTerrain(3, currentTerrainSettings()), 0, 1, 2.5, 0, 0, 0, zero, 5, 5, 1)).toBe(false)
    applyPlanet('volcanic', 1)
  })
})
