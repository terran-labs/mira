import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Object3D, WebGPURenderer } from 'three/webgpu'
import { GlassTiming } from '../../src/fx/post/glassTiming'
import { Inspector } from '../../src/ui/inspector/Inspector'
import { Minimap } from '../../src/ui/Minimap'
import { ParamPanel } from '../../src/ui/ParamPanel'

describe('liquid glass, inspector, minimap, and param panel disposal lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('ignores in-flight GPU timestamp resolutions after GlassTiming.reset()', async () => {
    let resolvePending!: () => void
    const backend = {
      trackTimestamp: false,
      device: { features: { has: (f: string) => f === 'timestamp-query' } },
      getTimestampUID: (ctx: unknown) => String(ctx),
      hasTimestampQuery: () => true,
      getTimestamp: () => 2.75,
      resolveTimestampsAsync: () => new Promise<void>(r => { resolvePending = r }),
    }
    const quad = { onAfterRender: () => {} } as unknown as Object3D
    const renderer = { backend, _currentRenderContext: 'ctx-blur-1' } as unknown as WebGPURenderer
    const pipeline = { render: () => { quad.onAfterRender(renderer as never, null as never, null as never, null as never, null as never, null as never) } }

    const timing = new GlassTiming()
    timing.monitoring = true
    timing.draw(renderer, pipeline, [{ _quadMesh: quad }])
    // Graph released / disposed while timestamp promise is still in flight.
    timing.reset()
    resolvePending()
    await Promise.resolve()
    await Promise.resolve()

    expect(timing.ms).toBeNull()
    expect(timing.sampledAt).toBe(-Infinity)
  })

  it('disconnects Inspector contentWatch ResizeObserver and cancels queued fitFrame on dispose()', () => {
    const cancelRaf = vi.fn()
    const rafCallbacks: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { rafCallbacks.push(cb); return rafCallbacks.length })
    vi.stubGlobal('cancelAnimationFrame', cancelRaf)

    const contentWatch = { disconnect: vi.fn() }
    const abort = new AbortController()
    const fakeInspector = Object.create(Inspector.prototype) as Record<string, unknown>
    Object.assign(fakeInspector, {
      contentWatch,
      abort,
      searchFrame: 0,
      fitFrame: 0,
      revealFrame: 0,
      fitQueued: false,
      moving: new Map(),
      activeTimers: new Set(),
      unsubscribe: vi.fn(),
      settle: vi.fn(),
      reflow: vi.fn(),
      tooltip: { remove: vi.fn() },
      element: { remove: vi.fn() },
      placeholder: { remove: vi.fn() },
      flagged: null,
    })

    ;(fakeInspector as { queueFit(keep: HTMLElement | null): void }).queueFit(null)
    expect(rafCallbacks.length).toBe(1)

    ;(fakeInspector as { dispose(): void }).dispose()
    expect(contentWatch.disconnect).toHaveBeenCalledTimes(1)
    expect(cancelRaf).toHaveBeenCalledWith(1)
    expect(abort.signal.aborted).toBe(true)

    // Even if a queued callback executes late, it must bail without touching DOM layout.
    rafCallbacks[0](16)
    expect(fakeInspector.reflow).not.toHaveBeenCalled()
  })

  it('zeroes Minimap canvas backing stores and sprite caches on dispose()', () => {
    const makeCanvas = (w: number, h: number) => ({ width: w, height: h }) as HTMLCanvasElement
    const shadow = makeCanvas(32, 32)
    const glow = makeCanvas(64, 64)
    const aura = makeCanvas(48, 48)
    const canvas = makeCanvas(160, 160)
    const marks = makeCanvas(320, 320)
    const base = makeCanvas(160, 160)
    const resize = { disconnect: vi.fn() }
    const stopWatchingLayers = vi.fn()
    const unsubscribe = vi.fn()
    const unwatchRatio = vi.fn()
    const element = { remove: vi.fn() }

    const fakeMap = Object.create(Minimap.prototype) as Record<string, unknown>
    Object.assign(fakeMap, {
      stopWatchingLayers,
      unsubscribe,
      resize,
      unwatchRatio,
      element,
      canvas,
      marks,
      base,
      shadows: new Map([[1, shadow]]),
      glows: new Map([['#fff', glow]]),
      auras: new Map([['#0ff', aura]]),
      canvasCtx: {},
      marksCtx: {},
      slots: [{}],
      count: 1,
      self: {},
    })

    ;(fakeMap as { dispose(): void }).dispose()
    expect(stopWatchingLayers).toHaveBeenCalledTimes(1)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(resize.disconnect).toHaveBeenCalledTimes(1)
    expect(unwatchRatio).toHaveBeenCalledTimes(1)
    expect(element.remove).toHaveBeenCalledTimes(1)
    for (const c of [canvas, marks, base, shadow, glow, aura]) {
      expect(c.width).toBe(0)
      expect(c.height).toBe(0)
    }
    expect((fakeMap.shadows as Map<unknown, unknown>).size).toBe(0)
    expect((fakeMap.glows as Map<unknown, unknown>).size).toBe(0)
    expect((fakeMap.auras as Map<unknown, unknown>).size).toBe(0)
    expect((fakeMap.slots as unknown[]).length).toBe(0)
  })

  it('disposes ParamPanel idempotently and clears pane maps via hide()', () => {
    const built = { dispose: vi.fn() }
    const unsubscribe = vi.fn()
    const element = { hidden: false, remove: vi.fn() }
    const fakePanel = Object.create(ParamPanel.prototype) as Record<string, unknown>
    Object.assign(fakePanel, {
      unsubscribe,
      element,
      built,
      folders: new Map([['Graphics', {}]]),
      bindings: new Map([['hud.glass', {}]]),
      known: new Set(['hud.glass']),
    })

    ;(fakePanel as { dispose(): void }).dispose()
    ;(fakePanel as { dispose(): void }).dispose()
    expect(built.dispose).toHaveBeenCalledTimes(1)
    expect(fakePanel.built).toBeNull()
    expect((fakePanel.folders as Map<unknown, unknown>).size).toBe(0)
    expect((fakePanel.bindings as Map<unknown, unknown>).size).toBe(0)
    expect((fakePanel.known as Set<unknown>).size).toBe(0)
    expect(element.remove).toHaveBeenCalledTimes(2)
  })
})
