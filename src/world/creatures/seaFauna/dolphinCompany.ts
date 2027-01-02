/**
 * The spinner dolphin in Rey's company (#2050). It lives in a bay by the beach (`dolphinBay.ts`), comes to somebody who
 * waves or waits by the water, and swims along beside them.
 *
 * The room agrees on one short leg after another (shared/creatureEvents.ts). A leg says where its guest will be as it
 * begins, which way they go and whether they swim slowly or fast. The dolphin keeps beside that course for some seconds,
 * then circles where it ends, and turns home in good time by itself. All of that is worked out from the record, the leg
 * before it, the world as it was made and the room clock, so every screen shows the same dolphin, and a guest who leaves
 * the game in the middle strands nobody.
 *
 * Only the guest's own client looks for legs. One that would leave the water it needs is never offered.
 */
import {
  COMPANY, COMPANY_HOPS, COMPANY_SECONDS, CREATURE_COMPANY, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_TRIP_LIMITS,
  creatureCooldown, decodeCreatureEvent, encodeCreatureEvent, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { nearestImage } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { companyEnabled, creatureRoom, creatureRoomEpoch, retellCreatureEvents, takeCreatureEvent } from '../events'
import type { SwimObstacleCheck } from '../swim/behave'
import type { PodPlan, SwimSea } from '../swim/plan'
import { podPose, newSwimPose, type SwimPose } from '../swim/pose'
import type { BayChart } from './dolphinBay'

/** How the dolphin keeps company. Metres, seconds and metres a second. */
export const DOLPHIN_COMPANY = {
  /** Somebody this near who waits quietly is company. From further off it comes for a wave. */
  near: 16, wave: 70, patience: 1.8,
  /** Where it swims: this far to the side of its guest and this far before them. */
  beside: 3.4, ahead: 2.2,
  /** The two speeds it knows for its guest, and where the one ends and the other begins. */
  slow: 3.5, fast: 8.6, between: 6,
  /** It keeps to its guest's last course for so long when no new leg comes, then circles there. */
  onward: 5,
  /** The circle round somebody who stays in one place, and its speed there. */
  circle: 5, idle: 1.7,
  fastest: 13, homeward: 8.5, gather: 9,
  /** The tightest it turns, radians a second, and how fast it goes into a turn. */
  bank: 3.2, lean: 14,
  /** The least water it enters. Its belly and the stroke of its tail keep this far over the sand, from its middle, and by a steep shore its nose and flukes have at least `ends`. */
  least: 2.4, sand: .95, ends: .95,
  /** How deep its middle swims. Near its guest it goes under their feet, where there is the water for it. */
  down: 1.2, under: 2.15, passing: 3, apart: .9, clear: 1.2, sink: 1.1,
  /** Its dive or climb for every metre along. */
  steep: .5,
  /** It keeps this far off the shore and off walls. */
  shore: 7, along: 5,
  /** How long it circles before it starts home, and the time it leaves itself for that. */
  stay: 16, settle: 3.5, margin: 5,
  /** A guest further off than this, and further with every moment, has gone their own way. */
  lost: 42, lostFor: 4,
  /** Its guest is this far from where the leg has them, or heads so many radians off: a new leg. */
  drift: 1.6, veer: .22,
} as const
const C = DOLPHIN_COMPANY
const plan = CREATURE_PLANS.spinnerDolphin
const MOST = CREATURE_TRIP_LIMITS[CREATURE_COMPANY].most
/** Seconds from one place worked out to the next. Between them it swims a smooth curve. */
const STEP = .2
/** Half the time a pose reads its heading across, the same as on its round (swim/pose.ts). */
const READ = .12
/** Over how many seconds a leg lets the dive or climb of the one before it run out. */
const RUNOUT = 1
/** Its depth is the mean over so many steps to either side. */
const ROUND = 4
/** Seconds to hold a breath it was about to take, and to take it after all. */
const HOLD = 1.2
/** How far under the surface the feet of a swimming guest hang. */
const FEET = 1.2

type Point = { x: number; z: number }
interface State { x: number; z: number; h: number; speed: number; turn: number; down: number; sinks: number; free: number }

/** The bay's water and its round: all a leg is built from besides its record. */
export interface DolphinWater { sea: SwimSea; chart: BayChart; round: PodPlan }

export interface DolphinLeg {
  event: CreatureEvent
  /** x, z and metres under the surface, every `STEP` seconds from the start. */
  at: Float64Array
  /** Its heading, speed and rate of turn there: where the next leg takes over. */
  going: Float32Array
  /** How much of a breath it takes there, 1 to 0: it holds it while it is under its guest. */
  free: Float32Array
  /** How fast it goes down as the leg takes over, metres a second. */
  sinks: number
  /** When it starts home, and whether the end of the leg finds it on its round. */
  leave: number
  home: boolean
  /** Least water between its middle and the bed. */
  sand: number
  /** The same at its nose and flukes, looked at where a shore is near. */
  ends: number
  /** The nearest it comes to its guest's body by its own doing, once it has had time to answer them. */
  close: number
  since: number
  count: number
  prior?: DolphinLeg
}

const ease = (u: number) => { const v = u < 0 ? 0 : u > 1 ? 1 : u; return v * v * (3 - 2 * v) }
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v
const speedOf = (cue: number) => cue === COMPANY.play ? C.fast : cue === COMPANY.follow ? C.slow : 0
const body = newSwimPose(), later = newSwimPose(), to = { x: 0, z: 0 }, near = { room: 0, gx: 0, gz: 0 }

/** The share of a breath at `t`, as on its round. */
function breathAt(round: PodPlan, t: number): number {
  const { breathEvery, breathFor } = round.options, phase = t - Math.floor(t / breathEvery) * breathEvery
  return phase < breathFor ? Math.sin(Math.PI * phase / breathFor) ** 2 : 0
}

/** One of a leg's three curves (x, z and how deep) at `t`, smooth through every step. */
function trackAt(leg: DolphinLeg, t: number, c: number): number {
  const { at } = leg, last = at.length / 3 - 1, u = clamp((t - leg.event.start) / STEP, 0, last), i = Math.min(last - 1, Math.floor(u)), f = u - i
  const b = at[i * 3 + c], e = at[(i + 1) * 3 + c]
  const a = i ? at[(i - 1) * 3 + c] : b - startPace(leg, c), g = i + 2 <= last ? at[(i + 2) * 3 + c] : 2 * e - b
  return b + .5 * f * (e - a + f * (2 * a - 5 * b + 4 * e - g + f * (3 * (b - e) + g - a)))
}

/** The share of a breath it is at, on a leg or on its round. */
function breathOf(w: DolphinWater, leg: DolphinLeg | undefined, t: number): number {
  while (leg && t < leg.event.start) leg = leg.prior
  const breath = breathAt(w.round, t)
  return breath && leg && t < leg.event.end ? breath * freeAt(leg, t) : breath
}
function freeAt({ free, event }: DolphinLeg, t: number): number {
  const u = clamp((t - event.start) / STEP, 0, free.length - 1), i = Math.min(free.length - 2, Math.floor(u))
  return free[i] + (free[i + 1] - free[i]) * (u - i)
}

/** Where a leg has the dolphin. Past its ends it reads the leg before, or the round. */
function placeAt(w: DolphinWater, leg: DolphinLeg | undefined, t: number, out: { x: number; y: number; z: number }): void {
  while (leg && t < leg.event.start) leg = leg.prior
  if (!leg || t >= leg.event.end) {
    podPose(w.round, w.sea, 0, t, body)
    out.x = body.x; out.y = body.y; out.z = body.z
    return
  }
  const top = w.sea.sea - .12, down = trackAt(leg, t, 2)
  out.x = trackAt(leg, t, 0); out.z = trackAt(leg, t, 1)
  // A dive takes it under its guest. It breathes where its round has it breathe.
  out.y = w.sea.sea - down + (top - (w.sea.sea - down)) * breathOf(w, leg, t)
}
/** What it moved in the step before the first: its speed as the leg takes over. */
const startPace = (leg: DolphinLeg, c: number) =>
  c === 2 ? leg.sinks * STEP : (c ? Math.sin(leg.going[0]) : Math.cos(leg.going[0])) * leg.going[1] * STEP

/** The whole pose of a travelling dolphin at `t`, read off its own track as its round's is. */
function legPose(w: DolphinWater, leg: DolphinLeg, t: number, out: SwimPose): SwimPose {
  placeAt(w, leg, t - READ, p0); placeAt(w, leg, t + READ, p2); placeAt(w, leg, t, p1)
  const size = w.sea.size
  // Its round runs in the copy of the world the bay lies in.
  p0.x = nearestImage(p0.x, p1.x, size); p0.z = nearestImage(p0.z, p1.z, size)
  p2.x = nearestImage(p2.x, p1.x, size); p2.z = nearestImage(p2.z, p1.z, size)
  const vx = (p2.x - p0.x) / (2 * READ), vy = (p2.y - p0.y) / (2 * READ), vz = (p2.z - p0.z) / (2 * READ), flat = Math.hypot(vx, vz)
  out.x = p1.x; out.y = p1.y; out.z = p1.z
  out.speed = Math.hypot(flat, vy)
  if (flat > .02) { out.hx = vx / flat; out.hz = vz / flat }
  out.yaw = Math.atan2(-out.hz, out.hx)
  out.pitch = Math.atan2(vy, Math.max(flat, .25))
  const ax = p1.x - p0.x, az = p1.z - p0.z, bx = p2.x - p1.x, bz = p2.z - p1.z
  const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz) / READ
  // As on its round at a cruise, and less for its speed in a dash: it would roll over and back in a blink.
  out.roll = clamp(turn * flat * .09 / (1 + flat * .2), -.7, .7)
  const breath = breathOf(w, leg, t)
  out.breath = breath; out.air = out.spin = out.upright = out.away = out.rest = out.afloat = 0
  out.mood = breath > .5 ? 'breathing' : 'travelling'
  return out
}
const p0 = { x: 0, y: 0, z: 0 }, p1 = { x: 0, y: 0, z: 0 }, p2 = { x: 0, y: 0, z: 0 }

