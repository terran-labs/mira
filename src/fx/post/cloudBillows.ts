/**
 * Billows for the low cloud deck (#954): the shape noise's volume with round heads baked onto the clouds in it, for
 * `post.cloudShape` 2 and 3 (cloudRelief.ts). The march reads this one volume where it would read the shape noise, so
 * billows cost no texture read, no step and no pass. 64^3 RGBA8, 1 MB:
 *
 *   R  the plain cloud: the shape already creased by its cells, as cloudStrata.ts works it out from the shape noise
 *   G  the same cloud with heads of about 64 m on it
 *   B  and with lumps of about 32 m on the heads
 *   A  how deep a place lies between heads and lumps: 0 at the middle of one, 1 at the bottom of a crease
 *
 * Every head is a ball round a point scattered one to a cell, as large as the point lies deep in the cloud, for
 * whatever threshold the cloud is cut at. Two things are held, whatever the balls do:
 *
 *   cover  Values are swapped rank for rank with the plain cloud's, so as much of the volume is over any threshold
 *          as was. Round clouds of the same volume stand over a little less ground, so thin cloud gets `more`.
 *   place  No place gets more than the plain cloud holds within REACH of it: new cloud stands next to old.
 *
 * The ground's cloud shadow and the painted decks go on reading the plain cloud. Nothing is downloaded: the volume is
 * a pure function of the shape noise, baked when the first graph that has billows is built, behind the entry cover or
 * the settings veil, and kept for the life of the page.
 *
 * Shape 3 adds knobs of about 16 m to the outline (`knobbed`). They are too fine for this volume, whose voxels are 8 m,
 * and come from the detail noise, which the march reads near cloud anyway.
 */
import { Data3DTexture, LinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three/webgpu'
import { SHAPE_SIZE, cloudAtlas } from './cloudAtlas'
import { CREASE_CUT, type Arithmetic } from './cloudRelief'

/** cells: to the tile's side. radius: of a ball, in cells. steep: noise from its middle to its rim. lift: how much of that a middle on the cloud's surface starts with. */
interface Balls { cells: number; radius: number; steep: number; lift: number }
/**
 * sink: how far the cloud between balls is let down, which opens the creases. more: how much more volume the thinnest
 * cloud gets. back: what half faded billows lose of thin cloud and are given back (billowBlend).
 */
export interface Billows { heads: Balls; lumps: Balls; sink: number; more: number; back: number }
export const BILLOWS: Readonly<Billows> = {
  heads: { cells: 8, radius: 0.72, steep: 0.5, lift: 0.4 }, lumps: { cells: 16, radius: 0.72, steep: 0.2, lift: 0.4 }, sink: 0.05, more: 1.03, back: 0.06,
}
/**
 * The knobs of post.cloudShape 3. move: how far the whole range of the detail noise's 16 m cells moves the cloud's
 * edge, in the noise's units; less: what is taken off to keep thin cloud's volume; fold: how dark the hollows between them get;
 * fade: how fast they go flat as a pixel outgrows them, as CELL_FADE and twice as fast as lumps, which are twice their size.
 */
export const KNOBS = { move: 0.2, less: 0.003, fold: 0.6, fade: 60 } as const
/** How far new cloud may stand from old, in voxels of 8 m. */
export const REACH = 2
/** The bytes of R, G and B run from BODY_LOW over BODY_SPAN. A place under 0.2 is never cloud, whatever the cover. */
export const BODY_LOW = 0.2, BODY_SPAN = 1.1
const BINS = 4096, BIN_LOW = -0.4, BIN_SPAN = 1.8
const toBin = (v: number): number => Math.max(0, Math.min(BINS - 1, Math.floor((v - BIN_LOW) * (BINS / BIN_SPAN)))), ofBin = (b: number): number => BIN_LOW + (b + 0.5) * (BIN_SPAN / BINS)

/** The plain cloud, a voxel: the shape noise creased by its own cells, as the march has it. */
export function plainCloud(shape: Uint8Array): Float32Array {
  const out = new Float32Array(shape.length / 4)
  for (let i = 0, o = 0; i < out.length; i++, o += 4) {
    const cells = (shape[o + 1] * 0.625 + shape[o + 2] * 0.25 + shape[o + 3] * 0.125) / 255
    out[i] = shape[o] / 255 - (1 - cells) * CREASE_CUT + CREASE_CUT * 0.5
  }
  return out
}

/** The highest value within REACH voxels of each. */
function highestNear(src: Float32Array, n: number): Float32Array {
  const wrap = n - 1, rows: Float32Array[] = [src]
  // Along a row first, by each half width a ball needs, then the rows together.
  for (let a = 1; a <= REACH; a++) {
    const last = rows[a - 1], to = new Float32Array(src.length)
    for (let row = 0; row < src.length; row += n) for (let x = 0; x < n; x++) to[row + x] = Math.max(last[row + x], src[row + (x + a & wrap)], src[row + (x - a & wrap)])
    rows.push(to)
  }
  const out = Float32Array.from(rows[REACH])
  for (let c = -REACH; c <= REACH; c++) for (let b = -REACH; b <= REACH; b++) {
    const room = REACH * REACH - b * b - c * c
    if (room < 0 || (b === 0 && c === 0)) continue
    const from = rows[Math.floor(Math.sqrt(room))]
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) {
      const to = (z * n + y) * n, at = ((z + c & wrap) * n + (y + b & wrap)) * n
      for (let x = 0; x < n; x++) if (from[at + x] > out[to + x]) out[to + x] = from[at + x]
    }
  }
  return out
}

