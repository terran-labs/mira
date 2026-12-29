/**
 * World arch (#993): the far world in its own colours.
 *
 * Each world has a colour grade the post chain lays over the finished frame after its tone map
 * (`src/fx/post/looks.ts`). The frame is this world's, so its grade falls on the opening too, and
 * a Desert night seen from Alpine came out slate blue. The picture is therefore handed to the frame
 * already bent the other way: through the frame's tone map and this world's grade it shows what the
 * same light shows through the far world's. Standing in the far world the two grades are one and
 * nothing is bent, so nothing shifts when the worlds change places behind the held view.
 *
 * Held as a small cube of colours read by the picture's own packed light, so it costs one read.
 * Pure: no three.js.
 */
import { params } from '../../../shared/params'
import { gradeFor, lookForScene, type Grade as PostGrade, type RGB } from '../../fx/post/looks'

/** Samples along each side of the cube. */
export const FAR_GRADE_SIDE = 17
/** The tone maps `post.toneMap` names. */
const ACES = 0, AGX = 1

const own = (id: string, fallback: number): number => {
  const v = Number(params.get(id)?.value)
  return Number.isFinite(v) ? v : fallback
}
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v)

interface Grade extends PostGrade { toe: number }

export const noGrade = (): Grade => ({ gain: [1, 1, 1], lift: [0, 0, 0], contrast: 0, saturation: 1, toe: 0 })
export function copyGrade(from: Grade, to: Grade): void {
  for (let i = 0; i < 3; i++) { to.gain[i] = from.gain[i]; to.lift[i] = from.lift[i] }
  to.contrast = from.contrast; to.saturation = from.saturation; to.toe = from.toe
}
const NONE = noGrade(), sliders = { contrast: 0, saturation: 1, warmth: 0 }

/** Whether the frame has no post chain to grade it: post effects off, or a quality level that has none (`plain`). */
export const unposted = (plain = false): boolean => plain || !own('post.on', 1)

/** The grade the post chain lays over a world's frame, with the player's own sliders. None where it is `unposted`. */
export function worldGrade(kind: number, look: number, plain = false, out: Grade = noGrade(), toe = 0): Grade {
  if (unposted(plain)) { copyGrade(NONE, out); return out }
  sliders.contrast = own('post.contrast', 0); sliders.saturation = own('post.saturation', 1); sliders.warmth = own('post.warmth', 0)
  gradeFor(lookForScene(kind, look, own('post.biomeLooks', 1)), own('post.look', 1), sliders, out)
  // Each side keeps its last tenth a little past halfway. A flicker of sky under a ledge
  // should not rebuild the colour cube on every frame.
  if (Math.abs(toe - out.toe) > 0.07) out.toe = Math.round(toe * 10) / 10
  return out
}

/** This frame's own, as the post chain is about to read it. */
export const frameGrade = (plain = false, out?: Grade, toe = 0): Grade => worldGrade(own('terrain.kind', 0), own('terrain.look', -1), plain, out, toe)

/** What a grey sees of a grade, as `skyAccessParams.ts` keeps the frame's. */
export function greyGrade(g: Grade): { gain: number; lift: number; contrast: number; toe: number } {
  const of = (c: RGB): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
  return { gain: of(g.gain), lift: of(g.lift), contrast: g.contrast, toe: g.toe }
}

/** The picture's packing (`FarView.ts` `encodeFar`), and its undoing. */
export const packFar = (v: number): number => Math.sqrt(v / (v + 1))
export const unpackFar = (s: number): number => { const q = s * s; return q / Math.max(1 - q, 1 / 64) }

type M3 = readonly [number, number, number, number, number, number, number, number, number]
const by = (m: M3, r: number, g: number, b: number, out: RGB): void => {
  out[0] = m[0] * r + m[1] * g + m[2] * b
  out[1] = m[3] * r + m[4] * g + m[5] * b
  out[2] = m[6] * r + m[7] * g + m[8] * b
}
function times(a: M3, b: M3): M3 {
  const out: number[] = []
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) out.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[j + 3] + a[i * 3 + 2] * b[j + 6])
  return out as unknown as M3
}
function undo(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m, A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, k = 1 / (a * A + b * B + c * C)
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k]
}
/** The x for which a rising function gives `y`, between `lo` and `hi`. */
function solve(f: (x: number) => number, y: number, lo: number, hi: number): number {
  for (let i = 0; i < 26; i++) { const mid = (lo + hi) / 2; if (f(mid) < y) lo = mid; else hi = mid }
  return (lo + hi) / 2
}
/** A rising function undone from a table of its answers between `from` and `to`: `solve` is too slow for every colour of a cube. */
function undone(f: (x: number) => number, lo: number, hi: number, from: number, to: number, cells = 1024): (y: number) => number {
  const table = Float64Array.from({ length: cells + 1 }, (_, i) => solve(f, from + (to - from) * i / cells, lo, hi)), per = cells / (to - from)
  return y => { const at = Math.min(cells, Math.max(0, (y - from) * per)), i = Math.min(cells - 1, at | 0); return table[i] + (table[i + 1] - table[i]) * (at - i) }
}

