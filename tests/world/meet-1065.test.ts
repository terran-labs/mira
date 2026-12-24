/**
 * `?meet=<animal>` (#1065): a visit that starts beside an animal.
 *
 * What must stay true: nobody can add a family of animals the owner cannot find; every listed
 * animal that plans without a renderer gives a finite place in the world the table names for it;
 * the start is inside the world however long the room has run, on the ground, never in rock or
 * in water the vehicle cannot be on; and an animal that is there is met, on a mountain too.
 *
 * Bugs it has caught: a dolphin link that started 2,963,067 km outside the world, because a pod's
 * path runs on with the room clock and is only brought back inside where it is drawn; and a goat
 * link that fell back to the pad because no level bench lay within 40 m of a ridge.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { CAST } from '../../src/world/creatures/cast'
import { planResidents, Residents } from '../../src/world/creatures/glacialFauna/residents'
import {
  MEET, MEET_ANIMALS, MEET_ARM_MOST, MEET_ASPECT, MEET_AT, MEET_BIG, MEET_CAMERA_BACK, MEET_CAMERA_RISE, MEET_CLOSEST, MEET_LENS, MEET_SHARE, MEET_DRAUGHT, MEET_EASY, MEET_FURTHEST, MEET_HERD, MEET_LEVEL, MEET_NEAREST, MEET_SHOW, MEET_SHOW_BY, MEET_SHOW_FROM, MEET_SHOW_REACH, MEET_SMALL, MEET_STAND, MEET_SWIMMER, meetAfloat, meetAnimal, meetAtVent, meetBand, MEET_DEPTH_APART, MEET_OFF_BED, MEET_UNDER, MEET_VENT, MEET_VENT_REACH, meetInSea, meetUnder,
  meetCameraRoom, meetFind, meetOpen, meetPicture, meetRank, meetSide, meetSmall, headingOf, meetLink, meetRefused, meetSees, meetSeesHerd, meetStartAt, meetSurface, meetWithin, planWhereabouts, startAsked, startLink, startNear, swimWhereabouts,
  type MeetAnimal, type MeetGround, type MeetSpot, type Whereabouts,
} from '../../src/world/creatures/meet'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import { whaleSharkWhereabouts } from '../../src/world/water/whaleSharks/meet'
import type { WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import type { PodPlan, SwimSea } from '../../src/world/creatures/swim/plan'
import { newSwimPose, podPose } from '../../src/world/creatures/swim/pose'
import { nextPodShow } from '../../src/world/creatures/swim/show'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { params } from '../../shared/params'
import { namesItsOwnWorld } from '../../src/core/publicWorlds'
import { LINK_HOUR, clockOf, linkHour, planetHourFor, readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import type { MeetStart } from '../../src/world/Terrain'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { multiLakeFaunaFrame, planDeerFamily, type FaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { usesGlacialBasinPasses } from '../../src/world/terrain/worldTraits'
import { camDistance, camFov, camHeight, camOffset, camZoomFar } from '../../src/core/ChaseCamera'
import { planetById } from '../../src/world/planetRecipes'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'

/**
 * Families that do not answer the link yet, each with the reason. A family leaves this list by
 * adding its animals to MEET and a `whereabouts` to what it mounts. A new family in CAST that is
 * in neither place fails the first test below.
 */
const UNANSWERED: Record<string, string> = {}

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
      if (from === undefined) expect(meetAtVent(animal) || meetInSea(animal), `${animal} names neither a family nor a place the terrain answers for`).toBe(true)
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
/**
 * The animal shows `MEET_AT` of the way across the picture of the camera behind the vehicle, on a
 * desktop screen, so neither the hull nor the panel hides it; and the nose is turned off the
 * camera's line toward it, never past it. Worked out here from the start alone, not by the code under test.
 */
const showsIt = (animal: { x: number; z: number }, spot: { x: number; z: number; heading: number; look: number; arm: number }) => {
  // A heading's forward is (-sin, -cos) and its right (cos, -sin); the camera is behind the vehicle on its own line, the start's arm away.
  const fx = -Math.sin(spot.look), fz = -Math.cos(spot.look)
  expect(spot.arm).toBeGreaterThanOrEqual(MEET_CAMERA_BACK)
  expect(spot.arm).toBeLessThanOrEqual(MEET_ARM_MOST)
  const dx = animal.x - (spot.x - fx * spot.arm), dz = animal.z - (spot.z - fz * spot.arm)
  const ahead = dx * fx + dz * fz, across = dx * Math.cos(spot.look) - dz * Math.sin(spot.look)
  expect(ahead).toBeGreaterThan(0)
  expect(.5 + across / (2 * ahead * MEET_LENS * MEET_ASPECT)).toBeCloseTo(MEET_AT, 3)
  const turned = spot.heading - spot.look
  expect(turned).toBeGreaterThan(0)
  // 45 degrees beside it; on a long arm the animal is behind the door, and the nose comes round to within 85 degrees of it.
  expect(turned).toBeLessThanOrEqual((spot.arm > MEET_CAMERA_BACK ? 95 : 45) * Math.PI / 180 + 1e-9)
  // The animal is left of the nose as well.
  expect(Math.cos(spot.heading) * (animal.x - spot.x) - Math.sin(spot.heading) * (animal.z - spot.z)).toBeLessThan(0)
}

