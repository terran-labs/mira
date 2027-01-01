import { readFileSync } from 'node:fs'
import type { WebGPURenderer } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import type { LatePart } from '../../src/core/lateShaderList'
import { CoveredPipelines, registerCoveredComposite, registerCoveredPassNode } from '../../src/core/coveredPipelines'
import { Game } from '../../src/core/Game'
import { BackSide, BoxGeometry, DoubleSide, FrontSide, Group, InstancedMesh, Line2NodeMaterial, Mesh, Scene, WebGPUCoordinateSystem } from 'three/webgpu'
import { isLateVehiclePart, vehiclePartsAsked, vehiclePartsWait, vehiclesSeen } from '../../src/core/lateVehicleParts'
import { droppedShaders } from '../../src/core/unseenShaders'
import { startupReportLines } from '../../src/core/diagnostics'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { Ripples } from '../../src/world/water/ripples'
import { installShaderProbe, shaderReport } from '../../tools/lib/shader-probe.mjs'
import { tracksLobbyLook } from '../../src/core/lobbyWarm'

/** Leave for later and then ask, one after the other, as a list with room for all would: never inside the draw that met them. */
function askAll(leaving: (leave: (part: LatePart) => Promise<void>) => void) {
  const line: { part: LatePart; done(ready: Promise<void>): void }[] = []
  leaving(part => new Promise<void>(done => line.push({ part, done })))
  return line.flatMap(({ part, done }) => {
    const requests: Promise<unknown>[] = [], there = part.ask(requests), ready = Promise.allSettled(requests).then(() => {})
    done(ready)
    return there ? [{ material: part.material, ready }] : []
  })
}
const askHeld = (batch: CoveredPipelines, needed?: (material: string) => boolean) => askAll(leave => batch.leaveHeld(leave, needed))

it('prepares a late arrival under cover and leaves unrelated scenery in the distance queue', async () => {
  const scene = new Scene(), stage = new Mesh(), far = new Mesh()
  stage.visible = far.visible = false
  scene.add(stage, far)
  let finish!: () => void
  const ticket = new Promise<void>(done => { finish = done })
  const backend = {
    device: {}, draw() {},
    createRenderPipeline(_object: object, requests: Promise<void>[] | null) { requests?.push(ticket) },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } }, render() {
    expect([stage.visible, stage.frustumCulled, far.visible]).toEqual([true, false, false])
    backend.createRenderPipeline({ scene, object: stage }, null)
  } }
  const game = Object.assign(Object.create(Game.prototype), { scene, renderer, distantMeshes: new Map(), drawsHeld: false })
  const arrived = vi.fn(), unrelated = vi.fn()
  game.warmHiddenMeshes([stage], arrived)
  game.warmHiddenMeshes([far], unrelated)
  await game.warmArrivalMeshes([stage])
  expect(arrived).not.toHaveBeenCalled()
  game.drawsHeld = true
  const pending = game.warmArrivalMeshes([stage])
  expect([stage.visible, stage.frustumCulled]).toEqual([false, true])
  expect(arrived).not.toHaveBeenCalled()
  finish()
  await pending
  expect(arrived).toHaveBeenCalledOnce()
  expect(unrelated).not.toHaveBeenCalled()
  expect([...game.distantMeshes.keys()]).toEqual([far])
})

it('warms only the hidden mesh without losing a live frame or revealing siblings', async () => {
  const scene = new Scene(), court = new Group(), drum = new Mesh(), sibling = new Mesh(), live = new Mesh()
  scene.add(court, live)
  court.add(drum, sibling)
  court.visible = false
  const submit = vi.fn()
  const create = vi.fn((_object: object, pending: Promise<void>[] | null) => pending?.push(Promise.resolve()))
  const backend = { device: {}, createRenderPipeline: create, draw: submit }
  const clock = { frameId: 5 }
  const renderer = { backend, _nodes: { nodeFrame: clock } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  const visible = { scene, object: live }, hidden = { scene, object: drum }
  batch.discoverHidden(drum, () => {
    expect([court.visible, sibling.visible, drum.frustumCulled]).toEqual([true, false, false])
    for (const item of [visible, hidden]) {
      backend.createRenderPipeline(item, null)
      backend.draw(item)
    }
  })
  expect(create).toHaveBeenCalledWith(visible, null)
  expect(create).toHaveBeenCalledWith(hidden, expect.any(Array))
  expect(await batch.ready()).toBe(true)
  expect(submit.mock.calls).toEqual([[visible]])
  expect(clock.frameId).toBe(5)
  expect(() => batch.discoverHidden(drum, () => { throw new Error('lost frame') })).toThrow('lost frame')
  expect([court.visible, sibling.visible, drum.frustumCulled]).toEqual([false, true, true])
  expect(backend.draw).toBe(submit)
  expect(backend.createRenderPipeline).toBe(create)
})

it.each(['hidden', 'visible', 'drawn early', 'drawn previously', 'sync'] as const)(
  'checks actual submissions during hidden pipeline discovery (%s)', async mode => {
    const scene = new Scene(), object = new Mesh(), info = { render: { drawCalls: 0 } }
    scene.add(object)
    object.visible = mode === 'visible'
    const ro = { scene, object, pipeline: {}, material: object.material }
    let resolve!: () => void, tick!: () => void, now = 0
    const request = new Promise<void>(done => { resolve = done })
    const backend = {
      device: {}, createNodeBuilder() {}, draw(_ro: object, stats: typeof info) { stats.render.drawCalls++ },
      createRenderPipeline(_ro: object, promises: Promise<void>[] | null) { if (mode !== 'sync') promises?.push(request) },
    }
    const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 }, getForRender() {} },
      _pipelines: { getForRender() {}, isReady: () => false }, compileAsync: async () => {} }
    const game = Object.assign(Object.create(Game.prototype), { scene, renderer, nextDistantMesh: () => object })
    const page = {
      mira: { game, shell: { playing: false } }, __phase: 'loading',
      requestAnimationFrame(fn: () => void) { tick = fn }, performance: { now: () => now },
      __shaderProbe: null as unknown as { attach(): void; snapshot(): unknown },
    }
    installShaderProbe(page)
    page.__shaderProbe.attach()
    page.mira.shell.playing = true
    const frame = () => { now += 16; tick() }
    frame(); frame(); frame()
    if (mode === 'drawn previously') backend.draw(ro, info)
    const batch = CoveredPipelines.forRenderer(renderer as unknown as WebGPURenderer, scene)!
    batch.discoverHidden(game.nextDistantMesh(), () => {
      backend.createRenderPipeline(ro, mode === 'visible' ? [] : null)
      if (mode !== 'visible') backend.draw(ro, info)
    })
    if (mode === 'drawn early') backend.draw(ro, info)
    frame()
    resolve()
    await batch.ready()
    object.visible = true
    backend.draw(ro, info)
    frame(); frame()
    const report = shaderReport(page.__shaderProbe.snapshot(), { before: 1, after: 1, cores: 8 })
    expect(report.builds).toHaveLength(1)
    if (mode === 'hidden') {
      expect(report.failures).toHaveLength(0)
      expect(report.lines.join('\n')).toContain('undrawn async warm-up')
    } else {
      expect(report.failures).toHaveLength(1)
      expect(report.failures[0].problem).toBe({
        visible: 'no hidden discovery or detached compile', 'drawn early': 'drawn before finish',
        'drawn previously': 'already drawn', sync: 'sync or unpaired build',
      }[mode])
    }
  },
)

