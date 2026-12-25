/**
 * A Buggy driven along a line over a generated world's own ground, and what became of it (#1009).
 *
 * One place for the drive, so the blocking test (monument-road-drive-1009.test.ts) and the report
 * (tools/monument-road-drive.ts) put the same driver on the same vehicle. The real Buggy's wheels
 * and suspension run on the real terrain collider, as in cave-drive-through-705.test.ts.
 *
 * The driver is a test driver, not a player: pure pursuit of the line, a speed it holds below,
 * and a slower speed into a bend, never slower than walking pace. Its paces are shares of the
 * Buggy's top speed on the flat, which comes off the registry (buggy.speed), so retuning the
 * Buggy moves them with it.
 *
 * It always pushes. Its throttle is the shortfall in speed plus a share that keeps rising for as
 * long as the vehicle is under the speed it is holding, up to all the throttle there is, and
 * falls again while it is over. So a drive is given up as stopped only after the vehicle has had
 * full throttle and still made no ground: that is the road's doing, not the driver's. (The first
 * driver asked for throttle in proportion to the shortfall alone. At walking pace that is a
 * fraction of the throttle a small rise needs, and it sat on the flat beside the pad on twelve
 * worlds of twelve while covering the same roads at six times the speed, 24 December 2026.)
 *
 * It is not a pace test. A driver that must always push runs over its speed: on the twelve
 * Alpine worlds' whole roads it averaged 2.5 m/s against a walking pace of 2.0, and 11.7 against
 * 12.2 at a normal speed (Nexus, 24 December 2026). The pace names how hard the road is taken,
 * and nothing here holds the vehicle to it.
 */
import * as THREE from 'three/webgpu'
import { Input } from '../../src/core/Input'
import type { RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { buggySpeed } from '../../src/vehicles/buggyParams'
import { BUGGY_TOP_PER_SPEED } from '../../src/vehicles/lava'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import type { HeightSampler } from '../../src/world/terrain/sampler'
import { harness } from './harness'

/** A person walking beside the vehicle, and a driver in no hurry, as shares of the Buggy's top speed. */
export const WALK_SHARE = 0.02
export const NORMAL_SHARE = 0.12
export const buggyTop = (): number => BUGGY_TOP_PER_SPEED * buggySpeed.value
export const walkingPace = (): number => WALK_SHARE * buggyTop()
export const normalPace = (): number => NORMAL_SHARE * buggyTop()
/** How fast the driver's standing share of throttle rises, per second, for each m/s it is short of its speed. */
const PUSH_RATE = 1

export interface Point { x: number; z: number }

export interface Drive {
  /** The vehicle came to the end of the line. */
  reached: boolean
  /** It stood on its side or its roof at some step. */
  flipped: boolean
  /** How far along the line it got, and the line's length, metres. */
  along: number
  length: number
  /** Simulated seconds it took, or had when it was given up on. */
  seconds: number
  /** Its longest spell with no wheel on the ground, seconds, and how far along that began. */
  air: number
  airAlong: number
  /**
   * A wheel hop, seconds: how long the vehicle takes to fall its own ride height under the
   * world's gravity. No wheel down for longer than this and the body, not the suspension, has
   * left the ground.
   */
  hop: number
  /** The furthest its body strayed from the line, metres. */
  off: number
  /** Where it was at the end, and why the drive ended if it did not reach the line's end. */
  x: number
  z: number
  why: string
}

/** The running length of a line at each of its points. */
export function lengths(line: readonly Point[]): number[] {
  const out = [0]
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z))
  return out
}

