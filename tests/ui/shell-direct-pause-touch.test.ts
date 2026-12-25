import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

afterEach(() => vi.unstubAllGlobals())

describe('Shell.applyPause direct-pause touch cancellation', () => {
  it('cancels active touch controls immediately on direct user or hidden pause', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const cancelActive = vi.fn()
    const hideTooltip = vi.fn()
    const audioPause = vi.fn()
    const audioResume = vi.fn()
    const syncPanels = vi.fn()
    const syncSessionRoster = vi.fn()
    const whisper = vi.fn()

    const classSet = new Set<string>()
    const makeEl = () => ({
      hidden: false,
      inert: false,
      textContent: '',
      classList: {
        toggle: (c: string, on?: boolean) => { if (on) classSet.add(c); else classSet.delete(c) },
        remove: (c: string) => classSet.delete(c),
      },
      matches: () => false,
      setAttribute: vi.fn(),
      dataset: {} as Record<string, string>,
      focus: vi.fn(),
      querySelector: () => makeEl(),
    })
    const veil = makeEl()
    const element = {
      ...makeEl(),
      querySelector: (sel: string) => (sel === '.pause-veil' ? veil : makeEl()),
    }

    const input = { suspended: false, mouseFire: true }
    const shell = Object.assign(Object.create(Shell.prototype), {
      element,
      userPaused: false,
      menuVisible: false,
      inviteOpen: false,
      exitAsking: false,
      aboutOpen: false,
      _livePhotoOpen: false,
      playerCount: 1,
      touch: { available: true, inUse: true, cancelActive },
      skyTooltip: { hide: hideTooltip },
      audio: { pause: audioPause, resume: audioResume },
      game: { input },
      pauseOrbit: { reset: vi.fn() },
      syncPanels,
      syncSessionRoster,
      whisper,
    })

    // Direct pause.pause('user') path invokes applyPause(true, 'user') without going through requestPause().
    ;(shell as unknown as { applyPause(p: boolean, r: 'user' | 'hidden' | null): void }).applyPause(true, 'user')
    expect(cancelActive).toHaveBeenCalledTimes(1)
    expect(input.suspended).toBe(true)
    expect(input.mouseFire).toBe(false)

    // Resume does not spuriously cancel touch controls.
    ;(shell as unknown as { applyPause(p: boolean, r: 'user' | 'hidden' | null): void }).applyPause(false, null)
    expect(cancelActive).toHaveBeenCalledTimes(1)
    expect(input.suspended).toBe(false)

    // Hidden pause also immediately cancels active touch controls even when userPaused did not change.
    ;(shell as unknown as { applyPause(p: boolean, r: 'user' | 'hidden' | null): void }).applyPause(true, 'hidden')
    expect(cancelActive).toHaveBeenCalledTimes(2)
  })
})
