import type { WebGPURenderer } from 'three/webgpu'

/**
 * Skip re-uploading a standalone uniform buffer whose bytes are those it last uploaded.
 *
 * A `uniformArray` (or any buffer node) is its own uniform buffer, outside the uniform groups,
 * and three r187 has no change test for it: NodeUniformBuffer.update always reports a change. In
 * the shared render group it is therefore written once for every render call of every material
 * that reads it, values changed or not, since each material compiles its own copy. Measured on
 * Alpine at Mobile High with 9 bots: the water grid (water/drawnSurface.ts gridPacked) 32.8
 * writes a frame, the sun keys (sky/terminatorNodes.ts) 28.8 and the shadow cascades' splits
 * (CSMShadowNode `cascades`) 13.3, with the same bytes as that buffer's last upload in all but
 * about 0.2 of each. Each write costs about 0.04 ms of queue work on a phone GPU
 * (writeBufferCoalesce.ts).
 *
 * Each such binding keeps a copy of what it last sent and to which GPU buffer: a write is made
 * whenever the bytes differ or the GPU buffer is a new one, so the GPU always holds exactly what
 * three would have uploaded. Uniform groups are left to three's own per-uniform change test.
 */

interface BufferBindingLike {
  isNodeUniformBuffer?: boolean
  buffer: ArrayBufferView
  updateRanges?: readonly unknown[]
}
interface BackendLike {
  isWebGPUBackend?: boolean
  get?(binding: object): { buffer?: object } | undefined
  updateBinding?(binding: BufferBindingLike): void
}

/** What a binding last uploaded: to which GPU buffer, from which array, and a copy of its words. */
export interface Sent { gpu: object; source: ArrayBufferView; words: Uint32Array; copy: Uint32Array }

const installed = new WeakSet<object>()

/** A record for `source`, or null when its bytes cannot be read as whole words (never skipped). */
export function record(gpu: object, source: ArrayBufferView, reuse?: Sent): Sent | null {
  if ((source.byteOffset & 3) !== 0 || (source.byteLength & 3) !== 0) return null
  const words = reuse && reuse.source === source ? reuse.words : new Uint32Array(source.buffer, source.byteOffset, source.byteLength >> 2)
  const copy = reuse && reuse.copy.length === words.length ? reuse.copy : new Uint32Array(words.length)
  copy.set(words)
  if (reuse) { reuse.gpu = gpu; reuse.source = source; reuse.words = words; reuse.copy = copy; return reuse }
  return { gpu, source, words, copy }
}

/** Whether uploading `source` to `gpu` now would send exactly what `sent` recorded. */
export function unchangedSince(sent: Sent | undefined, gpu: object, source: ArrayBufferView): boolean {
  if (sent === undefined || sent.gpu !== gpu || sent.source !== source) return false
  const a = sent.words, b = sent.copy
  if (a.length !== b.length || a.byteLength !== source.byteLength) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

export function installUniformBufferSkip(renderer: WebGPURenderer): void {
  const backend = (renderer as unknown as { backend?: BackendLike }).backend
  if (!backend || !backend.isWebGPUBackend || installed.has(backend)) return
  const update = backend.updateBinding
  if (typeof update !== 'function') return
  installed.add(backend)
  const sentBy = new WeakMap<object, Sent>()
  backend.updateBinding = function skippingUpdateBinding(this: BackendLike, binding: BufferBindingLike): void {
    if (binding.isNodeUniformBuffer !== true) return update.call(this, binding)
    const gpu = backend.get?.(binding)?.buffer
    const source = binding.buffer
    // A partial upload leaves the rest of the GPU buffer as it was: never skipped, never recorded.
    if (!gpu || !source || !ArrayBuffer.isView(source) || (binding.updateRanges?.length ?? 0) > 0) {
      sentBy.delete(binding)
      return update.call(this, binding)
    }
    const sent = sentBy.get(binding)
    if (unchangedSince(sent, gpu, source)) return
    update.call(this, binding)
    const next = record(gpu, source, sent)
    if (next) { if (next !== sent) sentBy.set(binding, next) } else sentBy.delete(binding)
  }
}
