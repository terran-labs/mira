/**
 * Mountain goats (#820). What a player would see as a bug: a herd grazing in a valley meadow, a goat
 * floating, sunk in the rock or stretched off its hooves on a steep slope, one that jumps from place to place, a band standing in
 * a lake or on a road, two players seeing the same goat in different places, goats that vanish
 * as you drive over the edge of the map, or a goat that bolts from a vehicle, is driven through by one,
 * shoves it off a ledge, or does not come down where it stood.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { buildCanopy } from '../../src/vehicles/buggygen/parts/canopy'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Tank } from '../../src/vehicles/Tank'
import { harness } from '../vehicles2/harness'
import {
  CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_SCALE_MAX, GOATS_PER_BAND, GOAT_BANDS_MAX,
  creatureTripFits, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { faunaShield, goatAhead, goatBands, goatHeed, goatLinger, goatPace, goatScurry, goatsDrawn } from '../../shared/faunaParams'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { creatureTrip, planHold, receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { creatureStep, heedVehicle, NEAR, type Passing } from '../../src/world/creatures/makeWay'
import { creatureHip, creaturePose, creatureStanding, legReach, newCreaturePose, REACH, seatOnPath, type CreatureGround, type CreaturePose } from '../../src/world/creatures/pose'
import type { CreatureGroup, CreatureMember, CreaturePlan } from '../../src/world/creatures/plan'
import { MEET_LATER, MEET_LEAST, MEET_LENS, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { applyFieldLift, BODY, comerOf, newFieldLift, stayPut, stepFieldLift, type Comer } from '../../src/world/creatures/fieldLift'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { planVisit, visitPose, type CreatureVisit } from '../../src/world/creatures/visit'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { createMountainGoats } from '../../src/world/creatures/worldFauna/goats'
import { goatSkeleton, limits } from '../../src/world/creatures/worldFauna/goatSkeleton'
import { GOAT_LOWEST, GOAT_SPACING, MOUNTAIN_GOAT, crownOf, planGoats, type GoatLedge } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { onZorbPulse } from '../../src/vehicles/zorb'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { ZONE_BANDS } from '../../src/world/terrain/elevationZones'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { TREE_STRIDE, forestOccupancy, plannedTrees } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { CREATURE_SOUND_HOOVES, onCreatureSound } from '../../src/world/creatureSounds'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

const TUNING = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }

function world(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data), trees = forestOccupancy(data)
  return { data, sampler, ground: (x: number, z: number) => sampler.heightAt(x, z), clear: (x: number, z: number, r: number) => !trees.overlaps(x, z, r) }
}

/** A brush, metres: her outline is a box round coat and horns, and this far into it a vehicle touches loose hair at most. */
const BRUSH = .1
/** A vehicle's half width and length, and how far it reaches under and over its middle: a Buggy, and one as long and as tall as a Cyber Leviathan. */
interface Size { beam: number; long: number; under: number; top: number }
const BUGGY: Size = { beam: 1.345, long: 2.1, under: .69, top: 1.1 }, LEVIATHAN: Size = { beam: 1.41, long: 3.3, under: 1.2, top: 1.9 }
/**
 * How far up in one metre is a face, metres: that is where a vehicle stops. Of 3,270 drives of a real Buggy and a real Leviathan at full throttle, at 10 to 30 m/s
 * and with the game's own physics, at every such face below these goats' stands on nine hillsides, 542 got up it and 78 came as far as the goat.
 * Of those 78, 56 drove into it: they come over the edge in the air or on end, and the lift reckons with a car that stands level. This test does not cover them.
 */
const FACE = 1.2
/** One standing on the ground at a place, pointing some way: on all four corners, as steep as that is. */
function parkedOn(ground: CreatureGround, x: number, z: number, hx: number, hz: number, size: Size) {
  const at = (on: number, out: number) => ground(x + on * hx - out * hz, z + on * hz + out * hx), l = .7 * size.long, b = .8 * size.beam
  const [a, c, d, e] = [at(l, b), at(l, -b), at(-l, b), at(-l, -b)], climbs = (a + c - d - e) / (4 * l), leans = (a + d - c - e) / (4 * b)
  const f = new THREE.Vector3(hx, climbs, hz).normalize(), side = new THREE.Vector3(-hz, leans, hx), up = new THREE.Vector3().crossVectors(side, f).normalize(), r = new THREE.Vector3().crossVectors(f, up)
  return { at: new THREE.Vector3(x, (a + c + d + e) / 4, z).addScaledVector(up, size.under), f, up, r, steep: Math.max(Math.abs(climbs), Math.abs(leans)), size }
}
/** Once stopped, the field can read the hull in play. Give it the same tilted box
 * the crossing check uses, including the offset from the axle to the roof. */
function stoppedHull(world: RAPIER.World, { at, f, up, r, size }: ReturnType<typeof parkedOn>) {
  const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(r, up, f.clone().negate()))
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(at.x, at.y, at.z).setRotation(rotation))
  const { beam, long, top, under } = size
  world.createCollider(RAPIER.ColliderDesc.cuboid(beam, (top + under) / 2, long).setTranslation(0, (top - under) / 2, 0), body)
  return body
}
// On a tilted roof the lowest hoof is downhill. Extending its height across
// the full width of the coat puts imaginary legs inside the uphill edge.
// Sample the four joint chains and the middle of every bone instead.
function legSamples(member: CreatureMember) {
  const root = new THREE.Group()
  root.scale.setScalar(member.spec.scale)
  const { trunk, limbs } = goatSkeleton(root, member.spec.species.legs, trunkHeight(member), { hump: .1, head: 1 })
  const rig = { root, trunk, legs: limbs, fold: limits.fold, tread: level }
  const p = new THREE.Vector3(), previous = new THREE.Vector3()
  return (pose: CreaturePose, points: number[][]) => {
    applyCreaturePose(rig, member, pose)
    applyCreatureLegs(rig, member, pose)
    root.updateMatrixWorld(true)
    for (const leg of limbs) for (const joint of [leg.upper, leg.lower, leg.cannon, leg.foot]) {
      p.setFromMatrixPosition(joint.matrixWorld)
      points.push(p.toArray())
      if (joint !== leg.upper) points.push(previous.lerp(p, .5).toArray())
      previous.copy(p)
    }
  }
}
/** How far a goat is inside a vehicle, metres: any of it from its hooves up to its back, by the shortest way out. Less than nothing when it is clear. */
function inside(goat: CreaturePose, scale: number, { at, f, up, r, size }: ReturnType<typeof parkedOn>, legs?: ReturnType<typeof legSamples>): number {
  const { ahead, behind, side } = BODY, p = new THREE.Vector3()
  let deepest = -Infinity
  const low = Math.min(...goat.feet.map(foot => foot.y)), points = goat.feet.map(({ x, y, z }) => [x, y, z])
  legs?.(goat, points)
  for (const on of [ahead, .4, 0, -.4, -behind]) for (const out of [-side, side]) for (const high of [0, .4, .8]) {
    const end = Math.abs(on) > .5
    if (legs && !end && !high) continue
    points.push([goat.x + scale * (on * goat.hx - out * goat.hz), (end ? goat.y + .5 * scale : low) + high * scale * (end ? .5 : 1), goat.z + scale * (on * goat.hz + out * goat.hx)])
  }
  for (const [x, y, z] of points) {
    p.set(x, y, z).sub(at)
    deepest = Math.max(deepest, Math.min(size.long - Math.abs(p.dot(f)), size.beam - Math.abs(p.dot(r)), size.top - p.dot(up), p.dot(up) + size.under))
  }
  return deepest
}

// Public Alpine for the kid's visit, then several carved shelves and the meadow where the owner met a herd.
const SEEDS = [373048, 2024, 349433]
const worlds = new Map<number, ReturnType<typeof world>>()
beforeAll(initPhysics)
beforeAll(() => { for (const seed of SEEDS) worlds.set(seed, world(seed)) }, 120_000)
afterEach(() => {
  setCreatureRoom(undefined); resetCreatureEvents(); setWorldVehicles(() => []); setVehicleDeflector(() => false); setDayClock(() => Date.now() / 1000)
  goatBands.value = goatBands.def.default; goatsDrawn.value = goatsDrawn.def.default; faunaShield.value = faunaShield.def.default
})

// The underside of the barrel (mountainGoat.ts), as points carried by the trunk like a hip. The trunk
// turns about the mean height of its hips, so each point has a twin as far above that as it is below.
const PIVOT = MOUNTAIN_GOAT.legs.reduce((sum, leg) => sum + leg.hipY, 0) / MOUNTAIN_GOAT.legs.length
const UNDER = [-.3, 0, .3].flatMap(hipX => [{ hipX, hipY: .47, hipZ: 0 }, { hipX, hipY: .56, hipZ: .14 }, { hipX, hipY: .56, hipZ: -.14 }])
const BELLY = [...UNDER, ...UNDER.map(at => ({ ...at, hipY: 2 * PIVOT - at.hipY }))]

/** The member with those points for hips, so `creatureHip` says where each is. */
const bellyOf = ({ ...member }: CreaturePlan['groups'][number]['members'][number]) => {
  const { species } = member.spec
  return { ...member, spec: { ...member.spec, species: { ...species, legs: BELLY.map(at => ({ ...species.legs[0], ...at })) } } }
}

const FRAME = 1 / 30
/** The coat hangs further than this below the barrel, even a kid's, metres. What shows is a belly deeper in the rock. */
const SUNK = .03
const PLAN = CREATURE_PLANS.alpineGoats
const spot = { x: 0, z: 0, hx: 1, hz: 0 }

/** How fast a member's bounds carry it at room time `t`, on its round or a trip; 0 when it is not bounding. */
function bounding(band: CreatureGroup, m: number, t: number, trip?: CreatureVisit): number {
  const leg = creatureStep(band, m, trip, t, spot)?.leg
  return leg?.gait.bound && !leg.still ? leg.speed : 0
}

