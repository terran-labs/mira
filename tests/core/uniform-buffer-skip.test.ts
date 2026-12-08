// Skipping a standalone uniform buffer's upload when it would send what it last sent
// (src/core/uniformBufferSkip.ts). Bugs it catches: a changed value not reaching the GPU, a
// recreated GPU buffer left empty, a partial upload taken for a whole one, or a uniform group
// (which three already change-tests) being touched.
import { describe, expect, it } from 'vitest'
import type { WebGPURenderer } from 'three/webgpu'
import { installUniformBufferSkip } from '../../src/core/uniformBufferSkip'

function setup() {
  const writes: { gpu: object; data: number[] }[] = []
  const gpuOf = new Map<object, object>()
  const backend = {
    isWebGPUBackend: true,
    get: (b: object) => ({ buffer: gpuOf.get(b) }),
    updateBinding(b: { buffer: Float32Array }) { writes.push({ gpu: gpuOf.get(b)!, data: Array.from(b.buffer) }) },
  }
  installUniformBufferSkip({ backend } as unknown as WebGPURenderer)
  const binding = (values: number[], group = false) => {
    const b = { isNodeUniformBuffer: !group, isNodeUniformsGroup: group, buffer: new Float32Array(values), updateRanges: [] as unknown[] }
    gpuOf.set(b, {})
    return b
  }
  return { backend, writes, gpuOf, binding }
}

describe('uniform buffer upload skip', () => {
  it('sends the first upload and every change, and skips a repeat of the last one', () => {
    const { backend, writes, binding } = setup()
    const b = binding([1, 2, 3, 4])
    backend.updateBinding(b); backend.updateBinding(b)
    expect(writes.length).toBe(1)
    b.buffer[2] = 3.5
    backend.updateBinding(b)
    expect(writes.length).toBe(2)
    expect(writes[1].data).toEqual([1, 2, 3.5, 4])
    // Back to an earlier value is a change from the last upload.
    b.buffer[2] = 3
    backend.updateBinding(b); backend.updateBinding(b)
    expect(writes.length).toBe(3)
    // Negative zero is a different word from zero: sent.
    b.buffer[0] = 0; backend.updateBinding(b); b.buffer[0] = -0; backend.updateBinding(b)
    expect(writes.length).toBe(5)
  })

  it('uploads again to a recreated GPU buffer, and keeps bindings apart', () => {
    const { backend, writes, gpuOf, binding } = setup()
    const a = binding([1, 2]), c = binding([1, 2])
    backend.updateBinding(a); backend.updateBinding(c)
    expect(writes.length).toBe(2)
    gpuOf.set(a, {})
    backend.updateBinding(a); backend.updateBinding(c)
    expect(writes.length).toBe(3)
  })

  it('never skips or records a partial upload, and leaves uniform groups alone', () => {
    const { backend, writes, binding } = setup()
    const b = binding([1, 2, 3, 4])
    b.updateRanges.push({ start: 0, count: 1 })
    backend.updateBinding(b); backend.updateBinding(b)
    expect(writes.length).toBe(2)
    b.updateRanges.length = 0
    backend.updateBinding(b)
    expect(writes.length).toBe(3)
    const g = binding([5, 6], true)
    backend.updateBinding(g); backend.updateBinding(g)
    expect(writes.length).toBe(5)
  })
})
