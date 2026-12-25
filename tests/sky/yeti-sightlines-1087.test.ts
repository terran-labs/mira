import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { Galaxy, type GalaxyWorld } from '../../src/ui/galaxy/Galaxy'
import { applyPlanet, lobbyOrbitPlanets } from '../../src/world/planets'
import { currentDeclination, hourAt } from '../../src/world/sky/dayCycle'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { sunDirection, wrapHour, type Vec3 } from '../../src/world/sky/skyMath'
import { starFrame } from '../../src/world/sky/terminator'
import { glacialDeclinationAt, glacialSkyAt, hearthSightlines, returningSun } from '../../src/world/yetiCamp/sky'
import { createSunsetWatch, sunsetCue, sunsetInCamp } from '../../src/world/yetiCamp/sky/sunset'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved) })
const plain = { size: 512, heightAt: () => 0 }
const eye = { x: 64, y: 2, z: -128 }
const epoch = 1_798_000_000

it('keeps the sighting gap on the equinox sunset as the camp and solar path rotate', () => {
  for (const angle of [0, 37, 290]) {
    params.set('sun.azimuth', angle)
    const [east, , south] = sunDirection(18, 30, angle)
    for (const { x, z } of [{ x: 0, z: 1 }, { x: -.6, z: .8 }, { x: 1, z: 0 }]) {
      const gap = sunsetInCamp({ x, z })
      expect(gap.x * z + gap.z * x).toBeCloseTo(east)
      expect(-gap.x * x + gap.z * z).toBeCloseTo(south)
    }
  }
})

it('reserves the raised hands for both visible worlds above a setting sun, across north too', () => {
  const view = hearthSightlines(eye, plain, { ...glacialSkyAt(epoch), scale: 0, hour: 17.9, tilt: 0,
    azimuth: 0, declination: 0 })
  const sun = { ...view.sun, bearingDeg: 359.8 }
  const tropic = { ...sun, id: 'archipelago', bearingDeg: .2, elevationDeg: 9, phase: .7 }
  const mire = { ...sun, id: 'swamp', elevationDeg: 16, phase: .2 }
  const sky = { ...view, sun, neighbours: [tropic, mire] }
  expect(sunsetCue(sky)?.alignment).toBeGreaterThan(0)
  expect(sunsetCue({ ...sky, localHour: 6.1 })).toBeUndefined()
  expect(sunsetCue({ ...sky, sun: { ...sun, visible: false } })).toBeUndefined()
  for (const neighbours of [[tropic], [mire], [tropic, { ...mire, visible: false }],
    [tropic, { ...mire, elevationDeg: 0 }], [mire, { ...tropic, bearingDeg: 95 }]]) {
    expect(sunsetCue({ ...sky, neighbours })?.alignment).toBe(0)
  }
})

it('shows the same turn to a late arrival and never turns to a sun behind the ice', () => {
  applyPlanet('ice', 526290)
  params.set('sun.spatialScale', 0)
  params.set('sun.azimuth', 0)
  params.set('sun.yearDays', 0)
  params.set('sun.dayLength', 720)
  params.set('sun.dayEpoch', epoch)
  params.set('sun.timeOfDay', 17.9)
  const site = { hearth: eye }
  const watch = createSunsetWatch(site, plain)
  const now = epoch + .25
  watch(now - 1)
  const cue = watch(now)
  expect(cue?.weight).toBeGreaterThan(0)
  expect(createSunsetWatch(site, plain)(now)).toEqual(cue)
  const wall = { ...plain, heightAt: (x: number) => x < eye.x - 8 ? 30 : 0 }
  expect(createSunsetWatch(site, wall)(now)).toBeUndefined()
  params.set('sun.dayLength', 0)
  params.set('sun.timeOfDay', 17.9)
  const stopped = { ...watch(now) }
  expect(watch(now + 1000)).toEqual(stopped)
  params.set('sky.neighbourWorlds', 0)
  expect(watch(now + 1000)?.alignment).toBe(0)
  params.set('sun.timeOfDay', 12)
  expect(watch(now + 1000)).toBeUndefined()
})

