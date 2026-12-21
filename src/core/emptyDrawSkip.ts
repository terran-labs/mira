import type { WebGPURenderer } from 'three/webgpu'

/**
 * Skip WebGPU draw calls whose resolved vertex or index count is 0 (#408).
 *
 * Three.js r187's `RenderObject.getDrawParameters()` returns `null` for `instanceCount === 0`
 * and `count < 0`, but passes `count === 0` through to `GPURenderPassEncoder.draw(0, ...)`
 * and `drawIndexed(0, ...)`. Dawn logs a console warning for every empty draw (for instance
 * when `groundcover-merged` lays out zero visible sectors inside `onBeforeRender`, or an
 * indexed ribbon batch is still visible before its first `settle()`).
 *
 * Skipping inside `backend.draw` runs strictly after `createNodeBuilder`, geometry and
 * binding updates, and `createRenderPipeline`, so shader and pipeline warming remain intact.
 */

interface DrawParamsLike {
  vertexCount: number
  instanceCount: number
}

interface RenderObjectLike {
  object?: { isBatchedMesh?: boolean }
  getIndirect?(): unknown
  getDrawParameters?(): DrawParamsLike | null
}

interface BackendLike {
  isWebGPUBackend?: boolean
  draw?(renderObject: RenderObjectLike, info: unknown): void
}

const installed = new WeakSet<object>()

export function shouldSkipEmptyDraw(renderObject: RenderObjectLike): boolean {
  if (renderObject.object?.isBatchedMesh === true) return false
  if (renderObject.getIndirect?.() != null) return false
  const params = renderObject.getDrawParameters?.()
  if (params === null || params === undefined) return false
  return params.vertexCount === 0 || params.instanceCount === 0
}

export function installEmptyDrawSkip(renderer: WebGPURenderer): void {
  const backend = (renderer as unknown as { backend?: BackendLike }).backend
  if (!backend || !backend.isWebGPUBackend || installed.has(backend)) return
  const draw = backend.draw
  if (typeof draw !== 'function') return
  installed.add(backend)
  backend.draw = function skippingEmptyDraw(this: BackendLike, renderObject: RenderObjectLike, info: unknown): void {
    if (shouldSkipEmptyDraw(renderObject)) return
    return draw.call(this, renderObject, info)
  }
}
