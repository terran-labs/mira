import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { biomeGlyph } from '../../src/ui/galaxy/biomeGlyphs'

describe('biome glyphs', () => {
  it('gives every stored biome a distinct drawing', () => {
    const drawings = RECIPE_IDS.map(recipe => {
      const drawing = biomeGlyph(recipe).match(/<svg [^>]+>(.+)<\/svg>/)?.[1]
      expect(drawing).toBeTruthy()
      expect(drawing).toContain('<path')
      return drawing
    })
    expect(new Set(drawings).size).toBe(RECIPE_IDS.length)
  })

  it.each(RECIPE_IDS)('keeps %s decorative, themeable and safe to clone', recipe => {
    const svg = biomeGlyph(recipe)
    expect(svg).toContain('viewBox="0 0 24 24"')
    expect(svg).toContain('stroke="currentColor"')
    expect(svg).toContain('aria-hidden="true"')
    expect(svg).toContain('focusable="false"')
    expect(svg).not.toMatch(/\s(?:id|href|tabindex|on\w+)=|<(?:text|image|use|script)\b/i)
  })
})
