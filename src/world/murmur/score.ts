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
/**
 * The drawing flies this far ahead of its subject, this far above and to one side, metres. A
 * phone held upright sees about 19 degrees either way from behind the vehicle: abeam, its driver
 * would never see the drawing at all.
 */
const AHEAD = 80, ABOVE = 24, SIDE = 5
/** The drawn vehicle is turned this far toward its subject's path, so the driver sees its flank. */
const TURNED = Math.PI / 4
/**
 * The way a driver looks at their drawing, in the drawn vehicle's own frame (nose toward -Z), from
 * a chase camera a little behind and above. For the turns that keep to the right of the path; the
 * other side is its mirror image.
 */
export const SIGHT: readonly [number, number, number] = [Math.sin(TURNED), (ABOVE - 3) / (AHEAD + 8), -Math.cos(TURNED)]
/** Rise of an arrow that points dead ahead of its subject, metres for each metre along. */
const TIPPED = 1.2
/** Least height of the drawing's centre above the ground round it, metres. */
const CLEARANCE = 16
/** Ground this far before and behind the drawing begins to lift it, metres, so no cliff jolts it. */
const RISE = 48, RISE_STEP = 3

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
  /** 1 when the drawing keeps to the right of the subject's path this turn, -1 to the left. */
  right: number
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
    turn: 0, u: 0, subject: -1, come: 0, near: 0, right: 1, arrow: 0,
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

/** -1 or 1: which side of the subject's path the drawing keeps to in `turn`. */
const sideOf = (home: MurmurHome, turn: number): number => hash01(home.seed, turn) < 0.5 ? -1 : 1

/** Where the drawing of `p` hangs in `turn`: ahead of it, on a side the seed picks for that turn. */
function stationOf(home: MurmurHome, p: MurmurPerson, turn: number, o: MurmurOptions): typeof spot {
  // Heading on the ground: the attitude's turn about the vertical alone (a vehicle's nose is
  // toward -Z). Unlike the nose's own direction it holds still through a somersault or a roll.
  const about = p.qy * p.qy + p.qw * p.qw
  const fx = about > 1e-6 ? -2 * p.qy * p.qw / about : 0
  const fz = about > 1e-6 ? (p.qy * p.qy - p.qw * p.qw) / about : -1
  const side = SIDE * sideOf(home, turn)
  spot.x = p.x + fx * AHEAD + fz * side
  spot.z = p.z + fz * AHEAD - fx * side
  spot.y = p.y + ABOVE
  if (o.ground) {
    // Added up along the path, and whole once half of that ground is high: the drawing is already
    // climbing before a cliff's foot, and it is over the top by the edge.
    let lift = 0, peak = 0
    for (let d = -RISE + RISE_STEP; d < RISE; d += RISE_STEP) {
      const w = 1 - smooth(0, RISE, Math.abs(d))
      const over = o.ground(spot.x + fx * d, spot.z + fz * d) + CLEARANCE - spot.y
      if (over > 0) { lift += w * over; peak = Math.max(peak, over) }
    }
    // The weights of all that ground add up to RISE / RISE_STEP.
    spot.y += Math.min(peak, lift / (RISE / RISE_STEP / 2))
  }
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
  out.right = -sideOf(home, turn)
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
  // at the start of a turn it crosses from its last place to this one.
  let cx = ax, cy = ay, cz = az
  if (u < T_GATHER) {
    const was = stationOf(home, before, turn - 1, o)
    const k = smooth(0, T_GATHER, u)
    cx = was.x + (ax - was.x) * k; cy = was.y + (ay - was.y) * k; cz = was.z + (az - was.z) * k
  }
  out.centre[0] = home.x + (cx - home.x) * come
  out.centre[1] = home.y + (cy - home.y) * come
  out.centre[2] = home.z + (cz - home.z) * come

  // Attitude: the subject's own rotation, so the drawing pitches and banks as it does, then
  // turned about the vertical to show its flank.
  const { qx, qy, qz, qw } = p
  const m = out.attitude
  m[0] = 1 - 2 * (qy * qy + qz * qz); m[1] = 2 * (qx * qy - qz * qw); m[2] = 2 * (qx * qz + qy * qw)
  m[3] = 2 * (qx * qy + qz * qw); m[4] = 1 - 2 * (qx * qx + qz * qz); m[5] = 2 * (qy * qz - qx * qw)
  m[6] = 2 * (qx * qz - qy * qw); m[7] = 2 * (qy * qz + qx * qw); m[8] = 1 - 2 * (qx * qx + qy * qy)
  const yaw = -TURNED * sideOf(home, turn), c = Math.cos(yaw), s = Math.sin(yaw)
  for (let i = 0; i < 3; i++) {
    const x = m[i], z = m[i + 6]
    m[i] = c * x + s * z; m[i + 6] = c * z - s * x
  }

  // The arrow points along the bearing to its target, tipped as a road sign's is: up for a place
  // ahead of the subject, down for one behind. Flat, it would show the subject only its end.
  const a = out.arrowAttitude
  let dx = (o.target?.x ?? ax + 1) - ax, dz = (o.target?.z ?? az) - az
  const flat = Math.hypot(dx, dz)
  if (flat > 1e-3) { dx /= flat; dz /= flat } else { dx = 1; dz = 0 }
  const tx = ax - p.x, tz = az - p.z
  let dy = (dx * tx + dz * tz) / (Math.hypot(tx, tz) || 1) * TIPPED
  const dl = Math.hypot(1, dy)
  dx /= dl; dy /= dl; dz /= dl
  // Its face turns to the subject, less whatever of that runs along the arrow. A little of
  // straight down is added first, so an arrow along the line of sight still has a face.
  let nx = -tx, ny = p.y - ay - 6, nz = -tz
  const along = nx * dx + ny * dy + nz * dz
  nx -= dx * along; ny -= dy * along; nz -= dz * along
  const nl = Math.hypot(nx, ny, nz) || 1
  nx /= nl; ny /= nl; nz /= nl
  // Columns: along; across = normal x along; normal.
  a[0] = dx; a[3] = dy; a[6] = dz
  a[1] = ny * dz - nz * dy; a[4] = nz * dx - nx * dz; a[7] = nx * dy - ny * dx
  a[2] = nx; a[5] = ny; a[8] = nz
  return out
}
