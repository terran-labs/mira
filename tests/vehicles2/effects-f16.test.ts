// The vehicle effects' fractal noise (dust, plasma and glow sprites, the materialize cloud, the
// arrival volume, the Zorb shield) is the half-precision simplex where the GPU has shader-f16
// (effects/fastFractal.ts), and three's own MaterialX fractal everywhere else. Bugs it catches:
// an octave dropped or every octave reading one position, the f32 Perlin code left in the f16
// build, or any change at all to the shader WebGL 2 and GPUs without shader-f16 compile.
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, mx_fractal_noise_float, positionLocal, vec3, vec4 } from 'three/tsl'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { fastFractal3 } from '../../src/vehicles/effects/fastFractal'
import { dustSprite, glowSprite, plasmaSprite } from '../../src/vehicles/effects/sprites'

/** three's MaterialX Perlin gradient, by its signature: three names its functions by number. */
const PERLIN = 'hash : u32, x : f32, y : f32, z : f32'

type Built = { camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

function fragment(colour: () => N, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, hasF16: boolean): string {
  const material = new T.MeshBasicNodeMaterial()
  material.colorNode = colour()
  const mesh = new T.Mesh(new T.PlaneGeometry(), material)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
  const b = new Builder(mesh, renderer) as unknown as Built
  b.camera = new T.PerspectiveCamera()
  b.scene = new T.Scene()
  try { b.build(); return b.fragmentShader } finally { material.dispose(); mesh.geometry.dispose() }
}

const sprites: [string, () => N][] = [
  ['dust', () => { const s = dustSprite(positionLocal.xy, float(.3), float(.5), 2); return vec4(s.rgb, s.alpha) }],
  ['plasma', () => { const s = plasmaSprite(true)(positionLocal.xy, float(.3), float(.5), 2); return vec4(s.rgb, s.alpha) }],
  ['glow', () => { const s = glowSprite(positionLocal.xy, float(.3), float(.5), 3); return vec4(s.rgb, s.alpha) }],
]

afterEach(() => { shaderF16Enabled.value = true })

it('is three\'s own fractal, unchanged, without shader-f16 and on WebGL 2', () => {
  for (const octaves of [1, 2, 3]) {
    const ours = () => vec3(fastFractal3(positionLocal.mul(2.6), octaves, 2, .55))
    const three = () => vec3(mx_fractal_noise_float(positionLocal.mul(2.6), octaves, 2, .55))
    expect(fragment(ours, T.WGSLNodeBuilder, false)).toBe(fragment(three, T.WGSLNodeBuilder, false))
    expect(fragment(ours, T.GLSLNodeBuilder, true)).toBe(fragment(three, T.GLSLNodeBuilder, true))
    shaderF16Enabled.value = false
    expect(fragment(ours, T.WGSLNodeBuilder, true)).toBe(fragment(three, T.WGSLNodeBuilder, true))
    shaderF16Enabled.value = true
  }
})

it('sums every octave of f16 simplex, each at its own position and weight, matched to the Perlin, with shader-f16', () => {
  const wgsl = fragment(() => vec3(fastFractal3(positionLocal.mul(2.6), 3, 2, .55)), T.WGSLNodeBuilder, true)
  expect(wgsl).toContain('enable f16;')
  expect(wgsl).not.toContain(PERLIN)
  // One simplex call per octave (the definition is written 'simplex3F16 ('), at 1, 2 and 4 times the position.
  expect(wgsl.match(/simplex3F16\(/g)!.length).toBe(3)
  expect(wgsl).toMatch(/\* 2\.0\b|\* vec3<f32>\( 2\.0 \)/)
  expect(wgsl).toMatch(/\* 4\.0\b|\* vec3<f32>\( 4\.0 \)/)
  // Read at half the position, weights .76 times 1, .55 and .55 squared (the measured match
  // to three's Perlin, fastFractal.ts).
  expect(wgsl).toMatch(/\* vec3<f32>\( 0\.5 \)/)
  expect(wgsl).toContain('0.76')
  expect(wgsl).toContain('0.418')
  expect(wgsl).toContain('0.2299')
})

it('builds every effect sprite with f16 noise, smaller, and keeps the f32 build as it was', () => {
  for (const [name, sprite] of sprites) {
    const f16 = fragment(sprite, T.WGSLNodeBuilder, true), f32 = fragment(sprite, T.WGSLNodeBuilder, false)
    expect(f16, name).toContain('simplex3F16')
    expect(f16, name).not.toContain(PERLIN)
    expect(f32, name).toContain(PERLIN)
    expect(f32, name).not.toContain('f16')
    expect(f16.length, name).toBeLessThan(f32.length)
    expect(fragment(sprite, T.GLSLNodeBuilder, true), name).not.toContain('simplex3F16')
  }
})
