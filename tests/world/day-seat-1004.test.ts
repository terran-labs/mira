/**
 * Joining a public world whose landing is in night starts on its day side (#1004).
 *
 * The bugs these catch: a newcomer set down in the dark, in the shade of a hill, in lava, on a bridge, on a rock or on
 * somebody already there; a road seat that faces away from everyone; and a friend who followed an invite sent elsewhere.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { invitedTo } from '../../src/core/entryWorld'
import { LandingHour, openingHour } from '../../src/world/landingHour'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { daySeat, sunIsUp, sunReaches, type DayGround } from '../../src/world/terrain/daySeat'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { flatDistXZ, materializationPointOf } from '../../src/world/terrain/spawn'

const SIZE = 2048, BEST = 11.5
let before: ReturnType<typeof params.snapshot>
beforeEach(() => { before = params.snapshot(); setDayClock(() => 1_800_000_000); params.set('sun.spatialScale', 1); params.set('sun.dayLength', 0) })
afterEach(() => { params.applySnapshot(before, 'preset'); setDayClock(() => Date.now() / 1000) })

/** Put midnight over the place, whatever the clock counts from. */
function midnightAt(x: number, size = SIZE) {
  params.set('sun.timeOfDay', (Number(params.get('sun.timeOfDay')!.value) - hourWhere(x, size) + 48) % 24)
  expect(Math.min(hourWhere(x, size), 24 - hourWhere(x, size))).toBeLessThan(0.01)
}
/** A flat world with one road straight round it, and what a test puts there. */
function flat(extra: Partial<DayGround> = {}, road = true): DayGround {
  const points = Array.from({ length: SIZE / 4 }, (_, i) => ({ x: i * 4 - SIZE / 2, y: 10, z: 100 }))
  return { size: SIZE, wrapSize: SIZE, heightAt: () => 10, normalAt: (_x, _z, out) => out.set(0, 1, 0),
    roadPaths: () => road ? [{ kind: 'plain', closed: true, width: 8, points }] : [], ...extra }
}
const pad = { x: 0, z: 0 }

