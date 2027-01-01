/**
 * #772 & #1262: the lit ground never needs more sampled textures or samplers per fragment shader
 * than the device grants.
 *
 * The bugs this catches:
 *  - #772: on a device held to WebGPU's default of 16 sampled textures, desktop Ultra on a lava
 *    world sampled 17, failed pipeline validation, and drew no ground at all.
 *  - #1262: samplers are a separate hard per-stage limit of 16 on every device (a Pixel 11 Pro
 *    offers 48 textures but only 16 samplers). Three.js gives every filtered texture its own
 *    sampler, so desktop Ultra on Volcanic stood at 16 of 16 samplers; any extra texture pushed
 *    the fragment stage to 17 samplers and silently erased the ground while texture-only checks
 *    stayed green.
 *
 * Every ground variant (clipmap ring and chunked mesh, every biome look 0..9 plus Alpine KTX2 PBR,
 * with lava banks, roads, and ground-cover shade on, every quality level on desktop and phone,
 * across both f32 and f16 shader tiers) is compiled in the real lit scene (createEnvironment: the
 * sun's cascades as compiled for the grant, cloud shadows, the sky light). Offline builds omit the
 * 4 live-only renderer bindings (plant-puddle/AO pass, DFG LUT, env cube, sky irradiance), so
 * LIVE_ONLY_TEXTURES / LIVE_ONLY_SAMPLERS (4) is added to each count. Then:
 *
 *  - beside its cascades, no variant needs more than GROUND_TEXTURES_BESIDE_CASCADES;
 *  - with the cascades it compiled, every variant fits each texture grant (16, asked-for, 48);
 *  - no variant binds more than SAMPLERS_PER_SHADER (16) samplers (filtering + comparison), on
 *    either f32 or f16, cross-checked against both WGSL declarations and Three.js binding objects;
 *  - Lava bank fields and Weather map share Terrain shade height's sampler, keeping Volcanic Ultra
 *    with sampler headroom below 16;
 *  - Fire wears its ground photographs on a phone that grants only 16 textures, with nothing to
 *    spare. A failure names every texture in the shader, so the one too many can be found (#926);
 *  - the budget never leaves a level whose single cascade still would not fit.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { texture } from 'three/tsl'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { presetCell, presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import {
  BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES, GROUND_TEXTURES_BESIDE_CASCADES, LAVA_PACK_TEXTURES_BESIDE_CASCADES,
  LIVE_ONLY_SAMPLERS, LIVE_ONLY_TEXTURES, MAX_SUN_CASCADES, MAX_SUN_CASCADES_HANDHELD, SAMPLERS_PER_SHADER,
  grantedSampledTextures, lavaPackFits, noteGrantedSampledTextures, sampledTexturesToRequest, sunCascadesWithin,
} from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { type GroundNode, createTerrainMaterial } from '../../src/world/terrain/material'
import { SUN_SHADOW_LEVELS, createEnvironment } from '../../src/world/Environment'
import type { DeviceClass } from '../../shared/device'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { shaderScopeErrors } from '../lib/shaderScope'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved); grant(BASELINE_SAMPLED_TEXTURES) })

/** Stand in for a started WebGPU renderer that was granted `limit`. */
function grant(limit: number, on: DeviceClass = 'desktop'): void {
  noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: limit } } } }, false, on)
}

type FragBinding = { name: string; isSampler?: boolean; isSampledTexture?: boolean; texture?: T.Texture }
interface FragmentAudit {
  kinds: string[]
  samplers: string[]
  textures: string[]
  vs: string
  fs: string
}

const WGSL_TEXTURE_RE = /\bvar\s+\w+\s*:\s*(texture_[\w<>, ]+)/g
const WGSL_SAMPLER_RE = /\bvar\s+\w+\s*:\s*(sampler(?:_comparison)?)\b/g

function bindingLabel(b: FragBinding): string {
  const img = b.texture?.image as { width?: number; height?: number } | undefined
  return b.texture?.name || `no name (${b.name}, ${img?.width}x${img?.height})`
}

/**
 * Compile `mesh` lit by every light in `scene` with `WGSLNodeBuilder` (at f32 or f16) and count
 * every fragment sampled texture and sampler, cross-checking Three.js binding objects against the
 * emitted WGSL declarations (`var ... : texture_*` and `var ... : sampler(_comparison)?`).
 */
