import * as T from 'three/webgpu'
import { attribute, float, normalView, positionViewDirection, texture, uniform, uv, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { LOOK_DESERT } from './desertLayout'
import { BarkMaterial } from '../barkGround'
import { stationaryHistory } from '../chainSlots'
import { usePlantIrradiance } from '../vegBlend'

export function desertSurface(atlas: T.Texture, mobile: boolean) {
  const daylight = uniform(1)
  const mat = new BarkMaterial({ vertexColors: true, side: T.DoubleSide, alphaTest: .5 })
  const detail = texture(atlas, uv())
  const sap = attribute('sap', 'vec4')
  // The mesh marks bark -1, and a cactus's body -.5: that keeps its green, and has its far side lit.
  const body = sap.w.negate().mul(2)
  mat.bark(body.sub(1).saturate(), LOOK_DESERT, daylight.oneMinus(), { upright: body.saturate() })
  const rim = normalView.dot(positionViewDirection).abs().saturate().oneMinus().pow(2.7)
  // Standard applies vertex colour and instanceColor once after colorNode.
  mat.colorNode = vec3(detail.r.mul(1.18).add(.082)).add(vec3(.83, .47, .11).mul(detail.b))
    .add(detail.g.mul(.24))
  mat.opacityNode = detail.a
  mat.roughnessNode = float(.66).sub(detail.g.mul(.28)).sub(detail.b.mul(.2))
  const scatter = vec3(1, .47, .13).mul(rim).mul(daylight.mul(.125).add(.065))
  const light = detail.g.mul(.87).add(detail.b.mul(.93)).add(.16).add(rim.mul(.38))
  mat.emissiveNode = sap.xyz.mul(light).mul(daylight.mul(-2.35).add(2.86)).add(scatter)
  mat.name = 'Desert flora'
  if (mobile) mat.userData.leanFog = 'fx'
  usePlantIrradiance(mat)
  Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
  applyCurve(mat, 'instance')
  return { mat, daylight }
}
