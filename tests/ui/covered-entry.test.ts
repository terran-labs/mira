import { afterEach, expect, it, vi } from 'vitest'
import { Mesh, PerspectiveCamera, Scene, error as rendererError } from 'three/webgpu'
import { guardDevice } from '../../src/core/deviceLoss'
import { Game, MANUAL_PREPARE_HARD_MS, MANUAL_PREPARE_SOFT_MS, type CoveredWarm, type System } from '../../src/core/Game'
import { startupReportLines } from '../../src/core/diagnostics'
import { WaterfallMist } from '../../src/world/water/mist'
import { Shell } from '../../src/ui/Shell'

function entry(systems: System[], gpuDone: () => Promise<void>) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const progress = { setAttribute: vi.fn(), remove: vi.fn(), textContent: '' }
  vi.stubGlobal('document', { createElement: () => progress })
  const render = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    systems, scene: new Scene(), renderer: { render, backend: { device: { queue: { onSubmittedWorkDone: gpuDone } } } },
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game, element: { append: vi.fn() }, overlay: {}, waitForEntryWorld: async () => {},
    closeMenu: vi.fn(), showHelp: vi.fn(),
  })
  const entering = shell.enterWithoutFlight()
  return { shell, render, entering, progress }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('keeps the prior mode when covered Auto preparation times out', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const setLevel = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    quality: { governor: { level: 4 }, takePixelRatio() {}, settleCoveredPostBudget() {}, setLevel },
    manualQualityFallbacks: 0,
    warmVisibleQuality: () => new Promise<void>(() => {}),
  })
  const result = game.prepareManualQuality(() => {}, new AbortController().signal, () => {}, false, () => true)
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
  expect(await result).toBe(false)
  expect(game.manualQualityFallbacks).toBe(1)
  expect(setLevel).not.toHaveBeenCalled()
})

it('draws reserved vehicles on both reduced targets before enabling Auto', async () => {
  const targets: string[] = []
  const scene = new Scene()
  const draw = vi.fn()
  const fleet = vi.fn((_all: boolean, submit: () => void) => submit())
  const game = Object.assign(Object.create(Game.prototype), {
    scene, systems: [{ drawReliefFleet: fleet }],
    quality: { governor: { level: 4 }, renderPreset: (level: number, _auto: boolean, shed: boolean) => ({ level, shed, value: () => 1 }) },
    postChain: { warmCovered: async (warm: CoveredWarm, target: { level: number; shed: boolean }) => {
      targets.push(`${target.level}/${target.shed}`); warm.draw()
    } },
  })
  await game.warmAutoRelief({ draw, yieldFrame: async () => {} }, true)
  expect(targets).toEqual(['4/true', '4/false', '3/true', '3/false'])
  expect(fleet).toHaveBeenCalledTimes(4)
  expect(draw).toHaveBeenCalled()
})

it('holds input and stages a changed world until its destination draws are ready', async () => {
  let ready!: () => void, warmed!: () => void
  const ground = { staged: false }
  const closeMenu = vi.fn()
  const shell = Object.assign(Object.create(Shell.prototype), {
    ground, game: { holdDraws: false }, overlay: { inert: false }, closeMenu, showHelp: vi.fn(),
    waitForEntryWorld: () => new Promise<void>(resolve => { ready = resolve }),
    warmEntryGraphics: vi.fn(() => new Promise<void>(resolve => { warmed = resolve })),
  })
  const apply = vi.fn(() => {
    expect(ground.staged).toBe(true)
    expect(shell.game.holdDraws && shell.overlay.inert).toBe(true)
  })
  const entering = shell.enterWithoutFlight(apply)
  await shell.enterWithoutFlight(apply)
  expect(apply).toHaveBeenCalledOnce()
  expect(shell.warmEntryGraphics).not.toHaveBeenCalled()
  ready()
  await Promise.resolve()
  expect(shell.warmEntryGraphics).toHaveBeenCalledOnce()
  expect(closeMenu).not.toHaveBeenCalled()
  warmed()
  await entering
  expect(ground.staged).toBe(false)
  expect(shell.game.holdDraws).toBe(false)
  expect(closeMenu).toHaveBeenCalledOnce()
})

it('opens play when GPU completion never arrives, even after a system fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const laterSystem = vi.fn(async () => {})
  const gpuDone = vi.fn(() => new Promise<void>(() => {}))
  const { shell, entering, progress } = entry([
    { warmCovered: async () => { throw new Error('broken effect') } },
    { warmCovered: laterSystem },
  ], gpuDone)
  await vi.advanceTimersByTimeAsync(2100)
  await entering
  expect(gpuDone).toHaveBeenCalledOnce()
  expect(laterSystem).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(progress.remove).toHaveBeenCalledOnce()
  expect(startupReportLines().join('\n')).toMatch(/GPU completion timed out/)
  expect(startupReportLines().join('\n')).toMatch(/System warm-up failed/)
})