/** The Buggy settled at the first point of a line on a world's own collider, facing along the line. */
function onLine(data: TerrainData, ground: HeightSampler, line: readonly Point[], gravity: number, build?: (world: RAPIER.World) => void) {
  const h = harness(gravity, false)
  // Centred on the line, not its start: the ground reaches 1152 m each way, and a world is 2048 m across.
  const middle = (of: (p: Point) => number) => (Math.min(...line.map(of)) + Math.max(...line.map(of))) / 2
  createTerrainCollider(h.world, data, middle(p => p.x), middle(p => p.z))
  build?.(h.world)
  const terrain = h.terrain as unknown as Record<string, unknown>
  terrain.size = data.size
  terrain.heightAt = (x: number, z: number) => ground.heightAt(x, z)
  terrain.normalAt = (x: number, z: number, out: THREE.Vector3) => ground.normalAt(x, z, out)
  terrain.liquidHeightAt = () => -Infinity
  terrain.liquidKindAt = () => null
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0

  const first = line[0], next = line[Math.min(line.length - 1, 2)]
  const start = new THREE.Vector3(first.x, ground.heightAt(first.x, first.z) + 1.4, first.z)
  const v = createVehicle(h.game, h.terrain, 'buggy', start, 0, 0, false)
  v.isLocal = true
  // Face along the line: read the body's forward at heading 0, then correct the heading once.
  const fwd = () => { const q = v.body.rotation(); return { x: -(2 * (q.x * q.z + q.w * q.y)), z: -(1 - 2 * (q.x * q.x + q.y * q.y)) } }
  const f0 = fwd()
  v.teleport(start, Math.atan2(next.x - first.x, next.z - first.z) - Math.atan2(f0.x, f0.z))
  h.step(v, 50) // settle on the suspension
  return { h, v, input, game, fwd }
}

/**
 * Drive the line from its first point to its last, holding the speed below `pace` (m/s).
 * `ground` reads the same world's height field. The drive is given up where the vehicle makes no
 * two metres of the line in eight seconds, or flips, or has had three times the line's time at
 * that pace. `build` adds what else stands in the world, such as a base.
 */
export function driveLine(data: TerrainData, ground: HeightSampler, line: readonly Point[], pace: number, gravity: number, build?: (world: RAPIER.World) => void): Drive {
  const at = lengths(line), length = at[at.length - 1]
  const { h, v, input, game, fwd } = onLine(data, ground, line, gravity, build)
  const first = line[0]

  /** The point `s` metres along the line, from the segment `from` on. */
  const pointAt = (s: number, from: number): Point => {
    let i = from
    while (i < line.length - 2 && at[i + 1] < s) i++
    const span = at[i + 1] - at[i] || 1, u = Math.max(0, Math.min(1, (s - at[i]) / span))
    return { x: line[i].x + (line[i + 1].x - line[i].x) * u, z: line[i].z + (line[i + 1].z - line[i].z) * u }
  }
  const bearing = (a: Point, b: Point) => Math.atan2(b.x - a.x, b.z - a.z)
  const turn = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

  const hop = Math.sqrt(2 * Math.max(0.05, v.restHeight()) / Math.max(0.1, gravity))
  const out: Drive = { reached: false, flipped: false, along: 0, length, seconds: 0, air: 0, airAlong: 0, hop, off: 0, x: first.x, z: first.z, why: '' }
  const limit = Math.round((3 * length / pace + 10) * 50)
  const slowest = Math.min(pace, walkingPace())
  let index = 0, airSteps = 0, airFrom = 0, markAlong = 0, markStep = 0, push = 0
  for (let step = 0; step < limit; step++) {
    const p = v.body.translation(), q = v.body.rotation(), vel = v.body.linvel()
    // The nearest point of the line, looking only a little ahead of the last one (so the next leg
    // of a hairpin, a few metres off, is not taken for this one).
    let best = index, bestD = Infinity
    for (let i = index; i < Math.min(line.length, index + 5); i++) {
      const d = Math.hypot(line[i].x - p.x, line[i].z - p.z)
      if (d < bestD) { bestD = d; best = i }
    }
    index = best
    out.along = at[index]; out.x = p.x; out.z = p.z; out.seconds = step / 50
    if (bestD > out.off) out.off = bestD
    if (1 - 2 * (q.x * q.x + q.z * q.z) < 0.2) { out.flipped = true; out.why = 'on its side or its roof'; break }
    if (index >= line.length - 2) { out.reached = true; break }
    if (v.wheelsGrounded === 0) {
      if (airSteps === 0) airFrom = out.along
      airSteps++
      if (airSteps / 50 > out.air) { out.air = airSteps / 50; out.airAlong = airFrom }
    } else airSteps = 0
    if (out.along > markAlong + 2) { markAlong = out.along; markStep = step }
    else if (step - markStep > 8 * 50) { out.why = 'made no two metres in eight seconds'; break }

    const f = fwd(), speed = vel.x * f.x + vel.z * f.z
    const look = Math.max(6, Math.abs(speed) * 0.8)
    const target = pointAt(out.along + look, index)
    const err = Math.atan2(Math.sin(bearing(p, target) - Math.atan2(f.x, f.z)), Math.cos(bearing(p, target) - Math.atan2(f.x, f.z)))
    // Slower into a bend: by how far the line turns over the next stretch.
    const here = pointAt(out.along, index), soon = pointAt(out.along + 4, index)
    const far = pointAt(out.along + look + 12, index), farther = pointAt(out.along + look + 16, index)
    const hold = Math.max(slowest, pace * Math.max(0.35, 1 - turn(bearing(here, soon), bearing(far, farther)) / 1.5))
    // The pace holder: the shortfall, plus a share that rises while it is short and falls while it is over.
    const short = hold - speed
    push = Math.max(0, Math.min(1, push + short * PUSH_RATE / 50))
    input.state.y = Math.max(0, Math.min(1, short / Math.max(1, hold * 0.5) + push))
    input.state.brakes = speed > hold * 1.3 + 0.5
    input.state.x = Math.max(-1, Math.min(1, -err * 2.5))
    h.step(v)
    game.time += 0.02
  }
  if (!out.reached && !out.why) out.why = 'ran out of time'
  h.world.free()
  return out
}

