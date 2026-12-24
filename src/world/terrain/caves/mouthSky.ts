/**
 * The sky a cavern's rock sees (#644), as plain numbers the shader mirrors (rockMaterial.ts) and
 * the tests hold. Past the portal a share of the rock's sky ambient takes the hue of the horizon
 * its mouth looks at. Its luminance is the ambient's own, so at gain 1 only the colour changes:
 * the interior keeps the shipped brightness by construction, whatever the sky.
 */
export type RGB = [number, number, number]

const LUM: RGB = [0.2126, 0.7152, 0.0722]
export const luminance = (c: readonly number[]): number => LUM[0] * c[0] + LUM[1] * c[1] + LUM[2] * c[2]

/**
 * One ambient term (the hemisphere light's irradiance, the sky reflection's) recoloured: `share`
 * of it (0 to 1) becomes the mouth's hue at the term's own luminance times `gain`.
 */
export function recolourAmbient(ambient: readonly number[], mouth: readonly number[], share: number, gain: number, out: RGB = [0, 0, 0]): RGB {
  const l = luminance(ambient), ml = Math.max(luminance(mouth), 1e-6)
  const w = !Number.isFinite(share) ? 0 : share < 0 ? 0 : share > 1 ? 1 : share
  const g = Number.isFinite(gain) ? gain : 1
  for (let i = 0; i < 3; i++) out[i] = ambient[i] + ((mouth[i] / ml) * l * g - ambient[i]) * w
  return out
}

/**
 * Blend a cavern mouth's horizontal sky colour with overhead zenith/dusk/moon sky colour beneath
 * a skylight shaft (#805), keeping luminance balanced and finite for any weight in [0..1].
 */
export function blendOpeningSky(
  mouth: readonly number[],
  overhead: readonly number[],
  skylightWeight: number,
  out: RGB = [0, 0, 0],
): RGB {
  const w = !Number.isFinite(skylightWeight) ? 0 : skylightWeight < 0 ? 0 : skylightWeight > 1 ? 1 : skylightWeight
  for (let i = 0; i < 3; i++) {
    const m = Number.isFinite(mouth[i]) ? mouth[i] : 0
    const o = Number.isFinite(overhead[i]) ? overhead[i] : 0
    out[i] = m + (o - m) * w
  }
  return out
}