/** Where the dolphin is and how it goes as a leg takes over. */
function origin(w: DolphinWater, prior: DolphinLeg | undefined, t: number): State {
  if (prior && t < prior.event.end) {
    const i = clamp((t - prior.event.start) / STEP, 0, prior.at.length / 3 - 1), k = Math.min(Math.floor(i), prior.at.length / 3 - 2), f = i - k, g = prior.going
    placeAt(w, prior, t, p1)
    return { x: p1.x, z: p1.z, h: g[k * 3] + wrapAngle(g[k * 3 + 3] - g[k * 3]) * f, speed: g[k * 3 + 1] + (g[k * 3 + 4] - g[k * 3 + 1]) * f,
      turn: g[k * 3 + 2] + (g[k * 3 + 5] - g[k * 3 + 2]) * f, down: trackAt(prior, t, 2), sinks: (trackAt(prior, t + .02, 2) - trackAt(prior, t - .02, 2)) / .04, free: freeAt(prior, t) }
  }
  podPose(w.round, w.sea, 0, t, body); podPose(w.round, w.sea, 0, t + STEP, later)
  return { x: body.x, z: body.z, h: Math.atan2(body.hz, body.hx), speed: Math.hypot(later.x - body.x, later.z - body.z) / STEP,
    turn: wrapAngle(Math.atan2(later.hz, later.hx) - Math.atan2(body.hz, body.hx)) / STEP, down: w.round.options.cruiseDepth, sinks: 0, free: 1 }
}

