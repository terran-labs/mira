import { DoubleSide, MeshPhysicalNodeMaterial } from 'three/webgpu'
import { float, mix, positionGeometry, positionView, smoothstep, uv, vec2, vec3 } from 'three/tsl'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'

export function newtSkin(mobile: boolean, cave: boolean) {
  const skin = new MeshPhysicalNodeMaterial({vertexColors:true,side:DoubleSide})
  // Broad changes are vertex tints. Pigment stays in bind space through
  // every turn. The eye has a smooth cornea instead of skin pores.
  const part = uv().x, body = part.max(0), eye = part.negate().max(0)
  const top = uv().y, x = positionGeometry.x
  const {normal, leather, grain, mottle} = buildDermalDetail({
    mobile, hideFreq:39, grainFreq:46, hideBump:.014, grainBump:.009,
    mask:float(1).sub(eye),
  })
  skin.normalNode = normal
  // Narrow the wet reflection over the nose without whitening the skin.
  const snout = smoothstep(.21,.25,x).mul(body)
  skin.specularIntensityNode = mix(float(1),float(.065),snout)
  skin.roughnessNode = mix(float(.345).sub(snout.mul(.014)).add(leather.mul(.022)).add(grain.mul(.018)),float(.19),eye)

  // Keep each oval inside its cell even at the largest size and offset.
  const cell = x.add(.34).div(.024)
  const variation = cell.floor().mul(.618034).add(.27).fract()
  const scatter = cell.floor().mul(.3827).add(variation.mul(variation)).fract()
  const along = cell.fract().sub(.5).add(variation.sub(.5).mul(.12))
  const across = top.sub(.69).add(variation.sub(.5).mul(.13))
  const size = scatter.mul(.46).add(.56)
  const spot = vec2(along.mul(2.44),across.mul(13)).length().div(size)
  const twin = vec2(along.sub(.25).mul(6),across.add(.027).mul(24)).length()
    .add(variation.mul(2.2))
  const gold = cave ? float(0) : float(1).sub(smoothstep(.72,1,spot.min(twin).add(grain.mul(.045))))
    .mul(smoothstep(.07,.21,variation)).mul(smoothstep(-.22,-.1,x))
    .mul(float(1).sub(smoothstep(.16,.197,x))).mul(body)
  // Unwrap the back across the spine. Scatter round pigment marks inside
  // skewed cells and lose the smaller ones first towards the belly.
  const arc = positionGeometry.z.mul(float(1.49).sub(top.mul(.62)))
  const field = vec2(x.add(arc.mul(.31)),arc.sub(x.mul(.31))).mul(158)
  const tile = field.floor()
  const seed = vec3(tile.x,tile.y,tile.x).mul(vec3(.1031,.103,.0973)).fract()
  const h = seed.add(seed.dot(seed.yzx.add(33.33)))
  const jitter = h.xxy.add(h.yzz).mul(h.zyx).fract()
  const radius = jitter.z.mul(.16).add(.07)
  const dist = field.fract().sub(.5).sub(jitter.xy.sub(.5).mul(.46)).length()
  const membrane = smoothstep(.8,.97,top).mul(float(1).sub(smoothstep(-.12,0,x)))
  const freckles = cave ? float(0) : float(1).sub(smoothstep(radius.mul(.58),radius.add(.035),dist))
    .mul(smoothstep(-.23,.38,top.add(jitter.z.mul(.5)).sub(.27)))
    .mul(smoothstep(-.29,-.14,x)).mul(float(1).sub(smoothstep(.21,.268,x)))
    .mul(float(1).sub(smoothstep(2.6,6,positionView.length()))).mul(body).mul(float(1).sub(membrane))
  const pigment = float(1).add(mottle.mul(.08)).add(grain.mul(.036)).mul(float(1).sub(freckles.mul(.78)))
  const jaw = positionGeometry.y.sub(.068).sub(x.sub(.274).mul(4).pow2().mul(.27)).abs()
  const mouth = float(1).sub(smoothstep(.0004,.0016,jaw)).mul(smoothstep(.238,.26,x)).mul(body)
  const tone = mix(pigment,float(1),eye)
  skin.colorNode = mix(vec3(tone),vec3(3.35,6.6,8.9),gold)
    .mul(mix(vec3(1),vec3(.38,.19,.16),mouth))
  if (mobile) thinParts(skin,'stroke')
  return skin
}
