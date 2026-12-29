import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WebGPURenderer } from 'three/webgpu'
import { BUSY_MS, BUSY_OPEN, BUSY_PASSES, keepChipBusy, type ReadyPass } from '../../src/core/busyChip'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import { Game } from '../../src/core/Game'

let turns: (() => void)[] = [], now = 0
/** The browser's next frame, and what follows from it. */
const frame = async () => { for (const turn of turns.splice(0)) turn(); await settle() }
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
beforeEach(() => {
  turns = []; now = 1000
  vi.stubGlobal('requestAnimationFrame', (turn: () => void) => turns.push(turn))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** A device that works `each` ms on a pass and answers `answer` ms late, when the test says so. */
function chip({ each = 2, answer = 1, refuses = null as { message: string } | null } = {}) {
  const sent: number[] = [], waits: (() => void)[] = [], log = { destroyed: 0, open: 0, most: 0, scopes: 0 }
  let passes = 0, working = 0
  const device = {
    createCommandEncoder: () => { passes = 0; return { beginRenderPass: () => { passes++; return { end() {} } }, finish: () => ({}) } },
    createTexture: () => ({ createView: () => ({}), destroy: () => { log.destroyed++ } }),
    pushErrorScope: () => { log.scopes++ }, popErrorScope: () => { log.scopes--; return Promise.resolve(sent.length ? refuses : null) },
    queue: {
      submit: () => { sent.push(passes); working = passes * each; log.most = Math.max(log.most, ++log.open) },
      onSubmittedWorkDone: () => new Promise<void>(done => { const takes = working + answer, sends = working > 0; working = 0; waits.push(() => { now += takes; if (sends) log.open--; done() }) }),
    },
  }
  const answered = async () => { waits.shift()?.(); await settle() }
  return { device: device as unknown as GPUDevice, sent, log, waits, answered }
}
const pass = (record = () => true): ReadyPass => ({ name: 'Bloom', format: 'rgba16float', width: 400, height: 800, record })

it('begins near the end of the wait, gives the chip one submission at a time and about 9 ms of work in each (#1477)', async () => {
  const c = chip(), failed = vi.fn(), wait = { waitedFor: BUSY_OPEN + 1, ready: undefined as ReadyPass | undefined, readyPass() { return this.ready } }
  const stop = keepChipBusy(c.device, wait, () => true, failed)
  await frame()
  expect(c.waits.length, 'too early').toBe(0)
  wait.waitedFor = BUSY_OPEN
  await frame()
  expect(c.waits.length, 'no pass is ready').toBe(0)
  wait.ready = pass()
  await frame()
  expect([c.waits.length, c.sent.length], 'first how long an answer takes').toEqual([1, 0])
  for (let i = 0; i < 6; i++) await c.answered()
  expect(c.sent.slice(0, 4)).toEqual([1, 4, 5, 5])
  expect([c.log.most, c.log.scopes, turns.length]).toEqual([1, 0, 0])
  const sent = c.sent.length, did = stop()
  expect([did.submissions, did.most, did.longestMs, did.pass, c.log.destroyed]).toEqual([sent, 5, 11, 'Bloom 400x800 rgba16float', 1])
  await c.answered(); await c.answered()
  expect([c.sent.length, failed.mock.calls.length], 'nothing after the wait').toEqual([sent, 0])
})

it('ends by itself after its time, and never sends more than its limit at once (#1477)', async () => {
  const c = chip({ each: 0.01 }), failed = vi.fn(), stop = keepChipBusy(c.device, { waitedFor: 1, readyPass: () => pass() }, () => true, failed)
  await frame()
  for (let i = 0; i < 2000 && c.waits.length; i++) await c.answered()
  expect([c.waits.length, turns.length, c.log.destroyed, Math.max(...c.sent), failed.mock.calls.length]).toEqual([0, 0, 1, BUSY_PASSES, 0])
  expect(stop().ms).toBeGreaterThanOrEqual(BUSY_MS)
  expect(stop().ms, 'by one submission at most').toBeLessThan(BUSY_MS + 20)
})

it('ends at a refusal, a pass three has thrown away and an entry given up, and holds nobody up (#1477)', async () => {
  const refused = chip({ refuses: { message: 'destroyed texture' } }), failed = vi.fn()
  keepChipBusy(refused.device, { waitedFor: 1, readyPass: () => pass() }, () => true, failed)
  await frame(); await refused.answered(); await refused.answered(); await refused.answered()
  expect([refused.sent.length, String(failed.mock.calls[0]?.[0]), refused.log.destroyed]).toEqual([1, 'Error: destroyed texture', 1])
  const gone = chip(), quiet = vi.fn()
  keepChipBusy(gone.device, { waitedFor: 1, readyPass: () => pass(() => false) }, () => true, quiet)
  await frame(); await gone.answered(); await gone.answered()
  expect([gone.sent.length, gone.log.destroyed, gone.log.scopes, quiet.mock.calls.length]).toEqual([0, 1, 0, 0])
  let go = true
  const left = chip()
  keepChipBusy(left.device, { waitedFor: 1, readyPass: () => pass() }, () => go, quiet)
  await frame(); await left.answered(); go = false; await left.answered(); await left.answered()
  expect([left.sent.length, left.log.destroyed]).toEqual([1, 1])
})

interface Look { quad?: boolean; name?: string; built?: boolean; refused?: boolean; size?: number; code?: string; depth?: boolean; targets?: number; indexed?: boolean }
/** Three's list of what it draws, and what it keeps on the device for each. */
function three(looks: Look[]) {
  const kept = new Map<object, object>(), scene = {}, asked = vi.fn()
  const objects = looks.map(({ quad = true, name = 'Bloom', built = true, refused, size = 10, code = '', depth = false, targets = 1, indexed = false }) => {
    const textures = Array.from({ length: targets }, () => ({})), pipeline = { fragmentProgram: { code } }, group = {}, buffer = {}
    for (const texture of textures) kept.set(texture, { texture: { width: size, height: size, sampleCount: 1, format: 'rgba16float' } })
    kept.set(pipeline, { pipeline: built ? { code } : undefined, error: refused }); kept.set(group, { group: { of: code } }); kept.set(buffer, { buffer: { of: code } })
    return { object: { isQuadMesh: quad }, material: { name }, scene: {}, pipeline, geometry: {}, context: { textures, depth, stencil: false, sampleCount: 1 },
      getBindings: () => [group], getVertexBuffers: () => [buffer], getIndex: () => indexed ? {} : null, getIndirect: () => null, getDrawParameters: () => ({ vertexCount: 3, instanceCount: 1, firstVertex: 0 }) }
  })
  const drawn = new Set<object>(objects)
  const renderer = { backend: { device: {}, get: (key: object) => kept.get(key) ?? {}, createRenderPipeline: asked, draw: asked }, _nodes: { nodeFrame: { frameId: 7 } }, _objects: { _renderObjects: drawn } }
  return { renderer, objects, drawn, asked, batch: CoveredPipelines.forRenderer(renderer as unknown as WebGPURenderer, scene)! }
}

it('takes the largest finished pass of the picture with the longest shader, and draws it past three (#1477)', () => {
  const t = three([
    { code: 'small', size: 5 }, { code: 'short' }, { code: 'the longest of these' }, { code: 'not there yet, and longer still', built: false }, { code: 'refused by the device, and longer', refused: true },
    { code: 'with a depth of its own, longer still', depth: true }, { code: 'into two textures at once, much longer', targets: 2 }, { code: 'a thing in the world, which is no pass', quad: false },
    { code: 'a generator that needs its pixels at once', name: 'noise' }, { code: 'one with an index, which none of them has', indexed: true },
  ])
  const ready = t.batch.readyPass()!, calls: unknown[] = []
  const encoder = new Proxy({}, { get: (_, name) => (...args: unknown[]) => { calls.push([name, ...args]) } }) as GPURenderPassEncoder
  expect([ready.format, ready.width, ready.height, ready.record(encoder)]).toEqual(['rgba16float', 10, 10, true])
  const of = { of: 'the longest of these' }
  expect(calls).toEqual([['setPipeline', { code: 'the longest of these' }], ['setBindGroup', 0, of], ['setVertexBuffer', 0, of], ['draw', 3, 1, 0]])
  t.drawn.delete(t.objects[2])
  expect([ready.record(encoder), calls.length], 'three has thrown it away').toEqual([false, 4])
  expect([t.asked.mock.calls.length, t.renderer._nodes.nodeFrame.frameId], 'three was asked for nothing').toEqual([0, 7])
  expect(three([{ built: false }]).batch.readyPass()).toBeUndefined()
})

it('finds in the installed three all it reads for that pass (#1477)', () => {
  const has = (file: string, lines: string[]) => { const text = readFileSync(new URL(`../../node_modules/three/src/renderers/${file}`, import.meta.url), 'utf8'); for (const line of lines) expect(text, line).toContain(line) }
  has('common/RenderObjects.js', ['this._renderObjects'])
  has('common/RenderObject.js', ['getBindings() {', 'getVertexBuffers() {', 'getIndex() {', 'getIndirect() {', 'getDrawParameters() {'])
  has('common/RenderObjectPipeline.js', ['this.fragmentProgram = fragmentProgram'])
  has('common/ProgrammableStage.js', ['this.code = code'])
  has('webgpu/WebGPUBackend.js', ['const bindGroupGPU = this.get( bindGroup ).group;', 'const buffer = this.get( vertexBuffer ).buffer;', 'const pipelineGPU = pipelineData.pipeline;', 'passEncoderGPU.draw( vertexCount, instanceCount, firstVertex, 0 );'])
  has('webgpu/utils/WebGPUTextureUtils.js', ['textureData.texture = '])
})

it('happens only when a link asks for it, and only on WebGPU (#1477)', () => {
  const before = flashSwitches.waitDraws, batch = { waitedFor: 99, readyPass: () => undefined }
  const starts = (query: string, backend = 'webgpu', device: object | null = {}) => {
    flashSwitches.waitDraws = readFlashSwitches(query).waitDraws
    return typeof Object.assign(Object.create(Game.prototype), { backend, renderer: { backend: { device } } }).busyChip(batch, new AbortController().signal) === 'function'
  }
  try { expect([starts(''), starts('?waitDraws=0'), starts('?waitDraws=1'), starts('?waitDraws=1', 'webgl'), starts('?waitDraws=1', 'webgpu', null)]).toEqual([false, false, true, false, false]) } finally { flashSwitches.waitDraws = before }
})
