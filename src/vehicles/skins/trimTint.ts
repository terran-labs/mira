/**
 * The third vehicle colour, Trim (issue 529), on a vehicle's interior: a tint, not a repaint. A
 * detailed cockpit (the Omega's seats and cabin, the Cyber's) keeps its own greys and takes only
 * the trim's hue, in proportion to how colourful it is, so purple trim gives the seats a light
 * purple cast, far subtler than the exterior trim, and black or grey trim (the default) leaves the
 * cabin exactly as it was drawn.
 */
import * as T from 'three/webgpu'

const hsl = { h: 0, s: 0, l: 0 }
const hue = new T.Color()

const ramp = (x: number, a: number, b: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/**
 * `out` = `base` tinted toward `trim`'s hue by `strength`, scaled by how colourful the trim is as
 * seen (sRGB saturation and lightness): a near-black, grey or white trim, gloss black included,
 * gives exactly `base`.
 */
export function trimTint(out: T.Color, base: T.Color, trim: T.Color, strength = 0.28): T.Color {
  if (!Number.isFinite(strength) || strength <= 0) return out.copy(base)
  trim.getHSL(hsl, T.SRGBColorSpace)
  const k = strength * ramp(hsl.s, 0.25, 0.6) * ramp(hsl.l, 0.08, 0.25) * (1 - ramp(hsl.l, 0.85, 0.97))
  if (!Number.isFinite(k) || k <= 0) return out.copy(base)
  // The hue at full brightness, scaled so the tint keeps the base's brightness.
  hue.setHSL(hsl.h, 1, 0.5)
  const lum = (c: T.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  const tinted = hue.multiplyScalar(lum(base) / Math.max(1e-4, lum(hue)))
  return out.copy(base).lerp(tinted, k)
}
