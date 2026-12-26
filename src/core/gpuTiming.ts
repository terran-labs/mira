import { GPUTimer, type WebGPURenderer } from 'three/webgpu'

interface PassBackend {
  hasTimestamp: boolean
  beginRender(context: { renderTarget: object | null }): void
  finishRender(context: { renderTarget: object | null }): void
}

export function gpuTimer(renderer: WebGPURenderer): GPUTimer | null {
  return (renderer.backend as unknown as PassBackend).hasTimestamp ? new GPUTimer(renderer) : null
}

// GPUTimer on a whole frame spans the gaps between passes. For the pass graph
// and glass, time each actual backend draw separately. Renderer.render() can
// nest (shadows, RTT inputs), but its backend passes are sequential.
export function timeRenderPasses(renderer: WebGPURenderer, targets?: Set<object>) {
  const backend = renderer.backend as unknown as PassBackend
  const timer = gpuTimer(renderer)
  if (!timer) return null
  const { beginRender, finishRender } = backend
  const pending: ReturnType<GPUTimer['end']>[] = []
  let active = false
  function endPass() {
    if (!active) return
    active = false
    pending.push(timer!.end())
  }
  backend.beginRender = function (context) {
    if (!targets || (context.renderTarget && targets.delete(context.renderTarget))) {
      timer.begin()
      active = true
    }
    beginRender.call(this, context)
  }
  backend.finishRender = function (context) {
    try { finishRender.call(this, context) } finally { endPass() }
  }
  return () => {
    backend.beginRender = beginRender
    backend.finishRender = finishRender
    endPass()
    return Promise.all(pending)
  }
}
