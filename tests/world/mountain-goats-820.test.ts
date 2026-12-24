/**
 * Mountain goats (#820). What a player would see as a bug: a goat floating, sunk in the rock or
 * stretched off its hooves on a steep slope, one that jumps from place to place, a band standing in
 * a lake or on a road, two players seeing the same goat in different places, goats that vanish
 * as you drive over the edge of the map, or a goat that bolts from a vehicle, stands in its way or
 * shoves it off a ledge.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import {
  CREATURE_ASIDE, CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_SCALE_MAX, GOATS_PER_BAND, GOAT_BANDS_MAX,
  creatureTripFits, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { goatAhead, goatAside, goatBands, goatLinger, goatPace, goatScurry, goatsDrawn } from '../../shared/faunaParams'
import { wrapDistance } from '../../shared/wrap'
import { creatureTrip, planMakeWay, proposeCreatureTrip, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { creatureHip, creaturePose, creatureStanding, legReach, newCreaturePose, REACH, type CreatureGround, type CreaturePose } from '../../src/world/creatures/pose'
import type { CreatureGroup, CreatureLeg, CreatureMember, CreaturePlan } from '../../src/world/creatures/plan'
import { visitPose, type CreatureVisit, type Passing } from '../../src/world/creatures/visit'
import { setVehicleDeflector, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { createWorldFauna } from '../../src/world/creatures/worldFauna'
import { GOAT_SPACING, MOUNTAIN_GOAT, planGoats, type GoatLedge } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

const TUNING = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }

function world(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data), trees = forestOccupancy(data)
  return { data, sampler, ground: (x: number, z: number) => sampler.heightAt(x, z), clear: (x: number, z: number, r: number) => !trees.overlaps(x, z, r) }
}

// The owner's own hillside, and two others.
const SEEDS = [894493, 1, 4242]
const worlds = new Map<number, ReturnType<typeof world>>()
beforeAll(() => { for (const seed of SEEDS) worlds.set(seed, world(seed)) }, 120_000)
afterEach(() => {
  setCreatureRoom(undefined); resetCreatureEvents(); setWorldVehicles(() => []); setVehicleDeflector(() => false); setDayClock(() => Date.now() / 1000)
  goatBands.value = goatBands.def.default; goatsDrawn.value = goatsDrawn.def.default
})

// The underside of the barrel (mountainGoat.ts), as points carried by the trunk like a hip. The trunk
// turns about the mean height of its hips, so each point has a twin as far above that as it is below.
const PIVOT = MOUNTAIN_GOAT.legs.reduce((sum, leg) => sum + leg.hipY, 0) / MOUNTAIN_GOAT.legs.length
const UNDER = [-.3, 0, .3].flatMap(hipX => [{ hipX, hipY: .47, hipZ: 0 }, { hipX, hipY: .56, hipZ: .14 }, { hipX, hipY: .56, hipZ: -.14 }])
const BELLY = [...UNDER, ...UNDER.map(at => ({ ...at, hipY: 2 * PIVOT - at.hipY }))]

const FRAME = 1 / 30
const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post

/** Whether a member is bounding at room time `t` of its round. */
function bounding(band: CreatureGroup, m: number, t: number): boolean {
  const clock = (t + band.phase) % band.cycle
  return band.members[m].legs.some(leg => leg.gait.bound && (clock - leg.start + band.cycle) % band.cycle < span(leg))
}

/** Follow one goat's body and hooves frame by frame. Returns how far it went. */
function follow(member: CreatureMember, ground: CreatureGround, from: number, to: number, label: string,
  pose: (t: number, out: CreaturePose) => void, leaps: (t: number) => boolean, look?: (at: CreaturePose, t: number) => void): number {
  const { scale, species } = member.spec, hip = { x: 0, y: 0, z: 0 }
  const belly = { ...member, spec: { ...member.spec, species: { ...species, legs: BELLY.map(at => ({ ...species.legs[0], ...at })) } } }
  let now = newCreaturePose(4), old = newCreaturePose(4), walked = 0
  for (let frame = 0; from + frame * FRAME < to; frame++) {
    const t = from + frame * FRAME
    pose(t, now)
    const at = `${label} at ${(t - from).toFixed(2)} s, ${now.x.toFixed(1)},${now.z.toFixed(1)}`
    if (!Number.isFinite(now.x + now.y + now.z + now.yaw + now.pitch + now.roll)) throw Error(`Non-finite body, ${at}`)
    look?.(now, t)
    if (frame) {
      const moved = Math.hypot(now.x - old.x, now.z - old.z)
      walked += moved
      // A body goes at the speed it says, to the millimetre, but for what a bound adds in the air:
      // a share of each stride it takes, which comes and goes as it speeds up and pulls up.
      const strides = Math.abs(now.stride - old.stride), { stride, bound, ramp = 1.1 } = species.fast
      const leaping = strides < .5 && (leaps(t) || leaps(t - FRAME))
      const surge = leaping ? (bound?.surge ?? 0) * stride * scale * (strides + FRAME / ramp / (2 * Math.PI)) : 0
      const most = Math.max(now.speed, old.speed) * FRAME * 1.02 + surge + 1e-3 * scale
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
      if (hip.y < ground(hip.x, hip.z)) throw Error(`Belly in the rock, ${at}`)
    }
    const swap = old; old = now; now = swap
  }
  return walked
}

