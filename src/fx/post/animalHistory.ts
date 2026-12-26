import { FloatType, HalfFloatType, type Texture } from 'three/webgpu'
import { output, uniform, vec4 } from 'three/tsl'

/** Only the opaque scene feeding depth-only TAAU can borrow alpha. Shadow,
 * reflection, direct and velocity draws keep the material's ordinary output. */
export const animalHistoryTargets = new WeakSet<Texture>()

export function animalAlpha(target?: Texture): number {
  // Negative values cannot be confused with glass, alpha-to-coverage leaves or
  // additive light. At -4 the centre survives a quarter-weight bilinear sample
  // against opaque neighbours. Normal transparent cover fades it toward 1.
  return target && (target.type === HalfFloatType || target.type === FloatType)
    && animalHistoryTargets.has(target) ? -4 : 1
}

const alpha = uniform(1).onObjectUpdate(({ object, renderer }) =>
  object?.userData.articulatedFauna ? animalAlpha(renderer?.getRenderTarget()?.texture) : 1)

/** Use only on opaque wildlife after material shading and atmospheric fog. */
export const animalOutput = vec4(output.rgb, alpha)
