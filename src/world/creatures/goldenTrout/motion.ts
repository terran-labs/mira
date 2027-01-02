import { CREATURE_PLANS } from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { Pool, Run } from './plan'

const { sin, cos, PI, min, max } = Math
const unit = (a: number) => min(1, max(0, a))
const ease = (a: number) => unit(a) ** 2 * (3 - 2 * unit(a))
const cycle = (a: number, period: number) => a - Math.floor(a / period) * period
const arch = (a: number) => 4 * unit(a) * (1 - unit(a))
const bell = (a: number) => ease(1 - Math.abs(a))

// Clip a complete lane against the swept hull before choosing the arc. A trout
// alongside a wheel can still rise on its own side. Leave a covered lane empty.
function room(pool: Pool, r: Run, vehicles: readonly WorldPerson[], size: number) {
  let low = -1.16, high = 1.16, interest = 0, look = 0, side = 0
  for (const v of vehicles) {
    const x = wrapDelta(r.x, v.x, size), z = wrapDelta(r.z, v.z, size)
    const vx = v.vx ?? 0, vz = v.vz ?? 0
    const radius = v.hull || v.radius || 2.8
    const beam = v.beam || radius, long = v.long || radius
    if (Math.abs(pool.y - v.y) > max(beam, long) + 4) continue
    const along = x * r.dx + z * r.dz, across = z * r.dx - x * r.dz
    const c = cos(v.heading ?? 0), s = sin(v.heading ?? 0)
    const a = Math.abs(c * r.dx - s * r.dz), b = Math.abs(s * r.dx + c * r.dz)
    const end = along + (r.dx * vx + r.dz * vz), edge = across + (r.dx * vz - r.dz * vx)
    const half = a * beam + b * long + .44, width = a * long + b * beam + .72
    const distance = Math.hypot(max(0, Math.abs(along) - half), max(0, Math.abs(across) - width))
    const near = ease(1 - distance / 3)
    if (near > interest && vx * vx + vz * vz < 1 && Math.abs(v.y - pool.y) < 2.5) {
      interest = near
      look = Math.atan2(across, along)
      side = Math.sign(across)
    }
    if (min(across, edge) > width || max(across, edge) < -width) continue
    if (along + end > 0) high = min(high, min(along, end) - half)
    else low = max(low, max(along, end) + half)
  }
  return { low, high, interest, look, side }
}

export function lastLight(hour: number, sunset: number) {
  return ease((hour - sunset + 2.3) / 1.45) * ease((sunset + .45 - hour) / .55)
}

// The first circle is alone. The next ones follow drifting seed across the
// shallows. One fish breaks clear after the rolls. The old fish does neither
// the jump nor every round. Light changes the height, never the clock.
function lake(i: number, old: boolean, now: number, light: number) {
  const rank = (i * 17) % 27, period = old ? 48 : 8
  const touch = rank === 0 ? .56 : 1.15 + rank * .076
  const t = cycle(now - touch + 1, period) - 1
  // Keep the leap timed to its run. Others turn independently and
  // sometimes show the opposite flank as they come up beside a seed.
  const leaper = i === 0 || i === 3 || i === 7
  const turn = (now - touch) * PI / 4 + (leaper ? 0 : i * 2.39)
  const roll = bell((t - 2.15 - (leaper ? 0 : 1.65 * sin(i * 3.72) ** 2)) / .92)
  const rise = bell(t / .7)
  const active = old ? light : i % 3 === 0 ? 1 : light
  const chosen = cycle(Math.floor((now - touch + 1) / 8), 3)
  const jump = !old && i === [0, 3, 7][chosen] ? light : 0
  const flight = (t - 4.65) / .84
  const air = jump * arch(flight)
  const speed = ease((flight + .3) / .6) * ease((1.3 - flight) / .6)
  const run = 1 - 2 * ease((flight + .24) / 1.48)
  const surge = jump * bell((t - 5.07) / 1.75)
  const u = .99 * sin(turn) * (1 - surge) + run * surge
  const cross = .25 * cos(turn)
  const heading = Math.atan2(-.25 * sin(turn) * (1 - surge), cos(turn) * (1 - surge) - surge)
  const rollHeight = active * roll
  const dip = .11 + .046 * sin(turn * 2) + (1 - light) * .093 + (old ? .25 : 0)
  const up = max(rise * active, rollHeight, speed * jump)
  return {
    u, cross, heading, air, height: -dip * (1 - up) + .012 * rollHeight + .87 * air,
    pitch: .16 * active * sin(-t * 4) * rise + 1.04 * jump * speed * (1 - 2 * unit(flight)),
    roll: (i % 2 ? -1 : 1) * (1.37 * rollHeight + .95 * air),
    bend: .33 * sin(turn) + .69 * air,
  }
}

function ladder(i: number, n: number, now: number) {
  // One short attempt and one clearing leap each. The first waits on
  // the lip until the smallest is up, then the whole group drifts back.
  const t = cycle(now, n * 5 + 6)
  const own = t - i * 5, miss = arch((own - 1.1) / .65)
  const flight = (own - 3.08) / 1.04, made = arch(flight)
  const back = ease((t - n * 5 - 1) / 4)
  const step = ease((flight + .26) / 1.52) - back
  const beat = now * 1.9 + i * 4
  return {
    u: -.99 + .08 * sin(beat) + .52 * miss + 2 * step, cross: .09 * cos(beat),
    heading: .08 * sin(beat), air: max(made, miss),
    height: -.22 + .71 * miss + 1.34 * made,
    pitch: .12 + .8 * miss * (1 - 2 * unit((own - 1.1) / .65)) + made * (1.35 - 2 * unit(flight)),
    roll: .62 * made, bend: .58 * made - .36 * miss,
  }
}

export function troutAt(pool: Pool, i: number, now: number, light: number,
  vehicles: readonly WorldPerson[], size: number, water: (x: number, z: number) => number) {
  const r = pool.runs[i], old = r.length > .6
  const { low, high, interest, look, side } = room(pool, r, vehicles, size)
  if (high <= low) return
  const p = pool.drop ? ladder(i, pool.runs.length, now) : lake(i, old, now, light)
  const watch = interest * (1 - light) * (pool.drop ? 1 - p.air : 1)
  const stretch = (high - low) / 2.32
  const u = (high + low) * .5 + stretch * (p.u * (1 - .65 * watch) + .67 * cos(look) * watch)
  const v = p.cross * (1 - watch) + .27 * side * watch
  const x = r.x + r.dx * u - r.dz * v, z = r.z + r.dz * u + r.dx * v
  const level = pool.drop ? water(x, z) : pool.y
  const turn = look - p.heading
  // A visitor directly behind crosses from +π to -π. Keep the full glance
  // in front, then let it go smoothly on either flank before the sides meet.
  const glance = Math.atan2(sin(turn), cos(turn))
  const attention = ease(2 * (1 - Math.abs(glance) / PI))
  const angle = Math.atan2(r.dz, r.dx) + p.heading + watch * glance * attention
  const phase = i * 2.41 + CREATURE_PLANS.goldenTrout
  const air = p.air * stretch
  return {
    x, z, level, y: level + min(0, p.height) + max(0, p.height) * stretch,
    yaw: PI - angle, pitch: p.pitch, roll: p.roll, air,
    beat: now * 9 + phase + 2 * air, breath: .5 + .5 * sin(now * 5 + phase),
    bend: p.bend, fold: .12 + .86 * air, length: r.length,
  }
}
