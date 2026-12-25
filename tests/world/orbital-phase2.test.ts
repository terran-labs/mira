/**
 * Orbital Sky Phase 2 (issue 387), what must stay true: every world's sky has company that is
 * lit by the same sun as the world; the lobby's planets visibly turn and go round and never
 * turn faster than the day floor allows; the shade in the planet's air only ever takes light
 * away and never more than all of it; the sun sharpens only above the air; and with the
 * previews off the sky is the shipped one.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { skyLimbShafts, skyNeighbourWorlds, skyShaftSkyFloor, skyShaftSkyFloorLow, skySpaceSun } from '../../shared/previewParams'
import { LEVELS, presetFor, type QualityLevel } from '../../src/core/quality'
import { orbitalPaths } from '../../src/ui/galaxy/Galaxy'
import { ORDINARY_BODY, PLANETS } from '../../src/world/planets'
import {
  SHAFT_CLOUD_MOST, SHAFT_DAY_SUN, SHAFT_LOW_SUN, SHAFT_SKY_FLOOR, SHAFT_SOFT, atmoShade, setAtmoShadeMaps, shaftCloud, shaftLand, shaftSkyFloorAt, shaftSun, shaftTile, spaceSunCrisp,
} from '../../src/world/sky/atmoNodes'
import { dayFloor } from '../../src/world/sky/dayParams'
import { effectiveDayLength, planetDayLength, seasonOrbitTime, sunPath } from '../../src/world/sky/dayCycle'
import {
  CAPTURED_MOONLETS, MAX_CELESTIAL_BODIES, MOONLET_RADIUS, NEIGHBOUR_RADIUS, NEIGHBOUR_WORLDS_MOST, celestialScale, celestialSystem, moonletCount, projectCelestials, surfaceSky,
} from '../../src/world/sky/ephemeris'

const bodies = PLANETS.map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id, color: p.swatch[0] }))
const system = celestialSystem(bodies)
const ids = PLANETS.map(p => p.id)
const wide = (on: boolean) => { (skyNeighbourWorlds as { value: number }).value = on ? 1 : 0 }
afterEach(() => { wide(skyNeighbourWorlds.def.default > 0); applyChannelDefaults('production') })
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

describe('previews', () => {
  it('ship on in production and beta', () => {
    for (const p of [skyNeighbourWorlds, skyLimbShafts, skySpaceSun]) {
      expect(p.def.default, p.def.id).toBe(1)
    }
    // Everyone in a room sees the same sky; the shafts and the sun's look are each player's own.
    expect(skyNeighbourWorlds.def.scope).toBe('world')
    expect(skyLimbShafts.def.scope).toBe('client')
    expect(skySpaceSun.def.scope).toBe('client')
  })
  it('gives the shafts to High and above only, on both production and beta', () => {
    const row = () => LEVELS.map((_, i) => presetFor(i as QualityLevel)['sky.limbShafts'])
    expect(row()).toEqual([0, 0, 0, 1, 1, 1])
    applyChannelDefaults('beta')
    expect(row()).toEqual([0, 0, 0, 1, 1, 1])
  })
})

describe('moons and neighbour planets', () => {
  it('leaves every sky as shipped with the setting off', () => {
    wide(false)
    for (const id of ids) {
      const seen = projectCelestials(system, id, 40, 3, 10, 0)
      expect(seen.map(b => b.id), id).toEqual(id === 'alpine' ? ['moon'] : id === 'moon' ? ['alpine'] : [])
    }
  })

  it('gives every world its real neighbours and only the moons it has, each a different body, never the world itself', () => {
    wide(true)
    for (const id of ids) {
      const seen = projectCelestials(system, id, 40, 3, 10, 0)
      expect(seen.length, id).toBeGreaterThanOrEqual(3)
      expect(seen.length, id).toBeLessThanOrEqual(MAX_CELESTIAL_BODIES)
      expect(new Set(seen.map(b => b.id)).size, id).toBe(seen.length)
      // Zero self-occlusion: a world is never in its own sky.
      expect(seen.some(b => b.id === id), id).toBe(false)
      const kinds = seen.map(b => b.kind)
      // A moon of another world never stands in for one of its own (#284: the Moon in Glacial's sky).
      const lobbyMoon = id === 'alpine' || id === 'moon'
      expect(kinds.some(k => k === 'moon' || k === 'parent'), id).toBe(lobbyMoon)
      const neighbours = seen.filter(b => b.kind === 'neighbour')
      expect(neighbours.length, id).toBeGreaterThanOrEqual(2)
      expect(neighbours.length, id).toBeLessThanOrEqual(NEIGHBOUR_WORLDS_MOST)
      // A neighbour is a planet, never another world's moon.
      for (const n of neighbours) expect(PLANETS.find(p => p.id === n.id)?.body?.parent, `${id} sees ${n.id}`).toBeUndefined()
      // Small moons are exactly the ones its recipe declares (Ares's two captured moons), never invented.
      const declared = PLANETS.find(p => p.id === id)?.body?.moonlets ?? 0
      expect(moonletCount(id), id).toBe(declared)
      expect(seen.filter(b => b.kind === 'moonlet').map(b => b.id), id).toEqual(
        Array.from({ length: lobbyMoon ? 0 : declared }, (_, k) => `${id}:moonlet${k + 1}`))
    }
    // Alpine and its Moon keep each other, first in the list as before.
    expect(projectCelestials(system, 'alpine', 40, 3, 10, 0)[0].id).toBe('moon')
    expect(projectCelestials(system, 'moon', 40, 3, 10, 0)[0]).toMatchObject({ id: 'alpine', kind: 'parent', parent: true })
  })

  it('draws every body finite, sized for what it is, and lit by the world\'s own sun', () => {
    wide(true)
    const scale = celestialScale.value / celestialScale.def.default
    for (const id of ids) for (const time of [0, 97, 5000, 123456]) for (const hour of [0, 6.5, 13, 21]) {
      for (const body of projectCelestials(system, id, time, hour, 20, 15)) {
        const what = `${id} sees ${body.id} at ${time}`
        for (const v of [...body.direction, ...body.light, body.radius, body.orbitalRadius, body.phase]) expect(Number.isFinite(v), what).toBe(true)
        expect(Math.hypot(...body.direction), what).toBeCloseTo(1, 9)
        expect(Math.hypot(...body.light), what).toBeCloseTo(1, 9)
        expect(body.radius, what).toBeGreaterThan(0)
        // Crescent to full by where the sun stands: the phase is the lit share seen, as the shader lights the disc.
        expect(body.phase, what).toBeGreaterThanOrEqual(0)
        expect(body.phase, what).toBeLessThanOrEqual(1)
        expect(body.phase, what).toBeCloseTo((1 - dot(body.direction, body.light)) / 2, 9)
        if (body.kind === 'neighbour') {
          expect(body.radius, what).toBeGreaterThanOrEqual(NEIGHBOUR_RADIUS[0] * scale - 1e-12)
          expect(body.radius, what).toBeLessThanOrEqual(NEIGHBOUR_RADIUS[1] * scale + 1e-12)
        }
        if (body.kind === 'moonlet') {
          expect(body.radius, what).toBeGreaterThan(MOONLET_RADIUS[1] * 0.8 * scale)
          expect(body.radius, what).toBeLessThan(MOONLET_RADIUS[0] * 1.2 * scale)
        }
      }
    }
    // Distinct sizes: a world's neighbours and small moons are not all one size.
    for (const id of ['ares']) {
      const radii = projectCelestials(system, id, 40, 3, 10, 0).map(b => +b.radius.toFixed(5))
      expect(new Set(radii).size, id).toBeGreaterThanOrEqual(2)
    }
    // A neighbour is never as large as a moon: it is a planet a long way off.
    const moon = projectCelestials(system, 'alpine', 40, 3, 10, 0).find(b => b.id === 'moon')!
    expect(NEIGHBOUR_RADIUS[1] * scale).toBeLessThan(moon.radius)
  })

  it('stands every real body where the orbits put it, seen from the surface (#284)', () => {
    // The angle between a body and the Sun in a world's sky is the angle the lobby's orbits
    // give, up to the parallax of standing on the surface rather than at the centre.
    wide(true)
    const paths = system.paths
    for (const id of ids) for (const time of [40, 5000, 123456]) {
      const index = bodies.findIndex(b => b.id === id), observer = paths[index]
      const orbitTime = seasonOrbitTime(time, sunPath(paths, observer), id)
      const here = observer.positionAt(time, orbitTime)
      const sun: [number, number, number] = [0, 0, 0]
      for (const body of surfaceSky(id, time, 12, 10, 0, sun)) {
        if (body.kind === 'moonlet' || body.kind === 'trojan') continue
        // The one exception: Alpine hangs still over the Moon, so the stone there always faces it (the
        // owner, 24 December 2026, #1100: "Hold Alpine still"). ephemeris.test.ts holds where it stands.
        if (id === 'moon' && body.id === 'alpine') continue
        const at = paths[bodies.findIndex(b => b.id === body.id)].positionAt(time, orbitTime)
        const toBody = at.map((v, axis) => v - here[axis]), toSun = here.map(v => -v)
        const distance = Math.hypot(...toBody)
        const orbital = Math.acos(dot(toBody, toSun) / distance / Math.hypot(...toSun))
        const seen = Math.acos(Math.max(-1, Math.min(1, dot(body.direction, sun))))
        expect(Math.abs(seen - orbital), `${id} sees ${body.id} at ${time}`).toBeLessThan(Math.asin(Math.min(1, observer.radius / distance)) + 0.07)
      }
    }
  })

  it('moves a declared small moon round its world and through its phases', () => {
    wide(true)
    const day = planetDayLength('ares')
    const track = Array.from({ length: 60 }, (_, i) => projectCelestials(system, 'ares', i * day * 0.4, 12, 10, 0).find(b => b.kind === 'moonlet')!)
    const phases = track.map(b => b.phase)
    // New to full within a few months of watching: it is not parked.
    expect(Math.max(...phases) - Math.min(...phases)).toBeGreaterThan(0.6)
    // And smoothly on the surface: a twentieth of its quick inner month never swings it far across the sky.
    const step = day * CAPTURED_MOONLETS[0].month * 0.05
    const sunA: [number, number, number] = [0, 0, 0]
    const sunB: [number, number, number] = [0, 0, 0]
    const a = surfaceSky('ares', 1000, 12, 10, 0, sunA).find(b => b.kind === 'moonlet')!
    const b = surfaceSky('ares', 1000 + step, 12, 10, 0, sunB).find(b => b.kind === 'moonlet')!
    expect(Math.acos(Math.min(1, dot(a.direction, b.direction)))).toBeLessThan(0.5)
  })
})

describe('the lobby\'s rotation and orbits', () => {
  const paths = orbitalPaths(bodies as never) as unknown as { positionAt(t: number): number[]; orbit: number; parent?: number }[]
  const year = (i: number) => {
    const centre = (t: number) => (paths[i].parent === undefined ? [0, 0, 0] : paths[paths[i].parent!].positionAt(t))
    const angle = (t: number) => { const p = paths[i].positionAt(t), c = centre(t); return Math.atan2(p[2] - c[2], p[0] - c[0]) }
    let d = angle(1) - angle(0)
    d = Math.atan2(Math.sin(d), Math.cos(d))
    return 2 * Math.PI / Math.abs(d)
  }

  it('keeps the owner\'s twelve minute floor (#669) under every automatic day', () => {
    expect(dayFloor.def.default).toBe(720)
    expect(dayFloor.def.min).toBe(720)
    for (const id of ids) {
      expect(planetDayLength(id), id).toBeGreaterThanOrEqual(dayFloor.def.default)
      // A saved world left on the automatic day is on the same floor: its orbit alone once gave 495 s.
      expect(effectiveDayLength(-1, id), id).toBeGreaterThanOrEqual(dayFloor.def.default)
    }
  })

  it('turns every planet at one third the old pace and no faster than a turn in twelve minutes (#669)', () => {
    for (const id of ids) {
      const degreesASecond = 360 / planetDayLength(id)
      expect(degreesASecond, id).toBeGreaterThanOrEqual(0.15)
      expect(degreesASecond, id).toBeLessThanOrEqual(360 / dayFloor.def.default)
    }
  })

  it('takes every planet round the Sun in minutes, the inner worlds faster', () => {
    const primaries = ids.map((id, i) => ({ id, i })).filter(({ i }) => paths[i].parent === undefined)
    for (const { id, i } of primaries) {
      const seconds = year(i)
      // Under an hour, so a lobby left open shows it go round; over three minutes, so it is a planet and not a toy.
      expect(seconds, id).toBeGreaterThan(200)
      expect(seconds, id).toBeLessThan(3600)
    }
    const byOrbit = [...primaries].sort((a, b) => paths[a.i].orbit - paths[b.i].orbit)
    for (let k = 1; k < byOrbit.length; k++) expect(year(byOrbit[k].i), byOrbit[k].id).toBeGreaterThan(year(byOrbit[k - 1].i))
    // The Moon goes round Alpine once a lunar day.
    const moon = ids.indexOf('moon')
    expect(year(moon) / planetDayLength('moon')).toBeCloseTo(1, 1)
  })
})

describe('shafts in the planet\'s air', () => {
  it('only ever takes light away, never more than all of it, and nothing at strength 0', () => {
    for (const stepSun of [0, 0.2, 1]) for (const land of [-1, 0, 0.3, 1, 2, NaN]) for (const cloud of [-1, 0, 0.5, 1, 2, NaN]) for (const strength of [0, 0.4, 1, 5, NaN]) {
      const out = shaftSun(stepSun, land, cloud, strength)
      expect(Number.isFinite(out)).toBe(true)
      expect(out).toBeGreaterThanOrEqual(0)
      expect(out).toBeLessThanOrEqual(stepSun + 1e-12)
      if (!(strength > 0)) expect(out).toBe(stepSun)
    }
    // Full sun where nothing shades; deep in a land shadow at full strength only the sky light scattered
    // more than once is left (SHAFT_SKY_FLOOR, #556), so the day's sky behind cloud is never crushed to black.
    expect(shaftSun(1, 1, 1, 1)).toBe(1)
    expect(shaftSun(1, 0, 1, 1)).toBeCloseTo(SHAFT_SKY_FLOOR, 12)
  })

  it('lights the dusk sky inside a mountain\'s shadow without taking contrast from the day\'s shafts (#823)', () => {
    const day = skyShaftSkyFloor.value, low = skyShaftSkyFloorLow.value
    const at = (degrees: number) => shaftSkyFloorAt(Math.sin(degrees * Math.PI / 180), day, low)
    for (const degrees of [SHAFT_DAY_SUN, 30, 60, 90]) expect(at(degrees), `${degrees} degrees`).toBeCloseTo(day, 9)
    for (const degrees of [-5, 0, SHAFT_LOW_SUN]) expect(at(degrees), `${degrees} degrees`).toBeCloseTo(low, 9)
    // The sky never steps as the sun climbs through the hand over.
    for (let d = 0; d < 30; d += 0.1) expect(Math.abs(at(d + 0.1) - at(d))).toBeLessThan(0.02)
    expect(shaftSkyFloorAt(NaN, day, low)).toBeCloseTo(day, 9)
  })

  it('shades a step under the land\'s shadow and clears one above it, softly', () => {
    expect(shaftLand(50, 120, SHAFT_SOFT)).toBe(0)
    expect(shaftLand(200, 120, SHAFT_SOFT)).toBe(1)
    expect(shaftLand(120, 120, SHAFT_SOFT)).toBeCloseTo(0.5, 9)
    for (let h = 90, last = 0; h <= 150; h += 1) {
      const lit = shaftLand(h, 120, SHAFT_SOFT)
      expect(lit).toBeGreaterThanOrEqual(last)
      expect(lit - last).toBeLessThan(0.06)
      last = lit
    }
    // Lit ground casts nothing into the air over it: the shadow's top is the ground itself.
    expect(shaftLand(30 + SHAFT_SOFT, 30, SHAFT_SOFT)).toBe(1)
    for (const bad of [NaN, Infinity]) { expect(shaftLand(bad, 1, 1)).toBe(1); expect(shaftLand(1, bad, 1)).toBe(1); expect(shaftLand(1, 1, bad)).toBe(1) }
    expect(Number.isFinite(shaftLand(1, 1, 0))).toBe(true)
  })

  it('lets light round a cloud: its shade is never black, and clear sky shades nothing', () => {
    expect(shaftCloud(0, 1)).toBe(1)
    expect(shaftCloud(0.4, 1)).toBe(1)
    expect(shaftCloud(1, 1)).toBeCloseTo(1 - SHAFT_CLOUD_MOST, 9)
    expect(shaftCloud(1, 0)).toBe(1)
    for (const cover of [-2, 0, 0.6, 1, 9, NaN]) for (const amount of [-1, 0, 0.5, 1, 4, NaN]) {
      const through = shaftCloud(cover, amount)
      expect(through).toBeGreaterThanOrEqual(1 - SHAFT_CLOUD_MOST - 1e-12)
      expect(through).toBeLessThanOrEqual(1)
    }
  })

  it('finds a step\'s place on the flat tile by its arc round the planet', () => {
    const R = 770
    // Straight down from the camera is under the camera.
    expect(shaftTile(0, R + 100, 0, R)).toEqual({ x: 0, z: 0 })
    // A quarter of the way round the planet is a quarter of its circumference along the tile.
    const quarter = shaftTile(900, 900, 0, R)!
    expect(quarter.x).toBeCloseTo(R * Math.PI / 4, 6)
    expect(quarter.z).toBeCloseTo(0, 9)
    // Close by, the tile is the level distance itself.
    const near = shaftTile(30, R + 2, -40, R)!
    expect(Math.hypot(near.x, near.z)).toBeCloseTo(50, 0)
    expect(near.z / near.x).toBeCloseTo(-40 / 30, 9)
    // The far half of the planet is not on the tile, and nothing not finite comes out.
    expect(shaftTile(10, -5, 10, R)).toBeNull()
    expect(shaftTile(NaN, 5, 1, R)).toBeNull()
    for (const p of [[1e-9, 800, 0], [5000, 1, 5000], [-300, 1200, 800]] as const) {
      const at = shaftTile(p[0], p[1], p[2], R)!
      expect(Number.isFinite(at.x + at.z)).toBe(true)
      // Never further than half way round.
      expect(Math.hypot(at.x, at.z)).toBeLessThanOrEqual(R * Math.PI / 2 + 1e-6)
    }
  })

  it('reads nothing until a world hands it maps, and takes them back out cleanly', () => {
    expect(atmoShade.strength).toBe(0)
    expect(() => { setAtmoShadeMaps(null, null); setAtmoShadeMaps(null, null) }).not.toThrow()
  })
})

describe('the space sun', () => {
  it('is the shipped sun in full air and with the setting at 0, and sharpest above the air', () => {
    expect(spaceSunCrisp(1, 1)).toBe(0)
    expect(spaceSunCrisp(0, 0)).toBe(0)
    expect(spaceSunCrisp(1, 0)).toBe(1)
    for (let air = 1, last = 0; air >= 0; air -= 0.05) {
      const crisp = spaceSunCrisp(1, air)
      // Sharpens steadily as the air thins: no step on the way up.
      expect(crisp).toBeGreaterThanOrEqual(last - 1e-12)
      expect(crisp - last).toBeLessThan(0.1)
      last = crisp
    }
    for (const setting of [-3, 0, 0.5, 1, 9, NaN, Infinity]) for (const air of [-1, 0, 0.3, 1, 7, NaN]) {
      const crisp = spaceSunCrisp(setting, air)
      expect(crisp).toBeGreaterThanOrEqual(0)
      expect(crisp).toBeLessThanOrEqual(1)
    }
  })
})

describe('room and registry', () => {
  it('registers the three settings', () => {
    for (const id of ['sky.neighbourWorlds', 'sky.limbShafts', 'sky.spaceSun']) expect(params.get(id), id).toBeDefined()
  })
})
