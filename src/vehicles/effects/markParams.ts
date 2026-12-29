/**
 * Tyre mark settings, for the player and the quality levels (core/quality.ts sets them per
 * level: Minimal draws no marks, Low keeps them for a shorter time). Client only: how marks
 * look is each player's own choice and never changes the shared world.
 */
import { defineParam } from '../../../shared/params'

/** Multiplies every mark's alpha. 0 draws no marks at all and stops laying them. */
export const tyreMarkStrength = defineParam({
  id: 'gfx.tyreMarks.strength', label: 'Tyre mark strength', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Share of each side of a mark that fades to nothing; 0.5 is a soft bell with no flat middle. */
export const tyreMarkSoftness = defineParam({
  id: 'gfx.tyreMarks.softness', label: 'Tyre mark edge softness', group: 'Graphics', scope: 'client',
  default: 0.4, min: 0.05, max: 0.5, step: 0.01,
})

/**
 * Multiplies the alpha of the prints a walker's boots leave (#887). They are drawn by the tyre
 * mark batch, so tyre mark strength and lifetime apply to them as well. 0 lays none.
 */
export const bootprintStrength = defineParam({
  id: 'gfx.tyreMarks.bootprints', label: 'Bootprint strength', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Multiplies how long marks take to fade away. */
export const tyreMarkLife = defineParam({
  id: 'gfx.tyreMarks.life', label: 'Tyre mark lifetime', group: 'Graphics', scope: 'client',
  default: 1, min: 0.1, max: 3, step: 0.05,
})

/**
 * Seconds a newly laid stretch of mark takes to ease in to full strength. The head of a
 * track grows from nothing at the tyre, so new track never appears in steps behind a wheel.
 */
export const tyreMarkFadeIn = defineParam({
  id: 'gfx.tyreMarks.fadeIn', label: 'Tyre mark fade-in (s)', group: 'Graphics', scope: 'client',
  default: 0.35, min: 0, max: 2, step: 0.05,
})

/**
 * The paler rim of displaced ground along each side of a print in soft ground (issue 331): a
 * pressed groove, not a painted stripe. 0 draws none. Scaled by how deep a print the ground
 * takes (treads.ts `tread`), so hard ground, ice and snow have none at any setting.
 */
export const tyreMarkShoulder = defineParam({
  id: 'gfx.tyreMarks.shoulder', label: 'Tyre mark displaced rim', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})

/**
 * Pressed snow ruts (issue 511), in preview: on snow a tyre leaves a clear rut a little darker
 * and bluer than the fresh snow, its tread unbroken along it, an undarkened rim of pushed-up
 * snow either side and a thin shade under the wall at a low sun. 0 the snow mark as shipped.
 */
export const tyreMarkPressedSnow = defineParam({
  id: 'gfx.tyreMarks.pressedSnow', label: 'Pressed snow ruts (preview)', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

/**
 * Darkening of the thin shade a rut's sunward wall casts across its floor at a low sun, for
 * marks that tint (treads.ts `tint`). Fades out as the sun climbs past about 40 degrees.
 */
export const tyreMarkWallShade = defineParam({
  id: 'gfx.tyreMarks.wallShade', label: 'Tyre rut wall shade at a low sun', group: 'Graphics', scope: 'client',
  default: 0.14, min: 0, max: 0.5, step: 0.01,
})

/**
 * Weather-coupled snowfall track refill and rim slumping (#1473): 1 accelerates snow-track
 * aging with wind and storminess while slumping raised rims faster than troughs across both
 * RibbonBatch and snowIndents; 0 keeps fixed wall-clock fading. A quality level sets it.
 */
export const tyreMarkSnowRefill = defineParam({
  id: 'gfx.tyreMarks.snowRefill', label: 'Snowfall track refill & rim slumping', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

/** Multiplies how often a submerged wheel raises a silt cloud from a soft bed (treads.ts SILT). 0 raises none. */
export const seabedSilt = defineParam({
  id: 'gfx.tyreMarks.silt', label: 'Underwater wheel silt', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2.5, step: 0.05,
})

/** Metres over which a mark fades in where it starts and out where it ends. */
export const MARK_END_FADE = 1.2
