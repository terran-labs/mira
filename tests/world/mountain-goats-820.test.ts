/**
 * Mountain goats (#820). What a player would see as a bug: a herd grazing in a valley meadow, a goat
 * floating, sunk in the rock or stretched off its hooves on a steep slope, one that jumps from place to place, a band standing in
 * a lake or on a road, two players seeing the same goat in different places, goats that vanish
 * as you drive over the edge of the map, or a goat that bolts from a vehicle, stands in its way,
 * shoves it off a ledge or flashes at one parked beside it.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { initPhysics } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Tank } from '../../src/vehicles/Tank'
import { harness } from '../vehicles2/harness'
import {
  CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_SCALE_MAX, GOATS_PER_BAND, GOAT_BANDS_MAX,
  creatureTripFits, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { faunaShield, goatAhead, goatBands, goatHeed, goatLinger, goatPace, goatScurry, goatsDrawn } from '../../shared/faunaParams'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { creatureTrip, planHold, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { creatureStep, heedVehicle, NEAR, type Passing } from '../../src/world/creatures/makeWay'
import { creatureHip, creaturePose, creatureStanding, legReach, newCreaturePose, REACH, type CreatureGround, type CreaturePose } from '../../src/world/creatures/pose'
import type { CreatureGroup, CreatureMember, CreaturePlan } from '../../src/world/creatures/plan'
import { MEET_LATER, MEET_LEAST, MEET_LENS, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { applyBubbleRide, BODY, CLIMB, hullOver, newBubbleRide, RAISE, stepBubbleRide, turnRate, wayAhead, type Heading } from '../../src/world/creatures/bubbleRide'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { visitPose, type CreatureVisit } from '../../src/world/creatures/visit'
import { setVehicleDeflector, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { createMountainGoats } from '../../src/world/creatures/worldFauna/goats'
import { goatSkeleton, limits } from '../../src/world/creatures/worldFauna/goatSkeleton'
import { GOAT_LOWEST, GOAT_SPACING, MOUNTAIN_GOAT, planGoats, type GoatLedge } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { onZorbPulse } from '../../src/vehicles/zorb'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { ZONE_BANDS } from '../../src/world/terrain/elevationZones'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { CREATURE_SOUND_HOOVES, onCreatureSound } from '../../src/world/creatureSounds'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

const TUNING = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }

function world(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data), trees = forestOccupancy(data)
  return { data, sampler, ground: (x: number, z: number) => sampler.heightAt(x, z), clear: (x: number, z: number, r: number) => !trees.overlaps(x, z, r) }
}

interface Box { x: number; z: number; hx: number; hz: number }
/** How far a goat of some scale is inside a vehicle's wheels, a buggy's unless given, both seen from above, metres; less than nothing when it is clear of them. */
function inside(goat: Box, scale: number, car: Box, wheels: readonly [long: number, beam: number] = [1.82, 1.345]): number {
  const half = ({ hx, hz }: Box, [long, broad]: readonly [number, number], ax: number, az: number) => long * Math.abs(hx * ax + hz * az) + broad * Math.abs(hx * az - hz * ax)
  // It reaches further ahead of where it stands than behind.
  const { ahead, behind, side } = BODY, on = scale * (ahead - behind) / 2, x = goat.x + on * goat.hx - car.x, z = goat.z + on * goat.hz - car.z
  return Math.min(...[goat, car].flatMap(({ hx, hz }) => [[hx, hz], [-hz, hx]]).map(([ax, az]) =>
    scale * half(goat, [(ahead + behind) / 2, side], ax, az) + half(car, wheels, ax, az) - Math.abs(x * ax + z * az)))
}

// The owner's own hillside, one with several carved shelves, and the one where the owner met a herd in a meadow.
const SEEDS = [894493, 2024, 349433]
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

  it('step out of the way on planted hooves, are lifted only when the vehicle would otherwise touch them or where they cannot stand, and never go under one', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }
    let stepped = 0, passes = 0
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries())
      for (const speed of [1.6, 3, 5, 9]) for (const chasing of [false, true]) {
        let began = 1_800_000_000
        while (creatureStanding(plan, g, m, began, seat) < 16) began += 1
        const { species, scale } = member.spec, offset = (m - 1.5) * .3
        const label = `band ${g} goat ${m}, a vehicle ${chasing ? 'steered at it' : 'going past'} at ${speed} m/s`
        const place = { x: seat.x, z: seat.z }, belly = bellyOf(member), hip = { x: 0, y: 0, z: 0 }
        let fastest = 0, onward = 0, deepest = -Infinity, home = Infinity, lifted = false, side = 0, crossed = false, low = Infinity, held = 0
        // One goat, and a vehicle that starts nine metres off and goes straight past within a pace of
        // where it stood, or turns after it as hard as it can for eight seconds.
        const drive = () => {
          const ride = newBubbleRide()
          let heading = g + m * 2 + speed
          let x = place.x - Math.cos(heading) * 9 - Math.sin(heading) * offset, z = place.z - Math.sin(heading) * 9 + Math.cos(heading) * offset
          const seen = { ...place }
          let afoot = false, wheel: Heading | undefined
          return (t: number, out: CreaturePose) => {
            // It stands there for as long as it takes to come back.
            creaturePose(plan, g, m, Math.min(t, began + 15), ground, out)
            const from = { x: out.x, y: ground(out.x, out.z), z: out.z }, dt = t > began ? FRAME : 0
            const gx = seen.x - x, gz = seen.z - z
            if (chasing && t < began + 8 && Math.hypot(gx, gz) > 2.5 && gx * Math.cos(heading) + gz * Math.sin(heading) > 0) {
              const turn = Math.atan2(Math.cos(heading) * gz - Math.sin(heading) * gx, Math.cos(heading) * gx + Math.sin(heading) * gz)
              heading += Math.max(-1.2, Math.min(1.2, turn / .2)) * dt
            }
            const hx = Math.cos(heading), hz = Math.sin(heading)
            x += hx * speed * dt; z += hz * speed * dt
            wheel = turnRate(wheel, hx * speed, hz * speed, dt)
            const off = stepBubbleRide(ride, out, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default * [.7, 1][m % 2], pace: goatPace.def.default, least: goatHeed.def.default, field: true },
              [{ id: 7, x, y: out.y, z, vx: hx * speed, vz: hz * speed, turn: wheel.turn, hull: 2, long: 1.82 }], dt, (a, b) => b - a, (dx, dz) => ground(from.x + dx, from.z + dz) - from.y)
            if (off) applyBubbleRide(ride, member, ground, out)
            if (afoot && !ride.lift && t > began) fastest = Math.max(fastest, Math.hypot(out.x - seen.x, out.z - seen.z) / FRAME)
            afoot = !ride.lift
            seen.x = out.x; seen.z = out.z
            // On foot it goes at up to its briskest walk, as `fastest` holds it to below.
            out.speed = 2
            lifted ||= ride.lift > 0
            for (let i = 0; off && i < UNDER.length; i++) {
              creatureHip(out, belly, i, hip)
              const clear = hip.y - ground(hip.x, hip.z)
              if (clear < low) { low = clear; held = ride.lift }
            }
            const along = (out.x - x) * hx + (out.z - z) * hz, beside = hx * (out.z - z) - hz * (out.x - x)
            if (Math.abs(along) < 1.8) {
              crossed ||= side !== 0 && Math.sign(beside) !== side
              side = Math.sign(beside)
            }
            deepest = Math.max(deepest, inside(out, scale, { x, z, hx, hz }))
            home = Math.hypot(out.x - from.x, out.z - from.z)
            if (!chasing) onward = Math.max(onward, (out.x - from.x) * hx + (out.z - from.z) * hz)
          }
        }
        const pose = newCreaturePose(4), step = drive()
        for (let k = 0; k < 30 / FRAME; k++) step(began + k * FRAME, pose)
        expect.soft(crossed, `${label}, goes under it`).toBe(false)
        expect.soft(deepest, `${label}, metres inside its wheels`).toBeLessThan(.1)
        expect.soft(onward, `${label}, metres on ahead of it`).toBeLessThan(.1)
        expect.soft(fastest, `${label}, m/s on foot`).toBeLessThan(2.05)
        expect.soft(low, `${label}, belly off the rock, ${held.toFixed(3)} m up in its bubble`).toBeGreaterThan(-SUNK)
        expect.soft(home, `${label}, back in its place`).toBeLessThan(.02)
        // Unless a driver steers after it until they touch: then it is carried rather than driven over.
        if (speed < 2 && !chasing) expect.soft(lifted, `${label}, carried by one at walking pace`).toBe(false)
        if (!chasing && speed <= 5) passes++
        if (lifted) continue
        if (!chasing && speed <= 5) stepped++
        follow(member, ground, began, began + 15, label, drive(), () => 0)
      }
    expect(stepped / passes, 'share going past that needed no bubble').toBeGreaterThan(.7)
  })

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

  it('wait for a vehicle that comes by where another is parked on their way, and never stand or walk inside a hull', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }, soon = newCreaturePose(4)
    // As wide as the widest that drives.
    const hull = 2.4, step = .05, epoch = 1_800_000_000
    let tried = 0, waited = 0
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) {
      const { species, scale } = member.spec, walks = (t: number) => { creaturePose(plan, g, m, t, ground, soon); return soon.speed > .3 && soon.speed < 2.6 }
      for (let t = epoch, found = false; t < epoch + band.cycle && !found; t += .5) {
        const left = creatureStanding(plan, g, m, t, seat), off = t + left
        if (left < 0 || left > .5 || ![1, 2, 3, 4, 5, 6, 7, 8].every(s => walks(off + s))) continue
        creaturePose(plan, g, m, off + 8, ground, soon)
        const { x: cx, z: cz, hx, hz } = soon, level = ground(cx, cz)
        const even = [2, 4].every(r => Array.from({ length: 8 }, (_, k) => k * Math.PI / 4).every(a => Math.abs(ground(cx + r * Math.cos(a), cz + r * Math.sin(a)) - level) < .8 * r))
        if (!even || Math.hypot(seat.x - cx, seat.z - cz) < hull + 1) continue
        found = true
        // The second comes down the lane on one side or the other, to be there just as the goat would.
        for (const side of [-1, 1]) for (const speed of [-3, 6]) {
          const ride = newBubbleRide(), pose = newCreaturePose(4), radius = species.radius * scale, lane = side * (hull + radius)
          let trip: CreatureVisit | undefined, pending: CreatureVisit | undefined, think = off - 1, way: ReturnType<typeof wayAhead> = [], looked = -Infinity, asked = -Infinity, afoot = Infinity, held = false
          const place = (t: number, out: CreaturePose) => { creaturePose(plan, g, m, t, ground, out); if (trip) visitPose(band, trip, t, ground, out); return out }
          for (let k = 0; k < 60 / step; k++) {
            const now = off - 1 + k * step, along = speed * (now - off - 8)
            if (pending && now >= pending.start) { trip = pending; pending = undefined; held = true }
            if (trip && now >= trip.end) trip = undefined
            place(now, pose)
            const driven = { x: cx + hx * along - hz * lane, z: cz + hz * along + hx * lane, vx: speed * hx, vz: speed * hz }, parked = { x: cx, z: cz, vx: 0, vz: 0, hull }
            if (!pending && now >= think) {
              think = now + .2
              const gone = heedVehicle(band, m, trip, now, driven, goatHeed.def.default, [parked]) ?? heedVehicle(band, m, trip, now, parked, goatHeed.def.default)
              if (gone !== undefined) asked = now
              if (gone !== undefined && !(pending = planHold(plan, PLAN, g, m, Math.ceil(now * 2) / 2 + .5, gone, 8, trip))) think = now + 1
            }
            if (now - looked > .25) { looked = now; way = wayAhead(s => place(s, soon), now) }
            stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: true, way, now },
              [{ id: 7, y: pose.y, ...parked }, { id: 8, y: pose.y, ...driven, hull }], step, (a, b) => b - a, (dx, dz) => ground(pose.x + dx, pose.z + dz) - ground(pose.x, pose.z))
            if (!ride.lift) afoot = Math.min(afoot, Math.hypot(pose.x + ride.x - cx, pose.z + ride.z - cz))
          }
          tried++; if (held) waited++
          expect(afoot, `metres on its feet from the middle of a parked vehicle, band ${g} goat ${m}, another at ${speed} m/s on side ${side}`).toBeGreaterThan(hull - .25)
          // It waits for the one that drives, and not for the one that has parked.
          expect(asked - off - 8, `seconds after the other had come by that band ${g} goat ${m} still meant to wait`).toBeLessThan(20)
        }
      }
    }
    expect(waited / tried, 'share that stood and waited').toBeGreaterThan(.7)
  }, 30_000)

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

