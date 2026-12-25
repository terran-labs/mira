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

/** The same steps as offsets and lengths alone, for the loops that visit every sample. */
const NEAR = Int32Array.from(STEPS, s => s.at), LONG = Int32Array.from(STEPS, s => s.d)

/** Steps to the 8 neighbours on the map, and how far a floor may climb over each. */
const PLAIN_STEPS: [number, number][] = [[1, CLIMB], [-1, CLIMB], [N, CLIMB], [-N, CLIMB], [N + 1, CLIMB * 1.414], [N - 1, CLIMB * 1.414], [1 - N, CLIMB * 1.414], [-1 - N, CLIMB * 1.414]]

/**
 * The working memory of a solve, about nine megabytes. A world solves several caves and each once
 * asked for all of it afresh, which a phone spent as long clearing away as solving. What a name
 * stands for is only its first use: `time` serves the weather, the way through and the hollow in turn.
 */
interface Bench {
  cost: Uint8Array; known: Uint8Array; block: Int32Array; mark: Uint8Array
  time: Int32Array; stack: Int32Array; field: Float32Array; face: Float32Array; blur: Float32Array
  head: Int32Array; next: Int32Array; node: Int32Array
  read: Uint8Array; hard: Float64Array; split: Float64Array
}
let kept: Bench | undefined
const bench = (): Bench => kept ??= {
  cost: new Uint8Array(COUNT), known: new Uint8Array(COUNT), block: new Int32Array(COUNT), mark: new Uint8Array(COUNT),
  time: new Int32Array(COUNT), stack: new Int32Array(2 * COUNT), field: new Float32Array(COUNT), face: new Float32Array(COUNT), blur: new Float32Array(COUNT),
  head: new Int32Array(HARDEST * 17 * 6 * 5 + 1), next: new Int32Array(1 << 18), node: new Int32Array(1 << 18),
  read: new Uint8Array(COUNT), hard: new Float64Array(COUNT), split: new Float64Array(COUNT),
}
/** Give the working memory back once a world's caves are solved. */
export const clearBench = (): void => { kept = undefined }

/** A queue of whole-number times, served earliest first and last in first out within a time. One is in use at a time. */
class TimeQueue {
  private readonly head: Int32Array
  private next: Int32Array
  private node: Int32Array
  private used = 0
  private held = 0
  time = 0
  constructor(private readonly span: number) {
    const b = bench()
    this.head = b.head.fill(-1, 0, span); this.next = b.next; this.node = b.node
  }
  add(node: number, when: number): void {
    if (when < this.time) when = this.time
    if (this.used === this.next.length) {
      const b = bench(), grow = (a: Int32Array) => { const bigger = new Int32Array(a.length * 2); bigger.set(a); return bigger }
      this.next = b.next = grow(this.next); this.node = b.node = grow(this.node)
    }
    const e = this.used++, slot = when % this.span
    this.node[e] = node; this.next[e] = this.head[slot]
    this.head[slot] = e
    this.held++
  }
  /** The next node due at or before `until`, or -1. */
  take(until: number): number {
    if (!this.held) return -1
    const { head, span } = this
    let time = this.time, slot = time % span
    while (time <= until) {
      const e = head[slot]
      if (e >= 0) {
        head[slot] = this.next[e]
        this.held--
        this.time = time
        return this.node[e]
      }
      time++
      if (++slot === span) slot = 0
    }
    this.time = time
    return -1
  }
}

/** Four metre squares across the block. */
const ACRES = N / 4

/** A hill's rock, read one sample at a time as the water reaches it. */
class Rock {
  /** Work to dissolve a metre here, 1 to HARDEST; 0 is open air. Filled in by `at`. */
  readonly cost = bench().cost.fill(0)
  /** Which block between beds and cracks each read sample belongs to. */
  readonly block = bench().block
  /** The hill as it stands, and as it is once it has weathered. */
  readonly hill = new Float32Array(LAYER)
  readonly ground = new Float32Array(LAYER)
  /** Which samples have been read. */
  readonly known = bench().known.fill(0)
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
    this.doorway = 3.2 + 4 * one(12)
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
  /** What each sample's beds cost and how open it is, once read: weather, water and worn mouth all ask. */
  private readonly read = bench().read.fill(0)
  private readonly hard = bench().hard
  private readonly split = bench().split
  /** What a metre of this rock costs by its beds alone. Leaves how open it is, and its place across the face, behind. */
  private strength(i: number): number {
    if (this.read[i]) {
      const column = i % LAYER
      this.opened = this.split[i]
      this.wide = (this.x0 + column % N - this.site.x) * this.a[0] + (this.z0 + Math.floor(column / N) - this.site.z) * this.a[1]
      return this.hard[i]
    }
    this.read[i] = 1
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
    this.split[i] = this.opened
    return this.hard[i] = 60 * (1 + bed * (lintel - 1)) * (1 - 0.6 * bed * parting) * (1 + (0.6 - 0.3 * bed) * noise3(x / 5.5, y / 4, z / 5.5, seed + 7))
  }

  /** What the weather pays for a metre from outside: the same beds and cracks, whatever the water's level. */
  worn(i: number): number {
    const c = this.strength(i) + this.under[(i % N >> 2) + (Math.floor(i / N) % N >> 2) * ACRES]
    return Math.max(6, Math.min(HARDEST, Math.round(c * (1 - 0.8 * this.opened) + 9 * this.opened)))
  }

  /**
   * How far the hill gives way round a mouth here, about 0.3 to 1.6: soft beds and open cracks are
   * eaten well back, strong beds stand forward as ledges, and what must stay as it is does.
   */
  gives(i: number): number {
    const c = this.strength(i) * (1 - this.opened) + 14 * this.opened
    return (0.3 + 78 / (c + 60)) * Math.max(0, 1 - this.under[(i % N >> 2) + (Math.floor(i / N) % N >> 2) * ACRES] / 40)
  }

