import { expect, it } from 'vitest'
import { builtinAOContext, mrt, nodeObject, output, screenUV, texture } from 'three/tsl'
import { DataTexture, LessEqualDepth, NodeMaterial, PerspectiveCamera, RenderTarget, Scene, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { sceneGIContext } from '../../src/fx/post/sceneGIContext'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'

it('keeps surface lighting out of the unlit sky fragment in both beauty passes', () => {
  const sky = new AlienSkyMesh()
  const material = sky.material as NodeMaterial
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const map = new DataTexture()
  const sample = texture(map).sample(screenUV)
  const target = new RenderTarget(1, 1, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(new CurvedVelocity()) }))
  const fragment = () => {
    const builder = new WGSLNodeBuilder(sky, renderer) as WGSLNodeBuilder & {
      scene: Scene; build(): void; fragmentShader: string
    }
    builder.scene = new Scene()
    builder.camera = new PerspectiveCamera()
    builder.build()
    return builder.fragmentShader
  }
  try {
    // Compare against the original unlit material, including its velocity output.
    const skyContext = material.contextNode
    material.contextNode = null
    const plain = fragment()
    material.contextNode = skyContext
    const samples = (shader: string) => new Set(Array.from(shader.matchAll(/\btexture(?:Sample\w*|Load)\(\s*(\w+)/g), m => m[1]))
    // 6 textures max: orbitMap, SkyViewLut, atmo/sun/weather LUTs + the single shared SkyPlanetAtlas texture (#545).
    expect(samples(plain).size).toBeLessThanOrEqual(6)
    expect(plain).toContain('output.m1 =')
    for (const lighting of [builtinAOContext(sample.r), sceneGIContext(sample.a, sample.rgb)]) {
      renderer.contextNode = lighting
      const litPass = fragment()
      expect(samples(litPass).size).toBeLessThanOrEqual(6)
      expect(litPass).not.toContain('AmbientOcclusion')
      // MaterialX can emit helpers in a different order after the first build.
      // Compare every declaration and complete body, including the entry point.
      expect(litPass.split(/^fn /m).sort()).toEqual(plain.split(/^fn /m).sort())
    }
  } finally {
    map.dispose()
    target.dispose()
    sky.geometry.dispose()
    material.dispose()
  }
})

it('draws AlienSkyMesh last in the opaque pass for Early-Z rejection and uses f16 scattering when supported', () => {
  const sky = new AlienSkyMesh()
  const material = sky.material as NodeMaterial
  expect(sky.renderOrder).toBeGreaterThan(0)
  expect(material.transparent).toBe(false)
  expect(material.depthTest).toBe(true)
  expect(material.depthWrite).toBe(false)
  expect(material.depthFunc).toBe(LessEqualDepth)

  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  const buildWithF16 = (enabled: boolean) => {
    renderer.hasFeature = (f: string) => enabled && f === 'shader-f16'
    const builder = new WGSLNodeBuilder(sky, renderer) as WGSLNodeBuilder & {
      scene: Scene; build(): void; fragmentShader: string
    }
    builder.scene = new Scene()
    builder.camera = new PerspectiveCamera()
    builder.build()
    return builder.fragmentShader
  }
  try {
    const f16Wgsl = buildWithF16(true)
    const f32Wgsl = buildWithF16(false)
    expect(f16Wgsl).toContain('enable f16;')
    expect(f16Wgsl).toContain('atmoScatterStepF16')
    expect(f32Wgsl).not.toContain('atmoScatterStepF16')
  } finally {
    sky.geometry.dispose()
    material.dispose()
  }
})
