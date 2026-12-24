/**
 * A spring's cave, worked out from its own hill (#819).
 *
 * The owner, 24 December 2026: "I love the idea of underground pools and springs flowing from custom
 * irregular caves where every single one is unique." So no outline, plan or kind of cave is written
 * down here. The rock round the spring is read as one metre samples, each as strong as this hill
 * makes it: how much rock lies over it, the beds and cracks that run through it, how weathered it is.
 * Water crosses it by its easiest way out, and the rock dissolves outward from that way, weakest
 * first, until a buggy can reach the water. Roofs too wide for their beds fall in. The mouth is
 * where the hollow breaks the hillside, and the pool is its floor, filled to the lip.
 *
 * Every step that decides a shape is done in whole numbers, in a fixed order, from the terrain's own
 * heights, so all devices solve the same cave. Pure TypeScript with no Three.js or Rapier imports.
 */
import { hash2, perlin, smoothstep, subSeed } from '../noise'
import { noise3, smoothMin } from './field'
import type { SpringHead } from './springHead'

/** Samples across the solved block, and up it. One metre apart, on whole world metres. */
export const SOLVE_WIDE = 76
export const SOLVE_TALL = 32
const N = SOLVE_WIDE, M = SOLVE_TALL, LAYER = N * N, COUNT = LAYER * M
/** Half the width of the way a buggy needs, metres. */
const LANE = 2
/** Half the width kept clear of every ledge and fallen block along the way in, so the longest truck can back out, metres. */
const BERTH = 3.1
/** Half the width of the hall over the pool, so that a buggy can turn round, metres. */
const TURN = 5
/** Air over the floor along the way in, metres. */
const HEADROOM = 3.4
/** Least rock over the hollow, metres: the collider holds this and a player reads it as a roof. */
const ROOF = 1.8
/** Steepest floor a buggy is asked to climb out of a pool, metres up per metre along. */
const CLIMB = 0.42
/** Dearest a metre of rock can be. */
const HARDEST = 220
/** Cracks and beds read either side of the spring: more than cross the block at their closest. */
const ROWS = 72
/** Marks rock the water never reached. */
const NEVER = 0x3fffffff

/** Rock samples and plan distances are kept as whole numbers: this many to a metre. */
const FINE = 8192, PLAN = 512
/** How far round the hollow plan distances are exact, metres. */
const ROUND = 16

export interface SolvedCave {
  /** World metres of the first rock sample, and how many there are each way, a metre apart. */
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  /** Rock positive, air negative, `FINE` to the metre near the surface: `[(iy * nz + iz) * nx + ix]`. The hill's own surface is left out. */
  rock: Int16Array
  /** Distance on the map to the hollow's edge, negative over it, `PLAN` to the metre, `ROUND` metres wider than `rock` each way. */
  plan: Int16Array
  /** Level the pool stands at, and of the lip it runs out over. */
  water: number
  lip: number
  /** The highest the hollow reaches. */
  top: number
  /** The middle of the mouth, half its width, its height over the water, and how far it is from a plain arch, 0 for exactly one. */
  mouth: { x: number; z: number; half: number; height: number; character: number }
  /** The middle of the pool, and where the water comes in at the back. */
  pool: { x: number; z: number }
  feeder: { x: number; y: number; z: number }
  /** What made it: rock-time dissolved, how far the hill fails along cracks and beds, cubic metres of roof fallen. */
  grown: number
  crack: number
  bed: number
  fallen: number
  rubble: number
}

export interface SpringSite {
  /** Where the water leaves the hill, and the ground there. */
  x: number
  z: number
  y: number
  /** Unit vector into the hill. */
  inX: number
  inZ: number
  seed: number
}

/** Steps to the 26 neighbours, in tenths of a metre. */
const STEPS: { dx: number; dy: number; dz: number; d: number; at: number }[] = []
for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
  const k = Math.abs(dx) + Math.abs(dy) + Math.abs(dz)
  if (k) STEPS.push({ dx, dy, dz, d: k === 1 ? 10 : k === 2 ? 14 : 17, at: (dy * N + dz) * N + dx })
}

/** Steps to the 8 neighbours on the map, and how far a floor may climb over each. */
const PLAIN_STEPS: [number, number][] = [[1, CLIMB], [-1, CLIMB], [N, CLIMB], [-N, CLIMB], [N + 1, CLIMB * 1.414], [N - 1, CLIMB * 1.414], [1 - N, CLIMB * 1.414], [-1 - N, CLIMB * 1.414]]

/** A queue of whole-number times, served earliest first and last in first out within a time. */
class TimeQueue {
  private readonly head: Int32Array
  private next = new Int32Array(1 << 16)
  private node = new Int32Array(1 << 16)
  private when = new Int32Array(1 << 16)
  private used = 0
  private held = 0
  time = 0
  constructor(private readonly span: number) { this.head = new Int32Array(span).fill(-1) }
  add(node: number, when: number): void {
    if (when < this.time) when = this.time
    if (this.used === this.next.length) {
      const grow = (a: Int32Array) => { const b = new Int32Array(a.length * 2); b.set(a); return b }
      this.next = grow(this.next); this.node = grow(this.node); this.when = grow(this.when)
    }
    const e = this.used++, slot = when % this.span
    this.node[e] = node; this.when[e] = when; this.next[e] = this.head[slot]
    this.head[slot] = e
    this.held++
  }
  /** The next node due at or before `until`, or -1. */
  take(until: number): number {
    while (this.held && this.time <= until) {
      const slot = this.time % this.span, e = this.head[slot]
      if (e < 0) { this.time++; continue }
      this.head[slot] = this.next[e]
      this.held--
      return this.node[e]
    }
    return -1
  }
}

/** Four metre squares across the block. */
const ACRES = N / 4

/** A hill's rock, read one sample at a time as the water reaches it. */
class Rock {
  /** Work to dissolve a metre here, 1 to HARDEST; 0 is open air. Filled in by `at`. */
  readonly cost = new Uint8Array(COUNT)
  /** Which block between beds and cracks each read sample belongs to. */
  readonly block = new Int32Array(COUNT)
  /** The hill as it stands, and as it is once it has weathered. */
  readonly hill = new Float32Array(LAYER)
  readonly ground = new Float32Array(LAYER)
  private readonly known = new Uint8Array(COUNT)
  /** How much harder the rock is under what must stay as it is, a road or a pad, by four metre squares. */
  private readonly under = new Uint8Array(ACRES * ACRES)
  private readonly seed: number
  private readonly dipX: number
  private readonly dipZ: number
  /** How far this hill comes apart along its cracks, and along its beds, 0 to 1. */
  readonly crack: number
  readonly bed: number
  private readonly thick: number
  private readonly a: number[]
  private readonly b: number[]
  /** Where each crack of the two sets lies, how strong it is and how far it is felt, and how strong each bed is. */
  private readonly rows: Float64Array[]
  private readonly beds = new Float64Array(2 * ROWS + 1)
  private readonly doorway: number
  /** How soon a crack closes as it climbs, a metre: some hills split to the brow and most do not. */
  private readonly pinch: number
  /** World height of the first layer. */
  readonly level: number

