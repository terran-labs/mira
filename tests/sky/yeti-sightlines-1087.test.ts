import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { hourAt } from '../../src/world/sky/dayCycle'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { sunDirection, wrapHour, type Vec3 } from '../../src/world/sky/skyMath'
import { starFrame } from '../../src/world/sky/terminator'
import { glacialSkyAt, hearthSightlines, returningSun } from '../../src/world/yetiCamp/sky'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved) })
const plain = { size: 512, heightAt: () => 0 }
const eye = { x: 64, y: 2, z: -128 }
const epoch = 1_798_000_000
function near(actual: Vec3, expected: Vec3) {
  for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i], 10)
}

it.each([0, 4])('matches the Glacial sky at hearth longitude with a year of %i days', year => {
  params.set('sun.yearDays', year)
  params.set('sun.dayEpoch', epoch)
  params.set('sun.timeOfDay', 17)
  params.set('sun.dayLength', 600)
  params.set('sun.spatialScale', 1)
  params.set('sun.azimuth', 37)
  params.set('sun.tilt', 54)
  params.set('sky.neighbourWorlds', 1)
  params.set('lobby.resonantOrbits', 1)
  for (const now of [epoch, epoch + 137, epoch + 600]) {
    const view = hearthSightlines(eye, plain, glacialSkyAt(now))
    const hour = wrapHour(hourAt(17, epoch, 600, now) + 3)
    expect(view.localHour).toBeCloseTo(hour)
    const sun: Vec3 = [0, 0, 0]
    const bodies = surfaceSky('ice', now, hour, 54, 37, sun).filter(p => p.kind === 'neighbour')
    near(view.sun.direction, sun)
    expect(view.neighbours.length).toBeGreaterThan(0)
    expect(view.neighbours.map(p => p.id)).toEqual(bodies.map(p => p.id))
    view.neighbours.forEach((p, i) => {
      near(p.direction, bodies[i].direction)
      expect(p.phase).toBeCloseTo(bodies[i].phase, 10)
    })
  }
})

it('points at the upper rotation pole in either hemisphere, independent of season and time', () => {
  for (const z of [-128, 128]) {
    const sign = z < 0 ? 1 : -1
    for (const hour of [0, 13]) {
      const sky = { ...glacialSkyAt(epoch), hour, azimuth: 37, tilt: 54, scale: 1, declination: .3 }
      const view = hearthSightlines({ ...eye, z }, plain, sky)
      const frame = starFrame((h, dec, out) => sunDirection(h, sign * 54, 37, out, dec), view.localHour)
      near(view.pole.direction, [sign * frame[6], sign * frame[7], sign * frame[8]])
      expect(view.pole.elevationDeg).toBeCloseTo(54)
      expect(view.pole.bearingDeg).toBeCloseTo(sign === 1 ? 323 : 143)
    }
  }
})

it('waits for the rising centre to clear a ridge in the rotated east and ignores sunset', () => {
  const sky = { ...glacialSkyAt(epoch), scale: 0, azimuth: 90, curve: 0, declination: 0 }
  const ridge = { ...plain, heightAt: (x: number, z: number) =>
    Math.abs(x - eye.x) < 1 && Math.abs(z - eye.z + 20) < 2 ? 8 : 0 }
  const view = (hour: number, terrain = ridge) =>
    hearthSightlines(eye, terrain, { ...sky, hour, roomSeconds: epoch + hour * 60 })
  expect(view(7).sun.bearingDeg).toBeCloseTo(0)
  expect(returningSun(view(5, plain), view(7, plain))).toBe(true)
  expect(returningSun(view(5), view(7))).toBe(false)
  expect(returningSun(view(7), view(8))).toBe(true)
  expect(returningSun(view(17), view(19))).toBe(false)
})

it('sees over a distant ridge that falls away on the round world', () => {
  const sky = { ...glacialSkyAt(epoch), scale: 0, azimuth: 0, hour: 6.1, declination: 0 }
  const ridge = { ...plain, heightAt: (x: number) => Math.abs(x - eye.x - 100) < 4 ? 10 : 0 }
  expect(hearthSightlines(eye, ridge, { ...sky, curve: 0 }).sun.visible).toBe(false)
  expect(hearthSightlines(eye, ridge, { ...sky, curve: 1 }).sun.visible).toBe(true)
})

it('keeps a stopped season and the shared sightlines independent of client sky controls', () => {
  params.set('sun.yearDays', 4)
  params.set('sun.dayEpoch', epoch)
  params.set('sun.dayLength', 0)
  const first = hearthSightlines(eye, plain, glacialSkyAt(epoch))
  params.set('sky.celestialScale', .22)
  params.set('lobby.orbitInnerRadius', 2)
  params.set('lobby.orbitOuterTightness', 0)
  const later = hearthSightlines(eye, plain, glacialSkyAt(epoch + 300))
  expect(later).toEqual({ ...first, roomSeconds: epoch + 300 })
  expect(returningSun(first, later)).toBe(false)
})