it('asks for hidden meshes last without making the entry wait for them or draw them again (#1477)', async () => {
  const scene = new Scene(), cave = new Group(), finds = new Mesh(), pool = new Mesh(), sleeper = new Mesh(), ground = new Mesh(), late = new Mesh()
  scene.add(cave, ground, late); cave.add(finds, pool, sleeper)
  cave.visible = finds.visible = pool.visible = false
  const built: { object: object; done: () => void }[] = []
  const create = vi.fn((item: { object: object }, pending: Promise<void>[] | null) => { pending?.push(new Promise<void>(done => built.push({ object: item.object, done }))) })
  const submit = vi.fn(), backend = { device: {}, createRenderPipeline: create, draw: submit }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  // As three does: only what is visible reaches the backend, and a pipeline is asked for once.
  const asked = new Set<object>()
  const draw = () => scene.traverseVisible(object => {
    if (!(object as Mesh).isMesh) return
    const item = { scene, object, pipeline: object, geometry: object, material: (object as Mesh).material }
    if (!asked.has(object)) { asked.add(object); backend.createRenderPipeline(item, null) } else (backend.draw as (item: object) => void)(item)
  })
  batch.run(true, draw)
  batch.needsConfirmation = false
  expect(built.map(b => b.object)).toEqual([ground, late])

  const detached = new Mesh(); detached.visible = false
  let last!: ReturnType<typeof batch.leaveMeshes>
  askAll(leave => { last = batch.leaveMeshes([finds, detached, pool, ground], draw, leave) })
  expect(last.meshes, 'not what is detached or drawn anyway').toEqual([finds, pool])
  expect(built.map(b => b.object), 'after all others, and nothing that sleeps beside them').toEqual([ground, late, finds, pool])
  expect([cave.visible, finds.visible, pool.visible, sleeper.visible, finds.frustumCulled]).toEqual([false, false, false, true, true])
  expect(submit, 'nothing drawn').not.toHaveBeenCalled()
  let whole = false
  void last.ready.then(() => { whole = true })
  built[0].done(); built[1].done()
  expect(await batch.ready(), 'the entry goes on without them').toBe(true)
  built[2].done()
  await new Promise(done => setTimeout(done))
  expect(whole, 'one of two is not ready').toBe(false)
  built[3].done()
  await last.ready
  expect(whole).toBe(true)
})

