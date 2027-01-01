import { expect, it, vi } from 'vitest'
import { Group, Mesh, Scene, type WebGPURenderer } from 'three/webgpu'
import { Game } from '../../src/core/Game'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { LateShaderList, SHADER_LANES } from '../../src/core/lateShaderList'
import { installShaderProbe, shaderReport } from '../../tools/lib/shader-probe.mjs'

// Drive the real entry, covered traversal and queue. Only the renderer and
// frame clock are substitutes. All meshes have the same name.
function entry() {
  const scene = new Scene(), group = new Group(), info = { render: { drawCalls: 0 } }
  scene.add(group)
  group.visible = false
  function wearer() {
    const object = new Mesh()
    object.name = 'same'
    group.add(object)
    return { scene, object, pipeline: {}, material: { name: 'glass', side: 0 } }
  }
  const a = wearer(), b = wearer(), objects = new Set([a, b])
  type Item = typeof a
  let tick!: () => void, now = 0
  const sent: Item[] = []
  let resolve!: () => void, fail!: (reason: Error) => void
  const request = new Promise<void>((done, reject) => { resolve = done; fail = reject })
  const backend = {
    device: {}, createNodeBuilder() {},
    draw(_ro: Item, stats: typeof info) { stats.render.drawCalls++ },
    createRenderPipeline(ro: Item, requests: Promise<unknown>[]) {
      sent.push(ro)
      page.__shaderProbe.native('createRenderPipelineAsync', 'stage', request)
      requests.push(request)
    },
  }
  const renderer = {
    backend, _nodes: { nodeFrame: { frameId: 0 }, getForRender() {} }, _objects: { _renderObjects: objects },
    compileAsync: async () => {},
    _pipelines: { isReady: () => false, getForRender(ro: Item) { backend.createRenderPipeline(ro, []); return ro.pipeline } },
    render() { if (group.visible && a.object.visible) this._pipelines.getForRender(a) },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    scene, renderer, camera: { position: { x: 0, z: 0 } }, systems: [],
    distantMeshes: new Map(), distantVisibleMs: 1000, distantGoing: 0,
  })
  const list: LateShaderList = game.lateList
  const batch = CoveredPipelines.forRenderer(renderer as unknown as WebGPURenderer, scene)!
  const page = {
    mira: { game, shell: { playing: false } }, __phase: 'loading',
    requestAnimationFrame(fn: () => void) { tick = fn }, performance: { now: () => now },
    __shaderProbe: null as unknown as {
      attach(): void; native(kind: string, label: string, result: Promise<void>): void; snapshot(): unknown
    },
  }
  installShaderProbe(page)
  page.__shaderProbe.attach()
  const frame = (ms = 16) => { now += ms; tick() }
  frame(); frame(); frame()
  async function far() {
    // Fill the covered slots so the real list leaves this request for play.
    batch.track(Array(SHADER_LANES).fill(request))
    game.warmHiddenMeshes([a.object])
    await game.askLateShaders(batch, async () => {})
    expect(sent).toHaveLength(0)
    expect(list.busy).toBe(true)
  }
  function hold(items = [a]) {
    batch.hold = () => true
    batch.run(true, () => { for (const item of items) renderer._pipelines.getForRender(item) })
    game.leaveHeldBack(batch)
    expect(sent).toHaveLength(0)
  }
  function reveal() { page.mira.shell.playing = true; frame(); list.play() }
  async function finish(reject = false) {
    frame()
    if (reject) fail(new Error('failed compilation'))
    else resolve()
    while (list.building) {
      await list.finished()
      frame(); list.presented(false)
      frame(); list.presented(false)
      frame(); list.pump()
    }
    frame(); frame()
    return shaderReport(page.__shaderProbe.snapshot(), { before: 1, after: 1, cores: 8 })
  }
  return { a, b, objects, group, batch, backend, info, game, page, list, sent, far, hold, frame, reveal, finish }
}

it('leaveMeshes hands a hidden object to the real list for a later frame', async () => {
  const e = entry()
  await e.far()
  expect(e.group.visible).toBe(false)
  e.frame()
  e.reveal()
  expect(e.sent).toEqual([e.a])
  const report = await e.finish()
  expect(report.failures).toEqual([])
  expect(report.counts).toEqual({ builds: 2, pipelines: 1 })
  expect(report.builds.map(row => row.via)).toEqual(['leaveMeshes', 'leaveMeshes'])
  expect(report.lines.join(' ')).toContain('"exposed":true')
})

