/**
 * What a reshape changed, so that everything standing on the rest of the world can stay as it is (#542).
 *
 * One brush stroke makes the whole world's ground again, but moves only a few hundred square metres of
 * it. Remaking every rock, base, animal and far hill for that froze the picture for a third of a second
 * a stroke. Each system therefore asks two things before it rebuilds: is what I would build the same
 * (sameValue), and did the ground under it change (GroundTiles)? If neither did, it keeps what stands.
 */
import { wrapCoord } from '../../../shared/wrap'
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainData } from './generate'
import type { LavaFeatures, LavaPool } from './lava'
import { HeightSampler } from './sampler'
import type { KeepOut, ScatterStamp } from './scatter'

/** Tiles along each side: 32 m each on a 2 km world. */
const SIDE = 64

/** A set of places on a wrapping world, coarse on purpose: it may say yes too often, never no wrongly. */
export class GroundTiles {
  private readonly on = new Uint8Array(SIDE * SIDE)
  /** The lowest the changed ground was or is, metres (changedGround). */
  lowest = Infinity
  private readonly half: number
  private readonly perMetre: number
  constructor(readonly size: number) {
    this.half = size / 2
    this.perMetre = SIDE / size
  }

  mark(x: number, z: number): void {
    this.on[this.at(z) * SIDE + this.at(x)] = 1
  }

  /** All the ground within `reach` metres of (x, z), wherever in its own tile that is: near a corner it reaches the tile across from it. */
  cover(x: number, z: number, reach: number): void {
    const step = this.size / SIDE, n = Math.ceil(reach / step)
    this.mark(x, z)
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(Math.max(0, Math.abs(i) - 1), Math.max(0, Math.abs(j) - 1)) * step < reach) this.mark(x + i * step, z + j * step)
  }

  /** Every place in `other` too. */
  add(other: GroundTiles): this {
    for (let i = 0; i < this.on.length; i++) this.on[i] |= other.on[i]
    this.lowest = Math.min(this.lowest, other.lowest)
    return this
  }

  /** True when any marked place may lie within `reach` metres of (x, z), measured round the world. */
  touches(x: number, z: number, reach: number): boolean {
    return this.touchesBox(x - reach, z - reach, x + reach, z + reach)
  }

  touchesBox(minX: number, minZ: number, maxX: number, maxZ: number): boolean {
    if (!(maxX >= minX && maxZ >= minZ) || !Number.isFinite(minX + minZ + maxX + maxZ)) return true
    const x0 = Math.floor((minX + this.half) * this.perMetre), z0 = Math.floor((minZ + this.half) * this.perMetre)
    const nx = Math.min(SIDE, Math.floor((maxX + this.half) * this.perMetre) - x0 + 1)
    const nz = Math.min(SIDE, Math.floor((maxZ + this.half) * this.perMetre) - z0 + 1)
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      if (this.on[wrap(z0 + j) * SIDE + wrap(x0 + i)]) return true
    }
    return false
  }

  /** True when a place marked here is one of `other`'s, or next to one. */
  meets(other: GroundTiles): boolean {
    for (let z = 0; z < SIDE; z++) for (let x = 0; x < SIDE; x++) {
      if (!this.on[z * SIDE + x]) continue
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (other.on[wrap(z + j) * SIDE + wrap(x + i)]) return true
    }
    return false
  }

  /** These places and all that touch them: `SIDE` rows of `SIDE`, 1 where a place is one of them. */
  widened(): Uint8Array {
    const out = new Uint8Array(SIDE * SIDE)
    for (let z = 0; z < SIDE; z++) for (let x = 0; x < SIDE; x++) {
      if (!this.on[z * SIDE + x]) continue
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) out[wrap(z + j) * SIDE + wrap(x + i)] = 1
    }
    return out
  }

  has(x: number, z: number): boolean { return this.on[this.at(z) * SIDE + this.at(x)] === 1 }
  get empty(): boolean { return !this.on.includes(1) }

  private at(v: number): number { return Number.isFinite(v) ? wrap(Math.floor((v + this.half) * this.perMetre)) : 0 }
}
const wrap = (i: number): number => ((i % SIDE) + SIDE) % SIDE

