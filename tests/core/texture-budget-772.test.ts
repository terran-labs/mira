/**
 * #772: the lit ground never needs more sampled textures per fragment shader than the device has.
 *
 * The bug this catches: on a device held to WebGPU's default of 16, the ground at desktop Ultra on a
 * lava world sampled 17, its pipeline failed validation and the player saw no ground at all. A
 * failure here means some ground variant would vanish on some device.
 *
 * Every ground variant (the clipmap ring and the chunked mesh, every biome look with lava banks,
 * roads and ground-cover shade on, every level on desktop and phone) is built in the real lit scene
 * (createEnvironment: the sun's cascades as compiled for the grant, cloud shadows, the sky light).
 * The offline build cannot see what only a live renderer binds, so LIVE_ONLY_TEXTURES (derived in
 * core/textureBudget.ts from a live bind group layout of the same variant) is added to it. Then:
 *
 *  - beside its cascades, no variant needs more than GROUND_TEXTURES_BESIDE_CASCADES, so a new
 *    texture anywhere fails here until the budget is measured again;
 *  - with the cascades it compiled, every variant fits each grant (16, what Game asks for, and an
 *    adapter's maximum), so a sun that ignores the budget fails here too;
 *  - no variant binds more than 16 samplers, whatever the grant: Fire at desktop Ultra once asked for 17 and
 *    had no ground (#926). A failure names each texture that brings one;
 *  - the budget never leaves a level whose single cascade still would not fit.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { presetCell, presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, LIVE_ONLY_SAMPLERS, LIVE_ONLY_TEXTURES, MAX_SUN_CASCADES, SAMPLERS_PER_SHADER,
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

/** The fragment shader's sampled texture declarations for `mesh` lit by every light in `scene`, and the textures that bring a sampler. */
function fragmentTextures(mesh: T.Mesh, scene: T.Scene, camera: T.Camera): { kinds: string[]; samplers: string[] } {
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
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string; bindings: { fragment: Record<string, { name: string; isSampler?: boolean; texture?: T.Texture }[]> } }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    const samplers = Object.values(b.bindings.fragment).flat().filter(x => x.isSampler)
      .map(x => { const img = x.texture?.image as { width?: number; height?: number } | undefined; return x.texture?.name || `no name (${x.name}, ${img?.width}x${img?.height})` })
    expect(samplers, 'the names are the shader\'s own samplers').toHaveLength([...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*sampler/g)].length)
    return { kinds: [...b.fragmentShader.matchAll(/var\s+\w+\s*:\s*(texture_[\w<>, ]+)/g)].map(m => m[1]), samplers }
  } finally { scene.remove(mesh) }
}

/** A ground-cover shade that samples one texture, as GroundCover's coverage shade does (groundcover.ts). */
const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
const coverShade = (at: GroundNode, col: GroundNode): GroundNode => col.mul(texture(coverage, at.xz).r)

const LOOKS: readonly { look: number; ascent?: boolean; relief?: number; label: string }[] = [
  { look: 0, label: 'look 0' },
  { look: 1, label: 'look 1' },
  { look: 2, label: 'look 2' },
  // #796: Alpine rev-1 KTX2 PBR (relief 4) with lava banks latched from an earlier volcanic world.
  { look: 2, ascent: true, relief: 4, label: 'look 2 alpine-pbr' },
  { look: 3, label: 'look 3' },
  { look: 4, label: 'look 4' },
  { look: 5, label: 'look 5' },
  { look: 6, label: 'look 6' },
  { look: 7, label: 'look 7' },
  { look: 8, label: 'look 8' },
  { look: 9, label: 'look 9' },
]

