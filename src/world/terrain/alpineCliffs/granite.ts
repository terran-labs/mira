import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, color, float, mix, normalView, normalWorldGeometry, positionView,
  positionWorld, renderGroup, smoothstep, uniform, vec3,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { zoneTop } from '../elevationZones'
import { zoneSnowLine, zoneSnowOn } from '../elevationZonesShader'
import type { OutcropMaterialBundle } from '../TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

/** Share one texture-free pipeline across the ribs, shelves and headwalls. */
export function createGranite(mobile: boolean): OutcropMaterialBundle {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.87, flatShading: true })
  material.name = 'Sierra granite outcroppings'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.87)
  const summit = uniform(200)
  const line = uniform(zoneSnowLine.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowLine.value)
  const snowOn = uniform(zoneSnowOn.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowOn.value)
  const cavity = attribute('cliffCavity', 'float')
  // Subtract only the instance's tile offset. Wrapping individual fragments
  // would split a vein exactly where a wall straddles the seam.
  const offset = attribute('cliffTile', 'vec2')
  const p = positionWorld.sub(vec3(offset.x, 0, offset.y)).toVar()
  const up = normalWorldGeometry.y
  const range = positionView.length()
  const near = float(1).sub(smoothstep(70, 240, range))
  const macro = fastNoise3(p.mul(0.047)).toVar()
  const fault = fastNoise3(p.mul(vec3(0.42, 0.57, 0.46))).toVar()
  const runoff = fastNoise3(p.mul(vec3(0.39, 0.028, 0.39)).add(macro.mul(0.72)))
  const stain = smoothstep(0.06, 0.53, runoff).mul(float(1).sub(smoothstep(0.28, 0.72, up)))
  const bed = p.y.add(p.x.mul(0.32)).sub(p.z.mul(0.18)).mul(0.107)
    .add(macro.mul(0.91)).add(fault.mul(0.11)).toVar()
  const grain = Fn(() => {
    const g = float(0).toVar()
    If(range.lessThan(240), () => {
      // Warp the fine grain across the fracture field. A single smooth
      // octave reads as round pits when the phone camera is against a face.
      g.assign(fastNoise3(p.mul(2.3).add(fault.mul(0.48))).mul(0.67))
      If(range.lessThan(90), () => {
        const grit = fastNoise3(p.mul(8.1)).mul(0.82)
        const detail = mobile ? grit : grit.add(fastNoise3(p.mul(17.3)).mul(0.45))
        g.addAssign(detail.mul(float(1).sub(smoothstep(45, 90, range))))
      })
    })
    return g.mul(near)
  })().toVar()
  // Two intersecting fracture families. Let each vein die out in intact stone.
  const split = p.x.mul(0.127).add(p.z.mul(0.085)).sub(p.y.mul(0.034))
    .add(macro.mul(0.46)).add(fault.mul(0.078)).add(grain.mul(0.023))
  const cut = float(1).sub(smoothstep(0.002, 0.033, split.fract().sub(0.5).abs()))
  const edge = bed.add(grain.mul(0.028)).fract().sub(0.5).abs()
  const seam = float(1).sub(smoothstep(0.003, 0.036, edge)).mul(smoothstep(-0.35, 0.33, runoff))
    .max(cut.mul(smoothstep(-0.28, 0.21, macro))).mul(near).toVar()
  const mineral = macro.mul(0.27).add(fault.mul(0.32)).add(grain.mul(0.49))
    .add(bed.floor().mul(2.37).sin().mul(0.036)).add(0.56).clamp()
  const rock = mix(color(0x575654), color(0xc7bcb2), mineral)
    .mul(float(1).sub(stain.mul(0.38)).sub(seam.mul(0.57)))
    .mul(float(1).sub(smoothstep(0.19, 0.46, grain.add(fault.mul(0.36))).mul(0.41)))
    .mul(smoothstep(0.26, 0.85, cavity).mul(0.65).add(0.35))
  const snow = smoothstep(-2, 3, p.y.sub(summit.mul(line)).add(macro.mul(8)).add(fault.mul(2)))
    .mul(smoothstep(0.56, 0.81, up)).mul(snowOn)
  material.colorNode = skipInNormalsPrePass(mix(rock, color(0xeef2f6), snow), vec3(0.5))

  // Height derivatives give the same mineral relief on vertical and horizontal cuts.
  const relief = grain.mul(0.024).add(fault.mul(0.13)).sub(seam.mul(0.134))
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const t = dy.cross(normalView), b = normalView.cross(dx)
  const det = dx.dot(t)
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign())
  material.normalNode = normalView.mul(det.abs().max(1e-8)).sub(slope).normalize()
  applyCurve(material)
  return { material, syncTerrain(data) { summit.value = zoneTop(data) } }
}
