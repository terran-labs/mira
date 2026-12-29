/**
 * Glacial cast (issue #863): where the ice animals live and what they do, planned once per world.
 *
 * Like the Alpine animals (`creatures/plan.ts`) a plan is a pure function of the world: its seed and
 * its terrain. Every client builds the same plan and `pose.ts` turns it and the room clock into each
 * animal, so every player and every late joiner sees the same penguin on the same step with nothing
 * sent over the network. Nothing a player does is an input to a plan.
 *
 * Planning uses integer hashing and + - * / sqrt only, so the same world gives a bit-identical plan
 * in every engine. Trigonometry is kept to `pose.ts`.
 *
 * Who lives here (real behaviour each is drawn from, issue #863):
 * - Penguin files. Adelie penguins walk in single file over the ice and slide on their bellies
 *   ("tobogganing") pushed by flippers and feet. They mass at an edge, each reluctant to go first,
 *   until one leans too far and the rest follow. Here the edge is the brow of the slope they climb:
 *   they dither at the top, the first tips over and the file toboggans down after it, then waddles
 *   home round a loop and does it again.
 * - Weddell seals hauled out on the ice, lounging: they lie, roll onto their backs, scratch with a
 *   fore flipper, arch into a banana and yawn, and now and then hitch a few metres to a new spot.
 * - A pair of arctic foxes on a round near the shore. They trot, freeze and tilt their heads at a
 *   sound under the snow, and leap nose first into it for the fun of it; nothing is ever there. They
 *   play-bow to each other and chase in loops.
 *
 * There is no fear state anywhere in this file because none exists.
 *
 * Open leads split the frozen sea. The slope files keep clear of them. One seal can haul out
 * beside the water when a stretch of the bank is clear of the crossing files and resident homes.
 * No seal rests on the way up to a moored slab (terrain/floes/plan.ts): its shield would turn a car aside at the tongue.
 */
import { wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { Arrival } from '../arrival'
import { plantClearance, type WorldPlant } from '../plantClearance'
import type { Way } from '../ways'
import type { LeadCrossing } from './leadPenguins'
import { onTongueWay, type FloePlan } from '../../terrain/floes/plan'
import { hash2, subSeed } from '../../terrain/noise'
import { leadEdgeAt, nearestLead, RAGGED_AMP, type LeadPlan } from '../../terrain/seaLeads'

/** What the plan reads from the world. Every function is a pure function of the generated world. */
export interface IceWorld {
  seed: number
  /** Side length of the wrapping world, metres. */
  size: number
  /** Ground height to walk on: the land, or the top of the frozen sea, whichever is higher. */
  ground(x: number, z: number): number
  /** Top of the sea ice. Ground at this height is the flat frozen sea. */
  ice: number
  /** False where a rock or built thing fills the disc. Asked only while planning. */
  clear?(x: number, z: number, radius: number): boolean
  /** The open leads in the frozen sea (#892), when there are any. */
  leads?: LeadPlan | null
  /** The terrain grid's cell, metres (the leads' shelf starts a cell inside the edge). */
  cell?: number
}

/** A path sampled every `RouteStep` metres: x, y, z per sample. */
export interface IceRoute {
  pts: Float64Array
  length: number
  /** The short segments at turns are not a full step long. */
  distances: Float64Array
}

/** Metres between route samples. */
export const ROUTE_STEP = 1

export interface PenguinMember {
  scale: number
  /** Metres behind the leader in the file. */
  gap: number
  /** Where it stands in the huddle at the brow, metres: back from the brow line and across it. */
  back: number
  across: number
  /** Seconds after the first tips over that this one follows. */
  follow: number
  /** A per-penguin phase for small life (preening, shuffles). */
  phase: number
}

export interface PenguinFile {
  members: PenguinMember[]
  /** Home on the flat ice, the foot of the slope, the brow and the end of the slide. */
  home: [number, number]
  foot: [number, number]
  brow: [number, number]
  runout: [number, number]
  /** Unit direction from the brow down the slide. */
  down: [number, number]
  /** Waddle from home up to the brow, the belly slide down, and the waddle home round a loop. */
  up: IceRoute
  slide: IceRoute
  back: IceRoute
  /** Seconds: waddle up, dither at the brow, the cascade, waddle back, mill at home; and the whole cycle. */
  walkUp: number
  dither: number
  cascade: number
  walkBack: number
  mill: number
  period: number
  /** Clock offset so files are not in step. */
  offset: number
  /** True when the slide is down a real slope (otherwise a flat-ice push-along). */
  slope: boolean
  /** It lives beside the vehicle in the first picture of the world (`nearFile`). */
  near?: boolean
}

export interface SealMember {
  scale: number
  /** Both resting spots face the same clear strip down to an open lead. */
  haulOut?: boolean
  /** Its two lounging spots, metres apart, and the heading it lies at in each (unit vectors). */
  a: [number, number]
  b: [number, number]
  ha: [number, number]
  hb: [number, number]
  /** Seconds in one lounging round and its clock offset. */
  period: number
  offset: number
}

export interface FoxRound {
  /** When a car blocks the file, the foxes have their own walk back from the lookout. */
  trail?: IceRoute
  /** The penguin file the pair follows home at a polite distance, by index into `files`. */
  file: number
  /**
   * The round off the file's back route: from where the trail ends near the penguins' home, round a
   * ring of stops, to the end of the slide, where the next trail starts. Not closed: the trail is
   * the rest of the loop.
   */
  route: IceRoute
  /** Where each stop falls along the route, metres (the first is the start). */
  stops: number[]
  scales: [number, number]
  /** The round's cycle is the file's: seconds for the ring part, and for each trot leg and stay. */
  ring: number
  trot: number
  stay: number
  /** Metres the pair keeps behind the last penguin while trailing. */
  keep: number
  /** Off the end of the slide, where both can watch without blocking the lane. */
  lookout: number
}

export interface IcePlan {
  files: PenguinFile[]
  seals: SealMember[]
  foxes: FoxRound[]
}

/** Penguins waddle about 0.6 m/s (an Adelie walks 2 to 2.5 km/h); a belly slide runs at about 2 m/s. */
export const PENGUIN_WALK = 0.6
export const PENGUIN_SLIDE = 2.1
/** Metres between penguins in file. */
export const PENGUIN_GAP = 0.95
/** A fox's trot, m/s. */
export const FOX_TROT = 1.5

export const PENGUIN_FILES = 3
/** The most birds a slope file holds: six, and up to three more by hash. */
export const PENGUIN_FILE_MOST = 9
export const SEALS = 4
export const FOXES = 1
/** What the pair keeps clear on either side of its way, metres. */
const FOX_ROOM = 1.2

const unit = (h: number): number => (h >>> 8) / 16777216

/** Seeded unit direction without trigonometry: a hashed point in the square, kept if inside the disc. */
function direction(seed: number, stream: number, out: [number, number]): [number, number] {
  for (let i = 0; i < 16; i++) {
    const x = unit(hash2(stream, i, seed)) * 2 - 1
    const z = unit(hash2(stream, i, seed ^ 0x51ed)) * 2 - 1
    const d = x * x + z * z
    if (d > 0.04 && d <= 1) { const l = Math.sqrt(d); out[0] = x / l; out[1] = z / l; return out }
  }
  out[0] = 1; out[1] = 0
  return out
}

/** A straight route between points, every ROUTE_STEP metres, on the ground. */
export function straightRoute(world: IceWorld, points: readonly (readonly [number, number])[]): IceRoute {
  const xs: number[] = [], distances: number[] = []
  let length = 0
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1]
    const dx = bx - ax, dz = bz - az
    const d = Math.sqrt(dx * dx + dz * dz)
    const n = Math.max(1, Math.ceil(d / ROUTE_STEP))
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const u = k / n, x = ax + dx * u, z = az + dz * u
      xs.push(x, world.ground(x, z), z)
      distances.push(length + d * u)
    }
    length += d
  }
  return { pts: Float64Array.from(xs), distances: Float64Array.from(distances), length }
}

/** The point `s` metres along a route, interpolated; heading (unit) into hx, hz. */
export function routeAt(route: IceRoute, s: number, out: { x: number; y: number; z: number; hx: number; hz: number }): void {
  const p = route.pts, n = p.length / 3
  if (n < 2) { out.x = p[0] ?? 0; out.y = p[1] ?? 0; out.z = p[2] ?? 0; out.hx = 1; out.hz = 0; return }
  const d = route.distances
  let i = 0, hi = n - 1
  while (hi - i > 1) {
    const mid = (i + hi) >> 1
    if (d[mid] <= s) i = mid
    else hi = mid
  }
  const u = Math.max(0, Math.min(1, (s - d[i]) / (d[hi] - d[i] || 1)))
  const a = i * 3, b = a + 3
  out.x = p[a] + (p[b] - p[a]) * u
  out.y = p[a + 1] + (p[b + 1] - p[a + 1]) * u
  out.z = p[a + 2] + (p[b + 2] - p[a + 2]) * u
  const dx = p[b] - p[a], dz = p[b + 2] - p[a + 2], l = Math.sqrt(dx * dx + dz * dz)
  if (l > 1e-6) { out.hx = dx / l; out.hz = dz / l } else { out.hx = 1; out.hz = 0 }
}

/** True when a route stays out of the water: every sample on the ice or the land, none in a lead. */
function dryRoute(world: IceWorld, route: IceRoute): boolean {
  for (let i = 1; i < route.pts.length; i += 3) if (route.pts[i] < world.ice - 0.05) return false
  return true
}

