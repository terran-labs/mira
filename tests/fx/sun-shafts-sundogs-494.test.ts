/**
 * Crepuscular Sun Shafts redesign (#494) & visible Ice Sundogs (#470).
 *
 * Holds:
 *   - Bold, smooth crepuscular light/shade contrast behind ridges and clouds on Alpine, Desert,
 *     and Mars at low sun (fixing the near-invisible 2% contrast left after #493).
 *   - Strict zero open-sky wash: unblocked sky pixels remain identically 1.0x across every world.
 *   - Sun disc & core (< 1.5 deg) never shaded; airless Moon draws zero shafts and zero sundogs.
 *   - Crisp, clearly visible prismatic Ice sundogs (parhelia) on Ice and cold Alpine air with
 *     ruby-amber inner edge, pale outer tail, and unclipped vertical profile (~4 deg tall).
 *   - Full WGSL & GLSL CPU validator gate (including reserved-keyword checks, #504).
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { dot, float, uniform, vec3, vec4 } from 'three/tsl'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { cloudCoverage, currentSkyParams, fogDensity } from '../../src/world/sky/skyParams'
import { glowTint } from '../../src/world/sky/skyMath'
import {
  HALO_RADIUS,
  type SunAirInput,
  sunOptics,
  sundogAzimuth,
  sundogPatch,
} from '../../src/world/sky/sunOptics'
import { iceHaloSky } from '../../src/world/sky/sunOpticsNodes'
import {
  LENGTH_DEFAULT,
  type GodRayStyle,
  createGodRayUniforms,
  godRayBlurCpu,
  godRayCloudOpen,
  godRayEmitterCpu,
  godRayEmitter,
  godRayFrame,
  godRayShade,
  godRayShadeCpu,
  shaftAir,
} from '../../src/fx/post/godRays'
import * as P from '../../src/fx/post/params'
import { validateShaderMesh } from '../lib/shaderScope'

const D = Math.PI / 180
const STYLES: readonly GodRayStyle[] = [1, 2, 3]

function planetFrame(planetId: string, style: GodRayStyle, sunY: number) {
  applyPlanet(planetId, 1)
  const sp = currentSkyParams()
  const air = Math.min(1, Math.max(0, sp.atmosphere ?? 1))
  const so = sunOptics({
    air,
    rayleigh: sp.rayleigh,
    turbidity: sp.turbidity,
    mieCoefficient: sp.mieCoefficient,
    mieG: sp.mieDirectionalG,
    blueSunset: sp.blueSunset ?? 0,
    fogDensity: fogDensity.value,
    cloudCoverage: cloudCoverage.value,
    sunY,
    ice: 0,
    tint: glowTint(sp),
  })
  return {
    so,
    frame: godRayFrame(style, sunY, {
      amount: P.postShafts.def.default,
      air: shaftAir(air),
      beams: 1,
      corona: 1,
      warmth: 1,
      shade: 1,
      ceiling: 1,
      length: LENGTH_DEFAULT,
      physical: { shafts: so.shafts, coronaWidth: so.coronaWidth, tint: so.tint },
    }),
  }
}

describe('crepuscular sun shafts redesign (#494)', () => {
  it('produces bold visible ridge/cloud shaft contrast on Alpine, Desert, and Mars with zero open-sky wash', () => {
    const sunY = Math.sin(6 * D) // ~6 deg low sun (the exact #494 benchmark height)
    const worlds = ['alpine', 'desert', 'mars'].filter(id => PLANETS.some(p => p.id === id))
    expect(worlds.length).toBeGreaterThanOrEqual(2)

    try {
      for (const worldId of worlds) {
        for (const style of STYLES) {
          const { frame } = planetFrame(worldId, style, sunY)
          const decay = Math.pow(frame.falloff, 1 / 64)
          const angle = 8 * D
          const angles = Array.from({ length: 64 }, (_, k) => angle * (1 - frame.length * k / 64))
          const e = angles.map(a => godRayEmitterCpu(a, frame))
          const ref = godRayBlurCpu(e, decay)
          // Ridge covering the sky within 2.5 deg of the low sun
          const occ = godRayBlurCpu(e.map((v, k) => (angles[k] < 2.5 * D ? 0 : v)), decay)

          const behindRidge = godRayShadeCpu(ref, occ, 1, Math.cos(angle), frame)
          const openSky = godRayShadeCpu(ref, ref, 1, Math.cos(angle), frame)

          // Open sky is strictly untouched (zero muddy wash, #493 invariant)
          expect(openSky, `${worldId} style=${style} open sky`).toBe(1)
          // Behind ridge produces clearly visible architectural contrast (>= 16% darkening, well above old ~2%)
          const contrast = openSky - behindRidge
          expect(contrast, `${worldId} style=${style} contrast=${contrast.toFixed(3)}`).toBeGreaterThanOrEqual(0.16)
          expect(behindRidge).toBeGreaterThanOrEqual(1 - frame.shade - 1e-9)

          // Sun disc & core (< 1.5 deg) are never shaded even when blocked
          expect(godRayShadeCpu(ref, 0, 1, Math.cos(1.0 * D), frame)).toBe(1)
        }
      }
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('draws zero shafts and zero sundogs on airless Moon', () => {
    try {
      const moon = PLANETS.find(p => p.id === 'moon')
      if (moon) {
        const { so, frame } = planetFrame('moon', 1, Math.sin(8 * D))
        expect(so.shafts).toBe(0)
        expect(so.sundogs).toBe(0)
        expect(frame.strength).toBe(0)
        expect(frame.shade).toBe(0)
        expect(godRayShadeCpu(1, 0, 1, Math.cos(10 * D), frame)).toBe(1)
      }
    } finally {
      applyPlanet('volcanic', 1)
    }
  })
})

describe('visible prismatic Ice sundogs (#470 / #494)', () => {
  it('produces crisp prismatic parhelia on Ice and cold Alpine air with ruby inner edge and pale outer tail', () => {
    const iceInput: SunAirInput = {
      air: 1, rayleigh: 1, turbidity: 2.5, mieCoefficient: 0.006, mieG: 0.8,
      blueSunset: 0, fogDensity: 0.00035, cloudCoverage: 0.35, sunY: 0.25, ice: 1,
      tint: [1.05, 0.96, 0.88],
    }
    const o = sunOptics(iceInput)
    expect(o.halo).toBeGreaterThan(0.8)
    expect(o.sundogs).toBeGreaterThan(0.75)

    const dogA = sundogAzimuth(iceInput.sunY)
    expect(dogA).toBeGreaterThan(HALO_RADIUS)

    // Peak across the prismatic band: red leads inside, green at center, blue peaks slightly further out
    const peakR = sundogPatch(dogA - 0.3 * D, dogA, 0, 0)
    const peakG = sundogPatch(dogA + 0.25 * D, dogA, 0, 1)
    const peakB = sundogPatch(dogA + 0.95 * D, dogA, 0, 2)
    expect(peakR).toBeGreaterThan(0.9)
    expect(peakG).toBeGreaterThan(0.7)
    expect(peakB).toBeGreaterThan(0.6)

    // Prismatic order: red leads on the sunward inner edge, blue extends further outward
    const innerEdge = dogA - 0.55 * D
    expect(sundogPatch(innerEdge, dogA, 0, 0)).toBeGreaterThan(sundogPatch(innerEdge, dogA, 0, 2) * 3)

    // Visible horizontal tail extending outward along the parhelic band (+3 deg past dogA)
    expect(sundogPatch(dogA + 3 * D, dogA, 0, 1)).toBeGreaterThan(0.15)

    // Unclipped vertical profile (~2 deg above sun level still visible)
    expect(sundogPatch(dogA, dogA, 0.03, 0)).toBeGreaterThan(0.4)
  })

  it('passes the full WGSL and GLSL CPU shader validator gate for both godRays and iceHaloSky', () => {
    const plane = new T.PlaneGeometry(2, 2)
    const sphere = new T.SphereGeometry(1, 8, 6)
    try {
      const g = createGodRayUniforms()
      const rayMat = new T.MeshBasicNodeMaterial()
      const em = godRayEmitter(float(0.92), g)
      const open = godRayCloudOpen(float(0.4), g)
      rayMat.colorNode = godRayShade(vec3(0.5, 0.6, 0.8), vec4(em.mul(open), open, em, 1), float(1), float(0.92), g)
      expect(validateShaderMesh(new T.Mesh(plane, rayMat))).toEqual([])
      rayMat.dispose()

      const haloMat = new T.MeshBasicNodeMaterial()
      const ray = uniform(new T.Vector3(0.38, 0.25, 0.89).normalize())
      const sun = uniform(new T.Vector3(0, 0.25, 0.968).normalize())
      haloMat.colorNode = iceHaloSky(ray, sun, dot(ray, sun), uniform(1), uniform(0.75), uniform(0.9), uniform(0.42))
      expect(validateShaderMesh(new T.Mesh(sphere, haloMat))).toEqual([])
      haloMat.dispose()
    } finally {
      plane.dispose()
      sphere.dispose()
    }
  })
})
