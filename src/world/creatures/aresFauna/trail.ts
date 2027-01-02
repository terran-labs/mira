/**
 * The ground the scout rolls over when it travels with Rey (#2050): one smooth curve from where it is to where it is
 * going, round stones and off steep ground.
 *
 * Everything here is worked out from the world and the numbers it is given. Every client builds the same curve, and
 * nothing looks at a drawn frame.
 */
export interface Spot { x: number; z: number }

export interface TrailWorld {
  ground(x: number, z: number): number
  liquid(x: number, z: number): number
  /** Nothing solid, and no stone or wall one can see, within `radius`. */
  clear(x: number, z: number, radius: number): boolean
}

/** A curve over the ground, sampled every `TRAIL_STEP` metres of plan view. */
export interface Trail {
  x: number[]; z: number[]
  /** Metres really rolled up to each sample, hills included. */
  s: number[]
  /** True when the way on was blocked, and the curve ends before it. */
  cut: boolean
  /** How far along it passes each of the places it was asked to pass, metres. */
  passes: number[]
}

export const TRAIL_STEP = .5
/**
 * The tightest bend it takes, the tightest near a place it would circle round for ever otherwise, and the tightest where
 * it stops, metres.
 */
const BEND = 3, TIGHT = 2, LAST = 1.3
/** Free ground it wants on either side of its middle, metres. */
const ROOM = .6
const DRY = .25
/** How far it steps aside round something, metres, nearest first. */
const ASIDE = [1.6, 3, 5, 8, 12] as const
const MOST_STEPS = 1400
/** Steps aside on one way, and one more for every place it has to pass. */
const MOST_DETOURS = 6

const { hypot, max, min } = Math

/** Whether a ball can cross from one sample to the next. `steep` is the most it may rise or fall for each metre. */
function crosses(world: TrailWorld, x: number, z: number, y: number, was: number, step: number, steep: number) {
  return Number.isFinite(y) && y > world.liquid(x, z) + DRY && Math.abs(y - was) <= steep * step + .02 && world.clear(x, z, ROOM)
}

/** Steer from `from` through every place in turn, never bending tighter than a ball at speed can. */
function steer(from: Spot, way: Spot | undefined, places: readonly Spot[], wide?: number): { x: number[]; z: number[]; at: number[] } | undefined {
  const xs = [from.x], zs = [from.z], at: number[] = []
  let { x, z } = from, next = 0
  let hx = way?.x ?? 0, hz = way?.z ?? 0
  // A wide bend cannot come as near to a place as a tight one.
  const pass = max(2, .5 * (wide ?? 0))
  if (!way) {
    const to = places.find(p => hypot(p.x - x, p.z - z) > .01)
    if (!to) return
    const d = hypot(to.x - x, to.z - z)
    hx = (to.x - x) / d; hz = (to.z - z) / d
  }
  for (let n = 0; n < MOST_STEPS; n++) {
    const to = places[next], dx = to.x - x, dz = to.z - z, d = hypot(dx, dz)
    const along = dx * hx + dz * hz, last = next === places.length - 1
    if (d <= TRAIL_STEP * 1.5 || ((!last || wide) && d < pass && along <= 0)) {
      if (last) {
        if (d > .01 && d <= TRAIL_STEP * 1.5) { xs.push(to.x); zs.push(to.z) }
        at.push(xs.length - 1)
        return { x: xs, z: zs, at }
      }
      at.push(xs.length - 1)
      next++
      continue
    }
    // The circle through the place that leaves along the way it is going.
    const across = hx * dz - hz * dx
    const bend = along > 0 ? 2 * across / (d * d) : (across < 0 ? -1 : 1) / TIGHT
    const most = last && d < 2 * TIGHT ? 1 / LAST : d < 2 * BEND ? 1 / TIGHT : 1 / BEND
    // A ball that rolls already goes on as it does for one step, and bends from there.
    // At a run it swings round as hard as it may and then goes straight there, or a far place would be one endless bend.
    const turn = way && !n ? 0 : wide ? max(-TRAIL_STEP / wide, min(TRAIL_STEP / wide, Math.atan2(across, along))) : max(-most, min(most, bend)) * TRAIL_STEP
    // Rotate the heading by `turn`, and go by the chord between the two.
    const c = Math.cos(turn), s = Math.sin(turn), nx = hx * c - hz * s, nz = hx * s + hz * c
    const mx = hx + nx, mz = hz + nz, m = hypot(mx, mz)
    x += mx / m * TRAIL_STEP; z += mz / m * TRAIL_STEP
    hx = nx; hz = nz
    xs.push(x); zs.push(z)
  }
}

/**
 * The way from one place through others. `way` is the unit heading it is already rolling on. Where something stands in
 * the way it goes round on the nearer side. `need` is how many of the places it has to reach: past those, and where it
 * finds no way round, the curve just ends before what blocks it. `wide` is the radius it swings round in at a run, metres.
 */
