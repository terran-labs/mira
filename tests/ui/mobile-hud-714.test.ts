/** Mobile portrait and landscape HUD & modal layout invariants (#714). */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { bindThrottleButton } from '../../src/ui/TouchControls'

const readUiCss = (rel: string) => readFileSync(resolve(process.cwd(), 'src/ui', rel), 'utf8')

describe('mobile HUD and modal invariants (#714)', () => {
  it('bindThrottleButton survives a throwing setPointerCapture without losing input', () => {
    const input = new Input(new EventTarget() as Window)
    const button = Object.assign(new EventTarget(), {
      setPointerCapture() {
        throw new DOMException('No active pointer with the given id is found.', 'InvalidStateError')
      },
    }) as unknown as HTMLButtonElement
    let held = false
    const controller = new AbortController()
    bindThrottleButton(button, input, 1, () => true, down => { held = down }, controller.signal, () => true)

    const downEvent = Object.assign(new Event('pointerdown', { cancelable: true }), { pointerId: 42 })
    expect(() => button.dispatchEvent(downEvent)).not.toThrow()
    expect(held).toBe(true)

    const upEvent = Object.assign(new Event('pointerup', { cancelable: true }), { pointerId: 42 })
    expect(() => button.dispatchEvent(upEvent)).not.toThrow()
    expect(held).toBe(false)
    controller.abort()
  })

  it('pause-screen.css compacts landscape phone capture buttons horizontally clear of PAUSED', () => {
    const css = readUiCss('pause-screen.css')
    expect(css).toContain('@media (max-height: 480px) and (min-width: 521px)')
    const landscapeBlock = css.slice(css.indexOf('@media (max-height: 480px) and (min-width: 521px)'))
    expect(landscapeBlock).toContain('.mira-shell .pause-captures { display: flex; flex-wrap: nowrap;')
    expect(landscapeBlock).toContain('.mira-shell.exploration-ui .pause-veil { padding-block-end:')
  })

  it('hud-column.css constrains landscape touch contextual help clear of speed and altitude readouts', () => {
    const css = readUiCss('hud-column.css')
    const marker = '@media (max-height: 500px) and (orientation: landscape) and (pointer: coarse)'
    expect(css).toContain(marker)
    const block = css.slice(css.indexOf(marker))
    expect(block).toContain('.mira-shell.has-touch .hud-help')
    expect(block).toContain('html[data-touch-hand="left"] .mira-shell.has-touch .hud-help')
    expect(block).toContain('white-space: normal;')
  })

  it('TouchControls action buttons guard setPointerCapture so cancelled/synthetic pointers never throw or drop BRAKE', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/TouchControls.ts'), 'utf8')
    // Every setPointerCapture call in TouchControls must be guarded with try/catch.
    const rawCalls = [...src.matchAll(/\.setPointerCapture\(/g)]
    expect(rawCalls.length).toBeGreaterThanOrEqual(4)
    for (const match of rawCalls) {
      const lineStart = src.lastIndexOf('\n', match.index!) + 1
      const lineEnd = src.indexOf('\n', match.index!)
      const line = src.slice(lineStart, lineEnd === -1 ? src.length : lineEnd)
      expect(line, `unguarded setPointerCapture: ${line.trim()}`).toContain('try {')
    }
  })

  it('in-play About dialog prevents horizontal scroll overflow and keeps close inside bounds on phones', () => {
    const halo = readUiCss('theme-halo.css')
    const chrome = readUiCss('card-chrome.css')
    expect(halo).toMatch(/\.in-play-about\s*\{[^}]*overflow-x:\s*hidden;\s*overflow-y:\s*auto;/)
    expect(chrome).toContain('@media (max-width: 600px), (max-height: 550px)')
    expect(chrome).toMatch(/\.in-play-about\s*>\s*header\s*\.card-close\s*\{\s*margin-right:\s*0;\s*\}/)
  })

  it('TouchControls action button release tracks held state across pointerup/pointercancel so Cyber THRUST and Grapple LET OUT never stick on', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/ui/TouchControls.ts'), 'utf8')
    expect(src).toContain('const wasHeld = held')
    expect(src).toContain("if (action === 'special' && this.kind === 'cyber' && wasHeld) input.state.special = false")
    expect(src).toContain("if (action === 'letOut') { if (wasHeld) this.key('keyup') }")
    expect(src).toContain('if (!pointers.delete(event.pointerId)) return')
  })
})
