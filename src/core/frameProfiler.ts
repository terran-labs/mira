import { gpuTimer, timeRenderPasses } from './gpuTiming'
import type { WebGPURenderer } from 'three/webgpu'
import type { System } from './Game'

export const phases = ['Physics step', 'Bot logic', 'World systems', 'Vehicles and gear', 'Interface and network', 'Other game logic', 'Render CPU submit', 'GPU render passes'] as const
export const enum Phase { Physics, Bots, World, Vehicles, Interface, Other, Render, GPU }
export const frameTimestampOwners = new WeakSet<object>()
export const profileLength = 240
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

  // Browser probes can bracket a whole frame without importing a second Three build.
  readonly createGpuTimer = gpuTimer
  private finishPasses: ReturnType<typeof timeRenderPasses> = null

  startGpu(renderer: WebGPURenderer, now: number): boolean {
    if (this.pending || this.finishPasses || this.gpuFailed || now < this.nextGpu) return false
    this.nextGpu = now + 100
    // The per-pass graph requires WebGPU. WebGL elapsed queries overlap on nested draws.
    if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) return false
    this.finishPasses = timeRenderPasses(renderer)
    this.gpuAvailable = !!this.finishPasses
    if (!this.finishPasses) return false
    frameTimestampOwners.add(renderer)
    return true
  }

  finishGpu(renderer: WebGPURenderer): void {
    const finish = this.finishPasses
    if (!finish) return
    this.finishPasses = null
    frameTimestampOwners.delete(renderer)
    this.pending = true
    const failed = () => {
      this.latestGpu = NaN
      this.passCount = 0
      this.gpuAvailable = false
      this.gpuFailed = true
    }
    try {
      void finish().then(passes => {
        let total = 0
        this.passCount = 0
        for (const pass of passes) {
          if (!pass || !Number.isFinite(pass.delta) || pass.delta < 0) continue
          if (this.passCount < this.gpuPasses.length) this.gpuPasses[this.passCount++] = pass.delta
          total += pass.delta
        }
        this.latestGpu = this.passCount ? total : NaN
      }).catch(failed).finally(() => { this.pending = false })
    } catch {
      failed()
      this.pending = false
    }
  }
}