function near(actual: Vec3, expected: Vec3) {
  for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i], 10)
}

// Exercise the same landing path as the shell, including bodies hidden from selection.
// Vitest isolates the ephemeris per file. Each comparison enters its own fresh system.
function landOnGlacial() {
  const worlds: GalaxyWorld[] = lobbyOrbitPlanets().map(p => ({
    id: p.id, recipe: p.id, label: p.label, land: p.swatch[0], sea: p.swatch[1], glow: false, seed: 526290,
  }))
  const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
    options: { worlds },
    lookOf: (world: GalaxyWorld) => ({ land: world.land }),
  })
  galaxy.setSurfaceWorld('ice')
}

it.each([0, 4])('matches the Glacial sky at hearth longitude with a year of %i days', year => {
  applyPlanet('ice', 526290)
  params.set('sun.yearDays', year)
  params.set('sun.dayEpoch', epoch)
  params.set('sun.timeOfDay', 17)
  params.set('sun.dayLength', 600)
  params.set('sun.spatialScale', 1)
  params.set('sun.azimuth', 37)
  params.set('sun.tilt', 54)
  params.set('sky.lobbyCelestial', 1)
  params.set('sky.neighbourWorlds', 1)
  params.set('lobby.resonantOrbits', 1)
  landOnGlacial()
  for (const now of [epoch, epoch + 137, epoch + 600]) {
    const view = hearthSightlines(eye, plain, glacialSkyAt(now))
    const hour = wrapHour(hourAt(17, epoch, 600, now) + 3)
    expect(view.localHour).toBeCloseTo(hour)
    const sun: Vec3 = [0, 0, 0]
    const bodies = surfaceSky('ice', now, hour, 54, 37, sun).filter(p => p.kind === 'neighbour')
    near(view.sun.direction, sun)
    near(sunDirection(hour, 54, 37, undefined, glacialDeclinationAt(now)), sun)
    expect(view.neighbours.length).toBeGreaterThan(0)
    expect(view.neighbours.map(p => p.id)).toEqual(bodies.map(p => p.id))
    view.neighbours.forEach((p, i) => {
      near(p.direction, bodies[i].direction)
      expect(p.phase).toBeCloseTo(bodies[i].phase, 10)
    })
  }
  params.set('sky.neighbourWorlds', 0)
  const now = epoch + 137
  const view = hearthSightlines(eye, plain, glacialSkyAt(now))
  expect(view.neighbours).toEqual([])
  const sun: Vec3 = [0, 0, 0]
  surfaceSky('ice', now, view.localHour, 54, 37, sun)
  near(view.sun.direction, sun)
})

it('uses the day clock for lighting and hides all neighbours when the lobby sky is off', () => {
  applyPlanet('ice', 526290)
  params.set('sky.lobbyCelestial', 0)
  params.set('sky.neighbourWorlds', 1)
  params.set('sun.dayEpoch', epoch)
  params.set('sun.dayLength', 600)
  params.set('sun.yearDays', 4)
  for (const now of [epoch, epoch + 600]) {
    const sky = glacialSkyAt(now)
    expect(sky.neighbours).toEqual([])
    expect(sky.declination).toBe(currentDeclination(now))
    expect(glacialDeclinationAt(now)).toBe(sky.declination)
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
  const ridge = { ...plain, heightAt: (x: number, z: number): number =>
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
  params.set('lobby.resonantOrbits', 0)
  const first = hearthSightlines(eye, plain, glacialSkyAt(epoch))
  params.set('sky.celestialScale', .22)
  params.set('lobby.orbitInnerRadius', 2)
  params.set('lobby.orbitOuterTightness', 0)
  // Rebuild under the new client settings so a cached layout cannot hide a difference.
  params.set('lobby.resonantOrbits', 1)
  glacialSkyAt(epoch)
  params.set('lobby.resonantOrbits', 0)
  const later = hearthSightlines(eye, plain, glacialSkyAt(epoch + 300))
  expect(later).toEqual({ ...first, roomSeconds: epoch + 300 })
  expect(returningSun(first, later)).toBe(false)
})
