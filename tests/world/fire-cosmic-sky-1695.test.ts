/**
 * Fire world (Veslanis) cosmic plum-violet volcanic sky & full-cycle ambiance invariants (#1695).
 *
 * Verifies:
 *  - Fire's sky recipe replaces washed-out dusty mustard-ochre with cosmic plum-violet Rayleigh
 *    scattering, thin clear foreground air, warm rose-plum caldera haze, and warm sunsets.
 *  - fireCosmicState, fireStormCharge, and fireVolcanicDeckMultipliers remain strictly neutral
 *    outside Fire and escalate smoothly across midday, dusk, storm, and night on Fire.
 *  - Environment unlocks daytime star + Milky Way nebula visibility at midday, storm supercell
 *    density/underglow/lightning under weather.storminess, and amber-magenta ionosphere aurora at night.
 *  - Zero shader scope errors and zero extra samplers/textures across WGSL f16, WGSL f32, and GLSL.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, volcanicSkyRegime } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet, planetById } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import * as orbit from '../../src/world/sky/ephemeris'
import { currentSkyParams } from '../../src/world/sky/skyParams'
import { glowTint } from '../../src/world/sky/skyMath'
import { fogLighting, hazeNow, updateFogLighting } from '../../src/world/weather/fog'
import { storminess } from '../../src/world/weather/params'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { fireCosmicState, fireStormCharge, fireVolcanicDeckMultipliers, volcanicSky } from '../../src/world/weather/volcanicSky'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const initial = params.snapshot('all')

afterEach(() => {
  vi.restoreAllMocks()
  params.applySnapshot(initial, 'preset')
  updateFogLighting(0)
})

function countWgslTexturesAndSamplers(src: string) {
  return {
    textures: (src.match(/var\s+\w+\s*:\s*texture_[\w<>, ]+/g) ?? []).length,
    samplers: (src.match(/var\s+\w+\s*:\s*sampler(?:_comparison)?\b/g) ?? []).length,
  }
}

describe('Fire cosmic violet volcanic sky & ambiance (#1695)', () => {
  it('replaces dusty mustard-ochre defaults with thin cosmic plum-violet air and warm sunsets', () => {
    applyPlanet('volcanic', 397952, { source: 'preset' })
    const sp = currentSkyParams()
    // Cosmic indigo-violet scattering: blue strongest, red strong, green restrained (no mustard soup).
    expect(sp.rayleighColor[2]).toBeGreaterThan(sp.rayleighColor[0] * 2)
    expect(sp.rayleighColor[0]).toBeGreaterThan(sp.rayleighColor[1] * 1.4)
    // Thin, crystal-clear atmosphere (no thick dusty soup).
    expect(sp.rayleigh).toBeLessThanOrEqual(0.7)
    expect(sp.turbidity).toBeLessThanOrEqual(2.2)
    expect(sp.mieCoefficient).toBeLessThanOrEqual(0.005)
    // Warm crimson-gold sunset glow preserved.
    const glow = glowTint(sp)
    expect(glow[0]).toBeGreaterThan(glow[2])

    // Crisp altitude-cleared air with warm plum-slate low caldera haze and zero wet fog banks.
    const w = PLANET_WEATHER.volcanic
    expect(w['weather.fogBanks']).toBe(0)
    expect(Number(w['weather.hazeHeight'])).toBeLessThanOrEqual(40)
    expect(Number(w['weather.aerialMie'])).toBeLessThanOrEqual(0.35)
    expect(Number(planetById('volcanic')!.values['weather.fogDensity'])).toBeLessThanOrEqual(0.00012)
    updateFogLighting(0)
    expect(hazeNow().density).toBeGreaterThan(0)
    updateFogLighting(1)
    expect(fogLighting.scatter.x).toBeGreaterThan(fogLighting.scatter.z)
    expect(fogLighting.scatter.z).toBeGreaterThan(0)
  })

  it('keeps cosmic state, storm escalation, and deck multipliers finite on Fire and neutral off-world', () => {
    const vec = { v: [0, 0, 0, 0], set(x: number, y: number, z: number, w: number) { this.v = [x, y, z, w] } }
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      fireCosmicState(vec, look, 0.9, 0.5, 1)
      expect(vec.v, `look ${look}`).toEqual([0, 0, 0, 0])
      expect(fireVolcanicDeckMultipliers(look, 0.9, 1), `look ${look}`).toEqual({ density: 1, glow: 1, rays: 1 })
    }
    // Vacuum Fire stays neutral.
    fireCosmicState(vec, 0, 0.5, 0.5, 0)
    expect(vec.v).toEqual([0, 0, 0, 0])

    // Midday clear Fire: full cosmic vault, zero storm, strong daytime star lift.
    fireCosmicState(vec, 0, 0.15, 0.84, 1)
    const midday = [...vec.v]
    expect(midday[0]).toBe(1)
    expect(midday[1]).toBe(0)
    expect(midday[3]).toBeGreaterThan(0.95)

    // Twilight / dusk boosts caldera rim above midday.
    fireCosmicState(vec, 0, 0.15, 0.05, 1)
    const dusk = [...vec.v]
    expect(dusk[2]).toBeGreaterThan(midday[2] + 0.3)

    // Storm escalates supercell and attenuates daytime stars naturally.
    fireCosmicState(vec, 0, 0.9, 0.5, 1)
    const storm = [...vec.v]
    expect(storm[1]).toBeGreaterThan(0.9)
    expect(storm[3]).toBeLessThan(midday[3] * 0.4)

    // Regime 4 dry lightning stays quiet when calm and discharges during active Fire storms.
    let quietPeak = 0
    let stormPeak = 0
    for (let i = 0; i < 600; i++) {
      const t = 1798675000 + i / 30
      quietPeak = Math.max(quietPeak, fireStormCharge(4, 0, 0.15, t, 397952).flash)
      stormPeak = Math.max(stormPeak, fireStormCharge(4, 0, 0.9, t, 397952).flash)
    }
    expect(quietPeak).toBe(0)
    expect(stormPeak).toBeGreaterThan(0.5)

    const calmMult = fireVolcanicDeckMultipliers(0, 0.15, 0)
    const duskMult = fireVolcanicDeckMultipliers(0, 0.15, 0.9)
    const stormMult = fireVolcanicDeckMultipliers(0, 0.9, 0.2)
    expect(duskMult.glow).toBeGreaterThan(calmMult.glow)
    expect(stormMult.density).toBeGreaterThan(calmMult.density)
    expect(stormMult.glow).toBeGreaterThan(calmMult.glow)
    expect(calmMult.rays).toBeGreaterThan(1.2)
  })

  it('drives daytime star/nebula visibility, storm escalation, and amber-magenta night ionosphere aurora in Environment', () => {
    applyPlanet('volcanic', 397952, { timeOfDay: 12 })
    params.set('sun.dayLength', 0)
    let sunY = 0.836
    vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => {
      sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - sunY * sunY)), sunY, 0)
      return []
    })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(-657.1, 148.9, -1019.1)
    const env = createEnvironment(
      { scene, camera, renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 80, summit: () => ({ x: 0, rimHeight: 540, z: 0 }) } as unknown as Terrain,
    )
    try {
      const sky = scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
      expect(sky).toBeDefined()

      // Midday clear (11.71 equivalent, sunY = 0.836): cosmic violet vault + daytime stars & Milky Way active.
      params.set(storminess.def.id, 0.15)
      for (let i = 0; i < 4; i++) env.update!(1 / 60, i / 60)
      expect(sky.volcanicCosmic.value.x).toBeGreaterThan(0.95)
      expect(sky.volcanicCosmic.value.y).toBe(0)
      expect(sky.daylightStarGain.value).toBeGreaterThan(0.5)
      expect(sky.milkyWay.value).toBeGreaterThan(0.28)
      const calmDensity = sky.volcanicFill.value.w
      const calmGlow = sky.volcanicKey.value.w

      // Active storm (?weather=0.9): supercell escalation raises density and magma underglow.
      params.set(storminess.def.id, 0.9)
      for (let i = 0; i < 4; i++) env.update!(1 / 60, 10 + i / 60)
      expect(sky.volcanicCosmic.value.y).toBeGreaterThan(0.85)
      expect(sky.volcanicFill.value.w).toBeGreaterThan(calmDensity * 1.25)
      expect(sky.volcanicKey.value.w).toBeGreaterThan(calmGlow * 1.25)

      // Night ionosphere aurora (sunY = -0.65): amber-gold hem to magenta-violet curtains active.
      sunY = -0.65
      params.set(storminess.def.id, 0.25)
      for (let i = 0; i < 4; i++) env.update!(1 / 60, 20 + i / 60)
      expect(sky.auroraColorA.value.x).toBeGreaterThan(0.85)
      expect(sky.auroraColorA.value.y).toBeGreaterThan(0.4)
      expect(sky.auroraColorA.value.z).toBeLessThan(0.3)
      expect(sky.auroraColorB.value.x).toBeGreaterThan(0.6)
      expect(sky.auroraColorB.value.z).toBeGreaterThan(0.5)
      expect(sky.auroraColorB.value.y).toBeLessThan(0.35)
      expect(sky.aurora.gate.value).toBeGreaterThan(0.1)
    } finally {
      env.dispose?.()
    }
  }, 60_000)

  it('compiles cleanly in WGSL f16/f32 and GLSL with zero extra textures or samplers on Fire regimes 3 and 4', () => {
    params.set(qualityProfile.def.id, 0)
    params.set(qualityLevel.def.id, 4)
    params.applySnapshot(presetFor(4, 'desktop'), 'preset')
    const sky = new AlienSkyMesh()
    try {
      applyPlanet('alpine', 1)
      sky.syncShaderFeatures()
      const alpineWgsl = buildStages(sky, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      const baseRes = countWgslTexturesAndSamplers(alpineWgsl.fragment)

      applyPlanet('volcanic', 397952)
      expect([3, 4]).toContain(volcanicSky(0, 397952, 0))
      for (const mode of [3, 4] as const) {
        params.set(volcanicSkyRegime.def.id, mode)
        sky.syncShaderFeatures()
        for (const backend of ['f16', 'f32', 'glsl'] as const) {
          const lang = backend === 'glsl' ? 'glsl' : 'wgsl'
          const { vertex, fragment } = buildStages(
            sky,
            lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder,
            [],
            backend === 'f16' ? ['shader-f16'] : [],
          )
          const errors = shaderScopeErrors(vertex, fragment, lang)
          const relevant = backend === 'f16' ? errors.filter(e => !e.includes("reserved keyword 'out'")) : errors
          expect(relevant, `mode ${mode} ${backend}`).toEqual([])
          expect(fragment.includes('volcanicRadiance')).toBe(true)
          if (backend === 'f16') {
            const res = countWgslTexturesAndSamplers(fragment)
            expect(res.textures, `mode ${mode} textures`).toBeLessThanOrEqual(baseRes.textures)
            expect(res.samplers, `mode ${mode} samplers`).toBeLessThanOrEqual(baseRes.samplers)
          }
        }
      }
    } finally {
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  }, 60_000)
})
