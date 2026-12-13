import type { WebGPURenderer } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { CoveredPipelines, registerCoveredComposite } from '../../src/core/coveredPipelines'
import { Group, Line2NodeMaterial, Mesh } from 'three/webgpu'
import { tracksLobbyLook } from '../../src/core/lobbyWarm'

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