describe('the start', () => {
  it('is 6 to 9 m off on dry, open ground, with the animal left of the nose, whichever way the animal faces', () => {
    for (let turn = 0; turn < 12; turn++) {
      const a = turn * Math.PI / 6, animal = { x: 0, y: 0, z: 0, hx: Math.cos(a), hz: Math.sin(a) }
      const spot = meetStartAt(animal, plain)!
      expect(spot, `facing ${turn}`).toBeDefined()
      const d = Math.hypot(spot.x, spot.z)
      expect(d).toBeGreaterThanOrEqual(6)
      expect(d).toBeLessThanOrEqual(9)
      expect(spot.x, 'in the lake').toBeLessThanOrEqual(15)
      expect(plain.clear!(spot.x, spot.z, 0), 'in the rock').toBe(true)
      expect(spot.y).toBe(0)
      showsIt(animal, spot)
    }
  })

  it('puts a vehicle that floats on the water beside an animal of the water, and no other vehicle', () => {
    const dolphin = { x: 60, y: -1, z: 0, hx: 1, hz: 0, afloat: true }
    const afloat = meetStartAt(dolphin, plain, true)!
    expect(afloat.y).toBe(-.2)
    expect(plain.liquidHeightAt(afloat.x, afloat.z) - plain.heightAt(afloat.x, afloat.z)).toBeGreaterThan(MEET_DRAUGHT)
    showsIt(dolphin, afloat)
    // A vehicle that does not float is never started on the water: out here no dry ground is within reach.
    const offshore = meetFind({ ...dolphin, x: 300 }, plain, false)!
    expect(offshore.spot).toBeUndefined()
    expect(meetRefused(offshore.refused)).toContain('water')
    // A vehicle that floats, with no open water in reach (a narwhal under the sea ice), starts on what is solid.
    const frozen: MeetGround = { ...plain, liquidHeightAt: () => -Infinity }
    const onIce = meetStartAt({ ...dolphin, x: 0 }, frozen, true)!
    expect(onIce.y).toBe(frozen.heightAt(onIce.x, onIce.z))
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

describe('the widening', () => {
  const goat = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
  it('looks out to 60 m when nothing 6 to 9 m off is fit, and says which rule stood in the way', () => {
    // A bench 50 m out; everything nearer is a slope no start is put on by choice.
    const ridge: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, upAt: (x, z) => Math.hypot(x, z) > 42 ? 1 : .75 }
    const found = meetFind(goat, ridge)!
    expect(found.spot!.by).toBe('wide')
    expect(found.spot!.distance).toBeGreaterThan(42)
    expect(found.spot!.distance).toBeLessThanOrEqual(60)
    expect(meetRefused(found.refused)).toContain('too steep')
  })

  it('takes ground a vehicle holds on, lip or no lip, when there is no bench in reach', () => {
    // Terraces: level treads two metres deep with a two metre riser between, so every place has a lip beside it.
    const terraces: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, heightAt: (x) => Math.floor(x / 2) * 2 }
    const found = meetFind(goat, terraces)!
    expect(found.spot!.by).toBe('flattest')
    expect(meetRefused(found.refused)).toContain('a ledge')
    showsIt(goat, found.spot!)
  })

  it('takes a slope a vehicle may roll from only when nothing gentler is within 130 m', () => {
    // A mountain side steeper than 25 degrees everywhere, and one way round it less steep than the rest.
    const side: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, upAt: (x) => x > 10 ? .78 : .7 }
    const found = meetFind(goat, side)!
    expect(found.spot!.by).toBe('steepest')
    expect(found.spot!.x).toBeGreaterThan(10)
    // With a gentle place anywhere in reach, even 100 m off, that is taken first.
    const meadow = meetFind(goat, { ...side, upAt: (x, z) => Math.hypot(x, z) > 100 ? .95 : .7 })!
    expect(meadow.spot!.by).toBe('flattest')
    expect(meadow.spot!.distance).toBeGreaterThan(100)
    expect(side.upAt(found.spot!.x, found.spot!.z)).toBeGreaterThanOrEqual(MEET_STAND)
    expect(found.spot!.distance).toBeGreaterThanOrEqual(MEET_NEAREST)
    expect(found.spot!.distance).toBeLessThanOrEqual(MEET_FURTHEST)
    showsIt(goat, found.spot!)
    // Ground nothing can stand on, and rock, are refused by every search: then there is no start, and a reason.
    const wall = meetFind(goat, { ...side, upAt: () => .4 })!
    expect(wall.spot).toBeUndefined()
    expect(meetRefused(wall.refused)).toContain('too steep')
    expect(meetFind(goat, { ...side, clear: () => false })!.spot).toBeUndefined()
  })
})

describe('the room an animal is given', () => {
  const open: MeetGround = { ...plain, heightAt: () => 0, liquidHeightAt: () => -Infinity, clear: undefined }
  it('starts 6 to 9 m off, nearer to a small animal and further from a big one, and gives a big swimmer 25 to 35 m', () => {
    // The lane lead's bands, 24 December 2026: at 14 m from the car an animal is 25 pixels tall.
    expect(meetBand({})).toEqual([6, 9])
    expect(meetBand({ keep: MEET_SMALL })).toEqual([5, 7])
    expect(meetBand({ keep: MEET_BIG })).toEqual([8, 11])
    // A family with a band of its own: the place a dolphin leaps, and later a great whale at its breath.
    expect(meetBand({ keep: MEET_SHOW, reach: MEET_SHOW_REACH })).toEqual([12, 18])
    expect(meetBand({ keep: 25, reach: 40 })).toEqual([25, 40])
    const yeti = { x: 0, y: 0, z: 0, hx: 1, hz: 0, keep: MEET_BIG }
    expect(meetStartAt(yeti, open)!.distance).toBeGreaterThanOrEqual(8)
    expect(meetStartAt(yeti, open)!.distance).toBeLessThanOrEqual(11)
    const sea: MeetGround = { ...open, heightAt: () => -9, liquidHeightAt: () => 0 }
    const whale = swimWhereabouts({ x: 0, y: -2, z: 0, hx: 1, hz: 0 })!
    expect(meetBand(whale)).toEqual([MEET_SWIMMER, MEET_SWIMMER + 10])
    const spot = meetStartAt(whale, sea, true)!
    expect(spot.distance).toBeGreaterThanOrEqual(25)
    expect(spot.distance).toBeLessThanOrEqual(35)
    // The wider searches are never nearer than the wanted band: here the sea is ice for 40 m round it.
    const hole: MeetGround = { ...sea, liquidHeightAt: (x, z) => Math.hypot(x, z) > 40 ? 0 : -Infinity }
    expect(meetStartAt(whale, hole, true)!.distance).toBeGreaterThan(40)
  })

  it('meets a walking animal where it will be when it is first seen, and stays out of its way', () => {
    // A doe walking east: twelve metres on by the time the arrival's cover lifts.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, later: { x: 12, y: 0, z: 0 } }
    const found = meetFind(doe, open)!, spot = found.spot!
    expect(found.animal.x).toBe(12)
    expect(spot.by).toBe('near')
    const d = Math.hypot(spot.x - 12, spot.z)
    expect(d).toBeGreaterThanOrEqual(6)
    expect(d).toBeLessThanOrEqual(9)
    // Never within 6 m of the way she walks meanwhile: she does not come up behind the vehicle.
    const along = Math.min(12, Math.max(0, spot.x))
    expect(Math.hypot(spot.x - along, spot.z)).toBeGreaterThanOrEqual(6 - .01)
    // And she is in the picture from the first frame, where she is now, as well as where she will be.
    expect(meetSees(open, spot.x, spot.y, spot.z, spot.look, { x: 0, y: 0, z: 0 }, true)).toBe(true)
    showsIt(found.animal, spot)
  })

  it('wants a bench under 12 degrees beside the animal, then ground under 20 beside it, and 25 only when there is no bench', () => {
    const slope = (up: number): MeetGround => ({ ...open, upAt: () => up })
    const at = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
    expect(meetStartAt(at, slope(Math.cos(10 * Math.PI / 180)))!.by).toBe('near')
    // Beside it still: a bank of 16 degrees is ground the wider search takes, and from 15 m off the animal is a speck.
    const banked = meetStartAt(at, slope(Math.cos(16 * Math.PI / 180)))!
    expect(banked.by).toBe('easy')
    expect(banked.distance).toBeLessThanOrEqual(9)
    expect(meetStartAt(at, slope(Math.cos(23 * Math.PI / 180)))!.by).toBe('flattest')
    expect(meetStartAt(at, slope(Math.cos(30 * Math.PI / 180)))!.by).toBe('steepest')
    // A bank: the normal where the wheels stand may be level and the ground still fall away within the vehicle's length.
    const bank: MeetGround = { ...open, heightAt: (x) => -.4 * Math.abs(x) }
    expect(meetSurface(bank, 0, 0, false)).toBeNaN()
    expect(meetSurface(bank, 0, 0, false, undefined, MEET_LEVEL)).toBe(-0)
  })

  it('keeps 5 m from every other member of the herd', () => {
    // The herd stands in a line straight ahead of the one asked for, where the start would be.
    const herd = [8, 9.5, 11, 12.5, 14].map(x => ({ x, z: 0 }))
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, herd }
    const found = meetFind(doe, open)!
    for (const other of herd) expect(Math.hypot(found.spot!.x - other.x, found.spot!.z - other.z)).toBeGreaterThanOrEqual(MEET_HERD)
    expect(found.spot!.by).toBe('near')
    showsIt(doe, found.spot!)
  })
})

