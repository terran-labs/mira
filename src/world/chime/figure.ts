/**
 * The Chime's writing (issue 1095): the figure a sung note shakes into ash on a glass plate.
 *
 * The court's three outer drums use circular modes (drum.ts). The other plates
 * use a square membrane with free edges. It has a ladder of resonances, each
 * with a pattern of still lines (the figures Chladni found with sand and a violin bow). A note
 * drives every resonance by how close it is in pitch, and the plate's motion is their sum. Ash
 * leaves the glass that moves and stays on the glass that is still, so the figure is where that
 * sum is zero. A chord is several notes at once, sung in step: their motions add, and the still
 * lines of that sum are a figure that belongs to none of them.
 *
 * The figure is a pure function of the plate's tuning and the frequencies, in plain arithmetic,
 * so the same note writes the same sign on every device and for every player in a room.
 *
 * The laboratory, the world and the tests share this file.
 */
import { GRID, driveDrum, drumMotion, type DrumVoice } from './drum'

/** A note driving a plate: a plain frequency and how loud it is, 0..1. */
export interface PlateNote { hz: number; gain: number }

/** At most this many notes drive a plate at once; the loudest are kept. */
export const MAX_NOTES = 4
/** Numbers per note in `Figure.data`: n1, m1, n2, m2, c1, c2, s1, s2. */
export const NOTE_STRIDE = 8
/** The highest count of still lines across the plate in one direction, so no line is too fine to read. */
export const MODE_CAP = 7
/** How sharply a resonance answers: higher, and a note excites its nearest resonance alone. */
const RESONANCE_Q = 30

/**
 * One resonance: its pattern is cos(n pi x) cos(m pi y) + s cos(m pi x) cos(n pi y) over the
 * plate's unit square. `s` is +1 or -1 for the two ways a pair combines, 0 when n equals m.
 */
export interface PlateMode { n: number; m: number; s: number; hz: number }

/** A plate's tuning: its resonances and the range of pitch it answers without folding. */
export interface PlateTuning { seed: number; modes: readonly PlateMode[]; lo: number; hi: number; drum?: DrumVoice }

/**
 * What the ash does for a set of notes. `data` holds, for each of `count` notes, the two
 * resonances that answer it most strongly and their weights (NOTE_STRIDE numbers a note), with
 * gains folded in so one note's energy is 0..1 (a chord's, up to its count of notes). `count` 0 is a silent plate: the ash lies loose.
 */
export interface Figure { key: string; count: number; data: Float64Array }

