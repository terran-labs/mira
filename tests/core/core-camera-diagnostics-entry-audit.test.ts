import { afterEach, describe, expect, it, vi } from 'vitest'
import { BlankFrameRecorder } from '../../src/core/blankFrames'
import { diagnosticReport } from '../../src/core/diagnosticReport'
import { beginShaderTiming, endShaderTiming, resetShaderDiagnostics, shaderReportLines } from '../../src/core/diagnosticShaders'
import {
  cancelStartupPlayRequest,
  formatStartup,
  installRenderDiagnostics,
  readNavigationTiming,
  recordEntryStep,
  recordInitialTerrainGeneration,
  recordStartupPhase,
  recordStartupPlayRequest,
  recordStartupPrecompile,
  startupTiming,
} from '../../src/core/diagnostics'
import { HitchEvidence } from '../../src/core/hitchEvidence'
import { LongFrames } from '../../src/core/longFrames'
import { PerformanceHistory } from '../../src/core/performanceHistory'
import { RecentEvents } from '../../src/core/recentEvents'
import { onRescue, reportRescue } from '../../src/core/rescueLog'
import { headingOf, reseatPosition } from '../../src/core/worldEntry'
import type { EffectiveQuality, FrameMetrics } from '../../src/core/quality'
import type { PerformanceSnapshot } from '../../src/core/performance'

function qualityFixture(overrides: Partial<EffectiveQuality> = {}): EffectiveQuality {
  return {
    level: 2,
    auto: false,
    rung: 0,
    rungs: 1,
    targetFps: 60,
    renderScale: 1,
    pixelRatio: 1,
    shadows: true,
    shadowMapSize: 1024,
    shadowCascades: 2,
    shadowDistance: 120,
    vegetation: 1,
    foliageDetail: 1,
    terrainDistance: 1,
    terrainSegments: 1,
    clouds: true,
    cloudSteps: 16,
    refraction: false,
    post: true,
    bloom: true,
    ao: false,
    gi: false,
    ssr: false,
    taau: false,
    ...overrides,
  } as EffectiveQuality
}

function frameMetrics(overrides: Partial<FrameMetrics> = {}): FrameMetrics {
  return {
    fps: 20,
    firstFrameMs: 100,
    frameMs: 50,
    physicsMs: 2,
    drawCalls: 40,
    triangles: 10000,
    ...overrides,
  }
}

