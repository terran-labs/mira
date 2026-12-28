/**
 * What Glacial's ground is at a place, and its colour, as plain numbers (#1056, #1441).
 *
 * The ground is three things. Snow lies wherever the land is gentle enough to hold it. Opal ice
 * takes its place where the glacier runs (glacialFields.ts). Neither holds on a cliff, which shows
 * cool, bedded slate. One curve, `glacialHold`, decides how much of the ground is held, and the
 * glacier's field splits what is held between ice and snow, so the three always add up to one.
 *
 * The owner, 27 December 2026 (#1441), of the ground this replaced: "still looks like earth.
 * Nothing about this is snowy." And on 24 December (#1056): "vegetation needs to blend as
 * absolutely smoothly as possible into the surrounding terrain environment."
 *
 * So everything that names, paints or stands in this ground reads it here: the ground's shader
 * (glacialMaterial.ts mirrors these functions with these numbers), plants' feet, the surface under
 * a wheel, the minimap and the lobby's globe. Where plants, animals and camps are placed reads the
 * glacier's field alone, never this, so a change of look moves none of them.
 *
 * "slope" is one minus the ground normal's y: 0.16 is 33 degrees, 0.27 is 43, 0.50 is 60.
 * No renderer imports. Linear RGB.
 */
import { smoothstep } from './noise'
import { paletteFor } from './palettes'

/** The rock under the snow is the Moon's grey, cooled. */
export const GLACIAL_ROCK_LOOK = 7

export const GLACIAL_GROUND = {
  /** Glacier ice: its depth colour and the pearl it is milked with, and the mean share of pearl. */
  depth: 0x63a6ae,
  pearl: 0xeae8de,
  milk: 0.73,
  /** Bare rock: the share of the palette's brightness it keeps, and its cool slate balance. */
  rockTone: 0.9,
  rockBalance: [0.95, 1.0, 1.07],
  /** Snow facing the sun, wind packed and fresh, and snow turned from it, lit by the sky. */
  snowPacked: [0.93, 0.94, 0.95],
  snowFresh: [0.98, 0.98, 0.97],
  snowShade: [0.70, 0.79, 0.91],
  /** What the wind's crust and a hollow take from each channel at most: a little, and least from blue. */
  crust: [0.07, 0.045, 0.02],
  hollow: [0.12, 0.07, 0.02],
  /**
   * What a low sun leaves in the shade: the sky's blue. The rig's fill light keeps only part of the sky's
   * colour (sky.fillSaturation), so at dusk white snow in shade came out a pinkish grey and slate a mauve
   * brown. Snow takes all of this, slate most of it, and a road a little over half, so that it does not
   * look brown beside the snow. It brightens them too, as snow lit by the snow around it is. Only the
   * sky's light takes it, so sunlit snow still turns gold.
   */
  duskFill: [1.07, 1.23, 1.44],
  /** The sun's height (its y) where that comes in at nightfall and has gone by midday. */
  duskFrom: [-0.10, 0.04], duskGone: [0.30, 0.62],
} as const

/**
 * How steep the held ground may be. Noise and hollows move the edge only between `wanderFrom` and
 * `wanderTo`, so no bare patch opens on gentle ground, and nothing is held past `cliff`.
 */
export const GLACIAL_HOLD = {
  wanderFrom: 0.10, wanderTo: 0.24,
  big: 0.03, mid: 0.03, fine: 0.02, hollow: 0.04,
  full: 0.26, none: 0.44,
  steep: 0.42, cliff: 0.50,
} as const

export type RGB = [number, number, number]

/** The share of the ground that holds snow or ice, 0 to 1. The noises run about -1 to 1; `hollow` is above 0 in a hollow, below on a crest. */
export function glacialHold(slope: number, big = 0, mid = 0, fine = 0, hollow = 0): number {
  const H = GLACIAL_HOLD
  const cup = hollow < -1 ? -1 : hollow > 1 ? 1 : hollow
  const wander = smoothstep(H.wanderFrom, H.wanderTo, slope)
  const s = slope + wander * (big * H.big + mid * H.mid + fine * H.fine - cup * H.hollow)
  return (1 - smoothstep(H.full, H.none, s)) * (1 - smoothstep(H.steep, H.cliff, slope))
}

const linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const rgb = (hex: number): RGB => [linear(((hex >> 16) & 255) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)]
const blend = (a: readonly number[], b: readonly number[], t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

let tones: { rock: RGB; snow: RGB; ice: RGB } | null = null
/** The mean colour of each of the three. Snow stands halfway between its sunlit and its shaded side. */
export function glacialTones(): { readonly rock: RGB; readonly snow: RGB; readonly ice: RGB } {
  if (tones) return tones
  const p = paletteFor(GLACIAL_ROCK_LOOK), G = GLACIAL_GROUND
  const rock = blend(rgb(p.rockDark), rgb(p.rockLight), 0.5)
  return (tones = {
    rock: [rock[0] * G.rockTone * G.rockBalance[0], rock[1] * G.rockTone * G.rockBalance[1], rock[2] * G.rockTone * G.rockBalance[2]],
    snow: blend(G.snowShade, blend(G.snowPacked, G.snowFresh, 0.5), 0.5),
    ice: blend(rgb(G.depth), rgb(G.pearl), G.milk),
  })
}

/**
 * The ground's mean colour where the glacier's field is `ice` (sampleGlacialField, 0 to 1) and the
 * ground leans by `slope`. Writes into `out`. The noise, facets and cracks the shader adds are left
 * out: this is the mean the eye compares a trunk with.
 */
export function glacialGroundColour(ice: number, slope: number, out: RGB): RGB {
  const t = glacialTones()
  const held = glacialHold(slope)
  const field = ice < 0 ? 0 : ice > 1 ? 1 : ice
  for (let i = 0; i < 3; i++) out[i] = t.rock[i] * (1 - held) + (t.snow[i] + (t.ice[i] - t.snow[i]) * field) * held
  return out
}
