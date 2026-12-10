import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { alpineConiferForm, alpineTreeStudyDensity } from '../../src/world/terrain/alpineConifers'
import { ALPINE_VALLEY_SEED } from '../../src/world/terrain/alpineValley'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'

describe('isolated Alpine conifer study', () => {
  const alpine = PLANETS.find(({ id }) => id === 'alpine')!
  const settings = { ...settingsForRecipe(alpine), alpineValleyPilot: 1, alpineGranite: 1 }

  it('preserves the bare pilot and provides a denser conifer workload on request', () => {
    const bare = generateTerrain(ALPINE_VALLEY_SEED, settings)
    expect(alpineTreeStudyDensity(bare)).toBe(0)
    expect(bare.trees).toHaveLength(0)
    const sparse = generateTerrain(ALPINE_VALLEY_SEED, { ...settings, alpineTreeStudy: 1 })
    const dense = generateTerrain(ALPINE_VALLEY_SEED, { ...settings, alpineTreeStudy: 2 })
    expect(sparse.trees.length).toBeGreaterThan(0)
    expect(dense.trees.length).toBeGreaterThan(sparse.trees.length)
    const forms = new Set<string>()
    for (let i = 0; i < dense.trees.length; i += TREE_STRIDE) {
      expect(dense.trees[i + 4]).toBe(SPECIES.conifer)
      forms.add(alpineConiferForm(dense.trees[i], dense.trees[i + 1], dense.trees[i + 2], dense.layout.summitHeight * 0.3))
    }
    expect(forms).toEqual(new Set(['sheltered', 'wind-shaped', 'treeline']))
  })
})
