import { MeshStandardNodeMaterial } from 'three/webgpu'
import { float, materialColor, renderGroup, smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { skyAccessLight } from '../../terrain/caves/skyAccessNodes'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'
import { useAnimalLight } from '../worldFauna/coatLight'

/** One amber shell material across the family, all three sizes and all distances. */
export function amberSkin(mobile:boolean) {
  const skin = new MeshStandardNodeMaterial()
  skin.name = 'Harvestman saddle'
  skin.vertexColors = true
  const grainMask = uv().y.min(1)
  // The upper half of this channel marks the depth of a pleat. Soften
  // the line within the fold rather than darkening the whole flank.
  const crease = smoothstep(1.72, 2, uv().y)
  const { normal, grain } = buildDermalDetail({
    mobile, hideBump:.027, grainBump:.052, hideFreq:17, grainFreq:10, mask:grainMask,
  })
  const speck = grain.mul(grainMask)
  skin.normalNode = normal
  skin.roughnessNode = float(.31).add(grainMask.mul(.34)).add(speck.mul(.04))
  skin.colorNode = materialColor.rgb.mul(speck.mul(.09).add(1)).mul(crease.mul(-.34).add(1))
  // Thin amber between the thicker ribs catches daylight. At night the
  // shell receives the same light as every other animal in the marsh.
  const daylight = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (1 - skyAccessLight.night) ** 2)
  skin.emissiveNode = vec3(.46, .177, .018).mul(uv().x).mul(daylight)
  useAnimalLight(skin)
  if (mobile) thinParts(skin,'stroke')
  return skin
}
