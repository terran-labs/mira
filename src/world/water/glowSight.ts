/**
 * How much of a see-through thing that makes its own light reaches the camera through the
 * water the camera is in (issue 501).
 *
 * The owner, 9 December 2026: entering the water, "the vehicle's canopy and other transparent
 * effects glow very brilliantly, but the vehicle itself takes a few moments ... before I can
 * even see its body." Canopies, nozzle glows, wings, plumes and lamp beams are drawn with
 * `fog = false`: an additive or premultiplied material cannot take the scene fog, which mixes
 * an opaque water colour into its RGB and turns a faint glow into a solid box. So they skipped
 * the water entirely and shone at full strength through water that hid the hull beside them.
 *
 * Light passing through water loses the same share the opaque body's colour does. The fog node
 * (underwater.ts) keeps `kept x smoothstep(0, 0.1, kept)` of a surface's own colour, with
 * `kept = e^(-path x extinction)` and the path ending at the surface for a sight line that
 * leaves the water. A glow keeps that same share of its light, and fades out with the body
 * at range instead of floating alone in the haze. In the material that is a scale, never a
 * mix toward a fog colour:
 *
 * - additive: the light added is scaled (RGB);
 * - premultiplied (One, OneMinusSrcAlpha): RGB and alpha together, so it also holds back less
 *   of what is behind it, which is the water the body is dissolving into;
 * - alpha (SrcAlpha, OneMinusSrcAlpha): alpha only, so it thins into what is behind it.
 *
 * Each side of the lens transition uses its own medium. The output wrapper blends from the
 * result in shared air to the result in liquid, as the opaque scene fog does.
 *
 * One shader term, driven by the uniforms `Underwater.update` writes once a frame (sight.ts),
 * and guarded by a uniform so a dry pixel spends one compare. Nothing is built at a crossing.
 */
import type * as T from 'three/webgpu'
import { Fn, If, cameraPosition, cameraWorldMatrix, exp, float, inverseSqrt, max, mix, output, positionView, vec3, vec4 } from 'three/tsl'
import { lensBlend, mediumHere } from './drawnSurface'
import { sightNumbers as o, waterSightNodes } from './sight'
import { airFogOf } from './underwater'
import { airAtFragment, fogLayersOf, fogSource, scaleSourceFog } from '../weather/fog'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * Share (0..1) of a glow's light that reaches the camera. `under` is 0..1 how far the pixel is
 * seen from inside the liquid, `waterPath` the metres of liquid along the sight line and
 * `extinction` its loss per metre. The same share the fog node leaves of an opaque surface
 * (`groundSeenThroughWater` with the camera in the water). Numbers, for tests.
 */
export function lightSeenThroughWater(under: number, waterPath: number, extinction: number): number {
  const kept = o.decay(waterPath, extinction)
  return o.mix(1, o.mul(kept, o.smoothstep(0, 0.1, kept)), under)
}

/** Liquid transmission to the fragment, called only for the submerged part of the lens. */
function liquidGlowTransmission(): N {
  const [extinction, level, , lava] = waterSightNodes
  return Fn(([ext, lvl, isLava]: [N, N, N]) => {
    const distSq = max(positionView.dot(positionView), 1e-10).toVar()
    const invDist = inverseSqrt(distSq).toVar()
    const distance = distSq.mul(invDist).toVar()
    const viewY = cameraWorldMatrix.mul(vec4(positionView, 0)).y.mul(invDist).toVar()
    const path = distance.toVar()
    // The rising sight line can exit water at the surface. Lava fills the full path.
    If(viewY.greaterThan(0).and(isLava.lessThan(0.5)), () => {
      path.assign(distance.min(lvl.sub(cameraPosition.y).max(0).div(viewY.max(1e-5))))
    })
    const kept = exp(path.mul(ext).negate()).toVar()
    const within = kept.toVar()
    // The fog node's soft last tenth.
    If(kept.lessThan(0.1), () => {
      const k = kept.mul(10).toVar()
      within.assign(kept.mul(k.mul(k).mul(float(3).sub(k.mul(2)))))
    })
    return within
  })(extinction, level, lava)
}

/** How a material's output combines with what is behind it. */
export type GlowBlend = 'additive' | 'premultiplied' | 'alpha'

/** Materials faded with the water, and how, for checks. */
export const glowsFadedWithWater = new WeakMap<T.Material, GlowBlend>()

/**
 * Fade a self-lit see-through node material with the water between it and the camera. Wraps
 * the material's final output (after its colour, opacity and any output node of its own), so
 * it works whatever builds the colour. Call once, when the material is built.
 */
/** Shared default-output faded nodes by blend mode so per-vehicle materials share one shader graph. */
const defaultFadedOutputs: Partial<Record<GlowBlend, N>> = {}

function buildFadedOutput(base: N, blend: GlowBlend): N {
  return Fn(([], builder: N) => {
    const colour = vec4(base).toVar()
    const wet = float(mediumHere(lensBlend)).toVar()
    const result = vec4(colour).toVar()
    const layers = fogLayersOf(airFogOf(builder.fogNode))
    if (layers?.airAt) If(wet.lessThan(1), () => {
      result.assign(scaleSourceFog(colour, builder.material, () =>
        fogSource(colour, airAtFragment(layers, builder.material), builder.material)))
    })
    If(wet.greaterThan(0), () => {
      const share = liquidGlowTransmission().toVar()
      if (blend === 'alpha') {
        const wetAlpha = colour.a.mul(float(share)).toVar()
        const alpha = mix(float(result.a), float(wetAlpha), wet).toVar()
        // Blend the two results by their actual coverage, then return to straight alpha.
        const rgb = vec3(mix(result.rgb.mul(result.a), colour.rgb.mul(wetAlpha), wet))
        const straight = rgb.div(vec3(max(alpha, 1e-8)))
        result.assign(vec4(straight.x, straight.y, straight.z, alpha))
      } else {
        const liquid = blend === 'additive' ? vec4(colour.rgb.mul(share), colour.a) : colour.mul(share)
        result.assign(mix(result, liquid, wet))
      }
    })
    return result
  })()
}

export function fadeGlowWithWater<M extends T.Material>(material: M, blend: GlowBlend): M {
  const m = material as unknown as { isNodeMaterial?: boolean; fog: boolean; outputNode: N | null }
  if (!m.isNodeMaterial) throw new Error(`fadeGlowWithWater needs a node material: ${material.name || material.type}`)
  if (glowsFadedWithWater.has(material)) return material
  m.fog = false // The final output wrapper owns air and liquid for these materials.
  if (!m.outputNode) {
    m.outputNode = defaultFadedOutputs[blend] ??= buildFadedOutput(output, blend)
  } else {
    m.outputNode = buildFadedOutput(m.outputNode, blend)
  }
  glowsFadedWithWater.set(material, blend)
  return material
}
