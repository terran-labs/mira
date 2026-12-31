/** The same sky in a fractured spire, a slab and the exposed crust. */
import { PhysicalLightingModel, type NodeBuilder } from 'three/webgpu'
import { cameraViewMatrix, float, mix, positionViewDirection, renderGroup, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { skyAccessLight } from './caves/skyAccessNodes'

type Signal = any // TSL node

// Hemisphere radiance, in scene units. Share the sky already sampled by
// the environment, including its fade at night, without a cube map read.
const sky = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.sky)
export const FIRE_ROCK = [0x101222, 0x303754] as const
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
  // Cleavage along a fixed world axis gives each plane a small, stable
  // difference in polish and tilt. Moving the camera only moves the reflection.
  const axis = cameraViewMatrix.mul(vec4(.8, 0, -.6, 0)).xyz
  const cut = n.dot(axis).mul(3.7).add(.33).fract().sub(.5).abs().mul(2)
  const altitude = ray.dot(up).add(cut.sub(.5).mul(.13)).abs()
  const band = smoothstep(.035, .4, altitude).oneMinus()
  const polish = float(1).sub(rough).clamp().mul(cut.mul(.6).add(.7))
  const tint = mix(vec3(...GLASS.zenith), vec3(...GLASS.horizon), band)
  // Two broad lobes for the luminous sky near the horizon and the high
  // violet arc. Roughness softens the reflection without moving the sky.
  const arc = altitude.add(ray.dot(axis).mul(.19))
  const distance = arc.sub(.16).abs().min(arc.sub(.79).abs())
  const streak = smoothstep(.015, .114, distance).oneMinus().mul(polish.mul(4.4).add(2.35))
  const sheen = band.mul(.12).add(.69).add(streak).add(rim.mul(.24))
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