/** A tone map as three's own (`ToneMappingFunctions.js`): a mix of the channels, a curve on each, a mix back. `most`: the light past which it is all but white. */
interface Tone { into: M3; back: M3; undoInto: M3; undoBack: M3; curve(v: number): number; uncurve(v: number): number; most: number }
const tone = (into: M3, back: M3, most: number, curve: (v: number) => number, uncurve: (v: number) => number): Tone =>
  ({ into, back, undoInto: undo(into), undoBack: undo(back), most, curve, uncurve })

const TO_2020: M3 = [0.6274, 0.3293, 0.0433, 0.0691, 0.9195, 0.0113, 0.0164, 0.0880, 0.8956]
const FROM_2020: M3 = [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187]
const EV_LOW = -12.47393, EV_SPAN = 4.026069 + 12.47393
const sigmoid = (x: number): number => { const x2 = x * x, x4 = x2 * x2; return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232 }

/** AgX ends in its own matrix, a power of 2.2 and the way back from Rec. 2020: the power is between the two, so `back` is only the first. */
const AGX_BACK: M3 = [1.1271005818144368, -0.11060664309660323, -0.016493938717834573, -0.1413297634984383, 1.157823702216272, -0.016493938717834257, -0.14132976349843826, -0.11060664309660294, 1.2519364065950405]
const unsigmoid = undone(sigmoid, 0, 1, 0, 1)
const agx = tone(
  times([0.856627153315983, 0.0951212405381588, 0.0482516061458583, 0.137318972929847, 0.761241990602591, 0.101439036467562, 0.11189821299995, 0.0767994186031903, 0.811302368396859], TO_2020),
  AGX_BACK, 16,
  v => sigmoid(clamp01((Math.log2(Math.max(v, 1e-10)) - EV_LOW) / EV_SPAN)),
  y => 2 ** (unsigmoid(y) * EV_SPAN + EV_LOW),
)
const UNDO_FROM_2020 = undo(FROM_2020)
const acesCurve = (v: number): number => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081)
const aces = tone(
  [0.59719 / 0.6, 0.35458 / 0.6, 0.04823 / 0.6, 0.07600 / 0.6, 0.90834 / 0.6, 0.01566 / 0.6, 0.02840 / 0.6, 0.13383 / 0.6, 0.83777 / 0.6],
  [1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602],
  8, acesCurve, undone(acesCurve, 0, 60, 0, 1),
)
const SAME: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]
/** Neutral leaves everything short of its shoulder as it is, give or take a hundredth. */
const plain = tone(SAME, SAME, 0.76, v => v, y => y)
const toneOf = (id: number): Tone => (id === ACES ? aces : id === AGX ? agx : plain)

const toScreen = (v: number): number => { const l = clamp01(v); return l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055 }
const fromScreen = (v: number): number => { const s = clamp01(v); return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }

/** What the screen shows of exposed light before any grade, 0 to 1 a channel. */
export function toneMapped(id: number, x: Readonly<RGB>, out: RGB = [0, 0, 0]): RGB {
  const t = toneOf(id)
  by(t.into, x[0], x[1], x[2], out)
  by(t.back, t.curve(out[0]), t.curve(out[1]), t.curve(out[2]), out)
  if (t === agx) by(FROM_2020, Math.max(out[0], 0) ** 2.2, Math.max(out[1], 0) ** 2.2, Math.max(out[2], 0) ** 2.2, out)
  for (let i = 0; i < 3; i++) out[i] = toScreen(out[i])
  return out
}

/** The light that shows as a colour of the screen: `toneMapped` undone. Light cannot be less than none, so a colour out of reach comes back as the nearest that is. */
function untoned(id: number, y: Readonly<RGB>, out: RGB): RGB {
  const t = toneOf(id)
  for (let i = 0; i < 3; i++) out[i] = fromScreen(y[i])
  if (t === agx) { by(UNDO_FROM_2020, out[0], out[1], out[2], out); for (let i = 0; i < 3; i++) out[i] = Math.max(out[i], 0) ** (1 / 2.2) }
  by(t.undoBack, out[0], out[1], out[2], out)
  by(t.undoInto, t.uncurve(clamp01(out[0])), t.uncurve(clamp01(out[1])), t.uncurve(clamp01(out[2])), out)
  for (let i = 0; i < 3; i++) out[i] = Math.max(out[i], 0)
  return out
}

