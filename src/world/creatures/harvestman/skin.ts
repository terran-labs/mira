import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { float, materialColor, mix, positionGeometry, renderGroup, smoothstep, uniform, uv, vec3 } from 'three/tsl'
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
  const { normal, grain } = buildDermalDetail({
    mobile, hideBump:.027, grainBump:.052, hideFreq:17, grainFreq:10, mask:grainMask,
  })
  const speck = grain.mul(grainMask)
  skin.normalNode = normal
  skin.roughnessNode = float(.31).add(grainMask.mul(.34)).add(speck.mul(.04))
  const day = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (1 - skyAccessLight.night) ** 2)
  const shell = uv().x.clamp(0, 1).mul(day)
  const bands = uv().x.negate().clamp(0, 1).mul(day)
  const belly = smoothstep(.034, .155, positionGeometry.y.negate())
  const groove = smoothstep(1.43, 2, uv().x)
  // Leave the old pigment, fold depth and grain at night. By day the
  // underside reflects gold, and the cream rings take less green sky.
  const shade = smoothstep(1.72, 2, uv().y).mul(-.34).add(1)
  const gold = mix(vec3(1.12, .70, .59), vec3(1.12, .386, .106), belly)
  const pigment = gold.mul(mix(vec3(1), vec3(.92, .83, .81), groove))
  const tint = mix(vec3(shade), pigment, shell).mul(mix(vec3(1), vec3(2.35, .49, .22), bands))
  skin.colorNode = materialColor.rgb.mul(speck.mul(.09).add(1)).mul(tint)

  // Let the amber scatter the green daylight that actually reaches this
  // patch. Shadow dims it, a specular glint cannot light the animal up.
  const ceiling = uniform(0).setGroup(renderGroup).onRenderUpdate(({ renderer }) =>
    .32 / Math.max(.02, renderer?.toneMappingExposure ?? 1))
  const strength = uniform(1).setGroup(renderGroup).onRenderUpdate(() => skin.emissiveIntensity)
  const ridge = groove.mul(-.36).add(1).mul(belly.mul(.13).add(1))
  const warmth = vec3(4.2, .17, 0).mul(shell).mul(ridge).mul(strength)
  const lighting = skin.setupLighting
  skin.setupLighting = function (builder) {
    const lit = (lighting.call(this, builder) as Node<'vec3'>).toVar()
    return lit.add(warmth.mul(lit.g.clamp(0, ceiling)))
  }
  useAnimalLight(skin)
  if (mobile) thinParts(skin,'stroke')
  return skin
}
