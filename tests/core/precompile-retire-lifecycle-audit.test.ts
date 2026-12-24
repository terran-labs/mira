import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { clearRetired, freeRetired, KEPT_SWEEP_FRAMES, retire, RETIRE_FRAMES, retiredCounts, type RetireRenderer } from '../../src/core/retire'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { LobbyWarm } from '../../src/core/lobbyWarm'
import { guardDevice, LOSS_CONFIRM_MS, runGuarded, type GuardedRenderer } from '../../src/core/deviceLoss'
import { Game } from '../../src/core/Game'

afterEach(() => {
  clearRetired()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('core precompile, retire, LobbyWarm, deviceLoss, and Game lifecycle', () => {
  it('retire.ts periodically evicts stale kept objects once their pipeline gains a live user or disappears, and clearRetired() drains everything', () => {
    clearRetired()
    const meshA = new THREE.Mesh()
    const meshB = new THREE.Mesh()
    const onDisposeA = vi.fn()
    const onDisposeB = vi.fn()
    meshA.addEventListener('dispose', onDisposeA)
    meshB.addEventListener('dispose', onDisposeB)

    const pipeline = { usedTimes: 1 }
    const roA = { object: meshA }
    const renderObjects = new Set([roA])
    const pipelines = new Map([[roA, { pipeline }]])
    const renderer: RetireRenderer = {
      _objects: { _renderObjects: renderObjects },
      _pipelines: { has: (o: object) => pipelines.has(o as typeof roA), get: (o: object) => pipelines.get(o as typeof roA)! },
    }

    retire(meshA)
    for (let i = 0; i < RETIRE_FRAMES; i++) freeRetired(renderer)
    expect(retiredCounts()).toEqual({ pending: 0, kept: 1 })
    expect(onDisposeA).not.toHaveBeenCalled()

    // Another live object later uses the same pipeline, without calling retire() again.
    pipeline.usedTimes = 2
    for (let i = 0; i < KEPT_SWEEP_FRAMES - 1; i++) freeRetired(renderer)
    expect(retiredCounts()).toEqual({ pending: 0, kept: 1 })
    freeRetired(renderer)
    expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })
    expect(onDisposeA).toHaveBeenCalledTimes(1)

    // clearRetired() drains both pending and kept objects cleanly.
    retire(meshB)
    expect(retiredCounts().pending).toBe(1)
    clearRetired()
    expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })
    expect(onDisposeB).toHaveBeenCalledTimes(1)
  })

  it('CoveredPipelines.ready() drains settled promises across repeated run()/ready() cycles', async () => {
    const create = vi.fn((_obj: object, pending: Promise<void>[] | null) => {
      pending?.push(Promise.resolve())
    })
    const backend = { device: {}, createRenderPipeline: create, draw: vi.fn() }
    const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as THREE.WebGPURenderer
    const scene = {}
    const batch = CoveredPipelines.forRenderer(renderer, scene)!
    const ro = { scene, object: {}, material: {}, geometry: {}, pipeline: {} }

    batch.run(true, () => backend.createRenderPipeline(ro, null))
    expect(batch.pendingCount).toBe(1)
    expect(await batch.ready()).toBe(true)
    expect(batch.pendingCount).toBe(0)

    batch.run(true, () => backend.createRenderPipeline(ro, null))
    expect(batch.pendingCount).toBe(1)
    expect(await batch.ready()).toBe(true)
    expect(batch.pendingCount).toBe(0)
  })

  it('LobbyWarm.looks() resets finished/complete when settings change and cancel() cancels queued rAF', async () => {
    const lobby = new LobbyWarm()
    const ctx = {}
    lobby.looks(ctx, 'L2/1/1/1/true')
    lobby.finished = true
    lobby.complete = true

    // Same settings preserve finished state.
    lobby.looks(ctx, 'L2/1/1/1/true')
    expect(lobby.finished).toBe(true)
    expect(lobby.complete).toBe(true)

    // New settings invalidate finished/complete so lobby warming runs again.
    lobby.looks(ctx, 'L4/2/1/2/true')
    expect(lobby.finished).toBe(false)
    expect(lobby.complete).toBe(false)

    // cancel() cancels the scheduled requestAnimationFrame handle immediately.
    const rafCallbacks = new Map<number, FrameRequestCallback>()
    let nextId = 1
    const origRaf = globalThis.requestAnimationFrame
    const origCancel = globalThis.cancelAnimationFrame
    const cancelSpy = vi.fn((id: number) => { rafCallbacks.delete(id) })
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextId++
      rafCallbacks.set(id, cb)
      return id
    }) as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = cancelSpy as typeof cancelAnimationFrame
    try {
      const confirmed = lobby.looks(ctx, 'L4/2/1/2/true')
      lobby.start([{ warmInLobby: true, warmCovered: async () => {} }], confirmed, () => true, () => null, () => {})
      expect(rafCallbacks.size).toBe(1)
      lobby.cancel()
      expect(cancelSpy).toHaveBeenCalledTimes(1)
      expect(rafCallbacks.size).toBe(0)
      await lobby.pending
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancel
    }
  })

  it('deviceLoss clears pending summaryTimer and suppresses delayed holdGpuError throw on intentional renderer.dispose()', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const device = {
      lost: new Promise<{ reason?: string; message?: string }>(() => {}),
      popErrorScope: () => Promise.resolve(null),
      createRenderPipelineAsync: () => Promise.reject(new Error('Instance dropped')),
    }
    const renderer: GuardedRenderer = {
      backend: { device },
      onDeviceLost: vi.fn(),
      dispose: vi.fn(),
    }
    expect(guardDevice(renderer)).toBe(true)

    // Trigger a pipeline cancellation while not yet disposed, then intentionally dispose before 100ms summary timer fires.
    await expect(device.createRenderPipelineAsync()).rejects.toThrow()
    renderer.dispose!()
    vi.advanceTimersByTime(250)
    expect(warnSpy).not.toHaveBeenCalled()

    // A held GPU error during intentional disposal must not throw uncaught after LOSS_CONFIRM_MS.
    const disposingRenderer: GuardedRenderer = {
      backend: {},
      onDeviceLost: vi.fn(),
      dispose: vi.fn(),
      _isDeviceLost: false,
      __miraDisposing: false,
    }
    runGuarded(disposingRenderer, () => {
      throw new Error("Failed to execute 'createBuffer' on 'GPUDevice': destroyed")
    })
    disposingRenderer.__miraDisposing = true
    expect(() => vi.advanceTimersByTime(LOSS_CONFIRM_MS + 50)).not.toThrow()
  })

  it('Game.prepareManualQuality requests every look before its one wait, and draws nothing when aborted during it', async () => {
    const game = Object.create(Game.prototype) as Game
    const g = game as unknown as Record<string, unknown>
    g.scene = new THREE.Scene()
    g.camera = new THREE.PerspectiveCamera()
    g.draws = 0
    g.paused = false
    g.postChain = null
    g.applyingQuality = false
    g.settlingQuality = false
    g.quality = {
      governor: { level: 3 },
      takePixelRatio: () => {},
      settleCoveredPostBudget: () => {},
      markVehicleShadingWarmed: () => {},
      setLevel: () => {},
    }
    let resolveReady!: () => void
    let markReadyCalled!: () => void
    const readyCalled = new Promise<void>(resolve => { markReadyCalled = resolve })
    const batch = {
      run: vi.fn(),
      ready: vi.fn(() => {
        markReadyCalled()
        return new Promise<boolean>(resolve => { resolveReady = () => resolve(true) })
      }),
    }
    vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(batch as unknown as CoveredPipelines)
    g.renderer = { backend: { device: {} } }

    const warmClimbLooks = vi.fn(async () => {})
    g.systems = [{ warmClimbLooks }]

    const origRaf = globalThis.requestAnimationFrame
    const origCancel = globalThis.cancelAnimationFrame
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      queueMicrotask(() => cb(performance.now()))
      return 1
    }) as typeof requestAnimationFrame
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame
    try {
      const controller = new AbortController()
      const phases: string[] = []
      const prep = game.prepareManualQuality(() => {}, controller.signal, p => phases.push(p))
      await readyCalled
      expect(batch.ready).toHaveBeenCalledTimes(1)
      // The first and slowest wait already covers the vehicles: a second one would add its own time.
      expect(warmClimbLooks).toHaveBeenCalledTimes(1)
      const requested = batch.run.mock.calls.length

      // Abort while waiting on batch.ready().
      controller.abort()
      await prep
      const phasesAtAbort = phases.length

      // Now let batch.ready() resolve: no draw and no further progress callback may run.
      resolveReady()
      for (let i = 0; i < 12; i++) await Promise.resolve()
      expect(batch.run.mock.calls.length).toBe(requested)
      expect(batch.ready).toHaveBeenCalledTimes(1)
      expect(phases.length).toBe(phasesAtAbort)
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancel
    }
  })

  it('Game.dispose() is idempotent, pauses loop, disposes systems in reverse order, and clears retired objects', () => {
    const game = Object.create(Game.prototype) as Game
    const g = game as unknown as Record<string, unknown>
    const setLoop = vi.fn()
    const stopAnim = vi.fn()
    const qualityDispose = vi.fn()
    const stopViewport = vi.fn()
    const unparam = vi.fn()
    const climbHoldDispose = vi.fn()
    g.renderer = { setAnimationLoop: setLoop, _animation: { stop: stopAnim } }
    g.started = true
    g.paused = false
    g.disposed = false
    g.systems = []
    g.fixedSystems = []
    g.postPhysicsSystems = []
    g.updateSystems = []
    g.lobbyUpdateSystems = []
    g.renderUpdateSystems = []
    g.prepareWorldDrawSystems = []
    g.profiler = { register: () => {} }
    g.quality = { dispose: qualityDispose }
    g.stopViewportWatch = stopViewport
    g.unparam = unparam
    g.climbHold = { dispose: climbHoldDispose }

    const order: string[] = []
    const sys1 = { dispose: () => { order.push('first') } }
    const sys2 = { dispose: () => { order.push('second'); game.remove(sys2, false) } }
    game.add(sys1)
    game.add(sys2)

    const mesh = new THREE.Mesh()
    const onMeshDispose = vi.fn()
    mesh.addEventListener('dispose', onMeshDispose)
    retire(mesh)

    game.dispose()
    expect(order).toEqual(['second', 'first'])
    expect(setLoop).toHaveBeenCalledWith(null)
    expect(stopAnim).toHaveBeenCalledTimes(1)
    expect(qualityDispose).toHaveBeenCalledTimes(1)
    expect(stopViewport).toHaveBeenCalledTimes(1)
    expect(unparam).toHaveBeenCalledTimes(1)
    expect(climbHoldDispose).toHaveBeenCalledTimes(1)
    expect(onMeshDispose).toHaveBeenCalledTimes(1)
    expect(retiredCounts()).toEqual({ pending: 0, kept: 0 })

    // Second call is an idempotent no-op.
    game.dispose()
    expect(order).toEqual(['second', 'first'])
    expect(qualityDispose).toHaveBeenCalledTimes(1)
  })
})
