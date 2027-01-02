import { Group, Mesh, MeshBasicMaterial, Scene } from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { Game } from '../../src/core/Game'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { lobbyVehiclePreload, lobbyWorldPreload, vehicleShading } from '../../src/core/quality'
import { defaultForChannel } from '../../shared/params'
import { drawLobbyLook, warmVehicleLooks } from '../../src/core/lobbyWarm'
import { curveParam, syncCurveObject } from '../../src/world/curve'
import { attachWaterHalf } from '../../src/world/water/sideOfSurface'

afterEach(() => {
  lobbyWorldPreload.value = lobbyWorldPreload.def.default
  lobbyVehiclePreload.value = lobbyVehiclePreload.def.default
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers()
})

// Exercise a real Game's scheduling and draw methods without opening a GPU device.
function flightGame() {
  return Object.assign(Object.create(Game.prototype), {
    canvas: { style: { visibility: '' } }, drawsHeld: false, drawHoldGeneration: 0,
    view: () => 'lobby', isPreEntry: () => true, last: performance.now(),
    startupFrames: 0, startupWarmPasses: 0, quality: { isLoading: true, takePixelRatio() {} },
    scene: new Scene(), renderer: { render: vi.fn() }, systems: [], renderUpdateSystems: [],
    paused: true, started: true,
  })
}

it.each(['async', 'fallback'])('keeps hidden scenery builds off arrival and consecutive frames in each world (%s)', async mode => {
  vi.useFakeTimers()
  const game = flightGame()
  game.paused = false
  game.distantMeshes = new Map()
  game.postChain = { render: vi.fn() }
  const batch = {
    discoverHidden: (_mesh: Mesh, draw: () => void) => { draw(); return new Map() },
    waitedFor: 0,
    ready: async () => true,
  }
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(mode === 'async' ? batch as unknown as CoveredPipelines : null)
  let last = performance.now()
  const present = (ms: number) => {
    vi.advanceTimersByTime(ms)
    const now = performance.now()
    game.drawPresentedWorld(16, now - last)
    last = now
  }
  for (let world = 0; world < 2; world++) {
    game.holdDraws = true
    const first = new Mesh(), second = new Mesh(), ready = vi.fn()
    game.warmHiddenMeshes([first, second, first], ready)
    game.drawPresentedWorld(16) // Preparation behind the cover
    vi.advanceTimersByTime(5000)
    game.holdDraws = false
    present(16)
    present(999)
    expect([...game.distantMeshes.keys()]).toEqual([first, second])
    present(1)
    await Promise.resolve()
    expect([...game.distantMeshes.keys()]).toEqual([second])
    expect(ready).not.toHaveBeenCalled()
    for (let i = 0; i < 2; i++) present(33)
    expect(game.distantMeshes.has(second)).toBe(true)
    present(33)
    await Promise.resolve()
    expect(game.distantMeshes.size).toBe(0)
    expect(ready).toHaveBeenCalledTimes(1)
  }
})

it('keeps a cold world hidden and paced behind the planet pan, including paused repaint requests', async () => {
  const game = flightGame()
  game.holdDraws = true
  expect(game.canvas.style.visibility).toBe('hidden')
  expect(game.worldDrawDue()).toBe(false)
  expect(game.coveredIdle).toBe(true)
  expect(game.coveredTickSkipped()).toBe(true)
  game.last -= 250
  expect(game.coveredTickSkipped()).toBe(true)
  expect(game.requestStartupPipelines(16, 0)).toBeNull()
  game.redrawPaused()
  expect(game.snapshot()).toBeNull()
  expect(await game.ultrashot()).toBeNull()
  expect(game.renderer.render).not.toHaveBeenCalled()

  game.holdDraws = false
  expect(game.canvas.style.visibility).toBe('')
  expect(game.worldDrawDue()).toBe(true)
  expect(game.coveredTickSkipped()).toBe(false)
})

