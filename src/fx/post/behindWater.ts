/**
 * How much of what lies behind the water still shows at a pixel, so that clouds stay behind a wave (#1990).
 *
 * The clouds are laid over the picture after the water is drawn, because from above the deck they stand before the sea. They
 * know what is in front of them by depth, and water writes none. A planet-sized ball at sea level stands in for it
 * (cloudOrbit.ts), which a wave rises above: its crest had the depth of open sky, and the clouds were laid on it.
 *
 * So each sheet of water, and glass and falls at its place in the order, leaves its cover in the alpha of the scene's picture
 * while the backdrop draws it (CloudBackdrop.ts). Blending does it: alpha becomes `alpha x (1 - cover) - cover`. From the 1
 * that solid things and the sky leave, `(alpha + 1) / 2` is then the share of light that passes every sheet together, and the
 * cloud pass reads that alpha with the colour: no pass, texture or draw more.
 *
 * Other marks live in the same alpha: openings 0 to 1 (glowMark.ts), wildlife -4 (animalHistory.ts), cracks in ice -256
 * (water/refraction.ts). Anything under -1 is theirs, and no water stands before it. The backdrop leaves 1 where there was
 * water, as ordinary blending would have.
 */
import {
  AddEquation, CustomBlending, NormalBlending, OneFactor, OneMinusSrcAlphaFactor, ReverseSubtractEquation, SrcAlphaFactor,
  type BlendingDstFactor, type BlendingEquation, type BlendingSrcFactor, type Material,
} from 'three/webgpu'
import { clamp, float, select, smoothstep } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Below this an alpha is another's mark. A sheet of full cover leaves -1. */
const WATER_LEAST = -1.01

/** What one sheet of `cover` (0 to 1) leaves of an alpha: the blend below, for tests. */
export const coverAlpha = (alpha: number, cover: number): number => alpha * (1 - cover) - cover

/** Share of what lies behind the water that still shows, from the alpha it left. 1 where no water was drawn. */
export const seenThroughWater = (alpha: number): number => alpha < WATER_LEAST ? 1 : Math.min(1, Math.max(0, (alpha + 1) / 2))
export const seenThroughWaterNode = (alpha: N): N => select(alpha.lessThan(WATER_LEAST), float(1), clamp(alpha.add(1).mul(0.5), 0, 1))

/** The alpha to leave once the clouds are laid: 1 where water stood, an opening's or an animal's own mark elsewhere. `marks`: openings are read this frame. */
export const withoutWater = (alpha: number, marks: boolean): number => alpha < WATER_LEAST || (marks && alpha >= 0) ? alpha : 1
export const withoutWaterNode = (alpha: N, marks: N): N =>
  select(alpha.lessThan(WATER_LEAST).or(marks.greaterThan(0).and(alpha.greaterThanEqual(0))), alpha, float(1))

/**
 * 1 while the camera is well under the clouds, where whatever water it sees stands before them, and 0 from three quarters of
 * the way up to their base: from above, the clouds stand before the sea.
 */
export const UNDER_CLOUDS_FROM = 0.5
export const UNDER_CLOUDS_TO = 0.75
export const underCloudsNode = (cameraY: N, base: N): N => smoothstep(base.mul(UNDER_CLOUDS_FROM), base.mul(UNDER_CLOUDS_TO), cameraY).oneMinus()

/** Whether a sheet blends the plain way, so that its alpha is its cover. Added light and premultiplied layers cover otherwise. */
export const coversPlainly = (material: Material): boolean =>
  material.transparent && material.blending === NormalBlending && !material.premultipliedAlpha

interface Blend {
  blending: Material['blending']
  blendSrc: BlendingSrcFactor; blendDst: BlendingDstFactor; blendEquation: BlendingEquation
  blendSrcAlpha: number | null; blendDstAlpha: number | null; blendEquationAlpha: number | null
}
const MARKING: Blend = {
  // The colour as NormalBlending has it.
  blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor, blendEquation: AddEquation,
  blendSrcAlpha: OneFactor, blendDstAlpha: OneMinusSrcAlphaFactor, blendEquationAlpha: ReverseSubtractEquation,
}
const was = { ...MARKING }

/** Draw with the sheet leaving its cover in the alpha. Its colour is the same, and the material is as it was afterwards. */
export function drawMarkingCover(material: Material, draw: () => void): void {
  const m = material as unknown as Blend
  for (const key in MARKING) (was as Record<string, unknown>)[key] = m[key as keyof Blend]
  Object.assign(m, MARKING)
  try { draw() } finally { Object.assign(m, was) }
}
