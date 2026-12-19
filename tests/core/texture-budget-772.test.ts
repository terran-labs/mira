/**
 * #772: the lit ground never needs more sampled textures per fragment shader than the device has.
 *
 * The bug this catches: on a device held to WebGPU's default of 16, the ground at desktop Ultra on a
 * lava world sampled 17, its pipeline failed validation and the player saw no ground at all. A
 * failure here means some ground variant would vanish on some device.
 *
 * Two parts, because an offline shader build cannot see every texture a running renderer binds:
 *
 *  - The ground's own textures. Every ground variant (the clipmap ring and the chunked mesh, every
 *    biome look with lava banks, roads and ground-cover shade on, each level on desktop and phone) is
 *    built in the real lit scene (createEnvironment), beside a plain lit surface; what the ground
 *    binds beyond the plain surface is its own, and must stay within GROUND_OWN_TEXTURES. Adding a
 *    ground texture fails here until the budget is measured again.
 *  - The cascades. The variant compiles exactly the cascades the budget allows for what the device
 *    granted, and with the measured textures beside them that fits the grant, asked or held to 16.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { PRESET_IDS, presetCell, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, GROUND_OWN_TEXTURES, GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, MAX_SUN_CASCADES,
  grantedSampledTextures, noteGrantedSampledTextures, sampledTexturesToRequest, sunCascadesWithin,
} from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { type GroundNode, createTerrainMaterial } from '../../src/world/terrain/material'
import { SUN_SHADOW_LEVELS, createEnvironment } from '../../src/world/Environment'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved); grant(BASELINE_SAMPLED_TEXTURES) })

/** Stand in for a started WebGPU renderer that was granted `limit`. */
function grant(limit: number): void {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: limit } } } })
}

/** The fragment shader's sampled texture declarations for `mesh` lit by every light in `scene`. */
function fragmentTextures(mesh: T.Mesh, scene: T.Scene, camera: T.Camera): string[] {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    return [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1])
  } finally { scene.remove(mesh) }
}

/** A ground-cover shade that samples one texture, as GroundCover's coverage shade does (groundcover.ts). */
const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)

const LOOKS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]

function groundVariants(prof: 1 | 2, level: QualityLevel) {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  for (const id of PRESET_IDS) { const v = presetCell(id, level); if (v !== undefined) params.set(id, v) }
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const out: { tag: string; own: number; depth: number }[] = []
  try {
    const plainGeo = new T.PlaneGeometry(4, 4, 2, 2)
    const plain = fragmentTextures(new T.Mesh(plainGeo, new T.MeshStandardNodeMaterial()), scene, camera).length
    plainGeo.dispose()
    for (const look of LOOKS) for (const kind of ['clipmap', 'mesh'] as const) {
      const field = new ClipmapField(); field.setMicroGain(level >= 4 ? 1 : 0)
      const ground = kind === 'clipmap' ? createTerrainMaterial(field.nodes()) : createTerrainMaterial()
      ground.setLook(look, look === 0, look === 0, look === 2 || look === 4 ? 50 : 1e6)
      ground.setLavaBanks()
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      ground.setCoverShade(coverShade)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
      const t = fragmentTextures(new T.Mesh(geo, ground.material), scene, camera)
      out.push({ tag: `${prof === 2 ? 'desktop' : 'phone'} level ${level} look ${look} ${kind}`, own: t.length - plain, depth: t.filter(x => x.startsWith('texture_depth')).length })
      ground.dispose(); geo.dispose()
    }
  } finally { env.dispose?.() }
  return out
}

describe('ground sampled textures (#772)', () => {
  it('asks the device for what the ground needs, never more than the adapter reports', () => {
    expect(sampledTexturesToRequest(48)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(GROUND_SAMPLED_TEXTURES)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES + 1)).toBe(BASELINE_SAMPLED_TEXTURES + 1)
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES)).toBeUndefined()
    expect(sampledTexturesToRequest(undefined)).toBeUndefined()
    expect(sampledTexturesToRequest(48, true)).toBeUndefined()
    expect(GROUND_OWN_TEXTURES).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
    const most = Math.max(...Object.values(SUN_SHADOW_LEVELS).flatMap(t => Object.values(t).map(([c]) => c)))
    expect(MAX_SUN_CASCADES).toBe(most)
  })

  it('reads the limit the renderer was granted: WebGPU device, WebGL 2 texture units, ?textures=16', () => {
    grant(48); expect(grantedSampledTextures()).toBe(48)
    noteGrantedSampledTextures({ backend: { gl: { MAX_TEXTURE_IMAGE_UNITS: 0x8872, getParameter: () => 16 } } })
    expect(grantedSampledTextures()).toBe(16)
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 48 } } } }, true)
    expect(grantedSampledTextures()).toBe(BASELINE_SAMPLED_TEXTURES)
  })

  it('fits every ground variant on every level within what the device grants, asked or held to 16', () => {
    for (const limit of [GROUND_SAMPLED_TEXTURES, BASELINE_SAMPLED_TEXTURES]) {
      grant(limit)
      // Held to 16, only the levels with three or more cascades can be affected; the rest are proved at the asked limit.
      const levels: QualityLevel[] = limit === BASELINE_SAMPLED_TEXTURES ? [4, 5] : [1, 2, 3, 4, 5]
      for (const prof of [2, 1] as const) for (const level of levels) {
        const shadowQuality = Number(presetCell('gfx.shadowQuality', level, prof === 2 ? 'desktop' : 'mobile'))
        const levelCascades = shadowQuality > 0 ? SUN_SHADOW_LEVELS[prof === 2 ? 'desktop' : 'mobile'][shadowQuality][0] : 0
        // What the device is asked for or held to, with the cascades the budget allows: it fits.
        if (shadowQuality > 0) expect(GROUND_TEXTURES_BESIDE_CASCADES + sunCascadesWithin(levelCascades, limit), `${prof} level ${level} with ${limit}`).toBeLessThanOrEqual(limit)
        for (const v of groundVariants(prof, level)) {
          expect(v.own, `${v.tag}: the ground's own textures`).toBeLessThanOrEqual(GROUND_OWN_TEXTURES)
          if (shadowQuality > 0) expect(v.depth, `${v.tag}: compiled cascades with ${limit}`).toBe(sunCascadesWithin(levelCascades, limit))
        }
      }
    }
  }, 120_000) // About 15 s on a quiet machine: one real lit-scene shader build per variant (14 level and profile pairs, 10 looks, 2 ground kinds).
})
