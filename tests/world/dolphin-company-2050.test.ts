/**
 * The Tropic's friendly dolphin (#2050). If this fails a player finds no dolphin by the beach, sees it swim through sand,
 * a wall or its guest, jump, or hang in another place on a friend's screen, or the pod at sea is not the pod it was.
 *
 * `DOLPHIN_REPORT=1` prints every swim.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  COMPANY, CREATURE_COMPANY, CREATURE_EVENT_WINDOW, CREATURE_PLANS, creatureFollows, creatureTripFits, creatureTripReach,
  decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { nearestImage, wrapDistance } from '../../shared/wrap'
import { drain } from '../../src/core/sliced'
import { builtHeight } from '../../src/world/creatures/builtHeight'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { BAYS, BayChart } from '../../src/world/creatures/seaFauna/dolphinBay'
import { DOLPHIN_COMPANY, DolphinCompany, type DolphinWater } from '../../src/world/creatures/seaFauna/dolphinCompany'
import { BAY_DOLPHIN, DOLPHIN_POD, planTropicSea, type TropicSeaPlan } from '../../src/world/creatures/seaFauna/world'
import { planPod } from '../../src/world/creatures/swim/plan'
import { newSwimPose, podPose, type SwimPose } from '../../src/world/creatures/swim/pose'
import type { WorldPerson } from '../../src/world/people'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

const WORLDS = [canonicalSeed('archipelago'), 4242], DT = 1 / 60, REPORT = !!process.env.DOLPHIN_REPORT

interface Lagoon { plan: TropicSeaPlan; water: DolphinWater; arrival: { x: number; z: number }; wall: (x: number, z: number) => number; ground: HeightSampler }
const kept = new Map<number, Lagoon>()
function lagoonOf(seed: number): Lagoon {
  let l = kept.get(seed)
  if (l) return l
  applyPlanet('archipelago', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), ground = new HeightSampler(data)
  const plan = planTropicSea(data, { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() })
  const { bay, swims, sea } = plan
  if (!bay || !swims) throw Error(`no bay for the dolphin in world ${seed}`)
  l = { plan, arrival: materializationPointOf(ground), ground, wall: builtHeight(data, 1), water: { sea, round: bay.round, chart: drain(BayChart.steps(bay, sea.size, swims)) } }
  kept.set(seed, l)
  return l
}
afterEach(() => { setCreatureRoom(undefined); resetCreatureEvents(); applyPlanet('volcanic', 1); snapSeaLevel() })

type Walk = (since: number, swum: number) => { vx: number; vz: number; onFoot?: boolean } | undefined
const turned = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)))

/** One swim at 60 Hz with the room's own rules. A guest who has gone is undefined; `late` is when a second client joins. */
function outing({ water, wall, ground }: Lagoon, walk: Walk, late = Infinity) {
  const { sea, round } = water, trip = { records: [] as CreatureEvent[], refused: [] as string[], swum: 0, together: 0, gap: 0, step: 0, yaw: 0, pitch: 0, roll: 0, apart: 0, sand: Infinity, ends: Infinity, body: Infinity, dashed: Infinity, walls: 0, ended: NaN }
  let now = 5000
  const at = podPose(round, sea, 0, now, newSwimPose()), rey: WorldPerson = { id: 1, onFoot: true, x: at.x + 5, z: at.z, y: sea.sea - .28, vx: 0, vy: 0, vz: 0, heading: 0 }
  const sent: { e: CreatureEvent; at: number }[] = [], chain: CreatureEvent[] = []
  let here = true, since = NaN, changed = -Infinity
  resetCreatureEvents()
  setCreatureRoom({ active: () => true, companions: () => true, speaksFor: () => here, send: raw => {
    const e = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(raw)))), speed = Math.hypot(rey.vx!, rey.vz!)
    const why = !e ? 'shape' : !creatureTripFits(e, now) ? 'length' : Math.abs(e.start - now) > CREATURE_EVENT_WINDOW ? 'start'
      : e.after ? !creatureFollows(chain, e) && 'chain' : speed > 3 && 'fast'
    const reach = e ? Math.hypot(nearestImage(e.x / 4, rey.x, sea.size) - rey.x, nearestImage(e.z / 4, rey.z, sea.size) - rey.z) : 0
    if (why || reach > creatureTripReach(e!, speed)) { trip.refused.push(`${why || 'reach'} at ${now.toFixed(1)}`); return }
    chain.push(e!); trip.records.push(e!); sent.push({ e: e!, at: now + .2 })
  } })
  const mine = new DolphinCompany()
  let theirs: DolphinCompany | undefined, last: SwimPose | undefined
  const look = (one: DolphinCompany) => { const p = newSwimPose(); return one.sample(now, p) ? p : podPose(round, sea, 0, now, p) }
  for (let i = 0; i < 300 * 60; i++) {
    now += DT
    if (Number.isNaN(since) && chain.length && now > chain[0].start + 2) since = now
    const step = Number.isNaN(since) ? { vx: 0, vz: 0 } : walk(now - since, trip.swum)
    here = !!step
    if (step) {
      if (step.vx !== rey.vx || step.vz !== rey.vz) changed = now
      rey.vx = step.vx; rey.vz = step.vz; rey.onFoot = step.onFoot ?? true
      if (step.vx || step.vz) rey.heading = Math.atan2(-step.vx, -step.vz)
      rey.x += step.vx * DT; rey.z += step.vz * DT
      trip.swum += Math.hypot(step.vx, step.vz) * DT
    }
    let news = false
    while (sent.length && sent[0].at <= now) { receiveCreatureEvent(sent.shift()!.e); news = true }
    mine.update(water, now, DT, here ? rey : undefined)
    if (now - since >= late && (news || !theirs)) theirs = new DolphinCompany()
    theirs?.update(water, now, DT)
    const p = look(mine)
    if (theirs) { const q = look(theirs); trip.apart = Math.max(trip.apart, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z), turned(p.yaw, q.yaw)) }
    if (last) {
      trip.step = Math.max(trip.step, Math.hypot(nearestImage(p.x, last.x, sea.size) - last.x, p.y - last.y, nearestImage(p.z, last.z, sea.size) - last.z))
      for (const k of ['yaw', 'pitch', 'roll'] as const) trip[k] = Math.max(trip[k], turned(last[k], p[k]))
    }
    last = p
    if (mine.away) {
      trip.sand = Math.min(trip.sand, p.y - ground.heightAt(p.x, p.z))
      // Nose and flukes too, a metre either way, the lower half of the tail's stroke with them.
      for (const r of [-1, 1]) trip.ends = Math.min(trip.ends, p.y + r * Math.sin(p.pitch) - .24 - ground.heightAt(p.x + r * p.hx, p.z + r * p.hz))
      if (wall(p.x, p.z) > -Infinity) trip.walls++
      const dx = nearestImage(rey.x, p.x, sea.size) - p.x, dz = nearestImage(rey.z, p.z, sea.size) - p.z, flat = Math.hypot(dx, dz)
      if (step) {
        // To Rey's upright body, from two thirds of a metre over their middle to nine tenths under it. Somebody who turns into
        // it at full speed can touch it before the room has agreed on an answer: that is their doing and counts apart.
        const close = Math.hypot(flat, Math.max(0, p.y - (rey.y + .64), rey.y - .92 - p.y))
        if (now - changed > 1.2) trip.body = Math.min(trip.body, close)
        else trip.dashed = Math.min(trip.dashed, close)
        const doing = chain.filter(e => e.start <= now).at(-1)
        if (!Number.isNaN(since) && doing && doing.cue !== COMPANY.goodbye && !mine.homeward(now)) { trip.gap = Math.max(trip.gap, flat); trip.together = trip.swum }
      }
    }
    if (chain.length && now > chain.at(-1)!.end + 2 && !sent.length) { trip.ended = now; break }
  }
  return trip
}