  constructor(
    private readonly site: SpringSite, heightAt: (x: number, z: number) => number,
    private readonly x0: number, private readonly y0: number, private readonly z0: number, private readonly water: number,
    keep: (x: number, z: number) => number,
  ) {
    const { seed, inX, inZ } = site
    this.seed = seed
    this.level = y0
    for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) this.hill[iz * N + ix] = heightAt(x0 + ix, z0 + iz)
    for (let k = 0; k < this.under.length; k++) this.under[k] = Math.round(HARDEST * keep(x0 + k % ACRES * 4 + 2, z0 + Math.floor(k / ACRES) * 4 + 2))
    const one = this.one
    // Beds dip with the country they lie in, so neighbouring caves are cousins, not twins.
    this.dipX = 0.42 * perlin(site.x / 260, site.z / 260, 8191)
    this.dipZ = 0.42 * perlin(site.x / 260, site.z / 260, 8192)
    const rise = Math.max(0, heightAt(site.x + inX * 18, site.z + inZ * 18) - site.y) / 18
    // Steep faces stand because their beds are strong and fail along cracks; gentler ones fail along beds.
    this.crack = Math.min(1, Math.max(0.66, 0.72 + 0.25 * rise + 0.6 * (one(1) - 0.5)))
    this.bed = Math.min(1, Math.max(0.15, 0.6 + 1.1 * (one(2) - 0.5)))
    this.thick = 1.3 + 3 * one(3) * one(4) + 1.1 * one(5)
    // One set of cracks runs into the hill, turned aside by up to about 40 degrees; the other crosses it.
    const turn = 1.6 * (one(6) - 0.5), skew = 0.7 * (one(7) - 0.5)
    const set = (x: number, z: number, lean: number, gap: number) => { const l = Math.sqrt(x * x + z * z); return [x / l, z / l, lean, gap] }
    this.a = set(-inZ + inX * turn, inX + inZ * turn, 0.6 * (one(8) - 0.5), 3.5 + 6 * one(10))
    this.b = set(inX - inZ * skew, inZ + inX * skew, 0.8 * (one(9) - 0.5), 4 + 7 * one(11))
    this.doorway = 2.8 + 3.6 * one(12)
    this.pinch = 0.012 + 0.06 * one(42)
    this.rows = [[21, this.a[3]], [22, this.b[3]]].map(([stream, gap]) => {
      const row = new Float64Array(3 * (2 * ROWS + 1))
      for (let k = -ROWS, e = 0; k <= ROWS; k++, e += 3) {
        const strength = hash2(k, stream + 50, seed) / 4294967296
        row[e] = (k + 0.5 + 0.7 * (hash2(k, stream, seed) / 4294967296 - 0.5)) * gap
        row[e + 1] = 0.7 + 0.9 * strength
        row[e + 2] = strength > 0.3 ? 1 : 0.3
      }
      return row
    })
    for (let k = -ROWS; k <= ROWS; k++) this.beds[k + ROWS] = hash2(k, 77, seed) / 4294967296
    this.ground.set(this.hill)
  }

  /** The hill's own throw of the dice, 0 to 1. */
  one = (stream: number): number => hash2(this.site.seed, stream, 0x819) / 4294967296

  /** An offset on the ground, squared to this hill's cracks. */
  squared(x: number, z: number): [number, number] { return [x * this.a[0] + z * this.a[1], x * -this.a[1] + z * this.a[0]] }

  /** The nearest of an uneven row of cracks: how weak it is by how close, and which slab this is. */
  private slab = 0
  private cracked(q: number, gap: number, row: Float64Array): number {
    const i = Math.floor(q / gap)
    let weak = 0
    this.slab = i - 1
    for (let k = i - 1, e = (i - 1 + ROWS) * 3; k <= i + 1; k++, e += 3) {
      const at = row[e]
      if (q > at) this.slab = k
      const near = (1 - Math.abs(q - at) / row[e + 1]) * row[e + 2]
      if (near > weak) weak = near
    }
    return weak
  }

  /** How far a crack has opened the rock here, 0 to 1; set by `strength`. */
  private opened = 0
  private wide = 0
  /** What a metre of this rock costs by its beds alone. Leaves how open it is, and its place across the face, behind. */
  private strength(i: number): number {
    const { site, seed, crack, bed, thick, a, b } = this
    const column = i % LAYER, x = this.x0 + column % N, z = this.z0 + Math.floor(column / N), y = this.y0 + Math.floor(i / LAYER)
    const px = x - site.x, pz = z - site.z, py = y - site.y
    const wave = 0.8 * noise3(x / 9, y / 9, z / 9, seed)
    const q = (py + px * this.dipX + pz * this.dipZ + wave) / thick
    const layer = Math.floor(q), part = q - layer
    const strongBed = this.beds[layer + ROWS]
    const parting = Math.max(0, 1 - Math.min(part, 1 - part) * thick / 0.6)
    const weakA = this.cracked(px * a[0] + pz * a[1] + py * a[2] + wave, a[3], this.rows[0]), slabA = this.slab
    const weakB = this.cracked(px * b[0] + pz * b[1] + py * b[2] + wave, b[3], this.rows[1]), slabB = this.slab
    this.block[i] = hash2(hash2(layer, slabA, 5), slabB, 9) | 1
    // Cracks pinch shut as they climb, away from the water that opens them, so a fissure ends in a point.
    this.opened = Math.min(1, crack * Math.max(0, Math.max(weakA, 0.75 * weakB) - this.pinch * Math.max(0, py - 3)) * 1.15)
    this.wide = px * a[0] + pz * a[1]
    // A strong bed is a lintel: the hollow runs wide under it and stops.
    const lintel = strongBed > 0.55 ? 1.5 + 2.6 * (strongBed - 0.55) / 0.45 : 0.3 + 0.7 * strongBed / 0.55
    return 60 * (1 + bed * (lintel - 1)) * (1 - 0.6 * bed * parting) * (1 + (0.6 - 0.3 * bed) * noise3(x / 5.5, y / 4, z / 5.5, seed + 7))
  }

  /** What the weather pays for a metre from outside: the same beds and cracks, whatever the water's level. */
  worn(i: number): number {
    const c = this.strength(i) + this.under[(i % N >> 2) + (Math.floor(i / N) % N >> 2) * ACRES]
    return Math.max(6, Math.min(HARDEST, Math.round(c * (1 - 0.8 * this.opened) + 9 * this.opened)))
  }

  /** The weather has taken this sample. */
  take(i: number): void { this.known[i] = 1; this.cost[i] = 0 }

  /** Whether this sample is open air: over the hill, or taken by the weather. */
  air(i: number): boolean {
    return this.known[i] ? !this.cost[i] : this.ground[i % LAYER] - (this.y0 + Math.floor(i / LAYER)) <= 0
  }

  at(i: number): number {
    if (this.known[i]) return this.cost[i]
    this.known[i] = 1
    const { site, seed, crack, bed, water } = this
    const column = i % LAYER, x = this.x0 + column % N, z = this.z0 + Math.floor(column / N), y = this.y0 + Math.floor(i / LAYER)
    const cover = this.ground[column] - y
    if (cover <= 0) return 0
    let c = this.strength(i)
    const opened = this.opened, px = x - site.x, pz = z - site.z, py = y - site.y
    // Water works at its own level: a roof goes slowly except up a crack, and rock under the bed hardly at all.
    const up = y - water
    const reach = up > 1.5 ? 1 + (up - 1.5) * 0.13 : up < -1 ? 1 + (-1 - up) * 1.6 : 1
    c = c * reach * (1 - opened) + 7 * opened
    // A thin roof is a dry roof, so the hollow comes out to the day by its door: as far along the
    // beds, and as far up the cracks, as this hill lets go, and further wherever a crack leads.
    if (cover < 3.4) {
      const wide = this.wide / (0.7 + 1.5 * bed), high = py / (0.8 + 1.6 * crack), deep = px * site.inX + pz * site.inZ
      const out = Math.sqrt(wide * wide + high * high + deep * deep * 0.3) + 2.6 * noise3(x / 3.6, y / 3.1, z / 3.6, seed + 13)
      c *= 1 + (1 - cover / 3.4) * 7 * (1 - 0.75 * opened) * smoothstep(this.doorway, this.doorway + 2.5, out)
    }
    // Nothing is known beyond the block, so nothing may grow to its edge.
    const ix = column % N, iz = Math.floor(column / N), edge = Math.min(ix, iz, N - 1 - ix, N - 1 - iz)
    if (edge < 9) c += (9 - edge) * 24
    c += this.under[(ix >> 2) + (iz >> 2) * ACRES]
    return this.cost[i] = Math.max(3, Math.min(HARDEST, Math.round(c)))
  }
}

