import { expect, it } from 'vitest'
import { params } from '../../shared/params'
import { celestialScale, celestialSystem, MAX_CELESTIAL_BODIES, projectCelestials, spinForSolarHour, surfaceSky } from '../../src/world/sky/ephemeris'
import { planetSolarHour } from '../../src/ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import { cyclePhaseFromSolarHour, hourAt, planetDayLength, solarHourFromCyclePhase } from '../../src/world/sky/dayCycle'
import { sunNightShare } from '../../src/world/sky/dayParams'
import { sunTilt } from '../../src/world/sky/skyParams'

const bodies = PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
const system = celestialSystem(bodies)
it('hiding neighbouring planets preserves Alpine’s Moon, including its position and phase', () => {
  const key = 'sky.neighbourWorlds'
  const previous = params.get(key)!.value
  const sky = () => projectCelestials(system, 'alpine', 12, 0, 0, 0)
  try {
    params.set(key, 1)
    const full = sky()
    expect(full.some(body => body.kind === 'neighbour')).toBe(true)
    const moon = full.find(body => body.id === 'moon')
    expect(moon).toBeDefined()
    params.set(key, 0)
    const quiet = sky()
    expect(quiet.some(body => body.kind === 'neighbour')).toBe(false)
    expect(quiet.find(body => body.id === 'moon')).toEqual(moon)
  } finally {
    params.set(key, previous)
  }
})

it.each(['archipelago', 'desert'])('%s has no lunar disk', id => {
  expect(projectCelestials(system, id, 12, 0, 0, 0).filter(b => b.kind === 'moon' || b.kind === 'parent')).toEqual([])
  const prev = params.get('sky.neighbourWorlds')!.value
  params.set('sky.neighbourWorlds', 0)
  try {
    expect(projectCelestials(system, id, 12, 0, 0, 0)).toEqual([])
  } finally {
    params.set('sky.neighbourWorlds', prev)
  }
})
it.each([['alpine', 'moon'], ['moon', 'alpine']])('%s sees %s at its surface angular radius and phase', (id, target) => {
  const [body] = projectCelestials(system, id, 12, 0, 0, 0)
  expect(body.id).toBe(target)
  const observer = system.paths[bodies.findIndex(p => p.id === id)]
  const remote = system.paths[bodies.findIndex(p => p.id === target)]
  const origin = observer.positionAt(12), end = remote.positionAt(12)
  const distance = Math.hypot(...end.map((n, i) => n - origin[i]))
  const range = remote.radius / Math.sin(body.orbitalRadius)
  expect(body.radius).toBeLessThan(body.orbitalRadius)
  const [later] = projectCelestials(system, id, 120, 5, 16, 22)
  expect(later.radius / body.radius).toBeCloseTo(later.orbitalRadius / body.orbitalRadius, 10)
  expect(body.parent).toBe(id === 'moon')
  if (!body.parent) expect(body.radius / body.orbitalRadius).toBeCloseTo(celestialScale.value)
  // Restore the centre-to-centre ray from the surface measurement.
  expect(Math.hypot(body.direction[0] * range, body.direction[1] * range + observer.radius, body.direction[2] * range)).toBeCloseTo(distance)
  expect(body.phase).toBeCloseTo((1 - body.direction.reduce((sum, v, i) => sum + v * body.light[i], 0)) / 2)
})
it('projects three distinct satellites without changing slot count', () => {
  const primary = { id: 'alpine', size: 1, heat: 0.5, color: 0xffffff }
  const moons = ['a', 'b', 'c'].map(id => ({ ...primary, id, parent: primary.id, size: 0.3 }))
  const seen = projectCelestials(celestialSystem([primary, ...moons]), primary.id, 123, 12, 0, 0)
  expect(MAX_CELESTIAL_BODIES).toBe(8)
  expect(seen.map(b => b.id)).toEqual(['a', 'b', 'c'])
  expect(new Set(seen.map(b => b.direction.join(','))).size).toBe(3)
})
it('scales both apparent disks without moving the bodies or their terminators', () => {
  const sample = () => ['moon', 'alpine'].map(id => projectCelestials(system, id, 15, 4, 16, 22)[0])
  const initial = celestialScale.value
  const before = sample()
  try {
    params.set(celestialScale.def.id, initial * 2)
    for (const [i, body] of sample().entries()) {
      expect(body.radius).toBeCloseTo(before[i].radius * 2, 10)
      expect(body.direction).toEqual(before[i].direction)
      expect(body.light).toEqual(before[i].light)
      expect(body.phase).toBe(before[i].phase)
      expect(body.orbitalRadius).toBe(before[i].orbitalRadius)
    }
  } finally {
    params.set(celestialScale.def.id, initial)
  }
})
it('holds the chosen solar meridian through an orbit and resumes at constant linear speed', () => {
  const share = sunNightShare.value
  const expectedResumed = solarHourFromCyclePhase(cyclePhaseFromSolarHour(5, share) + 10 / 240, share)
  expect(expectedResumed).toBeCloseTo(6, 12)
  for (const angle of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]) {
    const at: [number, number, number] = [Math.cos(angle), 0, Math.sin(angle)]
    const paused = hourAt(5, 123, 0, 456)
    expect(planetSolarHour(at, spinForSolarHour(at, paused))).toBeCloseTo(5)
    expect(spinForSolarHour(at, hourAt(5, 456, 240, 456))).toBeCloseTo(spinForSolarHour(at, paused))
    expect(planetSolarHour(at, spinForSolarHour(at, hourAt(5, 456, 240, 466)))).toBeCloseTo(6)
    expect(planetSolarHour(at, spinForSolarHour(at, hourAt(5, 456, 240, 466, 0.5)))).toBeCloseTo(6)
  }
})

it('Alpine hangs still in the Moon’s sky all day while it waxes and wanes, and moves only as you drive', () => {
  // A quarter hour of the Moon's day at a time, over two of its days and in two rooms, at playable mid-latitude.
  const lat = sunTilt.def.default
  const watch = (longitude: number) => Array.from({ length: 192 }, (_, i) => {
    const now = 1_798_000_000 + (i % 2) * 701 + i * planetDayLength('moon') / 96
    const sun: [number, number, number] = [0, 0, 0]
    const sky = surfaceSky('moon', now, (i / 4 + longitude * 12 / Math.PI + 24) % 24, lat, 0, sun, longitude)
    return { alpine: sky.find(body => body.id === 'alpine')!, sun }
  })
  const seen = watch(-0.8)
  for (const { alpine, sun } of seen) {
    for (let k = 0; k < 3; k++) expect(alpine.direction[k]).toBeCloseTo(seen[0].alpine.direction[k], 3)
    const apart = Math.acos(alpine.direction[0] * sun[0] + alpine.direction[1] * sun[1] + alpine.direction[2] * sun[2])
    expect(apart, 'the Sun never goes behind Alpine at playable mid-latitude').toBeGreaterThan(alpine.radius)
  }
  expect(seen[0].alpine.direction[1]).toBeGreaterThan(0)
  const phases = seen.map(s => s.alpine.phase)
  expect(Math.min(...phases)).toBeLessThan(0.1)
  expect(Math.max(...phases)).toBeGreaterThan(0.9)
  expect(Math.max(...watch(Math.PI).map(s => s.alpine.direction[1])), 'never up on the far side').toBeLessThan(0)
})