/**
 * Swim one leg from its record and the one before it. Nothing where there is no water for it. With `end` unknown (the
 * guest's client, which looks for the leg) the record's end is set to when it is home.
 */
export function dolphinLeg(w: DolphinWater, e: CreatureEvent, prior?: DolphinLeg, seek = false): DolphinLeg | undefined {
  // Where something stands in its way on the one side of its guest there is often water on the other.
  return swim(w, e, prior, seek, 1) ?? (speedOf(e.cue ?? 0) ? swim(w, e, prior, seek, -1) : undefined)
}

function swim(w: DolphinWater, e: CreatureEvent, prior: DolphinLeg | undefined, seek: boolean, keep: 1 | -1): DolphinLeg | undefined {
  if ((e.after ?? 0) !== (prior?.event.start ?? 0)) return
  const { sea, chart, round } = w, { size } = sea, { start, cue = 0 } = e
  const s = origin(w, prior, start), since = prior?.since ?? start
  const until = Math.min(start + MOST, since + COMPANY_SECONDS) - .05
  const angle = (e.heading ?? 0) * Math.PI / 180, ux = -Math.sin(angle), uz = -Math.cos(angle), pace = speedOf(cue)
  const gx = nearestImage(e.x / 4, s.x, size), gz = nearestImage(e.z / 4, s.z, size)
  const onward = pace ? C.onward : 0, leaving = cue === COMPANY.goodbye
  // It stays on the side it is on, unless that side has no water.
  let side = (s.x - gx) * -uz + (s.z - gz) * ux >= 0 ? keep : -keep
  const wet = (k: number, t: number) => chart.open(gx + ux * (pace * t + C.ahead) - uz * k * C.beside, gz + uz * (pace * t + C.ahead) + ux * k * C.beside)
  if (pace && !(wet(side, 0) && wet(side, 1.5) && wet(side, 3)) && wet(-side, 0) && wet(-side, 1.5) && wet(-side, 3)) side = -side
  const n = Math.ceil((until - start) / STEP), xs: number[] = [s.x], zs: number[] = [s.z], going: number[] = [s.h, s.speed, s.turn], want: number[] = [s.down], offs: number[] = [Infinity], free: number[] = [s.free]
  let { x, z, h, speed, turn } = s, leave = Infinity, met = 0, end = seek ? Infinity : e.end, spin = 0
  for (let k = 0; k < n && start + k * STEP < end; k++) {
    const t = start + k * STEP, on = t - start, moving = on < onward
    const px = gx + ux * pace * Math.min(on, onward), pz = gz + uz * pace * Math.min(on, onward), dx = x - px, dz = z - pz, off = Math.hypot(dx, dz)
    let vx: number, vz: number, deep: number = C.under + (C.down - C.under) * ease((off - C.passing - 1.5) / 2.5), top: number = C.fastest
    const way = chart.way(x, z), back = way / C.homeward + C.margin + C.settle
    if (leave === Infinity && (leaving ? on >= .4 : on >= onward + C.stay || t + back >= until)) leave = t
    if (t >= leave) {
      podPose(round, sea, 0, t, body); podPose(round, sea, 0, t + STEP, later)
      const rx = x + nearestImage(body.x - x, 0, size), rz = z + nearestImage(body.z - z, 0, size), far = Math.hypot(rx - x, rz - z)
      if (way > 26) {
        chart.homeward(x, z, to)
        const d = Math.hypot(to.x - x, to.z - z) || 1
        vx = (to.x - x) / d * C.homeward; vz = (to.z - z) / d * C.homeward
      } else {
        // On to its place on the round, and along with it.
        const close = Math.min(C.homeward, far * .9) / (far || 1)
        vx = (later.x - body.x) / STEP + (rx - x) * close; vz = (later.z - body.z) / STEP + (rz - z) * close
      }
      if (off > C.passing + 4) deep = round.options.cruiseDepth
      if (seek && end === Infinity) {
        met = far < .8 ? met + STEP : 0
        if (met > .6) end = t + C.settle
      }
    } else if (moving) {
      to.x = px + ux * C.ahead - uz * side * C.beside; to.z = pz + uz * C.ahead + ux * side * C.beside
      if (!chart.nearest(to.x, to.z, to)) return
      vx = ux * pace + (to.x - x) * 1.1; vz = uz * pace + (to.z - z) * 1.1
    } else {
      // Round and round them, the way it already goes.
      spin ||= dx * Math.sin(h) - dz * Math.cos(h) >= 0 ? 1 : -1
      const a = Math.atan2(dz, dx) + spin * .55
      to.x = px + C.circle * Math.cos(a); to.z = pz + C.circle * Math.sin(a)
      const wet = chart.open(to.x, to.z)
      if (!wet && !chart.nearest(to.x, to.z, to)) return
      const d = Math.hypot(to.x - x, to.z - z) || 1, v = clamp((Math.max(d, off) - C.circle) * 1.2, C.idle, C.fastest)
      vx = (to.x - x) / d * v; vz = (to.z - z) / d * v
      top = Math.max(C.idle, v)
    }
    // Round its guest and not through them, on its way home too.
    if ((moving || t >= leave) && off < C.passing) { const push = (C.passing - off) * 3 / (off || 1); vx += dx * push; vz += dz * push }
    chart.clearance(x, z, near)
    if (near.room < C.shore) {
      const push = (C.shore - near.room) * .8, grade = Math.hypot(near.gx, near.gz)
      vx += near.gx * push; vz += near.gz * push
      // Right beside it: along it, and no further in.
      const into = grade > .05 && near.room < C.along ? (vx * near.gx + vz * near.gz) / grade : 0
      if (into < 0) { vx -= near.gx / grade * into; vz -= near.gz / grade * into }
    }
    // It goes where it points: round a bend, slower in a sharp one, and never on the spot.
    const v = Math.min(Math.hypot(vx, vz), top), bend = wrapAngle(Math.atan2(vz, vx) - h)
    turn += clamp(clamp(bend * 3, -C.bank, C.bank) - turn, -C.lean * STEP, C.lean * STEP)
    const wantSpeed = Math.max(.6, v * Math.max(.3, Math.cos(bend)))
    const before = speed, old = h
    speed += clamp(wantSpeed - speed, -C.gather * STEP, C.gather * STEP)
    h += turn * STEP
    const mid = old + turn * STEP / 2, go = (before + speed) / 2 * STEP
    x += Math.cos(mid) * go; z += Math.sin(mid) * go
    if (!chart.open(x, z)) return
    xs.push(x); zs.push(z); going.push(h, speed, turn); want.push(deep); offs.push(on < 1 || on > C.onward ? Infinity : off)
    free.push(ease((off - C.clear) / 1.5))
  }
  const count = xs.length
  if (!Number.isFinite(end) || leave === Infinity && !leaving) return
  // Never nearer the sand than it may, seen from some way before a shallow place and until well after it. Each step keeps to
  // the least of those around it, so that their mean below keeps to it too. And no steeper than it swims along.
  const floor = xs.map((px, i) => sea.oceanDepthAt(px, zs[i]) - C.sand), rate = (i: number) => Math.min(C.sink, going[i * 3 + 1] * C.steep) * STEP
  for (let i = 1; i < count; i++) for (let q = Math.max(0, i - ROUND); q <= i + ROUND && q < count; q++) want[i] = Math.min(want[i], floor[q])
  for (let i = count - 2; i > 0; i--) want[i] = Math.min(want[i], want[i + 1] + rate(i))
  for (let i = 1; i < count; i++) want[i] = clamp(want[i], want[i - 1] - rate(i), want[i - 1] + rate(i))
  // A breath is held some way before it goes under its guest, and taken again on the other side.
  for (let i = count - 2; i > 0; i--) free[i] = Math.min(free[i], free[i + 1] + STEP / HOLD)
  for (let i = 1; i < count; i++) free[i] = clamp(free[i], free[i - 1] - STEP / HOLD, free[i - 1] + STEP / HOLD)
  const at = new Float64Array(count * 3), breathes = new Float32Array(count)
  let sand = Infinity, close = Infinity, ends = Infinity
  for (let i = 0; i < count; i++) {
    const wide = Math.min(ROUND, i, count - 1 - i)
    let sum = 0, holds = 0
    for (let q = -wide; q <= wide; q++) { sum += want[i + q]; holds += free[i + q] }
    let down = sum / (2 * wide + 1)
    breathes[i] = holds / (2 * wide + 1)
    // The dive or climb of the leg before runs out over its first second: its nose does not snap level at a join.
    down += s.sinks * i * STEP * (1 - ease(i * STEP / RUNOUT))
    at[i * 3] = xs[i]; at[i * 3 + 1] = zs[i]; at[i * 3 + 2] = down
    // Over its last seconds what is left between it and its place on the round goes to nothing.
    const t = start + i * STEP, u = ease(1 - (end - t) / (C.settle - .5))
    if (u > 0) {
      podPose(round, sea, 0, t, body)
      const ax = nearestImage(body.x, xs[i], size), az = nearestImage(body.z, zs[i], size)
      if (u > .3 && Math.hypot(ax - xs[i], az - zs[i]) > 2.5) return
      at[i * 3] += (ax - xs[i]) * u; at[i * 3 + 1] += (az - zs[i]) * u; at[i * 3 + 2] += (round.options.cruiseDepth - down) * u
    }
    sand = Math.min(sand, sea.oceanDepthAt(at[i * 3], at[i * 3 + 1]) - at[i * 3 + 2])
    chart.clearance(xs[i], zs[i], near)
    if (near.room < C.shore) for (const reach of [-1, 1]) {
      ends = Math.min(ends, sea.oceanDepthAt(at[i * 3] + Math.cos(going[i * 3]) * reach, at[i * 3 + 1] + Math.sin(going[i * 3]) * reach) - at[i * 3 + 2])
    }
    // The feet of somebody who swims hang `FEET` metres down. It may pass under them, and not come up there to breathe.
    if (offs[i] < 2) close = Math.min(close, Math.hypot(offs[i], Math.max(0, at[i * 3 + 2] * (1 - breathAt(round, t) * breathes[i]) - FEET)))
  }
  return { event: seek ? { ...e, end } : e, at, going: Float32Array.from(going), free: breathes, sinks: s.sinks, leave, home: true, sand, ends, close, since, count: (prior?.count ?? 0) + 1, prior }
}