/**
 * Weather the hill in towards its spring, before any cave: where the ground stays wet the face
 * crumbles back, weakest rock first, so the slope folds into gullies along its cracks and stands in
 * ledges along its beds for some way round, and is untouched beyond. Returns how far each sample is
 * from being taken, metres, and lowers `rock.ground` to what is left standing.
 */
function weather(rock: Rock, site: SpringSite, x0: number, y0: number, z0: number, base: number): Float32Array {
  const { ground, one } = rock
  const spent = 1100 + 1100 * one(31), around = 15 + 9 * one(30)
  // Seepage follows the rock: far along strong beds, high up open cracks, and further to one hand
  // than the other, so no two worn faces share an outline either.
  const wide = 0.75 + 1.1 * one(38) * (0.4 + 0.6 * rock.bed), tall = 0.6 + 0.8 * one(39) * rock.crack
  const hand = 0.75 * (one(40) - 0.5) * 2, climb = 0.9 * (one(41) - 0.5)
  const time = new Int32Array(COUNT).fill(NEVER), left = new Float32Array(COUNT).fill(3)
  const queue = new TimeQueue(HARDEST * 17 + 2 + Math.ceil(spent))
  for (let c = 0; c < LAYER; c++) {
    const ix = c % N, iz = Math.floor(c / N), top = Math.min(M - 3, Math.ceil(ground[c] - y0) - 1)
    if (ix < 3 || iz < 3 || ix > N - 4 || iz > N - 4 || top <= base) continue
    const dx = x0 + ix - site.x, dz = z0 + iz - site.z
    const along = dx * site.inX + dz * site.inZ, side = -dx * site.inZ + dz * site.inX, up = ground[c] - site.y
    // Seepage spreads along the face and climbs it slowly; the stream keeps its own way out wet.
    const over = (side - climb * Math.max(0, up)) / (wide * (side > 0 ? 1 + hand : 1 - hand)), high = up / tall
    const wet = Math.sqrt(over * over + high * high * 0.8 + (along < 0 ? along * along * 0.35 : along * along * 0.15))
    const near = wet / around + 0.5 * perlin((x0 + ix) / 15, (z0 + iz) / 15, site.seed + 43) + 0.42 * perlin((x0 + ix) / 8, (z0 + iz) / 8, site.seed + 41) + 0.2 * perlin((x0 + ix) / 3.7, (z0 + iz) / 3.7, site.seed + 42)
    if (near >= 1) continue
    const i = top * LAYER + c, dry = 1 - Math.max(0, near), t = Math.round(spent * (1 - dry * dry))
    rock.worn(i)
    time[i] = t
    queue.add(i, t)
  }
  const cost = new Uint8Array(COUNT)
  for (let i = queue.take(spent); i >= 0; i = queue.take(spent)) {
    if (time[i] !== queue.time) continue
    const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
    if (ix < 3 || iz < 3 || ix > N - 4 || iz > N - 4 || iy > M - 4) continue
    for (const s of STEPS) {
      const j = i + s.at
      if (iy + s.dy <= base || ground[j % LAYER] <= y0 + iy + s.dy) continue
      const c = cost[j] || (cost[j] = rock.worn(j)), t = queue.time + (c * s.d >> 1)
      if (t < time[j]) { time[j] = t; queue.add(j, t) }
    }
  }
  for (let i = 0; i < COUNT; i++) if (time[i] !== NEVER) {
    left[i] = Math.max(-3, Math.min(3, (time[i] - spent) / (Math.max(20, cost[i] || 40) * 5)))
  }
  for (let c = 0; c < LAYER; c++) {
    let iy = Math.min(M - 1, Math.ceil(ground[c] - y0) - 1), taken = false
    for (; iy > base && time[iy * LAYER + c] <= spent; iy--) taken = true
    for (let k = base + 1; k < M; k++) if (time[k * LAYER + c] <= spent) rock.take(k * LAYER + c)
    if (taken) ground[c] = y0 + iy + 0.5
  }
  return left
}

/** Least cost from `from` to `to`, near the water's own level: its way through the hill. */
function wayThrough(rock: Rock, from: number, to: number, low: number, high: number): number[] {
  const best = new Int32Array(COUNT).fill(NEVER), back = new Int32Array(COUNT).fill(-1)
  const queue = new TimeQueue(HARDEST * 17 * 6 * 5 + 1)
  const doorX = from % N, doorZ = Math.floor(from / N) % N
  best[from] = 0
  queue.add(from, 0)
  for (let i = queue.take(NEVER); i >= 0; i = queue.take(NEVER)) {
    if (best[i] !== queue.time) continue
    if (i === to) break
    const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
    for (const s of STEPS) {
      const jx = ix + s.dx, jy = iy + s.dy, jz = iz + s.dz
      if (jx < 4 || jz < 4 || jy < low || jx > N - 5 || jz > N - 5 || jy > high) continue
      const j = i + s.at
      // Walked from the mouth inward, so a step down here is water made to climb.
      // It also keeps under the hill: seepage into a thin roof is lost to the day.
      const cover = rock.ground[jz * N + jx] - rock.level - jy, thin = cover < 6 && (jx - doorX) * (jx - doorX) + (jz - doorZ) * (jz - doorZ) > 49 ? 5 : 1
      const t = queue.time + Math.max(6, rock.at(j)) * s.d * thin * (s.dy < 0 ? 6 : s.dy > 0 ? 2 : 1)
      if (t < best[j]) { best[j] = t; back[j] = i; queue.add(j, t) }
    }
  }
  const way: number[] = []
  for (let i = to; i >= 0; i = back[i]) way.push(i)
  return way.reverse()
}

/** Blur a block of samples by one metre each way, in place. */
function soften(a: Float32Array, scratch: Float32Array): void {
  for (const step of [1, N, LAYER]) {
    scratch.set(a)
    for (let i = step; i < COUNT - step; i++) a[i] = scratch[i] * 0.5 + (scratch[i - step] + scratch[i + step]) * 0.25
  }
}

/** Metres from the surface at which rock counts as holding: half the thinnest neck. */
const NECK = 0.45