describe('the first picture', () => {
  const open: MeetGround = { ...plain, heightAt: () => 0, liquidHeightAt: () => -Infinity, clear: undefined }
  it('is planned for the chase camera as its parameters have it', () => {
    // A camera retuned on the registry moves the picture with it, or this says so.
    expect(MEET_CAMERA_BACK).toBe(camDistance.def.default + camOffset.def.default)
    expect(MEET_LENS).toBeCloseTo(Math.tan(camFov.def.default * Math.PI / 360), 9)
    // The longest arm a start asks for is one the player can zoom to, and the camera rises along it as theirs does.
    expect(MEET_ARM_MOST).toBeLessThanOrEqual(camZoomFar.def.default + camOffset.def.default)
    expect(MEET_CAMERA_RISE).toBe(camHeight.def.default)
  })

  it('puts an animal that says how tall it is a quarter to a third across and a tenth of the height, on a desktop and a phone', () => {
    // A doe, a goat, and a bear whose family keeps vehicles eight metres off.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }, goat = { ...doe, tall: .95 }, bear = { ...doe, tall: 1.5, keep: MEET_BIG }
    for (const aspect of [1.6, 16 / 9, 2.16]) for (const animal of [doe, goat, bear]) {
      const spot = meetFind(animal, open, false, aspect)!.spot!, picture = meetPicture(open, spot, animal, aspect)
      const say = `tall ${animal.tall} on a screen ${aspect.toFixed(2)} wide: ${(picture.at * 100).toFixed(0)}% across, ${(picture.share * 100).toFixed(0)}% tall, ${spot.distance.toFixed(1)} m off`
      expect(spot.by, say).toBe('near')
      expect(picture.at, say).toBeCloseTo(MEET_AT, 3)
      expect(spot.at, say).toBeCloseTo(picture.at, 6)
      expect(spot.share!, say).toBeCloseTo(picture.share, 6)
      // Never nearer than its family lets a vehicle come, and never inside the nearest of all.
      expect(spot.distance, say).toBeGreaterThanOrEqual((animal as { keep?: number }).keep ?? MEET_CLOSEST)
      // A tenth of the height for every one of them: the size is the camera's distance from it, not the vehicle's.
      expect(picture.share, say).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
      expect(meetSmall(spot), say).toBe(false)
      // Nearer the camera than the vehicle is, which is what a tenth of the height takes.
      expect(picture.ahead, say).toBeLessThan(spot.arm)
      // Beside a doe or a goat the camera keeps its own arm. The bear keeps the vehicle eight metres off, so the vehicle stands further along the line.
      if (animal === bear) { expect(spot.arm, say).toBeGreaterThan(MEET_CAMERA_BACK); expect(spot.arm, say).toBeLessThanOrEqual(MEET_ARM_MOST) }
      else expect(spot.arm, say).toBe(MEET_CAMERA_BACK)
    }
    // A phone held upright has a fifth of the desktop's width to either side: the animal stays whole, left of the hull.
    const upright = meetPicture(open, meetFind(doe, open, false, .46)!.spot!, doe, .46)
    expect(upright.at).toBeGreaterThan(.15)
    expect(upright.at).toBeLessThan(.4)
    expect(meetSide(.46)).toBeLessThan(meetSide(1.6))
  })

  it('stands the vehicle where it can, and keeps the camera where the animal is a tenth of the picture', () => {
    // The bug this would catch: a deer on a bank met from the nearest bench, 15 m off, a twentieth of the height (the picture's second run, 24 December 2026).
    // A doe on a bank of 30 degrees that reaches nine metres round her: no vehicle holds nearer.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }
    const bank: MeetGround = { ...open, upAt: (x, z) => Math.hypot(x, z) < 9 ? Math.cos(30 * Math.PI / 180) : 1 }
    const spot = meetFind(doe, bank)!.spot!, picture = meetPicture(bank, spot, doe)
    expect(spot.by).toBe('near')
    expect(spot.distance).toBeGreaterThanOrEqual(9)
    expect(spot.arm).toBeGreaterThan(MEET_CAMERA_BACK)
    expect(picture.share).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
    expect(picture.at).toBeCloseTo(MEET_AT, 3)
    expect(picture.foot).toBeGreaterThanOrEqual(.08)
    expect(meetRank(spot)).toBe(0)
    showsIt(doe, spot)
    // A bank too wide for the longest arm: she is met all the same, smaller, and the start ranks behind any that shows one of her herd a tenth.
    const wide: MeetGround = { ...open, upAt: (x, z) => Math.hypot(x, z) < 25 ? Math.cos(30 * Math.PI / 180) : 1 }
    const far = meetFind(doe, wide)!.spot!
    expect(meetSmall(far)).toBe(true)
    expect(meetRank(far)).toBeGreaterThan(meetRank(spot))
  })

  it('takes a place with no trunk between the camera and the animal before one with a trunk there', () => {
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }
    const bare = meetFind(doe, open)!.spot!
    expect(bare.open).toBe(true)
    // A trunk half way along the line that camera looks down to her.
    const eye = { x: bare.x + Math.sin(bare.look) * bare.arm, z: bare.z + Math.cos(bare.look) * bare.arm }
    const wood: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - eye.x / 2, z - eye.z / 2) > .3 + r }
    expect(meetOpen(wood, bare.x, bare.y, bare.z, bare.look, doe, bare.arm)).toBe(false)
    const spot = meetFind(doe, wood)!.spot!
    expect(spot.by).toBe('near')
    expect(spot.open).toBe(true)
    expect(meetOpen(wood, spot.x, spot.y, spot.z, spot.look, doe, spot.arm)).toBe(true)
    // Ringed by trunks she is met all the same, and the start says a trunk may stand before her.
    const ring: MeetGround = { ...open, clear: (x, z, r) => Math.abs(Math.hypot(x, z) - 2.5) > .3 + r }
    const among = meetFind(doe, ring)!.spot!
    expect(among.open).toBe(false)
    expect(meetRank(among)).toBeGreaterThan(meetRank(spot))
  })
})

describe('the view', () => {
  it('refuses a start the animal cannot be seen from, and finds one it can', () => {
    // A bank three metres high across the way the deer faces, where the start would otherwise be.
    const bank: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, heightAt: (x) => x > 4 && x < 7 ? 3 : 0 }
    const deer = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
    // Behind the bank, on level ground 11 m off and turned to the deer, the camera sees only the bank.
    expect(meetSees(bank, 11, 0, 0, Math.PI / 2, deer)).toBe(false)
    const found = meetFind(deer, bank)!
    expect(found.spot!.seen).toBe(true)
    expect(found.spot!.x).toBeLessThan(4)
    expect(meetSees(bank, found.spot!.x, found.spot!.y, found.spot!.z, found.spot!.look, deer)).toBe(true)
    expect(meetRefused(found.refused)).toBe('')
    showsIt(deer, found.spot!)
  })

  it('wants the whole animal in the picture, feet too', () => {
    // A berm 70 cm high just in front of the deer: from beyond it the camera sees its back and not its feet.
    const berm: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, heightAt: (x) => x > 1 && x < 2.5 ? .7 : 0 }
    const deer = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
    expect(meetSees(berm, 8, 0, 0, Math.PI / 2, deer, true)).toBe(true)
    expect(meetSees(berm, 8, 0, 0, Math.PI / 2, deer)).toBe(false)
    const found = meetFind(deer, berm)!
    expect(found.spot!.seen).toBe(true)
    expect(meetSees(berm, found.spot!.x, found.spot!.y, found.spot!.z, found.spot!.look, deer)).toBe(true)
  })

  it('counts another of the herd as in the picture only ahead of the camera, left of the panel and over the ground', () => {
    const open: MeetGround = { ...plain, heightAt: () => 0, liquidHeightAt: () => -Infinity, clear: undefined }
    // The vehicle at the origin faces -Z, and the camera is nine metres behind it.
    expect(meetSeesHerd(open, 0, 0, 0, 0, { herd: [{ x: -2, z: -12 }] })).toBe(true)
    expect(meetSeesHerd(open, 0, 0, 0, 0, { herd: [{ x: 0, z: 30 }] }), 'behind the camera').toBe(false)
    expect(meetSeesHerd(open, 0, 0, 0, 0, { herd: [{ x: 14, z: -6 }] }), 'under the panel').toBe(false)
    const ridge: MeetGround = { ...open, heightAt: (_x, z) => z < -6 && z > -9 ? 5 : 0 }
    expect(meetSeesHerd(ridge, 0, 0, 0, 0, { herd: [{ x: -2, z: -12 }] }), 'behind a ridge').toBe(false)
    // An animal with no herd wants for nothing.
    expect(meetSeesHerd(open, 0, 0, 0, 0, {})).toBe(true)
  })

  it('leaves room behind the vehicle for the camera: no bank and no trunk on its line', () => {
    // The Yeti link showed the family and no buggy, the camera riding up the ice behind the start;
    // the deer link showed the buggy side on, the camera pushed round by the trunks behind it.
    const open: MeetGround = { ...plain, heightAt: () => 0, liquidHeightAt: () => -Infinity, clear: undefined }
    expect(meetCameraRoom(open, 0, 0, 0, 0)).toBe(true)
    // Heading 0 faces -Z, so the camera is toward +Z. A bank four metres high from five metres back.
    expect(meetCameraRoom({ ...open, heightAt: (_x, z) => z > 5 ? 4 : 0 }, 0, 0, 0, 0)).toBe(false)
    expect(meetCameraRoom({ ...open, heightAt: (_x, z) => z < -5 ? 4 : 0 }, 0, 0, 0, 0), 'a bank ahead is no matter').toBe(true)
    // A trunk a metre off the line, six metres back.
    const trunk: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - 1, z - 6) > .4 + r }
    expect(meetCameraRoom(trunk, 0, 0, 0, 0)).toBe(false)
    expect(meetCameraRoom(trunk, 0, 0, 0, Math.PI), 'turned about, it is ahead').toBe(true)
    // A deer that faces a cliff is met from the open side, where the camera has the ground behind it.
    const cliff: MeetGround = { ...open, heightAt: (x) => x > 12 ? 30 : 0 }
    const spot = meetFind({ x: 0, y: 0, z: 0, hx: 1, hz: 0 }, cliff)!.spot!
    expect(spot.by).toBe('near')
    expect(meetCameraRoom(cliff, spot.x, spot.y, spot.z, spot.look)).toBe(true)
  })

  it('starts all the same, and says so, when no place in reach has the animal in view', () => {
    // A marmot in a pit: the ground rises a metre and a half round it on every side.
    const pit: MeetGround = { ...plain, liquidHeightAt: () => -Infinity, clear: undefined, heightAt: (x, z) => Math.hypot(x, z) < 1 ? -4 : 0 }
    const found = meetFind({ x: 0, y: -4, z: 0, hx: 1, hz: 0 }, pit)!
    expect(found.spot).toBeDefined()
    expect(found.spot!.seen).toBe(false)
  })

  it('reads the hour a link asks for, and shows an hour as a clock does', () => {
    expect(linkHour('22')).toBe(22)
    expect(linkHour('9.5')).toBe(9.5)
    expect(linkHour(null)).toBeUndefined()
    expect(linkHour('')).toBeUndefined()
    expect(linkHour('noon')).toBeUndefined()
    expect(linkHour('31')).toBeUndefined()
    expect(clockOf(9.5)).toBe('09:30')
    expect(clockOf(LINK_HOUR)).toBe('10:00')
  })
})