/** Follow one goat's body and hooves frame by frame. Returns how far it went. */
function follow(member: CreatureMember, ground: CreatureGround, from: number, to: number, label: string,
  pose: (t: number, out: CreaturePose) => void, leaps: (t: number) => number, look?: (at: CreaturePose, t: number) => void): number {
  const { scale, species } = member.spec, hip = { x: 0, y: 0, z: 0 }
  const belly = bellyOf(member)
  let now = newCreaturePose(4), old = newCreaturePose(4), walked = 0, carried = 0
  const { stride, bound, speed: fast } = species.fast
  for (let frame = 0; from + frame * FRAME < to; frame++) {
    const t = from + frame * FRAME
    pose(t, now)
    const at = `${label} at ${(t - from).toFixed(2)} s, ${now.x.toFixed(1)},${now.z.toFixed(1)}`
    if (!Number.isFinite(now.x + now.y + now.z + now.yaw + now.pitch + now.roll)) throw Error(`Non-finite body, ${at}`)
    look?.(now, t)
    if (now.speed > 1.1 * fast * scale) throw Error(`${now.speed.toFixed(2)} m/s is faster than it goes, ${at}`)
    // In the air a bound gets ahead of its pace, and on the ground gives it back: how far ahead it is now.
    const leap = leaps(t)
    const ahead = leap && bound ? bound.surge * stride * scale * now.speed / leap * Math.sin(2 * Math.PI * (now.stride - bound.at - bound.span / 2)) / (2 * Math.PI) : 0
    if (frame) {
      const moved = Math.hypot(now.x - old.x, now.z - old.z)
      walked += moved
      // A body goes at the speed it says, to the millimetre, but for exactly what a bound adds.
      const most = Math.max(now.speed, old.speed) * FRAME * 1.02 + Math.abs(ahead - carried) + 1e-3 * scale
      if (moved > most) throw Error(`Jumped ${moved.toFixed(4)} m where ${most.toFixed(4)} is its pace, ${at}`)
    }
    for (const [i, foot] of now.feet.entries()) {
      const prior = old.feet[i], under = ground(foot.x, foot.z)
      if (!Number.isFinite(foot.x + foot.y + foot.z)) throw Error(`Non-finite hoof, ${at}`)
      if (foot.y < under - 1e-6) throw Error(`Hoof in the rock, ${at}`)
      if (foot.stance && foot.y - under > 1e-6) throw Error(`Planted hoof on air, ${at}`)
      if (frame) {
        const went = Math.hypot(foot.x - prior.x, foot.z - prior.z)
        // A step shorter than a millionth of a metre is no step at all to `walkPose`.
        if (foot.stance && prior.stance && went > 1e-6 && went < .02 * scale) throw Error(`Planted hoof slid ${went} m, ${at}`)
        if (went > .5 * scale) throw Error(`Hoof teleported ${went} m, ${at}`)
      }
      creatureHip(now, member, i, hip)
      const reach = Math.hypot(hip.x - foot.x, hip.y - foot.y - species.legs[i].ankle * scale, hip.z - foot.z)
      if (reach > legReach(species.legs[i]) * scale * (REACH + .001)) throw Error(`Leg ${i} overstretched, ${at}`)
    }
    for (let i = 0; i < UNDER.length; i++) {
      creatureHip(now, belly, i, hip)
      if (hip.y < ground(hip.x, hip.z) - SUNK) throw Error(`Belly in the rock, ${at}`)
    }
    const swap = old; old = now; now = swap; carried = ahead
  }
  return walked
}

/**
 * One goat through one drive, as the fauna plays it: it looks up a few times a second, and a stand
 * begins on the next half second. Returns the trips it made.
 */
function drivenPast(plan: CreaturePlan, g: number, m: number, ground: CreatureGround, vehicles: (t: number) => Passing[], from: number, to: number,
  label: string, look: (at: CreaturePose, t: number, trip?: CreatureVisit, pending?: CreatureVisit) => void) {
  const band = plan.groups[g], made: CreatureVisit[] = []
  let trip: CreatureVisit | undefined, pending: CreatureVisit | undefined, think = from
  follow(band.members[m], ground, from, to, label, (t, out) => {
    if (pending && t >= pending.start) { trip = pending; pending = undefined; made.push(trip) }
    if (trip && t >= trip.end) trip = undefined
    creaturePose(plan, g, m, t, ground, out)
    if (trip) visitPose(band, trip, t, ground, out)
    if (pending || t < think) return
    think = t + .2
    for (const [i, p] of vehicles(t).entries()) {
      const gone = heedVehicle(band, m, trip, t, p, goatHeed.def.default)
      if (gone === undefined) continue
      pending = planHold(plan, PLAN, g, m, Math.ceil(t * 2) / 2 + .5, gone, 7 + i, trip)
      if (!pending) think = t + 1
      break
    }
  }, t => bounding(band, m, t, trip && t < trip.end ? trip : undefined), (at, t) => look(at, t, trip, pending))
  return made
}

