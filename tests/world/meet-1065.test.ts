/**
 * `?meet=<animal>` (#1065): a visit that starts beside an animal.
 *
 * What must stay true: nobody can add a family of animals the owner cannot find; every listed
 * animal that plans without a renderer gives a finite place in the world the table names for it;
 * and the start is on the ground, never in rock, on a slope or in water the vehicle cannot be on.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { CAST } from '../../src/world/creatures/cast'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import {
  MEET, MEET_ANIMALS, MEET_DRAUGHT, MEET_LEVEL, meetAfloat, meetAnimal, meetAtVent, meetLink, meetStartAt, meetSurface,
  planWhereabouts, type MeetAnimal, type MeetGround, type Whereabouts,
} from '../../src/world/creatures/meet'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

/**
 * Families that do not answer the link yet, each with the reason. A family leaves this list by
 * adding its animals to MEET and a `whereabouts` to what it mounts. A new family in CAST that is
 * in neither place fails the first test below.
 */
const UNANSWERED: Record<string, string> = {
  'alpine-sky': 'birds on the wing: a start under one is planned with the eagle',
  'desert-sea': 'not yet built: the next push, with the other animals of the water',
  'mire-sea': 'not yet built: the next push, with the other animals of the water',
  'badlands-sea': 'not yet built: the next push, with the other animals of the water',
  'volcanic-cast': 'not yet built: the next push',
  'obsidian-cast': 'not yet built: the next push',
  'drylands-cast': 'not yet built: the next push',
  'mire-cast': 'not yet built: the next push',
  'alpine-big': 'not yet built: the next push',
  'ares-cast': 'not yet built: the next push',
}

describe('the list', () => {
  it('has every family in the cast answer the link, or names it here with the reason', () => {
    const family = (animal: MeetAnimal) => (MEET[animal] as { family?: string }).family
    const answering = new Set(MEET_ANIMALS.map(family))
    for (const family of CAST) {
      const named = family.id in UNANSWERED
      expect(answering.has(family.id) || named, `${family.id} neither answers ?meet= nor is named as not answering`).toBe(true)
      expect(answering.has(family.id) && named, `${family.id} answers ?meet= and is still named as not answering`).toBe(false)
    }
    const ids = new Set(CAST.map(family => family.id))
    // An animal is answered by its family, or by the terrain when it is scenery of the sea bed.
    for (const animal of MEET_ANIMALS) {
      const from = family(animal)
      if (from === undefined) expect(meetAtVent(animal), `${animal} names neither a family nor a place the terrain answers for`).toBe(true)
      else expect(ids.has(from), `${animal} names a family that is not in the cast`).toBe(true)
    }
    for (const id of Object.keys(UNANSWERED)) expect(ids.has(id), `${id} is named here and is not in the cast`).toBe(true)
  })

  it('names a real world for every animal, and reads a link however it is typed', () => {
    for (const animal of MEET_ANIMALS) {
      expect(planetById(MEET[animal].planet), animal).toBeDefined()
      expect(Number.isInteger(MEET[animal].seed) && MEET[animal].seed > 0, animal).toBe(true)
      expect(meetLink(animal)).toContain(`meet=${animal}`)
      expect(meetAnimal(animal)).toBe(animal)
    }
    expect(meetAnimal(' Polar Bear ')).toBe('polar-bear')
    expect(meetAnimal('polar_bear')).toBe('polar-bear')
    expect(meetAnimal('unicorn')).toBeUndefined()
    expect(meetAnimal(null)).toBeUndefined()
  })
})

/** A level plain with a lake to the east of x = 15 (its bed four metres down) and a rock at the origin's north. */
const plain: MeetGround = {
  heightAt: (x) => x > 15 ? -4 : 0,
  liquidHeightAt: (x) => x > 15 ? -.2 : -Infinity,
  lavaAt: () => false,
  upAt: () => 1,
  clear: (x, z, r) => Math.hypot(x, z - 30) > 6 + r,
}
const facesIt = (animal: Whereabouts, spot: { x: number; z: number; heading: number }) => {
  const d = Math.hypot(animal.x - spot.x, animal.z - spot.z)
  // Heading 0 faces -Z: the vehicle's forward is (-sin, -cos).
  return (-Math.sin(spot.heading) * (animal.x - spot.x) - Math.cos(spot.heading) * (animal.z - spot.z)) / d
}

