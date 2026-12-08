import type { WebGPURenderer } from 'three/webgpu'

/**
 * Coalesce fragmented uniform-buffer `updateRanges` into a single `GPUQueue.writeBuffer` call
 * per buffer.
 *
 * Three.js r187's `WebGPUBindingUtils.updateBinding` emits one `device.queue.writeBuffer` per
 * non-contiguous dirty range. On Mira's shared `render` uniform buffers (1.6 to 2.7 KB), scattered
 * per-frame uniforms caused 35 to 60 tiny `writeBuffer` calls per buffer (~1,400 to 1,800 calls
 * per frame for only ~32 KB total). On Android WebGPU (measured on Pixel 11 Pro PowerVR, Chrome
 * 158), each `writeBuffer` call carries ~0.04 ms of queue overhead, turning a 16.9 ms frame into
 * a 35 to 83 ms stall. Coalescing uniform buffers <= 8 KB into one span cuts `writeBuffer` calls
 * by >80% with zero visual or behavioural change.
 */

interface UpdateRange { start: number; count: number }
interface BindingLike {
  buffer: ArrayBufferView & { BYTES_PER_ELEMENT?: number }
  updateRanges?: UpdateRange[]
}
interface BackendLike {
  isWebGPUBackend?: boolean
  device?: {
    queue?: {
      writeBuffer(buffer: unknown, bufferOffset: number, data: ArrayBufferView, dataOffset?: number, size?: number): void
    }
  }
  get?(binding: object): { buffer?: unknown } | undefined
  bindingUtils?: {
    updateBinding?(binding: BindingLike): void
  }
}

const FULL_COALESCE_MAX_BYTES = 8192
const GAP_COALESCE_MAX_BYTES = 1024

const installed = new WeakSet<object>()

export function installWebGPUWriteCoalescer(renderer: WebGPURenderer): void {
  const backend = (renderer as unknown as { backend?: BackendLike }).backend
  if (!backend || !backend.isWebGPUBackend || installed.has(backend)) return
  const bindingUtils = backend.bindingUtils
  const origUpdate = bindingUtils?.updateBinding
  if (!bindingUtils || typeof origUpdate !== 'function') return
  installed.add(backend)

  bindingUtils.updateBinding = function coalescedUpdateBinding(binding: BindingLike): void {
    const ranges = binding.updateRanges
    if (!ranges || ranges.length <= 1) {
      origUpdate.call(this, binding)
      return
    }
    const device = backend.device
    const gpuBuffer = backend.get?.(binding)?.buffer
    const array = binding.buffer
    if (!device?.queue || !gpuBuffer || !array) {
      origUpdate.call(this, binding)
      return
    }
    const isTyped = ArrayBuffer.isView(array)
    const elemBytes = (array as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1
    const factor = isTyped ? 1 : elemBytes
    const firstStart = ranges[0].start
    const lastRange = ranges[ranges.length - 1]
    const lastEnd = lastRange.start + lastRange.count
    const totalSpanBytes = (lastEnd - firstStart) * elemBytes

    if (totalSpanBytes <= FULL_COALESCE_MAX_BYTES) {
      const dataOffset = firstStart * factor
      const size = (lastEnd - firstStart) * factor
      const bufferOffset = dataOffset * (isTyped ? elemBytes : 1)
      device.queue.writeBuffer(gpuBuffer, bufferOffset, array, dataOffset, size)
      return
    }

    // Large buffer (> 8 KB): merge nearby ranges separated by <= 1 KB to avoid huge empty uploads.
    let start = firstStart
    for (let i = 0, l = ranges.length; i < l; i++) {
      const range = ranges[i]
      const next = ranges[i + 1]
      const end = range.start + range.count
      if (next !== undefined && (next.start - end) * elemBytes <= GAP_COALESCE_MAX_BYTES) continue
      const dataOffset = start * factor
      const size = (end - start) * factor
      const bufferOffset = dataOffset * (isTyped ? elemBytes : 1)
      device.queue.writeBuffer(gpuBuffer, bufferOffset, array, dataOffset, size)
      if (next !== undefined) start = next.start
    }
  }
}
