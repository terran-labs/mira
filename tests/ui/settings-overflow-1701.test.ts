/**
 * Settings card horizontal overflow regression (#1701).
 *
 * Bugs this catches:
 *   - `.performance-hero` or `.performance-primary` omitting `grid-template-columns: minmax(0, 1fr)`
 *     so long status text (`Pinned at Cinematic · 60 fps · resolution scaled`) + `Reset all to Cinematic`
 *     widens the implicit `auto` grid track past the Settings card and clips both the `+` stepper button
 *     and `Reset all to Cinematic` at the right border;
 *   - `.performance-hero-meta` refusing to wrap or `.performance-quality` forcing `white-space: nowrap`,
 *     clipping the status line or reset button on desktop right-rail or narrow phone widths;
 *   - primary switch rows or `.wi-framecap` lacking `box-sizing: border-box` / `min-width: 0` when a
 *     reset button or narrow viewport reduces available width.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../../src/ui/performance-panel.css', import.meta.url), 'utf8')

function ruleBlock(selectorFragment: string): string {
  const escaped = selectorFragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `CSS block for ${selectorFragment}`).not.toBeNull()
  return match![1]
}

describe('Settings quality selector right-edge containment (#1701)', () => {
  it('constrains .performance-hero and .performance-primary grid tracks to minmax(0, 1fr)', () => {
    const hero = ruleBlock('.performance-card .performance-hero')
    expect(hero).toMatch(/display:\s*grid/)
    expect(hero).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(hero).toMatch(/min-width:\s*0/)
    expect(hero).toMatch(/max-width:\s*100%/)

    const primary = ruleBlock('.performance-card .performance-primary')
    expect(primary).toMatch(/display:\s*grid/)
    expect(primary).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(primary).toMatch(/min-width:\s*0/)
    expect(primary).toMatch(/max-width:\s*100%/)
  })

  it('keeps the quality stepper pill (.wi-level) bounded to 100% card width', () => {
    const level = ruleBlock('.performance-card .wi-level')
    expect(level).toMatch(/grid-template-columns:\s*var\(--wi-hit,\s*44px\)\s+minmax\(0,\s*1fr\)\s+var\(--wi-hit,\s*44px\)/)
    expect(level).toMatch(/width:\s*100%/)
    expect(level).toMatch(/min-width:\s*0/)
    expect(level).toMatch(/max-width:\s*100%/)
    expect(level).toMatch(/box-sizing:\s*border-box/)
    expect(level).toMatch(/overflow:\s*hidden/)

    const select = ruleBlock('select.wi-level-select')
    expect(select).toMatch(/min-width:\s*0/)
    expect(select).toMatch(/box-sizing:\s*border-box/)
  })

  it('wraps status + Reset all row cleanly without clipping at desktop or narrow phone widths', () => {
    const meta = ruleBlock('.performance-card .performance-hero-meta')
    expect(meta).toMatch(/display:\s*flex/)
    expect(meta).toMatch(/flex-wrap:\s*wrap/)
    expect(meta).toMatch(/min-width:\s*0/)
    expect(meta).toMatch(/max-width:\s*100%/)

    const status = ruleBlock('.performance-card .performance-quality')
    expect(status).toMatch(/min-width:\s*0/)
    expect(status).toMatch(/white-space:\s*normal/)
    expect(status).not.toMatch(/white-space:\s*nowrap/)

    const resetBtn = ruleBlock('.performance-hero-meta button[data-quality="reset-all"]')
    expect(resetBtn).toMatch(/margin-left:\s*auto/)
    expect(resetBtn).toMatch(/max-width:\s*100%/)
    expect(resetBtn).toMatch(/box-sizing:\s*border-box/)
  })

  it('keeps primary switch rows and frame-rate cap bounded with border-box and flex-wrap', () => {
    const switches = ruleBlock('label:is(.wi-auto, .wi-res-auto-switch).s3-switch-field')
    expect(switches).toMatch(/min-width:\s*0/)
    expect(switches).toMatch(/box-sizing:\s*border-box/)

    const capRow = ruleBlock('.performance-primary .wi-framecap')
    expect(capRow).toMatch(/flex-wrap:\s*wrap/)
    expect(capRow).toMatch(/min-width:\s*0/)
    expect(capRow).toMatch(/box-sizing:\s*border-box/)

    const capSeg = ruleBlock('.performance-card .performance-cap-seg')
    expect(capSeg).toMatch(/margin-left:\s*auto/)
    expect(capSeg).toMatch(/max-width:\s*100%/)
    expect(capSeg).toMatch(/box-sizing:\s*border-box/)
  })
})
