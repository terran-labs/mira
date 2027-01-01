/**
 * BiomeBanner primary CTA foreground contrast invariants (#1698).
 *
 * Bugs these catch:
 *   - bright biome CTA fills (Glacial icy-white, Tropic, Desert) rendering white text on bright
 *     gradients and failing WCAG AA readability;
 *   - dark/saturated biome CTA fills (Fire, Alpine, Mire, Mars, Moon, Obsidian, Badlands) washing
 *     out below 4.5:1 under top specular gloss, diagonal glint, or hover;
 *   - dark ink on bright buttons carrying a muddy black text-shadow or icon drop-shadow halo;
 *   - secondary quieter buttons or disabled public-room buttons inheriting dark ink on dark glass.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planetRecipes'
import { calibrateBiomeCta, contrastRatio, hexToRgb, relativeLuminance } from '../../src/ui/galaxy/ctaContrast'

function parseHex(cssHex: string): readonly [number, number, number] {
  return hexToRgb(parseInt(cssHex.slice(1), 16))
}

describe('BiomeBanner CTA foreground contrast calibration (#1698)', () => {
  it('holds >= 4.5:1 WCAG AA contrast for both primary label and subtitle across every biome', () => {
    expect(PLANETS.length).toBeGreaterThanOrEqual(8)
    for (const recipe of PLANETS) {
      const [land, sea] = recipe.swatch
      const accent = recipe.accent ?? sea
      const cta = calibrateBiomeCta(land, sea, accent)

      expect(cta.minStrongContrast, `${recipe.id} (${recipe.label}) primary ink`).toBeGreaterThanOrEqual(4.5)
      expect(cta.minSubContrast, `${recipe.id} (${recipe.label}) subtitle ink`).toBeGreaterThanOrEqual(4.5)

      const inkRgb = parseHex(cta.ink)
      for (const stop of cta.stops) {
        const stopRgb = parseHex(stop)
        expect(contrastRatio(inkRgb, stopRgb), `${recipe.id} stop ${stop}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('gives Glacial (ice) a deep rich dark glacial-blue ink on its icy-white button with no dark drop shadow', () => {
    const ice = PLANETS.find(p => p.id === 'ice')!
    const cta = calibrateBiomeCta(ice.swatch[0], ice.swatch[1], ice.accent ?? ice.swatch[1])

    expect(cta.mode).toBe('light')
    const [r, g, b] = parseHex(cta.ink)
    expect(relativeLuminance([r, g, b])).toBeLessThanOrEqual(0.02)
    // Rich dark glacial blue: blue channel dominates green and red.
    expect(b).toBeGreaterThan(g)
    expect(g).toBeGreaterThan(r)
    expect(cta.minStrongContrast).toBeGreaterThanOrEqual(8.0)
    expect(cta.minSubContrast).toBeGreaterThanOrEqual(6.0)
    expect(cta.textShadow).not.toContain('rgb(0 0 0')
    expect(cta.iconFilter).toBe('none')
  })

  it('wires calibrated CTA tokens in CSS and restores light ink on dark-glass secondary and disabled buttons', () => {
    const tooltipCss = readFileSync(new URL('../../src/ui/galaxy/planet-tooltip.css', import.meta.url), 'utf8')
    const bannerCss = readFileSync(new URL('../../src/ui/galaxy/biome-banner.css', import.meta.url), 'utf8')

    expect(tooltipCss).toContain('color: var(--pc-cta-ink')
    expect(tooltipCss).toContain('text-shadow: var(--pc-cta-shadow')
    expect(tooltipCss).toContain("is-pinned[data-cta-tone='light'] button.pc-enter")
    // Keep foreground text and icons stacked above the diagonal ::after gloss glint so light buttons never wash out letters.
    expect(tooltipCss).toMatch(/button\.pc-enter\s*>\s*\*\s*\{[^}]*z-index:\s*1/)
    expect(tooltipCss).toMatch(/button\.pc-enter::after\s*\{[^}]*z-index:\s*0/)

    expect(bannerCss).toContain('color: var(--pc-cta-ink')
    expect(bannerCss).toContain('color: var(--pc-cta-sub-ink')
    expect(bannerCss).toContain('filter: var(--pc-cta-icon-filter')
    // Quiet sibling buttons and disabled full-room buttons switch to dark smoked glass and must reset ink to light.
    expect(bannerCss).toMatch(/~ button:is\(\.biome-banner-village, \.biome-banner-new\)\s*\{[^}]*color:\s*rgb\(236 240 244/)
    expect(bannerCss).toMatch(/button\.biome-banner-room:disabled\s*\{[^}]*color:\s*rgb\(236 240 244/)
  })
})