/** Whether the room's record is the one this leg was built from: then nothing is built again. */
const same = (leg: DolphinLeg | undefined, e: CreatureEvent, prior?: DolphinLeg) => !!leg && leg.prior === prior &&
  String(encodeCreatureEvent(leg.event)) === String(encodeCreatureEvent(e))

/** Nothing solid on the whole track, looked at every metre or so at a cruise. */
function clearWay({ at }: DolphinLeg, clear: SwimObstacleCheck): boolean {
  let x = Infinity, z = Infinity
  for (let i = 0; i < at.length; i += 3) {
    if (Math.abs(at[i] - x) + Math.abs(at[i + 1] - z) < 1.5) continue
    x = at[i]; z = at[i + 1]
    if (!clear(x, z, .8)) return false
  }
  return true
}

export class DolphinCompany {
  /** What the prompt calls it, after "Wave to". */
  readonly friends = 'the spinner dolphin'
  /** Rey could be greeted or answered now: the controls show it (iceFauna/activeCompany.ts). */
  inviting = false
  private leg?: DolphinLeg
  private pending?: DolphinLeg
  private offered?: DolphinLeg
  /** A leg found in the last frame, still to be swum as the room's record has it. */
  private draft?: { event: CreatureEvent; prior?: DolphinLeg }
  private epoch = -1
  private water?: DolphinWater
  private calm = 0
  private stopped = 0
  private apart = 0
  private gap = 0
  private next = 0
  private restUntil = 0
  private lastWho = -1
  private readonly here = newSwimPose()
  private readonly pos = { x: 0, z: 0 }

