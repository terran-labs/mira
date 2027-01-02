/** Standing spires and slabs. The ground takes its roughness from the maps. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, diffuseColor, normalView, normalViewGeometry, positionViewDirection, renderGroup, roughness, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { nightUpU, skyAccessLight } from './caves/skyAccessNodes'

type Signal = any // TSL node

export const FIRE_ROCK = [0x151618, 0x36383a] as const
// SkyEnvironmentMap scales the scene map by .15. Restore its radiance for
// the glass reflection only. The diffuse sky keeps the scene intensity.
const FIRE_REFLECTION = 1 / .15
const SUN = [1.05, 1, .99] as const
// Strength of sunlight reflected by a resolved edge between two near cuts.
const SUN_FLASH_GAIN = .98

/** A fixed cleavage direction in world space. A cut varies slightly
 * from the next one, but stays put as the camera goes by. */
export function fireCut(plane: Signal) {
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const lean = plane.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().sub(.25)
  return { normal: plane.add(axis.mul(lean.mul(.13))).normalize(), roughness: lean.mul(.72) }
}

class FireGlassLighting extends PhysicalLightingModel {
  override indirectSpecular(builder: NodeBuilder): void {
    const { radiance } = (builder as Signal).context
    radiance.mulAssign(FIRE_REFLECTION)
    super.indirectSpecular(builder)
  }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    const weights = vec3(.2126, .7152, .0722)
    const incidence = normalView.dot(input.lightDirection).max(0)
    // The narrow polished lips catch the key. Coarse faces keep the
    // ordinary GGX lobe. Both use the key after the shadow test.
    const glint = input.lightColor.dot(weights).mul(incidence).mul(roughness.oneMinus().pow(10)).mul(.43)
    const shine = flash.dot(weights)
    input.reflectedLight.directSpecular.addAssign(vec3(...SUN).mul(shine.add(glint)))
  }
}

export const fireSpecular = () => Object.assign(
  () => new FireGlassLighting(), { frontFacesOnly: true },
)

// At low sun the shaded side sees mostly the opposite bank in the
// mirror direction. Unresolved facets still catch the open hemisphere.
const skyReturn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => {
  const { sky, bounce, night, groundLight } = skyAccessLight
  return Math.min(.25, sky + bounce) * (1 - night) + groundLight * 1.58 * night
})

class FireGroundLighting extends PhysicalLightingModel {
  constructor(private readonly natural: Signal, private readonly kept: Signal, private readonly rim: Signal) { super() }

  override indirectRadiance(): void {
    // The hemisphere already supplies diffuse fill. Reflect the filtered sky
    // from AdaptiveRoughEnvironment only, without r188's second horizon.
  }

  override indirectSpecular(builder: NodeBuilder): void {
    const { radiance } = (builder as Signal).context
    radiance.mulAssign(FIRE_REFLECTION)
    super.indirectSpecular(builder)
  }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    const spec = flash.mul(this.kept).toVar()
    if (!this.rim) { input.reflectedLight.directSpecular.addAssign(spec); return }

    // The half vector must cross the ridge. Use the stable land normal
    // for incidence and the shadowed light colour for the available sun.
    const incidence = normalViewGeometry.dot(input.lightDirection).max(0)
    const half = input.lightDirection.add(positionViewDirection).normalize()
    const crest = cameraViewMatrix.mul(vec4(this.rim.x, 0, this.rim.y, 0)).xyz.cross(normalViewGeometry).toVar()
    const coverage = crest.length().toVar()
    const offset = crest.dot(half).abs().div(coverage.max(.001))
    const alignment = smoothstep(.04, .32, offset).oneMinus().pow2()
    const spark = coverage.mul(SUN_FLASH_GAIN).mul(incidence.sqrt()).mul(alignment).mul(this.kept)
    // Distant crowns already carry the shadowed key through the neutral
    // GGX lobe. Give just that share the same sunlight as the close cuts.
    const weights = vec3(.2126, .7152, .0722)
    const near = input.lightColor.dot(weights).mul(spark)
    const far = spec.dot(weights).mul(this.rim.z)
    input.reflectedLight.directSpecular.addAssign(spec.mul(this.rim.z.oneMinus()).add(vec3(...SUN).mul(near.add(far))))
  }

  override ambientOcclusion(builder: NodeBuilder): void {
    super.ambientOcclusion(builder)
    const { reflectedLight: light, ambientOcclusion, irradiance, radiance } = (builder as Signal).context
    // Reuse the two filtered sky signals. On sand the reflection sample
    // is skipped, so the diffuse sky alone supplies the colour.
    const weights = vec3(.2126, .7152, .0722)
    const sky = irradiance.add(radiance.mul(2)).max(0).add(.001).sqrt().toVar()
    const tint = sky.div(sky.dot(weights)).mul(.53).add(.47)
    const up = normalView.dot(nightUpU).clamp(0, 1)
    const rim = normalView.dot(positionViewDirection).abs().oneMinus()
    const response = up.mul(.52).add(.52).add(rim.mul(rim).mul(.29))
    const body = diffuseColor.rgb.dot(weights).clamp(0, .053).sqrt()
    const seen = light.indirectDiffuse.add(light.directDiffuse).add(light.indirectSpecular).dot(weights)
    const target = skyReturn.mul(body).mul(response).mul(ambientOcclusion.mul(.37).add(.63))
    light.indirectSpecular.addAssign(tint.mul(target.sub(seen).max(0)).mul(this.natural).mul(this.kept))
  }
}

export const fireGroundLighting = (natural: Signal, kept: Signal, rim: Signal) => Object.assign(
  () => new FireGroundLighting(natural, kept, rim), { frontFacesOnly: true },
)
