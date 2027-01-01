import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, positionLocal, positionWorld, vec2, vec3 } from 'three/tsl'
import { fastFractalNoise3, fastGalacticNoise3, fastNoise2, fastNoise3, fastPeriodicNoise3, nineDigits, shaderF16Enabled } from '../../src/core/shaderF16'
import { CHOP, WARP } from '../../src/world/water/seaDetail'

type Built = { camera: T.Camera; scene: T.Scene; build(): void; vertexShader: string; fragmentShader: string }

function buildStages(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, hasF16: boolean, node: T.Node<'vec3'> = vec3(fastNoise3(positionWorld))): { vertex: string; fragment: string } {
  const mat = new T.MeshBasicNodeMaterial()
  mat.colorNode = node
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
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}

function buildShader(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, hasF16: boolean, node: T.Node<'vec3'> = vec3(fastNoise3(positionWorld))): string {
  return buildStages(Builder, hasF16, node).fragment
}

afterEach(() => { shaderF16Enabled.value = true })

describe('WebGPU shader-f16 fragment noise (fastNoise3 & fastNoise2)', () => {
  it('emits enable f16 and compact simplex3F16 on WebGPU with shader-f16', () => {
    const wgsl = buildShader(T.WGSLNodeBuilder, true)
    expect(wgsl).toContain('enable f16;')
    expect(wgsl).toContain('fn simplex3F16')
    expect(wgsl).toContain('vec4<f16>')
  })

  it('emits enable f16 and gradNoise2F16 for fastNoise2 on WebGPU with shader-f16', () => {
    const node = vec3(fastNoise2(vec2(positionWorld.x, positionWorld.z), () => float(0.25)))
    const wgsl = buildShader(T.WGSLNodeBuilder, true, node)
    expect(wgsl).toContain('enable f16;')
    expect(wgsl).toContain('fn gradNoise2F16')
    expect(wgsl).toContain('vec2<f16>')
    const glsl = buildShader(T.GLSLNodeBuilder, true, node)
    expect(glsl).not.toContain('enable f16')
    expect(glsl).not.toContain('gradNoise2F16')
  })

  it('emits enable f16 for fastPeriodicNoise3 and fastGalacticNoise3 on WebGPU with clean GLSL fallback', () => {
    const cloudNode = vec3(fastPeriodicNoise3(positionWorld, vec2(16, 16), vec2(1 / 16, 1 / 16), () => float(0.5)))
    const cloudWgsl = buildShader(T.WGSLNodeBuilder, true, cloudNode)
    expect(cloudWgsl).toContain('enable f16;')
    expect(cloudWgsl).toContain('fn periodicNoise3F16')
    expect(cloudWgsl).toContain('vec4<f16>')
    expect(buildShader(T.GLSLNodeBuilder, true, cloudNode)).not.toContain('periodicNoise3F16')

    const galNode = vec3(fastGalacticNoise3(positionWorld, () => float(0.5)))
    const galWgsl = buildShader(T.WGSLNodeBuilder, true, galNode)
    expect(galWgsl).toContain('enable f16;')
    expect(galWgsl).toContain('fn galacticNoise3F16')
    expect(galWgsl).toContain('vec4<f16>')
    expect(buildShader(T.GLSLNodeBuilder, true, galNode)).not.toContain('galacticNoise3F16')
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

  it('emits enable f16 in the vertex shader when fastNoise3 is evaluated inside toVarying', () => {
    const varied = vec3(fastNoise3(positionLocal).toVarying('vTestF16'))
    const { vertex, fragment } = buildStages(T.WGSLNodeBuilder, true, varied)
    expect(vertex).toContain('enable f16;')
    expect(vertex).toContain('fn simplex3F16')
    expect(fragment).toContain('vTestF16')
  })

  it('emits enable f16 and simplex3F16 octaves for fastFractalNoise3 with clean GLSL fallback', () => {
    const fbmNode = vec3(fastFractalNoise3(positionWorld, 2, 2, 0.5))
    const wgsl = buildShader(T.WGSLNodeBuilder, true, fbmNode)
    expect(wgsl).toContain('enable f16;')
    expect(wgsl).toContain('fn simplex3F16')
    expect(wgsl).not.toContain('mx_fractal_noise')
    const glsl = buildShader(T.GLSLNodeBuilder, true, fbmNode)
    expect(glsl).not.toContain('enable f16')
    expect(glsl).not.toContain('simplex3F16')
  })

  it('falls back cleanly to GLSL on WebGL 2 without touching f16 directives', () => {
    const glsl = buildShader(T.GLSLNodeBuilder, true)
    expect(glsl).not.toContain('enable f16')
    expect(glsl).not.toContain('simplex3F16')
  })
})

it('shortens a number in a shader without changing its 32 bits (#1555)', () => {
  const numbers = CHOP.flatMap(([length, offset], i) => {
    const bend = Math.sqrt(CHOP[0]![0] / length)
    return [(Math.PI * 2) / length, Math.cos(offset), Math.sin(offset), WARP[i]![0] * bend, WARP[i]![1] * bend]
  })
  // And neighbours one bit apart, over the sizes a shader's constants have.
  const bits = new Uint32Array(1), real = new Float32Array(bits.buffer)
  for (let e = -20; e <= 20; e++) { real[0] = 2 ** e * 1.2345678; for (let k = 0; k < 200; k++) { bits[0]!++; numbers.push(real[0]!, -real[0]!) } }
  for (const x of numbers) {
    const short = nineDigits(x)
    expect(Math.fround(short)).toBe(Math.fround(x))
    expect(String(short).replace(/e.*$|[^0-9]/g, '').replace(/^0+/, '').length).toBeLessThanOrEqual(9)
  }
})