describe.each(SEEDS)('mountain goats on Alpine seed %i', seed => {
  it('live high on the mountain, never in a valley, and never two bands in sight at once', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { homes, plan, sight } = planGoats(data, sampler, TUNING, clear)
    expect(homes.length, 'somebody lives here').toBeGreaterThan(0)
    expect(plan.groups.length).toBe(homes.length)
    // The room refuses any animal outside the declared shape.
    const shape = CREATURE_PLAN_SHAPES[CREATURE_PLANS.alpineGoats]
    expect(homes.length).toBeLessThanOrEqual(shape.length)
    for (const [g, band] of plan.groups.entries()) {
      expect(band.members.length).toBe(shape[g])
      for (const m of band.members) expect(m.spec.scale).toBeLessThanOrEqual(CREATURE_SCALE_MAX)
    }
    const { summitHeight } = data.layout, high = ZONE_BANDS.treeLimit * summitHeight
    // Wherever a round takes anybody, not only where it stops.
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) for (const leg of member.legs) {
      const { x, z, n } = leg.path
      for (let i = 0; i < n; i++) if (ground(x[i], z[i]) < GOAT_LOWEST * summitHeight - 1) throw Error(`Band ${g} member ${m} is down at ${ground(x[i], z[i]).toFixed(1)} m`)
    }
    expect(homes.filter(home => ground(home.x, home.z) > high).length, 'bands above the trees').toBeGreaterThanOrEqual(homes.length / 2)
    for (let a = 0; a < homes.length; a++) for (let b = 0; b < a; b++) {
      const apart = wrapDistance(homes[a].x, homes[a].z, homes[b].x, homes[b].z, data.size)
      expect(apart).toBeGreaterThanOrEqual(GOAT_SPACING)
      // One set of bodies serves both: from where one is nearer, the other is too far off to be drawn.
      for (const band of [a, b]) expect(sight[band] + homes[band].radius).toBeLessThanOrEqual(apart / 2)
    }
  })

  it('have open sky over their whole round, so nobody is lifted into a tree', () => {
    const { data, sampler, clear } = worlds.get(seed)!, trees = plannedTrees(data)
    for (const [g, band] of planGoats(data, sampler, TUNING, clear).plan.groups.entries()) {
      const home = band.stops[0], near: number[] = []
      for (let i = 0; i < trees.length; i += TREE_STRIDE) if (crownOf(trees[i + 4]) && wrapDistance(home.x, home.z, trees[i], trees[i + 2], data.size) < 200) near.push(i)
      for (const [m, member] of band.members.entries()) for (const { path: { x, z, n } } of member.legs) for (let k = 0; k < n; k++) for (const i of near) {
        const off = wrapDistance(x[k], z[k], trees[i], trees[i + 2], data.size) - crownOf(trees[i + 4]) * trees[i + 3]
        if (off < 0) throw Error(`Band ${g} member ${m} is ${-off.toFixed(1)} m inside a tree's crown`)
      }
    }
  })

  it('walk their whole round on planted hooves, never sliding, sinking, stretching or jumping', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear)
    const lakes = freshwaterLakesOf(data), start = 1_800_000_000
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) {
      const walked = follow(member, ground, start, start + band.cycle, `band ${g} member ${m}`,
        (t, out) => creaturePose(plan, g, m, t, ground, out), t => bounding(band, m, t), at => {
          for (const l of lakes) if (wrapDistance(at.x, at.z, l.x, l.z, data.size) < l.radius && ground(at.x, at.z) < l.elevation) throw Error(`In a lake, band ${g} member ${m}`)
        })
      expect(walked, `band ${g} member ${m} goes somewhere`).toBeGreaterThan(20)
    }
  }, 60_000)

  it('stay where they are for a vehicle whatever they are doing, and neither set off nor bound while it is near', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), pose = newCreaturePose(4), epoch = 1_800_000_000
    const doing = { standing: 0, walking: 0, bounding: 0 }
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) for (let k = 0; k < 6; k++) {
      // Straight at where the goat would be if nobody came, whatever it would be doing there.
      const speed = [1, 2, 4, 8][(k + m) % 4], meet = epoch + band.cycle * (k + .29 * m + .11 * g) / 6, a = k * 2.4 + m
      creaturePose(plan, g, m, meet, ground, pose)
      const x = pose.x, z = pose.z, vx = Math.cos(a) * speed, vz = Math.sin(a) * speed
      const vehicle = (t: number): Passing => ({ x: x + vx * (t - meet), z: z + vz * (t - meet), vx, vz })
      const label = `band ${g} member ${m} drive ${k} at ${speed} m/s`, pace = 2 * Math.sqrt(member.spec.scale) * 1.001
      const from = meet - 55 / speed - 1, leg = creatureStep(band, m, undefined, meet - 2, spot)?.leg
      doing[!leg ? 'standing' : leg.gait.bound ? 'bounding' : 'walking']++
      let stood = false
      const made = drivenPast(plan, g, m, ground, t => [vehicle(t)], from, meet + 25 / speed + 2, label, (at, t, trip, pending) => {
        const p = vehicle(t), gap = Math.hypot(at.x - p.x, at.z - p.z)
        const halting = pending || (trip && creatureStep(band, m, trip, t, spot)?.leg === trip.halt?.leg)
        if (trip && !halting && at.speed > pace) throw Error(`Hurried at ${at.speed} m/s, ${label}`)
        // One already in the air pulls up. Nothing sets off.
        if (gap < NEAR && !halting && at.speed > .1 && bounding(band, m, t, trip)) throw Error(`Bounded ${gap.toFixed(1)} m from it, ${label}, ${(t - meet).toFixed(1)} s`)
        const step = creatureStep(band, m, trip, t, spot)
        // Its round takes it nowhere until the vehicle has gone. A slow walk home from where it stopped is no setting off.
        if (gap < NEAR && stood && step && !step.leg.still && step.leg.move > 0 && step.leg !== trip?.back) throw Error(`Set off ${gap.toFixed(1)} m from it, ${label}, ${(t - meet).toFixed(1)} s`)
        stood = !step
      })
      for (const { returned } of made) expect(Number.isFinite(returned.x + returned.z + returned.hx + returned.hz), `${label}, comes back to somewhere`).toBe(true)
      for (const { home, far } of made) expect(Math.hypot(far.x - home.x, far.z - home.z), `${label}, metres it went on the vehicle's account`).toBeLessThan(.3)
    }
    expect(Math.min(...Object.values(doing)), JSON.stringify(doing)).toBeGreaterThan(0)
  }, 60_000)

  it('are lifted over whatever drives past or after them, never driven through, and set down where they stood', ({ onTestFinished }) => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    onTestFinished(() => world.free())
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }, across = (a: number, b: number) => b - a
    let over = 0
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries())
      for (const size of [BUGGY, LEVIATHAN]) for (const speed of [1.6, 5, 10, 20]) for (const chasing of [false, true]) {
        let began = 1_800_000_000
        while (creatureStanding(plan, g, m, began, seat) < 16) began += 1
        const { scale } = member.spec, { x: homeX, z: homeZ } = seat, offset = (m - 1.5) * .5, far = 9 + 2 * speed, ride = newFieldLift(), pose = newCreaturePose(4)
        const label = `band ${g} goat ${m}, ${size.long} m long, ${chasing ? 'steered at it' : 'going past'} at ${speed} m/s`
        let chassis: RAPIER.RigidBody | undefined, legs: ReturnType<typeof legSamples> | undefined, worst = ''
        let heading = g + m * 2 + speed, was: Comer | undefined, deepest = -Infinity, high = 0, slid = 0, wall = 0, stopped = Infinity
        let x = homeX - Math.cos(heading) * far - Math.sin(heading) * offset, z = homeZ - Math.sin(heading) * far + Math.cos(heading) * offset, y = NaN
        for (let k = 0; k < (2 * far / speed + 8) / FRAME; k++) {
          // It stands there for as long as the drive lasts: it has been asked to.
          creaturePose(plan, g, m, began + Math.min(15, k * FRAME), ground, pose)
          const gx = homeX - x, gz = homeZ - z
          if (chasing && k < stopped && Math.hypot(gx, gz) > 2.5 && gx * Math.cos(heading) + gz * Math.sin(heading) > 0) {
            const turn = Math.atan2(Math.cos(heading) * gz - Math.sin(heading) * gx, Math.cos(heading) * gx + Math.sin(heading) * gz), most = Math.min(1.2, 8 / speed)
            heading += Math.max(-most, Math.min(most, turn / .2)) * FRAME
          }
          const hx = Math.cos(heading), hz = Math.sin(heading)
          // At a face it stops with its front wheels, for three seconds, and then it is gone.
          const front = .7 * size.long, along = (on: number) => ground(x + on * hx, z + on * hz)
          if (along(front + 1) - along(front) > FACE) stopped = Math.min(stopped, k)
          const moves = k < stopped ? speed : 0
          x += hx * moves * FRAME; z += hz * moves * FRAME
          const car = parkedOn(ground, x, z, hx, hz, size), vy = Number.isNaN(y) ? 0 : (car.at.y - y) / FRAME
          y = car.at.y
          if (k === stopped) {
            chassis = stoppedHull(world, car)
            if (car.steep > 0) legs = legSamples(member)
          }
          was = comerOf({ id: 7, x: car.at.x, y, z: car.at.z, vx: hx * moves, vy, vz: hz * moves, heading: Math.atan2(-hx, -hz), chassis, ...size }, was, FRAME)
          const gone = k > stopped + 3 / FRAME
          if (stepFieldLift(ride, pose, scale, goatAhead.def.default, gone ? [] : [was], FRAME, across, ground, s => dueAt(plan, g, m, began + Math.min(15, k * FRAME + s)))) applyFieldLift(ride, member, ground, pose, k * FRAME)
          slid = Math.max(slid, Math.hypot(pose.x - homeX, pose.z - homeZ))
          // No vehicle drives up a wall, nor is anybody's height over one that does to be believed until it is down again.
          if (gone) continue
          if (car.steep < .8) {
            const depth = inside(pose, scale, car, ride.lift > 0 ? legs : undefined)
            if (depth > deepest) {
              deepest = depth
              worst = `frame ${k}, stop ${stopped}, slope ${car.steep.toFixed(2)}, lift ${ride.lift.toFixed(2)} m to ${ride.to.toFixed(2)} m`
            }
          } else wall = k + 3 / FRAME
          if (k > wall) high = Math.max(high, ride.lift)
        }
        if (high > 1) over++
        expect.soft(deepest, `${label}, ${worst}, metres inside it`).toBeLessThan(BRUSH)
        expect.soft(slid, `${label}, metres from where it stood`).toBeLessThan(.02)
        expect.soft(ride.lift, `${label}, metres up in the air when it has long gone`).toBe(0)
        // On ground that leans, the upper end of its roof is that much higher.
        expect.soft(high, `${label}, metres up at the highest`).toBeLessThan(size.under + size.top + 2.2)
      }
    expect(over, 'goats driven over').toBeGreaterThan(40)
  }, 60_000)

  it('go on standing for a second vehicle that comes while they stand for the first', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), at = { x: 0, z: 0, hx: 1, hz: 0 }, epoch = 1_800_000_000
    let again = 0
    for (const [g, band] of plan.groups.entries()) for (const m of band.members.keys()) for (let t = epoch; t < epoch + band.cycle; t += 31) {
      if (creatureStanding(plan, g, m, t, at) < 0) continue
      const x = at.x, z = at.z, label = `band ${g} member ${m} from ${t - epoch}`
      const both = (s: number): Passing[] => [{ x: x - 20 + 2 * (s - t), z: z + 3, vx: 2, vz: 0 }, { x: x + 3, z: z - 40 + 2 * (s - t), vx: 0, vz: 2 }]
      const made = drivenPast(plan, g, m, ground, both, t, t + 36, label, (now, s, trip, pending) => {
        const halting = pending || (trip && creatureStep(band, m, trip, s, spot)?.leg === trip.halt?.leg)
        for (const p of both(s)) if (Math.hypot(now.x - p.x, now.z - p.z) < NEAR && !halting && now.speed > .1 && bounding(band, m, s, trip)) throw Error(`Bounded beside it, ${label}, ${(s - t).toFixed(1)} s`)
      })
      if (made.length > 1) again++
    }
    expect(again, 'goats asked twice').toBeGreaterThan(0)
  }, 60_000)

  it('are the same goats for every player, and stand for a vehicle the same on every screen', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const mine = planGoats(data, sampler, TUNING, clear)
    const again = generateTerrain(seed, data.settings), theirSampler = new HeightSampler(again), trees = forestOccupancy(again)
    const theirs = planGoats(again, theirSampler, TUNING, (x, z, r) => !trees.overlaps(x, z, r))
    expect(theirs.homes).toEqual(mine.homes)
    const p = newCreaturePose(4), q = newCreaturePose(4), now = 1_800_000_000
    for (const g of mine.plan.groups.keys()) for (let m = 0; m < GOATS_PER_BAND; m++) for (let t = now; t < now + 200; t += 7.3) {
      creaturePose(mine.plan, g, m, t, ground, p)
      creaturePose(theirs.plan, g, m, t, (x, z) => theirSampler.heightAt(x, z), q)
      expect(q).toEqual(p)
    }
    // One player's client answers two vehicles in turn; the other's builds the same two trips from the records alone.
    const band = mine.plan.groups[0]
    let made = 0
    for (let t = now; t < now + band.cycle && made < 4; t += 3) for (let m = 0; m < GOATS_PER_BAND && made < 4; m++) {
      const sent: CreatureEvent[] = [], send = (e: CreatureEvent) => sent.push(e)
      const first = planHold(mine.plan, PLAN, 0, m, t, t + 12, 7, undefined, send)
      const second = first && planHold(mine.plan, PLAN, 0, m, t + 9, t + 24, 8, first, send)
      if (!first || !second) continue
      made++
      expect(sent.length, 'both ones the room accepts').toBe(2)
      const [a, b] = sent.map(e => decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(e))))!)
      expect(b.after).toBe(a.start)
      for (const e of [a, b]) expect(creatureTripFits(e)).toBe(true)
      const early = creatureTrip(theirs.plan, a)
      expect(early).toEqual(first)
      expect(creatureTrip(theirs.plan, b, early)).toEqual(second)
      // Not one that says the goat is somewhere it is not, nor one that breaks off a trip this client never saw.
      expect(creatureTrip(theirs.plan, { ...a, from: [a.from![0] + 2, a.from![1]] })).toBeUndefined()
      expect(creatureTrip(theirs.plan, b)).toBeUndefined()
    }
    expect(made, 'found some to check').toBeGreaterThan(0)
  })
})

/** One goat of a scale standing at the origin of level ground, whatever comes. */
const level: CreatureGround = () => 0, straight = (a: number, b: number) => b - a
const due = newCreaturePose(4)
/** Where its day has a goat at a moment, for its field to ask. */
const dueAt = (plan: CreaturePlan, g: number, m: number, t: number) => { creaturePose(plan, g, m, t, level, due); return due }
const one = (scale: number): { member: CreatureMember; pose: CreaturePose } => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!, member = planGoats(data, sampler, TUNING, clear).plan.groups[0].members[0]
  return { member: { ...member, spec: { ...member.spec, scale }, legs: [], x: 0, z: 0, hx: .6, hz: .8 }, pose: newCreaturePose(4) }
}
/** Drive a vehicle by them on a course, over the ground unless it says how high, and say how high they were lifted, how deep they were inside it, and how much of it was over their hooves. */
function byThem(scale: number, size: Size, lasts: number, course: (t: number) => { x: number; y?: number; z: number; hx: number; hz: number }, land = level) {
  const { member, pose } = one(scale), group = { id: 0, stops: [], cycle: 60, phase: 0, members: [member] }, ride = newFieldLift()
  let was: Comer | undefined, high = 0, deepest = -Infinity, over = -Infinity
  const stands = ({ x, y, z, hx, hz }: ReturnType<typeof course>) => parkedOn(y === undefined ? land : () => y, x, z, hx, hz, size)
  for (let k = 0; k < lasts / FRAME; k++) {
    const t = k * FRAME, car = stands(course(t)), then = stands(course(t + 1e-3)).at, { x, y, z } = car.at
    creaturePose({ groups: [group] }, 0, 0, t, land, pose)
    was = comerOf({ id: 7, x, y, z, vx: (then.x - x) * 1e3, vy: (then.y - y) * 1e3, vz: (then.z - z) * 1e3, ...size }, was, k ? FRAME : 0)
    if (stepFieldLift(ride, pose, scale, goatAhead.def.default, [was], FRAME, straight, land, () => pose)) applyFieldLift(ride, member, land, pose, t)
    high = Math.max(high, ride.lift); deepest = Math.max(deepest, inside(pose, scale, car))
    for (const foot of pose.feet) {
      const on = ((foot.x - x) * car.f.x + (foot.z - z) * car.f.z) / (car.f.x ** 2 + car.f.z ** 2), out = ((foot.x - x) * car.r.x + (foot.z - z) * car.r.z) / (car.r.x ** 2 + car.r.z ** 2)
      if (Math.abs(on) < size.long && Math.abs(out) < size.beam) over = Math.max(over, y + on * car.f.y + out * car.r.y + size.top * car.up.y - foot.y)
    }
  }
  return { high, deepest, over, left: ride.lift }
}

