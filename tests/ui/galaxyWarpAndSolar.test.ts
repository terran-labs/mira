import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { diveWarpColours, siteMapRotation, planetSolarHour, utcSolarHour, worldSpinAt } from '../../src/ui/galaxy/Galaxy'
import { solarCoordinates, sunDirection } from '../../src/world/sky/skyMath'
import { planetDayLength } from '../../src/world/sky/dayCycle'
import { solarDeclination } from '../../src/ui/galaxy/Galaxy'
import { lobbyLook } from '../../src/world/lobbyLook'

describe('galaxy dive warp colours', () => {
  it('tints entry and exit warp glow from each planet atmospheric look', () => {
    const alpine = diveWarpColours(lobbyLook('alpine'))
    const volcanic = diveWarpColours(lobbyLook('volcanic'))
    const swamp = diveWarpColours(lobbyLook('swamp'))
    const moon = diveWarpColours(lobbyLook('moon'))

    // Blue-dominant alpine atmosphere vs cosmic violet volcanic atmosphere (#1695) vs green mire.
    expect(alpine.veil[2]).toBeGreaterThan(alpine.veil[0])
    expect(volcanic.veil[2]).toBeGreaterThan(volcanic.veil[0])
    expect(volcanic.veil[0]).toBeGreaterThan(volcanic.veil[1])
    expect(swamp.veil[1]).toBeGreaterThan(swamp.veil[2])

    // Luminance peak normalized near 0.96, streaks brighter toward white while keeping violet hue.
    expect(Math.max(...volcanic.veil)).toBeCloseTo(0.96, 2)
    expect(volcanic.streak[2]).toBeGreaterThan(volcanic.streak[0])
    expect(volcanic.streak[0]).toBeGreaterThan(volcanic.streak[1])

    // Airless worlds (Moon: airDepth === 0) blend cleanly to neutral silver instead of Rayleigh blue.
    expect(moon.veil[2] - moon.veil[0]).toBeLessThan(0.09)
  })
})

describe('planet solar hour from orbital position and spin', () => {
  it('puts the painted arrival pad under the same sun as the landed vehicle', () => {
    const normal = (lon: number, lat: number) => new Vector3(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon))
    for (const [x, z, scale, tilt] of [[0.21, -0.34, 1, 30], [-0.4, 0.37, 2, 65], [0.18, 0.12, 0, 0]]) {
      const painted = normal(x * Math.PI, -z * Math.PI)
      const solar = { longitude: 0, latitude: 0 }
      solarCoordinates(x, z, 1, scale, tilt, solar)
      const rotation = new Quaternion().fromArray(siteMapRotation(painted.toArray(), scale, tilt))
      expect(normal(solar.longitude, solar.latitude).applyQuaternion(rotation).distanceTo(painted)).toBeLessThan(1e-10)
    }
  })
  it('uses the same solar phase for a planet and its lobby copy at a UTC instant', () => {
    const period = planetDayLength('alpine')
    expect(utcSolarHour('alpine', -period / 4)).toBe(18)
    expect(utcSolarHour('alpine', period * 500 + period / 4)).toBe(6)
    expect(utcSolarHour('alpine', 100)).toBe(utcSolarHour('alpine~1', 100))
  })
  it('projects the tilted globe light into the landed east, up and south axes', () => {
    const pos: [number, number, number] = [3, -1, 5]
    const length = Math.hypot(...pos)
    const [x, y, z] = pos.map(v => -v / length)
    const north = Math.cos(0.38) * y - Math.sin(0.38) * z
    const forward = Math.sin(0.38) * y + Math.cos(0.38) * z
    for (const spin of [0, 1.8, 3, -2]) {
      const expected = [x * Math.cos(spin) + forward * Math.sin(spin), forward * Math.cos(spin) - x * Math.sin(spin), -north]
      const dir = sunDirection(planetSolarHour(pos, spin), 0, 0, [0, 0, 0], solarDeclination(pos))
      for (let i = 0; i < 3; i++) expect(dir[i]).toBeCloseTo(expected[i], 12)
    }
  })
  it('maps island orientation relative to sun to local solar hour and advances with spin', () => {
    // Sun at origin; planet on -Z so unit vector toward sun is (0, 0, +1).
    const pos: [number, number, number] = [0, 0, -5]
    // With tilt 0.38 around X, spin = 0 leaves the island facing +Z toward the sun -> ~12:00.
    expect(planetSolarHour(pos, 0)).toBeCloseTo(12, 1)
    // Quarter turn backward (+PI/2) puts island entering sunlit hemisphere -> 06:00 dawn.
    expect(planetSolarHour(pos, Math.PI / 2)).toBeCloseTo(6, 1)
    // Quarter turn forward (-PI/2) puts island rotating toward night -> 18:00 dusk.
    expect(planetSolarHour(pos, -Math.PI / 2)).toBeCloseTo(18, 1)
    // Half turn (PI) faces directly away from sun -> 00:00 midnight.
    expect(planetSolarHour(pos, Math.PI)).toBeCloseTo(0, 1)

    // Advancing spin moves time forward around the clock.
    const h0 = planetSolarHour([4, 0.2, -3], worldSpinAt(0, 0, 0))
    const h1 = planetSolarHour([4, 0.2, -3], worldSpinAt(0, 10, 0))
    const forwardDiff = ((h1 - h0) % 24 + 24) % 24
    expect(forwardDiff).toBeGreaterThan(0.1)
    expect(forwardDiff).toBeLessThan(6)
  })
})
