import { expect, it } from 'vitest'
import { whaleSongRest } from '../../shared/skyFloorParams'
import { drain } from '../../src/core/sliced'
import { DRIFT_SECONDS, WhaleSong } from '../../src/world/creatures/seaFauna/whaleSong'
import { MODES, radial, SONG_SIZE, songMapSteps } from '../../src/world/creatures/seaFauna/songModes'
import { adultBearing, watchClock, WATCH_STAGGER, WATCH_START, WATCH_END } from '../../src/world/creatures/seaFauna/whaleWatch'
import { WHALE_ORBIT } from '../../src/world/creatures/seaFauna/whaleSite'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayLength, sunTilt, sunTimeOfDay } from '../../src/world/sky/skyParams'

it('keeps the standing waves inside a quiet rim in all three channels', () => {
  // A free normal derivative at the boundary, and the Helmholtz
  // equation in the interior. An arbitrary stack of circles fails.
  const h = .0001
  for (const mode of MODES) {
    const at = (r: number) => radial(mode, r)
    expect(Math.abs((at(1+h) - at(1-h)) / (2*h))).toBeLessThan(.00001)
    for (const r of [.12, .34, .54, .88]) {
      const slope = (at(r+h) - at(r-h)) / (2*h)
      const curve = (at(r+h) + at(r-h) - 2*at(r)) / (h*h)
      expect(Math.abs(curve + slope/r + (mode.k**2 - (mode.order/r)**2)*at(r))).toBeLessThan(.002)
    }
  }
  const data = drain(songMapSteps())
  const lit = [0, 0, 0]
  let rim = 0
  for (let j = 0; j < SONG_SIZE; j++) for (let i = 0; i < SONG_SIZE; i++) {
    const k = 4 * (i + j*SONG_SIZE)
    for (let m = 0; m < 3; m++) {
      lit[m] += data[k+m]
      if (i === 0 || j === 0 || i === SONG_SIZE-1 || j === SONG_SIZE-1) rim = Math.max(rim, data[k+m])
    }
  }
  expect(rim).toBeLessThan(4)
  expect(Math.min(...lit)).toBeGreaterThan(0)
})

it('gives a late arrival the same elder, notes and dissolving figure, with quiet water at noon', () => {
  const site = { x: 1020, z: -170, bearing: 1.11, scale: 1, depth: 57 }
  const size = 2048, song = new WhaleSong()
  const hour = sunTimeOfDay.value, length = sunDayLength.value, tilt = sunTilt.value, rest = whaleSongRest.value
  try {
    sunDayLength.value = sunTilt.value = 0
    sunTimeOfDay.value = (24 + hour - hourWhere(site.x, size, 0)) % 24
    const midnight = sunTimeOfDay.value
    for (const interval of [whaleSongRest.def.min!, rest, whaleSongRest.def.max!]) {
      whaleSongRest.value = interval
      const elders = new Set<number>(), notes = new Set<number>()
      let previous = -Infinity
      for (let t = 1800000000; t < 1800002600; t++) {
        const p = song.at(site, size, t)
        if (!p) continue
        if (p.start !== previous) {
          expect(p.start - previous).toBeGreaterThan(p.duration + DRIFT_SECONDS)
          previous = p.start
        }
        elders.add(p.singer)
        notes.add(p.note)
        const clock = watchClock(t + site.bearing * 13 + p.singer * WATCH_STAGGER)
        if (clock < WATCH_START || clock > WATCH_END) throw Error('Singing on the move')
        const arc = adultBearing(site, p.singer, t, clock, 1)
        expect(Math.hypot(p.x-site.x-WHALE_ORBIT*Math.cos(arc), p.z-site.z-WHALE_ORBIT*Math.sin(arc))).toBeLessThan(.00001)
        expect(new WhaleSong().at(site, size, t)).toEqual(p)
        if (p.amplitude > 0 && !(p.glow > 0)) throw Error('A call without its figure')
        if (p.seconds >= p.duration - .5) expect(p.amplitude).toBe(0)
        expect(p.hz).toBeCloseTo(p.restingHz * 2 ** (p.bend / 12), 7)
        if (p.drift > 0) expect(p.amplitude).toBe(0)
      }
      expect(elders.size).toBe(2)
      expect(notes.size).toBe(3)
      sunTimeOfDay.value = (midnight + 12) % 24
      expect(song.at(site, size, previous + 7)).toBeNull()
      sunTimeOfDay.value = midnight
    }
  } finally {
    whaleSongRest.value = rest
    sunDayLength.value = length
    sunTilt.value = tilt
    sunTimeOfDay.value = hour
  }
})
