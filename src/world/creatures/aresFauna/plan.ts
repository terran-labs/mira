/**
 * Ares residents (issue #863): where the Rust tumblers and Dust skimmers live and what their
 * day is, planned once from the world's seed and terrain.
 *
 * The plan is a playground and a timetable. The playground is one disc of open desert near the
 * arrival pad with no road, pad, base or sea anywhere in it, so nothing the animals do inside it
 * can put one on a road. The timetable is a closed round the five tumblers keep for ever on the
 * room clock: they stand and look about, furl into balls and roll to the next place in a loose
 * line, and where the disc holds a dune face they roll down it, pile up at the bottom, sort
 * themselves out, trot back up and do it again before rolling on.
 *
 * Everything here is arithmetic on the seed and the ground (+ - * / and sqrt, integer hashing):
 * two players build the same plan to the last bit. Angles appear only in pose.ts.
 */

/** What the plan needs to know of a world. */
export interface AresWorld {
  seed: number
  ground(x: number, z: number): number
  /** Liquid surface height, or far below the ground where there is none. */
  liquid(x: number, z: number): number
  /** False within `radius` of a road, a pad, a base or anything else the animals keep off. */
  clear(x: number, z: number, radius: number): boolean
  /** The prevailing wind, a unit vector: the tumblers' longest roll runs before it. */
  windX: number
  windZ: number
}

export const TUMBLERS = 5
export const SKIMMERS = 3
/** A tumbler's rolling radius, metres (the model's). */
export const TUMBLER_RADIUS = .25

/** The timetable's fixed numbers, seconds and metres. */
export const ARES = {
  /** Curling up, and opening again. */
  furl: 1.1,
  /** Mean speed of a roll and of the trot back up the dune, m/s. */
  rollSpeed: 4.6,
  trotSpeed: 1.7,
  /** Each tumbler sets off this long after the one in front. */
  stagger: .7,
  /** Standing and looking about at a stop. */
  look: 7.5,
  /** The last of a stop is spent on four feet turning to the next heading. */
  turn: 1.5,
  /** How long the pile lies still before it stirs, then the gap between risers. */
  pileHold: 2.6,
  pileRise: .6,
  /** Stepping out of the pile, then looking about. */
  sortOut: 2.4,
  pileLook: 4.2,
  /** How far each arrival shoves the balls already in the pile, metres. */
  shove: .05,
  /** Site radius at full scale, and the rings the round and the dune are looked for inside. */
  site: 85,
  round: 44,
  dune: 38,
  duneRun: 26,
} as const

export type SegmentKind = 'look' | 'roll' | 'pile' | 'climb'

/** One step of the round. Arrays are per tumbler, with the group's own anchor last. */
export interface Segment {
  kind: SegmentKind
  start: number
  duration: number
  /** Unit heading at the start and at the end. A roll and a climb travel along `ex, ez`. */
  fx: number; fz: number
  ex: number; ez: number
  /** Where each one starts and ends. */
  ax: number[]; az: number[]
  bx: number[]; bz: number[]
  /** Seconds each waits after the segment starts. */
  delay: number[]
  /** Seconds of travel, the same for all. */
  travel: number
  /** A roll: whole turns each makes, and whether it ends in the pile (still curled). */
  turns: number[]
  pile: boolean
  /** A pile: the roll that made it. */
  from: number
}

export interface SkimmerPlan {
  /** Radius of its arcs round the tumblers, metres, and how far that breathes. */
  radius: number
  swell: number
  /** Radians per second round the arc, its starting angle, and its wave's own beat. */
  rate: number
  phase: number
  beat: number
  /** Its place in the dusk ring, and the unit heading that faces the middle. */
  ringX: number; ringZ: number
  inX: number; inZ: number
}

export interface AresPlan {
  seed: number
  site: { x: number; z: number; radius: number }
  /** 1 on open desert, smaller where only a smaller disc was free. */
  scale: number
  /** The skimmers' circles as a share of the full ones. */
  wide: number
  /** True when the round includes a dune face to roll down. */
  dune: boolean
  segments: Segment[]
  cycle: number
  skimmers: SkimmerPlan[]
}