/** Put the hooves of a pose where a goat of this scale has them as it stands, or, if it has any speed, `gone` metres into its walk. */
const stand = (pose: CreaturePose, scale: number, gone = 0) => {
  const { walk } = MOUNTAIN_GOAT, stride = walk.stride * scale, moving = pose.speed > 0
  Object.assign(pose, { moving, gait: moving ? walk : undefined, stride: moving ? gone / stride : 0 })
  for (const [i, foot] of pose.feet.entries()) {
    const cycle = pose.stride - walk.phases[i], part = moving ? cycle - Math.floor(cycle) : walk.duty / 2, swing = Math.max(0, (part - walk.duty) / (1 - walk.duty))
    // Halfway through its stand a hoof is where its leg rests.
    const on = (i < 2 ? .4 : -.4) * scale + (walk.duty / 2 - part + swing * swing * (3 - 2 * swing)) * stride, out = (i % 2 ? .15 : -.15) * scale
    Object.assign(foot, { x: pose.x + pose.hx * on - pose.hz * out, z: pose.z + pose.hz * on + pose.hx * out, stance: swing > 0 ? 0 : 1, swing })
  }
}

it('do not stir for a vehicle that is turning away from them, though they are straight ahead of it', () => {
  // Round a circle of eight metres, with the goat eight metres on and well outside the turn.
  const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { x: 8, z: 0 })
  let wheel: Heading | undefined, moved = 0
  for (let t = 0; t < 12; t += FRAME) {
    const a = 3 / 8 * (t - 3), vx = 3 * Math.cos(a), vz = 3 * Math.sin(a)
    wheel = turnRate(wheel, vx, vz, FRAME)
    stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true },
      [{ id: 7, x: 8 * Math.sin(a), y: 0, z: 8 - 8 * Math.cos(a), vx, vz, turn: wheel.turn, hull: 2 }], FRAME, (a, b) => b - a, () => 0)
    moved = Math.max(moved, Math.hypot(ride.x, ride.z))
  }
  expect(moved, 'metres moved').toBe(0)
})

it('are never lifted by a vehicle going past them, at any speed: only by one that would otherwise touch them, or where they cannot stand', () => {
  // The outer goat is just clear of the vehicle, and its neighbour is in the way. It makes room on foot.
  const radius = MOUNTAIN_GOAT.radius, places = [1, 2.2]
  for (const speed of [1, 1.6, 3, 5, 9, 20]) {
    const rides = places.map(newBubbleRide), poses = places.map(() => newCreaturePose(4))
    let lifted = false, moved = 0
    for (let k = 0; k < 24 / FRAME; k++) {
      const band = places.map((place, i) => ({ x: rides[i].x, z: place + rides[i].z, ownX: 0, ownZ: place, radius }))
      for (const [i, place] of places.entries()) {
        Object.assign(poses[i], { x: 0, z: place })
        stepBubbleRide(rides[i], poses[i], { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true, band, self: i },
          [{ id: 7, x: speed * (k * FRAME - 12), y: 0, z: 0, vx: speed, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, () => 0)
      }
      lifted ||= rides[1].lift > 0
      moved = Math.max(moved, Math.hypot(rides[1].x, rides[1].z))
    }
    expect(lifted, `lifted by one going past at ${speed} m/s`).toBe(false)
    expect(moved, `made room at ${speed} m/s`).toBeGreaterThan(.2)
  }
})

it('stand still at the edge of a drop for a vehicle that would clear them, whoever steps up beside them', () => {
  // The inner goat is in the way and makes room toward its neighbour, who is clear of the vehicle with a cliff at its heels.
  const radius = MOUNTAIN_GOAT.radius, places = [1, 2.2], cliff = 2.7
  // With a neighbour, and on its own where the vehicle would only brush it.
  for (const alone of [false, true]) for (const speed of [1, 1.6, 3, 5, 9]) {
    const at = alone ? [1.9] : places, last = at.length - 1
    const rides = at.map(newBubbleRide), poses = at.map(() => newCreaturePose(4))
    let lifted = false, furthest = 0
    for (let k = 0; k < 24 / FRAME; k++) {
      const band = at.map((place, i) => ({ x: rides[i].x, z: place + rides[i].z, ownX: 0, ownZ: place, radius }))
      for (const [i, place] of at.entries()) {
        Object.assign(poses[i], { x: 0, z: place })
        stepBubbleRide(rides[i], poses[i], { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true, band, self: i },
          [{ id: 7, x: speed * (k * FRAME - 12), y: 0, z: 0, vx: speed, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, (_, dz) => place + dz > cliff ? -20 : 0)
      }
      lifted ||= rides[last].lift > 0
      furthest = Math.max(furthest, at[last] + rides[last].z)
    }
    const label = `${alone ? 'alone' : 'the outer of two'} at ${speed} m/s`
    expect(lifted, `lifted, ${label}`).toBe(false)
    expect(furthest, `metres out, with the drop at ${cliff}, ${label}`).toBeLessThan(cliff - .2)
  }
})

it('carried clear of one vehicle, are not carried over a drop for a second that would miss them, and come down beside one that parks', () => {
  // A slope they can be held over and not set down on, with a cliff just beyond where the first one leaves them.
  const { radius } = MOUNTAIN_GOAT, speed = 40, cliff = 2.2, height = (z: number) => z > cliff ? -20 : .8 * z
  const drive = (second: boolean, parks: boolean) => {
    const ride = newBubbleRide(), pose = newCreaturePose(4)
    let furthest = 0, lifted = false
    for (let k = 0; k < 30 / FRAME; k++) {
      const t = k * FRAME, x = speed * (t - 2), stop = parks && x > 0
      Object.assign(pose, { x: 0, z: 0 })
      const vehicles = [{ id: 7, x: stop ? 0 : x, y: 0, z: -.4, vx: stop ? 0 : speed, vz: 0, hull: 2 }]
      if (second) vehicles.push({ id: 8, x: speed * (t - 2.6), y: 0, z: -.2, vx: speed, vz: 0, hull: 2 })
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true }, vehicles, FRAME, (a, b) => b - a, (_, dz) => height(dz))
      lifted ||= ride.lift > 0
      furthest = Math.max(furthest, ride.z)
    }
    return { furthest, lifted, lift: ride.lift }
  }
  const one = drive(false, false), two = drive(true, false), parked = drive(false, true)
  expect(two.lifted && parked.lifted, 'picked up at all').toBe(true)
  expect(two.furthest, `metres out, with the drop at ${cliff}`).toBeCloseTo(one.furthest, 2)
  expect(parked.lift, 'still in the air beside a parked vehicle').toBe(0)
})

it('on a ledge no wider than the vehicle go up the hill, and never set a hoof over the drop', () => {
  // The vehicle keeps to the middle of three metres of ledge, with rock above it and nothing below.
  const { radius } = MOUNTAIN_GOAT, edge = -1.5, height = (z: number) => z < edge ? -20 : z > 1.5 ? 1.2 * (z - 1.5) : 0
  for (const place of [-.6, 0, .6]) for (const speed of [1, 1.6, 3, 5, 9]) {
    const ride = newBubbleRide(), pose = newCreaturePose(4), label = `a goat ${place} m off the middle, a vehicle at ${speed} m/s`
    let through = Infinity, outermost = Infinity, side = 0, fastest = 0
    for (let k = 0; k < 24 / FRAME; k++) {
      const x = speed * (k * FRAME - 12), was = { x: ride.x, z: ride.z }, afoot = !ride.lift
      Object.assign(pose, { x: 0, z: place })
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: 0, vx: speed, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      if (!ride.lift) outermost = Math.min(outermost, place + ride.z)
      if (afoot && !ride.lift) fastest = Math.max(fastest, Math.hypot(ride.x - was.x, ride.z - was.z) / FRAME)
      if (Math.abs(x) < 1.8) { through = Math.min(through, Math.abs(place + ride.z)); side = Math.sign(place + ride.z) }
    }
    expect(through, `metres off its line, ${label}`).toBeGreaterThan(1.1)
    expect(outermost, `the furthest out it stood, with the drop at ${edge}, ${label}`).toBeGreaterThan(edge)
    expect(fastest, `m/s on foot, ${label}`).toBeLessThan(2.05)
    // One below the middle has time to cross in front of a slow vehicle, and none in front of a quick one.
    if (place >= 0 || speed <= 1.6) expect(side, `the side it went to, ${label}`).toBe(1)
    expect(Math.hypot(ride.x, ride.z) + ride.lift, `back in its place, ${label}`).toBeLessThan(.02)
  }
})

it('keep to the side they chose on broken ground, with a driver steering after them, and are never driven through', () => {
  // Bumps a pace or two across, on a tilt: whichever side it looks at, the footing changes as it goes.
  for (const scale of [1, .55]) for (const start of [-.6, -.2, .2, .6]) for (const wave of [1.2, 2, 3]) for (const rough of [.2, .35, .5]) for (const tilt of [0, .3, .6]) {
    const land = (x: number, z: number) => rough * Math.sin(2 * Math.PI * x / wave + .7) * Math.sin(2 * Math.PI * z / wave) + tilt * z
    const ride = newBubbleRide(), pose = newCreaturePose(4), speed = 1.6
    let x = -9, z = start, heading = 0, wheel: Heading | undefined, deepest = -Infinity
    for (let k = 0; k < 14 / FRAME; k++) {
      const gx = ride.x - x, gz = ride.z - z, c = Math.cos(heading), s = Math.sin(heading)
      if (Math.hypot(gx, gz) > 2.5 && gx * c + gz * s > 0) heading += Math.max(-1.2, Math.min(1.2, Math.atan2(c * gz - s * gx, c * gx + s * gz) / .2)) * FRAME
      const hx = Math.cos(heading), hz = Math.sin(heading)
      x += hx * speed * FRAME; z += hz * speed * FRAME
      wheel = turnRate(wheel, hx * speed, hz * speed, FRAME)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z, vx: hx * speed, vz: hz * speed, turn: wheel.turn, hull: 2, long: 1.82 }], FRAME, (a, b) => b - a, (dx, dz) => land(dx, dz) - land(0, 0))
      const { hx: ox, hz: oz } = pose, ct = Math.cos(ride.turn), st = Math.sin(ride.turn)
      deepest = Math.max(deepest, inside({ x: ride.x, z: ride.z, hx: ox * ct - oz * st, hz: ox * st + oz * ct }, scale, { x, z, hx, hz }))
    }
    expect.soft(deepest, `metres inside its wheels, a goat of ${scale} from ${start}, bumps ${rough} m high and ${wave} m long on a tilt of ${tilt}`).toBeLessThan(.1)
  }
})

