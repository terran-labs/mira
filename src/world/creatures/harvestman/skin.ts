import { MeshStandardNodeMaterial } from 'three/webgpu'
import { float, materialColor } from 'three/tsl'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'
import { useAnimalLight } from '../worldFauna/coatLight'

/** One amber shell material across the family, all three sizes and all distances. */
export function amberSkin(mobile:boolean) {
  const skin = new MeshStandardNodeMaterial()
  skin.name = 'Harvestman saddle'
  skin.vertexColors = true
  const { normal, leather, grain } = buildDermalDetail({
    mobile, hideBump:.108, grainBump:.047, hideFreq:3.8, grainFreq:4.2,
  })
  skin.normalNode = normal
  skin.roughnessNode = float(.66).add(leather.mul(.07)).add(grain.mul(.04))
  skin.colorNode = materialColor.rgb.mul(leather.mul(.083).add(1))
  useAnimalLight(skin)
  if (mobile) thinParts(skin,'stroke')
  return skin
}