// Sixteen compass directions, as literals so no trigonometry enters the plan.
const C = .9238795325112867, S = .3826834323650898, H = .7071067811865476
export const RING16: readonly (readonly [number, number])[] = [
  [1, 0], [C, S], [H, H], [S, C], [0, 1], [-S, C], [-H, H], [-C, S],
  [-1, 0], [-C, -S], [-H, -H], [-S, -C], [0, -1], [S, -C], [H, -H], [C, -S],
]

export function hash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0
  return (h ^ (h >>> 15)) >>> 0
}
const unit = (a: number, b: number) => hash(a, b) / 4294967296

/**
 * A disc is a site when every point of an 8 m grid in it (`step`) is clear, dry and not a cliff. The
 * clearance asked at each point (`room`) is wider than the grid, so nothing between two points is
 * nearer a road, a pad or a base than the animals may go. The grid runs `past` the disc's edge.
 */
function siteOk(world: AresWorld, x: number, z: number, radius: number, step = 8, past = step * .75, room = step * 1.75): boolean {
  const n = Math.ceil(radius / step) + 1, edge = radius + past
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const dx = i * step, dz = j * step
    if (dx * dx + dz * dz > edge * edge) continue
    if (!fair(world, x + dx, z + dz, room)) return false
  }
  return true
}

/** Whether the ground at a point is clear, dry and not a cliff. */
function fair(world: AresWorld, px: number, pz: number, room: number): boolean {
  if (!world.clear(px, pz, room)) return false
  const g = world.ground(px, pz)
  if (!(g > world.liquid(px, pz) + 1.2)) return false
  // Nothing here rolls up or skims over a wall.
  const rise = world.ground(px + 5, pz) - g, run = world.ground(px, pz + 5) - g
  return rise * rise + run * run <= 4.4 * 4.4
}

/** Where they play: a disc of open desert, and its size against the full one. */
export interface AresSite {
  x: number
  z: number
  /** How far from the middle the tumblers go; on a full playground the skimmers too, metres. */
  radius: number
  scale: number
  /** Over a small one: how far round a point is free for a skimmer, wing tips included, metres. */
  free?: (x: number, z: number) => number
}

/** How far the tumblers' round of a small playground in sight of the start goes from its middle, metres (#863). */
export const ARES_SMALL = 17
/**
 * How far from its middle the skimmers over it ever get, metres. They circle the tumblers' line wherever it is and need room to bank,
 * so they leave the tumblers' ground. Where the line goes is the plan's to say, and it asks for room round the line (`planAres`): a
 * whole disc of this size is more than they use, and was refused at starts whose road lies on the side they never fly to.
 */
const ARES_SMALL_REACH = 31
/** The skimmers' circles over a small playground as a share of the full ones, and the least they are ever drawn in to. */
export const SMALL_WIDE = .5
const LEAST_WIDE = .3
/** Half a dust skimmer's span with its wings at their widest, metres. */
const WING = 1.1
/** The same as a share of the full playground. */
const SMALL_SCALE = .28

/**
 * A small playground at a point, where the ground allows one: the same animals, shorter rolls. `room` is how far round a point the
 * pads, the roads and the way ahead leave free, `sky` the world with only what stands in a skimmer's way.
 */
export function smallSite(world: AresWorld, sky: AresWorld, x: number, z: number, room: (x: number, z: number) => number): AresSite | undefined {
  if (room(x, z) < ARES_SMALL) return undefined
  // A fine grid whose points stand no further apart than their own clearance: the disc itself is clear, and no more is asked.
  if (!siteOk(world, x, z, ARES_SMALL, 1.5, .4, 1.1)) return undefined
  // What stands or drops away round it, as the points of a grid that are not fair.
  const step = 3, near = 2.2, n = Math.ceil((ARES_SMALL_REACH + near) / step), foul: { x: number; z: number }[] = []
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const dx = i * step, dz = j * step, d2 = dx * dx + dz * dz
    if (d2 > ARES_SMALL ** 2 && d2 < (ARES_SMALL_REACH + near) ** 2 && !fair(sky, x + dx, z + dz, near)) foul.push({ x: x + dx, z: z + dz })
  }
  const free = (px: number, pz: number) => {
    let least = room(px, pz)
    for (const f of foul) least = Math.min(least, Math.sqrt((f.x - px) ** 2 + (f.z - pz) ** 2) - near)
    return least
  }
  return { x, z, radius: ARES_SMALL, scale: SMALL_SCALE, free }
}