/** 300 metres: sharp left at 75, a stop nobody planned at 120, back to the right at 180, another stop at 240. */
const course = (angle: number, speed: number): Walk => {
  const left = [8, 8]
  return (_since, swum) => {
    for (const i of [0, 1]) if (swum >= 120 * (i + 1) && left[i] > 0) { left[i] -= DT; return { vx: 0, vz: 0 } }
    if (swum >= 300) return { vx: 0, vz: 0, onFoot: false }
    const a = angle + (swum < 75 ? 0 : swum < 180 ? 1.75 : -.52)
    return { vx: Math.cos(a) * speed, vz: Math.sin(a) * speed }
  }
}
/** The way with the most water, as somebody who swims would pick. */
function wetWay({ plan: { sea, swims }, water: { round } }: Lagoon): number {
  let best = 0, least = Infinity
  for (let k = 0; k < 24; k++) {
    let x = round.stops[0].x + 5, z = round.stops[0].z, dry = 0
    for (let w = 0; w < 300; w += 3) {
      const a = k * Math.PI / 12 + (w < 75 ? 0 : w < 180 ? 1.75 : -.52)
      x += Math.cos(a) * 3; z += Math.sin(a) * 3
      if (!swims!(x, z)) dry += 100
      dry += 1 / Math.max(1, sea.oceanDepthAt(x, z))
    }
    if (dry < least) { least = dry; best = k * Math.PI / 12 }
  }
  return best
}

