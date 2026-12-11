/**
 * Issue #559 (Balanced A horizon blending and monotonic aerial depth):
 * - Preserves shipped production defaults when `weather.horizonBlend === 0` (`production` channel).
 * - Enables Balanced A automatically on normal beta entry (`beta` channel, `betaDefault: 1`).
 * - Guarantees strictly distance-monotonic near < mid < far atmospheric fogging across rising
 *   mountain elevations (no Desert depth inversion), crisp foreground onset, and skyline cap <= 0.72.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MeshStandardNodeMaterial, Vector3 } from 'three/webgpu'
import { uniform, vec3, vec4 } from 'three/tsl'
import { applyChannelDefaults, params } from '../../shared/params'
import { weatherHorizonBlend } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { aerialLive, aerialPerspective } from '../../src/world/sky/aerialPerspective'
import { skyAtmoHeight } from '../../src/world/sky/skyParams'
import { WATER_HAZE, hazeCurve } from '../../src/world/water/surface'
import { hazeDepth, hazeNow, heightFog, weatherFog } from '../../src/world/weather/fog'
import {
  HORIZON_BALANCED_A,
  WATER_HAZE_NEAR_SHIPPED,
  evalHorizonAerialVeil,
  horizonBlendState,
  horizonBlendWeight,
} from '../../src/world/weather/horizonBlend'

afterEach(() => {
  applyChannelDefaults('production')
  params.set(weatherHorizonBlend.def.id, weatherHorizonBlend.def.default)
  applyPlanet('volcanic', 1, { source: 'preset' })
})

describe('Balanced horizon blending (#559)', () => {
  it('defaults off in production and on in beta with exact Balanced A constants', () => {
    applyChannelDefaults('production')
    expect(weatherHorizonBlend.value).toBe(0)
    expect(horizonBlendWeight()).toBe(0)
    expect(horizonBlendState()).toEqual({
      waterNearHaze: WATER_HAZE.near,
      waterNearBankKeep: 0,
      waterHorizonSkyBlend: 0,
      waterMeltWidthScale: 1,
      terrainAerialStart: 140,
      terrainAerialDensity: 0,
      terrainAerialInvH: 1 / 1200,
      terrainAerialCap: 0,
      terrainLowHazeDamp: 0,
    })
    expect(WATER_HAZE_NEAR_SHIPPED).toBe(WATER_HAZE.near)

    applyChannelDefaults('beta')
    expect(weatherHorizonBlend.value).toBe(1)
    expect(horizonBlendWeight()).toBe(1)
    expect(horizonBlendState()).toEqual(HORIZON_BALANCED_A)
  })

  it('keeps foreground crisp, caps skyline veil, and preserves strict near > mid > far transmittance across rising peaks', () => {
    // Within foreground onset (<= 140 m), aerial veil is exactly 0.
    expect(evalHorizonAerialVeil(0, 10, 0, 1).veil).toBe(0)
    expect(evalHorizonAerialVeil(140, 20, 0, 1).veil).toBe(0)
    // Production off returns zero veil at every distance.
    expect(evalHorizonAerialVeil(1200, 100, 0, 0).veil).toBe(0)
    // Far skyline veil never exceeds the 0.72 cap.
    expect(evalHorizonAerialVeil(10_000, 0, 0, 1).veil).toBeLessThanOrEqual(HORIZON_BALANCED_A.terrainAerialCap)

    // Pinned Desert mountain profile (near low shoulder < mid slope < tall far summit).
    applyPlanet('desert', 1042, { source: 'preset' })
    const h = hazeNow()
    const cam = new Vector3(0, 295, 0)
    const samples = [
      { label: 'near', dist: 394.1, y: 27.7 },
      { label: 'mid', dist: 460.7, y: 79.6 },
      { label: 'far', dist: 719.7, y: 194.9 },
    ]
    const balancedT = samples.map((s) => {
      const pt = new Vector3(0, s.y, -s.dist)
      const tHaze = Math.exp(-hazeDepth(h, cam, pt))
      const air = aerialPerspective(aerialLive, Math.max(0, s.y - h.sea), s.dist, 0, 1, 1)
      const tAir = (air.through[0] + air.through[1] + air.through[2]) / 3
      const tBase = tHaze * tAir
      const dampedFog = Math.min(1, Math.max(0, (1 - tBase) * (1 - HORIZON_BALANCED_A.terrainLowHazeDamp)))
      const { veil } = evalHorizonAerialVeil(s.dist, s.y, h.sea, 1)
      return (1 - dampedFog) * (1 - veil)
    })
    expect(balancedT[0]).toBeGreaterThan(balancedT[1])
    expect(balancedT[1]).toBeGreaterThan(balancedT[2])
  })

  it('hands the orbital view to physical scattering without thinning the surface veil', () => {
    applyChannelDefaults('beta')
    const top = skyAtmoHeight.value
    const atHeight = (altitude: number) => evalHorizonAerialVeil(2200, 10, 0, 1, altitude)
    const surface = atHeight(0)
    expect(surface.veil).toBeGreaterThan(0)
    expect(atHeight(top)).toEqual(surface)
    const departing = atHeight(top * 1.5)
    expect(departing.veil).toBeGreaterThan(0)
    expect(departing.veil).toBeLessThan(surface.veil)
    expect(atHeight(top * 2)).toEqual({ veil: 0, transmittance: 1, tau: 0 })
    expect(atHeight(top * 10)).toEqual(atHeight(top * 2))
  })

  it('keeps the veil on near-level sight lines and off land seen steeply from above (#607)', () => {
    // From 700 m inside the air shell the island lay at the veil cap and read milk white.
    const level = evalHorizonAerialVeil(1200, 0, 0, 1, 2, 0)
    expect(level.veil).toBeCloseTo(evalHorizonAerialVeil(1200, 0, 0, 1, 2).veil, 12)
    expect(level.veil).toBeGreaterThan(0.5)
    expect(evalHorizonAerialVeil(1200, 0, 0, 1, 700, 700).veil).toBe(0)
    // Rising sight lines (a peak above the eye) keep all of it.
    expect(evalHorizonAerialVeil(1200, 300, 0, 1, 2, -298).veil).toBe(evalHorizonAerialVeil(1200, 300, 0, 1, 2, 0).veil)
    // The veil never grows as the sight line steepens.
    let last = Infinity
    for (const drop of [0, 100, 200, 300, 400, 500, 600]) {
      const v = evalHorizonAerialVeil(1200, 0, 0, 1, 2, drop).veil
      expect(v).toBeLessThanOrEqual(last)
      last = v
    }
  })

  it('builds weatherFog and water hazeCurve graphs cleanly with Balanced A enabled', () => {
    applyChannelDefaults('beta')
    const layers = heightFog(vec3(0.55, 0.65, 0.78), uniform(0.0002))
    const fogNode = weatherFog(layers)
    expect(fogNode).toBeTruthy()
    const material = new MeshStandardNodeMaterial() as MeshStandardNodeMaterial & {
      setupFog(builder: { fogNode: unknown }, output: unknown): unknown
    }
    hazeCurve(material, true)
    const out = material.setupFog({ fogNode }, vec4(0.1, 0.2, 0.3, 1))
    expect(out).toBeTruthy()
  })
})
