/**
 * Regression tests for #1692: Desert SandGusts default calm feel and live storm synchronization.
 *   - Default fair-weather drop-in (storminess = 0.5, clear sky) is clearly visible yet slow,
 *     graceful, subtle, and low-hugging compared to an active storm.
 *   - Density, drift speed, opacity, veil scale, and vertical lift height scale monotonically
 *     with storminess and local moving storm cells (`weather.at(...)`), with finite bounds.
 *   - Non-Desert/Mars worlds stay strictly inactive (0 B VRAM, hidden, 0 instances).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, sandGusts } from '../../shared/params'
import { roomSeconds } from '../../src/core/clock'
import { flashSwitches } from '../../src/core/flashSwitches'
import { LOOK_DESERT_SAND } from '../../src/world/terrain/aeolianSand'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { RECOMMENDED_STORMINESS, storminess } from '../../src/world/weather/params'
import {
  SAND_GRAIN_BASE_ALPHA_STORM, SAND_GRAIN_MAX_FULL_LENGTH, SAND_GRAIN_NEAR_FADE_END,
  SAND_GRAIN_NEAR_FADE_START, SAND_GUST_BOX_SPAN, SAND_GUST_COUNTS, SAND_PHASE_RATES, SandGusts,
  localStormFromWeather, sandGustInstanceCount, sandGustInstanceRole, sandGustParticleXZ,
  sandGustPhasesAt, sandGustStormProfile,
} from '../../src/world/weather/SandGusts'
import { emptyWeather } from '../../src/world/weather/weatherState'
import { setWeatherClock, weatherTime } from '../../src/world/weather/wind'

const savedStorminess = storminess.value
const savedSandGusts = sandGusts.value
const savedSandCraft0 = flashSwitches.sandCraft0
const savedAtmo = worldAtmosphere.value

afterEach(() => {
  params.set(storminess.def.id, savedStorminess)
  params.set(sandGusts.def.id, savedSandGusts)
  params.set(worldAtmosphere.def.id, savedAtmo)
  flashSwitches.sandCraft0 = savedSandCraft0
  setWeatherClock(roomSeconds)
})

describe('#1692 storm-synchronized Desert SandGusts', () => {
  it('keeps calm and default fair-weather drop-in slow, subtle, and low, and scales monotonically into active storm', () => {
    const levels = [
      sandGustStormProfile(0.0, 0.0, 0.0),
      sandGustStormProfile(RECOMMENDED_STORMINESS, 0.53, 0.0),
      sandGustStormProfile(0.70, 0.74, 0.0),
      sandGustStormProfile(0.90, 0.96, 0.0),
      sandGustStormProfile(1.0, 1.0, 0.0),
    ]

    for (const p of levels) {
      for (const v of Object.values(p)) {
        expect(Number.isFinite(v)).toBe(true)
      }
      expect(p.storm).toBeGreaterThanOrEqual(0)
      expect(p.storm).toBeLessThanOrEqual(1)
    }

    // Strict monotonic growth from calm -> default -> moderate -> active storm -> gale.
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i].storm).toBeGreaterThan(levels[i - 1].storm)
      expect(levels[i].densityShare).toBeGreaterThan(levels[i - 1].densityShare)
      expect(levels[i].driftSpeed).toBeGreaterThan(levels[i - 1].driftSpeed)
      expect(levels[i].liftScale).toBeGreaterThan(levels[i - 1].liftScale)
      expect(levels[i].veilScale).toBeGreaterThan(levels[i - 1].veilScale)
      expect(levels[i].opacity).toBeGreaterThan(levels[i - 1].opacity)
      expect(levels[i].gustPace).toBeGreaterThan(levels[i - 1].gustPace)
    }

    // Default drop-in stays gentle, slow, low-hugging, and much subtler than an active storm.
    const def = levels[1]
    const activeStorm = levels[3]
    expect(def.driftSpeed).toBeLessThan(3.0)
    expect(def.opacity).toBeGreaterThanOrEqual(0.28)
    expect(def.opacity).toBeLessThan(0.48)
    expect(def.densityShare).toBeGreaterThanOrEqual(0.65)
    expect(def.densityShare).toBeLessThan(0.82)
    expect(def.liftScale).toBeLessThan(2.0)

    // Active storm delivers clearly higher sand density, speed, opacity, and vertical lift off the dunes.
    expect(activeStorm.driftSpeed).toBeGreaterThan(def.driftSpeed * 2.5)
    expect(activeStorm.liftScale).toBeGreaterThan(def.liftScale * 3.5)
    expect(activeStorm.densityShare).toBeGreaterThan(0.92)
    expect(activeStorm.opacity).toBeGreaterThan(0.80)

    // Non-finite inputs clamp cleanly without NaN propagation.
    const safe = sandGustStormProfile(Number.NaN, Number.POSITIVE_INFINITY, -5)
    expect(Number.isFinite(safe.storm + safe.driftSpeed + safe.liftScale + safe.opacity)).toBe(true)
    expect(safe.storm).toBe(0)
  })

  it('amplifies density, speed, opacity, and vertical lift from both weather.storminess and local moving storm cells', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(12, 16, 12)
    let look = LOOK_DESERT_SAND
    const localWeather = emptyWeather()
    const ground = {
      size: 512,
      heightAt: () => 12,
      liquidHeightAt: () => -50,
      lookIndex: () => look,
    }
    const sky = {
      sunColor: new T.Color(1, 0.94, 0.82),
      lightDirection: new T.Vector3(0.4, 0.8, 0.4).normalize(),
      horizonColor: new T.Color(0.85, 0.78, 0.65),
      weather: {
        at: (_x: number, _z: number, _t?: number, out = emptyWeather()) => Object.assign(out, localWeather),
      },
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      // 1. Default calm drop-in (storminess = 0.5, clear local sky).
      params.set(storminess.def.id, RECOMMENDED_STORMINESS)
      gusts.update(0)
      const calm = gusts.liveStormState
      expect(gusts.mesh.visible).toBe(true)
      expect(calm.instanceCount).toBeGreaterThan(SAND_GUST_COUNTS.full * 0.65)
      expect(calm.instanceCount).toBeLessThan(SAND_GUST_COUNTS.full * 0.85)
      expect(calm.driftSpeed).toBeLessThan(3.0)
      expect(calm.liftScale).toBeLessThan(2.0)

      // 2. Local moving storm cell passes overhead even at default global storminess.
      localWeather.solid = 0.92
      localWeather.kind = 0.85
      localWeather.rain = 0.75
      localWeather.windX = 24
      localWeather.windZ = 10
      expect(localStormFromWeather(localWeather)).toBeGreaterThan(0.7)
      for (let i = 0; i < 40; i++) gusts.update(0.1)
      const cell = gusts.liveStormState
      expect(cell.instanceCount).toBeGreaterThan(calm.instanceCount * 1.15)
      expect(cell.liftScale).toBeGreaterThan(calm.liftScale * 2.5)
      expect(cell.driftSpeed).toBeGreaterThan(calm.driftSpeed * 1.8)
      expect(cell.effectiveOpacity).toBeGreaterThan(calm.effectiveOpacity * 1.4)

      // 3. Global active storm (weather.storminess = 0.95) reaches near-full density and tall vertical lift.
      Object.assign(localWeather, emptyWeather())
      params.set(storminess.def.id, 0.95)
      gusts.update(0)
      const storm = gusts.liveStormState
      expect(storm.instanceCount).toBe(sandGustInstanceCount(2, false, storm.densityShare))
      expect(storm.instanceCount).toBeGreaterThan(SAND_GUST_COUNTS.full * 0.95)
      expect(storm.liftScale).toBeGreaterThan(6.5)

      // 4. Leaving Desert hides gusts and frees heightfield VRAM.
      look = LOOK_GLACIAL
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(false)
      expect(gusts.heightBytes).toBe(0)
    } finally {
      gusts.dispose()
    }
  })

  it('prevents phase explosion when ramping storm 0.17 -> 1.0 after 600 s via dual-clock integration (#1692 v2)', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(40, 18, 40)
    const ground = {
      size: 1024,
      heightAt: () => 12,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const sky = {
      sunColor: new T.Color(1, 0.94, 0.82),
      lightDirection: new T.Vector3(0.4, 0.8, 0.4).normalize(),
      horizonColor: new T.Color(0.85, 0.78, 0.65),
    }

    let nowSec = 0
    setWeatherClock(() => nowSec)
    params.set(sandGusts.def.id, 2)
    params.set(storminess.def.id, RECOMMENDED_STORMINESS)
    flashSwitches.sandCraft0 = false

    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      // Accumulate 600 s of calm/default play (storm ~0.17) before triggering a storm ramp.
      gusts.update(0)
      const calmStorm = gusts.liveMotionState.storm
      expect(calmStorm).toBeGreaterThan(0.08)
      expect(calmStorm).toBeLessThan(0.30)
      for (let i = 0; i < 3000; i++) {
        nowSec += 0.2
        gusts.update(0.2)
      }
      expect(gusts.liveMotionState.clockSec).toBeCloseTo(600, 1)

      // Ramp storminess to 1.0 and step 0.1 s at a time; no phase may jump or exceed its planned rate.
      params.set(storminess.def.id, 1.0)
      const h2 = 0.73
      const h3 = 0.41
      let prev = sandGustPhasesAt(gusts.liveMotionState.clockSec, gusts.liveMotionState.stormClockSec, h2, h3)

      const maxSwayRate = SAND_PHASE_RATES.swayBase + SAND_PHASE_RATES.swayStorm
      const maxGustRate = SAND_PHASE_RATES.gustBase + SAND_PHASE_RATES.gustStorm
      const maxHopRate = SAND_PHASE_RATES.hopBase + h2 * SAND_PHASE_RATES.hopSpread + SAND_PHASE_RATES.hopStorm
      const maxBendRate = SAND_PHASE_RATES.bendBase + SAND_PHASE_RATES.bendStorm

      for (let step = 0; step < 60; step++) {
        const dt = 0.1
        nowSec += dt
        gusts.update(dt)
        const m = gusts.liveMotionState
        const next = sandGustPhasesAt(m.clockSec, m.stormClockSec, h2, h3)

        const dSway = (next.sway - prev.sway) / dt
        const dGust = (next.gustTime - prev.gustTime) / dt
        const dHop = (next.hop - prev.hop) / dt
        const dBend = (next.bend - prev.bend) / dt

        expect(dSway).toBeGreaterThanOrEqual(SAND_PHASE_RATES.swayBase - 1e-6)
        expect(dSway).toBeLessThanOrEqual(maxSwayRate + 1e-6)
        expect(dGust).toBeGreaterThanOrEqual(SAND_PHASE_RATES.gustBase - 1e-6)
        expect(dGust).toBeLessThanOrEqual(maxGustRate + 1e-6)
        expect(dHop).toBeGreaterThanOrEqual(SAND_PHASE_RATES.hopBase + h2 * SAND_PHASE_RATES.hopSpread - 1e-6)
        expect(dHop).toBeLessThanOrEqual(maxHopRate + 1e-6)
        expect(dBend).toBeGreaterThanOrEqual(SAND_PHASE_RATES.bendBase - 1e-6)
        expect(dBend).toBeLessThanOrEqual(maxBendRate + 1e-6)

        prev = next
      }
      expect(gusts.liveMotionState.storm).toBeGreaterThan(0.95)
    } finally {
      gusts.dispose()
    }
  })

  it('eliminates wind-turn lever-arm velocity at 1,100 m from origin via fixed world-axis grid (#1692 v2)', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    // Far from world origin (~1,556 m radius): a rotating grid centered at (0,0) would whip particles > 40 m/s.
    camera.position.set(1100, 20, 1100)
    const ground = {
      size: 4096,
      heightAt: () => 12,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const sky = {
      sunColor: new T.Color(1, 0.94, 0.82),
      lightDirection: new T.Vector3(0.4, 0.8, 0.4).normalize(),
      horizonColor: new T.Color(0.85, 0.78, 0.65),
    }

    let nowSec = 10
    setWeatherClock(() => nowSec)
    params.set(sandGusts.def.id, 2)
    params.set(storminess.def.id, RECOMMENDED_STORMINESS)
    flashSwitches.sandCraft0 = false

    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      gusts.update(0)
      const s0 = gusts.liveMotionState
      const heading0 = s0.liveHeading
      const base0 = s0.baseHeading

      // Jump weather time by 180 s so live prevailingWindHeading swings appreciably while dt stays 0.1 s.
      nowSec += 180
      expect(weatherTime()).toBe(190)
      const dt = 0.1
      gusts.update(dt)
      const s1 = gusts.liveMotionState

      // Live heading turned, while stationary base heading stayed fixed (no gust-wave lever arm).
      expect(Math.abs(s1.liveHeading - heading0)).toBeGreaterThan(0.05)
      expect(s1.baseHeading).toBe(base0)

      const wrapDelta = (d: number): number => {
        const w = ((d + SAND_GUST_BOX_SPAN * 0.5) % SAND_GUST_BOX_SPAN + SAND_GUST_BOX_SPAN) % SAND_GUST_BOX_SPAN
        return w - SAND_GUST_BOX_SPAN * 0.5
      }

      // Check both grains (isVeil=0) and veils (isVeil=1) across several deterministic hash tuples.
      const samples = [
        { h0: 0.15, h1: 0.22, h2: 0.31, h3: 0.44, isVeil: 0 },
        { h0: 0.68, h1: 0.81, h2: 0.12, h3: 0.91, isVeil: 0 },
        { h0: 0.42, h1: 0.55, h2: 0.77, h3: 0.25, isVeil: 1 },
        { h0: 0.89, h1: 0.14, h2: 0.63, h3: 0.84, isVeil: 1 },
      ]
      for (const sample of samples) {
        const p0 = sandGustParticleXZ(sample.h0, sample.h1, sample.h2, sample.h3, sample.isVeil, s0, camera.position.x, camera.position.z)
        const p1 = sandGustParticleXZ(sample.h0, sample.h1, sample.h2, sample.h3, sample.isVeil, s1, camera.position.x, camera.position.z)

        // Compare pure drift displacement (without organic sway) and total displacement against driftSpeed.
        const totalSpeed = Math.hypot(wrapDelta(p1.wx - p0.wx), wrapDelta(p1.wz - p0.wz)) / dt
        const driftStepSpeed = Math.hypot(s1.driftX - s0.driftX, s1.driftZ - s0.driftZ) / dt
        const maxSwaySpeed = (SAND_PHASE_RATES.swayBase + SAND_PHASE_RATES.swayStorm) * (0.95 + 0.85)
        expect(driftStepSpeed).toBeLessThanOrEqual(s1.driftSpeed + 1e-6)
        expect(totalSpeed).toBeLessThanOrEqual(s1.driftSpeed * p1.speedScale + maxSwaySpeed + 1e-4)

        // Gust phase at (1100, 1100) also stays strictly bounded with zero world-origin lever arm.
        const gustRate = Math.abs(p1.gustPhase - p0.gustPhase) / dt
        expect(gustRate).toBeLessThanOrEqual(SAND_PHASE_RATES.gustBase + SAND_PHASE_RATES.gustStorm + 0.5)
      }
    } finally {
      gusts.dispose()
    }
  })

  it('caps foreground storm grain streaks cleanly and keeps Mars visibly active under thin default air (#1692 v2)', () => {
    // Softened foreground storm grain caps per Atmospherics review.
    expect(SAND_GRAIN_MAX_FULL_LENGTH).toBeLessThanOrEqual(0.35 + 1e-6)
    expect(SAND_GRAIN_BASE_ALPHA_STORM).toBeLessThanOrEqual(0.18 + 1e-6)
    expect(SAND_GRAIN_NEAR_FADE_START).toBeGreaterThanOrEqual(5.0)
    expect(SAND_GRAIN_NEAR_FADE_END).toBeGreaterThanOrEqual(10.0)

    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(0, 18, 0)
    const ground = {
      size: 1024,
      heightAt: () => 12,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_MARS,
    }
    const sky = {
      sunColor: new T.Color(1, 0.90, 0.78),
      lightDirection: new T.Vector3(0.4, 0.8, 0.4).normalize(),
      horizonColor: new T.Color(0.75, 0.55, 0.42),
    }

    params.set(sandGusts.def.id, 2)
    params.set(storminess.def.id, RECOMMENDED_STORMINESS)
    params.set('world.atmosphere', 0.32) // Ares IV default thin atmosphere
    flashSwitches.sandCraft0 = false

    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      gusts.update(0)
      expect(gusts.mesh.visible).toBe(true)
      // Mars default thin air stays gently visible (> 0.30 effective opacity) instead of turning empty.
      expect(gusts.liveStormState.effectiveOpacity).toBeGreaterThan(0.32)
      expect(gusts.liveStormState.effectiveOpacity).toBeLessThan(0.60)

      // Zero atmosphere cleanly hides Mars gusts.
      params.set('world.atmosphere', 0)
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(false)
    } finally {
      gusts.dispose()
    }

    // Night desert wisps retain a gentle moonlit/starlit visibility lift without altering daytime opacity.
    const desertGround = {
      size: 1024,
      heightAt: () => 12,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const nightSky = {
      sunColor: new T.Color(0.65, 0.72, 0.85), // Moonlight color remains bright even at night
      lightDirection: new T.Vector3(0.3, 0.5, -0.7).normalize(),
      horizonColor: new T.Color(0.85, 0.78, 0.65),
    }
    params.set('world.atmosphere', 1)
    const nightGusts = new SandGusts({ scene, camera }, desertGround, nightSky)
    try {
      nightGusts.update(0)
      const dayOp = nightGusts.liveStormState.effectiveOpacity
      nightSky.horizonColor.setRGB(0.01, 0.015, 0.025)
      nightGusts.update(0)
      const nightOp = nightGusts.liveStormState.effectiveOpacity
      expect(nightOp).toBeGreaterThan(dayOp * 1.2)
      expect(nightOp).toBeLessThan(0.75)
    } finally {
      nightGusts.dispose()
    }
  })

  it('keeps every instance role and speedScale fixed for life across storm 0, 0.17, 0.5, and 1 in both tiers (#1692 v4)', () => {
    const storms = [0, 0.17, 0.5, 1] as const
    const tiers = [
      { tier: 1, cap: SAND_GUST_COUNTS.light, expectedVeils: 203, expectedStormGrains: 277 },
      { tier: 2, cap: SAND_GUST_COUNTS.full, expectedVeils: 540, expectedStormGrains: 740 },
    ] as const

    for (const { tier, cap, expectedVeils, expectedStormGrains } of tiers) {
      // Every slot 0..cap-1 keeps the exact same role and speedScale across all storm levels.
      for (let idx = 0; idx < cap; idx++) {
        const baseRole = sandGustInstanceRole(idx, cap)
        const h0 = (idx * 0.1031 + 0.713) % 1
        const h1 = (idx * 0.11369 + h0 * 19.37) % 1
        const h2 = (idx * 0.13787 + h1 * 31.19) % 1
        const h3 = (h0 * 43.73 + h2 * 17.21) % 1
        for (const storm of storms) {
          const role = sandGustInstanceRole(idx, cap)
          expect(role.isVeil).toBe(baseRole.isVeil)
          expect(role.speedScale).toBe(baseRole.speedScale)
          const placed = sandGustParticleXZ(h0, h1, h2, h3, role.isVeil, {
            clockSec: 600,
            stormClockSec: 120,
            driftX: 1484,
            driftZ: 310,
            baseHeading: 0.4,
            storm,
          }, 120, 40)
          expect(placed.speedScale).toBeCloseTo(baseRole.speedScale, 12)
        }
      }

      const countRoles = (activeCount: number) => {
        let veils = 0
        let grains = 0
        for (let idx = 0; idx < activeCount; idx++) {
          if (sandGustInstanceRole(idx, cap).isVeil === 1) veils++
          else grains++
        }
        return { veils, grains }
      }

      // Default fair-weather active count (storm = 0.17 -> densityShare = 0.7344): mostly veils.
      const defaultCount = sandGustInstanceCount(tier, false, 0.68 + 0.32 * 0.17)
      const defTotals = countRoles(defaultCount)
      expect(defTotals.veils).toBe(expectedVeils)
      expect(defTotals.veils).toBeGreaterThan(defTotals.grains)

      // Full storm active count (storm = 1.0 -> cap): exact same veils, storm adds only grains.
      const stormCount = sandGustInstanceCount(tier, false, 1.0)
      expect(stormCount).toBe(cap)
      const stormTotals = countRoles(stormCount)
      expect(stormTotals.veils).toBe(expectedVeils)
      expect(stormTotals.grains).toBe(expectedStormGrains)
      expect(stormTotals.veils + stormTotals.grains).toBe(cap)
      expect(stormTotals.grains - defTotals.grains).toBe(stormCount - defaultCount)
    }
  })
})