// The bug this catches: the lobby's world taking its first step in the dive's first frame, a stall of
// about a second on a phone (#904).
it('takes no world step between the tap and the join, and steps again as soon as the player has joined', () => {
  let joined = false
  const step = vi.fn(), lobbyUpdate = vi.fn()
  const game = Object.assign(flightGame(), {
    isPreEntry: () => !joined, paused: false, step, lastLobbyTick: 0, lobbyUpdateSystems: [{ lobbyUpdate }],
    quality: { isLoading: false },
  })
  game.last -= 5000
  game.holdDraws = true
  for (let i = 0; i < 5; i++) game.frame()
  expect(step).not.toHaveBeenCalled()
  expect(lobbyUpdate).toHaveBeenCalled()
  // Joining needs the room's own ticks, and it happens under the cover with draws still held.
  joined = true
  expect(game.coveredTickSkipped()).toBe(false)
})

it('a tap between startup pipeline slices discards the stale meshes even if the flight is cancelled', async () => {
  const game = flightGame()
  game.scene.add(new Mesh(), new Mesh(), new Mesh())
  const batch = { run: (_discover: boolean, draw: () => void) => draw(), ready: async () => true }
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(batch as unknown as CoveredPipelines)
  const pending = game.requestStartupPipelines(16, 0)
  expect(game.renderer.render).toHaveBeenCalledTimes(1)
  game.holdDraws = true
  game.holdDraws = false
  await pending
  expect(game.renderer.render).toHaveBeenCalledTimes(1)
  expect(game.startupWarmPasses).toBe(0)
  await game.requestStartupPipelines(16, 0)
  expect(game.renderer.render).toHaveBeenCalledTimes(4)
})

it.each(['tap', 'disable'])('warms one real look per frame and stops queued work on %s', async reason => {
  lobbyVehiclePreload.value = true
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 16))
  vi.stubGlobal('requestIdleCallback', (idle: () => void) => setTimeout(idle, 1))
  const game = flightGame()
  Object.assign(game, { view: () => 'covered', paused: false, startupFrames: 3 })
  game.quality.isLoading = false
  const draws: string[] = []
  const terrain = new Mesh(), vehicle = new Mesh()
  game.scene.add(terrain, vehicle)
  game.renderer.render.mockImplementation(() => {
    expect.soft(terrain.layers.mask).toBe(0)
    expect.soft(vehicle.layers.mask).not.toBe(0)
  })
  const unrelated = vi.fn()
  game.systems = [{ warmCovered: unrelated }, {
    warmInLobby: true,
    async warmCovered(warm: import('../../src/core/Game').CoveredWarm) {
      for (const key of ['player:jet', 'player:hovercraft']) {
        if (warm.prepared?.(key)) continue
        await warm.yieldFrame(key)
        warm.draw(key, vehicle, key)
        draws.push(key)
      }
    },
  }]
  const batch = {
    run(_discover: boolean, draw: () => void, track: (object: object, material: object) => boolean) {
      draw()
      return track(vehicle, vehicle.material)
    }, ready: async () => true,
  }
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(batch as unknown as CoveredPipelines)
  game.requestStartupPipelines(16, 0)
  await vi.advanceTimersByTimeAsync(34)
  expect(draws).toEqual(['player:jet'])
  if (reason === 'tap') {
    game.holdDraws = true
    game.holdDraws = false
  } else lobbyVehiclePreload.value = false
  await vi.advanceTimersByTimeAsync(100)
  expect(draws).toEqual(['player:jet'])
  lobbyVehiclePreload.value = true
  game.requestStartupPipelines(16, 0)
  await vi.advanceTimersByTimeAsync(100)
  expect(draws).toEqual(['player:jet', 'player:hovercraft'])
  expect(game.renderer.render).toHaveBeenCalledTimes(2)
  expect(terrain.layers.mask).not.toBe(0)
  expect(unrelated).not.toHaveBeenCalled()
})

it('leaves vehicle work under cover when the driver lacks parallel compilation', async () => {
  lobbyVehiclePreload.value = true
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('requestAnimationFrame', vi.fn((frame: () => void) => setTimeout(frame, 16)))
  const game = flightGame()
  Object.assign(game, { view: () => 'covered', paused: false, startupFrames: 3 })
  game.quality.isLoading = false
  const system = { warmInLobby: true, warmCovered: vi.fn() }
  game.systems = [system]
  const capability = vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(null)
  game.requestStartupPipelines(16, 0)
  await vi.advanceTimersByTimeAsync(40)
  game.requestStartupPipelines(16, 0)
  await vi.advanceTimersByTimeAsync(40)
  expect(capability).toHaveBeenCalledOnce()
  expect(system.warmCovered).not.toHaveBeenCalled()
  expect(game.renderer.render).not.toHaveBeenCalled()
  expect(game.confirmedVehicleLooks().size).toBe(0)
})

