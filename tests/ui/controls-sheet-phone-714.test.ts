/**
 * Blocking UI layout invariants for #714: phone H controls sheet (.spawn-help.is-full).
 *
 * Verifies:
 * - Touch .spawn-help.is-full overrides .has-touch .spawn-help's single-line white-space: nowrap
 *   so long touch instructions wrap cleanly inside the viewport without right-edge clipping.
 * - Portrait phones keep the sheet inside horizontal safe edges and strictly above the CONTROLS
 *   pill and thumb grid (var(--thumb-top) + var(--thumb-above)).
 * - Landscape phones bound the sheet between the minimap and the thumb grid / CONTROLS pill in
 *   both right-handed and left-handed modes, accounting for dynamic --thumb-columns (e.g. Jet).
 * - Touch full sheet enables vertical touch scrolling (pointer-events: auto, touch-action: pan-y,
 *   overflow-y: auto) while leaving desktop (:not(.has-touch)) rules untouched.
 * - Shell.showHelp(true) clears is-tips / is-fading so tips styles never collide with is-full.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(new URL('../../src/' + rel, import.meta.url), 'utf8')

describe('#714 phone H controls sheet layout invariants', () => {
  const helpCss = read('ui/help/help.css')
  const shellTs = read('ui/Shell.ts')

  it('wraps text and enables vertical touch scrolling on .has-touch .spawn-help.is-full without altering desktop', () => {
    const touchFull = helpCss.match(/html\s+\.mira-shell\.exploration-ui\.has-touch\s+\.spawn-help\.is-full\s*\{([^}]+)\}/)
    expect(touchFull).not.toBeNull()
    const body = touchFull![1]
    expect(body).toContain('white-space: normal')
    expect(body).toContain('overflow-wrap: break-word')
    expect(body).toContain('overflow-x: hidden')
    expect(body).toContain('overflow-y: auto')
    expect(body).toContain('pointer-events: auto')
    expect(body).toContain('touch-action: pan-y')
    expect(body).toContain('transform: none')
    expect(body).toContain('--thumb-columns')

    // Desktop base rule stays intact and does not force pointer-events: auto onto desktop play.
    const desktopFull = helpCss.match(/^\.mira-shell\.exploration-ui\s+\.spawn-help\.is-full\s*\{\s*max-height:[^}]+\}/m)
    expect(desktopFull).not.toBeNull()
    expect(desktopFull![0]).not.toContain('pointer-events: auto')
  })

  it('places portrait phone sheet inside viewport edges and above the CONTROLS button', () => {
    const portrait = helpCss.match(/@media\s*\(max-width:\s*700px\)\s*\{([\s\S]*?)\n\}/)
    expect(portrait).not.toBeNull()
    const block = portrait![1]
    expect(block).toContain('html .mira-shell.exploration-ui.has-touch .spawn-help.is-full')
    expect(block).toContain('left: var(--edge-left, 16px)')
    expect(block).toContain('right: var(--edge-right, 16px)')
    expect(block).toContain('bottom: calc(var(--thumb-top) + var(--thumb-above, 0px) + 12px)')
    expect(block).toContain('max-height: calc(100dvh - max(var(--edge-top), var(--readouts-bottom, var(--readouts-mid, 40dvh))) - var(--thumb-top) - var(--thumb-above, 0px) - 24px)')
  })

  it('bounds landscape phone sheet clear of minimap and CONTROLS/thumb grid in both hands', () => {
    const landscape = helpCss.match(/@media\s*\(max-height:\s*500px\)\s*and\s*\(orientation:\s*landscape\)\s*\{([\s\S]*?)\n\}/)
    expect(landscape).not.toBeNull()
    const block = landscape![1]
    expect(block).toContain('left: calc(var(--edge-left) + 96px * .885 + 14px)')
    expect(block).toContain('right: var(--help-thumb-clearance)')
    expect(block).toContain('html[data-touch-hand="left"] .mira-shell.exploration-ui.has-touch .spawn-help.is-full')
    expect(block).toContain('left: var(--help-thumb-clearance)')
    expect(block).toContain('right: calc(var(--edge-right) + 96px * .885 + 14px)')

    // Left-handed clearance mirrors safe-left instead of safe-right.
    const lhVar = helpCss.match(/html\[data-touch-hand="left"\]\s+\.mira-shell\.exploration-ui\.has-touch\s+\.spawn-help\.is-full\s*\{([^}]+)\}/)
    expect(lhVar).not.toBeNull()
    expect(lhVar![1]).toContain('var(--safe-left)')
  })

  it('clears is-tips and is-fading when Shell.showHelp opens the full controls sheet', () => {
    const showHelp = shellTs.match(/showHelp\(full = true\): void \{[\s\S]*?hint\.classList\.toggle\('is-full', full\)/)
    expect(showHelp).not.toBeNull()
    expect(showHelp![0]).toContain("hint.classList.remove('is-tips', 'is-fading')")
  })
})
