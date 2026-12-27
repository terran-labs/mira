import { FloatType, HalfFloatType, type Texture } from 'three/webgpu'
import { output, uniform, vec4 } from 'three/tsl'

/** Only the opaque scene feeding depth-only TAAU can borrow alpha. Shadow,
 * reflection, direct and velocity draws keep the material's ordinary output. */
export const animalHistoryTargets = new WeakSet<Texture>()

/** What wildlife writes into the scene's alpha. */
export const ANIMAL_MARK = -4

export function animalAlpha(target?: Texture): number {
  // Negative values cannot be confused with glass, alpha-to-coverage leaves or
  // additive light. At -4 (ANIMAL_MARK) the centre survives a quarter-weight bilinear sample
  // against opaque neighbours. Normal transparent cover fades it toward 1.
  return target && (target.type === HalfFloatType || target.type === FloatType)
    && animalHistoryTargets.has(target) ? ANIMAL_MARK : 1
}

const alpha = uniform(1).onObjectUpdate(({ object, renderer }) =>
  object?.userData.articulatedFauna ? animalAlpha(renderer?.getRenderTarget()?.texture) : 1)

/**
 * Whether one read of the scene's alpha is wildlife's. The ice shelf in a crack writes a mark of its own into the same
 * alpha, far lower (WATER_MARK, water/refraction.ts), and is to be smoothed like any ground (#1019). Ask it of each
 * read, not of the least of several: a shelf pixel would hide an animal's beside it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const isAnimal = (alphaHere: any): any => alphaHere.lessThan(0).and(alphaHere.greaterThan(2 * ANIMAL_MARK))

/** Use only on opaque wildlife after material shading and atmospheric fog. */
export const animalOutput = vec4(output.rgb, alpha)
