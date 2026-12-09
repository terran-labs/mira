// The architectural stone (monuments, the materialization pad deck, sunken structures) takes its
// grain, mottling and streaks from the half-precision simplex noise where the GPU has shader-f16
// (core/shaderF16.ts), and from the same MaterialX noise as before on WebGL 2 and on GPUs
// without it. Bugs it catches: a noise call left on the f32 path in the f16 build, an f16
// directive in a WebGL shader, or the fallback dropping the noise altogether.
import { afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { createArchitecturalSolidMaterial } from '../../src/world/terrain/MonumentSystem'

type Built = { camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string }

function fragment(Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, hasF16: boolean): string {
  const material = createArchitecturalSolidMaterial()
  const mesh = new T.Mesh(new T.BoxGeometry(), material)
  mesh.geometry.setAttribute('surf', new T.BufferAttribute(new Float32Array(mesh.geometry.getAttribute('position').count * 3), 3))
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
  const b = new Builder(mesh, renderer) as unknown as Built
  b.camera = new T.PerspectiveCamera()
  b.scene = new T.Scene()
  try { b.build(); return b.fragmentShader } finally { material.dispose(); mesh.geometry.dispose() }
}

afterEach(() => { shaderF16Enabled.value = true })

it('draws the stone with f16 simplex noise on WebGPU with shader-f16, every call', () => {
  const f16 = fragment(T.WGSLNodeBuilder, true), f32 = fragment(T.WGSLNodeBuilder, false)
  expect(f16).toContain('enable f16;')
  // Nine noise reads in the source; each one in the f16 build is the simplex.
  expect(f16.match(/simplex3F16\(/g)!.length - 1).toBeGreaterThanOrEqual(7)
  expect(f32).not.toContain('simplex3F16')
  expect(f32).not.toContain('enable f16')
  // The f16 build is the smaller one: the MaterialX noise and its helpers are gone from it.
  expect(f16.length).toBeLessThan(f32.length)
})

it('keeps the MaterialX noise on WebGL 2 and when f16 is turned off', () => {
  const glsl = fragment(T.GLSLNodeBuilder, true)
  expect(glsl).not.toContain('f16')
  expect(glsl).not.toContain('simplex3F16')
  shaderF16Enabled.value = false
  const off = fragment(T.WGSLNodeBuilder, true)
  expect(off).not.toContain('simplex3F16')
  expect(off).not.toContain('enable f16')
})
