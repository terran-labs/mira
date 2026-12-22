import { describe, expect, it, vi } from 'vitest'
import { auroraStyleFor, auroraWeatherFade } from '../../src/world/sky/aurora'
import { followHour, hourAt } from '../../src/world/sky/dayCycle'
import { SkyPlanetAtlas } from '../../src/world/sky/skyPlanetAtlas'
import { solarCoordinates, sunDirection, sunE, wrapHour } from '../../src/world/sky/skyMath'
import { VisualDayClock } from '../../src/world/sky/visualDayClock'

describe('sky and Environment edge-case & deferred disposal invariants', () => {
  it('wraps 24-hour boundaries and guards NaN/Infinity in skyMath, dayCycle, VisualDayClock, and aurora', () => {
    // 24-hour wrap boundaries
    expect(wrapHour(-1)).toBe(23)
    expect(wrapHour(0)).toBe(0)
    expect(wrapHour(24)).toBe(0)
    expect(wrapHour(25)).toBe(1)
    expect(wrapHour(1e6)).toBeGreaterThanOrEqual(0)
    expect(wrapHour(1e6)).toBeLessThan(24)
    expect(wrapHour(NaN)).toBe(12)
    expect(wrapHour(Infinity)).toBe(12)

    // sunDirection always produces a finite unit vector
    const dir: [number, number, number] = [0, 0, 0]
    for (const h of [-1, 0, 6, 12, 18, 23.99, 24, 25, 1e6, NaN, Infinity]) {
      sunDirection(h, 25, 15, dir, 0)
      expect(dir.every(Number.isFinite)).toBe(true)
      expect(Math.hypot(dir[0], dir[1], dir[2])).toBeCloseTo(1, 5)
    }
    sunDirection(12, NaN, Infinity, dir, NaN)
    expect(dir.every(Number.isFinite)).toBe(true)

    // solarCoordinates handles zero/negative/non-finite size and coordinates
    const obs = { longitude: 1, latitude: 1 }
    solarCoordinates(NaN, 0, 2048, 1, 20, obs)
    expect(obs).toEqual({ longitude: 0, latitude: 0 })
    solarCoordinates(100, 100, 0, 1, 20, obs)
    expect(obs).toEqual({ longitude: 0, latitude: 0 })

    // sunE guards NaN without poisoning its memo cache
    expect(sunE(NaN)).toBe(0)
    expect(sunE(1)).toBeGreaterThan(500)

    // hourAt & followHour guard non-finite target/dt/seconds without poisoning follow cache
    expect(hourAt(12, 100, Infinity, 200)).toBe(12)
    expect(followHour(10, NaN, 0.016)).toBe(10)
    expect(followHour(10, 14, NaN, 0.35)).toBe(14)
    expect(followHour(10, 14, 0.016, NaN)).toBe(14)
    const stepped = followHour(10, 14, 0.05, 0.35)
    expect(Number.isFinite(stepped)).toBe(true)
    expect(stepped).toBeGreaterThan(10)
    expect(stepped).toBeLessThan(14)

    // VisualDayClock stays finite on NaN/negative dt and invalid inputs
    const vc = new VisualDayClock()
    vc.update(100, 23.95, 0.016, 1)
    vc.resume(true)
    vc.update(105, 0.05, NaN, 1)
    expect(Number.isFinite(vc.now) && Number.isFinite(vc.hour)).toBe(true)
    vc.update(105, 0.05, -5, 1)
    expect(Number.isFinite(vc.now) && Number.isFinite(vc.hour)).toBe(true)
    vc.update(NaN, Infinity, 0.5, NaN)
    expect(Number.isFinite(vc.now) && Number.isFinite(vc.hour)).toBe(true)

    // aurora guards NaN
    expect(auroraWeatherFade(NaN, NaN)).toBe(1)
    expect(auroraStyleFor(NaN, NaN, 4, NaN, NaN)).toEqual({ style: 0, drawn: true })
  })

  it('defers SkyPlanetAtlas GPU texture disposal across two animation frames in browser environments', () => {
    const rafQueue: Array<() => void> = []
    const origRaf = globalThis.requestAnimationFrame
    ;(globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    try {
      const atlas = new SkyPlanetAtlas()
      const spy = vi.spyOn(atlas.texture, 'dispose')
      atlas.dispose()
      expect(spy).toHaveBeenCalledTimes(0)
      expect(rafQueue).toHaveLength(1)
      rafQueue.shift()!()
      expect(spy).toHaveBeenCalledTimes(0)
      expect(rafQueue).toHaveLength(1)
      rafQueue.shift()!()
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      if (origRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
      else globalThis.requestAnimationFrame = origRaf
    }
  })
})
