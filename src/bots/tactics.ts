/**
 * The bots' game tactics as plain maths, free of the game so they can be tested: where to
 * head to meet a moving target (interception), how two pursuers split so they do not share
 * one line (a pincer), where to aim a shot with lead and a deliberate error, and who chases
 * whom (target assignment with a cap per person).
 *
 * The owner, 18 November 2026: "they should be pretty smart about it. For example, trying to
 * cut me off based on my current velocity rather than just always driving towards my current
 * location."
 */

export interface Flat { x: number; z: number }
export interface Point3 { x: number; y: number; z: number }

/**
 * Where a pursuer at `from`, able to make `speed` m/s, should head to meet a target at `at`
 * moving at `velocity`: the earliest time t with |at + velocity t - from| = speed t, capped
 * at `horizon` seconds (a far target's future is a guess). `skill` blends from the target's
 * position (0, the plain chase) to the full intercept point (1). A target it can never catch
 * (faster and running away) gets the point at the horizon, which still cuts the corner.
 */
export function interceptPoint(from: Flat, speed: number, at: Flat, velocity: Flat, skill: number, horizon = 4): Flat {
  const atX = Number.isFinite(at.x) ? at.x : 0
  const atZ = Number.isFinite(at.z) ? at.z : 0
  const s = Number.isFinite(skill) ? Math.max(0, Math.min(1, skill)) : 0
  const h = Number.isFinite(horizon) && horizon > 0 ? horizon : 0
  if (s === 0 || h === 0 || !Number.isFinite(from.x) || !Number.isFinite(from.z) || !Number.isFinite(speed) || !Number.isFinite(velocity.x) || !Number.isFinite(velocity.z)) {
    return { x: atX, z: atZ }
  }
  const rx = atX - from.x, rz = atZ - from.z
  // |r + v t|^2 = (speed t)^2  ->  (v.v - speed^2) t^2 + 2 (r.v) t + r.r = 0
  const a = velocity.x * velocity.x + velocity.z * velocity.z - speed * speed
  const b = 2 * (rx * velocity.x + rz * velocity.z)
  const c = rx * rx + rz * rz
  let t = h
  if (Math.abs(a) < 1e-6) {
    if (b < 0) t = -c / b
  } else {
    const disc = b * b - 4 * a * c
    if (disc >= 0) {
      const root = Math.sqrt(disc)
      const inv2a = 0.5 / a
      const t1 = (-b - root) * inv2a
      const t2 = (-b + root) * inv2a
      if (t1 > 0 && t2 > 0) t = t1 < t2 ? t1 : t2
      else if (t1 > 0) t = t1
      else if (t2 > 0) t = t2
    }
  }
  t = Math.max(0, Math.min(h, Number.isFinite(t) ? t : h)) * s
  return { x: atX + velocity.x * t, z: atZ + velocity.z * t }
}

/**
 * Sideways offset, in metres, for the `slot`th of `of` pursuers on one target: 0 for a single
 * pursuer, then alternately either side of the line, so two come at the target from both
 * flanks. It shrinks to nothing within `close` metres, so every one of them can still touch.
 */
export function pincerOffset(slot: number, of: number, distance: number, width = 14, close = 10): number {
  if (of <= 1 || !Number.isFinite(distance) || !Number.isFinite(width) || !Number.isFinite(close) || !(close > 0)) return 0
  const side = slot % 2 === 0 ? -1 : 1, rank = Math.floor(slot / 2) + (of % 2 === 0 ? 0.5 : slot === 0 ? 0 : 0.5)
  const fade = Math.max(0, Math.min(1, (distance - close) / (2 * close)))
  return side * rank * width * fade
}

