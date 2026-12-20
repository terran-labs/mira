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

  it('styles in-world modals strictly under .is-playing with lobby-banner border, sheen, and extra padding', () => {
    const css = ui('biome-modals.css')
    expect(css).toContain('html .mira-shell.exploration-ui.is-playing :is(')
    expect(css).toContain('.exit-confirm-card')
    expect(css).toContain('dialog.play-help-dialog.modal-card')
    expect(css).toContain('dialog.color-palette-dialog.modal-card')
    expect(css).toContain('dialog.report-sheet')
    expect(css).toContain('#lobby-spotlight[open]')
    // Iridescent border uses top-level ::before selectors (never inside :is()) and --world-land/--world-sea.
    expect(css).toContain('html .mira-shell.exploration-ui.is-playing .exit-confirm-card::before,')
    expect(css).toContain('html .mira-shell.exploration-ui.is-playing .exit-confirm-card::after,')
    expect(css).toContain('var(--world-land')
    expect(css).toContain('var(--world-sea')
    // More generous padding than the old 22px 26px 20px Leave World card.
    expect(css).toContain('padding: 36px 44px 32px;')
    expect(css).toContain('padding: 32px 36px 34px;')
    // Outranks glass.css's 30 px .panel-action rule so Leave World and modal action buttons stay tall (#786).
    expect(css).toContain('html:is([data-glass-material], *) .mira-shell.exploration-ui.is-playing .exit-confirm button.panel-action:not([hidden])')
    expect(css).toContain('height: auto;')
    expect(css).toContain('min-height: 54px;')
    expect(css).toContain('html:is([data-glass-material], *) .mira-shell.exploration-ui.is-playing .report-sheet button.panel-action:not([hidden])')
    // Frost-off / flat / minimal fallbacks preserved.
    expect(css).toContain('html[data-gfx="0"] .mira-shell.exploration-ui.is-playing')
    expect(css).toContain('html[data-glass-material="flat"] .mira-shell.exploration-ui.is-playing')
    expect(css).toContain('[data-ui-frost="off"]')

    // Shell imports biome-modals.css and syncs the active biome palette.
    const shell = ui('Shell.ts')
    expect(shell).toContain("import './biome-modals.css'")
    expect(shell).toContain('applyWorldBiomePalette(')
  })
})