  /** On a leg, or about to set off on one. */
  get away() { return !!(this.leg || this.pending) }

  /** Who it is with, or -1. */
  get guest() { return (this.leg ?? this.pending)?.event.who ?? -1 }

  /** On its way back to its bay. */
  homeward(t: number) { const leg = this.at(t); return !!leg && t >= leg.leave }

  private at(t: number) {
    const leg = this.pending && t >= this.pending.event.start ? this.pending : this.leg
    return leg && t >= leg.event.start && t < leg.event.end ? leg : undefined
  }

  /** The travelling dolphin at room time `t`, or false while it is on its round. */
  sample(t: number, out: SwimPose): boolean {
    // A pose is read a moment to either side. Across a join it must see the leg that is about to begin.
    const next = this.pending, leg = next && t + READ >= next.event.start ? next : this.at(t)
    if (!leg || !this.water) return false
    legPose(this.water, leg, t, out)
    return true
  }

  /** How much it looks at its guest, 0 to 1, and where they were as the leg began. The same on every screen. */
  gaze(t: number, out: Point): number {
    const leg = this.at(t)
    if (!leg || leg.event.cue === COMPANY.goodbye || t >= leg.leave) return 0
    out.x = leg.event.x / 4; out.z = leg.event.z / 4
    return speedOf(leg.event.cue ?? 0) ? 0 : ease((t - leg.event.start) / 1.2) * ease((leg.leave - t) / 1.2)
  }

