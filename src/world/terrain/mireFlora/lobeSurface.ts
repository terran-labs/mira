import * as T from 'three/webgpu'
import {
  Fn, If, attribute, cameraViewMatrix, float, mix, normalViewGeometry, positionGeometry,
  positionWorld, sin, smoothstep, texture, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import type { TerrainMaterial } from '../material'
import type { surface } from './surface'

/** The cup, seed and wood share the grove's painted vessels and clock. */
export function lobeSurface(atlas: T.Texture, { daylight }: ReturnType<typeof surface>, ground?: TerrainMaterial) {
  const material = new T.MeshStandardNodeMaterial()
  material.name = 'Mire rain cups'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  const skin = attribute('tissue', 'vec4'), pigment = attribute('pigment', 'vec3')
  const wood = skin.z.oneMinus().max(0), seed = skin.z.sub(1).max(0)
  const blade = wood.add(seed).oneMinus()
  const map = texture(atlas, skin.xy)
  const fibre = map.b.sub(.5)
  const vein = map.r.mul(blade).mul(skin.w)
  const rise = smoothstep(.02, 1.15, positionGeometry.y)
  // Sample at the foot, even up the bole. No terrain noise on the blades.
  const paint = Fn(() => {
    const result = pigment.toVar()
    if (ground) If(skin.z.lessThan(.5), () => {
      const at = positionWorld.sub(vec3(0, positionGeometry.y, 0))
      const soil = ground.groundColour(at, float(1), float(0))
      result.assign(mix(soil, pigment, rise.mul(.48)))
    })
    return result
  })().toVarying()
  const bark = rise.mul(wood).toVarying()
  const foot = rise.oneMinus().mul(wood).toVarying()
  const up = cameraViewMatrix[1].xyz
  material.normalNode = mix(normalViewGeometry, up, foot.mul(.9)).normalize()
  material.colorNode = paint.mul(fibre.mul(bark.mul(.68).add(blade.mul(.1))).add(1))
    .add(vec3(.19, .23, .08).mul(vein))
  material.roughnessNode = float(.48).add(wood.mul(.4)).sub(vein.mul(.14))
  // Let a few short stretches of the actual vessels show through. Keep the
  // rolled rim and the base dark, including at full night exposure.
  const breaks = sin(skin.y.mul(29).add(skin.x.mul(13))).add(sin(skin.x.mul(39).sub(skin.y.mul(8))))
  const threads = smoothstep(.52, 1.38, breaks).mul(vein).mul(smoothstep(.12, .42, skin.y))
  material.emissiveNode = vec3(1, .31, .065).mul(seed.mul(skin.w).mul(1.4))
    .add(vec3(.55, .82, .22).mul(threads)).mul(daylight.oneMinus())
  applyCurve(material, 'instance')
  return material
}
