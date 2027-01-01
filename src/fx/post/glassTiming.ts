import { frameTimestampOwners } from '../../core/frameProfiler'
import { timeRenderPasses } from '../../core/gpuTiming'
import type { WebGPURenderer } from 'three/webgpu'

export class GlassTiming {
  visible = false
  monitoring = false
  sampledAt = -Infinity
  ms: number | null = null
  private next = 0
  private pending = false
  private generation = 0

  reset(): void {
    this.generation++
    this.monitoring = false
    this.pending = false
    this.ms = null
    this.sampledAt = -Infinity
    this.next = 0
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
    // Both blur targets must draw. The final composite is shared with the game.
    const targets = new Set<object>()
    for (const pass of blurPasses) {
      const target = (pass as { renderTarget?: object }).renderTarget
      if (target) targets.add(target)
    }
    const finish = targets.size === count && timeRenderPasses(renderer, targets)
    if (!finish) { pipeline.render(); return }
    this.pending = true
    this.ms = null
    const gen = this.generation
    try {
      pipeline.render()
    } finally {
      void finish().then(passes => {
        if (gen !== this.generation || passes.length !== count) return
        let sum = 0
        for (const pass of passes) {
          if (!pass || !(pass.delta > 0) || !Number.isFinite(pass.delta)) return
          sum += pass.delta
        }
        this.ms = sum
        this.sampledAt = started
      }).catch(() => { /* An unavailable measurement leaves the sample empty. */ })
        .finally(() => { if (gen === this.generation) this.pending = false })
    }
  }
}
