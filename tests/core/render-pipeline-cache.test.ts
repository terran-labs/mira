import { describe, expect, it, vi } from 'vitest'
import { installRenderPipelineCache } from '../../src/core/renderPipelineCache'

function makeFakeDevice() {
  let bglN = 0, plN = 0, syncN = 0, asyncN = 0
  const device = {
    createBindGroupLayout: vi.fn((desc: unknown) => ({ kind: 'bgl', id: ++bglN, desc })),
    createPipelineLayout: vi.fn((desc: unknown) => ({ kind: 'pl', id: ++plN, desc })),
    createRenderPipeline: vi.fn((desc: unknown) => ({ kind: 'pipe-sync', id: ++syncN, desc })),
    createRenderPipelineAsync: vi.fn(async (desc: unknown) => ({ kind: 'pipe-async', id: ++asyncN, desc })),
  }
  const renderer = { backend: { isWebGPUBackend: true, device } } as never
  return { device, renderer }
}

describe('installRenderPipelineCache', () => {
  it('deduplicates identical bind group layouts, pipeline layouts, and async render pipelines regardless of label', async () => {
    const { device, renderer } = makeFakeDevice()
    const origBgl = device.createBindGroupLayout
    const origPl = device.createPipelineLayout
    const origAsync = device.createRenderPipelineAsync
    installRenderPipelineCache(renderer)

    const bgl1 = device.createBindGroupLayout({
      label: 'a',
      entries: [
        { binding: 1, visibility: 2, sampler: { type: 'filtering' } },
        { binding: 0, visibility: 3, buffer: { type: 'uniform' } },
      ],
    })
    const bgl2 = device.createBindGroupLayout({
      label: 'b',
      entries: [
        { binding: 0, visibility: 3, buffer: { type: 'uniform' } },
        { binding: 1, visibility: 2, sampler: { type: 'filtering' } },
      ],
    })
    expect(bgl1).toBe(bgl2)
    expect(origBgl).toHaveBeenCalledTimes(1)

    const pl1 = device.createPipelineLayout({ label: 'pl1', bindGroupLayouts: [bgl1] })
    const pl2 = device.createPipelineLayout({ label: 'pl2', bindGroupLayouts: [bgl2] })
    expect(pl1).toBe(pl2)
    expect(origPl).toHaveBeenCalledTimes(1)

    const vm = { kind: 'vmod' }
    const fm = { kind: 'fmod' }
    const desc1 = {
      label: 'renderPipeline_RTT_250',
      layout: pl1,
      vertex: { module: vm, entryPoint: 'main', buffers: [] },
      fragment: { module: fm, entryPoint: 'main', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
    }
    const desc2 = { ...desc1, label: 'renderPipeline_RTT_568', layout: pl2 }

    const [p1, p2] = await Promise.all([
      device.createRenderPipelineAsync(desc1),
      device.createRenderPipelineAsync(desc2),
    ])
    expect(p1).toBe(p2)
    expect(origAsync).toHaveBeenCalledTimes(1)

    // Changing depthStencil must compile a distinct pipeline.
    const p3 = await device.createRenderPipelineAsync({
      ...desc1,
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less-equal' },
    })
    expect(p3).not.toBe(p1)
    expect(origAsync).toHaveBeenCalledTimes(2)
  })

  it('shares cache between sync and async pipeline creation and evicts failed async promises', async () => {
    const { device, renderer } = makeFakeDevice()
    const origSync = device.createRenderPipeline
    const origAsync = device.createRenderPipelineAsync
    let shouldFail = true
    origAsync.mockImplementation(async (desc: unknown) => {
      if (shouldFail) {
        shouldFail = false
        throw new Error('transient compile failure')
      }
      return { kind: 'pipe-async', id: 99, desc }
    })
    installRenderPipelineCache(renderer)

    const vm = { kind: 'vm' }, fm = { kind: 'fm' }
    const syncDesc = {
      layout: 'auto',
      vertex: { module: vm, entryPoint: 'main' },
      fragment: { module: fm, entryPoint: 'main', targets: [{ format: 'rgba16float' }] },
    }
    const s1 = device.createRenderPipeline(syncDesc)
    const a1 = await device.createRenderPipelineAsync(syncDesc)
    expect(a1).toBe(s1)
    expect(origSync).toHaveBeenCalledTimes(1)
    expect(origAsync).toHaveBeenCalledTimes(0)

    const failDesc = { ...syncDesc, primitive: { cullMode: 'none' } }
    await expect(device.createRenderPipelineAsync(failDesc)).rejects.toThrow('transient compile failure')
    const recovered = await device.createRenderPipelineAsync(failDesc)
    expect(recovered).toBeDefined()
    expect(origAsync).toHaveBeenCalledTimes(2)
  })

  it('clears caches and bypasses reuse after device.lost resolves, including late async completions', async () => {
    let resolveLost!: (info: { reason: string }) => void
    const lost = new Promise<{ reason: string }>(resolve => { resolveLost = resolve })
    let resolveInFlight!: (pipe: object) => void
    let bglN = 0, plN = 0, syncN = 0, asyncN = 0
    const origBgl = vi.fn((desc: unknown) => ({ kind: 'bgl', id: ++bglN, desc }))
    const origPl = vi.fn((desc: unknown) => ({ kind: 'pl', id: ++plN, desc }))
    const origSync = vi.fn((desc: unknown) => ({ kind: 'pipe-sync', id: ++syncN, desc }))
    const origAsync = vi.fn((desc: unknown) => {
      const id = ++asyncN
      if (id === 1) return new Promise<object>(resolve => { resolveInFlight = resolve })
      return Promise.resolve({ kind: 'pipe-async', id, desc })
    })
    const device = { lost, createBindGroupLayout: origBgl, createPipelineLayout: origPl, createRenderPipeline: origSync, createRenderPipelineAsync: origAsync }
    installRenderPipelineCache({ backend: { isWebGPUBackend: true, device } } as never)

    const bglDesc = { entries: [{ binding: 0, visibility: 2, buffer: { type: 'uniform' } }] }
    const bgl1 = device.createBindGroupLayout(bglDesc)
    const plDesc = { bindGroupLayouts: [bgl1] }
    const pl1 = device.createPipelineLayout(plDesc)
    const vm = { kind: 'vm' }, fm = { kind: 'fm' }
    const pipeDesc = { layout: pl1, vertex: { module: vm, entryPoint: 'main' }, fragment: { module: fm, entryPoint: 'main', targets: [{ format: 'rgba16float' }] } }
    const sync1 = device.createRenderPipeline(pipeDesc)
    const asyncDesc = { ...pipeDesc, primitive: { cullMode: 'front' } }
    const inFlight = device.createRenderPipelineAsync(asyncDesc)

    resolveLost({ reason: 'unknown' })
    await Promise.resolve()
    await Promise.resolve()

    // Late resolution from before loss must not re-populate the cache on a dead device.
    resolveInFlight({ kind: 'stale-pipe' })
    await inFlight

    expect(device.createBindGroupLayout(bglDesc)).not.toBe(bgl1)
    expect(device.createPipelineLayout(plDesc)).not.toBe(pl1)
    expect(device.createRenderPipeline(pipeDesc)).not.toBe(sync1)
    await device.createRenderPipelineAsync(asyncDesc)
    expect(origBgl).toHaveBeenCalledTimes(2)
    expect(origPl).toHaveBeenCalledTimes(2)
    expect(origSync).toHaveBeenCalledTimes(2)
    expect(origAsync).toHaveBeenCalledTimes(2)
  })
})
