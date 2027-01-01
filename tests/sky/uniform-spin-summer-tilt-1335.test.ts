/**
 * Issue #1335 invariants: constant planet spin + mild fixed summer tilt (~62/38 day/night).
 *
 * Proves:
 *  1. Strictly constant dHour/dt (zero time-warp across all 24 hours, all longitudes, and all
 *     legacy sun.nightShare values).
 *  2. Genuine spherical ~60-64% daylight / ~36-40% night at playable mid-latitudes across every
 *     biome and tile position, with zero polar-day / eternal-night extremes and seamless X/Z wrap.
 *  3. Calm, constant-rate unified star rotation in Environment terminatorLive.starFrame across
 *     night, pre-sunrise, sunrise, noon, driving E/W or N/S, tile wrap, and pause/resume.
 *  4. Exact geometric agreement between ground sun, surfaceSky ephemeris, currentDeclination,
 *     and sky.orbitalTerminator from space.
 */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { updateCurve } from '../../src/world/curve'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  SUMMER_DECLINATION,
  SUMMER_DECLINATION_DEG,
  currentDeclination,
  currentHour,
  hourAt,
  planetDayLength,
  setDayClock,
} from '../../src/world/sky/dayCycle'
import { sunDayLength, sunNightShare, sunYearDays } from '../../src/world/sky/dayParams'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { daylightWindow, nightAmount, solarCoordinates, sunDirection, wrapHour, type Vec3 } from '../../src/world/sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { terminatorLive } from '../../src/world/sky/terminator'

const SIZE = 2048
const RAD_TO_DEG = 180 / Math.PI

function starFrameAngleDeg(a: readonly number[], b: readonly number[]): number {
  let tr = 0
  for (let i = 0; i < 9; i++) tr += a[i] * b[i]
  const cos = Math.max(-1, Math.min(1, (tr - 1) * 0.5))
  return Math.acos(cos) * RAD_TO_DEG
}

afterEach(() => {
  applyChannelDefaults('production')
  applyPlanet('volcanic', 1)
  setDayClock(() => Date.now() / 1000)
})