export interface TurnRound {
  /** It came to the road's end, faced back the way it came, and drove `back` metres down again. */
  reached: boolean
  turned: boolean
  returned: boolean
  flipped: boolean
  /** Simulated seconds turning round, and how many times it changed direction to do it. */
  turnSeconds: number
  legs: number
  /** The furthest any wheel stood from the road's centreline while turning, and while driving back, metres. */
  turnOff: number
  backOff: number
  /** The longest spell with no wheel on the ground, seconds, and the most it leaned from upright, degrees. */
  air: number
  lean: number
  why: string
}

/** Half the Buggy's track and wheelbase (MiraBuggy.ts WHEEL_POS). */
const WHEELS = [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]] as const

/**
 * Drive to the end of a road, turn round there and drive `back` metres down again, as a player
 * would (#1009): 'creep' holds brake and throttle at full lock, which turns tightest; 'backing'
 * goes forward at full lock and back at the opposite lock, changing over before a wheel is 7 m
 * from the centreline. `side` is 1 or -1, the way it first turns. A report, not a pace test.
 */
export function turnAtRoadEnd(data: TerrainData, ground: HeightSampler, line: readonly Point[], gravity: number, how: 'creep' | 'backing', side: 1 | -1, back: number): TurnRound {
  const { h, v, input, game, fwd } = onLine(data, ground, line, gravity)
  const out: TurnRound = { reached: false, turned: false, returned: false, flipped: false, turnSeconds: 0, legs: 1, turnOff: 0, backOff: 0, air: 0, lean: 0, why: '' }
  const s = input.state, end = line[line.length - 1]
  let airSteps = 0, push = 0
  /** One step of the world. False once the vehicle is on its side or roof. */
  const step = () => {
    h.step(v)
    game.time += 0.02
    airSteps = v.wheelsGrounded === 0 ? airSteps + 1 : 0
    out.air = Math.max(out.air, airSteps / 50)
    const q = v.body.rotation(), up = 1 - 2 * (q.x * q.x + q.z * q.z)
    out.lean = Math.max(out.lean, Math.acos(Math.max(-1, Math.min(1, up))) * 180 / Math.PI)
    if (up < 0.2) { out.flipped = true; out.why = 'on its side or its roof' }
    return !out.flipped
  }
  const speed = () => { const vel = v.body.linvel(), f = fwd(); return vel.x * f.x + vel.z * f.z }
  /** How far the outermost wheel stands from the road's centreline. */
  const wheelOff = () => {
    const p = v.body.translation(), f = fwd(), l = Math.hypot(f.x, f.z) || 1, fx = f.x / l, fz = f.z / l
    return Math.max(...WHEELS.map(([a, b]) => distanceToPolyline(line, false, p.x - fz * a + fx * b, p.z + fx * a + fz * b)))
  }
  const errTo = (t: Point) => { const p = v.body.translation(), f = fwd(), e = Math.atan2(t.x - p.x, t.z - p.z) - Math.atan2(f.x, f.z); return Math.atan2(Math.sin(e), Math.cos(e)) }
  const hold = (pace: number) => {
    const short = pace - speed()
    push = Math.max(0, Math.min(1, push + short * PUSH_RATE / 50))
    s.y = Math.max(0, Math.min(1, short / Math.max(1, pace * 0.5) + push))
    s.brakes = short < -0.3 * pace - 0.5
  }
  const stop = () => { s.y = 0; s.x = 0; s.brakes = true; push = 0; for (let k = 0; k < 150 && Math.abs(speed()) > 0.1; k++) if (!step()) return false; return true }
  /** Follow a line to within `near` of its last point. `see` is called at each step. */
  const follow = (way: readonly Point[], near: number, see?: () => void) => {
    const at = lengths(way), last = way[way.length - 1]
    let index = 0
    for (let k = 0; k < Math.round((3 * at[at.length - 1] / walkingPace() + 20) * 50); k++) {
      const p = v.body.translation()
      for (let i = index; i < Math.min(way.length, index + 5); i++) if (Math.hypot(way[i].x - p.x, way[i].z - p.z) < Math.hypot(way[index].x - p.x, way[index].z - p.z)) index = i
      const left = Math.hypot(last.x - p.x, last.z - p.z)
      if (left < near) return true
      let aim = index
      while (aim < way.length - 1 && at[aim] < at[index] + 6) aim++
      hold(Math.min(0.5 * normalPace(), walkingPace() + 0.3 * left))
      s.x = Math.max(-1, Math.min(1, -errTo(way[aim]) * 2.5))
      if (!step()) return false
      see?.()
    }
    out.why = 'ran out of time'
    return false
  }
  const done = () => { h.world.free(); return out }

  if (!follow(line, 2) || !stop()) return done()
  out.reached = true
  // The way back: the same road the other way. Facing it is facing a point 12 m down it.
  const down = [...line].reverse(), at = lengths(down)
  const homeward = down[Math.max(1, at.findIndex(d => d >= 12))]
  let forward = true, legStart = 0
  for (let k = 0; k < 90 * 50; k++) {
    out.turnSeconds = k / 50
    if (Math.abs(errTo(homeward)) < 0.35) { out.turned = true; break }
    if (how === 'creep') { s.brakes = true; s.y = 1; s.x = side }
    else {
      // Over before the edge, or after six seconds of a leg that has got nowhere.
      const p = v.body.translation(), leaving = (forward ? 1 : -1) * (fwd().x * (p.x - end.x) + fwd().z * (p.z - end.z)) > 0
      if ((wheelOff() > 7 && leaving && k - legStart > 25) || k - legStart > 300) {
        if (!stop()) return done()
        forward = !forward; legStart = k; out.legs++
      }
      s.brakes = false
      s.y = Math.max(-1, Math.min(1, ((forward ? 1 : -1) * walkingPace() - speed()) * 0.6))
      s.x = forward ? side : -side
    }
    if (!step()) return done()
    out.turnOff = Math.max(out.turnOff, wheelOff())
  }
  if (!out.turned) { out.why = 'did not face back down the road in 90 seconds'; return done() }
  push = 0
  const stretch = down.slice(0, at.findIndex(d => d >= back) + 1)
  out.returned = follow(stretch.length > 1 ? stretch : down, 3, () => { out.backOff = Math.max(out.backOff, wheelOff()) })
  return done()
}

