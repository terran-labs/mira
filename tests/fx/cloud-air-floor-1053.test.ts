/**
 * The low clouds' floor of air glow (issue 1053, post.cloudAir, cloudStrata.ts liftToAir): what must stay true at any
 * setting. A cloud is never darkened by it, one brighter than the air in front of it is left alone, the air in front of
 * a far cloud is about as bright as the clear sky beside it, with the sun overhead too, nothing it makes is ever
 * non-finite, and the march it is built into is a shader every browser accepts, with no texture read of its own.
 * Moving it by hand is covered, or the game would freeze in view while the cloud pass is built.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { aerialMie, aerialRayleigh, skyTerminatorScale } from '../../shared/previewParams'
import { QualityController } from '../../src/core/quality'
import { SUN_LIFT } from '../../src/fx/post/cloudLook'
import { airPlace, liftToAirCpu } from '../../src/fx/post/cloudStrata'
import { postCloudAir, postCloudBase } from '../../src/fx/post/params'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { aerialLive, aerialPerspective, updateAerialLive, type AerialAir } from '../../src/world/sky/aerialPerspective'
import { createAtmoState, planetarySkyRadiance, updateAtmoState, type AtmoState } from '../../src/world/sky/planetaryAtmo'
import { horizonColors, sanitizeRGB, type SkyParams, type Vec3 } from '../../src/world/sky/skyMath'
import { cloudElevation, currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { AMBIENT_HEIGHTS, ambientScaleAt, nightAt } from '../../src/world/sky/terminator'
import { marchSource, shaderReads } from '../lib/cloudMarchSource'
import { shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => { vi.unstubAllGlobals(); params.set(postCloudAir.def.id, postCloudAir.def.default, 'preset'); applyPlanet('volcanic', 1, { source: 'preset' }); aerialLive.on = 0 })

const STRENGTHS = [0, 0.05, 0.25, 0.5, 0.75, 1]
const luma = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
const RADIUS = 770.3
/** All of the planet's air, as the march counts it, at the camera's height `eye` with the sun's height `sunY`. */
function wholeAir(sky: SkyParams, sunY: number, eye: number): { air: AerialAir; atmo: AtmoState } {
  const atmo = updateAtmoState(createAtmoState(), sky, RADIUS, skyAtmoHeight.value, skyAtmoDensity.value, 8)
  atmo.local = 1
  const land = updateAerialLive(atmo, sky, sunY, eye, true, aerialRayleigh.value, aerialMie.value, true)
  return { atmo, air: { ...land, share: 1, tauR: atmo.tauR, tauM: atmo.tauM } }
}

describe('air glow in front of clouds (#1053)', () => {
  it('never darkens a cloud, leaves a brighter one alone, lifts half as far at half, and stays finite', () => {
    for (const own of [0, 1e-30, 1e-7, 1e-3, 0.2, 1, 50, 6e4]) for (const glow of [0, 1e-30, 1e-4, 0.3, 1, 50, 6e4]) for (const alpha of [0, 1e-3, 0.4, 1]) {
      let last = 1
      for (const strength of STRENGTHS) {
        const by = liftToAirCpu(own, glow, alpha, strength), at = `${own} ${glow} ${alpha} ${strength}`
        expect(Number.isFinite(by), at).toBe(true)
        // Never darker, and never less for a higher setting.
        expect(by, at).toBeGreaterThanOrEqual(last)
        last = by
        if (own >= glow * alpha || strength === 0) expect(by, at).toBe(1)
        // Raised to the air's own glow and no further.
        else expect(own * by, at).toBeLessThanOrEqual(glow * alpha * (1 + 1e-12))
      }
      if (own >= 1e-6) expect(liftToAirCpu(own, glow, alpha, 0.5) - 1).toBeCloseTo((last - 1) / 2, 9)
    }
  })

  it('takes the air in front of a far cloud to be about as bright as the clear sky, with the sun overhead too', () => {
    const eye = 6, sunY = 1, sun: Vec3 = [0, 1, 0]
    for (const { id } of PLANETS) {
      applyPlanet(id, 1, { source: 'preset' })
      const sky = currentSkyParams(), { air, atmo } = wholeAir(sky, sunY, eye)
      const deck = postCloudBase.value * (0.5 + cloudElevation.value), rc = RADIUS + eye
      // The sky light the camera and other places have, as Environment.ts hands it to the clouds.
      const zenith = (y: number): number => luma(sanitizeRGB([...horizonColors([Math.sqrt(1 - y * y), y, 0], sky).zenith], 50))
      const skyLight = { ambientKeys: AMBIENT_HEIGHTS.map(zenith) as [number, number, number], camAmbient: zenith(sunY), softness: 1 }
      for (const degrees of [10, 5, 1]) {
        const up = degrees * Math.PI / 180, dir: Vec3 = [Math.cos(up), Math.sin(up), 0], b = rc * dir[1]
        const clear = luma(planetarySkyRadiance(dir, sun, eye, atmo, sky))
        if (!(atmo.air > 0) || !(clear > 0)) continue
        // Where the sight line meets the deck, and the sun's height there as the march works it out.
        const chord = Math.sqrt(b * b - rc * rc + (RADIUS + deck) ** 2) - b
        const there = Math.min(1, Math.cos(Math.atan2(chord * dir[0], rc + chord * dir[1]) / skyTerminatorScale.value)) + SUN_LIFT.low
        const place = airPlace({ ambient: ambientScaleAt(there, sunY, skyLight), night: nightAt(there, 1) }, v => 1 - v)
        const glow = luma(aerialPerspective(air, deck, chord, dir[1], 1, place).light) / clear
        // Most of a low sky's light comes from under the deck, so the glow is nearer the whole of it than half of it.
        expect(Math.abs(glow - 1), `${id}, ${degrees} degrees up: ${glow.toFixed(3)} of the clear sky`).toBeLessThan(Math.abs(glow - 0.5))
      }
    }
  })

  it('holds on every world, from the ground to orbit, by day and by night', () => {
    const cloud = [0.02, 0.03, 0.05]
    for (const { id } of PLANETS) for (const sunY of [-0.4, 0, 0.05, 0.77, 1]) for (const eye of [2, 370, 520, 5000]) {
      applyPlanet(id, 1, { source: 'preset' })
      const { air } = wholeAir(currentSkyParams(), sunY, eye)
      for (const chord of [2, 400, 1500, 9000]) for (const toSun of [-1, 0, 0.999]) {
        const at = `${id} sun ${sunY} eye ${eye} chord ${chord}`
        const glow = luma(aerialPerspective(air, eye < 380 ? 380 : 470, chord, toSun).light)
        expect(Number.isFinite(glow), at).toBe(true)
        for (const alpha of [0.01, 0.6, 1]) for (const strength of STRENGTHS) {
          const by = liftToAirCpu(luma(cloud) * alpha, glow, alpha, strength)
          expect(Number.isFinite(by) && by >= 1, at).toBe(true)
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
      const without = marchSource(Builder, f16), floored = marchSource(Builder, f16, { airFloor: true })
      const errors = (s: typeof without): string[] => shaderScopeErrors(s.vertex, s.fragment, name === 'GLSL' ? 'glsl' : 'wgsl')
      expect(floored.fragment, name).not.toBe(without.fragment)
      // The shipped haze's half float helper names a variable `out`, which the check dislikes and browsers take.
      expect(errors(floored), name).toEqual(errors(without))
      expect(shaderReads(floored.fragment), name).toBe(shaderReads(without.fragment))
    }
  })
})