describe('a start on the day side', () => {
  it('is on the nearest road near the best hour, facing along it toward the landing', () => {
    midnightAt(0)
    const seat = daySeat(flat(), pad, BEST)!
    expect(seat.position.z).toBe(100)
    expect(hourWhere(seat.position.x, SIZE)).toBeGreaterThanOrEqual(BEST - 1)
    expect(hourWhere(seat.position.x, SIZE)).toBeLessThan(BEST - 0.7)
    expect(-Math.sin(seat.heading) * Math.sign(-seat.position.x)).toBeGreaterThan(0.99)
  })

  it('passes over lava, rocks, bridges, steep banks and people', () => {
    midnightAt(0)
    const first = daySeat(flat(), pad, BEST)!.position.x, here = (x: number) => Math.abs(x - first) < 40
    const faults: [string, DayGround][] = [
      ['lava', flat({ liquidKindAt: x => here(x) ? 'lava' : null })],
      ['rocks', flat({ meetClear: x => !here(x) })],
      ['a bridge', flat({ heightAt: x => here(x) ? 2 : 10 })],
      ['a bank', flat({ normalAt: (x, _z, out) => here(x) ? out.set(0.8, 0.6, 0) : out.set(0, 1, 0) })],
      ['a cavern', flat({ isInsideCavernAt: x => here(x) })],
    ]
    for (const [what, ground] of faults) expect(here(daySeat(ground, pad, BEST)!.position.x), what).toBe(false)
    const taken = daySeat(flat(), pad, BEST, [{ x: first, z: 100 }])!
    expect(flatDistXZ(taken.position.x, taken.position.z, first, 100, SIZE)).toBeGreaterThan(8)
  })

  it('leaves the shade of a hill for the sun, and takes open ground where no road is lit', () => {
    midnightAt(0)
    const first = daySeat(flat(), pad, BEST)!.position.x
    // Before noon the sun stands over +X: a ridge just beyond the first seat shades it.
    const ridge = flat({ heightAt: (x, z) => Math.abs(x - first - 40) < 20 && Math.abs(z - 100) < 200 ? 400 : 10 })
    expect(sunReaches(flat(), first, 100)).toBe(true)
    expect(sunReaches(ridge, first, 100)).toBe(false)
    const seat = daySeat(ridge, pad, BEST)!
    expect(sunReaches(ridge, seat.position.x, seat.position.z)).toBe(true)
    const open = daySeat(flat({}, false), pad, BEST)!
    expect(Math.abs(hourWhere(open.position.x, SIZE) - BEST)).toBeLessThan(1.01)
    // A road at dusk is no better than open ground at noon.
    const dusk = flat({ roadPaths: () => [{ kind: 'plain', closed: false, width: 8, points: [0, 4, 8, 12].map(d => ({ x: -560 + d, y: 10, z: 100 })) }] })
    expect(sunIsUp(-556, 100, SIZE)).toBe(true)
    expect(Math.abs(hourWhere(daySeat(dusk, pad, BEST)!.position.x, SIZE) - BEST)).toBeLessThan(1.01)
  })

  it('offers clear places beside it, and nothing where the whole planet is in night', () => {
    midnightAt(0)
    const { position, beside } = daySeat(flat(), pad, BEST)!
    expect(beside.length).toBeGreaterThanOrEqual(7)
    for (const [i, a] of beside.entries()) for (const b of [position, ...beside.slice(0, i)]) expect(flatDistXZ(a.x, a.z, b.x, b.z, SIZE)).toBeGreaterThan(6.5)
    params.set('sun.spatialScale', 0)
    midnightAt(0)
    expect(daySeat(flat(), pad, BEST)).toBeUndefined()
  })

  it.each([['volcanic', 42], ['archipelago', 5], ['ares', 373048]] as const)('is found in %s whatever the hour', (id, seed) => {
    const recipe = planetById(id)
    if (!recipe) throw Error(`no planet ${id}`)
    applyPlanet(id, seed, { source: 'preset' })
    params.set('sun.dayLength', 0)
    const data = generateTerrain(seed, settingsForRecipe(recipe))
    sealSeam(data)
    const sampler = new HeightSampler(data), landing = materializationPointOf(sampler)
    const ground: DayGround = { size: data.size, wrapSize: data.size, heightAt: (x, z) => sampler.heightAt(x, z), normalAt: (x, z, out) => sampler.normalAt(x, z, out), roadPaths: () => data.roads }
    midnightAt(landing.x, data.size)
    const best = openingHour(), seat = daySeat(ground, landing, best)!
    expect(Math.abs(hourWhere(seat.position.x, data.size) - best), `${id} opens at ${best}`).toBeLessThan(1.01)
    expect(sunReaches(ground, seat.position.x, seat.position.z)).toBe(true)
  })
})

describe('who starts there', () => {
  it('knows an invite to a public world from a tap, another planet and the page\'s own reload', () => {
    const asked = (link: string) => invitedTo(new URLSearchParams(link), 'volcanic')
    expect(asked('planet=volcanic')).toBe(true)
    for (const link of ['', 'planet=ice', 'planet=volcanic&seed=5', 'planet=volcanic&autoplay=1']) expect(asked(link), link).toBe(false)
  })

  it('leaves a visitor who sets the hour of a new world at its landing', () => {
    applyPlanet('volcanic', 42)
    const state = { alone: true }
    const hour = new LandingHour({ size: SIZE, wrapSize: SIZE, ready: true, materializationPoint: () => ({ position: { x: 300, y: 0, z: 0 }, heading: 0 }), spawnPoint: () => { throw Error('the pad is known') } } as never, () => state.alone)
    expect(hour.pending).toBe(false)
    hour.begin()
    expect(hour.pending).toBe(true)
    state.alone = false
    expect(hour.pending).toBe(false)
    state.alone = true
    hour.lift()
    expect(hour.pending).toBe(false)
  })
})
