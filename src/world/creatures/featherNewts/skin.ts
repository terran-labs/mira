import { DoubleSide, MeshStandardNodeMaterial } from 'three/webgpu'
import { float, mix, positionGeometry, smoothstep, uv, vec2, vec3 } from 'three/tsl'
import { buildDermalDetail } from '../dermalDetail'
import { thinParts } from '../thinParts'

export function newtSkin(mobile: boolean, cave: boolean) {
  const skin = new MeshStandardNodeMaterial({vertexColors:true,side:DoubleSide})
  // Broad changes are vertex tints. Pigment stays in bind space through
  // every turn. The eye has a smooth cornea instead of skin pores.
  const part = uv().x, body = part.max(0), eye = part.negate().max(0)
  const top = uv().y, x = positionGeometry.x
  const {normal, leather, grain, mottle} = buildDermalDetail({
    mobile, hideFreq:39, grainFreq:46, hideBump:.014, grainBump:.009,
    mask:float(1).sub(eye),
  })
  skin.normalNode = normal
  skin.roughnessNode = mix(float(.345).add(leather.mul(.022)).add(grain.mul(.018)),float(.19),eye)

  // A broken chain of paired, oval gold spots above the lateral line.
  const cell = x.add(.34).div(.024)
  const variation = cell.floor().mul(.618034).add(.27).fract()
  const scatter = cell.floor().mul(.3827).add(variation.mul(variation)).fract()
  const along = cell.fract().sub(.5).add(scatter.sub(.5).mul(.32))
  const across = top.sub(.746).add(variation.sub(.5).mul(.13))
  const size = scatter.mul(.68).add(.55)
  const spot = vec2(along.mul(4.4),across.mul(17)).length().div(size)
  const twin = vec2(along.sub(.18).mul(6),across.add(.027).mul(24)).length()
    .add(variation.mul(2.2))
  const gold = cave ? float(0) : float(1).sub(smoothstep(.56,1.1,spot.min(twin).add(grain.mul(.14))))
    .mul(smoothstep(.07,.21,variation)).mul(smoothstep(-.22,-.1,x))
    .mul(float(1).sub(smoothstep(.16,.197,x))).mul(body)
  const pigment = float(1).add(mottle.mul(.08)).add(grain.mul(.036))
  const jaw = positionGeometry.y.sub(.068).sub(x.sub(.274).mul(4).pow2().mul(.27)).abs()
  const mouth = float(1).sub(smoothstep(.0004,.0016,jaw)).mul(smoothstep(.238,.26,x)).mul(body)
  const tone = mix(pigment,float(1),eye)
  skin.colorNode = mix(vec3(tone),vec3(2.05,3.05,2.84),gold)
    .mul(mix(vec3(1),vec3(.38,.19,.16),mouth))
  if (mobile) thinParts(skin,'stroke')
  return skin
}