it('are clear of every vehicle there is as it drives over them, at walking pace and as fast as it goes', () => {
  // As the game tells them of it, and as each is built, so a new one is held to this too. The tank as well, while it is hidden.
  const { game, terrain } = harness(), at = new THREE.Vector3(0, 2, 0)
  const built = VEHICLE_KINDS.flatMap(({ kind }) => { const all = vehicleConfigs(kind, { includeLabOnly: true }); return (all.length ? all : [{ id: 0, name: 'standard' }]).map(({ id, name }) => ({ name: `${kind} ${name}`, make: () => createVehicle(game, terrain, kind, at, 0, id) })) })
  if (!VEHICLE_KINDS.some(({ kind }) => kind === 'tank')) built.push({ name: 'tank', make: () => new Tank(game, terrain, at, 0) })
  for (const { name, make } of built) {
    const vehicle = make(), size = { ...vehicle.standingPlan(), under: vehicle.restHeight() }
    vehicle.dispose()
    expect(size.beam > .1 && size.long > .1 && size.top > .1 && size.under > .1, `${name} has a size: ${JSON.stringify(size)}`).toBe(true)
    for (const scale of [1, .5]) for (const place of [-.6, 0, size.beam]) for (const speed of [1.6, 10, 40]) {
      const { high, deepest, left } = byThem(scale, size, 12 + 20 / speed, t => ({ x: speed * (t - 4) - 8, z: place, hx: 1, hz: 0 }))
      const say = `${name}, ${JSON.stringify(size)}, at ${speed} m/s over a goat of ${scale}`
      expect.soft(deepest, `metres inside ${say}`).toBeLessThan(BRUSH)
      expect.soft(high, `metres up over ${say}`).toBeGreaterThan(size.top)
      expect.soft(left, `metres up after ${say}`).toBe(0)
    }
  }
}, 60_000)

it('stay on the ground for a jet that passes overhead, and for whoever drives by with room to spare', () => {
  const jet: Size = { beam: 3.32, long: 2.96, under: 1.283, top: 1.2 }
  for (const speed of [0, 12, 40]) expect(byThem(1, jet, 12, t => ({ x: speed * (t - 6), y: 2.5, z: 0, hx: 1, hz: 0 })).high, `metres up for a jet two and a half metres over it at ${speed} m/s`).toBe(0)
  for (const speed of [1.6, 10, 40]) expect(byThem(1, BUGGY, 12, t => ({ x: speed * (t - 6), z: BUGGY.beam + 2.2, hx: 1, hz: 0 })).high, `metres up for a Buggy going by beside it at ${speed} m/s`).toBe(0)
  // Parked beside it, or off a jump onto it.
  expect(byThem(1, BUGGY, 12, () => ({ x: 0, z: BUGGY.beam + 1.5, hx: 1, hz: 0 })).high, 'metres up beside a parked Buggy').toBe(0)
  const jump = byThem(1, BUGGY, 12, t => ({ x: 12 * (t - 6), y: t < 4.8 || t > 6.03 ? 0 : 6 * (t - 4.8) - 4.9 * (t - 4.8) ** 2, z: 0, hx: 1, hz: 0 }))
  expect(jump.high, 'metres up for a Buggy that lands on it').toBeGreaterThan(1.8)
  expect(jump.deepest, 'metres inside a Buggy that lands on it').toBeLessThan(BRUSH)
})

// The bug: the goats on a ledge floated up for a car on the road below it, which could never reach them.
it('stay on the ground for whoever drives below their ledge or above it, and are lifted all the same on a steep slope', () => {
  for (const speed of [5, 12]) for (const wall of [3, 6, 15]) {
    for (const back of [.8, 3]) {
      // The lip is `back` metres off. It drives at the foot of the wall and stops there, or goes along that.
      const land: CreatureGround = x => x > -back ? 0 : -wall, say = `${speed} m/s, ${back} m from the lip of a wall of ${wall} m`
      expect(byThem(1, BUGGY, 14, t => ({ x: Math.min(-back - BUGGY.long, speed * (t - 6)), z: 0, hx: 1, hz: 0 }), land).high, `metres up for a Buggy that drives at the foot at ${say}`).toBe(0)
      expect(byThem(1, BUGGY, 14, t => ({ x: -back - BUGGY.beam - .1, z: speed * (t - 6), hx: 0, hz: 1 }), land).high, `metres up for a Buggy along the foot at ${say}`).toBe(0)
    }
    const under: CreatureGround = x => x > .8 ? wall : 0
    expect(byThem(1, BUGGY, 14, t => ({ x: .9 + BUGGY.beam, z: speed * (t - 6), hx: 0, hz: 1 }), under).high, `metres up at the foot of a wall of ${wall} m for a Buggy along the top at ${speed} m/s`).toBe(0)
  }
  // A narrow road with a drop beyond it is no slope that leans the car toward her.
  for (const [size, below] of [[BUGGY, 3], [BUGGY, 6], [LEVIATHAN, 4]] as const)
    expect(byThem(1, size, 14, t => ({ x: -.9 - size.beam, z: 6 * (t - 6), hx: 0, hz: 1 }), x => x > -.8 ? 0 : x > -4.3 ? -below : -below - 20).high, `metres up for one ${size.long} m long on a narrow road ${below} m below`).toBe(0)
  const jet: Size = { beam: 3.32, long: 2.96, under: 1.283, top: 1.2 }
  expect(byThem(1, jet, 12, t => ({ x: 20 * (t - 6), y: -9, z: 0, hx: 1, hz: 0 }), x => x > -.8 ? 0 : -15).high, 'metres up for a jet that flies at the wall nine metres below').toBe(0)
  for (const speed of [5, 12]) for (const steep of [.36, .7]) for (const way of [1, -1]) {
    const { high, deepest } = byThem(1, BUGGY, 14, t => ({ x: way * speed * (t - 6), z: 0, hx: way, hz: 0 }), x => steep * x), say = `${way > 0 ? 'up' : 'down'} a slope of ${steep} at ${speed} m/s`
    expect(high, `metres up for a Buggy ${say}`).toBeGreaterThan(BUGGY.under + BUGGY.top)
    expect(deepest, `metres inside a Buggy ${say}`).toBeLessThan(BRUSH)
  }
  // Off the top of a face right above her: she goes as high as the car is, not as high as the face it stood on.
  for (const [speed, face] of [[3, 15], [16, 6]] as const) {
    const off = byThem(1, LEVIATHAN, 12, t => { const x = speed * (t - 6), over = Math.max(0, (x + .8) / speed); return { x, y: Math.max(0, face - 4.905 * over ** 2), z: 0, hx: 1, hz: 0 } }, x => x < -.8 ? face : 0)
    expect(off.high, `metres up for a long one off a face of ${face} m at ${speed} m/s`).toBeLessThan(LEVIATHAN.under + LEVIATHAN.top + 2.2)
  }
  // Slowly up over the lip of a slope its nose is over her while its middle is still below. She is over it by then.
  expect(byThem(1, LEVIATHAN, 16, t => ({ x: 2 * (t - 8), z: 0, hx: 1, hz: 0 }), x => Math.min(0, .7 * (x + 2.2))).over, 'metres of a long one over her hooves, slowly up over a lip').toBeLessThan(BRUSH)
})

// The bug: a goat floating home was lifted only for cars that came through its home, not for one that drove through it where it was seen.
it('are not driven through while their field takes them to a place they heard of late', () => {
  const { member, pose } = one(1), then = newCreaturePose(4)
  for (const before of [1.6, 1.4, 1.2]) {
    const ride = newFieldLift(), at = (z: number) => ({ groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [{ ...member, z }] }] })
    let was: Comer | undefined, deepest = -Infinity, across = 0
    for (let k = 0; k < 10 / FRAME; k++) {
      // Six metres from where it has been all along to its place, and a Buggy across the middle of that.
      const t = k * FRAME, x = 6 * (t - 6), late = t >= 6 - before
      creaturePose(at(late ? 0 : 6), 0, 0, t, level, pose)
      if (late && t - FRAME < 6 - before) { creaturePose(at(6), 0, 0, t, level, then); stayPut(ride, then, pose, straight) }
      was = comerOf({ id: 7, x, y: BUGGY.under, z: 3, vx: 6, vy: 0, vz: 0, ...BUGGY }, was, k ? FRAME : 0)
      if (stepFieldLift(ride, pose, 1, goatAhead.def.default, [was], FRAME, straight, level, () => pose)) applyFieldLift(ride, member, level, pose, t)
      if (Math.hypot(pose.x - x, pose.z - 3) < BUGGY.beam) across++
      deepest = Math.max(deepest, inside(pose, 1, parkedOn(level, x, 3, 1, 0, BUGGY)))
    }
    expect(across, `frames over the Buggy, word ${before} s before`).toBeGreaterThan(0)
    expect(deepest, `metres inside the Buggy, word ${before} s before`).toBeLessThan(BRUSH)
  }
})