/** Two roads this near at some point are joined there. */
const LINK = 10

export interface Way {
  /** The way, point by point. */
  line: Point[]
  /** The road each point of the way belongs to, as an index into the roads given. */
  road: number[]
  /** True at each point of the way where another road comes within LINK of it: a fork or a crossing. */
  meets: boolean[]
}

/**
 * The shortest way over the roads from the road point nearest `from` to the road point nearest
 * `to`, or null where the roads do not connect the two. For tools and tests: a plain search over
 * every road point, with points of two roads within LINK of each other taken as joined.
 */
export function wayByRoad(roads: readonly { points: readonly Point[]; closed: boolean }[], from: Point, to: Point): Way | null {
  const nodes: Point[] = [], owner: number[] = [], edges: number[][] = [], foreign: boolean[] = []
  const link = (a: number, b: number) => { edges[a].push(b); edges[b].push(a) }
  roads.forEach((road, index) => {
    const first = nodes.length
    for (const p of road.points) { nodes.push(p); owner.push(index); edges.push([]); foreign.push(false) }
    for (let i = first + 1; i < nodes.length; i++) link(i - 1, i)
    if (road.closed && nodes.length - first > 2) link(first, nodes.length - 1)
  })
  if (!nodes.length) return null
  // Points of any two roads within LINK of each other, found through a grid of LINK cells.
  const cells = new Map<string, number[]>()
  nodes.forEach((p, i) => {
    const key = `${Math.floor(p.x / LINK)},${Math.floor(p.z / LINK)}`
    const list = cells.get(key)
    if (list) list.push(i); else cells.set(key, [i])
  })
  nodes.forEach((p, i) => {
    const cx = Math.floor(p.x / LINK), cz = Math.floor(p.z / LINK)
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      for (const j of cells.get(`${cx + dx},${cz + dz}`) ?? []) {
        if (j <= i || owner[j] === owner[i] || Math.hypot(nodes[j].x - p.x, nodes[j].z - p.z) > LINK) continue
        link(i, j); foreign[i] = foreign[j] = true
      }
    }
  })
  const nearest = (q: Point) => nodes.reduce((best, p, i) => Math.hypot(p.x - q.x, p.z - q.z) < Math.hypot(nodes[best].x - q.x, nodes[best].z - q.z) ? i : best, 0)
  const start = nearest(from), goal = nearest(to)
  // Dijkstra with a plain scan for the next node: a few thousand points, run once a world.
  const cost = new Float64Array(nodes.length).fill(Infinity), back = new Int32Array(nodes.length).fill(-1), done = new Uint8Array(nodes.length)
  cost[start] = 0
  for (;;) {
    let k = -1
    for (let i = 0; i < nodes.length; i++) if (!done[i] && cost[i] < Infinity && (k < 0 || cost[i] < cost[k])) k = i
    if (k < 0 || k === goal) break
    done[k] = 1
    for (const j of edges[k]) {
      const c = cost[k] + Math.hypot(nodes[j].x - nodes[k].x, nodes[j].z - nodes[k].z)
      if (c < cost[j]) { cost[j] = c; back[j] = k }
    }
  }
  if (cost[goal] === Infinity) return null
  const order: number[] = []
  for (let k = goal; k >= 0; k = back[k]) order.push(k)
  order.reverse()
  return { line: order.map(k => nodes[k]), road: order.map(k => owner[k]), meets: order.map(k => foreign[k]) }
}

