/**
 * Regression invariants for:
 * 1. Synchronous clearing of stale `data-glass-surface="shader"` stamps on in-play controls
 *    (including body-mounted `.touch-actions` buttons) when `Shell.hidePlayControls()` runs,
 *    preventing a 1-frame flash during ascent after leaving via Pause on WebKit touch.
 * 2. Mirroring `.chat-strip` to the top-left in left-handed phone landscape so it clears the
 *    mirrored top-right gear drum without disturbing right-handed landscape or portrait rules.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

interface FakeEl {
  hidden: boolean
  dataset: Record<string, string | undefined>
  selector: string
}

function makeRoot(elements: FakeEl[]) {
  return {
    querySelector(sel: string) {
      return elements.find(el => el.selector === sel) ?? null
    },
    querySelectorAll(sel: string) {
      const parts = sel.split(',').map(s => s.trim())
      return elements.filter(el =>
        el.dataset.glassSurface === 'shader' &&
        parts.some(p => p.startsWith(el.selector) || p.includes(`${el.selector}[`) || p.includes(`${el.selector} [`)),
      )
    },
  }
}

describe('in-play glass surface exit cleanup and left-handed landscape chat strip', () => {
  it('clears data-glass-surface="shader" synchronously across shell and body-mounted touch controls', () => {
    const shellHud: FakeEl = { hidden: false, dataset: { glassSurface: 'shader' }, selector: '.shell-hud' }
    const hudNav: FakeEl = { hidden: false, dataset: { glassSurface: 'shader' }, selector: '.hud-navigation' }
    const gearBtn: FakeEl = { hidden: false, dataset: { glassSurface: 'shader' }, selector: '.gear-actions' }
    const daydream: FakeEl = { hidden: false, dataset: { glassSurface: 'shader' }, selector: '.daydream-pill' }
    const lobbyGear: FakeEl = { hidden: false, dataset: { glassSurface: 'shader' }, selector: '.lobby-gear' }
    const touchBtns: FakeEl[] = [0, 1, 2, 3].map(() => ({ hidden: false, dataset: { glassSurface: 'shader' }, selector: '.touch-actions' }))

    const skyTooltip = { hide: vi.fn() }
    const stub = {
      element: makeRoot([shellHud, hudNav, gearBtn, daydream, lobbyGear]),
      touch: { element: makeRoot(touchBtns) },
      skyTooltip,
    }

    ;(Shell.prototype as unknown as { hidePlayControls(): void }).hidePlayControls.call(stub)

    expect(skyTooltip.hide).toHaveBeenCalledTimes(1)
    expect(shellHud.hidden).toBe(true)
    expect(hudNav.hidden).toBe(true)
    expect(shellHud.dataset.glassSurface).toBeUndefined()
    expect(hudNav.dataset.glassSurface).toBeUndefined()
    expect(gearBtn.dataset.glassSurface).toBeUndefined()
    expect(daydream.dataset.glassSurface).toBeUndefined()
    for (const btn of touchBtns) expect(btn.dataset.glassSurface).toBeUndefined()
    // Lobby controls are untouched by in-play hiding.
    expect(lobbyGear.dataset.glassSurface).toBe('shader')
  })

  it('mirrors .chat-strip to the top-left in left-handed phone landscape while keeping right-handed and portrait intact', () => {
    const chatCss = readFileSync(new URL('../../src/ui/chat/chat.css', import.meta.url), 'utf8')
    const landscape = chatCss.match(/@media\s*\(orientation:\s*landscape\)\s*\{([\s\S]*?)\n\}/)
    expect(landscape).not.toBeNull()
    const block = landscape![1]
    expect(block).toContain('.mira-shell.has-touch .chat-strip { top: var(--edge-top, 16px); bottom: auto; right: var(--edge-right, 16px); left: max(calc(50% + 150px), calc(100% - var(--edge-right, 16px) - 300px)); width: auto; align-items: flex-end; }')
    expect(block).toContain('html[data-touch-hand="left"] .mira-shell.has-touch .chat-strip { left: var(--edge-left, 16px); right: max(calc(50% + 150px), calc(100% - var(--edge-left, 16px) - 300px)); align-items: flex-start; }')

    const portrait = chatCss.match(/@media\s*\(orientation:\s*portrait\)\s*\{([\s\S]*?)\n\}/)
    expect(portrait).not.toBeNull()
    expect(portrait![1]).toContain('top: calc(var(--readouts-bottom, 290px) + 8px)')
  })
})