// The bug: a goat about to stop 2.6 m short of a friend's parked car rose two metres into the air there, on one of two screens. It was taken to
// go straight on, at its pace, for as long as its field looks ahead.
it('stay on the ground when they stop short of a parked Buggy, and go over one that is parked across their way', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!, { plan } = planGoats(data, sampler, TUNING, clear), band = plan.groups[0], epoch = Math.ceil(1.8e9 / band.cycle) * band.cycle - band.phase
  const pose = newCreaturePose(4), wraps = (from: number, to: number) => wrapDelta(from, to, data.size), end = { x: 0, z: 0, hx: 1, hz: 0 }, { beam, long } = BUGGY
  let short = 0, across = 0
  for (const [m, member] of band.members.entries()) for (const [l, leg] of member.legs.entries()) {
    const { scale } = member.spec, arrives = epoch + leg.start + leg.pre + leg.move + leg.post
    // Beyond where it stops, with half a metre or a whole one between them, and on its way, two metres and a half before that.
    for (const [on, turned] of [[.5, 0], [.5, 1], [1, 0], [1, 1], [-2.5, 0], [-2.5, 1]]) {
      if (on < 0 && leg.path.length < 4) continue
      seatOnPath(leg.path, leg.path.length + Math.min(0, on), end)
      const far = on < 0 ? 0 : on + BODY.ahead * scale + (turned ? beam : long), hx = turned ? -end.hz : end.hx, hz = turned ? end.hx : end.hz
      const x = end.x + far * end.hx, z = end.z + far * end.hz, car = parkedOn(level, x, z, hx, hz, BUGGY)
      /** What is between them at a moment, metres. */
      const between = (at: typeof due) => Math.min(...[BODY.ahead, 0, -BODY.behind].map(e => {
        const px = wraps(x, at.x) + e * scale * at.hx, pz = wraps(z, at.z) + e * scale * at.hz
        return Math.max(Math.abs(px * hx + pz * hz) - long, Math.abs(pz * hx - px * hz) - beam) - BODY.side * scale
      }))
      let least = Infinity, first = Infinity, high = 0, deepest = -Infinity, was: Comer | undefined
      for (let t = -6; t < 3; t += .05) { const gap = between(dueAt(plan, 0, m, arrives + t)); least = Math.min(least, gap); if (t < -4) first = Math.min(first, gap) }
      if (first < .5) continue
      const ride = newFieldLift()
      for (let t = -6; t < 1; t += FRAME) {
        creaturePose(plan, 0, m, arrives + t, level, pose)
        was = comerOf({ id: 7, x, y: BUGGY.under, z, vx: 0, vy: 0, vz: 0, heading: Math.atan2(-hx, -hz), ...BUGGY }, was, FRAME)
        if (stepFieldLift(ride, pose, scale, goatAhead.def.default, [was], FRAME, wraps, level, s => dueAt(plan, 0, m, arrives + t + s))) applyFieldLift(ride, member, level, pose, t)
        high = Math.max(high, ride.lift); deepest = Math.max(deepest, inside({ ...pose, x: x + wraps(x, pose.x), z: z + wraps(z, pose.z), feet: pose.feet.map(foot => ({ ...foot, x: x + wraps(x, foot.x), z: z + wraps(z, foot.z) })) }, scale, car))
      }
      const label = `goat ${m}, walk ${l}, a Buggy ${on} m on, ${turned ? 'across' : 'along'}, ${least.toFixed(2)} m between them`
      if (least > .4) { short++; expect.soft(high, `${label}, metres up`).toBe(0) }
      if (least < 0) { across++; expect.soft(deepest, `${label}, metres inside it`).toBeLessThan(BRUSH) }
    }
  }
  expect(short, 'walks that end short of it').toBeGreaterThan(20)
  expect(across, 'walks that go through it').toBeGreaterThan(10)
})

it('put no hoof somewhere else at once as their field picks them up and sets them down, whatever they were doing', () => {
  // On level ground, at any moment of a band's round. In frames this short no hoof goes far, so one that is drawn elsewhere in the next has jumped.
  const { data, sampler, clear } = worlds.get(SEEDS[0])!, { plan } = planGoats(data, sampler, TUNING, clear), epoch = 1_800_000_000, dt = 1 / 240
  const own = newCreaturePose(4), pose = newCreaturePose(4), was = newCreaturePose(4), ownWas = newCreaturePose(4), { members, cycle } = plan.groups[0]
  // As the game has it, across the edge of the map.
  const wraps = (from: number, to: number) => wrapDelta(from, to, data.size)
  let lifted = 0, set = 0, moving = 0
  for (const [m, member] of members.entries()) {
    const { scale } = member.spec, worst = { along: 0, up: 0, body: 0, lift: 0 }, says = { along: '', up: '', body: '', lift: '' }
    for (let from = epoch + m; from < epoch + cycle; from += 13) for (const [d, speed] of [1.6, 6, 25].entries()) {
      const ride = newFieldLift(), side = (from - epoch) % 2 ? 1 : -1
      const near = Math.max(4, 11 / speed)
      creaturePose(plan, 0, m, from + near, level, own)
      const { hx, hz } = own, gx = own.x + .4 * hx, gz = own.z + .4 * hz
      let up = false, stirs = false, comer: Comer | undefined
      for (let k = 0; k < (near + 6) / dt; k++) {
        const t = k * dt, gone = speed * (t - near)
        for (const at of [own, pose]) creaturePose(plan, 0, m, from + t, level, at)
        const high = ride.lift, fast = ride.rises
        comer = comerOf({ id: 7, x: gx - side * hz * gone, y: BUGGY.under, z: gz + side * hx * gone, vx: -side * hz * speed, vy: 0, vz: side * hx * speed, ...BUGGY }, comer, k ? dt : 0)
        if (stepFieldLift(ride, pose, scale, goatAhead.def.default, [comer], k ? dt : 0, wraps, level, s => dueAt(plan, 0, m, from + t + s))) applyFieldLift(ride, member, level, pose, t)
        const carried = Math.abs(ride.lift - high)
        lifted += Number(!up && ride.lift > 0); set += Number(up && ride.lift === 0); moving += Number(!up && ride.lift > 0 && own.moving); up = ride.lift > 0
        const note = (kind: keyof typeof worst, far: number, i?: number) => { if (far > worst[kind]) { worst[kind] = far; says[kind] = `drive ${d}, side ${side}, ${from - epoch} s into its round, at ${t.toFixed(3)} s${i === undefined ? '' : `, hoof ${i}`}, lift ${ride.lift.toFixed(3)}` } }
        if (k > 1) {
          note('body', Math.abs(pose.y - was.y) - Math.abs(own.y - ownWas.y) - carried)
          stirs ||= own.moving
          if (ride.lift > 0 && !stirs) note('lift', Math.abs(ride.rises - fast))
          for (const [i, foot] of pose.feet.entries()) {
            const then = was.feet[i], mine = own.feet[i], before = ownWas.feet[i], swung = Math.hypot(mine.x - before.x, mine.y - before.y, mine.z - before.z)
            // One that hangs goes up and down with the body of a goat that bounds.
            const rode = Math.max(swung, Math.abs(own.y - ownWas.y))
            note('along', Math.hypot(foot.x - then.x, foot.z - then.z) - swung - carried, i); note('up', Math.abs(foot.y - then.y) - rode - carried, i)
          }
        }
        for (const [from, to] of [[pose, was], [own, ownWas]] as const) { to.y = from.y; for (const [i, { x, y, z }] of from.feet.entries()) Object.assign(to.feet[i], { x, y, z }) }
      }
    }
    // A hoof folds under it, and reaches for the ground again, no faster than a step.
    expect.soft(worst.along, `metres a hoof of goat ${m} jumps, ${says.along}`).toBeLessThan(12 * dt)
    expect.soft(worst.up, `metres a hoof of goat ${m} jumps up or down, ${says.up}`).toBeLessThan(5 * dt)
    expect.soft(worst.body, `metres the body of goat ${m} jumps up or down, ${says.body}`).toBeLessThan(5 * dt)
    // It floats: standing there with the vehicle in sight for all that time, it is not flung.
    expect.soft(worst.lift / dt, `metres a second squared that goat ${m} is lifted with, ${says.lift}`).toBeLessThan(12)
  }
  expect(lifted, 'times they were picked up').toBeGreaterThan(20)
  expect(set, 'times they were set down').toBeGreaterThan(20)
  expect(moving, 'times they were picked up on the move').toBeGreaterThan(5)
}, 60_000)

it('choose a granite shelf over any bench as high, and leave one in the valley empty', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!, { summitHeight } = data.layout
  const plain = planGoats(data, sampler, TUNING, clear)
  const shelfAt = (x: number, z: number): GoatLedge => ({ x, z, length: 40, path: new Float32Array([x, z, sampler.heightAt(x, z), 8]), approachStart: 1 })
  const shelved = (...graniteShelves: GoatLedge[]) => planGoats({ ...data, graniteShelves } as TerrainData, sampler, TUNING, clear)
  // Wherever a band already lives as high: its home comes first once it is a shelf, unless no round can be drawn there.
  const high = plain.homes.filter(home => sampler.heightAt(home.x, home.z) > ZONE_BANDS.treeLimit * summitHeight)
  const first = high.filter(at => { const [home] = shelved(shelfAt(at.x, at.z)).homes; return home.x === at.x && home.z === at.z })
  expect(first.length, `of ${high.length} shelves, chosen first`).toBeGreaterThan(high.length / 2)
  // Level, open and far below: as good a shelf as any, but for where it is.
  const pad = data.layout.spawns[0], low = shelfAt(pad.x + 80, pad.z)
  expect(sampler.heightAt(low.x, low.z)).toBeLessThan(GOAT_LOWEST * summitHeight)
  expect(shelved(low).homes.some(home => home.x === low.x && home.z === low.z)).toBe(false)
})

it('live on both of two benches they can bound between, and on neither where the benches are grassy alps', () => {
  const { data, clear } = worlds.get(SEEDS[0])!, { cell, size, resolution: n } = data, RISE = 8, STEEP = .35, top = RISE / STEEP, WIDE = 45
  // Two level treads high up, one above the other with a way up between, where a ledge was cut. The way is as steep
  // as may be: over a sharper lip than this a goat's belly would meet the rock, and none goes there (plan.ts, MAX_CREST).
  const site = data.goatLedges!.reduce((best, l) => l.y > best.y ? l : best), heights = data.heights.slice(), base = data.layout.summitHeight * .8
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const across = wrapDelta(site.x, i * cell - size / 2, size), along = wrapDelta(site.z, j * cell - size / 2, size)
    if (Math.hypot(across - top / 2, along) < WIDE) heights[j * n + i] = base + Math.min(RISE, Math.max(0, across * STEEP))
  }
  const benched = (alp: boolean) => {
    const patch = (across: number, y: number) => ({ x: site.x + across, z: site.z, y, area: (2 * WIDE) ** 2, minWidth: 24, drivable: false, band: 5, alp })
    const link = { a: 0, b: 1, ax: site.x - 4, az: site.z, bx: site.x + top + 4, bz: site.z, walk: true as const, bound: true, drive: false }
    const built = { ...data, heights, graniteShelves: [], goatLedges: [], benchPatches: [patch(-8, base), patch(top + 8, base + RISE)], benchLinks: [link] }
    return { ...planGoats(built, new HeightSampler(built), TUNING, clear), benches: built.benchPatches, link }
  }
  const { homes, plan, benches, link } = benched(false), { stops } = plan.groups[0]
  expect(benches.map(bench => bench.x), 'the highest home on the mountain').toContain(homes[0].x)
  const by = (x: number, z: number) => stops.filter(stop => wrapDistance(stop.x, stop.z, x, z, size) < 13).length
  const low = by(link.ax, link.az), high = by(link.bx, link.bz)
  expect(low, 'stops at the foot of the way up').toBeGreaterThan(0)
  expect(high, 'stops at the top of it').toBeGreaterThan(0)
  expect(low + high, `of ${stops.length} stops`).toBeGreaterThan(stops.length / 2)
  const alps = benched(true)
  // Nor on a level spot of its own anywhere on that ground, which is all meadow then.
  expect(alps.homes.some(home => wrapDistance(site.x + top / 2, site.z, home.x, home.z, size) < WIDE), 'a herd at home in a meadow').toBe(false)
})

