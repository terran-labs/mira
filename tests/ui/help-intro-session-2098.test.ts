import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flashSwitches } from '../../src/core/flashSwitches'
import {
  HELP_ICON,
  WELCOME_SESSION_KEY,
  resetWelcomeSessionFallback,
  spatialGuide,
  welcomeOnEntry,
  type GuideVehicle,
} from '../../src/ui/help/spatialGuide'

function createMemoryStorage(initial?: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    map,
    storage: {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => { map.set(key, value) },
      removeItem: (key: string) => { map.delete(key) },
      clear: () => { map.clear() },
    },
  }
}

const savedCapture = flashSwitches.capture

afterEach(() => {
  flashSwitches.capture = savedCapture
  resetWelcomeSessionFallback()
  vi.unstubAllGlobals()
})

describe('Help & Controls per-session intro (#2098)', () => {
  it('auto-shows on first world entry in a fresh session, skips subsequent worlds in the same session, and shows again in a new session', () => {
    const { map, storage } = createMemoryStorage()
    // Prior device history in localStorage must not suppress a brand-new session (e.g. handing off to a friend).
    const persistent = createMemoryStorage({ 'mira.touch.welcome': '1', 'mira.touch.driven': '1' })
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('localStorage', persistent.storage)
    vi.stubGlobal('navigator', { webdriver: false })
    vi.stubGlobal('location', { search: '' })

    const open = vi.fn(() => true)
    // First world entered in Session 1 -> auto-shows.
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    expect(map.get(WELCOME_SESSION_KEY)).toBe('1')

    // Dismissed -> leave World 1 -> enter World 2 in the same session -> does NOT auto-show.
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)

    // New browser/app session (cleared sessionStorage) -> auto-shows again on first world entry.
    map.clear()
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(2)
    expect(map.get(WELCOME_SESSION_KEY)).toBe('1')
  })

  it('falls back safely to in-memory per-session tracking when sessionStorage throws or is unavailable', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
    })
    vi.stubGlobal('navigator', { webdriver: false })
    vi.stubGlobal('location', { search: '' })

    const open = vi.fn(() => true)
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)

    // Second world in the same session stays suppressed even without sessionStorage.
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)

    // Fresh process/session resets the in-memory fallback.
    resetWelcomeSessionFallback()
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('handles read-ok / write-throws sessionStorage without reopening on the second world', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('QuotaExceededError') },
    })
    vi.stubGlobal('navigator', { webdriver: false })
    vi.stubGlobal('location', { search: '' })

    const open = vi.fn(() => true)
    expect(welcomeOnEntry(open)).toBe(true)
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('does not record the session as seen when opening is blocked by another modal', () => {
    const { map, storage } = createMemoryStorage()
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('navigator', { webdriver: false })
    vi.stubGlobal('location', { search: '' })

    const blocked = vi.fn(() => false)
    expect(welcomeOnEntry(blocked)).toBe(false)
    expect(map.size).toBe(0)

    const open = vi.fn(() => true)
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    expect(map.get(WELCOME_SESSION_KEY)).toBe('1')
  })

  it('respects automated browser, capture mode, and ?help=0 suppression flags', () => {
    const { map, storage } = createMemoryStorage()
    vi.stubGlobal('sessionStorage', storage)

    const open = vi.fn(() => true)

    // Automated browser (Playwright / WebDriver).
    vi.stubGlobal('navigator', { webdriver: true })
    vi.stubGlobal('location', { search: '' })
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).not.toHaveBeenCalled()

    // Capture mode (?capture=1).
    vi.stubGlobal('navigator', { webdriver: false })
    flashSwitches.capture = true
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).not.toHaveBeenCalled()
    flashSwitches.capture = false

    // Explicit ?help=0 URL suppression.
    vi.stubGlobal('location', { search: '?world=alpine&help=0' })
    expect(welcomeOnEntry(open)).toBe(true)
    expect(open).not.toHaveBeenCalled()
    expect(map.size).toBe(0)
  })
})

describe('Help & Controls reopen hint row (#2098)', () => {
  it('renders the reopen & vehicle guides row with the shared upper-right help icon on desktop and touch', () => {
    const vehicles: GuideVehicle[] = [{ kind: 'buggy' }, { kind: 'jet' }, { kind: 'rey', jumpOnSpace: true }]
    for (const vehicle of vehicles) {
      const desktop = spatialGuide(false, false, vehicle)
      expect(desktop).toContain('class="guide-reopen"')
      expect(desktop).toContain('Reopen anytime to learn how to drive each vehicle')
      expect(desktop).toContain('Click in upper right')
      expect(desktop).toContain(HELP_ICON)
      expect(desktop).toContain('class="guide-help-button"')

      const touch = spatialGuide(true, false, vehicle)
      expect(touch).toContain('class="guide-reopen"')
      expect(touch).toContain('Reopen anytime to learn how to drive each vehicle')
      expect(touch).toContain('Tap in upper right')
      expect(touch).toContain(HELP_ICON)
      expect(touch).toContain('class="guide-help-button"')
      expect(touch).not.toMatch(/<kbd|Click in upper right|mouse|keyboard/i)
    }
  })

  it('shares the exact HELP_ICON constant between Shell.ts and spatialGuide.ts', () => {
    const shellSource = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    expect(shellSource).toContain("import { HELP_ICON, welcomeOnEntry } from './help/spatialGuide'")
    expect(shellSource).toContain('${railIcon(HELP_ICON)}')
    expect(shellSource).not.toContain('const HELP_ICON =')
  })
})
