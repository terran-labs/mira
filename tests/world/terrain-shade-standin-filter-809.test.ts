/**
 * #809 follow-up: terrainShade's 1x1 stand-in texture (`blank` bound to `landMap`) must use
 * LinearFilter + RepeatWrapping so Three.js WebGPU compiles hardware-filtered textureSampleLevel()
 * instead of unfiltered integer textureLoad() when lit shaders compile before publish() runs.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'
import { getLandShadowMap, landSunlight, landSunlightHere } from '../../src/world/weather/terrainShade'

function buildFragmentWgsl(colorNode: unknown): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const geom = new T.PlaneGeometry(1, 1)
  const mat = new T.MeshBasicNodeMaterial()
  mat.colorNode = colorNode as T.MeshBasicNodeMaterial['colorNode']
  const mesh = new T.Mesh(geom, mat)
  scene.add(mesh)
  try {
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: unknown
      build(): void
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([])
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
    mat.dispose()
    geom.dispose()
  }
}

describe('terrainShade landMap stand-in filtering (#809)', () => {
  it('initializes the 1x1 stand-in DataTexture with LinearFilter and RepeatWrapping', () => {
    const tex = getLandShadowMap()
    expect(tex.magFilter).toBe(T.LinearFilter)
    expect(tex.minFilter).toBe(T.LinearFilter)
    expect(tex.wrapS).toBe(T.RepeatWrapping)
    expect(tex.wrapT).toBe(T.RepeatWrapping)
    expect(tex.generateMipmaps).toBe(false)
  })

  it('compiles landSunlight and landSunlightHere WGSL with textureSampleLevel instead of textureLoad before publish()', () => {
    const wgslExplicit = buildFragmentWgsl(vec3(landSunlight(positionWorld)))
    expect(wgslExplicit).not.toContain('textureLoad(')
    expect(wgslExplicit).toContain('textureSampleLevel(')

    const wgslHere = buildFragmentWgsl(vec3(landSunlightHere))
    expect(wgslHere).not.toContain('textureLoad(')
    expect(wgslHere).toContain('textureSampleLevel(')
  })
})
