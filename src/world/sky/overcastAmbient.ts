/**
 * Sky-lit ambient under cloud (#861).
 *
 * The sky light that fills the shade is built from the clear sky's zenith and horizon colours, whatever
 * is overhead. Under a deck of cloud the blue is hidden: the light that reaches the ground has been
 * scattered many times through white cloud, so it is close to neutral, and with the sun's disc gone it
 * is a larger share of all the light there is. This moves the fill toward that, by how much of the sky
 * the cloud covers. A few numbers a frame on the CPU: no pass, target or texture, so it runs on every
 * device.
 */

/** Cloud cover below this leaves the sky light alone: fair-weather cumulus still shows mostly blue. */
export const OVERCAST_FROM = 0.3
/** Cover at and above this is a closed deck. */
export const OVERCAST_FULL = 0.8
/** How far a closed deck takes the fill's colour toward its own brightness. Cloud keeps a little of the sky's tint. */
export const OVERCAST_NEUTRAL = 0.75
/** How much brighter the fill is under a closed deck by day: the dome is lit cloud instead of dark blue. */
export const OVERCAST_LIFT = 0.35

/** 0 under open sky to 1 under a closed deck, smooth so drifting weather never steps the light. */
export function overcastShare(cover: number): number {
  const t = Math.min(1, Math.max(0, (cover - OVERCAST_FROM) / (OVERCAST_FULL - OVERCAST_FROM)))
  return t * t * (3 - 2 * t)
}

/**
 * Move a linear sky-light colour toward what a cloud deck sends down. `amount` is the setting (0 leaves
 * `rgb` exactly as it was), `day` is 1 in daylight and 0 at night: the lift needs a sun above the deck,
 * while the loss of colour holds at any hour. Writes into and returns `rgb`.
 */
export function applyOvercastAmbient(rgb: { r: number; g: number; b: number }, cover: number, amount: number, day: number): { r: number; g: number; b: number } {
  return applyDeckLight(rgb, Math.min(1, Math.max(0, amount)) * overcastShare(cover), day)
}

/** The same move by a share worked out elsewhere: 0 leaves `rgb` exactly as it was, 1 is a closed deck (#871). */
export function applyDeckLight(rgb: { r: number; g: number; b: number }, k: number, day: number): { r: number; g: number; b: number } {
  if (!(k > 0)) return rgb
  const lum = 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b
  const keep = 1 - OVERCAST_NEUTRAL * k
  const lift = 1 + OVERCAST_LIFT * k * Math.min(1, Math.max(0, day))
  rgb.r = (lum + (rgb.r - lum) * keep) * lift
  rgb.g = (lum + (rgb.g - lum) * keep) * lift
  rgb.b = (lum + (rgb.b - lum) * keep) * lift
  return rgb
}
