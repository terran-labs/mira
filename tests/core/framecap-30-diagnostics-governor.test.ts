import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { diagnosticReport } from '../../src/core/diagnosticReport'
import { formatStartup, type StartupTiming } from '../../src/core/diagnostics'
import { setFieldSwitch } from '../../src/core/fieldSwitches'
import { flashSwitches } from '../../src/core/flashSwitches'
import type { PerformanceSnapshot } from '../../src/core/performance'
import { buildLadder, effectiveFrameCapHz, frameCap, QualityController } from '../../src/core/quality'
import { PerformancePanel } from '../../src/ui/PerformancePanel'

function stubControllerGlobals() {
  const entries = new Map<string, string>()
  const storage = {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => { entries.set(k, v) },
    removeItem: (k: string) => { entries.delete(k) },
  }
  vi.stubGlobal('window', {
    sessionStorage: storage,
    localStorage: storage,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  })
  vi.stubGlobal('document', {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => ({ style: {}, hidden: false, remove() {} }),
    body: { append() {} },
  })
  vi.stubGlobal('navigator', { userAgent: 'Desktop', maxTouchPoints: 0 })
  vi.stubGlobal('location', { search: '', href: 'https://mira.cc/' })
  vi.stubGlobal('history', { state: null, replaceState: () => {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
}

function makeSnapshot(overrides: Partial<PerformanceSnapshot> = {}): PerformanceSnapshot {
  const base = buildLadder(3)[0]
  return {
    visible: true,
    quality: { ...base, level: 3, rung: 0, rungs: 4, auto: true, targetFps: 60 },
    levelPinned: false,
    qualityReason: 'start',
    qualityChanges: 0,
    qualityLevelChanges: 0,
    history: [],
    recommendation: null,
    environment: {
      backend: 'webgpu',
      backendReason: 'webgpu',
      adapter: 'apple metal-3',
      adapterVendor: 'apple',
      adapterArchitecture: 'apple-gpu',
      memoryGB: 16,
      maxTextureSize: 8192,
      fallbackReason: null,
      deviceLost: null,
    },
    displayHz: 60,
    ...overrides,
  }
}

afterEach(() => {
  flashSwitches.frameCap30 = false
  params.set(frameCap.def.id, 60)
  params.set('gfx.quality', 3)
  params.set('gfx.auto', true)
  vi.unstubAllGlobals()
})

describe('?frameCap=30 diagnostics report, card display and live governor sync', () => {
  it('reports 30 FPS in effectiveFrameCapHz() and diagnosticReport() when ?frameCap=30 is active', () => {
    params.set(frameCap.def.id, 60)
    flashSwitches.frameCap30 = false
    expect(effectiveFrameCapHz()).toBe(60)
    expect(diagnosticReport(makeSnapshot(), 'buggy-syn3h', [], 'alpine.4', 'Alpine', undefined, [])).toContain('Display refresh: 60 Hz; frame rate cap 60 FPS')

    flashSwitches.frameCap30 = true
    expect(effectiveFrameCapHz()).toBe(30)
    expect(diagnosticReport(makeSnapshot(), 'buggy-syn3h', [], 'alpine.4', 'Alpine', undefined, [])).toContain('Display refresh: 60 Hz; frame rate cap 30 FPS')

    flashSwitches.frameCap30 = false
    params.set(frameCap.def.id, 0)
    expect(effectiveFrameCapHz()).toBe(0)
    expect(diagnosticReport(makeSnapshot(), 'buggy-syn3h', [], 'alpine.4', 'Alpine', undefined, [])).toContain('Display refresh: 60 Hz; frame rate cap none')
  })

  it('renders (30 FPS cap) in PerformancePanel Diagnostics Display refresh row when ?frameCap=30 is active', () => {
    const makeEl = () => ({
      textContent: '',
      hidden: false,
      className: '',
      type: '',
      checked: false,
      disabled: false,
      classList: { add: () => {}, remove: () => {}, toggle: () => {} },
      setAttribute: () => {},
      addEventListener: () => {},
      append: () => {},
      querySelector: () => null,
    })
    vi.stubGlobal('document', { createElement: () => makeEl() })
    const metricListEl = makeEl()
    const panel = Object.assign(Object.create(PerformancePanel.prototype), {
      renderBlankFrames: () => {},
      renderStatus: () => {},
      longFramesEl: makeEl(),
      frameLineEl: makeEl(),
      thermalLineEl: makeEl(),
      chartEl: makeEl(),
      historyEl: makeEl(),
      metricListEl,
      metricRows: new Map<string, { value: { textContent: string }; index: number }>(),
      recoveryEl: makeEl(),
      reloadBtn: makeEl(),
      abort: new AbortController(),
    })

    const snap = makeSnapshot({ displayHz: 60 })
    params.set(frameCap.def.id, 60)
    flashSwitches.frameCap30 = false
    panel.renderSnapshotDom(snap)
    expect(panel.metricRows.get('Display refresh')?.value.textContent).toBe('60 Hz (60 FPS cap)')

    flashSwitches.frameCap30 = true
    panel.renderSnapshotDom(snap)
    expect(panel.metricRows.get('Display refresh')?.value.textContent).toBe('60 Hz (30 FPS cap)')

    flashSwitches.frameCap30 = false
    panel.renderSnapshotDom(snap)
    expect(panel.metricRows.get('Display refresh')?.value.textContent).toBe('60 Hz (60 FPS cap)')
  })

  it('syncs QualityController governor frame cap live (60 -> 30 -> 60), avoids false slow drops, and cleans up on dispose', () => {
    stubControllerGlobals()
    params.set(frameCap.def.id, 60)
    flashSwitches.frameCap30 = false

    const controller = new QualityController()
    const seenTargetFps: number[] = []
    controller.subscribePerformance(snap => seenTargetFps.push(snap.quality.targetFps))

    // Mark loading complete with one normal frame.
    controller.frame({ frameMs: 16.7, fps: 60, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1 }, true)
    expect(controller.governor.frameCap).toBe(60)
    expect(controller.getPerformanceSnapshot().quality.targetFps).toBe(60)

    const startLevel = controller.governor.level
    const startRung = controller.governor.rung

    // Toggle ?frameCap=30 ON live via Field Switches.
    setFieldSwitch('frameCap30', true)
    expect(controller.governor.frameCap).toBe(30)
    expect(controller.getPerformanceSnapshot().quality.targetFps).toBe(30)
    expect(seenTargetFps.at(-1)).toBe(30)

    // Sustained 33.3 ms frames at 30 fps cap must not cause slow-device quality downgrades.
    for (let i = 0; i < 320; i++) {
      controller.frame({ frameMs: 33.3, fps: 30, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1 }, true)
    }
    expect(controller.governor.level).toBe(startLevel)
    expect(controller.governor.rung).toBe(startRung)

    // Toggle ?frameCap=30 OFF live: governor returns to 60 fps cap.
    setFieldSwitch('frameCap30', false)
    expect(controller.governor.frameCap).toBe(60)
    expect(controller.getPerformanceSnapshot().quality.targetFps).toBe(60)
    expect(seenTargetFps.at(-1)).toBe(60)

    // Dispose must unsubscribe from onFieldSwitches cleanly (no stale listener mutations).
    const countBeforeDispose = seenTargetFps.length
    controller.dispose()
    setFieldSwitch('frameCap30', true)
    expect(controller.governor.frameCap).toBe(60)
    expect(seenTargetFps.length).toBe(countBeforeDispose)
    setFieldSwitch('frameCap30', false)
  })

  it('refreshes formatStartup() output when sampledTextures is populated without new phases', () => {
    const timing: StartupTiming = { phases: [{ name: 'init', startMs: 0, endMs: 10, ms: 10 }] }
    const before = formatStartup(timing)
    expect(before).not.toContain('textures per shader:')
    timing.sampledTextures = 17
    const after = formatStartup(timing)
    expect(after).toContain('textures per shader: 17')
  })
})