/**
 * Where two makings of one world differ: its heights, its rock and its distance from a road. Null when
 * they are not the same world, or not on the same grid, so nothing of the old one can be kept.
 */
export function changedGround(old: TerrainData | null | undefined, next: TerrainData): GroundTiles | null {
  return drain(changedGroundSteps(old, next))
}

/** The same, a band of rows at a time. In one piece the first stroke's took a slowed phone a third of a second. */
export function* changedGroundSteps(old: TerrainData | null | undefined, next: TerrainData): Generator<SliceStep, GroundTiles | null> {
  if (!old || old.seed !== next.seed || old.size !== next.size || old.resolution !== next.resolution
    || !sameValue(old.settings, next.settings)) return null
  const out = new GroundTiles(next.size)
  const n = next.resolution, cell = next.cell, half = next.size / 2
  for (const [was, now] of [[old.heights, next.heights], [old.volcanic, next.volcanic], [old.roadDist, next.roadDist]]) {
    if (was.length !== now.length) return null
    const a = bitsOf(was), b = bitsOf(now), height = now === next.heights
    for (let j = 0, k = 0; j < n; j++) {
      for (let i = 0; i < n; i++, k++) {
        if (a[k] === b[k]) continue
        if (height) out.lowest = Math.min(out.lowest, was[k], now[k])
        // A sample shapes the cells on every side of it, and the slope of the cells beyond those.
        const x = i * cell - half, z = j * cell - half
        for (let v = -2; v <= 2; v += 2) for (let u = -2; u <= 2; u += 2) out.mark(x + u * cell, z + v * cell)
      }
      if (j % 64 === 63) yield
    }
  }
  // A piece is no ground, but what stood where one now is, or where one was, is planted afresh.
  const was = old.built ?? [], now = next.built ?? []
  for (const [these, those] of [[was, now], [now, was]]) for (const k of these) {
    if (!those.some(o => sameValue(o, k))) markPiece(out, k)
  }
  return out
}

/** The ground a piece stands on, and what is planted beside it. */
function markPiece(out: GroundTiles, k: KeepOut): GroundTiles {
  const bx = wrapCoord(k.x2 - k.x, out.size), bz = wrapCoord(k.z2 - k.z, out.size), reach = k.r + 8
  const steps = Math.ceil(Math.hypot(bx, bz) / 16)
  for (let i = 0; i <= steps; i++) for (let v = -reach; v < reach + 16; v += 16) for (let u = -reach; u < reach + 16; u += 16) {
    const t = steps ? i / steps : 0
    out.mark(k.x + bx * t + u, k.z + bz * t + v)
  }
  return out
}

/** The ground under and beside all of these pieces. */
export const pieceTiles = (pieces: readonly KeepOut[], size: number): GroundTiles => pieces.reduce(markPiece, new GroundTiles(size))
/** Whether a plan that asked about this ground hangs on a piece: the same answer the piece gets as changed ground, once it is in the world. */
export const pieceTouches = (asked: GroundTiles, piece: KeepOut): boolean => pieceTiles([piece], asked.size).meets(asked)

/** Marks in `out` where the player's brush sowed, cleared or planted since `was`, or where that was taken back. A stroke is put at the end of the list. */
export function markPainted(out: GroundTiles, was: readonly ScatterStamp[] = [], now: readonly ScatterStamp[] = []): GroundTiles {
  let same = 0
  while (same < was.length && same < now.length && sameValue(was[same], now[same])) same++
  for (const stamps of [was, now]) for (let i = same; i < stamps.length; i++) out.cover(stamps[i].x, stamps[i].z, stamps[i].r)
  return out
}

