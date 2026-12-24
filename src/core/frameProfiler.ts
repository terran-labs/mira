import type { WebGPURenderer } from 'three/webgpu'
import type { System } from './Game'

export const phases = ['Physics step', 'Bot logic', 'World systems', 'Vehicles and gear', 'Interface and network', 'Other game logic', 'Render CPU submit', 'GPU render passes'] as const
export const enum Phase { Physics, Bots, World, Vehicles, Interface, Other, Render, GPU }
export const frameTimestampOwners = new WeakSet<object>()
export const profileLength = 240
// Three resolves one pair per render pass. Its numeric return is only the last
// renderer frame, which can be just the composite in a multi-pass game draw.
interface QueryBackend {
  trackTimestamp: boolean
  device?: GPUDevice
  timestampQueryPool: { render?: { pendingResolve?: unknown; timestamps: Map<string, number> } }
  resolveTimestampsAsync(type: 'render'): Promise<number>
}

type Hook = 'fixedUpdate' | 'postPhysics' | 'update' | 'renderUpdate'

/** Registration labels survive minification. Unclassified callbacks have their own bucket. */
const groups = new Map<string, Phase>([
  ...['Terrain and collider', 'Lava and sea', 'Trees', 'Landmark', 'Materialization pad', 'Benthic reef', 'Seabed life', 'Sunken structures', 'Spring caves', 'Natural arches', 'Ground cover', 'Environment and sky', 'Weather', 'Thermal plumes', 'Terrain after camera', 'Water effects'].map(label => [label, Phase.World] as const),
  ...['Bot manager', 'Bot brain'].map(label => [label, Phase.Bots] as const),
  ...['Player vehicle', 'Vehicle gear', 'Vehicle effects', 'Vehicle materialization', 'Zorb shields', 'Gear warm-up'].map(label => [label, Phase.Vehicles] as const),
  ...['Shell and lobby', 'Driving HUD', 'Telemetry and hints', 'Network', 'Session resume', 'Host banter'].map(label => [label, Phase.Interface] as const),
])

export class FrameProfiler {
  meter = false
  panel = false
  private readonly groups = new WeakMap<System, Phase>()
  readonly history = phases.map(() => new Float32Array(profileLength).fill(NaN))
  sequence = 0
  private slot = profileLength - 1
  readonly gpuPasses = new Float32Array(1024)
  passCount = 0
  gpuAvailable = false
  private pending = false
  private nextGpu = 0
  private latestGpu = NaN
  private gpuFailed = false

  register(system: System, anchor?: string | System): void {
    const group = typeof anchor === 'string' ? groups.get(anchor) : anchor && this.groups.get(anchor)
    this.groups.set(system, group ?? ('body' in system && 'kind' in system ? Phase.Vehicles : Phase.Other))
  }

  begin(): void {
    this.sequence++
    let slot = this.slot + 1
    if (slot === profileLength) slot = 0
    this.slot = slot
    const history = this.history
    for (let i = 0; i < history.length; i++) history[i][slot] = 0
    history[Phase.GPU][slot] = this.latestGpu
  }

  latest(index: number): number {
    return this.history[index][this.slot]
  }

  add(phase: Phase, ms: number): void {
    this.history[phase][this.slot] += ms
  }

  run(systems: readonly System[], hook: Hook, dt: number, alpha = 0): void {
    const slot = this.slot
    const history = this.history
    const groupsMap = this.groups
    for (let i = 0; i < systems.length; i++) {
      const system = systems[i]
      const callback = system[hook]
      if (!callback) continue
      const start = performance.now()
      callback.call(system, dt, alpha)
      history[groupsMap.get(system) ?? Phase.Other][slot] += performance.now() - start
    }
  }

  // One frame of pass timestamps per readback. Other draws, including glass's own
  // occasional measurement, keep their normal tracking settings.
  startGpu(renderer: WebGPURenderer, now: number): boolean {
    if (this.pending || this.gpuFailed || now < this.nextGpu) return false
    const backend = renderer.backend as unknown as QueryBackend
    this.gpuAvailable = !!backend.device?.features.has('timestamp-query')
    if (!this.gpuAvailable || backend.trackTimestamp || backend.timestampQueryPool.render?.pendingResolve) return false
    this.nextGpu = now + 100
    frameTimestampOwners.add(renderer)
    backend.trackTimestamp = true
    return true
  }

  finishGpu(renderer: WebGPURenderer): void {
    const backend = renderer.backend as unknown as QueryBackend
    this.pending = true
    let queued = false
    try {
      const promise = backend.resolveTimestampsAsync('render')
      queued = true
      void promise.then(() => {
        const passes = backend.timestampQueryPool.render?.timestamps
        let total = 0
        this.passCount = 0
        if (passes) for (const ms of passes.values()) {
          if (!Number.isFinite(ms) || ms < 0) continue
          if (this.passCount < this.gpuPasses.length) this.gpuPasses[this.passCount++] = ms
          total += ms
        }
        this.latestGpu = this.passCount ? total : NaN
      }).catch(() => { this.latestGpu = NaN; this.passCount = 0; this.gpuAvailable = false; this.gpuFailed = true }).finally(() => { this.pending = false })
    } catch {
      this.latestGpu = NaN
      this.passCount = 0
      this.gpuAvailable = false
      this.gpuFailed = true
    } finally {
      if (!queued) this.pending = false
      backend.trackTimestamp = false
      frameTimestampOwners.delete(renderer)
    }
  }
}