it('opens play after preparation stalls and prevents a late system from drawing', async () => {
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { resume = resolve })
  const { shell, render, entering } = entry([{
    async warmCovered(warm: CoveredWarm) { await waiting; warm.draw() },
  }], async () => {})
  await vi.advanceTimersByTimeAsync(16_000)
  await entering
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  const calls = render.mock.calls.length
  resume()
  await vi.advanceTimersByTimeAsync(5)
  expect(render).toHaveBeenCalledTimes(calls)
  expect(startupReportLines().join('\n')).toMatch(/Entry warm-up timed out/)
})

it('draws distant waterfall mist through the main camera chain before a pinned entry can time out', async () => {
  let mist: WaterfallMist
  const { shell, entering } = entry([{
    drawEntryMist: draw => mist.drawCovered(draw),
    warmCovered: () => new Promise<void>(() => {}),
  }], async () => {})
  const game = shell.game
  game.camera = new PerspectiveCamera()
  game.quality = { governor: { auto: false, level: 4 } }
  mist = new WaterfallMist(game.scene)
  mist.set([{ x: 500, y: 0, z: 500, height: 12 }], 2048)
  mist.update(0, 0, 0)
  const plume = mist.coveredMesh!
  const other = new Mesh()
  game.scene.add(other)
  const draws: boolean[] = []
  game.postChain = { render: (_renderer: unknown, scene: Scene, camera: PerspectiveCamera) => {
    draws.push(game.holdDraws && scene === game.scene && camera === game.camera && plume.visible && other.layers.mask === 0)
  } }
  await vi.advanceTimersByTimeAsync(16_000)
  await entering
  expect(draws[0]).toBe(true)
  expect(plume.visible).toBe(false)
  expect(other.layers.mask).toBe(1)
  expect(game.holdDraws).toBe(false)
  mist.clear()
})

it('keeps a slow WebGL discovery and confirmation covered while both advance', async () => {
  vi.useFakeTimers()
  const pause = () => new Promise<void>(resolve => setTimeout(resolve, 8_000))
  const game = Object.assign(Object.create(Game.prototype), {
    backend: 'webgl', renderer: {}, quality: { governor: { level: 3 } },
    warmEntry: async (_signal: AbortSignal, _deadline: () => number, progress: (label: string) => void) => {
      for (let i = 0; i < 6; i++) {
        await pause()
        progress('Preparing vehicles')
      }
    },
  })
  const finished = vi.fn()
  const run = game.precompile().then(finished)
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 1)
  expect(finished).not.toHaveBeenCalled()
  await vi.runAllTimersAsync()
  await run
  expect(game.incompleteEntryLevel).toBeUndefined()
})

it('prepares the entry preset again before revealing a manual return to an unfinished fleet', async () => {
  vi.useFakeTimers()
  const level = 2
  const game = Object.assign(Object.create(Game.prototype), {
    renderer: {},
    quality: { governor: { level }, getQualityState: () => ({ level, overrides: {}, rung: 0, easing: null }) },
    warmEntry: () => new Promise<void>(() => {}),
  })
  const entry = game.precompile()
  await vi.runAllTimersAsync()
  await entry
  expect(game.manualQualityReady(level)).toBe(false)
  game.warmEntry = async () => {}
  await game.precompile()
  expect(game.manualQualityReady(level)).toBe(true)
})

it('ends covered entry and reports one loss when its pending pipelines reject', async () => {
  const reload = vi.fn(), errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const device = {
    lost: new Promise(() => {}), popErrorScope: async () => null,
    createRenderPipelineAsync: async () => { throw new Error('A valid external Instance reference no longer exists') },
  }
  const { shell, entering } = entry([{
    async warmCovered() {
      await Promise.all([1, 2, 3].map(async id => {
        try { await device.createRenderPipelineAsync() }
        catch (err) { rendererError(`WebGPURenderer: Async render pipeline creation failed (${id}): ${(err as Error).message}`) }
      }))
    },
  }], () => new Promise<void>(() => {}))
  const renderer = shell.game.renderer
  Object.assign(renderer.backend.device, device)
  renderer.onDeviceLost = reload
  guardDevice(renderer)
  // Submit through the same guarded device used by the renderer.
  device.createRenderPipelineAsync = renderer.backend.device.createRenderPipelineAsync
  await vi.advanceTimersByTimeAsync(15_001)
  await entering
  expect(reload).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(errors).not.toHaveBeenCalled()
  expect(warnings.mock.calls.filter(([line]) => String(line).includes('outstanding render pipelines'))).toHaveLength(1)
})

