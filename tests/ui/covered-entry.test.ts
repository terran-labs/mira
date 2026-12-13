import { afterEach, expect, it, vi } from 'vitest'
import { Mesh, PerspectiveCamera, Scene, error as rendererError } from 'three/webgpu'
import { guardDevice } from '../../src/core/deviceLoss'
import { Game, MANUAL_PREPARE_HARD_MS, MANUAL_PREPARE_SOFT_MS, type CoveredWarm, type System } from '../../src/core/Game'
import { startupReportLines } from '../../src/core/diagnostics'
import { WaterfallMist } from '../../src/world/water/mist'
import { Shell } from '../../src/ui/Shell'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'

function loadingAudio() {
  const release = vi.fn()
  return { release, holdLoadingAudio: vi.fn((_options?: { descentSeconds?: number }) => release), cutLoadingFade: vi.fn() }
}

function entry(systems: System[], gpuDone: () => Promise<void>) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const progress = { setAttribute: vi.fn(), remove: vi.fn(), textContent: '' }
  vi.stubGlobal('document', { createElement: () => progress })
  const render = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    systems, scene: new Scene(), canvas: { style: {} }, renderer: { render, backend: { device: { queue: { onSubmittedWorkDone: gpuDone } } } },
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game, element: { append: vi.fn() }, overlay: {}, waitForEntryWorld: async () => {},
    audio: loadingAudio(), closeMenu: vi.fn(), showHelp: vi.fn(),
  })
  const entering = shell.enterWithoutFlight()
  return { shell, render, entering, progress }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function flight() {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const page = { hidden: false, getElementById: () => null }
  vi.stubGlobal('document', page)
  const input = new EventTarget()
  vi.stubGlobal('addEventListener', input.addEventListener.bind(input))
  const galaxy = Object.assign(Object.create(Galaxy.prototype), {
    active: true, gl: { isContextLost: () => false }, options: { worlds: [{ id: 'desert' }] },
    setSurfaceWorld: vi.fn(), choose: vi.fn(), lookOf: vi.fn(), present: { now: 600 }, target: [0, 0, 0],
    startReturn: vi.fn(),
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game: { holdDraws: false }, ground: { staged: false }, overlay: { inert: false, style: { removeProperty: vi.fn() } },
    audio: loadingAudio(), element: { classList: { add: vi.fn(), remove: vi.fn() } }, galaxy, abort: new AbortController(),
    descentPose: vi.fn(() => vi.fn()), waitForEntryWorld: vi.fn(async () => {}),
    warmEntryGraphics: vi.fn(async () => {}), releaseCursor: vi.fn(), closeMenu: vi.fn(), showHelp: vi.fn(),
  })
  return { shell, galaxy, page, input }
}

it('keeps the galaxy pan free of world building and holds the cloud through the last warm draw, even on skip', async () => {
  const { shell, galaxy, input, page } = flight()
  const dive = vi.spyOn(galaxy, 'descend')
  shell.onPrepareWorldArrival = vi.fn(() => expect(shell.audio.release).not.toHaveBeenCalled())
  shell.onWorldArrival = vi.fn(() => expect(shell.audio.release).toHaveBeenCalledOnce())
  let warmed!: () => void
  shell.warmEntryGraphics.mockImplementation(() => new Promise<void>(resolve => { warmed = resolve }))
  const build = vi.fn(() => { shell.started = true; expect(shell.ground.staged).toBe(true) })
  const arriving = shell.descent('desert', build)
  await shell.descent('desert', build)
  expect(shell.audio.holdLoadingAudio).toHaveBeenCalledOnce()
  expect(shell.audio.holdLoadingAudio.mock.invocationCallOrder[0]).toBeLessThan(dive.mock.invocationCallOrder[0])
  expect(shell.game.holdDraws).toBe(true)
  // A slow or hidden tab can exceed the old four-second deadline without drawing the cloud.
  await vi.advanceTimersByTimeAsync(5000)
  expect(build).not.toHaveBeenCalled()
  expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
  expect(shell.descentPose).not.toHaveBeenCalled()
  input.dispatchEvent(new Event('pointerdown'))
  expect(galaxy.flight.start + galaxy.flight.duration).toBe(galaxy.present.now)
  galaxy.flightDone = true
  galaxy.afterDiveDraw()
  page.hidden = true
  await vi.advanceTimersByTimeAsync(16)
  expect(build).not.toHaveBeenCalled()
  page.hidden = false
  galaxy.afterDiveDraw()
  expect(build).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(16)
  expect(build).toHaveBeenCalledOnce()
  expect(galaxy.setSurfaceWorld).toHaveBeenCalledWith('desert')
  expect(shell.waitForEntryWorld).toHaveBeenCalledOnce()
  expect(shell.warmEntryGraphics).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(true)
  expect(shell.overlay.style.opacity).toBeUndefined()
  expect(shell.audio.release).not.toHaveBeenCalled()
  warmed()
  await vi.runAllTimersAsync()
  await arriving
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
})

