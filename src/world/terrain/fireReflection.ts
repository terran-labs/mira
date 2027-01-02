/** Standing spires and slabs. The ground takes its roughness from the maps. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, diffuseColor, normalView, normalViewGeometry, positionViewDirection, renderGroup, roughness, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { nightUpU, skyAccessLight } from './caves/skyAccessNodes'
import { FIRE_REFLECTION, fireSkyReturn } from './fireSkyReturn'

type Signal = any // TSL node

export const FIRE_ROCK = [0x151618, 0x36383a] as const
/** The colour of the sun in the glass, whatever the hour gives its light. */
export const FIRE_SUN = [1.05, 1, .99] as const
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
    input.reflectedLight.directSpecular.addAssign(vec3(...FIRE_SUN).mul(shine.add(glint)))
  }
}

export const fireSpecular = () => Object.assign(
  () => new FireGlassLighting(), { frontFacesOnly: true },
)

const skyReturn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => fireSkyReturn(skyAccessLight))

/** The sun in a resolved edge between two near cuts. `crest`: across the edge in the plane of the land, as long as the edge is strong; `half`: between the sun and the eye. */
export function fireEdgeSpark(crest: Signal, half: Signal, incidence: Signal): Signal {
  const coverage = crest.length().toVar()
  const offset = crest.dot(half).abs().div(coverage.max(.001))
  const alignment = smoothstep(.04, .32, offset).oneMinus().pow2()
  return coverage.mul(SUN_FLASH_GAIN).mul(incidence.sqrt()).mul(alignment)
}

/**
 * What the glass still gives back of its sky where the mirror direction is dark: added until the face shows that much.
 * `back`: `fireSkyReturn`; `seen`: what the face shows already, without the sun's highlight; `up` and `facing`: its
 * normal toward the sky and toward the eye. The picture in the ring (arch/FarView.ts) adds the same for the far sky.
 */
export function fireSkyFloor(at: { irradiance: Signal; radiance: Signal; up: Signal; facing: Signal; colour: Signal; seen: Signal; open: Signal; back: Signal }): Signal {
  // Reuse the two filtered sky signals. On sand the reflection sample
  // is skipped, so the diffuse sky alone supplies the colour.
  const weights = vec3(.2126, .7152, .0722)
  const sky = at.irradiance.add(at.radiance.mul(2)).max(0).add(.001).sqrt().toVar()
  const tint = sky.div(sky.dot(weights)).mul(.53).add(.47)
  const rim = at.facing.abs().oneMinus()
  const response = at.up.mul(.52).add(.52).add(rim.mul(rim).mul(.29))
  const body = at.colour.dot(weights).clamp(0, .053).sqrt()
  const target = at.back.mul(body).mul(response).mul(at.open.mul(.37).add(.63))
  return tint.mul(target.sub(at.seen.dot(weights)).max(0))
}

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
    const spark = fireEdgeSpark(crest, half, incidence).mul(this.kept)
    // Distant crowns already carry the shadowed key through the neutral
    // GGX lobe. Give just that share the same sunlight as the close cuts.
    const weights = vec3(.2126, .7152, .0722)
    const near = input.lightColor.dot(weights).mul(spark)
    const far = spec.dot(weights).mul(this.rim.z)
    input.reflectedLight.directSpecular.addAssign(spec.mul(this.rim.z.oneMinus()).add(vec3(...FIRE_SUN).mul(near.add(far))))
  }

  override ambientOcclusion(builder: NodeBuilder): void {
    super.ambientOcclusion(builder)
    const { reflectedLight: light, ambientOcclusion, irradiance, radiance } = (builder as Signal).context
    light.indirectSpecular.addAssign(fireSkyFloor({
      irradiance, radiance, colour: diffuseColor.rgb, open: ambientOcclusion, back: skyReturn,
      up: normalView.dot(nightUpU).clamp(0, 1), facing: normalView.dot(positionViewDirection),
      seen: light.indirectDiffuse.add(light.directDiffuse).add(light.indirectSpecular),
    }).mul(this.natural).mul(this.kept))
  }
}

export const fireGroundLighting = (natural: Signal, kept: Signal, rim: Signal) => Object.assign(
  () => new FireGroundLighting(natural, kept, rim), { frontFacesOnly: true },
)
