/**
 * The sky's light on open ground, added up over the whole sky (#1080), and dark ground that never shows less
 * than it does at night (#1151).
 *
 * The ground's sky light has been one sample of the sky, straight overhead. That sample is dark through the
 * morning and afternoon, so shaded grass was near black under a bright sky, and it reads the sun's own glow
 * when the sun is overhead. Here the same sky formula is added up over the whole dome instead.
 *
 * Light from a low sun, below about 15 degrees on Alpine, is today's on purpose, in both modes. The one sample and
 * its low sun fill (LOW_SUN_FILL) give more there than the true sum, dusk was tuned on them, and the sum alone
 * takes over half of that light: the meadow of #1151 would be black again. The two cross at a different height on
 * each world, so the sum takes over where it gives more and not at a fixed one. The night the owner chose is below
 * all of it and does not move.
 *
 * The second half is the ground's night minimum (light.nightGroundMinimum). It came in only as the sun set,
 * after the hills' shadows had arrived, so a dark meadow was darkest just before sunset and brightened into the
 * night. With the sum on it is in at every hour. It fills only what the open sky's light falls short by, so
 * with the sum on it adds next to nothing to open ground by day. That is why it has no switch of its own: with
 * the single sample it would double the light on sunlit soil in the afternoon.
 *
 * Plain numbers, shared by Environment.ts and the tests. No shader knows about any of it.
 */
import { defineParam } from '../../../shared/params'
import { luminance, sanitizeRGB, skyRadiance, smoothstep, type RGB, type SkyParams, type Vec3 } from './skyMath'

/**
 * 0: one sample of the sky, overhead, as it has always been. 1: the larger of that and the sum, which keeps an
 * overhead noon as it is. 2: the same, but under a high sun the sum alone, and the exposure reads what the ground
 * gets, so noon loses the sun's own glow.
 */
export const lightSkySum = defineParam({
  id: 'light.skySum', label: 'Sky light on the ground: 0 one overhead sample, 1 whole sky, noon as today, 2 whole sky at noon too', group: 'Light', scope: 'client',
  default: 0, min: 0, max: 2, step: 1,
})

const DEG = Math.PI / 180
/** Sun heights (sine) under which the sum is never read: none at 8 degrees or at night, all of it from 12. */
export const SUM_FROM = Math.sin(8 * DEG), SUM_FULL = Math.sin(12 * DEG)
/** Sun heights (sine) from which mode 2 takes the sum alone, 30 to 45 degrees. On every world the sum is the larger there. */
export const SUM_ALONE_FROM = Math.sin(30 * DEG), SUM_ALONE_FULL = Math.sin(45 * DEG)
/** The sum counts any direction at no more than this, as the overhead sample is. */
const MOST = 50
/** Rings of sky, each with the same weight on level ground, and directions in each. */
export const SUM_RINGS = 16, SUM_AROUND = 32
/** Sun heights (sine) kept, evenly apart in degrees from 10 to 90. */
export const SUM_KEYS = 17
const KEY_FROM = 10, KEY_STEP = (90 - KEY_FROM) / (SUM_KEYS - 1)

const dirScratch: Vec3 = [0, 0, 0], sunScratch: Vec3 = [0, 0, 0], radianceScratch: RGB = [0, 0, 0]

/** The sky's light on level ground (irradiance) at a sun height, added up over the dome. */
export function skySumAt(sunY: number, sp: SkyParams, out: RGB = [0, 0, 0], rings = SUM_RINGS, around = SUM_AROUND): RGB {
  const y = Math.min(1, Math.max(-1, sunY)), weight = Math.PI / (rings * around)
  sunScratch[0] = Math.sqrt(1 - y * y); sunScratch[1] = y; sunScratch[2] = 0
  out[0] = out[1] = out[2] = 0
  for (let ring = 0; ring < rings; ring++) {
    // Equal steps of the squared cosine: every ring gives level ground the same share.
    const u = (ring + 0.5) / rings, flat = Math.sqrt(u)
    dirScratch[1] = Math.sqrt(1 - u)
    for (let a = 0; a < around; a++) {
      const turn = (a + 0.5) / around * 2 * Math.PI
      dirScratch[0] = flat * Math.cos(turn); dirScratch[2] = flat * Math.sin(turn)
      const c = sanitizeRGB(skyRadiance(dirScratch, sunScratch, sp, radianceScratch), MOST)
      out[0] += c[0] * weight; out[1] += c[1] * weight; out[2] += c[2] * weight
    }
  }
  return out
}