it('draws the real hover plume beyond the water plane before a swap, even if the parked craft was prepared on dry land', () => {
  const scene = new Scene(), plume = new Mesh(), beyond = new Mesh(), hiddenGear = new Mesh()
  scene.add(plume)
  plume.add(hiddenGear)
  const detach = attachWaterHalf(plume, beyond, 0, 10)
  beyond.visible = hiddenGear.visible = false
  try {
    drawLobbyLook(scene, plume, [], () => {
      expect(beyond.visible).toBe(true)
      expect(beyond.frustumCulled).toBe(false)
      expect(hiddenGear.visible).toBe(false)
    })
    expect(beyond.visible).toBe(false)
    expect(beyond.frustumCulled).toBe(true)
  } finally { detach() }
})

it('prepares a real idle look while the first world pipelines are pending and confirms it only after readiness', async () => {
  lobbyVehiclePreload.value = true
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 16))
  const game = flightGame(), vehicle = new Mesh()
  let ready!: () => void
  Object.assign(game, {
    view: () => 'covered', paused: false, startupWarmPasses: 1, startupFrames: 0,
    startupWarm: new Promise<void>(resolve => { ready = resolve }),
    postChain: { activeGraphKey: 'cinematic', vehicleWarmContext: null, render: vi.fn() },
  })
  game.scene.add(vehicle)
  game.systems = [{ warmInLobby: true, async warmCovered(warm: import('../../src/core/Game').CoveredWarm) {
    if (warm.prepared?.('player:jet')) return
    await warm.yieldFrame('Jet')
    warm.draw('jet', vehicle, 'player:jet')
  } }]
  const phases: boolean[] = []
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue({
    run(discover: boolean, submit: () => void) { phases.push(discover); submit(); return !discover },
    ready: async () => true,
  } as unknown as CoveredPipelines)
  game.requestStartupPipelines(16, 0, 'vehicles')
  expect(game.lobbyWarm).toBeUndefined()
  game.postChain.vehicleWarmContext = {}
  game.requestStartupPipelines(16, 0, 'vehicles')
  await vi.advanceTimersByTimeAsync(7000)
  expect(phases).toEqual([true])
  expect(game.confirmedVehicleLooks().has('player:jet')).toBe(false)
  ready()
  await vi.advanceTimersByTimeAsync(100)
  expect(phases).toEqual([true, false])
  expect(game.confirmedVehicleLooks().has('player:jet')).toBe(true)
})

it('reuses a fleet across round worlds but prepares its position shaders after a first flat world', () => {
  const original = curveParam.value, game = flightGame()
  try {
    curveParam.value = 0
    game.confirmedVehicleLooks().add('player:jet')
    curveParam.value = 0.5
    expect(game.confirmedVehicleLooks().has('player:jet')).toBe(false)
    game.confirmedVehicleLooks().add('player:jet')
    curveParam.value = 2
    expect(game.confirmedVehicleLooks().has('player:jet')).toBe(true)
  } finally { curveParam.value = original }
})

it.each([0, 1])('prepares the same position shader as the live world for newly attached vehicle materials (curve %s)', round => {
  const original = curveParam.value, scene = new Scene(), unrelated = new MeshBasicMaterial()
  const paints = [new MeshBasicMaterial(), new MeshBasicMaterial()]
  const actor = new Mesh(undefined, paints), other = new Mesh(undefined, unrelated)
  try {
    curveParam.value = round
    scene.add(actor, other)
    drawLobbyLook(scene, actor, [], () => {
      for (const paint of paints) expect(Object.hasOwn(paint, 'setupPositionView')).toBe(!!round)
      expect(Object.hasOwn(unrelated, 'setupPositionView')).toBe(false)
    })
    const versions = paints.map(paint => paint.version)
    syncCurveObject(scene, !!round)
    expect(paints.map(paint => paint.version)).toEqual(versions)
    expect(Object.hasOwn(unrelated, 'setupPositionView')).toBe(!!round)
  } finally { curveParam.value = original }
})

