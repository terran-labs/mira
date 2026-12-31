/**
 * Blocking regression for #1687: when the desktop cursor is captured, the upper-left contextual
 * help stack ([ESC] Unlock controls) sits ~0.5 to 1.0 line height (~10 to 12 px) below the gear
 * selector drum (and below any visible live-gauge accessory row) so it reads cleanly separated
 * from the gear list without disturbing Daydream's corner anchor.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../../src/ui/hud-column.css', import.meta.url), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

function readPxVar(name: string): number {
  const m = new RegExp(`${name}\\s*:\\s*([0-9.]+)px\\s*;`).exec(css)
  if (!m) throw new Error(`Missing CSS custom property ${name}`)
  return Number(m[1])
}

function evalDrumHelpTop(accFocusRows: number): number {
  const rule = /:root\s+\.mira-shell:not\(\.has-touch\)\s+\.hud-help\[data-anchor=drum\]\s*\{([^}]*)\}/.exec(css)
  expect(rule, 'expected desktop captured-cursor .hud-help[data-anchor=drum] rule').not.toBeNull()
  const topDecl = /top\s*:\s*([^;]+);/.exec(rule![1])
  expect(topDecl, 'expected top declaration on .hud-help[data-anchor=drum]').not.toBeNull()

  const vars: Record<string, number> = {
    '--col-gear-top': 28,
    '--col-gear-row': readPxVar('--col-gear-row'),
    '--col-row': readPxVar('--col-row'),
    '--col-gap': readPxVar('--col-gap'),
    '--col-help-gap': readPxVar('--col-help-gap'),
    '--acc-focus-rows': accFocusRows,
  }
  const expr = topDecl![1]
    .replace(/var\((--[\w-]+)(?:\s*,\s*[^)]+)?\)/g, (_, k: string) => String(vars[k]))
    .replace(/px/g, '')
    .replace(/^calc\((.*)\)$/, '($1)')
    .replace(/\bmin\(/g, 'Math.min(')
  return Function(`"use strict"; return (${expr});`)() as number
}

describe('#1687 upper-left [ESC] Unlock controls vertical separation', () => {
  it('separates captured-cursor contextual help 10 to 14 px (~0.5 to 0.85 line height) below the gear drum', () => {
    const gearTop = 28
    const gearRow = readPxVar('--col-gear-row')
    const accRow = readPxVar('--col-row')
    const colGap = readPxVar('--col-gap')
    const helpGap = readPxVar('--col-help-gap')

    expect(helpGap).toBeGreaterThanOrEqual(10)
    expect(helpGap).toBeLessThanOrEqual(14)

    // Standard vehicle (0 live-gauge accessory rows): cleanly separated below the 3-row gear drum.
    const drumBottom = gearTop + 3 * gearRow
    const helpTop0 = evalDrumHelpTop(0)
    expect(helpTop0 - drumBottom).toBe(helpGap)

    // Live-gauge vehicle (1 visible row, e.g. Cyber Thrusters): stays cleanly separated below that row.
    const gaugeBottom1 = drumBottom + colGap + accRow
    const helpTop1 = evalDrumHelpTop(1)
    expect(helpTop1 - gaugeBottom1).toBe(helpGap)

    // Multi-gauge safety (2 visible rows): keeps the exact same separation below row 2.
    const gaugeBottom2 = drumBottom + colGap + 2 * accRow
    const helpTop2 = evalDrumHelpTop(2)
    expect(helpTop2 - gaugeBottom2).toBe(helpGap)
  })

  it('keeps Daydream corner anchor aligned to --col-gear-top with zero extra top offset', () => {
    const corner = /:root\s+\.mira-shell:not\(\.has-touch\)\s+\.hud-help\[data-anchor=corner\]\s*\{([^}]*)\}/.exec(css)
    expect(corner).not.toBeNull()
    expect(corner![1]).toMatch(/top\s*:\s*var\(--col-gear-top/)
  })
})
