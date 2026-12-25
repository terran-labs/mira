/**
 * What a base says of its own size (#542). Boulders keep outside its footprint, and a flying bot's
 * route clears its declared top, so a base that is wider or taller than it says gets a rock under a
 * deck, or a jet through a blade.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { featured } from '../../src/world/architecture/featuredBase'
import { BASE_ARCHETYPE_IDS, DESERT_SANCTUARY_IDS } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { buildTropicHarbour } from '../../src/world/architecture/tropicHarbour'
import { HARBOUR_SCALES } from '../../src/world/architecture/harbourSite'

const designs = RECIPE_IDS.flatMap(biome => {
  const design = featured[biome]
  return design === 'arrival-court' ? [] : [[biome, design] as const]
})

const tallest = (...built: Parameters<typeof buildSpaceBaseGeometry>) => {
  let high = 0
  for (const { positions } of Object.values(buildSpaceBaseGeometry(...built).meshes)) for (let i = 1; i < positions.length; i += 3) high = Math.max(high, positions[i])
  return high
}

describe('a base knows its own size', () => {
  it.each(designs)('is no taller than it says on %s (%s)', (biome, design) => {
    for (const seed of [1, 7, 42]) {
      const { plan, detail } = gardenDesign(biome, withSpaceBaseDistrict(generateWorldSpaceBase(design, 0, seed), design, () => 0))
      const high = tallest(plan, 1, false, undefined, detail)
      const said = spaceBaseTop({ y: 0, plan })
      expect(said, `seed ${seed}: ${high.toFixed(1)} m tall`).toBeGreaterThanOrEqual(high)
      expect(said, `seed ${seed}: ${high.toFixed(1)} m tall`).toBeLessThan(high * 1.5 + 8)
    }
  })

  it.each([...BASE_ARCHETYPE_IDS, ...DESERT_SANCTUARY_IDS])('is no taller than the height given for an older station, as a %s', id => {
    for (let seed = 1; seed <= 12; seed++) expect(tallest(generateWorldSpaceBase(id, 0, seed), 2, false), `seed ${seed}`).toBeLessThan(spaceBaseTop({ y: 0 }))
  })

  it('stands inside its footprint on Tropic, at every size of crescent', () => {
    for (let seed = 1; seed <= 20; seed++) for (const scale of HARBOUR_SCALES) {
      const plan = buildTropicHarbour(seed, scale)
      for (const p of plan.primitives) if (p.kind === 'deck' || p.kind === 'dome') {
        expect(Math.hypot(p.x, p.z) + p.radius, `seed ${seed} size ${scale} ${p.kind}`).toBeLessThanOrEqual(plan.footprintRadius)
      }
    }
  })
})
