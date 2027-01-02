/**
 * The three sun shaft looks on offer (issue 357), as numbers: post.volumetricFogLook chooses one.
 *
 * A look is a set of scales on the volumetric fog's own sliders (src/fx/post/volumetricFog.ts)
 * and on the land shadow (terrainShade.ts). Every one of them reaches the shader as a uniform,
 * so changing the look builds nothing and the sliders stay live under each look.
 *
 *   1  Crisp alpine rays: tight beams close round the sun, deep clean troughs, the sky's own
 *      colour kept.
 *   2  Golden hour beams: broad warm forward scattering and thicker sunlit mist in the valleys.
 *   3  Volcano and monument shafts: the strongest separation of beam from trough, and the
 *      darkest land shadow across the ground and the sea.
 *   0  The sliders alone, unscaled.
 */
import { params } from '../../../shared/params'
import { fireAshAir, volcanicSky } from './volcanicSky'
import { storminess } from './params'
import { postVolumetricFogLook } from '../../fx/post/params'

export interface ShaftLook {
  /** Scale on the glow of sunlit air (post.volumetricFogShafts). */
  readonly glow: number
  /** Added to the forward scattering g (post.volumetricFogAnisotropy). */
  readonly forward: number
  /** The phase toward the sun is capped here: how bright the air right round the sun may get. */
  readonly phaseCap: number
  /** Share of its glow a sight line through open sunlit air keeps, 0 to 1: low keeps an open sky clear. */
  readonly open: number
  /** How dark a ray is where a sight line's far air lies in shadow, toward the sun, 0 to 1. */
  readonly rays: number
  /** Scale on the pass's own mist (post.volumetricFogDensity). */
  readonly mist: number
  /** Scale on how much shadowed haze counts toward a trough, and the most a trough darkens. */
  readonly trough: number
  readonly troughMost: number
  /** The sun's colour in the air is multiplied by this: 1, 1, 1 keeps it. */
  readonly tint: readonly [number, number, number]
  /** Scale on the sky's fill in the mist (post.volumetricFogAmbient). */
  readonly fill: number
  /** Scale on the land shadow's strength on surfaces (light.landShadowStrength). */
  readonly land: number
}

export const SHAFT_LOOKS: readonly ShaftLook[] = [
  { glow: 1, forward: 0, phaseCap: 0.6, open: 1, rays: 0, mist: 1, trough: 1, troughMost: 0.7, tint: [1, 1, 1], fill: 1, land: 1 },
  { glow: 0.8, forward: 0.12, phaseCap: 0.9, open: 0.4, rays: 0.7, mist: 0.8, trough: 1.5, troughMost: 0.8, tint: [1, 1, 1], fill: 0.7, land: 1 },
  { glow: 1, forward: -0.08, phaseCap: 0.75, open: 0.55, rays: 0.45, mist: 1.6, trough: 0.9, troughMost: 0.7, tint: [1.2, 0.92, 0.6], fill: 1.1, land: 0.95 },
  { glow: 1.3, forward: 0.04, phaseCap: 1.1, open: 0.32, rays: 0.95, mist: 1.2, trough: 2.2, troughMost: 0.88, tint: [1.06, 0.98, 0.86], fill: 0.6, land: 1.1 },
]

/**
 * Dedicated Fire cosmic shaft look (#1695): keeps the open dark sky crisp and free of lit mist.
 * `open` only reaches the older march (volumetricFog.ts). The lit volume of Cinematic and Ultra
 * (froxelSun.ts) has no such share, so a glow above 1 there painted brown haze over half the midday
 * sky (#1813): Fire's air is thin in `glow` and `mist` themselves, and cool.
 * Strictly scoped to Fire (look === 0); Obsidian stays untouched.
 */
export const FIRE_COSMIC_SHAFT_LOOK: ShaftLook = {
  glow: 0.12,
  forward: 0.08,
  phaseCap: 1.0,
  open: 0.04,
  rays: 0.95,
  mist: 0.1,
  trough: 2.2,
  troughMost: 0.88,
  tint: [0.62, 0.82, 1.2],
  fill: 0.12,
  land: 1.1,
}

/** What a full Fire storm thickens the air to: ash in the wind takes the sun's warm light, as #1695 set it. */
export const FIRE_STORM_SHAFT_LOOK: ShaftLook = { ...FIRE_COSMIC_SHAFT_LOOK, glow: 1.15, mist: 0.55, tint: [1.08, 0.76, 0.92] }

/** Fire's look for a storm built to `storm`, 0 to 1: one reused object between the two, so nothing is allocated per frame. */
const fireTint: [number, number, number] = [1, 1, 1]
const fireLook = { ...FIRE_COSMIC_SHAFT_LOOK, tint: fireTint }
function fireShaftLook(storm: number): ShaftLook {
  const a = FIRE_COSMIC_SHAFT_LOOK, b = FIRE_STORM_SHAFT_LOOK
  if (!(storm > 0)) return a
  if (storm >= 1) return b
  fireLook.glow = a.glow + (b.glow - a.glow) * storm
  fireLook.mist = a.mist + (b.mist - a.mist) * storm
  for (let i = 0; i < 3; i++) fireTint[i] = a.tint[i] + (b.tint[i] - a.tint[i]) * storm
  return fireLook
}

/** The look in force. A value off the list reads as the nearest one on it. `world`: another world than the one round the player (arch/farLight.ts, #993). */
export function shaftLook(value?: number, world?: { look: number; seed: number; regime: number; storminess: number }): ShaftLook {
  if (value === undefined) {
    value = postVolumetricFogLook.value
    if (value === postVolumetricFogLook.def.default) {
      const lookIdx = Math.round(world ? world.look : Number(params.get('terrain.look')?.value ?? 2))
      const regime = world ? volcanicSky(lookIdx, world.seed, world.regime) : volcanicSky(lookIdx)
      if (lookIdx === 0 && regime >= 3) return fireShaftLook(fireAshAir(world ? world.storminess : storminess.value))
      if (regime === 4) value = 3
    }
  }
  const index = Number.isFinite(value) ? Math.min(SHAFT_LOOKS.length - 1, Math.max(0, Math.round(value))) : 0
  return SHAFT_LOOKS[index]
}
