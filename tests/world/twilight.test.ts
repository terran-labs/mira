import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentSkyParams, sunTilt } from '../../src/world/sky/skyParams'
import { diffuseSkyLevel, horizonColors, luminance, NIGHT_LEVEL, sunDirection, sunlightColor } from '../../src/world/sky/skyMath'

it.each(['desert', 'alpine', 'badlands', 'volcanic'])('%s has diffuse twilight before direct sunlight dominates', planet => {
  applyPlanet(planet, 1)
  const sky = currentSkyParams()
  const sunAt = (hour: number) => sunDirection(hour, sunTilt.value)
  const beam = (hour: number) => luminance(sunlightColor(sunAt(hour), sky))
  for (const hour of [6, 18]) {
    const horizon = horizonColors(sunAt(hour), sky)
    expect(luminance(horizon.away)).toBeGreaterThan(beam(hour))
    expect(luminance(horizon.zenith)).toBeGreaterThan(beam(hour))
  }
  let previous = beam(5.5)
  for (let minute = 331; minute <= 420; minute++) {
    const hour = minute / 60
    const direct = beam(hour)
    expect(direct).toBeGreaterThanOrEqual(previous)
    expect(beam(24 - hour)).toBeCloseTo(direct, 10)
    previous = direct
  }
  expect(beam(12)).toBeGreaterThan(previous)
  expect(beam(0)).toBe(0)
  expect(diffuseSkyLevel(sunAt(0)[1], sky)).toBe(sky.nightBrightness * NIGHT_LEVEL)
  expect(diffuseSkyLevel(sunAt(12)[1], sky)).toBe(0)
})
