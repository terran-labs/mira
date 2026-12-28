import { beforeAll, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { CREATURE_PLANS, CREATURE_VISIT, toQuarters } from '../../shared/creatureEvents'
import { creatureTrip } from '../../src/world/creatures/events'
import { drain } from '../../src/core/sliced'
import { effectiveDayLength } from '../../src/world/sky/dayCycle'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { Arrival } from '../../src/world/creatures/arrival'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planIce } from '../../src/world/creatures/iceFauna/plan'
import { foxAt, newBody, newFoxPose, newPenguinPose, newSealPose, penguinAt, sealAt } from '../../src/world/creatures/iceFauna/pose'
import { bodiesOverlap, planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { advanceVisit, visitSteps, visitPose, type CreatureVisit } from '../../src/world/creatures/visit'
import { evaluateRiverOtterPose, newAquaticPose, OTTERS, resolveFreshwaterHabitat } from '../../src/world/creatures/worldFauna/lakeHabitat'
import { beaverSteps, besideDeer, besideOtters } from '../../src/world/creatures/worldFauna/lakeTraffic'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_BANK_BEAVER, swimHome, swimmingBeaverGroup } from '../../src/world/creatures/worldFauna/speciesSmall'
import { deerWorld } from './deerWorld'
import { sharedTerrain } from './sharedTerrain'

const epoch = 1_800_000_000
type Centre = { x: number; z: number }
const squared = (a: Centre, b: Centre) => (a.x-b.x)**2 + (a.z-b.z)**2

const iceSeeds = [526290, 31871, 42] // A narrow loop once left world 42 without foxes.
const lakeSeeds = [373048, 31871]
const iceSettings = settingsForRecipe(planetById('ice')!)

// A cold cavern build can take longer than the entire day. Fill the terrain cache
// here so the day still has ten seconds for planning, visits and every body check.
beforeAll(() => {
  for (const seed of iceSeeds) sharedTerrain(seed, iceSettings)
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  for (const seed of lakeSeeds) sharedTerrain(seed, settings)
}, 120_000)

function onIce(seed: number) {
  const data = sharedTerrain(seed, iceSettings)
  const sampler = new HeightSampler(data), ice = iceWorldOf(data, sampler, 0)
  const { files, foxes, seals } = planIce(ice, [], new Arrival(data, sampler))
  const birds = files.flatMap(file => file.members.map((_, m) => ({ file, m, body: newBody(), pose: newPenguinPose() })))
  const pair = foxes.flatMap(round => ([0, 1] as const).map(i => ({ round, i, body: newBody(), pose: newFoxPose() })))
  const seal = newBody(), pose = newSealPose()
  expect(birds.length).toBeGreaterThan(1)
  expect(pair.length).toBe(2)
  const end = epoch + effectiveDayLength(-1, 'ice')
  for (let t = epoch; t < end; t += .25) {
    for (const b of birds) penguinAt(b.file, b.m, ice, t, b.body, b.pose)
    for (const f of pair) foxAt(f.round, files[f.round.file], f.i, ice, t, f.body, f.pose)
    // Solid torsos only. A pair of bills can touch as the birds bow.
    for (let i = 0; i < birds.length; i++) {
      const a = birds[i]
      for (let j = 0; j < i; j++) {
        const b = birds[j], room = .31 + .15 * (a.pose.prone + b.pose.prone)
        if (squared(a.body, b.body) < room*room) throw Error(`Penguins ${i} and ${j} cross at ${t} on ${seed}`)
      }
      for (const f of pair) if (squared(a.body, f.body) < .4**2) throw Error(`Fox in file at ${t} on ${seed}`)
    }
    if (squared(pair[0].body, pair[1].body) < .45**2) throw Error(`Foxes cross at ${t} on ${seed}`)
    for (const [i, s] of seals.entries()) {
      sealAt(s, i, ice, t, seal, pose)
      for (const f of pair) if (squared(seal, f.body) < .65**2) throw Error(`Fox in seal at ${t} on ${seed}`)
    }
  }
}

