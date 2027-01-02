/**
 * The hawk in Rey's company (#2050). If this fails a player sees the hawk jump, fly through a hill, a fir or a base, hang in
 * another place on a friend's screen, or vanish when its guest leaves the game.
 *
 * `HAWK_REPORT=1` prints the whole replay: the gap between the two over time.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import {
  COMPANY, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_EVENT_WINDOW, CREATURE_PLANS, creatureFollows, creatureTripFits, creatureTripReach,
  decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { nearestImage } from '../../shared/wrap'
import { builtHeight } from '../../src/world/creatures/builtHeight'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { MODE_PERCH, type FlightPath, type FlightWorld } from '../../src/world/creatures/flight/plan'
import { flightPose, newFlightPose, type FlightPose } from '../../src/world/creatures/flight/pose'
import { ALPINE_CANOPY, ALPINE_SKY_CAST, birdPoseFrom, planAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { HAWK_COMPANY, HawkCompany, type HawkLand } from '../../src/world/creatures/skyFauna/hawkCompany'
import { multiLakeFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import type { WorldPerson } from '../../src/world/people'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { WATER } from './sierraWorlds'

const HAWK = ALPINE_SKY_CAST.findIndex(k => k.name === 'Red-tailed hawk'), kind = ALPINE_SKY_CAST[HAWK]
const REPORT = !!process.env.HAWK_REPORT
const WORLDS = [373048, 894493, 90210]
/** Worlds with something built within a walk of one of its seats: a base in the first three, a ramp in the others. */
const BUILT_WORLDS = [42, 894493, 7, 373048, 31337]
/** Metres from everything the world has built that the hawk has to keep. */
const APART = 3
const DT = 1 / 60

interface Valley { seed: number; round: FlightPath; land: HawkLand; bare: HawkLand['surface']; near: (x: number, y: number, z: number) => number; trees: ReturnType<typeof forestOccupancy> }
const kept = new Map<number, Valley>()
function valley(seed: number): Valley {
  let v = kept.get(seed)
  if (v) return v
  const alpine = planetById('alpine')!
  const terrain = sharedTerrain(seed, settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } }), { sealed: true })
  const sampler = new HeightSampler(terrain), trees = forestOccupancy(terrain), { grassy, stillWater } = faunaGround(sampler, WATER)
  const world: FlightWorld = {
    seed, canopy: ALPINE_CANOPY, ground: (x, z) => sampler.heightAt(x, z), water: stillWater, grassy, clear: (x, z, r) => !trees.overlaps(x, z, r),
  }
  const round = planAlpineSky(world, multiLakeFaunaFrame(terrain, sampler).lake.centre, terrain).paths[HAWK]
  const bare = (x: number, z: number) => Math.max(world.ground(x, z), stillWater?.(x, z) ?? -Infinity), built = builtHeight(terrain, HAWK_COMPANY.berth)
  // Whole metres to the nearest thing built that reaches as high as `y`: 0 inside it, and 12 for anything further.
  const rings = Array.from({ length: 13 }, (_, m) => builtHeight(terrain, m))
  v = { seed, round, trees, bare, near: (x, y, z) => { const m = rings.findIndex(top => top(x, z) > y); return m < 0 ? 12 : Math.max(0, m - 1) }, land: {
    size: terrain.size, canopy: ALPINE_CANOPY, clear: world.clear, built, surface: (x, z) => Math.max(bare(x, z), built(x, z)),
  } }
  kept.set(seed, v)
  return v
}

/** Room seconds when it has just sat down, for each of its seats. */
const seats = (round: FlightPath) => round.knots.flatMap((a, i) =>
  a.mode === MODE_PERCH && round.knots[i + 1]?.mode === MODE_PERCH ? [{ t: a.t - round.phase + 3 * round.period, x: a.x, z: a.z }] : [])

interface Look { f: FlightPose; head: number }
function pose(company: HawkCompany, round: FlightPath, t: number): Look {
  const f = newFlightPose(), together = company.sample(t, f)
  if (!together) flightPose(round, t, f)
  const bird = birdPoseFrom(f, t, kind.beat, kind.dihedral, .5, { spread: 0, flex: 0, tuck: 0, flap: 0, strokeSpeed: 0, dihedral: 0, tail: 0, tailTwist: 0, tailPitch: 0, headYaw: 0, headPitch: 0, legs: 1, grip: 1, level: 0, stride: 0, beak: 0 })
  if (together) { const g = company.gaze(t, f); bird.headYaw += (g.yaw - bird.headYaw) * g.weight }
  return { f, head: bird.headYaw }
}