/**
 * True when two plain values hold the same numbers, text, lists and records, however deep. With
 * `notes`, a field only `old` has does not count: a note a system left on its own copy.
 */
export function sameValue(old: unknown, next: unknown, notes = false): boolean {
  if (Object.is(old, next)) return true
  if (typeof old !== 'object' || typeof next !== 'object' || !old || !next) return old === next
  if (old instanceof Float32Array && next instanceof Float32Array) return sameBits(old, next)
  if (old instanceof Uint32Array && next instanceof Uint32Array) return sameBits(old, next)
  if (old instanceof Uint16Array && next instanceof Uint16Array) return sameShorts(old, next)
  if (ArrayBuffer.isView(next) || Array.isArray(next)) {
    if (!(ArrayBuffer.isView(old) || Array.isArray(old))) return false
    const a = old as ArrayLike<unknown>, b = next as ArrayLike<unknown>
    if (a.length !== b.length) return false
    for (let i = 0; i < b.length; i++) if (a[i] !== b[i] && !sameValue(a[i], b[i], notes)) return false
    return true
  }
  const a = old as Record<string, unknown>, b = next as Record<string, unknown>
  for (const key in b) if (!sameValue(a[key], b[key], notes)) return false
  if (!notes) for (const key in a) if (a[key] !== undefined && !(key in b)) return false
  return true
}

/** The same for two lists of 32 bit numbers, word by word: a world's ground is millions of them, and asking each through the general case took 70 ms a stroke. */
function sameBits(old: Float32Array | Uint32Array, next: Float32Array | Uint32Array): boolean {
  const n = old.length
  if (n !== next.length) return false
  const a = bitsOf(old), b = bitsOf(next)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false
  return true
}

/** And for the corners of the far ground's triangles. */
function sameShorts(old: Uint16Array, next: Uint16Array): boolean {
  if (old.length !== next.length) return false
  for (let i = 0; i < old.length; i++) if (old[i] !== next[i]) return false
  return true
}

const bitsOf = (v: Float32Array | Uint32Array): Int32Array => new Int32Array(v.buffer, v.byteOffset, v.length)

/** True when changed ground, or ground beside it, was or is at or under `level`: a shore moved. */
export function movedShore(changed: GroundTiles, data: TerrainData, level: number): boolean {
  if (changed.lowest <= level) return true
  // Only the ground of those places is read: asking of every sample in the world took 20 ms at a phone's speed, twice a stroke (#542).
  const n = data.resolution, near = changed.widened(), perSample = SIDE * data.cell / data.size
  const column = Int32Array.from({ length: n }, (_, i) => wrap(Math.floor(i * perSample)))
  for (let j = 0; j < n; j++) {
    const row = column[j] * SIDE
    for (let i = 0, k = j * n; i < n; i++, k++) if (near[row + column[i]] && data.heights[k] <= level) return true
  }
  return false
}

/** Where two plantings of one world differ: rows of `stride` numbers that start with x, y, z. */
export function movedThings(old: ArrayLike<number>, next: ArrayLike<number>, stride: number, size: number): GroundTiles {
  const out = new GroundTiles(size)
  if (old === next) return out
  const rows = new Map<number, number[]>()
  // Rows are found by where they stand: x to the millimetre, then z.
  const key = (a: ArrayLike<number>, i: number): number => Math.round(a[i] * 1000) * 67108864 + Math.round(a[i + 2] * 1000)
  for (let i = 0; i < old.length; i += stride) {
    const k = key(old, i), at = rows.get(k)
    if (at) at.push(i); else rows.set(k, [i])
  }
  for (let i = 0; i < next.length; i += stride) {
    const at = rows.get(key(next, i))
    const same = at?.findIndex(o => { for (let c = 0; c < stride; c++) if (old[o + c] !== next[i + c]) return false; return true }) ?? -1
    if (same >= 0) at!.splice(same, 1)
    else out.mark(next[i], next[i + 2])
  }
  for (const at of rows.values()) for (const i of at) out.mark(old[i], old[i + 2])
  return out
}

