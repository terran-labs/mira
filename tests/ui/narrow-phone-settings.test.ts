/**
 * Regression guard for #1249: on very narrow phones (<= 360 px), setting names in every
 * Settings card (not only World) must keep room for whole words across sliders, mute sliders
 * and switches, while wider viewports remain untouched.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const inspectorCss = readFileSync(new URL('../../src/ui/inspector/inspector.css', import.meta.url), 'utf8')

function mediaBlocks(css: string, query: string): string[] {
  const blocks: string[] = []
  let from = 0
  while (true) {
    const idx = css.indexOf(query, from)
    if (idx < 0) break
    const open = css.indexOf('{', idx)
    if (open < 0) break
    let depth = 0
    let end = open
    for (; end < css.length; end++) {
      if (css[end] === '{') depth++
      else if (css[end] === '}') {
        depth--
        if (depth === 0) break
      }
    }
    blocks.push(css.slice(open + 1, end))
    from = end + 1
  }
  return blocks
}

it('applies narrow-phone row stacking and compact switch tracks to every Settings card at <= 360 px', () => {
  const blocks = mediaBlocks(inspectorCss, '@media (max-width: 360px)')
  const combined = blocks.join('\n')

  // Must not gate the row stacking rule exclusively on [data-section="world"] (#1249).
  expect(combined).not.toMatch(/\[data-section="world"\]\s+\.wi-row:has\(>\s*input\[type="range"\]\)\s*\{/)

  // Reclaims the empty leading reset slot for all cards' rows.
  expect(combined).toMatch(/\.wi-cards\s+\.wi-card\s+\.wi-row\s*\{[^}]*padding-inline-start:\s*12px/)

  // Stacks slider and numeric labels above their control and readout across all cards.
  expect(combined).toMatch(/\.wi-card\s+\.wi-row:has\(>\s*input\[type="range"\],\s*>\s*input\[type="number"\]\):not\(\.tint-row\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+var\(--wi-num,\s*50px\)/)
  expect(combined).toMatch(/\.wi-card\s+\.wi-row:has\(>\s*input\[type="range"\],\s*>\s*input\[type="number"\]\):not\(\.tint-row\)\s*>\s*\.wi-label\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)

  // Keeps Master volume's mute icon beside its slider below the stacked label, after the 420 px mute rule.
  expect(combined).toMatch(/\.wi-card\s+\.wi-row\.has-mute:has\(>\s*input\[type="range"\]\)\s*\{[^}]*grid-template-columns:\s*28px\s+minmax\(0,\s*1fr\)\s+var\(--wi-num,\s*50px\)/)
  const mute420Idx = inspectorCss.indexOf('@media (max-width: 420px)')
  const narrowRowIdx = inspectorCss.indexOf('.wi-card .wi-row.has-mute:has(> input[type="range"])')
  expect(mute420Idx).toBeGreaterThan(-1)
  expect(narrowRowIdx).toBeGreaterThan(mute420Idx)

  // Shrinks switch control columns from the 100 px slider track to the switch target + readout.
  expect(combined).toMatch(/\.wi-card\s+\.wi-row\.is-switch\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+var\(--wi-hit,\s*44px\)\s+minmax\(2\.4em,\s*auto\)/)
})