/**
 * `field` with balls on it, and `field` let down by `sink` where none stands over it. `open` takes how near the middle
 * of a ball each place is: 1 there, 0 from the rim out.
 */
function heaped(field: Float32Array, n: number, balls: Balls, sink: number, seed: number, open: Float32Array): Float32Array {
  const wrap = n - 1, size = n / balls.cells, top = new Float32Array(field.length).fill(-9)
  let s = seed | 0
  const random = (): number => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const valueAt = (x: number, y: number, z: number): number => {
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z), tx = x - x0, ty = y - y0, tz = z - z0
    let v = 0
    for (let c = 0; c < 8; c++) {
      v += (c & 1 ? tx : 1 - tx) * (c & 2 ? ty : 1 - ty) * (c & 4 ? tz : 1 - tz) * field[((z0 + (c >> 2) & wrap) * n + (y0 + (c >> 1 & 1) & wrap)) * n + (x0 + (c & 1) & wrap)]
    }
    return v
  }
  for (let k = 0; k < balls.cells; k++) for (let j = 0; j < balls.cells; j++) for (let i = 0; i < balls.cells; i++) {
    const cx = (i + 0.1 + 0.8 * random()) * size - 0.5, cy = (j + 0.1 + 0.8 * random()) * size - 0.5, cz = (k + 0.1 + 0.8 * random()) * size - 0.5
    const r = balls.radius * size * (0.8 + 0.4 * random()), middle = valueAt(cx, cy, cz) + balls.steep * balls.lift, inv = 1 / (r * r)
    // Past its rim a ball goes on falling, so it still shapes cloud thicker than it is.
    const far = r * 1.5
    for (let z = Math.ceil(cz - far); z <= cz + far; z++) for (let y = Math.ceil(cy - far); y <= cy + far; y++) {
      const across = (y - cy) ** 2 + (z - cz) ** 2, left = far * far - across
      if (left < 0) continue
      const half = Math.sqrt(left), row = ((z & wrap) * n + (y & wrap)) * n
      for (let x = Math.ceil(cx - half); x <= cx + half; x++) {
        const q = ((x - cx) ** 2 + across) * inv, o = row + (x & wrap), h = middle - balls.steep * q
        if (h > top[o]) top[o] = h
        if (1 - q > open[o]) open[o] = 1 - q
      }
    }
  }
  for (let i = 0; i < top.length; i++) if (top[i] <= field[i]) top[i] = field[i] - sink
  return top
}

/**
 * Hands out values, the highest first, `counts` of them to a bin: each to the place whose `field` is highest of those
 * whose `most` (a bin) allows it. So as much is over every threshold as `counts` says, and none of it out of bounds.
 */
function handedOut(field: Float32Array, counts: Uint32Array, most: Uint16Array): Float32Array {
  const n = field.length, out = new Float32Array(n), NONE = 0xffffffff
  // Places by their bound, and those already allowed by their field: lists threaded through two arrays.
  const byBound = new Uint32Array(BINS).fill(NONE), waiting = new Uint32Array(BINS).fill(NONE), next = new Uint32Array(n)
  for (let i = n - 1; i >= 0; i--) { next[i] = byBound[most[i]]; byBound[most[i]] = i }
  let highest = 0
  for (let bin = BINS - 1; bin >= 0; bin--) {
    for (let i = byBound[bin]; i !== NONE;) {
      const after = next[i], b = toBin(field[i])
      next[i] = waiting[b]; waiting[b] = i
      if (b > highest) highest = b
      i = after
    }
    const value = ofBin(bin)
    for (let k = counts[bin]; k > 0; k--) {
      while (highest > 0 && waiting[highest] === NONE) highest--
      const i = waiting[highest]
      if (i === NONE) break
      waiting[highest] = next[i]; out[i] = value
    }
  }
  return out
}