/** Where a world's pools and rivers differ from what they were. Null when its lake does: that is seen from everywhere. */
export function movedWater(old: LavaFeatures, next: LavaFeatures, size: number): GroundTiles | null {
  if (!sameValue(old.lake, next.lake, true)) return null
  const out = new GroundTiles(size)
  const disc = ({ x, z, radius }: LavaPool) => {
    const step = size / SIDE, n = Math.ceil(radius / step)
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.hypot(i, j) * step < radius + step) out.mark(x + i * step, z + j * step)
  }
  const missing = <T>(from: readonly T[], among: readonly T[]) => from.filter(a => !among.some(b => sameValue(a, b, true) && sameValue(b, a, true)))
  for (const [a, b] of [[old, next], [next, old]]) {
    for (const pool of missing(a.pools, b.pools)) disc(pool)
    for (const { points, width, pool, source } of missing(a.rivers, b.rivers)) {
      for (const { x, z } of points) disc({ x, z, radius: width, surface: 0 })
      disc(pool)
      if (source) disc(source)
    }
  }
  return out
}

/** The world's ground, noting every place it is asked about from `ask()` until `settle()`: what a plan was made from. */
export class NotingSampler extends HeightSampler {
  private asked = new GroundTiles(1)
  private noting = false
  /** Begin a new list of places, for whoever plans next. */
  ask(): GroundTiles {
    this.noting = true
    return this.asked = new GroundTiles(this.data.size)
  }
  settle(): void { this.noting = false }
  /**
   * Make something, and list what it asked about by itself: whoever is noted now asked about that too. No list while nobody is,
   * unless `always`, for a search in play. What others ask of this ground between its slices is not on its list.
   */
  *during<T>(make: () => Generator<SliceStep, T>, always = false): Generator<SliceStep, { made: T; asked?: GroundTiles }> {
    if (!this.noting && !always) return { made: yield* make() }
    const asked = new GroundTiles(this.data.size), job = make()
    const slice = <R>(work: () => R): R => {
      const outer = this.asked, noting = this.noting
      this.asked = asked
      this.noting = true
      try { return work() } finally { this.asked = outer; this.noting = noting }
    }
    try {
      for (;;) {
        const step = slice(() => job.next())
        if (step.done) return { made: step.value, asked }
        yield step.value
      }
    } finally {
      // Closed early, it puts away what it had made.
      slice(() => job.return(undefined as T))
      if (this.noting) this.asked.add(asked)
    }
  }
  /** As if every place in `asked` had been asked about again. */
  recall(asked: GroundTiles): void { if (this.noting) this.asked.add(asked) }
  /** A place asked about in some other way: what grows or flows there. With `reach`, all the ground that far round it. */
  override note(x: number, z: number, reach = 0): void {
    if (!this.noting) return
    this.asked.mark(x, z)
    if (reach > 0) this.asked.cover(x, z, reach)
  }
  override heightAt(x: number, z: number): number {
    if (this.noting) this.asked.mark(x, z)
    return super.heightAt(x, z)
  }
  override normalAt<T extends { x: number; y: number; z: number }>(x: number, z: number, out: T): T {
    if (this.noting) this.asked.mark(x, z)
    return super.normalAt(x, z, out)
  }
  override heightAndNormalAt<T extends { x: number; y: number; z: number }>(x: number, z: number, out: T): number {
    if (this.noting) this.asked.mark(x, z)
    return super.heightAndNormalAt(x, z, out)
  }
  override sample(ix: number, iz: number): number {
    if (this.noting) this.asked.mark(ix * this.data.cell - this.data.size / 2, iz * this.data.cell - this.data.size / 2)
    return super.sample(ix, iz)
  }
}