function fragmentBindings(mesh: T.Mesh, scene: T.Scene, camera: T.Camera, f16 = false, textureCompare = true): FragmentAudit {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  // Match WebGPUBackend's real Compatibility.TEXTURE_COMPARE: true on desktop (emitting one
  // sampler_comparison per shadow cascade), false on Android mobile. Stubbing this to false on
  // desktop hides 4 real comparison samplers on Desktop Ultra (#1262).
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => textureCompare
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: unknown
      build(): void
      vertexShader: string
      fragmentShader: string
      bindings: { fragment: Record<string, FragBinding[]> }
    }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    const fragBindings = Object.values(b.bindings.fragment).flat()
    // Three's SampledTexture extends Sampler (setting both isSampler and isSampledTexture),
    // so real WGSL sampler bindings are strictly isSampler && !isSampledTexture.
    const samplerBindings = fragBindings.filter(x => x.isSampler && !x.isSampledTexture)
    const textureBindings = fragBindings.filter(x => x.isSampledTexture)
    const wgslTextures = [...b.fragmentShader.matchAll(WGSL_TEXTURE_RE)].map(m => m[1])
    const wgslSamplers = [...b.fragmentShader.matchAll(WGSL_SAMPLER_RE)].map(m => m[1])
    expect(samplerBindings, 'binding list matches WGSL sampler + sampler_comparison declarations').toHaveLength(wgslSamplers.length)
    expect(textureBindings, 'binding list matches WGSL texture_* declarations').toHaveLength(wgslTextures.length)
    return {
      kinds: wgslTextures,
      samplers: samplerBindings.map(bindingLabel),
      textures: textureBindings.map(bindingLabel),
      vs: b.vertexShader,
      fs: b.fragmentShader,
    }
  } finally { scene.remove(mesh) }
}

/**
 * A ground-cover shade that samples one LinearFilter texture, as GroundCover's coverage map does
 * (groundcover.ts). LinearFilter is essential so WGSLNodeBuilder emits a real sampler for it just
 * as live play does; the 4 live-only bindings (including plant puddles and sky IBL) are accounted
 * for by LIVE_ONLY_TEXTURES / LIVE_ONLY_SAMPLERS.
 */
const coverage = new T.DataTexture(new Uint8Array(4), 1, 1)
coverage.name = 'Ground cover shade'
coverage.wrapS = coverage.wrapT = T.RepeatWrapping
coverage.magFilter = coverage.minFilter = T.LinearFilter
coverage.generateMipmaps = false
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

interface VariantAudit {
  tag: string
  label: string
  look: number
  /** Whether it reads a ground pack (#926). */
  photographs: boolean
  kind: 'clipmap' | 'mesh'
  beside: number
  depth: number
  samplers: string[]
  textures: string[]
  vs: string
  fs: string
}

function groundVariants(prof: 1 | 2, level: QualityLevel, f16 = false, looks = LOOKS): VariantAudit[] {
  params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
  // presetFor resolves a level's default cells; presetCell leaves them undefined, which kept the last level's value.
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  const out: VariantAudit[] = []
  try {
    for (const spec of looks) for (const kind of ['clipmap', 'mesh'] as const) {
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
      const audit = fragmentBindings(new T.Mesh(geo, ground.material), scene, camera, f16, prof === 2)
      out.push({
        tag: `${prof === 2 ? 'desktop' : 'phone'} level ${level} ${f16 ? 'f16' : 'f32'} ${label} ${kind}`,
        label,
        look,
        photographs: audit.textures.some(x => x.startsWith('Ground photographs')),
        kind,
        beside: audit.kinds.filter(x => !x.startsWith('texture_depth')).length,
        depth: audit.kinds.filter(x => x.startsWith('texture_depth')).length,
        samplers: audit.samplers,
        textures: audit.textures,
        vs: audit.vs,
        fs: audit.fs,
      })
      ground.dispose(); geo.dispose()
    }
  } finally { env.dispose?.() }
  return out
}

