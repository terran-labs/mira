/**
 * The dim-light rule (dimLight.ts, #1156) as shader nodes. The two world lights in terminatorNodes.ts
 * apply it, so every lit opaque world surface follows it without knowing about it.
 */
import { Vector2, type Material, type NodeBuilder } from 'three/webgpu'
import { Fn, If, diffuseColor, dot, float, max, min, mix, normalView, pow, renderGroup, uniform, vec3 } from 'three/tsl'
import { nightFaceLight, nightGroundLightU, openGroundMinimumRadiance, openGroundMinimumRise, openGroundMinimumShape, standingMinimumRadiance } from '../terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE, NIGHT_FORM_MAX, NIGHT_RELIEF_LEAST } from '../terrain/caves/skyAccessParams'
import { DIM_GAIN_MAX, DIM_GAIN_MIN, DIM_GROUND_PART, DIM_LEAST, dimLight } from './dimLight'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

const value = new Vector2()
/** (exponent, the ground's reference reflectance). */
const dimU: N = (uniform(value) as N).setGroup(renderGroup).onRenderUpdate(() => value.set(dimLight.exponent, dimLight.reference))

/**
 * Whether a material takes the rule. Vehicles keep their showroom paint and their own night fill; see-through
 * surfaces are water, glass and effects. A vehicle's material says so with any of three marks: `ownNightLook`
 * (nightReadability.ts), `nightReadable` (a copy handed a graph that already has the fill, sharedPlain.ts) or
 * `sharedShowroom` (pooled paint). three leaves userData out of its shader key, so a copy without the mark would
 * share one shader with the original, and whichever was built first would decide for both.
 */
export function followsDimLight(material: Material | null | undefined): boolean {
  if (!material || material.transparent) return false
  const marks = material.userData
  return !(marks?.ownNightLook || marks?.nightReadable || marks?.sharedShowroom)
}

/** The rule's light falls on the gloss as well as the paint, so a clear coat is never lit more: its glint would treble. */
const gainMax = (material: Material | null | undefined): number =>
  ((material as { clearcoat?: number } | null | undefined)?.clearcoat ?? 0) > 0 ? 1 : DIM_GAIN_MAX

const WEIGHTS = vec3(0.2126, 0.7152, 0.0722)

/** The multiplier the rule gives the light on a linear colour: dimLight.ts dimGain of its luminance. */
const dimGainOf = (rgb: N, part = 1, most = DIM_GAIN_MAX): N => Fn(() => {
  const out = float(1).toVar()
  If(dimU.x.greaterThan(0.001), () => {
    out.assign((pow as N)(dimU.y.div(max(dot(rgb, WEIGHTS), DIM_LEAST)), dimU.x.mul(part)).clamp(DIM_GAIN_MIN, most))
  })
  return out
})()

/**
 * The luminance rock's or ground's colour shows of the night's light under the rule. The ground's night minimum
 * (alpineCliffs/surface.ts) fills up from this. Were it to count the plain reflectance, pale rock would be
 * credited with light the rule takes away and come out darker than the turf beside it (#1035).
 */
export const dimReflectance = (rgb: N): N => dot(rgb, WEIGHTS).mul(dimGainOf(rgb, DIM_GROUND_PART))

/**
 * The night minimum's share on a steep face, by its light and paint: nightFormOnFace (skyAccessParams.ts). `paint` is
 * the luminance the rule leaves of its colour, `light` its nightFaceLight.
 */
export const nightFaceForm = (paint: N, light: N): N => {
  const shown = paint.mul(light.add(NIGHT_RELIEF_LEAST)).toVar(), level = dimU.y.mul(nightGroundLightU.add(NIGHT_RELIEF_LEAST))
  return shown.div(shown.add(level.mul(NIGHT_FORM_MAX - 1))).mul(NIGHT_FORM_MAX * (1 - CAVE_MIN_EDGE)).add(CAVE_MIN_EDGE)
}

const gains = new WeakMap<NodeBuilder, N>()
/** The light's multiplier for the surface being shaded, worked out once per shader. */
export function dimGainHere(builder: NodeBuilder): N {
  const cached = gains.get(builder)
  if (cached) return cached
  const made = (dimGainOf(diffuseColor.rgb, builder.material?.userData?.ownNightMinimum ? DIM_GROUND_PART : 1, gainMax(builder.material)) as N).toVar()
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
 * What the night gives is counted on the face itself: a boulder's side turned from the starlight, credited with
 * level ground's, stood black beside a cliff that did not. Foliage (`userData.foliage`) is counted as level
 * ground, or every leaf in a crown would come up to the same tone and the crown would lose its form.
 * Rock, ground and low cover (`ownNightMinimum`) emit their minimum as if in the open, so they get back only what
 * the shade took of it. Everything but foliage takes more of the minimum the more the night shows of a face
 * (nightFaceForm), or a boulder's whole dark side comes up to one flat tone.
 */
export function dimMinimumLight(material: Material, skyShare: N | null): N {
  if (!material.userData.ownNightMinimum) {
    const paint = dot(diffuseColor.rgb, WEIGHTS).mul(dimGainOf(diffuseColor.rgb, 1, gainMax(material))).toVar(), least = standingMinimumRadiance.div(paint.max(dimU.y))
    if (material.userData.foliage) return least.sub(skyShare ? nightGroundLightU.mul(skyShare) : nightGroundLightU).max(0).mul(Math.PI)
    const here = nightFaceLight(normalView, skyShare).toVar()
    return least.mul(mix(float(1), nightFaceForm(paint, here).div(CAVE_MIN_EDGE), openGroundMinimumShape.z)).sub(here).max(0).mul(Math.PI)
  }
  if (!skyShare) return null
  const open = nightFaceLight(normalView).toVar()
  const need = dot(openGroundMinimumRadiance, WEIGHTS).mul(CAVE_MIN_EDGE).mul(openGroundMinimumRise(dot(diffuseColor.rgb, WEIGHTS), normalView, open)).div(dimReflectance(diffuseColor.rgb).max(DIM_LEAST)).toVar()
  return min(open, need).sub(min(nightFaceLight(normalView, skyShare), need)).mul(Math.PI)
}
