import { GPUTimer, type WebGPURenderer } from 'three/webgpu'

interface PassBackend {
  hasTimestamp: boolean
  isWebGPUBackend?: boolean
  beginRender(context: { renderTarget: object | null }): void
  finishRender(context: { renderTarget: object | null }): void
}

export function gpuTimer(renderer: WebGPURenderer): GPUTimer | null {
  return (renderer.backend as unknown as PassBackend).hasTimestamp ? new GPUTimer(renderer) : null
}

// GPUTimer on a whole frame spans the gaps between passes. For the pass graph
// and glass, time each actual render pass separately, including nested RTTs.
export function timeRenderPasses(renderer: WebGPURenderer, targets?: Set<object>) {
  const backend = renderer.backend as unknown as PassBackend
  if (!backend.hasTimestamp) return null
  const { beginRender, finishRender } = backend
  const pending: ReturnType<GPUTimer['end']>[] = []
  const timer = new GPUTimer(renderer)
  const stack: (GPUTimer | null)[] = []
  const selected = (target: object | null) => !targets || (target && targets.delete(target))
  if (backend.isWebGPUBackend) {
    // WebGPU binds both timestamps when it creates the pass descriptor. End the
    // scope immediately so a nested pass never belongs to its parent as well.
    backend.beginRender = function (context) {
      if (!selected(context.renderTarget)) return beginRender.call(this, context)
      timer.begin()
      try { beginRender.call(this, context) } finally { pending.push(timer.end()) }
    }
  } else {
    // WebGL elapsed queries stay open until the corresponding draw finishes.
    backend.beginRender = function (context) {
      const current = selected(context.renderTarget) ? (stack.length ? new GPUTimer(renderer) : timer) : null
      current?.begin()
      stack.push(current)
      beginRender.call(this, context)
    }
    backend.finishRender = function (context) {
      try { finishRender.call(this, context) } finally { endPass() }
    }
  }
  function endPass() {
    const current = stack.pop()
    if (current) pending.push(current.end())
  }
  return () => {
    backend.beginRender = beginRender
    backend.finishRender = finishRender
    while (stack.length) endPass()
    return Promise.all(pending)
  }
}
