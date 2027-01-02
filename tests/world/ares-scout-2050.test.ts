/**
 * The rust tumbler scout travels with Rey (#2050). What a player would see as a bug: a ball that slides or spins on the
 * spot, rolls through Rey, a stone or the sea, jumps, is somewhere else for a friend who joins on the way, or stays out
 * in the desert when the one it went with is gone; and a second scout at home while the first is out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { COMPANY, creatureFollows, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { setVehicleDeflector, setWorldVehicles } from '../../src/world/people'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { riftPlanningSea } from '../../src/world/terrain/terrainWorkerClient'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { Arrival } from '../../src/world/creatures/arrival'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { aresKeepOut, builtInto, createAresFauna } from '../../src/world/creatures/aresFauna'
import { planAres, TUMBLER_RADIUS, TUMBLERS, type AresPlan } from '../../src/world/creatures/aresFauna/plan'
import { followRoll, newTumblerState, tumblerPose } from '../../src/world/creatures/aresFauna/pose'
import { atHome, duneLegs, newScoutState, SCOUT, ScoutCompany, stageOf, worthATrip, type ScoutLeg, type ScoutWorld } from '../../src/world/creatures/aresFauna/scoutCompany'
import { laid, onTrail, trail, type Trail } from '../../src/world/creatures/aresFauna/trail'
import { WayBack } from '../../src/world/creatures/aresFauna/wayBack'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

const START = 1_800_000_000, FRAME = 1 / 60
const ares = PLANETS.find(recipe => recipe.id === 'ares')!
const sea = Number(ares.values['world.lavaAltitude'])
const short = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)))

afterEach(() => {
  setCreatureRoom(undefined); resetCreatureEvents()
  setWorldVehicles(() => []); setVehicleDeflector(() => false); setDayClock(() => Date.now() / 1000)
})

const worlds = new Map<number, ReturnType<typeof makeMars>>()
function mars(seed: number) {
  const world = worlds.get(seed) ?? makeMars(seed)
  worlds.set(seed, world)
  return world
}
/** With the canyon landing, the town, the port and their roads, as every visitor gets it. */
function makeMars(seed: number) {
  applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  finishRift(data, riftPlanningSea())
  const sampler = new HeightSampler(data)
  const rocks = new SceneryOccupancy(data.size)
  for (const b of builtInto(data)) rocks.register({ ...b, clearance: 0, category: 'built' })
  for (const r of [...plantMarsRocks(data, sampler), ...data.riftTraffic?.fallen ?? []]) if (r.solid) rocks.register({ x: r.x, z: r.z, radius: r.radius + .45, clearance: 0, category: 'rock' })
  const clear = (x: number, z: number, radius: number) => !rocks.overlaps(x, z, radius)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = new Arrival(data, sampler, clear)
  const plan = planAres({
    seed, ground, liquid: () => sea, windX: data.layout.windX, windZ: data.layout.windZ,
    clear: aresKeepOut(data, (x, z, r) => pad.open(x, z, r) && clear(x, z, r)),
  }, pad)
  const world: ScoutWorld = { size: data.size, ground, now: ground, liquid: () => sea, clear }
  return { data, sampler, clear, ground, plan, world }
}

/** Rey as the world sees them, led along a way one can walk. */
function walker(world: ScoutWorld, x: number, z: number) {
  const rey = { id: 1, onFoot: true, waving: false, resting: false, heading: 0, x, z, y: world.ground(x, z) + .9, vx: 0, vy: 0, vz: 0, radius: .41, beam: .36, long: .36, nose: .36, tail: .36 }
  const spot = { x, z, dx: 1, dz: 0 }
  let path: Trail | undefined, gone = 0, speed = 0
  return {
    rey,
    go(to: Trail, pace: number) { path = to; gone = 0; speed = pace },
    stop() { path = undefined },
    get left() { return path ? path.s[path.s.length - 1] - gone : 0 },
    step(dt: number) {
      if (path && gone >= path.s[path.s.length - 1]) path = undefined
      if (!path) { rey.vx = rey.vz = 0; return }
      gone += speed * dt
      onTrail(path, gone, spot)
      rey.vx = (spot.x - rey.x) / dt; rey.vz = (spot.z - rey.z) / dt
      rey.x = spot.x; rey.z = spot.z; rey.y = world.ground(spot.x, spot.z) + .9
      rey.heading = Math.atan2(-spot.dx, -spot.dz)
    },
  }
}