it('walk on ahead by themselves when a driver steers after them at walking pace, and are never pushed along', () => {
  for (const scale of [1, .86, .7, .5]) for (const start of [-.6, -.3, 0, .3, .6]) for (const faces of [0, 1.3, 2.6, 3.9, 5.2]) for (const speed of [1, 1.6]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: Math.cos(faces), hz: Math.sin(faces) })
    let x = -7, z = start, heading = 0, wheel: Heading | undefined, deepest = -Infinity, afoot = 0, lifted = false
    for (let k = 0; k < 20 / FRAME; k++) {
      // A buggy at that pace turns nearly on the spot.
      const gx = ride.x - x, gz = ride.z - z, c = Math.cos(heading), s = Math.sin(heading), turns = Math.min(1.1, speed / 1.2)
      if (gx * c + gz * s >= 1) heading += Math.max(-turns, Math.min(turns, 3 * Math.atan2(c * gz - s * gx, c * gx + s * gz))) * FRAME
      const hx = Math.cos(heading), hz = Math.sin(heading), { x: wasX, z: wasZ } = ride
      x += hx * speed * FRAME; z += hz * speed * FRAME
      wheel = turnRate(wheel, hx * speed, hz * speed, FRAME)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z, vx: hx * speed, vz: hz * speed, turn: wheel.turn, hull: hullOver(1.345), long: 2.1 }], FRAME, (a, b) => b - a, () => 0)
      lifted ||= ride.lift > 0
      if (!lifted) afoot += Math.hypot(ride.x - wasX, ride.z - wasZ)
      const cos = Math.cos(ride.turn), sin = Math.sin(ride.turn)
      deepest = Math.max(deepest, inside({ x: ride.x, z: ride.z, hx: pose.hx * cos - pose.hz * sin, hz: pose.hx * sin + pose.hz * cos }, scale, { x, z, hx, hz }, [2.1, 1.345]))
    }
    const label = `a goat of ${scale} from ${start} that faces ${faces}, followed at ${speed} m/s`
    expect.soft(deepest, `metres from the car's nose or flank to its coat, less than nothing while they do not touch, ${label}`).toBeLessThan(0)
    // A few metres at the least before its field takes it aside.
    expect.soft(afoot, `metres on its own feet before that, ${label}`).toBeGreaterThan(3)
  }
})

it('step clear of the wheels of every vehicle there is, at walking pace and at ten metres a second', () => {
  // As the game tells them of it, and as each is built, so a new one is held to this too. The tank as well, while it is hidden.
  const { game, terrain } = harness(), at = new THREE.Vector3(0, 2, 0)
  const built = VEHICLE_KINDS.flatMap(({ kind }) => { const all = vehicleConfigs(kind, { includeLabOnly: true }); return (all.length ? all : [{ id: 0, name: 'standard' }]).map(({ id, name }) => ({ name: `${kind} ${name}`, make: () => createVehicle(game, terrain, kind, at, 0, id) })) })
  if (!VEHICLE_KINDS.some(({ kind }) => kind === 'tank')) built.push({ name: 'tank', make: () => new Tank(game, terrain, at, 0) })
  for (const { name, make } of built) {
    const vehicle = make(), { beam, long } = vehicle.standingPlan()
    vehicle.dispose()
    expect(beam > .1 && long > .1, `${name} stands on something`).toBe(true)
    // Straight on, and with the driver steering after it until it is beside them.
    for (const scale of [1, .5]) for (const place of [-.6, 0, .5]) for (const speed of [1.6, 10]) for (const steered of [false, true]) {
      const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: .6, hz: .8 })
      let deepest = -Infinity, x = -14 * speed, z = 0, heading = 0, wheel: Heading | undefined
      for (let k = 0; k < 24 / FRAME; k++) {
        const gx = ride.x - x, gz = place + ride.z - z, c = Math.cos(heading), s = Math.sin(heading)
        if (steered && gx * c + gz * s > 1) heading += Math.max(-1.2, Math.min(1.2, Math.atan2(c * gz - s * gx, c * gx + s * gz) / .2)) * FRAME
        const hx = Math.cos(heading), hz = Math.sin(heading)
        x += hx * speed * FRAME; z += hz * speed * FRAME
        wheel = turnRate(wheel, hx * speed, hz * speed, FRAME)
        Object.assign(pose, { x: 0, z: place })
        stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
          [{ id: 7, x, y: 0, z, vx: hx * speed, vz: hz * speed, turn: wheel.turn, hull: hullOver(beam), long }], FRAME, (a, b) => b - a, () => 0)
        const cos = Math.cos(ride.turn), sin = Math.sin(ride.turn)
        deepest = Math.max(deepest, inside({ x: ride.x, z: place + ride.z, hx: pose.hx * cos - pose.hz * sin, hz: pose.hx * sin + pose.hz * cos }, scale, { x, z, hx, hz }, [long, beam]))
      }
      expect.soft(deepest, `metres inside, ${name}, ${beam.toFixed(2)} m to a side and ${long.toFixed(2)} fore and aft, at ${speed} m/s, ${steered ? 'steered after' : 'past'} a goat of ${scale} ${place} m off its line`).toBeLessThan(.1)
    }
  }
}, 60_000)

it('walk round a vehicle that is parked on their way, and never through it', () => {
  // On open ground, and along a ledge with rock above and a drop below that has room for both.
  const hull = 2.2, height = (z: number) => z < -3.8 ? -20 : z > 3.8 ? 1.2 * (z - 3.8) : 0
  for (const ledge of [false, true]) for (const scale of [1, .55]) for (const place of [-.8, -.3, 0, .3, .8]) for (const speed of [.5, 1, 1.6]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), radius = MOUNTAIN_GOAT.radius * scale
    const land = ledge ? height : () => 0, label = `${ledge ? 'on a ledge' : 'in the open'}, a goat of ${scale}, ${place} m off the middle at ${speed} m/s`
    let nearest = Infinity, outermost = Infinity, lifted = false, askew = 0, turns = 0, way = 0
    for (let k = 0; k < (34 / speed + 8) / FRAME; k++) {
      const was = ride.z
      Object.assign(pose, { x: speed * k * FRAME - 26, z: place, speed })
      stand(pose, scale, speed * k * FRAME)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => land(place + dz) - land(place))
      const to = Math.sign(ride.z - was)
      if (to && to !== way) { turns++; way = to }
      if (Math.abs(pose.x + ride.x) < hull) askew = Math.max(askew, Math.abs(ride.turn))
      nearest = Math.min(nearest, Math.hypot(pose.x + ride.x, place + ride.z))
      outermost = Math.min(outermost, place + ride.z)
      lifted ||= ride.lift > 0
    }
    expect(nearest, `metres from its middle, ${label}`).toBeGreaterThan(hull)
    expect(lifted, `lifted, ${label}`).toBe(false)
    // Out once and back once, and beside it they look where they are going.
    expect(turns, `times it changed its mind, ${label}`).toBeLessThanOrEqual(2)
    expect(askew, `radians off the way it walks, beside it, ${label}`).toBeLessThan(.3)
    if (ledge) expect(outermost, `how far out it went, ${label}`).toBeGreaterThan(-3.8)
    expect(Math.hypot(ride.x, ride.z), `back on its own way, ${label}`).toBeLessThan(.02)
  }
})

it('come by a vehicle parked on a ledge too narrow for both on the uphill side, whichever side they walk, and never out over the drop', () => {
  // Five and six metres of ledge, with rock above and nothing below; and the same with a drop on either hand, where the brink is as far as they go.
  // A Buggy, and a landed jet, the widest there is, which leaves no room at all.
  for (const hull of [2.2, 3.6]) for (const width of [5, 6]) for (const rock of [true, false]) for (const scale of [1, .55]) for (const place of [-1.6, -.8, -.3, 0, .3, .8, 1.6]) for (const speed of [.5, 1.6]) for (const from of [14, 4]) {
    const edge = width / 2, height = (z: number) => z < -edge ? -20 : z > edge ? rock ? 1.2 * (z - edge) : -20 : 0
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), radius = MOUNTAIN_GOAT.radius * scale
    const label = `a goat of ${scale}, ${place} m off the middle at ${speed} m/s, ${width} m of ledge ${rock ? 'under rock' : 'on a ridge'}, ${from} m off as one of ${hull} m parks`
    let nearest = Infinity, outermost = Infinity, lowest = Infinity
    for (let k = 0; k < ((from + 8) / speed + 8) / FRAME; k++) {
      Object.assign(pose, { x: speed * k * FRAME - from, z: place, speed })
      stand(pose, scale, speed * k * FRAME)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      nearest = Math.min(nearest, Math.hypot(pose.x + ride.x, place + ride.z))
      outermost = Math.min(outermost, edge + place + ride.z, rock ? Infinity : edge - place - ride.z)
      lowest = Math.min(lowest, ride.y)
    }
    // Its hull is a circle round the whole of it. Where the ledge has no more room than that, they brush the circle by a hand or two.
    // A driver who parks four metres in front of one on such a ledge leaves it no time for even that.
    if (from > 4 && hull < edge) expect(nearest, `metres from its middle, ${label}`).toBeGreaterThan(hull - .3)
    expect(outermost, `metres inside the brink, ${label}`).toBeGreaterThan(0)
    expect(lowest, `metres below its ledge, ${label}`).toBeGreaterThan(-.05)
    expect(Math.hypot(ride.x, ride.z) + ride.lift, `back on its own way, ${label}`).toBeLessThan(.02)
  }
})

it('are not pushed off a five metre ledge by the widest vehicles there are, parked or driven', () => {
  // The Behemoths and Leviathans as they are built, so one that grows is held to this too.
  const built = new Map<number, number>()
  for (const kind of ['omega', 'cyber'] as const) for (const { id, name } of vehicleConfigs(kind, { includeLabOnly: true })) if (name === 'Behemoth' || name === 'Leviathan') {
    const { game, terrain } = harness()
    const { beam, long } = createVehicle(game, terrain, kind, new THREE.Vector3(0, 2, 0), 0, id).standingPlan()
    built.set(hullOver(beam), long)
  }
  expect(Math.max(...built.keys()), 'metres, the widest').toBeGreaterThan(2)
  const edge = 2.5, radius = MOUNTAIN_GOAT.radius
  // Rock above and nothing below, or a drop on either hand; the goat stands there, or walks with it or toward it.
  for (const [hull, long] of built) for (const rock of [true, false]) for (const walk of [0, 1, -1]) for (const line of [-.6, 0, .6]) for (const speed of [0, 1.6, 5]) for (const place of [-1.6, 0, 1.6]) {
    if (walk === speed) continue
    const height = (z: number) => z < -edge ? -20 : z > edge ? rock ? 1.2 * (z - edge) : -20 : 0, ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: walk || 1, hz: 0 })
    let through = Infinity, stood = Infinity, held = Infinity, lowest = Infinity
    for (let k = 0; k < 26 / FRAME; k++) {
      const t = k * FRAME - 12, x = speed * t
      Object.assign(pose, { x: walk * t, z: place, speed: Math.abs(walk) })
      stand(pose, 1, k * FRAME * Math.abs(walk))
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: line, vx: speed, vz: 0, hull, long }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      const z = place + ride.z, inside = Math.min(edge + z, rock ? Infinity : edge - z)
      held = Math.min(held, inside); lowest = Math.min(lowest, ride.y)
      if (!ride.lift) stood = Math.min(stood, inside)
      if (Math.abs(pose.x + ride.x - x) < 1.8) through = Math.min(through, Math.abs(z - line))
    }
    const label = `a hull of ${hull.toFixed(2)} m ${line} m off the middle at ${speed} m/s, a goat ${place} m off it walking at ${walk}, ${rock ? 'under rock' : 'on a ridge'}`
    expect(stood, `metres inside the brink on its feet, ${label}`).toBeGreaterThan(.2)
    // One driven along the very brink leaves no ledge at all: there its bubble holds it at the edge while that goes by.
    expect(held, `metres inside the brink in its bubble, ${label}`).toBeGreaterThan(speed ? -.3 : .2)
    // Out there it may come down to where a hoof on the slope of the brink would be, and no lower.
    expect(lowest, `metres below its ledge, ${label}`).toBeGreaterThan(speed ? -.4 : -.05)
    // Its middle is outside the wheels (hullOver). With no room on the ledge for both it brushes them, sooner than go over the edge.
    expect(through, `metres off its line, ${label}`).toBeGreaterThan(.75 * hull - .15)
    expect(Math.hypot(ride.x, ride.z) + ride.lift, `back in its place, ${label}`).toBeLessThan(.02)
  }
})

