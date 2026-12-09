// The wake's share at a point is one shader function called once per wake point
// (terrain/bioGlow.ts wakeTerm), not the same dozen lines written out per point in every shader
// that reads it. Bugs it catches: the lines written out again (about 2.5 KB of WGSL in each of
// five shaders), or the function reading uniforms itself, whose names differ from shader to
// shader while the function's code is written once (that broke the reef and seabed shaders).
import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionWorld, vec3 } from 'three/tsl'
import { wakeFlare, wakeStir } from '../../src/world/terrain/bioGlow'

type Built = { camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string; vertexShader: string }

function shader(colour: () => unknown, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder): string {
  const material = new T.MeshBasicNodeMaterial()
  material.colorNode = colour() as never
  const mesh = new T.Mesh(new T.PlaneGeometry(), material)
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const b = new Builder(mesh, renderer) as unknown as Built
  b.camera = new T.PerspectiveCamera(); b.scene = new T.Scene()
  b.build()
  return b.fragmentShader
}

it('calls one wake function per wake point, and the function reads no uniform of its own', () => {
  for (const [make, name] of [[() => vec3(wakeStir(positionWorld)), 'wakeTermRing7'], [() => vec3(wakeFlare(positionWorld, 16)), 'wakeTermFlat16']] as const) {
    for (const Builder of [T.WGSLNodeBuilder, T.GLSLNodeBuilder]) {
      const code = shader(make, Builder)
      const calls = code.match(new RegExp(`${name}\\s*\\(`, 'g')) ?? []
      // The definition and one call per wake point.
      expect(calls.length, name).toBeGreaterThanOrEqual(5)
      const at = code.search(new RegExp(`\\b${name}\\s*\\(`))
      const body = code.slice(at, code.indexOf('\n}', at))
      expect(body, name).not.toMatch(/nodeUniform|render\./)
      // Wrapping the world, timing the rings and the pulse all arrive as parameters.
      expect(body).toMatch(/floor/)
    }
  }
  // Two shaders built one after the other both carry the function with their own uniforms.
  const a = shader(() => vec3(wakeStir(positionWorld)), T.WGSLNodeBuilder)
  const b = shader(() => vec3(wakeStir(positionWorld).add(1)), T.WGSLNodeBuilder)
  for (const code of [a, b]) expect(code).toMatch(/wakeTermRing7\( [^)]*nodeUniform/)
})
