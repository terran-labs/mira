/**
 * The arithmetic of the falling weather (#954) that a test can hold: the boxes the flakes repeat over,
 * how they are carried, and the squalls. No renderer.
 */

/** Edge of the near box of flakes round the camera, metres, before it is fitted to the world. */
export const NEAR_BOX = 12
/** The three boxes of flakes, each round the last, in near boxes. */
export const LAYERS = [1, 2, 4] as const
/** The curtains' box, in near boxes: this wide and VEIL_TALL tall. */
export const VEIL_WIDE = 12, VEIL_TALL = 4
/**
 * How far ahead of the lens each box is centred, as a share of its edge along the way it looks. Centred on
 * the lens, nine flakes in ten were behind or beside it; so, half of them are in view.
 */
export const AHEAD = 0.38
/** Flakes fall at two thirds, one or four thirds of the look's speed. */
export const GRADES = 3
/** What the carried distances repeat over, in near boxes: every box, at every grade, a whole number of times. */
export const CARRY_WIDE = VEIL_WIDE, CARRY_TALL = GRADES * VEIL_TALL
/** Metres a second a squall travels down the wind. */
export const SQUALL_SPEED = 9

/**
 * The near box fitted to a world that repeats every `wrap` metres: the widest box goes into the world a
 * whole number of times, so the flakes hold their places as the camera crosses the seam.
 */
export function fittedBox(wrap: number | undefined): number {
  if (!(wrap && wrap > 0) || !Number.isFinite(wrap)) return NEAR_BOX
  return wrap / (VEIL_WIDE * Math.max(1, Math.round(wrap / (VEIL_WIDE * NEAR_BOX))))
}

/** `v` kept within 0 to `size`. */
export const wrapTo = (v: number, size: number): number => {
  const w = v - Math.floor(v / size) * size
  return Number.isFinite(w) ? w : 0
}

/** How far the flakes have been carried, metres, repeating as above. Moved on by one frame. */
export function carry(at: { x: number; y: number; z: number }, vx: number, vy: number, vz: number, dt: number, box: number): void {
  at.x = wrapTo(at.x + vx * dt, CARRY_WIDE * box)
  at.y = wrapTo(at.y + vy * dt, CARRY_TALL * box)
  at.z = wrapTo(at.z + vz * dt, CARRY_WIDE * box)
}

/** Two waves across the world, each repeating a whole number of times over it: radians a metre in x and z, and their phase now. */
export interface Squalls { ax: number; az: number; bx: number; bz: number; phaseA: number; phaseB: number }

/**
 * Squalls crossing a world `wrap` metres wide down `heading`, one every `length` metres or so, at room
 * second `t`. A function of the room's clock alone, so two players side by side are in the same one.
 * Take the seed's steady heading: a heading that swings would swing far waves with it.
 */
export function squallsAt(wrap: number, heading: number, length: number, t: number, out: Squalls): Squalls {
  const size = wrap > 0 && Number.isFinite(wrap) ? wrap : 2048
  const h = Number.isFinite(heading) ? heading : 0, turns = size / Math.max(10, Number.isFinite(length) ? length : 90)
  let a = Math.round(Math.cos(h) * turns), b = Math.round(Math.sin(h) * turns)
  if (a === 0 && b === 0) a = 1
  const k = 2 * Math.PI / size, n = Math.hypot(a, b), clock = Number.isFinite(t) ? t : 0
  out.ax = a * k; out.az = b * k
  // The second runs across and along at once, so a front is broken into sheets.
  out.bx = (2 * a - b) * k; out.bz = (2 * b + a) * k
  out.phaseA = wrapTo(n * k * SQUALL_SPEED * clock, 2 * Math.PI)
  out.phaseB = wrapTo(2 * n * k * SQUALL_SPEED * 0.8 * clock, 2 * Math.PI)
  return out
}

/** How thick the fall is at a place among the squalls, 0 to 1. The shader is this, term for term. */
export function squallShare(s: Squalls, x: number, z: number, clears: number): number {
  const wave = Math.sin(x * s.ax + z * s.az - s.phaseA) + 0.4 * Math.sin(x * s.bx + z * s.bz - s.phaseB)
  const t = Math.min(1, Math.max(0, (wave + 0.6) / 1.4)), g = t * t * (3 - 2 * t)
  return 1 - Math.min(1, Math.max(0, clears)) * (1 - g)
}
