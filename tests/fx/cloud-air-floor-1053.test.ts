/**
 * The low clouds' floor of air glow (issue 1053, post.cloudAir, cloudStrata.ts liftToAir): what must stay true at any
 * setting. A cloud is never darkened by it, one brighter than the air in front of it is left alone, nothing it makes is
 * ever non-finite, and the march it is built into is a shader every browser accepts, with no texture read of its own.
 * Moving it by hand is covered, or the game would freeze in view while the cloud pass is built.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { params } from '../../shared/params'
import { aerialMie, aerialRayleigh } from '../../shared/previewParams'
import { QualityController } from '../../src/core/quality'
import { airCounted, cloudVolumeStrata, liftToAirCpu } from '../../src/fx/post/cloudStrata'
import { postCloudAir } from '../../src/fx/post/params'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { aerialLive, aerialPerspective, updateAerialLive, type AerialAir } from '../../src/world/sky/aerialPerspective'
import { createAtmoState, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { vi.unstubAllGlobals(); params.set(postCloudAir.def.id, postCloudAir.def.default, 'preset'); applyPlanet('volcanic', 1, { source: 'preset' }); aerialLive.on = 0 })

const STRENGTHS = [0, 0.05, 0.25, 0.5, 0.75, 1]
const luma = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

describe('air glow in front of clouds (#1053)', () => {
  it('counts no air at 0, the land\'s own share halfway, all of it at 1, and never less for more', () => {
    for (const [land, whole] of [[0, 0], [0.1, 0.4], [0.4, 0.4], [0.4, 0.1], [0, 2]]) {
      expect(airCounted(land, whole, 0)).toBe(0)
      expect(airCounted(land, whole, 0.5)).toBe(land)
      expect(airCounted(land, whole, 1)).toBeCloseTo(Math.max(land, whole), 12)
      let last = 0
      for (let s = -0.5; s <= 1.5; s += 0.05) {
        const now = airCounted(land, whole, s)
        expect(now).toBeGreaterThanOrEqual(last)
        last = now
      }
    }
  })

  it('never darkens a cloud, leaves a brighter one alone, and stays finite', () => {
    for (const own of [0, 1e-30, 1e-7, 1e-3, 0.2, 1, 50, 6e4]) for (const glow of [0, 1e-30, 1e-4, 0.3, 1, 50, 6e4]) for (const alpha of [0, 1e-3, 0.4, 1]) {
      const by = liftToAirCpu(own, glow, alpha), at = `${own} ${glow} ${alpha}`
      expect(Number.isFinite(by), at).toBe(true)
      expect(by, at).toBeGreaterThanOrEqual(1)
      if (own >= glow * alpha) expect(by, at).toBe(1)
      // Raised to the air's own glow and no further.
      else expect(own * by, at).toBeLessThanOrEqual(glow * alpha * (1 + 1e-12))
    }
  })

  it('holds on every world, from the ground to orbit, by day and by night', () => {
    const cloud = [0.02, 0.03, 0.05]
    for (const { id } of PLANETS) for (const sunY of [-0.4, 0, 0.05, 0.77, 1]) for (const eye of [2, 370, 520, 5000]) {
      applyPlanet(id, 1, { source: 'preset' })
      const sky = currentSkyParams(), atmo = updateAtmoState(createAtmoState(), sky, 770.3, skyAtmoHeight.value, skyAtmoDensity.value, 8)
      const land = updateAerialLive(atmo, sky, sunY, eye, true, aerialRayleigh.value, aerialMie.value, true)
      for (const strength of STRENGTHS) {
        const air: AerialAir = {
          ...land, share: airCounted(land.share, 1, strength),
          tauR: land.tauR.map((v, i) => airCounted(v, atmo.tauR[i] * atmo.air, strength)) as AerialAir['tauR'],
          tauM: land.tauM.map((v, i) => airCounted(v, atmo.tauM[i] * atmo.air, strength)) as AerialAir['tauM'],
        }
        for (const chord of [2, 400, 1500, 9000]) for (const toSun of [-1, 0, 0.999]) {
          const at = `${id} sun ${sunY} eye ${eye} strength ${strength} chord ${chord}`
          const glow = luma(aerialPerspective(air, eye < 380 ? 380 : 470, chord, toSun).light)
          expect(Number.isFinite(glow), at).toBe(true)
          for (const alpha of [0.01, 0.6, 1]) {
            const by = liftToAirCpu(luma(cloud) * alpha, glow, alpha)
            expect(Number.isFinite(by) && by >= 1, at).toBe(true)
          }
        }
      }
    }
  })

  it('is changed behind the settings veil when the change needs a build, on and off alike', async () => {
    const store = { getItem: () => null, setItem() {}, removeItem() {} }, nothing = (): void => {}
    vi.stubGlobal('window', { localStorage: store, sessionStorage: store, devicePixelRatio: 1, addEventListener: nothing, removeEventListener: nothing, dispatchEvent: () => true })
    vi.stubGlobal('document', { hidden: false, addEventListener: nothing, removeEventListener: nothing })
    vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 0, gpu: { requestAdapter: async () => ({ isFallbackAdapter: false, limits: { maxTextureDimension2D: 16384 } }) } })
    vi.stubGlobal('location', { search: '' })
    const quality = new QualityController()
    await quality.initialize()
    let covered = 0
    quality.needsPostWarm = () => true
    quality.preparePostChange = (_label, apply) => { covered++; apply() }
    params.set(postCloudAir.def.id, 1)
    expect(covered).toBe(1)
    params.set(postCloudAir.def.id, 0)
    expect(covered).toBe(2)
    quality.dispose()
  })

  it('builds into the march on every shader path, with no texture read of its own', () => {
    const paths = [['WGSL f16', THREE.WGSLNodeBuilder, true], ['WGSL f32', THREE.WGSLNodeBuilder, false], ['GLSL', THREE.GLSLNodeBuilder, false]] as const
    for (const [name, Builder, f16] of paths) {
      const without = march(Builder, f16, false), floored = march(Builder, f16, true)
      const errors = (s: typeof without): string[] => shaderScopeErrors(s.vertex, s.fragment, name === 'GLSL' ? 'glsl' : 'wgsl')
      expect(floored.fragment, name).not.toBe(without.fragment)
      // The shipped haze's half float helper names a variable `out`, which the check dislikes and browsers take.
      expect(errors(floored), name).toEqual(errors(without))
      expect(reads(floored.fragment), name).toBe(reads(without.fragment))
    }
  })
})

const reads = (src: string): number => (src.match(/\b(textureSampleLevel|textureSample|textureLoad|textureLod|texelFetch|texture)\s*\(/g) ?? []).length

/** The sky's haze as the game hands it to the march (AlienSkyMesh.haze): without it the march leaves its haze out. */
const hazeInput = () => {
  const n = (v: number) => uniform(v), v3 = () => uniform(new THREE.Vector3(1, 1, 1))
  return {
    strength: n(1), density: n(0.0004), height: n(40), aerialDensity: n(0.0001), aerialHeight: n(1600), camDensity: n(0.0004), camAerialDensity: n(0.0001), curvedK: n(0), aerialCurvedK: n(0), uniformDensity: n(0),
    camAbove: n(2), invR: n(0), mid: v3(), toward: v3(), side: v3(), away: v3(), towardDelta: v3(), awayDelta: v3(), sunXZ: uniform(new THREE.Vector2(1, 0)), lobe: n(4), tint: v3(), tintNorm: v3(), tintAmount: n(0),
  }
}

