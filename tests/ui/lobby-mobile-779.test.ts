/** Landscape phone lobby BiomeBanner and centered sheet wordmark invariants (#779, #781). */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8')

describe('landscape phone lobby layout invariants (#779)', () => {
  it('planet-tooltip.css keeps BiomeBanner biome descriptions visible on short landscape screens', () => {
    const css = readSrc('ui/galaxy/planet-tooltip.css')
    expect(css).toContain('.planet-card.is-pinned:not(.biome-pane) .pc-history { display: none; }')
  })

  it('biome-banner.css gives landscape BiomeBanner full single-column width with visible story and close clearance', () => {
    const css = readSrc('ui/galaxy/biome-banner.css')
    const marker = '@media (orientation: landscape) and (max-height: 480px)'
    expect(css).toContain(marker)
    const landscapeBlock = css.slice(css.indexOf(marker))
    expect(landscapeBlock).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(landscapeBlock).toContain('.biome-pane .pc-history { display: block;')
    expect(landscapeBlock).toContain('padding-inline-end: 40px;')
  })

  it('Galaxy.ts centers the horizontal framing axis when markLift raises the wordmark over a full-width sheet', () => {
    const ts = readSrc('ui/galaxy/Galaxy.ts')
    expect(ts).toContain('const frameX = this.markLift > 0 ? 0.5 : fittedFrame[0]')
  })
})
