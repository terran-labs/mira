/** Fire ground and exposed blades share the scene sky and dielectric response. */
import { PhysicalLightingModel, Vector2, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, diffuseColor, mix, normalView, positionViewDirection, renderGroup, roughness, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { smoothstep as fade } from '../sky/skyMath'
import { nightUpU, skyAccessLight } from './caves/skyAccessNodes'

type Signal = any // TSL node

/** A fixed cleavage direction in world space. A cut varies slightly
 * from the next one, but stays put as the camera goes by. */
export function fireCut(plane: Signal) {
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const lean = plane.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().sub(.25)
  return { normal: plane.add(axis.mul(lean.mul(.13))).normalize(), roughness: lean.mul(.72) }
}

const weights = vec3(.2126, .7152, .0722)
const skyState = new Vector2()
const skyReturn = uniform(skyState).setGroup(renderGroup).onRenderUpdate(() => {
  const { sky, bounce, keyDir, groundLight, night } = skyAccessLight
  // At low sun the bright horizon is directional. Only a sliver of
  // that light reaches a rough face turned away from the horizon.
  const scattered = Math.min(.25, sky + bounce) * (.23 + .89 * fade(.26, .53, keyDir.y))
  return skyState.set(scattered * (1 - night) + groundLight * 1.58 * night, night)
})

class FireGroundLighting extends PhysicalLightingModel {
  constructor(private readonly natural: Signal, private readonly kept: Signal) { super() }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    // The sharpest returns are the polished lips of broken shells. Take
    // the key after shadowing and keep its glint neutral on the glass.
    const incidence = normalView.dot(input.lightDirection).max(0)
    const spread = normalView.fwidth().toVar()
    const lip = smoothstep(.115, .198, roughness).oneMinus().mul(smoothstep(.011, .14, spread.dot(spread)))
    const glint = input.lightColor.dot(weights).mul(incidence).mul(lip).mul(.12)
    const clear = smoothstep(.22, .69, roughness).oneMinus()
    const shine = flash.dot(weights).mul(clear.mul(.64).add(.075)).add(glint)
    const glass = vec3(1.035, 1, .986).mul(shine)
    input.reflectedLight.directSpecular.addAssign(mix(flash, glass, this.natural).mul(this.kept))
  }

  override ambientOcclusion(builder: NodeBuilder): void {
    super.ambientOcclusion(builder)
    const { reflectedLight: light, ambientOcclusion, irradiance, radiance } = (builder as Signal).context
    const glass = this.natural.mul(this.kept).toVar()
    const polish = smoothstep(.135, .312, roughness).oneMinus().toVar()
    const night = skyReturn.y
    // The scene feeds 15 percent of the sky to ordinary materials.
    // Resolve the full horizon on a polished face at grazing incidence.
    // Keep Three's Fresnel, roughness mip, sky colour and occlusion.
    const rim = smoothstep(.08, .54, normalView.dot(positionViewDirection).abs()).oneMinus()
    const mirror = mix(.32, 1, rim.max(night))
    const strength = mix(night.mul(1.35).add(.115), mirror.mul(1 / .15), polish)
    light.indirectSpecular.mulAssign(mix(1, strength, glass))
    light.indirectDiffuse.mulAssign(glass.mul(-.68).add(1))

    // Shaded facets see some sky even when the mirror direction points
    // into a neighbouring bank. Use the live sky for this scatter too.
    const sky = irradiance.add(radiance.mul(2)).max(0).add(.001).sqrt().toVar()
    const tint = sky.div(sky.dot(weights)).mul(.42).add(.58)
    const up = normalView.dot(nightUpU).clamp(0, 1)
    const response = up.mul(.52).add(.52).add(rim.mul(.21)).add(night.mul(polish).mul(1.25))
    const body = diffuseColor.rgb.dot(weights).clamp(0, .024).sqrt()
    const seen = light.indirectDiffuse.add(light.directDiffuse).add(light.indirectSpecular).dot(weights)
    const target = skyReturn.x.mul(body).mul(response).mul(ambientOcclusion.mul(.37).add(.63))
    light.indirectSpecular.addAssign(tint.mul(target.sub(seen).max(0)).mul(glass))
  }
}

export const fireGroundLighting = (natural: Signal, kept: Signal) => Object.assign(
  () => new FireGroundLighting(natural, kept), { frontFacesOnly: true },
)
