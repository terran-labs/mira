import { auroraNoise } from './auroraNoise'
import { smoothstep } from './skyMath'

// Minimum storm activity and peak brightness, indexed by terrain.look.
const FIELDS = [
  [0.55, 0.52], [0.85, 0.40], [0.10, 1.00],
  [0.60, 0.48], [0.06, 1.16], [0.14, 1.05],
  [0.88, 0.36], [1.00, 0.00], [0.52, 0.55],
  // 9 Ares IV: thin air and no magnetic field to speak of: rare, and faint when it comes.
  [0.92, 0.26],
] as const

/** Shared storm activity. A cycle leaves room on both sides for the whole burst. */
export function spaceWeather(seconds: number, seed: number, frequency: number): number {
  if (!(frequency > 0)) return 0
  const cycle = Math.floor(seconds / 600)
  const key = cycle * 4
  if (auroraNoise(seed, key) >= frequency) return 0
  const duration = 45 + 75 * auroraNoise(seed, key + 1)
  const start = (600 - duration) * auroraNoise(seed, key + 2)
  const phase = (seconds - cycle * 600 - start) / duration
  if (phase <= 0 || phase >= 1) return 0
  const envelope = smoothstep(0, 0.30, phase) * (1 - smoothstep(0.55, 1, phase))
  const ripple = 0.96 + 0.04 * Math.sin(phase * 25)
  return envelope * ripple * (0.32 + 0.68 * auroraNoise(seed, key + 3))
}

/** Local visibility of that shared event. Latitude is relative to the world's polar limit. */
export function auroraConfluence(look: number, activity: number, latitude: number, sunY: number, cover: number, eclipseDarkness = 0): number {
  const eclDark = Number.isFinite(eclipseDarkness) ? Math.max(0, Math.min(1, eclipseDarkness)) : 0
  if ((sunY >= -0.07 && !(eclDark > 0)) || cover >= 1) return 0
  const field = FIELDS[look] ?? FIELDS[2]
  const threshold = field[0]
  if (!(field[1] > 0) || activity <= threshold) return 0
  const nightDarkness = sunY >= -0.07 ? 0 : 1 - smoothstep(-0.24, -0.07, sunY)
  const darkness = Math.max(nightDarkness, eclDark)
  if (!(darkness > 0)) return 0
  const clarity = 1 - smoothstep(0.23, 1, cover)
  const pole = latitude < 0 ? -latitude : latitude
  const oval = (0.09 + 0.91 * smoothstep(0.1, 0.82, pole)) * (1 - 0.23 * smoothstep(0.88, 1, pole))
  return field[1] * darkness * clarity * oval * smoothstep(threshold, 1, activity)
}