/** The steepest 4 m of a road by its own points, as the index of the point it starts at. */
export function steepest(points: readonly { x: number; y: number; z: number }[]): number {
  let worst = 0, index = 0
  for (let i = 0; i + 1 < points.length; i++) {
    const run = Math.hypot(points[i + 1].x - points[i].x, points[i + 1].z - points[i].z)
    const grade = Math.abs(points[i + 1].y - points[i].y) / Math.max(run, 1e-6)
    if (grade > worst) { worst = grade; index = i }
  }
  return index
}

/**
 * The turn onto a road from the road it leaves: `lead` metres of the road that passes nearest its
 * first point, taken from the side that makes the gentler turn, then the road itself for `run`
 * metres. Where no other road passes within 12 m of the first point the line is the road alone.
 */
export function turnOnto(roads: readonly { points: readonly Point[] }[], road: { points: readonly Point[] }, lead: number, run: number): Point[] {
  const pts = road.points, origin = pts[0]
  const own: Point[] = []
  const at = lengths(pts)
  for (let i = 0; i < pts.length && at[i] <= run; i++) own.push(pts[i])
  let best: { points: readonly Point[]; i: number } | null = null, bestD = 12
  for (const other of roads) {
    if (other === road) continue
    for (let i = 0; i < other.points.length; i++) {
      const d = Math.hypot(other.points[i].x - origin.x, other.points[i].z - origin.z)
      if (d < bestD) { bestD = d; best = { points: other.points, i } }
    }
  }
  if (!best || own.length < 2) return own
  const out = Math.atan2(own[1].x - origin.x, own[1].z - origin.z)
  const sides = [-1, 1].map(step => {
    const line: Point[] = []
    let gone = 0
    for (let i = best!.i + step; best!.points[i] && gone < lead; i += step) {
      gone += Math.hypot(best!.points[i].x - best!.points[i - step].x, best!.points[i].z - best!.points[i - step].z)
      line.push(best!.points[i])
    }
    // Driven toward the junction, so its bearing there is from its last point back to the first.
    const a = line[0]
    const bearing = a ? Math.atan2(best!.points[best!.i].x - a.x, best!.points[best!.i].z - a.z) : out + Math.PI
    return { line: line.reverse(), turn: Math.abs(Math.atan2(Math.sin(bearing - out), Math.cos(bearing - out))) }
  }).filter(side => side.line.length >= 2).sort((one, two) => one.turn - two.turn)
  return sides.length ? [...sides[0].line, ...own] : own
}
