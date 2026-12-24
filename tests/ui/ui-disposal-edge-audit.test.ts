import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flatFillRgba } from '../../src/ui/glassMaterial'
import { timeLeft } from '../../src/ui/players/BanishedList'
import { Minimap } from '../../src/ui/Minimap'
import { PlayerPanel } from '../../src/ui/players/PlayerPanel'
import { UpdateNotice } from '../../src/ui/updates/UpdateNotice'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('UI non-finite and disposal edge-case audit', () => {
  it('flatFillRgba clamps non-finite and out-of-range percentages cleanly without throwing', () => {
    const zero = flatFillRgba(0)
    const hundred = flatFillRgba(100)
    for (const bad of [Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, -25]) {
      const rgba = flatFillRgba(bad)
      expect(rgba).toEqual(zero)
      expect(rgba.every(Number.isFinite)).toBe(true)
    }
    const over = flatFillRgba(150, true, true)
    expect(over).toEqual(flatFillRgba(100, true, true))
    expect(over.every(Number.isFinite)).toBe(true)
    expect(hundred.every(Number.isFinite)).toBe(true)
  })

  it('BanishedList.timeLeft guards non-finite until and now instead of rendering NaN/Infinity', () => {
    expect(timeLeft(Number.NaN)).toBe('Permanently')
    expect(timeLeft(Number.POSITIVE_INFINITY)).toBe('Permanently')
    expect(timeLeft(Number.NEGATIVE_INFINITY)).toBe('Permanently')
    const future = Date.now() + 12 * 60_000
    const text = timeLeft(future, Number.NaN)
    expect(text).not.toMatch(/NaN|Infinity/)
    expect(text).toMatch(/min left/)
  })

  it('Minimap.setEntities defaults non-finite fade to 1 instead of poisoning slot.life with NaN', () => {
    const minimap = Object.create(Minimap.prototype) as Record<string, unknown>
    const slots: Array<Record<string, unknown>> = []
    minimap.slots = slots
    minimap.count = 0
    minimap.dirty = false
    ;(minimap as unknown as Minimap).setEntities([
      { x: 10, z: 20, heading: 0, kind: 'person', color: '#ff4444', fade: Number.NaN },
      { x: -10, z: 30, heading: 1, kind: 'bot', color: '#44aaff', fade: Number.POSITIVE_INFINITY },
      { x: 5, z: -5, heading: 2, kind: 'bot', color: '#44ff88', fade: 0.4 },
    ])
    expect(slots[0].life).toBe(1)
    expect(slots[1].life).toBe(1)
    expect(slots[2].life).toBeCloseTo(0.4, 6)
  })

  it('UpdateNotice.show ignores late feed resolution after AbortSignal aborts', async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      setItem: (k: string, v: string) => storage.set(k, v),
      getItem: (k: string) => storage.get(k) ?? null,
    })
    class NoticeEl extends EventTarget {
      innerHTML = ''
      textContent = ''
      hidden = false
      setAttribute() {}
      private readonly map = new Map<string, NoticeEl>()
      querySelector(sel: string): NoticeEl {
        if (!this.map.has(sel)) this.map.set(sel, new NoticeEl())
        return this.map.get(sel)!
      }
    }
    vi.stubGlobal('document', { createElement: () => new NoticeEl() })
    vi.stubGlobal('window', new EventTarget())

    let resolveFetch!: (res: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveFetch = resolve })))

    const abort = new AbortController()
    const place = vi.fn()
    const notice = new UpdateNotice(abort.signal, place)
    const pending = notice.show('26.12.9999')
    expect(place).toHaveBeenCalledTimes(1)

    // Abort before loadFeedInfo resolves (e.g. Shell disposed during world tear-down).
    abort.abort()
    resolveFetch({
      ok: true,
      json: async () => ({ releases: [{ version: '26.12.9999', summary: 'Should not appear' }] }),
    } as unknown as Response)
    await pending

    expect(place).toHaveBeenCalledTimes(1)
    expect((notice.banner.querySelector('.update-banner-summary') as unknown as NoticeEl).textContent).toBe('')
  })

  it('PlayerPanel.dispose clears all pending trait touch timers', () => {
    vi.useFakeTimers()
    const fired = vi.fn()
    const panel = Object.create(PlayerPanel.prototype) as Record<string, unknown>
    const row = { classList: { remove: fired } } as unknown as HTMLElement
    const timers = new Map<HTMLElement, number>()
    timers.set(row, setTimeout(() => {
      timers.delete(row)
      row.classList.remove('is-selected')
    }, 1500) as unknown as number)
    panel.traitTouchTimers = timers
    panel.hoverTimer = 0
    panel.leaveTimer = 0
    panel.abort = new AbortController()
    panel.dialog = { dispose: vi.fn(), close: vi.fn(), open: false }
    panel.resets = new Map()
    panel.traitControls = new Map()
    panel.muteBtns = []
    panel.vehicleBtns = []
    panel.element = { hidden: true, remove: vi.fn() }
    panel.close = vi.fn()

    ;(panel as unknown as PlayerPanel).dispose()
    expect(timers.size).toBe(0)
    vi.advanceTimersByTime(3000)
    expect(fired).not.toHaveBeenCalled()
  })

  it('Galaxy.finishAscend cancels pending ascend polling timer and resolves done immediately', async () => {
    vi.useFakeTimers()
    const g = Object.create(Galaxy.prototype) as Record<string, unknown>
    let resolved = false
    const timer = setTimeout(() => { throw new Error('ascend timer should have been cleared') }, 30)
    g.ascendTimer = timer
    g.ascendResolve = () => { resolved = true }
    ;(g as unknown as { finishAscend(): void }).finishAscend()
    expect(resolved).toBe(true)
    expect(g.ascendTimer).toBeUndefined()
    expect(g.ascendResolve).toBeUndefined()
    // Advancing timers must not fire the cleared callback.
    vi.advanceTimersByTime(100)
  })

  it('Shell cancels descent/ascent rAFs on abort, glassMaterial clears .held on blur/hide, and logoLab revokes blob URLs', () => {
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    expect(shell).toContain('const onAbort = () => { cancelAnimationFrame(rafId); resolve() }')
    expect(shell).toContain("this.abort.signal.addEventListener('abort', onAbort, { once: true })")
    const glass = readFileSync('src/ui/glassMaterial.ts', 'utf8')
    expect(glass).toContain("window.addEventListener('blur', clearAllHeld)")
    expect(glass).toContain("document.addEventListener('visibilitychange', () => { if (document.hidden) clearAllHeld() })")
    const lab = readFileSync('src/ui/brand/logoLab.ts', 'utf8')
    expect(lab).toContain('URL.revokeObjectURL(url)')
  })
})
