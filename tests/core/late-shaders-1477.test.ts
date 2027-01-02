import { afterEach, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, InstancedMesh, Mesh, MeshBasicMaterial, Scene, type WebGPURenderer } from 'three/webgpu'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import { Game, type System } from '../../src/core/Game'
import { HiddenMeshes } from '../../src/core/hiddenMeshes'
import { entryLateShaders, LATE_SHADERS } from '../../src/core/quality'
import { unseenShaders } from '../../src/core/unseenShaders'

afterEach(() => { vi.restoreAllMocks() })

/** The landing is over. Every shader asked for so far is there, and so on with those asked for then. */
async function finish(e: ReturnType<typeof entry>) {
  e.game.distantVisibleMs = 1000
  e.game.lateList.play()
  for (let before = -1; before !== e.built.size;) {
    before = e.built.size
    for (const done of e.built.values()) done()
    await e.settle()
    e.game.lateList.presented(false)
    e.game.lateList.presented(false)
    e.game.lateList.pump()
  }
}
/** A covered entry with one shader it needs still building, and four hidden things in the queue asked for last. */
function entry() {
  const scene = new Scene(), cave = new Group(), ground = new Mesh(), hidden = [0, 1, 2, 3].map(() => new Mesh())
  cave.visible = false
  cave.name = 'cave'
  hidden.forEach((mesh, i) => { mesh.name = `find ${i}` })
  cave.add(...hidden); scene.add(ground, cave)
  const built = new Map<object, () => void>()
  const backend = {
    device: {}, draw: vi.fn(),
    createRenderPipeline: (item: { object: object }, pending: Promise<void>[] | null) => { pending?.push(new Promise<void>(done => built.set(item.object, done))) },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const draw = () => scene.traverseVisible(object => {
    if ((object as Mesh).isMesh && !built.has(object)) backend.createRenderPipeline({ scene, object, material: (object as Mesh).material } as never, null)
  })
  const game = Object.assign(Object.create(Game.prototype), {
    scene, renderer: Object.assign(renderer, { render: draw }), camera: { position: { x: 0, z: 0 } }, systems: [], distantMeshes: new Map(), distantGoing: 0, drawsHeld: true,
  })
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  batch.run(true, draw)
  const shown = vi.fn()
  game.warmHiddenMeshes(hidden, shown)
  const settle = () => new Promise(done => setTimeout(done))
  return { game, batch, built, ground, hidden, shown, settle, run: (turn: () => Promise<void>, far?: Mesh[]) => game.askLateShaders(batch, turn, far) as Promise<void> }
}

it('keeps unseen wildlife out of the first second, then asks one shader at a time in distance order (#1663)', async () => {
  const e = entry()
  const [far, court, scales, veins] = e.hidden
  e.game.backend = 'webgpu'
  const ready = vi.fn()
  let metres = 50
  const queueLateShaders: NonNullable<System['queueLateShaders']> = ask => {
    ask([far], undefined, () => 150, true)
    ask([court, scales, veins], ready, () => metres, true)
  }
  e.game.systems.push({ queueLateShaders })
  let turns = 0
  await e.run(async () => {
    if (++turns === 4) {
      e.built.get(e.ground)!()
      await e.settle()
    }
  })
  expect([...e.game.distantMeshes.keys()]).toEqual([far])
  expect([...e.built.keys()]).toEqual([e.ground])
  e.game.drawsHeld = false
  e.game.lateList.play()
  e.game.nextDistantMesh(0)
  metres = 0 // A changing lens must not open a second lane or interrupt the reveal.
  e.game.nextDistantMesh(999)
  e.game.lateList.pump()
  expect([...e.built.keys()]).toEqual([e.ground])
  expect(e.game.nextDistantMesh(1)).toBeUndefined()
  e.game.lateList.pump()
  const order = [e.ground]
  for (const mesh of [court, scales, veins]) {
    expect(ready).not.toHaveBeenCalled()
    order.push(mesh)
    expect([...e.built.keys()]).toEqual(order)
    e.built.get(mesh)!()
    await e.settle()
    e.game.drawPresentedWorld(16, 16)
    e.game.drawPresentedWorld(16, 16)
    expect([...e.built.keys()]).toEqual(order)
    e.game.lateList.pump()
  }
  expect(ready).toHaveBeenCalledTimes(1)
  expect(e.game.nextDistantMesh(16)).toBe(far)
  await finish(e)
})

it.each([1, 2])('discovers both Ares graphs under cover when entry finishes on turn %i, spacing GPU requests in play (#1130)', async cutoff => {
  const e = entry(), [coat, gloss, shade, shield] = e.hidden
  coat.userData.coveredGraphGroup = gloss.userData.coveredGraphGroup = 'ares'
  const reach = Object.assign(() => 100, { afterLanding: true })
  for (const mesh of e.hidden) e.game.reaches.set(mesh, reach)
  const discovery = vi.spyOn(e.batch, 'leaveMeshes')
  let turns = 0
  await e.run(async () => {
    if (++turns === cutoff) { e.built.get(e.ground)!(); await e.settle() }
  })
  expect(discovery).toHaveBeenCalledTimes(1)
  expect(discovery.mock.calls[0][0]).toEqual([coat, gloss])
  expect([...e.game.distantMeshes.keys()]).toEqual([shade, shield])
  expect([...e.built.keys()]).toEqual([e.ground])
  e.game.drawsHeld = false
  e.game.distantVisibleMs = 1000
  const list = e.game.lateList
  list.play()
  expect([...e.built.keys()]).toEqual([e.ground, coat])
  e.built.get(coat)!()
  await e.settle()
  list.presented(false)
  list.pump()
  expect(e.built.has(gloss)).toBe(false)
  list.presented(false)
  list.pump()
  expect([...e.built.keys()]).toEqual([e.ground, coat, gloss])
  await finish(e)
})

it('builds every late graph while the entry still waits for others, one a turn, and asks for no more shaders than the phone builds at a time (#1477)', async () => {
  const e = entry(), perTurn: number[] = [], before = unseenShaders.length
  await e.run(async () => { perTurn.push(e.built.size) })
  expect(perTurn).toEqual([1, 2, 3, 3])
  expect([...e.built.keys()], 'three are being built').toEqual([e.ground, e.hidden[0], e.hidden[1]])
  expect(e.game.distantMeshes.size, 'no graph left for play').toBe(0)
  e.built.get(e.ground)!()
  await e.settle()
  expect(e.built.size, 'the entry has all it needs: a new one would still be building in the picture').toBe(3)
  e.game.drawsHeld = false
  e.game.lateList.play()
  e.built.get(e.hidden[0])!(); e.built.get(e.hidden[1])!()
  await e.settle()
  // A second in view, frame by frame, with a player who stands still.
  e.game.nextDistantMesh(5000)
  for (let ms = 0; ms < 992; ms += 16) { e.game.nextDistantMesh(16); e.game.lateList.pump() }
  expect(e.built.size, 'nothing is built while the landing settles').toBe(3)
  e.game.nextDistantMesh(16)
  e.game.lateList.pump()
  expect(e.built.size, 'then one at a time').toBe(4)
  e.built.get(e.hidden[2])!()
  await e.settle()
  e.game.drawPresentedWorld(16, 16)
  e.game.drawPresentedWorld(16, 16)
  expect(e.built.size).toBe(4)
  e.game.drawPresentedWorld(16, 16)
  expect([...e.built.keys()], 'the next after two draws').toEqual([e.ground, ...e.hidden])
  expect(unseenShaders.slice(before).map(s => [s.name, s.owner, s.hidden, s.inPlay]), 'each can be told from something built in view').toEqual([0, 1, 2, 3].map(i => [`find ${i}`, 'cave', true, i >= 2]))
  expect(e.shown, 'the last is still being built').not.toHaveBeenCalled()
  await finish(e)
  expect(e.shown).toHaveBeenCalledTimes(1)
})

it('does not wait for a far thing that its owner has not hidden yet (#1477)', async () => {
  const e = entry(), floe = new Mesh(), there = vi.fn()
  floe.name = 'floe'
  e.game.scene.add(floe)
  e.game.warmHiddenMeshes([floe], there)
  await e.run(async () => {}, [floe])
  expect(e.game.distantMeshes.size).toBe(0)
  expect(floe.visible, 'its owner decides about it').toBe(true)
  e.built.get(e.ground)!()
  await e.settle()
  expect(e.batch.answered, 'the ground was all the entry had to wait for').toBe(true)
  expect(there).not.toHaveBeenCalled()
  await finish(e)
  expect([...e.built.keys()], 'asked for, after the others').toEqual([e.ground, ...e.hidden, floe])
  expect(there).toHaveBeenCalledTimes(1)
})

it('goes on with the others when one cannot be asked for, and leaves that one to play (#1477)', async () => {
  const e = entry(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), leaveMeshes = e.batch.leaveMeshes.bind(e.batch)
  e.batch.leaveMeshes = (meshes, draw, leave) => { if ([...meshes].includes(e.hidden[1])) throw new Error('no layout'); return leaveMeshes(meshes, draw, leave) }
  await e.run(async () => {})
  await finish(e)
  expect([...e.game.distantMeshes.keys()]).toEqual([e.hidden[1]])
  expect([...e.built.keys()], 'play asks for that one before what nobody can get to').toEqual([e.ground, e.hidden[0], e.hidden[2]])
  e.game.distantMeshes.delete(e.hidden[1])
  await finish(e)
  expect([...e.built.keys()]).toEqual([e.ground, e.hidden[0], e.hidden[2], e.hidden[3]])
  expect(warn).toHaveBeenCalledTimes(1)
})

it('stops as soon as the entry has all it waits for, and leaves the rest to play without losing one (#1477)', async () => {
  const e = entry()
  let turns = 0
  await e.run(async () => { if (++turns === 2) { e.built.get(e.ground)!(); await e.settle() } })
  expect(turns, 'not a frame longer').toBe(2)
  expect([...e.built.keys()]).toEqual([e.ground, e.hidden[0]])
  expect([...e.game.distantMeshes.keys()]).toEqual(e.hidden.slice(1))
  e.built.get(e.hidden[0])!()
  await e.settle()
  expect(e.shown, 'three are still to come').not.toHaveBeenCalled()
  // Play takes them one by one and tells their owner once all are there.
  for (const mesh of e.hidden.slice(1)) for (const complete of e.game.distantMeshes.get(mesh)) complete()
  expect(e.shown).toHaveBeenCalledTimes(1)
})

it('draws two frames after a late answer before analysing another hidden graph in play (#1130)', async () => {
  const e = entry()
  let turns = 0
  await e.run(async () => { if (++turns === 2) { e.built.get(e.ground)!(); await e.settle() } })
  Object.assign(e.game, { backend: 'webgpu', drawsHeld: false, distantGoing: 0, distantVisibleMs: 1000 })
  e.game.lateList.play()
  const draw = () => e.game.drawPresentedWorld(16, 16)
  draw()
  expect(e.built.has(e.hidden[1]), 'the first is still building').toBe(false)
  e.built.get(e.hidden[0])!()
  await e.settle()
  e.game.lateList.pump()
  e.game.drawPresentedWorld(16) // A covered draw does not count.
  draw()
  draw()
  expect(e.built.has(e.hidden[1])).toBe(false)
  draw()
  expect(e.built.has(e.hidden[1])).toBe(true)
  for (let i = 0; i < 6; i++) draw()
  expect(e.built.has(e.hidden[2]), 'play itself still has a request in flight').toBe(false)
})

it('costs an entry nothing when the browser already has every shader (#1477)', async () => {
  const e = entry(), turn = vi.fn(async () => {})
  e.built.get(e.ground)!()
  await e.settle()
  await e.run(turn)
  expect(turn).not.toHaveBeenCalled()
  expect(e.game.distantMeshes.size).toBe(4)
})

it.each([true, false])('follows its one constant, and a link decides for a visit, with the constant at %s (#1477)', constant => {
  expect(entryLateShaders.def.default).toBe(LATE_SHADERS)
  const late = (query: string, backend = 'webgpu') => {
    flashSwitches.lateShaders = readFlashSwitches(query).lateShaders
    return (Object.assign(Object.create(Game.prototype), { backend }) as { lateShaders: boolean }).lateShaders
  }
  const before = { link: flashSwitches.lateShaders, value: entryLateShaders.value }
  try {
    entryLateShaders.value = constant
    expect(['', '?lateShaders=1', '?lateShaders=0'].map(query => late(query))).toEqual([constant, true, false])
    expect(late('?lateShaders=1', 'webgl'), 'a browser that builds shaders where it draws them').toBe(false)
  } finally {
    flashSwitches.lateShaders = before.link
    entryLateShaders.value = before.value
  }
})

it('asks in one turn for all that wear one shader (#1477)', async () => {
  const e = entry()
  e.hidden[2].material = e.hidden[0].material
  e.hidden[2].geometry = e.hidden[0].geometry
  const perTurn: number[] = []
  await e.run(async () => { perTurn.push(e.built.size) })
  expect(perTurn).toEqual([1, 3, 3])
  expect(e.game.distantMeshes.size).toBe(0)
})

/** Two rings with different materials. Three caches the pipeline on the first visit, before the driver gets it. */
async function twins() {
  const scene = new Scene(), first = new Mesh(), twin = new Mesh(), pipeline = {}
  first.visible = twin.visible = false
  scene.add(first, twin)
  const target = {}, drawn = new Set<object>(), asked = vi.fn(), other = vi.fn()
  let available = true, refused = false, finish!: () => void, answer!: () => void
  const backend = {
    device: {}, draw() {},
    get: (key: object) => key === target ? { format: available ? 'rgba8unorm' : undefined } : { error: refused },
    createRenderPipeline(item: object, requests: Promise<void>[] | null) {
      asked(item)
      requests!.push(new Promise<void>(resolve => { finish = resolve }))
    },
  }
  const renderer = {
    backend, _objects: { _renderObjects: drawn }, _nodes: { nodeFrame: { frameId: 0 } },
    render() {
      for (const object of [first, twin]) if (object.visible) {
        const item = { scene, object, material: object.material, pipeline, context: { textures: [target] }, dispose: () => drawn.delete(item) }
        if (!drawn.size) backend.createRenderPipeline(item, null)
        drawn.add(item)
      }
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    scene, renderer, backend: 'webgpu', systems: [], camera: { position: { x: 0, z: 0 } },
    distantMeshes: new Map(), distantGoing: 0, distantVisibleMs: 1000,
  })
  const shown = [vi.fn(), vi.fn()]
  game.warmHiddenMeshes([first], shown[0])
  game.warmHiddenMeshes([twin], shown[1])
  const batch = CoveredPipelines.forRenderer(renderer as unknown as WebGPURenderer, scene)!
  const needed = new Promise<void>(done => { answer = done })
  batch.track([needed])
  // Fill the two spare lanes under cover. Another far shader is ahead of the shared one in line.
  for (let i = 0; i < 3; i++) game.lateList.add('far', { material: 'other', pipeline: {}, ask(requests: Promise<void>[]) {
    if (i === 2) other()
    requests.push(needed)
    return true
  } })
  let turns = 0
  await game.askLateShaders(batch, async () => { if (++turns === 2) { answer(); await batch.ready() } })
  await game.lateList.finished()
  expect([...game.distantMeshes.keys()]).toEqual([twin])
  expect(asked).not.toHaveBeenCalled()
  game.lateList.play()
  const settle = () => new Promise(done => setTimeout(done))
  const draw = async () => { game.drawPresentedWorld(16, 16); await settle() }
  return { game, twin, draw, settle, shown, asked, other, drawn, target: (on: boolean) => { available = on },
    finish: (fail = false) => { refused = fail; finish() } }
}

it('warms a resident twin in a free turn, then leaves two draws before the next build (#1130, #1663)', async () => {
  const e = await twins()
  const { game } = e
  game.reaches.set(e.twin, Object.assign(() => 30, { afterLanding: true }))
  game.distantGoing = 1
  await e.draw()
  expect(game.distantMeshes.has(e.twin)).toBe(true)
  expect(e.asked).not.toHaveBeenCalled()
  game.distantGoing = 0
  await e.draw()
  expect(e.asked).toHaveBeenCalledOnce()
  expect(game.distantGoing).toBe(0)
  for (const listener of e.shown) expect(listener).not.toHaveBeenCalled()
  e.finish()
  await e.settle()
  for (const listener of e.shown) expect(listener).toHaveBeenCalledOnce()
  await e.draw()
  await e.draw()
  expect(e.other).not.toHaveBeenCalled()
  await e.draw()
  expect(e.other).toHaveBeenCalledOnce()
  expect(e.asked).toHaveBeenCalledOnce()
  expect(game.lateList.busy).toBe(false)
})

it('keeps the tidal visit covered until the shared pipeline is ready (#1130)', async () => {
  const e = await twins()
  e.game.drawsHeld = true
  const visit = e.game.warmArrivalMeshes([e.twin])
  await e.settle()
  expect(e.shown[1]).not.toHaveBeenCalled()
  expect(e.asked).toHaveBeenCalledOnce()
  e.finish()
  await visit
  expect(e.shown[1]).toHaveBeenCalledOnce()
  expect(e.game.distantMeshes.has(e.twin)).toBe(false)
})

it("asks for the shared pipeline on the second ring's turn and shows neither ring before it is built (#1130)", async () => {
  const e = await twins()
  await e.draw()
  expect(e.asked).toHaveBeenCalledTimes(1)
  expect(e.other).not.toHaveBeenCalled()
  for (const listener of e.shown) expect(listener).not.toHaveBeenCalled()
  await e.draw()
  e.finish()
  await e.settle()
  expect(e.asked).toHaveBeenCalledTimes(1)
  for (const listener of e.shown) expect(listener).toHaveBeenCalledTimes(1)
  expect(e.other).not.toHaveBeenCalled()
  await e.draw()
  await e.draw()
  await e.draw()
  expect(e.other).toHaveBeenCalledTimes(1)
  expect(e.game.lateList.busy).toBe(false)
})

it.each(['restored', 'dropped', 'refused'])('keeps pumping while the shared target is missing, then releases both rings when %s (#1130)', async outcome => {
  const e = await twins()
  e.target(false)
  await e.draw()
  expect(e.asked).not.toHaveBeenCalled()
  expect(e.shown[1]).not.toHaveBeenCalled()
  await e.draw()
  await e.draw()
  await e.draw()
  expect(e.other).toHaveBeenCalledTimes(1)
  if (outcome === 'dropped') e.drawn.clear()
  else e.target(true)
  await e.draw()
  await e.draw()
  await e.draw()
  expect(e.asked).toHaveBeenCalledTimes(outcome === 'dropped' ? 0 : 1)
  if (outcome !== 'dropped') {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    e.finish(outcome === 'refused')
    await e.settle()
    if (outcome === 'refused') expect(warn).toHaveBeenCalledOnce()
  }
  for (const listener of e.shown) expect(listener).toHaveBeenCalledTimes(1)
  expect(e.game.lateList.busy).toBe(false)
})

it('submits the live frame draw before pumping deferred pipeline requests (#2020)', () => {
  const order: string[] = []
  const scene = new Scene()
  const game = Object.assign(Object.create(Game.prototype), {
    scene,
    renderer: { render: () => { order.push('draw') }, backend: {} },
    camera: { position: { x: 0, z: 0 } },
    systems: [],
    distantMeshes: new Map(),
    distantGoing: 0,
    distantVisibleMs: 1000,
    postChain: { render: () => { order.push('draw') }, drawnSceneTarget: () => null },
  })
  game.lateList.add('vehicles', {
    material: 'rey-hoverboard-deck', pipeline: {},
    ask(requests: Promise<void>[]) {
      order.push('pump')
      requests.push(new Promise<void>(() => {}))
      return true
    },
  })
  game.drawPresentedWorld(16, 16)
  expect(order).toEqual(['draw', 'pump'])
})

it('temporarily bumps empty InstancedMesh count from 0 to 1 during HiddenMeshes.show and restores it (#1971)', () => {
  const scene = new Scene()
  const geometry = new BoxGeometry(1, 1, 1)
  const material = new MeshBasicMaterial()
  const empty = new InstancedMesh(geometry, material, 4)
  empty.count = 0
  const active = new InstancedMesh(geometry, material, 4)
  active.count = 3
  const zeroCap = new InstancedMesh(geometry, material, 0)
  zeroCap.count = 0
  scene.add(empty, active, zeroCap)

  const shown = new HiddenMeshes(scene)
  shown.show([empty, active, zeroCap], true)
  expect(empty.count).toBe(1)
  expect(shown.has(empty)).toBe(true)
  expect(active.count).toBe(3)
  expect(shown.has(active)).toBe(false)
  expect(zeroCap.count).toBe(0)
  expect(shown.has(zeroCap)).toBe(false)

  // Repeat show before restore must preserve the original 0 count.
  shown.show([empty], true)
  expect(empty.count).toBe(1)

  shown.restore()
  expect(empty.count).toBe(0)
  expect(shown.has(empty)).toBe(false)
  expect(active.count).toBe(3)
  expect(zeroCap.count).toBe(0)
  geometry.dispose()
  material.dispose()
})