async function atLake(seed: number) {
  const { ground, water, world, frame, size, lake, open } = await deerWorld(seed)
  const plan = planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)]), herd = plan.groups[0]
  const spec = homeIn(frame, SIERRA_BANK_BEAVER)
  const bank = drain(beaverSteps(world, spec, drain(besideDeer(herd, spec, size))))
  herd.tripNeighbours = bank.group
  const lane = swimHome(ground, frame, water)!
  const habitat = resolveFreshwaterHabitat(ground, frame, lane, lake)
  const cove = drain(beaverSteps({ ...world, clear: open }, swimmingBeaverGroup(lane), besideOtters(habitat, size)))
  const beavers = { groups: [bank.group, cove.group] }
  const bankPose = newCreaturePose(4), swim = newCreaturePose(0), otter = newAquaticPose(), surface = () => water
  const bodies = herd.members.map(() => newCreaturePose(4))
  const radius = herd.members.map(({ spec }) => .8 * spec.species.radius * spec.scale)
  const seat = { x: 0, z: 0, hx: 1, hz: 0 }
  let trip: CreatureVisit | undefined, visits = 0
  const end = epoch + effectiveDayLength(-1, 'alpine')
  function check(t: number) {
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i]
      if (squared(a, bankPose) < (radius[i] + .25)**2) throw Error(`Deer ${i} in beaver at ${t} on ${seed}`)
      for (let j = 0; j < i; j++) {
        const b = bodies[j]
        if (bodiesOverlap(a.x,a.z,a.hx,a.hz,radius[i], b.x,b.z,b.hx,b.hz,radius[j])) {
          throw Error(`Deer ${i} and ${j} cross at ${t} on ${seed}`)
        }
      }
    }
  }
  for (let t = epoch; t < end; t += .25) {
    creaturePose(beavers, 0, 0, t, ground, bankPose)
    creaturePose(beavers, 1, 0, t, surface, swim)
    for (const { phase, scale } of OTTERS) {
      evaluateRiverOtterPose(habitat.otterHome!, habitat.otterLog, ground, surface, t, phase, scale, undefined, otter)
      if (squared(swim, otter) + (swim.y-otter.y)**2 < .35**2) throw Error(`Beaver in otter at ${t} on ${seed}`)
    }
    for (let j = 0; j < bodies.length; j++) creaturePose(plan, 0, j, t, ground, bodies[j])
    check(t)
    // Park beyond another deer. A visit may stop short or wait for a
    // better angle, but may never end inside the buck or cut across him.
    if (trip && t >= trip.end) trip = undefined
    if (!trip && t % 2 === 0) {
      const spare = creatureStanding(plan, 0, 1, t, seat) - 3
      if (spare > 9) {
        const angle = t % 8 === 0 ? Math.atan2(bodies[2].z-seat.z, bodies[2].x-seat.x) : t
        const search = visitSteps(herd, 1, { ...seat }, t, seat.x + 8*Math.cos(angle), seat.z + 8*Math.sin(angle), spare)
        let choice = advanceVisit(search)
        while (!choice.done) choice = advanceVisit(search)
        trip = choice.value
        if (trip) {
          visits++
          // A late visitor knows only the agreed stop and clock. The
          // same hooves must take the same way out and back.
          const replay = creatureTrip(plan, { plan: CREATURE_PLANS.sierraDeer, group: 0, member: 1,
            kind: CREATURE_VISIT, who: 1, start: t, end: trip.end, x: toQuarters(trip.far.x), z: toQuarters(trip.far.z) })
          expect(replay).toEqual(trip)
        }
      }
    }
    if (trip) { visitPose(herd, trip, t, ground, bodies[1]); check(t) }
  }
  expect(visits, `the fawn can still visit on ${seed}`).toBeGreaterThan(0)
}

it.each(iceSeeds)(
  'keeps solid bodies apart for a whole day on the ice of world %i', seed => { onIce(seed) }, 10_000)

it.each(lakeSeeds)('keeps solid bodies apart for a whole day at the lake of world %i, including visits to parked cars',
  seed => atLake(seed), 10_000)