it('one set of bodies stands in for the nearest band, on its ground, across the edge of the map', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0, cover: { precompileMeshes(): Iterable<THREE.Object3D> } | undefined
  setDayClock(() => clock)
  const add = (system: typeof cover) => { cover = system }
  const fauna = createMountainGoats({ data, game: { scene, camera, isPaused: false, add, remove() {} } as unknown as Game, sampler, liquidHeightAt: () => -80, clear } satisfies WorldFaunaContext)
  const step = (span = .1) => { for (let t = 0; t < span; t += .1) { clock += .1; seconds += .1; fauna.update(seconds) } }
  const names = ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy']
  const goats = () => names.map(name => scene.getObjectByName(name)!)
  const marks = () => { let n = 0; forEachWildlifeMark(mark => { if (mark.kind === 'goat') n++ }); return n }
  try {
    const { homes } = fauna.bands()
    expect(marks()).toBe(homes.length)
    // Each has the skeleton size of its own batch's warm-up copy, in every material it wears. Any other would
    // build a pipeline when a goat walks into view.
    const skins = scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]
    const warmed = new Set(skins.filter(mesh => mesh.name === 'Wildlife warm-up').map(mesh => `${mesh.parent!.id} ${(mesh.material as THREE.Material).id} ${mesh.skeleton.bones.length}`))
    for (const mesh of skins) expect(warmed, mesh.name).toContain(`${mesh.parent!.id} ${(mesh.material as THREE.Material).id} ${mesh.skeleton.bones.length}`)
    expect(skins.some(mesh => /^Mountain goat/.test(mesh.name)), 'the goats looked at').toBe(true)
    for (const home of homes) for (const tile of [0, data.size]) {
      camera.position.set(home.x + tile, sampler.heightAt(home.x, home.z) + 20, home.z - tile)
      step(.5)
      for (const goat of goats()) {
        expect(goat.visible, `${goat.name} at ${home.x},${home.z} + ${tile}`).toBe(true)
        expect(Math.hypot(goat.position.x - camera.position.x, goat.position.z - camera.position.z)).toBeLessThan(home.radius + 6)
        expect(Math.abs(goat.position.y - sampler.heightAt(goat.position.x, goat.position.z))).toBeLessThan(1)
      }
    }
    // Whole, too: one figure that is not a number and a goat is drawn without its head.
    const marked: [number, number][] = []
    forEachWildlifeMark(mark => { marked.push([mark.x, mark.z]) })
    for (const [x, z] of marked) {
      camera.position.set(x, sampler.heightAt(x, z) + 6, z)
      step(.5)
      scene.updateMatrixWorld()
      const broken: string[] = []
      scene.traverse(part => { if (!part.matrixWorld.elements.every(Number.isFinite)) broken.push(part.name || part.parent?.name || part.type) })
      expect(broken, `parts near ${x},${z}`).toEqual([])
    }
    camera.position.set(homes[0].x, sampler.heightAt(homes[0].x, homes[0].z) + 20, homes[0].z)
    step(.5)
    goatsDrawn.value = 1
    step()
    expect(goats().map(goat => goat.visible)).toEqual([true, false, false, false])
    goatsDrawn.value = GOATS_PER_BAND
    // The owner may turn them off, and up, while playing.
    goatBands.value = 0
    step()
    expect(goats().some(goat => goat.visible) && scene.getObjectByName('Mountain goats')!.visible).toBe(false)
    expect(marks()).toBe(0)
    goatBands.value = GOAT_BANDS_MAX
    step()
    expect(marks()).toBeGreaterThan(0)
  } finally { fauna.dispose() }
  expect(marks()).toBe(0)
})

/** A Buggy among the nearest band, driven where the test says, twenty frames a second. */
function buggyAmongGoats({ data, sampler, ground, clear } = worlds.get(SEEDS[0])!) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0
  setDayClock(() => clock)
  // As the game gives a buggy's size (Vehicle.standingPlan).
  const buggy: WorldPerson = { id: 7, x: 0, y: 0, z: 0, radius: 1.5, ...BUGGY }
  setWorldVehicles(() => [buggy])
  const fauna = createMountainGoats({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80, clear })
  const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }
  return {
    fauna, buggy, seat, camera, names: ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy'],
    goat: (name: string) => scene.getObjectByName(name)!,
    drive(x: number, z: number, vx: number, vz: number) {
      clock += .05; seconds += .05
      Object.assign(buggy, { x, z, y: ground(x, z) + .6, vx, vy: 0, vz })
      fauna.update(seconds)
    },
    /** Let time go by for the room, and say how late it now is for the game. */
    goOn(dt = 0) { clock += dt; return seconds += dt },
    /** Go on to a time this goat is standing, far enough ahead that the animals' clock jumps there instead of gliding. */
    settle(m: number, skip = 200, least = 6) {
      clock += skip
      while (creatureStanding(plan, 0, m, clock + 1, seat) < least) clock += 1
      // Too far off for the kid to come and look at.
      camera.position.set(seat.x, ground(seat.x, seat.z) + 12, seat.z + 30)
    },
    /** The same, but to a time this goat is about to set off. */
    leaving(m: number, skip: number) {
      clock += skip
      for (let left = -1; left < 3 || left > 3.6; clock += .5) left = creatureStanding(plan, 0, m, clock + .5, seat)
      camera.position.set(seat.x, ground(seat.x, seat.z) + 12, seat.z + 30)
    },
  }
}

it('still wait for a vehicle to pass before setting off, once the room has put its clock back', () => {
  const { fauna, buggy, seat, names, goat, drive, settle, leaving } = buggyAmongGoats()
  try {
    for (const [m, name] of names.entries()) {
      // They look out for a vehicle now, and then it is a good while earlier.
      settle(m, 2000)
      for (let i = 0; i < 40; i++) drive(seat.x + 14, seat.z, 0, 0)
      leaving(m, -400)
      const { x, z } = seat
      let strayed = 0
      // Past its side, far enough off that it need not make room, as its round would have it leave.
      for (let gone = 0; gone < 14; gone += .075) {
        drive(x - 7 + gone, z + 4, 1.5, 0)
        strayed = Math.max(strayed, Math.hypot(goat(name).position.x - x, goat(name).position.z - z))
      }
      expect(Math.hypot(buggy.x - x, buggy.z - z), 'still near').toBeLessThan(NEAR)
      expect(strayed, `${name}, metres it went with the Buggy beside it`).toBeLessThan(.3)
    }
  } finally { fauna.dispose() }
}, 60_000)

it('are lifted over a Buggy driven right at them, never move it, and are set down where they were', () => {
  let pushes = 0, flashes = 0
  setVehicleDeflector(() => { pushes++; return true })
  const { fauna, buggy, seat, names, goat, drive, settle } = buggyAmongGoats(), { ground } = worlds.get(SEEDS[0])!
  const off = onZorbPulse(() => { flashes++ })
  try {
    for (const speed of [1.6, 9, 20]) for (const [m, name] of names.entries()) {
      const lead = 8 + 2 * speed, body = goat(name).position
      settle(m, 200, 14)
      const { x, z } = seat
      for (let i = 0; i < 20; i++) drive(x - lead, z, 0, 0)
      flashes = 0
      let strayed = 0, over = Infinity
      for (let gone = -lead; gone < lead; gone += speed * .05) {
        drive(x + gone, z, speed, 0)
        strayed = Math.max(strayed, Math.hypot(body.x - x, body.z - z))
        if (Math.abs(gone) < 1.8) over = Math.min(over, body.y - buggy.y - BUGGY.top)
      }
      expect(strayed, `${name} at ${speed} m/s, metres from where it stood`).toBeLessThan(.3)
      expect(over, `${name} at ${speed} m/s, metres over the roof`).toBeGreaterThan(0)
      // Its field shows as it picks each of them up, and is dark for the rest of the way.
      expect(flashes, `${name} at ${speed} m/s, flashes`).toBeGreaterThan(0)
      expect(flashes, `${name} at ${speed} m/s, flashes`).toBeLessThanOrEqual(names.length)
      for (let i = 0; i < 120; i++) drive(buggy.x + .5, buggy.z, 10, 0)
      expect(Math.abs(body.y - ground(body.x, body.z)), `${name} is down again`).toBeLessThan(.45)
    }
    expect(pushes, 'never pushes').toBe(0)
  } finally { off(); fauna.dispose() }
}, 60_000)

