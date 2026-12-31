import { MeshStandardNodeMaterial } from 'three/webgpu'
import {
  attribute, cameraPosition, float, max, mix, normalView, normalWorld, positionView,
  positionWorld, sin, smoothstep, time, vec3,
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
  // Across the flow, along it, fracture roughness, edge. The same glass
  // runs up the blades and is exposed in section on a shelf's square end.
  const warp = fastNoise3(vec3(f.x.mul(0.42), f.y.mul(0.092), 7.4)).toVar()
  const u = f.x.add(warp.mul(0.14)).toVar()
  const width = max(u.dFdx().abs(), u.dFdy().abs()).toVar()
  const bed = sin(u.mul(4.9).add(sin(u.mul(1.77)).mul(1.46))).toVar()
  const flow = sin(u.mul(14.8).add(bed.mul(1.51)).add(warp)).toVar()
  const line = smoothstep(0.58, 0.97, flow).mul(smoothstep(0.043, 0.18, width).oneMinus())
  const hair = sin(u.mul(49.7).add(flow.mul(1.95))).mul(smoothstep(0.012, 0.058, width).oneMinus())
  const grain = fastNoise3(stone.mul(7.3)).mul(smoothstep(0.022, 0.12, pixel).oneMinus())
  const bands = bed.mul(0.24).add(line.mul(0.86)).add(hair.mul(0.15)).mul(smoothstep(0.13, 0.54, width).oneMinus()).toVar()
  const fracture = f.z.clamp().toVar()
  const rim = smoothstep(0.84, 1, f.w).mul(clear).toVar()
  const tone = mix(vec3(0.003, 0.004, 0.004), vec3(0.049, 0.05, 0.049), fracture)
    .mul(bands.add(grain.mul(0.36)).add(1)).add(rim.mul(0.019))
  const rough = fracture.mul(0.63).add(0.215).add(bands.mul(0.082)).sub(rim.mul(0.065)).clamp(0.2, 0.89)
  const bank = bankGround(p, normalWorld, distance, tone, rough, time)
  material.colorNode = skipInNormalsPrePass(bank.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(bank.roughness, float(1))
  material.emissiveNode = skipInNormalsPrePass(bank.light.mul(rim.mul(0.65).add(1.15)), vec3(0))

  // As on the Sierra boulders, turn gradients in metres into a view-space
  // normal. The long axis stays much smoother than the cross section.
  const relief = bands.mul(0.0034).add(grain.mul(0.0017)).add(warp.mul(0.018)).mul(clear)
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = view.sub(slope).normalize()
  applyCurve(material)
  return material
}