/** A terrain that answers `?start=` from a ground, as the game's terrain does from its own. */
const terrainOf = (ground: MeetGround, size: number): LinkWorld['terrain'] => ({
  size, wrapSize: size,
  startAt(place, floats) {
    const spot = startNear(place, ground, floats)
    return spot && { position: new THREE.Vector3(spot.x, spot.y, spot.z), heading: spot.heading, moved: spot.moved, why: spot.why }
  },
})

describe('a start at a place', () => {
  it('reads X,Z and X,Z,HEADING and nothing else, and writes the link it reads', () => {
    expect(startAsked('574,-469,90')).toEqual({ x: 574, z: -469, degrees: 90 })
    expect(startAsked(' 574 , -469 ')).toEqual({ x: 574, z: -469 })
    for (const not of [null, '', '574', '574,', 'a,b', '1,2,north', '1,2,3,4']) expect(startAsked(not), String(not)).toBeUndefined()
    const link = startLink('ice', 698755, 574, -469, 90)
    expect(link).toBe('?planet=ice&seed=698755&start=574,-469,90')
    expect(startAsked(new URLSearchParams(link.slice(1)).get('start'))).toEqual({ x: 574, z: -469, degrees: 90 })
    expect(startLink('ice', 698755, 574.04, -469)).toBe('?planet=ice&seed=698755&start=574,-469')
    // The compass on the map: 0 north is the game's heading 0, which faces -Z; 90 east faces +X.
    expect(headingOf(0)).toBe(0)
    expect(-Math.sin(headingOf(90))).toBeCloseTo(1)
    expect(-Math.cos(headingOf(180))).toBeCloseTo(1)
  })

  it('is the asked place where a vehicle can be seated, and the nearest that will do where it cannot', () => {
    const here = startNear({ x: 0, z: 0, degrees: 90 }, plain)!
    expect(here).toMatchObject({ x: 0, y: 0, z: 0, moved: 0, heading: headingOf(90) })
    // In the lake: a buggy is put ashore and told why; a hovercraft is seated on the water where it asked.
    const ashore = startNear({ x: 30, z: 0 }, plain)!
    expect(ashore.x).toBeLessThanOrEqual(15)
    // Not on the lip of the shore: a bench, the nearest one.
    expect(ashore.moved).toBeLessThanOrEqual(22)
    expect(ashore.why).toBe('water')
    expect(startNear({ x: 30, z: 0 }, plain, true)).toMatchObject({ x: 30, y: -.2, z: 0, moved: 0 })
    // Inside the rock: out of it, by the shortest way.
    const out = startNear({ x: 0, z: 30 }, plain)!
    expect(out.why).toBe('a rock or a tree')
    expect(plain.clear!(out.x, out.z, 0)).toBe(true)
    expect(out.moved).toBeLessThanOrEqual(12)
    // With room for the camera behind it: the rock is not on its line.
    expect(meetCameraRoom(plain, out.x, out.y, out.z, out.heading)).toBe(true)
    // Nowhere to stand for 130 m: no start, and the visit uses the pad.
    expect(startNear({ x: 0, z: 0 }, { ...plain, lavaAt: () => true })).toBeUndefined()
    expect(startNear({ x: NaN, z: 0 }, plain)).toBeUndefined()
  })
})

describe('the link', () => {
  const flat: MeetGround = { ...plain, heightAt: () => 0, liquidHeightAt: () => -Infinity, clear: undefined }
  const world = (terrain: LinkWorld['terrain'], hours: number[] = [], opens = true): LinkWorld => ({ terrain, kind: 'buggy', opens, setHour: hour => hours.push(hour) })

  it('does nothing at all when the link names no start', () => {
    const link = readLinkStart(new URLSearchParams('planet=alpine&seed=894493'))
    const saved = vi.fn(() => true), hours: number[] = []
    expect(link.asks).toBe(false)
    expect(link.afloat).toBe(false)
    // A saved position is restored as it always was, and nothing is placed and no hour is set.
    expect(link.orSaved(saved)).toBe(true)
    expect(saved).toHaveBeenCalledTimes(1)
    expect(link.take(world(terrainOf(flat, 2048), hours))).toBeUndefined()
    expect(hours).toEqual([])
  })

  it('beats a saved position, is taken once, and sets the hour only for the visitor who opens the room', () => {
    for (const asked of ['start=40,50,270', 'meet=goat']) {
      const lines: string[] = [], hours: number[] = [], saved = vi.fn(() => true)
      const link = readLinkStart(new URLSearchParams(asked), line => lines.push(line))
      const goat: MeetStart = { position: new THREE.Vector3(10, 0, 0), heading: 1, animal: { x: 0, y: 0, z: 0 } }
      const terrain = { ...terrainOf(flat, 2048), meetStart: () => goat }
      expect(link.asks).toBe(true)
      // Both arrival paths ask this before they restore: with a link they never restore.
      expect(link.orSaved(saved)).toBe(false)
      expect(saved).not.toHaveBeenCalled()
      const start = link.take(world(terrain, hours))!
      expect(start).toBeDefined()
      expect(hours.length).toBeGreaterThan(0)
      // Once: a rebuild or a later arrival is the game's own, and the game moves nobody.
      expect(link.take(world(terrain, hours))).toBeUndefined()
      expect(link.orSaved(saved)).toBe(false)
      // Somebody joining a room that already runs is placed the same and changes no hour.
      const guest: number[] = []
      expect(readLinkStart(new URLSearchParams(asked), () => {}).take(world(terrain, guest, false))).toBeDefined()
      expect(guest).toEqual([])
      expect(lines.join(' ')).toContain('by the sun there')
    }
  })

  it('lets the animal win when a link names both, and says so', () => {
    const lines: string[] = []
    const link = readLinkStart(new URLSearchParams('meet=goat&start=40,50'), line => lines.push(line))
    const goat: MeetStart = { position: new THREE.Vector3(10, 0, 0), heading: 1, animal: { x: 0, y: 0, z: 0 } }
    const startAt = vi.fn()
    expect(link.take(world({ size: 2048, wrapSize: 2048, meetStart: () => goat, startAt }))).toBe(goat)
    expect(startAt).not.toHaveBeenCalled()
    expect(lines.join(' ')).toContain('the animal wins')
  })

  it('starts at the pad, and says why, for an animal that does not live here or a place that is not one', () => {
    const lines: string[] = []
    const moon = readLinkStart(new URLSearchParams('meet=goat'), line => lines.push(line))
    expect(moon.take(world({ size: 2048, wrapSize: 2048, meetStart: () => undefined }))).toBeUndefined()
    expect(lines.join(' ')).toContain('no goat lives in this world')
    const typo = readLinkStart(new URLSearchParams('start=here'), line => lines.push(line))
    expect(typo.asks).toBe(false)
    expect(lines.join(' ')).toContain('is not a place')
  })

  it('asks for a start under the water only for a vehicle that dives, and hands its depth on', () => {
    const asked: boolean[] = []
    const terrain: LinkWorld['terrain'] = {
      size: 2048, wrapSize: 2048,
      meetStart: (_animal, _floats, _aspect, dives) => {
        asked.push(dives === true)
        const turtle = { x: 0, y: -10, z: 0 }
        return dives ? { position: new THREE.Vector3(7, -9, 0), heading: 1, animal: turtle, under: true } : { position: new THREE.Vector3(7, 0, 0), heading: 1, animal: turtle }
      },
    }
    const take = (dives: boolean) => readLinkStart(new URLSearchParams('meet=turtle'), () => {})
      .take({ terrain, kind: 'hovercraft', dives, opens: false, setHour: () => {} })!
    const down = take(true)
    expect(down.under).toBe(true)
    expect(down.position.y).toBe(-9)
    const up = take(false)
    expect(up.under).toBeUndefined()
    expect(up.position.y).toBe(0)
    expect(asked).toEqual([true, false])
  })

  it('opens a room of its own, so an old public room cannot put another world under the link', () => {
    for (const animal of MEET_ANIMALS) expect(namesItsOwnWorld(new URLSearchParams(meetLink(animal).slice(1)), MEET[animal].seed), animal).toBe(true)
    expect(namesItsOwnWorld(new URLSearchParams(startLink('ice', 698755, 574, -469, 90).slice(1)), 698755)).toBe(true)
  })
})