/** A vehicle due to pass close by (x, z) from the direction `a`, as far off as goats notice one at that speed. */
function coming(x: number, z: number, a: number, speed: number, lateral: number, reach: number): Passing {
  const far = goatAside.def.default + goatAhead.def.default * speed, dx = Math.cos(a), dz = Math.sin(a)
  return { x: x - dx * far - dz * lateral, z: z - dz * far + dx * lateral, vx: dx * speed, vz: dz * speed, clear: reach + .5 }
}

/** The animal at room time `t`: on its trip while that lasts, and on its round before and after. */
function onTrip(plan: CreaturePlan, g: number, m: number, trip: CreatureVisit, ground: CreatureGround) {
  return (t: number, out: CreaturePose) => { if (visitPose(plan.groups[g], trip, t, ground, out) < 0) creaturePose(plan, g, m, t, ground, out) }
}

describe.each(SEEDS)('mountain goats on Alpine seed %i', seed => {
  it('live on steep ground, dry, off the roads, and never two bands in sight at once', () => {
    const { data, sampler, clear } = worlds.get(seed)!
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

  it('walk off the line of a vehicle in their own time, every one of them, and are clear before it comes', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }, now = 1_800_000_000
    const speeds = [2, 4, 8]
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) {
      let asked = 0, made = 0
      const { scale, species } = member.spec, touch = species.radius * scale + 1.5
      for (let t = now; t < now + band.cycle && made < 6; t += 11) {
        if (creatureStanding(plan, g, m, t + .5, seat) < 0) continue
        const speed = speeds[asked % speeds.length], vehicle = coming(seat.x, seat.z, asked * 2.4, speed, (asked % 5 - 2) * .4, touch)
        asked++
        const trip = planMakeWay(plan, g, m, t + .5, vehicle)
        if (!trip) continue
        made++
        const label = `band ${g} member ${m} stepping aside at ${t - now}`, setOff = trip.start + span(trip.out)
        // Its own pace whoever is coming: what a faster vehicle gets is an earlier start.
        const pace = goatPace.def.default * Math.sqrt(scale) * 1.001
        const far = Math.hypot(vehicle.x - seat.x, vehicle.z - seat.z)
        follow(member, ground, t, trip.end + 1, label, onTrip(plan, g, m, trip, ground),
          s => s < trip.start || s >= trip.end ? bounding(band, m, s) : s >= setOff && Boolean(trip.back.gait.bound), (at, s) => {
            if (s >= trip.start && s < setOff && at.speed > pace) throw Error(`Hurried at ${at.speed} m/s, ${label}`)
            const gone = (s - t) * speed
            if (Math.abs(gone - far) > touch) return
            const gap = Math.hypot(at.x - vehicle.x - vehicle.vx * (s - t), at.z - vehicle.z - vehicle.vz * (s - t))
            if (gap < touch) throw Error(`In the way by ${(touch - gap).toFixed(2)} m, ${label}`)
          })
      }
      // The odd one is just setting off, or has no room either side.
      expect(made, `band ${g} member ${m} made way ${made} of ${asked} times`).toBeGreaterThan(asked / 2)
    }
  }, 60_000)

  it('are the same goats for every player, and make the same way for a vehicle on every screen', () => {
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
    const sent: CreatureEvent[] = []
    setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => sent.push(e) })
    const seat = { x: 0, z: 0, hx: 1, hz: 0 }
    let made = 0
    for (let t = now; t < now + mine.plan.groups[0].cycle && made < 4; t += 3) for (let m = 0; m < GOATS_PER_BAND && made < 4; m++) {
      if (creatureStanding(mine.plan, 0, m, t, seat) < 1) continue
      const vehicle = coming(seat.x, seat.z, t % 6.28, 2, .3, 2)
      const trip = proposeCreatureTrip(mine.plan, CREATURE_PLANS.alpineGoats, 0, m, CREATURE_ASIDE, t, vehicle.x, vehicle.z, 7, vehicle)
      if (!trip) continue
      made++
      expect(sent.length, 'one the room accepts').toBe(made)
      const record = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(sent[made - 1]))))!
      expect(creatureTripFits(record)).toBe(true)
      expect(creatureTrip(theirs.plan, record)).toBeDefined()
      expect(creatureTrip(theirs.plan, record)).toEqual(creatureTrip(mine.plan, record))
    }
    expect(made, 'found steps aside to check').toBeGreaterThan(0)
  })
})

