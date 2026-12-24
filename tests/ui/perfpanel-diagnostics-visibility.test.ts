/**
 * Regression invariants for PerformancePanel Diagnostics sampling lifecycle:
 * - Closing or collapsing the Settings panel while the Diagnostics fold is open stops
 *   extra sampling (`profiler.panel = false` and `source.setDiagnosticsVisible(false)`)
 *   so GlassTiming GPU timestamp readbacks stop and pressing F3 once re-opens Diagnostics.
 * - Re-entering view with the Diagnostics fold still open resumes sampling cleanly without
 *   collapsing the fold.
 * - Disposing the panel while Diagnostics is visible cleanly turns diagnostics off.
 */
import { describe, expect, it, vi } from 'vitest'
import { PerformancePanel } from '../../src/ui/PerformancePanel'
import type { PerformanceSnapshot, PerformanceSource } from '../../src/core/performance'

function makeSnapshot(visible: boolean): PerformanceSnapshot {
  return {
    visible,
    quality: { level: 3, rung: 0, rungs: 4, auto: true, pixelRatio: 1, post: 1, targetFps: 60 } as PerformanceSnapshot['quality'],
    levelPinned: false,
    qualityReason: 'start',
    qualityChanges: 0,
    qualityLevelChanges: 0,
    history: [],
    recommendation: null,
    displayHz: 60,
    bots: { carried: 2, requested: 2, asked: 2, costly: false },
    environment: { backend: 'webgpu', adapter: 'GPU', memoryGB: 8, maxTextureSize: 8192, fallbackReason: null, deviceLost: null },
  }
}

function makeHarness() {
  let visible = false
  let listener: ((snap: PerformanceSnapshot) => void) | null = null
  const calls: boolean[] = []
  const openRail = vi.fn()
  const revealCard = vi.fn()
  const profiler = { panel: false }
  const diagnostics = { open: false }
  const abort = new AbortController()

  const source: PerformanceSource = {
    getPerformanceSnapshot: () => makeSnapshot(visible),
    subscribePerformance: cb => { listener = cb; cb(makeSnapshot(visible)); return () => { listener = null } },
    setDiagnosticsVisible(next: boolean) {
      calls.push(next)
      visible = next
      listener?.(makeSnapshot(visible))
    },
    ignoreRecommendation() {},
    lowerRecommendedTier: () => false,
  }

  const panel = Object.assign(Object.create(PerformancePanel.prototype), {
    element: { hidden: false, isConnected: true, remove: vi.fn() },
    recommendation: { hidden: true, remove: vi.fn() },
    recButtons: [],
    recUnlockEl: { hidden: true },
    inspector: { open: true, revealCard, removeCard: vi.fn(), refreshResets: vi.fn() },
    openRail,
    profiler,
    diagnostics,
    abort,
    panelInView: false,
    syncingHiddenDiagnostics: false,
    wasVisible: false,
    playing: true,
    captured: false,
    qualityDirty: false,
    snapshotDirty: false,
    flushPending: vi.fn(),
    renderSnapshotDom: vi.fn(),
  }) as unknown as {
    configure(source: PerformanceSource): void
    setPanelInView(inView: boolean): void
    dispose(): void
  }

  panel.configure(source)
  return { panel, profiler, diagnostics, calls, openRail, revealCard, getVisible: () => visible, setVisible: (v: boolean) => source.setDiagnosticsVisible(v) }
}

describe('PerformancePanel diagnostics visibility lifecycle', () => {
  it('stops diagnostics sampling when Settings closes with Diagnostics open, preserves fold, and restores F3 first-press open', () => {
    const h = makeHarness()

    // Panel comes into view, user opens Diagnostics fold.
    h.panel.setPanelInView(true)
    h.diagnostics.open = true
    h.setVisible(true)
    h.profiler.panel = true
    expect(h.getVisible()).toBe(true)
    expect(h.profiler.panel).toBe(true)

    h.openRail.mockClear()
    h.revealCard.mockClear()
    h.calls.length = 0

    // Settings panel closes or collapses without user collapsing Diagnostics first.
    h.panel.setPanelInView(false)
    expect(h.profiler.panel).toBe(false)
    expect(h.getVisible()).toBe(false)
    expect(h.calls).toEqual([false])
    expect(h.diagnostics.open).toBe(true)

    // First F3 press toggles false -> true and immediately opens the rail + Settings card.
    h.setVisible(true)
    expect(h.getVisible()).toBe(true)
    expect(h.openRail).toHaveBeenCalledTimes(1)
    expect(h.revealCard).toHaveBeenCalledWith(PerformancePanel.CARD)

    // Panel comes back into view: profiler resumes cleanly without duplicate setDiagnosticsVisible calls.
    h.calls.length = 0
    h.panel.setPanelInView(true)
    expect(h.profiler.panel).toBe(true)
    expect(h.calls).toEqual([])
  })

  it('resumes diagnostics sampling when Settings is manually re-opened while the Diagnostics fold is still open', () => {
    const h = makeHarness()
    h.panel.setPanelInView(true)
    h.diagnostics.open = true
    h.setVisible(true)
    h.panel.setPanelInView(false)
    expect(h.getVisible()).toBe(false)

    h.openRail.mockClear()
    h.revealCard.mockClear()
    h.calls.length = 0

    // User manually opens Settings again (without F3): diagnostics resume without re-opening rail.
    h.panel.setPanelInView(true)
    expect(h.profiler.panel).toBe(true)
    expect(h.getVisible()).toBe(true)
    expect(h.calls).toEqual([true])
    expect(h.openRail).not.toHaveBeenCalled()
    expect(h.revealCard).not.toHaveBeenCalled()
  })

  it('does not cancel an external F3 / ?diag=1 open before the panel has entered view', () => {
    const h = makeHarness()
    // F3 opens Diagnostics while panel is initially closed (panelInView === false).
    h.setVisible(true)
    expect(h.diagnostics.open).toBe(true)
    expect(h.getVisible()).toBe(true)

    // Initial IntersectionObserver callback firing isIntersecting: false must not turn it off.
    h.calls.length = 0
    h.panel.setPanelInView(false)
    expect(h.getVisible()).toBe(true)
    expect(h.calls).toEqual([])
  })

  it('turns off diagnostics sampling on dispose', () => {
    const h = makeHarness()
    h.panel.setPanelInView(true)
    h.diagnostics.open = true
    h.setVisible(true)
    h.calls.length = 0

    h.panel.dispose()
    expect(h.profiler.panel).toBe(false)
    expect(h.getVisible()).toBe(false)
    expect(h.calls).toEqual([false])
  })
})