/** Give the roof its least thickness everywhere but at the brow of an opening. */
function thicken(field: Float32Array, ground: Float32Array, y0: number): void {
  const brow = new Uint8Array(LAYER)
  for (let c = 0; c < LAYER; c++) {
    const iy = Math.floor(ground[c] - y0)
    if (iy < 0 || iy >= M || field[iy * LAYER + c] >= 0) continue
    const ix = c % N, iz = Math.floor(c / N)
    for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      if (ix + dx >= 0 && iz + dz >= 0 && ix + dx < N && iz + dz < N) brow[c + dz * N + dx] = 1
    }
  }
  for (let c = 0; c < LAYER; c++) {
    if (brow[c]) continue
    const top = ground[c] - y0
    for (let iy = Math.max(0, Math.floor(top - ROOF) - 1); iy < Math.min(M, top + 1); iy++) {
      const least = Math.min(1.2, iy - (top - ROOF))
      if (field[iy * LAYER + c] < least) field[iy * LAYER + c] = least
    }
  }
}

/**
 * Nothing hangs in the air and nothing is hollow for no reason: rock that no longer reaches the
 * hill is taken away, and air the water never opened a way to is rock again. `deep` is a sample at
 * the foot of the block, under the most rock.
 */
function settle(field: Float32Array, ground: Float32Array, y0: number, pool: number, deep: number): void {
  const reached = new Uint8Array(COUNT), stack = new Int32Array(COUNT)
  const inHill = (i: number) => y0 + Math.floor(i / LAYER) < ground[i % LAYER]
  const flood = (start: number, mark: number, through: (i: number) => boolean) => {
    let held = 0
    reached[start] = mark
    stack[held++] = start
    while (held) {
      const i = stack[--held], ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
      for (let k = 0; k < 6; k++) {
        const j = k === 0 ? (ix ? i - 1 : -1) : k === 1 ? (ix < N - 1 ? i + 1 : -1) : k === 2 ? (iz ? i - N : -1)
          : k === 3 ? (iz < N - 1 ? i + N : -1) : k === 4 ? (iy ? i - LAYER : -1) : iy < M - 1 ? i + LAYER : -1
        if (j < 0 || reached[j] || !through(j)) continue
        reached[j] = mark
        stack[held++] = j
      }
    }
  }
  // Rock hangs on only by a neck thick enough to carry it.
  flood(deep, 1, i => field[i] >= NECK && inHill(i))
  for (let i = LAYER; i < COUNT - LAYER; i++) {
    if (reached[i] || field[i] < 0) continue
    for (const s of STEPS) if (reached[i + s.at] === 1) { reached[i] = 3; break }
  }
  flood(pool, 2, i => field[i] < 0)
  for (let i = 0; i < COUNT; i++) {
    if (reached[i]) continue
    if (field[i] < 0) field[i] = 0.6
    else if (inHill(i)) field[i] = -0.6
  }
}

/** The least hillside an opening may take, square metres: a smaller one reads as a fault in the ground. */
const LEAST_OPENING = 26

/**
 * Close every place the hollow breaks the hillside by less than `LEAST_OPENING`, measured on the
 * slope: a tall door in a cliff covers hardly any map. The door the water leaves by always stays.
 */
function sealPinholes(field: Float32Array, ground: Float32Array, y0: number, way: readonly number[]): void {
  const kept = new Uint8Array(LAYER)
  for (const i of way) kept[i % LAYER] = 1
  const open = (c: number): boolean => {
    const iy = Math.floor(ground[c] - y0)
    return iy >= 0 && iy < M && (field[iy * LAYER + c] < 0 || (iy > 0 && field[(iy - 1) * LAYER + c] < 0))
  }
  const seen = new Uint8Array(LAYER)
  for (let start = 0; start < LAYER; start++) {
    if (seen[start] || !open(start)) continue
    const patch = [start]
    let area = 0, door = false
    seen[start] = 1
    for (let k = 0; k < patch.length; k++) {
      const c = patch[k], ix = c % N, iz = Math.floor(c / N)
      const gx = ground[iz * N + Math.min(N - 1, ix + 1)] - ground[iz * N + Math.max(0, ix - 1)]
      const gz = ground[Math.min(N - 1, iz + 1) * N + ix] - ground[Math.max(0, iz - 1) * N + ix]
      area += Math.sqrt(1 + (gx * gx + gz * gz) / 4)
      if (kept[c]) door = true
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const j = c + dz * N + dx
        if (ix + dx < 0 || iz + dz < 0 || ix + dx >= N || iz + dz >= N || seen[j] || !open(j)) continue
        seen[j] = 1
        patch.push(j)
      }
    }
    if (door || area >= LEAST_OPENING) continue
    for (const c of patch) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const j = c + dz * N + dx
      if (j < 0 || j >= LAYER) continue
      // A roof two metres thick, thinning into the rock under it.
      for (let iy = Math.max(0, Math.floor(ground[j] - y0) - 3); iy < M; iy++) {
        const under = ground[j] - y0 - iy, least = Math.min(1.5, 3 - under)
        if (field[iy * LAYER + j] < least) field[iy * LAYER + j] = least
      }
    }
  }
}

/**
 * Solve the cave at `site`. Undefined where the hill is too low to hold one: that spring rises in
 * the open. `heightAt` is the ground before any cave opens it, and `keep` is `SpringHead.keep`.
 */
