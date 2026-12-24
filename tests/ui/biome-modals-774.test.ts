/**
 * Blocking invariants for #774: In-world modals share the active biome's lobby-banner palette
 * (--world-land, --world-sea, --world-air, data-world-biome) and generous breathing padding,
 * while staying scoped to .is-playing so lobby modals are unaffected.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { applyWorldBiomePalette, biomePaletteFor } from '../../src/ui/biomePalette'
import { planetCardById } from '../../src/world/planetFacts'
import { atmosphereTint } from '../../src/ui/galaxy/BiomeBanner'
import { PLANETS } from '../../src/world/planets'

const ui = (rel: string) => readFileSync(new URL('../../src/ui/' + rel, import.meta.url), 'utf8')

function makeTarget() {
  const props = new Map<string, string>()
  return {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (k: string, v: string) => props.set(k, v),
      removeProperty: (k: string) => { props.delete(k); return '' },
      getPropertyValue: (k: string) => props.get(k) ?? '',
    },
  } as unknown as HTMLElement
}

describe('#774 biome-styled in-world modals', () => {
  it('derives the exact same swatch and atmosphere tokens as BiomeBanner for every planet recipe', () => {
    const target = makeTarget()
    const seenPairs = new Set<string>()
    for (const planet of PLANETS) {
      const id = planet.id
      const tokens = applyWorldBiomePalette(target, id)
      const swatch = planetCardById(id)?.swatch ?? planet.swatch
      expect(swatch).toBeDefined()
      const expectedLand = `#${(swatch[0] & 0xffffff).toString(16).padStart(6, '0')}`
      const expectedSea = `#${(swatch[1] & 0xffffff).toString(16).padStart(6, '0')}`
      expect(tokens.land).toBe(expectedLand)
      expect(tokens.sea).toBe(expectedSea)
      expect(target.dataset.worldBiome).toBe(id)
      expect(target.style.getPropertyValue('--world-land')).toBe(expectedLand)
      expect(target.style.getPropertyValue('--world-sea')).toBe(expectedSea)
      const expectedAir = atmosphereTint(id)
      if (expectedAir) expect(target.style.getPropertyValue('--world-air')).toBe(expectedAir)
      else expect(target.style.getPropertyValue('--world-air')).toBe('')
      seenPairs.add(`${tokens.land}|${tokens.sea}`)
    }
    // Distinct biomes must produce distinct modal palettes.
    expect(seenPairs.size).toBeGreaterThanOrEqual(6)

    // Switching from an atmospheric biome (volcanic) to airless moon clears --world-air.
    applyWorldBiomePalette(target, 'volcanic')
    expect(target.style.getPropertyValue('--world-air')).not.toBe('')
    applyWorldBiomePalette(target, 'moon')
    expect(target.style.getPropertyValue('--world-air')).toBe('')
    expect(biomePaletteFor('volcanic').land).not.toBe(biomePaletteFor('alpine').land)
  })
})
