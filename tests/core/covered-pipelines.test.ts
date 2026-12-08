import type { WebGPURenderer } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { CoveredPipelines, registerCoveredComposite, withDiscardedSceneTarget } from '../../src/core/coveredPipelines'
import { Group, Mesh } from 'three/webgpu'
import { tracksLobbyLook } from '../../src/core/lobbyWarm'

it('confirms the same draws and layouts with one primitive on a discarded beauty attachment', () => {
  const scene = {}, discarded = {}, shadow = {}
  type Draw = { firstVertex: number; firstInstance: number; vertexCount: number; instanceCount: number }
  class RenderPart {
    scene = scene
    context = { renderTarget: discarded }
    geometry: { indirect?: object } = {}
    pipeline = {}
    material = { wireframe: false }
    object: { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isBatchedMesh?: boolean; occlusionTest?: boolean } = { isMesh: true }
    // The backend receives the already intersected material group and draw range.
    parameters: Draw | null = { firstVertex: 36, firstInstance: 4, vertexCount: 90, instanceCount: 50 }
    getDrawParameters() { return this.parameters }
  }
  const [tri, line, point, wire, zero, empty, batchMesh, indirect, shadowCaster, generator, queried] =
    Array.from({ length: 11 }, () => new RenderPart())
  line.object = { isLine: true }; point.object = { isPoints: true }; wire.material.wireframe = true
  tri.parameters!.instanceCount = 1
  zero.parameters!.vertexCount = 0; empty.parameters = null
  batchMesh.object.isBatchedMesh = true; indirect.geometry.indirect = {}
  shadowCaster.context.renderTarget = shadow; generator.scene = {}; queried.object.occlusionTest = true
  const parts = [tri, line, point, wire, zero, empty, batchMesh, indirect, shadowCaster, generator, queried]
  const original = parts.map(part => part.getDrawParameters())
  function collect(limited: boolean) {
    const draws = new Map<RenderPart, Draw>()
    const stats = { render: { drawCalls: 0 } }
    const backend = { parallel: true, createRenderPipeline() {}, draw(part: RenderPart) {
      const params = part.getDrawParameters()
      if (params && params.vertexCount > 0 && params.instanceCount > 0) {
        draws.set(part, { ...params })
        stats.render.drawCalls++
      }
    } }
    const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
    const batch = CoveredPipelines.forRenderer(renderer, scene)!
    const run = () => batch.run(false, () => parts.forEach(part => backend.draw(part)))
    if (limited) withDiscardedSceneTarget(discarded, run)
    else run()
    return draws
  }
  const full = collect(false), limited = collect(true)
  expect([...limited.keys()]).toEqual([...full.keys()])
  for (const [part, vertices, instances] of [[tri, 3, 1], [line, 2, 2], [point, 1, 2], [wire, 2, 2]] as const) {
    expect(limited.get(part)).toEqual({ ...full.get(part), vertexCount: vertices, instanceCount: instances })
  }
  for (const part of [batchMesh, indirect, shadowCaster, generator, queried]) expect(limited.get(part)).toEqual(full.get(part))
  expect(parts.map(part => part.getDrawParameters())).toEqual(original)
  expect(parts.every(part => !Object.hasOwn(part, 'getDrawParameters'))).toBe(true)
})

it('restores the original backend parameters when a discarded draw throws', () => {
  const target = {}, scene = {}, original = () => ({ vertexCount: 12, instanceCount: 4 })
  const part = { scene, object: { isMesh: true }, geometry: {}, pipeline: {}, context: { renderTarget: target }, getDrawParameters: original }
  const submit = vi.fn(() => {
    expect(part.getDrawParameters()).toEqual({ vertexCount: 3, instanceCount: 2 })
    throw Error('device lost')
  })
  const backend = { parallel: true, createRenderPipeline() {}, draw: (_part: object) => submit() }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } } } as unknown as WebGPURenderer
  const batch = CoveredPipelines.forRenderer(renderer, scene)!
  expect(() => withDiscardedSceneTarget(target, () => batch.run(false, () => backend.draw(part)))).toThrow('device lost')
  expect(part.getDrawParameters).toBe(original)
  submit.mockImplementationOnce(() => { expect(part.getDrawParameters()).toEqual({ vertexCount: 12, instanceCount: 4 }); throw Error('full draw') })
  expect(() => batch.run(false, () => backend.draw(part))).toThrow('full draw')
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