export function solveSpring(
  site: SpringSite, heightAt: (x: number, z: number) => number, keep: (x: number, z: number) => number = () => 0,
): SolvedCave | undefined {
  const { inX, inZ, seed } = site
  const water = site.y - 0.35
  // A spur the day shows through on the far side is no roof for a pool.
  let backed = 0, asked = 0
  for (let along = 8; along <= 36; along += 4) for (let side = -16; side <= 16; side += 4, asked++) {
    if (heightAt(site.x + inX * along - inZ * side, site.z + inZ * along + inX * side) - water > 3.5 + 0.12 * along) backed++
  }
  if (backed < asked * 0.86) return undefined
  const x0 = Math.round(site.x + inX * 15) - N / 2, z0 = Math.round(site.z + inZ * 15) - N / 2, y0 = Math.floor(water) - 6
  const rock = new Rock(site, heightAt, x0, y0, z0, water, keep)
  const { cost, ground, one } = rock
  // How deep the water stands over the lip: a sill of strong rock drowns its own door.
  const lip = water - 0.3 - 0.6 * one(13) * one(14)
  const base = Math.round(lip - y0)
  const before = rock.hill
  const face = weather(rock, site, x0, y0, z0, base)
  const insideOf = (c: number) => (x0 + c % N - site.x) * inX + (z0 + Math.floor(c / N) - site.z) * inZ

  // The water comes in under the deepest cover within reach, a little above the pool or well above it.
  let feed = -1, most = 0
  for (let iz = 6; iz < N - 6; iz++) for (let ix = 6; ix < N - 6; ix++) {
    const c = iz * N + ix, along = insideOf(c)
    const side = Math.abs((x0 + ix - site.x) * -inZ + (z0 + iz - site.z) * inX)
    if (along < 20 || along > 40 || side > 18) continue
    const cover = ground[c] - water
    const score = Math.min(cover, 24) + 9 * perlin((x0 + ix) / 7, (z0 + iz) / 7, seed) - side * 0.2
    if (cover > 7 && score > most) { most = score; feed = c }
  }
  if (feed < 0) return undefined
  const door = (base + 1) * LAYER + Math.round(site.z - z0) * N + Math.round(site.x - x0)
  const way = wayThrough(rock, door, (base + 2 + hash2(seed, 31, 5) % 7) * LAYER + feed, base, base + 9)
  if (way.length < 8) return undefined

  // The pool gathers where the way crosses the weakest rock, deep enough in to be under the hill.
  let poolStep = -1, weakest = Infinity
  for (let k = 0; k < way.length; k++) {
    const c = way[k] % LAYER, along = insideOf(c)
    if (along < 9 || along > 27 || ground[c] - water < 5.5) continue
    let sum = 0
    for (let dz = -4; dz <= 4; dz += 2) for (let dx = -4; dx <= 4; dx += 2) sum += rock.at((base + 2) * LAYER + c + dz * N + dx) || HARDEST
    if (sum < weakest) { weakest = sum; poolStep = k }
  }
  if (poolStep < 0) return undefined

  // Room for a buggy along the way as far as the pool. Rock there goes first; it is not given a shape.
  const lane = new Uint8Array(COUNT)
  const clearing = (c: number, radius: number, high: number) => {
    for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dz * dz > radius * radius + 1) continue
      for (let iy = base; iy <= base + high; iy++) lane[iy * LAYER + c + dz * N + dx] = 1
    }
  }
  for (let k = 0; k <= poolStep; k++) clearing(way[k] % LAYER, LANE, 3)
  clearing(way[poolStep] % LAYER, TURN, 3)

  // Dissolve outward from the water's way. Beyond the pool it is young, so it stays a crack.
  const time = new Int32Array(COUNT).fill(NEVER)
  const queue = new TimeQueue(HARDEST * 17 + 2)
  const age = Math.round(620 + 1000 * one(15) * (0.35 + 0.65 * one(16))), young = 0.95 * one(23)
  for (const [k, i] of way.entries()) {
    const late = Math.max(0, k - poolStep) / Math.max(1, way.length - 1 - poolStep)
    // Water stands longest in the pool. The way out may be as old, or no more than a passage.
    const passage = young * smoothstep(0, 0.45, 1 - k / Math.max(1, poolStep)) * smoothstep(0, 0.3, k / Math.max(1, poolStep))
    time[i] = Math.round(age * Math.max(passage, Math.min(0.85, late * 2)))
    queue.add(i, time[i])
  }
  const spread = (until: number): void => {
    for (let i = queue.take(until); i >= 0; i = queue.take(until)) {
      if (time[i] !== queue.time) continue
      const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
      if (ix < 3 || iz < 3 || iy < 2 || ix > N - 4 || iz > N - 4 || iy > M - 4) continue
      for (const s of STEPS) {
        const j = i + s.at, c = rock.at(j)
        if (!c) continue
        const t = queue.time + ((lane[j] ? Math.max(3, c >> 3) : c) * s.d >> 1)
        if (t < time[j]) { time[j] = t; queue.add(j, t) }
      }
    }
  }
  let grown = age
  spread(grown)
  const waiting: number[] = []
  for (let i = 0; i < COUNT; i++) if (lane[i] && rock.at(i)) waiting.push(i)
  // A tight spot is given a little longer. What is still tight then is cleared below, not waited for,
  // or the rest of the hill would be gone before one hard bed was.
  for (let k = 0; k < 3 && waiting.some(i => time[i] > grown); k++) spread(grown += 100)

  // Roofs come down. A block the water has undermined falls whole, back to the beds and cracks round it.
  let bx0 = N, bx1 = 0, bz0 = N, bz1 = 0, by1 = 0
  for (let i = 0; i < COUNT; i++) if (time[i] <= grown) {
    const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
    bx0 = Math.min(bx0, ix); bx1 = Math.max(bx1, ix); bz0 = Math.min(bz0, iz); bz1 = Math.max(bz1, iz); by1 = Math.max(by1, iy)
  }
  bx0 = Math.max(2, bx0 - 3); bz0 = Math.max(2, bz0 - 3); bx1 = Math.min(N - 3, bx1 + 3); bz1 = Math.min(N - 3, bz1 + 3); by1 = Math.min(M - 4, by1 + 4)
  const tally = new Map<number, [size: number, gone: number]>()
  // Neighbours mostly share a block, so the last one looked up is kept to hand.
  let lastBlock = 0, last: [size: number, gone: number] = [0, 0]
  const tallied = (block: number): [size: number, gone: number] => {
    if (block === lastBlock) return last
    let t = tally.get(block)
    if (!t) tally.set(block, t = [0, 0])
    lastBlock = block
    return last = t
  }
  const eachUpper = (visit: (i: number) => void) => {
    for (let iy = base + 2; iy <= by1; iy++) for (let iz = bz0; iz <= bz1; iz++) for (let ix = bx0; ix <= bx1; ix++) {
      const i = (iy * N + iz) * N + ix
      if (rock.at(i)) visit(i)
    }
  }
  eachUpper(i => {
    const t = tallied(rock.block[i])
    t[0]++
    if (time[i] <= grown) t[1]++
  })
  // A block at the face has nothing in front of it, so it goes sooner.
  const holds = 0.3 + 0.35 * one(17), loose = holds * (0.12 + 0.5 * one(24))
  const fallen: number[] = []
  eachUpper(i => {
    if (time[i] <= grown) return
    const [size, gone] = tallied(rock.block[i])
    if (gone / size < loose || (gone / size < holds && insideOf(i % LAYER) >= 5)) return
    const column = i % LAYER, cover = ground[column] - y0 - Math.floor(i / LAYER)
    if (cover < 1.6 && insideOf(column) > 6) return
    time[i] = grown - 60
    fallen.push(i)
  })

  // From rock-time to metres of rock, so the wall lies where the time ran out and is smooth there.
  const field = new Float32Array(COUNT).fill(3)
  for (let i = 0; i < COUNT; i++) if (cost[i] && time[i] !== NEVER) {
    field[i] = Math.max(-3, Math.min(3, (time[i] - grown) / (Math.max(20, cost[i]) * 5)))
  }
  // Open air counts as air by the mouth and as rock elsewhere, so the blur neither seals nor frays it.
  for (let iy = 1; iy < M - 1; iy++) for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
    const i = (iy * N + iz) * N + ix
    if (!rock.air(i)) continue
    let near = 3
    // The hollow lies inside the box, so nothing further off can be near it.
    if (ix >= bx0 - 2 && ix <= bx1 + 2 && iz >= bz0 - 2 && iz <= bz1 + 2 && iy <= by1 + 2) {
      for (const s of STEPS) { const j = i + s.at; if (cost[j] && field[j] < near) near = field[j] }
    }
    field[i] = near < 0 ? near : 1.5
  }
  soften(field, new Float32Array(COUNT))

  sealPinholes(field, ground, y0, way)
  thicken(field, ground, y0)
  // The worn face and the hollow become one rock, and the edge between them is worn too.
  let wornFrom = COUNT, wornTo = 0
  for (let i = 0; i < COUNT; i++) if (face[i] < 3) { if (i < wornFrom) wornFrom = i; wornTo = i }
  for (let i = Math.max(LAYER, wornFrom - 2 * LAYER); i < Math.min(COUNT - LAYER, wornTo + 2 * LAYER); i++) {
    if (before[i % LAYER] > y0 + Math.floor(i / LAYER) || face[i] < 3) continue
    // Only the air within a step of the hillside can touch what was worn from it.
    const column = i % LAYER, up = y0 + Math.floor(i / LAYER) - 1
    if (before[column] <= up && before[column - 1] <= up && before[column + 1] <= up && before[column - N] <= up && before[column + N] <= up
      && before[column - N - 1] <= up && before[column - N + 1] <= up && before[column + N - 1] <= up && before[column + N + 1] <= up) continue
    let near = 3
    // Only what was rock before the weather came counts, or the open air would pass it on.
    for (const s of STEPS) { const j = i + s.at; if (j >= 0 && j < COUNT && face[j] < near && before[j % LAYER] > y0 + Math.floor(j / LAYER)) near = face[j] }
    if (near < 0) face[i] = near
  }
  soften(face, new Float32Array(COUNT))
  for (let i = 0; i < COUNT; i++) field[i] = smoothMin(field[i], face[i], 1.6)

  // Water cuts under any ledge it laps at. What is left is a wall or a floor, never a step at bumper height.
  for (let c = 0; c < LAYER; c++) {
    const lap = (base + 1) * LAYER + c, over = Math.min(field[lap + LAYER], field[lap + 2 * LAYER])
    if (over < 0 && field[lap] >= 0 && insideOf(c) > -1) field[lap] = over
  }
  // How far each column of the hollow is from its walls, and from the water's way out of it.
  const depth = new Float32Array(LAYER)
  for (let round = 1; round <= 9; round++) {
    let any = false
    for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
      const c = iz * N + ix
      if (depth[c] !== round - 1 || !(field[(base + 1) * LAYER + c] < 0)) continue
      if (round === 1 || (depth[c - 1] >= round - 1 && depth[c + 1] >= round - 1 && depth[c - N] >= round - 1 && depth[c + N] >= round - 1)) { depth[c] = round; any = true }
    }
    if (!any) break
  }
  const run = new Float32Array(LAYER).fill(99)
  for (let k = 0; k <= poolStep; k++) {
    const c = way[k] % LAYER, cx = c % N, cz = Math.floor(c / N)
    for (let dz = -7; dz <= 7; dz++) for (let dx = -7; dx <= 7; dx++) {
      if (cx + dx < 0 || cz + dz < 0 || cx + dx >= N || cz + dz >= N) continue
      const d = Math.sqrt(dx * dx + dz * dz), j = c + dz * N + dx
      if (d < run[j]) run[j] = d
    }
  }
  // Room to turn over the pool: the same clear berth, wider there, its edge as uneven as the rock.
  const berth = run.slice()
  {
    const c = way[poolStep] % LAYER, cx = c % N, cz = Math.floor(c / N)
    for (let dz = -8; dz <= 8; dz++) for (let dx = -8; dx <= 8; dx++) {
      if (cx + dx < 0 || cz + dz < 0 || cx + dx >= N || cz + dz >= N) continue
      const j = c + dz * N + dx, x = x0 + cx + dx, z = z0 + cz + dz
      const d = Math.max(0, Math.sqrt(dx * dx + dz * dz) - (TURN + 0.6 - BERTH) - 1.1 * perlin(x / 3.4, z / 3.4, seed + 29))
      if (d < berth[j]) berth[j] = d
    }
  }
  // The water stands where the hollow is widest and low; silt lies against the walls. How much of
  // the floor is left dry is the hill's own.
  const dry = one(25) < 0.25 ? 0 : 2 + 4 * one(26)
  const px = x0 + way[poolStep] % N, pz = z0 + Math.floor(way[poolStep] % LAYER / N)
  const low = new Float32Array(LAYER).fill(-99)
  const levels: number[] = []
  for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
    const c = iz * N + ix
    if (!depth[c]) continue
    const away = Math.sqrt((x0 + ix - px) * (x0 + ix - px) + (z0 + iz - pz) * (z0 + iz - pz))
    low[c] = Math.min(depth[c], 6) + 1.6 * perlin((x0 + ix) / 6, (z0 + iz) / 6, seed + 3) - 0.16 * away - dry * smoothstep(10, 2, insideOf(c))
    if (insideOf(c) > 5) levels.push(low[c])
  }
  if (levels.length < 60) return undefined
  levels.sort((p, q) => q - p)
  const shore = levels[Math.max(50, Math.floor(levels.length * (0.55 + 0.35 * one(18))))] ?? levels[levels.length - 1]
  const silted = 0.7 + 1.1 * one(20), rise = 0.16 + 0.2 * one(27), basin = 1.9 + 1.6 * one(19), stream = 1 + 1.2 * one(21)
  let poolAt = -1, deepest = Infinity
  const floors = new Float32Array(LAYER)
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const c = iz * N + ix, inside = insideOf(c), over = low[c] - shore
    let f = over > 0 ? water - Math.min(basin, CLIMB * over) : water + silted * Math.min(1, -over / 2.6)
    // The stream keeps its own bed from the pool to the door, and its banks rise from it.
    const bank = water - (water - lip) * (1 - Math.min(1, run[c] / stream) * 0.35) + Math.max(0, run[c] - stream) * 0.4
    if (bank < f) f = bank
    // In front the ground rises away from the stream on both sides, unevenly: a small valley, not a shelf.
    if (ground[c] - f < 2.2 || inside < 3) {
      const side = (x0 + ix - site.x) * -inZ + (z0 + iz - site.z) * inX
      const off = Math.min(run[c], Math.sqrt(side * side + Math.max(0, inside) * Math.max(0, inside)))
      const valley = water + Math.min(4.5, Math.max(-0.1, (off - 2.4) * rise + 0.9 * perlin((x0 + ix) / 5, (z0 + iz) / 5, seed + 61) * Math.min(1, off / 5)))
      if (valley > f && off > 2.4) f = valley
    }
    floors[c] = f
    if (inside > 5 && depth[c] > 1 && berth[c] < BERTH - 1 && f < deepest) { deepest = f; poolAt = c }
  }
  if (poolAt < 0) return undefined
  // Silt lies no steeper than a truck can climb wherever one may stand: high places slump and low
  // ones fill until it does, so there is no crest to hang on and no wall of mud behind a bumper.
  const lies = (c: number) => depth[c] > 0 && berth[c] < BERTH + 4 && insideOf(c) > -1
  const cut = floors.slice(), fill = floors.slice()
  for (let round = 0; round < 4; round++) for (let k = LAYER - 1; k >= 0; k--) {
    const c = round & 1 ? LAYER - 1 - k : k
    if (!lies(c)) continue
    for (const [step, d] of PLAIN_STEPS) {
      const j = c + step
      if (!lies(j)) continue
      if (cut[j] + d < cut[c]) cut[c] = cut[j] + d
      if (fill[j] - d > fill[c]) fill[c] = fill[j] - d
    }
  }
  for (let c = 0; c < LAYER; c++) if (lies(c)) {
    const f = cut[c] * 0.8 + fill[c] * 0.2
    floors[c] = insideOf(c) < 3 ? Math.max(f, lip - 0.05) : f
  }

  // What came down lies where it fell, squared to the cracks that let it go, clear of the way in.
  const rubble: number[][] = []
  const count = Math.min(14, Math.floor(fallen.length / 55) + Math.floor(3 * one(22)))
  for (let k = 0, tries = 0; k < count && tries < count * 6 && fallen.length; tries++) {
    const c = fallen[hash2(seed, 400 + tries, 3) % fallen.length] % LAYER
    const size = 0.8 + 1.5 * (hash2(seed, 500 + tries, 3) / 4294967296)
    if (berth[c] < BERTH + size * 0.8 || insideOf(c) < 1 || !depth[c]) continue
    rubble.push([x0 + c % N, floors[c] + size * 0.25, z0 + Math.floor(c / N), size, size * (0.5 + 0.5 * (hash2(seed, 600 + tries, 3) / 4294967296)), size * (0.6 + 0.7 * (hash2(seed, 700 + tries, 3) / 4294967296)), 0.7 * (hash2(seed, 800 + tries, 3) / 4294967296 - 0.5)])
    k++
  }
  for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
    const c = iz * N + ix
    // Outside the door the ground is the hill's own, and only the stream cuts it.
    if (insideOf(c) < -1.5) floors[c] = Math.max(floors[c], lip)
    for (let iy = 0; iy < M; iy++) {
      const i = iy * LAYER + c, r = Math.min(3, Math.max(-3, floors[c] - (y0 + iy)))
      // Under the water the floor is where it was laid; over it the walls stand as they were dissolved.
      if (r > field[i] || (depth[c] > 0 && y0 + iy < water + 0.5)) field[i] = r
      if (berth[c] < BERTH + 1) {
        const lane = Math.max(berth[c] - BERTH, y0 + iy - floors[c] - HEADROOM, floors[c] - y0 - iy)
        if (lane < field[i]) field[i] = lane
      }
    }
  }
  for (const [bx, by, bz, hx, hy, hz, tilt] of rubble) {
    const reach = Math.ceil(Math.max(hx, hy, hz) * 1.6) + 1
    for (let iy = Math.max(0, Math.floor(by - y0) - reach); iy <= Math.min(M - 1, Math.floor(by - y0) + reach); iy++) {
      for (let iz = Math.max(0, Math.floor(bz - z0) - reach); iz <= Math.min(N - 1, Math.floor(bz - z0) + reach); iz++) {
        for (let ix = Math.max(0, Math.floor(bx - x0) - reach); ix <= Math.min(N - 1, Math.floor(bx - x0) + reach); ix++) {
          const [u, v] = rock.squared(x0 + ix - bx, z0 + iz - bz), w = y0 + iy - by + u * tilt
          const qx = Math.abs(u) - hx, qy = Math.abs(w) - hy, qz = Math.abs(v) - hz
          const ox = Math.max(0, qx), oy = Math.max(0, qy), oz = Math.max(0, qz)
          const r = 0.25 - Math.sqrt(ox * ox + oy * oy + oz * oz) - Math.min(0, Math.max(qx, qy, qz))
          const i = (iy * N + iz) * N + ix
          if (r > field[i]) field[i] = Math.min(3, r)
        }
      }
    }
  }
  settle(field, before, y0, (base + 2) * LAYER + way[poolStep] % LAYER, way[way.length - 1] % LAYER)
  const at = way[way.length - 1]
  return {
    ...pack(field, x0, y0, z0), water, lip, mouth: mouthOf(field, before, site, x0, y0, z0, water),
    pool: { x: x0 + poolAt % N, z: z0 + Math.floor(poolAt / N) },
    feeder: { x: x0 + at % N, y: y0 + Math.floor(at / LAYER), z: z0 + Math.floor(at / N) % N },
    grown, crack: rock.crack, bed: rock.bed, fallen: fallen.length, rubble: rubble.length,
  }
}