it('standing by a parked vehicle, walk round it when they set off toward it, on their own feet', () => {
  const hull = 2.2, turn = Math.PI / 5, setsOff = 12
  for (const scale of [1, .55]) for (const from of [2.3, 3, 4.5]) for (const place of [-1, 0, .6]) for (const speed of [.6, 1, 1.6]) for (let way = 0; way < 2; way++) {
    const ride = newBubbleRide(), pose = newCreaturePose(4), radius = MOUNTAIN_GOAT.radius * scale, label = `a goat of ${scale}, ${from} m short of it and ${place} m off the middle, at ${speed} m/s`
    // Past it to the far side and on, along a line that does not follow either axis.
    const hx = Math.cos(way * turn), hz = Math.sin(way * turn), gone = (t: number) => { const s = Math.max(0, t - setsOff); return -from + speed * (s < 1 ? s * s / 2 : s - .5) }
    const seat = (t: number) => ({ x: hx * gone(t) - hz * place, z: hz * gone(t) + hx * place })
    let nearest = Infinity, highest = 0, askew = 0
    for (let k = 0; k < (setsOff + 10 / speed + 8) / FRAME; k++) {
      const t = k * FRAME, along = gone(t)
      Object.assign(pose, seat(t), { hx, hz, speed: (along - gone(t - FRAME)) / FRAME })
      stand(pose, scale, along + from)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true, way: wayAhead(seat, t), now: t },
        [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, () => 0)
      nearest = Math.min(nearest, Math.hypot(pose.x + ride.x, pose.z + ride.z))
      highest = Math.max(highest, ride.lift)
      if (t > setsOff && Math.abs(along) < hull) askew = Math.max(askew, Math.abs(ride.turn))
    }
    expect(highest, `metres off the ground, ${label}`).toBe(0)
    expect(askew, `radians off the way it walks, beside it, ${label}`).toBeLessThan(.5)
    expect(nearest, `metres from its middle, ${label}`).toBeGreaterThan(hull - .1)
    expect(Math.hypot(ride.x, ride.z), `back on its own way, ${label}`).toBeLessThan(.02)
  }
})

it('whose way bends about a parked vehicle keep outside it all the way', () => {
  const hull = 2.2, setsOff = 12
  for (const [r, bend] of [[2, 140], [3, 70], [3, 140], [4, 50], [4, 100]]) for (const speed of [1, 1.6, 2.4]) {
    // Most of a circle, with the vehicle parked on it.
    const at = bend * Math.PI / 180, end = 1.6 * Math.PI, ride = newBubbleRide(), pose = newCreaturePose(4)
    const round = (t: number) => { const s = Math.max(0, t - setsOff); return Math.min(end, speed * (s < 1 ? s * s / 2 : s - .5) / r) }
    const seat = (t: number) => ({ x: r * (Math.cos(round(t)) - Math.cos(at)), z: r * (Math.sin(round(t)) - Math.sin(at)) })
    let nearest = Infinity, highest = 0
    for (let k = 0; k < 34 / FRAME; k++) {
      const t = k * FRAME, a = round(t)
      Object.assign(pose, seat(t), { hx: -Math.sin(a), hz: Math.cos(a), speed: r * (a - round(t - FRAME)) / FRAME })
      stand(pose, 1, r * a)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true, way: wayAhead(seat, t), now: t },
        [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, () => 0)
      nearest = Math.min(nearest, Math.hypot(pose.x + ride.x, pose.z + ride.z))
      highest = Math.max(highest, ride.lift)
    }
    const label = `a bend of ${r} m with it ${bend} degrees round, at ${speed} m/s`
    expect(nearest, `metres from its middle, ${label}`).toBeGreaterThan(hull)
    expect(highest, `metres off the ground, ${label}`).toBe(0)
  }
})

it('make way for a second vehicle while they walk round a parked one, whichever they hear of first', () => {
  // It comes along the very line they take round the first, or a little outside it, from ahead or from behind.
  const hull = 2.2, radius = MOUNTAIN_GOAT.radius
  for (const speed of [.6, 1.6]) for (const place of [-.8, .3]) for (const fast of [-6, -1.5, 3]) for (const meet of [-3, 0, 1]) for (const outside of [0, .6]) for (const first of [true, false]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), when = (12 + meet) / speed, lane = Math.sign(place) * (hull + radius + outside)
    let through = Infinity, afoot = Infinity, nearest = Infinity
    for (let k = 0; k < (when + 6) / FRAME; k++) {
      const t = k * FRAME, x = meet + fast * (t - when)
      Object.assign(pose, { x: speed * t - 12, z: place, speed })
      stand(pose, 1, speed * t)
      const parked = { id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }, driven = { id: 8, x, y: 0, z: lane, vx: fast, vz: 0, hull }
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true }, first ? [parked, driven] : [driven, parked], FRAME, (a, b) => b - a, () => 0)
      if (Math.abs(pose.x + ride.x - x) < 1.8) through = Math.min(through, Math.abs(place + ride.z - lane))
      const off = Math.hypot(pose.x + ride.x, place + ride.z)
      nearest = Math.min(nearest, off)
      if (!ride.lift) afoot = Math.min(afoot, off)
    }
    const label = `one at ${fast} m/s that meets a goat at ${speed} m/s ${meet} m on, ${outside} m outside its way, ${first ? 'after' : 'before'} the parked one`
    // It may brush the circle about the parked one, and its bubble may take it over an edge of that, but not into the vehicle itself.
    expect(nearest, `metres from the middle of the parked one, ${label}`).toBeGreaterThan(.75 * hull)
    expect(afoot, `metres on its feet from the middle of the parked one, ${label}`).toBeGreaterThan(hull - .25)
    // Its sides are at three quarters of its hull's radius (FLANK in bubbleRide.ts).
    expect(through, `metres off the line of ${label}`).toBeGreaterThan(.75 * hull)
  }
})

it('go home round a parked vehicle that is in between, not through it, and stand beside one that has taken their place', () => {
  // A Buggy, and a landed jet, which takes the kid the longest to get across.
  // On open ground; and on a ledge too narrow to go round by, where only its bubble gets it past.
  const narrow = (z: number) => Math.abs(z) > 2 ? -20 : 0
  for (const hull of [2.2, 3.6]) for (const scale of [1, .5]) for (const ledge of [false, true]) for (const own of [hull + 1, .5]) for (const aside of [-.6, .3, 1.2]) {
    const radius = MOUNTAIN_GOAT.radius * scale, land = ledge ? narrow : () => 0
    // It was carried to the far side, and the vehicle that did that has gone.
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { x: own, z: aside, hx: 1, hz: 0 })
    Object.assign(ride, { x: -hull - 1 - own, px: own, pz: aside })
    for (const hoof of ride.hooves) hoof.x = ride.x
    let nearest = Infinity
    for (let k = 0; k < 50 / FRAME; k++) {
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true }, [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => land(aside + dz) - land(aside))
      if (!ride.lift) nearest = Math.min(nearest, Math.hypot(own + ride.x, aside + ride.z))
    }
    const label = `a goat of ${scale}, a hull of ${hull} m, its place ${own} m on and ${aside} m aside, ${ledge ? 'on a narrow ledge' : 'in the open'}`
    expect(nearest, `metres on its feet from its middle, ${label}`).toBeGreaterThan(hull)
    if (own > hull) expect(Math.hypot(ride.x, ride.z), `home, ${label}`).toBeLessThan(.02)
  }
})

it('whose walk ends beside a parked vehicle stand where there is ground, and not out over the drop', () => {
  // A ledge with rock above it, or a ridge with a drop on either hand, and a vehicle that leaves little of it or none.
  for (const scale of [1, .55]) for (const hull of [2.2, 3.6]) for (const rock of [true, false]) for (const place of [-1.6, 0, 1.6]) for (const end of [-1.5, 0, 1]) {
    const width = 5, edge = width / 2, height = (z: number) => z < -edge ? -20 : z > edge ? rock ? 1.2 * (z - edge) : -20 : 0, speed = 1.6
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), radius = MOUNTAIN_GOAT.radius * scale, seat = (t: number) => ({ x: Math.min(end, end - 10 + speed * t), z: place })
    let outermost = Infinity, lowest = Infinity
    for (let k = 0; k < 32 / FRAME; k++) {
      const t = k * FRAME, at = seat(t)
      Object.assign(pose, at, { speed: at.x < end ? speed : 0 }); stand(pose, scale, speed * t)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true, way: wayAhead(seat, t), now: t },
        [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      outermost = Math.min(outermost, edge + place + ride.z, rock ? Infinity : edge - place - ride.z); lowest = Math.min(lowest, ride.y)
    }
    const label = `a goat of ${scale} that stops ${end} m on and ${place} m off the middle of a hull of ${hull} m, ${width} m of ledge ${rock ? 'under rock' : 'on a ridge'}`
    expect(outermost, `metres inside the brink, ${label}`).toBeGreaterThan(0)
    expect(lowest, `metres below its ledge, ${label}`).toBeGreaterThan(-.05)
    expect(ride.lift, `still in the air, ${label}`).toBe(0)
    expect(Math.hypot(end + ride.x, place + ride.z), `metres from its middle, ${label}`).toBeGreaterThan(hull)
  }
})

it('never step aside into a trunk or a wall, and stay where they are when nothing near is clear', () => {
  const beside = (x: number, z: number, r: number) => Math.hypot(x, z - 1.9) > .6 + r, between = (_: number, z: number, r: number) => Math.abs(z) < .8 + r
  let round = 0
  for (const [name, clear] of [['a trunk on one side', beside], ['a wall on either side', (x: number, z: number) => between(x, z, 0)]] as const) for (const scale of [1, .5]) for (const line of [-.4, 0, .4]) for (const speed of [1.6, 5, 12]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), radius = MOUNTAIN_GOAT.radius * scale
    let furthest = 0, trunk = Infinity, passed = Infinity
    stand(pose, scale)
    for (let k = 0; k < 24 / FRAME; k++) {
      const x = -14 + speed * k * FRAME
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true, clear },
        [{ id: 7, x, y: 0, z: line, vx: speed, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, () => 0)
      furthest = Math.max(furthest, Math.hypot(ride.x, ride.z)); trunk = Math.min(trunk, Math.hypot(ride.x, ride.z - 1.9))
      if (Math.abs(x - ride.x) < 1.8) passed = Math.min(passed, Math.abs(ride.z - line))
    }
    const label = `${name}, a goat of ${scale}, a vehicle ${line} m off its line at ${speed} m/s`
    if (name === 'a trunk on one side') {
      expect(trunk, `metres from the middle of the trunk, ${label}`).toBeGreaterThan(.6 + .5 * radius)
      if (passed > 1.1) round++
    } else expect(furthest, `metres off its place, ${label}`).toBeLessThan(.8)
    expect(Math.hypot(ride.x, ride.z) + ride.lift, `back in its place, ${label}`).toBeLessThan(.02)
  }
  expect(round, 'out of the way on the side with no trunk').toBeGreaterThan(9)
})