const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)))
const ACROSS = ['step', 'yaw', 'pitch', 'roll', 'head'] as const
type Jump = Record<typeof ACROSS[number], number>
const none = (): Jump => ({ step: 0, yaw: 0, pitch: 0, roll: 0, head: 0 })
function jump(most: Jump, a: Look, b: Look) {
  most.step = Math.max(most.step, Math.hypot(b.f.x - a.f.x, b.f.y - a.f.y, b.f.z - a.f.z))
  for (const k of ['yaw', 'pitch', 'roll'] as const) most[k] = Math.max(most[k], turned(a.f[k], b.f[k]))
  most.head = Math.max(most.head, Math.abs(b.head - a.head))
}

interface Trip { records: CreatureEvent[]; refused: string[]; rows: string[]; most: Jump; apart: number; gone: number; walked: number; together: number; farFromRound: number; lowest: number; near: number; behind: number; ended: number }

/** One outing at 60 Hz. `walk` gives Rey's velocity by time since the hawk set off; a guest who has gone is undefined. */
function outing(v: Valley, seat: { t: number; x: number; z: number }, walk: (since: number, walked: number) => { vx: number; vz: number; onFoot?: boolean } | undefined, late = Infinity, built?: HawkLand): Trip {
  const { round, land, bare } = v, trip: Trip = { records: [], refused: [], rows: [], most: none(), apart: 0, gone: 0, walked: 0, together: 0, farFromRound: 0, lowest: Infinity, near: Infinity, behind: 0, ended: NaN }
  const first = walk(0, 0)!, way = Math.hypot(first.vx, first.vz) || 1
  const rey: WorldPerson = { id: 1, onFoot: true, x: seat.x - first.vx / way * 6, z: seat.z - first.vz / way * 6, y: 0, vx: 0, vy: 0, vz: 0, heading: Math.atan2(-first.vx, -first.vz) }
  const sent: { e: CreatureEvent; at: number }[] = [], chain: CreatureEvent[] = []
  let now = seat.t + 4, here = true
  resetCreatureEvents()
  // The room's own rules, and a tenth of a second each way.
  setCreatureRoom({ active: () => true, companions: () => true, speaksFor: () => here, send: raw => {
    const e = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(raw))))
    const speed = Math.hypot(rey.vx!, rey.vz!)
    const why = !e ? 'shape' : !creatureTripFits(e, now) ? 'length' : Math.abs(e.start - now) > CREATURE_EVENT_WINDOW ? 'start'
      : e.after ? !creatureFollows(chain, e) && 'chain' : speed > 3 && 'fast'
    const reach = e ? Math.hypot(nearestImage(e.x / 4, rey.x, land.size) - rey.x, nearestImage(e.z / 4, rey.z, land.size) - rey.z) : 0
    if (why || reach > creatureTripReach(e!, speed)) { trip.refused.push(`${why || 'reach'} at ${now.toFixed(1)}`); return }
    chain.push(e!); trip.records.push(e!); sent.push({ e: e!, at: now + .2 })
  } })
  const mine = new HawkCompany()
  let theirs: HawkCompany | undefined, last: Look | undefined, since = NaN, row = -Infinity, steady = 0
  try {
    for (let i = 0; i < 400 * 60; i++) {
      now += DT
      if (now - seat.t > 8 && !chain.length) break
      if (!Number.isFinite(since) && chain.length && now >= chain[0].start + HAWK_COMPANY.look + 1) since = now
      const step = Number.isFinite(since) ? walk(now - since, trip.walked) : { vx: 0, vz: 0 }
      here = !!step
      if (step) {
        steady = step.vx === rey.vx && step.vz === rey.vz && (step.vx || step.vz) ? steady + DT : 0
        rey.vx = step.vx; rey.vz = step.vz; rey.onFoot = step.onFoot ?? true
        if (step.vx || step.vz) rey.heading = Math.atan2(-step.vx, -step.vz)
        rey.x += step.vx * DT; rey.z += step.vz * DT
        rey.y = bare(rey.x, rey.z) + 1
        trip.walked += Math.hypot(step.vx, step.vz) * DT
      }
      let news = false
      while (sent.length && sent[0].at <= now) { receiveCreatureEvent(sent.shift()!.e); news = true }
      mine.update(round, land, now, DT, here ? rey : undefined, built)
      // Somebody who comes halfway knows only the room's records, and builds the hawk's whole way again from them.
      if (now - since >= late && (news || !theirs)) theirs = new HawkCompany()
      theirs?.update(round, land, now, DT)
      const seen = pose(mine, round, now), { f } = seen
      if (theirs) {
        const other = pose(theirs, round, now)
        trip.apart = Math.max(trip.apart, Math.hypot(other.f.x - f.x, other.f.y - f.y, other.f.z - f.z), turned(other.f.yaw, f.yaw), Math.abs(other.head - seen.head))
      }
      if (last) jump(trip.most, last, seen)
      // It comes to rest: for somebody who has kept their way for a while that should be ahead of them.
      const doing = chain.filter(e => e.start <= now).at(-1)
      if (last && last.f.speed >= .3 && f.speed < .3 && !f.perched && steady > 5 && doing && doing.cue !== COMPANY.greet && doing.cue !== COMPANY.goodbye && !mine.homeward(now)) {
        trip.behind = Math.max(trip.behind, -((f.x - rey.x) * rey.vx! + (f.z - rey.z) * rey.vz!) / Math.hypot(rey.vx!, rey.vz!))
      }
      last = seen
      const over = f.y - (built ?? land).surface(f.x, f.z)
      if (mine.away) trip.near = Math.min(trip.near, v.near(f.x, f.y, f.z))
      if (mine.away && !f.perched) {
        const fromSeat = Math.min(...round.perches.map(p => Math.hypot(p.x - f.x, p.z - f.z)))
        if (fromSeat > 25) trip.lowest = Math.min(trip.lowest, over - (v.trees.overlaps(f.x, f.z, 4) && fromSeat > 90 ? ALPINE_CANOPY - HAWK_COMPANY.low : 0))
      }
      if (mine.away) {
        let near = Infinity
        for (const k of round.knots) near = Math.min(near, Math.hypot(k.x - f.x, k.z - f.z))
        trip.farFromRound = Math.max(trip.farFromRound, near)
      }
      const gap = Math.hypot(f.x - rey.x, f.z - rey.z)
      // Still in company: on a leg that is not a goodbye, and not yet on its way home from it.
      if (step && doing && doing.cue !== COMPANY.goodbye && mine.away && gap < 95 && !mine.homeward(now)) trip.together = trip.walked
      if (Number.isFinite(since) && step && mine.away) trip.gone = Math.max(trip.gone, gap)
      if (chain.length && now - row >= 3 && mine.away) {
        row = now
        const e = chain.filter(one => one.start <= now).at(-1)
        trip.rows.push([(now - chain[0].start).toFixed(0), Object.keys(COMPANY)[e?.cue ?? 0], f.speed < .3 ? f.perched ? 'seat' : 'hangs' : 'flies', trip.walked.toFixed(0), gap.toFixed(0), over.toFixed(0), step ? Math.hypot(step.vx, step.vz).toFixed(1) : 'gone'].join(' | '))
      }
      if (chain.length && now >= chain.at(-1)!.end + 3 && !sent.length) { trip.ended = now; break }
    }
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
  return trip
}

