/**
 * #506: a key toggles Pause for screenshots (releasing pointer lock via requestPause),
 * hold-to-zoom Scope moves to KeyO (preserving Ctrl/Cmd+F inspector search), and help copy stays in sync.
 * #711 (the owner, 14 December 2026: "The Z key should toggle the Zorb. X to pause."): Pause
 * moved from Z to X, and the Zorb from X to Z.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { Input } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { PAUSE_KEY, shouldTriggerPauseKey } from '../../src/ui/screenshot'
import { cameraHelp } from '../../src/ui/VehicleHelp'
import type { Terrain } from '../../src/world/Terrain'

const baseState = () => ({
  code: PAUSE_KEY,
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  inField: false,
  started: true,
  menuVisible: false,
  modalOpen: false,
})

describe('#506 and #711: X toggles Pause, Z toggles the Zorb, O holds Scope', () => {
  afterEach(() => {
    // Nothing global to restore beyond per-test ChaseCamera disposal.
  })

  it('triggers Pause toggle on KeyX in play and rejects repeats, modifiers, typing fields, lobby, and open modals', () => {
    expect(PAUSE_KEY).toBe('KeyX')
    expect(shouldTriggerPauseKey(baseState())).toBe(true)
    expect(shouldTriggerPauseKey({ ...baseState(), code: 'KeyZ' })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), code: 'KeyO' })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), repeat: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), ctrlKey: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), metaKey: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), altKey: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), inField: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), started: false })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), menuVisible: true })).toBe(false)
    expect(shouldTriggerPauseKey({ ...baseState(), modalOpen: true })).toBe(false)
  })

  it('holds Scope on KeyO (ignoring Ctrl/Cmd/Alt chords) and ignores KeyZ in ChaseCamera', () => {
    const listeners = new Map<string, ((e: unknown) => void)[]>()
    const prevWindow = globalThis.window
    const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement
    class FakeHTMLElement {}
    ;(globalThis as Record<string, unknown>).HTMLElement = FakeHTMLElement
    const fakeWin = {
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        const list = listeners.get(type)
        if (!list) return
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      },
    }
    ;(globalThis as unknown as { window: unknown }).window = fakeWin
    const game = {
      camera: new PerspectiveCamera(60),
      input: { suspended: false },
      canvas: { addEventListener: () => {}, removeEventListener: () => {} },
    } as unknown as Game
    const terrain = { heightAt: () => 0 } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const emit = (type: string, event: Record<string, unknown>) => {
      for (const fn of listeners.get(type) ?? []) fn({ preventDefault: () => {}, stopImmediatePropagation: () => {}, ...event })
    }
    try {
      // KeyZ no longer holds Scope.
      emit('keydown', { code: 'KeyZ', ctrlKey: false, metaKey: false, altKey: false })
      expect(chase.isScopeHeld).toBe(false)

      // F remains available to the throttle. Modified O belongs to shortcuts.
      emit('keydown', { code: 'KeyF' })
      expect(chase.isScopeHeld).toBe(false)
      emit('keydown', { code: 'KeyO', altKey: true })
      expect(chase.isScopeHeld).toBe(false)
      emit('keydown', { code: 'KeyO', ctrlKey: true, metaKey: false, altKey: false })
      expect(chase.isScopeHeld).toBe(false)
      emit('keydown', { code: 'KeyO', ctrlKey: false, metaKey: true, altKey: false })
      expect(chase.isScopeHeld).toBe(false)

      emit('keydown', { code: 'KeyT' })
      expect(chase.isScopeHeld).toBe(false)
      emit('keyup', { code: 'KeyT' })
      // Plain KeyO holds Scope and keyup releases it.
      emit('keydown', { code: 'KeyO', ctrlKey: false, metaKey: false, altKey: false })
      expect(chase.isScopeHeld).toBe(true)
      emit('keyup', { code: 'KeyO' })
      expect(chase.isScopeHeld).toBe(false)
    } finally {
      chase.dispose()
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
      ;(globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement
    }
  })

  it('documents O: hold for Quick Ride Scope and X: pause in cameraHelp and wires the pause key in Shell.keydown', () => {
    const joined = cameraHelp.join(' ')
    expect(joined).toContain('O: hold for Quick Ride Scope')
    expect(joined).toContain('X: pause')
    expect(joined).not.toContain('Z: pause')
    expect(joined).not.toContain('Z: scope')

    const shell = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    expect(shell).toContain('shouldTriggerPauseKey(')
    expect(shell).toContain('if (this.userPaused) this.requestResume()')
    expect(shell).toContain('else this.requestPause()')
  })

  it('toggles the Zorb on Z, never on X, and not from a repeat', () => {
    const target = new EventTarget()
    const input = new Input(target as unknown as Window)
    const press = (code: string, repeat = false) => target.dispatchEvent(Object.assign(new Event('keydown'), { code, repeat }))
    press('KeyX')
    expect(input.state.zorb).toBe(false)
    press('KeyZ')
    expect(input.state.zorb).toBe(true)
    press('KeyZ', true)
    expect(input.state.zorb).toBe(true)
    press('KeyZ')
    expect(input.state.zorb).toBe(false)
  })
})