describe('the start', () => {
  it('is 20 to 40 m off on dry, open ground, facing the animal, whichever way the animal faces', () => {
    for (let turn = 0; turn < 12; turn++) {
      const a = turn * Math.PI / 6, animal = { x: 0, y: 0, z: 0, hx: Math.cos(a), hz: Math.sin(a) }
      const spot = meetStartAt(animal, plain)!
      expect(spot, `facing ${turn}`).toBeDefined()
      const d = Math.hypot(spot.x, spot.z)
      expect(d).toBeGreaterThanOrEqual(20)
      expect(d).toBeLessThanOrEqual(40)
      expect(spot.x, 'in the lake').toBeLessThanOrEqual(15)
      expect(plain.clear!(spot.x, spot.z, 0), 'in the rock').toBe(true)
      expect(spot.y).toBe(0)
      expect(facesIt(animal, spot)).toBeGreaterThan(.999)
    }
  })

  it('puts a vehicle that floats on the water beside an animal of the water, and no other vehicle', () => {
    const dolphin = { x: 60, y: -1, z: 0, hx: 1, hz: 0, afloat: true }
    const afloat = meetStartAt(dolphin, plain, true)!
    expect(afloat.y).toBe(-.2)
    expect(plain.liquidHeightAt(afloat.x, afloat.z) - plain.heightAt(afloat.x, afloat.z)).toBeGreaterThan(MEET_DRAUGHT)
    expect(facesIt(dolphin, afloat)).toBeGreaterThan(.999)
    // A vehicle that does not float is never started on the water: here no dry ground is within reach.
    expect(meetStartAt(dolphin, plain, false)).toBeUndefined()
    const inshore = { ...dolphin, x: 40 }
    const ashore = meetStartAt(inshore, plain, false)!
    expect(ashore.x).toBeLessThanOrEqual(15)
    expect(ashore.y).toBe(0)
  })

  it('refuses lava, a slope, a lip and a place with no ground', () => {
    const on = (over: Partial<MeetGround>) => meetSurface({ ...plain, ...over }, 0, 0, false)
    expect(on({})).toBe(0)
    expect(on({ lavaAt: () => true })).toBeNaN()
    expect(on({ upAt: () => MEET_LEVEL - .05 })).toBeNaN()
    expect(on({ heightAt: (x) => x > 2 ? 3 : 0 })).toBeNaN()
    expect(on({ heightAt: () => NaN })).toBeNaN()
    expect(on({ clear: () => false })).toBeNaN()
    expect(meetStartAt({ x: 0, y: 0, z: 0, hx: 1, hz: 0 }, { ...plain, lavaAt: () => true })).toBeUndefined()
  })
})

/** The animals whose plan needs no renderer, each in the world the table names for it. */
describe('in the worlds the table names', () => {
  const found = new Map<MeetAnimal, { at: (t: number) => Whereabouts | undefined; ground: MeetGround }>()
  beforeAll(() => {
    const world = (animal: MeetAnimal) => {
      const data = generateTerrain(MEET[animal].seed, settingsForRecipe(planetById(MEET[animal].planet)!))
      const sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
      const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
      // The sampler's ground alone: the game's liquid answers are the terrain's, and the plain above holds the water rules.
      const ground: MeetGround = {
        heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt: () => -Infinity, lavaAt: () => false,
        upAt: (x, z) => sampler.normalAt(x, z, up).y, clear,
      }
      return { data, sampler, clear, ground }
    }
    const alpine = world('goat')
    const bands = planGoats(alpine.data, alpine.sampler, { bands: goatBands.value, scurry: goatScurry.value, linger: goatLinger.value, pace: goatPace.value }, alpine.clear)
    found.set('goat', { at: t => planWhereabouts(bands.plan, 0, 0, t, alpine.ground.heightAt), ground: alpine.ground })
    const glacial = world('yeti')
    const residents = new Residents(planResidents(glacial.data, glacial.sampler), glacial.sampler, glacial.data.size)
    for (const [animal, one] of [['yeti', residents.yeti[0]], ['polar-bear', residents.bears[0]]] as const) {
      found.set(animal, { at: t => one && planWhereabouts(one.plan, one.group, one.index, t, one.ground), ground: glacial.ground })
    }
  }, 120_000)

  it.each(['goat', 'yeti', 'polar-bear'] as const)('finds a %s and a start beside it through its day', animal => {
    const { at, ground } = found.get(animal)!
    expect(meetAfloat(animal)).toBe(false)
    let starts = 0
    const times = 24
    for (let i = 0; i < times; i++) {
      const t = 1_800_000_000 + i * 157
      const where = at(t)!
      expect(where, `no ${animal} at ${t}`).toBeDefined()
      for (const value of [where.x, where.y, where.z, where.hx, where.hz]) expect(Number.isFinite(value)).toBe(true)
      const spot = meetStartAt(where, ground)
      if (!spot) continue
      starts++
      const d = Math.hypot(spot.x - where.x, spot.z - where.z)
      expect(d).toBeGreaterThanOrEqual(20)
      expect(d).toBeLessThanOrEqual(40)
      // On the ground, not under it or inside anything: the start is the ground's own height at a clear, level place.
      expect(spot.y).toBe(ground.heightAt(spot.x, spot.z))
      expect(ground.upAt(spot.x, spot.z)).toBeGreaterThanOrEqual(MEET_LEVEL)
      expect(ground.clear!(spot.x, spot.z, 0)).toBe(true)
      expect(facesIt(where, spot)).toBeGreaterThan(.999)
    }
    // An animal may stand for a while where nothing near is fit to start on (a goat on a spire); then
    // the visit starts at the pad and says so. It must not be the usual case.
    expect(starts, `${animal}: a start in ${starts} of ${times} moments`).toBeGreaterThan(times / 2)
  })
})