it('choose a granite shelf over any slope, once a world has them', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!
  const plain = planGoats(data, sampler, TUNING, clear)
  // A shelf where the last band lives by choice of slope alone: it becomes the first pick.
  const at = plain.homes[plain.homes.length - 1]
  const shelf: GoatLedge = { x: at.x, z: at.z, length: 40, path: new Float32Array([at.x, at.z, sampler.heightAt(at.x, at.z), 8]), approachStart: 1 }
  const shelved = planGoats({ ...data, graniteShelves: [shelf] } as TerrainData, sampler, TUNING, clear)
  expect(shelved.homes[0]).toMatchObject({ x: at.x, z: at.z })
})

it('one set of bodies stands in for the nearest band, on its ground, across the edge of the map', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0
  setDayClock(() => clock)
  const fauna = createWorldFauna({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80, clear })!
  const step = (span = .1) => { for (let t = 0; t < span; t += .1) { clock += .1; seconds += .1; fauna.update(seconds) } }
  const names = ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy']
  const goats = () => names.map(name => scene.getObjectByName(name)!)
  const marks = () => { let n = 0; forEachWildlifeMark(mark => { if (mark.kind === 'goat') n++ }); return n }
  try {
    const { homes } = fauna.goats()!
    expect(marks()).toBe(homes.length)
    // Same skeleton size as the deer: a different one would build a pipeline when a goat walks into view.
    const bones = new Set((scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).map(mesh => mesh.skeleton.bones.length))
    expect([...bones]).toHaveLength(1)
    for (const home of homes) for (const tile of [0, data.size]) {
      camera.position.set(home.x + tile, sampler.heightAt(home.x, home.z) + 20, home.z - tile)
      step(.5)
      for (const goat of goats()) {
        expect(goat.visible, `${goat.name} at ${home.x},${home.z} + ${tile}`).toBe(true)
        expect(Math.hypot(goat.position.x - camera.position.x, goat.position.z - camera.position.z)).toBeLessThan(home.radius + 6)
        expect(Math.abs(goat.position.y - sampler.heightAt(goat.position.x, goat.position.z))).toBeLessThan(1)
      }
    }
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

it('all make way for a Buggy creeping through the band, and never move it', () => {
  const { data, sampler, ground, clear } = worlds.get(SEEDS[0])!
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0, pushes = 0
  setDayClock(() => clock)
  setVehicleDeflector(() => { pushes++; return true })
  const buggy: WorldPerson = { id: 7, x: 0, y: 0, z: 0, radius: 1.5 }
  setWorldVehicles(() => [buggy])
  const fauna = createWorldFauna({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80, clear })!
  const drive = (x: number, z: number, vx: number, vz: number) => {
    clock += .05; seconds += .05
    Object.assign(buggy, { x, z, y: ground(x, z) + .6, vx, vy: 0, vz })
    fauna.update(seconds)
  }
  const { plan } = planGoats(data, sampler, TUNING, clear), seat = { x: 0, z: 0, hx: 1, hz: 0 }
  /** Go on to a time this goat is standing, far enough ahead that the animals' clock jumps there instead of gliding. */
  const settle = (m: number) => { clock += 60; while (creatureStanding(plan, 0, m, clock + 1, seat) < 6) clock += 1 }
  try {
    for (const [m, name] of ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy'].entries()) {
      // This goat stands at a stop, and a Buggy is lined up on it at walking pace.
      settle(m)
      const goat = scene.getObjectByName(name)!, far = 14, speed = 1.5, home = { ...seat }
      // Too far off for the kid to come and look at.
      camera.position.set(home.x, ground(home.x, home.z) + 12, home.z + 30)
      const before = pushes
      let nearest = Infinity
      for (let gone = 0; gone < far + 3; gone += speed * .05) {
        drive(home.x - far + gone, home.z, speed, 0)
        nearest = Math.min(nearest, Math.hypot(goat.position.x - buggy.x, goat.position.z - buggy.z))
      }
      expect(nearest, `${name} is out of the way`).toBeGreaterThan(1.5)
      expect(pushes, `${name} never pushes`).toBe(before)
      // And when nobody has time to move, driven right into the goat: still not a nudge.
      settle(m)
      for (let i = 0; i < 20; i++) drive(goat.position.x - .5, goat.position.z, 9, 0)
      expect(pushes, `${name} never pushes`).toBe(0)
    }
  } finally { fauna.dispose() }
}, 60_000)
