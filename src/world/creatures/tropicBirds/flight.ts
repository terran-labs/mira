import { wrapDelta } from '../../../../shared/wrap'
import type { Shore } from './shore'

/** How a tern flies, metres and seconds from the middle of the flock (`Shore.sky`). No scene and no pose: the same
 * numbers on every client, from the room's clock and the shared shore. */
export interface Flight {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  ax: number; ay: number; az: number
  /** The way it faces, radians from +X toward +Z. */
  heading: number
  /** 0 on the wing with the others, 1 hovering before its visitor. */
  attention: number
}
type Axis = 'x' | 'y' | 'z'
const axes = ['x', 'y', 'z'] as const
const turn = Math.PI * 2
const mod = (v: number, period: number) => ((v % period) + period) % period
const wrapTurn = (a: number) => mod(a + Math.PI, turn) - Math.PI
const ease = (v: number, a: number, b: number) => { const s = Math.min(1, Math.max(0, (v - a) / (b - a))); return s * s * (3 - 2 * s) }

export const flight = (): Flight => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, heading: 0, attention: 0 })

/** Four pairs, each at its own height, so that no two can meet. */
export const flockSize = 8
/** No tern of the flock leaves this circle, metres. */
export const flockSweep = 12
/** The lowest and the highest any of them flies over the flock's place, metres. */
export const flockHeights = [6.5, 14.7] as const

/** Radius in metres and seconds a round. */
const rounds = [[9, 9], [3, 6.5]] as const

/** Two circles at once weave every pair in and out across the beach. The second bird follows its mate. */
export function weave(i: number, t: number, out: Flight): Flight {
  const pair = i >> 1, way = pair % 2 ? -1 : 1, late = i % 2 ? .3 : 0
  let k = 0
  out.x = out.z = out.vx = out.vz = out.ax = out.az = 0
  for (const [r, period] of rounds) {
    const w = way * turn / period, a = way * turn * mod(t - late, period) / period + pair * (k++ ? 2.1 : turn / 4)
    const c = Math.cos(a), s = Math.sin(a)
    out.x += r * c; out.z += r * s
    out.vx -= r * w * s; out.vz += r * w * c
    out.ax -= r * w * w * c; out.az -= r * w * w * s
  }
  const w = turn / 5.3, b = turn * mod(t - late, 5.3) / 5.3 + pair * 1.7
  out.y = 7.3 + 2.2 * pair + .8 * Math.sin(b)
  out.vy = .8 * w * Math.cos(b)
  out.ay = -.8 * w * w * Math.sin(b)
  out.heading = Math.atan2(out.vz, out.vx)
  out.attention = 0
  return out
}

/** The one path of the fifth degree that leaves and arrives with the given place, speed and turn. `lift`: metres
 * higher than that halfway, which changes nothing at either end. */
function path(from: Flight, to: Flight, T: number, lift = 0) {
  const terms = axes.map(k => {
    const v0 = from[`v${k}`], a0 = from[`a${k}`]
    const h = to[k] - from[k] - v0 * T - a0 * T * T / 2, v = (to[`v${k}`] - v0 - a0 * T) * T, a = (to[`a${k}`] - a0) * T * T
    return [from[k], v0, a0 / 2, (10 * h - 4 * v + a / 2) / T ** 3, (-15 * h + 7 * v - a) / T ** 4, (6 * h - 3 * v + a / 2) / T ** 5]
  })
  return {
    /** The way it sets off from a standstill. */
    first: Math.atan2(terms[2][3], terms[0][3]),
    at(s: number, out: Flight) {
      axes.forEach((k: Axis, n) => {
        const c = terms[n]
        out[k] = c[0] + s * (c[1] + s * (c[2] + s * (c[3] + s * (c[4] + s * c[5]))))
        out[`v${k}`] = c[1] + s * (2 * c[2] + s * (3 * c[3] + s * (4 * c[4] + s * 5 * c[5])))
        out[`a${k}`] = 2 * c[2] + s * (6 * c[3] + s * (12 * c[4] + s * 20 * c[5]))
      })
      const u = s / T, w = u * (1 - u)
      out.y += lift * 64 * w ** 3
      out.vy += lift * 192 * w * w * (1 - 2 * u) / T
      out.ay += lift * 384 * w * (1 - 5 * w) / (T * T)
    },
  }
}

/** Seconds a tern hovers before its visitor. */
export const lingers = 8
/** The fewest and the most seconds it takes to come down, and as many to go home. */
export const comes = [5, 14] as const
/** How high over the ground round it a tern hovers, metres: under the lens behind the car, so that a white bird has
 * the land behind it. Before the pale sky nobody saw it. */
export const hoverHeight = 2
const inward = 1.2
/** The most a tern climbs over the straight way to pass over the trees, metres. */
const climb = 14

export interface Look {
  start: number
  end: number
  who: number
  /** The terns that come: the first of a pair, and at every other visit its mate. */
  birds: readonly number[]
  at(bird: number, t: number, out: Flight): Flight
}