it.each(['omitted', 'throw'] as const)('leaveMeshes rejects an unconfirmed handoff (%s)', async mode => {
  const e = entry(), leave = e.batch.leaveMeshes.bind(e.batch)
  e.batch.leaveMeshes = (...args) => {
    const result = leave(...args)
    if (mode === 'throw') throw new Error('entry interrupted')
    return { ...result, meshes: [] }
  }
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try { await e.far() } finally { warning.mockRestore() }
  e.game.distantMeshes.clear()
  e.reveal()
  expect((await e.finish()).failures[0].problem).toBe('unverified deferred request')
})

it('leaveHeld attributes two passes to the actual wearer, one at a time', async () => {
  const e = entry()
  const replacement = { ...e.b, pipeline: e.a.pipeline }
  e.objects.add(replacement)
  e.hold([e.a, e.b])
  e.objects.delete(e.a)
  e.reveal()
  expect(e.sent).toHaveLength(1)
  expect(e.sent[0]).toBe(replacement)
  const report = await e.finish()
  expect(e.sent[1]).toBe(e.b)
  expect(report.failures).toEqual([])
  expect(report.counts).toEqual({ builds: 4, pipelines: 2 })
  expect(report.builds.map(row => row.kind)).toEqual(['pipeline', 'createRenderPipelineAsync', 'pipeline', 'createRenderPipelineAsync'])
  expect(report.builds.every(row => row.via === 'leaveHeld')).toBe(true)
  const ids = report.builds.map(row => row.pipelineId)
  expect(ids[0]).not.toBe(ids[2])
  expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]])
})

it.each(['visible at handoff', 'new wearer', 'wrong list', 'wrong pipeline'] as const)('leaveHeld rejects %s', async mode => {
  const e = entry()
  e.group.visible = mode === 'visible at handoff'
  e.hold()
  e.group.visible = false
  if (mode === 'new wearer') {
    e.objects.delete(e.a)
    e.b.pipeline = e.a.pipeline
  }
  const create = e.backend.createRenderPipeline.bind(e.backend)
  e.backend.createRenderPipeline = (ro, requests) => {
    if (mode === 'wrong pipeline') ro.pipeline = {}
    create(ro, mode === 'wrong list' ? [] : requests)
  }
  e.reveal()
  const report = await e.finish()
  expect(report.failures).toHaveLength(2)
  expect(report.failures[0].problem).toBe('unverified deferred request')
})

it.each(['visible while waiting', 'visible at request', 'draw while waiting', 'draw before finish', 'mount', 'reject'] as const)(
  'the late list still fails on %s', async mode => {
    const e = entry()
    await e.far()
    if (mode === 'visible while waiting') { e.group.visible = true; e.frame(); e.group.visible = false }
    if (mode === 'draw while waiting') e.backend.draw({ ...e.b, pipeline: e.a.pipeline }, e.info)
    e.page.mira.shell.playing = true
    e.frame()
    if (mode === 'visible at request') e.group.visible = true
    e.list.play()
    e.group.visible = mode === 'mount'
    if (mode === 'draw before finish') e.backend.draw(e.a, e.info)
    const report = await e.finish(mode === 'reject')
    expect(report.failures).toHaveLength(2)
    expect(report.failures[0].problem).toBe({
      'visible while waiting': 'mounted before finish', 'visible at request': 'mounted before request',
      'draw while waiting': 'drawn before finish', 'draw before finish': 'drawn before finish',
      mount: 'mounted before finish', reject: 'compile rejected',
    }[mode])
  },
)

it.each([false, true])('keeps the prior draw and deferred origin on both failed rows (exposed %s)', async exposed => {
  const e = entry()
  const draw = () => e.backend.draw({ ...e.a, material: { name: 'prior pass', side: 0 }, pipeline: {} }, e.info)
  draw()
  e.hold()
  if (exposed) {
    e.page.mira.shell.playing = true
    e.page.__phase = 'entry dwell'
    e.frame()
    draw()
  } else {
    e.list.cover(() => 1)
  }
  e.reveal()
  const report = await e.finish()
  expect(report.failures).toHaveLength(2)
  for (const row of report.failures) {
    expect(row.problem).toBe('already drawn')
    expect(row.via).toBe('leaveHeld')
    expect(row.priorDraw).toMatchObject({ exposed, phase: exposed ? 'entry dwell' : 'loading',
      frame: exposed ? 3 : 2, worldScene: true, material: 'prior pass' })
    expect(row.priorDraw?.pipelineId).not.toBe(row.pipelineId)
  }
})

it('reports an incompatible game even if entry catches the hook error', () => {
  const e = entry()
  Object.defineProperty(e.batch, 'leaveMeshes', { value: undefined })
  expect(() => e.game.leaveHeldBack(e.batch)).toThrow(/probe does not fit this game.*leaveMeshes/)
  expect(() => e.page.__shaderProbe.snapshot()).toThrow(/probe does not fit this game.*leaveMeshes/)
})
