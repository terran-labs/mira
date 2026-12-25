/**
 * The dim-light rule (dimLight.ts, #1156) as shader nodes. The two world lights in terminatorNodes.ts
 * apply it, so every lit opaque world surface follows it without knowing about it.
 */
import { Vector2, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, diffuseColor, dot, max, pow, renderGroup, uniform, vec3 } from 'three/tsl'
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

/** The multiplier the rule gives a linear colour's light, per channel: dimLight.ts dimGain. */
const dimGainOf = (rgb: N): N => Fn(() => {
  const out = vec3(1).toVar()
  If(dimU.x.greaterThan(0.001), () => {
    out.assign((pow as N)(dimU.y.div(max(rgb, vec3(DIM_LEAST))), vec3(dimU.x)).clamp(DIM_GAIN_MIN, DIM_GAIN_MAX))
  })
  return out
})()

/**
 * The luminance a colour shows of the night's light under the rule. The ground's night minimum
 * (alpineCliffs/surface.ts) fills up from this. Were it to count the plain reflectance, pale rock would be
 * credited with light the rule takes away and come out darker than the turf beside it (#1035).
 */
export const dimReflectance = (rgb: N): N => dot(rgb.mul(dimGainOf(rgb)), WEIGHTS)

const gains = new WeakMap<NodeBuilder, { colour: N; level: N }>()
/** The light's multiplier for the surface being shaded, per channel and as one luminance, once per shader. */
export function dimGainHere(builder: NodeBuilder): { colour: N; level: N } {
  const cached = gains.get(builder)
  if (cached) return cached
  const own = max(diffuseColor.rgb, vec3(DIM_LEAST))
  const colour = (dimGainOf(diffuseColor.rgb) as N).toVar()
  const made = { colour, level: (dot(own.mul(colour), WEIGHTS).div(dot(own, WEIGHTS)) as N).toVar() }
  gains.set(builder, made)
  return made
}