export function trail(world: TrailWorld, from: Spot, way: Spot | undefined, places: readonly Spot[], steep: number, need = places.length, wide?: number): Trail | undefined {
  let list = places.map((p, i) => ({ x: p.x, z: p.z, asked: i }))
  const most = MOST_DETOURS + places.length
  for (let round = 0; round <= most; round++) {
    const curve = steer(from, way, list, wide)
    if (!curve) return
    const { x, z } = curve, s = [0]
    let y = world.ground(x[0], z[0]), stop = -1
    for (let i = 1; i < x.length; i++) {
      const step = hypot(x[i] - x[i - 1], z[i] - z[i - 1]), h = world.ground(x[i], z[i])
      if (!crosses(world, x[i], z[i], h, y, step, steep)) { stop = i; break }
      s.push(s[i - 1] + hypot(step, h - y))
      y = h
    }
    const passes: number[] = []
    for (let k = 0; k < list.length; k++) if (list[k].asked >= 0 && curve.at[k] < s.length) passes[list[k].asked] = s[curve.at[k]]
    if (stop < 0) return { x, z, s, cut: false, passes }
    // Which place it was on the way to, and a step aside from there. A step back onto the line can bend too tightly, so
    // both are tried against the whole curve on the next turn of the loop.
    const leg = curve.at.findIndex(i => i >= stop), before = list.slice(0, leg < 0 ? list.length - 1 : leg)
    const a = max(0, stop - 1), dx = x[stop] - x[a], dz = z[stop] - z[a], d = hypot(dx, dz) || 1
    const here = world.ground(x[a], z[a])
    let aside: Spot | undefined
    if (round < most) search: for (const off of ASIDE) for (const side of round % 2 ? [-1, 1] : [1, -1]) {
      const px = x[stop] - dz / d * off * side, pz = z[stop] + dx / d * off * side
      if (!crosses(world, px, pz, world.ground(px, pz), here, hypot(px - x[a], pz - z[a]), steep)) continue
      aside = { x: px, z: pz }
      break search
    }
    if (aside) { list = [...before, { ...aside, asked: -1 }, ...list.slice(before.length)]; continue }
    for (let k = 0; k < need; k++) if (passes[k] === undefined) return
    return { x: x.slice(0, s.length), z: z.slice(0, s.length), s, cut: true, passes }
  }
}

/**
 * Straight from place to place, with every corner rounded on the inside. For a way that is known to be free: nothing
 * steps aside here. Undefined where something is in the way all the same, or, `partly`, the way up to there.
 */
export function laid(world: TrailWorld, places: readonly Spot[], steep: number, partly = false): Trail | undefined {
  const xs = [places[0].x], zs = [places[0].z]
  let x = xs[0], z = zs[0]
  let short = false
  const line = (tx: number, tz: number) => {
    const d = hypot(tx - x, tz - z), n = Math.round(d / TRAIL_STEP)
    for (let k = 1; k <= n; k++) { xs.push(x + (tx - x) * k / n); zs.push(z + (tz - z) * k / n) }
    if (n) { x = tx; z = tz }
  }
  for (let i = 1; i < places.length; i++) {
    const p = places[i], q = places[i + 1], from = places[i - 1]
    if (!q) { line(p.x, p.z); break }
    const a = hypot(p.x - from.x, p.z - from.z), b = hypot(q.x - p.x, q.z - p.z)
    if (a < .01 || b < .01) continue
    const ux = (p.x - from.x) / a, uz = (p.z - from.z) / a, vx = (q.x - p.x) / b, vz = (q.z - p.z) / b
    const turn = Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz), half = Math.tan(Math.abs(turn) / 2)
    if (half < .02) { line(p.x, p.z); continue }
    // Right back on itself is no bend for a ball.
    if (half > 6) { if (partly) { line(p.x, p.z); short = true; break } return }
    // As wide a bend as there is room for, and a tighter one where something stands inside it.
    let bent = false
    for (let radius = min(BEND, .48 * min(a, b) / half); radius >= .6 && !bent; radius *= .7) {
      const cut = radius * half, sx = p.x - ux * cut, sz = p.z - uz * cut, side = turn < 0 ? -1 : 1
      const n = max(2, Math.ceil(Math.abs(turn) * radius / TRAIL_STEP)), ax: number[] = [], az: number[] = []
      let px = sx, pz = sz, py = world.ground(sx, sz)
      bent = true
      for (let k = 1; k <= n && bent; k++) {
        const t = Math.abs(turn) * k / n, on = radius * Math.sin(t), off = radius * (1 - Math.cos(t)) * side
        const nx = sx + ux * on - uz * off, nz = sz + uz * on + ux * off, h = world.ground(nx, nz)
        bent = crosses(world, nx, nz, h, py, hypot(nx - px, nz - pz), steep)
        ax.push(px = nx); az.push(pz = nz); py = h
      }
      if (!bent) continue
      line(sx, sz)
      xs.push(...ax); zs.push(...az)
      x = px; z = pz
    }
    if (!bent) { if (partly) { line(p.x, p.z); short = true; break } return }
  }
  const s = [0]
  let y = world.ground(xs[0], zs[0])
  for (let i = 1; i < xs.length; i++) {
    const step = hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]), h = world.ground(xs[i], zs[i])
    if (!crosses(world, xs[i], zs[i], h, y, step, steep)) {
      if (!partly || i < 2) return
      return { x: xs.slice(0, i), z: zs.slice(0, i), s, cut: true, passes: [] }
    }
    s.push(s[i - 1] + hypot(step, h - y))
    y = h
  }
  return xs.length > 1 ? { x: xs, z: zs, s, cut: short, passes: short ? [] : [s[s.length - 1]] } : undefined
}

