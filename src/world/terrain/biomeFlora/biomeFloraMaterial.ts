import * as T from 'three/webgpu'
import {
  attribute, float, instanceColor, mix, normalView, positionViewDirection, step, texture, uniform, uv, varying, vec3, vec4,
} from 'three/tsl'
import { applyCurve } from '../../curve'
import { LOOK_DESERT } from './desertLayout'
import { BarkMaterial } from '../barkGround'
import { stationaryHistory } from '../chainSlots'
import { usePlantIrradiance } from '../vegBlend'

/** The light in a trunk's open seam at night. */
const SEAM = vec3(6, 2.3, .38)

export function desertSurface(atlas: T.Texture, mobile: boolean) {
  const daylight = uniform(1)
  const mat = new BarkMaterial({ vertexColors: true, side: T.DoubleSide, alphaTest: .5 })
  const detail = texture(atlas, uv())
  const sap = attribute('sap', 'vec4')
  // The mesh marks bark -1, and a cactus's body -.5 above its foot: that keeps its green. Leaves are thin and a cactus
  // is waxy, so the whole plant takes some of the night's light on its far side, not its bark alone.
  mat.bark(sap.w.mul(-2).sub(1).saturate(), LOOK_DESERT, daylight.oneMinus(), { upright: float(1) })
  const rim = normalView.dot(positionViewDirection).abs().min(1).oneMinus().pow(2.7)
  // Standard applies vertex colour and instanceColor once after colorNode.
  mat.colorNode = vec3(.83, .47, .11).mul(detail.b).add(detail.r.mul(1.18).add(.082).add(detail.g.mul(.24)))
  mat.opacityNode = detail.a
  mat.roughnessNode = float(.66).sub(detail.g.mul(.28)).sub(detail.b.mul(.2))
  // Light through a thin margin is the sun's: none of it is left at night.
  const scatter = vec3(1, .47, .13).mul(rim.mul(daylight.mul(.19)))
  // By day all of it glows a little, as it shipped. At night only small parts do: fruit, the hearts of
  // flowers, and on some trees a broken seam, narrowed here from the one line of the mesh it lies on.
  const dusk = daylight.oneMinus()
  const seam = sap.w.add(1).negate().max(0).mul(step(1, instanceColor.r))
  // From 2 up the mesh lights a leaf's veins, and the leaf is dark between them.
  const leafy = step(1.5, sap.w)
  const own = mix(sap.w.max(0).mul(2.86), sap.w.sub(2).max(0).mul(2.6), leafy)
  // The last number is 1 where all of it shines, 2 on a leaf that is dark between its veins, and on bark
  // below 1 how far the seam is open: it narrows the light there to a crack along the grain.
  const glow = varying(vec4(sap.xyz.mul(mix(own, float(.51), daylight)).add(SEAM.mul(seam.mul(dusk))),
    mix(mix(leafy.add(1), seam, step(sap.w, -1)), float(1), daylight)))
  const between = glow.w.mul(float(2).sub(glow.w))
  const light = detail.g.mul(.87).add(detail.b.mul(.93).add(.16).add(rim.mul(.38)).mul(between)).mul(glow.w.min(1))
  mat.emissiveNode = glow.xyz.mul(light).add(scatter)
  mat.name = 'Desert flora'
  if (mobile) mat.userData.leanFog = 'fx'
  usePlantIrradiance(mat)
  Object.assign(mat, { stationaryPositionHistory: stationaryHistory() })
  applyCurve(mat, 'instance')
  return { mat, daylight }
}