it('come in to their own line to walk on past a cliff, and are not taken into it beside that', () => {
  let made = 0
  for (const scale of [1, .5]) for (const pace of [.5, .9]) for (const behind of [8, 12, 16]) for (const speed of [3, 5, 12]) {
    // The wall begins three metres on, to the side it steps to. Its own line goes by it.
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0, speed: pace }), radius = MOUNTAIN_GOAT.radius * scale
    const clear = (x: number, z: number, r: number) => z < 1.2 - r || x < 3 - r
    let inside = 0, out = 0
    for (let k = 0; k < 20 / FRAME; k++) {
      const t = k * FRAME
      pose.x = pace * t
      stand(pose, scale, pace * t)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale, ahead: 2.4, pace: 1, least: .5, field: true, clear },
        [{ id: 7, x: speed * t - behind, y: 0, z: -.3, vx: speed, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, () => 0)
      if (!clear(pose.x + ride.x, ride.z, .3 * scale)) inside += FRAME
      out = Math.max(out, ride.z)
    }
    if (out > 1.2) made++
    expect(inside, `seconds inside the wall, a goat of ${scale} at ${pace} m/s, a vehicle ${behind} m behind at ${speed} m/s`).toBe(0)
  }
  expect(made, 'stepped aside further out than the wall').toBeGreaterThan(9)
})

it('come down beside a vehicle that lifted them and then stopped, and do not hang there', () => {
  let lifted = 0
  for (const scale of [1, .5]) for (const hull of [2.2, 3.6]) for (const line of [-1, 0, .8]) for (const stop of [-1.5, 0, 1.5]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }), speed = 16
    let aloft = 0, up = false, rise = 0
    stand(pose, scale)
    for (let k = 0; k < 18 / FRAME; k++) {
      const x = Math.min(stop, speed * (k * FRAME - 6)), halted = x === stop, was = ride.lift
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: line, vx: halted ? 0 : speed, vz: 0, hull }], FRAME, (a, b) => b - a, () => 0)
      up ||= ride.lift > 0
      rise = Math.max(rise, (ride.lift - was) / FRAME)
      if (halted && ride.lift > .05) aloft += FRAME
    }
    if (up) lifted++
    expect(rise, 'm/s, picked up and not shot up').toBeLessThan(1.5 * RAISE)
    expect(aloft, `seconds in the air beside it, a goat of ${scale}, a hull of ${hull} m that stops ${stop} m on, ${line} m off its line`).toBeLessThan(2)
  }
  expect(lifted, 'picked up at all').toBeGreaterThan(5)
})

it('do not float home into a vehicle that has stopped where they stood', () => {
  // Two of them, one behind the other. The first has the goat out over the drop in its bubble; the second stops on its place and never comes near it.
  let left = 0
  for (const scale of [1, .5]) for (const width of [2.4, 40]) for (const place of [-.6, 0, .6]) for (const later of [.5, 1.5]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { z: place, hx: 1, hz: 0 }), height = (z: number) => Math.abs(z) > width / 2 ? -20 : 0
    const speed = 6, wide = 3.6, hull = 1.9
    let first: number | undefined
    stand(pose, scale)
    for (let k = 0; k < 40 / FRAME; k++) {
      const x = speed * (k * FRAME - 4), behind = Math.min(0, x - speed * later - wide - hull)
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: 0, vx: speed, vz: 0, hull: wide }, { id: 8, x: behind, y: 0, z: 0, vx: behind < 0 ? speed : 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      if (behind === 0) first ??= ride.lift > 0 ? ride.id : 0
    }
    if (first === 7) left++
    const label = `a goat of ${scale}, ${place} m off the middle of a ledge of ${width} m, the second ${later} s behind`
    expect(ride.lift, `still in the air, ${label}`).toBe(0)
    expect(Math.hypot(ride.x, place + ride.z), `metres from the middle of the one that stopped, ${label}`).toBeGreaterThan(.75 * hull)
    expect(Math.abs(place + ride.z), `metres off the middle of its ledge, ${label}`).toBeLessThan(width / 2)
  }
  expect(left, 'up in the bubble for the first as the second stops').toBeGreaterThan(3)
})

it('do not squeeze between two vehicles parked side by side, nor tread on the spot there', () => {
  for (const scale of [1, .5]) for (const hull of [2, 3.6]) for (const apart of [1, 1.8, 2.2, 2.6]) for (const turned of [false, true]) for (const [from, to] of [[0, .2], [-1, 4]]) {
    // Straight through between them, and over to one side: which of them it comes to first is not to matter.
    const own = 1.5 * hull + 1, start = from * hull / 2, aside = to * hull / 2, ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { x: own, z: aside, hx: 1, hz: 0 }), parked = [-1, 1].map((s, i) => ({ id: 7 + i, x: 0, y: 0, z: s * apart * hull / 2, vx: 0, vz: 0, hull }))
    if (turned) parked.reverse()
    Object.assign(ride, { x: -2 * own, z: start - aside, px: own, pz: aside })
    for (const hoof of ride.hooves) Object.assign(hoof, { x: ride.x, z: ride.z })
    let nearest = Infinity, trod = 0, x = 0, z = 0
    for (let k = 0; k < 50 / FRAME; k++) {
      const was = { x: ride.x, z: ride.z }
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true }, parked, FRAME, (a, b) => b - a, () => 0)
      if (!ride.lift) nearest = Math.min(nearest, ...parked.map(v => Math.hypot(own + ride.x, aside + ride.z - v.z)))
      if (k < 40 / FRAME) { x = ride.x; z = ride.z } else trod += Math.hypot(ride.x - was.x, ride.z - was.z)
    }
    const label = `a goat of ${scale}, two hulls of ${hull} m ${apart} of that apart, its place ${aside} m aside`
    expect(nearest, `metres on its feet from the middle of either, ${label}`).toBeGreaterThan(hull)
    expect(trod - Math.hypot(ride.x - x, ride.z - z), `metres walked to get nowhere, ${label}`).toBeLessThan(.3)
  }
})

it('make up their mind which way to go round, and do not dither', () => {
  // A vehicle that stops where it leaves them nowhere to stand but further along the ledge, as far one way as the other.
  for (const scale of [1, .5]) for (const width of [3, 5]) for (const rock of [true, false]) for (const place of [-.6, 0, 1]) for (const line of [-.7, 0]) for (const speed of [4, 16]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { z: place, hx: 1, hz: 0 }), hull = 3.6
    const height = (z: number) => z < -width / 2 ? -20 : z > width / 2 ? rock ? 1.2 * (z - width / 2) : -20 : 0
    let turns = 0, vx = 0, vz = 0
    stand(pose, scale)
    for (let k = 0; k < 24 / FRAME; k++) {
      const x = Math.min(0, speed * (k * FRAME - 4)), was = { x: ride.x, z: ride.z }
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: line, vx: x < 0 ? speed : 0, vz: 0, hull }], FRAME, (a, b) => b - a, (_, dz) => height(place + dz) - height(place))
      const ux = ride.x - was.x, uz = ride.z - was.z
      if (Math.hypot(ux, uz) < .1 * FRAME) continue
      if (ux * vx + uz * vz < 0) turns++
      vx = ux; vz = uz
    }
    const label = `a goat of ${scale} ${place} m off the middle of ${width} m of ledge ${rock ? 'under rock' : 'on a ridge'}, a vehicle at ${speed} m/s that stops ${line} m off it`
    expect(turns, `times it turned back, ${label}`).toBeLessThan(4)
    // And it got somewhere: on its feet, on the ledge, beside the vehicle and not in it.
    expect(ride.lift, `still in the air, ${label}`).toBe(0)
    expect(Math.hypot(ride.x, place + ride.z - line), `metres from the middle of the vehicle, ${label}`).toBeGreaterThan(.75 * hull)
    expect(Math.min(width / 2 + place + ride.z, rock ? Infinity : width / 2 - place - ride.z), `metres inside the brink, ${label}`).toBeGreaterThan(0)
  }
})

it('turn to walk home, and do not back up as they graze', () => {
  // They gave a passing vehicle half a metre or so.
  for (const scale of [1, .5]) for (const line of [1.8, 2, 2.2]) for (const face of [0, 1.6, 3.1, 4.7]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: Math.cos(face), hz: Math.sin(face) }), reach = line * (.5 + .5 * scale)
    let backed = 0, moved = 0
    stand(pose, scale)
    for (let k = 0; k < 40 / FRAME; k++) {
      const x = k * FRAME * 2 - 20, was = { x: ride.x, z: ride.z }, way = face + ride.turn
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: reach, vx: 2, vz: 0, hull: 2.2 }], FRAME, (a, b) => b - a, () => 0)
      moved = Math.max(moved, Math.hypot(ride.x, ride.z))
      if (x > 6) backed += Math.max(0, -(Math.cos(way) * (ride.x - was.x) + Math.sin(way) * (ride.z - was.z)))
    }
    const label = `a goat of ${scale} that faced ${face}, a vehicle ${reach} m off it`
    expect(moved, `made room, ${label}`).toBeGreaterThan(.05)
    expect(backed, `metres it backed up, ${label}`).toBeLessThan(.3)
    expect(Math.hypot(ride.x, ride.z), `metres from its place, ${label}`).toBeLessThan(.02)
  }
})

it('turn before they walk, whichever way they stood', () => {
  // With time to spare, out of a slow vehicle's way and home again. None goes at a walk with its side or its back to the way it goes.
  for (const scale of [1, .5]) for (const line of [-1, .1, 1]) for (const face of [0, .8, 1.6, 3.1, 4.7]) {
    const ride = newBubbleRide(), pose = Object.assign(newCreaturePose(4), { hx: Math.cos(face), hz: Math.sin(face) })
    let fastest = 0, moved = 0
    stand(pose, scale)
    for (let k = 0; k < 40 / FRAME; k++) {
      const x = k * FRAME - 10, was = { x: ride.x, z: ride.z }, way = face + ride.turn
      stepBubbleRide(ride, pose, { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius: MOUNTAIN_GOAT.radius * scale, scale, ahead: 2.4, pace: 1, least: .5, field: true },
        [{ id: 7, x, y: 0, z: line, vx: 1, vz: 0, hull: 2.2 }], FRAME, (a, b) => b - a, () => 0)
      const vx = (ride.x - was.x) / FRAME, vz = (ride.z - was.z) / FRAME, speed = Math.hypot(vx, vz)
      moved = Math.max(moved, Math.hypot(ride.x, ride.z))
      // Once the vehicle has gone by, nothing hurries it.
      if (x > 6 && speed > .01 && (Math.cos(way) * vx + Math.sin(way) * vz) / speed < .6) fastest = Math.max(fastest, speed)
    }
    const label = `a goat of ${scale} that faced ${face}, a vehicle ${line} m off it`
    expect(moved, `metres it made way, ${label}`).toBeGreaterThan(.6)
    // Its own walk home is .7 for a grown one, and slower on a kid's legs.
    expect(fastest, `metres a second, sideways or backwards on its way home, ${label}`).toBeLessThan(.5 * Math.sqrt(scale))
  }
})