  private fly(leg: DolphinLeg) {
    this.leg = leg
    // The start of a pose is read a moment back, in the leg before. What lies before that is over.
    if (leg.prior) leg.prior.prior = undefined
  }

  /** `clear`: whether nothing solid stands at a place now, a player's own pieces and the rocks with it. Only a new leg asks. */
  update(water: DolphinWater, t: number, dt: number, rey?: WorldPerson, clear?: SwimObstacleCheck): void {
    if (this.epoch !== creatureRoomEpoch || this.water !== water) {
      this.epoch = creatureRoomEpoch
      this.water = water
      this.leg = this.pending = this.offered = this.draft = undefined
      this.calm = this.stopped = this.apart = this.next = this.restUntil = 0
      retellCreatureEvents(plan, 0, 0)
    }
    const room = creatureRoom(), { size } = water.sea
    if (this.pending && t >= this.pending.event.start) { this.fly(this.pending); this.pending = undefined }
    if (room) for (let e; (e = takeCreatureEvent(plan, 0, 0, t));) {
      const prior = e.after ? this.pending ?? this.leg : undefined
      const leg = same(this.offered, e, prior) ? this.offered : dolphinLeg(water, e, prior)
      if (!leg) continue
      if (e.start > t) this.pending = leg
      else this.fly(leg)
    }
    if (this.leg && t >= this.leg.event.end) {
      this.restUntil = this.leg.event.end + creatureCooldown(this.leg.event)
      this.lastWho = this.leg.event.who
      this.leg = undefined
    }
    this.inviting = false
    if (!rey || !companyEnabled() || (room && !room.speaksFor(rey.id)) ||
      !Number.isFinite(rey.x + rey.y + rey.z + (rey.vx ?? 0) + (rey.vz ?? 0) + (rey.heading ?? 0) + t)) return
    const claim = this.pending ?? this.leg
    if (claim && claim.event.who !== rey.id) return
    const vx = rey.vx ?? 0, vz = rey.vz ?? 0, speed = Math.hypot(vx, vz), f = this.here, pos = this.pos
    this.stopped = speed < .5 ? this.stopped + Math.min(dt, .25) : 0
    // Nobody near its bay, and nothing under way: nothing to work out.
    const home = water.round.stops[0]
    if (!claim && Math.hypot(nearestImage(rey.x, home.x, size) - home.x, nearestImage(rey.z, home.z, size) - home.z) > C.wave + 12) { this.calm = 0; return }
    if (!this.sample(t, f)) podPose(water.round, water.sea, 0, t, f)
    pos.x = nearestImage(rey.x, f.x, size); pos.z = nearestImage(rey.z, f.z, size)
    const d = Math.hypot(pos.x - f.x, pos.z - f.z)
    this.apart = claim && d > C.lost && d > this.gap ? this.apart + Math.min(dt, .25) : claim && d > C.lost ? this.apart : 0
    this.gap = d
    if (this.pending) { this.draft = undefined; return }
    if (this.draft) { this.offer(water, t, this.draft, clear); return }
    if (!this.leg) this.greet(water, t, dt, rey, speed, d)
    else this.lead(water, t, rey, speed, d, this.leg)
  }

