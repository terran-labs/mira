/**
 * The Murmur's score (issue #1094): what the flock is doing at a moment of the room clock.
 *
 * Owner, 24 December 2026: "One mind, the mirror." The flock greets a visitor by drawing the
 * visitor's vehicle in the sky, flies it alongside, and draws an arrow toward the nearest sea.
 *
 * Everything here is a pure function of the world seed, the room clock and the people in the
 * room as this client sees them. Nothing is remembered between calls: a player who joins late,
 * or a phone drawing at 20 frames a second, computes the same frame as everyone else. The
 * shader (`Murmur.ts`) turns one frame into every bird's position with no state of its own.
 *
 * Time reaches the shader only as phases (fractions of a cycle) worked out here in double
 * precision, so a room clock of any size loses nothing in the graphics card's single floats.
 */

/** Seconds one visitor's turn lasts: rest, gather, hold, arrow, loosen. */
export const TURN = 48
/** Seconds into a turn the flock begins to gather into the vehicle. */
export const T_GATHER = 8
/** Seconds into a turn the drawing re-forms as the arrow. */
export const T_ARROW = 26
/** Seconds into a turn the birds begin to peel away into loose flight. */
export const T_RELEASE = 38

/** A visitor within this many metres of the flock's home is greeted. */
export const REACH = 600
/** The drawing hangs this far to the side of its subject, this far above and ahead, metres. */
const SIDE = 34, ABOVE = 20, AHEAD = 6
/** Least height of the drawing's centre above the ground under it, metres. */
const CLEARANCE = 16

/** Cycles per second of the eight slow phases: the flock's path (4), flutter (2), ripple, breath. */
export const SLOW_HZ: readonly number[] = [1 / 19, 1 / 27, 1 / 11, 1 / 7.3, 0.37, 0.53, 0.21, 0.13]
/** Wingbeats per second: two rates, so the flock does not beat in step. */
export const FLAP_HZ: readonly number[] = [4.3, 5.1]

export interface MurmurPerson {
  /** Room id. */
  id: number
  x: number; y: number; z: number
  /** Velocity, m/s. */
  vx: number; vy: number; vz: number
  /** The vehicle's attitude as a unit quaternion (x, y, z, w): the drawing copies it. */
  qx: number; qy: number; qz: number; qw: number
}

export interface MurmurHome {
  /** World seed. */
  seed: number
  /** Where the flock flies when nobody is near. */
  x: number; y: number; z: number
}

export interface MurmurOptions {
  /** Ground height under a point, so a drawing never hangs inside a canyon wall. */
  ground?(x: number, z: number): number
  /** The place the arrow points at. Absent, the drawing holds the vehicle and draws no arrow. */
  target?: { x: number; z: number } | null
}

export interface MurmurFrame {
  /** Turn number on the room clock. */
  turn: number
  /** Seconds into the turn. */
  u: number
  /** Room id of the vehicle being drawn, or -1 when nobody is in reach. */
  subject: number
  /** 0 the flock is at home, 1 it has come out to fly round its subject. */
  come: number
  /** 0 the subject is at the edge of reach and the flock stays loose, 1 it draws. */
  near: number
  /** 1 when an arrow follows the vehicle this turn. */
  arrow: number
  /** Centre of loose flight. */
  centre: [number, number, number]
  /** Centre of the drawing. */
  anchor: [number, number, number]
  /** The subject's velocity, so settled birds face the way it travels. */
  velocity: [number, number, number]
  /** The subject's attitude, a row-major 3x3 rotation. */
  attitude: number[]
  /** The arrow's attitude, a row-major 3x3 rotation: its first column points at the target. */
  arrowAttitude: number[]
  /** Slow phases, 0 to 1, one per `SLOW_HZ`. */
  slow: number[]
  /** Wingbeat phases, 0 to 1, one per `FLAP_HZ`. */
  flap: number[]
}

export function newMurmurFrame(): MurmurFrame {
  return {
    turn: 0, u: 0, subject: -1, come: 0, near: 0, arrow: 0,
    centre: [0, 0, 0], anchor: [0, 0, 0], velocity: [0, 0, 0],
    attitude: [1, 0, 0, 0, 1, 0, 0, 0, 1], arrowAttitude: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    slow: SLOW_HZ.map(() => 0), flap: FLAP_HZ.map(() => 0),
  }
}

