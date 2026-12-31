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
import { flashSwitches } from '../../src/core/flashSwitches'
import { LOOK_DESERT_SAND } from '../../src/world/terrain/aeolianSand'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { RECOMMENDED_STORMINESS, storminess } from '../../src/world/weather/params'
import {
  SAND_GUST_COUNTS, SandGusts, localStormFromWeather, sandGustInstanceCount, sandGustStormProfile,
} from '../../src/world/weather/SandGusts'
import { emptyWeather } from '../../src/world/weather/weatherState'

const savedStorminess = storminess.value
const savedSandGusts = sandGusts.value
const savedSandCraft0 = flashSwitches.sandCraft0

afterEach(() => {
  params.set(storminess.def.id, savedStorminess)
  params.set(sandGusts.def.id, savedSandGusts)
  flashSwitches.sandCraft0 = savedSandCraft0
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
    expect(def.densityShare).toBeLessThan(0.55)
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
      expect(calm.instanceCount).toBeGreaterThan(250)
      expect(calm.instanceCount).toBeLessThan(SAND_GUST_COUNTS.full * 0.6)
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
      expect(cell.instanceCount).toBeGreaterThan(calm.instanceCount * 1.5)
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
})