  private greet(water: DolphinWater, t: number, dt: number, rey: WorldPerson, speed: number, d: number) {
    const level = rey.y - water.sea.sea
    if (!rey.onFoot || speed > 3 || d > C.wave || level > 12 || level < -4 || (this.lastWho === rey.id && t < this.restUntil)) { this.calm = 0; return }
    this.inviting = true
    this.calm = d <= C.near ? this.calm + Math.min(dt, .25) : 0
    if ((this.calm < C.patience && !rey.waving) || t < this.next) return
    this.propose(water, t, rey, COMPANY.greet, rey.heading ?? 0)
  }

  private lead(water: DolphinWater, t: number, rey: WorldPerson, speed: number, d: number, leg: DolphinLeg) {
    const { cue = 0, start } = leg.event, begin = t + CREATURE_EVENT_LEAD
    // Once it has started home it goes home.
    if (cue === COMPANY.goodbye || begin >= leg.leave - .1) return
    this.inviting = speed < 3 && d < C.near
    if (begin < start + 1 || t < this.next) return
    if (!rey.onFoot || this.apart > C.lostFor) { this.propose(water, t, rey, COMPANY.goodbye, rey.heading ?? 0, leg); return }
    const vx = rey.vx ?? 0, vz = rey.vz ?? 0, moving = speed > 1, heading = moving ? Math.atan2(-vx, -vz) : rey.heading ?? 0
    const now = moving ? speed > C.between ? COMPANY.play : COMPANY.follow : COMPANY.rest, pace = speedOf(cue)
    if (!moving) {
      // Where its guest has stopped, once they really have.
      const ex = nearestImage(leg.event.x / 4, this.pos.x, water.sea.size) - this.pos.x, ez = nearestImage(leg.event.z / 4, this.pos.z, water.sea.size) - this.pos.z
      if (this.stopped > .3 && (pace || Math.hypot(ex, ez) > C.drift * 2) || leg.leave - begin < 2.5) this.propose(water, t, rey, COMPANY.rest, heading, leg)
      return
    }
    // Where the leg has its guest as the next would begin, and where they will be.
    const a = leg.event.heading! * Math.PI / 180, on = Math.min(begin - start, pace ? C.onward : 0)
    const px = nearestImage(leg.event.x / 4, this.pos.x, water.sea.size) - Math.sin(a) * pace * on, pz = nearestImage(leg.event.z / 4, this.pos.z, water.sea.size) - Math.cos(a) * pace * on
    const off = Math.hypot(this.pos.x + vx * CREATURE_EVENT_LEAD - px, this.pos.z + vz * CREATURE_EVENT_LEAD - pz)
    // The room takes so many legs in so many seconds: the faster they are used up, the less it minds.
    const spare = leg.count / COMPANY_HOPS - (begin - leg.since) / COMPANY_SECONDS, calm = spare > .08 ? 2 : 1
    if (now !== cue || off > C.drift * calm || Math.abs(wrapAngle(heading - a)) > C.veer * calm || on > C.onward - .5) this.propose(water, t, rey, now, heading, leg)
  }