/** True when a route keeps `room` metres from everything built, grown or lived on, half a sample either way included. */
function routeClear({ clear }: IceWorld, { pts }: IceRoute, room: number): boolean {
  if (clear) for (let i = 0; i < pts.length; i += 3) if (!clear(pts[i], pts[i + 2], room + ROUTE_STEP / 2)) return false
  return true
}

/** All the ground a file takes up: the way round both bends as well as the stops. */
function* fileRoom({ up, slide, back, members }: Pick<PenguinFile, 'up' | 'slide' | 'back' | 'members'>): Generator<Way> {
  const gap = members[members.length - 1].gap
  const room = .35 + ROUTE_STEP / 2
  yield { x: up.pts[0], z: up.pts[2], radius: gap + room }
  for (const route of [up, slide, back]) {
    for (let i = 0; i < route.distances.length; i++) {
      // Home is where they take a step sideways and bow to a neighbour.
      const mill = route === back && route.length - route.distances[i] < gap + 1
      yield { x: route.pts[i*3], z: route.pts[i*3+2], radius: room + (mill ? .3 : 0) }
    }
  }
}

function fileClear(world: IceWorld, file: Pick<PenguinFile, 'up' | 'slide' | 'back' | 'members'>): boolean {
  const { leads } = world
  if (!world.clear && !leads?.count) return true
  // The edge lookup at a single point can miss a lead in the next
  // bucket. Ask for the whole disc, including the furthest ice scallop.
  const near = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
  const clear = (x: number, z: number, r: number) =>
    (!leads?.count || !nearestLead(leads, x, z, r + RAGGED_AMP * leads.ragged, near))
    && world.clear?.(x, z, r) !== false
  for (const { x, z, radius } of fileRoom(file)) if (!clear(x, z, radius)) return false
  return true
}

/** On the flat frozen sea: not land above it, and not an open lead below it (#892). */
export const flatIce = (world: IceWorld, x: number, z: number): boolean => {
  const g = world.ground(x, z)
  return g <= world.ice + 0.05 && g >= world.ice - 0.05 && (!world.clear || world.clear(x, z, 1.5))
}

/**
 * A penguin file's ground: a slope rising off the frozen sea, found by walking in from out on the
 * ice toward the island along a seeded bearing. The brow is where the climb stops being a gentle
 * slope; the slide runs back down the same bearing and out onto the ice.
 */