/**
 * The mouth as a driver sees it, looking straight in: where the hillside gives way to air with rock
 * over it. `character` is how unlike a plain arch it is: its brow, metre by metre across, against the
 * half ellipse of the same width and height, as a share of that height. Flat ledges, clefts and
 * stepped brows all score high; a hole punched in a smooth slope scores near nothing.
 */
function mouthOf(field: Float32Array, before: Float32Array, site: SpringSite, x0: number, y0: number, z0: number, water: number): SolvedCave['mouth'] {
  const { inX, inZ } = site, ACROSS = 61, low = Math.ceil(water - y0) + 1
  const brow = new Float32Array(ACROSS), deep = new Float32Array(ACROSS)
  for (let k = 0; k < ACROSS; k++) for (let iy = low; iy < M - 1; iy++) {
    const side = k - (ACROSS - 1) / 2
    for (let along = -14; along < 40; along += 0.7) {
      const ix = Math.round(site.x + inX * along - inZ * side - x0), iz = Math.round(site.z + inZ * along + inX * side - z0)
      if (ix < 0 || iz < 0 || ix >= N || iz >= N || before[iz * N + ix] <= y0 + iy) continue
      const c = iz * N + ix
      if (field[iy * LAYER + c] >= 0) break
      let roofed = false
      for (let up = iy + 1; up < M && y0 + up < before[c] && !roofed; up++) roofed = field[up * LAYER + c] >= 0
      if (!roofed) continue
      if (y0 + iy + 0.5 - water > brow[k]) { brow[k] = y0 + iy + 0.5 - water; deep[k] = along }
      break
    }
  }
  // Side windows are their own thing: the mouth is the run of columns with the most opening in it.
  let from = 0, to = -1, most = 0
  for (let a = 0; a < ACROSS; a++) {
    if (!(brow[a] > 1)) continue
    let b = a, area = 0
    for (; b < ACROSS && brow[b] > 1; b++) area += brow[b]
    if (area > most) { most = area; from = a; to = b - 1 }
    a = b
  }
  if (to < from) return { x: site.x, z: site.z, half: 0, height: 0, character: 0 }
  let high = 0, off = 0, along = 0
  for (let k = from; k <= to; k++) { high = Math.max(high, brow[k]); along += deep[k] }
  const mid = (from + to) / 2, half = (to - from + 1) / 2, side = mid - (ACROSS - 1) / 2
  along /= to - from + 1
  for (let k = from; k <= to; k++) {
    const u = (k - mid) / half
    off += Math.abs(brow[k] / high - Math.sqrt(Math.max(0, 1 - u * u)))
  }
  return { x: site.x + inX * along - inZ * side, z: site.z + inZ * along + inX * side, half, height: high, character: off / (to - from + 1) }
}

