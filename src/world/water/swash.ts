import type { LiquidWaveField } from './liquidWaves'

/** A set of short crests drives one longer run up the bank. Keep the group
 * clock fixed, then bend its front with the live, wrap-safe wave phases. */
export function swashPulse(time: number, crest: number) {
  if (!Number.isFinite(time + crest)) return 0
  const angle = (time % 6.4) * (2 * Math.PI / 6.4) + .38 * crest
  const rise = .5 - .5 * Math.cos(angle + .55 * (1 - Math.cos(angle)))
  return rise * rise * (.85 + .15 * crest)
}

export function swashCrest(field: LiquidWaveField, x: number, z: number) {
  let height = 0, sum = 0
  for (const c of field.components) {
    if (c.amplitude <= 0) continue
    height += c.amplitude * Math.sin(x * c.kx + z * c.kz + c.phase)
    sum += c.amplitude
  }
  return sum > 0 ? height / sum : 0
}