it.each(['dispose', 'deadline'])('releases a cold manual change on %s and prevents a late draw', async reason => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let resume!: () => void
  const stalled = new Promise<void>(resolve => { resume = resolve })
  const draw = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    quality: { governor: { level: 3 }, settleCoveredPostBudget: vi.fn() },
    warmVisibleQuality: async (signal: AbortSignal) => { await stalled; signal.throwIfAborted(); draw() },
  })
  const apply = vi.fn()
  const stop = new AbortController()
  const change = game.prepareManualQuality(apply, stop.signal)
  expect(apply).not.toHaveBeenCalled()
  expect(game.applyingQuality).toBe(true)
  await vi.advanceTimersByTimeAsync(10)
  if (reason === 'dispose') stop.abort()
  else await vi.advanceTimersByTimeAsync(15000)
  await change
  expect(apply).toHaveBeenCalledOnce()
  expect(game.applyingQuality).toBe(false)
  resume()
  await vi.advanceTimersByTimeAsync(1)
  expect(draw).not.toHaveBeenCalled()
})

/** A Game with only what prepareManualQuality touches, its warm held until released. */
function slowManualChange() {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  // A draw stands for building the level's pipelines: none may happen once the change has returned.
  const draws: number[] = []
  let returned = false
  const late = () => draws.filter(at => at === 1).length
  const setLevel = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    quality: { governor: { level: 3 }, settleCoveredPostBudget: vi.fn(), takePixelRatio: vi.fn(), setLevel },
    manualQualityFallbacks: 0,
    warmVisibleQuality: async (signal: AbortSignal) => { await held; signal.throwIfAborted(); draws.push(returned ? 1 : 0) },
  })
  const apply = vi.fn()
  const change = (game.prepareManualQuality(apply, new AbortController().signal) as Promise<void>).then(() => { returned = true })
  return { game, apply, setLevel, change, release, draws, late }
}

it('keeps the veil past the soft deadline until a slow preparation finishes, building nothing after', async () => {
  const { game, apply, setLevel, change, release, draws, late } = slowManualChange()
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_SOFT_MS + 5000)
  expect(game.applyingQuality).toBe(true)
  release()
  await vi.advanceTimersByTimeAsync(10)
  await change
  expect(apply).toHaveBeenCalledOnce()
  expect(draws).toEqual([0])
  expect(setLevel).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(late()).toBe(0)
})

it('returns to the previous level at the hard bound, building nothing after', async () => {
  const { game, setLevel, change, release, late } = slowManualChange()
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
  await change
  expect(game.applyingQuality).toBe(false)
  expect(setLevel).toHaveBeenCalledWith(3)
  expect(game.manualQualityFallbacks).toBe(1)
  release()
  await vi.advanceTimersByTimeAsync(1000)
  expect(late()).toBe(0)
})

it('paces confirmation draws with GPU drains and caps relief pre-warming at thermal status 3', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.stubGlobal('window', { MiraNative: { thermalStatus: () => 3 } })
  const gpuDone = vi.fn(async () => {})
  const scene = new Scene()
  const warmedLevels: number[] = []
  const backend = {
    device: { queue: { onSubmittedWorkDone: gpuDone } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(Promise.resolve())
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
    coveredVariantKey: (preset: { level: number; shed?: boolean }) => `${preset.level}:${preset.shed ? 's' : 'f'}`,
    warmCovered: async (warm: CoveredWarm, preset: { level: number }) => {
      warmedLevels.push(preset.level)
      await warm.yieldFrame('Preparing relief')
      warm.draw()
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [],
    scene,
    backend: 'webgpu',
    postChain,
    quality: {
      governor: { level: 3, auto: true, levelPinned: false },
      renderPreset: (level: number) => ({ level, value: () => 0 }),
    },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  const entryRun = game.precompile()
  await vi.advanceTimersByTimeAsync(500)
  await entryRun
  // At thermal status 3, only the immediate next-lower level (2) is pre-warmed, never levels 1 or 0.
  expect(warmedLevels.length).toBeGreaterThan(0)
  expect(Math.min(...warmedLevels)).toBe(2)
  // GPU queue drains between confirmation draws instead of stacking back-to-back submits.
  expect(gpuDone.mock.calls.length).toBeGreaterThanOrEqual(2)
})