/** An integer hash to 0..1, the same on every machine. */
export function hash01(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

const fract = (v: number): number => v - Math.floor(v)
const smooth = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** People within reach of home, in room id order: the order turns are taken in. */
function inReach(home: MurmurHome, people: readonly MurmurPerson[], out: MurmurPerson[]): MurmurPerson[] {
  out.length = 0
  for (const p of people) if (Math.hypot(p.x - home.x, p.z - home.z) < REACH) out.push(p)
  return out.sort((a, b) => a.id - b.id)
}

const reachScratch: MurmurPerson[] = []
const spot = { x: 0, y: 0, z: 0 }

/** Where the drawing of `p` hangs in `turn`: beside it, on a side the seed picks for that turn. */
function stationOf(home: MurmurHome, p: MurmurPerson, turn: number, o: MurmurOptions): typeof spot {
  // Heading on the ground from the attitude's forward axis (a vehicle's nose is toward -Z);
  // a vehicle standing on its nose has none, and the drawing then hangs beside world north.
  let fx = -2 * (p.qx * p.qz + p.qw * p.qy), fz = 2 * (p.qx * p.qx + p.qy * p.qy) - 1
  const len = Math.hypot(fx, fz)
  if (len > 1e-3) { fx /= len; fz /= len } else { fx = 0; fz = 1 }
  const side = hash01(home.seed, turn) < 0.5 ? -SIDE : SIDE
  spot.x = p.x + fx * AHEAD + fz * side
  spot.z = p.z + fz * AHEAD - fx * side
  spot.y = p.y + ABOVE
  if (o.ground) spot.y = Math.max(spot.y, o.ground(spot.x, spot.z) + CLEARANCE)
  return spot
}

/**
 * The flock's frame at `clock` seconds of the room clock. Pure: the same inputs give the same
 * frame on every client, whenever it joined and however often it draws.
 */
export function murmurFrame(
  home: MurmurHome, clock: number, people: readonly MurmurPerson[], o: MurmurOptions, out: MurmurFrame,
): MurmurFrame {
  const t = Number.isFinite(clock) ? clock : 0
  const turn = Math.floor(t / TURN)
  const u = t - turn * TURN
  out.turn = turn
  out.u = u
  for (let i = 0; i < SLOW_HZ.length; i++) out.slow[i] = fract(t * SLOW_HZ[i] + hash01(home.seed, 100 + i))
  for (let i = 0; i < FLAP_HZ.length; i++) out.flap[i] = fract(t * FLAP_HZ[i])

  const near = inReach(home, people, reachScratch)
  const n = near.length
  out.centre[0] = home.x; out.centre[1] = home.y; out.centre[2] = home.z
  if (n === 0) {
    out.subject = -1
    out.come = 0
    out.near = 0
    out.arrow = 0
    out.anchor[0] = home.x; out.anchor[1] = home.y; out.anchor[2] = home.z
    out.velocity[0] = out.velocity[1] = out.velocity[2] = 0
    return out
  }
  const p = near[((turn % n) + n) % n]
  const before = near[(((turn - 1) % n) + n) % n]
  out.subject = p.id
  // The flock comes out to meet a visitor over the outer half of its reach, and draws only
  // once it has arrived. Both follow the visitor's distance, so nothing switches.
  const come = 1 - smooth(REACH * 0.5, REACH, Math.hypot(p.x - home.x, p.z - home.z))
  out.come = come
  out.near = smooth(0.9, 1, come)
  out.arrow = o.target ? 1 : 0

  const at = stationOf(home, p, turn, o)
  const ax = at.x, ay = at.y, az = at.z
  out.anchor[0] = ax; out.anchor[1] = ay; out.anchor[2] = az
  out.velocity[0] = p.vx; out.velocity[1] = p.vy; out.velocity[2] = p.vz

  // Loose flight circles the drawing's own place, so a gather is a short flight. Over the rest
  // at the start of a turn it crosses from the last subject to this one.
  let cx = ax, cy = ay, cz = az
  if (before !== p) {
    const was = stationOf(home, before, turn - 1, o)
    const k = smooth(0, T_GATHER, u)
    cx = was.x + (ax - was.x) * k; cy = was.y + (ay - was.y) * k; cz = was.z + (az - was.z) * k
  }
  out.centre[0] = home.x + (cx - home.x) * come
  out.centre[1] = home.y + (cy - home.y) * come
  out.centre[2] = home.z + (cz - home.z) * come

  // Attitude: the subject's own rotation, so the drawing pitches and banks as it does.
  const { qx, qy, qz, qw } = p
  const m = out.attitude
  m[0] = 1 - 2 * (qy * qy + qz * qz); m[1] = 2 * (qx * qy - qz * qw); m[2] = 2 * (qx * qz + qy * qw)
  m[3] = 2 * (qx * qy + qz * qw); m[4] = 1 - 2 * (qx * qx + qz * qz); m[5] = 2 * (qy * qz - qx * qw)
  m[6] = 2 * (qx * qz - qy * qw); m[7] = 2 * (qy * qz + qx * qw); m[8] = 1 - 2 * (qx * qx + qy * qy)

  // The arrow lies along the bearing to its target and turns its face to the subject, who
  // sees it from below and beside. (Tipped any other way it shows the driver only its edge.)
  const a = out.arrowAttitude
  let dx = (o.target?.x ?? ax + 1) - ax, dz = (o.target?.z ?? az) - az
  const dl = Math.hypot(dx, dz)
  if (dl > 1e-3) { dx /= dl; dz /= dl } else { dx = 1; dz = 0 }
  // Its face normal: toward the subject, less whatever of that runs along the arrow. A little
  // of straight down is added first, so an arrow pointing over the subject's head still has one.
  let nx = p.x - ax, ny = p.y - ay - 6, nz = p.z - az
  const along = nx * dx + nz * dz
  nx -= dx * along; nz -= dz * along
  const nl = Math.hypot(nx, ny, nz) || 1
  nx /= nl; ny /= nl; nz /= nl
  // Columns: along (dx, 0, dz); across = normal x along; normal.
  a[0] = dx; a[3] = 0; a[6] = dz
  a[1] = ny * dz; a[4] = nz * dx - nx * dz; a[7] = -ny * dx
  a[2] = nx; a[5] = ny; a[8] = nz
  return out
}