/** Keep the samples round the hollow, and measure the map round it. */
function pack(field: Float32Array, x0: number, y0: number, z0: number): Pick<SolvedCave, 'x' | 'y' | 'z' | 'nx' | 'ny' | 'nz' | 'rock' | 'plan' | 'top'> {
  let ax = N, bx = 0, ay = M, by = 0, az = N, bz = 0, top = 0
  for (let i = 0; i < COUNT; i++) if (field[i] < 0) {
    const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
    if (ix < ax) ax = ix
    if (ix > bx) bx = ix
    if (iy < ay) ay = iy
    if (iy > by) by = iy
    if (iz < az) az = iz
    if (iz > bz) bz = iz
    if (iy > top) top = iy
  }
  // Rock is known to 3 metres from the hollow; past that it is simply rock.
  ax = Math.max(0, ax - 4); ay = Math.max(0, ay - 4); az = Math.max(0, az - 4)
  bx = Math.min(N - 1, bx + 4); by = Math.min(M - 1, by + 4); bz = Math.min(N - 1, bz + 4)
  const nx = bx - ax + 1, ny = by - ay + 1, nz = bz - az + 1
  const rock = new Int16Array(nx * ny * nz)
  const px = nx + 2 * ROUND, pz = nz + 2 * ROUND
  const hollow = new Uint8Array(px * pz)
  for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const v = field[((iy + ay) * N + iz + az) * N + ix + ax]
    rock[(iy * nz + iz) * nx + ix] = Math.round(v * FINE)
    if (v < 0) hollow[(iz + ROUND) * px + ix + ROUND] = 1
  }
  // Squared distance to the nearest column of the other sort, one axis and then the other.
  const plan = new Int16Array(px * pz)
  const toward = (sort: number): Float64Array => {
    const far = 1e6, along = new Float64Array(px * pz).fill(far), out = new Float64Array(px * pz)
    for (let iz = 0; iz < pz; iz++) {
      for (let ix = 0, d = far; ix < px; ix++) { d = hollow[iz * px + ix] === sort ? 0 : d + 1; along[iz * px + ix] = d }
      for (let ix = px - 1, d = far; ix >= 0; ix--) { d = hollow[iz * px + ix] === sort ? 0 : d + 1; if (d < along[iz * px + ix]) along[iz * px + ix] = d }
    }
    for (let ix = 0; ix < px; ix++) for (let iz = 0; iz < pz; iz++) {
      let least = far * far
      for (let jz = 0; jz < pz; jz++) {
        const away = (jz - iz) * (jz - iz)
        if (away >= least) continue
        const d = along[jz * px + ix] * along[jz * px + ix] + away
        if (d < least) least = d
      }
      out[iz * px + ix] = least
    }
    return out
  }
  const outside = toward(1), inside = toward(0)
  for (let i = 0; i < plan.length; i++) {
    const d = hollow[i] ? 0.5 - Math.sqrt(inside[i]) : Math.sqrt(outside[i]) - 0.5
    plan[i] = Math.round(Math.max(-60, Math.min(60, d)) * PLAN)
  }
  return { x: x0 + ax, y: y0 + ay, z: z0 + az, nx, ny, nz, rock, plan, top: y0 + top + 1 }
}