it.each([60, 120])('are lifted and set down a little further in every picture at %i a second, though the Buggy goes on fifty times a second', rate => {
  const { fauna, buggy, seat, names, goat, drive, settle, goOn, camera } = buggyAmongGoats(), { ground } = worlds.get(SEEDS[0])!, speed = 9, lead = 26
  try {
    settle(2, 200, 14)
    const { x, z } = seat, body = goat(names[2]).position
    for (let i = 0; i < 20; i++) drive(x - lead, z, 0, 0)
    const game = { time: goOn(), camera }, floor = body.y, high: number[] = []
    // The root follows the ground but stays upright. Measure in the trunk's frame so the
    // pitch of a normal bound does not count as the head snapping round to look at the car.
    const heads = names.map(name => ({ name, trunk: goat(name).getObjectByName('Goat trunk')!, head: goat(name).getObjectByName('Poll')!, was: new THREE.Vector3(NaN), at: new THREE.Vector3(), most: 0 }))
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      game, share: 0, animalsAt: -Infinity, followCamera() {}, caverns: { afterCamera() {} }, volcanics: { afterCamera() {} }, fauna, goatTrails: { update() {} },
    }) as ProceduralTerrain
    for (let i = 0, left = 0, gone = -lead; i < (2 * lead / speed + 3) * rate; i++) {
      for (left += 1 / rate; left >= FIXED_DT; left -= FIXED_DT) {
        game.time += FIXED_DT; gone += speed * FIXED_DT
        Object.assign(buggy, { x: x + gone, y: ground(x + gone, z) + .6, z, vx: speed, vy: 0, vz: 0 })
      }
      goOn(1 / rate); terrain.afterCamera(left / FIXED_DT); high.push(body.y - floor)
      for (const it of heads) {
        it.trunk.worldToLocal(it.head.getWorldPosition(it.at))
        const went = it.was.distanceTo(it.at) * rate
        if (went > it.most) it.most = went
        it.was.copy(it.at)
      }
    }
    const top = Math.max(...high), up = high.findIndex(y => y > .1), over = high.findIndex(y => y > .9 * top)
    const last = (least: number) => high.reduce((at, y, i) => y > least ? i : at, -1), down = last(.9 * top), set = last(.1)
    expect(top, 'metres up').toBeGreaterThan(1.5)
    expect(high.at(-1), 'metres up when it has long gone').toBeCloseTo(0, 2)
    // Whatever they were doing, they look up at whoever comes: a head that is there in the next picture has snapped.
    for (const { name, most } of heads) expect(most, `${name}, metres a second its head went at the most`).toBeLessThan(2)
    for (const [way, from, to] of [[1, up, over], [-1, down, set]]) for (let i = from + 1; i < to; i++) {
      const went = way * (high[i] - high[i - 1]), next = way * (high[i + 1] - high[i])
      expect(went, `metres in picture ${i - from} on its way ${way > 0 ? 'up' : 'down'}`).toBeGreaterThan(0)
      expect(next / went, `picture ${i - from} on its way ${way > 0 ? 'up' : 'down'}, beside the next`).toBeGreaterThan(.6)
      expect(next / went, `picture ${i - from} on its way ${way > 0 ? 'up' : 'down'}, beside the next`).toBeLessThan(1.6)
    }
  } finally { fauna.dispose() }
})

it.each([30, 45, 60, 75, 90, 120, 144])('judge how a vehicle falls and turns the same at %i pictures a second', rate => {
  // Its speed is a new one fifty times a second, whatever the pictures. Too little of a fall, and one that comes down on a goat is thought to pass over it.
  let comer: Comer | undefined
  for (let i = 0; i <= 3 * rate; i++) {
    const t = Math.floor(i / rate / FIXED_DT + 1e-6) * FIXED_DT
    comer = comerOf({ id: 7, x: 0, y: 0, z: 0, vx: 10 * Math.cos(t), vy: -9.81 * t, vz: 10 * Math.sin(t), ...BUGGY }, comer, i ? 1 / rate : 0)
  }
  expect(Math.abs(comer!.falls + 9.81), 'metres a second squared it is off in the fall').toBeLessThan(.5)
  expect(Math.abs(comer!.turn - 1), 'radians a second it is off in the turn').toBeLessThan(.1)
})

function standOnIncline(world: RAPIER.World, grade: number, centre: number) {
  const land = (x: number) => grade * x
  const box = parkedOn(land, centre, 0, 1, 0, LEVIATHAN), { x, y, z } = box.at
  const car = comerOf({ id: 7, x, y, z, heading: -Math.PI / 2, chassis: stoppedHull(world, box), ...LEVIATHAN }, undefined, 0)
  const { member, pose } = one(1), ride = newFieldLift()
  if (centre) Object.assign(member, { hx: 0, hz: 1 })
  const plan = { groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [member] }] }
  for (let k = 0; k < 5 / FRAME; k++) {
    creaturePose(plan, 0, 0, k * FRAME, land, pose)
    stepFieldLift(ride, pose, 1, goatAhead.def.default, [car], FRAME, straight, land, () => pose)
    applyFieldLift(ride, member, land, pose)
  }
  return { pose, box }
}

it('plant all four hooves on a tilted roof and stay clear of its overhanging edge', ({ onTestFinished }) => {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  onTestFinished(() => world.free())
  for (const grade of [.08, .39]) {
    const { pose, box } = standOnIncline(world, grade, 0)
    for (const foot of pose.feet) {
      const height = new THREE.Vector3(foot.x, foot.y, foot.z).sub(box.at).dot(box.up)
      expect(Math.abs(height - LEVIATHAN.top), 'distance to the tilted roof').toBeLessThan(.002)
    }
  }
  const { pose, box } = standOnIncline(world, .39, 4.13)
  expect(box.at.x - LEVIATHAN.long).toBeGreaterThan(BODY.side)
  const uphill = pose.feet.filter(foot => foot.x > 0)
  expect(uphill).toHaveLength(2)
  for (const foot of uphill) {
    const local = new THREE.Vector3(foot.x, foot.y, foot.z).sub(box.at)
    expect(Math.abs(local.dot(box.f))).toBeLessThan(LEVIATHAN.long)
    expect(Math.abs(local.dot(box.up) - LEVIATHAN.top)).toBeLessThan(.002)
  }
})

it('stand with all four hooves on the curved Buggy roof when the driver stops underneath', () => {
  const { game, terrain, world } = harness(), buggy = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, .69, 0), 0)
  const glass = new THREE.Mesh(buildCanopy(0)[0].geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  try {
    const { member, pose } = one(1), ride = newFieldLift(), { x, y, z } = buggy.body.translation()
    Object.assign(member, { x, z, hx: 0, hz: -1 })
    const plan = { groups: [{ id: 0, stops: [], cycle: 60, phase: 0, members: [member] }] }
    const car = comerOf({ id: 7, x, y, z, heading: 0, vehicle: 'buggy', chassis: buggy.body, ...buggy.standingPlan(), under: buggy.restHeight() }, undefined, 0)
    const tick = (k: number) => {
      creaturePose(plan, 0, 0, k * FRAME, level, pose)
      stepFieldLift(ride, pose, 1, goatAhead.def.default, [car], FRAME, straight, level, () => pose)
      applyFieldLift(ride, member, level, pose)
    }
    let samples = 0
    for (let k = 0; k < 5 / FRAME; k++) {
      const last = ride.roof
      tick(k)
      if (ride.roof !== last) samples++
    }
    console.info('Roof measurements in five seconds at rest', samples)
    const gaps = pose.feet.map(foot => {
      const ray = new THREE.Raycaster(new THREE.Vector3(foot.x - x, 2, foot.z - z), new THREE.Vector3(0, -1, 0))
      const hit = ray.intersectObject(glass)[0]
      expect(hit, 'each hoof is over glass').toBeDefined()
      expect(foot.stance).toBe(1)
      return foot.y - y - hit.point.y
    })
    console.info('Billy hoof gaps above Buggy glass, mm', gaps.map(gap => Math.round(gap * 1000)))
    for (const gap of gaps) expect(Math.abs(gap)).toBeLessThan(.02)

    // Suspension settles half a millimetre per frame. Reusing the previous
    // frame forever would leave every hoof three centimetres above the glass.
    const before = pose.feet.map(foot => foot.y)
    for (let k = 1; k <= 120; k++) {
      car.y = y - Math.min(60, k) * .0005
      buggy.body.setTranslation({ x, y: car.y, z }, true)
      world.propagateModifiedBodyPositionsToColliders()
      tick(5 / FRAME + k)
    }
    for (const [i, foot] of pose.feet.entries())
      expect(Math.abs(before[i] - foot.y - .03), 'hoof follows the settling roof').toBeLessThan(.002)
  } finally { glass.geometry.dispose(); glass.material.dispose(); buggy.dispose(); world.free() }
})

it('stand on a Buggy that has parked where they stand, and go on with their day', () => {
  const { fauna, buggy, seat, names, goat, drive, settle } = buggyAmongGoats(), { ground } = worlds.get(SEEDS[0])!
  let flashes = 0
  const off = onZorbPulse(() => { flashes++ })
  try {
    for (const [m, name] of names.entries()) {
      settle(m, 200, 14)
      const { x, z } = seat, body = goat(name).position
      let over = Infinity, gone = -10
      flashes = 0
      for (; gone < 0; gone += .15) drive(x + gone, z, 3, 0)
      for (let i = 0; i < 60; i++) { drive(x, z, 0, 0); over = Math.min(over, body.y - buggy.y - BUGGY.top) }
      expect(over, `${name}, metres above the roof`).toBeGreaterThan(-.002)
      const pose: CreaturePose = goat(name).userData.stance
      for (const foot of pose.feet) expect(Math.abs(foot.y - buggy.y - BUGGY.top), `${name}, hoof gap`).toBeLessThan(.002)
      // Its field shows once as it takes it up, and not again while the Buggy stays.
      expect(flashes, `${name}, flashes`).toBeGreaterThan(0)
      expect(flashes, `${name}, flashes`).toBeLessThanOrEqual(names.length)
      expect(Math.hypot(body.x - x, body.z - z), `${name}, metres from where it stood`).toBeLessThan(.3)
      // A Buggy holds nobody up: the whole band has gone on to its next ledge before long, and stands there on the ground.
      let down = false
      for (let i = 0; i < 20 * 240 && !down; i++) { drive(x, z, 0, 0); down = Math.hypot(body.x - x, body.z - z) > 5 && Math.abs(body.y - ground(body.x, body.z)) < .3 }
      expect(down, `${name} is on its way`).toBe(true)
    }
  } finally { off(); fauna.dispose() }
}, 60_000)

it('are lifted as well for a player who has turned the shields off, only without the glow', () => {
  faunaShield.value = 0
  const { fauna, buggy, seat, names, goat, drive, settle } = buggyAmongGoats()
  let flashes = 0
  const off = onZorbPulse(() => { flashes++ })
  try {
    settle(3, 200, 14)
    const { x, z } = seat, body = goat(names[3]).position
    let over = Infinity
    for (let gone = -26; gone < 4; gone += .45) { drive(x + gone, z, 9, 0); if (Math.abs(gone) < 1.8) over = Math.min(over, body.y - buggy.y - BUGGY.top) }
    expect(over, 'metres over the roof').toBeGreaterThan(0)
    expect(flashes).toBe(0)
  } finally { off(); fauna.dispose() }
})

