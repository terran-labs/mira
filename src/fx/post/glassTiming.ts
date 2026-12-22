import { frameTimestampOwners } from '../../core/frameProfiler'
import type { Object3D, WebGPURenderer } from 'three/webgpu'

// Three's timestamp API reports a query for each render context. Adjacent
// passes share a context, so capture each query ID while that quad is drawn.
interface TimestampBackend {
  trackTimestamp: boolean
  device?: { features: { has(feature: string): boolean } }
  disjoint?: unknown
  getTimestampUID(context: unknown): string
  hasTimestampQuery(id: string): boolean
  getTimestamp(id: string): number
  resolveTimestampsAsync(type: 'render'): Promise<unknown>
}
interface TimedQuad { _quadMesh?: Object3D }

export class GlassTiming {
  visible = false
  monitoring = false
  sampledAt = -Infinity
  ms: number | null = null
  private next = 0
  private pending = false
  private generation = 0
  private readonly ids = new Set<string>()
  private readonly quads: Object3D[] = []
  private readonly prevHandlers: Object3D['onAfterRender'][] = []

  reset(): void {
    this.generation++
    this.monitoring = false
    this.pending = false
    this.ms = null
    this.sampledAt = -Infinity
    this.next = 0
    this.ids.clear()
  }

  draw(renderer: WebGPURenderer, pipeline: { render(): void }, blurPasses: readonly object[]) {
    const count = blurPasses.length
    if (count === 0 || (!this.visible && !this.monitoring) || this.pending || frameTimestampOwners.has(renderer)) {
      pipeline.render()
      return
    }
    const started = performance.now()
    if (started < this.next) {
      pipeline.render()
      return
    }
    this.next = started + 600
    const backend = renderer.backend as unknown as TimestampBackend
    if (!backend.trackTimestamp && !backend.device?.features.has('timestamp-query') && !backend.disjoint) {
      pipeline.render()
      return
    }
    // Only these draws disappear with glass. The game renders its final composite either way.
    const quads = this.quads, prevHandlers = this.prevHandlers
    quads.length = 0; prevHandlers.length = 0
    for (let i = 0; i < count; i++) {
      const quad = (blurPasses[i] as TimedQuad)._quadMesh
      if (!quad) { quads.length = 0; pipeline.render(); return }
      quads.push(quad)
    }
    const ids = this.ids
    ids.clear()
    const tracking = backend.trackTimestamp
    try {
      backend.trackTimestamp = true
      for (let i = 0; i < count; i++) {
        const quad = quads[i]
        const previous = quad.onAfterRender
        prevHandlers.push(previous)
        quad.onAfterRender = function (...args) {
          previous.apply(this, args)
          const context = (renderer as unknown as { _currentRenderContext: unknown })._currentRenderContext
          const uid = backend.getTimestampUID(context)
          if (uid) ids.add(uid)
        }
      }
      pipeline.render()
      this.pending = true
      this.ms = null
      const gen = this.generation
      void backend.resolveTimestampsAsync('render').then(() => {
        if (gen !== this.generation || ids.size !== count) return
        let sum = 0
        for (const id of ids) {
          if (!backend.hasTimestampQuery(id)) return
          const value = backend.getTimestamp(id)
          if (!(value > 0) || !Number.isFinite(value)) return
          sum += value
        }
        this.ms = sum
        this.sampledAt = started
      }).catch(() => {}).finally(() => { if (gen === this.generation) this.pending = false })
    } finally {
      for (let i = 0; i < prevHandlers.length; i++) quads[i].onAfterRender = prevHandlers[i]
      quads.length = 0; prevHandlers.length = 0
      backend.trackTimestamp = tracking
    }
  }
}