it('returns a cancelled world switch to a usable lobby without preparing or revealing the destination', async () => {
  const { shell, galaxy } = flight()
  shell.started = true
  const build = vi.fn()
  const arriving = shell.descent('desert', build)
  galaxy.flightDone = true
  galaxy.afterDiveDraw()
  galaxy.home()
  await arriving
  await vi.runAllTimersAsync()
  expect(build).not.toHaveBeenCalled()
  expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
  expect(shell.warmEntryGraphics).not.toHaveBeenCalled()
  expect(shell.closeMenu).not.toHaveBeenCalled()
  expect(shell.game.holdDraws || shell.overlay.inert || shell.dropping).toBe(false)
  expect(shell.audio.release).toHaveBeenCalledOnce()
})

it('takes gesture-only input immediately and joins from the lobby form once the flight is covered', () => {
  const { shell } = flight()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Object.assign(shell, { menuVisible: true, stopAttract: vi.fn(), requestEntryCursor: vi.fn(), unlockAudio: vi.fn(),
    begin: vi.fn(), onPlay: vi.fn(), descent: vi.fn() })
  shell.play(true, false, 13, 'desert')
  expect(shell.requestEntryCursor).toHaveBeenCalledOnce()
  expect(shell.unlockAudio).toHaveBeenCalledOnce()
  expect(shell.begin).not.toHaveBeenCalled()
  expect(shell.onPlay).not.toHaveBeenCalled()
  const [destination, covered] = shell.descent.mock.calls[0]
  expect(destination).toBe('desert')
  covered()
  expect(shell.begin).toHaveBeenCalledOnce()
  expect(shell.onPlay).toHaveBeenCalledWith({ timeOfDay: 13, automatic: false })
})

it('uses the covered entry when returning after Exit World', () => {
  const { shell } = flight()
  const closeMenu = Shell.prototype.closeMenu.bind(shell)
  Object.assign(shell, { started: true, leftWorld: true, enterWithoutFlight: vi.fn() })
  closeMenu()
  expect(shell.enterWithoutFlight).toHaveBeenCalledOnce()
})

it('waits for the room to finish choosing a spot before revealing a deliberate revisit', async () => {
  const { shell } = flight()
  const net = { returnToWorld: vi.fn(), connected: false, arrivalPlacementPending: true, joinStatus: '' }
  Object.assign(shell, { leftWorld: true, sessionNet: () => net })
  const ready = vi.fn()
  const waiting = Shell.prototype['waitForEntryWorld'].call(shell).then(ready)
  expect(net.returnToWorld).toHaveBeenCalledWith(true)
  net.connected = true
  await vi.advanceTimersByTimeAsync(32)
  expect(ready).not.toHaveBeenCalled()
  net.arrivalPlacementPending = false
  await vi.advanceTimersByTimeAsync(32)
  await waiting
  expect(ready).toHaveBeenCalledOnce()
})

