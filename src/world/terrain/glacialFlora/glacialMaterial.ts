import * as T from 'three/webgpu'
import {
  attribute,
  float,
  mix,
  normalViewGeometry,
  positionWorld,
  positionViewDirection,
  sin,
  smoothstep,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { PlantShadowReach, plantShadowMask } from '../plantShadows'

/** Whole to 105 m, 60 m on phones, as the drawn plants' shadows were. */
export const GLACIAL_SHADOWS = new PlantShadowReach(() => resolvedQualityProfile() === 'mobile' ? 60 : 105)

// Wrap light around the thin margins and shade a luminous core behind the
// vessels. Keeping depth writes avoids sorting overlapping transparent instances.
export function createGlacialFloraMaterial(atlas: T.Texture) {
  const seconds = uniform(0),
    dusk = uniform(0)
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  material.userData.foliage = true
  const N = normalViewGeometry
  const facing = N.dot(positionViewDirection)
  material.normalNode = N.mul(facing.sign())
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(0.5)
  const leaf = coord.z.max(0),
    bark = coord.z.negate().max(0)
  const vein = map.r.mul(leaf),
    edge = map.g.mul(leaf)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5)))
    .mul(0.5)
    .add(0.5)
  const pearl = mix(vec3(0.09, 0.93, 1), vec3(0.75, 0.41, 1), shimmer)
  const back = smoothstep(-0.1, 0.4, facing.negate())
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(0.43)).add(positionWorld.z.mul(0.36)))
    .mul(mix(0.035, 0.17, dusk))
    .add(1)
  const pigment = attribute('pigment', 'vec3'),
    light = attribute('glow', 'vec3')
  material.colorNode = pigment.mul(grain.mul(bark.mul(1.25).add(0.15)).add(1)).add(pearl.mul(vein.mul(0.21)))
  // The standard material applies instanceColor once to the diffuse channel.
  material.roughnessNode = float(0.31).add(bark.mul(0.26)).add(grain.mul(0.17)).sub(vein.mul(0.13))
  const scatter = pearl.mul(rim.mul(0.31).add(back.mul(0.11)).mul(leaf))
  const core = facing.abs().pow(3).mul(coord.w.max(0))
  const lamp = light.mul(core.mul(2.6).add(1)).add(vec3(1, 0.77, 0.42).mul(core.pow(2)).mul(0.76))
  const glow = lamp.add(vein.mul(pearl).mul(0.28)).add(vec3(0.41, 0.87, 1).mul(edge).mul(1.3))
  material.emissiveNode = glow
    .mul(pulse)
    .mul(mix(0.53, 1.32, dusk))
    .add(scatter.mul(mix(0.79, 0.48, dusk)))
  material.maskShadowNode = plantShadowMask(GLACIAL_SHADOWS)
  return { material, seconds, dusk }
}
