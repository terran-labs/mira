/**
 * Mute survives a reload (#739).
 *
 * The bug this catches: a player mutes in the lobby, reloads, and the game greets them with sound.
 * The owner: "Reloading with audio muted should leave audio muted". Mute is read from storage as
 * the setting is defined, before anything can play, and every change is written back. Blocked
 * storage costs only the memory, never the start.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const memory = () => {
  const items = new Map<string, string>()
  return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v) }, removeItem: (k: string) => { items.delete(k) }, items }
}

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

describe('mute is kept across a reload (#739)', () => {
  it('starts muted when the last visit ended muted, before any sound module runs', async () => {
    const store = memory()
    store.setItem('mira.audio.muted', '1')
    vi.stubGlobal('localStorage', store)
    vi.resetModules()
    const audio = await import('../../src/audio/params')
    expect(audio.muted.value).toBe(true)
  })

  it('starts with sound on when nothing was stored', async () => {
    vi.stubGlobal('localStorage', memory())
    vi.resetModules()
    const audio = await import('../../src/audio/params')
    expect(audio.muted.value).toBe(false)
  })

  it('writes every change back, and forgets mute when sound comes back on', async () => {
    const store = memory()
    vi.stubGlobal('localStorage', store)
    vi.resetModules()
    const { params } = await import('../../shared/params')
    const audio = await import('../../src/audio/params')
    params.set(audio.muted.def.id, true)
    expect(store.getItem(audio.MUTED_KEY)).toBe('1')
    params.set(audio.muted.def.id, false)
    expect(store.getItem(audio.MUTED_KEY)).toBeNull()
  })

  // The bug (#981): the Sound card reads "Muted · Tap to start sound", and no tap starts anything.
  it('asks for a tap to start sound only when a tap would start it', async () => {
    vi.stubGlobal('localStorage', memory())
    vi.resetModules()
    const { params } = await import('../../shared/params')
    const audio = await import('../../src/audio/params')
    const { soundWaiting } = await import('../../src/audio/unlock')
    expect(soundWaiting()).toBe(true)
    params.set(audio.muted.def.id, true)
    expect(soundWaiting()).toBe(false)
    params.set(audio.muted.def.id, false)
    params.set(audio.masterVolume.def.id, 0)
    expect(soundWaiting()).toBe(false)
  })

  it('survives storage that throws', async () => {
    const audio = await import('../../src/audio/params')
    const broken = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } }
    expect(audio.storedMuted(broken)).toBe(false)
    expect(() => audio.storeMuted(true, broken)).not.toThrow()
  })

  it('imports audio/unlock and audio/params cleanly when the localStorage getter itself throws SecurityError', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('The operation is insecure.', 'SecurityError') },
    })
    try {
      vi.resetModules()
      const unlock = await import('../../src/audio/unlock')
      const audio = await import('../../src/audio/params')
      expect(typeof unlock.audioContext).toBe('function')
      expect(audio.muted.value).toBe(false)
    } finally {
      if (original) Object.defineProperty(globalThis, 'localStorage', original)
      else delete (globalThis as { localStorage?: unknown }).localStorage
    }
  })
})