function hashUnit(a: number, b: number): number {
  // An integer hash in 32 bits, the same on every engine: no Math.sin, no float drift.
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

/**
 * The tuning of a plate blown by the tribe with this seed. Pitch rises as n squared plus m
 * squared, as on a real plate; the seed moves the fundamental and how far each pair of
 * resonances splits, so two tribes write the same note differently. One world uses one seed.
 */
export function plateTuning(seed: number): PlateTuning {
  const s = Number.isFinite(seed) ? Math.round(seed) | 0 : 0
  const f0 = 12.5 + 2.5 * hashUnit(s, 1)
  const modes: PlateMode[] = []
  for (let n = 1; n <= MODE_CAP; n++) {
    for (let m = 0; m <= n; m++) {
      if (n + m < 2) continue
      const q = n * n + m * m
      const drift = (hashUnit(s, 100 + n * 16 + m) - 0.5) * 0.3
      if (n === m) {
        modes.push({ n, m, s: 0, hz: f0 * (q + drift) })
      } else {
        const split = 0.18 + 0.25 * hashUnit(s, 400 + n * 16 + m)
        modes.push({ n, m, s: 1, hz: f0 * (q + drift - split) })
        modes.push({ n, m, s: -1, hz: f0 * (q + drift + split) })
      }
    }
  }
  return { seed: s, modes, lo: f0 * 7, hi: f0 * 74 }
}

/** A pitch brought into the plate's range by octaves: a plate answers a low engine an octave up. */
export function foldPitch(hz: number, tuning: PlateTuning): number {
  if (!Number.isFinite(hz) || !(hz > 0)) return 0
  let f = hz
  if (f < tuning.lo) f *= Math.pow(2, Math.ceil(Math.log2(tuning.lo / f)))
  else if (f > tuning.hi) f /= Math.pow(2, Math.ceil(Math.log2(f / tuning.hi)))
  return Number.isFinite(f) && f > 0 ? Math.min(tuning.hi, Math.max(tuning.lo, f)) : 0
}

const SILENT: Figure = Object.freeze({ key: '', count: 0, data: new Float64Array(MAX_NOTES * NOTE_STRIDE) })

/** The figure for these notes on this plate. Bad notes are dropped; none left is a silent plate. */
export function figureFor(tuning: PlateTuning, notes: readonly PlateNote[] | null | undefined): Figure {
  const kept: { hz: number; gain: number }[] = []
  if (notes) {
    for (const note of notes) {
      if (!note) continue
      const hz = foldPitch(note.hz, tuning)
      const gain = Number.isFinite(note.gain) ? Math.min(1, Math.max(0, note.gain)) : 0
      // Rounded so two clients that heard the same note a hair apart still write one sign.
      if (hz > 0 && gain > 0.005) kept.push({ hz: Math.round(hz * 100) / 100, gain: Math.round(gain * 100) / 100 })
    }
  }
  if (!kept.length) return SILENT
  kept.sort((a, b) => b.gain - a.gain || a.hz - b.hz)
  if (kept.length > MAX_NOTES) kept.length = MAX_NOTES
  kept.sort((a, b) => a.hz - b.hz || a.gain - b.gain)

  // One note moves the glass fully. A chord is levelled by its notes' combined power, so its lines are as fine as one note's.
  let power = 0
  for (const k of kept) power += k.gain * k.gain
  const level = 1 / Math.sqrt(power)
  const data = new Float64Array(MAX_NOTES * NOTE_STRIDE)
  const modes = tuning.modes
  let key = `${tuning.seed}`
  if (tuning.drum && kept.length === 1) {
    const { index, pitch } = tuning.drum
    driveDrum(data, tuning.drum, kept[0].hz)
    return { key: `${key}|drum:${index}:${pitch}:${kept[0].hz}`, count: 1, data }
  }
  for (let i = 0; i < kept.length; i++) {
    const { hz, gain } = kept[i]
    key += `|${hz}:${gain}`
    // The two resonances that answer this pitch most strongly. Damping keeps the answer finite
    // when the pitch sits exactly on a resonance.
    let a = -1, b = -1, ampA = 0, ampB = 0
    for (let k = 0; k < modes.length; k++) {
      const r = hz / modes[k].hz
      const d = 1 - r * r
      const amp = 1 / Math.sqrt(d * d + (r / RESONANCE_Q) * (r / RESONANCE_Q))
      if (amp > ampA) { b = a; ampB = ampA; a = k; ampA = amp } else if (amp > ampB) { b = k; ampB = amp }
    }
    const o = i * NOTE_STRIDE
    const total = ampA + ampB
    const weight = (k: number, amp: number): number => {
      if (k < 0 || !(total > 0)) return 0
      const mode = modes[k]
      // Above its resonance a plate moves against the push: the sign flips.
      const phase = hz <= mode.hz ? 1 : -1
      // A pair pattern reaches 2, a single one 1: scaled so every pattern peaks at 1.
      return phase * (amp / total) * (mode.s === 0 ? 1 : 0.5) * gain * level
    }
    if (a >= 0) { data[o] = modes[a].n; data[o + 1] = modes[a].m; data[o + 6] = modes[a].s }
    if (b >= 0) { data[o + 2] = modes[b].n; data[o + 3] = modes[b].m; data[o + 7] = modes[b].s }
    data[o + 4] = weight(a, ampA)
    data[o + 5] = weight(b, ampB)
  }
  for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) return SILENT
  return { key, count: kept.length, data }
}

/**
 * How hard the glass moves at (x, y) on the plate's unit square: 0 still, up to 1 for each note
 * sounding. The notes' motions add before they are squared; adding their energies instead leaves
 * a chord still only at points, and its ash in dots. The shaders compute the same sum.
 */
