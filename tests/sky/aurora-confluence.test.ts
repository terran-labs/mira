import { expect, it } from 'vitest'
import { skyAuroraConfluence, skyAuroraActivity } from '../../shared/previewParams'
import { auroraConfluence, spaceWeather } from '../../src/world/sky/auroraConfluence'

it('shares the enabled aurora setting with the room', () => {
  expect(skyAuroraConfluence.def).toMatchObject({ default: 1, scope: 'world' })
  expect(skyAuroraActivity.def.default).toBeLessThan(0)
})

it('gives late arrivals the same brief storms and leaves most of the sky quiet', () => {
  const first = 1796500000
  const activity = Array.from({ length: 14400 }, (_, i) => spaceWeather(first + i, 413, 0.5))
  let run = 0, bursts = 0
  for (let i = activity.length - 1; i >= 0; i--) {
    expect(spaceWeather(first + i, 413, 0.5)).toBe(activity[i])
    if (activity[i] > 0) {
      if (!run) bursts++
      run++
      expect(run).toBeLessThan(121)
    } else run = 0
  }
  expect(bursts).toBeGreaterThan(1)
  expect(activity.filter(v => v > 0).length).toBeLessThan(activity.length / 2)
  expect(activity.some((v, i) => v !== spaceWeather(first + i, 414, 0.5))).toBe(true)
})

it('suppresses daylight, overcast, and airless Moon, with symmetric bright ovals and weaker polar caps', () => {
  for (let look = 0; look < 9; look++) {
    const light = (lat: number, sun = -1, cloud = 0) => auroraConfluence(look, 1, lat, sun, cloud)
    if (look === 7) {
      // Airless Moon has no atmosphere for auroral curtains (#808).
      expect(light(0.85, -1, 0)).toBe(0)
      expect(light(0.85, 0.5, 0)).toBe(0)
      continue
    }
    expect(light(0.85, 0.5)).toBe(0)
    expect(light(0.85, -1, 1)).toBe(0)
    expect(light(0.85, -1, 0.6)).toBeLessThan(light(0.85))
    expect(light(-0.85)).toBe(light(0.85))
    expect(light(0.85)).toBeGreaterThan(light(0))
    expect(light(0.85)).toBeGreaterThan(light(1))
  }
})

it('reserves each planet group for its storm strength and keeps airless Moon aurora-free', () => {
  const light = (look: number, activity: number) => auroraConfluence(look, activity, 0.85, -1, 0)
  for (const look of [2, 4, 5]) expect(light(look, 0.45)).toBeGreaterThan(0)
  for (const look of [0, 3, 8]) {
    expect(light(look, 0.45)).toBe(0)
    expect(light(look, 0.8)).toBeGreaterThan(0)
  }
  for (const look of [1, 6]) {
    expect(light(look, 0.8)).toBe(0)
    expect(light(look, 1)).toBeGreaterThan(0)
  }
  expect(light(7, 1)).toBe(0)
})
