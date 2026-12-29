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
  lost?: Promise<unknown>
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

interface CachedShaderModule {
  module: unknown
  entryPoint: string
}

const MAX_CACHED_MODULES = 512
const deviceCaches = new WeakMap<object, Map<string, CachedShaderModule>>()
const lostDevices = new WeakSet<object>()
const watchedDevices = new WeakSet<object>()
const installedBackends = new WeakSet<object>()

const CANON_RE = /\b(nodeUniform|nodeVar|nodeConst|nodeVarying|fn)(\d+)(?=_sampler\b|Struct\b|\b)/g
const ENTRY_RE = /(?:^|\n)[ \t]*@(?:vertex|fragment|compute)\b/
const TOP_FN_SPLIT_RE = /(?=(?:^|\n)[ \t]*fn\s+\w+\s*\()/
const HELPER_FN_HEAD_RE = /^\s*fn\s+(fn\d+)\s*\(/

/**
 * Bijectively alpha-rename Three.js TSL's auto-numbered WGSL identifiers (`nodeUniformN`,
 * `nodeVarN`, `nodeConstN`, `nodeVaryingN`, `fnN`) in deterministic order, canonicalizing
 * top-level `fnN` helper declaration order by call-graph discovery from the entry point.
 *
 * Every `@group`, `@binding`, `@location`, struct field count/type/order (byte offsets),
 * literal constant, entry point name, and expression is preserved verbatim. Two modules with
 * identical canonical WGSL are strictly alpha-equivalent and 100% ABI-identical in WebGPU,
 * allowing reuse even when a vertex-stage uniform shifts fragment uniform indices or when
 * TSL emits MaterialX noise helper functions in a different declaration order.
 */
export function canonicalizeWgsl(code: string): string {
  const globalSeen = new Map<string, string>()
  let u = 0, v = 0, y = 0, f = 0, gc = 0
  const helperQueue: string[] = []
  const helperQueued = new Set<string>()
  const helperBodies = new Map<string, string>()

  const renameChunk = (chunk: string, scopeLocalConst: boolean): string => {
    const localSeen = scopeLocalConst ? new Map<string, string>() : null
    let lc = 0
    return chunk.replace(CANON_RE, (_m, prefix: string, num: string) => {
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
        if (prefix === 'fn' && helperBodies.has(key) && !helperQueued.has(key)) {
          helperQueued.add(key)
          helperQueue.push(key)
        }
      }
      return mapped
    })
  }

  const entryMatch = ENTRY_RE.exec(code)
  if (entryMatch) {
    const entryStart = entryMatch.index
    const pre = code.slice(0, entryStart)
    const entry = code.slice(entryStart)
    const preChunks = pre.split(TOP_FN_SPLIT_RE)
    const fixedChunks: string[] = []
    for (let i = 0; i < preChunks.length; i++) {
      const ch = preChunks[i]
      if (i > 0) {
        const hm = HELPER_FN_HEAD_RE.exec(ch)
        if (hm && !helperBodies.has(hm[1])) {
          helperBodies.set(hm[1], ch.trim())
          continue
        }
      }
      fixedChunks.push(ch)
    }
    if (helperBodies.size > 0) {
      const canonFixed = fixedChunks.map((ch, idx) => renameChunk(ch, idx > 0))
      const canonEntry = renameChunk(entry, true)
      const canonHelpers: string[] = []
      for (let qi = 0; qi < helperQueue.length; qi++) {
        const body = helperBodies.get(helperQueue[qi])!
        canonHelpers.push(renameChunk(body, true))
      }
      if (helperQueued.size < helperBodies.size) {
        const dead: string[] = []
        for (const [name, body] of helperBodies) {
          if (!helperQueued.has(name)) dead.push(renameChunk(body, true))
        }
        dead.sort()
        canonHelpers.push(...dead)
      }
      return `${canonFixed.join('')}\n${canonHelpers.join('\n')}\n${canonEntry}`
    }
  }

  // Fallback for snippets without an entry point or helper `fnN` declarations.
  const parts = code.split(/(?=\bfn\s+)/)
  return parts.map((part, pi) => renameChunk(part, pi > 0)).join('')
}

function cacheFor(device: DeviceLike): Map<string, CachedShaderModule> {
  if (!watchedDevices.has(device)) {
    watchedDevices.add(device)
    if (typeof device.lost?.then === 'function') {
      device.lost.then(() => {
        lostDevices.add(device)
        deviceCaches.delete(device)
      }, () => {})
    }
  }
  let cache = deviceCaches.get(device)
  if (!cache) {
    cache = new Map()
    deviceCaches.set(device, cache)
  }
  return cache
}

/**
 * `rewrite`, where given, may hand the device another text than three wrote for a program (skyVariables.ts, #1477). The key is
 * made from what the device gets, so whoever keeps texts seen at the device finds the same module under them later.
 */
export function installShaderModuleCache(renderer: THREE.WebGPURenderer, rewrite?: (code: string, stage?: string, name?: string) => string): void {
  const backend = renderer?.backend as unknown as BackendLike | undefined
  if (!backend || backend.isWebGPUBackend !== true || typeof backend.createProgram !== 'function') return
  if (installedBackends.has(backend)) return
  installedBackends.add(backend)

  const origCreateProgram = backend.createProgram
  backend.createProgram = function cachedCreateProgram(this: BackendLike, program: ProgramLike) {
    const device = this.device
    const written = program?.code
    if (!device || lostDevices.has(device) || typeof written !== 'string' || typeof this.get !== 'function') {
      return origCreateProgram.call(this, program)
    }
    const cache = cacheFor(device)
    const code = rewrite ? rewrite(written, program.stage, program.name) : written
    const key = canonicalizeWgsl(code)
    const cached = cache.get(key)
    if (cached === undefined) {
      // three finds and releases a program by the text it wrote, so that text is back before anyone looks.
      program.code = code
      try { origCreateProgram.call(this, program) } finally { program.code = written }
      const created = this.get(program)?.module
      if (!lostDevices.has(device) && created?.module !== undefined) {
        if (cache.size >= MAX_CACHED_MODULES) {
          const firstKey = cache.keys().next().value
          if (firstKey !== undefined) cache.delete(firstKey)
        }
        cache.set(key, { module: created.module, entryPoint: created.entryPoint || 'main' })
      }
      return
    }
    const programGPU = this.get(program)
    programGPU.module = { module: cached.module, entryPoint: cached.entryPoint }
  }
}

/**
 * The module for a text kept from an earlier visit (keptPipelines.ts, #904), made now if this device
 * has none. `canon` is canonicalizeWgsl(code), worked out in a worker. A program with the same text
 * later finds it here, so its pipeline request is the same request.
 */
export function shaderModuleFor(device: object, code: string, canon: string, label: string): object {
  const d = device as DeviceLike
  const make = () => d.createShaderModule({ code, label }) as object
  if (lostDevices.has(d)) return make()
  const cache = cacheFor(d)
  const cached = cache.get(canon)
  if (cached) return cached.module as object
  const module = make()
  // Never push out a module something may be waiting for: a full cache keeps what it has.
  if (cache.size < MAX_CACHED_MODULES) cache.set(canon, { module, entryPoint: 'main' })
  return module
}
