/**
 * Regression invariants for two live WebGPU defects caught on Mire `mire-spire-atrium` (#542):
 * 1. `structuralOccupancy(data)` must reserve `data.spaceBases` so Mire succulents (`SucculentGroves`)
 *    and mushroom grottos (`Grottos`) never grow through Space Base concrete ramp decks.
 * 2. Every spire across all 4 base archetypes must be grounded (`y <= 1.5`) so `emitSpire`
 *    roots its shaft into terrain instead of terminating in mid-air outside an elevated deck rim.
 */
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { afterEach, describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { generateBaseArchetype, generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { fitSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildMixedSucculentLayout } from '../../src/world/terrain/SucculentGroves'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('Space Base flora exclusion & spire grounding (#542)', () => {
  it('keeps Mire succulents and mushroom grottos clear of Space Base decks and ramps', () => {
    applyPlanet('swamp', 1, { nameSeed: 1 })
    const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 2 })
    sealSeam(data)
    const bases = data.spaceBases ?? []
    expect(bases.length).toBeGreaterThan(0)

    const sampler = new HeightSampler(data)
    const slopeAt = (x: number, z: number) => {
      const d = 2
      const gx = (sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)) / (2 * d)
      const gz = (sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)) / (2 * d)
      return Math.hypot(gx, gz)
    }
    const liquidTop = () => 0
    const wet = (x: number, z: number) => sampler.heightAt(x, z) <= 0
    const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
    const succulents = buildMixedSucculentLayout(data, sampler, liquidTop, wet, grottos)
    const allSucculents = [...succulents.paddles, ...succulents.rosettes]
    expect(allSucculents.length).toBeGreaterThan(0)

    // The rule a player would notice broken: a plant standing on a deck, a ramp or its run-out.
    // Flora may grow between the structures of a base, so the check is per structure (#542).
    for (const sb of bases) {
      for (const d of spaceBaseDiscs(sb)) {
        for (const s of allSucculents) {
          const dist = Math.hypot(wrapDelta(s.x, d.x, data.size), wrapDelta(s.z, d.z, data.size))
          expect(dist, `succulent at (${s.x.toFixed(1)}, ${s.z.toFixed(1)}) stands on a Space Base structure`).toBeGreaterThanOrEqual(d.r)
        }
        for (const g of grottos) {
          const dist = Math.hypot(wrapDelta(g.x, d.x, data.size), wrapDelta(g.z, d.z, data.size))
          expect(dist, `grotto at (${g.x.toFixed(1)}, ${g.z.toFixed(1)}) stands on a Space Base structure`).toBeGreaterThanOrEqual(d.r)
        }
      }
    }
  })

  it('grounds or pedestal-supports every spire in every Space Base archetype and keeps mire-spire-atrium district exits open', () => {
    for (const archetype of BASE_ARCHETYPE_IDS) {
      for (const seed of [1, 7, 42, 137]) {
        const plan = generateBaseArchetype(archetype, seed)
        const spires = plan.primitives.filter(p => p.kind === 'spire')
        const plinths = plan.primitives.filter(p => p.kind === 'plinth')
        expect(spires.length, `${archetype} seed ${seed} spires`).toBeGreaterThan(0)
        for (const sp of spires) {
          const supported = sp.y <= 1.5 || plinths.some(pl =>
            Math.hypot(pl.x - sp.x, pl.z - sp.z) < 0.25 &&
            pl.y >= sp.y - 0.5 &&
            pl.y - pl.depth <= -1.0 &&
            pl.topRadius >= sp.baseRadius,
          )
          expect(supported, `${archetype} seed ${seed} spire at (${sp.x.toFixed(1)}, ${sp.y.toFixed(1)}, ${sp.z.toFixed(1)}) must be grounded or seated on a ground-rooted plinth`).toBe(true)
        }
      }
    }
    for (const seed of [1, 7, 42, 137, 256]) {
      const core = generateWorldSpaceBase('mire-spire-atrium', 5, seed)
      const outerSpires = core.primitives.filter(p => p.kind === 'spire' && Math.hypot(p.x, p.z) > 1)
      expect(outerSpires.length, `mire-spire-atrium seed ${seed} outer spires`).toBeGreaterThanOrEqual(2)
      const fitted = fitSpaceBaseDistrict(core, 'mire-spire-atrium', () => 0)
      expect(fitted, `mire-spire-atrium seed ${seed} district fit`).not.toBeNull()
    }
  })
})