// PostChain uses the brightest lifted channel to ease the same curve for all three.
const contrastAt = (g: Grade, peak: number): number => g.contrast * (1 - g.toe * Math.max(0, 1 - 9 * peak * peak) ** 2)
const curved = (v: number, k: number): number => v + (v * v * (3 - 2 * v) - v) * k
const luma = (c: Readonly<RGB>): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

/** The post chain's grade (`PostChain.ts` `graded`) on a colour of the screen. */
export function graded(g: Grade, c: Readonly<RGB>, out: RGB = [0, 0, 0]): RGB {
  for (let i = 0; i < 3; i++) { const a = clamp01(c[i]) * g.gain[i]; out[i] = a + g.lift[i] * (1 - a) ** 2 }
  const k = contrastAt(g, Math.max(out[0], out[1], out[2]))
  for (let i = 0; i < 3; i++) out[i] = curved(out[i], k)
  const l = luma(out)
  for (let i = 0; i < 3; i++) out[i] = l + (out[i] - l) * g.saturation
  return out
}

/** The colour a grade turns into `c`, or the nearest the screen has. */
function ungraded(g: Grade, c: Readonly<RGB>, out: RGB, uncurved: (y: number) => number): RGB {
  const l = luma(c), s = Math.max(g.saturation, 0.05)
  // The largest channel stays largest. Undo it first to recover the contrast for the others.
  const peak = g.toe ? uncurved(l + (Math.max(c[0], c[1], c[2]) - l) / s) : 1
  const contrast = contrastAt(g, peak)
  for (let i = 0; i < 3; i++) {
    const y = l + (c[i] - l) / s
    const lifted = !g.toe || y >= curved(1 / 3, g.contrast) ? uncurved(y) : solve(v => curved(v, contrast), y, 0, peak)
    const k = g.lift[i]
    // a + k (1 - a)^2 = lifted
    const a = k > 1e-6 ? (2 * k - 1 + Math.sqrt(Math.max((1 - 2 * k) ** 2 - 4 * k * (k - lifted), 0))) / (2 * k) : lifted
    out[i] = clamp01(a / Math.max(g.gain[i], 0.05))
  }
  return out
}

/** The grade's S curve undone. */
const uncurve = (g: Grade): ((y: number) => number) => undone(v => curved(v, contrastAt(g, v)), 0, 1.2, 0, 1.1, 256)

/** Exposed light that shows, through a tone map and the grade `here`, as `x` shows through the grade `there`. */
export function regraded(id: number, here: Grade, there: Grade, x: Readonly<RGB>, out: RGB = [0, 0, 0], uncurved = uncurve(here)): RGB {
  // Past white a brighter light only gets whiter: it keeps its strength, for the bloom, and takes the bend of the brightest that shows.
  const over = Math.max(1, Math.max(x[0], x[1], x[2]) / toneOf(id).most)
  toneMapped(id, [x[0] / over, x[1] / over, x[2] / over], out)
  graded(there, out, out)
  untoned(id, ungraded(here, out, out, uncurved), out)
  for (let i = 0; i < 3; i++) out[i] *= over
  return out
}

/** Whether two grades are one and the same. */
export function sameGrade(a: Grade, b: Grade): boolean {
  for (let i = 0; i < 3; i++) if (a.gain[i] !== b.gain[i] || a.lift[i] !== b.lift[i]) return false
  return a.contrast === b.contrast && a.saturation === b.saturation && a.toe === b.toe
}

/**
 * The cube: at each packed colour (red fastest, then green, then blue) the packed light to hand to
 * the frame instead, four numbers a sample. Between samples it is read by straight lines, which is
 * exact where nothing is bent.
 */
export function gradeCube(id: number, here: Grade, there: Grade, out: Float32Array = new Float32Array(FAR_GRADE_SIDE ** 3 * 4)): Float32Array {
  const n = FAR_GRADE_SIDE, same = sameGrade(here, there), back = uncurve(here), x: RGB = [0, 0, 0], c: RGB = [0, 0, 0]
  for (let b = 0, o = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++, o += 4) {
    if (same) { out[o] = r / (n - 1); out[o + 1] = g / (n - 1); out[o + 2] = b / (n - 1) } else {
      x[0] = unpackFar(r / (n - 1)); x[1] = unpackFar(g / (n - 1)); x[2] = unpackFar(b / (n - 1))
      regraded(id, here, there, x, c, back)
      out[o] = packFar(c[0]); out[o + 1] = packFar(c[1]); out[o + 2] = packFar(c[2])
    }
    out[o + 3] = 1
  }
  return out
}

/** The tone map in force, by the number `post.toneMap` gives it. */
export const frameTone = (): number => Math.round(own('post.toneMap', AGX))
/** The curve on screen, as `skyAccessParams.ts` `liveTone` has it: the renderer's own where no post chain grades the frame. */
export const shownTone = (plain = false): number => (unposted(plain) ? ACES : frameTone())
