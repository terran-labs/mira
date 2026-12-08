/**
 * Deduplicate identical WebGPU `GPUShaderModule` creations across scenes, post graphs,
 * and world switches.
 *
 * Three.js r187 calls `device.createShaderModule({ code })` inside `WebGPUBackend.createProgram`
 * for every distinct `ProgrammableStage` (for example, `AlienSkyMesh` rendered in both the main
 * scene and `SkyEnvironmentMap`, standby/shed post-graph RTT passes, and repeated `vertex_RTT`
 * quads), even when the emitted WGSL source is byte-for-byte identical. `GPUShaderModule` is
 * immutable in the WebGPU spec and safe to reuse across pipelines on the same `GPUDevice`, so
 * caching by WGSL source avoids redundant Chrome IPC and Tint parsing/validation on mobile.
 */
import type * as THREE from 'three/webgpu'

interface ShaderModuleDescriptorLike {
  code?: string
  label?: string
}

interface DeviceLike {
  createShaderModule(desc: ShaderModuleDescriptorLike): unknown
}

interface ProgramLike {
  code?: string
  stage?: string
  name?: string
}

interface BackendLike {
  isWebGPUBackend?: boolean
  device?: DeviceLike | null
  createProgram?(program: ProgramLike): void
  get?(key: object): { module?: { module: unknown; entryPoint: string } }
}

const MAX_CACHED_MODULES = 512
const deviceCaches = new WeakMap<object, Map<string, unknown>>()
const installedBackends = new WeakSet<object>()

function cacheFor(device: object): Map<string, unknown> {
  let cache = deviceCaches.get(device)
  if (!cache) {
    cache = new Map()
    deviceCaches.set(device, cache)
  }
  return cache
}

export function installShaderModuleCache(renderer: THREE.WebGPURenderer): void {
  const backend = renderer?.backend as unknown as BackendLike | undefined
  if (!backend || backend.isWebGPUBackend !== true || typeof backend.createProgram !== 'function') return
  if (installedBackends.has(backend)) return
  installedBackends.add(backend)

  const origCreateProgram = backend.createProgram
  backend.createProgram = function cachedCreateProgram(this: BackendLike, program: ProgramLike) {
    const device = this.device
    const code = program?.code
    if (!device || typeof code !== 'string' || typeof this.get !== 'function') {
      return origCreateProgram.call(this, program)
    }
    const cache = cacheFor(device)
    let mod = cache.get(code)
    if (mod === undefined) {
      origCreateProgram.call(this, program)
      const created = this.get(program)?.module?.module
      if (created !== undefined) {
        if (cache.size >= MAX_CACHED_MODULES) {
          const firstKey = cache.keys().next().value
          if (firstKey !== undefined) cache.delete(firstKey)
        }
        cache.set(code, created)
      }
      return
    }
    const programGPU = this.get(program)
    programGPU.module = { module: mod, entryPoint: 'main' }
  }
}