it('holds back other vehicles\' own parts, asks for them last with the side they were met with, and never loses one (#1477)', async () => {
  const scene = {}, asked: { name: string; side: number; done: () => void }[] = []
  const create = vi.fn((item: { material: { name: string; side: number } }, pending: Promise<void>[] | null) => {
    pending?.push(new Promise<void>(done => asked.push({ name: item.material.name, side: item.material.side, done })))
  })
  const backend = { device: {}, createRenderPipeline: create, draw: vi.fn() }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const glass = { name: 'cyber-glass showroom 2', side: DoubleSide as number }, head = { name: 'rey-sculpt-head showroom 2', side: FrontSide as number }
  const paint = { name: 'paint showroom 2', side: FrontSide as number }
  const item = (material: typeof glass) => ({ scene, object: {}, geometry: {}, pipeline: {}, material })
  const draw = () => {
    // As three draws a two-sided transparent thing: its back, then its front.
    glass.side = BackSide; backend.createRenderPipeline(item(glass), null)
    glass.side = FrontSide; backend.createRenderPipeline(item(glass), null)
    glass.side = DoubleSide
    backend.createRenderPipeline(item(head), null); backend.createRenderPipeline(item(paint), null)
  }
  const names = () => asked.map(({ name, side }) => [name, side])

  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
  batch.run(true, draw)
  expect(names()).toEqual([[paint.name, FrontSide]])
  // An Omega came near meanwhile: its rider's head is waited for, the Cyber's panes are not.
  const parts = askHeld(batch, name => !isLateVehiclePart(name, new Set(['omega'])))
  expect(names().slice(1)).toEqual([[head.name, FrontSide], [glass.name, BackSide], [glass.name, FrontSide]])
  expect(glass.side, 'left as it was').toBe(DoubleSide)
  vehiclePartsAsked(parts.map(part => part.material), Promise.all(parts.map(part => part.ready)).then(() => {}))
  let entry = false
  const entered = batch.ready().then(ok => { entry = ok })
  asked[0].done()
  await new Promise(done => setTimeout(done))
  expect(entry, 'the seen part is still building').toBe(false)
  asked[1].done()
  await entered
  expect(entry).toBe(true)
  expect([vehiclePartsWait('omega'), vehiclePartsWait('buggy')]).toEqual([null, null])
  const wait = vehiclePartsWait('cyber')
  expect(wait, 'a switch to it waits').not.toBeNull()
  asked[2].done(); asked[3].done()
  await wait
  expect(vehiclePartsWait('cyber')).toBeNull()
  expect(askHeld(batch), 'each asked for once').toEqual([])
})