/** The same looks over one whole ordinary round. */
function ordinary(round: FlightPath): Jump {
  const most = none(), company = new HawkCompany()
  let last: Look | undefined
  for (let t = 0; t < round.period; t += DT) { const seen = pose(company, round, t); if (last) jump(most, last, seen); last = seen }
  return most
}

/** 300 metres at `speed`: sharp left at 75, a stop nobody planned at 120, sharper right at 180, another stop at 240. */
const course = (angle: number, speed: number, stop = 8, length = 300) => {
  const left = [stop, stop]
  return (_since: number, walked: number) => {
    for (const i of [0, 1]) if (walked >= 120 * (i + 1) && left[i] > 0) { left[i] -= DT; return { vx: 0, vz: 0 } }
    if (walked >= length) return { vx: 0, vz: 0, onFoot: false }
    const a = angle + (walked < 75 ? 0 : walked < 180 ? 1.75 : -.52)
    return { vx: Math.cos(a) * speed, vz: Math.sin(a) * speed }
  }
}
/** The same stops and no turns: as far as somebody gets in 300 metres. */
const straight = (angle: number, speed: number) => {
  const walk = course(0, speed)
  return (since: number, walked: number) => { const v = walk(since, walked), go = v.vx || v.vz ? speed : 0; return { ...v, vx: Math.cos(angle) * go, vz: Math.sin(angle) * go } }
}
/** A slow walk, Rey's walk, their swim and their run with a key held down (`rey.walkSpeed`, `rey.runSpeed`), metres a second. */
const SPEEDS = [3.5, 7.5, 8.6, 14]
/** The way with the most open ground, as somebody on foot would pick. With `past`, the one that goes closest by something built. */
function openWay({ land, bare, near }: Valley, seat: { x: number; z: number }, make: (angle: number) => ReturnType<typeof course>, past?: { by: number }): number {
  const turns = past ? 72 : 16
  let best = 0, least = Infinity
  for (let k = 0; k < turns; k++) {
    const angle = k * 2 * Math.PI / turns, walk = make(angle)
    let { x, z } = seat, walked = 0, cost = 0, by = 12, y = bare(x, z)
    while (walked < 300) {
      const v = walk(0, walked)
      if (!v.vx && !v.vz) continue
      x += v.vx * DT * 30; z += v.vz * DT * 30; walked += Math.hypot(v.vx, v.vz) * DT * 30
      const g = bare(x, z)
      by = Math.min(by, near(x, g, z))
      cost += Math.max(0, Math.abs(g - y) - 3) + (land.clear!(x, z, 8) ? 0 : 1); y = g
    }
    // Nobody walks through a wall.
    if (by < 1) cost += 1000
    if (past) cost += by * 50
    if (cost < least) { least = cost; best = angle; if (past) past.by = by < 1 ? 12 : by }
  }
  return best
}