it('all four stand still for a player whose graphics draw only one of them', () => {
  goatsDrawn.value = 1
  const { fauna, seat, names, drive, settle } = buggyAmongGoats(), asked = new Set<number>()
  setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => { if (e.plan === PLAN) asked.add(e.member) } })
  try {
    for (const m of names.keys()) {
      settle(m)
      // Creeping to and fro beside it until it would be off to the next ledge.
      const { x, z } = seat
      for (let i = 0; i < 4000 && !asked.has(m); i++) drive(x + 6 * Math.sin(i / 120), z + 5, .9 * Math.cos(i / 120), 0)
      expect(asked.has(m), `${names[m]} was asked to stay`).toBe(true)
    }
  } finally { fauna.dispose() }
}, 60_000)

// On a narrow shelf the way straight ahead can be a cliff. Choose a real visit the kid can make.
function kidVisit({ fauna, camera, drive, goOn }: ReturnType<typeof buggyAmongGoats>) {
  const { ground } = worlds.get(SEEDS[0])!
  const { plan } = fauna.bands(), group = plan.groups[0], seat = { x: 0, z: 0, hx: 0, hz: 0 }
  setWorldVehicles(() => [])
  for (let second = 0; second < group.cycle; second++) {
    const start = 1_800_000_000 + second + 3.5
    if (creatureStanding(plan, 0, 1, start - 3.5, seat) < 17) continue
    const spare = creatureStanding(plan, 0, 1, start, seat) - 3
    for (let a = 0; a < 2 * Math.PI; a += Math.PI / 6) {
      const x = seat.x + 5.5 * Math.cos(a), z = seat.z + 5.5 * Math.sin(a)
      const trip = planVisit(group, 1, seat, start, x, z, spare)
      if (!trip || trip.out.path.length <= .5) continue
      goOn(second)
      camera.position.set(x, ground(x, z) + 1, z)
      return { seat, trip, step: () => drive(x, z, 0, 0) }
    }
  }
  throw Error('No reachable visit for the kid')
}

// On this hillside every ordinary visit took longer than the family would wait.
it('lets a parked driver meet the kid on the hillside and see her walk home, offline and in a room', () => {
  const hill = world(894493), when = 71.5, distance = 5.5, heading = 5 * Math.PI / 6
  const stops = [false, true].map(online => {
    const { fauna, camera, buggy, seat, goat, names, drive, goOn } = buggyAmongGoats(hill)
    try {
      const { plan } = fauna.bands(), start = 1_800_000_000 + when
      const remaining = creatureStanding(plan, 0, 1, start, seat)
      const hx = -Math.sin(heading), hz = -Math.cos(heading)
      const x = seat.x - distance * hx, z = seat.z - distance * hz
      expect(hill.clear(x, z, 3)).toBe(true)
      expect(parkedOn(hill.ground, x, z, hx, hz, BUGGY).steep).toBeLessThan(.35)
      buggy.heading = heading
      setWorldPeople(() => [buggy])
      camera.position.set(x, hill.ground(x, z) + 1.5, z)
      const records: CreatureEvent[] = []
      if (online) setCreatureRoom({ active: () => true, speaksFor: id => id === buggy.id, send(e) {
        const record = decodeCreatureEvent(encodeCreatureEvent(e))!
        records.push(record)
        receiveCreatureEvent(record)
      } })
      // The driver has to be quiet for three seconds before the kid will set off.
      goOn(when - 3.3)
      const kid = goat(names[1]), previous = new THREE.Vector3()
      let step = 0, closest = distance, stop = [0, 0]
      for (let frame = 0; frame < (3.3 + remaining - 1) * 20; frame++) {
        drive(x, z, 0, 0)
        const here = kid.position, gap = Math.hypot(here.x - x, here.z - z)
        if (frame >= 60) step = Math.max(step, here.distanceTo(previous))
        previous.copy(here)
        if (frame > 66 && !kid.userData.stance.moving && gap < closest) {
          closest = gap
          stop = [here.x, here.z]
        }
      }
      expect(distance - closest, 'came closer and stopped').toBeGreaterThanOrEqual(.3)
      expect(step, 'metres per frame at 20 fps').toBeLessThan(.15)
      expect(Math.hypot(kid.position.x - seat.x, kid.position.z - seat.z), 'back with the band').toBeLessThan(.02)
      if (online) {
        const visit = records.find(e => e.member === 1)!
        expect(stop).toEqual([visit.x / 4, visit.z / 4])
      }
      return stop
    } finally {
      fauna.dispose()
      setWorldPeople(() => [])
    }
  })
  expect(stops[1]).toEqual(stops[0])
}, 60_000)

it.each(['walking out', 'waiting'])('walks the kid home when the welcome omits a local visit (%s)', phase => {
  const band = buggyAmongGoats()
  let online = false
  setCreatureRoom({ active: () => online, speaksFor: () => false, send() {} })
  try {
    const { seat, trip, step } = kidVisit(band), kid = band.goat(band.names[1])
    const away = () => Math.hypot(kid.position.x - seat.x, kid.position.z - seat.z)
    const { out, back } = trip
    const outTime = out.pre + out.move + out.post
    const welcome = phase === 'waiting' ? 4 + outTime : 3.5 + out.pre + out.move / 2
    for (let i = 0; i < welcome * 20; i++) step()
    expect(away(), 'the kid came to visit offline').toBeGreaterThan(.3)
    online = true
    resetCreatureEvents([])
    let longest = 0
    const before = new THREE.Vector3()
    const home = 4.5 + outTime + back.pre + back.move + back.post
    for (let i = 0; i < (home - welcome) * 20; i++) {
      before.copy(kid.position); step()
      longest = Math.max(longest, before.distanceTo(kid.position))
    }
    expect(longest, 'metres in one frame at 20 fps').toBeLessThan(.15)
    expect(away(), 'back at the band without waiting out the visit').toBeLessThan(.02)
  } finally { band.fauna.dispose() }
})

it('are heard to step off only where they are drawn', () => {
  const heard = [GOATS_PER_BAND, 1].map(drawn => {
    goatsDrawn.value = drawn
    const band = buggyAmongGoats()
    let hooves = 0
    const deaf = onCreatureSound(kind => { if (kind === CREATURE_SOUND_HOOVES) hooves++ })
    try {
      const { step } = kidVisit(band)
      for (let i = 0; i < 120; i++) step()
    } finally { deaf(); band.fauna.dispose() }
    return hooves
  })
  expect(heard[0], 'times a kid that is drawn was heard').toBeGreaterThan(0)
  expect(heard[1], 'times one that is not').toBe(0)
}, 60_000)

// The visitor's arrival beam stood in the middle of the picture with the family 20 pixels tall behind it (25 December 2026).
it('a link to the goats opens on the family from a lens of its own, never past the visitor\'s car', () => {
  let starts = 0, together = 0
  for (const seed of SEEDS) {
    const { data, sampler, clear, ground } = worlds.get(seed)!, size = data.size, up = { x: 0, y: 1, z: 0 }
    const fauna = createMountainGoats({ data, game: { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game, sampler, liquidHeightAt: () => -80, clear })
    const land: MeetGround = { heightAt: ground, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: (x, z) => sampler.normalAt(x, z, up).y, clear, size }
    try {
      for (const aspect of [1.6, 390 / 844]) for (let i = 0; i < 8; i++) {
        const now = 1_800_000_000 + i * 97, ask = (t: number, name = 'goat') => fauna.whereabouts!(name, t), start = meetReply('goat', ask, now, land, aspect)
        const pose = start?.position && start.pose, say = `${seed}, ${aspect.toFixed(1)}, ${i}`
        expect(pose, `${say}: seen from behind the car`).toBeDefined()
        const met = ask(now + MEET_LATER, start!.position && start!.follow)!, feet = meetThrough(pose!, met.x, met.y, met.z, aspect, size)
        expect(met.tall! / (2 * MEET_LENS * feet.ahead), `${say}: a speck`).toBeGreaterThan(MEET_LEAST * .9)
        const shown = [met, ...met.herd!].filter(({ x, y = 0, z, hx = 0, hz = 0 }) => [-.6, .6].every(end => {
          const { at, ahead } = meetThrough(pose!, x + hx * end, y + .4, z + hz * end, aspect, size)
          return ahead > 0 && at > 0 && at < 1
        }))
        starts++
        if (shown.length > 1) together++
      }
      expect(fauna.whereabouts!('goat:9999', 1_800_000_000)).toBeUndefined()
    } finally { fauna.dispose() }
  }
  expect(together, `with two goats in the picture, of ${starts} starts`).toBeGreaterThan(starts * .8)
})

// The first minute was clear, but the parked visitor was in the path of two goats on their return.
it('keeps the visitor off the whole goat circuit at every frame rate', () => {
  const { data, sampler, clear, ground } = world(373048), size = data.size, up = { x: 0, y: 1, z: 0 }
  const land: MeetGround = { heightAt: ground, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: (x, z) => sampler.normalAt(x, z, up).y, clear, size }
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false } as unknown as Game
  const goats = createMountainGoats({ data, game, sampler, liquidHeightAt: () => -80, clear })
  const { plan } = goats.bands(), delta = (a: number, b: number) => wrapDelta(a, b, size)
  const pose = newCreaturePose(4), future = newCreaturePose(4), rates = [20, 30, 60], high = rates.map(() => 0)
  try {
    for (let k = 0; k < 8; k++) {
      const now = 1_800_000_000 + k * 97
      const start = meetReply('goat', (t, name = 'goat') => goats.whereabouts!(name, t), now, land, 390 / 844)
      if (!start?.position) throw new Error('No starting place for the goat link')
      const { x, z } = start.position
      const car = comerOf({ id: 1, x, z, y: ground(x, z) + BUGGY.under, heading: start.heading, ...BUGGY }, undefined, 0)
      // Replay every crossing near this parking place, including the approach before it.
      for (const [g, group] of plan.groups.entries()) for (const [m, member] of group.members.entries()) {
        for (const leg of member.legs) {
          const { path } = leg
          if (!path.x.some((px, j) => Math.hypot(delta(x, px), delta(z, path.z[j])) < 6)) continue
          for (const [i, rate] of rates.entries()) {
            const ride = newFieldLift(), begin = leg.start - group.phase
            for (let f = -2 * rate; f <= (leg.pre + leg.move + leg.post + 1) * rate; f++) {
              const t = begin + f / rate
              creaturePose(plan, g, m, t, ground, pose)
              stepFieldLift(ride, pose, member.spec.scale, goatAhead.value, [car], 1 / rate, delta, ground,
                dt => { creaturePose(plan, g, m, t + dt, ground, future); return future })
              high[i] = Math.max(high[i], ride.lift)
            }
          }
        }
      }
    }
    expect(high, 'metres lifted above an untouched car at 20, 30 and 60 fps').toEqual([0, 0, 0])
  } finally { goats.dispose() }
})