/** Three's bookkeeping of who shares a pipeline: thrown away means no bindings, and an entry that exists is never asked for twice. */
function threeLike() {
  interface Drawn { scene: object; object: object; geometry: object; material: { name: string; side: number }; pipeline: object; bindings: boolean; context?: object; dispose(): void }
  const scene = {}, drawn = new Set<Drawn>(), entries = new Map<string, object>(), built: string[] = [], broken = new Set<string>()
  // What the device has of each texture, and which pipelines it refused: three answers those requests as if they were built.
  const device = new Map<object, { format?: string; error?: boolean }>(), refused = new Set<string>()
  const get = (key: object) => { if (!device.has(key)) device.set(key, {}); return device.get(key)! }
  const create = (item: Drawn, pending: Promise<void>[] | null) => {
    if (!item.bindings) throw new TypeError("Cannot destructure property 'layoutGPU' of undefined")
    if (broken.has(item.material.name)) throw new Error('the driver said no')
    built.push(item.material.name)
    pending?.push(Promise.resolve().then(() => { if (refused.has(item.material.name)) get(item.pipeline).error = true }))
  }
  const backend = { device: {}, get, createRenderPipeline: create, draw: vi.fn() }
  const batch = CoveredPipelines.forRenderer({ backend, _objects: { _renderObjects: drawn }, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer, scene)!
  const draw = (name: string, key = name): Drawn => {
    const known = entries.get(key), item: Drawn = { scene, object: {}, geometry: {}, material: { name, side: FrontSide }, pipeline: known ?? {}, bindings: true, dispose() {
      item.bindings = false; drawn.delete(item)
      if (![...drawn].some(other => other.pipeline === item.pipeline)) entries.delete(key)
    } }
    drawn.add(item)
    if (!known) { entries.set(key, item.pipeline); backend.createRenderPipeline(item, null) }
    return item
  }
  return { batch, scene, built, broken, refused, device, draw }
}
const cyberGlass = 'cyber-glass showroom 2', reyHead = 'rey-sculpt-head showroom 2'

it.each([reyHead, 'rey-drape showroom 2', 'rey-hoverboard-deck', 'rey-hoverboard-wave', 'rey-personal-shield'])(
  'discovers %s without submitting the parked mesh even in a Sun depth pass (#1130)', name => {
    // The body can share the head material.
    const scene = {}, object = { name: 'rey-sculpt-body', material: { name, side: FrontSide } }, other = new Mesh()
    const colour = { scene, object, material: object.material, pipeline: {} }
    const depth = { ...colour, material: { name: 'Sun cascade 1 depth' }, pipeline: {} }
    const backend = { device: {}, createRenderPipeline: vi.fn(), draw: vi.fn() }
    const batch = CoveredPipelines.forRenderer({ backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer, scene)!
    batch.hold = material => isLateVehiclePart(material, new Set(['buggy']))
    batch.run(true, () => { backend.createRenderPipeline(depth, null); backend.createRenderPipeline(colour, null) })
    expect(backend.createRenderPipeline.mock.calls.map(([part]) => part)).toEqual([depth])
    const reports: (boolean | null)[] = []
    const confirm = () => { backend.draw(depth); backend.draw(colour) }
    batch.run(false, confirm, (_mesh, material) => material === object.material, (_mesh, sent) => reports.push(sent))
    expect(reports).toEqual([null])
    expect(backend.draw).not.toHaveBeenCalled()
    batch.run(false, () => backend.draw({ ...depth, object: other }))
    expect(backend.draw).toHaveBeenCalledOnce()
    // A Rey arriving during discovery needs both passes under cover.
    expect(askHeld(batch, material => !isLateVehiclePart(material, new Set(['rey'])))).toEqual([])
    expect(backend.createRenderPipeline.mock.calls.map(([part]) => part)).toEqual([depth, colour])
    batch.run(false, confirm)
    expect(backend.draw).toHaveBeenCalledTimes(3)
  },
)

it('asks for a held shader whose first wearer three has thrown away, and never ends an entry over it (#1477)', () => {
  const { batch, built, draw } = threeLike(), before = droppedShaders.length
  batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
  batch.run(true, () => {
    // Another graphics level replaces the glass: the new one has a pipeline of its own.
    draw(cyberGlass, 'level 4').dispose(); draw(cyberGlass, 'level 3')
    // Two heads share one pipeline and the first goes: three would never ask for it again.
    const head = draw(reyHead); draw(reyHead); head.dispose()
  })
  expect(built).toEqual([])
  const asked = askHeld(batch)
  expect(built, 'each once').toEqual([cyberGlass, reyHead])
  expect(asked.map(part => part.material)).toEqual([cyberGlass, reyHead])
  expect(droppedShaders.slice(before), 'the first glass, which nobody wears').toEqual([cyberGlass])
})

it.each(['discovery', 'confirmation'] as const)('treats both sides of a see-through part alike when three replaces one of them after the hold, in a %s draw (#1477)', phase => {
  const { batch, built, draw } = threeLike(), later: LatePart[] = [], reports: (boolean | null)[] = []
  const leave = (part: LatePart) => { later.push(part); return new Promise<void>(() => {}) }
  batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
  let back!: ReturnType<typeof draw>, head!: ReturnType<typeof draw>
  batch.run(true, () => { back = draw(cyberGlass, 'glass back'); draw(cyberGlass, 'glass front'); head = draw(reyHead, 'head back'); draw(reyHead, 'head front') })
  // An Omega came near: its rider is waited for, both sides of it. The Cyber's panes are not, neither side.
  batch.leaveHeld(leave, name => !isLateVehiclePart(name, new Set(['omega'])))
  expect([built, later.map(part => part.material)]).toEqual([[reyHead, reyHead], [cyberGlass, cyberGlass]])
  batch.needsConfirmation = false
  batch.run(phase === 'discovery', () => { back.dispose(); draw(cyberGlass, 'glass back, new light') }, () => true, (_object, sent) => { reports.push(sent) })
  expect(built, 'no side of the panes is built under the cover').toEqual([reyHead, reyHead])
  expect([later.length, reports, batch.needsConfirmation], 'nor handed on while the draw still shows the parked vehicle').toEqual([2, [null], false])
  batch.run(phase === 'discovery', () => { head.dispose(); draw(reyHead, 'head back, new light') })
  expect(built, 'both sides of what is waited for are').toEqual([reyHead, reyHead, reyHead])
  batch.leaveHeld(leave)
  expect(later.map(part => part.material), 'at the end of the entry').toEqual([cyberGlass, cyberGlass, cyberGlass])
  expect(later[2].ask([]), 'the new side can be asked for').toBe(true)
  expect(built.at(-1)).toBe(cyberGlass)
})

it('keeps a far thing hidden while it shares a shader that a later draw held back (#1477)', async () => {
  const { batch, scene, draw } = threeLike(), far = new Mesh()
  far.parent = scene as Mesh['parent']; far.visible = false
  batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
  batch.leaveHeld(() => Promise.resolve())
  const { ready } = batch.leaveMeshes([far], () => { draw(cyberGlass, 'one shader'); draw('ice floe', 'one shader').object = far }, () => Promise.resolve())
  let there = false
  void ready.then(() => { there = true })
  await new Promise(done => setTimeout(done))
  expect(there, 'its shader is still to come').toBe(false)
  expect(await batch.ready(), 'and the entry does not wait for it').toBe(true)
  expect(there).toBe(false)
  batch.leaveHeld(() => Promise.resolve())
  await ready
})

it('finds in the installed three the private list it looks for living wearers in (#1477)', () => {
  const read = (file: string) => readFileSync(new URL(`../../node_modules/three/src/renderers/common/${file}`, import.meta.url), 'utf8')
  // Without it every held request goes through its first wearer again, and one that is gone leaves its shader unbuilt.
  expect(read('Renderer.js')).toContain('this._objects = new RenderObjects(')
  for (const line of ['this._renderObjects = new Set()', 'this._renderObjects.add( renderObject )', 'this._renderObjects.delete( renderObject )']) expect(read('RenderObjects.js')).toContain(line)
})

it('lets one failing request neither stop the others nor stay invisible (#1477)', async () => {
  const { batch, built, broken, draw } = threeLike(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
    batch.run(true, () => { draw(cyberGlass); draw(reyHead) })
    batch.needsConfirmation = false
    broken.add(cyberGlass)
    expect(askHeld(batch).map(part => part.material)).toEqual([reyHead])
    expect(warn).toHaveBeenCalledWith('Late shader request failed', cyberGlass, expect.any(Error))
    expect(startupReportLines()).toContain('Late shader request failed x1')
    expect([await batch.ready(), batch.needsConfirmation], 'the entry goes on and draws once more').toEqual([true, true])
    broken.clear()
    draw(cyberGlass)
    expect(built, 'asked for anew when next drawn').toEqual([reyHead, cyberGlass])
  } finally { warn.mockRestore() }
})

it('keeps a late shader in the line while a resize has taken its target away, and asks through a wearer whose target is there (#1477)', () => {
  const { batch, built, device, draw } = threeLike(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const target = () => { const depthTexture = {}, colour = {}; return { depth: true, depthTexture, textures: [colour] } }
    const there = (context: ReturnType<typeof target>) => { for (const texture of [context.depthTexture, ...context.textures]) device.set(texture, { format: 'some format' }) }
    const old = target(), replaced = target(), parts: LatePart[] = []
    batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
    let head!: ReturnType<typeof draw>, other!: ReturnType<typeof draw>
    batch.run(true, () => { head = draw(reyHead); other = draw(reyHead); draw(cyberGlass).context = { depth: true, depthTexture: null, textures: null } })
    head.context = old; other.context = replaced
    void batch.leaveHeld(part => { parts.push(part); return Promise.resolve() })
    const part = parts.find(({ material }) => material === reyHead)!, canvas = parts.find(({ material }) => material === cyberGlass)!
    expect([part.askable!(), canvas.askable!()], 'the canvas itself always has its formats').toEqual([false, true])
    there(old); device.delete(old.textures[0])
    expect(part.askable!(), 'its colour alone is missing').toBe(false)
    there(replaced)
    expect(part.askable!(), 'the other one is drawn into a target that is there').toBe(true)
    const requests: Promise<unknown>[] = []
    expect([part.ask(requests), requests.length, built]).toEqual([true, 1, [reyHead]])
    // Nobody's target came back: they start anew instead of asking for what the device must refuse.
    device.clear()
    expect([part.ask(requests), requests.length, built]).toEqual([false, 1, [reyHead]])
    draw(reyHead)
    expect(built, 'asked for anew when next drawn').toEqual([reyHead, reyHead])
  } finally { warn.mockRestore() }
})

it('does not take a shader the device refused for one that is there (#1477)', async () => {
  const { batch, built, refused, draw } = threeLike(), warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
    batch.run(true, () => { draw(cyberGlass); draw(reyHead); draw(reyHead) })
    batch.needsConfirmation = false
    refused.add(reyHead)
    await Promise.all(askHeld(batch).map(part => part.ready))
    expect(built).toEqual([cyberGlass, reyHead])
    expect(warn.mock.calls.map(call => call[1]), 'said once, for the refused one').toEqual([reyHead])
    expect(batch.needsConfirmation).toBe(true)
    refused.clear()
    draw(reyHead); draw(cyberGlass)
    expect(built, 'only the refused one is asked for anew').toEqual([cyberGlass, reyHead, reyHead])
  } finally { warn.mockRestore() }
})

it('holds back only the instanced one of two shaders under one material name (#1477)', async () => {
  const scene = {}, asked: object[] = []
  const create = vi.fn((item: { object: object }, pending: Promise<void>[] | null) => { asked.push(item.object); pending?.push(Promise.resolve()) })
  const backend = { device: {}, createRenderPipeline: create, draw: vi.fn() }
  const batch = CoveredPipelines.forRenderer({ backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer, scene)!
  const material = { name: 'paint showroom 2', userData: { mergedPalette: true } }, body = new Mesh(), arms = new InstancedMesh(new BoxGeometry(), undefined, 4)
  const draw = () => { for (const object of [arms, body]) backend.createRenderPipeline({ scene, object, geometry: {}, pipeline: {}, material } as never, null) }
  batch.hold = name => isLateVehiclePart(name, new Set(['buggy']))
  batch.run(true, draw)
  expect(asked, 'the body is asked for at once').toEqual([body])
  const parts = askHeld(batch, name => !isLateVehiclePart(name, new Set(['buggy'])))
  expect(asked).toEqual([body, arms])
  vehiclePartsAsked(parts.map(part => part.material), Promise.all(parts.map(part => part.ready)).then(() => {}))
  expect([vehiclePartsWait('omega') === null, vehiclePartsWait('cyber') === null, vehiclePartsWait('buggy')], 'a switch to either waits').toEqual([false, false, null])
  await vehiclePartsWait('cyber')
  // With an Omega in sight its track hardware is needed: nothing is left for later.
  batch.hold = name => isLateVehiclePart(name, new Set(['omega']))
  batch.run(true, draw)
  expect(asked.length).toBe(4)
  expect(askHeld(batch)).toEqual([])
})

it('counts an Omega, Cyber or Rey near the landing and the player\'s own as seen, across the seam too (#1477)', () => {
  const scene = new Scene(), own = new Group(), truck = new Group(), cyber = new Group()
  own.name = 'rey-rig'; truck.name = 'omega-6x6'; cyber.name = 'cyber'
  own.position.set(1000, 0, 0); truck.position.set(-1000, 0, 0); cyber.position.set(500, 0, 0)
  scene.add(own, truck, cyber)
  expect([...vehiclesSeen(scene, own, own.position, 2048)].sort()).toEqual(['omega', 'rey'])
  const distant = vehiclesSeen(scene, cyber, cyber.position, 2048)
  expect(isLateVehiclePart('rey-hoverboard-wave', distant), 'an attached remote Rey can already ride').toBe(false)
})

it('shows late scenery only when every hidden pipeline is ready and its owner is still present', async () => {
  const scene = new Scene(), a = new Mesh(), b = new Mesh()
  scene.add(a, b)
  a.visible = b.visible = false
  const finish: (() => void)[] = []
  const backend = {
    device: {}, draw: vi.fn(),
    createRenderPipeline(_object: object, pending: Promise<void>[] | null) {
      pending!.push(new Promise<void>(resolve => finish.push(resolve)))
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    scene, distantMeshes: new Map(), renderer: { backend, _nodes: { nodeFrame: { frameId: 0 } } },
    postChain: { render() {
      for (const object of [a, b]) if (object.visible) backend.createRenderPipeline({ scene, object }, null)
    } },
    pause() {}, systems: [], quality: { dispose() {} },
  }) as Game
  game['drawPresentedWorld'](16, 0)
  game['drawPresentedWorld'](16, 1000)
  const draw = () => { for (let i = 0; i < 5; i++) game['drawPresentedWorld'](16, 16) }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const ready = vi.fn(), gone = vi.fn(), closed = vi.fn()
  game.warmHiddenMeshes([a, b, a], ready)
  const cancel = game.warmHiddenMeshes([b], gone)
  draw()
  draw()
  expect(finish).toHaveLength(2)
  cancel()
  finish[1]()
  await settle()
  expect(ready).not.toHaveBeenCalled()
  expect(gone).not.toHaveBeenCalled()
  finish[0]()
  await settle()
  expect(ready).toHaveBeenCalledTimes(1)
  game.warmHiddenMeshes([a], closed)
  draw()
  game.dispose()
  finish[2]()
  await settle()
  expect(closed).not.toHaveBeenCalled()
  expect(ready).toHaveBeenCalledTimes(1)
})

it('says when hidden meshes can be drawn, and says nothing for a batch that was withdrawn', async () => {
  const scene = new Scene(), waiting: (() => void)[] = []
  const backend = {
    device: {}, draw() {},
    createRenderPipeline(_object: object, pending: Promise<void>[] | null) { pending?.push(new Promise(done => waiting.push(done))) },
  }
  const renderer = {
    backend, _nodes: { nodeFrame: { frameId: 5 } },
    render() { scene.traverseVisible(o => { if (o instanceof Mesh) backend.createRenderPipeline({ scene, object: o }, null) }) },
  }
  const game = Object.assign(Object.create(Game.prototype), { renderer, scene, distantMeshes: new Map(), distantGoing: 0 }) as
    Pick<Game, 'warmHiddenMeshes'> & { drawPresentedWorld(ms: number, presented: number): void }
  game.drawPresentedWorld(16, 0)
  game.drawPresentedWorld(16, 1000)
  const draw = () => { for (let i = 0; i < 5; i++) game.drawPresentedWorld(16, 16) }
  const hidden = () => {
    const mesh = new Mesh()
    mesh.visible = false
    scene.add(mesh)
    return mesh
  }
  const built = async () => { for (const done of waiting.splice(0)) done(); await new Promise(next => setTimeout(next)) }
  const ready = vi.fn(), never = vi.fn()
  game.warmHiddenMeshes([hidden(), hidden()], ready)
  draw()
  await built()
  expect(ready, 'one of the two has not been asked for yet').not.toHaveBeenCalled()
  draw()
  expect(ready).not.toHaveBeenCalled()
  await built()
  expect(ready).toHaveBeenCalledTimes(1)

  const withdraw = game.warmHiddenMeshes([hidden()], never)
  draw()
  expect(waiting).toHaveLength(1)
  withdraw()
  await built()
  expect(never, 'its owner is gone').not.toHaveBeenCalled()
})

it('requires the selected material to submit geometry before reusing a vehicle look', () => {
  const scene = {}, root = new Group(), body = new Mesh(), unrelated = new Mesh()
  root.add(body)
  const info = { render: { drawCalls: 0 } }
  let visibleInstances = 0
  const backend = {
    device: {}, createRenderPipeline: vi.fn(),
    draw: (_object: object, stats: typeof info) => { if (visibleInstances) stats.render.drawCalls++ },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  const selected = tracksLobbyLook(root)
  const part = { scene, object: body, material: body.material, geometry: body.geometry, pipeline: {} }
  const draw = () => backend.draw(part, info)
  expect(batch.run(false, draw, selected)).toBe(false)
  expect(batch.run(true, draw, selected)).toBe(false)
  expect(batch.needsConfirmation).toBe(true)
  visibleInstances = 1
  expect(batch.run(false, () => backend.draw({ ...part, object: unrelated }, info), selected)).toBe(false)
  expect(batch.run(false, () => backend.draw({ ...part, material: {} }, info), selected)).toBe(false)
  expect(batch.run(false, draw, selected)).toBe(true)
  expect(batch.run(true, draw, selected)).toBe(true)
  part.pipeline = {}
  expect(batch.run(true, draw, selected)).toBe(false)
  expect(batch.run(false, () => {}, selected)).toBe(false)
})

it('issues both pending pipelines before confirmation and restores normal draws after a failure', async () => {
  const finish: (() => void)[] = []
  const submit = vi.fn()
  const create = vi.fn((_object: object, pending: Promise<void>[] | null) => {
    pending!.push(new Promise<void>(resolve => finish.push(resolve)))
  })
  const clock = { frameId: 10 }
  const backend = { device: {}, createRenderPipeline: create, draw: submit }
  const renderer = { backend, _nodes: { nodeFrame: clock } } as unknown as WebGPURenderer
  const scene = {}
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  const variants = [1, 2].map(() => ({ pipeline: {}, geometry: {}, scene }))
  for (const variant of variants) batch.run(true, () => {
    backend.createRenderPipeline(variant, null)
    backend.draw(variant)
  })
  expect(finish).toHaveLength(2)
  expect(submit).not.toHaveBeenCalled()
  const ready = batch.ready()
  finish.forEach(resolve => resolve())
  expect(await ready).toBe(true)
  expect(() => batch.run(false, () => {
    for (const variant of variants) { backend.draw(variant); backend.draw(variant) }
    throw new Error('failed effect')
  })).toThrow('failed effect')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(backend.createRenderPipeline).toBe(create)
  expect(backend.draw).toBe(submit)
  backend.draw(variants[0])
  expect(submit).toHaveBeenCalledTimes(3)
})

it('defers the final glass quad but submits intermediate texture generators during discovery', async () => {
  const submit = vi.fn()
  const create = vi.fn((_object: object, pending: Promise<void>[] | null) => {
    pending?.push(Promise.resolve())
  })
  const backend = { device: {}, createRenderPipeline: create, draw: submit }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, {})!
  const quad = {}
  registerCoveredComposite({ _quadMesh: quad })
  const final = { object: quad, scene: {}, pipeline: {}, geometry: {} }
  const intermediate = { ...final, object: {} }
  batch.run(true, () => {
    for (const pass of [intermediate, final]) {
      backend.createRenderPipeline(pass, null)
      backend.draw(pass)
    }
  })
  expect(create.mock.calls[0][1]).toBeNull()
  expect(create.mock.calls[1][1]).toHaveLength(1)
  expect(submit.mock.calls).toEqual([[intermediate]])
  expect(await batch.ready()).toBe(true)
  batch.run(false, () => backend.draw(final))
  expect(submit).toHaveBeenLastCalledWith(final)
})

it('finishes transient WebGL post links before a target switch can retire their programs', () => {
  const scene = {}
  const backend = { parallel: true, createRenderPipeline: vi.fn(), draw: vi.fn() }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  const passes = ['RTT', 'TAAU.resolve', 'GTAO', 'SSS', 'SSGI', 'Bloom'].map(name => ({
    scene: {}, object: { isQuadMesh: true }, material: { name }, pipeline: {}, geometry: {},
  }))
  batch.run(true, () => passes.forEach(pass => backend.createRenderPipeline(pass, null)))
  expect(backend.createRenderPipeline.mock.calls.map(call => call[1])).toEqual([null, null, null, null, null, []])
})

it.each(['WebGL', 'WebGPU'])('finishes only transient WebGL wire links before retirement on %s', async api => {
  const scene = {}
  const wire = { scene, object: {}, material: new Line2NodeMaterial(), pipeline: {}, geometry: {} }
  const surface = { ...wire, material: new Mesh().material, pipeline: {} }
  const linked: object[] = []
  let retired = false
  const backend = {
    parallel: true, device: api === 'WebGPU' ? {} : undefined, draw: vi.fn(),
    createRenderPipeline(pass: object, pending: Promise<void>[] | null) {
      if (pending === null) { linked.push(pass); return }
      pending.push(Promise.resolve().then(() => {
        if (pass === wire && retired) throw new Error('Polled a deleted WebGL program')
        linked.push(pass)
      }))
    },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  batch.run(true, () => backend.createRenderPipeline(wire, null))
  expect(batch.needsConfirmation).toBe(true)
  batch.run(true, () => backend.createRenderPipeline(surface, null))
  // Three replaces the wire render object before the next parallel completion check.
  retired = api === 'WebGL'
  expect(linked).toEqual(retired ? [wire] : [])
  expect(await batch.ready()).toBe(true)
  expect(linked).toEqual([wire, surface])
})

it('keeps retired WebGL programs alive until their parallel link checks finish', async () => {
  const scene = {}, world = { pipeline: {}, scene }, helper = { pipeline: {} }, unrelated = {}
  const finish: (() => void)[] = []
  const destroy = vi.fn()
  const backend = {
    parallel: true, draw: vi.fn(), destroyPipeline: destroy,
    createRenderPipeline(_object: object, requests: Promise<void>[] | null) {
      requests!.push(new Promise<void>(resolve => finish.push(resolve)))
    },
  }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const first = CoveredPipelines.forRenderer(renderer, scene)!
  const second = CoveredPipelines.forRenderer(renderer, scene)!
  first.run(true, () => backend.createRenderPipeline(world, null))
  second.runHelpers(() => backend.createRenderPipeline(helper, null))
  backend.destroyPipeline(world.pipeline)
  backend.destroyPipeline(unrelated)
  expect(destroy.mock.calls).toEqual([[unrelated]])
  finish[0]()
  expect(await first.ready()).toBe(true)
  backend.destroyPipeline(helper.pipeline)
  expect(destroy.mock.calls).toEqual([[unrelated], [world.pipeline]])
  finish[1]()
  expect(await second.ready()).toBe(true)
  expect(destroy.mock.calls).toEqual([[unrelated], [world.pipeline], [helper.pipeline]])
  expect(backend.destroyPipeline).toBe(destroy)
})

it('reuses only previously submitted geometry and pipelines on the same backend', () => {
  const backend = { parallel: true, draw: vi.fn(), createRenderPipeline: vi.fn() }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 1 } } } as unknown as WebGPURenderer
  const scene = {}, object = { pipeline: {}, geometry: {}, scene }
  const visit = () => {
    const batch = CoveredPipelines.forRenderer(renderer, scene)!
    batch.run(true, () => backend.draw(object))
    return batch
  }
  expect(visit().needsConfirmation).toBe(true)
  const first = visit()
  first.run(false, () => backend.draw(object))
  expect(visit().needsConfirmation).toBe(false)
  object.pipeline = {}
  expect(visit().needsConfirmation).toBe(true)
  first.run(false, () => backend.draw(object))
  object.geometry = {}
  expect(visit().needsConfirmation).toBe(true)
})

