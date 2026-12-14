import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { buildSeabedLifeLayout, KELP_CROWN_TOP } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { ABOVE_SLOPE_GAIN, aboveRefractionTilt, bentLayerReachable } from '../../src/world/water/refraction'
import { createWaterSurface } from '../../src/world/water/surface'
import { sharedTerrain } from '../world/sharedTerrain'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

afterEach(() => {
  applyPlanet('volcanic', 1)
  for (const p of params.all().filter(p => p.def.group === 'Water')) params.set(p.def.id, p.def.default)
})

describe('above-water refraction across underwater kelp silhouettes (#700)', () => {
  it('bends rays smoothly with wave slope without zero-crossing jumps or unit-normalizing tiny ripples', () => {
    const [z0x, z0z] = aboveRefractionTilt(0, 0)
    expect(z0x).toBe(0)
    expect(z0z).toBe(0)

    // Continuous across zero-slope wave crests and troughs (no 180-deg flip).
    const [posX] = aboveRefractionTilt(1e-5, 0)
    const [negX] = aboveRefractionTilt(-1e-5, 0)
    expect(Math.abs(posX - negX)).toBeLessThan(1e-4)

    // Strictly monotone with ripple slope and bounded below 1 on steep surf.
    const mag = (sx: number, sz: number) => Math.hypot(...aboveRefractionTilt(sx, sz))
    const mTiny = mag(0.02, 0)
    const mSmall = mag(0.08, 0.04)
    const mMed = mag(0.22, 0.12)
    const mSteep = mag(0.8, 0.6)
    const mExtreme = mag(12, 8)
    expect(mTiny).toBeGreaterThan(0.02 * ABOVE_SLOPE_GAIN * 0.95)
    expect(mTiny).toBeLessThan(mSmall)
    expect(mSmall).toBeLessThan(mMed)
    expect(mMed).toBeLessThan(mSteep)
    expect(mSteep).toBeLessThan(1)
    expect(mExtreme).toBeLessThan(1)
  })

  it('allows bent rays to cross underwater orb silhouettes in both directions while blocking near-waterline smear', () => {
    // Inside a submerged kelp orb (2.5 m along ray) stepping onto the deeper 9 m seabed: must pass.
    expect(bentLayerReachable(2.5, 9.0, 9.0)).toBe(true)
    // Outside a kelp orb (9 m seabed) landing on a submerged kelp orb (1.8 m along ray): must pass.
    expect(bentLayerReachable(9.0, 1.8, 9.0)).toBe(true)
    // Shallow water (1.0 m) next to a submerged wheel (0.5 m): must pass.
    expect(bentLayerReachable(1.0, 0.5, 1.5)).toBe(true)
    // Deep water (8 m) grabbing a hull/tyre just 0.2 m below the waterline: must reject.
    expect(bentLayerReachable(8.0, 0.2, 8.0)).toBe(false)
  })

  it('keeps open-sea Alpine kelp crown pods cleanly below 2.4 m swell troughs', () => {
    applyPlanet('alpine', 373048, { nameSeed: 320633128 })
    const data = sharedTerrain(373048, currentTerrainSettings())
    const sea = 0
    const { kelp } = buildSeabedLifeLayout(data, sea, 1, false, true)
    expect(kelp.length).toBeGreaterThan(20)
    const openSea = kelp.filter(k => sea - k.y >= 6.5)
    expect(openSea.length).toBeGreaterThan(10)
    for (const k of openSea) {
      const crownTop = k.y + k.height * KELP_CROWN_TOP
      expect(crownTop).toBeLessThanOrEqual(sea - 1.85 + 1e-4)
    }
  })

  it('compiles water sea surface cleanly on WGSL and GLSL with zero scope errors', () => {
    const sea = createWaterSurface('sea')
    const geo = new THREE.PlaneGeometry(16, 16, 2, 2)
    geo.setAttribute('groundHeight', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count).fill(-10), 1))
    const mesh = new THREE.Mesh(geo, sea.material)
    try {
      for (const [Builder, lang] of [
        [THREE.WGSLNodeBuilder, 'wgsl'],
        [THREE.GLSLNodeBuilder, 'glsl'],
      ] as const) {
        const stages = buildStages(mesh, Builder)
        expect(shaderScopeErrors(stages.vertex, stages.fragment, lang), `sea (${lang})`).toEqual([])
      }
    } finally {
      geo.dispose()
      sea.material.dispose()
    }
  })
})