describe('the friendly dolphin', () => {
  it.each(WORLDS)('has a bay by the beach in world %i, over clear sand, and comes up to breathe there', seed => {
    const { plan: { bay, sea, swims }, arrival, wall } = lagoonOf(seed), p = newSwimPose()
    if (!bay || !swims) throw Error('no bay')
    expect(wrapDistance(bay.x, bay.z, arrival.x, arrival.z, sea.size)).toBeLessThan(BAYS[bay.choice].far + 5)
    let highest = -Infinity
    for (let t = 0; t < bay.round.path.period * 2; t += .1) {
      podPose(bay.round, sea, 0, t, p)
      expect(swims(p.x, p.z) && wall(p.x, p.z) === -Infinity).toBe(true)
      expect(p.y - (sea.sea - sea.oceanDepthAt(p.x, p.z))).toBeGreaterThan(DOLPHIN_COMPANY.sand)
      highest = Math.max(highest, p.y - sea.sea)
    }
    // Its back out of the water, not only its breath.
    expect(highest).toBeGreaterThan(-.2)
  }, 60_000)

  it('leaves the other six where they were', () => {
    const { plan: { dolphins, sea } } = lagoonOf(WORLDS[0]), was = planPod(sea, DOLPHIN_POD), p = newSwimPose(), q = newSwimPose()
    expect(dolphins.members).toHaveLength(DOLPHIN_POD.members)
    for (let m = 0; m < BAY_DOLPHIN; m++) for (let t = 0; t < was.path.period; t += 7.3) {
      expect(podPose(dolphins, sea, m, t, p)).toEqual(podPose(was, sea, m, t, q))
    }
  }, 60_000)

  it.each(WORLDS)('swims 300 metres beside somebody in world %i, slow and fast, over sharp turns and stops', seed => {
    const l = lagoonOf(seed), angle = wetWay(l)
    for (const speed of [3.5, DOLPHIN_COMPANY.fast]) {
      const trip = outing(l, course(angle, speed), 20), say = `${seed} at ${speed}`
      if (REPORT) console.log(say, JSON.stringify({ ...trip, records: trip.records.length }))
      expect(trip.refused, say).toEqual([])
      expect(trip.together, say).toBeGreaterThan(295)
      expect(trip.apart, `${say}: one dolphin on both screens`).toBeLessThan(.01)
      expect(trip.sand, `${say}: clear of the sand`).toBeGreaterThan(DOLPHIN_COMPANY.sand - .2)
      expect(trip.body, `${say}: round its guest and not through them`).toBeGreaterThan(.75)
      expect(trip.ends, `${say}: nose and flukes out of the ground`).toBeGreaterThan(.1)
      expect(trip.walls, `${say}: out of everything built`).toBe(0)
      expect(trip.step, say).toBeLessThan(DOLPHIN_COMPANY.fastest * DT * 1.1)
      expect(trip.yaw, say).toBeLessThan((DOLPHIN_COMPANY.bank + 2) * DT)
      expect(trip.pitch, say).toBeLessThan(.1)
      expect(trip.roll, say).toBeLessThan(.2)
    }
  }, 120_000)

  // Every Tropic world must have its bay. Too long for each run of the tests: two worlds stand for the rest there.
  it.runIf(REPORT).each([373048, 7, 42, 1234, 5150, 777, 31337, 90210, 894493, 2027, 11, 600613])('has a bay and keeps company in world %i too', seed => {
    const l = lagoonOf(seed), { bay } = l.plan, angle = wetWay(l)
    console.log('BAY', seed, JSON.stringify({ choice: bay!.choice, ring: bay!.ring, depth: bay!.depth, from: bay!.from }))
    for (const speed of [3.5, DOLPHIN_COMPANY.fast]) {
      const { records, ...trip } = outing(l, course(angle, speed), 20)
      console.log('SWIM', seed, speed, JSON.stringify({ ...trip, records: records.length }))
      expect(trip.refused).toEqual([])
      expect(trip.apart).toBeLessThan(.01)
      expect(trip.sand).toBeGreaterThan(DOLPHIN_COMPANY.sand - .2)
      expect(trip.ends).toBeGreaterThan(.1)
      expect(trip.body).toBeGreaterThan(.75)
      expect(trip.pitch).toBeLessThan(.1)
      expect(trip.walls).toBe(0)
    }
  }, 60_000)

  it('swims home the same way for both when its guest leaves the game', () => {
    const l = lagoonOf(WORLDS[0]), angle = wetWay(l), trip = outing(l, since => since > 9 ? undefined : { vx: Math.cos(angle) * 3.5, vz: Math.sin(angle) * 3.5 }, 5)
    expect(trip.records.length).toBeGreaterThan(0)
    expect(trip.records.every(e => e.kind === CREATURE_COMPANY && e.plan === CREATURE_PLANS.spinnerDolphin)).toBe(true)
    expect(trip.records.at(-1)!.cue).not.toBe(COMPANY.goodbye)
    expect(trip.apart).toBeLessThan(.01)
    expect(trip.ended - trip.records.at(-1)!.start).toBeLessThan(65)
  }, 60_000)
})
