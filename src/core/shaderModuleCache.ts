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

const CANON_RE = /\b(nodeUniform|nodeVar|nodeConst|nodeVarying|fn)(\d+)(?=_sampler\b|Struct\b|\b)/g

/**
 * Bijectively alpha-rename Three.js TSL's auto-numbered WGSL identifiers (`nodeUniformN`,
 * `nodeVarN`, `nodeConstN`, `nodeVaryingN`, `fnN`) in order of first appearance.
 *
 * Every `@group`, `@binding`, `@location`, struct field count/type/order (byte offsets),
 * literal constant, entry point name, and expression is preserved verbatim. Two modules with
 * identical canonical WGSL are strictly alpha-equivalent and 100% ABI-identical in WebGPU,
 * allowing reuse even when a vertex-stage uniform shifts fragment uniform indices.
 */
export function canonicalizeWgsl(code: string): string {
  const globalSeen = new Map<string, string>()
  let u = 0, v = 0, y = 0, f = 0, gc = 0
  // `let nodeConstN` declarations are function-local in WGSL, while `var<private> nodeVarN`,
  // uniforms, varyings, and helper `fnN` names can be module-scoped. Resetting `nodeConst`
  // per `fn` body prevents false cache misses when a vertex-stage expression shifts `main`'s
  // `nodeConst` counter into or out of collision with an earlier helper function's local index.
  const parts = code.split(/(?=\bfn\s+)/)
  return parts.map((part, pi) => {
    const localSeen = pi > 0 ? new Map<string, string>() : null
    let lc = 0
    return part.replace(CANON_RE, (_m, prefix: string, num: string) => {
      const key = `${prefix}${num}`
      if (prefix === 'nodeConst' && localSeen) {
        let mapped = localSeen.get(key)
        if (mapped === undefined) {
          mapped = `nodeConst${lc++}`
          localSeen.set(key, mapped)
        }
        return mapped
      }
      let mapped = globalSeen.get(key)
      if (mapped === undefined) {
        const idx = prefix === 'nodeUniform' ? u++
          : prefix === 'nodeVar' ? v++
            : prefix === 'nodeVarying' ? y++
              : prefix === 'nodeConst' ? gc++
                : f++
        mapped = `${prefix}${idx}`
        globalSeen.set(key, mapped)
      }
      return mapped
    })
  }).join('')
}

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
    const key = canonicalizeWgsl(code)
    let mod = cache.get(key)
    if (mod === undefined) {
      origCreateProgram.call(this, program)
      const created = this.get(program)?.module?.module
      if (created !== undefined) {
        if (cache.size >= MAX_CACHED_MODULES) {
          const firstKey = cache.keys().next().value
          if (firstKey !== undefined) cache.delete(firstKey)
        }
        cache.set(key, created)
      }
      return
    }
    const programGPU = this.get(program)
    programGPU.module = { module: mod, entryPoint: 'main' }
  }
}
