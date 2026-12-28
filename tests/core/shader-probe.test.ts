import { expect, it } from 'vitest'
import { Group, Mesh, Scene } from 'three/webgpu'
import { installShaderProbe, shaderReport } from '../../tools/lib/shader-probe.mjs'

// Reproduce the covered batch calls without depending on the integration
// branch's Game. All meshes share a name. Identity is the only distinction.
function entry() {
  const scene = new Scene(), group = new Group(), info = { render: { drawCalls: 0 } }
  scene.add(group)
  group.visible = false
  const wearer = () => {
    const object = new Mesh()
    object.name = 'same'
    group.add(object)
    return { object, pipeline: {}, material: object.material }
  }
  const a = wearer(), b = wearer(), other = wearer()
  type Item = typeof a
  type Requests = Promise<void>[]
  let resolve!: () => void, fail!: (reason: Error) => void
  const request = new Promise<void>((done, reject) => { resolve = done; fail = reject })
  let tick!: () => void, now = 0
  const backend = {
    device: {},
    draw(_ro: Item, stats: typeof info) { stats.render.drawCalls++ },
    createRenderPipeline(_ro: Item, requests: Requests) {
      page.__shaderProbe.native('createRenderPipelineAsync', 'stage', request)
      requests.push(request)
    },
  }
  const renderer = {
    backend, _nodes: {},
    _pipelines: { getForRender(ro: Item) { backend.createRenderPipeline(ro, []); return ro.pipeline } },
  }
  const batch = {
    askLast(meshes: Mesh[], draw: () => void) {
      group.visible = true
      try { draw() } finally { group.visible = false }
      return { meshes }
    },
    held: [] as { ask(requests: Requests): void }[],
    askHeld() {
      const held = this.held
      this.held = []
      for (const part of held) part.ask([])
    },
  }
  const game = {
    scene, renderer,
    askHeldBack(batch: { askHeld(): void }) { batch.askHeld() },
    async askLateShaders(batch: { askHeld(): void }, late: () => void) {
      this.askHeldBack(batch)
      await Promise.resolve()
      late()
    },
  }
  const page = {
    mira: { game, shell: { playing: false } }, __phase: 'loading',
    requestAnimationFrame(fn: () => void) { tick = fn }, performance: { now: () => now },
    __shaderProbe: null as unknown as {
      attach(): void; native(kind: string, label: string, result: Promise<void>): void; snapshot(): unknown
    },
  }
  installShaderProbe(page)
  page.__shaderProbe.attach()
  const frame = () => { now += 16; tick() }
  frame(); frame(); frame()
  const finish = async (reject = false) => {
    page.mira.shell.playing = true
    frame()
    if (reject) fail(new Error('failed compilation'))
    else resolve()
    await request.catch(() => { /* The report must still reject the request. */ })
    frame(); frame()
    return shaderReport(page.__shaderProbe.snapshot(), { before: 1, after: 1, cores: 8 })
  }
  return { a, b, other, scene, group, game, batch, backend, info, finish, get: renderer._pipelines.getForRender }
}

it('askLast credits only the requested hidden meshes during the covered traversal', async () => {
  const { a, b, other, game, batch, get, finish } = entry()
  await game.askLateShaders(batch, () => {
    batch.askLast([a.object, b.object], () => { get(a); get(b); get(other) })
    get(a)
  })
  const report = await finish()
  expect(report.counts).toEqual({ builds: 8, pipelines: 2 })
  expect(report.builds.filter(row => row.via === 'askLast')).toHaveLength(4)
  expect(report.failures.map(row => row.problem)).toEqual(Array(4).fill('no hidden discovery or detached compile'))
})

it.each(['visible', 'omitted', 'mount', 'draw', 'reject'] as const)('askLast rejects %s', async mode => {
  const { a, other, group, scene, game, batch, backend, info, get, finish } = entry()
  if (mode === 'visible') scene.add(a.object)
  if (mode === 'omitted') {
    const ask = batch.askLast
    batch.askLast = (meshes, draw) => { ask(meshes, draw); return { meshes: [] } }
  }
  await game.askLateShaders(batch, () => batch.askLast([a.object], () => get(a)))
  if (mode === 'mount') group.visible = true
  if (mode === 'draw') backend.draw({ ...other, pipeline: a.pipeline }, info)
  const { failures } = await finish(mode === 'reject')
  expect(failures).toHaveLength(2)
  expect(failures[0].problem).toBe({
    visible: 'no hidden discovery or detached compile', omitted: 'not accepted by askLast',
    mount: 'mounted before finish', draw: 'drawn before finish', reject: 'compile rejected',
  }[mode])
})

it('askHeld attributes both passes to the replacement wearer and keeps native rows paired', async () => {
  const { a, b, backend, game, batch, finish } = entry()
  b.object.name = 'replacement'
  b.pipeline = a.pipeline
  for (const pipeline of [a.pipeline, {}]) {
    batch.held.push({ ask: requests => backend.createRenderPipeline({ ...b, pipeline }, requests) })
  }
  await game.askLateShaders(batch, () => {})
  const report = await finish()
  expect(report.failures).toEqual([])
  expect(report.counts).toEqual({ builds: 4, pipelines: 2 })
  expect(report.builds.map(row => row.kind)).toEqual(['pipeline', 'createRenderPipelineAsync', 'pipeline', 'createRenderPipelineAsync'])
  expect(report.builds.every(row => row.via === 'askHeld' && row.what.includes('replacement'))).toBe(true)
  const ids = report.builds.map(row => row.pipelineId)
  expect(ids[0]).not.toBe(ids[2])
  expect(ids).toEqual([ids[0], ids[0], ids[2], ids[2]])
})

it.each(['visible', 'unrelated', 'draw', 'reject'] as const)('askHeld rejects %s even on an interrupted entry', async mode => {
  const { a, scene, backend, info, game, batch, finish } = entry()
  if (mode === 'visible') scene.add(a.object)
  batch.held.push({ ask: requests => backend.createRenderPipeline(a, mode === 'unrelated' ? [] : requests) })
  game.askHeldBack(batch)
  if (mode === 'draw') backend.draw(a, info)
  const { failures } = await finish(mode === 'reject')
  expect(failures).toHaveLength(2)
  expect(failures[0].problem).toBe({
    visible: 'no hidden discovery or detached compile', unrelated: 'no hidden discovery or detached compile',
    draw: 'drawn before finish', reject: 'compile rejected',
  }[mode])
})