describe('#1335 constant planet spin and mild summer tilt', () => {
  it('advances local solar hour at strictly constant dHour/dt across all 24 hours, longitudes, and legacy nightShare values', () => {
    const dayLength = planetDayLength('alpine')
    const expectedRateHoursPerSec = 24 / dayLength
    const dt = 5
    for (const legacyShare of [0.15, 0.24, 0.50]) {
      for (const lonDeg of [-180, -90, 0, 90, 180]) {
        const lonHours = lonDeg / 15
        for (let h = 0; h < 24; h += 0.5) {
          const h0 = wrapHour(hourAt(h, 1000, dayLength, 1000, legacyShare) + lonHours)
          const h1 = wrapHour(hourAt(h, 1000, dayLength, 1000 + dt, legacyShare) + lonHours)
          const dh = (((h1 - h0) % 24) + 24) % 24
          expect(dh / dt, `share=${legacyShare} lon=${lonDeg} h=${h}`).toBeCloseTo(expectedRateHoursPerSec, 10)
        }
      }
    }
  })

  it('produces genuine ~60-64% geometric daylight across playable mid-latitudes with zero polar-day bugs and seamless tile wrap', () => {
    expect(sunYearDays.def.default).toBe(0)
    expect(currentDeclination()).toBeCloseTo(SUMMER_DECLINATION, 12)
    expect(SUMMER_DECLINATION_DEG).toBeGreaterThanOrEqual(15)
    expect(SUMMER_DECLINATION_DEG).toBeLessThanOrEqual(18)

    const saved = params.snapshot('all')
    try {
      for (const planet of PLANETS) {
        applyPlanet(planet.id, 42, { fresh: planet.id === 'alpine' })
        const dec = currentDeclination()
        const at = { longitude: 0, latitude: 0 }

        // Center / spawn latitude (z = 0) gives ~62/38 day/night with ~04:35 sunrise and ~19:25 sunset.
        solarCoordinates(0, 0, SIZE, sunSpatialScale.value, sunTilt.value, at)
        const centerLatDeg = at.latitude * RAD_TO_DEG
        const center = daylightWindow(centerLatDeg, dec)
        expect(center.dayShare, `${planet.id} center daylight share`).toBeGreaterThanOrEqual(0.60)
        expect(center.dayShare, `${planet.id} center daylight share`).toBeLessThanOrEqual(0.64)
        expect(center.sunrise, `${planet.id} sunrise`).toBeGreaterThan(4.25)
        expect(center.sunrise, `${planet.id} sunrise`).toBeLessThan(5.0)
        expect(center.sunset, `${planet.id} sunset`).toBeGreaterThan(19.0)
        expect(center.sunset, `${planet.id} sunset`).toBeLessThan(19.75)

        // Numerical integration of sunY >= 0 over 24 h matches analytic daylightWindow across the entire tile.
        for (const z of [-SIZE / 2, -SIZE / 4, 0, SIZE / 4, SIZE / 2]) {
          solarCoordinates(0, z, SIZE, sunSpatialScale.value, sunTilt.value, at)
          const latDeg = at.latitude * RAD_TO_DEG
          const win = daylightWindow(latDeg, dec)
          const steps = 1440
          let above = 0
          let minY = Infinity
          let maxY = -Infinity
          for (let i = 0; i < steps; i++) {
            const y = sunDirection((i + 0.5) / steps * 24, latDeg, sunAzimuth.value, [0, 0, 0], dec)[1]
            if (y >= 0) above++
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
          expect(above / steps, `${planet.id} z=${z} numeric vs analytic`).toBeCloseTo(win.dayShare, 2)
          // Every point on every biome gets both clear sunlight and deep starry night (nightAmount === 1).
          expect(maxY, `${planet.id} z=${z} noon`).toBeGreaterThan(0.7)
          expect(minY, `${planet.id} z=${z} midnight`).toBeLessThan(-0.28)
          expect(nightAmount(minY), `${planet.id} z=${z} reaches full night`).toBe(1)
        }

        // Tile seam wrap continuity across X and Z.
        const a = { longitude: 0, latitude: 0 }
        const b = { longitude: 0, latitude: 0 }
        solarCoordinates(613, -749, SIZE, sunSpatialScale.value, sunTilt.value, a)
        solarCoordinates(613 - SIZE, -749 + SIZE, SIZE, sunSpatialScale.value, sunTilt.value, b)
        const sunA = sunDirection(wrapHour(9 + a.longitude * 12 / Math.PI), a.latitude * RAD_TO_DEG, sunAzimuth.value, [0, 0, 0], dec)
        const sunB = sunDirection(wrapHour(9 + b.longitude * 12 / Math.PI), b.latitude * RAD_TO_DEG, sunAzimuth.value, [0, 0, 0], dec)
        for (let i = 0; i < 3; i++) expect(sunB[i], `${planet.id} seam axis ${i}`).toBeCloseTo(sunA[i], 12)
      }
    } finally {
      params.applySnapshot(saved)
    }
  })

  it('rotates Environment terminatorLive.starFrame at one constant, calm angular rate with zero pre-dawn braking or driving whip', () => {
    const saved = params.snapshot('all')
    let now = 1_800_000_000
    setDayClock(() => now)
    applyPlanet('alpine', 105754, { fresh: true })
    const alpineDay = planetDayLength('alpine')
    params.set(sunDayLength.def.id, alpineDay)
    params.set(sunNightShare.def.id, 0.24) // Legacy warp setting must have zero effect on spin rate.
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
      const expectedRate = 360 / alpineDay // ~0.2786 deg/s on Alpine
      const measuredRates: number[] = []

      for (const h of [0, 3.5, 4.25, 4.6, 6, 12, 19.4]) {
        params.set(sunTimeOfDay.def.id, h)
        env.update!(0, 0)
        const f0 = terminatorLive.starFrame.slice()
        // Orthonormal rotation frame check.
        const rows = [f0.slice(0, 3), f0.slice(3, 6), f0.slice(6, 9)]
        for (let i = 0; i < 3; i++) {
          for (let j = 0; j < 3; j++) {
            expect(rows[i][0] * rows[j][0] + rows[i][1] * rows[j][1] + rows[i][2] * rows[j][2]).toBeCloseTo(i === j ? 1 : 0, 9)
          }
        }
        now += 10
        env.update!(10, 0)
        const f1 = terminatorLive.starFrame.slice()
        const rate = starFrameAngleDeg(f0, f1) / 10
        measuredRates.push(rate)
        expect(rate, `hour=${h}`).toBeCloseTo(expectedRate, 6)
      }
      // Strictly uniform angular velocity across deep night, pre-dawn, sunrise, noon, and sunset.
      expect(Math.max(...measuredRates) / Math.min(...measuredRates)).toBeCloseTo(1, 6)
      expect(expectedRate).toBeLessThan(0.30)

      // Driving east and north at 20 m/s under sun.spatialScale = 1 must NOT whip the starfield.
      params.set(sunTimeOfDay.def.id, 3.75)
      camera.position.set(0, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const driveStart = terminatorLive.starFrame.slice()
      now += 10
      camera.position.set(200, 20, -200)
      updateCurve(camera.position, SIZE)
      env.update!(10, 0)
      const driveEnd = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(driveStart, driveEnd) / 10).toBeCloseTo(expectedRate, 6)

      // Crossing the +/-1024 m tile wrap boundary introduces zero star seam jump.
      camera.position.set(1023.9, 20, -1023.9)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const beforeWrap = terminatorLive.starFrame.slice()
      camera.position.set(-1023.9, 20, 1023.9)
      updateCurve(camera.position, SIZE)
      env.update!(0, 0)
      const afterWrap = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(beforeWrap, afterWrap)).toBeLessThan(1e-6)

      // Pause/resume catches up smoothly via the single unified visualClock without a frame-1 snap.
      camera.position.set(0, 20, 0)
      updateCurve(camera.position, SIZE)
      env.update!(0.016, 0)
      const prePause = terminatorLive.starFrame.slice()
      env.resumeVisualClock!(true)
      now += 120
      env.update!(0.016, 0)
      const firstResume = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(prePause, firstResume)).toBeLessThan(0.05)
      now += 2
      env.update!(2, 0)
      const settled = terminatorLive.starFrame.slice()
      expect(starFrameAngleDeg(prePause, settled)).toBeCloseTo(expectedRate * 122, 3)

      // Stopped clock (dayLength = 0) holds both solar hour and stars completely still.
      params.set(sunDayLength.def.id, 0)
      env.update!(0, 0)
      const frozenHour = currentHour(now)
      const frozenFrame = terminatorLive.starFrame.slice()
      now += 300
      env.update!(300, 0)
      expect(currentHour(now)).toBeCloseTo(frozenHour, 9)
      expect(starFrameAngleDeg(frozenFrame, terminatorLive.starFrame)).toBeLessThan(1e-9)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })

  it('keeps orbital terminator, ground sunDirection, and ephemeris surfaceSky geometrically unified', () => {
    const saved = params.snapshot('all')
    const now = 1_800_000_000
    setDayClock(() => now)
    applyPlanet('alpine', 105754, { fresh: true })
    params.set(sunDayLength.def.id, 0)
    params.set('sun.timeOfDay', 4.75) // Golden summer sunrise just past 04:35
    params.set('sky.planetaryAtmo', 1)
    params.set('sky.orbitalTerminator', 1)
    params.set('sky.lobbyCelestial', 1)

    const scene = new Scene()
    const camera = new PerspectiveCamera()
    camera.position.set(120, 30, -240)
    updateCurve(camera.position, SIZE)
    const game = { scene, camera, renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: SIZE, heightAt: () => 0 } as unknown as Terrain)

    try {
      env.update!(0, 0)
      const place = { longitude: 0, latitude: 0 }
      solarCoordinates(camera.position.x, camera.position.z, SIZE, sunSpatialScale.value, sunTilt.value, place)
      const localHour = wrapHour(4.75 + place.longitude * 12 / Math.PI)
      const expectedSun = sunDirection(localHour, place.latitude * RAD_TO_DEG, sunAzimuth.value, [0, 0, 0], currentDeclination(now))
      const ephSun: Vec3 = [0, 0, 0]
      surfaceSky('alpine', now, localHour, place.latitude * RAD_TO_DEG, sunAzimuth.value, ephSun, place.longitude)

      for (let i = 0; i < 3; i++) {
        expect(ephSun[i]).toBeCloseTo(expectedSun[i], 10)
        expect(terminatorLive.sun[i]).toBeCloseTo(expectedSun[i], 10)
      }
      expect(env.sunDirection.x).toBeCloseTo(expectedSun[0], 10)
      expect(env.sunDirection.y).toBeCloseTo(expectedSun[1], 10)
      expect(env.sunDirection.z).toBeCloseTo(expectedSun[2], 10)
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
  })
})
