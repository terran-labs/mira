import { expect, it } from 'vitest'
import { celestialSystem, MAX_CELESTIAL_BODIES, projectCelestials, spinForSolarHour } from '../../src/world/sky/ephemeris'
import { planetSolarHour } from '../../src/ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import { hourAt } from '../../src/world/sky/dayCycle'

const bodies = PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
const system = celestialSystem(bodies)
it.each(['archipelago', 'desert'])('%s has no lunar disk', id => {
  expect(projectCelestials(system, id, 12, 0, 0, 0)).toEqual([])
})
it.each([['alpine', 'moon'], ['moon', 'alpine']])('%s sees %s at its surface angular radius and phase', (id, target) => {
  const [body] = projectCelestials(system, id, 12, 0, 0, 0)
  expect(body.id).toBe(target)
  const observer = system.paths[bodies.findIndex(p => p.id === id)]
  const remote = system.paths[bodies.findIndex(p => p.id === target)]
  const origin = observer.positionAt(12), end = remote.positionAt(12)
  const distance = Math.hypot(...end.map((n, i) => n - origin[i]))
  const range = remote.radius / Math.sin(body.radius)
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
it('holds the chosen solar meridian through an orbit and resumes at that hour', () => {
  for (const angle of [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2]) {
    const at: [number, number, number] = [Math.cos(angle), 0, Math.sin(angle)]
    const paused = hourAt(5, 123, 0, 456)
    expect(planetSolarHour(at, spinForSolarHour(at, paused))).toBeCloseTo(5)
    expect(spinForSolarHour(at, hourAt(5, 456, 240, 456))).toBeCloseTo(spinForSolarHour(at, paused))
    expect(planetSolarHour(at, spinForSolarHour(at, hourAt(5, 456, 240, 466)))).toBeCloseTo(6)
  }
})
