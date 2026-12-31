/** The same sky in a fractured spire, a slab and the exposed crust. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, float, mix, positionViewDirection, renderGroup, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { skyAccessLight } from './caves/skyAccessNodes'

type Signal = any // TSL node

// Hemisphere radiance, in scene units. Share the sky already sampled by
// the environment, including its fade at night, without a cube map read.
const sky = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.sky)
const GLASS = {
  zenith: [.42, .57, 1],
  horizon: [1, .65, .96],
  sun: [1.1, 1, .89],
} as const

export function fireReflection(normal: Signal, rough: Signal, rim: Signal): Signal {
  const n = vec3(normal).normalize().toVar()
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz
  const ray = positionViewDirection.negate().reflect(n)
  // Reflect the bright horizon across the actual plane. A small change
  // in cut moves that band across a neighbouring face.
  const altitude = ray.dot(up).abs()
  const band = smoothstep(.04, .38, altitude).oneMinus()
  const polish = float(1).sub(rough).clamp()
  const tint = mix(vec3(...GLASS.zenith), vec3(...GLASS.horizon), band)
  const sheen = band.mul(band).mul(polish.mul(2.1).add(.5)).add(.37).add(rim.mul(.4))
  return tint.mul(sky.mul(sheen))
}

/** Keep the key's intensity, shadow and specular lobe, with a warm
 * white highlight. Vehicle lamps keep their own colour. */
class FireGlassLighting extends PhysicalLightingModel {
  constructor(private readonly kept: Signal) { super() }

  override direct(input: Signal, builder: NodeBuilder): void {
    if (!input.lightNode?.light?.isDirectionalLight) { super.direct(input, builder); return }
    const flash = vec3(0).toVar()
    super.direct({ ...input, reflectedLight: { ...input.reflectedLight, directSpecular: flash } }, builder)
    const power = flash.dot(vec3(.2126, .7152, .0722)).mul(this.kept)
    input.reflectedLight.directSpecular.addAssign(vec3(...GLASS.sun).mul(power))
  }
}

export const fireSpecular = (kept: () => Signal = () => float(1)) => Object.assign(
  () => new FireGlassLighting(kept()), { frontFacesOnly: true },
)

