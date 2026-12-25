/**
 * The dim-light rule (dimLight.ts, #1156) as shader nodes. The two world lights in terminatorNodes.ts
 * apply it, so every lit opaque world surface follows it without knowing about it.
 */
import { Vector2, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, diffuseColor, dot, float, max, min, normalView, pow, renderGroup, uniform, vec3 } from 'three/tsl'
import { nightFaceLight, nightGroundLightU, openGroundMinimumRadiance, standingMinimumRadiance } from '../terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from '../terrain/caves/skyAccessParams'
import { DIM_GAIN_MAX, DIM_GAIN_MIN, DIM_GROUND_PART, DIM_LEAST, dimLight } from './dimLight'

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
const dimGainOf = (rgb: N, part = 1): N => Fn(() => {
  const out = float(1).toVar()
  If(dimU.x.greaterThan(0.001), () => {
    out.assign((pow as N)(dimU.y.div(max(dot(rgb, WEIGHTS), DIM_LEAST)), dimU.x.mul(part)).clamp(DIM_GAIN_MIN, DIM_GAIN_MAX))
  })
  return out
})()

/**
 * The luminance rock's or ground's colour shows of the night's light under the rule. The ground's night minimum
 * (alpineCliffs/surface.ts) fills up from this. Were it to count the plain reflectance, pale rock would be
 * credited with light the rule takes away and come out darker than the turf beside it (#1035).
 */
export const dimReflectance = (rgb: N): N => dot(rgb, WEIGHTS).mul(dimGainOf(rgb, DIM_GROUND_PART))

const gains = new WeakMap<NodeBuilder, N>()
/** The light's multiplier for the surface being shaded, worked out once per shader. */
export function dimGainHere(builder: NodeBuilder): N {
  const cached = gains.get(builder)
  if (cached) return cached
  const made = (dimGainOf(diffuseColor.rgb, builder.material?.userData?.ownNightMinimum ? DIM_GROUND_PART : 1) as N).toVar()
  gains.set(builder, made)
  return made
}

/**
 * The night's minimum as light, for everything that stands on the ground (irradiance): what the world's
 * ground, seen edge-on, would need to show its own minimum (#715), less what the night already gives it. As
 * light it falls on a tree's own paint and into its own shade, so needles stay darker than leaves and a crown
 * keeps its form; as the flat tone rock has, it turned a wood into grey cut-outs. Paint paler than the ground
 * needs less of it for the same tone and gets less: the ground's whole share made aspens glow.
 *
 * `skyShare` is the share of the sky's light a hill's shadow leaves here (weather/terrainShade.ts), or null:
 * the light that is really there is what the minimum is measured from, or shaded land dips before the night.
 * Rock, ground and low cover (`ownMinimum`) emit their minimum as if in the open, so they get back only what
 * the shade took of it.
 */
export function dimMinimumLight(ownMinimum: boolean, skyShare: N | null): N {
  if (!ownMinimum) {
    const here = skyShare ? nightGroundLightU.mul(skyShare) : nightGroundLightU
    return standingMinimumRadiance.div(dot(diffuseColor.rgb, WEIGHTS).mul(dimGainOf(diffuseColor.rgb)).max(dimU.y)).sub(here).max(0).mul(Math.PI)
  }
  if (!skyShare) return null
  const need = dot(openGroundMinimumRadiance, WEIGHTS).mul(CAVE_MIN_EDGE).div(dimReflectance(diffuseColor.rgb).max(DIM_LEAST)).toVar()
  return min(nightFaceLight(normalView), need).sub(min(nightFaceLight(normalView, skyShare), need)).mul(Math.PI)
}
