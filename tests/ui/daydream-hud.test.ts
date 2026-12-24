/**
 * Blocking invariants for #499: Scenic Daydream HUD cleanup & top-center prompt.
 *   - `mira:daydream` toggles `.is-daydream` on `.mira-shell`, and pausing or leaving play clears it.
 *   - While `.is-daydream` is active, FocusHud gauges/planet name/arcs and the gear selector fade
 *     to invisible with pointer-events disabled (including `.gs-drum` and buttons).
 *   - `.daydream-pill` sits at top center on desktop and phones (portrait + landscape), yields to
 *     desktop toasts and landscape phone match HUD, and is included in HudExclusions.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

const ui = (rel: string) => readFileSync(new URL('../../src/ui/' + rel, import.meta.url), 'utf8')

describe('#499 Daydream HUD class lifecycle and CSS invariants', () => {
  it('clears is-daydream when entering user pause and wires mira:daydream + lobby cleanup in Shell.ts', () => {
    const shellSrc = ui('Shell.ts')
    expect(shellSrc).toContain("this.element.classList.toggle('is-daydream', active)")
    expect(shellSrc).toContain("classList.remove('is-playing', 'is-daydream')")
    expect(shellSrc).toContain("if (user) this.element.classList.remove('is-daydream')")

    // Exercise applyPause(true, 'user') directly to prove defensive cleanup of is-daydream.
    const classes = new Set<string>(['mira-shell', 'exploration-ui', 'is-playing', 'is-daydream'])
    const makeEl = () => ({
      hidden: false,
      textContent: '',
      dataset: {} as Record<string, string>,
      classList: { toggle: vi.fn() },
      setAttribute: vi.fn(),
      focus: vi.fn(),
      querySelector: () => makeEl(),
    })
    const shell = Object.assign(Object.create(Shell.prototype), {
      userPaused: false,
      menuVisible: false,
      inviteOpen: false,
      exitAsking: false,
      aboutOpen: false,
      playerCount: 1,
      touch: { available: false },
      skyTooltip: { hide: vi.fn() },
      audio: { pause: vi.fn(), resume: vi.fn() },
      game: { input: { suspended: false, mouseFire: true } },
      pauseOrbit: { reset: vi.fn() },
      syncSessionRoster: vi.fn(),
      whisper: vi.fn(),
      syncPanels: vi.fn(),
      element: {
        matches: () => true,
        classList: {
          toggle(cls: string, force?: boolean) { if (force) classes.add(cls); else classes.delete(cls) },
          remove(...list: string[]) { for (const cls of list) classes.delete(cls) },
          contains(cls: string) { return classes.has(cls) },
        },
        querySelector: () => makeEl(),
      },
    })

    const prevWindow = globalThis.window
    const dispatched: string[] = []
    ;(globalThis as unknown as { window: EventTarget }).window = {
      dispatchEvent(event: Event) { dispatched.push(event.type); return true },
    } as unknown as EventTarget
    try {
      shell.applyPause(true, 'user')
      expect(classes.has('is-paused')).toBe(true)
      expect(classes.has('is-daydream')).toBe(false)
      expect(dispatched).toEqual(['mira:driveActivity'])

      // Resuming or hiding a tab must not emit driveActivity.
      dispatched.length = 0
      shell.applyPause(false, null)
      shell.applyPause(true, 'hidden')
      expect(dispatched).toEqual([])
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window: unknown }).window = prevWindow
    }
  })

  it('hides FocusHud [data-style="0"] and gear-selector (including locked/touch + drum/buttons) during is-daydream', () => {
    const css = ui('hud-column.css')
    expect(css).toContain('.mira-shell.exploration-ui.is-daydream .focus-hud [data-style="0"]')
    expect(css).toContain('html:root .mira-shell.exploration-ui.is-daydream .gear-selector[data-mode=locked]')
    expect(css).toContain('html:root .mira-shell.exploration-ui.is-daydream .gear-selector[data-touch]')
    expect(css).toContain('html:root .mira-shell.exploration-ui.is-daydream .gear-selector :is(.gs-drum, button)')
    expect(css).toMatch(/is-daydream[\s\S]*?opacity:\s*0;[\s\S]*?visibility:\s*hidden;[\s\S]*?pointer-events:\s*none;/)
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?is-daydream[\s\S]*?transition:\s*none;/)
  })

  it('anchors .daydream-pill at top center on desktop and phones, drops bottom overrides, and excludes nameplates', () => {
    const shellCss = ui('shell.css')
    expect(shellCss).toContain('.daydream-pill { position: fixed; left: 50%; top: var(--edge-top, max(24px, env(safe-area-inset-top)));')
    expect(shellCss).toContain('body:has(.mira-shell:not(.has-touch) .shell-toast:not([hidden])) .daydream-pill { opacity: 0; }')

    const touchCss = ui('touch-stick.css')
    expect(touchCss).toContain('top: var(--edge-top, max(24px, env(safe-area-inset-top))); bottom: auto;')
    expect(touchCss).toContain('left: 50%; right: auto; transform: translateX(-50%);')
    expect(touchCss).toContain('html[data-touch-hand] body:has(.match-hud:not([hidden])) .daydream-pill { opacity: 0; }')
    // Landscape bottom-edge override for .daydream-pill is removed while --drive-*-clearance stays intact.
    expect(touchCss).toContain('--drive-left-clearance')
    expect(touchCss).not.toContain('bottom: var(--thumb-base);\n    left: var(--drive-left-clearance)')

    const bottomStackCss = ui('bottom-stack.css')
    expect(bottomStackCss).not.toContain('.daydream-pill')

    const exclusions = ui('nameplates/HudExclusions.ts')
    expect(exclusions).toContain('.touch-actions,.touch-stick,.daydream-pill')
  })
})