  /** The weather has taken this sample. */
  take(i: number): void { this.known[i] = 1; this.cost[i] = 0 }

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
      const wide = this.wide / (0.7 + 0.9 * bed), high = py / (0.8 + 1.6 * crack), deep = px * site.inX + pz * site.inZ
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
  const spent = 1100 + 1100 * one(31), around = 14 + 8 * one(30)
  // Seepage follows the rock: far along strong beds, high up open cracks, and further to one hand
  // than the other, so no two worn faces share an outline either.
  const wide = 0.7 + 0.75 * one(38) * (0.4 + 0.6 * rock.bed), tall = 0.6 + 0.8 * one(39) * rock.crack
  const hand = 0.75 * (one(40) - 0.5) * 2, climb = 0.9 * (one(41) - 0.5)
  const time = bench().time.fill(NEVER), left = bench().face.fill(3)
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
  const cost = bench().mark.fill(0)
  for (let i = queue.take(spent); i >= 0; i = queue.take(spent)) {
    if (time[i] !== queue.time) continue
    const ix = i % N, iz = Math.floor(i / N) % N, iy = Math.floor(i / LAYER)
    if (ix < 3 || iz < 3 || ix > N - 4 || iz > N - 4 || iy > M - 4) continue
    const now = queue.time
    for (let k = 0; k < NEAR.length; k++) {
      const j = i + NEAR[k]
      if (cost[j] && time[j] <= now) continue
      const jy = Math.floor(j / LAYER)
      if (jy <= base || ground[j - jy * LAYER] <= y0 + jy) continue
      const c = cost[j] || (cost[j] = rock.worn(j)), t = now + (c * LONG[k] >> 1)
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

/** What each step costs the way through, tenths of a metre: walked from the mouth inward, so a step down is water made to climb. */
const TOLL = Int32Array.from(STEPS, s => s.d * (s.dy < 0 ? 6 : s.dy > 0 ? 2 : 1))
const OVER = Int32Array.from(STEPS, s => s.dx), UP = Int32Array.from(STEPS, s => s.dy), ON = Int32Array.from(STEPS, s => s.dz)

/** Least cost from `from` to `to`, near the water's own level: its way through the hill. */
function wayThrough(rock: Rock, from: number, to: number, low: number, high: number): number[] {
  const { known, cost } = rock, best = bench().time.fill(NEVER), back = bench().stack.fill(-1)
  const queue = new TimeQueue(HARDEST * 17 * 6 * 5 + 1)
  // It keeps under the hill: seepage into a roof thinner than six metres is lost to the day, but by the door.
  const lid = new Float64Array(LAYER).fill(Infinity), doorX = from % N, doorZ = Math.floor(from / N) % N
  for (let iz = 4; iz <= N - 5; iz++) for (let ix = 4; ix <= N - 5; ix++) {
    if ((ix - doorX) * (ix - doorX) + (iz - doorZ) * (iz - doorZ) > 49) lid[iz * N + ix] = rock.ground[iz * N + ix] - rock.level - 6
  }
  best[from] = 0
  queue.add(from, 0)
  for (let i = queue.take(NEVER); i >= 0; i = queue.take(NEVER)) {
    const now = queue.time
    if (best[i] !== now) continue
    if (i === to) break
    const iy = Math.floor(i / LAYER), column = i - iy * LAYER, iz = Math.floor(column / N), ix = column - iz * N
    const inside = ix > 4 && iz > 4 && iy > low && ix < N - 5 && iz < N - 5 && iy < high
    for (let k = 0; k < NEAR.length; k++) {
      const j = i + NEAR[k]
      if (best[j] <= now) continue
      const jy = iy + UP[k]
      if (!inside) {
        const jz = iz + ON[k], jx = ix + OVER[k]
        if (jx < 4 || jz < 4 || jy < low || jx > N - 5 || jz > N - 5 || jy > high) continue
      }
      const t = now + Math.max(6, known[j] ? cost[j] : rock.at(j)) * TOLL[k] * (jy > lid[j - jy * LAYER] ? 5 : 1)
      if (t < best[j] && t <= best[to]) { best[j] = t; back[j] = i; queue.add(j, t) }
    }
  }
  const way: number[] = []
  for (let i = to; i >= 0; i = back[i]) way.push(i)
  return way.reverse()
}

/** Blur a block of samples by one metre each way, in place. */
function soften(a: Float32Array): void {
  const scratch = bench().blur
  // Along x the two samples in hand are enough; the others need the block as it was.
  for (let i = 1, back = a[0], here = a[1]; i < COUNT - 1; i++) {
    const on = a[i + 1]
    a[i] = here * 0.5 + (back + on) * 0.25
    back = here; here = on
  }
  for (const step of [N, LAYER]) {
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
  // Rock that can carry is 1 and air is 2 until a flood reaches them; then 3 and 4.
  const kind = bench().mark.fill(0), { stack } = bench()
  for (let i = 0; i < COUNT; i++) {
    const v = field[i]
    if (v < 0) kind[i] = 2
    else if (v >= NECK) { const iy = Math.floor(i / LAYER); if (y0 + iy < ground[i - iy * LAYER]) kind[i] = 1 }
  }
  // Rock hangs on only by a neck thick enough to carry it.
  flood(kind, stack, deep, 1, 3)
  // What is thinner than a neck stays where it touches rock that held.
  for (let i = LAYER; i < COUNT - LAYER; i++) {
    if (kind[i] > 1) continue
    const iy = Math.floor(i / LAYER)
    if (y0 + iy >= ground[i - iy * LAYER]) continue
    for (let k = 0; k < NEAR.length; k++) if (kind[i + NEAR[k]] === 3) { kind[i] = 5; break }
  }
  flood(kind, stack, pool, 2, 4)
  for (let i = 0; i < COUNT; i++) {
    if (kind[i] > 2) continue
    if (field[i] < 0) field[i] = 0.6
    else { const iy = Math.floor(i / LAYER); if (y0 + iy < ground[i - iy * LAYER]) field[i] = -0.6 }
  }
}

/** Mark everything of one kind that joins `start` face to face, a run along x at a time. */
function flood(kind: Uint8Array, stack: Int32Array, start: number, from: number, mark: number): void {
  let held = 0
  const row = (first: number, last: number) => {
    for (let j = first; j <= last; j++) if (kind[j] === from && (j === first || kind[j - 1] !== from)) stack[held++] = j
  }
  kind[start] = from
  stack[held++] = start
  while (held) {
    const i = stack[--held]
    if (kind[i] !== from) continue
    const iy = Math.floor(i / LAYER), z = Math.floor((i - iy * LAYER) / N), edge = iy * LAYER + z * N
    let a = i, b = i
    while (a > edge && kind[a - 1] === from) a--
    while (b < edge + N - 1 && kind[b + 1] === from) b++
    kind.fill(mark, a, b + 1)
    if (z > 0) row(a - N, b - N)
    if (z < N - 1) row(a + N, b + N)
    if (iy > 0) row(a - LAYER, b - LAYER)
    if (iy < M - 1) row(a + LAYER, b + LAYER)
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

/*
 * The steps of a solve that visit every sample. Each is its own function because a browser makes
 * code quick one function at a time: as one long body, a phone's first world waited for all of it.
 */

/** Dissolve outward from what is queued until `until`. */
function dissolve(rock: Rock, queue: TimeQueue, time: Int32Array, lane: Uint8Array, until: number): void {
  const { known, cost } = rock
  for (let i = queue.take(until); i >= 0; i = queue.take(until)) {
    const now = queue.time
    if (time[i] !== now) continue
    const iy = Math.floor(i / LAYER), column = i - iy * LAYER, iz = Math.floor(column / N), ix = column - iz * N
    if (ix < 3 || iz < 3 || iy < 2 || ix > N - 4 || iz > N - 4 || iy > M - 4) continue
    for (let k = 0; k < NEAR.length; k++) {
      const j = i + NEAR[k]
      let c: number
      if (known[j]) {
        if (time[j] <= now) continue
        c = cost[j]
      } else c = rock.at(j)
      if (!c) continue
      const t = now + ((lane[j] ? Math.max(3, c >> 3) : c) * LONG[k] >> 1)
      if (t < time[j]) { time[j] = t; queue.add(j, t) }
    }
  }
}

/** The samples a hollow and what stands round it lie between. */
interface Box { x0: number; x1: number; z0: number; z1: number; y1: number }

function hollowBox(time: Int32Array, grown: number): Box {
  let x0 = N, x1 = 0, z0 = N, z1 = 0, y1 = 0
  for (let iy = 0, i = 0; iy < M; iy++) for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++, i++) {
    if (time[i] > grown) continue
    if (ix < x0) x0 = ix
    if (ix > x1) x1 = ix
    if (iz < z0) z0 = iz
    if (iz > z1) z1 = iz
    if (iy > y1) y1 = iy
  }
  return { x0: Math.max(2, x0 - 3), z0: Math.max(2, z0 - 3), x1: Math.min(N - 3, x1 + 3), z1: Math.min(N - 3, z1 + 3), y1: Math.min(M - 4, y1 + 4) }
}

/** Roofs come down. A block the water has undermined falls whole, back to the beds and cracks round it. Returns what fell. */
function undermine(rock: Rock, time: Int32Array, grown: number, box: Box, base: number, holds: number, loose: number, insideOf: (c: number) => number): number[] {
  // Each block's size and how much of it is gone, in the order the blocks are met.
  const order = new Map<number, number>(), size: number[] = [], gone: number[] = [], upper: number[] = [], part: number[] = []
  // Neighbours mostly share a block, so the last one looked up is kept to hand.
  let lastBlock = 0, last = -1
  for (let iy = base + 2; iy <= box.y1; iy++) for (let iz = box.z0; iz <= box.z1; iz++) for (let ix = box.x0; ix <= box.x1; ix++) {
    const i = (iy * N + iz) * N + ix
    if (!(rock.known[i] ? rock.cost[i] : rock.at(i))) continue
    const block = rock.block[i]
    if (block !== lastBlock) {
      last = order.get(block) ?? -1
      if (last < 0) { order.set(block, last = size.length); size.push(0); gone.push(0) }
      lastBlock = block
    }
    size[last]++
    if (time[i] <= grown) gone[last]++
    else { upper.push(i); part.push(last) }
  }
  const fallen: number[] = []
  for (let k = 0; k < upper.length; k++) {
    const i = upper[k], share = gone[part[k]] / size[part[k]], iy = Math.floor(i / LAYER), column = i - iy * LAYER
    if (share < loose || (share < holds && insideOf(column) >= 5)) continue
    if (rock.ground[column] - rock.level - iy < 1.6 && insideOf(column) > 6) continue
    time[i] = grown - 60
    fallen.push(i)
  }
  return fallen
}

/** The highest of the nine columns round each, looked up as the samples are. */
function highestNear(ground: Float32Array): Float32Array {
  const out = new Float32Array(LAYER)
  for (let c = 0; c < LAYER; c++) {
    let top = ground[c]
    for (let dz = -N; dz <= N; dz += N) for (let dx = -1; dx <= 1; dx++) {
      const j = c + dz + dx, h = j < 0 || j >= LAYER ? Infinity : ground[j]
      if (h > top) top = h
    }
    out[c] = top
  }
  return out
}

/** From rock-time to metres of rock, so the wall lies where the time ran out and is smooth there. */
function rockLeft(rock: Rock, time: Int32Array, grown: number, box: Box): Float32Array {
  const { known, cost, ground, level } = rock
  const field = bench().field.fill(3)
  for (let i = 0; i < COUNT; i++) if (cost[i] && time[i] !== NEVER) {
    field[i] = Math.max(-3, Math.min(3, (time[i] - grown) / (Math.max(20, cost[i]) * 5)))
  }
  // Open air counts as air by the mouth and as rock elsewhere, so the blur neither seals nor frays it.
  const top = highestNear(ground)
  for (let iy = 1; iy < M - 1; iy++) for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
    const c = iz * N + ix, i = iy * LAYER + c
    if (known[i] ? cost[i] : ground[c] - (level + iy) > 0) continue
    let near = 3
    // The hollow lies inside the box, so nothing further off can be near it, nor anything over the hill all round.
    if (level + iy - 1 < top[c] && ix >= box.x0 - 2 && ix <= box.x1 + 2 && iz >= box.z0 - 2 && iz <= box.z1 + 2 && iy <= box.y1 + 2) {
      for (let k = 0; k < NEAR.length; k++) { const j = i + NEAR[k]; if (cost[j] && field[j] < near) near = field[j] }
    }
    field[i] = near < 0 ? near : 1.5
  }
  return field
}

/** Carry the worn face out into the open air beside it, so the two meet without a rim. */
function wearEdge(face: Float32Array, before: Float32Array, y0: number): void {
  let from = COUNT, to = 0
  for (let i = 0; i < COUNT; i++) if (face[i] < 3) { if (i < from) from = i; to = i }
  const top = highestNear(before)
  for (let i = Math.max(LAYER, from - 2 * LAYER); i < Math.min(COUNT - LAYER, to + 2 * LAYER); i++) {
    const iy = Math.floor(i / LAYER), column = i - iy * LAYER
    // Only the air within a step of the hillside can touch what was worn from it.
    if (before[column] > y0 + iy || face[i] < 3 || top[column] <= y0 + iy - 1) continue
    let near = 3
    // Only what was rock before the weather came counts, or the open air would pass it on.
    for (let k = 0; k < NEAR.length; k++) {
      const j = i + NEAR[k]
      if (j < 0 || j >= COUNT || !(face[j] < near)) continue
      const jy = Math.floor(j / LAYER)
      if (before[j - jy * LAYER] > y0 + jy) near = face[j]
    }
    if (near < 0) face[i] = near
  }
}

/** How far from a mouth the hill may be worn back into it, metres. */
const BELL = 17
/** Widest the turn from the hill's face into a mouth may be, metres. */
const WIDEST = 11

/** Distance from every sample of a box to the nearest marked one, metres, no more than `cap`. */
function away(marked: Uint8Array, nx: number, ny: number, nz: number, cap = BELL + 1): Float32Array {
  const layer = nx * nz, out = new Float32Array(marked.length), none = cap * cap
  for (let row = 0; row < marked.length; row += nx) {
    let d = cap, any = false
    for (let i = row; i < row + nx; i++) { if (marked[i]) { d = 0; any = true } else if (d < cap) d++; out[i] = d * d }
    if (!any) continue
    d = cap
    for (let i = row + nx - 1; i >= row; i--) { if (marked[i]) d = 0; else if (d < cap) d++; if (d * d < out[i]) out[i] = d * d }
  }
  const most = Math.max(ny, nz), at = new Int32Array(most), high = new Float64Array(most), from = new Float64Array(most + 1)
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) nearest(out, iy * layer + ix, nx, nz, none, at, high, from)
  for (let c = 0; c < layer; c++) nearest(out, c, layer, ny, none, at, high, from)
  for (let i = 0; i < out.length; i++) out[i] = Math.sqrt(out[i])
  return out
}

/**
 * One line of `away`, squared distances in place. Along a line the nearest is the lowest of the curves
 * standing on its samples; each curve is lowest over one stretch, so one walk finds the stretches and a
 * second reads them. A run of marked samples is nearest to itself, so only its two ends stand for it.
 */
function nearest(out: Float32Array, start: number, step: number, n: number, none: number, at: Int32Array, high: Float64Array, from: Float64Array): void {
  let held = 0, first = -1, last = -2
  for (let k = 0, i = start; k < n; k++, i += step) {
    const d = out[i]
    // Most lines pass nothing marked.
    if (d >= none) continue
    if (d === 0) {
      if (last === k - 1) {
        if (at[held - 1] === first) held++
        at[held - 1] = k; high[held - 1] = 0; from[held - 1] = (first + k) / 2
        last = k
        continue
      }
      first = last = k
    }
    let s = -Infinity
    while (held) {
      const b = at[held - 1]
      s = (d + k * k - high[held - 1] - b * b) / (2 * (k - b))
      if (s > from[held - 1]) break
      held--
      s = -Infinity
    }
    at[held] = k; high[held] = d; from[held] = s
    held++
  }
  if (!held) return
  from[held] = Infinity
  for (let k = 0, i = start, e = 0; k < n; k++, i += step) {
    if (out[i] === 0) continue
    while (from[e + 1] < k) e++
    const r = k - at[e], d = high[e] + r * r
    out[i] = d < none ? d : none
  }
}

/** Blur a box of samples by one metre each way, in place. */
function softenBox(a: Float32Array, nx: number, ny: number, nz: number): void {
  const from = bench().blur, size = a.length
  for (let row = 0; row < size; row += nx) {
    const end = row + nx - 1
    let back = a[row], here = back
    for (let i = row; i < end; i++) { const on = a[i + 1]; a[i] = here * 0.5 + (back + on) * 0.25; back = here; here = on }
    a[end] = here * 0.5 + (back + here) * 0.25
  }
  for (const [step, n] of [[nx, nz], [nx * nz, ny]]) {
    from.set(a)
    const span = step * n
    for (let start = 0; start < size; start += span) for (let k = 0, i = start; k < n; k++) {
      const back = k ? step : 0, on = k < n - 1 ? step : 0
      for (const end = i + step; i < end; i++) a[i] = from[i] * 0.5 + (from[i - back] + from[i + on]) * 0.25
    }
  }
}

/**
 * Wear the hill back into its mouth. The owner: "All your caves are such hard cuts from the normal
 * outer face of the terrain. Can't you sculpt the terrain into the opening of the cave more?" So
 * there is no edge for a hollow to be cut through: from up to `BELL` metres out the face turns in, by
 * the metre each bed and crack allows, until it is the wall or the sill of the cave. Over the opening
 * it turns under within two or three: flared as wide as the sides, a brow had no line anywhere and its
 * shaded underside read as a stain on the hill, not as a way in. Then every edge left standing there is
 * rounded as far as its bed lets it be, so none is sharp.
 */
function openBell(rock: Rock, field: Float32Array, worn: Float32Array, before: Float32Array, y0: number, base: number, seed: number): void {
  const { one } = rock
  // The day comes as far as the weather has taken the hill.
  const open = (i: number): boolean => { const iy = Math.floor(i / LAYER); return y0 + iy > before[i - iy * LAYER] }
  // Where the hollow meets the day.
  const door: number[] = []
  let ax = N, bx = 0, ay = M, by = 0, az = N, bz = 0
  for (let iy = base + 1; iy < M - 1; iy++) for (let iz = 2; iz < N - 2; iz++) for (let ix = 2; ix < N - 2; ix++) {
    const c = iz * N + ix, i = iy * LAYER + c, high = y0 + iy
    if (!(field[i] < 0) || worn[i] < 0 || high > before[c]) continue
    if (!(worn[i + LAYER] < 0 || high + 1 > before[c] || worn[i + 1] < 0 || high > before[c + 1] || worn[i - 1] < 0 || high > before[c - 1]
      || worn[i + N] < 0 || high > before[c + N] || worn[i - N] < 0 || high > before[c - N])) continue
    door.push(i)
    ax = Math.min(ax, ix); bx = Math.max(bx, ix); ay = Math.min(ay, iy); by = Math.max(by, iy); az = Math.min(az, iz); bz = Math.max(bz, iz)
  }
  if (!door.length) return
  ax = Math.max(1, ax - BELL); az = Math.max(1, az - BELL); ay = Math.max(1, ay - 6)
  bx = Math.min(N - 2, bx + BELL); bz = Math.min(N - 2, bz + BELL); by = Math.min(M - 2, by + BELL)
  const nx = bx - ax + 1, ny = by - ay + 1, nz = bz - az + 1, layer = nx * nz
  const at = (i: number): number => { const iy = Math.floor(i / LAYER), c = i - iy * LAYER; return ((iy - ay) * nz + Math.floor(c / N) - az) * nx + c % N - ax }
  const size = layer * ny, day = new Uint8Array(size), hollow = new Uint8Array(size), mouth = new Uint8Array(size), sky = new Uint8Array(size)
  for (const i of door) mouth[at(i)] = 1
  // The box is walked by hand below: `i` is a sample of the block and `k` the same one in the box.
  for (let iy = 0, k = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
    const c = (iz + az) * N + ax, high = y0 + iy + ay
    for (let ix = 0, i = (iy + ay) * LAYER + c; ix < nx; ix++, i++, k++) {
      if (high > before[c + ix]) sky[k] = day[k] = 1
      else if (worn[i] < 0) day[k] = 1
      else if (field[i] < 0) hollow[k] = 1
    }
  }
  const face = away(day, nx, ny, nz, WIDEST + 1), wall = away(hollow, nx, ny, nz, WIDEST + 1), far = away(mouth, nx, ny, nz)
  softenBox(face, nx, ny, nz); softenBox(wall, nx, ny, nz)
  // Some mouths open like a shell and others hardly at all, and one side goes further than the other.
  const round = 5.5 + 4.5 * one(44), reach = BELL - 4 * one(45)
  // 1 in the rock over the hollow, 0 beside and under it: the way straight up leads away from the hollow.
  const brow = (k: number): number => k < layer || k >= size - layer ? 0 : smoothstep(0.3, 0.8, (wall[k + layer] - wall[k - layer]) / 2)
  for (let y = ay, k = 0; y <= by; y++) for (let z = az; z <= bz; z++) for (let x = ax, i = (y * N + z) * N + ax; x <= bx; x++, i++, k++) {
    // Half a metre of each distance is the way to the surface between two samples.
    const a = face[k] - 0.5, b = wall[k] - 0.5
    if (hollow[k] || sky[k] || a >= WIDEST || b >= WIDEST || far[k] >= reach) continue
    const gives = rock.gives(i), near = smoothstep(reach, 0, far[k])
    // The noise is never over 1, so most of the rock is known to be out of reach without it.
    const most = round * 1.56 * gives * near
    if (most <= 0.5 || a >= most || b >= most) continue
    const uneven = 1 + 0.55 * noise3((ax + x) / 7, y / 6, (az + z) / 7, seed + 91)
    const r = Math.min(WIDEST, round * uneven * gives * near) * (1 - 0.7 * brow(k))
    if (r <= 0.5 || a >= r || b >= r) continue
    const v = r - Math.sqrt((r - a) * (r - a) + (r - b) * (r - b))
    if (v < field[i]) field[i] = Math.max(-3, v)
  }
  // Round what still stands sharp: what a ball rolled inside the rock cannot reach is taken off.
  const ball = 2 + 1.2 * one(46), air = new Uint8Array(size), core = new Uint8Array(size)
  for (let y = ay, k = 0; y <= by; y++) for (let z = az; z <= bz; z++) for (let x = ax, i = (y * N + z) * N + ax; x <= bx; x++, i++, k++) if (day[k] || field[i] < 0) air[k] = 1
  const cover = away(air, nx, ny, nz, 5)
  for (let k = 0; k < size; k++) if (cover[k] > ball + 0.5) core[k] = 1
  const off = away(core, nx, ny, nz, 7)
  softenBox(off, nx, ny, nz)
  for (let y = ay, k = 0; y <= by; y++) for (let z = az; z <= bz; z++) for (let x = ax, i = (y * N + z) * N + ax; x <= bx; x++, i++, k++) {
    if (air[k]) continue
    const most = ball + 1.35 - off[k] + 0.3 * Math.max(0, far[k] - 6)
    // The rock's own say can only take from this, and a brow keeps more of its edge.
    if (most - 0.6 >= field[i]) continue
    const v = ball + 1.35 - 0.6 * Math.min(1, rock.gives(i)) + 0.6 * brow(k) - off[k] + 0.3 * Math.max(0, far[k] - 6)
    if (v < field[i]) field[i] = Math.max(-3, v)
  }
  // Carry it all out into the open air beside it, or the hill keeps a torn rim there (as wearEdge).
  const top = highestNear(before)
  for (let y = ay, k = 0; y <= by; y++) for (let z = az; z <= bz; z++) for (let x = ax, i = (y * N + z) * N + ax; x <= bx; x++, i++, k++) {
    if (!sky[k] || y0 + y - 1 > top[z * N + x]) continue
    let near = 0
    for (let n = 0; n < NEAR.length; n++) { const j = i + NEAR[n]; if (field[j] < near && !open(j)) near = field[j] }
    if (near < 0 && near < field[i]) field[i] = near
  }
}

/** The hollow and the worn face as one rock, rounded where they meet. */
function joinFace(field: Float32Array, face: Float32Array): void {
  for (let i = 0; i < COUNT; i++) field[i] = smoothMin(field[i], face[i], 1.6)
}

/**
 * Wear down what is left standing where the day comes in. A shelf with metres of air over it is the
 * first thing frost and water take, and one left there square reads as a kerbstone. So as far as the
 * light reaches, rock under open air stands no higher than a slope up from the floor beside it: a low
 * mound out on its own, a ramp of broken rock against a wall. Deeper in, ledges keep their edges.
 * `hill` tells what was hollowed from the hillside itself, which keeps its own shape.
 */
function wearStumps(field: Float32Array, hill: Float32Array, y0: number, base: number, insideOf: (c: number) => number): void {
  const LOW = base + 1, TALLEST = 5, SLOPE = 0.8, LIT = 22
  // How high the rock stands over the water in each column: 0 on open floor, Infinity in a wall.
  const top = new Float32Array(LAYER).fill(Infinity), rises = new Float32Array(LAYER).fill(Infinity)
  const stumps: number[] = []
  for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
    const c = iz * N + ix, inside = insideOf(c)
    if (inside < -8 || inside > LIT + 4) continue
    let iy = LOW
    while (iy <= LOW + TALLEST && field[iy * LAYER + c] >= 0) iy++
    if (iy > LOW + TALLEST || !(field[(iy + 1) * LAYER + c] < 0 && field[(iy + 2) * LAYER + c] < 0)) continue
    if (iy === LOW) { top[c] = rises[c] = 0; continue }
    if (hill[c] < y0 + iy + 2.5) continue
    top[c] = iy - LOW
    stumps.push(c)
  }
  for (let round = 0; round < 6; round++) for (let k = stumps.length - 1; k >= 0; k--) {
    const c = stumps[round & 1 ? stumps.length - 1 - k : k]
    for (const [step, d] of PLAIN_STEPS) rises[c] = Math.min(rises[c], rises[c + step] + SLOPE * d / CLIMB)
  }
  for (const c of stumps) {
    const rise = rises[c] + Math.max(0, insideOf(c) - LIT)
    if (rise >= top[c]) continue
    for (let iy = LOW; iy <= LOW + top[c]; iy++) {
      const i = iy * LAYER + c
      field[i] = Math.min(field[i], Math.max(-3, rise - 0.5 - (iy - LOW)))
    }
  }
}

/** Where silt comes to rest on the columns of `lies`: high places slump and low ones fill. */
function slump(floors: Float32Array, lies: readonly number[]): number[] {
  const cut = floors.slice(), fill = floors.slice(), on = new Uint8Array(LAYER)
  for (const c of lies) on[c] = 1
  for (let round = 0; round < 4; round++) for (let k = lies.length - 1; k >= 0; k--) {
    const c = lies[round & 1 ? lies.length - 1 - k : k]
    for (const [step, d] of PLAIN_STEPS) {
      const j = c + step
      if (!on[j]) continue
      if (cut[j] + d < cut[c]) cut[c] = cut[j] + d
      if (fill[j] - d > fill[c]) fill[c] = fill[j] - d
    }
  }
  return lies.map(c => cut[c] * 0.8 + fill[c] * 0.2)
}

/**
 * The rock that holds the pool in where the hill outside falls below its water: a sill along that
 * line, sloping away under the water, with the stream's own way out left through it. Below it the
 * hillside stays as it was.
 */
function hold(floors: Float32Array, hill: Float32Array, run: Float32Array, water: number, lip: number): void {
  const reach = 5
  for (let iz = 1; iz < N - 1; iz++) for (let ix = 1; ix < N - 1; ix++) {
    const c = iz * N + ix
    if (hill[c] >= water - 0.15) continue
    floors[c] = Math.max(floors[c], Math.min(water + 0.35, lip + 0.4 * Math.max(0, run[c] - 1.5)))
    // The rest is for the line itself: columns further out have nothing to hold.
    if (hill[c - 1] < water - 0.15 && hill[c + 1] < water - 0.15 && hill[c - N] < water - 0.15 && hill[c + N] < water - 0.15) continue
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      if (ix + dx < 0 || iz + dz < 0 || ix + dx >= N || iz + dz >= N) continue
      const j = c + dz * N + dx
      const sill = Math.min(water + 0.35 - 0.4 * Math.max(0, Math.sqrt(dx * dx + dz * dz) - 1.5), lip + 0.4 * Math.max(0, run[j] - 1.5))
      if (sill > floors[j]) floors[j] = sill
    }
  }
}

/** Lay the floor in the hollow and keep the way in clear over it. */
function layFloor(field: Float32Array, floors: Float32Array, depth: Float32Array, berth: Float32Array, y0: number, water: number): void {
  for (let iy = 0, i = 0; iy < M; iy++) {
    const y = y0 + iy, wet = y < water + 0.5
    for (let c = 0; c < LAYER; c++, i++) {
      const f = floors[c], r = Math.min(3, Math.max(-3, f - y))
      // Under the water the floor is where it was laid; over it the walls stand as they were dissolved.
      if (r > field[i] || (wet && depth[c] > 0)) field[i] = r
      if (berth[c] < BERTH + 1) {
        const lane = Math.max(berth[c] - BERTH, y - f - HEADROOM, f - y)
        if (lane < field[i]) field[i] = lane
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
  const { ground, one } = rock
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
  const lane = bench().mark.fill(0)
  const clearing = (c: number, radius: number, high: number) => {
    for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dz * dz > radius * radius + 1) continue
      for (let iy = base; iy <= base + high; iy++) lane[iy * LAYER + c + dz * N + dx] = 1
    }
  }
  for (let k = 0; k <= poolStep; k++) clearing(way[k] % LAYER, LANE, 3)
  clearing(way[poolStep] % LAYER, TURN, 3)

  // Dissolve outward from the water's way. Beyond the pool it is young, so it stays a crack.
  const time = bench().time.fill(NEVER)
  const queue = new TimeQueue(HARDEST * 17 + 2)
  const age = Math.round(620 + 1000 * one(15) * (0.35 + 0.65 * one(16))), young = 0.95 * one(23)
  for (const [k, i] of way.entries()) {
    const late = Math.max(0, k - poolStep) / Math.max(1, way.length - 1 - poolStep)
    // Water stands longest in the pool. The way out may be as old, or no more than a passage.
    const passage = young * smoothstep(0, 0.45, 1 - k / Math.max(1, poolStep)) * smoothstep(0, 0.3, k / Math.max(1, poolStep))
    time[i] = Math.round(age * Math.max(passage, Math.min(0.85, late * 2)))
    queue.add(i, time[i])
  }
  let grown = age
  dissolve(rock, queue, time, lane, grown)
  const waiting: number[] = []
  for (let i = 0; i < COUNT; i++) if (lane[i] && rock.at(i)) waiting.push(i)
  // A tight spot is given a little longer. What is still tight then is cleared below, not waited for,
  // or the rest of the hill would be gone before one hard bed was.
  for (let k = 0; k < 3 && waiting.some(i => time[i] > grown); k++) dissolve(rock, queue, time, lane, grown += 100)

  const box = hollowBox(time, grown)
  // A block at the face has nothing in front of it, so it goes sooner.
  const holds = 0.3 + 0.35 * one(17), loose = holds * (0.12 + 0.5 * one(24))
  const fallen = undermine(rock, time, grown, box, base, holds, loose, insideOf)
  const field = rockLeft(rock, time, grown, box)
  soften(field)

  sealPinholes(field, ground, y0, way)
  thicken(field, ground, y0)
  // The worn face and the hollow become one rock, and the edge between them is worn too.
  wearEdge(face, before, y0)
  soften(face)
  joinFace(field, face)
  openBell(rock, field, face, before, y0, base, seed)
  wearStumps(field, before, y0, base, insideOf)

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
  const roofed = (c: number): boolean => { const iy = Math.floor(before[c] - y0) - 1; return iy >= M || (iy > base + 4 && field[iy * LAYER + c] >= 0.5) }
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
    // Its middle is under the hill, not out under the worn brow.
    if (inside > 5 && depth[c] > 1 && berth[c] < BERTH - 1 && f < deepest && roofed(c)) { deepest = f; poolAt = c }
  }
  if (poolAt < 0) return undefined
  // Silt lies no steeper than a truck can climb wherever one may stand: high places slump and low
  // ones fill until it does, so there is no crest to hang on and no wall of mud behind a bumper.
  const lies: number[] = []
  for (let c = 0; c < LAYER; c++) if (depth[c] > 0 && berth[c] < BERTH + 4 && insideOf(c) > -1) lies.push(c)
  const slumped = slump(floors, lies)
  for (const [k, c] of lies.entries()) floors[c] = insideOf(c) < 3 ? Math.max(slumped[k], lip - 0.05) : slumped[k]

  // What came down lies where it fell, clear of the way in: boulders lying as the cracks that let them
  // go ran, sunk in the silt and worn round. The day has worn those near the door smallest.
  const rubble: number[][] = []
  const count = Math.min(14, Math.floor(fallen.length / 55) + Math.floor(3 * one(22)))
  for (let k = 0, tries = 0; k < count && tries < count * 6 && fallen.length; tries++) {
    const c = fallen[hash2(seed, 400 + tries, 3) % fallen.length] % LAYER
    const size = (0.8 + 1.5 * (hash2(seed, 500 + tries, 3) / 4294967296)) * (0.55 + 0.45 * smoothstep(14, 28, insideOf(c)))
    if (berth[c] < BERTH + size * 0.8 || insideOf(c) < 1 || !depth[c]) continue
    rubble.push([x0 + c % N, floors[c] + size * 0.25, z0 + Math.floor(c / N), size, size * (0.5 + 0.5 * (hash2(seed, 600 + tries, 3) / 4294967296)), size * (0.6 + 0.7 * (hash2(seed, 700 + tries, 3) / 4294967296)), 0.7 * (hash2(seed, 800 + tries, 3) / 4294967296 - 0.5)])
    k++
  }
  // Outside the door the ground is the hill's own, and only the stream cuts it.
  for (let c = 0; c < LAYER; c++) if (insideOf(c) < -1.5) floors[c] = Math.max(floors[c], lip)
  hold(floors, before, run, water, lip)
  layFloor(field, floors, depth, berth, y0, water)
  for (const [bx, by, bz, hx, hy, hz, tilt] of rubble) {
    const reach = Math.ceil(Math.max(hx, hy, hz) * 1.6) + 1, round = 0.75 * Math.min(hx, hy, hz)
    for (let iy = Math.max(0, Math.floor(by - y0) - reach); iy <= Math.min(M - 1, Math.floor(by - y0) + reach); iy++) {
      for (let iz = Math.max(0, Math.floor(bz - z0) - reach); iz <= Math.min(N - 1, Math.floor(bz - z0) + reach); iz++) {
        for (let ix = Math.max(0, Math.floor(bx - x0) - reach); ix <= Math.min(N - 1, Math.floor(bx - x0) + reach); ix++) {
          const [u, v] = rock.squared(x0 + ix - bx, z0 + iz - bz), w = y0 + iy - by + u * tilt
          const qx = Math.abs(u) - hx + round, qy = Math.abs(w) - hy + round, qz = Math.abs(v) - hz + round
          const ox = Math.max(0, qx), oy = Math.max(0, qy), oz = Math.max(0, qz)
          const r = round + 0.2 + 0.4 * round * perlin((u + 1.3 * w) / 2.3, (v - 0.9 * w) / 2.3, seed + 71)
            - Math.sqrt(ox * ox + oy * oy + oz * oz) - Math.min(0, Math.max(qx, qy, qz))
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
    for (let iz = 0; iz < pz; iz++) for (let ix = 0; ix < px; ix++) {
      let least = far * far
      for (let r = 0; r < pz && r * r < least; r++) {
        const a = iz - r >= 0 ? along[(iz - r) * px + ix] : far, b = iz + r < pz ? along[(iz + r) * px + ix] : far
        const d = Math.min(a, b), m = d * d + r * r
        if (m < least) least = m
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

/** A mouth worth less than this is too near a plain arch: another place is tried, then other weather. */
export const PLAIN = 0.18
/** How often the weather is tried again where every place gave a plain mouth. */
const AGAIN = 4
/** What a mouth is worth: its character, less for a hole too small to fold a hill into and for a slot as long as a shed. */
export const worth = ({ character, half, height }: SolvedCave['mouth']): number =>
  character - 0.03 * Math.max(0, 8 - half) - 0.03 * Math.max(0, 9 - height) - 0.02 * Math.max(0, half - 16) - 0.03 * Math.max(0, half - 1.6 * height)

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

/** What a door no wheels can come up to costs a place: a cave to drive into is worth more than a finer one up a cliff. */
const CLIFF = 0.1
/** The most the ground may fall in four metres on the way down from a door, for wheels to come up it. */
const WAY = 4.5

/** Whether wheels can come up to a mouth: its stream runs down a slope, not over a cliff. */
export function wayTo({ mouth }: SolvedCave, { inX, inZ }: SpringSite, heightAt: (x: number, z: number) => number): boolean {
  let last = Infinity
  // From out in front of the brow. The lowest ground across the stream is its valley's floor.
  for (let out = 8; out <= 24; out += 4) {
    let floor = Infinity
    for (let side = -6; side <= 6; side += 3) floor = Math.min(floor, heightAt(mouth.x - inX * out - inZ * side, mouth.z - inZ * out + inX * side))
    if (last < Infinity && last - floor > WAY) return false
    last = floor
  }
  return true
}

/**
 * Shape the hill at each of `sites` and solve its cave, until one has a mouth of its own and a way up
 * to it. Where none has, the best place is worn again by other weather, along other cracks and beds,
 * until it has one. The owner, 24 December 2026: "every single one is unique", and no more kilns.
 * `shape` is `shapeHead` with the world's grid and what to keep.
 */
export function openSpring<T extends SpringSite>(sites: readonly T[], shape: (site: T) => SpringHead<T>): { head: SpringHead<T>; cave: SolvedCave } | undefined {
  let best: { site: T; head: SpringHead<T>; cave: SolvedCave; value: number } | undefined
  const wear = (site: T): void => {
    const head = shape(site), cave = solveSpring(head.site, head.heightAt, head.keep)
    if (!cave) return
    const value = worth(cave.mouth) - (wayTo(cave, head.site, head.heightAt) ? 0 : CLIFF)
    if (!best || value > best.value) best = { site, head, cave, value }
  }
  for (const site of sites) {
    wear(site)
    if (best && best.value >= PLAIN) return best
  }
  if (!best) return undefined
  const { site } = best
  for (let k = 1; k <= AGAIN && worth(best.cave.mouth) < PLAIN; k++) wear({ ...site, seed: subSeed(site.seed, k) })
  return best
}
