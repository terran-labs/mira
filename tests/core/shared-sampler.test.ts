/**
 * Reading a texture through another's sampler (src/core/sharedSampler.ts).
 *
 * The bugs this catches: the lit ground asks for more than the 16 samplers a device has and is not drawn (#926); or,
 * to save one, the weather map or the lava field turns from smooth to square cells, in this shader or in another
 * that reads the same texture.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, texture, uv } from 'three/tsl'
import { sampleThrough } from '../../src/core/sharedSampler'

function field(name: string, wrap: T.Wrapping = T.RepeatWrapping): T.DataTexture {
  const t = new T.DataTexture(new Uint8Array(4), 1, 1)
  t.name = name; t.wrapS = t.wrapT = wrap; t.magFilter = t.minFilter = T.LinearFilter; t.generateMipmaps = false
  return t
}

type Node = ReturnType<typeof uv>
/** The fragment shader of a plane whose colour is `node`. */
function fragment(node: unknown, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder = T.WGSLNodeBuilder): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined }); Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const material = new T.MeshBasicNodeMaterial(); material.colorNode = node as typeof material.colorNode
  const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), material), scene = new T.Scene(); scene.add(mesh)
  const b = new Builder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
  b.scene = scene; b.camera = new T.PerspectiveCamera(); b.lightsNode = new T.LightsNode().setLights([])
  b.build()
  return b.fragmentShader
}
const count = (code: string, re: RegExp): number => (code.match(re) ?? []).length
const SAMPLERS = /var\s+\w+\s*:\s*sampler/g, TEXTURES = /var\s+\w+\s*:\s*texture_/g

describe('a texture read through another\'s sampler', () => {
  const lender = texture(field('lender')), map = texture(field('map'))
  const both = (at: Node) => sampleThrough(map, lender, at).add(lender.sample(at).level(float(0)))

  it('binds two textures and one sampler, and is still filtered by the device', () => {
    const code = fragment(both(uv()))
    expect([count(code, TEXTURES), count(code, SAMPLERS)]).toEqual([2, 1])
    expect(code).not.toContain('textureLoad')
    expect(code).toMatch(/sharedRead\( nodeUniform\d+, nodeUniform\d+_sampler,/)
  })

  it('leaves the texture its own sampler in every other shader', () => {
    fragment(both(uv()))
    const code = fragment(map.sample(uv()).level(float(0)))
    expect(count(code, SAMPLERS)).toBe(1)
    expect(code).not.toContain('textureLoad')
  })

  it('keeps its own sampler where the two wrap differently', () => {
    const clamped = texture(field('clamped', T.ClampToEdgeWrapping))
    const code = fragment(sampleThrough(clamped, lender, uv()).add(lender.sample(uv()).level(float(0))))
    expect(count(code, SAMPLERS)).toBe(2)
    expect(code).not.toContain('sharedRead')
  })

  it('reads as usual on WebGL 2, where a texture and its sampler are one', () => {
    const code = fragment(both(uv()), T.GLSLNodeBuilder)
    expect(count(code, /uniform\s+(?:\w+\s+)?sampler2D/g)).toBe(2)
    expect(code).not.toContain('sharedRead')
  })
})