function planFile(world: IceWorld, index: number, taken: [number, number][]): PenguinFile | undefined {
  const seed = subSeed(world.seed, 0x1ce0 + index)
  const dir: [number, number] = [0, 0]
  const half = world.size / 2
  for (let attempt = 0; attempt < 32; attempt++) {
    direction(seed, attempt, dir)
    const ix = -dir[0], iz = -dir[1]
    // Start well out on the ice and walk in toward the island centre.
    let x = dir[0] * half * 0.95, z = dir[1] * half * 0.95
    let foot: [number, number] | undefined
    for (let s = 0; s < half * 0.95; s += 4, x += ix * 4, z += iz * 4) {
      if (world.ground(x, z) > world.ice + 0.3) { foot = [x - ix * 4, z - iz * 4]; break }
    }
    if (!foot || world.clear?.(foot[0], foot[1], 1.2) === false) continue
    if (taken.some(([tx, tz]) => (tx - foot![0]) ** 2 + (tz - foot![1]) ** 2 < 120 * 120)) continue
    // Climb while the slope stays gentle enough to waddle up and steep enough to slide down.
    let bx = foot[0], bz = foot[1], by = world.ground(bx, bz), run = 0
    for (let s = 2; s <= 48; s += 2) {
      const nx = foot[0] + ix * s, nz = foot[1] + iz * s, ny = world.ground(nx, nz)
      const grade = (ny - by) / 2
      if (grade < 0.06 || grade > 0.55) break
      if (world.clear && !world.clear(nx, nz, 1.2)) break
      bx = nx; bz = nz; by = ny; run = s
    }
    const rise = by - world.ground(foot[0], foot[1])
    const slope = run >= 8 && rise >= 2.5 && rise / run >= 0.12
    if (!slope) { bx = foot[0] + ix * 2; bz = foot[1] + iz * 2 }
    // Home on the flat ice out from the foot, the slide's end, and the loop back offset to one side.
    const homeOut = 34 + 22 * unit(hash2(attempt, 1, seed))
    const side = unit(hash2(attempt, 2, seed)) < 0.5 ? -1 : 1
    const sx = -dir[1] * side, sz = dir[0] * side
    const home: [number, number] = [foot[0] + dir[0] * homeOut + sx * 6, foot[1] + dir[1] * homeOut + sz * 6]
    const glide = 10 + 10 * unit(hash2(attempt, 3, seed))
    // The slide lane sits 3 m to the side of the waddling lane, so files do not meet.
    const brow: [number, number] = [bx + sx * 3, bz + sz * 3]
    const runout: [number, number] = [foot[0] + sx * 3 + dir[0] * glide, foot[1] + sz * 3 + dir[1] * glide]
    if (!flatIce(world, home[0], home[1]) || !flatIce(world, runout[0], runout[1])) continue
    const bend: [number, number] = [(runout[0] + home[0]) / 2 + sx * 9, (runout[1] + home[1]) / 2 + sz * 9]
    if (!flatIce(world, bend[0], bend[1])) continue
    // Continue the uphill queue across the brow to the head of the slide.
    // Coming home, round the outside of the bend so the first bird starts
    // uphill beside the last few in line, never straight back through them.
    const up = straightRoute(world, [home, foot, [bx, bz], brow])
    const slide = straightRoute(world, [brow, [foot[0] + sx * 3, foot[1] + sz * 3], runout])
    const byHome = (out: number, side: number): [number, number] =>
      [home[0] + dir[0]*out + sx*side, home[1] + dir[1]*out + sz*side]
    const back = straightRoute(world, [runout, bend, byHome(0, 4), byHome(1.5, 2.5), byHome(1.5, 1), home])
    // Never across an open lead (#892): every sample on the ice or the land.
    if (![up, slide, back].every(r => dryRoute(world, r))) continue
    const count = PENGUIN_FILE_MOST - 3 + (hash2(attempt, 4, seed) % 4)
    const members: PenguinMember[] = []
    let follow = 0
    for (let m = 0; m < count; m++) {
      const h = hash2(m, 5, seed)
      // Nobody can set off down the slide before walking the distance
      // ahead of them in the queue. Leave a little hesitation as well.
      const gap = m ? m * PENGUIN_GAP + .06 * unit(h) : 0
      if (m) follow += (gap - members[m-1].gap) / PENGUIN_WALK + .15 + .6 * unit(hash2(m, 7, seed))
      members.push({
        scale: 0.93 + 0.14 * unit(hash2(m, 8, seed)), gap,
        back: gap, across: (m % 2 ? 1 : -1) * (.13 + .13 * unit(hash2(m, 6, seed))), follow, phase: 100 * unit(hash2(m, 10, seed)),
      })
    }
    if (!fileClear(world, { up, slide, back, members })) continue
    const lastGap = members[count - 1].gap
    const walkUp = (up.length + lastGap) / PENGUIN_WALK
    const dither = 9 + 14 * unit(hash2(attempt, 11, seed))
    const cascade = follow + slide.length / (PENGUIN_SLIDE * 0.75) + 1.5
    const walkBack = (back.length + lastGap) / PENGUIN_WALK
    const mill = 18 + 20 * unit(hash2(attempt, 12, seed))
    const period = walkUp + dither + cascade + walkBack + mill
    taken.push(foot)
    return {
      members, home, foot, brow, runout, down: [dir[0], dir[1]], up, slide, back,
      walkUp, dither, cascade, walkBack, mill, period, offset: period * unit(hash2(attempt, 13, seed)), slope,
    }
  }
  return undefined
}

/** Metres a seal's resting places keep from the way up to a moored slab: more than its shield reaches. */
const SEAL_OFF_WAY = 3

/** The usual resting places on flat ice near the first file's home. */
function planSeals(world: IceWorld, files: PenguinFile[], foxes: FoxRound[], floes: FloePlan | null): SealMember[] {
  const near = files[0]?.home
  const seed = subSeed(world.seed, 0x5ea1)
  const seals: SealMember[] = []
  if (!near) return seals
  // Check the whole five metre hitch. The foxes also leave the centre
  // line by a body length on the trot and by a leap at their stops.
  const paths = files.flatMap(file => [file.up, file.slide, file.back])
  function beside(route: IceRoute, a: [number, number], b: [number, number], room: number) {
    const dx = b[0] - a[0], dz = b[1] - a[1]
    for (let i = 0; i < route.pts.length; i += 3) {
      const u = wrapDelta(a[0], route.pts[i], world.size), v = wrapDelta(a[1], route.pts[i+2], world.size)
      const f = Math.max(0, Math.min(1, (u*dx + v*dz) / (dx*dx + dz*dz)))
      if ((u - dx*f)**2 + (v - dz*f)**2 < room*room) return true
    }
    return false
  }
  const spots: [number, number][] = []
  const dir: [number, number] = [0, 0]
  for (let i = 0; i < 64 && seals.length < SEALS; i++) {
    direction(seed, i, dir)
    const r = 14 + 20 * unit(hash2(i, 1, seed))
    const a: [number, number] = [near[0] + dir[0] * r, near[1] + dir[1] * r]
    if (!flatIce(world, a[0], a[1]) || spots.some(([x, z]) => (x - a[0]) ** 2 + (z - a[1]) ** 2 < 36)) continue
    const turn: [number, number] = [0, 0]
    direction(seed ^ 0x77, i, turn)
    const b: [number, number] = [a[0] + turn[0] * 5, a[1] + turn[1] * 5]
    if (!flatIce(world, b[0], b[1])) continue
    if (floes && (onTongueWay(floes, ...a, SEAL_OFF_WAY) || onTongueWay(floes, ...b, SEAL_OFF_WAY))) continue
    if (paths.some(path => beside(path, a, b, 3.5)) || foxes.some(fox => beside(fox.route, a, b, 6))) continue
    const ha: [number, number] = [0, 0], hb: [number, number] = [0, 0]
    direction(seed ^ 0x91, i, ha)
    direction(seed ^ 0x93, i, hb)
    spots.push(a, b)
    const period = 80 + 50 * unit(hash2(i, 2, seed))
    seals.push({ scale: 0.92 + 0.16 * unit(hash2(i, 3, seed)), a, b, ha, hb, period, offset: period * unit(hash2(i, 4, seed)) })
  }
  return seals
}