/** A room that refuses what the real one refuses (server/Room.ts), and answers a moment later. */
function theRoom(rey: { x: number; z: number; vx: number; vz: number }, size: number, now: () => number) {
  const chain: CreatureEvent[] = [], post: { at: number; e: CreatureEvent }[] = []
  const hear: ((e: CreatureEvent) => void)[] = []
  return {
    chain, hear,
    send(sent: CreatureEvent) {
      const e = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(sent))))
      if (!e) throw Error('not a record: ' + JSON.stringify(sent))
      const last = chain[chain.length - 1]
      if (last && last.end > e.start ? !creatureFollows(chain, e) : e.after) throw Error('does not follow: ' + JSON.stringify([last, e]))
      // It knows where Rey was a tenth of a second ago.
      if (wrapDistance(rey.x - .1 * rey.vx, rey.z - .1 * rey.vz, e.x / 4, e.z / 4, size) > 12) throw Error('too far from Rey')
      if (!e.after && Math.hypot(rey.vx, rey.vz) > 3) throw Error('greeted somebody who runs')
      if (!e.after) chain.length = 0
      chain.push(e)
      post.push({ at: now() + .12, e })
    },
    deliver() { while (post.length && post[0].at <= now()) { const { e } = post.shift()!; for (const f of hear) f(e) } },
  }
}

/** Whether each trip lasted until its own goodbye. */
const trips: boolean[] = []
let houses = 0, halls = 0

/** A way of about this many metres with one turn in it, as straight as the stones allow. */
function outing(world: ScoutWorld, from: { x: number; z: number }, first: number, then: number) {
  for (let k = 0; k < 32; k++) {
    const a = k * Math.PI / 16, mid = { x: from.x + first * Math.cos(a), z: from.z + first * Math.sin(a) }
    for (const side of [1, -1]) {
      const end = { x: mid.x - then * side * Math.sin(a), z: mid.z + then * side * Math.cos(a) }
      const there = trail(world, from, undefined, [mid], .4), on = trail(world, mid, undefined, [end], .4)
      if (there && on && !there.cut && !on.cut) return { there, on, end }
    }
  }
}

/** The moment its round has it on its feet, with room for somebody to come up. */
function calmMoment(plan: AresPlan, t = START) {
  while (![0, 1, 2, 3].every(s => atHome(plan, t + s))) t += .5
  return t
}
/** Rey beside the scout, at the first of its stops from which there is such a way for them. Some lie between the rocks. */
function meeting<T>(plan: AresPlan, world: ScoutWorld, find: (from: { x: number; z: number }) => T | undefined) {
  for (let n = 0, t = calmMoment(plan); n < 10; n++, t = calmMoment(plan, t + 8)) {
    const { x, z } = tumblerPose(plan, 0, t, world.ground, newTumblerState())
    const from = [0, 1, 2, 3, 4, 5, 6, 7].map(k => ({ x: x + 3 * Math.cos(k * .785), z: z + 3 * Math.sin(k * .785) })).find(p => world.clear(p.x, p.z, .8))
    const way = from && find(from)
    if (way) return { t, x, z, from, way }
  }
  throw Error('no stop with a way to walk')
}

/** The way down its dune. Where it has none, a step down to its nest stands for it. */
function slope(plan: AresPlan): { ax: number; az: number; bx: number; bz: number } {
  const { foot } = stageOf(plan)
  return duneLegs(plan)?.down ?? { ax: foot.x + 1, az: foot.z, bx: foot.x, bz: foot.z }
}

/** World 5 has no lip for the scout. */
const WORLDS = [canonicalSeed('ares'), 1, 4242, 5]

