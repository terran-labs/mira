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
  const wash = fastNoise3(stone.mul(0.49)).toVar()
  // Long shallow spalls run with the glass. The narrow lip curls back
  // towards the light and the exposed bed scatters it.
  const flow = vec3(f.x, f.y.mul(0.19), f.y.mul(0.053))
  const layer = fastNoise3(flow.mul(0.67)).add(wash.mul(0.12)).toVar()
  const scar = smoothstep(0.19, 0.27, layer).mul(clear).toVar()
  const lip = smoothstep(0.0, 0.06, layer.sub(0.22).abs()).oneMinus().mul(clear)
  const grain = fastNoise3(stone.mul(5.4)).mul(smoothstep(0.025, 0.14, pixel).oneMinus())
  const fracture = f.z.add(scar.mul(0.44)).add(wash.mul(0.18)).clamp().toVar()
  const rim = f.w.mul(clear).toVar()
  const dust = smoothstep(0, 1.6, f.y).oneMinus()
  const tone = mix(vec3(0.013, 0.014, 0.014), vec3(0.089, 0.086, 0.08), fracture)
    .mul(layer.mul(0.49).add(grain.mul(0.42)).add(1))
    .add(rim.mul(0.025)).add(lip.mul(0.023)).mul(dust.mul(-0.41).add(1))
  const rough = fracture.mul(0.52).add(0.245).add(dust.mul(0.26)).sub(rim.mul(0.08)).clamp(0.23, 0.91)
  const bank = bankGround(p, normalWorld, distance, tone, rough, time)
  material.colorNode = skipInNormalsPrePass(bank.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(bank.roughness, float(1))
  material.emissiveNode = skipInNormalsPrePass(bank.light.mul(rim.mul(0.65).add(1.15)), vec3(0))

  // As on the Sierra boulders, turn gradients in metres into a view-space
  // normal. The long axis stays much smoother than the cross section.
  const relief = layer.mul(0.044).sub(scar.mul(0.027)).add(wash.mul(0.012)).add(grain.mul(0.002)).mul(clear)
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = view.sub(slope).normalize()
  applyCurve(material)
  return material
}
