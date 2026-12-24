/**
 * World arch (#993): the far view's settings, on the registry so they can be tuned live.
 *
 * `arch.farView` is the one a quality level owns (its rows are in `src/core/quality.ts`); the rest
 * are the look, the player's to keep. No three.js imports.
 */
import { defineParam } from '../../../shared/params'
import { FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED, type FarViewTier } from './contract'

/**
 * How the far view is produced: 0 painted once into a cube, 1 redrawn small about ten times a
 * second with true parallax, 2 redrawn every frame. Set by the quality level.
 */
export const archFarView = defineParam({
  id: 'arch.farView', label: 'World arch far view: 0 painted, 1 low rate, 2 live', group: 'Graphics', scope: 'client',
  default: FAR_VIEW_LIVE, min: FAR_VIEW_PAINTED, max: FAR_VIEW_LIVE, step: 1,
})
/** Metres from the arch inside which the far view is generated and drawn. Beyond it: nothing. */
export const archFarRange = defineParam({
  id: 'arch.farRange', label: 'World arch: far view range (m)', group: 'Graphics', scope: 'client',
  default: 420, min: 60, max: 1200, step: 10,
})
/** Strength of the destination's own haze in the far view (1 as its weather says). */
export const archFarAir = defineParam({
  id: 'arch.farAir', label: 'World arch: far world haze', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** Strength of the grain and strata the far ground's shader adds between its coarse samples. */
export const archFarDetail = defineParam({
  id: 'arch.farDetail', label: 'World arch: far ground detail', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Brightness of the far view against the near world. */
export const archFarExposure = defineParam({
  id: 'arch.farExposure', label: 'World arch: far view brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0.2, max: 3, step: 0.05,
})

/** Side of one face of the painted cube, pixels. */
export const FAR_CUBE_SIZE = 512
/** Width of the redrawn picture per tier, pixels; its height follows the opening's shape. */
export const FAR_PLANE_WIDTH: Readonly<Record<FarViewTier, number>> = { [FAR_VIEW_PAINTED]: 0, [FAR_VIEW_LOW_RATE]: 256, [FAR_VIEW_LIVE]: 512 }
/** Seconds between redraws at the low rate tier. */
export const FAR_LOW_RATE_INTERVAL = 0.1

/** The tier the setting names, whatever was typed into it. */
export function farViewTier(value: number = archFarView.value): FarViewTier {
  return value >= 1.5 ? FAR_VIEW_LIVE : value >= 0.5 ? FAR_VIEW_LOW_RATE : FAR_VIEW_PAINTED
}

/** Bytes of GPU memory the far view's picture takes at a tier: colour (RGBA8) and one depth buffer (32 bit). */
export function farViewTargetBytes(tier: FarViewTier, openingAspect: number): number {
  if (tier === FAR_VIEW_PAINTED) return FAR_CUBE_SIZE * FAR_CUBE_SIZE * 4 * 6 + FAR_CUBE_SIZE * FAR_CUBE_SIZE * 4
  const w = FAR_PLANE_WIDTH[tier], h = Math.round(w / openingAspect)
  return w * h * 8
}
