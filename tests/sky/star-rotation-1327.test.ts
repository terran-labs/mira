/**
 * Issue #1327 invariants: starfield rotation is decoupled from `sun.nightShare`'s
 * night-compression warp and from spatial longitude driving spin, so stars always move at
 * one constant, slow, graceful sidereal pace across midnight, pre-sunrise, sunrise, and noon.
 */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createEnvironment } from '../../src/world/Environment'
import type { Terrain } from '../../src/world/Terrain'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  ORBIT_DEFAULT, STAR_DAY_MIN_SECONDS, STAR_DAY_SCALE, bindDayClock, currentHour,
  currentSiderealHour, effectiveDayLength, hourAt, planetDayLength, setDayClock,
  siderealHourAt, starDayLength,
} from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunNightShare } from '../../src/world/sky/dayParams'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { terminatorLive } from '../../src/world/sky/terminator'

const DEG_PER_RAD = 180 / Math.PI
const SIZE = 2048

function starFrameAngleDeg(a: readonly number[], b: readonly number[]): number {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  return Math.acos(Math.min(1, Math.max(-1, dot))) * DEG_PER_RAD
}

function solarRateDegPerSec(anchorHour: number, dayLength: number, nightShare: number): number {
  const t0 = 1_800_000_000
  const dt = 0.5
  const h0 = hourAt(anchorHour, t0, dayLength, t0, nightShare)
  const h1 = hourAt(anchorHour, t0, dayLength, t0 + dt, nightShare)
  const dh = (((h1 - h0) % 24) + 24) % 24
  return (dh * 15) / dt
}

function siderealRateDegPerSec(anchorHour: number, dayLength: number): number {
  const t0 = 1_800_000_000
  const dt = 0.5
  const h0 = siderealHourAt(anchorHour, t0, dayLength, t0)
  const h1 = siderealHourAt(anchorHour, t0, dayLength, t0 + dt)
  const dh = (((h1 - h0) % 24) + 24) % 24
  return (dh * 15) / dt
}

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  terminatorLive.on = 0
})

