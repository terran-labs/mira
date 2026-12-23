import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src/ui', rel), 'utf8')

describe('bottom-stack touch z-index and landscape panel centering', () => {
  it('stacks .bottom-stack above .world-inspector on all .has-touch viewports, not only <= 800px', () => {
    const bottomStack = readUi('bottom-stack.css')
    const phonePanels = readUi('phone-panels.css')

    const inspectorMatch = phonePanels.match(/html \.mira-shell\.exploration-ui\.has-touch \.world-inspector\s*\{\s*z-index:\s*(\d+)/)
    expect(inspectorMatch).not.toBeNull()
    const inspectorZ = Number(inspectorMatch![1])

    const touchStackRule = 'html .mira-shell.mira-shell.has-touch > .bottom-stack.bottom-stack { z-index: 22; }'
    expect(bottomStack).toContain(touchStackRule)
    expect(22).toBeGreaterThan(inspectorZ)

    // The touch z-index rule must sit outside @media (max-width: 800px) so iPad (810px+) and
    // landscape phones (844px+) also keep .bottom-stack above .world-inspector.
    const media800Idx = bottomStack.indexOf('@media (max-width: 800px)')
    const touchZIdx = bottomStack.indexOf(touchStackRule)
    expect(touchZIdx).toBeGreaterThan(-1)
    expect(media800Idx).toBeGreaterThan(touchZIdx)

    // Landscape phones (<= 500px tall) must not have .world-inspector crushed to 0px by
    // glass.css's portrait --notice-bottom max-height clamp when a bottom notice is visible.
    expect(phonePanels).toContain(
      ':root .mira-shell.exploration-ui.has-touch.has-bottom-notice > .world-inspector { max-height: calc(100dvh - var(--edge-top)); }',
    )

    // Paused (61) and lobby (50) rules remain after the touch in-play rule so they still win.
    const pausedIdx = bottomStack.indexOf('html .mira-shell.mira-shell.is-paused > .bottom-stack.bottom-stack { z-index: 61;')
    const lobbyIdx = bottomStack.indexOf('html .mira-shell.mira-shell.exploration-ui:not(.is-playing) > .bottom-stack.bottom-stack { z-index: 50; }')
    expect(pausedIdx).toBeGreaterThan(touchZIdx)
    expect(lobbyIdx).toBeGreaterThan(touchZIdx)
  })

  it('overrides legacy exploration.css positioning on .performance-recommendation and scopes landscape clearance to driving', () => {
    const bottomStack = readUi('bottom-stack.css')
    expect(bottomStack).toContain(
      'html .mira-shell.mira-shell > .bottom-stack.bottom-stack > .performance-recommendation { position: relative; inset: auto; transform: none; translate: none; max-width: 100%; order: 3; }',
    )
    // Entry warm progress must stay click-through (pointer-events: none) without being overridden.
    expect(bottomStack).toContain('html .mira-shell > .bottom-stack > .entry-warm-progress { order: 4; pointer-events: none; }')
    // Landscape driving clearance applies only when panels are closed so open-panel offers stay centred.
    expect(bottomStack).toContain('html .mira-shell.has-touch.is-playing:not(.is-paused):not(.is-panels) > .bottom-stack.bottom-stack {')
  })
})

describe('Galaxy WebKit .galaxy-label touch pointer lifecycle', () => {
  it('handles active pointermove, pointerup, and pointercancel on window in capture phase with AbortSignal cleanup', () => {
    const galaxy = readUi('galaxy/Galaxy.ts')

    // Active pointer tracking lives on window in capture phase (guarded by this.pointers.has)
    // so WebKit touch taps on .galaxy-label children always finish Galaxy.up() and clear pointers.
    expect(galaxy).toContain("window.addEventListener('pointermove', event => {")
    expect(galaxy).toContain('if (!this.pointers.has(event.pointerId)) return')
    expect(galaxy).toContain("for (const type of ['pointerup', 'pointercancel'] as const) {")
    expect(galaxy).toContain('if (!this.pointers.has(event.pointerId) && this.skipped?.pointer !== event.pointerId) return')
    expect(galaxy).toContain('this.up(event, type === \'pointerup\')')
    expect(galaxy).toContain('{ capture: true, signal }')

    // Never attach pointerup/pointercancel solely on canvas (breaks WebKit touch capture on labels).
    expect(galaxy).not.toContain("canvas.addEventListener(type, event => this.up(event, type === 'pointerup')")

    // Guard setPointerCapture so synthetic or released pointers cannot abort pointer registration.
    expect(galaxy).toContain('try { this.canvas.setPointerCapture(event.pointerId) } catch {}')
  })
})