/** A standard normal sample from a uniform source (Box-Muller). */
export function gaussian(random: () => number): number {
  const u = Math.max(1e-9, random()), v = random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/**
 * The direction to fire from `from` at a target at `at` moving at `velocity`, for a shot of
 * `shotSpeed` m/s (Infinity for a beam that arrives at once): the lead point, then turned by
 * an error drawn from a normal distribution with standard deviation `errorDeg` degrees, both
 * across (yaw) and up and down (pitch, at half the spread: vehicles are wider than tall).
 * Returns a unit vector.
 */
export function aimDirection(from: Point3, at: Point3, velocity: Point3, shotSpeed: number, errorDeg: number, random: () => number): [number, number, number] {
  let dx = at.x - from.x, dy = at.y - from.y, dz = at.z - from.z
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return [0, 0, -1]
  if (Number.isFinite(shotSpeed) && shotSpeed > 0 && Number.isFinite(velocity.x) && Number.isFinite(velocity.y) && Number.isFinite(velocity.z)) {
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const t = Math.min(2, dist / shotSpeed)
    dx += velocity.x * t; dy += velocity.y * t; dz += velocity.z * t
  }
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1
  const invLen = 1 / length
  dx *= invLen; dy *= invLen; dz *= invLen
  const sigma = Number.isFinite(errorDeg) ? Math.max(0, errorDeg) * (Math.PI / 180) : 0
  if (sigma === 0) return [dx, dy, dz]
  const yaw = gaussian(random) * sigma, pitch = gaussian(random) * sigma * 0.5
  // Yaw about world up, then pitch about the horizontal axis across the shot.
  const cy = Math.cos(yaw), sy = Math.sin(yaw)
  let x = dx * cy + dz * sy, z = -dx * sy + dz * cy, y = dy
  const h = Math.sqrt(x * x + z * z) || 1, cp = Math.cos(pitch), sp = Math.sin(pitch)
  const nh = h * cp - y * sp, ny = h * sp + y * cp
  const scaleH = nh / h
  x *= scaleH; z *= scaleH; y = ny
  const n = Math.sqrt(x * x + y * y + z * z) || 1
  const invN = 1 / n
  return [x * invN, y * invN, z * invN]
}

/** The angle between two directions, in degrees. */
export function angleBetween(a: readonly number[], b: readonly number[]): number {
  const a0 = a[0], a1 = a[1], a2 = a[2]
  const b0 = b[0], b1 = b[1], b2 = b[2]
  const dot = a0 * b0 + a1 * b1 + a2 * b2
  const denom = Math.sqrt((a0 * a0 + a1 * a1 + a2 * a2) * (b0 * b0 + b1 * b1 + b2 * b2)) || 1
  return Math.acos(Math.max(-1, Math.min(1, dot / denom))) * (180 / Math.PI)
}

export interface Candidate {
  readonly id: string
  readonly position: Flat
  /** A person (anyone not a bot). The cap applies to people only. */
  readonly person: boolean
  /** May be chased right now (not materializing, paused, recently tagged...). */
  readonly available: boolean
  /** A preference in metres, taken off its distance (the hill's holder, Tag's "it"). */
  readonly weight?: number
}

/**
 * Who each bot goes after: the nearest available candidate, people preferred by `personBias`
 * metres, with at most `cap` bots on any one person. Bots never pick themselves; a bot left
 * over once every person is full takes the nearest other bot. Keeps a bot's current target
 * when it is still allowed and not much farther than the best, so targets do not flicker.
 * Deterministic: bots are assigned in the order given.
 */
export function assignTargets(bots: readonly { id: string; position: Flat; current?: string | null }[], candidates: readonly Candidate[], cap: number, distance: (a: Flat, b: Flat) => number, personBias = 25, stickiness = 15): Map<string, string | null> {
  const out = new Map<string, string | null>(), load = new Map<string, number>()
  for (let i = 0; i < bots.length; i++) {
    const bot = bots[i]
    let best: Candidate | null = null, bestScore = Infinity, current: Candidate | null = null, currentScore = Infinity
    for (let j = 0; j < candidates.length; j++) {
      const c = candidates[j]
      if (c.id === bot.id || !c.available) continue
      if (c.person && (load.get(c.id) ?? 0) >= cap) continue
      const score = distance(bot.position, c.position) - (c.person ? personBias : 0) - (c.weight ?? 0)
      if (score < bestScore) { bestScore = score; best = c }
      if (c.id === bot.current) { current = c; currentScore = score }
    }
    const pick = current && currentScore <= bestScore + stickiness ? current : best
    out.set(bot.id, pick?.id ?? null)
    if (pick?.person) load.set(pick.id, (load.get(pick.id) ?? 0) + 1)
  }
  return out
}
