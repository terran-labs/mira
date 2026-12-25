import * as T from 'three/webgpu'
import { attribute, float, normalView, positionViewDirection, texture, uniform, uv, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { stationaryHistory } from '../chainSlots'
import { resolvedQualityProfile } from '../../../core/quality'
import { PlantShadowReach, plantShadowMask } from '../plantShadows'
import { usePlantIrradiance } from '../vegBlend'
import { lodDitherKeep } from '../../lod/lodFadeNode'

/** Whole to 142 m, 17 m on phones, as the drawn plants' shadows were. */
export const DESERT_SHADOWS = new PlantShadowReach(() => resolvedQualityProfile() === 'mobile' ? 17 : 142)

export function desertSurface(atlas: T.Texture, mobile: boolean) {
  const daylight = uniform(1)
  const mat = new T.MeshStandardNodeMaterial({ vertexColors: true, side: T.DoubleSide, alphaTest: .5 })
  const detail = texture(atlas, uv())
  const sap = attribute('sap', 'vec3')
  const rim = normalView.dot(positionViewDirection).abs().saturate().oneMinus().pow(2.7)
  // Standard applies vertex colour and instanceColor once after colorNode.
  mat.colorNode = vec3(detail.r.mul(1.18).add(.082)).add(vec3(.83, .47, .11).mul(detail.b))
    .add(detail.g.mul(.24))
  mat.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
  mat.opacityNode = detail.a
  mat.roughnessNode = float(.66).sub(detail.g.mul(.28)).sub(detail.b.mul(.2))
  const scatter = vec3(1, .47, .13).mul(rim).mul(daylight.mul(.125).add(.065))
  const light = detail.g.mul(.87).add(detail.b.mul(.93)).add(.16).add(rim.mul(.38))
  mat.emissiveNode = sap.mul(light).mul(daylight.mul(-2.35).add(2.86)).add(scatter)
  mat.name = 'Desert flora'
  if (mobile) mat.userData.leanFog = 'fx'
  usePlantIrradiance(mat)
  Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
  mat.maskShadowNode = plantShadowMask(DESERT_SHADOWS)
  applyCurve(mat, 'instance')
  return { mat, daylight }
}
