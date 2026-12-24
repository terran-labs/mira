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

    // Scan bounds once: delegate sentinel/invalid ranges, and handle unsorted or overlapping ranges safely.
    let minStart = Infinity
    let maxEnd = -Infinity
    let sorted = true
    let prevStart = -Infinity
    for (let i = 0, l = ranges.length; i < l; i++) {
      const r = ranges[i]
      if (!Number.isFinite(r.start) || !Number.isFinite(r.count) || r.start < 0 || r.count < 0) {
        origUpdate.call(this, binding)
        return
      }
      if (r.count === 0) continue
      if (r.start < prevStart) sorted = false
      prevStart = r.start
      if (r.start < minStart) minStart = r.start
      const end = r.start + r.count
      if (end > maxEnd) maxEnd = end
    }
    if (maxEnd <= minStart) return

    const totalSpanBytes = (maxEnd - minStart) * elemBytes
    if (totalSpanBytes <= FULL_COALESCE_MAX_BYTES) {
      const dataOffset = minStart * factor
      const size = (maxEnd - minStart) * factor
      const bufferOffset = dataOffset * (isTyped ? elemBytes : 1)
      device.queue.writeBuffer(gpuBuffer, bufferOffset, array, dataOffset, size)
      return
    }

    // Large buffer (> 8 KB): merge nearby or overlapping ranges separated by <= 1 KB to avoid huge empty uploads.
    const ordered = sorted ? ranges : ranges.slice().sort((a, b) => a.start - b.start)
    let start = -1
    let end = -1
    for (let i = 0, l = ordered.length; i < l; i++) {
      const range = ordered[i]
      if (range.count === 0) continue
      const rEnd = range.start + range.count
      if (start < 0) {
        start = range.start
        end = rEnd
        continue
      }
      if ((range.start - end) * elemBytes <= GAP_COALESCE_MAX_BYTES) {
        if (rEnd > end) end = rEnd
        continue
      }
      const dataOffset = start * factor
      const size = (end - start) * factor
      const bufferOffset = dataOffset * (isTyped ? elemBytes : 1)
      device.queue.writeBuffer(gpuBuffer, bufferOffset, array, dataOffset, size)
      start = range.start
      end = rEnd
    }
    if (start >= 0 && end > start) {
      const dataOffset = start * factor
      const size = (end - start) * factor
      const bufferOffset = dataOffset * (isTyped ? elemBytes : 1)
      device.queue.writeBuffer(gpuBuffer, bufferOffset, array, dataOffset, size)
    }
  }
}
