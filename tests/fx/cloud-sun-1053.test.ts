/**
 * The two lights a cloud was missing (issue 1053): the sky's own sun (post.cloudSun) and the sunlit ground's light on its
 * base (post.cloudGround). What must stay true at any setting and on any world, a player's own included: clouds are never
 * darker for them, do not glow at sunset or at night, never jump in brightness as the sun moves, keep the ground's own
 * colour, and are never non-finite; at 0 the march is today's shader; and moving either by hand is covered.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { QualityController } from '../../src/core/quality'
import { cloudGroundLight, cloudSunGain, groundColour, skySunCurve, skySunGain } from '../../src/fx/post/cloudSun'
import { postCloudGround, postCloudSun } from '../../src/fx/post/params'
import { applyBounce, lightBounce } from '../../src/world/lightRig'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { currentSkyParams, skyTurbidity, sunIntensity } from '../../src/world/sky/skyParams'
import { atmosphereValue } from '../../src/world/weather/params'
import { marchSource, shaderReads } from '../lib/cloudMarchSource'
import { shaderScopeErrors } from '../lib/shaderScope'

const SETTINGS = [postCloudSun, postCloudGround]
afterEach(() => {
  vi.unstubAllGlobals()
  for (const p of SETTINGS) params.set(p.def.id, p.def.default, 'preset')
  applyPlanet('volcanic', 1, { source: 'preset' })
})
const sky = () => ({ params: currentSkyParams(), intensity: sunIntensity.value })
const HEIGHTS = Array.from({ length: 401 }, (_, i) => -1 + i / 200)

describe("the sky's own sun on clouds (#1053)", () => {
  it('never darkens a cloud, leaves dusk and night alone, and moves with the sun without a step, on every world', () => {
    for (const { id } of PLANETS) {
      applyPlanet(id, 1, { source: 'preset' })
      const curve = [...skySunCurve(sky().params, sky().intensity)]
      for (const strength of [0, 0.25, 0.5, 1]) {
        let last = 1
        for (const y of HEIGHTS) {
          const gain = skySunGain(curve, y, strength), at = `${id} sun ${y} strength ${strength}`
          expect(Number.isFinite(gain) && gain >= 1 - 1e-9, at).toBe(true)
          if (y <= 0 || strength === 0) expect(gain, at).toBe(1)
          // A two hundredth of the sun's climb is a minute or two of play: no jump in it.
          expect(Math.abs(Math.log(gain / last)), at).toBeLessThan(0.2)
          last = gain
        }
      }
      // A world with air has a sky brighter than its clouds' sun can make it; one with none has no sky to match.
      if (atmosphereValue() > 0) expect(skySunGain(curve, 1, 1), id).toBeGreaterThan(1)
      else expect(skySunGain(curve, 1, 1), id).toBe(1)
    }
  })

  it("is worked out from the sky's settings, so a player's own sky has its own, and is exactly 1 at 0", () => {
    applyPlanet('alpine', 1, { source: 'preset' })
    expect(cloudSunGain(sky(), 1)).toBe(1)
    params.set(postCloudSun.def.id, 0.5)
    const alpine = cloudSunGain(sky(), 1)
    expect(alpine).toBeGreaterThan(1)
    expect(cloudSunGain(undefined, 1)).toBe(1)
    params.set(skyTurbidity.def.id, Number(skyTurbidity.value) * 2)
    expect(cloudSunGain(sky(), 1)).not.toBe(alpine)
    // No sunlight at all, and more than any slider gives: still a number.
    for (const intensity of [0, 1e-9, 1e6]) expect(Number.isFinite(cloudSunGain({ params: currentSkyParams(), intensity }, 1))).toBe(true)
  })
})

describe("the sunlit ground's light on cloud bases (#1053)", () => {
  it("has the colour the land's own bounce has, on every world", () => {
    params.set(lightBounce.def.id, 1)
    const bounced = new THREE.Color(), black = new THREE.Color(0, 0, 0), white = new THREE.Color(1, 1, 1), out = new THREE.Vector3()
    for (const { id } of PLANETS) {
      applyPlanet(id, 1, { source: 'preset' })
      applyBounce(bounced, black, white, 1)
      const ground = groundColour(Number(params.get('terrain.look')!.value))
      for (const c of ['r', 'g', 'b'] as const) expect(ground[c], `${id} ${c}`).toBeCloseTo(bounced[c], 9)
      // Never more light than the ground sends up, less the higher the cloud, and none at 0.
      let last = Infinity
      for (const height of [0, 200, 2000, 50_000]) {
        cloudGroundLight(height, 1, out)
        expect(out.y, id).toBeGreaterThan(0)
        expect(out.y, id).toBeLessThanOrEqual(Math.min(last, ground.g / Math.PI))
        last = out.y
      }
      cloudGroundLight(200, 0, out)
      expect(out.toArray()).toEqual([0, 0, 0])
    }
  })
})

describe('both settings in the march (#1053)', () => {
  it('are changed behind the settings veil, on and off alike', async () => {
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
    for (const p of SETTINGS) { params.set(p.def.id, 0.5); params.set(p.def.id, 0) }
    expect(covered).toBe(2 * SETTINGS.length)
    quality.dispose()
  })

  it('build on every shader path, alone and together, with no texture read of their own', () => {
    const paths = [['WGSL f16', THREE.WGSLNodeBuilder, true], ['WGSL f32', THREE.WGSLNodeBuilder, false], ['GLSL', THREE.GLSLNodeBuilder, false]] as const
    for (const [name, Builder, f16] of paths) {
      const errors = (s: { vertex: string; fragment: string }): string[] => shaderScopeErrors(s.vertex, s.fragment, name === 'GLSL' ? 'glsl' : 'wgsl')
      const today = marchSource(Builder, f16), built = new Set([today.fragment])
      for (const options of [{ skySun: true }, { groundLight: true }, { skySun: true, groundLight: true }, { skySun: true, groundLight: true, airFloor: true }]) {
        const with_ = marchSource(Builder, f16, options), at = `${name} ${JSON.stringify(options)}`
        built.add(with_.fragment)
        expect(errors(with_), at).toEqual(errors(today))
        expect(shaderReads(with_.fragment), at).toBe(shaderReads(today.fragment))
      }
      // Each is its own shader: neither setting is lost on the way in.
      expect(built.size, name).toBe(5)
    }
  }, 30_000)
})
