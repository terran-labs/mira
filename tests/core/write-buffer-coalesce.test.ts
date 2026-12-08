import { describe, expect, it, vi } from 'vitest'
import { installWebGPUWriteCoalescer } from '../../src/core/writeBufferCoalesce'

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

describe('installWebGPUWriteCoalescer', () => {
  it('coalesces scattered ranges in a <= 8 KB uniform buffer into one writeBuffer call', () => {
    const { renderer, backend, writes, origUpdate } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(512) // 2048 bytes
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 4, count: 4 },
        { start: 20, count: 4 },
        { start: 100, count: 16 },
        { start: 400, count: 4 },
      ],
    })

    expect(origUpdate).not.toHaveBeenCalled()
    expect(writes).toEqual([{ bufferOffset: 16, dataOffset: 4, size: 400 }])
  })

  it('merges nearby ranges in large buffers while skipping gaps over 1 KB', () => {
    const { renderer, backend, writes } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(16384) // 64 KB
    backend.bindingUtils.updateBinding({
      buffer: buf,
      updateRanges: [
        { start: 0, count: 4 },
        { start: 64, count: 4 },     // 240 B gap -> merged with first
        { start: 8000, count: 16 },  // > 1 KB gap -> separate write
        { start: 8080, count: 4 },   // 256 B gap -> merged with third
      ],
    })

    expect(writes).toEqual([
      { bufferOffset: 0, dataOffset: 0, size: 68 },
      { bufferOffset: 32000, dataOffset: 8000, size: 84 },
    ])
  })

  it('delegates empty or single-range updates to Three.js unchanged', () => {
    const { renderer, backend, writes, origUpdate } = makeFakeRenderer()
    installWebGPUWriteCoalescer(renderer)

    const buf = new Float32Array(64)
    backend.bindingUtils.updateBinding({ buffer: buf, updateRanges: [] })
    backend.bindingUtils.updateBinding({ buffer: buf, updateRanges: [{ start: 4, count: 4 }] })

    expect(writes).toHaveLength(0)
    expect(origUpdate).toHaveBeenCalledTimes(2)
  })
})
