/**
 * Blocking invariants for #499 and #1084: Scenic Daydream HUD cleanup and its corner notice.
 *   - `mira:daydream` toggles `.is-daydream` on `.mira-shell`, and pausing or leaving play clears it.
 *   - While `.is-daydream` is active, FocusHud gauges/planet name/arcs and the gear selector fade
 *     to invisible with pointer-events disabled (including `.gs-drum` and buttons).
 *   - The centre reticle hides by the same rule (#1084), which outweighs every rule that shows it.
 *   - The Daydreaming notice is a plain line in the top left corner, directly under the Esc line
 *     when the cursor is captured, and nothing else shares the corner (#1084). The old top centre
 *     banner element (`.daydream-pill`) is kept for screen readers and never drawn.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { helpEntries, type HelpState } from '../../src/ui/ContextHelp'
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

  // #1084, the owner, 24 December 2026: "Cursor reticle should be invisible when Daydream is active."
  // The reticle hides by the same rule as the rest of the Daydream HUD, so it returns with it when
  // the class goes (the lifecycle above), and that rule outweighs every rule that shows a reticle,
  // touch's while TAG is held included.
  it('hides the centre reticle by the Daydream HUD rule, which outweighs every rule that shows it', () => {
    const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)]
      .flatMap(m => m[1].split(',').map(selector => ({ selector: selector.trim(), body: m[2], list: m[1] })))
    // Specificity as [ids, classes and attributes and pseudo-classes, types], enough for these selectors.
    const weight = (selector: string) => {
      const bare = selector.replace(/:(?:not|is|where)\(/g, ' (')
      const b = (bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length
      const c = (bare.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+|#[\w-]+/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length
      return (bare.match(/#[\w-]+/g) ?? []).length * 1e6 + b * 1e3 + c
    }
    const all = ['hud-column.css', 'touch-stick.css', 'exploration.css', 'inspector/inspector.css', 'hud-reveal.css', 'inspector/focus-readouts.css'].flatMap(file => rules(ui(file)))
    const hide = all.filter(r => r.selector.includes('.is-daydream') && r.selector.includes('[data-reticle]') && /opacity:\s*0/.test(r.body) && /visibility:\s*hidden/.test(r.body))
    expect(hide.length).toBeGreaterThan(0)
    // One switch: the same rule that hides the speed and altitude readouts.
    expect(hide.some(r => r.list.includes('.is-daydream .focus-hud [data-style="0"]'))).toBe(true)
    const show = all.filter(r => r.selector.includes('[data-reticle') && !r.selector.includes('.is-daydream') && /opacity:\s*1|visibility:\s*visible/.test(r.body))
    expect(show.length).toBeGreaterThan(0)
    const strongest = Math.max(...hide.map(r => weight(r.selector)))
    for (const r of show) expect(strongest, r.selector).toBeGreaterThan(weight(r.selector))
  })

  // #1084, the owner's second note: the Daydreaming notice is "simple text in the far upper left ...
  // preceded immediately by the correctly spaced escape to unlock controls line."
  it('shows only the Esc line and then Daydreaming in the corner, whatever is driven and whatever it is doing', () => {
    const states: HelpState[] = []
    for (const kind of ['buggy', 'jet', 'hovercraft', null]) for (const touch of [false, true]) for (const locked of [false, true]) {
      if (touch && locked) continue
      for (const busy of [false, true]) {
        states.push({ kind, touch, locked, zorbed: false, flight: busy, canFlip: busy, sunk: busy ? 'zorb' : null, liftOff: busy, jetIntro: busy && touch, nearPad: busy, toFly: busy, subMode: busy ? 'sub' : null, daydream: true })
      }
    }
    for (const state of states) {
      const rows = helpEntries(state)
      expect(rows.map(r => r.id), JSON.stringify(state)).toEqual(state.locked ? ['unlock', 'daydream'] : ['daydream'])
      const notice = rows[rows.length - 1]
      // Plain words: no key cap, nothing to press, and nothing a tap acts on.
      expect(notice.caps).toEqual([]); expect(notice.action).toBeUndefined(); expect(notice.kind).toBe('keys')
    }
    // Outside Daydream the notice is never there.
    expect(helpEntries({ ...states[0], daydream: false }).some(r => r.id === 'daydream')).toBe(false)
  })

  it('draws no Daydream banner: the status element is for screen readers only', () => {
    const pill = /\.daydream-pill\s*\{([^}]*)\}/.exec(ui('shell.css'))?.[1] ?? ''
    expect(pill).toContain('clip-path: inset(50%)')
    for (const file of ['shell.css', 'touch-stick.css', 'bottom-stack.css']) expect(ui(file)).not.toMatch(/\.daydream-pill\s*\{[^}]*(?:background|left:\s*50%)/)
  })
})