it.each(['complete', 'tap', 'replace'] as const)('yields between real cold meshes and confirms only a complete current pose (%s)', async end => {
  const root = new Group(), scene = new Scene()
  const hull = new Mesh(), fitting = new Mesh(), farPlume = new Mesh(), secondPose = new Mesh()
  hull.add(fitting, farPlume)
  hull.userData.splitAcrossWater = farPlume.userData.splitAcrossWater = true
  farPlume.visible = false
  root.add(hull, secondPose)
  scene.add(root)
  const confirmed = new Set<string>(), frames: number[] = [], discoveries: Mesh[][] = [], confirmations: Mesh[][] = []
  let frame = 0, discovering = false
  const batch = {
    run(discover: boolean, draw: () => void) { discovering = discover; draw(); return !discover },
    ready: async () => true,
  } as CoveredPipelines
  const work = warmVehicleLooks(async warm => {
    if (warm.prepared?.('craft')) return
    await warm.yieldFrame('Craft')
    secondPose.visible = false
    try { warm.draw('craft', root, 'craft') }
    finally { secondPose.visible = true }
    hull.visible = false
    try { warm.draw('craft', root, 'craft') }
    finally { hull.visible = true }
  }, confirmed, async () => {
    ++frame
    expect([hull, fitting, farPlume, secondPose].every(mesh => mesh.layers.mask === 1)).toBe(true)
    expect(hull.visible && secondPose.visible && !farPlume.visible).toBe(true)
    if (end === 'tap' && discoveries.length) throw new Error('Tapped')
  }, promise => promise, batch, (_kind, current, _key, parts = []) => {
    drawLobbyLook(scene, current, parts, () => {
      const drawn: Mesh[] = []
      scene.traverseVisible(node => { if (node instanceof Mesh && node.layers.mask) drawn.push(node) })
      if (discovering) { discoveries.push(drawn); frames.push(frame) }
      else confirmations.push(drawn)
    })
  }, () => {
    if (end === 'replace') fitting.material = new MeshBasicMaterial()
    return null
  }, true)
  if (end === 'tap') {
    await expect(work).rejects.toThrow('Tapped')
    expect(discoveries).toEqual([[hull]])
    expect(confirmations).toEqual([])
  } else {
    expect(await work).toBe(end === 'complete')
    expect(discoveries).toEqual([[hull], [fitting], [farPlume], [secondPose]])
    expect(new Set(frames).size).toBe(frames.length)
    expect(confirmations).toEqual(end === 'replace' ? [[secondPose]] : [[hull, fitting, farPlume], [secondPose]])
  }
  expect(confirmed.has('craft')).toBe(end === 'complete')
})

it.each([true, false])('prepares every bot pose on the reachable reduced target of a pinned tier (geometry pass available: %s)', async geometryAvailable => {
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frame())
  const game = flightGame(), terrain = new Mesh(), vehicle = new Mesh()
  game.scene.add(terrain, vehicle)
  game.renderer.backend = {}
  game.quality.governor = { level: 2, levelPinned: true, auto: true }
  game.quality.renderPreset = (level: number, _auto: boolean, shed = false) => ({ level, shed })
  const renders: string[] = []
  let reduced = false
  game.postChain = {
    coveredVariantKey: (preset: { shed: boolean }) => preset.shed ? 'reduced' : 'full',
    async warmCovered(warm: { draw(): void }, preset: { level: number; shed: boolean }) {
      expect(preset).toEqual({ level: 2, shed: true })
      reduced = true
      try { warm.draw() } finally { reduced = false }
    },
    render() {
      expect(terrain.layers.mask).not.toBe(0)
      if (reduced) renders.push('world')
    },
    drawCoveredVehicle() {
      expect(reduced).toBe(true)
      expect(terrain.layers.mask).toBe(0)
      expect(vehicle.layers.mask).not.toBe(0)
      renders.push('vehicle')
      return geometryAvailable
    },
  }
  const arrivals = vi.fn((draw: () => void, destination?: number) => {
    expect.soft(destination).toBeUndefined()
    if (reduced) renders.push('arrivals')
    draw()
  })
  game.systems = [{ drawReliefEffects: arrivals, drawReliefFleet(all: boolean, submit: (roots: Mesh[]) => void) {
    expect(all).toBe(true)
    submit([vehicle]); submit([vehicle]); submit([vehicle])
  } }]
  await game.warmEntry(new AbortController().signal, () => Infinity)
  expect(renders).toEqual(geometryAvailable ? ['arrivals', 'world', 'vehicle', 'vehicle'] : ['arrivals', 'world', 'vehicle', 'world', 'vehicle', 'world'])
  expect(terrain.layers.mask).not.toBe(0)
})