/**
 * A fox pair's round, in step with a penguin file: while the file waddles home from its slide the
 * two trail it at a polite distance, curious; the rest of the file's cycle they spend on a ring of
 * stops near the penguins' home, listening, diving into the snow and playing.
 */
function* planFoxes(world: IceWorld, files: readonly PenguinFile[], index: number): Generator<SliceStep, FoxRound | undefined> {
  const seed = subSeed(world.seed, 0xf0c5 + index)
  const f = index % Math.max(1, files.length)
  const file = files[f]
  if (!file) return undefined
  const keep = 11, lookout = 3
  // Beyond the runout, on the extension of the slide, until the last
  // penguin has walked past. At home leave the whole queue room to bow.
  const [dx, dz] = file.down
  const start: [number, number] = [file.runout[0] + dx*lookout, file.runout[1] + dz*lookout]
  const endAt = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }
  routeAt(file.back, Math.max(0, file.back.length - keep), endAt)
  const end: [number, number] = [endAt.x, endAt.z]
  // Place the games on the outside of the return walk. In this frame
  // the slide is at zero and the homeward queue ends three metres out.
  const sign = (file.home[1]-start[1])*dx - (file.home[0]-start[0])*dz < 0 ? -1 : 1
  const length = (file.home[0]-start[0])*dx + (file.home[1]-start[1])*dz
  // Beside an open lead there may be room for games only on a shorter
  // loop. Keep the games outside the slide and try another file if needed.
  for (let attempt = 0; attempt < 40; attempt++) {
    if (attempt % 4 === 0) yield
    const compact = attempt >= 24
    const width = (compact ? 10 : 14) + (compact ? 5 : 19)*unit(hash2(attempt, 1, seed))
    const outward = (compact ? 3 : 8) + (compact ? 4 : 12)*unit(hash2(attempt, 2, seed))
    const stops: [number, number][] = [end]
    let ok = true
    for (const [along, across] of [[length, width], [length+outward, width+6],
      [length/2, width+outward], [-outward, width+5], [-4, 10]]) {
      const u = along + 4*unit(hash2(attempt, stops.length+10, seed))
      stops.push([start[0]+dx*u-dz*sign*across, start[1]+dz*u+dx*sign*across])
    }
    stops.push(start)
    for (let i = 0; i < stops.length - 1 && ok; i++) {
      const [ax, az] = stops[i], [bx, bz] = stops[i + 1]
      const d = Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2)
      if (d > 0 && Math.abs(world.ground(bx, bz) - world.ground(ax, az)) / d > 0.5) ok = false
    }
    if (!ok) continue
    const route = straightRoute(world, stops)
    // Nor over anybody else's ground on the way from one stop to the next.
    if (!dryRoute(world, route) || !routeClear(world, route, FOX_ROOM) || stops.slice(1, -1).some(([x,z]) => world.clear?.(x,z,4) === false)) continue
    const at: number[] = []
    let s = 0
    for (let i = 0; i < stops.length - 1; i++) {
      at.push(s)
      const [ax, az] = stops[i], [bx, bz] = stops[i + 1]
      s += Math.sqrt((bx - ax) ** 2 + (bz - az) ** 2)
    }
    const trail = file.walkBack
    const ring = file.period - trail
    const legs = stops.length - 1
    const trot = route.length / legs / FOX_TROT
    const stay = (ring - legs * trot) / legs
    // Long enough for a listen, a leap, the shake and a look round, or a game.
    if (!(stay >= 9)) continue
    return {
      file: f, route, stops: at, scales: [0.95 + 0.1 * unit(hash2(attempt, 2, seed)), 0.9 + 0.1 * unit(hash2(attempt, 3, seed))],
      ring, trot, stay, keep, lookout,
    }
  }
  return undefined
}

