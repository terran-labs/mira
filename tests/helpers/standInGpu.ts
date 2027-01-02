// three's own WebGPURenderer in Node, with only the graphics card replaced. The node graphs, their cache,
// the bindings and the pipelines are the real ones, so a test can ask which buffers a mesh really reads.
import * as THREE from 'three/webgpu'

const nothing = (): void => {}

/** The WebGPU flags a browser has as globals, with the numbers the specification gives them. */
function nameFlags(): void {
  Object.assign(globalThis, {
    GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
    GPUBufferUsage: { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 },
    GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
    GPURenderBundleEncoder: class {},
  })
}

interface Binding { isStorageBuffer?: boolean; attribute?: THREE.BufferAttribute; nodeUniform?: { array?: unknown } }
interface RenderObject { object: THREE.Object3D; getBindings(): { bindings: Binding[] }[]; getNodeBuilderState(): unknown }
interface Inside {
  _objects: { _renderObjects: Set<RenderObject> }
  _nodes: { nodeBuilderCache: Map<string, unknown> }
  _animation: { _context: unknown }
}

export interface StandIn {
  renderer: THREE.WebGPURenderer
  /** Shader modules and pipelines compiled so far. */
  compiled: { shaders: number; pipelines: number }
  /** The storage buffers and uniform arrays the mesh reads when it is drawn. */
  reads(mesh: THREE.Object3D): { storage: Set<unknown>; arrays: Set<unknown> }
  /** Shader graphs three holds for sharing. */
  graphs(): number
  /** The shader graphs the mesh is drawn with. */
  graphsOf(mesh: THREE.Object3D): Set<unknown>
}

export async function standInRenderer(): Promise<StandIn> {
  nameFlags()
  const compiled = { shaders: 0, pipelines: 0 }
  const buffer = (d: { size: number }) => { const map = new ArrayBuffer(d.size); return { ...d, getMappedRange: () => map, unmap: nothing, destroy: nothing } }
  const texture = (d: object) => ({ ...d, createView: () => ({}), destroy: nothing })
  const pass = () => ({
    setPipeline: nothing, setBindGroup: nothing, setVertexBuffer: nothing, setIndexBuffer: nothing, setViewport: nothing, setScissorRect: nothing,
    setStencilReference: nothing, setBlendConstant: nothing, draw: nothing, drawIndexed: nothing, executeBundles: nothing, end: nothing, finish: () => ({}),
  })
  const same = (d: object) => d
  const device = {
    features: new Set(['core-features-and-limits']), limits: {}, lost: new Promise(nothing),
    queue: { submit: nothing, writeBuffer: nothing, writeTexture: nothing, copyExternalImageToTexture: nothing },
    createBuffer: buffer, createTexture: texture, createSampler: same, createBindGroupLayout: same, createBindGroup: same, createPipelineLayout: same,
    createShaderModule: (d: object) => { compiled.shaders++; return d },
    createRenderPipeline: (d: object) => { compiled.pipelines++; return { ...d, getBindGroupLayout: () => ({}) } },
    // three draws a texture's smaller copies (mipmaps) with these.
    createRenderBundleEncoder: pass,
    createCommandEncoder: () => ({ beginRenderPass: pass, finish: () => ({}), copyTextureToTexture: nothing, copyBufferToBuffer: nothing }),
    pushErrorScope: nothing, popErrorScope: () => Promise.resolve(null),
  }
  const canvas = { width: 4, height: 4, style: {}, addEventListener: nothing, removeEventListener: nothing }
  const renderer = new THREE.WebGPURenderer({ canvas, device, antialias: false } as unknown as ConstructorParameters<typeof THREE.WebGPURenderer>[0])
  await renderer.init()
  const inside = renderer as unknown as Inside
  inside._animation._context = { requestAnimationFrame: () => 1, cancelAnimationFrame: nothing }
  // Straight into a target: the copy to a canvas needs a browser.
  renderer.setRenderTarget(new THREE.RenderTarget(4, 4))
  return {
    renderer, compiled,
    reads(mesh) {
      const storage = new Set<unknown>(), arrays = new Set<unknown>()
      for (const ro of inside._objects._renderObjects) {
        if (ro.object !== mesh) continue
        for (const group of ro.getBindings()) for (const b of group.bindings) {
          if (b.isStorageBuffer) storage.add(b.attribute)
          else if (b.nodeUniform?.array) arrays.add(b.nodeUniform.array)
        }
      }
      return { storage, arrays }
    },
    graphs: () => inside._nodes.nodeBuilderCache.size,
    graphsOf: mesh => new Set([...inside._objects._renderObjects].filter(ro => ro.object === mesh).map(ro => ro.getNodeBuilderState())),
  }
}