/** The solved rock at a world position: positive in rock, negative in air, 3 beyond the block. */
export function solvedRockAt(c: SolvedCave, x: number, y: number, z: number): number {
  const { nx, ny, nz, rock: f } = c
  const gx = x - c.x, gy = y - c.y, gz = z - c.z
  if (!(gx >= 0 && gy >= 0 && gz >= 0 && gx < nx - 1 && gy < ny - 1 && gz < nz - 1)) return 3
  const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz)
  const fx = gx - ix, fy = gy - iy, fz = gz - iz, i = (iy * nz + iz) * nx + ix, up = nx * nz
  const near = f[i] + (f[i + 1] - f[i]) * fx, far = f[i + nx] + (f[i + nx + 1] - f[i + nx]) * fx
  const j = i + up
  const nearUp = f[j] + (f[j + 1] - f[j]) * fx, farUp = f[j + nx] + (f[j + nx + 1] - f[j + nx]) * fx
  const low = near + (far - near) * fz, high = nearUp + (farUp - nearUp) * fz
  return (low + (high - low) * fy) / FINE
}

/** Distance on the map to the hollow's edge, metres, negative over it. */
export function solvedPlanAt(c: SolvedCave, x: number, z: number): number {
  const px = c.nx + 2 * ROUND, pz = c.nz + 2 * ROUND, f = c.plan
  const gx = x - c.x + ROUND, gz = z - c.z + ROUND
  const kx = Math.max(0, Math.min(px - 1.001, gx)), kz = Math.max(0, Math.min(pz - 1.001, gz))
  const ix = Math.floor(kx), iz = Math.floor(kz), fx = kx - ix, fz = kz - iz, i = iz * px + ix
  const near = f[i] + (f[i + 1] - f[i]) * fx, far = f[i + px] + (f[i + px + 1] - f[i + px]) * fx
  const d = (near + (far - near) * fz) / PLAN
  return kx === gx && kz === gz ? d : d + Math.sqrt((gx - kx) * (gx - kx) + (gz - kz) * (gz - kz))
}

/** The cave's floor under a map position: the highest rock that has air over it at or below `from`. */
export function solvedFloorAt(c: SolvedCave, x: number, z: number, from: number): number | undefined {
  let y = Math.min(from, c.y + c.ny - 1.01), above = solvedRockAt(c, x, y, z)
  if (!(above < 0)) return undefined
  while (y > c.y) {
    const next = Math.max(c.y, y - 0.5), v = solvedRockAt(c, x, next, z)
    if (v >= 0) return next + (y - next) * v / (v - above)
    y = next; above = v
  }
  return undefined
}

/** The seed of a river's cave. */
export const springSeed = (world: number, river: number): number => subSeed(world, 1900 + river)

/** A mouth nearer a plain arch than this is not worth having if the hill offers another place. */
export const PLAIN = 0.15

/**
 * Places along a river's first reach whose hill can hold a cave, best first and well apart: where
 * the most rock stands close behind, and the ground before the door is not a cliff. Empty where the
 * hill never rises enough. `at` is the index of the river's point there.
 */
export function springSites(
  points: readonly { x: number; z: number }[], heightAt: (x: number, z: number) => number, seed: number,
  clear: (x: number, z: number) => boolean = () => true, within = 150,
): (SpringSite & { at: number })[] {
  const found: { site: SpringSite & { at: number }; score: number }[] = []
  for (let i = 0, run = 0; i < points.length && run < within; i++) {
    const p = points[i]
    if (i) run += Math.sqrt((p.x - points[i - 1].x) ** 2 + (p.z - points[i - 1].z) ** 2)
    const y = heightAt(p.x, p.z)
    let gx = 0, gz = 0
    for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) {
      if (dx * dx + dz * dz > 17) continue
      const h = heightAt(p.x + dx * 4, p.z + dz * 4)
      gx += dx * h; gz += dz * h
    }
    const l = Math.sqrt(gx * gx + gz * gz)
    if (!(l > 0)) continue
    const inX = gx / l, inZ = gz / l
    const px = (d: number, side: number) => p.x + inX * d - inZ * side, pz = (d: number, side: number) => p.z + inZ * d + inX * side
    const over = (d: number, side: number) => heightAt(px(d, side), pz(d, side)) - y
    const near = Math.min(over(11, 0), over(13, 7), over(13, -7)), far = Math.min(over(24, 0), over(24, 9), over(24, -9))
    if (near < 4.6 || far < 8 || over(-8, 0) > 1) continue
    if (![[0, 0], [12, 8], [12, -8], [24, 0], [26, 14], [26, -14], [38, 0]].every(([d, side]) => clear(px(d, side), pz(d, side)))) continue
    // Broken ground makes the better cave: count how the face turns and steps across its width.
    const rough = Math.abs(over(6, 6) - 2 * over(6, 0) + over(6, -6)) + Math.abs(over(12, 0) - 2 * over(6, 0))
    const drop = Math.max(0, -over(-8, 0) - 3.2)
    found.push({ site: { x: p.x, z: p.z, y, inX, inZ, seed, at: i }, score: Math.min(near, 11) + 0.6 * Math.min(far, 20) + Math.min(5, rough) - run * 0.02 - 2.5 * drop })
  }
  found.sort((a, b) => b.score - a.score || a.site.at - b.site.at)
  const kept: (SpringSite & { at: number })[] = []
  for (const { site } of found) {
    if (kept.length < 4 && kept.every(k => (k.x - site.x) ** 2 + (k.z - site.z) ** 2 > 14 * 14)) kept.push(site)
  }
  return kept
}

/**
 * Shape the hill at each of `sites` and solve its cave, until one has a mouth of its own; failing
 * that, the least plain of them. `shape` is `shapeHead` with the world's grid and what to keep.
 */
export function openSpring<T extends SpringSite>(sites: readonly T[], shape: (site: T) => SpringHead<T>): { head: SpringHead<T>; cave: SolvedCave } | undefined {
  let best: { head: SpringHead<T>; cave: SolvedCave } | undefined
  for (const site of sites) {
    const head = shape(site), cave = solveSpring(head.site, head.heightAt, head.keep)
    if (!cave) continue
    if (!best || cave.mouth.character > best.cave.mouth.character) best = { head, cave }
    if (best.cave.mouth.character >= PLAIN) break
  }
  return best
}