/** A clear strip from the lip to both resting places. The lead planner already
 * keeps the shore well away from roads, route anchors, pads and bases. */
function byBreathingHole(world: IceWorld, files: PenguinFile[], foxes: FoxRound[], crossings: readonly LeadCrossing[], seals: SealMember[], floes: FloePlan | null) {
  const { leads, size } = world
  if (!leads?.count) return
  // Foxes follow the file home, then leave it for a circuit of their
  // own. Keep the seal clear of the whole circuit, including the pounces.
  const routes = files.flatMap(file => [file.up, file.slide, file.back])
  for (const fox of foxes) routes.push(fox.route)
  const { caps } = leads
  const point = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
  const first = hash2(0, 0, world.seed) % leads.count
  for (let i = 0; i < leads.count; i++) {
    const k = (first + i) % leads.count * 5, r = caps[k + 4]
    if (r <= leads.shelf) continue
    const dx = caps[k+2] - caps[k], dz = caps[k+3] - caps[k+1], length = Math.sqrt(dx*dx + dz*dz)
    for (const f of length ? [.5, .25, .75] : [.5, 0]) for (const sign of [-1, 1]) {
      const mx = caps[k] + f*dx, mz = caps[k+1] + f*dz
      if (world.ground(mx, mz) >= world.ice || leadEdgeAt(leads, mx, mz) >= -(world.cell ?? 0)) continue
      // On a pool also try the two sides away from a crossing's axis.
      const nx = length ? -sign*dz/length : f === .5 ? 0 : sign
      const nz = length ? sign*dx/length : f === .5 ? sign : 0
      const x = mx + nx*r, z = mz + nz*r
      const edge = (d: number) => leadEdgeAt(leads, x + nx*d, z + nz*d)
      // Keep both stops four to ten metres back even at a scalloped lip.
      if (edge(-.5) >= 0 || edge(.5) <= 0) continue
      const a: [number, number] = [x + nx*4.5, z + nz*4.5]
      const b: [number, number] = [x + nx*9.5, z + nz*9.5]
      const free = (px: number, pz: number, gap: number) => {
        const u = wrapDelta(a[0], px, size), v = wrapDelta(a[1], pz, size)
        return u*u + v*v > gap*gap
      }
      // Reserve both the queue and the walk to either bank, and the
      // gathering places and wide turns of the files on land.
      if (crossings.some(c => !free(c.mx, c.mz, c.r + 34))) continue
      if (floes && (onTongueWay(floes, ...a, SEAL_OFF_WAY) || onTongueWay(floes, ...b, SEAL_OFF_WAY))) continue
      if (routes.some(({ pts }) => {
        for (let j = 0; j < pts.length; j += 3) if (!free(pts[j], pts[j+2], 16)) return true
        return false
      })) continue
      if (seals.some(s => !free(...s.a, 13) || !free(...s.b, 13))) continue
      let ok = true
      for (let d = .5; d <= 9.5 && ok; d += .5) {
        const px = x + nx*d, pz = z + nz*d
        ok = flatIce(world, px, pz) && edge(d) > 0
        if (d >= 4.5) {
          const near = nearestLead(leads, px, pz, 10, point)
          if (!near || near.edge < 4) ok = false
          // A seal turns round on the spot. Check the whole width of
          // that turn against the actual ice, including a jagged rim.
          for (const u of [-1.5, 0, 1.5]) for (const v of [-1.5, 0, 1.5]) {
            if (leadEdgeAt(leads, px+u, pz+v) <= 0) ok = false
          }
        }
      }
      if (ok) return { a, b, ha: [-nx, -nz] as [number, number], hb: [-nx, -nz] as [number, number], haulOut: true }
    }
  }
}

/** Who `Arrival` keeps the place for. */
export const NEAR_PENGUINS = 'penguins'
/** The furthest from the start they may live, metres: under ten seconds' drive. How tall one stands, metres. */
const NEAR_FAR = 90, BIRD = .7, HALF = BIRD / 2
/** Their ground from its middle, metres: half its length and half its width. Nobody leaves it, and the line behind home fits in. */
const NEAR_LONG = 9, NEAR_WIDE = 4
/** The steepest step from one metre to the next that they waddle over. */
const NEAR_STEP = .35
/** Each pair spans the front and back of the file at a stop or on
 * the walk. A clear view of the climb alone can hide the long wait at
 * the brow or the whole group while they mill around at home. */