describe('a world that repeats', () => {
  const size = 2048
  const tile: MeetGround = { ...plain, size, liquidHeightAt: () => -Infinity, heightAt: () => 0, clear: undefined }
  it('brings a place a plan gives billions of metres away back inside, and starts inside too', () => {
    // What the dolphins' plan answered on 24 December 2026, at a room clock of 1.8 billion seconds.
    const far = { x: 2963067207.3, y: -2.4, z: -2963066064.9, hx: 0, hz: 1 }
    const found = meetFind(far, tile)!
    for (const v of [found.animal.x, found.animal.z, found.spot!.x, found.spot!.z]) expect(Math.abs(v)).toBeLessThanOrEqual(size / 2)
    expect(wrapDistance(found.animal.x, found.animal.z, far.x, far.z, size)).toBeLessThan(.01)
    const d = wrapDistance(found.animal.x, found.animal.z, found.spot!.x, found.spot!.z, size)
    expect(d).toBeGreaterThanOrEqual(6)
    expect(d).toBeLessThanOrEqual(9)
  })

  it('starts across the seam from an animal at the edge, still turned to it', () => {
    const edge = { x: size / 2 - 5, y: 0, z: 0, hx: 1, hz: 0 }
    const spot = meetStartAt(edge, tile)!
    expect(spot.x).toBeLessThan(0)
    // The nearest copy of the animal is where the picture wants it, left of the nose.
    showsIt({ x: spot.x + wrapDelta(spot.x, edge.x, size), z: edge.z }, spot)
  })

  it('answers nothing for a place that is not finite, and never a start outside the world', () => {
    expect(meetFind({ x: NaN, y: 0, z: 0, hx: 1, hz: 0 }, tile)).toBeUndefined()
    expect(meetWithin({ x: Infinity, y: 0, z: 0, hx: 1, hz: 0 }, size)).toBeUndefined()
    expect(meetSurface(tile, size, 0, false)).toBeNaN()
  })
})