export interface OnTrail extends Spot { dx: number; dz: number }

/** Where `metres` along a trail is, and the unit way it goes there. Bends are smooth: the way turns between samples too. */
export function onTrail({ x, z, s }: Trail, metres: number, out: OnTrail): OnTrail {
  const n = s.length - 1
  let lo = 0, hi = n
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (s[mid] <= metres) lo = mid; else hi = mid }
  const i = min(lo, max(0, n - 1)), j = min(n, i + 1), span = s[j] - s[i]
  const u = span > 0 ? max(0, min(1, (metres - s[i]) / span)) : 0
  out.x = x[i] + (x[j] - x[i]) * u
  out.z = z[i] + (z[j] - z[i]) * u
  // The chords on either side of this one, mixed by how far along it is.
  let dirX = 0, dirZ = 0
  for (let k = -1; k <= 1; k++) {
    const w = k < 0 ? max(0, .5 - u) : k > 0 ? max(0, u - .5) : 1 - Math.abs(u - .5)
    const a = max(0, min(n - 1, i + k)), b = min(n, a + 1), d = hypot(x[b] - x[a], z[b] - z[a]) || 1
    dirX += (x[b] - x[a]) / d * w; dirZ += (z[b] - z[a]) / d * w
  }
  const d = hypot(dirX, dirZ)
  out.dx = d ? dirX / d : 1; out.dz = d ? dirZ / d : 0
  return out
}

/** A run that starts at one speed, settles at another and brakes to a stop, in metres and seconds from its start. */
export interface Run { metres: number; seconds: number; from: number; peak: number; gain: number; gained: number; level: number; brake: number }

/**
 * Plan a run of exactly `metres`. It changes speed at `gain` metres a second each second and brakes at `brake`, or as
 * hard as it has to when the stop is nearer than that.
 */
export function planRun(metres: number, from: number, cruise: number, gain: number, brake: number): Run {
  const fits = Math.sqrt(max(0, (metres + from * from / (2 * gain)) / (1 / (2 * gain) + 1 / (2 * brake))))
  const peak = min(cruise, fits), change = Math.abs(peak * peak - from * from) / (2 * gain)
  if (from * from / (2 * brake) >= metres || change + peak * peak / (2 * brake) > metres + 1e-9) {
    const stop = metres > 0 && from > 0 ? from * from / (2 * metres) : brake
    return { metres, seconds: from > 0 ? from / stop : 0, from, peak: from, gain, gained: 0, level: 0, brake: stop }
  }
  const gained = Math.abs(peak - from) / gain, level = peak > 0 ? (metres - change - peak * peak / (2 * brake)) / peak : 0
  return { metres, seconds: gained + level + peak / brake, from, peak, gain, gained, level, brake }
}

/** Metres covered `t` seconds into a run. */
export function runMetres(r: Run, t: number): number {
  if (t <= 0) return 0
  if (t >= r.seconds) return r.metres
  const way = r.peak < r.from ? -1 : 1
  if (t < r.gained) return r.from * t + way * r.gain * t * t / 2
  const left = r.seconds - t, braking = r.peak / r.brake
  return left <= braking ? r.metres - r.brake * left * left / 2 : r.metres - r.brake * braking * braking / 2 - r.peak * (left - braking)
}

/** Metres a second `t` seconds into a run. */
export function runSpeed(r: Run, t: number): number {
  if (t >= r.seconds) return 0
  if (t < r.gained) return r.from + (r.peak < r.from ? -1 : 1) * r.gain * max(0, t)
  return min(r.peak, r.brake * (r.seconds - t))
}

/** Metres of a run up to `t` that went faster than `pace`: what is left when every moment's speed above it is added up. */
export function runOver(r: Run, t: number, pace: number): number {
  if (t <= 0 || max(r.from, r.peak) <= pace) return 0
  const at = min(t, r.seconds), level = r.gained + r.level
  return over(r.from - pace, runSpeed(r, min(at, r.gained)) - pace, min(at, r.gained)) + max(0, r.peak - pace) * max(0, min(at, level) - r.gained) +
    (at > level ? over(r.peak - pace, runSpeed(r, at) - pace, at - level) : 0)
}
/** What is above nothing of a value that changes evenly from `a` to `b`, added up over `seconds`. */
function over(a: number, b: number, seconds: number): number {
  const lo = min(a, b), hi = max(a, b)
  return hi <= 0 || seconds <= 0 ? 0 : lo >= 0 ? (lo + hi) / 2 * seconds : hi * hi / (hi - lo) / 2 * seconds
}