const NEAR_STAGES = [
  [[-.5, -1], [-4, -1]], [[3, -1], [0, -1]], [[7, -1], [4, -1]],
  [[7, 1.5], [6, -1]], [[5, 1.5], [7, 1.5]], [[-3, 1.5], [0, 1.5]],
  [[-6, 1.5], [-3, 1.5]], [[-7, 0], [-5, 1.5]], [[-4, -1], [-7, 0]],
] as const
/** A place for that ground: its middle, the way it climbs, and by how many metres. */
interface Round { x: number; z: number; wx: number; wz: number; up: number }

/**
 * The last file moves to where a visitor can see it (#863): the same birds on a short round beside the vehicle in the first picture. They
 * climb the way the ground rises, slide back down beside it and file round home. The others' ground, the leads and the way the vehicle
 * drives off along will not do. In practice they live on land: `Arrival.points` reads the ground, which on the frozen sea is the bed
 * under the ice.
 */
function* nearFile(world: IceWorld, arrival: Arrival, plants: readonly WorldPlant[], old: PenguinFile, plan: IcePlan, crossings: readonly LeadCrossing[]): Generator<SliceStep, PenguinFile | undefined> {
  const { leads, size } = world, point = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
  const others = plan.files.filter(f => f !== old), growing = plantClearance(size, plants, 'reach'), d = Math.sqrt(.5)
  const ways = [[1, 0], [d, d], [0, 1], [-d, d], [-1, 0], [-d, -d], [0, -1], [d, -d]]
  const apart = (x: number, z: number, u: number, v: number, gap: number) => wrapDelta(x, u, size) ** 2 + wrapDelta(z, v, size) ** 2 > gap * gap
  // The others mostly live hundreds of metres off: only the parts of their ways that come near are looked at for every place.
  const trodden: [number, number][] = []
  for (const { pts } of [...others.flatMap(f => [f.up, f.slide, f.back]), ...plan.foxes.map(f => f.route)]) {
    for (let i = 0; i < pts.length; i += 3) if (!apart(arrival.x, arrival.z, pts[i], pts[i + 2], NEAR_FAR + 14)) trodden.push([pts[i], pts[i + 2]])
  }
  const free = (x: number, z: number) => {
    for (const { a, b } of plan.seals) if (!apart(x, z, ...a, 16) || !apart(x, z, ...b, 16)) return false
    for (const c of crossings) if (!apart(x, z, c.mx, c.mz, c.r + 40)) return false
    for (const [u, v] of trodden) if (!apart(x, z, u, v, 14)) return false
    return !leads?.count || !nearestLead(leads, x, z, NEAR_LONG + 4 + RAGGED_AMP * leads.ragged, point)
  }
  const level = (x: number, z: number, wx: number, wz: number) => {
    const before = new Float64Array(2 * NEAR_WIDE + 1)
    for (let i = -NEAR_LONG; i <= NEAR_LONG; i++) for (let j = -NEAR_WIDE, last = 0; j <= NEAR_WIDE; j++) {
      const px = x + wx * i - wz * j, pz = z + wz * i + wx * j, y = world.ground(px, pz)
      if (y < world.ice - .05 || (j > -NEAR_WIDE && Math.abs(last - y) > NEAR_STEP) || (i > -NEAR_LONG && Math.abs(before[j + NEAR_WIDE] - y) > NEAR_STEP)) return false
      before[j + NEAR_WIDE] = last = y
      if (!arrival.open(px, pz, .5) || world.clear?.(px, pz, .9) === false || !growing.circle(px, pz, .9)) return false
    }
    return true
  }
  /** So far along the ground of a place and so far to the side they potter on, which is the +z side of home (`millSpot`). */
  const spot = ({ x, z, wx, wz }: Round, along: number, side: number): [number, number] => {
    const turn = wx < 0 ? -1 : 1
    return [x + wx * along - wz * side * turn, z + wz * along + wx * side * turn]
  }
  // The upper half of a bird shows, not only its head. Every part of the round is in the picture, or all but one where no place shows them all: whenever a visitor comes, somebody is there.
  const second: { place?: Round } = {}, ask = { far: NEAR_FAR, room: NEAR_LONG, pace: 3 }
  const round = (yield* arrival.besideSteps(NEAR_PENGUINS, ask, (x, z) => {
    // First what is quickly known of a place, whichever way they would go there.
    if (!arrival.open(x, z, NEAR_WIDE) || !growing.circle(x, z, NEAR_WIDE) || !free(x, z) || arrival.points(x, z, BIRD, HALF) === 0) return
    // The way that climbs most comes first, so that the slide goes down.
    const climbs = ways.map(([wx, wz], i) => ({ x, z, wx, wz, i, up: world.ground(x + 7 * wx, z + 7 * wz) - world.ground(x - 3 * wx, z - 3 * wz) }))
    for (const place of climbs.sort((a, b) => b.up - a.up || a.i - b.i)) {
      if (!level(x, z, place.wx, place.wz)) continue
      const most = second.place ? 0 : 1
      let hidden = 0
      for (const stage of NEAR_STAGES) {
        if (stage.some(([along, side]) => arrival.points(...spot(place, along, side), BIRD, HALF) > 0)) continue
        if (++hidden > most) break
      }
      if (!hidden) return place
      if (hidden <= most) second.place = place
    }
  })) ?? arrival.beside(NEAR_PENGUINS, ask, (x, z) => x === second.place?.x && z === second.place.z ? second.place : undefined)
  if (!round) return
  const { wx, wz, up: rise } = round, { members } = old, lastGap = members[members.length - 1].gap
  const at = (along: number, side: number) => spot(round, along, side)
  const home = at(-.5, -1), foot = at(5, -1), brow = at(7, 1.5), runout = at(-3, 1.5)
  const up = straightRoute(world, [home, foot, at(7, -1), brow])
  const slide = straightRoute(world, [brow, at(5, 1.5), runout])
  const back = straightRoute(world, [runout, at(-6, 1.5), at(-7, .6), at(-7, -.4), at(-6, -1), home])
  const cascade = members[members.length - 1].follow + slide.length / (PENGUIN_SLIDE * 0.75) + 1.5
  const walkUp = (up.length + lastGap) / PENGUIN_WALK, walkBack = (back.length + lastGap) / PENGUIN_WALK
  const { dither, mill } = old, period = walkUp + dither + cascade + walkBack + mill
  return {
    members, home, foot, brow, runout, down: [-wx, -wz], up, slide, back, walkUp, dither, cascade, walkBack, mill, period,
    offset: period * unit(hash2(0, 14, subSeed(world.seed, 0x1ce0))), slope: rise >= 1, near: true,
  }
}

