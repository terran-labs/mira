/**
 * World arch (#993): the far view's settings, on the registry so they can be tuned live.
 *
 * `arch.farView` is the one a quality level owns (its rows are in `src/core/quality.ts`); the rest
 * are the look, the player's to keep. No three.js imports.
 */
import { worldArch } from './params'
import { defineParam } from '../../../shared/params'
import { FAR_LAYERS, FAR_LAYERS_BYTES, FAR_LAYERS_SLICES, fullPainting, phonePainting, FAR_SPARE_BYTES } from './farLayers'
import { FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED, type FarViewTier } from './contract'

/**
 * How the far view is produced: 0 painted once as three layers by distance, 1 redrawn small about ten times a
 * second with true parallax, 2 redrawn every frame. Set by the quality level.
 */
export const archFarView = defineParam({
  id: 'arch.farView', label: 'World arch far view: 0 painted, 1 low rate, 2 live', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: FAR_VIEW_LIVE, min: FAR_VIEW_PAINTED, max: FAR_VIEW_LIVE, step: 1,
})
/** Metres from the arch inside which the far view is generated and drawn. Beyond it: nothing. */
export const archFarRange = defineParam({
  id: 'arch.farRange', label: 'World arch: far view range (m)', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 420, min: 60, max: 1200, step: 10,
})
/** Strength of the destination's own haze in the far view (1 as the game draws it there, 0 none). */
export const archFarAir = defineParam({
  id: 'arch.farAir', label: 'World arch: far world haze', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 3, step: 0.05,
})
/** Strength of the grain the far ground's shader adds between its coarse samples. Its rock's own layers are not part of it. */
export const archFarDetail = defineParam({
  id: 'arch.farDetail', label: 'World arch: far ground detail', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 2, step: 0.05,
})
/** Brightness of the far view against the near world. */
export const archFarExposure = defineParam({
  id: 'arch.farExposure', label: 'World arch: far view brightness', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0.2, max: 3, step: 0.05,
})

/** Strength of the opening's own surface: its slow swells and the sky and sun on them (farPool.ts), and the light that runs over it when a vehicle leaves through it. 0: none, and the picture is untouched. */
export const archShimmer = defineParam({
  id: 'arch.shimmer', label: 'World arch: shimmer in the opening', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 2, step: 0.05,
})

/**
 * How the painted tier's picture is painted: 1 with four samples a pixel, 0 with one sample in a
 * picture 1.4 times the size each way, smoothed down. It is painted a piece a frame, so either
 * way holds a few megabytes for a fifth of a second, under the 16 MB a phone may spend, and frees them when
 * it ends (`farViewPaintBytes`). A phone always takes the light pass to keep both pictures under that limit.
 */
export const archFarPaint = defineParam({
  id: 'arch.farPaint', label: 'World arch: painted far view, 1 four samples, 0 light', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 1, min: 0, max: 1, step: 1,
})
/**
 * Widest a redrawn picture is made, pixels: the live one, and half of it for the low rate one. It is the
 * memory it takes; a redraw fills no more of it than the opening covers on screen. Set by the quality level.
 */
export const archFarPixels = defineParam({
  id: 'arch.farPixels', label: 'World arch: widest far picture (px)', group: 'Graphics', scope: 'client',
  get hidden() { return !worldArch.value },
  default: 512, min: 128, max: 1280, step: 64,
})
/** How much larger each way the one-sample picture is than the one it is smoothed down to. */
export const FAR_PAINT_GROW = 1.4

/** The tallest layer's rows: what each slice is painted through. */
export const FAR_PAINT_ROWS = Math.max(...FAR_LAYERS.map(l => l.rows))
/** Samples a pixel when the layers are painted and in the low rate and live pictures. */
export const FAR_PICTURE_SAMPLES = 4, FAR_PLANE_SAMPLES = 4
/** Width of the redrawn picture at a tier, pixels; its height follows the opening's shape. */
export function farPlaneWidth(tier: FarViewTier, widest: number = archFarPixels.value): number {
  return tier === FAR_VIEW_PAINTED ? 0 : Math.round(tier === FAR_VIEW_LOW_RATE ? widest / 2 : widest)
}
/** Seconds between redraws at the low rate tier. */
export const FAR_LOW_RATE_INTERVAL = 0.1

/** The tier the setting names, whatever was typed into it. */
export function farViewTier(value: number = archFarView.value): FarViewTier {
  return value >= 1.5 ? FAR_VIEW_LIVE : value >= 0.5 ? FAR_VIEW_LOW_RATE : FAR_VIEW_PAINTED
}

/**
 * Bytes of GPU memory the far view's picture holds at a tier. Painted: the three layers, their light twice.
 * Low rate and live: the shown colour, and the many-sample colour and depth behind it.
 */
export function farViewTargetBytes(tier: FarViewTier, openingAspect: number, size = fullPainting): number {
  if (tier === FAR_VIEW_PAINTED) return size.width * size.height * (FAR_LAYERS_BYTES + FAR_SPARE_BYTES)
  const w = farPlaneWidth(tier), h = Math.round(w / openingAspect)
  return w * h * (4 + FAR_PLANE_SAMPLES * 8)
}

/** Bytes held only while the layers are being painted, then freed: one slice's colour, distance and depth, at each sample, and with several samples the picture they resolve to. */
export function farViewPaintBytes(paint: number = archFarPaint.value, size = fullPainting): number {
  const wide = size.width / FAR_LAYERS_SLICES, rows = Math.max(...size.layers.map(l => l.rows))
  if (size !== phonePainting && paint >= 0.5) return wide * rows * ((FAR_LAYERS_BYTES + 4) * FAR_PICTURE_SAMPLES + FAR_LAYERS_BYTES)
  return Math.round(wide * FAR_PAINT_GROW) * Math.round(rows * FAR_PAINT_GROW) * (FAR_LAYERS_BYTES + 4)
}
