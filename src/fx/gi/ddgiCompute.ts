import { StorageBufferAttribute, type WebGPURenderer, type Scene, type ComputeNode } from 'three/webgpu'
import { Fn, instanceIndex, storage } from 'three/tsl'
import { BVHComputeData, rayStruct, rayIntersectionResultStruct, wgslTagFn } from 'three-mesh-bvh/webgpu'
import { GenerateMeshBVHWorker, ParallelMeshBVHWorker } from 'three-mesh-bvh/worker'
import { collectGeometry, type LocalGeometry } from './ddgiGeometry'
import { DDGI_VRAM_BYTES } from './ddgiNodes'
import { DDGI_MAX_PROBES_PER_FRAME as PROBES, DDGI_RAYS_PER_PROBE as RAYS } from './ToroidalDDGI'

const N = PROBES * RAYS
const INPUT = PROBES + RAYS + 1
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

// The library exposes its WGSL functions as unknown in 0.10.1. Keep that boundary here.
// One input holds 32 origins with trace limits, 48 directions shared across probes and the sun.
// Two vec4s per result carry the normal, distance, material lookup, facing and sun visibility.
function kernel(data: BVHComputeData, input: StorageBufferAttribute, output: StorageBufferAttribute) {
  const batch = storage(input, 'vec4').toReadOnly()
  const hits = storage(output, 'vec4')
  const nearest = data.fns.raycastFirstHit
  const trace = wgslTagFn`
    fn traceProbe(i: u32) -> vec4f {
      let o = ${batch}[i / ${RAYS}u];
      let d = ${batch}[${PROBES}u + i % ${RAYS}u].xyz;
      let sun = ${batch}[${PROBES + RAYS}u].xyz;
      var hit: ${rayIntersectionResultStruct};
      var visible = 1.0;
      if (${nearest}(${rayStruct}(o.xyz, d, o.w), &hit)) {
        if (sun.y > 0.02 && dot(sun, hit.normal) > 0.0) {
          let p = o.xyz + d * hit.dist + hit.normal * 0.04;
          var blocker: ${rayIntersectionResultStruct};
          if (${nearest}(${rayStruct}(p, sun, 96.0), &blocker)) { visible = 0.0; }
        }
      }
      ${hits}[i * 2u + 1u] = vec4f(f32(hit.indices.x), hit.side, visible, 1.0);
      return vec4f(hit.normal, hit.dist);
    }
  ` as (index: typeof instanceIndex) => ReturnType<typeof import('three/tsl').vec4>
  return Fn(() => {
    hits.element(instanceIndex.mul(2)).assign(trace(instanceIndex))
  })().compute(N)
}

export class ProbeTracer {
  private readonly input = new StorageBufferAttribute(INPUT, 4)
  private readonly output = new StorageBufferAttribute(N * 2, 4)
  private readonly compute: ComputeNode
  readonly origins = this.input.array as Float32Array
  readonly stats: { bytes: number; buildMs: number; counts: Record<string, number>; batches: number; hits: number }

  constructor(private renderer: WebGPURenderer, private data: BVHComputeData,
    readonly local: LocalGeometry, readonly x: number, readonly z: number, start: number) {
    const buffers = Object.values(data.storage) as { value: StorageBufferAttribute }[]
    const bytes = buffers.reduce((n, b) => n + b.value.array.byteLength,
      DDGI_VRAM_BYTES + this.input.array.byteLength + 2 * this.output.array.byteLength)
    if (bytes > 10 * 1024 * 1024) throw new Error('DDGI geometry exceeds the 10 MiB storage budget')
    this.compute = kernel(data, this.input, this.output)
    this.stats = { bytes, buildMs: performance.now() - start, counts: local.counts, batches: 0, hits: 0 }
  }

  async trace(dirs: Float32Array, sun: readonly number[]) {
    for (let i = 0; i < RAYS; i++) {
      const j = (PROBES + i) * 4
      this.origins[j] = dirs[i * 3]
      this.origins[j + 1] = dirs[i * 3 + 1]
      this.origins[j + 2] = dirs[i * 3 + 2]
    }
    this.origins.set(sun, (PROBES + RAYS) * 4)
    this.input.needsUpdate = true
    const submitted = this.renderer.compute(this.compute)
    if (submitted) await submitted
    const result = new Float32Array(await this.renderer.getArrayBufferAsync(this.output))
    for (let i = 0; i < result.length; i += 8) {
      if (result[i + 7] !== 1 || !Number.isFinite(result[i + 3])) throw new Error('Invalid DDGI compute result')
      if (result[i + 3] > 0) this.stats.hits++
    }
    this.stats.batches++
    return result
  }

  dispose() {
    this.compute.dispose()
    this.input.dispose()
    this.output.dispose()
    this.data.dispose()
    this.local.geometry.dispose()
  }
}

export async function buildTracer(renderer: WebGPURenderer, scene: Scene, x: number, z: number,
  size: number, height: (x: number, z: number) => number, signal: AbortSignal) {
  const start = performance.now()
  const source = collectGeometry(scene, x, z, size, height)
  let slice = start
  let step = source.next()
  while (!step.done) {
    if (performance.now() - slice >= 1.25) {
      await nextFrame()
      signal.throwIfAborted()
      slice = performance.now()
    }
    step = source.next()
  }
  const local = step.value
  const worker = globalThis.crossOriginIsolated ? new ParallelMeshBVHWorker() : new GenerateMeshBVHWorker()
  if ('maxWorkerCount' in worker) worker.maxWorkerCount = 2
  let data: BVHComputeData | undefined
  try {
    const tree = await worker.generate(local.geometry, { targetLeafSize: 8 })
    signal.throwIfAborted()
    data = new BVHComputeData(tree)
    await data.update()
    signal.throwIfAborted()
    return new ProbeTracer(renderer, data, local, x, z, start)
  } catch (error) {
    data?.dispose()
    local.geometry.dispose()
    throw error
  } finally {
    worker.dispose()
  }
}