it('walk round a parked vehicle side by side, not on one spot', () => {
  const hull = 2.2, radius = MOUNTAIN_GOAT.radius
  for (const speed of [.6, 1, 1.6]) for (const gap of [1, 1.8]) for (const inner of [-1.6, .1, 1]) for (const lag of [0, .4]) {
    const places = [inner, inner + gap], rides = places.map(newBubbleRide), poses = places.map(() => Object.assign(newCreaturePose(4), { hx: 1, hz: 0 }))
    let closest = Infinity, nearest = Infinity
    for (let k = 0; k < (20 / speed + 4) / FRAME; k++) {
      const own = places.map((z, i) => ({ x: speed * k * FRAME - 12 - i * lag, z })), band = own.map(({ x, z }, i) => ({ x: x + rides[i].x, z: z + rides[i].z, ownX: x, ownZ: z, radius }))
      for (const i of places.keys()) {
        Object.assign(poses[i], own[i], { speed })
        stand(poses[i], 1, speed * k * FRAME)
        stepBubbleRide(rides[i], poses[i], { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true, band, self: i },
          [{ id: 7, x: 0, y: 0, z: 0, vx: 0, vz: 0, hull }], FRAME, (a, b) => b - a, () => 0)
      }
      closest = Math.min(closest, Math.hypot(band[0].x - band[1].x, band[0].z - band[1].z))
      nearest = Math.min(nearest, ...band.map(at => Math.hypot(at.x, at.z)))
    }
    const label = `${gap} m abreast at ${speed} m/s, the first ${inner} m off the middle, the second ${lag} m behind`
    expect(closest, `metres between them, ${label}`).toBeGreaterThan(1.1 * radius)
    expect(nearest, `metres from its middle, ${label}`).toBeGreaterThan(hull)
  }
})

it('let no leg snap as they change from their own stride to making way and back', () => {
  // A hoof can leave its own stride for the one that makes way, and go back to it, on the ground or in the air. However quick a
  // leg is then, it goes a fraction as far in a sixteenth of the time. A jump is as long in any frame.
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear)
  const hill: CreatureGround = x => .15 * x, seat = newCreaturePose(4), epoch = 1_800_000_000
  let met = 0
  for (const [m, member] of plan.groups[0].members.entries()) {
    const { species, scale } = member.spec, root = new THREE.Group()
    root.scale.setScalar(scale)
    const bones = goatSkeleton(root, species.legs, trunkHeight(member), { hump: 1, head: 1 })
    const rig = { root, trunk: bones.trunk, legs: bones.limbs, fold: limits.fold, tread: hill }
    // The hoof, and the joint above it where the leg folds. The elbow above that is the rig's to find.
    const joints = bones.limbs.flatMap(limb => [limb.cannon, limb.foot]), at = new THREE.Vector3()
    const walks = (t: number) => { creaturePose(plan, 0, m, t, hill, seat); return seat.speed > .3 && seat.speed < 2.2 }
    let began = epoch
    while (![0, 1, 2, 3, 4].every(s => walks(began + s))) began += .5
    /** The furthest any of them goes in one frame, with a vehicle that stops beside the goat, or drives on past it. */
    const furthest = (frame: number, speed: number, stops: boolean, late: number) => {
      const ride = newBubbleRide(), pose = newCreaturePose(4), were = joints.map(() => new THREE.Vector3())
      walks(began + 3)
      const { x: gx, z: gz, hx, hz } = seat, most = { far: 0, says: '' }, stride = seat.feet.map(() => 0)
      for (let k = 0; k * frame < 6; k++) {
        const t = k * frame, brakes = stops ? Math.max(0, t - 2 - late) : 0, v = Math.max(0, speed - 4 * brakes)
        const gone = v > 0 ? speed * t - 2 * brakes ** 2 : speed * (2 + late) + speed ** 2 / 8, along = gone - speed * (3 + late)
        creaturePose(plan, 0, m, began + t, hill, pose)
        for (const [i, foot] of pose.feet.entries()) stride[i] = foot.swing
        const x = gx - hz * along + .4 * hx, z = gz + hx * along + .4 * hz, here = hill(pose.x, pose.z)
        if (stepBubbleRide(ride, pose, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: false },
          [{ id: 7, x, y: pose.y, z, vx: -hz * v, vz: hx * v, hull: 2 }], k ? frame : 0, (a, b) => b - a, (dx, dz) => hill(pose.x + dx, pose.z + dz) - here)) applyBubbleRide(ride, member, hill, pose)
        met += Number(ride.hooves.some((hoof, i) => hoof.free && hoof.step < 1 && stride[i] > 0))
        applyCreaturePose(rig, member, pose); applyCreatureLegs(rig, member, pose); root.updateMatrixWorld(true)
        for (const [j, joint] of joints.entries()) {
          const far = were[j].distanceTo(at.setFromMatrixPosition(joint.matrixWorld))
          if (k && far > most.far) { most.far = far; most.says = `${joint.name}, ${far.toFixed(3)} m at ${t.toFixed(3)} s, step ${ride.hooves.map(hoof => hoof.step.toFixed(2))}, stride ${stride.map(w => w.toFixed(2))}` }
          were[j].copy(at)
        }
      }
      return most
    }
    for (const [speed, stops, late] of [[2, false, 0], [4, true, .29], [6, true, .13]] as const) {
      const frame = furthest(1 / 60, speed, stops, late), quick = furthest(1 / 960, speed, stops, late)
      expect.soft(quick.far / frame.far, `goat ${m}, a vehicle at ${speed} m/s that ${stops ? 'stops' : 'drives on'}, ${late} s late: ${quick.says}`).toBeLessThan(.5)
    }
  }
  expect(met, 'frames with a hoof in the air for making way while its own stride has the foot up').toBeGreaterThan(500)
}, 60_000)

it('put no hoof somewhere else at once as their bubble picks them up and sets them down, or as a bound ends', () => {
  // On level ground, with the bubble on as it is in the game, at any moment of a band's round. In frames this short no hoof goes far, so one
  // that is drawn elsewhere in the next has jumped: with the field's pick-up it was .35 m, set down .15 m, all of it seen by whoever drives by.
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), level: CreatureGround = () => 0, epoch = 1_800_000_000, dt = 1 / 240
  const own = newCreaturePose(4), pose = newCreaturePose(4), was = newCreaturePose(4), ownWas = newCreaturePose(4), { members, cycle } = plan.groups[0]
  // As the game has it, across the edge of the map.
  const wraps = (from: number, to: number) => wrapDelta(from, to, data.size)
  const drives = [[2, 3, Infinity], [6, 3, Infinity], [.3, 6, Infinity], [3, 3, 7]] as const
  let lifted = 0, set = 0, leapt = 0
  for (const [m, member] of members.entries()) {
    const { species, scale } = member.spec, worst = { along: 0, up: 0, body: 0 }, says = { along: '', up: '', body: '' }
    for (let from = epoch + m; from < epoch + cycle; from += 13) for (const [d, [speed, near, leaves]] of drives.entries()) {
      const ride = newBubbleRide(), side = (from - epoch) % 2 ? 1 : -1
      creaturePose(plan, 0, m, from + 3, level, own)
      const { hx, hz } = own, gx = own.x + .4 * hx, gz = own.z + .4 * hz
      let up = false, bound = false
      for (let k = 0; k < 10 / dt; k++) {
        // It drives past, or it stops beside them and backs off again.
        const t = k * dt, parks = leaves < Infinity, v = !parks || t < near ? speed : t < leaves ? 0 : -speed, gone = !parks || t < near ? speed * (t - near) : t < leaves ? 0 : -speed * (t - leaves)
        for (const at of [own, pose]) creaturePose(plan, 0, m, from + t, level, at)
        const { x: beforeX, z: beforeZ } = ride, high = ride.lift
        if (stepBubbleRide(ride, pose, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: true },
          [{ id: 7, x: gx - side * hz * gone, y: 0, z: gz + side * hx * gone, vx: -side * hz * v, vz: side * hx * v, hull: 2 }], k ? dt : 0, wraps, () => 0)) applyBubbleRide(ride, member, level, pose)
        const carried = Math.hypot(ride.x - beforeX, ride.z - beforeZ) + Math.abs(ride.lift - high)
        lifted += Number(!up && ride.lift > 0); set += Number(up && ride.lift === 0); up = ride.lift > 0
        const leaps = own.moving && own.gait?.bound !== undefined
        leapt += Number(bound && !leaps && (ride.x !== 0 || ride.z !== 0)); bound = leaps
        const note = (kind: keyof typeof worst, far: number, i?: number) => { if (far > worst[kind]) { worst[kind] = far; says[kind] = `drive ${d}, side ${side}, ${from - epoch} s into its round, at ${t.toFixed(3)} s${i === undefined ? '' : `, hoof ${i}`}, lift ${ride.lift.toFixed(3)}` } }
        if (k > 1) {
          note('body', Math.abs(pose.y - was.y) - Math.abs(own.y - ownWas.y) - carried)
          for (const [i, foot] of pose.feet.entries()) {
            const then = was.feet[i], mine = own.feet[i], before = ownWas.feet[i], swung = Math.hypot(mine.x - before.x, mine.y - before.y, mine.z - before.z)
            note('along', Math.hypot(foot.x - then.x, foot.z - then.z) - swung - carried, i); note('up', Math.abs(foot.y - then.y) - swung - carried, i)
          }
        }
        for (const [from, to] of [[pose, was], [own, ownWas]] as const) { to.y = from.y; for (const [i, { x, y, z }] of from.feet.entries()) Object.assign(to.feet[i], { x, y, z }) }
      }
    }
    // A hoof that steps for a goat in a hurry goes nine metres a second at most, and up at two.
    expect.soft(worst.along, `metres a hoof of goat ${m} jumps, ${says.along}`).toBeLessThan(12 * dt)
    expect.soft(worst.up, `metres a hoof of goat ${m} jumps up or down, ${says.up}`).toBeLessThan(5 * dt)
    expect.soft(worst.body, `metres the body of goat ${m} jumps up or down, ${says.body}`).toBeLessThan(5 * dt)
  }
  expect(lifted, 'times they were picked up').toBeGreaterThan(20)
  expect(set, 'times they were set down').toBeGreaterThan(20)
  expect(leapt, 'times they came out of a bound off their place').toBeGreaterThan(5)
}, 60_000)