export function energyAt(figure: Figure, x: number, y: number): number {
  const d = figure.data, px = Math.PI * x, py = Math.PI * y
  if (d[0] < 0) {
    const u = Math.max(0, Math.min(1, x)) * GRID, v = Math.max(0, Math.min(1, y)) * GRID
    const i = Math.min(GRID-1, Math.floor(u)), j = Math.min(GRID-1, Math.floor(v))
    const row = (k: number) => drumMotion(d, k) * (1 - (u-i)) + drumMotion(d, k+1) * (u-i)
    const at = j * (GRID+1) + i
    return (row(at) * (1 - (v-j)) + row(at+GRID+1) * (v-j)) ** 2
  }
  let moved = 0
  for (let i = 0; i < figure.count; i++) {
    const o = i * NOTE_STRIDE
    const n1 = d[o], m1 = d[o + 1], n2 = d[o + 2], m2 = d[o + 3]
    moved += d[o + 4] * (Math.cos(n1 * px) * Math.cos(m1 * py) + d[o + 6] * Math.cos(m1 * px) * Math.cos(n1 * py))
      + d[o + 5] * (Math.cos(n2 * px) * Math.cos(m2 * py) + d[o + 7] * Math.cos(m2 * px) * Math.cos(n2 * py))
  }
  return moved * moved
}

