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
  MEET, MEET_ANIMALS, MEET_ARM_MOST, MEET_ASPECT, MEET_AT, MEET_FOOT_TALL, MEET_FOOT_WIDE, MEET_LOOK_UP, MEET_RIDE, MEET_ARM_CLEAR, meetArmClear, meetCameraUp, meetFlat, meetFloor, MEET_BIG, MEET_CAMERA_BACK, MEET_CAMERA_RISE, MEET_CLOSEST, MEET_LENS, MEET_SHARE, MEET_DRAUGHT, MEET_EASY, MEET_FURTHEST, MEET_HERD, MEET_LEVEL, MEET_MOMENT_MOST, MEET_NEAREST, MEET_SHOW, MEET_SHOW_BY, MEET_SHOW_FROM, MEET_SHOW_REACH, MEET_SMALL, MEET_STAND, MEET_STAY, MEET_PASS, MEET_SWIMMER, meetAfloat, meetAnimal, meetAtVent, meetBand,
  meetBoughs, meetCameraRoom, meetCrowned, MEET_CROWN, MEET_PORTRAIT_GIRTH, meetThrough, meetTall, meetWaits, meetWatch, meetWatches, MEET_WATCH_WITHIN, meetFind, meetLow, meetOpen, meetPicture, meetRank, meetShaded, meetSide, meetSmall, headingOf, meetLink, meetRefused, meetSees, meetSeesHerd, meetStartAt, meetSurface, meetWithin, planMoment, planWhereabouts, startAsked, startLink, startNear, swimWhereabouts,
  type MeetAnimal, type MeetGround, type MeetSpot, type Whereabouts,
} from '../../src/world/creatures/meet'
import { planTropicSea } from '../../src/world/creatures/seaFauna/world'
import type { PodPlan, SwimSea } from '../../src/world/creatures/swim/plan'
import { newSwimPose, podPose } from '../../src/world/creatures/swim/pose'
import { nextPodShow } from '../../src/world/creatures/swim/show'
import { applyPlanet } from '../../src/world/planets'
import { curveParam, curveRadius } from '../../src/world/curve'
import { rigidCurve } from '../../shared/previewParams'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { params, worldSeed } from '../../shared/params'
import { canonicalSeed, joinRoom, namesItsOwnWorld } from '../../src/core/publicWorlds'
import { RESUME_KEY, ResumeSession } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { LINK_HOUR, clockOf, linkHour, planetHourFor, readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import type { MeetPose, MeetStart } from '../../src/world/Terrain'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { crownsOf } from '../../src/world/terrain/canopyCover'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { BADLANDS, DESERT, type DrylandPlan } from '../../src/world/creatures/drylandFauna/plan'
import { drylandPose, newFrame, owlRest } from '../../src/world/creatures/drylandFauna/pose'
import { planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_CHIPMUNK } from '../../src/world/creatures/worldFauna/speciesSmall'
import { multiLakeFaunaFrame, planDeerFamily, type FaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { usesGlacialBasinPasses } from '../../src/world/terrain/worldTraits'
import { CAMERA_MODE, ChaseCamera, camMode, camClearance, camDistance, camFov, camHeight, camOffset, camZoomFar, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { LINK_HOLD_MOVE, LINK_HOLD_PLACED, LINK_POSE_CLEAR, LINK_POSE_HULL, LINK_POSE_STILL, linkCameraHold } from '../../src/core/linkCamera'
import { RAPIER, initPhysics } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'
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
/**
 * How finely a planned picture is held, as a share of its width or its height. The plan reckons
 * the size and the place from the drawn distance its ring asks for; the picture has them from
 * where the lens ends up, which on a round planet rides a little higher or lower than the animal
 * and so a little nearer or further along the ground. The two differ by under half a percent of
 * the picture (five pixels of 1080), which no one can see; on a flat world they are the same
 * number. Every check of a picture's size or place takes its allowance from here, and none
 * carries a number of its own.
 */
const ROUND_FINE = .005
const fine = (ground: { curve?: number } | undefined, flat: number = 1e-6): number =>
  ground?.curve !== undefined && Number.isFinite(ground.curve) ? ROUND_FINE : flat

/**
 * The animal shows `MEET_AT` of the way across the picture of the camera behind the vehicle, on a
 * desktop screen, so neither the hull nor the panel hides it; and the nose is turned off the
 * camera's line toward it, never past it. Worked out here from the start alone, not by the code under test.
 */
const showsIt = (animal: { x: number; z: number }, spot: { x: number; y?: number; z: number; heading: number; look: number; arm: number }, curve?: number) => {
  // A heading's forward is (-sin, -cos) and its right (cos, -sin); the camera is behind the vehicle on its own line, the start's arm away.
  const fx = -Math.sin(spot.look), fz = -Math.cos(spot.look)
  expect(spot.arm).toBeGreaterThanOrEqual(MEET_CAMERA_BACK)
  expect(spot.arm).toBeLessThanOrEqual(MEET_ARM_MOST)
  // On a round planet the camera stands nearer along the ground, by its height over the planet's radius (ChaseCamera `placeCurvedCamera`);
  // what is drawn is further off in every direction alike, which moves nothing across the picture.
  const round = curve !== undefined && Number.isFinite(curve) && spot.y !== undefined
  const back = spot.arm * (round ? curve! / (curve! + spot.y! + Math.max(2, .6 + .15 * spot.arm)) : 1)
  const dx = animal.x - (spot.x - fx * back), dz = animal.z - (spot.z - fz * back)
  const ahead = dx * fx + dz * fz, across = dx * Math.cos(spot.look) - dz * Math.sin(spot.look)
  expect(ahead).toBeGreaterThan(0)
  // To the round planet's allowance where the world is round; to a tenth of that on a flat one.
  expect(Math.abs(.5 + across / (2 * ahead * MEET_LENS * MEET_ASPECT) - MEET_AT)).toBeLessThan(fine(round ? { curve: curve! } : undefined, ROUND_FINE / 10))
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

  // The bug it catches: preview round 20's polar bear, 9 m off in the first frame of `?meet=polar-bear`, had walked to
  // 14 m and out of the picture six seconds on. The start looked ahead to the uncover and no further.
  it('meets a walking animal from where it is still in the picture seconds into the visit, and not on its way there', () => {
    // A doe walking east at 1.2 m/s: where she is when the cover lifts, and where she has walked to `MEET_STAY` seconds after.
    const on = 12 + 1.2 * MEET_STAY
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07, later: { x: 12, y: 0, z: 0 }, after: { x: on, y: 0, z: 0 } }
    for (const aspect of [MEET_ASPECT, .46]) {
      const found = meetFind(doe, open, false, aspect)!, spot = found.spot!
      expect(spot.by).toBe('near')
      // In the first picture she is before the lens where the plan puts her, as for one that stands.
      expect(meetPicture(open, spot, found.animal, aspect).ahead).toBeGreaterThan(1)
      if (aspect > 1) showsIt(found.animal, spot)
      // On a desktop there is such a place on open ground. A phone's picture is some six metres wide where she stands and
      // she walks eight: there the start says when she will leave it, and is never wrong when it says she stays.
      if (aspect > 1) expect(spot.leaves).toBeUndefined()
      if (!spot.leaves) {
        // Where she has walked to is before the lens and between the picture's edges.
        const then = meetPicture(open, spot, { x: on, y: 0, z: 0, tall: doe.tall }, aspect)
        expect(then.ahead).toBeGreaterThan(1)
        expect(then.at).toBeGreaterThan(aspect > 1 ? .1 - 1e-9 : .06 - 1e-9)
        expect(then.at).toBeLessThan(aspect > 1 ? .72 + 1e-9 : .94 + 1e-9)
      }
      // And she never walks into the vehicle on the way.
      const along = Math.min(on, Math.max(12, spot.x))
      expect(Math.hypot(spot.x - along, spot.z)).toBeGreaterThanOrEqual(Math.min(MEET_PASS, spot.distance) - .02)
    }
    // One that stands where it is, asked the same way, is met exactly as before.
    const still = { ...doe, later: undefined, after: { x: .3, y: 0, z: 0 } }
    const plain = meetFind({ ...still, after: undefined }, open)!.spot!, same = meetFind(still, open)!.spot!
    expect(same.look).toBe(plain.look)
    expect(same.x).toBe(plain.x)
  })

  // The bug it catches: the specks of preview rounds 20 and 21. A jerboa, a prairie dog and the Badlands owl, met from behind
  // the vehicle like a deer, stood under 3% of the picture's height. And the lead's limits on the cure: the lens in no trunk
  // or rock, the other side of the animal before today's picture, and today's picture where neither will do.
  it('meets an animal under 0.6 m tall with a lens that stands beside it, the vehicle whole behind it', () => {
    const owl = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: meetTall('burrowing-owl')! }
    expect(owl.tall).toBeLessThan(.6)
    for (const aspect of [MEET_ASPECT, .46]) {
      const spot = meetFind(owl, open, false, aspect)!.spot!, pose = spot.pose!
      expect(spot.by).toBe('near')
      expect(pose, 'a lens of its own').toBeDefined()
      expect(spot.seen).toBe(true)
      // The animal: 12 to 20% of the height, its feet over what covers the foot of the picture, well inside its width.
      const foot = meetThrough(pose, 0, 0, 0, aspect), head = meetThrough(pose, 0, owl.tall, 0, aspect)
      expect(foot.ahead).toBeGreaterThan(.4)
      expect(head.up - foot.up).toBeGreaterThan(.12)
      expect(head.up - foot.up).toBeLessThan(.2)
      expect(foot.up).toBeGreaterThan(meetFloor(aspect))
      expect(Math.abs(foot.at - .5)).toBeLessThan(.3)
      // The vehicle: beyond it, as far from it as any animal keeps one, over its feet in the picture and its roof under the top.
      expect(Math.hypot(spot.x, spot.z)).toBeGreaterThanOrEqual(MEET_CLOSEST - .01)
      const wheels = meetThrough(pose, spot.x, spot.y, spot.z, aspect), roof = meetThrough(pose, spot.x, spot.y + 2, spot.z, aspect)
      expect(wheels.ahead).toBeGreaterThan(foot.ahead + 3)
      expect(wheels.up).toBeGreaterThan(foot.up)
      expect(roof.up).toBeLessThan(.95)
      expect(Math.abs(wheels.at - .5)).toBeLessThan(.3)
      // The lens: its near plane short of where its lowest line of sight meets the ground, so the ground is not cut.
      expect(pose.near).toBeLessThan(pose.y / Math.tan(Math.atan(MEET_LENS) - pose.pitch))
    }
    // The smallest of the table, a tree frog 4.5 cm tall: about 18% of the height, the vehicle out of the picture if it must be,
    // and the ground under the lens still not cut by its near plane.
    const frog = { ...owl, tall: meetTall('tree-frog')! }
    for (const aspect of [MEET_ASPECT, .46]) {
      const spot = meetFind(frog, open, false, aspect)!.spot!, pose = spot.pose!
      expect(pose, 'a lens for the frog').toBeDefined()
      const feet = meetThrough(pose, 0, 0, 0, aspect), share = meetThrough(pose, 0, frog.tall, 0, aspect).up - feet.up
      expect(share).toBeGreaterThan(.14)
      expect(share).toBeLessThan(.22)
      expect(feet.up).toBeGreaterThan(meetFloor(aspect))
      expect(pose.near).toBeLessThan(pose.y / Math.tan(Math.atan(MEET_LENS) - pose.pitch))
    }
    // A rock where that lens stands: it stands elsewhere, and in no rock.
    const first = meetFind(owl, open)!.spot!.pose!
    const rock: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - first.x, z - first.z) >= r + .2 }
    const other = meetFind(owl, rock)!.spot!.pose!
    expect(other, 'a lens on the other side').toBeDefined()
    expect(Math.hypot(other.x - first.x, other.z - first.z)).toBeGreaterThanOrEqual(MEET_PORTRAIT_GIRTH + .2 - .01)
    // Rocks all round it for two metres: today's picture from behind the vehicle, and no lens of its own.
    const walled = meetFind(owl, { ...open, clear: (x, z, r) => r > 1 || Math.hypot(x, z) > 2 + r })!.spot!
    expect(walled.pose).toBeUndefined()
    expect(walled.seen).toBe(true)
    // A deer is met as it was.
    expect(meetFind({ ...owl, tall: 1.07 }, open)!.spot!.pose).toBeUndefined()
  })

  // The bug it catches: preview round 22's polar bear, who turned her head to the driver and showed the picture her neck, 160
  // degrees from the lens. And the lead's limits: in no tree, the other side before today's picture, no car in it, and today's
  // picture for one so tall that the lens would stand behind the vehicle.
  it('meets an animal that watches the car from the car\'s side of it, within 60 degrees, the car out of the picture', () => {
    const watchers = MEET_ANIMALS.filter(meetWatches)
    expect(watchers).toContain('polar-bear')
    // Nobody is forgotten: an animal of the land that joins the table is measured first, with a car at its meeting place and without.
    const rows = MEET as Record<string, { tall?: unknown; watches?: boolean }>
    expect(MEET_ANIMALS.filter(name => rows[name].tall !== undefined && rows[name].watches === undefined), 'measure how far its head turns to a parked car, and say `watches`').toEqual([])
    // A Yeti, a bear, a deer and a goat by their skeletons, and one of every height the table gives.
    const tall = [2.6, 1.25, 1.07, .9, ...watchers.map(meetTall).filter((height): height is number => height !== undefined)]
    const apartOf = (spot: MeetSpot, lens: { x: number; z: number }) => Math.abs(Math.atan2(spot.x * lens.z - spot.z * lens.x, spot.x * lens.x + spot.z * lens.z))
    for (const height of tall) for (const aspect of [MEET_ASPECT, .46]) for (const walk of [undefined, { x: 4, y: 0, z: 3 }]) {
      const animal = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: height, watches: true, ...(height > 1.1 ? { keep: MEET_BIG } : {}), ...(walk && height > 1.1 ? { after: walk } : {}) }
      const spot = meetFind(animal, open, false, aspect)!.spot!, pose = spot.pose!, label = `${height} m on ${aspect}`
      expect(pose, `a lens for ${label}`).toBeDefined()
      expect(apartOf(spot, pose), label).toBeLessThan(MEET_WATCH_WITHIN)
      // And the vehicle's own camera is on that side too: when the lens lets go, the view does not swing round the animal.
      expect(apartOf(spot, { x: spot.x + Math.sin(spot.look) * spot.arm, z: spot.z + Math.cos(spot.look) * spot.arm }), label).toBeLessThan(MEET_WATCH_WITHIN)
      const foot = meetThrough(pose, 0, 0, 0, aspect), head = meetThrough(pose, 0, height, 0, aspect)
      expect(spot.share, label).toBeCloseTo(head.up - foot.up, 1)
      expect(head.up - foot.up, label).toBeGreaterThan(.11)
      expect(head.up - foot.up, label).toBeLessThan(.22)
      expect(foot.up, label).toBeGreaterThan(meetFloor(aspect))
      expect(Math.abs(foot.at - .5), label).toBeLessThan(.12)
      expect(pose.near).toBeLessThan(pose.y / Math.tan(Math.max(.05, Math.atan(MEET_LENS) - pose.pitch)))
      // No part of the car in the picture, and the lens out of the car, also where the animal has walked to.
      for (let i = 0; i < 16; i++) {
        const part = meetThrough(pose, spot.x + 2.4 * Math.cos(i * Math.PI / 8), spot.y + 1, spot.z + 2.4 * Math.sin(i * Math.PI / 8), aspect)
        if (part.ahead > .1 && part.at > 0 && part.at < 1) throw Error(`the car is in the picture of ${label}, ${part.at.toFixed(2)} across`)
      }
      for (const { x, z } of [{ x: 0, z: 0 }, animal.after ?? { x: 0, z: 0 }]) expect(Math.hypot(pose.x + x - spot.x, pose.z + z - spot.z), label).toBeGreaterThan(LINK_POSE_HULL)
    }
    const bear = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.25, watches: true, keep: MEET_BIG }
    // A fir where the lens stands: it stands on the other side, or closer in, and in no boughs.
    const spot = meetFind(bear, open)!.spot!, first = spot.pose!
    const fir: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - first.x, z - first.z) >= r + .1 }
    const other = meetWatch(fir, spot, bear)!.pose
    expect(Math.hypot(other.x - first.x, other.z - first.z)).toBeGreaterThanOrEqual(MEET_CROWN)
    // Trees wherever it could stand: no lens of its own.
    expect(meetWatch({ ...open, clear: () => false }, spot, bear)).toBeUndefined()
    // One that does not watch: the ordinary picture.
    expect(meetFind({ ...bear, watches: undefined }, open)!.spot!.pose).toBeUndefined()
  })

  // The bugs it catches: the portraits of 24 December 2026. The car stood between the owl's mounds and she flew under it; the lens
  // looked at the back of the leaf a tree frog sat on; and the beaver was a dark shape with the sun behind it.
  it('keeps the car off the ground a family goes about on, and stands on the side an animal is seen from and the sun is on', () => {
    const apartOf = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.abs(Math.atan2(a.x * b.z - a.z * b.x, a.x * b.x + a.z * b.z))
    for (const aspect of [MEET_ASPECT, .46]) for (let i = 0; i < 12; i++) {
      const way = { x: Math.sin(i * Math.PI / 6), z: Math.cos(i * Math.PI / 6) }, label = `way ${i} on ${aspect}`
      const owl = { x: 0, y: .16, z: 0, hx: 1, hz: 0, tall: meetTall('burrowing-owl')!, keep: 5, watches: true, home: { x: way.x * 2.8, z: way.z * 2.8, r: 4.5 } }
      const met = meetFind(owl, open, false, aspect)!.spot!
      expect(met.pose, `a lens for the owl, ${label}`).toBeDefined()
      expect(Math.hypot(met.x - owl.home.x, met.z - owl.home.z), label).toBeGreaterThan(owl.home.r + 2)
      const frog = { x: 0, y: .5, z: 0, hx: 1, hz: 0, tall: meetTall('tree-frog')!, keep: 5, faces: way }
      const seen = meetFind(frog, open, false, aspect)!.spot!
      expect(seen.pose, `a lens for the frog, ${label}`).toBeDefined()
      expect(apartOf(seen.pose!, way), label).toBeLessThan(55 * Math.PI / 180)
      expect(apartOf(seen, seen.pose!), label).toBeLessThan(MEET_WATCH_WITHIN)
      const beaver = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: meetTall('beaver')!, keep: 5, watches: true }
      const lit = meetFind(beaver, { ...open, sunAt: () => ({ ...way, rise: 1 }) }, false, aspect)!.spot!
      expect(lit.pose, `a lens for the beaver, ${label}`).toBeDefined()
      expect(apartOf(lit.pose!, way), label).toBeLessThan(Math.PI / 2)
    }
  })

  // The bugs they catch: a link that opened on the owl in the air between two mounds, and the chipmunk ran through grass taller than he is.
  it('has words for every animal a link waits for, and for no other', () => {
    expect(MEET_ANIMALS.filter(meetWaits)).toEqual(['cottontail', 'chipmunk', 'beaver', 'burrowing-owl'])
  })

  it('waits for the owl to come down and for the chipmunk to stand where the grass is short, and never long', () => {
    const site = { x: 40, z: -70, dx: .6, dz: .8, phase: .37, town: true } as DrylandPlan, frame = newFrame()
    const moment = { hour: 12, watch: 0, reach: .3, size: 4096, ground: () => 0, visitors: [] }
    const owl = (seconds: number) => { drylandPose(site, 'owl', { ...moment, seconds }, frame); return { x: frame.x, y: frame.y, z: frame.z } }
    /** How long she stays where she is from a moment on, seconds: 0 in the air. */
    const sits = (from: number) => {
      const first = owl(from)
      for (let s = 0; s < 14; s += .25) { const at = owl(from + s + .25); if (Math.hypot(at.x - first.x, at.y - first.y, at.z - first.z) > .02) return s }
      return 14
    }
    for (let t = 1000; t < 1032; t += .25) {
      const wait = owlRest(site, t, MEET_MOMENT_MOST), stays = sits(t + wait)
      expect(wait).toBeGreaterThanOrEqual(0)
      expect(wait).toBeLessThanOrEqual(MEET_MOMENT_MOST)
      // She sits, and as long as she does from any moment that near; and a wait buys ten seconds.
      expect(stays, `how long she sits, asked at ${t}`).toBeGreaterThan(2)
      if (wait > 0) expect(stays, `after a wait, asked at ${t}`).toBeGreaterThan(10)
      for (let other = 0; other < MEET_MOMENT_MOST; other += .5) expect(sits(t + other), `asked at ${t}, ${other} s on`).toBeLessThanOrEqual(stays + .8)
    }
    // Short grass on one half of his round and tall on the other: where he stands in the short within the time, he is met there.
    const cover = (x: number) => x > 0 ? .8 : 0, ground = () => 0
    const plan = planCreatures({ seed: 7, ground, water: -100, cover }, [{ ...SIERRA_CHIPMUNK, home: { x: 0, z: 0, radius: 3 } }])
    const pose = newCreaturePose(4), stands = (t: number) => { creaturePose(plan, 0, 0, t, ground, pose); return !pose.moving && pose.since >= .5 && pose.until >= 2.5 }
    let met = 0
    for (let t = 0; t < 600; t += 25) {
      const wait = planMoment(plan, 0, 0, t, ground, cover)
      expect(wait).toBeLessThanOrEqual(MEET_MOMENT_MOST)
      let any = false, short = false
      for (let s = 0; s <= MEET_MOMENT_MOST; s += .25) if (stands(t + s)) { any = true; if (pose.x < -.5) short = true }
      if (!any) { expect(wait).toBe(0); continue }
      met++
      expect(stands(t + wait), `standing when he is met, asked at ${t}`).toBe(true)
      stands(t + wait)
      if (short) expect(pose.x, `in the short grass, asked at ${t}`).toBeLessThan(0)
    }
    expect(met).toBeGreaterThan(8)
  })

  // The bug it catches: preview round 21's black bear. The lens of a 16 m arm stood in a fir, and the fir's needles were
  // the left half of the picture at the first frame and six seconds on, on a desktop and on a phone.
  it('keeps the lens out of a tree whose trunk stands a few metres beside it', () => {
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }
    const lens = (spot: MeetSpot) => ({ x: spot.x + Math.sin(spot.look) * spot.arm, z: spot.z + Math.cos(spot.look) * spot.arm })
    for (const aspect of [MEET_ASPECT, .46]) {
      const plain = meetFind(doe, open, false, aspect)!.spot!, stood = lens(plain)
      // A trunk 30 cm thick, two and a half metres to the lens's side and behind it: off the vehicle's place and off the line to the doe.
      const tx = stood.x + Math.cos(plain.look) * 2.5 + Math.sin(plain.look) * 1, tz = stood.z - Math.sin(plain.look) * 2.5 + Math.cos(plain.look) * 1
      const wood: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - tx, z - tz) >= r + .3 }
      expect(meetCrowned(wood, plain.x, plain.y, plain.z, plain.look, doe, plain.arm)).toBe(true)
      const spot = meetFind(doe, wood, false, aspect)!.spot!, now = lens(spot)
      expect(spot.by).toBe('near')
      expect(spot.open).toBe(true)
      expect(Math.hypot(now.x - tx, now.z - tz)).toBeGreaterThanOrEqual(MEET_CROWN + .3 - .01)
    }
  })

  // The bug it catches: preview round 22's black bear, whose lens stood the 3.5 m of the test above from a trunk and deep inside a
  // fir whose boughs reach over 8 m. And an animal that rests under its own tree is looked at from its own side of the trunk.
  it('keeps the lens out of a large tree by how far its boughs reach, and never looks through one', () => {
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }, reach = 8
    const lens = (spot: MeetSpot) => ({ x: spot.x + Math.sin(spot.look) * spot.arm, z: spot.z + Math.cos(spot.look) * spot.arm })
    for (const aspect of [MEET_ASPECT, .46]) {
      const plain = meetFind(doe, open, false, aspect)!.spot!, stood = lens(plain), far = Math.hypot(stood.x, stood.z)
      const trees = [{ x: stood.x * (far + 6) / far, z: stood.z * (far + 6) / far }, { x: -2, z: 0 }]
      for (const tree of trees) {
        const wood: MeetGround = { ...open, crowns: (x, z, r, visit) => { if (Math.hypot(x - tree.x, z - tree.z) < r + reach) visit(tree.x, tree.z, reach) } }
        const spot = meetFind(doe, wood, false, aspect)!.spot!, now = lens(spot), own = tree === trees[1]
        expect(spot.by).toBe('near')
        expect(spot.crowned).toBeUndefined()
        expect(meetBoughs(wood, now, doe)).toBe(false)
        expect(Math.hypot(now.x - tree.x, now.z - tree.z)).toBeGreaterThan(reach)
        // Its own tree is behind it, not before it.
        if (own) expect(now.x).toBeGreaterThan(0)
        else expect(meetCrowned(wood, plain.x, plain.y, plain.z, plain.look, doe, plain.arm)).toBe(true)
      }
      // Walled in on every side: still met, and told apart from a clean picture of the next of its kind, a small one too.
      const walled: MeetGround = { ...open, crowns: (x, z, _r, visit) => visit(x, z, 40) }
      const spot = meetFind(doe, walled, false, aspect)!.spot!
      expect(spot.crowned).toBe(true)
      expect(meetRank(spot)).toBeGreaterThan(meetRank({ ...plain, share: MEET_SHARE / 2 }))
    }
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
    // The plan takes the camera to keep its true distance on the round planet, as it does unless the setting is turned off.
    expect(rigidCurve.def.default).toBe(1)
    // More air under a tipped arm than the camera itself asks for, so the line is never tipped to where it would lift or draw in.
    expect(MEET_ARM_CLEAR).toBeGreaterThan(camClearance.def.default)
    expect(MEET_ARM_CLEAR).toBeLessThanOrEqual(camClearance.def.default + .3)
  })

  it('puts an animal that says how tall it is a quarter to a third across and a tenth of the height, on a desktop and a phone', () => {
    // A doe, a goat, and a bear whose family keeps vehicles eight metres off.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }, goat = { ...doe, tall: .95 }, bear = { ...doe, tall: 1.5, keep: MEET_BIG }
    for (const aspect of [1.6, 16 / 9, 2.16]) for (const animal of [doe, goat, bear]) {
      const spot = meetFind(animal, open, false, aspect)!.spot!, picture = meetPicture(open, spot, animal, aspect)
      const say = `tall ${animal.tall} on a screen ${aspect.toFixed(2)} wide: ${(picture.at * 100).toFixed(0)}% across, ${(picture.share * 100).toFixed(0)}% tall, ${spot.distance.toFixed(1)} m off`
      expect(spot.by, say).toBe('near')
      expect(Math.abs(picture.at - MEET_AT), say).toBeLessThan(fine(open, ROUND_FINE / 10))
      expect(spot.at, say).toBeCloseTo(picture.at, 6)
      expect(spot.share!, say).toBeCloseTo(picture.share, 6)
      // Never nearer than its family lets a vehicle come, and never inside the nearest of all.
      expect(spot.distance, say).toBeGreaterThanOrEqual((animal as { keep?: number }).keep ?? MEET_CLOSEST)
      // A tenth of the height for every one of them: the size is the camera's distance from it, not the vehicle's.
      expect(picture.share, say).toBeGreaterThanOrEqual(MEET_SHARE - fine(open))
      expect(meetSmall(spot), say).toBe(false)
      // Nearer the camera than the vehicle is, which is what a tenth of the height takes.
      expect(picture.ahead, say).toBeLessThan(spot.arm)
      // Beside a doe or a goat the camera keeps its own arm or a metre more. The bear keeps the vehicle eight metres off, so the vehicle stands further along the line.
      if (animal === bear) { expect(spot.arm, say).toBeGreaterThan(MEET_CAMERA_BACK); expect(spot.arm, say).toBeLessThanOrEqual(MEET_ARM_MOST) }
      else expect(spot.arm, say).toBeLessThanOrEqual(MEET_CAMERA_BACK + 1.5)
    }
    // A phone held upright has a fifth of the desktop's width to either side: the animal stays whole, left of the hull.
    const phone = meetFind(doe, open, false, .46)!.spot!, upright = meetPicture(open, phone, doe, .46)
    expect(upright.at).toBeGreaterThan(.25)
    expect(upright.at).toBeLessThan(.4)
    // The camera looks up from lower on its arm there, which lifts her feet toward the top of the drag ring; on a desktop it stays level.
    expect(phone.tip).toBeLessThan(0)
    expect(phone.tip).toBeGreaterThanOrEqual(-MEET_LOOK_UP - 1e-9)
    expect(upright.foot).toBeGreaterThan(meetPicture(open, { ...phone, tip: 0 }, doe, .46).foot + .02)
    expect(meetFind(doe, open, false, 1.6)!.spot!.tip).toBe(0)
    expect(meetFloor(.46)).toBe(MEET_FOOT_TALL)
    expect(meetFloor(1.6)).toBe(MEET_FOOT_WIDE)
    expect(meetSide(.46)).toBeLessThan(meetSide(1.6))
  })

  it('on a phone held upright takes a whole animal a little further off before one a tenth of the height with its feet under the drag ring', () => {
    // The bug this would catch: the phone links of 24 December 2026. A goat a tenth of the height stood with its feet 28% up the
    // picture, in the drag ring, which has the lower left to 33%; the line was tipped as far as it could be and no nearer place was tried.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }, floor = meetFloor(.46)
    const spot = meetFind(doe, open, false, .46)!.spot!, picture = meetPicture(open, spot, doe, .46)
    const say = `${(picture.share * 100).toFixed(1)}% tall, feet ${(picture.foot * 100).toFixed(1)}%, ${(picture.at * 100).toFixed(1)}% across, arm ${spot.arm.toFixed(1)} m, tip ${(spot.tip * 180 / Math.PI).toFixed(0)} deg, ${spot.distance.toFixed(1)} m off`
    // Whole: her feet over the ring, and the start says so.
    expect(spot.low, say).toBe(false)
    expect(picture.foot, say).toBeGreaterThanOrEqual(floor - fine(open))
    expect(meetLow(open, spot, doe, .46, spot.tip), say).toBe(false)
    // On level ground that is smaller than a tenth, since the lens of a long arm rides high; never smaller than a sixteenth.
    expect(spot.share!, say).toBeLessThan(MEET_SHARE)
    expect(spot.share!, say).toBeGreaterThanOrEqual(MEET_SHARE / 1.6 - 1e-6)
    expect(Math.abs(spot.share! - meetPicture(open, { ...spot, tip: 0 }, doe, .46).share), say).toBeLessThan(fine(open))
    // Still in front of the vehicle, where it was put across the picture, and the vehicle as far off as her family asks.
    expect(spot.by, say).toBe('near')
    expect(picture.ahead, say).toBeLessThan(spot.arm)
    expect(picture.at, say).toBeGreaterThan(.25)
    expect(picture.at, say).toBeLessThan(.4)
    expect(spot.distance, say).toBeGreaterThanOrEqual(MEET_CLOSEST - 1e-6)
    // The tenth itself, from the same place's line, has her feet under the ring: what was shown before.
    expect(meetRank(spot)).toBeLessThan(meetRank({ ...spot, low: true, share: MEET_SHARE }))
    // Whole and small is behind a whole tenth and before any with its feet low.
    expect(meetRank(spot)).toBeGreaterThan(meetRank({ ...spot, share: MEET_SHARE }))
    // Where she stands a metre over the vehicle's ground she is whole at a tenth, and no further off than that.
    const rise: MeetGround = { ...open, heightAt: (x, z) => Math.hypot(x, z) < .8 ? 1 : 0 }, up = { ...doe, y: 1 }
    const high = meetFind(up, rise, false, .46)!.spot!, shown = meetPicture(rise, high, up, .46)
    const told = `on a rise: ${(shown.share * 100).toFixed(1)}% tall, feet ${(shown.foot * 100).toFixed(1)}%, arm ${high.arm.toFixed(1)} m, tip ${(high.tip * 180 / Math.PI).toFixed(0)} deg`
    expect(high.low, told).toBe(false)
    expect(meetSmall(high), told).toBe(false)
    expect(shown.foot, told).toBeGreaterThanOrEqual(floor - fine(rise))
    // One too big for a vehicle to stand before it inside the longest arm is whole beyond the vehicle, and left of its hull there:
    // 13 degrees off the camera's line, where the foreground has 9. Round 19's phone Yeti stood behind the left rear wheel.
    const big = { ...doe, tall: 2.6, keep: MEET_BIG }
    const yeti = meetFind(big, open, false, .46)!.spot!, far = meetPicture(open, yeti, big, .46)
    const heard = `a Yeti: ${(far.share * 100).toFixed(1)}% tall, feet ${(far.foot * 100).toFixed(1)}%, ${(far.at * 100).toFixed(1)}% across, ${far.ahead.toFixed(1)} m ahead on an arm of ${yeti.arm.toFixed(1)} m`
    expect(yeti.low, heard).toBe(false)
    expect(far.ahead, heard).toBeGreaterThan(yeti.arm)
    expect(Math.abs(far.at - (.5 - meetSide(.46) / (2 * MEET_LENS * .46))), heard).toBeLessThan(fine(open, ROUND_FINE / 10))
    expect(far.at, heard).toBeLessThan(picture.at - .05)
    expect(yeti.distance, heard).toBeGreaterThanOrEqual(MEET_BIG - 1e-6)
    expect(yeti.share!, heard).toBeGreaterThanOrEqual(MEET_SHARE / 1.6 - 1e-6)
    // A desktop is as it was: a tenth, level, and nothing said of a ring it does not have.
    const desk = meetFind(doe, open)!.spot!
    expect(desk.low).toBeUndefined()
    expect(meetSmall(desk)).toBe(false)
  })

  it('looks at an animal from its sunny side and never at its tail, and knows one that stands in shade', () => {
    // The bug this would catch: round 19's deer (24 December 2026), met looking into the sun at their dark sides and their tails.
    const doe = { x: 0, y: 0, z: 0, hx: 1, hz: 0, tall: 1.07 }
    /** From the animal to the lens along the ground, a unit vector: the side of it the picture shows. */
    const lens = (ground: MeetGround) => {
      const spot = meetFind(doe, ground)!.spot!
      const x = spot.x + Math.sin(spot.look) * spot.arm, z = spot.z + Math.cos(spot.look) * spot.arm, far = Math.hypot(x, z)
      return { x: x / far, z: z / far, spot }
    }
    // No sun to go by: face on, as it was.
    expect(lens(open).x).toBeGreaterThan(.9)
    expect(lens(open).spot.shaded).toBeUndefined()
    for (const [sx, sz] of [[0, 1], [0, -1], [.6, .8], [-.6, -.8], [-1, 0], [1, 0]]) {
      const from = lens({ ...open, sunAt: () => ({ x: sx, z: sz, rise: 1 }) }), say = `sun from ${sx}, ${sz}: seen from ${from.x.toFixed(2)}, ${from.z.toFixed(2)}`
      // Never the unlit side: the sun is behind the camera or beside it, never before it.
      expect(from.x * sx + from.z * sz, say).toBeGreaterThan(-.05)
      // And never its tail, even with the sun straight behind it: side on then.
      expect(from.x, say).toBeGreaterThan(-.2)
      // The picture is the same picture: a tenth of the height, where the plan puts it across.
      expect(from.spot.share!, say).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
      expect(from.spot.at, say).toBeCloseTo(MEET_AT, 3)
      expect(from.spot.shaded, say).toBe(false)
    }
    // With the sun on its flank it is that flank; with the sun ahead of it, its face.
    expect(lens({ ...open, sunAt: () => ({ x: 0, z: 1, rise: 1 }) }).z).toBeGreaterThan(.5)
    expect(lens({ ...open, sunAt: () => ({ x: 1, z: 0, rise: 1 }) }).x).toBeGreaterThan(.9)
    // Shade: a hill toward the sun that a low sun does not clear, and a trunk near it on that side.
    const hill: MeetGround = { ...open, heightAt: x => x > 30 ? 50 : 0 }
    expect(meetShaded(hill, doe, { x: 1, z: 0, rise: 1 })).toBe(true)
    expect(meetShaded(hill, doe, { x: 1, z: 0, rise: 2 })).toBe(false)
    expect(meetShaded(hill, doe, { x: -1, z: 0, rise: 1 })).toBe(false)
    const trunk: MeetGround = { ...open, clear: (x, z, r) => Math.hypot(x - 6, z) > r + .4 }
    expect(meetShaded(trunk, doe, { x: 1, z: 0, rise: 1 })).toBe(true)
    expect(meetShaded(trunk, doe, { x: 0, z: 1, rise: 1 })).toBe(false)
    // A start says so, and one of its kind in the sun is taken before it.
    const lee = meetFind(doe, { ...hill, sunAt: () => ({ x: 1, z: 0, rise: 1 }) })!.spot!
    expect(lee.shaded).toBe(true)
    expect(meetRank(lee)).toBe(meetRank({ ...lee, shaded: false }) + 1)
  })

  it('plans the picture on the round planet the game draws, high on a mountain as at the sea', () => {
    // The bug this would catch: the goat link (24 December 2026). 138 m up a planet drawn 770 m in radius the camera stood 11 m
    // behind the vehicle for a 13 m arm, and a goat planned 29% across showed 16% across with its feet at the picture's foot.
    const high: MeetGround = { ...open, heightAt: () => 138, curve: 770 }, goat = { x: 0, y: 138, z: 0, hx: 1, hz: 0, tall: .95 }
    expect(meetFlat(open, 138)).toBe(1)
    expect(meetFlat(high, 0)).toBe(1)
    expect(meetFlat(high, 138)).toBeCloseTo(770 / 908, 9)
    const spot = meetFind(goat, high)!.spot!, picture = meetPicture(high, spot, goat)
    const say = `${(picture.at * 100).toFixed(1)}% across, ${(picture.share * 100).toFixed(1)}% tall, feet ${(picture.foot * 100).toFixed(1)}%, arm ${spot.arm.toFixed(1)} m, ${spot.distance.toFixed(1)} m off`
    // The picture that was wanted, as it is drawn.
    expect(spot.by, say).toBe('near')
    expect(Math.abs(picture.at - MEET_AT), say).toBeLessThan(fine(high))
    expect(picture.share, say).toBeGreaterThanOrEqual(MEET_SHARE - fine(high))
    expect(spot.share!, say).toBeGreaterThanOrEqual(MEET_SHARE - 1e-6)
    // Its family's distance is kept in the world's own metres, which is where the vehicle and the goat are.
    expect(spot.distance, say).toBeGreaterThanOrEqual(meetBand(goat)[0] - 1e-6)
    expect(spot.distance, say).toBeLessThan(meetBand(goat)[0] + .01)
    expect(Math.hypot(spot.x, spot.z), say).toBeCloseTo(spot.distance, 6)
    // The same start read as on a flat world is not that picture: what the link showed before.
    const wrong = meetPicture({ ...high, curve: undefined }, spot, goat)
    expect(Math.abs(wrong.at - MEET_AT), `${say}; read flat, ${(wrong.at * 100).toFixed(1)}% across`).toBeGreaterThan(.03)
    // And at the sea the round planet changes nothing a picture shows.
    const low = { ...goat, y: 0 }, shore: MeetGround = { ...open, curve: 770 }
    const flat = meetFind(low, open)!.spot!, round = meetFind(low, shore)!.spot!
    expect(round.x).toBeCloseTo(flat.x, 6)
    expect(round.z).toBeCloseTo(flat.z, 6)
    expect(Math.abs(meetPicture(shore, round, low).at - MEET_AT)).toBeLessThan(fine(shore))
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
    expect(picture.share).toBeGreaterThanOrEqual(MEET_SHARE - fine(bank))
    expect(Math.abs(picture.at - MEET_AT)).toBeLessThan(fine(bank, ROUND_FINE / 10))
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

describe('the hold on a link\'s picture', () => {
  const rig = () => {
    const calls: string[] = []
    let held = false
    return {
      calls,
      holdArm: (arm: number | undefined) => { calls.push(`arm ${arm}`); held = true },
      holdLine: (heading: number, tip = 0) => { calls.push(`line ${heading} ${tip}`); held = true },
      releaseArm: () => { calls.push('let go'); held = false },
      look: () => { held = false },
      get armHeld() { return held },
    }
  }

  it('is let go by driving off, and not by the landing', () => {
    // The bug this would catch: round 19 (24 December 2026). The drop onto its wheels at the end of the arrival read as driven off,
    // and the camera came in with nobody at the controls: the goat, the bear and the deer under the map six seconds on.
    const camera = rig(), hold = linkCameraHold(camera)
    hold.take({ heading: 1, look: .4, tip: -.1, arm: 15 }, 7)
    expect(camera.calls).toEqual(['arm 15', 'line 0.4 -0.1'])
    // Still at the pad, 300 m off: nothing is measured from there.
    hold.step(.02, 7, 300, 0)
    expect(hold.held).toBe(true)
    // Put at the start, then a slide of 0.8 m as it lands: held. The hold never sees how fast it falls.
    hold.step(.02, 8, 10, 20)
    for (let i = 1; i <= 40; i++) hold.step(.02, 8, 10 + .02 * i, 20)
    expect(hold.held).toBe(true)
    expect(camera.calls).not.toContain('let go')
    // Driven a little further than the hold allows: let go, once.
    hold.step(.02, 8, 10, 20 + LINK_HOLD_MOVE + .01)
    expect(hold.held).toBe(false)
    expect(camera.calls.filter(call => call === 'let go')).toEqual(['let go'])
    hold.step(.02, 8, 50, 50)
    expect(camera.calls.filter(call => call === 'let go').length).toBe(1)
  })

  // The bug it catches: a lens that stayed where it was planned while its jerboa hopped out of the picture; a view that did not
  // come back to the vehicle when the player drove; a lens under the ground; and motion where the player asked for less.
  it('moves a lens of its own with its animal, lets it go at the first touch, and stands still where motion is reduced', () => {
    const made = (world: Parameters<typeof linkCameraHold>[2]) => {
      const poses: MeetPose[] = []
      let held = false, freed = 0
      const camera = {
        holdArm: () => { held = true }, holdLine: () => { held = true }, releaseArm: () => { held = false; freed++ },
        get armHeld() { return held }, holdPose: (pose: MeetPose | undefined) => { if (pose) poses.push({ ...pose }) },
      }
      return { poses, hold: linkCameraHold(camera, () => 0, world), freed: () => freed }
    }
    const pose = { x: 1, y: .1, z: 0, yaw: 0, pitch: 0, near: .1 }, animal = { x: 0, y: 0, z: 0 }
    // The cover lifts later than the start was planned for: the lens stands again for where the animal is by then, and goes with it from there.
    const late = made({ ground: () => 0 })
    late.hold.take({ heading: 0, pose, animal }, 0)
    late.hold.aim({ ...pose, x: 6 }, { x: 5, y: 0, z: 0 })
    expect(late.poses.at(-1)!.x).toBe(6)
    for (let i = 0; i < 200; i++) late.hold.step(.05, 1, 5, 9, false, { x: 5.5, y: 0, z: 0 })
    expect(late.poses.at(-1)!.x).toBeCloseTo(6.5, 3)
    const a = made({ ground: () => 0 })
    a.hold.take({ heading: 0, pose, animal }, 0)
    expect(a.hold.posed).toBe(true)
    // Touched during the arrival, before the vehicle is put at the start: held.
    a.hold.step(.02, 0, 300, 0, true, animal)
    expect(a.hold.held).toBe(true)
    a.hold.step(.02, 1, 6, 0, false, animal)
    // The animal goes two metres east in two seconds: the lens goes with it, eased, never under the ground, and no frame jumps.
    const before = a.poses.length
    for (let i = 1; i <= 100; i++) a.hold.step(.02, 1, 6, 0, false, { x: .02 * i, y: 0, z: 0 })
    const last = a.poses[a.poses.length - 1]
    expect(last.x).toBeGreaterThan(2.8)
    expect(last.x).toBeLessThan(3.01)
    for (let i = before; i < a.poses.length; i++) {
      expect(a.poses[i].y).toBeGreaterThanOrEqual(LINK_POSE_CLEAR - 1e-9)
      expect(Math.abs(a.poses[i].x - a.poses[i - 1].x)).toBeLessThan(.05)
    }
    expect(a.freed()).toBe(0)
    // The first touch of the controls: let go, once.
    a.hold.step(.02, 1, 6, 0, true, { x: 2, y: 0, z: 0 })
    expect(a.hold.held).toBe(false)
    expect(a.freed()).toBe(1)
    // Reduced motion: further off on the same line from the animal's feet, and it stays there whatever the animal does.
    const s = made({ ground: () => 0, still: () => true })
    s.hold.take({ heading: 0, pose: { ...pose, y: .4 }, animal }, 0)
    s.hold.step(.02, 1, 6, 0, false, animal)
    for (let i = 1; i <= 50; i++) s.hold.step(.02, 1, 6, 0, false, { x: .02 * i, y: 0, z: 0 })
    for (const stood of s.poses) {
      expect(stood.x).toBeCloseTo(LINK_POSE_STILL, 9)
      expect(stood.y).toBeCloseTo(.4 * LINK_POSE_STILL, 9)
    }
    // The vehicle where it has to follow: it lets go before it is in the hull.
    const h = made({ ground: () => 0 })
    h.hold.take({ heading: 0, pose, animal }, 0)
    h.hold.step(.02, 1, 6, 0, false, animal)
    for (let i = 1; i <= 400; i++) h.hold.step(.02, 1, 6, 0, false, { x: .02 * i, y: 0, z: 0 })
    expect(h.freed()).toBe(1)
    for (const stood of h.poses) expect(stood.x).toBeLessThan(6 - LINK_POSE_HULL)
    // A rock where it has to follow: it lets go and never stands in it.
    const r = made({ ground: () => 0, clear: x => x < 2 })
    r.hold.take({ heading: 0, pose, animal }, 0)
    r.hold.step(.02, 1, 6, 0, false, animal)
    for (let i = 1; i <= 100; i++) r.hold.step(.02, 1, 6, 0, false, { x: .02 * i, y: 0, z: 0 })
    expect(r.freed()).toBe(1)
    for (const stood of r.poses) expect(stood.x).toBeLessThan(2)
  })

  it('ends when the player looks, measures across a world\'s seam, and does not wait for ever to be put at the start', () => {
    const looked = rig(), first = linkCameraHold(looked)
    first.take({ heading: 1 }, 0)
    expect(looked.calls).toEqual(['arm undefined', 'line 1 0'])
    looked.look()
    first.step(.02, 1, 0, 0)
    expect(first.held).toBe(false)
    // A metre across the seam of a world 2048 m wide is a metre, not the width of the world.
    const seam = rig(), second = linkCameraHold(seam, () => 2048)
    second.take({ heading: 0 }, 0)
    second.step(.02, 1, 1023.5, 0)
    second.step(.02, 1, -1023.5, 0)
    expect(second.held).toBe(true)
    // A start that is where the vehicle already stood places nothing: the hold takes that place after a few seconds.
    const stood = rig(), third = linkCameraHold(stood)
    third.take({ heading: 0 }, 4)
    for (let t = 0; t < LINK_HOLD_PLACED + .1; t += .1) third.step(.1, 4, 5, 5)
    third.step(.1, 4, 5 + LINK_HOLD_MOVE + .1, 5)
    expect(third.held).toBe(false)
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
    // A tipped arm: the chase camera's own rule, 1.2 m of air under it past the first fifth and under and round its lens, and a little more.
    // Heading 0 faces -Z, so the lens is at +Z, two metres up on a level line.
    expect(meetArmClear(open, 0, 0, 0, 0)).toBe(true)
    expect(meetArmClear({ ...open, heightAt: (_x, z) => z > 8 ? 1 : 0 }, 0, 0, 0, 0)).toBe(false)
    expect(meetArmClear({ ...open, heightAt: (_x, z) => z > 8 ? .4 : 0 }, 0, 0, 0, 0)).toBe(true)
    // Ground beside the lens that is not under its line: the camera looks a ring round it.
    expect(meetArmClear({ ...open, heightAt: (x, z) => x > .9 && z > 8.5 ? 1.5 : 0 }, 0, 0, 0, 0)).toBe(false)
    // The vehicle's own ground under the first fifth of the arm is not in the way, as it is not for the camera.
    expect(meetArmClear({ ...open, heightAt: (_x, z) => z > .2 && z < 1.4 ? 1.2 : 0 }, 0, 0, 0, 0)).toBe(true)
    // Looking up from lower brings the lens down toward the ground: no further than leaves it that room.
    expect(meetArmClear(open, 0, 0, 0, 0, MEET_CAMERA_BACK, -4 * Math.PI / 180)).toBe(true)
    expect(meetArmClear(open, 0, 0, 0, 0, MEET_CAMERA_BACK, -6 * Math.PI / 180)).toBe(false)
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

  it('opens beside the animal on a first visit, and a reload stands where the player drove to with the ordinary camera', () => {
    const start: MeetStart = { position: new THREE.Vector3(10, 0, 0), heading: 1, animal: { x: 0, y: 0, z: 0 } }
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const address = new URLSearchParams('planet=ice&meet=yeti'), room = joinRoom('lobby', 'ice').room, disk = new Map<string, string>()
    const storage = { getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => { disk.set(key, value) } }
    const terrain = { size: 2048, wrapSize: 2048, heightAt: () => 0, meetStart: () => start }
    /** One load of the page, by the calls main.ts makes: the world, the network's arrival, then the lobby's. */
    const load = (reloaded: boolean) => {
      const { saved } = applyStartWorld(address, reloaded ? storage : null, () => reloaded ? 9 : 7), link = readLinkStart(address, () => {}, reloaded), at = { x: 0, y: 0, z: 0 }
      // Joining the planet's own room gives it its own world, whatever the page drew.
      applyPlanet('ice', canonicalSeed('ice'), { fresh: true })
      const put = (p: { x: number; y: number; z: number }) => { at.x = p.x; at.y = p.y; at.z = p.z }
      const player = {
        kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, wingsOpen: false, input: {}, teleport: put, postPhysics() {}, setColors() {}, restHeight: () => 0,
        body: { setRotation() {}, setLinvel() {}, setAngvel() {} }, getState: () => ({ p: [at.x, at.y, at.z], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }),
      }
      const session = new ResumeSession({ game: { input: { state: { special: false } } }, player, terrain, room, saved, storage, entrySearch: `?${address}`, toast() {} } as unknown as ConstructorParameters<typeof ResumeSession>[0])
      const hours: number[] = [], arrive = (first: boolean) => link.orSaved(() => first && session.restoreOnEntry(true)) ? undefined : link.take(world(terrain, hours))
      const begun = arrive(true)
      if (begun) put(begun.position)
      const resumed = link.orSaved(() => session.restoreOnEntry(true))
      if (!resumed) session.retire()
      return { at, put, session, begun, resumed, hours, again: () => arrive(false), seed: worldSeed.value }
    }
    try {
      const opened = load(false)
      expect([opened.begun, opened.resumed]).toEqual([start, false])
      opened.put({ x: opened.at.x + 200, y: 1, z: 30 })
      opened.session.save()
      const back = load(true)
      // Where it was driven to, in the same world, and nobody holds the camera or moves the sun.
      expect(back.at).toEqual({ x: 210, y: 1, z: 30 })
      expect([back.begun, back.resumed, back.hours, back.seed]).toEqual([undefined, true, [], opened.seed])
      // Nor does a later arrival of that visit go to the Yetis.
      expect(back.again()).toBeUndefined()
      // The link opened again is a new visit, whatever this tab holds.
      expect(load(false).begun).toBe(start)
      // Reloaded with only another world's save, or with none: the link's own start.
      disk.set(RESUME_KEY, JSON.stringify({ ...JSON.parse(disk.get(RESUME_KEY)!), room: joinRoom('lobby', 'mars').room }))
      const other = load(true)
      expect([other.begun, other.resumed, other.at.x]).toEqual([start, false, start.position.x])
      disk.clear()
      expect(load(true).begun).toBe(start)
      for (const one of [opened, back, other]) one.session.dispose()
    } finally { vi.unstubAllGlobals() }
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
  /** The black bears of the world the table names, the mother first: they live at a large fir. */
  const bears: Home[] = []
  let pod: { plan: PodPlan; sea: SwimSea } | undefined
  beforeAll(initPhysics)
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
        upAt: (x, z) => sampler.normalAt(x, z, up).y, clear, crowns: crownsOf(data), size: data.size,
        // Round, as the game draws it and its camera stands on it (ProceduralTerrain `meetGround`).
        curve: curveRadius(data.size, curveParam.value),
      }
      return { data, sampler, clear, ground }
    }
    for (const seed of GOAT_SEEDS) {
      if (goats.length >= WANTED_GOAT_WORLDS) break
      const alpine = world('alpine', seed)
      // The frame the Alpine recipe gives its animals (ALPINE_FAUNA_RECIPE), and the level of its lake.
      if (seed === MEET['black-bear'].seed) {
        const valley = planValley(alpine), kin = valley.bears < 0 ? [] : valley.plan.groups[valley.bears].members
        kin.forEach((_, nth) => bears.push({ ground: alpine.ground, at: t => {
          const here = planWhereabouts(valley.plan, valley.bears, nth, t, alpine.ground.heightAt)
          return here && { ...here, keep: MEET_BIG }
        } }))
      }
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
    // As it is shown, with the line tipped where it is; and as it was planned, on the level camera.
    const picture = meetPicture(ground, spot, here), level = meetPicture(ground, { ...spot, tip: 0 }, here)
    const say = `${animal}: ${(picture.at * 100).toFixed(0)}% across, ${(picture.share * 100).toFixed(0)}% tall, head ${(picture.head * 100).toFixed(0)}%, feet ${(picture.foot * 100).toFixed(0)}%`
    // Left of the vehicle and right of the map, which has the picture's foot out to 13% across.
    expect(picture.at, say).toBeGreaterThanOrEqual(.27)
    expect(picture.at, say).toBeLessThanOrEqual(.4)
    // The search holds both on its ring's distance; the picture has them from the lens.
    const hair = fine(ground)
    expect(picture.head, say).toBeLessThanOrEqual(.78 + hair)
    expect(picture.foot, say).toBeGreaterThanOrEqual(.08 - hair)
    // A tip never lowers it in the picture, and never makes it smaller.
    expect(picture.foot, say).toBeGreaterThanOrEqual(level.foot - 1e-9)
    expect(picture.share, say).toBeGreaterThanOrEqual(level.share - 1e-9)
    // What the start says of the size is what the picture's own arithmetic gives.
    // The ring's own tenth is held to a millionth (`meetSmall`, and the goats' smallest moment below).
    if (at.tall) expect(Math.abs(spot.share! - level.share), say).toBeLessThan(hair)
    if (at.tall && !meetSmall(spot)) expect(picture.share, say).toBeGreaterThanOrEqual(MEET_SHARE - hair)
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
    showsIt({ ...at, x: ax, z: az }, spot, home.ground.curve)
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

  // The bug it catches: the black bear link of preview rounds 21 and 22, whose first picture was a fir's needles.
  it('meets the black bears with no boughs between the lens and the bear, at every moment, on a desktop and on a phone', () => {
    expect(bears.length, 'bears in the world the table names').toBeGreaterThan(1)
    const walled: string[] = [], met = [0, 0, 0], { ground } = bears[0]
    for (const aspect of [MEET_ASPECT, .46]) for (const t of clocks) {
      let best: { nth: number; spot: MeetSpot } | undefined
      bears.forEach((bear, nth) => {
        const at = bear.at(t), spot = at && meetFind(at, ground, false, aspect)?.spot
        if (spot && (!best || meetRank(spot) < meetRank(best.spot))) best = { nth, spot }
      })
      if (!best) { walled.push(`${t}: nobody met`); continue }
      met[best.nth]++
      if (best.spot.crowned) walled.push(`${t} at ${aspect.toFixed(2)}: bear ${best.nth}, ${best.spot.by}, arm ${best.spot.arm.toFixed(1)} m`)
    }
    console.info(`[meet test] black bears: met as mother ${met[0]}, cubs ${met[1]} and ${met[2]}; boughs before the lens at ${walled.length}`)
    expect(walled).toEqual([])
  })

  it('shows the animal clear of the map on the real camera, from the first frame to six seconds on, through a landing', () => {
    // The bug this would catch: round 19 (24 December 2026). A bear planned 29% across stood at 18% in the first frame, because the
    // buggy slid as it landed and the chase camera turned to follow it; six seconds on the camera had come in by itself and the bear,
    // the deer and the goat were out of the picture or under the map. What is asked is the picture of the game's own camera, frame by frame.
    const Y = new THREE.Vector3(0, 1, 0), dt = 1 / 50, FRAMES = 300
    // The landing: the vehicle slides this far to its right at 1.6 m/s as it falls onto its wheels, then rests. Faster than the
    // metre a second the chase camera reads as driving. The distance is a guess, not a measure of the game's own landing.
    const SLIDE = .5, SLIDE_SPEED = 1.6
    /** What one frame shows: the animal in the picture, the line the lens looks along, and how far the lens is from the vehicle. */
    type Shown = { at: number; foot: number; head: number; ahead: boolean; line: THREE.Vector3; back: number; high: number }
    const film = (ground: MeetGround, spot: MeetSpot, at: Whereabouts, aspect: number, how: 'held' | 'round 19') => {
      const size = ground.size!, ax = spot.x + wrapDelta(spot.x, at.x, size), az = spot.z + wrapDelta(spot.z, at.z, size)
      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      const lens = new THREE.PerspectiveCamera(camFov.def.default, aspect, .5, 2000)
      const game = { camera: lens, world, input: { suspended: false } } as unknown as Game
      const terrain = { heightAt: ground.heightAt, liquidHeightAt: ground.liquidHeightAt, size } as unknown as Terrain
      const chase = new ChaseCamera(game, terrain)
      const velocity = { x: 0, y: 0, z: 0 }, object = new THREE.Object3D()
      const vehicle = {
        kind: 'buggy', camOffset: camOffset.def.default, object, zorb: { active: false, radius: 0 }, teleportSeq: 0,
        body: { isValid: () => true, linvel: () => velocity },
      } as unknown as CameraVehicle & { teleportSeq: number }
      // Somewhere else first, as a visitor is before the arrival puts them at the start.
      object.position.set(spot.x, spot.y + MEET_RIDE + 40, spot.z)
      object.updateMatrixWorld(true)
      chase.setVehicle(vehicle)
      chase.update(dt)
      const hold = linkCameraHold(chase)
      // Round 19's camera once it had settled: the line it was snapped to at rest, and the arm let go.
      if (how === 'held') hold.take({ heading: spot.heading, look: spot.look, tip: spot.tip, arm: spot.arm }, vehicle.teleportSeq)
      else chase.holdLine(spot.look)
      vehicle.teleportSeq++
      const rx = Math.cos(spot.heading), rz = -Math.sin(spot.heading), shown: Shown[] = []
      // A point as the round planet shows it from this lens (world/curve.ts): so far round it by the ground, and so high over it.
      const radius = curveRadius(size, curveParam.value)
      const drawn = (px: number, py: number, pz: number) => {
        const dx = px - lens.position.x, dz = pz - lens.position.z, d = Math.hypot(dx, dz)
        if (!Number.isFinite(radius) || d < 1e-6) return new THREE.Vector3(px, py, pz)
        const k = (radius + py) * Math.sin(d / radius) / d
        return new THREE.Vector3(lens.position.x + dx * k, (radius + py) * Math.cos(d / radius) - radius, lens.position.z + dz * k)
      }
      for (let i = 0; i < FRAMES; i++) {
        // The landing: sliding to its right and falling at 2 m/s, then at rest.
        const landing = i * dt < SLIDE / SLIDE_SPEED, slid = Math.min(i * dt * SLIDE_SPEED, SLIDE)
        velocity.x = landing ? rx * SLIDE_SPEED : 0; velocity.z = landing ? rz * SLIDE_SPEED : 0; velocity.y = landing ? -2 : 0
        object.position.set(spot.x + rx * slid, spot.y + MEET_RIDE, spot.z + rz * slid)
        object.quaternion.setFromAxisAngle(Y, spot.heading)
        object.updateMatrixWorld(true)
        hold.step(dt, vehicle.teleportSeq, object.position.x, object.position.z)
        chase.update(dt)
        lens.aspect = aspect
        lens.updateProjectionMatrix()
        lens.updateMatrixWorld(true)
        const foot = drawn(ax, at.y, az).project(lens), head = drawn(ax, at.y + (at.tall ?? 1), az).project(lens)
        shown.push({
          at: (foot.x + 1) / 2, foot: (foot.y + 1) / 2, head: (head.y + 1) / 2, ahead: foot.z < 1,
          line: lens.getWorldDirection(new THREE.Vector3()), back: lens.getWorldPosition(new THREE.Vector3()).distanceTo(object.position),
          high: lens.getWorldPosition(new THREE.Vector3()).y - object.position.y,
        })
      }
      chase.dispose()
      world.free()
      return shown
    }
    /** Clear, on a desktop: ahead of the lens, left of the vehicle, in the picture, and not in the map's corner (the lowest 24%, out to 16% across). */
    const clear = (s: Shown) => s.ahead && s.at >= .16 && s.at <= .47 && s.foot >= .08 && s.head <= .85
    /** In the picture, on a phone held upright: all of it, and left of the vehicle. Its place over the drag ring is the plan's (`MeetSpot.low`), held below against the first frame. */
    const whole = (s: Shown) => s.ahead && s.at >= .03 && s.at <= .5 && s.foot >= 0 && s.head <= 1
    const pct = (v: number) => `${(v * 100).toFixed(0)}%`
    const tell = (s: Shown) => `${pct(s.at)} across, feet ${pct(s.foot)}, head ${pct(s.head)}${s.ahead ? '' : ', behind the lens'}`
    const links: [string, Home[]][] = [
      ['deer', deer.find(d => d.seed === MEET.deer.seed)!.homes], ['polar-bear', [found.get('polar-bear')!]],
      ['yeti', [found.get('yeti')!]], ['goat', [goats.find(g => g.seed === MEET.goat.seed)!.home]],
    ]
    let proved = 0
    // Every link is filmed and told before any fails, so one run says how each of them stands.
    const wrong: string[] = []
    for (const [name, homes] of links) for (const t of [clocks[1], clocks[12]]) for (const aspect of [MEET_ASPECT, .46]) {
      // The first of its kind, then the next where the first lacks something, as the terrain asks.
      let best: { got: NonNullable<ReturnType<typeof meetFind>>; home: Home } | undefined
      for (const home of homes) {
        const where = home.at(t), got = where && meetFind(where, home.ground, false, aspect)
        if (got?.spot && (!best || meetRank(got.spot) < meetRank(best.got.spot))) best = { got, home }
      }
      expect(best, `${name} at ${t}: no start`).toBeDefined()
      const { got, home } = best!, spot = got.spot!, at = got.animal, ground = home.ground
      if (!spot.seen) continue
      const here = { ...at, x: spot.x + wrapDelta(spot.x, at.x, ground.size!), z: spot.z + wrapDelta(spot.z, at.z, ground.size!) }
      // The picture as planned, and as planned from where the landing leaves the vehicle: the camera follows the vehicle it rides
      // behind, so a slide moves the picture by the slide and no more.
      const rx = Math.cos(spot.heading), rz = -Math.sin(spot.heading)
      const plan = meetPicture(ground, spot, here, aspect), landed = meetPicture(ground, { ...spot, x: spot.x + rx * SLIDE, z: spot.z + rz * SLIDE }, here, aspect)
      const shown = film(ground, spot, at, aspect, 'held'), first = shown[0], last = shown[FRAMES - 1]
      const turned = first.line.angleTo(last.line) * 180 / Math.PI, came = last.back - first.back
      // Where the plan has the lens from the vehicle: over it by the camera's lift and behind it by the arm, tipped as the line is.
      const lift = meetCameraUp(spot.arm) - MEET_RIDE, over = lift * Math.cos(spot.tip) + spot.arm * Math.sin(spot.tip)
      const back = (spot.arm * Math.cos(spot.tip) - lift * Math.sin(spot.tip)) * meetFlat(ground, spot.y + MEET_RIDE + over)
      const lifted = first.high - over, drawn = Math.hypot(back, over) - first.back
      const say = `${name} at ${t} on a screen ${aspect.toFixed(2)} wide, by ${spot.by}, ${((spot.share ?? 0) * 100).toFixed(1)}% of the height${spot.low === undefined ? '' : spot.low ? ', its feet under the ring' : ', whole over the ring'}${Object.keys(got.refused).length ? `, refused before it ${JSON.stringify(got.refused)}` : ''}, arm ${spot.arm.toFixed(1)} m, tip ${(spot.tip * 180 / Math.PI).toFixed(0)} deg: planned ${pct(plan.at)} across, feet ${pct(plan.foot)}; first frame ${tell(first)}; six seconds on ${tell(last)}, planned there ${pct(landed.at)} across, feet ${pct(landed.foot)}; the camera turned ${turned.toFixed(2)} deg and its arm changed ${came.toFixed(2)} m; in the first frame the lens stood ${lifted.toFixed(2)} m higher and ${drawn.toFixed(2)} m nearer than planned`
      console.info(`[meet test] camera: ${say}`)
      const fail = (what: string) => wrong.push(`${what}: ${say}`)
      // What a link's hold is for: while nobody touches anything the camera neither turns nor comes in. What moves is the vehicle.
      if (turned > 1.5) fail('the camera turned')
      if (Math.abs(came) > .5) fail('the camera came in or went out')
      // And the ground leaves it where the plan has it: a start is not planned where the camera lifts over a bank or draws in from one.
      if (aspect < 1) {
        const bad = shown.findIndex(s => !whole(s))
        if (bad >= 0) fail(`not whole in the picture at frame ${bad}, ${tell(shown[bad])}`)
        // A start that says the animal is whole over the drag ring has planned it so, and the camera shows what was planned.
        if (spot.low === false && plan.foot < meetFloor(aspect) - fine(ground)) fail('called whole with its feet under the ring')
        if (Math.abs(first.at - plan.at) >= .05 || Math.abs(first.foot - plan.foot) >= .06) fail('the first frame is not the planned one')
        continue
      }
      // Every frame, the first included: nothing has to settle before the picture is the one that was planned.
      const bad = shown.findIndex(s => !clear(s))
      if (bad >= 0) fail(`not clear at frame ${bad}, ${tell(shown[bad])}`)
      // And the camera is where the plan has it: the arithmetic of meet.ts is the chase camera's own, at the start and where the vehicle rests.
      if (Math.abs(first.at - plan.at) >= .05 || Math.abs(first.foot - plan.foot) >= .06) fail('the first frame is not the planned one')
      if (Math.abs(last.at - landed.at) >= .05 || Math.abs(last.foot - landed.foot) >= .06) fail('six seconds on is not the picture planned from where the vehicle rests')
      // The proof that this test would have failed round 19: its settled camera, on the arm the player keeps, loses an animal planned on a longer one.
      if (spot.arm > MEET_CAMERA_BACK + 3 && (name === 'deer' || name === 'polar-bear')) {
        const before = film(ground, spot, at, aspect, 'round 19')[FRAMES - 1]
        if (clear(before)) fail(`round 19's camera showed it ${tell(before)}, which this test calls clear`)
        proved++
      }
    }
    expect(wrong, `${wrong.length} wrong`).toEqual([])
    expect(proved, 'no deer or polar bear start on a long arm to prove the test on').toBeGreaterThan(0)
  }, 120_000)

  it('names for every animal a world its family lives in, and for the burrow town the world it is dug in', () => {
    // The bug this would catch: ?meet=prairie-dog opened the desert, where no town is dug, said "no prairie-dog lives in this
    // world" and started at the pad (preview round 20's browser, 24 December 2026). The table was checked by hand until then.
    try {
      for (const [animal, row] of Object.entries(MEET) as [string, { family?: string; planet: string; seed: number }][]) {
        if (!row.family) continue
        const family = CAST.find(f => f.id === row.family)
        expect(family, `${animal}: no family is called ${row.family}`).toBeDefined()
        // As the worlds above are made: a new Alpine world has its valleys and its lakes.
        applyPlanet(row.planet, row.seed, { nameSeed: 1, fresh: true })
        expect(family!.matches({ settings: currentTerrainSettings() }), `${animal}: ${row.family} does not live on ${row.planet} ${row.seed}`).toBe(true)
      }
      // One family, two casts: the town on the Badlands, the fox and the jerboa on the sand.
      const look = (animal: 'prairie-dog' | 'burrowing-owl' | 'fennec-fox' | 'jerboa') => { applyPlanet(MEET[animal].planet, MEET[animal].seed, { nameSeed: 1, fresh: true }); return currentTerrainSettings().look }
      for (const animal of ['prairie-dog', 'burrowing-owl'] as const) expect(look(animal), animal).toBe(BADLANDS)
      for (const animal of ['fennec-fox', 'jerboa'] as const) expect(look(animal), animal).toBe(DESERT)
    } finally {
      applyPlanet('volcanic', 1)
    }
  })

  it('opens at mid morning by the sun at the place, and in the dark there when the link asks for 22', () => {
    // The Glacial glowing plants stood in full daylight at planet hour 23:44: the sun is local.
    const size = found.get('yeti')!.ground.size!, now = 1_800_000_000, x = 574
    applyPlanet('ice', 698755)
    try {
      for (const wanted of [LINK_HOUR, linkHour('22')!]) {
        params.set(sunTimeOfDay.def.id, planetHourFor(x, size, wanted, now), 'preset')
        params.set(sunDayEpoch.def.id, now, 'preset')
        // And the side of an animal the link's picture takes for lit is the side the sky lights.
        const sun = sunWhere(x, 0, size, now)
        if (wanted === LINK_HOUR) { expect(sun, 'the sun at mid morning').toBeDefined(); expect(Number.isFinite(sun!.x) && Number.isFinite(sun!.z) && sun!.rise > 0).toBe(true); expect(Math.hypot(sun!.x, sun!.z)).toBeCloseTo(1, 6) }
        else expect(sun, 'the sun at 22').toBeUndefined()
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

describe('a lens of its own on the real camera', () => {
  beforeAll(initPhysics)

  // The bug it catches: a view that jumps when a link's portrait is let go, a camera left standing beside the animal after the
  // player has taken the controls, or a near plane left a hand's width from the lens for the rest of the visit.
  it('stands where it is put, and eases back to the vehicle\'s own camera with no jump when it is let go', () => {
    const dt = 1 / 50
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const lens = new THREE.PerspectiveCamera(camFov.def.default, MEET_ASPECT, .5, 2000)
    const game = { camera: lens, world, input: { suspended: false } } as unknown as Game
    const terrain = { heightAt: () => 0, liquidHeightAt: () => -Infinity, size: 2048 } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const velocity = { x: 0, y: 0, z: 0 }, object = new THREE.Object3D()
    const vehicle = {
      kind: 'buggy', camOffset: camOffset.def.default, object, zorb: { active: false, radius: 0 }, teleportSeq: 0,
      body: { isValid: () => true, linvel: () => velocity },
    } as unknown as CameraVehicle
    object.position.set(0, MEET_RIDE, 0)
    object.updateMatrixWorld(true)
    chase.setVehicle(vehicle)
    chase.update(dt)
    // The vehicle faces -Z and its camera is behind it toward +Z. The lens stands low between them, looking the same way.
    chase.holdArm(MEET_CAMERA_BACK)
    chase.holdLine(0)
    chase.holdPose({ x: .4, y: .35, z: 6, yaw: 0, pitch: -.1, near: .1 })
    for (let i = 0; i < 25; i++) chase.update(dt)
    lens.updateMatrixWorld(true)
    expect(lens.position.distanceTo(new THREE.Vector3(.4, .35, 6))).toBeLessThan(1e-6)
    const line = lens.getWorldDirection(new THREE.Vector3())
    expect(line.z).toBeCloseTo(-Math.cos(.1), 5)
    expect(line.y).toBeCloseTo(-Math.sin(.1), 5)
    expect(lens.near).toBeCloseTo(.1, 6)
    expect(chase.armHeld).toBe(true)
    // Let go: no frame moves the lens far, and it ends behind the vehicle at the camera's own height and near plane.
    chase.releaseArm()
    const was = lens.position.clone()
    let most = 0
    for (let i = 0; i < 150; i++) {
      chase.update(dt)
      most = Math.max(most, lens.position.distanceTo(was))
      was.copy(lens.position)
    }
    expect(most).toBeLessThan(.3)
    expect(chase.armHeld).toBe(false)
    expect(lens.position.z).toBeGreaterThan(7)
    expect(lens.position.y).toBeGreaterThanOrEqual(camClearance.def.default - 1e-6)
    expect(lens.near).toBeGreaterThan(.3)
    chase.dispose()
    world.free()
  })
})

describe('the heights', () => {
  // The bug it catches: the Badlands owl of preview round 21, a dark speck ten pixels tall. Its family gave no height, so it
  // was met at the general distance. An animal of the land with no height in the table would be met so again.
  it('are given for every animal of the land in the table, and send the small ones to a lens of their own', () => {
    const rows = Object.entries(MEET) as [string, { afloat?: boolean; at?: string; aloft?: boolean; tall?: number | 'rig' }][]
    for (const [name, row] of rows) {
      if (row.afloat || row.at || row.aloft) continue
      expect(row.tall, `${name} says how tall it stands`).toBeDefined()
      if (typeof row.tall !== 'number') continue
      expect(row.tall, name).toBeGreaterThan(.02)
      expect(row.tall, name).toBeLessThan(4)
      expect(meetTall(name)).toBe(row.tall)
    }
    // The seven the lead named are all under the height that is met by a lens beside the animal.
    for (const name of ['prairie-dog', 'burrowing-owl', 'fennec-fox', 'jerboa', 'cottontail', 'chipmunk', 'tree-frog']) expect(meetTall(name), name).toBeLessThan(.6)
    expect(meetTall('deer')).toBeUndefined()
  })
})

describe('another view at a link\'s first picture', () => {
  beforeAll(initPhysics)

  /** The game's camera on a vehicle at rest that faces -Z, on open ground. */
  const parked = () => {
    const dt = 1 / 50, world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), lens = new THREE.PerspectiveCamera(80, 1.6, .5, 2000)
    const terrain = { heightAt: () => 0, liquidHeightAt: () => -Infinity, size: 2048 } as unknown as Terrain
    const chase = new ChaseCamera({ camera: lens, world, input: { suspended: false } } as unknown as Game, terrain), object = new THREE.Object3D()
    object.position.set(0, .6, 0)
    object.updateMatrixWorld(true)
    chase.setVehicle({ kind: 'buggy', camOffset: camOffset.def.default, object, zorb: { active: false, radius: 0 }, teleportSeq: 0, body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) } } as unknown as CameraVehicle)
    chase.update(dt)
    return { chase, lens, object, dt, end: () => { chase.dispose(); world.free() } }
  }

  it('looks out over the nose at the animal when the view key is pressed at the first picture', () => {
    const { chase, lens, object, dt, end } = parked(), was = camMode.value, out = new THREE.Vector3()
    try {
      // As beside a bear: the line is off to the right of it, so that it shows left of the hull.
      chase.holdLine(-.6)
      chase.holdPose({ x: 1.8, y: 1.1, z: -4.6, yaw: .24, pitch: -.1, near: .1 })
      for (let i = 0; i < 25; i++) chase.update(dt)
      params.set(camMode.def.id, CAMERA_MODE.ride)
      for (let i = 0; i < 3; i++) chase.update(dt)
      lens.getWorldDirection(out)
      expect(Math.abs(Math.atan2(out.x, -out.z))).toBeLessThan(.02)
      expect(lens.position.distanceTo(object.position)).toBeLessThan(3)
      expect(chase.armHeld).toBe(false)
    } finally { params.set(camMode.def.id, was); end() }
  })
})