/** A tern's look at a visitor. The place it hovers at and the times come from the shared record; who comes and
 * by which way follow from the shared flock, so all players see the same bird. */
export function lookFrom(
  shore: Shore, record: { start: number; end: number; x: number; z: number; who: number },
  guest: { x: number; z: number }, ground: number, size: number, crown?: (x: number, z: number, r: number) => number,
): Look | undefined {
  const { start, end, who } = record, travel = (end - start - lingers) / 2
  if (!(travel >= comes[0] - .01 && travel <= comes[1] + .01)) return
  const x = wrapDelta(shore.sky.x, record.x, size), z = wrapDelta(shore.sky.z, record.z, size)
  const gx = wrapDelta(record.x, guest.x, size), gz = wrapDelta(record.z, guest.z, size), off = Math.hypot(gx, gz)
  if (!(off > .5 && off < 14)) return
  const fx = gx / off, fz = gz / off, facing = Math.atan2(fz, fx)
  const now = flight()
  let lead = 0, least = Infinity
  for (let i = 0; i < flockSize; i += 2) {
    weave(i, start, now)
    const d = Math.hypot(now.x - x, now.y, now.z - z)
    if (d < least) { least = d; lead = i }
  }
  const birds = Math.imul(Math.floor(start * 2), 0x9e3779b1) >>> 31 ? [lead, lead + 1] : [lead]
  // How much higher a way must go to pass a metre over the trees below it, the room the look asks for as well. Not
  // near its ends, where a climb hardly raises it. Asked of the shared record alone, not of the visitor's own pose,
  // so that every player gets the same number.
  const perch = flight(), probe = flight()
  perch.x = x; perch.z = z; perch.y = ground + hoverHeight - shore.sky.y
  const lift = (from: Flight, to: Flight) => {
    const way = path(from, to, travel)
    let most = 0
    if (crown) for (let k = 10; k <= 38; k++) {
      const u = k / 48
      way.at(u * travel, probe)
      const under = crown(shore.sky.x + probe.x, shore.sky.z + probe.z, 1) + 1 - shore.sky.y - probe.y
      if (under > 0) most = Math.max(most, under / (64 * (u * (1 - u)) ** 3))
    }
    return Math.min(climb, most)
  }
  // It arrives still drifting toward the visitor, and that runs out in the first second. The drift belongs to the
  // last seconds alone: over a long way it would bend the whole of it, metres aside from the trees asked about.
  const toward = flight()
  toward.vx = inward * fx; toward.vz = inward * fz
  toward.ax = -4 * inward * fx; toward.az = -4 * inward * fz
  const drifts = path(flight(), toward, comes[0]), extra = flight()
  const tours = birds.map((bird, n) => {
    // The mate hangs back over the first one's shoulder.
    const still = flight()
    still.x = x - .9 * n * fx; still.z = z - .9 * n * fz; still.y = ground + hoverHeight + .8 * n - shore.sky.y
    const leaves = weave(bird, start, flight()), returns = weave(bird, end, flight())
    return { still, down: path(leaves, still, travel, lift(leaves, perch)), home: path(still, returns, travel, lift(perch, returns)) }
  })
  return {
    start, end, who, birds,
    at(bird, t, out) {
      const { still, down, home } = tours[Math.max(0, birds.indexOf(bird))], s = t - start
      if (s < travel) {
        down.at(s, out)
        if (s > travel - comes[0]) {
          drifts.at(s - travel + comes[0], extra)
          for (const k of ['x', 'z', 'vx', 'vz', 'ax', 'az'] as const) out[k] += extra[k]
        }
        out.heading = Math.atan2(out.vz, out.vx)
        out.attention = ease(s, travel - 2.5, travel)
      } else if (s < travel + lingers) {
        const q = s - travel, drift = inward * Math.exp(-2 * q)
        const sway = ease(q, 0, 1.5) * (1 - ease(q, lingers - 1.5, lingers)), side = .05 * sway * Math.sin(1.7 * q + bird)
        out.x = still.x + drift * q * fx - side * fz; out.z = still.z + drift * q * fz + side * fx
        out.y = still.y + .07 * sway * Math.sin(2.3 * q + bird)
        out.vx = drift * (1 - 2 * q) * fx; out.vz = drift * (1 - 2 * q) * fz; out.vy = 0
        out.ax = out.ay = out.az = 0
        out.heading = facing
        out.attention = 1
      } else {
        const q = s - travel - lingers
        home.at(q, out)
        // It turns away as it gathers speed. Counted from the way it sets off, so that the turn never changes sides.
        const away = wrapTurn(home.first - facing) + wrapTurn(Math.atan2(out.vz, out.vx) - home.first)
        out.heading = facing + ease(q, 0, 1.8) * away
        out.attention = 1 - ease(q, 0, 2)
      }
      return out
    },
  }
}