function groundVariants(prof: 1 | 2, level: QualityLevel) {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  // presetFor resolves a level's default cells; presetCell leaves them undefined, which kept the last level's value.
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const out: { tag: string; beside: number; depth: number; samplers: string[] }[] = []
  try {
    for (const spec of LOOKS) for (const kind of ['clipmap', 'mesh'] as const) {
      const { look, ascent = false, relief = 0, label } = spec
      const field = new ClipmapField(); field.setMicroGain(level >= 4 ? 1 : 0)
      const ground = kind === 'clipmap' ? createTerrainMaterial(field.nodes()) : createTerrainMaterial()
      // Latch lava banks via a volcanic world first so non-lava variants prove they never leak bankMap (#796).
      ground.setLook(0, true, true, 1e6)
      ground.setLavaBanks()
      ground.setLook(look, look === 0, look === 0, look === 2 || look === 4 ? 50 : 1e6, false, ascent, relief)
      ground.setRoads([], 2048, [{ x: 0, z: 0 }])
      ground.setCoverShade(coverShade)
      const geo = new T.PlaneGeometry(4, 4, 2, 2)
      const n = geo.getAttribute('position').count
      geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
      geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
      const { kinds: t, samplers } = fragmentTextures(new T.Mesh(geo, ground.material), scene, camera)
      out.push({ tag: `${prof === 2 ? 'desktop' : 'phone'} level ${level} ${label} ${kind}`, beside: t.filter(x => !x.startsWith('texture_depth')).length, depth: t.filter(x => x.startsWith('texture_depth')).length, samplers })
      ground.dispose(); geo.dispose()
    }
  } finally { env.dispose?.() }
  return out
}

/** What to do about it, for whoever added the texture. */
const tooManySamplers = (v: { tag: string; samplers: string[] }): string =>
  `${v.tag} binds ${v.samplers.length + LIVE_ONLY_SAMPLERS} samplers: ${v.samplers.join(', ')}, and ${LIVE_ONLY_SAMPLERS} that only a running game binds. `
  + `A shader may have ${SAMPLERS_PER_SHADER}, and above that no ground is drawn. Read the new texture through a sampler that is already there (sampleThrough, core/sharedSampler.ts)`

describe('ground sampled textures (#772)', () => {
  it('asks the device for what the ground needs, never more than the adapter reports', () => {
    expect(sampledTexturesToRequest(48)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(GROUND_SAMPLED_TEXTURES)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES + 1)).toBe(BASELINE_SAMPLED_TEXTURES + 1)
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES)).toBeUndefined()
    expect(sampledTexturesToRequest(undefined)).toBeUndefined()
    expect(sampledTexturesToRequest(48, true)).toBeUndefined()
    expect(LIVE_ONLY_TEXTURES).toBeLessThan(GROUND_TEXTURES_BESIDE_CASCADES)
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

  it('fits every ground variant on every level within what the device grants: 16, asked for, or more', () => {
    for (const limit of [BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, 48]) {
      grant(limit)
      for (const prof of [2, 1] as const) for (const level of [1, 2, 3, 4, 5] as QualityLevel[]) {
        const profile = prof === 2 ? 'desktop' : 'mobile'
        const shadowQuality = Number(presetCell('gfx.shadowQuality', level, profile) ?? 0)
        if (shadowQuality > 0) {
          // The floor of one cascade never ships as a ground that cannot be drawn.
          const levelCascades = SUN_SHADOW_LEVELS[profile][shadowQuality][0]
          expect(GROUND_TEXTURES_BESIDE_CASCADES + sunCascadesWithin(levelCascades, limit), `${profile} level ${level}: budget within ${limit}`).toBeLessThanOrEqual(limit)
        }
        for (const v of groundVariants(prof, level)) {
          const beside = v.beside + LIVE_ONLY_TEXTURES
          expect(beside, `${v.tag}: textures beside the cascades`).toBeLessThanOrEqual(GROUND_TEXTURES_BESIDE_CASCADES)
          expect(beside + v.depth, `${v.tag}: with its ${v.depth} cascades, granted ${limit}`).toBeLessThanOrEqual(limit)
          expect(v.samplers.length + LIVE_ONLY_SAMPLERS, tooManySamplers(v)).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)
        }
      }
    }
  }, 180_000) // About 20 s on a quiet machine: one real lit-scene shader build per variant (3 grants, 10 level and profile pairs, 10 looks, 2 ground kinds).
})