/** The cloud march as Cinematic builds it, through three's own shader builder. */
function march(Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder, f16: boolean, airFloor: boolean): { vertex: string; fragment: string } {
  const camera = { projInv: uniform(new THREE.Matrix4()), camWorld: uniform(new THREE.Matrix4()), camPos: uniform(new THREE.Vector3(0, 6, 0)) }
  const source = {
    sunDirection: new THREE.Vector3(0.4, 0.6, 0.7).normalize(), sunColor: new THREE.Color(1, 0.98, 0.95), horizonColor: new THREE.Color(0.5, 0.7, 0.95),
    clouds: { coverage: 0.2, density: 0.16, atmosphere: 1, scale: 0.00017, elevation: 0.8, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, look: 2, haze: hazeInput() },
  }
  const volume = cloudVolumeStrata(texture(new THREE.DepthTexture(2, 2)), camera as never, source as never, { scale: 0.5, steps: 24, lightTaps: 3, look: 2, adaptive: true, airFloor }) as unknown as { node: THREE.Node }
  const material = new THREE.MeshBasicNodeMaterial()
  material.fragmentNode = volume.node
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const b = new Builder(mesh, renderer) as unknown as { scene: THREE.Scene; camera: THREE.Camera; lightsNode: THREE.LightsNode; build(): void; vertexShader: string; fragmentShader: string }
  b.scene = new THREE.Scene(); b.scene.add(mesh); b.camera = new THREE.PerspectiveCamera(); b.lightsNode = new THREE.LightsNode().setLights([new THREE.HemisphereLight()])
  b.build()
  return { vertex: b.vertexShader, fragment: b.fragmentShader }
}