describe.each(WORLDS)('the scout of Mars %i', seed => {
  const { plan, world, clear, ground, data } = mars(seed)
  const offered = !!plan && drain(worthATrip(plan, world))

  // A key held down runs at 14 metres a second. Slower is a slow walk, a walk, and a stick pushed half way.
  it.each([3.5, 7.5, 10, 14])('goes 300 metres with Rey at %f m/s, and a friend who joins on the way sees the same', async pace => {
    console.log('SCOUT', seed, pace, 'm/s, offered', offered, 'dune', !!plan && !!duneLegs(plan))
    if (!plan || !offered) return
    // A second game: its own modules, its own copy of the room's records.
    vi.resetModules()
    const far = await import('../../src/world/creatures/aresFauna/scoutCompany'), farEvents = await import('../../src/world/creatures/events')

    const state = newTumblerState(), pose = newScoutState(), theirs = far.newScoutState()
    const home = meeting(plan, world, from => outing(world, from, 150, 150)), { from, way } = home
    let { t } = home
    const walk = walker(world, from.x, from.z), { rey } = walk
    const room = theRoom(rey, data.size, () => t)
    const mine = new ScoutCompany(plan, world, true)
    setCreatureRoom({ active: () => true, companions: () => true, speaksFor: id => id === 1, send: e => room.send(e) })
    room.hear.push(receiveCreatureEvent)
    let friend: InstanceType<typeof far.ScoutCompany> | undefined

    const table: string[] = [], most = { step: 0, yaw: 0, stand: 0, look: 0, slip: 0, apart: 0, ms: 0, past: Infinity, round: 0, spin: 0, lift: 0, walking: 0 }, gaps: number[] = [], cues = new Set<number>()
    let least = Infinity, surprised = Infinity, going: number | undefined, veered = -Infinity, standing = Infinity, walked = 0, was: { x: number; z: number; y: number; yaw: number; stand: number; lookYaw: number; lookPitch: number; roll: number; lift: number; speed: number; away: boolean } | undefined
    let apart = 0, parted = false, phase = 0, since = t, goodbye = 0, dune = false, back = false, met = 0
    const t0 = t, aside = newScoutState()
    let past: { x: number; z: number } | undefined
    for (let n = 0; n < 60 * 280 && !back; n++) {
      t += FRAME
      const x = rey.x, z = rey.z
      walk.step(FRAME)
      walked += Math.hypot(rey.x - x, rey.z - z)
      room.deliver()
      const begun = performance.now()
      mine.update(t, FRAME, rey)
      most.ms = Math.max(most.ms, performance.now() - begun)
      const away = mine.sample(t, pose)
      if (!away) tumblerPose(plan, 0, t, ground, pose)
      const last = room.chain[room.chain.length - 1]
      if (last && t >= last.start) cues.add(last.cue!)
      // Too many rocks between them for too long: then it lets them go, and goes home.
      apart = away && Math.hypot(pose.x - rey.x, pose.z - rey.z) > SCOUT.lost ? apart + FRAME : 0
      if (apart > SCOUT.lostFor) parted = true
      if (parted && !away) { back = true; break }
      // Greeted, away, an unplanned stop, on, the turn, a stop, and back to the foot of its dune.
      if (phase === 0 && away && t > last.start + 2) { phase = 1; met = t - t0; walk.go(way.there, pace) }
      else if (phase === 1 && walk.left < 60) { phase = 2; since = t; walk.stop() }
      else if (phase === 2 && t > since + 4) {
        phase = 3
        const rest = trail(world, rey, undefined, [{ x: way.there.x.at(-1)!, z: way.there.z.at(-1)! }], .4)!
        walk.go(rest, pace)
      } else if (phase === 3 && walk.left <= 0) { phase = 4; walk.go(way.on, pace) }
      else if (phase === 4 && walk.left <= 0) { phase = 5; since = t; walk.stop(); table.push(`${walked.toFixed(0)} m walked with the scout, ${(t - t0).toFixed(0)} s`); expect(parted || (away && last!.cue !== COMPANY.goodbye), 'still with Rey').toBe(true) }
      else if (phase === 5 && t > since + 5) {
        phase = 6
        // Beside the foot of the dune, not on it.
        const down = slope(plan), long = Math.hypot(down.bx - down.ax, down.bz - down.az)
        const foot = { x: down.bx - 4 * (down.bz - down.az) / long, z: down.bz + 4 * (down.bx - down.ax) / long }
        const places = [...world.back!.between(rey, foot) ?? [], foot]
        // Where the scout can roll too, if there is such a way.
        const homeward = [SCOUT.steep, .6].flatMap(steep => [laid(world, [{ x: rey.x, z: rey.z }, ...places], steep), trail(world, rey, undefined, places, steep)]).find(Boolean)
        if (homeward) walk.go(homeward, pace)
      }
      if (last?.cue === COMPANY.goodbye && !goodbye) goodbye = t
      // Without a lip it says goodbye at its nest, and there is no last roll to wait for.
      if (goodbye && (!duneLegs(plan) || Math.hypot(pose.x - slope(plan).ax, pose.z - slope(plan).az) < .1)) dune = true
      // The same roll with a car that somebody has parked half way down since.
      if (goodbye && away && duneLegs(plan)) {
        const down = slope(plan), car = { x: (down.ax + down.bx) / 2, z: (down.az + down.bz) / 2, radius: 1.2 }
        mine.sample(t, aside, [car])
        most.past = Math.min(most.past, Math.hypot(aside.x - car.x, aside.z - car.z) - car.radius)
        if (past) most.round = Math.max(most.round, Math.hypot(aside.x - past.x, aside.z - past.z))
        past = { x: aside.x, z: aside.z }
      }
      back = phase >= 5 && !away

      // The friend comes in the middle of the second stretch, and hears the rest as it is said.
      if (!friend && phase === 4 && walk.left < 80) {
        farEvents.setCreatureRoom({ active: () => true, companions: () => true, speaksFor: () => false, send() {} })
        farEvents.resetCreatureEvents(room.chain)
        room.hear.push(farEvents.receiveCreatureEvent)
        friend = new far.ScoutCompany(plan, world, true)
      }
      if (friend) {
        friend.update(t, FRAME, undefined)
        const there = friend.sample(t, theirs)
        // Its records arrive for both at once.
        if (there !== away) throw Error(`only one of two sees it away, ${(t - t0).toFixed(2)} s`)
        if (there) {
          most.apart = Math.max(most.apart, Math.hypot(theirs.x - pose.x, theirs.z - pose.z, theirs.y - pose.y))
          for (const key of ['yaw', 'roll', 'curl', 'stand', 'lookYaw', 'lookPitch'] as const) if (Math.abs(theirs[key] - pose[key]) > 1e-6) throw Error(`the friend sees another ${key}, ${(t - t0).toFixed(2)} s`)
        }
      }

      const label = `${(t - t0).toFixed(2)} s, cue ${last?.cue}`
      for (const value of Object.values(pose)) if (!Number.isFinite(value)) throw Error('not a number, ' + label)
      if (away) {
        if (!clear(pose.x, pose.z, .3)) throw Error(`in a stone at ${pose.x.toFixed(1)}, ${pose.z.toFixed(1)}, ${label}`)
        if (!(pose.y > sea)) throw Error('in the sea, ' + label)
      }
      const gap = Math.hypot(pose.x - rey.x, pose.z - rey.z)
      if (away) {
        if (pose.lift > 0 && !(pose.speed > SCOUT.spins)) throw Error('hops though it is slow, ' + label)
        most.lift = Math.max(most.lift, pose.lift)
        if (last!.cue === COMPANY.follow) most.walking = Math.max(most.walking, pose.speed)
        if (phase < 5 && Math.hypot(rey.vx, rey.vz) > 1) gaps.push(gap)
      }
      // This Rey looks at nothing. They may walk over a friend who stands, and veer into one beside them faster than it can
      // answer. It never rolls at somebody who stands there or keeps their way.
      const h = Math.hypot(rey.vx, rey.vz) > 1 ? Math.atan2(rey.vx, rey.vz) : undefined
      if (h === undefined ? going !== undefined : going === undefined || short(h, going) > .12) { veered = t; going = h }
      if (away && pose.speed > .3) { if (t > veered + 2) least = Math.min(least, gap); else surprised = Math.min(surprised, gap) }
      else if (away) standing = Math.min(standing, gap)
      if (was) {
        const moved = Math.hypot(pose.x - was.x, pose.z - was.z), low = pose.y - pose.lift - was.y + was.lift, turned = Math.abs(pose.roll - was.roll)
        most.step = Math.max(most.step, moved)
        most.yaw = Math.max(most.yaw, short(was.yaw, pose.yaw))
        most.stand = Math.max(most.stand, Math.abs(pose.stand - was.stand))
        most.look = Math.max(most.look, Math.abs(pose.lookYaw - was.lookYaw), Math.abs(pose.lookPitch - was.lookPitch))
        if (away && was.away && last!.cue !== COMPANY.goodbye && turned < 3) {
          // As far as it turns is as far as it goes, up hill and down, in bends too.
          const went = Math.hypot(moved, low)
          if (turned > 1e-7) {
            most.spin = Math.max(most.spin, turned * TUMBLER_RADIUS / FRAME)
            // Faster than it can turn over it flies part of the way.
            if (Math.max(pose.speed, was.speed) <= SCOUT.spins) most.slip = Math.max(most.slip, Math.abs(went - turned * TUMBLER_RADIUS))
            if (pose.curl < .999) throw Error(`turns over while half open (${pose.curl.toFixed(3)}), ${label}`)
          } else if (moved > .002 && !(pose.trot > 0)) throw Error('slides without turning, ' + label)
        }
      }
      was = { x: pose.x, z: pose.z, y: pose.y, yaw: pose.yaw, stand: pose.stand, lookYaw: pose.lookYaw, lookPitch: pose.lookPitch, roll: pose.roll, lift: pose.lift, speed: pose.speed, away }
      if (n % 300 === 0) table.push(`${(t - t0).toFixed(0)} s | ${walked.toFixed(0)} m | Rey ${Math.hypot(rey.vx, rey.vz).toFixed(1)} m/s | gap ${gap.toFixed(1)} m | ${away ? 'cue ' + last?.cue : 'round'} | ${pose.speed.toFixed(1)} m/s`)
    }
    // Its ordinary round, frame by frame, to measure the trip against.
    const usual = { step: 0, yaw: 0, stand: 0, look: 0 }, a = newTumblerState(), b = newTumblerState()
    for (let n = 1; n < plan.routines[0].period * 60; n++) {
      tumblerPose(plan, 0, t0 + n * FRAME, ground, n & 1 ? a : b)
      if (n < 2) continue
      usual.step = Math.max(usual.step, Math.hypot(a.x - b.x, a.z - b.z)); usual.yaw = Math.max(usual.yaw, short(a.yaw, b.yaw))
      usual.stand = Math.max(usual.stand, Math.abs(a.stand - b.stand)); usual.look = Math.max(usual.look, Math.abs(a.lookYaw - b.lookYaw), Math.abs(a.lookPitch - b.lookPitch))
    }
    gaps.sort((a, b) => a - b)
    console.log('GAP', seed, pace, 'm/s:', [.5, .9, .95, 1].map(p => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))].toFixed(1)).join(' / '), 'm (half, 90, 95 and 100 percent of the time)')
    console.log('DUNE', seed, most.past.toFixed(2), 'm from a car on it, step', most.round.toFixed(3))
    if (dune) expect(most.past, 'room round a car on its dune').toBeGreaterThan(TUMBLER_RADIUS)
    console.log('SCOUT', seed, JSON.stringify({ parted, met, walked, least, surprised, standing, most, usual, dune, cues: [...cues], legs: room.chain.length, phase, home: back }) + '\n' + table.join('\n'))
    expect(back, 'home again').toBe(true)
    trips.push(!parted)
    // They would touch at half a metre.
    expect(least, 'room beside Rey').toBeGreaterThan(.3 + TUMBLER_RADIUS)
    expect(most.step, 'a jump').toBeLessThan(1.05 * SCOUT.sprint * FRAME)
    expect(most.slip, 'sliding, metres a frame').toBeLessThan(.06)
    expect(most.spin, 'a blur').toBeLessThan(1.05 * SCOUT.spins)
    expect(most.lift, 'a hop').toBeLessThan(SCOUT.hop + .01)
    expect(most.apart, 'two pictures of one scout').toBeLessThan(.01)
    if (parted) return
    expect(walked).toBeGreaterThan(300)
    expect([...cues]).toEqual(expect.arrayContaining([COMPANY.greet, pace > SCOUT.running ? COMPANY.run : COMPANY.follow, COMPANY.goodbye]))
    expect(dune, 'the last roll from its own dune').toBe(true)
  }, 120_000)

  it.each([7.5, 14])('goes round a car in its way and one by its dune, and a house somebody builds behind it, at %f m/s', pace => {
    if (!plan || !offered) return
    const pose = newScoutState(), down = slope(plan)
    const long = Math.hypot(down.bx - down.ax, down.bz - down.az)
    // A car half way along some way, and room for Rey to walk round it.
    const found = meeting(plan, world, from => {
      for (let k = 0; k < 64; k++) {
        const far = k < 32 ? 120 : 90, end = { x: from.x + far * Math.cos(k * Math.PI / 16), z: from.z + far * Math.sin(k * Math.PI / 16) }, first = trail(world, from, undefined, [end], .4)
        if (!first || first.cut) continue
        const n = first.s.findIndex(s => s > far / 2), car = { x: first.x[n], z: first.z[n], radius: 2.6 }
        const round: ScoutWorld = { ...world, clear: (x, z, radius) => Math.hypot(x - car.x, z - car.z) > car.radius + .4 + radius && clear(x, z, radius) }
        const there = trail(round, from, undefined, [end], .4)
        if (there) return { there, across: car }
      }
    }), { from, x, z } = found, { there, across } = found.way
    let { t } = found
    const lip = { x: down.ax - 3 * (down.bz - down.az) / long, z: down.az + 3 * (down.bx - down.ax) / long, radius: 2.6 }
    const things: { x: number; z: number; radius: number }[] = [across, lip]
    let house: { x: number; z: number; radius: number } | undefined
    const now: ScoutWorld = { ...world, unbuilt: (x, z, radius) => !house || Math.hypot(x - house.x, z - house.z) >= house.radius + radius }
    const walk = walker(world, from.x, from.z), { rey } = walk, room = theRoom(rey, data.size, () => t), { chain } = room, company = new ScoutCompany(plan, now, true)
    setCreatureRoom({ active: () => true, companions: () => true, speaksFor: id => id === 1, send: e => room.send(e) })
    room.hear.push(receiveCreatureEvent)
    let phase = 0, since = 0, home = false, least = Infinity, farthest = 0
    for (let n = 0; n < 60 * 150 && !home; n++) {
      t += FRAME
      walk.step(FRAME)
      room.deliver()
      company.update(t, FRAME, rey, things)
      const away = company.sample(t, pose, things)
      if (phase === 0 && away && t > room.chain[0].start + 2) { phase = 1; walk.go(there, pace) }
      else if (phase === 1 && walk.left <= 0) { phase = 2; since = t; walk.stop() }
      else if (phase === 2 && t > since + 6) {
        // Half way along the way home it has in mind by then.
        const { going } = company as unknown as { going: ScoutLeg }, roll = going.parts.filter(part => part.kind === 'roll').at(-1)
        if (roll?.kind === 'roll') {
          const far = (k: number) => Math.min(...[pose, rey].map(p => Math.hypot(roll.path.x[k] - p.x, roll.path.z[k] - p.z)))
          // With room for a ball between it and the cars.
          const open = (k: number) => things.every(thing => Math.hypot(roll.path.x[k] - thing.x, roll.path.z[k] - thing.z) > thing.radius + 4 + 2.5)
          const k = roll.path.s.findIndex((s, k) => s > roll.run.metres / 3 && far(k) > 8 && open(k))
          if (k >= 0) things.push(house = { x: roll.path.x[k], z: roll.path.z[k], radius: 4 })
        }
        phase = 3; since = t
      } else if (phase === 3 && t > since + 5) { phase = 4; rey.onFoot = false }
      home = phase === 4 && !away
      farthest = Math.max(farthest, away ? Math.hypot(pose.x - from.x, pose.z - from.z) : 0)
      if (away) for (const thing of things) {
        const room = Math.hypot(pose.x - thing.x, pose.z - thing.z) - thing.radius
        least = Math.min(least, room)
        if (room < TUMBLER_RADIUS) throw Error(`rolls through what stands there (${things.indexOf(thing)}, ${room.toFixed(2)} m) in phase ${phase}, cue ${chain.at(-1)!.cue}`)
      }
    }
    console.log('THINGS', seed, least.toFixed(2), 'legs', room.chain.length, 'house', house && Math.hypot(house.x - rey.x, house.z - rey.z).toFixed(0), 'm from Rey')
    if (house) houses++
    expect(farthest, 'came along past the car').toBeGreaterThan(55)
    expect(home, 'home again').toBe(true)
  }, 60_000)

  it.each(['free', 'closed by a hall'])('goes home by itself, the same way for everybody, when the one it went with is gone and the way is %s', async how => {
    const closes = how !== 'free'
    if (!plan || !offered) return
    vi.resetModules()
    const far = await import('../../src/world/creatures/aresFauna/scoutCompany'), farEvents = await import('../../src/world/creatures/events')
    const pose = newScoutState(), met = meeting(plan, world, from => outing(world, from, 120, 20)), { x, z, from, way } = met
    let { t } = met
    const walk = walker(world, from.x, from.z), { rey } = walk
    const room = theRoom(rey, data.size, () => t)
    let hall: { x: number; z: number; radius: number } | undefined, waited = 0
    const built: ScoutWorld = { ...world, built: () => hall, hall: (x, z, radius) => !!hall && Math.hypot(x - hall.x, z - hall.z) < hall.radius + radius }
    const company = new ScoutCompany(plan, built, true)
    setCreatureRoom({ active: () => true, companions: () => true, speaksFor: id => id === 1, send: e => room.send(e) })
    room.hear.push(receiveCreatureEvent)
    let late: InstanceType<typeof far.ScoutCompany> | undefined, since = 0
    const theirs = far.newScoutState()
    let left = false, started = false, last: { x: number; z: number } | undefined, farthest = 0
    for (let n = 0; n < 60 * 120; n++) {
      t += FRAME
      walk.step(FRAME)
      room.deliver()
      company.update(t, FRAME, left ? undefined : rey)
      const away = company.sample(t, pose)
      if (!away) tumblerPose(plan, 0, t, ground, pose)
      if (away && !started && t > room.chain[0].start + 2) { started = true; walk.go(way.there, closes ? 7.5 : 14) }
      if (started && !left && walk.left < 30) { left = true; since = t }
      // Somebody who arrives when Rey is gone already has only the room's records.
      if (left && !late && t > since + 1) {
        farEvents.setCreatureRoom({ active: () => true, companions: () => true, speaksFor: () => false, send() {} })
        farEvents.resetCreatureEvents(room.chain)
        late = new far.ScoutCompany(plan, built, true)
      }
      if (late) {
        late.update(t, FRAME, undefined)
        if (late.sample(t, theirs) !== away) throw Error('only one of two sees it away')
        if (away) for (const key of ['x', 'y', 'z', 'yaw', 'roll', 'curl', 'stand'] as const) if (Math.abs(theirs[key] - pose[key]) > 1e-6) throw Error(`who came later sees another ${key}`)
      }
      if (closes && !hall && away && t > since + 2 && left) {
        // Across the way home it is on, which nobody plans anew.
        const { leg } = company as unknown as { leg: ScoutLeg }, roll = leg.parts.filter(part => part.kind === 'roll' && part.end > t).at(-1)
        if (roll?.kind === 'roll') {
          const k = roll.path.s.findIndex((s, k) => s > roll.run.metres / 4 && s < roll.run.metres - 12 && Math.hypot(roll.path.x[k] - pose.x, roll.path.z[k] - pose.z) > 20)
          if (k >= 0 && leg.leave < t + 4) { hall = { x: roll.path.x[k], z: roll.path.z[k], radius: 9 }; halls++ }
        }
      }
      if (hall && away) {
        if (Math.hypot(pose.x - hall.x, pose.z - hall.z) < hall.radius + TUMBLER_RADIUS) throw Error('rolls through the hall')
        if (pose.speed < .05 && pose.stand > .9) waited += FRAME
      }
      if (left && !clear(pose.x, pose.z, .3)) throw Error('in a stone on the way home')
      if (last && (away || !hall) && Math.hypot(pose.x - last.x, pose.z - last.z) > 1.05 * SCOUT.sprint * FRAME) throw Error(`jumped on the way home at ${t - START}`)
      last = { x: pose.x, z: pose.z }
      farthest = Math.max(farthest, Math.hypot(pose.x - x, pose.z - z))
      if (left && !away) break
    }
    if (hall) expect(waited, 'waits before the hall').toBeGreaterThan(2)
    console.log('HALL', seed, how, hall ? waited.toFixed(1) : 'none')
    expect(farthest).toBeGreaterThan(60)
    expect(left).toBe(true)
    expect(late, 'somebody came later').toBeDefined()
    expect(company.sample(t, pose), 'home').toBe(false)
  }, 60_000)

  // The truck drives through the very place the scout would have at that moment, straight on and without braking.
  it.each(['beside Rey', 'on its way home'])('lets a truck by that drives across its way %s', when => {
    if (!plan || !offered) return
    const home = meeting(plan, world, from => outing(world, from, 120, 20)), length = 3, width = 1.25
    /** One trip, and with a truck the least room between the two. */
    const trip = (truck?: { x: number; z: number; vx: number; vz: number; at: number }) => {
      let { t } = home, began = 0, least = Infinity
      const walk = walker(world, home.from.x, home.from.z), { rey } = walk, room = theRoom(rey, data.size, () => t), company = new ScoutCompany(plan, world, true)
      const pose = newScoutState(), drawn = { x: 0, y: 0, z: 0, yaw: NaN }
      resetCreatureEvents()
      setCreatureRoom({ active: () => true, companions: () => true, speaksFor: id => id === 1, send: e => room.send(e) })
      room.hear.push(receiveCreatureEvent)
      for (let n = 0; n < 60 * 60; n++) {
        t += FRAME
        walk.step(FRAME); room.deliver()
        const driving = truck && Math.abs(t - truck.at) < 8 ? [{ id: 9, x: truck.x + truck.vx * (t - truck.at), z: truck.z + truck.vz * (t - truck.at), vx: truck.vx, vz: truck.vz, radius: Math.hypot(length, width) }] : []
        company.update(t, FRAME, rey, [], driving)
        const away = company.sample(t, pose, [], driving)
        if (!away) { if (began) throw Error('home too soon'); continue }
        if (!Number.isNaN(drawn.yaw)) followRoll(pose, drawn, drawn.yaw, [], FRAME, ground, 1.3 * SCOUT.sprint)
        Object.assign(drawn, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw })
        if (!clear(pose.x, pose.z, .3)) throw Error('rolls into a stone as it makes way')
        if (!began) { if (t > room.chain[0].start + 2) { began = t; walk.go(home.way.there, 7.5) } continue }
        if (when !== 'beside Rey' && t > began + 5) { walk.stop(); rey.onFoot = false }
        if (!truck && t > began + 8 && pose.speed > 5 && (when === 'beside Rey' || room.chain.at(-1)!.cue === COMPANY.goodbye)) return { t, x: pose.x, z: pose.z, yaw: pose.yaw, least }
        for (const { x, z, vx, vz } of driving) {
          const v = Math.hypot(vx, vz), dx = pose.x - x, dz = pose.z - z
          least = Math.min(least, Math.hypot(Math.max(0, Math.abs(dx * vx + dz * vz) / v - length), Math.max(0, Math.abs(dz * vx - dx * vz) / v - width)) - TUMBLER_RADIUS)
        }
        if (truck && t > truck.at + 3) break
      }
      return { t, x: pose.x, z: pose.z, yaw: pose.yaw, least }
    }
    const met = trip()
    for (const speed of [15, 30]) for (const angle of [.8, Math.PI / 2, 2.4]) {
      const way = angle - met.yaw
      expect(trip({ x: met.x, z: met.z, vx: speed * Math.cos(way), vz: speed * Math.sin(way), at: met.t }).least, `${speed} m/s, ${angle}`).toBeGreaterThan(.5)
    }
  }, 60_000)
})