/** What to do about it, for whoever added the texture. */
const tooManySamplers = (v: { tag: string; samplers: string[] }): string =>
  `${v.tag} binds ${v.samplers.length + LIVE_ONLY_SAMPLERS} samplers: ${v.samplers.join(', ')}, and ${LIVE_ONLY_SAMPLERS} that only a running game binds. `
  + `A shader may have ${SAMPLERS_PER_SHADER}, and above that no ground is drawn (#1262). Read the new texture through a sampler that is already there (sampleThrough, core/sharedSampler.ts)`

/** Why a count failed, for whoever added the texture: what this ground already reads, and that Fire has no room on a phone. */
const why = (v: { tag: string; textures: string[] }, on: DeviceClass, limit: number): string =>
  `${v.tag} on a ${on} granted ${limit} binds ${v.textures.length + LIVE_ONLY_TEXTURES} textures: ${v.textures.join(', ')}, and ${LIVE_ONLY_TEXTURES} that only a running game binds (LIVE_ONLY_TEXTURES, core/textureBudget.ts). `
  + 'Over the limit no ground is drawn. A phone is only sure to grant 16, and Fire\'s ground with its photographs fills all of them: there is no slack. Put new data into a texture the ground already reads, or take one out'

describe('ground sampled textures and samplers (#772, #1262)', () => {
  it('asks the device for what the ground needs, never more than the adapter reports', () => {
    expect(sampledTexturesToRequest(48)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(GROUND_SAMPLED_TEXTURES)).toBe(GROUND_SAMPLED_TEXTURES)
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES + 1)).toBe(BASELINE_SAMPLED_TEXTURES + 1)
    // Asking for more than an adapter reports fails device creation, so no reported limit may be exceeded (#926).
    for (let reported = 1; reported <= 64; reported++) expect(sampledTexturesToRequest(reported) ?? 0, `adapter reports ${reported}`).toBeLessThanOrEqual(reported)
    // A lava world lays its ground pack only on a grant of everything it needs: 16 and 17 are too few.
    expect([16, 17, 18].map(limit => lavaPackFits(limit, 'desktop'))).toEqual([false, false, true])
    // A phone's or tablet's levels compile two cascades, so 16 is enough there.
    for (const on of ['phone', 'tablet'] as const) expect([15, 16, 17, 18].map(limit => lavaPackFits(limit, on))).toEqual([false, true, true, true])
    expect(sampledTexturesToRequest(BASELINE_SAMPLED_TEXTURES)).toBeUndefined()
    expect(sampledTexturesToRequest(undefined)).toBeUndefined()
    expect(sampledTexturesToRequest(48, true)).toBeUndefined()
    expect(LIVE_ONLY_TEXTURES).toBeLessThan(GROUND_TEXTURES_BESIDE_CASCADES)
    expect(SAMPLERS_PER_SHADER).toBe(16)
    const most = Math.max(...Object.values(SUN_SHADOW_LEVELS).flatMap(t => Object.values(t).map(([c]) => c)))
    expect(MAX_SUN_CASCADES).toBe(most)
    // The two a phone or tablet is counted at are the most any of its own levels asks for. A third would leave Fire without ground.
    const handheld = ([0, 1, 2, 3, 4, 5] as QualityLevel[]).map(level => SUN_SHADOW_LEVELS.mobile[Number(presetCell('gfx.shadowQuality', level, 'mobile') ?? 0)]?.[0] ?? 0)
    expect(Math.max(...handheld)).toBe(MAX_SUN_CASCADES_HANDHELD)
    // Whatever is asked for by hand, a phone with room for the photographs keeps that room.
    for (const on of ['phone', 'tablet'] as const) for (const limit of [16, 17, 18, 48]) for (const asked of [1, 2, 3, 4])
      expect(LAVA_PACK_TEXTURES_BESIDE_CASCADES + sunCascadesWithin(asked, limit, on), `${on} granted ${limit}, ${asked} cascades asked`).toBeLessThanOrEqual(limit)
  })

  it('reads the limit the renderer was granted: WebGPU device, WebGL 2 texture units, ?textures=16', () => {
    grant(48); expect(grantedSampledTextures()).toBe(48)
    noteGrantedSampledTextures({ backend: { gl: { MAX_TEXTURE_IMAGE_UNITS: 0x8872, getParameter: () => 16 } } })
    expect(grantedSampledTextures()).toBe(16)
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: 48 } } } }, true)
    expect(grantedSampledTextures()).toBe(BASELINE_SAMPLED_TEXTURES)
  })

  it('fits every ground variant on every level within texture and 16-sampler limits: 16, asked for, or more', () => {
    // A grant decides two things: the cascades that fit, and whether Fire's photographs do. Where both are as on a smaller
    // grant the shaders are too, and they have already passed the stricter limit: they are not built again.
    const built = new Set<string>()
    for (const limit of [BASELINE_SAMPLED_TEXTURES, BASELINE_SAMPLED_TEXTURES + 1, GROUND_SAMPLED_TEXTURES, 48]) {
      for (const prof of [2, 1] as const) for (const level of [1, 2, 3, 4, 5] as QualityLevel[]) {
        const profile = prof === 2 ? 'desktop' : 'mobile', on = prof === 2 ? 'desktop' : 'phone'
        grant(limit, on)
        const shadowQuality = Number(presetCell('gfx.shadowQuality', level, profile) ?? 0)
        const levelCascades = shadowQuality > 0 ? SUN_SHADOW_LEVELS[profile][shadowQuality][0] : 0
        if (shadowQuality > 0) {
          // The floor of one cascade never ships as a ground that cannot be drawn.
          expect(GROUND_TEXTURES_BESIDE_CASCADES + sunCascadesWithin(levelCascades, limit), `${profile} level ${level}: budget within ${limit}`).toBeLessThanOrEqual(limit)
        }
        const same = `${profile} ${level}: ${levelCascades && sunCascadesWithin(levelCascades, limit)} cascades, photographs ${lavaPackFits(limit)}`
        if (built.has(same)) continue
        built.add(same)
        for (const v of groundVariants(prof, level)) {
          const beside = v.beside + LIVE_ONLY_TEXTURES
          // Look 0 reads the lava field: with a ground pack on top it needs one more, and only where that fits (#926).
          const most = v.look === 0 && lavaPackFits(limit) ? LAVA_PACK_TEXTURES_BESIDE_CASCADES : GROUND_TEXTURES_BESIDE_CASCADES
          if (v.look === 0) expect(v.photographs, `${v.tag}, granted ${limit}: Fire wears its photographs where they fit`).toBe(on === 'phone' || limit >= GROUND_SAMPLED_TEXTURES)
          expect(beside, why(v, on, limit)).toBeLessThanOrEqual(most)
          expect(beside + v.depth, why(v, on, limit)).toBeLessThanOrEqual(limit)
          expect(v.samplers.length + LIVE_ONLY_SAMPLERS, tooManySamplers(v)).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)
        }
      }
    }
  }, 180_000) // The slow one: a real lit-scene shader build for each variant (10 level and profile pairs, 11 looks, 2 ground kinds, and the grants that change something).

  it('takes the photographs off Fire before anything breaks, and only then (#926)', () => {
    // The bug this catches: a computer short of one texture draws no ground on Fire, or loses the photographs it had room for.
    const fire = LOOKS.filter(x => x.look === 0)
    let withPhotographs = 0
    for (const limit of [GROUND_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES - 1, BASELINE_SAMPLED_TEXTURES]) {
      grant(limit, 'desktop')
      for (const v of groundVariants(2, 5, false, fire)) {
        const total = v.beside + LIVE_ONLY_TEXTURES + v.depth
        expect(total, why(v, 'desktop', limit)).toBeLessThanOrEqual(limit)
        expect(v.samplers.length + LIVE_ONLY_SAMPLERS, tooManySamplers(v)).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)
        expect(v.photographs, `${v.tag}: photographs on a computer granted ${limit}`).toBe(limit >= GROUND_SAMPLED_TEXTURES)
        if (v.photographs) withPhotographs = Math.max(withPhotographs, total)
      }
    }
    // One texture fewer really is too few for them at Ultra, so nobody loses the photographs for nothing.
    expect(withPhotographs, 'textures Fire needs with its photographs at Ultra').toBe(GROUND_SAMPLED_TEXTURES)
  }, 60_000)

  it('keeps a ground on a phone granted 16 when the desktop profile is forced on it (#926)', () => {
    // The bug this catches: a limit judged by the chosen profile gives that phone three cascades beside Fire's photographs, 17 in all.
    grant(BASELINE_SAMPLED_TEXTURES, 'phone')
    for (const v of groundVariants(2, 5)) {
      if (v.look === 0) expect(v.photographs, `${v.tag}: Fire keeps its photographs`).toBe(true)
      expect(v.beside + LIVE_ONLY_TEXTURES + v.depth, why(v, 'phone', BASELINE_SAMPLED_TEXTURES)).toBeLessThanOrEqual(BASELINE_SAMPLED_TEXTURES)
      expect(v.samplers.length + LIVE_ONLY_SAMPLERS, tooManySamplers(v)).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)
    }
  }, 60_000)

  it('holds every biome at Ultra within texture and 16-sampler limits on both f32 and f16, sharing hill-shade samplers (#1262)', () => {
    for (const limit of [BASELINE_SAMPLED_TEXTURES, GROUND_SAMPLED_TEXTURES]) {
      grant(limit)
      for (const f16 of [false, true]) {
        for (const prof of [2, 1] as const) {
          for (const v of groundVariants(prof, 5, f16)) {
            const beside = v.beside + LIVE_ONLY_TEXTURES
            const totalTex = beside + v.depth
            const totalSamplers = v.samplers.length + LIVE_ONLY_SAMPLERS
            expect(shaderScopeErrors(v.vs, v.fs, 'wgsl'), `${v.tag}: WGSL scope errors`).toEqual([])
            expect(beside, `${v.tag}: textures beside cascades`).toBeLessThanOrEqual(v.look === 0 && v.photographs ? LAVA_PACK_TEXTURES_BESIDE_CASCADES : GROUND_TEXTURES_BESIDE_CASCADES)
            expect(totalTex, `${v.tag}: total textures within ${limit}`).toBeLessThanOrEqual(limit)
            expect(totalSamplers, tooManySamplers(v)).toBeLessThanOrEqual(SAMPLERS_PER_SHADER)

            // On desktop Ultra (4 cascades), Lava bank fields and Weather map must read through Terrain shade's sampler,
            // and all 4 shadow cascades must emit real sampler_comparison bindings matching desktop WebGPU.
            if (prof === 2 && limit === GROUND_SAMPLED_TEXTURES && v.kind === 'clipmap') {
              const comparisonSamplers = [...v.fs.matchAll(/\bvar\s+\w+\s*:\s*sampler_comparison\b/g)].length
              expect(comparisonSamplers, `${v.tag}: 4 cascade comparison samplers counted`).toBe(v.depth)
              if (['look 0', 'look 2 alpine-pbr', 'look 3', 'look 4'].includes(v.label)) {
                console.log(`[budget-1262] ${v.tag}: textures=${totalTex} (beside=${beside}, depth=${v.depth}), samplers=${totalSamplers} (${comparisonSamplers} comparison) [${v.samplers.join(', ')}]`)
              }
              expect(v.textures, `${v.tag}: Weather map texture bound`).toContain('Weather map, even')
              expect(v.samplers, `${v.tag}: Weather map shares hill-shade sampler`).not.toContain('Weather map, even')
              if (v.label === 'look 0') {
                expect(v.textures, `${v.tag}: Lava bank texture bound`).toContain('Lava bank stand-in')
                expect(v.samplers, `${v.tag}: Lava bank shares hill-shade sampler`).not.toContain('Lava bank stand-in')
                // Keeps a sampler of headroom below 16 on Volcanic Desktop Ultra, its photographs included (#926), so one more texture cannot erase the ground.
                expect(totalSamplers, `${v.tag}: Volcanic Ultra sampler headroom (${v.samplers.join(', ')})`).toBeLessThanOrEqual(SAMPLERS_PER_SHADER - 1)
              }
              if (v.label === 'look 2 alpine-pbr') {
                // Keeps >= 1 sampler of headroom below 16 on Alpine PBR Desktop Ultra.
                expect(totalSamplers, `${v.tag}: Alpine PBR Ultra sampler headroom (${v.samplers.join(', ')})`).toBeLessThanOrEqual(SAMPLERS_PER_SHADER - 1)
              }
            }
          }
        }
      }
    }
  }, 120_000)
})
