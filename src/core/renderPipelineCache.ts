/**
 * Deduplicate identical WebGPU `GPUBindGroupLayout`, `GPUPipelineLayout`, and `GPURenderPipeline`
 * objects on a `GPUDevice`.
 *
 * Three.js r187 creates a fresh `GPUBindGroupLayout` and `GPUPipelineLayout` for each material
 * or post-processing pass even when their entry layouts and canonical shader modules are
 * identical (for example, `cloudStrata` across standby/alternate post chains, repeated
 * `filterCloudVolume`/`TAAU.resolve`/`GlassPost` passes, and `AlienSkyMesh` across cubemap
 * capture and main scene). On mobile drivers like PowerVR, each redundant
 * `createRenderPipelineAsync` triggers a full SPIR-V -> USSE backend compile costing hundreds
 * of milliseconds.
 *
 * `GPUBindGroupLayout`, `GPUPipelineLayout`, and `GPURenderPipeline` are immutable in the WebGPU
 * spec and safe to reuse across passes on the same `GPUDevice`. Deduplicating bind group and
 * pipeline layouts first guarantees full WebGPU bind-group compatibility for every shared pipeline.
 */
import type * as THREE from 'three/webgpu'

interface BindGroupLayoutDescriptorLike {
  label?: string
  entries?: Iterable<Record<string, unknown>>
}

interface PipelineLayoutDescriptorLike {
  label?: string
  bindGroupLayouts?: Iterable<object | null | undefined>
}

interface ProgrammableStageLike {
  module?: object
  entryPoint?: string
  constants?: Record<string, number>
}

interface VertexStateLike extends ProgrammableStageLike {
  buffers?: Iterable<Record<string, unknown> | null | undefined>
}

interface FragmentStateLike extends ProgrammableStageLike {
  targets?: Iterable<Record<string, unknown> | null | undefined>
}

interface RenderPipelineDescriptorLike {
  label?: string
  layout?: 'auto' | object
  vertex?: VertexStateLike
  fragment?: FragmentStateLike
  primitive?: Record<string, unknown>
  depthStencil?: Record<string, unknown>
  multisample?: Record<string, unknown>
}

interface DeviceLike {
  lost?: Promise<unknown>
  createBindGroupLayout?(desc: BindGroupLayoutDescriptorLike): object
  createPipelineLayout?(desc: PipelineLayoutDescriptorLike): object
  createRenderPipeline?(desc: RenderPipelineDescriptorLike): object
  createRenderPipelineAsync?(desc: RenderPipelineDescriptorLike): Promise<object>
}

interface BackendLike {
  isWebGPUBackend?: boolean
  device?: DeviceLike | null
}

const MAX_CACHED_LAYOUTS = 512
const MAX_CACHED_PIPELINES = 512
const patchedDevices = new WeakSet<object>()

/** A plain copy with sorted keys and no undefined fields: equal descriptors give equal JSON. */
export function canonicalValue(val: unknown): unknown {
  if (val === null || val === undefined || typeof val !== 'object') return val
  if (Array.isArray(val)) return val.map(canonicalValue)
  if (ArrayBuffer.isView(val)) return Array.from(val as unknown as ArrayLike<number>)
  const keys = Object.keys(val as Record<string, unknown>).sort()
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const v = (val as Record<string, unknown>)[k]
    if (v !== undefined) out[k] = canonicalValue(v)
  }
  return out
}

function evictOldest<K, V>(map: Map<K, V>, limit: number): void {
  if (map.size < limit) return
  const first = map.keys().next().value
  if (first !== undefined) map.delete(first)
}

