/** Standing spires and slabs. The ground takes its roughness from the maps. */
import { PhysicalLightingModel, Vector2, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, diffuseColor, normalView, normalViewGeometry, positionViewDirection, renderGroup, roughness, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { smoothstep as fade } from '../sky/skyMath'
import { nightUpU, openGroundMinimumRadiance, skyAccessLight } from './caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from './caves/skyAccessParams'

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

/**
 * Unresolved-facet sky return on Fire's dark volcanic glass (#1813, #2125).
 *
 * By day, Fire's cosmic sky dome is dark overhead so rough obsidian glass needs a subtle
 * diffuse-sky microfacet return to read as dark basalt rather than dead matte black.
 * At low sun the horizon glow narrows, and through dusk/night `outdoorMinimum`
 * (`openGroundMinimumRadiance`, #715/#1151) already holds the grade-calibrated ground floor,
 * so the microfacet return scales down cleanly and stays bounded against `exposure` instead
 * of washing Fire's dusk and night terrain brighter than noon.
 */
export function fireSkyReturn(
  sky: number,
  bounce: number,
  keyDirY: number,
  night: number,
  duskFloor: number,
  groundLight: number,
  exposure: number,
): number {
  const safeSky = Number.isFinite(sky) && sky > 0 ? sky : 0
  const safeBounce = Number.isFinite(bounce) && bounce > 0 ? bounce : 0
  const safeKeyY = Number.isFinite(keyDirY) ? keyDirY : 0
  const safeNight = Number.isFinite(night) ? Math.min(1, Math.max(0, night)) : 0
  const safeDusk = Number.isFinite(duskFloor) ? Math.min(1, Math.max(0, duskFloor)) : 0
  const safeGround = Number.isFinite(groundLight) && groundLight > 0 ? groundLight : 0
  const safeExp = Number.isFinite(exposure) && exposure > 0 ? Math.max(0.25, exposure) : 0.45
  const lowSun = 0.45 + 0.55 * fade(0.15, 0.5, safeKeyY)
  const duskFade = 1 - 0.55 * safeDusk
  const dayRaw = Math.min(.25, safeSky + safeBounce) * lowSun * duskFade
  const dayTerm = Math.min(dayRaw, (.125 * lowSun * duskFade) / safeExp)
  const nightTerm = Math.min(safeGround * .22, .012 / safeExp)
  return dayTerm * (1 - safeNight) + nightTerm * safeNight
}

// (microfacet sky return, open-air hemisphere irradiance reference for hill-shadow modulation).
const skyReturnState = new Vector2()
const skyReturn = uniform(skyReturnState).setGroup(renderGroup).onRenderUpdate((frame) => {
  const { sky, bounce, keyDir, night, duskFloor, groundLight } = skyAccessLight
  const rawExp = (frame.renderer as { toneMappingExposure?: number } | null)?.toneMappingExposure
  const exposure = Number.isFinite(rawExp) && rawExp! > 0 ? rawExp! : .45
  const openIrradiance = Math.max(1e-4, Math.PI * (sky * .8 + bounce * .2))
  return skyReturnState.set(
    fireSkyReturn(sky, bounce, keyDir.y, night, duskFloor, groundLight, exposure),
    openIrradiance,
  )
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
      .add(openGroundMinimumRadiance.dot(weights).mul(CAVE_MIN_EDGE))
    const hillShare = irradiance.dot(weights).div(skyReturn.y).clamp(.45, 1)
    const target = skyReturn.x.mul(body).mul(response).mul(hillShare).mul(ambientOcclusion.mul(.37).add(.63))
    light.indirectSpecular.addAssign(tint.mul(target.sub(seen).max(0)).mul(this.natural).mul(this.kept))
  }
}

export const fireGroundLighting = (natural: Signal, kept: Signal, rim: Signal) => Object.assign(
  () => new FireGroundLighting(natural, kept, rim), { frontFacesOnly: true },
)