/** The ground everybody on the ice walks, slides and lies on, each with the room it was planned with. */
export function* iceWays({ files, seals, foxes }: IcePlan): Generator<Way> {
  for (const file of files) yield* fileRoom(file)
  for (const { a, b } of seals) for (const [x, z] of [a, b]) yield { x, z, radius: 1.5 }
  for (const { route: { pts } } of foxes) for (let i = 0; i < pts.length; i += 3) yield { x: pts[i], z: pts[i + 2], radius: FOX_ROOM + ROUTE_STEP / 2 }
}

/**
 * Everything on the ice, planned. Lists are empty where the world offers no place for them. With an `arrival` the last file lives near it.
 * The seals keep off the ways up to the moored slabs of `floes`.
 */
export function planIce(world: IceWorld, crossings: readonly LeadCrossing[] = [], arrival?: Arrival, plants: readonly WorldPlant[] = [], floes: FloePlan | null = null): IcePlan {
  return drain(planIceSteps(world, crossings, arrival, plants, floes))
}

/** `planIce`, a home at a time (#866). */
export function* planIceSteps(world: IceWorld, crossings: readonly LeadCrossing[] = [], arrival?: Arrival, plants: readonly WorldPlant[] = [], floes: FloePlan | null = null): Generator<SliceStep, IcePlan> {
  // Require physical sea ice for sea-ice haul-outs and flat-ice penguin homes (#1296 P1).
  if (!Number.isFinite(world.ice)) return { files: [], seals: [], foxes: [] }
  // Both the slope files and the file near arrival need the full width of their walk.
  const penguinWorld = floes?.moorings?.length ? { ...world, clear: (x: number, z: number, r: number) =>
    world.clear?.(x, z, r) !== false && !onTongueWay(floes, x, z, r) } : world
  const files: PenguinFile[] = []
  const taken: [number, number][] = []
  for (let i = 0; i < PENGUIN_FILES; i++) {
    const f = planFile(penguinWorld, i, taken)
    if (f) files.push(f)
    yield
  }
  const foxes: FoxRound[] = []
  for (let i = 0; i < FOXES; i++) {
    for (let f = 0; f < files.length; f++) {
      const r = yield* planFoxes(world, files, (i + f) % files.length)
      if (r) { foxes.push(r); break }
    }
    yield
  }
  const seals = planSeals(world, files, foxes, floes)
  yield
  const shore = byBreathingHole(world, files, foxes, crossings, seals, floes)
  if (shore) {
    // Keep the other animals, their sizes and their clocks where they were.
    if (seals.length) Object.assign(seals[seals.length - 1], shore)
    else seals.push({ ...shore, period: 100, scale: 1, offset: 0 })
  }
  const plan: IcePlan = { files, seals, foxes }
  // Keep the file the foxes follow, and the first one beside the seals.
  let movable = files.length - 1
  while (movable > 0 && foxes.some(r => r.file === movable)) movable--
  const near = arrival && movable > 0 ? yield* nearFile(penguinWorld, arrival, plants, files[movable], plan, crossings) : undefined
  if (near) files[movable] = near
  return plan
}
