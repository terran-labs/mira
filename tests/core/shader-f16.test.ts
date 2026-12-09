import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'
import { fastNoise3, shaderF16Enabled } from '../../src/core/shaderF16'

type Built = { camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string }

function buildShader(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, hasF16: boolean): string {
  const mat = new T.MeshBasicNodeMaterial()
  mat.colorNode = vec3(fastNoise3(positionWorld))
  const mesh = new T.Mesh(new T.BoxGeometry(), mat)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
  const b = new Builder(mesh, renderer) as unknown as Built
  b.camera = new T.PerspectiveCamera()
  b.scene = new T.Scene()
  b.build()
  mat.dispose()
  mesh.geometry.dispose()
  return b.fragmentShader
}

afterEach(() => { shaderF16Enabled.value = true })

describe('WebGPU shader-f16 fragment noise (fastNoise3)', () => {
  it('emits enable f16 and compact simplex3F16 on WebGPU with shader-f16', () => {
    const wgsl = buildShader(T.WGSLNodeBuilder, true)
    expect(wgsl).toContain('enable f16;')
    expect(wgsl).toContain('fn simplex3F16')
    expect(wgsl).toContain('vec4<f16>')
  })

  it('falls back to FP32 mx_noise_float when shader-f16 is unavailable or disabled', () => {
    const noFeat = buildShader(T.WGSLNodeBuilder, false)
    expect(noFeat).not.toContain('enable f16;')
    expect(noFeat).not.toContain('simplex3F16')

    shaderF16Enabled.value = false
    const disabled = buildShader(T.WGSLNodeBuilder, true)
    expect(disabled).not.toContain('enable f16;')
    expect(disabled).not.toContain('simplex3F16')
  })

  it('falls back cleanly to GLSL on WebGL 2 without touching f16 directives', () => {
    const glsl = buildShader(T.GLSLNodeBuilder, true)
    expect(glsl).not.toContain('enable f16')
    expect(glsl).not.toContain('simplex3F16')
  })
})
