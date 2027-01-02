/** A few steps off the round during a stop, never a change to the round (#1528). */
import { MathUtils, Vector3 } from 'three/webgpu'
import { goatHeed, goatMineral as salt } from '../../../../shared/faunaParams'
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { BUGGY_EYE, BUGGY_REST } from '../../../core/chaseStand'
import type { SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import { seaLevel } from '../../seaLevel'
import { hardGroundSteps } from '../../terrain/goatTrails/hardGround'
import { mineralSurface, type Rib } from '../../terrain/goatTrails/mineral'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../terrain/roadConstants'
import { NEAR } from '../makeWay'
import { MEET_BERTH, MEET_HERD } from '../meet'
import { bodiesOverlap, legDistance, legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreatureMember } from '../plan'
import { pathSeat, seatOnPath, settlePose, standPose, walkPose, type CreatureGround, type CreaturePose, type CreatureSeat } from '../pose'
import { GOAT_MAX_SLOPE, PERCH_SLOPE } from './goatHabitat'
import type { WorldFaunaContext } from './index'

type Point = { x: number; z: number }
const distance = (p: Point, q: Point) => Math.hypot(q.x - p.x, q.z - p.z)
const span = (leg?: CreatureLeg) => leg ? leg.pre + leg.move + leg.post : 0
const blank = () => ({ x: 0, z: 0, hx: 1, hz: 0 })
const { smoothstep } = MathUtils
// The billy goes just before the kid. Let a goat that must leave early go first.
const orders = [[3, 1, 0, 2], [3, 1, 2, 0], [0, 3, 1, 2], [2, 3, 1, 0], [0, 2, 3, 1], [2, 0, 3, 1]]
const duration = 4 * salt.turn + salt.hesitate

interface Walk {
  from: CreatureSeat
  facing: CreatureSeat
  at: CreatureSeat
  pivot?: CreatureLeg
  step?: CreatureLeg
  travel: number
  start: number
  down: number
  end: number
}

export interface SaltVisit extends Rib {
  stop: number
  park: Point
  /** Start of the billy's turn in room seconds, modulo the circuit. */
  first: number
  walks: Walk[]
  rock: ReturnType<typeof mineralSurface>
}

function approach(member: CreatureMember, from: CreatureSeat, at: CreatureSeat): Walk {
  const { scale, species } = member.spec, { x, z } = from, { hx, hz } = at
  const pivot = turnOnSpot(member.spec, x, z, from.hx, from.hz, hx, hz, 0)
  const facing = pivot ? { x, z, hx, hz } : from
  // A straight, checked strip. Using the usual stride table also lets it take the same
  // footholds in reverse as it backs off the lip before turning to leave.
  const length = distance(from, at)
  let step: CreatureLeg | undefined
  if (length > .04) {
    const n = Math.ceil(length / .06) + 1, ds = length / (n - 1)
    step = legOn({
      n, ds, length, u: new Float64Array(n),
      x: Float64Array.from({ length: n }, (_, i) => x + i * ds * hx),
      z: Float64Array.from({ length: n }, (_, i) => z + i * ds * hz),
      hx: new Float64Array(n).fill(hx), hz: new Float64Array(n).fill(hz),
    }, species.walk, scale, salt.approach * Math.sqrt(scale), 0)
  } else at = facing
  const travel = span(pivot) + span(step)
  return { from, facing, at, pivot, step, travel, start: 0, down: 0, end: 0 }
}

export function saltTime(group: CreatureGroup, visit: SaltVisit, room: number) {
  const t = (room - visit.first) % group.cycle
  return t < -group.cycle / 2 ? t + group.cycle : t > group.cycle / 2 ? t - group.cycle : t
}

/** Evaluate the steps and the two strokes directly from room time, including on late arrival. */
export function saltPose(member: CreatureMember, walk: Walk, t: number, ground: CreatureGround, pose: CreaturePose,
  out = { feed: 0, lick: 0, hold: 0 }) {
  const { start, end, pivot, from, step, facing, at, down } = walk
  if (t < start || t >= end) return
  const elapsed = Math.min(t - start, end - t)
  pose.graze = pose.rest = pose.drink = pose.look = 0
  pose.since = t - start
  pose.until = end - t
  if (pivot && elapsed < span(pivot)) walkPose(member, pivot, elapsed, from, ground, pose)
  else if (step && elapsed < walk.travel) walkPose(member, step, elapsed - span(pivot), facing, ground, pose)
  else standPose(member, at, ground, pose)
  settlePose(member, ground, pose)
  const f = (t - down) / salt.turn
  out.feed = smoothstep(f, 0, .25) * (1 - smoothstep(f, .73, 1))
  out.lick = Math.sin(2 * Math.PI * smoothstep(f, .23, .76)) ** 2
  out.hold = smoothstep(elapsed, 0, .45)
  return out
}

/** A car over the seam or a walk leaves that place empty. Ignore traffic far below the ledge. */
export function blockedSalt(visit: SaltVisit, vehicles: readonly WorldPerson[], size: number) {
  for (const v of vehicles) {
    const r = (v.hull || v.radius || MEET_BERTH) + .7
    const x = visit.x + wrapDelta(visit.x, v.x, size), z = visit.z + wrapDelta(visit.z, v.z, size)
    const d = Math.hypot(x - visit.x, z - visit.z)
    if (Math.abs(v.y - visit.rock.y) > 2.5 + d * GOAT_MAX_SLOPE) continue
    // Keep the usual stand for a moving vehicle. A stationary spectator may come closer.
    const vx = v.vx ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (speed > goatHeed.value && d < NEAR + 6 + 2 * speed) {
      for (const { from } of visit.walks) {
        const dx = from.x - x, dz = from.z - z
        const ahead = MathUtils.clamp((dx * vx + dz * vz) / (speed * speed), 0, 2)
        if (Math.hypot(dx - ahead * vx, dz - ahead * vz) < NEAR) return true
      }
    }
    if (d > r + 6) continue
    if (d < r) return true
    for (const { from, at } of visit.walks) {
      const dx = x - from.x, dz = z - from.z
      const along = MathUtils.clamp(dx * at.hx + dz * at.hz, 0, distance(from, at))
      if (Math.hypot(dx - at.hx * along, dz - at.hz * along) < r) return true
    }
  }
  return false
}

// A visit can last several laps. Parking on a later crossing would lift the whole family
// over an untouched car. Use the actual paths, including the kid's turns between stops.
const routes = new WeakMap<CreatureGroup, { x: number; z: number }[]>()
export const goatCircuit = (group: CreatureGroup) => {
  const known = routes.get(group)
  if (known) return known
  const way: { x: number; z: number }[] = []
  for (const member of group.members) {
    if (!member.legs.length) way.push({ x: member.x, z: member.z })
    for (const { path } of member.legs) {
      const stride = Math.max(1, Math.floor(1 / path.ds))
      for (let i = 0; i < path.n; i += stride) way.push({ x: path.x[i], z: path.z[i] })
    }
  }
  routes.set(group, way)
  return way
}

const up = (slope: number) => 1 / Math.sqrt(1 + slope * slope)
const easy = Math.cos(20 * Math.PI / 180)
const bearings = Array.from({ length: 96 }, (_, k) => ({ x: Math.cos(k * Math.PI / 48), z: Math.sin(k * Math.PI / 48) }))
const offset = (p: Point, r: number, dir: Point) => ({ x: p.x + r * dir.x, z: p.z + r * dir.z })

/** Nothing in the search depends on the current camera, quality, sun position or room time. */
export function* saltPlaces(ctx: Pick<WorldFaunaContext, 'data' | 'sampler' | 'open' | 'unbuilt' | 'clear' | 'liquidHeightAt'>, groups: CreatureGroup[], visits: Map<CreatureGroup, SaltVisit>): Generator<SliceStep> {
  if (!groups.length) return
  const { data, sampler } = ctx, { size, resolution, cell, roadDist } = data
  const land = (x: number, z: number) => sampler.heightAt(x, z)
  const open = ctx.unbuilt?.open ?? ctx.open ?? ctx.clear ?? (() => true)
  const rock = yield* hardGroundSteps(data, land, seaLevel(), { pbr: true, useF16: false, shift: { x: 0, y: 0 } })
  const normal = new Vector3()
  const level = (p: Point) => sampler.normalAt(p.x, p.z, normal).y
  const height = (p: Point) => land(p.x, p.z)
  const row = (p: number) => Math.round((wrapCoord(p, size) + size / 2) / cell)
  const sight = (p: Point, q: Point) => {
    const eye = height(p) + BUGGY_EYE + BUGGY_REST, rise = height(q) + .14 - eye
    const n = Math.ceil(distance(p, q) * 4)
    for (let k = 1; k < n; k++) {
      const x = p.x + (q.x - p.x) * k / n, z = p.z + (q.z - p.z) * k / n
      if (land(x, z) + .06 > eye + rise * k / n || !open(x, z, .12)) return false
    }
    return true
  }
  for (const group of groups) {
    const { members, stops, grid, cycle, phase } = group
    if (!grid || !members[0]?.legs.length || visits.has(group)) continue
    const circuit = goatCircuit(group)
    const room = (q: Point, radius: number) => {
      const i = Math.floor((q.x - grid.corner[0]) / grid.cell), j = Math.floor((q.z - grid.corner[1]) / grid.cell)
      return i >= 0 && j >= 0 && i < grid.n && j < grid.n && grid.clearance[j * grid.n + i] >= .75
        && roadDist[row(q.z) * resolution + row(q.x)] > ROAD_FLAT_HALF + ROAD_SHOULDER + radius + cell
        && open(q.x, q.z, radius)
    }
    let bestCost = Infinity
    const stopsByTime = stops.map((_, s) => {
      const prior = members.map(m => m.legs[(s + stops.length - 1) % stops.length])
      const seats = prior.map(l => pathSeat(l.path, true, blank()))
      const arrive = prior.map(l => l.start + span(l) - (s ? 0 : cycle))
      const leave = members.map(({ legs }) => (legs[s].turn ?? legs[s]).start)
      return { s, seats, arrive, leave, spare: Math.min(...leave) - Math.max(...arrive) }
    }).sort((a, b) => b.spare - a.spare)
    for (const { s, seats, arrive, leave, spare } of stopsByTime) {
      if (spare < duration) continue
      yield
      const centre = seats.reduce((p, q) => ({ x: p.x + q.x / seats.length, z: p.z + q.z / seats.length }), { x: 0, z: 0 })
      const local = circuit.filter(q => distance(q, centre) < 8)
      const offers: { site: Rib; score: number; goals: CreatureSeat[] }[] = []
      for (let k = 0; k < bearings.length; k += 2) {
        if (!(k % 8)) yield
        const dir = bearings[k]
        for (const r of [1, 1.5, 2, 2.5, 3, 3.5, 4]) {
          const site = { ...offset(centre, r, dir), hx: -dir.z, hz: dir.x }
          if (!room(site, .85) || rock(site.x, site.z) < .5 || local.some(p => distance(p, site) < 1.1)) continue
          // Spread their noses along the same vein in the order they already stand.
          const goals = seats.map((p, i) => {
            const across = (p.x - site.x) * site.hx + (p.z - site.z) * site.hz
            const aim = { x: site.x + site.hx * Math.tanh(across) * .59, z: site.z + site.hz * Math.tanh(across) * .59 }
            const d = distance(p, aim), hx = (aim.x - p.x) / d, hz = (aim.z - p.z) / d
            const walk = Math.max(0, d - salt.reach * members[i].spec.scale - salt.setback)
            return { x: p.x + hx * walk, z: p.z + hz * walk, hx, hz }
          })
          const longest = Math.max(...goals.map((p, i) => distance(p, seats[i])))
          if (longest > 4.5 || goals.some(p => level(p) < up(PERCH_SLOPE))) continue
          offers.push({ site, goals, score: longest + Math.abs(height(site) - height(centre)) })
        }
      }
      if (!offers.length) continue
      let places: Point[] | undefined
      let tries = 0
      for (const { site, goals } of offers.sort((a, b) => a.score - b.score)) {
        if (!(tries++ % 6)) yield
        if (goals.some((q, i) => {
          const p = seats[i], steps = Math.max(1, Math.ceil(distance(p, q) / .2))
          for (let j = 0; j <= steps; j++) {
            const t = { x: p.x + (q.x - p.x) * j / steps, z: p.z + (q.z - p.z) * j / steps }
            if (!room(t, .55) || level(t) < up(GOAT_MAX_SLOPE)) return true
          }
          return false
        })) continue
        // A steep break between toes and nose is a ledge. A goat must be able to reach
        // the seam without extending its neck past the same limit as grazing.
        const lips = goals.map((q, i) => {
          const reach = salt.reach * members[i].spec.scale
          return { x: q.x + reach * q.hx, z: q.z + reach * q.hz }
        })
        if (lips.some((lip, i) => Math.abs(height(lip) - height(goals[i])) > .14 * members[i].spec.scale)
          || height(lips[1]) > height(lips[3]) + .03) continue
        const walks = goals.map((q, i) => approach(members[i], seats[i], q))
        const first = turns(group, walks, arrive, leave)
        if (first === undefined) continue
        // A clear line over terrain can still put the billy between the driver and
        // the kid. Check their silhouettes halfway through each turn, including returns.
        // Only search for parking once four walks actually fit. On each ring,
        // only trail samples within a car's clearance of that radius can rule it out.
        if (!places) {
          places = []
          const radii = circuit.map(q => distance(q, centre))
          for (let r = 5; r <= 29; r++) {
            yield
            const near = circuit.filter((_, i) => Math.abs(radii[i] - r) <= MEET_HERD)
            for (const dir of bearings) {
              const p = offset(centre, r, dir)
              if (level(p) < easy || near.some(q => (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < MEET_HERD ** 2)) continue
              if (!open(p.x, p.z, MEET_BERTH) || height(p) <= ctx.liquidHeightAt(p.x, p.z)) continue
              if ([0, 24, 48, 72].some(k => Math.abs(height(offset(p, 3, bearings[k])) - height(p)) > 1.3)) continue
              places.push(p)
            }
          }
          if (!places.length) break
        }
        const rows = walks.map(w => walks.map(other => seatAt(other, w.down + salt.turn / 2, blank())))
        let park: Point | undefined, best = Infinity
        for (const [i, p] of places.entries()) {
          if (!(i % 128)) yield
          const d = distance(site, p)
          if (d < 8 || d > 25) continue
          const dx = (p.x - site.x) / d, dz = (p.z - site.z) / d
          const cost = Math.abs(d - 15) * .12 + Math.abs(height(p) - height(site)) * .25
            + viewCost(group, rows, lips, dx, dz)
          if (cost >= best || !sight(p, site) || !lips.every(q => sight(p, q))) continue
          best = cost; park = p
        }
        if (!park || best >= bestCost) continue
        yield
        const rock = mineralSurface(site, land, lips[1], park, lips[3])
        if (rock.height(lips[1].x, lips[1].z) >= rock.height(lips[3].x, lips[3].z)) continue
        bestCost = best
        visits.set(group, { ...site, stop: s, park, first: (first - phase + cycle) % cycle, walks, rock })
        if (bestCost < 4) break
      }
      if (bestCost < 4) break
    }
  }
}

/** Put long walks in the middle of the pause where there is time on both sides.
 * Keep their normal pace. With no room for four complete walks we try another spot. */
function turns(group: CreatureGroup, walks: Walk[], arrive: number[], leave: number[]) {
  for (const order of orders) {
    let earliest = -Infinity, latest = Infinity
    for (const [slot, i] of order.entries()) {
      const w = walks[i]
      const offset = slot - order.indexOf(3)
      w.down = offset * salt.turn + (offset > 0 ? salt.hesitate : 0)
      earliest = Math.max(earliest, arrive[i] + w.travel - w.down + .4)
      latest = Math.min(latest, leave[i] - w.travel - w.down - salt.turn - .4)
    }
    if (earliest > latest) continue
    const first = (earliest + latest) / 2
    for (const [i, w] of walks.entries()) {
      const watch = i === 1 ? salt.turn + salt.hesitate : 0
      w.start = Math.max(arrive[i] - first + .1, w.down - w.travel - watch - .45)
      w.end = Math.min(leave[i] - first - .1, w.down + salt.turn + w.travel + .45)
    }
    if (apart(group, walks)) return first
  }
}

function sample(leg: CreatureLeg, elapsed: number, p: CreatureSeat) {
  seatOnPath(leg.path, legDistance(leg, elapsed - leg.pre), p)
}

function seatAt(walk: Walk, t: number, p: CreatureSeat) {
  const { from, at, pivot, step, start } = walk
  const elapsed = Math.min(t - start, walk.end - t)
  if (elapsed <= 0) return from
  if (pivot && elapsed < span(pivot)) sample(pivot, elapsed, p)
  else if (step && elapsed < walk.travel) sample(step, elapsed - span(pivot), p)
  else return at
  return p
}

function viewCost(group: CreatureGroup, rows: CreatureSeat[][], lips: Point[], dx: number, dz: number) {
  let cost = 0
  for (let i = 0; i < rows.length; i++) {
    const watch = i === 1 || i === 3 ? 1 : .3
    const nose = lips[i], body = rows[i][i]
    const dot = body.hx * dx + body.hz * dz
    if (dot < -.35) cost += watch * 4
    for (let j = 0; j < rows[i].length; j++) {
      const q = rows[i][j], x = q.x - nose.x, z = q.z - nose.z
      if (i === j || dx * x + dz * z <= 0) continue
      const width = (.22 + .53 * Math.abs(q.hx * dz - q.hz * dx)) * group.members[j].spec.scale
      if (Math.abs(x * dz - z * dx) < width + .12) cost += watch * 8
    }
  }
  return cost
}

/** Check the four walks together including their pivots. No search or collision planning in play. */
function apart(group: CreatureGroup, walks: Walk[]) {
  const scratch = walks.map(() => blank()), places = scratch.slice()
  const radii = group.members.map(m => m.spec.scale * m.spec.species.radius)
  const end = Math.max(...walks.map(w => w.end))
  for (let t = Math.min(...walks.map(w => w.start)); t <= end; t += .1) {
    for (let i = 0; i < walks.length; i++) {
      const p = places[i] = seatAt(walks[i], t, scratch[i])
      for (let j = 0; j < i; j++) {
        const q = places[j]
        if (bodiesOverlap(p.x, p.z, p.hx, p.hz, radii[i], q.x, q.z, q.hx, q.hz, radii[j])) return false
      }
    }
  }
  return true
}