it('retires saved pose and marks leftWorld on ejection so returning spawns fresh', () => {
  const { shell } = flight()
  const onLeaveWorld = vi.fn(), ascent = vi.fn(async () => {}), showRoomNotice = vi.fn(), close = vi.fn()
  Object.assign(shell, {
    started: true, leftWorld: false, onLeaveWorld, ascent, showRoomNotice,
    playerPanel: { close },
  })
  Shell.prototype.ejected.call(shell, 'Host', 'none', null)
  expect(shell.leftWorld).toBe(true)
  expect(onLeaveWorld).toHaveBeenCalledOnce()
  expect(ascent).toHaveBeenCalledOnce()
  expect(showRoomNotice).toHaveBeenCalledWith('You were ejected from this world by Host. You can go back in any time.', [])
})

it('holds audio across a direct join without changing when terrain preparation begins', async () => {
  const { shell } = flight()
  let holds = 0
  shell.audio.holdLoadingAudio = () => { holds++; return () => { holds-- } }
  Object.assign(shell, {
    stopAttract: vi.fn(), unlockAudio: vi.fn(), begin: () => { shell.started = true },
    onPlay: () => {
      expect(holds).toBe(1)
      expect(shell.game.holdDraws || shell.ground.staged).toBe(false)
    },
    onPrepareWorldArrival: vi.fn(() => expect(holds).toBe(1)),
    onWorldArrival: vi.fn(() => expect(holds).toBe(0)),
  })
  shell.play(false, true, undefined, 'desert')
  expect(shell.game.holdDraws).toBe(true)
  await vi.runAllTimersAsync()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
})