it('are drawn in the middle of their own step when first seen beside somebody, and are done with it when they stand at home again', () => {
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), level: CreatureGround = () => 0, epoch = 1_800_000_000
  const own = newCreaturePose(4), pose = newCreaturePose(4), { members, cycle } = plan.groups[0], wraps = (from: number, to: number) => wrapDelta(from, to, data.size)
  let seen = 0, rested = 0
  for (const [m, member] of members.entries()) {
    const { species, scale } = member.spec
    const goat = { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: false }
    let most = 0, says = '', busy = ''
    for (let from = epoch; from < epoch + cycle; from += .37) {
      for (const at of [own, pose]) creaturePose(plan, 0, m, from, level, at)
      if (own.feet.every(foot => foot.stance)) continue
      const ride = newBubbleRide()
      seen++
      if (stepBubbleRide(ride, pose, goat, [{ id: 7, x: own.x - 4 * own.hz, y: 0, z: own.z + 4 * own.hx, vx: 3 * own.hz, vz: -3 * own.hx, hull: 2 }], 1 / 60, wraps, () => 0)) applyBubbleRide(ride, member, level, pose)
      for (const [i, foot] of pose.feet.entries()) { const mine = own.feet[i], far = Math.hypot(foot.x - mine.x, foot.y - mine.y, foot.z - mine.z); if (far > most) { most = far; says = `${(from - epoch).toFixed(2)} s into its round, hoof ${i}` } }
    }
    expect.soft(most, `metres a hoof of goat ${m} is off its own step at first sight, ${says}`).toBeLessThan(.02)
    // A bubble that is thought to be still making way does not flash when it is touched.
    for (let from = epoch + 5 * m; from < epoch + 2 * cycle; from += 20) for (const speed of [3, 6]) {
      const ride = newBubbleRide()
      creaturePose(plan, 0, m, from + 3, level, own)
      const { x, z, hx, hz } = own
      let home = 0
      for (let k = 0; k < 24 / FRAME; k++) {
        const t = k * FRAME, gone = speed * (t - 3)
        creaturePose(plan, 0, m, from + t, level, pose)
        const on = stepBubbleRide(ride, pose, goat, [{ id: 7, x: x + .4 * hx - hz * gone, y: 0, z: z + .4 * hz + hx * gone, vx: -hz * speed, vz: hx * speed, hull: 2 }], k ? FRAME : 0, wraps, () => 0)
        home = !pose.moving && ride.x === 0 && ride.z === 0 && t > 8 ? home + FRAME : 0
        if (home > 3) { rested++; if (on) busy ||= `${from - epoch} s into its round, ${speed} m/s, at ${t.toFixed(2)} s` }
      }
    }
    expect.soft(busy, `goat ${m} is still making way`).toBe('')
  }
  expect(seen, 'moments with a hoof in the air').toBeGreaterThan(100)
  expect(rested, 'frames they stood at home').toBeGreaterThan(1000)
}, 60_000)

it('keep their height while they walk on turned aside, and do not sink to hooves their stride has left behind', () => {
  // On level ground, with someone who drives up beside them and stops, at every few seconds of a band's round. A leg that
  // cannot reach its hoof pulls the body down. Twice what its own walk lifts a hoof is as much as a hurried step may cost.
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), level: CreatureGround = () => 0, epoch = 1_800_000_000
  const own = newCreaturePose(4), { members, cycle } = plan.groups[0]
  let turned = 0
  for (const [m, member] of members.entries()) {
    const { species, scale } = member.spec, most = { sinks: 0, says: '' }
    for (let from = epoch; from < epoch + cycle; from += 5) for (const [side, along] of [[-1, 0], [1, .4]] as const) {
      const ride = newBubbleRide(), pose = newCreaturePose(4), SPEED = 4
      creaturePose(plan, 0, m, from + 3, level, own)
      const { hx, hz } = own, gx = own.x + along * hx, gz = own.z + along * hz
      let walked = 0
      for (let k = 0; k < 9 / FRAME; k++) {
        const t = k * FRAME, brakes = Math.max(0, t - 2), v = Math.max(0, SPEED - 4 * brakes), left = v > 0 ? SPEED * (2 - t) + 2 * brakes ** 2 + SPEED ** 2 / 8 : 0
        for (const at of [own, pose]) creaturePose(plan, 0, m, from + t, level, at)
        if (stepBubbleRide(ride, pose, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: false },
          [{ id: 7, x: gx - side * hz * left, y: 0, z: gz + side * hx * left, vx: side * hz * v, vz: -side * hx * v, hull: 2 }], k ? FRAME : 0, (a, b) => b - a, () => 0)) applyBubbleRide(ride, member, level, pose)
        // A bound throws the body about by itself. This is for a walk, half a second into it.
        walked = own.speed > .3 && own.speed < 2.2 ? walked + FRAME : 0
        if (walked < .5 || Math.cos(ride.turn) > .95) continue
        turned++
        if (own.y - pose.y > most.sinks) { most.sinks = own.y - pose.y; most.says = `${(from - epoch).toFixed(0)} s into its round, side ${side}, at ${t.toFixed(2)} s, turned ${ride.turn.toFixed(2)}` }
      }
    }
    expect.soft(most.sinks, `metres goat ${m} sinks, ${most.says}`).toBeLessThan(2 * species.walk.lift * scale)
  }
  expect(turned, 'frames they walked on turned aside').toBeGreaterThan(5000)
}, 60_000)

it('do not sink as they walk by someone who parks but never quite stands still', () => {
  // On level ground, for a vehicle that rolls on across their way too slowly to count as driving: they give way by a hand at a time, and
  // hooves change over between their own stride and that at any moment of a step. One sent to land in the wrong place draws the body down.
  // No walker goes lower than its own walk lifts a hoof. The deepest of 4650 such drives was .062 m at full size, at 30 frames a second
  // as at 120, and .076 m in any drive tried: that is a quarter less. With the wrong landings it was .35 m.
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), level: CreatureGround = () => 0, epoch = 1_800_000_000, dt = 1 / 60
  const own = newCreaturePose(4), pose = newCreaturePose(4), { members, cycle } = plan.groups[0]
  let walked = 0
  for (const [m, member] of members.entries()) {
    const { species, scale } = member.spec
    let most = 0, says = ''
    for (const along of [1.5, 3, 4]) for (const roll of [.1, .2, .3, .4, .45]) for (let from = epoch; from < epoch + cycle; from += 4) for (const side of [1, -1]) {
      creaturePose(plan, 0, m, from + 3, level, own)
      if (!own.moving || own.gait?.bound) continue
      const ride = newBubbleRide(), { hx, hz } = own, gx = own.x + along * hx, gz = own.z + along * hz
      for (let k = 0; k < 10 / dt; k++) {
        const t = k * dt, off = side * (2.5 - roll * t)
        for (const at of [own, pose]) creaturePose(plan, 0, m, from + t, level, at)
        if (!stepBubbleRide(ride, pose, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: false },
          [{ id: 7, x: gx - hz * off, y: 0, z: gz + hx * off, vx: hz * side * roll, vz: -hx * side * roll, hull: 2 }], k ? dt : 0, (a, b) => b - a, () => 0)) continue
        applyBubbleRide(ride, member, level, pose)
        // A bound throws the body about by itself.
        if (!own.moving || own.gait?.bound) continue
        walked++
        if (own.y - pose.y > most) { most = own.y - pose.y; says = `${from - epoch} s into its round, ${along} m on, rolling at ${roll} m/s from side ${side}, at ${t.toFixed(2)} s` }
      }
    }
    expect.soft(most, `metres goat ${m} sinks, ${says}`).toBeLessThan(species.walk.lift * scale)
  }
  expect(walked, 'frames they walked beside it').toBeGreaterThan(20_000)
}, 60_000)

it('always keep a hoof on the ground as they make way at a walk', () => {
  // On level ground, at every few seconds of a band's round, for someone who drives up beside them, stops, and drives off again.
  const { data, sampler, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), level: CreatureGround = () => 0, epoch = 1_800_000_000
  let made = 0
  for (const [m, member] of plan.groups[0].members.entries()) {
    const { species, scale } = member.spec
    let least = 4, says = ''
    for (let from = epoch; from < epoch + plan.groups[0].cycle; from += 9) for (const side of [-1, 1]) {
      const ride = newBubbleRide(), pose = newCreaturePose(4)
      creaturePose(plan, 0, m, from + 3, level, pose)
      const { x: gx, z: gz, hx, hz } = pose
      for (let k = 0; k < 12 / FRAME; k++) {
        const t = k * FRAME, v = t < 3 ? 3 : t < 7 ? 0 : -3, left = t < 3 ? 3 * (3 - t) : t < 7 ? 0 : 3 * (t - 7)
        creaturePose(plan, 0, m, from + t, level, pose)
        if (!stepBubbleRide(ride, pose, { legs: species.legs, walk: species.walk, radius: species.radius * scale, scale, ahead: goatAhead.def.default, pace: goatPace.def.default, least: goatHeed.def.default, field: false },
          [{ id: 7, x: gx - side * hz * left, y: 0, z: gz + side * hx * left, vx: side * hz * v, vz: -side * hx * v, hull: 2 }], k ? FRAME : 0, (a, b) => b - a, () => 0)) continue
        // A bound leaves the ground, that is what it is for.
        const bounds = pose.moving && pose.gait?.bound !== undefined
        applyBubbleRide(ride, member, level, pose)
        if (bounds) continue
        made++
        const down = pose.feet.filter(foot => foot.stance).length
        if (down < least) { least = down; says = `side ${side}, ${from - epoch} s into its round, at ${t.toFixed(2)} s` }
      }
    }
    expect.soft(least, `hooves goat ${m} has on the ground, ${says}`).toBeGreaterThan(0)
  }
  expect(made, 'frames they made way at a walk').toBeGreaterThan(5000)
}, 60_000)

it('hold their bodies as they are while they look where their way leads', () => {
  const { data, sampler, ground, clear } = worlds.get(894493)!, { plan } = planGoats(data, sampler, TUNING, clear), epoch = 1_800_000_000
  const plain = newCreaturePose(4), looked = newCreaturePose(4), soon = newCreaturePose(4), ride = newBubbleRide()
  for (const at of [ride, ...ride.hooves]) at.z = 1
  let most = 0, said = '', apart = 0
  for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) for (let t = epoch; t < epoch + band.cycle; t += 1.7) {
    for (const pose of [plain, looked]) {
      creaturePose(plan, g, m, t, ground, pose)
      if (pose === looked) for (const to of wayAhead(s => { creaturePose(plan, g, m, s, ground, soon); return soon }, t)) apart = Math.max(apart, Math.hypot(to.x - pose.x, to.z - pose.z))
      applyBubbleRide(ride, member, ground, pose)
    }
    const off = Math.max(Math.abs(plain.y - looked.y), Math.abs(plain.pitch - looked.pitch), Math.abs(plain.roll - looked.roll))
    if (off > most) { most = off; said = `band ${g} goat ${m} at ${(t - epoch).toFixed(1)} s` }
  }
  expect(apart, 'metres of the way they saw').toBeGreaterThan(5)
  expect(most, `the body moved because it looked ahead, ${said}`).toBe(0)
})

