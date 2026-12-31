/**
 * Issue #559 (Balanced A horizon blending and monotonic aerial depth):
 * - Preserves shipped production defaults when `weather.horizonBlend === 0` (`production` channel).
 * - Enables Balanced A automatically on normal beta entry (`beta` channel, `betaDefault: 1`).
 * - Guarantees strictly distance-monotonic near < mid < far atmospheric fogging across rising
 *   mountain elevations (no Desert depth inversion), crisp foreground onset, and skyline cap <= 0.72.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { applyChannelDefaults, params } from '../../shared/params'
import { weatherHorizonBlend } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { aerialLive, aerialPerspective } from '../../src/world/sky/aerialPerspective'
import { hazeDepth, hazeNow } from '../../src/world/weather/fog'
import {
  HORIZON_BALANCED_A,
  TERRAIN_VEIL_RAYLEIGH_REF,
  WATER_HAZE_NEAR_SHIPPED,
  evalHorizonAerialVeil,
  horizonBlendState,
  horizonBlendWeight,
  terrainVeilScale,
} from '../../src/world/weather/horizonBlend'

afterEach(() => {
  applyChannelDefaults('production')
  params.set(weatherHorizonBlend.def.id, weatherHorizonBlend.def.default)
  applyPlanet('volcanic', 1, { source: 'preset' })
})

describe('Balanced horizon blending (#559)', () => {
  it('defaults on across production and beta with exact Balanced A constants and preserves legacy math at 0', () => {
    applyChannelDefaults('production')
    expect(weatherHorizonBlend.value).toBe(1)
    expect(horizonBlendWeight()).toBe(1)
    expect(horizonBlendState()).toEqual(HORIZON_BALANCED_A)

    applyChannelDefaults('beta')
    expect(weatherHorizonBlend.value).toBe(1)
    expect(horizonBlendWeight()).toBe(1)
    expect(horizonBlendState()).toEqual(HORIZON_BALANCED_A)

    params.set(weatherHorizonBlend.def.id, 0)
    expect(horizonBlendWeight()).toBe(0)
    expect(horizonBlendState()).toEqual({
      waterNearHaze: WATER_HAZE_NEAR_SHIPPED,
      waterNearBankKeep: 0,
      waterHorizonSkyBlend: 0,
      waterMeltWidthScale: 1,
      terrainAerialStart: 140,
      terrainAerialDensity: 0,
      terrainAerialInvH: 1 / 1200,
      terrainAerialCap: 0,
      terrainLowHazeDamp: 0,
    })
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

  it('keeps the veil on near-level sight lines and off land seen steeply from above (#607)', () => {
    // Runs on Fire (volcanic.1): verify #607's drop fade at both the old reference veil intensity
    // (TERRAIN_VEIL_RAYLEIGH_REF) and Fire's current live aerialRayleigh (#1695, #666).
    applyPlanet('volcanic', 1, { source: 'preset' })
    // From 700 m inside the air shell the island lay at the veil cap and read milk white.
    const refLevel = evalHorizonAerialVeil(1200, 0, 0, 1, 0, TERRAIN_VEIL_RAYLEIGH_REF)
    expect(refLevel.veil).toBeGreaterThan(0.5)
    expect(evalHorizonAerialVeil(1200, 0, 0, 1, 700, TERRAIN_VEIL_RAYLEIGH_REF).veil).toBe(0)
    // Rising sight lines (a peak above the eye) keep all of it.
    expect(evalHorizonAerialVeil(1200, 300, 0, 1, -298, TERRAIN_VEIL_RAYLEIGH_REF).veil).toBe(
      evalHorizonAerialVeil(1200, 300, 0, 1, 0, TERRAIN_VEIL_RAYLEIGH_REF).veil,
    )
    // The veil never grows as the sight line steepens.
    let lastRef = Infinity
    for (const drop of [0, 100, 200, 300, 400, 500, 600]) {
      const v = evalHorizonAerialVeil(1200, 0, 0, 1, drop, TERRAIN_VEIL_RAYLEIGH_REF).veil
      expect(v).toBeLessThanOrEqual(lastRef)
      lastRef = v
    }

    // Same drop-fade checks at Fire's live restrained aerialRayleigh.
    const fireState = horizonBlendState(1)
    const level = evalHorizonAerialVeil(1200, 0, 0, 1, 0)
    expect(level.veil).toBeCloseTo(evalHorizonAerialVeil(1200, 0, 0, 1).veil, 12)
    expect(level.veil).toBeGreaterThan(0.2)
    expect(level.veil).toBeLessThanOrEqual(fireState.terrainAerialCap)
    expect(evalHorizonAerialVeil(1200, 0, 0, 1, 700).veil).toBe(0)
    expect(evalHorizonAerialVeil(1200, 300, 0, 1, -298).veil).toBe(evalHorizonAerialVeil(1200, 300, 0, 1, 0).veil)
    let last = Infinity
    for (const drop of [0, 100, 200, 300, 400, 500, 600]) {
      const v = evalHorizonAerialVeil(1200, 0, 0, 1, drop).veil
      expect(v).toBeLessThanOrEqual(last)
      last = v
    }
  })

  it('scales Balanced A terrain veil by aerialRayleigh so restrained worlds like Obsidian avoid purple washout (#666)', () => {
    expect(terrainVeilScale(TERRAIN_VEIL_RAYLEIGH_REF)).toBe(1)
    expect(terrainVeilScale(0.14)).toBeCloseTo(0.28, 6)
    expect(terrainVeilScale(0)).toBe(0)

    applyPlanet('desert', 1042, { source: 'preset' })
    const desertState = horizonBlendState(1)
    expect(desertState.terrainAerialDensity).toBeCloseTo(HORIZON_BALANCED_A.terrainAerialDensity, 10)
    expect(desertState.terrainAerialCap).toBeCloseTo(HORIZON_BALANCED_A.terrainAerialCap, 10)

    applyPlanet('obsidian', 17, { source: 'preset' })
    const obsidianState = horizonBlendState(1)
    expect(obsidianState.terrainAerialDensity).toBeCloseTo(HORIZON_BALANCED_A.terrainAerialDensity * 0.28, 10)
    expect(obsidianState.terrainAerialCap).toBeCloseTo(HORIZON_BALANCED_A.terrainAerialCap * 0.28, 10)
    const obsFar = evalHorizonAerialVeil(950, 250, 0, 1)
    const desFar = evalHorizonAerialVeil(950, 250, 0, 1, 0, TERRAIN_VEIL_RAYLEIGH_REF)
    expect(obsFar.veil).toBeLessThan(desFar.veil * 0.45)
    expect(obsFar.veil).toBeLessThanOrEqual(obsidianState.terrainAerialCap)
  })
})
