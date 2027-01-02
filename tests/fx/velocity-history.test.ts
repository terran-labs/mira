import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { createConeBatch, createConeHaze } from '../../src/vehicles/effects/cones'

/**
 * Motion blur and antialiasing ask each object where it was a frame ago, and three only keeps that up while it draws
 * the object. Bug this catches (#1231): something that comes back into the picture after it moved unseen is smeared
 * across the screen for a frame, as if it had crossed the world in one. The headlight beam did at every step down
 * from Cinematic.
 */
const at = (object: T.Object3D, x: number) => { object.position.x = x; object.updateMatrixWorld(true) }

function film() {
  const velocity = new CurvedVelocity(), camera = new T.PerspectiveCamera(), object = new T.Object3D(), other = new T.Object3D()
  let frameId = 0
  const draw = (o: T.Object3D) => {
    const frame = { frameId, camera, object: o } as unknown as Parameters<CurvedVelocity['update']>[0]
    velocity.update(frame)
    const from = (velocity as unknown as { previousModelWorldMatrix: { value: T.Matrix4 } }).previousModelWorldMatrix.value.elements[12]
    velocity.updateAfter(frame)
    return from
  }
  // Something else is always in the picture, so the frames go by whether or not the object is drawn.
  const frame = (seen: boolean) => { frameId++; draw(other); return seen ? draw(object) : NaN }
  return { object, frame }
}

it('keeps the motion of an object drawn every frame', () => {
  const { object, frame } = film()
  at(object, 1); frame(true)
  at(object, 2)
  expect(frame(true)).toBe(1)
  at(object, 3)
  expect(frame(true)).toBe(2)
})

it('gives an object that moved unseen no motion on its first frame back, and its own again after that', () => {
  const { object, frame } = film()
  at(object, 1); frame(true); frame(true)
  at(object, 500); frame(false)
  at(object, 900)
  expect(frame(true)).toBe(900)
  at(object, 901)
  expect(frame(true)).toBe(900)
})

it('keeps surface velocity when headlights sweep across either side of water on WebGPU (#2007)', () => {
  const haze = createConeHaze(), near = createConeBatch(haze), far = createConeBatch(haze, 'far', near)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  const target = new T.RenderTarget(8, 8, { count: 2, type: T.HalfFloatType })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  const pass = mrt({ output, velocity: nodeObject(new CurvedVelocity()) })
  // Three takes the blend from the pass while describing the pipeline. Zero
  // alone would replace the road's motion with a stationary pixel.
  const pipelineUtils = {
    createRenderPipeline(_object: unknown, _promises: null) {
      expect(pass.getBlendMode('velocity').blending).toBe(T.MaterialBlending)
    },
  }
  Object.assign(renderer, { _bindings: undefined, hasCompatibility: () => false })
  Object.assign(renderer.backend, { renderer, pipelineUtils })
  renderer.hasFeature = () => false
  renderer.setRenderTarget(target)
  renderer.setMRT(pass)
  try {
    expect(far.material).toBe(near.material)
    const material = near.material as T.MeshBasicNodeMaterial
    expect(material.blending).toBe(T.AdditiveBlending)
    const builder = new T.WGSLNodeBuilder(near, renderer) as unknown as {
      camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string; getUniformBufferLimit(): number
    }
    // As in tests/lib/shaderScope, the instanced draw needs a device limit even without a GPU.
    builder.getUniformBufferLimit = () => 65536
    builder.camera = new T.PerspectiveCamera()
    builder.scene = new T.Scene()
    builder.build()
    expect(builder.fragmentShader).toMatch(/\bm1\s*=\s*vec4<f32>\(\s*0\.0(?:,\s*0\.0){0,3}\s*\)/)
    pipelineUtils.createRenderPipeline({ material, context: { mrt: pass } }, null)
    expect(pass.getBlendMode('velocity').blending).toBe(T.NoBlending)
  } finally {
    near.dispose(); far.dispose(); near.geometry.dispose()
    ;(near.material as T.Material).dispose()
    target.dispose()
  }
})

it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)('%s leaves out the old places of instances with no history', (_name, Builder) => {
  const mesh = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshBasicNodeMaterial(), 4)
  const velocity = new CurvedVelocity(), renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  // Generate the shaders without a device or a cache of GPU bind groups.
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const target = new T.RenderTarget(8, 8, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(velocity) }))
  const builder = new Builder(mesh, renderer) as unknown as { camera: T.Camera; scene: T.Scene; build(): void; updateNodes: unknown[]; vertexShader: string }
  builder.camera = new T.PerspectiveCamera(); builder.scene = new T.Scene()
  builder.build()
  const carried = (velocity as unknown as { carried: { value: number } }).carried
  const camera = builder.camera
  const draw = (frameId: number) => { velocity.update({ frameId, camera, object: mesh } as unknown as Parameters<CurvedVelocity['update']>[0]); return carried.value }
  expect([draw(1), draw(2)]).toEqual([0, 1])
  velocity.update({ frameId: 3, camera, object: new T.Object3D() } as unknown as Parameters<CurvedVelocity['update']>[0])
  expect([draw(4), draw(5)]).toEqual([0, 1])
  expect(builder.vertexShader).toMatch(/>\s*(?:f32\()?\s*0\.5/)
  target.dispose()
})