/** The nearest free disc to the pad, largest scale first. */
export function findSite(world: AresWorld, pad: { x: number; z: number }): AresSite | undefined {
  const turn = hash(world.seed, 0xa7e5) % 16
  for (const scale of [1, .8, .62]) {
    const radius = ARES.site * scale
    for (const out of [130, 190, 260, 340, 430]) for (let k = 0; k < 16; k++) {
      const [cx, cz] = RING16[(k + turn) % 16]
      const x = pad.x + cx * out, z = pad.z + cz * out
      if (siteOk(world, x, z, radius)) return { x, z, radius, scale }
    }
  }
  return undefined
}

interface Run { tx: number; tz: number; bx: number; bz: number; dx: number; dz: number; drop: number }

/** The best dune face in the site to roll down: a steady fall, neither a step nor a ramp too gentle to enjoy. */
function findDune(world: AresWorld, site: { x: number; z: number }, scale: number): Run | undefined {
  const reach = ARES.dune * scale, length = ARES.duneRun * scale
  let best: Run | undefined
  const n = Math.floor(reach / 6)
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    if (i * i + j * j > n * n) continue
    const tx = site.x + i * 6, tz = site.z + j * 6
    const top = world.ground(tx, tz)
    for (let k = 0; k < 16; k++) {
      const [dx, dz] = RING16[k]
      const ex = tx + dx * length - site.x, ez = tz + dz * length - site.z
      if (ex * ex + ez * ez > reach * reach) continue
      let last = top, steady = true
      for (let s = 1; s <= 6 && steady; s++) {
        const g = world.ground(tx + dx * length * s / 6, tz + dz * length * s / 6)
        // Always downhill, and never a drop the next ball would fall off.
        if (g > last - .04 || last - g > length * .12) steady = false
        last = g
      }
      if (!steady) continue
      const drop = top - last
      if (drop < 1.6 || drop > length * .42) continue
      if (!best || drop > best.drop + 1e-9) best = { tx, tz, bx: tx + dx * length, bz: tz + dz * length, dx, dz, drop }
    }
  }
  return best
}

// Where each tumbler stands in a loose file behind a point, and where each ball comes to rest
// in the pile: along the heading, then to its right. Pile places are more than a ball apart.
const FILE: readonly (readonly [number, number])[] = [[0, 0], [-1.25, .45], [-2.5, -.45], [-3.75, .4], [-5, -.35]]
const PILE: readonly (readonly [number, number])[] = [[.62, 0], [.1, .29], [.1, -.29], [-.42, 0], [-.95, .16]]
/** Pile places spread about their middle by this much are far enough apart to stand up in. */
const SPREAD = 2.4
const PILE_MID = -.11

/**
 * The plan for one world, or nothing where no open desert lies in reach of the pad, or where over a small playground the skimmers have
 * no room even with their circles drawn in.
 */
