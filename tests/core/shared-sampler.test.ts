/**
 * Reading a texture through another's sampler (src/core/sharedSampler.ts, #1262).
 *
 * The bugs this catches: the lit ground asks for more than the 16 samplers a device guarantees and
 * is not drawn (#1262, #926); or, to save one, the weather map or the lava field turns from smooth
 * to square cells, in this shader or in another that reads the same texture.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { float, texture, uv } from 'three/tsl'
import { sameSampling, sampleThrough } from '../../src/core/sharedSampler'
import { bankHistoryTexture } from '../../src/world/terrain/lavaBanks'
import { getLandShadowMap } from '../../src/world/weather/terrainShade'
import { neutralWeatherTexture } from '../../src/world/weather/weatherMap'
import { shaderScopeErrors } from '../lib/shaderScope'

function field(name: string, wrap: T.Wrapping = T.RepeatWrapping): T.DataTexture {
  const t = new T.DataTexture(new Uint8Array(4), 1, 1)
  t.name = name
  t.wrapS = t.wrapT = wrap
  t.magFilter = t.minFilter = T.LinearFilter
  t.generateMipmaps = false
  return t
}

function arrayField(name: string, wrap: T.Wrapping = T.RepeatWrapping): T.DataArrayTexture {
  const t = new T.DataArrayTexture(new Uint8Array(4 * 3), 1, 1, 3)
  t.name = name
  t.wrapS = t.wrapT = wrap
  t.magFilter = t.minFilter = T.LinearFilter
  t.generateMipmaps = false
  return t
}

type Node = ReturnType<typeof uv>
/** The compiled vertex and fragment shaders of a plane whose colour is `node`. */
function build(
  node: unknown,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder = T.WGSLNodeBuilder,
  f16 = false,
): { vs: string; fs: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const material = new T.MeshBasicNodeMaterial()
  material.colorNode = node as typeof material.colorNode
  const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), material)
  const scene = new T.Scene()
  scene.add(mesh)
  const b = new Builder(mesh, renderer) as unknown as {
    scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; vertexShader: string; fragmentShader: string
  }
  b.scene = scene
  b.camera = new T.PerspectiveCamera()
  b.lightsNode = new T.LightsNode().setLights([])
  b.build()
  material.dispose()
  mesh.geometry.dispose()
  return { vs: b.vertexShader, fs: b.fragmentShader }
}

const count = (code: string, re: RegExp): number => (code.match(re) ?? []).length
const SAMPLERS = /\bvar\s+\w+\s*:\s*sampler(?:_comparison)?\b/g
const TEXTURES = /\bvar\s+\w+\s*:\s*texture_/g

describe('a texture read through another\'s sampler (#1262)', () => {
  const lender = texture(field('lender'))
  const map = texture(field('map'))
  const mapArray = texture(arrayField('mapArray'))
  const both = (at: Node) => sampleThrough(map, lender, at).add(lender.sample(at).level(float(0)))
  const bothArray = (at: Node) => sampleThrough(mapArray, lender, at, 1).add(lender.sample(at).level(float(0)))

  it.each([['wgsl-f32', false], ['wgsl-f16', true]] as const)(
    'binds two textures and one sampler for 2D and 2D-array on %s, still filtered by the device',
    (_label, f16) => {
      const twoD = build(both(uv()), T.WGSLNodeBuilder, f16)
      expect(shaderScopeErrors(twoD.vs, twoD.fs, 'wgsl')).toEqual([])
      expect([count(twoD.fs, TEXTURES), count(twoD.fs, SAMPLERS)]).toEqual([2, 1])
      expect(twoD.fs).not.toContain('textureLoad')
      expect(twoD.fs).toMatch(/sharedRead\(\s*nodeUniform\d+,\s*nodeUniform\d+_sampler,/)

      const arr = build(bothArray(uv()), T.WGSLNodeBuilder, f16)
      expect(shaderScopeErrors(arr.vs, arr.fs, 'wgsl')).toEqual([])
      expect([count(arr.fs, TEXTURES), count(arr.fs, SAMPLERS)]).toEqual([2, 1])
      expect(arr.fs).not.toContain('textureLoad')
      expect(arr.fs).toMatch(/sharedReadLayer\(\s*nodeUniform\d+,\s*nodeUniform\d+_sampler,/)
    },
  )

  it('leaves the texture its own sampler in every other shader', () => {
    build(both(uv()))
    const { fs } = build(map.sample(uv()).level(float(0)))
    expect(count(fs, SAMPLERS)).toBe(1)
    expect(fs).not.toContain('textureLoad')
  })

  it('keeps its own sampler where the two wrap differently', () => {
    const clamped = texture(field('clamped', T.ClampToEdgeWrapping))
    const { fs } = build(sampleThrough(clamped, lender, uv()).add(lender.sample(uv()).level(float(0))))
    expect(count(fs, SAMPLERS)).toBe(2)
    expect(fs).not.toContain('sharedRead')
  })

  it('reads as usual on WebGL 2, where a texture and its sampler are one', () => {
    const { fs } = build(both(uv()), T.GLSLNodeBuilder)
    expect(count(fs, /uniform\s+(?:\w+\s+)?sampler2D/g)).toBe(2)
    expect(fs).not.toContain('sharedRead')
  })

  it('matches the live sampling rules of the terrain shade, lava bank, and weather maps', () => {
    const land = getLandShadowMap()
    expect(sameSampling(bankHistoryTexture(), land)).toBe(true)
    expect(sameSampling(neutralWeatherTexture(), land)).toBe(true)
  })
})