  /** Offer one leg, if there is water for it. One is looked into in a frame. */
  private propose(water: DolphinWater, t: number, rey: WorldPerson, cue: number, heading: number, prior?: DolphinLeg) {
    if (prior && prior.count >= COMPANY_HOPS) return
    // Not in time for the frame it is sent in: a little more than the room asks.
    const start = t + CREATURE_EVENT_LEAD + .1, lead = Math.min(start - t, 1), pos = this.pos
    const e: CreatureEvent = {
      plan, group: 0, member: 0, kind: CREATURE_COMPANY, who: rey.id, start, end: start + 10, cue,
      heading: (Math.round(heading * 180 / Math.PI) % 360 + 360) % 360, after: prior?.event.start ?? 0,
      x: toQuarters(pos.x + (rey.vx ?? 0) * lead), z: toQuarters(pos.z + (rey.vz ?? 0) * lead),
    }
    // As every client will read it, so the leg found is the leg swum.
    const asked = decodeCreatureEvent(encodeCreatureEvent(e))
    const found = asked && dolphinLeg(water, asked, prior, true)
    const event = found && decodeCreatureEvent(encodeCreatureEvent(found.event))
    if (event) this.draft = { event, prior }
    else this.next = t + .25
  }

  /** The frame after: swim it once more as the record has it, and hand it to the room. */
  private offer(water: DolphinWater, t: number, { event, prior }: { event: CreatureEvent; prior?: DolphinLeg }, clear?: SwimObstacleCheck) {
    this.draft = undefined
    if (prior !== this.leg || t > event.start - CREATURE_EVENT_LEAD) return
    const leg = dolphinLeg(water, event, prior)
    if (!leg || leg.sand < C.sand - .15 || leg.ends < C.ends || leg.close < C.apart || event.end - event.start < CREATURE_TRIP_LIMITS[CREATURE_COMPANY].least ||
      event.cue !== COMPANY.goodbye && (leg.leave < event.start + 1.5 || clear && !clearWay(leg, clear))) {
      // No water that way. It tries again in a moment, and goes home by the way it has if nothing comes of it.
      this.next = t + .25
      return
    }
    const room = creatureRoom()
    this.offered = leg
    this.calm = 0
    this.next = t + .3
    if (room) room.send(event)
    else this.pending = leg
  }
}