/** The animals whose plan needs no renderer, each in the world the table names for it. */
describe('in the worlds the table names', () => {
  // Room clocks: the wall clock in Unix seconds, as a room's is. Today's, and a spread from a
  // fixed day, so a failure can be run again.
  const clocks = [Math.floor(Date.now() / 1000), ...Array.from({ length: 23 }, (_, i) => 1_800_000_000 + i * 157)]
  /** Alpine worlds with goats: the one the table names, and others to hold the mountain rules. Seconds each to generate. */
  const GOAT_SEEDS = [MEET.goat.seed, MEET.deer.seed, 4242, 1065, 820, 2026]
  const WANTED_GOAT_WORLDS = 4
  type Home = { at: (t: number) => Whereabouts | undefined; ground: MeetGround }
  const found = new Map<string, Home>()
  const goats: { seed: number; home: Home }[] = []
  /** The mule deer of the same Alpine worlds, planned as the game plans them: the one herd, on the shore of the lake beside the pad. */
  const deer: { seed: number; homes: Home[] }[] = []
  let pod: { plan: PodPlan; sea: SwimSea } | undefined
  let sharks: WhaleSharkPlan | undefined
  beforeAll(() => {
    const world = (planet: string, seed: number) => {
      // As the game makes it: the planet applied to the registry, as a new world. Built from the recipe alone, Alpine is
      // the world of before its lakes: this test once put the deer of 373048 at 27, -10 on a bank, where the game has
      // them at 494, -677 by their lake (#1065, 24 December 2026).
      // Fresh, as a link opens it: a new Alpine world is stamped with its revision, which is what gives it its lakes (shared/alpineSierra.ts).
      applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
      const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
      // The sampler's ground alone: the game's liquid answers are the terrain's, and the plain above holds the water rules.
      const ground: MeetGround = {
        heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt: () => -Infinity, lavaAt: () => false,
        upAt: (x, z) => sampler.normalAt(x, z, up).y, clear, size: data.size,
      }
      return { data, sampler, clear, ground }
    }
    for (const seed of GOAT_SEEDS) {
      if (goats.length >= WANTED_GOAT_WORLDS) break
      const alpine = world('alpine', seed)
      // The frame the Alpine recipe gives its animals (ALPINE_FAUNA_RECIPE), and the level of its lake.
      const frame: FaunaFrame = usesGlacialBasinPasses(alpine.data) ? sierraBasinFrame(alpine.data) : multiLakeFaunaFrame(alpine.data, alpine.sampler)
      const level = frame.waterY ?? (frame.lake as { waterY?: number }).waterY ?? 0
      const herds = planDeerFamily(seed, frame, alpine.ground.heightAt, Number.isFinite(level) ? level : 0, alpine.clear, alpine.data.size)
      // The herd lives on a shore, so its ground has the lakes: no start is put in one. A lake is water where the ground is under its level, within its own reach.
      const lakes = freshwaterLakesOf(alpine.data), size = alpine.data.size
      console.info(`[meet test] deer on Alpine ${seed}: pad at ${frame.pad.x.toFixed(0)}, ${frame.pad.z.toFixed(0)}; lake level ${level.toFixed(1)}; ${lakes.length} lakes${lakes.map(l => ` (${l.x.toFixed(0)}, ${l.z.toFixed(0)}, r ${l.radius.toFixed(0)}, level ${l.elevation.toFixed(1)}${l.primary ? ', the first' : ''})`).slice(0, 3).join('')}`)
      const shore: MeetGround = {
        ...alpine.ground,
        liquidHeightAt: (x, z) => {
          const y = alpine.sampler.heightAt(x, z)
          for (const lake of lakes) if (y < lake.elevation && wrapDistance(x, z, lake.x, lake.z, size) < lake.radius * 1.3) return lake.elevation
          return -Infinity
        },
      }
      if (herds.groups.length) deer.push({ seed, homes: herds.groups.map((_, group) => ({ at: (t: number) => planWhereabouts(herds, group, 0, t, alpine.ground.heightAt), ground: shore })) })
      const bands = planGoats(alpine.data, alpine.sampler, { bands: goatBands.value, scurry: goatScurry.value, linger: goatLinger.value, pace: goatPace.value }, alpine.clear)
      if (!bands.plan.groups.length) continue
      goats.push({ seed, home: { at: t => planWhereabouts(bands.plan, 0, 0, t, alpine.ground.heightAt), ground: alpine.ground } })
    }
    const glacial = world(MEET.yeti.planet, MEET.yeti.seed)
    const residents = new Residents(planResidents(glacial.data, glacial.sampler), glacial.sampler, glacial.data.size)
    for (const [animal, one] of [['yeti', residents.yeti[0]], ['polar-bear', residents.bears[0]]] as const) {
      // As the family answers the link: a big animal, which keeps a vehicle eight metres off.
      const at = (t: number) => { const here = one && planWhereabouts(one.plan, one.group, one.index, t, one.ground); return here && { ...here, keep: MEET_BIG } }
      found.set(animal, { at, ground: glacial.ground })
    }
    // The world of the Glacial glowing plants, for `?start=`.
    found.set('glow', { at: () => undefined, ground: world('ice', 698755).ground })
    // The lagoon, planned as the game plans it, with the sea itself as the ground.
    applyPlanet(MEET.dolphin.planet, MEET.dolphin.seed)
    snapSeaLevel()
    const lagoon = sharedTerrain(MEET.dolphin.seed, currentTerrainSettings())
    const sea = planTropicSea(lagoon, { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() })
    const level = sea.sea.sea
    pod = { plan: sea.dolphins, sea: sea.sea }
    // The whale sharks of the same lagoon, planned as the game plans them.
    sharks = planWorldWhaleSharks(lagoon, { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() })
    found.set('dolphin', {
      at: t => sea.dolphins.members.length ? swimWhereabouts(podPose(sea.dolphins, sea.sea, 0, t, newSwimPose())) : undefined,
      ground: {
        heightAt: (x, z) => { const d = sea.sea.oceanDepthAt(x, z); return d > 0 ? level - d : level + 1 },
        liquidHeightAt: (x, z) => sea.sea.oceanDepthAt(x, z) > 0 ? level : -Infinity,
        lavaAt: () => false, upAt: () => 1, size: lagoon.size,
      },
    })
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }, 300_000)

  /**
   * What holds of the first picture at a start that has the animal in view: its middle a quarter
   * to a third of the way across, its head under the list at the top and its feet over the
   * controls; and for one found by the first search, a tenth of the picture's height or as near
   * that as its family lets a vehicle come. Where the search says the line is open, no trunk is on it.
   */
  const framedWell = (animal: string, ground: MeetGround, at: Whereabouts, spot: MeetSpot) => {
    const size = ground.size!, here = { ...at, x: spot.x + wrapDelta(spot.x, at.x, size), z: spot.z + wrapDelta(spot.z, at.z, size) }
    const picture = meetPicture(ground, spot, here)
    const say = `${animal}: ${(picture.at * 100).toFixed(0)}% across, ${(picture.share * 100).toFixed(0)}% tall, head ${(picture.head * 100).toFixed(0)}%, feet ${(picture.foot * 100).toFixed(0)}%`
    expect(picture.at, say).toBeGreaterThanOrEqual(.25)
    expect(picture.at, say).toBeLessThanOrEqual(1 / 3)
    expect(picture.head, say).toBeLessThanOrEqual(.78 + 1e-6)
    expect(picture.foot, say).toBeGreaterThanOrEqual(.08 - 1e-6)
    // What the start says of the size is what the picture's own arithmetic gives.
    if (at.tall) expect(spot.share!, say).toBeCloseTo(picture.share, 6)
    if (at.tall && !meetSmall(spot)) expect(picture.share, say).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
    if (spot.open) expect(meetOpen(ground, spot.x, spot.y, spot.z, spot.look, here, spot.arm), `${animal}: a trunk on the line the search called open`).toBe(true)
  }

  /** What holds of any start: inside the world, in reach, on the surface it names, clear, and with the animal where the picture wants it. */
  const sound = (animal: string, where: Whereabouts, home: Home, floats: boolean) => {
    const got = meetFind(where, home.ground, floats)!
    const half = home.ground.size! / 2, at = got.animal, spot = got.spot
    expect(Math.abs(at.x) <= half && Math.abs(at.z) <= half, `${animal} is outside the world at ${where.x}, ${where.z}`).toBe(true)
    if (!spot) return got
    expect(Math.abs(spot.x) <= half && Math.abs(spot.z) <= half, `${animal}: the start is outside the world`).toBe(true)
    const d = wrapDistance(at.x, at.z, spot.x, spot.z, home.ground.size!)
    const [from, to] = meetBand(at)
    expect(d).toBeGreaterThanOrEqual(from - .01)
    expect(d).toBeLessThanOrEqual(MEET_FURTHEST + .01)
    if (spot.by === 'near' || spot.by === 'easy' || spot.by === 'wide') { expect(d).toBeLessThanOrEqual(60.01) }
    // Beside it, or along the camera's line from it on an arm no longer than the longest.
    if (spot.by === 'near' || spot.by === 'easy') { expect(d).toBeLessThanOrEqual(Math.max(to, MEET_ARM_MOST) + .01) }
    for (const other of at.herd ?? []) expect(wrapDistance(other.x, other.z, spot.x, spot.z, home.ground.size!), `${animal}: in among its herd`).toBeGreaterThanOrEqual(Math.min(MEET_HERD, from) - .01)
    const liquid = home.ground.liquidHeightAt(spot.x, spot.z), bed = home.ground.heightAt(spot.x, spot.z)
    // On the ground or on the water, never under either or inside anything.
    // A film of water under 15 cm at a shore is ground still, as the search has it (`meetSurface`).
    const wet = liquid > bed + .15
    expect(spot.y).toBe(wet ? liquid : bed)
    if (!wet) expect(home.ground.upAt(spot.x, spot.z)).toBeGreaterThanOrEqual(spot.by === 'steepest' ? MEET_STAND : MEET_LEVEL)
    expect(home.ground.clear?.(spot.x, spot.z, 0) ?? true).toBe(true)
    // The nearest copy of the animal is left of the nose, where the camera behind shows it clear of the hull.
    const ax = spot.x + wrapDelta(spot.x, at.x, home.ground.size!), az = spot.z + wrapDelta(spot.z, at.z, home.ground.size!)
    showsIt({ ...at, x: ax, z: az }, spot)
    if (spot.seen && !at.afloat) expect(meetSees(home.ground, spot.x, spot.y, spot.z, spot.look, at, false, spot.arm), `${animal}: hidden by the ground`).toBe(true)
    if (spot.seen) expect(meetCameraRoom(home.ground, spot.x, spot.y, spot.z, spot.look, spot.arm), `${animal}: no room behind the start for the camera`).toBe(true)
    if (spot.seen && !at.afloat) framedWell(animal, home.ground, at, spot)
    return got
  }

  it('has goats to meet in four Alpine worlds, and a start beside them at every moment of their day', () => {
    expect(goats.length, `goats in ${goats.map(g => g.seed).join(', ')} only`).toBe(WANTED_GOAT_WORLDS)
    expect(goats[0].seed).toBe(MEET.goat.seed)
    for (const { seed, home } of goats) {
      const by: Record<string, number> = {}
      let least = Infinity
      for (const t of clocks) {
        const where = home.at(t)!
        expect(where, `no goat on ${seed} at ${t}`).toBeDefined()
        const got = sound(`goat on ${seed}`, where, home, false)
        // A goat that is there is met: the visit never falls back to the pad for want of a level bench.
        expect(got.spot, `goat on ${seed} at ${t}, ${where.x.toFixed(0)}, ${where.z.toFixed(0)}: no start, ${meetRefused(got.refused)}`).toBeDefined()
        by[got.spot!.by] = (by[got.spot!.by] ?? 0) + 1
        if (!got.spot!.seen) by.unseen = (by.unseen ?? 0) + 1
        least = Math.min(least, got.spot!.share ?? 0)
      }
      console.info(`[meet test] goats on Alpine ${seed}: starts by search ${JSON.stringify(by)} of ${clocks.length} moments; smallest ${(least * 100).toFixed(1)}% of the height`)
      // In the world the goat link names, a goat is a tenth of the picture at every moment. Other worlds are told, not held.
      if (seed === MEET.goat.seed) expect(least, `goats on ${seed}: the smallest of ${clocks.length} moments`).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
    }
  })

  it('shows a deer, a polar bear and a Yeti where the first picture wants them, on their own ground', () => {
    // The bug this would catch: round 15's first frames, a deer 19 m off behind a bank and bears half behind the buggy.
    expect(deer.length, 'Alpine worlds with deer').toBeGreaterThanOrEqual(1)
    console.info(`[meet test] deer planned on ${deer.length} Alpine worlds: ${deer.map(d => `${d.seed} (${d.homes.length} herds)`).join(', ')}`)
    /** What the ground is like round an animal, for the line of a world whose picture is small: how steep, how wet and how wooded, ring by ring. */
    const lie = (ground: MeetGround, at: Whereabouts): string => {
      const deg = (up: number) => (Math.acos(Math.min(1, Math.max(-1, up))) * 180 / Math.PI).toFixed(0)
      const ring = (from: number, to: number) => {
        let flat = -1, wet = 0, wood = 0, easy = 0, n = 0
        for (let r = from; r <= to; r += 1.5) for (let k = 0; k < 24; k++) {
          const x = at.x + Math.cos(k * Math.PI / 12) * r, z = at.z + Math.sin(k * Math.PI / 12) * r, up = ground.upAt(x, z)
          n++
          if (ground.liquidHeightAt(x, z) > ground.heightAt(x, z) + .15) { wet++; continue }
          if (ground.clear?.(x, z, 4) === false) wood++
          if (up >= MEET_EASY) easy++
          flat = Math.max(flat, up)
        }
        return `${from} to ${to} m: gentlest ${deg(flat)} deg, ${easy} of ${n} under 20 deg, ${wet} wet, ${wood} within 4 m of a trunk`
      }
      return `it stands at ${at.x.toFixed(0)}, ${at.z.toFixed(0)}, ${at.y.toFixed(1)} m up on ${deg(ground.upAt(at.x, at.z))} deg; ${ring(4.5, 7.5)}; ${ring(8, 11)}; ${ring(12, 16)}`
    }
    const tell = (name: string, homes: Home[]) => {
      const by: Record<string, number> = {}, why: Record<string, number> = {}, small: string[] = []
      let where = ''
      let least = Infinity, longest = 0
      for (const t of clocks) {
        // The first of its kind, then the next where the first lacks something: as the terrain asks (`meetRank`).
        let best: ReturnType<typeof sound> | undefined
        for (const home of homes) {
          const where = home.at(t)
          if (!where) continue
          expect(where.tall, `${name}: its plan gives it a height`).toBeGreaterThan(0)
          const got = sound(name, where, home, false)
          if (!best || meetRank(got.spot) < meetRank(best.spot)) best = got
          if (meetRank(best.spot) === 0) break
        }
        expect(best?.spot, `${name} at ${t}: no start`).toBeDefined()
        const key = meetRank(best!.spot) === 0 ? 'plain' : `${best!.spot!.by}${best!.spot!.seen ? '' : ', unseen'}${best!.spot!.open ? '' : ', a trunk before it'}`
        by[key] = (by[key] ?? 0) + 1
        least = Math.min(least, best!.spot!.share ?? 0)
        longest = Math.max(longest, best!.spot!.arm)
        where ||= `${best!.animal.x.toFixed(0)}, ${best!.animal.z.toFixed(0)}`
        if (meetSmall(best!.spot!) || best!.spot!.share === undefined) {
          // The first small moment of a world says what the ground round the animal is like, and everything that turned the nearer places down.
          if (!small.length) console.info(`[meet test] ${name} at ${t}, ${((best!.spot!.share ?? 0) * 100).toFixed(1)}% by ${best!.spot!.by}: ${lie(homes[0].ground, best!.animal)}; refused ${JSON.stringify(best!.refused)}`)
          small.push(`${t}: ${((best!.spot!.share ?? 0) * 100).toFixed(1)}% by ${best!.spot!.by}`)
        }
        // What turned the nearer places down, where the start is not one of them.
        const refused = meetRefused(best!.refused)
        if (refused) why[refused.replace(/, \d+ of \d+ places/, '')] = (why[refused.replace(/, \d+ of \d+ places/, '')] ?? 0) + 1
      }
      console.info(`[meet test] ${name}: first pictures ${JSON.stringify(by)} of ${clocks.length} moments; smallest ${(least * 100).toFixed(1)}% of the height; longest arm ${longest.toFixed(1)} m; first met at ${where}; ${JSON.stringify(why)}`)
      return small.map(one => `${name} at ${one}`)
    }
    // Every world is told before any fails, so one run says how each of them stands.
    // Held: the worlds the table names, which are the links we hand out. Told only: any other world a player may type,
    // where a herd in a wood is as large as its wood allows (Alpine 1065: 53 of 72 places beside it within 4 m of a trunk).
    const held: string[] = [], told: string[] = []
    for (const { seed, homes } of deer) (seed === MEET.deer.seed ? held : told).push(...tell(`deer on Alpine ${seed}`, homes))
    for (const animal of ['polar-bear', 'yeti']) held.push(...tell(animal, [found.get(animal)!]))
    if (told.length) console.info(`[meet test] smaller than a tenth on worlds no link names, ${told.length} moments: ${told.join('; ')}`)
    expect(deer.some(d => d.seed === MEET.deer.seed), 'deer in the world the table names').toBe(true)
    // The rule (the lane lead, 24 December 2026): a tenth of the height, for the animal asked for, at every moment.
    expect(held, `smaller than a tenth of the height at ${held.length} moments`).toEqual([])
  })

  it('opens at mid morning by the sun at the place, and in the dark there when the link asks for 22', () => {
    // The Glacial glowing plants stood in full daylight at planet hour 23:44: the sun is local.
    const size = found.get('yeti')!.ground.size!, now = 1_800_000_000, x = 574
    applyPlanet('ice', 698755)
    try {
      for (const wanted of [LINK_HOUR, linkHour('22')!]) {
        params.set(sunTimeOfDay.def.id, planetHourFor(x, size, wanted, now), 'preset')
        params.set(sunDayEpoch.def.id, now, 'preset')
        // Within a minute of the asked hour, by the sun at that place, whatever the planet's own hour.
        expect(Math.abs(((hourWhere(x, size, now) - wanted + 36) % 24) - 12), `asked ${wanted}`).toBeLessThan(.02)
      }
    } finally {
      applyPlanet('volcanic', 1)
      snapSeaLevel()
    }
  })

  it('starts at or beside the asked place on ground a vehicle holds on, at the asked heading, with a saved position waiting', () => {
    // The Glacial glowing plants (the first thing the link was wanted for), and a bench beside the goats of Alpine.
    const glow = { planet: 'ice', seed: 698755, x: 574, z: -469, degrees: 135, ground: found.get('glow')!.ground }
    const bench = clocks.map(t => meetFind(goats[0].home.at(t)!, goats[0].home.ground)!.spot!).find(spot => spot.by !== 'steepest')!
    expect(bench, 'no ground a vehicle holds on beside the goats at any moment').toBeDefined()
    const ridge = { planet: 'alpine', seed: goats[0].seed, x: bench.x, z: bench.z, degrees: 300, ground: goats[0].home.ground }
    for (const place of [glow, ridge]) {
      const lines: string[] = [], hours: number[] = [], saved = vi.fn(() => true)
      const link = readLinkStart(new URLSearchParams(startLink(place.planet, place.seed, place.x, place.z, place.degrees).slice(1)), line => lines.push(line))
      expect(link.orSaved(saved)).toBe(false)
      expect(saved).not.toHaveBeenCalled()
      const size = place.ground.size!
      const start = link.take({ terrain: terrainOf(place.ground, size), kind: 'buggy', opens: true, setHour: hour => hours.push(hour) })!
      expect(start, lines.join(' ')).toBeDefined()
      // A bench is looked for within 30 m before the asked place is taken as it is: a start the car rolls from is no start.
      expect(wrapDistance(start.position.x, start.position.z, place.x, place.z, size), lines.join(' ')).toBeLessThanOrEqual(30.01)
      expect(place.ground.upAt(start.position.x, start.position.z), lines.join(' ')).toBeGreaterThanOrEqual(MEET_LEVEL)
      expect(start.heading).toBe(headingOf(place.degrees))
      expect(start.position.y).toBe(place.ground.heightAt(start.position.x, start.position.z))
      expect(hours.length).toBe(1)
    }
  })

  it.each(['yeti', 'polar-bear'] as const)('finds a %s and a start beside it through its day', animal => {
    const home = found.get(animal)!
    expect(meetAfloat(animal)).toBe(false)
    for (const t of clocks) {
      const where = home.at(t)!
      expect(where, `no ${animal} at ${t}`).toBeDefined()
      for (const value of [where.x, where.y, where.z, where.hx, where.hz]) expect(Number.isFinite(value)).toBe(true)
      const got = sound(animal, where, home, false)
      expect(got.spot, `${animal} at ${t}: no start, ${meetRefused(got.refused)}`).toBeDefined()
    }
  })

  it('starts the dolphin link beside the place one of the pod is next out of the water, a little before it is', () => {
    // The first dolphin link started in the right place over an empty sea: the pod was three metres down.
    const home = found.get('dolphin')!, pose = newSwimPose()
    for (const t of clocks) {
      const show = nextPodShow(pod!.plan, pod!.sea, t, MEET_SHOW_FROM, MEET_SHOW_BY)!
      expect(show, `nothing of the pod shows after ${t}`).toBeDefined()
      expect(show.t - t, `${show.kind} at ${show.t}`).toBeGreaterThanOrEqual(MEET_SHOW_FROM)
      // The plan's own place at that moment, with the animal out of the water there.
      podPose(pod!.plan, pod!.sea, show.member, show.t, pose)
      expect([pose.x, pose.z]).toEqual([show.x, show.z])
      expect(Math.max(pose.air, pose.breath, pose.upright), `${show.kind} at ${show.t}`).toBeGreaterThan(.5)
      if (show.t - t > MEET_SHOW_BY) continue
      const here = { x: show.x, y: show.y, z: show.z }
      const got = sound('dolphin', { ...here, hx: -show.hz, hz: show.hx, afloat: true, keep: MEET_SHOW, reach: MEET_SHOW_REACH, later: here }, home, true)
      expect(got.spot, `dolphin ${show.kind} at ${show.t}: no start, ${meetRefused(got.refused)}`).toBeDefined()
    }
  })

  it('meets a whale shark beside its path: on the water, and under it for a vehicle that dives', () => {
    expect(MEET['whale-shark'].seed).toBe(MEET.dolphin.seed)
    expect(sharks!.families.length, 'no whale shark family in the world the table names').toBeGreaterThan(0)
    const home = found.get('dolphin')!
    let under = 0
    for (const t of clocks) {
      const where = whaleSharkWhereabouts(sharks!, t)!
      expect(where, `no whale shark at ${t}`).toBeDefined()
      for (const value of [where.x, where.y, where.z, where.hx, where.hz]) expect(Number.isFinite(value)).toBe(true)
      // In the sea: the place it will be is water, and it is under the surface there.
      expect(home.ground.liquidHeightAt(where.x, where.z)).toBeGreaterThan(where.y)
      const got = sound('whale-shark', where, home, true)
      expect(got.spot, `whale shark at ${t}: no start on the water, ${meetRefused(got.refused)}`).toBeDefined()
      const deep = meetUnder(where.below!, home.ground)
      if (!deep) continue
      under++
      const spot = deep.spot, bed = home.ground.heightAt(spot.x, spot.z), top = home.ground.liquidHeightAt(spot.x, spot.z)
      expect(spot.y).toBeGreaterThanOrEqual(bed + MEET_OFF_BED - 1e-6)
      expect(spot.y).toBeLessThanOrEqual(top - MEET_UNDER + 1e-6)
      const d = wrapDistance(deep.animal.x, deep.animal.z, spot.x, spot.z, home.ground.size!)
      expect(d).toBeGreaterThanOrEqual(MEET_SHOW - .01)
    }
    // It lives in deep water, so a start under it is the rule and not the exception.
    expect(under, 'the whale shark is hardly ever met under the water').toBeGreaterThan(clocks.length / 2)
  })

  it('meets the dolphins inside the lagoon, afloat, at the room clock of today', () => {
    const home = found.get('dolphin')!
    for (const t of clocks) {
      const where = home.at(t)!
      expect(where, `no dolphin at ${t}`).toBeDefined()
      const got = sound('dolphin', where, home, true)
      expect(got.spot, `dolphin at ${t}: no start, ${meetRefused(got.refused)}`).toBeDefined()
      // A dolphin is in open water, so a vehicle that floats starts on it.
      expect(home.ground.liquidHeightAt(got.spot!.x, got.spot!.z)).toBeGreaterThan(home.ground.heightAt(got.spot!.x, got.spot!.z) + MEET_DRAUGHT)
    }
  })
})

