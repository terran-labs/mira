/**
 * World arch (#993): the far view's settings, on the registry so they can be tuned live.
 *
 * `arch.farView` is the one a quality level owns (its rows are in `src/core/quality.ts`); the rest
 * are the look, the player's to keep. No three.js imports.
 */
import { defineParam } from '../../../shared/params'
import { FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED, type FarViewTier } from './contract'

/**
 * How the far view is produced: 0 painted once as two stills, 1 redrawn small about ten times a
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
/** Strength of the destination's own haze in the far view (1 as the game draws it there, 0 none). */
export const archFarAir = defineParam({
  id: 'arch.farAir', label: 'World arch: far world haze', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** Strength of the grain the far ground's shader adds between its coarse samples. Its rock's own layers are not part of it. */
export const archFarDetail = defineParam({
  id: 'arch.farDetail', label: 'World arch: far ground detail', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Brightness of the far view against the near world. */
export const archFarExposure = defineParam({
  id: 'arch.farExposure', label: 'World arch: far view brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0.2, max: 3, step: 0.05,
})

/**
 * How the painted tier's two stills are painted: 1 through a four-sample picture (28 MB held
 * while painting), 0 through a one-sample picture 1.4 times the size each way, smoothed down
 * (12 MB while painting, under the 16 MB a phone may spend). Set by the quality level's row,
 * which is 0 on the mobile profile. Either way the memory is freed when the paint ends.
 */
export const archFarPaint = defineParam({
  id: 'arch.farPaint', label: 'World arch: painted far view, 1 four samples, 0 light', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})
/** How much larger each way the one-sample picture is than the still it is smoothed down to. */
export const FAR_PAINT_GROW = 1.4

/** Each of the two still pictures, pixels. */
export const FAR_PICTURE_WIDTH = 1024, FAR_PICTURE_HEIGHT = 768
/** Half the angle each still picture spans across, as a tangent: 60 degrees wide, 20 degrees long. Down, by the picture's shape. */
export const FAR_WIDE_TAN = Math.tan(Math.PI / 3), FAR_LONG_TAN = Math.tan(Math.PI / 9)
/**
 * Where the stills are painted from: this high over the far sill and this far back from it, metres,
 * which is about where the chase camera is as the vehicle comes up to the opening. The opening's
 * shader slides the ground of that picture to where the driver's own eye would see it.
 */
export const FAR_PICTURE_EYE = 2.4, FAR_PICTURE_BACK = 14
/** Samples a pixel when a still picture is painted (once per destination, so they are spent) and in the low rate and live pictures. */
export const FAR_PICTURE_SAMPLES = 4, FAR_PLANE_SAMPLES = 4
/** Width of the redrawn picture per tier, pixels; its height follows the opening's shape. */
export const FAR_PLANE_WIDTH: Readonly<Record<FarViewTier, number>> = { [FAR_VIEW_PAINTED]: 0, [FAR_VIEW_LOW_RATE]: 256, [FAR_VIEW_LIVE]: 512 }
/** Seconds between redraws at the low rate tier. */
export const FAR_LOW_RATE_INTERVAL = 0.1

/** The tier the setting names, whatever was typed into it. */
export function farViewTier(value: number = archFarView.value): FarViewTier {
  return value >= 1.5 ? FAR_VIEW_LIVE : value >= 0.5 ? FAR_VIEW_LOW_RATE : FAR_VIEW_PAINTED
}

/**
 * Bytes of GPU memory the far view's picture holds at a tier. Painted as two stills: their colour
 * (RGBA8) only; the many-sample picture and depth they are painted through live only while
 * painting (`farViewPaintBytes`). Low rate and
 * live: the shown colour, and the many-sample colour and depth behind it.
 */
export function farViewTargetBytes(tier: FarViewTier, openingAspect: number): number {
  if (tier === FAR_VIEW_PAINTED) return FAR_PICTURE_WIDTH * FAR_PICTURE_HEIGHT * 4 * 2
  const w = FAR_PLANE_WIDTH[tier], h = Math.round(w / openingAspect)
  return w * h * (4 + FAR_PLANE_SAMPLES * 8)
}

/** Bytes held only while the two still pictures are being painted, then freed: four-sample colour and depth and the colour they resolve to, or the larger one-sample colour and depth. */
export function farViewPaintBytes(paint: number = archFarPaint.value): number {
  if (paint >= 0.5) return FAR_PICTURE_WIDTH * FAR_PICTURE_HEIGHT * (4 + FAR_PICTURE_SAMPLES * 8)
  return Math.round(FAR_PICTURE_WIDTH * FAR_PAINT_GROW) * Math.round(FAR_PICTURE_HEIGHT * FAR_PAINT_GROW) * 8
}