describe('core camera, entry, diagnostics, and perf edge audit', () => {
  const savedPhases = startupTiming.phases.slice()
  const savedInitialTerrainMs = startupTiming.initialTerrainMs
  const savedPlayRequestMs = startupTiming.playRequestMs
  const savedFirstRevealMs = startupTiming.firstRevealMs
  const savedFirstPlayableMs = startupTiming.firstPlayableFrameMs
  const savedEntryPrecompileMs = startupTiming.entryPrecompileMs
  const savedEntrySteps = startupTiming.entrySteps?.slice()
  const savedNavigation = startupTiming.navigation

  afterEach(() => {
    resetShaderDiagnostics()
    startupTiming.phases.length = 0
    startupTiming.phases.push(...savedPhases)
    startupTiming.initialTerrainMs = savedInitialTerrainMs
    startupTiming.playRequestMs = savedPlayRequestMs
    startupTiming.firstRevealMs = savedFirstRevealMs
    startupTiming.firstPlayableFrameMs = savedFirstPlayableMs
    startupTiming.entryPrecompileMs = savedEntryPrecompileMs
    startupTiming.entrySteps = savedEntrySteps ? savedEntrySteps.slice() : undefined
    startupTiming.navigation = savedNavigation
    vi.restoreAllMocks()
  })

  it('reseatPosition and headingOf sanitize non-finite coordinates, terrain heights, clearance, and quaternions', () => {
    const pos = reseatPosition(
      { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NEGATIVE_INFINITY },
      { heightAt: () => Number.NaN, liquidHeightAt: () => Number.NaN },
      Number.NaN,
    )
    expect(Number.isFinite(pos.x)).toBe(true)
    expect(Number.isFinite(pos.y)).toBe(true)
    expect(Number.isFinite(pos.z)).toBe(true)
    expect(pos.x).toBe(0)
    expect(pos.z).toBe(0)
    expect(pos.y).toBeGreaterThan(0)

    expect(headingOf({ x: Number.NaN, y: 0, z: 0, w: 1 })).toBe(0)
    expect(headingOf({ x: 0, y: Number.POSITIVE_INFINITY, z: 0, w: 1 })).toBe(0)
  })

  it('BlankFrameRecorder caps per-frame device errors and ignores device.lost after dispose', async () => {
    let errorListener: ((event: Event) => void) | undefined
    let resolveLost!: () => void
    const lost = new Promise<void>(resolve => { resolveLost = resolve })
    const device = {
      addEventListener: (_type: string, fn: (event: Event) => void) => { errorListener = fn },
      removeEventListener: vi.fn(),
      lost,
    }
    const renderer = {
      domElement: { width: 100, height: 100 },
      getPixelRatio: () => 1,
      setSize: () => {},
      setPixelRatio: () => {},
      copyFramebufferToTexture: () => {},
      backend: { isWebGPUBackend: true, device },
    }
    const recorder = new BlankFrameRecorder(renderer as never, {
      level: () => 2,
      rung: () => 0,
      reason: () => 'test',
      samples: () => 1,
      refraction: () => 'off',
    })
    for (let i = 0; i < 100; i++) {
      errorListener?.({ type: 'uncapturederror', error: { message: `err-${i}` } } as unknown as Event)
    }
    const currentErrors = (recorder as unknown as { current: { deviceErrors: string[]; deviceLost: boolean } }).current.deviceErrors
    expect(currentErrors.length).toBeLessThanOrEqual(20)

    recorder.dispose()
    resolveLost()
    await Promise.resolve()
    const currentLost = (recorder as unknown as { current: { deviceLost: boolean } }).current.deviceLost
    expect(currentLost).toBe(false)
  })

  it('endShaderTiming resists unmatched depth underflow and non-finite timestamps', () => {
    resetShaderDiagnostics()
    // Unmatched end calls must not drive depth negative and break subsequent wall time.
    endShaderTiming('Node build', 0, 10, 15)
    endShaderTiming('Node build', 0, Number.NaN, 20)
    endShaderTiming('Node build', 0, 10, Number.POSITIVE_INFINITY)

    const phase = beginShaderTiming()
    endShaderTiming('Render pipeline', phase, 100, 125)

    const report = shaderReportLines().join('\n')
    expect(report).not.toContain('NaN')
    expect(report).not.toContain('Infinity')
    expect(report).toContain('Whole session · 25.0 ms tracked wall time')
  })

  it('diagnostics bounds phase and entryStep growth, ignores non-finite timings, and formats cleanly', () => {
    startupTiming.phases.length = 0
    startupTiming.initialTerrainMs = undefined
    startupTiming.firstRevealMs = undefined
    startupTiming.firstPlayableFrameMs = undefined
    startupTiming.playRequestMs = undefined
    startupTiming.entryPrecompileMs = undefined
    startupTiming.entrySteps = undefined

    recordInitialTerrainGeneration(Number.NaN)
    recordInitialTerrainGeneration(-5)
    expect(startupTiming.initialTerrainMs).toBeUndefined()
    recordInitialTerrainGeneration(42)
    expect(startupTiming.initialTerrainMs).toBe(42)

    for (let i = 0; i < 300; i++) {
      recordStartupPhase(`phase-${i}`, i === 0 ? Number.NaN : i, undefined, i === 0 ? Number.POSITIVE_INFINITY : i + 1)
    }
    expect(startupTiming.phases.length).toBe(256)
    expect(startupTiming.phases[0].startMs).toBe(0)
    expect(startupTiming.phases[0].ms).toBe(0)

    recordStartupPlayRequest()
    recordStartupPrecompile(Number.NaN)
    recordStartupPrecompile(-10)
    expect(startupTiming.entryPrecompileMs).toBeUndefined()
    recordStartupPrecompile(15)
    expect(startupTiming.entryPrecompileMs).toBe(15)

    recordEntryStep('before world wait', Number.NaN)
    expect(startupTiming.entrySteps).toBeUndefined()
    for (let i = 0; i < 150; i++) recordEntryStep('world', (startupTiming.playRequestMs ?? 0) + i)
    expect((startupTiming.entrySteps as readonly unknown[] | undefined)?.length).toBe(128)
    cancelStartupPlayRequest()

    const formatted = formatStartup({
      phases: [{ name: 'bad', startMs: Number.NaN, endMs: Number.POSITIVE_INFINITY, ms: Number.NaN }],
      navigation: {
        responseEndMs: Number.NaN,
        domContentLoadedMs: Number.POSITIVE_INFINITY,
        loadEventMs: 0,
        scripts: 1,
        scriptBytes: Number.NaN,
        lastScriptEndMs: Number.NaN,
      },
    })
    expect(formatted).not.toContain('NaN')
    expect(formatted).not.toContain('Infinity')

    vi.spyOn(performance, 'getEntriesByType').mockImplementation((type: string) => {
      if (type === 'navigation') return [{ responseEnd: Number.NaN, domContentLoadedEventEnd: 12, loadEventEnd: 24 }] as never
      return [{ initiatorType: 'script', name: 'app.js', transferSize: Number.NaN, encodedBodySize: 2048, responseEnd: Number.NaN }] as never
    })
    const nav = readNavigationTiming()
    expect(nav?.responseEndMs).toBe(0)
    expect(nav?.scriptBytes).toBe(2048)
    expect(nav?.lastScriptEndMs).toBe(0)

    // installRenderDiagnostics must work in headless Node without window/location globals.
    const setPerformanceEnvironment = vi.fn()
    const setDiagnosticsVisible = vi.fn()
    const fakeGame = {
      renderer: undefined,
      backend: 'WebGPU',
      canvas: { width: 100, height: 100 },
      performance: { firstFrameMs: 0, drawCalls: 0 },
      tick: 0,
      fps: 60,
      quality: { setPerformanceEnvironment, setDiagnosticsVisible },
    }
    expect(() => installRenderDiagnostics(fakeGame as never)).not.toThrow()
    expect(setPerformanceEnvironment).toHaveBeenCalledTimes(1)
  })

  it('diagnosticReport tolerates non-finite timeOrigin and unsupported shortOffset locale options', () => {
    const origTimeOrigin = Object.getOwnPropertyDescriptor(performance, 'timeOrigin')
    Object.defineProperty(performance, 'timeOrigin', { configurable: true, value: Number.NaN })
    const toLocaleSpy = vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(() => {
      throw new RangeError('shortOffset unsupported')
    })
    const snapshot: PerformanceSnapshot = {
      visible: true,
      quality: qualityFixture(),
      levelPinned: false,
      qualityReason: 'start',
      history: [],
      recommendation: null,
      environment: {
        backend: 'WebGPU',
        adapter: null,
        memoryGB: null,
        maxTextureSize: null,
        fallbackReason: null,
        deviceLost: null,
      },
    }
    try {
      const text = diagnosticReport(snapshot, 'buggy', [], 'TestWorld', 'alpine', undefined, [])
      expect(text).toContain('Mira diagnostics v2')
      expect(text).toContain('session started unavailable')
      expect(text).not.toContain('Invalid Date')
      expect(toLocaleSpy).toHaveBeenCalled()
    } finally {
      if (origTimeOrigin) Object.defineProperty(performance, 'timeOrigin', origTimeOrigin)
    }
  })

  it('PerformanceHistory ignores non-finite pipeline/frame metrics and zero targetFps without NaN poisoning', () => {
    const history = new PerformanceHistory()
    history.observe({ ...frameMetrics(), pipelinesLive: Number.NaN, pipelinesFresh: Number.NaN }, true)
    expect(history.pipelines).toBeNull()
    history.observe({ ...frameMetrics(), pipelinesLive: 5, pipelinesFresh: 2 }, true)
    expect(history.pipelines).toEqual({ live: 5, created: 2 })
    history.observe({ ...frameMetrics(), pipelinesLive: 5, pipelinesFresh: Number.NaN }, true)
    expect(history.pipelines).toEqual({ live: 5, created: 2 })

    const zeroFpsQuality = qualityFixture({ targetFps: 0 })
    for (let i = 0; i < 20; i++) {
      history.sample(frameMetrics({
        frameMs: 50,
        physicsMs: i === 0 ? Number.NaN : 2,
        drawCalls: i === 1 ? Number.POSITIVE_INFINITY : 40,
        triangles: i === 2 ? -5 : 1000,
      }), true, zeroFpsQuality)
    }
    expect(history.history.length).toBe(1)
    const pt = history.history[0]
    expect(Number.isFinite(pt.physicsMs)).toBe(true)
    expect(Number.isFinite(pt.drawCalls)).toBe(true)
    expect(Number.isFinite(pt.triangles)).toBe(true)
    expect(history.recommendation).toBeNull()
  })

  it('LongFrames resists non-finite timestamps/cursors, guards finish when paused, and disposes evidence', () => {
    const lf = new LongFrames(false)
    lf.begin(Number.NaN, 1, 'WebGPU', 2, 'buggy')
    lf.finish(100) // inactive: must not corrupt state

    lf.begin(100, 1, 'WebGPU', 2, 'buggy')
    lf.renderContext('playing')
    lf.recordSpan('bad-nan', Number.NaN, 110)
    lf.recordSpan('bad-neg', 120, 110)
    lf.recordSpan('good', 100, 112)
    lf.finish(120)
    lf.begin(160, 2, 'WebGPU', 2, 'buggy') // 60 ms interval (> 33.3 ms threshold)

    const badRead = lf.read(Number.NaN)
    expect(badRead.lost).toBe(0)
    expect(badRead.frames.length).toBe(1)
    expect(badRead.frames[0].spans.find(s => s.name === 'good')?.ms).toBe(12)
    expect(badRead.frames[0].spans.every(s => Number.isFinite(s.ms) && s.ms >= 0)).toBe(true)

    const badIntervals = lf.readHitchIntervals(Number.NEGATIVE_INFINITY)
    expect(badIntervals.lost).toBe(0)
    expect(badIntervals.frames.length).toBe(1)

    lf.dispose()
  })

  it('RecentEvents ignores NaN pixelRatio, clamps negative dt, and removes listeners on dispose', () => {
    const winListeners = new Map<string, Set<EventListener>>()
    const docListeners = new Map<string, Set<EventListener>>()
    const origWindow = globalThis.window
    const origDocument = globalThis.document
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        innerWidth: 1280,
        innerHeight: 720,
        addEventListener: (t: string, fn: EventListener) => {
          const set = winListeners.get(t) ?? new Set()
          set.add(fn)
          winListeners.set(t, set)
        },
        removeEventListener: (t: string, fn: EventListener) => { winListeners.get(t)?.delete(fn) },
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        visibilityState: 'visible',
        addEventListener: (t: string, fn: EventListener) => {
          const set = docListeners.get(t) ?? new Set()
          set.add(fn)
          docListeners.set(t, set)
        },
        removeEventListener: (t: string, fn: EventListener) => { docListeners.get(t)?.delete(fn) },
      },
    })
    try {
      const events = new RecentEvents()
      events.note('baseline')
      for (let i = 0; i < 60; i++) events.pixelRatio(Number.NaN)
      events.pixelRatio(0)
      events.pixelRatio(-2)
      const list = events.within(10, 0) // t < event.t clamps dt to 0.0 s (never "--0.1 s")
      expect(list.length).toBe(1)
      expect(list[0]).toBe('-0.0 s baseline')
      expect(events.within(Number.NaN)).toEqual([])

      expect(winListeners.get('resize')?.size).toBe(1)
      expect(winListeners.get('mira:quality')?.size).toBe(1)
      expect(docListeners.get('visibilitychange')?.size).toBe(1)
      events.dispose()
      expect(winListeners.get('resize')?.size).toBe(0)
      expect(winListeners.get('mira:quality')?.size).toBe(0)
      expect(docListeners.get('visibilitychange')?.size).toBe(0)
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: origWindow })
      Object.defineProperty(globalThis, 'document', { configurable: true, value: origDocument })
    }
  })

  it('reportRescue isolates throwing listeners so remaining listeners still receive the rescue', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const seen: string[] = []
    const unsub1 = onRescue(() => { throw new Error('listener boom') })
    const unsub2 = onRescue(cause => { seen.push(cause) })
    try {
      expect(() => reportRescue('underground')).not.toThrow()
      expect(seen).toEqual(['underground'])
      expect(errSpy).toHaveBeenCalled()
    } finally {
      unsub1()
      unsub2()
    }
  })

  it('HitchEvidence stops probing after dispose and ignores late queue completions', async () => {
    let resolveWork!: () => void
    const queue = {
      onSubmittedWorkDone: () => new Promise<void>(resolve => { resolveWork = resolve }),
    }
    const evidence = new HitchEvidence(true)
    const token = evidence.probe(queue, 1, 1000)
    expect(token).not.toBeNull()
    evidence.dispose()
    expect(evidence.probe(queue, 2, 2000)).toBeNull()
    resolveWork()
    await Promise.resolve()
    expect(token?.latencyMs).toBeNull()
  })
})