export function installRenderPipelineCache(renderer: THREE.WebGPURenderer): void {
  const backend = renderer?.backend as unknown as BackendLike | undefined
  if (!backend || backend.isWebGPUBackend !== true) return
  const device = backend.device
  if (!device || patchedDevices.has(device)) return
  if (typeof device.createRenderPipelineAsync !== 'function' || typeof device.createRenderPipeline !== 'function') return
  patchedDevices.add(device)

  const objIds = new WeakMap<object, number>()
  let nextId = 1
  const idOf = (obj: object | null | undefined): number => {
    if (!obj || typeof obj !== 'object') return 0
    let id = objIds.get(obj)
    if (id === undefined) {
      id = nextId++
      objIds.set(obj, id)
    }
    return id
  }

  const bglCache = new Map<string, object>()
  const plCache = new Map<string, object>()
  const syncPipeCache = new Map<string, object>()
  const asyncPipeCache = new Map<string, Promise<object>>()
  let lost = false
  if (typeof device.lost?.then === 'function') {
    device.lost.then(() => {
      lost = true
      bglCache.clear()
      plCache.clear()
      syncPipeCache.clear()
      asyncPipeCache.clear()
    }, () => {})
  }

  if (typeof device.createBindGroupLayout === 'function') {
    const origBgl = device.createBindGroupLayout.bind(device)
    device.createBindGroupLayout = (desc: BindGroupLayoutDescriptorLike): object => {
      if (lost || !desc || !desc.entries) return origBgl(desc)
      let key: string
      try {
        const entries = Array.from(desc.entries, canonicalValue)
        entries.sort((a, b) => Number((a as { binding?: number }).binding ?? 0) - Number((b as { binding?: number }).binding ?? 0))
        key = JSON.stringify(entries)
      } catch {
        return origBgl(desc)
      }
      let cached = bglCache.get(key)
      if (cached !== undefined) return cached
      cached = origBgl(desc)
      if (!lost) {
        evictOldest(bglCache, MAX_CACHED_LAYOUTS)
        bglCache.set(key, cached)
        idOf(cached)
      }
      return cached
    }
  }

  if (typeof device.createPipelineLayout === 'function') {
    const origPl = device.createPipelineLayout.bind(device)
    device.createPipelineLayout = (desc: PipelineLayoutDescriptorLike): object => {
      if (lost || !desc || !desc.bindGroupLayouts) return origPl(desc)
      let key: string
      try {
        key = Array.from(desc.bindGroupLayouts, g => idOf(g)).join(',')
      } catch {
        return origPl(desc)
      }
      let cached = plCache.get(key)
      if (cached !== undefined) return cached
      cached = origPl(desc)
      if (!lost) {
        evictOldest(plCache, MAX_CACHED_LAYOUTS)
        plCache.set(key, cached)
        idOf(cached)
      }
      return cached
    }
  }

  const pipelineKey = (desc: RenderPipelineDescriptorLike): string | null => {
    if (!desc || !desc.vertex?.module) return null
    try {
      const layout = desc.layout === 'auto' ? 'auto' : idOf(desc.layout as object | undefined)
      const v = desc.vertex
      const f = desc.fragment
      return JSON.stringify({
        l: layout,
        vm: idOf(v.module),
        ve: v.entryPoint ?? '',
        vc: v.constants ? canonicalValue(v.constants) : null,
        vb: v.buffers ? Array.from(v.buffers, canonicalValue) : null,
        fm: f?.module ? idOf(f.module) : 0,
        fe: f?.entryPoint ?? '',
        fc: f?.constants ? canonicalValue(f.constants) : null,
        ft: f?.targets ? Array.from(f.targets, canonicalValue) : null,
        pr: desc.primitive ? canonicalValue(desc.primitive) : null,
        ds: desc.depthStencil ? canonicalValue(desc.depthStencil) : null,
        ms: desc.multisample ? canonicalValue(desc.multisample) : null,
      })
    } catch {
      return null
    }
  }

  const origSync = device.createRenderPipeline.bind(device)
  const origAsync = device.createRenderPipelineAsync.bind(device)

  device.createRenderPipeline = (desc: RenderPipelineDescriptorLike): object => {
    if (lost) return origSync(desc)
    const key = pipelineKey(desc)
    if (key === null) return origSync(desc)
    const cached = syncPipeCache.get(key)
    if (cached !== undefined) return cached
    const created = origSync(desc)
    if (!lost) {
      evictOldest(syncPipeCache, MAX_CACHED_PIPELINES)
      syncPipeCache.set(key, created)
    }
    return created
  }

  device.createRenderPipelineAsync = (desc: RenderPipelineDescriptorLike): Promise<object> => {
    if (lost) return origAsync(desc)
    const key = pipelineKey(desc)
    if (key === null) return origAsync(desc)
    const ready = syncPipeCache.get(key)
    if (ready !== undefined) return Promise.resolve(ready)
    const pending = asyncPipeCache.get(key)
    if (pending !== undefined) return pending
    const promise = origAsync(desc).then(
      (pipe) => {
        if (!lost) {
          evictOldest(syncPipeCache, MAX_CACHED_PIPELINES)
          syncPipeCache.set(key, pipe)
        }
        asyncPipeCache.delete(key)
        return pipe
      },
      (err) => {
        asyncPipeCache.delete(key)
        throw err
      },
    )
    asyncPipeCache.set(key, promise)
    return promise
  }
}