/** Ash keeps inside this share of the plate, clear of the rolled rim. */
export const ASH_REACH = 0.9
/** 1 at the outline, less inside: the circular rim. */
export function plateRadius(u: number, v: number): number {
  return Math.hypot(u, v)
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Numbers per grain in `grainHomes`: u, v (plate coordinates, -1..1), and two seeds 0..1. */
export const HOME_STRIDE = 4

/** Where `count` grains of ash lie when the plate is silent: scattered evenly, inside the rim. */
export function grainHomes(count: number, seed: number): Float32Array {
  const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  const out = new Float32Array(n * HOME_STRIDE)
  const next = mulberry((Number.isFinite(seed) ? Math.round(seed) : 0) ^ 0x1095)
  for (let i = 0; i < n; i++) {
    let u = 0, v = 0
    for (let tries = 0; tries < 16; tries++) {
      u = (next() * 2 - 1) * ASH_REACH
      v = (next() * 2 - 1) * ASH_REACH
      if (plateRadius(u, v) <= ASH_REACH) break
      u = v = 0
    }
    const o = i * HOME_STRIDE
    out[o] = u; out[o + 1] = v; out[o + 2] = next(); out[o + 3] = next()
  }
  return out
}

const cosTable = new Float64Array((MODE_CAP + 1) * (GRID + 1))
for (let k = 0; k <= MODE_CAP; k++) for (let i = 0; i <= GRID; i++) cosTable[k * (GRID + 1) + i] = Math.cos(k * Math.PI * i / GRID)
const energyGrid = new Float64Array((GRID + 1) * (GRID + 1))

function sampleGrid(x: number, y: number): number {
  const gx = Math.min(GRID - 1e-9, Math.max(0, x * GRID)), gy = Math.min(GRID - 1e-9, Math.max(0, y * GRID))
  const ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy
  const row = iy * (GRID + 1) + ix
  const a = energyGrid[row], b = energyGrid[row + 1], c = energyGrid[row + GRID + 1], d = energyGrid[row + GRID + 2]
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy
}

/** Numbers per grain in `settleGrains`' result: u, v where it comes to rest, and how hard the glass moved under its home, 0..1. */
export const REST_STRIDE = 3

/**
 * Where each grain comes to rest under this figure: it walks downhill from its home to the
 * nearest still glass, as sand does on a ringing plate. A silent plate leaves every grain home.
 * Runs once when a note changes, not every frame: a few milliseconds for thousands of grains.
 */
export function settleGrains(figure: Figure, homes: Float32Array, out?: Float32Array): Float32Array {
  const count = Math.floor(homes.length / HOME_STRIDE)
  const rest = out && out.length >= count * REST_STRIDE ? out : new Float32Array(count * REST_STRIDE)
  if (figure.count === 0) {
    for (let i = 0; i < count; i++) {
      rest[i * REST_STRIDE] = homes[i * HOME_STRIDE]
      rest[i * REST_STRIDE + 1] = homes[i * HOME_STRIDE + 1]
      rest[i * REST_STRIDE + 2] = 0
    }
    return rest
  }
  const d = figure.data, W = GRID + 1
  energyGrid.fill(0)
  if (d[0] < 0) {
    for (let i = 0; i < energyGrid.length; i++) energyGrid[i] = drumMotion(d, i)
  } else for (let n = 0; n < figure.count; n++) {
    const o = n * NOTE_STRIDE
    const n1 = d[o] * W, m1 = d[o + 1] * W, n2 = d[o + 2] * W, m2 = d[o + 3] * W
    const c1 = d[o + 4], c2 = d[o + 5], s1 = d[o + 6], s2 = d[o + 7]
    for (let iy = 0; iy <= GRID; iy++) {
      for (let ix = 0; ix <= GRID; ix++) {
        energyGrid[iy * W + ix] += c1 * (cosTable[n1 + ix] * cosTable[m1 + iy] + s1 * cosTable[m1 + ix] * cosTable[n1 + iy])
          + c2 * (cosTable[n2 + ix] * cosTable[m2 + iy] + s2 * cosTable[m2 + ix] * cosTable[n2 + iy])
      }
    }
  }
  for (let i = 0; i < energyGrid.length; i++) energyGrid[i] *= energyGrid[i]
  const h = 1 / GRID
  const stray = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    const ho = i * HOME_STRIDE
    let x = homes[ho] * 0.5 + 0.5, y = homes[ho + 1] * 0.5 + 0.5
    const loud = Math.min(1, Math.sqrt(Math.max(0, sampleGrid(x, y))) * 1.5)
    for (let step = 0; step < 14; step++) {
      const e = sampleGrid(x, y)
      const gx = (sampleGrid(x + h, y) - sampleGrid(x - h, y)) / (2 * h)
      const gy = (sampleGrid(x, y + h) - sampleGrid(x, y - h)) / (2 * h)
      // A Newton step toward the still line, held short so a grain creeps and never leaps a line.
      // The floor under the slope keeps the step finite where the glass is level.
      const scale = e / (gx * gx + gy * gy + 0.05)
      let dx = -gx * scale, dy = -gy * scale
      const len = Math.sqrt(dx * dx + dy * dy)
      if (len > 0.03) { dx *= 0.03 / len; dy *= 0.03 / len }
      x = Math.min(0.995, Math.max(0.005, x + dx))
      y = Math.min(0.995, Math.max(0.005, y + dy))
    }
    // A little of its own scatter, so a line of ash has a soft width and is not a wire.
    let u = x * 2 - 1 + (homes[ho + 2] - 0.5) * 0.034, v = y * 2 - 1 + (homes[ho + 3] - 0.5) * 0.034
    const ro = i * REST_STRIDE
    if (!(plateRadius(u, v) <= ASH_REACH)) stray[i] = 1
    rest[ro] = Number.isFinite(u) ? u : homes[ho]
    rest[ro + 1] = Number.isFinite(v) ? v : homes[ho + 1]
    rest[ro + 2] = Number.isFinite(loud) ? loud : 0
  }
  // A grain whose nearest line runs off the plate would pile up at the rim, where the sign has no
  // line. It joins the ash of a neighbour that found one, the nearest home of a fixed sample.
  const stride = Math.max(1, Math.floor(count / 97))
  for (let i = 0; i < count; i++) {
    if (!stray[i]) continue
    const hu = homes[i * HOME_STRIDE], hv = homes[i * HOME_STRIDE + 1], ro = i * REST_STRIDE
    let best = -1, nearest = Infinity
    for (let j = i % stride; j < count; j += stride) {
      if (stray[j]) continue
      const du = homes[j * HOME_STRIDE] - hu, dv = homes[j * HOME_STRIDE + 1] - hv, d = du * du + dv * dv
      if (d < nearest) { nearest = d; best = j }
    }
    if (best >= 0) {
      rest[ro] = rest[best * REST_STRIDE] + (homes[i * HOME_STRIDE + 2] - 0.5) * 0.034
      rest[ro + 1] = rest[best * REST_STRIDE + 1] + (homes[i * HOME_STRIDE + 3] - 0.5) * 0.034
    }
    const r = plateRadius(rest[ro], rest[ro + 1])
    if (r > ASH_REACH) { rest[ro] *= ASH_REACH / r; rest[ro + 1] *= ASH_REACH / r }
  }
  return rest
}

/** Equal tempered pitch, `semitones` above 220 Hz. */
export function pitchOf(semitones: number): number {
  return 220 * Math.pow(2, (Number.isFinite(semitones) ? semitones : 0) / 12)
}

/**
 * A tribe's word for this seed: three notes of a five note scale, as semitones above 220 Hz,
 * no two alike. Sung one at a time they are three signs; sung together, the word.
 */
export function wordFor(seed: number, index = 0): number[] {
  const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21]
  const next = mulberry(((Number.isFinite(seed) ? Math.round(seed) : 0) * 31 + index * 977) ^ 0xc41e)
  const out: number[] = []
  while (out.length < 3) {
    const pick = scale[Math.floor(next() * scale.length) % scale.length]
    if (!out.includes(pick)) out.push(pick)
  }
  return out.sort((a, b) => a - b)
}
