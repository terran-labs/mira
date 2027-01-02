import { MeshStandardNodeMaterial, type Node } from 'three/webgpu'
import { float, materialColor, mix, positionGeometry, renderGroup, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import { ditherThreshold } from '../../lod/ditherThreshold'
import { skyAccessLight } from '../../terrain/caves/skyAccessNodes'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'
import { useAnimalLight } from '../worldFauna/coatLight'

/** One amber shell material across the family, all three sizes and all distances.
 * `arrival` runs from 0 to 1 when somebody was on the bank before the shader was. */
export function amberSkin(mobile:boolean) {
  const skin = new MeshStandardNodeMaterial()
  skin.name = 'Harvestman saddle'
  skin.vertexColors = true
  // Each sprig already has a strip and a disk at each tip. Paint a
  // bowed line through the strip and trim the disks to different sizes.
  const { x: u, y: v } = uv()
  const sprig = v.lessThan(0)
  const along = u.sub(4)
  const across = v.add(3)
  const stem = across.sub(along.mul(along.oneMinus()).mul(1.78)).abs().lessThan(.49)
  const bead = vec2(u.sub(8), across)
  const ink = u.lessThan(6).select(stem, bead.dot(bead).lessThan(1))
  const arrival = uniform(1)
  skin.maskNode = v.greaterThanEqual(0).or(ink).and(ditherThreshold().lessThan(arrival))

  const grainMask = v.abs().min(1)
  const { normal, grain } = buildDermalDetail({
    mobile, hideBump:.027, grainBump:.052, hideFreq:17, grainFreq:10, mask:grainMask,
  })
  const speck = grain.mul(grainMask)
  skin.normalNode = normal
  skin.roughnessNode = float(.31).add(grainMask.mul(.34)).add(speck.mul(.04))
  const day = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (1 - skyAccessLight.night) ** 2)
  // From the body outwards the mark records a full collar, a fading
  // copper shaft and a dark tip. Only the pale rings go past one.
  const mark = sprig.select(float(-2), u)
  const limb = mark.negate()
  const cream = smoothstep(1, 2, limb)
  const copper = smoothstep(.04, .36, limb).mul(smoothstep(.64, 1, limb).oneMinus())
  const amber = mark.abs().min(1)
  const belly = smoothstep(.034, .155, positionGeometry.y.negate()).mul(mark.clamp(0, 1))
  const groove = smoothstep(1.49, 1.99, mark.max(v))
  const shade = smoothstep(1.72, 2, v).mul(-.34).add(1)
  const gold = mix(vec3(1.12, .70, .26), vec3(1.12, .386, .048), belly)
  const shell = gold.mul(mix(vec3(1), vec3(.9, .72, .76), groove))
  const leg = mix(shell, vec3(1.4, .60, .26), copper)
  const pigment = mix(leg, vec3(1.95, .55, .30), cream)
  const tint = mix(vec3(shade), pigment, day.mul(smoothstep(0, .6, amber)))
  skin.colorNode = materialColor.rgb.mul(speck.mul(.09).add(1)).mul(tint)

  // Carry light along the same sixteen ridges all the way under the
  // shell. The fold scatters less light than either of its shoulders.
  const ceiling = uniform(0).setGroup(renderGroup).onRenderUpdate(({ renderer }) =>
    .32 / Math.max(.02, renderer?.toneMappingExposure ?? 1))
  const shoulder = smoothstep(1, 1.48, mark).mul(.17)
  const ridge = shoulder.add(1).mul(groove.mul(-.56).add(1)).mul(belly.mul(.13).add(1))
  const warm = vec3(4.2, .17, 0).mul(ridge).mul(amber)
  const warmth = mix(warm, vec3(2.6, .48, .14), cream).mul(day)
  const lighting = skin.setupLighting
  skin.setupLighting = function (builder) {
    const lit = (lighting.call(this, builder) as Node<'vec3'>).toVar()
    return lit.add(warmth.mul(lit.g.clamp(0, ceiling)))
  }
  useAnimalLight(skin)
  if (mobile) thinParts(skin,'stroke')
  return { skin, arrival }
}