describe('#1327 slow, constant-rate sidereal star rotation', () => {
  it('runs at one constant, slow angular rate (<= 0.10 deg/s) across every planet and hour, decoupled from sun.nightShare', () => {
    expect(STAR_DAY_SCALE).toBe(3)
    expect(STAR_DAY_MIN_SECONDS).toBe(3600)
    expect(starDayLength(0)).toBe(0)
    expect(starDayLength(-1)).toBe(0)
    expect(starDayLength(Number.NaN)).toBe(0)

    const hours = [0, 4.5, 5.25, 5.75, 6, 12, 18, 23.75]
    for (const planet of PLANETS) {
      for (const dayLen of [planetDayLength(planet.id), effectiveDayLength(ORBIT_DEFAULT, planet.id)]) {
        const expectedRate = 360 / starDayLength(dayLen)
        expect(expectedRate, `${planet.id} (${dayLen}s)`).toBeGreaterThan(0)
        expect(expectedRate, `${planet.id} (${dayLen}s)`).toBeLessThanOrEqual(0.1000001)
        for (const h of hours) {
          expect(siderealRateDegPerSec(h, dayLen)).toBeCloseTo(expectedRate, 9)
        }
      }
    }

    // Alpine pre-sunrise contrast: old night-warped solar rate was ~5x-7x faster than sidereal.
    const alpineDay = planetDayLength('alpine')
    const alpineSidereal = siderealRateDegPerSec(5.25, alpineDay)
    const oldAt0430 = solarRateDegPerSec(4.5, alpineDay, 0.24)
    const oldAt0515 = solarRateDegPerSec(5.25, alpineDay, 0.24)
    expect(oldAt0430 / alpineSidereal).toBeGreaterThan(6.5)
    expect(oldAt0515 / alpineSidereal).toBeGreaterThan(4.5)
    expect(alpineSidereal).toBeLessThan(0.10)
  })

  it('stays continuous across midnight, solar day wraps, sidereal day wraps, negative elapsed, and huge timestamps', () => {
    const dayLen = planetDayLength('alpine')
    const starDay = starDayLength(dayLen)
    const t0 = 1_800_000_000
    const checkSmooth = (t: number) => {
      const a = siderealHourAt(23.95, t0, dayLen, t - 0.5)
      const b = siderealHourAt(23.95, t0, dayLen, t + 0.5)
      const dh = ((((b - a) % 24) + 36) % 24) - 12
      expect(dh).toBeCloseTo(24 / starDay, 9)
    }
    checkSmooth(t0)
    checkSmooth(t0 + dayLen)
    checkSmooth(t0 + starDay)
    checkSmooth(t0 + starDay * 100)
    checkSmooth(t0 - 1234.5)
    expect(Number.isFinite(siderealHourAt(5.25, t0, dayLen, t0 + 1e7))).toBe(true)
    expect(siderealHourAt(Number.NaN, t0, dayLen, t0 + 10)).toBeCloseTo(12 + (10 / starDay) * 24, 9)
    expect(siderealHourAt(5.25, t0, dayLen, Number.NaN)).toBe(5.25)
  })

  it('respects stopped clocks (dayLength = 0) and manual sun.timeOfDay slider scrubbing', () => {
    const saved = params.snapshot('all')
    let now = 1_800_000_000
    setDayClock(() => now)
    applyPlanet('alpine', 105754, { source: 'remote' })
    params.set(sunDayLength.def.id, 0, 'remote')
    params.set(sunTimeOfDay.def.id, 5.25, 'remote')
    params.set(sunDayEpoch.def.id, now, 'remote')
    const unbind = bindDayClock()
    try {
      expect(currentSiderealHour(now)).toBeCloseTo(5.25, 9)
      now += 600
      expect(currentSiderealHour(now)).toBeCloseTo(5.25, 9)

      // Scrubbing the Time of Day slider updates the star dome immediately and cleanly.
      params.set(sunTimeOfDay.def.id, 22.5, 'local')
      expect(currentSiderealHour(now)).toBeCloseTo(22.5, 9)

      // Resuming the clock drifts from the scrubbed hour at the slow sidereal pace.
      const alpineDay = planetDayLength('alpine')
      params.set(sunDayLength.def.id, alpineDay, 'local')
      const start = currentSiderealHour(now)
      now += 10
      const after10s = currentSiderealHour(now)
      const degMoved = (((after10s - start) % 24) + 24) % 24 * 15
      expect(degMoved).toBeCloseTo((360 / starDayLength(alpineDay)) * 10, 9)
    } finally {
      unbind()
      params.applySnapshot(saved)
    }
  })

  it('drives Environment terminatorLive.starFrame at constant <= 0.10 deg/s across pre-sunrise, noon, driving E/W, tile wrap, and pause/resume', () => {
    const saved = params.snapshot('all')
    let now = 1_800_000_000
    setDayClock(() => now)
    applyPlanet('alpine', 105754, { fresh: true })
    const alpineDay = planetDayLength('alpine')
    params.set(sunDayLength.def.id, alpineDay)
    params.set(sunNightShare.def.id, 0.24)
    params.set('sun.spatialScale', 1)
    params.set('sky.planetaryAtmo', 1)
    params.set('sky.orbitalTerminator', 1)

    const scene = new Scene()
    const camera = new PerspectiveCamera()
    camera.position.set(0, 20, 0)
    updateCurve(camera.position, SIZE)
    const game = { scene, camera, renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: SIZE, heightAt: () => 0 } as unknown as Terrain)

    try {
      const expectedRate = 360 / starDayLength(alpineDay)
      const measuredRates: number[] = []

      for (const h of [0, 4.5, 5.25, 5.75, 6, 12]) {
        params.set(sunTimeOfDay.def.id, h)
        env.update!(0, 0)
        const f0 = terminatorLive.starFrame.slice()
        // Frame must be orthonormal.
        const r0 = f0.slice(0, 3), r1 = f0.slice(3, 6), r2 = f0.slice(6, 9)
        const rows = [r0, r1, r2]
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
          expect(rows[i][0] * rows[j][0] + rows[i][1] * rows[j][1] + rows[i][2] * rows[j][2]).toBeCloseTo(i === j ? 1 : 0, 9)
        }
        now += 10
        env.update!(10, 0)
        const f1 = terminatorLive.starFrame.slice()
        const rate = starFrameAngleDeg(f0, f1) / 10
        measuredRates.push(rate)
        expect(rate, `stationary hour=${h}`).toBeCloseTo(expectedRate, 6)
        expect(rate, `stationary hour=${h}`).toBeLessThanOrEqual(0.10)
      }
      // Identical rate across night, pre-sunrise ramp, sunrise, and noon.
      expect(Math.max(...measuredRates) / Math.min(...measuredRates)).toBeCloseTo(1, 6)

      // Solar clock itself still runs the #808 night-compressed pace at 04:30.
      params.set(sunTimeOfDay.def.id, 4.5)
      const solarBefore = currentHour(now)
      now += 10
      const solarAfter = currentHour(now)
      const solarDegPerSec = ((((solarAfter - solarBefore) % 24) + 24) % 24) * 15 / 10
      expect(solarDegPerSec).toBeGreaterThan(0.6)

      // Driving east at 20 m/s under sun.spatialScale = 1 must NOT whip the stars.
      params.set(sunTimeOfDay.def.id, 5.25)
      camera.position.set(0, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const driveStart = terminatorLive.starFrame.slice()
      now += 10
      camera.position.set(200, 20, 0) // 20 m/s east over 10 s
      updateCurve(camera.position, SIZE)
      env.update!(10, 0)
      const driveEnd = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(driveStart, driveEnd) / 10).toBeCloseTo(expectedRate, 6)

      // Crossing the +/-1024 m tile wrap boundary introduces zero star seam jump.
      camera.position.set(1023.9, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const beforeWrap = terminatorLive.starFrame.slice()
      camera.position.set(-1023.9, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const afterWrap = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(beforeWrap, afterWrap)).toBeLessThan(1e-6)

      // Pause and resume catches up smoothly via starVisualClock without snapping on frame 1.
      camera.position.set(0, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0.016, 0)
      const prePause = terminatorLive.starFrame.slice()
      env.resumeVisualClock!(true)
      now += 120
      env.update!(0.016, 0)
      const firstResume = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(prePause, firstResume)).toBeLessThan(0.01)
      now += 2
      env.update!(2, 0)
      const settled = terminatorLive.starFrame.slice()
      const expectedAfterPause = (360 / starDayLength(alpineDay)) * 122
      expect(starFrameAngleDeg(prePause, settled)).toBeCloseTo(expectedAfterPause, 4)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })
})