it.each([true, false])('covers both High bot canopy targets only after a climb (climbed: %s, #1932)', async climbed => {
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frame())
  const game = flightGame()
  game.renderer.backend = {}
  game.quality.governor = { level: 4, auto: true }
  game.quality.levelChanges = climbed ? [{ from: 3, to: 4, by: 'governor', covered: true }] : []
  game.quality.renderPreset = (level: number, _auto: boolean, shed = false) => ({ level, shed, value: () => 2 })
  const covered: boolean[] = []
  let high: boolean | undefined
  game.postChain = {
    coveredVariantKey: (preset: { level: number; shed?: boolean }) => String(preset.level) + Boolean(preset.shed),
    async warmCovered(warm: { draw(): void }, preset: { level: number; shed?: boolean }) {
      if (preset.level === 3) high = !!preset.shed
      try { warm.draw() } finally { high = undefined }
    },
    render() {},
  }
  game.systems = [{ drawReliefFleet(all: boolean, submit: (roots: Mesh[]) => void) {
    if (high !== undefined) {
      expect(all).toBe(false)
      covered.push(high)
    }
    submit([])
  } }]
  const saved = vehicleShading.value
  try {
    vehicleShading.value = 3
    await game.warmEntry(new AbortController().signal, () => Infinity)
    expect(new Set(covered)).toEqual(new Set(climbed ? [false, true] : []))
  } finally { vehicleShading.value = saved }
})

it('draws near actors and their real arrival on current terrain before a distant pose can stall entry', async () => {
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frame())
  const game = flightGame(), near = new Mesh(), far = new Mesh(), terrain = new Mesh(), plume = new Mesh()
  plume.visible = false
  game.scene.add(near, far, terrain, plume)
  game.renderer.backend = {}
  game.quality.governor = { level: 2, auto: false }
  let arrival = false, nearDraws = 0
  const phases: string[] = []
  game.postChain = {
    render() {
      if (terrain.layers.mask && plume.visible && arrival) phases.push('world')
    },
    drawCoveredVehicle() {
      if (near.layers.mask) { nearDraws++; phases.push('near') }
      return true
    },
  }
  const system = {
    warmInLobby: true,
    async warmEntryFleet(warm: import('../../src/core/Game').CoveredWarm) {
      if (!warm.prepared?.('near')) warm.stage!({ key: 'near', owner: near, expose: draw => draw('buggy', near) })
    },
    async warmCovered(warm: import('../../src/core/Game').CoveredWarm) {
      expect(warm.prepared?.('near')).toBe(true)
      await this.warmEntryFleet(warm)
      phases.push('far')
      throw new Error('distant pose delayed')
    },
    drawReliefEffects(draw: () => void, destination?: number) {
      expect(destination).toBeUndefined()
      arrival = true
      try { draw() } finally { arrival = false }
    },
    precompileMeshes() { return [plume] },
  }
  game.systems = [system]
  await expect(game.warmEntry(new AbortController().signal, () => Infinity)).rejects.toThrow('distant pose delayed')
  expect(phases[0]).toBe('near')
  expect(nearDraws).toBe(1)
  expect(phases).toContain('world')
  expect(phases.at(-1)).toBe('far')
  expect(plume.visible).toBe(false)
})

