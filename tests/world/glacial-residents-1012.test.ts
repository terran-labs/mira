import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { chassisGap } from '../../src/world/terrain/sceneryContact'
import { harness } from '../vehicles2/harness'
import { createGlacialResidents, GLACIAL_RESIDENTS_RECIPE, polarBearLevel, type GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import { createWorldFauna } from '../../src/world/creatures/worldFauna'
import { coatSlots, yetiCoats, yetiLevel } from '../../src/world/creatures/glacialFauna/yetiCoats'
import { levelsForProfile, presetCell, presetFor, qualityProfile } from '../../src/core/quality'
import { faunaRange } from '../../shared/faunaParams'
import { onYetiGathering } from '../../src/world/yetiCamp/gathering'
import { songStage } from '../../src/audio/song/stage'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { ASIDE_NEAR, ASIDE_SPEED, ASIDE_WALK, ASIDE_WALK_PER_SCALE, BEAR_GROUPS, CREATURE_ASIDE, type CreatureEvent, CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_SCALE_MAX, YETI_WALKERS } from '../../shared/creatureEvents'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { roomSeconds } from '../../src/core/clock'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { createYetiSpeechCue, yetiSpeechAt } from '../../src/world/yetiCamp/language/timing'
import { wrapDelta } from '../../shared/wrap'
import { proposeCreatureTrip, receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { reachable, surveyResidents, type ResidentSurvey } from '../../src/world/creatures/glacialFauna/habitat'
import { planResidents, Residents, type Resident, type ResidentPlans } from '../../src/world/creatures/glacialFauna/residents'
import { gatheringAt } from '../../src/world/creatures/glacialFauna/yetiLife'
import * as rounds from '../../src/world/creatures/glacialFauna/yetiRound'
import { campRound } from '../../src/world/creatures/glacialFauna/yetiRound'
import { YETI_FAMILY, YETI_RIDER } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { carryPose } from '../../src/world/creatures/glacialFauna/yetiCarry'
import { bodiesOverlap, type CreatureLeg } from '../../src/world/creatures/plan'
import { plantClearance } from '../../src/world/creatures/plantClearance'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { planStepAside } from '../../src/world/creatures/visit'
import type { WorldPerson } from '../../src/world/people'
import { forEachWildlife, wildlifeCompanyAt } from '../../src/world/wildlifeRegistry'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'

// The bugs this file would catch (#1012; owner, 18 December 2026: "Animals should never show fear"):
//  - a Yeti or bear that runs, bolts or is shoved along when a vehicle is driven at it;
//  - one that leaves the ground its round was planned on, so walks off a drop or into a wall;
//  - a family the room refuses to agree about, because it is not the shape the room was told;
//  - a home no vehicle can drive to, so nobody ever meets them.
// Nothing here pins a walking speed or a distance to a number: each bound is taken from the same
// animal left alone, or from the shared constants the step aside is planned with.

const STEP = .1
const BASE = 1_800_000_000
/** The fastest a vehicle is driven at them, m/s, and where it starts from, metres. */
const CHARGE = 26, RUN_UP = 70
/** Rise over run between two samples a tenth of a second apart: twice the slope they plan on. */
const STEEPEST = .6

it('keeps the polar bear near range and excludes the coarse shape through 25 m on every profile', () => {
  for (const profile of ['mobile', 'desktop'] as const) for (const level of [0, 1, 2, 3, 4, 5] as const) {
    const preset = presetFor(level, profile)
    const near = Number(preset['fauna.residentNear']), mid = Number(preset['fauna.residentMid'])
    const at = (metres: number) => polarBearLevel(metres ** 2, near, mid)
    expect(at(near)).toBe(0)
    expect(at(near + .01)).toBe(1)
    expect(at(25)).toBe(near >= 25 ? 0 : 1)
    const lastMiddle = Math.max(25, near + 6, mid)
    expect(at(lastMiddle)).toBe(1)
    expect(at(lastMiddle + .01)).toBe(2)
  }
})

let data: TerrainData, sampler: HeightSampler, plans: ResidentPlans, survey: ResidentSurvey

beforeAll(() => {
  const glacial = planetById('ice')!
  data = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
  // Plan on the finished terrain. Opening caves changes which meadow is reachable.
  sealSeam(data)
  applyRealHoleOpenings(data)
  sampler = new HeightSampler(data)
  survey = surveyResidents(data, sampler)
  plans = planResidents(data, sampler)
}, 120_000)

afterEach(() => { setCreatureRoom(undefined); resetCreatureEvents() })

const apart = (ax: number, az: number, bx: number, bz: number) =>
  Math.hypot(wrapDelta(ax, bx, data.size), wrapDelta(az, bz, data.size))

/** How fast `one` ever moves over a whole round with nobody about, m/s. */
function ownPace(one: Resident): number {
  const pose = newCreaturePose(one.member.spec.species.legs.length)
  const cycle = one.plan.groups[one.group].cycle
  let fastest = 0, x = NaN, z = NaN
  for (let t = 0; t <= cycle + STEP; t += STEP) {
    creaturePose(one.plan, one.group, one.index, BASE + t, one.ground, pose)
    if (Number.isFinite(x)) fastest = Math.max(fastest, apart(x, z, pose.x, pose.z) / STEP)
    x = pose.x; z = pose.z
  }
  return fastest
}

describe('Glacial residents (#1012)', () => {
  it('is the family the room was told about, living where a vehicle can reach', () => {
    expect(plans.yeti, 'the Yeti family found a home').toBeDefined()
    expect(plans.yetiPlan.groups.map(g => g.members.length)).toEqual(CREATURE_PLAN_SHAPES[CREATURE_PLANS.glacialYeti])
    expect(plans.yetiPlan.groups[0].members.length).toBe(YETI_WALKERS)
    expect(plans.bears.filter(Boolean).length, 'at least one bear group found a shore').toBeGreaterThan(0)
    plans.bearPlan.groups.forEach((group, g) => {
      // A group with no home is present and empty; one with a home is whole.
      if (plans.bears[g]) expect(group.members.length).toBe(BEAR_GROUPS[g])
      else expect(group.members.length).toBe(0)
    })
    for (const home of [plans.yeti, ...plans.bears]) {
      if (!home) continue
      expect(reachable(survey.reach, data.size, home.x, home.z), `${home.kind} home can be driven to`).toBe(true)
      // The room's reach for a step aside assumes no larger animal.
      for (const m of home.group.members) expect(m.spec.scale).toBeLessThanOrEqual(CREATURE_SCALE_MAX)
    }
  })

  it('warms every visible resident material and vertex layout before entry and quality changes', () => {
    type Warm = { precompileMeshes(): Iterable<THREE.Mesh>; precompileQualityMeshes(): Iterable<THREE.Mesh> }
    let warm!: Warm
    const scene = new THREE.Scene()
    const game = {
      scene, camera: new THREE.PerspectiveCamera(), remove() {},
      add(part: Warm) { if (typeof part.precompileMeshes === 'function') warm = part },
    } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
    const handle = createGlacialResidents({ game, data, sampler, liquidHeightAt: () => 0 })
    const layout = (m: THREE.Mesh) => JSON.stringify([
      m.castShadow, m.receiveShadow, m instanceof THREE.SkinnedMesh && m.skeleton.bones.length,
      Object.entries(m.geometry.attributes).map(([k, v]) => [k, v.itemSize, v.normalized, v.array.constructor.name]),
    ])
    try {
      for (const pass of [warm.precompileMeshes(), warm.precompileQualityMeshes()]) {
        const warmed = Array.from(pass)
        expect(warmed.filter(m => m.name.endsWith('wool pack'))).toHaveLength(handle.triangles.length)
        scene.getObjectByName('Glacial residents')!.traverse(m => {
          if (m instanceof THREE.Mesh)
            expect(warmed.some(w => w.material === m.material && layout(w) === layout(m)), m.name).toBe(true)
        })
      }
    } finally { handle.dispose() }
  })

  /**
   * The first room time from `from` on at which the harp's player (#1437) has sat at the fire for a while and stays for
   * `lasts` seconds more. These tests are about the family at its fire; the walk to the harp has its own.
   */
  const everybodyHome = (from: number, lasts: number) => {
    if (!plans.harp) return from
    const { index } = plans.harp.player, seat = plans.gathering!.seats[index], pose = newCreaturePose(2)
    let since = from - 15
    for (let t = since; t < from + 900; t++) {
      creaturePose(plans.yetiPlan, 0, index, t, () => 0, pose)
      if (pose.moving || apart(pose.x, pose.z, seat.x, seat.z) > .01) since = t + 1
      else if (t - since >= 15 + lasts) return since + 15
    }
    throw Error('The player of the harp never sits down')
  }

  it('walks to the fire before dusk, keeps the parking space clear and sits together overnight', () => {
    const { gathering, campRest: rest, yetiPlan: plan, yeti } = plans
    if (!gathering || !rest || !yeti) {
      const site = gatheringAt(data.seed, yeti, survey.worldAt(false), data)
      if (!site || !yeti) throw Error('No safe camp site for the Glacial family')
      campRound(yeti, site, data.size, reason => { throw Error(reason) })
      throw Error('A camp site was found but the resident plan has no round')
    }
    const { hearth, parking: parked, seats } = gathering, group = plan.groups[0]
    const ground = (x: number, z: number) => sampler.heightAt(x, z)
    const time = everybodyHome(group.cycle + (rest.arrive + rest.leave) / 2 - group.phase, 5)
    const residents = new Residents(plans, sampler, data.size)
    const buggy = { ...parked, y: ground(parked.x, parked.z), id: 8 }
    residents.watch([buggy], time - 15, STEP)
    const hour = hourWhere(yeti.x, data.size, time)
    expect(hour >= 17 || hour <= 7).toBe(true)
    let gap = Infinity, fire = Infinity
    for (const one of residents.yeti) {
      const { index, member, pose } = one, seat = seats[index]
      const radius = member.spec.scale * member.spec.species.radius
      for (const leg of member.legs) for (let i = 0; i < leg.path.n; i++) {
        const x = leg.path.x[i], z = leg.path.z[i]
        gap = Math.min(gap, apart(x, z, parked.x, parked.z) - radius)
        fire = Math.min(fire, apart(x, z, hearth.x, hearth.z) - radius)
      }
      residents.advance(one, time, time, [buggy], [buggy])
      expect(one.trip).toBeUndefined()
      expect(pose.moving).toBe(false)
      expect(apart(pose.x, pose.z, seat.x, seat.z)).toBeLessThan(.01)
      expect(pose.hx * seat.hx + pose.hz * seat.hz).toBeGreaterThan(.99)
      expect(member.legs.some(l => !l.still)).toBe(![0, 3, 5].includes(index))
    }
    console.info('Glacial family rest', { seed: data.seed, hour, time, cycle: group.cycle, phase: group.phase, rest, gap, fire })
    expect(gap).toBeGreaterThanOrEqual(3.3)
    expect(fire).toBeGreaterThanOrEqual(1.6)
    residents.dispose()
  })

  it('agrees with a late arrival when a short day gives way to a full walking day', () => {
    const day = sunDayLength.value
    try {
      sunDayLength.value = 1
      plans.syncCamp!()
      expect(plans.yeti!.group.members.every(m => !m.legs.length)).toBe(true)
      sunDayLength.value = day
      plans.syncCamp!()
      const arriving = planResidents(data, sampler)
      expect(plans.gathering).toEqual(arriving.gathering)
      expect(plans.yeti!.group.members).toEqual(arriving.yeti!.group.members)
    } finally {
      sunDayLength.value = day
      plans.syncCamp!()
    }
  })

  it('keeps the child in the sling unless the stop leaves ten seconds on the ground', () => {
    const day = sunDayLength.value
    const look = yetiLookAtRest(), pose = newCreaturePose(2)
    const index = YETI_FAMILY.findIndex(m => m.carries)
    const ground = (x: number, z: number) => sampler.heightAt(x, z)
    let stayed = false, played = false
    try {
      for (const length of [day, 120, 300, 720]) {
        sunDayLength.value = length
        plans.syncCamp!()
        const { members, cycle, phase } = plans.yeti!.group
        const { legs } = members[index]
        for (const [i, leg] of legs.entries()) {
          const end = leg.start + leg.pre + leg.move + leg.post
          const next = legs[(i + 1) % legs.length]
          const gap = ((next.turn ?? next).start - end + cycle) % cycle
          if (gap <= 0) continue
          const at = (elapsed: number) => {
            creaturePose(plans.yetiPlan, 0, index, end + elapsed - phase, ground, pose)
            return carryPose(look, pose, false)
          }
          const middle = gap / 2
          if (at(middle) === 0) {
            stayed = true
            for (let t = .25; t < gap; t += .25) expect(at(t)).toBe(0)
          } else {
            played = true
            expect(gap).toBeGreaterThan(10)
            for (const t of [middle - 5, middle, middle + 5]) expect(at(t)).toBe(1)
          }
        }
      }
      expect(stayed && played).toBe(true)
    } finally {
      sunDayLength.value = day
      plans.syncCamp!()
    }
  })

  // #1194: Daydream leaves whoever is watching them where they parked.
  it('is company for a vehicle parked at the camp or beside a bear, and not for one out on the snow', () => {
    const { gathering, campRest: rest, yeti } = plans
    if (!yeti || !gathering || !rest) throw Error('The Glacial family has no route to camp')
    const { parking } = gathering, size = data.size, night = yeti.group.cycle + (rest.arrive + rest.leave) / 2 - yeti.group.phase
    let clock = night
    setDayClock(() => clock)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(parking.x, gathering.hearth.y + 2, parking.z)
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    const family = createGlacialResidents({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'], data, sampler, liquidHeightAt: () => 0 })
    try {
      expect(wildlifeCompanyAt(parking.x, parking.z, size)).toBe(true)
      expect(wildlifeCompanyAt(parking.x + size, parking.z - size, size), 'from across the seam').toBe(true)
      const bears: [number, number][] = []
      forEachWildlife((x, _y, z, _radius, _buffer, id) => { if (id === 'glacial-polar-bear') bears.push([x, z]) })
      expect(bears.length).toBeGreaterThan(0)
      for (const [x, z] of bears) expect(wildlifeCompanyAt(x + 10, z, size)).toBe(true)
      // The hall is occupied by day. The empty snow is beyond the parking
      // place on the arrival side, which can face any compass direction.
      clock = night + yeti.group.cycle / 2
      family.update(1)
      expect(wildlifeCompanyAt(parking.x, parking.z, size)).toBe(true)
      const { approach } = gathering
      expect(wildlifeCompanyAt(parking.x + 60*approach.x, parking.z + 60*approach.z, size)).toBe(false)
      const hall = plans.hall!.access.hearth
      expect(wildlifeCompanyAt(hall.x, hall.z, size)).toBe(true)
    } finally { family.dispose(); setDayClock(roomSeconds) }
  })

  it('holds the family at the fire on a stopped evening and resumes the round in daylight', () => {
    const { gathering, yeti, syncCamp } = plans
    if (!yeti || !gathering || !syncCamp) throw Error('The Glacial family has no route to camp')
    const day = sunDayLength.value, hour = sunTimeOfDay.value
    const residents = new Residents(plans, sampler, data.size)
    const departures = residents.yeti.map(one => one.member.legs.find(l => !l.still)?.path)
    try {
      expect(departures.filter(Boolean)).toHaveLength(7)
      sunDayLength.value = 0
      const shift = hourWhere(yeti.x, data.size, BASE) - hour
      sunTimeOfDay.value = (19 - shift + 24) % 24
      syncCamp()
      for (const t of [BASE, BASE + 813].map(t => everybodyHome(t, 5))) for (const one of residents.yeti) {
        residents.advance(one, t, t, [], [])
        const seat = gathering.seats[one.index]
        expect(apart(one.pose.x, one.pose.z, seat.x, seat.z)).toBeLessThan(.01)
        expect(one.pose.rest).toBe(1)
      }
      sunTimeOfDay.value = (12 - shift + 24) % 24
      syncCamp()
      // At fixed noon there is no trip through the entrance. A walker
      // without a private loop stays out at its own destination.
      for (const one of residents.yeti) {
        const out = departures[one.index]
        const seat = gathering.seats[one.index]
        const pose = newCreaturePose(one.member.spec.species.legs.length)
        creaturePose(one.plan, one.group, one.index, BASE, one.ground, pose)
        if (!out) expect(apart(pose.x, pose.z, seat.x, seat.z)).toBeLessThan(.01)
        else {
          expect(apart(pose.x, pose.z, seat.x, seat.z)).toBeGreaterThan(one.member.spec.species.radius * one.member.spec.scale)
          if (!one.member.legs.some(l => !l.still))
            expect(apart(pose.x, pose.z, out.x.at(-1)!, out.z.at(-1)!)).toBeLessThan(.01)
        }
      }
      expect(residents.yeti.some(one => one.member.legs.some(l => !l.still))).toBe(true)
    } finally {
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      syncCamp()
      residents.dispose()
    }
  })

  it('opens the same aisle for a driver leaving the shelter and a guest observing a slow departure', () => {
    const { gathering, yeti, syncCamp } = plans
    if (!yeti || !gathering || !syncCamp) throw Error('Missing family')
    const { hearth: h, approach: a, seats } = gathering
    const day = sunDayLength.value, hour = sunTimeOfDay.value
    const run = (driving: boolean) => {
      const family = new Residents(plans, sampler, data.size)
      const car = { id: 3, x: h.x - 6*a.x + data.size, y: h.y + 1, z: h.z - 6*a.z, driving: false, vx: 0, vz: 0 }
      const cars = [car], begin = everybodyHome(BASE, 45)
      let time = begin
      function advance(seconds: number) {
        for (let i = 0; i < seconds * 50; i++) {
          time += .02
          family.watch(cars, time, .02)
          for (const one of family.yeti) {
            const { x, z } = one.pose
            family.advance(one, time, time, [], cars)
            if (time > begin + .03 && Math.hypot(one.pose.x - x, one.pose.z - z) > .06) throw Error('Jump while making room')
          }
        }
      }
      const seated = () => family.yeti.every(({ pose: p, index }) => p.rest === 1 && apart(p.x, p.z, seats[index].x, seats[index].z) < .01)
      // The chassis already takes up the two seats by the mouth. The rear
      // neighbours sit farther round while the driver is parked.
      advance(13)
      expect(family.yeti.every(({ pose }) => pose.rest > .99 && !pose.moving)).toBe(true)
      for (const { pose } of family.yeti) {
        const x = pose.x - h.x, z = pose.z - h.z
        if (x * a.x + z * a.z < 0) expect(Math.abs(x * a.z - z * a.x)).toBeGreaterThan(3.4)
      }
      if (driving) car.driving = true
      else { car.vx = .31*a.x; car.vz = .31*a.z }
      advance(1)
      expect(family.yeti[0].pose.rest).toBeLessThan(1)
      car.driving = false
      car.vx = car.vz = 0
      advance(12)
      const positions = family.yeti.map(({ pose: p }) => [p.x, p.z])
      for (const [x, z] of positions) expect(Math.abs((x - h.x)*a.z - (z - h.z)*a.x)).toBeGreaterThan(3.4)
      advance(4)
      expect(family.yeti.map(({ pose: p }) => [p.x, p.z])).toEqual(positions)
      car.x += 16*a.x; car.z += 16*a.z
      advance(12)
      expect(seated()).toBe(true)
      family.dispose()
      return positions
    }
    try {
      sunDayLength.value = 0
      sunTimeOfDay.value = (19 - (hourWhere(yeti.x, data.size, BASE) - hour) + 24) % 24
      syncCamp()
      expect(run(true)).toEqual(run(false))
    } finally {
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      syncCamp()
    }
  })

  it('keeps arriving walkers clear of a truck leaving the arch in either direction', async () => {
    await initPhysics()
    const { gathering, yeti, syncCamp } = plans
    if (!yeti || !gathering || !syncCamp || gathering.local) throw Error('Need the public walk home')
    const { hearth: h, approach: a } = gathering
    const { group } = yeti
    const day = sunDayLength.value, hour = sunTimeOfDay.value
    const shift = hourWhere(yeti.x, data.size, BASE) - hour
    const { world, game, terrain } = harness(0, false)
    try {
      for (const [kind, config] of [['cyber', 3], ['omega', 1]] as const) for (const forward of [false, true]) {
        const heading = Math.atan2(a.x, a.z) + (forward ? Math.PI : 0)
        const truck = createVehicle(game, terrain, kind, new THREE.Vector3(0, 1, 0), heading, config, false)
        try {
          for (const stopped of [true, false]) {
            sunDayLength.value = stopped ? 0 : 1200
            sunTimeOfDay.value = (19 - shift + 24) % 24
            syncCamp()
            const family = new Residents(plans, sampler, data.size)
            // Sweep the real hull, starting before the rear pair take their last steps.
            // Also change directly to dusk, where there is no walk to the seats.
            const arrivals = group.members.filter(m => m.legs.length).map(m => m.legs.find(l => !l.still && l.to === group.stops.length - 1))
            const ends = arrivals.map(l => l ? l.start + l.pre + l.move : 0)
            const depart = stopped ? .8 : Math.max(...ends) - 1
            const start = stopped ? 0 : Math.min(...ends) - 9
            let gap = Infinity, walking = false
            for (let t = start; t < depart + 10; t += .05) {
              const dt = t - depart, v = -5.2 + 1.5 * Math.max(0, dt)
              const at = { x: h.x + v*a.x, y: h.y + 1.4, z: h.z + v*a.z }
              truck.body.setTranslation(at, true)
              world.step()
              const cars = [{ ...at, chassis: truck.body, id: 7, driving: dt >= 0 }]
              const shown = group.cycle + t - group.phase
              family.watch(cars, shown, .05)
              for (const one of family.yeti) {
                family.advance(one, shown, shown, [], cars)
                const { pose, member: { spec } } = one
                if (dt >= 0 && dt < .1 && pose.moving) walking = true
                const distance = chassisGap(truck.body, { x: pose.x, y: at.y, z: pose.z })
                gap = Math.min(gap, distance - spec.species.radius * spec.scale)
              }
            }
            if (!stopped) expect(walking).toBe(true)
            expect(gap, `${kind} forward=${forward} stopped=${stopped}`).toBeGreaterThan(.1)
            family.dispose()
          }
        } finally { truck.dispose() }
      }
    } finally {
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      syncCamp()
      world.free()
    }
  })

  it('keeps every step and turn continuous when a car comes late or leaves just before dawn', () => {
    const { gathering, yeti, syncCamp } = plans
    if (!yeti || !gathering || !syncCamp || gathering.local) throw Error('Need the public walk home')
    const { hearth: h, approach: a } = gathering
    const car = [{ id: 3, x: h.x - 5*a.x, y: h.y + 1, z: h.z - 5*a.z }]
    const day = sunDayLength.value
    try {
      sunDayLength.value = 1200
      syncCamp()
      const { group } = yeti
      for (const i of [0, 1, 2, 3]) {
        const legs = group.members[i].legs
        const into = legs.find(l => !l.still && l.to === group.stops.length - 1)
        const arrive = into ? into.start + into.pre + into.move : plans.campRest!.arrive
        const leave = group.cycle + (legs.length ? (legs[0].turn ?? legs[0]).start : 0)
        for (const [when, parked] of [
          [arrive, (s: number) => s >= -2],
          [leave, (s: number) => s < -5],
          [leave, (s: number) => s >= -5],
          [leave, () => true],
        ] as const) {
          const family = new Residents(plans, sampler, data.size), one = family.yeti[i]
          let step = 0, turn = 0
          for (let k = -600; k <= 600; k++) {
            const shown = group.cycle + when + k / 50 - group.phase
            const cars = parked(k / 50) ? car : []
            family.watch(cars, shown, .02)
            const { x, z, hx, hz } = one.pose
            family.advance(one, shown, shown, [], cars)
            const p = one.pose
            if (k > -600) {
              step = Math.max(step, Math.hypot(p.x - x, p.z - z))
              turn = Math.max(turn, Math.abs(Math.atan2(hx*p.hz - hz*p.hx, hx*p.hx + hz*p.hz)))
            }
          }
          // At 50 Hz even a quick step and a turn on the spot stay below these.
          expect(step, `seat ${i} at ${when}`).toBeLessThan(.06)
          expect(turn * 180 / Math.PI, `seat ${i} at ${when}`).toBeLessThan(6)
          family.dispose()
        }
      }
    } finally {
      sunDayLength.value = day
      syncCamp()
    }
  })

  it('locates the elder for a daylight link before the first frame after a stopped night', () => {
    const { yeti, gathering } = plans
    if (!yeti || !gathering) throw Error('The Glacial family has no route to camp')
    const day = sunDayLength.value, hour = sunTimeOfDay.value
    const camera = new THREE.PerspectiveCamera()
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: ReturnType<typeof createGlacialResidents> | undefined
    setDayClock(() => BASE)
    try {
      sunDayLength.value = 0
      const shift = hourWhere(yeti.x, data.size, BASE) - hour
      sunTimeOfDay.value = (19 - shift + 24) % 24
      family = createGlacialResidents({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 })
      const seat = gathering.seats[0]
      const night = family.whereabouts!('yeti', BASE)!
      expect(apart(night.x, night.z, seat.x, seat.z)).toBeLessThan(.01)

      // The link changes the sun and asks again before the family has drawn a single daylight frame.
      sunTimeOfDay.value = (10 - shift + 24) % 24
      const start = family.whereabouts!('yeti', BASE)!
      const forager = family.whereabouts!('yeti:1', BASE)!
      camera.position.set(gathering.parking.x, gathering.hearth.y + 2, gathering.parking.z)
      family.update(1)
      const elder = family.residents.yeti[0].pose
      expect(family.shownSeconds).toBe(BASE)
      expect(apart(elder.x, elder.z, seat.x, seat.z)).toBeLessThan(.01)
      const walker = family.residents.yeti[1].pose, away = gathering.seats[1]
      expect(apart(walker.x, walker.z, away.x, away.z)).toBeGreaterThan(.01)
      expect(apart(forager.x, forager.z, walker.x, walker.z)).toBeLessThan(.01)
      expect(apart(start.x, start.z, elder.x, elder.z)).toBeLessThan(.01)
    } finally {
      family?.dispose()
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      setDayClock(roomSeconds)
    }
  })

  it('fades the song before the last gathering frame on every graphics preset', () => {
    const { gathering, yeti } = plans
    if (!gathering || !yeti) throw Error('The Glacial family has no route to camp')
    const { hearth } = gathering
    const camera = new THREE.PerspectiveCamera()
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    const profile = qualityProfile.value, range = faunaRange.value, day = sunDayLength.value, hour = sunTimeOfDay.value
    let gain: number | undefined, time = 0
    const off = onYetiGathering(frame => { gain = frame?.active ? frame.level ?? 1 : undefined })
    setDayClock(() => BASE)
    try {
      sunDayLength.value = 0
      sunTimeOfDay.value = (19 - hourWhere(yeti.x, data.size, BASE) + hour + 24) % 24
      for (const device of ['mobile', 'desktop'] as const) {
        qualityProfile.value = device === 'mobile' ? 1 : 2
        const family = createWorldFauna({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
          data, sampler, liquidHeightAt: () => 0 }, [GLACIAL_RESIDENTS_RECIPE])
        if (!family) throw Error('No Glacial residents')
        try {
          const sample = (distance: number, up: boolean) => {
            camera.position.set(hearth.x + (up ? 0 : distance), hearth.y + (up ? distance : 2), hearth.z)
            family.update(time += .02)
            return gain
          }
          for (const level of [0, 1, 2, 3, 4, 5] as const) {
            faunaRange.value = Number(presetCell(faunaRange.def.id, level, device) ?? faunaRange.def.default)
            // Find the actual withdrawal point, including the separate limit when flying overhead.
            for (const up of [false, true]) {
              let inside = 9, outside = up ? data.size : data.size / 2
              expect(sample(inside, up)).toBe(1)
              expect(sample(outside, up)).toBeUndefined()
              while (outside - inside > .01) {
                const mid = (inside + outside) / 2
                if (sample(mid, up) === undefined) outside = mid
                else inside = mid
              }
              expect(sample(inside, up)).toBeCloseTo(0)
            }
          }
        } finally { family.dispose() }
      }
    } finally {
      off()
      qualityProfile.value = profile
      faunaRange.value = range
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      setDayClock(roomSeconds)
    }
  })

  it('reuses the obstacle list between bot steering queries at the two fires', async () => {
    await initPhysics()
    const { world } = harness(0, false)
    const game = { world, camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: GlacialResidentsHandle | undefined
    try {
      family = createWorldFauna({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 }, [GLACIAL_RESIDENTS_RECIPE]) as GlacialResidentsHandle
      const obstacles = family.campObstacles!()
      const hall = data.caverns!.find(c => c.yetiSanctuary)!.yetiSanctuary!
      for (const { x, z } of [family.plans.gathering!.hearth, { x: hall.hearthX, z: hall.hearthZ }]) {
        expect(obstacles!.some(o => apart(x, z, o.x, o.z) < 25)).toBe(true)
      }
      expect(family.campObstacles!()).toBe(obstacles)
    } finally {
      family?.dispose()
      world.free()
    }
  })

  it('greets a parked driver with one wave at noon even when the family stays home', () => {
    // Exercise the fallback even when every sampled meadow has a walking route.
    const noRoute = vi.spyOn(rounds, 'campRoundSteps').mockImplementation(function* () { return undefined })
    const camp = { data, sampler }
    const camera = new THREE.PerspectiveCamera()
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    const day = sunDayLength.value, hour = sunTimeOfDay.value
    let family: GlacialResidentsHandle | undefined, clock = BASE
    setDayClock(() => clock)
    try {
      sunDayLength.value = 0
      family = createGlacialResidents({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        ...camp, liquidHeightAt: () => 0 })
      const { gathering, yeti } = family.plans
      if (!gathering?.local || !yeti) throw Error('Need a family that stays by its fire')
      const shift = hourWhere(yeti.x, camp.data.size, clock) - hour
      camera.position.set(gathering.parking.x, gathering.hearth.y + 2, gathering.parking.z)
      // Only the grown walkers raise a shoulder to wave. Children tilt their heads.
      const shoulders = family.group.children.filter(root => root instanceof THREE.Group &&
        YETI_FAMILY.some(m => m.name === root.name && (m.age === 'elder' || m.age === 'adult')))
        .map(root => root.getObjectByName('Right collar')!)
      const waves = (localHour: number, start: number) => {
        sunTimeOfDay.value = (localHour - shift + 24) % 24
        let most = 0
        for (let i = 1; i <= 80; i++) {
          const seconds = start + i * STEP
          clock = BASE + seconds
          family!.update(seconds)
          most = Math.max(most, shoulders.filter(s => s.rotation.x < -.3).length)
        }
        return most
      }
      expect(waves(12, 0)).toBe(1)
      expect(waves(20, 20)).toBe(0)
    } finally {
      noRoute.mockRestore()
      family?.dispose()
      sunDayLength.value = day
      sunTimeOfDay.value = hour
      setDayClock(roomSeconds)
    }
  }, 60_000)

  it('keeps the family singing when the rear seats make room for a parked driver', () => {
    const { gathering, campRest, yeti } = plans
    if (!gathering || !campRest || !yeti) throw Error('Missing evening gathering')
    const { hearth: h, approach: a } = gathering
    const { group } = yeti
    let clock = group.cycle + (campRest.arrive + campRest.leave) / 2 - group.phase
    const camera = new THREE.PerspectiveCamera()
    // In a room without network players the camera is the parked visitor.
    camera.position.set(h.x - 5.2 * a.x, h.y + 1, h.z - 5.2 * a.z)
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: GlacialResidentsHandle | undefined
    setDayClock(() => clock)
    try {
      family = createWorldFauna({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 }, [GLACIAL_RESIDENTS_RECIPE]) as GlacialResidentsHandle
      const heard = new Set<number>()
      for (let i = 1; i <= 600 && (!heard.has(0) || heard.size < 2); i++) {
        clock += STEP
        family.update(i * STEP)
        const { pose } = family.residents.yeti[0]
        if (pose.moving || apart(pose.x, pose.z, gathering.seats[0].x, gathering.seats[0].z) < 1) continue
        for (const { index } of family.residents.yeti) {
          if (songStage.voiceAt(gathering.seed, index, clock).singing > .35) heard.add(index)
        }
      }
      expect(heard.size).toBeGreaterThanOrEqual(2)
      expect(heard.has(0)).toBe(true)
      const elder = family.residents.yeti[0].pose
      const singer = songStage.circles.find(c => c.id === gathering.seed)!.singers[0]
      expect(singer.seated).toBe(true)
      expect(apart(singer.x, singer.z, elder.x, elder.z)).toBeLessThan(.01)
    } finally {
      family?.dispose()
      setDayClock(roomSeconds)
    }
  })

  it('keeps the elder singing while greeting a driver parked three metres away', () => {
    const { gathering, campRest, yeti } = plans
    if (!gathering || !campRest || !yeti) throw Error('The Glacial family has no route to camp')
    const { group } = yeti, seat = gathering.seats[0]
    let clock = group.cycle + (campRest.arrive + campRest.leave) / 2 - group.phase
    const camera = new THREE.PerspectiveCamera()
    // Without a network player the camera stands in for the visitor.
    camera.position.set(seat.x + 3, seat.y + 2, seat.z)
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: GlacialResidentsHandle | undefined
    setDayClock(() => clock)
    try {
      family = createWorldFauna({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 }, [GLACIAL_RESIDENTS_RECIPE]) as GlacialResidentsHandle
      const jaw = family.group.getObjectByName('Yeti elder')!.getObjectByName('Jaw')!
      let sang = false
      for (let i = 1; i <= 600; i++) {
        clock += STEP
        family.update(i * STEP)
        const voice = songStage.voiceAt(gathering.seed, 0, clock)
        if (i < 40 || voice.singing * voice.open < .35) continue
        expect(jaw.rotation.z).toBeLessThan(0)
        sang = true
        break
      }
      expect(sang).toBe(true)
    } finally {
      family?.dispose()
      setDayClock(roomSeconds)
    }
  })

  it('keeps the speaker and the visible mouth together at the parked vehicle, even on a paused redraw', () => {
    const { gathering, campRest, yeti } = plans
    if (!gathering || !campRest || !yeti) throw Error('The Glacial family has no route to camp')
    const { seed, phase, parking, hearth } = gathering
    const { group } = yeti
    let clock = everybodyHome(group.cycle + (campRest.arrive + campRest.leave) / 2 - group.phase, 60)
    const turn = createYetiSpeechCue()
    clock += yetiSpeechAt(seed, clock + phase, turn).untilCall + .14
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(parking.x, hearth.y + 2, parking.z)
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: ReturnType<typeof createGlacialResidents> | undefined
    setDayClock(() => clock)
    try {
      family = createWorldFauna({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 }, [GLACIAL_RESIDENTS_RECIPE]) as GlacialResidentsHandle
      expect(game.scene.getObjectByName('Yeti camp')?.visible).toBe(true)
      const mouth = new THREE.Vector3()
      const speaker = family.speech
      expect(family.gatheringState).toBe('present')
      expect(speaker).toEqual(yetiSpeechAt(seed, clock + phase, turn))
      expect(speaker!.voiceOpen).toBeGreaterThan(0)
      expect(family.mouth(speaker!.speaker, mouth)).toBe(true)
      const seat = gathering.seats[speaker!.speaker]
      expect(apart(mouth.x, mouth.z, seat.x, seat.z)).toBeLessThan(1.5)
      const frozen = mouth.clone(), time = family.shownSeconds
      game.isPaused = true
      clock += 10
      family.update(.01)
      expect(family.shownSeconds).toBe(time)
      expect(family.mouth(speaker!.speaker, mouth)).toBe(true)
      expect(mouth.distanceTo(frozen)).toBeLessThan(1e-5)
      // After a room correction, walking can catch up gently. The reply must
      // already match the mixer's clock, even if the step barely advanced.
      game.isPaused = false
      clock = time + turn.replyDelay
      family.update(.02)
      const reply = yetiSpeechAt(seed, clock + phase, turn)
      expect(reply.kind).toBe('reply')
      expect(reply.voiceOpen).toBeGreaterThan(0)
      expect(family.speech).toEqual(reply)
    } finally {
      family?.dispose()
      setDayClock(roomSeconds)
    }
    expect(game.scene.getObjectByName('Yeti camp')).toBeUndefined()
  })

  function portrait(x: number, z: number, size = 1) {
    const root = new THREE.Group()
    root.position.set(x, 1.15 * (1 - size), z)
    root.scale.setScalar(size)
    return { root }
  }

  it('uses both coats in front and never changes a visible coat as the camera turns and returns', () => {
    const camera = new THREE.PerspectiveCamera(60, 1)
    camera.position.y = 1.15
    const people = [-5, 3].flatMap(z => [-1, 1].map(x => portrait(x, z)))
    const pick = yetiCoats(people)
    const two = coatSlots('mobile', levelsForProfile('mobile').at(-1)!)
    expect(two).toBe(2)
    const at = new THREE.Vector3()
    let previous = new Set(pick(camera, 100, two))
    expect(previous).toEqual(new Set(people.slice(0, 2)))
    for (let step = 1; step <= 360; step++) {
      camera.rotation.y = THREE.MathUtils.degToRad(Math.min(step, 360 - step))
      camera.updateMatrixWorld()
      const now = pick(camera, 100, two)
      expect(now.length).toBeLessThanOrEqual(two)
      for (const person of people) {
        const { x, z } = person.root.position
        at.set(x, camera.position.y, z).project(camera)
        if (at.z < 1 && Math.abs(at.x) < 1) expect(now.includes(person)).toBe(previous.has(person))
      }
      if (step === 180) expect(new Set(now)).toEqual(new Set(people.slice(2)))
      previous = new Set(now)
    }
    expect(previous).toEqual(new Set(people.slice(0, 2)))
  })

  it('gives the centre priority over an equally close walker at the edge and a nearer one off screen', () => {
    const camera = new THREE.PerspectiveCamera(60, 1)
    camera.position.y = 1.15
    const walkers = [[2, -2], [3, -6], [0, -Math.sqrt(45)]].map(([x, z]) => portrait(x, z))
    const pick = yetiCoats(walkers)
    expect(pick(camera, 100, 2)).toEqual([walkers[2], walkers[1]])
  })

  it('holds the two largest phone portraits through small movements and lets a clearer face take over', () => {
    const camera = new THREE.PerspectiveCamera(60, 1)
    camera.position.y = 1.15
    const family = [portrait(-1, -4), portrait(1, -5), portrait(0, -2.6, .5)]
    const pick = yetiCoats(family)
    const slots = coatSlots('mobile', levelsForProfile('mobile').find(q => q.name === 'Medium')!)
    const chosen = () => new Set(pick(camera, 25 ** 2, slots))
    const adults = new Set(family.slice(0, 2))
    expect(chosen()).toEqual(adults)
    for (let i = 0; i < 40; i++) {
      family[2].root.position.z = -2.5 + .08 * Math.sin(i)
      expect(chosen()).toEqual(adults)
    }
    family[2].root.position.z = -1.6
    expect(chosen()).toEqual(new Set([family[0], family[2]]))
    family[2].root.visible = false
    expect(chosen()).toEqual(adults)
  })

  it('keeps the whole camp on the same distance rule as the cave on High and excludes far coats through 25 m', () => {
    for (const [profile, level] of [['desktop', 3], ['mobile', 2], ['mobile', 1], ['mobile', 0]] as const) {
      const high = profile === 'desktop'
      const preset = presetFor(level, profile)
      const near = Number(preset['fauna.residentNear']) ** 2, mid = Number(preset['fauna.residentMid']) ** 2
      const slots = coatSlots(profile, levelsForProfile(profile)[level])
      if (high) expect(yetiLevel(near, near, mid, slots)).toBe(0)
      expect(yetiLevel(25 ** 2, near, mid, slots)).toBeLessThan(2)
      expect(yetiLevel(Math.max(mid, 25 ** 2) + 1, near, mid, slots)).toBe(2)
    }
  })

  it('keeps the hands and head continuous when a detour is booked or a driver parks', () => {
    const { gathering, campRest, yeti } = plans
    if (!gathering || !campRest || !yeti) throw Error('The Glacial family has no route to camp')
    const { group } = yeti, { hearth, seats } = gathering
    const start = group.cycle + (campRest.arrive + campRest.leave) / 2 - group.phase
    let clock = start
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(hearth.x, hearth.y + 2, hearth.z)
    const game = { camera, scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
    let family: ReturnType<typeof createGlacialResidents> | undefined
    setDayClock(() => clock)
    try {
      family = createGlacialResidents({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => 0 })
      const old = family.residents.yeti.at(-1)!
      const hand = family.group.getObjectByName('Old Yeti')!.getObjectByName('Left fingers')!
      // Detached coat and eye meshes share the root's name prefix. Match
      // the roots themselves, including both adolescents named Young Yeti.
      const children = YETI_FAMILY.filter(m => m.age === 'young' || m.age === 'adolescent')
      const roots = family.group.children.filter(body => body instanceof THREE.Group && children.some(m => m.name === body.name))
      expect(roots).toHaveLength(children.length)
      const young = roots.map(body => {
        const head = body.getObjectByName('Skull')
        if (!head) throw Error(`Missing skull on ${body.name}`)
        return { head, facing: head.getWorldQuaternion(new THREE.Quaternion()) }
      })
      expect(young.length).toBeGreaterThan(0)
      const p = new THREE.Vector3(), q = new THREE.Quaternion()
      const last = hand.getWorldPosition(p.clone())
      // Book and withdraw a real detour before the first foot moves. The
      // palms should lower from the fire and return without a single cut.
      const seat = seats[old.index]
      for (let i = 0; !old.trip && i < 12; i++) {
        const angle = i * Math.PI / 6
        old.trip = planStepAside(old.plan.groups[old.group], old.index, seat, start + .5,
          seat.x + 5 * Math.cos(angle), seat.z + 5 * Math.sin(angle), 60)
      }
      expect(old.trip).toBeDefined()
      let handStep = 0, headStep = 0
      for (let frame = 1; frame <= 300; frame++) {
        if (frame === 16) old.trip = undefined
        clock = start + frame / 60
        family.update(frame / 60)
        hand.getWorldPosition(p)
        handStep = Math.max(handStep, p.distanceTo(last))
        last.copy(p)
        for (const { head, facing } of young) {
          head.getWorldQuaternion(q)
          headStep = Math.max(headStep, q.angleTo(facing))
          facing.copy(q)
        }
      }
      expect.soft(handStep).toBeLessThan(.05)
      expect.soft(headStep).toBeLessThan(.08)
      const child = family.group.children.find(body => body instanceof THREE.Group && body.name === YETI_RIDER.name)!
      expect(child.visible).toBe(true)
      expect(child.userData.dist2).toBeCloseTo(child.position.distanceToSquared(camera.position))
      expect(child.userData.level).toBeLessThan(2)
    } finally {
      family?.dispose()
      setDayClock(roomSeconds)
    }
  })

  it('keeps the whole body clear when a trunk blocks a Yeti or bear walk', () => {
    const homes = [plans.yeti!, ...plans.bears.filter(home => !!home)]
    const treeOn = ({ path }: CreatureLeg) => {
      const i = Math.floor(path.n / 2)
      return { x: path.x[i], z: path.z[i], trunkRadius: .62, reach: 6.86 }
    }
    // Block the first forager's route from the fire and the following daytime leg.
    const leaders = homes.map(home => home.group.members.find(m => m.legs.some(l => !l.still))!)
    const trees = leaders.map(m => treeOn(m.legs.find(l => !l.still)!))
    const walks = leaders[0].legs.filter(l => !l.still)
    trees.push(treeOn(walks[1]))
    const clear = plantClearance(data.size, trees, 'trunkRadius')
    const next = planResidents(data, sampler, 1, undefined, undefined, trees)
    expect(next.gathering).toBeDefined()
    expect(next.gathering!.local).not.toBe(true)
    const after = [next.yeti, ...next.bears].filter(home => !!home)
    expect(after.length).toBeGreaterThanOrEqual(homes.length)
    for (const home of after) for (const m of home.group.members) {
      const body = m.spec.scale * m.spec.species.radius
      if (home !== next.yeti || m.legs.length) expect(m.legs.some(l => !l.still)).toBe(true)
      for (const { path } of m.legs) {
        for (let i = 1; i < path.n; i++) {
          if (!clear.leg(path.x[i-1], path.z[i-1], path.x[i], path.z[i], body)) {
            throw Error('A smoothed walk crossed a solid trunk')
          }
        }
      }
    }
  })

  // One world a test: each builds the whole land three times, and beside other work on the machine six took longer than the limit.
  it.each([64, 25])('keeps both camp locations of world %i when graphics or the order of planting changes', seed => {
    const saved = params.snapshot('client')
    try {
      let first: ResidentPlans['gathering']
      for (const [profile, level] of [['desktop', 3], ['desktop', 1], ['mobile', 2]] as const) {
        params.applySnapshot({ ...presetFor(level, profile), 'gfx.profile': profile === 'mobile' ? 1 : 2,
          'gfx.quality': level }, 'local')
        const land = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
        sealSeam(land)
        applyRealHoleOpenings(land)
        const snow = new HeightSampler(land)
        const camera = new THREE.PerspectiveCamera()
        // Low enters from the lobby before any plant meshes exist.
        let flora: GlacialFlora | undefined
        try {
          if (level === 1) vi.stubGlobal('document', { querySelector: () => null })
          flora = new GlacialFlora(new THREE.Scene(), snow, camera)
          flora.setDrawDistance(levelsForProfile(profile)[level].drawDistance)
          flora.update()
          const plants = flora.plan.map(glacialFootprint)
          expect(plants.length).toBeGreaterThan(0)
          const camp = planResidents(land, snow, 1, undefined, undefined, plants).gathering
          expect(camp, `world ${seed}, ${profile} level ${level}`).toBeDefined()
          first ??= camp
          expect(camp).toEqual(first)
        } finally {
          flora?.dispose()
          vi.unstubAllGlobals()
        }
      }
    } finally {
      params.applySnapshot(saved, 'local')
    }
  })

  it('plans the same residents twice', () => {
    // Two clients plan from the seed alone. If they differ, players side by side see different Yeti.
    const again = planResidents(data, new HeightSampler(data))
    expect(again.yeti && [again.yeti.x, again.yeti.z]).toEqual(plans.yeti && [plans.yeti.x, plans.yeti.z])
    expect(again.yetiPlan.groups[0].stops).toEqual(plans.yetiPlan.groups[0].stops)
    expect(again.bearPlan.groups.map(g => g.stops)).toEqual(plans.bearPlan.groups.map(g => g.stops))
  })

  // Use the whole camp. Some seats have no clear route in a given direction.
  function seatedFamily() {
    const family = new Residents(plans, sampler, data.size)
    const group = plans.yetiPlan.groups[0], rest = plans.campRest!
    const start = group.cycle + (rest.arrive + rest.leave) / 2 - group.phase
    for (const one of family.yeti) family.advance(one, start, start, [], [])
    return { family, start }
  }

  it.each(['a circling car', 'two cars 25 seconds apart'])('settles smoothly after stepping aside for %s', traffic => {
    const { family, start } = seatedFamily()
    const ids = traffic === 'a circling car' ? [1] : [1, 2]
    const dt = 1 / 60, drive = 42
    const returned: number[] = [], firstTrips: string[] = []
    for (const one of family.yeti) {
      const { x, y, z } = one.pose
      const cars = ids.map(id => ({ id: 2 * one.index + id, x, y, z }))
      let largest = 0, finish = drive, end: number | undefined
      for (let frame = 0; frame * dt < finish; frame++) {
        const t = frame * dt, now = start + t
        if (cars.length === 1) {
          const angle = t * 8 / 5.5
          cars[0].x = x + 5.5 * Math.cos(angle)
          cars[0].z = z + 5.5 * Math.sin(angle)
        } else {
          // Pass on the camp's -approach side so seated Yetis step away toward the open +approach front
          // regardless of the camp's compass bearing.
          const a = plans.gathering?.approach ?? { x: 0, z: 1 }
          for (const [i, car] of cars.entries()) {
            const along = 12 * (t - 3 - i * 25)
            car.x = x + along * a.z - 4 * a.x
            car.z = z - along * a.x - 4 * a.z
          }
        }
        const before = one.pose.rest, vehicles = t < drive ? cars : []
        family.watch(vehicles, now, dt)
        family.advance(one, now, now, vehicles, vehicles)
        largest = Math.max(largest, Math.abs(one.pose.rest - before))
        // A late first step can still be on the way home when the driver leaves.
        if (t < drive && one.trip && !one.trip.gaze) {
          if (end === undefined) firstTrips.push(`${one.index} at ${(one.trip.start - start).toFixed(2)} to ${(one.trip.end - start).toFixed(2)} s`)
          end = one.trip.end
          finish = Math.max(finish, end - start + 2)
        }
      }
      expect(largest, `Yeti ${one.index} snapped into or out of its seat`).toBeLessThan(.05)
      if (end === undefined) continue
      expect(one.tripEnd, `Yeti ${one.index} finished its last step aside`).toBe(end)
      returned.push(one.index)
    }
    console.info('Yeti steps aside', { traffic, count: returned.length, firstTrips })
    expect(returned.length, 'a Yeti stepped aside and returned').toBeGreaterThan(0)
    family.dispose()
  })

  it.each([.2, .8, 1.4])('keeps the return pose when the room announces another trip %s seconds into a sit', delay => {
    const { family, start } = seatedFamily()
    const sent: CreatureEvent[] = []
    setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => sent.push(e) })
    const accepted: number[] = [], alternate: number[] = []
    for (const one of family.yeti) {
      const { x, z } = one.pose
      // Only a proposal that the room can relay can interrupt the return.
      for (let i = 0; !sent.length && i < 12; i++) {
        const angle = i * Math.PI / 6
        proposeCreatureTrip(one.plan, one.planKey, one.group, one.index, CREATURE_ASIDE, start,
          x + 5 * Math.cos(angle), z + 5 * Math.sin(angle), 2)
        if (i && sent.length) alternate.push(one.index)
      }
      const next = sent.pop()
      if (!next) continue
      one.tripEnd = next.start - delay
      const t = next.start - 1 / 60
      family.advance(one, t, t, [], [])
      const sitting = one.pose.rest
      expect(sitting).toBeGreaterThan(0)
      expect(sitting).toBeLessThan(1)
      receiveCreatureEvent(next)
      family.advance(one, t, t, [], [])
      expect(one.trip?.start).toBe(next.start)
      expect(one.pose.rest).toBeCloseTo(sitting)
      family.advance(one, next.start, next.start, [], [])
      expect(one.visiting).toBeGreaterThanOrEqual(0)
      expect(Math.abs(one.pose.rest - sitting)).toBeLessThan(.05)
      accepted.push(one.index)
    }
    console.info('Yeti room trips', { delay, count: accepted.length, accepted, alternate })
    expect(accepted.length, 'a Yeti took the next step aside').toBeGreaterThan(0)
    family.dispose()
  })

  it('a vehicle driven at each of them never makes one hurry, bolt or leave its ground', () => {
    const everyone = new Residents(plans, sampler, data.size)
    expect(everyone.all.length).toBeGreaterThan(YETI_WALKERS)
    let asides = 0, charges = 0
    for (const target of everyone.all) {
      const pace = ownPace(target)
      const herd = target.plan.groups[target.group]
      // A step aside is its few paces, plus the room it needs to turn round at the far end (it
      // walks an arc, it does not spin), plus the half metre its target is rounded and routed by.
      const { spec } = target.member
      const stepAside = ASIDE_WALK + ASIDE_WALK_PER_SCALE * spec.scale + 2 * spec.species.turnRadius * spec.scale + .5
      // Eight charges spread over the round catch it standing, walking, arriving and setting off.
      for (let k = 0; k < 8; k++) {
        // A fresh set each time: no trip or cool-down carries over from the last charge.
        const residents = new Residents(plans, sampler, data.size)
        const one = residents.all[everyone.all.indexOf(target)]
        const group = residents.all.filter(r => r.plan === one.plan && r.group === one.group)
        const alone = newCreaturePose(one.member.spec.species.legs.length)
        const from = BASE + herd.cycle * (k + .37) / 8
        creaturePose(one.plan, one.group, one.index, from, one.ground, alone)
        // Start a run-up away on a bearing that changes with each charge, and steer at the animal
        // until the vehicle has gone through it, then carry on straight.
        const bearing = k * 2.399 + target.index
        const car: WorldPerson = { id: 7, x: alone.x + Math.cos(bearing) * RUN_UP, y: 0, z: alone.z + Math.sin(bearing) * RUN_UP }
        const vehicles = [car]
        let hx = -Math.cos(bearing), hz = -Math.sin(bearing), through = false
        let px = NaN, pz = NaN, py = NaN, lastSit = NaN
        charges++
        for (let t = 0; t < 24; t += STEP) {
          const shown = from + t
          residents.watch(vehicles, shown, STEP)
          for (const each of group) residents.advance(each, shown, shown, [], vehicles)
          const { pose } = one
          expect(Number.isFinite(pose.x + pose.y + pose.z + pose.hx + pose.hz), 'a finite pose').toBe(true)
          // An elder sits to graze or rest. Dropping either weight in one
          // frame used to throw the whole body up when a vehicle passed.
          if (one.kind === 'yeti') {
            const sit = Math.max(pose.graze, pose.rest)
            if (Math.abs(sit - lastSit) > .5) throw Error(`Yeti ${one.index} snapped out of or into a sit at ${shown}`)
            lastSit = sit
          }
          if (one.trip) asides++
          const y = one.ground(pose.x, pose.z)
          if (Number.isFinite(px)) {
            const moved = apart(px, pz, pose.x, pose.z)
            const label = `${one.kind} ${one.group}/${one.index}, charge ${k}, ${t.toFixed(1)} s`
            // Never faster than it walks its own round, charged or not.
            expect(moved / STEP, `${label}: speed`).toBeLessThanOrEqual(pace * 1.05 + .05)
            // Never down a drop or up a wall.
            expect(Math.abs(y - py), `${label}: ground`).toBeLessThanOrEqual(STEEPEST * moved + .08)
          }
          px = pose.x; pz = pose.z; py = y
          // Never further from where it would have been than a step aside takes it.
          creaturePose(one.plan, one.group, one.index, shown, one.ground, alone)
          expect(apart(alone.x, alone.z, pose.x, pose.z), `${one.kind} ${one.group}/${one.index}, charge ${k}: strayed`).toBeLessThanOrEqual(stepAside)
          // Never onto a road, the pad or anything built, which its round keeps clear of.
          if (one.trip) expect(survey.free(pose.x, pose.z, 0), `${one.kind} ${one.group}/${one.index}, charge ${k}: stepped onto a road or a building`).toBe(true)

          const dx = wrapDelta(car.x, pose.x, data.size), dz = wrapDelta(car.z, pose.z, data.size)
          const gap = Math.hypot(dx, dz)
          if (gap < 1.5) through = true
          if (!through && gap > .01) { hx = dx / gap; hz = dz / gap }
          car.x += hx * CHARGE * STEP; car.z += hz * CHARGE * STEP
        }
        expect(through, 'the vehicle reached the animal').toBe(true)
        expect(residents.speedOf(car.id)).toBeGreaterThan(ASIDE_SPEED)
      }
    }
    expect(charges).toBe(everyone.all.length * 8)
    // The charge is close and fast enough to be noticed: somebody standing made room at least once.
    expect(ASIDE_NEAR).toBeGreaterThan(1.5)
    expect(asides, 'a standing animal stepped aside at least once').toBeGreaterThan(0)
  })

  it('nobody walks through a member of their own family', () => {
    // Ten in a file found this: followers walked the leader's line through whoever stood on it,
    // for a second or two at a time, fourteen times in one round. Bodies are the planner's own
    // boxes (plan.ts, bodiesOverlap), a little inside each animal's clearance.
    for (const home of [plans.yeti, ...plans.bears]) {
      if (!home) continue
      const { group } = home, plan = { groups: [group] }
      const ground = (x: number, z: number) => Math.max(sampler.heightAt(x, z), 0)
      const poses = group.members.map(member => newCreaturePose(member.spec.species.legs.length))
      const reach = group.members.map(member => member.spec.species.radius * member.spec.scale * .85)
      const through = new Map<string, number>()
      for (let t = 0; t < group.cycle; t += STEP) {
        for (let m = 0; m < poses.length; m++) creaturePose(plan, 0, m, BASE + t, ground, poses[m])
        for (let m = 1; m < poses.length; m++) for (let j = 0; j < m; j++) {
          const a = poses[m], b = poses[j]
          if (bodiesOverlap(a.x, a.z, a.hx, a.hz, reach[m], b.x, b.z, b.hx, b.hz, reach[j])) through.set(`${m} through ${j}`, (through.get(`${m} through ${j}`) ?? 0) + STEP)
        }
      }
      expect([...through].map(([pair, seconds]) => `${pair} for ${seconds.toFixed(1)} s`), `${home.kind} family of ${group.members.length}`).toEqual([])
    }
  })

  it('has no gait faster than a walk to flee with', () => {
    // An adult's fast gait is its walk. The young toddle to keep up with the file, no faster than
    // the grown-up ahead of them travels: nobody in a family outruns its leader's walk.
    for (const home of [plans.yeti, ...plans.bears]) {
      if (!home) continue
      const lead = home.group.members.find(m => m.legs.some(l => !l.still))!
      // A turn's path length counts heading samples, not metres walked.
      const leadPace = Math.max(...lead.legs.filter(l => !l.still).map(leg => leg.speed))
      for (const member of home.group.members) {
        for (const leg of member.legs) if (!leg.still) expect(leg.speed).toBeLessThanOrEqual(leadPace * 1.25 + .05)
      }
    }
  })
})