it('holds input and stages a changed world until its destination draws are ready', async () => {
  let ready!: () => void, warmed!: () => void
  const ground = { staged: false }
  const closeMenu = vi.fn()
  const shell = Object.assign(Object.create(Shell.prototype), {
    ground, audio: loadingAudio(), game: { holdDraws: false }, overlay: { inert: false }, closeMenu, showHelp: vi.fn(),
    waitForEntryWorld: () => new Promise<void>(resolve => { ready = resolve }),
    warmEntryGraphics: vi.fn(() => new Promise<void>(resolve => { warmed = resolve })),
  })
  const apply = vi.fn(() => {
    expect(shell.audio.holdLoadingAudio).toHaveBeenCalledOnce()
    expect(shell.audio.release).not.toHaveBeenCalled()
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
  shell.onPrepareWorldArrival = vi.fn(() => expect(shell.audio.release).not.toHaveBeenCalled())
  shell.onWorldArrival = vi.fn(() => expect(shell.audio.release).toHaveBeenCalledOnce())
  warmed()
  await entering
  expect(ground.staged).toBe(false)
  expect(shell.game.holdDraws).toBe(false)
  expect(closeMenu).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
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

it('finishes progressing vehicle poses before starting the separate scenery budget', async () => {
  const seen: string[] = [], vehicle = new Mesh()
  const { entering } = entry([{
    warmInLobby: true,
    async warmEntryFleet(warm) {
      for (const kind of ['buggy', 'jet', 'hovercraft']) {
        await warm.yieldFrame(kind)
        await new Promise(resolve => setTimeout(resolve, 8_000))
        warm.draw(kind, vehicle, 'bot:' + kind)
        seen.push(kind)
      }
    },
    async warmCovered(warm) {
      for (let i = 0; i < 3; i++) {
        await warm.yieldFrame('Remaining vehicle pose')
        await new Promise(resolve => setTimeout(resolve, 8_000))
        warm.draw('jet', vehicle, 'bot:jet:' + i)
        seen.push('pose')
      }
    },
  }, { async warmCovered() { seen.push('scenery') } }], async () => {})
  await vi.runAllTimersAsync()
  await entering
  expect(seen).toEqual(['buggy', 'jet', 'hovercraft', 'pose', 'pose', 'pose', 'scenery'])
})

it('establishes the world once before selected poses and keeps its scenery and screen effects out of each pose', async () => {
  const actor = new Mesh(), terrain = new Mesh(), calls: string[] = []
  let inPose = false
  const worldWork = vi.fn(() => { expect(inPose).toBe(false) })
  const { shell, entering } = entry([{
    prepareCoveredDraw: worldWork, prepareWorldDraw: worldWork,
  }, {
    warmInLobby: true,
    async warmCovered(warm) {
      for (const kind of ['buggy', 'hovercraft', 'jet']) {
        await warm.yieldFrame(kind)
        inPose = true
        try { warm.draw(kind, actor, kind) } finally { inPose = false }
      }
    },
  }], async () => {})
  const game = shell.game
  game.scene.add(terrain, actor)
  game.postChain = {
    render() {
      expect(inPose).toBe(false)
      calls.push('world')
    },
    drawCoveredVehicle(renderer: object, scene: Scene) {
      expect(renderer).toBe(game.renderer)
      expect(scene).toBe(game.scene)
      expect(terrain.layers.mask).toBe(0)
      expect(actor.layers.mask).not.toBe(0)
      calls.push('vehicle')
      return true
    },
  }
  await vi.runAllTimersAsync()
  await entering
  expect(calls.slice(0, 4)).toEqual(['world', 'vehicle', 'vehicle', 'vehicle'])
  expect(calls.slice(4)).toContain('world')
  expect(terrain.layers.mask).toBe(1)
  expect(worldWork).toHaveBeenCalled()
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

it('overlaps warmCpuDuringBatch with WebGPU batch.ready(), emits Compiling graphics pipelines, and finishes before entry resolves', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const scene = new Scene()
  const labels: string[] = []
  let releasePipeline!: () => void
  let pipelineResolved = false
  const pipelinePromise = new Promise<void>(resolve => {
    releasePipeline = () => { pipelineResolved = true; resolve() }
  })
  let cpuStartedWhilePipelinePending = false
  let cpuFinished = false
  let releaseCpu!: () => void
  const cpuHold = new Promise<void>(resolve => { releaseCpu = resolve })
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {} } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(pipelinePromise)
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
  }
  const system: System = {
    warmCpuDuringBatch: async yieldFrame => {
      cpuStartedWhilePipelinePending = !pipelineResolved
      await yieldFrame('Warming Cyber tyres')
      await cpuHold
      cpuFinished = true
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [system],
    scene,
    backend: 'webgpu',
    postChain,
    quality: { governor: { level: 3, auto: false, levelPinned: true } },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  let entryResolved = false
  const entryRun = game.precompile((label?: string) => { if (label) labels.push(label) }).then(() => { entryResolved = true })
  await vi.advanceTimersByTimeAsync(20)
  // Both batch.ready() and warmCpuDuringBatch are running concurrently, and the label moved to Compiling graphics pipelines.
  expect(labels).toContain('Compiling graphics pipelines')
  expect(cpuStartedWhilePipelinePending).toBe(true)
  expect(entryResolved).toBe(false)
  // Even after GPU pipelines finish, warmEntry must wait for CPU tread hulls before revealing play.
  releasePipeline()
  await vi.advanceTimersByTimeAsync(20)
  expect(cpuFinished).toBe(false)
  expect(entryResolved).toBe(false)
  releaseCpu()
  await vi.advanceTimersByTimeAsync(200)
  await entryRun
  expect(cpuFinished).toBe(true)
  expect(entryResolved).toBe(true)
})

it('still completes warmCpuDuringBatch before entry resolves on WebGL2 with no CoveredPipelines batch', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  let cpuFinished = false
  const labels: string[] = []
  const system: System = {
    warmCpuDuringBatch: async yieldFrame => {
      await yieldFrame('Warming Cyber tyres')
      cpuFinished = true
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [system],
    scene: new Scene(),
    backend: 'webgl',
    quality: { governor: { level: 2, auto: false, levelPinned: true } },
    renderer: { render: vi.fn(), backend: {} },
  })
  const run = game.precompile((label?: string) => { if (label) labels.push(label) })
  await vi.runAllTimersAsync()
  await run
  expect(cpuFinished).toBe(true)
  expect(labels).toContain('Warming Cyber tyres')
})

it('kicks off prefetchEntryFleet when Play enters waitForEntryWorld', async () => {
  const { shell } = flight()
  const prefetchEntryFleet = vi.fn()
  Object.assign(shell.game, { prefetchEntryFleet })
  Object.assign(shell, { sessionNet: () => null })
  const waiting = Shell.prototype['waitForEntryWorld'].call(shell)
  expect(prefetchEntryFleet).toHaveBeenCalledOnce()
  await vi.runAllTimersAsync()
  await waiting
})