it('confirms a cold scene even when Three skips every draw until its pipeline is ready', async () => {
  const create = (_object: object, pending: Promise<void>[] | null) => pending?.push(Promise.resolve())
  const backend = { device: {}, createRenderPipeline: create, draw: vi.fn() }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const scene = {}, mesh = { scene, object: {}, geometry: {}, pipeline: {} }
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  batch.run(true, () => backend.createRenderPipeline(mesh, null))
  expect(await batch.ready()).toBe(true)
  expect(batch.needsConfirmation).toBe(true)
  batch.run(false, () => backend.draw(mesh))
  expect(backend.draw).toHaveBeenCalledWith(mesh)
})

it('defers CloudTemporal and FroxelFogNode materials asynchronously during discovery (#151)', async () => {
  const finish: (() => void)[] = []
  const submit = vi.fn()
  const create = vi.fn((_object: object, pending: Promise<void>[] | null) => {
    pending?.push(new Promise<void>(resolve => finish.push(resolve)))
  })
  const backend = { device: {}, createRenderPipeline: create, draw: submit }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, {})!

  const cloudMat = { name: 'Cloud temporal resolve' }
  const injectMat = { name: 'Froxel inject' }
  const gatherMat = { name: 'Froxel gather' }
  registerCoveredPassNode({ material: cloudMat })
  registerCoveredPassNode({ injectMaterial: injectMat, gatherMaterial: gatherMat })

  const passes = [
    { scene: {}, object: { isQuadMesh: true }, material: cloudMat, pipeline: {}, geometry: {} },
    { scene: {}, object: { isQuadMesh: true }, material: injectMat, pipeline: {}, geometry: {} },
    { scene: {}, object: { isQuadMesh: true }, material: gatherMat, pipeline: {}, geometry: {} },
    // Name-based fallback for unregistered Cloud temporal / Froxel quads.
    { scene: {}, object: { isQuadMesh: true }, material: { name: 'Froxel scatter' }, pipeline: {}, geometry: {} },
  ]
  batch.run(true, () => {
    for (const p of passes) {
      backend.createRenderPipeline(p, null)
      backend.draw(p)
    }
  })
  expect(finish).toHaveLength(4)
  expect(submit).not.toHaveBeenCalled()
  const ready = batch.ready()
  finish.forEach(r => r())
  expect(await ready).toBe(true)
})