it('discovers scenery and starts CPU work while the colony builds, then closes the batch', async () => {
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => frame())
  const game = flightGame()
  const events: string[] = []
  let finish!: () => void
  const ready = new Promise<void>(resolve => { finish = resolve })
  game.renderer.backend = {}
  game.quality.governor = { level: 2, auto: false }
  game.postChain = { render() {} }
  game.systems = [{
    async warmAfterScenery(warm: import('../../src/core/Game').CoveredWarm) {
      await warm.wait!(ready)
      events.push('colony')
      warm.draw()
    },
  }, {
    async warmCovered() { events.push('scenery') },
    async warmCpuDuringBatch() { events.push('cpu') },
  }]
  const batch = {
    track() {}, runHelpers(run: () => void) { run() },
    run(_discovery: boolean, draw: () => void) { draw() },
    ready: async () => { events.push('close'); return true },
  }
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(batch as unknown as CoveredPipelines)
  const entry = game.warmEntry(new AbortController().signal, () => Infinity)
  await vi.waitFor(() => expect(events).toEqual(['scenery', 'cpu']))
  finish()
  await entry
  expect(events).toEqual(['scenery', 'cpu', 'colony', 'close'])
})

it('releases an unfinished skin load on a planet tap without submitting its stale draw', async () => {
  lobbyVehiclePreload.value = true
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 16))
  const game = flightGame()
  Object.assign(game, { view: () => 'covered', paused: false, startupFrames: 3 })
  game.quality.isLoading = false
  let finishSkin!: () => void
  const skin = new Promise<void>(resolve => { finishSkin = resolve })
  let waiting = false
  game.systems = [{
    warmInLobby: true,
    async warmCovered(warm: import('../../src/core/Game').CoveredWarm) {
      waiting = true
      await warm.wait!(skin)
      warm.draw('buggy', undefined, 'player:buggy')
    },
  }]
  vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue({} as CoveredPipelines)
  game.requestStartupPipelines(16, 0)
  await vi.advanceTimersByTimeAsync(17)
  expect(waiting).toBe(true)
  game.holdDraws = true
  await game.lobbyWarm.pending
  finishSkin()
  await vi.advanceTimersByTimeAsync(100)
  expect(game.renderer.render).not.toHaveBeenCalled()
  expect(game.confirmedVehicleLooks().has('player:buggy')).toBe(false)
})

it('defers world and vehicle shader compilation out of the lobby across all channels and still warms on first entry', async () => {
  expect(lobbyWorldPreload.def.scope).toBe('client')
  expect(defaultForChannel(lobbyWorldPreload.def, 'beta')).toBe(false)
  expect(defaultForChannel(lobbyWorldPreload.def, 'production')).toBe(false)
  expect(lobbyVehiclePreload.def.scope).toBe('client')
  expect(defaultForChannel(lobbyVehiclePreload.def, 'beta')).toBe(false)
  expect(defaultForChannel(lobbyVehiclePreload.def, 'production')).toBe(false)
  lobbyWorldPreload.value = false
  lobbyVehiclePreload.value = false
  const game = flightGame()
  Object.assign(game, { startupFrames: 0, view: () => 'covered', paused: false })
  game.quality.governor = { level: 2 }
  game.warmEntry = vi.fn(async () => {})
  expect(game.worldDrawDue()).toBe(false)
  expect(game.coveredTickSkipped()).toBe(true)
  expect(game.requestStartupPipelines(16, 0, 'vehicles')).toBeNull()
  expect(game.lobbyWarm).toBeUndefined()
  await game.precompile()
  expect(game.warmEntry).toHaveBeenCalledOnce()
})

it('applies a deferred viewport change before the explicit cloud-covered warmup', async () => {
  const game = flightGame(), phases: string[] = []
  game.quality.governor = { level: 2 }
  game.quality.takePixelRatio = () => phases.push('scale')
  game.viewFit = { fit: () => phases.push('size') }
  game.warmEntry = async () => {
    expect(game.canvas.style.visibility).toBe('hidden')
    phases.push('warm')
  }
  game.holdDraws = true
  await game.precompile()
  expect(phases).toEqual(['scale', 'size', 'warm'])
  expect(game.worldDrawDue()).toBe(false)
  game.holdDraws = false
  expect(game.worldDrawDue()).toBe(true)
})

