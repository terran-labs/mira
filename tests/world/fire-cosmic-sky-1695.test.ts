/**
 * Fire world (Veslanis) cosmic plum-violet volcanic sky & full-cycle ambiance invariants (#1695).
 *
 * Verifies:
 *  - Fire's air is thin and clear: a blue horizon glow under a near black dome, and warm sunsets (#1813).
 *  - Shared CPU/GPU FIRE_COSMIC_VAULT constants and applyFireCosmicVault keep Environment's horizon
 *    fog (toward/side/away + horizonSky) and sky.haze.mid in strict parity with the tinted sky across
 *    noon, dusk, and storm, while leaving every other world (including Obsidian) bit-identical.
 *  - FIRE_COSMIC_SHAFT_LOOK applies strictly to Fire (zero Obsidian regime 3/4 leakage).
 *  - Active Fire storms completely hide stars and Milky Way behind storm ash while escalating
 *    density, magma underglow, and deterministic dry lightning.
 *  - Zero shader scope errors and zero extra samplers/textures across WGSL f16, WGSL f32, and GLSL.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, volcanicSkyRegime } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { mirroredGround } from '../../src/world/lightRig'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment, resolveMidHazeRgb } from '../../src/world/Environment'
import { applyPlanet, planetById } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import * as orbit from '../../src/world/sky/ephemeris'
import { currentSkyParams } from '../../src/world/sky/skyParams'
import { glowTint, horizonColors } from '../../src/world/sky/skyMath'
import { fogLighting, hazeNow, updateFogLighting } from '../../src/world/weather/fog'
import { storminess } from '../../src/world/weather/params'
import { PLANET_WEATHER } from '../../src/world/weather/planetWeather'
import { FIRE_COSMIC_SHAFT_LOOK, SHAFT_LOOKS, shaftLook } from '../../src/world/weather/shaftLooks'
import {
  applyFireCosmicVault,
  FIRE_COSMIC_VAULT,
  fireClearFillBoost,
  fireCosmicState,
  fireLowSunFillScale,
  fireStormCharge,
  fireVaultHorizonShare,
  fireVolcanicDeckMultipliers,
  volcanicSky,
} from '../../src/world/weather/volcanicSky'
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

    // Crisp altitude-cleared air with cool low haze, the horizon glow's own blue, and zero wet fog banks.
    const w = PLANET_WEATHER.volcanic
    expect(w['weather.fogBanks']).toBe(0)
    expect(Number(w['weather.hazeHeight'])).toBeLessThanOrEqual(40)
    expect(Number(w['weather.aerialMie'])).toBeLessThanOrEqual(0.35)
    expect(Number(planetById('volcanic')!.values['weather.fogDensity'])).toBeLessThanOrEqual(0.00012)
    updateFogLighting(0)
    expect(hazeNow().density).toBeGreaterThan(0)
    updateFogLighting(1)
    expect(fogLighting.scatter.z).toBeGreaterThan(fogLighting.scatter.x)
    expect(fogLighting.scatter.x).toBeGreaterThan(0)
  })

  it('mirrors a dark ground under Fire by day, never a bright violet one, and leaves other worlds alone (#1813)', () => {
    const fill = new THREE.Color(2.2, 1.35, 3.2), sun = new THREE.Color(3, 2.7, 2.4), sky = new THREE.Color(0.6, 0.4, 1.2), out = new THREE.Color()
    expect(mirroredGround(out, fill, sun, 0.8, sky, 0, 0)).toBe(1)
    // Black rock sends back less than a tenth of what falls on it, in close to its own grey.
    for (const c of ['r', 'g', 'b'] as const) {
      expect(out[c]).toBeGreaterThan(0)
      expect(out[c]).toBeLessThan((sun[c] * 0.8 + sky[c]) * 0.1)
    }
    expect(out.b).toBeLessThan(out.g * 1.5)
    // By night the fill that lifts shadow sides is back whole, and it comes in without a jump.
    expect(mirroredGround(out, fill, sun, 0, sky, 0, 1)).toBe(0)
    expect(out.toArray()).toEqual(fill.toArray())
    mirroredGround(out, fill, sun, 0, sky, 0, 0.999)
    expect(Math.abs(out.b - fill.b)).toBeLessThan(0.01)
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(mirroredGround(out, fill, sun, 0.8, sky, look, 0), `look ${look}`).toBe(0)
      expect(out.toArray(), `look ${look}`).toEqual(fill.toArray())
    }
  })

  it('keeps cosmic state, storm escalation, vault tint, and shaftLook strictly scoped to Fire (zero Obsidian leakage)', () => {
    const vec = { v: [0, 0, 0, 0], set(x: number, y: number, z: number, w: number) { this.v = [x, y, z, w] } }
    const out: [number, number, number] = [0, 0, 0]
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      fireCosmicState(vec, look, 0.9, 0.5, 1)
      expect(vec.v, `look ${look}`).toEqual([0, 0, 0, 0])
      expect(fireVolcanicDeckMultipliers(look, 0.9, 1), `look ${look}`).toEqual({ density: 1, glow: 1, rays: 1 })
      applyFireCosmicVault([1.23, 0.45, 0.67], 0.15, { x: vec.v[0], y: vec.v[1], z: vec.v[2] }, 0.5, 1, out)
      expect(out, `look ${look} vault no-op`).toEqual([1.23, 0.45, 0.67])
    }
    // Obsidian regime 4 lightning stays strictly silent even at storminess = 0.9.
    for (let i = 0; i < 200; i++) {
      expect(fireStormCharge(4, 5, 0.9, 1798675000 + i / 10, 1).flash).toBe(0)
    }
    // shaftLook: Fire regimes 3 & 4 get FIRE_COSMIC_SHAFT_LOOK; Obsidian regime 3 stays default SHAFT_LOOKS[1], regime 4 stays SHAFT_LOOKS[3].
    applyPlanet('obsidian', 1, { source: 'preset' })
    params.set(volcanicSkyRegime.def.id, 3)
    expect(shaftLook()).toBe(SHAFT_LOOKS[1])
    params.set(volcanicSkyRegime.def.id, 4)
    expect(shaftLook()).toBe(SHAFT_LOOKS[3])
    applyPlanet('volcanic', 397952, { source: 'preset' })
    params.set(volcanicSkyRegime.def.id, 3)
    expect(shaftLook()).toBe(FIRE_COSMIC_SHAFT_LOOK)
    params.set(volcanicSkyRegime.def.id, 4)
    expect(shaftLook()).toBe(FIRE_COSMIC_SHAFT_LOOK)
    expect(FIRE_COSMIC_SHAFT_LOOK.open).toBeLessThan(0.08)
    expect(FIRE_COSMIC_SHAFT_LOOK.fill).toBeLessThan(0.2)
    // The lit volume never reads `open`: its light is glow times mist, which painted brown haze over the midday sky (#1813).
    expect(FIRE_COSMIC_SHAFT_LOOK.glow * FIRE_COSMIC_SHAFT_LOOK.mist).toBeLessThan(0.1)
    // A storm's ash takes the sun's light again, and the air thickens with it without a step.
    // Everyday weather keeps the thin air: the check above runs at the default storminess.
    let last = 0
    for (let s = 0.5; s <= 0.921; s += 0.02) {
      params.set(storminess.def.id, s)
      const look = shaftLook(), lit = look.glow * look.mist
      expect(lit).toBeGreaterThanOrEqual(last - 1e-9)
      if (last) expect(lit - last).toBeLessThan(0.09)
      last = lit
    }
    expect(last).toBeGreaterThan(0.5)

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

    // Storm escalates supercell and hides daytime stars completely behind storm ash.
    fireCosmicState(vec, 0, 0.9, 0.5, 1)
    const storm = [...vec.v]
    expect(storm[1]).toBeGreaterThan(0.9)
    expect(storm[3]).toBe(0)

    // Clear midday: a blue horizon glow under a near black dome whose own light leans violet, not green (#1813).
    const clear = { x: 1, y: 0, z: 0 }, rim: [number, number, number] = [0, 0, 0], top: [number, number, number] = [0, 0, 0]
    applyFireCosmicVault([0.5, 0.35, 1], 0.02, clear, 0.84, 1, rim)
    applyFireCosmicVault([0.5, 0.35, 1], 0.9, clear, 0.84, 1, top)
    expect(rim[2]).toBeGreaterThan(rim[0] * 3)
    expect(Math.max(...top)).toBeLessThan(Math.max(...rim) * 0.06)
    expect(top[1]).toBeLessThan(Math.min(top[0], top[2]))
    // In a full storm the ash keeps its own colours: the scattered light is tinted as it is, not as plain brightness.
    const ash: [number, number, number] = [0, 0, 0]
    applyFireCosmicVault([1, 0, 0], 0.9, { x: 1, y: 1, z: 0 }, 0.84, 1, ash)
    expect(ash[0]).toBeGreaterThan(0.05)
    expect(ash[1]).toBeLessThan(0.01)
    expect(fireVaultHorizonShare(0)).toBeGreaterThan(fireVaultHorizonShare(0.5))
    expect(fireVaultHorizonShare(0.5)).toBeGreaterThan(fireVaultHorizonShare(1))
    // Clear-weather Fire hemisphere fill boost raises midday/afternoon shade while leaving dusk, night, and non-Fire untouched.
    expect(fireClearFillBoost(0, 0.806)).toBeGreaterThan(3.5)
    expect(fireClearFillBoost(0, 0.331)).toBeGreaterThan(1.4)
    expect(fireClearFillBoost(0, 0.331)).toBeLessThan(1.7)
    expect(fireClearFillBoost(0, 0.14)).toBe(1)
    expect(fireClearFillBoost(0, -0.2)).toBe(1)
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(fireClearFillBoost(look, 0.85), `look ${look} clear fill boost`).toBe(1)
    }
    // Fire low-sun horizon fill damper leaves 12:00, 13:52, 17:21 (sunY = 0.331) and every non-Fire world bit-for-bit untouched.
    expect(fireLowSunFillScale(0, 0.806)).toBe(1)
    expect(fireLowSunFillScale(0, 0.331)).toBe(1)
    expect(fireLowSunFillScale(0, 0.174)).toBeLessThan(1)
    expect(fireLowSunFillScale(0, 0.174)).toBeGreaterThan(0.58)
    expect(fireLowSunFillScale(0, 0.05)).toBeCloseTo(0.58, 6)
    for (const look of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      expect(fireLowSunFillScale(look, 0.05), `look ${look} low-sun fill scale`).toBe(1)
    }
    const sampleDirYs = [0.02, 0.12, 0.24, 0.36, 0.55, 0.80]
    let prevR = Infinity, prevG = Infinity, prevB = Infinity
    for (const dy of sampleDirYs) {
      const vOut: [number, number, number] = [0, 0, 0]
      applyFireCosmicVault([1, 1, 1], dy, { x: 1, y: 0, z: 0 }, 0.84, 1, vOut)
      expect(vOut[0], `monotonic R at dirY=${dy}`).toBeLessThanOrEqual(prevR + 1e-6)
      expect(vOut[1], `monotonic G at dirY=${dy}`).toBeLessThanOrEqual(prevG + 1e-6)
      expect(vOut[2], `monotonic B at dirY=${dy}`).toBeLessThanOrEqual(prevB + 1e-6)
      prevR = vOut[0]; prevG = vOut[1]; prevB = vOut[2]
    }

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
    expect(calmMult.rays).toBeGreaterThan(0.95)
    expect(stormMult.rays).toBeLessThan(calmMult.rays)
  })

  it('keeps Environment horizon fog and sky.haze.mid in parity with tinted sky across noon, dusk, and storm', () => {
    applyPlanet('volcanic', 397952, { timeOfDay: 12 })
    params.set('sun.dayLength', 0)
    // Disable planetary atmosphere blend so raw horizonColors matches the flat-sky reference directly.
    params.set('sky.planetaryAtmo', 0)
    let sunY = 0.836
    vi.spyOn(orbit, 'surfaceSky').mockImplementation((_id, _t, _h, _lat, _az, sun) => {
      sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - sunY * sunY)), sunY, 0)
      return []
    })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(-657.1, 148.9, -1019.1)
    const env = createEnvironment(
      { scene, camera, renderer: { toneMappingExposure: 0.4 }, worldDrawDue: () => false } as unknown as Game,
      { size: 2048, heightAt: () => 80, summit: () => ({ x: 0, rimHeight: 540, z: 0 }) } as unknown as Terrain,
    )
    try {
      const sky = scene.children.find((o): o is AlienSkyMesh => o instanceof AlienSkyMesh)!
      for (const [label, sy, st] of [['noon', 0.836, 0.15], ['dusk', 0.04, 0.2], ['storm', 0.35, 0.9]] as const) {
        sunY = sy
        params.set(storminess.def.id, st)
        for (let i = 0; i < 4; i++) env.update!(1 / 60, i / 60)
        const sun: [number, number, number] = [Math.sqrt(Math.max(0, 1 - sy * sy)), sy, 0]
        const raw = horizonColors(sun, currentSkyParams())
        const expectedSide: [number, number, number] = [0, 0, 0]
        applyFireCosmicVault(raw.side, 0, sky.volcanicCosmic.value, sy, sky.volcanicVent.value.w, expectedSide)
        const hazeSide = sky.haze.side.value as THREE.Vector3
        const actualSide = [
          hazeSide.x - fogLighting.scatter.x,
          hazeSide.y - fogLighting.scatter.y,
          hazeSide.z - fogLighting.scatter.z,
        ]
        const stormAshDim = sky.volcanicCosmic.value.y > 0.001
          ? 1 - 0.52 * sky.volcanicCosmic.value.y * sky.volcanicVent.value.w
          : 1
        // sky.haze.side (minus fogLighting.scatter) matches the shared CPU/GPU vault-tinted horizon (and storm ash dimming) within 2% on every channel.
        for (let ch = 0; ch < 3; ch++) {
          const capExp = Math.min(8, expectedSide[ch] * stormAshDim)
          expect(Math.abs(actualSide[ch] - capExp), `${label} ch ${ch}`).toBeLessThan(Math.max(0.01, capExp * 0.02))
        }
        // In storm, horizon fog is substantially darker than raw untinted sky (no pale spires!).
        if (label === 'storm') {
          expect(actualSide[1]).toBeLessThan(raw.side[1] * 0.45)
        }
      }
    } finally {
      env.dispose?.()
    }
  }, 60_000)

  it('drives daytime star/nebula visibility, storm star hiding, and amber-magenta night ionosphere aurora in Environment', () => {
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
      { scene, camera, renderer: { toneMappingExposure: 0.4 }, worldDrawDue: () => false } as unknown as Game,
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
      expect(sky.milkyWay.value).toBeGreaterThan(0.1)
      const calmDensity = sky.volcanicFill.value.w
      const calmGlow = sky.volcanicKey.value.w

      // Active storm (?weather=0.9): supercell escalation raises density/underglow and hides stars & Milky Way.
      params.set(storminess.def.id, 0.9)
      for (let i = 0; i < 4; i++) env.update!(1 / 60, 10 + i / 60)
      expect(sky.volcanicCosmic.value.y).toBeGreaterThan(0.85)
      expect(sky.volcanicCosmic.value.w).toBe(0)
      expect(sky.starBrightness.value).toBe(0)
      expect(sky.daylightStarGain.value).toBe(0)
      expect(sky.milkyWay.value).toBe(0)
      expect(sky.volcanicFill.value.w).toBeGreaterThan(calmDensity * 1.25)
      expect(sky.volcanicKey.value.w).toBeGreaterThan(calmGlow * 1.25)

      // Night ionosphere aurora (sunY = -0.65): luminous coral-magenta hem to deep violet curtains active.
      sunY = -0.65
      params.set(storminess.def.id, 0.25)
      for (let i = 0; i < 4; i++) env.update!(1 / 60, 20 + i / 60)
      expect(sky.auroraColorA.value.x).toBeGreaterThan(0.85)
      expect(sky.auroraColorA.value.z).toBeGreaterThan(0.45)
      expect(sky.auroraColorA.value.y).toBeLessThan(0.45)
      expect(sky.auroraColorB.value.x).toBeGreaterThan(0.65)
      expect(sky.auroraColorB.value.z).toBeGreaterThan(0.85)
      expect(sky.auroraColorB.value.y).toBeLessThan(0.30)
      expect(sky.aurora.gate.value).toBeGreaterThan(0.1)
    } finally {
      env.dispose?.()
    }
  }, 60_000)

  it('keeps non-Fire sky.haze.mid bit-identical to pre-#1695 cap-before-blend order when components exceed FOG_MAX', () => {
    const flat: [number, number, number] = [16, 4, 2] // exceeds FOG_MAX (8) -> capped to [8, 2, 1]
    const atmo: [number, number, number] = [2, 12, 4] // exceeds FOG_MAX (8) -> capped to [4/3, 8, 8/3]
    const atmoWarm: [number, number, number] = [10, 6, 2] // exceeds FOG_MAX (8) -> capped to [8, 4.8, 1.6]
    const leftAir = 0.4
    const groundWarmMix = 0.35
    const out: [number, number, number] = [0, 0, 0]
    resolveMidHazeRgb(flat, atmo, atmoWarm, leftAir, groundWarmMix, false, { x: 0, y: 0, z: 0 }, 0.6, 0, out)

    // Exact pre-#1695 cap-each-before-blend reference:
    const cap = (c: readonly [number, number, number]): [number, number, number] => {
      const m = Math.max(c[0], c[1], c[2])
      return m > 8 ? [c[0] * (8 / m), c[1] * (8 / m), c[2] * (8 / m)] : [c[0], c[1], c[2]]
    }
    const cFlat = cap(flat)
    const cAtmo = cap(atmo)
    const cWarm = cap(atmoWarm)
    const expected: [number, number, number] = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
      const midAtmo = cAtmo[i] + (cWarm[i] - cAtmo[i]) * groundWarmMix
      expected[i] = cFlat[i] + (midAtmo - cFlat[i]) * leftAir
    }
    // Bit-identical IEEE-754 floats (and strictly different from blend-then-cap).
    expect(out[0]).toBe(expected[0])
    expect(out[1]).toBe(expected[1])
    expect(out[2]).toBe(expected[2])
    const wrongBlendThenCap = cap([
      flat[0] + (atmo[0] + (atmoWarm[0] - atmo[0]) * groundWarmMix - flat[0]) * leftAir,
      flat[1] + (atmo[1] + (atmoWarm[1] - atmo[1]) * groundWarmMix - flat[1]) * leftAir,
      flat[2] + (atmo[2] + (atmoWarm[2] - atmo[2]) * groundWarmMix - flat[2]) * leftAir,
    ])
    expect(Math.abs(out[0] - wrongBlendThenCap[0])).toBeGreaterThan(0.5)
  })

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
      // A phone draws the leaner galactic clouds (#1813).
      params.set(qualityProfile.def.id, 1)
      params.set(qualityLevel.def.id, 2)
      params.applySnapshot(presetFor(2, 'mobile'), 'preset')
      sky.syncShaderFeatures()
      const phone = buildStages(sky, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      expect(shaderScopeErrors(phone.vertex, phone.fragment, 'wgsl').filter(e => !e.includes("reserved keyword 'out'"))).toEqual([])
    } finally {
      sky.geometry.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  }, 60_000)
})
