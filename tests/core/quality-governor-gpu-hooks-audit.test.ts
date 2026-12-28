import { afterEach, describe, expect, it, vi } from 'vitest'
import { installPresentLate } from '../../src/core/presentLate'
import { startRenderer } from '../../src/core/renderOptions'
import { QualityController, QualityGovernor } from '../../src/core/quality'
import { resetThermalHeadroomCache, thermalHeadroom } from '../../src/core/thermal'
import { installWebGPUWriteCoalescer } from '../../src/core/writeBufferCoalesce'

describe('presentLate zero-dimension and unconfigure resilience', () => {
  it('skips offscreen texture allocation on 0x0 canvas collapse and destroys own texture on unconfigure', () => {
    const created: Array<{ size: [number, number]; destroyed: boolean }> = []
    const device = {
      createTexture: vi.fn((desc: { size: [number, number] }) => {
        const entry = { size: desc.size, destroyed: false }
        created.push(entry)
        return {
          width: desc.size[0],
          height: desc.size[1],
          destroy() { entry.destroyed = true },
        }
      }),
      createCommandEncoder: vi.fn(() => ({
        copyTextureToTexture: vi.fn(),
        finish: vi.fn(() => ({})),
      })),
      queue: { submit: vi.fn() },
    }
    const fallbackTex = { width: 0, height: 0, kind: 'canvas' }
    const origUnconfigure = vi.fn()
    const ctx = {
      configure: vi.fn(),
      unconfigure: origUnconfigure,
      getCurrentTexture: vi.fn(() => fallbackTex),
    }
    const canvas = {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === 'webgpu' ? ctx : null),
    } as unknown as HTMLCanvasElement

    expect(installPresentLate(canvas)).toBe(true)
    ctx.configure({ device, format: 'bgra8unorm' } as never)

    // 0x0 collapsed canvas must never call device.createTexture (WebGPU validation error).
    expect(ctx.getCurrentTexture()).toBe(fallbackTex)
    expect(device.createTexture).not.toHaveBeenCalled()

    // Non-zero canvas creates offscreen texture; unconfigure destroys it and resets device.
    canvas.width = 640
    canvas.height = 360
    const offscreen = ctx.getCurrentTexture()
    expect(device.createTexture).toHaveBeenCalledTimes(1)
    expect(offscreen).not.toBe(fallbackTex)

    ctx.unconfigure()
    expect(origUnconfigure).toHaveBeenCalledTimes(1)
    expect(created[0].destroyed).toBe(true)
    expect(ctx.getCurrentTexture()).toBe(fallbackTex)
  })
})

describe('startRenderer timeout cleanup', () => {
  it('chains disposal on the original in-flight init promise instead of invoking first.init() twice', async () => {
    let resolveFirst!: () => void
    const firstInit = vi.fn(() => new Promise<void>(resolve => { resolveFirst = resolve }))
    const firstDispose = vi.fn()
    const secondInit = vi.fn(async () => {})
    const first = { init: firstInit, dispose: firstDispose, backend: { isWebGPUBackend: true } }
    const second = { init: secondInit, dispose: vi.fn(), backend: { isWebGPUBackend: false } }

    const started = await startRenderer(
      (forceWebGL) => (forceWebGL ? second : first),
      { forceWebGL: false, deadlineMs: 10 },
    )
    expect(started.renderer).toBe(second)
    expect(firstInit).toHaveBeenCalledTimes(1)
    expect(firstDispose).not.toHaveBeenCalled()

    resolveFirst()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(firstInit).toHaveBeenCalledTimes(1)
    expect(firstDispose).toHaveBeenCalledTimes(1)
  })
})

