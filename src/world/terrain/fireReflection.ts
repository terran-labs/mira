/** The same cut and specular response for spires, slabs and exposed crust. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, float, mix, normalView, roughness, vec3, vec4 } from 'three/tsl'

type Signal = any // TSL node

export const FIRE_ROCK = [0x101222, 0x303754] as const
// Three r188 inherits the scene's 0.15 intensity whenever material.envMap
// is absent. Restore the sky's radiance before Fresnel on exposed glass.
// Keep this factor in one place for the terrain, spires and ramp caps.
// The terrain passes its bare fraction, so soil and moss retain the scene value.
const FIRE_REFLECTION = 1 / .15
const SUN = [1.05, 1, .99] as const

/** A fixed cleavage direction in world space. A cut varies slightly
 * from the next one, but stays put as the camera goes by. */
export function fireCut(plane: Signal) {
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const lean = plane.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().sub(.25)
  return { normal: plane.add(axis.mul(lean.mul(.13))).normalize(), roughness: lean.mul(.72) }
}

class FireGlassLighting extends PhysicalLightingModel {
  constructor(private readonly glass: Signal, private readonly kept: Signal) { super() }

  override indirectSpecular(builder: NodeBuilder): void {
    // Reuse the filtered reflection. Leave irradiance, lamps and the
    // scene intensity alone. Three still applies Fresnel and occlusion.
    const { radiance } = (builder as Signal).context
    radiance.mulAssign(mix(1, FIRE_REFLECTION, this.glass))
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
    const warm = vec3(...SUN).mul(flash.dot(weights).add(glint))
    input.reflectedLight.directSpecular.addAssign(mix(flash, warm, this.glass).mul(this.kept))
  }
}

export const fireSpecular = (glass: () => Signal = () => float(1), kept: () => Signal = () => float(1)) => Object.assign(
  () => new FireGlassLighting(glass(), kept()), { frontFacesOnly: true },
)
