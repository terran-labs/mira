import * as T from 'three/webgpu'
import {
  Fn, If, attribute, cameraViewMatrix, float, mix, normalViewGeometry, positionGeometry,
  positionWorld, smoothstep, texture, vec3, vec4,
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
  const bowl = smoothstep(1.1, 1.9, skin.w)
  const top = skin.w.sub(bowl.mul(2))
  const vein = map.r.mul(blade).mul(top.mul(.68).add(.32))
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
  const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz
  material.normalNode = mix(normalViewGeometry, up, foot.mul(.9)).normalize()
  material.colorNode = paint.mul(fibre.mul(bark.mul(1.12).add(blade.mul(.1))).add(1))
    .add(vec3(.19, .23, .08).mul(vein))
  material.roughnessNode = float(.48).add(wood.mul(.4)).sub(vein.mul(.14))
  // The atlas paints the midrib between .496 and .504. Light only a
  // stretch of that line, without picking up the adjoining side veins.
  const segment = attribute('veinCentre', 'float')
  const along = skin.y.sub(segment).abs(), across = skin.x.sub(.5).abs()
  const fade = smoothstep(.065, .18, along).oneMinus()
  const threads = fade.mul(vein).mul(smoothstep(.003, .007, across).oneMinus())
  // Only the thin tissue next to the seed transmits its light.
  const heel = smoothstep(.05, .51, skin.y.add(across.mul(.73))).oneMinus()
  const spill = heel.mul(blade).mul(mix(top.mul(.09).add(.095), top.mul(.29).add(.15), bowl))
  material.emissiveNode = vec3(1, .29, .06).mul(seed.mul(skin.w).mul(1.55).add(spill))
    .add(pigment.mul(threads).mul(2.2)).mul(daylight.oneMinus())
  applyCurve(material, 'instance')
  return material
}