/**
 * A start under the water, for the hovercraft beside what shows nothing above it (#1065). The
 * faults it holds off: a start in the bed or at the surface, where the craft does not become the
 * submarine; one with the bed between the camera and the animal; and one so far above a bed
 * animal that it is a speck in the dark.
 */
describe('a start under the water', () => {
  // A sea twenty metres deep with a level bed.
  const deep: MeetGround = { heightAt: () => -20, liquidHeightAt: () => 0, lavaAt: () => false, upAt: () => 1 }

  it('is beside the animal at its depth, clear of the bed and well under the surface', () => {
    for (const depth of [-3, -8, -15, -20]) {
      for (let turn = 0; turn < 6; turn++) {
        const a = turn * Math.PI / 3, animal: Whereabouts = { x: 0, y: depth, z: 0, hx: Math.cos(a), hz: Math.sin(a), afloat: true, keep: MEET_NEAREST }
        const found = meetUnder(animal, deep)!
        expect(found, `depth ${depth}, facing ${turn}`).toBeDefined()
        const spot = found.spot, d = Math.hypot(spot.x, spot.z)
        expect(d).toBeGreaterThanOrEqual(6 - 1e-6)
        expect(d).toBeLessThanOrEqual(9 + 1e-6)
        expect(spot.y).toBeGreaterThanOrEqual(-20 + MEET_OFF_BED)
        expect(spot.y).toBeLessThanOrEqual(-MEET_UNDER)
        expect(Math.abs(spot.y - depth)).toBeLessThanOrEqual(MEET_DEPTH_APART)
        showsIt(animal, spot)
        expect(meetSees(deep, spot.x, spot.y, spot.z, spot.look, animal, false, spot.arm)).toBe(true)
      }
    }
  })

  it('is not offered where the water is too shallow to be under, or is not water', () => {
    const shoal: MeetGround = { ...deep, heightAt: () => -4 }
    expect(meetUnder({ x: 0, y: -3, z: 0, hx: 1, hz: 0, afloat: true }, shoal)).toBeUndefined()
    expect(meetUnder({ x: 0, y: -8, z: 0, hx: 1, hz: 0, afloat: true }, { ...deep, lavaAt: () => true })).toBeUndefined()
    expect(meetUnder({ x: 0, y: -8, z: 0, hx: 1, hz: 0, afloat: true }, { ...deep, liquidHeightAt: () => -Infinity })).toBeUndefined()
  })

  it('keeps the bed out of the line to an animal on it', () => {
    // A ridge six metres high runs north to south, four to six metres east of an animal on the bed.
    const ridge: MeetGround = { ...deep, heightAt: (x) => x > 4 && x < 6 ? -14 : -20 }
    const animal: Whereabouts = { x: 0, y: -20, z: 0, hx: 1, hz: 0, afloat: true, keep: MEET_NEAREST }
    const spot = meetUnder(animal, ridge)!.spot
    expect(spot.x, 'behind the ridge').toBeLessThan(4)
    expect(meetSees(ridge, spot.x, spot.y, spot.z, spot.look, animal, false, spot.arm)).toBe(true)
    expect(meetCameraRoom(ridge, spot.x, spot.y, spot.z, spot.look, spot.arm, true)).toBe(true)
  })

  it('starts 8 to 12 m from a hot vent, near the bed', () => {
    const vent: Whereabouts = { x: 0, y: -18.5, z: 0, hx: 1, hz: 0, afloat: true, keep: MEET_VENT, reach: MEET_VENT_REACH }
    const spot = meetUnder(vent, deep)!.spot
    const d = Math.hypot(spot.x, spot.z)
    expect(d).toBeGreaterThanOrEqual(8 - 1e-6)
    expect(d).toBeLessThanOrEqual(12 + 1e-6)
    expect(spot.y).toBeLessThanOrEqual(-20 + MEET_OFF_BED + 2.5)
  })

  it('keeps what stands on the bed off the line from the camera, as another vent of the field would', () => {
    const vent: Whereabouts = { x: 0, y: -18.5, z: 0, hx: 1, hz: 0, afloat: true, keep: MEET_VENT, reach: MEET_VENT_REACH }
    const plain = meetUnder(vent, deep)!.spot
    // Something a metre across, five metres from the vent on the line the first choice looks along.
    const ex = plain.x + Math.sin(plain.look) * plain.arm, ez = plain.z + Math.cos(plain.look) * plain.arm, far = Math.hypot(ex, ez)
    const bx = ex / far * 5, bz = ez / far * 5
    const field: MeetGround = { ...deep, clear: (x, z, r) => Math.hypot(x - bx, z - bz) >= r + 1 }
    expect(meetOpen(field, plain.x, plain.y, plain.z, plain.look, vent, plain.arm), 'the first choice looks through it').toBe(false)
    const spot = meetUnder(vent, field)!.spot
    expect(spot.open).toBe(true)
    expect(meetOpen(field, spot.x, spot.y, spot.z, spot.look, vent, spot.arm)).toBe(true)
  })
})