/** A game in the lobby at Medium, with a climb to High earned in play, and the order of what an entry then does. */
function earnedClimb() {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(() => { game.frames++; fn() }, 16))
  const phases: string[] = [], governor = { level: 2, pendingLevel: 3 as number | null }
  const game = flightGame()
  game.frames = 0
  game.quality = Object.assign(game.quality, {
    governor, prepareForEntry: () => { phases.push('thermal') },
    pendingClimbReady: () => governor.pendingLevel !== null,
    takePendingClimb: () => { governor.pendingLevel = null; phases.push('climb'); return { level: ++governor.level } },
    beginEntryLoad: () => { phases.push(`crash marker ${governor.level}`) },
    settleCoveredPostBudget() {},
  })
  game.systems = [{ prepareClimb: (behindVeil: boolean) => { phases.push(`systems ${behindVeil}`) } }]
  game.warmEntry = async () => { phases.push(`warm ${governor.level} after ${game.frames} frames`) }
  const enter = async (rebuilt: boolean) => {
    game.holdDraws = true
    game.rebuiltUnplayed = rebuilt
    const entry = game.precompile()
    await vi.advanceTimersByTimeAsync(200)
    await entry
    game.holdDraws = false
  }
  return { game, governor, phases, enter }
}

it('takes an earned climb under the cloud of another world, with the crash marker first', async () => {
  const { governor, phases, enter } = earnedClimb()
  await enter(true)
  expect(governor).toEqual({ level: 3, pendingLevel: null })
  // The systems have had two turns at the new level before its shaders are built.
  expect(phases).toEqual(['thermal', 'climb', 'crash marker 3', 'systems true', 'crash marker 3', 'warm 3 after 2 frames'])
})

it('gives the same world back at the level it was left, and keeps the climb', async () => {
  const { governor, phases, enter } = earnedClimb()
  await enter(false)
  expect(governor).toEqual({ level: 2, pendingLevel: 3 })
  expect(phases).toEqual(['thermal', 'crash marker 2', 'warm 2 after 0 frames'])
  await enter(true)
  expect(governor).toEqual({ level: 3, pendingLevel: null })
})

it.each([
  ['phone', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'],
  ['tablet', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'],
])('does not climb on a %s', async (_device, userAgent) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 5 })
  const { governor, enter } = earnedClimb()
  await enter(true)
  expect(governor).toEqual({ level: 2, pendingLevel: 3 })
})

it('does not climb on WebGL 2', async () => {
  const { game, governor, enter } = earnedClimb()
  game.backend = 'webgl'
  await enter(true)
  expect(governor).toEqual({ level: 2, pendingLevel: 3 })
})

it('prepares the world even when one system cannot take up the new level', async () => {
  const { game, phases, enter } = earnedClimb(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  game.systems.unshift({ prepareClimb() { throw new Error('no room') } })
  await enter(true)
  expect(warn).toHaveBeenCalledOnce()
  expect(phases).toContain('systems true')
  expect(phases.at(-1)).toMatch(/^warm 3 /)
})

it('counts a world as another one from its rebuild until a frame of play has shown it', () => {
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true })
  vi.stubGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('location', { search: '' })
  const game = new Game({ width: 1, height: 1, style: {} } as HTMLCanvasElement) as unknown as {
    quality: { onTerrain: (terrain: object) => void; frame: () => void; dispose(): void }
    renderer: object; rebuiltUnplayed: boolean; last: number; view: () => string; worldDrawDue: () => boolean; step(): void
  }
  let rebuild = () => {}, view = 'lobby'
  game.quality.onTerrain({ onRegenerate: (fn: () => void) => { rebuild = fn } })
  game.quality.frame = () => {}
  game.renderer = { info: { render: { drawCalls: 0, triangles: 0 } }, getPixelRatio: () => 1 }
  game.view = () => view
  game.worldDrawDue = () => false
  const frame = () => { game.last = performance.now(); game.step() }
  expect(game.rebuiltUnplayed).toBe(false)
  rebuild()
  frame()
  expect(game.rebuiltUnplayed).toBe(true)
  view = 'playing'
  frame()
  expect(game.rebuiltUnplayed).toBe(false)
  game.quality.dispose()
})
