import { wrapDelta } from '../../../../shared/wrap'
import type { Shore } from './shore'

/** How a tern flies, metres and seconds from the middle of its own air (`Shore.sky`). No scene and no pose: the same
 * numbers on every client, from the room's clock and the shared shore. */
export interface Flight {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  ax: number; ay: number; az: number
  /** The way it faces, radians from +X toward +Z. */
  heading: number
  /** 0 on the wing by itself, 1 hovering before its visitor. */
  attention: number
}
type Axis = 'x' | 'y' | 'z'
const axes = ['x', 'y', 'z'] as const
const turn = Math.PI * 2
const mod = (v: number, period: number) => ((v % period) + period) % period
const wrapTurn = (a: number) => mod(a + Math.PI, turn) - Math.PI
const ease = (v: number, a: number, b: number) => { const s = Math.min(1, Math.max(0, (v - a) / (b - a))); return s * s * (3 - 2 * s) }

export const flight = (): Flight => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ax: 0, ay: 0, az: 0, heading: 0, attention: 0 })

/** Nobody that flies here leaves this circle, metres. */
export const skySweep = 12
/** The lowest and the highest any of them flies over `Shore.sky`, metres. */
export const skyHeights = [4.7, 13.5] as const

/** Radius in metres and seconds a round. */
const rounds = [[3.5, 5.5], [1.2, 3.7]] as const

/** How high it weaves, metres: under the frigatebirds, which pass their near end 7.5 m up. */
export const weaves = 5.2

/** Two circles at once: a tern that has nobody to look at weaves about. */
export function weave(t: number, out: Flight): Flight {
  let k = 0
  out.x = out.z = out.vx = out.vz = out.ax = out.az = 0
  for (const [r, period] of rounds) {
    const w = turn / period, a = turn * mod(t, period) / period + 2.1 * k++
    const c = Math.cos(a), s = Math.sin(a)
    out.x += r * c; out.z += r * s
    out.vx -= r * w * s; out.vz += r * w * c
    out.ax -= r * w * w * c; out.az -= r * w * w * s
  }
  const w = turn / 5.3, b = turn * mod(t, 5.3) / 5.3
  out.y = weaves + .5 * Math.sin(b)
  out.vy = .5 * w * Math.cos(b)
  out.ay = -.5 * w * w * Math.sin(b)
  out.heading = Math.atan2(out.vz, out.vx)
  out.attention = 0
  return out
}

/** How many frigatebirds ride the wind over the tern's air. */
export const gliders = 3
/** Half the length and half the width of each one's round, metres. */
const ovals = [[10, 6], [11, 6.5], [10.5, 6.2]] as const
/** Seconds a round, the same for all, so that they keep their distance and one is always on its way in. */
const round = 12.6

/** A slow oval on still wings, long the way `facing` looks (a heading): so the birds mostly come and go before the
 * arrival, with both wings open to the driver, and turn high up at the near end and small at the far one. They
 * follow one another round, and rise a little on the way out. */
export function glide(i: number, t: number, facing: number, out: Flight): Flight {
  const [far, wide] = ovals[i], w = turn / round, a = turn * (mod(t, round) / round + i / gliders)
  const c = Math.cos(a), s = Math.sin(a), fx = -Math.sin(facing), fz = -Math.cos(facing)
  // `n` metres on the way ahead and `m` to its right.
  const set = (n: number, m: number) => [n * fx - m * fz, n * fz + m * fx]
  ;[out.x, out.z] = set(far * c, wide * s)
  ;[out.vx, out.vz] = set(-far * w * s, wide * w * c)
  ;[out.ax, out.az] = set(-far * w * w * c, -wide * w * w * s)
  out.y = 9 + 1.5 * i + 1.5 * c; out.vy = -1.5 * w * s; out.ay = -1.5 * w * w * c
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
/** The fewest and the most seconds it takes to come down, and as many to go back. */
export const comes = [5, 14] as const
/** How high over the ground round it a tern hovers, metres: under the lens behind the car, so that a white bird has
 * the land behind it. Before the pale sky nobody saw it. */
export const hoverHeight = 1.8
/** Where it hovers, seen from the visitor: so many radians left of the way ahead. That is behind the car and a little
 * left, near the lens. It hides neither the way nor the buttons, which are on the right. */
export const beside = 2.83
/** It faces a place this much further back than it hangs, metres, about where the lens is: with both wings open toward
 * the driver. */
const behind = 5
const inward = 1.2
/** The most a tern climbs over the straight way to pass over the trees, metres. */
const climb = 14

export interface Look {
  start: number
  end: number
  who: number
  at(t: number, out: Flight): Flight
}

/** The tern's look at a visitor. The place it hovers at, the times and the way it comes all follow from the shared
 * record and the room's clock, so all players see the same flight. */
export function lookFrom(
  shore: Shore, record: { start: number; end: number; x: number; z: number; who: number },
  guest: { x: number; z: number }, ground: number, size: number, crown?: (x: number, z: number, r: number) => number,
): Look | undefined {
  const { start, end, who } = record, travel = (end - start - lingers) / 2
  if (!(travel >= comes[0] - .01 && travel <= comes[1] + .01)) return
  const x = wrapDelta(shore.sky.x, record.x, size), z = wrapDelta(shore.sky.z, record.z, size)
  const gx = wrapDelta(record.x, guest.x, size), gz = wrapDelta(record.z, guest.z, size), off = Math.hypot(gx, gz)
  if (!(off > .5 && off < 14)) return
  // The way ahead of the visitor follows from where the tern was asked to hover.
  const c = Math.cos(beside), n = Math.sin(beside), ox = -gx / off, oz = -gz / off
  const ahead = { x: ox * c - oz * n, z: oz * c + ox * n }
  const back = off + behind, lx = gx - back * ahead.x, lz = gz - back * ahead.z, long = Math.hypot(lx, lz)
  const fx = lx / long, fz = lz / long, facing = Math.atan2(fz, fx)
  // How much higher a way must go to pass a metre over the trees below it, the room the look asks for as well. Not
  // near its ends, where a climb hardly raises it. Asked of the shared record alone, not of the visitor's own pose,
  // so that every player gets the same number.
  const still = flight(), probe = flight()
  still.x = x; still.z = z; still.y = ground + hoverHeight - shore.sky.y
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
  // It arrives still drifting the way it faces, and that runs out in the first second. The drift belongs to the
  // last seconds alone: over a long way it would bend the whole of it, metres aside from the trees asked about.
  const toward = flight()
  toward.vx = inward * fx; toward.vz = inward * fz
  toward.ax = -4 * inward * fx; toward.az = -4 * inward * fz
  const drifts = path(flight(), toward, comes[0]), extra = flight()
  const leaves = weave(start, flight()), returns = weave(end, flight())
  const down = path(leaves, still, travel, lift(leaves, still)), home = path(still, returns, travel, lift(still, returns))
  return {
    start, end, who,
    at(t, out) {
      const s = t - start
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
        const sway = ease(q, 0, 1.5) * (1 - ease(q, lingers - 1.5, lingers)), side = .05 * sway * Math.sin(1.7 * q)
        out.x = still.x + drift * q * fx - side * fz; out.z = still.z + drift * q * fz + side * fx
        out.y = still.y + .07 * sway * Math.sin(2.3 * q)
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
