import { DoubleSide, MeshStandardNodeMaterial } from 'three/webgpu'
import { float, mix, positionGeometry, smoothstep, uv, vec2, vec3 } from 'three/tsl'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'

export function newtSkin(mobile: boolean) {
  const skin = new MeshStandardNodeMaterial({vertexColors:true,side:DoubleSide})
  // Broad changes are vertex tints. Pigment stays in bind space through
  // every turn. The eye has a smooth cornea instead of skin pores.
  const part = uv().x, body = part.max(0), eye = part.negate().max(0)
  const top = uv().y, x = positionGeometry.x
  const {normal, leather, grain, mottle} = buildDermalDetail({
    mobile, hideFreq:26, grainFreq:30, hideBump:.048, grainBump:.035,
    mask:float(1).sub(eye),
  })
  skin.normalNode = normal
  skin.roughnessNode = mix(float(.37).add(leather.mul(.059)).add(grain.mul(.027)),float(.19),eye)

  // A broken chain of paired, oval gold spots above the lateral line.
  const cell = x.add(.34).div(.027)
  const variation = cell.floor().mul(.618034).add(.27).fract()
  const along = cell.fract().sub(.5).add(variation.sub(.5).mul(.26))
  const across = top.sub(.49).add(variation.sub(.5).mul(.23))
  const spot = vec2(along.mul(4.7),across.mul(8)).length().add(grain.mul(.12))
  const gold = float(1).sub(smoothstep(.74,1.08,spot)).mul(smoothstep(.08,.23,variation))
    .mul(smoothstep(-.34,-.15,x)).mul(float(1).sub(smoothstep(.168,.202,x))).mul(body)
  const freckle = smoothstep(.37,.68,leather).mul(smoothstep(-.25,.35,top)).mul(body)
  const pigment = float(1).add(mottle.mul(.15)).add(grain.mul(.085)).sub(freckle.mul(.58))
  const flank = smoothstep(-.103,-.066,x).mul(float(1).sub(smoothstep(.098,.135,x)))
  const fold = x.add(top.mul(.003)).mul(55).fract().sub(.5).abs()
  const grooves = float(1).sub(smoothstep(0,.13,fold)).mul(flank).mul(body)
    .mul(float(1).sub(smoothstep(.2,.83,top.abs())))
  const jaw = positionGeometry.y.sub(.068).sub(x.sub(.274).mul(4).pow2().mul(.27)).abs()
  const mouth = float(1).sub(smoothstep(.0004,.0016,jaw)).mul(smoothstep(.238,.26,x)).mul(body)
  const tone = mix(pigment,float(1),eye).sub(grooves.mul(.17))
  skin.colorNode = mix(vec3(tone),vec3(3.3,5.2,3.7),gold)
    .mul(mix(vec3(1),vec3(.38,.19,.16),mouth))
  if (mobile) thinParts(skin,'stroke')
  return skin
}
