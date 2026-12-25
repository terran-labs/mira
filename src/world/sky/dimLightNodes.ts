/**
 * The dim-light rule (dimLight.ts, #1156) as shader nodes. The two world lights in terminatorNodes.ts
 * apply it, so every lit opaque world surface follows it without knowing about it.
 */
import { Vector2, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, diffuseColor, dot, float, max, pow, renderGroup, uniform, vec3 } from 'three/tsl'
import { nightGroundLightU, openGroundMinimumRadiance } from '../terrain/caves/skyAccessNodes'
import { DIM_GAIN_MAX, DIM_GAIN_MIN, DIM_LEAST, dimLight } from './dimLight'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

const value = new Vector2()
/** (exponent, the ground's reference reflectance). */
const dimU: N = (uniform(value) as N).setGroup(renderGroup).onRenderUpdate(() => value.set(dimLight.exponent, dimLight.reference))

/**
 * Whether a material takes the rule. Vehicles keep their showroom paint and their own night fill
 * (nightReadability.ts sets `ownNightLook`); see-through surfaces are water, glass and effects.
 */
export function followsDimLight(material: Material | null | undefined): boolean {
  return Boolean(material) && !material!.transparent && !material!.userData?.ownNightLook
}

const WEIGHTS = vec3(0.2126, 0.7152, 0.0722)

/** The multiplier the rule gives the light on a linear colour: dimLight.ts dimGain of its luminance. */
const dimGainOf = (rgb: N): N => Fn(() => {
  const out = float(1).toVar()
  If(dimU.x.greaterThan(0.001), () => {
    out.assign((pow as N)(dimU.y.div(max(dot(rgb, WEIGHTS), DIM_LEAST)), dimU.x).clamp(DIM_GAIN_MIN, DIM_GAIN_MAX))
  })
  return out
})()

/**
 * The luminance a colour shows of the night's light under the rule. The ground's night minimum
 * (alpineCliffs/surface.ts) fills up from this. Were it to count the plain reflectance, pale rock would be
 * credited with light the rule takes away and come out darker than the turf beside it (#1035).
 */
export const dimReflectance = (rgb: N): N => dot(rgb, WEIGHTS).mul(dimGainOf(rgb))

const gains = new WeakMap<NodeBuilder, N>()
/** The light's multiplier for the surface being shaded, worked out once per shader. */
export function dimGainHere(builder: NodeBuilder): N {
  const cached = gains.get(builder)
  if (cached) return cached
  const made = (dimGainOf(diffuseColor.rgb) as N).toVar()
  gains.set(builder, made)
  return made
}

/**
 * The night's minimum as light, for everything that stands on the ground (irradiance): what the world's
 * ground would need to show its own minimum (#715), less what the night already gives it. As light it falls
 * on a tree's own paint and into its own shade, so needles stay darker than leaves and a crown keeps its form.
 * As the flat tone rock has, it turned a wood into grey cut-outs.
 */
export const dimMinimumLight = (): N => openGroundMinimumRadiance.div(dimU.y).sub(nightGroundLightU).max(0).mul(Math.PI)