/** The share of the sum in the ground's sky light: none for a low sun or at night, then all of it where it gives more. */
export function skySumShare(mode: number, sunY: number, today: Readonly<RGB>, sum: Readonly<RGB>): number {
  const day = mode > 0 ? smoothstep(SUM_FROM, SUM_FULL, sunY) : 0
  if (!(day > 0)) return 0
  // Eased in over the first fifth above today's light, so the colour does not turn where the two cross.
  const larger = day * smoothstep(1, 1.2, luminance(sum as RGB) / Math.max(1e-6, luminance(today as RGB)))
  return mode >= 2 ? Math.max(larger, smoothstep(SUM_ALONE_FROM, SUM_ALONE_FULL, sunY)) : larger
}

/**
 * The sky's light on open ground for one world. The sums are worked out one height a frame, so that no frame carries
 * them all. Until the first set is whole the ground keeps today's light; after that a change to the sky's settings is
 * taken in height by height.
 */
export class GroundSky {
  /** Whether the sum is wanted and ready. */
  on = false
  private mode = 0
  private next = 0
  private ready = false
  private readonly keys = new Float64Array(SUM_KEYS * 3)
  private readonly sum: RGB = [0, 0, 0]

  /** The sky's settings changed: work the sums out again. */
  invalidate(): void { this.next = 0 }

  /** Once a frame, with light.skySum. True on the frames after which light already worked out for other places is out of date. */
  update(setting: number, sp: SkyParams): boolean {
    const mode = setting > 0 ? setting : 0, was = this.on
    let changed = mode !== this.mode
    this.mode = mode
    if (mode > 0 && this.next < SUM_KEYS) {
      skySumAt(Math.sin((KEY_FROM + this.next * KEY_STEP) * DEG), sp, this.sum)
      this.keys.set(this.sum, this.next++ * 3)
      if (this.next === SUM_KEYS) this.ready = changed = true
    }
    this.on = mode > 0 && this.ready
    return (changed && this.ready) || this.on !== was
  }

  /**
   * The light on open ground with the sun at `sunY`, from the overhead sample, the horizon's mean, and what each counts
   * for; and into `meter`, the overhead sample as the exposure reads it. With the sum off both are today's to the bit.
   */
  light(sunY: number, overhead: Readonly<RGB>, mean: Readonly<RGB>, amb: number, fill: number, out: RGB, meter: RGB): void {
    for (let j = 0; j < 3; j++) { out[j] = overhead[j] * amb + mean[j] * fill; meter[j] = overhead[j] }
    if (!this.on) return
    const sum = this.read(sunY), share = skySumShare(this.mode, sunY, out, sum)
    for (let j = 0; j < 3; j++) out[j] += (sum[j] - out[j]) * share
    if (this.mode >= 2) for (let j = 0; j < 3; j++) meter[j] += (sum[j] / Math.PI - meter[j]) * share
  }

  private read(sunY: number): RGB {
    const at = Math.min(SUM_KEYS - 1, Math.max(0, (Math.asin(Math.min(1, Math.max(-1, sunY))) / DEG - KEY_FROM) / KEY_STEP))
    const i = Math.min(SUM_KEYS - 2, Math.floor(at)), t = at - i, k = this.keys
    for (let j = 0; j < 3; j++) this.sum[j] = k[i * 3 + j] + (k[i * 3 + 3 + j] - k[i * 3 + j]) * t
    return this.sum
  }
}

/**
 * How much of the ground's night minimum is in. `dim` is how far the day's light has gone (dimLight.ts dimAmount),
 * which is all of it with the sum off. With the sum on `day` is 1 at any hour wherever there is air: shadows on an
 * airless world stay as dark as light.airlessFloor makes them (#510). `water` is the share of daylight that reaches a
 * lens under water (underwater.ts), so a shaded bed sinks with the light over it.
 */
export function groundMinimumAmount(dim: number, day: number, water: number): number {
  const night = Number.isFinite(dim) ? Math.min(1, Math.max(0, dim)) : 0, by = Math.min(1, Math.max(0, day)) * Math.min(1, Math.max(0, water))
  return by > night ? by : night
}