it('never stops in a pocket that only a hairpin leads out of', () => {
  // Free ground is two lanes, one on from the other right back in a sharp corner.
  const lanes = [[0, 0, 50, 0], [50, 0, 30, 20]], off = (x: number, z: number) => Math.min(...lanes.map(([ax, az, bx, bz]) => {
    const dx = bx - ax, dz = bz - az, u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)))
    return Math.hypot(x - ax - u * dx, z - az - u * dz)
  }))
  const back = new WayBack({ ground: () => 0, liquid: () => -9, clear: (x, z, radius) => off(x, z) + radius < 1.5 }, { x: 0, z: 0 }, 60)
  drain(back.fill())
  expect(back.reaches({ x: 40, z: 0 })).toBe(true)
  expect(back.between({ x: 45, z: 0 }, { x: 0, z: 0 })).toBeDefined()
  for (const at of [{ x: 45, z: 5 }, { x: 40, z: 10 }, { x: 30, z: 20 }]) expect(back.reaches(at), `${at.x}, ${at.z}`).toBe(false)
})

it('goes on in the middle of a hop when it has to swerve', () => {
  // The hop was taken for a climb, which used up every frame: it hung in the air and let Rey run away.
  const drawn = { x: 0, y: SCOUT.hop as number, z: 0 }, pose = newScoutState()
  for (let n = 1; n <= 30; n++) {
    pose.x = n * SCOUT.sprint * FRAME; pose.z = 1.5; pose.y = SCOUT.hop
    followRoll(pose, drawn, 0, [], FRAME, () => 0, 1.3 * SCOUT.sprint)
    drawn.x = pose.x; drawn.y = pose.y; drawn.z = pose.z
  }
  expect(drawn.x).toBeCloseTo(30 * SCOUT.sprint * FRAME, 3)
  expect(drawn.z).toBeCloseTo(1.5, 3)
  expect(drawn.y).toBeCloseTo(SCOUT.hop, 3)
})