export function planAres(world: AresWorld, pad: { x: number; z: number }, site = findSite(world, pad)): AresPlan | undefined {
  if (!site) return undefined
  const { scale } = site
  const seed = world.seed
  const run = findDune(world, site, scale)
  const N = TUMBLERS

  // Three stops on the open ground, turned so the first roll runs before the wind.
  const far = ARES.round * scale
  let turn = 0, fair = -Infinity
  for (let k = 0; k < 16; k++) {
    const a = RING16[k], b = RING16[(k + 5) % 16]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const downwind = (dx * world.windX + dz * world.windZ) / Math.sqrt(dx * dx + dz * dz)
    if (downwind > fair + 1e-9) { fair = downwind; turn = k }
  }
  const stop = (k: number, salt: number) => {
    const [cx, cz] = RING16[(turn + k) % 16], r = far * (.86 + .14 * unit(seed, salt))
    return { x: site.x + cx * r, z: site.z + cz * r }
  }
  const w0 = stop(0, 1)
  let w1 = stop(5, 2), w2 = stop(11, 3)
  if (run) {
    // A stop almost on the dune would make a roll of a few steps: stand it off along the face's own line.
    const off = 16 * scale
    if ((w1.x - run.tx) ** 2 + (w1.z - run.tz) ** 2 < off * off) w1 = { x: run.tx - run.dx * off, z: run.tz - run.dz * off }
    if ((w2.x - run.bx) ** 2 + (w2.z - run.bz) ** 2 < off * off) w2 = { x: run.bx + run.dx * off, z: run.bz + run.dz * off }
  }

  const segments: Segment[] = []
  let clock = 0
  // Where everybody is and which way they face, carried from one segment to the next.
  let px: number[] = [], pz: number[] = [], hx = 1, hz = 0
  const place = (at: { x: number; z: number }, dx: number, dz: number, table: readonly (readonly [number, number])[], back = 0) => {
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i <= N; i++) {
      // The anchor (last) is the point itself; the others keep their places with a little of their own.
      const along = i === N ? 0 : table[i][0] + back + (table === FILE ? (unit(seed, 40 + i) - .5) * .3 : 0)
      const side = i === N ? 0 : table[i][1]
      xs.push(at.x + dx * along - dz * side); zs.push(at.z + dz * along + dx * side)
    }
    return { xs, zs }
  }
  const push = (seg: Omit<Segment, 'start'>) => { segments.push({ ...seg, start: clock }); clock += seg.duration }
  const still = () => new Array<number>(N + 1).fill(0)
  const order = (gap: number, reverse = false) => {
    const out: number[] = []
    for (let i = 0; i < N; i++) out.push(gap * (reverse ? N - 1 - i : i))
    out.push(gap * (N - 1) * .5)
    return out
  }

  const look = (nx: number, nz: number) => {
    push({ kind: 'look', duration: ARES.look, fx: hx, fz: hz, ex: nx, ez: nz, ax: px, az: pz, bx: px, bz: pz, delay: order(.3), travel: 0, turns: still(), pile: false, from: -1 })
    hx = nx; hz = nz
  }
  const roll = (to: { x: number; z: number }, pile: boolean) => {
    const mx = px[N], mz = pz[N]
    const length = Math.sqrt((to.x - mx) ** 2 + (to.z - mz) ** 2)
    const end = place(to, hx, hz, pile ? PILE : FILE)
    const turns: number[] = []
    for (let i = 0; i <= N; i++) {
      const own = Math.sqrt((end.xs[i] - px[i]) ** 2 + (end.zs[i] - pz[i]) ** 2)
      turns.push(Math.max(1, Math.round(own / (2 * 3.141592653589793 * TUMBLER_RADIUS))))
    }
    const travel = length / ARES.rollSpeed, delay = order(ARES.stagger)
    push({ kind: 'roll', duration: ARES.furl + travel + (pile ? .6 : ARES.furl) + delay[N - 1], fx: hx, fz: hz, ex: hx, ez: hz, ax: px, az: pz, bx: end.xs, bz: end.zs, delay, travel, turns, pile, from: -1 })
    px = end.xs; pz = end.zs
  }
  const heading = (from: { x: number; z: number }, to: { x: number; z: number }) => {
    const dx = to.x - from.x, dz = to.z - from.z, d = Math.sqrt(dx * dx + dz * dz)
    return [dx / d, dz / d] as const
  }
  const pileUp = (nx: number, nz: number, at: { x: number; z: number }) => {
    // Out of the heap: each steps away from its middle until there is room to stand.
    const xs: number[] = [], zs: number[] = []
    for (let i = 0; i <= N; i++) {
      const along = i === N ? 0 : PILE_MID + (PILE[i][0] - PILE_MID) * SPREAD, side = i === N ? 0 : PILE[i][1] * SPREAD
      xs.push(at.x + hx * along - hz * side); zs.push(at.z + hz * along + hx * side)
    }
    const delay = order(ARES.pileRise, true)
    push({ kind: 'pile', duration: ARES.pileHold + delay[0] + ARES.furl + ARES.sortOut + ARES.pileLook + ARES.turn, fx: hx, fz: hz, ex: nx, ez: nz, ax: px, az: pz, bx: xs, bz: zs, delay, travel: ARES.sortOut, turns: still(), pile: true, from: segments.length - 1 })
    px = xs; pz = zs; hx = nx; hz = nz
  }
  const climb = (to: { x: number; z: number }, dx: number, dz: number) => {
    // Back up the face in file, the ones that came down last leading, to stand behind the lip.
    const end = place(to, dx, dz, FILE, -.6)
    const length = Math.sqrt((to.x - px[N]) ** 2 + (to.z - pz[N]) ** 2)
    const travel = length / ARES.trotSpeed, delay = order(.5, true)
    push({ kind: 'climb', duration: ARES.turn + travel + delay[0] + .3, fx: hx, fz: hz, ex: -dx, ez: -dz, ax: px, az: pz, bx: end.xs, bz: end.zs, delay, travel, turns: still(), pile: false, from: -1 })
    px = end.xs; pz = end.zs; hx = -dx; hz = -dz
  }

  // The round. It closes on itself: the last roll ends where the first look began.
  const last = heading(w2, w0)
  const begin = place(w0, last[0], last[1], FILE)
  px = begin.xs; pz = begin.zs; hx = last[0]; hz = last[1]
  const first = heading(w0, w1)
  look(first[0], first[1])
  roll(w1, false)
  if (run) {
    const top = { x: run.tx, z: run.tz }, foot = { x: run.bx, z: run.bz }
    const toTop = heading(w1, top)
    look(toTop[0], toTop[1])
    roll(top, false)
    look(run.dx, run.dz)
    roll(foot, true)
    pileUp(run.dx, run.dz, foot)
    climb(top, run.dx, run.dz)
    look(run.dx, run.dz)
    roll(foot, true)
    const on = heading(foot, w2)
    pileUp(on[0], on[1], foot)
    roll(w2, false)
  } else {
    const on = heading(w1, w2)
    look(on[0], on[1])
    roll(w2, false)
  }
  look(last[0], last[1])
  roll(w0, false)

  // The skimmers: three arcs of different sizes and beats, and a ring at the middle for the night.
  const RING3: readonly (readonly [number, number])[] = [[1, 0], [-.5, .8660254037844386], [-.5, -.8660254037844386]]
  const skimmers: SkimmerPlan[] = []
  // Over a small playground they still need room to bank.
  let wide = Math.max(scale, SMALL_WIDE)
  const radius = (j: number) => 13 + 4 * j + 3 * unit(seed, 60 + j), swell = (j: number) => 4 + 2 * unit(seed, 70 + j)
  if (site.free) {
    // The middle of the line goes straight from stop to stop. Round every point of it: the widest circle, its breath and a wing.
    let most = 0
    for (let j = 0; j < SKIMMERS; j++) most = Math.max(most, radius(j) + swell(j))
    for (const seg of segments) {
      const dx = seg.bx[N] - seg.ax[N], dz = seg.bz[N] - seg.az[N], n = Math.ceil(Math.sqrt(dx * dx + dz * dz) / 2)
      for (let i = 0; i <= n; i++) {
        const u = n ? i / n : 0
        wide = Math.min(wide, (site.free(seg.ax[N] + dx * u, seg.az[N] + dz * u) - WING) / most)
        if (wide < LEAST_WIDE) return undefined
      }
    }
  }
  for (let j = 0; j < SKIMMERS; j++) {
    skimmers.push({
      radius: radius(j) * wide,
      swell: swell(j) * wide,
      rate: .27 - .035 * j,
      phase: j * 2.0943951023931953 + unit(seed, 80 + j),
      beat: 5.2 + .7 * unit(seed, 90 + j),
      ringX: site.x + RING3[j][0] * 1.75, ringZ: site.z + RING3[j][1] * 1.75,
      inX: -RING3[j][0], inZ: -RING3[j][1],
    })
  }
  return { seed, site: { x: site.x, z: site.z, radius: site.radius }, scale, wide, dune: Boolean(run), segments, cycle: clock, skimmers }
}