it('do not crowd together as they step aside', () => {
  // Three abreast, the vehicle's line through the first: all to one side, and still abreast.
  const radius = MOUNTAIN_GOAT.radius, places = [.2, 1.5, 2.6], rides = places.map(newBubbleRide), poses = places.map(() => newCreaturePose(4))
  let closest = Infinity
  for (let k = 0; k < 8 / FRAME; k++) {
    const band = places.map((place, i) => ({ x: rides[i].x, z: place + rides[i].z, ownX: 0, ownZ: place, radius }))
    for (const [i, place] of places.entries()) {
      Object.assign(poses[i], { x: 0, z: place })
      stepBubbleRide(rides[i], poses[i], { legs: MOUNTAIN_GOAT.legs, walk: MOUNTAIN_GOAT.walk, radius, scale: 1, ahead: 2.4, pace: 1, least: .5, field: true, band, self: i },
        [{ id: 7, x: 3 * (k * FRAME - 5), y: 0, z: 0, vx: 3, vz: 0, hull: 2 }], FRAME, (a, b) => b - a, () => 0)
    }
    for (let i = 1; i < places.length; i++) closest = Math.min(closest, band[i].z - band[i - 1].z)
  }
  expect(rides[0].z, 'the one in the way moved').toBeGreaterThan(.5)
  expect(closest, 'metres between neighbours').toBeGreaterThan(1.2 * radius)
})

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
function buggyAmongGoats(clear = worlds.get(SEEDS[0])!.clear) {
  const { data, sampler, ground } = worlds.get(SEEDS[0])!
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0
  setDayClock(() => clock)
  // As the game gives a buggy's size (Vehicle.standingPlan).
  const buggy: WorldPerson = { id: 7, x: 0, y: 0, z: 0, radius: 1.5, beam: 1.345, long: 2.1 }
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
    /** Go on to a time this goat is standing, far enough ahead that the animals' clock jumps there instead of gliding. */
    settle(m: number, skip = 200, least = 6) {
      clock += skip
      while (creatureStanding(plan, 0, m, clock + 1, seat) < least) clock += 1
      // Too far off for the kid to come and look at.
      camera.position.set(seat.x, ground(seat.x, seat.z) + 12, seat.z + 30)
    },
    /** Eight seconds before this goat sets off over even ground: where a vehicle parked in its way would be, and the way it will go. */
    inTheWay(m: number): { x: number; z: number; hx: number; hz: number } | undefined {
      const soon = newCreaturePose(4), until = clock + 4000
      for (clock += 200; clock < until; clock += .5) {
        const left = creatureStanding(plan, 0, m, clock, seat)
        if (left < 7.5 || left > 8) continue
        const { x, z } = seat, to = creaturePose(plan, 0, m, clock + left + 4, ground, soon) && soon, way = Math.hypot(to.x - x, to.z - z), hx = (to.x - x) / way, hz = (to.z - z) / way
        const at = { x: x + 2.5 * hx, z: z + 2.5 * hz, hx, hz }, even = [2, 4, 6].every(r => Array.from({ length: 12 }, (_, k) => k * Math.PI / 6)
          .every(a => Math.abs(ground(at.x + r * Math.cos(a), at.z + r * Math.sin(a)) - ground(at.x, at.z)) < .4 * r))
        if (!(way > 3) || !even) continue
        camera.position.set(x, ground(x, z) + 12, z + 30)
        return at
      }
      return undefined
    },
    /** The same, but to a time this goat is about to set off. */
    leaving(m: number, skip: number) {
      clock += skip
      for (let left = -1; left < 3 || left > 3.6; clock += .5) left = creatureStanding(plan, 0, m, clock + .5, seat)
      camera.position.set(seat.x, ground(seat.x, seat.z) + 12, seat.z + 30)
    },
  }
}

it('all make way for a Buggy creeping through the band, and never move it', () => {
  let pushes = 0
  setVehicleDeflector(() => { pushes++; return true })
  const { fauna, buggy, seat, names, goat, drive, settle } = buggyAmongGoats()
  try {
    for (const [m, name] of names.entries()) {
      // On its own feet: with its bubble on, one that never moved would be carried clear and pass.
      faunaShield.value = 0
      settle(m)
      const far = 16, speed = 1.5, x = seat.x, z = seat.z
      let nearest = Infinity
      for (let gone = 0; gone < far + 3; gone += speed * .05) {
        drive(x - far + gone, z, speed, 0)
        nearest = Math.min(nearest, Math.hypot(goat(name).position.x - buggy.x, goat(name).position.z - buggy.z))
      }
      expect(nearest, `${name} is out of the way`).toBeGreaterThan(1.5)
      // And when nobody has time to move, driven right into the goat: still not a nudge.
      faunaShield.value = faunaShield.def.default
      settle(m)
      for (let i = 0; i < 20; i++) drive(goat(name).position.x - .5, goat(name).position.z, 9, 0)
      expect(pushes, `${name} never pushes`).toBe(0)
    }
  } finally { fauna.dispose() }
}, 60_000)

it('stay where they are for a Buggy that comes while trees or rock stand all round them', () => {
  // The band's round is planned on the world as it is, and then something stands everywhere off it.
  const { clear } = worlds.get(SEEDS[0])!
  let planted = false
  const { fauna, seat, names, goat, drive, settle } = buggyAmongGoats((x, z, r) => !planted && clear(x, z, r))
  planted = true
  try {
    for (const [m, name] of names.entries()) {
      settle(m, 200, 14)
      const { x, z } = seat
      let strayed = 0
      for (let gone = 0; gone < 15; gone += .075) {
        drive(x - 12 + gone, z, 1.5, 0)
        strayed = Math.max(strayed, Math.hypot(goat(name).position.x - x, goat(name).position.z - z))
      }
      expect(strayed, `${name}, metres off its place`).toBeLessThan(.6)
    }
  } finally { fauna.dispose() }
}, 60_000)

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

it('are carried clear in their bubble when a Buggy is driven right at them, and set down where they were', () => {
  let pushes = 0
  setVehicleDeflector(() => { pushes++; return true })
  const { fauna, buggy, seat, names, goat, drive, settle } = buggyAmongGoats()
  let flashes = 0
  const off = onZorbPulse(() => { flashes++ })
  try {
    for (const speed of [3, 9, 20]) for (const [m, name] of names.entries()) {
      settle(m)
      flashes = 0
      const body = goat(name)
      drive(seat.x + 9, seat.z + 9, 0, 0)
      // Steered at the goat from eight metres off, wherever it goes, then straight on.
      let x = body.position.x - 8, z = body.position.z, hx = 1, hz = 0, through = Infinity, passed = 0
      let was = body.position.clone(), fastest = 0, climb = 0
      while (passed < 5) {
        const dx = body.position.x - x, dz = body.position.z - z, off = Math.hypot(dx, dz)
        if (off > 4 && !passed) { hx = dx / off; hz = dz / off } else passed += speed * .05
        x += hx * speed * .05; z += hz * speed * .05
        drive(x, z, hx * speed, hz * speed)
        const gx = body.position.x - x, gz = body.position.z - z, along = gx * hx + gz * hz, side = Math.abs(hx * gz - hz * gx)
        // The Buggy's own body is some two metres either way along, and a metre and more across.
        if (Math.abs(along) < 1.8) through = Math.min(through, side)
        fastest = Math.max(fastest, Math.hypot(body.position.x - was.x, body.position.z - was.z) / .05)
        climb = Math.max(climb, Math.abs(body.position.y - was.y) / .05); was = body.position.clone()
      }
      expect(through, `${name} at ${speed} m/s, off the line of the Buggy`).toBeGreaterThan(1.2)
      // Its field shows as it picks each of them up, and is dark for the rest of the ride.
      expect(flashes, `${name} at ${speed} m/s, flashes`).toBeLessThanOrEqual(names.length)
      // Over the ground, and up or down it, where a ledge is steep on both sides: never faster than its bubble goes up over rock.
      expect(fastest, `${name} at ${speed} m/s does not jump`).toBeLessThan(11)
      expect(climb, `${name} at ${speed} m/s does not shoot up or down`).toBeLessThan(CLIMB + RAISE)
      // Gone, and the goat comes back down on the ground.
      for (let i = 0; i < 120; i++) drive(buggy.x + .5, buggy.z, 10, 0)
      expect(Math.abs(body.position.y - worlds.get(SEEDS[0])!.ground(body.position.x, body.position.z)), `${name} is down again`).toBeLessThan(.45)
    }
    expect(pushes, 'never pushes').toBe(0)
  } finally { off(); fauna.dispose() }
}, 60_000)

it('flash once at a vehicle that comes to rest against them, and not again while it stays', () => {
  const { fauna, seat, names, goat, drive, settle } = buggyAmongGoats()
  let flashes = 0
  const off = onZorbPulse(() => { flashes++ })
  try {
    for (const [m, name] of names.entries()) {
      // The last Buggy leaves and they walk back to their places: one still standing aside for it would only step on.
      for (let i = 0; i < 200; i++) drive(seat.x + 60, seat.z, 0, 0)
      settle(m)
      for (let i = 0; i < 25; i++) drive(seat.x + 60, seat.z, 0, 0)
      const { x, z } = goat(name).position
      flashes = 0
      for (let i = 0; i < 160; i++) drive(x + .4, z, 0, 0)
      // Another of the band may brush it as well, once.
      expect(flashes, `${name}, eight seconds beside a parked Buggy`).toBeGreaterThan(0)
      expect(flashes, `${name}, eight seconds beside a parked Buggy`).toBeLessThanOrEqual(names.length)
    }
  } finally { off(); fauna.dispose() }
}, 60_000)

it('walk round a Buggy that has parked right in front of them, and are not picked up by it', () => {
  const { fauna, buggy, names, goat, drive, inTheWay } = buggyAmongGoats(), { ground } = worlds.get(SEEDS[0])!
  let tried = 0
  try {
    for (const [m, name] of names.entries()) for (let n = 0; n < 4; n++) {
      const at = inTheWay(m)
      if (!at) break
      let nearest = Infinity, highest = 0, past = -Infinity, askew = 0, was = { x: NaN, z: NaN }
      for (let i = 0; i < 20 * 16; i++) {
        drive(at.x, at.z, 0, 0)
        const { x, y, z } = goat(name).position
        const off = Math.hypot(x - buggy.x, z - buggy.z), dx = x - was.x, dz = z - was.z, yaw = goat(name).rotation.y
        // Beside it, on the move: which way it faces against the way it goes.
        if (off < 3 && Math.hypot(dx, dz) > .05) askew = Math.max(askew, Math.abs(Math.atan2(Math.cos(yaw) * dz + Math.sin(yaw) * dx, Math.cos(yaw) * dx - Math.sin(yaw) * dz)))
        was = { x, z }
        nearest = Math.min(nearest, off)
        // Only near the Buggy, whose doing that would be. Further on, on its way back to its own line, a goat may have to cross rock
        // too steep to stand on, and its bubble takes it over that, as it does after any vehicle has gone.
        if (off < 6) highest = Math.max(highest, y - ground(x, z))
        past = Math.max(past, (x - at.x) * at.hx + (z - at.z) * at.hz)
      }
      // One that waited where it was has shown nothing.
      if (past > -1) tried++
      expect(highest, `metres ${name} was off the ground`).toBeLessThan(.2)
      expect(nearest, `metres ${name} was from its middle`).toBeGreaterThan(1.8)
      expect(askew, `radians ${name} faced off the way it went beside it`).toBeLessThan(.9)
    }
    expect(tried, 'walks past a parked Buggy').toBeGreaterThan(2)
  } finally { fauna.dispose() }
}, 60_000)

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

it('are heard to step off only where they are drawn', () => {
  const { ground } = worlds.get(SEEDS[0])!
  const heard = [GOATS_PER_BAND, 1].map(drawn => {
    goatsDrawn.value = drawn
    const { fauna, seat, camera, drive, settle } = buggyAmongGoats()
    setWorldVehicles(() => [])
    let hooves = 0
    const deaf = onCreatureSound(kind => { if (kind === CREATURE_SOUND_HOOVES) hooves++ })
    try {
      // At a long stop the kid comes to look at somebody who waits quietly a few metres in front of it.
      for (let stop = 0; stop < 8; stop++) {
        settle(1, 200, 20)
        const x = seat.x + 5.5 * seat.hx, z = seat.z + 5.5 * seat.hz
        camera.position.set(x, ground(x, z) + 1, z)
        for (let i = 0; i < 200; i++) drive(x, z, 0, 0)
      }
    } finally { deaf(); fauna.dispose() }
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
