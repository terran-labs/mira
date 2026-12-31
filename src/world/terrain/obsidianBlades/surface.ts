import { MeshStandardNodeMaterial } from 'three/webgpu'
import {
  attribute, cameraPosition, float, max, mix, normalView, normalWorld, positionView,
  positionWorld, smoothstep, time, vec3,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { bankGround } from '../lavaBanks'
import { shadeAt } from '../seamShift'

export function bladeSurface() {
  const material = new MeshStandardNodeMaterial({ metalness: 0 })
  material.name = 'Obsidian fracture glass'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  const p = positionWorld, distance = cameraPosition.distance(p)
  const f = attribute<'vec4'>('fracture', 'vec4')
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const pixel = max(sx.length(), sy.length()).toVar()
  const clear = smoothstep(0.07, 0.53, pixel).oneMinus()
  const stone = shadeAt(p)
  const wash = fastNoise3(stone.mul(0.91)).toVar()
  // Long shallow spalls run with the glass. The narrow lip curls back
  // towards the light and the exposed bed scatters it.
  const flow = vec3(f.x.mul(2.1), f.y.mul(0.18), f.y.mul(0.037))
  const streak = fastNoise3(flow.mul(vec3(3.24, 1.38, 1.4))).toVar()
  const layer = fastNoise3(flow).add(wash.mul(0.25)).add(streak.mul(0.24)).toVar()
  const scar = smoothstep(0.29, 0.45, layer).mul(clear).toVar()
  const lip = smoothstep(0.0, 0.066, layer.sub(0.36).abs()).oneMinus().mul(clear)
  const grain = fastNoise3(stone.mul(6.3)).mul(smoothstep(0.025, 0.14, pixel).oneMinus())
  const fracture = f.z.mul(0.8).add(scar.mul(0.24)).add(wash.mul(0.11)).clamp().toVar()
  const rim = f.w.mul(clear).toVar()
  const dust = smoothstep(0, 1.6, f.y).oneMinus()
  const tone = mix(vec3(0.006, 0.007, 0.007), vec3(0.062, 0.063, 0.062), fracture)
    .mul(layer.mul(0.48).add(grain.mul(0.51)).add(1))
    .add(rim.mul(0.017)).add(lip.mul(0.009)).mul(dust.mul(-0.41).add(1))
  const rough = fracture.mul(0.57).add(0.285).add(dust.mul(0.26)).sub(rim.mul(0.08)).clamp(0.23, 0.91)
  const bank = bankGround(p, normalWorld, distance, tone, rough, time)
  material.colorNode = skipInNormalsPrePass(bank.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(bank.roughness, float(1))
  material.emissiveNode = skipInNormalsPrePass(bank.light.mul(rim.mul(0.65).add(1.15)), vec3(0))

  // As on the Sierra boulders, turn gradients in metres into a view-space
  // normal. The long axis stays much smoother than the cross section.
  const relief = layer.mul(0.026).sub(scar.mul(0.012)).add(wash.mul(0.015)).add(grain.mul(0.003)).mul(clear)
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = view.sub(slope).normalize()
  applyCurve(material)
  return material
}