/** The billows as the texture's bytes. */
export function bakeCloudBillows(shape: Uint8Array, how: Billows, n = SHAPE_SIZE): Uint8Array {
  const plain = plainCloud(shape), len = plain.length, near = highestNear(plain, n), most = new Uint16Array(len), counts = new Uint32Array(BINS), fuller = new Uint32Array(BINS)
  for (let i = 0; i < len; i++) { counts[toBin(plain[i])]++; most[i] = toBin(near[i]) }
  // Thin cloud, which is the highest values, gets `more` of the volume; from 0.62 down cloud keeps what it had.
  for (let bin = BINS - 1, over = 0, given = 0; bin >= 0; bin--) {
    over += counts[bin]
    const t = Math.max(0, Math.min(1, (ofBin(bin) - 0.62) / 0.16)), end = Math.min(len, Math.floor(over * (1 + (how.more - 1) * t * t * (3 - 2 * t))))
    if (end > given) { fuller[bin] = end - given; given = end }
  }
  const openHeads = new Float32Array(len), openLumps = new Float32Array(len)
  const heads = handedOut(heaped(plain, n, how.heads, how.sink, 954, openHeads), fuller, most)
  const lumps = handedOut(heaped(heads, n, how.lumps, how.sink * 0.5, 955, openLumps), fuller, most)
  const data = new Uint8Array(len * 4), byte = (v: number): number => Math.max(0, Math.min(255, Math.round((v - BODY_LOW) * (255 / BODY_SPAN))))
  for (let i = 0, o = 0; i < len; i++, o += 4) {
    data[o] = byte(plain[i]); data[o + 1] = byte(heads[i]); data[o + 2] = byte(lumps[i])
    data[o + 3] = Math.round((1 - openHeads[i] * 0.55 - openLumps[i] * 0.45) * 255)
  }
  return data
}

/**
 * The cloud with `k1` of its heads and `k2` of its lumps in. Two fields mixed vary less than either, and thin cloud,
 * their highest values, would be lost half way: `back` returns it. The one formula, for the march's nodes and for numbers.
 */
export function billowBlend<T>(m: Arithmetic<T>, plain: T, heads: T, lumps: T, k1: T, k2: T, back: number): T {
  const mixed = m.add(m.add(plain, m.mul(m.sub(heads, plain), k1)), m.mul(m.sub(lumps, heads), k2))
  const half = (k: T): T => m.mul(k, m.sub(m.of(1), k))
  return m.add(m.mul(m.sub(mixed, m.of(0.5)), m.add(m.of(1), m.mul(m.add(half(k1), m.mul(half(k2), m.of(0.5))), m.of(back)))), m.of(0.5))
}

/** The average of the detail noise's 16 m cells, 0 to 1: knobs give as much as they take. */
export function knobMean(detail: Uint8Array): number {
  let sum = 0
  for (let o = 1; o < detail.length; o += 4) sum += detail[o]
  return sum / (detail.length / 4 * 255)
}
/** The cloud with `share` of its knobs in: `cell` is the detail noise's 16 m cell less its average. For the march's nodes and for numbers. */
export function knobbed<T>(m: Arithmetic<T>, body: T, cell: T, share: T): T {
  return m.add(body, m.mul(m.sub(m.mul(cell, m.of(KNOBS.move)), m.of(KNOBS.less)), share))
}
/**
 * How post.cloudKnobHold ties the knobs to a cloud. Loose bits came from places just short of being cloud: a knob there
 * stands alone in clear air. A place's nearest billow is told from what the march has read: the cloud falls from its
 * middle, where the crease is 0, to its rim, and body + crease * ball guesses what the middle holds, wherever in it the
 * place lies. One whose middle is no cloud has no knobs, and they are whole on one whose middle is `over` past what cloud
 * needs. So a small puff stays a smooth puff, and most of the bits that knobs made in clear air are gone.
 *
 * Chosen by eye, 25 December 2026, from matched stills over Alpine with every knob, with `ball` at 0.15 and at 0.1. Every
 * knob left a trail of crumbs beside a cloud; 0.1 left the fewest and kept the torn outline. Counted on one 512 m tile at five covers, the
 * bits apart from any cloud are 92 on shape 2's smooth cloud, 128 with every knob, 108 at 0.15 and 103 at 0.1, which keeps
 * eight tenths of the knobs' work.
 */
export const KNOB_HOLD = { ball: 0.1, over: 0.08 } as const
/** The share of the knobs the outline takes, 1 with `hold` at 0. The hollows between them are shaded whole either way. */
export function knobsKept<T>(m: Arithmetic<T>, body: T, crease: T, need: T, hold: T): T {
  const proud = m.sub(m.add(body, m.mul(crease, m.of(KNOB_HOLD.ball))), need)
  return m.sub(m.of(1), m.mul(hold, m.sub(m.of(1), m.clamp01(m.mul(proud, m.of(1 / KNOB_HOLD.over))))))
}

let baked: Data3DTexture | null = null
/** The billows for post.cloudShape 2 and 3, made on first call and shared by every cloud graph after it. */
export function cloudBillows(): Data3DTexture {
  if (baked) return baked
  cloudAtlas()
  const from = performance.now(), t = new Data3DTexture(bakeCloudBillows(cloudAtlas().shape.image.data as Uint8Array, BILLOWS), SHAPE_SIZE, SHAPE_SIZE, SHAPE_SIZE)
  t.format = RGBAFormat; t.type = UnsignedByteType
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping
  t.minFilter = t.magFilter = LinearFilter
  t.generateMipmaps = false
  t.unpackAlignment = 1
  t.name = 'Cloud billows'
  t.needsUpdate = true
  // A User Timing entry beside the noise's own, so a trace and the tools can read its cost.
  try { performance.measure('cloud-billow-bake', { start: from, duration: performance.now() - from }) } catch { /* an engine without User Timing */ }
  return baked = t
}