it('stays with Rey to the end on most worlds', () => {
  expect(trips.filter(Boolean).length).toBeGreaterThan(.7 * trips.length)
  expect(trips.length).toBeGreaterThan(0)
  expect(houses, 'a house in its way somewhere').toBeGreaterThan(0)
  expect(halls, 'a hall across its way home somewhere').toBeGreaterThan(0)
})

it('is one scout for the picture, the map, Search and the link, near its ground or not, and the others play on', () => {
  const seed = WORLDS.find(s => { const { plan, world } = mars(s); return plan && drain(worthATrip(plan, world)) })!
  const { data, sampler, world, clear, ground } = mars(seed)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), game = { scene, camera, isPaused: false }
  const clock = { now: START }
  setDayClock(() => clock.now)
  const fauna = createAresFauna({ data, game: game as unknown as Game, sampler, clear, liquidHeightAt: () => sea })
  try {
    const plan = fauna.plan!, state = newTumblerState()
    const { t, from, way } = meeting(plan, world, from => outing(world, from, 140, 20))
    clock.now = t
    tumblerPose(plan, 0, t, ground, state)
    const walk = walker(world, from.x, from.z), { rey } = walk
    const friends = creatureFinds([forEachWildlife], { x: state.x, z: state.z }, data.size).filter(f => f.friend)
    expect(friends.map(f => [f.name, f.live])).toEqual([['Rust Tumbler Scout', 'rust-tumbler-scout']])
    let pushed = 0
    setWorldVehicles(() => [rey])
    setVehicleDeflector(() => { pushed++; return true })
    const roots = scene.getObjectByName('Ares wildlife')!.children.filter(node => /^Rust tumbler/.test(node.name) && !(node as THREE.Mesh).isMesh)
    let seconds = 1, farthest = 0
    const frame = () => {
      clock.now += FRAME; seconds += FRAME
      walk.step(FRAME)
      camera.position.set(rey.x, rey.y + 2, rey.z + 4)
      fauna.update(seconds)
    }
    for (let n = 0; n < 60 * 8; n++) frame()
    walk.go(way.there, 14)
    for (let n = 0; n < 60 * 9; n++) {
      frame()
      const scout = roots[0].position
      farthest = Math.max(farthest, Math.hypot(scout.x - plan.site.x, scout.z - plan.site.z))
      if (n % 60) continue
      const seen: { x: number; z: number; id?: string }[] = [], marks: { x: number; z: number }[] = []
      forEachWildlife((x, _y, z, _r, _b, id) => { seen.push({ x, z, id }) })
      forEachWildlifeMark(m => { marks.push({ x: m.x, z: m.z }) })
      expect(seen).toHaveLength(TUMBLERS)
      expect(seen.filter(s => s.id === 'rust-tumbler-scout')).toHaveLength(1)
      for (const place of [seen[0], marks[0], fauna.whereabouts!('rust-tumbler', clock.now)!]) expect(Math.hypot(place.x - scout.x, place.z - scout.z)).toBeLessThan(.4)
      for (let i = 1; i < TUMBLERS; i++) {
        tumblerPose(plan, i, clock.now, ground, state)
        expect(Math.hypot(roots[i].position.x - state.x, roots[i].position.z - state.z), 'the others keep their round').toBeLessThan(.4)
      }
    }
    expect(farthest).toBeGreaterThan(60)
    // Once in some minutes Rey walks into it. A few steps together are no wrestling match.
    expect(pushed, 'coming along hardly ever pushes').toBeLessThan(2)
    pushed = 0
    // Who walks into it all the same meets the soft shield every tumbler has, and it stays where it is.
    // After a run it rolls out past them, stops and comes back.
    walk.stop()
    for (let n = 0; n < 60 * 15; n++) frame()
    for (let n = 0; n < 60 * 8 && !pushed; n++) {
      const at = roots[0].position, far = Math.hypot(at.x - rey.x, at.z - rey.z) || 1
      rey.vx = 2 * (at.x - rey.x) / far; rey.vz = 2 * (at.z - rey.z) / far
      rey.x += rey.vx * FRAME; rey.z += rey.vz * FRAME; rey.y = ground(rey.x, rey.z) + .9
      clock.now += FRAME; seconds += FRAME
      fauna.update(seconds)
    }
    expect(pushed, 'its shield holds Rey off').toBeGreaterThan(0)
    game.isPaused = true
    const held = roots[0].position.clone()
    for (let n = 0; n < 30; n++) { seconds += FRAME; fauna.update(seconds) }
    expect(roots[0].position.equals(held)).toBe(true)
  } finally { fauna.dispose() }
}, 60_000)