describe('QualityGovernor and QualityController non-finite guards', () => {
  it('ignores NaN/Infinity thermal status, frameCap, maxRatio, and devicePixelRatio', () => {
    const gov = new QualityGovernor({ level: 3, devicePixelRatio: 2, maxRatio: 2, auto: true })
    expect(gov.noteThermal(2)).toBeNull()
    expect(gov.thermal).toBe(2)

    expect(gov.noteThermal(Number.NaN)).toBeNull()
    expect(gov.thermal).toBe(2)
    expect(gov.prepareEntryThermal(Number.NaN)).toBeNull()
    expect(gov.thermal).toBe(2)

    expect(gov.setFrameCap(Number.POSITIVE_INFINITY)).toBeNull()
    expect(gov.frameCap).toBe(0)
    expect(gov.setMaxRatio(Number.POSITIVE_INFINITY)).toBeNull()
    expect(gov.maxRatio).toBe(2)
    expect(gov.setDevicePixelRatio(Number.POSITIVE_INFINITY)).toBeNull()
    expect(gov.devicePixelRatio).toBe(2)
  })

  it('keeps postBudget finite when QualityController.frame receives a non-finite frameMs', () => {
    const prevDocument = globalThis.document
    const prevWindow = globalThis.window
    ;(globalThis as unknown as { document: { hidden: boolean; removeEventListener(): void } }).document = {
      hidden: false,
      removeEventListener() {},
    }
    const q = new QualityController()
    ;(globalThis as unknown as { window: { devicePixelRatio: number; addEventListener(): void; removeEventListener(): void; dispatchEvent(): boolean } }).window = {
      devicePixelRatio: 1,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true },
    }
    try {
      q.frame({ fps: 60, frameMs: Number.NaN, physicsMs: 1, drawCalls: 10, triangles: 100, firstFrameMs: 16 })
      expect(Number.isFinite(q.postBudget)).toBe(true)
      expect(q.postBudget).toBeGreaterThanOrEqual(0)
      expect(q.postBudget).toBeLessThanOrEqual(1)
    } finally {
      q.dispose()
      if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document
      else globalThis.document = prevDocument
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
      else globalThis.window = prevWindow
    }
  })
})

describe('thermalHeadroom backward clock jump and invalid horizon', () => {
  const prevWindow = globalThis.window
  afterEach(() => {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
    else globalThis.window = prevWindow
    resetThermalHeadroomCache()
  })

  it('invalidates cached headroom if wall clock moves backward and normalizes non-finite forecastSeconds', () => {
    const calls: number[] = []
    let value = 0.42
    ;(globalThis as unknown as { window: { MiraNative: { thermalHeadroom(secs: number): number } } }).window = {
      MiraNative: {
        thermalHeadroom(secs: number) {
          calls.push(secs)
          return value
        },
      },
    }
    resetThermalHeadroomCache()

    expect(thermalHeadroom(10, 50_000)).toBe(0.42)
    value = 0.88
    // Within 11 s forward window: served from cache.
    expect(thermalHeadroom(10, 55_000)).toBe(0.42)
    // Wall clock jumped backward before cached.at: must re-query native host.
    expect(thermalHeadroom(10, 40_000)).toBe(0.88)
    // Non-finite horizon normalizes to 10 s instead of forwarding NaN to native host.
    expect(thermalHeadroom(Number.NaN, 40_500)).toBe(0.88)
    expect(calls).toEqual([10, 10])
  })
})

describe('writeBufferCoalesce unsorted, overlapping, and sentinel ranges', () => {
  function makeFakeRenderer() {
    const writes: Array<{ bufferOffset: number; dataOffset?: number; size?: number }> = []
    const origUpdate = vi.fn()
    const gpuBuffer = { label: 'test-ubo' }
    const backend = {
      isWebGPUBackend: true,
      device: {
        queue: {
          writeBuffer: vi.fn((_buf, bufferOffset, _data, dataOffset, size) => {
            writes.push({ bufferOffset, dataOffset, size })
          }),
        },
      },
      get: () => ({ buffer: gpuBuffer }),
      bindingUtils: { updateBinding: origUpdate },
    }
    const renderer = { backend } as unknown as Parameters<typeof installWebGPUWriteCoalescer>[0]
    return { renderer, backend, writes, origUpdate }
  }

  it('computes full enclosing span for overlapping or unsorted ranges in <= 8 KB buffers', () => {
    const { renderer, backend, writes, origUpdate } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(512)
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 20, count: 8 },
        { start: 4, count: 4 },
      ],
    })
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 0, count: 40 },
        { start: 8, count: 4 },
      ],
    })

    expect(origUpdate).not.toHaveBeenCalled()
    expect(writes).toEqual([
      { bufferOffset: 16, dataOffset: 4, size: 24 },
      { bufferOffset: 0, dataOffset: 0, size: 40 },
    ])
  })

  it('merges unsorted and overlapping ranges in large (> 8 KB) buffers without truncating', () => {
    const { renderer, backend, writes } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(16384)
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 8000, count: 40 },
        { start: 8010, count: 4 },
        { start: 0, count: 32 },
        { start: 4, count: 4 },
      ],
    })

    expect(writes).toEqual([
      { bufferOffset: 0, dataOffset: 0, size: 32 },
      { bufferOffset: 32000, dataOffset: 8000, size: 40 },
    ])
  })

  it('delegates negative-count sentinel ranges to Three.js unchanged', () => {
    const { renderer, backend, writes, origUpdate } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(64)
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 0, count: 4 },
        { start: 8, count: -1 },
      ],
    })

    expect(writes).toHaveLength(0)
    expect(origUpdate).toHaveBeenCalledTimes(1)
  })
})
