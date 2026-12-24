/**
 * Animals live by the sun over their own heads (#863).
 *
 * The bug these catch: seven families read the planet's hour, which is the same everywhere, while
 * the sky draws the sun for where you stand. A fennec slept in the dark and woke at noon, and the
 * Mire's frogs sang in daylight, everywhere but at the middle of the map.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sunSpatialScale } from '../../shared/params'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { solarCoordinates, sunDirection } from '../../src/world/sky/skyMath'
import { sunTilt, sunTimeOfDay } from '../../src/world/sky/skyParams'

const SIZE = 2048
const was = { scale: sunSpatialScale.value, hour: sunTimeOfDay.value, length: sunDayLength.value }
afterEach(() => { sunSpatialScale.value = was.scale; sunTimeOfDay.value = was.hour; sunDayLength.value = was.length })

describe('the hour where an animal lives', () => {
  it('has the sun up at its noon and down at its midnight, wherever on the world it lives', () => {
    sunDayLength.value = 0
    const at = { longitude: 0, latitude: 0 }, sun: [number, number, number] = [0, 0, 0]
    for (const scale of [1, 2]) for (let x = -SIZE / 2; x < SIZE / 2; x += 170) for (let planet = 0; planet < 24; planet += 3) {
      sunSpatialScale.value = scale; sunTimeOfDay.value = planet
      const hour = hourWhere(x, SIZE, 0)
      // What the sky does with a camera standing at x (Environment.ts).
      solarCoordinates(x, 0, SIZE, scale, sunTilt.value, at)
      sunDirection((((planet + at.longitude * 12 / Math.PI) % 24) + 24) % 24, 0, 0, sun, 0)
      if (hour > 7 && hour < 17) expect(sun[1], `x ${x}, planet hour ${planet}, local ${hour}`).toBeGreaterThan(0)
      if (hour < 5 || hour > 19) expect(sun[1], `x ${x}, planet hour ${planet}, local ${hour}`).toBeLessThan(0)
    }
  })

  it('is the same on every copy of the wrapped world, and the planet hour when there is no size', () => {
    sunDayLength.value = 0; sunTimeOfDay.value = 9
    expect(hourWhere(300 + SIZE, SIZE, 0)).toBeCloseTo(hourWhere(300, SIZE, 0), 6)
    expect(hourWhere(300, Infinity, 0)).toBeCloseTo(9, 6)
  })

  it('is what every animal family asks: none reads the planet hour for itself', () => {
    const root = join(__dirname, '../../src/world/creatures')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(40)
    expect(files.filter(f => /\bcurrentHour\b/.test(readFileSync(join(root, f), 'utf8')))).toEqual([])
  })
})