it('discovers SkyEnvironmentMap (binding IBL up front) and WaterRipples inside runHelpers, then runs full real draws on confirmation (#151)', async () => {
  const finish: (() => void)[] = []
  const submit = vi.fn()
  const create = vi.fn((_object: object, pending: Promise<void>[] | null) => {
    pending?.push(new Promise<void>(resolve => finish.push(resolve)))
  })
  const backend = { device: {}, createRenderPipeline: create, draw: submit }
  const renderCalls: unknown[] = []
  let activeRt: unknown = null, activeFace = 0, activeMip = 0, activeMrt: unknown = null
  const renderer = {
    backend,
    _nodes: { nodeFrame: { frameId: 0 } },
    coordinateSystem: WebGPUCoordinateSystem,
    xr: { enabled: false },
    autoClear: true,
    autoClearColor: true,
    reversedDepthBuffer: false,
    getRenderTarget: () => activeRt,
    setRenderTarget: (rt: unknown, face = 0, mip = 0) => { activeRt = rt; activeFace = face; activeMip = mip },
    getActiveCubeFace: () => activeFace,
    getActiveMipmapLevel: () => activeMip,
    getMRT: () => activeMrt,
    setMRT: (m: unknown) => { activeMrt = m },
    getClearColor: (c: { set(n: number): unknown }) => c,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    clear: () => {},
    render: (obj: unknown) => {
      renderCalls.push(obj)
      const ro = { scene: {}, object: obj as object, material: {}, pipeline: {}, geometry: {} }
      backend.createRenderPipeline(ro, null)
      backend.draw(ro)
    },
  } as unknown as WebGPURenderer

  const scene = new Scene()
  const sky = new AlienSkyMesh()
  const reflections = new SkyEnvironmentMap(scene, renderer, sky)
  const ripples = new Ripples()
  ripples.attach(renderer)
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  try {
    expect(scene.environment).toBeNull()
    batch.runHelpers(() => {
      reflections.discover()
      ripples.prepareCovered(true)
    })
    // IBL texture is bound BEFORE world discovery while ready stays false for full confirmation.
    expect(scene.environment).toBeTruthy()
    expect(reflections.ready).toBe(false)
    // 1 sky capture face + 1 GGX filter face + 1 ripple quad = 3 async helper pipelines, 0 real GPU draws yet.
    expect(finish).toHaveLength(3)
    expect(submit).not.toHaveBeenCalled()
    expect(batch.needsConfirmation).toBe(true)

    const ready = batch.ready()
    finish.forEach(r => r())
    expect(await ready).toBe(true)

    // Confirmation pass outside batch.run executes real full draws: 6 capture faces + 24 filter faces + 1 ripple flat field = 31 draws.
    renderCalls.length = 0
    reflections.update(0, 2)
    ripples.prepareCovered(false)
    expect(reflections.ready).toBe(true)
    expect(renderCalls).toHaveLength(31)
    expect(submit).toHaveBeenCalledTimes(31)
  } finally {
    ripples.dispose()
    reflections.dispose()
    sky.disposeViewLut()
    sky.geometry.dispose()
  }
})
