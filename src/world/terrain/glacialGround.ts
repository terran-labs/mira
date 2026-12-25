/**
 * The colour of the Glacial ground, as plain numbers.
 *
 * The owner, 24 December 2026 (#1056): "vegetation needs to blend as absolutely smoothly as
 * possible into the surrounding terrain environment. I love it when vegetation glows, but I
 * don't love it when the bark of glowing trees fails to match the terrain they are planted in."
 *
 * So a plant has to know what it stands in. The Glacial ground is two things (glacialMaterial.ts):
 * where the glacier covers it, a milky pearl ice; where it is bare, the ice palette's ground or
 * rock, toned down and warmed. GLACIAL_GROUND holds the numbers both are painted with, read by
 * the ground's shader and by `glacialGroundColour` here, so the two cannot drift apart. The
 * patches the shader adds with noise, its facets and its cracks are not reproduced: this is the
 * ground's mean colour at a place, which is what the eye compares a trunk with.
 *
 * No renderer imports. Linear RGB.
 */
import { LOOK_GLACIAL } from './glacialFields'
import { smoothstep } from './noise'
import { paletteFor } from './palettes'

export const GLACIAL_GROUND = {
  /** Glacier ice: its depth colour and the pearl it is milked with, and the mean share of pearl. */
  depth: 0x63a6ae,
  pearl: 0xeae8de,
  milk: 0.73,
  /** Bare ground: the mean share of the palette's brightness it keeps. */
  dryTone: 0.6,
  /** Bare ground's warm balance, far from the eye and close to it. */
  balanceFar: [1.04, 0.96, 0.8],
  balanceNear: [1.17, 1.0, 0.65],
  /** Rock takes over from ground between these slopes (one minus the normal's y; surface.ts). */
  rockFrom: 0.16,
  rockTo: 0.38,
} as const

export type RGB = [number, number, number]

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const rgb = (hex: number): RGB => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)]
const blend = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

let tones: { ground: RGB; rock: RGB; ice: RGB } | null = null
function groundTones() {
  if (tones) return tones
  const p = paletteFor(LOOK_GLACIAL)
  const G = GLACIAL_GROUND
  // A trunk is seen from every distance: the balance halfway between far and near.
  const bare = (c: RGB): RGB => [
    c[0] * G.dryTone * 0.5 * (G.balanceFar[0] + G.balanceNear[0]),
    c[1] * G.dryTone * 0.5 * (G.balanceFar[1] + G.balanceNear[1]),
    c[2] * G.dryTone * 0.5 * (G.balanceFar[2] + G.balanceNear[2]),
  ]
  tones = {
    ground: bare(blend(rgb(p.groundDark), rgb(p.groundLight), 0.5)),
    rock: bare(blend(rgb(p.rockDark), rgb(p.rockLight), 0.5)),
    ice: blend(rgb(G.depth), rgb(G.pearl), G.milk),
  }
  return tones
}

/**
 * The Glacial ground's mean colour where the glacier covers `ice` of it (sampleGlacialField, 0 to
 * 1) and the ground leans by `slope` (one minus the normal's y). Writes into `out`.
 */
export function glacialGroundColour(ice: number, slope: number, out: RGB): RGB {
  const t = groundTones()
  const rock = smoothstep(GLACIAL_GROUND.rockFrom, GLACIAL_GROUND.rockTo, slope)
  const cover = ice < 0 ? 0 : ice > 1 ? 1 : ice
  for (let i = 0; i < 3; i++) {
    const bare = t.ground[i] + (t.rock[i] - t.ground[i]) * rock
    out[i] = bare + (t.ice[i] - bare) * cover
  }
  return out
}
