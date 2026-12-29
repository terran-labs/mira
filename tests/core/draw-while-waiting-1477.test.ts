import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WebGPURenderer } from 'three/webgpu'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import { Game } from '../../src/core/Game'
import { entryWaitDraws, WAIT_DRAWS } from '../../src/core/quality'
import { drawWhileWaiting, WAIT_DRAW_OPEN } from '../../src/core/waitDraws'

let frames: (() => void)[] = []
/** The browser's next frame, and what follows from it. */
const frame = async () => { for (const turn of frames.splice(0)) turn(); await new Promise(done => setTimeout(done)) }
beforeEach(() => { frames = []; vi.stubGlobal('requestAnimationFrame', (turn: () => void) => frames.push(turn)) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

interface Thing { name: string; version: number; look: string; scene?: object }
/** The parts of three that decide whether something is drawn: what it has met, its shaders, and what it does when it meets something new. */
function threeLike() {
  const scene = {}, asked: string[] = [], drawn: string[] = [], thrown: string[] = [], pipelines = new Map<string, object>(), answers = new Map<object, () => void>()
  interface Known { object: object; scene: object; material: Thing; geometry: object; version: number; sourceMaterialVersion: number; needsGeometryUpdate: boolean; clippingContextCacheKey: string; initialNodesCacheKey: number; getDynamicCacheKey(): number; pipeline?: { cacheKey: string; ready: boolean; vertexProgram: object; fragmentProgram: object } }
  const known = new Map<object, Known>()
  const key = (item: Known) => item.material.name + ' ' + item.material.look
  class Three {
    _currentRenderContext = {}
    _currentSourceMaterial = null
    _nodes = { nodeFrame: { frameId: 0 } }
    _objects = { getChainMap: () => ({ get: ([object]: object[]) => known.get(object) }) }
    _pipelines = { get: (item: Known) => item, isReady: (item: Known) => !!item.pipeline?.ready, _getRenderCacheKey: (item: Known) => key(item) }
    backend = {
      device: {}, draw: (item: Known) => { drawn.push(item.material.name) },
      createRenderPipeline: (item: Known, pending: Promise<void>[] | null) => {
        asked.push(key(item))
        const { pipeline } = item
        if (pending) pending.push(new Promise<void>(done => { answers.set(pipeline!, () => { pipeline!.ready = true; done() }) }))
        else pipeline!.ready = true
      },
    }
    _renderObjectDirect(object: object, material: Thing, scene: object) {
      let item = known.get(object)
      if (item && item.version !== material.version) { thrown.push(material.name); item = undefined }
      if (!item) known.set(object, item = { object, scene, material, geometry: {}, version: material.version, sourceMaterialVersion: 0, needsGeometryUpdate: false, clippingContextCacheKey: '', initialNodesCacheKey: 1, getDynamicCacheKey: () => 1 })
      if (item.pipeline?.cacheKey !== key(item)) {
        item.pipeline = pipelines.get(key(item)) as Known['pipeline']
        if (!item.pipeline) {
          pipelines.set(key(item), item.pipeline = { cacheKey: key(item), ready: false, vertexProgram: {}, fragmentProgram: {} })
          this.backend.createRenderPipeline(item, null)
        }
      }
      if (item.pipeline.ready) this.backend.draw(item)
    }
  }
  const three = new Three(), things: Thing[] = ['ground', 'sky', 'cave'].map(name => ({ name, version: 0, look: 'plain' }))
  const draw = () => { for (const thing of things) three._renderObjectDirect(thing, thing, thing.scene ?? scene) }
  const batch = CoveredPipelines.forRenderer(three as unknown as WebGPURenderer, scene)!
  const answer = async (thing: Thing) => { answers.get(known.get(thing)!.pipeline!)!(); await new Promise(done => setTimeout(done)) }
  return { three, things, asked, drawn, thrown, known, draw, batch, answer }
}

it('draws what is built and touches nothing else: no shader is asked for, thrown away or marked by it (#1477)', async () => {
  /** An entry with new and changed things in sight during its wait, drawn in that time or not. Everything three was made to do. */
  const entry = async (drawing: boolean) => {
    const t = threeLike(), [ground, sky, cave] = t.things, seen: string[][] = []
    const inTheWait = () => { if (drawing) { t.drawn.length = 0; expect(t.batch.drawBuilt(t.draw)).toBe(t.drawn.length); seen.push([...t.drawn]) } }
    t.batch.run(true, t.draw)
    inTheWait()
    await t.answer(ground); await t.answer(sky)
    inTheWait()
    // Three met neither of these: something new, and a sky that changed since it was asked for.
    const late = { name: 'late', version: 0, look: 'plain' }
    t.things.push(late); sky.version++
    inTheWait()
    // The same material with another blend: three would ask for another shader.
    ground.look = 'see-through'
    inTheWait()
    ground.look = 'plain'; sky.version--; t.things.pop()
    const before = { asked: [...t.asked], thrown: [...t.thrown], open: t.batch.waitedFor, confirm: t.batch.needsConfirmation, met: t.known.size }
    await t.answer(cave)
    t.drawn.length = 0
    t.batch.run(false, t.draw)
    return { seen, before, after: { asked: t.asked, thrown: t.thrown, confirmed: [...t.drawn], ready: await t.batch.ready() } }
  }
  const plain = await entry(false), drawing = await entry(true)
  expect(drawing.seen).toEqual([[], ['ground', 'sky'], ['ground'], []])
  expect({ ...drawing, seen: [] }, 'and all it does afterwards is the same').toEqual(plain)
  expect(plain.before).toEqual({ asked: ['ground plain', 'sky plain', 'cave plain'], thrown: [], open: 1, confirm: true, met: 3 })
  expect(plain.after.confirmed, 'the confirmation submits every one').toEqual(['ground', 'sky', 'cave'])
})

it('lets a generator with a scene of its own draw, and gives three its own way of drawing back (#1477)', async () => {
  const t = threeLike(), noise = { name: 'noise texture', version: 0, look: 'plain', scene: {} }, own = t.three._renderObjectDirect
  t.things.push(noise)
  t.batch.drawBuilt(t.draw)
  expect(t.drawn, 'it draws once and needs its pixels at once').toEqual(['noise texture'])
  expect(() => t.batch.drawBuilt(() => { throw new Error('the driver said no') })).toThrow('the driver said no')
  expect([t.three._renderObjectDirect === own, Object.keys(t.three).includes('_renderObjectDirect')]).toEqual([true, false])
})

it('finds in the installed three all it looks at before it draws (#1477)', () => {
  const read = (file: string) => readFileSync(new URL(`../../node_modules/three/src/renderers/common/${file}`, import.meta.url), 'utf8')
  const has = (file: string, lines: string[]) => { for (const line of lines) expect(read(file), line).toContain(line) }
  has('Renderer.js', ['this._handleObjectFunction = this._renderObjectDirect;', '_renderObjectDirect( object, material, scene, camera, lightsNode, group, clippingContext, passId ) {',
    'this._currentRenderContext, clippingContext, passId );', 'this._currentSourceMaterial = material;'])
  has('RenderObjects.js', ['chainKeys[ 0 ] = object;', 'chainKeys[ 1 ] = material;', 'chainKeys[ 2 ] = renderContext;', 'chainKeys[ 3 ] = lightsNode;', 'chainKeys[ 4 ] = sourceMaterial;',
    'renderObject.version !== material.version || renderObject.sourceMaterialVersion !== sourceMaterialVersion || renderObject.needsUpdate || force'])
  has('RenderObject.js', ['this.initialNodesCacheKey !== this.getDynamicCacheKey() || this.clippingNeedsUpdate', 'this.clippingContext.cacheKey === this.clippingContextCacheKey', 'get needsGeometryUpdate()'])
  has('Pipelines.js', ['this._getRenderCacheKey( renderObject, stageVertex, stageFragment )', 'isReady( renderObject )'])
  has('RenderObjectPipeline.js', ['super( cacheKey )', 'this.vertexProgram = vertexProgram', 'this.fragmentProgram = fragmentProgram'])
})

/** The last stretch of a wait: `open` shaders to come, a chip that is busy until told otherwise. */
function waiting(open: number) {
  const wait = { waitedFor: open, get answered() { return this.waitedFor === 0 } }, chip: (() => void)[] = [], failed = vi.fn(), draw = vi.fn()
  const state = { idle: true }
  const stop = drawWhileWaiting(wait, { draw, idle: () => state.idle, finished: () => new Promise<void>(done => chip.push(done)) }, failed)
  return { wait, chip, draw, failed, state, stop }
}

it('draws only near the end, only after another shader was answered, and never two frames at once (#1477)', async () => {
  const w = waiting(WAIT_DRAW_OPEN + 1)
  await frame()
  expect(w.draw, 'too early').not.toHaveBeenCalled()
  w.wait.waitedFor = WAIT_DRAW_OPEN; w.state.idle = false
  await frame()
  expect(w.draw, 'the entry has work of its own to do').not.toHaveBeenCalled()
  w.state.idle = true
  await frame()
  expect(w.draw).toHaveBeenCalledTimes(1)
  w.wait.waitedFor--
  await frame()
  expect(w.draw, 'the chip still has the last one').toHaveBeenCalledTimes(1)
  w.chip.pop()!()
  await frame(); await frame()
  expect(w.draw).toHaveBeenCalledTimes(2)
  w.chip.pop()!()
  await frame(); await frame()
  expect(w.draw, 'no shader came since: it may be in their way').toHaveBeenCalledTimes(2)
  w.wait.waitedFor = 0
  await frame()
  expect([w.draw.mock.calls.length, frames.length, w.stop()], 'over with the last answer').toEqual([2, 0, 2])
})

it('stops when told, or at the first fault, and holds nobody up (#1477)', async () => {
  const told = waiting(3)
  told.stop()
  await frame(); await frame()
  expect([told.draw.mock.calls.length, frames.length]).toEqual([0, 0])
  const faulty = waiting(3)
  faulty.draw.mockImplementation(() => { throw new Error('the driver said no') })
  await frame(); faulty.wait.waitedFor--; await frame()
  expect([faulty.draw.mock.calls.length, faulty.failed.mock.calls.length, frames.length, faulty.stop()]).toEqual([1, 1, 0, 0])
})

it('leaves the counts of drawn frames and the picture\'s history as after a wait without it (#1477)', async () => {
  const drew: unknown[] = [], back = vi.fn(), chain = { covered: false, setCovered(on: boolean) { this.covered = on }, render: (_: object, __: object, camera: object) => { drew.push([camera, chain.covered]) }, restartHistory: vi.fn() }
  const camera = {}, prepare = vi.fn(), wait = { waitedFor: 2, answered: false, drawBuilt: (draw: () => void) => draw() }
  const game = Object.assign(Object.create(Game.prototype), { renderer: { backend: {} }, scene: {}, camera, postChain: chain, drawsHeld: true, systems: [{ keepDrawCount: () => back, prepareWorldDraw: prepare, prepareCoveredDraw: prepare }, {}] })
  const start = () => game.drawBuiltWorld(wait, new AbortController().signal, () => true) as () => void
  start()()
  expect([back.mock.calls.length, chain.restartHistory.mock.calls.length], 'nothing drawn, nothing to put back').toEqual([0, 0])
  frames = []
  const stop = start()
  await frame()
  expect([drew, chain.covered], 'the camera the player will have, as a covered frame').toEqual([[[camera, true]], false])
  stop()
  expect([back.mock.calls.length, chain.restartHistory.mock.calls.length, prepare.mock.calls.length]).toEqual([1, 1, 0])
})

it.each([true, false])('follows its one constant, and a link decides for a visit, with the constant at %s (#1477)', constant => {
  expect(entryWaitDraws.def.default).toBe(WAIT_DRAWS)
  const draws = (query: string, backend = 'webgpu') => {
    flashSwitches.waitDraws = readFlashSwitches(query).waitDraws
    return (Object.assign(Object.create(Game.prototype), { backend }) as { waitDraws: boolean }).waitDraws
  }
  const before = { link: flashSwitches.waitDraws, value: entryWaitDraws.value }
  try {
    entryWaitDraws.value = constant
    expect(['', '?waitDraws=1', '?waitDraws=0'].map(query => draws(query))).toEqual([constant, true, false])
    expect(draws('?waitDraws=1', 'webgl'), 'a browser that builds shaders where it draws them').toBe(false)
  } finally {
    flashSwitches.waitDraws = before.link
    entryWaitDraws.value = before.value
  }
})