const say = (...lines: string[]) => { if (REPORT) console.log(lines.join('\n')) }
const figures = (j: Jump) => ACROSS.map(k => `${k} ${j[k].toFixed(4)}`).join(', ')
afterEach(() => { setCreatureRoom(undefined); resetCreatureEvents() })

describe('the hawk in company', () => {
  it.each(WORLDS)('keeps somebody company for 300 metres in world %i, walking and running, over sharp turns and stops', seed => {
    const v = valley(seed), usual = ordinary(v.round), whole = new Set<number>()
    let behind = 0
    for (const seat of seats(v.round)) for (const speed of SPEEDS) {
      const angle = openWay(v, seat, a => course(a, speed)), trip = outing(v, seat, course(angle, speed), 20)
      const done = trip.together >= 295
      say(`\nWORLD ${seed} seat ${seat.x.toFixed(0)},${seat.z.toFixed(0)} at ${speed} m/s: ${done ? 'WHOLE' : 'SHORT'}, together for ${trip.together.toFixed(0)} m, legs ${trip.records.length}, widest gap ${trip.gone.toFixed(0)}, far from round ${trip.farFromRound.toFixed(0)}, lowest ${trip.lowest.toFixed(1)}, from anything built ${trip.near}, stopped behind ${trip.behind.toFixed(0)}, second client apart ${trip.apart}`,
        `  trip  ${figures(trip.most)}`, `  round ${figures(usual)}`, '  s | leg | hawk | walked | gap | height | Rey', ...trip.rows.map(r => '  ' + r), ...trip.refused.map(r => '  REFUSED ' + r))
      if (done) whole.add(speed)
      if (trip.behind > 15) behind++
      expect(trip.refused, `${seed} at ${speed}`).toEqual([])
      expect(trip.apart, `${seed} at ${speed}: one hawk on both screens`).toBeLessThan(.01)
      expect(trip.lowest, `${seed} at ${speed}: clear air`).toBeGreaterThan(HAWK_COMPANY.low - .05)
      // Where one path takes over from another nothing may move faster than the hawk can fly and turn.
      expect(trip.most.step, `${seed} at ${speed}`).toBeLessThan(Math.max(usual.step, Math.hypot(HAWK_COMPANY.fastest, HAWK_COMPANY.climb) * DT) + .01)
      for (const k of ['yaw', 'pitch', 'roll'] as const) expect(trip.most[k], `${seed} at ${speed}: ${k}`).toBeLessThan(Math.max(usual[k], 4.5 * DT) + .005)
      expect(trip.most.head, `${seed} at ${speed}: head`).toBeLessThan(Math.max(usual.head, 4.5 * DT) + .005)
    }
    // A slow walk takes longer than the hawk can be away from its round on some of them: that one is only reported.
    for (const speed of SPEEDS.slice(1)) expect([...whole], `${seed}: 300 m at ${speed} m/s from one of its seats at least`).toContain(speed)
    expect(behind, `${seed}: it stops ahead of somebody who walks on`).toBeLessThanOrEqual(1)
  }, 180_000)

  it('keeps clear of the bases, arches and domes on its guest\'s way, and never goes in under them', () => {
    let found = 0
    for (const seed of BUILT_WORLDS) {
      const v = valley(seed), past = { by: 12 }
      let seat = seats(v.round)[0], angle = 0, by = 12, way = course
      for (const one of seats(v.round)) for (const kind of [course, straight]) {
        const a = openWay(v, one, k => kind(k, 7.5), past)
        if (past.by < by) { by = past.by; seat = one; angle = a; way = kind }
      }
      if (by > 8) { say(`\nBUILT ${seed}: nothing stands on a way from any of its ${seats(v.round).length} seats`); continue }
      for (const speed of [3.5, 7.5, 14]) {
        const trip = outing(v, seat, way(angle, speed), 20)
        say(`\nBUILT ${seed} at ${speed} m/s, its guest ${by} m from it: together for ${trip.together.toFixed(0)} m, hawk never nearer than ${trip.near} m, lowest ${trip.lowest.toFixed(1)}, widest gap ${trip.gone.toFixed(0)}, second client apart ${trip.apart}`,
          ...trip.rows.map(r => '  ' + r), ...trip.refused.map(r => '  REFUSED ' + r))
        expect(trip.records.length, `${seed} at ${speed}`).toBeGreaterThan(0)
        expect(trip.refused, `${seed} at ${speed}`).toEqual([])
        expect(trip.near, `${seed} at ${speed}: metres from anything built`).toBeGreaterThanOrEqual(APART)
        expect(trip.apart, `${seed} at ${speed}: one hawk on both screens`).toBeLessThan(.01)
      }
      found++
    }
    expect(found, 'worlds with something built on the way').toBeGreaterThanOrEqual(4)
  }, 300_000)

  it('flies home the same way for both when its guest leaves the game', () => {
    const v = valley(WORLDS[0]), seat = seats(v.round)[0]
    const walk = (since: number) => since > 9 ? undefined : { vx: 5, vz: 0 }
    const trip = outing(v, seat, walk, 5)
    say(`\nDISCONNECT: legs ${trip.records.length}, apart ${trip.apart}`, `  trip  ${figures(trip.most)}`, ...trip.rows.map(r => '  ' + r))
    expect(trip.records.length).toBeGreaterThan(0)
    expect(trip.records.every(e => e.kind === CREATURE_COMPANY && e.plan === CREATURE_PLANS.alpineHawk && e.start >= CREATURE_EVENT_LEAD)).toBe(true)
    expect(trip.records.at(-1)!.cue).not.toBe(COMPANY.goodbye)
    expect(trip.apart).toBeLessThan(.01)
    expect(trip.most.head, 'its head does not snap as it comes home').toBeLessThan(4.5 * DT + .005)
    // Home again, on its round, within the minute the room allows a leg.
    expect(trip.ended - trip.records.at(-1)!.start).toBeLessThan(65)
  }, 60_000)

  it('goes another way where somebody has built since, and both still see one hawk', () => {
    const v = valley(WORLDS[0]), seat = seats(v.round)[0], angle = openWay(v, seat, a => course(a, 5))
    const plain = outing(v, seat, course(angle, 5, 0, 60)), e = plain.records[0]
    // A tower where it would hang first.
    const way = e.heading! * Math.PI / 180, x = e.x / 4 - Math.sin(way) * HAWK_COMPANY.ahead, z = e.z / 4 - Math.cos(way) * HAWK_COMPANY.ahead
    const at = (px: number, pz: number) => Math.hypot(nearestImage(px, x, v.land.size) - x, nearestImage(pz, z, v.land.size) - z) < 9
    const built: HawkLand = { ...v.land, surface: (px, pz) => v.land.surface(px, pz) + (at(px, pz) ? 60 : 0) }
    const trip = outing(v, seat, course(angle, 5, 0, 60), 3, built)
    say(`\nTOWER: heading ${e.heading} became ${trip.records[0]?.heading}, lowest over what is there now ${trip.lowest.toFixed(1)}, second client apart ${trip.apart}`)
    expect(trip.records.length).toBeGreaterThan(0)
    expect(trip.refused).toEqual([])
    expect(trip.records[0].heading).not.toBe(e.heading)
    expect(trip.lowest).toBeGreaterThan(HAWK_COMPANY.low * .7 - .5)
    expect(trip.apart).toBeLessThan(.01)
  }, 60_000)
})
